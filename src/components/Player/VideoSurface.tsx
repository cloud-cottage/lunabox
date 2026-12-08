// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useState, type RefObject } from "react";
import type { PppSubtitle } from "../../data";
import { IconPauseFill, IconPlayFill, IconReplay } from "../../icons";
import { FIXTURES } from "../../flags";

/** 占位层角标文字：QA 档是「演示模式」（逐字不变）；生产档没有演示态 → 空串，
 * 角标整块不渲染，演示字样也不进产物。 */
const DEMO_BADGE = FIXTURES ? "演示模式" : "";

type Props = {
  videoRef: RefObject<HTMLVideoElement>;
  /** 无宿主代理（浏览器预览）或播放出错 → 演示占位 */
  demo: boolean;
  /** 演示占位文案（错误信息优先） */
  demoHint: string;
  playing: boolean;
  /**
   * 画面亮度（1 = 默认）：**只作用于媒体元素**（`<video>` 自身），
   * 控制栏 / OSD / 占位层都是它的兄弟节点，一律不受影响。
   */
  brightness: number;
  onStart: () => void;
  /**
   * 占位层的自定义动作按钮（P0-2：IPv6 直连的「仍然尝试」）。
   * 给了就**替代**「开始播放」——那一屏要的是「要不要继续试」，不是「开始播」。
   * 点下去先跑宿主的 `onClick`（把「已同意尝试」这类状态闸打开），再走 `onStart`
   * （真正把播放态推起来）；没给时一切照旧，`start-play` 逐字不变。
   */
  demoAction?: { label: string; onClick: () => void };
  /** 字幕轨来源（fixture 字幕变体才有；缺省 = 源未提供字幕 → CC disabled） */
  subtitles?: PppSubtitle[];
  /**
   * 画面左键（单击播放/暂停、双击全屏由宿主的 `clickGesture` 判定，
   * 这里只负责把**每一次**左键点击原样上报）。
   */
  onSurfaceClick?: () => void;
  /** 画面右键（宿主的 `ContextMenu`） */
  onSurfaceContextMenu?: (e: React.MouseEvent) => void;
  /**
   * 字幕同步偏移（秒，正数 = 字幕晚出现）。
   * `0` 时交给浏览器原生渲染；非 0 时关掉原生轨显示、自己按 cue 时间画在画面上。
   */
  subtitleOffset?: number;
  /**
   * 中央控件当前该显示哪一态（由 `Player` 按「是否在播 / 是否到片尾 / 播到哪」算好）：
   * `play`（未开始或停在开头）、`pause`（中途暂停）、`replay`（播完）、`null`（播放中不显示）。
   */
  center?: "play" | "pause" | "replay" | null;
  /**
   * 播放已结束（`ended`）：中央控件是**略微透明的 replay 图标**（Kevin 2026-12-08）。
   * 点它仍然走 `onStart`（宿主在片尾会从头重播）。
   */
  ended?: boolean;
};

/**
 * 视频面：真实 <video> 常驻（控制栏/快捷键都绑它）。
 * 演示文案与「开始播放」在同一层纵向堆叠（说明在上、按钮在下，gap 16px），
 * 不再用绝对定位互相叠放——按钮不再遮住说明文字。
 */
