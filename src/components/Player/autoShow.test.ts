// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import {
  AUTO_SHOW_MS,
  inEndWindow,
  inStartWindow,
  shouldAutoShow,
  type AutoShowState,
} from "./autoShow";

/** 便于拼默认态：只覆盖要断言的字段 */
function state(patch: Partial<AutoShowState>): AutoShowState {
  return {
    playing: false,
    paused: false,
    ended: false,
    current: 0,
    duration: 0,
    playStartedAt: null,
    now: 0,
    ...patch,
  };
}

describe("inStartWindow（起播窗口 0–3s）", () => {
  const T = 1_700_000_000_000;

  it("边界：elapsed 0 / 3.000s 在窗内，3.001s 出窗", () => {
    expect(inStartWindow(T, T)).toBe(true); // 0s
    expect(inStartWindow(T, T + 3000)).toBe(true); // 3.000s
    expect(inStartWindow(T, T + 3001)).toBe(false); // 3.001s
  });

  it("未起播（null / undefined）⇒ false；默认窗长就是 3000ms", () => {
    expect(inStartWindow(null, T)).toBe(false);
    expect(inStartWindow(undefined, T)).toBe(false);
    expect(AUTO_SHOW_MS).toBe(3000);
  });

  it("自定义 ms 生效；now 早于起播（同帧 / 时钟回拨）按刚起播算", () => {
    expect(inStartWindow(T, T + 500, 400)).toBe(false);
    expect(inStartWindow(T, T - 50)).toBe(true);
  });

  it("非有限数（NaN / Infinity）⇒ false，不抛", () => {
    expect(inStartWindow(Number.NaN, T)).toBe(false);
    expect(inStartWindow(T, Number.NaN)).toBe(false);
    expect(inStartWindow(Number.POSITIVE_INFINITY, T)).toBe(false);
  });
});

describe("inEndWindow（收尾窗口：剩余 ≤3s）", () => {
  it("边界：剩余 3.000s 在窗内、3.001s 出窗", () => {
    expect(inEndWindow(97, 100)).toBe(true); // 剩 3.000s
    expect(inEndWindow(96.999, 100)).toBe(false); // 剩 3.001s
    expect(inEndWindow(99.5, 100)).toBe(true);
    expect(inEndWindow(0, 100)).toBe(false); // 刚开头
  });

  it("时长未知（duration 0 / 负数）⇒ false（Kevin 口径：duration>0 才算）", () => {
    expect(inEndWindow(0, 0)).toBe(false);
    expect(inEndWindow(3, 0)).toBe(false);
    expect(inEndWindow(1, -5)).toBe(false);
  });

  it("单位陷阱：秒差必须换算成毫秒再比 —— 剩 100s / 500s 都不在 3s 窗内", () => {
    expect(inEndWindow(500, 600)).toBe(false); // 剩 100s
    expect(inEndWindow(100, 600)).toBe(false); // 剩 500s
    expect(inEndWindow(0, 600)).toBe(false);
    expect(inEndWindow(597, 600)).toBe(true); // 剩 3s
  });

  it("current 越过 duration（负剩余）⇒ 窗内（已到片尾，等 ended 接手）", () => {
    expect(inEndWindow(101, 100)).toBe(true);
    expect(inEndWindow(100, 100)).toBe(true); // 剩 0s
  });

  it("非有限数 ⇒ false，不抛", () => {
    expect(inEndWindow(Number.NaN, 100)).toBe(false);
    expect(inEndWindow(99, Number.NaN)).toBe(false);
    expect(inEndWindow(Number.POSITIVE_INFINITY, 100)).toBe(false);
  });

  it("自定义 ms 生效", () => {
    expect(inEndWindow(98, 100, 1500)).toBe(false); // 剩 2s > 1.5s
    expect(inEndWindow(99, 100, 1500)).toBe(true); // 剩 1s
  });
});

describe("shouldAutoShow（总判：窗口 + 暂停 + ended）", () => {
  const T = 1_700_000_000_000;

  it("初始态（未播、未暂停、未 ended）⇒ 默认隐藏", () => {
    expect(shouldAutoShow(state({ now: T }))).toBe(false);
    // 时长未知 + current 0：即便「看起来像收尾」也不显示（duration 0 不算窗口）
    expect(shouldAutoShow(state({ playing: true, playStartedAt: T - 10_000, now: T }))).toBe(
      false,
    );
  });

  it("暂停即显示（起播过、当前 pause）", () => {
    expect(
      shouldAutoShow(
        state({ playing: false, paused: true, playStartedAt: T - 60_000, now: T }),
      ),
    ).toBe(true);
  });

  it("ended 后保持显示，直到下一次播放（playing=false 也显示）", () => {
    expect(
      shouldAutoShow(state({ playing: false, ended: true, current: 100, duration: 100, now: T })),
    ).toBe(true);
    // 下一次播放：ended 清零 + 起播窗口接管（由调用方在 play 时清 ended）
    expect(
      shouldAutoShow(
        state({ playing: true, ended: false, playStartedAt: T, current: 0, duration: 100, now: T }),
      ),
    ).toBe(true);
  });

  it("起播窗口：playing + 0–3s ⇒ 显示；出窗且不在收尾窗口 ⇒ 隐藏", () => {
    const base = { playing: true, duration: 600, current: 100 } as const;
    expect(shouldAutoShow(state({ ...base, playStartedAt: T, now: T + 2999 }))).toBe(true);
    expect(shouldAutoShow(state({ ...base, playStartedAt: T, now: T + 3000 }))).toBe(true);
    expect(shouldAutoShow(state({ ...base, playStartedAt: T, now: T + 3001 }))).toBe(false);
  });

  it("收尾窗口：playing + 剩余 ≤3s ⇒ 显示；duration 未知 0 ⇒ 不靠它显示", () => {
    expect(
      shouldAutoShow(
        state({ playing: true, playStartedAt: T - 60_000, current: 598, duration: 600, now: T }),
      ),
    ).toBe(true);
    expect(
      shouldAutoShow(
        state({ playing: true, playStartedAt: T - 60_000, current: 500, duration: 600, now: T }),
      ),
    ).toBe(false);
    // duration 未知：起播窗口也过了 ⇒ 隐藏（duration 0 不构成收尾窗口）
    expect(
      shouldAutoShow(state({ playing: true, playStartedAt: T - 60_000, current: 0, duration: 0, now: T })),
    ).toBe(false);
  });

  it("优先级：ended > paused > 播放窗口（ended/paused 无需 playing）", () => {
    expect(
      shouldAutoShow(state({ ended: true, paused: false, playing: false, duration: 0 })),
    ).toBe(true);
    expect(shouldAutoShow(state({ paused: true, playing: false, duration: 0 }))).toBe(true);
    expect(shouldAutoShow(state({ paused: true, ended: true }))).toBe(true);
  });

  it("起播窗口内 + 收尾窗口内（短片全片在窗）都显示；坏入参不抛", () => {
    expect(
      shouldAutoShow(
        state({ playing: true, playStartedAt: T, current: 2.5, duration: 3, now: T + 100 }),
      ),
    ).toBe(true);
    expect(() =>
      shouldAutoShow(
        state({
          playing: true,
          current: Number.NaN,
          duration: Number.NaN,
          playStartedAt: Number.NaN,
          now: T,
        }),
      ),
    ).not.toThrow();
    expect(
      shouldAutoShow(
        state({
          playing: true,
          current: Number.NaN,
          duration: Number.NaN,
          playStartedAt: Number.NaN,
          now: T,
        }),
      ),
    ).toBe(false);
  });
});
