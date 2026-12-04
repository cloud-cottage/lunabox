/**
 * `ppp://` 深链（docs/深链协议ppp.md **v2**）：一键导入源（主）+ 定点播放（次）。
 *
 * 分层（每层都可单独验收）：
 *  - `parseDeepLink` —— 纯函数，只做校验，**不碰网络与存储**（单测覆盖 §三 七条 + 播放形态边界
 *                      + §3.8 `add` 形式的 `sha256` 格式门）；
 *  - `fetchAndPlan`  —— ② 逐个抓取 + 类型识别（`@ppp/runtime` 的 `isStaticDoc` / `parseManifest`），
 *                       逐条独立：一条坏不影响其余；
 *                       **§3.8 规则 4（J-6）**：`add` 形式带 `sha256` 时，对抓到的**原始字节**
 *                       先算 SHA-256 再进预览/安装，不匹配 ⇒ 该条 `hash-mismatch`（不解析、不落盘）；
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
import { assertFetchableUrl, buildUrn, parseUrn } from "@ppp/core";
import {
  createStaticPeer,
  isStaticDoc,
  parseManifest,
  parseStaticDoc,
  type ManifestPlugin,
  type ParsedManifest,
  type StaticDocLike,
} from "@ppp/runtime";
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
  /** §3.8 规则 4：声明哈希与抓到的内容不一致 ⇒ 该条拒绝导入 */
  | "hash-mismatch";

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
  "hash-mismatch": "哈希校验不匹配，已拒绝导入",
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
  /** §3.8 `add` 形式声明的内容哈希（已归一为小写 64 hex；缺省 = 不声明） */
  sha256?: string;
};
export type ParsedPlay = {
  ok: true;
  kind: "play";
  urn: string;
  peerId: string;
  itemId: string;
  episodeId?: string;
};
export type ParsedReject = { ok: false; reason: DeepLinkFail };

export type ParsedDeepLink = ParsedImport | ParsedPlay | ParsedReject;

/** 保留字：host 为 `add` / `import` 时是「导入命令」，不得当 peerId（§一） */
const RESERVED_HOSTS = ["add", "import"];

/**
 * `ppp://` 深链解析。**顺序固定，任一失败即拒绝**：
 *
 * 导入形态（§三 七条，其中第 4 条 scheme 作为分支选择器先判）：
 *   ① 整串 ≤4096 且 `src` 1–5 → ② 每个 `src` 只 `decodeURIComponent` 一次且不抛
 *   → ③ 必须 https（拒 http/file/data、userinfo、字面 IP、回环/内网）→ ⑥⑦ 抓取期再判（2 MiB / UTF-8）。
 *
 * 播放形态（v1 §三）：
 *   ① `new URL()` 可解析 → ② `ppp:` → ③ host / itemId 非空且无多余段
 *   → ④ 百分号解码不抛 → ⑤ `parseUrn()` 复核 → ⑥ peer 存在 → ⑦ 长度上限。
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
  // `ppp://` 承担两种职责（Kevin 2026-12-04 口径）：
  //   ① **导入源**：`ppp://i/<host>/<path>`（`i` 标记）或 `ppp://<host>/<path>`（host 含点时
  //      逐字节把 `ppp:` 换成 `https:`）——目标是一个 manifest / L0 静态档地址；
  //   ② **分享条目**：`ppp://<peerId>/<itemId>[#<episodeId>]`——单标签 host 即 peerId。
  // 旧形态 `ppp://add?src=` / `ppp://import?url=` 仍兼容（已发出的链接不能立刻失效）。
  if (host === "i") return parseImportUri(input, url, "marker");
  if (RESERVED_HOSTS.includes(host)) return parseImport(input, url);
  if (host.includes(".")) return parseImportUri(input, url, "scheme-swap");
  // 单标签 host（且不是 `i`）⇒ 条目分享：peerId + itemId
  return parsePlay(input, url, hasPeer);
}

/** 目标唯一化：把 `ppp://` 还原成等价的 https 地址 */
function targetOf(url: URL, mode: "marker" | "scheme-swap"): string {
  const path = url.pathname; // 已含前导 /
  const hostPart = mode === "marker" ? path.replace(/^\/+/, "") : url.hostname + path;
  return `https://${hostPart}${url.search}`;
}

