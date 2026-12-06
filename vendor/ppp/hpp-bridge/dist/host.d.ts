import { type FetchPolicy } from '@ppp/core';
import { base64ToBytes } from './bytes.js';
export interface HgHttpRequest {
    url: string;
    method?: string;
    query?: Record<string, unknown>;
    /**
     * HPP plugins send `{ json: <value> }` (huanguo-source.js apiPost). A plain object /
     * string is also accepted so hand-written plugins keep working.
     */
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    responseType?: 'json' | 'text' | 'arrayBuffer' | 'blob';
    timeoutMs?: number;
    maxBytes?: number;
    credentials?: RequestCredentials;
    redirect?: RequestRedirect;
    retry?: number;
}
export interface HgHttpResponse {
    ok: boolean;
    status: number;
    /** final URL after redirects — plugins use this to detect hijacks */
    url: string;
    data: any;
    headers?: Record<string, string>;
}
export interface HgStorageBackend {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown, options?: {
        ttlSec?: number;
    }): Promise<void>;
    remove(key: string): Promise<void>;
}
export interface HgEndpoint {
    id: string;
    url: string;
    label: string;
}
export interface HgCodec {
    utf8Encode(value: string): Uint8Array;
    base64Encode(value: string | Uint8Array): string;
}
export interface PluginErrorClass {
    new (code: string, message: string): Error & {
        code: string;
    };
}
export interface Hg {
    http: {
        fetch(request: HgHttpRequest): Promise<HgHttpResponse>;
    };
    storage: HgStorageBackend;
    codec: HgCodec;
    endpoint: {
        current: HgEndpoint | null;
    };
    PluginError: PluginErrorClass;
}
export type ProxyBase = string | ((absoluteUrl: string) => string | null);
export interface HgHostOptions {
    fetchImpl?: typeof fetch;
    storage?: HgStorageBackend;
    endpoint?: HgEndpoint | null;
    defaultHeaders?: Record<string, string>;
    /**
     * Optional browser-facing proxy. A string rewrites every absolute http(s) URL to
     * `<proxyBase>/<scheme>/<host><path><query>` (the Vite dev middleware in demo/ does
     * the opposite). A function may return a replacement URL or null to leave it alone.
     * Default: direct requests (correct for Tauri/native, no CORS there).
     */
    proxyBase?: ProxyBase;
    /** network egress policy — applied to the original URL and the post-redirect URL */
    policy?: FetchPolicy;
    /** shorthand for `policy.allowHttp` */
    allowHttp?: boolean;
    now?: () => number;
}
/** Error identity shared with plugins: `throw new hg.PluginError(code, msg)`. */
export declare class HgPluginError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
/** Browser persistence (localStorage); expires entries are lazily removed. */
export declare function createLocalStorageBackend(storage: Storage, prefix?: string): HgStorageBackend;
/** Rewrite `https://host/path?q` → `/ppp-proxy/https/host/path?q` (see demo vite plugin). */
export declare function applyProxyBase(url: string, proxyBase?: ProxyBase): string;
export declare function createHgHost(options?: HgHostOptions): Hg;
/**
 * Freeze the injected `hg` (spec §7.4: 注入前冻结). The plugin gets a shallow-frozen
 * facade whose `endpoint.current` is a read-only getter over the host's live endpoint,
 * so the host can still switch lines without handing the plugin a mutable object.
 */
export declare function freezeHg(hg: Hg): Hg;
export { base64ToBytes };
//# sourceMappingURL=host.d.ts.map