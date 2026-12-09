// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 节目清单本地持久缓存（IndexedDB 优先，localStorage 兜底，最后退内存）。
 *
 * Kevin 2026-12-08 需求 ①：**加载过的节目清单要持久在本地，不要每次查看列表都重新加载。**
 *
 * 设计要点：
 *  1. **存储优先级**：IndexedDB（异步、容量大）→ localStorage（IDB 打不开 / 事务报错的降级）
 *     → 内存 Map（无存储环境，如 Node 单测；本会话有效，不落盘）。
 *     所有入口逐层 try/catch，**任何情况下都不向上抛**（缓存坏了最多等于没有缓存）。
 *  2. **key 规范**：`v1:<kind>:<scope>` —— 见 `stageKey` / `sectionKey` / `categoryKey` / `detailKey`。
 *     peer 集合参与 key，源集合一变就是另一条 key，不会串数据。
 *  3. **TTL**：列表 / 分区 / 分类页 10 分钟；详情 24 小时；超过 7 天一律当不存在（离线兜底窗口）。
 *  4. **LRU**：最多 300 条 / 20MB，超限从 `lastUsed` 最旧的开始淘汰。
 *  5. **stale-while-revalidate**：命中且新鲜 → 直接返回，不请求；命中但过期 → **先返回旧值**
 *     （调用方拿到即渲染，不白屏），后台静默 revalidate 并写回；未命中 → 正常取数后写盘。
 *     revalidate 失败一律静默（旧值保留），并有 10s 的失败退避，避免离线时每次渲染都打上游。
 *  6. **红线**：写入前过 `sanitizeForCache()` —— `urls` / `streams` / `streamUrl` / `headers` /
 *     `token` 一类字段**一律不入缓存**，带签名参数（`?t=` / `X-Amz-Signature=` …）与本地代理
 *     地址（`…/p?u=`）的字符串也丢掉。缓存里只有条目字段与原始 urn。
 *  7. **无痕 / 隐藏态**：复用 `state/mode` 的 `canWriteHistory()` 口径 —— 不写盘、命中也不回写
 *     （lastUsed 不动），读取本身不受限。
 */

import { canWriteHistory } from "../state/mode";

/* ---------------- 常量（TTL / 容量 / key 前缀） ---------------- */

/** key 版本前缀：形状或清洗规则变更时整体升版，旧缓存自然失效 */
export const KEY_PREFIX = "v1:";

/**
 * 列表 / 分区 / 分类页 / 分类索引 TTL：**24 小时**（Kevin 2026-12-09 定稿，与详情同档）。
 *
 * 口径变化：分类页这种内容一天内基本不变，10 分钟只会让人感觉「每次进 APP 都在加载」。
 * 注意 TTL 只决定**要不要后台刷新**，不决定能不能用：过期后仍然先给旧值（`cachedFetch` 的 SWR），
 * 真正「当没有」的边界是 `OFFLINE_MAX_AGE_MS`（7 天）。
 */
export const LIST_TTL_MS = 24 * 60 * 60 * 1000;

/** 详情 TTL：24 小时（详情字段变化少，分集地址反正不入缓存） */
export const DETAIL_TTL_MS = 24 * 60 * 60 * 1000;

/** 离线兜底窗口：超过 7 天的条目只当不存在（再旧的数据不值得给用户看） */
export const OFFLINE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** LRU 条数上限 */
export const MAX_ENTRIES = 300;

/** LRU 字节上限（按 UTF-8 字节计） */
export const MAX_BYTES = 20 * 1024 * 1024;

/** 命中后回写 `lastUsed` 的最小间隔（避免每次读都重写整条大列表） */
const TOUCH_AFTER_MS = 60 * 1000;

/** revalidate 失败后的退避时间（离线时别每次渲染都再打一次上游） */
const REVALIDATE_RETRY_MS = 10 * 1000;

/** localStorage 兜底时每条记录的键前缀（与 `KEY_PREFIX` 拼在一起） */
export const LS_PREFIX = "lnb.cache.";

const DB_NAME = "lunabox-list-cache";
const DB_VERSION = 1;
const STORE_ENTRIES = "entries";
const STORE_META = "meta";
const OPEN_TIMEOUT_MS = 2000;

/* ---------------- key 规范 ---------------- */

