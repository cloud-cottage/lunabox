// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * UI-3a：分类 / 搜索的 fixture 数据 +「模拟网络」请求层。
 *
 * 内容红线：全部为「示例…」式占位文案，不含任何真实站点 / 真实剧集信息。
 * 多源：自造三个 fixture peer —— 演示源 A / 演示源 B（源分栏、切源、综合合并验收用）
 * + 演示源 Gray（gray 源，只用于验「隐藏模式下可见」：1 个分类 3 条目）。
 *
 * 请求层用 setTimeout 模拟延迟 + AbortController 取消：
 *  - 切源 / 换查询 / 换子分类时旧请求会被 abort，过期响应一律丢弃；
 *  - 各分类块、各源独立请求，互不牵连；
 *  - 真实实现接入 PPP Runtime 后，只需替换本文件里的 fetchXxx 实现，页面组件无需改动。
 *
 * 失败注入（只为验收「独立重试 / 单源失败只影响自己分栏」两条路径，真实现由网络错误触发）：
 *  URL 带 `?fail=<id>[,<id>]` 时，对应 id 的请求在第 1 次 attempt 必失败，重试即成功。
 */
import type { PppImage, RiskLevel } from "./ppp-view";

export type BrowsePeer = { peerId: string; name: string };

/** gray 源 peerId（只在隐藏模式可见；与 BUILTIN_SOURCES 的 risk 口径一致） */
export const GRAY_PEER_ID = "demo-gray";

/** 三个自造源 peer（fixture，不指向任何真实站点） */
export const BROWSE_PEERS: BrowsePeer[] = [
  { peerId: "demo-a", name: "演示源 A" },
  { peerId: "demo-b", name: "演示源 B" },
  { peerId: GRAY_PEER_ID, name: "演示源 Gray" },
];

export type CategoryIcon = "tv" | "film" | "short" | "doc";

export type BrowseCategory = {
  id: string;
  name: string;
  desc: string;
  icon: CategoryIcon;
  /** 子分类（首项固定为「全部」） */
  subs: string[];
};

export const BROWSE_CATEGORIES: BrowseCategory[] = [
  {
    id: "cat-series",
    name: "剧集",
    desc: "分集连载的占位条目（示例数据，非真实内容）",
    icon: "tv",
    subs: ["全部", "示例子类甲", "示例子类乙"],
  },
  {
    id: "cat-movie",
    name: "电影",
    desc: "单片长度的占位条目（示例数据，非真实内容）",
    icon: "film",
    subs: ["全部", "示例子类甲", "示例子类乙"],
  },
  {
    id: "cat-short",
    name: "短片",
    desc: "短时长的占位条目（示例数据，非真实内容）",
    icon: "short",
    subs: ["全部", "示例子类甲", "示例子类乙"],
  },
  {
    id: "cat-doc",
    name: "纪录片",
    desc: "非虚构题材占位条目（示例数据，非真实内容）",
    icon: "doc",
    subs: ["全部", "示例子类甲", "示例子类乙"],
  },
];

export type SortKey = "new" | "hot" | "name";

export type FetchOpts = {
  signal?: AbortSignal;
  /** 第几次尝试（>1 即重试；失败注入只作用于第 1 次） */
  attempt?: number;
};

export type BrowseItem = {
  /** `${peerId}-${catId}-${nn}`：跨源唯一，切源断言靠它识别旧源数据 */
  id: string;
  peerId: string;
  categoryId: string;
  sub: string;
  title: string;
  type: string;
  /** 封面样式键（fixture 无外链图片；undefined = 该条无封面） */
  cover?: string;
  /**
   * M2d：真实封面（runtime 档才有）——带 `transform` 的封面由门面 `resolveCover`
   * 解密成 blob:/data: 再给 `<img>`；fixture 档恒为 undefined（保持原占位块）。
   */
  coverImage?: PppImage | string;
  /** 有则显示「更新」标记 */
  updated?: boolean;
  author?: string;
  playCount?: number;
  likeCount?: number;
  riskLevel: RiskLevel;
  streamUrl: string;
  /** 排序键：越大越新 */
  addedAt: number;
  /** 排序键：越大越热 */
  hot: number;
};

