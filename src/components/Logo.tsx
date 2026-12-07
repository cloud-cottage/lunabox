// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useCallback, useEffect, useRef } from "react";
import logoUrl from "../assets/logo.png";
import { applyModeAction, type Mode } from "../state/mode";

/**
 * 左上角 LunaBox logo 按钮（**品牌图** `src/assets/logo.png`，与 App 图标同源）。
 *  单击 = 立即开合二级菜单（`onActivate`，不做任何延迟等待）；
 *  800ms 内连点三次且当前是无痕态 → 切进隐藏态（模式在本组件内切），
 *  `onHidden` 只负责收尾（收起菜单）。
 * 点击走 CSS 回弹动画；动画 class 挂在 `.logo-frame`（React 渲染的 className 恒为常量
 * → 重渲染不会覆写它，挂在 button 上会被抹掉）。
 */

const CLICK_WINDOW_MS = 800;
const PRESS_MS = 140; // 动画 120ms + 余量
const PULSE_MS = 320; // 脉冲 300ms + 余量

type Props = {
  mode: Mode;
  /** 二级菜单是否展开（写进按钮的 aria-expanded） */
  expanded?: boolean;
  /** 单击：开合二级菜单 */
  onActivate?: () => void;
  /** 连点三次命中后的收尾：收起二级菜单（模式切换仍走 applyModeAction） */
  onHidden?: () => void;
};

export default function Logo({
  mode,
  expanded = false,
  onActivate,
  onHidden,
}: Props) {
  const timesRef = useRef<number[]>([]);
  const frameRef = useRef<HTMLSpanElement | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pulseTimer = useRef<number | null>(null);

  const restart = useCallback((cls: string, ms: number, which: "press" | "pulse") => {
    const el = frameRef.current;
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth; // 强制 reflow，保证同一 class 能连续重放
    el.classList.add(cls);
    const ref = which === "press" ? pressTimer : pulseTimer;
    if (ref.current !== null) window.clearTimeout(ref.current);
    ref.current = window.setTimeout(() => {
      el.classList.remove(cls);
      ref.current = null;
    }, ms);
  }, []);

  useEffect(
    () => () => {
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
      if (pulseTimer.current !== null) window.clearTimeout(pulseTimer.current);
    },
    [],
  );

  const onClick = () => {
    restart("logo-press", PRESS_MS, "press");

    const now = performance.now();
    const kept = timesRef.current.filter((t) => now - t <= CLICK_WINDOW_MS);
    kept.push(now);
    timesRef.current = kept;
    if (kept.length < 3) {
      onActivate?.(); // 单击（含第 1 / 第 2 下）：立即开合菜单
      return;
    }

    timesRef.current = [];
    restart("logo-pulse", PULSE_MS, "pulse");
    if (mode === "incognito") {
      applyModeAction("hidden");
      onHidden?.(); // 收起菜单：连点命中的这一下不再当普通单击用
      return;
    }
    onActivate?.();
  };

  return (
    <button
      type="button"
      className={`logo-btn${mode === "hidden" ? " is-hidden-mode" : ""}`}
      data-testid="logo-btn"
      aria-label="LunaBox"
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={onClick}
    >
      <span className="logo-frame" ref={frameRef}>
        <span className="logo-mark">
          {/*
            品牌图（与 App 图标同源：`src-tauri/icons/128x128@2x.png` → `src/assets/logo.png`）。
            之前这里是自绘的「电视 + 播放」SVG，属于占位，不是我们的标识。
            26px 盒子在 Retina 下实际 52 物理像素，用 256px 源图足够锐利。
          */}
          <img src={logoUrl} alt="" draggable={false} aria-hidden="true" />
        </span>
      </span>
    </button>
  );
}
