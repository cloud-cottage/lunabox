// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 「删掉的源装不回来」回归（Kevin 2026-12-09：删掉某源后重新导入，提示「已经有此媒体源」）。
 *
 * 根因：`knownPeerIds()` 把 `flow.hppSources`（L1 脚本载荷缓存）的键也算成「已知」，
 * 而删源只写墓碑、不清缓存 ⇒ 删过的源永远被判重复。
 * 契约：**注册表的墓碑优先** —— 同名的缓存键一律不算已知。
 *
 * node 环境没有 localStorage：本文件注入一份内存实现（只挂本文件的 globalThis）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { knownPeerIds } from "./deeplink";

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
const glob = globalThis as { localStorage?: unknown };

const HPP = "flow.hppSources";
const SRC = "flow.sources";

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
});

afterEach(() => {
  store.clear();
  delete glob.localStorage;
});

describe("knownPeerIds：墓碑优先于 L1 载荷缓存", () => {
  it("注册表里的活源算已知", () => {
    store.setItem(
      SRC,
      JSON.stringify([
        { peerId: "live-src", name: "活源", version: "1.0.0", origin: "x", tier: "L1", risk: "safe", capabilities: [], verify: "ok", enabled: true, importedAt: 1 },
      ]),
    );
    expect(knownPeerIds().has("live-src")).toBe(true);
  });

  it("已删除（带墓碑）的源 + 残留 hppSources 键 ⇒ **不算**已知（可以重新导入）", () => {
    store.setItem(
      SRC,
      JSON.stringify([
        { peerId: "gone-src", name: "删掉的源", version: "1.0.0", origin: "x", tier: "L1", risk: "safe", capabilities: [], verify: "ok", enabled: false, deleted: true, importedAt: 1 },
      ]),
    );
    store.setItem(
      HPP,
      JSON.stringify({ "gone-src": { source: "module.exports={}" } }),
    );
    expect(knownPeerIds().has("gone-src")).toBe(false);
  });

  it("缓存里有、注册表没有（历史遗留）⇒ 仍算已知（不做激进清理）", () => {
    store.setItem(HPP, JSON.stringify({ "legacy-src": { source: "module.exports={}" } }));
    expect(knownPeerIds().has("legacy-src")).toBe(true);
  });
});
