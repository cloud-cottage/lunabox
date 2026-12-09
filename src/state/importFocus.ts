// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 导入落点高亮（Kevin 2026-12-09：网页一键导入后「app 没反应」）。
 *
 * 深链装源的真实结局常常是 **duplicate**（同一个源点第二次）：源列表里那条本来就在，
 * 计数不变、界面几乎没变化 ⇒ 用户以为没反应。所以装完把「该看哪一行」带过去：
 * 源管理页滚动到该行并高亮 2.6s。
 *
 * 两种抵达方式都要覆盖：
 *  1. **冷**：装完 `navigate("/sources")` 挂载 → `takeImportFocus()` 取走（读即清）；
 *  2. **热**：用户本来就停在源管理页 → `navigate` 是空操作、不重挂 ⇒ 靠
 *     `subscribeImportFocus()` 的推送（`setImportFocus` 里发事件）。
 * 只做 1 会漏掉「停在源管理页再点一键导入」，正是最初报障的场景。
 *
 * 一次性语义：`takeImportFocus()` 读即清，避免之后每次进源管理都莫名闪一下。
 */
export const IMPORT_FOCUS_EVENT = "flow:import-focus";

let pending: string | null = null;

/** 记下装完该高亮的源（null = 清空），并推送给已挂载的源管理页 */
export function setImportFocus(peerId: string | null): void {
  pending = peerId;
  if (!peerId) return;
  try {
    window.dispatchEvent(new CustomEvent(IMPORT_FOCUS_EVENT, { detail: peerId }));
  } catch {
    /* 非浏览器环境（单测）：只剩 take 通道 */
  }
}

/** 取走（读即清），没有则 null */
export function takeImportFocus(): string | null {
  const p = pending;
  pending = null;
  return p;
}

/** 订阅落点推送，返回退订函数（供 React `useEffect` 直接返回） */
export function subscribeImportFocus(cb: (peerId: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => {
    const id = (e as CustomEvent<string>).detail;
    if (typeof id === "string" && id) cb(id);
  };
  window.addEventListener(IMPORT_FOCUS_EVENT, handler);
  return () => window.removeEventListener(IMPORT_FOCUS_EVENT, handler);
}
