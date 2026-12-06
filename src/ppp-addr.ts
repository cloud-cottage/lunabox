// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * PPP **v1.0 地址层**（LunaBox 唯一出入口）。
 *
 * 规范 v1.0 起 `ppp://` 之后的第一段**恒为评级字母**：
 *   条目 `ppp://<条目字母>/<peerId>/<itemId>[#ep][?params]`
 *   导入 `ppp://<导入字母>?src=…` / `ppp://<导入字母>/<host>/<path>`
 * **裸地址 `ppp://<peerId>/<itemId>` 废除**（→ INVALID_URI）。
 * NC-17 = `u`/`v`（条目）、`w`/`x`（导入）即成人内容；字母只是**自述标注**，
 * 不参与地址身份（缓存 / 去重 / 收藏 / 分享按 `addressIdentity`）。
 *
 * 本模块只做「构建 + 拆解」，解析的最终裁决权仍交给 `@ppp0/core`。
 */
import {
  isImportLetter,
  isItemLetter,
  isRatingLetter,
  matureFromRate,
  parsePppBatchUri,
  parsePppImportUri,
  parsePppUri,
  pickLetter,
  rateClass,
  type RatingClassKey,
} from "@ppp0/core";

export type EntryAddr = {
  /** 评级字母（`a`–`x` 中的条目字母；v1.0.4 单一口径字段名 = `rate`） */
  rate: string;
  /** 兼容别名（旧的 `letter` 字段名，值同 `rate`） */
  letter: string;
  peerId: string;
  itemId: string;
  episodeId?: string;
  ratingClass?: RatingClassKey | null;
  adult: boolean;
};

/** 条目地址身份（剥掉字母）：`peerId/itemId[#ep]` —— 缓存 / 去重 / 收藏键都用它 */
export function entryIdentity(peerId: string, itemId: string, episodeId?: string): string {
  return `${peerId}/${itemId}${episodeId ? `#${episodeId}` : ""}`;
}

/**
 * 条目字母：`sha256(identity) % 2` 决定宽 / 严子字母（规范要求**确定性**，禁止随机）。
 * `adult` ⇒ 评级类 nc17（`u`/`v`），否则 unrated（`a`/`b`）。
 */
export function entryLetter(peerId: string, itemId: string, adult = false): string {
  return pickLetter(entryIdentity(peerId, itemId), "item", adult ? "nc17" : "unrated");
}

/** 导入字母（同一 URL 永远得到同一字母；成人 ⇒ nc17 ⇒ `w`/`x`） */
export function importLetter(url: string, adult = false): string {
  return pickLetter(url, "import", adult ? "nc17" : "unrated");
}

/** 构建条目地址（`params` 传 `qn=720` 或 `?qn=720` 都行） */
export function entryUri(
  peerId: string,
  itemId: string,
  opts?: { episodeId?: string; params?: string; adult?: boolean; letter?: string },
): string {
  const letter = opts?.letter ?? entryLetter(peerId, itemId, opts?.adult ?? false);
  const ep = opts?.episodeId ? `#${opts.episodeId}` : "";
  const rawParams = opts?.params ?? "";
  const params = rawParams
    ? rawParams.startsWith("?")
      ? rawParams
      : `?${rawParams}`
    : "";
  return `ppp://${letter}/${peerId}/${itemId}${ep}${params}`;
}

/** 拆解条目地址（非法 / 裸地址 / 非条目字母 ⇒ null） */
export function parseEntryUri(input: string): EntryAddr | null {
  let parsed: ReturnType<typeof parsePppUri>;
  try {
    parsed = parsePppUri(input);
  } catch {
    return null;
  }
  const rate = (parsed as { rate?: string }).rate;
  if (!rate || !isItemLetter(rate)) return null;
  return {
    rate,
    letter: rate,
    peerId: parsed.peerId,
    itemId: parsed.itemId,
    episodeId: parsed.episodeId,
    ratingClass: rateClass(rate),
    adult: matureFromRate(rate),
  };
}

/** 构建导入地址（query 形态：`ppp://<导入字母>?src=…[&sha256=…][&label=…]`） */
export function importUri(
  url: string,
  opts?: { label?: string; sha256?: string; adult?: boolean; letter?: string },
): string {
  const letter = opts?.letter ?? importLetter(url, opts?.adult ?? false);
  const qs = new URLSearchParams({ src: url });
  if (opts?.sha256) qs.set("sha256", opts.sha256);
  if (opts?.label) qs.set("label", opts.label);
  return `ppp://${letter}?${qs.toString()}`;
}

/** 该地址是否为成人内容（条目 `u`/`v`；导入 `w`/`x`）；非法地址返回 false */
export function isAdultUri(input: string): boolean {
  if (typeof input !== "string" || !input.startsWith("ppp://")) return false;
  const seg = input.slice("ppp://".length).split(/[/?#]/)[0] ?? "";
  const rate = seg.toLowerCase();
  return isRatingLetter(rate) && matureFromRate(rate);
}

/** 首段字母（小写）；非 ppp 或没有首段 → "" */
export function firstLetter(input: string): string {
  if (typeof input !== "string" || !input.startsWith("ppp://")) return "";
  return (input.slice("ppp://".length).split(/[/?#]/)[0] ?? "").toLowerCase();
}

/** 首段是条目字母 / 导入字母 / 其它 */
export function letterKind(input: string): "item" | "import" | "none" {
  const letter = firstLetter(input);
  if (isItemLetter(letter)) return "item";
  if (isImportLetter(letter)) return "import";
  return "none";
}

/**
 * 存量裸地址 → v1 条目地址（迁移用；已经是 v1 形态或不是条目则返回 null）。
 * 只给「本机历史数据 / fixture」用，**不**用于接受外部裸链接（规范已废除）。
 */
export function bareToEntryUri(bare: string, adult = false): string | null {
  const m = /^ppp:\/\/([^/?#]+)\/([^/?#]+)(#([^?]*))?(\?.*)?$/.exec(bare);
  if (!m) return null;
  const [, peerId, itemId, , ep, params] = m;
  if (!peerId || !itemId) return null;
  if (letterKind(bare) !== "none") return null; // 已经带字母，别再包一层
  return entryUri(peerId, itemId, { episodeId: ep || undefined, params, adult });
}

/**
 * 导入地址拆解（path 形态 `ppp://<导入字母>/<host>/<path>` 或 query 形态 `ppp://<导入字母>?src=…`）。
 * v1.0.4：两个解析器的字母字段都叫 `rate`；`matureFromRate(rate)` 判成人。
 */
export function parseImportUri(
  input: string,
): { rate: string; letter: string; src: string[]; adult: boolean } | null {
  const rate = firstLetter(input);
  if (!isImportLetter(rate)) return null;
  try {
    if (/^ppp:\/\/[a-z]\//i.test(input)) {
      const parsed = parsePppImportUri(input) as { url: string; rate: string };
      return { rate: parsed.rate, letter: parsed.rate, src: [parsed.url], adult: matureFromRate(parsed.rate) };
    }
    const parsed = parsePppBatchUri(input) as { srcs: string[]; rate?: string };
    const r = (parsed.rate ?? rate).toLowerCase();
    return { rate: r, letter: r, src: parsed.srcs, adult: matureFromRate(r) };
  } catch {
    return null;
  }
}
