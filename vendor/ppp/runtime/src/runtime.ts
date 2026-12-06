import {
  CROSS_PEER_CAPABILITIES,
  DEFAULT_TIMEOUTS,
  PppError,
  applyPppParam,
  assertFetchableUrl,
  assertNoSchemeDowngrade,
  inferFormat,
  isControlError,
  isFetchableUrl,
  isPppError,
  isResolveErrorCode,
  normalizeCursor,
  matureFromRate,
  normalizePppUri,
  parsePppUri,
  pickLetter,
  isReservedPeerId,
  riskLevelFor,
  type Capability,
  type FetchPolicy,
  type PppCategory,
  type PppComment,
  type PppDetail,
  type PppEndpoint,
  type PppEpisode,
  type PppImage,
  type PppItem,
  type PppPage,
  type PppPlayback,
  type PppSection,
  type PppStream,
  type PeerAdapter,
  type Protocol,
  type ResolveErrorCode,
  type RiskLevel,
} from '@ppp/core';
import { applyProxyBase, createHppPeer, defaultIsolation, loadPluginFromSource, type HgHostOptions, type HgStorageBackend, type ProxyBase } from '@ppp/hpp-bridge';
import {
  addressCacheKey,
  addressRate,
  importTargetOf,
  letterPage,
  letterSections,
  letterUrn,
} from './address.js';
import { CircuitBreaker, type BreakerOptions } from './breaker.js';
import { ViewCache, effectiveTtl } from './cache.js';
import { isStaticDoc, parseManifest, parseStaticDoc, resolveUrl, type StaticDocLike } from './manifest.js';
import { createStaticPeer } from './static.js';

export interface PreviewEntry {
  id: string;
  name: string;
  version: string;
  description?: string;
  url: string;
  protocol: Protocol;
  riskLevel: RiskLevel;
  priority: number;
  enabled: boolean;
  /** shipped with the player (spec §7.1); false ⇒ user source */
  builtin?: boolean;
  /** L1 user source: import registers it disabled until `enablePeer()` is called */
  activationRequired?: boolean;
  /** plugin's own `meta.version` when it could be inspected */
  metaVersion?: string;
  /** manifest declared an explicit `version` (missing version is not a mismatch) */
  versionExplicit?: boolean;
  /** manifest version ≠ plugin meta.version — import refuses this entry */
  versionMismatch?: string;
  mature?: boolean;
  /**
   * This entry is reachable over plaintext `http:` (user-confirmed exemption, or the
   * entry URL itself is `http:`). UI must label it 「非加密来源」.
   */
  insecure?: boolean;
  timeout?: Partial<Record<Capability, number>>;
  cacheTtlSec?: number;
  inspectError?: string;
}

export interface SourcePreview {
  kind: 'manifest' | 'static';
  url: string;
  name: string;
  description?: string;
  pppVersion?: string;
  entries: PreviewEntry[];
  adultRequired: boolean;
  /**
   * 本次预览地址的首段**评级字母**（`ppp://<导入字母>?src=…` 才有；https 源地址省略）。
   * **单一口径**：评级类用 `rateClass(rate)` 推导 —— 协议层只如实透传，不在此判门禁。
   */
  rate?: string;
  /**
   * 成人标记（照实交给宿主）：地址 `rate` 是 NC-17 字母（`u/v/w/x`）**或**源文档自身
   * 声明成人（`adultRequired`）。派生自 `matureFromRate(rate)`，不要求宿主自己查表。
   */
  mature: boolean;
  /**
   * The previewed document itself is plaintext `http:` (or this preview ran under the
   * caller's per-source `allowInsecure` confirmation) → UI must label it.
   */
  insecure?: boolean;
  /** 主地址失败、实际命中的文档镜像（主地址成功时省略） */
  mirrorUsed?: string;
}

export interface PreviewOptions {
  /**
   * Per-source plaintext opt-in for this preview only: relaxes the scheme check so an
   * `http:` manifest / L0 document can be fetched. Never implied by a default — the
   * caller must have an explicit user confirmation for this exact source. Loopback /
   * intranet / link-local / single-label hosts stay rejected, https→http stays rejected.
   */
  allowInsecure?: boolean;
}

export interface ImportOptions {
  adultEnabled?: boolean;
  confirmActivation?: boolean;
  /**
   * Per-source plaintext opt-in: only the peers imported by THIS call become
   * `insecure`. Their own egress (hg.http.fetch, L0 pagination, covers, stream URL
   * checks) allows `http:`; every other peer keeps the default https-only policy.
   * Requires an explicit user confirmation for this source — never a global switch.
   */
  allowInsecure?: boolean;
}

export interface PppRuntimeOptions {
  fetchImpl?: typeof fetch;
  /** browser only: rewrite upstream calls through a dev proxy (see README) */
  proxyBase?: ProxyBase;
  /**
   * Global dev-mode switch for the network egress policy (spec §7.5): defaults to
   * https only, no private hosts. Prefer the per-source opt-in
   * `import(preview, ids, { allowInsecure: true })` for real third-party sources —
   * it only relaxes the scheme for that source's own peers and never implies
   * `allowPrivateHosts`.
   */
  allowHttp?: boolean;
  allowPrivateHosts?: boolean;
  allowIpLiterals?: boolean;
  /** same-origin app assets (the demo's /my-source.json) stay reachable in the browser */
  allowSameOrigin?: boolean;
  /** L1 isolation: 'worker' (browser default) or 'none' (Node tests / native shells) */
  isolation?: 'none' | 'worker';
  now?: () => number;
  adultEnabled?: boolean;
  cacheTtlSec?: number;
  breaker?: BreakerOptions;
  codecs?: string[] | (() => string[]);
  defaultTimeouts?: Partial<Record<Capability, number>>;
  pluginStorage?: HgStorageBackend;
  mediaDedupeMs?: number;
  logger?: (message: string, detail?: unknown) => void;
}

export interface HomeResult {
  peerId: string;
  sections: PppSection[];
}

export interface SearchResult {
  peerId: string | null;
  items: PppItem[];
  next: string | null;
  localSearch: boolean;
  /** local search only: how many items were actually scanned ("仅已加载前 N 条") */
  scanned?: number;
  /** local search only: the scan hit the 50-page / 5000-item cap */
  truncated?: boolean;
}

export interface CatalogResult {
  peerId: string;
  page: PppPage<PppItem>;
  localSearch: boolean;
}

// ───────────────────────── resolve（spec §3.3 / §3.6） ─────────────────────────

/** §3.2 参数覆盖：显式调用意图优先级高于 URI query（§3.6）。 */
export interface ResolveParamOverrides {
  /** 清晰度提示：仅 360/480/720/1080/auto，否则 BAD_PARAM */
  qn?: string;
  /** 鉴权串：禁止写日志、禁止入缓存键 / 去重键、禁止回显 */
  token?: string;
  /** 音轨语言（BCP-47 粗校验） */
  lang?: string;
  /** 分集 id 的 query 形式（与 `#fragment` 二选一，同现 → INVALID_URI） */
  ep?: string;
  /** 白名单上游头：referer / origin / user-agent */
  h?: Record<string, string>;
}

export interface ResolveOptions extends ResolveParamOverrides {
  /** 绝对时间戳（`Date.now()` 口径）；预算耗尽 → TIMEOUT */
  deadline?: number;
  /** 单次解析预算，缺省 5000ms（§3.6） */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 缺省跟随 runtime/peer 的出口策略（默认 false，§3.6.3 第 3 条） */
  allowHttp?: boolean;
  /** 跳过 ≤30s 去重；token 仍禁止入键（§3.6） */
  bypassDedup?: boolean;
}

export type ResolveInput = string | { uri: string; overrides?: ResolveParamOverrides };

/** §3.3 步骤 1 的对外契约（与 §1.2 视图层 Stream 是两个对象，禁止互相覆盖）。 */
export interface ResolvedStream {
  url: string;
  format: string;
  /** 由 scheme 推导；rtmp: 等非 HTTP 承载省略 */
  protocol?: 'https' | 'http';
  headers?: Record<string, string>;
  /** `qn` 命中的实际清晰度；auto 或未命中时省略 */
  quality?: string;
  label?: string;
  /** 缺省仅 streams[0] 为 true */
  isDefault?: boolean;
}

interface ResolveResultBase {
  /** 归一化后的地址；`token` 整体剔除，绝不回显（§3.3 步骤 5 / §3.6）。失败时若地址已解析则给出 */
  uri?: string;
  /** 首段**评级字母**（地址已解析时给出）：单一口径，随结果如实交给宿主，协议层不据此门禁 */
  rate?: string;
  /** 成人标记：`matureFromRate(rate)` 派生（`u/v/w/x` → true），独立布尔照实交宿主 */
  mature?: boolean;
  peerId?: string;
  itemId?: string;
  episodeId?: string;
  /** 成功为归一化地址数组；失败必须为 []（§3.6） */
  streams: ResolvedStream[];
  /** 被忽略的未知参数名（可观测），无则 [] */
  ignoredParams: string[];
  resolvedAt: number;
}

export interface ResolveSuccess extends ResolveResultBase {
  ok: true;
  /** 成功时必填：归一化后的 token-stripped 地址（§3.6） */
  uri: string;
  peerId: string;
  itemId: string;
  peerName: string;
  level: 'L0' | 'L1';
  item: PppDetail;
  durationSec?: number;
  /** 已应用参数（qn/lang/ep/h.*），不含 token 明文（§3.6） */
  appliedParams: { qn?: string; lang?: string; ep?: string; h?: Record<string, string> };
}

