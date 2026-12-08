// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 播放器键位表（docs §2.4，Kevin 2026-12-06 明确）——**纯函数，唯一口径**。
 *
 *   Space            播放 / 暂停
 *   F                全屏（进 / 出）
 *   Esc              退出全屏（只退不进）
 *   ← / →            5 秒快退 / 快进
 *   Ctrl + ← / →     30 秒快退 / 快进
 *   M                静音
 *   C / X / Z        倍速：C 加速一档、X 复位 1×、Z 减速一档
 *   ↑ / ↓            亮度（不在这里处理：交给 `arrowGesture` 的双击判定）
 *   E                分集面板开关（**仅手上有 >1 集时接管**，见 `KeyOptions`）
 *   PageUp/PageDown  上一集 / 下一集（同上；无分集时不吞键）
 *   Alt + ← / Backspace  返回上一个播放（`prevPlay`，宿主接返回栈；见下「早退规则」的例外）
 *
 * Esc 的冲突规则：面板打开时 **Player 先判 `episodesOpen`** —— Esc 只关面板、不退全屏。
 *
 * 早退规则：输入框聚焦由调用方判；meta 一律不接管（系统快捷键优先）、alt 原则上也不接管，
 * **唯一例外是 Alt+←（macOS / 浏览器「后退」的键面）** —— 它要派发 `prevPlay`，
 * 故在 meta/alt 早退之前单独放行（仍要求不带 meta/ctrl）。Ctrl **只在方向键上**有意义，
 * 其余组合放行给系统。
 */

export type PlayerAction =
  | { kind: "togglePlay" }
  | { kind: "seek"; delta: number }
  | { kind: "toggleMute" }
  | { kind: "toggleFullscreen" }
  | { kind: "exitFullscreen" }
  | { kind: "rate"; step: -1 | 0 | 1 }
  /** E：开关分集面板（只有手上有 >1 集才接管，见 `KeyOptions.hasEpisodes`） */
  | { kind: "toggleEpisodes" }
  /** PageUp / PageDown：上一集 / 下一集（同样只在有多集时接管） */
  | { kind: "episodeStep"; delta: -1 | 1 }
  /** Alt+← / Backspace：返回上一个播放（宿主的返回栈，见 Home 的 `goBack`） */
  | { kind: "prevPlay" };

export type KeyLike = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
};

/**
 * `actionFor` 的开关参数（分集相关键位的唯一闸门）：
 * `hasEpisodes` = 手上有 **>1 集**可切（宿主没传 episodes 或只有 1 集 ⇒ false）。
 * false 时 E / PageUp / PageDown 一律返回 null ⇒ **不接管、不 preventDefault**
 * （无分集的播放器实例绝不吞键）。
 *
 * Esc 的冲突规则（分集面板 vs 退全屏）不在这里分支，口径是：
 * **Player 的 `exitFullscreen` 先判 `episodesOpen`，面板开着时 Esc 只关面板、不退全屏**
 * （面板自己也有 Esc 关闭，两者幂等）。
 */
export type KeyOptions = {
  hasEpisodes?: boolean;
};

/** ←/→ 单次步长（秒） */
export const SEEK_STEP = 5;
/** Ctrl+←/→ 单次步长（秒） */
export const SEEK_STEP_FAST = 30;

/** 亮度键：由 `arrowGesture` 处理（单按调亮度、连续双击换片） */
export function isBrightnessKey(e: KeyLike): boolean {
  return e.key === "ArrowUp" || e.key === "ArrowDown";
}

