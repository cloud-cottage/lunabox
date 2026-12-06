// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import { entryUri } from "../ppp-addr";
import { hasAdultPrefix, isAdultShareLink, shareItemUri, stripAdultPrefix } from "./share";

/**
 * 分享链接（ppp v1.0）：成人标记是**评级字母**（NC-17 条目 `u`/`v`），
 * 不再是 v0.8 的 `x/` 前缀；非成人用未分级字母（`a`/`b`）。
 * 字母不参与地址身份 ⇒ 同一 identity 换字母仍是同一条内容。
 */
describe("shareItemUri（条目分享链接的成人标记）", () => {
  it("非成人源：保持未分级字母，不带成人标记", () => {
    const plain = entryUri("bilibili.vod", "BV1Mr1ezGEva");
    const shared = shareItemUri(plain, false);
    expect(["a", "b"]).toContain(shared.slice(6, 7));
    expect(isAdultShareLink(shared)).toBe(false);
  });

  it("成人源：换成 NC-17 字母 u/v，保留分集与 peer/item", () => {
    const plain = entryUri("bilibili.vod", "BV1", { episodeId: "2-3" });
    const shared = shareItemUri(plain, true);
    expect(["u", "v"]).toContain(shared.slice(6, 7));
    expect(shared.endsWith("/bilibili.vod/BV1#2-3")).toBe(true);
    expect(isAdultShareLink(shared)).toBe(true);
    expect(hasAdultPrefix(shared)).toBe(true);
  });

  it("已带成人字母：原样返回（不重挑，同一内容不会有两串成人地址）", () => {
    const adult = entryUri("bilibili.vod", "BV1", { adult: true });
    expect(shareItemUri(adult, true)).toBe(adult);
    expect(shareItemUri(adult, false)).toBe(adult);
  });

  it("非 ppp 地址（fixture 的 search: / 空串）原样返回，不当成可分享条目", () => {
    expect(shareItemUri("search:demo-a/1#1-1", true)).toBe("search:demo-a/1#1-1");
    expect(shareItemUri("", true)).toBe("");
    expect(hasAdultPrefix("search:demo-a/1#1-1")).toBe(false);
  });

  it("非法 / 旧裸地址原样返回（不做猜测性改写）", () => {
    expect(shareItemUri("ppp://demo-l0/item-1", true)).toBe("ppp://demo-l0/item-1");
  });

  it("stripAdultPrefix 把成人字母换回未分级字母（identity 不变）", () => {
    const adult = entryUri("bilibili.vod", "BV1", { episodeId: "2-3", adult: true });
    const plain = stripAdultPrefix(adult);
    expect(isAdultShareLink(plain)).toBe(false);
    expect(["a", "b"]).toContain(plain.slice(6, 7));
    expect(plain.endsWith("/bilibili.vod/BV1#2-3")).toBe(true);
    // 已经是非成人 ⇒ 原样返回
    expect(stripAdultPrefix(plain)).toBe(plain);
  });
});
