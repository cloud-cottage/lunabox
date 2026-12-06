import { PppError } from './errors.js';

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

const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa', '.localdomain'];

/** IPv4 ranges that must never be reachable from a plugin-driven request. */
const BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4ToInt(host: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const parts = match.slice(1).map((part) => Number(part));
  if (parts.some((part) => part > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function v4InRange(value: number, base: number, prefix: number): boolean {
  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
  return (value & mask) >>> 0 === (base & mask) >>> 0;
}

function ipv6Groups(host: string): number[] | null {
  // Only the subset we need: expand `::`, ignore IPv4-mapped tails (handled by caller).
  const raw = host.replace(/^\[|\]$/g, '');
  if (!raw.includes(':')) return null;
  if (raw.includes('.')) return null;
  const halves = raw.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((group) => {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return Number.NaN;
    return parseInt(group, 16);
  });
  return groups.length === 8 && groups.every((n) => Number.isFinite(n)) ? groups : null;
}

function isBlockedV6(host: string): boolean {
  const raw = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (raw === '::' || raw === '::1') return true;
  const mapped = /^::ffff:(.+)$/.exec(raw);
  if (mapped) {
    const tail = mapped[1];
    if (tail.includes('.')) {
      const value = ipv4ToInt(tail);
      return value === null || BLOCKED_V4.some(([base, prefix]) => v4InRange(value, ipv4ToInt(base)!, prefix));
    }
  }
  const groups = ipv6Groups(raw);
  if (!groups) return false;
  const first = groups[0];
  const second = groups[1];
  // ::ffff:7f00:1 — IPv4-mapped (Node normalizes the dotted form into hex groups)
  if (groups.slice(0, 5).every((n) => n === 0) && groups[5] === 0xffff) {
    const value = (((groups[6] << 16) >>> 0) + groups[7]) >>> 0;
    return BLOCKED_V4.some(([base, prefix]) => v4InRange(value, ipv4ToInt(base)!, prefix));
  }
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (first === 0 && second === 0 && groups.slice(2, 7).every((n) => n === 0) && groups[7] === 1) return true;
  return false;
}

function isIpLiteral(host: string): boolean {
  return /^[0-9.]+$/.test(host) ? ipv4ToInt(host) !== null : host.replace(/^\[|\]$/g, '').includes(':');
}

function privateHostReason(hostname: string, policy: FetchPolicy): string | null {
  const host = hostname.toLowerCase().replace(/\/+$/, '').replace(/\.$/, '');
  if (!host) return '主机名为空';
  if (host.startsWith('[') || host.includes(':')) {
    if (isBlockedV6(host)) return 'IPv6 回环/内网/链路本地地址';
    return policy.allowIpLiterals === false ? '不允许裸 IP' : null;
  }
  if (/^[0-9]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return '整数/十六进制 IP 写法';
  const v4 = ipv4ToInt(host);
  if (v4 !== null) {
    for (const [base, prefix] of BLOCKED_V4) {
      if (v4InRange(v4, ipv4ToInt(base)!, prefix)) return `内网/回环/保留 IPv4（${base}/${prefix}）`;
    }
    return policy.allowIpLiterals === false ? '不允许裸 IP' : null;
  }
  if (host === 'localhost' || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return '回环/内网主机名';
  }
  if (!host.includes('.')) return '单标签主机名（无法确认是公网域名）';
  return null;
}

/**
 * Validate one outbound URL against the egress policy. Throws `PppError`
 * (`INVALID_ARGUMENT`) on any violation — never a plain `Error`.
 */
export function assertFetchableUrl(raw: string, policy: FetchPolicy = {}): URL {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new PppError('INVALID_ARGUMENT', '网络出口被拒绝：URL 为空');
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PppError('INVALID_ARGUMENT', `网络出口被拒绝：无法解析 URL（${raw}）`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PppError('INVALID_ARGUMENT', `网络出口被拒绝：不允许 ${url.protocol} 协议（${raw}）`);
  }
  if (url.protocol === 'http:' && policy.allowHttp !== true) {
    throw new PppError('INVALID_ARGUMENT', `网络出口被拒绝：仅允许 https（${raw}）`);
  }
  if (url.username || url.password) {
    throw new PppError('INVALID_ARGUMENT', `网络出口被拒绝：URL 不得包含 userinfo（${raw}）`);
  }
  if (policy.allowPrivateHosts !== true) {
    const reason = privateHostReason(url.hostname, policy);
    if (reason) throw new PppError('INVALID_ARGUMENT', `网络出口被拒绝：${reason}（${raw}）`);
  }
  return url;
}

/** Returns true when the URL would pass `assertFetchableUrl` (no throw). */
export function isFetchableUrl(raw: string, policy: FetchPolicy = {}): boolean {
  try {
    assertFetchableUrl(raw, policy);
    return true;
  } catch {
    return false;
  }
}

/** https → http (or cross-scheme) redirect downgrade check. */
export function assertNoSchemeDowngrade(before: URL, after: URL): void {
  if (before.protocol === 'https:' && after.protocol !== 'https:') {
    throw new PppError('INVALID_ARGUMENT', `网络出口被拒绝：https 被重定向降级为 ${after.protocol}`);
  }
}

/**
 * Proxy URLs look like `/ppp-proxy/https/host/path`. Reconstruct the upstream URL so
 * redirect checks validate the real destination instead of the local proxy origin.
 */
export function upstreamUrlFromProxy(raw: string, proxyPrefix = '/ppp-proxy'): string {
  const at = raw.indexOf(`${proxyPrefix}/`);
  if (at < 0) return raw;
  const rest = raw.slice(at + proxyPrefix.length);
  const match = /^\/(https?)\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?/i.exec(rest);
  if (!match) return raw;
  return `${match[1].toLowerCase()}://${match[2]}${match[3] ?? '/'}${match[4] ?? ''}`;
}
