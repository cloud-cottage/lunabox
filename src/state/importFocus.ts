// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 导入落点高亮（Kevin 2026-12-09：网页一键导入后「app 没反应」）。
 *
 * 深链装源的真实结局常常是 **duplicate**（同一个源点第二次）：源列表里那条本来就在，
 * 计数不变、界面几乎没变化 ⇒ 用户以为没反应。所以装完把「该看哪一行」带过去：
 * 装/重复的 peerId 存进这个一次性信箱，`/sources` 取走后滚动到该行并高亮 2.6s。
 *
 * 一次性（take 即清）：避免之后每次进源管理都莫名闪一下。
 */
let pending: string | null = null;

/** 记下装完该高亮的源；传 null 清空 */
export function setImportFocus(peerId: string | null): void {
  pending = peerId;
}

/** 取走（读即清），没有则 null */
export function takeImportFocus(): string | null {
  const p = pending;
  pending = null;
  return p;
}
