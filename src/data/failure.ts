// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 取数失败的**可归因文案**（Category 卡片 / Home 舞台 / Search 分栏同一口径）：
 *
 *   `错误码(e.code) · 上游 host（能拿到就给）· 耗时 Nms · message`
 *
 * - **错误码**：数据层 `uiErrorOf()` 把 `PppError.code` 映射到 `Error.code`，这里原样读；
 *   拿不到（普通 `TypeError` / `AbortError`）就省略这一段，绝不编造。
 * - **上游 host**：只从错误对象链（`message` / `detail` / `cause.message`）里出现过的
 *   `http(s)://host` 提取 —— 拿不到就省略（例如上游只回了反爬 HTML、正文里没有地址）。
 * - **耗时**：由页面在发起请求前 `performance.now()` 记起点、失败时算差值传进来。
 *
 * P0-1（**错误码 → 提示 + 动作**，表 `FAILURE_ADVICE`，只在本文件里，不散落到页面）：
 * 命中表的码把「人话主文案」顶到最前 —— `主文案 · CODE · Nms · message`；
 * 没命中的码**逐字保持**上面的原格式。占位符 `{host}` / `{sec}` 取不到就整段省略，
 * **绝不编造秒数**（ppp 侧 `retryAfterMs` / `upstreamCode` 尚未下发，CR-1，不等它）。
 *
 * P0-2（播放地址可达性）：`unreachableStreamHost()` / `isIpv6DirectStream()` 只产出
 * 文案与「发不发请求」的判定，**不碰代理出口策略、不碰 `&r=`**。
 *
 * 用途是让「加载失败」能一眼归因到 *哪个码、哪台上游、卡了多久*，并且**看得懂、
 * 知道下一步做什么**，而不是只有一句「加载失败」。
 */

/** 错误消息（与页面既有 `messageOf` 同口径：Error.message 优先，否则 String()） */
function messageOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

/** `e.code`（数据层映射过的 PppError 码）；没有就 undefined */
export function errorCodeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && code ? code : undefined;
}

/**
 * 上游 host：在 `message` / `detail` / `cause.message`（各向下 3 层）里找第一个
 * `https?://host`；找不到返回 undefined（「能拿到就给」）。
 */
