// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * runtime 适配器 —— `src/data/index.ts` 的 **runtime 分支**实现。
 *
 * 职责：
 *  1. `createRuntime()`：`new PppRuntime()` + 用 `parseStaticDoc` / `createStaticPeer`
 *     把自造 L0 夹具 `e2e-src/l0-demo.json` 注册成 peer（peerId 固定 `demo-l0`）；
 *     `getRuntime()` 是懒初始化单例，Promise 缓存，重复调用只初始化一次。
 *  2. 导出与 fixture 门面**同名同签名**的 UI 函数（`fetchCategoryGrid` / `fetchSearch` /
 *     `fetchCategories` / `fetchStage` / `getDetail` / `getPlayback` …）与 runtime 形状的
 *     `sections / listSection / categories / catalog / search / getDetail / getPlayback`，
 *     内部一律调 `@ppp0/runtime`，再用本文件的转换函数映射成 UI 现有数据结构。
 *  3. 错误面：`toUiError` 把 runtime 的 `PppError` 映射成 UI 现有的 `Error` 形状；
 *     **`CANCELLED` / `TIMEOUT` 原样上抛**（同一对象、code 与 cause 都不动），
 *     其余错误保留 `cause`（熔断的 `cause.circuitOpen` 因此不丢）。
 *
 * 同步只读面（`BROWSE_PEERS` / `BROWSE_CATEGORIES` / `doc*` 常量）取自**同一份
 * `l0-demo.json`** —— 它正是 `createStaticPeer` 注册进 runtime 的那份文档；
 * 一切异步能力（home / catalog / search / detail / playback）都真跑 `PppRuntime`。
 *
 * 红线：本文件不含任何真实站点 / 真实剧集 / 真实直链；夹具里的播放地址是
 * `http://127.0.0.1:5316/demo.m3u8` 本地占位（仅夹具，浏览器内无 Tauri 代理时
 * 预期「加载失败但 URL 正确」）。
 *
 * L1 脚本档（hpp / ppp 插件）：
 *  - `registerHppPeer(id, sourceText)` 走 `@ppp0/hpp-bridge` 的 `createHppPeer`
 *    （loader → sandbox → PeerAdapter → `runtime.registerPeer`），与 L0 peer 共存；
 *  - 首页分区 / 分类 / 搜索在 runtime 分支改为**跨源聚合**（每个已启用 peer 各取一次再合并），
 *    详情 / 播放仍严格按 urn 绑定 peer（`ppp://<评级字母>/<peerId>/<itemId>`，v1.0 形态）；
 *  - 源码落盘 `flow.hppSources`，`createRuntime()` 启动时按源注册表的启停状态恢复；
 *  - 本文件**不 import `src/state/sources`**（那边反向 import 了 `src/data`，会成环），
 *    需要注册表状态时直接读 localStorage 同名键。
 */
import { entryUri } from "../ppp-addr";
import { invoke } from "@tauri-apps/api/core";
import {
  PppError,
  isControlError,
  isPppError,
  normalizeItem,
  normalizePlaylists,
  type PppCategory,
  type PppDetail,
  type PppImage,
  type PppItem,
  type PppPage,
  type PppPlayback,
  type PppSection,
  type PppStream,
  type PeerAdapter,
  type RiskLevel,
} from "@ppp0/core";
import {
  PppRuntime,
  createStaticPeer,
  parseStaticDoc,
  type BreakerState,
  type StaticDocLike,
  type StaticPeer,
} from "@ppp0/runtime";
import {
  createHppPeer,
  createLocalStorageBackend,
  type HgStorageBackend,
  type HppPeer,
  type ProxyBase,
} from "@ppp0/hpp-bridge";
import l0Demo from "../../e2e-src/l0-demo.json";
import { FIXTURES } from "../flags";
import type {
  BrowseCategory,
  BrowseItem,
  BrowsePeer,
  CategoryIcon,
  FetchOpts,
  GridPage,
  GridQuery,
  SortKey,
} from "../fixtures/browse";
import type { StageItem } from "../fixtures/ppp-view";
import { loadSettings } from "../state/settings";
import { mirrorFetch } from "./mirrorFetch";
import {
  DETAIL_TTL_MS,
  LIST_TTL_MS,
  cachedFetch,
  categoriesKey,
  categoryKey,
  detailKey,
  invalidateAll,
  sectionKey,
  stageKey,
} from "./listCache";

/* ---------------- 自造 L0 夹具文档（同一份，既注册进 runtime 也供同步只读面） ---------------- */

type L0Category = {
  id: string;
  label?: string;
  name?: string;
  desc?: string;
  icon?: string;
  subs?: string[];
  sorts?: { id: string; label: string }[];
};

type L0Item = {
  id: string | number;
  type?: string;
  title?: string;
  description?: string;
  tags?: string[];
  score?: number;
  categoryId?: string;
  sub?: string;
  addedAt?: number;
  hot?: number;
  stats?: { plays?: number; likes?: number };
  author?: { id?: string; name?: string };
  status?: string;
  episodeCount?: number;
  totalEpisodes?: number;
  entryEpisodeId?: string;
  playlists?: unknown[];
  [key: string]: unknown;
};

type L0Doc = {
  ppp?: string;
  note?: string;
  peer: { id: string; name: string; riskLevel?: string; contentType?: string };
  categories?: L0Category[];
  items: L0Item[];
  next?: string | null;
};

/**
 * 自造 L0 夹具文档：**只在 `FIXTURES=true`（QA 档）存在**。
 * 生产档是一份空文档（无分类、无条目）—— 既不注册演示 peer，
 * 同步只读面（`docSections` / `docStageItems` / …）也自然全空，
 * 顺带把夹具里的本地占位地址整段摇出产物。
 */
const EMPTY_DOC: L0Doc = { peer: { id: "", name: "" }, items: [] };

const DOC: L0Doc = FIXTURES ? (l0Demo as unknown as L0Doc) : EMPTY_DOC;

/** 固定 peerId（验收口径：`demo-l0`）；生产档为空串（没有内置 peer） */
export const RUNTIME_PEER_ID: string = DOC.peer.id;
export const RUNTIME_PEER_NAME: string = DOC.peer.name;

/** 文档地址：dev server 同源（不 fetch，仅作 `createStaticPeer` 的 base / endpoint） */
function docUrl(): string {
  try {
    if (typeof location !== "undefined" && location.origin) {
      return new URL("/e2e-src/l0-demo.json", location.origin).href;
    }
  } catch {
    /* 非浏览器环境（vitest/node）→ 回落到字面量 */
  }
  // 非浏览器环境且非 QA 档：没有夹具文档可言，给空串（生产产物里不留夹具地址）
  return FIXTURES ? "http://127.0.0.1:5316/e2e-src/l0-demo.json" : "";
}

/** 每分类条目数与横滑预览条数（与 fixture 门面同一口径） */
const PAGE_SIZE = 10;
const PREVIEW_COUNT = 12;
const MAX_PAGES = 50;

/** L0 文档里 UI 才需要、而 PPP 视图不带的字段（分类 / 子分类 / 排序键 / 播放地址） */
type ItemMeta = {
  categoryId: string;
  sub: string;
  streamUrl: string;
  addedAt: number;
  hot: number;
};

const ITEM_META = new Map<string, ItemMeta>();

function firstStreamUrl(raw: L0Item): string {
  const playlists = Array.isArray(raw.playlists) ? raw.playlists : [];
  for (const pl of playlists) {
    if (!pl || typeof pl !== "object") continue;
    const eps = (pl as { episodes?: unknown }).episodes;
    if (!Array.isArray(eps)) continue;
    for (const ep of eps) {
      if (!ep || typeof ep !== "object") continue;
      const urls = (ep as { urls?: unknown }).urls;
      if (!Array.isArray(urls)) continue;
      for (const u of urls) {
        const url =
          typeof u === "string"
            ? u
            : u && typeof u === "object" && typeof (u as { url?: unknown }).url === "string"
              ? ((u as { url: string }).url)
              : "";
        if (url) return url;
      }
    }
  }
  return "";
}

