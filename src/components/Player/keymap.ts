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
 *
 * 早退规则：输入框聚焦由调用方判；meta / alt 一律不接管（系统快捷键优先）。
 * Ctrl **只在方向键上**有意义，其余组合放行给系统。
 */

export type PlayerAction =
  | { kind: "togglePlay" }
  | { kind: "seek"; delta: number }
  | { kind: "toggleMute" }
  | { kind: "toggleFullscreen" }
  | { kind: "exitFullscreen" }
  | { kind: "rate"; step: -1 | 0 | 1 };

export type KeyLike = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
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
export function actionFor(e: KeyLike): PlayerAction | null {
  if (e.metaKey || e.altKey) return null;
  const k = e.key;

  // 方向键：Ctrl 与否决定 5s / 30s
  if (k === "ArrowLeft" || k === "ArrowRight") {
    const step = e.ctrlKey ? SEEK_STEP_FAST : SEEK_STEP;
    return { kind: "seek", delta: k === "ArrowLeft" ? -step : step };
  }

  // 其余键一律不吃 Ctrl（Ctrl+M / Ctrl+F 等属于系统）
  if (e.ctrlKey) return null;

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
    default:
      return null;
  }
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
