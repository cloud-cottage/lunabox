import { PppError, riskLevelFor } from '@ppp/core';
export function resolveUrl(value, baseUrl) {
    try {
        return new URL(value, baseUrl).toString();
    }
    catch {
        if (!baseUrl.endsWith('/') && !value.startsWith('/'))
            return `${baseUrl}/${value}`;
        return baseUrl + value.replace(/^\/+/, '');
    }
}
function asString(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
/** Protocols a manifest entry may declare. Anything else is refused (never coerced). */
const SUPPORTED_PROTOCOLS = ['hpp', 'ppp', 'ppp-static'];
/**
 * PPP manifest = HPP manifest superset. Missing `protocol` means 'hpp' so existing
 * HPP manifests import unchanged.
 *
 * Version gate: a present `pppVersion` must have major version 0 — a future protocol
 * (1.x) must be refused instead of silently mis-parsed.
 */
export function parseManifest(input, manifestUrl) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new PppError('INVALID_ARGUMENT', '清单不是一个 JSON 对象');
    }
    const raw = input;
    const pluginsRaw = raw.plugins;
    if (!Array.isArray(pluginsRaw) || pluginsRaw.length === 0) {
        throw new PppError('INVALID_ARGUMENT', '清单缺少 plugins 数组');
    }
    const warnings = [];
    const pppVersion = asString(raw.pppVersion);
    if (pppVersion) {
        const major = Number.parseInt(pppVersion.split('.')[0] ?? '', 10);
        if (!Number.isFinite(major) || major !== 0) {
            throw new PppError('UNSUPPORTED', `清单 pppVersion=${pppVersion} 的主版本不受支持（本版仅实现 0.x，拒绝整份清单）`);
        }
    }
    const plugins = [];
    const seen = new Set();
    for (const [index, entry] of pluginsRaw.entries()) {
        if (!entry || typeof entry !== 'object')
            continue;
        const plugin = entry;
        const id = asString(plugin.id);
        const url = asString(plugin.url);
        if (!id || !url)
            throw new PppError('INVALID_ARGUMENT', `plugins[${index}] 缺少 id 或 url`);
        if (seen.has(id))
            throw new PppError('INVALID_ARGUMENT', `清单中重复的插件 id：${id}`);
        const protocolRaw = asString(plugin.protocol);
        if (protocolRaw !== undefined && !SUPPORTED_PROTOCOLS.includes(protocolRaw)) {
            // Refuse the entry — never coerce an unknown protocol into 'hpp'.
            warnings.push(`plugins[${index}].protocol=${protocolRaw} 不受支持，已跳过该条`);
            continue;
        }
        const protocol = protocolRaw ?? 'hpp';
        seen.add(id);
        const mature = plugin.mature === true;
        const entryRisk = plugin.riskLevel;
        const riskLevel = entryRisk === 'forbidden'
            ? 'forbidden'
            : entryRisk === 'gray' || mature
                ? 'gray'
                : 'safe';
        const priorityRaw = Number(plugin.priority);
        const versionDeclared = asString(plugin.version);
        const builtin = plugin.builtin === true || raw.builtin === true;
        const pluginEntry = {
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
        if (description)
            pluginEntry.description = description;
        const contentType = asString(plugin.contentType);
        if (contentType)
            pluginEntry.contentType = contentType;
        if (plugin.timeout && typeof plugin.timeout === 'object') {
            pluginEntry.timeout = plugin.timeout;
        }
        // PPP extension: `viewTtlSec` is the adopted name; `cacheTtlSec` stays as a legacy alias.
        const ttl = Number(plugin.viewTtlSec ?? plugin.cacheTtlSec);
        if (Number.isFinite(ttl) && ttl >= 0)
            pluginEntry.cacheTtlSec = ttl;
        plugins.push(pluginEntry);
    }
    if (!plugins.length)
        throw new PppError('INVALID_ARGUMENT', '清单里没有可用的插件条目');
    const manifest = { name: asString(raw.name) ?? '未命名源', url: manifestUrl, plugins, warnings };
    const description = asString(raw.description);
    if (description)
        manifest.description = description;
    if (pppVersion)
        manifest.pppVersion = pppVersion;
    return manifest;
}
export function isStaticDoc(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return false;
    const raw = input;
    const peer = raw.peer;
    return Array.isArray(raw.items) && !!peer && typeof peer.id === 'string' && !('plugins' in raw);
}
export function parseStaticDoc(input, docUrl) {
    if (!isStaticDoc(input))
        throw new PppError('INVALID_ARGUMENT', '不是 ppp-static JSON（缺少 items/peer.id）');
    const peer = input.peer;
    const doc = {
        ...input,
        peer: {
            id: peer.id,
            name: typeof peer.name === 'string' && peer.name.trim() ? peer.name : peer.id,
            riskLevel: riskLevelFor({ mature: peer.mature === true, riskLevel: peer.riskLevel }),
        },
        url: docUrl,
    };
    if (typeof peer.contentType === 'string')
        doc.peer.contentType = peer.contentType;
    // v1.0.5 §4.2：`peer.mature` 是 L0 评级的**真相源**，`riskLevel` 只是派生值——两者并存。
    // 三态保留：只回填真实的布尔值；文档没写 ⇒ 字段缺省（**不得**默认成 `false`，那会把
    // 「未声明」伪造成「已声明非成人」）。
    if (typeof peer.mature === 'boolean')
        doc.peer.mature = peer.mature;
    return doc;
}
//# sourceMappingURL=manifest.js.map