/** 键 → 动作；不接管返回 null（调用方据此早退，绝不 preventDefault） */
export function actionFor(e: KeyLike, opts: KeyOptions = {}): PlayerAction | null {
  // 早退规则的**唯一例外**：Alt+←（且不带 meta/ctrl）= 返回上一个播放。
  // 放在 meta/alt 早退之前，否则「后退」永远进不来；meta+← 仍归系统（浏览器历史后退）。
  if (e.altKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowLeft") {
    return { kind: "prevPlay" };
  }
  if (e.metaKey || e.altKey) return null;
  const k = e.key;

  // 方向键：Ctrl 与否决定 5s / 30s
  if (k === "ArrowLeft" || k === "ArrowRight") {
    const step = e.ctrlKey ? SEEK_STEP_FAST : SEEK_STEP;
    return { kind: "seek", delta: k === "ArrowLeft" ? -step : step };
  }

  // 其余键一律不吃 Ctrl（Ctrl+M / Ctrl+F / Ctrl+PageUp 等属于系统）
  if (e.ctrlKey) return null;

  // 分集键的唯一闸门：没有 >1 集就不接管（不吞键）
  const hasEpisodes = opts.hasEpisodes === true;

  switch (k) {
    case " ":
    case "Spacebar":
      return { kind: "togglePlay" };
    case "Escape":
      return { kind: "exitFullscreen" };
    case "f":
    case "F":
      return { kind: "toggleFullscreen" };
    case "m":
    case "M":
      return { kind: "toggleMute" };
    case "c":
    case "C":
      return { kind: "rate", step: 1 };
    case "x":
    case "X":
      return { kind: "rate", step: 0 };
    case "z":
    case "Z":
      return { kind: "rate", step: -1 };
    case "e":
    case "E":
      return hasEpisodes ? { kind: "toggleEpisodes" } : null;
    case "PageUp":
      return hasEpisodes ? { kind: "episodeStep", delta: -1 } : null;
    case "PageDown":
      return hasEpisodes ? { kind: "episodeStep", delta: 1 } : null;
    case "Backspace":
      // 返回上一个播放（输入框聚焦的早退在 useShortcuts；Ctrl/Alt+Backspace 归系统）
      return { kind: "prevPlay" };
    default:
      return null;
  }
}

/**
 * 分发闸门（`useShortcuts` 唯一口径，Kevin ④a）：**锁定只禁播放类操作，不禁退出全屏**。
 *
 * `enabled` = `!locked`。锁定时仍放行两个全屏动作 ——
 * `exitFullscreen`（Esc）与 `toggleFullscreen`（F / 画面双击）——
 * 否则锁定态下 ESC 完全退不出全屏（把用户锁死在全屏里）。
 * 其余动作（播放/seek/静音/倍速/亮度/分集/返回）锁定时一律 false：调用方据此
 * 早退，**不 preventDefault、不分发**（不吞键）。
 */
export function dispatchAllowed(action: PlayerAction | null, enabled: boolean): boolean {
  if (!action) return false;
  if (enabled) return true;
  return action.kind === "exitFullscreen" || action.kind === "toggleFullscreen";
}

/** 一次按键的落点（`planKey` 的四态） */
export type KeyPlan = "ignore" | "prevent-only" | "brightness" | "dispatch";

/**
 * 一次按键的落点（纯函数，`useShortcuts` 的唯一判定口）。
 *
 * **为什么要有 `prevent-only`**：只要这个键**属于播放器键位表**，调用方就必须先
 * `preventDefault()` 再判权限 —— 否则锁定态下我们“认领”了 Space 却没吃掉默认行为，
 * 浏览器会对已聚焦的 `<video>` 执行原生 play/pause（实测「锁定后被 Space 绕过」）。
 * 所以顺序固定为：**先认领（prevent）→ 再决定动不动手**。
 *
 *  - `ignore`：不属于我们的键（不 prevent、不吞键，与既有红线一致）
 *  - `brightness`：裸 ↑/↓ 且未锁定（交给 `arrowGesture` 判单击/双击）
 *  - `dispatch`：`actionFor` 有动作且过了 `dispatchAllowed` 闸
 *  - `prevent-only`：键是我们的、但被权限闸挡下（锁定且非全屏类；或锁定的亮度键）
 */
export function planKey(
  e: KeyLike,
  opts: KeyOptions = {},
  enabled = true,
): KeyPlan {
  if (isBrightnessKey(e) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    return enabled ? "brightness" : "prevent-only";
  }
  const action = actionFor(e, opts);
  if (!action) return "ignore";
  return dispatchAllowed(action, enabled) ? "dispatch" : "prevent-only";
}

/** 倍速档位（与控制栏菜单同源；C/X/Z 在这条轴上级进） */
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/**
 * 倍速步进：`step` = -1 减速 / +1 加速 / 0 复位 1×。
 * 越界夹在两端（不会绕回，避免 2× 再按一下变 0.5× 的错觉）。
 */
export function stepRate(current: number, step: -1 | 0 | 1): number {
  if (step === 0) return 1;
  // 找最接近的档位（video.playbackRate 可能是 1.0000001 这类浮点）
  let idx = 0;
  let best = Number.POSITIVE_INFINITY;
  RATES.forEach((r, i) => {
    const d = Math.abs(r - current);
    if (d < best) {
      best = d;
      idx = i;
    }
  });
  const next = Math.min(RATES.length - 1, Math.max(0, idx + step));
  return RATES[next];
}
