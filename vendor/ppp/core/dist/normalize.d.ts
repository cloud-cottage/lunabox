import type { PppCategory, PppComment, PppDetail, PppEpisode, PppImage, PppItem, PppPage, PppPlaylist, PppSection, PppStream, RiskLevel } from './types.js';
export interface NormalizeOptions {
    peerId: string;
    riskLevel?: RiskLevel;
    /** fallback title prefix for items without a usable title */
    titlePrefix?: string;
}
export declare function normalizeImage(value: unknown): PppImage | string | undefined;
/** Normalize an HPP item (or an L0 item) into the player-side view. */
export declare function normalizeItem(value: unknown, opts: NormalizeOptions): PppItem | null;
export declare function normalizeStreams(value: unknown): PppStream[];
export declare function inferFormat(url: string): string;
export declare function normalizeEpisode(value: unknown, fallbackIndex: number): PppEpisode | null;
export declare function normalizePlaylists(value: unknown): PppPlaylist[];
export declare function normalizeDetail(value: unknown, opts: NormalizeOptions): PppDetail | null;
export declare function normalizePage<T>(value: unknown, mapper: (entry: unknown, index: number) => T | null): PppPage<T>;
export declare function normalizeCursor(value: unknown): string | null;
export declare function normalizeSection(value: unknown, mapItem: (raw: unknown) => PppItem | null): PppSection | null;
export declare function normalizeCategory(value: unknown): PppCategory | null;
export declare function normalizeComment(value: unknown): PppComment | null;
/** mature:true ⇒ gray (off by default); explicit forbidden wins, never downgraded to safe. */
export declare function riskLevelFor(options: {
    mature?: boolean;
    riskLevel?: RiskLevel;
    forbidden?: boolean;
}): RiskLevel;
//# sourceMappingURL=normalize.d.ts.map