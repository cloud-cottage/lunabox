// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 本文件是 UI 与数据源之间唯一的缝；接 `@ppp0/runtime` 只改这里。
 *
 * 页面 / 组件一律 `from ".../data"`（本文件）取数据，不再直接 import `src/fixtures/*`。
 * **所有导出按 `getDataSource()` 分支** —— fixture 走原实现（行为与改造前逐字一致），
 * runtime 走 `src/data/runtimeProvider.ts`（`@ppp0/runtime` + 自造 L0 夹具 `e2e-src/l0-demo.json`，
 * peerId `demo-l0`）。runtime 分支的异步调用在首次使用时才懒初始化 runtime 单例
 * （`runtimeProvider.getRuntime()` 缓存同一个 Promise），fixture 档不会触发任何 runtime 代码。
 *
 * 分档在模块加载时定（`RUNTIME`）：设置页切档后刷新页面生效。
 */
import { entryUri } from "../ppp-addr";
import * as browseFixture from "../fixtures/browse";
import * as pppViewFixture from "../fixtures/ppp-view";
import { FIXTURES } from "../flags";
import { loadSettings, saveSettings } from "../state/settings";
import * as runtimeProvider from "./runtimeProvider";

/* ---------------- 数据源开关（落盘 → 接 runtime） ---------------- */

/** 数据源档位：fixture = 内置夹具；runtime = `@ppp0/runtime` */
export type DataSource = "fixture" | "runtime";

/** 读 `localStorage['flow.settings'].dataSource`，缺省 / 坏值一律 `fixture` */
export function getDataSource(): DataSource {
  return loadSettings().dataSource;
}

/** 只把开关存起来（合并写回 `flow.settings`；切档由设置页刷新页面后生效） */
export function setDataSource(next: DataSource): void {
  saveSettings({ dataSource: next });
}

/**
 * 本模块加载时的档位：fixture 走旧实现，runtime 走 runtimeProvider。
 *
 * **生产（`FIXTURES=false`）恒为 runtime** —— fixture 档就是「内置演示」这一档，
 * 演示数据没了，档位开关自然没有意义（设置页的数据源行也只在 FIXTURES 下出现）。
 */
const RUNTIME = FIXTURES ? getDataSource() === "runtime" : true;

/** 页面侧的档位读数（与本模块一致；别在页面里再读一遍 `getDataSource()`） */
export function isRuntimeData(): boolean {
  return RUNTIME;
}

/**
 * 把一个**已注册进 runtime** 的源登记进可浏览源集合（分类页的源分栏读它）。
 * 仅 runtime 档生效：fixture 档的集合是内置夹具，一个字都不动。
 * 启动恢复（`restoreL0Sources` / `attachHppPeer`）自己会登记，这里补的是
 * **导入成功的那一刻**（`installL0`）—— 否则「导进去了、分类分栏里却没有它」。
 */
export function registerBrowsePeer(peerId: string, name: string): void {
  if (!RUNTIME) return;
  const list = runtimeProvider.BROWSE_PEERS;
  if (!list.some((p) => p.peerId === peerId)) list.push({ peerId, name });
}

/** 懒初始化 runtime 单例（首次调用才建，Promise 缓存；fixture 档永不调用） */
export function getRuntime() {
  return runtimeProvider.getRuntime();
}

/* ---------------- L1 脚本源（hpp / ppp 插件）：源管理「脚本 URL」通道的落地口 ---------------- */

export type HppSourceInfo = runtimeProvider.HppSourceInfo;

/** 把一份 HPP 1.0 插件源码注册成 L1 peer（与 L0 共存；源码落盘，下次启动恢复） */
export const registerHppPeer = runtimeProvider.registerHppPeer;
export const saveL0Source = runtimeProvider.saveL0Source;
export const forgetL0Source = runtimeProvider.forgetL0Source;
export const forgetHppSource = runtimeProvider.forgetHppSource;

/** 源管理的启用 / 停用开关接到 runtime（fixture 档 no-op） */
export const setPeerEnabled = runtimeProvider.setPeerEnabled;

/* ---------------- 源管理「来源」占位文案（值与从前逐字一致，仅字面量挪到缝这一侧） ---------------- */

export const FIXTURE_ORIGIN_BROWSE = RUNTIME
  ? "e2e-src/l0-demo.json（自造 L0 静态夹具 · @ppp0/runtime）"
  : "src/fixtures/browse.ts（内置 fixture）";
