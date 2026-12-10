// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useMemo, useRef, useState } from "react";
import { entryUri } from "../ppp-addr";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "../router";
import PageClose from "../components/PageClose";
import {
  BROWSE_PEERS,
  breakerRetryAt,
  fetchSearch,
  failureText,
  getPlayback,
  isAbortError,
  isIpv6DirectStream,
  isRetryNow,
  isRuntimeData,
  ipv6DirectHint,
  listLivePeers,
  unreachableStreamHost,
  unreachableStreamText,
  type BrowseItem,
} from "../data";
import { loadGridCols, type GridCols } from "../state/settings";
import { isSourceVisible, listedSources } from "../state/sources";
import { FIXTURES } from "../flags";
import EmptySources from "../components/EmptySources";
import ThrottleRetry from "../components/ThrottleRetry";
import { subscribeMode } from "../state/mode";
import { recordHistory } from "../state/library";
import {
  HISTORY_LIMIT,
  clearHistory,
  loadScope,
  pushHistory,
  readHistory,
  saveScope,
  type ScopeMode,
  type SearchScope,
} from "../state/search";
import PosterCard, { posterData } from "../components/PosterCard";
import Player from "../components/Player/Player";
import {
  IconChevronLeft,
  IconClose,
  IconFilter,
  IconRefresh,
  IconSearch,
} from "../icons";

/**
 * 搜索页（docs §2.2「搜索」一行）：
 *  顶部搜索框 + 右侧「范围」按钮 —— 三档（单源 / 多源 / 综合），存 `flow.searchScope`，
 *   与首页源选择 `flow.sources` 互不影响（两套键、两套语义）；
 *  未搜索时展示本地历史（≤20 条、去重置顶、点击重搜、可清空，走 state/search.ts 的 API）；
 *  结果用 PosterCard（封面 / 更新标记 / 标题 / 作者或源名 / 播放数）；
 *  综合模式首栏「全部」把标题完全相等且 type 相同的条目合并成一张卡并标「N 个来源」，
 *  后续分栏为各源原始结果；
 *  各源独立请求、独立到达、独立失败（单源失败只影响自己分栏，可单独重试）；
 *  点合并卡 → 来源选择弹层 → 选定后进播放器（复用 <Player>，多一个返回按钮）。
 */

/**
 * 可搜集合的**同步兜底**（首帧、`listLivePeers()` 还没回来时用）：
 *  - fixture 档 = `BROWSE_PEERS`（与 逐字一致）；
 *  - runtime 档 = 注册表全集（旧行为），**仅作占位**。
 * 真正的范围由 `listLivePeers()` 异步取一次存 state（M2d）—— 否则注册表里
 * 没进 runtime 的源会被建成 0 卡的空分栏。
 */
function fallbackPeers(): string[] {
  return isRuntimeData()
    ? [...BROWSE_PEERS.map((p) => p.peerId), ...listedSources().map((s) => s.peerId)]
    : BROWSE_PEERS.map((p) => p.peerId);
}

function peerName(id: string): string {
  return (
    BROWSE_PEERS.find((p) => p.peerId === id)?.name ??
    listedSources().find((s) => s.peerId === id)?.name ??
    id
  );
}

const MODES: { key: ScopeMode; label: string; hint: string }[] = [
  { key: "single", label: "单源", hint: "只搜一个源" },
  { key: "multi", label: "多源", hint: "搜所选的若干个源" },
  { key: "all", label: "综合", hint: "全部已启用源" },
];

type SecStatus = "loading" | "ok" | "error";

type Section = {
  peerId: string;
  status: SecStatus;
  items: BrowseItem[];
  /** 第几次尝试（单源失败注入只作用于第 1 次，重试即成功） */
  attempt: number;
  /** 失败归因行：`CODE · 上游host · Nms · message`（成功时清空） */
  failure?: string;
  /** 这次失败是限流 / 熔断两类（`isRetryNow`）→ 普通「重试」旁多渲染 `ThrottleRetry` */
  retryNow?: boolean;
};

/** 综合模式合并卡：标题完全相等 + type 相同 → 一条记录、多个来源 */
type MergeRec = { item: BrowseItem; peers: string[] };

