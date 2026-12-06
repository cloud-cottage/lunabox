import type { AesCbcTransform, PppImage } from '@ppp/core';
/**
 * AES-128-CBC (PKCS#7). `key`/`iv` are base64 of UTF-8 bytes, exactly like
 * huanguo-source.js: `key: base64(utf8('f5d965df75336270'))`.
 */
export declare function decryptAesCbc(ciphertext: Uint8Array, transform: Pick<AesCbcTransform, 'key' | 'iv'>): Promise<Uint8Array>;
/** Best-effort MIME sniff; blobs with a wrong type still render in <img> via SVG sniff. */
export declare function sniffImageMime(bytes: Uint8Array): string;
export declare function bytesToDataUrl(bytes: Uint8Array, mime?: string): string;
export interface CoverResolverOptions {
    fetchBytes: (url: string, headers?: Record<string, string>) => Promise<Uint8Array | ArrayBuffer>;
    /** resolve relative cover URLs against the peer's own base URL */
    baseUrl?: string;
    maxEntries?: number;
}
export interface CoverResolver {
    resolve(image: PppImage | string | undefined): Promise<string | undefined>;
    clear(): void;
}
/**
 * Decrypting covers produces an object URL; without caching every re-render would
 * download + decrypt again (and leak object URLs), so results are memoized by URL.
 */
export declare function createCoverResolver(options: CoverResolverOptions): CoverResolver;
//# sourceMappingURL=cover.d.ts.map