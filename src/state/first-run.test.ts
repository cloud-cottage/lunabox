// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 首次启动演示源 + 版权提示（Kevin 2026-12-07 裁定）：
 *  1. 首次 `ensureFirstRunDemo()` 写入 1 条演示源且提示待弹；
 *  2. 重复调用按 **origin** 去重，不产生第二条（peerId 是占位，日后真导入可能换）；
 *  3. `settleFirstRunDemo(false)` → 源留墓碑（`deleted:true`）且不再弹；
 *  4. `settleFirstRunDemo(true)` → 源保留可用且不再弹；
 *  5. 已 settled 后 `ensureFirstRunDemo()` 不写源。
 *
 * node 环境没有 localStorage → 本文件注入一份内存实现（只挂本文件的 globalThis），
 * 与 `sources.test.ts` 同一套 MemStorage。
 *
 * `first-run.ts` 的弹窗状态是**模块级**变量：每个用例前 `vi.resetModules()` 再动态
 * import，拿到干净的 pending / settled 状态（localStorage 每例也清空）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSources } from "./sources";
import { DEMO_SOURCE, FIRST_RUN_KEY } from "./first-run";

/** Storage 同形的内存实现（getItem 缺键返回 null，与浏览器一致） */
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

type FirstRun = typeof import("./first-run");

/** 每个用例拿一份干净的 first-run 模块（模块级 pending 状态不跨用例串味） */
async function freshFirstRun(): Promise<FirstRun> {
  vi.resetModules();
  return (await import("./first-run")) as FirstRun;
}

/** 注册表里同 origin 的条目（去重口径就是 origin） */
function sameOrigin() {
  return loadSources().filter((s) => s.origin === DEMO_SOURCE.origin);
}

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
});

afterEach(() => {
  store.clear();
  delete glob.localStorage;
  vi.resetModules();
});

describe("DEMO_SOURCE 常量：字段与 Kevin 定稿逐字一致", () => {
  it("peerId / origin / tier / risk / capabilities / verify / enabled", () => {
    expect(DEMO_SOURCE.peerId).toBe("bili_kn");
    expect(DEMO_SOURCE.name).toBe("哔哩哔哩知识");
    expect(DEMO_SOURCE.version).toBe("1.0.0");
    expect(DEMO_SOURCE.origin).toBe(
      "https://cdn.jsdelivr.net/gh/co-drink/ppp_bili_kn@main/manifest.json",
    );
    expect(DEMO_SOURCE.tier).toBe("L1");
    expect(DEMO_SOURCE.risk).toBe("safe");
    expect(DEMO_SOURCE.description).toBe(
      "哔哩哔哩知识演示源（PPP 可插拔载荷演示，非官方内容）",
    );
    expect(DEMO_SOURCE.capabilities).toEqual([
      "browse",
      "search",
      "detail",
      "playback",
    ]);
    // manifest 仓还空（404）：只标 pending，不联网、不因此判 fail
    expect(DEMO_SOURCE.verify).toBe("pending");
    expect(DEMO_SOURCE.enabled).toBe(true);
    expect(typeof DEMO_SOURCE.importedAt).toBe("number");
    expect(FIRST_RUN_KEY).toBe("flow.firstRunDemo");
  });
});

describe("ensureFirstRunDemo：首启写入 + 按 origin 去重", () => {
  it("首次调用写入 1 条源，且提示待弹", async () => {
    const fr = await freshFirstRun();
    expect(fr.getFirstRunPrompt()).toBe(false);
    expect(fr.ensureFirstRunDemo()).toBe(true);
    expect(fr.getFirstRunPrompt()).toBe(true);

    const hits = sameOrigin();
    expect(hits).toHaveLength(1);
    expect(hits[0].peerId).toBe("bili_kn");
    expect(hits[0].deleted).toBeUndefined();
    expect(hits[0].enabled).toBe(true);
    expect(hits[0].verify).toBe("pending");
    // 注册表总数 = 1（首启前是空的）
    expect(loadSources()).toHaveLength(1);
  });

  it("重复调用不产生第二条（按 origin 去重）", async () => {
    const fr = await freshFirstRun();
    fr.ensureFirstRunDemo();
    fr.ensureFirstRunDemo();
    expect(fr.ensureFirstRunDemo()).toBe(true); // 未 settled：仍算待弹，但不重写
    expect(sameOrigin()).toHaveLength(1);
    expect(loadSources()).toHaveLength(1);
  });

  it("注册表已有同 origin 条目（哪怕 peerId 不同）：不写、不重复", async () => {
    const fr = await freshFirstRun();
    store.setItem(
      "flow.sources",
      JSON.stringify([{ ...DEMO_SOURCE, peerId: "bili_kn_real" }]),
    );
    expect(fr.ensureFirstRunDemo()).toBe(true);
    expect(loadSources()).toHaveLength(1);
    expect(sameOrigin()[0].peerId).toBe("bili_kn_real");
  });
});

describe("settleFirstRunDemo：两种选择都只弹一次", () => {
  it("accept=false → 源被墓碑（deleted:true）、不再弹，ensure 也不复活", async () => {
    const fr = await freshFirstRun();
    fr.ensureFirstRunDemo();
    fr.settleFirstRunDemo(false);

    expect(fr.getFirstRunPrompt()).toBe(false);
    expect(store.getItem(FIRST_RUN_KEY)).toBe("settled");
    const hits = sameOrigin();
    expect(hits).toHaveLength(1);
    expect(hits[0].deleted).toBe(true);
    expect(hits[0].enabled).toBe(false);

    // 已 settled：ensure 既不弹也不写
    expect(fr.ensureFirstRunDemo()).toBe(false);
    expect(fr.getFirstRunPrompt()).toBe(false);
    expect(sameOrigin()).toHaveLength(1);
    // 手动 request 也不再弹（告知义务已履行）
    fr.requestFirstRunDemo();
    expect(fr.getFirstRunPrompt()).toBe(false);
  });

  it("accept=true → 源保留可用（无墓碑）、不再弹", async () => {
    const fr = await freshFirstRun();
    fr.ensureFirstRunDemo();
    fr.settleFirstRunDemo(true);

    expect(fr.getFirstRunPrompt()).toBe(false);
    expect(store.getItem(FIRST_RUN_KEY)).toBe("settled");
    const hits = sameOrigin();
    expect(hits).toHaveLength(1);
    expect(hits[0].deleted).toBeUndefined();
    expect(hits[0].enabled).toBe(true);

    expect(fr.ensureFirstRunDemo()).toBe(false);
    expect(fr.getFirstRunPrompt()).toBe(false);
    fr.requestFirstRunDemo();
    expect(fr.getFirstRunPrompt()).toBe(false);
  });
});

describe("已 settled 后：ensure 不写源", () => {
  it("settled + 注册表被清空 → ensure 返回 false 且一条都不写", async () => {
    const fr = await freshFirstRun();
    fr.ensureFirstRunDemo();
    fr.settleFirstRunDemo(true);
    // 模拟用户随后删光了源（或换了个清空过的注册表）
    store.setItem("flow.sources", JSON.stringify([]));
    expect(fr.ensureFirstRunDemo()).toBe(false);
    expect(loadSources()).toHaveLength(0);
    expect(fr.getFirstRunPrompt()).toBe(false);
  });

  it("settled 键写错值（非 settled）→ 视为未处理，仍会再弹一次", async () => {
    const fr = await freshFirstRun();
    store.setItem(FIRST_RUN_KEY, "nope");
    expect(fr.ensureFirstRunDemo()).toBe(true);
    expect(fr.getFirstRunPrompt()).toBe(true);
  });
});
