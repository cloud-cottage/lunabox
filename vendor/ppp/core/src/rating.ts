import { PppError } from './errors.js';

/** SHA-256 轮常量（FIPS 180-4）。 */
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * SHA-256 → 64 位小写十六进制（纯 TS 实现，**不引 `node:crypto`**：
 * `@ppp/core` 同时被浏览器（demo 的 vite 打包）与 Node 消费）。
 * 正确性由 `test/rating.test.ts` 与 `node:crypto` 逐字节对拍覆盖。
 */
export function sha256Hex(input: string): string {
  const message = new TextEncoder().encode(input);
  const bitLength = message.length * 8;
  const paddedLength = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, '0')).join('');
}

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
export const RATING_CLASSES: readonly RatingClassDef[] = [
  { key: 'unrated', label: '未分级', itemLetters: ['a', 'b'], importLetters: ['c', 'd'] },
  { key: 'g', label: 'G 大众级', itemLetters: ['e', 'f'], importLetters: ['g', 'h'] },
  { key: 'pg', label: 'PG 辅导级', itemLetters: ['i', 'j'], importLetters: ['k', 'l'] },
  { key: 'pg13', label: 'PG-13 家长指导', itemLetters: ['m', 'n'], importLetters: ['o', 'p'] },
  { key: 'r', label: 'R 限制级', itemLetters: ['q', 'r'], importLetters: ['s', 't'] },
  { key: 'nc17', label: 'NC-17 仅限成人', itemLetters: ['u', 'v'], importLetters: ['w', 'x'] },
];

/** 全部评级类 key（6 个）。 */
export const RATING_CLASS_KEYS: readonly RatingClassKey[] = RATING_CLASSES.map((entry) => entry.key);

/** 12 个条目字母（`a b e f i j m n q r u v`），按字母表顺序。 */
export const ITEM_LETTERS: readonly string[] = RATING_CLASSES.flatMap((entry) => entry.itemLetters).sort();

/** 12 个导入字母（`c d g h k l o p s t w x`），按字母表顺序。 */
export const IMPORT_LETTERS: readonly string[] = RATING_CLASSES.flatMap((entry) => entry.importLetters).sort();

/** 全部 24 个有效字母（`a`–`x`）；`y` / `z` 不在其中。 */
export const RATING_LETTERS: readonly string[] = [...ITEM_LETTERS, ...IMPORT_LETTERS].sort();

/** 一类评级的四个字母（成对返回，供构建 / 校验使用）。 */
export interface RatingLetters {
  readonly itemLetters: readonly [string, string];
  readonly importLetters: readonly [string, string];
}

const CLASS_BY_KEY = new Map<string, RatingClassDef>(RATING_CLASSES.map((entry) => [entry.key, entry]));
const CLASS_BY_LETTER = new Map<string, RatingClassDef>();
for (const entry of RATING_CLASSES) {
  for (const letter of [...entry.itemLetters, ...entry.importLetters]) {
    CLASS_BY_LETTER.set(letter, entry);
  }
}

/** 是否是已知评级类 key（`unrated` / `g` / `pg` / `pg13` / `r` / `nc17`）。 */
export function isRatingClass(key: unknown): key is RatingClassKey {
  return typeof key === 'string' && CLASS_BY_KEY.has(key);
}

/**
 * 取一类评级的条目 / 导入字母对（§3.1 行列式）。
 * @throws PppError `BAD_PARAM`（未知评级类 key——构建侧必须先定对评级类）
 */
export function lettersForClass(key: RatingClassKey): RatingLetters {
  const found = CLASS_BY_KEY.get(key);
  if (!found) {
    throw new PppError('BAD_PARAM', `未知评级类：${String(key)}`, {
      detail: `ratingClass 必须是 ${RATING_CLASS_KEYS.join(' / ')} 之一`,
    });
  }
  return { itemLetters: found.itemLetters, importLetters: found.importLetters };
}

/**
 * **评级字母 → 评级类（单一口径的唯一推导入口）**：`rate` 是 `a`–`x` 之一，类永远由它推导，
 * 不再并列输出 `ratingLetter` / `ratingClass` 两个字段。
 *
 * 未分配（`y` / `z`）、大写、多字母、非字母 → `null`（调用方按「未分级 / 非法」各自处理）。
 *
 * @example rateClass('x') === 'nc17'; rateClass('k') === 'pg'; rateClass('y') === null
 */
export function rateClass(rate: unknown): RatingClassKey | null {
  if (typeof rate !== 'string' || rate.length !== 1) return null;
  return CLASS_BY_LETTER.get(rate)?.key ?? null;
}

/**
 * 该字母属于哪一类评级（`rateClass` 的既有名字，同一张表、同一结果）。
 * @see rateClass
 */
export function ratingClassOfLetter(letter: unknown): RatingClassKey | null {
  return rateClass(letter);
}

/** 首段是否是**条目**字母（12 个：`a b e f i j m n q r u v`）。 */
export function isItemLetter(letter: unknown): boolean {
  if (typeof letter !== 'string' || letter.length !== 1) return false;
  return ITEM_LETTERS.includes(letter);
}

/** 首段是否是**导入**字母（12 个：`c d g h k l o p s t w x`）。 */
export function isImportLetter(letter: unknown): boolean {
  if (typeof letter !== 'string' || letter.length !== 1) return false;
  return IMPORT_LETTERS.includes(letter);
}

/** 首段是否是 24 个有效字母之一（`a`–`x`；`y` / `z` → `false`）。 */
export function isRatingLetter(letter: unknown): boolean {
  return isItemLetter(letter) || isImportLetter(letter);
}

/** NC-17 的四个字母（条目 `u` / `v`、导入 `w` / `x`）——命中即成人内容（§3.1 字母语义 3）。 */
export function isAdultLetter(letter: unknown): boolean {
  if (typeof letter !== 'string') return false;
  return letter === 'u' || letter === 'v' || letter === 'w' || letter === 'x';
}

/**
 * **`mature` 由 `rate` 派生**（§3.1 字母语义 3 / Kevin 2026-12-05 裁定）：
 * `u` / `v` / `w` / `x` → `true`，其余字母（含未分配 / 非字母）→ `false`。
 * 独立布尔**照实交给宿主**，不要求宿主自己查表；库内 `mature` 列已 deprecated。
 */
export function matureFromRate(rate: unknown): boolean {
  return isAdultLetter(rate);
}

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
export function pickLetter(
  identity: string,
  kind: 'item' | 'import',
  classKey: RatingClassKey = 'unrated',
): string {
  if (typeof identity !== 'string' || identity === '') {
    throw new PppError('BAD_PARAM', 'pickLetter 需要非空 identity 字符串', { detail: 'identity 为空或不是字符串' });
  }
  if (kind !== 'item' && kind !== 'import') {
    throw new PppError('BAD_PARAM', `pickLetter kind 非法：${String(kind)}`, { detail: "kind 必须是 'item' | 'import'" });
  }
  const found = CLASS_BY_KEY.get(classKey);
  if (!found) {
    throw new PppError('BAD_PARAM', `未知评级类：${String(classKey)}`, {
      detail: `ratingClass 必须是 ${RATING_CLASS_KEYS.join(' / ')} 之一`,
    });
  }
  const digest = sha256Hex(identity);
  const strict = parseInt(digest.slice(-1), 16) % 2; // sha256(identity) % 2
  const pair = kind === 'item' ? found.itemLetters : found.importLetters;
  return pair[strict];
}
