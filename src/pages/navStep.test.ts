// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import {
  NAV_STACK_MAX,
  nextNav,
  popNav,
  pushNav,
  type NavEntry,
  type NavPos,
  type NavSizes,
} from "./navStep";

const pos = (index: number, epIndex: number, lineIndex = 0): NavPos => ({
  index,
  lineIndex,
  epIndex,
});

describe("nextNav · 本剧内翻页（kind: episode）", () => {
  it("3 集作品：第 1 → 第 2 → 第 3（epCount=3，delta=+1）", () => {
    const s: NavSizes = { poolCount: 6, epCount: 3 };
    const a = nextNav(pos(0, 0), s, 1);
    expect(a).toMatchObject({ index: 0, epIndex: 1, kind: "episode", hint: "第 2/3 集" });
    const b = nextNav(pos(0, 1), s, 1);
    expect(b).toMatchObject({ index: 0, epIndex: 2, kind: "episode", hint: "第 3/3 集" });
  });

  it("2 集作品：第 1 → 第 2；epIndex 越界先夹回", () => {
    const s: NavSizes = { poolCount: 2, epCount: 2 };
    expect(nextNav(pos(0, 0), s, 1)).toMatchObject({ epIndex: 1, kind: "episode" });
    // epIndex 越界先夹到最后一集 ⇒ 下一步按「最后一集」口径跨作品
    expect(nextNav(pos(0, 9), s, 1)).toMatchObject({ index: 1, epIndex: 0, kind: "work" });
    expect(nextNav(pos(0, 9), s, -1)).toMatchObject({ epIndex: 0, kind: "episode" });
  });

  it("delta=-1：非第 1 集往回走集（第 3 → 第 2 → 第 1）", () => {
    const s: NavSizes = { poolCount: 4, epCount: 3 };
    expect(nextNav(pos(2, 2), s, -1)).toMatchObject({
      index: 2,
      epIndex: 1,
      kind: "episode",
      hint: "第 2/3 集",
    });
    expect(nextNav(pos(2, 1), s, -1)).toMatchObject({ index: 2, epIndex: 0, kind: "episode" });
  });

  it("集内翻页不动池下标与线路下标", () => {
    const r = nextNav(pos(3, 0, 1), { poolCount: 6, epCount: 3 }, 1);
    expect(r).toMatchObject({ index: 3, lineIndex: 1, epIndex: 1, kind: "episode" });
  });
});

describe("nextNav · 跨作品（kind: work）", () => {
  it("本剧最后一集再往下 ⇒ 池内下一条，lineIndex/epIndex 归 0（口径②不停住）", () => {
    const r = nextNav(pos(0, 2), { poolCount: 6, epCount: 3 }, 1);
    expect(r).toMatchObject({
      index: 1,
      lineIndex: 0,
      epIndex: 0,
      kind: "work",
      hint: "▶ 下一部",
    });
  });

  it("单集作品（epCount<=1）下一步即跨作品", () => {
    const r = nextNav(pos(4, 0), { poolCount: 6, epCount: 1 }, 1);
    expect(r).toMatchObject({ index: 5, lineIndex: 0, epIndex: 0, kind: "work" });
    const none = nextNav(pos(4, 0), { poolCount: 6, epCount: 0 }, 1);
    expect(none).toMatchObject({ index: 5, kind: "work" });
  });

  it("池尾循环回首条（沿用 % poolCount，不 clamp）", () => {
    const r = nextNav(pos(5, 0), { poolCount: 6, epCount: 1 }, 1);
    expect(r).toMatchObject({ index: 0, kind: "work", hint: "▶ 下一部" });
  });

  it("第 1 集再往前 ⇒ 池内上一条且**固定落第 1 集**（口径③反向不做最后一集）", () => {
    const r = nextNav(pos(2, 0), { poolCount: 6, epCount: 3 }, -1);
    expect(r).toMatchObject({
      index: 1,
      lineIndex: 0,
      epIndex: 0,
      kind: "work",
      hint: "◀ 上一部",
    });
    // 即便上一条是 3 集作品，也落第 1 集
    expect(nextNav(pos(1, 0), { poolCount: 6, epCount: 3 }, -1).epIndex).toBe(0);
  });

  it("池首往前循环到池尾", () => {
    const r = nextNav(pos(0, 0), { poolCount: 4, epCount: 1 }, -1);
    expect(r).toMatchObject({ index: 3, kind: "work", hint: "◀ 上一部" });
  });

  it("跨作品后 ep 归 0（第 2 集是最后一集时下一步落池下一条第 1 集）", () => {
    const r = nextNav(pos(2, 1), { poolCount: 3, epCount: 2 }, 1);
    expect(r).toMatchObject({ index: 0, epIndex: 0, kind: "work" });
  });
});