/** 每分类条目数（24 = 3 个排列互质的排序键各自唯一） */
const ITEMS_PER_CATEGORY = 24;
/** 横滑预览取前 N 条（网格里才是全量） */
const PREVIEW_COUNT = 12;
/** 游标分页每页条数 */
const PAGE_SIZE = 10;
/** 本地自测流（M1 静态源，非真实站点） */
const STREAM_URL = "http://127.0.0.1:5297/index.m3u8";

const TYPE_BY_ICON: Record<CategoryIcon, string> = {
  tv: "series",
  film: "movie",
  short: "short",
  doc: "doc",
};

const SORTERS: Record<SortKey, (a: BrowseItem, b: BrowseItem) => number> = {
  new: (a, b) => b.addedAt - a.addedAt,
  hot: (a, b) => b.hot - a.hot,
  name: (a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"),
};

function sortItems(items: BrowseItem[], sort: SortKey): BrowseItem[] {
  const arr = [...items];
  arr.sort(SORTERS[sort]);
  return arr;
}

/**
 * 生成一个源一个分类下的条目。
 * 三个排序键各自是 0..23 的排列（与 n 互质的倍数），因此「最新 / 热度 / 名称」
 * 三档的首条互不相同 —— 排序切换的验收断言因此是真变化。
 * 演示源 B 缺 num%6==0 的 4 条 → 综合合并时来源数有 1 也有 2。
 * （demo-gray 不走本函数：它只有 1 个分类 3 条目，见 buildGrayItems。）
 */
function buildItems(peerId: string, cat: BrowseCategory, catIndex: number): BrowseItem[] {
  const isSecond = peerId !== BROWSE_PEERS[0].peerId;
  const out: BrowseItem[] = [];
  for (let n = 1; n <= ITEMS_PER_CATEGORY; n += 1) {
    const num = ((n * 7) % ITEMS_PER_CATEGORY) + 1;
    if (isSecond && num % 6 === 0) continue;
    const nn = String(num).padStart(2, "0");
    out.push({
      id: `${peerId}-${cat.id}-${nn}`,
      peerId,
      categoryId: cat.id,
      sub: cat.subs[1 + (n % 2)],
      title: `示例${cat.name} ${nn}`,
      type: TYPE_BY_ICON[cat.icon],
      cover: n % 4 === 0 ? undefined : ["a", "b", "c"][(n + catIndex) % 3],
      updated: n % 3 === 1,
      author: n % 2 === 0 ? `示例作者 ${(n % 5) + 1}` : undefined,
      playCount: n % 3 === 0 ? undefined : 800 + ((n * 13) % ITEMS_PER_CATEGORY) * 37,
      likeCount: n % 2 === 1 ? undefined : 30 + ((n * 7) % ITEMS_PER_CATEGORY) * 5,
      riskLevel: "safe",
      streamUrl: STREAM_URL,
      addedAt: (n * 5) % ITEMS_PER_CATEGORY,
      hot: (n * 13) % ITEMS_PER_CATEGORY,
    });
  }
  return out;
}

const indexCache = new Map<string, BrowseItem[]>();

/**
 * gray 源夹具（demo-gray）：**只用于验「隐藏模式下可见」** —— 恰好 1 个分类（剧集）× 3 条目，
 * `riskLevel: "gray"`；普通 / 无痕下被 `visibleSources()` / `isSourceVisible()` 挡在界面外，
 * 只有隐藏态才进首页源集合 / 分类分栏 / 搜索范围。
 */
function buildGrayItems(): BrowseItem[] {
  const cat = BROWSE_CATEGORIES[0];
  return [1, 2, 3].map((n) => {
    const nn = String(n).padStart(2, "0");
    return {
      id: `${GRAY_PEER_ID}-${cat.id}-${nn}`,
      peerId: GRAY_PEER_ID,
      categoryId: cat.id,
      sub: cat.subs[1],
      title: `示例灰源 ${nn}`,
      type: TYPE_BY_ICON[cat.icon],
      cover: ["a", "b", "c"][(n + 1) % 3],
      updated: n === 1,
      riskLevel: "gray" as RiskLevel,
      streamUrl: STREAM_URL,
      addedAt: n,
      hot: 4 - n,
    };
  });
}

/** 某源的全量条目索引（4 个分类拼接，惰性缓存；demo-gray 只有 1 个分类 3 条目） */
function itemIndex(peerId: string): BrowseItem[] {
  let cached = indexCache.get(peerId);
  if (!cached) {
    cached =
      peerId === GRAY_PEER_ID
        ? buildGrayItems()
        : BROWSE_CATEGORIES.flatMap((cat, i) => buildItems(peerId, cat, i));
    indexCache.set(peerId, cached);
  }
  return cached;
}

/**
 * 按 peerId + id 反查条目（UI-3b 片库历史续播用：
 * `search:<peerId>/<id>#…` 形态的 urn 要能找回 streamUrl，不改任何请求行为）。
 */
export function findBrowseItem(
  peerId: string,
  id: string,
): BrowseItem | undefined {
  return itemIndex(peerId).find((i) => i.id === id);
}

function abortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** URL 上的失败注入（仅第 1 次 attempt 生效，重试即成功） */
function injectedFailure(id: string, attempt: number): boolean {
  if (attempt > 1) return false;
  try {
    const raw = new URLSearchParams(window.location.search).get("fail") ?? "";
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .includes(id);
  } catch {
    return false;
  }
}

/** 模拟一次网络往返：延迟 ms 后交付；signal abort 则以 AbortError 拒绝 */
function simulate<T>(ms: number, signal: AbortSignal | undefined, make: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    let timer = 0;
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(abortError());
    };
    timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      try {
        resolve(make());
      } catch (err) {
        reject(err);
      }
    }, ms);
    signal?.addEventListener("abort", onAbort);
  });
}

