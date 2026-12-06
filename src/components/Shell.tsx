// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link, useRouter } from "../router";
import {
  IconBookmark,
  IconChevronLeft,
  IconChevronRight,
  IconGear,
  IconGrid,
  IconHome,
  IconMask,
  IconSearch,
  IconSource,
} from "../icons";
import Logo from "./Logo";
import { applyModeAction, getMode, subscribeMode, type ModeAction } from "../state/mode";
import { useFullscreenChrome } from "../state/fullscreen";

const STORAGE_KEY = "flow.sidebar";

/** 退出无痕 / 恢复显示用的小眼睛（自绘，仅图标无文字） */
function IconEye() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}


type NavDef = { to: string; label: string; icon: typeof IconHome };

const TOP_NAV: NavDef[] = [
  { to: "/", label: "首页", icon: IconHome },
  { to: "/category", label: "分类", icon: IconGrid },
  { to: "/sources", label: "源管理", icon: IconSource },
  { to: "/settings", label: "设置", icon: IconGear },
];

function isActive(path: string, to: string): boolean {
  if (to === "/") return path === "/";
  return path === to || path.startsWith(`${to}/`);
}

export default function Shell({ children }: { children: ReactNode }) {
  const { path, query, navigate } = useRouter();

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) return stored === "collapsed";
    return window.matchMedia("(max-width: 720px)").matches;
  });
  const [wantFocus, setWantFocus] = useState(false);
  const [text, setText] = useState(() =>
    path === "/search" ? query.get("q") ?? "" : "",
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);

  // 模式订阅（纯内存 store；useSyncExternalStore 保证 getSnapshot 稳定）
  const mode = useSyncExternalStore(subscribeMode, getMode, getMode);
  const privacy = mode !== "normal";

  // 全屏态（UI 单 A）：元素全屏 + Tauri 窗口全屏两路接线，落地 html[data-fullscreen]；
  // 浏览器预览下 Tauri 那一路静默降级。Shell 只挂一次，卸载即清理监听。
  useFullscreenChrome();

  const qFromRoute = path === "/search" ? query.get("q") ?? "" : "";

  // 路由 query 变化（后退/前进/侧栏跳转）时回填输入框；
  // 用户正聚焦输入时不回填，避免打字过程被旧值吞字。
  useEffect(() => {
    if (document.activeElement === inputRef.current) return;
    setText(qFromRoute);
  }, [qFromRoute]);

  const setCollapsedAndStore = useCallback((next: boolean) => {
    setCollapsed(next);
    localStorage.setItem(STORAGE_KEY, next ? "collapsed" : "expanded");
  }, []);

  // ⌘K / Ctrl+K：聚焦全局搜索框（收起态先展开侧栏）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (collapsed) setCollapsedAndStore(false);
        setWantFocus(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [collapsed, setCollapsedAndStore]);

  useEffect(() => {
    if (!wantFocus) return;
    setWantFocus(false);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [wantFocus]);

  // 模式事件：Tauri `mode-action`（Rust 全局热键）+ 浏览器 keydown 兜底（仅本地调试）。
  // 浏览器预览下 listen 必然 reject → 静默降级，不报错、不打断渲染。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k !== "n" && k !== "h") return;
      e.preventDefault();
      applyModeAction(k === "n" ? "incognito" : "hidden");
    };
    window.addEventListener("keydown", onKey);

    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const off = await listen<{ action: ModeAction; bossHidden?: boolean }>(
          "mode-action",
          (ev) => applyModeAction(ev.payload?.action, ev.payload?.bossHidden),
        );
        if (disposed) off();
        else unlisten = off;
      } catch {
        /* 浏览器预览无 Tauri 宿主：静默降级（keydown 兜底仍在） */
      }
    })();

    return () => {
      disposed = true;
      window.removeEventListener("keydown", onKey);
      unlisten?.();
    };
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const goSearch = (q: string, replace: boolean) => {
    navigate(`/search?q=${encodeURIComponent(q)}`, { replace });
  };

  const onInputChange = (value: string) => {
    setText(value);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    const q = value.trim();
    if (!q) return;
    timerRef.current = window.setTimeout(() => {
      goSearch(q, path === "/search");
      timerRef.current = null;
    }, 300);
  };

  const submitSearch = () => {
    const q = text.trim();
    if (!q) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    goSearch(q, path === "/search");
  };

  return (
    <div
      className="shell"
      data-collapsed={collapsed ? "true" : "false"}
      data-mode={mode}
      data-privacy={privacy ? "on" : "off"}
    >
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Logo mode={mode} />
        </div>

        <div className="sidebar-search">
          {collapsed ? (
            <button
              type="button"
              className="search-toggle"
              aria-label="打开全局搜索"
              onClick={() => {
                setCollapsedAndStore(false);
                setWantFocus(true);
              }}
            >
              <IconSearch />
            </button>
          ) : (
            <>
              <IconSearch className="search-icon" />
              <input
                ref={inputRef}
                className="search-input"
                value={text}
                placeholder="搜索作品…"
                aria-label="全局搜索"
                spellCheck={false}
                onChange={(e) => onInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitSearch();
                }}
              />
              <kbd className="search-kbd">⌘K</kbd>
            </>
          )}
        </div>

        <nav className="nav" aria-label="主导航">
          {/* 无痕 / 隐藏：设置入口收起（片库入口同理，见侧栏底部） */}
          {TOP_NAV.filter(({ to }) => !privacy || to !== "/settings").map(
            ({ to, label, icon: Icon }) => {
              const active = isActive(path, to);
              return (
                <Link
                  key={to}
                  to={to}
                  className={`nav-item${active ? " active" : ""}`}
                  aria-current={active ? "page" : undefined}
                >
                  <Icon />
                  <span className="nav-label">{label}</span>
                </Link>
              );
            },
          )}
        </nav>

        <div className="sidebar-foot">
          <button
            type="button"
            className="collapse-btn"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={() => setCollapsedAndStore(!collapsed)}
          >
            {collapsed ? (
              <IconChevronRight />
            ) : (
              <>
                <IconChevronLeft />
                <span className="collapse-label">收起侧栏</span>
              </>
            )}
          </button>
          {/* 无痕模式视觉入口（眼罩）：与「我的片库」同簇、置于其上方；
              折叠态仍是图标条内一个可点热区，与 exit-privacy 幂等同源。 */}
          <button
            type="button"
            className="mask-mode-btn"
            data-testid="mode-mask"
            aria-label={privacy ? "退出无痕" : "无痕模式"}
            title={privacy ? "退出无痕" : "无痕模式"}
            aria-pressed={privacy}
            onClick={() => applyModeAction("incognito")}
          >
            <IconMask />
            <span className="nav-label">{privacy ? "退出无痕" : "无痕模式"}</span>
          </button>
          {!privacy && (
            <Link
              to="/library"
              className={`nav-item${isActive(path, "/library") ? " active" : ""}`}
              aria-current={isActive(path, "/library") ? "page" : undefined}
            >
              <IconBookmark />
              <span className="nav-label">我的片库</span>
            </Link>
          )}
          {privacy && (
            <button
              type="button"
              className="exit-mode-btn"
              data-testid="exit-privacy"
              aria-label={mode === "hidden" ? "退出隐藏模式" : "退出无痕"}
              onClick={() => applyModeAction("incognito")}
            >
              <IconEye />
            </button>
          )}
        </div>
      </aside>

      <main className="main">{children}</main>
    </div>
  );
}
