// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 进度条悬停缩略图（规格：Kevin 2026-12-06「缩略图预览」）。
 *
 * 做法：一个**复用的隐藏 `<video>`**（muted、preload=auto），按需 seek 到目标时间，
 * 等 `seeked` 后把帧画进 160×90 canvas 并返回 dataURL；同一秒内的重复请求走缓存。
 *
 * 只对**单文件流**（mp4/webm/mov）开放：
 * HLS 的 `blob:` 地址是这个播放器实例独有的 MediaSource，第二个 video 拿不到；
 * m3u8 地址则需要再起一个 hls 实例，代价远超"悬停预览"。HLS 源只显示时间气泡。
 */

/** 该地址能否做缩略图（blob/m3u8 一律不做） */
export function canThumbnail(src: string | undefined | null): boolean {
  if (!src) return false;
  if (src.startsWith("blob:")) return false;
  if (/\.m3u8(\?|#|$)/i.test(src)) return false;
  return /^https?:/i.test(src);
}

const THUMB_W = 160;
const THUMB_H = 90;
/** 悬停取帧的最小间隔（防止指针抖动把 seek 队列打满） */
export const THUMB_THROTTLE_MS = 90;

type Thumbnailer = {
  /** 取某秒的缩略图（dataURL）；失败/被跳过返回 null */
  frame: (src: string, timeSec: number) => Promise<string | null>;
  dispose: () => void;
};

export function createThumbnailer(): Thumbnailer {
  let video: HTMLVideoElement | null = null;
  let cache = new Map<string, string | null>();
  let lastAt = 0;
  let chain: Promise<unknown> = Promise.resolve();

  const ensureVideo = (src: string): HTMLVideoElement => {
    if (!video) {
      video = document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      video.crossOrigin = "anonymous";
      video.style.position = "fixed";
      video.style.width = "1px";
      video.style.height = "1px";
      video.style.opacity = "0";
      video.style.pointerEvents = "none";
      video.style.left = "-10px";
      video.style.top = "-10px";
      document.body.appendChild(video);
    }
    if (video.src !== src) {
      cache = new Map(); // 换源即失效
      video.src = src;
    }
    return video;
  };

  const seekAndGrab = (v: HTMLVideoElement, timeSec: number): Promise<string | null> =>
    new Promise((resolve) => {
      let done = false;
      const finish = (out: string | null) => {
        if (done) return;
        done = true;
        v.removeEventListener("seeked", onSeeked);
        window.clearTimeout(timer);
        resolve(out);
      };
      const onSeeked = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = THUMB_W;
          canvas.height = THUMB_H;
          const ctx = canvas.getContext("2d");
          if (!ctx) return finish(null);
          ctx.drawImage(v, 0, 0, THUMB_W, THUMB_H);
          finish(canvas.toDataURL("image/jpeg", 0.7));
        } catch {
          finish(null);
        }
      };
      // 800ms 拿不到帧就当失败（坏片 / seek 越界），不阻塞后续预览
      const timer = window.setTimeout(() => finish(null), 800);
      v.addEventListener("seeked", onSeeked);
      try {
        v.currentTime = timeSec;
      } catch {
        finish(null);
      }
    });

  return {
    frame(src, timeSec) {
      if (!canThumbnail(src)) return Promise.resolve(null);
      const now = Date.now();
      if (now - lastAt < THUMB_THROTTLE_MS) return Promise.resolve(null);
      lastAt = now;
      const key = `${src}#${Math.round(timeSec)}`;
      if (cache.has(key)) return Promise.resolve(cache.get(key) ?? null);
      // 串行化：同一个 video 不能并发 seek
      const p = chain.then(async () => {
        if (!video && cache.size > 400) cache.clear();
        const v = ensureVideo(src);
        const out = await seekAndGrab(v, timeSec);
        cache.set(key, out);
        return out;
      });
      chain = p.catch(() => null);
      return p;
    },
    dispose() {
      cache.clear();
      if (video) {
        video.removeAttribute("src");
        video.load();
        video.remove();
        video = null;
      }
    },
  };
}
