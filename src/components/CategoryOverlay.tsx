// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 分类覆层（Kevin 2026-12-09，D 版「画中画缩角」）。
 *
 * 播放窗口里点左下角主图标 ⇒ 本层盖住整页，`<Category embedded />` 铺满；
 * 播放器由 CSS 缩成右下角 PiP 继续播（音量降到设置里的 `bgVolume` 比例）。
 *
 * 三件事归这里管：
 *  1. 渲染分类页（`embedded` ⇒ 它的 Esc 变成「收回播放窗口」而不是导航）；
 *  2. 覆层自身的滚动容器（`.main` 被盖住了，滚动交给本层）；
 *  3. 点空白处**不关闭**（分类页要能点分栏/卡片），关闭只有三条路：
 *     Esc、点 PiP、调用方 `setCategoryOverlay(false)`（例如选片后自动让位）。
 */
import { useSyncExternalStore } from "react";
import Category from "../pages/Category";
import {
  isCategoryOverlayOpen,
  subscribeCategoryOverlay,
} from "../state/overlay";

export default function CategoryOverlay() {
  const open = useSyncExternalStore(
    subscribeCategoryOverlay,
    isCategoryOverlayOpen,
    isCategoryOverlayOpen,
  );
  if (!open) return null;
  return (
    <div className="cat-overlay" data-testid="category-overlay">
      <Category embedded />
    </div>
  );
}
