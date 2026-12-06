import { CROSS_PEER_CAPABILITIES, type Capability, type FetchPolicy, type PppCategory, type PppComment, type PppDetail, type PppEndpoint, type PppImage, type PppItem, type PppPage, type PppPlayback, type PppSection, type PeerAdapter, type Protocol, type ResolveErrorCode, type RiskLevel } from '@ppp/core';
import { type HgStorageBackend, type ProxyBase } from '@ppp/hpp-bridge';
import { type BreakerOptions } from './breaker.js';
import { isStaticDoc, parseManifest, parseStaticDoc, resolveUrl } from './manifest.js';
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
export type ResolveInput = string | {
    uri: string;
    overrides?: ResolveParamOverrides;
};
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
    appliedParams: {
        qn?: string;
        lang?: string;
        ep?: string;
        h?: Record<string, string>;
    };
}
export interface ResolveFailure extends ResolveResultBase {
    ok: false;
    /** `code` 必须取自 §3.7 枚举（PPP-A-09） */
    error: {
        code: ResolveErrorCode;
        message: string;
        detail?: string;
    };
}
export type ResolveResult = ResolveSuccess | ResolveFailure;
export declare class PppRuntime {
    private readonly options;
    private readonly now;
    private readonly peers;
    private readonly aliases;
    private readonly breakers;
    private readonly cache;
    private readonly mediaCache;
    private readonly sourceCache;
    private readonly docCache;
    /**
     * 文档声明的镜像表（`mirrors`，§2.2 / §4.2），按请求地址与最终地址记忆。
     * 网络失败时文档本身拿不到，只能靠此前成功拉取时学到的这一份来重试（§3.3：
     * 「镜像列表取自该源最近一次成功获取的文档」）。
     */
    private readonly mirrorCache;
    private readonly previews;
    private readonly disabled;
    /**
     * §3.3 步骤 5：≤30s 的同 `(peerId, itemId, episodeId, qn, lang)` 去重与进行中合并。
     * **键必须排除 `token` 与 `h.*` 的值**；解析结果禁止落视图缓存（§6.4）。
     */
    private readonly resolveCache;
    private adultEnabled;
    constructor(options?: PppRuntimeOptions);
    setAdultEnabled(enabled: boolean): void;
    get adultMode(): boolean;
    listPeers(): PeerAdapter[];
    getPeer(peerId: string): PeerAdapter;
    /** Tests and embedders may register a pre-built adapter. */
    registerPeer(peer: PeerAdapter, alias?: string): void;
    /** Enable a user source after its explicit confirmation (spec §7.2). */
    enablePeer(peerId: string): void;
    disablePeer(peerId: string): void;
    isPeerEnabled(peerId: string): boolean;
    /** Effective L1 isolation: 'worker' in browsers, 'none' in Node / native shells. */
    get isolationMode(): 'none' | 'worker';
    removePeer(peerId: string): void;
    fetchText(url: string, policy?: FetchPolicy): Promise<{
        text: string;
        finalUrl: string;
    }>;
    /** Relative URLs are only meaningful in a browser; same-origin assets are trusted. */
    private resolveTarget;
    /**
     * Base egress policy for this runtime. `insecure` is the **per-source** plaintext
     * opt-in: it only adds `allowHttp` for that one source's requests and never touches
     * `allowPrivateHosts` (loopback / intranet stay rejected) nor the downgrade check.
     */
    egressPolicy(insecure?: boolean): FetchPolicy;
    /** Policy for one peer's own egress: only a peer explicitly marked `insecure` gets http. */
    private policyForPeer;
    private getPluginSource;
    private getStaticDoc;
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
    private fetchDocument;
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
    preview(url: string, options?: PreviewOptions): Promise<SourcePreview>;
    import(previewOrUrl: SourcePreview | string, selectedIds?: string[], options?: ImportOptions): Promise<PeerAdapter[]>;
    private createHpp;
    private createStatic;
    private breakerFor;
    private eligiblePeers;
    private cacheKey;
    private execute;
    private dispatchQuery;
    home(options?: {
        peerId?: string;
    }): Promise<HomeResult>;
    listSection(sectionId: string, cursor?: string | null, options?: {
        peerId?: string;
    }): Promise<CatalogResult>;
    feed(cursor?: string | null, options?: {
        peerId?: string;
    }): Promise<CatalogResult>;
    categories(options?: {
        peerId?: string;
    }): Promise<{
        peerId: string;
        categories: PppCategory[];
    }>;
    catalog(params?: {
        categoryId?: string;
        sort?: string;
        cursor?: string | null;
        peerId?: string;
    }): Promise<CatalogResult>;
    search(query: string, options?: {
        peerId?: string;
        cursor?: string | null;
    }): Promise<SearchResult>;
    /** Strictly peer-bound: item ids are only unique inside their peer. */
    detail(address: string | {
        peerId: string;
        itemId: string;
    }): Promise<PppDetail>;
    /** Strictly peer-bound; never retried on another peer. */
    playback(address: string | {
        peerId: string;
        itemId: string;
        episodeId?: string;
    }): Promise<PppPlayback>;
    /**
     * Last gate before a stream URL reaches the player: a source must not be able to hand
     * us `file:` / `javascript:` / intranet URLs (they would run with the player's trust).
     */
    private assertPlayableStreams;
    comments(mediaId: string, episodeId: string | undefined, options: {
        peerId: string;
        cursor?: string | null;
    }): Promise<PppPage<PppComment>>;
    endpoints(peerId: string): Promise<PppEndpoint[]>;
    setEndpoint(peerId: string, endpointId: string): void;
    resolveCover(peerId: string, image: PppImage | string | undefined): Promise<string | undefined>;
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
    resolve(input: ResolveInput, options?: ResolveOptions): Promise<ResolveResult>;
    private runResolve;
    /** 兜底硬超时 + 取消：主路径仍是把预算下发给插件（§5.8 / §6.5）。 */
    private settleBudget;
    private resolveCore;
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
    private assertResolvable;
    private lookupPeer;
    resolveCodecs(): string[];
    breakerSnapshot(peerId: string, capability: Capability): {
        state: import("./breaker.js").BreakerState;
        failures: number;
        cooldownMs: number;
        retryAt: number | null;
    } | undefined;
    clearCache(): void;
}
export { parseManifest, parseStaticDoc, isStaticDoc, resolveUrl, CROSS_PEER_CAPABILITIES };
//# sourceMappingURL=runtime.d.ts.map