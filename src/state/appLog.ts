// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 应用内留痕（Kevin 2026-12-09：「分类菜单点视频，home 不切换」在真机上复现不了）。
 *
 * 为什么要有：release 包里没有 devtools，用户报「点了没反应」时双方都看不到任何证据。
 * 这里把**播放链路**的四个关键点写进宿主日志（与深链共用 `~/Library/Logs/LunaBox/deeplink.log`，
 * 一次取证只看一个文件）：
 *   1. `click <urn>`      —— 用户点了哪个条目
 *   2. `target <urn>`     —— 舞台认下的目标（换片是否被采纳）
 *   3. `playback …`       —— 取址成功 / 失败（失败带错误文案）
 *   4. `media …`          —— 播放器是否真的挂上了媒体 / 报什么错
 *
 * 非 Tauri 环境（浏览器预览 / 单测）只走 `console.info`，零副作用。
 */
type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

let invokeCached: Invoke | null | undefined;

async function getInvoke(): Promise<Invoke | null> {
  if (invokeCached !== undefined) return invokeCached;
  try {
    const mod = await import("@tauri-apps/api/core");
    invokeCached = mod.invoke as Invoke;
  } catch {
    invokeCached = null;
  }
  return invokeCached;
}

/** 同步入口：不阻塞调用方，宿主不可用就只打 console */
export function appLog(line: string): void {
  try {
    console.info(`[app] ${line}`);
  } catch {
    /* 无 console */
  }
  void getInvoke()
    .then((invoke) => {
      if (!invoke) return;
      return invoke("deeplink_log", { line });
    })
    .catch(() => {
      /* 宿主没这个 command / 写盘失败：日志不是关键路径 */
    });
}
