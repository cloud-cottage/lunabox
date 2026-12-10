// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  PppDetail,
  PppStream,
  RiskLevel,
} from "../data";
import { hasFavorite, toggleFavorite } from "../state/library";
import {
  addToCustomList,
  isInCustomList,
  removeFromCustomList,
} from "../state/lists";
import { isAdultPeer } from "../state/sources";
import { shareItemUri } from "../state/share";
import { IconBookmark, IconClose, IconPlus } from "../icons";
import { useCoverUrl } from "./useCoverUrl";

/** 风险标记文案：gray 明确标为成人内容（不存在可切换的开关） */
const RISK_TEXT: Record<RiskLevel, string> = {
  safe: "安全",
  gray: "成人内容",
  forbidden: "禁止播放",
};

/** 窄屏下拉关闭的阈值（px） */
const DRAG_CLOSE_PX = 60;

function isNarrow(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(max-width: 719.98px)").matches
  );
}

type Props = {
  /** 抽屉展示的条目详情（含 playlists 线路/分集） */
  detail: PppDetail;
  /** 候选流（streams：codec + label） */
  streams: PppStream[];
  /** 来源名（与 detail.peerId 一起构成「来源」行） */
  sourceName: string;
  /** 当前线路 / 当前集（分集列表高亮） */
  lineIndex: number;
  epIndex: number;
  onSelectLine: (index: number) => void;
  onSelectEpisode: (lineIndex: number, epIndex: number) => void;
  onClose: () => void;
};

/**
 * 详情抽屉（docs §2.2「详情（抽屉，非页面）」）：
 * 桌面 ≥720px 从右侧滑入并作为 flex 兄弟**挤压视频区宽度**（不遮罩覆盖）；
 * 窄屏 <720px 改为底部抽屉（高 60vh），可下拉关闭。
 */
