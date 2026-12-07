// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 分区切换面板的外部 store（纯内存，零持久化 —— 与 mode.ts 同一套路）：
 *  - `open`：左下角分类钮展开的分区面板开合；
 *  - `filter`：当前分区筛选（null = 全部 / 未筛选）。
 *
 * 用法（useSyncExternalStore 直接吃这两个函数）：
 *   const state = useSyncExternalStore(subscribeCategoryPanel, getCategoryPanel, getCategoryPanel);
 *
 * 快照必须引用稳定：`getCategoryPanel()` 返回的就是模块内当前那份对象，
 * 只有状态真的变了才换新对象 —— 否则 useSyncExternalStore 会无限重渲染。
 */

export type CategoryPanelState = {
  /** 分区面板开合 */
  open: boolean;
  /** 当前分区筛选；null = 全部 */
  filter: string | null;
};

let state: CategoryPanelState = { open: false, filter: null };

const listeners = new Set<() => void>();

function emit(next: CategoryPanelState): void {
  if (next.open === state.open && next.filter === state.filter) return;
  state = next;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* 单个订阅者抛错不影响其余订阅者 */
    }
  }
}

/** 当前快照（引用稳定，可直接当 getSnapshot 用） */
export function getCategoryPanel(): CategoryPanelState {
  return state;
}

/** 开合分区面板 */
export function toggleCategoryPanel(): void {
  emit({ ...state, open: !state.open });
}

/** 直接设定面板开合（关面板 / 单测用） */
export function setCategoryPanel(open: boolean): void {
  emit({ ...state, open });
}

/** 设定分区筛选（null = 回到全部） */
export function setCategoryFilter(id: string | null): void {
  emit({ ...state, filter: id });
}

/** 订阅；返回退订函数（useSyncExternalStore 的 subscribe） */
export function subscribeCategoryPanel(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
