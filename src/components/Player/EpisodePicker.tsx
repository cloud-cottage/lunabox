// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useRef } from "react";

/** 分集条目（与 `PppEpisode` 的 id / label 对齐；宿主只透传这两项） */
export type EpisodeOption = { id: string; label: string };

type Props = {
  episodes: EpisodeOption[];
  /** 面板是否打开（开合状态由 Player 持有；关闭时**不渲染**任何 DOM） */
  open: boolean;
  /** 当前集下标（`aria-current="true"` + `.is-current` 高亮） */
  episodeIndex: number;
  /** 选中某一集（换 urn 由宿主负责；面板自己只管关） */
  onSelect: (index: number) => void;
  /** 关闭面板 */
  onClose: () => void;
};

/**
 * 分集面板（照 HGhub 形态：控制栏「选集」按钮 + 播放中标题行链接都开它）。
 *
 * **必须渲染在 `.player` 子树内** —— 元素全屏时只有 `.player` 可见，portal 到 body 会看不见。
 * 定位在控制栏上方（`.episode-picker`：`bottom: calc(var(--player-h) + 8px)`、`z-index: 6`）。
 *
 * 关闭方式：点面板外（document `pointerdown` capture）、Esc、选中一集。
 */
export default function EpisodePicker({
  episodes,
  open,
  episodeIndex,
  onSelect,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);

  // 单集 / 无集不给面板（入口本来就只在 >1 集时渲染，这里再兜一道）；
  // 真正的开合由宿主 `open` 决定 —— 关闭时不渲染任何 DOM（否则面板会一直挂着）
  const visible = open && episodes.length > 1;

  // 点面板外关闭。**控制栏内的点击不算「外面」**：否则点 eps-btn 会变成
  // pointerdown 关 → click 又开（看起来关不掉），控制栏按钮的开合由它自己 toggle。
  useEffect(() => {
    if (!visible) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || typeof t.closest !== "function") return;
      if (panelRef.current?.contains(t)) return;
      if (t.closest(".player-controls")) return;
      onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, onClose]);

  // Esc 只关面板（Player 的 `exitFullscreen` 同样先判 episodesOpen，两处幂等：
  // 面板开着时 Esc 绝不退全屏）
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [visible, onClose]);

  if (!visible) return null;

  return (
    <div
      className="episode-picker"
      data-testid="episode-picker"
      role="dialog"
      aria-label="选集"
      ref={panelRef}
    >
      <div className="episode-grid">
        {episodes.map((ep, i) => {
          const current = i === episodeIndex;
          return (
            <button
              key={ep.id}
              type="button"
              className={`episode-chip${current ? " is-current" : ""}`}
              aria-current={current ? "true" : undefined}
              onClick={() => {
                onSelect(i);
                onClose();
              }}
            >
              {ep.label ?? `第 ${i + 1} 集`}
            </button>
          );
        })}
      </div>
    </div>
  );
}
