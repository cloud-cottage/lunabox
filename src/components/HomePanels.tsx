// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * home 页的三个列表分栏（Kevin 2026-12-09：把 `/library`「我的片库」拆散并进 home 的 tab）。
 *
 *   `tab_list`      ⇒ 自选播放清单 `custom_list`（手加的那批，顺序即加入顺序）
 *   `tab_favorites` ⇒ 收藏（`flow.favorites`）
 *   `tab_histories` ⇒ 观看历史（`flow.history`，带上次看到的位置）
 *
 * 三栏共用一套「按 urn 反查标题/封面」的逻辑；**点卡片一律进 play 页**
 * （`/play?urn=…`，不再有片库页内播放器 —— 播放器只有 page_play 一个落点）。
 */
import { useCallback, useEffect, useState } from "react";
import { findBrowseItem } from "../data";
import { useRouter } from "../router";
import PosterCard, { type PosterData } from "./PosterCard";
import {
  clearLibHistory,
  readFavorites,
  readLibHistory,
  removeHistory,
  toggleFavorite,
  type HistoryRecord,
} from "../state/library";
import { readCustomList, removeFromCustomList } from "../state/lists";
import { IconTrash } from "../icons";
import EmptySources from "./EmptySources";
import { availableSources } from "../state/sources";

/** `ppp://<peer>/<item>#…` 与 `search:<peer>/<item>#…` 两种 urn 都反查到条目元数据 */
function resolveUrn(urn: string): { peerId: string; title: string; cover?: string; sub?: string } | null {
  const bare = urn.split("#")[0];
  if (bare.startsWith("ppp://")) {
    const rest = bare.slice("ppp://".length);
    const slash = rest.indexOf("/");
    if (slash <= 0) return null;
    const peerId = rest.slice(0, slash);
    const itemId = rest.slice(slash + 1);
    const item = findBrowseItem(peerId, itemId);
    if (item) return { peerId, title: item.title, cover: item.cover, sub: item.sub };
    return { peerId, title: itemId, sub: peerId };
  }
  const m = /^search:([^/]+)\/([^#]+)/.exec(bare);
  if (!m) return null;
  const item = findBrowseItem(m[1], m[2]);
  return item
    ? { peerId: m[1], title: item.title, cover: item.cover, sub: item.sub }
    : { peerId: m[1], title: m[2], sub: m[1] };
}

function usePanels() {
  const { navigate } = useRouter();
  /** 统一落点：play 页（`/play?urn=…`） */
  const play = useCallback(
    (urn: string) => navigate(`/play?urn=${encodeURIComponent(urn)}`),
    [navigate],
  );
  return { navigate, play };
}

function Empty({ testId, text, actionLabel, onAction }: {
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

function UrnGrid({
  urns,
  testPrefix,
  empty,
  onRemove,
}: {
  urns: string[];
  testPrefix: string;
  empty: React.ReactNode;
  onRemove: (urn: string) => void;
}) {
  const { play } = usePanels();
  if (urns.length === 0) return <>{empty}</>;
  return (
    <div className="card-grid" data-testid={`${testPrefix}-grid`}>
      {urns.map((urn, i) => {
        const info = resolveUrn(urn);
        const data: PosterData = {
          id: urn,
          title: info?.title ?? urn,
          cover: info?.cover,
          sub: info?.sub ?? "",
        };
        return (
          <div className="lib-cell" key={urn} data-testid={`${testPrefix}-cell-${i}`}>
            <PosterCard
              data={data}
              peerId={info?.peerId}
              testId={`${testPrefix}-card-${i}`}
              onClick={() => play(urn)}
            />
            <button
              type="button"
              className="lib-fav-del"
              data-testid={`${testPrefix}-remove-${i}`}
              aria-label={`移出：${data.title}`}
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

/** 自选播放清单（`custom_list`） */
export function CustomListPanel() {
  const { navigate } = usePanels();
  const [urns, setUrns] = useState<string[]>(() => readCustomList());
  return (
    <section className="lib-pane" data-testid="pane-list">
      <div className="lib-bar">
        <span className="lib-count" data-testid="list-count">
          {urns.length} 条自选
        </span>
      </div>
      <UrnGrid
        urns={urns}
        testPrefix="list"
        onRemove={(urn) => setUrns(removeFromCustomList(urn))}
        empty={
          <Empty
            testId="list-empty"
            text="自选清单还是空的：在详情抽屉点「加号」，或在分类页长按卡片加入。"
            actionLabel="去逛逛"
            onAction={() => navigate("/")}
          />
        }
      />
    </section>
  );
}

/** 收藏（`flow.favorites`） */
export function FavoritesPanel() {
  const { navigate } = usePanels();
  const [urns, setUrns] = useState<string[]>(() => readFavorites());
  return (
    <section className="lib-pane" data-testid="pane-favorites">
      <div className="lib-bar">
        <span className="lib-count" data-testid="fav-count">
          {urns.length} 条收藏
        </span>
      </div>
      <UrnGrid
        urns={urns}
        testPrefix="fav"
        onRemove={(urn) => {
          toggleFavorite(urn);
          setUrns(readFavorites());
        }}
        empty={
          <Empty
            testId="fav-empty"
            text="还没有收藏任何条目"
            actionLabel="去 home 找点什么"
            onAction={() => navigate("/")}
          />
        }
      />
    </section>
  );
}

/** 观看历史（`flow.history`，带「上次看到」） */
export function HistoriesPanel() {
  const { play } = usePanels();
  const [records, setRecords] = useState<HistoryRecord[]>(() => readLibHistory());
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setRecords(readLibHistory()), []);

  if (records.length === 0) {
    return (
      <section className="lib-pane" data-testid="pane-histories">
        <Empty
          testId="hist-empty"
          text="还没有观看记录"
          actionLabel="去 home 逛逛"
          onAction={() => play("")}
        />
      </section>
    );
  }

  return (
    <section className="lib-pane" data-testid="pane-histories">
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
                setRecords(clearLibHistory());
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
      <div className="card-grid" data-testid="hist-grid">
        {records.map((rec, i) => (
          <div className="lib-cell" key={rec.urn} data-testid={`hist-cell-${i}`}>
            <PosterCard
              data={{
                id: rec.urn,
                title: rec.title,
                cover: rec.cover,
                sub: rec.positionSec > 0 ? `上次看到 ${fmt(rec.positionSec)}` : "",
              }}
              peerId={rec.peerId}
              testId={`hist-card-${i}`}
              onClick={() => play(rec.urn)}
            />
            <button
              type="button"
              className="lib-fav-del"
              data-testid={`hist-remove-${i}`}
              aria-label={`删除记录：${rec.title}`}
              onClick={() => setRecords(removeHistory(rec.urn))}
            >
              <IconTrash />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function fmt(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

/** 一个源都没有时的整页说明（home 四个 tab 共用） */
export function NoSourcesNote() {
  return (
    <EmptySources
      testId="home-empty"
      title="还没有导入任何源"
      sub="收藏、自选、历史与分类内容全部来自你导入的源。导入源清单后即可在这里看到条目。"
    />
  );
}

export function hasAnySource(): boolean {
  return availableSources().length > 0;
}
