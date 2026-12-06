// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useRef, useState, type RefObject } from "react";
import { addressKey } from "../../ppp-addr";
import { canWriteProgress } from "../../state/mode";

/**
 * 播放进度：媒体事件 → 本地状态 + localStorage 落盘。
 * 进度键：`flow.progress:<addressIdentity>`（**评级字母不进键**：`ppp://a/…` 与 `ppp://u/…`
 * 看的是同一个进度；契约 §3.3 步骤 5）。旧实现按整串 urn 做键，读取时兼容回退一次。
 * 落盘时机：每 5s（timeupdate 节流）· 暂停时 · 切集时（旧集先存）· 卸载时。
 * 进入同一 urn：有进度 → seek 回 + 一次性提示「已从上次位置继续」（3s 自动消失）；
 * 无进度 → 归零（跨集不沿用上一集时间）。
 */

export const PROGRESS_PREFIX = "flow.progress:";

/** timeupdate 落盘节流（秒） */
const SAVE_INTERVAL_SEC = 5;
/** 续播提示自动消失（ms） */
const RESUME_TOAST_MS = 3000;

export function progressKey(urn: string): string {
  return `${PROGRESS_PREFIX}${addressKey(urn)}`;
}

/** 旧键（整串 urn）：仅用于读取回退，不再写入 */
function legacyProgressKey(urn: string): string {
  return `${PROGRESS_PREFIX}${urn}`;
}

export function readProgress(urn: string): number {
  try {
    const raw = localStorage.getItem(progressKey(urn)) ?? localStorage.getItem(legacyProgressKey(urn));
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
  /** 同一 urn 再次进入时的一次性续播提示（3s 后自动消失） */
  const [resume, setResume] = useState(false);
  /** 节流：同一 urn 下两次落盘至少间隔 5s */
  const lastSavedRef = useRef(-1);

  useEffect(() => {
    lastSavedRef.current = -1;
    const v = videoRef.current;

    // 1) 进入该集：先按 urn 读进度。
    //    续播 seek **必须等 loadedmetadata**：早期 eager seek 会在媒体还没数据时把
    //    currentTime 推到末尾（saved ≥ duration），随后 ended → 播放器销毁媒体 →
    //    readyState 归零且无任何报错（M2 真机复现过的死态）。
    // 无痕 / 放行态：既不留痕也不读旧进度（否则等于泄露上次看到哪）
    const saved = canWriteProgress() ? readProgress(urn) : 0;
    let resumedTarget = 0;
    const applySeek = () => {
      const vv = videoRef.current;
      if (!vv) return;
      const d = Number.isFinite(vv.duration) ? vv.duration : 0;
      // 剩余不足 1s 视为看完 → 从头开始，避免「进片尾即结束」
      const target = saved > 0 && d > 0 && saved >= d - 1 ? 0 : saved;
      try {
        vv.currentTime = Math.max(0, target);
      } catch {
        /* 仍无媒体数据：忽略，交给下一次 loadedmetadata */
      }
      resumedTarget = target;
      setResume(target > 0);
    };

    if (v) {
      if (v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0) {
        applySeek();
      } else {
        v.addEventListener("loadedmetadata", applySeek, { once: true });
      }
    } else {
      setResume(false);
    }

    const toastTimer =
      saved > 0 && v ? window.setTimeout(() => setResume(false), RESUME_TOAST_MS) : 0;

    if (!v) {
      return () => {
        if (toastTimer) window.clearTimeout(toastTimer);
      };
    }
    void resumedTarget;

    // 2) 落盘：force = 暂停/切集/卸载时立即写
    const save = (force: boolean) => {
      if (!canWriteProgress()) return;
      const t = v.currentTime;
      if (!Number.isFinite(t) || t <= 0) return;
      if (!force && Math.abs(t - lastSavedRef.current) < SAVE_INTERVAL_SEC) return;
      lastSavedRef.current = t;
      writeProgress(urn, t);
    };

    const sync = () => {
      setCurrent(v.currentTime);
      const d = v.duration;
      if (Number.isFinite(d) && d > 0) setDuration(d);
      try {
        if (v.buffered.length > 0) setBuffered(v.buffered.end(v.buffered.length - 1));
      } catch {
        /* 无媒体数据时 buffered 读取可能抛错：忽略 */
      }
      save(false);
    };
    const onPause = () => save(true);

    v.addEventListener("timeupdate", sync);
    v.addEventListener("durationchange", sync);
    v.addEventListener("seeked", sync);
    v.addEventListener("progress", sync);
    v.addEventListener("pause", onPause);
    sync();

    return () => {
      if (toastTimer) window.clearTimeout(toastTimer);
      v.removeEventListener("timeupdate", sync);
      v.removeEventListener("durationchange", sync);
      v.removeEventListener("seeked", sync);
      v.removeEventListener("progress", sync);
      v.removeEventListener("pause", onPause);
      // 切集 / 卸载：先把旧集进度写盘，再由下一次 effect 载入新集
      save(true);
    };
  }, [videoRef, urn]);

  return { current, duration, buffered, resume };
}
