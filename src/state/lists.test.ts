// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 三组播放状态 + 自选播放列表单测（Kevin 2026-12-09）。
 * 运行环境是 node：显式注入内存 localStorage（与 sourceHealth.test 同一套路）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CUSTOM_LIST_KEY,
  LOOP_STATUS_KEY,
  LIST_STATUS_KEY,
  VIEW_STATUS_KEY,
  addToCustomList,
  isInCustomList,
  nextInCustomList,
  readCustomList,
  readListStatus,
  readLoopStatus,
  readViewStatus,
  removeFromCustomList,
  setLoopStatus,
  setViewStatus,
  toggleListStatus,
  toggleLoopStatus,
  toggleViewStatus,
} from "./lists";

class MemStorage {
  readonly m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  clear(): void {
    this.m.clear();
  }
  getItem(key: string): string | null {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(key: string): void {
    this.m.delete(key);
  }
  setItem(key: string, value: string): void {
    this.m.set(key, String(value));
  }
}

let store: MemStorage;

beforeEach(() => {
  store = new MemStorage();
  (globalThis as { localStorage?: unknown }).localStorage = store;
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("list_status", () => {
  it("缺省 nature；切换是二态互斥；落盘可读回", () => {
    expect(readListStatus()).toBe("nature");
    expect(toggleListStatus()).toBe("custom");
    expect(store.getItem(LIST_STATUS_KEY)).toBe("custom");
    expect(readListStatus()).toBe("custom");
    expect(toggleListStatus()).toBe("nature");
  });

  it("坏值回落缺省（不抛错）", () => {
    store.setItem(LIST_STATUS_KEY, "whatever");
    expect(readListStatus()).toBe("nature");
  });
});

describe("view_status", () => {
  it("缺省 genre；切换二态；落盘", () => {
    expect(readViewStatus()).toBe("genre");
    expect(toggleViewStatus()).toBe("series");
    expect(store.getItem(VIEW_STATUS_KEY)).toBe("series");
    expect(setViewStatus("genre")).toBe("genre");
    expect(readViewStatus()).toBe("genre");
  });
});

describe("loop_status", () => {
  it("缺省 list；切换二态；落盘", () => {
    expect(readLoopStatus()).toBe("list");
    expect(toggleLoopStatus()).toBe("single");
    expect(store.getItem(LOOP_STATUS_KEY)).toBe("single");
    expect(setLoopStatus("list")).toBe("list");
    expect(readLoopStatus()).toBe("list");
  });
});

describe("custom_list（自选播放列表）", () => {
  it("按添加顺序累积（旧 → 新），重复加入原位不动", () => {
    addToCustomList("ppp://a/x/1");
    addToCustomList("ppp://a/x/2");
    addToCustomList("ppp://a/x/3");
    expect(readCustomList()).toEqual(["ppp://a/x/1", "ppp://a/x/2", "ppp://a/x/3"]);
    // 再读又再读，顺序不变
    expect(readCustomList()).toEqual(["ppp://a/x/1", "ppp://a/x/2", "ppp://a/x/3"]);
  });

  it("去重按 addressKey（评级字母不参与），但存原样 urn", () => {
    addToCustomList("ppp://a/x/1");
    addToCustomList("ppp://u/x/1"); // 同内容、不同字母
    expect(readCustomList()).toEqual(["ppp://a/x/1"]);
    expect(isInCustomList("ppp://c/x/1")).toBe(true);
  });

  it("同一作品的不同集算不同条目", () => {
    addToCustomList("ppp://b/x/1#pl-1");
    addToCustomList("ppp://b/x/1#pl-2");
    expect(readCustomList()).toHaveLength(2);
  });

  it("移除按 addressKey；不存在的 urn 是空操作", () => {
    addToCustomList("ppp://a/x/1");
    addToCustomList("ppp://a/x/2");
    expect(removeFromCustomList("ppp://d/x/1")).toEqual(["ppp://a/x/2"]);
    expect(removeFromCustomList("ppp://zzz/none")).toEqual(["ppp://a/x/2"]);
  });

  it("nextInCustomList：环形推进；不在表里 ⇒ 表头；空表 ⇒ null", () => {
    expect(nextInCustomList("ppp://a/x/1")).toBeNull();
    addToCustomList("ppp://a/x/1");
    addToCustomList("ppp://a/x/2");
    expect(nextInCustomList("ppp://a/x/1")).toBe("ppp://a/x/2");
    expect(nextInCustomList("ppp://a/x/2")).toBe("ppp://a/x/1");
    expect(nextInCustomList("ppp://a/x/9")).toBe("ppp://a/x/1");
  });

  it("坏数据（非数组 / 夹杂非字符串）降级为空表或过滤，不抛错", () => {
    store.setItem(CUSTOM_LIST_KEY, "{not json");
    expect(readCustomList()).toEqual([]);
    store.setItem(CUSTOM_LIST_KEY, JSON.stringify(["ppp://a/x/1", 42, null, ""]));
    expect(readCustomList()).toEqual(["ppp://a/x/1"]);
  });
});
