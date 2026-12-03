import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import Hls from "hls.js";
import Controls from "./Controls";
import VideoSurface from "./VideoSurface";
import { useProgress } from "./useProgress";
import { useShortcuts } from "./useShortcuts";
import type { PppSubtitle } from "../../data";

type HlsErr = { fatal?: boolean; type?: string; details?: string };

/** Player 对外（宿主 Home）的内部 API */
export type PlayerHandle = {
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  /** 跳到指定秒（越界会钳到 0） */
  seekTo: (sec: number) => void;
  /** 相对跳转（←/→ 用 ±10） */
  seekBy: (delta: number) => void;
  prev: () => void;
  next: () => void;
  getVideo: () => HTMLVideoElement | null;
  /** 内部全屏态（headless 读不到 document.fullscreenElement，故以内部状态为准） */
  isFullscreen: () => boolean;
};

type Props = {
  /** 候选流地址；空串 = 无可用源（演示占位） */
  stream: string;
  /** 当前集 urn（进度键：`flow.progress:<urn>`） */
  urn: string;
  /** 当前集标题（播放器可访问名） */
  title: string;
  onEnded?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  /** 演示占位（无宿主代理 / 播放出错） */
  demo?: boolean;
  /** 占位文案（错误信息优先） */
  demoHint?: string;
  /** 媒体致命错误回抛给宿主（宿主据此切回占位） */
  onMediaError?: (msg: string) => void;
  /** 播放位置回抛（舞台底部进度条用） */
  onProgress?: (current: number, duration: number) => void;
  /** 锁定态回抛（宿主据此禁用手势换片） */
  onLockChange?: (locked: boolean) => void;
  /** 字幕轨来源（fixture 字幕变体；缺省 = 源未提供字幕 → CC disabled） */
  subtitles?: PppSubtitle[];
};

/**
 * 播放器 = 视频面（VideoSurface）+ 控制栏（Controls）。
 * 媒体元素、快捷键、全屏与锁定状态都收在这里，宿主只管舞台编排（标题/进度/上下切换）。
 */
