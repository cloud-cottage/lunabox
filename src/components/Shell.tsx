// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "../router";
import { getLastPlay } from "../state/lastPlay";
import {
  isCategoryOverlayOpen,
  setCategoryOverlay,
} from "../state/overlay";
import {
  IconBookmark,
  IconEye,
  IconGear,
  IconGrid,
  IconMask,
  IconSearch,
  IconSource,
} from "../icons";
import Logo from "./Logo";
import { ModeToast, useModeToast } from "./ModeToast";
import { applyModeAction, getMode, subscribeMode, type ModeAction } from "../state/mode";
import { useFullscreenChrome } from "../state/fullscreen";
import {
  getCategoryPanel,
  subscribeCategoryPanel,
  toggleCategoryPanel,
} from "../state/categoryPanel";

/**
 * 壳：没有侧栏，导航是撒在屏幕四角的图标 ——
 *  左上 `.corner-tl`：LunaBox logo（单击开合二级菜单）/ 媒体源管理 / 无痕切换；
 *  左下 `.corner-bl`：分类（在分类页开分区面板，别处点了先跳分类页）；
 *  右上 / 右下留给页面自己的控件（播放舞台的「更多信息」等）。
 * 窗口全屏时四角照常保留（它是唯一导航）；元素全屏时四角不在 `.player` 子树里，自然看不见。
 */

type MenuLink = { to: string; label: string; icon: typeof IconSearch };

/** logo 二级菜单（隐私态只留「搜索」：设置与片库在隐私态不可见） */
const LOGO_MENU: MenuLink[] = [
  { to: "/search", label: "搜索", icon: IconSearch },
  { to: "/library", label: "我的片库", icon: IconBookmark },
  { to: "/settings", label: "设置", icon: IconGear },
];

function isActive(path: string, to: string): boolean {
  if (to === "/") return path === "/";
  return path === to || path.startsWith(`${to}/`);
}

/** ⌘K / Ctrl+K 落点：搜索页 + 聚焦输入框（Search.tsx 监听这个事件） */
const FOCUS_SEARCH_EVENT = "flow:focus-search";

