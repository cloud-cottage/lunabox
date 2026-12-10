// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * `ppp://` 深链（docs/深链协议ppp.md **v2**）：一键导入源（主）+ 定点播放（次）。
 *
 * 分层（每层都可单独验收）：
 *  - `parseDeepLink` —— 纯函数，只做校验，**不碰网络与存储**（单测覆盖 §三 七条 + 播放形态边界
 *                      + §3.8 `a` 形式的 `sha256` 格式门）；
 *  - `fetchAndPlan`  —— ② 逐个抓取 + 类型识别（`@ppp0/runtime` 的 `isStaticDoc` / `parseManifest`），
 *                       逐条独立：一条坏不影响其余；
 *                       **§3.8 规则 4（J-6）**：`a` 形式带 `sha256` 时，**先做「响应可用性」
 *                       前置校验**（HTTP 2xx / JSON 类 content-type / 0 < 体 ≤ 1 MiB），任一不满足
 *                       ⇒ `upstream-error`（抓取失败）**不进哈希比对** —— 否则代理错误页会被算成
 *                       「内容被篡」；三门都过才对**原始字节**算 SHA-256，不匹配 ⇒ 该条
 *                       `hash-mismatch`：**默认阻断（不落盘）**，但预览里给显式覆盖入口；
 *                       `src` 指向可变分支引用（`@main` / `/main/` …）时预览与日志都标注提示；
 *  - `installPlan`   —— ④ 逐个注册（L0 ⇒ 静态 peer + `flow.sources`；L1 ⇒ `registerHppPeer` +
 *                       `flow.hppSources`）+ ⑤ 汇总；`peer.id` 已存在 ⇒ `duplicate`，不覆盖；
 *  - `handleDeepLink`—— 统一入口：`getCurrent()`（冷启动，只取一次）与 `onOpenUrl`（热唤起）
 *                       都进这里，校验 → 分级反馈 → 分支。
 *
 * 红线：
 *  - **绝不静默安装**：解析/校验阶段零请求，抓取只到「预览」，注册必须过用户确认；
 *  - 非 `ppp` scheme 应用内不处理（只控制台一行，不弹提示）；
 *  - 深链不携带任何凭据；`src` 只接受 https（拒绝 http/file/data、userinfo、字面 IP、回环/内网）。
 */
import { invoke } from "@tauri-apps/api/core";
import { assertFetchableUrl } from "@ppp0/core";
import {
  addressKey,
  batchMirrors,
  entryUri,
  isAdultUri,
  letterKind,
  parseEntryUri,
} from "./ppp-addr";
import {
  MAX_HASH_BODY_BYTES,
  buildCandidates,
  docMirrorsOf,
  head12,
  orderByHealth,
  pickVerified,
  type CandidateResponse,
} from "./data/importCandidates";
import { healthFor, recordHealth } from "./state/sourceHealth";
import {
  createStaticPeer,
  isStaticDoc,
  parseManifest,
  parseStaticDoc,
  type ManifestPlugin,
  type ParsedManifest,
  type StaticDocLike,
} from "@ppp0/runtime";
import {
  BROWSE_PEERS,
  getDataSource,
  getRuntime,
  registerBrowsePeer,
  registerHppPeer,
  saveL0Source,
  setDataSource,
  setPeerEnabled,
} from "./data";
import { loadSources, upsertSource, type SourceEntry } from "./state/sources";
import { ADULT_DISABLED_TEXT, isAdultEnabled, setAdultEnabled, type AdultConsentPrompt } from "./state/adult";

/* ---------------- 拒绝码 → 文案（§三） ---------------- */

export type DeepLinkFail =
  | "malformed"
  | "scheme"
  | "unknown-peer"
  | "too-many"
  | "insecure"
  | "too-large"
  | "bad-payload"
  | "fetch-failed"
  /** §3.8 规则 4：`sha256` 不是 64 位十六进制 ⇒ 整条深链拒绝（零网络） */
  | "sha256-invalid"
  /** §3.8 规则 4：**抓取失败**（HTTP 非 2xx / 非 JSON content-type / 空体或 >1 MiB）——
   *  与 `hash-mismatch` 严格分开：响应本身不可用，**不进哈希比对**，绝不报成「内容被篡」 */
  | "upstream-error"
  /** §3.8 规则 4：声明哈希与抓到的内容不一致 ⇒ 该条默认阻断导入（预览中可显式覆盖） */
  | "hash-mismatch"
  /**
   * ppp v0.8：带 `x/` 前缀（成人标记）的链接，在用户未确认「用时同意」时被门禁拦下。
   * 拒绝发生在**抓取之前**：零网络请求、零预览，也不注册任何源。
   * 同意只在用时征询（设置页不提供开关，Zang 裁决 2026-12-05）。
   */
  | "adult-disabled";

export const FAIL_TEXT: Record<DeepLinkFail, string> = {
  malformed: "链接格式不正确",
  scheme: "不支持的链接",
  "unknown-peer": "未导入该源",
  "too-many": "一次最多导入 5 个源",
  insecure: "只接受 https 地址",
  "too-large": "源文件过大",
  "bad-payload": "不是可识别的 PPP 源",
  "fetch-failed": "下载失败",
  "sha256-invalid": "sha256 格式不正确",
  "upstream-error": "上游响应不可用（网络或代理故障），未做哈希校验",
  "hash-mismatch": "哈希校验不匹配（默认阻断，可在预览中显式覆盖）",
  "adult-disabled": ADULT_DISABLED_TEXT,
};

/** `peer.id` 已存在 ⇒ 标记文案（不覆盖，由用户决定是否替换） */
export const DUPLICATE_TEXT = "该源已存在";

/* ---------------- 上限常量（§三.1 / §三.6；播放形态沿用 v1 §三.7） ---------------- */

/** 导入形态：整串 ≤ 4096 */
export const MAX_IMPORT_URL = 4096;
/** 导入形态：`src` 1–5 个 */
export const MAX_SOURCES = 5;
/** 单文件 ≤ 2 MiB */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/**
 * §3.8 规则 4 的**前置校验**上限：带声明哈希时，响应体必须 `0 < n ≤ 1 MiB`，
 * 超过即判 `upstream-error`（不进哈希比对）——比 2 MiB 的通用上限更严，
 * 因为这一门管的是「这份响应值不值得拿去算哈希」。
 * 实现在 `data/importCandidates.ts`（多候选调度与单候选共用同一门），这里只做透出。
 */
export { MAX_HASH_BODY_BYTES, isJsonContentType } from "./data/importCandidates";
/** 播放形态：整串 ≤ 2048 */
export const MAX_PLAY_URL = 2048;
/** 播放形态：peerId / itemId 各 ≤ 256 */
export const MAX_SEGMENT = 256;

/* ---------------- 解析（纯函数） ---------------- */

export type HasPeer = (peerId: string) => boolean;

/** 运行时 peer 存在性：fixture 档 = 内置 BROWSE_PEERS；runtime 档 = 已注册 peer（含 L1） */
export const defaultHasPeer: HasPeer = (peerId) =>
  BROWSE_PEERS.some((p) => p.peerId === peerId);