/**
 * `ppp://i/...` 与 `ppp://<host>/...` 的导入解析。
 * 校验口径与旧 `src` 完全一致：https、无 userinfo、非字面 IP、非回环/内网、长度上限。
 */
function parseImportUri(
  input: string,
  url: URL,
  mode: "marker" | "scheme-swap",
): ParsedDeepLink {
  if (input.length > MAX_IMPORT_URL) return { ok: false, reason: "malformed" };
  if (url.hash) {
    // fragment 不得携带（防把 `#` 后的东西当参数使）——编码进地址本身即可
    return { ok: false, reason: "malformed" };
  }
  const target = targetOf(url, mode);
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
    // ③ 出口策略（与 @ppp/core 同一口径）：https + 无 userinfo + 非字面 IP + 非回环/内网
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
  return sha256 === undefined
    ? { ok: true, kind: "import", urls }
    : { ok: true, kind: "import", urls, sha256 };
}

/**
 * §3.8 `sha-param = "sha256" "=" 64HEX`：大小写不敏感（归一为小写），**只解码一次**。
 *  - 没带该参数 ⇒ `undefined`（不校验）；
 *  - 格式不符（长度 ≠ 64 / 非 hex / 解码失败 / 多个互相矛盾的值）⇒ `null` ⇒ 整条拒绝；
 *  - 合法 ⇒ 小写 64 hex。
 * 只作用于 `add` / `import` 形式；`ppp://i/…?sha256=` 属**源地址 query**，不进这里。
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

/** 播放形态校验（v1 §三 七条，顺序固定） */
function parsePlay(input: string, url: URL, hasPeer: HasPeer): ParsedDeepLink {
  // ③ 结构：host（peerId）非空、pathname 只去掉**一个**前导 `/` 后非空且不含额外 `/`
  //    （`ppp://peer//item` 的第二个斜杠必须留下 ⇒ 多余段判 malformed）
  const host = url.host;
  const path = url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname;
  const itemRaw = path;
  if (!host || !itemRaw || itemRaw.includes("/")) {
    return { ok: false, reason: "malformed" };
  }
  // ④ 百分号解码必须成功（整串，含 hash 里的 `%ZZ`）
  try {
    decodeURIComponent(input);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  // ⑤ 交给 @ppp/core 的 parseUrn 复核
  const hash = url.hash;
  const episodeRaw = hash.length > 1 ? hash.slice(1) : "";
  const rawUrn = `ppp://${host}/${itemRaw}${episodeRaw ? `#${episodeRaw}` : ""}`;
  const parsed = parseUrn(rawUrn);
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
  const urn = buildUrn(parsed.peerId, parsed.itemId, parsed.episodeId);
  const out: ParsedPlay = {
    ok: true,
    kind: "play",
    urn,
    peerId: parsed.peerId,
    itemId: parsed.itemId,
  };
  if (parsed.episodeId !== undefined) out.episodeId = parsed.episodeId;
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
};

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

/** host 展示（汇总文案用）；解析不了就回退原文 */
function hostOf(raw: string): string {
  try {
    return new URL(raw).host || raw;
  } catch {
    return raw;
  }
}

/** 抓取期的 `sha256` 门（§3.8 规则 4）：声明值（小写 64 hex）+ 日志出口 */
type HashGate = { sha256: string; log: (line: string) => void };

/** 摘要展示：前 12 位十六进制（日志里「声明 vs 实测」的可比对片段） */
function head12(hex: string): string {
  return hex.slice(0, 12);
}

/** 原始字节 → 小写十六进制摘要 */
function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * §3.8 规则 4：对**原始字节**（UTF-8 编码后的响应体）算 SHA-256 并与声明值小写比对。
 * 不匹配 ⇒ 抛 `hash-mismatch`（该条不解析、不进预览、不安装）；算不出哈希同样拒绝（失败关闭）。
 */
async function verifySha256(bytes: ArrayBuffer, gate: HashGate): Promise<void> {
  const declared = gate.sha256;
  let actual: string;
  try {
    actual = toHex(await crypto.subtle.digest("SHA-256", bytes));
  } catch (err) {
    // 拿不到 Web Crypto ⇒ 无法证明内容可信 ⇒ 拒绝，绝不放行未校验内容
    gate.log(
      `哈希校验：无法计算 SHA-256（${messageOf(err)}）→ 拒绝导入（hash-mismatch）`,
    );
    throw linkError("hash-mismatch", "无法计算 SHA-256");
  }
  if (actual !== declared) {
    gate.log(
      `哈希校验：声明 ${head12(declared)}… vs 实测 ${head12(actual)}… → 不匹配，已拒绝（hash-mismatch）`,
    );
    throw linkError(
      "hash-mismatch",
      `声明 ${head12(declared)} ≠ 实测 ${head12(actual)}`,
    );
  }
  gate.log(
    `哈希校验通过：声明 ${head12(declared)}… vs 实测 ${head12(actual)}… → 一致`,
  );
}

/**
 * 下载一个文件并做 §三.6 / §三.7 的门：HTTP 状态 → 2 MiB → 重定向后出口复检 →
 * **`sha256` 内容哈希（带声明值时，先于解析）** → 合法 UTF-8。
 * 失败抛带 `code` 的错（调用方映射成拒绝码）。
 */
async function downloadFile(url: string, gate?: HashGate): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (err) {
    throw linkError("fetch-failed", messageOf(err));
  }
  if (!res.ok) throw linkError("fetch-failed", `HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    throw linkError("too-large", `${(declared / MAX_FILE_BYTES).toFixed(1)} MiB`);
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
    throw linkError("too-large", `${(buf.byteLength / MAX_FILE_BYTES).toFixed(1)} MiB`);
  }
  // §3.8 规则 4（J-6）：带声明哈希 ⇒ 先对原始字节校验，**校验不过连 JSON 都不解析**
  if (gate) await verifySha256(buf, gate);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw linkError("bad-payload", "不是合法 UTF-8");
  }
}

/** L0 静态档 → 预览行 */
function l0Entry(doc: StaticDocLike & { url: string }, origin: string): SourceEntry {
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
  };
}

/** manifest 里的一个插件 → 预览行（L1） */
function l1Entry(
  plugin: ManifestPlugin,
  origin: string,
  manifest: ParsedManifest,
): SourceEntry {
  return {
    peerId: plugin.id,
    name: plugin.name,
    version: plugin.version,
    origin,
    tier: "L1",
    risk: plugin.riskLevel === "gray" ? "gray" : "safe",
    description: plugin.description ?? `HPP 1.0 脚本源 · ${manifest.name}`,
    capabilities: ["script", "playback"],
    verify: "pending",
    enabled: true,
    importedAt: Date.now(),
  };
}

/** 一条 src → 0..N 行（manifest 可含多个插件）；任何失败都只影响这一条 */
async function inspectOne(url: string, gate?: HashGate): Promise<ImportRow[]> {
  try {
    const text = await downloadFile(url, gate);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw linkError("bad-payload", `JSON 解析失败：${messageOf(err)}`);
    }
    // 类型识别（§二②，用 @ppp/runtime 现成能力）：静态档 ⇒ L0；manifest ⇒ L1
    if (isStaticDoc(json)) {
      let doc: StaticDocLike & { url: string };
      try {
        doc = parseStaticDoc(json, url);
      } catch (err) {
        throw linkError("bad-payload", messageOf(err));
      }
      return [
        {
          url,
          ok: true,
          tier: "L0",
          entry: l0Entry(doc, url),
          itemCount: doc.items.length,
          payload: { kind: "L0", doc },
        },
      ];
    }
    let manifest: ParsedManifest;
    try {
      manifest = parseManifest(json, url);
    } catch (err) {
      throw linkError("bad-payload", messageOf(err));
    }
    const rows: ImportRow[] = [];
    for (const plugin of manifest.plugins) {
      if (plugin.protocol !== "hpp") {
        rows.push({ url, ok: false, reason: "bad-payload" });
        continue;
      }
      rows.push({
        url,
        ok: true,
        tier: "L1",
        entry: l1Entry(plugin, url, manifest),
        itemCount: manifest.plugins.length,
        payload: { kind: "L1", plugin },
      });
    }
    if (rows.length === 0) throw linkError("bad-payload", "清单里没有可用的插件条目");
    return rows;
  } catch (err) {
    return [{ url, ok: false, reason: codeOf(err, "bad-payload") }];
  }
}

export type FetchPlanOpts = {
  /**
   * §3.8 `add` 形式声明的内容哈希（小写 64 hex）。**多 src 时逐条套用同一个声明值**：
   * 规范只允许一个 `sha256`，因此每条抓到的文档都必须与它一致，否则该条 `hash-mismatch`；
   * 一条不符只废一条，不中断其余条（D-8 同口径）。
   */
  sha256?: string;
  /** 日志出口（缺省 `defaultLog`）：哈希校验行写这里 */
  log?: (line: string) => void;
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
  const rows: ImportRow[] = [];
  for (const url of urls) {
    rows.push(...(await inspectOne(url, gate)));
  }
  return { origin, rows };
}

/** 预览行的补充说明：条目数 + 「来源域名 → 下载并安装」警示（§二③ 必须显示） */
export function previewNote(row: ImportRow): string {
  if (!row.ok || !row.payload) return "";
  const n = row.itemCount ?? 0;
  if (row.payload.kind === "L0") {
    return `${n} 条内容 · 将从此域名下载并安装源数据（${hostOf(row.url)}）`;
  }
  return `${n} 个插件 · 将从此域名下载并安装脚本（${hostOf(row.payload.plugin.url)}）`;
}

/* ---------------- ④ 注册 + ⑤ 汇总 ---------------- */

/** 已知 peerId：源注册表（非墓碑）∪ 内置/已注册 peer ∪ 落盘的 L1 源 */
function knownPeerIds(): Set<string> {
  const ids = new Set<string>();
  for (const p of BROWSE_PEERS) ids.add(p.peerId);
  for (const s of loadSources()) if (!s.deleted) ids.add(s.peerId);
  try {
    const raw = localStorage.getItem("flow.hppSources");
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const key of Object.keys(parsed as Record<string, unknown>)) ids.add(key);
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
  const source = await downloadFile(plugin.url);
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
};

/**
 * ④ 逐个注册 + ⑤ 汇总：**逐条独立**（1 坏 + 1 好 ⇒ 成功 1 / 失败 1），
 * `peer.id` 已存在 ⇒ `duplicate` 不覆盖（D-9），任何一条失败都不留半装状态。
 */
export async function installPlan(plan: ImportPlan): Promise<InstallSummary> {
  const known = knownPeerIds();
  const summary: InstallSummary = { ok: 0, failed: 0, duplicate: 0, reasons: [] };
  for (const row of plan.rows) {
    if (!row.ok) {
      summary.failed += 1;
      summary.reasons.push(`${hostOf(row.url)}：${FAIL_TEXT[row.reason ?? "malformed"]}`);
      continue;
    }
    const entry = row.entry as SourceEntry;
    if (known.has(entry.peerId)) {
      summary.duplicate += 1;
      summary.reasons.push(`${entry.name}：${DUPLICATE_TEXT}`);
      continue;
    }
    try {
      if (row.payload?.kind === "L0") await installL0(row);
      else await installL1(row);
      known.add(entry.peerId);
      summary.ok += 1;
      defaultLog(`已导入 ${entry.name}（${entry.peerId}）`);
    } catch (err) {
      summary.failed += 1;
      summary.reasons.push(`${entry.name}：${messageOf(err)}`);
    }
  }
  defaultLog(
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
  const head = `导入完成：${parts.join(" · ")}`;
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

  log(`${input} → import（${parsed.urls.length} 个 src）`);
  const plan = await fetchAndPlan(parsed.urls, input, {
    sha256: parsed.sha256,
    log,
  });
  const good = plan.rows.filter((r) => r.ok).length;
  const bad = plan.rows.length - good;
  log(`抓取完成：可预览 ${good} · 失败 ${bad}`);

  if (bad > 0) {
    notify(
      `${bad} 条下载/识别失败，已跳过（${plan.rows
        .filter((r) => !r.ok)
        .map((r) => FAIL_TEXT[r.reason ?? "malformed"])
        .join("、")}）`,
    );
  }
  if (good === 0) {
    log(`${input} → 全部失败，不弹预览`);
    return { ok: true, kind: "import", urls: parsed.urls, plan };
  }
  // 等预览宿主完成（单源一键装时宿主会 await installPlan），
  // 否则调用方在安装落盘前就去刷新列表，会看到「装上了但列表没变」。
  await deps.openPreview(plan);
  return { ok: true, kind: "import", urls: parsed.urls, plan };
}
