// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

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
import ContextMenu from "./ContextMenu";
import EpisodePicker, { type EpisodeOption } from "./EpisodePicker";
import { createClickGesture } from "./clickGesture";
import { stepRate } from "./keymap";
import { edgeHint, stepEpisodeIndex } from "./episodeStep";
import { saveScreenshot } from "./screenshot";
import { useProgress } from "./useProgress";
import { useShortcuts } from "./useShortcuts";
import type { PppSubtitle } from "../../data";
import { FIXTURES } from "../../flags";
import { loadSettings, saveSettings } from "../../state/settings";

/** `MediaSource` 不可用时的提示：QA 档沿用原话（含「演示占位」）；
 * 生产档没有演示占位这回事，措辞跟着换 —— 否则演示字样会留在产物里。 */
const NO_MEDIA_SOURCE_MSG = FIXTURES
  ? "当前环境不支持 hls.js（MediaSource 不可用），已切回演示占位"
  : "当前环境不支持 hls.js（MediaSource 不可用），无法播放";

type HlsErr = {
  fatal?: boolean;
  type?: string;
  details?: string;
  /** 网络类错误的响应（hls.js 会挂在这里；HTTP 0 通常是连接被拒/被拦） */
  response?: { code?: number; text?: string };
};

/**
 * DEV 诊断入口（**保留，不要删**）：Hls 关键事件 + 实例状态打到
 * `window.__hlsLog` 环形数组（≤ HLS_LOG_LIMIT 条，满了丢最旧的）。
 * 生产构建里 `import.meta.env.DEV` 为 false，整段被摇掉（零开销）。
 *
 * 用法：控制台 / CDP 读 `window.__hlsLog`；
 * 每条都带 `state`（当时 `hls.state`）与 `stream`（当时传入的流地址），
 * 于是「effect 反复 mount/destroy」「attach 后没 startLoad」两类病一眼可辨。
 */
const HLS_LOG_LIMIT = 240;
/** 第几次进入 hls effect（`'' → url → ''` 之类的身份翻转会连着跳号） */
let hlsSeq = 0;

function hlsLog(entry: Record<string, unknown>): void {
  if (!import.meta.env.DEV) return;
  const w = window as unknown as { __hlsLog?: Record<string, unknown>[] };
  const arr = Array.isArray(w.__hlsLog) ? w.__hlsLog : (w.__hlsLog = []);
  arr.push({ t: Date.now(), ...entry });
  while (arr.length > HLS_LOG_LIMIT) arr.shift();
}

/**
 * 这条流要不要走原生 `<video>`（不走 hls.js）。
 *
 * 判据优先级：**显式 `format`** > 解出代理 URL 里的上游路径后缀。
 * mp4/webm/mov 这类单文件流喂给 hls.js 只会 `manifestLoadError / manifestLoadTimeOut`
 * （hls.js 只会读 m3u8），必须交给原生媒体栈 —— 播放/暂停/进度/画面亮度全都照旧生效。
 */
export function preferNativePlayback(stream: string, format?: string): boolean {
  const raw = (format ?? "").toLowerCase();
  if (raw === "hls" || raw.includes("mpegurl")) return false;
  if (raw === "mp4" || raw === "m4v" || raw === "webm" || raw === "mov") return true;
  // 没有 format：从代理 URL 的 `u=` 参数还原上游地址再判后缀
  let upstream = stream;
  try {
    const parsed = new URL(stream);
    if (parsed.pathname === "/p") upstream = parsed.searchParams.get("u") ?? stream;
  } catch {
    /* 相对地址/非法 URL：按原串判 */
  }
  const path = upstream.split("?")[0].split("#")[0].toLowerCase();
  if (path.endsWith(".m3u8")) return false;
  return /\.(mp4|m4v|webm|mov)$/.test(path);
}

/**
 * `hls.state`：1.7.x 的 `Hls` 类型上没有公开 state（只有 `loadingEnabled`），
 * 真正的状态机在内部 `streamController.state`（IDLE/STARTING/PARSING/…）——
 * 直接读运行时属性即可（诊断用途，类型上兜底成 "n/a"）。
 */
function hlsState(h: Hls): string {
  const sc = (h as unknown as { streamController?: { state?: unknown } })
    .streamController;
  return typeof sc?.state === "string" ? sc.state : "n/a";
}

/* ============ 画面亮度（裸 ↑/↓）：纯函数，便于单测 ============ */