export type ParsedImport = {
  ok: true;
  kind: "import";
  urls: string[];
  /** §3.8 `a` 形式声明的内容哈希（已归一为小写 64 hex；缺省 = 不声明） */
  sha256?: string;
  /**
   * 导入地址声明的镜像（`m=`，ppp 0.3.0）：按声明顺序、已解码。
   * **没有声明时不带该字段**；0.2.x 的 `parsePppBatchUri()` 不给这个字段 ⇒ 恒缺席
   * （`m=` 落在 `ignoredParams`，行为与现状一致）。
   */
  mirrors?: string[];
  /** ppp v0.8：`ppp://x/` 前缀 ⇒ 成人内容（与文档自身 `mature` 标记无关） */
  adult?: true;
};
export type ParsedPlay = {
  ok: true;
  kind: "play";
  urn: string;
  peerId: string;
  itemId: string;
  episodeId?: string;
  /** ppp v0.8：`ppp://x/` 前缀 ⇒ 成人内容 */
  adult?: true;
};
export type ParsedReject = { ok: false; reason: DeepLinkFail };

export type ParsedDeepLink = ParsedImport | ParsedPlay | ParsedReject;

/**
 * **v0.7.1 废除（2026-12-05，无历史数据故不做兼容）**：`add` / `import` 不再接受。
 * 生产未上线、没有已发出的死链顾虑 ⇒ 不留兼容层，遇到直接 `malformed`。
 * query 形式导入改由单字母 host `a` 承担（与 `i` 同属保留路由空间）。
 */
const REJECTED_HOSTS = ["add", "import"];

/**
 * `ppp://` 深链解析。**顺序固定，任一失败即拒绝**：
 *
 * 导入形态（§三 七条，其中第 4 条 scheme 作为分支选择器先判）：
 *   ① 整串 ≤4096 且 `src` 1–5 → ② 每个 `src` 只 `decodeURIComponent` 一次且不抛
 *   → ③ 必须 https（拒 http/file/data、userinfo、字面 IP、回环/内网）→ ⑥⑦ 抓取期再判（2 MiB / UTF-8）。
 *
 * 播放形态（ppp v1.0 §三）：
 *   ① `new URL()` 可解析 → ② `ppp:` → ③ 首段为条目字母且其后恰两段
 *   → ④ 百分号解码不抛 → ⑤ `parseEntryUri()`（core 复核字母/语法/参数）→ ⑥ peer 存在 → ⑦ 长度上限。
 */
export function parseDeepLink(
  input: string,
  hasPeer: HasPeer = defaultHasPeer,
): ParsedDeepLink {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, reason: "malformed" };
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  // ②/§三.4：非 ppp 协议应用内不处理（D-6/D-7：返回 scheme，不弹提示）
  if (url.protocol !== "ppp:") {
    return { ok: false, reason: "scheme" };
  }
  const host = url.hostname.toLowerCase();
  // `ppp://` 承担两种职责（Kevin 2026-12-04 口径；Zang 2026-12-05 两次裁决收紧导入侧）：
  //   ① **导入源**：`ppp://i/<host>/<path>`（路径形式，无哈希）或
  //      `ppp://a?src=…[&sha256=…][&label=…]`（query 形式，可带内容哈希，1–5 条）；
  //   ② **分享条目**：`ppp://<peerId>/<itemId>[#<episodeId>]` —— **含带点号的 host**
  //      （现役 peerId 多数带点号，例如 `bilibili.vod`）。
  // 裁决一（PPP 规范 v0.5 起已否决）：**删除「host 含 `.` 即视为导入」的 scheme-swap 分支**，
  // 否则 `ppp://bilibili.vod/BV1xx` 会被当成 `https://bilibili.vod/BV1xx` 去抓，
  // 条目分享与定点播放全部失效。
  // 裁决二（v0.7.1 废除，2026-12-05，无历史数据故不做兼容）：`add` / `import` 不再接受。
  if (REJECTED_HOSTS.includes(host)) return { ok: false, reason: "malformed" };
  // ---- ppp v1.0：`ppp://` 之后的第一段**恒为评级字母**（条目 12 / 导入 12，§3.1）----
  // 字母同时给出两件事：这串是「条目」还是「导入」，以及评级（NC-17 的 u/v/w/x 即成人）。
  // 裸地址 `ppp://<peerId>/<itemId>` 已废除 ⇒ 首段不是合法字母一律 malformed。
  const kind = letterKind(input);
  if (kind === "import") {
    const adult = isAdultUri(input);
    const path = url.pathname;
    const noPath = path === "" || path === "/";
    const parsed = noPath ? parseImport(input, url) : parseImportUri(input, url);
    return parsed.ok && adult ? { ...parsed, adult: true } : parsed;
  }
  if (kind === "item") return parsePlay(input, url, hasPeer, isAdultUri(input));
  return { ok: false, reason: "malformed" };
}

/** 目标唯一化：把 `ppp://i/<host>/<path>` 还原成等价的 https 地址 */
function targetOf(url: URL): string {
  const hostPart = url.pathname.replace(/^\/+/, ""); // 已去掉前导 /
  return `https://${hostPart}${url.search}`;
}

/**
 * `ppp://i/...` 的导入解析。
 * 校验口径与 `a` 形式完全一致：https、无 userinfo、非字面 IP、非回环/内网、长度上限。
 */
function parseImportUri(input: string, url: URL): ParsedDeepLink {
  if (input.length > MAX_IMPORT_URL) return { ok: false, reason: "malformed" };
  if (url.hash) {
    // fragment 不得携带（防把 `#` 后的东西当参数使）——编码进地址本身即可
    return { ok: false, reason: "malformed" };
  }
  const target = targetOf(url);
  const bare = target.replace(/^https:\/\//, "");
  if (bare.trim() === "" || bare.endsWith("/")) {
    return { ok: false, reason: "malformed" };
  }
  try {
    new URL(target);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  try {
    assertFetchableUrl(target, { allowIpLiterals: false });
  } catch {
    return { ok: false, reason: "insecure" };
  }
  return { ok: true, kind: "import", urls: [target] };
}

/** 导入形态校验（§三.1 → .2 → .3；.4 scheme 已在分支前判过 + §3.8 规则 4 `sha256`） */
function parseImport(input: string, url: URL): ParsedDeepLink {
  // ① 整串长度 + src 个数
  if (input.length > MAX_IMPORT_URL) return { ok: false, reason: "malformed" };
  // 导入 query 形态不带 fragment（fragment 属条目分集语义；规范给 INVALID_URI）
  if (url.hash) return { ok: false, reason: "malformed" };
  const raws = rawValues(url.search, "src");
  if (raws.length === 0) return { ok: false, reason: "malformed" };
  if (raws.length > MAX_SOURCES) return { ok: false, reason: "too-many" };

  const urls: string[] = [];
  for (const raw of raws) {
    // ② 只解一次，抛错 ⇒ malformed（`%ZZ` 这类非法百分号编码在这里挡掉）
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return { ok: false, reason: "malformed" };
    }
    // ③ 出口策略（与 @ppp0/core 同一口径）：https + 无 userinfo + 非字面 IP + 非回环/内网
    try {
      new URL(decoded); // 解析不了 ⇒ malformed（不是 insecure）
    } catch {
      return { ok: false, reason: "malformed" };
    }
    try {
      assertFetchableUrl(decoded, { allowIpLiterals: false });
    } catch {
      return { ok: false, reason: "insecure" };
    }
    urls.push(decoded);
  }
  // ④ §3.8 规则 4：`sha256` 可选，但**给了就必须是 64 位 hex** —— 格式不符 ⇒ 整条拒绝，
  //    且拒绝发生在解析阶段（下面 `handleDeepLink` 直接返回 ⇒ 零网络请求）。
  const sha256 = parseSha256Param(rawValues(url.search, "sha256"));
  if (sha256 === null) return { ok: false, reason: "sha256-invalid" };
  /**
   * ⑤ 导入地址镜像（`m=`，ppp 0.3.0）：**只从 `parsePppBatchUri()` 读**（`batchMirrors()`），
   *    不自己解析 query。0.2.x 下 `m=` 落 `ignoredParams` ⇒ 这里恒为 `[]`（行为等同现状）。
   *
   *    **破契约**：声明了镜像却没有 `sha256` ⇒ 没有任何东西能约束镜像内容 ⇒ 整条拒绝
   *    （零网络、留日志）。升 0.3.0 后同一段代码自动生效。
   */
  const mirrors = batchMirrors(input);
  if (mirrors.length > 0 && sha256 === undefined) {
    return { ok: false, reason: "sha256-invalid" };
  }
  const out: ParsedImport = { ok: true, kind: "import", urls };
  if (sha256 !== undefined) out.sha256 = sha256;
  if (mirrors.length > 0) out.mirrors = mirrors;
  return out;
}

/**
 * §3.8 `sha-param = "sha256" "=" 64HEX`：大小写不敏感（归一为小写），**只解码一次**。
 *  - 没带该参数 ⇒ `undefined`（不校验）；
 *  - 格式不符（长度 ≠ 64 / 非 hex / 解码失败 / 多个互相矛盾的值）⇒ `null` ⇒ 整条拒绝；
 *  - 合法 ⇒ 小写 64 hex。
 * 只作用于 `a` 形式（v0.7.1 起；`add` / `import` 已废除，不再解析）；
 * `ppp://i/…?sha256=` 属**源地址 query**，不进这里。
 */
function parseSha256Param(raws: string[]): string | undefined | null {
  if (raws.length === 0) return undefined;
  let first: string | null = null;
  for (const raw of raws) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (!/^[0-9a-fA-F]{64}$/.test(decoded)) return null;
    const lower = decoded.toLowerCase();
    if (first === null) first = lower;
    else if (first !== lower) return null; // 同名参数给了两个不同哈希 ⇒ 不可判定，拒绝
  }
  return first;
}

