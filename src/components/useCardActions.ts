// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 卡片右上角两枚 hover 动作的状态与写入口（Kevin 2026-12-09）。
 *
 * 书签 = 收藏（`flow.favorites`）、加号 = 加入自选（`custom_list`）。
 * 两个 store 都是 localStorage + 事件广播，这里自带一个 tick 让卡片在点完立刻变亮/变暗。
 */
import { useCallback, useState } from "react";
import type { BrowseItem } from "../data";
import { hasFavorite, toggleFavorite } from "../state/library";
import { addToCustomList, isInCustomList, removeFromCustomList } from "../state/lists";
import { urnFor } from "../pages/useOpenItem";

export type CardActions = {
  favOn: boolean;
  listOn: boolean;
  onToggleFav: () => void;
  onToggleList: () => void;
};

export function useCardActions(): (item: BrowseItem) => CardActions {
  const [, setTick] = useState(0);
  return useCallback((item: BrowseItem) => {
    const urn = urnFor(item);
    return {
      favOn: hasFavorite(urn),
      listOn: isInCustomList(urn),
      onToggleFav: () => {
        toggleFavorite(urn);
        setTick((n) => n + 1);
      },
      onToggleList: () => {
        if (isInCustomList(urn)) removeFromCustomList(urn);
        else addToCustomList(urn);
        setTick((n) => n + 1);
      },
    };
  }, []);
}
