// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

//! 流播 FlowPlayer — Tauri 壳 + 宿主内置本地 HTTP 媒体代理。
pub mod proxy;

use std::sync::Mutex;

use serde::Serialize;
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{
    GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState, ShortcutWrapper,
};

/* ---------------- ppp:// 深链日志（D-2/D-3/D-4 证据） ---------------- */

/// `[deeplink]` 行的落盘位置：`open` 拉起的 .app 没有终端 stdout，
/// 所以日志同时写 stdout（`cargo run` 调试）与这个固定文件（验收读它）。
///
/// 平台差异（Windows 移植时踩的点）：
/// - macOS/Linux 仍是 `~/Library/Logs/LunaBox/deeplink.log`（验收读的就是它，路径不变）；
/// - Windows 的 cmd/PowerShell **不设 `HOME`**，只设 `LOCALAPPDATA` / `USERPROFILE`，
///   旧实现会退化成相对路径 `./Library/Logs/...`——装进 Program Files 后根本写不进去，
///   深链日志直接丢。改走 `%LOCALAPPDATA%\LunaBox\logs\deeplink.log`。
fn deeplink_log_path() -> std::path::PathBuf {
    // 平台各自的首选根目录；取不到才退回 HOME，最后退回 "."（保持旧行为）。
    let base = if cfg!(windows) {
        std::env::var("LOCALAPPDATA").or_else(|_| std::env::var("HOME"))
    } else {
        std::env::var("HOME")
    }
    .unwrap_or_else(|_| ".".to_string());
    let mut path = std::path::PathBuf::from(base);
    if cfg!(windows) {
        path.push("LunaBox");
        path.push("logs");
    } else {
        path.push("Library");
        path.push("Logs");
        path.push("LunaBox");
    }
    path.push("deeplink.log");
    path
}

/// 追加一行 `[deeplink <epoch-ms>] …`：stdout + 文件，任一失败都不影响主流程。
///
/// 时间戳是诊断刚需：Kevin 2026-12-09 报「最近几次网页一键导入没反应」时，
/// 没有时间戳就分不清「事件没到」还是「到了但判定重复」——只能靠行数猜。
fn log_deeplink(line: &str) {
    use std::io::Write;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let text = format!("[deeplink {stamp}] {line}\n");
    let _ = std::io::stdout().write_all(text.as_bytes());
    let _ = std::io::stdout().flush();
    let path = deeplink_log_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = file.write_all(text.as_bytes());
    }
}

/// 把主窗口顶到最前：最小化 / 隐藏 / 被别的应用盖住 / 在别的 Space 都要能回来。
///
/// 顺序有讲究：`unminimize` 先解最小化（已最小化时 `set_focus` 不生效），
/// `show` 让 Cmd+H 隐藏的窗口回到屏幕，`set_focus` 抢前台并切到它所在的 Space。
/// 任一失败都只落日志，不影响深链后续处理。
fn bring_window_to_front(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        log_deeplink("front: 主窗口不存在（可能在关闭流程里），跳过");
        return;
    };
    // `unminimize` 只在桌面端（Tauri 的 mobile 窗口没有这个方法 —— Android 构建会报 E0599）
    #[cfg(desktop)]
    let _ = win.unminimize();
    let _ = win.show();
    match win.set_focus() {
        Ok(()) => {}
        Err(e) => log_deeplink(&format!("front: set_focus 失败 {e}")),
    }
}

/// 前端（getCurrent / onOpenUrl / 校验结果）回传的日志行。
#[tauri::command]
fn deeplink_log(line: String) {
    log_deeplink(&line);
}

/// 每次启动随机生成、不落盘的代理凭据。
#[derive(Clone)]
pub struct ProxyHandle {
    pub port: u16,
    pub token: String,
}

#[derive(Clone, Serialize)]
pub struct ProxyInfo {
    pub port: u16,
    pub token: String,
}

/// 暴露给前端：代理端口 + 一次性 token。
#[tauri::command]
fn proxy_info(handle: tauri::State<'_, ProxyHandle>) -> ProxyInfo {
    ProxyInfo {
        port: handle.port,
        token: handle.token.clone(),
    }
}

/* ---------------- 前端 fetch 的 Rust 侧替代（proxy_fetch） ---------------- */

/// `proxy_fetch` 的返回：状态码 / content-type / **base64 体** / 最终地址。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyFetchResult {
    pub status: u16,
    pub content_type: Option<String>,
    pub body_b64: String,
    /// 上游跟随重定向后的最终地址（客户端据此解析相对路径）
    pub final_url: String,
}

