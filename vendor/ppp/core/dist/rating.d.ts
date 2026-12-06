/**
 * SHA-256 → 64 位小写十六进制（纯 TS 实现，**不引 `node:crypto`**：
 * `@ppp/core` 同时被浏览器（demo 的 vite 打包）与 Node 消费）。
 * 正确性由 `test/rating.test.ts` 与 `node:crypto` 逐字节对拍覆盖。
 */
export declare function sha256Hex(input: string): string;
/**
 * v1.0 评级字母表（spec §3.1）——字母**同时编码「评级」与「形态」**：
 *
 * - 24 个字母 `a`–`x` = 6 类 × (条目 2 + 导入 2)；`y` / `z` 保留但无含义（→ `INVALID_URI`）。
 * - 同一类内**后一个更严**（`b` 严于 `a`、`x` 严于 `w`）；两类字母评级等价，差别只在默认严格度。
 * - 条目字母与导入字母**互不重叠**：首段一看即知形态，不存在 `i` / `a` / `x` 与 peerId 的二义。
 * - 字母是发行方自述，**只能收紧不能放宽**（§3.1 字母语义、§7.1）。
 *
 * 本模块是**唯一**的字母事实来源：`uri.ts` 的解析、构建与形状识别都只问这里。
 */
/** 评级类 key；`unrated` 即规范清单里 `ratingClass: null` 的「未分级」（core 内不用 `null`）。 */
export type RatingClassKey = 'unrated' | 'g' | 'pg' | 'pg13' | 'r' | 'nc17';
/** 一类评级的完整定义：中文类名 + 条目 / 导入各两个子字母（`[宽, 严]`）。 */
export interface RatingClassDef {
    readonly key: RatingClassKey;
    /** §3.1 字母表中文类名（`ratingLabel`） */
    readonly label: string;
    /** 条目字母 `[宽, 严]` */
    readonly itemLetters: readonly [string, string];
    /** 导入字母 `[宽, 严]` */
    readonly importLetters: readonly [string, string];
}
/** §3.1 字母表（顺序即规范表顺序；未分级 → G → PG → PG-13 → R → NC-17）。 */
export declare const RATING_CLASSES: readonly RatingClassDef[];
/** 全部评级类 key（6 个）。 */
export declare const RATING_CLASS_KEYS: readonly RatingClassKey[];
/** 12 个条目字母（`a b e f i j m n q r u v`），按字母表顺序。 */
export declare const ITEM_LETTERS: readonly string[];
/** 12 个导入字母（`c d g h k l o p s t w x`），按字母表顺序。 */
export declare const IMPORT_LETTERS: readonly string[];
/** 全部 24 个有效字母（`a`–`x`）；`y` / `z` 不在其中。 */
export declare const RATING_LETTERS: readonly string[];
/** 一类评级的四个字母（成对返回，供构建 / 校验使用）。 */
export interface RatingLetters {
    readonly itemLetters: readonly [string, string];
    readonly importLetters: readonly [string, string];
}
/** 是否是已知评级类 key（`unrated` / `g` / `pg` / `pg13` / `r` / `nc17`）。 */
export declare function isRatingClass(key: unknown): key is RatingClassKey;
/**
 * 取一类评级的条目 / 导入字母对（§3.1 行列式）。
 * @throws PppError `BAD_PARAM`（未知评级类 key——构建侧必须先定对评级类）
 */
export declare function lettersForClass(key: RatingClassKey): RatingLetters;
/**
 * **评级字母 → 评级类（单一口径的唯一推导入口）**：`rate` 是 `a`–`x` 之一，类永远由它推导，
 * 不再并列输出 `ratingLetter` / `ratingClass` 两个字段。
 *
 * 未分配（`y` / `z`）、大写、多字母、非字母 → `null`（调用方按「未分级 / 非法」各自处理）。
 *
 * @example rateClass('x') === 'nc17'; rateClass('k') === 'pg'; rateClass('y') === null
 */
export declare function rateClass(rate: unknown): RatingClassKey | null;
/**
 * 该字母属于哪一类评级（`rateClass` 的既有名字，同一张表、同一结果）。
 * @see rateClass
 */
export declare function ratingClassOfLetter(letter: unknown): RatingClassKey | null;
/** 首段是否是**条目**字母（12 个：`a b e f i j m n q r u v`）。 */
export declare function isItemLetter(letter: unknown): boolean;
/** 首段是否是**导入**字母（12 个：`c d g h k l o p s t w x`）。 */
export declare function isImportLetter(letter: unknown): boolean;
/** 首段是否是 24 个有效字母之一（`a`–`x`；`y` / `z` → `false`）。 */
export declare function isRatingLetter(letter: unknown): boolean;
/** NC-17 的四个字母（条目 `u` / `v`、导入 `w` / `x`）——命中即成人内容（§3.1 字母语义 3）。 */
export declare function isAdultLetter(letter: unknown): boolean;
/**
 * **`mature` 由 `rate` 派生**（§3.1 字母语义 3 / Kevin 2026-12-05 裁定）：
 * `u` / `v` / `w` / `x` → `true`，其余字母（含未分配 / 非字母）→ `false`。
 * 独立布尔**照实交给宿主**，不要求宿主自己查表；库内 `mature` 列已 deprecated。
 */
export declare function matureFromRate(rate: unknown): boolean;
/**
 * `sha256(identity) % 2`：`0` → **宽**字母，`1` → **严**字母（§3.1 子字母选择，**必须确定性**）。
 *
 * 取模实现用**摘要末位十六进制数字的奇偶**——256 位整数 mod 2 即末位十六进制数字的奇偶，
 * 与规范公式的等价实现同口径，也与站点 `site/src/lib/ppp-uri.ts` 的取值**逐字节一致**
 * （首字节奇偶**不等价**：`sha256("hghub.huangguo/42")` 首字节为偶、末位为奇，
 * 规范 §3.1 示例 `ppp://b/hghub.huangguo/42` 取的是**末位**）。
 *
 * - `identity` 对**条目**取 `peerId + "/" + itemId`，对**导入**取**源 URL**（解码后的 https 绝对地址）。
 * - 禁止随机、禁止按时间 / 会话 / A/B 抖动——同一 `identity` 永远得到同一字母。
 * - 字母**不是**正确性前提：消费侧不得因「重算与字母不符」而拒绝地址（§3.1 字母语义 4）。
 *
 * @throws PppError `BAD_PARAM`（`identity` 非字符串 / 空、`kind` 非法、评级类未知）
 */
export declare function pickLetter(identity: string, kind: 'item' | 'import', classKey?: RatingClassKey): string;
//# sourceMappingURL=rating.d.ts.map