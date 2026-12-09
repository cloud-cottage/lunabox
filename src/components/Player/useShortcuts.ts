// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useRef } from "react";
import { createArrowGesture } from "./arrowGesture";
import { actionFor, planKey } from "./keymap";

type ShortcutHandlers = {
  /**
   * 整表挂起（Kevin 2026-12-09）：分类覆层打开时播放器缩成 PiP，方向键 / Space / F
   * 全部归分类页使用。**这里连 preventDefault 都不做**，键位原样交给上层的分类页。
   */
  suspended?: boolean;
  /** 锁定时为 false：播放类快捷键失效（仍会唤醒控制栏）；**全屏进出照旧放行**（`dispatchAllowed`） */
  enabled: boolean;
  onTogglePlay: () => void;
  /** ±秒数（←/→ = ±5、Ctrl+←/→ = ±30，口径在 `keymap.ts`） */
  onSeekBy: (delta: number) => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  /** Esc：只退出全屏，不在窗口态下做任何事 */
  onExitFullscreen: () => void;
  /** C / X / Z：+1 加速、0 复位、-1 减速（档位与倍数由调用方落地） */
  onRateStep: (step: -1 | 0 | 1) => void;
  /**
   * 画面亮度 ±1 档（裸 ↑ = +1、裸 ↓ = -1；0.3–2.0 夹取由 Player 负责）。
   * **只收裸方向键**：meta/ctrl/alt 一律在下方早退，故 Ctrl+↑/↓ 不会顺带调亮度。
   *
   * 注意：单按**延迟 350ms**（`ARROW_DOUBLE_MS`）才生效 —— 第一下要先挂待定，
   * 等窗口过去没有第二下才转亮度（双击则从不产生亮度）。
   */
  onBrightnessBy: (delta: number) => void;
  /**
   * 连续双击 ↑/↓（350ms 窗口内同方向两下）⇒ 换片。**双击判定只在这一处**。
   * 不传 ⇒ 双击退化为两次单按亮度（Search/Library 等不接换片的播放器）。
   */
  onSwitchBy?: (delta: number) => void;
  /**
   * 手上是否有 **>1 集**可切（UI 单 B）：false 时 E / PageUp / PageDown 在 `keymap`
   * 就返回 null —— 无分集的实例不接管、不 preventDefault（不吞键）。
   */
  hasEpisodes?: boolean;
  /** E：开关分集面板（`hasEpisodes` 为 true 才会派发到这里） */
  onToggleEpisodes?: () => void;
  /** PageUp / PageDown：-1 上一集、+1 下一集（同样只在有多集时派发） */
  onEpisodeStep?: (delta: -1 | 1) => void;
  /**
   * Alt+← / Backspace：返回上一个播放（宿主的返回栈）。
   * 不传 ⇒ 这两键返回 null 动作、不接管（与其它可选动作同口径）。
   */
  onPrevPlay?: () => void;
};

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (el as HTMLElement).isContentEditable === true
  );
}

/**
 * 桌面快捷键（键位表的唯一入口，纯映射在 `keymap.ts`）：
 * Space 播放暂停 · ←/→ ±5s · Ctrl+←/→ ±30s · M 静音 · F 全屏 · Esc 退全屏 ·
 * C/X/Z 倍速 · **裸 ↑/↓ = 单按调亮度、双击换片**（判定与计时器都收在 `arrowGesture`）·
 * **E = 分集面板、PageUp/PageDown = 上/下一集**（只在 `hasEpisodes` 为 true 时接管，分发见下）·
 * **Alt+← / Backspace = 返回上一个播放**（派发到 `onPrevPlay`）。
 * 两条硬规则：输入框/文本域聚焦时全部禁用；锁定（enabled=false）时播放类禁用、
 * **唯独全屏进出（Esc / F）放行**（口径 `keymap.dispatchAllowed`，Kevin ④a）。
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    // 双击判定 + 待定计时器的唯一持有者；卸载时 dispose 清光（不发幽灵亮度）
    const gesture = createArrowGesture({
      onBrightness: (delta) => ref.current.onBrightnessBy(delta),
      onSwitch: (delta) => {
        const h = ref.current.onSwitchBy;
        if (!h) return false;
        // 方向语义相反：亮度 ↑=调亮(+1)、↓=调暗(-1)；换片 ↓=下一条(+1)、↑=上一条(-1)。
        // 这里必须取反，否则「双击 ↓」会切到上一条（实测 1/3 → 3/3 而不是 2/3）。
        h(-delta);
        return true;
      },
      isEnabled: () => ref.current.enabled,
    });

    const onKey = (e: KeyboardEvent) => {
      if (ref.current.suspended === true) return;
      if (isEditable(document.activeElement)) return;
      const hasEpisodes = ref.current.hasEpisodes === true;
      // 判定口收在 `planKey`（纯函数）：先认领（prevent）→ 再决定动不动手。
      // 锁定态「Space 绕过」的根因就是早前先 return、后 preventDefault。
      const plan = planKey(e, { hasEpisodes }, ref.current.enabled);
      if (plan === "ignore") return;
      e.preventDefault();
      if (plan === "prevent-only") return;
      if (plan === "brightness") {
        // 亮度键先过 gesture（要拿裸键、要自己判双击窗口）
        gesture.press(e.key);
        return;
      }
      const action = actionFor(e, { hasEpisodes });
      if (!action) return;
      switch (action.kind) {
        case "togglePlay":
          ref.current.onTogglePlay();
          break;
        case "seek":
          ref.current.onSeekBy(action.delta);
          break;
        case "toggleMute":
          ref.current.onToggleMute();
          break;
        case "toggleFullscreen":
          ref.current.onToggleFullscreen();
          break;
        case "exitFullscreen":
          ref.current.onExitFullscreen();
          break;
        case "rate":
          ref.current.onRateStep(action.step);
          break;
        case "toggleEpisodes":
          ref.current.onToggleEpisodes?.();
          break;
        case "episodeStep":
          ref.current.onEpisodeStep?.(action.delta);
          break;
        case "prevPlay":
          ref.current.onPrevPlay?.();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      gesture.dispose();
    };
  }, []);
}