/** 首页舞台：`v1:stage:<peerIds 排序拼接>`（peer 集合变化 = 不同 key） */
export function stageKey(peerIds: readonly string[] = []): string {
  return `${KEY_PREFIX}stage:${[...peerIds].filter(Boolean).sort().join(",")}`;
}

/** 分区：`v1:section:<peerIds 排序拼接>` */
export function sectionKey(peerIds: readonly string[] = []): string {
  return `${KEY_PREFIX}section:${[...peerIds].filter(Boolean).sort().join(",")}`;
}

/** 分类索引：`v1:cats:<peerIds 排序拼接>`（Kevin 2026-12-09：分类页冷启动不该再取一次分类表） */
export function categoriesKey(peerIds: readonly string[] = []): string {
  return `${KEY_PREFIX}cats:${[...peerIds].filter(Boolean).sort().join(",")}`;
}

/** 分类页：`v1:cat:<peerId>:<categoryId>:<sort>:<cursor>` */
export function categoryKey(
  peerId: string,
  categoryId: string,
  sort: string,
  cursor: string | null = null,
): string {
  return `${KEY_PREFIX}cat:${peerId}:${categoryId}:${sort}:${cursor ?? ""}`;
}

/** 详情：`v1:detail:<urn>`（urn 原样，不含任何地址 / 签名） */
export function detailKey(urn: string): string {
  return `${KEY_PREFIX}detail:${urn}`;
}

/* ---------------- 敏感字段清洗（红线：token / 代理地址 / 签名 URL 不入缓存） ---------------- */

/** 整个键丢弃：分集 / 线路地址，以及可能带鉴权的头 */
const DROP_KEYS = new Set([
  "urls",
  "streams",
  "headers",
  "token",
  "accessToken",
  "secret",
  "signature",
  "sign",
]);

const TOKEN_KEY_RE = /^(access_?token|token|signature|sign|secret|api_?key)$/i;

/** `?t=` / `?token=` / `X-Amz-Signature=` 一类签名参数 */
const SIGNED_QUERY_RE = /(^|[?&])(t|token|sig|sign|signature|x-amz-signature|x-amz-credential)=/i;

/** 本地代理地址：`http://127.0.0.1:<port>/p?u=…&t=…` */
const PROXY_URL_RE = /\/p\?u=|127\.0\.0\.1:\d+\/p\?/i;

function isSensitiveString(value: string): boolean {
  return SIGNED_QUERY_RE.test(value) || PROXY_URL_RE.test(value);
}

/**
 * 写盘前的深拷贝 + 清洗：丢掉 `urls / streams / streamUrl / headers / token…` 这些键，
 * 以及带签名参数或本地代理地址的字符串。**封面地址（`cover.url`）保留** —— 它不是流地址，
 * 卡片离线时还要靠它出图；真带上签名参数时会被字符串规则一并丢掉（宁可没图，不漏签名）。
 */