/** 默认亮度（持久化在 `flow.settings.brightness`；缺省 / 坏值都回落到这一档） */
export const DEFAULT_BRIGHTNESS = 1;
/** 每按一次的步进（0.1 档） */
export const BRIGHTNESS_STEP = 0.1;
const BRIGHTNESS_MIN = 0.3;
const BRIGHTNESS_MAX = 2;

/**
 * 夹取到 [0.3, 2.0]；NaN（或非 number）兜底回 1.0，
 * ±Infinity 正常夹到上下界（Math.min/max 对 Infinity 有效）。
 */
export function clampBrightness(v: number): number {
  if (typeof v !== "number" || Number.isNaN(v)) return DEFAULT_BRIGHTNESS;
  return Math.min(BRIGHTNESS_MAX, Math.max(BRIGHTNESS_MIN, v));
}

/** OSD 文案（如「亮度 130%」）：先夹取再取整，边界不出现 29.99% 这类碎数 */
export function brightnessLabel(v: number): string {
  return `亮度 ${Math.round(clampBrightness(v) * 100)}%`;
}

/**
 * 一次按键后的新亮度：`current + delta × 0.1`，再夹到 [0.3, 2.0]。
 *
 * **步进必须在这里乘**：`useShortcuts` 传过来的 `delta` 是「档数」（±1），
 * 早前直接把 ±1 加到亮度上 ⇒ 一按就从 1.0 掉到 0.3（下限），手感完全不对。
 * 浮点残留（1.9 + 0.1 = 2.0000000000000004）由 `clampBrightness` + 取整吸收。
 */
export function stepBrightness(current: number, delta: number): number {
  const base = typeof current === "number" && !Number.isNaN(current) ? current : DEFAULT_BRIGHTNESS;
  const steps = typeof delta === "number" && !Number.isNaN(delta) ? delta : 0;
  return clampBrightness(base + steps * BRIGHTNESS_STEP);
}

/** 亮度 OSD 自动消隐时长（ms） */
const BRIGHTNESS_OSD_MS = 800;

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
  /** 画面亮度 ±档（裸 ↑/↓；0.3–2.0 夹取，写回 flow.settings 持久化） */
  brightnessBy: (delta: number) => void;
  /** 弹一条 OSD（复用亮度那条通道：800ms 自动消隐）——宿主翻页提示用 */
  showOsd: (text: string) => void;
  getVideo: () => HTMLVideoElement | null;
  /** 内部全屏态（headless 读不到 document.fullscreenElement，故以内部状态为准） */
  isFullscreen: () => boolean;
  /** 打开分集面板（首页标题行的「选集」链接调用） */
  openEpisodes: () => void;
  /** 关闭分集面板 */
  closeEpisodes: () => void;
  /** 分集面板当前是否打开（QA / 宿主读数） */
  isEpisodesOpen: () => boolean;
};

type Props = {
  /** 候选流地址；空串 = 无可用源（演示占位） */
  stream: string;
  /**
   * 流的封装格式（来自 `pb.streams[0].format`：`hls` / `mp4` …）。
   * **必须传**：mp4 走原生 `<video>`，喂给 hls.js 只会 `manifestLoadTimeOut`
   * （bilibili 的播放地址就是单条 mp4）。缺省时按 URL 猜（见 `preferNative`）。
   */
  streamFormat?: string;
  /** 当前集 urn（进度键：`flow.progress:<urn>`） */
  urn: string;
  /** 当前集标题（播放器可访问名） */
  title: string;
  onEnded?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  /** Alt+← / Backspace：返回上一个播放（宿主返回栈；不传则两键不接管） */
  onPrevPlay?: () => void;
  /**
   * 连续双击 ↑/↓（350ms 窗口内同方向两下）⇒ 换片；判定在 `useShortcuts` 内部
   * （唯一一份）。不传 ⇒ 双击退化为两次单按亮度（不吞键、不报错）。
   */
  onSwitchBy?: (delta: number) => void;
  /** 演示占位（无宿主代理 / 播放出错） */
  demo?: boolean;
  /** 占位文案（错误信息优先） */
  demoHint?: string;
  /**
   * 占位层的自定义动作（P0-2：IPv6 直连的「仍然尝试」）——给就替代「开始播放」，
   * 缺省照旧（fixture 档零变化）。宿主负责状态闸，这里只透传给 VideoSurface。
   */
  demoAction?: { label: string; onClick: () => void };
  /** 媒体致命错误回抛给宿主（宿主据此切回占位） */
  onMediaError?: (msg: string) => void;
  /** 播放位置回抛（舞台底部进度条用） */
  onProgress?: (current: number, duration: number) => void;
  /** 锁定态回抛（宿主据此禁用手势换片） */
  onLockChange?: (locked: boolean) => void;
  /** 字幕轨来源（fixture 字幕变体；缺省 = 源未提供字幕 → CC disabled） */
  subtitles?: PppSubtitle[];
  /**
   * 分集（UI 单 B，全部**可选**）：缺省或 ≤1 集 ⇒ 选集按钮 / 链接 / 面板 / 键位
   * 一概不出现，Search/Library 复用实例行为零变化。
   */
  episodes?: EpisodeOption[];
  /** 当前集下标（面板高亮 + 键盘切集的基准） */
  episodeIndex?: number;
  /** 选中某一集（宿主换 urn；urn 变化照旧触发播放地址重取） */
  onSelectEpisode?: (index: number) => void;
};

