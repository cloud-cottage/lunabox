// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import { clampStreamIndex, planFailover } from "./streamFailover";

/** 候选流（备用域名）自动切换：主地址不可达 → 切下一条，最后一条失败就不再切。 */
describe("planFailover", () => {
  it("还有备用：切下一条并给出「已切备用（n/N）」提示", () => {
    expect(planFailover(0, 3)).toEqual({
      next: 1,
      message: "主地址不可达，已切备用（2/3）",
    });
    expect(planFailover(1, 3)).toEqual({
      next: 2,
      message: "主地址不可达，已切备用（3/3）",
    });
  });

  it("已经在最后一条：不切（留给错误面）", () => {
    expect(planFailover(2, 3)).toBeNull();
    expect(planFailover(0, 1)).toBeNull();
  });

  it("候选为空 / 非法读数：不切", () => {
    expect(planFailover(0, 0)).toBeNull();
    expect(planFailover(0, -1)).toBeNull();
    expect(planFailover(-1, 3)).toBeNull();
    expect(planFailover(Number.NaN, 3)).toBeNull();
  });

  it("下标是小数也不切到同一条（向下取整）", () => {
    expect(planFailover(1.7, 3)?.next).toBe(2);
  });
});

describe("clampStreamIndex", () => {
  it("越界夹回边界", () => {
    expect(clampStreamIndex(0, 3)).toBe(0);
    expect(clampStreamIndex(2, 3)).toBe(2);
    expect(clampStreamIndex(9, 3)).toBe(2);
    expect(clampStreamIndex(-2, 3)).toBe(0);
  });

  it("候选为空 / 非法读数一律 0", () => {
    expect(clampStreamIndex(1, 0)).toBe(0);
    expect(clampStreamIndex(Number.NaN, 3)).toBe(0);
  });
});
