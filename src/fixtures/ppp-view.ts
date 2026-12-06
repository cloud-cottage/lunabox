// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { entryUri } from "../ppp-addr";
/**
 * PPP View 样本（fixture，纯占位数据）。
 *
 * 字段名来源：@ppp0/core 的 /Users/kevin/bistro/ppp/packages/core/src/types.ts
 * （2026-12-03 读取照录）。未做跨包 import 的原因：liubo 不是 ppp workspace 的成员，
 * Vite dev server 的 fs 白名单会拦下 workspace 根以外的源文件，故在本文件内
 * 照录所需的类型字段名（结构与 @ppp0/core 逐字段一致），类型名保持一致以便平滑替换。
 *
 * 内容红线：全部为「示例条目 N」式占位文案，不含任何真实站点 / 真实剧集信息。
 */

export type RiskLevel = "safe" | "gray" | "forbidden";

export interface PppImage {
  url: string;
  /** M2d：宿主展示前必须先应用的图像变换（如 AES-CBC 封面解密） */
  transform?: {
    type: "aes-cbc";
    key: string;
    iv: string;
    padding?: "pkcs7";
  };
  headers?: Record<string, string>;
}

export interface PppItem {
  /** ppp://<peerId>/<itemId> */
  urn: string;
  peerId: string;
  id: string;
  title: string;
  type: string;
  cover?: PppImage | string;
  description?: string;
  tags?: string[];
  score?: number;
  episodeCount?: number;
  totalEpisodes?: number;
  status?: "ongoing" | "finished";
  entryEpisodeId?: string;
  riskLevel: RiskLevel;
}

export interface PppStream {
  url: string;
  kind: string;
  format: string;
  codec?: string;
  label?: string;
  headers?: Record<string, string>;
}

export interface PppEpisode {
  id: string;
  index: number;
  label: string;
  episodeNumber?: number;
  title?: string;
  durationSec?: number;
  urls?: PppStream[];
}

export interface PppPlaylist {
  id: string;
  kind: string;
  label: string;
  episodes: PppEpisode[];
}

export interface PppDetail extends PppItem {
  playlists: PppPlaylist[];
  year?: number;
  publishedAt?: number;
}

export interface PppSection {
  id: string;
  title: string;
  layout: string;
  items: PppItem[];
  more?: boolean;
}

export interface PppSubtitle {
  lang: string;
  label: string;
  url: string;
}

export interface PppPlayback {
  streams: PppStream[];
  durationSec?: number;
}

const PEER = "demo-peer-local";

function makeItem(n: number, type: string): PppItem {
  return {
    urn: entryUri(PEER, `item-${n}`),
    peerId: PEER,
    id: `item-${n}`,
    title: `示例条目 ${n}`,
    type,
    description: `第 ${n} 条示例简介：仅供 UI-1 骨架与版式占位使用，非真实内容。`,
    tags: ["示例", "占位"],
    score: 6.5 + (n % 4) * 0.8,
    riskLevel: "safe",
  };
}

function makeSection(n: number, title: string, type: string): PppSection {
  const start = (n - 1) * 6 + 1;
  const items: PppItem[] = [];
  for (let i = start; i < start + 6; i += 1) items.push(makeItem(i, type));
  return {
    id: `section-${n}`,
    title,
    layout: "row",
    items,
    more: true,
  };
}

/** 3 个 sections，每节 6 个 item */
export const fixtureSections: PppSection[] = [
  makeSection(1, "示例分区一", "series"),
  makeSection(2, "示例分区二", "movie"),
  makeSection(3, "示例分区三", "short"),
];

/** 本地静态流地址（M1 自测源；字段名不改，仅抽成常量供 episodes.urls 复用） */
const STREAM_URL = "http://127.0.0.1:5297/index.m3u8";

function makeEpisodes(playlistsId: string, count: number): PppEpisode[] {
  const eps: PppEpisode[] = [];
  for (let i = 1; i <= count; i += 1) {
    eps.push({
      id: `${playlistsId}-ep-${i}`,
      index: i,
      label: `第 ${i} 集`,
      episodeNumber: i,
      title: `示例分集 ${i}`,
      durationSec: 1200 + i * 60,
      // UI-2 新增字段（additive）：该集的候选流，urls[0] 为默认播放地址
      urls: [
        {
          url: STREAM_URL,
          kind: "hls",
          format: "m3u8",
          codec: "h264",
          label: `示例流 ${i}`,
        },
      ],
    });
  }
  return eps;
}

/** 1 条 detail：2 条线路（playlists）× 3 集（episodes） */
export const fixtureDetail: PppDetail = {
  ...makeItem(1, "series"),
  // UI-2b：首条显式为 gray，详情抽屉必须标「需成人开关」（另两条 stage 条目为 safe，两个分支都在界面上可见）
  riskLevel: "gray",
  year: 2026,
  status: "finished",
  episodeCount: 3,
  totalEpisodes: 6,
  entryEpisodeId: "pl-a-ep-1",
  playlists: [
    { id: "pl-a", kind: "line", label: "示例线路一", episodes: makeEpisodes("pl-a", 3) },
    { id: "pl-b", kind: "line", label: "示例线路二", episodes: makeEpisodes("pl-b", 3) },
  ],
};

/** 1 条 streams（候选流样本；url 指向 M1 自测用的本地静态源） */
export const fixtureStreams: PppStream[] = [
  {
    url: "http://127.0.0.1:5297/index.m3u8",
    kind: "hls",
    format: "m3u8",
    codec: "h264",
    label: "示例流 720p",
  },
];

export const fixturePlayback: PppPlayback = {
  streams: fixtureStreams,
  durationSec: 9600,
};

/** 首页舞台 3 条（取三个分区的首条，标题互异便于验收断言） */
export type StageItem = PppItem & { streamUrl: string };

export const fixtureStageItems: StageItem[] = [
  fixtureSections[0].items[0],
  fixtureSections[1].items[0],
  fixtureSections[2].items[0],
].map((item, i) => ({
  ...item,
  // 首条与 fixtureDetail 同为 gray：详情抽屉「需成人开关」分支可被真实验收
  riskLevel: (i === 0 ? "gray" : "safe") as RiskLevel,
  streamUrl: fixtureStreams[0].url,
}));

/** 字幕占位 cue 文案（不伪造任何真实字幕内容） */
const SUB_CUE_1 = "示例字幕一";
const SUB_CUE_2 = "示例字幕二";

/** 自造 VTT：2 条 cue，data:text/vtt 直接作为 <track> src（不依赖任何站点） */
function makeSubtitleVtt(): string {
  const body =
    "WEBVTT\n\n" +
    "1\n00:00:00.000 --> 00:00:03.000\n" +
    SUB_CUE_1 +
    "\n\n" +
    "2\n00:00:04.000 --> 00:00:07.000\n" +
    SUB_CUE_2 +
    "\n";
  return `data:text/vtt;charset=utf-8,${encodeURIComponent(body)}`;
}

/**
 * 带字幕变体（UI-2b 门 d' 专用）：2 条自造 cue 作 <track> 源。
 * 默认 fixture 不带任何字幕轨 → 控制栏 CC 按钮必须 disabled（不给假控件）。
 */
export const fixtureWithSubs: PppDetail & { subtitles: PppSubtitle[] } = {
  ...fixtureDetail,
  subtitles: [{ lang: "zh", label: "示例字幕", url: makeSubtitleVtt() }],
};