export const FIXTURE_ORIGIN_STAGE = RUNTIME
  ? "e2e-src/l0-demo.json（自造 L0 静态夹具 · @ppp0/runtime）"
  : "src/fixtures/ppp-view.ts（内置 fixture）";

/* ---------------- browse（分类 / 搜索） ---------------- */

export type BrowsePeer = browseFixture.BrowsePeer;
export type CategoryIcon = browseFixture.CategoryIcon;
export type BrowseCategory = browseFixture.BrowseCategory;
export type SortKey = browseFixture.SortKey;
export type FetchOpts = browseFixture.FetchOpts;
export type BrowseItem = browseFixture.BrowseItem;
export type GridQuery = browseFixture.GridQuery;
export type GridPage = browseFixture.GridPage;

/** runtime 形状的分页页（fixture 分支由 `GridPage` / 分区切片拼出） */
export type DataPage<T> = { items: T[]; next: string | null; total?: number };

export const BROWSE_PEERS: BrowsePeer[] = RUNTIME
  ? runtimeProvider.BROWSE_PEERS
  : browseFixture.BROWSE_PEERS;
export const BROWSE_CATEGORIES: BrowseCategory[] = RUNTIME
  ? runtimeProvider.BROWSE_CATEGORIES
  : browseFixture.BROWSE_CATEGORIES;

/** 按 peerId + id 反查条目（片库历史续播用） */
export function findBrowseItem(peerId: string, id: string): BrowseItem | undefined {
  return RUNTIME
    ? runtimeProvider.findBrowseItem(peerId, id)
    : browseFixture.findBrowseItem(peerId, id);
}

/**
 * M2d：可搜源集合（`Search.tsx` 的搜索范围只认它）：
 *  - runtime 档 = `activePeers()` 且支持 `search`（活源，注册表里没进 runtime 的源不进来）；
 *  - fixture 档 = 内置 `BROWSE_PEERS`（与 L1 注册口径一致）。
 * 异步：首帧可先用同步兜底，返回后以本函数结果为准。
 */
export function listLivePeers(): Promise<string[]> {
  return RUNTIME
    ? runtimeProvider.listLivePeers()
    : Promise.resolve(browseFixture.BROWSE_PEERS.map((p) => p.peerId));
}

/** 判定是否 AbortError（切源 / 换查询的过期响应丢弃用）。
 * 实现内联于此（不再经 fixtures/browse），这样生产档才能把 fixture 模块整棵摇掉。 */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** 取数失败的可归因文案：`错误码 · 上游 host · 耗时 · message`（分类 / 首页 / 搜索同一口径） */
export {
  failureText,
  errorCodeOf,
  upstreamHostOf,
  /** P0-1：错误码 → 提示 + 动作（表与解析都在 failure.ts，页面只读这里） */
  FAILURE_ADVICE,
  adviceOf,
  isRetryNow,
  /** P0-2：播放地址可达性判定与文案 */
  unreachableStreamHost,
  unreachableStreamText,
  isIpv6DirectStream,
  IPV6_DIRECT_HINT,
  IPV6_DIRECT_FAIL_HINT,
  ipv6DirectHint,
  carrierOfStream,
} from "./failure";
export type { FailureAdvice, FailureAction, AdviceContext } from "./failure";

/** 分类块横滑预览：按「最新」排序取前 12 条 */
export function fetchCategoryPreview(
  peerId: string,
  categoryId: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  return RUNTIME
    ? runtimeProvider.fetchCategoryPreview(peerId, categoryId, opts)
    : browseFixture.fetchCategoryPreview(peerId, categoryId, opts);
}

/** 分类完整网格：子分类过滤 + 排序 + 游标分页 */
export function fetchCategoryGrid(query: GridQuery, opts: FetchOpts = {}): Promise<GridPage> {
  return RUNTIME
    ? runtimeProvider.fetchCategoryGrid(query, opts)
    : browseFixture.fetchCategoryGrid(query, opts);
}

/** 搜索：标题 / 作者包含关键词即命中，按热度排序 */
export function fetchSearch(
  peerId: string,
  q: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  return RUNTIME
    ? runtimeProvider.fetchSearch(peerId, q, opts)
    : browseFixture.fetchSearch(peerId, q, opts);
}

/**
 * 分类列表（分类页首屏；runtime 档 = `runtime.categories()`）。
 * 传 `peerId` ⇒ 只取该源的分类（分类页切源时必须传，否则会把别的源分类套过来）。
 */
export function fetchCategories(peerId?: string): Promise<BrowseCategory[]> {
  return RUNTIME
    ? runtimeProvider.fetchCategories(peerId)
    : Promise.resolve(browseFixture.BROWSE_CATEGORIES);
}

