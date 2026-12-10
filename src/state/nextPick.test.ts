// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 「下一个播什么」判定表单测（Kevin 2026-12-09）。
 * 文档见 `state/nextPick.ts` 顶部表格；这里逐格钉住。
 */
import { describe, expect, it } from "vitest";
import { pickNext, sameIdentity, type NextInput } from "./nextPick";

const base: NextInput = {
  loop: "list",
  listStatus: "nature",
  view: "genre",
  currentUrn: "ppp://a/w/1",
  workIndex: 0,
  siblings: ["ppp://a/w/1", "ppp://a/w/2", "ppp://a/w/3"],
  episodes: ["ppp://a/w/1#e1", "ppp://a/w/1#e2"],
  epIndex: 0,
  custom: [],
};

const withArgs = (patch: Partial<NextInput>): NextInput => ({ ...base, ...patch });

describe("single_loop", () => {
  it("任何清单 / 视图都是重播当前", () => {
    for (const listStatus of ["nature", "custom"] as const) {
      for (const view of ["genre", "series"] as const) {
        expect(pickNext(withArgs({ loop: "single", listStatus, view }))).toEqual({
          kind: "replay",
          reason: "single_loop",
        });
      }
    }
  });
});

describe("nature + genre", () => {
  it("取同类下一个，末尾环形回第一条", () => {
    expect(pickNext(withArgs({ workIndex: 0 }))).toEqual({
      kind: "urn",
      urn: "ppp://a/w/2",
      reason: "sibling",
    });
    expect(pickNext(withArgs({ workIndex: 2 }))).toEqual({
      kind: "urn",
      urn: "ppp://a/w/1",
      reason: "sibling",
    });
  });

  it("同类为空 ⇒ stop", () => {
    expect(pickNext(withArgs({ siblings: [] }))).toEqual({ kind: "stop", reason: "empty" });
  });

  it("下标越界会被钳住，不崩", () => {
    expect(pickNext(withArgs({ workIndex: 99 }))).toEqual({
      kind: "urn",
      urn: "ppp://a/w/1",
      reason: "sibling",
    });
  });
});

describe("nature + series", () => {
  it("有下一集 ⇒ 下一集（不带 view 变更）", () => {
    expect(pickNext(withArgs({ view: "series", epIndex: 0 }))).toEqual({
      kind: "urn",
      urn: "ppp://a/w/1#e2",
      reason: "episode",
    });
  });

  it("最后一集播完 ⇒ 切成类视图 + 同类下一个（Kevin 口径：不停下）", () => {
    expect(pickNext(withArgs({ view: "series", epIndex: 1 }))).toEqual({
      kind: "urn",
      urn: "ppp://a/w/2",
      reason: "sibling",
      view: "genre",
    });
  });

  it("最后一集且同类为空 ⇒ stop", () => {
    expect(pickNext(withArgs({ view: "series", epIndex: 1, siblings: [] }))).toEqual({
      kind: "stop",
      reason: "empty",
    });
  });

  it("单集作品（episodes 只有当前）⇒ 直接进同类下一个", () => {
    expect(
      pickNext(withArgs({ view: "series", epIndex: 0, episodes: ["ppp://a/w/1#only"] })),
    ).toEqual({
      kind: "urn",
      urn: "ppp://a/w/2",
      reason: "sibling",
      view: "genre",
    });
  });
});

describe("custom", () => {
  it("按自选列表顺序取下一条，末尾环形", () => {
    const custom = ["ppp://a/w/1", "ppp://b/w/9", "ppp://c/w/5"];
    expect(pickNext(withArgs({ listStatus: "custom", custom, currentUrn: "ppp://a/w/1" }))).toEqual({
      kind: "urn",
      urn: "ppp://b/w/9",
      reason: "custom",
    });
    expect(pickNext(withArgs({ listStatus: "custom", custom, currentUrn: "ppp://c/w/5" }))).toEqual({
      kind: "urn",
      urn: "ppp://a/w/1",
      reason: "custom",
    });
  });

  it("自选优先于 view_status（集视图下也走自选）", () => {
    expect(
      pickNext(
        withArgs({
          listStatus: "custom",
          view: "series",
          epIndex: 0,
          custom: ["ppp://a/w/1", "ppp://b/w/9"],
        }),
      ),
    ).toEqual({ kind: "urn", urn: "ppp://b/w/9", reason: "custom" });
  });

  it("当前片不在表里 ⇒ 从表头开始；表空 ⇒ stop", () => {
    expect(
      pickNext(withArgs({ listStatus: "custom", custom: ["ppp://b/w/9"], currentUrn: "ppp://a/w/1" })),
    ).toEqual({ kind: "urn", urn: "ppp://b/w/9", reason: "custom" });
    expect(pickNext(withArgs({ listStatus: "custom", custom: [] }))).toEqual({
      kind: "stop",
      reason: "empty",
    });
  });

  it("身份比较忽略评级字母", () => {
    expect(sameIdentity("ppp://a/x/1", "ppp://u/x/1")).toBe(true);
    expect(sameIdentity("ppp://a/x/1#e1", "ppp://a/x/1#e2")).toBe(false);
  });
});
