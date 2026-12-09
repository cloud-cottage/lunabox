// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 背景播放音量（Kevin 2026-12-09）：「降到原音量的一定比例，可以设置」。
 *
 * 口径：`flow.settings.bgVolume` 是 **0–1 的比例**（默认 0.4），只在分类覆层打开时
 * 落到 `video.volume`；关掉覆层立刻回 1.0。落盘前必须归一，越界值也要能给合法档。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BG_VOLUME_MAX,
  BG_VOLUME_MIN,
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeBgVolume,
  saveSettings,
} from "./settings";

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

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
});

afterEach(() => {
  store.clear();
  delete glob.localStorage;
});

describe("bgVolume（背景播放音量）", () => {
  it("默认 40%", () => {
    expect(DEFAULT_SETTINGS.bgVolume).toBe(0.4);
    expect(loadSettings().bgVolume).toBe(0.4);
  });

  it("写入后读回（持久化）", () => {
    saveSettings({ bgVolume: 0.2 });
    expect(loadSettings().bgVolume).toBeCloseTo(0.2, 5);
    expect(JSON.parse(store.getItem("flow.settings") as string).bgVolume).toBeCloseTo(0.2, 5);
  });

  it("归一：越界夹到 0–1，坏值回落默认", () => {
    expect(normalizeBgVolume(1.7)).toBe(BG_VOLUME_MAX);
    expect(normalizeBgVolume(-3)).toBe(BG_VOLUME_MIN);
    expect(normalizeBgVolume(Number.NaN)).toBe(DEFAULT_SETTINGS.bgVolume);
    expect(normalizeBgVolume("0.5")).toBe(DEFAULT_SETTINGS.bgVolume);
    expect(normalizeBgVolume(undefined)).toBe(DEFAULT_SETTINGS.bgVolume);
  });

  it("落盘的永远合法（save 也过一道归一）", () => {
    saveSettings({ bgVolume: 9 });
    expect(loadSettings().bgVolume).toBe(BG_VOLUME_MAX);
  });

  it("读旧数据（没有该字段）不炸，回落默认", () => {
    store.setItem("flow.settings", JSON.stringify({ theme: "light" }));
    const s = loadSettings();
    expect(s.bgVolume).toBe(DEFAULT_SETTINGS.bgVolume);
    expect(s.theme).toBe("light");
  });
});
