export type Protocol = 'hpp' | 'ppp' | 'ppp-static';
export type RiskLevel = 'safe' | 'gray' | 'forbidden';
/** Image transform the host must apply before the image can be displayed. */
export interface AesCbcTransform {
    type: 'aes-cbc';
    /** base64 of the UTF-8 key bytes (16 bytes after decoding) */
    key: string;
    /** base64 of the UTF-8 IV bytes (16 bytes after decoding) */
    iv: string;
    padding?: 'pkcs7';
}
export type ImageTransform = AesCbcTransform;
export interface PppImage {
    url: string;
    transform?: ImageTransform;
    headers?: Record<string, string>;
}
export interface PppStats {
    plays?: number;
    likes?: number;
    favorites?: number;
    comments?: number;
}
export interface PppAuthor {
    id: string;
    name: string;
    avatar?: PppImage | string;
    followers?: number;
}
export interface PppItem {
    /** ppp://<peerId>/<itemId> */
    urn: string;
    peerId: string;
    id: string;
    title: string;
    /** open short tag: 'short' | 'movie' | 'series' | ... — never a closed enum */
    type: string;
    cover?: PppImage | string;
    description?: string;
    tags?: string[];
    score?: number;
    episodeCount?: number;
    totalEpisodes?: number;
    status?: 'ongoing' | 'finished';
    stats?: PppStats;
    author?: PppAuthor;
    entryEpisodeId?: string;
    riskLevel: RiskLevel;
}
export interface PppEpisode {
    id: string;
    index: number;
    label: string;
    episodeNumber?: number;
    title?: string;
    durationSec?: number;
    /** L0 static sources inline their playback candidates here */
    urls?: PppStream[];
}
export interface PppPlaylist {
    id: string;
    kind: string;
    label: string;
    episodes: PppEpisode[];
}
export interface PppDetail extends PppItem {
    playlists: PppPlaylist[];
    year?: number;
    publishedAt?: number;
    interaction?: {
        liked?: boolean;
        favorited?: boolean;
    };
}
export interface PppStream {
    url: string;
    kind: string;
    format: string;
    codec?: string;
    label?: string;
    headers?: Record<string, string>;
}
export interface PppPlayback {
    streams: PppStream[];
    durationSec?: number;
}
export interface PppPage<T> {
    items: T[];
    /** opaque cursor, passed through untouched by the Runtime */
    next: string | null;
    total?: number;
}
export interface PppSection {
    id: string;
    title: string;
    layout: string;
    items: PppItem[];
    more?: boolean;
}
export interface PppCategory {
    id: string;
    label: string;
    sorts?: {
        id: string;
        label: string;
    }[];
}
export interface PppEndpoint {
    id: string;
    url: string;
    label: string;
}
export interface PppComment {
    id: string;
    author: {
        name: string;
        avatar?: PppImage | string;
    };
    text: string;
    likes?: number;
    liked?: boolean;
    replyCount?: number;
    pinned?: boolean;
    region?: string;
    replies?: PppComment[];
}
export type Capability = 'endpoints' | 'home' | 'feed' | 'catalog' | 'search' | 'detail' | 'media' | 'comments';
/** Capabilities where retrying another peer cannot corrupt state. */
export declare const CROSS_PEER_CAPABILITIES: readonly Capability[];
export declare const DEFAULT_TIMEOUTS: Record<Capability, number>;
//# sourceMappingURL=types.d.ts.map