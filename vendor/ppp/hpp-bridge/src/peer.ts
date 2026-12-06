import {
  DEFAULT_TIMEOUTS,
  PppError,
  normalizeCategory,
  normalizeComment,
  normalizeDetail,
  normalizeItem,
  normalizePage,
  normalizeSection,
  normalizeStreams,
  type Capability,
  type PppCategory,
  type PppComment,
  type PppDetail,
  type PppEndpoint,
  type PppImage,
  type PppItem,
  type PppPage,
  type PppPlayback,
  type PppSection,
  type PeerAdapter,
  type RiskLevel,
} from '@ppp/core';
import { createCoverResolver, type CoverResolver } from './cover.js';
import { type Hg, type HgHostOptions } from './host.js';
import { type HppCapabilities, type HppContext, type HppMeta } from './loader.js';
import { createPluginEngine, type IsolationMode } from './sandbox.js';

export interface CreateHppPeerOptions {
  /** plugin source text (already fetched) */
  source: string;
  /** URL the source came from (relative URL resolution / fallback origin) */
  url?: string;
  riskLevel?: RiskLevel;
  priority?: number;
  declaredTtlSec?: number;
  host?: HgHostOptions;
  /** L1 isolation; browser default is 'worker', Node default is 'none' */
  isolation?: IsolationMode;
  /** manifest entry.version — must match the plugin's own meta.version */
  expectedVersion?: string;
  logger?: (message: string, detail?: unknown) => void;
  timeouts?: Partial<Record<Capability, number>>;
  /** codec preference injected by the player, e.g. ['hevc','h264'] */
  codecs?: string[] | (() => string[]);
  now?: () => number;
  /** watchdog grace on top of ctx.deadline: the plugin gets a chance to degrade first */
  watchdogGraceMs?: number;
  endpointTimeoutMs?: number;
  /**
   * per-source plaintext opt-in (explicit user confirmation): this peer's own egress
   * (`hg.http.fetch`, covers) may use `http:`. The policy object passed in `host` must
   * already carry `allowHttp`; this flag only marks the adapter for the UI.
   */
  insecure?: boolean;
}

export interface HppPeer extends PeerAdapter {
  readonly meta: HppMeta;
  readonly capabilities: HppCapabilities;
  readonly hg: Hg;
  /** 'worker' = plugin runs in its own realm; 'none' = same-realm (Node/tests/native) */
  readonly isolation: IsolationMode;
  listEndpoints(refresh?: boolean): Promise<PppEndpoint[]>;
  resolveCover(image: PppImage | string | undefined): Promise<string | undefined>;
}

let requestCounter = 0;