export default function VideoSurface({
  videoRef,
  demo,
  demoHint,
  playing,
  brightness,
  onStart,
  demoAction,
  subtitles,
  onSurfaceClick,
  onSurfaceContextMenu,
  subtitleOffset = 0,
  center = null,
  ended = false,
}: Props) {
  const overlay = demo || !playing;

  /**
   * 中央控件的**三态**（Kevin 2026-12-08）：`play` / `pause` / `replay`，播放中不显示。
   * 判定在 `Player`（要同时看 playing / ended / currentTime），这里只负责画。
   * 图标一律半透明圆形按钮，不再用蓝色文字按钮。
   */
  const centerState = center;
  /**
   * 中央三态统一用**实心**一族（Kevin 2026-12-09：不允许「空心三角 + 实心双柱 + 细线圆弧」混搭）：
   * `play_arrow` fill1 / `pause` fill1 / `replay`（Material 的 replay 本身即实心弧）。
   */
  const CENTER_ICON = {
    play: IconPlayFill,
    pause: IconPauseFill,
    replay: IconReplay,
  } as const;
  const CENTER_LABEL = {
    play: "播放",
    pause: "继续播放",
    replay: "重新播放",
  } as const;

  /**
   * 字幕叠加（仅在 `subtitleOffset !== 0` 时启用）：原生轨不认偏移，只能自己画。
   * 语义：`显示条件 = cue.start <= t - offset <= cue.end`，
   * 即 offset 为正 ⇒ 同样的台词晚 offset 秒才出现。
   */
  const [cueText, setCueText] = useState<string | null>(null);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const tracks = () =>
      Array.from(v.textTracks).filter(
        (t) => t.kind === "subtitles" || t.kind === "captions",
      );

    if (!subtitleOffset) {
      // 归零：交回原生渲染（用户选的字幕轨若是 hidden，这里统一恢复显示）
      setCueText(null);
      tracks().forEach((t) => {
        if (t.mode !== "disabled") t.mode = "showing";
      });
      return;
    }

    tracks().forEach((t) => (t.mode = "hidden"));
    const onTime = () => {
      const t = v.currentTime - subtitleOffset;
      for (const track of tracks()) {
        const cues = track.cues;
        if (!cues) continue;
        for (let i = 0; i < cues.length; i += 1) {
          const cue = cues[i] as VTTCue;
          if (cue.startTime <= t && t <= cue.endTime) {
            setCueText(cue.text || null);
            return;
          }
        }
      }
      setCueText(null);
    };
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("seeked", onTime);
    onTime();
    return () => {
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("seeked", onTime);
    };
  }, [subtitleOffset, subtitles, videoRef]);
  return (
    <>
      <video
        ref={videoRef}
        className="stage-media"
        data-testid="player-video"
        playsInline
        // 亮度只挂在媒体元素上；1.0 时给 undefined（避免无谓的 filter 造出层叠上下文）
        style={brightness === 1 ? undefined : { filter: `brightness(${brightness})` }}
        onClick={() => onSurfaceClick?.()}
        onContextMenu={onSurfaceContextMenu}
      >
        {subtitles?.map((s) => (
          <track
            key={s.url}
            kind="subtitles"
            src={s.url}
            label={`${s.label}（${s.lang}）`}
          />
        ))}
      </video>
      {subtitleOffset !== 0 && cueText && (
        <div className="stage-subtitle-offset" data-testid="subtitle-offset-layer">
          {cueText}
        </div>
      )}
      {overlay && (
        <div
          className="stage-overlay"
          data-testid={demo ? "stage-demo" : "stage-start"}
          data-mode={demo ? "demo" : undefined}
          data-ended={ended ? "1" : undefined}
          onClick={() => onSurfaceClick?.()}
          onContextMenu={onSurfaceContextMenu}
        >
          {demo && DEMO_BADGE ? (
            <span className="demo-badge">{DEMO_BADGE}</span>
          ) : null}
          {demo && <p className="demo-hint">{demoHint}</p>}
          {!playing &&
            (demoAction ? (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="demo-action"
                onClick={(e) => {
                  e.stopPropagation();
                  demoAction.onClick();
                  onStart();
                }}
              >
                {demoAction.label}
              </button>
            ) : centerState ? (
              /* 中央控件三态：未起播 = play 三角 / 中途暂停 = pause / 播完 = replay。
                 一律半透明圆形图标（无背景、无文字），点它都走 onStart。 */
              <button
                type="button"
                className="stage-center-btn"
                data-testid={`center-${centerState}`}
                data-state={centerState}
                aria-label={CENTER_LABEL[centerState]}
                title={CENTER_LABEL[centerState]}
                onClick={(e) => {
                  e.stopPropagation();
                  onStart();
                }}
              >
                {(() => {
                  const Icon = CENTER_ICON[centerState];
                  return <Icon className="stage-center-icon" />;
                })()}
              </button>
            ) : null)}
        </div>
      )}
    </>
  );
}