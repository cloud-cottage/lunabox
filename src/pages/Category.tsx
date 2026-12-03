import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  BROWSE_PEERS,
  fetchCategories,
  fetchCategoryGrid,
  fetchCategoryPreview,
  isAbortError,
  type BrowseCategory,
  type BrowseItem,
  type CategoryIcon,
  type SortKey,
} from "../data";
import { loadGridCols, type GridCols } from "../state/settings";
import { ADULT_CHANGED_EVENT, isSourceVisible } from "../state/sources";
import PosterCard, { posterData } from "../components/PosterCard";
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
  const [attempt, setAttempt] = useState(0);
  const Icon = CAT_ICONS[category.icon];

  useEffect(() => {
    const ac = new AbortController();
    let live = true;
    // 切源/重试：先清空再请求 —— 旧源数据在这一帧就移除，不给过期响应留位置
    setStatus("loading");
    setItems([]);
    fetchCategoryPreview(peerId, category.id, { signal: ac.signal, attempt })
      .then((next) => {
        if (!live || ac.signal.aborted) return;
        setItems(next);
        setStatus("ok");
      })
      .catch((err: unknown) => {
        if (!live || ac.signal.aborted || isAbortError(err)) return;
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
        <div className="cat-state" data-testid={`cat-error-${category.id}`}>
          <span>{category.name}加载失败</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid={`cat-retry-${category.id}`}
            onClick={() => setAttempt((a) => a + 1)}
          >
            <IconRefresh className="btn-icon" />
            重试
          </button>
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
  const [sub, setSub] = useState(category.subs[0]);
  const [sort, setSort] = useState<SortKey>("new");
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<BlockState>("loading");
  const [items, setItems] = useState<BrowseItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState<"idle" | "loading">("idle");
  const [moreErr, setMoreErr] = useState(false);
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
    let live = true;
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
        <div className="cat-state" data-testid="grid-error">
          <span>该分类加载失败</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="grid-retry"
            onClick={() => setAttempt((a) => a + 1)}
          >
            <IconRefresh className="btn-icon" />
            重试
          </button>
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
              />
            ))}
          </div>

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

export default function Category() {
  /** 可用源分栏：停用 / 删除的源、以及成人开关关着时的 gray 源，都即时消失（全部不可用 → 空态） */
  const peers = BROWSE_PEERS.filter((p) => isSourceVisible(p.peerId));
  // 成人开关即时生效：设置页切换 → CustomEvent → 重算源分栏（无需刷新页面）
  const [, setTick] = useState(0);
  useEffect(() => {
    const sync = () => setTick((n) => n + 1);
    window.addEventListener(ADULT_CHANGED_EVENT, sync);
    return () => window.removeEventListener(ADULT_CHANGED_EVENT, sync);
  }, []);
  const [picked, setPicked] = useState(BROWSE_PEERS[0].peerId);
  const peerId = peers.some((p) => p.peerId === picked)
    ? picked
    : (peers[0]?.peerId ?? "");
  const [openId, setOpenId] = useState<string | null>(null);
  const [cols] = useState<GridCols>(() => loadGridCols());
  /**
   * M2b：分类列表经门面异步取（fixture 档 = 内置分类，微任务即回；runtime 档 = `runtime.categories()`）。
   * 两档同一渲染结构：加载中 `cat-overview` 为空容器，到位后逐块渲染。
   */
  const [categories, setCategories] = useState<BrowseCategory[]>([]);
  const [catStatus, setCatStatus] = useState<"loading" | "ok" | "error">(
    "loading",
  );
  useEffect(() => {
    let alive = true;
    setCatStatus("loading");
    fetchCategories()
      .then((list) => {
        if (!alive) return;
        setCategories(list);
        setCatStatus("ok");
      })
      .catch(() => {
        if (alive) setCatStatus("error");
      });
    return () => {
      alive = false;
    };
  }, []);

  const openCategory = categories.find((c) => c.id === openId) ?? null;

  return (
    <div
      className="page page-browse"
      data-testid="page-category"
      data-peer={peerId}
      data-cols={cols}
    >
      <h1 className="page-title">分类</h1>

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

      {peers.length === 0 ? (
        <p className="res-state" data-testid="peer-empty">
          没有可用源：请到源管理启用或导入源
        </p>
      ) : null}

      {peers.length === 0 ? null : openCategory === null ? (
        <div className="cat-overview" data-testid="cat-overview">
          {catStatus === "error" ? (
            <div className="cat-state" data-testid="cat-error">
              分类加载失败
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
    </div>
  );
}