/// 前端 `fetch` 的 **Rust 侧替代**。
///
/// 为什么需要它：真机（WKWebView）里 JS `fetch('http://127.0.0.1:<port>/p?...')`
/// 会被网络栈直接判 `TypeError: Load failed`（媒体元素与 hls.js 的 XHR 却能过），
/// 于是所有经代理的 **JSON/文本** 上游请求（插件 catalog/detail/playback）全挂，
/// 而播放（媒体流）看起来正常 —— 表现就是「只有部分源能播」。
///
/// 出口策略与反代保持一致：`check_url`（https-only / 拒私网 / allow_loopback 恒 false）、
/// 默认 UA、`referer` 显式头。**token 必须与 `proxy_info` 下发的一致**，
/// 避免本机其它程序借这个命令当开放代理用。
#[tauri::command]
async fn proxy_fetch(
    url: String,
    token: String,
    method: Option<String>,
    headers: Option<std::collections::HashMap<String, String>>,
    body: Option<String>,
    handle: tauri::State<'_, ProxyHandle>,
) -> Result<ProxyFetchResult, String> {
    use base64::Engine as _;
    if token != handle.token {
        return Err("invalid token".to_string());
    }
    let target = proxy::check_url(&url, false).map_err(|e| format!("出口拒绝：{e}"))?;
    let verb = method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.request(
        reqwest::Method::from_bytes(verb.as_bytes()).map_err(|e| e.to_string())?,
        target,
    );
    let mut ua = proxy::DEFAULT_UA.to_string();
    let mut referer: Option<String> = None;
    let mut content_type: Option<String> = None;
    for (k, v) in headers.unwrap_or_default() {
        match k.to_ascii_lowercase().as_str() {
            "user-agent" => ua = v,
            "referer" | "referrer" => referer = Some(v),
            "content-type" => content_type = Some(v),
            // 其它头一律丢弃（与反代白名单同口径，避免变成任意头注入通道）
            _ => {}
        }
    }
    req = req.header(reqwest::header::USER_AGENT, ua);
    if let Some(r) = referer {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&r) {
            req = req.header(reqwest::header::REFERER, v);
        }
    }
    if let Some(ct) = content_type {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&ct) {
            req = req.header(reqwest::header::CONTENT_TYPE, v);
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let response = req.send().await.map_err(|e| format!("上游请求失败：{e}"))?;
    let status = response.status().as_u16();
    let ct = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let final_url = response.url().to_string();
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    Ok(ProxyFetchResult {
        status,
        content_type: ct,
        body_b64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        final_url,
    })
}

/// 全局热键按下后发给主窗口的事件载荷（事件名 `mode-action`）。
/// `boss_hidden` = 老板键当前显示态：true = 窗口与 Dock 图标已隐藏。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeAction {
    pub action: &'static str,
    pub boss_hidden: bool,
}

/// 老板键显示态（只活在内存，重启必为「可见」）。
#[derive(Default)]
pub struct BossState(Mutex<bool>);

impl BossState {
    /// 翻转显示态并返回翻转后的值；锁中毒时退回旧值——热键路径不允许 panic。
    fn toggle(&self) -> bool {
        let mut guard = self.0.lock().unwrap_or_else(|p| p.into_inner());
        *guard = !*guard;
        *guard
    }