export interface ResolveFailure extends ResolveResultBase {
  ok: false;
  /** `code` 必须取自 §3.7 枚举（PPP-A-09） */
  error: { code: ResolveErrorCode; message: string; detail?: string };
}

export type ResolveResult = ResolveSuccess | ResolveFailure;

/** §3.6：单次调用缺省预算 5000ms。 */
const DEFAULT_RESOLVE_TIMEOUT_MS = 5000;

/** 文档可声明的镜像上限（与 schema 的 `mirrors.maxItems: 4` 一致，§2.2 / §4.2）。 */
const MIRROR_LIMIT = 4;

/**
 * 读取文档顶层 `mirrors`（§2.2 / §4.2）：只接受绝对 `https:` 地址，去重、排除自身、最多 4 条。
 *
 * 非法条目（非字符串 / 相对路径 / 非 https scheme / 解析不出 URL）与超出上限的部分
 * **必须忽略并在日志中标注**、不阻断主文档解析；`http:` 条目同样在读取期忽略（§2.2
 * 「`ppp:` / `http:` / `file:` … 必须忽略」），只有留下的 https 镜像才进入回退候选。
 */
function readMirrors(
  json: unknown,
  selfUrls: string[],
  logger?: (message: string, detail?: unknown) => void,
): string[] {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return [];
  const raw = (json as { mirrors?: unknown }).mirrors;
  if (!Array.isArray(raw)) return [];
  const mirrors: string[] = [];
  for (let index = 0; index < raw.length; index++) {
    if (mirrors.length >= MIRROR_LIMIT) {
      logger?.(`mirrors[${index}] 超出 ${MIRROR_LIMIT} 条上限，已忽略`);
      continue;
    }
    const entry = raw[index];
    if (typeof entry !== 'string') {
      logger?.(`mirrors[${index}] 不是字符串，已忽略`);
      continue;
    }
    const value = entry.trim();
    if (!/^https:\/\//i.test(value)) {
      logger?.(`mirrors[${index}] 不是绝对 https 地址，已忽略：${stripQuery(value)}`);
      continue;
    }
    try {
      new URL(value);
    } catch {
      logger?.(`mirrors[${index}] 不是合法 URL，已忽略：${stripQuery(value)}`);
      continue;
    }
    if (selfUrls.includes(value) || mirrors.includes(value)) continue;
    mirrors.push(value);
  }
  return mirrors;
}

/** 失败 detail / 日志里的地址一律去掉 query（§3.6.3 第 4、7 条：禁止回显 query）。 */
function stripQuery(url: string): string {
  const at = url.indexOf('?');
  return at < 0 ? url : url.slice(0, at);
}

/** §3.3 镜像回退的逐条失败行：地址（无 query）→ 原因（回显的同址 URL 同步去 query）。 */
function failureLine(candidate: string, error: unknown): string {
  const label = stripQuery(candidate);
  const reason = errorMessage(error).split(candidate).join(label);
  return `${label} → ${reason}`;
}

export class PppRuntime {
  private readonly options: PppRuntimeOptions;
  private readonly now: () => number;
  private readonly peers = new Map<string, PeerAdapter>();
  private readonly aliases = new Map<string, string>();
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly cache: ViewCache;
  private readonly mediaCache = new Map<string, { at: number; promise: Promise<PppPlayback> }>();
  private readonly sourceCache = new Map<string, Promise<string>>();
  private readonly docCache = new Map<string, StaticDocLike>();
  /**
   * 文档声明的镜像表（`mirrors`，§2.2 / §4.2），按请求地址与最终地址记忆。
   * 网络失败时文档本身拿不到，只能靠此前成功拉取时学到的这一份来重试（§3.3：
   * 「镜像列表取自该源最近一次成功获取的文档」）。
   */
  private readonly mirrorCache = new Map<string, string[]>();
  private readonly previews = new Map<string, SourcePreview>();
  private readonly disabled = new Set<string>();
  /**
   * §3.3 步骤 5：≤30s 的同 `(peerId, itemId, episodeId, qn, lang)` 去重与进行中合并。
   * **键必须排除 `token` 与 `h.*` 的值**；解析结果禁止落视图缓存（§6.4）。
   */
  private readonly resolveCache = new Map<string, { at: number; promise: Promise<ResolveResult> }>();
  private adultEnabled: boolean;

