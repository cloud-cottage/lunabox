//! 宿主内置本地 HTTP 媒体代理。
//!
//! - 只监听 127.0.0.1:0（随机端口）
//! - 路由 `/p?u=<urlencoded 上游 URL>&t=<token>`
//! - 上游请求头只放行白名单：Range / Accept，UA 与 Referer 走专用
//!   `x-flow-ua` / `x-flow-referer` 参数头（脚本/前端不得任意注入）
//! - 透传 Range/206 与 Content-Type
//! - m3u8 响应体内的 URI 全部改写为 `/p?u=...&t=...`
//! - SSRM/SSRF 基础防护：仅 http/https，拦字面内网/回环 IP（M3 加强）

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use url::Url;

/// RFC3986 unreserved 之外全部百分号编码（NON_ALPHANUMERIC 减去 `-._~`，URL 可读且可安全进 query）。
const URL_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

pub const DEFAULT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 FlowPlayer/0.1";

/// 回传给浏览器的响应头白名单（透传上游）。
const FWD_RESP_HEADERS: &[&str] = &[
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "cache-control",
    "etag",
    "last-modified",
    "content-disposition",
];

#[derive(Clone)]
pub struct ProxyConfig {
    pub token: String,
    /// dev 自测开关：Tauri 壳恒为 false，仅 proxy_probe --allow-loopback 打开。
    pub allow_loopback: bool,
    pub client: reqwest::Client,
}

impl ProxyConfig {
    pub fn new(token: String, allow_loopback: bool) -> Self {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::limited(10))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("reqwest client build");
        Self {
            token,
            allow_loopback,
            client,
        }
    }
}

pub fn random_token(len: usize) -> String {
    use rand::{distributions::Alphanumeric, Rng};
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

pub fn build_router(cfg: ProxyConfig) -> Router {
    Router::new()
        .route("/p", get(handle_p).options(handle_options))
        .route("/healthz", get(handle_health))
        .with_state(Arc::new(cfg))
}

pub async fn serve(listener: tokio::net::TcpListener, token: String, allow_loopback: bool) -> std::io::Result<()> {
    let cfg = ProxyConfig::new(token, allow_loopback);
    axum::serve(listener, build_router(cfg)).await
}

// ---------- 响应小工具 ----------

fn text_response(status: StatusCode, msg: &str) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header("access-control-allow-origin", "*")
        .body(Body::from(msg.to_string()))
        .unwrap_or_else(|_| Response::new(Body::from("response build failed")))
}

