// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * PageUp / PageDown 的落点计算（纯函数，单测直打）。
 *
 * **口径：夹取，不循环** —— 对齐 HGhub：最后一集再「下一集」原地不动（HGhub 那里是把
 * 「下一集」按钮置灰），而不是跳回第 1 集（在第 1 集按 PageUp 直接跳到大结局，
 * 用户会读成「跳错集」）。`Player` 在落点不变时给一条 OSD 提示，避免变成哑键。
 *
 * `current` 越界（负值 / ≥ count）先夹回合法区间；`count ≤ 0` 恒返回 0。
 */
export function stepEpisodeIndex(current: number, count: number, delta: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const last = count - 1;
  const cur = Number.isFinite(current) ? Math.min(last, Math.max(0, Math.trunc(current))) : 0;
  const dir = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  return Math.min(last, Math.max(0, cur + dir));
}

/** 边界可达的文案（供 OSD 用）；不在边界返回 null */
export function edgeHint(index: number, count: number, delta: number): string | null {
  // ≤1 集没有「下一集/上一集」可言（`episodeStep` 在那里也早退）：不给任何边界文案
  if (!Number.isFinite(count) || count <= 1) return null;
  if (delta > 0 && index >= count - 1) return "已是最后一集";
  if (delta < 0 && index <= 0) return "已是第一集";
  return null;
}
