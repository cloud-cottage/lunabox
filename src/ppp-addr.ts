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
  addressIdentity,
  isImportLetter,
  isItemLetter,
  isPppBatchUri,
  isPppImportUri,
  isRatingLetter,
  matureFromRate,
  parsePppBatchUri,
  parsePppImportUri,
  parsePppUri,
  pickLetter,
  rateClass,
  type RatingClassKey,
} from "@ppp0/core";

/** 导入地址拆解结果（两种导入形态归一） */
export type ImportAddr = {
  /** 评级字母（导入字母 `c`–`x`；`w`/`x` = 成人） */
  rate: string;
  /** 兼容别名（旧字段名，值同 `rate`） */
  letter: string;
  /** 待导入的源地址（query 形态可 1–5 条；path 形态恒 1 条） */
  src: string[];
  adult: boolean;
  /**
   * 导入地址声明的镜像（`m=`，ppp 0.3.0 契约）：按声明顺序、**已解码**；
   * 没有声明时**不带该字段**（不是空数组）。0.2.x 的 `parsePppBatchUri()` 没有这个字段
   * ⇒ 恒缺席（`m=` 落在 `ignoredParams`，行为与现状一致）。
   */
  mirrors?: string[];
};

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

/**
 * 地址身份键（**评级字母不参与**，契约 §3.3 步骤 5）：`ppp://a/…` ≡ `ppp://u/…`、
 * `ppp://c?src=X` ≡ `ppp://x?src=X`。缓存 / 去重 / 收藏 / 分享 / 播放进度一律用它。
 * 直接委托 `@ppp0/core` 的 `addressIdentity`（唯一真相源）；非 ppp 地址或解析失败时退回原串。
 */
export function addressKey(uri: string): string {
  if (typeof uri !== "string" || !uri.startsWith("ppp://")) return uri;
  try {
    return addressIdentity(uri);
  } catch {
    return uri;
  }
}

/** 条目字母挑选用的 identity（规范 §3.1：`sha256(peerId + '/' + itemId) % 2`，与地址身份无关） */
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
 * `parsePppBatchUri()` 的返回值 → 镜像数组（**0.2.x 没有该字段 ⇒ `[]`**）。
 *
 * 单独抽出来是为了升 0.3.0 的那一天**只改这一处口径**：那时解析器会给出
 * `mirrors: string[]`（按声明顺序、已解码），这里原样透传；形态不对（非数组 /
 * 非字符串项）一律丢弃，绝不抛。
 */
export function readMirrors(parsed: unknown): string[] {
  const raw = (parsed as { mirrors?: unknown } | null)?.mirrors;
  if (!Array.isArray(raw)) return [];
  return raw.filter((m): m is string => typeof m === "string" && m.length > 0);
}

/**
 * 导入地址声明的镜像列表（`m=`）：**只从 `parsePppBatchUri()` 读**，不自己解析 query。
 *
 * 0.2.x 的 `parsePppBatchUri()` 没有 `mirrors` 字段（`m=` 只会进 `ignoredParams`），
 * 这里用局部类型断言按「可选字段」读：没有 / 形态不对 ⇒ `[]`（行为等同现状）。
 * 升 0.3.0 后同一个函数自动拿到按声明顺序、已解码的镜像数组，本文件其余部分不用动。
 * 解析失败（非法地址）同样回落 `[]` —— 这条函数**只做读取，不做校验 / 不抛**。
 */
export function batchMirrors(input: string): string[] {
  try {
    return readMirrors(parsePppBatchUri(input));
  } catch {
    return [];
  }
}

/**
 * 导入地址拆解（**先按首段字母判别形态，不用 try/catch 猜**）：
 *   `ppp://<导入字母>?src=…`        → `parsePppBatchUri()` → `{ srcs, ignoredParams, rate }`
 *   `ppp://<导入字母>/<host>/<path>` → `parsePppImportUri()` → `{ url, rate }`
 * 字母与形态不符 / 非法地址 ⇒ `null`（契约语义：INVALID_URI）。
 * 两个解析器与条目解析器的 `rate` 语义完全一致，成人一律 `matureFromRate(rate)`。
 * query 形态的 `mirrors`（`m=`）原样透传（**可选字段，没有就不带**）。
 */
export function parseImportUri(input: string): ImportAddr | null {
  const letter = firstLetter(input);
  if (!isImportLetter(letter)) return null; // 首段不是导入字母 ⇒ 压根不是导入地址

  if (isPppBatchUri(input)) {
    const parsed = parsePppBatchUri(input);
    const mirrors = batchMirrors(input);
    const out: ImportAddr = {
      rate: parsed.rate,
      letter: parsed.rate,
      src: parsed.srcs,
      adult: matureFromRate(parsed.rate),
    };
    // 没有声明就不带字段（保持既有返回形态逐字不变；0.2.x 恒走这条）
    if (mirrors.length > 0) out.mirrors = mirrors;
    return out;
  }
  if (isPppImportUri(input)) {
    const parsed = parsePppImportUri(input);
    // path 形态不带 `m=`（query 归一进源地址）⇒ 没有镜像
    return { rate: parsed.rate, letter: parsed.rate, src: [parsed.url], adult: matureFromRate(parsed.rate) };
  }
  return null; // 形态与字母不符
}