fn cors_preflight() -> Response {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header("access-control-allow-origin", "*")
        .header("access-control-allow-methods", "GET, OPTIONS")
        .header(
            "access-control-allow-headers",
            "Range, Content-Type, X-Flow-Ua, X-Flow-Referer, Accept",
        )
        .header("access-control-max-age", "600")
        .body(Body::empty())
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

async fn handle_health() -> Response {
    // 必须带 CORS 头：webview 的 origin 是 tauri://localhost，
    // 缺 header 时 WebKit 直接把响应判成失败（TypeError: Load failed），
    // 会让「代理其实通着」被误读成「连不上」。
    text_response(StatusCode::OK, "ok")
}

async fn handle_options() -> Response {
    cors_preflight()
}

// ---------- 主路由 ----------

async fn handle_p(State(cfg): State<Arc<ProxyConfig>>, req: Request) -> Response {
    if req.method() != Method::GET {
        return text_response(StatusCode::METHOD_NOT_ALLOWED, "only GET allowed");
    }

    let query = req.uri().query().unwrap_or("");
    let mut u: Option<String> = None;
    let mut t: Option<String> = None;
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        match k.as_ref() {
            "u" => u = Some(v.into_owned()),
            "t" => t = Some(v.into_owned()),
            _ => {}
        }
    }
    let (Some(u), Some(t)) = (u, t) else {
        return text_response(StatusCode::BAD_REQUEST, "missing u or t");
    };
    // 空上游地址是**调用方 bug**，不是网络问题：给 400 和明确措辞，
    // 否则 check_url 会把空串判成非法 URL 并回 403，现象上跟"被墙/被拦"一样。
    if u.trim().is_empty() {
        return text_response(StatusCode::BAD_REQUEST, "empty upstream url (u=)");
    }
    if t != cfg.token {
        return text_response(StatusCode::FORBIDDEN, "invalid token");
    }
    let upstream = match check_url(&u, cfg.allow_loopback) {
        Ok(url) => url,
        Err(e) => return text_response(StatusCode::FORBIDDEN, &e),
    };

    // ---- 上游请求：只放行白名单头 ----
    let in_headers = req.headers();
    let mut rb = cfg.client.get(upstream.clone());
    if let Some(v) = in_headers.get(header::RANGE) {
        rb = rb.header(header::RANGE, v);
    }
    if let Some(v) = in_headers.get(header::ACCEPT) {
        rb = rb.header(header::ACCEPT, v);
    }
    match in_headers.get("x-flow-ua") {
        Some(v) => rb = rb.header(header::USER_AGENT, v),
        None => rb = rb.header(header::USER_AGENT, DEFAULT_UA),
    }
    if let Some(v) = in_headers.get("x-flow-referer") {
        rb = rb.header(header::REFERER, v);
    }

    let up = match rb.send().await {
        Ok(r) => r,
        Err(e) => {
            return text_response(
                StatusCode::BAD_GATEWAY,
                &format!("upstream request failed: {e}"),
            )
        }
    };
    let status = up.status();
    let up_headers = up.headers().clone();
    let content_type = up_headers.get(header::CONTENT_TYPE).cloned();

    // ---- m3u8：整体取回改写；其它：透传流（含 Range/206） ----
    if m3u8_candidate(content_type.as_ref(), &upstream) {
        let bytes = match up.bytes().await {
            Ok(b) => b,
            Err(e) => {
                return text_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream body read failed: {e}"),
                )
            }
        };
        let text = String::from_utf8_lossy(&bytes);
        let ct_l = content_type
            .as_ref()
            .map(|v| v.to_str().unwrap_or("").to_ascii_lowercase())
            .unwrap_or_default();
        let is_playlist = ct_l.contains("mpegurl") || text.contains("#EXTM3U");
        if is_playlist {
            let rewritten = rewrite_m3u8(&text, &upstream, &cfg.token);
            let mut rb = Response::builder()
                .status(status)
                .header("access-control-allow-origin", "*")
                .header(
                    header::CONTENT_TYPE,
                    content_type
                        .clone()
                        .unwrap_or_else(|| HeaderValue::from_static("application/vnd.apple.mpegurl")),
                );
            rb = rb.header(
                header::CONTENT_LENGTH,
                rewritten.len().to_string(),
            );
            return rb
                .body(Body::from(rewritten))
                .unwrap_or_else(|_| text_response(StatusCode::INTERNAL_SERVER_ERROR, "build failed"));
        }
        // 误判（比如 text/plain 但不是 playlist）：按完整体回传
        let mut rb = Response::builder()
            .status(status)
            .header("access-control-allow-origin", "*")
            .header("access-control-expose-headers", "Content-Range, Accept-Ranges, ETag");
        for name in FWD_RESP_HEADERS {
            if *name == "content-length" {
                continue; // 下面按实际回传长度重设，避免重复头
            }
            if let Some(v) = up_headers.get(*name) {
                rb = rb.header(*name, v.clone());
            }
        }
        rb = rb.header(header::CONTENT_LENGTH, bytes.len().to_string());
        return rb
            .body(Body::from(bytes))
            .unwrap_or_else(|_| text_response(StatusCode::INTERNAL_SERVER_ERROR, "build failed"));
    }

    // 透传：状态码（含 206）+ 白名单响应头 + 流式 body
    let mut rb = Response::builder()
        .status(status)
        .header("access-control-allow-origin", "*")
        .header("access-control-expose-headers", "Content-Range, Accept-Ranges, ETag");
    for name in FWD_RESP_HEADERS {
        if let Some(v) = up_headers.get(*name) {
            rb = rb.header(*name, v.clone());
        }
    }
    rb.body(Body::from_stream(up.bytes_stream()))
        .unwrap_or_else(|_| text_response(StatusCode::INTERNAL_SERVER_ERROR, "build failed"))
}

fn m3u8_candidate(content_type: Option<&HeaderValue>, url: &Url) -> bool {
    let ct = content_type
        .map(|v| v.to_str().unwrap_or("").to_ascii_lowercase())
        .unwrap_or_default();
    if ct.contains("mpegurl") {
        return true;
    }
    // text/plain 或 .m3u8 路径：是否真 playlist 由 body 里有没有 #EXTM3U 决定
    ct.starts_with("text/plain") || url.path().to_ascii_lowercase().ends_with(".m3u8")
}

// ---------- SSRF 基础防护（M3 加强） ----------