export default function DetailDrawer({
  detail,
  streams,
  sourceName,
  lineIndex,
  epIndex,
  onSelectLine,
  onSelectEpisode,
  onClose,
}: Props) {
  const line = detail.playlists[lineIndex] ?? detail.playlists[0];
  const episodes = line?.episodes ?? [];

  // 收藏（docs §2.4「收藏在画面内操作」）：状态只跟 urn 走，切换条目时重读
  const [fav, setFav] = useState<boolean>(() => hasFavorite(detail.urn));

  /**
   * 条目分享链接（ppp v0.8.1）：成人源必须带最外层 `x/`，非成人源原样。
   * 分集粒度跟随抽屉当前选集（`#<episodeId>` 就是那一集）。
   */
  const adult = isAdultPeer(detail.peerId);
  const shareUid = (() => {
    const ep = detail.playlists[lineIndex]?.episodes[epIndex];
    return ep ? `${detail.urn}#${ep.id || ep.index}` : detail.urn;
  })();
  const shareLink = shareItemUri(shareUid, adult);
  /** 复制反馈：按钮文字临时变「已复制」（不引全局 toast，抽屉内自洽） */
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    },
    [],
  );
  const copyShareLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
    } catch {
      // WKWebView 权限异常时的兜底：临时 textarea + execCommand
      const ta = document.createElement("textarea");
      ta.value = shareLink;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* 实在不行就只显示可选中文本，不报错 */
      }
      ta.remove();
    }
    setCopied(true);
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
  }, [shareLink]);
  useEffect(() => {
    setFav(hasFavorite(detail.urn));
  }, [detail.urn]);
  const onFavToggle = () => {
    const res = toggleFavorite(detail.urn);
    setFav(res.added);
  };
  /**
   * 自选播放列表（Kevin 2026-12-09）：书签图标是**收藏**，加号图标是**加入自选**，两个动作分开。
   * 再点一次 = 移出自选（`aria-pressed` 表达已在表内）。
   */
  const [inCustom, setInCustom] = useState(false);
  useEffect(() => {
    setInCustom(isInCustomList(detail.urn));
  }, [detail.urn]);
  const onCustomToggle = () => {
    if (isInCustomList(detail.urn)) {
      removeFromCustomList(detail.urn);
      setInCustom(false);
      return;
    }
    addToCustomList(detail.urn);
    setInCustom(true);
  };

  // ---- 窄屏：下拉关闭（指针拖拽） ----
  // 只在窄屏、且落点不是按钮时才接管指针：否则 setPointerCapture 会把 close 按钮的
  // click 重定向到 head（桌面端点关闭会失效）。
  const dragRef = useRef({ y: 0, active: false });
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isNarrow()) return;
    if ((e.target as HTMLElement).closest("button")) return;
    dragRef.current = { y: e.clientY, active: true };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active || !isNarrow()) return;
    if (e.clientY - dragRef.current.y > DRAG_CLOSE_PX) {
      dragRef.current.active = false;
      onClose();
    }
  };
  const endDrag = useCallback(() => {
    dragRef.current.active = false;
  }, []);

  // M2d：封面先经门面 resolveCover（runtime 档解密 AES-CBC → blob:/data:）；
  // 解析 / 解密失败一律退回占位块，不白块、不报错
  const cover = useCoverUrl(detail.peerId, detail.cover);

  return (
    <aside
      className="drawer"
      data-testid="detail-drawer"
      role="dialog"
      aria-label={`详情：${detail.title}`}
    >
      <div
        className="drawer-head"
        data-testid="drawer-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span className="drawer-grip" aria-hidden="true" />
        <h2 className="drawer-title">{detail.title}</h2>
        <button
          type="button"
          className={`drawer-fav${fav ? " is-on" : ""}`}
          data-testid="fav-toggle"
          aria-pressed={fav}
          aria-label={fav ? "取消收藏" : "收藏"}
          onClick={onFavToggle}
        >
          <IconBookmark />
          <span className="drawer-fav-label" data-testid="fav-label">
            {fav ? "已收藏" : "收藏"}
          </span>
        </button>
        <button
          type="button"
          className={`drawer-custom${inCustom ? " is-on" : ""}`}
          data-testid="custom-toggle"
          aria-pressed={inCustom}
          aria-label={inCustom ? "移出自选播放列表" : "加入自选播放列表"}
          title={inCustom ? "移出自选播放列表" : "加入自选播放列表"}
          onClick={onCustomToggle}
        >
          <IconPlus />
          <span className="drawer-fav-label" data-testid="custom-label">
            {inCustom ? "已在自选" : "加入自选"}
          </span>
        </button>
        <button
          type="button"
          className="drawer-close"
          data-testid="drawer-close"
          aria-label="关闭详情"
          onClick={onClose}
        >
          <IconClose />
        </button>
      </div>

      <div className="drawer-body">
        <div className="drawer-cover" data-testid="drawer-cover">
          {cover.src ? (
            <img src={cover.src} alt="" onError={cover.onError} />
          ) : (
            <span>{detail.title}</span>
          )}
        </div>

        <p className="drawer-desc">{detail.description ?? "暂无简介"}</p>

        {detail.tags && detail.tags.length > 0 && (
          <ul className="drawer-tags">
            {detail.tags.map((t) => (
              <li key={t} className="drawer-tag">
                {t}
              </li>
            ))}
          </ul>
        )}

        <p className="drawer-score" data-testid="drawer-score">
          评分 <strong>{detail.score?.toFixed(1) ?? "—"}</strong>
        </p>

        <section className="drawer-sec">
          <h3 className="drawer-h">来源</h3>
          <p className="drawer-source" data-testid="drawer-source">
            <span className="drawer-k">peerId</span> {detail.peerId}
            <span className="drawer-k"> · 源名</span> {sourceName}
          </p>
          {/* 分享链接：成人源带最外层 x/（ppp v0.8.1），确保对方播放器能识别 */}
          <p className="drawer-share" data-testid="drawer-share">
            <code data-testid="drawer-share-uri" data-adult={adult ? "1" : "0"}>
              {shareLink}
            </code>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="copy-share-link"
              onClick={() => void copyShareLink()}
            >
              {copied ? "已复制" : "复制链接"}
            </button>
          </p>
        </section>

        <section className="drawer-sec">
          <h3 className="drawer-h">风险</h3>
          <p
            className={`drawer-risk is-${detail.riskLevel}`}
            data-testid="risk-mark"
            data-level={detail.riskLevel}
          >
            {RISK_TEXT[detail.riskLevel]}
          </p>
        </section>

        <section className="drawer-sec">
          <h3 className="drawer-h">线路</h3>
          <div className="drawer-lines">
            {detail.playlists.map((pl, i) => (
              <button
                key={pl.id}
                type="button"
                className={`drawer-line${i === lineIndex ? " is-current" : ""}`}
                data-testid={`line-${i}`}
                aria-pressed={i === lineIndex}
                onClick={() => onSelectLine(i)}
              >
                {pl.label}
              </button>
            ))}
          </div>
        </section>

        <section className="drawer-sec">
          <h3 className="drawer-h">分集</h3>
          <div className="drawer-eps" data-testid="drawer-eps">
            {episodes.map((ep, i) => {
              const current = i === epIndex;
              return (
                <button
                  key={ep.id}
                  type="button"
                  className={`drawer-ep${current ? " is-current" : ""}`}
                  data-testid={`ep-${i}`}
                  aria-current={current ? "true" : undefined}
                  onClick={() => onSelectEpisode(lineIndex, i)}
                >
                  {ep.label}
                </button>
              );
            })}
          </div>
        </section>

        <section className="drawer-sec">
          <h3 className="drawer-h">候选流</h3>
          <ul className="drawer-streams">
            {streams.map((s, i) => (
              <li
                key={`${s.url}-${i}`}
                className="drawer-stream"
                data-testid={`stream-${i}`}
              >
                <span className="stream-label">{s.label ?? s.kind}</span>
                <span className="stream-codec">
                  {s.codec ?? s.format} · {s.kind}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </aside>
  );
}