/* ---------------- ppp-view（首页舞台 / 详情 / 播放） ---------------- */

export type RiskLevel = pppViewFixture.RiskLevel;
export type PppImage = pppViewFixture.PppImage;
export type PppItem = pppViewFixture.PppItem;
export type PppStream = pppViewFixture.PppStream;
export type PppEpisode = pppViewFixture.PppEpisode;
export type PppPlaylist = pppViewFixture.PppPlaylist;
export type PppDetail = pppViewFixture.PppDetail;
export type PppSection = pppViewFixture.PppSection;
export type PppSubtitle = pppViewFixture.PppSubtitle;
export type PppPlayback = pppViewFixture.PppPlayback;
export type StageItem = pppViewFixture.StageItem;

export const fixtureSections: PppSection[] = RUNTIME
  ? runtimeProvider.docSections
  : pppViewFixture.fixtureSections;
export const fixtureDetail: PppDetail = RUNTIME
  ? runtimeProvider.docDetail
  : pppViewFixture.fixtureDetail;
export const fixtureStreams: PppStream[] = RUNTIME
  ? runtimeProvider.docStreams
  : pppViewFixture.fixtureStreams;
export const fixturePlayback: PppPlayback = RUNTIME
  ? runtimeProvider.docPlayback
  : pppViewFixture.fixturePlayback;
export const fixtureStageItems: StageItem[] = RUNTIME
  ? runtimeProvider.docStageItems
  : pppViewFixture.fixtureStageItems;
/** `?subs=1` 字幕测试钩子（两档同一份自造 VTT，非内容数据）。
 * 生产档没有夹具字幕 → 空数组（钩子仍在，只是不挂轨）。 */
export const fixtureWithSubs: PppDetail & { subtitles: PppSubtitle[] } = FIXTURES
  ? pppViewFixture.fixtureWithSubs
  : { ...fixtureDetail, subtitles: [] };

/* ---------------- runtime 形状的公开方法（fixture 档给等价实现，签名与 runtime 档一致） ---------------- */

/** 分区（首页分区；runtime 档 = `runtime.home()` 的 sections） */
export function sections(): Promise<PppSection[]> {
  return RUNTIME ? runtimeProvider.sections() : Promise.resolve(pppViewFixture.fixtureSections);
}

/** 分区更多（游标原样透传） */
export function listSection(
  sectionId: string,
  cursor: string | null = null,
): Promise<DataPage<PppItem>> {
  if (!RUNTIME) {
    const section = pppViewFixture.fixtureSections.find((s) => s.id === sectionId);
    if (!section) return Promise.reject(new Error(`未知分区：${sectionId}`));
    const start = cursor ? Number(cursor) : 0;
    const from = Number.isFinite(start) && start > 0 ? Math.floor(start) : 0;
    const items = section.items.slice(from, from + PAGE_SIZE);
    return Promise.resolve({
      items,
      next: from + PAGE_SIZE < section.items.length ? String(from + PAGE_SIZE) : null,
    });
  }
  return runtimeProvider.listSection(sectionId, cursor);
}

/** 分类列表（runtime 档 = `runtime.categories()`） */
export function categories(): Promise<{ peerId: string; categories: { id: string; label: string }[] }> {
  if (RUNTIME) return runtimeProvider.categories();
  return Promise.resolve({
    peerId: BROWSE_PEERS[0]?.peerId ?? "",
    categories: browseFixture.BROWSE_CATEGORIES.map((c) => ({ id: c.id, label: c.name })),
  });
}

/** 分类网格 / 排序（游标原样透传） */
export function catalog(params: {
  categoryId?: string;
  sort?: string;
  cursor?: string | null;
  peerId?: string;
} = {}): Promise<DataPage<PppItem>> {
  if (RUNTIME) return runtimeProvider.catalog(params);
  const query: GridQuery = {
    peerId: params.peerId ?? BROWSE_PEERS[0]?.peerId ?? "",
    categoryId: params.categoryId ?? BROWSE_CATEGORIES[0]?.id ?? "",
    sub: "全部",
    sort: asSortKey(params.sort),
    cursor: params.cursor ?? null,
  };
  return browseFixture.fetchCategoryGrid(query).then((page) => ({
    items: page.items.map(browseToPppItem),
    next: page.nextCursor,
  }));
}

