// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 全屏态的**单一真相**（UI 单 A：两种全屏都要能藏掉首页底部功能条）。
 *
 * 两路来源，OR 起来才是「当前全屏」：
 *   ① 浏览器元素全屏 —— `document.fullscreenElement` + `fullscreenchange`；
 *   ② Tauri 窗口全屏（macOS 绿灯）—— `getCurrentWindow().isFullscreen()`，
 *      并在 `onResized` 里重读（窗口尺寸一变就可能是进出全屏）。
 *
 * 落地**只有一条通道**：`document.documentElement.dataset.fullscreen = "1" | "0"`。
 * CSS 据此 `html[data-fullscreen="1"] .stage-bottom { display:none }` —— 组件不直接读
 * `document.fullscreenElement`，避免 headless 下该属性不可靠（见 Player.tsx 的注释）。
 *
 * 浏览器预览下 Tauri 必然不可用：动态 import / `getCurrentWindow()` / `isFullscreen()`
 * 全程 try/catch + promise `.catch` 静默降级，**绝不抛、不打断渲染**
 * （与 Shell.tsx 里 `listen("mode-action")` 的写法同一口径）。
 */
import { useEffect } from "react";

/** 当前是否全屏（订阅用的快照；写入一律走 `setFullscreenFlag`） */
let current = false;
/** 浏览器元素全屏这一路的读数 */
let elementSource = false;
/** Tauri 窗口全屏这一路的读数（浏览器预览恒 false） */
let windowSource = false;

const listeners = new Set<(on: boolean) => void>();

/**
 * 纯函数：由「全屏元素」得到 flag（`el | null` → boolean）。
 * 传 null / undefined ⇒ false；任何对象 ⇒ true。
 */
export function fullscreenFlagFrom(el: Element | null | undefined): boolean {
  return !!el;
}

/** 纯函数：两路来源合成最终 flag（任一为真即全屏） */
export function combineFullscreen(elementFs: boolean, windowFs: boolean): boolean {
  return elementFs === true || windowFs === true;
}

/**
 * 退出全屏的**通道计划**（纯函数，Kevin ④b 的双路口径）：
 * 两路来源对应两条互不依赖的退出通道 ——
 *   ① 存在 `document.fullscreenElement` ⇒ `document.exitFullscreen()`；
 *   ② Tauri 宿主可用 ⇒ `getCurrentWindow().setFullscreen(false)`（浏览器预览 false，不走）。
 * 任一通道成功即算退出（调用方用 `combineFullscreen` 合成结果）。
 *
 * 过去只调 `document.exitFullscreen()`：从**窗口全屏**进入时元素那一路根本不存在，
 * 退出完全无反应（ESC 变哑键）—— 这条计划就是为那个真因立的口径。
 */
export function exitFullscreenPlan(
  hasElementFs: boolean,
  tauriAvailable: boolean,
): { element: boolean; window: boolean } {
  return { element: hasElementFs === true, window: tauriAvailable === true };
}

/**
 * **唯一写入口**：更新快照 + 写 dataset + 通知订阅者。
 * dataset 幂等写（即使值没变也写一次，保证首帧 dataset 一定存在）；通知只在值变化时发。
 */
export function setFullscreenFlag(on: boolean, root?: HTMLElement | null): void {
  const next = on === true;
  const el =
    root ?? (typeof document !== "undefined" ? document.documentElement : null);
  try {
    if (el) el.dataset.fullscreen = next ? "1" : "0";
  } catch {
    /* 只读文档 / 节点已脱离：静默降级（绝不抛） */
  }
  if (current === next) return;
  current = next;
  for (const fn of listeners) {
    try {
      fn(current);
    } catch {
      /* 单个订阅者出错不影响其余订阅者 */
    }
  }
}

/** 当前 flag 快照 */
export function getFullscreen(): boolean {
  return current;
}

