import { PppError } from './errors.js';
import { assertFetchableUrl } from './net.js';
import {
  IMPORT_LETTERS,
  ITEM_LETTERS,
  isImportLetter,
  isItemLetter,
  pickLetter,
  rateClass,
  type RatingClassKey,
} from './rating.js';

/**
 * `ppp://` 可解析地址（spec **v1.0** §3.1–§3.3、§3.8）。
 *
 * v1.0 契约（字母入 authority，裸地址废除）：
 * - **条目**：`ppp://<条目字母>/<peerId>/<itemId>[#<episodeId>][?<params>]`
 * - **导入（query，主形态）**：`ppp://<导入字母>?src=…[&src=…][&sha256=…][&label=…]`
 * - **导入（path，等价形态）**：`ppp://<导入字母>/<host>/<path>[?query]`
 *
 * 首段**必须恰是一个小写字母**（`a`–`x`，见 `rating.ts` 字母表）：
 * `ppp://<peerId>/<itemId>` 裸条目、`ppp://a?src=…`、`ppp://i/<host>/<path>`、
 * `ppp://x/<peer>/<item>`、`ppp://add?…`、`ppp://import?url=` 与未分配字母 `y` / `z`
 * 一律 `INVALID_URI`（§3.1「已废除的旧地址形态」，无兼容层、无历史数据）。
 *
 * 其余设计约束（逐条对齐规范，不做静默容错、不自动修复）：
 * - 非法形式一律 `INVALID_URI`，已知参数取值非法一律 `BAD_PARAM`（§3.7），都带 `detail`。
 * - `peerId` 匹配注册表前必须小写化；`itemId` / `episodeId` 大小写保真（BV 号、sha）。
 * - `item-id` / `episode-id` / `pvalue` 只百分号解码一次（PPP-A-03），禁止二次解码。
 * - 已知参数（`qn` / `lang` / `ep` / `token` / 白名单 `h.*`）进 `params`；未知参数只把
 *   原名按原序列入 `ignoredParams`（§3.2：必须忽略、不得报错、禁止依赖）。
 * - `token` 禁止写入日志 / 诊断 / 错误 detail / 缓存键（§3.2、§3.6.3 第 4 条）。
 * - **评级字母只影响展示与评级元数据，完全不参与地址身份**（Kevin 2026-12-05 裁定）：
 *   `ppp://a/<peer>/<item>` ≡ `ppp://u/<peer>/<item>`、`ppp://g?src=X` ≡ `ppp://x?src=X`、
 *   `ppp://x/<host>/<path>` ≡ 任意导入字母同形 —— 见 `addressIdentity` / `stripRatingLetter` /
 *   `pppCacheKey`（键里一个字都不带字母，也不带评级类）。
 * - **单一口径 `rate`**：解析结果只输出首段字母 `rate`，评级类一律由 `rateClass(rate)` 推导，
 *   不再并列输出 `ratingLetter` / `ratingClass`；`mature` 由 `matureFromRate(rate)` 派生。
 * - **协议层不判门禁**：字母与评级只如实透传给宿主（播放器），ppp 不在此层拦人、不拦缓存。
 */

/** 条目地址解析结果：已知参数进 `params`，未知参数只留原名（`ignoredParams`）。 */
export interface PppUri {
  peerId: string;
  itemId: string;
  episodeId?: string;
  /**
   * 首段评级字母（12 个条目字母之一，§3.1）——**单一口径**：
   * 评级类由 `rateClass(rate)` 推导，`mature` 由 `matureFromRate(rate)` 派生，
   * 不再并列输出 `ratingLetter` / `ratingClass`。
   */
  rate: string;
  /** known params only (qn / lang / ep / token / h.*), decoded exactly once */
  params: Record<string, string>;
  /** unknown param names, in original order (§3.2) */
  ignoredParams: string[];
}

/** `buildPppUri` 的入参（`parsePppUri` 的返回形状即可直接回喂）。 */
export interface PppUriParts {
  peerId: string;
  itemId: string;
  episodeId?: string;
  params?: Record<string, string>;
  ignoredParams?: string[];
  /**
   * 指定评级字母（单一口径：类由 `rateClass(rate)` 推导）；必须是 12 个条目字母之一。
   * 缺省按 `pickLetter(peerId/itemId, 'item', 'unrated')` 确定性选（未分级 → `a` / `b`）；
   * 要指定其它评级类时，先用 `pickLetter(identity, kind, classKey)` 算出字母再传进来。
   */
  rate?: string;
}

/** 归一化视图：规范地址（不含 token）+ 身份键（§3.3 步骤 5，排除 token 与 h.* 值）。 */
export interface NormalizedPppUri {
  /** canonical form; the `token` parameter is never echoed (§3.3 步骤 5 / §3.6) */
  uri: string;
  /** 身份键 = `addressIdentity`：字母与评级类一个字都不进键（§3.3 步骤 5 / Kevin 2026-12-05 裁定） */
  cacheKey: string;
  peerId: string;
  itemId: string;
  episodeId?: string;
  /** 首段评级字母（展示 / 评级元数据用，**不进 `cacheKey`**） */
  rate: string;
  /** known params only, `token` removed */
  params: Record<string, string>;
  ignoredParams: string[];
}

/** §3.2 `qn` 枚举；其他取值 → `BAD_PARAM`（不得静默忽略）。 */
export const PPP_QN_VALUES = ['360', '480', '720', '1080', 'auto'] as const;
/** §3.2 `h.<name>` 白名单；`h.cookie` / `h.authorization` / `h.host` 等不开放。 */
export const PPP_HEADER_WHITELIST = ['referer', 'origin', 'user-agent'] as const;

const SCHEME = 'ppp://';
const SCHEME_RE = /^ppp:\/\//i;
const PEER_RAW_RE = /^[A-Za-z0-9._-]+$/;
/** PPP-A-02 */
const PEER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PNAME_RE = /^[A-Za-z0-9._-]+$/;
const HEX2_RE = /^[0-9A-Fa-f]{2}$/;
/** BCP-47 粗校验（§3.2）：`zh-CN` / `en` / `zh-Hans-CN` 通过，`zh_CN` 拒绝 */
const BCP47_RE = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;
/** RFC 3986 `pchar`：原样保留、禁止编码（§3.1 百分号编码规则） */
const PATH_CHAR_RE = /[A-Za-z0-9\-._~!$&'()*+,;=:@]/;
/** query 的合法原始字符：`pchar / "/" / "?"`（§3.1） */
const QUERY_CHAR_RE = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?]/;
/** 首段字母必须小写（`ppp://A/…` → `INVALID_URI`，不折叠、不猜测） */
const UPPER_LETTER_RE = /^[A-Z]$/;

function truncate(value: string, max = 48): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function invalid(detail: string): PppError {
  return new PppError('INVALID_URI', `地址语法非法：${detail}`, { detail });
}

function badParam(detail: string): PppError {
  return new PppError('BAD_PARAM', `参数非法：${detail}`, { detail });
}

