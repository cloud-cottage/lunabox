// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 源健康度单测：key 形态、退避阶梯（导入侧 / 播放侧两套）、成功清零、坏数据降级、
 * 无痕态照记（Kevin 2026-12-09：只记域名与成败，不含任何内容标识）。
 * 运行环境是 node（没有 localStorage），所有用例都显式注入一个内存存储。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setMode } from "./mode";
import {
  BACKOFF_STEPS_MS,
  MAX_HEALTH_ENTRIES,
  MEDIA_BACKOFF_STEPS_MS,
  SOURCE_HEALTH_KEY,
  backoffStep,
  healthFor,
  healthKey,
  healthOf,
  loadHealthTable,
  recordHealth,
} from "./sourceHealth";

class MemStorage {
  readonly m = new Map<string, string>();
  getItem(key: string): string | null {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.m.set(key, String(value));
  }
  removeItem(key: string): void {
    this.m.delete(key);
  }
  clear(): void {
    this.m.clear();
  }
  get size(): number {
    return this.m.size;
  }
}

const store = new MemStorage();
const glob = globalThis as { localStorage?: unknown };

function withStorage(): void {
  glob.localStorage = store;
}

afterEach(() => {
  store.clear();
  delete glob.localStorage;
  setMode("normal");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ID = "ppp://c?src=https%3A%2F%2Fa.example%2Fs.json";

describe("退避阶梯", () => {
  it("1min → 5min → 30min → 上限 1h（再失败不多于 1h）", () => {
    expect(BACKOFF_STEPS_MS).toEqual([60_000, 300_000, 1_800_000, 3_600_000]);
    expect(backoffStep(0)).toBe(0);
    expect(backoffStep(1)).toBe(60_000);
    expect(backoffStep(2)).toBe(300_000);
    expect(backoffStep(3)).toBe(1_800_000);
    expect(backoffStep(4)).toBe(3_600_000);
    expect(backoffStep(5)).toBe(3_600_000); // 封顶
    expect(backoffStep(99)).toBe(3_600_000);
  });

  it("key = addressIdentity + '|' + host", () => {
    expect(healthKey(ID, "a.example")).toBe(`${ID}|a.example`);
  });
});

describe("记录：失败退避 / 成功清零", () => {
  it("连续失败按阶梯加长退避，成功即清零", () => {
    withStorage();
    let now = 1_000_000;
    recordHealth(ID, "a.example", false, now);
    expect(healthOf(ID, "a.example").fail).toBe(1);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(now + 60_000);

    now += 1;
    recordHealth(ID, "a.example", false, now);
    expect(healthOf(ID, "a.example").fail).toBe(2);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(now + 300_000);

    now += 1;
    recordHealth(ID, "a.example", false, now);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(now + 1_800_000);

    now += 1;
    recordHealth(ID, "a.example", false, now);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(now + 3_600_000);

    // 成功 ⇒ fail 归零、退避清空、lastOkAt 更新
    now += 1;
    recordHealth(ID, "a.example", true, now);
    const h = healthOf(ID, "a.example");
    expect(h.fail).toBe(0);
    expect(h.backoffUntil).toBe(0);
    expect(h.ok).toBe(1);
    expect(h.lastOkAt).toBe(now);

    // 再失败 ⇒ 从 1min 重新开始（不是续上 1h）
    now += 1;
    recordHealth(ID, "a.example", false, now);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(now + 60_000);
  });

  it("按 identity 隔离：healthFor 只回本 identity 的 host → 记录", () => {
    withStorage();
    recordHealth(ID, "a.example", false, 1);
    recordHealth("ppp://c?src=https%3A%2F%2Fb.example%2Fs.json", "b.example", false, 1);
    const view = healthFor(ID);
    expect(Object.keys(view)).toEqual(["a.example"]);
    expect(view["b.example"]).toBeUndefined();
    // 全表里两条都在（key 都是 identity|host）
    expect(Object.keys(loadHealthTable()).sort()).toEqual(
      [
        healthKey(ID, "a.example"),
        healthKey("ppp://c?src=https%3A%2F%2Fb.example%2Fs.json", "b.example"),
      ].sort(),
    );
  });

  it("没有记录时 healthOf 返回全 0 初值且不写盘", () => {
    withStorage();
    expect(healthOf(ID, "none.example")).toEqual({
      ok: 0,
      fail: 0,
      lastOkAt: 0,
      lastFailAt: 0,
      backoffUntil: 0,
    });
    expect(store.size).toBe(0);
  });

  it("表规模有上限（超出按最近活动淘汰最旧）", () => {
    withStorage();
    for (let i = 0; i < MAX_HEALTH_ENTRIES + 5; i += 1) {
      recordHealth(ID, `h${i}.example`, false, 1000 + i);
    }
    const table = loadHealthTable();
    expect(Object.keys(table).length).toBe(MAX_HEALTH_ENTRIES);
    expect(healthKey(ID, "h0.example") in table).toBe(false); // 最旧的被淘汰
    expect(healthKey(ID, `h${MAX_HEALTH_ENTRIES + 4}.example`) in table).toBe(true);
  });
});

describe("降级：坏数据 / 无存储 / 写失败一律不抛", () => {
  it("坏 JSON ⇒ 空表（不抛）", () => {
    withStorage();
    store.setItem(SOURCE_HEALTH_KEY, "{not json");
    expect(loadHealthTable()).toEqual({});
    expect(healthFor(ID)).toEqual({});
  });

  it("字段不全 / 非对象条目被丢弃，合法条目保留", () => {
    withStorage();
    store.setItem(
      SOURCE_HEALTH_KEY,
      JSON.stringify({
        [healthKey(ID, "ok.example")]: {
          ok: 1,
          fail: 0,
          lastOkAt: 2,
          lastFailAt: 1,
          backoffUntil: 0,
        },
        [healthKey(ID, "bad.example")]: { ok: 1 },
        [healthKey(ID, "str.example")]: "x",
      }),
    );
    const table = loadHealthTable();
    expect(Object.keys(table)).toEqual([healthKey(ID, "ok.example")]);
  });

  it("getItem 抛错 / setItem 抛错 ⇒ 静默降级", () => {
    glob.localStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => undefined,
    } as unknown as Storage;
    expect(loadHealthTable()).toEqual({});
    expect(() => recordHealth(ID, "a.example", false, 1)).not.toThrow();
  });

  it("完全没有 localStorage（node / 隐私模式）⇒ 读空表、写无操作", () => {
    expect(loadHealthTable()).toEqual({});
    expect(() => recordHealth(ID, "a.example", false, 1)).not.toThrow();
  });
});

describe("无痕 / 隐藏态照记（只记域名与成败，不含内容）", () => {
  it("incognito / hidden 下 recordHealth 仍然落盘，且键里只有域名", () => {
    withStorage();
    for (const mode of ["incognito", "hidden"] as const) {
      setMode(mode);
      store.clear();
      recordHealth(ID, "a.example", false, 1);
      expect(store.size).toBe(1);
      const table = loadHealthTable();
      // 唯一的键是 `addressIdentity|host`，没有条目级信息
      expect(Object.keys(table)).toEqual([healthKey(ID, "a.example")]);
      expect(JSON.stringify(table)).not.toContain("item");
    }
    setMode("normal");
  });
});

describe("播放侧短阶梯（MEDIA_BACKOFF_STEPS_MS）", () => {
  it("5s → 15s → 60s → 5min，超档取最后一档", () => {
    expect(MEDIA_BACKOFF_STEPS_MS).toEqual([5_000, 15_000, 60_000, 300_000]);
    expect(backoffStep(1, MEDIA_BACKOFF_STEPS_MS)).toBe(5_000);
    expect(backoffStep(2, MEDIA_BACKOFF_STEPS_MS)).toBe(15_000);
    expect(backoffStep(3, MEDIA_BACKOFF_STEPS_MS)).toBe(60_000);
    expect(backoffStep(4, MEDIA_BACKOFF_STEPS_MS)).toBe(300_000);
    expect(backoffStep(9, MEDIA_BACKOFF_STEPS_MS)).toBe(300_000);
  });

  it("recordHealth 传播放侧阶梯 ⇒ backoffUntil 按 5s 起算；成功清零", () => {
    withStorage();
    recordHealth(ID, "a.example", false, 1_000, MEDIA_BACKOFF_STEPS_MS);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(6_000);
    recordHealth(ID, "a.example", false, 7_000, MEDIA_BACKOFF_STEPS_MS);
    expect(healthOf(ID, "a.example").backoffUntil).toBe(22_000);
    recordHealth(ID, "a.example", true, 30_000);
    const h = healthOf(ID, "a.example");
    expect(h.backoffUntil).toBe(0);
    expect(h.fail).toBe(0);
  });
});