/** 订阅 flag 变化；返回退订函数（同值不重复回调） */
export function subscribeFullscreen(fn: (on: boolean) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * 来源 ①：按浏览器 DOM 同步一次元素全屏（`fullscreenchange` 事件的落地口）。
 * `document` 不存在（node 单测）时按「无全屏元素」处理，不抛。
 */
export function syncFullscreenFromDom(root?: HTMLElement | null): void {
  const el =
    typeof document !== "undefined" ? document.fullscreenElement : null;
  elementSource = fullscreenFlagFrom(el);
  setFullscreenFlag(combineFullscreen(elementSource, windowSource), root);
}

/**
 * 来源 ②：Tauri 窗口全屏（macOS 绿灯）。
 * 读一次当前值 + 挂 `onResized` 重读。**永不 reject**：任何一步失败都静默返回退订函数。
 */
export async function attachTauriFullscreen(): Promise<() => void> {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    if (disposed) return () => undefined;
    const win = getCurrentWindow();
    const read = (): void => {
      try {
        win
          .isFullscreen()
          .then((v) => {
            if (disposed) return;
            windowSource = v === true;
            setFullscreenFlag(combineFullscreen(elementSource, windowSource));
          })
          .catch(() => undefined);
      } catch {
        /* 同步异常（浏览器预览无 __TAURI_INTERNALS__）：忽略 */
      }
    };
    read();
    const off = await win.onResized(() => read());
    if (disposed) {
      try {
        off();
      } catch {
        /* 已经退订：忽略 */
      }
    } else {
      unlisten = off;
    }
  } catch {
    /* 浏览器预览无 Tauri 宿主：静默降级（元素全屏那一路照常工作） */
  }
  return () => {
    disposed = true;
    try {
      unlisten?.();
    } catch {
      /* 忽略 */
    }
  };
}

/**
 * 挂在 `Shell.tsx` 一次性调用：两路来源接线 + 卸载清理。
 * 任何一路失败都不抛、不打断渲染。
 */
export function useFullscreenChrome(): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    let disposed = false;
    let detachTauri: (() => void) | undefined;

    const onFsChange = () => syncFullscreenFromDom();
    document.addEventListener("fullscreenchange", onFsChange);
    onFsChange();

    void attachTauriFullscreen().then((off) => {
      if (disposed) {
        off();
        return;
      }
      detachTauri = off;
    });

    return () => {
      disposed = true;
      document.removeEventListener("fullscreenchange", onFsChange);
      detachTauri?.();
      elementSource = false;
      windowSource = false;
      setFullscreenFlag(false);
    };
  }, []);
}

/**
 * **任意页面**切全屏（Kevin 2026-12-09：home 页按 `F` 也要能全屏）。
 *
 * 两路通道与播放器同口径：元素全屏（`documentElement.requestFullscreen`）+ Tauri 窗口全屏；
 * 退出时两路都试一遍。返回「操作后是否处于全屏」，落地仍只走 `setFullscreenFlag`。
 * 浏览器预览 / 无宿主时元素全屏照常可用，窗口那一路静默跳过。
 */
export async function toggleAppFullscreen(root?: HTMLElement | null): Promise<boolean> {
  const doc = typeof document !== "undefined" ? document : null;
  if (!doc) return false;

  // 退出：先元素全屏，再窗口全屏
  if (current) {
    if (doc.fullscreenElement) {
      await doc.exitFullscreen().then(() => true).catch(() => false);
    }
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setFullscreen(false);
    } catch {
      /* 无宿主：忽略 */
    }
    setFullscreenFlag(false, root);
    return false;
  }

  let ok = false;
  const host = doc.documentElement;
  if (host && typeof host.requestFullscreen === "function") {
    ok = await host.requestFullscreen().then(() => true).catch(() => false);
  }
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const winOk = await win.setFullscreen(true).then(() => true).catch(() => false);
    ok = ok || winOk;
  } catch {
    /* 无宿主：忽略 */
  }
  if (!ok) return false;
  setFullscreenFlag(true, root);
  return true;
}
