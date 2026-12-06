// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * gray 源可见性 + 设置页成人开关删除（Kevin 裁决，2026-12-04）：
 *  1. gray 源**只在隐藏模式可见**：普通 / 无痕下 `visibleSources()` / `isSourceVisible()`
 *     一律排除 gray，隐藏态才放行（enabled / deleted 两道闸在任何模式下都优先）；
 *  2. 设置里**没有**成人内容开关：`FlowSettings` 无 `adult` 字段，旧数据里的 `adult`
 *     键读时忽略、写时被淘汰；
 *  3. 快捷键区两行只读展示（老板键 Ctrl+Q / 无痕 Ctrl+N，文案含「固定」），
 *     整个小节没有任何输入控件；隐藏模式那一行不展示（无 sc-hidden、无 Ctrl+H 文案）。
 *
 * node 环境没有 localStorage → 本文件注入一份内存实现（只挂本文件的 globalThis）。
 * 项目未装 @types/node（tsconfig lib = ES2021 + DOM）→ node:fs / node:url 走
 * **非字面量 specifier 的动态 import**：运行期由 Node 解析，编译期不需要 node 类型。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setMode, type Mode } from "./mode";
import {
  BUILTIN_SOURCES,
  adultVisible,
  grayVisible,
  isAdultSource,
  isSourceVisible,
  visibleSources,
} from "./sources";
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "./settings";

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

function seedRegistry(): void {
  // 与 ensureSeeded() 同一口径：把内置源（含 gray 的 demo-gray）整批写进注册表
  store.setItem("flow.sources", JSON.stringify(BUILTIN_SOURCES.map((s) => ({ ...s }))));
}

/** 非字面量 specifier：绕开「无 @types/node」的模块解析，运行期仍是原生 import */
async function nodeMod<T>(name: string): Promise<T> {
  const spec = ["node", name].join(":");
  return (await import(spec)) as T;
}

/** 读仓库里的源码文本（grep 断言用） */
async function readSource(rel: string): Promise<string> {
  const fs = await nodeMod<{ readFileSync: (p: string, enc: "utf8") => string }>("fs");
  const url = await nodeMod<{ fileURLToPath: (u: URL | string) => string }>("url");
  return fs.readFileSync(url.fileURLToPath(new URL(rel, import.meta.url)), "utf8");
}

const SETTINGS_TSX = "../pages/Settings.tsx";
const SETTINGS_TS = "./settings.ts";

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
  setMode("normal");
});

afterEach(() => {
  setMode("normal");
  store.clear();
  delete glob.localStorage;
});

describe("gray 源可见性：只在隐藏模式可见", () => {
  const CASES: { mode: Mode; gray: boolean }[] = [
    { mode: "normal", gray: false },
    { mode: "incognito", gray: false },
    { mode: "hidden", gray: true },
  ];

  beforeEach(seedRegistry);

  for (const c of CASES) {
    it(`${c.mode}：成人源 ${c.gray ? "可见（且有且仅有它）" : "一律不可见"}，普通源恰好相反`, () => {
      setMode(c.mode);
      expect(grayVisible()).toBe(c.gray);
      expect(adultVisible()).toBe(c.gray);

      const ids = visibleSources().map((s) => s.peerId);
      // 隐藏模式 = 成人空间：有且仅有成人源；普通/无痕 = 只有非成人源
      expect(ids.includes("demo-gray")).toBe(c.gray);
      expect(ids.includes("demo-a")).toBe(!c.gray);
      expect(ids.includes("demo-b")).toBe(!c.gray);
      expect(ids.includes("demo-peer-local")).toBe(!c.gray);

      // 单源口径与集合口径必须一致
      expect(isSourceVisible("demo-gray")).toBe(c.gray);
      expect(isSourceVisible("demo-a")).toBe(!c.gray);
      expect(isSourceVisible("demo-b")).toBe(!c.gray);
    });
  }

  it("`mature: true`（ppp://x/ 导入）与 gray 同属成人：只在隐藏模式可见", () => {
    store.setItem(
      "flow.sources",
      JSON.stringify([
        { ...BUILTIN_SOURCES[0], peerId: "x-src", name: "成人源", risk: "safe", mature: true },
        ...BUILTIN_SOURCES.map((s) => ({ ...s })),
      ]),
    );
    setMode("normal");
    expect(visibleSources().map((s) => s.peerId)).not.toContain("x-src");
    expect(isSourceVisible("x-src")).toBe(false);
    expect(isAdultSource({ mature: true, risk: "safe" })).toBe(true);

    // 门就是隐藏模式本身：不需要额外的"已同意"标记（同意只在导入时问）
    setMode("hidden");
    const hiddenIds = visibleSources().map((s) => s.peerId);
    expect(hiddenIds).toContain("x-src");
    expect(hiddenIds).toContain("demo-gray");
    // 隐藏模式有且仅有成人源
    expect(hiddenIds).not.toContain("demo-a");
    expect(isSourceVisible("x-src")).toBe(true);
  });

  it("enabled / deleted 两道闸优先于模式：停用或删除的 gray 源在隐藏态也不可见", () => {
    store.setItem(
      "flow.sources",
      JSON.stringify(
        BUILTIN_SOURCES.map((s) =>
          s.peerId === "demo-gray" ? { ...s, enabled: false } : { ...s },
        ),
      ),
    );
    setMode("hidden");
    expect(isSourceVisible("demo-gray")).toBe(false);
    expect(visibleSources().map((s) => s.peerId)).not.toContain("demo-gray");

    store.setItem(
      "flow.sources",
      JSON.stringify(BUILTIN_SOURCES.map((s) => ({ ...s, deleted: true }))),
    );
    setMode("hidden");
    expect(isSourceVisible("demo-gray")).toBe(false);
    expect(visibleSources()).toEqual([]);
  });

  it("注册表为空（还没进过源管理）时按内置源风险判：gray 只在隐藏态可见", () => {
    for (const [mode, want] of [
      ["normal", false],
      ["incognito", false],
      ["hidden", true],
    ] as [Mode, boolean][]) {
      setMode(mode);
      expect(isSourceVisible("demo-gray")).toBe(want);
      // 隐藏模式是成人空间：普通源在隐藏态反而不可见
      expect(isSourceVisible("demo-a")).toBe(!want);
    }
  });
});

