//! 流播 FlowPlayer — Tauri 壳 + 宿主内置本地 HTTP 媒体代理。
pub mod proxy;

use std::sync::Mutex;

use serde::Serialize;
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{
    GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState, ShortcutWrapper,
};

/* ---------------- ppp:// 深链日志（D-2/D-3/D-4 证据） ---------------- */

/// `[deeplink]` 行的落盘位置：`open` 拉起的 .app 没有终端 stdout，
/// 所以日志同时写 stdout（`cargo run` 调试）与这个固定文件（验收读它）。
fn deeplink_log_path() -> std::path::PathBuf {
    let mut path = std::path::PathBuf::from(
        std::env::var("HOME").unwrap_or_else(|_| ".".to_string()),
    );
    path.push("Library/Logs/LunaBox/deeplink.log");
    path
}

/// 追加一行 `[deeplink] …`：stdout + 文件，任一失败都不影响主流程。
fn log_deeplink(line: &str) {
    use std::io::Write;
    let text = format!("[deeplink] {line}\n");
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

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                // 三组热键在下方 setup 里逐条注册（便于逐条降级），这里只挂统一分发器。
                .build(),
        )
        // ppp:// 深链：macOS 由 tauri-cli 按 plugins.deep-link.desktop.schemes 写 Info.plist；
        // 这里挂插件本体（RunEvent::Opened → `current` + `deep-link://new-url` 事件）。
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![proxy_info, deeplink_log])
        .setup(|app| {
            // OS 侧投递（冷启动与热唤起都会走 RunEvent::Opened）：先在 Rust 侧落一行，
            // 保证 `open` 拉起的进程也有可读证据；前端校验结果另经 deeplink_log 回传。
            app.deep_link().on_open_url(|event| {
                let urls: Vec<String> = event.urls().iter().map(|u| u.to_string()).collect();
                log_deeplink(&format!("os-event {}", urls.join(" ")));
            });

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

            // —— 全局热键（应用失焦也生效）：Ctrl+Q 老板键 / Ctrl+N 无痕 / Ctrl+H 隐藏 ——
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

            // Ctrl+H：固定键（隐藏模式唯一键盘入口，不进设置页）；只转发事件，不改窗口。
            register_hotkey(
                app.handle(),
                "Ctrl+H",
                "Ctrl+H(hidden)",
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

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
