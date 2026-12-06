// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it, beforeEach } from "vitest";
import {
  attachTauriFullscreen,
  combineFullscreen,
  fullscreenFlagFrom,
  getFullscreen,
  setFullscreenFlag,
  subscribeFullscreen,
  syncFullscreenFromDom,
} from "./fullscreen";

/** 节点环境没有 DOM：造一个只带 dataset 的最小根（dataset 写入断言用） */
function stubRoot(): HTMLElement {
  return { dataset: {} } as unknown as HTMLElement;
}

describe("fullscreen（全屏 flag 的单一真相）", () => {
  beforeEach(() => {
    // 复位：快照 + dataset，避免用例之间串状态
    setFullscreenFlag(false, stubRoot());
  });

  it("fullscreenFlagFrom：传入 el|null 得到 flag", () => {
    expect(fullscreenFlagFrom(null)).toBe(false);
    expect(fullscreenFlagFrom(undefined)).toBe(false);
    expect(fullscreenFlagFrom({} as Element)).toBe(true);
  });

  it("combineFullscreen：元素全屏 / 窗口全屏任一为真即真", () => {
    expect(combineFullscreen(false, false)).toBe(false);
    expect(combineFullscreen(true, false)).toBe(true);
    expect(combineFullscreen(false, true)).toBe(true);
    expect(combineFullscreen(true, true)).toBe(true);
  });

  it("setFullscreenFlag 写 dataset：true → \"1\"、false → \"0\"（唯一落地通道）", () => {
    const root = stubRoot();
    setFullscreenFlag(true, root);
    expect(root.dataset.fullscreen).toBe("1");
    setFullscreenFlag(false, root);
    expect(root.dataset.fullscreen).toBe("0");
    expect(getFullscreen()).toBe(false);
  });

  it("setFullscreenFlag 不带 root 时不抛（node 无 document）", () => {
    expect(() => setFullscreenFlag(true)).not.toThrow();
    expect(getFullscreen()).toBe(true);
    expect(() => setFullscreenFlag(false)).not.toThrow();
  });

  it("subscribeFullscreen：值变化时回调、同值不回调、退订后不再回调", () => {
    const root = stubRoot();
    const seen: boolean[] = [];
    const off = subscribeFullscreen((on) => seen.push(on));

    setFullscreenFlag(true, root); // false → true：回调一次
    setFullscreenFlag(true, root); // 同值：不回调
    setFullscreenFlag(false, root); // true → false：回调一次
    expect(seen).toEqual([true, false]);
    expect(root.dataset.fullscreen).toBe("0");

    off();
    setFullscreenFlag(true, root);
    expect(seen).toEqual([true, false]);
  });

  it("订阅者抛错不打断其余订阅者，也不往上抛", () => {
    const off1 = subscribeFullscreen(() => {
      throw new Error("boom");
    });
    const seen: boolean[] = [];
    const off2 = subscribeFullscreen((on) => seen.push(on));
    expect(() => setFullscreenFlag(true, stubRoot())).not.toThrow();
    expect(seen).toEqual([true]);
    off1();
    off2();
    setFullscreenFlag(false, stubRoot());
  });

  it("syncFullscreenFromDom：node 下没有 document 也不抛，按无全屏元素落 \"0\"", () => {
    const root = stubRoot();
    expect(() => syncFullscreenFromDom(root)).not.toThrow();
    expect(root.dataset.fullscreen).toBe("0");
    expect(getFullscreen()).toBe(false);
  });

  it("Tauri 不可用（node / 浏览器预览）：attachTauriFullscreen 不抛、返回可调用的退订", async () => {
    // 若它抛，本用例直接失败 —— 这就是「不抛」的断言
    const off = await attachTauriFullscreen();
    expect(typeof off).toBe("function");
    expect(() => off?.()).not.toThrow();
    // 退订后再来一次也幂等
    expect(() => off?.()).not.toThrow();
    expect(getFullscreen()).toBe(false);
  });
});