/**
 * 从原始 query 里取某个参数的**未解码**值（按 `&` 切、按第一个 `=` 切）。
 * 刻意不用 `URLSearchParams`：它会先解一次码，`decodeURIComponent` 就变成第二次解码
 * （违反 §三.2「只解一次」）；未知参数（`label` / `v` …）原样忽略。
 */
function rawValues(search: string, key: string): string[] {
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (!query) return [];
  const out: string[] = [];
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const name = eq < 0 ? pair : pair.slice(0, eq);
    if (name !== key) continue;
    out.push(eq < 0 ? "" : pair.slice(eq + 1));
  }
  return out;
}

/**
 * 播放形态校验（v1.0 §三：首段是评级字母，peerId 下移到 path 第一段）。
 * `ppp://<条目字母>/<peerId>/<itemId>[#<episodeId>][?params]`
 */
function parsePlay(
  input: string,
  url: URL,
  hasPeer: HasPeer,
  adult: boolean,
): ParsedDeepLink {
  // ③ 结构：字母之后必须恰是两段（`ppp://b/peer` 与 `ppp://b/peer/item/x` 都算多余 / 缺段）
  const path = url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname;
  const segs = path.split("/");
  if (segs.length !== 2 || !segs[0] || !segs[1]) {
    return { ok: false, reason: "malformed" };
  }
  // ④ 百分号解码必须成功（整串，含 hash 里的 `%ZZ`）
  try {
    decodeURIComponent(input);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  // ⑤ 交给地址层复核（core 判字母 / 语法 / 参数）
  const parsed = parseEntryUri(input);
  if (!parsed) return { ok: false, reason: "malformed" };
  // ⑥ peer 必须存在（调用方注入，便于单测）
  if (!hasPeer(parsed.peerId)) return { ok: false, reason: "unknown-peer" };
  // ⑦ 长度上限
  if (
    input.length > MAX_PLAY_URL ||
    parsed.peerId.length > MAX_SEGMENT ||
    parsed.itemId.length > MAX_SEGMENT
  ) {
    return { ok: false, reason: "malformed" };
  }
  const urn = entryUri(parsed.peerId, parsed.itemId, {
    episodeId: parsed.episodeId,
    letter: parsed.letter,
  });
  const out: ParsedPlay = {
    ok: true,
    kind: "play",
    urn,
    peerId: parsed.peerId,
    itemId: parsed.itemId,
  };
  if (parsed.episodeId !== undefined) out.episodeId = parsed.episodeId;
  if (adult) out.adult = true;
  return out;
}

/* ---------------- ② 抓取 + 类型识别 ---------------- */

export type ImportPayload =
  | { kind: "L0"; doc: StaticDocLike & { url: string } }
  | { kind: "L1"; plugin: ManifestPlugin };

export type ImportRow = {
  /** 原始 src（失败时进汇总） */
  url: string;
  ok: boolean;
  reason?: DeepLinkFail;
  tier?: "L0" | "L1";
  /** 预览行（`ok` 才有） */
  entry?: SourceEntry;
  /** 预览用条目数：L0 = items.length；L1 = 清单内插件数 */
  itemCount?: number;
  payload?: ImportPayload;
  /**
   * 哈希不一致的两组值（小写 64 hex）。有它 ⇒ 该条**默认阻断**（`ok:false`），
   * 但预览里给出显式覆盖入口；用户点了「仍要导入」才由 `installPlan` 认
   * （`override:true`）并把这两组值写进源元数据。
   */
  hashMismatch?: { declared: string; actual: string };
  /** 用户在预览中**显式**覆盖了哈希不一致（仅 `hashMismatch` 同在时才生效） */
  override?: boolean;
  /**
   * ppp v0.8：整条链接带 `x/` ⇒ 成人内容。预览首行出警示；装进源注册表时
   * 写 `mature: true`（源列表「成人」徽标 + 开关关闭时不可播）。
   */
  adult?: true;
};

/** 能不能进预览：正常行 + 「哈希不符但可显式覆盖」的行（后者默认不勾选） */
export function isPreviewable(row: ImportRow): boolean {
  if (row.ok) return true;
  return (
    row.reason === "hash-mismatch" &&
    !!row.hashMismatch &&
    !!row.entry &&
    !!row.payload
  );
}

export type ImportPlan = {
  /** 深链原文（预览副标题） */
  origin: string;
  rows: ImportRow[];
};

type LinkError = Error & { code?: DeepLinkFail };

function linkError(code: DeepLinkFail, detail: string): LinkError {
  const err = new Error(detail) as LinkError;
  err.code = code;
  return err;
}

function codeOf(err: unknown, fallback: DeepLinkFail): DeepLinkFail {
  const code = (err as LinkError | null)?.code;
  return code && code in FAIL_TEXT ? code : fallback;
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

/** host 展示（汇总文案 / 预览警示用）；解析不了就回退原文 */
export function hostOf(raw: string): string {
  // v1.0：`ppp://<字母>/<peerId>/<itemId>` 的 authority 是评级字母，来源应展示 peerId
  if (typeof raw === "string" && raw.startsWith("ppp://")) {
    const entry = parseEntryUri(raw);
    if (entry) return entry.peerId;
  }
  try {
    return new URL(raw).host || raw;
  } catch {
    return raw;
  }
}

/** 抓取期的 `sha256` 门（§3.8 规则 4）：声明值（小写 64 hex）+ 日志出口 */
type HashGate = { sha256: string; log: (line: string) => void };

/** 导出给预览面板：两组哈希各取前 12 位（「内容与发布时不一致」那一行用） */
export function hashHead12(m: {
  declared: string;
  actual: string;
}): { declared: string; actual: string } {
  return { declared: head12(m.declared), actual: head12(m.actual) };
}

/* ---------------- 可变引用提示（分支名引用 ≠ 篡改证据） ---------------- */

/** 可变引用提示原文：预览与日志共用，一字不改 */
export const MUTABLE_REF_TEXT = "发布引用可变，哈希可能已过期（不构成篡改证据）";

/** 预览里「哈希不一致」行的固定标题（默认阻断，只有显式覆盖才装） */
export const HASH_MISMATCH_TITLE = "内容与发布时不一致";

/** 形似「分支名」的路径段：jsDelivr 的 `repo@main` / `pkg@master` / `pkg@latest` */
const MUTABLE_AT_SEG = /(^|@)(main|master|latest)$/i;
/** 裸分支段（`/main/`、`/master/`）只在 raw / git 托管域名上算可变引用，避免误伤普通 API 路径 */
const RAWISH_HOST =
  /(^|\.)(raw\.)?githubusercontent\.com$|(^|\.)github\.com$|(^|\.)gitlab\.com$|(^|\.)bitbucket\.org$|(^|\.)gitee\.com$|^raw\./i;

/**
 * `src` 是否指向**可变分支引用**：jsDelivr `@main` / `@master` / `@latest`、
 * raw 的 `/main/` / `/master/`。命中 ⇒ 返回提示原文；否则 `null`。
 */
export function mutableRefNotice(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const segs = u.pathname.split("/").filter(Boolean);
  if (segs.some((s) => MUTABLE_AT_SEG.test(s))) return MUTABLE_REF_TEXT;
  if (
    RAWISH_HOST.test(u.hostname) &&
    segs.some((s) => /^(main|master)$/i.test(s))
  ) {
    return MUTABLE_REF_TEXT;
  }
  return null;
}

/* ---------------- 抓取前置校验（「响应可用性」三门） ---------------- */

/** 哈希不一致（默认阻断、预览可显式覆盖）：两组值都是小写 64 hex */
export type HashMismatch = { declared: string; actual: string };

/** 抓取结果：正文 +（可选）哈希不一致的两组值 */
type DownloadResult = { text: string; mismatch?: HashMismatch };

function decodeUtf8(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw linkError("bad-payload", "不是合法 UTF-8");
  }
}

/** 原始字节 → 小写十六进制摘要 */
function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** SHA-256（Web Crypto）→ 小写 hex；拿不到 Web Crypto 时抛错，由调度器按失败关闭处理 */
async function digestBytes(bytes: ArrayBuffer): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

/**
 * 网络层适配：把 `Response` 归一成调度器吃的 `CandidateResponse`。
 * **判定一条都不在这里做**（2xx / content-type / 1 MiB 门 / 哈希比对全在
 * `data/importCandidates.ts` 里，单候选与多候选共用同一套），这里只负责搬运：
 *  - 网络错误 ⇒ `upstream-error`（`网络错误：…`）；
 *  - 读体失败 ⇒ `upstream-error`（`读取响应体失败：…`）；
 *  - `content-length` 已声明 > 1 MiB ⇒ **不读体**（只回报声明长度，省一次下载）。
 * 这些码与文案与旧单路径逐字一致。
 */
async function fetchCandidate(url: string): Promise<CandidateResponse> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (err) {
    throw linkError("upstream-error", `网络错误：${messageOf(err)}`);
  }
  const clRaw = res.headers.get("content-length");
  const contentLength = clRaw === null ? null : Number(clRaw);
  const oversize =
    contentLength !== null &&
    Number.isFinite(contentLength) &&
    contentLength > MAX_HASH_BODY_BYTES;
  let body: ArrayBuffer | null = null;
  if (!oversize) {
    try {
      body = await res.arrayBuffer();
    } catch (err) {
      throw linkError("upstream-error", `读取响应体失败：${messageOf(err)}`);
    }
  }
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    contentLength,
    finalUrl: res.url || null,
    body,
  };
}

