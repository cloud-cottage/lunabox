// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * home 页右上角的「媒体源管理」入口（Kevin 2026-12-09）。
 *
 * 以前它挂在左上角那簇圆钮里（logo 下面）；现在那簇只剩 logo，媒体源搬到 home 的右上角，
 * 视觉沿用页面关钮那一族（`page-close` 的圆形 / 常态弱化），只是语义是「进入」不是「关闭」。
 *
 * 搜索不在本文件做：home 直接把 `<SearchPage embedded />` 嵌在顶部
 * （自带搜索框 / 范围三档 / 历史 / 合并卡），「就地搜」因此不需要第二套实现。
 */
import { useRouter } from "../router";
import { IconSource } from "../icons";

export default function HomeBar() {
  const { navigate } = useRouter();
  return (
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
  );
}