const Player = forwardRef<PlayerHandle, Props>(function Player(
  {
    stream,
    urn,
    title,
    onEnded,
    onPrev,
    onNext,
    demo = false,
    demoHint = "",
    onMediaError,
    onProgress,
    onLockChange,
    subtitles,
  },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  const [playing, setPlaying] = useState(false);
  const [locked, setLocked] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const fsStateRef = useRef(false);
  const fsRequestedAt = useRef(0);

  // 宿主回调走 ref：避免内联箭头导致媒体事件反复重挂
  const cbRef = useRef({ onEnded, onMediaError, onProgress, onPrev, onNext });
  cbRef.current = { onEnded, onMediaError, onProgress, onPrev, onNext };
  const lockCbRef = useRef(onLockChange);
  lockCbRef.current = onLockChange;

  const { current, duration, buffered, resume } = useProgress({
    videoRef,
    urn,
  });

  useEffect(() => {
    cbRef.current.onProgress?.(current, duration);
  }, [current, duration]);

  // ---- 播放态以 <video> 的 play/pause/ended 为准回写 ----
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => {
      setPlaying(false);
      cbRef.current.onEnded?.();
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("ended", onEnd);
    return () => {
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("ended", onEnd);
    };
  }, []);

  const hasMedia = useCallback(() => {
    const v = videoRef.current;
    if (!v) return false;
    return v.currentSrc !== "" || v.src !== "" || v.srcObject !== null;
  }, []);

  /** 「开始播放」：无媒体（演示态）只进入播放态并由占位层如实说明，不伪造播放成功 */
  const start = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!hasMedia()) {
      setPlaying(true);
      return;
    }
    v.play().catch(() => undefined);
  }, [hasMedia]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!hasMedia()) {
      setPlaying((p) => !p);
      return;
    }
    if (v.paused) v.play().catch(() => undefined);
    else v.pause();
  }, [hasMedia]);

  const seekTo = useCallback((sec: number) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(sec)) return;
    try {
      v.currentTime = Math.max(0, sec);
    } catch {
      /* 尚无媒体数据时不可 seek：忽略 */
    }
  }, []);

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const base = Number.isFinite(v.currentTime) ? v.currentTime : 0;
      seekTo(base + delta);
    },
    [seekTo],
  );

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (v) v.muted = !v.muted;
  }, []);

  const setFs = useCallback((next: boolean) => {
    fsStateRef.current = next;
    setFullscreen(next);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const host = hostRef.current ?? document.documentElement;
    if (!fsStateRef.current) {
      fsRequestedAt.current = Date.now();
      const p = host.requestFullscreen();
      p.then(() => setFs(true)).catch(() => {
        fsRequestedAt.current = 0;
      });
    } else {
      fsRequestedAt.current = Date.now();
      const p = document.exitFullscreen();
      p.then(() => setFs(false)).catch(() => {
        fsRequestedAt.current = 0;
      });
    }
  }, [setFs]);

  // headless 下进入全屏后 document.fullscreenElement 仍读到 null（QA 环境事实），
  // 故刚发起请求的 800ms 内不据 null 判定退出；真实浏览器里 Esc 退出仍会被捕捉。
  useEffect(() => {
    const onFsChange = () => {
      const el = document.fullscreenElement;
      if (el) {
        setFs(el === hostRef.current);
        return;
      }
      if (Date.now() - fsRequestedAt.current > 800) setFs(false);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, [setFs]);

  const toggleLock = useCallback(() => setLocked((p) => !p), []);

  useEffect(() => {
    lockCbRef.current?.(locked);
  }, [locked]);

  useShortcuts({
    enabled: !locked,
    onTogglePlay: togglePlay,
    onSeekBy: seekBy,
    onToggleMute: toggleMute,
    onToggleFullscreen: toggleFullscreen,
  });

  // 经本地媒体流播放（仅在拿到候选流且已进入播放态时挂载）
  useEffect(() => {
    // `demo` 只决定占位层展示，不再阻断媒体装载：fixture 档 `demo ⇒ stream 为空`
    // （`!stream` 已经拦住，行为逐字不变）；runtime 档要让 runtime 给的地址真到 hls.js
    // （浏览器无 Tauri 代理 → 直连加载失败 → onMediaError 切回占位，URL 仍然正确）。
    if (!stream || !playing) return;
    const video = videoRef.current;
    if (!video) return;
    if (!Hls.isSupported()) {
      cbRef.current.onMediaError?.(
        "当前环境不支持 hls.js（MediaSource 不可用），已切回演示占位",
      );
      return;
    }
    const hls = new Hls();
    hls.on(Hls.Events.ERROR, (_e: unknown, data: unknown) => {
      const d = data as HlsErr;
      if (d.fatal) {
        cbRef.current.onMediaError?.(
          `HLS 播放失败（${d.type ?? "?"}），已切回演示占位`,
        );
      }
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => undefined);
    });
    hls.loadSource(stream);
    hls.attachMedia(video);
    return () => {
      hls.destroy();
    };
  }, [stream, demo, playing]);

  useImperativeHandle(
    ref,
    () => ({
      play: () => {
        const v = videoRef.current;
        if (v && hasMedia()) v.play().catch(() => undefined);
      },
      pause: () => {
        videoRef.current?.pause();
      },
      togglePlay,
      seekTo,
      seekBy,
      prev: () => cbRef.current.onPrev?.(),
      next: () => cbRef.current.onNext?.(),
      getVideo: () => videoRef.current,
      isFullscreen: () => fsStateRef.current,
    }),
    [togglePlay, seekTo, seekBy, hasMedia],
  );

  return (
    <div
      className="player"
      data-testid="player"
      ref={hostRef}
      role="region"
      aria-label={`播放器：${title}`}
    >
      <VideoSurface
        videoRef={videoRef}
        demo={demo}
        demoHint={demoHint}
        playing={playing}
        subtitles={subtitles}
        onTogglePlay={togglePlay}
        onStart={start}
      />
      {resume && (
        <div className="resume-toast" data-testid="resume-toast" role="status">
          已从上次位置继续
        </div>
      )}
      <Controls
        videoRef={videoRef}
        playing={playing}
        current={current}
        duration={duration}
        buffered={buffered}
        locked={locked}
        fullscreen={fullscreen}
        onTogglePlay={togglePlay}
        onToggleLock={toggleLock}
        onToggleFullscreen={toggleFullscreen}
        onSeekTo={seekTo}
      />
    </div>
  );
});

export default Player;
