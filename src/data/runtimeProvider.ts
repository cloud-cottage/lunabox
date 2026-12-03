/**
 * M2b：runtime 适配器 —— `src/data/index.ts` 的 **runtime 分支**实现。
 *
 * 职责：
 *  1. `createRuntime()`：`new PppRuntime()` + 用 `parseStaticDoc` / `createStaticPeer`
 *     把自造 L0 夹具 `e2e-src/l0-demo.json` 注册成 peer（peerId 固定 `demo-l0`）；
 *     `getRuntime()` 是懒初始化单例，Promise 缓存，重复调用只初始化一次。
 *  2. 导出与 fixture 门面**同名同签名**的 UI 函数（`fetchCategoryGrid` / `fetchSearch` /
 *     `fetchCategories` / `fetchStage` / `getDetail` / `getPlayback` …）与 runtime 形状的
 *     `sections / listSection / categories / catalog / search / getDetail / getPlayback`，
 *     内部一律调 `@ppp/runtime`，再用本文件的转换函数映射成 UI 现有数据结构。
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
 */
import {
  PppError,
  isControlError,
  isPppError,
  normalizeItem,
  normalizePlaylists,
  type PppCategory,
  type PppDetail,
  type PppItem,
  type PppPage,
  type PppPlayback,
  type PppSection,
  type PppStream,
  type PeerAdapter,
  type RiskLevel,
} from "@ppp/core";
import {
  PppRuntime,
  createStaticPeer,
  parseStaticDoc,
  type StaticDocLike,
  type StaticPeer,
} from "@ppp/runtime";
import l0Demo from "../../e2e-src/l0-demo.json";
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

const DOC = l0Demo as unknown as L0Doc;

/** 固定 peerId（验收口径：`demo-l0`） */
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
  return "http://127.0.0.1:5316/e2e-src/l0-demo.json";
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
 * - 其余 `PppError`：换成 `Error`，但 **`cause` 原样带走**（熔断的 `cause.circuitOpen` 保留）；
 * - 其它已是 `Error` 的：原样返回。
 */
export function uiErrorOf(err: unknown): unknown {
  if (isControlError(err)) return err;
  if (isPppError(err)) {
    const mapped = new Error(err.message);
    mapped.name = "PppError";
    const withCode = mapped as Error & { code?: string; cause?: unknown };
    withCode.code = err.code;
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
 * 自造 L0 夹具的出口策略：允许 `http:` 与回环地址 —— 夹具播放地址是
 * `http://127.0.0.1:5316/demo.m3u8`（本地占位，仅此一个已注册 peer 用得上）。
 * 不标 `insecure`：per-source 的 insecure 只放宽 scheme、反而会禁掉回环。
 */
function runtimeOptions() {
  return { allowHttp: true, allowPrivateHosts: true };
}

export function createRuntime(): Promise<PppRuntime> {
  const url = docUrl();
  const parsed: StaticDocLike & { url: string } = parseStaticDoc(DOC, url);
  return createStaticPeer(parsed, {
    url,
    pageSize: DOC.items.length,
    policy: { allowHttp: true, allowPrivateHosts: true },
    insecure: false,
  }).then((base) => {
    const runtime = new PppRuntime(runtimeOptions());
    runtime.registerPeer(createDemoPeer(base, parsed));
    syncAdult(runtime);
    return runtime;
  });
}

/** 懒初始化单例：首次调用才建 runtime，之后复用同一个 Promise */
export function getRuntime(): Promise<PppRuntime> {
  if (!runtimePromise) runtimePromise = createRuntime();
  return runtimePromise;
}

/** 成人门槛与设置页联动（`gray` 源默认不可见；每次调用前同步一次，代价可忽略） */
function syncAdult(runtime: PppRuntime): void {
  try {
    runtime.setAdultEnabled(loadSettings().adult);
  } catch {
    /* 存储不可用 → 保持 runtime 默认（关） */
  }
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

/** 首页分区（`runtime.home()` → `HomeResult.sections`） */
export async function sections(): Promise<PppSection[]> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(runtime.home({ peerId: RUNTIME_PEER_ID })).then((r) => r.sections);
}

/** 分区更多（游标原样透传） */
export async function listSection(
  sectionId: string,
  cursor: string | null = null,
  peerId: string = RUNTIME_PEER_ID,
): Promise<PppPage<PppItem>> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(runtime.listSection(sectionId, cursor, { peerId })).then((r) => r.page);
}

/** 分类列表（`runtime.categories()`） */
export async function categories(): Promise<{ peerId: string; categories: PppCategory[] }> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(runtime.categories({ peerId: RUNTIME_PEER_ID }));
}

/** 分类网格 / 排序（游标原样透传） */
export async function catalog(params: {
  categoryId?: string;
  sort?: string;
  cursor?: string | null;
  peerId?: string;
} = {}): Promise<PppPage<PppItem>> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(
    runtime.catalog({ peerId: RUNTIME_PEER_ID, ...params }),
  ).then((r) => r.page);
}

/** 搜索（单源档传 peerId；runtime 内部做本地子串扫描） */
export async function search(
  query: string,
  options: { peerId?: string; cursor?: string | null } = {},
): Promise<{ peerId: string | null; items: PppItem[]; next: string | null }> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(runtime.search(query, { peerId: RUNTIME_PEER_ID, ...options })).then((r) => ({
    peerId: r.peerId,
    items: r.items,
    next: r.next,
  }));
}

/** 详情（urn：`ppp://peer/item[#ep]`） */
export async function getDetail(urn: string): Promise<PppDetail> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(runtime.detail(urn));
}

/** 播放地址（严格绑定 peer，不跨源重试） */
export async function getPlayback(urn: string): Promise<PppPlayback> {
  const runtime = await getRuntime();
  syncAdult(runtime);
  return run(runtime.playback(urn));
}

/* ---------------- UI 门面形状（与 fixture 门面同名同签名） ---------------- */

export const BROWSE_PEERS: BrowsePeer[] = [{ peerId: RUNTIME_PEER_ID, name: RUNTIME_PEER_NAME }];

export const BROWSE_CATEGORIES: BrowseCategory[] = (DOC.categories ?? []).map((c) =>
  toBrowseCategory({ id: c.id, label: c.label ?? c.name ?? c.id }),
);

/** 分类页：分类列表走 `runtime.categories()` */
export async function fetchCategories(): Promise<BrowseCategory[]> {
  const { categories: list } = await categories();
  return list.map(toBrowseCategory);
}

/** 首页舞台：分区 + 每分区首条（`streamUrl` 留空，等 `getPlayback` 回填） */
export async function fetchStage(): Promise<{ sections: PppSection[]; items: StageItem[] }> {
  const secs = await sections();
  const items = secs
    .map((s) => s.items[0])
    .filter((i): i is PppItem => Boolean(i))
    .map(toStageItem);
  return { sections: secs, items };
}

/** 分类块横滑预览：按「最新」排序取前 12 条 */
export async function fetchCategoryPreview(
  peerId: string,
  categoryId: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  void peerId;
  const page = await withSignal(opts, catalog({ categoryId, sort: "new" }));
  return page.items.slice(0, PREVIEW_COUNT).map(toBrowseItem);
}

/** 取整个分类（游标循环），供子分类过滤后再按 UI 口径分页 */
async function fetchAll(categoryId: string, sort: string): Promise<PppItem[]> {
  const out: PppItem[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await catalog({ categoryId, sort, cursor });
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
  const items = await withSignal(opts, fetchAll(query.categoryId, query.sort));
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
      urn: `ppp://${RUNTIME_PEER_ID}/`,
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