/** Validate raw (still pct-encoded) characters and every `%XX` triplet of one segment. */
function assertEncoded(raw: string, label: string, allowed: RegExp): void {
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '%') {
      const hex = raw.slice(i + 1, i + 3);
      if (!HEX2_RE.test(hex)) {
        throw invalid(`${label} 含非法百分号编码（${truncate(raw.slice(i, i + 3), 8)}）`);
      }
      i += 2;
      continue;
    }
    if (!allowed.test(ch)) {
      const code = ch.charCodeAt(0);
      const shown = code < 0x20 || code === 0x7f ? `\\x${code.toString(16)}` : ch;
      throw invalid(`${label} 含未编码的非法字符「${shown}」（必须按 UTF-8 百分号编码）`);
    }
  }
}

/** Percent-decode exactly ONCE (PPP-A-03). Invalid UTF-8 sequences → INVALID_URI. */
function decodeOnce(raw: string, label: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw invalid(`${label} 百分号解码失败（非法 UTF-8 序列）`);
  }
}

/**
 * §3.2 已知参数校验。`token` 无取值校验，且它的值永远不进入任何错误文案 / detail。
 * 未知且不以 `h.` 开头的参数只记录原名（不改变解析结果）。
 */
export function applyPppParam(
  params: Record<string, string>,
  ignoredParams: string[],
  name: string,
  value: string,
): void {
  switch (name) {
    case 'qn':
      if (!(PPP_QN_VALUES as readonly string[]).includes(value)) {
        throw badParam(`qn 取值非法：${truncate(value)}（仅 360/480/720/1080/auto）`);
      }
      params.qn = value;
      return;
    case 'lang':
      if (!BCP47_RE.test(value)) {
        throw badParam(`lang 不是合法的 BCP-47 语言标签：${truncate(value)}`);
      }
      params.lang = value;
      return;
    case 'ep':
      params.ep = value;
      return;
    case 'token':
      // 值只进内存；禁止写日志、诊断、指标、错误 detail 与缓存键（§3.2 / §3.6.3）。
      params.token = value;
      return;
    default:
      if (name.startsWith('h.')) {
        const header = name.slice(2);
        if (!(PPP_HEADER_WHITELIST as readonly string[]).includes(header)) {
          throw badParam(`h.${truncate(header, 32)} 不在白名单（仅 referer/origin/user-agent）`);
        }
        params[name] = value;
        return;
      }
      // 未知参数：忽略但原名列入 ignoredParams（§3.2），每次出现都保留以维持原序。
      ignoredParams.push(name);
  }
}

/* -------------------------------------------------------------------------- */
/* 首段字母判定（§3.1 v1.0：先判字母、再判其余，顺序固定、无回溯）              */
/* -------------------------------------------------------------------------- */

/**
 * 首段必须是**条目**字母（`a b e f i j m n q r u v`）。
 * 裸条目、导入字母、`y` / `z`、大写、多字母一律 `INVALID_URI`。
 */
function requireEntryLetter(authority: string): RatingClassKey {
  if (authority === '') {
    throw invalid(
      '缺首段字母：裸条目 ppp://<peerId>/<itemId> 已于 v1.0 废除；条目必须形如 ppp://<条目字母>/<peerId>/<itemId>',
    );
  }
  if (UPPER_LETTER_RE.test(authority)) {
    throw invalid(`首段字母「${authority}」必须小写（v1.0 字母表只用小写 a–x，不折叠、不猜测）`);
  }
  if (authority.length !== 1) {
    throw invalid(`首段必须恰是一个字母（条目字母：${ITEM_LETTERS.join(' ')}），实际「${truncate(authority, 24)}」`);
  }
  if (authority === 'y' || authority === 'z') {
    throw invalid(`字母「${authority}」未分配（y / z 保留但无含义，§3.1）`);
  }
  if (isImportLetter(authority)) {
    throw invalid(
      `字母「${authority}」是导入字母，不是条目字母（字母与形态不符）；条目必须 ppp://<条目字母>/<peerId>/<itemId>，导入才是 ppp://<导入字母>?src=…`,
    );
  }
  if (!isItemLetter(authority)) {
    throw invalid(`首段不是有效字母（v1.0 字母表 a–x；条目字母：${ITEM_LETTERS.join(' ')}）`);
  }
  return rateClass(authority) as RatingClassKey;
}

/**
 * 首段必须是**导入**字母（`c d g h k l o p s t w x`）。
 * 裸地址、条目字母（含旧路由 `a` / `i`）、`y` / `z`、大写、多字母一律 `INVALID_URI`。
 */
function requireImportLetter(authority: string): RatingClassKey {
  if (authority === '') {
    throw invalid(
      '缺首段导入字母：裸地址已废除；导入必须 ppp://<导入字母>?src=… 或 ppp://<导入字母>/<host>/<path>',
    );
  }
  if (UPPER_LETTER_RE.test(authority)) {
    throw invalid(`首段字母「${authority}」必须小写（v1.0 字母表只用小写 a–x，不折叠、不猜测）`);
  }
  if (authority.length !== 1) {
    throw invalid(`首段必须恰是一个字母（导入字母：${IMPORT_LETTERS.join(' ')}），实际「${truncate(authority, 24)}」`);
  }
  if (authority === 'y' || authority === 'z') {
    throw invalid(`字母「${authority}」未分配（y / z 保留但无含义，§3.1）`);
  }
  if (!isImportLetter(authority)) {
    throw invalid(
      `字母「${authority}」是条目字母，不是导入字母（字母与形态不符；导入字母：${IMPORT_LETTERS.join(' ')}）。旧形态 ppp://a?… / ppp://i/… 已于 v1.0 废止`,
    );
  }
  return rateClass(authority) as RatingClassKey;
}

/**
 * 构建侧：定**评级字母 `rate`**（单一口径——类由字母推导，不再有并列的 ratingClass 输入）。
 *
 * - 指定 `rate` → 校验它是该形态（条目 / 导入）的合法字母，否则 `BAD_PARAM`；
 * - 缺省 → `pickLetter(identity, kind, 'unrated')` 确定性选未分级字母（条目 `a`/`b`、导入 `c`/`d`）。
 *
 * 要产出指定评级类的地址：先 `pickLetter(identity, kind, classKey)` 算出字母再传 `rate`。
 */
function resolveRate(
  options: { rate?: unknown },
  kind: 'item' | 'import',
  identity: string,
): string {
  if (options.rate !== undefined) {
    if (typeof options.rate !== 'string') throw badParam('rate 必须是字符串（评级字母 a–x）');
    const allowed = kind === 'item' ? ITEM_LETTERS : IMPORT_LETTERS;
    if (!allowed.includes(options.rate)) {
      throw badParam(
        `rate「${truncate(options.rate, 8)}」不是合法的${kind === 'item' ? '条目' : '导入'}字母（${allowed.join(' ')}）`,
      );
    }
    return options.rate;
  }
  return pickLetter(identity, kind, 'unrated');
}