export async function createHppPeer(options: CreateHppPeerOptions): Promise<HppPeer> {
  const now = options.now ?? (() => Date.now());
  // defaultHeaders are filled in after the plugin loads; createHgHost reads this object
  // on every request, so an in-place merge is enough.
  const defaultHeaders: Record<string, string> = { ...(options.host?.defaultHeaders ?? {}) };
  const engine = await createPluginEngine({
    source: options.source,
    url: options.url,
    isolation: options.isolation,
    host: { ...options.host, defaultHeaders, now },
    logger: options.logger,
  });
  const meta = engine.meta;
  if (options.expectedVersion && meta.version && options.expectedVersion !== meta.version) {
    throw new PppError(
      'UNSUPPORTED',
      `清单 version（${options.expectedVersion}）与插件 meta.version（${meta.version}）不一致：请同步两处后再导入 ${meta.id}`,
    );
  }
  Object.assign(defaultHeaders, { ...(meta.defaultHeaders ?? {}), ...(options.host?.defaultHeaders ?? {}) });
  const riskLevel: RiskLevel = meta.mature === true ? 'gray' : options.riskLevel ?? 'safe';
  const timeoutFor = (capability: Capability): number =>
    options.timeouts?.[capability] ?? DEFAULT_TIMEOUTS[capability];
  const watchdogGraceMs = options.watchdogGraceMs ?? 250;

  // Cover bytes always leave through the main-thread host (never through the plugin shim).
  const hg = engine.hostHg;
  const capabilities = engine.capabilities;
  let endpoints: PppEndpoint[] = [];

  const baseUrl = options.url ? safeOrigin(options.url) : undefined;
  const cover: CoverResolver = createCoverResolver({
    baseUrl,
    fetchBytes: async (url, headers) => {
      const response = await hg.http.fetch({
        url,
        headers: { ...(meta.defaultHeaders ?? {}), ...(headers ?? {}) },
        responseType: 'arrayBuffer',
        credentials: 'omit',
      });
      if (!response.ok) throw new PppError('UPSTREAM_ERROR', `封面下载失败：HTTP ${response.status}`, { status: response.status });
      return response.data as ArrayBuffer;
    },
  });

  async function runCall<T>(capability: Capability, fn: (ctx: HppContext) => Promise<T>, deadlineOverride?: number): Promise<T> {
    const capabilitiesTimeout = deadlineOverride ?? timeoutFor(capability);
    const deadline = now() + capabilitiesTimeout;
    const controller = new AbortController();
    const ctx: HppContext = {
      requestId: `ppp-${++requestCounter}`,
      deadline,
      signal: controller.signal,
    };
    let onAbort: (() => void) | undefined;
    const abortRace = new Promise<never>((_, reject) => {
      onAbort = () => reject(new PppError('TIMEOUT', `${capability} 超出 ${capabilitiesTimeout}ms 预算`));
      controller.signal.addEventListener('abort', onAbort);
    });
    const watchdog = setTimeout(
      () => controller.abort(),
      Math.max(0, deadline - now()) + watchdogGraceMs,
    );
    try {
      return await Promise.race([fn(ctx), abortRace]);
    } finally {
      clearTimeout(watchdog);
      if (onAbort) controller.signal.removeEventListener('abort', onAbort);
    }
  }

  const currentEndpoint = (): PppEndpoint | null => {
    if (hg.endpoint.current) return hg.endpoint.current;
    return endpoints[0] ?? null;
  };
  const applyEndpoint = () => {
    const endpoint = currentEndpoint();
    if (endpoint) engine.setEndpoint(endpoint);
  };

  async function loadEndpoints(refresh: boolean): Promise<PppEndpoint[]> {
    if (!capabilities.endpoints?.list) {
      endpoints = [{ id: 'main', url: baseUrl ?? '', label: '默认线路' }];
      applyEndpoint();
      return endpoints;
    }
    applyEndpoint();
    const list = await runCall('endpoints', (ctx) => capabilities.endpoints!.list({ refresh }, ctx), options.endpointTimeoutMs ?? 5000);
    if (Array.isArray(list)) {
      const normalized = list
        .filter((entry: any) => entry && typeof entry.url === 'string')
        .map((entry: any, index: number) => ({
          id: typeof entry.id === 'string' ? entry.id : `endpoint-${index}`,
          url: entry.url,
          label: typeof entry.label === 'string' ? entry.label : entry.url,
        }));
      if (normalized.length) endpoints = normalized;
    }
    // HPP requires endpoints.list to stay non-empty even offline; this is the last resort.
    if (!endpoints.length) endpoints = [{ id: 'main', url: baseUrl ?? '', label: '默认线路' }];
    applyEndpoint();
    return endpoints;
  }

  // Import must not fail just because the network is down: the plugin has its own
  // fixed-main fallback, and a caller can retry endpoints when needed.
  try {
    await loadEndpoints(false);
  } catch {
    endpoints = [{ id: 'main', url: baseUrl ?? '', label: '默认线路' }];
  }

  const mapItem = (raw: unknown): PppItem | null => normalizeItem(raw, { peerId: meta.id, riskLevel });

  const peer: HppPeer = {
    id: meta.id,
    name: meta.name,
    protocol: 'hpp',
    riskLevel,
    priority: options.priority ?? 50,
    insecure: options.insecure === true,
    declaredTtlSec:
      options.declaredTtlSec ??
      (typeof meta.viewTtlSec === 'number' ? meta.viewTtlSec : undefined) ??
      (typeof meta.cacheTtlSec === 'number' ? meta.cacheTtlSec : undefined),
    get endpoints() {
      return endpoints;
    },
    meta,
    capabilities,
    hg,
    isolation: engine.isolation,
    has(capability) {
      if (capability === 'endpoints') return !!capabilities.endpoints?.list;
      if (capability === 'home') return !!capabilities.home?.getSections;
      if (capability === 'feed') return !!capabilities.feed?.list;
      if (capability === 'catalog') return !!capabilities.catalog?.getCategories && !!capabilities.catalog.list;
      if (capability === 'search') return !!capabilities.search?.search;
      if (capability === 'detail') return !!capabilities.media?.getDetail;
      if (capability === 'media') return !!capabilities.media?.resolvePlayback;
      if (capability === 'comments') return !!capabilities.comments?.list;
      return false;
    },
    async listEndpoints(refresh = false) {
      return loadEndpoints(refresh);
    },
    async home(): Promise<PppSection[]> {
      if (!capabilities.home?.getSections) throw new PppError('UNSUPPORTED', '插件不支持首页');
      const data = await runCall('home', (ctx) => capabilities.home!.getSections({}, ctx));
      const list = Array.isArray(data?.items) ? data.items : [];
      return list
        .map((raw: unknown) => normalizeSection(raw, mapItem))
        .filter((section: PppSection | null): section is PppSection => section !== null);
    },
    async listSection(sectionId, cursor): Promise<PppPage<PppItem>> {
      if (!capabilities.home?.listSection) throw new PppError('UNSUPPORTED', '插件不支持分区翻页');
      const data = await runCall('home', (ctx) => capabilities.home!.listSection({ sectionId, cursor }, ctx));
      return normalizePage(data, mapItem);
    },
    async feed(cursor): Promise<PppPage<PppItem>> {
      if (!capabilities.feed?.list) throw new PppError('UNSUPPORTED', '插件不支持信息流');
      const data = await runCall('feed', (ctx) => capabilities.feed!.list({ cursor }, ctx));
      return normalizePage(data, mapItem);
    },
    async categories(): Promise<PppCategory[]> {
      if (!capabilities.catalog?.getCategories) throw new PppError('UNSUPPORTED', '插件不支持分类');
      const data = await runCall('catalog', (ctx) => capabilities.catalog!.getCategories({}, ctx));
      const list = Array.isArray(data) ? data : [];
      return list
        .map((raw: unknown) => normalizeCategory(raw))
        .filter((category: PppCategory | null): category is PppCategory => category !== null);
    },
    async catalog(categoryId, sort, cursor): Promise<PppPage<PppItem>> {
      if (!capabilities.catalog?.list) throw new PppError('UNSUPPORTED', '插件不支持分类列表');
      const data = await runCall('catalog', (ctx) => capabilities.catalog!.list({ categoryId, sort, cursor }, ctx));
      return normalizePage(data, mapItem);
    },
    async search(query, cursor): Promise<PppPage<PppItem>> {
      if (!capabilities.search?.search) throw new PppError('UNSUPPORTED', '插件不支持搜索');
      const data = await runCall('search', (ctx) => capabilities.search!.search({ query, cursor }, ctx));
      return normalizePage(data, mapItem);
    },
    async detail(itemId): Promise<PppDetail> {
      if (!capabilities.media?.getDetail) throw new PppError('UNSUPPORTED', '插件不支持详情');
      const data = await runCall('detail', (ctx) => capabilities.media!.getDetail({ id: String(itemId) }, ctx));
      const detail = normalizeDetail(data, { peerId: meta.id, riskLevel });
      if (!detail) throw new PppError('UPSTREAM_CHANGED', '详情结构无法归一化');
      return detail;
    },
    async playback(itemId, episodeId, codecs): Promise<PppPlayback> {
      if (!capabilities.media?.resolvePlayback) throw new PppError('UNSUPPORTED', '插件不支持播放解析');
      const preference = codecs ?? (typeof options.codecs === 'function' ? options.codecs() : options.codecs) ?? [];
      const data = await runCall('media', (ctx) =>
        capabilities.media!.resolvePlayback({ mediaId: String(itemId), episodeId: String(episodeId), codecs: preference }, ctx),
      );
      const streams = normalizeStreams(data?.streams);
      if (!streams.length) throw new PppError('UPSTREAM_CHANGED', '插件未返回可播放地址');
      const playback: PppPlayback = { streams };
      const duration = Number(data?.durationSec);
      if (Number.isFinite(duration) && duration > 0) playback.durationSec = duration;
      return playback;
    },
    async comments(mediaId, episodeId, cursor): Promise<PppPage<PppComment>> {
      if (!capabilities.comments?.list) throw new PppError('UNSUPPORTED', '插件不支持评论');
      const target = { kind: 'media', mediaId: String(mediaId), episodeId };
      const data = await runCall('comments', (ctx) => capabilities.comments!.list({ target, cursor }, ctx));
      return normalizePage(data, normalizeComment);
    },
    resolveCover(image) {
      return cover.resolve(image);
    },
    setEndpoint(endpointId) {
      const endpoint = endpoints.find((entry) => entry.id === endpointId);
      if (!endpoint) throw new PppError('NOT_FOUND', `未知线路 ${endpointId}`);
      engine.setEndpoint(endpoint);
    },
    dispose() {
      cover.clear();
      engine.dispose();
    },
  };

  return peer;
}

function safeOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}
