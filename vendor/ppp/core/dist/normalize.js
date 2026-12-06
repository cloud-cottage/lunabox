const str = (value) => {
    if (typeof value !== 'string')
        return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
};
const positiveInt = (value) => {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : null;
};
export function normalizeImage(value) {
    if (typeof value === 'string') {
        const url = str(value);
        return url ? url : undefined;
    }
    if (!value || typeof value !== 'object')
        return undefined;
    const raw = value;
    const url = str(raw.url);
    if (!url)
        return undefined;
    const image = { url };
    const transform = raw.transform;
    if (transform && typeof transform === 'object' && transform.type === 'aes-cbc') {
        const key = str(transform.key);
        const iv = str(transform.iv);
        if (key && iv) {
            image.transform = {
                type: 'aes-cbc',
                key,
                iv,
                padding: transform.padding === 'pkcs7' || transform.padding === undefined ? 'pkcs7' : 'pkcs7',
            };
        }
    }
    if (raw.headers && typeof raw.headers === 'object') {
        image.headers = Object.fromEntries(Object.entries(raw.headers).filter(([, v]) => typeof v === 'string'));
    }
    return image;
}
function normalizeAuthor(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    const raw = value;
    const id = str(raw.id) ?? (positiveInt(raw.id) !== null ? String(positiveInt(raw.id)) : null);
    if (!id)
        return undefined;
    const author = { id, name: str(raw.name) ?? `作者 ${id}` };
    const avatar = normalizeImage(raw.avatar);
    if (avatar)
        author.avatar = avatar;
    const followers = positiveInt(raw.followers);
    if (followers)
        author.followers = followers;
    return author;
}
function normalizeStats(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    const raw = value;
    const stats = {};
    for (const key of ['plays', 'likes', 'favorites', 'comments']) {
        const num = positiveInt(raw[key]);
        if (num)
            stats[key] = num;
    }
    return Object.keys(stats).length ? stats : undefined;
}
/** Normalize an HPP item (or an L0 item) into the player-side view. */
export function normalizeItem(value, opts) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    const rawId = raw.id;
    const numericId = positiveInt(rawId);
    const stringId = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null;
    const id = stringId ?? (numericId !== null ? String(numericId) : null);
    if (!id)
        return null;
    const item = {
        urn: `ppp://${encodeURIComponent(opts.peerId)}/${encodeURIComponent(id)}`,
        peerId: opts.peerId,
        id,
        title: str(raw.title) ?? `${opts.titlePrefix ?? '作品'} ${id}`,
        type: str(raw.type) ?? 'short',
        riskLevel: opts.riskLevel ?? 'safe',
    };
    const cover = normalizeImage(raw.cover);
    if (cover)
        item.cover = cover;
    const description = str(raw.description) ?? str(raw.desc);
    if (description)
        item.description = description;
    if (Array.isArray(raw.tags)) {
        const tags = raw.tags.filter((t) => typeof t === 'string' && t.trim()).slice(0, 20);
        if (tags.length)
            item.tags = tags;
    }
    const score = Number(raw.score);
    if (Number.isFinite(score) && score > 0)
        item.score = Math.min(10, score);
    const episodeCount = positiveInt(raw.episodeCount ?? raw.episode_count);
    if (episodeCount)
        item.episodeCount = episodeCount;
    const total = positiveInt(raw.totalEpisodes ?? raw.total_episodes);
    if (total)
        item.totalEpisodes = total;
    if (raw.status === 'finished' || raw.status === 'ongoing')
        item.status = raw.status;
    const stats = normalizeStats(raw.stats);
    if (stats)
        item.stats = stats;
    const author = normalizeAuthor(raw.author);
    if (author)
        item.author = author;
    const entry = str(raw.entryEpisodeId);
    if (entry)
        item.entryEpisodeId = entry;
    return item;
}
export function normalizeStreams(value) {
    if (!Array.isArray(value))
        return [];
    const streams = [];
    for (const entry of value) {
        if (typeof entry === 'string') {
            if (!str(entry))
                continue;
            streams.push({ url: entry.trim(), kind: 'media', format: inferFormat(entry) });
            continue;
        }
        if (!entry || typeof entry !== 'object')
            continue;
        const raw = entry;
        const url = str(raw.url);
        if (!url)
            continue;
        const stream = {
            url,
            kind: str(raw.kind) ?? 'media',
            format: str(raw.format) ?? inferFormat(url),
        };
        const codec = str(raw.codec);
        if (codec)
            stream.codec = codec;
        const label = str(raw.label);
        if (label)
            stream.label = label;
        if (raw.headers && typeof raw.headers === 'object') {
            stream.headers = Object.fromEntries(Object.entries(raw.headers).filter(([, v]) => typeof v === 'string'));
        }
        streams.push(stream);
    }
    return streams;
}
export function inferFormat(url) {
    const clean = url.split(/[?#]/)[0].toLowerCase();
    if (clean.endsWith('.m3u8'))
        return 'hls';
    if (clean.endsWith('.mpd'))
        return 'dash';
    if (clean.endsWith('.mp4') || clean.endsWith('.m4v'))
        return 'mp4';
    return 'hls';
}
export function normalizeEpisode(value, fallbackIndex) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    const number = positiveInt(raw.episodeNumber ?? raw.ep_num ?? raw.index);
    const rawId = str(raw.id) ?? (number !== null ? String(number) : null);
    if (!rawId)
        return null;
    const index = positiveInt(raw.index) ?? fallbackIndex;
    const episode = {
        id: rawId,
        index,
        label: str(raw.label) ?? String(number ?? index),
    };
    if (number)
        episode.episodeNumber = number;
    const title = str(raw.title);
    if (title)
        episode.title = title;
    const duration = Number(raw.durationSec ?? raw.duration);
    if (Number.isFinite(duration) && duration > 0)
        episode.durationSec = duration;
    const urls = normalizeStreams(raw.urls);
    if (urls.length)
        episode.urls = urls;
    return episode;
}
export function normalizePlaylists(value) {
    let source = value;
    if (!Array.isArray(source))
        return [];
    const playlists = [];
    source.forEach((entry, playlistIndex) => {
        if (!entry || typeof entry !== 'object')
            return;
        const raw = entry;
        const episodesRaw = Array.isArray(raw.episodes) ? raw.episodes : [];
        const episodes = episodesRaw
            .map((episode, i) => normalizeEpisode(episode, i + 1))
            .filter((episode) => episode !== null);
        if (!episodes.length)
            return;
        const id = str(raw.id) ?? `pl-${playlistIndex + 1}`;
        playlists.push({
            id,
            kind: str(raw.kind) ?? (playlistIndex === 0 ? 'main' : 'extra'),
            label: str(raw.label) ?? (playlistIndex === 0 ? '正片' : `线路 ${playlistIndex + 1}`),
            episodes,
        });
    });
    return playlists;
}
export function normalizeDetail(value, opts) {
    const item = normalizeItem(value, opts);
    if (!item)
        return null;
    const raw = value;
    let playlists = normalizePlaylists(raw.playlists);
    if (!playlists.length)
        playlists = normalizePlaylists([{ id: 'main', kind: 'main', label: '正片', episodes: raw.episodes }]);
    const detail = { ...item, playlists };
    const created = str(raw.publishedAt) ?? str(raw.created_at);
    if (created) {
        const ts = Number(created);
        if (Number.isFinite(ts) && ts > 0)
            detail.publishedAt = ts;
        else {
            const parsed = Date.parse(created);
            if (Number.isFinite(parsed))
                detail.publishedAt = parsed;
        }
    }
    const year = Number(raw.year);
    if (Number.isFinite(year) && year > 1900)
        detail.year = year;
    else if (detail.publishedAt)
        detail.year = new Date(detail.publishedAt).getFullYear();
    if (raw.interaction && typeof raw.interaction === 'object') {
        const interaction = {};
        if (raw.interaction.liked === true)
            interaction.liked = true;
        if (raw.interaction.favorited === true || raw.interaction.collected === true)
            interaction.favorited = true;
        if (Object.keys(interaction).length)
            detail.interaction = interaction;
    }
    return detail;
}
export function normalizePage(value, mapper) {
    if (!value || typeof value !== 'object')
        return { items: [], next: null };
    const raw = value;
    const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
    const items = itemsRaw.map(mapper).filter((entry) => entry !== null);
    const page = { items, next: normalizeCursor(raw.next) };
    const total = positiveInt(raw.total);
    if (total)
        page.total = total;
    return page;
}
export function normalizeCursor(value) {
    if (value === null || value === undefined || value === '')
        return null;
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number')
        return String(value);
    try {
        return JSON.stringify(value);
    }
    catch {
        return null;
    }
}
export function normalizeSection(value, mapItem) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    const id = str(raw.id);
    if (!id)
        return null;
    const items = Array.isArray(raw.items) ? raw.items.map(mapItem).filter((i) => i !== null) : [];
    const section = {
        id,
        title: str(raw.title) ?? id,
        layout: str(raw.layout) ?? 'row',
        items,
    };
    if (raw.more === true)
        section.more = true;
    return section;
}
export function normalizeCategory(value) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    const id = str(raw.id);
    if (!id)
        return null;
    const category = { id, label: str(raw.label) ?? id };
    if (Array.isArray(raw.sorts)) {
        const sorts = raw.sorts
            .map((s) => s && typeof s === 'object' && str(s.id)
            ? { id: String(s.id), label: str(s.label) ?? String(s.id) }
            : null)
            .filter((s) => s !== null);
        if (sorts.length)
            category.sorts = sorts;
    }
    return category;
}
export function normalizeComment(value) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    const id = str(raw.id);
    const text = str(raw.text);
    if (!id || !text)
        return null;
    const author = { name: str(raw.author?.name) ?? str(raw.nickname) ?? '匿名' };
    const avatar = normalizeImage(raw.author?.avatar ?? raw.avatar);
    if (avatar)
        author.avatar = avatar;
    const comment = { id, author, text };
    const likes = positiveInt(raw.likes);
    if (likes)
        comment.likes = likes;
    if (raw.liked === true)
        comment.liked = true;
    const replyCount = positiveInt(raw.replyCount);
    if (replyCount)
        comment.replyCount = replyCount;
    if (raw.pinned === true)
        comment.pinned = true;
    const region = str(raw.region);
    if (region)
        comment.region = region;
    if (Array.isArray(raw.replies)) {
        const replies = raw.replies.map(normalizeComment).filter((c) => c !== null).slice(0, 3);
        if (replies.length)
            comment.replies = replies;
    }
    return comment;
}
/** mature:true ⇒ gray (off by default); explicit forbidden wins, never downgraded to safe. */
export function riskLevelFor(options) {
    if (options.forbidden || options.riskLevel === 'forbidden')
        return 'forbidden';
    if (options.mature === true)
        return 'gray';
    if (options.riskLevel)
        return options.riskLevel;
    return 'safe';
}
//# sourceMappingURL=normalize.js.map