  constructor(options: PppRuntimeOptions = {}) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.cache = new ViewCache(this.now);
    this.adultEnabled = options.adultEnabled ?? false;
  }

  setAdultEnabled(enabled: boolean): void {
    this.adultEnabled = enabled;
  }

  get adultMode(): boolean {
    return this.adultEnabled;
  }

  listPeers(): PeerAdapter[] {
    return [...this.peers.values()];
  }

  getPeer(peerId: string): PeerAdapter {
    const direct = this.peers.get(peerId);
    if (direct) return direct;
    const alias = this.aliases.get(peerId);
    const aliased = alias ? this.peers.get(alias) : undefined;
    if (aliased) return aliased;
    throw new PppError('NOT_FOUND', `未知 Peer：${peerId}`);
  }

  /** Tests and embedders may register a pre-built adapter. */
  registerPeer(peer: PeerAdapter, alias?: string): void {
    // §2.4 规则 4 / §3.8：`i` 与 `add` 是保留 peerId，归一化后命中的一律拒绝注册
    //（清单条目、静态档 peer.id、手动注册同样适用；别名即清单 entry.id，一并校验）。
    assertNotReservedPeerId(peer.id, 'peerId');
    if (alias !== undefined) assertNotReservedPeerId(alias, 'entryId');
    this.peers.set(peer.id, peer);
    this.disabled.delete(peer.id);
    if (alias && alias !== peer.id) this.aliases.set(alias, peer.id);
  }

  /** Enable a user source after its explicit confirmation (spec §7.2). */
  enablePeer(peerId: string): void {
    const peer = this.getPeer(peerId);
    this.disabled.delete(peer.id);
  }

  disablePeer(peerId: string): void {
    const peer = this.getPeer(peerId);
    this.disabled.add(peer.id);
  }

  isPeerEnabled(peerId: string): boolean {
    const peer = this.getPeer(peerId);
    return !this.disabled.has(peer.id);
  }

  /** Effective L1 isolation: 'worker' in browsers, 'none' in Node / native shells. */
  get isolationMode(): 'none' | 'worker' {
    return this.options.isolation ?? defaultIsolation();
  }

  removePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    peer?.dispose?.();
    this.peers.delete(peerId);
    this.disabled.delete(peerId);
    for (const [alias, target] of this.aliases) {
      if (target === peerId) this.aliases.delete(alias);
    }
    for (const key of this.breakers.keys()) {
      if (key.startsWith(`${peerId}:`)) this.breakers.delete(key);
    }
  }

  // ───────────────────────── discovery ─────────────────────────

  async fetchText(
    url: string,
    policy: FetchPolicy = this.egressPolicy(),
  ): Promise<{ text: string; finalUrl: string }> {
    const fetchImpl = this.options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    const { absolute, sameOrigin } = this.resolveTarget(url);
    const trustedOrigin = sameOrigin && this.options.allowSameOrigin !== false;
    if (!trustedOrigin) assertFetchableUrl(absolute, policy);
    const target = applyProxyBase(url, this.options.proxyBase);
    const response = await fetchImpl(target);
    if (!response.ok) {
      throw new PppError('NOT_FOUND', `下载失败：HTTP ${response.status} ${url}`, { status: response.status });
    }
    const text = await response.text();
    const finalUrl = unproxyUrl(response.url || target, this.options.proxyBase, absolute);
    if (!trustedOrigin && /^https?:\/\//i.test(finalUrl)) {
      const finalObj = assertFetchableUrl(finalUrl, policy);
      assertNoSchemeDowngrade(new URL(absolute), finalObj);
    }
    return { text, finalUrl };
  }

  /** Relative URLs are only meaningful in a browser; same-origin assets are trusted. */
  private resolveTarget(url: string): { absolute: string; sameOrigin: boolean } {
    const href = (globalThis as { location?: { href?: string } }).location?.href;
    let absolute = url;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      if (!href) throw new PppError('INVALID_ARGUMENT', `相对 URL 只能在浏览器中使用：${url}`);
      absolute = new URL(url, href).toString();
    }
    const sameOrigin = !!href && new URL(absolute).origin === new URL(href).origin;
    return { absolute, sameOrigin };
  }

  /**
   * Base egress policy for this runtime. `insecure` is the **per-source** plaintext
   * opt-in: it only adds `allowHttp` for that one source's requests and never touches
   * `allowPrivateHosts` (loopback / intranet stay rejected) nor the downgrade check.
   */
  egressPolicy(insecure = false): FetchPolicy {
    return {
      allowHttp: this.options.allowHttp === true || insecure === true,
      // §7.5 ruling: the per-source plaintext exemption relaxes the SCHEME only, and it
      // must never be in effect together with `allowPrivateHosts` — so an insecure
      // source always gets an explicit `false` here, whatever the runtime default is.
      allowPrivateHosts: insecure ? false : this.options.allowPrivateHosts,
      allowIpLiterals: this.options.allowIpLiterals,
    };
  }

  /** Policy for one peer's own egress: only a peer explicitly marked `insecure` gets http. */
  private policyForPeer(peerId: string): FetchPolicy {
    const peer = this.peers.get(this.aliases.get(peerId) ?? peerId);
    return this.egressPolicy(peer?.insecure === true);
  }

  private getPluginSource(url: string, policy: FetchPolicy = this.egressPolicy()): Promise<string> {
    let promise = this.sourceCache.get(url);
    if (!promise) {
      promise = this.fetchText(url, policy).then((result) => result.text);
      promise.catch(() => this.sourceCache.delete(url));
      this.sourceCache.set(url, promise);
    }
    return promise;
  }

  private async getStaticDoc(url: string, policy: FetchPolicy = this.egressPolicy()): Promise<StaticDocLike & { url: string }> {
    const cached = this.docCache.get(url);
    if (cached) return cached as StaticDocLike & { url: string };
    const { json, documentUrl } = await this.fetchDocument(url, policy, (data, docUrl) => {
      parseStaticDoc(data, docUrl);
    });
    const doc = parseStaticDoc(json, documentUrl);
    this.docCache.set(url, doc);
    return doc;
  }

  /**
   * 拉取一份 JSON 文档（manifest 与 L0 静态档），主地址失败时按文档声明的 `mirrors`
   * 顺序回退（§3.3 镜像回退）：主地址 → 镜像 1 → 镜像 2 …（最多 `MIRROR_LIMIT` 条），
   * **第一个成功即采用**。
   *
   * - **触发条件**（§3.3）：网络错误 / 超时 / HTTP 非 2xx / 内容非法（非 JSON、形状不符）。
   *   出口策略拒绝（https-only / 主机黑名单 / userinfo / https→http 降级）**不属于**
   *   触发条件：主地址被策略拒绝 → 直接上抛 `INVALID_ARGUMENT`，不得用镜像绕过策略；
   *   镜像被策略拒绝 → 记为该候选失败，继续下一条。
   * - **镜像来源**：进程内 `mirrorCache`（此前成功拉取时从正文学到）；内容非法时当场
   *   也能从正文读到镜像表（先记镜像、再做形状校验）。
   * - **同等约束**：每个镜像都走 `fetchText` 的同一套出口策略（https-only、主机黑名单、
   *   拒绝 userinfo、禁止 https→http 降级）。
   * - **全部失败** → `UPSTREAM_ERROR`，`detail` 按候选地址**逐条列出**失败原因
   *   （地址与原因中的 URL 均去 query，§3.6.3 第 4、7 条）。
   *
   * 返回 `documentUrl`（成功候选的**最终 URL**，重定向后）与 `mirrorUsed`
   * （主地址成功时为 `null`，否则为实际命中的镜像地址）。
   */
  private async fetchDocument(
    url: string,
    policy: FetchPolicy,
    validate: (json: unknown, documentUrl: string) => void,
  ): Promise<{ json: unknown; documentUrl: string; mirrorUsed: string | null }> {
    const candidates: string[] = [];
    const seen = new Set<string>();
    const push = (candidate: string): void => {
      if (candidates.length >= 1 + MIRROR_LIMIT || seen.has(candidate)) return;
      seen.add(candidate);
      candidates.push(candidate);
    };
    push(url);
    for (const mirror of this.mirrorCache.get(url) ?? []) push(mirror);

    const failures: string[] = [];
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      // ── 拉取阶段（网络错误 / 超时 / 5xx / 出口策略） ──
      let text: string;
      let finalUrl: string;
      try {
        ({ text, finalUrl } = await this.fetchText(candidate, policy));
      } catch (error) {
        // 主地址被出口策略拒绝 → 地址本身不可用，直接上抛（不在 §3.3 触发条件内）；
        // 镜像被策略拒绝 → 记为该候选失败，继续下一条。
        if (index === 0 && isPppError(error) && error.code === 'INVALID_ARGUMENT') throw error;
        failures.push(failureLine(candidate, error));
        continue;
      }
      // ── 内容阶段（JSON 解析 + 镜像学习 + 形状校验），任一失败换下一个候选 ──
      try {
        const json = parseJson(text, candidate);
        // 先记镜像再做内容校验：内容非法时也要能从正文里读到镜像表（§2.2）。
        const mirrors = readMirrors(json, [candidate, finalUrl, url], this.options.logger);
        if (mirrors.length) {
          this.mirrorCache.set(candidate, mirrors);
          this.mirrorCache.set(finalUrl, mirrors);
          this.mirrorCache.set(url, mirrors);
          for (const mirror of mirrors) push(mirror);
        }
        validate(json, finalUrl);
        return { json, documentUrl: finalUrl, mirrorUsed: index === 0 ? null : candidate };
      } catch (error) {
        failures.push(failureLine(candidate, error));
        continue;
      }
    }
    // 帮助性归因（不改错误码、不改语义）：整批候选里恰有 HTTP 404 失败时，补一句
    // 「条目地址误写成导入」的提示 —— 只是提示，拒绝与否仍由解析层的纯语法规则决定。
    const detail = failures.some((line) => /\bHTTP 404\b/.test(line))
      ? `${failures.join('；')}；若这是条目地址，请改用 ppp://<条目字母>/<peerId>/<itemId>（v1.0 裸条目 ppp://<peerId>/<itemId> 已废除），不要写成导入形态 ppp://<导入字母>/<host>/<path>`
      : failures.join('；');
    throw new PppError('UPSTREAM_ERROR', '文档拉取失败：主地址与镜像均不可用', {
      detail,
    });
  }

  /**
   * Fetch a manifest (or L0 doc) and, for HPP entries, load the plugin module to read
   * `meta` (needed for the adult marker). Inspection failures never block preview.
   *
   * `options.allowInsecure` is the per-source plaintext opt-in: it only relaxes the
   * scheme check for THIS preview (loopback / intranet / link-local / single-label
   * hosts are still rejected) and it marks the returned entries `insecure` so the UI
   * can label them 「非加密来源」. Defaults stay https-only.
   *
   * 主地址失败（网络错误 / 5xx / 内容非法）按 §3.3 镜像回退逐条重试，第一个成功即采用；
   * `preview.url` 为实际命中的**最终文档地址**，`preview.mirrorUsed` 仅在走了镜像时给出。
   */
  async preview(url: string, options: PreviewOptions = {}): Promise<SourcePreview> {
    const allowInsecure = options.allowInsecure === true;
    // Kevin 2026-12-05 裁定：**协议层不判门禁**。首段字母只是评级元数据（`rate` / `mature`），
    // 原样交给宿主（播放器 LunaBox 才是门禁的执行方）——不拦、也不因字母拦缓存。
    const rate = addressRate(url);
    // §3.3 步骤 5：以地址为输入的键 = `addressIdentity`，评级字母一个字都不进键——
    // `ppp://k?src=X` / `ppp://l?src=X` / `ppp://s?src=X` 命中同一条缓存（内容相同即共享）。
    const cacheKey = `${allowInsecure ? 'insecure:' : ''}${addressCacheKey(url)}`;
    const cached = this.previews.get(cacheKey);
    if (cached) return cached;
    // v1.0：站点只下发导入深链 `ppp://<导入字母>?src=…`（PPP-A-10）——先还原成源地址再去拉取。
    const target = importTargetOf(url) ?? url;
    const { json, documentUrl: finalUrl, mirrorUsed } = await this.fetchDocument(
      target,
      this.egressPolicy(allowInsecure),
      (data, docUrl) => {
        if (isStaticDoc(data)) parseStaticDoc(data, docUrl);
        else parseManifest(data, docUrl);
      },
    );
    /**
     * The document itself travels in plaintext. Same-origin assets go through the
     * `allowSameOrigin` trust path and are never subject to the scheme policy, so the
     * app's own `/my-source.json` (a dev server on http://localhost) is not a
     * plaintext *third-party* source and must not be labelled 「非加密来源」。
     */
    const sourceInsecure = (isHttpUrl(target) || isHttpUrl(finalUrl)) && !this.resolveTarget(target).sameOrigin;
    /** policy for everything this preview fetches (entry documents / plugin sources) */
    const previewPolicy = this.egressPolicy(allowInsecure);

    if (isStaticDoc(json)) {
      const doc = parseStaticDoc(json, finalUrl);
      const riskLevel = riskLevelFor({ mature: doc.peer.mature === true, riskLevel: doc.peer.riskLevel });
      /**
       * Plaintext labelling for an L0 document: the document URL is `http:` **or**
       * the document's own CONTENT carries plaintext playback addresses (`urls[].url`
       * starting with `http://`, or a `next` pointing at an `http:` document) — a
       * fully https document with 55 `http://` streams is still a plaintext source
       * for the user, and the import gate must say so before playback is blocked.
       * Label only: it never widens the egress policy (see `l0ContentInsecure`).
       */
      const insecure = sourceInsecure || allowInsecure || l0ContentInsecure(doc, finalUrl);
      const preview: SourcePreview = {
        kind: 'static',
        url: finalUrl,
        name: doc.peer.name,
        description: `ppp-static · ${doc.items.length} 个条目`,
        entries: [
          {
            id: doc.peer.id,
            name: doc.peer.name,
            version: 'static',
            url: finalUrl,
            protocol: 'ppp-static',
            riskLevel,
            priority: 10,
            enabled: true,
            builtin: true,
            activationRequired: false,
            mature: doc.peer.mature === true,
            // Plaintext labelling backfill: the document URL is http, the caller
            // confirmed the per-source `allowInsecure` exemption, or this L0 document's
            // content carries `http://` playback addresses (see `l0ContentInsecure`).
            // At import time the peer's actual `insecure` flag is authoritative.
            insecure,
          },
        ],
        adultRequired: riskLevel === 'gray',
        // 评级元数据照实交宿主：地址首段字母 + 源文档自身的成人声明（协议层不判门禁）。
        mature: riskLevel === 'gray' || matureFromRate(rate),
        insecure,
      };
      if (rate !== null) preview.rate = rate;
      if (mirrorUsed) preview.mirrorUsed = mirrorUsed;
      this.docCache.set(finalUrl, doc);
      this.previews.set(cacheKey, preview);
      return preview;
    }

    const manifest = parseManifest(json, finalUrl);
    for (const warning of manifest.warnings) this.options.logger?.(warning);
    const entries: PreviewEntry[] = [];
    for (const plugin of manifest.plugins) {
      const entry: PreviewEntry = {
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        url: plugin.url,
        protocol: plugin.protocol,
        riskLevel: plugin.riskLevel,
        priority: plugin.priority,
        enabled: plugin.enabled,
        builtin: plugin.builtin,
        versionExplicit: plugin.versionExplicit,
        // L0 is the safe tier (no code); L1 user sources need an explicit activation.
        activationRequired: plugin.protocol !== 'ppp-static' && !plugin.builtin,
      };
      if (plugin.description) entry.description = plugin.description;
      if (plugin.timeout) entry.timeout = plugin.timeout;
      if (plugin.cacheTtlSec) entry.cacheTtlSec = plugin.cacheTtlSec;
      // Plaintext labelling: the manifest itself is http, this entry's own URL is, or
      // the caller confirmed the per-source `allowInsecure` opt-in for this preview.
      entry.insecure = sourceInsecure || isHttpUrl(plugin.url) || allowInsecure;

      if (plugin.protocol === 'ppp-static' || /\.json(?:[?#]|$)/i.test(plugin.url)) {
        try {
          const doc = await this.getStaticDoc(plugin.url, previewPolicy);
          entry.protocol = 'ppp-static';
          entry.id = doc.peer.id;
          entry.name = doc.peer.name;
          entry.mature = doc.peer.mature === true;
          entry.activationRequired = false;
          entry.riskLevel = riskLevelFor({ mature: doc.peer.mature === true, riskLevel: doc.peer.riskLevel ?? plugin.riskLevel });
          // L0 content scan: this document is already in hand, so an https L0 entry
          // whose `urls[].url` are `http://` gets the plaintext label too (label only,
          // the entry's egress exemption still comes from the user's confirmation).
          if (l0ContentInsecure(doc, doc.url)) entry.insecure = true;
        } catch (error) {
          entry.inspectError = errorMessage(error);
        }
      } else {
        /**
         * v1.0.5 §2.3 / §6.1 协议族三档：`hpp`（第三方 HPP 模块，远程代码安装）**一律 NC-17**，
         * 即使 `meta.mature === false` 也不得放宽（只能收紧）；`ppp` 原生插件仍读 `meta.mature`。
         * 反序列化后无法确定协议（缺省 / 未知）按最严处理（同 hpp）。
         * hpp 的判定只看清单里的 `protocol`：插件检查失败也按最严，不能让「加载失败」把评级放回 safe。
         */
        const hppFamily = plugin.protocol !== 'ppp';
        if (hppFamily) {
          entry.mature = true;
          entry.riskLevel = riskLevelFor({ mature: true, riskLevel: plugin.riskLevel });
        }
        try {
          const source = await this.getPluginSource(plugin.url, previewPolicy);
          const mod = await loadPluginFromSource(source, {
            url: plugin.url,
            warn: (message) => this.options.logger?.(message),
          });
          if (!hppFamily) {
            entry.mature = mod.meta.mature === true;
            entry.riskLevel = riskLevelFor({ mature: mod.meta.mature === true, riskLevel: plugin.riskLevel });
          }
          if (mod.meta.version) {
            entry.metaVersion = mod.meta.version;
            if (plugin.versionExplicit && mod.meta.version !== plugin.version) {
              entry.versionMismatch =
                `源 ${plugin.id} 的清单 version（${plugin.version}）与插件 meta.version（${mod.meta.version}）不一致：请同步两处后再导入`;
            }
          }
        } catch (error) {
          entry.inspectError = errorMessage(error);
        }
      }
      entries.push(entry);
    }

    const adultRequired = entries.some((entry) => entry.riskLevel === 'gray');
    // v1.0.5 §3.1 / §6.1：`hpp` 源（含协议无法识别的条目，按最严）的导入字母恒定落在
    // NC-17 类 —— `w` / `x`，子字母仍按 `sha256(源地址) % 2` 确定性选取（§3.1 子字母选择）。
    const hasHppEntry = entries.some((entry) => entry.protocol !== 'ppp' && entry.protocol !== 'ppp-static');
    const previewRate = hasHppEntry ? pickLetter(target, 'import', 'nc17') : rate;
    const preview: SourcePreview = {
      kind: 'manifest',
      url: finalUrl,
      name: manifest.name,
      entries,
      adultRequired,
      // 评级元数据照实交宿主：地址首段字母 + 清单里各条目的成人声明（协议层不判门禁）。
      mature: adultRequired || matureFromRate(previewRate),
      insecure: sourceInsecure || allowInsecure,
    };
    if (previewRate !== null) preview.rate = previewRate;
    if (manifest.description) preview.description = manifest.description;
    if (manifest.pppVersion) preview.pppVersion = manifest.pppVersion;
    if (mirrorUsed) preview.mirrorUsed = mirrorUsed;
    this.previews.set(cacheKey, preview);
    return preview;
  }

  async import(
    previewOrUrl: SourcePreview | string,
    selectedIds?: string[],
    options: ImportOptions = {},
  ): Promise<PeerAdapter[]> {
    // Per-source plaintext opt-in: only the peers imported by THIS call are marked.
    const allowInsecure = options.allowInsecure === true;
    const preview =
      typeof previewOrUrl === 'string' ? await this.preview(previewOrUrl, { allowInsecure }) : previewOrUrl;
    if (options.adultEnabled !== undefined) this.adultEnabled = options.adultEnabled;
    const wanted = selectedIds ? new Set(selectedIds) : null;
    const imported: PeerAdapter[] = [];
    for (const entry of preview.entries) {
      if (wanted && !wanted.has(entry.id) && !wanted.has(entry.url)) continue;
      if (entry.versionMismatch) {
        throw new PppError('UNSUPPORTED', entry.versionMismatch);
      }
      if (entry.riskLevel === 'forbidden') {
        throw new PppError('FORBIDDEN', `源 ${entry.name} 已被拉黑，禁止导入`);
      }
      if (entry.riskLevel === 'gray' && !this.adultEnabled) {
        throw new PppError('ADULT_CONFIRMATION_REQUIRED', `源 ${entry.name} 含成人内容，需显式二次确认`);
      }
      if (!entry.enabled) continue;
      const peer =
        entry.protocol === 'ppp-static'
          ? await this.createStatic(entry, allowInsecure)
          : await this.createHpp(entry, allowInsecure);
      this.registerPeer(peer, entry.id);
      // User sources start disabled until the UI's explicit activation (spec §7.2).
      if (entry.activationRequired === true && options.confirmActivation !== true) {
        this.disabled.add(peer.id);
      }
      imported.push(peer);
    }
    if (!imported.length) throw new PppError('NOT_FOUND', '没有导入任何源');
    return imported;
  }

  private async createHpp(entry: PreviewEntry, insecure: boolean): Promise<PeerAdapter> {
    // Per-source policy: only `allowHttp` is added, never `allowPrivateHosts`.
    const policy = this.egressPolicy(insecure);
    const source = await this.getPluginSource(entry.url, policy);
    const host: HgHostOptions = {
      fetchImpl: this.options.fetchImpl,
      proxyBase: this.options.proxyBase,
      storage: this.options.pluginStorage,
      policy,
      now: this.now,
    };
    return createHppPeer({
      source,
      url: entry.url,
      riskLevel: entry.riskLevel,
      priority: entry.priority,
      declaredTtlSec: entry.cacheTtlSec,
      host,
      insecure,
      isolation: this.options.isolation,
      expectedVersion: entry.versionExplicit ? entry.version : undefined,
      logger: this.options.logger,
      timeouts: { ...DEFAULT_TIMEOUTS, ...(this.options.defaultTimeouts ?? {}), ...(entry.timeout ?? {}) },
      codecs: this.options.codecs,
      now: this.now,
    });
  }

  private async createStatic(entry: PreviewEntry, insecure: boolean): Promise<PeerAdapter> {
    // Per-source policy: only `allowHttp` is added, never `allowPrivateHosts`.
    const policy = this.egressPolicy(insecure);
    const doc = this.docCache.get(entry.url) ?? (await this.getStaticDoc(entry.url, policy));
    return createStaticPeer(doc, {
      url: entry.url,
      riskLevel: entry.riskLevel,
      priority: entry.priority,
      declaredTtlSec: entry.cacheTtlSec,
      fetchImpl: this.options.fetchImpl,
      headers: this.options.proxyBase ? undefined : undefined,
      policy,
      insecure,
      logger: this.options.logger,
    });
  }

  // ───────────────────────── scheduling ─────────────────────────

  private breakerFor(peerId: string, capability: Capability): CircuitBreaker {
    const key = `${peerId}:${capability}`;
    let breaker = this.breakers.get(key);
    if (!breaker) {
      breaker = new CircuitBreaker({ ...this.options.breaker, now: this.now });
      this.breakers.set(key, breaker);
    }
    return breaker;
  }

  private eligiblePeers(capability: Capability, peerId?: string): PeerAdapter[] {
    const list = peerId ? [this.getPeer(peerId)] : this.listPeers();
    return list
      .filter((peer) => !this.disabled.has(peer.id))
      .filter((peer) => peer.riskLevel !== 'forbidden')
      .filter((peer) => peer.riskLevel !== 'gray' || this.adultEnabled)
      .filter((peer) => peer.has(capability))
      .sort((a, b) => b.priority - a.priority);
  }

  private cacheKey(capability: string, peerId: string, params: unknown): string {
    return `${capability}:${peerId}:${stableStringify(params)}`;
  }

  private async execute<T>(
    peer: PeerAdapter,
    capability: Capability,
    run: () => Promise<T>,
    cacheParams?: unknown,
  ): Promise<T> {
    const key = cacheParams !== undefined ? this.cacheKey(capability, peer.id, cacheParams) : null;
    if (key) {
      const hit = this.cache.get<T>(key);
      if (hit !== undefined) return hit;
    }
    const breaker = this.breakerFor(peer.id, capability);
    if (!breaker.canRequest()) {
      // C4: 熔断打开统一走规范码 UPSTREAM_ERROR（调用方只认 HPP 定义的码），
      // 并在 cause 里带上 circuitOpen: true 供 UI 区分“已熔断”与“上游真失败”。
      throw new PppError('UPSTREAM_ERROR', `源 ${peer.name} 的 ${capability} 已熔断，稍后重试`, {
        cause: { circuitOpen: true },
      });
    }
    try {
      const value = await run();
      breaker.onSuccess();
      if (key) {
        const ttl = effectiveTtl(capability, this.options.cacheTtlSec, peer.declaredTtlSec);
        this.cache.set(key, value, ttl);
      }
      return value;
    } catch (error) {
      // CANCELLED 仍是控制信号：用户主动取消不算上游故障，不计熔断、不跨 Peer 重试。
      // H1：TIMEOUT 计入熔断失败 —— 上游持续超时必须能把熔断打开；两者都原样上抛。
      const timeout = isPppError(error) && error.code === 'TIMEOUT';
      if (!isControlError(error) || timeout) breaker.onFailure();
      throw error;
    }
  }

  private async dispatchQuery<T>(
    capability: Capability,
    run: (peer: PeerAdapter) => Promise<T>,
    cacheParams: unknown,
    peerId?: string,
  ): Promise<{ peerId: string; value: T }> {
    const peers = this.eligiblePeers(capability, peerId);
    if (!peers.length) throw new PppError('NOT_FOUND', `没有支持 ${capability} 的源`);
    let lastError: unknown = null;
    for (const peer of peers) {
      try {
        const value = await this.execute(peer, capability, () => run(peer), cacheParams);
        return { peerId: peer.id, value };
      } catch (error) {
        if (isControlError(error)) throw error;
        lastError = error;
        this.options.logger?.(`${capability} 在 ${peer.id} 失败`, error);
      }
    }
    throw isPppError(lastError)
      ? lastError
      : new PppError('UPSTREAM_ERROR', `${capability} 在所有源上失败`, { cause: lastError });
  }

  // ───────────────────────── public capabilities ─────────────────────────

  async home(options: { peerId?: string } = {}): Promise<HomeResult> {
    const { peerId, value } = await this.dispatchQuery('home', (peer) => peer.home!(), {}, options.peerId);
    // v1.0：core 归一化产出的裸 urn 就地改写成带评级字母的条目地址
    return { peerId, sections: letterSections(value) };
  }

  async listSection(
    sectionId: string,
    cursor: string | null = null,
    options: { peerId?: string } = {},
  ): Promise<CatalogResult> {
    const { peerId, value } = await this.dispatchQuery(
      'home',
      (peer) => peer.listSection!(sectionId, normalizeCursor(cursor)),
      { sectionId, cursor },
      options.peerId,
    );
    const peer = this.getPeer(peerId);
    return { peerId, page: letterPage(value), localSearch: peer.localSearch === true };
  }

  async feed(cursor: string | null = null, options: { peerId?: string } = {}): Promise<CatalogResult> {
    const { peerId, value } = await this.dispatchQuery(
      'feed',
      (peer) => peer.feed!(normalizeCursor(cursor)),
      { cursor },
      options.peerId,
    );
    return { peerId, page: letterPage(value), localSearch: this.getPeer(peerId).localSearch === true };
  }

  async categories(options: { peerId?: string } = {}): Promise<{ peerId: string; categories: PppCategory[] }> {
    const { peerId, value } = await this.dispatchQuery('catalog', (peer) => peer.categories!(), {}, options.peerId);
    return { peerId, categories: value };
  }

  async catalog(
    params: { categoryId?: string; sort?: string; cursor?: string | null; peerId?: string } = {},
  ): Promise<CatalogResult> {
    const categoryId = params.categoryId ?? 'all';
    const cursor = normalizeCursor(params.cursor ?? null);
    const { peerId, value } = await this.dispatchQuery(
      'catalog',
      (peer) => peer.catalog!(categoryId, params.sort, cursor),
      { categoryId, sort: params.sort ?? null, cursor },
      params.peerId,
    );
    return { peerId, page: letterPage(value), localSearch: this.getPeer(peerId).localSearch === true };
  }

  async search(query: string, options: { peerId?: string; cursor?: string | null } = {}): Promise<SearchResult> {
    const needle = query.trim();
    if (!needle) return { peerId: null, items: [], next: null, localSearch: false };
    if (options.peerId) {
      const peer = this.getPeer(options.peerId);
      const page = await this.execute(peer, 'search', () => peer.search!(needle, normalizeCursor(options.cursor ?? null)), {
        query: needle,
        cursor: options.cursor ?? null,
      });
      letterPage(page);
      const scope = localSearchScope([peer]);
      return { peerId: peer.id, items: page.items, next: page.next, localSearch: peer.localSearch === true, ...scope };
    }

    const peers = this.eligiblePeers('search');
    const remote = peers.filter((peer) => !peer.localSearch);
    const local = peers.filter((peer) => peer.localSearch);
    let lastError: unknown = null;
    for (const peer of remote) {
      try {
        const page = await this.execute(peer, 'search', () => peer.search!(needle, null), { query: needle, cursor: null });
        letterPage(page);
        return { peerId: peer.id, items: page.items, next: page.next, localSearch: false };
      } catch (error) {
        if (isControlError(error)) throw error;
        lastError = error;
      }
    }
    // L0 has no search endpoint: substring-scan the loaded items instead.
    const seen = new Set<string>();
    const merged: PppItem[] = [];
    let localPeerId: string | null = null;
    for (const peer of local) {
      try {
        const page = await this.execute(peer, 'search', () => peer.search!(needle, null), { query: needle, cursor: null });
        letterPage(page);
        localPeerId = peer.id;
        for (const item of page.items) {
          if (seen.has(item.urn)) continue;
          seen.add(item.urn);
          merged.push(item);
        }
      } catch (error) {
        if (isControlError(error)) throw error;
        lastError = error;
      }
    }
    if (local.length) {
      return {
        peerId: localPeerId,
        items: merged,
        next: null,
        localSearch: true,
        ...localSearchScope(local),
      };
    }
    if (lastError) throw lastError;
    throw new PppError('NOT_FOUND', `没有支持搜索的源`);
  }

  /** Strictly peer-bound: item ids are only unique inside their peer. */
  async detail(address: string | { peerId: string; itemId: string }): Promise<PppDetail> {
    const target = addressOf(address);
    const peer = this.getPeer(target.peerId);
    if (!peer.detail) throw new PppError('UNSUPPORTED', `源 ${peer.name} 不支持详情`);
    const detail = await this.execute(peer, 'detail', () => peer.detail!(target.itemId), {
      itemId: target.itemId,
      // §3.3 步骤 5 / Kevin 2026-12-05：身份键去评级——`i` ≡ `j` ≡ `q` 同键（内容相同即共享）
    });
    return letterUrn(detail);
  }

  /** Strictly peer-bound; never retried on another peer. */
  async playback(address: string | { peerId: string; itemId: string; episodeId?: string }): Promise<PppPlayback> {
    const target = addressOf(address, true);
    const peer = this.getPeer(target.peerId);
    if (!peer.playback) throw new PppError('UNSUPPORTED', `源 ${peer.name} 不支持播放`);
    let episodeId = target.episodeId;
    if (!episodeId) {
      const detail = await this.detail({ peerId: target.peerId, itemId: target.itemId });
      const first = detail.playlists[0]?.episodes[0];
      if (!first) throw new PppError('NOT_FOUND', '该条目没有分集');
      episodeId = first.id;
    }
    const codecs = this.resolveCodecs();
    const dedupeMs = this.options.mediaDedupeMs ?? 30_000;
    // §3.3 步骤 5 / Kevin 2026-12-05：去重键**去评级**——`i` ≡ `j` ≡ `q` 同键（内容相同即共享）；
    // token / h.* 永不入键。评级只作为元数据随结果返回，不参与任何键。
    const key = `${target.peerId}/${target.itemId}/${episodeId}/${codecs.join(',')}`;
    const cached = this.mediaCache.get(key);
    if (cached && this.now() - cached.at < dedupeMs) return cached.promise;
    const promise = this.execute(peer, 'media', () => peer.playback!(target.itemId, episodeId!, codecs)).then((playback) =>
      this.assertPlayableStreams(playback, target.peerId),
    );
    this.mediaCache.set(key, { at: this.now(), promise });
    promise.catch(() => this.mediaCache.delete(key));
    return promise;
  }

  /**
   * Last gate before a stream URL reaches the player: a source must not be able to hand
   * us `file:` / `javascript:` / intranet URLs (they would run with the player's trust).
   */
  private assertPlayableStreams(playback: PppPlayback, peerId: string): PppPlayback {
    // Per-peer policy: only a peer the user explicitly marked `insecure` may hand us
    // a plaintext stream URL; every other peer keeps the https-only default.
    const policy = this.policyForPeer(peerId);
    const streams = playback.streams.filter((stream) => {
      const ok = isFetchableUrl(stream.url, policy);
      if (!ok) this.options.logger?.(`丢弃不可信的播放地址（${peerId}）`, stream.url);
      return ok;
    });
    if (!streams.length) {
      throw new PppError('UPSTREAM_CHANGED', `源 ${peerId} 没有可安全播放的地址`);
    }
    const out: PppPlayback = { streams };
    if (playback.durationSec) out.durationSec = playback.durationSec;
    return out;
  }

  async comments(
    mediaId: string,
    episodeId: string | undefined,
    options: { peerId: string; cursor?: string | null },
  ): Promise<PppPage<PppComment>> {
    const peer = this.getPeer(options.peerId);
    if (!peer.comments) throw new PppError('UNSUPPORTED', `源 ${peer.name} 不支持评论`);
    return this.execute(
      peer,
      'comments',
      () => peer.comments!(mediaId, episodeId, normalizeCursor(options.cursor ?? null)),
      { mediaId, episodeId, cursor: options.cursor ?? null },
    );
  }

  async endpoints(peerId: string): Promise<PppEndpoint[]> {
    return this.getPeer(peerId).endpoints ?? [];
  }

  setEndpoint(peerId: string, endpointId: string): void {
    const peer = this.getPeer(peerId);
    if (!peer.setEndpoint) throw new PppError('UNSUPPORTED', '该源没有线路概念');
    peer.setEndpoint(endpointId);
  }

  async resolveCover(peerId: string, image: PppImage | string | undefined): Promise<string | undefined> {
    const peer = this.getPeer(peerId);
    if (!peer.resolveCover) return typeof image === 'string' ? image : image?.url;
    return peer.resolveCover(image);
  }

  // ───────────────────────── resolve（§3.3 / §3.6） ─────────────────────────

  /**
   * Resolver（§3.6）：`ppp://` 地址 → 归一化 `streams[]`，只返回地址、不代拉媒体流。
   *
   * 步骤严格按 §3.3：归一化 → 找 peer（缺失 UNKNOWN_PEER）→ 停用/风险 PEER_DISABLED →
   * 熔断打开 PEER_NOT_LOADED → L0/L1 文档查找（ITEM_NOT_FOUND / EPISODE_NOT_FOUND）→
   * 调 `media.resolvePlayback`（透传 qn/token/lang）→ 出口策略过滤（allowHttp、回环/
   * 内网拒）→ 空则 NO_STREAMS。
   *
   * 失败以 `{ ok: false, error: { code, ... } }` 返回（§3.6「禁止抛业务异常」）；唯一
   * 抛出的异常是 `options.signal` 已中止时的 `CANCELLED`（§3.6 唯一例外）。
   * `token` 绝不写日志、绝不进缓存键、绝不回显在返回体 `uri` 中。
   */
  async resolve(input: ResolveInput, options: ResolveOptions = {}): Promise<ResolveResult> {
    const startedAt = this.now();
    if (options.signal?.aborted) throw new PppError('CANCELLED', '解析已被取消');
    const uri = typeof input === 'string' ? input : input?.uri;
    let plan: ResolvePlan;
    try {
      plan = buildResolvePlan(typeof uri === 'string' ? uri : '', [
        options,
        typeof input === 'object' && input ? input.overrides : undefined,
      ]);
    } catch (error) {
      // 解析期错误（INVALID_URI / BAD_PARAM）同样以失败信封返回，不抛业务异常。
      return resolveFailure(error, startedAt);
    }

    // 门禁必须先于缓存 / 合并判定（§3.3 步骤 5 末条）：注册表三态 + NC-17 字母（§7.1）
    // 在命中去重缓存之前就判完，禁止因缓存 / 合并而放宽。
    try {
      this.assertResolvable(plan);
    } catch (error) {
      return resolveFailure(error, startedAt, plan);
    }

    const dedupeMs = this.options.mediaDedupeMs ?? 30_000;
    if (options.bypassDedup === true) return this.runResolve(plan, options, startedAt);

    const cached = this.resolveCache.get(plan.cacheKey);
    if (cached) {
      if (startedAt - cached.at < dedupeMs) return cached.promise;
      this.resolveCache.delete(plan.cacheKey);
    }
    const promise = this.runResolve(plan, options, startedAt);
    this.resolveCache.set(plan.cacheKey, { at: startedAt, promise });
    const drop = () => {
      const current = this.resolveCache.get(plan.cacheKey);
      if (current && current.promise === promise) this.resolveCache.delete(plan.cacheKey);
    };
    // 失败结果不保留（去重只对成功结果生效）；CANCELLED 造成的 reject 同样清理。
    promise.then(
      (result) => {
        if (!result.ok) drop();
      },
      drop,
    );
    return promise;
  }

  private async runResolve(plan: ResolvePlan, options: ResolveOptions, startedAt: number): Promise<ResolveResult> {
    const deadline = options.deadline ?? startedAt + (options.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS);
    try {
      if (this.now() >= deadline) throw new PppError('TIMEOUT', '解析预算已耗尽');
      return await this.settleBudget(this.resolveCore(plan, options), deadline, options.signal);
    } catch (error) {
      // §3.6 唯一抛出的异常是 signal 中止的 CANCELLED；TIMEOUT 走失败信封（HTTP 504）。
      if (isPppError(error) && error.code === 'CANCELLED') throw error;
      return resolveFailure(error, startedAt, plan);
    }
  }

  /** 兜底硬超时 + 取消：主路径仍是把预算下发给插件（§5.8 / §6.5）。 */
  private async settleBudget<T>(work: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
    void work.catch(() => undefined); // race 落败方的迟到 reject 不得成为 unhandled
    let timer: ReturnType<typeof setTimeout> | undefined;
    let removeAbort: (() => void) | undefined;
    const guard: Promise<never>[] = [
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new PppError('TIMEOUT', '解析预算耗尽')),
          Math.max(0, deadline - this.now()),
        );
        (timer as unknown as { unref?: () => void }).unref?.();
      }),
    ];
    if (signal) {
      guard.push(
        new Promise<never>((_, reject) => {
          const fail = () => reject(new PppError('CANCELLED', '解析已被取消'));
          if (signal.aborted) {
            fail();
            return;
          }
          signal.addEventListener('abort', fail, { once: true });
          removeAbort = () => signal.removeEventListener('abort', fail);
        }),
      );
    }
    try {
      return await Promise.race([work, ...guard]);
    } finally {
      if (timer) clearTimeout(timer);
      removeAbort?.();
    }
  }

  private async resolveCore(plan: ResolvePlan, options: ResolveOptions): Promise<ResolveSuccess> {
    // ── 步骤 0：注册表匹配与三态（§3.3，确定性，禁止静默降级） ──
    const peer = this.assertResolvable(plan);

    // ── L0 文档 / L1 getDetail 查找（§3.3 步骤 2.1、3.2） ──
    let detail: PppDetail;
    try {
      detail = letterUrn(
        await this.execute(peer, 'detail', () => peer.detail!(plan.itemId), {
          itemId: plan.itemId,
          // §3.3 步骤 5：身份键去评级（Kevin 2026-12-05 裁定）
        }),
      );
    } catch (error) {
      throw mapResolveError(error, 'item');
    }

    const located = pickEpisode(plan, detail);

    // ── 解析：media.resolvePlayback（v0.3 扩展入参 qn/token/lang，§3.3 步骤 3.3） ──
    let playback: PppPlayback;
    try {
      playback = await this.execute(peer, 'media', () =>
        peer.playback!(plan.itemId, located.id, this.resolveCodecs(), {
          qn: plan.params.qn,
          token: plan.params.token,
          lang: plan.params.lang,
        }),
      );
    } catch (error) {
      throw mapResolveError(error, 'episode');
    }
    if (!playback?.streams?.length) {
      throw new PppError('UPSTREAM_CHANGED', `源 ${peer.id} 未返回可播放地址`, {
        detail: 'streams 为空或结构不符（§5.9 / §6.7）',
      });
    }

    // ── 出口策略（§7.5 / §3.6.3）：allowHttp 未打开时丢 http，回环/内网一律拒 ──
    const basePolicy = this.policyForPeer(peer.id);
    const policy: FetchPolicy = { ...basePolicy, allowHttp: options.allowHttp ?? basePolicy.allowHttp };
    const kept = playback.streams.filter((stream) => isFetchableUrl(stream.url, policy));
    if (!kept.length) {
      // 结构合法但被出口策略 / allowHttp 过滤干净 → NO_STREAMS（§3.7，不计熔断）
      throw new PppError('NO_STREAMS', '全部地址被出口策略 / allowHttp 过滤', {
        detail: `过滤前 ${playback.streams.length} 条，过滤后 0 条`,
      });
    }

    const streams = kept.map((stream, index) => toResolvedStream(stream, index, plan.params));
    const result: ResolveSuccess = {
      ok: true,
      uri: plan.uri,
      // 评级元数据照实交宿主（单一口径 `rate`；协议层不判门禁、不拦缓存）
      rate: plan.rate,
      mature: matureFromRate(plan.rate),
      peerId: peer.id,
      peerName: peer.name,
      itemId: plan.itemId,
      episodeId: located.id,
      level: peer.protocol === 'ppp-static' ? 'L0' : 'L1',
      item: detail,
      streams,
      ignoredParams: plan.ignoredParams,
      appliedParams: appliedParamsOf(plan.params),
      resolvedAt: this.now(),
    };
    const durationSec = playback.durationSec ?? located.episode?.durationSec;
    if (durationSec !== undefined) result.durationSec = durationSec;
    return result;
  }

  /**
   * §3.3 步骤 0 的**门禁**：注册表匹配（UNKNOWN_PEER）→ 停用 / 拉黑 / 成人（PEER_DISABLED）→
   * 熔断（PEER_NOT_LOADED）→ 能力（UPSTREAM_ERROR），确定性、禁止静默降级。
   *
   * - `resolve()` 在**命中去重缓存之前**先调一次（§3.3 步骤 5 末条：注册表状态不得因缓存 / 合并而放宽）；
   *   `resolveCore` 内再调一次（`bypassDedup` 路径同样要过门禁）。
   * - **Kevin 2026-12-05 裁定：地址里的评级字母不再在此拦人**——`u` / `v` / `w` / `x` 只是
   *   随结果如实上交的 `rate` / `mature` 元数据，成人门禁是播放器（LunaBox）的事；
   *   这里只看**注册表状态**（停用 / 拉黑 / 源自身登记为成人且成人开关未开）。
   */
  private assertResolvable(plan: ResolvePlan): PeerAdapter {
    const peer = this.lookupPeer(plan.peerId);
    if (!peer) {
      throw new PppError('UNKNOWN_PEER', `未注册的源：${plan.peerId}`, {
        detail: 'peerId 归一化后不在注册表（§3.3 步骤 0）',
      });
    }
    if (
      this.disabled.has(peer.id) ||
      peer.riskLevel === 'forbidden' ||
      (peer.riskLevel === 'gray' && !this.adultEnabled)
    ) {
      throw new PppError('PEER_DISABLED', `源 ${peer.name} 已停用或需要成人开关`, {
        detail: 'enabled=false / riskLevel=forbidden / 成人开关未开（§3.3 步骤 0）',
      });
    }
    if (this.breakerFor(peer.id, 'detail').state === 'open' || this.breakerFor(peer.id, 'media').state === 'open') {
      throw new PppError('PEER_NOT_LOADED', `源 ${peer.name} 未就绪（熔断打开）`, {
        detail: 'circuit-open（§3.7 PEER_NOT_LOADED）',
      });
    }
    if (!peer.has('detail') || !peer.has('media')) {
      throw new PppError('UPSTREAM_ERROR', `源 ${peer.name} 不支持 detail/media 能力`, {
        detail: 'capability-missing（映射见 §5.12 → §3.7）',
      });
    }
    return peer;
  }

  private lookupPeer(peerId: string): PeerAdapter | undefined {
    const direct = this.peers.get(peerId);
    if (direct) return direct;
    const alias = this.aliases.get(peerId);
    return alias ? this.peers.get(alias) : undefined;
  }

  resolveCodecs(): string[] {
    const value = this.options.codecs;
    if (typeof value === 'function') return value();
    return value ?? [];
  }

  breakerSnapshot(peerId: string, capability: Capability) {
    return this.breakers.get(`${peerId}:${capability}`)?.snapshot();
  }

  clearCache(): void {
    this.cache.clear();
  }
}

