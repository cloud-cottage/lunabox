// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 裸 ↑/↓ 的**双击判定**（纯函数 + 计时器持有者）：切作品与调亮度共用这一对方向键，
 * 所以「是不是双击」必须只在这一处判（useShortcuts 是唯一调用方）。
 *
 * 手势口径（Kevin 定）：
 *  - 第一下**不立刻**动亮度，挂一个 350ms 待定计时器（`ARROW_DOUBLE_MS`）；
 *  - 窗口内**同方向**第二下 ⇒ 取消待定、走换片（**绝不留下亮度变化**）；
 *  - 窗口内**不同方向**（↑ 接 ↓）不算双击：两下各自计时、各自到期各调一次亮度；
 *  - 窗口到期没有第二下 ⇒ 待定转亮度（单按亮度延迟 350ms 生效，有意取舍）。
 *
 * 计时器与状态都收在 `createArrowGesture` 里（`dispose()` 卸载时清光，不发幽灵亮度），
 * 于是「到期转亮度 / 双击不产生亮度 / 卸载不泄漏」三条都能用 fake timers 单测。
 */

/** 双击判定窗口（ms）：同方向两下间隔小于它才算双击 */
export const ARROW_DOUBLE_MS = 350;

/** 一次尚未落定的 ↑/↓ 按键（窗口内没有第二下就转亮度） */
export type ArrowPending = { dir: 1 | -1; at: number };

/** 所有尚未落定的按键；不同方向各自计时，互不吞并（↑ 接 ↓ = 两条待定） */
export type ArrowState = readonly ArrowPending[];

export type ArrowPressAction = "ignore" | "pending-brightness" | "switch";

export type ArrowPressResult = {
  action: ArrowPressAction;
  /** 判定后的新 state（过期项与被消费的那一下都已剔除） */
  state: ArrowState;
  /** 本次对应的那一下；`ignore` 时为 undefined */
  entry?: ArrowPending;
  /** 方向档数（↑=+1、↓=-1）；`ignore` 时为 0 */
  delta: number;
};

/** key → 方向；非方向键返回 0（调用方只喂 ArrowUp/ArrowDown，这里纯兜底） */
function dirOf(key: string): 1 | -1 | 0 {
  if (key === "ArrowUp") return 1;
  if (key === "ArrowDown") return -1;
  return 0;
}

/**
 * 纯判定：给上一轮 state + 这一下按键，返回动作与新 state（**不碰计时器**）。
 *
 * - 只有**最靠后**的待定与本下同方向才构成双击：↑ 接 ↓ 接 ↑ 里，
 *   中间隔了反向键 ⇒ 第三下只是新的待定（每下各调一次亮度），不吞键也不误判。
 * - 超窗口的旧待定直接从 state 剪掉（它永远不会再被匹配上）；
 *   它自己的计时器由持有者照常到期转亮度 —— 剪掉不影响「超窗口 ⇒ 两次亮度」。
 */
export function resolveArrowPress(
  prev: ArrowState,
  key: string,
  nowMs: number,
  windowMs: number = ARROW_DOUBLE_MS,
): ArrowPressResult {
  const dir = dirOf(key);
  if (dir === 0) return { action: "ignore", state: prev, delta: 0 };

  const fresh = prev.filter((p) => nowMs - p.at < windowMs);
  const last = fresh[fresh.length - 1];
  if (last && last.dir === dir) {
    return {
      action: "switch",
      state: fresh.filter((p) => p !== last),
      entry: last,
      delta: dir,
    };
  }
  const entry: ArrowPending = { dir, at: nowMs };
  return {
    action: "pending-brightness",
    state: [...fresh, entry],
    entry,
    delta: dir,
  };
}

export type ArrowGestureDeps = {
  /** 待定到期（或被判定为单按）⇒ 调一档亮度 */
  onBrightness: (delta: number) => void;
  /**
   * 判定为双击 ⇒ 换片。**返回是否真的处理了**：宿主没给 `onSwitchBy` 时
   * 返回 false，持有者据此把第二下退化成普通亮度（Search/Library 一类播放器
   * 不接换片 ⇒ 连按两下仍是两档亮度，不吞键也不报错）。
   */
  onSwitch?: (delta: number) => boolean;
  /** 待定到期时的可用性闸（锁定 = false 时不出亮度）；缺省恒放行 */
  isEnabled?: () => boolean;
  /** 判定窗口；缺省 `ARROW_DOUBLE_MS` */
  windowMs?: number;
};

/** 持有 state 与待定计时器的最小手柄：`press` 进键、`dispose` 卸载清光 */
export type ArrowGesture = {
  press: (key: string, nowMs?: number) => ArrowPressResult;
  dispose: () => void;
  /** 当前未落定的按键（诊断 / 断言用） */
  readonly pending: ArrowState;
};

export function createArrowGesture(deps: ArrowGestureDeps): ArrowGesture {
  const windowMs = deps.windowMs ?? ARROW_DOUBLE_MS;
  let state: ArrowState = [];
  /** 待定计时器按 entry 对象身份挂账：双击时按同一条 entry 精确撤单 */
  const timers = new Map<ArrowPending, ReturnType<typeof setTimeout>>();

  const schedule = (entry: ArrowPending): void => {
    const id = setTimeout(() => {
      timers.delete(entry);
      if (deps.isEnabled && !deps.isEnabled()) return; // 锁定期间到点的亮度一律不发
      deps.onBrightness(entry.dir);
    }, windowMs);
    timers.set(entry, id);
  };

  const press = (key: string, nowMs: number = Date.now()): ArrowPressResult => {
    const res = resolveArrowPress(state, key, nowMs, windowMs);
    state = res.state;
    if (res.action === "pending-brightness" && res.entry) {
      schedule(res.entry);
    } else if (res.action === "switch" && res.entry) {
      const handled = deps.onSwitch ? deps.onSwitch(res.entry.dir) : false;
      const id = timers.get(res.entry);
      if (handled) {
        // 换片：把第一下的待定计时器撤掉 —— 双击**不得留下亮度变化**
        if (id !== undefined) {
          clearTimeout(id);
          timers.delete(res.entry);
        }
      } else {
        // 没有换片回调：第一下照旧到期转亮度，第二下另起一个待定（= 两档亮度）
        schedule({ dir: res.entry.dir, at: res.entry.at });
      }
    }
    return res;
  };

  const dispose = (): void => {
    timers.forEach((id) => clearTimeout(id));
    timers.clear();
    state = [];
  };

  return {
    press,
    dispose,
    get pending() {
      return state;
    },
  };
}
