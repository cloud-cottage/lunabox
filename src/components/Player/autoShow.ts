// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 全屏控制栏的**自动显示窗口**（Kevin 定名，2026-12-08）——纯函数，唯一口径。
 *
 *   起播窗口（start window）：每次「开始播放」（play 事件从暂停/未播 → 播放，
 *     包括拖动 seek 后续播、切集/切作品起播）后的 0–3s。
 *   收尾窗口（end window）：`duration - current ≤ 3s` 且正在播放（duration>0 时才算），
 *     直到 `ended`。
 *   合称**自动显示窗口（auto-show windows）**。
 *
 * 本文件只负责「时间窗 + 暂停 + ended」这半边判定；热区唤出（左下角 160×160）、
 * hover 控制栏常驻、离开热区 2s 宽限由 `Player.tsx` 合成进 `data-fs-reveal`。
 * 显隐的 CSS 落地见 styles.css（`html[data-fullscreen="1"] … data-fs-reveal …`）。
 */

/** 自动显示窗口默认时长：起播 0–3s、收尾剩余 ≤3s（Kevin 口径，单位 ms） */
export const AUTO_SHOW_MS = 3000;

/** `shouldAutoShow` 的入参（时间一律是 epoch ms，与 `Date.now()` 同源） */
export type AutoShowState = {
  /** 正在播放（`<video>` play/pause 回写；演示占位由 Player 直接置位） */
  playing: boolean;
  /** 暂停过（起播后 pause ⇒ true；下次 play 清零）——暂停代表用户要操作 */
  paused: boolean;
  /** `ended` 已发生，直到下一次播放前保持显示 */
  ended: boolean;
  /** 当前播放位置（秒；未知为 0） */
  current: number;
  /** 总时长（秒；未知为 0） */
  duration: number;
  /** 起播时刻（epoch ms）；尚未起播 = null */
  playStartedAt: number | null;
  /** 判定时刻（epoch ms） */
  now: number;
};

/**
 * 起播窗口：`playStartedAt` 起 `ms`（默认 3000）毫秒内为 true。
 *
 * 边界（Kevin 指定要测）：elapsed = 0 ⇒ true、3.000s ⇒ true、3.001s ⇒ false。
 * `playStartedAt` 为 null / 非数（尚未起播）⇒ false。
 * `now` 早于 `playStartedAt`（同帧渲染、时钟回拨）按「刚起播」算 ⇒ true，
 * 否则起播后第一帧会因状态晚一拍闪灭。
 */
export function inStartWindow(
  playStartedAt: number | null | undefined,
  now: number,
  ms: number = AUTO_SHOW_MS,
): boolean {
  if (playStartedAt == null || !Number.isFinite(playStartedAt)) return false;
  if (!Number.isFinite(now)) return false;
  return now - playStartedAt <= ms;
}

/**
 * 收尾窗口：`duration - current ≤ ms`（默认 3000）为 true。
 *
 * **单位**：`current` / `duration` 是秒，`ms` 是毫秒 —— 比较前先把秒差换成毫秒
 * （`(duration - current) * 1000 ≤ ms`），否则 100s 剩余会被 3000ms 的阈值误判进窗。
 * 边界：剩余 3.000s ⇒ true、3.001s ⇒ false。
 * **时长未知（duration ≤ 0）⇒ false**（Kevin 口径：duration>0 时才算）；
 * 非有限数（NaN/Infinity）一律 false。`current` 越过 `duration`（负剩余）算窗口内
 * （已到片尾，等 `ended` 接手）。
 */
export function inEndWindow(
  current: number,
  duration: number,
  ms: number = AUTO_SHOW_MS,
): boolean {
  if (!Number.isFinite(duration) || !Number.isFinite(current)) return false;
  if (duration <= 0) return false;
  return (duration - current) * 1000 <= ms;
}

/**
 * 自动显示窗口总判（时间窗 + 暂停 + ended 这半边；热区/hover 另行合成）：
 *
 *   1. `ended` ⇒ 显示（保持到下一次播放）；
 *   2. `paused` ⇒ 显示（暂停代表用户要操作）；
 *   3. 未在播（既非播放也非暂停/ended 的初始态）⇒ 不显示（默认隐藏）；
 *   4. 播放中 ⇒ 起播窗口 **或** 收尾窗口任一命中即显示。
 */
export function shouldAutoShow(s: AutoShowState): boolean {
  if (s.ended) return true;
  if (s.paused) return true;
  if (!s.playing) return false;
  return (
    inStartWindow(s.playStartedAt, s.now) || inEndWindow(s.current, s.duration)
  );
}
