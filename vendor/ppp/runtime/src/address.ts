import {
  buildPppUri,
  isPppBatchUri,
  isPppImportUri,
  parsePppBatchUri,
  parsePppImportUri,
  pppCacheKey,
  type PppItem,
  type PppPage,
  type PppSection,
} from '@ppp/core';

/**
 * v1.0 地址构造与身份键（spec §3.1 / §3.3 步骤 5、Kevin 2026-12-05 裁定）。
 *
 * - **条目地址**：`ppp://<条目字母>/<peerId>/<itemId>[#<episodeId>][?<params>]`；
 *   字母由 `pickLetter(peerId + '/' + itemId, 'item', 'unrated')` 确定性得出
 *   （未分级 → `a` / `b`），禁止直接拼裸地址 `ppp://<peer>/<item>`。
 * - **评级字母完全不参与地址身份**：`ppp://a/<peer>/<item>` ≡ `ppp://u/<peer>/<item>`、
 *   `ppp://k?src=X` ≡ `ppp://l?src=X` ≡ `ppp://s?src=X` —— 内容相同就共享缓存，
 *   评级只作为**元数据**随结果交给宿主（`rate` / `mature`），协议层不判门禁、不拦缓存。
 */

const PPP_SCHEME_RE = /^ppp:\/\//i;

export interface ItemAddressOptions {
  /** 分集 id（`#fragment` 形态） */
  episodeId?: string;
  /** 评级字母（12 个条目字母之一）；缺省按 `sha256(peerId/itemId) % 2` 在未分级里确定性选 */
  rate?: string;
}

/**
 * 构造**条目**地址 `ppp://<条目字母>/<peerId>/<itemId>[#<episodeId>]`。
 * 字母缺省按 `sha256(peerId + '/' + itemId) % 2` 在未分级条目字母（`a` / `b`）里确定性选取。
 */
export function itemAddress(peerId: string, itemId: string, options: ItemAddressOptions = {}): string {
  return buildPppUri({
    peerId,
    itemId,
    ...(options.episodeId !== undefined ? { episodeId: options.episodeId } : {}),
    ...(options.rate !== undefined ? { rate: options.rate } : {}),
  });
}

/**
 * core 归一化产出的 urn 仍是裸形态（v1.0 已废除）→ 就地改写成带评级字母的条目地址。
 * 幂等：同一 `peerId/itemId` 永远得到同一字母，重复改写不产生副本（§3.1 字母语义 5）。
 */
export function letterUrn<T extends PppItem>(item: T): T {
  if (!item || typeof item.peerId !== 'string' || typeof item.id !== 'string') return item;
  const urn = itemAddress(item.peerId, item.id);
  if (item.urn !== urn) item.urn = urn;
  return item;
}

/** 分页视图里的条目 urn 一律改写为 v1.0 形态。 */
export function letterPage<T extends PppItem>(page: PppPage<T>): PppPage<T> {
  if (page && Array.isArray(page.items)) for (const item of page.items) letterUrn(item);
  return page;
}

/** 分区视图（home）里的条目 urn 一律改写为 v1.0 形态。 */
export function letterSections(sections: PppSection[]): PppSection[] {
  if (Array.isArray(sections)) {
    for (const section of sections) {
      if (section && Array.isArray(section.items)) for (const item of section.items) letterUrn(item);
    }
  }
  return sections;
}

/**
 * 首段**评级字母 `rate`**（`a`–`x`）；非 `ppp://` 或首段不是评级字母（含裸地址、`y` / `z`、
 * 大写、多字母）→ `null`。评级类请用 `rateClass(rate)` 推导，`mature` 用 `matureFromRate(rate)`。
 */
export function addressRate(url: string): string | null {
  const scheme = PPP_SCHEME_RE.exec(url);
  if (!scheme) return null;
  const rest = url.slice(scheme[0].length);
  const stop = rest.search(/[/?#]/);
  const letter = stop < 0 ? rest : rest.slice(0, stop);
  if (!/^[a-z]$/.test(letter)) return null;
  return letter;
}

/**
 * 以地址为输入的**身份键**（§3.3 步骤 5 / Kevin 2026-12-05 裁定）：
 * `ppp://` 地址先去评级字母再归一（`pppCacheKey` ≡ `addressIdentity` 的口径），
 * 非 `ppp://` 输入（https 源地址、相对路径）原样返回。
 *
 * 非法地址不参与归一：原样返回，交给解析层报 `INVALID_URI` / `BAD_PARAM`。
 */
export function addressCacheKey(url: string): string {
  if (!PPP_SCHEME_RE.test(url)) return url;
  try {
    return pppCacheKey(url);
  } catch {
    return url;
  }
}

/**
 * `ppp://` **导入深链** → 它指向的源 https 地址：
 * query 形态 `ppp://<导入字母>?src=…` 取**首个** `src`（§3.8 允许 1–5 条，预览只看第一条），
 * path 形态 `ppp://<导入字母>/<host>/<path>[?query]` 整体还原。
 * 不是导入深链（https / 相对地址 / 条目地址 / 裸地址）→ `null`。
 *
 * @throws PppError `INVALID_URI` / `BAD_PARAM`（深链本身非法）
 */
export function importTargetOf(url: string): string | null {
  if (!PPP_SCHEME_RE.test(url)) return null;
  if (isPppBatchUri(url)) return parsePppBatchUri(url).srcs[0];
  if (isPppImportUri(url)) return parsePppImportUri(url).url;
  return null;
}
