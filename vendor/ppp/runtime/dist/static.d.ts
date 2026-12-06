import { type FetchPolicy, type PeerAdapter, type RiskLevel } from '@ppp/core';
import { type StaticDocLike } from './manifest.js';
export interface StaticItemDoc {
    id: string | number;
    title?: string;
    type?: string;
    cover?: unknown;
    description?: string;
    tags?: string[];
    playlists?: unknown[];
    episodes?: unknown[];
    [key: string]: unknown;
}
export interface StaticPeerOptions {
    url: string;
    riskLevel?: RiskLevel;
    priority?: number;
    declaredTtlSec?: number;
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
    pageSize?: number;
    /** absolute cap on absorbed items (default 5000) */
    maxItems?: number;
    /** hard cap on followed documents — `loadAll` never walks more (default 50) */
    maxPages?: number;
    policy?: FetchPolicy;
    /**
     * per-source plaintext opt-in: this peer may fetch over `http:` (policy still
     * rejects loopback / intranet / link-local / single-label hosts on its own)
     */
    insecure?: boolean;
    logger?: (message: string, detail?: unknown) => void;
}
export interface StaticPeer extends PeerAdapter {
    readonly docUrl: string;
    readonly loadedCount: number;
    /** true when the 50-page / 5000-item cap stopped local prefetching */
    readonly loadTruncated: boolean;
}
export declare function createStaticPeer(doc: StaticDocLike & {
    url?: string;
}, options: StaticPeerOptions): Promise<StaticPeer>;
//# sourceMappingURL=static.d.ts.map