// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getMode, subscribeMode, type Mode } from "../state/mode";
import { IconEye, IconFootprint, IconLockOpen } from "../icons";

/**
 * 模式切换提示（Kevin 2026-12-09）：普通 ⇄ 无痕 ⇄ 隐身 切换时，在**画面中央**弹一枚图标，
 * 像网页 toast 那样停留一会儿自动隐去（不写盘、不参与模式转换本身）。
 *
 * 两个挂载点，各自负责自己那块的「中央」：
 *  - 播放器（`Player.tsx`）→ 播放窗口中央，元素全屏里也看得见（必须在 `.player` 子树内）；
 *  - 壳（`Shell.tsx`）→ 非播放页的整窗中央（播放页由播放器那条负责，避免同屏两条）。
 */

/** 停留时长（ms）：与 `styles.css` 的 `mode-toast-inout` 动画同长，动画尾部自带淡出 */
export const MODE_TOAST_MS = 1400;

/** 只提示「切到了哪个模式」，图标沿用各模式在四角钮上的同一族符号 */
const MODE_TOAST_META: Record<Mode, { label: string; icon: typeof IconFootprint }> = {
  normal: { label: "普通模式", icon: IconEye },
  // 无痕与导轨上的按钮同一枚脚印图标（Kevin 2026-12-09 统一）
  incognito: { label: "无痕模式", icon: IconFootprint },
  hidden: { label: "隐身模式", icon: IconLockOpen },
};

/**
 * 跟踪模式变化：返回「刚刚切到的模式」，`MODE_TOAST_MS` 后归 null。
 * 首挂载不弹（prev 初始化为当前模式）；连续切换只保留最新一条并重算计时。
 */
export function useModeToast(): Mode | null {
  const mode = useSyncExternalStore(subscribeMode, getMode, getMode);
  const [shown, setShown] = useState<Mode | null>(null);
  const timerRef = useRef(0);
  const prevRef = useRef<Mode>(mode);

  useEffect(() => {
    if (prevRef.current === mode) return; // 首挂载 / 纯重渲染不弹
    prevRef.current = mode;
    setShown(mode);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setShown(null), MODE_TOAST_MS);
  }, [mode]);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  return shown;
}

/** 图标 toast 本体：`className` 决定定位（播放器内 / 整窗） */
export function ModeToast({ mode, className }: { mode: Mode | null; className?: string }) {
  if (!mode) return null;
  const { label, icon: ModeIcon } = MODE_TOAST_META[mode];
  return (
    <div
      className={`mode-toast${className ? ` ${className}` : ""}`}
      data-testid="mode-toast"
      data-mode={mode}
      role="status"
      aria-live="polite"
      aria-label={label}
      title={label}
    >
      <ModeIcon />
    </div>
  );
}
