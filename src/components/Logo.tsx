// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useCallback, useEffect, useRef } from "react";
import logoUrl from "../assets/logo.png";
import { applyModeAction, type Mode } from "../state/mode";

/**
 * 侧栏顶部 Logo 按钮（**品牌图** `src/assets/logo.png`，与 App 图标同源）：
 *  - 每次点击：`scale(0.94)` 120ms 回弹（CSS animation，每次点击重新触发）；
 *  - **800ms 内连续三次**且当前为无痕 → 触发隐藏模式切换；普通态三击只有动画；
 *  - 第三次额外一次 `--accent` 边框脉冲 300ms（仅一次）；
 *  - 隐藏模式下 Logo 走描边态（`.logo-btn.is-hidden-mode`），无文字提示、无 toast。
 *
 * 三击判定：只保留距最后一次点击 ≤800ms 的时间戳，满 3 个即触发并清空（下次重新计数）。
 *
 * 动画 class 挂在 `.logo-frame`（React 渲染的 className 恒为常量 → 重渲染不会覆写它）：
 * 挂在 button 上会被 mode 变化触发的重渲染抹掉，脉冲会在切换当帧夭折。
 */

const CLICK_WINDOW_MS = 800;
const PRESS_MS = 140; // 动画 120ms + 余量
const PULSE_MS = 320; // 脉冲 300ms + 余量

export default function Logo({ mode }: { mode: Mode }) {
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
    if (kept.length < 3) return;

    timesRef.current = [];
    restart("logo-pulse", PULSE_MS, "pulse");
    // 只在无痕下切换隐藏模式；普通态三击只有动画
    if (mode === "incognito") applyModeAction("hidden");
  };

  return (
    <button
      type="button"
      className={`logo-btn${mode === "hidden" ? " is-hidden-mode" : ""}`}
      data-testid="logo-btn"
      data-mode-trigger="triple"
      aria-label="流播 Logo"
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
