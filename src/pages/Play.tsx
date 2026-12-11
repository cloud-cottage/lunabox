// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { parseEntryUri, entryUri } from "../ppp-addr";
import { appLog } from "../state/appLog";
import { deriveMirrorStreams } from "../data/mirrorCandidates";
import { mirrorsForPeer } from "../state/sources";
import { loadSettings } from "../state/settings";
import {
  readCustomList,
  readListStatus,
  readLoopStatus,
  readViewStatus,
  setListStatus as persistListStatus,
  setLoopStatus as persistLoopStatus,
  setViewStatus as persistViewStatus,
  subscribeLists,
  type ListStatus,
  type LoopStatus,
  type ViewStatus,
} from "../state/lists";
import { pickNext, sameIdentity } from "../state/nextPick";
import { nextNav, popNav, pushNav, type NavEntry } from "./navStep";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "../router";
import {
  BROWSE_PEERS,
  breakerRetryAt,
  fetchStage,
  failureText,
  fixtureDetail,
  fixtureSections,
  fixtureStageItems,
  fixtureStreams,
  fixtureWithSubs,
  getDetail,
  isRuntimeData,
  getPlayback,
  isIpv6DirectStream,
  isRetryNow,
  ipv6DirectHint,
  unreachableStreamHost,
  unreachableStreamText,
  type PppDetail,
  type PppSection,
  type PppStream,
  type StageItem,
} from "../data";
import {
  BUILTIN_SOURCES,
  DEMO_SOURCE,
  isSourceVisible,
  listedSources,
  upsertSource,
  visibleSources,
  type SourceEntry,
} from "../state/sources";
import { FIXTURES } from "../flags";
import { applyModeAction, getMode, subscribeMode, type Mode } from "../state/mode";
import { showModeToast } from "../state/modeToast";
import { ModeToast } from "../components/ModeToast";
import {
  isCategoryOverlayOpen,
  setCategoryOverlay,
  subscribeCategoryOverlay,
} from "../state/overlay";
import { setLastPlay } from "../state/lastPlay";
import {
  allHostsInBackoff,
  clampStreamIndex,
  hostOfUrl,
  orderByHostHealth,
  planFailover,
  soonestRetryAt,
} from "./streamFailover";
import {
  MEDIA_BACKOFF_STEPS_MS,
  healthFor,
  recordHealth,
} from "../state/sourceHealth";
import { addressKey } from "../ppp-addr";
import { recordHistory } from "../state/library";
import {
  IconArrowDown,
  IconArrowUp,
  IconGrid,
  IconFootprint,
  IconFootprintOff,
  IconListCustom,
  IconListNature,
  IconPriorityHigh,
  IconRefresh,
  IconViewGenre,
  IconViewSeries,
} from "../icons";
import Player, { type PlayerHandle } from "../components/Player/Player";
import ThrottleRetry from "../components/ThrottleRetry";
import DetailDrawer from "../components/DetailDrawer";

/** 备用地址切换的 OSD 停留时长：比亮度 OSD（800ms）长一倍，够看清是「切了地址」 */
const FAILOVER_OSD_MS = 1600;

/** M1 本地代理信息（Tauri command：proxy_info） */
type ProxyInfo = { port: number; token: string };

/**
 * 插件声明的 Referer（`pb.streams[0].headers`，大小写不敏感）：
 * `<video src>` 与 HLS 分片都设不了自定义头，只能编进代理的 `&r=`。
 * 取不到、或不是绝对 http(s) 地址 → undefined（调用方就不带这个参数）。
 */
function refererOf(headers: Record<string, string> | undefined): string | undefined {
  if (!headers) return undefined;
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === "referer");
  const v = hit?.[1]?.trim();
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? v : undefined;
  } catch {
    return undefined;
  }
}

function proxiedUrl(raw: string, info: ProxyInfo, referer?: string): string {
  const base = `http://127.0.0.1:${info.port}/p?u=${encodeURIComponent(raw)}&t=${info.token}`;
  return referer ? `${base}&r=${encodeURIComponent(referer)}` : base;
}

/**
 * P0-2 可达性判定用的**上游原始地址**（交给本地代理之后的 host 恒是 127.0.0.1，
 * 拿它判必然全命中，所以一律判 `rawStream`）。
 *
 * 回环（127/8、`[::1]`、`localhost`）只在**生产档**判不可达：演示档的播放地址就是
 * 刻意的本地回环占位（fixture `127.0.0.1:5297`、自造 L0 `127.0.0.1:5316`），
 * 判了会把演示链路整条堵死。私网 / 链路本地 / ULA 两档都判（演示数据里没有）。
 */
function unreachableUpstream(raw: string): string | undefined {
  const host = unreachableStreamHost(raw);
  if (!host) return undefined;
  const loopback =
    /^127\./.test(host) ||
    host === "[::1]" ||
    host === "localhost" ||
    host.endsWith(".localhost");
  return FIXTURES && loopback ? undefined : host;
}

/** 按 peerId 去重（内置 L0 源与源注册表可能同时命中同一条） */
function dedupeSources(list: SourceEntry[]): SourceEntry[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    if (seen.has(s.peerId)) return false;
    seen.add(s.peerId);
    return true;
  });
}

/**
 * 首页 = 沉浸式舞台：无页面大标题、无推荐卡片瀑布流（刻意取舍）。
 * 无源 → 大号空态（不弹 toast）；有源 → 播放器（视频面 + 控制栏）+ 底部标题 + 上下切换。
 * 详情是抽屉不是页（docs §2.2）：桌面右侧滑入并挤压视频宽度，窄屏为底部抽屉。
 * 进度条只保留控制栏一条；舞台中部不再放重复的条目进度线。
 */
