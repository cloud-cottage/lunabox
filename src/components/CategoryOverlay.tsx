// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 分类覆层（Kevin 2026-12-09，D 版「画中画缩角」）。
 *
 * 播放窗口里点左下角主图标 ⇒ 本层盖住整页，`<Home embedded />` 铺满；
 * 播放器由 CSS 缩成右下角 PiP 继续播（音量降到设置里的 `bgVolume` 比例）。
 *
 * 三件事归这里管：
 *  1. 渲染分类页（`embedded` ⇒ 它的 Esc 变成「收回播放窗口」而不是导航）；
 *  2. 覆层自身的滚动容器（`.main` 被盖住了，滚动交给本层）；
 *  3. 点空白处**不关闭**（分类页要能点分栏/卡片），关闭只有三条路：
 *     Esc、点 PiP、调用方 `setCategoryOverlay(false)`（例如选片后自动让位）。
 */
import { useSyncExternalStore } from "react";
import { useRouter } from "../router";
import Home from "../pages/Home";
import {
  isCategoryOverlayOpen,
  subscribeCategoryOverlay,
} from "../state/overlay";

export default function CategoryOverlay() {
  const { path } = useRouter();
  const open = useSyncExternalStore(
    subscribeCategoryOverlay,
    isCategoryOverlayOpen,
    isCategoryOverlayOpen,
  );
  /**
   * **只在 play 页面渲染**（Kevin 2026-12-09 修）：覆层开关是纯内存状态，离开播放页后它
   * 仍然为 true，于是 `/sources` 等页面会被 z-index 70 的覆层压在下层（表现为「打开的页面被挡住」）。
   * 覆层属于播放窗口，路径一离开 play 就不该存在。
   */
  const onPlayPath =
    path === "/play" ||
    (path === "/" && new URLSearchParams(window.location.search).has("urn"));
  if (!open || !onPlayPath) return null;
  return (
    <div className="cat-overlay" data-testid="category-overlay">
      <Home embedded />
    </div>
  );
}