/** 搜索（单源档传 peerId） */
export function search(
  query: string,
  options: { peerId?: string; cursor?: string | null } = {},
): Promise<{ peerId: string | null; items: PppItem[]; next: string | null }> {
  if (RUNTIME) return runtimeProvider.search(query, options);
  const peerId = options.peerId ?? BROWSE_PEERS[0]?.peerId ?? "";
  return browseFixture.fetchSearch(peerId, query).then((items) => ({
    peerId,
    items: items.map(browseToPppItem),
    next: null,
  }));
}

/** 详情（urn：`ppp://peer/item[#ep]`；fixture 档按 urn 反查内置分区条目） */
export function getDetail(urn: string): Promise<PppDetail> {
  if (RUNTIME) return runtimeProvider.getDetail(urn);
  const all = pppViewFixture.fixtureSections.flatMap((s) => s.items);
  const item = all.find((i) => urn === i.urn || urn.startsWith(`${i.urn}#`));
  if (!item) return Promise.reject(new Error(`不是有效的 PPP 地址：${urn}`));
  return Promise.resolve({ ...pppViewFixture.fixtureDetail, ...item });
}

/** 播放地址（严格绑定 peer；fixture 档给内置候选流） */
export function getPlayback(_urn: string): Promise<PppPlayback> {
  if (RUNTIME) return runtimeProvider.getPlayback(_urn);
  return Promise.resolve(pppViewFixture.fixturePlayback);
}

/* ---------------- M2d：封面解密 + 熔断观测（两档同一入口） ---------------- */

/**
 * 封面解析：runtime 档真解密（带 AES-CBC transform 的封面 → `blob:` / `data:`），
 * fixture 档原样返回（夹具不带 transform，行为与改动前一致）。
 * 失败一律 reject —— UI 侧降级成占位块，不白块、不报错。
 */
export function resolveCover(
  peerId: string,
  image: PppImage | string | undefined,
): Promise<string | undefined> {
  if (!RUNTIME) {
    return Promise.resolve(typeof image === "string" ? image : image?.url);
  }
  return runtimeProvider.resolveCover(peerId, image);
}

/** 熔断诊断行（设置页「网络 · 诊断」） */
export type BreakerRow = runtimeProvider.BreakerRow;
/** 诊断区逐行展示的能力面 */
export const DIAG_CAPABILITIES = runtimeProvider.DIAG_CAPABILITIES;

/** 每个 peer × 能力的熔断快照（fixture 档没有 runtime → 空表） */
export function listBreakerRows(): Promise<BreakerRow[]> {
  return RUNTIME ? runtimeProvider.listBreakerRows() : Promise.resolve([]);
}

/** 「清空熔断 / 缓存」：runtime 档调 `clearCache()` 并重建单例（熔断回闭）；fixture 档 no-op */
export function clearRuntimeCaches(): Promise<void> {
  return RUNTIME ? runtimeProvider.clearRuntimeCaches() : Promise.resolve();
}

/**
 * 熔断冷却的「下次允许时间」（ms epoch）：**同步**读，失败面据此写出「Ns 后可试」。
 * 拿不到（fixture 档 / runtime 未就绪 / 该源没有打开的熔断）= null ⇒ 文案不写秒数。
 */
export function breakerRetryAt(peerId: string | undefined | null): number | null {
  return RUNTIME ? runtimeProvider.breakerRetryAt(peerId) : null;
}

/** 首页舞台（分区 + 每分区首条；两档同构） */
/**
 * 首页舞台：分区 + 候选条目池。
 * `visiblePeerIds` 只对 runtime 档生效（fixture 档是内置演示，无源可见性概念）：
 * 首页默认舞台要在「当前模式可见的源」里随机，池子必须先按可见源过滤。
 */
export function fetchStage(
  visiblePeerIds?: readonly string[],
): Promise<{ sections: PppSection[]; items: StageItem[] }> {
  if (RUNTIME) return runtimeProvider.fetchStage(visiblePeerIds);
  return Promise.resolve({
    sections: pppViewFixture.fixtureSections,
    items: pppViewFixture.fixtureStageItems,
  });
}

/* ---------------- fixture 分支的内部小工具 ---------------- */

const PAGE_SIZE = 10;

function asSortKey(sort: string | undefined): SortKey {
  return sort === "hot" || sort === "name" ? sort : "new";
}

/** fixture 浏览条目 → PPP 视图条目（fixture 浏览条目不带 PPP 视图的可选字段） */
function browseToPppItem(item: BrowseItem): PppItem {
  return {
    urn: entryUri(item.peerId, item.id),
    peerId: item.peerId,
    id: item.id,
    title: item.title,
    type: item.type,
    riskLevel: item.riskLevel,
  };
}
