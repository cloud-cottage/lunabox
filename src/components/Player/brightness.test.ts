// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import {
  BRIGHTNESS_STEP,
  DEFAULT_BRIGHTNESS,
  brightnessLabel,
  clampBrightness,
  stepBrightness,
} from "./Player";

/** 模拟 `PlayerHandle.brightnessBy` 的下一档：夹取(当前 + delta) */
const step = (v: number, delta = BRIGHTNESS_STEP) => clampBrightness(v + delta);

describe("clampBrightness", () => {
  it("默认档 1.0 原样返回", () => {
    expect(DEFAULT_BRIGHTNESS).toBe(1);
    expect(clampBrightness(1)).toBe(1);
    expect(clampBrightness(1.05)).toBeCloseTo(1.05, 10);
  });

  it("下界 0.3：边界值保留、越界夹回", () => {
    expect(clampBrightness(0.3)).toBe(0.3);
    expect(clampBrightness(0.2)).toBe(0.3);
    expect(clampBrightness(-5)).toBe(0.3);
  });

  it("上界 2.0：边界值保留、越界夹回", () => {
    expect(clampBrightness(2)).toBe(2);
    expect(clampBrightness(2.5)).toBe(2);
    expect(clampBrightness(100)).toBe(2);
  });

  it("步进 0.1：加减一档，撞到上下界即停", () => {
    expect(step(1)).toBeCloseTo(1.1, 10);
    expect(step(1.1, -BRIGHTNESS_STEP)).toBeCloseTo(1, 10);
    // 1.9 + 0.1 在浮点上是 2.0000000000000004：必须被夹回 2
    expect(step(1.9)).toBe(2);
    let low = 1;
    for (let i = 0; i < 20; i += 1) low = step(low, -BRIGHTNESS_STEP);
    expect(low).toBe(0.3);
    let high = 1;
    for (let i = 0; i < 20; i += 1) high = step(high, BRIGHTNESS_STEP);
    expect(high).toBe(2);
  });

  it("NaN 兜底回 1.0；±Infinity 正常夹到边界", () => {
    expect(clampBrightness(Number.NaN)).toBe(DEFAULT_BRIGHTNESS);
    expect(clampBrightness(Number.POSITIVE_INFINITY)).toBe(2);
    expect(clampBrightness(Number.NEGATIVE_INFINITY)).toBe(0.3);
  });
});

describe("stepBrightness（真·按键契约：delta 是档数 ±1）", () => {
  it("从默认档按一次 ↑/↓ 只走 0.1（不是 1.0）", () => {
    expect(stepBrightness(1, 1)).toBeCloseTo(1.1, 10);
    expect(stepBrightness(1, -1)).toBeCloseTo(0.9, 10);
  });

  it("连按到底/到顶才停，且不越过边界", () => {
    let low = 1;
    for (let i = 0; i < 20; i += 1) low = stepBrightness(low, -1);
    expect(low).toBeCloseTo(0.3, 10);
    let high = 1;
    for (let i = 0; i < 20; i += 1) high = stepBrightness(high, 1);
    expect(high).toBeCloseTo(2, 10);
  });

  it("0 档 = 原值；NaN 兜底；浮点残留不越界", () => {
    expect(stepBrightness(1, 0)).toBe(1);
    expect(stepBrightness(Number.NaN, 1)).toBeCloseTo(1.1, 10);
    expect(stepBrightness(Number.NaN, Number.NaN)).toBe(1);
    expect(stepBrightness(1.95, 1)).toBe(2);
    expect(stepBrightness(0.35, -1)).toBeCloseTo(0.3, 10);
  });
});

describe("brightnessLabel", () => {
  it("百分比文案（OSD 用）", () => {
    expect(brightnessLabel(1)).toBe("亮度 100%");
    expect(brightnessLabel(1.3)).toBe("亮度 130%");
    expect(brightnessLabel(0.3)).toBe("亮度 30%");
    expect(brightnessLabel(2)).toBe("亮度 200%");
  });

  it("先夹取再取整：越界与碎数都归整", () => {
    expect(brightnessLabel(0.1)).toBe("亮度 30%");
    expect(brightnessLabel(5)).toBe("亮度 200%");
    expect(brightnessLabel(1.05)).toBe("亮度 105%");
    expect(brightnessLabel(Number.NaN)).toBe("亮度 100%");
  });
});
