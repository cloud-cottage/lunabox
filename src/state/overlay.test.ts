// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 分类覆层状态（Kevin 2026-12-09，D 版画中画）。
 *
 * 锁死三条契约：
 *  1. `setCategoryOverlay` 幂等 —— 同值不重复广播（`useSyncExternalStore` 用它当快照源）；
 *  2. 开关必须同步 `<html data-ovl>`（CSS 靠这个把 `.player` 变成 PiP）；
 *  3. 关闭时必须**删掉**该属性而不是写 "0"（`:not([data-ovl])` 类选择器才好写）。
 *
 * node 环境没有 window/document：本文件注入最小替身。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATEGORY_OVERLAY_EVENT,
  isCategoryOverlayOpen,
  setCategoryOverlay,
  subscribeCategoryOverlay,
} from "./overlay";

const listeners = new Set<() => void>();
const html = { dataset: {} as Record<string, string> };

const fakeWindow = {
  addEventListener: (t: string, cb: () => void) => {
    if (t === CATEGORY_OVERLAY_EVENT) listeners.add(cb);
  },
  removeEventListener: (t: string, cb: () => void) => {
    if (t === CATEGORY_OVERLAY_EVENT) listeners.delete(cb);
  },
  dispatchEvent: (e: { type: string }) => {
    if (e.type === CATEGORY_OVERLAY_EVENT) for (const cb of listeners) cb();
    return true;
  },
};

const glob = globalThis as { window?: unknown; document?: unknown };

beforeEach(() => {
  glob.window = fakeWindow;
  glob.document = { documentElement: html };
  html.dataset = {};
  listeners.clear();
  setCategoryOverlay(false);
});

afterEach(() => {
  setCategoryOverlay(false);
  listeners.clear();
  delete glob.window;
  delete glob.document;
});

describe("分类覆层状态", () => {
  it("默认关闭，打开后 isCategoryOverlayOpen 为 true", () => {
    expect(isCategoryOverlayOpen()).toBe(false);
    setCategoryOverlay(true);
    expect(isCategoryOverlayOpen()).toBe(true);
  });

  it("同步 <html data-ovl>，关闭时删除属性", () => {
    setCategoryOverlay(true);
    expect(html.dataset.ovl).toBe("1");
    setCategoryOverlay(false);
    expect("ovl" in html.dataset).toBe(false);
  });

  it("订阅者收到一次广播；同值重复设置不再广播（幂等）", () => {
    const seen = vi.fn();
    const off = subscribeCategoryOverlay(seen);
    setCategoryOverlay(true);
    setCategoryOverlay(true); // 同值
    expect(seen).toHaveBeenCalledTimes(1);
    setCategoryOverlay(false);
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    setCategoryOverlay(true);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("没有 window（纯 node）时开关不抛", () => {
    delete glob.window;
    delete glob.document;
    expect(() => setCategoryOverlay(true)).not.toThrow();
    setCategoryOverlay(false);
  });
});