/* -------------------------------------------------------------------------- */
/* 条目地址 ppp://<条目字母>/<peerId>/<itemId>[#ep][?params]                     */
/* -------------------------------------------------------------------------- */

/**
 * 解析**条目**地址（§3.1 ABNF + §3.2 参数）。
 *
 * - 首段**必须**是条目字母（`a b e f i j m n q r u v`）：裸条目 / 导入字母 / `y` / `z` /
 *   大写 / 多字母 → `INVALID_URI`。
 * - `peerId` 取字母之后的**第一段**，小写化后匹配注册表；`itemId` 取第二段；
 *   恰好三段（字母 + peerId + itemId），多一段或少一段 → `INVALID_URI`。
 *
 * @throws PppError `INVALID_URI`（语法非法）
 * @throws PppError `BAD_PARAM`（已知参数取值非法：qn 不在枚举 / lang 非 BCP-47 / h.* 非白名单）
 */
export function parsePppUri(input: unknown): PppUri {
  if (typeof input !== 'string') throw invalid('输入不是字符串');
  const scheme = SCHEME_RE.exec(input);
  if (!scheme) throw invalid('scheme 必须是 ppp://（其他 scheme 一律拒绝，防开放代理 §3.6.3）');
  const rest = input.slice(scheme[0].length);

  // ABNF：`... ["#" episode-id] ["?" query]` — fragment 在前、query 在后。
  const hashAt = rest.indexOf('#');
  const qAt = rest.indexOf('?');
  if (hashAt >= 0 && qAt >= 0 && qAt < hashAt) {
    throw invalid('「#」出现在 query 中（必须编码为 %23；query 内禁止未编码 #）');
  }

  let pathRaw = rest;
  let fragmentRaw: string | null = null;
  let queryRaw: string | null = null;
  if (hashAt >= 0) {
    pathRaw = rest.slice(0, hashAt);
    const fragmentEnd = qAt >= 0 ? qAt : rest.length;
    fragmentRaw = rest.slice(hashAt + 1, fragmentEnd);
    if (qAt >= 0) queryRaw = rest.slice(qAt + 1);
  } else if (qAt >= 0) {
    pathRaw = rest.slice(0, qAt);
    queryRaw = rest.slice(qAt + 1);
  }
  if (fragmentRaw !== null && fragmentRaw === '') {
    throw invalid('空 fragment（末尾只有「#」）');
  }

  // path = <条目字母> "/" <peer-id> "/" <item-id>（先判字母，再判其余）
  const letterEnd = pathRaw.indexOf('/');
  const authority = letterEnd < 0 ? pathRaw : pathRaw.slice(0, letterEnd);
  // 只做形态 / 字母校验（评级类由 rate 推导，解析结果不再输出 ratingClass）
  requireEntryLetter(authority);
  if (letterEnd < 0) {
    throw invalid(
      `缺「/<peerId>/<itemId>」段：条目必须形如 ppp://<条目字母>/<peerId>/<itemId>（ppp://${authority} 只是导入形态的前缀）`,
    );
  }
  const afterLetter = pathRaw.slice(letterEnd + 1);
  const peerEnd = afterLetter.indexOf('/');
  if (peerEnd < 0) {
    throw invalid('缺「/<itemId>」段：条目 path 必须恰三段（<条目字母>/<peerId>/<itemId>）');
  }
  const rawPeer = afterLetter.slice(0, peerEnd);
  const rawItem = afterLetter.slice(peerEnd + 1);
  if (!rawPeer) throw invalid('缺 peer-id（空段：ppp://<条目字母>//<itemId>）');
  if (!rawItem) throw invalid('末尾斜杠：item-id 为空');
  if (rawItem.includes('/')) throw invalid('item-id 含未编码的「/」（空段或 path 多于三段）');
  if (!PEER_RAW_RE.test(rawPeer)) throw invalid('peer-id 含非法字符（仅允许 A-Za-z0-9._-）');
  const peerId = rawPeer.toLowerCase();
  if (!PEER_ID_RE.test(peerId)) {
    throw invalid('peer-id 不符合 PPP-A-02（^[a-z0-9][a-z0-9._-]{0,63}$）');
  }
  // §2.4 规则 4 / PPP-A-12：单字母 peerId 全保留（a–z），永不作为条目 peerId。
  // （v1.0 起首段字母是协议保留位，peerId 从字母之后的 path 第一段取，二者不再争用同一段。）
  if (peerId.length === 1 && peerId >= 'a' && peerId <= 'z') {
    throw invalid(`peer-id「${peerId}」是单字母保留命名空间（§2.4 规则 4 / PPP-A-12），不是条目地址`);
  }

  assertEncoded(rawItem, 'item-id', PATH_CHAR_RE);
  const itemId = decodeOnce(rawItem, 'item-id');

  let episodeId: string | undefined;
  if (fragmentRaw !== null) {
    assertEncoded(fragmentRaw, 'episode-id', PATH_CHAR_RE);
    episodeId = decodeOnce(fragmentRaw, 'episode-id');
  }

  const params: Record<string, string> = {};
  const ignoredParams: string[] = [];
  if (queryRaw !== null) {
    if (queryRaw === '') throw invalid('空参数名（裸「?」）');
    for (const segment of queryRaw.split('&')) {
      if (segment === '') throw invalid('空参数名（「&&」或结尾「&」）');
      const eq = segment.indexOf('=');
      const rawName = eq < 0 ? segment : segment.slice(0, eq);
      const rawValue = eq < 0 ? null : segment.slice(eq + 1);
      if (!rawName) throw invalid('空参数名（「=」前没有 pname）');
      if (!PNAME_RE.test(rawName)) {
        throw invalid('参数名非法（pname 仅允许 A-Za-z0-9._-）');
      }
      let value = '';
      if (rawValue !== null) {
        assertEncoded(rawValue, `参数 ${rawName} 的值`, QUERY_CHAR_RE);
        value = decodeOnce(rawValue, `参数 ${rawName} 的值`);
      }
      applyPppParam(params, ignoredParams, rawName, value);
    }
  }

  // §3.2 `ep`：与 `#fragment` 二选一；有 fragment 时以 fragment 为准（同现已在下面拒绝）。
  if (fragmentRaw !== null && params.ep !== undefined) {
    throw invalid('#fragment 与 ?ep= 同时出现（二选一）');
  }
  if (episodeId === undefined && params.ep !== undefined && params.ep !== '') {
    episodeId = params.ep;
  }

  const uri: PppUri = {
    peerId,
    itemId,
    rate: authority,
    params,
    ignoredParams,
  };
  if (episodeId !== undefined) uri.episodeId = episodeId;
  return uri;
}

/* -------------------------------------------------------------------------- */
/* 构建与归一化                                                                */
/* -------------------------------------------------------------------------- */

function utf8Pct(value: string, label: string): string {
  try {
    return encodeURIComponent(value);
  } catch {
    throw badParam(`${label} 含无法编码的字符（孤立代理对）`);
  }
}