export function sanitizeForCache(value: unknown, depth = 0): unknown {
  if (depth > 12) return undefined;
  if (value === null) return null;
  const type = typeof value;
  if (type === "string") return isSensitiveString(value as string) ? undefined : value;
  if (type === "number" || type === "boolean") return value;
  if (type !== "object") return undefined;
  if (Array.isArray(value)) {
    return (value as unknown[]).map((entry) => sanitizeForCache(entry, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (DROP_KEYS.has(key) || TOKEN_KEY_RE.test(key)) continue;
    const next = sanitizeForCache(entry, depth + 1);
    if (next === undefined) continue;
    // 播放地址一律不入缓存；空串（舞台条目的占位值）保留，形状与未缓存时一致
    if (key === "streamUrl" && next !== "") continue;
    out[key] = next;
  }
  return out;
}

/* ---------------- 后端抽象 ---------------- */

export type CacheEntry<T = unknown> = {
  key: string;
  /** 写入时间（TTL 从这里算） */
  savedAt: number;
  /** 最近一次使用（LRU 排序用） */
  lastUsed: number;
  ttlMs: number;
  /** 数据序列化后的字节数 */
  size: number;
  data: T;
};

export type CacheMeta = { key: string; lastUsed: number; size: number };

/** 存储后端：IDB / localStorage / 内存三选一，形状一致 */
export type CacheBackend = {
  readonly name: "indexeddb" | "localstorage" | "memory";
  get(key: string): Promise<CacheEntry | null>;
  /** `json` 是 `data` 的序列化结果（localStorage 后端直接拼进记录，避免二次序列化） */
  put(entry: CacheEntry, json: string): Promise<void>;
  remove(key: string): Promise<void>;
  removePrefix(prefix: string): Promise<number>;
  clear(): Promise<number>;
  meta(): Promise<CacheMeta[]>;
};

/** 内存后端：无存储环境（Node 单测 / 存储全被禁）时的兜底，本会话有效 */
export function createMemoryBackend(): CacheBackend {
  const store = new Map<string, CacheEntry>();
  return {
    name: "memory",
    async get(key) {
      const hit = store.get(key);
      return hit ? { ...hit } : null;
    },
    async put(entry) {
      store.set(entry.key, { ...entry });
    },
    async remove(key) {
      store.delete(key);
    },
    async removePrefix(prefix) {
      let removed = 0;
      for (const key of [...store.keys()]) {
        if (!key.startsWith(prefix)) continue;
        store.delete(key);
        removed += 1;
      }
      return removed;
    },
    async clear() {
      const count = store.size;
      store.clear();
      return count;
    },
    async meta() {
      return [...store.values()].map(({ key, lastUsed, size }) => ({ key, lastUsed, size }));
    },
  };
}

/* ---------------- localStorage 后端 ---------------- */

function lsStorage(): Storage | null {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    return ls && typeof ls.getItem === "function" ? ls : null;
  } catch {
    return null;
  }
}

/** 记录头（固定字段顺序，meta() 只扫前 ~200 字就能读出 lastUsed / size） */
const LS_HEAD_RE = /^\{"savedAt":(\d+),"lastUsed":(\d+),"ttlMs":(\d+),"size":(\d+),/;

type LsRecord = {
  savedAt?: unknown;
  lastUsed?: unknown;
  ttlMs?: unknown;
  size?: unknown;
  data?: unknown;
};

function createLocalStorageBackend(ls: Storage): CacheBackend {
  const fullKey = (key: string) => LS_PREFIX + key;

  function eachKey(visit: (stored: string, key: string) => void): void {
    const keys: string[] = [];
    try {
      for (let i = 0; i < ls.length; i += 1) {
        const stored = ls.key(i);
        if (stored && stored.startsWith(LS_PREFIX)) keys.push(stored);
      }
    } catch {
      return;
    }
    for (const stored of keys) visit(stored, stored.slice(LS_PREFIX.length));
  }

  return {
    name: "localstorage",
    async get(key) {
      try {
        const raw = ls.getItem(fullKey(key));
        if (!raw) return null;
        const parsed = JSON.parse(raw) as LsRecord | null;
        if (!parsed || typeof parsed !== "object") return null;
        if (typeof parsed.savedAt !== "number" || !("data" in parsed)) return null;
        return {
          key,
          savedAt: parsed.savedAt,
          lastUsed: typeof parsed.lastUsed === "number" ? parsed.lastUsed : parsed.savedAt,
          ttlMs: typeof parsed.ttlMs === "number" ? parsed.ttlMs : 0,
          size: typeof parsed.size === "number" ? parsed.size : 0,
          data: parsed.data,
        };
      } catch {
        // 坏 JSON / 存储不可读：当没这条
        return null;
      }
    },
    async put(entry, json) {
      try {
        // 手拼记录：`data` 已经是 json，避免把大列表再序列化一遍
        const raw = `{"savedAt":${entry.savedAt},"lastUsed":${entry.lastUsed},"ttlMs":${entry.ttlMs},"size":${entry.size},"data":${json}}`;
        ls.setItem(fullKey(entry.key), raw);
      } catch {
        // 配额满 / 隐私模式：本会话内不再尝试
      }
    },
    async remove(key) {
      try {
        ls.removeItem(fullKey(key));
      } catch {
        /* ignore */
      }
    },
    async removePrefix(prefix) {
      let removed = 0;
      eachKey((stored, key) => {
        if (!key.startsWith(prefix)) return;
        try {
          ls.removeItem(stored);
          removed += 1;
        } catch {
          /* ignore */
        }
      });
      return removed;
    },
    async clear() {
      let removed = 0;
      eachKey((stored) => {
        try {
          ls.removeItem(stored);
          removed += 1;
        } catch {
          /* ignore */
        }
      });
      return removed;
    },
    async meta() {
      const out: CacheMeta[] = [];
      eachKey((stored, key) => {
        let raw: string | null = null;
        try {
          raw = ls.getItem(stored);
        } catch {
          raw = null;
        }
        if (!raw) return;
        const head = LS_HEAD_RE.exec(raw.slice(0, 200));
        if (!head) return;
        out.push({ key, lastUsed: Number(head[2]), size: Number(head[4]) });
      });
      return out;
    },
  };
}

/* ---------------- IndexedDB 后端 ---------------- */

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(db);
    };
    try {
      const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
      if (!idb || typeof idb.open !== "function") {
        done(null);
        return;
      }
      timer = setTimeout(() => done(null), OPEN_TIMEOUT_MS);
      const request = idb.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        try {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
            db.createObjectStore(STORE_ENTRIES, { keyPath: "key" });
          }
          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META, { keyPath: "key" });
          }
        } catch {
          /* 建库失败：onsuccess 之后的操作会逐条失败并降级 */
        }
      };
      request.onsuccess = () => done(request.result);
      request.onerror = () => done(null);
      // 别的标签页占着旧版本：别死等，直接降级
      request.onblocked = () => done(null);
    } catch {
      done(null);
    }
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("idb request failed"));
  });
}

