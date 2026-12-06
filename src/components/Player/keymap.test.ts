// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { actionFor, isBrightnessKey, stepRate, SEEK_STEP, SEEK_STEP_FAST } from "./keymap";

/**
 * 键位表（Kevin 定稿）：
 * Space 播放暂停 / Esc 退全屏 / F 全屏 / ←→ ±5s / Ctrl+←→ ±30s /
 * M 静音 / C 加速 · X 复位 · Z 减速 / ↑↓ 亮度（不进这张表）
 */
describe("actionFor（键 → 动作）", () => {
  it("Space ⇒ 播放暂停（含旧浏览器 Spacebar）", () => {
    expect(actionFor({ key: " " })).toEqual({ kind: "togglePlay" });
    expect(actionFor({ key: "Spacebar" })).toEqual({ kind: "togglePlay" });
  });

  it("Esc ⇒ 只退出全屏；F ⇒ 全屏开关", () => {
    expect(actionFor({ key: "Escape" })).toEqual({ kind: "exitFullscreen" });
    expect(actionFor({ key: "f" })).toEqual({ kind: "toggleFullscreen" });
    expect(actionFor({ key: "F" })).toEqual({ kind: "toggleFullscreen" });
  });

  it("← / → ⇒ 5 秒；Ctrl+← / → ⇒ 30 秒（方向对：左退右进）", () => {
    expect(actionFor({ key: "ArrowLeft" })).toEqual({ kind: "seek", delta: -SEEK_STEP });
    expect(actionFor({ key: "ArrowRight" })).toEqual({ kind: "seek", delta: SEEK_STEP });
    expect(actionFor({ key: "ArrowLeft", ctrlKey: true })).toEqual({
      kind: "seek",
      delta: -SEEK_STEP_FAST,
    });
    expect(actionFor({ key: "ArrowRight", ctrlKey: true })).toEqual({
      kind: "seek",
      delta: SEEK_STEP_FAST,
    });
    expect(SEEK_STEP).toBe(5);
    expect(SEEK_STEP_FAST).toBe(30);
  });

  it("M 静音；C/X/Z 倍速（C 加速 / X 复位 / Z 减速）", () => {
    expect(actionFor({ key: "m" })).toEqual({ kind: "toggleMute" });
    expect(actionFor({ key: "c" })).toEqual({ kind: "rate", step: 1 });
    expect(actionFor({ key: "x" })).toEqual({ kind: "rate", step: 0 });
    expect(actionFor({ key: "z" })).toEqual({ kind: "rate", step: -1 });
  });

  it("↑ / ↓ 不进这张表（归 arrowGesture 管亮度与换片）", () => {
    expect(actionFor({ key: "ArrowUp" })).toBeNull();
    expect(actionFor({ key: "ArrowDown" })).toBeNull();
    expect(isBrightnessKey({ key: "ArrowUp" })).toBe(true);
    expect(isBrightnessKey({ key: "ArrowDown" })).toBe(true);
    expect(isBrightnessKey({ key: " " })).toBe(false);
  });

  it("meta / alt 组合一律不接管（系统快捷键优先）", () => {
    expect(actionFor({ key: " ", metaKey: true })).toBeNull();
    expect(actionFor({ key: "f", altKey: true })).toBeNull();
    expect(actionFor({ key: "ArrowRight", metaKey: true })).toBeNull();
  });

  it("Ctrl 只对方向键有意义：Ctrl+M / Ctrl+F / Ctrl+Space 放行系统", () => {
    expect(actionFor({ key: "m", ctrlKey: true })).toBeNull();
    expect(actionFor({ key: "f", ctrlKey: true })).toBeNull();
    expect(actionFor({ key: " ", ctrlKey: true })).toBeNull();
  });

  it("无关键返回 null（不 preventDefault）", () => {
    expect(actionFor({ key: "q" })).toBeNull();
    expect(actionFor({ key: "Enter" })).toBeNull();
  });
});

describe("stepRate（倍速档进）", () => {
  it("C 逐档加速、Z 逐档减速，两端夹住（不绕回）", () => {
    expect(stepRate(1, 1)).toBe(1.25);
    expect(stepRate(2, 1)).toBe(2);
    expect(stepRate(0.5, -1)).toBe(0.5);
    expect(stepRate(1, -1)).toBe(0.75);
  });

  it("X 无条件复位 1×", () => {
    expect(stepRate(2, 0)).toBe(1);
    expect(stepRate(0.5, 0)).toBe(1);
  });

  it("浮点 playbackRate（1.0000001）也能落到正确档位", () => {
    expect(stepRate(1.0000001, 1)).toBe(1.25);
    expect(stepRate(1.0000001, -1)).toBe(0.75);
  });
});

describe("clickGesture（单击播放 / 双击全屏）", () => {
  let onSingle: ReturnType<typeof vi.fn>;
  let onDouble: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    onSingle = vi.fn();
    onDouble = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("单击延迟 250ms 后只触发一次播放/暂停", async () => {
    const { createClickGesture, CLICK_DOUBLE_MS } = await import("./clickGesture");
    const g = createClickGesture({ onSingle, onDouble, isEnabled: () => true });
    g.click();
    expect(onSingle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CLICK_DOUBLE_MS);
    expect(onSingle).toHaveBeenCalledTimes(1);
    expect(onDouble).not.toHaveBeenCalled();
    g.dispose();
  });

  it("窗口内第二下 ⇒ 只触发全屏，不闪播放态", async () => {
    const { createClickGesture, CLICK_DOUBLE_MS } = await import("./clickGesture");
    const g = createClickGesture({ onSingle, onDouble, isEnabled: () => true });
    g.click();
    vi.advanceTimersByTime(CLICK_DOUBLE_MS - 60);
    g.click();
    vi.advanceTimersByTime(CLICK_DOUBLE_MS * 2);
    expect(onDouble).toHaveBeenCalledTimes(1);
    expect(onSingle).not.toHaveBeenCalled();
    g.dispose();
  });

  it("锁定时点击无效；dispose 清掉待定单击（不发幽灵播放态）", async () => {
    const { createClickGesture, CLICK_DOUBLE_MS } = await import("./clickGesture");
    const locked = createClickGesture({ onSingle, onDouble, isEnabled: () => false });
    locked.click();
    vi.advanceTimersByTime(CLICK_DOUBLE_MS * 2);
    expect(onSingle).not.toHaveBeenCalled();
    locked.dispose();

    const g = createClickGesture({ onSingle, onDouble, isEnabled: () => true });
    g.click();
    g.dispose();
    vi.advanceTimersByTime(CLICK_DOUBLE_MS * 2);
    expect(onSingle).not.toHaveBeenCalled();
  });
});
