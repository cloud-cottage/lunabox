import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "../router";
import {
  fixtureDetail,
  fixtureStageItems,
  fixtureStreams,
  fixtureWithSubs,
  type PppDetail,
} from "../fixtures/ppp-view";
import {
  ADULT_CHANGED_EVENT,
  DEMO_SOURCE,
  upsertSource,
  visibleSources,
  type SourceEntry,
} from "../state/sources";
import { recordHistory } from "../state/library";
import { IconChevronDown, IconChevronUp, IconInfo } from "../icons";
import Player, { type PlayerHandle } from "../components/Player/Player";
import DetailDrawer from "../components/DetailDrawer";

/** M1 本地代理信息（Tauri command：proxy_info） */
type ProxyInfo = { port: number; token: string };

function proxiedUrl(raw: string, info: ProxyInfo): string {
  return `http://127.0.0.1:${info.port}/p?u=${encodeURIComponent(raw)}&t=${info.token}`;
}

/**
 * 首页 = 沉浸式舞台：无页面大标题、无推荐卡片瀑布流（刻意取舍）。
 * 无源 → 大号空态（不弹 toast）；有源 → 播放器（视频面 + 控制栏）+ 底部标题 + 上下切换。
 * 详情是抽屉不是页（docs §2.2）：桌面右侧滑入并挤压视频宽度，窄屏为底部抽屉。
 * 进度条只保留控制栏一条；舞台中部不再放重复的条目进度线。
 */
