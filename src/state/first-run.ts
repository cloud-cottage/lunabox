// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 首次启动演示源 + 版权提示（Kevin 2026-12-07 裁定）：
 *  - 首次启动自动把 jsdelivr 上的 `ppp_bili_kn` 演示源写进注册表（`verify: "pending"`，
 *    manifest 仓还空着会 404 —— 只标 pending，**不联网、不因此崩溃**）；
 *  - 同时弹一次版权告知弹窗（`FirstRunNoticeHost`）：「同意并继续」保留源，
 *    「取消并移除」留墓碑；两者都把 `flow.firstRunDemo` 写成 `"settled"`，**保证只弹一次**。
 *
 * 持久化两个键：
 *  - `flow.firstRunDemo`：`"settled"` = 已处理过（缺键 / 坏值 = 未处理，安全侧会再弹）；
 *  - 源条目本身走 `flow.sources`（复用 `sources.ts` 的读写与墓碑语义）。
 *
 * **去重按 `origin` 而不是 peerId**：`peerId: "bili_kn"` 在真 manifest 落地前是占位，
 * 日后真导入可能换 peerId —— 按 origin 判重可避免同一来源出现两条。
 *
 * 纯 localStorage，无网络。
 */
import {
  loadSources,
  removeSource,
  saveSources,
  type SourceEntry,
} from "./sources";

/** 首次运行判定键：`"settled"` 即已处理过（弹窗已答、源已定去留） */
export const FIRST_RUN_KEY = "flow.firstRunDemo";

/**
 * 首次启动演示源（占位条目，纯数据、无网络）。
 *
 * `peerId: "bili_kn"` 是**占位**：真 manifest（`ppp_bili_kn` 仓）落地前没有权威 peerId，
 * 所以任何写入 / 去重 / 移除都以 `origin` 为准，peerId 只作为 `removeSource` 的墓碑句柄。
 */
export const DEMO_SOURCE: SourceEntry = {
  peerId: "bili_kn",
  name: "哔哩哔哩知识",
  version: "1.0.0",
  origin:
    "https://cdn.jsdelivr.net/gh/co-drink/ppp_bili_kn@main/manifest.json",
  tier: "L1",
  risk: "safe",
  description: "哔哩哔哩知识演示源（PPP 可插拔载荷演示，非官方内容）",
  capabilities: ["browse", "search", "detail", "playback"],
  // manifest 仓还空（404）：保持 pending，等 Runtime 真加载后再判 ok / fail
  verify: "pending",
  enabled: true,
  importedAt: Date.now(),
};

/** 是否已 settled（缺键 / 坏值 / 存储不可用 ⇒ 未处理：安全侧会再弹一次） */
function isSettled(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_KEY) === "settled";
  } catch {
    return false;
  }
}

/* ---------------- 弹窗状态（与 state/adult.ts 同风格：get / subscribe / request / settle） ---------------- */

let pending = false;
const listeners = new Set<() => void>();

function broadcast(): void {
  for (const cb of listeners) cb();
}

/** 订阅「是否该弹首次提示」；返回退订函数 */
export function subscribeFirstRunDemo(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** 当前是否该弹（宿主组件的快照源） */
export function getFirstRunPrompt(): boolean {
  return pending;
}

/** 手动请求弹一次（已 settled 则静默无事）；一般由 `ensureFirstRunDemo()` 触发 */
export function requestFirstRunDemo(): void {
  if (isSettled() || pending) return;
  pending = true;
  broadcast();
}

/**
 * 首次启动判定（App 启动时调一次，仅浏览器环境）：
 *  - 已 settled ⇒ 什么都不做，返回 `false`（不写源、不弹窗）；
 *  - 未 settled ⇒ 注册表里**没有同 `origin` 条目**才写入演示源（启用、留 pending），
 *    并置弹窗待弹，返回 `true`（重复调用按 origin 去重，不会写出第二条）。
 */
export function ensureFirstRunDemo(): boolean {
  if (isSettled()) return false;
  try {
    const list = loadSources();
    if (!list.some((s) => s.origin === DEMO_SOURCE.origin)) {
      saveSources([...list, { ...DEMO_SOURCE }]);
    }
  } catch {
    /* 存储不可用：弹窗照弹（告知义务不依赖写入成败） */
  }
  if (!pending) {
    pending = true;
    broadcast();
  }
  return true;
}

/**
 * 用户答完弹窗：
 *  - `accept=true` 保留演示源（不动它）；
 *  - `accept=false` 调 `removeSource(DEMO_SOURCE.peerId)` 留墓碑（收藏 / 历史不清）；
 *  两者都写 `flow.firstRunDemo="settled"` 并关掉弹窗 —— 保证只弹一次。
 */
export function settleFirstRunDemo(accept: boolean): void {
  if (!accept) removeSource(DEMO_SOURCE.peerId);
  try {
    localStorage.setItem(FIRST_RUN_KEY, "settled");
  } catch {
    /* 存储不可用：本次会话内 pending 已关，下次启动可能再弹一次（告知优先） */
  }
  pending = false;
  broadcast();
}
