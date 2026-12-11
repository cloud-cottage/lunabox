// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import {
  BROWSE_PEERS,
  listLivePeers,
  breakerRetryAt,
  fetchCategories,
  fetchCategoryGrid,
  fetchCategoryPreview,
  failureText,
  isAbortError,
  isRetryNow,
  type BrowseCategory,
  type BrowseItem,
  type CategoryIcon,
  type SortKey,
} from "../data";
import { loadGridCols, type GridCols } from "../state/settings";
import {
  getCategoryPanel,
  setCategoryFilter,
  setCategoryPanel,
  subscribeCategoryPanel,
} from "../state/categoryPanel";
import { availableSources, isSourceVisible, subscribeSources } from "../state/sources";
import { FIXTURES } from "../flags";
import EmptySources from "../components/EmptySources";
import ThrottleRetry from "../components/ThrottleRetry";
import { getMode, subscribeMode, type Mode } from "../state/mode";
import { useCustomListMenu } from "../components/CustomListMenu";
import PosterCard, { posterData } from "../components/PosterCard";
import { HomeClose, HomeSearchBox, HomeToolsLeft } from "../components/HomeBar";
import { useCardActions } from "../components/useCardActions";
import { CustomListPanel, FavoritesPanel, HistoriesPanel } from "../components/HomePanels";
import SearchPage from "./Search";
import { useOpenItem } from "./useOpenItem";
import { useRouter } from "../router";
import { backToPlayerTarget, getLastPlay } from "../state/lastPlay";
import { setCategoryOverlay } from "../state/overlay";
import {
  IconChevronLeft,
  IconChevronRight,
  IconDoc,
  IconFilm,
  IconRefresh,
  IconShort,
  IconTv,
} from "../icons";

/**
 * 分类页（docs §2.2「分类」一行）：
 *  顶部固定源分栏（按 peer 切换；只有一个源也保留）→
 *  每类一块：图标 + 分类名 + 简介 → 横滑封面预览（可横向滚动，末端「查看更多」）→
 *  查看更多 → 该分类完整网格：子分类 + 排序切换 + 游标分页（加载更多 / 到底提示）+「全部分类」返回。
 *
 * 独立性：每个分类块自带加载态与重试（一个块失败不拖垮整页）；块以 `${peerId}:${catId}`
 * 为 key —— 切源时旧块在同一帧被卸载，旧源 item id 不会残留；同时 effect 里 abort 上一个
 * 源的在途请求，过期响应即使到达也会被丢弃（双保险）。
 * 每行卡片数：`flow.gridCols`（auto|4|5|6|7|8）同时作用于网格与横滑预览。
 */

const CAT_ICONS: Record<CategoryIcon, ComponentType<{ className?: string }>> = {
  tv: IconTv,
  film: IconFilm,
  short: IconShort,
  doc: IconDoc,
};

const SORTS: { key: SortKey; label: string }[] = [
  { key: "new", label: "最新" },
  { key: "hot", label: "热度" },
  { key: "name", label: "名称" },
];

type BlockState = "loading" | "ok" | "error";