pub fn check_url(raw: &str, allow_loopback: bool) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|e| format!("invalid url: {e}"))?;
    match url.scheme() {
        "http" | "https" => {}
        s => return Err(format!("scheme not allowed: {s}")),
    }
    if allow_loopback {
        return Ok(url);
    }
    let host = url
        .host_str()
        .ok_or_else(|| "url has no host".to_string())?
        .to_string();
    let lower = host.to_ascii_lowercase();
    // url crate 的 IPv6 host_str 带方括号，剥掉再按字面 IP 判
    let ip_str = lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .map(|s| s.to_string())
        .unwrap_or_else(|| lower.clone());
    if let Ok(ip) = ip_str.parse::<std::net::IpAddr>() {
        if ip_blocked(ip) {
            return Err(format!("blocked ip literal: {lower}"));
        }
    } else if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
    {
        // M1 无域名解析，先按名字挡最常见的回环/内网主机名（一句话可改）
        return Err(format!("blocked host: {lower}"));
    }
    Ok(url)
}

fn ip_blocked(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || o[0] == 0 // 0.0.0.0/8
                || (o[0] == 100 && (o[1] & 0xC0) == 64) // 100.64/10 CGNAT
                || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24
                || (o[0] == 198 && (o[1] & 0xFE) == 18) // 198.18/15 benchmark
                || (o[0] >= 224) // multicast + reserved + broadcast
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped().or_else(|| v6.to_ipv4()) {
                return ip_blocked(IpAddr::V4(v4));
            }
            let o = v6.octets();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (o[0] & 0xFE) == 0xFC // fc00::/7 unique local
                || (o[0] == 0xFE && (o[1] & 0xC0) == 0x80) // fe80::/10 link local
        }
    }
}

// ---------- m3u8 改写 ----------

/// 把 playlist 里所有 URI（切片行 + `URI="..."` 属性：KEY/MAP/MEDIA/STREAM-INF…）
/// 改写成 `/p?u=<urlencoded 上游绝对 URL>&t=<token>`；相对路径按 base 解析。
pub fn rewrite_m3u8(body: &str, base: &Url, token: &str) -> String {
    let mut out = String::with_capacity(body.len() + 64);
    for (i, line) in body.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        let (core, cr) = match line.strip_suffix('\r') {
            Some(s) => (s, "\r"),
            None => (line, ""),
        };
        if core.starts_with('#') {
            out.push_str(&rewrite_attr_uris(core, base, token));
        } else if !core.trim().is_empty() {
            out.push_str(&rewrite_uri(core, base, token));
        } else {
            out.push_str(core);
        }
        out.push_str(cr);
    }
    out
}

fn resolve_http(base: &Url, raw: &str) -> Option<Url> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    match base.join(raw) {
        Ok(j) if j.scheme() == "http" || j.scheme() == "https" => Some(j),
        _ => None,
    }
}

fn proxied(target: &Url, token: &str) -> String {
    format!(
        "/p?u={}&t={}",
        utf8_percent_encode(target.as_str(), URL_ENCODE_SET),
        token
    )
}

fn rewrite_uri(line: &str, base: &Url, token: &str) -> String {
    match resolve_http(base, line) {
        Some(u) => proxied(&u, token),
        None => line.to_string(),
    }
}

/// 改写注释行里的 `URI="..."`（含未加引号的 `URI=...`，到逗号为止）。
fn rewrite_attr_uris(line: &str, base: &Url, token: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    loop {
        match rest.find("URI=") {
            None => {
                out.push_str(rest);
                break;
            }
            Some(pos) => {
                out.push_str(&rest[..pos + 4]);
                let after = &rest[pos + 4..];
                if let Some(stripped) = after.strip_prefix('"') {
                    match stripped.find('"') {
                        Some(end) => {
                            out.push('"');
                            out.push_str(&rewrite_uri(&stripped[..end], base, token));
                            out.push('"');
                            rest = &stripped[end + 1..];
                        }
                        None => {
                            out.push_str(after);
                            break;
                        }
                    }
                } else {
                    let end = after.find(',').unwrap_or(after.len());
                    out.push_str(&rewrite_uri(&after[..end], base, token));
                    rest = &after[end..];
                }
            }
        }
    }
    out
}

