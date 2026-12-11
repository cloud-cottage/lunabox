// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useCallback } from "react";
import { isRuntimeData, type BrowseItem } from "../data";
import { setCategoryOverlay } from "../state/overlay";
import { appLog } from "../state/appLog";
import { entryUri } from "../ppp-addr";
import { useRouter } from "../router";

/**
 * 「点条目 → 进播放器」的唯一实现（分类页的横滑预览与网格共用）。
 *
 * 落点是首页播放器：`/?urn=<ppp 地址>`（Home 读 `urn` 参数去取详情 / 播放地址）。
 * - runtime 档：`entryUri(peerId, id)` —— ppp v1.0 的字母地址
 * - fixture 档：`search:<peerId>/<id>#1-1` 占位（与 Search 同口径）
 */
/** 条目的 urn（runtime 档 = ppp 字母地址；fixture 档 = `search:<peer>/<id>#1-1` 占位） */
export function urnFor(item: BrowseItem): string {
  return isRuntimeData()
    ? entryUri(item.peerId, item.id)
    : `search:${item.peerId}/${item.id}#1-1`;
}

export function useOpenItem(): (item: BrowseItem) => void {
  const { navigate } = useRouter();
  return useCallback(
    (item: BrowseItem) => {
      const urn = urnFor(item);
      appLog(`click ${urn}`);
      // 从分类覆层里选片 ⇒ 覆层让位，直接回到播放画面（Kevin 2026-12-09）
      setCategoryOverlay(false);
      navigate(`/?urn=${encodeURIComponent(urn)}`);
    },
    [navigate],
  );
}
