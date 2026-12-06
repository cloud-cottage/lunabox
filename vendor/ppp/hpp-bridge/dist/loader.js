import { PppError } from '@ppp/core';
const moduleCache = new Map();
function hashSource(source) {
    let hash = 5381;
    for (let i = 0; i < source.length; i++)
        hash = ((hash << 5) + hash + source.charCodeAt(i)) >>> 0;
    return `src-${source.length}-${hash.toString(36)}`;
}
function isBrowser() {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}
/**
 * meta.protocol gate (spec §5.2): `1` is the only supported HPP protocol. A missing
 * field is legacy HPP and is accepted with a warning; anything else is refused.
 */
function assertPluginProtocol(meta, origin, warn) {
    const protocol = meta.protocol;
    if (protocol === undefined || protocol === null) {
        warn?.(`${origin}: meta.protocol 缺省，按 HPP 1.0 处理（建议插件补 protocol: 1）`);
        return;
    }
    if (protocol !== 1) {
        throw new PppError('UNSUPPORTED', `${origin}: 不支持的插件协议 meta.protocol=${String(protocol)}（本版仅接受 1）`);
    }
}
function assertPluginModule(mod, origin, warn) {
    const candidate = mod;
    if (!candidate || typeof candidate !== 'object')
        throw new PppError('UNSUPPORTED', `${origin}: 不是 ES 模块`);
    if (!candidate.default || typeof candidate.default !== 'function') {
        throw new PppError('UNSUPPORTED', `${origin}: 缺少 export default 工厂函数`);
    }
    const meta = candidate.meta;
    if (!meta || typeof meta.id !== 'string' || typeof meta.name !== 'string') {
        throw new PppError('UNSUPPORTED', `${origin}: 缺少 meta.id / meta.name`);
    }
    assertPluginProtocol(meta, origin, warn);
    return candidate;
}
/**
 * Load an HPP plugin from its source text. The plugin is a single-file ESM with zero
 * imports, so a data: URL (Node) or blob: URL (browser) import is enough — no bundler.
 */
export async function loadPluginFromSource(source, options = {}) {
    if (typeof source !== 'string' || !source.trim()) {
        throw new PppError('INVALID_ARGUMENT', '插件源码为空');
    }
    const key = options.cacheKey ?? hashSource(source);
    const cached = moduleCache.get(key);
    if (cached)
        return cached;
    const promise = (async () => {
        let mod;
        if (isBrowser()) {
            const blob = new Blob([source], { type: 'text/javascript' });
            const url = URL.createObjectURL(blob);
            try {
                mod = await import(/* @vite-ignore */ url);
            }
            finally {
                URL.revokeObjectURL(url);
            }
        }
        else {
            const encoded = Buffer.from(source, 'utf8').toString('base64');
            mod = await import(/* @vite-ignore */ `data:text/javascript;base64,${encoded}`);
        }
        return assertPluginModule(mod, options.url ?? key, options.warn);
    })();
    moduleCache.set(key, promise);
    promise.catch(() => moduleCache.delete(key));
    return promise;
}
export async function loadPluginFromUrl(url, options = {}) {
    const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    const response = await fetchImpl(url, { headers: options.headers, signal: options.signal });
    if (!response.ok)
        throw new PppError('NOT_FOUND', `插件源码下载失败：HTTP ${response.status}`, { status: response.status });
    const source = await response.text();
    return loadPluginFromSource(source, { url, cacheKey: `url:${url}` });
}
export function clearPluginModuleCache() {
    moduleCache.clear();
}
//# sourceMappingURL=loader.js.map