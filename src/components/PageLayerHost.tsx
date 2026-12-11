// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 第三层宿主（Kevin 2026-12-09）：挂在**播放页之上的层**，不是路由。
 *
 * 层次（自下而上）：`.player`（正在播，不重挂）→ `.cat-overlay`（home，z 70）→ 本层（z 90）。
 * 几何沿用 `.page-stack`：面板 left 104（= 再让一条 `--left-gutter`），
 * 背景 92% + 毛玻璃，页面内容左缘 120。
 *
 * 好处：打开/关闭本层时播放实例完全不动 —— 不再有「从头加载」的卡顿。
 */
import { useSyncExternalStore } from "react";
import { getPageLayer, subscribePageLayer } from "../state/pageLayer";
import SourcesPage from "../pages/Sources";
import SettingsPage from "../pages/Settings";

export default function PageLayerHost() {
  const layer = useSyncExternalStore(subscribePageLayer, getPageLayer, getPageLayer);
  if (!layer) return null;
  return (
    <div className="page-stack page-layer" data-testid="page-layer" data-layer={layer}>
      {layer === "sources" ? <SourcesPage /> : <SettingsPage />}
    </div>
  );
}
