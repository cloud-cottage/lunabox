import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useRouter } from "../router";
import {
  IconBookmark,
  IconChevronLeft,
  IconChevronRight,
  IconGear,
  IconGrid,
  IconHome,
  IconSearch,
  IconSource,
} from "../icons";

const STORAGE_KEY = "flow.sidebar";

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
    <div className="shell" data-collapsed={collapsed ? "true" : "false"}>
      <aside className="sidebar">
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
          {TOP_NAV.map(({ to, label, icon: Icon }) => {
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
          })}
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
          <Link
            to="/library"
            className={`nav-item${isActive(path, "/library") ? " active" : ""}`}
            aria-current={isActive(path, "/library") ? "page" : undefined}
          >
            <IconBookmark />
            <span className="nav-label">我的片库</span>
          </Link>
        </div>
      </aside>

      <main className="main">{children}</main>
    </div>
  );
}
