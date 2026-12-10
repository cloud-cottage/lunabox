// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  IconCaptions,
  IconFullscreen,
  IconGrid,
  IconLock,
  IconLoopList,
  IconLoopOne,
  IconMute,
  IconPip,
  IconPauseFill,
  IconPlayFill,
  IconUnlock,
  IconVolume,
} from "../../icons";
import { fmtTime } from "./useProgress";
import { createThumbnailer } from "./thumbnail";
import type { EpisodeOption } from "./EpisodePicker";

/** 倍速档位：0.5 / 0.75 / 1 / 1.25 / 1.5 / 2 */
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** 无 mousemove / keydown / focus 的多久后淡出（docs §5：3s） */
const IDLE_MS = 3000;

type Props = {
  videoRef: RefObject<HTMLVideoElement>;
  playing: boolean;
  /** 当前播放位置（秒） */
  current: number;
  /** 总时长（秒；未知时为 0） */
  duration: number;
  /** 已缓冲位置（秒） */
  buffered: number;
  locked: boolean;
  /** 全屏态（`src/state/fullscreen.ts` 两路合成的快照；headless 下 document.fullscreenElement 读不到，故不直接读 DOM） */
  fullscreen: boolean;
  onTogglePlay: () => void;
  onToggleLock: () => void;
  onToggleFullscreen: () => void;
  onSeekTo: (sec: number) => void;
  /** 字幕同步偏移（秒，正数 = 字幕晚出现；0 = 原生渲染） */
  subtitleOffset: number;
  onSubtitleOffset: (next: number) => void;
  /** 分集（UI 单 B）：缺省 / ≤1 集 ⇒ 「选集」按钮不渲染（Search/Library 零变化） */
  episodes?: EpisodeOption[];
  /** 循环状态（Kevin 2026-12-09）：single 单视频循环 / list 列表循环；缺省不渲染按钮 */
  loop?: "single" | "list";
  onToggleLoop?: () => void;
  /** 分集面板开合（`aria-expanded` 跟随） */
  episodesOpen?: boolean;
  onToggleEpisodes?: () => void;
  /**
   * 控制栏 hover 进出（全屏唤出口径 Kevin ③：hover 期间常驻、离开起 2s 收起宽限）。
   * 不传 = 不参与唤出合成（Search/Library 等复用实例零变化）。
   */
  onHoverChange?: (hover: boolean) => void;
};

/** 字幕同步的步长（0.1s 足够贴轴，连点也不会跳太远） */
const SUB_STEP = 0.1;
const round1 = (v: number) => Math.round(v * 10) / 10;

function subtitleTracks(video: HTMLVideoElement): TextTrack[] {
  return Array.from(video.textTracks).filter(
    (t) => t.kind === "subtitles" || t.kind === "captions",
  );
}

/**
 * 播放器控制栏：播放/暂停 · 可拖进度（轨道 4px / 已播 4px / 手柄 10px）·
 * 当前与总时长 · 音量与静音 · 倍速 · 字幕 · 全屏 · 画中画 · 锁定。
 * 闲置 3s 淡出（opacity:0 + pointer-events:none），鼠标/键盘/焦点一到立即回显。
 */
