// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 单测：节目清单本地缓存（TTL / SWR / LRU / 无痕 / 降级 / 红线清洗）。
 *
 * 环境：vitest 的 node 环境（没有 IndexedDB / localStorage），所以
 *  - 默认走内存后端（`createMemoryBackend`）；
 *  - 降级与存储路径用测试内自带的 fake Storage / fake IndexedDB 覆盖 globalThis。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMode } from "../state/mode";
import {
  DETAIL_TTL_MS,
  KEY_PREFIX,
  LIST_TTL_MS,
  LS_PREFIX,
  MAX_ENTRIES,
  OFFLINE_MAX_AGE_MS,
  __setBackendForTests,
  cachedFetch,
  categoriesKey,
  categoryKey,
  createMemoryBackend,
  detailKey,
  flushRevalidations,
  invalidate,
  invalidateAll,
  readCached,
  sectionKey,
  stageKey,
} from "./listCache";

/* ---------------- 时间 / 环境夹具 ---------------- */

let now = 1_700_000_000_000;
let nowSpy: { mockRestore: () => void } | null = null;

beforeEach(() => {
  now = 1_700_000_000_000;
  nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
  setMode("normal");
  __setBackendForTests(createMemoryBackend());
});

afterEach(() => {
  nowSpy?.mockRestore();
  nowSpy = null;
  setMode("normal");
  __setBackendForTests(null);
  removeFakeLocalStorage();
  removeFakeIndexedDb();
});

/* ---------------- fake Storage ---------------- */

type FakeStorage = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  keys(): string[];
  dump(): Record<string, string>;
};

function installFakeLocalStorage(): FakeStorage {
  const map = new Map<string, string>();
  const storage: FakeStorage = {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    keys() {
      return [...map.keys()];
    },
    dump() {
      return Object.fromEntries(map);
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  return storage;
}

function removeFakeLocalStorage(): void {
  try {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    /* ignore */
  }
}

/* ---------------- fake IndexedDB（只实现 listCache 用到的那一小撮） ---------------- */

function installFakeIndexedDb(): { storeSize(name: string): number } {
  const stores = new Map<string, Map<string, unknown>>();
  const storeMap = (name: string): Map<string, unknown> => {
    let map = stores.get(name);
    if (!map) {
      map = new Map<string, unknown>();
      stores.set(name, map);
    }
    return map;
  };
  const requestOf = <T,>(result: T): unknown => {
    const req = { result: undefined as T | undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      req.result = result;
      (req.onsuccess as ((ev: unknown) => void) | null)?.({ target: req });
    });
    return req;
  };
  const makeStore = (name: string, meta: boolean) => ({
    keyPath: "key",
    get(key: string) {
      return requestOf(meta ? storeMap(name).get(key) : storeMap(name).get(key));
    },
    put(value: unknown) {
      const record = value as { key: string };
      storeMap(name).set(record.key, value);
      return requestOf(record.key);
    },
    delete(key: string) {
      storeMap(name).delete(key);
      return requestOf(undefined);
    },
    clear() {
      storeMap(name).clear();
      return requestOf(undefined);
    },
    getAll() {
      return requestOf([...storeMap(name).values()]);
    },
    getAllKeys() {
      return requestOf([...storeMap(name).keys()]);
    },
    count() {
      return requestOf(storeMap(name).size);
    },
  });
  const factory = {
    open() {
      const req = {
        result: undefined as unknown,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: (name: string) => stores.has(name) },
          createObjectStore(name: string) {
            storeMap(name);
            return { name };
          },
          transaction(names: string | string[], _mode?: string) {
            const list = Array.isArray(names) ? names : [names];
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore(name: string) {
                if (!list.includes(name)) throw new Error(`不在事务里：${name}`);
                return makeStore(name, name === "meta");
              },
            };
            queueMicrotask(() => {
              (tx.oncomplete as ((ev: unknown) => void) | null)?.({ target: tx });
            });
            return tx;
          },
          close() {
            /* no-op */
          },
        };
        req.result = db;
        (req.onupgradeneeded as ((ev: unknown) => void) | null)?.({ target: req });
        (req.onsuccess as ((ev: unknown) => void) | null)?.({ target: req });
      });
      return req;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", { value: factory, configurable: true });
  return { storeSize: (name: string) => stores.get(name)?.size ?? 0 };
}

