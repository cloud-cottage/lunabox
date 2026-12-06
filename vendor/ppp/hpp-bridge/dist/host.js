import { PppError, assertFetchableUrl, assertNoSchemeDowngrade, upstreamUrlFromProxy, } from '@ppp/core';
import { base64ToBytes, bytesToBase64, utf8Encode } from './bytes.js';
/** Error identity shared with plugins: `throw new hg.PluginError(code, msg)`. */
export class HgPluginError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'PluginError';
        this.code = code;
    }
}
class MemoryStorage {
    now;
    map = new Map();
    constructor(now) {
        this.now = now;
    }
    async get(key) {
        const entry = this.map.get(key);
        if (!entry)
            return undefined;
        if (entry.expiresAt !== null && entry.expiresAt <= this.now()) {
            this.map.delete(key);
            return undefined;
        }
        return entry.value;
    }
    async set(key, value, options) {
        const ttl = options?.ttlSec;
        this.map.set(key, {
            value,
            expiresAt: typeof ttl === 'number' && ttl > 0 ? this.now() + ttl * 1000 : null,
        });
    }
    async remove(key) {
        this.map.delete(key);
    }
}
/** Browser persistence (localStorage); expires entries are lazily removed. */
export function createLocalStorageBackend(storage, prefix = 'ppp:hg:') {
    return {
        async get(key) {
            const raw = storage.getItem(prefix + key);
            if (raw === null)
                return undefined;
            try {
                const entry = JSON.parse(raw);
                if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
                    storage.removeItem(prefix + key);
                    return undefined;
                }
                return entry.value;
            }
            catch {
                storage.removeItem(prefix + key);
                return undefined;
            }
        },
        async set(key, value, options) {
            const ttl = options?.ttlSec;
            const entry = {
                value,
                expiresAt: typeof ttl === 'number' && ttl > 0 ? Date.now() + ttl * 1000 : null,
            };
            try {
                storage.setItem(prefix + key, JSON.stringify(entry));
            }
            catch {
                /* quota exceeded — plugin cache is best-effort */
            }
        },
        async remove(key) {
            storage.removeItem(prefix + key);
        },
    };
}
function appendQuery(url, query) {
    if (!query || typeof query !== 'object')
        return url;
    const parts = [];
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null)
            continue;
        const values = Array.isArray(value) ? value : [value];
        for (const item of values) {
            parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
        }
    }
    if (!parts.length)
        return url;
    const hashAt = url.indexOf('#');
    const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
    const hash = hashAt >= 0 ? url.slice(hashAt) : '';
    return base + (base.includes('?') ? '&' : '?') + parts.join('&') + hash;
}
/** Rewrite `https://host/path?q` → `/ppp-proxy/https/host/path?q` (see demo vite plugin). */
export function applyProxyBase(url, proxyBase) {
    if (!proxyBase)
        return url;
    if (typeof proxyBase === 'function')
        return proxyBase(url) ?? url;
    if (!/^https?:\/\//i.test(url))
        return url;
    const match = /^(https?):\/\/([^/?#]+)(.*)$/i.exec(url);
    if (!match)
        return url;
    const base = proxyBase.replace(/\/+$/, '');
    return `${base}/${match[1].toLowerCase()}/${match[2]}${match[3] || '/'}`;
}
function parseBody(body) {
    if (body === undefined || body === null)
        return { body: undefined };
    if (typeof body === 'string')
        return { body };
    if (typeof body === 'object' && body !== null && 'json' in body) {
        return { body: JSON.stringify(body.json ?? null), contentType: 'application/json' };
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body))
        return { body: body };
    return { body: JSON.stringify(body), contentType: 'application/json' };
}
export function createHgHost(options = {}) {
    const now = options.now ?? (() => Date.now());
    const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    const storage = options.storage ?? new MemoryStorage(now);
    const endpoint = { current: options.endpoint ?? null };
    const policy = { ...(options.policy ?? {}), ...(options.allowHttp ? { allowHttp: true } : {}) };
    const http = {
        async fetch(request) {
            // Egress policy runs on the ORIGINAL URL, before `proxyBase` rewrites it.
            const original = assertFetchableUrl(request.url, policy);
            const headers = { ...(options.defaultHeaders ?? {}), ...(request.headers ?? {}) };
            const { body, contentType } = parseBody(request.body);
            if (contentType && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
                headers['content-type'] = contentType;
            }
            const target = appendQuery(request.url, request.query);
            const finalUrl = applyProxyBase(target, options.proxyBase);
            const attempts = 1 + Math.max(0, Math.floor(request.retry ?? 0));
            for (let attempt = 0; attempt < attempts; attempt++) {
                const controller = new AbortController();
                let timedOut = false;
                let cancelled = false;
                const onAbort = () => {
                    cancelled = true;
                    controller.abort();
                };
                if (request.signal?.aborted)
                    onAbort();
                request.signal?.addEventListener('abort', onAbort, { once: true });
                const timer = request.timeoutMs && request.timeoutMs > 0
                    ? setTimeout(() => {
                        timedOut = true;
                        controller.abort();
                    }, request.timeoutMs)
                    : null;
                try {
                    if (controller.signal.aborted) {
                        if (timedOut)
                            throw new PppError('TIMEOUT', `请求超时（${request.timeoutMs}ms）`);
                        throw new PppError('CANCELLED', '请求已取消');
                    }
                    const response = await fetchImpl(finalUrl, {
                        method: request.method ?? (body ? 'POST' : 'GET'),
                        headers,
                        body,
                        signal: controller.signal,
                        credentials: request.credentials,
                        redirect: request.redirect,
                    });
                    // Redirects must be re-validated: the proxy hides the real destination in the path.
                    // A function proxyBase points at an arbitrary gateway (LunaBox's local Rust
                    // `/p?u=…&t=…` route) that follows upstream redirects server-side: once rewritten,
                    // `response.url` is the gateway's own URL, so the pre-proxy target is the only
                    // truthful final address (same rule as the `/ppp-proxy/` path form).
                    const rewrittenByFunction = typeof options.proxyBase === 'function' && finalUrl !== target;
                    const finalRaw = rewrittenByFunction ? target : upstreamUrlFromProxy(response.url || finalUrl);
                    if (/^https?:\/\//i.test(finalRaw)) {
                        const finalUrlObj = assertFetchableUrl(finalRaw, policy);
                        assertNoSchemeDowngrade(original, finalUrlObj);
                    }
                    const responseType = request.responseType ?? 'text';
                    let data;
                    if (responseType === 'arrayBuffer' || responseType === 'blob') {
                        const buffer = await response.arrayBuffer();
                        if (request.maxBytes && buffer.byteLength > request.maxBytes) {
                            throw new PppError('UPSTREAM_CHANGED', `响应体超出上限（${buffer.byteLength} > ${request.maxBytes}）`);
                        }
                        data = responseType === 'blob' ? new Blob([buffer]) : buffer;
                    }
                    else {
                        const text = await response.text();
                        if (request.maxBytes && text.length > request.maxBytes) {
                            throw new PppError('UPSTREAM_CHANGED', `响应体超出上限（${text.length} > ${request.maxBytes}）`);
                        }
                        if (responseType === 'json') {
                            data = text.trim() ? safeJson(text) : null;
                        }
                        else {
                            data = text;
                        }
                    }
                    const result = {
                        ok: response.ok,
                        status: response.status,
                        // Gateway-reached responses report the pre-proxy target: the gateway's own URL
                        // would look like a hijack to plugins that inspect the final address.
                        url: rewrittenByFunction ? target : response.url || finalUrl,
                        data,
                    };
                    return result;
                }
                catch (error) {
                    if (error instanceof PppError)
                        throw error;
                    if (timedOut)
                        throw new PppError('TIMEOUT', `请求超时（${request.timeoutMs}ms）`);
                    if (cancelled || request.signal?.aborted)
                        throw new PppError('CANCELLED', '请求已取消');
                    const message = error instanceof Error ? error.message : String(error);
                    // retry only for network-level failures, never for HTTP status codes
                    if (attempt + 1 < attempts)
                        continue;
                    throw new PppError('NETWORK', message || '网络请求失败', { cause: error });
                }
                finally {
                    if (timer !== null)
                        clearTimeout(timer);
                    request.signal?.removeEventListener('abort', onAbort);
                }
            }
            throw new PppError('NETWORK', '网络请求失败');
        },
    };
    const codec = {
        utf8Encode,
        base64Encode(value) {
            return bytesToBase64(typeof value === 'string' ? utf8Encode(value) : value);
        },
    };
    return {
        http,
        storage,
        codec,
        endpoint,
        PluginError: HgPluginError,
    };
}
function safeJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        throw new PppError('UPSTREAM_CHANGED', `上游返回了无效 JSON：${text.slice(0, 80)}`);
    }
}
/**
 * Freeze the injected `hg` (spec §7.4: 注入前冻结). The plugin gets a shallow-frozen
 * facade whose `endpoint.current` is a read-only getter over the host's live endpoint,
 * so the host can still switch lines without handing the plugin a mutable object.
 */
export function freezeHg(hg) {
    const frozen = {
        http: Object.freeze({
            fetch: (request) => hg.http.fetch(request),
        }),
        storage: Object.freeze({
            get: (key) => hg.storage.get(key),
            set: (key, value, options) => hg.storage.set(key, value, options),
            remove: (key) => hg.storage.remove(key),
        }),
        codec: Object.freeze({
            utf8Encode: (value) => hg.codec.utf8Encode(value),
            base64Encode: (value) => hg.codec.base64Encode(value),
        }),
        endpoint: Object.freeze({
            get current() {
                return hg.endpoint.current;
            },
        }),
        PluginError: hg.PluginError,
    };
    return Object.freeze(frozen);
}
export { base64ToBytes };
//# sourceMappingURL=host.js.map