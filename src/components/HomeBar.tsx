// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * home 页右上角的两枚圆钮（Kevin 2026-12-09）：**媒体源（左） + 关闭（右）**。
 *
 * 版式口径：home 也是「可以进出的页面」，所以右上角保留关闭钮 ——
 * 关闭 = 回播放窗口那一条（`backToPlayerTarget`，恒带 `?urn=`）；
 * 媒体源入口放在关闭钮**左侧**。两枚与导轨按钮同一族（圆形 / 常态弱化），比页面关钮大一档。
 *
 * 搜索不在这里做：home 直接把 `<SearchPage embedded />` 嵌在页面顶部
 * （自带搜索框 / 范围三档 / 历史 / 合并卡），「就地搜」因此不需要第二套实现。
 */
import { useRouter } from "../router";
import { IconClose, IconSource } from "../icons";
import { backToPlayerTarget, getLastPlay } from "../state/lastPlay";
import { isSourceVisible } from "../state/sources";

export default function HomeBar() {
  const { navigate } = useRouter();

  const closeHome = () => {
    // 关闭 home = 回播放窗口那一条；裸 `/` 会被路由当 home，所以必须带 `?urn=`
    navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
  };

  return (
    <div className="home-tools" data-testid="home-tools">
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
        data-testid="home-close"
        aria-label="关闭 home"
        title="关闭 home（回播放窗口）"
        onClick={closeHome}
      >
        <IconClose />
      </button>
    </div>
  );
}
