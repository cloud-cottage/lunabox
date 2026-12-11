// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 中央提示（toast）的唯一数据源（Kevin 2026-12-09）。
 *
 * 口径：**图标 + 4~5 个汉字的文案**，图标用该模式在按钮上的同一枚符号。
 * 覆盖八种切换：普通 / 无痕 / 隐藏 / 单视频循环 / 列表循环 / 分类列表（类视图）/
 * 剧集列表（集视图）/ 自选列表。
 *
 * 纯内存、1.4s 自动消失、连点只留最新一条（重算计时），不写任何存储。
 */

export type ToastKey =
  | "normal"
  | "incognito"
  | "hidden"
  | "single_loop"
  | "list_loop"
  | "genre_list"
  | "series_list"
  | "custom_list"
  | "nature_list";

/** 停留时长（ms）：与 `styles.css` 的 `mode-toast-inout` 动画同长 */
export const MODE_TOAST_MS = 1400;

/** 当前提示 + 序号：同一 key 连点也换 seq，组件据此重播动画（否则「第二次没反应」） */
export type ToastState = { key: ToastKey; seq: number } | null;

let current: ToastState = null;
let seq = 0;
let timer = 0;
const listeners = new Set<(s: ToastState) => void>();

function emit(): void {
  for (const fn of listeners) fn(current);
}

export function getModeToast(): ToastState {
  return current;
}

export function subscribeModeToast(fn: (s: ToastState) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 弹一条提示（同一 key 连点也重算计时，让动画重播一遍） */
export function showModeToast(key: ToastKey): void {
  seq += 1;
  current = { key, seq };
  emit();
  if (typeof window !== "undefined") {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      current = null;
      emit();
    }, MODE_TOAST_MS);
  }
}