function idbTx(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  fill: (tx: IDBTransaction) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(stores, mode);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("idb tx failed"));
      tx.onabort = () => reject(tx.error ?? new Error("idb tx aborted"));
      fill(tx);
    } catch (err) {
      reject(err);
    }
  });
}

async function idbAllKeys(db: IDBDatabase, store: string): Promise<IDBValidKey[]> {
  const tx = db.transaction(store, "readonly");
  return idbRequest(tx.objectStore(store).getAllKeys());
}

function createIdbBackend(db: IDBDatabase): CacheBackend {
  return {
    name: "indexeddb",
    async get(key) {
      const tx = db.transaction(STORE_ENTRIES, "readonly");
      const value = await idbRequest<CacheEntry | undefined>(
        tx.objectStore(STORE_ENTRIES).get(key),
      );
      if (!value || typeof value !== "object") return null;
      return value;
    },
    async put(entry) {
      await idbTx(db, [STORE_ENTRIES, STORE_META], "readwrite", (tx) => {
        tx.objectStore(STORE_ENTRIES).put(entry);
        tx.objectStore(STORE_META).put({
          key: entry.key,
          lastUsed: entry.lastUsed,
          size: entry.size,
        });
      });
    },
    async remove(key) {
      await idbTx(db, [STORE_ENTRIES, STORE_META], "readwrite", (tx) => {
        tx.objectStore(STORE_ENTRIES).delete(key);
        tx.objectStore(STORE_META).delete(key);
      });
    },
    async removePrefix(prefix) {
      const keys = (await idbAllKeys(db, STORE_ENTRIES)).filter(
        (key): key is string => typeof key === "string" && key.startsWith(prefix),
      );
      if (keys.length === 0) return 0;
      await idbTx(db, [STORE_ENTRIES, STORE_META], "readwrite", (tx) => {
        for (const key of keys) {
          tx.objectStore(STORE_ENTRIES).delete(key);
          tx.objectStore(STORE_META).delete(key);
        }
      });
      return keys.length;
    },
    async clear() {
      const count = await idbRequest<number>(
        db.transaction(STORE_ENTRIES, "readonly").objectStore(STORE_ENTRIES).count(),
      );
      await idbTx(db, [STORE_ENTRIES, STORE_META], "readwrite", (tx) => {
        tx.objectStore(STORE_ENTRIES).clear();
        tx.objectStore(STORE_META).clear();
      });
      return count;
    },
    async meta() {
      const tx = db.transaction(STORE_META, "readonly");
      const rows = await idbRequest<CacheMeta[]>(tx.objectStore(STORE_META).getAll());
      return rows.filter(
        (row) => row && typeof row.key === "string" && typeof row.lastUsed === "number",
      );
    },
  };
}

/* ---------------- 后端选择 / 降级 ---------------- */

let backendPromise: Promise<CacheBackend> | null = null;
let backendOverride: CacheBackend | null = null;

async function pickBackend(): Promise<CacheBackend> {
  if (backendOverride) return backendOverride;
  const db = await openIdb();
  if (db) return createIdbBackend(db);
  const ls = lsStorage();
  if (ls) return createLocalStorageBackend(ls);
  return createMemoryBackend();
}

