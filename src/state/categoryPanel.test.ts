// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCategoryPanel,
  setCategoryFilter,
  setCategoryPanel,
  subscribeCategoryPanel,
  toggleCategoryPanel,
} from "./categoryPanel";

/** 复位到「面板关、无筛选」——store 是模块级单例，用例之间必须自己收拾 */
function reset() {
  setCategoryPanel(false);
  setCategoryFilter(null);
}

describe("categoryPanel（左下角分类钮的分区面板 store）", () => {
  beforeEach(reset);

  it("初始/复位后：面板关、筛选为 null", () => {
    expect(getCategoryPanel()).toEqual({ open: false, filter: null });
  });

  it("toggle 开合；筛选值不受开合影响", () => {
    setCategoryFilter("cat-2");
    toggleCategoryPanel();
    expect(getCategoryPanel()).toEqual({ open: true, filter: "cat-2" });
    toggleCategoryPanel();
    expect(getCategoryPanel()).toEqual({ open: false, filter: "cat-2" });
  });

  it("快照引用稳定：状态没变就是同一个对象（否则 useSyncExternalStore 会无限重渲染）", () => {
    const a = getCategoryPanel();
    setCategoryPanel(false); // 已经是 false → 不换对象
    setCategoryFilter(null); // 已经是 null → 不换对象
    expect(getCategoryPanel()).toBe(a);
    toggleCategoryPanel();
    expect(getCategoryPanel()).not.toBe(a);
  });

  it("订阅：状态真变才回调，退订后不再回调", () => {
    const seen = vi.fn();
    const off = subscribeCategoryPanel(seen);
    setCategoryPanel(false); // 无变化 → 不回调
    expect(seen).not.toHaveBeenCalled();
    setCategoryFilter("cat-1");
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    toggleCategoryPanel(); // 退订后不再通知
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("单个订阅者抛错不影响其它订阅者", () => {
    const good = vi.fn();
    const offBad = subscribeCategoryPanel(() => {
      throw new Error("boom");
    });
    const offGood = subscribeCategoryPanel(good);
    expect(() => setCategoryFilter("cat-9")).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    offBad();
    offGood();
  });
});
