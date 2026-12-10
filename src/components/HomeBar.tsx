// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * home 页的角钮（Kevin 2026-12-09 二次调整）：
 *   · **左上**（避让 logo 之后 x=68 起）：媒体源 + 设置，两枚并排（媒体源在左）；
 *   · **右上**：关闭（回播放窗口那一条，`backToPlayerTarget`，恒带 `?urn=`）。
 * 全部与导轨按钮同一族（圆形 / 常态弱化 / 40px），位置由 `.home-tools-*` 常量控制。
 *
 * 搜索不在这里做：home 直接把 `<SearchPage embedded />` 嵌在页面顶部
 * （自带搜索框 / 范围三档 / 历史 / 合并卡），「就地搜」因此不需要第二套实现。
 */
import { useRouter } from "../router";
import { IconClose, IconGear, IconSource } from "../icons";
import { backToPlayerTarget, getLastPlay } from "../state/lastPlay";
import { isSourceVisible } from "../state/sources";
import { isCategoryOverlayOpen, setCategoryOverlay } from "../state/overlay";

export default function HomeBar() {
  const { navigate } = useRouter();

  const closeHome = () => {
    /**
     * select_mode（home 覆层浮在播放窗口上）时「关闭」= 收回覆层：
     * 此时 URL 本来就是 `?urn=…`，再 navigate 同一个地址是**空操作**（Kevin 报的「点了没反应」）。
     */
    if (isCategoryOverlayOpen()) {
      setCategoryOverlay(false);
      return;
    }
    // 独立 home 页：回播放窗口那一条；裸 `/` 会被路由当 home，所以必须带 `?urn=`
    navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
  };

  return (
    <>
      {/* 左上：媒体源 + 设置（避开左上角 logo：簇右缘 56px，这里从 68px 起） */}
      <div className="home-tools home-tools-left" data-testid="home-tools-left">
        <button
          type="button"
          className="page-close home-sources"
          data-testid="home-sources"
          aria-label="媒体源管理"
          title="媒体源管理"
          onClick={() => navigate("/sources")}
        >
          <IconSource />
        </button>
        <button
          type="button"
          className="page-close"
          data-testid="home-settings"
          aria-label="设置"
          title="设置"
          onClick={() => navigate("/settings")}
        >
          <IconGear />
        </button>
      </div>

      {/* 右上：关闭（回播放窗口那一条） */}
      <div className="home-tools" data-testid="home-tools">
        <button
        type="button"
        className="page-close"
        data-testid="home-close"
        aria-label="关闭 home"
        title="关闭 home（回播放窗口）"
        onClick={closeHome}
      >
          <IconClose />
        </button>
      </div>
    </>
  );
}
