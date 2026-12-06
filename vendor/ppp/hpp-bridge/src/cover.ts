import type { AesCbcTransform, PppImage } from '@ppp/core';
import { base64ToBytes } from './bytes.js';

const dynamicImport = new Function('specifier', 'return import(specifier);') as (
  specifier: string,
) => Promise<any>;

async function loadNodeCrypto(): Promise<any> {
  const specifier = 'node:crypto';
  try {
    return await import(/* @vite-ignore */ specifier);
  } catch {
    return dynamicImport(specifier);
  }
}

/** Copy into a plain ArrayBuffer: WebCrypto/Blob reject SharedArrayBuffer-backed views. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

/**
 * AES-128-CBC (PKCS#7). `key`/`iv` are base64 of UTF-8 bytes, exactly like
 * huanguo-source.js: `key: base64(utf8('f5d965df75336270'))`.
 */
export async function decryptAesCbc(
  ciphertext: Uint8Array,
  transform: Pick<AesCbcTransform, 'key' | 'iv'>,
): Promise<Uint8Array> {
  const keyBytes = base64ToBytes(transform.key);
  const iv = base64ToBytes(transform.iv);
  if (keyBytes.length !== 16) throw new Error(`AES-128 key must be 16 bytes, got ${keyBytes.length}`);
  if (iv.length !== 16) throw new Error(`AES-CBC iv must be 16 bytes, got ${iv.length}`);

  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const key = await subtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-CBC' }, false, ['decrypt']);
    const plain = await subtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(iv) }, key, toArrayBuffer(ciphertext));
    return new Uint8Array(plain);
  }

  // Node (Vitest VM / old Node) has no global WebCrypto: use node:crypto's webcrypto,
  // then fall back to the synchronous decipher. Never executed in the browser.
  const nodeCrypto = await loadNodeCrypto();
  if (nodeCrypto?.webcrypto?.subtle) {
    const nodeSubtle = nodeCrypto.webcrypto.subtle as SubtleCrypto;
    const key = await nodeSubtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-CBC' }, false, ['decrypt']);
    const plain = await nodeSubtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(iv) }, key, toArrayBuffer(ciphertext));
    return new Uint8Array(plain);
  }
  const decipher = nodeCrypto.createDecipheriv('aes-128-cbc', keyBytes, iv);
  const head = decipher.update(ciphertext);
  const tail = decipher.final();
  const output = new Uint8Array(head.length + tail.length);
  output.set(head, 0);
  output.set(tail, head.length);
  return output;
}

/** Best-effort MIME sniff; blobs with a wrong type still render in <img> via SVG sniff. */
export function sniffImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 256)).trimStart();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'image/svg+xml';
  return 'image/jpeg';
}

export function bytesToDataUrl(bytes: Uint8Array, mime?: string): string {
  const type = mime ?? sniffImageMime(bytes);
  if (typeof Buffer !== 'undefined') return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${type};base64,${btoa(binary)}`;
}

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
export function createCoverResolver(options: CoverResolverOptions): CoverResolver {
  const cache = new Map<string, Promise<string | undefined>>();
  const maxEntries = options.maxEntries ?? 200;

  const resolveUrl = (url: string): string => {
    if (!options.baseUrl) return url;
    try {
      return new URL(url, options.baseUrl).toString();
    } catch {
      return url;
    }
  };

  async function load(image: PppImage): Promise<string | undefined> {
    const url = resolveUrl(image.url);
    const buffer = await options.fetchBytes(url, image.headers);
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (!image.transform) return url;
    const plain = await decryptAesCbc(bytes, image.transform);
    const mime = sniffImageMime(plain);
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
      return URL.createObjectURL(new Blob([toArrayBuffer(plain)], { type: mime }));
    }
    return bytesToDataUrl(plain, mime);
  }

  return {
    async resolve(image) {
      if (!image) return undefined;
      if (typeof image === 'string') return resolveUrl(image) ?? undefined;
      if (!image.url) return undefined;
      if (!image.transform) return resolveUrl(image.url);
      const key = `${image.url}|${image.transform.key}|${image.transform.iv}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const promise = load(image).catch((error) => {
        cache.delete(key);
        throw error;
      });
      cache.set(key, promise);
      if (cache.size > maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return promise;
    },
    clear() {
      cache.clear();
    },
  };
}