/**
 * 下载一个文件（**无声明哈希的既有安装管线**）。
 *
 * 管线一字未改：HTTP 状态 → 2 MiB → 重定向后出口复检 → UTF-8。
 * 带声明哈希的下载已迁到 `data/importCandidates.ts` 的多候选调度
 * （单候选时判定顺序、错误码与日志文案与这条旧单路径完全一致）。
 *
 * 失败抛带 `code` 的错（调用方映射成拒绝码）。
 */
async function downloadFile(url: string): Promise<DownloadResult> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (err) {
    throw linkError("fetch-failed", messageOf(err));
  }
  const status = res.status;
  const clRaw = res.headers.get("content-length");
  const declaredLen = clRaw === null ? Number.NaN : Number(clRaw);

  if (!res.ok) throw linkError("fetch-failed", `HTTP ${status}`);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_FILE_BYTES) {
    throw linkError(
      "too-large",
      `${(declaredLen / MAX_FILE_BYTES).toFixed(1)} MiB`,
    );
  }
  // 重定向后的最终地址按同一口径复检（https-only / 无 userinfo / 非 IP·内网）
  if (res.url) {
    try {
      assertFetchableUrl(res.url, { allowIpLiterals: false });
    } catch {
      throw linkError("insecure", `被重定向到 ${res.url}`);
    }
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_FILE_BYTES) {
    throw linkError(
      "too-large",
      `${(buf.byteLength / MAX_FILE_BYTES).toFixed(1)} MiB`,
    );
  }
  return { text: decodeUtf8(buf) };
}

/* ---------------- 多候选调度（导入地址镜像 `m=`） ---------------- */

/**
 * 调度上下文：URI 镜像 + 健康度归属。
 * `identity` = 整条导入地址的 `addressIdentity`（健康度 key 的前半段，`host` 是后半段）。
 */
type SchedCtx = {
  uriMirrors: string[];
  identity: string;
  health: Record<string, { backoffUntil?: number } | undefined>;
};

/**
 * 抓取一个 src 的最终正文。
 *
 * - **没有声明哈希** ⇒ 走旧管线（`downloadFile`），镜像一律不参与 —— 没有哈希就没法校验镜像，
 *   「有 mirrors 但没 sha256」是破契约输入，直接拒导（不静默放行）。
 * - **有声明哈希** ⇒ `pickVerified` 跑候选链：
 *   `[src, ...URI mirrors]` → 文档内 mirrors（清单自带，拿到可解析 JSON 时追加到队尾），
 *   每个候选独立跑 `2xx → JSON 类 ct → 长度 → sha256` 全链，采用第一个全过的。
 *   主 src 哈希不符 ⇒ `hash-mismatch`（现有语义，可预览覆盖）；镜像不符 ⇒ 记「镜像失效」继续。
 */