/** `detail` / `playback` 的寻址结果：**评级不参与任何键**（Kevin 2026-12-05 裁定）。 */
interface AddressTarget {
  peerId: string;
  itemId: string;
  episodeId?: string;
}

function addressOf(
  address: string | { peerId: string; itemId: string; episodeId?: string },
  withEpisode = false,
): AddressTarget {
  if (typeof address === 'string') {
    // v1.0：首段必须是条目字母（`a b e f i j m n q r u v`）；
    // 裸地址 `ppp://<peerId>/<itemId>` 与其它非法形态一律 INVALID_URI（无兼容层）。
    const parsed = parsePppUri(address);
    const target: AddressTarget = { peerId: parsed.peerId, itemId: parsed.itemId };
    if (withEpisode && parsed.episodeId !== undefined) target.episodeId = parsed.episodeId;
    return target;
  }
  if (!address || !address.peerId || !address.itemId) {
    throw new PppError('INVALID_ARGUMENT', '缺少 peerId / itemId');
  }
  // 对象入参没有地址、也就没有字母 → 不参与评级（键里没有任何评级分量）。
  return { ...address };
}

function parseJson(text: string, url: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new PppError('UPSTREAM_CHANGED', `清单不是合法 JSON：${url}`);
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(',')}}`;
}

function unproxyUrl(responseUrl: string, proxyBase: ProxyBase | undefined, originalUrl: string): string {
  // The dev proxy embeds the upstream in the path; fetch() cannot tell us where a
  // server-side redirect went, so relative URLs resolve against the original URL.
  if (responseUrl.includes('/ppp-proxy/') && /^https?:\/\//i.test(originalUrl)) return originalUrl;
  // A function proxyBase points at an arbitrary gateway (LunaBox's local Rust `/p?u=…&t=…`
  // route). The gateway follows upstream redirects server-side, so `response.url` is the
  // gateway URL — treating it as the final address would both resolve relative URLs against
  // `http://127.0.0.1` and trip assertNoSchemeDowngrade (https → the gateway's http).
  if (typeof proxyBase === 'function' && /^https?:\/\//i.test(originalUrl)) return originalUrl;
  return responseUrl || originalUrl;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 保留 peerId（单字母 a–z + 历史保留字 `add` / `import`）拒绝：注册表永不容纳它们（§2.4 规则 4 / §3.8 / PPP-A-12）。 */
function assertNotReservedPeerId(id: string, field: string): void {
  if (!isReservedPeerId(id)) return;
  const normalized = id.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  throw new PppError('INVALID_ARGUMENT', `保留 peerId「${normalized}」禁止注册（§2.4 规则 4 / §3.8）`, {
    detail: `${field}=${id} 归一化后为保留命名空间 ${normalized}（单字母 a–z 与 add / import 永不注册为普通 Peer）`,
  });
}

/** True only for a literal `http:` URL (plaintext egress → must be labelled). */
function isHttpUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim());
}

