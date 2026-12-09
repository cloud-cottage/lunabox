// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 「上一次在播放窗口里看的是哪条」——纯内存（与 mode.ts / categoryPanel.ts 同一套路，零持久化）。
 *
 * 唯一用途：主页面（分类页）按 Esc 退出时回到**刚才那个播放窗口**（Kevin 2026-12-09），
 * 而不是回到一个随机条目。无痕 / 隐身态因此天然不留痕：重启即空。
 *
 * 记的是 `{ urn, peerId }` 两件：urn 用于 `/?urn=` 定位；peerId 用于出口处过一次
 * `isSourceVisible()` —— 切走模式后该源已不可见（如成人源退出隐藏态）时不许再指回去。
 */

export type LastPlay = {
  /** 播放窗口当前的目标地址（`ppp://…` 或 fixture 档的 `search:…`） */
  urn: string;
  /** 该条目所属源（可见性校验用；空串 = 无从校验，按不可见处理） */
  peerId: string;
};

let last: LastPlay | null = null;

/** 记录下来；`urn` 为空（取数中 / 空态）时保持上一次不动 */
export function setLastPlay(next: LastPlay | null): void {
  if (!next || !next.urn) return;
  last = { urn: next.urn, peerId: next.peerId };
}

/** 读取；null = 还没有任何播放窗口记录 */
export function getLastPlay(): LastPlay | null {
  return last;
}

/** 复位（单测用；业务不需要清） */
export function resetLastPlay(): void {
  last = null;
}

/**
 * 「回到播放窗口」的落点（纯函数，供主页面 Esc 用）：
 *  有记录且该源当前可见 ⇒ `/?urn=<urn>`（回到刚才那条）；
 *  无记录 / 源已不可见（如退出隐藏态后的成人源）⇒ `/?urn=`（播放窗口默认条目）。
 * 注意裸 `/` 会被路由重定向到主页面（分类页），所以必须带 `?urn=`。
 */
export function backToPlayerTarget(
  record: LastPlay | null,
  isVisible: (peerId: string) => boolean,
): string {
  if (!record || !record.urn || !record.peerId) return "/?urn=";
  if (!isVisible(record.peerId)) return "/?urn=";
  return `/?urn=${encodeURIComponent(record.urn)}`;
}
