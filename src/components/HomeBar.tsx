// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * home 顶部两簇（Kevin 2026-12-09 版式定稿）：
 *
 *   `container_btns` = 左：`btn_page_sources` / `btn_page_settings` / `btn_update`
 *                      右：`btn_close`
 *   `container_tabs` = 四个 tab + 搜索栏
 *
 * 布局规则（见 `styles.css` 的 `.home-topbar`）：
 *   · 宽度够：两者**同一行**，`container_tabs` 的左端紧贴 `btn_update` 右侧，close 顶到最右；
 *   · 宽度不够：折成两行（上面角钮那一行，下面 tab+搜索），即原来的形态。
 *
 * 本文件拆成三个导出：`HomeToolsLeft`（三枚钮 + 更新逻辑）、`HomeClose`（关闭）、
 * `HomeSearchBox`（container_tabs 里的搜索栏）。
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "../router";
import { IconClose, IconGear, IconRefresh, IconSearch, IconSource } from "../icons";
import { backToPlayerTarget, getLastPlay } from "../state/lastPlay";
import { isSourceVisible } from "../state/sources";
import { isCategoryOverlayOpen, setCategoryOverlay } from "../state/overlay";
import { openPageLayer } from "../state/pageLayer";
import { FOCUS_SEARCH_EVENT } from "../state/uiEvents";
import { useToast } from "./Toast";

declare const __APP_VERSION__: string;

/**
 * **内置更新源**（Kevin 2026-12-09：由仓库的 Release 提供，不让用户填）。
 *
 * 用 GitHub 的 releases/latest 接口：仓库 `cloud-cottage/lunabox`（公开），
 * 发布一个 Release 就等于发布一次更新 —— 客户端不需要任何额外托管与密钥。
 *   `{ "tag_name": "v1.0.46", "assets": [{ "name": "…dmg", "browser_download_url": "…" }] }`
 * 未认证调用有 60 次/小时 的速率上限，手动点按钮完全够用。
 */
const UPDATE_FEED = "https://api.github.com/repos/cloud-cottage/lunabox/releases/latest";

/** 按当前平台挑最合适的产物（macOS 优先 dmg，其次 zip；Windows exe/msi；Linux AppImage/deb） */
function pickAsset(assets: Array<{ name: string; url: string }>): { name: string; url: string } | null {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const prefs = /Mac/i.test(ua)
    ? [/\.dmg$/i, /\.app\.zip$/i, /\.zip$/i]
    : /Win/i.test(ua)
      ? [/\.exe$/i, /\.msi$/i, /\.zip$/i]
      : [/\.AppImage$/i, /\.deb$/i, /\.tar\.gz$/i];
  for (const re of prefs) {
    const hit = assets.find((a) => re.test(a.name));
    if (hit) return hit;
  }
  return assets[0] ?? null;
}