/**
 * Sampling caps for the L0 plaintext-content scan: an oversized source must never
 * stall a preview, so the walk stops at 500 items / 2000 urls (and returns on the
 * first hit). Anything beyond the sample is simply not looked at.
 */
const L0_SCAN_MAX_ITEMS = 500;
const L0_SCAN_MAX_URLS = 2000;
const L0_SCAN_MAX_DEPTH = 16;

/**
 * Content-level plaintext detection for an **L0 (`ppp-static`) document** whose URL may
 * well be https: `true` when any `urls[].url` starts with `http://` (item → playlists →
 * episodes → urls, item → episodes → urls, …) or when `next` resolves to an `http:`
 * document.
 *
 * Rationale: a fully https document whose playback addresses are `http://[2409:…]:6610/…`
 * is a plaintext source for the user — without this label the preview shows no warning,
 * the import succeeds, and playback later fails with `UPSTREAM_CHANGED: 没有可安全播放的
 * address` with no hint why.
 *
 * Scope and limits:
 * - only L0 documents are scanned (the whole document is already in hand at preview
 *   time); L1 plugin internals cannot be pre-inspected and stay user-confirmed;
 * - at most `L0_SCAN_MAX_ITEMS` items / `L0_SCAN_MAX_URLS` urls, early return on hit;
 * - it is a **label only**: it never widens the egress policy — the peer's own
 *   `insecure` flag still comes from the user's explicit `allowInsecure` confirmation
 *   at import time (`egressPolicy()` stays `{ allowHttp: false }` by default).
 */
