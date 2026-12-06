// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 我的片库状态（收藏 + 历史）：纯 localStorage，无网络。
 *
 *  - 收藏 `flow.favorites`：urn 数组，新 → 旧；list / has / toggle。
 *    **身份按 `addressKey`（评级字母不参与）**：同一条内容换字母（`a` ≡ `u`）只有一个收藏位。
 *  - 历史 `flow.history`：记录数组 `{urn, peerId, title, cover?, type?, at, positionSec}`，
 *    同**身份**去重并置顶（字母不同的同一内容只留一条），上限 200 条。
 *  - `positionSec` 与播放器进度键 `flow.progress:<urn>`（Player/useProgress 写入）取齐：
 *    记录时取「已有值与进度键」的较大者，进片库时 `syncHistoryPositions()` 再同步一次
 *    —— 播放器只写进度键，不回写本文件，两边互不越界。
 */
import { readProgress } from "../components/Player/useProgress";
import { addressKey } from "../ppp-addr";
import { canWriteHistory } from "./mode";

export const FAVORITES_KEY = "flow.favorites";
export const LIB_HISTORY_KEY = "flow.history";
export const LIB_HISTORY_LIMIT = 200;

export type HistoryRecord = {
  /** 作品或分集 urn（与进度键同构） */
  urn: string;
  peerId: string;
  title: string;
  cover?: string;
  type?: string;
  /** 最近一次观看时间（ms） */
  at: number;
  /** 上次看到的位置（秒） */
  positionSec: number;
};

/* ---------------- 收藏 ---------------- */

export function readFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const u of parsed) {
      if (typeof u !== "string" || !u) continue;
      const key = addressKey(u);
      if (seen.has(key)) continue; // 同一身份（字母不同也算同一条）
      seen.add(key);
      out.push(u);
    }
    return out;
  } catch {
    return [];
  }
}

function writeFavorites(list: string[]): void {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
  } catch {
    /* 存储不可用：静默降级（本次会话内 state 仍生效） */
  }
}

export function hasFavorite(urn: string): boolean {
  const key = addressKey(urn);
  return readFavorites().some((u) => addressKey(u) === key);
}

/** 收藏切换：返回最新列表与本次是否为「加入」 */
export function toggleFavorite(urn: string): {
  list: string[];
  added: boolean;
} {
  const cur = readFavorites();
  const key = addressKey(urn);
  if (cur.some((u) => addressKey(u) === key)) {
    const list = cur.filter((u) => addressKey(u) !== key);
    writeFavorites(list);
    return { list, added: false };
  }
  const list = [urn, ...cur];
  writeFavorites(list);
  return { list, added: true };
}

/* ---------------- 历史 ---------------- */

function coerce(raw: unknown): HistoryRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Partial<HistoryRecord>;
  if (typeof r.urn !== "string" || !r.urn) return null;
  if (typeof r.peerId !== "string" || !r.peerId) return null;
  const pos =
    typeof r.positionSec === "number" &&
    Number.isFinite(r.positionSec) &&
    r.positionSec > 0
      ? Math.floor(r.positionSec)
      : 0;
  return {
    urn: r.urn,
    peerId: r.peerId,
    title: typeof r.title === "string" ? r.title : "",
    cover: typeof r.cover === "string" ? r.cover : undefined,
    type: typeof r.type === "string" ? r.type : undefined,
    at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : 0,
    positionSec: pos,
  };
}

function writeHistory(list: HistoryRecord[]): void {
  try {
    localStorage.setItem(LIB_HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* 同上 */
  }
}

/** 读历史：去重（同 urn 留最新）+ 上限 200；存量被截断时顺手回写 */
export function readLibHistory(): HistoryRecord[] {
  let parsed: unknown;
  try {
    const raw = localStorage.getItem(LIB_HISTORY_KEY);
    if (!raw) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: HistoryRecord[] = [];
  for (const entry of parsed) {
    const rec = coerce(entry);
    if (!rec || seen.has(rec.urn)) continue;
    seen.add(rec.urn);
    out.push(rec);
    if (out.length >= LIB_HISTORY_LIMIT) break;
  }
  if (out.length !== parsed.length) {
    writeHistory(out);
  }
  return out;
}

/**
 * 记录一次观看：同 urn 置顶不新增，位置取「已有值与进度键」较大者。
 * 返回最新列表。
 */
export function recordHistory(rec: {
  urn: string;
  peerId: string;
  title: string;
  cover?: string;
  type?: string;
}): HistoryRecord[] {
  // 写入闸（红线）：无痕 / 隐藏态零写入 —— 不读旧历史、不落任何键
  if (!canWriteHistory()) return [];
  const list = readLibHistory();
  const key = addressKey(rec.urn);
  const prev = list.find((r) => addressKey(r.urn) === key);
  const positionSec = Math.max(prev?.positionSec ?? 0, readProgress(rec.urn));
  const next: HistoryRecord = {
    urn: rec.urn,
    peerId: rec.peerId,
    title: rec.title,
    cover: rec.cover,
    type: rec.type,
    at: Date.now(),
    positionSec,
  };
  const out = [next, ...list.filter((r) => addressKey(r.urn) !== key)].slice(
    0,
    LIB_HISTORY_LIMIT,
  );
  writeHistory(out);
  return out;
}

export function removeHistory(urn: string): HistoryRecord[] {
  const out = readLibHistory().filter((r) => r.urn !== urn);
  writeHistory(out);
  return out;
}

export function clearLibHistory(): HistoryRecord[] {
  writeHistory([]);
  return [];
}

/** 进片库时同步一次：把播放器后写的进度键并回历史的 positionSec */
export function syncHistoryPositions(): HistoryRecord[] {
  const list = readLibHistory();
  let changed = false;
  const out = list.map((r) => {
    const live = readProgress(r.urn);
    if (live > r.positionSec) {
      changed = true;
      return { ...r, positionSec: live };
    }
    return r;
  });
  if (changed) writeHistory(out);
  return out;
}