function cmpVersion(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** 左上三枚：媒体源 → 设置 → 检查更新 */
export function HomeToolsLeft() {
  const { navigate } = useRouter();
  const { notify, node } = useToast();
  const [checking, setChecking] = useState(false);

  /**
   * 第三层入口（Kevin 2026-12-09）：覆层里点 ⇒ 开「层」，路径不动、播放实例不重挂；
   * 独立 home 页点 ⇒ 照旧走路由（身后没有正在播的画面，重挂无所谓）。
   */
  const open = (layer: "sources" | "settings") => {
    if (isCategoryOverlayOpen()) {
      openPageLayer(layer);
      return;
    }
    navigate(`/${layer}`);
  };

  const checkUpdate = async () => {
    if (checking) return;
    const local = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
    setChecking(true);
    try {
      const res = await fetch(UPDATE_FEED, {
        cache: "no-store",
        headers: { Accept: "application/vnd.github+json" },
      });
      if (res.status === 404) throw new Error("仓库还没有发布 Release");
      if (res.status === 403) throw new Error("GitHub 接口限流，稍后再试");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: unknown = await res.json();
      const rec = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

      // GitHub Release 形状：tag_name + assets[]；同时兼容简单清单 { latest, url }
      const tag = typeof rec.tag_name === "string" ? rec.tag_name : "";
      const latest = (tag || (typeof rec.latest === "string" ? rec.latest : "")).replace(/^v/i, "");
      if (!latest) throw new Error("清单里没有版本号");
      const assets = Array.isArray(rec.assets)
        ? (rec.assets as Array<Record<string, unknown>>)
            .map((a) => ({ name: String(a.name ?? ""), url: String(a.browser_download_url ?? "") }))
            .filter((a) => a.name && a.url && !/SHA256SUMS|sig$/i.test(a.name))
        : [];
      const asset = assets.length ? pickAsset(assets) : null;
      const url = asset?.url ?? (typeof rec.html_url === "string" ? rec.html_url : "");

      if (cmpVersion(latest, local) <= 0) {
        notify(`已是最新：v${local}`);
        return;
      }
      /**
       * 有新版本：把**对应平台的下载地址**放进剪贴板（Tauri webview 不许 `window.open`），
       * 用户粘到浏览器就能下 —— 自动安装通道（tauri-plugin-updater）见《客户端更新方案.md》。
       */
      let copied = false;
      if (url) {
        try {
          await navigator.clipboard.writeText(url);
          copied = true;
        } catch {
          copied = false;
        }
      }
      const what = asset?.name ? `（${asset.name}）` : "";
      notify(
        copied
          ? `发现新版本 v${latest}（当前 v${local}）${what}，下载地址已复制`
          : url
            ? `发现新版本 v${latest}（当前 v${local}）：${url}`
            : `发现新版本 v${latest}（当前 v${local}）`,
      );
    } catch (err) {
      notify(`检查更新失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="home-tools home-tools-left" data-testid="home-tools-left">
      <button
        type="button"
        className="page-close home-sources"
        data-testid="home-sources"
        aria-label="媒体源管理"
        title="媒体源管理"
        onClick={() => open("sources")}
      >
        <IconSource />
      </button>
      <button
        type="button"
        className="page-close"
        data-testid="home-settings"
        aria-label="设置"
        title="设置"
        onClick={() => open("settings")}
      >
        <IconGear />
      </button>
      <button
        type="button"
        className="page-close"
        data-testid="home-update"
        aria-label="检查更新"
        title="检查更新"
        aria-busy={checking}
        disabled={checking}
        onClick={checkUpdate}
      >
        <IconRefresh />
      </button>
      {node}
    </div>
  );
}

/** 右上：关闭（覆层态 = 收回覆层；独立页 = 回播放窗口那一条） */
export function HomeClose() {
  const { navigate } = useRouter();
  const closeHome = () => {
    if (isCategoryOverlayOpen()) {
      setCategoryOverlay(false);
      return;
    }
    navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
  };
  return (
    <div className="home-tools home-tools-right" data-testid="home-tools">
      <button
        type="button"
        className="page-close"
        data-testid="home-close"
        aria-label="关闭 home"
        title="关闭 home（回播放窗口）"
        onClick={closeHome}
      >
        <IconClose />
      </button>
    </div>
  );
}

const SEARCH_DEBOUNCE_MS = 220;

/**
 * container_tabs 里的搜索栏：直接把检索词写进 `/?q=…`（路径不变 ⇒ 不跳页），
 * 由嵌在 home 里的 `<SearchPage embedded />` 读 URL 出结果。
 * 因此嵌入式的 SearchPage 自己的输入行会被 CSS 隐掉，避免两个搜索框。
 */
export function HomeSearchBox() {
  const { navigate, query } = useRouter();
  const routeQ = query.get("q") ?? "";
  const [text, setText] = useState(routeQ);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef(0);

  // 路由 q 回填（前进/后退、清空时同步）
  useEffect(() => {
    setText(routeQ);
  }, [routeQ]);

  // ⌘K（Shell 派发）：聚焦这个搜索框
  useEffect(() => {
    const onFocus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener(FOCUS_SEARCH_EVENT, onFocus);
    return () => window.removeEventListener(FOCUS_SEARCH_EVENT, onFocus);
  }, []);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const commit = (next: string) => {
    const q = next.trim();
    navigate(q ? `/?q=${encodeURIComponent(q)}` : "/", { replace: true });
  };

  const onChange = (next: string) => {
    setText(next);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => commit(next), SEARCH_DEBOUNCE_MS);
  };

  return (
    <div className="home-search" data-testid="home-search">
      <IconSearch className="home-search-icon" />
      <input
        ref={inputRef}
        type="search"
        className="home-search-input"
        data-testid="search-input"
        placeholder="搜索标题 / 作者"
        aria-label="搜索"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            window.clearTimeout(timerRef.current);
            commit(text);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setText("");
            commit("");
            inputRef.current?.blur();
          }
        }}
      />
      {text ? (
        <button
          type="button"
          className="home-search-clear"
          aria-label="清空搜索"
          onClick={() => {
            setText("");
            commit("");
            inputRef.current?.focus();
          }}
        >
          <IconClose />
        </button>
      ) : null}
    </div>
  );
}