function removeFakeIndexedDb(): void {
  try {
    delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  } catch {
    /* ignore */
  }
}

/* ---------------- key 规范 ---------------- */

describe("listCache key 规范", () => {
  it("stage / section 按 peerIds 排序拼接：集合相同则 key 相同，集合变化则换 key", () => {
    expect(stageKey(["b", "a"])).toBe(stageKey(["a", "b"]));
    expect(stageKey(["a", "b"])).not.toBe(stageKey(["a"]));
    expect(stageKey(["a", "b"])).not.toBe(stageKey(["a", "c"]));
    expect(stageKey(["a"])).toBe(`${KEY_PREFIX}stage:a`);
    expect(sectionKey(["a"])).toBe(`${KEY_PREFIX}section:a`);
  });

  it("分类页 key 带上 peer / 分类 / 排序 / 游标", () => {
    expect(categoryKey("p", "c", "new", null)).toBe(`${KEY_PREFIX}cat:p:c:new:`);
    expect(categoryKey("p", "c", "hot", "10")).toBe(`${KEY_PREFIX}cat:p:c:hot:10`);
  });

  it("详情 key 用原始 urn", () => {
    expect(detailKey("ppp://i/demo/x")).toBe(`${KEY_PREFIX}detail:ppp://i/demo/x`);
  });
});

/* ---------------- TTL / 命中 / 未命中 ---------------- */

