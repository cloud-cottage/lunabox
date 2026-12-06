import { PppError, assertFetchableUrl, normalizeDetail, normalizeItem, normalizeStreams, } from '@ppp/core';
import { createCoverResolver } from '@ppp/hpp-bridge';
import { letterUrn } from './address.js';
import { parseStaticDoc } from './manifest.js';
export async function createStaticPeer(doc, options) {
    const peerInfo = doc.peer;
    const riskLevel = options.riskLevel ?? peerInfo.riskLevel ?? 'safe';
    const pageSize = options.pageSize ?? 20;
    const maxItems = options.maxItems ?? 5000;
    const maxPages = options.maxPages ?? 50;
    const policy = options.policy ?? {};
    const warn = (message, detail) => options.logger?.(message, detail);
    const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    const parsed = parseStaticDoc(doc, options.url);
    const order = [];
    const items = new Map();
    const docs = [];
    let nextUrl = null;
    let loading = null;
    let truncated = false;
    const baseUrl = (() => {
        try {
            return new URL(options.url).origin;
        }
        catch {
            return undefined;
        }
    })();
    const cover = createCoverResolver({
        baseUrl,
        fetchBytes: async (url, headers) => {
            assertFetchableUrl(url, policy);
            const response = await fetchImpl(url, { headers: { ...(options.headers ?? {}), ...(headers ?? {}) } });
            if (!response.ok)
                throw new PppError('UPSTREAM_ERROR', `封面下载失败：HTTP ${response.status}`);
            return new Uint8Array(await response.arrayBuffer());
        },
    });
    function absorb(document, documentUrl) {
        const start = order.length;
        let hitCap = false;
        for (const raw of document.items) {
            if (!raw || typeof raw !== 'object')
                continue;
            const record = raw;
            const item = normalizeItem(record, { peerId: peerInfo.id, riskLevel });
            if (!item)
                continue;
            if (items.has(item.id))
                continue; // cross-page duplicates are skipped, first occurrence wins
            if (order.length >= maxItems) {
                hitCap = true;
                break;
            }
            items.set(item.id, record);
            order.push(item.id);
        }
        if (hitCap) {
            truncated = true;
            warn(`静态源条目超过上限（${maxItems}），后续文档不再加载`);
        }
        const resolvedNext = !hitCap && typeof document.next === 'string' && document.next
            ? new URL(document.next, documentUrl).toString()
            : null;
        docs.push({ url: documentUrl, start, next: resolvedNext });
        nextUrl = resolvedNext;
    }
    absorb(parsed, options.url);
    async function fetchDoc(target) {
        assertFetchableUrl(target, policy);
        const response = await fetchImpl(target, { headers: options.headers });
        if (!response.ok)
            throw new PppError('UPSTREAM_ERROR', `静态源分页加载失败：HTTP ${response.status}`);
        const json = (await response.json());
        // pagination pages may omit `peer`; only `items` + `next` are required
        if (!json || !Array.isArray(json.items))
            throw new PppError('UPSTREAM_CHANGED', '静态源分页结构已变化');
        return { items: json.items, next: json.next ?? null };
    }
    async function loadNext() {
        if (!nextUrl)
            return;
        if (loading)
            return loading;
        if (docs.length >= maxPages) {
            truncated = true;
            warn(`静态源超过 ${maxPages} 页上限，停止预取目录`);
            return;
        }
        const target = nextUrl;
        loading = (async () => {
            try {
                nextUrl = null;
                const page = await fetchDoc(target);
                absorb(page, target);
            }
            finally {
                loading = null;
            }
        })();
        return loading;
    }
    async function ensureLoaded(count) {
        while (order.length < count && nextUrl)
            await loadNext();
    }
    /** Local search never walks more than 50 documents / 5000 items (spec §4.5). */
    async function loadAll() {
        while (nextUrl &&
            docs.length < maxPages &&
            order.length < maxItems &&
            !truncated) {
            await loadNext();
        }
        if (nextUrl && (docs.length >= maxPages || order.length >= maxItems)) {
            truncated = true;
            warn(`本地搜索仅覆盖已加载的前 ${docs.length} 页 / ${order.length} 条`);
        }
    }
    /** On-demand document lookup: cursor is a document URL, nothing else. */
    async function ensureDoc(target) {
        const existing = docs.find((entry) => entry.url === target);
        if (existing)
            return existing;
        if (docs.length >= maxPages) {
            throw new PppError('INVALID_ARGUMENT', `目录过深：超过 ${maxPages} 页上限（${target}）`);
        }
        assertFetchableUrl(target, policy);
        const page = await fetchDoc(target);
        nextUrl = null;
        absorb(page, target);
        return docs[docs.length - 1];
    }
    function itemsOf(document) {
        const index = docs.indexOf(document);
        const end = index >= 0 && index + 1 < docs.length ? docs[index + 1].start : order.length;
        const out = [];
        for (const id of order.slice(document.start, end)) {
            const item = mapItem(items.get(id));
            if (item)
                out.push(item);
        }
        return out;
    }
    async function pageFor(cursor) {
        const document = cursor ? await ensureDoc(cursor) : docs[0];
        if (!document)
            return { items: [], next: null };
        return { items: itemsOf(document), next: document.next };
    }
    const mapItem = (raw) => {
        const item = normalizeItem(raw, { peerId: peerInfo.id, riskLevel });
        // v1.0：core 归一化产出的裸 urn 就地改写成带评级字母的条目地址（ppp://<字母>/<peer>/<item>）
        return item ? letterUrn(item) : null;
    };
    const peer = {
        id: peerInfo.id,
        name: peerInfo.name,
        protocol: 'ppp-static',
        riskLevel,
        priority: options.priority ?? 10,
        declaredTtlSec: options.declaredTtlSec,
        localSearch: true,
        insecure: options.insecure === true,
        endpoints: [{ id: 'static', url: options.url, label: '静态清单' }],
        docUrl: options.url,
        get loadedCount() {
            return order.length;
        },
        get loadTruncated() {
            return truncated;
        },
        has(capability) {
            return ['home', 'catalog', 'search', 'detail', 'media'].includes(capability);
        },
        async home() {
            await ensureLoaded(pageSize);
            const list = order.slice(0, pageSize).map((id) => mapItem(items.get(id))).filter((i) => i !== null);
            if (!list.length)
                return [];
            return [
                {
                    id: 'all',
                    title: peerInfo.name,
                    layout: 'row',
                    items: list,
                    more: order.length > pageSize || nextUrl !== null,
                },
            ];
        },
        async listSection(sectionId, cursor) {
            if (sectionId !== 'all')
                throw new PppError('NOT_FOUND', '未知分区');
            return pageFor(cursor);
        },
        async categories() {
            return [{ id: 'all', label: '全部' }];
        },
        async catalog(_categoryId, _sort, cursor) {
            return pageFor(cursor);
        },
        async search(query, _cursor) {
            const needle = query.trim().toLowerCase();
            if (!needle)
                return { items: [], next: null };
            // Local substring scan over every page this peer is allowed to load (capped).
            await loadAll();
            const hits = [];
            for (const id of order) {
                const raw = items.get(id);
                if (!raw)
                    continue;
                const item = mapItem(raw);
                if (!item)
                    continue;
                const haystack = [item.title, item.description ?? '', item.author?.name ?? '', ...(item.tags ?? [])]
                    .join(' ')
                    .toLowerCase();
                if (haystack.includes(needle))
                    hits.push(item);
            }
            // spec §4.6: local search is not paginated — `next` must be null.
            return { items: hits.slice(0, maxItems), next: null, total: hits.length };
        },
        async detail(itemId) {
            if (!items.has(itemId))
                await ensureLoaded(order.length + pageSize);
            const raw = items.get(itemId);
            if (!raw)
                throw new PppError('NOT_FOUND', `静态源中没有条目 ${itemId}`);
            const detail = normalizeDetail(raw, { peerId: peerInfo.id, riskLevel });
            if (!detail)
                throw new PppError('UPSTREAM_CHANGED', '静态条目结构无法归一化');
            // v1.0：urn 一律是带评级字母的条目地址（core 归一化产出的裸 urn 在此覆盖）
            return letterUrn(detail);
        },
        async playback(itemId, episodeId, codecs) {
            const detail = await peer.detail(itemId);
            for (const playlist of detail.playlists) {
                const episode = playlist.episodes.find((entry) => entry.id === episodeId);
                if (!episode)
                    continue;
                if (!episode.urls?.length)
                    throw new PppError('UPSTREAM_CHANGED', `分集 ${episodeId} 没有播放地址`);
                const streams = normalizeStreams(episode.urls);
                const order2 = codecs ?? [];
                streams.sort((a, b) => {
                    const ia = a.codec ? order2.indexOf(a.codec) : -1;
                    const ib = b.codec ? order2.indexOf(b.codec) : -1;
                    return (ia < 0 ? order2.length : ia) - (ib < 0 ? order2.length : ib);
                });
                const playback = { streams };
                if (episode.durationSec)
                    playback.durationSec = episode.durationSec;
                return playback;
            }
            throw new PppError('NOT_FOUND', `分集 ${episodeId} 不存在`);
        },
        resolveCover(image) {
            return cover.resolve(image);
        },
    };
    return peer;
}
//# sourceMappingURL=static.js.map