function resolveBackend(): Promise<CacheBackend> {
  if (backendOverride) return Promise.resolve(backendOverride);
  if (!backendPromise) {
    backendPromise = pickBackend().catch(() => createMemoryBackend());
  }
  return backendPromise;
}

/** 当前后端在单次操作上失败（IDB 事务报错等）→ 本会话降级到 localStorage / 内存 */
async function degradeBackend(): Promise<void> {
  if (backendOverride) return;
  try {
    const current = await resolveBackend();
    if (current.name !== "indexeddb") return;
  } catch {
    /* ignore */
  }
  const ls = lsStorage();
  backendPromise = Promise.resolve(ls ? createLocalStorageBackend(ls) : createMemoryBackend());
}

/** 所有后端操作都从这里过：失败一律吞掉并降级，绝不向上抛 */
async function withBackend<T>(fn: (backend: CacheBackend) => Promise<T>, onError: T): Promise<T> {
  try {
    return await fn(await resolveBackend());
  } catch {
    await degradeBackend().catch(() => undefined);
    return onError;
  }
}

/* ---------------- 读写核心 ---------------- */

function canWrite(): boolean {
  try {
    return canWriteHistory();
  } catch {
    return false;
  }
}

function byteSize(text: string): number {
  try {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
  } catch {
    /* ignore */
  }
  return text.length * 2;
}

async function readEntry(key: string): Promise<CacheEntry | null> {
  const entry = await withBackend((backend) => backend.get(key), null);
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt)) return null;
  return entry;
}

async function removeEntry(key: string): Promise<void> {
  await withBackend((backend) => backend.remove(key), undefined);
}

/** 过期条目的清理同样算「写盘」：无痕 / 隐藏态不删（只是本次不采用） */
function pruneEntry(key: string): Promise<void> {
  if (!canWrite()) return Promise.resolve();
  return removeEntry(key);
}

async function writeEntry<T>(key: string, ttlMs: number, data: T): Promise<void> {
  // 红线：无痕 / 隐藏态零写入
  if (!canWrite()) return;
  let json: string;
  let clean: unknown;
  try {
    clean = sanitizeForCache(data);
    if (clean === undefined) return;
    json = JSON.stringify(clean);
  } catch {
    // 序列化失败（循环引用 / BigInt …）：跳过写盘
    return;
  }
  if (!json) return;
  const size = byteSize(json);
  if (size > MAX_BYTES) return;
  const now = Date.now();
  const entry: CacheEntry = { key, savedAt: now, lastUsed: now, ttlMs, size, data: clean };
  const ok = await withBackend(async (backend) => {
    await backend.put(entry, json);
    return true;
  }, false);
  if (!ok) return;
  await evictIfNeeded();
}

/** LRU 淘汰：条数或总字节超限时，从 `lastUsed` 最旧的开始删 */
async function evictIfNeeded(): Promise<void> {
  const metas = await withBackend((backend) => backend.meta(), [] as CacheMeta[]);
  if (metas.length === 0) return;
  let total = 0;
  for (const meta of metas) total += Math.max(0, meta.size || 0);
  if (metas.length <= MAX_ENTRIES && total <= MAX_BYTES) return;
  const oldestFirst = [...metas].sort((a, b) => a.lastUsed - b.lastUsed);
  let count = metas.length;
  for (const meta of oldestFirst) {
    if (count <= MAX_ENTRIES && total <= MAX_BYTES) break;
    await removeEntry(meta.key);
    count -= 1;
    total -= Math.max(0, meta.size || 0);
  }
}

/** 读缓存（不看 TTL，只看 7 天离线窗口）：离线兜底 / 首屏直出用 */
export async function readCached<T>(key: string): Promise<T | null> {
  const entry = await readEntry(key);
  if (!entry) return null;
  const age = Math.max(0, Date.now() - entry.savedAt);
  if (age > OFFLINE_MAX_AGE_MS) {
    await pruneEntry(key);
    return null;
  }
  return entry.data as T;
}

/** 命中后顺手更新 lastUsed（一分钟一次就够；无痕态不写） */
function touch(entry: CacheEntry): void {
  if (!canWrite()) return;
  const now = Date.now();
  if (now - entry.lastUsed < TOUCH_AFTER_MS) return;
  const next: CacheEntry = { ...entry, lastUsed: now };
  void withBackend(
    (backend) => {
      let json: string;
      try {
        json = JSON.stringify(next.data);
      } catch {
        json = "";
      }
      if (!json) return Promise.resolve();
      return backend.put(next, json);
    },
    undefined,
  );
}