/** 分类块横滑预览：按「最新」排序取前 12 条 */
export function fetchCategoryPreview(
  peerId: string,
  categoryId: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  const attempt = opts.attempt ?? 1;
  const idx = Math.max(0, BROWSE_CATEGORIES.findIndex((c) => c.id === categoryId));
  const ms = 140 + idx * 55 + (peerId === BROWSE_PEERS[0].peerId ? 0 : 40);
  return simulate(ms, opts.signal, () => {
    if (injectedFailure(categoryId, attempt)) {
      throw new Error(`${categoryId} 加载失败（演示注入）`);
    }
    const items = itemIndex(peerId).filter((i) => i.categoryId === categoryId);
    return sortItems(items, "new").slice(0, PREVIEW_COUNT);
  });
}

export type GridQuery = {
  peerId: string;
  categoryId: string;
  sub: string;
  sort: SortKey;
  /** 游标（上一页返回的 nextCursor）；缺省 = 第一页 */
  cursor?: string | null;
};

export type GridPage = { items: BrowseItem[]; nextCursor: string | null };

/** 分类完整网格：子分类过滤 + 排序 + 游标分页 */
export function fetchCategoryGrid(query: GridQuery, opts: FetchOpts = {}): Promise<GridPage> {
  const attempt = opts.attempt ?? 1;
  return simulate(220, opts.signal, () => {
    if (injectedFailure(query.categoryId, attempt)) {
      throw new Error(`${query.categoryId} 加载失败（演示注入）`);
    }
    const all = itemIndex(query.peerId).filter(
      (i) =>
        i.categoryId === query.categoryId &&
        (query.sub === "全部" || i.sub === query.sub),
    );
    const sorted = sortItems(all, query.sort);
    const parsed = query.cursor ? Number(query.cursor) : 0;
    const offset = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
    const items = sorted.slice(offset, offset + PAGE_SIZE);
    const nextCursor =
      offset + PAGE_SIZE < sorted.length ? String(offset + PAGE_SIZE) : null;
    return { items, nextCursor };
  });
}

/** 各源独立到达（A 快 B 慢，验收「独立渲染」用） */
function searchDelayMs(peerId: string): number {
  return peerId === BROWSE_PEERS[0].peerId ? 260 : 640;
}

/** 搜索：标题 / 作者包含关键词即命中，按热度排序 */
export function fetchSearch(
  peerId: string,
  q: string,
  opts: FetchOpts = {},
): Promise<BrowseItem[]> {
  const attempt = opts.attempt ?? 1;
  const term = q.trim();
  return simulate(searchDelayMs(peerId), opts.signal, () => {
    if (injectedFailure(peerId, attempt)) {
      throw new Error(`${peerId} 搜索失败（演示注入）`);
    }
    const hits = itemIndex(peerId).filter(
      (i) => i.title.includes(term) || (i.author ?? "").includes(term),
    );
    return sortItems(hits, "hot");
  });
}