// ---------- 测试 ----------

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "TESTTOKEN";

    fn base() -> Url {
        Url::parse("https://cdn.example.com/live/index.m3u8").unwrap()
    }

    /// 从改写结果里取出 /p?u=...&t=... 的 u 并解码回原始 URL。
    fn extract_u(line: &str) -> Option<String> {
        let i = line.find("/p?u=")?;
        let rest = &line[i + 5..];
        let j = rest.find("&t=")?;
        Some(percent_encoding::percent_decode_str(&rest[..j])
            .decode_utf8()
            .unwrap()
            .into_owned())
    }

    fn find_line<'a>(out: &'a str, marker: &str) -> &'a str {
        out.lines().find(|l| l.contains(marker)).unwrap_or_else(|| {
            panic!("no line containing {marker:?} in:\n{out}")
        })
    }

    // 用例 1：相对切片
    #[test]
    fn m3u8_relative_segments() {
        let src = concat!(
            "#EXTM3U\n",
            "#EXT-X-VERSION:3\n",
            "#EXT-X-TARGETDURATION:4\n",
            "#EXTINF:4.0,\n",
            "seg1.ts\n",
            "#EXTINF:4.0,\n",
            "./seg2.ts\n",
            "#EXTINF:4.0,\n",
            "../up/seg3.ts\n",
            "#EXT-X-ENDLIST\n",
        );
        let out = rewrite_m3u8(src, &base(), TOKEN);
        assert_eq!(extract_u(find_line(&out, "seg1.ts")).unwrap(), "https://cdn.example.com/live/seg1.ts");
        assert_eq!(extract_u(find_line(&out, "seg2.ts")).unwrap(), "https://cdn.example.com/live/seg2.ts");
        assert_eq!(extract_u(find_line(&out, "seg3.ts")).unwrap(), "https://cdn.example.com/up/seg3.ts");
        assert!(out.starts_with("#EXTM3U\n"));
        assert!(out.ends_with("#EXT-X-ENDLIST\n"));
        // 非 URI 行原样保留
        assert!(out.contains("#EXT-X-TARGETDURATION:4\n"));
    }

    // 用例 2：绝对切片
    #[test]
    fn m3u8_absolute_segments() {
        let src = "#EXTM3U\n#EXTINF:4.0,\nhttps://other.example.com/a/seg1.ts\n#EXT-X-ENDLIST\n";
        let out = rewrite_m3u8(src, &base(), TOKEN);
        let line = find_line(&out, "seg1.ts");
        assert_eq!(extract_u(line).unwrap(), "https://other.example.com/a/seg1.ts");
        assert!(line.starts_with("/p?u="));
        assert!(line.ends_with("&t=TESTTOKEN"));
    }

    // 用例 3：带 query 的切片
    #[test]
    fn m3u8_segment_with_query() {
        let src = "#EXTM3U\n#EXTINF:4.0,\nseg.ts?token=abc&x=1&y=%20z\n#EXT-X-ENDLIST\n";
        let out = rewrite_m3u8(src, &base(), TOKEN);
        let line = find_line(&out, "seg.ts");
        assert_eq!(
            extract_u(line).unwrap(),
            "https://cdn.example.com/live/seg.ts?token=abc&x=1&y=%20z"
        );
        // u 整体必须被编码，query 里的 & 不能逃逸成外层参数
        let rest = &line[line.find("/p?u=").unwrap() + 5..];
        let u_part = &rest[..rest.find("&t=").unwrap()];
        assert!(!u_part.contains('&'), "u must be fully encoded: {u_part}");
        assert!(!u_part.contains('#'), "u must be fully encoded: {u_part}");
    }

    // 用例 4：#EXT-X-KEY URI
    #[test]
    fn m3u8_ext_x_key_uri() {
        let src = concat!(
            "#EXTM3U\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"keys/k.bin\",IV=0x0123456789abcdef0123456789abcdef\n",
            "#EXTINF:4.0,\n",
            "seg1.ts\n",
            "#EXT-X-ENDLIST\n",
        );
        let out = rewrite_m3u8(src, &base(), TOKEN);
        let line = find_line(&out, "#EXT-X-KEY");
        assert_eq!(extract_u(line).unwrap(), "https://cdn.example.com/live/keys/k.bin");
        assert!(line.contains("METHOD=AES-128,URI=\""));
        // IV 属性原样保留
        assert!(line.contains("IV=0x0123456789abcdef0123456789abcdef"));
        assert!(line.ends_with("&t=TESTTOKEN\",IV=0x0123456789abcdef0123456789abcdef"));
    }

    // 用例 5：#EXT-X-MAP URI
    #[test]
    fn m3u8_ext_x_map_uri() {
        let src = concat!(
            "#EXTM3U\n",
            "#EXT-X-VERSION:7\n",
            "#EXT-X-MAP:URI=\"init.mp4\",BYTERANGE=\"720@0\"\n",
            "#EXTINF:4.0,\n",
            "seg1.m4s\n",
            "#EXT-X-ENDLIST\n",
        );
        let out = rewrite_m3u8(src, &base(), TOKEN);
        let line = find_line(&out, "#EXT-X-MAP");
        assert_eq!(extract_u(line).unwrap(), "https://cdn.example.com/live/init.mp4");
        assert!(line.contains("BYTERANGE=\"720@0\""));
        assert!(out.contains("/p?u=") && out.contains("&t=TESTTOKEN"));
    }

    // 附加：#EXT-X-MEDIA URI 属性 + master playlist 外层行
    #[test]
    fn m3u8_ext_x_media_and_master_line() {
        let src = concat!(
            "#EXTM3U\n",
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aac\",NAME=\"cn\",URI=\"audio/cn.m3u8\"\n",
            "#EXT-X-STREAM-INF:BANDWIDTH=1280000000\n",
            "hi/index.m3u8\n",
        );
        let out = rewrite_m3u8(src, &base(), TOKEN);
        let media = find_line(&out, "#EXT-X-MEDIA");
        assert_eq!(extract_u(media).unwrap(), "https://cdn.example.com/live/audio/cn.m3u8");
        let variant = find_line(&out, "index.m3u8");
        assert_eq!(extract_u(variant).unwrap(), "https://cdn.example.com/live/hi/index.m3u8");
        assert!(out.contains("GROUP-ID=\"aac\""));
    }

    // 附加：CRLF 与 data: URI 不被破坏
    #[test]
    fn m3u8_crlf_and_data_uri_preserved() {
        let src = "#EXTM3U\r\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\",IV=0xab\r\n#EXTINF:4.0,\r\ns1.ts\r\n";
        let out = rewrite_m3u8(src, &base(), TOKEN);
        assert!(out.contains("#EXTM3U\r\n"), "CRLF must be preserved");
        let seg_line = find_line(&out, "s1.ts");
        assert!(seg_line.starts_with("/p?u="), "segment rewritten: {seg_line}");
        let key_line = find_line(&out, "#EXT-X-KEY");
        assert_eq!(extract_u(key_line).unwrap(), "https://cdn.example.com/live/k.bin");
        assert!(key_line.contains("IV=0xab"));

        let data_src = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"data:text/plain;base64,AAAA\"\n";
        let data_out = rewrite_m3u8(data_src, &base(), TOKEN);
        assert!(data_out.contains("URI=\"data:text/plain;base64,AAAA\""), "{data_out}");
    }

    // SSRF 拒绝用例
    #[test]
    fn ssrf_rejects_loopback_literal() {
        assert!(check_url("http://127.0.0.1/", false).is_err());
        assert!(check_url("http://127.0.0.1:8080/a.m3u8", false).is_err());
    }

    #[test]
    fn ssrf_rejects_private_lan_literal() {
        assert!(check_url("http://192.168.1.1/", false).is_err());
        assert!(check_url("http://10.0.0.5/x.ts", false).is_err());
        assert!(check_url("http://172.16.0.1/", false).is_err());
        assert!(check_url("http://[::1]/", false).is_err());
    }

    #[test]
    fn ssrf_rejects_non_http_scheme() {
        assert!(check_url("ftp://example.com/a.mp4", false).is_err());
        assert!(check_url("file:///etc/passwd", false).is_err());
        assert!(check_url("ws://example.com/", false).is_err());
    }

    #[test]
    fn ssrf_rejects_localhost_hostname() {
        assert!(check_url("http://localhost:5297/x.m3u8", false).is_err());
        assert!(check_url("http://foo.local/", false).is_err());
    }

    #[test]
    fn ssrf_allows_public_host_and_dev_override() {
        assert!(check_url("https://cdn.example.com/a.m3u8", false).is_ok());
        assert!(check_url("http://127.0.0.1:5297/x.m3u8", true).is_ok());
        assert!(check_url("ftp://example.com/", true).is_err(), "scheme gate always on");
    }

    #[test]
    fn token_and_missing_param_gate() {
        // u/t 缺失与 token 不符由 handle_p 处理（这里验证路由可构造）
        let router = build_router(ProxyConfig::new("tok".into(), false));
        let _ = router;
    }
}
