// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import {
  allHostsInBackoff,
  clampStreamIndex,
  hostOfUrl,
  orderByHostHealth,
  planFailover,
  soonestRetryAt,
} from "./streamFailover";
import type { SourceHealth } from "../state/sourceHealth";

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
/* ---------------- 域名级排序 / 全失败判定（A 版，Kevin 2026-12-09） ---------------- */

const H = (backoffUntil: number): SourceHealth => ({
  ok: 0,
  fail: 1,
  lastOkAt: 0,
  lastFailAt: 0,
  backoffUntil,
});

const A = { url: "https://a.example/x.m3u8" };
const B = { url: "https://b.example/x.m3u8" };
const C = { url: "https://c.example/x.m3u8" };

describe("hostOfUrl", () => {
  it("取 host；坏地址 / 空值 ⇒ 空串（不参与排序）", () => {
    expect(hostOfUrl(A.url)).toBe("a.example");
    expect(hostOfUrl("not a url")).toBe("");
    expect(hostOfUrl("")).toBe("");
    expect(hostOfUrl(undefined)).toBe("");
  });
});

describe("orderByHostHealth", () => {
  it("退避中的域名沉底，其余保持原声明顺序", () => {
    const health = { "b.example": H(2_000) };
    const out = orderByHostHealth([A, B, C], health, 1_000);
    expect(out.map((x) => hostOfUrl(x.url))).toEqual([
      "a.example",
      "c.example",
      "b.example",
    ]);
    // 一条都不删
    expect(out).toHaveLength(3);
  });

  it("退避过期 ⇒ 回到原位（不残留惩罚）", () => {
    const health = { "b.example": H(500) };
    const out = orderByHostHealth([A, B, C], health, 1_000);
    expect(out.map((x) => hostOfUrl(x.url))).toEqual([
      "a.example",
      "b.example",
      "c.example",
    ]);
  });

  it("没有健康度表 ⇒ 原样返回", () => {
    expect(orderByHostHealth([A, B], null, 1).map((x) => x.url)).toEqual([A.url, B.url]);
    expect(orderByHostHealth([A, B], {}, 1).map((x) => x.url)).toEqual([A.url, B.url]);
  });
});

describe("allHostsInBackoff / soonestRetryAt", () => {
  it("只有全部域名都在退避里才算源级故障", () => {
    const now = 1_000;
    expect(allHostsInBackoff([A, B], { "a.example": H(9_000) }, now)).toBe(false);
    expect(
      allHostsInBackoff([A, B], { "a.example": H(9_000), "b.example": H(5_000) }, now),
    ).toBe(true);
  });

  it("空候选 ⇒ 不算源级故障（没东西可试，交给错误面）", () => {
    expect(allHostsInBackoff([], {}, 1)).toBe(false);
  });

  it("soonestRetryAt 取最早的那个退避截止", () => {
    const health = { "a.example": H(9_000), "b.example": H(5_000) };
    expect(soonestRetryAt([A, B], health)).toBe(5_000);
    expect(soonestRetryAt([A], {})).toBeNull();
  });
});
