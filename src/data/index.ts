/**
 * 本文件是 UI 与数据源之间唯一的缝；以后接 `@ppp/runtime` 只改这里。
 *
 * M2a：页面 / 组件一律 `from ".../data"`（本文件）取数据，不再直接 import `src/fixtures/*`。
 * 本单只换入口 —— 所有函数签名、常量与返回值与原 fixtures 逐字一致（常量为同一引用），
 * 不新增功能、不改文案、不改 DOM，行为零变化。
 * `DataSource` 开关本单只落盘（`flow.settings.dataSource`，默认 `fixture`），
 * runtime 接入留给后续分片。
 */
import * as browseFixture from "../fixtures/browse";
import * as pppViewFixture from "../fixtures/ppp-view";
import { loadSettings, saveSettings } from "../state/settings";

/* ---------------- 数据源开关（占位：本单只存不接） ---------------- */

/** 数据源档位：fixture = 内置夹具；runtime = `@ppp/runtime`（本单未接） */
export type DataSource = "fixture" | "runtime";

/** 读 `localStorage['flow.settings'].dataSource`，缺省 / 坏值一律 `fixture` */
export function getDataSource(): DataSource {
  return loadSettings().dataSource;
}

/** 只把开关存起来（合并写回 `flow.settings`；本单不接 runtime、不广播、不触发加载） */
export function setDataSource(next: DataSource): void {
  saveSettings({ dataSource: next });
}

/* ---------------- 源管理「来源」占位文案（值与从前逐字一致，仅字面量挪到缝这一侧） ---------------- */

export const FIXTURE_ORIGIN_BROWSE = "src/fixtures/browse.ts（内置 fixture）";
export const FIXTURE_ORIGIN_STAGE = "src/fixtures/ppp-view.ts（内置 fixture）";

/* ---------------- browse（分类 / 搜索）：转调 `src/fixtures/browse` ---------------- */

export type BrowsePeer = browseFixture.BrowsePeer;
export type CategoryIcon = browseFixture.CategoryIcon;
export type BrowseCategory = browseFixture.BrowseCategory;
export type SortKey = browseFixture.SortKey;
export type FetchOpts = browseFixture.FetchOpts;
export type BrowseItem = browseFixture.BrowseItem;
export type GridQuery = browseFixture.GridQuery;
export type GridPage = browseFixture.GridPage;

export const BROWSE_PEERS: BrowsePeer[] = browseFixture.BROWSE_PEERS;
export const BROWSE_CATEGORIES: BrowseCategory[] = browseFixture.BROWSE_CATEGORIES;

/** 按 peerId + id 反查条目（片库历史续播用） */
export function findBrowseItem(peerId: string, id: string): BrowseItem | undefined {
  return browseFixture.findBrowseItem(peerId, id);
}

/** 判定是否 AbortError（切源 / 换查询的过期响应丢弃用） */
export function isAbortError(err: unknown): boolean {
  return browseFixture.isAbortError(err);
}

/** 分类块横滑预览：按「最新」排序取前 12 条 */
export function fetchCategoryPreview(
  peerId: string,
  categoryId: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  return browseFixture.fetchCategoryPreview(peerId, categoryId, opts);
}

/** 分类完整网格：子分类过滤 + 排序 + 游标分页 */
export function fetchCategoryGrid(query: GridQuery, opts: FetchOpts = {}): Promise<GridPage> {
  return browseFixture.fetchCategoryGrid(query, opts);
}

/** 搜索：标题 / 作者包含关键词即命中，按热度排序 */
export function fetchSearch(
  peerId: string,
  q: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  return browseFixture.fetchSearch(peerId, q, opts);
}

/* ---------------- ppp-view（首页舞台 / 详情 / 播放）：转调 `src/fixtures/ppp-view` ---------------- */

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

export const fixtureSections: PppSection[] = pppViewFixture.fixtureSections;
export const fixtureDetail: PppDetail = pppViewFixture.fixtureDetail;
export const fixtureStreams: PppStream[] = pppViewFixture.fixtureStreams;
export const fixturePlayback: PppPlayback = pppViewFixture.fixturePlayback;
export const fixtureStageItems: StageItem[] = pppViewFixture.fixtureStageItems;
export const fixtureWithSubs: PppDetail & { subtitles: PppSubtitle[] } =
  pppViewFixture.fixtureWithSubs;
