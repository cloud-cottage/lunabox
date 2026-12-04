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
 * 用途是让「加载失败」能一眼归因到 *哪个码、哪台上游、卡了多久*，而不是只有一句
 * 「加载失败」。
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

/**
 * 失败态一行文案：`CODE · host · Nms · message`（缺哪段就少哪段，分隔符随之收缩）。
 *
 * @param err 页面 catch 到的错误（已过 `uiErrorOf`，`.code` 可用）
 * @param elapsedMs 本次取数耗时（`performance.now()` 差值）
 */
export function failureText(err: unknown, elapsedMs: number): string {
  const parts: string[] = [];
  const code = errorCodeOf(err);
  if (code) parts.push(code);
  const host = upstreamHostOf(err);
  if (host) parts.push(host);
  parts.push(`${Math.max(0, Math.round(elapsedMs))}ms`);
  const message = messageOf(err);
  if (message && !parts.includes(message)) parts.push(message);
  return parts.join(" · ");
}
