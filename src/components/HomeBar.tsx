// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * home 页的固定角钮（Kevin 2026-12-09 定稿）：
 *   · **左上**（`x = 52 + 16 = 68`，避开 logo 簇右缘 56）：媒体源 → 设置 → **检查更新**
 *   · **右上**：关闭（覆层态 = 收回覆层；独立页 = 回播放窗口那一条）
 *
 * `btn_update`：拿本地 `__APP_VERSION__` 跟更新源比一次。
 * 更新源留成常量 `UPDATE_FEED`（默认空）—— 本仓是私有库，没有公开的版本清单，
 * 没配置时只回一句「当前版本 vX」，不做任何假的「已是最新」判断。
 */
import { useState } from "react";
import { useRouter } from "../router";
import { IconClose, IconGear, IconRefresh, IconSource } from "../icons";
import { backToPlayerTarget, getLastPlay } from "../state/lastPlay";
import { isSourceVisible } from "../state/sources";
import { isCategoryOverlayOpen, setCategoryOverlay } from "../state/overlay";
import { useToast } from "./Toast";

declare const __APP_VERSION__: string;

/** 版本清单地址（JSON：`{ "latest": "1.0.37" }`）；留空 = 未配置更新源 */
const UPDATE_FEED = "";

function cmpVersion(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export default function HomeBar() {
  const { navigate } = useRouter();
  const { notify, node } = useToast();
  const [checking, setChecking] = useState(false);

  const closeHome = () => {
    /**
     * select_mode（home 覆层浮在播放窗口上）时「关闭」= 收回覆层：
     * 此时 URL 本来就是 `?urn=…`，再 navigate 同一个地址是**空操作**。
     */
    if (isCategoryOverlayOpen()) {
      setCategoryOverlay(false);
      return;
    }
    // 独立 home 页：回播放窗口那一条；裸 `/` 会被路由当 home，所以必须带 `?urn=`
    navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
  };

  const checkUpdate = async () => {
    if (checking) return;
    const local = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
    if (!UPDATE_FEED) {
      notify(`当前版本 v${local}（尚未配置更新源）`);
      return;
    }
    setChecking(true);
    try {
      const res = await fetch(UPDATE_FEED, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: unknown = await res.json();
      const latest =
        body && typeof body === "object" && "latest" in body
          ? String((body as { latest: unknown }).latest)
          : "";
      if (!latest) throw new Error("清单里没有 latest 字段");
      notify(
        cmpVersion(latest, local) > 0
          ? `发现新版本 v${latest}（当前 v${local}）`
          : `已是最新：v${local}`,
      );
    } catch (err) {
      notify(`检查更新失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      {/* 左上：媒体源 → 设置 → 检查更新 */}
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
        <button
          type="button"
          className="page-close"
          data-testid="home-update"
          aria-label="检查更新"
          title="检查更新"
          aria-busy={checking}
          disabled={checking}
          onClick={checkUpdate}
        >
          <IconRefresh />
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
      {node}
    </>
  );
}