describe("设置：成人内容开关已删除", () => {
  it("DEFAULT_SETTINGS / loadSettings 都没有 adult 字段", () => {
    expect(DEFAULT_SETTINGS).not.toHaveProperty("adult");
    expect(Object.keys(loadSettings()).sort()).toEqual(
      Object.keys(DEFAULT_SETTINGS).sort(),
    );
    expect(loadSettings()).not.toHaveProperty("adult");
  });

  it("旧数据里的 adult 键被忽略，且下一次写入即被淘汰", () => {
    store.setItem(
      "flow.settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, adult: true, junk: "x" }),
    );
    const loaded = loadSettings();
    expect(loaded).not.toHaveProperty("adult");

    const next = saveSettings({ autoplay: false });
    expect(next).not.toHaveProperty("adult");
    const raw = JSON.parse(store.getItem("flow.settings") as string) as Record<string, unknown>;
    expect(raw).not.toHaveProperty("adult");
    expect(raw.autoplay).toBe(false);
  });

  it("grep 断言：settings.ts 与 Settings.tsx 里不再出现成人开关", async () => {
    expect(await readSource(SETTINGS_TS)).not.toMatch(/\badult\b/i);
    expect(await readSource(SETTINGS_TSX)).not.toMatch(/\badult\b/i);
    expect(await readSource(SETTINGS_TSX)).not.toMatch(/set-adult/i);
  });
});

describe("设置：快捷键两行只读展示（老板键 / 无痕），隐藏模式行不展示", () => {
  it("快捷键小节文案含「固定」，且整节没有任何输入控件", async () => {
    const src = await readSource(SETTINGS_TSX);
    const start = src.indexOf('data-testid="set-shortcuts"');
    const end = src.indexOf('data-testid="set-about"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const section = src.slice(start, end);
    // 两行内容来自文件顶部的 SHORTCUTS 常量（小节里只有 `{s.label}` 渲染）
    expect(src).toContain('keys: ["Ctrl", "Q"]');
    expect(src).toContain('keys: ["Ctrl", "N"]');
    expect(src).toContain('label: "老板键');
    expect(src).toContain('label: "无痕模式');
    // 恰好两行（老板键 / 无痕），没有第三行
    expect((src.match(/testid: "sc-/g) ?? []).length).toBe(2);
    expect(section).toMatch(/固定/);
    expect(section).toMatch(/不可修改|只展示/);
    // 只读展示 ⇒ 不许有 input / select / textarea / 按钮 / 可编辑区
    expect(section).not.toMatch(/<(input|select|textarea)\b/i);
    expect(section).not.toMatch(/<button\b/i);
    expect(section).not.toMatch(/contentEditable/i);
    // 两行的抓手：SHORTCUTS 常量里有 sc-boss / sc-incognito，渲染处按 testid 输出
    expect(src).toContain('testid: "sc-boss"');
    expect(src).toContain('testid: "sc-incognito"');
    expect(section).toContain('data-testid={s.testid}');
    expect(section).toContain('data-testid="sc-boss-fixed"');
  });

  it("隐藏模式那一行不展示：无 sc-hidden 行、无 Ctrl+H 展示文案", async () => {
    const src = await readSource(SETTINGS_TSX);
    expect(src).not.toContain('testid: "sc-hidden"');
    expect(src).not.toContain("Ctrl+H");
    // 「隐藏模式 + 快捷键」这类展示文案不许出现在设置页源码里
    expect(src).not.toMatch(/隐藏模式：[^\n]*Ctrl/);
  });
});
