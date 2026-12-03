//! 流播 FlowPlayer — Tauri 壳 + 宿主内置本地 HTTP 媒体代理。
pub mod proxy;

use serde::Serialize;
use tauri::Manager;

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

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![proxy_info])
        .setup(|app| {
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
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
