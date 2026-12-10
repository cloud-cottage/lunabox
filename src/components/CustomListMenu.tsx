// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 「加入 / 移出自选播放列表」上下文菜单（Kevin 2026-12-09）。
 *
 * 分类页有两处卡片（概览横滑 `cat-card-*` 与网格 `grid-card-*`），长按行为必须一致，
 * 所以菜单做成一个 hook：`const menu = useCustomListMenu();` 拿到 `menu.open(item, pos)` 与
 * `menu.node`（渲染在最外层即可）。urn 口径与 `useOpenItem` 完全一致：
 * runtime 档 `entryUri(peerId, id)`，fixture 档 `search:<peerId>/<id>#1-1`。
 */
import { useCallback, useState, type ReactNode } from "react";
import type { BrowseItem } from "../data";
import { isRuntimeData } from "../data";
import { entryUri } from "../ppp-addr";
import { addToCustomList, isInCustomList, removeFromCustomList } from "../state/lists";
import { appLog } from "../state/appLog";
import ContextMenu from "./Player/ContextMenu";

export function urnOfItem(item: BrowseItem): string {
  return isRuntimeData()
    ? entryUri(item.peerId, item.id)
    : `search:${item.peerId}/${item.id}#1-1`;
}

type MenuState = { item: BrowseItem; urn: string; x: number; y: number } | null;

export function useCustomListMenu(): {
  open: (item: BrowseItem, pos: { x: number; y: number }) => void;
  close: () => void;
  node: ReactNode;
} {
  const [state, setState] = useState<MenuState>(null);

  const open = useCallback((item: BrowseItem, pos: { x: number; y: number }) => {
    setState({ item, urn: urnOfItem(item), x: pos.x, y: pos.y });
  }, []);

  const close = useCallback(() => setState(null), []);

  const node = state ? (
    <ContextMenu
      x={state.x}
      y={state.y}
      onClose={close}
      items={(() => {
        const inList = isInCustomList(state.urn);
        return [
          {
            id: "custom-toggle",
            label: inList ? "移出自选播放列表" : "加入自选播放列表",
            onSelect: () => {
              if (isInCustomList(state.urn)) {
                removeFromCustomList(state.urn);
                appLog(`custom-list - ${state.urn}`);
              } else {
                addToCustomList(state.urn);
                appLog(`custom-list + ${state.urn}`);
              }
              close();
            },
          },
          { sep: true as const },
          {
            id: "custom-count",
            label: `自选列表：${readCount()} 条`,
            disabled: true,
            onSelect: () => undefined,
          },
        ];
      })()}
    />
  ) : null;

  return { open, close, node };
}

/** 只在菜单渲染时读一次（避免把整个列表塞进菜单状态） */
function readCount(): number {
  try {
    const raw = localStorage.getItem("flow.customList");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}