/** M1 本地代理信息（Tauri command：proxy_info），与首页同一来源 */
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
 * 拿它判必然全命中）。回环只在生产档判 —— 演示档的播放地址就是刻意的本地回环占位
 * （fixture `127.0.0.1:5297`、自造 L0 `127.0.0.1:5316`），判了会把演示链路堵死；
 * 私网 / 链路本地 / ULA 两档都判（演示数据里没有）。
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

export default function Search({ embedded = false }: { embedded?: boolean } = {}) {
  const { query, navigate } = useRouter();
  const routeQ = query.get("q") ?? "";
  /** 当前可用的可搜源：活源集合（`listLivePeers()`，M2d）到位后以它为准 */
  const [liveIds, setLiveIds] = useState<string[] | null>(null);
  /** 活源集合的重拉世代（模式 / 源注册表变化时自增） */
  const [peersEpoch, setPeersEpoch] = useState(0);
  const VALID_PEERS = Array.from(
    new Set((liveIds ?? fallbackPeers()).filter((id) => isSourceVisible(id))),
  );
  /** 活源集合已就绪：就绪前不发起搜索（避免按注册表全集建出空分栏） */
  const peersReady = liveIds !== null;
  const [text, setText] = useState(routeQ);
  const [scope, setScope] = useState<SearchScope>(() => loadScope(VALID_PEERS));
  const [scopeOpen, setScopeOpen] = useState(false);
  const [history, setHistory] = useState<string[]>(() => readHistory());
  const [sections, setSections] = useState<Section[]>([]);
  const [picker, setPicker] = useState<BrowseItem[] | null>(null);
  const [playing, setPlaying] = useState<BrowseItem | null>(null);
  /** runtime 档：进播放器时按真实 urn 解析播放地址（fixture 档沿用 streamUrl，行为不变） */
  const runtimeMode = isRuntimeData();
  const [pb, setPb] = useState<{
    urn: string;
    url: string;
    /** 插件声明的封装格式（streams[0].format）：mp4 必须走原生 <video> */
    format?: string;
    /** 插件声明的 Referer（streams[0].headers.Referer）→ 编进代理 `&r=` */
    referer?: string;
    loading: boolean;
    err: string | null;
    /** 解析失败是不是限流 / 熔断两类（`isRetryNow`）→ 失败面旁多给 `ThrottleRetry` */
    retryNow?: boolean;
  }>({ urn: "", url: "", loading: false, err: null });
  const [proxy, setProxy] = useState<ProxyInfo | null>(null);
  const [cols] = useState<GridCols>(() => loadGridCols());
  /** 同词重搜（历史点击 / 再次提交）时强制重跑一遍 */
  const [rerun, setRerun] = useState(0);
  /** 某个源的 `ThrottleRetry` 正在忙碌 → 该分栏的普通「重试」一起禁掉 */
  const [busyPeer, setBusyPeer] = useState<string | null>(null);
  /** P0-2 IPv6 直连关卡：本次地址是否已点过「仍然尝试」（换条目 → 重新关一次） */
  const [ipv6Acked, setIpv6Acked] = useState(false);
  /** P0-2 首次播放失败标记：IPv6 关卡据此把提示换成 `IPV6_DIRECT_FAIL_HINT` */
  const [playFail, setPlayFail] = useState(false);

  const term = routeQ.trim();

  // 嵌入式（home 页内搜索）：有检索词时给 <html> 打个标记，home 的内容块整体让位
  useEffect(() => {
    if (!embedded) return;
    document.documentElement.dataset.searching = term ? "1" : "0";
    return () => {
      delete document.documentElement.dataset.searching;
    };
  }, [embedded, term]);
  const scopeKey = `${scope.mode}:${[...scope.peerIds].sort().join(",")}`;
  /** 当前这轮搜索的标识：term / 范围档位 / 同词重搜，任一变化即换轮 */
  const runKey = `${term}|${scopeKey}|${rerun}`;
  /** 上一轮已建好 sections 的标识；不等 ⇒ 本轮还没起跑（首帧仍是上一轮或空） */
  const [sectionsKey, setSectionsKey] = useState<string>("");
  /** 本轮已发起但 sections 尚未建好（或活源集合还没到位）⇒ 整栏加载态，绝不先发空态文案 */
  const loading = term !== "" && (sectionsKey !== runKey || !peersReady);
  /** 当前档位的目标源（与 effect 内一致，纯推导）；只保留活源集合里的源 */
  const targets = (
    scope.mode === "all" ? VALID_PEERS : scope.peerIds
  ).filter((id) => VALID_PEERS.includes(id));
  /** 起跑前的陈旧 sections 一律按「加载中」渲染，不漏出上一轮的空态 */
  const shown: Section[] = loading
    ? targets.map((id) => ({
        peerId: id,
        status: "loading" as SecStatus,
        items: [],
        attempt: 1,
      }))
    : // M2d：0 卡且已加载完的分栏不渲染（加载中的骨架、失败的重试栏都保留）
      sections.filter((s) => s.status !== "ok" || s.items.length > 0);
  const pending = shown.some((s) => s.status === "loading");
  const total = shown.reduce((n, s) => n + s.items.length, 0);
  /**
   * 生产档（FIXTURES=false）一个可搜源都没有 ⇒ 整页空状态（标题 + 说明 + 去导入），
   * 历史与结果区一律不渲染（没有源时搜出来的必然是空的，不如直说）。
   * QA 档内置演示源恒在，此条件恒为 false，行为与开关引入前逐字一致。
   */
  const noSources = !FIXTURES && VALID_PEERS.length === 0;

  const seqRef = useRef<Record<string, number>>({});
  const acsRef = useRef<Record<string, AbortController>>({});
  const pushedRef = useRef("");

  const scopeLabel =
    scope.mode === "all"
      ? "综合"
      : scope.mode === "single"
        ? `单源 · ${peerName(scope.peerIds[0] ?? VALID_PEERS[0])}`
        : `多源 · ${scope.peerIds.length}`;

  // 宿主本地代理：浏览器预览不可用 → 演示占位（与首页一致，不伪造播放成功）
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

  // 路由 q → 输入框回填（⌘K / 菜单跳转同样走 /search?q=…）
  useEffect(() => {
    setText(routeQ);
  }, [routeQ]);

  // ⌘K（Shell 派发 flow:focus-search）→ 聚焦搜索框。
  // 从别的页跳过来时本页才刚挂载，输入框可能还没进 DOM / 还不可见：
  // 先试一次，没成就以 25ms 轮询等它出现（上限 2s），拿到焦点即停。
  useEffect(() => {
    const SEL = "[data-testid=search-input]";
    let timer: number | null = null;
    const focusOnce = (): boolean => {
      const el = document.querySelector<HTMLInputElement>(SEL);
      if (!el || el.offsetParent === null) return false;
      el.focus();
      return document.activeElement === el;
    };
    const onFocusSearch = () => {
      if (focusOnce()) return;
      if (timer !== null) window.clearInterval(timer);
      let tries = 0;
      timer = window.setInterval(() => {
        tries += 1;
        if (focusOnce() || tries >= 80) {
          if (timer !== null) window.clearInterval(timer);
          timer = null;
        }
      }, 25);
    };
    window.addEventListener("flow:focus-search", onFocusSearch);
    return () => {
      window.removeEventListener("flow:focus-search", onFocusSearch);
      if (timer !== null) window.clearInterval(timer);
    };
  }, []);

  // 模式即时生效：切到隐藏态 → gray 源进可搜集合；退出隐藏 → 立即重拉（直连 subscribeMode）
  useEffect(() => subscribeMode(() => setPeersEpoch((n) => n + 1)), []);

  // M2d：可搜源集合取一次存 state（fixture 档 = 内置源，同步兑现）
  useEffect(() => {
    let alive = true;
    listLivePeers()
      .then((ids) => {
        if (alive) setLiveIds(ids);
      })
      .catch(() => {
        // 活源集合取不到（runtime 起不来）→ 回落同步兜底，绝不把搜索卡死
        if (alive) setLiveIds(fallbackPeers());
      });
    return () => {
      alive = false;
    };
  }, [peersEpoch]);

  // M2d：活源集合到位后，把范围里已失效的源剔掉（陈旧 scope 不留下空分栏）
  useEffect(() => {
    if (!peersReady || scope.mode === "all") return;
    const kept = scope.peerIds.filter((id) => VALID_PEERS.includes(id));
    if (kept.length === scope.peerIds.length) return;
    const next: SearchScope =
      kept.length > 0 ? { mode: scope.mode, peerIds: kept } : { mode: "all", peerIds: [] };
    setScope(next);
    saveScope(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peersReady, VALID_PEERS.join(",")]);

  /** 单源请求：只动自己那一栏（独立到达 / 独立失败 / 独立取消） */
  const runPeer = (peerId: string, q: string, attempt: number) => {
    const seq = (seqRef.current[peerId] ?? 0) + 1;
    seqRef.current[peerId] = seq;
    acsRef.current[peerId]?.abort();
    const ac = new AbortController();
    acsRef.current[peerId] = ac;
    setSections((prev) =>
      prev.map((s) =>
        s.peerId === peerId
          ? {
              ...s,
              status: "loading",
              items: [],
              attempt,
              failure: undefined,
              retryNow: undefined,
            }
          : s,
      ),
    );
    // 起点在发请求前：失败时算差值 → failureText（与 Category/Home 同口径）
    const startedAt = performance.now();
    fetchSearch(peerId, q, { signal: ac.signal, attempt })
      .then((items) => {
        if (ac.signal.aborted || seqRef.current[peerId] !== seq) return;
        setSections((prev) =>
          prev.map((s) =>
            s.peerId === peerId
              ? { ...s, status: "ok", items, failure: undefined, retryNow: undefined }
              : s,
          ),
        );
      })
      .catch((err: unknown) => {
        if (
          ac.signal.aborted ||
          isAbortError(err) ||
          seqRef.current[peerId] !== seq
        )
          return;
        const failure = failureText(err, performance.now() - startedAt, {
          retryAt: breakerRetryAt(peerId),
        });
        const retryNow = isRetryNow(err);
        setSections((prev) =>
          prev.map((s) =>
            s.peerId === peerId
              ? { ...s, status: "error", failure, retryNow }
              : s,
          ),
        );
      });
  };

  // 换词 / 换范围档位 → 按当前档位的目标源重新搜索；旧请求一律 abort，过期响应丢弃
  useEffect(() => {
    if (!term) {
      setSections([]);
      return;
    }
    if (pushedRef.current !== term) {
      pushedRef.current = term;
      setHistory(pushHistory(term));
    }
    // M2d：活源集合没到位就不起跑（否则会按同步兜底的注册表全集建出空分栏）
    if (!peersReady) return;
    const targets = (scope.mode === "all" ? VALID_PEERS : scope.peerIds).filter((id) =>
      VALID_PEERS.includes(id),
    );
    setSections(
      targets.map((id) => ({
        peerId: id,
        status: "loading" as SecStatus,
        items: [],
        attempt: 1,
      })),
    );
    // 与 setSections 同一 effect 内同步标记「本轮已起跑」（React 18 两个 setState 同帧批处理）：
    // 起跑前 loading=true 整栏加载态、起跑后 sections 全是 loading —— 空态文案绝不提前漏出
    setSectionsKey(runKey);
    targets.forEach((id) => runPeer(id, term, 1));
    return () => {
      for (const ac of Object.values(acsRef.current)) ac.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeQ, scopeKey, rerun, peersReady, VALID_PEERS.join(",")]);

  /** 单源重试：只重跑该源，不影响其它分栏 */
  const retry = (peerId: string) => {
    if (!term) return;
    const attempt =
      (sections.find((s) => s.peerId === peerId)?.attempt ?? 1) + 1;
    runPeer(peerId, term, attempt);
  };

  /** 提交搜索：改路由 q（触发上面的 effect）；同词则就地重跑 + 置顶历史 */
  const submit = (raw: string) => {
    const next = raw.trim();
    if (!next) return;
    if (next === routeQ) {
      setHistory(pushHistory(next));
      setRerun((n) => n + 1);
      return;
    }
    // 搜索已并入 home：检索词写在 `/` 的 query 上（路径仍是 home，不跳页）
    navigate(`/?q=${encodeURIComponent(next)}`, { replace: true });
  };

  const applyMode = (mode: ScopeMode) => {
    const next: SearchScope =
      mode === "all"
        ? { mode: "all", peerIds: [] }
        : mode === "single"
          ? { mode: "single", peerIds: [scope.peerIds[0] ?? VALID_PEERS[0]] }
          : {
              mode: "multi",
              peerIds:
                scope.peerIds.length > 0 ? scope.peerIds : [...VALID_PEERS],
            };
    setScope(next);
    saveScope(next);
  };

  const togglePeer = (id: string) => {
    if (scope.mode === "all") return;
    let ids: string[];
    if (scope.mode === "single") {
      ids = [id];
    } else {
      ids = scope.peerIds.includes(id)
        ? scope.peerIds.filter((p) => p !== id)
        : [...scope.peerIds, id];
      if (ids.length === 0) return; // 多源至少留一个源
    }
    const next: SearchScope = { mode: scope.mode, peerIds: ids };
    setScope(next);
    saveScope(next);
  };

  /** 综合模式首栏：跨源合并（标题完全相等且 type 相同 → 一条）；数据一律取派生值 shown */
  const merged = useMemo<MergeRec[]>(() => {
    if (scope.mode !== "all") return [];
    const map = new Map<string, MergeRec>();
    for (const s of shown) {
      for (const it of s.items) {
        const key = `${it.title} ${it.type}`;
        const rec = map.get(key);
        if (rec) {
          if (!rec.peers.includes(it.peerId)) rec.peers.push(it.peerId);
        } else {
          map.set(key, { item: it, peers: [it.peerId] });
        }
      }
    }
    return [...map.values()];
  }, [shown, scope.mode]);

  /** 点卡：多来源 → 来源选择弹层；单来源 → 直接进播放器 */
  const openCard = (rec: MergeRec) => {
    if (rec.peers.length <= 1) {
      startPlay(rec.item);
      return;
    }
    setPicker(
      sections
        .flatMap((s) => s.items)
        .filter((i) => i.title === rec.item.title && i.type === rec.item.type),
    );
  };

  /** 进播放器前记一条历史（同 urn 置顶去重；位置与进度键 flow.progress:<urn> 取齐） */
  const startPlay = (item: BrowseItem) => {
    const urn = runtimeMode
      ? entryUri(item.peerId, item.id)
      : `search:${item.peerId}/${item.id}#1-1`;
    recordHistory({
      urn,
      peerId: item.peerId,
      title: item.title,
      cover: item.cover,
      type: item.type,
    });
    setPlaying(item);
    // 换条目 → P0-2 的两道状态重新来过：IPv6 关卡重关、首播失败标记清掉
    setIpv6Acked(false);
    setPlayFail(false);
    if (runtimeMode) setPb({ urn, url: "", loading: true, err: null });
  };

  /** runtime 档：真 urn → runtime.playback（换集/换线路时 urn 变即重取） */
  useEffect(() => {
    if (!runtimeMode || !pb.urn || !pb.loading) return;
    let alive = true;
    const target = pb.urn;
    const startedAt = performance.now();
    getPlayback(target)
      .then((res) => {
        if (!alive) return;
        const url = res.streams[0]?.url ?? "";
        setPb({
          urn: target,
          url,
          referer: refererOf(res.streams[0]?.headers),
          format: res.streams[0]?.format,
          loading: false,
          err: url ? null : "该条目没有可用播放地址",
          retryNow: false,
        });
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setPb({
          urn: target,
          url: "",
          loading: false,
          // 取数失败与三个页面同一口径：命中 FAILURE_ADVICE 时人话主文案在前，
          // 冷却秒从 breakerRetryAt 同步读（拿不到就不写秒数）
          err: failureText(e, performance.now() - startedAt, {
            retryAt: breakerRetryAt(playing?.peerId),
          }),
          retryNow: isRetryNow(e),
        });
      });
    return () => {
      alive = false;
    };
  }, [runtimeMode, pb.urn, pb.loading]);

  /** 播放地址解析失败的重跑（`ThrottleRetry` 先清熔断再回来这里） */
  const retryPlayback = () => {
    if (!pb.urn) return;
    setPb({ urn: pb.urn, url: "", loading: true, err: null, retryNow: false });
  };

  /** 普通结果卡（各源分栏）：单条单源，直接进播放器 */
  const playItem = (item: BrowseItem) => startPlay(item);

  // ---- 进播放器（复用 <Player>，多一个返回按钮） ----
  if (playing !== null) {
    const rawUrl = runtimeMode ? pb.url : playing.streamUrl;
    // 空地址一律不发代理（否则 `?u=` 会得到 403，看起来像网络问题）
    const noUrl = !rawUrl;
    /* ---- P0-2：起播前的地址可达性（判上游原始地址，见 unreachableUpstream 注释） ---- */
    /** 真·不可达：地址不交给播放器，也就没有自动重试可言 */
    const unreachableHost = unreachableUpstream(rawUrl);
    /** IPv6 直连（全局单播）：只给「可能」级提示 + 「仍然尝试」，不替用户下结论 */
    const ipv6Direct = unreachableHost === undefined && isIpv6DirectStream(rawUrl);
    /** 关卡未过（没点「仍然尝试」）或首次播放失败 → 地址先扣着 */
    const ipv6Gate = ipv6Direct && (!ipv6Acked || playFail);
    const heldBack = unreachableHost !== undefined || ipv6Gate;
    const stream = runtimeMode
      ? pb.err || noUrl || heldBack
        ? ""
        : proxy
          ? proxiedUrl(rawUrl, proxy, pb.referer)
          : rawUrl
      : proxy && !noUrl && !heldBack
        ? proxiedUrl(playing.streamUrl, proxy)
        : "";
    /** 占位文案：真不可达直接给结论；IPv6 给「可能」级提示（首播失败换成 FAIL_HINT） */
    const reachHint = unreachableHost
      ? unreachableStreamText(unreachableHost)
      : ipv6Direct
        ? ipv6DirectHint(playing.streamUrl)
        : undefined;
    const playUrn = runtimeMode
      ? pb.urn || entryUri(playing.peerId, playing.id)
      : `search:${playing.peerId}/${playing.id}#1-1`;
    return (
      <div className="page page-search" data-testid="search-player">
        <div className="player-top">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="player-back"
            onClick={() => setPlaying(null)}
          >
            <IconChevronLeft className="btn-icon" />
            返回搜索
          </button>
          <span className="player-title" data-testid="player-title">
            {playing.title}
          </span>
        </div>
        <div className="player-box">
          {runtimeMode && pb.loading ? (
            <p className="page-note" data-testid="player-loading">
              正在解析播放地址…
            </p>
          ) : null}
          {runtimeMode && pb.err ? (
            <p
              className="page-note"
              data-testid="player-error"
              data-failure={pb.err}
            >
              播放地址解析失败：{pb.err}
            </p>
          ) : null}
          {runtimeMode && pb.err && pb.retryNow ? (
            <ThrottleRetry
              testId="player-retry-now"
              onRetry={retryPlayback}
            />
          ) : null}
          <Player
            stream={stream}
            streamFormat={pb.format}
            urn={playUrn}
            title={playing.title}
            demo={!stream}
            demoHint={
              reachHint ??
              "未连接宿主本地代理（浏览器预览），此处为占位画面；桌面壳内将经 127.0.0.1 本地代理播放。"
            }
            demoAction={
              // 真·不可达不给动作（地址压根不交出去）；IPv6 给「仍然尝试」
              ipv6Gate
                ? {
                    label: "仍然尝试",
                    onClick: () => {
                      setPlayFail(false);
                      setIpv6Acked(true);
                    },
                  }
                : undefined
            }
            onMediaError={() => setPlayFail(true)}
          />
        </div>
        <p className="page-note" data-testid="player-source">
          来源：{peerName(playing.peerId)}
        </p>
      </div>
    );
  }

  // 嵌在 home 里且一个可搜源都没有：home 自己会说明（空态文案不同），这里不出整页空态
  if (embedded && noSources) return null;

  return (
    <div
      className={`page page-search${embedded ? " search-embedded" : ""}`}
      data-testid="page-search"
      data-embedded={embedded ? "1" : "0"}
      data-cols={cols}
    >
      {embedded ? null : <PageClose label="关闭搜索" testId="search-close" />}
      {embedded ? null : <h1 className="page-title">搜索</h1>}

      <div className="search-bar">
        <form
          className="search-field"
          onSubmit={(e) => {
            e.preventDefault();
            submit(text);
          }}
        >
          <IconSearch className="search-field-icon" />
          <input
            className="search-field-input"
            data-testid="search-input"
            value={text}
            placeholder="搜索标题 / 作者"
            aria-label="搜索"
            onChange={(e) => setText(e.target.value)}
          />
          {text ? (
            <button
              type="button"
              className="search-clear"
              data-testid="search-clear"
              aria-label="清空输入"
              onClick={() => setText("")}
            >
              <IconClose />
            </button>
          ) : null}
        </form>

        <div className="scope-wrap">
          <button
            type="button"
            className="btn btn-ghost scope-btn"
            data-testid="scope-toggle"
            aria-expanded={scopeOpen}
            onClick={() => setScopeOpen((o) => !o)}
          >
            <IconFilter className="btn-icon" />
            <span data-testid="scope-label">范围 · {scopeLabel}</span>
          </button>
          {/* TODO-1: 范围弹层（三档 + 源勾选） */}
          {scopeOpen ? (
            <div
              className="scope-pop"
              role="dialog"
              aria-label="搜索范围"
              data-testid="scope-pop"
            >
              <p className="scope-hint" data-testid="scope-mode-hint">
                {MODES.find((m) => m.key === scope.mode)?.hint} · 存
                flow.searchScope，与首页源选择互不影响
              </p>
              <div className="scope-modes" role="group" aria-label="范围档位">
                {MODES.map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    className="chip"
                    data-testid={`scope-${m.key}`}
                    aria-pressed={scope.mode === m.key}
                    onClick={() => applyMode(m.key)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <ul className="scope-peers">
                {VALID_PEERS.map((id) => {
                  const on =
                    scope.mode === "all" || scope.peerIds.includes(id);
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        className="scope-peer"
                        data-testid={`scope-peer-${id}`}
                        aria-pressed={on}
                        disabled={scope.mode === "all"}
                        onClick={() => togglePeer(id)}
                      >
                        <span
                          className={`scope-dot${on ? " is-on" : ""}`}
                          aria-hidden="true"
                        />
                        <span>{peerName(id)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="scope-foot">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid="scope-close"
                  onClick={() => setScopeOpen(false)}
                >
                  完成
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className="btn btn-primary"
          data-testid="search-submit"
          onClick={() => submit(text)}
        >
          搜索
        </button>
      </div>

      {noSources ? (
        <EmptySources
          testId="search-empty"
          title="还没有导入任何源"
          sub="搜索结果全部来自你导入的源。导入源清单后即可在这里搜到条目。"
        />
      ) : term === "" ? (
        <section className="hist" data-testid="search-history">
          <header className="hist-head">
            <h2 className="res-title">搜索历史</h2>
            <span className="hist-meta" data-testid="hist-count">
              {history.length}/{HISTORY_LIMIT}
            </span>
            {history.length > 0 ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="history-clear"
                onClick={() => setHistory(clearHistory())}
              >
                清空
              </button>
            ) : null}
          </header>
          {history.length === 0 ? (
            <p className="res-state" data-testid="history-empty">
              暂无搜索历史
            </p>
          ) : (
            <div className="hist-list" data-testid="hist-list">
              {history.map((h) => (
                <button
                  key={h}
                  type="button"
                  className="chip hist-chip"
                  data-testid={`hist-${h}`}
                  onClick={() => submit(h)}
                >
                  {h}
                </button>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          <p className="res-summary" data-testid="res-summary">
            「{term}」· 共 {total} 条结果
          </p>
          {/* TODO-2: 综合模式「全部」合并栏 + 各源分栏 */}
          {scope.mode === "all" ? (
            <section
              className="res-sec"
              data-testid="sec-all"
              data-status={pending ? "loading" : merged.length ? "ok" : "empty"}
            >
              <header className="res-head">
                <h2 className="res-title">全部</h2>
                <span className="res-count" data-testid="count-all">
                  {merged.length} 条 · 按标题合并
                </span>
              </header>
              {merged.length === 0 ? (
                <p className="res-state" data-testid="all-empty">
                  {pending ? "加载中…" : "没有匹配结果"}
                </p>
              ) : (
                <div className="card-grid" data-cols={cols} data-testid="grid-all">
                  {merged.map((rec) => {
                    const multi = rec.peers.length > 1;
                    return (
                      <PosterCard
                        key={`${rec.item.title} ${rec.item.type}`}
                        data={posterData(rec.item, {
                          sub: multi
                            ? rec.peers.map(peerName).join(" / ")
                            : (rec.item.author ?? peerName(rec.item.peerId)),
                          badge: multi
                            ? `${rec.peers.length} 个来源`
                            : undefined,
                        })}
                        peerId={rec.item.peerId}
                        testId={`merged-${rec.item.id}`}
                        onClick={() => openCard(rec)}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}

          {shown.map((s) => {
            const name = peerName(s.peerId);
            return (
              <section
                key={s.peerId}
                className="res-sec"
                data-testid={`sec-${s.peerId}`}
                data-status={s.status}
              >
                <header className="res-head">
                  <h2 className="res-title">{name}</h2>
                  <span className="res-count" data-testid={`count-${s.peerId}`}>
                    {s.status === "ok" ? `${s.items.length} 条` : ""}
                  </span>
                </header>

                {s.status === "loading" ? (
                  <p className="res-state" data-testid={`loading-${s.peerId}`}>
                    {name} 加载中…
                  </p>
                ) : null}

                {s.status === "error" ? (
                  <div
                    className="res-state"
                    data-testid={`error-${s.peerId}`}
                    data-failure={s.failure ?? ""}
                  >
                    <span>
                      {name} 搜索失败{s.failure ? ` · ${s.failure}` : ""}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid={`retry-${s.peerId}`}
                      disabled={busyPeer === s.peerId}
                      onClick={() => retry(s.peerId)}
                    >
                      <IconRefresh className="btn-icon" />
                      重试
                    </button>
                    {s.retryNow ? (
                      <ThrottleRetry
                        testId={`retry-now-${s.peerId}`}
                        onRetry={() => retry(s.peerId)}
                        onBusyChange={(busy) =>
                          setBusyPeer(busy ? s.peerId : null)
                        }
                      />
                    ) : null}
                  </div>
                ) : null}

                {s.status === "ok" && s.items.length === 0 ? (
                  <p className="res-state" data-testid={`empty-${s.peerId}`}>
                    没有匹配结果
                  </p>
                ) : null}

                {s.status === "ok" && s.items.length > 0 ? (
                  <div
                    className="card-grid"
                    data-cols={cols}
                    data-testid={`grid-${s.peerId}`}
                  >
                    {s.items.map((item) => (
                      <PosterCard
                        key={item.id}
                        data={posterData(item, {
                          sub: item.author ?? name,
                        })}
                        peerId={item.peerId}
                        testId={`res-${item.id}`}
                        onClick={() => playItem(item)}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })}
          {/* TODO-3: 来源选择弹层 */}
          {picker !== null ? (
            <div
              className="pick-mask"
              role="dialog"
              aria-modal="true"
              aria-label="选择来源"
              data-testid="source-pick"
            >
              <div className="pick-panel">
                <header className="pick-head">
                  <div>
                    <h2 className="pick-title">选择来源</h2>
                    <p className="pick-sub">{picker[0]?.title}</p>
                  </div>
                  <button
                    type="button"
                    className="pick-close"
                    data-testid="pick-close"
                    aria-label="关闭"
                    onClick={() => setPicker(null)}
                  >
                    <IconClose />
                  </button>
                </header>
                <ul className="pick-list">
                  {picker.map((it) => (
                    <li key={it.id}>
                      <button
                        type="button"
                        className="pick-item"
                        data-testid={`pick-${it.peerId}`}
                        onClick={() => {
                          setPicker(null);
                          startPlay(it);
                        }}
                      >
                        <span className="pick-src">{peerName(it.peerId)}</span>
                        <span className="pick-meta">
                          {it.playCount !== undefined
                            ? `播放 ${it.playCount}`
                            : "播放 —"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
