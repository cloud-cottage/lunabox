// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARROW_DOUBLE_MS,
  createArrowGesture,
  resolveArrowPress,
  type ArrowState,
} from "./arrowGesture";

/** 造一个带日志的手柄：默认「有换片回调」（Home 口径） */
function makeGesture(opts?: {
  /** false = 不传 onSwitchBy（Search/Library 口径：双击退化成两次亮度） */
  withSwitch?: boolean;
  /** 锁定闸（默认恒放行） */
  enabled?: () => boolean;
}) {
  const brightness: number[] = [];
  const switches: number[] = [];
  const withSwitch = opts?.withSwitch !== false;
  const gesture = createArrowGesture({
    onBrightness: (d) => {
      brightness.push(d);
    },
    onSwitch: withSwitch
      ? (d) => {
          switches.push(d);
          return true;
        }
      : undefined,
    isEnabled: opts?.enabled,
  });
  return { gesture, brightness, switches };
}

/** 断言用：当前未落定的待定方向序列（↑=1 / ↓=-1） */
const dirsOf = (s: ArrowState) => s.map((p) => p.dir);

beforeEach(() => {
  // 必须连 Date 一起 fake：`press()` 默认取 `Date.now()`，
  // 「超窗口」这类用例靠 advanceTimersByTime 推进的时钟判定窗口。
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("resolveArrowPress（纯判定，不碰计时器）", () => {
  it("第一下 = pending-brightness，state 挂一条待定", () => {
    const r = resolveArrowPress([], "ArrowDown", 0);
    expect(r.action).toBe("pending-brightness");
    expect(r.delta).toBe(-1);
    expect(dirsOf(r.state)).toEqual([-1]);
  });

  it("窗口内同方向第二下 = switch，state 清空（亮度不留痕）", () => {
    const first = resolveArrowPress([], "ArrowDown", 0);
    const second = resolveArrowPress(first.state, "ArrowDown", 200);
    expect(second.action).toBe("switch");
    expect(second.delta).toBe(-1);
    expect(second.state).toEqual([]);
    expect(second.entry).toBe(first.entry); // 同一条待定被消费（计时器按它撤单）
  });

  it("↑ 接 ↓ 不构成双击：两条待定各自计时", () => {
    const a = resolveArrowPress([], "ArrowUp", 0);
    const b = resolveArrowPress(a.state, "ArrowDown", 100);
    expect(b.action).toBe("pending-brightness");
    expect(dirsOf(b.state)).toEqual([1, -1]);
  });

  it("超窗口的旧待定被剪掉（永远不会再被匹配成双击）", () => {
    const a = resolveArrowPress([], "ArrowDown", 0);
    const b = resolveArrowPress(a.state, "ArrowDown", ARROW_DOUBLE_MS + 50);
    expect(b.action).toBe("pending-brightness");
    expect(dirsOf(b.state)).toEqual([-1]); // 只剩新那一条
  });

  it("非方向键 = ignore，state 原样", () => {
    const a = resolveArrowPress([], "ArrowDown", 0);
    const b = resolveArrowPress(a.state, "a", 10);
    expect(b.action).toBe("ignore");
    expect(b.delta).toBe(0);
    expect(b.state).toBe(a.state);
  });
});

describe("createArrowGesture（计时器契约）", () => {
  it("① 单按：窗口到期才转亮度，且不产生换片", () => {
    const { gesture, brightness, switches } = makeGesture();
    gesture.press("ArrowDown");
    expect(brightness).toEqual([]); // 第一下不立刻动亮度
    vi.advanceTimersByTime(ARROW_DOUBLE_MS - 1);
    expect(brightness).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(brightness).toEqual([-1]);
    expect(switches).toEqual([]);
    gesture.dispose();
  });

  it("② 双击（同向、<350ms）：换片，且全程不产生亮度", () => {
    const { gesture, brightness, switches } = makeGesture();
    gesture.press("ArrowDown");
    vi.advanceTimersByTime(200);
    gesture.press("ArrowDown");
    expect(switches).toEqual([-1]);
    vi.advanceTimersByTime(ARROW_DOUBLE_MS * 4);
    expect(brightness).toEqual([]); // 第一下的待定已撤单：不留亮度变化
    gesture.dispose();
  });

  it("③ ↑ 接 ↓：两次亮度、零换片", () => {
    const { gesture, brightness, switches } = makeGesture();
    gesture.press("ArrowUp");
    vi.advanceTimersByTime(100);
    gesture.press("ArrowDown");
    expect(switches).toEqual([]);
    vi.advanceTimersByTime(ARROW_DOUBLE_MS * 4);
    expect(brightness).toEqual([1, -1]);
    gesture.dispose();
  });

  it("④ 四连击 = 两次换片、零亮度", () => {
    const { gesture, brightness, switches } = makeGesture();
    for (let i = 0; i < 4; i += 1) {
      gesture.press("ArrowDown");
      if (i < 3) vi.advanceTimersByTime(100);
    }
    expect(switches).toEqual([-1, -1]);
    vi.advanceTimersByTime(ARROW_DOUBLE_MS * 4);
    expect(brightness).toEqual([]);
    gesture.dispose();
  });

  it("⑤ 超窗口的两下 = 两次亮度、零换片", () => {
    const { gesture, brightness, switches } = makeGesture();
    gesture.press("ArrowDown");
    vi.advanceTimersByTime(ARROW_DOUBLE_MS + 50); // 第一下已到期转亮度
    gesture.press("ArrowDown");
    vi.advanceTimersByTime(ARROW_DOUBLE_MS + 50);
    expect(brightness).toEqual([-1, -1]);
    expect(switches).toEqual([]);
    gesture.dispose();
  });

  it("⑥ dispose 清掉待定计时器：卸载后不发幽灵亮度", () => {
    const { gesture, brightness, switches } = makeGesture();
    gesture.press("ArrowDown");
    gesture.dispose();
    vi.advanceTimersByTime(ARROW_DOUBLE_MS * 4);
    expect(brightness).toEqual([]);
    expect(switches).toEqual([]);
    expect(gesture.pending).toEqual([]); // state 一并复位
  });

  it("⑦ 不传 onSwitchBy：双击退化为两档亮度（不吞键、不报错）", () => {
    const { gesture, brightness, switches } = makeGesture({ withSwitch: false });
    gesture.press("ArrowDown");
    vi.advanceTimersByTime(200);
    gesture.press("ArrowDown");
    vi.advanceTimersByTime(ARROW_DOUBLE_MS * 4);
    expect(brightness).toEqual([-1, -1]);
    expect(switches).toEqual([]);
    gesture.dispose();
  });

  it("⑧ 锁定期间到点的亮度不发（enabled=false 全部失效）", () => {
    let enabled = true;
    const { gesture, brightness, switches } = makeGesture({
      enabled: () => enabled,
    });
    gesture.press("ArrowDown");
    enabled = false;
    vi.advanceTimersByTime(ARROW_DOUBLE_MS + 50);
    expect(brightness).toEqual([]);
    expect(switches).toEqual([]);
    gesture.dispose();
  });

  it("⑨ 不同方向的待定互不吞并：每条都按自己的窗口到期", () => {
    const { gesture, brightness, switches } = makeGesture();
    gesture.press("ArrowUp");
    vi.advanceTimersByTime(300); // ↑ 的窗口剩 50ms
    gesture.press("ArrowDown"); // ↓ 是新待定，不消费 ↑
    expect(gesture.pending).toHaveLength(2);
    vi.advanceTimersByTime(100); // ↑ 到期
    expect(brightness).toEqual([1]);
    vi.advanceTimersByTime(ARROW_DOUBLE_MS); // ↓ 到期
    expect(brightness).toEqual([1, -1]);
    expect(switches).toEqual([]);
    gesture.dispose();
  });
});
