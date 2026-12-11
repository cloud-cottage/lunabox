// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * **第三层页面**（源管理 / 设置）作为「层」而不是「路由」（Kevin 2026-12-09）。
 *
 * 为什么不是路由：home 覆层出现时，播放页是**常驻**的下层；若把 /sources /settings 做成路由，
 * 路由切换会把播放页整棵卸载重挂 —— 表现就是「点开设置的一瞬间画面卡一下、从头加载」。
 * 层做法下路径不动、播放实例不重挂，只是往栈顶再加一层。
 *
 * 只在「已经在 home 覆层里」时用它；冷启动 / 深链仍走真路由（那时身后没有正在播的画面）。
 * 纯内存、不持久化。
 */

export type PageLayer = "sources" | "settings";

let current: PageLayer | null = null;
const listeners = new Set<(l: PageLayer | null) => void>();

export function getPageLayer(): PageLayer | null {
  return current;
}

export function subscribePageLayer(fn: (l: PageLayer | null) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function openPageLayer(layer: PageLayer): void {
  if (current === layer) return;
  current = layer;
  for (const fn of listeners) fn(current);
}

export function closePageLayer(): void {
  if (current === null) return;
  current = null;
  for (const fn of listeners) fn(current);
}