describe("nextNav · 边界（kind: edge，绝不哑键）", () => {
  it("池空 ⇒ edge + 提示", () => {
    expect(nextNav(pos(0, 0), { poolCount: 0, epCount: 0 }, 1)).toMatchObject({
      kind: "edge",
      hint: "没有可切换的条目",
    });
    expect(nextNav(pos(0, 0), { poolCount: 0, epCount: 0 }, -1).kind).toBe("edge");
  });

  it("池只有 1 条且单集：往前/往后都给 OSD 提示（不重取址）", () => {
    const s: NavSizes = { poolCount: 1, epCount: 1 };
    expect(nextNav(pos(0, 0), s, 1)).toMatchObject({ kind: "edge", hint: "只有这一部作品" });
    expect(nextNav(pos(0, 0), s, -1)).toMatchObject({ kind: "edge", hint: "已经是第 1 集" });
  });

  it("池只有 1 条、多集、已在第 1 集：往前没有落点 ⇒ edge（不原地重取址）", () => {
    const r = nextNav(pos(0, 0), { poolCount: 1, epCount: 3 }, -1);
    expect(r).toMatchObject({ kind: "edge", hint: "已经是第 1 集" });
    // 同一作品内往后仍能走集
    expect(nextNav(pos(0, 0), { poolCount: 1, epCount: 3 }, 1).kind).toBe("episode");
  });

  it("delta=0 ⇒ 原地 edge（无提示）", () => {
    const r = nextNav(pos(1, 1), { poolCount: 3, epCount: 2 }, 0);
    expect(r).toMatchObject({ index: 1, epIndex: 1, kind: "edge" });
    expect(r.hint).toBeUndefined();
  });

  it("入参越界先夹回（index<0 / epIndex 负数 / 非法数字）", () => {
    const s: NavSizes = { poolCount: 3, epCount: 2 };
    expect(nextNav(pos(-5, -5), s, 1)).toMatchObject({ index: 0, epIndex: 1 });
    // 夹回 0 后往前：池只有 3 条 ⇒ 循环到池尾
    expect(nextNav(pos(Number.NaN, Number.NaN), s, -1)).toMatchObject({
      index: 2,
      epIndex: 0,
      kind: "work",
    });
    // 夹到 (池尾, 最后一集) ⇒ 下一步按最后一集口径跨作品（循环回首条）
    expect(nextNav(pos(99, 99), s, 1)).toMatchObject({ index: 0, epIndex: 0, kind: "work" });
  });
});

/* ---------------- 返回栈 ---------------- */

const entry = (n: number): NavEntry => ({
  urn: `ppp://a/item${n}#ep1`,
  title: `作品 ${n}`,
  index: n,
  lineIndex: 0,
  epIndex: 0,
});

describe("返回栈 pushNav / popNav", () => {
  it("压栈保序，弹栈后进先出（连退到底）", () => {
    let stack: NavEntry[] = [];
    for (let i = 1; i <= 3; i += 1) stack = pushNav(stack, entry(i));
    expect(stack.map((e) => e.title)).toEqual(["作品 1", "作品 2", "作品 3"]);
    const first = popNav(stack);
    expect(first?.entry.title).toBe("作品 3");
    const second = popNav(first!.rest);
    expect(second?.entry.title).toBe("作品 2");
    const third = popNav(second!.rest);
    expect(third?.entry.title).toBe("作品 1");
    expect(popNav(third!.rest)).toBeNull();
  });

  it("空栈 pop 返回 null（按钮据此 disabled）", () => {
    expect(popNav([])).toBeNull();
  });

  it(`上限 ${NAV_STACK_MAX}：超出丢最旧的`, () => {
    let stack: NavEntry[] = [];
    for (let i = 0; i < NAV_STACK_MAX + 5; i += 1) stack = pushNav(stack, entry(i));
    expect(stack).toHaveLength(NAV_STACK_MAX);
    expect(stack[0].index).toBe(5);
    expect(stack[stack.length - 1].index).toBe(NAV_STACK_MAX + 4);
  });

  it("入栈不改动原数组（不可变）", () => {
    const stack = pushNav([], entry(1));
    pushNav(stack, entry(2));
    expect(stack).toHaveLength(1);
  });
});