export function upstreamHostOf(err: unknown): string | undefined {
  const texts: string[] = [];
  let cursor: unknown = err;
  for (let depth = 0; cursor && depth < 4; depth++) {
    if (typeof cursor !== "object") break;
    const record = cursor as { message?: unknown; detail?: unknown; cause?: unknown };
    if (typeof record.message === "string") texts.push(record.message);
    if (typeof record.detail === "string") texts.push(record.detail);
    cursor = record.cause;
  }
  for (const text of texts) {
    const match = /https?:\/\/([^/\s?#]+)/i.exec(text);
    if (match) return match[1];
  }
  return undefined;
}

/* ---------------- P0-1：错误码 → 提示 + 动作 映射表 ---------------- */

/** 失败态旁要给的动作（目前只有「立即重试（清熔断）」一种） */
export type FailureAction = "retryNow";

export type FailureAdvice = {
  /**
   * 人话主文案。`{host}` = 上游 host（取不到就整段省掉）；
   * `{sec}` = 熔断冷却秒（取不到就整段省掉，**不编造**）。
   */
  message: string;
  /** 该码对应的动作；`retryNow` = 失败态旁渲染「立即重试（清熔断）」并禁用重复点击 */
  action?: FailureAction;
};

/**
 * 错误码 → 提示 + 动作。**只这张表**，页面只读 `adviceOf()` / `failureText()`。
 *
 * - `RATE_LIMITED`（含上游 `-352` 风控，插件已映射成该码）：限流类，可清熔断后重试；
 * - `CIRCUIT_OPEN`：现行 ppp 熔断对外是 `UPSTREAM_ERROR` + `cause.circuitOpen = true`
 *   （私有码 `CIRCUIT_OPEN` 已废弃，但老路径可能还在抛）—— 两种都按本行走，见 `circuitKeyOf`；
 * - `UPSTREAM_CHANGED` / `AUTH_REQUIRED`：只解释原因，**不给重试**（重试也没用）；
 * - `TIMEOUT` / `NETWORK`：网络不可达，host 能拿到就带上。
 */
export const FAILURE_ADVICE: Record<string, FailureAdvice> = {
  RATE_LIMITED: { message: "上游风控限流，稍后自动恢复", action: "retryNow" },
  CIRCUIT_OPEN: {
    message: "已暂停请求，避免继续触发上游风控{sec}",
    action: "retryNow",
  },
  UPSTREAM_CHANGED: { message: "上游接口已变化，该源需要更新" },
  AUTH_REQUIRED: { message: "该内容需要登录 / 会员" },
  TIMEOUT: { message: "网络不可达{host}" },
  NETWORK: { message: "网络不可达{host}" },
};

/** 熔断在现行 ppp 里的两种形态：私有码 `CIRCUIT_OPEN`，或 `UPSTREAM_ERROR` + cause 标记。 */
function circuitKeyOf(err: unknown): string | undefined {
  const code = errorCodeOf(err);
  if (code === "CIRCUIT_OPEN") return "CIRCUIT_OPEN";
  if (code !== "UPSTREAM_ERROR") return undefined;
  let cursor: unknown = err;
  for (let depth = 0; cursor && depth < 4; depth++) {
    if (typeof cursor !== "object") break;
    const record = cursor as { cause?: unknown; circuitOpen?: unknown };
    if (record.circuitOpen === true) return "CIRCUIT_OPEN";
    cursor = record.cause;
  }
  return undefined;
}

/** 传给 `adviceOf` / `failureText` 的可选上下文 */
export type AdviceContext = {
  /**
   * 熔断的「下次允许时间」时间戳（ms epoch，取自 `breakerSnapshot().retryAt`）。
   * 拿不到（fixture 档 / 还没建过熔断 / peer 不明）传 null、undefined —— 文案里就不写秒数。
   */
  retryAt?: number | null;
};

/** 冷却剩余秒：`retryAt - now`；取不到、已到期 → null（**不写 Ns**） */
function cooldownSec(retryAt: number | null | undefined): number | null {
  if (typeof retryAt !== "number" || !Number.isFinite(retryAt)) return null;
  const ms = retryAt - Date.now();
  return ms > 0 ? Math.max(1, Math.ceil(ms / 1000)) : null;
}

/**
 * 错误码 → 提示 + 动作（表驱动；未命中返回 undefined = 走原样归因行）。
 *
 * @param err 页面 catch 到的错误（已过 `uiErrorOf`，`.code` / `.cause` 可用）
 * @param ctx 可选：熔断冷却时间戳（只有熔断行会用到）
 */
export function adviceOf(err: unknown, ctx?: AdviceContext): FailureAdvice | undefined {
  const key = circuitKeyOf(err) ?? errorCodeOf(err);
  if (!key) return undefined;
  const hit = FAILURE_ADVICE[key];
  if (!hit) return undefined;
  let message = hit.message;
  if (message.includes("{host}")) {
    const host = upstreamHostOf(err);
    message = message.replace("{host}", host ? `：${host}` : "");
  }
  if (message.includes("{sec}")) {
    const sec = cooldownSec(ctx?.retryAt);
    message = message.replace("{sec}", sec === null ? "" : `，${sec}s 后可试`);
  }
  return hit.action ? { ...hit, message } : { message };
}

/**
 * 这次失败要不要给「立即重试（清熔断）」入口 —— **只有限流与熔断两类**。
 * 其它码（含 `UPSTREAM_CHANGED` / `AUTH_REQUIRED`）一律 false。
 */
export function isRetryNow(err: unknown): boolean {
  return adviceOf(err)?.action === "retryNow";
}

/**
 * 失败态一行文案：
 *
 * - **命中 `FAILURE_ADVICE`**：`主文案 · CODE · Nms · message`（人话在最前，
 *   错误码与耗时留着便于排查/QA grep；host 已在主文案里的就不再重复）；
 * - **其它码**：逐字保持 `CODE · host · Nms · message`（缺哪段就少哪段，分隔符随之收缩）。
 *
 * @param err 页面 catch 到的错误（已过 `uiErrorOf`，`.code` 可用）
 * @param elapsedMs 本次取数耗时（`performance.now()` 差值）
 * @param ctx 可选：熔断冷却时间戳（只有熔断行会用到）
 */
export function failureText(err: unknown, elapsedMs: number, ctx?: AdviceContext): string {
  const ms = `${Math.max(0, Math.round(elapsedMs))}ms`;
  const advice = adviceOf(err, ctx);
  const parts: string[] = [];
  if (advice) {
    // 人话在前（用户先看懂），后面仍带错误码与耗时（可归因不打折）
    parts.push(advice.message);
    const code = errorCodeOf(err);
    if (code) parts.push(code);
    parts.push(ms);
    const message = messageOf(err);
    if (message && !advice.message.includes(message)) parts.push(message);
    return parts.join(" · ");
  }
  const code = errorCodeOf(err);
  if (code) parts.push(code);
  const host = upstreamHostOf(err);
  if (host) parts.push(host);
  parts.push(ms);
  const message = messageOf(err);
  if (message && !parts.includes(message)) parts.push(message);
  return parts.join(" · ");
}

/* ---------------- P0-2：播放地址可达性（只出文案与判定，不改请求策略） ---------------- */

/** URL 的 host（小写；IPv6 带方括号，如 `[::1]`）；解析不了返回 undefined */
function urlHost(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** 去掉 IPv6 方括号；不是字面量 IP 返回 undefined */
function ipLiteral(host: string): string | undefined {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return isIpLiteral(bare) ? bare : undefined;
}

/** 是否长得像一个 IP 字面量（v4 点分 / v6 冒号，含 v4-mapped） */
function isIpLiteral(s: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return true;
  return s.includes(":") && /^[0-9a-f:.]+$/i.test(s);
}

/** IPv4 逐段判定（回环 / 私网 / 链路本地 / 0.0.0.0/8） */
function v4Unreachable(o: number[]): boolean {
  return (
    o[0] === 127 || // 127/8 回环
    o[0] === 0 || // 0.0.0.0/8
    o[0] === 10 || // 10/8 私网
    (o[0] === 172 && (o[1] & 0xf0) === 16) || // 172.16/12 私网
    (o[0] === 192 && o[1] === 168) || // 192.168/16 私网
    (o[0] === 169 && o[1] === 254) // 169.254/16 链路本地
  );
}

/** IPv6 段判定（回环 / ULA fc00::/7 / 链路本地 fe80::/10 / v4-mapped 内嵌 v4） */
function v6Unreachable(bare: string): boolean {
  const lower = bare.toLowerCase();
  if (lower === "::1" || lower === "::") return true; // 回环 / 未指定
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (mapped) {
    const o = mapped[1].split(".").map(Number);
    return o.length === 4 && v4Unreachable(o);
  }
  const head = lower.split(":")[0] ?? "";
  const headVal = parseInt(head || "0", 16);
  if (Number.isNaN(headVal)) return false;
  if ((headVal & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((headVal & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  return false;
}

/**
 * **真·不可达**的播放地址 host：回环（127/8、`::1`、`localhost`）、私网
 * （10/8、172.16/12、192.168/16）、链路本地（169.254/16、fe80::/10）、
 * IPv6 ULA（fc00::/7）、0.0.0.0/8。
 *
 * 命中 ⇒ 失败面写「播放地址在你的网络不可达（host）」，**不发请求、不自动重试**
 * （地址压根不交给播放器，也就没有重试可言）。
 *
 * 反例：IPv6 **全局单播**（含 `[2409:…]` 运营商地址）**不在**此列 —— 有 IPv6 的用户
 * 是能播的，那条走 `isIpv6DirectStream()` 的「可能」级提示。
 *
 * @returns 不可达的 host；可达 / 解析不了返回 undefined
 */
export function unreachableStreamHost(raw: string | undefined | null): string | undefined {
  const host = urlHost(raw);
  if (!host) return undefined;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return host;
  }
  const ip = ipLiteral(host);
  if (!ip) return undefined; // 普通域名：不在本判定范围（交给网络本身）
  if (ip.includes(".")) {
    const o = ip.split(".").map(Number);
    return o.length === 4 && o.every((n) => n <= 255) && v4Unreachable(o) ? host : undefined;
  }
  return v6Unreachable(ip) ? host : undefined;
}

/**
 * **IPv6 直连**（全局单播，含 `[2409:…]` 运营商地址）：**不断言不可达**，
 * 只给「可能」级提示 + 「仍然尝试」按钮（文案见 `IPV6_DIRECT_HINT`）。
 * 判定 = 是 IPv6 字面量 且 不在 `unreachableStreamHost()` 名单里。
 */
export function isIpv6DirectStream(raw: string | undefined | null): boolean {
  const host = urlHost(raw);
  if (!host) return false;
  const ip = ipLiteral(host);
  if (!ip || !ip.includes(":")) return false;
  return unreachableStreamHost(raw) === undefined;
}

/**
 * IPv6 直连的可达性提示。
 *
 * 措辞口径（Kevin 定稿）：**直接说清是「运营商专网 + 无路由」**，不要写成
 * 「可能仅限移动网络」那种猜法 —— 实测 fanmingming 的地址是移动 IPTV 专网，
 * 跨运营商是 `No route to host`（连超时都不是）。
 *
 * 能认出运营商前缀时（2409 移动 / 2408 联通 / 240e 电信）就带上名字，
 * 认不出时不硬写「移动」，只说「运营商专网」。
 */
const V6_CARRIER: Record<string, string> = {
  "2409": "中国移动",
  "2408": "中国联通",
  "240e": "中国电信",
};

/** 从播放地址的 IPv6 字面量判运营商专网；认不出返回 null */
export function carrierOfStream(raw: string | undefined | null): string | null {
  const host = urlHost(raw);
  if (!host) return null;
  const ip = ipLiteral(host);
  if (!ip || !ip.includes(":")) return null;
  const head = ip.split(":")[0].toLowerCase();
  return V6_CARRIER[head] ?? null;
}

/** 起播前 / 失败后的统一提示（带运营商名，认不出就只说运营商专网） */
export function ipv6DirectHint(raw?: string | undefined | null): string {
  const carrier = carrierOfStream(raw);
  return carrier
    ? `该地址属于运营商专网（${carrier} IPTV），当前网络无路由可达`
    : "该地址属于运营商专网（各运营商 IPTV），当前网络无路由可达";
}

/** 兼容旧调用点的常量（不带运营商信息） */
export const IPV6_DIRECT_HINT = ipv6DirectHint(null);

/** IPv6 直连首次播放失败后的补句（同样直说「专网 / 无路由」） */
export const IPV6_DIRECT_FAIL_HINT = ipv6DirectHint(null);

/** 真·不可达的失败面文案（P0-2） */
export function unreachableStreamText(host: string): string {
  return `播放地址在你的网络不可达（${host}）`;
}
