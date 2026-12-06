import { type Capability, type Protocol, type RiskLevel } from '@ppp/core';
export interface ManifestPlugin {
    id: string;
    name: string;
    version: string;
    /** true when the manifest declared `version` (needed for the meta.version gate) */
    versionExplicit: boolean;
    /** shipped with the player (spec §7.1) — user sources default to disabled */
    builtin: boolean;
    description?: string;
    /** absolute URL, resolved against the manifest's FINAL url */
    url: string;
    protocol: Protocol;
    contentType?: string;
    riskLevel: RiskLevel;
    priority: number;
    enabled: boolean;
    timeout?: Partial<Record<Capability, number>>;
    cacheTtlSec?: number;
}
export interface ParsedManifest {
    name: string;
    description?: string;
    pppVersion?: string;
    /** final URL after redirects — relative plugin URLs resolve against this */
    url: string;
    plugins: ManifestPlugin[];
    /** non-fatal diagnostics (unknown protocol entries skipped, legacy fields, ...) */
    warnings: string[];
}
export declare function resolveUrl(value: string, baseUrl: string): string;
/**
 * PPP manifest = HPP manifest superset. Missing `protocol` means 'hpp' so existing
 * HPP manifests import unchanged.
 *
 * Version gate: a present `pppVersion` must have major version 0 — a future protocol
 * (1.x) must be refused instead of silently mis-parsed.
 */
export declare function parseManifest(input: unknown, manifestUrl: string): ParsedManifest;
/** L0 static doc: `{ ppp, peer, items[], next }` (or HPP-shaped `items` + peer id). */
export interface StaticPeerInfo {
    id: string;
    name: string;
    contentType?: string;
    riskLevel?: RiskLevel;
    mature?: boolean;
}
export interface StaticDocLike {
    ppp?: string;
    peer: StaticPeerInfo;
    items: unknown[];
    next?: string | null;
    categories?: unknown[];
}
export declare function isStaticDoc(input: unknown): input is StaticDocLike;
export declare function parseStaticDoc(input: unknown, docUrl: string): StaticDocLike & {
    url: string;
};
//# sourceMappingURL=manifest.d.ts.map