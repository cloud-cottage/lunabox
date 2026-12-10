// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * **数据层镜像重试**（Kevin 2026-12-09 的 B 件）。
 *
 * 背景：源站经常整体不可达（`huangguoai.com` / `91porna.com` 这类直接 403 或连不上），
 * 而 ppp 的镜像约定本意就是救这种场景 —— 但此前 `m=` / `mirrors` 只在**导入取清单**时用过，
 * 运行时数据请求（`hg.http.fetch`、runtime 的 `fetchText`）仍直打源站，于是分类页整片空。
 *
 * 做法：在既有 `netFetch()` 外面包一层。**成功路径零开销**（不进循环、不改请求），
 * 只有失败时才用备用域名重试**同一条 path + query**：
 *
 * ```
 *   主域 https://a.example.com/api/videos?page=1   → 失败（连不上 / 403 / 429 / 5xx）
 *   镜像 https://b.example.com/api/videos?page=1   → 成功 ⇒ 直接用它的响应
 * ```
 *
 * 为什么可以「换 u 不换 t」：`src-tauri` 的代理 token 是**会话级**随机串（`proxy_fetch`
 * 只校验 `token == handle.token`），不是对 URL 的签名，所以改写 `?u=` 后代理请求照样通过。
 *
 * 记账：数据层成功/失败一并写进 `sourceHealth`，identity 用 `data|<peerId>` 与播放层分开，
 * 这样数据域也会按阶梯退避（下一次优先试没在退避里的域名）。
 */
import { appLog } from "../state/appLog";
import { healthFor, recordHealth } from "../state/sourceHealth";

/**
 * 该状态码值得换镜像重试：**403**（源站常见的人机/地域拦截，镜像往往不受限）
 * + 超时/限流/服务端错。4xx 里的 400/401/404/410/422 一律不重试 —— 换个域名也是同样的语义错误。
 */
const RETRY_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

/** 数据层健康账本的 identity 前缀（与播放层的 `<urn>|<host>` 天然不撞） */
export function dataHealthIdentity(peerId: string): string {
  return `data|${peerId || "runtime"}`;
}

/** 该响应是否值得换镜像再试一次 */
export function retryableStatus(status: number): boolean {
  return RETRY_STATUS.has(status);
}

/** 请求地址的两种形态：直连（`https://…`）或本机代理（`http://127.0.0.1:<port>/p?u=…&t=…`） */
export type RequestShape = {
  /** 真正的上游地址（代理形态取 `u=`，直连形态就是自身） */
  upstream: string;
  /** 是否走本机代理 */
  proxied: boolean;
};

/** 拆出请求形态；解析不出来返回 null（调用方原样发） */
export function requestShapeOf(raw: string): RequestShape | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const proxied = isProxyRequest(u);
  const upstream = proxied ? (u.searchParams.get("u") ?? "") : raw;
  if (!upstream) return null;
  if (!/^https?:\/\//i.test(upstream)) return null;
  return { upstream, proxied };
}

function isProxyRequest(u: URL): boolean {
  return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.pathname === "/p";
}

/**
 * 把请求地址换到镜像域名，**保持原有形态**（原来是代理请求，换完还是代理请求，
 * `t=` 原样带着；原来是直连就直连）。
 *
 * 换不了（解析失败 / 同域 / 非 http(s)）返回 null。
 */
export function rewriteRequest(raw: string, mirrorBase: string): string | null {
  const shape = requestShapeOf(raw);
  if (!shape) return null;
  let up: URL;
  let base: URL;
  try {
    up = new URL(shape.upstream);
    base = new URL(mirrorBase);
  } catch {
    return null;
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") return null;
  if (up.host.toLowerCase() === base.host.toLowerCase()) return null;
  const mirrored = `${base.origin}${base.pathname.replace(/\/+$/, "")}${up.pathname}${up.search}`;
  if (!shape.proxied) return mirrored;
  try {
    const outer = new URL(raw);
    outer.searchParams.set("u", mirrored);
    return outer.toString();
  } catch {
    return null;
  }
}

type FetchLike = typeof fetch;

/**
 * 给一个 fetch 实现套上「失败换镜像」。
 *
 * @param base     底层 fetch（通常是 `netFetch()`）
 * @param mirrors  备用域名（全量 base URL）；**每次请求时现取**，源换了镜像不用重建 peer
 * @param peerId   仅用于健康账本 identity（`data|<peerId>`）
 */
export function mirrorFetch(
  base: FetchLike,
  mirrors: () => string[],
  peerId = "",
): FetchLike {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : ((input as Request)?.url ?? "");

    let firstError: unknown = null;
    let firstResponse: Response | null = null;
    try {
      const response = await base(input as RequestInfo, init);
      if (response.ok || !retryableStatus(response.status)) return response;
      firstResponse = response;
    } catch (error) {
      firstError = error;
    }

    const pool = mirrors();
    if (pool.length === 0) {
      if (firstResponse) return firstResponse;
      throw firstError ?? new TypeError(`请求失败：${raw}`);
    }

    const shape = requestShapeOf(raw);
    const identity = dataHealthIdentity(peerId);
    const health = healthFor(identity);
    const primaryHost = shape ? safeHost(shape.upstream) : "";
    if (primaryHost) recordHealth(identity, primaryHost, false);
    logLine(
      `[mirror] 主域失败 ${primaryHost || raw.slice(0, 48)}${firstResponse ? ` (${firstResponse.status})` : ""} → 试 ${pool.length} 个镜像`,
    );

    // 没在退避里的镜像先试（同域跳过由 rewriteRequest 负责）
    const ordered = [...pool].sort((a, b) => backoffRank(health, a) - backoffRank(health, b));
    for (const mirror of ordered) {
      const alt = rewriteRequest(raw, mirror);
      if (!alt) continue;
      const mirrorHost = safeHost(mirror);
      try {
        const response = await base(alt as RequestInfo, init);
        if (response.ok) {
          if (mirrorHost) recordHealth(identity, mirrorHost, true);
          logLine(`[mirror] 命中 ${mirrorHost} · ${shape ? shape.upstream.slice(0, 96) : ""}`);
          return response;
        }
        if (!retryableStatus(response.status)) return response; // 4xx 语义错误：镜像也不会有
        if (mirrorHost) recordHealth(identity, mirrorHost, false);
        logLine(`[mirror] ${mirrorHost} 失败 ${response.status}`);
      } catch (error) {
        if (mirrorHost) recordHealth(identity, mirrorHost, false);
        logLine(`[mirror] ${mirrorHost} 失败 ${messageOf(error)}`);
      }
    }

    if (firstResponse) return firstResponse;
    throw firstError ?? new TypeError(`请求失败：${raw}`);
  }) as FetchLike;
}

/** 退避中的域名排后面（不删，等它过期自然回来） */
function backoffRank(
  health: Record<string, { backoffUntil?: number } | undefined>,
  mirrorBase: string,
): number {
  const host = safeHost(mirrorBase);
  if (!host) return 1;
  return (health[host]?.backoffUntil ?? 0) > Date.now() ? 1 : 0;
}

function safeHost(raw: string): string {
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return "";
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 120);
  return String(error).slice(0, 120);
}

/**
 * 留痕：控制台 + 宿主日志文件（`[net]` 那条链路是 runtimeProvider 的 netFetch，
 * 这里只补镜像决策那几行，避免把成功请求也写进去）。
 */
function logLine(line: string): void {
  appLog(line);
}
