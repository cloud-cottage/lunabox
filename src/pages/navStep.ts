// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 翻页轴（Kevin 2026-12-07 口径①「单序列」）—— **纯函数，唯一口径**：
 * 不计档位，翻页沿「本剧 1..n 集 → 作品池下一条」一条轴流动。
 *
 *   next(+1)  本剧还有下一集 ⇒ ep+1（`kind:"episode"`，OSD `第 k/n 集`）
 *             本剧最后一集（或本剧只有 1 集）⇒ 池内下一条，lineIndex/epIndex 归 0
 *             （`kind:"work"`，OSD `▶ 下一部`；沿用池循环 `% poolCount`，不 clamp 停住）
 *   prev(-1)  非第 1 集 ⇒ ep-1（`kind:"episode"`，OSD `第 k/n 集`）
 *             第 1 集 ⇒ 池内上一条，**固定落第 1 集**（`kind:"work"`，OSD `◀ 上一部`；
 *             不做「上一部最后一集」的异步改集，避免双次取址）
 *
 * 边界（`kind:"edge"`）只在**真的无事可做**时给：池空、池只有 1 条且单集（前/后都一样）、
 * `delta === 0`。edge 携带一条 `hint` 交调用方弹 OSD —— 绝不变成哑键；
 * 反向在「池只有 1 条」时也判 edge（ep0 再往前没有落点，原地重取址等于哑键）。
 *
 * `hint` 里的作品标题纯函数看不到（池只有下标）：`work` 档只给方向标记，
 * 由调用方补 `：<标题>`；`episode` / `edge` 档文案完整。
 */

/** 当前位置：池下标 + 线路下标 + 集下标 */
export type NavPos = {
  index: number;
  lineIndex: number;
  epIndex: number;
};

/** 轴的两段长度：作品池条数、本剧当前线路的集数 */
export type NavSizes = {
  poolCount: number;
  epCount: number;
};

export type NavKind = "episode" | "work" | "edge";

export type NavResult = NavPos & {
  kind: NavKind;
  /** episode = `第 k/n 集`；work = `▶ 下一部` / `◀ 上一部`（标题由调用方补）；edge = 完整提示 */
  hint?: string;
};

/** 非负整数夹取（NaN / 负数 / 越界都回合法区间）；max < 0 时回 0 */
function clampIdx(v: number, max: number): number {
  const hi = Math.max(0, max);
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return Math.min(hi, Math.max(0, Math.trunc(v)));
}

function toCount(v: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;
}

/**
 * 下一落点（`delta > 0` 向后、`< 0` 向前；`0` 原地 edge）。
 * 入参越界先夹回：`index` 夹到 `[0, poolCount-1]`、`epIndex` 夹到 `[0, epCount-1]`。
 */
export function nextNav(pos: NavPos, sizes: NavSizes, delta: number): NavResult {
  const poolCount = toCount(sizes.poolCount);
  const epCount = toCount(sizes.epCount);
  const index = clampIdx(pos.index, poolCount - 1);
  const lineIndex =
    typeof pos.lineIndex === "number" && Number.isFinite(pos.lineIndex) && pos.lineIndex > 0
      ? Math.trunc(pos.lineIndex)
      : 0;
  const epIndex = clampIdx(pos.epIndex, epCount - 1);
  const base = { index, lineIndex, epIndex };

  // 池空：没有可切换的条目（runtime 档首帧）
  if (poolCount <= 0) return { ...base, index: 0, kind: "edge", hint: "没有可切换的条目" };

  const dir = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  if (dir === 0) return { ...base, kind: "edge" };

  if (dir > 0) {
    // 本剧还有下一集
    if (epCount >= 2 && epIndex < epCount - 1) {
      const next = epIndex + 1;
      return { ...base, epIndex: next, kind: "episode", hint: `第 ${next + 1}/${epCount} 集` };
    }
    // 池只有 1 条且单集：没有下一条，也不重取址（避免哑键 / 幽灵刷新）
    if (poolCount === 1 && epCount <= 1) {
      return { ...base, kind: "edge", hint: "只有这一部作品" };
    }
    // 最后一集再往下 ⇒ 池内下一条（循环；单集池的多集作品绕回本剧第 1 集）
    return {
      ...base,
      index: (index + 1) % poolCount,
      lineIndex: 0,
      epIndex: 0,
      kind: "work",
      hint: "▶ 下一部",
    };
  }

  // dir < 0
  if (epIndex > 0) {
    const next = epIndex - 1;
    return { ...base, epIndex: next, kind: "episode", hint: `第 ${next + 1}/${epCount} 集` };
  }
  // 第 1 集再往前：池只有 1 条时没有上一条（原地重取址等于哑键）
  if (poolCount === 1) {
    return { ...base, kind: "edge", hint: "已经是第 1 集" };
  }
  // 池内上一条：**固定落第 1 集**（不做「上一部最后一集」的异步改集）
  return {
    ...base,
    index: (index - 1 + poolCount) % poolCount,
    lineIndex: 0,
    epIndex: 0,
    kind: "work",
    hint: "◀ 上一部",
  };
}

/* ============ 返回栈（C 口径：◀ 上一个 / Alt+← / Backspace） ============ */

/** 栈元素：跳转**之前**压入的当前位置快照（不靠 urn effect，避免自动起播 / 续播误入栈） */
export type NavEntry = {
  /** 当前集 urn（`base#ep`）；恢复时按 base 定位池内条目 */
  urn: string;
  title: string;
  /** 压栈时的池下标（恢复时先验它，再退回 findIndex） */
  index: number;
  lineIndex: number;
  epIndex: number;
};

/** 栈上限（Kevin 口径：20；超出丢最旧的） */
export const NAV_STACK_MAX = 20;

/** 压栈：超上限丢最旧一条 */
export function pushNav(stack: readonly NavEntry[], entry: NavEntry): NavEntry[] {
  const next = stack.concat(entry);
  return next.length > NAV_STACK_MAX ? next.slice(next.length - NAV_STACK_MAX) : next;
}

/** 弹栈：空栈返回 null（调用方据此把「◀ 上一个」置 disabled） */
export function popNav(
  stack: readonly NavEntry[],
): { entry: NavEntry; rest: NavEntry[] } | null {
  if (stack.length === 0) return null;
  return { entry: stack[stack.length - 1], rest: stack.slice(0, -1) };
}
