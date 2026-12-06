// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

//! 端到端自测用探针二进制：起一个真实本地代理，把 port+token 写进文件。
//! 用法: proxy_probe <out-file> [--allow-loopback]
//! --allow-loopback 仅用于 dev 自测（上游是 127.0.0.1 的临时静态源），Tauri 壳恒为 false。
use std::io::Write;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out_path = args
        .get(1)
        .cloned()
        .unwrap_or_else(|| panic!("usage: proxy_probe <out-file> [--allow-loopback]"));
    let allow_loopback = args.iter().any(|a| a == "--allow-loopback");

    let token = flowplayer_lib::proxy::random_token(32);
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind 127.0.0.1 failed");
    let port = listener.local_addr().expect("local_addr").port();
    listener.set_nonblocking(true).expect("set_nonblocking");

    let mut f = std::fs::File::create(&out_path).expect("create out file");
    writeln!(f, "{port} {token}").expect("write out file");
    f.flush().expect("flush out file");

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    rt.block_on(async move {
        let l = tokio::net::TcpListener::from_std(listener).expect("from_std");
        eprintln!("[probe] proxy listening on 127.0.0.1:{port} allow_loopback={allow_loopback}");
        if let Err(e) = flowplayer_lib::proxy::serve(l, token, allow_loopback).await {
            eprintln!("[probe] serve error: {e}");
        }
    });
}
