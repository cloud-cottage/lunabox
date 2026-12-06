// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import {
  bareToEntryUri,
  entryIdentity,
  entryLetter,
  entryUri,
  firstLetter,
  importUri,
  isAdultUri,
  letterKind,
  parseEntryUri,
} from "./ppp-addr";

/** ppp v1.0 地址层：构建 / 拆解的单一出入口（口径见 ppp docs/PPP.spec.md v1.0.3） */
describe("ppp v1.0 地址层", () => {
  it("条目地址带评级字母，裸地址不再产生", () => {
    const uri = entryUri("demo-l0", "item-1");
    expect(uri).toMatch(/^ppp:\/\/[a-z]\/demo-l0\/item-1$/);
    expect(letterKind(uri)).toBe("item");
    // 同一个 identity 永远同一个字母（确定性，禁止随机）
    expect(entryUri("demo-l0", "item-1")).toBe(uri);
    expect(entryLetter("demo-l0", "item-1")).toBe(firstLetter(uri));
  });

  it("成人 ⇒ NC-17 条目字母（u/v）；非成人 ⇒ 未分级（a/b）", () => {
    const adult = entryUri("demo-l0", "item-1", { adult: true });
    expect(["u", "v"]).toContain(firstLetter(adult));
    expect(isAdultUri(adult)).toBe(true);
    expect(isAdultUri(entryUri("demo-l0", "item-1"))).toBe(false);
  });

  it("分集与参数原样保留", () => {
    const uri = entryUri("demo-l0", "item-1", { episodeId: "2", params: "qn=720" });
    expect(uri.endsWith("/demo-l0/item-1#2?qn=720")).toBe(true);
    const parsed = parseEntryUri(uri);
    expect(parsed).toMatchObject({ peerId: "demo-l0", itemId: "item-1", episodeId: "2" });
  });

  it("裸地址 / 导入地址 / 垃圾串一律 parseEntryUri → null", () => {
    for (const bad of [
      "ppp://demo-l0/item-1", // 旧裸地址：v1.0 已废除
      "ppp://c?src=https%3A%2F%2Fx.com%2Fa.json",
      "ppp://y/demo-l0/item-1", // y/z 保留无含义
      "https://demo-l0/item-1",
      "",
    ]) {
      expect(parseEntryUri(bad)).toBeNull();
    }
  });

  it("地址身份剥字母：不同字母同一 identity", () => {
    const a = parseEntryUri(entryUri("demo-l0", "item-1", { letter: "a" }));
    const u = parseEntryUri(entryUri("demo-l0", "item-1", { letter: "u" }));
    expect(a && u).toBeTruthy();
    expect(entryIdentity(a!.peerId, a!.itemId, a!.episodeId)).toBe(
      entryIdentity(u!.peerId, u!.itemId, u!.episodeId),
    );
  });

  it("导入地址：query 形态带导入字母（成人 ⇒ w/x）", () => {
    const uri = importUri("https://example.com/a.json");
    expect(uri).toMatch(/^ppp:\/\/[a-z]\?src=https%3A%2F%2Fexample\.com%2Fa\.json$/);
    expect(letterKind(uri)).toBe("import");
    const adult = importUri("https://example.com/a.json", { adult: true });
    expect(["w", "x"]).toContain(firstLetter(adult));
    expect(isAdultUri(adult)).toBe(true);
  });

  it("存量裸地址可迁移成 v1 形态；已带字母的不重复包", () => {
    expect(bareToEntryUri("ppp://demo-l0/item-1#3")).toBe(
      entryUri("demo-l0", "item-1", { episodeId: "3" }),
    );
    const v1 = entryUri("demo-l0", "item-1");
    expect(bareToEntryUri(v1)).toBeNull();
  });
});
