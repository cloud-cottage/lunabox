// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 画面亮度持久化（Kevin 2026-12-07 口径④）：
 *  1. `brightness` 默认 1.0，缺失 / 坏值回落 1.0；
 *  2. 读写都夹到 0.3–2.0（`normalizeBrightness`）；
 *  3. `saveSettings({brightness})` → `loadSettings()` 往返逐字一致（重启沿用）。
 *
 * node 环境没有 localStorage → 与 `sources.test.ts` / `first-run.test.ts` 同一套内存实现。
 * `settings.ts` 每次调用都现读现写，无模块级状态，不必 resetModules。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BRIGHTNESS_MAX,
  BRIGHTNESS_MIN,
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  loadSettings,
  normalizeBrightness,
  saveSettings,
} from "./settings";

/** Storage 同形的内存实现（getItem 缺键返回 null，与浏览器一致） */
class MemStorage {
  private m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  clear(): void {
    this.m.clear();
  }
  getItem(key: string): string | null {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.m.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.m.delete(key);
  }
  setItem(key: string, value: string): void {
    this.m.set(key, String(value));
  }
}

const store = new MemStorage();
const glob = globalThis as { localStorage?: unknown };

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
});

afterEach(() => {
  store.clear();
  delete glob.localStorage;
});

describe("brightness 默认值与夹取", () => {
  it("缺省 = 1.0（DEFAULT_SETTINGS 与未写键的 loadSettings 都是 1）", () => {
    expect(DEFAULT_SETTINGS.brightness).toBe(1);
    expect(loadSettings().brightness).toBe(1);
  });

  it("normalizeBrightness：NaN / 非 number / 缺失回落 1.0", () => {
    expect(normalizeBrightness(Number.NaN)).toBe(1);
    expect(normalizeBrightness(undefined)).toBe(1);
    expect(normalizeBrightness(null)).toBe(1);
    expect(normalizeBrightness("1.4")).toBe(1);
  });

  it("normalizeBrightness：夹到 0.3–2.0（越界与 ±Infinity 都夹）", () => {
    expect(BRIGHTNESS_MIN).toBe(0.3);
    expect(BRIGHTNESS_MAX).toBe(2);
    expect(normalizeBrightness(1.2)).toBe(1.2);
    expect(normalizeBrightness(0.1)).toBe(0.3);
    expect(normalizeBrightness(9)).toBe(2);
    expect(normalizeBrightness(Number.POSITIVE_INFINITY)).toBe(2);
    expect(normalizeBrightness(Number.NEGATIVE_INFINITY)).toBe(0.3);
  });

  it("盘上的坏值读出来也归一（0.5 以下 / 字符串 / null）", () => {
    store.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, brightness: 0.1 }));
    expect(loadSettings().brightness).toBe(0.3);
    store.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, brightness: "x" }));
    expect(loadSettings().brightness).toBe(1);
    store.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, brightness: null }));
    expect(loadSettings().brightness).toBe(1);
  });
});

describe("brightness 往返持久化", () => {
  it("saveSettings 写 1.2 → loadSettings 读回 1.2（重启沿用的口径）", () => {
    const saved = saveSettings({ brightness: 1.2 });
    expect(saved.brightness).toBe(1.2);
    expect(loadSettings().brightness).toBe(1.2);
    const raw = JSON.parse(store.getItem(SETTINGS_KEY) as string) as Record<string, unknown>;
    expect(raw.brightness).toBe(1.2);
    // 其它字段不被这次 patch 破坏
    expect(saved.startup).toBe(DEFAULT_SETTINGS.startup);
    expect(saved.autoplay).toBe(DEFAULT_SETTINGS.autoplay);
  });

  it("越界 patch 落盘前就被夹住（写 9 → 存 2；写 0 → 存 0.3）", () => {
    expect(saveSettings({ brightness: 9 }).brightness).toBe(2);
    expect(loadSettings().brightness).toBe(2);
    expect(saveSettings({ brightness: 0 }).brightness).toBe(0.3);
    expect(loadSettings().brightness).toBe(0.3);
  });

  it("连续多档回写互不覆盖（合并写：只动 brightness）", () => {
    saveSettings({ brightness: 1.1, theme: "light" });
    saveSettings({ brightness: 1.2 });
    expect(loadSettings().brightness).toBe(1.2);
    expect(loadSettings().theme).toBe("light");
  });
});