/**
 * 播放器 = 视频面（VideoSurface）+ 控制栏（Controls）。
 * 媒体元素、快捷键、全屏与锁定状态都收在这里，宿主只管舞台编排（标题/进度/上下切换）。
 */
const Player = forwardRef<PlayerHandle, Props>(function Player(
  {
    stream,
    streamFormat,
    urn,
    title,
    onEnded,
    onPrev,
    onNext,
    onPrevPlay,
    onSwitchBy,
    demo = false,
    demoHint = "",
    demoAction,
    onMediaError,
    onProgress,
    onLockChange,
    subtitles,
    episodes,
    episodeIndex,
    onSelectEpisode,
  },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  /**
   * 上一次真正交给 hls 的 `<video>` 节点。
   * React 若重建媒体元素（换 key / 条件渲染），hls 会握着一个已脱离文档的旧节点：
   * blob src 还在、`sourceopen` 却再也不来 → MEDIA_ATTACHED 缺位、分片零请求。
   * 跨 effect 比对 + 看门狗兜底都靠它。
   */
  const attachedNodeRef = useRef<HTMLVideoElement | null>(null);

  const [playing, setPlaying] = useState(false);
  const [locked, setLocked] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const fsStateRef = useRef(false);
  const fsRequestedAt = useRef(0);

  // ---- 分集面板（UI 单 B）：开合状态 + 三路入口（控制栏按钮 / 标题行链接 / E 键） ----
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const episodesOpenRef = useRef(false);
  episodesOpenRef.current = episodesOpen;
  /** 手上是否 **>1 集**：按钮、面板、键位共用这一个闸门 */
  const hasEpisodes = (episodes?.length ?? 0) > 1;
  const hasEpisodesRef = useRef(hasEpisodes);
  hasEpisodesRef.current = hasEpisodes;

  const openEpisodes = useCallback(() => {
    if (!hasEpisodesRef.current) return;
    setEpisodesOpen(true);
  }, []);
  const closeEpisodes = useCallback(() => setEpisodesOpen(false), []);
  const toggleEpisodes = useCallback(() => {
    if (!hasEpisodesRef.current) return;
    setEpisodesOpen((o) => !o);
  }, []);

  // ---- 画面亮度（裸 ↑/↓）：步进 0.1、夹在 0.3–2.0；**初值读 settings、改档写回**
  // （亮度是观看习惯：换集 / 换作品 / 重启都沿用，见 state/settings.ts 的 brightness） ----
  const [brightness, setBrightness] = useState(() =>
    clampBrightness(loadSettings().brightness),
  );
  /** 亮度 OSD 文案（800ms 自动消隐）；null = 隐藏 */
  const [osd, setOsd] = useState<string | null>(null);
  const osdTimerRef = useRef(0);
  const brightnessRef = useRef(brightness);

  const showOsd = useCallback((text: string) => {
    setOsd(text);
    window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsd(null), BRIGHTNESS_OSD_MS);
  }, []);

  /** 亮度 ±档：夹取后的下一档写进 state、弹 OSD，并**持久化到 settings**（下次启动沿用） */
  const brightnessBy = useCallback(
    (delta: number) => {
      const next = stepBrightness(brightnessRef.current, delta);
      brightnessRef.current = next;
      setBrightness(next);
      saveSettings({ brightness: next });
      showOsd(brightnessLabel(next));
    },
    [showOsd],
  );

  /**
   * PageUp / PageDown：上一集 / 下一集（**两端夹住、不循环** —— 对齐 HGhub：
   * 最后一集再「下一集」原地不动并给一条 OSD，绝不跳回第 1 集）。
   * 无分集 / 只有一集时是 no-op（键位侧 `hasEpisodes` 已先挡一道，不吞键）。
   * 放在 `showOsd` 之后：边界提示复用同一条 OSD 通道（800ms 自动消隐）。
   */
  const episodeStep = useCallback(
    (delta: number) => {
      if (!episodes || episodes.length <= 1) return;
      const cur = episodeIndex ?? 0;
      const next = stepEpisodeIndex(cur, episodes.length, delta);
      if (next === cur) {
        const hint = edgeHint(cur, episodes.length, delta);
        if (hint) showOsd(hint);
        return;
      }
      onSelectEpisode?.(next);
      setEpisodesOpen(false);
    },
    [episodes, episodeIndex, onSelectEpisode, showOsd],
  );

  // 亮度**不随 urn 重置**（Kevin 口径④）：它是观看习惯，换集 / 换作品 / 重启都沿用
  // （`flow.settings.brightness`）。换片时也不强清 OSD —— 翻页提示（`第 k/n 集` /
  // `▶ 下一部：…`）由宿主经 `showOsd` 弹出，要能活过 urn 变化那一帧。

  // OSD 计时器随卸载清理（否则 800ms 回调打在已卸载组件上）
  useEffect(() => () => window.clearTimeout(osdTimerRef.current), []);

  // 宿主回调走 ref：避免内联箭头导致媒体事件反复重挂
  const cbRef = useRef({ onEnded, onMediaError, onProgress, onPrev, onNext });
  cbRef.current = { onEnded, onMediaError, onProgress, onPrev, onNext };
  const lockCbRef = useRef(onLockChange);
  lockCbRef.current = onLockChange;

  /**
   * 「用户希望正在播」的最新值（hls 挂载与 MANIFEST_PARSED 之间可能隔了好几拍，
   * 闭包里那份 `playing` 会过期）：hls 只在它为 true 时才自动起播，
   * 否则挂上就自动播 = 用户没点「开始播放」也自己动。
   */
  const playingRef = useRef(playing);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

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
    // 已到片尾再点「开始播放」→ 从头重来（否则 ended 后无法再播）
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    if (v.ended || (d > 0 && v.currentTime >= d - 0.05)) {
      try {
        v.currentTime = 0;
      } catch {
        /* 无媒体数据：忽略 */
      }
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

  /**
   * 画面左键：单击 = 播放/暂停、双击 = 全屏（互斥，判定在 `clickGesture`）。
   * 回调一律走 ref：手势实例只建一次，避免每次渲染重建把待定计时器弄丢。
   */
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  /** 画面右键菜单（视口坐标；null = 关闭） */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** 字幕同步偏移（秒，正数 = 字幕晚出现；0 = 交回原生渲染） */
  const [subOffset, setSubOffset] = useState(0);

  /** C / X / Z：档位进 + OSD 回显（倍数以 <video> 为唯一真相，控制栏靠 ratechange 回写） */
  const rateStep = useCallback(
    (step: -1 | 0 | 1) => {
      const v = videoRef.current;
      if (!v) return;
      const next = stepRate(v.playbackRate, step);
      v.playbackRate = next;
      showOsd(`倍速 ${next}×`);
    },
    [showOsd],
  );

  const setRateTo = useCallback(
    (rate: number) => {
      const v = videoRef.current;
      if (!v) return;
      v.playbackRate = rate;
      showOsd(`倍速 ${rate}×`);
    },
    [showOsd],
  );

  /**
   * Esc 的唯一落地口（键位表口径）：
   * **分集面板开着时先关面板、不退全屏**（面板自己的 Esc 监听也关它，两处幂等）；
   * 面板关着才按原样只退全屏（窗口态下什么都不做，更不 preventDefault 给系统）。
   */
  const exitFullscreen = useCallback(() => {
    if (episodesOpenRef.current) {
      setEpisodesOpen(false);
      return;
    }
    if (!fsStateRef.current) return;
    fsRequestedAt.current = Date.now();
    document
      .exitFullscreen()
      .then(() => setFs(false))
      .catch(() => {
        fsRequestedAt.current = 0;
      });
  }, [setFs]);

  /** 截图：Tauri 宿主写 ~/Pictures/LunaBox；浏览器预览退化成下载 */
  const screenshot = useCallback(async () => {
    let invoke: ((cmd: string, args: Record<string, unknown>) => Promise<unknown>) | undefined;
    try {
      const mod = await import("@tauri-apps/api/core");
      invoke = mod.invoke as typeof invoke;
    } catch {
      invoke = undefined;
    }
    const res = await saveScreenshot(videoRef.current, invoke ? { invoke } : undefined);
    showOsd(res.ok ? `截图已保存：${res.where}` : "截图失败：画面还没准备好");
  }, [showOsd]);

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
    onExitFullscreen: exitFullscreen,
    onRateStep: rateStep,
    onBrightnessBy: brightnessBy,
    onSwitchBy,
    hasEpisodes,
    onToggleEpisodes: toggleEpisodes,
    onEpisodeStep: episodeStep,
    onPrevPlay,
  });

  // 画面点击手势（单/双击）：实例只建一次，回调经 ref 取最新值
  const playFnRef = useRef(togglePlay);
  playFnRef.current = togglePlay;
  const fsFnRef = useRef(toggleFullscreen);
  fsFnRef.current = toggleFullscreen;
  const clickRef = useRef<{ click: () => void } | null>(null);
  useEffect(() => {
    const g = createClickGesture({
      onSingle: () => playFnRef.current(),
      onDouble: () => fsFnRef.current(),
      isEnabled: () => !lockedRef.current,
    });
    clickRef.current = g;
    return () => {
      g.dispose();
      clickRef.current = null;
    };
  }, []);

  // 经本地媒体流播放：**只随 `stream` 变**。
  // 早期依赖 [stream, demo, playing] 会在播放态翻转（ended/pause）时销毁 hls →
  // hls.js 卸掉 src 并 load() → 媒体被 emptied（readyState 0、无报错、看起来「放了没反应」）。
  // 装载与播放态解耦：是否自动起播看 playingRef，不再进依赖。
  useEffect(() => {
    if (!stream) {
      // 空流也要留痕：`'' → url → ''` 的身份翻转正是「反复 mount/destroy」的来源
      hlsLog({ ev: "skip", id: ++hlsSeq, state: "n/a", stream });
      return;
    }
    const video = videoRef.current;
    if (!video) {
      // 依赖只有 [stream]：拿不到节点就再也不会重跑 → 必须留痕，否则「静默不播」无从查起
      hlsLog({ ev: "no_video_node", id: ++hlsSeq, state: "n/a", stream });
      return;
    }
    // ---- 单文件流（mp4/webm…）：交给原生媒体栈，绝不喂 hls.js ----
    // hls.js 只读 m3u8；喂 mp4 的结果就是 `manifestLoadError / manifestLoadTimeOut`，
    // 而错误面看起来像「网络问题」，实际是选错了装载器（bilibili 就是单条 mp4）。
    if (preferNativePlayback(stream, streamFormat)) {
      const route = /^http:\/\/127\.0\.0\.1:(\d+)\/p\?/.exec(stream)?.[1];
      hlsLog({ ev: "native", id: ++hlsSeq, state: "n/a", stream, format: streamFormat ?? "(auto)" });
      const onError = () => {
        const code = video.error?.code;
        cbRef.current.onMediaError?.(
          `原生播放失败：code=${code ?? "?"} · 通路=${route ? `代理:${route}` : "直连"} · 流=${stream.slice(0, 120)}`,
        );
      };
      video.addEventListener("error", onError);
      attachedNodeRef.current = video;
      video.src = stream;
      video.load();
      if (playingRef.current) video.play().catch(() => undefined);
      return () => {
        video.removeEventListener("error", onError);
        video.removeAttribute("src");
        try {
          video.load();
        } catch {
          /* 节点已卸载：忽略 */
        }
      };
    }
    if (!Hls.isSupported()) {
      cbRef.current.onMediaError?.(NO_MEDIA_SOURCE_MSG);
      return;
    }
    const hls = new Hls();
    const id = ++hlsSeq;
    /** effect 已卸载：延时回调到点先看它，绝不碰已 destroy 的实例 */
    let destroyed = false;
    /** MEDIA_ATTACHED 是否真的发生过（它 = MediaSource 的 `sourceopen` 到位） */
    let mediaAttached = false;
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) => {
      timers.push(
        window.setTimeout(() => {
          if (!destroyed) fn();
        }, ms),
      );
    };
    const push = (ev: string, extra?: Record<string, unknown>) =>
      hlsLog({
        ev,
        id,
        state: hlsState(hls),
        loading: hls.loadingEnabled,
        stream,
        ...extra,
      });
    const short = (u: unknown) =>
      typeof u === "string" ? u.slice(u.lastIndexOf("/") + 1) : String(u ?? "");
    /**
     * 页面可见性：**Chrome 只有在标签页可见时才会真正启动媒体元素的资源选择**，
     * 于是 MediaSource 的 `sourceopen`（= MEDIA_ATTACHED）在后台标签里被无限推迟——
     * 表现恰是「MEDIA_ATTACHED 缺失 + rs=0 + dur=null + m3u8 200 但 seg 零请求」。
     * 每条日志都带上它，后台档一眼可辨（A/B 见 .qa/hidden_vs_visible.py）。
     */
    const vis = () =>
      typeof document !== "undefined" ? document.visibilityState : "n/a";
    push("create", {
      connected: video.isConnected,
      nodeStable: video === attachedNodeRef.current,
      vis: vis(),
    });
    if (attachedNodeRef.current && attachedNodeRef.current !== video) {
      // React 把 <video> 重建了：hls 会握着已脱离文档的旧节点，attach 等于白做
      push("video_rebuilt", { wasConnected: attachedNodeRef.current.isConnected });
    }

    // ① 关键事件监听**全部先于** `attachMedia()` 注册，顺序在此显式固定。
    //    MEDIA_ATTACHED 是整条链的总闸：hls 只有收到它才会把 streamController 从
    //    STOPPED 推到 IDLE 并开 tick；缺了它就是「m3u8/LEVEL 都在、seg 一个不请求」
    //    （StreamController.doTickIdle 见 `media === null` 直接 return）。
    //    附注：Chrome 的 sourceopen 是异步任务，同一 tick 内 attach 与监听的先后
    //    并不影响能否收到——固定顺序是防后人挪动，不是修丢事件。
    hls.on(Hls.Events.MEDIA_ATTACHED, () => {
      mediaAttached = true;
      push("MEDIA_ATTACHED", { connected: video.isConnected });
    });
    hls.on(Hls.Events.MEDIA_DETACHED, () => push("MEDIA_DETACHED"));
    hls.on(Hls.Events.MANIFEST_PARSED, (_e: unknown, data: unknown) => {
      push("MANIFEST_PARSED", {
        levels: (data as { levels?: unknown[] })?.levels?.length ?? 0,
      });
      // ② 显式 `startLoad()`（幂等）：hls 自己的 auto startLoad 走 MANIFEST_LOADED →
      //    `checkAutostartLoad`，若那一刻 levels 还没就位，startLoad 只会记
      //    `_forceStartLoad` 并停在 STOPPED，之后没人再推它。故延后一拍断言状态：
      //    仍 STOPPED 才补刀（正常路径此时已 IDLE，只留一条断言记录）。
      later(() => {
        const before = hlsState(hls);
        if (before === "STOPPED") {
          push("startLoad_fallback", { before });
          try {
            hls.startLoad();
          } catch {
            /* 实例已销毁：忽略 */
          }
          push("startLoad_fallback_done", {
            state: hlsState(hls),
            loading: hls.loadingEnabled,
          });
        } else {
          push("startLoad_assert", {
            state: before,
            loading: hls.loadingEnabled,
          });
        }
      }, 0);
    });
    hls.on(Hls.Events.LEVEL_LOADED, (_e: unknown, data: unknown) => {
      const d = data as {
        details?: { totalduration?: number; fragments?: unknown[] };
        level?: number;
      };
      push("LEVEL_LOADED", {
        level: d?.level,
        totalduration: d?.details?.totalduration,
        frags: d?.details?.fragments?.length ?? 0,
      });
    });
    hls.on(Hls.Events.FRAG_LOADING, (_e: unknown, data: unknown) =>
      push("FRAG_LOADING", { url: short((data as { frag?: { url?: string } })?.frag?.url) }),
    );
    hls.on(Hls.Events.FRAG_LOADED, (_e: unknown, data: unknown) =>
      push("FRAG_LOADED", { url: short((data as { frag?: { url?: string } })?.frag?.url) }),
    );
    hls.on(Hls.Events.ERROR, (_e: unknown, data: unknown) => {
      const d = data as HlsErr;
      push("ERROR", { type: d.type, details: d.details, fatal: d.fatal });
      if (d.fatal) {
        // 错误信息要能自证：类型 + 细节 + HTTP 状态 + 上游片段，
        // 否则「networkError」既分不清是源不可达、被策略拦，还是代理没通。
        const http = d.response?.code ? `HTTP ${d.response.code}` : "";
        const body = d.response?.text ? d.response.text.slice(0, 80).replace(/\s+/g, " ") : "";
        // 通路：直连 vs 本地代理（带端口）。播不了时第一个要问的就是「到底走没走代理」。
        const m = /^http:\/\/127\.0\.0\.1:(\d+)\/p\?/.exec(String(stream ?? ""));
        const route = m ? `代理:${m[1]}` : "直连";
        // 502/504 是**代理成功连出去但上游没应答**：这不是播放器/代理的问题，
        // 绝大多数情况是该地址只对特定运营商网络开放（IPTV 专网）或已失效。
        const hint =
          d.response?.code === 502
            ? "上游不可达（连接被拒/超时；该地址可能仅限特定运营商网络，或已失效）"
            : d.response?.code === 504
              ? "上游超时"
              : "";
        const parts = [d.type ?? "?", d.details ?? "", http, hint, body, `通路=${route}`].filter(
          Boolean,
        );
        cbRef.current.onMediaError?.(`HLS 播放失败：${parts.join(" · ")}`);
      }
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      // 用户已经点过播放才自动起播；否则等用户按播放
      if (playingRef.current) video.play().catch(() => undefined);
    });

    // ③ attach：先把节点身份写进日志（React 重建 <video> 时 nodeStable/connected 会露馅）
    push("attach", {
      connected: video.isConnected,
      nodeStable: video === attachedNodeRef.current,
      vis: vis(),
    });
    hls.attachMedia(video);
    attachedNodeRef.current = video;
    // attach 后立刻三读（任务硬要求）：节点是否在文档里、hls 是否真握着这个节点、
    // src 是否已是 blob。三读齐 = 「React 换节点 / 监听晚于 attach」两种猜测当场排除。
    push("attach_readings", {
      isConnected: video.isConnected,
      mediaIsVideo: hls.media === video,
      src: String(video.src).slice(0, 64),
      vis: vis(),
    });
    hls.loadSource(stream);

    /**
     * 补救（看门狗与可见性恢复共用）：detach（hls 已握着节点才需要）→ attach
     * `videoRef` 当前节点 → 状态仍 STOPPED 补一次 `startLoad()`（幂等）。
     * 每次补救都再打一遍三读，修复前后各留一份证据。
     */
    const recover = (reason: string) => {
      const target = videoRef.current;
      push(reason, {
        state: hlsState(hls),
        connected: video.isConnected,
        hasTarget: !!target,
        vis: vis(),
      });
      if (!target) return;
      try {
        if (hls.media) hls.detachMedia();
        hls.attachMedia(target);
        attachedNodeRef.current = target;
        push("attach_readings", {
          isConnected: target.isConnected,
          mediaIsVideo: hls.media === target,
          src: String(target.src).slice(0, 64),
          vis: vis(),
        });
        if (hlsState(hls) === "STOPPED") hls.startLoad();
        push("reattach", {
          state: hlsState(hls),
          loading: hls.loadingEnabled,
          connected: target.isConnected,
        });
      } catch (err) {
        push("reattach_error", { msg: String(err) });
      }
    };

    // ④ 可见性恢复：**后台标签页里 Chrome 不启动媒体资源选择**，`sourceopen` 被无限
    //    推迟（= MEDIA_ATTACHED 缺失、seg 零请求），此时 detach/attach 空转只会把还没开
    //    的 MediaSource 再重排一次。故后台只留痕，等标签页可见再补救；先让 300ms 给
    //    Chrome 自己补开 sourceopen（实测可见化后 ~280ms 到），仍没到才由我们接管。
    const onVisibility = () => {
      if (document.visibilityState !== "visible" || destroyed) return;
      later(() => {
        if (destroyed) return;
        if (mediaAttached) {
          const st = hlsState(hls);
          if (st === "STOPPED") {
            push("startLoad_on_visible", { before: st });
            try {
              hls.startLoad();
            } catch {
              /* 实例已销毁：忽略 */
            }
            push("startLoad_on_visible_done", { state: hlsState(hls) });
          } else {
            push("visible_assert", { state: st, loading: hls.loadingEnabled });
          }
          return;
        }
        recover("visibility_recover");
      }, 300);
    };
    document.addEventListener("visibilitychange", onVisibility);

    // ⑤ MEDIA_ATTACHED 看门狗：`sourceopen` 迟迟不来、或 <video> 被 React 重建导致
    //    attach 指向已脱离文档的旧节点时，detach → attach 到 `videoRef` 当前节点，
    //    状态仍 STOPPED 再补一次 `startLoad()`（幂等）。正常路径 MEDIA_ATTACHED 在
    //    attach 后 ~1ms 就到，看门狗到点直接 return —— 对正常播放零影响。
    //    后台标签页例外：那是「还没轮到」而不是「丢了」，留痕后交给 ④。
    later(() => {
      const target = videoRef.current;
      const stale = !video.isConnected || (target != null && target !== video);
      if (mediaAttached && !stale) return;
      if (!mediaAttached && document.visibilityState === "hidden") {
        push("MEDIA_ATTACHED_deferred_hidden", {
          state: hlsState(hls),
          connected: video.isConnected,
          hasTarget: !!target,
          vis: vis(),
        });
        return;
      }
      recover(mediaAttached ? "attach_stale" : "MEDIA_ATTACHED_missing");
    }, 1200);

    return () => {
      destroyed = true;
      timers.forEach((t) => window.clearTimeout(t));
      document.removeEventListener("visibilitychange", onVisibility);
      push("destroy");
      hls.destroy();
    };
  }, [stream, streamFormat]);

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
      brightnessBy,
      showOsd,
      getVideo: () => videoRef.current,
      isFullscreen: () => fsStateRef.current,
      openEpisodes,
      closeEpisodes,
      isEpisodesOpen: () => episodesOpenRef.current,
    }),
    [togglePlay, seekTo, seekBy, hasMedia, brightnessBy, showOsd, openEpisodes, closeEpisodes],
  );

  return (
    <div
      className="player"
      data-testid="player"
      ref={hostRef}
      role="region"
      aria-label={`播放器：${title}`}
      /* QA 读数通道：切集后 urn 变化直接可读（headless 下 aria-label 只有标题） */
      data-urn={urn}
      /* 选集面板打开时把 .player 抬到 .stage-bottom 之上（见 styles.css 同名选择器） */
      data-eps-open={episodesOpen ? "true" : "false"}
    >
      <VideoSurface
        videoRef={videoRef}
        demo={demo}
        demoHint={demoHint}
        demoAction={demoAction}
        playing={playing}
        subtitles={subtitles}
        subtitleOffset={subOffset}
        brightness={brightness}
        onStart={start}
        onSurfaceClick={() => clickRef.current?.click()}
        onSurfaceContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      />
      {/* 亮度 OSD（裸 ↑/↓）：与续播提示同位同样式，800ms 自动消隐；不随画面 filter */}
      {osd && (
        <div className="player-osd" data-testid="player-osd" role="status">
          {osd}
        </div>
      )}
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
        subtitleOffset={subOffset}
        onSubtitleOffset={setSubOffset}
        episodes={episodes}
        episodesOpen={episodesOpen}
        onToggleEpisodes={toggleEpisodes}
      />
      {/* 分集面板：必须在 .player 子树内（元素全屏里只有 .player 可见） */}
      {episodes && episodes.length > 1 && (
        <EpisodePicker
          episodes={episodes}
          open={episodesOpen}
          episodeIndex={episodeIndex ?? 0}
          onSelect={(i) => onSelectEpisode?.(i)}
          onClose={closeEpisodes}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { id: "play", label: playing ? "暂停" : "播放", hint: "Space", onSelect: togglePlay },
            {
              id: "fs",
              label: fullscreen ? "退出全屏" : "全屏",
              hint: "F",
              onSelect: toggleFullscreen,
            },
            {
              id: "mute",
              label: videoRef.current?.muted ? "取消静音" : "静音",
              hint: "M",
              onSelect: toggleMute,
            },
            { sep: true },
            { id: "rate-1", label: "正常速度", hint: "X", onSelect: () => setRateTo(1) },
            { id: "rate-15", label: "1.5 倍速", onSelect: () => setRateTo(1.5) },
            { id: "rate-2", label: "2 倍速", onSelect: () => setRateTo(2) },
            { sep: true },
            { id: "shot", label: "截图", onSelect: () => void screenshot() },
            ...(subOffset
              ? [
                  {
                    id: "sub-reset",
                    label: `字幕同步复位（当前 ${subOffset > 0 ? "+" : ""}${subOffset}s）`,
                    onSelect: () => setSubOffset(0),
                  },
                ]
              : []),
            {
              id: "sub-late",
              label: "字幕延后 0.5 秒",
              hint: "同步",
              onSelect: () => setSubOffset((v) => Math.round((v + 0.5) * 10) / 10),
            },
            {
              id: "sub-early",
              label: "字幕提前 0.5 秒",
              onSelect: () => setSubOffset((v) => Math.round((v - 0.5) * 10) / 10),
            },
          ]}
        />
      )}
    </div>
  );
});

export default Player;
