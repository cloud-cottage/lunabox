// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * **三组播放状态 + 自选播放列表**（Kevin 2026-12-09 播放窗口改造）。
 *
 * 术语（与 Kevin 的口径逐字对齐）：
 *  - `list_status`  当前播放清单：`nature`（自然播放列表）/ `custom`（自选播放列表），二者必居其一；
 *  - `view_status`  视图状态：`genre`（类视图，默认）/ `series`（集视图）；
 *  - `loop_status`  循环状态：`single`（单视频循环）/ `list`（列表循环，默认）。
 *
 * `nature_list` **不落盘**：它是派生的 —— 类视图下 = 当前视频的同类（舞台条目），
 * 集视图下 = 当前作品的剧集清单（有序）。`custom_list` 才落盘，顺序 = 用户添加顺序（旧 → 新）。
 *
 * 状态全部走 localStorage（与 `state/settings` 同风格，纯 TS 无 React 依赖），
 * 任何写入都广播 `flow:lists-changed`，让播放页与控件同步刷新。
 */

export type ListStatus = "nature" | "custom";
export type ViewStatus = "genre" | "series";
export type LoopStatus = "single" | "list";

export const LIST_STATUS_KEY = "flow.listStatus";
export const VIEW_STATUS_KEY = "flow.viewStatus";
export const LOOP_STATUS_KEY = "flow.loopStatus";
/** 自选播放列表：urn 数组，顺序 = 添加顺序（末尾最新） */
export const CUSTOM_LIST_KEY = "flow.customList";
/** 状态 / 清单变更广播（播放页订阅后重读，不用刷新页面） */
export const LISTS_CHANGED = "flow:lists-changed";

export const LIST_STATUSES: readonly ListStatus[] = ["nature", "custom"];
export const VIEW_STATUSES: readonly ViewStatus[] = ["genre", "series"];
export const LOOP_STATUSES: readonly LoopStatus[] = ["single", "list"];

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function broadcast(): void {
  try {
    window.dispatchEvent(new Event(LISTS_CHANGED));
  } catch {
    /* 非浏览器环境（单测 / SSR）：没有订阅者就没有事件 */
  }
}

export function subscribeLists(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener(LISTS_CHANGED, handler);
  return () => window.removeEventListener(LISTS_CHANGED, handler);
}

function readEnum<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const ls = storage();
  if (!ls) return fallback;
  try {
    const raw = ls.getItem(key);
    return allowed.includes(raw as T) ? (raw as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeEnum(key: string, value: string): void {
  const ls = storage();
  if (ls) {
    try {
      ls.setItem(key, value);
    } catch {
      /* 存储不可用：本次会话内仍由调用方的 React state 生效 */
    }
  }
  broadcast();
}

/* ---------------- list_status ---------------- */

/** 缺省 `nature`（自然播放列表） */
export function readListStatus(): ListStatus {
  return readEnum(LIST_STATUS_KEY, LIST_STATUSES, "nature");
}

export function setListStatus(value: ListStatus): ListStatus {
  writeEnum(LIST_STATUS_KEY, value);
  return value;
}

export function toggleListStatus(): ListStatus {
  return setListStatus(readListStatus() === "nature" ? "custom" : "nature");
}

/* ---------------- view_status ---------------- */

/** 缺省 `genre`（类视图） */
export function readViewStatus(): ViewStatus {
  return readEnum(VIEW_STATUS_KEY, VIEW_STATUSES, "genre");
}

export function setViewStatus(value: ViewStatus): ViewStatus {
  writeEnum(VIEW_STATUS_KEY, value);
  return value;
}

export function toggleViewStatus(): ViewStatus {
  return setViewStatus(readViewStatus() === "genre" ? "series" : "genre");
}

/* ---------------- loop_status ---------------- */

/** 缺省 `list`（列表循环）——播完自动接下一个是常态 */
export function readLoopStatus(): LoopStatus {
  return readEnum(LOOP_STATUS_KEY, LOOP_STATUSES, "list");
}

export function setLoopStatus(value: LoopStatus): LoopStatus {
  writeEnum(LOOP_STATUS_KEY, value);
  return value;
}

export function toggleLoopStatus(): LoopStatus {
  return setLoopStatus(readLoopStatus() === "single" ? "list" : "single");
}

/* ---------------- custom_list（自选播放列表） ---------------- */

/**
 * 身份按 `addressKey` 去重（评级字母不参与，`ppp://a/…` ≡ `ppp://u/…`），
 * 但**存原样 urn**：播放时要带着原本的字母走（评级决定成人门禁）。
 */
function identityOf(urn: string): string {
  const hash = urn.indexOf("#");
  const head = hash < 0 ? urn : urn.slice(0, hash);
  const rest = hash < 0 ? "" : urn.slice(hash);
  // 只压掉 scheme 后的评级字母：`ppp://<letter>/rest`
  const m = /^ppp:\/\/([a-z])\/(.*)$/i.exec(head);
  const keyed = m ? `ppp://*/${m[2]}` : head;
  return `${keyed}${rest}`;
}

/** 读自选列表（坏数据当空表，不改磁盘） */
export function readCustomList(): string[] {
  const ls = storage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(CUSTOM_LIST_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || !item.trim()) continue;
      const key = identityOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

function writeCustomList(list: string[]): string[] {
  const ls = storage();
  if (ls) {
    try {
      ls.setItem(CUSTOM_LIST_KEY, JSON.stringify(list));
    } catch {
      /* 同上：存储不可用时本次会话内仍返回新数组 */
    }
  }
  broadcast();
  return list;
}

/** 加入自选列表末尾（已存在则原位不动，返回原列表） */
export function addToCustomList(urn: string): string[] {
  const list = readCustomList();
  const key = identityOf(urn);
  if (list.some((item) => identityOf(item) === key)) return list;
  return writeCustomList([...list, urn]);
}

/** 从自选列表移除（按 addressKey 命中） */
export function removeFromCustomList(urn: string): string[] {
  const key = identityOf(urn);
  return writeCustomList(readCustomList().filter((item) => identityOf(item) !== key));
}

export function isInCustomList(urn: string): boolean {
  const key = identityOf(urn);
  return readCustomList().some((item) => identityOf(item) === key);
}

/** 自选列表里的下一条（环形；不在表里 ⇒ 从头开始） */
export function nextInCustomList(urn: string): string | null {
  const list = readCustomList();
  if (list.length === 0) return null;
  const key = identityOf(urn);
  const at = list.findIndex((item) => identityOf(item) === key);
  if (at < 0) return list[0];
  return list[(at + 1) % list.length];
}
