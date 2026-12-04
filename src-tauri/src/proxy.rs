//! 宿主内置本地 HTTP 媒体代理。
//!
//! - 只监听 127.0.0.1:0（随机端口）
//! - 路由 `/p?u=<urlencoded 上游 URL>&t=<token>[&r=<百分号编码的绝对 http(s) referer>]`
//! - 上游请求头只放行白名单：Range / Accept，UA 与 Referer 走专用
//!   `x-flow-ua` / `x-flow-referer` 参数头（脚本/前端不得任意注入）
//! - Referer 优先级：`x-flow-referer` 头 > `&r=` > 不设。`r` **只进请求头**，
//!   不参与 check_url、绝不作为请求目标（`<video>`/HLS 分片设不了自定义头，
//!   插件声明的 Referer 只能这样带过去）
//! - 透传 Range/206 与 Content-Type
//! - m3u8 响应体内的 URI 全部改写为 `/p?u=...&t=...[&r=...]`（入参有 r 则逐条带上）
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
    let mut r: Option<String> = None;
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        match k.as_ref() {
            "u" => u = Some(v.into_owned()),
            "t" => t = Some(v.into_owned()),
            "r" => r = Some(v.into_owned()),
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
    // Referer：`x-flow-referer` 头 > `&r=` > 不设。
    // `r` 只进请求头 —— 不参与 check_url、绝不作为请求目标（见 abs_http_referer）。
    let referer: Option<String> = match in_headers.get("x-flow-referer") {
        Some(v) => v.to_str().ok().map(str::to_string),
        None => r.as_deref().and_then(abs_http_referer),
    }
    .filter(|s| !s.is_empty());
    if let Some(v) = referer.as_deref() {
        if let Ok(hv) = HeaderValue::from_str(v) {
            rb = rb.header(header::REFERER, hv);
        }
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
            let rewritten = rewrite_m3u8(&text, &upstream, &cfg.token, referer.as_deref());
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

/// `&r=` 的口径：只接受**绝对 `http:`/`https:` 地址**。
///
/// 相对地址、其它 scheme、解析失败一律返回 `None` ⇒ 调用方忽略该参数：
/// 不报错、不引入新错误码。它**只进请求头**，永远不参与 `check_url`、
/// 也绝不作为请求目标（`<video src>` 与 HLS 分片设不了自定义头，才需要它）。
fn abs_http_referer(raw: &str) -> Option<String> {
    let u = Url::parse(raw.trim()).ok()?;
    if u.host_str().is_none() {
        return None;
    }
    match u.scheme() {
        "http" | "https" => Some(u.to_string()),
        _ => None,
    }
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
/// 改写成 `/p?u=<urlencoded 上游绝对 URL>&t=<token>[&r=<urlencoded referer>]`；
/// 相对路径按 base 解析。`referer` 有值时**每一条**改写结果都带上 `&r=`，
/// 这样 `<video>` 与 HLS 分片请求（都设不了自定义头）才能把 Referer 带到上游。
pub fn rewrite_m3u8(body: &str, base: &Url, token: &str, referer: Option<&str>) -> String {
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
            out.push_str(&rewrite_attr_uris(core, base, token, referer));
        } else if !core.trim().is_empty() {
            out.push_str(&rewrite_uri(core, base, token, referer));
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

fn proxied(target: &Url, token: &str, referer: Option<&str>) -> String {
    let mut out = format!(
        "/p?u={}&t={}",
        utf8_percent_encode(target.as_str(), URL_ENCODE_SET),
        token
    );
    if let Some(r) = referer {
        out.push_str("&r=");
        out.push_str(&utf8_percent_encode(r, URL_ENCODE_SET).to_string());
    }
    out
}

fn rewrite_uri(line: &str, base: &Url, token: &str, referer: Option<&str>) -> String {
    match resolve_http(base, line) {
        Some(u) => proxied(&u, token, referer),
        None => line.to_string(),
    }
}

/// 改写注释行里的 `URI="..."`（含未加引号的 `URI=...`，到逗号为止）。
fn rewrite_attr_uris(line: &str, base: &Url, token: &str, referer: Option<&str>) -> String {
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
                            out.push_str(&rewrite_uri(&stripped[..end], base, token, referer));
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
                    out.push_str(&rewrite_uri(&after[..end], base, token, referer));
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
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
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
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
        let line = find_line(&out, "seg1.ts");
        assert_eq!(extract_u(line).unwrap(), "https://other.example.com/a/seg1.ts");
        assert!(line.starts_with("/p?u="));
        assert!(line.ends_with("&t=TESTTOKEN"));
    }

    // 用例 3：带 query 的切片
    #[test]
    fn m3u8_segment_with_query() {
        let src = "#EXTM3U\n#EXTINF:4.0,\nseg.ts?token=abc&x=1&y=%20z\n#EXT-X-ENDLIST\n";
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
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
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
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
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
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
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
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
        let out = rewrite_m3u8(src, &base(), TOKEN, None);
        assert!(out.contains("#EXTM3U\r\n"), "CRLF must be preserved");
        let seg_line = find_line(&out, "s1.ts");
        assert!(seg_line.starts_with("/p?u="), "segment rewritten: {seg_line}");
        let key_line = find_line(&out, "#EXT-X-KEY");
        assert_eq!(extract_u(key_line).unwrap(), "https://cdn.example.com/live/k.bin");
        assert!(key_line.contains("IV=0xab"));

        let data_src = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"data:text/plain;base64,AAAA\"\n";
        let data_out = rewrite_m3u8(data_src, &base(), TOKEN, None);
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

    // ---------- &r=（Referer 透传；<video>/HLS 分片设不了自定义头，只能走 query） ----------

    /// 起一个**只记录请求**的本地上游：返回 200 octet-stream，把 (uri, headers) 留下。
    /// `allow_loopback=true` 才允许把 u 指到 127.0.0.1（dev 自测口子，出口策略未改）。
    async fn spawn_recording_upstream()
    -> (String, Arc<std::sync::Mutex<Vec<(axum::http::Uri, axum::http::HeaderMap)>>>) {
        let seen: Arc<std::sync::Mutex<Vec<(axum::http::Uri, axum::http::HeaderMap)>>> =
            Arc::new(std::sync::Mutex::new(Vec::new()));
        let app = {
            let seen = seen.clone();
            axum::Router::new().fallback(move |req: Request| {
                let seen = seen.clone();
                async move {
                    seen.lock().unwrap().push((req.uri().clone(), req.headers().clone()));
                    Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .body(Body::from("upstream-bytes"))
                        .expect("upstream response")
                }
            })
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind upstream");
        let addr = listener.local_addr().expect("upstream addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}/video.mp4"), seen)
    }

    /// 直接调 handle_p（不经 tower：本 crate 没有 tower 直接依赖）。
    async fn call_p(cfg: &ProxyConfig, query: &str, headers: &[(&str, &str)]) -> Response {
        let mut builder = axum::http::Request::builder()
            .method(Method::GET)
            .uri(format!("/p?{query}"));
        for (k, v) in headers {
            builder = builder.header(*k, *v);
        }
        let req = builder.body(Body::empty()).expect("request build");
        handle_p(State(Arc::new(cfg.clone())), req).await
    }

    fn query_for(up: &str, r: Option<&str>) -> String {
        let mut q = format!(
            "u={}&t={}",
            utf8_percent_encode(up, URL_ENCODE_SET),
            TOKEN
        );
        if let Some(r) = r {
            q.push_str("&r=");
            q.push_str(&utf8_percent_encode(r, URL_ENCODE_SET).to_string());
        }
        q
    }

    fn referer_of(entry: &(axum::http::Uri, axum::http::HeaderMap)) -> Option<String> {
        entry
            .1
            .get(header::REFERER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    }

    // 用例 14：`&r=` 生效 —— 上游收到 Referer，且请求目标仍是 u（r 只进请求头）
    #[tokio::test]
    async fn r_param_reaches_upstream_as_referer() {
        let (up, seen) = spawn_recording_upstream().await;
        let cfg = ProxyConfig::new(TOKEN.into(), true);
        let r = "https://www.bilibili.com/";
        let resp = call_p(&cfg, &query_for(&up, Some(r)), &[]).await;
        assert_eq!(resp.status(), StatusCode::OK, "上游状态原样透传");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1, "上游只应被请求一次");
        assert_eq!(
            referer_of(&seen[0]),
            Some(r.to_string()),
            "&r= 必须变成上游收到的 Referer"
        );
        // r 绝不参与目标：打到的仍是 u 的路径
        assert_eq!(seen[0].0.path(), "/video.mp4");
    }

    // 用例 15：`x-flow-referer` 头优先于 `&r=`
    #[tokio::test]
    async fn x_flow_referer_header_wins_over_r() {
        let (up, seen) = spawn_recording_upstream().await;
        let cfg = ProxyConfig::new(TOKEN.into(), true);
        let resp = call_p(
            &cfg,
            &query_for(&up, Some("https://from-query.example/")),
            &[("x-flow-referer", "https://from-header.example/")],
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let seen = seen.lock().unwrap();
        assert_eq!(
            referer_of(&seen[0]),
            Some("https://from-header.example/".to_string()),
            "头优先于 query 参数"
        );
    }

    // 用例 16：无 r / r 非法 ⇒ 一律不发 Referer（忽略参数，不报错、不引新错误码）
    #[tokio::test]
    async fn missing_or_invalid_r_sends_no_referer() {
        let (up, seen) = spawn_recording_upstream().await;
        let cfg = ProxyConfig::new(TOKEN.into(), true);
        // None = 完全不带 r；其余为各种非法形态（相对地址 / 空 / 非 http(s) scheme）
        let cases: [Option<&str>; 5] = [
            None,
            Some(""),
            Some("not a url"),
            Some("javascript:alert(1)"),
            Some("ftp://example.com/"),
        ];
        for (i, r) in cases.iter().enumerate() {
            let resp = call_p(&cfg, &query_for(&up, *r), &[]).await;
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "非法 r 不能变成错误（case {i}）"
            );
        }
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), cases.len());
        for (i, entry) in seen.iter().enumerate() {
            assert_eq!(referer_of(entry), None, "case {i} 不该发 Referer");
            assert_eq!(entry.0.path(), "/video.mp4", "case {i} 目标不变");
        }
    }

    // 用例 17：rewrite_m3u8 入参有 r ⇒ 每条改写结果（URI 行 + URI="..." 属性）都带 &r=
    #[test]
    fn m3u8_rewrite_carries_r_on_every_uri() {
        let src = concat!(
            "#EXTM3U\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"keys/k.bin\"\n",
            "#EXT-X-MAP:URI=\"init.mp4\"\n",
            "#EXTINF:4.0,\n",
            "seg1.ts\n",
            "#EXT-X-ENDLIST\n",
        );
        let r = "https://www.bilibili.com/";
        let out = rewrite_m3u8(src, &base(), TOKEN, Some(r));
        let expected = "&r=https%3A%2F%2Fwww.bilibili.com%2F";
        for marker in ["#EXT-X-KEY", "#EXT-X-MAP", "seg1.ts"] {
            let line = find_line(&out, marker);
            assert!(
                line.contains(expected),
                "{marker} 行必须带 &r=：{line}"
            );
            assert!(line.starts_with("/p?u=") || line.contains("URI=\"/p?u="), "{line}");
        }
        // u 不受影响（r 是外层参数，编码在 t 之后）
        assert_eq!(
            extract_u(find_line(&out, "seg1.ts")).unwrap(),
            "https://cdn.example.com/live/seg1.ts"
        );
        let p_lines = out.lines().filter(|l| l.contains("/p?u=")).count();
        let r_lines = out.lines().filter(|l| l.contains(expected)).count();
        assert_eq!((p_lines, r_lines), (3, 3), "每条 /p?u= 都要带 r");
        // 没有 r 时一条都不带（既有语义不变）
        let plain = rewrite_m3u8(src, &base(), TOKEN, None);
        assert!(!plain.contains("&r="), "{plain}");
    }

    // 用例 18：token 缺失 / 错仍 403（且 r 绕不过闸门：上游一次都不打）
    #[tokio::test]
    async fn token_missing_or_wrong_still_403() {
        let (up, seen) = spawn_recording_upstream().await;
        let cfg = ProxyConfig::new(TOKEN.into(), true);
        // 错 token + 合法 r
        let wrong = query_for(&up, Some("https://www.bilibili.com/"))
            .replace(&format!("t={TOKEN}"), "t=WRONGTOKEN");
        assert_eq!(
            call_p(&cfg, &wrong, &[]).await.status(),
            StatusCode::FORBIDDEN
        );
        // 空 token（t=）
        let empty = format!(
            "u={}&t=&r={}",
            utf8_percent_encode(&up, URL_ENCODE_SET),
            utf8_percent_encode("https://www.bilibili.com/", URL_ENCODE_SET)
        );
        assert_eq!(
            call_p(&cfg, &empty, &[]).await.status(),
            StatusCode::FORBIDDEN
        );
        // t 参数整体缺失：原有语义就是 400「missing u or t」，本改动未动它
        let absent = format!(
            "u={}&r={}",
            utf8_percent_encode(&up, URL_ENCODE_SET),
            utf8_percent_encode("https://www.bilibili.com/", URL_ENCODE_SET)
        );
        assert_eq!(
            call_p(&cfg, &absent, &[]).await.status(),
            StatusCode::BAD_REQUEST
        );
        assert!(
            seen.lock().unwrap().is_empty(),
            "token 闸门之前绝不该打上游"
        );
    }
}
