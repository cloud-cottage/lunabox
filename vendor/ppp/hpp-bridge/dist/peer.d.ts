import { type Capability, type PppEndpoint, type PppImage, type PeerAdapter, type RiskLevel } from '@ppp/core';
import { type Hg, type HgHostOptions } from './host.js';
import { type HppCapabilities, type HppMeta } from './loader.js';
import { type IsolationMode } from './sandbox.js';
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
export declare function createHppPeer(options: CreateHppPeerOptions): Promise<HppPeer>;
//# sourceMappingURL=peer.d.ts.map