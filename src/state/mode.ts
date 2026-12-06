// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 三态模式机（docs/模式与快捷键设计.md §一）：普通 / 无痕 / 隐藏。
 *
 * 硬约束（红线）：
 *  - **纯内存**：不读不写 localStorage / sessionStorage / cookie / URL —— 重启必回普通；
 *  - 转换只经 `applyModeAction`：退出无痕 ⇒ 隐藏强制关闭；普通态收到 hidden 动作直接忽略；
 *  - 所有持久化写入必须过 `canWriteHistory()` / `canWriteProgress()` 两道闸（仅 normal 放行）。
 *
 * 事件来源：Tauri `mode-action`（Rust 全局热键，payload `{action, bossHidden?}`）；
 * 浏览器预览下 `listen` 会 reject → 调用方 try/catch 静默降级，仅保留 keydown 兜底（本地调试用）。
 * 老板键 `boss` 是正交显示态：只隐藏/恢复窗口，**不改模式**。
 */

export type Mode = "normal" | "incognito" | "hidden";

/** 与 Tauri `mode-action` payload.action 同构（boss 为正交显示态） */
export type ModeAction = "boss" | "incognito" | "hidden";

let mode: Mode = "normal";

const listeners = new Set<(m: Mode) => void>();

/** 当前模式（纯内存读取，无任何持久化） */
export function getMode(): Mode {
  return mode;
}

/**
 * 直接设定模式（UI 初始化 / 单测复位用）。
 * 业务转换请走 `applyModeAction` —— 那里才实现不变量。
 */
export function setMode(next: Mode): void {
  if (next === mode) return;
  mode = next;
  for (const fn of listeners) {
    try {
      fn(mode);
    } catch {
      /* 单个订阅者抛错不影响其余订阅者 */
    }
  }
}

/** 订阅模式变化；返回退订函数（useSyncExternalStore 用） */
export function subscribeMode(fn: (m: Mode) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 历史写入闸：仅普通态放行（无痕 / 隐藏一律零写入） */
export function canWriteHistory(): boolean {
  return mode === "normal";
}

/** 进度写入闸：仅普通态放行（无痕 / 隐藏一律零写入） */
export function canWriteProgress(): boolean {
  return mode === "normal";
}

/**
 * 模式转换（M-1 六条路径）：
 *  1. 普通 + incognito → 无痕
 *  2. 无痕   + incognito → 普通
 *  3. 隐藏   + incognito → 普通（退出无痕 ⇒ 隐藏强制关闭，状态继承单向）
 *  4. 无痕   + hidden → 隐藏
 *  5. 隐藏   + hidden → 无痕
 *  6. 普通   + hidden → **直接忽略**（不闪、不提示、不写日志）
 * `boss` 不改模式（正交显示态，窗口可见性由 Rust 壳层负责）。
 *
 * 返回转换后的模式。
 */
export function applyModeAction(action: ModeAction, _bossHidden?: boolean): Mode {
  if (action === "boss") return mode;
  if (action === "incognito") {
    // 普通 → 无痕；无痕/隐藏 → 普通（隐藏在此被强制关闭）
    setMode(mode === "normal" ? "incognito" : "normal");
    return mode;
  }
  if (mode === "normal") return mode; // 路径 6：忽略
  setMode(mode === "incognito" ? "hidden" : "incognito"); // 路径 4 / 5
  return mode;
}
