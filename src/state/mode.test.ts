// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * M-1 · 模式状态机单测：六条转换路径 + 两道写入闸 + 订阅 + gray 源可见性口径。
 * 纯内存断言 —— 这里绝不出现 localStorage / sessionStorage / cookie / URL
 * （`grayVisible()` 只读 `getMode()`，不碰任何存储；带存储的断言在 sources.test.ts）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyModeAction,
  canWriteHistory,
  canWriteProgress,
  getMode,
  setMode,
  subscribeMode,
  type Mode,
} from "./mode";
import { grayVisible } from "./sources";

beforeEach(() => setMode("normal"));
afterEach(() => setMode("normal"));

describe("mode 状态机（M-1 六条路径）", () => {
  it("路径1 普通 → 无痕：写入闸同时关闭，订阅者收到新值", () => {
    const seen: Mode[] = [];
    const off = subscribeMode((m) => seen.push(m));

    expect(getMode()).toBe("normal");
    expect(canWriteHistory()).toBe(true);
    expect(canWriteProgress()).toBe(true);

    expect(applyModeAction("incognito")).toBe("incognito");
    expect(getMode()).toBe("incognito");
    expect(canWriteHistory()).toBe(false);
    expect(canWriteProgress()).toBe(false);
    expect(seen).toEqual(["incognito"]);

    off();
  });

  it("路径2 无痕 → 普通：两道写入闸恢复放行", () => {
    setMode("incognito");
    expect(applyModeAction("incognito")).toBe("normal");
    expect(getMode()).toBe("normal");
    expect(canWriteHistory()).toBe(true);
    expect(canWriteProgress()).toBe(true);
  });

  it("路径3 隐藏 + 退出无痕 → 普通（隐藏被强制关闭）", () => {
    setMode("hidden");
    expect(applyModeAction("incognito")).toBe("normal");
    expect(getMode()).toBe("normal");
    expect(canWriteHistory()).toBe(true);
    expect(canWriteProgress()).toBe(true);
  });

  it("路径4 无痕 → 隐藏：两道闸保持关闭", () => {
    setMode("incognito");
    expect(applyModeAction("hidden")).toBe("hidden");
    expect(getMode()).toBe("hidden");
    expect(canWriteHistory()).toBe(false);
    expect(canWriteProgress()).toBe(false);
  });

  it("路径5 隐藏 → 无痕：仍在隐私态，闸不放开", () => {
    setMode("hidden");
    expect(applyModeAction("hidden")).toBe("incognito");
    expect(getMode()).toBe("incognito");
    expect(canWriteHistory()).toBe(false);
    expect(canWriteProgress()).toBe(false);
  });

  it("路径6 普通态收到 hidden 动作：直接忽略（模式不变、无副作用）", () => {
    const seen: Mode[] = [];
    const off = subscribeMode((m) => seen.push(m));

    expect(applyModeAction("hidden")).toBe("normal");
    expect(getMode()).toBe("normal");
    expect(seen).toEqual([]); // 连通知都没有：不闪、不提示

    // 老板键正交：任何模式下都不改模式
    setMode("hidden");
    expect(applyModeAction("boss", true)).toBe("hidden");
    expect(getMode()).toBe("hidden");

    off();
  });
});

describe("gray 源可见性口径（Kevin 裁决：成人内容默认开启、只在隐藏模式显示）", () => {
  it("普通 / 无痕 → gray 不可见；隐藏 → 可见（退出隐藏立刻收回）", () => {
    setMode("normal");
    expect(grayVisible()).toBe(false);

    setMode("incognito");
    expect(grayVisible()).toBe(false);

    setMode("hidden");
    expect(grayVisible()).toBe(true);

    // 路径5：隐藏 → 无痕，gray 可见性随之收回
    expect(applyModeAction("hidden")).toBe("incognito");
    expect(grayVisible()).toBe(false);

    setMode("normal");
    expect(grayVisible()).toBe(false);
  });

  it("普通态收到 hidden 动作被忽略 ⇒ gray 仍然不可见", () => {
    expect(applyModeAction("hidden")).toBe("normal");
    expect(getMode()).toBe("normal");
    expect(grayVisible()).toBe(false);
  });

  it("模式变更广播：订阅者拿到的模式与 grayVisible() 同步", () => {
    const seen: Mode[] = [];
    const off = subscribeMode(() => seen.push(getMode()));
    setMode("hidden");
    expect(seen).toEqual(["hidden"]);
    expect(grayVisible()).toBe(true);
    off();
    setMode("normal");
    expect(grayVisible()).toBe(false);
  });
});