export default function Controls({
  videoRef,
  playing,
  current,
  duration,
  buffered,
  locked,
  fullscreen,
  onTogglePlay,
  onToggleLock,
  onToggleFullscreen,
  onSeekTo,
  subtitleOffset,
  onSubtitleOffset,
  episodes,
  episodesOpen = false,
  onToggleEpisodes,
  onHoverChange,
  loop,
  onToggleLoop,
}: Props) {
  // ---- 闲置淡出 ----
  const [idle, setIdle] = useState(false);
  const idleRef = useRef(false);
  const timerRef = useRef(0);

  useEffect(() => {
    const wake = () => {
      window.clearTimeout(timerRef.current);
      if (idleRef.current) {
        idleRef.current = false;
        setIdle(false);
      }
      timerRef.current = window.setTimeout(() => {
        idleRef.current = true;
        setIdle(true);
      }, IDLE_MS);
    };
    wake();
    window.addEventListener("mousemove", wake);
    window.addEventListener("keydown", wake);
    window.addEventListener("focusin", wake);
    return () => {
      window.clearTimeout(timerRef.current);
      window.removeEventListener("mousemove", wake);
      window.removeEventListener("keydown", wake);
      window.removeEventListener("focusin", wake);
    };
  }, []);

  // ---- 音量 / 静音 / 倍速（一律以 <video> 的事件为准回写） ----
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const sync = () => {
      setVolume(v.volume);
      setMuted(v.muted);
      setRate(v.playbackRate);
    };
    sync();
    v.addEventListener("volumechange", sync);
    v.addEventListener("ratechange", sync);
    return () => {
      v.removeEventListener("volumechange", sync);
      v.removeEventListener("ratechange", sync);
    };
  }, [videoRef]);

  // ---- 字幕：源未提供字幕轨 ⇒ CC disabled（不补占位轨、不给假控件） ----
  // 源提供轨但未开字幕时保持 hidden（预载不渲染），开关切换 hidden ⇄ showing。
  const [ccAvail, setCcAvail] = useState(false);
  const [ccOn, setCcOn] = useState(false);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const list = v.textTracks;

    const sync = () => {
      const subs = subtitleTracks(v);
      subs.forEach((t) => {
        if (t.mode === "disabled") t.mode = "hidden";
      });
      setCcAvail(subs.length > 0);
      setCcOn(subs.some((t) => t.mode === "showing"));
    };
    sync();
    list.addEventListener("addtrack", sync);
    list.addEventListener("removetrack", sync);
    return () => {
      list.removeEventListener("addtrack", sync);
      list.removeEventListener("removetrack", sync);
    };
  }, [videoRef]);

  const toggleCc = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const subs = subtitleTracks(v);
    if (subs.length === 0) return;
    const target = subs[0];
    const next: TextTrackMode = target.mode === "showing" ? "hidden" : "showing";
    subs.forEach((t) => {
      t.mode = t === target ? next : "hidden";
    });
    setCcOn(next === "showing");
  }, [videoRef]);

  // ---- 画中画 ----
  const [pipEnabled] = useState(
    () =>
      typeof document !== "undefined" && document.pictureInPictureEnabled !== false,
  );
  const [pip, setPip] = useState(false);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onEnter = () => setPip(true);
    const onLeave = () => setPip(false);
    v.addEventListener("enterpictureinpicture", onEnter);
    v.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      v.removeEventListener("enterpictureinpicture", onEnter);
      v.removeEventListener("leavepictureinpicture", onLeave);
    };
  }, [videoRef]);

  const togglePip = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !pipEnabled) return;
    try {
      if (!document.pictureInPictureElement) await v.requestPictureInPicture();
      else await document.exitPictureInPicture();
    } catch {
      setPip(false);
    }
  }, [pipEnabled, videoRef]);

  // ---- 进度条（指针拖动） ----
  const seekRef = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const ratioAt = (clientX: number): number => {
    const el = seekRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const applyRatio = useCallback(
    (ratio: number) => {
      if (!Number.isFinite(duration) || duration <= 0) return;
      onSeekTo(ratio * duration);
    },
    [duration, onSeekTo],
  );

  // ---- 悬停缩略图（只对单文件流开放；HLS 走时间气泡） ----
  const thumbRef = useRef<ReturnType<typeof createThumbnailer> | null>(null);
  const [hover, setHover] = useState<{ ratio: number; time: number; img: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!thumbRef.current) thumbRef.current = createThumbnailer();
    const t = thumbRef.current;
    return () => {
      t.dispose();
      thumbRef.current = null;
    };
  }, []);

  const onSeekHover = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (locked || dragRatio !== null) return;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const r = ratioAt(e.clientX);
    const time = r * duration;
    setHover((prev) => ({ ratio: r, time, img: prev?.img ?? null }));
    const src = videoRef.current?.currentSrc;
    const t = thumbRef.current;
    if (!t || !src) return;
    void t.frame(src, time).then((img) => {
      if (img) setHover((prev) => (prev && Math.abs(prev.ratio - r) < 0.02 ? { ...prev, img } : prev));
    });
  };

  const onSeekLeave = () => {
    if (dragRatio === null) setHover(null);
  };

  const onSeekDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (locked) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = ratioAt(e.clientX);
    setDragRatio(r);
    applyRatio(r);
  };

  const onSeekMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRatio === null) return;
    const r = ratioAt(e.clientX);
    setDragRatio(r);
    applyRatio(r);
  };

  const onSeekUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRatio === null) return;
    const r = ratioAt(e.clientX);
    setDragRatio(null);
    applyRatio(r);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* 指针可能已释放 */
    }
  };

  // ---- 倍速菜单 ----
  const [rateOpen, setRateOpen] = useState(false);
  const rateWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!rateOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const el = rateWrapRef.current;
      if (el && !el.contains(e.target as Node | null)) setRateOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRateOpen(false);
    };
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onEsc);
    };
  }, [rateOpen]);

  const applyRate = (r: number) => {
    const v = videoRef.current;
    setRate(r);
    if (!v) return;
    try {
      v.playbackRate = r;
    } catch {
      /* 无媒体数据时可能拒绝：忽略，界面上仍显示所选档位 */
    }
  };

  const seekRatio =
    dragRatio ?? (duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0);
  const shownSec = dragRatio !== null ? dragRatio * duration : current;
  const bufferedRatio =
    duration > 0 ? Math.min(1, Math.max(0, buffered / duration)) : 0;

  const ccTitle = ccAvail ? "字幕" : "该源未提供字幕";

  return (
    <div
      className={`player-controls${idle ? " is-idle" : ""}`}
      data-testid="controls"
      data-idle={idle ? "true" : "false"}
      role="group"
      aria-label="播放控制栏"
      /* 全屏唤出口径（Kevin ③）：hover 期间常驻、离开起 2s 收起宽限（合成在 Player） */
      onPointerEnter={() => onHoverChange?.(true)}
      onPointerLeave={() => onHoverChange?.(false)}
    >
      <div
        className="ctl-seek"
        ref={seekRef}
        data-testid="seek"
        data-dragging={dragRatio !== null ? "true" : "false"}
        role="slider"
        tabIndex={0}
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.max(1, Math.round(duration))}
        aria-valuenow={Math.round(shownSec)}
        aria-valuetext={
          Number.isFinite(duration) && duration > 0
            ? `${fmtTime(Math.min(shownSec, duration))} / ${fmtTime(duration)}`
            : `已播 ${fmtTime(Math.max(shownSec, 0))}`
        }
        onPointerDown={onSeekDown}
        onPointerMove={(e) => {
          onSeekMove(e);
          onSeekHover(e);
        }}
        onPointerUp={onSeekUp}
        onPointerCancel={onSeekUp}
        onPointerLeave={onSeekLeave}
      >
        {hover && (
          <div
            className="ctl-thumb"
            data-testid="seek-thumb"
            style={{ left: `${hover.ratio * 100}%` }}
          >
            {hover.img ? (
              <img className="ctl-thumb-img" src={hover.img} alt="" width={160} height={90} />
            ) : null}
            <span className="ctl-thumb-time">{fmtTime(hover.time)}</span>
          </div>
        )}
        <div className="ctl-seek-track">
          <div
            className="ctl-seek-buffer"
            style={{ width: `${bufferedRatio * 100}%` }}
          />
          <div
            className="ctl-seek-fill"
            data-testid="seek-fill"
            style={{ width: `${seekRatio * 100}%` }}
          />
          <div
            className="ctl-seek-handle"
            data-testid="seek-handle"
            style={{ left: `${seekRatio * 100}%` }}
          />
        </div>
      </div>

      <div className="ctl-row">
        <button
          type="button"
          className="ctl-btn"
          data-testid="play-btn"
          aria-label={playing ? "暂停" : "播放"}
          title={playing ? "暂停（Space）" : "播放（Space）"}
          onClick={onTogglePlay}
        >
          {playing ? <IconPauseFill /> : <IconPlayFill />}
        </button>

        <span className="ctl-time" data-testid="ctl-time">
          {Number.isFinite(duration) && duration > 0 ? (
            <>
              {fmtTime(Math.min(shownSec, duration))}
              <span className="ctl-time-sep"> / </span>
              {fmtTime(duration)}
            </>
          ) : (
            <>已播 {fmtTime(Math.max(shownSec, 0))}</>
          )}
        </span>

        <div className="ctl-spacer" />

        <button
          type="button"
          className="ctl-btn"
          data-testid="mute-btn"
          aria-label={muted ? "取消静音" : "静音"}
          aria-pressed={muted}
          title={muted ? "取消静音（M）" : "静音（M）"}
          onClick={() => {
            const v = videoRef.current;
            if (v) v.muted = !v.muted;
          }}
        >
          {muted ? <IconMute /> : <IconVolume />}
        </button>

        <input
          className="ctl-vol"
          data-testid="vol"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={volume}
          aria-label="音量"
          title="音量"
          onChange={(e) => {
            const next = Number(e.target.value);
            setVolume(next);
            const v = videoRef.current;
            if (!v) return;
            v.volume = next;
            if (next > 0 && v.muted) v.muted = false;
          }}
        />

        {/* 循环状态（Kevin 2026-12-09）：single 单视频循环 / list 列表循环 */}
        {loop && onToggleLoop ? (
          <button
            type="button"
            className={`ctl-btn${loop === "single" ? " is-active" : ""}`}
            data-testid="loop-btn"
            data-loop={loop}
            aria-label={loop === "single" ? "单视频循环（点击切换为列表循环）" : "列表循环（点击切换为单视频循环）"}
            aria-pressed={loop === "single"}
            title={loop === "single" ? "单视频循环" : "列表循环"}
            onClick={onToggleLoop}
          >
            {loop === "single" ? <IconLoopOne /> : <IconLoopList />}
          </button>
        ) : null}

        {/* 选集（UI 单 B 入口之一）：只有 >1 集才渲染；图标复用 IconGrid（本仓无列表图标） */}
        {episodes && episodes.length > 1 ? (
          <button
            type="button"
            className="ctl-btn"
            data-testid="eps-btn"
            aria-haspopup="dialog"
            aria-expanded={episodesOpen}
            aria-label="选集"
            title="选集（E）"
            onClick={() => onToggleEpisodes?.()}
          >
            <IconGrid />
          </button>
        ) : null}

        <div className="ctl-rate-wrap" ref={rateWrapRef}>
          <button
            type="button"
            className="ctl-btn ctl-rate-btn"
            data-testid="rate-btn"
            aria-haspopup="menu"
            aria-expanded={rateOpen}
            aria-label={`倍速 ${rate}`}
            title="倍速"
            onClick={() => setRateOpen((o) => !o)}
          >
            <span className="ctl-rate-label">{rate}×</span>
          </button>
          {rateOpen && (
            <div
              className="ctl-menu"
              data-testid="rate-menu"
              role="menu"
              aria-label="倍速"
            >
              {RATES.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="menuitemradio"
                  aria-checked={r === rate}
                  data-rate={r}
                  data-testid={`rate-${r}`}
                  className="ctl-menu-item"
                  onClick={() => {
                    setRateOpen(false);
                    applyRate(r);
                  }}
                >
                  {r}×
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className="ctl-btn"
          data-testid="cc-btn"
          aria-label="字幕"
          aria-pressed={ccOn}
          title={ccTitle}
          disabled={!ccAvail}
          onClick={toggleCc}
        >
          <IconCaptions />
        </button>

        {/* 字幕同步：±0.1s 微调，偏移量非 0 时按钮高亮并显示数值 */}
        <button
          type="button"
          className={`ctl-btn ctl-sub-sync${subtitleOffset ? " is-tuned" : ""}`}
          data-testid="sub-sync-earlier"
          title="字幕提前 0.1 秒"
          aria-label="字幕提前"
          onClick={() => onSubtitleOffset(round1(subtitleOffset - SUB_STEP))}
        >
          −
        </button>
        {subtitleOffset ? (
          <button
            type="button"
            className="ctl-sub-offset"
            data-testid="sub-sync-value"
            title="点此复位字幕同步"
            onClick={() => onSubtitleOffset(0)}
          >
            {subtitleOffset > 0 ? "+" : ""}
            {subtitleOffset.toFixed(1)}s
          </button>
        ) : null}
        <button
          type="button"
          className="ctl-btn ctl-sub-sync"
          data-testid="sub-sync-later"
          title="字幕延后 0.1 秒"
          aria-label="字幕延后"
          onClick={() => onSubtitleOffset(round1(subtitleOffset + SUB_STEP))}
        >
          +
        </button>

        <button
          type="button"
          className="ctl-btn"
          data-testid="pip-btn"
          aria-label="画中画"
          aria-pressed={pip}
          title="画中画"
          hidden={!pipEnabled}
          onClick={() => {
            void togglePip();
          }}
        >
          <IconPip />
        </button>

        <button
          type="button"
          className="ctl-btn"
          data-testid="fs-btn"
          aria-label="全屏"
          aria-pressed={fullscreen}
          title="全屏（F）"
          onClick={onToggleFullscreen}
        >
          <IconFullscreen />
        </button>

        <button
          type="button"
          className="ctl-btn"
          data-testid="lock-btn"
          aria-label={locked ? "解锁" : "锁定"}
          aria-pressed={locked}
          title={locked ? "已锁定（快捷键与换片手势失效）" : "锁定（快捷键与换片手势失效）"}
          onClick={onToggleLock}
        >
          {locked ? <IconLock /> : <IconUnlock />}
        </button>
      </div>
    </div>
  );
}