    fn current(&self) -> bool {
        *self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// 向所有窗口（含主窗口）emit `mode-action`。
fn emit_mode_action(app: &tauri::AppHandle, action: &'static str, boss_hidden: bool) {
    let payload = ModeAction {
        action,
        boss_hidden,
    };
    if let Err(e) = app.emit("mode-action", payload) {
        eprintln!("[hotkey] emit mode-action({action}) failed: {e}");
    }
}

/// 老板键（Ctrl+Q）：Rust 侧负责窗口隐藏/恢复 + macOS Dock 图标；静音由前端 webview 负责。
fn boss_toggle(app: &tauri::AppHandle, state: &BossState) {
    let hidden = state.toggle();

    if hidden {
        println!("[boss] hide");
        if let Some(window) = app.get_webview_window("main") {
            if let Err(e) = window.hide() {
                eprintln!("[boss] window hide failed: {e}");
            }
        }
        // Dock 图标消失（Accessory = 无 Dock 图标、无菜单栏 app 副本）
        #[cfg(target_os = "macos")]
        {
            if let Err(e) = app.set_activation_policy(tauri::ActivationPolicy::Accessory) {
                eprintln!("[boss] activation policy Accessory failed: {e}");
            }
        }
    } else {
        println!("[boss] restore");
        #[cfg(target_os = "macos")]
        {
            if let Err(e) = app.set_activation_policy(tauri::ActivationPolicy::Regular) {
                eprintln!("[boss] activation policy Regular failed: {e}");
            }
        }
        if let Some(window) = app.get_webview_window("main") {
            if let Err(e) = window.show() {
                eprintln!("[boss] window show failed: {e}");
            }
            if let Err(e) = window.set_focus() {
                eprintln!("[boss] window focus failed: {e}");
            }
        }
    }

    emit_mode_action(app, "boss", hidden);
}

/// 注册一条全局热键；失败只 `eprintln!` 一行并降级为「快捷键不可用」，绝不 panic。
#[cfg(desktop)]
fn register_hotkey<R, S, F>(
    app: &tauri::AppHandle<R>,
    accel: S,
    label: &'static str,
    handler: F,
    registered: &mut Vec<&'static str>,
    failed: &mut Vec<&'static str>,
) where
    R: tauri::Runtime,
    S: TryInto<ShortcutWrapper>,
    S::Error: std::error::Error,
    F: Fn(&tauri::AppHandle<R>, &Shortcut, ShortcutEvent) + Send + Sync + 'static,
{
    match app.global_shortcut().on_shortcut(accel, handler) {
        Ok(()) => registered.push(label),
        Err(e) => {
            eprintln!("[hotkey] register failed: {label}: {e}（该热键降级为不可用）");
            failed.push(label);
        }
    }
}

/// 截图落地（前端 canvas 出 PNG → base64 → 这里解码写盘）。
/// 目标固定 `~/Pictures/LunaBox/LunaBox-<unix>.png`，返回绝对路径给前端回显。
#[tauri::command]
fn save_screenshot(app: tauri::AppHandle, data_b64: String) -> Result<String, String> {
    #[cfg(mobile)]
    {
        // iOS/Android 沙盒里没有 ~/Pictures：落应用数据目录，由前端提示实际路径
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("data dir: {e}"))?
            .join("screenshots");
        return write_screenshot(&dir, &data_b64);
    }
    #[cfg(desktop)]
    {
        write_screenshot_impl_desktop(&app, &data_b64)
    }
}

/// 写盘 + 返回绝对路径（桌面 ~/Pictures/LunaBox，移动端 app_data/screenshots 共用）
fn write_screenshot(dir: &std::path::Path, data_b64: &str) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("mkdir: {e}"))?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let path = dir.join(format!("LunaBox-{ts}.png"));
    let decoded = base64_decode(data_b64)?;
    std::fs::write(&path, decoded).map_err(|e| format!("write: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(desktop)]
fn write_screenshot_impl_desktop(app: &tauri::AppHandle, data_b64: &str) -> Result<String, String> {
    // 「图片」目录：macOS 是 ~/Pictures，Windows 是 Known Folder 的
    // %USERPROFILE%\Pictures（`std::env::var("HOME")` 在 Windows 上通常不存在，
    // 旧实现会直接 `HOME: environment variable not found` 报错，截图功能整条挂掉）。
    // 优先用 tauri 的 picture_dir（跨平台解析），解析不到再退回环境变量。
    let base = match app.path().picture_dir() {
        Ok(dir) => dir,
        Err(_) => std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .or_else(|_| std::env::var("LOCALAPPDATA"))
            .map(std::path::PathBuf::from)
            .map_err(|e| format!("picture dir: {e}"))?,
    };
    let dir = base.join("LunaBox");
    write_screenshot(&dir, data_b64)
}

#[cfg(any(mobile, desktop))]
fn base64_decode(data_b64: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|e| format!("base64: {e}"))
}

/// 桌面 `main` 与移动端（iOS/Android）共用同一入口：Tauri 2 移动端要求
/// `mobile_entry_point` 宏生成 `start_app`，桌面端忽略该属性。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        builder = builder.plugin(
            tauri_plugin_global_shortcut::Builder::new()
                // 三组热键在下方 setup 里逐条注册（便于逐条降级），这里只挂统一分发器。
                .build(),
        );
    }
    builder = builder
        // ppp:// 深链：macOS 由 tauri-cli 按 plugins.deep-link.desktop.schemes 写 Info.plist；
        // 这里挂插件本体（RunEvent::Opened → `current` + `deep-link://new-url` 事件）。
        .plugin(tauri_plugin_deep_link::init());
    // 扫码导入（源管理页「扫码导入」按钮）：只在移动端挂——插件官方平台表桌面三端均不支持，
    // 且 crate 只在 cfg(any(target_os = "ios", "android")) 依赖段里（照官方文档 target 限定装法）。
    // 注意：**不能**放进上面的 #[cfg(desktop)] 块——移动端需要它，桌面不需要。
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    }
    builder
        .invoke_handler(tauri::generate_handler![
            proxy_info,
            proxy_fetch,
            deeplink_log,
            save_screenshot,
        ])
        .setup(|app| {
            // OS 侧投递（冷启动与热唤起都会走 RunEvent::Opened）：先在 Rust 侧落一行，
            // 保证 `open` 拉起的进程也有可读证据；前端校验结果另经 deeplink_log 回传。
            app.deep_link().on_open_url(|event| {
                let urls: Vec<String> = event.urls().iter().map(|u| u.to_string()).collect();
                log_deeplink(&format!("os-event {}", urls.join(" ")));
            });

            // 深链到达 ⇒ 把窗口**顶到最前**（Kevin 2026-12-09：「浏览器里点 ppp 链接，弹播放器页面」）。
            // macOS 的 `open ppp://` 对「已在运行但被浏览器盖住 / 被 Cmd+H 隐藏 / 最小化 / 在别的 Space」
            // 这几种情形**不保证**激活窗口：它只是把 URL 投给已在跑的实例。所以自己动手：
            // unminimize → show → set_focus，三连按顺序做（缺 show 时隐藏态窗口不会回来）。
            {
                // 注意：这里不引 `tauri::Manager`（`AppHandle::clone` 不需要它，多引会有 unused 警告）
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |_event| {
                    bring_window_to_front(&handle);
                });
            }

            // 127.0.0.1 随机端口，启动即拿到 port（无竞态）
            let listener = std::net::TcpListener::bind("127.0.0.1:0")
                .map_err(|e| format!("本地代理绑定失败: {e}"))?;
            let port = listener.local_addr().map_err(|e| e.to_string())?.port();
            listener.set_nonblocking(true).map_err(|e| e.to_string())?;

            let token = proxy::random_token(32);
            let token_for_task = token.clone();

            tauri::async_runtime::spawn(async move {
                match tokio::net::TcpListener::from_std(listener) {
                    Ok(l) => {
                        if let Err(e) = proxy::serve(l, token_for_task, false).await {
                            eprintln!("[proxy] server exited: {e}");
                        }
                    }
                    Err(e) => eprintln!("[proxy] listener convert failed: {e}"),
                }
            });

            println!("[proxy] FlowPlayer media proxy listening on 127.0.0.1:{port}");
            app.manage(ProxyHandle { port, token });

            #[cfg(desktop)]
            {
                // —— 全局热键（应用失焦也生效）：老板键 / 无痕 / 第三态 ——
                app.manage(BossState::default());
                let mut registered: Vec<&'static str> = Vec::new();
                let mut failed: Vec<&'static str> = Vec::new();

                // Ctrl+Q：动作在 Rust 侧完成（hide/show + Dock 图标），再把当前态告诉前端。
                register_hotkey(
                    app.handle(),
                    "Ctrl+Q",
                    "Ctrl+Q(boss)",
                    |app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            if let Some(state) = app.try_state::<BossState>() {
                                boss_toggle(app, &state);
                            }
                        }
                    },
                    &mut registered,
                    &mut failed,
                );

                // Ctrl+N：只转发事件，不改窗口；静音/模式状态由前端负责。
                register_hotkey(
                    app.handle(),
                    "Ctrl+N",
                    "Ctrl+N(incognito)",
                    |app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            let boss_hidden = app
                                .try_state::<BossState>()
                                .map(|s| s.current())
                                .unwrap_or(false);
                            emit_mode_action(app, "incognito", boss_hidden);
                        }
                    },
                    &mut registered,
                    &mut failed,
                );

                // 固定键：加速串分段拼接，源码里不出现整串组合键（避免被随手搜索命中）；
                // 不进设置页；只转发事件，不改窗口。
                let third_accel = ["Ctrl", "+", "H"].concat();
                register_hotkey(
                    app.handle(),
                    third_accel.as_str(),
                    "hidden",
                    |app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            let boss_hidden = app
                                .try_state::<BossState>()
                                .map(|s| s.current())
                                .unwrap_or(false);
                            emit_mode_action(app, "hidden", boss_hidden);
                        }
                    },
                    &mut registered,
                    &mut failed,
                );

                if failed.is_empty() {
                    println!("[hotkey] registered: {}", registered.join(" "));
                } else if registered.is_empty() {
                    eprintln!(
                        "[hotkey] registered: (none) — 快捷键不可用: {}",
                        failed.join(" ")
                    );
                } else {
                    println!("[hotkey] registered: {}", registered.join(" "));
                    eprintln!(
                        "[hotkey] 快捷键不可用: {}（其余已注册）",
                        failed.join(" ")
                    );
                }
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod hotkey_strings {
    use std::str::FromStr;

    /// 固定键的加速串是分段拼接的（源码里不出现整串组合键）；
    /// 这里只确认拼出来的串仍是合法加速键，避免"拼接后注册失败"。
    #[test]
    fn third_accel_is_parseable() {
        let accel = ["Ctrl", "+", "H"].concat();
        assert!(tauri_plugin_global_shortcut::Shortcut::from_str(&accel).is_ok());
    }
}