const revalidating = new Map<string, Promise<void>>();
const revalidateFailedAt = new Map<string, number>();

/** 后台刷新：失败静默（旧值保留），同一 key 同时只跑一份 */
function revalidate<T>(key: string, ttlMs: number, fetcher: () => Promise<T>): Promise<void> {
  const running = revalidating.get(key);
  if (running) return running;
  const failedAt = revalidateFailedAt.get(key);
  if (failedAt !== undefined && Date.now() - failedAt < REVALIDATE_RETRY_MS) {
    return Promise.resolve();
  }
  let task!: Promise<void>;
  task = (async () => {
    try {
      const data = await fetcher();
      await writeEntry(key, ttlMs, data);
      revalidateFailedAt.delete(key);
    } catch {
      revalidateFailedAt.set(key, Date.now());
    } finally {
      if (revalidating.get(key) === task) revalidating.delete(key);
    }
  })();
  revalidating.set(key, task);
  return task;
}

/** 等所有后台 revalidate 落定（测试 / 退出前收尾用） */
export async function flushRevalidations(): Promise<void> {
  await Promise.allSettled([...revalidating.values()]);
}

export type CachedFetchOpts = {
  /** 无视新鲜度强制后台刷新（首屏仍返回旧值） */
  force?: boolean;
};

/**
 * stale-while-revalidate 取数：
 *  - 命中且新鲜 → 直接返回缓存，**不发请求**；
 *  - 命中但过期（仍在 7 天内）→ **先返回旧值**，后台刷新写回；
 *  - 未命中 / 超过 7 天 → 调 `fetcher`，成功后写盘（失败原样抛出，不缓存失败）。
 */
export async function cachedFetch<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  opts: CachedFetchOpts = {},
): Promise<T> {
  const entry = await readEntry(key);
  if (entry) {
    const age = Math.max(0, Date.now() - entry.savedAt);
    if (age <= OFFLINE_MAX_AGE_MS) {
      touch(entry);
      if (!opts.force && age <= ttlMs) return entry.data as T;
      void revalidate(key, ttlMs, fetcher);
      return entry.data as T;
    }
    // 超过 7 天：只当不存在（无痕态下连这条过期记录也不删）
    await pruneEntry(key);
  }
  const data = await fetcher();
  await writeEntry(key, ttlMs, data);
  return data;
}

/* ---------------- 失效 ---------------- */

/**
 * 按 kind / 前缀失效：
 *  - `invalidate("cat")` → 清掉所有分类页；
 *  - `invalidate("cat:demo-l0")` → 只清这个源；
 *  - `invalidate("detail:ppp://…")` → 只清这条详情（整键命中）。
 */
export async function invalidate(kindOrPrefix: string): Promise<void> {
  const raw = kindOrPrefix.trim();
  revalidating.clear();
  revalidateFailedAt.clear();
  if (!raw || raw === KEY_PREFIX) {
    await invalidateAll();
    return;
  }
  const base = raw.startsWith(KEY_PREFIX) ? raw : KEY_PREFIX + raw;
  // 1) 整键：`detail:<urn>` 这类没有子键的 key
  await withBackend((backend) => backend.remove(base), undefined);
  // 2) 前缀：`cat:demo-l0` → `v1:cat:demo-l0:`
  await withBackend(
    (backend) => backend.removePrefix(base.endsWith(":") ? base : `${base}:`),
    0,
  );
}

/** 清空整份清单缓存（源增删改 / 「清空缓存」按钮） */
export async function invalidateAll(): Promise<void> {
  revalidating.clear();
  revalidateFailedAt.clear();
  await withBackend((backend) => backend.clear(), 0);
}

/* ---------------- 测试钩子 ---------------- */

/**
 * 注入后端（`null` = 恢复「IDB → localStorage → 内存」的自动选择）。
 * 只给单测用：Node 环境没有 IDB / localStorage，靠它喂内存后端或假的存储。
 */
export function __setBackendForTests(backend: CacheBackend | null): void {
  backendOverride = backend;
  backendPromise = null;
  revalidating.clear();
  revalidateFailedAt.clear();
}
