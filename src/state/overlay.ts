// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 分类覆层（Kevin 2026-12-09：主页面罩在播放画面上，画中画形态）。
 *
 * 形态定稿：播放窗口里点左下角**主图标** ⇒ 播放器缩成右下角 PiP 继续播，
 * 分类页铺满；点 PiP / Esc / 再点主图标 ⇒ 收回播放窗口（视频不重载、不断音）。
 *
 * 为什么不用路由：`/category` 与 `/` 是两个路由，切过去 `Home` 整棵子树会卸载，
 * `<video>` 被销毁 ⇒ 声音断、画面丢。所以覆层是**状态**，不是导航：
 * URL 仍是播放窗口那个 `/`（或 `/?urn=`），只是上面盖了一层。
 *
 * 纯模块状态 + `window` 事件广播，与 `state/sources.ts` 同口径（`state/` 保持纯 TS）。
 */
export const CATEGORY_OVERLAY_EVENT = "flow:category-overlay";

let open = false;

/** 当前是否开着分类覆层 */
export function isCategoryOverlayOpen(): boolean {
  return open;
}

/** 开/关覆层；同时把状态写到 `<html data-ovl>`，CSS 据此把 `.player` 变成 PiP */
export function setCategoryOverlay(next: boolean): void {
  if (open === next) return;
  open = next;
  try {
    if (typeof document !== "undefined") {
      if (next) document.documentElement.dataset.ovl = "1";
      else delete document.documentElement.dataset.ovl;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(CATEGORY_OVERLAY_EVENT));
    }
  } catch {
    /* 非浏览器环境（单测）：只更新模块状态 */
  }
}

/** 订阅覆层开关，返回退订函数（React `useSyncExternalStore` 直接用） */
export function subscribeCategoryOverlay(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener(CATEGORY_OVERLAY_EVENT, handler);
  return () => window.removeEventListener(CATEGORY_OVERLAY_EVENT, handler);
}