describe("listCache 命中与 TTL", () => {
  it("未命中：取数后写盘，readCached 能读到", async () => {
    const key = stageKey(["a"]);
    expect(await readCached(key)).toBeNull();
    const fetcher = vi.fn(async () => ({ items: [1, 2, 3] }));
    const data = await cachedFetch(key, LIST_TTL_MS, fetcher);
    expect(data).toEqual({ items: [1, 2, 3] });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readCached(key)).toEqual({ items: [1, 2, 3] });
  });

  it("命中且新鲜：第二次调用不再执行 fetcher", async () => {
    const key = categoryKey("p", "c", "new", null);
    const fetcher = vi.fn(async () => ({ items: ["x"] }));
    const first = await cachedFetch(key, LIST_TTL_MS, fetcher);
    now += LIST_TTL_MS - 1;
    const second = await cachedFetch(key, LIST_TTL_MS, fetcher);
    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("TTL 边界：恰好等于 TTL 仍算新鲜，超 1ms 才走 revalidate", async () => {
    const key = detailKey("ppp://i/p/1");
    const fetcher = vi.fn(async () => ({ n: 1 }));
    await cachedFetch(key, DETAIL_TTL_MS, fetcher);

    now += DETAIL_TTL_MS;
    await cachedFetch(key, DETAIL_TTL_MS, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);

    now += 1;
    await cachedFetch(key, DETAIL_TTL_MS, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("失败不写盘：fetcher 抛错时原样上抛，缓存仍为空", async () => {
    const key = stageKey(["broken"]);
    const fetcher = vi.fn(async () => {
      throw new Error("upstream down");
    });
    await expect(cachedFetch(key, LIST_TTL_MS, fetcher)).rejects.toThrow("upstream down");
    expect(await readCached(key)).toBeNull();
  });
});

/* ---------------- stale-while-revalidate ---------------- */

describe("listCache SWR", () => {
  it("过期命中：先返回旧值，后台刷新写回新值", async () => {
    const key = stageKey(["a"]);
    let payload = { v: 1 };
    const fetcher = vi.fn(async () => payload);

    await cachedFetch(key, LIST_TTL_MS, fetcher);
    now += LIST_TTL_MS + 1;
    payload = { v: 2 };

    const stale = await cachedFetch(key, LIST_TTL_MS, fetcher);
    expect(stale).toEqual({ v: 1 }); // 旧值先渲染
    expect(fetcher).toHaveBeenCalledTimes(2); // 后台已发起刷新

    await flushRevalidations();
    expect(await readCached(key)).toEqual({ v: 2 });
  });

  it("revalidate 失败：静默保留旧值，不向调用方抛错", async () => {
    const key = stageKey(["b"]);
    let fail = false;
    const fetcher = vi.fn(async () => {
      if (fail) throw new Error("revalidate boom");
      return { v: "old" };
    });

    await cachedFetch(key, LIST_TTL_MS, fetcher);
    now += LIST_TTL_MS + 1;
    fail = true;

    await expect(cachedFetch(key, LIST_TTL_MS, fetcher)).resolves.toEqual({ v: "old" });
    await flushRevalidations();
    expect(await readCached(key)).toEqual({ v: "old" });
  });

  it("超过 7 天：旧值当不存在（readCached 返回 null，cachedFetch 重新取数）", async () => {
    const key = stageKey(["c"]);
    const fetcher = vi.fn(async () => ({ v: "fresh" }));
    await cachedFetch(key, LIST_TTL_MS, fetcher);

    now += OFFLINE_MAX_AGE_MS + 1;
    expect(await readCached(key)).toBeNull();

    const again = await cachedFetch(key, LIST_TTL_MS, fetcher);
    expect(again).toEqual({ v: "fresh" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

/* ---------------- LRU ---------------- */

describe("listCache LRU", () => {
  it(`超过 ${MAX_ENTRIES} 条：淘汰 lastUsed 最旧的`, async () => {
    const backend = createMemoryBackend();
    __setBackendForTests(backend);

    for (let i = 0; i <= MAX_ENTRIES; i += 1) {
      now += 10;
      await cachedFetch(`${KEY_PREFIX}cat:p:c:new:${i}`, LIST_TTL_MS, async () => ({ i }));
    }

    const metas = await backend.meta();
    expect(metas).toHaveLength(MAX_ENTRIES);
    expect(metas.some((meta) => meta.key.endsWith(":0"))).toBe(false); // 最旧的被淘汰
    expect(metas.some((meta) => meta.key.endsWith(`:${MAX_ENTRIES}`))).toBe(true);
  });
});

/* ---------------- 无痕态：不写盘、命中不回写 ---------------- */

describe("listCache 无痕态（复用 canWriteHistory 口径）", () => {
  it("无痕未命中：正常返回，但一个字都不落盘", async () => {
    const backend = createMemoryBackend();
    __setBackendForTests(backend);
    setMode("incognito");

    const key = stageKey(["a"]);
    const fetcher = vi.fn(async () => ({ v: 1 }));
    await expect(cachedFetch(key, LIST_TTL_MS, fetcher)).resolves.toEqual({ v: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readCached(key)).toBeNull();
    expect(await backend.meta()).toHaveLength(0);
  });

  it("无痕命中：返回缓存但不回写 lastUsed", async () => {
    const backend = createMemoryBackend();
    __setBackendForTests(backend);

    const key = stageKey(["a"]);
    const fetcher = vi.fn(async () => ({ v: 1 }));
    await cachedFetch(key, LIST_TTL_MS, fetcher);
    const before = (await backend.meta())[0].lastUsed;

    now += 5 * 60 * 1000; // 远超 TOUCH_AFTER_MS
    setMode("incognito");
    await expect(cachedFetch(key, LIST_TTL_MS, fetcher)).resolves.toEqual({ v: 1 });

    const after = (await backend.meta())[0].lastUsed;
    expect(after).toBe(before);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("无痕 + 超 7 天：不采用旧值，也不顺手删记录", async () => {
    const backend = createMemoryBackend();
    __setBackendForTests(backend);
    const key = stageKey(["old"]);
    await cachedFetch(key, LIST_TTL_MS, async () => ({ v: 1 }));

    now += OFFLINE_MAX_AGE_MS + 1;
    setMode("incognito");
    expect(await readCached(key)).toBeNull();
    expect(await backend.meta()).toHaveLength(1); // 过期清理也是写盘：无痕不删
  });
});

/* ---------------- 存储降级 ---------------- */

describe("listCache 存储降级", () => {
  it("坏 JSON：读取不抛，按未命中处理并重新取数", async () => {
    const ls = installFakeLocalStorage();
    __setBackendForTests(null); // 自动选择：无 IDB → localStorage

    const key = stageKey(["bad"]);
    const fetcher = vi.fn(async () => ({ v: "ok" }));
    await cachedFetch(key, LIST_TTL_MS, fetcher);

    const stored = ls.keys().find((name) => name === LS_PREFIX + key);
    expect(stored).toBeTruthy();
    ls.setItem(stored as string, "{ this is not json");

    await expect(readCached(key)).resolves.toBeNull();
    await expect(cachedFetch(key, LIST_TTL_MS, fetcher)).resolves.toEqual({ v: "ok" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("IndexedDB 不可用：降级到 localStorage，且新实例（重开）仍读得到", async () => {
    const ls = installFakeLocalStorage();
    removeFakeIndexedDb();
    __setBackendForTests(null);

    const key = categoryKey("p", "c", "new", null);
    const data = { items: ["cached"] };
    await cachedFetch(key, LIST_TTL_MS, async () => data);
    expect(ls.keys()).toContain(LS_PREFIX + key);

    // 模拟重启：重新解析后端
    __setBackendForTests(null);
    expect(await readCached(key)).toEqual(data);
  });

  it("IndexedDB 可用：优先进 IDB，不写 localStorage", async () => {
    const ls = installFakeLocalStorage();
    const idb = installFakeIndexedDb();
    __setBackendForTests(null);

    const key = detailKey("ppp://i/p/42");
    const data = { title: "示例" };
    await cachedFetch(key, DETAIL_TTL_MS, async () => data);

    expect(ls.keys()).toHaveLength(0);
    expect(idb.storeSize("entries")).toBeGreaterThan(0);

    __setBackendForTests(null); // 模拟重启：从 IDB 读回
    expect(await readCached(key)).toEqual(data);
  });
});

/* ---------------- 失效 ---------------- */

describe("listCache 失效", () => {
  it("invalidate(kind / 前缀) 只清对应 key", async () => {
    const stage = stageKey(["a"]);
    const cat = categoryKey("p", "c", "new", null);
    const detail = detailKey("ppp://i/p/9");
    const fetchOk = async () => ({ ok: true });
    await cachedFetch(stage, LIST_TTL_MS, fetchOk);
    await cachedFetch(cat, LIST_TTL_MS, fetchOk);
    await cachedFetch(detail, DETAIL_TTL_MS, fetchOk);

    await invalidate("cat");
    expect(await readCached(cat)).toBeNull();
    expect(await readCached(stage)).not.toBeNull();
    expect(await readCached(detail)).not.toBeNull();

    await invalidate("detail:ppp://i/p/9");
    expect(await readCached(detail)).toBeNull();

    await invalidateAll();
    expect(await readCached(stage)).toBeNull();
  });
});

/* ---------------- 红线：敏感字段不入缓存 ---------------- */

describe("listCache 红线清洗", () => {
  it("streams / urls / streamUrl / headers / 签名 URL / 代理地址都不落盘", async () => {
    const key = detailKey("ppp://i/p/7");
    const payload = {
      urn: "ppp://i/p/7",
      title: "示例",
      streamUrl: "https://cdn.example/v.m3u8?token=abc",
      playlists: [
        {
          id: "pl",
          episodes: [{ id: "e1", urls: [{ url: "https://cdn.example/e1.m3u8", headers: { Referer: "x" } }] }],
        },
      ],
      cover: { url: "https://img.example/a.jpg", headers: { Referer: "y" } },
      signedCover: { url: "https://img.example/b.jpg?X-Amz-Signature=deadbeef" },
      proxy: "http://127.0.0.1:1234/p?u=https%3A%2F%2Fcdn.example&t=secret",
    };
    await cachedFetch(key, DETAIL_TTL_MS, async () => payload);

    const raw = JSON.stringify(await readCached(key));
    expect(raw).not.toContain("m3u8");
    expect(raw).not.toContain("streamUrl");
    expect(raw).not.toContain("headers");
    expect(raw).not.toContain("Referer");
    expect(raw).not.toContain("Sign");
    expect(raw).not.toContain("127.0.0.1");
    expect(raw).not.toContain("secret");
    // 封面地址本身保留（卡片离线出图用）
    expect(raw).toContain("img.example/a.jpg");
    expect(raw).toContain("ppp://i/p/7");
  });
});

describe("categoriesKey（分类索引缓存键，Kevin 2026-12-09）", () => {
  it("与 peer 集合同序无关；集合变化即换 key；空集合也可用", () => {
    expect(categoriesKey(["b", "a"])).toBe(categoriesKey(["a", "b"]));
    expect(categoriesKey(["a", "b"])).not.toBe(categoriesKey(["a"]));
    expect(categoriesKey(["a"])).toBe(`${KEY_PREFIX}cats:a`);
    expect(categoriesKey([])).toBe(`${KEY_PREFIX}cats:`);
    // 与「分类页某一页」的 key 不冲突（前者是索引，后者是内容）
    expect(categoriesKey(["a"])).not.toBe(categoryKey("a", "all", "new", null));
  });
});