for (const raw of DOC.items) {
  ITEM_META.set(String(raw.id), {
    categoryId: typeof raw.categoryId === "string" ? raw.categoryId : "",
    sub: typeof raw.sub === "string" ? raw.sub : "全部",
    streamUrl: firstStreamUrl(raw),
    addedAt: typeof raw.addedAt === "number" ? raw.addedAt : 0,
    hot: typeof raw.hot === "number" ? raw.hot : 0,
  });
}

function metaOf(itemId: string): ItemMeta {
  return (
    ITEM_META.get(itemId) ?? { categoryId: "", sub: "全部", streamUrl: "", addedAt: 0, hot: 0 }
  );
}

/* ---------------- 转换函数（UI 现有数据结构 ↔ PPP 视图；单测覆盖） ---------------- */

const FALLBACK_ICON: CategoryIcon = "doc";

/** 运行时分类（`PppCategory` + L0 文档附加字段）→ 分类页 `BrowseCategory` */
export function toBrowseCategory(cat: PppCategory): BrowseCategory {
  const raw = cat as PppCategory & L0Category;
  const icon = raw.icon;
  const subs = Array.isArray(raw.subs) && raw.subs.length > 0 ? raw.subs : ["全部"];
  return {
    id: cat.id,
    name: raw.name ?? cat.label ?? cat.id,
    desc: raw.desc ?? "",
    icon:
      icon === "tv" || icon === "film" || icon === "short" || icon === "doc"
        ? (icon as CategoryIcon)
        : FALLBACK_ICON,
    subs,
  };
}

/** PPP 视图条目 → 分类 / 搜索网格的 `BrowseItem`（分类与排序键取自 L0 文档元数据） */
export function toBrowseItem(item: PppItem): BrowseItem {
  const meta = metaOf(item.id);
  return {
    id: item.id,
    peerId: item.peerId,
    categoryId: meta.categoryId,
    sub: meta.sub,
    title: item.title,
    type: item.type,
    riskLevel: item.riskLevel,
    // M2d：把原始封面（含 AES-CBC transform）透传给 UI，展示前经门面 resolveCover 解密
    coverImage: item.cover,
    author: item.author?.name,
    playCount: item.stats?.plays,
    likeCount: item.stats?.likes,
    streamUrl: meta.streamUrl,
    addedAt: meta.addedAt,
    hot: meta.hot,
  };
}

/** PPP 视图条目 → 首页舞台 `StageItem`（播放地址由 `getPlayback` 之后回填） */
export function toStageItem(item: PppItem): StageItem {
  return { ...item, streamUrl: "" };
}

/** UI 舞台条目 → 详情抽屉要的 `PppDetail`（无 playlists 时给空数组，抽屉自会渲染空） */
export function toDetailLike(item: PppItem): PppDetail {
  return { ...item, playlists: [] };
}

/**
 * runtime 错误 → UI 现有错误形状（`Error`；页面用 `err.message` 文案、
 * `isAbortError` 只认 `AbortError`）。
 *
 * - `CANCELLED` / `TIMEOUT`：**原样返回同一个对象**（code、cause 都不动）；
 * - 其余 `PppError`：换成 `Error`，但 **`cause` 原样带走**（熔断的 `cause.circuitOpen` 保留）、
 *   **`detail` 一并带走**（机器可读原因，含去 query 的候选地址 —— 失败面据此给出上游 host）；
 * - 其它已是 `Error` 的：原样返回。
 */
export function uiErrorOf(err: unknown): unknown {
  if (isControlError(err)) return err;
  if (isPppError(err)) {
    const mapped = new Error(err.message);
    mapped.name = "PppError";
    const withCode = mapped as Error & { code?: string; cause?: unknown; detail?: string };
    withCode.code = err.code;
    if (err.detail !== undefined) withCode.detail = err.detail;
    const source = err as Error & { cause?: unknown };
    if ("cause" in source) withCode.cause = source.cause;
    return mapped;
  }
  return err;
}

/** 抛出映射后的错误（单测与 `run()` 用） */
export function toUiError(err: unknown): never {
  throw uiErrorOf(err);
}

/** 统一入口：把 runtime 调用包一层错误映射 */
async function run<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    return toUiError(err);
  }
}

function abortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

/** 页面的 `FetchOpts.signal`：abort 时以 `AbortError` 拒绝（页面据此丢弃过期响应） */
async function withSignal<T>(opts: FetchOpts | undefined, promise: Promise<T>): Promise<T> {
  const signal = opts?.signal;
  if (!signal) return run(promise);
  if (signal.aborted) throw abortError();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, (err: unknown) => reject(uiErrorOf(err))).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

/* ---------------- runtime 单例（懒初始化 + Promise 缓存） ---------------- */

let runtimePromise: Promise<PppRuntime> | null = null;
/**
 * 已就绪的 runtime 实例（**同步**读）：失败面要在 catch 当场算「熔断冷却 Ns 后可试」，
 * 等 promise 就来不及了。没就绪 = null（调用方据此降级成「不写秒数」）。
 */
let runtimeReady: PppRuntime | null = null;

/** 宿主本地代理信息（Tauri command `proxy_info` 的返回形状） */
type ProxyInfo = { port: number; token: string };

/**
 * 本地网关的 `proxyBase`（函数形）：
 * `http://127.0.0.1:<port>/p?u=<urlencoded 上游>&t=<token>` —— L1 插件的
 * `hg.http.fetch` 与 runtime 的 `fetchText` 全部经 `src-tauri` 的本地 Rust 代理出网。
 *
 * **为什么必须有它**：WKWebView 的跨源请求会自动带 `Origin`（脚本删不掉），
 * bilibili 收到非本站 Origin 直接回 403 反爬页 ⇒ 每个分区都 UPSTREAM_CHANGED。
 *
 * 拿不到 `proxy_info`（浏览器预览 / `pnpm dev` 直连 / Node 单测：没有 Tauri IPC）时
 * **静默回落直连**，原因只记 `console.warn`，绝不抛 —— 否则 runtime 单例建不起来、
 * 整个数据面全挂。结果按 Promise 缓存：整个会话只 IPC 一次。
 */
let proxyBasePromise: Promise<ProxyBase | undefined> | null = null;

/**
 * 取 `proxy_info`：**最多 4 次、间隔 120ms**。
 *
 * 竞态确实存在：`app.manage(ProxyHandle)` 在 setup 里执行，而前端首个取数可能更早
 * 发生 —— 一次性失败会让整会话回落直连（WKWebView 直连跨源上游＝`Load failed`
 * 铺满分类页，且看不出原因）。所以这里重试，并且**失败结果不缓存**（见下）。
 */