/** Path segment: keep `pchar` raw (禁止编码), percent-encode everything else as UTF-8. */
function encodePathSegment(value: string): string {
  let out = '';
  for (const ch of value) {
    out += PATH_CHAR_RE.test(ch) ? ch : utf8Pct(ch, '标识');
  }
  return out;
}

/**
 * Query value: unreserved stays raw, everything else pct-encoded.
 * 空格必须 `%20`（encodeURIComponent 不会产出 `+`）；`*` 等按 §3.1 示例编码为 `%2A`
 * 以保持 `token=%2Azz%2A`、`h.referer=https%3A%2F%2F…` 的规范形式。
 */
function encodeQueryValue(value: string): string {
  return utf8Pct(value, '参数值').replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * 构造**条目**地址 `ppp://<条目字母>/<peerId>/<itemId>[#<episodeId>][?<params>]`。
 *
 * - 字母：给了 `rate` 就用（必须是 12 个条目字母之一，否则 `BAD_PARAM`）；
 *   缺省按 `pickLetter(peerId/itemId, 'item', 'unrated')` 确定性选（未分级 → `a` / `b`）。
 * - 路径段按 §3.1 编码规则（pchar 原样、其余 UTF-8 pct），query 值整体严格编码。
 * - `ep` 与 `episodeId` 同值时只输出 query 形式（二者互斥，避免产出非法地址）。
 * - 未知参数只保留原名（其值不参与解析，规范要求实现禁止依赖它们）。
 * - round-trip：`parsePppUri(buildPppUri(parsePppUri(x)))` 与 `parsePppUri(x)` 等价。
 */
export function buildPppUri(parts: PppUriParts): string {
  if (!parts || typeof parts.peerId !== 'string' || typeof parts.itemId !== 'string') {
    throw badParam('buildPppUri 需要 { peerId, itemId }');
  }
  if (parts.peerId === '') throw badParam('buildPppUri 需要非空 peerId');
  if (parts.itemId === '') throw badParam('buildPppUri 需要非空 itemId');
  const params = parts.params ?? {};
  for (const name of Object.keys(params)) {
    if (!PNAME_RE.test(name)) throw badParam('参数名非法（pname 仅允许 A-Za-z0-9._-）');
  }
  const rate = resolveRate(parts, 'item', `${parts.peerId}/${parts.itemId}`);
  let out = `${SCHEME}${rate}/${parts.peerId.toLowerCase()}/${encodePathSegment(parts.itemId)}`;

  const ep = params.ep;
  const episodeId = parts.episodeId;
  const emitEp = ep !== undefined && (episodeId === undefined || episodeId === ep);
  if (episodeId !== undefined && !emitEp) out += `#${encodePathSegment(episodeId)}`;

  const query: string[] = [];
  for (const [name, value] of Object.entries(params)) {
    if (name === 'ep' && !emitEp) continue;
    query.push(`${name}=${encodeQueryValue(value)}`);
  }
  for (const name of parts.ignoredParams ?? []) {
    if (!PNAME_RE.test(name)) throw badParam('未知参数名非法（pname 仅允许 A-Za-z0-9._-）');
    query.push(name);
  }
  if (query.length) out += `?${query.join('&')}`;
  return out;
}

/** 身份键入参（`peerId` / `itemId` 版；也可直接传 `ppp://` 地址字符串）。评级不参与。 */
export interface PppCacheKeyParts {
  peerId: string;
  itemId: string;
  episodeId?: string;
  params?: Record<string, string>;
}

/**
 * 条目身份串 `<peerId>/<itemId>#<episodeId>?qn=…&lang=…`：
 * 评级字母与评级类**一个字都不进键**（Kevin 2026-12-05 裁定：字母不参与地址身份）。
 * `peerId` 小写化（与解析层同口径），`itemId` / `episodeId` 大小写保真。
 */
function entryIdentity(parts: {
  peerId: string;
  itemId: string;
  episodeId?: string;
  params?: Record<string, string>;
}): string {
  const params = parts.params ?? {};
  const qn = params.qn ?? 'auto';
  const lang = params.lang ?? '';
  return `${parts.peerId.toLowerCase()}/${parts.itemId}#${parts.episodeId ?? ''}?qn=${qn}&lang=${lang}`;
}

/** 导入身份串 `import?src=<url1>|<url2>`：`label` / `sha256` / 评级一律不进身份。 */
function importIdentity(srcs: readonly string[]): string {
  return `import?src=${srcs.join('|')}`;
}

/**
 * **去首段评级字母**（字符串级原语，不做形态校验）：
 * `ppp://a/p/1#1?qn=720` → `ppp://p/1#1?qn=720`、`ppp://g?src=X` → `ppp://?src=X`、
 * `ppp://x/host/path` → `ppp://host/path`；非 `ppp://` 输入或首段不是单字母 → **原样返回**。
 *
 * 只用于展示 / 调试 / 上层自建键；**身份判定用 `addressIdentity`** —— 剥掉字母后的
 * `ppp://host/path` 无法自证是条目还是导入，`addressIdentity` 先按字母判形态、再丢字母归一。
 */
export function stripRatingLetter(uri: string): string {
  if (typeof uri !== 'string') return uri;
  const scheme = SCHEME_RE.exec(uri);
  if (!scheme) return uri;
  const rest = uri.slice(scheme[0].length);
  const stop = rest.search(/[/?#]/);
  const head = stop < 0 ? rest : rest.slice(0, stop);
  if (!/^[a-z]$/.test(head)) return uri;
  const tail = stop < 0 ? '' : rest.slice(stop);
  return `${uri.slice(0, scheme[0].length)}${tail}`;
}

/**
 * **地址身份：评级字母完全不参与**（Kevin 2026-12-05 裁定，替代上一版「按类归一」）：
 *
 * - `ppp://a/<peer>/<item>` ≡ `ppp://u/<peer>/<item>`（**跨类也同**）；
 * - `ppp://g?src=X&sha256=…` ≡ `ppp://x?src=X&sha256=…`；
 * - `ppp://x/<host>/<path>` ≡ `ppp://<任意导入字母>/<host>/<path>`（path 形态还原成源 URL，
 *   因此它与 `ppp://g?src=<同一源>` 也是同一身份）。
 *
 * 首段字母**只用来判形态**（条目 / 导入），判完即丢，绝不进身份串。身份串本身是归一化的：
 * 条目 `<peer>/<item>#<ep>?qn=…&lang=…`、导入 `import?src=<url>|…`；
 * **分集与 `qn` / `lang` 保留**，`token`、`h.*` 值、未知参数、`label` / `sha256` 一律剔除。
 * 非 `ppp://` 输入（https 源地址、相对路径）原样返回。
 *
 * @throws PppError `INVALID_URI` / `BAD_PARAM`（地址本身非法：裸条目、未分配字母、形态不符…）
 */
export function addressIdentity(uri: string): string {
  if (typeof uri !== 'string') throw invalid('输入不是字符串');
  const scheme = SCHEME_RE.exec(uri);
  if (!scheme) return uri;
  const rest = uri.slice(scheme[0].length);
  const stop = rest.search(/[/?#]/);
  const head = stop < 0 ? rest : rest.slice(0, stop);
  if (isImportLetter(head)) {
    const tail = stop < 0 ? '' : rest.slice(stop);
    const srcs = tail.startsWith('/') ? [parsePppImportUri(uri).url] : parsePppBatchUri(uri).srcs;
    return importIdentity(srcs);
  }
  const parsed = parsePppUri(uri);
  return entryIdentity(parsed);
}

/**
 * 缓存键 / 去重键（§3.3 步骤 5）——**就是 `addressIdentity`**，字母一个字都不进键：
 *
 * - `ppp://k?src=X` ≡ `ppp://l?src=X` ≡ `ppp://s?src=X`（`k` ≡ `l` ≡ `s` 同键）；
 * - `ppp://a/<peer>/<item>` ≡ `ppp://u/<peer>/<item>`（`a` ≡ `u` 同键）；
 * - **跨 peer / 跨分集 / 跨 `qn` / `lang` 不同键**（内容不同就是不同身份）。
 *
 * **必须排除 `token` 与 `h.*` 的值** —— token 不得进入缓存键、去重键与 single-flight 键。
 *
 * @throws PppError `INVALID_URI` / `BAD_PARAM`（字符串入参按 §3.1 / §3.8 解析失败）
 */
export function pppCacheKey(input: string | PppCacheKeyParts): string {
  if (typeof input === 'string') {
    if (!SCHEME_RE.test(input)) throw invalid('pppCacheKey 需要 ppp:// 地址（或 { peerId, itemId }）');
    return addressIdentity(input);
  }
  if (!input || typeof input.peerId !== 'string' || typeof input.itemId !== 'string') {
    throw badParam('pppCacheKey 需要 ppp:// 地址或 { peerId, itemId }');
  }
  return entryIdentity(input);
}

/**
 * `normalizePppUri` 的输入：地址字符串，或**已解析形状**（`rate` 可缺省——
 * 缺省时按 `unrated` + `sha256` 确定性补字母，便于既有调用方（runtime）渐进迁移）。
 */
export type PppNormalizeInput = string | (Omit<PppUri, 'rate'> & { rate?: string });

/**
 * 归一化为规范形式：用于地址回显与身份键。
 *
 * - `uri`：规范地址（**保留评级字母 `rate`**，token 参数整体剔除，绝不回显，§3.3 步骤 5 / §3.6）。
 * - `cacheKey`：`addressIdentity` —— 字母与评级类都不进键（见 `pppCacheKey`）。
 */
export function normalizePppUri(input: PppNormalizeInput): NormalizedPppUri {
  const parsed = typeof input === 'string' ? parsePppUri(input) : input;
  const params: Record<string, string> = { ...parsed.params };
  delete params.token;
  const rate = parsed.rate ?? pickLetter(`${parsed.peerId}/${parsed.itemId}`, 'item', 'unrated');
  const uri = buildPppUri({
    peerId: parsed.peerId,
    itemId: parsed.itemId,
    episodeId: parsed.episodeId,
    params,
    ignoredParams: parsed.ignoredParams,
    rate,
  });
  const normalized: NormalizedPppUri = {
    uri,
    cacheKey: pppCacheKey({
      peerId: parsed.peerId,
      itemId: parsed.itemId,
      episodeId: parsed.episodeId,
      params,
    }),
    peerId: parsed.peerId,
    itemId: parsed.itemId,
    rate,
    params,
    ignoredParams: [...parsed.ignoredParams],
  };
  if (parsed.episodeId !== undefined) normalized.episodeId = parsed.episodeId;
  return normalized;
}

/* -------------------------------------------------------------------------- */
/* 保留 peerId（§2.4 规则 4 / PPP-A-12）                                        */
/* -------------------------------------------------------------------------- */

/**
 * §2.4 规则 4 / PPP-A-12：**保留 peerId 判定**（注册表必须拒绝的集合）。
 *
 * - 归一化（小写化 + 不在 `[a-z0-9._-]` 的字符替换为 `-`）后**长度为 1 的纯 ASCII 字母**
 *   （`a`–`z`，26 个）→ `true`：v1.0 起这 26 个字母是协议自己的短形式空间（首段评级字母
 *   就从这里取），谁先注谁占位会造成路由歧义与抢注，必须一次性封死；
 * - 归一化后为历史保留字 **`add`**（已废止的批量口名字）与 **`import`**（v0.3.1 旧导入口）
 *   → `true`（名字保留、形式废除）；
 * - 其余一律 `false`（非字符串输入同样 `false`）。
 */
export function isReservedPeerId(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const normalized = id.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  if (normalized.length === 1 && normalized >= 'a' && normalized <= 'z') return true;
  return normalized === 'add' || normalized === 'import';
}

/* -------------------------------------------------------------------------- */
/* 导入 path 形态：ppp://<导入字母>/<host>/<path>[?query]                        */
/* -------------------------------------------------------------------------- */

const IMPORT_SCHEME_RE = /^ppp:\/\//i;
/** 源地址前缀（构建侧只接受小写 `https://`，保证剥前缀后逐字节还原）。 */
const HTTPS_PREFIX = 'https://';
/** §3.8 导入链路硬规定 1：整串（含 scheme）≤ 4096 字符，超限 → `INVALID_URI`。 */
const IMPORT_MAX_LENGTH = 4096;
/** 深链 path / query 中可原样出现的 RFC 3986 字符（`%` 不在其中 → 必须编码）。 */
const IMPORT_RAW_CHAR_RE = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?]/;
/** 解码后出现内嵌 scheme（`http://…`、`ftp://…`）→ 拒绝。 */
const EMBEDDED_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.\-]*:\/\//;
/** 解码后仍含未编码的空白 / 控制字符 → 拒绝。 */
const RAW_SPACE_RE = /[\u0000-\u0020\u007f]/;

/** 拆 `ppp://` 之后的部分：首段（字母）与 tail（含引导的 `/`、`?`、`#`，可为空）。 */
function splitImportAuthority(rest: string): { authority: string; tail: string } {
  const stopAt = rest.search(/[/?#]/);
  if (stopAt < 0) return { authority: rest, tail: '' };
  return { authority: rest.slice(0, stopAt), tail: rest.slice(stopAt) };
}

/**
 * **v0.8.2 导入目标主机必须含点**（Zang 批准口径，**纯语法**）：剥出的主机为
 * **单标签**（不含 `.`，如 `example`）→ 拒绝，必须在拉取前确定性报码。
 *
 * **只看语法、不看注册表**：**不**内置已知 peerId 名单、**不**判「后缀是不是公共顶级域」
 * —— `ppp://` 解析不得依赖客户端已安装什么，现役 peer 一改就得改核心的名单不可接受；
 * 同形状必须同结果（`a.vod` 与 `bilibili.vod` 都是带点主机，一律放行）。
 *
 * **错误归因**：https 目标的主机必然带点（域名或 IPv4），或为 IPv6 字面量（已由既有策略
 * 单独拒），故单标签只可能是把条目地址误写成导入形态。
 *
 * @returns 拒绝理由（非空）或 `null`（不属本规则）。
 */
function importHostViolation(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === '') return null;
  if (host.includes(':')) return null; // IPv6 字面量：既有策略拒
  if (/^[0-9]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return null; // 整数 / 十六进制 IP：既有策略拒
  if (host === 'localhost') return null; // 回环主机名：既有策略拒（v0.8.2 不重复）
  if (!host.includes('.')) {
    return `导入目标主机必须是域名或 IP（含点）：${host} 是单标签主机。若这是条目地址，请用 ppp://<条目字母>/<peerId>/<itemId>`;
  }
  return null;
}

/**
 * 解码后的目标地址必须是绝对 https 且主机不命中黑名单（与出口策略同一套口径）。
 *
 * `hostViolationCode`：单标签主机这一条按**调用方语境**报码（§3.8 规则 7）——
 * path 形态是路径语法层 → `INVALID_URI`；query 形态的 `src` 是**参数值**非法 → `BAD_PARAM`。
 * 其余主机拒绝（userinfo、回环 / 内网 / 字面 IP、非 https）一律维持既有 `INVALID_URI`。
 */
function assertImportTarget(url: string, hostViolationCode: 'INVALID_URI' | 'BAD_PARAM' = 'INVALID_URI'): void {
  if (RAW_SPACE_RE.test(url)) {
    throw invalid(`目标地址含未编码的空白 / 控制字符：${truncate(url, 64)}`);
  }
  if (EMBEDDED_SCHEME_RE.test(url.slice(HTTPS_PREFIX.length))) {
    throw invalid(`目标必须是 https 源地址（禁止内嵌 scheme：${truncate(url, 64)}）`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid(`解码后不是合法 URL：${truncate(url, 64)}`);
  }
  if (parsed.protocol !== 'https:') {
    throw invalid(`解码后不是绝对 https 地址：${truncate(url, 64)}`);
  }
  // v0.8.2：先拦「单标签主机」（纯语法、指向性文案），其余仍走 §7.5 出口策略。
  const hostViolation = importHostViolation(parsed.hostname);
  if (hostViolation !== null) {
    throw hostViolationCode === 'BAD_PARAM' ? badParam(hostViolation) : invalid(hostViolation);
  }
  try {
    // 与出口策略共用同一套黑名单：回环 / 内网 / 链路本地 / 单标签主机 / userinfo；
    // 字面 IP 较 §7.5 更严：导入深链一律不接受（§3.8 导入链路硬规定 2）。
    assertFetchableUrl(url, { allowIpLiterals: false });
  } catch (error) {
    throw invalid(`目标地址不被接受：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 导入 path 形态的解析结果：源地址 + 首段评级字母（单一口径 `rate`）。 */
export interface PppImportUri {
  /** 解码后的绝对 https 地址（站点生成时恒为 `https:`） */
  url: string;
  /**
   * 首段导入字母（12 个之一，§3.1）——**单一口径**：
   * 评级类由 `rateClass(rate)` 推导、`mature` 由 `matureFromRate(rate)` 派生。
   */
  rate: string;
}

/**
 * 解析**导入 path 形态** `ppp://<导入字母>/<host>/<path>[?query]` → 绝对 https 源地址
 * （**只解码一次**，§3.8）。
 *
 * - 首段**必须**是导入字母（`c d g h k l o p s t w x`）；条目字母（含旧路由 `i` / `a`）、
 *   `y` / `z`、裸地址 → `INVALID_URI`。
 * - `?query` 全部属于源地址本身（协议层原样透传，不解析、不回显）。
 * - 字母**不参与**身份：字母只声明评级（只收紧不放宽），客户端不得因重算不符而拒绝。
 *
 * @throws PppError `INVALID_URI`（非 ppp scheme / 首段不是导入字母 / path 为空或缺段 /
 *   fragment / 非法 pct / 解码后非绝对 https / 主机命中黑名单 / 单标签主机 / 超长 / 非字符串）
 */
export function parsePppImportUri(input: string): PppImportUri {
  if (typeof input !== 'string') throw invalid('输入不是字符串');
  if (input.length > IMPORT_MAX_LENGTH) {
    throw invalid(`整串长度 ${input.length} > ${IMPORT_MAX_LENGTH}（§3.8 导入链路硬规定 1）`);
  }
  const scheme = IMPORT_SCHEME_RE.exec(input);
  if (!scheme) throw invalid('scheme 必须是 ppp://（其他 scheme 一律拒绝）');
  const { authority, tail } = splitImportAuthority(input.slice(scheme[0].length));
  // 只做形态 / 字母校验（评级类由 rate 推导）
  requireImportLetter(authority);
  if (!tail.startsWith('/')) {
    throw invalid(
      `导入 path 形态必须形如 ppp://<导入字母>/<host>/<path>（缺少 path；带 ?src= 的是 query 形态，用 parsePppBatchUri）`,
    );
  }
  if (tail.includes('#')) throw invalid('import 深链不支持 fragment（「#」必须编码进地址）');
  const raw = tail.slice(1);
  if (raw === '') throw invalid('path 为空（ppp://<导入字母>/ 之后必须有 <host>/<path>）');
  if (!raw.includes('/')) throw invalid('导入 path 形态必须有 <host>/<path> 两段（缺 path）');
  const decoded = decodeOnce(raw, 'ppp://<导入字母>/ 导入深链');
  if (decoded.includes('#')) throw invalid('import 深链不支持 fragment（解码后仍含「#」）');
  const url = `${HTTPS_PREFIX}${decoded}`;
  assertImportTarget(url);
  return { url, rate: authority };
}

/**
 * 是否为导入 **path** 形态（只判形状：scheme 与首段字母大小写不敏感，首段是导入字母且带 path）。
 * 内容错误（空 path、http 源、内网主机、单标签主机…）交给 `parsePppImportUri` 报码。
 */
export function isPppImportUri(input: string): boolean {
  if (typeof input !== 'string') return false;
  const scheme = IMPORT_SCHEME_RE.exec(input);
  if (!scheme) return false;
  const { authority, tail } = splitImportAuthority(input.slice(scheme[0].length));
  return isImportLetter(authority.toLowerCase()) && tail.startsWith('/');
}

/**
 * 构建导入 path 形态 `ppp://<导入字母>/<host>/<path>[?query]`：剥掉 `https://` 前缀直接拼在
 * 字母之后，**不做整体编码** —— `:` `/` `@` `?` `=` `&` 原样保留，只有空格、非 ASCII 与 `%`
 * 按 RFC 3986 编码。构建结果会被自己反解一次并逐字节比对。
 *
 * - 字母：`rate` 指定则校验必须是 12 个导入字母之一；缺省按
 *   `pickLetter(源 URL, 'import', 'unrated')` 确定性选（未分级 → `c` / `d`）。
 *
 * @throws PppError `BAD_PARAM`（非字符串 / 空 url / 不是小写 `https://` 开头 / `rate` 非法）
 * @throws PppError `INVALID_URI`（含 fragment / 主机命中黑名单 / 无法逐字节还原）
 */
export function buildPppImportUri(url: string, options: { rate?: string } = {}): string {
  if (typeof url !== 'string' || url === '') {
    throw badParam('buildPppImportUri 需要 https 源地址字符串');
  }
  if (!url.startsWith(HTTPS_PREFIX)) {
    throw badParam(`只接受 ${HTTPS_PREFIX} 源地址：${truncate(url, 64)}`);
  }
  const rest = url.slice(HTTPS_PREFIX.length);
  if (rest.includes('#')) {
    throw invalid(`源地址含 fragment（「#」不允许进入导入深链）：${truncate(url, 64)}`);
  }
  const rate = resolveRate(options ?? {}, 'import', url);
  let tail = '';
  for (const ch of rest) tail += IMPORT_RAW_CHAR_RE.test(ch) ? ch : utf8Pct(ch, '源地址');
  const deepLink = `${SCHEME}${rate}/${tail}`;
  const parsed = parsePppImportUri(deepLink);
  if (parsed.url !== url || parsed.rate !== rate) {
    throw invalid(`源地址无法逐字节还原（禁止用它生成深链）：${truncate(url, 64)}`);
  }
  return deepLink;
}

/* -------------------------------------------------------------------------- */
/* 导入 query 形态：ppp://<导入字母>?src=…[&sha256=…][&label=…]                 */
/* -------------------------------------------------------------------------- */

/** 导入 query 形态的解析结果（批量 / 带哈希 / 带展示名，§3.8）。 */
export interface PppBatchUri {
  /** 解码一次后的绝对 https 源地址，1–5 条、保持原序 */
  srcs: string[];
  /** 展示名（解码一次，≤100 字符）；仅用于预览，不参与 peerId 判定 */
  label?: string;
  /** 内容哈希（`^[0-9a-fA-F]{64}$`，原样透传、大小写保真） */
  sha256?: string;
  /** 未知参数名，按原序（§3.8 规则 5 / §3.2 同口径） */
  ignoredParams: string[];
  /**
   * 首段导入字母（12 个之一，§3.1）——**单一口径**：
   * 评级类由 `rateClass(rate)` 推导，`w` / `x` 即成人源（`matureFromRate` → true）。
   */
  rate: string;
}

/** §3.8 规则 1：`src` 上限 5 条。 */
const BATCH_MAX_SRCS = 5;
/** §3.8 规则 3：`label` ≤ 100 字符。 */
const BATCH_LABEL_MAX = 100;
/** §3.8 规则 4：`sha256` = 64HEX（比较时大小写不敏感，存储保真）。 */
const SHA256_RE = /^[0-9a-fA-F]{64}$/;

/**
 * 导入 query 形态的取值解码：pct 三元组 / 未编码非法字符 / 解码失败一律 `BAD_PARAM`
 * （§3.8 规则 2：`src` 是参数值）。只解码一次（PPP-A-03）。
 */
function decodeBatchValue(raw: string, label: string): string {
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '%') {
      const hex = raw.slice(i + 1, i + 3);
      if (!HEX2_RE.test(hex)) {
        throw badParam(`${label} 含非法百分号编码（${truncate(raw.slice(i, i + 3), 8)}）`);
      }
      i += 2;
      continue;
    }
    if (!QUERY_CHAR_RE.test(ch)) {
      const code = ch.charCodeAt(0);
      const shown = code < 0x20 || code === 0x7f ? `\\x${code.toString(16)}` : ch;
      throw badParam(`${label} 含未编码的非法字符「${shown}」（必须按 UTF-8 百分号编码）`);
    }
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    throw badParam(`${label} 百分号解码失败（非法 UTF-8 序列）`);
  }
}

/**
 * 解析**导入 query 形态** `ppp://<导入字母>?src=…[&src=…][&sha256=…][&label=…]`（§3.8 主形态）。
 *
 * - 首段**必须**是导入字母（`c d g h k l o p s t w x`）且**无 path**；条目字母
 *   （`ppp://a?src=…`、`ppp://i?src=…`——旧导入写法）、`add` / `import`、`y` / `z`、
 *   裸地址、字母后带 `/` → `INVALID_URI`。
 * - `src` **1–5 个**：0 个或超过 5 个 → `BAD_PARAM`（整条拒绝，禁止截断）；
 *   每个 `src` 只解码一次，解码后必须是绝对 `https:` 地址；主机校验与 path 形态同一套，
 *   其中**单标签主机按参数值非法报 `BAD_PARAM`**（§3.8 规则 7）。
 * - `label` 解码一次、≤100 字符；`sha256` 为 64 位十六进制（大小写保真透传）。
 * - 其余未知参数按 §3.2 同口径：忽略、原名按原序入 `ignoredParams`（含 `v` / `mature`）。
 *
 * @throws PppError `INVALID_URI`（非 ppp scheme / 首段不是导入字母 / 带 path / fragment /
 *   参数名非法 / 结构非法 / 整串 > 4096 / 非字符串）
 * @throws PppError `BAD_PARAM`（缺 `src` / `src` > 5 / 取值空或非绝对 https / 单标签主机 /
 *   非法 pct / `label` 超长 / `sha256` 格式不符）
 */
export function parsePppBatchUri(input: string): PppBatchUri {
  if (typeof input !== 'string') throw invalid('输入不是字符串');
  if (input.length > IMPORT_MAX_LENGTH) {
    throw invalid(`整串长度 ${input.length} > ${IMPORT_MAX_LENGTH}（§3.8 导入链路硬规定 1）`);
  }
  const scheme = IMPORT_SCHEME_RE.exec(input);
  if (!scheme) throw invalid('scheme 必须是 ppp://（其他 scheme 一律拒绝）');
  const { authority, tail } = splitImportAuthority(input.slice(scheme[0].length));
  // 只做形态 / 字母校验（评级类由 rate 推导）
  requireImportLetter(authority);
  if (tail.startsWith('/')) {
    throw invalid(
      '导入 query 形态字母后不得带 path（ppp://<导入字母>?src=…）；带 path 的是 path 形态，用 parsePppImportUri',
    );
  }
  if (tail.includes('#')) throw invalid('批量路由不支持 fragment（「#」必须编码进 src 取值）');

  const srcs: string[] = [];
  const ignoredParams: string[] = [];
  let label: string | undefined;
  let sha256: string | undefined;
  if (tail.startsWith('?')) {
    const queryRaw = tail.slice(1);
    if (queryRaw !== '') {
      for (const segment of queryRaw.split('&')) {
        if (segment === '') throw invalid('空参数名（「&&」或结尾「&」）');
        const eq = segment.indexOf('=');
        const rawName = eq < 0 ? segment : segment.slice(0, eq);
        const rawValue = eq < 0 ? null : segment.slice(eq + 1);
        if (!rawName || !PNAME_RE.test(rawName)) {
          throw invalid('参数名非法（pname 仅允许 A-Za-z0-9._-）');
        }
        switch (rawName) {
          case 'src': {
            const value = rawValue === null ? '' : decodeBatchValue(rawValue, 'src');
            if (value === '') throw badParam('src 取值为空（§3.8 规则 1：1–5 个）');
            let parsedSrc: URL;
            try {
              parsedSrc = new URL(value);
            } catch {
              throw badParam(`src 不是绝对地址：${truncate(value, 64)}`);
            }
            if (parsedSrc.protocol !== 'https:') {
              throw badParam(`src 仅接受 https：${truncate(value, 64)}`);
            }
            // 主机校验与 path 形态完全同一套（§3.8 规则 7）；query 形态的 src 是**参数值**，
            // 单标签主机按参数值非法报 BAD_PARAM（path 形态同情形报 INVALID_URI）。
            assertImportTarget(value, 'BAD_PARAM');
            srcs.push(value);
            break;
          }
          case 'label': {
            if (label !== undefined) throw badParam('label 重复出现');
            const value = rawValue === null ? '' : decodeBatchValue(rawValue, 'label');
            if (value.length > BATCH_LABEL_MAX) {
              throw badParam(`label 超长（${value.length} > ${BATCH_LABEL_MAX} 字符）`);
            }
            label = value;
            break;
          }
          case 'sha256': {
            if (sha256 !== undefined) throw badParam('sha256 重复出现');
            const value = rawValue === null ? '' : decodeBatchValue(rawValue, 'sha256');
            if (!SHA256_RE.test(value)) throw badParam('sha256 必须是 64 位十六进制');
            sha256 = value;
            break;
          }
          default:
            // 未知参数：忽略但原名列入 ignoredParams（§3.8 规则 5，与 §3.2 同口径；含 `v`）。
            ignoredParams.push(rawName);
        }
      }
    }
  }
  if (!srcs.length) throw badParam('缺 src（ppp://<导入字母>?src=…，1–5 个）');
  if (srcs.length > BATCH_MAX_SRCS) {
    throw badParam(`src 超过 ${BATCH_MAX_SRCS} 个（实际 ${srcs.length}，必须整条拒绝）`);
  }
  const batch: PppBatchUri = { srcs, ignoredParams, rate: authority };
  if (label !== undefined) batch.label = label;
  if (sha256 !== undefined) batch.sha256 = sha256;
  return batch;
}

/**
 * 是否为导入 **query** 形态（只判形状：scheme 与首段字母大小写不敏感，首段是导入字母且无 path）。
 * 内容错误（缺 `src`、fragment、超长、单标签主机…）交给 `parsePppBatchUri` 报码。
 */
export function isPppBatchUri(input: string): boolean {
  if (typeof input !== 'string') return false;
  const scheme = IMPORT_SCHEME_RE.exec(input);
  if (!scheme) return false;
  const { authority, tail } = splitImportAuthority(input.slice(scheme[0].length));
  return isImportLetter(authority.toLowerCase()) && !tail.startsWith('/');
}

/**
 * 构建导入 query 形态 `ppp://<导入字母>?src=…[&sha256=…][&label=…]`：每个 `src` 整体百分号
 * 编码（解码一次即逐字节还原），`label` 同样整体编码，`sha256` 原样，未知参数只带原名。
 * 构建结果会反解一次并逐字节比对。
 *
 * 字母：`rate` 指定则校验必须是 12 个导入字母之一；缺省按
 * `pickLetter(srcs[0], 'import', 'unrated')`（多条取**首条**为 identity，确定性）选
 * 未分级字母（`c` / `d`）。
 *
 * @throws PppError `BAD_PARAM`（缺 /空 `src`、超过 5 条、非 https、`sha256` 格式不符、
 *   `label` 无法编码、未知参数名非法、评级类 / 字母非法）
 * @throws PppError `INVALID_URI`（无法逐字节还原 / 整串超长 —— 由反解抛出）
 */
export function buildPppBatchUri(parts: {
  srcs: string[];
  label?: string;
  sha256?: string;
  ignoredParams?: string[];
  rate?: string;
}): string {
  if (!parts || !Array.isArray(parts.srcs)) throw badParam('buildPppBatchUri 需要 { srcs: string[] }');
  if (!parts.srcs.length) throw badParam('缺 src（ppp://<导入字母>?src=…，1–5 个）');
  if (parts.srcs.length > BATCH_MAX_SRCS) {
    throw badParam(`src 超过 ${BATCH_MAX_SRCS} 个（实际 ${parts.srcs.length}，必须整条拒绝）`);
  }
  for (const src of parts.srcs) {
    if (typeof src !== 'string' || src === '') throw badParam('src 必须是非空字符串');
  }
  const rate = resolveRate(parts, 'import', parts.srcs[0]);
  const query: string[] = [];
  for (const src of parts.srcs) query.push(`src=${utf8Pct(src, 'src')}`);
  if (parts.label !== undefined) {
    if (typeof parts.label !== 'string') throw badParam('label 必须是字符串');
    query.push(`label=${utf8Pct(parts.label, 'label')}`);
  }
  if (parts.sha256 !== undefined) {
    if (typeof parts.sha256 !== 'string' || !SHA256_RE.test(parts.sha256)) {
      throw badParam('sha256 必须是 64 位十六进制');
    }
    query.push(`sha256=${parts.sha256}`);
  }
  for (const name of parts.ignoredParams ?? []) {
    if (typeof name !== 'string' || !PNAME_RE.test(name)) {
      throw badParam('未知参数名非法（pname 仅允许 A-Za-z0-9._-）');
    }
    query.push(name);
  }
  const deepLink = `${SCHEME}${rate}?${query.join('&')}`;
  const parsed = parsePppBatchUri(deepLink);
  const srcsMatch =
    parsed.srcs.length === parts.srcs.length && parsed.srcs.every((src, index) => src === parts.srcs[index]);
  if (!srcsMatch) throw invalid('src 无法逐字节还原（禁止用它生成深链）');
  if ((parts.label ?? undefined) !== parsed.label || (parts.sha256 ?? undefined) !== parsed.sha256) {
    throw invalid('label / sha256 无法逐字节还原（禁止用它生成深链）');
  }
  if (parsed.rate !== rate) throw invalid('评级字母无法还原（禁止用它生成深链）');
  const ignored = parts.ignoredParams ?? [];
  if (ignored.length !== parsed.ignoredParams.length || ignored.some((name, i) => name !== parsed.ignoredParams[i])) {
    throw invalid('未知参数无法逐字节还原（禁止用它生成深链）');
  }
  return deepLink;
}