async function fetchVerified(
  url: string,
  gate: HashGate | undefined,
  sched: SchedCtx | undefined,
  log: (line: string) => void,
): Promise<DownloadResult> {
  if (!gate) {
    if (sched && sched.uriMirrors.length > 0) {
      // 破契约：声明了镜像却没有内容哈希 ⇒ 无法校验任何候选 ⇒ 拒导（并留一行日志）
      log(`声明了 mirrors 但未携带 sha256（破契约）→ 拒导（sha256-invalid）`);
      throw linkError(
        "sha256-invalid",
        "声明了 mirrors 但未携带 sha256（破契约，拒绝导入）",
      );
    }
    return { text: (await downloadFile(url)).text };
  }
  const candidates = orderByHealth(
    buildCandidates({ src: url, uriMirrors: sched?.uriMirrors ?? [] }),
    sched?.health,
    Date.now(),
  );
  const result = await pickVerified(candidates, {
    sha256: gate.sha256,
    fetch: fetchCandidate,
    digest: digestBytes,
    log,
    onAttempt: sched
      ? (candidate, ok, at) => recordHealth(sched.identity, candidate.host, ok, at)
      : undefined,
  });
  // 单候选（无镜像）时这两行都不会出现 ⇒ 日志与旧单路径逐字一致
  if (result.used.source !== "primary") {
    log(
      `镜像命中：${result.used.url}（${result.used.source}，试过 ${result.tried.length} 个候选）`,
    );
  }
  for (const f of result.mirrorFailures) {
    log(`镜像失效：${f.host}（${f.reason}）`);
  }
  return result.ok ? { text: result.text } : { text: result.text, mismatch: result.mismatch };
}

/**
 * 备用域名合并：URI 声明的 `m=`（`opts.mirrors`，整条链接共用）在前，
 * 文档自带的 `mirrors` 在后；去重、去尾斜杠、只留 http(s)。
 *
 * 落进源记录的顺序就是**重试顺序**：地址声明优先于文档声明（发布方自己排的优先级）。
 */
function mergeMirrors(uriMirrors: string[] = [], docMirrors: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...uriMirrors, ...docMirrors]) {
    const base = (raw || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) continue;
    const key = base.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(base);
  }
  return out;
}

/** L0 静态档 → 预览行 */
function l0Entry(
  doc: StaticDocLike & { url: string },
  origin: string,
  adult?: boolean,
  docMature?: boolean,
  mirrors: string[] = [],
): SourceEntry {
  return {
    peerId: doc.peer.id,
    name: doc.peer.name,
    version: doc.ppp ?? "0.0.0",
    origin,
    tier: "L0",
    risk: doc.peer.riskLevel === "safe" ? "safe" : "gray",
    description: `L0 静态源 · ${doc.items.length} 条`,
    capabilities: ["browse", "search", "detail", "playback"],
    verify: "ok",
    enabled: true,
    importedAt: Date.now(),
    // v1.0.5 只收紧不放宽：地址字母说成人 **或** 源文档说成人 ⇒ 成人。
    // `parseStaticDoc` 只把 `peer.mature` 折成 `riskLevel: 'gray'`（字段本身不保留），
    // 所以三个来源全看：原始 JSON 的 `peer.mature`、解析后的 `riskLevel`、显式字母。
    ...(adult || docMature === true || doc.peer.riskLevel === "gray"
      ? { mature: true }
      : {}),
    ...(mirrors.length > 0 ? { mirrors } : {}),
  };
}

/** manifest 里的一个插件 → 预览行（L1） */
function l1Entry(
  plugin: ManifestPlugin,
  origin: string,
  manifest: ParsedManifest,
  adult?: boolean,
  mirrors: string[] = [],
): SourceEntry {
  /**
   * v1.0.5 三档评级（源文档判定，客户端只收紧不放宽）：
   *  - `hpp`（第三方模块，远程代码安装）**恒 NC-17** —— 即使 `meta.mature === false` 也不放宽，
   *    导入即成人 ⇒ `gray` 风险 + `mature`，默认不可见；
   *  - `ppp`（PPP 原生插件，加载路径与 hpp 相同）看插件 `meta.mature`：插件加载后
   *    `hpp-bridge` 会把 `mature: true` 折成 `riskLevel='gray'`，这里跟随 manifest 的 `riskLevel`；
   *  - 其余（含未知形态）按最严 —— 走到这里只剩 `ppp-static`，已在上游按 L0 处理。
   */
  const hpp = plugin.protocol === "hpp";
  const gray = hpp || plugin.riskLevel === "gray";
  const kind = hpp ? "HPP 脚本源" : "PPP 插件源";
  return {
    peerId: plugin.id,
    name: plugin.name,
    version: plugin.version,
    origin,
    tier: "L1",
    risk: gray ? "gray" : "safe",
    description: plugin.description ?? `${kind} · ${manifest.name}`,
    capabilities: ["script", "playback"],
    verify: "pending",
    enabled: true,
    importedAt: Date.now(),
    ...(adult || gray ? { mature: true } : {}),
    ...(mirrors.length > 0 ? { mirrors } : {}),
  };
}

/** inspectOne 的输入（抓取策略全在这里注入，便于逐条独立地走镜像调度） */
type InspectOpts = {
  gate?: HashGate;
  adult?: boolean;
  /** 备用域名：URI 的 `m=`（已去重、规范化）；落进源记录 `mirrors` 供运行时重试用 */
  mirrors?: string[];
  /** 镜像调度上下文（URI 镜像 + 健康度归属）；缺省 = 只有主 src 一个候选 */
  sched?: SchedCtx;
  log: (line: string) => void;
};

/** 一条 src → 0..N 行（manifest 可含多个插件）；任何失败都只影响这一条 */
async function inspectOne(url: string, opts: InspectOpts): Promise<ImportRow[]> {
  const { gate, adult } = opts;
  /**
   * 成人标记落在每一行上（预览警示 + 装进注册表的 `mature: true`）。
   *
   * v1.0.5 只收紧不放宽：除了地址字母（`w`/`x`），**源文档自己说的**也算 ——
   * L0 `peer.mature === true`、HPP 恒 NC-17（`riskLevel='gray'`）、ppp 插件 `meta.mature`
   * 折成的 `gray` 都在 `entry` 上体现。这类行必须和字母成人一样过同意 + 放行。
   */
  const tagAdult = (rows: ImportRow[]): ImportRow[] =>
    rows.map((r) => {
      const flagged =
        adult === true || r.entry?.mature === true || r.entry?.risk === "gray";
      return flagged ? { ...r, adult: true as const } : r;
    });
  try {
    const { text, mismatch } = await fetchVerified(url, gate, opts.sched, opts.log);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw linkError("bad-payload", `JSON 解析失败：${messageOf(err)}`);
    }
    /**
     * 破契约输入：文档自带 `mirrors` 却没带 `sha256` ⇒ **拒导并记日志**（不静默放行）。
     * 没有声明哈希就没有任何东西能约束镜像内容，宁可整条不收。
     */
    if (!gate && docMirrorsOf(json).length > 0) {
      opts.log(
        `${hostOf(url)} 的文档声明了 mirrors 但深链未携带 sha256（破契约）→ 拒导（sha256-invalid）`,
      );
      throw linkError(
        "sha256-invalid",
        "文档声明了 mirrors 但未携带 sha256（破契约，拒绝导入）",
      );
    }
    /**
     * 哈希不一致的行**照样解析并产出预览行** —— 预览里才有「仍要导入」的显式覆盖入口；
     * 但 `ok:false` + `reason:"hash-mismatch"` ⇒ **默认阻断**，用户不点覆盖就装不上、不落盘。
     */
    const stamp = (row: ImportRow): ImportRow =>
      mismatch && row.ok
        ? { ...row, ok: false, reason: "hash-mismatch", hashMismatch: mismatch }
        : row;
    // 类型识别（§二②，用 @ppp0/runtime 现成能力）：静态档 ⇒ L0；manifest ⇒ L1
    if (isStaticDoc(json)) {
      let doc: StaticDocLike & { url: string };
      try {
        doc = parseStaticDoc(json, url);
      } catch (err) {
        throw linkError("bad-payload", messageOf(err));
      }
      const rawMature =
        (json as { peer?: { mature?: unknown } }).peer?.mature === true;
      return tagAdult([
        stamp({
          url,
          ok: true,
          tier: "L0",
          entry: l0Entry(
            doc,
            url,
            adult,
            rawMature,
            mergeMirrors(opts.mirrors, docMirrorsOf(json)),
          ),
          itemCount: doc.items.length,
          payload: { kind: "L0", doc },
        }),
      ]);
    }
    let manifest: ParsedManifest;
    try {
      manifest = parseManifest(json, url);
    } catch (err) {
      throw linkError("bad-payload", messageOf(err));
    }
    const rows: ImportRow[] = [];
    for (const plugin of manifest.plugins) {
      // v1.0.5：`ppp` 是 PPP 原生插件模式，架构沿用 HPP（manifest + JS 模块 + 同一套 hg.*），
      // 加载路径与 `hpp` 完全相同 ⇒ 一视同仁地收；只有解析期无法加载的形态才判 bad-payload。
      if (plugin.protocol !== "hpp" && plugin.protocol !== "ppp") {
        rows.push({ url, ok: false, reason: "bad-payload" });
        continue;
      }
      rows.push(
        stamp({
          url,
          ok: true,
          tier: "L1",
          entry: l1Entry(plugin, url, manifest, adult, mergeMirrors(opts.mirrors, docMirrorsOf(json))),
          itemCount: manifest.plugins.length,
          payload: { kind: "L1", plugin },
        }),
      );
    }
    if (rows.length === 0) throw linkError("bad-payload", "清单里没有可用的插件条目");
    return tagAdult(rows);
  } catch (err) {
    return tagAdult([
      { url, ok: false, reason: codeOf(err, "bad-payload") },
    ]);
  }
}