/** 单个分类块：独立加载 / 独立重试 / 独立取消 */
function CategoryBlock({
  peerId,
  category,
  cols,
  onOpen,
}: {
  peerId: string;
  category: BrowseCategory;
  cols: GridCols;
  onOpen: (categoryId: string) => void;
}) {
  const [status, setStatus] = useState<BlockState>("loading");
  const [items, setItems] = useState<BrowseItem[]>([]);
  /** 失败归因行：`错误码 · 上游 host · 耗时 · message`（取不到的段自动省略） */
  const [failure, setFailure] = useState("");
  /** 限流 / 熔断两类失败（`isRetryNow`）→ 普通「重试」旁多给一个 `ThrottleRetry` */
  const [throttle, setThrottle] = useState(false);
  /** `ThrottleRetry` 进行中 → 同屏的普通「重试」一起禁掉（禁用重复点击） */
  const [retryBusy, setRetryBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const openItem = useOpenItem();
  /** 长按卡片 → 加入/移出自选（概览横滑与网格共用同一个 hook） */
  const overviewMenu = useCustomListMenu();
  const cardActions = useCardActions();
  const Icon = CAT_ICONS[category.icon];

  useEffect(() => {
    const ac = new AbortController();
    let live = true;
    // 切源/重试：先清空再请求 —— 旧源数据在这一帧就移除，不给过期响应留位置
    setStatus("loading");
    setItems([]);
    setFailure("");
    setThrottle(false);
    const startedAt = performance.now();
    fetchCategoryPreview(peerId, category.id, { signal: ac.signal, attempt })
      .then((next) => {
        if (!live || ac.signal.aborted) return;
        setItems(next);
        setStatus("ok");
      })
      .catch((err: unknown) => {
        if (!live || ac.signal.aborted || isAbortError(err)) return;
        setFailure(
          failureText(err, performance.now() - startedAt, {
            retryAt: breakerRetryAt(peerId),
          }),
        );
        setThrottle(isRetryNow(err));
        setStatus("error");
      });
    return () => {
      live = false;
      ac.abort();
    };
  }, [peerId, category.id, attempt]);

  return (
    <section
      className="cat-block"
      data-testid={`cat-block-${category.id}`}
      data-status={status}
    >
      <header className="cat-head">
        <Icon className="cat-icon" />
        <div className="cat-head-text">
          <h2 className="cat-name">{category.name}</h2>
          <p className="cat-desc">{category.desc}</p>
        </div>
      </header>

      {status === "loading" && (
        <div className="cat-state" data-testid={`cat-loading-${category.id}`}>
          加载中…
        </div>
      )}

      {status === "error" && (
        <div
          className="cat-state"
          data-testid={`cat-error-${category.id}`}
          data-failure={failure}
        >
          <span>
            {category.name}加载失败{failure ? ` · ${failure}` : ""}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid={`cat-retry-${category.id}`}
            disabled={retryBusy}
            onClick={() => setAttempt((a) => a + 1)}
          >
            <IconRefresh className="btn-icon" />
            重试
          </button>
          {throttle ? (
            <ThrottleRetry
              testId={`cat-retry-now-${category.id}`}
              onRetry={() => setAttempt((a) => a + 1)}
              onBusyChange={setRetryBusy}
            />
          ) : null}
        </div>
      )}

      {status === "ok" && (
        <div
          className="cat-rail"
          data-cols={cols}
          data-testid={`cat-rail-${category.id}`}
        >
          {items.map((item) => (
            <PosterCard
              key={item.id}
              data={posterData(item)}
              peerId={item.peerId}
              testId={`cat-card-${item.id}`}
              onClick={() => openItem(item)}
              onLongPress={(pos) => overviewMenu.open(item, pos)}
              actions={cardActions(item)}
            />
          ))}
          <button
            type="button"
            className="rail-more"
            data-testid={`cat-more-${category.id}`}
            onClick={() => onOpen(category.id)}
          >
            <span className="rail-more-title">查看更多</span>
            <span className="rail-more-sub">{category.name} · 全部条目</span>
            <IconChevronRight className="rail-more-icon" />
          </button>
        </div>
      )}
      {/* 长按卡片弹出的「加入/移出自选」菜单（fixed 定位，节点位置不影响观感） */}
      {overviewMenu.node}
    </section>
  );
}

/** 分类完整网格：子分类 + 排序 + 游标分页 + 返回全部分类 */
function CategoryGrid({
  peerId,
  category,
  cols,
  onBack,
}: {
  peerId: string;
  category: BrowseCategory;
  cols: GridCols;
  onBack: () => void;
}) {
  const openItem = useOpenItem();

  const [sub, setSub] = useState(category.subs[0]);
  const [sort, setSort] = useState<SortKey>("new");
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<BlockState>("loading");
  const [items, setItems] = useState<BrowseItem[]>([]);
  /** 失败归因行：`错误码 · 上游 host · 耗时 · message` */
  const [failure, setFailure] = useState("");
  /** 限流 / 熔断两类失败（`isRetryNow`）→ 普通「重试」旁多给一个 `ThrottleRetry` */
  const [throttle, setThrottle] = useState(false);
  /** `ThrottleRetry` 进行中 → 同屏的普通「重试」一起禁掉（禁用重复点击） */
  const [retryBusy, setRetryBusy] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState<"idle" | "loading">("idle");
  const [moreErr, setMoreErr] = useState(false);
  /** 长按卡片 → 弹出「加入自选 / 移出自选」（Kevin 2026-12-09） */
  const customMenu = useCustomListMenu();
  const cardActions = useCardActions();
  /** 首屏请求序号：换子分类/排序/切源后，旧响应一律丢弃 */
  const firstReqRef = useRef(0);
  const moreAcRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    firstReqRef.current += 1;
    const reqId = firstReqRef.current;
    moreAcRef.current?.abort();
    moreAcRef.current = null;
    setStatus("loading");
    setItems([]);
    setCursor(null);
    setMore("idle");
    setMoreErr(false);
    setFailure("");
    setThrottle(false);
    let live = true;
    const startedAt = performance.now();
    fetchCategoryGrid(
      { peerId, categoryId: category.id, sub, sort },
      { signal: ac.signal, attempt },
    )
      .then((page) => {
        if (!live || ac.signal.aborted || firstReqRef.current !== reqId) return;
        setItems(page.items);
        setCursor(page.nextCursor);
        setStatus("ok");
      })
      .catch((err: unknown) => {
        if (!live || ac.signal.aborted || isAbortError(err)) return;
        if (firstReqRef.current !== reqId) return;
        setFailure(
          failureText(err, performance.now() - startedAt, {
            retryAt: breakerRetryAt(peerId),
          }),
        );
        setThrottle(isRetryNow(err));
        setStatus("error");
      });
    return () => {
      live = false;
      ac.abort();
    };
  }, [peerId, category.id, sub, sort, attempt]);

  const loadMore = useCallback(() => {
    if (cursor === null || more === "loading") return;
    const ac = new AbortController();
    moreAcRef.current = ac;
    const reqId = firstReqRef.current;
    setMore("loading");
    setMoreErr(false);
    fetchCategoryGrid(
      { peerId, categoryId: category.id, sub, sort, cursor },
      { signal: ac.signal, attempt },
    )
      .then((page) => {
        if (ac.signal.aborted || firstReqRef.current !== reqId) return;
        setItems((prev) => [...prev, ...page.items]);
        setCursor(page.nextCursor);
        setMore("idle");
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted || isAbortError(err)) return;
        if (firstReqRef.current !== reqId) return;
        setMore("idle");
        setMoreErr(true);
      });
  }, [cursor, more, peerId, category.id, sub, sort, attempt]);

  return (
    <div className="cat-grid">
      <div className="cat-grid-head">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="back-overview"
          onClick={onBack}
        >
          <IconChevronLeft className="btn-icon" />
          全部分类
        </button>
        <h2 className="cat-grid-title" data-testid="grid-title">
          {category.name}
        </h2>
      </div>

      <div className="filter-row" role="group" aria-label="子分类">
        <span className="filter-label">子分类</span>
        {category.subs.map((s, i) => (
          <button
            key={s}
            type="button"
            className="chip"
            data-testid={`sub-${i}`}
            aria-pressed={s === sub}
            onClick={() => setSub(s)}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="filter-row" role="group" aria-label="排序">
        <span className="filter-label">排序</span>
        {SORTS.map((s) => (
          <button
            key={s.key}
            type="button"
            className="chip"
            data-testid={`sort-${s.key}`}
            aria-pressed={s.key === sort}
            onClick={() => setSort(s.key)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {status === "loading" && (
        <div className="cat-state" data-testid="grid-loading">
          加载中…
        </div>
      )}

      {status === "error" && (
        <div
          className="cat-state"
          data-testid="grid-error"
          data-failure={failure}
        >
          <span>
            该分类加载失败{failure ? ` · ${failure}` : ""}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="grid-retry"
            disabled={retryBusy}
            onClick={() => setAttempt((a) => a + 1)}
          >
            <IconRefresh className="btn-icon" />
            重试
          </button>
          {throttle ? (
            <ThrottleRetry
              testId="grid-retry-now"
              onRetry={() => setAttempt((a) => a + 1)}
              onBusyChange={setRetryBusy}
            />
          ) : null}
        </div>
      )}

      {status === "ok" && (
        <>
          <p className="grid-count" data-testid="grid-count">
            已加载 {items.length} 条
          </p>
          <div className="card-grid" data-cols={cols} data-testid="cat-grid">
            {items.map((item) => (
              <PosterCard
                key={item.id}
                data={posterData(item)}
                peerId={item.peerId}
                testId={`grid-card-${item.id}`}
                onClick={() => openItem(item)}
                onLongPress={(pos) => customMenu.open(item, pos)}
                actions={cardActions(item)}
              />
            ))}
          </div>

          {customMenu.node}

          {cursor !== null && (
            <div className="list-more">
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="load-more"
                disabled={more === "loading"}
                onClick={loadMore}
              >
                {more === "loading" ? "加载中…" : "加载更多"}
              </button>
            </div>
          )}

          {moreErr && (
            <div className="list-more">
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="load-more-retry"
                onClick={loadMore}
              >
                <IconRefresh className="btn-icon" />
                加载失败，重试
              </button>
            </div>
          )}

          {cursor === null && items.length > 0 && !moreErr && (
            <p className="list-end" data-testid="list-end">
              已经到底了
            </p>
          )}
        </>
      )}
    </div>
  );
}

type HomeTab = "main" | "list" | "fav" | "hist";

const HOME_TABS: { key: HomeTab; label: string; testId: string }[] = [
  { key: "main", label: "浏览", testId: "tab-main" },
  { key: "list", label: "自选", testId: "tab-list" },
  { key: "fav", label: "收藏", testId: "tab-fav" },
  { key: "hist", label: "历史", testId: "tab-hist" },
];

export default function Category({ embedded = false }: { embedded?: boolean } = {}) {
  const { navigate, query } = useRouter();
  /** home 的内置 tab（Kevin 2026-12-09）：URL 记在 `?tab=` 上，默认 `main`（浏览/分类） */
  const rawTab = query.get("tab") ?? "main";
  const tab: HomeTab = (HOME_TABS.find((t) => t.key === rawTab)?.key ?? "main") as HomeTab;
  /**
   * 检索词任何时候都归「浏览」分栏看结果（Kevin 2026-12-09）：
   * 搜索栏在四个 tab 都在，在历史/收藏里打字 ⇒ 自动回到浏览，否则结果无处显示。
   */
  const searching = (query.get("q") ?? "").trim().length > 0;
  useEffect(() => {
    if (searching && tab !== "main") setTab("main");
  }, [searching, tab]);

  const setTab = (next: HomeTab) =>
    navigate(next === "main" ? "/" : `/?tab=${next}`, { replace: true });
  /** 可用源分栏：停用 / 删除的源、以及非隐藏态的 gray 源，都即时消失（全部不可用 → 空态） */
  const peers = BROWSE_PEERS.filter((p) => isSourceVisible(p.peerId));
  // 模式即时生效：切到隐藏态 → gray 源分栏出现；退出隐藏 → 立即消失（直连 subscribeMode）
  const [, setTick] = useState(0);
  /** 当前模式：无痕 / 隐藏态下「历史」tab 整个不出现（历史写入本来也被闸掉） */
  const [mode, setModeState] = useState<Mode>(getMode);
  useEffect(() => subscribeMode((m) => { setModeState(m); setTick((n) => n + 1); }), []);
  const privacy = mode !== "normal";
  /**
   * **订阅源变化**（Kevin 2026-12-09 修「home 一直提示还没导入任何源」）：
   * `BROWSE_PEERS` 要等 runtime 把导入的源登记进来才有内容，而 home 现在就是启动页，
   * 首帧常常早于登记完成；以前有个「裸 `/` → 重定向 `/category`」的跳转多一次挂载把时间错开，
   * 跳转取消后这个空态就**卡住不刷新**了 —— 订阅源变化，源一到立刻重渲染。
   */
  useEffect(() => subscribeSources(() => setTick((n) => n + 1)), []);

  /**
   * 空源兜底：`BROWSE_PEERS` 要等 runtime 初始化时才把导入的源登记进来，
   * 而 runtime 是**懒**建的 —— 冷启动直接落在 home（现在没有那个 `/category` 跳转了）
   * 就不会有任何取数触发它，于是首页永远空。这里主动问一次活源集合，
   * 拿到就 setTick 重渲染（`listLivePeers` 只是触发登记，结果不直接落进本页）。
   */
  useEffect(() => {
    if (peers.length > 0) return;
    let alive = true;
    listLivePeers()
      .then((ids) => {
        if (alive && ids.length > 0) setTick((n) => n + 1);
      })
      .catch(() => {
        /* 取不到就保持空态：下面的「正在载入 / 没有源」两分支会给出下一步 */
      });
    return () => {
      alive = false;
    };
  }, [peers.length]);
  // 生产档首帧 BROWSE_PEERS 可能还是空的（导入的源要等 runtime 恢复才登记）
  const [picked, setPicked] = useState(BROWSE_PEERS[0]?.peerId ?? "");
  const peerId = peers.some((p) => p.peerId === picked)
    ? picked
    : (peers[0]?.peerId ?? "");
  const [openId, setOpenId] = useState<string | null>(null);
  const [cols] = useState<GridCols>(() => loadGridCols());
  /**
   * 分类列表经门面异步取（fixture 档 = 内置分类，微任务即回；runtime 档 = `runtime.categories()`）。
   * 两档同一渲染结构：加载中 `cat-overview` 为空容器，到位后逐块渲染。
   */
  const [categories, setCategories] = useState<BrowseCategory[]>([]);
  const [catStatus, setCatStatus] = useState<"loading" | "ok" | "error">(
    "loading",
  );
  /** 分类列表失败的归因行 + 限流/熔断标记（取数按 peer 走，这一层还不知道是哪个源 → 不带冷却秒） */
  const [catFailure, setCatFailure] = useState("");
  const [catThrottle, setCatThrottle] = useState(false);
  const [catRetryBusy, setCatRetryBusy] = useState(false);
  const [catAttempt, setCatAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setCatStatus("loading");
    setCatFailure("");
    setCatThrottle(false);
    const startedAt = performance.now();
    fetchCategories(peerId)
      .then((list) => {
        if (!alive) return;
        setCategories(list);
        setCatStatus("ok");
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setCatFailure(
          failureText(err, performance.now() - startedAt, {
            retryAt: breakerRetryAt(undefined),
          }),
        );
        setCatThrottle(isRetryNow(err));
        setCatStatus("error");
      });
    return () => {
      alive = false;
    };
  }, [catAttempt, peerId]);

  const openCategory = categories.find((c) => c.id === openId) ?? null;

  // 分区面板（左下角分类钮开合）+ 分区筛选：纯内存 store，与 Shell 左下角按钮共用一份
  const panel = useSyncExternalStore(
    subscribeCategoryPanel,
    getCategoryPanel,
    getCategoryPanel,
  );
  const filterId = panel.filter;
  /** 筛选态：页内只渲染这一个分区的网格；筛不到（列表还没到 / id 失效）就回落总览 */
  const filteredCategory =
    filterId === null ? null : (categories.find((c) => c.id === filterId) ?? null);

  // 面板开着时 Esc 关闭（遮罩点击与左下角分类钮各自关自己的）
  useEffect(() => {
    if (!panel.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCategoryPanel(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel.open]);

  /**
   * 主页面（本页 = 分类页）的 Esc = **退出主页面、回到播放窗口**（Kevin 2026-12-09）。
   *  - 面板开着时先关面板（上一条 effect），这里只在面板关闭时接管 —— 一个键不做两件事；
   *  - 落点 = 上一次在播放窗口看的那条（`state/lastPlay.ts`，纯内存）；没有记录或该源
   *    已不可见（如退出隐藏态后的成人源）⇒ 落到播放窗口默认条目 `/?urn=`；
   *  - 输入类焦点（本页暂没有，但别留给未来的搜索框）不劫持 Esc。
   */
  useEffect(() => {
    if (panel.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      e.preventDefault();
      // 覆层里（Kevin 2026-12-09）：Esc = 收回播放窗口，不做路由跳转
      if (embedded) {
        setCategoryOverlay(false);
        return;
      }
      navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel.open, navigate, embedded]);

  // 离开分类页 → 面板收起（筛选保留：回来还是上次那个分区）
  useEffect(() => () => setCategoryPanel(false), []);

  /** 选分区：写筛选 + 收面板 + 回到页顶（.main 是滚动容器，window 也顺手归零） */
  const pickFilter = (id: string | null) => {
    setCategoryFilter(id);
    setCategoryPanel(false);
    const main = document.querySelector(".main");
    if (main) main.scrollTop = 0;
    window.scrollTo(0, 0);
  };

  return (
    <div
      className="page page-browse page-home"
      data-testid="page-home"
      data-tab={tab}
      data-embedded={embedded ? "1" : "0"}
      data-peer={peerId}
      data-cols={cols}
    >
      {/* home 顶栏（Kevin 2026-12-09）：搜索就地嵌在页面顶部（不跳页），
          媒体源入口在右上角。检索词非空时 SearchPage 会给 <html> 打 data-searching，
          CSS 让下面的分类块整体让位。 */}
      {/* 顶部两簇（Kevin 2026-12-09）：container_btns（左上三枚 + 右上关闭）+ container_tabs（tab + 搜索）
          宽度够 ⇒ 同一行、container_tabs 紧贴 btn_update 右侧；不够 ⇒ 折两行 */}
      <div className="home-topbar" data-testid="home-topbar">
        <HomeToolsLeft />
        <div className="container-tabs" data-testid="container-tabs">
          <div className="home-tabs" role="tablist" aria-label="home 分栏" data-testid="home-tabs">
            {HOME_TABS.filter((t) => !(privacy && t.key === "hist")).map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                className={`home-tab${tab === t.key ? " is-on" : ""}`}
                data-testid={t.testId}
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {/* 搜索栏在四个分栏都常驻（Kevin 2026-12-09）：输入即回浏览分栏看结果 */}
          <HomeSearchBox />
        </div>
        <HomeClose />
      </div>

      {tab === "list" ? <CustomListPanel /> : null}
      {tab === "fav" ? <FavoritesPanel /> : null}
      {tab === "hist" && !privacy ? <HistoriesPanel /> : null}

      <SearchPage embedded />

      {/* 顶部固定源分栏：按 peer 切换；只有一个源也保留 */}
      <div className="peer-tabs" role="tablist" aria-label="片源分栏">
        {peers.map((p) => (
          <button
            key={p.peerId}
            type="button"
            role="tab"
            className="peer-tab"
            data-testid={`peer-${p.peerId}`}
            aria-selected={p.peerId === peerId}
            onClick={() => setPicked(p.peerId)}
          >
            {p.name}
          </button>
        ))}
      </div>

      {/* 生产档（FIXTURES=false）一个演示源都没有：无源 = 整页空状态（标题 + 说明 + 去导入）。
          QA 档保留原来的单行提示，行为与开关引入前逐字一致。 */}
      {/* 源已导入但 runtime 还没登记（BROWSE_PEERS 尚空）⇒ 说「正在载入」，别误报「没有源」 */}
      {peers.length === 0 && !FIXTURES && availableSources().length > 0 ? (
        <p className="res-state" data-testid="category-loading">
          正在载入已导入的源…
        </p>
      ) : null}

      {peers.length === 0 && !FIXTURES && availableSources().length === 0 ? (
        <EmptySources
          testId="category-empty"
          title="还没有导入任何源"
          sub="分类内容全部来自你导入的源。导入源清单后，这里会按源列出分类与条目。"
        />
      ) : null}

      {peers.length === 0 && FIXTURES ? (
        <p className="res-state" data-testid="peer-empty">
          没有可用源：请到源管理启用或导入源
        </p>
      ) : null}

      {peers.length === 0 ? null : filteredCategory !== null ? (
        /* 分区筛选态：页内只渲染这一个分区的网格（复用完整网格，「全部分类」= 清筛选） */
        <CategoryGrid
          key={`${peerId}:${filteredCategory.id}`}
          peerId={peerId}
          category={filteredCategory}
          cols={cols}
          onBack={() => pickFilter(null)}
        />
      ) : openCategory === null ? (
        <div className="cat-overview" data-testid="cat-overview">
          {catStatus === "error" ? (
            <div
              className="cat-state"
              data-testid="cat-error"
              data-failure={catFailure}
            >
              <span>
                分类加载失败{catFailure ? ` · ${catFailure}` : ""}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="cat-retry"
                disabled={catRetryBusy}
                onClick={() => setCatAttempt((a) => a + 1)}
              >
                <IconRefresh className="btn-icon" />
                重试
              </button>
              {catThrottle ? (
                <ThrottleRetry
                  testId="cat-retry-now"
                  onRetry={() => setCatAttempt((a) => a + 1)}
                  onBusyChange={setCatRetryBusy}
                />
              ) : null}
            </div>
          ) : (
            categories.map((cat) => (
              <CategoryBlock
                key={`${peerId}:${cat.id}`}
                peerId={peerId}
                category={cat}
                cols={cols}
                onOpen={(id) => setOpenId(id)}
              />
            ))
          )}
        </div>
      ) : (
        <CategoryGrid
          key={`${peerId}:${openCategory.id}`}
          peerId={peerId}
          category={openCategory}
          cols={cols}
          onBack={() => setOpenId(null)}
        />
      )}

      {/* 分区切换面板：从左侧滑出；遮罩点击 / Esc / 再点左下角分类钮 都能关 */}
      {panel.open ? (
        <>
          <div
            className="cat-mask"
            data-testid="cat-mask"
            onClick={() => setCategoryPanel(false)}
          />
          <div
            className="cat-panel"
            role="group"
            aria-label="分区"
            data-testid="cat-panel"
          >
            <ul className="cat-panel-list">
              <li>
                <button
                  type="button"
                  className="cat-panel-item"
                  data-testid="cat-filter-all"
                  aria-current={filterId === null ? "true" : undefined}
                  onClick={() => pickFilter(null)}
                >
                  全部
                </button>
              </li>
              {categories.map((cat) => (
                <li key={cat.id}>
                  <button
                    type="button"
                    className="cat-panel-item"
                    data-testid={`cat-filter-${cat.id}`}
                    aria-current={filterId === cat.id ? "true" : undefined}
                    onClick={() => pickFilter(cat.id)}
                  >
                    {cat.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : null}
    </div>
  );
}
