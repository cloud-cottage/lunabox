// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 画面截图（规格：Kevin 2026-12-06「截图」）。
 *
 * 取帧一律走 `<video>` → canvas：播放链路都经本地代理（同源）或 blob，
 * 画布不会被跨源污染，`toDataURL` 可直接出 PNG。
 *
 * 落地顺序：
 *   ① Tauri 宿主：`save_screenshot` 写到 `~/Pictures/LunaBox/`（返回真实路径，可显示）
 *   ② 浏览器预览：退化成 <a download>，不报错
 */

/** 取当前帧的 PNG dataURL；取不到（无帧 / 画布被污染）返回 null */
export function frameDataUrl(video: HTMLVideoElement | null): string | null {
  if (!video) return null;
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  try {
    ctx.drawImage(video, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  } catch {
    // 被判定污染（理论上不会发生：源都是代理同源 / blob）
    return null;
  }
}

/** `data:image/png;base64,xxx` → `xxx`（Rust 侧 base64 解码用） */
export function stripDataUrl(dataUrl: string): string {
  const i = dataUrl.indexOf(",");
  return i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
}

export type SaveResult =
  | { ok: true; where: string }
  | { ok: false; reason: "no-frame" | "write-failed" };

/**
 * 截图并落地。`invoke` 由调用方注入（便于测试与浏览器降级），
 * 不传 ⇒ 直接用 `<a download>`。
 */
export async function saveScreenshot(
  video: HTMLVideoElement | null,
  opts?: { invoke?: (cmd: string, args: Record<string, unknown>) => Promise<unknown> },
): Promise<SaveResult> {
  const dataUrl = frameDataUrl(video);
  if (!dataUrl) return { ok: false, reason: "no-frame" };

  if (opts?.invoke) {
    try {
      const path = await opts.invoke("save_screenshot", { dataB64: stripDataUrl(dataUrl) });
      return { ok: true, where: typeof path === "string" ? path : "~/Pictures/LunaBox" };
    } catch {
      return { ok: false, reason: "write-failed" };
    }
  }

  try {
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `LunaBox-${Date.now()}.png`;
    a.click();
    return { ok: true, where: a.download };
  } catch {
    return { ok: false, reason: "write-failed" };
  }
}