export type FetchPlanOpts = {
  /**
   * §3.8 `a` 形式声明的内容哈希（小写 64 hex）。**多 src 时逐条套用同一个声明值**：
   * 规范只允许一个 `sha256`，因此每条抓到的文档都必须与它一致，否则该条 `hash-mismatch`；
   * 一条不符只废一条，不中断其余条（D-8 同口径）。
   */
  sha256?: string;
  /**
   * 导入地址声明的镜像（`m=`，ppp 0.3.0）：按声明顺序，**整条导入地址共用**，
   * 逐条 src 各建一棵候选树（`[src, ...mirrors]` → 文档内 mirrors）。
   * 判重 / 去重 / host 抽取由 `buildCandidates()` 做；没有镜像时行为与旧单路径一致。
   */
  mirrors?: string[];
  /** 日志出口（缺省 `defaultLog`）：哈希校验行写这里 */
  log?: (line: string) => void;
  /** ppp v0.8：整条链接带 `x/` ⇒ 每一行都打成人标记（预览警示 + 源元数据 `mature`） */
  adult?: boolean;
};

/** ② 逐个抓取并识别类型：逐条独立，单条失败不中断其余（D-8） */
export async function fetchAndPlan(
  urls: string[],
  origin: string,
  opts: FetchPlanOpts = {},
): Promise<ImportPlan> {
  const log = opts.log ?? defaultLog;
  const gate: HashGate | undefined = opts.sha256
    ? { sha256: opts.sha256, log }
    : undefined;
  /**
   * 健康度按 `(addressIdentity, host)` 记账：identity 取整条深链的地址身份
   * （评级字母不参与），host 由候选自己给。没有 localStorage / 无痕态时全部降级为空表。
   */
  const identity = addressKey(origin);
  const sched: SchedCtx = {
    uriMirrors: opts.mirrors ?? [],
    identity,
    health: healthFor(identity),
  };
  const rows: ImportRow[] = [];
  for (const url of urls) {
    // 任务 3：可变分支引用在**日志**里也标注（预览那侧由 previewNote 出同一句）
    const notice = mutableRefNotice(url);
    if (notice) log(`${url} → ${notice}`);
    rows.push(
      ...(await inspectOne(url, { gate, adult: opts.adult, sched, mirrors: opts.mirrors, log })),
    );
  }
  return { origin, rows };
}

/** 成人标记在预览里的固定前缀（源域名由既有 note 文案给，不另起一套） */
export const ADULT_PREVIEW_TAG = "成人内容";

/**
 * 预览行的补充说明：条目数 + 「来源域名 → 下载并安装」警示（§二③ 必须显示）
 * + 可变引用提示（命中 `@main` / `/main/` … 时追加，与日志同一句原文）。
 * 哈希不一致的行（`ok:false` 但有 payload）也要出说明 —— 它们现在会出现在预览里。
 * 成人行（`ppp://x/` 导入）在最前面加 `成人内容 · `（首行警示，域名沿用既有展示）。
 */
/**
 * 预览三要素（契约 v1.0.6 §6 宿主安全义务）：**源名称 + 协议 + 风险等级**，
 * 以及"将从这个域名下载并安装"——用户在按下导入前必须能看清这四项。
 * 协议按载体三档：L0 静态 JSON / PPP 插件（远程代码）/ HPP 模块（远程代码，恒 NC-17）。
 */
function protocolLabel(row: ImportRow): string {
  if (!row.payload) return "";
  if (row.payload.kind === "L0") return "L0 静态 JSON";
  return row.payload.plugin.protocol === "ppp" ? "PPP 插件（远程代码）" : "HPP 模块（远程代码）";
}

export function previewNote(row: ImportRow): string {
  if (!row.payload || !row.entry) return "";
  const n = row.itemCount ?? 0;
  const proto = protocolLabel(row);
  const base =
    row.payload.kind === "L0"
      ? `${proto} · ${n} 条内容 · 将从此域名下载并安装源数据（${hostOf(row.url)}）`
      : `${proto} · ${n} 个插件 · 将从此域名下载并安装脚本（${hostOf(row.payload.plugin.url)}）`;
  const notice = mutableRefNotice(row.url);
  const text = notice ? `${base} · ${notice}` : base;
  return row.adult ? `${ADULT_PREVIEW_TAG} · ${text}` : text;
}

/* ---------------- ④ 注册 + ⑤ 汇总 ---------------- */

/**
 * 已知 peerId：源注册表（非墓碑）∪ 内置/已注册 peer ∪ 落盘的 L1 源。
 *
 * **墓碑优先**（Kevin 2026-12-09：删掉的「不存在媒体源」再导入被拒：「已经有此媒体源」）：
 * `flow.hppSources` 只是 L1 脚本的**载荷缓存**，删源不会（也不该）自行消失；它一旦参与
 * 「是否已存在」的判定，删过的源就永远装不回来。所以这里先收集墓碑集合，
 * 缓存里的同名项一律不算已知 —— 注册表才是「存在与否」的唯一真相。
 */
export function knownPeerIds(): Set<string> {
  const ids = new Set<string>();
  for (const p of BROWSE_PEERS) ids.add(p.peerId);
  const rows = loadSources();
  const tombstoned = new Set<string>();
  for (const s of rows) {
    if (s.deleted) tombstoned.add(s.peerId);
    else ids.add(s.peerId);
  }
  try {
    const raw = localStorage.getItem("flow.hppSources");
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const key of Object.keys(parsed as Record<string, unknown>)) {
          if (!tombstoned.has(key)) ids.add(key);
        }
      }
    }
  } catch {
    /* 存储不可用：按「未知」处理（不会误判重复） */
  }
  return ids;
}