export default function Home({
  baseUrn: baseUrnProp,
  silent = false,
}: {
  /** 无 `?urn=` 时用的兜底条目（上层页面的最底层装饰用；正常路由不传） */
  baseUrn?: string;
  /** 静音档：音量恒 0 */
  silent?: boolean;
} = {}) {
  const { navigate, query } = useRouter();
  /** 档位在挂载时定（QA 档随设置页切档、刷新生效）；生产档恒为 runtime 档 */
  const [runtimeMode] = useState(() => isRuntimeData());
  /**
   * 首页源集合：
   *  - fixture 档 = 已导入、启用且当前可见的源（停用 / 删除 / 非隐藏态的 gray 源 → 立即消失）；
   *  - runtime 档 = 已注册进 runtime 的 L0 源（同样受源开关与模式过滤约束）。
   */
  const readSources = useCallback(
    (): SourceEntry[] =>
      FIXTURES && runtimeMode
        ? dedupeSources([
            ...BUILTIN_SOURCES.filter(
              (s) =>
                BROWSE_PEERS.some((p) => p.peerId === s.peerId) &&
                isSourceVisible(s.peerId),
            ),
            ...listedSources().filter(
              (s) => s.tier === "L1" && isSourceVisible(s.peerId),
            ),
          ])
        : visibleSources(),
    [runtimeMode],
  );
  const [sources, setSources] = useState<SourceEntry[]>(readSources);
  // 模式即时生效：进隐藏态 → gray 源进集合；退出隐藏 → 立即消失（纯内存 store，直连 subscribeMode）
  useEffect(() => subscribeMode(() => setSources(readSources())), [readSources]);

  // 当前模式（无痕按钮要显示 toggle 态）与 home 覆层开关（决定导轨是哪一套）
  const [mode, setModeState] = useState<Mode>(getMode);
  useEffect(() => subscribeMode(setModeState), []);
  const privacy = mode === "incognito";
  const overlayOpen = useSyncExternalStore(
    subscribeCategoryOverlay,
    isCategoryOverlayOpen,
    isCategoryOverlayOpen,
  );
  const [proxy, setProxy] = useState<ProxyInfo | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);
  /**
   * 本次失败是不是「限流 / 熔断」两类（`isRetryNow`）：是 → 普通「重试」旁再渲染
   * `ThrottleRetry`（先清熔断再取数）；其它错误只留普通「重试」。
   */
  const [rtRetryNow, setRtRetryNow] = useState(false);
  /** `ThrottleRetry` 进行中：同屏的普通「重试」一起禁掉（限流/熔断 = 禁用重复点击） */
  const [rtRetryBusy, setRtRetryBusy] = useState(false);
  /** IPv6 直连关卡：本次地址是否已点过「仍然尝试」（换地址 → 重新关一次） */
  const [ipv6Acked, setIpv6Acked] = useState(false);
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

  /* ---- runtime 档状态（fixture 档不参与渲染，原路径逐字不变） ---- */
  const [rtSections, setRtSections] = useState<PppSection[]>([]);
  const [rtItems, setRtItems] = useState<StageItem[]>([]);
  const [rtDetail, setRtDetail] = useState<PppDetail | null>(null);
  /**
   * `rtDetail` 是为哪个 `detailTarget` 取的（取数发起时记下）。
   * 目标已翻页 / 已恢复而详情还没回来时，旧详情一律视为**过期**（见 `rtDetailFresh`）——
   * 否则会有一帧「新作品 + 旧分集」拼出的错 urn（进度记录与取址都会吃到它）。
   */
  const [rtDetailTarget, setRtDetailTarget] = useState("");
  const [rtStreams, setRtStreams] = useState<PppStream[]>([]);
  const [rtStreamUrl, setRtStreamUrl] = useState("");
  /**
   * `rtStreamUrl` 是**哪个 urn** 的地址（Kevin 2026-12-09）。
   * 换片那一帧 urn 已经变了、地址还是上一条的：只看「地址非空」会拿旧地址起播，
   * 还会把新身份标记成「已自动播过」⇒ 真地址到了反而不再播。
   */
  const [streamUrn, setStreamUrn] = useState("");
  /**
   * 三组清单/视图/循环状态（Kevin 2026-12-09）。真源在 localStorage（`state/lists`），
   * 这里只是镜像 + 订阅广播，保证「控制栏点了 / 别处改了」都能即时反映。
   */
  const [listStatus, setListStatusState] = useState<ListStatus>(() => readListStatus());
  const [viewStatus, setViewStatusState] = useState<ViewStatus>(() => readViewStatus());
  const [loopStatus, setLoopStatusState] = useState<LoopStatus>(() => readLoopStatus());
  useEffect(
    () =>
      subscribeLists(() => {
        setListStatusState(readListStatus());
        setViewStatusState(readViewStatus());
        setLoopStatusState(readLoopStatus());
      }),
    [],
  );
  /**
   * 候选流游标（Kevin 2026-12-09：源给了多条候选地址 / 备用域名，主地址不可达要自动切下一个）。
   * 只对 runtime 档生效；`rtStreams` 换一批（换片 / 换集 / 重试重取）就归零回主地址。
   */
  const [streamIndex, setStreamIndex] = useState(0);
  /** 已经在这次换址里失败过的地址：同一条地址的重复错误只切一次，别把候选一路撸到底 */
  const failedUrlRef = useRef("");
  /** 已经记过「成功」的地址（首帧那一记只落一次，别 4Hz 刷盘） */
  const okStreamRef = useRef("");
  const [rtError, setRtError] = useState<string | null>(null);
  const [rtLoaded, setRtLoaded] = useState(false);
  /** 取数失败后的重试世代：一次点击让 分区 / 详情 / 播放地址 三条取数一起重跑 */
  const [rtRetry, setRtRetry] = useState(0);
  /** 错误面入口：`?urn=` 深链（仅 runtime 档生效；非法 urn → 详情失败 → 文案可见） */
  const urnOverride = runtimeMode ? query.get("urn") ?? baseUrnProp ?? "" : "";
  /**
   * B 口径（Kevin 2026-12-07）：`?urn=` 只是**初始定位**，不再是永久钉死。
   * 任一用户导航（翻页 / 选集 / 返回）后置 true，此后舞台条目随池走。
   */
  const [overrideReleased, setOverrideReleased] = useState(false);
  /**
   * 返回栈恢复出来的 override 目标（该 urn 不在当前作品池时走这条通道）；null = 无。
   * 与 `overrideReleased` 正交：恢复后 overrideReleased 仍为 true ⇒ 翻页不再被压制。
   */
  const [restoreUrn, setRestoreUrn] = useState<string | null>(null);

  /**
   * **新的 `?urn=` 必须重新钉住舞台**（Kevin 2026-12-09：分类页点卡片应播放新视频）。
   *
   * `overrideReleased` 是「用户导航过就解除覆盖」的闸：一旦选集 / 翻页置 true，
   * 后续 `urnOverride` 就永久失效 —— 以前从分类页进播放会重挂 Home（闸自然归零），
   * 加了常驻的分类覆层之后 Home 不再重挂，于是「点卡片 ⇒ URL 变了、画面还是上一个」。
   * 判据用**查询串里的 urn 变了**（不是每次渲染）：只在换目标时重新钉住。
   */
  const lastOverrideRef = useRef(urnOverride);
  useEffect(() => {
    if (lastOverrideRef.current === urnOverride) return;
    lastOverrideRef.current = urnOverride;
    if (!urnOverride) return;
    setOverrideReleased(false);
    setRestoreUrn(null);
  }, [urnOverride]);

  /**
   * 三条取数（分区 / 详情 / 播放地址）共用的失败落点：
   * `failureText` 出可归因一行（命中 `FAILURE_ADVICE` 时人话主文案在最前），
   * 冷却秒从 `breakerRetryAt(peerId)` 同步读 —— 拿不到就整段省略，不编秒数；
   * 同时记下这次是不是限流 / 熔断，失败面据此决定要不要多给 `ThrottleRetry`。
   */
  const failRuntime = (err: unknown, startedAt: number, peerId?: string) => {
    setRtError(
      failureText(err, performance.now() - startedAt, {
        retryAt: breakerRetryAt(peerId),
      }),
    );
    setRtRetryNow(isRetryNow(err));
  };

  /** fixture 档舞台 = 内置夹具；runtime 档 = `runtime.home()` 的分区首条 */
  const items: StageItem[] = runtimeMode ? rtItems : fixtureStageItems;
  const sections: PppSection[] = runtimeMode ? rtSections : fixtureSections;

  const staged = items[Math.min(index, Math.max(items.length - 1, 0))];
  /**
   * 当前生效的覆盖地址：`?urn=` 初始定位（未被导航解除）或返回栈恢复目标。
   * 解除后两者皆空 ⇒ `overrideAddr` 为 null ⇒ 舞台条目回到池（staged）。
   */
  const pinnedUrn = restoreUrn ?? (overrideReleased ? "" : urnOverride);
  /** 覆盖地址拆解（**深链首播的 `entryUri` 字母逻辑照旧**：只换「谁在覆盖」，不换拼法） */
  const overrideAddr = pinnedUrn ? parseEntryUri(pinnedUrn) : null;
  /** 详情 / 播放的**目标 urn**：覆盖地址优先，否则当前舞台条目 */
  const detailTarget = pinnedUrn || staged?.urn || "";
  /** 与当前目标匹配的详情；目标已翻转而新详情未到 ⇒ null（等取数回来） */
  const rtDetailFresh = rtDetailTarget === detailTarget ? rtDetail : null;

  /**
   * `?urn=` 直达（深链播放 / 分类点条目）时，**舞台条目就是被点的那一条**：
   * 标题 / 封面 / 线路 / 分集 / 播放地址全部以 `rtDetail` 为准。
   * 早前只让「详情」跟随覆盖地址而舞台仍停在随机条目 ⇒ 点进去看到的还是首页默认视频。
   * 只认 `rtDetailFresh`：目标已翻页 / 已恢复时不拿旧详情顶着（B / C 口径）。
   */
  const overrideItem =
    overrideAddr && rtDetailFresh
      ? ({ ...rtDetailFresh, streamUrl: "" } as unknown as StageItem)
      : null;
  const item = overrideItem ?? staged;
  /** 加载期兜底（runtime 档首帧 items 可能为空；fixture 档恒等于 item） */
  const baseItem = item ?? fixtureStageItems[0];

  /**
   * 主页面（分类页）按 Esc 要能回到「刚才那条」：这里把播放窗口当前目标记进纯内存 store
   * （无痕 / 隐身天然不留痕）。只记非空目标 —— 取数中 / 空态的抖动不覆盖上一次。
   */
  const currentPeerId = item?.peerId ?? "";
  useEffect(() => {
    if (!detailTarget) return;
    setLastPlay({ urn: detailTarget, peerId: currentPeerId });
  }, [detailTarget, currentPeerId]);

  // 详情 = 舞台条目字段 + 分区线路/分集（fixture 档 = 内置详情；runtime 档 = `runtime.detail()`）
  const detail: PppDetail = runtimeMode
    ? (rtDetailFresh ?? { ...baseItem, playlists: [] })
    : {
        ...fixtureDetail,
        urn: baseItem.urn,
        peerId: baseItem.peerId,
        id: baseItem.id,
        title: baseItem.title,
        type: baseItem.type,
        description: baseItem.description,
        tags: baseItem.tags,
        score: baseItem.score,
        riskLevel: baseItem.riskLevel,
      };
  const line = detail.playlists[lineIndex] ?? detail.playlists[0];
  const episode =
    line?.episodes[Math.min(epIndex, line.episodes.length - 1)] ??
    line?.episodes[0];
  /** 本剧集数 + 夹取后的当前集下标（底部「第 k/n 集」用；epIndex 换作品那一帧可能越界） */
  const epCount = line?.episodes.length ?? 0;
  const epShown = epCount > 0 ? Math.min(Math.max(0, epIndex), epCount - 1) : 0;
  /**
   * 当前集 urn：`ppp://peer/item#<episodeId>`（进度键 `flow.progress:<urn>`）。
   *
   * **fragment 就是 episode.id 本身**，不带线路前缀：`@ppp0/runtime` 的
   * `buildResolvePlan` 把 `#` 后整段当 `episodeId`，再在 `playlists[].episodes[]` 里按 id
   * 精确匹配（大小写敏感）。早前拼成 `#main-1` / `#main-e1` 都不是 id ⇒
   * `EPISODE_NOT_FOUND` ⇒ streams 为空 ⇒ 前端把空地址发给代理 ⇒ 403。
   */
  const baseUrn = overrideAddr
    ? entryUri(overrideAddr.peerId, overrideAddr.itemId, { letter: overrideAddr.rate })
    : (item?.urn ?? "");
  const urn = baseUrn
    ? line && episode
      ? `${baseUrn}#${episode.id || episode.index}`
      : baseUrn
    : "";
  /** 域名健康度用的身份键（评级字母不参与，与地址身份同口径） */
  const healthIdentity = baseUrn ? addressKey(baseUrn) : "";

  /**
   * **换作品 ⇒ 线路 / 分集下标归零**（Kevin 2026-12-09：分类页点卡片应播放新视频）。
   *
   * 以前从分类页进播放，`Home` 会重新挂载，下标天然是 0；加了分类覆层之后 Home 常驻，
   * 上一个作品的 `lineIndex / epIndex` 会被带到新作品上（同一个作品内换集不该重置，
   * 所以判据是**作品身份 `baseUrn`**，不是整串 urn）。
   */
  useEffect(() => {
    setLineIndex(0);
    setEpIndex(0);
  }, [baseUrn]);

  const sourceName =
    sources.find((s) => s.peerId === item?.peerId)?.name ?? "未知源";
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

  /* ---- runtime 档数据链（fixture 档不进这些 effect，原路径不变） ---- */

  // 1) 首页分区 + 舞台条目：首次调用才懒初始化 runtime 单例（Promise 缓存）
  useEffect(() => {
    if (!runtimeMode) return;
    let alive = true;
    const startedAt = performance.now();
    fetchStage(readSources().map((s) => s.peerId))
      .then((st) => {
        if (!alive) return;
        setRtSections(st.sections);
        setRtItems(st.items);
        // 默认舞台：在「当前模式可见源」的候选池里随机挑一条（每次加载/切模式各挑一次）。
        // `?urn=` 直达时改为**定位到被点条目**，让底部「N / M」计数与舞台一致。
        const overrideBase = urnOverride.split("#")[0];
        const hit = overrideBase
          ? st.items.findIndex((it) => it.urn === overrideBase || it.urn.split("#")[0] === overrideBase)
          : -1;
        setIndex(
          hit >= 0
            ? hit
            : st.items.length > 0
              ? Math.floor(Math.random() * st.items.length)
              : 0,
        );
        setRtLoaded(true);
        setRtError(null);
      })
      .catch((err: unknown) => {
        // 失败面可归因：错误码 · 上游 host（能拿到就给）· 耗时 · message
        if (alive) failRuntime(err, performance.now() - startedAt);
      });
    return () => {
      alive = false;
    };
  }, [runtimeMode, rtRetry, readSources]);

  // 2) 当前条目详情（覆盖地址目标 → 非法 urn 走错误面：文案可见、舞台不塌）
  //
  // 依赖**只认字符串 urn**（`detailTarget`）：舞台 `item` 在覆盖态下是 `rtDetail` 派生的，
  // 若把 `item` 放进依赖会「setRtDetail → item 变 → 重新取数 → 清空 → item 变」自激循环。
  // 同时记下这份详情属于哪个 target：目标翻转而新详情未到时，旧详情一概当过期处理
  // （`rtDetailFresh`），避免「新作品 + 旧分集」拼出一帧错 urn。
  useEffect(() => {
    if (!runtimeMode || !detailTarget) return;
    const target = detailTarget;
    let alive = true;
    setRtDetail(null);
    setRtDetailTarget(target);
    const startedAt = performance.now();
    getDetail(target)
      .then((d) => {
        if (!alive) return;
        setRtDetail(d);
        setRtError(null);
      })
      .catch((err: unknown) => {
        if (alive) failRuntime(err, performance.now() - startedAt, item?.peerId);
      });
    return () => {
      alive = false;
    };
  }, [runtimeMode, detailTarget, rtRetry]);

  // 3) 播放地址走 runtime.playback（换线路 / 换集 → urn 变 → 重新取址）
  //
  // 两条硬约束（Kevin 报「计数/标题变了、视频还是上一个」之后补的）：
  //  ① **详情未到先不取址**：换片瞬间 `detail.playlists` 还是空的，`urn` 会退化成
  //     没有 `#episodeId` 的半成品，取回来只会是 EPISODE_NOT_FOUND；
  //  ② **身份一变就先清地址**：否则 `stream` 仍是上一条的字符串（引用相同）⇒ 播放器
  //     的装载 effect 不会重挂，旧媒体继续播 = 「换片不换视频」。
  const detailReady = !runtimeMode || rtDetailFresh !== null;
  useEffect(() => {
    if (!detailTarget) return;
    appLog(`target ${detailTarget} · ready=${detailReady ? 1 : 0} · runtime=${runtimeMode ? 1 : 0}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailTarget]);
  useEffect(() => {
    if (!runtimeMode || !urn) return;
    setRtStreams([]);
    setRtStreamUrl("");
    setStreamUrn("");
    if (!detailReady) return;
    let alive = true;
    const startedAt = performance.now();
    getPlayback(urn)
      .then((pb) => {
        if (!alive) return;
        // 候选按**域名健康度**排序（退避中的域名沉底但不删，Kevin 2026-12-09 A 版）
        /**
         * **备用域名派生候选**（Kevin 2026-12-09 C 件）：源声明了 `m=` / `mirrors` 时，
         * 用镜像域名 + 原 path/query 猜同路径地址，追加在原候选之后（主地址仍排最前）。
         * 之后统一按域名健康度排序 —— 主域失败过的会被镜像顶上来。
         */
        const withMirrors = deriveMirrorStreams(pb.streams, mirrorsForPeer(item?.peerId ?? ""));
        const ordered = orderByHostHealth(
          withMirrors,
          healthFor(addressKey(urn.split("#")[0])),
          Date.now(),
        );
        setRtStreams(ordered);
        setRtStreamUrl(ordered[0]?.url ?? "");
        setStreamUrn(urn);
        appLog(
          `playback ${urn} → ${pb.streams.length} 条` +
            (withMirrors.length > pb.streams.length
              ? `（+${withMirrors.length - pb.streams.length} 镜像派生）`
              : "") +
            ` · ${(ordered[0]?.url ?? "").slice(0, 72) || "（空地址）"}`,
        );
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setRtStreams([]);
        setRtStreamUrl("");
        setStreamUrn("");
        appLog(
          `playback-fail ${urn} → ${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
        );
        failRuntime(err, performance.now() - startedAt, item?.peerId);
      });
    return () => {
      alive = false;
    };
  }, [runtimeMode, urn, detailReady, rtRetry]);

  /**
   * 换一批候选（换片 / 换集 / 重试重取）→ 游标归零，重新从主地址开始。
   * `rtStreams` 每次取址都会换引用（先清空再填），所以这条正好覆盖所有换址入口。
   */
  useEffect(() => {
    setStreamIndex(0);
    failedUrlRef.current = "";
  }, [rtStreams]);

  /**
   * **换片 / 换集 / 直达 ⇒ 自动起播**（Kevin 2026-12-09：换片之后不自动播放）。
   *
   * 口径（按身份 `urn` 判，不按地址字符串判）：
   *  - 地址到位（`rtStreamUrl` 非空）且身份**变了** ⇒ `play()`；
   *  - **首帧**（本次挂载第一次拿到地址）：只有带 `?urn=` 的直达才自动播 ——
   *    普通浏览舞台保持「点一下才开始」的老手感；
   *  - 尊重设置项 `autoplay`（关掉就一律不自动播）；
   *  - 换备用域名（`rtStreamUrl` 变、身份不变）不重播，交给 failover 自己接；
   *  - 身份还没挂上媒体的那一帧由 Player 的 `pendingPlay` 兜住（挂载完成即补播）。
   */
  const playedUrnRef = useRef("");
  useEffect(() => {
    if (!urn || !rtStreamUrl) return;
    if (streamUrn !== urn) return; // 地址还是上一条的：等新地址
    const prev = playedUrnRef.current;
    if (prev === urn) return;
    playedUrnRef.current = urn;
    if (!loadSettings().autoplay) return;
    if (!prev && !urnOverride) return; // 首帧且非直达：保持原手感
    appLog(`autoplay ${urn}`);
    playerRef.current?.play();
  }, [urn, rtStreamUrl, streamUrn, urnOverride]);

  // 观看记录：进入舞台条目即记一条历史（同 urn 置顶去重、上限 200；位置与进度键取齐）
  useEffect(() => {
    if (sources.length === 0 || !item || !urn) return;
    recordHistory({
      urn,
      peerId: item.peerId,
      title: item.title,
      cover: typeof item.cover === "string" ? item.cover : undefined,
      type: item.type,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urn, sources.length]);

  /* ================= 导航轴（口径①「单序列」）+ 返回栈（口径③） ================= */

  /** 返回栈：跳转**之前**压入当前位置（不靠 urn effect —— 否则自动起播 / 续播会误入栈） */
  const [navStack, setNavStack] = useState<NavEntry[]>([]);
  const stackTop: NavEntry | null =
    navStack.length > 0 ? navStack[navStack.length - 1] : null;

  /** 压当前快照（urn 还没出来 = 还在加载，不压） */
  const pushNavNow = useCallback(() => {
    if (!urn || !item) return;
    setNavStack((s) => pushNav(s, { urn, title: item.title, index, lineIndex, epIndex }));
  }, [urn, item, index, lineIndex, epIndex]);

  /**
   * B 口径：任一用户导航后 `?urn=` 降级为「初始定位」—— override 不再压制翻页。
   * 落点由 nav / goBack 自己 setIndex，这里只解除钉死并清掉恢复通道。
   */
  const releasePinForNav = useCallback(() => {
    setOverrideReleased(true);
    setRestoreUrn(null);
  }, []);

  /**
   * 选集 / 换线路：留在**当前作品**上解除钉死。
   * 当前条目在池里 ⇒ index 指到它（池接管，舞台条目不跳走）；
   * 不在池（搜索 / 深链进来的）⇒ 维持 restore 通道显示它，但 overrideReleased 已为 true，
   * 之后的翻页一律按池走（不再被钉死）。
   */
  const releasePinKeepWork = useCallback(() => {
    setOverrideReleased(true);
    if (items.length === 0) return;
    const base = baseUrn.split("#")[0];
    if (!base) return;
    const hit = items.findIndex((it) => (it.urn || "").split("#")[0] === base);
    if (hit >= 0) {
      setRestoreUrn(null);
      setIndex(hit);
    } else {
      setRestoreUrn(base);
    }
  }, [items, baseUrn]);

  /**
   * 翻页唯一入口：滚轮 / 双击 ↑↓ / 上下按钮 / onEnded / onPrev / onNext 全走这里。
   * 落点计算在纯函数 `nextNav`（`navStep.ts`，单测直打）；换片不手动 seek(0) ——
   * urn 变化时 useProgress 先存旧集进度、再按新集进度归零 / 续播。
   */
  const nav = useCallback(
    (delta: number) => {
      if (lockedRef.current) return;
      if (items.length === 0) return; // runtime 档首帧未加载（fixture 档恒有条目）
      const epCount = line?.episodes.length ?? 0;
      const res = nextNav(
        { index, lineIndex, epIndex },
        { poolCount: items.length, epCount },
        delta,
      );
      if (res.kind === "edge") {
        // 边界也要有话说（池只有 1 条且单集时的提示），绝不哑键
        if (res.hint) playerRef.current?.showOsd(res.hint);
        return;
      }
      pushNavNow(); // 跳转之前压栈（C）
      releasePinForNav(); // ?urn= 解除钉死（B）
      setPlayError(null);
      if (res.kind === "episode") {
        setEpIndex(res.epIndex);
        playerRef.current?.showOsd(res.hint ?? `第 ${res.epIndex + 1}/${epCount} 集`);
        return;
      }
      setIndex(res.index);
      setLineIndex(res.lineIndex);
      setEpIndex(res.epIndex);
      const title = items[res.index]?.title ?? "";
      playerRef.current?.showOsd(`${delta > 0 ? "▶ 下一部" : "◀ 上一部"}：${title}`);
    },
    [items, line, index, lineIndex, epIndex, pushNavNow, releasePinForNav],
  );

  /** 换线路：该线路第 1 集（新 urn，各自续播）——跳转前压栈、留在本作品上解除钉死 */
  const selectLine = useCallback(
    (next: number) => {
      if (next === lineIndex) return;
      pushNavNow();
      releasePinKeepWork();
      setLineIndex(next);
      setEpIndex(0);
    },
    [lineIndex, pushNavNow, releasePinKeepWork],
  );

  /** 切分集：旧集进度由 useProgress 在 urn 变化时先落盘，跨集不沿用时间 */
  const selectEpisode = useCallback(
    (lineNo: number, ep: number) => {
      if (lineNo === lineIndex && ep === epIndex) return;
      pushNavNow();
      releasePinKeepWork();
      setLineIndex(lineNo);
      setEpIndex(ep);
    },
    [lineIndex, epIndex, pushNavNow, releasePinKeepWork],
  );

  /* ---------------- 清单 / 视图 / 循环：切换 + 播完续播（Kevin 2026-12-09） ---------------- */

  /** 清单状态切换：真源在 localStorage，本页 state 由 `subscribeLists` 回灌 */
  const toggleList = useCallback(() => {
    const next = persistListStatus(listStatus === "nature" ? "custom" : "nature");
    showModeToast(next === "custom" ? "custom_list" : "nature_list");
  }, [listStatus]);

  const toggleView = useCallback(() => {
    const next = persistViewStatus(viewStatus === "genre" ? "series" : "genre");
    showModeToast(next === "series" ? "series_list" : "genre_list");
  }, [viewStatus]);

  const toggleLoop = useCallback(() => {
    const next = persistLoopStatus(loopStatus === "single" ? "list" : "single");
    showModeToast(next === "list" ? "list_loop" : "single_loop");
  }, [loopStatus]);

  /**
   * **播完 ⇒ 选下一个**（唯一入口，判定全在纯函数 `state/nextPick`）。
   *
   * 落点分三种：
   *  - 重播（单视频循环）→ `seekTo(0) + play()`；
   *  - 下一集 → 复用 `selectEpisode`（压栈 + 进度各自保存）；
   *  - 同类 / 池内条目 → 直接改下标（`pushNavNow` 压栈，风格与翻页一致）；
   *  - 自选列表 / 池外条目 → 走 override 通道（`setRestoreUrn`），与「返回上一个播放」同一条路。
   *
   * 剧集播完会先切成类视图再播同类下一个（Kevin 口径：不停下）。
   */
  /** 三份候选（同类 / 剧集 / 自选）——播完续播与手动「下一条」共用 */
  const nextInputs = useCallback(
    (loop: LoopStatus) => {
      const episodes = (line?.episodes ?? []).map((ep) => `${baseUrn}#${ep.id || ep.index}`);
      return {
        loop,
        listStatus,
        view: viewStatus,
        currentUrn: urn,
        workIndex: index,
        siblings: items.map((it) => it.urn ?? "").filter(Boolean),
        episodes,
        epIndex: epShown,
        custom: readCustomList(),
      };
    },
    [line, baseUrn, listStatus, viewStatus, urn, index, items, epShown],
  );

  /** 把判定结果落到界面（播完续播 / 手动下一条共用一条通道） */
  const applyNextAction = useCallback(
    (action: ReturnType<typeof pickNext>) => {
      if (action.kind === "stop") {
        playerRef.current?.showOsd("清单里的内容播完了");
        return;
      }
      if (action.kind === "replay") {
        playerRef.current?.seekTo(0);
        playerRef.current?.play();
        playerRef.current?.showOsd("单视频循环");
        return;
      }
      // 剧集播完 ⇒ 切成类视图（先落盘，后面的起播照新视图走）
      if (action.view && action.view !== viewStatus) persistViewStatus(action.view);
      const episodes = (line?.episodes ?? []).map((ep) => `${baseUrn}#${ep.id || ep.index}`);
      const epAt = episodes.findIndex((u) => u === action.urn);
      if (action.reason === "episode" && epAt >= 0) {
        selectEpisode(lineIndex, epAt);
        return;
      }
      const workAt = items.findIndex((it) => sameIdentity(it.urn ?? "", action.urn));
      if (workAt >= 0) {
        pushNavNow();
        releasePinForNav();
        setIndex(workAt);
        setLineIndex(0);
        setEpIndex(0);
        playerRef.current?.showOsd(`▶ ${items[workAt]?.title ?? ""}`);
        return;
      }
      // 自选列表 / 不在当前池：用 override 通道播它
      setRestoreUrn(action.urn);
    },
    [
      line,
      baseUrn,
      viewStatus,
      items,
      lineIndex,
      pushNavNow,
      releasePinForNav,
      selectEpisode,
    ],
  );

  /** **播完 ⇒ 选下一个**（按三组状态判定；判定本体在纯函数 `state/nextPick`） */
  const advanceAfterEnded = useCallback(() => {
    const action = pickNext(nextInputs(loopStatus));
    appLog(`next ${action.kind}${action.kind === "urn" ? ` → ${action.urn}` : ""} · ${action.reason}`);
    applyNextAction(action);
  }, [nextInputs, loopStatus, applyNextAction]);

  /**
   * **手动「下一条」**（导轨 `btn_next`）：手动就是明确要往下走 ⇒ 忽略 `single_loop`，
   * 其余判定与播完续播完全一致（自然+类视图 → 同类；自然+集视图 → 下一集；
   * 自选 → 自选列表下一条）。
   */
  const goNext = useCallback(() => {
    const action = pickNext(nextInputs("list"));
    appLog(`next-manual ${action.kind}${action.kind === "urn" ? ` → ${action.urn}` : ""} · ${action.reason}`);
    applyNextAction(action);
  }, [nextInputs, applyNextAction]);

  /**
   * C 口径：「◀ 上一个」（按钮 / Alt+← / Backspace）——按集回退、可连退到底。
   * 恢复直接用栈里存的 lineIndex / epIndex（不反查 detail）；池内条目按 urn 定位，
   * 不在池（搜索 / 深链）则走 override 通道恢复 —— 但 overrideReleased 保持 true，
   * 恢复后翻页依然按池走（不再被钉死）。
   */
  const goBack = useCallback(() => {
    if (lockedRef.current) return;
    const popped = popNav(navStack);
    if (!popped) return;
    const top = popped.entry;
    setNavStack(popped.rest);
    setOverrideReleased(true);
    setPlayError(null);
    const base = top.urn.split("#")[0];
    const hit =
      items[top.index] && (items[top.index].urn || "").split("#")[0] === base
        ? top.index
        : items.findIndex((it) => (it.urn || "").split("#")[0] === base);
    if (hit >= 0) {
      setRestoreUrn(null);
      setIndex(hit);
    } else if (base) {
      setRestoreUrn(base); // 不在当前池 → override 通道恢复
    }
    setLineIndex(top.lineIndex);
    setEpIndex(top.epIndex);
    // OSD：同一部作品内按集回退报集数；跨作品报「◀ 上一部」（复用 Player 的 800ms 通道）
    const currentBase = baseUrn.split("#")[0];
    const epCount = base === currentBase ? (line?.episodes.length ?? 0) : 0;
    playerRef.current?.showOsd(
      epCount > 1
        ? `第 ${Math.min(top.epIndex, epCount - 1) + 1}/${epCount} 集`
        : `◀ 上一部：${top.title}`,
    );
  }, [navStack, items, index, baseUrn, line]);

  // Ctrl+↑/↓ = **次选**触发器（主口径是播放器内的连续双击 ↑/↓，见 useShortcuts）。
  // 输入框聚焦时不拦截；锁定时由 nav 拦截。必须显式判 `ctrlKey && !metaKey && !altKey`：
  // 裸 ↑/↓ 归播放器（单按亮度 / 双击换片），⌘/⌥+方向键是系统与浏览器的语义，
  // 一律不拿来切片；本监听与双击判定各看各的修饰键，互不串台。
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
      if (!e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        nav(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        nav(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  /**
   * 播放地址：
   *  - fixture 档 = 夹具直链经宿主本地代理（无代理 → 空串，占位画面）；
   *  - runtime 档 = `runtime.playback()` 拿到的地址（浏览器无 Tauri 代理时直连，
   *    加载失败由 onMediaError 切回占位 —— 允许「加载失败但 URL 正确」）。
   */
  /** 当前候选（runtime 档）：主地址不可达时游标后移，Referer / 格式都跟着**实际在用的那条**走 */
  const streamCursor = clampStreamIndex(streamIndex, rtStreams.length);
  const activeStream = runtimeMode ? rtStreams[streamCursor] : undefined;
  const rawStream = runtimeMode
    ? activeStream?.url || rtStreamUrl
    : baseItem.streamUrl;
  // 插件声明的 Referer：只有 runtime 档的 playback 才带 headers（fixture 档恒不带）
  const streamReferer = runtimeMode ? refererOf(activeStream?.headers) : undefined;
  // 地址为空时**绝不能**往代理发（`?u=` 空串会被判成非法上游，返回 403 误导成网络问题）
  const noStream = !rawStream;

  /* ---- P0-2：起播前的地址可达性（判的是上游原始地址，见 unreachableUpstream 注释） ---- */
  /** 真·不可达（回环 / 私网 / 链路本地 / ULA）：地址**不交给播放器**，也就没有自动重试可言 */
  const unreachableHost = unreachableUpstream(rawStream);
  /** IPv6 直连（全局单播）：不断言不可达，只给「可能」级提示 + 「仍然尝试」 */
  const ipv6Direct = unreachableHost === undefined && isIpv6DirectStream(rawStream);
  /** 关卡未过（没点「仍然尝试」）或首次播放失败 → 地址先扣着，点了才交出去 */
  const ipv6Gate = ipv6Direct && (!ipv6Acked || playError !== null);
  /** 扣着不给播放器的两种情形（真不可达恒扣着；IPv6 关卡过了就放行） */
  const heldBack = unreachableHost !== undefined || ipv6Gate;
  // 换地址（换片 / 换集 / 重新取址）→ IPv6 关卡重新来过，新地址要重新点一次
  useEffect(() => {
    setIpv6Acked(false);
  }, [rawStream]);

  const stream = runtimeMode
    ? playError !== null || noStream || heldBack
      ? ""
      : proxy
        ? proxiedUrl(rawStream, proxy, streamReferer)
        : rawStream
    : proxy && !playError && !noStream && !heldBack
      ? proxiedUrl(baseItem.streamUrl, proxy)
      : "";

  // 占位层只在「没有真实流」或「播放出错」时出现——
  // 早期用 `!proxy` 会让浏览器预览下不透明的占位层永远盖住正在播的视频（画面看不见但 rs=4 在推进）。
  const demo = !stream || playError !== null;

  /**
   * 占位文案优先级：**真不可达**（直接给结论，不给动作）> **IPv6 直连**
   * （起播前给「可能」级提示；首次播放失败换成 `IPV6_DIRECT_FAIL_HINT` 并保留失败归因）
   * > 原有的播放错误 / 无地址 / 无代理文案（逐字照旧）。
   */
  const reachHint = unreachableHost
    ? unreachableStreamText(unreachableHost)
    : ipv6Direct
      ? playError !== null
        ? `${ipv6DirectHint(rawStream)} · ${playError}`
        : ipv6DirectHint(rawStream)
      : undefined;

  /**
   * 备用地址（备用域名）切换（Kevin 2026-12-09）：源在一集里给了多条候选流，
   * 主地址不可达就自动切下一条，不再停在错误占位。
   * 判定在 `planFailover()`（纯函数，有单测）；这里只负责执行 + 可见反馈。
   * 返回 true = 已经切走（调用方不要再报错）。
   */
  const failoverToBackup = useCallback(
    (url: string): boolean => {
      if (!runtimeMode) return false;
      // 同一条地址的重复错误只切一次，别把候选一路撸到底
      if (!url || failedUrlRef.current === url) return false;
      const plan = planFailover(streamCursor, rtStreams.length);
      if (!plan) return false;
      failedUrlRef.current = url;
      setPlayError(null); // 上一跳的失败占位不许闪一下
      setStreamIndex(plan.next);
      playerRef.current?.showOsd(plan.message, FAILOVER_OSD_MS);
      return true;
    },
    [runtimeMode, streamCursor, rtStreams.length],
  );

  /**
   * 起播前就能判定的「真不可达」（回环 / 私网 / 链路本地）：这种地址压根不交给播放器，
   * 有备用就直接跳过它 —— P0-2 原本在这里停住，用户只看到「不可达」却没法继续。
   */
  useEffect(() => {
    if (!runtimeMode || !rawStream) return;
    if (unreachableUpstream(rawStream) === undefined) return;
    failoverToBackup(rawStream);
  }, [runtimeMode, rawStream, failoverToBackup]);

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) < 8) return;
    const now = Date.now();
    if (now - lastWheelRef.current < 400) return;
    lastWheelRef.current = now;
    nav(e.deltaY > 0 ? 1 : -1);
  };

  /**
   * 「导入源」= 把内置演示舞台源写进注册表（QA 档专用，门 g2/g3/g4/G7 都点它）。
   * 生产档没有内置源可导，这个按钮也不渲染 —— 整段只在 FIXTURES 下存在，
   * 否则演示源的名称 / 说明会跟着进产物。
   */
  const importDemoSource = FIXTURES
    ? () => {
        // upsert：同 peerId 覆盖（若此前被删除 / 停用则复活并启用），不产生重复条目
        // runtime 档补的是「已注册进 runtime 的 L0 源」；fixture 档仍是内置舞台源
        const entry = runtimeMode
          ? (BUILTIN_SOURCES.find((s) =>
              BROWSE_PEERS.some((p) => p.peerId === s.peerId),
            ) ?? DEMO_SOURCE)
          : DEMO_SOURCE;
        if (!entry) return;
        upsertSource({ ...entry, enabled: true, deleted: undefined });
        setSources(readSources());
        setIndex(0);
      }
    : () => undefined;

  /**
   * 失败面的重试行：普通「重试」**一直在**（其它错误只有它）；限流 / 熔断两类
   * （`isRetryNow` = `RATE_LIMITED` / `CIRCUIT_OPEN`）时旁边多渲染一个 `ThrottleRetry`
   * （先 `clearRuntimeCaches()` 再取数），它忙碌时普通「重试」一起禁掉 = 禁用重复点击。
   */
  const retryRow = (testId: string) => (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        data-testid={testId}
        disabled={rtRetryBusy}
        onClick={() => setRtRetry((n) => n + 1)}
      >
        <IconRefresh className="btn-icon" />
        重试
      </button>
      {rtRetryNow ? (
        <ThrottleRetry
          testId={`${testId}-now`}
          onRetry={() => setRtRetry((n) => n + 1)}
          onBusyChange={setRtRetryBusy}
        />
      ) : null}
    </>
  );

  // ---- 无可用源：大号空态（无 toast） ----
  if (sources.length === 0) {
    return (
      <div className="empty" data-testid="home-empty">
        <h2 className="empty-title">还没有导入任何源</h2>
        <p className="empty-sub">
          流播不内置任何内容源。导入源清单或本地文件后，这里会变成沉浸式播放舞台。
        </p>
        <div className="empty-actions">
          {/* QA 档：内置演示源一键导入（门 g2/g3/g4/G7 的入口）；生产档没有演示源可导 */}
          {FIXTURES ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="import-source"
              onClick={importDemoSource}
            >
              导入源
            </button>
          ) : null}
          <button
            type="button"
            className={FIXTURES ? "btn btn-ghost" : "btn btn-primary"}
            data-testid="go-sources"
            onClick={() => navigate("/sources")}
          >
            {FIXTURES ? "去源管理" : "去源管理导入"}
          </button>
        </div>
      </div>
    );
  }

  // ---- runtime 档：分区 / 条目未到（或首帧失败）→ 舞台壳 + 加载 / 错误文案，不白屏 ----
  if (!item) {
    return (
      <div className="stage" data-testid="stage">
        <div className="stage-main">
          <p
            className="stage-sections"
            data-testid="stage-sections"
            title="首页分区"
          >
            {rtError ? null : "加载中…"}
          </p>
          <p
            className="stage-error"
            data-testid="stage-error"
            role="status"
            data-failure={rtError ?? ""}
          >
            {rtError ? `加载失败：${rtError}` : null}
          </p>
          {rtError ? retryRow("stage-retry") : null}
        </div>
      </div>
    );
  }

  // ---- 有源：沉浸式舞台 + 详情抽屉 ----
  return (
    <div
      className="stage"
      data-testid="stage"
      onWheel={onWheel}
      /* 候选流读数（QA 用）：现在在用第几条 / 一共几条；非 runtime 档不出现 */
      data-stream-index={runtimeMode ? streamCursor : undefined}
      data-stream-count={runtimeMode ? rtStreams.length : undefined}
    >
      <div className="stage-main">
        <Player
          ref={playerRef}
          silent={silent}
          stream={stream}
          streamFormat={runtimeMode ? activeStream?.format : undefined}
          /* 媒体身份：urn 变就重挂媒体，即使两条内容返回了同一个 URL */
          mediaKey={urn}
          urn={urn}
          title={item.title}
          demo={demo}
          demoHint={
            reachHint ??
            playError ??
            (noStream
              ? `该条目没有可播放地址（${urn || "urn 缺失"}）· 源未提供地址，或地址被出口策略拒绝`
              : undefined) ??
            "未连接宿主本地代理（浏览器预览），此处为占位画面；桌面壳内将经 127.0.0.1 本地代理播放。"
          }
          demoAction={
            // 真·不可达：不给动作（地址压根不交出去，也就没有重试可言）；
            // IPv6 直连：起播前 / 首播失败后都给「仍然尝试」（点了才把地址交给播放器）
            ipv6Gate
              ? {
                  label: "仍然尝试",
                  onClick: () => {
                    setPlayError(null);
                    setIpv6Acked(true);
                  },
                }
              : undefined
          }
          subtitles={subtitles}
          onMediaError={(msg) => {
            // 域名级记账（Kevin 2026-12-09 A 版）：失败只记这个域名，5s→15s→60s→5min 退避
            const failedHost = hostOfUrl(rawStream);
            if (runtimeMode && failedHost && healthIdentity) {
              recordHealth(healthIdentity, failedHost, false, Date.now(), MEDIA_BACKOFF_STEPS_MS);
              appLog(`media-fail ${failedHost} · ${msg}`.slice(0, 200));
            }
            // 主地址不可达 → 先试备用候选（源给了多条地址 / 备用域名的自动切换）
            if (failoverToBackup(rawStream)) return;
            // 全域名都在退避里 ⇒ 才是「源级故障」，这时才说冷却（否则别拿熔断糊弄人）
            const now = Date.now();
            const hosts = healthFor(healthIdentity);
            if (runtimeMode && allHostsInBackoff(rtStreams, hosts, now)) {
              const at = soonestRetryAt(rtStreams, hosts);
              const sec = at ? Math.max(1, Math.ceil((at - now) / 1000)) : null;
              setPlayError(
                `该源所有地址都不可用${sec ? `（${sec}s 后可再试）` : ""} · 最后错误：${msg}`,
              );
              return;
            }
            const tried =
              runtimeMode && rtStreams.length > 1
                ? `（已试 ${Math.min(streamCursor + 1, rtStreams.length)}/${rtStreams.length} 个地址）`
                : "";
            // 把「实际拿去播的地址」一并显示（token 打码）：能直接看出走没走本地代理
            setPlayError(
              `${msg} · 流=${
                stream
                  ? stream.replace(/t=[^&]+/, "t=***").slice(0, 120)
                  : "(空)"
              }${tried}`,
            );
          }}
          onProgress={(current) => {
            // 首帧成功 ⇒ 该域名「成功即清零」（Kevin 2026-12-09 A 版）；每地址只记一次
            if (!runtimeMode || !stream || !healthIdentity) return;
            if (current < 0.2 || okStreamRef.current === stream) return;
            const host = hostOfUrl(stream);
            if (!host) return;
            okStreamRef.current = stream;
            recordHealth(healthIdentity, host, true);
          }}
          onLockChange={(next) => {
            lockedRef.current = next;
          }}
          /* 播完**停在本集片尾**，不自动连播：中心给半透明 replay 图标（Kevin 2026-12-08）。
             想继续看下一集走翻页 / PageDown；若以后要“自动连播”，把这里换回 nav(1)，
             并把 replay 图标限制成「没有下一集时才出现」。 */
          onEnded={advanceAfterEnded}
          onPrev={() => nav(-1)}
          onNext={() => nav(1)}
          onPrevPlay={goBack}
          onSwitchBy={(d) => nav(d)}
          /* 分集（UI 单 B）：线路分集透传；切集只改 epIndex → urn 变 → 照旧重取播放地址 */
          episodes={line?.episodes}
          episodeIndex={epIndex}
          onSelectEpisode={(i) => selectEpisode(lineIndex, i)}
          /* 循环状态（Kevin 2026-12-09）：按钮在控制栏，状态在这里落盘 */
          loop={loopStatus}
          onToggleLoop={toggleLoop}
          /* 左侧导轨（Kevin 2026-12-09 定稿）：
             锚点 = 画面垂直中线，骑在中线上的那枚是 `btn_home`。
             · play_mode（home 没开）：btn_last → btn_view_status? → btn_list_status ‖中线‖ btn_home → btn_next
             · select_mode（home 已开）：btn_incognito → btn_home（关掉覆层回播放）
             分组绝对定位 ⇒ 中间那枚不显示时上方按钮自动下落补位。 */
          rail={overlayOpen ? (
            <div className="player-rail" data-testid="player-rail" data-rail-mode="select">
              <div className="rail-above">
                <button
                  type="button"
                  className="rail-btn"
                  data-testid="btn-incognito"
                  aria-label={privacy ? "退出无痕" : "无痕模式"}
                  title={privacy ? "退出无痕" : "无痕模式"}
                  aria-pressed={privacy}
                  onClick={() => applyModeAction("incognito")}
                >
                  {privacy ? <IconFootprintOff /> : <IconFootprint />}
                </button>
              </div>
              <div className="rail-home">
                <button
                  type="button"
                  className="rail-btn"
                  data-testid="btn-home"
                  aria-label="关闭 home，回到播放"
                  aria-pressed
                  title="关闭 home（回播放窗口）"
                  onClick={() => setCategoryOverlay(false)}
                >
                  <IconGrid />
                </button>
              </div>
            </div>
          ) : (
            <div className="player-rail" data-testid="player-rail" data-rail-mode="play">
              <div className="rail-above">
                {/* `btn_last`：返回**上一个播放**（功能不变，图标向上） */}
                <button
                  type="button"
                  className="rail-btn"
                  data-testid="btn-last"
                  aria-label="上一个播放"
                  title={
                    stackTop
                      ? `上一个播放：${stackTop.title}`
                      : "上一个播放（还没有可回退的记录）"
                  }
                  disabled={!stackTop}
                  onClick={goBack}
                >
                  <IconArrowUp />
                </button>
                {/* 视图状态只在自然播放列表下有效（自选列表没有「同类 / 剧集」之分）；
                    它不显示时，btn_list_status 与 btn_last 自然下落补位 */}
                {listStatus === "nature" ? (
                  <button
                    type="button"
                    className="rail-btn"
                    data-testid="btn-view-status"
                    data-view-status={viewStatus}
                    aria-label={
                      viewStatus === "genre"
                        ? "类视图（点击切换为集视图）"
                        : "集视图（点击切换为类视图）"
                    }
                    aria-pressed={viewStatus === "series"}
                    title={viewStatus === "genre" ? "类视图：同类视频" : "集视图：本剧剧集"}
                    onClick={toggleView}
                  >
                    {viewStatus === "genre" ? <IconViewGenre /> : <IconViewSeries />}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rail-btn"
                  data-testid="btn-list-status"
                  data-list-status={listStatus}
                  aria-label={
                    listStatus === "nature"
                      ? "自然播放列表（点击切换为自选播放列表）"
                      : "自选播放列表（点击切换为自然播放列表）"
                  }
                  aria-pressed={listStatus === "custom"}
                  title={listStatus === "nature" ? "自然播放列表" : "自选播放列表"}
                  onClick={toggleList}
                >
                  {listStatus === "nature" ? <IconListNature /> : <IconListCustom />}
                </button>
              </div>
              <div className="rail-home">
                {/* `btn_home`：打开分类页（= select_mode）。以前在左下角，现在骑在中线上 */}
                <button
                  type="button"
                  className="rail-btn"
                  data-testid="btn-home"
                  aria-label="打开 home（分类页）"
                  title="home（分类页）"
                  onClick={() => setCategoryOverlay(true)}
                >
                  <IconGrid />
                </button>
              </div>
              <div className="rail-below">
                {/* `btn_next`：播放下一条（按 list_status / view_status 选，见 `goNext`） */}
                <button
                  type="button"
                  className="rail-btn"
                  data-testid="btn-next"
                  aria-label="下一条视频"
                  title="下一条视频"
                  onClick={goNext}
                >
                  <IconArrowDown />
                </button>
              </div>
            </div>
          )}
          /* 中央提示：挂在 .player 子树内 ⇒ 元素全屏时也看得见（Kevin 2026-12-09） */
          overlay={<ModeToast />}
          /* 右上角信息块：计数 / 集号 / 标题 / 选集（从底部搬来） */
          topMeta={
            <div
              className="player-topmeta"
              data-testid="stage-meta"
              title="查看详情"
              onClick={() => setDrawerOpen(true)}
            >
              <span className="pt-count" data-testid="stage-index">
                {index + 1} / {items.length}
                {epCount > 1 ? (
                  <span className="pt-ep" data-testid="stage-ep-index">
                    {` 第 ${epShown + 1}/${epCount} 集`}
                  </span>
                ) : null}
              </span>
              <h2 className="pt-title" data-testid="stage-title">
                {item.title}
              </h2>
              {epCount > 1 ? (
                <button
                  type="button"
                  className="pt-eps-link"
                  data-testid="stage-eps-link"
                  title="选集：同系列其它剧集"
                  onClick={(e) => {
                    e.stopPropagation();
                    playerRef.current?.openEpisodes();
                  }}
                >
                  选集 ›
                </button>
              ) : null}
            </div>
          }
        />

        {/* 「当前源 / <源名>」这条角标已删（Kevin 2026-12-09：保持画面清爽）；
            对应的 CSS 段 `.stage-sources*` 一并移除，`.stage-sections` 顶到 top:12px 补位。 */}

        {/* 首页分区标题（fixture 档 = 内置分区名；runtime 档 = `runtime.home()` 的分区名 ⊆ 夹具分类名） */}
        <p
          className="stage-sections"
          data-testid="stage-sections"
          title="首页分区"
        >
          {runtimeMode && !rtLoaded && !rtError
            ? "加载中…"
            : sections.map((s) => s.title).join(" / ")}
        </p>

        {/* 错误面：runtime 抛错的可见文案（fixture 档恒为空 → :empty 隐藏，不改版式） */}
        <p
          className="stage-error"
          data-testid="stage-error"
          role="status"
          data-failure={rtError ?? ""}
        >
          {rtError ? `加载失败：${rtError}` : null}
        </p>
        {rtError ? retryRow("stage-retry") : null}

        <button
          type="button"
          className="stage-info"
          data-testid="more-info"
          aria-label="更多信息"
          aria-expanded={drawerOpen}
          title="更多信息"
          onClick={() => setDrawerOpen((o) => !o)}
        >
          <IconPriorityHigh />
        </button>

        {/* 底部标题行与上下切换整块移除（Kevin 2026-12-09）：
            计数据/标题在右上角，上一个/下一个在左侧导轨，滚轮与双击 ↑↓ 快捷键照旧可用。 */}
      </div>

      {drawerOpen && (
        <DetailDrawer
          detail={detail}
          streams={runtimeMode ? rtStreams : fixtureStreams}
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