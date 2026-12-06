// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 搜索页状态：三档范围（`flow.searchScope`）与本地历史（`flow.searchHistory`）。
 * 与首页的源选择（`flow.sources`）互不影响 —— 两套键、两套语义。
 */

export type ScopeMode = "single" | "multi" | "all";

export type SearchScope = {
  mode: ScopeMode;
  /** single：恰 1 个；multi：≥1 个；all：空（= 全部已启用源） */
  peerIds: string[];
};

export const SCOPE_KEY = "flow.searchScope";
export const HISTORY_KEY = "flow.searchHistory";
/** 历史最多保留条数 */
export const HISTORY_LIMIT = 20;

function isPeer(id: unknown, valid: string[]): id is string {
  return typeof id === "string" && valid.includes(id);
}

/** 读范围：坏值 / 陈旧 peerId 一律归一到合法档（single/multi 至少留一个源） */
export function loadScope(validPeerIds: string[]): SearchScope {
  const fallback: SearchScope = { mode: "all", peerIds: [] };
  if (validPeerIds.length === 0) return fallback;
  try {
    const raw = localStorage.getItem(SCOPE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const rec = parsed as { mode?: unknown; peerIds?: unknown };
    const mode: ScopeMode =
      rec.mode === "single" || rec.mode === "multi" ? rec.mode : "all";
    const ids = Array.isArray(rec.peerIds)
      ? rec.peerIds.filter((id): id is string => isPeer(id, validPeerIds))
      : [];
    if (mode === "all") return { mode: "all", peerIds: [] };
    return { mode, peerIds: ids.length > 0 ? ids : [validPeerIds[0]] };
  } catch {
    return fallback;
  }
}

export function saveScope(scope: SearchScope): void {
  try {
    localStorage.setItem(
      SCOPE_KEY,
      JSON.stringify({
        mode: scope.mode,
        peerIds: scope.mode === "all" ? [] : scope.peerIds,
      }),
    );
  } catch {
    /* 存储不可用：静默降级（本次会话内 state 仍生效） */
  }
}

function writeHistory(list: string[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* 同上 */
  }
}

/**
 * 读历史：去重、去空、**只留 20 条**（写入 22 条也只回 20 条）。
 * 存量被截断/去重时顺手回写，保证 localStorage 与界面一致。
 */
export function readHistory(): string[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(HISTORY_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string") continue;
      const term = entry.trim();
      if (!term || seen.has(term)) continue;
      seen.add(term);
      out.push(term);
      if (out.length >= HISTORY_LIMIT) break;
    }
    if (out.length !== parsed.length) writeHistory(out);
    return out;
  } catch {
    return [];
  }
}

/** 入历史：去重置顶 + 上限 20，返回最新列表 */
export function pushHistory(q: string): string[] {
  const term = q.trim();
  const rest = readHistory().filter((t) => t !== term);
  const out = (term ? [term, ...rest] : rest).slice(0, HISTORY_LIMIT);
  writeHistory(out);
  return out;
}

export function clearHistory(): string[] {
  writeHistory([]);
  return [];
}
