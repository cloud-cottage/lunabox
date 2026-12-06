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
    endpoints?: {
        list(params: {
            refresh?: boolean;
        }, ctx: HppContext): Promise<any>;
    };
    home?: {
        getSections(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
        listSection(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    };
    feed?: {
        list(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    };
    catalog?: {
        getCategories(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
        list(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    };
    search?: {
        search(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    };
    media?: {
        getDetail(params: {
            id: string;
        }, ctx: HppContext): Promise<any>;
        resolvePlayback(params: {
            mediaId: string;
            episodeId: string;
            codecs?: string[];
        }, ctx: HppContext): Promise<any>;
    };
    comments?: {
        list(params: Record<string, unknown>, ctx: HppContext): Promise<any>;
    };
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
/**
 * Load an HPP plugin from its source text. The plugin is a single-file ESM with zero
 * imports, so a data: URL (Node) or blob: URL (browser) import is enough — no bundler.
 */
export declare function loadPluginFromSource(source: string, options?: LoadPluginOptions): Promise<HppModule>;
export declare function loadPluginFromUrl(url: string, options?: {
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
    signal?: AbortSignal;
}): Promise<HppModule>;
export declare function clearPluginModuleCache(): void;
//# sourceMappingURL=loader.d.ts.map