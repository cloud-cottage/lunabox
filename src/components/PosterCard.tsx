// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { BrowseItem } from "../data";
import type { PppImage } from "../fixtures/ppp-view";
import { useCoverUrl } from "./useCoverUrl";
import { IconBookmark, IconPlus } from "../icons";

/**
 * 海报卡片（分类网格 / 横滑预览 / 搜索结果共用）：
 * 封面 · 更新标记（有则显）· 标题 · 作者或片源名 · 播放数/点赞数（fixture 有则显）·
 * 合并徽标（综合模式「N 个来源」）。
 * 无 onClick 时渲染为非交互 div（分类页卡片本单不做跳转，「查看更多」才是入口）。
 * M2d：带 `coverImage` 的卡片（runtime 档）先经 `resolveCover` 解密再渲染 `<img>`；
 * 解密 / 下载失败一律退回原占位块。
 */
export type PosterData = {
  id: string;
  title: string;
  /** 封面样式键；undefined = 无封面（显示占位底） */
  cover?: string;
  /** M2d：真实封面（runtime 档；带 AES-CBC transform 的在这里解密） */
  coverImage?: PppImage | string;
  updated?: boolean;
  /** 作者或片源名 */
  sub?: string;
  playCount?: number;
  likeCount?: number;
  /** 综合合并徽标文案，如「2 个来源」 */
  badge?: string;
};

type Props = {
  data: PosterData;
  /** 来源 peer（切源残留断言靠它识别） */
  peerId?: string;
  testId?: string;
  onClick?: () => void;
  /**
   * **长按**（Kevin 2026-12-09：分类页长按卡片 → 弹「加入自选」菜单）。
   * 550ms 内不动、不抬起即触发，回调带**按下点的视口坐标**（菜单据此定位）；
   * 触发后这一次的 click 会被吞掉（避免同时进入播放）。
   */
  onLongPress?: (pos: { x: number; y: number }) => void;
  /**
   * **hover 动作**（Kevin 2026-12-09）：卡片右上角两枚小圆钮 —— 书签 = 收藏、加号 = 加入自选。
   * 只在 home 的 tab_main 里传；点它们不会触发卡片本身（`stopPropagation` + 不长按）。
   */
  actions?: {
    favOn: boolean;
    listOn: boolean;
    onToggleFav: () => void;
    onToggleList: () => void;
  };
};

/** 长按判定：按下 550ms 内移动 < 10px 才算长按 */
const LONG_PRESS_MS = 550;
const LONG_PRESS_SLOP = 10;

export function posterData(
  item: BrowseItem,
  override?: { sub?: string; badge?: string },
): PosterData {
  return {
    id: item.id,
    title: item.title,
    cover: item.cover,
    coverImage: item.coverImage,
    updated: item.updated,
    sub: override?.sub ?? item.author,
    playCount: item.playCount,
    likeCount: item.likeCount,
    badge: override?.badge,
  };
}

function Body({ data }: { data: PosterData }) {
  const hasStats =
    data.playCount !== undefined || data.likeCount !== undefined;
  return (
    <span className="card-body">
      <span className="card-title">{data.title}</span>
      {data.sub ? <span className="card-sub">{data.sub}</span> : null}
      {hasStats ? (
        <span className="card-stats">
          {data.playCount !== undefined ? (
            <span data-testid="stat-play">播放 {data.playCount}</span>
          ) : null}
          {data.likeCount !== undefined ? (
            <span data-testid="stat-like">点赞 {data.likeCount}</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function Cover({ data, peerId }: { data: PosterData; peerId?: string }) {
  // M2d：有真实封面才解析（runtime 档解密 → blob:/data:）；失败 / 无封面 = 原占位块
  const cover = useCoverUrl(peerId, data.coverImage);
  return (
    <span className="card-cover" data-cover={data.cover ?? ""}>
      {cover.src ? (
        <img
          className="card-cover-img"
          src={cover.src}
          alt=""
          data-testid="card-cover-img"
          data-item-id={data.id}
          onError={cover.onError}
        />
      ) : (
        <span className="card-cover-char" aria-hidden="true">
          {data.title.slice(0, 1)}
        </span>
      )}
      {data.updated ? (
        <span className="card-flag" data-testid="card-updated">
          更新
        </span>
      ) : null}
      {data.badge ? (
        <span className="card-badge" data-testid="card-badge">
          {data.badge}
        </span>
      ) : null}
    </span>
  );
}

export default function PosterCard({
  data,
  peerId,
  testId,
  onClick,
  onLongPress,
  actions,
}: Props) {
  const shared = {
    "data-testid": testId,
    "data-item-id": data.id,
    "data-peer": peerId,
  };
  /** 长按：计时器 + 起点 + 「已触发」标记（触发过就吞掉紧随其后的 click） */
  const longRef = useRef<{ timer: number; x: number; y: number; fired: boolean }>({
    timer: 0,
    x: 0,
    y: 0,
    fired: false,
  });
  const clearLong = () => {
    if (longRef.current.timer) {
      window.clearTimeout(longRef.current.timer);
      longRef.current.timer = 0;
    }
  };
  const longHandlers = onLongPress
    ? {
        onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
          if (e.button !== 0) return;
          const { clientX: x, clientY: y } = e;
          longRef.current = { timer: 0, x, y, fired: false };
          longRef.current.timer = window.setTimeout(() => {
            longRef.current.timer = 0;
            longRef.current.fired = true;
            onLongPress({ x, y });
          }, LONG_PRESS_MS);
        },
        onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
          if (!longRef.current.timer) return;
          const dx = Math.abs(e.clientX - longRef.current.x);
          const dy = Math.abs(e.clientY - longRef.current.y);
          if (dx > LONG_PRESS_SLOP || dy > LONG_PRESS_SLOP) clearLong();
        },
        onPointerUp: clearLong,
        onPointerCancel: clearLong,
        onPointerLeave: clearLong,
      }
    : {};
  /** 长按已触发 ⇒ 吞掉这一次 click（不让它同时进播放） */
  const guardedClick = () => {
    if (longRef.current.fired) {
      longRef.current.fired = false;
      return;
    }
    onClick?.();
  };
  /**
   * 根元素恒为 `div.card`（网格子项 / 长宽比都靠它）；可点时加 `card-hit` + `role="button"`。
   * 用 div 而不是 button 是为了能内嵌两枚动作钮（button 里不许再套 button）。
   */
  return (
    <div
      className={`card${onClick ? " card-hit" : ""}`}
      {...shared}
      {...longHandlers}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick ? guardedClick : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                guardedClick();
              }
            }
          : undefined
      }
    >
      <Cover data={data} peerId={peerId} />
      <Body data={data} />
      {actions ? (
        <span className="card-actions">
          <button
            type="button"
            className="card-act"
            data-testid="card-fav"
            data-on={actions.favOn ? "1" : "0"}
            aria-pressed={actions.favOn}
            aria-label={actions.favOn ? "取消收藏" : "加入收藏"}
            title={actions.favOn ? "取消收藏" : "加入收藏"}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              actions.onToggleFav();
            }}
          >
            <IconBookmark />
          </button>
          <button
            type="button"
            className="card-act"
            data-testid="card-add-list"
            data-on={actions.listOn ? "1" : "0"}
            aria-pressed={actions.listOn}
            aria-label={actions.listOn ? "移出自选" : "加入自选"}
            title={actions.listOn ? "移出自选" : "加入自选"}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              actions.onToggleList();
            }}
          >
            <IconPlus />
          </button>
        </span>
      ) : null}
    </div>
  );
}
