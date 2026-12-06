import { PppError } from '@ppp/core';

export interface HppMeta {
  id: string;
  name: string;
  version: string;
  protocol?: number;
  kind?: string;
  mature?: boolean;
  description?: string;
  defaultHeaders?: Record<string, string>;
  /** optional per-plugin view TTL; the Runtime caps its own cache to this (PPP extension) */
  viewTtlSec?: number;
  /** legacy alias of viewTtlSec used by early HPP plugins */
  cacheTtlSec?: number;
}

export interface HppCapabilities {
  endpoints?: { list(params: { refresh?: boolean }, ctx: HppContext): Promise<any> };
  home?: {
    getSections(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    listSection(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
  };
  feed?: { list(params: Record<string, unknown>, ctx: HppContext): Promise<any> };
  catalog?: {
    getCategories(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    list(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
  };
  search?: { search(params: Record<string, unknown>, ctx: HppContext): Promise<any> };
  media?: {
    getDetail(params: { id: string }, ctx: HppContext): Promise<any>;
    resolvePlayback(
      params: { mediaId: string; episodeId: string; codecs?: string[] },
      ctx: HppContext,
    ): Promise<any>;
  };
  comments?: { list(params: Record<string, unknown>, ctx: HppContext): Promise<any> };
}

export interface HppContext {
  requestId: string;
  /** absolute timestamp (ms) or null when the host does not enforce a deadline */
  deadline: number | null;
  signal: AbortSignal;
}

export interface HppModule {
  meta: HppMeta;
  default: (hg: any) => HppCapabilities;
}

export interface LoadPluginOptions {
  /** URL the source was fetched from; used to resolve relative plugin URLs */
  url?: string;
  /** module cache namespace, defaults to a hash of the source */
  cacheKey?: string;
  /** diagnostics sink (missing meta.protocol, etc.) */
  warn?: (message: string) => void;
}

const moduleCache = new Map<string, Promise<HppModule>>();

function hashSource(source: string): string {
  let hash = 5381;
  for (let i = 0; i < source.length; i++) hash = ((hash << 5) + hash + source.charCodeAt(i)) >>> 0;
  return `src-${source.length}-${hash.toString(36)}`;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

/**
 * meta.protocol gate (spec §5.2): `1` is the only supported HPP protocol. A missing
 * field is legacy HPP and is accepted with a warning; anything else is refused.
 */
function assertPluginProtocol(meta: HppMeta, origin: string, warn?: (message: string) => void): void {
  const protocol = (meta as { protocol?: unknown }).protocol;
  if (protocol === undefined || protocol === null) {
    warn?.(`${origin}: meta.protocol 缺省，按 HPP 1.0 处理（建议插件补 protocol: 1）`);
    return;
  }
  if (protocol !== 1) {
    throw new PppError('UNSUPPORTED', `${origin}: 不支持的插件协议 meta.protocol=${String(protocol)}（本版仅接受 1）`);
  }
}

function assertPluginModule(mod: unknown, origin: string, warn?: (message: string) => void): HppModule {
  const candidate = mod as Partial<HppModule>;
  if (!candidate || typeof candidate !== 'object') throw new PppError('UNSUPPORTED', `${origin}: 不是 ES 模块`);
  if (!candidate.default || typeof candidate.default !== 'function') {
    throw new PppError('UNSUPPORTED', `${origin}: 缺少 export default 工厂函数`);
  }
  const meta = candidate.meta;
  if (!meta || typeof meta.id !== 'string' || typeof meta.name !== 'string') {
    throw new PppError('UNSUPPORTED', `${origin}: 缺少 meta.id / meta.name`);
  }
  assertPluginProtocol(meta, origin, warn);
  return candidate as HppModule;
}

/**
 * Load an HPP plugin from its source text. The plugin is a single-file ESM with zero
 * imports, so a data: URL (Node) or blob: URL (browser) import is enough — no bundler.
 */
export async function loadPluginFromSource(source: string, options: LoadPluginOptions = {}): Promise<HppModule> {
  if (typeof source !== 'string' || !source.trim()) {
    throw new PppError('INVALID_ARGUMENT', '插件源码为空');
  }
  const key = options.cacheKey ?? hashSource(source);
  const cached = moduleCache.get(key);
  if (cached) return cached;

  const promise = (async () => {
    let mod: unknown;
    if (isBrowser()) {
      const blob = new Blob([source], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        mod = await import(/* @vite-ignore */ url);
      } finally {
        URL.revokeObjectURL(url);
      }
    } else {
      const encoded = Buffer.from(source, 'utf8').toString('base64');
      mod = await import(/* @vite-ignore */ `data:text/javascript;base64,${encoded}`);
    }
    return assertPluginModule(mod, options.url ?? key, options.warn);
  })();

  moduleCache.set(key, promise);
  promise.catch(() => moduleCache.delete(key));
  return promise;
}

export async function loadPluginFromUrl(
  url: string,
  options: { fetchImpl?: typeof fetch; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<HppModule> {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const response = await fetchImpl(url, { headers: options.headers, signal: options.signal });
  if (!response.ok) throw new PppError('NOT_FOUND', `插件源码下载失败：HTTP ${response.status}`, { status: response.status });
  const source = await response.text();
  return loadPluginFromSource(source, { url, cacheKey: `url:${url}` });
}

export function clearPluginModuleCache(): void {
  moduleCache.clear();
}
