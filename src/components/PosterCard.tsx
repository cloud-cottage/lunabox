// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import type { BrowseItem } from "../data";
import type { PppImage } from "../fixtures/ppp-view";
import { useCoverUrl } from "./useCoverUrl";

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
};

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

export default function PosterCard({ data, peerId, testId, onClick }: Props) {
  const shared = {
    "data-testid": testId,
    "data-item-id": data.id,
    "data-peer": peerId,
  };
  if (onClick) {
    return (
      <button type="button" className="card" {...shared} onClick={onClick}>
        <Cover data={data} peerId={peerId} />
        <Body data={data} />
      </button>
    );
  }
  return (
    <div className="card" {...shared}>
      <Cover data={data} peerId={peerId} />
      <Body data={data} />
    </div>
  );
}