/**
 * L0：先真注册静态 peer，成功才落 `flow.sources`（持久化在最后一步 ⇒ 失败不留半装）。
 * peer 内部抓取沿用 app 既有出口口径（与 runtime 档内置 L0 / L1 一致）；
 * 深链自己的 `src` 抓取已在 §三.3 按严格口径（https + 非 IP/内网）拒绝过。
 */
async function installL0(row: ImportRow): Promise<void> {
  const payload = row.payload as ImportPayload & { kind: "L0" };
  const runtime = await getRuntime();
  const peer = await createStaticPeer(payload.doc, {
    url: payload.doc.url,
    policy: { allowHttp: true, allowPrivateHosts: true },
    insecure: false,
    pageSize: Math.max(payload.doc.items.length, 20),
  });
  runtime.registerPeer(peer);
  try {
    upsertSource(row.entry as SourceEntry);
  } catch (err) {
    try {
      runtime.removePeer(peer.id);
    } catch {
      /* 回滚内存注册失败也不致命：没有落盘就没有半装 */
    }
    throw err;
  }
  runtime.enablePeer(peer.id);
  // 分类页的源分栏读的是「可浏览源集合」，启动恢复时才登记 —— 导入成功的这一刻也要登记，
  // 否则「源管理里有、分类分栏里没有」。仅 runtime 档生效（fixture 档集合是内置夹具，不动）。
  registerBrowsePeer(peer.id, peer.name);
  // 落盘：没有这一步，刷新后 L0 源就"消失"（L1 有 flow.hppSources，L0 之前没有对等物）
  saveL0Source(peer.id, payload.doc, payload.doc.url);
}

/** L1：下载插件 JS（≤2 MiB / UTF-8）→ `registerHppPeer`（内部落 `flow.hppSources`）→ 落源注册表 */
async function installL1(row: ImportRow): Promise<void> {
  const payload = row.payload as ImportPayload & { kind: "L1" };
  const plugin = payload.plugin;
  const source = (await downloadFile(plugin.url)).text;
  const info = await registerHppPeer(plugin.id, source, { url: plugin.url });
  upsertSource({
    ...(row.entry as SourceEntry),
    peerId: info.peerId,
    name: info.name,
    version: info.version,
    capabilities: info.capabilities,
    verify: "ok",
  });
  await setPeerEnabled(info.peerId, true);
}

export type InstallSummary = {
  ok: number;
  failed: number;
  duplicate: number;
  /** 逐条原因（汇总文案用） */
  reasons: string[];
  /** 本次装上 / 判定为重复的 peerId（首条用作源管理的落点高亮） */
  okIds: string[];
  dupIds: string[];
};

export type InstallOpts = {
  /** 日志出口（缺省 `defaultLog`）：导入行与 override 行都写这里（单测注入用） */
  log?: (line: string) => void;
};

/** 显式覆盖时随源元数据一起落盘（localStorage `flow.sources`）的四个字段 */
function withOverrideMeta(entry: SourceEntry, m: HashMismatch): SourceEntry {
  return {
    ...entry,
    hashOverride: true,
    hashDeclared: m.declared,
    hashActual: m.actual,
    hashOverrideAt: Date.now(),
  };
}

/**
 * ④ 逐个注册 + ⑤ 汇总：**逐条独立**（1 坏 + 1 好 ⇒ 成功 1 / 失败 1），
 * `peer.id` 已存在 ⇒ `duplicate` 不覆盖（D-9），任何一条失败都不留半装状态。
 *
 * **哈希不一致默认阻断**：`hash-mismatch` 行只有在调用方带上 `override:true`
 * （用户在预览里点了「仍要导入（不建议）」）时才会装，并把 `hashOverride` /
 * 两组哈希 / 时间写进源元数据；否则照旧计 `failed`，零落盘。
 */
export async function installPlan(
  plan: ImportPlan,
  opts: InstallOpts = {},
): Promise<InstallSummary> {
  const log = opts.log ?? defaultLog;
  const known = knownPeerIds();
  const summary: InstallSummary = {
    ok: 0,
    failed: 0,
    duplicate: 0,
    reasons: [],
    okIds: [],
    dupIds: [],
  };
  for (const row of plan.rows) {
    const override =
      row.override === true &&
      !!row.hashMismatch &&
      !!row.entry &&
      !!row.payload;
    if (!row.ok && !override) {
      summary.failed += 1;
      summary.reasons.push(`${hostOf(row.url)}：${FAIL_TEXT[row.reason ?? "malformed"]}`);
      continue;
    }
    const base = row.entry as SourceEntry;
    // 成人标记随源元数据落盘（`ppp://x/` 导入的唯一持久痕迹）：列表徽标 + 开关关闭时不可播
    const tagged = row.adult ? { ...base, mature: true as const } : base;
    const entry = override
      ? withOverrideMeta(tagged, row.hashMismatch as HashMismatch)
      : tagged;
    // 二次门禁：预览到确认之间用户可能刚把同意标记清掉 —— 装这一步也不放行
    if (row.adult && !isAdultEnabled()) {
      summary.failed += 1;
      summary.reasons.push(`${entry.name}：${FAIL_TEXT["adult-disabled"]}`);
      continue;
    }
    if (known.has(entry.peerId)) {
      summary.duplicate += 1;
      summary.dupIds.push(entry.peerId);
      // 重复 ≠ 无反应：明确告诉用户「已经装过了」以及「为什么可能看不见」
      const adultNote = entry.mature === true ? "（成人内容，仅在隐藏模式下可见）" : "";
      summary.reasons.push(`${entry.name}：${DUPLICATE_TEXT}${adultNote}`);
      continue;
    }
    const target: ImportRow = override ? { ...row, entry } : row;
    try {
      if (target.payload?.kind === "L0") await installL0(target);
      else await installL1(target);
      known.add(entry.peerId);
      summary.ok += 1;
      summary.okIds.push(entry.peerId);
      if (override) {
        const m = row.hashMismatch as HashMismatch;
        log(
          `哈希不一致但用户显式覆盖：声明 ${head12(m.declared)}… vs 实测 ${head12(m.actual)}…，已导入（override）`,
        );
      } else {
        log(`已导入 ${entry.name}（${entry.peerId}）`);
      }
    } catch (err) {
      summary.failed += 1;
      summary.reasons.push(`${entry.name}：${messageOf(err)}`);
    }
  }
  log(
    `导入汇总：ok=${summary.ok} failed=${summary.failed} dup=${summary.duplicate}` +
      (summary.reasons.length > 0 ? ` · ${summary.reasons.join("；")}` : ""),
  );
  // 所有导入路径的唯一收口：装成功后必须切到 runtime 档，否则"装上了但全站看不见"
  if (summary.ok > 0) ensureRuntimeVisible();
  return summary;
}

/** 汇总文案（成功 / 失败 / 重复分开显示，§二⑤） */
/**
 * 导入成功后必须让源"看得见"：默认档位是 fixture（内置演示），
 * 导入的源只在 runtime 档注册——不切档就等于"导入完找不到"。
 * 只在当前是 fixture 时切，避免覆盖用户自己选的档位。
 */
export function ensureRuntimeVisible(): boolean {
  if (getDataSource() === "runtime") return false;
  setDataSource("runtime");
  return true;
}

