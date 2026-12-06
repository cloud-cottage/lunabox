// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { describe, expect, it } from "vitest";
import { preferNativePlayback } from "./Player";

/**
 * 「这条流交给谁播」是 mp4 能播的关键：hls.js 只读 m3u8，
 * 把 bilibili 的单条 mp4 喂进去只会 `manifestLoadTimeOut`（看起来像网络问题）。
 */
describe("preferNativePlayback", () => {
  const proxy = (up: string) => `http://127.0.0.1:58800/p?u=${encodeURIComponent(up)}&t=x`;

  it("显式 format 优先：hls 走 hls.js，mp4/webm 走原生", () => {
    expect(preferNativePlayback(proxy("https://x/a.m3u8"), "hls")).toBe(false);
    expect(preferNativePlayback(proxy("https://x/a.mp4"), "mp4")).toBe(true);
    expect(preferNativePlayback(proxy("https://x/a.webm"), "webm")).toBe(true);
    expect(preferNativePlayback("http://127.0.0.1:1/p?u=a", "application/vnd.apple.mpegurl")).toBe(false);
  });

  it("没有 format 时按上游地址后缀判（代理 URL 里的 u= 要解出来）", () => {
    expect(preferNativePlayback(proxy("https://upos.bilivideo.com/x/1.mp4?e=abc&deadline=1"))).toBe(true);
    expect(preferNativePlayback(proxy("https://cdn/x/index.m3u8?auth_key=1"))).toBe(false);
    // 直连（非代理）同样按后缀
    expect(preferNativePlayback("https://cdn/x/a.mp4")).toBe(true);
    expect(preferNativePlayback("https://cdn/x/a.m3u8")).toBe(false);
  });

  it("认不出后缀时不抢原生（交回原行为：hls.js 支持则用它）", () => {
    expect(preferNativePlayback("https://cdn/x/stream", undefined)).toBe(false);
    expect(preferNativePlayback("", undefined)).toBe(false);
  });
});
