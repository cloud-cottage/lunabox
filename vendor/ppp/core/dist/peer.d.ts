import type { Capability, PppCategory, PppComment, PppDetail, PppEndpoint, PppImage, PppItem, PppPage, PppPlayback, PppSection, Protocol, RiskLevel } from './types.js';
/**
 * v0.3 §3.3 步骤 3：Resolver 把 `qn`（清晰度提示）、`token`、`lang` 附加传给
 * `media.resolvePlayback`。HPP 1.0 基线插件只认 `{mediaId, episodeId, codecs}`，
 * 桥接层必须允许插件忽略这些扩展字段、禁止因忽略而报错。
 */
export interface PlaybackParams {
    qn?: string;
    token?: string;
    lang?: string;
}
/**
 * Uniform contract the Runtime schedules. L1 (HPP) and L0 (ppp-static) both implement
 * it; the player only ever sees this and the PPP View types.
 */
export interface PeerAdapter {
    readonly id: string;
    readonly name: string;
    readonly protocol: Protocol;
    readonly riskLevel: RiskLevel;
    readonly priority: number;
    /** TTL declared by the source; the Runtime cache must never exceed it */
    readonly declaredTtlSec?: number;
    /** true for L0 peers: search is a local substring scan, not an endpoint */
    readonly localSearch?: boolean;
    /** L0 only: items currently held locally (local search scope) */
    readonly loadedCount?: number;
    /** L0 only: the 50-page / 5000-item prefetch cap was hit */
    readonly loadTruncated?: boolean;
    /**
     * Per-source plaintext opt-in (§7.5): the user explicitly confirmed this one source
     * may be reached over `http:`. Only the scheme is relaxed — loopback / intranet /
     * link-local / single-label hosts stay rejected, and https→http downgrades stay
     * rejected. Never set from a global default; only from an explicit user action.
     */
    readonly insecure?: boolean;
    readonly endpoints?: PppEndpoint[];
    has(capability: Capability): boolean;
    home?(): Promise<PppSection[]>;
    listSection?(sectionId: string, cursor: string | null): Promise<PppPage<PppItem>>;
    feed?(cursor: string | null): Promise<PppPage<PppItem>>;
    categories?(): Promise<PppCategory[]>;
    catalog?(categoryId: string, sort: string | undefined, cursor: string | null): Promise<PppPage<PppItem>>;
    search?(query: string, cursor: string | null): Promise<PppPage<PppItem>>;
    detail?(itemId: string): Promise<PppDetail>;
    /** `params` carries the v0.3 resolver extensions (qn/token/lang); implementations may ignore them. */
    playback?(itemId: string, episodeId: string, codecs: string[], params?: PlaybackParams): Promise<PppPlayback>;
    comments?(mediaId: string, episodeId: string | undefined, cursor: string | null): Promise<PppPage<PppComment>>;
    resolveCover?(image: PppImage | string | undefined): Promise<string | undefined>;
    setEndpoint?(endpointId: string): void;
    dispose?(): void;
}
//# sourceMappingURL=peer.d.ts.map