function l0ContentInsecure(doc: StaticDocLike, docUrl: string): boolean {
  const next = typeof doc.next === 'string' ? doc.next.trim() : '';
  if (next && isHttpUrl(resolveUrl(next, docUrl))) return true;
  const state = { urls: 0 };
  const items = Array.isArray(doc.items) ? doc.items : [];
  for (let index = 0; index < items.length && index < L0_SCAN_MAX_ITEMS; index++) {
    if (scanForPlaintextUrl(items[index], state, 0)) return true;
  }
  return false;
}

/** Depth-first walk looking for any `urls` array that holds an `http://` entry. */
function scanForPlaintextUrl(node: unknown, state: { urls: number }, depth: number): boolean {
  if (depth > L0_SCAN_MAX_DEPTH) return false;
  if (Array.isArray(node)) {
    for (const entry of node) {
      if (scanForPlaintextUrl(entry, state, depth + 1)) return true;
    }
    return false;
  }
  if (!node || typeof node !== 'object') return false;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'urls' && Array.isArray(value)) {
      for (const entry of value) {
        if (state.urls >= L0_SCAN_MAX_URLS) return false;
        state.urls += 1;
        // `urls` entries are either `{ url }` objects or bare strings (normalizeStreams).
        const url =
          typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object'
              ? (entry as { url?: unknown }).url
              : undefined;
        if (typeof url === 'string' && isHttpUrl(url)) return true;
      }
      continue;
    }
    if (scanForPlaintextUrl(value, state, depth + 1)) return true;
  }
  return false;
}

