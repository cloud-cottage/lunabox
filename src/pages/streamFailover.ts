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

import type { SourceHealth } from "../state/sourceHealth";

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
/* ---------------- 域名级排序 / 全失败判定（Kevin 2026-12-09，A 版） ---------------- */

/** 取一条候选流的 host（解析失败 ⇒ ""：没有域名可记，也就不参与排序） */
export function hostOfUrl(url: string | undefined | null): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * 按域名健康度重排候选：**退避中的域名沉底，但一条都不删**。
 *
 * 与导入侧 `orderByHealth` 同口径（那里是「沉底不跳过」），区别只在退避阶梯更短
 * （`MEDIA_BACKOFF_STEPS_MS`）。稳定排序：同档内保持原声明顺序，源的意图不被改写。
 *
 * @param urls   候选地址（`playback().streams[].url`）
 * @param health 该源的 `{host: SourceHealth}`（`healthFor(identity)`）
 * @param now    epoch ms，便于单测注入
 */
export function orderByHostHealth<T extends { url?: string }>(
  urls: readonly T[],
  health: Record<string, SourceHealth | undefined> | null | undefined,
  now: number,
): T[] {
  const sinking = (u: T): boolean => {
    const h = health?.[hostOfUrl(u.url)];
    return typeof h?.backoffUntil === "number" && h.backoffUntil > now;
  };
  return [...urls.filter((u) => !sinking(u)), ...urls.filter(sinking)];
}

/** 所有候选域名是否都还在退避里（= 源级故障，才值得升级提示） */
export function allHostsInBackoff<T extends { url?: string }>(
  urls: readonly T[],
  health: Record<string, SourceHealth | undefined> | null | undefined,
  now: number,
): boolean {
  if (urls.length === 0) return false;
  return urls.every((u) => {
    const h = health?.[hostOfUrl(u.url)];
    return typeof h?.backoffUntil === "number" && h.backoffUntil > now;
  });
}

/** 最早可重试时间（毫秒 epoch）；没有任何退避 ⇒ null。文案用 */
export function soonestRetryAt<T extends { url?: string }>(
  urls: readonly T[],
  health: Record<string, SourceHealth | undefined> | null | undefined,
): number | null {
  let soonest: number | null = null;
  for (const u of urls) {
    const at = health?.[hostOfUrl(u.url)]?.backoffUntil ?? 0;
    if (at > 0 && (soonest === null || at < soonest)) soonest = at;
  }
  return soonest;
}
