// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 候选流（**备用域名 / 备用地址**）自动切换的判定（Kevin 2026-12-09）。
 *
 * 背景：协议里一集可以给多条候选流（`episodes[].urls` → `playback().streams`，常见形态是同一条
 * 内容在多个域名上）。播放器之前只认 `streams[0]`：主域名不可达就停在错误占位，不会切备用。
 *
 * 判定是纯函数（本文件）——「切不切、切到第几条、提示什么」都在这里，UI 只负责执行，
 * 这样候选游标的行为可以单测（不必起播放器）。
 */

export type FailoverPlan = {
  /** 下一条候选的下标 */
  next: number;
  /** 画面中央 OSD 的提示文案 */
  message: string;
};

/**
 * 给出下一步动作；`null` = 没有备用可切（已在最后一条 / 候选列表为空）。
 *
 * @param current 当前正在用的候选下标
 * @param total   候选总数（`streams.length`）
 */
export function planFailover(current: number, total: number): FailoverPlan | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(current) || current < 0) return null;
  const next = Math.floor(current) + 1;
  if (next >= total) return null;
  return { next, message: `主地址不可达，已切备用（${next + 1}/${total}）` };
}

/** 当前候选下标（越界一律夹回去：候选表被换掉的那一帧也不会读到 undefined） */
export function clampStreamIndex(index: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.floor(index), total - 1);
}
