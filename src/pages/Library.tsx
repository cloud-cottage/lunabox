// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useSyncExternalStore, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useRouter } from "../router";
import PageClose from "../components/PageClose";
import {
  findBrowseItem,
  fixtureSections,
  fixtureStageItems,
  fixtureStreams,
  getPlayback,
  isIpv6DirectStream,
  isRuntimeData,
  ipv6DirectHint,
  unreachableStreamHost,
  unreachableStreamText,
} from "../data";
import {
  isMatureLockedPeer,
  isSourceAvailable,
  listedSources,
  sourceName,
  type SourceEntry,
} from "../state/sources";
import {
  isAdultEnabled,
  requestAdultConsent,
  setAdultEnabled,
  subscribeAdult,
} from "../state/adult";
import { FIXTURES } from "../flags";
import EmptySources from "../components/EmptySources";
import {
  clearLibHistory,
  readFavorites,
  readLibHistory,
  recordHistory,
  removeHistory,
  syncHistoryPositions,
  toggleFavorite,
  type HistoryRecord,
} from "../state/library";
import { fmtTime } from "../components/Player/useProgress";
import PosterCard, { type PosterData } from "../components/PosterCard";
import Player from "../components/Player/Player";
import { useToast } from "../components/Toast";
import { IconChevronLeft, IconTrash } from "../icons";

/**
 * 我的片库（docs §2.2「我的片库」一行）：三栏互斥 —— 收藏 / 历史 / 本机源。
 *  - 收藏 `flow.favorites`：网格卡片（PosterCard），点卡进播放器，卡片内可取消收藏（即时消失 + 反馈）；
 *  - 历史 `flow.history`：按 urn 一行（标题 + 来源 + 上次位置 mm:ss），点击续播、单条删除、全部清空（二次确认）；
 *  - 本机源：没有账号体系，此栏列已导入源（名称 / 档次 / 启用状态）并给跳转源管理的入口；
 *  - 条目所属源被删除或停用 ⇒ 标「来源不可用」且不可点播放（收藏/历史都保留，不清）。
 *  - 三栏各自有空态与可执行入口；所有写操作走 useToast 给可见反馈。
 */
type TabKey = "fav" | "hist" | "src";

type Playing = { urn: string; peerId: string; title: string; streamUrl: string };

/** M1 本地代理信息（Tauri command：proxy_info），与首页 / 搜索页同一来源 */
type ProxyInfo = { port: number; token: string };

/**
 * 插件声明的 Referer（`getPlayback().streams[0].headers`，大小写不敏感）：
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

/**
 * urn → 可展示 / 可播放的信息：
 *  - `ppp://<peer>/<id>[#line-ep]`（首页舞台与详情 fixture）
 *  - `search:<peer>/<id>#…`（搜索页播放时记录的形态）
 * 找不到就返回 null（调用方按「来源不可用」降级，不伪造条目）。
 */
