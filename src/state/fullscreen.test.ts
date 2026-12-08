// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it, beforeEach } from "vitest";
import {
  attachTauriFullscreen,
  combineFullscreen,
  exitFullscreenPlan,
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

describe("exitFullscreenPlan（退出全屏的双路计划，Kevin ④b）", () => {
  it("只有元素全屏（浏览器预览）⇒ 只走 document.exitFullscreen()", () => {
    expect(exitFullscreenPlan(true, false)).toEqual({ element: true, window: false });
  });

  it("只有窗口全屏（Tauri 绿灯，元素那路不存在）⇒ 只走 setFullscreen(false) —— 旧实现的死穴", () => {
    // 从窗口全屏进入时 document.fullscreenElement 为 null：旧代码 early-return ⇒ ESC 哑掉
    expect(exitFullscreenPlan(false, true)).toEqual({ element: false, window: true });
    // 计划非空 ⇒ 有通道可退，不再是「直接什么都不做」
    const plan = exitFullscreenPlan(false, true);
    expect(plan.element || plan.window).toBe(true);
  });

  it("两路都在（元素全屏叠在窗口全屏里）⇒ 两通道一起退", () => {
    expect(exitFullscreenPlan(true, true)).toEqual({ element: true, window: true });
  });

  it("两路都不可用（headless 假全屏）⇒ 计划为空，调用方走本地态归零兜底", () => {
    expect(exitFullscreenPlan(false, false)).toEqual({ element: false, window: false });
  });

  it("非严格布尔入参按 false 处理（不抛）", () => {
    expect(exitFullscreenPlan(1 as unknown as boolean, 0 as unknown as boolean)).toEqual({
      element: false,
      window: false,
    });
  });

  it("任一通道成功即算退出：与 combineFullscreen 同一 OR 口径", () => {
    expect(combineFullscreen(false, true)).toBe(true); // 窗口通道成功
    expect(combineFullscreen(true, false)).toBe(true); // 元素通道成功
    expect(combineFullscreen(false, false)).toBe(false); // 全失败 ⇒ 不算退出
  });
});
