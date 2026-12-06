/**
 * Network egress policy shared by every outbound request the SDK makes:
 * `hg.http.fetch`, manifest / L0 document loading and stream URLs handed to the player.
 *
 * Defaults are deliberately strict:
 * - https only (`http:` requires an explicit `allowHttp`)
 * - no userinfo (`https://user:pass@host`)
 * - no loopback / private / link-local / single-label hosts
 * - bare public IP literals are allowed unless `allowIpLiterals === false`
 *
 * The policy is evaluated on the **original** URL, before any `proxyBase` rewrite,
 * and again on the final URL after redirects.
 */
export interface FetchPolicy {
    /** allow plain http; https→http redirect downgrades are still rejected */
    allowHttp?: boolean;
    /** escape hatch for LAN gateways; never enable this for third-party sources */
    allowPrivateHosts?: boolean;
    /** reject bare IP literals entirely (default: public IPs are allowed) */
    allowIpLiterals?: boolean;
}
/**
 * Validate one outbound URL against the egress policy. Throws `PppError`
 * (`INVALID_ARGUMENT`) on any violation — never a plain `Error`.
 */
export declare function assertFetchableUrl(raw: string, policy?: FetchPolicy): URL;
/** Returns true when the URL would pass `assertFetchableUrl` (no throw). */
export declare function isFetchableUrl(raw: string, policy?: FetchPolicy): boolean;
/** https → http (or cross-scheme) redirect downgrade check. */
export declare function assertNoSchemeDowngrade(before: URL, after: URL): void;
/**
 * Proxy URLs look like `/ppp-proxy/https/host/path`. Reconstruct the upstream URL so
 * redirect checks validate the real destination instead of the local proxy origin.
 */
export declare function upstreamUrlFromProxy(raw: string, proxyPrefix?: string): string;
//# sourceMappingURL=net.d.ts.map