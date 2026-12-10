// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * **播放候选派生：用备用域名猜同路径地址**（Kevin 2026-12-09 定稿）。
 *
 * 契约前提（ppp 的镜像约定）：一个源声明 `m=` / 文档 `mirrors` 时，镜像域名与主站
 * **路径一一对应** —— 所以 `https://a.example.com/v/1/x.m3u8` 的备用地址就是
 * `https://b.example.com/v/1/x.m3u8`（path 与 query 原样保留）。
 *
 * 设计取舍：
 *  - **只派生、不抢先**：原始候选永远排在前面，派生地址跟在后面；真要试也是主地址失败之后。
 *  - **不改已有字段**：派生项是原 stream 的浅拷贝（headers / 格式 / 码率全继承），只换 origin。
 *  - **同域跳过**：镜像域名与某候选自身同域时不重复派生（否则等于自己重试自己）。
 *  - **只认 http(s)**：blob: / data: / 相对地址一律不派生。
 *
 * 排序不在这里做：调用方拿到候选后统一交给 `orderByHostHealth()`（域名健康度）。
 */
import type { PppStream } from "@ppp0/core";

/** 取 URL 的 origin（`scheme://host[:port]`）；不是绝对 http(s) 地址就返回 null */
export function originOfUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** 取 URL 的 host（含端口）；解析不出来返回空串（与 streamFailover.hostOfUrl 同口径） */
export function hostOfMediaUrl(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return "";
  }
}

/**
 * 把一条媒体地址换到镜像域名上（path + query + hash 原样保留）。
 * 换不了（非 http(s) / 同域 / 解析失败）返回 null。
 */
export function rewriteMediaUrl(raw: string, mirrorBase: string): string | null {
  let u: URL;
  let base: URL;
  try {
    u = new URL(raw);
    base = new URL(mirrorBase);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (base.protocol !== "http:" && base.protocol !== "https:") return null;
  if (u.host.toLowerCase() === base.host.toLowerCase()) return null;
  const path = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${path}${u.pathname}${u.search}${u.hash}`;
}

/**
 * 由原始候选 + 备用域名派生完整候选表。
 *
 * 顺序：`[...原始候选, ...按镜像顺序派生的副本]`，按 url 去重（先出现者胜）。
 * 没有 mirrors 时**原样返回同一个数组实例**（零开销、零行为变化）。
 */
export function deriveMirrorStreams(
  streams: readonly PppStream[],
  mirrors: readonly string[],
): PppStream[] {
  if (streams.length === 0 || mirrors.length === 0) return [...streams];
  const out: PppStream[] = [];
  const seen = new Set<string>();
  for (const stream of streams) {
    const url = stream?.url ?? "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(stream);
  }
  for (const stream of streams) {
    const url = stream?.url ?? "";
    if (!url) continue;
    for (const mirror of mirrors) {
      const alt = rewriteMediaUrl(url, mirror);
      if (!alt || seen.has(alt)) continue;
      seen.add(alt);
      out.push({ ...stream, url: alt });
    }
  }
  return out;
}
