// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 契约 v1.0.6 / SDK 0.2.1：**评级字母不参与地址身份**（§3.3 步骤 5）。
 *
 *   ppp://a/<peer>/<item>      ≡ ppp://u/<peer>/<item>
 *   ppp://g?src=X              ≡ ppp://x?src=X
 *   ppp://x/<host>/<path>      ≡ ppp://c?src=https://<host>/<path>   （两种导入形态同一身份）
 *
 * 缓存 / 去重 / 收藏 / 分享 / 播放进度一律按身份，不按整串 urn ——
 * 否则同一条内容换个字母就会变成两条收藏、两份进度。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { addressIdentity, pppCacheKey } from "@ppp0/core";
import { addressKey } from "./ppp-addr";
import { hasFavorite, readFavorites, toggleFavorite, FAVORITES_KEY } from "./state/library";
import { progressKey } from "./components/Player/useProgress";

class MemStorage {
  private m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  clear(): void {
    this.m.clear();
  }
  getItem(key: string): string | null {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.m.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.m.delete(key);
  }
  setItem(key: string, value: string): void {
    this.m.set(key, String(value));
  }
}

const store = new MemStorage();
const glob = globalThis as { localStorage?: unknown };

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
});

describe("addressIdentity：字母不参与（条目 a ≡ u）", () => {
  it("同一条目的两档字母 → 同一身份", () => {
    expect(addressIdentity("ppp://a/demo/1")).toBe(addressIdentity("ppp://u/demo/1"));
    expect(addressIdentity("ppp://b/demo/1")).toBe(addressIdentity("ppp://v/demo/1"));
  });

  it("分集进身份、参数按规范归一", () => {
    expect(addressIdentity("ppp://a/demo/1#ep2")).toBe(addressIdentity("ppp://u/demo/1#ep2"));
    expect(addressIdentity("ppp://a/demo/1#ep2")).not.toBe(addressIdentity("ppp://a/demo/1"));
    expect(addressIdentity("ppp://a/demo/1?qn=720")).not.toBe(addressIdentity("ppp://a/demo/1"));
  });

  it("导入两形态（query / path）对同一源给同一身份，且导入字母无关", () => {
    const viaQuery = addressIdentity("ppp://c?src=https%3A%2F%2Fa.com%2Fs.json");
    const viaAdult = addressIdentity("ppp://x?src=https%3A%2F%2Fa.com%2Fs.json");
    const viaPath = addressIdentity("ppp://x/a.com/s.json");
    expect(viaQuery).toBe(viaAdult);
    expect(viaQuery).toBe(viaPath);
  });

  it("缓存键就是身份（pppCacheKey ≡ addressIdentity）", () => {
    for (const uri of ["ppp://a/demo/1", "ppp://x/a.com/s.json", "ppp://c?src=https%3A%2F%2Fa.com%2Fs.json"]) {
      expect(pppCacheKey(uri)).toBe(addressIdentity(uri));
    }
  });
});

describe("LunaBox 的 addressKey：委托 core，非 ppp 原样返回", () => {
  it("与 core 一致", () => {
    expect(addressKey("ppp://a/demo/1")).toBe(addressIdentity("ppp://a/demo/1"));
    expect(addressKey("ppp://x/a.com/s.json")).toBe(addressIdentity("ppp://x/a.com/s.json"));
  });

  it("非 ppp 地址 / 非法地址不抛，退回原串", () => {
    expect(addressKey("https://a.com/x.json")).toBe("https://a.com/x.json");
    expect(addressKey("ppp://peer/1")).toBe("ppp://peer/1"); // 裸地址非法 → 原串
  });
});

describe("收藏与进度按身份去重（换字母不产生副本）", () => {
  it("进度键：a 与 u 同键", () => {
    expect(progressKey("ppp://a/demo/1")).toBe(progressKey("ppp://u/demo/1"));
    expect(progressKey("ppp://a/demo/1")).not.toBe(progressKey("ppp://a/demo/2"));
  });

  it("收藏：加了 a 档后，u 档视为同一条（不会出现两条）", () => {
    const first = toggleFavorite("ppp://a/demo/1");
    expect(first.added).toBe(true);
    expect(hasFavorite("ppp://u/demo/1")).toBe(true);
    const second = toggleFavorite("ppp://u/demo/1");
    expect(second.added).toBe(false); // 再点 = 取消收藏，而不是新增
    expect(readFavorites()).toHaveLength(0);
  });

  it("存量数据里同一身份的多条会被读时归一（保留最新一条）", () => {
    store.setItem(
      FAVORITES_KEY,
      JSON.stringify(["ppp://u/demo/1", "ppp://a/demo/1", "ppp://a/demo/2"]),
    );
    const list = readFavorites();
    expect(list).toHaveLength(2);
    expect(list[0]).toBe("ppp://u/demo/1"); // 保留原串（展示用），身份只用于去重
  });

  it("不同分集仍是不同收藏", () => {
    toggleFavorite("ppp://a/demo/1#ep1");
    toggleFavorite("ppp://a/demo/1#ep2");
    expect(readFavorites()).toHaveLength(2);
  });
});