export default function Home() {
  const { navigate, query } = useRouter();
  // 首页源集合 = 已导入、启用且当前可见的源（停用 / 删除 / 未开成人开关的 gray 源 → 立即消失）
  const [sources, setSources] = useState<SourceEntry[]>(() => visibleSources());
  // 成人开关即时生效：设置页切换 → CustomEvent → 这里重算（无需刷新页面）
  useEffect(() => {
    const sync = () => setSources(visibleSources());
    window.addEventListener(ADULT_CHANGED_EVENT, sync);
    return () => window.removeEventListener(ADULT_CHANGED_EVENT, sync);
  }, []);
  const [proxy, setProxy] = useState<ProxyInfo | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  /** 详情抽屉（?drawer=1 供 headless 截图直接进入，见下方注释） */
  const [drawerOpen, setDrawerOpen] = useState(
    () => new URLSearchParams(window.location.search).get("drawer") === "1",
  );
  /** 线路 / 分集（切换分集按 urn 各自续播，见 useProgress） */
  const [lineIndex, setLineIndex] = useState(0);
  const [epIndex, setEpIndex] = useState(0);
  const playerRef = useRef<PlayerHandle>(null);
  /** 锁定时禁换片手势（滚轮/上下键/上下按钮都经 step） */
  const lockedRef = useRef(false);
  const lastWheelRef = useRef(0);

  const items = fixtureStageItems;
  const item = items[Math.min(index, items.length - 1)];

  // 详情 = 舞台条目字段 + fixture 的线路/分集（详情抽屉展示用）
  const detail: PppDetail = {
    ...fixtureDetail,
    urn: item.urn,
    peerId: item.peerId,
    id: item.id,
    title: item.title,
    type: item.type,
    description: item.description,
    tags: item.tags,
    score: item.score,
    riskLevel: item.riskLevel,
  };
  const line = detail.playlists[lineIndex] ?? detail.playlists[0];
  const episode =
    line.episodes[Math.min(epIndex, line.episodes.length - 1)] ??
    line.episodes[0];
  /** 当前集 urn：`ppp://peer/item#<line>-<ep>`（进度键 flow.progress:<urn>） */
  const urn = `${item.urn}#${line.id}-${episode.index}`;
  const sourceName =
    sources.find((s) => s.peerId === item.peerId)?.name ?? "未知源";
  /** 字幕变体（门 d'）：?subs=1 时给 <track> 挂自造 VTT；默认不挂 → CC disabled */
  const subtitles =
    query.get("subs") === "1" ? fixtureWithSubs.subtitles : undefined;

  // 宿主本地代理（M1 的 proxy_info command）；浏览器预览下不可用 → 演示模式占位
  useEffect(() => {
    let alive = true;
    try {
      invoke<ProxyInfo>("proxy_info")
        .then((info) => {
          if (alive) setProxy(info);
        })
        .catch(() => {
          if (alive) setProxy(null);
        });
    } catch {
      if (alive) setProxy(null);
    }
    return () => {
      alive = false;
    };
  }, []);

  // 观看记录：进入舞台条目即记一条历史（同 urn 置顶去重、上限 200；位置与进度键取齐）
  useEffect(() => {
    if (sources.length === 0) return;
    recordHistory({
      urn,
      peerId: item.peerId,
      title: item.title,
      cover: typeof item.cover === "string" ? item.cover : undefined,
      type: item.type,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urn, sources.length]);

  // 换片：不手动 seek(0)——urn 变化时 useProgress 先存旧集进度、再按新集进度归零/续播
  const step = useCallback(
    (delta: number) => {
      if (lockedRef.current) return;
      setIndex((prev) => (prev + delta + items.length) % items.length);
      setPlayError(null);
    },
    [items.length],
  );

  /** 换线路：该线路第 1 集（新 urn，各自续播） */
  const selectLine = useCallback((next: number) => {
    setLineIndex(next);
    setEpIndex(0);
  }, []);

  /** 切分集：旧集进度由 useProgress 在 urn 变化时先落盘，跨集不沿用时间 */
  const selectEpisode = useCallback((line: number, ep: number) => {
    setLineIndex(line);
    setEpIndex(ep);
  }, []);

  // 上下键切换作品（输入框聚焦时不拦截；锁定时由 step 拦截）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          (el as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        step(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        step(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  // 无宿主代理或播放出错 → 演示占位（不伪造播放成功）
  const demo = !proxy || playError !== null;
  const stream =
    proxy && !playError ? proxiedUrl(item.streamUrl, proxy) : "";

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) < 8) return;
    const now = Date.now();
    if (now - lastWheelRef.current < 400) return;
    lastWheelRef.current = now;
    step(e.deltaY > 0 ? 1 : -1);
  };

  const importDemoSource = () => {
    // upsert：同 peerId 覆盖（若此前被删除 / 停用则复活并启用），不产生重复条目
    upsertSource({ ...DEMO_SOURCE, enabled: true, deleted: undefined });
    setSources(visibleSources());
    setIndex(0);
  };

  // ---- 无可用源：大号空态（无 toast） ----
  if (sources.length === 0) {
    return (
      <div className="empty" data-testid="home-empty">
        <h2 className="empty-title">还没有导入任何源</h2>
        <p className="empty-sub">
          流播不内置任何内容源。导入源清单或本地文件后，这里会变成沉浸式播放舞台。
        </p>
        <div className="empty-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="import-source"
            onClick={importDemoSource}
          >
            导入源
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="go-sources"
            onClick={() => navigate("/sources")}
          >
            去源管理
          </button>
        </div>
      </div>
    );
  }

  // ---- 有源：沉浸式舞台 + 详情抽屉 ----
  return (
    <div className="stage" data-testid="stage" onWheel={onWheel}>
      <div className="stage-main">
        <Player
          ref={playerRef}
          stream={stream}
          urn={urn}
          title={item.title}
          demo={demo}
          demoHint={
            playError ??
            "未连接宿主本地代理（浏览器预览），此处为占位画面；桌面壳内将经 127.0.0.1 本地代理播放。"
          }
          subtitles={subtitles}
          onMediaError={setPlayError}
          onLockChange={(next) => {
            lockedRef.current = next;
          }}
          onEnded={() => step(1)}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
        />

        <p
          className="stage-sources"
          data-testid="stage-sources"
          title="当前首页源集合"
        >
          <span className="stage-sources-k">当前源</span>
          <span className="stage-sources-names">
            {sources.map((s) => s.name).join(" / ")}
          </span>
        </p>

        <button
          type="button"
          className="stage-info"
          data-testid="more-info"
          aria-label="更多信息"
          aria-expanded={drawerOpen}
          title="更多信息"
          onClick={() => setDrawerOpen((o) => !o)}
        >
          <IconInfo />
          <span className="stage-info-label">更多信息</span>
        </button>

        <div className="stage-bottom">
          {/* 条目信息区：点击打开详情抽屉（纯文字，不再放重复的进度线） */}
          <div
            className="stage-meta"
            data-testid="stage-meta"
            title="查看详情"
            onClick={() => setDrawerOpen(true)}
          >
            <span className="stage-index">
              {index + 1} / {items.length}
            </span>
            <h2 className="stage-title" data-testid="stage-title">
              {item.title}
            </h2>
          </div>
          <div className="stage-tools">
            <button
              type="button"
              className="stage-step"
              aria-label="上一条"
              onClick={() => step(-1)}
            >
              <IconChevronUp />
            </button>
            <span>↑↓ / 滚轮切换作品</span>
            <button
              type="button"
              className="stage-step"
              aria-label="下一条"
              onClick={() => step(1)}
            >
              <IconChevronDown />
            </button>
          </div>
        </div>
      </div>

      {drawerOpen && (
        <DetailDrawer
          detail={detail}
          streams={fixtureStreams}
          sourceName={sourceName}
          lineIndex={lineIndex}
          epIndex={epIndex}
          onSelectLine={selectLine}
          onSelectEpisode={selectEpisode}
          onClose={() => setDrawerOpen(false)}
        />
      )}
    </div>
  );
}