export function summaryText(summary: InstallSummary): string {
  const parts = [`成功 ${summary.ok}`, `失败 ${summary.failed}`];
  if (summary.duplicate > 0) parts.push(`重复 ${summary.duplicate}`);
  // 全部重复（ok=0）时改口径：不是「导入完成」，而是「已经装过」
  const head =
    summary.ok === 0 && summary.failed === 0 && summary.duplicate > 0
      ? `已经导入过：${parts.join(" · ")}`
      : `导入完成：${parts.join(" · ")}`;
  return summary.reasons.length > 0
    ? `${head}（${summary.reasons.join("；")}）`
    : head;
}

/* ---------------- 统一入口 ---------------- */

export type DeepLinkDeps = {
  /** peer 存在性（缺省 = `defaultHasPeer`），单测注入 */
  hasPeer?: HasPeer;
  /** 可见反馈（toast）；缺省不弹 */
  notify?: (message: string) => void;
  /** 日志（`[deeplink] …` → 控制台 + 宿主日志文件）；缺省走 `defaultLog` */
  log?: (line: string) => void;
  /** 播放形态落地：切到既有路由 `/?urn=…` */
  navigate?: (to: string) => void;
  /** 导入形态落地：弹预览（缺省 = 无 UI 宿主 → **不抓取**，绝不静默安装） */
  openPreview?: (plan: ImportPlan) => void | Promise<void>;
  /** 成人内容开关（缺省读 `flow.settings.adultEnabled`）：关闭时 `x/` 链接先征询同意 */
  adultEnabled?: () => boolean;
  /**
   * 用时同意对话框（触发点 ①）：返回 `true` = 用户确认（此时标记已落盘，可继续抓取 / 播放），
   * `false` = 取消 ⇒ 零抓取、零预览、零导航。缺省（无 UI 宿主 / 单测）= 直接拒绝。
   */
  requestAdultConsent?: (prompt: AdultConsentPrompt) => Promise<boolean>;
};

export type HandleResult =
  | ParsedPlay
  | { ok: true; kind: "import"; urls: string[]; plan: ImportPlan | null }
  | ParsedReject;

/** `[deeplink] …` → 控制台一行 + 宿主日志文件（`open` 启动的 .app 没有终端 stdout） */
export function defaultLog(line: string): void {
  try {
    console.log(`[deeplink] ${line}`);
  } catch {
    /* 无 console */
  }
  try {
    void invoke("deeplink_log", { line }).catch(() => {
      /* 浏览器预览 / 无宿主：控制台那行就是全部证据 */
    });
  } catch {
    /* 同上 */
  }
}

/**
 * 统一入口（§四.4）：`getCurrent()`（冷启动，只取一次）与 `onOpenUrl`（热唤起）
 * 都收敛到这里。校验失败分级反馈：
 *   `scheme`   → 只控制台一行，不弹提示、不请求；
 *   `malformed` / `unknown-peer` / `too-many` / `insecure` / `sha256-invalid` → 各弹一次 toast，**零网络请求**；
 *   合法播放   → 切到既有路由 `/?urn=…`（载入由既有页面 + `src/data` 门面完成）；
 *   合法导入   → ② 抓取识别 → ③ 预览（必须用户确认才 ④ 注册）。
 */
export async function handleDeepLink(
  input: string,
  deps: DeepLinkDeps = {},
): Promise<HandleResult> {
  const log = deps.log ?? defaultLog;
  const notify = deps.notify ?? (() => undefined);
  const parsed = parseDeepLink(input, deps.hasPeer ?? defaultHasPeer);

  if (!parsed.ok) {
    log(`${input} → ${parsed.reason}`);
    // scheme：应用内不处理，仅控制台一行（D-6/D-7）
    if (parsed.reason !== "scheme") notify(FAIL_TEXT[parsed.reason]);
    return parsed;
  }

  /**
   * ppp v0.8 成人门禁（触发点 ①）：`x/` 前缀 ⇒ 成人内容；**未经确认 ⇒ 零抓取、零预览、零导航**。
   * 判定只看前缀（`?mature=1` 这类查询参数不再有任何效力，内层按未知参数忽略）。
   * 未同意时不是直接失败，而是**用时征询**：确认 ⇒ 写 `flow.settings.adultEnabled="1"` 并继续，
   * 取消 / 无对话框宿主 ⇒ 拒绝码 `adult-disabled` 原样返回。
   */
  if (parsed.adult && !(deps.adultEnabled ?? isAdultEnabled)()) {
    log(`${input} → adult-disabled（未确认成人内容，未抓取、未预览）`);
    let consented = false;
    if (deps.requestAdultConsent) {
      consented = await deps.requestAdultConsent({
        title: "该链接标记为成人内容",
        source: Array.from(
          new Set(
            (parsed.kind === "play" ? [parsed.urn] : parsed.urls).map(hostOf),
          ),
        ).join("、"),
        confirmLabel:
          parsed.kind === "play" ? "我已知晓，继续播放" : "我已知晓，仍要导入",
      });
      // 确认才落标记（settle 已写过一次，这里兜底），之后的抓取 / 播放一律按「已同意」走
      if (consented) setAdultEnabled(true);
    }
    if (!consented) {
      notify(FAIL_TEXT["adult-disabled"]);
      return { ok: false, reason: "adult-disabled" };
    }
  }

  if (parsed.kind === "play") {
    log(`${input} → play ${parsed.urn}`);
    deps.navigate?.(`/?urn=${encodeURIComponent(parsed.urn)}`);
    return parsed;
  }

  // 导入：没有预览宿主（单测 / 无 UI）就不抓取——预览确认是注册的唯一前置
  if (!deps.openPreview) {
    log(`${input} → import（无预览宿主，跳过抓取）`);
    return { ok: true, kind: "import", urls: parsed.urls, plan: null };
  }

  log(
    `${input} → import（${parsed.urls.length} 个 src${parsed.adult ? " · 成人内容" : ""}）`,
  );
  const plan = await fetchAndPlan(parsed.urls, input, {
    sha256: parsed.sha256,
    mirrors: parsed.mirrors,
    adult: parsed.adult === true,
    log,
  });
  const good = plan.rows.filter((r) => r.ok).length;
  /** 哈希不一致但**可进预览显式覆盖**的行：默认阻断，不算「抓取失败」 */
  const blocked = plan.rows.filter((r) => !r.ok && isPreviewable(r)).length;
  const bad = plan.rows.length - good - blocked;
  log(
    `抓取完成：可预览 ${good} · 失败 ${bad}` +
      (blocked > 0 ? ` · 哈希不一致待覆盖 ${blocked}` : ""),
  );

  if (bad > 0) {
    notify(
      `${bad} 条下载/识别失败，已跳过（${plan.rows
        .filter((r) => !r.ok && !isPreviewable(r))
        .map((r) => FAIL_TEXT[r.reason ?? "malformed"])
        .join("、")}）`,
    );
  }
  if (blocked > 0) {
    notify(
      `${blocked} 条内容哈希不一致，默认不导入（可在预览中点「仍要导入（不建议）」显式覆盖）`,
    );
  }
  // 能进预览的行 = 正常行 + 可覆盖的哈希不一致行；一条都没有才不弹
  if (plan.rows.filter(isPreviewable).length === 0) {
    log(`${input} → 全部失败，不弹预览`);
    return { ok: true, kind: "import", urls: parsed.urls, plan };
  }
  // 等预览宿主完成（单源一键装时宿主会 await installPlan），
  // 否则调用方在安装落盘前就去刷新列表，会看到「装上了但列表没变」。
  await deps.openPreview(plan);
  return { ok: true, kind: "import", urls: parsed.urls, plan };
}