async function invokeProxyInfo(): Promise<ProxyInfo | null> {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const info = await invoke<ProxyInfo>("proxy_info");
      if (info && typeof info.port === "number" && info.token) return info;
      console.warn("[proxy] proxy_info 返回不完整（第 %d 次）", attempt, info);
    } catch (error) {
      if (attempt === 4) {
        console.warn(
          "[proxy] proxy_info 不可用（非 Tauri 壳 / 浏览器预览），本次回落直连：",
          error instanceof Error ? error.message : String(error),
        );
        return null;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return null;
}

function resolveProxyBase(): Promise<ProxyBase | undefined> {
  if (proxyBasePromise) return proxyBasePromise;
  const pending = (async (): Promise<ProxyBase | undefined> => {
    const info = await invokeProxyInfo();
    if (!info) return undefined;
    return (abs: string) =>
      `http://127.0.0.1:${info.port}/p?u=${encodeURIComponent(abs)}&t=${info.token}`;
  })();
  proxyBasePromise = pending;
  // 只有「成功」才留在缓存里；失败下次调用会重新问 —— 否则一次启动竞态会毁掉整个会话。
  void pending.then(
    (value) => {
      if (!value && proxyBasePromise === pending) proxyBasePromise = null;
    },
    () => {
      if (proxyBasePromise === pending) proxyBasePromise = null;
    },
  );
  return pending;
}

/**
 * 自造 L0 夹具的出口策略：允许 `http:` 与回环地址 —— 夹具播放地址是
 * `http://127.0.0.1:5316/demo.m3u8`（本地占位，仅此一个已注册 peer 用得上）。
 * 不标 `insecure`：per-source 的 insecure 只放宽 scheme、反而会禁掉回环。
 */
function runtimeOptions() {
  // `fetchImpl`：所有上游请求都过一层失败留痕（见 netFetch），
  // 成功零开销，失败写一行 `[net]` 到 LunaBox 日志，便于真机排查。
  return { allowHttp: true, allowPrivateHosts: true, fetchImpl: netFetch() };
}

export async function createRuntime(): Promise<PppRuntime> {
  // 上游出口先接本地网关（拿不到就回落直连，见 resolveProxyBase）
  const proxyBase = await resolveProxyBase();
  // 生产档（FIXTURES=false）：不注册自造文档、不注册演示 peer —— runtime 里只装
  // 用户自己导入的 L0 / L1 源（restore 两个函数照常跑）。
  if (!FIXTURES) {
    const runtime = new PppRuntime({ ...runtimeOptions(), proxyBase });
    ensureAdultOn(runtime);
    await restoreHppSources(runtime);
    await restoreL0Sources(runtime);
    return runtime;
  }
  const url = docUrl();
  const parsed: StaticDocLike & { url: string } = parseStaticDoc(DOC, url);
  const base = await createStaticPeer(parsed, {
    url,
    pageSize: DOC.items.length,
    policy: { allowHttp: true, allowPrivateHosts: true },
    insecure: false,
  });
  const runtime = new PppRuntime({ ...runtimeOptions(), proxyBase });
  runtime.registerPeer(createDemoPeer(base, parsed));
  ensureAdultOn(runtime);
  // 把落盘的 L1 脚本源按源注册表的启停状态恢复进来（与 L0 共存）
  await restoreHppSources(runtime);
  // 导入的 L0 静态源同样要在启动时恢复，否则刷新后「导入完就不见了」
  await restoreL0Sources(runtime);
  return runtime;
}

/**
 * 网络失败留痕（**只记失败**）：写进 `~/Library/Logs/LunaBox/deeplink.log`，
 * 一行 `[net] <METHOD> <代理地址> → <错误名>: <消息>`。URL 里的 `t=<token>` 一律打码。
 *
 * 为什么要有：真机是 release 包，没有 devtools；源加载失败时界面只能显示
 * 「NETWORK · Load failed」这类粗粒度文案，看不出「打到的到底是代理还是上游、
 * 报的是 CORS 还是连接被拒」。有这一行，支持侧直接读日志就能定性。
 */
function logNetFailure(url: string, method: string, error?: unknown, status?: number): void {
  const clean = url.replace(/([?&])t=[^&]*/g, "$1t=***");
  const detail =
    error === undefined
      ? `HTTP ${status}`
      : `${(error as Error)?.name ?? "Error"}: ${(error as Error)?.message ?? String(error)}`;
  try {
    void invoke("deeplink_log", { line: `[net] ${method} ${clean.slice(0, 300)} → ${detail}` }).catch(
      () => undefined,
    );
  } catch {
    /* 非 Tauri 环境：没有日志通道，忽略 */
  }
}

/** 带留痕的 fetch：成功不记，非 2xx 与抛错都记一行 */
/**
 * 宿主代理的「Rust 侧通道」：`fetch('http://127.0.0.1:<port>/p?…')` 在 WKWebView 里
 * 会被网络栈判成 `TypeError: Load failed`（媒体元素 / hls.js 的 XHR 却能过），
 * 于是插件与 runtime 的**所有 JSON/文本上游请求**全挂 —— 表现就是「只有部分源能播」。
 * 这里把这类请求原样交给 Rust 命令 `proxy_fetch` 代发，再合成一个 `Response` 返回，
 * 调用方（runtime / hpp-bridge）完全无感。
 */
function netFetch(): typeof fetch {
  const base: typeof fetch = (...args) => fetch(...args);

  const viaHost = async (
    proxyUrl: URL,
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response | null> => {
    const upstream = proxyUrl.searchParams.get("u");
    const token = proxyUrl.searchParams.get("t");
    if (!upstream || !token) return null;
    const request = typeof input === "object" && input !== null && "url" in (input as Request)
      ? (input as Request)
      : null;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const rawHeaders = init?.headers ?? request?.headers;
    const headers: Record<string, string> = {};
    new Headers(rawHeaders as HeadersInit | undefined).forEach((value, key) => {
      headers[key] = value;
    });
    let body: string | undefined;
    if (method !== "GET" && method !== "HEAD") {
      const raw = init?.body;
      if (typeof raw === "string") body = raw;
      else if (raw === undefined || raw === null) body = "";
      else if (request) body = await request.clone().text();
      else body = String(raw);
    }
    const result = await invoke<{
      status: number;
      contentType: string | null;
      bodyB64: string;
      finalUrl: string;
    }>("proxy_fetch", { url: upstream, token, method, headers, body });
    if (result.status < 200 || result.status > 599) {
      throw new TypeError(`proxy_fetch 返回异常状态：${result.status}`);
    }
    const binary = atob(result.bodyB64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Response(bytes, {
      status: result.status,
      headers: { "content-type": result.contentType ?? "application/octet-stream" },
    });
  };

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request)?.url ?? "";
    const method = init?.method ?? "GET";
    try {
      const parsed = new URL(raw);
      if (parsed.hostname === "127.0.0.1" && parsed.pathname === "/p") {
        const synthesized = await viaHost(parsed, input, init);
        if (synthesized) return synthesized;
      }
      const response = await base(input as RequestInfo, init);
      if (!response.ok) logNetFailure(raw, method, undefined, response.status);
      return response;
    } catch (error) {
      logNetFailure(raw, method, error);
      throw error;
    }
  }) as typeof fetch;
}

/** 懒初始化单例：首次调用才建 runtime，之后复用同一个 Promise */
export function getRuntime(): Promise<PppRuntime> {
  if (!runtimePromise) {
    runtimePromise = createRuntime();
    // 另存一份**已就绪**实例给同步读（失败面当场算熔断冷却秒）；
    // 失败时不覆盖，`runtimePromise` 仍按原样 reject（错误面口径不变）。
    void runtimePromise.then(
      (rt) => {
        runtimeReady = rt;
      },
      () => undefined,
    );
  }
  return runtimePromise;
}

/**
 * 成人内容**长期开启**（Kevin 裁决：设置里没有成人开关，成人内容默认开启）：
 * runtime 侧恒为开 —— 否则 gray 源连注册 / 取数都不做；
 * gray 源在界面上的隐藏改由 UI 层 `visibleSources()` / `isSourceVisible()` 按三态模式过滤。
 */
function ensureAdultOn(runtime: PppRuntime): void {
  runtime.setAdultEnabled(true);
}

/* ---------------- L1 脚本源（hpp / ppp 插件）：注册 / 启停 / 落盘恢复 ---------------- */

/** L1 插件源码落盘键：`{ [peerId]: { source, url?, alias? } }`（浏览器 localStorage） */
export const HPP_SOURCES_KEY = "flow.hppSources";

/** 源注册表键（与 `src/state/sources.ts` 的 `SOURCES_KEY` 同名同形，此处不 import 以避免成环） */
const SOURCES_REGISTRY_KEY = "flow.sources";

/**
 * 读某源的备用域名（Kevin 2026-12-09 的 B 件）。
 *
 * 与 `state/sources.ts` 的 `mirrorsForPeer()` 同口径，但**不 import**：`state/sources`
 * 反过来 import `../data`，直接引用会成环（同上面的注册表键）。
 */
function mirrorsOfPeer(peerId: string): string[] {
  if (!peerId) return [];
  try {
    const raw = localStorage.getItem(SOURCES_REGISTRY_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as Array<{ peerId?: string; mirrors?: unknown; deleted?: boolean }>;
    if (!Array.isArray(list)) return [];
    const hit = list.find((s) => s?.peerId === peerId && !s?.deleted);
    const mirrors = hit?.mirrors;
    if (!Array.isArray(mirrors)) return [];
    return mirrors
      .map((m) => String(m ?? "").trim().replace(/\/+$/, ""))
      .filter((m) => /^https?:\/\//i.test(m));
  } catch {
    return [];
  }
}

type SavedHppSource = { source: string; url?: string; alias?: string };

type RegistryState = { deleted: boolean; enabled: boolean };

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    return false;
  }
}