/** L0 search scope: the UI must be able to say "仅已加载前 N 条". */
function localSearchScope(peers: PeerAdapter[]): { scanned?: number; truncated?: boolean } {
  let scanned = 0;
  let truncated = false;
  let any = false;
  for (const peer of peers) {
    if (peer.localSearch !== true) continue;
    const candidate = peer as { loadedCount?: number; loadTruncated?: boolean };
    if (typeof candidate.loadedCount === 'number') {
      any = true;
      scanned += candidate.loadedCount;
    }
    if (candidate.loadTruncated === true) truncated = true;
  }
  if (!any) return {};
  return truncated ? { scanned, truncated: true } : { scanned };
}


// ───────────────────── resolve helpers（§3.1–§3.3 / §3.6–§3.7） ─────────────────────

/** 一次解析的确定性计划：地址解析 + 覆盖参数合并后的唯一事实来源。 */
interface ResolvePlan {
  peerId: string;
  itemId: string;
  /** 来自 `#fragment` 或 `ep`（二者互斥）；未给出时按 §3.2 规则 4 回退 */
  episodeId?: string;
  /** known params only（qn/lang/ep/token/h.*），token 仅用于透传给插件 */
  params: Record<string, string>;
  ignoredParams: string[];
  /** token-stripped 规范地址，用于回显（§3.3 步骤 5 / §3.6） */
  uri: string;
  /** 身份键 = `addressIdentity`：排除 token 与 h.* 的值，**评级字母 / 评级类一个字都不进键** */
  cacheKey: string;
  /** 首段条目字母（12 个之一）——单一口径，随结果如实交给宿主，不参与键、不在此门禁 */
  rate: string;
}