function resolveUrn(
  urn: string,
): { peerId: string; title: string; cover?: string; type?: string; streamUrl: string } | null {
  if (urn.startsWith("ppp://")) {
    const all = [
      ...fixtureStageItems,
      ...fixtureSections.flatMap((s) => s.items),
    ];
    const item = all.find((i) => urn === i.urn || urn.startsWith(`${i.urn}#`));
    if (!item) return null;
    const stage = fixtureStageItems.find((i) => i.urn === item.urn);
    return {
      peerId: item.peerId,
      title: item.title,
      cover: typeof item.cover === "string" ? item.cover : undefined,
      type: item.type,
      streamUrl: stage?.streamUrl ?? fixtureStreams[0].url,
    };
  }
  const m = /^search:([^/]+)\/([^#]+)(?:#.*)?$/.exec(urn);
  if (m) {
    const item = findBrowseItem(m[1], m[2]);
    if (!item) return null;
    return {
      peerId: item.peerId,
      title: item.title,
      cover: item.cover,
      type: item.type,
      streamUrl: item.streamUrl,
    };
  }
  return null;
}

function Empty({
  testId,
  text,
  actionLabel,
  onAction,
}: {
  testId: string;
  text: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="lib-empty" data-testid={testId}>
      <p className="lib-empty-text">{text}</p>
      <button type="button" className="btn btn-primary btn-sm" onClick={onAction}>
        {actionLabel}
      </button>
    </div>
  );
}

/* ---------------- 收藏栏 ---------------- */

function FavTab({
  urns,
  onPlay,
  onRemove,
}: {
  urns: string[];
  onPlay: (p: Playing) => void;
  onRemove: (urn: string) => void;
}) {
  const { navigate } = useRouter();
  if (urns.length === 0) {
    return (
      <Empty
        testId="fav-empty"
        text="还没有收藏任何条目"
        actionLabel="去首页找点什么"
        onAction={() => navigate("/")}
      />
    );
  }
  return (
    <div className="card-grid" data-testid="fav-grid">
      {urns.map((urn, i) => {
        const info = resolveUrn(urn);
        const peerId = info?.peerId ?? "";
        const available = info !== null && isSourceAvailable(peerId);
        // 触发点 ②：唯一卡点是「成人源未确认同意」⇒ 卡片仍可点（点了先弹同意框，不静默播放）
        const askConsent = info !== null && isMatureLockedPeer(peerId);
        const data: PosterData = {
          id: urn,
          title: info?.title ?? urn,
          cover: info?.cover,
          sub: sourceName(peerId) ?? info?.peerId ?? "",
          badge: available ? undefined : "来源不可用",
        };
        return (
          <div className="lib-cell" key={urn} data-testid={`fav-cell-${i}`}>
            <PosterCard
              data={data}
              peerId={peerId}
              testId={`fav-card-${i}`}
              onClick={
                (available || askConsent) && info
                  ? () =>
                      onPlay({
                        urn,
                        peerId,
                        title: info.title,
                        streamUrl: info.streamUrl,
                      })
                  : undefined
              }
            />
            <button
              type="button"
              className="lib-fav-del"
              data-testid={`fav-remove-${i}`}
              aria-label={`取消收藏：${data.title}`}
              onClick={() => onRemove(urn)}
            >
              <IconTrash />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- 历史栏 ---------------- */

function HistTab({
  records,
  onPlay,
  onRemove,
  onClearAll,
}: {
  records: HistoryRecord[];
  onPlay: (p: Playing) => void;
  onRemove: (urn: string) => void;
  onClearAll: () => void;
}) {
  const { navigate } = useRouter();
  const [confirming, setConfirming] = useState(false);

  if (records.length === 0) {
    return (
      <Empty
        testId="hist-empty"
        text="还没有观看记录"
        actionLabel="去分类逛逛"
        onAction={() => navigate("/category")}
      />
    );
  }
  return (
    <>
      <div className="lib-bar">
        <span className="lib-count" data-testid="hist-count">
          {records.length} 条记录
        </span>
        {confirming ? (
          <span className="lib-confirm">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="hist-clear-confirm"
              onClick={() => {
                setConfirming(false);
                onClearAll();
              }}
            >
              确认清空全部？
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="hist-clear-cancel"
              onClick={() => setConfirming(false)}
            >
              取消
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="hist-clear"
            onClick={() => setConfirming(true)}
          >
            <IconTrash className="btn-icon" />
            全部清空
          </button>
        )}
      </div>
      <ul className="lib-hist" data-testid="hist-list">
        {records.map((r, i) => {
          const info = resolveUrn(r.urn);
          const available = isSourceAvailable(r.peerId);
          // 触发点 ②：成人源未同意 ⇒ 行仍可点（点了先弹同意框），其余不可用照旧禁用
          const askConsent = isMatureLockedPeer(r.peerId);
          const src = sourceName(r.peerId) ?? r.peerId;
          return (
            <li
              className="lib-hist-row"
              key={r.urn}
              data-testid={`hist-row-${i}`}
              data-urn={r.urn}
            >
              <button
                type="button"
                className="lib-hist-main"
                disabled={!available && !askConsent}
                data-testid={`hist-play-${i}`}
                onClick={() =>
                  onPlay({
                    urn: r.urn,
                    peerId: r.peerId,
                    title: r.title || info?.title || r.urn,
                    streamUrl: info?.streamUrl ?? "",
                  })
                }
              >
                <span className="lib-hist-title">
                  {r.title || info?.title || r.urn}
                </span>
                <span className="lib-hist-sub">
                  <span className="lib-hist-src">{src}</span>
                  <span className="lib-hist-pos" data-testid={`hist-pos-${i}`}>
                    上次看到 {fmtTime(r.positionSec)}
                  </span>
                  <span className="lib-hist-at">
                    {r.at > 0
                      ? new Date(r.at).toLocaleString("zh-CN", {
                          hour12: false,
                        })
                      : ""}
                  </span>
                  {!available ? (
                    <span className="lib-na" data-testid={`hist-na-${i}`}>
                      来源不可用
                    </span>
                  ) : null}
                </span>
              </button>
              <button
                type="button"
                className="lib-hist-del"
                data-testid={`hist-del-${i}`}
                aria-label={`删除记录：${r.title || r.urn}`}
                onClick={() => onRemove(r.urn)}
              >
                <IconTrash />
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/* ---------------- 本机源栏（无账号体系：列已导入源，不列云端） ---------------- */

function SrcTab() {
  const { navigate } = useRouter();
  const [list] = useState<SourceEntry[]>(() => listedSources());
  if (list.length === 0) {
    return (
      <Empty
        testId="libsrc-empty"
        text="还没有导入任何源"
        actionLabel="去源管理导入"
        onAction={() => navigate("/sources")}
      />
    );
  }
  return (
    <>
      <div className="lib-bar">
        <span className="lib-count" data-testid="libsrc-count">
          {list.length} 个本机源
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="go-sources"
          onClick={() => navigate("/sources")}
        >
          源管理
        </button>
      </div>
      <ul className="lib-src" data-testid="libsrc-list">
        {list.map((s, i) => (
          <li
            className="lib-src-row"
            key={s.peerId}
            data-testid={`libsrc-${i}`}
            data-peer={s.peerId}
          >
            <span className="lib-src-name">{s.name}</span>
            <span className="src-tag src-tier">
              {s.tier === "L1" ? "L1 脚本" : "L0 静态"}
            </span>
            <span
              className={`lib-src-state${s.enabled ? " is-on" : ""}`}
              data-testid={`libsrc-state-${i}`}
            >
              {s.enabled ? "已启用" : "已停用"}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/* ---------------- 页面 ---------------- */

const TABS: { key: TabKey; label: string }[] = [
  { key: "fav", label: "收藏" },
  { key: "hist", label: "历史" },
  { key: "src", label: "本机源" },
];

export default function Library() {
  const { notify, node } = useToast();
  const [tab, setTab] = useState<TabKey>("fav");
  const [favs, setFavs] = useState<string[]>(() => readFavorites());
  const [hist, setHist] = useState<HistoryRecord[]>(() => readLibHistory());
  const [playing, setPlaying] = useState<Playing | null>(null);
  /** 同意标记订阅：导入时确认后整页重算「来源不可用」与可点性 */
  const adultOn = useSyncExternalStore(
    subscribeAdult,
    isAdultEnabled,
    () => false,
  );
  const [proxy, setProxy] = useState<ProxyInfo | null>(null);
  /** P0-2 IPv6 直连关卡：本次地址是否已点过「仍然尝试」（换条目 → 重新关一次） */
  const [ipv6Acked, setIpv6Acked] = useState(false);
  /** P0-2 首次播放失败标记：关卡据此把提示换成 `IPV6_DIRECT_FAIL_HINT` */
  const [playFail, setPlayFail] = useState(false);
  // 进 / 出播放器（换条目）→ 两道状态都重新来过，新地址要重新点一次「仍然尝试」
  useEffect(() => {
    setIpv6Acked(false);
    setPlayFail(false);
  }, [playing]);

  // 进片库：把播放器后写的进度键（flow.progress:<urn>）同步回历史 positionSec
  useEffect(() => {
    setHist(syncHistoryPositions());
  }, []);

  // 宿主本地代理：浏览器预览不可用 → 演示占位（与首页 / 搜索页一致）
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

  /**
   * runtime 档：进播放器时补一次 playback 解析，**只取插件声明的 Referer**
   * （播放地址本身仍走 resolveUrn，URL 拼接口径一字不动）。
   * `<video src>` 与 HLS 分片都设不了自定义头，Referer 只能编进代理 `&r=`；
   * 解析失败 / 插件没声明 ⇒ 不带（不报错、不打断播放）。
   */
  const [playReferer, setPlayReferer] = useState<string | undefined>(undefined);
  /** 同一次解析里把 `format` 也留下：mp4 必须走原生 <video>（喂 hls.js 只会 manifestLoadTimeOut） */
  const [playFormat, setPlayFormat] = useState<string | undefined>(undefined);
  const runtimeMode = isRuntimeData();
  useEffect(() => {
    if (!runtimeMode || !playing) {
      setPlayReferer(undefined);
      setPlayFormat(undefined);
      return;
    }
    let alive = true;
    const urn = playing.urn;
    getPlayback(urn)
      .then((res) => {
        if (!alive) return;
        setPlayReferer(refererOf(res.streams[0]?.headers));
        setPlayFormat(res.streams[0]?.format);
      })
      .catch(() => {
        if (!alive) return;
        setPlayReferer(undefined);
        setPlayFormat(undefined);
      });
    return () => {
      alive = false;
    };
  }, [runtimeMode, playing]);

  const removeFav = (urn: string) => {
    const res = toggleFavorite(urn);
    setFavs(res.list);
    notify(res.added ? "已加入收藏" : "已取消收藏");
  };

  const removeHist = (urn: string) => {
    setHist(removeHistory(urn));
    notify("已删除该条记录");
  };

  const clearHist = () => {
    setHist(clearLibHistory());
    notify("已清空全部观看历史");
  };

  /**
   * 点卡 / 点历史行 → 进播放器（历史同时置顶刷新，位置取进度键较大者）。
   * 触发点 ②：已装成人源在未确认时点击播放 ⇒ **先弹用时同意框**：
   * 确认（写 `flow.settings.adultEnabled="1"`）才继续，取消则一行状态都不改、零请求。
   */
  const play = async (p: Playing) => {
    if (isMatureLockedPeer(p.peerId)) {
      const ok = await requestAdultConsent({
        title: "该链接标记为成人内容",
        source: sourceName(p.peerId) ?? p.peerId,
        confirmLabel: "我已知晓，继续播放",
      });
      if (!ok) {
        notify("已取消：成人内容未经确认，未播放");
        return;
      }
      setAdultEnabled(true);
    }
    const info = resolveUrn(p.urn);
    setHist(
      recordHistory({
        urn: p.urn,
        peerId: p.peerId,
        title: p.title,
        cover: info?.cover,
        type: info?.type,
      }),
    );
    setPlaying(p);
  };

  const srcCount = listedSources().length;
  /**
   * 生产档（FIXTURES=false）一个源都没有：三栏一律换成整页空状态
   * （标题 + 说明 + 「去源管理导入」）。QA 档内置演示源恒在，此条件恒为 false。
   */
  const noSources = !FIXTURES && srcCount === 0;

  // ---- 进播放器（复用 <Player>，多一个返回按钮） ----
  if (playing !== null) {
    const rawUrl = playing.streamUrl;
    /* ---- P0-2：起播前的地址可达性（判上游原始地址，见 unreachableUpstream 注释） ---- */
    /** 真·不可达：地址不交给播放器，也就没有自动重试可言 */
    const unreachableHost = unreachableUpstream(rawUrl);
    /** IPv6 直连（全局单播）：只给「可能」级提示 + 「仍然尝试」，不替用户下结论 */
    const ipv6Direct = unreachableHost === undefined && isIpv6DirectStream(rawUrl);
    /** 关卡未过（没点「仍然尝试」）或首次播放失败 → 地址先扣着 */
    const ipv6Gate = ipv6Direct && (!ipv6Acked || playFail);
    const heldBack = unreachableHost !== undefined || ipv6Gate;
    const stream =
      rawUrl && proxy && !heldBack
        ? proxiedUrl(rawUrl, proxy, playReferer)
        : "";
    /** 占位文案：真不可达直接给结论；IPv6 给「可能」级提示（首播失败换成 FAIL_HINT） */
    const reachHint = unreachableHost
      ? unreachableStreamText(unreachableHost)
      : ipv6Direct
        ? ipv6DirectHint(rawUrl)
        : undefined;
    return (
      <div className="page page-library" data-testid="library-player">
        <div className="player-top">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="player-back"
            onClick={() => setPlaying(null)}
          >
            <IconChevronLeft className="btn-icon" />
            返回片库
          </button>
          <span className="player-title" data-testid="player-title">
            {playing.title}
          </span>
        </div>
        <div className="player-box">
          <Player
            stream={stream}
            streamFormat={playFormat}
            urn={playing.urn}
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
          来源：{sourceName(playing.peerId) ?? playing.peerId}
        </p>
        {node}
      </div>
    );
  }

  return (
    <div className="page page-library" data-testid="page-library" data-adult={adultOn ? "1" : "0"}>
      <PageClose label="关闭片库" testId="library-close" />
      <header className="lib-head">
        <h1 className="page-title">我的片库</h1>
        <div className="lib-tabs" role="tablist" aria-label="片库分栏">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              className={`lib-tab${tab === t.key ? " is-on" : ""}`}
              data-testid={`lib-tab-${t.key}`}
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
            >
              {t.label}
              <span className="lib-tab-n" data-testid={`tabn-${t.key}`}>
                {t.key === "fav"
                  ? favs.length
                  : t.key === "hist"
                    ? hist.length
                    : srcCount}
              </span>
            </button>
          ))}
        </div>
      </header>

      <section
        className="lib-pane"
        role="tabpanel"
        data-testid={`lib-pane-${tab}`}
      >
        {noSources ? (
          <EmptySources
            testId="library-empty"
            title="还没有导入任何源"
            sub="片库的收藏、历史与本机源都来自你导入的源。导入源清单后即可收藏与续播。"
          />
        ) : null}
        {!noSources && tab === "fav" ? (
          <FavTab urns={favs} onPlay={play} onRemove={removeFav} />
        ) : null}
        {!noSources && tab === "hist" ? (
          <HistTab
            records={hist}
            onPlay={play}
            onRemove={removeHist}
            onClearAll={clearHist}
          />
        ) : null}
        {!noSources && tab === "src" ? <SrcTab /> : null}
      </section>

      {node}
    </div>
  );
}