function readSavedHppSources(): Record<string, SavedHppSource> {
  if (!hasLocalStorage()) return {};
  try {
    const raw = localStorage.getItem(HPP_SOURCES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SavedHppSource> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const record = value as Partial<SavedHppSource> | null;
      if (record && typeof record.source === "string" && record.source.trim()) {
        out[key] = {
          source: record.source,
          url: typeof record.url === "string" ? record.url : undefined,
          alias: typeof record.alias === "string" ? record.alias : undefined,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeSavedHppSources(next: Record<string, SavedHppSource>): void {
  if (!hasLocalStorage()) return;
  try {
    if (Object.keys(next).length > 0) {
      localStorage.setItem(HPP_SOURCES_KEY, JSON.stringify(next));
    } else {
      localStorage.removeItem(HPP_SOURCES_KEY);
    }
  } catch {
    /* 存储不可用：本会话内仍生效，下次启动回落未注册 */
  }
}

/**
 * 源注册表里该源的状态（直接读 `flow.sources`，语义与 `src/state/sources.ts` 一致）：
 * 没有条目（还没进过源管理）⇒ 未删除、启用。
 */
function registryState(peerId: string): RegistryState {
  if (!hasLocalStorage()) return { deleted: false, enabled: true };
  try {
    const raw = localStorage.getItem(SOURCES_REGISTRY_KEY);
    if (!raw) return { deleted: false, enabled: true };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { deleted: false, enabled: true };
    const hit = (parsed as Record<string, unknown>[]).find(
      (entry) => entry && entry.peerId === peerId,
    );
    if (!hit) return { deleted: false, enabled: true };
    return { deleted: hit.deleted === true, enabled: hit.enabled !== false };
  } catch {
    return { deleted: false, enabled: true };
  }
}

/** `hg.storage` 后端：浏览器用 localStorage（跨会话可验），其它环境交给桥的内存后端 */
function hppStorageBackend(): HgStorageBackend | undefined {
  if (!hasLocalStorage()) return undefined;
  try {
    return createLocalStorageBackend(localStorage, "ppp:hg:");
  } catch {
    return undefined;
  }
}

/** HPP 能力面 → 源管理详情区展示的能力标签 */
function capabilityLabels(peer: HppPeer): string[] {
  const checks: {
    label: string;
    capability: "endpoints" | "home" | "catalog" | "search" | "detail" | "media" | "comments";
  }[] = [
    { label: "endpoints", capability: "endpoints" },
    { label: "browse", capability: "home" },
    { label: "catalog", capability: "catalog" },
    { label: "search", capability: "search" },
    { label: "detail", capability: "detail" },
    { label: "playback", capability: "media" },
    { label: "comments", capability: "comments" },
  ];
  return checks.filter((entry) => peer.has(entry.capability)).map((entry) => entry.label);
}

export type HppSourceInfo = {
  /** 真实 peerId（= 插件 `meta.id`），源注册表与 urn 都用它 */
  peerId: string;
  /** 调用方给的注册键（与 peerId 不同才会成为 runtime 别名） */
  alias: string;
  name: string;
  version: string;
  riskLevel: RiskLevel;
  capabilities: string[];
  isolation: "none" | "worker";
  /** 源码来源（同源 URL 或「粘贴的插件源码」），仅展示用 */
  url: string;
};

/**
 * 把一份 HPP 插件源码装进 runtime：`createHppPeer`（loader → sandbox → PeerAdapter）
 * → `runtime.registerPeer`。可重复调用：同 `meta.id` 会先释放旧引擎再注册新的。
 *
 * 不调用 `getRuntime()`（`restoreHppSources` 在 `createRuntime` 内部，走这里会自锁），
 * 所以拿 runtime 实例是入参。
 */
async function attachHppPeer(
  runtime: PppRuntime,
  id: string,
  sourceText: string,
  options: { url?: string; persist?: boolean } = {},
): Promise<HppSourceInfo> {
  if (typeof sourceText !== "string" || !sourceText.trim()) {
    throw new PppError("INVALID_ARGUMENT", "插件源码为空");
  }
  // L1 插件的 hg.http.fetch 与 runtime 的 fetchText 走同一份本地网关（回落直连同 runtime）
  const proxyBase = await resolveProxyBase();
  const peer = await createHppPeer({
    source: sourceText,
    url: options.url,
    host: {
      // 自造夹具的播放 / 探测地址都是本机占位：出网策略与 L0 夹具同一口径
      policy: { allowHttp: true, allowPrivateHosts: true },
      /**
       * 插件侧 HTTP：`netFetch()`（留痕）+ **镜像重试**（Kevin 2026-12-09 B 件）。
       * 主站不可达（连不上 / 403 / 429 / 5xx）时用该源的备用域名重试同一条 path+query，
       * 命中即用镜像响应；失败一律按「退避 + 不污染主域」处理（见 `data/mirrorFetch.ts`）。
       * 镜像列表**每次请求现取**：源重新导入换了 mirrors 不用重建 peer。
       */
      fetchImpl: mirrorFetch(netFetch(), () => mirrorsOfPeer(id), id),
      storage: hppStorageBackend(),
      proxyBase,
    },
    logger: (message, detail) => {
      try {
        console.warn(`[hpp] ${message}`, detail ?? "");
      } catch {
        /* 无 console：证据已随字段回传 */
      }
    },
  });

  const previous = runtime.listPeers().find((entry) => entry.id === peer.id);
  if (previous) {
    try {
      runtime.removePeer(peer.id);
    } catch {
      /* 旧 peer 没有 dispose 也不致命 */
    }
  }
  runtime.registerPeer(peer, id && id !== peer.id ? id : undefined);
  if (!BROWSE_PEERS.some((entry) => entry.peerId === peer.id)) {
    BROWSE_PEERS.push({ peerId: peer.id, name: peer.name });
  }
  // 源注册表是启停的唯一真相：注册完立刻对齐（删除墓碑 / 手动停用都照办）
  const state = registryState(peer.id);
  if (!state.deleted && state.enabled) runtime.enablePeer(peer.id);
  else runtime.disablePeer(peer.id);
  ensureAdultOn(runtime);
  categoryIndex = null;
  // 源集合变了：本地清单缓存整份作废（分区 / 分类 / 舞台 / 详情都可能变）
  void invalidateAll();

  if (options.persist !== false) {
    const saved = readSavedHppSources();
    saved[peer.id] = {
      source: sourceText,
      url: options.url,
      alias: id && id !== peer.id ? id : undefined,
    };
    writeSavedHppSources(saved);
  }

  return {
    peerId: peer.id,
    alias: id,
    name: peer.name,
    version: peer.meta.version ?? "0.0.0",
    riskLevel: peer.riskLevel,
    capabilities: capabilityLabels(peer),
    isolation: peer.isolation,
    url: options.url ?? "",
  };
}

/**
 * 公开入口：把一个 HPP 1.0 / PPP 插件（单文件、零 import 的 ESM 源码）注册成 L1 peer，
 * 与 L0 静态 peer 共存于同一个 runtime。成功后源码落盘，下次启动自动恢复。
 *
 * @param id 源注册键（源管理侧的临时 peerId）；与插件 `meta.id` 不同时以 `meta.id`
 *           为真实 peer、`id` 作为 runtime 别名保留。
 * @param sourceText 插件源码文本（同源 URL 拉下来的，或直接粘贴的）
 */
export async function registerHppPeer(
  id: string,
  sourceText: string,
  options: { url?: string } = {},
): Promise<HppSourceInfo> {
  const runtime = await getRuntime();
  return attachHppPeer(runtime, id, sourceText, options);
}

/** 源管理的启用 / 停用开关接到 runtime（fixture 档且 runtime 未起 → no-op） */
export async function setPeerEnabled(peerId: string, enabled: boolean): Promise<void> {
  let runtimeMode = false;
  try {
    runtimeMode = loadSettings().dataSource === "runtime";
  } catch {
    runtimeMode = false;
  }
  // runtime 已经在跑就直接用；否则只有 runtime 档才值得把它建起来
  const boot = runtimePromise ?? (runtimeMode ? getRuntime() : null);
  if (!boot) return;
  try {
    const runtime = await boot;
    if (enabled) runtime.enablePeer(peerId);
    else runtime.disablePeer(peerId);
    categoryIndex = null;
    // 启停即换可见集合：清单缓存整份作废
    void invalidateAll();
  } catch {
    /* peer 还没注册 / runtime 起不来：源注册表仍是唯一真相，下次启动再对齐 */
  }
}

/** 启动时恢复落盘的 L1 源（失败只告警，绝不拖垮 L0） */
/* ---------------- 导入的 L0 静态源：落盘 + 启动恢复 ---------------- */

export const L0_SOURCES_KEY = "flow.l0Sources";

type SavedL0Source = { doc: unknown; url?: string };

function readSavedL0Sources(): Record<string, SavedL0Source> {
  if (!hasLocalStorage()) return {};
  try {
    const raw = localStorage.getItem(L0_SOURCES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SavedL0Source> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const rec = value as Partial<SavedL0Source> | null;
      if (rec && rec.doc && typeof rec.doc === "object") {
        out[key] = { doc: rec.doc, url: typeof rec.url === "string" ? rec.url : undefined };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeSavedL0Sources(next: Record<string, SavedL0Source>): void {
  if (!hasLocalStorage()) return;
  try {
    if (Object.keys(next).length > 0) {
      localStorage.setItem(L0_SOURCES_KEY, JSON.stringify(next));
    } else {
      localStorage.removeItem(L0_SOURCES_KEY);
    }
  } catch {
    /* 存储不可用：本会话内仍生效，下次启动回落未注册 */
  }
}

/** 导入成功后落盘：不落盘的话刷新一次就"导入完就不见了"（L0 与 L1 的差别） */
export function saveL0Source(peerId: string, doc: unknown, url?: string): void {
  const saved = readSavedL0Sources();
  saved[peerId] = { doc, url };
  writeSavedL0Sources(saved);
  void invalidateAll();
}

/**
 * 删除源时同步清掉 L1 的落盘脚本（Kevin 2026-12-09）。
 *
 * 不清的后果有两层：① `flow.hppSources` 的键会被当成「这个源还在」，导致删掉之后
 * 再导入同一条报「已经有此媒体源」；② 下次启动仍会按缓存把脚本挂回来。
 * 顺带从 runtime 摘掉 peer 与 `BROWSE_PEERS`，避免停用态占着一个不可见的源。
 */
export function forgetHppSource(peerId: string): void {
  const saved = readSavedHppSources();
  if (peerId in saved) {
    delete saved[peerId];
    writeSavedHppSources(saved);
  }
  const idx = BROWSE_PEERS.findIndex((entry) => entry.peerId === peerId);
  if (idx >= 0) BROWSE_PEERS.splice(idx, 1);
  const boot = runtimePromise;
  if (boot) {
    void boot
      .then((runtime) => {
        try {
          runtime.removePeer(peerId);
        } catch {
          /* peer 不在 / 没有 dispose：不致命 */
        }
        categoryIndex = null;
        void invalidateAll();
      })
      .catch(() => undefined);
  }
}

/** 删除源时同步清掉落盘文档 */
export function forgetL0Source(peerId: string): void {
  const saved = readSavedL0Sources();
  if (!(peerId in saved)) return;
  delete saved[peerId];
  writeSavedL0Sources(saved);
  void invalidateAll();
}

/** 注册表里的 L0 源（用于「文档缺失时自愈」） */
function registryL0Entries(): { peerId: string; origin?: string }[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = localStorage.getItem(SOURCES_REGISTRY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as Record<string, unknown>[])
      .filter(
        (e) =>
          e &&
          typeof e.peerId === "string" &&
          e.deleted !== true &&
          (e.tier === "L0" || e.tier === undefined),
      )
      .map((e) => ({
        peerId: e.peerId as string,
        origin: typeof e.origin === "string" ? (e.origin as string) : undefined,
      }));
  } catch {
    return [];
  }
}

/**
 * 从源条目里取可复取的清单地址：`origin` 可能是
 *   「https://host/x.json」「ppp://i/host/x.json → https://host/x.json」或说明文字。
 */
function originFetchUrl(origin?: string): string | null {
  if (!origin) return null;
  const tail = (origin.includes("→") ? origin.split("→").pop()! : origin).trim();
  if (/^https:\/\//i.test(tail)) return tail;
  // 早期导入 org 只记了 ppp:// 原串：`ppp://i/<host>/<path>` 还原成 https
  const m = /^ppp:\/\/i\/(.+)$/i.exec(tail);
  return m ? `https://${m[1]}` : null;
}

async function restoreL0Sources(runtime: PppRuntime): Promise<void> {
  const saved = readSavedL0Sources();
  // 自愈：注册表里有 L0 源、但文档没落盘（早期版本没持久化）→ 用 origin 重新拉一次
  for (const entry of registryL0Entries()) {
    if (saved[entry.peerId]) continue;
    if (registryState(entry.peerId).deleted) continue;
    const url = originFetchUrl(entry.origin);
    if (!url) continue;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const doc: unknown = await res.json();
      saved[entry.peerId] = { doc, url };
    } catch {
      /* 取不到就跳过：源仍在列表里，用户可手动重导 */
    }
  }
  const peerIds = Object.keys(saved);
  if (peerIds.length === 0) return;
  for (const peerId of peerIds) {
    const record = saved[peerId];
    if (registryState(peerId).deleted) {
      delete saved[peerId];
      continue;
    }
    try {
      const parsed = parseStaticDoc(record.doc as never, record.url ?? docUrl());
      const peer = await createStaticPeer(parsed, {
        url: record.url ?? docUrl(),
        policy: { allowHttp: true, allowPrivateHosts: true },
        insecure: false,
        pageSize: Math.max(parsed.items.length, 20),
      });
      runtime.registerPeer(peer);
      const state = registryState(peer.id);
      if (state.deleted) runtime.disablePeer(peer.id);
      else if (state.enabled) runtime.enablePeer(peer.id);
      else runtime.disablePeer(peer.id);
      if (!BROWSE_PEERS.some((entry) => entry.peerId === peer.id)) {
        BROWSE_PEERS.push({ peerId: peer.id, name: peer.name });
      }
    } catch (error) {
      try {
        console.warn(`[l0] 恢复源 ${peerId} 失败`, error);
      } catch {
        /* 无 console */
      }
    }
  }
  writeSavedL0Sources(saved);
}

async function restoreHppSources(runtime: PppRuntime): Promise<void> {
  const saved = readSavedHppSources();
  const peerIds = Object.keys(saved);
  if (peerIds.length === 0) return;
  for (const peerId of peerIds) {
    const record = saved[peerId];
    if (registryState(peerId).deleted) {
      delete saved[peerId];
      continue;
    }
    try {
      await attachHppPeer(runtime, record.alias ?? peerId, record.source, {
        url: record.url,
        persist: false,
      });
    } catch (error) {
      try {
        console.warn(`[hpp] 恢复源 ${peerId} 失败`, error);
      } catch {
        /* 无 console */
      }
    }
  }
  writeSavedHppSources(saved);
}

/* ---------------- L0 peer：静态 peer + 分区 / 分类 / 排序 / 游标 ---------------- */

function pageOf(items: PppItem[], cursor: string | null): PppPage<PppItem> {
  const parsed = cursor ? Number(cursor) : 0;
  const start = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  const slice = items.slice(start, start + PAGE_SIZE);
  const next = start + PAGE_SIZE < items.length ? String(start + PAGE_SIZE) : null;
  return { items: slice, next };
}

const SORTERS: Record<SortKey, (a: PppItem, b: PppItem) => number> = {
  new: (a, b) => metaOf(b.id).addedAt - metaOf(a.id).addedAt,
  hot: (a, b) => metaOf(b.id).hot - metaOf(a.id).hot,
  name: (a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"),
};

function sorted(items: PppItem[], sort: string | undefined): PppItem[] {
  const key: SortKey = sort === "hot" || sort === "name" ? sort : "new";
  return [...items].sort(SORTERS[key]);
}

/**
 * 在 `createStaticPeer` 之上包一层：分区 / 分类 / 排序 / 游标按 L0 文档的
 * `categories` 与条目元数据实现，`detail / playback / search / resolveCover`
 * 原样委托给静态 peer（归一化、分集播放、本地子串搜索都在那边）。
 */
function createDemoPeer(base: StaticPeer, doc: StaticDocLike): PeerAdapter {
  const peerId = doc.peer.id;
  const riskLevel: RiskLevel = base.riskLevel;
  const categories: (PppCategory & L0Category)[] = (DOC.categories ?? []).map((c) => ({
    id: c.id,
    label: c.label ?? c.name ?? c.id,
    name: c.name ?? c.label ?? c.id,
    desc: c.desc ?? "",
    icon: c.icon,
    subs: c.subs,
    sorts: c.sorts,
  }));
  const byId = new Map<string, PppItem>();
  for (const raw of DOC.items) {
    const item = normalizeItem(raw, { peerId, riskLevel });
    if (item) byId.set(item.id, item);
  }
  function itemsOfCategory(categoryId: string): PppItem[] {
    const out: PppItem[] = [];
    for (const raw of DOC.items) {
      if (raw.categoryId !== categoryId) continue;
      const item = byId.get(String(raw.id));
      if (item) out.push(item);
    }
    return out;
  }
  function sectionItems(categoryId: string): PppItem[] {
    return sorted(itemsOfCategory(categoryId), "new").slice(0, PAGE_SIZE);
  }

  const peer: PeerAdapter = {
    id: peerId,
    name: doc.peer.name,
    protocol: "ppp-static",
    riskLevel,
    priority: base.priority,
    localSearch: true,
    insecure: base.insecure,
    endpoints: base.endpoints,
    has: (capability) => base.has(capability),
    /** 首页分区 = L0 文档的分类（分区标题即分类名，验收据此断言） */
    async home(): Promise<PppSection[]> {
      return categories.map((cat) => {
        const items = sectionItems(cat.id);
        const total = itemsOfCategory(cat.id).length;
        const section: PppSection = {
          id: cat.id,
          title: cat.name ?? cat.label ?? cat.id,
          layout: "row",
          items,
        };
        if (total > items.length) section.more = true;
        return section;
      });
    },
    async listSection(sectionId, cursor): Promise<PppPage<PppItem>> {
      if (!categories.some((c) => c.id === sectionId)) {
        throw new PppError("NOT_FOUND", `未知分区：${sectionId}`);
      }
      return pageOf(sorted(itemsOfCategory(sectionId), "new"), cursor);
    },
    async categories(): Promise<PppCategory[]> {
      return categories;
    },
    async catalog(categoryId, sort, cursor): Promise<PppPage<PppItem>> {
      const id = categoryId && categoryId !== "all" ? categoryId : categories[0]?.id ?? "";
      return pageOf(sorted(itemsOfCategory(id), sort), cursor);
    },
    /** L0 本地子串搜索（委托静态 peer，覆盖全部已加载条目） */
    search: base.search?.bind(base),
    detail: base.detail?.bind(base),
    playback: base.playback?.bind(base),
    resolveCover: base.resolveCover?.bind(base),
    dispose: base.dispose?.bind(base),
  };
  return peer;
}

/* ---------------- runtime 形状的公开方法（任务口径同名同签名） ---------------- */

/* ---- 多源聚合：L0 + L1 共存时，首页 / 分类 / 搜索各取一遍再合并 ---- */

type CategoryIndex = {
  categories: PppCategory[];
  /** categoryId → 拥有它的 peerId（分类跨源唯一，先到先得） */
  owner: Map<string, string>;
  firstPeerId: string;
};

/** 分类索引（懒建 + 缓存；注册 / 注销 L1 源时置空重建） */
let categoryIndex: Promise<CategoryIndex> | null = null;

/**
 * 已注册且可用的 peer：启用中（gray 源不在这里过滤 —— 成人内容恒开，
 * gray 的可见性由 UI 层按三态模式过滤；这里逐 peer 各调一次以做聚合）。
 */
async function activePeers(): Promise<PeerAdapter[]> {
  const runtime = await getRuntime();
  ensureAdultOn(runtime);
  return runtime.listPeers().filter((peer) => runtime.isPeerEnabled(peer.id));
}

/**
 * M2d：**可搜源集合**（runtime 档）= 真正注册进 runtime、启用中、且支持 `search`
 * 的源（`activePeers()` ∩ `has('search')`）。搜索范围取这里，注册表里没进 runtime 的源
 * 就不会被建成 0 卡的空分栏。
 */
export async function listLivePeers(): Promise<string[]> {
  const peers = await activePeers();
  return peers.filter((peer) => peer.has("search")).map((peer) => peer.id);
}

async function loadCategoryIndex(): Promise<CategoryIndex> {
  if (!categoryIndex) {
    categoryIndex = (async (): Promise<CategoryIndex> => {
      const runtime = await getRuntime();
      ensureAdultOn(runtime);
      const peers = (await activePeers()).filter((peer) => peer.has("catalog"));

      /**
       * **分类表也走本地缓存**（Kevin 2026-12-09：分类页不必每次进 APP 都重新加载）。
       *
       * 之前它只在内存里（`categoryIndex`），冷启动必然对每个源再发一次 `categories()`。
       * 现在按「参与聚合的 peer 集合」分 key 走 `cachedFetch`（IndexedDB + SWR）：
       * 命中即渲染（过期也给旧值、后台静默刷新），源增删 / 启停换 key ⇒ 天然不吃旧数据。
       * `owner` 是 Map（不可 JSON 化），落盘时转成 `ownerPairs` 再还原。
       */
      const key = categoriesKey(peers.map((peer) => peer.id));
      const data = await cachedFetch(
        key,
        LIST_TTL_MS,
        async (): Promise<{
          categories: PppCategory[];
          ownerPairs: [string, string][];
          firstPeerId: string;
        }> => {
          const categories: PppCategory[] = [];
          const owner = new Map<string, string>();
          let firstPeerId = "";
          let lastError: unknown = null;
          for (const peer of peers) {
            try {
              const result = await run(runtime.categories({ peerId: peer.id }));
              if (!firstPeerId) firstPeerId = result.peerId;
              for (const category of result.categories) {
                if (owner.has(category.id)) continue;
                owner.set(category.id, peer.id);
                categories.push(category);
              }
            } catch (error) {
              lastError = error;
            }
          }
          if (categories.length === 0) {
            if (lastError) throw toUiError(lastError);
            throw new PppError("NOT_FOUND", "没有支持 catalog 的源");
          }
          return {
            categories,
            ownerPairs: [...owner.entries()],
            firstPeerId: firstPeerId || RUNTIME_PEER_ID,
          };
        },
      );
      return {
        categories: data.categories,
        owner: new Map<string, string>(data.ownerPairs),
        firstPeerId: data.firstPeerId || RUNTIME_PEER_ID,
      };
    })();
    // 失败不缓存（下一次调用重试），但已挂上的调用方照常拿到同一次拒绝
    categoryIndex.catch(() => {
      categoryIndex = null;
    });
  }
  return categoryIndex;
}

/** 某 id 归哪个 peer（分类 / 分区都用）；索引建不起来就按调用方给的兜底 */
async function ownerPeerId(id: string, fallback: string): Promise<string> {
  try {
    const index = await loadCategoryIndex();
    return index.owner.get(id) ?? fallback;
  } catch {
    return fallback;
  }
}

/** 首页分区：每个可用 peer 各取一次，按注册顺序合并（分区 id 跨源去重） */
export async function sections(): Promise<PppSection[]> {
  const runtime = await getRuntime();
  ensureAdultOn(runtime);
  const peers = (await activePeers()).filter((peer) => peer.has("home"));
  // 缓存口径：分区按「参与聚合的 peer 集合」分 key（源增删 / 启停即换 key）
  const key = sectionKey(peers.map((peer) => peer.id));
  return cachedFetch(key, LIST_TTL_MS, async () => {
    const out: PppSection[] = [];
    const seen = new Set<string>();
    let lastError: unknown = null;
    for (const peer of peers) {
      try {
        const result = await run(runtime.home({ peerId: peer.id }));
        for (const section of result.sections) {
          const sectionKeyId = `${peer.id}:${section.id}`;
          if (seen.has(sectionKeyId)) continue;
          seen.add(sectionKeyId);
          out.push(section);
        }
      } catch (error) {
        lastError = error;
      }
    }
    if (out.length > 0) return out;
    if (lastError) return toUiError(lastError);
    throw new PppError("NOT_FOUND", "没有支持 home 的源");
  });
}

/** 分区更多（游标原样透传；按分区归属路由到拥有它的那个源） */
export async function listSection(
  sectionId: string,
  cursor: string | null = null,
  peerId: string = RUNTIME_PEER_ID,
): Promise<PppPage<PppItem>> {
  const runtime = await getRuntime();
  ensureAdultOn(runtime);
  const target = await ownerPeerId(sectionId, peerId);
  return run(runtime.listSection(sectionId, cursor, { peerId: target })).then(
    (r) => r.page,
  );
}

/** 分类列表：跨源合并（`peerId` 取第一个有分类的源，仅作调用方提示） */
export async function categories(): Promise<{ peerId: string; categories: PppCategory[] }> {
  const index = await loadCategoryIndex();
  return { peerId: index.firstPeerId, categories: index.categories };
}

/** 分类网格 / 排序（游标原样透传；分类归属的源优先于调用方传的 peerId） */
export async function catalog(params: {
  categoryId?: string;
  sort?: string;
  cursor?: string | null;
  peerId?: string;
} = {}): Promise<PppPage<PppItem>> {
  const wanted = params.categoryId && params.categoryId !== "all" ? params.categoryId : undefined;
  const fallback = params.peerId ?? RUNTIME_PEER_ID;
  const peerId = wanted ? await ownerPeerId(wanted, fallback) : fallback;
  const sortKey = params.sort === "hot" || params.sort === "name" ? params.sort : "new";
  // 分类页缓存：一页一 key（含游标），TTL 见 LIST_TTL_MS（24h）、SWR
  const key = categoryKey(peerId, wanted ?? "all", sortKey, params.cursor ?? null);
  return cachedFetch(key, LIST_TTL_MS, async () => {
    const runtime = await getRuntime();
    ensureAdultOn(runtime);
    return run(runtime.catalog({ ...params, peerId })).then((r) => r.page);
  });
}

/**
 * 搜索：传 `peerId` = 单源档（原样透传）；不传 = 综合档，逐源取回后按 urn 去重合并。
 */
export async function search(
  query: string,
  options: { peerId?: string; cursor?: string | null } = {},
): Promise<{ peerId: string | null; items: PppItem[]; next: string | null }> {
  const runtime = await getRuntime();
  ensureAdultOn(runtime);
  if (options.peerId) {
    return run(runtime.search(query, options)).then((r) => ({
      peerId: r.peerId,
      items: r.items,
      next: r.next,
    }));
  }
  const peers = (await activePeers()).filter((peer) => peer.has("search"));
  const seen = new Set<string>();
  const items: PppItem[] = [];
  let peerId: string | null = null;
  let lastError: unknown = null;
  for (const peer of peers) {
    try {
      const result = await run(runtime.search(query, { peerId: peer.id }));
      if (!peerId) peerId = result.peerId;
      for (const item of result.items) {
        if (seen.has(item.urn)) continue;
        seen.add(item.urn);
        items.push(item);
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (items.length > 0) return { peerId, items, next: null };
  if (lastError) return toUiError(lastError);
  return { peerId: null, items: [], next: null };
}

/** 详情（urn：`ppp://peer/item[#ep]`）：本地缓存 24 小时，SWR */
export async function getDetail(urn: string): Promise<PppDetail> {
  return cachedFetch(detailKey(urn), DETAIL_TTL_MS, async () => {
    const runtime = await getRuntime();
    ensureAdultOn(runtime);
    return run(runtime.detail(urn));
  });
}

/** 播放地址（严格绑定 peer，不跨源重试） */
export async function getPlayback(urn: string): Promise<PppPlayback> {
  const runtime = await getRuntime();
  ensureAdultOn(runtime);
  return run(runtime.playback(urn));
}

/**
 * M2d：**封面解密入口** —— 带 `transform`（AES-CBC）的封面在这里换成可直接给
 * `<img>` 的 `blob:` / `data:` 地址；没 transform 的原样返回；peer 不存在 /
 * 下载失败 / 解密失败都原样抛出，由 UI 侧降级成占位块（不白块、不报错）。
 */
export async function resolveCover(
  peerId: string,
  image: PppImage | string | undefined,
): Promise<string | undefined> {
  if (image === undefined) return undefined;
  const runtime = await getRuntime();
  return run(runtime.resolveCover(peerId, image));
}

/* ---------------- M2d：熔断观测（设置页「网络 · 诊断」） ---------------- */

/** 诊断区逐行展示的能力面（一行 = 一个 peer × 一个能力） */
export const DIAG_CAPABILITIES = ["home", "catalog", "search", "detail", "media"] as const;

export type BreakerRow = {
  peerId: string;
  capability: (typeof DIAG_CAPABILITIES)[number];
  /** 闭合 / 打开（冷却中） / 半开（试探中）；没有熔断记录 = closed */
  state: BreakerState;
  /** 连续失败数 */
  failures: number;
  cooldownMs: number;
  /** 打开状态下的「下次允许时间」时间戳（ms）；非打开为 null */
  retryAt: number | null;
};

/**
 * 每个 peer × 能力的 `breakerSnapshot(peerId, capability)`。
 * 还没建过熔断的组合给 `closed / 0 / null`（= 初始态），这样「清空后回闭」可读。
 */
export async function listBreakerRows(): Promise<BreakerRow[]> {
  const runtime = await getRuntime();
  const out: BreakerRow[] = [];
  for (const peer of runtime.listPeers()) {
    for (const capability of DIAG_CAPABILITIES) {
      if (!peer.has(capability)) continue;
      const snap = runtime.breakerSnapshot(peer.id, capability);
      out.push({
        peerId: peer.id,
        capability,
        state: snap?.state ?? "closed",
        failures: snap?.failures ?? 0,
        cooldownMs: snap?.cooldownMs ?? 0,
        retryAt: snap?.retryAt ?? null,
      });
    }
  }
  return out;
}

/**
 * 熔断的「下次允许时间」时间戳（ms epoch）：**同步**读，供失败面在 catch 当场
 * 写出「已暂停请求，…，Ns 后可试」。只看取数能力 `catalog / search / media`。
 *
 * 拿不到（runtime 还没就绪 / peer 不明 / 该 peer 没有打开的熔断）一律返回 `null`
 * ⇒ 文案里**不写秒数**（ppp 侧 `retryAfterMs` 尚未下发，绝不自己编）。
 */
export function breakerRetryAt(peerId: string | undefined | null): number | null {
  const rt = runtimeReady;
  if (!rt || !peerId) return null;
  let latest: number | null = null;
  for (const capability of ["catalog", "search", "media"] as const) {
    const snap = rt.breakerSnapshot(peerId, capability);
    if (!snap || snap.state !== "open") continue;
    const at = snap.retryAt;
    if (typeof at === "number" && Number.isFinite(at) && (latest === null || at > latest)) {
      latest = at;
    }
  }
  return latest;
}

/**
 * M2d：「清空熔断 / 缓存」。
 * `clearCache()` 只清视图缓存 —— 熔断表是 runtime 实例的私有状态（`ppp/**` 不改），
 * 所以这里在调完 `clearCache()` 之后**重建 runtime 单例**：L0 / L1 源按落盘状态
 * （`flow.hppSources` + `flow.sources`）原样恢复，熔断与缓存一起回到初始（全部闭合）。
 * 旧实例的 peer 逐个 `dispose()`，不漏 worker。
 */
export async function clearRuntimeCaches(): Promise<void> {
  // 「清空缓存」= runtime 内存缓存 + 本地清单缓存一起清
  await invalidateAll();
  const previous = runtimePromise ? await runtimePromise.catch(() => null) : null;
  if (previous) {
    try {
      previous.clearCache();
    } catch {
      /* 缓存清不掉也不致命：反正实例要被换掉 */
    }
    for (const peer of previous.listPeers()) {
      try {
        peer.dispose?.();
      } catch {
        /* 单个源释放失败不阻断重建 */
      }
    }
  }
  runtimePromise = null;
  runtimeReady = null;
  categoryIndex = null;
  const next = getRuntime();
  // 初始化失败时不能把失败的 Promise 缓存住：下次调用重新建
  next.catch(() => {
    if (runtimePromise === next) runtimePromise = null;
  });
  await next;
}

/* ---------------- UI 门面形状（与 fixture 门面同名同签名） ---------------- */

export const BROWSE_PEERS: BrowsePeer[] = FIXTURES
  ? [{ peerId: RUNTIME_PEER_ID, name: RUNTIME_PEER_NAME }]
  : [];

export const BROWSE_CATEGORIES: BrowseCategory[] = FIXTURES
  ? (DOC.categories ?? []).map((c) =>
      toBrowseCategory({ id: c.id, label: c.label ?? c.name ?? c.id }),
    )
  : [];

/**
 * 分类页：分类列表走 `runtime.categories()`。
 *
 * 给 `peerId` ⇒ **只取该源的分类**（分类页顶部切源时必须这样，否则会把其它源的
 * 分类套在这个源上，点进去必然 `NOT_FOUND 未知分类` —— 例如黄果短剧只有
 * 「AI 短剧 / AI 漫剧」，套 bilibili 的「动画/音乐/…」全是空分类）。
 * 不给 ⇒ 跨源合并索引（保留旧行为，供首页等不指定源的场景）。
 */
export async function fetchCategories(peerId?: string): Promise<BrowseCategory[]> {
  if (peerId) {
    const runtime = await getRuntime();
    ensureAdultOn(runtime);
    const result = await run(runtime.categories({ peerId }));
    return result.categories.map(toBrowseCategory);
  }
  const { categories: list } = await categories();
  return list.map(toBrowseCategory);
}

/**
 * 首页舞台：分区 + **候选条目池**（`streamUrl` 留空，等 `getPlayback` 回填）。
 *
 * 取数口径（Kevin 2026-12-06）：默认舞台要在「当前模式可见的源」里随机，
 * 所以池子必须够大且**只含可见源** ——
 *  - `visiblePeerIds` 给了：分区与条目都按源过滤（普通态看不到成人源，放行态只剩成人源）；
 *  - 每个分区取前 3 条（原来只取首条 ⇒ 整站只有 2 条可轮，等于没得随机）；
 *  - 同一 urn 去重（跨分区重挂的条目只留一次）。
 */
export async function fetchStage(
  visiblePeerIds?: readonly string[],
): Promise<{ sections: PppSection[]; items: StageItem[] }> {
  // 舞台清单也落本地缓存（key 带上可见源集合：模式切换 / 源启停即换 key）
  const allowedIds = visiblePeerIds && visiblePeerIds.length > 0 ? [...visiblePeerIds] : [];
  return cachedFetch(stageKey(allowedIds), LIST_TTL_MS, async () => {
    const secs = await sections();
    const allow = allowedIds.length > 0 ? new Set(allowedIds) : null;
    const allowed = (item: PppItem): boolean => !allow || allow.has(item.peerId);
    // 分区标题也可能来自不可见源：分区按「过滤后还有条目」保留
    const kept = secs
      .map((s) => ({ ...s, items: s.items.filter(allowed) }))
      .filter((s) => s.items.length > 0);
    const items: StageItem[] = [];
    const seen = new Set<string>();
    for (const s of kept) {
      for (const raw of s.items.slice(0, 3)) {
        if (seen.has(raw.urn)) continue;
        seen.add(raw.urn);
        items.push(toStageItem(raw));
      }
    }
    return { sections: kept, items };
  });
}

/** 分类块横滑预览：按「最新」排序取前 12 条（分类归属的源优先于传入的 peerId） */
export async function fetchCategoryPreview(
  peerId: string,
  categoryId: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  const page = await withSignal(opts, catalog({ peerId, categoryId, sort: "new" }));
  return page.items.slice(0, PREVIEW_COUNT).map(toBrowseItem);
}

/** 取整个分类（游标循环），供子分类过滤后再按 UI 口径分页 */
async function fetchAll(
  categoryId: string,
  sort: string,
  peerId?: string,
): Promise<PppItem[]> {
  const out: PppItem[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await catalog({ categoryId, sort, cursor, peerId });
    out.push(...page.items);
    if (!page.next) break;
    cursor = page.next;
  }
  return out;
}

/** 分类完整网格：子分类过滤 + 排序 + 游标分页（口径与 fixture 一致） */
export async function fetchCategoryGrid(
  query: GridQuery,
  opts: FetchOpts = {},
): Promise<GridPage> {
  const items = await withSignal(
    opts,
    fetchAll(query.categoryId, query.sort, query.peerId),
  );
  const filtered =
    query.sub === "全部" ? items : items.filter((i) => metaOf(i.id).sub === query.sub);
  const offsetRaw = query.cursor ? Number(query.cursor) : 0;
  const offset =
    Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
  const slice = filtered.slice(offset, offset + PAGE_SIZE);
  const nextCursor =
    offset + PAGE_SIZE < filtered.length ? String(offset + PAGE_SIZE) : null;
  return { items: slice.map(toBrowseItem), nextCursor };
}

/** 搜索：标题 / 作者 / 标签包含关键词即命中（runtime 本地扫描） */
export async function fetchSearch(
  peerId: string,
  q: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  const result = await withSignal(opts, search(q, { peerId }));
  return result.items.map(toBrowseItem);
}

/** 按 peerId + id 反查条目（片库历史续播用；同步面取自同一份 L0 文档） */
export function findBrowseItem(peerId: string, id: string): BrowseItem | undefined {
  if (peerId !== RUNTIME_PEER_ID) return undefined;
  const item = DOC.items.find((raw) => String(raw.id) === id);
  if (!item) return undefined;
  const normalized = normalizeItem(item, { peerId, riskLevel: "safe" });
  return normalized ? toBrowseItem(normalized) : undefined;
}

/* ---------------- 同步只读面（同一份 L0 文档；供 index.ts 的常量分支） ---------------- */

function normalizedAll(): PppItem[] {
  const out: PppItem[] = [];
  for (const raw of DOC.items) {
    const item = normalizeItem(raw, { peerId: RUNTIME_PEER_ID, riskLevel: "safe" });
    if (item) out.push(item);
  }
  return out;
}

const ALL_ITEMS: PppItem[] = normalizedAll();

/** 分区（= 文档分类），标题即分类名 */
export const docSections: PppSection[] = (DOC.categories ?? []).map((cat) => ({
  id: cat.id,
  title: cat.name ?? cat.label ?? cat.id,
  layout: "row",
  items: sorted(
    ALL_ITEMS.filter((i) => metaOf(i.id).categoryId === cat.id),
    "new",
  ).slice(0, PAGE_SIZE),
}));

/** 舞台条目（每分区首条，带文档内联的播放地址占位） */
export const docStageItems: StageItem[] = docSections
  .map((s) => s.items[0])
  .filter((i): i is PppItem => Boolean(i))
  .map((i) => ({ ...i, streamUrl: metaOf(i.id).streamUrl }));

/** 候选流（取第一条带播放地址的分集） */
export const docStreams: PppStream[] = (() => {
  const url = ALL_ITEMS.map((i) => metaOf(i.id).streamUrl).find((u) => u !== "");
  if (!url) return [];
  return [{ url, kind: "hls", format: "m3u8", codec: "h264", label: "示例流 720p" }];
})();

/** 详情样本（第一条带分集的条目，供门面 `fixtureDetail` 的 runtime 分支） */
export const docDetail: PppDetail = (() => {
  const withPlaylists = DOC.items.find(
    (raw) => Array.isArray(raw.playlists) && raw.playlists.length > 0,
  );
  const item = withPlaylists
    ? normalizeItem(withPlaylists, { peerId: RUNTIME_PEER_ID, riskLevel: "safe" })
    : ALL_ITEMS[0];
  if (!item) {
    return {
      urn: entryUri(RUNTIME_PEER_ID, ""),
      peerId: RUNTIME_PEER_ID,
      id: "",
      title: "",
      type: "short",
      riskLevel: "safe",
      playlists: [],
    };
  }
  const playlists = withPlaylists ? normalizePlaylists(withPlaylists.playlists) : [];
  return { ...item, playlists };
})();

/** 播放样本（与 `docStreams` 同源） */
export const docPlayback: PppPlayback = { streams: docStreams };