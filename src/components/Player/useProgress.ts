import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * 播放进度：媒体事件 → 本地状态 + localStorage 落盘。
 * 进度键：`flow.progress:<urn>`，urn 形如 `ppp://peer/item#ep`。
 */

export const PROGRESS_PREFIX = "flow.progress:";

export function progressKey(urn: string): string {
  return `${PROGRESS_PREFIX}${urn}`;
}

export function readProgress(urn: string): number {
  try {
    const raw = localStorage.getItem(progressKey(urn));
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function writeProgress(urn: string, sec: number): void {
  try {
    if (!Number.isFinite(sec) || sec <= 0) return;
    localStorage.setItem(progressKey(urn), String(Math.floor(sec)));
  } catch {
    /* 存储不可用（隐私模式等）：静默降级，不影响播放 */
  }
}

/** 毫秒级无关的时长展示：mm:ss / h:mm:ss */
export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

type UseProgressOpts = {
  videoRef: RefObject<HTMLVideoElement>;
  /** 当前集 urn（进度键的键名） */
  urn: string;
};
export function useProgress({ videoRef, urn }: UseProgressOpts) {
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  /** 节流：同一 urn 下两次落盘至少间隔 2s */
  const lastSavedRef = useRef(-1);

  const sync = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    setCurrent(v.currentTime);
    const d = v.duration;
    if (Number.isFinite(d) && d > 0) setDuration(d);
    try {
      if (v.buffered.length > 0) setBuffered(v.buffered.end(v.buffered.length - 1));
    } catch {
      /* 无媒体数据时 buffered 读取可能抛错：忽略 */
    }
    if (Math.abs(v.currentTime - lastSavedRef.current) >= 2) {
      lastSavedRef.current = v.currentTime;
      writeProgress(urn, v.currentTime);
    }
  }, [videoRef, urn]);

  useEffect(() => {
    lastSavedRef.current = -1;
    const v = videoRef.current;
    if (!v) return;
    v.addEventListener("timeupdate", sync);
    v.addEventListener("durationchange", sync);
    v.addEventListener("seeked", sync);
    v.addEventListener("progress", sync);
    sync();
    return () => {
      v.removeEventListener("timeupdate", sync);
      v.removeEventListener("durationchange", sync);
      v.removeEventListener("seeked", sync);
      v.removeEventListener("progress", sync);
    };
  }, [videoRef, sync]);

  return { current, duration, buffered, sync };
}
