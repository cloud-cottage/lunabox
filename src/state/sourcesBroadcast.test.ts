// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 源注册表变更广播（Kevin 2026-12-09 回归：「媒体源页面看不到刚加载的媒体源，必须手动刷新」）。
 *
 * 根因：装源写的是 localStorage，而装完的 `navigate("/sources")` 在**已经停在源管理页**时
 * 是空操作 ⇒ 页面不重新 mount，列表停在挂载时的旧快照。所以写入口必须广播，
 * `/sources` 订阅后即时重读。本文件锁死「每个写入口都广播」这一条契约。
 *
 * node 环境没有 localStorage / window：本文件注入内存 Storage + 一个只记账的 window。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SOURCES_CHANGED,
  removeSource,
  setSourceEnabled,
  subscribeSources,
  upsertSource,
  type SourceEntry,
} from "./sources";

class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  clear(): void {
    this.m.clear();
  }
  get length(): number {
    return this.m.size;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
}

const store = new MemStorage();
/** 只记账的 window：addEventListener / removeEventListener / dispatchEvent */
const listeners = new Set<() => void>();
const fakeWindow = {
  addEventListener: (type: string, cb: () => void) => {
    if (type === SOURCES_CHANGED) listeners.add(cb);
  },
  removeEventListener: (type: string, cb: () => void) => {
    if (type === SOURCES_CHANGED) listeners.delete(cb);
  },
  dispatchEvent: (e: { type: string }) => {
    if (e.type === SOURCES_CHANGED) for (const cb of listeners) cb();
    return true;
  },
};

const glob = globalThis as { localStorage?: unknown; window?: unknown };

const ENTRY: SourceEntry = {
  peerId: "p-broadcast",
  name: "广播测试源",
  version: "0.0.1",
  origin: "https://example.test/manifest.json",
  tier: "L0",
  risk: "safe",
  description: "",
  capabilities: ["browse", "search", "detail", "playback"],
  verify: "ok",
  enabled: true,
  importedAt: 1,
} as SourceEntry;

beforeEach(() => {
  glob.localStorage = store;
  glob.window = fakeWindow;
  store.clear();
  listeners.clear();
});

afterEach(() => {
  listeners.clear();
  delete glob.window;
  delete glob.localStorage;
});

describe("源注册表写入口 ⇒ 广播 SOURCES_CHANGED", () => {
  it("upsertSource（导入/重新导入）", () => {
    const seen = vi.fn();
    const off = subscribeSources(seen);
    upsertSource(ENTRY);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(store.getItem("flow.sources")).toContain("p-broadcast");
    off();
  });

  it("removeSource（删除留墓碑）", () => {
    upsertSource(ENTRY);
    const seen = vi.fn();
    const off = subscribeSources(seen);
    removeSource("p-broadcast");
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });

  it("setSourceEnabled（启停）", () => {
    upsertSource(ENTRY);
    const seen = vi.fn();
    const off = subscribeSources(seen);
    setSourceEnabled("p-broadcast", false);
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });

  it("退订之后不再回调", () => {
    const seen = vi.fn();
    subscribeSources(seen)();
    upsertSource(ENTRY);
    expect(seen).not.toHaveBeenCalled();
  });

  it("没有 window（纯 node）时写入不抛", () => {
    delete glob.window;
    expect(() => upsertSource(ENTRY)).not.toThrow();
  });
});
