import { PppError, riskLevelFor, type Capability, type Protocol, type RiskLevel } from '@ppp/core';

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

export function resolveUrl(value: string, baseUrl: string): string {
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    if (!baseUrl.endsWith('/') && !value.startsWith('/')) return `${baseUrl}/${value}`;
    return baseUrl + value.replace(/^\/+/, '');
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Protocols a manifest entry may declare. Anything else is refused (never coerced). */
const SUPPORTED_PROTOCOLS: readonly Protocol[] = ['hpp', 'ppp', 'ppp-static'];

/**
 * PPP manifest = HPP manifest superset. Missing `protocol` means 'hpp' so existing
 * HPP manifests import unchanged.
 *
 * Version gate: a present `pppVersion` must have major version 0 — a future protocol
 * (1.x) must be refused instead of silently mis-parsed.
 */
export function parseManifest(input: unknown, manifestUrl: string): ParsedManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PppError('INVALID_ARGUMENT', '清单不是一个 JSON 对象');
  }
  const raw = input as Record<string, unknown>;
  const pluginsRaw = raw.plugins;
  if (!Array.isArray(pluginsRaw) || pluginsRaw.length === 0) {
    throw new PppError('INVALID_ARGUMENT', '清单缺少 plugins 数组');
  }
  const warnings: string[] = [];
  const pppVersion = asString(raw.pppVersion);
  if (pppVersion) {
    const major = Number.parseInt(pppVersion.split('.')[0] ?? '', 10);
    if (!Number.isFinite(major) || major !== 0) {
      throw new PppError(
        'UNSUPPORTED',
        `清单 pppVersion=${pppVersion} 的主版本不受支持（本版仅实现 0.x，拒绝整份清单）`,
      );
    }
  }
  const plugins: ManifestPlugin[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of pluginsRaw.entries()) {
    if (!entry || typeof entry !== 'object') continue;
    const plugin = entry as Record<string, unknown>;
    const id = asString(plugin.id);
    const url = asString(plugin.url);
    if (!id || !url) throw new PppError('INVALID_ARGUMENT', `plugins[${index}] 缺少 id 或 url`);
    if (seen.has(id)) throw new PppError('INVALID_ARGUMENT', `清单中重复的插件 id：${id}`);
    const protocolRaw = asString(plugin.protocol);
    if (protocolRaw !== undefined && !SUPPORTED_PROTOCOLS.includes(protocolRaw as Protocol)) {
      // Refuse the entry — never coerce an unknown protocol into 'hpp'.
      warnings.push(`plugins[${index}].protocol=${protocolRaw} 不受支持，已跳过该条`);
      continue;
    }
    const protocol: Protocol = (protocolRaw as Protocol | undefined) ?? 'hpp';
    seen.add(id);
    const mature = plugin.mature === true;
    const entryRisk = plugin.riskLevel;
    const riskLevel: RiskLevel =
      entryRisk === 'forbidden'
        ? 'forbidden'
        : entryRisk === 'gray' || mature
          ? 'gray'
          : 'safe';
    const priorityRaw = Number(plugin.priority);
    const versionDeclared = asString(plugin.version);
    const builtin = plugin.builtin === true || raw.builtin === true;
    const pluginEntry: ManifestPlugin = {
      id,
      name: asString(plugin.name) ?? id,
      version: versionDeclared ?? '0.0.0',
      versionExplicit: versionDeclared !== undefined,
      builtin,
      url: resolveUrl(url, manifestUrl),
      protocol,
      riskLevel,
      priority: Number.isFinite(priorityRaw) ? priorityRaw : 50,
      enabled: plugin.enabled !== false,
    };
    const description = asString(plugin.description);
    if (description) pluginEntry.description = description;
    const contentType = asString(plugin.contentType);
    if (contentType) pluginEntry.contentType = contentType;
    if (plugin.timeout && typeof plugin.timeout === 'object') {
      pluginEntry.timeout = plugin.timeout as Partial<Record<Capability, number>>;
    }
    // PPP extension: `viewTtlSec` is the adopted name; `cacheTtlSec` stays as a legacy alias.
    const ttl = Number(plugin.viewTtlSec ?? plugin.cacheTtlSec);
    if (Number.isFinite(ttl) && ttl >= 0) pluginEntry.cacheTtlSec = ttl;
    plugins.push(pluginEntry);
  }
  if (!plugins.length) throw new PppError('INVALID_ARGUMENT', '清单里没有可用的插件条目');
  const manifest: ParsedManifest = { name: asString(raw.name) ?? '未命名源', url: manifestUrl, plugins, warnings };
  const description = asString(raw.description);
  if (description) manifest.description = description;
  if (pppVersion) manifest.pppVersion = pppVersion;
  return manifest;
}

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

export function isStaticDoc(input: unknown): input is StaticDocLike {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const raw = input as Record<string, unknown>;
  const peer = raw.peer as Record<string, unknown> | undefined;
  return Array.isArray(raw.items) && !!peer && typeof peer.id === 'string' && !('plugins' in raw);
}

export function parseStaticDoc(input: unknown, docUrl: string): StaticDocLike & { url: string } {
  if (!isStaticDoc(input)) throw new PppError('INVALID_ARGUMENT', '不是 ppp-static JSON（缺少 items/peer.id）');
  const peer = input.peer;
  const doc: StaticDocLike & { url: string } = {
    ...input,
    peer: {
      id: peer.id,
      name: typeof peer.name === 'string' && peer.name.trim() ? peer.name : peer.id,
      riskLevel: riskLevelFor({ mature: peer.mature === true, riskLevel: peer.riskLevel }),
    },
    url: docUrl,
  };
  if (typeof peer.contentType === 'string') doc.peer.contentType = peer.contentType;
  // v1.0.5 §4.2：`peer.mature` 是 L0 评级的**真相源**，`riskLevel` 只是派生值——两者并存。
  // 三态保留：只回填真实的布尔值；文档没写 ⇒ 字段缺省（**不得**默认成 `false`，那会把
  // 「未声明」伪造成「已声明非成人」）。
  if (typeof peer.mature === 'boolean') doc.peer.mature = peer.mature;
  return doc;
}
