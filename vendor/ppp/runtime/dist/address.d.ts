import { type PppItem, type PppPage, type PppSection } from '@ppp/core';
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
export declare function itemAddress(peerId: string, itemId: string, options?: ItemAddressOptions): string;
/**
 * core 归一化产出的 urn 仍是裸形态（v1.0 已废除）→ 就地改写成带评级字母的条目地址。
 * 幂等：同一 `peerId/itemId` 永远得到同一字母，重复改写不产生副本（§3.1 字母语义 5）。
 */
export declare function letterUrn<T extends PppItem>(item: T): T;
/** 分页视图里的条目 urn 一律改写为 v1.0 形态。 */
export declare function letterPage<T extends PppItem>(page: PppPage<T>): PppPage<T>;
/** 分区视图（home）里的条目 urn 一律改写为 v1.0 形态。 */
export declare function letterSections(sections: PppSection[]): PppSection[];
/**
 * 首段**评级字母 `rate`**（`a`–`x`）；非 `ppp://` 或首段不是评级字母（含裸地址、`y` / `z`、
 * 大写、多字母）→ `null`。评级类请用 `rateClass(rate)` 推导，`mature` 用 `matureFromRate(rate)`。
 */
export declare function addressRate(url: string): string | null;
/**
 * 以地址为输入的**身份键**（§3.3 步骤 5 / Kevin 2026-12-05 裁定）：
 * `ppp://` 地址先去评级字母再归一（`pppCacheKey` ≡ `addressIdentity` 的口径），
 * 非 `ppp://` 输入（https 源地址、相对路径）原样返回。
 *
 * 非法地址不参与归一：原样返回，交给解析层报 `INVALID_URI` / `BAD_PARAM`。
 */
export declare function addressCacheKey(url: string): string;
/**
 * `ppp://` **导入深链** → 它指向的源 https 地址：
 * query 形态 `ppp://<导入字母>?src=…` 取**首个** `src`（§3.8 允许 1–5 条，预览只看第一条），
 * path 形态 `ppp://<导入字母>/<host>/<path>[?query]` 整体还原。
 * 不是导入深链（https / 相对地址 / 条目地址 / 裸地址）→ `null`。
 *
 * @throws PppError `INVALID_URI` / `BAD_PARAM`（深链本身非法）
 */
export declare function importTargetOf(url: string): string | null;
//# sourceMappingURL=address.d.ts.map