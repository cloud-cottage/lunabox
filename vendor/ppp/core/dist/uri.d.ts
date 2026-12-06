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
export declare const PPP_QN_VALUES: readonly ["360", "480", "720", "1080", "auto"];
/** §3.2 `h.<name>` 白名单；`h.cookie` / `h.authorization` / `h.host` 等不开放。 */
export declare const PPP_HEADER_WHITELIST: readonly ["referer", "origin", "user-agent"];
/**
 * §3.2 已知参数校验。`token` 无取值校验，且它的值永远不进入任何错误文案 / detail。
 * 未知且不以 `h.` 开头的参数只记录原名（不改变解析结果）。
 */
export declare function applyPppParam(params: Record<string, string>, ignoredParams: string[], name: string, value: string): void;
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
export declare function parsePppUri(input: unknown): PppUri;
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
export declare function buildPppUri(parts: PppUriParts): string;
/** 身份键入参（`peerId` / `itemId` 版；也可直接传 `ppp://` 地址字符串）。评级不参与。 */
export interface PppCacheKeyParts {
    peerId: string;
    itemId: string;
    episodeId?: string;
    params?: Record<string, string>;
}
/**
 * **去首段评级字母**（字符串级原语，不做形态校验）：
 * `ppp://a/p/1#1?qn=720` → `ppp://p/1#1?qn=720`、`ppp://g?src=X` → `ppp://?src=X`、
 * `ppp://x/host/path` → `ppp://host/path`；非 `ppp://` 输入或首段不是单字母 → **原样返回**。
 *
 * 只用于展示 / 调试 / 上层自建键；**身份判定用 `addressIdentity`** —— 剥掉字母后的
 * `ppp://host/path` 无法自证是条目还是导入，`addressIdentity` 先按字母判形态、再丢字母归一。
 */
export declare function stripRatingLetter(uri: string): string;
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
export declare function addressIdentity(uri: string): string;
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
export declare function pppCacheKey(input: string | PppCacheKeyParts): string;
/**
 * `normalizePppUri` 的输入：地址字符串，或**已解析形状**（`rate` 可缺省——
 * 缺省时按 `unrated` + `sha256` 确定性补字母，便于既有调用方（runtime）渐进迁移）。
 */
export type PppNormalizeInput = string | (Omit<PppUri, 'rate'> & {
    rate?: string;
});
/**
 * 归一化为规范形式：用于地址回显与身份键。
 *
 * - `uri`：规范地址（**保留评级字母 `rate`**，token 参数整体剔除，绝不回显，§3.3 步骤 5 / §3.6）。
 * - `cacheKey`：`addressIdentity` —— 字母与评级类都不进键（见 `pppCacheKey`）。
 */
export declare function normalizePppUri(input: PppNormalizeInput): NormalizedPppUri;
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
export declare function isReservedPeerId(id: unknown): boolean;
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
export declare function parsePppImportUri(input: string): PppImportUri;
/**
 * 是否为导入 **path** 形态（只判形状：scheme 与首段字母大小写不敏感，首段是导入字母且带 path）。
 * 内容错误（空 path、http 源、内网主机、单标签主机…）交给 `parsePppImportUri` 报码。
 */
export declare function isPppImportUri(input: string): boolean;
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
export declare function buildPppImportUri(url: string, options?: {
    rate?: string;
}): string;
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
export declare function parsePppBatchUri(input: string): PppBatchUri;
/**
 * 是否为导入 **query** 形态（只判形状：scheme 与首段字母大小写不敏感，首段是导入字母且无 path）。
 * 内容错误（缺 `src`、fragment、超长、单标签主机…）交给 `parsePppBatchUri` 报码。
 */
export declare function isPppBatchUri(input: string): boolean;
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
export declare function buildPppBatchUri(parts: {
    srcs: string[];
    label?: string;
    sha256?: string;
    ignoredParams?: string[];
    rate?: string;
}): string;
//# sourceMappingURL=uri.d.ts.map