export default function Shell({ children }: { children: ReactNode }) {
  const { path, navigate } = useRouter();

  const mode = useSyncExternalStore(subscribeMode, getMode, getMode);
  const privacy = mode !== "normal";
  /** 模式切换提示（Kevin 2026-12-09）：整窗中央的图标 toast，停留一会儿自动隐去。
   *  **挂在壳上而不是播放器里** —— 进隐身态时播放页可能整体换成空态（播放器卸载），
   *  挂在播放器里那一份会跟着消失（实测：普通→无痕有提示、进隐身零反馈）。
   *  元素全屏（`.player` 成为全屏元素）时壳级叠加层看不到，那条路由 Tauri 窗口全屏兜住。 */
  const modeToast = useModeToast();
  // 分区面板 / 分区筛选（纯内存 store，分类页与左下角分类钮共用一份）
  const panel = useSyncExternalStore(
    subscribeCategoryPanel,
    getCategoryPanel,
    getCategoryPanel,
  );
  const filtering = panel.filter !== null;

  const [menuOpen, setMenuOpen] = useState(false);
  /** 左上角簇：菜单与 logo 同簇，点簇内不算「点外面」 */
  const clusterRef = useRef<HTMLDivElement | null>(null);

  // 路由变化 → 二级菜单收起
  useEffect(() => {
    setMenuOpen(false);
  }, [path]);

  // Esc 关菜单
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // 点外面关菜单（logo 与菜单都在簇内，点它们不算外面 —— 否则「点 logo 关菜单」
  // 会被 pointerdown 先关一次、click 再开一次，永远关不上）
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && clusterRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [menuOpen]);

  // 全屏态（UI 单 A）：元素全屏 + Tauri 窗口全屏两路接线，落地 html[data-fullscreen]；
  // 浏览器预览下 Tauri 那一路静默降级。Shell 只挂一次，卸载即清理监听。
  useFullscreenChrome();

  // ⌘K / Ctrl+K：跳搜索页并让输入框拿到焦点。
  // 派发不能紧跟 navigate()：那时 React 还没提交、Search 的监听还没挂上。
  // 所以先把「待聚焦」记成 ref，再用一个 seq 状态触发 effect —— effect 在子树
  // （Search 的被动 effect 先于 Shell）挂完之后才派发，事件必然有人接。
  const [focusSeq, setFocusSeq] = useState(0);
  const pendingFocusRef = useRef(false);
  useEffect(() => {
    if (!pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    window.dispatchEvent(new CustomEvent(FOCUS_SEARCH_EVENT));
  }, [focusSeq]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        pendingFocusRef.current = true;
        navigate("/search");
        setFocusSeq((n) => n + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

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

  /**
   * 左下角主图标（Kevin 2026-12-09）：
   *  · 分类页本身 ⇒ 开/关分区面板；
   *  · **播放窗口** ⇒ 开分类**覆层**（播放器缩成 PiP 继续播，URL 不变）；
   *    —— 没在播（没有 lastPlay）时退回旧行为，跳 `/category` 独立页，避免出现空白 PiP；
   *  · 其它页 ⇒ 跳 `/category`。
   */
  const onCategoryClick = () => {
    if (path === "/category") {
      toggleCategoryPanel();
      return;
    }
    if (path === "/" && getLastPlay()) {
      setCategoryOverlay(!isCategoryOverlayOpen());
      return;
    }
    navigate("/category");
  };

  const menuItems = privacy ? LOGO_MENU.slice(0, 1) : LOGO_MENU;

  return (
    <div
      className="shell"
      data-mode={mode}
      data-privacy={privacy ? "on" : "off"}
      data-mode-toast={modeToast ?? undefined}
    >
      {/* 左上：logo / 源管理 / 无痕切换（竖列三枚圆钮）+ logo 二级菜单 */}
      <div className="corner-tl" ref={clusterRef}>
        <Logo
          mode={mode}
          expanded={menuOpen}
          onActivate={() => setMenuOpen((o) => !o)}
          onHidden={() => setMenuOpen(false)}
        />
        <button
          type="button"
          className={`corner-btn${isActive(path, "/sources") ? " is-active" : ""}`}
          aria-label="媒体源管理"
          aria-current={isActive(path, "/sources") ? "page" : undefined}
          onClick={() => {
            setMenuOpen(false);
            navigate("/sources");
          }}
        >
          <IconSource />
        </button>
        <button
          type="button"
          className="corner-btn"
          data-testid="mode-mask"
          aria-label={privacy ? "退出无痕" : "无痕模式"}
          title={privacy ? "退出无痕" : "无痕模式"}
          aria-pressed={privacy}
          onClick={() => {
            // 切换无痕后菜单**不关**：隐私态菜单只剩「搜索」，让用户当场接着走
            applyModeAction("incognito");
          }}
        >
          {privacy ? <IconEye /> : <IconMask />}
        </button>

        {menuOpen ? (
          <div className="logo-menu" role="menu" aria-label="LunaBox 菜单">
            {menuItems.map(({ to, label, icon: Icon }) => {
              const active = isActive(path, to);
              return (
                <button
                  key={to}
                  type="button"
                  role="menuitem"
                  className={`logo-menu-item${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    setMenuOpen(false);
                    navigate(to);
                  }}
                >
                  <Icon />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* 左下：分类（兼当前分区指示：筛选态 aria-pressed=true） */}
      <div className="corner-bl">
        <button
          type="button"
          className={`corner-btn${filtering ? " is-filtering" : ""}`}
          data-testid="category-toggle"
          aria-label="分类"
          aria-pressed={filtering}
          onClick={onCategoryClick}
        >
          <IconGrid />
        </button>
      </div>

      {/* 模式切换提示：整窗中央（播放页就是播放窗口中央），1.4s 自动隐去 */}
      <ModeToast mode={modeToast} className="shell-mode-toast" />

      <main className="main">{children}</main>
    </div>
  );
}