/**
 * §3.1 / §3.2 解析 + §3.6 参数合并（`overrides` 优先级高于 URI query）。
 * @throws PppError INVALID_URI / BAD_PARAM（由 parsePppUri 与参数校验抛出）
 */
function buildResolvePlan(uri: string, sources: Array<ResolveParamOverrides | undefined>): ResolvePlan {
  const parsed = parsePppUri(uri);
  // parsePppUri 已保证 `#` 只会作为 fragment 起点出现（query 内的 `#` 已判非法）。
  const hasFragment = uri.indexOf('#') >= 0;
  const params: Record<string, string> = { ...parsed.params };
  const ignoredParams = [...parsed.ignoredParams];
  for (const source of sources) {
    if (!source) continue;
    if (source.qn !== undefined) applyPppParam(params, ignoredParams, 'qn', source.qn);
    if (source.lang !== undefined) applyPppParam(params, ignoredParams, 'lang', source.lang);
    if (source.ep !== undefined) applyPppParam(params, ignoredParams, 'ep', source.ep);
    if (source.token !== undefined) applyPppParam(params, ignoredParams, 'token', source.token);
    if (source.h) {
      for (const [rawName, value] of Object.entries(source.h)) {
        const name = rawName.startsWith('h.') ? rawName : `h.${rawName}`;
        applyPppParam(params, ignoredParams, name, String(value));
      }
    }
  }
  if (hasFragment && params.ep !== undefined) {
    // §3.1 / §3.2：`#fragment` 与 `ep` 二选一，合并结果同现 → INVALID_URI
    throw new PppError('INVALID_URI', '地址语法非法：#fragment 与 ?ep= 同时出现（二选一）', {
      detail: '#fragment 与 ?ep= 同时出现（二选一）',
    });
  }
  let episodeId: string | undefined;
  if (hasFragment) episodeId = parsed.episodeId;
  else if (params.ep !== undefined && params.ep !== '') episodeId = params.ep;

  const normalized = normalizePppUri({
    peerId: parsed.peerId,
    itemId: parsed.itemId,
    episodeId,
    params,
    ignoredParams,
    // v1.0：字母随地址进入规范回显（`rate`）；身份键去评级（§3.3 步骤 5 / Kevin 2026-12-05）
    rate: parsed.rate,
  });
  const plan: ResolvePlan = {
    peerId: parsed.peerId,
    itemId: parsed.itemId,
    params,
    ignoredParams,
    uri: normalized.uri,
    cacheKey: normalized.cacheKey,
    rate: parsed.rate,
  };
  if (episodeId !== undefined) plan.episodeId = episodeId;
  return plan;
}

/** §3.2 规则 3/4 + §3.3 步骤 2.2：大小写敏感匹配，回退 entryEpisodeId → 首集。 */
function pickEpisode(plan: ResolvePlan, detail: PppDetail): { id: string; episode?: PppEpisode } {
  const episodes: PppEpisode[] = [];
  for (const playlist of detail.playlists ?? []) {
    for (const episode of playlist.episodes ?? []) episodes.push(episode);
  }
  const find = (id: string) => episodes.find((entry) => entry.id === id);
  if (plan.episodeId !== undefined) {
    const hit = find(plan.episodeId);
    if (!hit) {
      throw new PppError('EPISODE_NOT_FOUND', `分集 ${plan.episodeId} 不存在`, {
        detail: 'episodeId 不在 playlists[].episodes[]（大小写敏感）',
      });
    }
    return { id: hit.id, episode: hit };
  }
  for (const candidate of [detail.entryEpisodeId, episodes[0]?.id]) {
    if (!candidate) continue;
    const hit = find(candidate);
    if (hit) return { id: hit.id, episode: hit };
  }
  throw new PppError('EPISODE_NOT_FOUND', '该条目取不到分集', {
    detail: '§3.2 规则 4 回退（entryEpisodeId → 首集）失败',
  });
}

/** §5.12 分类 → §3.7 解析错误码（PPP-A-09：禁止返回未枚举码）。 */
function toResolveCode(code: string | undefined, context: 'item' | 'episode' | 'other'): ResolveErrorCode {
  if (code && isResolveErrorCode(code)) return code;
  switch (code) {
    case 'NOT_FOUND':
      return context === 'episode' ? 'EPISODE_NOT_FOUND' : 'ITEM_NOT_FOUND';
    case 'INVALID_ARGUMENT':
      // 父类是 INVALID_ARGUMENT（调用方错误，不重试、不计熔断），细分回 INVALID_URI。
      return 'INVALID_URI';
    case 'AUTH_EXPIRED':
    case 'CONTENT_LOCKED':
      return 'AUTH_REQUIRED';
    default:
      // 未知 / UNSUPPORTED / NETWORK → UPSTREAM_ERROR（§5.12 未知码分类）。
      return 'UPSTREAM_ERROR';
  }
}

/** 插件 / 适配层错误 → §3.7 码；CANCELLED / TIMEOUT 原样上抛（§5.12 硬规则）。 */
function mapResolveError(error: unknown, context: 'item' | 'episode'): unknown {
  if (isControlError(error)) return error;
  const code = isPppError(error) ? (error.code as string) : undefined;
  const mapped = toResolveCode(code, context);
  if (isPppError(error) && error.code === mapped) return error;
  const message = error instanceof Error ? error.message : String(error);
  const detail = isPppError(error) ? error.detail : undefined;
  return new PppError(mapped, message, detail !== undefined ? { detail } : undefined);
}

/** §3.6：失败必须以 `{ ok:false, error:{code,…} }` 返回；`streams` 恒为 `[]`。 */
function resolveFailure(error: unknown, resolvedAt: number, plan?: ResolvePlan): ResolveFailure {
  const code = toResolveCode(isPppError(error) ? (error.code as string) : undefined, 'other');
  const message = error instanceof Error ? error.message : String(error);
  const failure: ResolveFailure = {
    ok: false,
    error: { code, message },
    streams: [],
    ignoredParams: plan?.ignoredParams ?? [],
    resolvedAt,
  };
  const detail = isPppError(error) ? error.detail : undefined;
  if (detail !== undefined) failure.error.detail = detail;
  if (plan) {
    failure.uri = plan.uri;
    // 评级元数据照实交宿主（地址已解析就带上，失败也不吞）
    failure.rate = plan.rate;
    failure.mature = matureFromRate(plan.rate);
    failure.peerId = plan.peerId;
    failure.itemId = plan.itemId;
    if (plan.episodeId !== undefined) failure.episodeId = plan.episodeId;
  }
  return failure;
}

/** §3.3 步骤 1：归一化为对外 `streams[]` 形状（协议由 scheme 推导，首条为默认）。 */
function toResolvedStream(stream: PppStream, index: number, params: Record<string, string>): ResolvedStream {
  const resolved: ResolvedStream = {
    url: stream.url,
    format: stream.format || inferFormat(stream.url),
    isDefault: index === 0,
  };
  const protocol = stream.url.startsWith('https:') ? 'https' : stream.url.startsWith('http:') ? 'http' : undefined;
  if (protocol) resolved.protocol = protocol;
  // 白名单 h.* 参数（§3.2）随地址下发；来源声明的 headers 优先（「必须附带」）。
  const headers: Record<string, string> = {};
  if (params['h.referer']) headers.Referer = params['h.referer'];
  if (params['h.origin']) headers.Origin = params['h.origin'];
  if (params['h.user-agent']) headers['User-Agent'] = params['h.user-agent'];
  if (stream.headers) Object.assign(headers, stream.headers);
  if (Object.keys(headers).length) resolved.headers = headers;
  if (stream.label) resolved.label = stream.label;
  const quality = (stream as PppStream & { quality?: unknown }).quality;
  if (typeof quality === 'string' && quality) resolved.quality = quality;
  return resolved;
}

/** §3.6 `appliedParams`：已应用参数（qn/lang/ep/h.*），**不含 token 明文**。 */
function appliedParamsOf(params: Record<string, string>): ResolveSuccess['appliedParams'] {
  const applied: ResolveSuccess['appliedParams'] = {};
  if (params.qn !== undefined) applied.qn = params.qn;
  if (params.lang !== undefined) applied.lang = params.lang;
  if (params.ep !== undefined) applied.ep = params.ep;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(params)) {
    if (name.startsWith('h.')) headers[name.slice(2)] = value;
  }
  if (Object.keys(headers).length) applied.h = headers;
  return applied;
}

export { parseManifest, parseStaticDoc, isStaticDoc, resolveUrl, CROSS_PEER_CAPABILITIES };
