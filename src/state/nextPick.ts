// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * **「下一个播什么」的唯一判定**（Kevin 2026-12-09）。
 *
 * 输入三组状态 + 三份候选（同类 / 剧集 / 自选），输出一个动作。纯函数、零副作用，
 * 宿主（Home）只负责把动作落到路由 / 分集 / 重播上。
 *
 * 判定表（`loop` 先行，它决定「要不要往下走」）：
 *
 * | loop_status | list_status | view_status | 结果 |
 * |---|---|---|---|
 * | `single` | 任意 | 任意 | 重播当前（`replay`） |
 * | `list` | `custom` | 任意 | 自选列表的下一条（环形）；表空 ⇒ 停 |
 * | `list` | `nature` | `series` | 下一集；已是最后一集 ⇒ **切成类视图** + 同类下一个 |
 * | `list` | `nature` | `genre` | 同类下一个（环形） |
 *
 * 口径细节：
 *  - 同类下一个按 `workIndex`（当前作品在舞台条目里的下标）环形推进；
 *  - 集视图的「下一集」按剧集数组顺序，不环形（最后一集就是最后一集）；
 *  - 自选列表里找不到当前 urn ⇒ 从表头开始（用户可能刚把当前片移出表）。
 */

import type { ListStatus, LoopStatus, ViewStatus } from "./lists";

export type NextAction =
  /** 重播当前（单视频循环） */
  | { kind: "replay"; reason: "single_loop" }
  /** 换到某条 urn；`view` 有值表示同时要把 view_status 切过去 */
  | { kind: "urn"; urn: string; reason: "episode" | "sibling" | "custom"; view?: ViewStatus }
  /** 没得播了（自选列表空 / 没有任何候选） */
  | { kind: "stop"; reason: "empty" };

export type NextInput = {
  loop: LoopStatus;
  listStatus: ListStatus;
  view: ViewStatus;
  /** 当前 urn（用于在自选列表里定位） */
  currentUrn: string;
  /** 当前作品在同类候选里的下标（越界会被钳住） */
  workIndex: number;
  /** 同类候选（每条一个作品的 urn；顺序 = 舞台顺序） */
  siblings: readonly string[];
  /** 当前作品的剧集 urn（有序；单集作品就是 [当前] ） */
  episodes: readonly string[];
  /** 当前集在剧集里的下标 */
  epIndex: number;
  /** 自选播放列表（顺序 = 添加顺序） */
  custom: readonly string[];
};

/** 按 addressKey 比较（评级字母不参与）—— 与 `state/lists` 同口径，这里自带一份避免成环 */
export function sameIdentity(a: string, b: string): boolean {
  return identityOf(a) === identityOf(b);
}

function identityOf(urn: string): string {
  const hash = urn.indexOf("#");
  const head = hash < 0 ? urn : urn.slice(0, hash);
  const rest = hash < 0 ? "" : urn.slice(hash);
  const m = /^ppp:\/\/([a-z])\/(.*)$/i.exec(head);
  return `${m ? `ppp://*/${m[2]}` : head}${rest}`;
}

function pickSibling(input: NextInput): NextAction {
  const { siblings, workIndex } = input;
  if (siblings.length === 0) return { kind: "stop", reason: "empty" };
  const at = Math.min(Math.max(workIndex, 0), siblings.length - 1);
  const next = siblings[(at + 1) % siblings.length];
  return next ? { kind: "urn", urn: next, reason: "sibling" } : { kind: "stop", reason: "empty" };
}

function pickCustom(input: NextInput): NextAction {
  const list = input.custom;
  if (list.length === 0) return { kind: "stop", reason: "empty" };
  const at = list.findIndex((urn) => sameIdentity(urn, input.currentUrn));
  const next = at < 0 ? list[0] : list[(at + 1) % list.length];
  return next ? { kind: "urn", urn: next, reason: "custom" } : { kind: "stop", reason: "empty" };
}

export function pickNext(input: NextInput): NextAction {
  if (input.loop === "single") return { kind: "replay", reason: "single_loop" };
  if (input.listStatus === "custom") return pickCustom(input);

  // 自然播放列表
  if (input.view === "series") {
    const { episodes, epIndex } = input;
    const nextEp = episodes[epIndex + 1];
    if (nextEp) return { kind: "urn", urn: nextEp, reason: "episode" };
    /**
     * 剧集播完 ⇒ **切成类视图并接着播同类下一个**（Kevin 口径：不是停下）。
     * 同类也空 ⇒ 只剩「停」。
     */
    const sibling = pickSibling(input);
    if (sibling.kind === "urn") return { ...sibling, view: "genre" };
    return { kind: "stop", reason: "empty" };
  }
  return pickSibling(input);
}
