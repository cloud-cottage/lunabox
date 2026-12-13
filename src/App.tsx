// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { RouterProvider, useRouter } from "./router";
import CategoryOverlay from "./components/CategoryOverlay";
import PageLayerHost from "./components/PageLayerHost";
import Shell from "./components/Shell";
import HomePage from "./pages/Home";
import Play from "./pages/Play";
import SourcesPage, { PreviewModal } from "./pages/Sources";
import SettingsPage from "./pages/Settings";
import { applyStoredTheme, loadSettings, type StartupPage } from "./state/settings";
import { ensureSeeded, loadSources } from "./state/sources";
import { ensureFirstRunDemo } from "./state/first-run";
import { requestAdultConsent } from "./state/adult";
import { setImportFocus } from "./state/importFocus";
import { isCategoryOverlayOpen, setCategoryOverlay } from "./state/overlay";
import { closePageLayer, getPageLayer } from "./state/pageLayer";
import { toggleAppFullscreen } from "./state/fullscreen";
import { backToPlayerTarget, getLastPlay } from "./state/lastPlay";
import { isSourceVisible } from "./state/sources";
import { appLog } from "./state/appLog";
import AdultConsentHost from "./components/AdultConsent";
import FirstRunNoticeHost from "./components/FirstRunNotice";
import { FIXTURES } from "./flags";
import { getRuntime } from "./data";
import { useToast } from "./components/Toast";
import { setDeepLinkHandler } from "./deeplink-bus";
import {
  HASH_MISMATCH_TITLE,
  handleDeepLink,
  hashHead12,
  hostOf,
  installPlan,
  isPreviewable,
  parseDeepLink,
  previewNote,
  summaryText,
  type ImportPlan,
  type ImportRow,
} from "./deeplink";

const KNOWN_ROUTES = ["/", "/play", "/sources", "/settings"];

/**
 * **上层页面**（Kevin 2026-12-09 版式）：`/sources` `/settings` 是 home 的上层页面 ——
 * 在 home 已经为播放器让出 52px（`--left-gutter`）的基础上，**再让同样的 52px**，
 * 于是左侧露出：0–52 play、52–104 home；本层从 104 起、背景半透明 + 毛玻璃，
 * 下层内容透出来（逻辑与 home 覆在 play 之上完全一致）。
 *
 * 下层放的是真的 `<Home embedded />`（只读视觉：`inert` + `pointer-events:none`），
 * 不是画一张假底 —— 卡片、tab、源名都会跟着变。
 */
function StackedPage({ children }: { children: React.ReactNode }) {
  /** 有上次播放 ⇒ 最底层摆真的播放页（静音），这样「第二层让位露出的 52px」是真画面 */
  const last = getLastPlay();
  const inert = (el: HTMLElement | null) => {
    if (el) el.setAttribute("inert", "");
  };
  return (
    <div className="page-stack" data-testid="page-stack">
      {last ? (
        <div className="stack-base" aria-hidden="true" ref={inert} data-testid="stack-base">
          <Play baseUrn={last.urn} silent />
        </div>
      ) : null}
      <div className="stack-under" aria-hidden="true" ref={inert} data-testid="stack-under">
        <HomePage embedded />
      </div>
      {children}
    </div>
  );
}

/**
 * 路由表（Kevin 2026-12-09 定稿）：
 *   `/`           = **home 页面**（原分类页）；带 `?urn=` 时兼容老地址、直接进播放窗口
 *   `/play`       = **play 页面**（播放窗口）
 *   `/library` `/sources` `/settings` = 其余页面
 * 已删除：`/category`（分类页就是 home 了，旧地址一律回 `/`）、`/search`（搜索并入 home）；
 * 未知路径 → `/`（replace，不留历史垃圾）。
 */
function Routes() {
  const { path, navigate } = useRouter();
  const hasUrn = new URLSearchParams(window.location.search).has("urn");

  /**
   * **全局 ESC**（Kevin 2026-12-09）：关掉「当前最上层的那个页面」，没有页面可关时才轮到播放器
   * （播放页在 play_mode 下按 ESC = 退全屏，那条由 `Player/keymap` 处理，这里不拦）。
   *
   * 优先级（从最上层往下）：
   *   1. home 覆层（select_mode）⇒ 收回覆层，回到播放窗口；
   *   2. 子页面（`/sources` `/settings` `/library`）⇒ 回上一层（有历史就 back，否则回 home）；
   *   3. home 页（`/`）⇒ 有上次播放就回播放窗口那一条，否则什么也不做；
   *   4. play 页 ⇒ **不拦**，交给播放器（ESC = 退全屏）。
   * 命中 1~3 时 `preventDefault + stopPropagation`，避免播放器 keymap 同一按键再动作一次。
   */
  useEffect(() => {
    /** 焦点在输入框里时，单键快捷键一律不抢（打字优先） */
    const isTyping = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null;
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
    };

    const onKey = (e: KeyboardEvent) => {
      // `F` 全屏（Kevin 2026-12-09：home 页也要能全屏）；play 页的 F 归播放器
      const key = e.key.toLowerCase();
      if (key === "f" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        const playPath = path === "/play" || (path === "/" && hasUrn);
        if (playPath) return;
        e.preventDefault();
        void toggleAppFullscreen();
        return;
      }
      if (e.key !== "Escape" || e.metaKey || e.ctrlKey || e.altKey) return;
      // 有打开的弹层（分集面板 / 右键菜单 / 范围弹层 / 合并源选择 / logo 菜单 / 抽屉）
      // ⇒ ESC 先归它们（各自已有自己的处理），别在它们身上顺手关掉整页。
      /**
       * 可见性判定不能用 `offsetParent !== null`：`position: fixed` 的元素（`.pick-mask` 这类
       * 模态遮罩）offsetParent 恒为 null，会被当成「没有弹层」，于是 ESC 既关弹层又顺手把整页退掉
       * （Kevin 2026-12-09 踩到：删除确认框按 ESC，页面也一起退了）。改用 getClientRects()。
       */
      const dialog = Array.from(
        document.querySelectorAll("[role=dialog], [role=menu], .logo-menu"),
      ).find((el) => (el as HTMLElement).getClientRects().length > 0);
      if (dialog) return;

      // 第三层（源管理 / 设置，作为层打开）最先关
      if (getPageLayer()) {
        e.preventDefault();
        e.stopPropagation();
        closePageLayer();
        return;
      }
      if (isCategoryOverlayOpen()) {
        e.preventDefault();
        e.stopPropagation();
        setCategoryOverlay(false);
        return;
      }
      const onPlay = path === "/play" || (path === "/" && hasUrn);
      if (onPlay) return; // 交给播放器：ESC = 退全屏

      e.preventDefault();
      e.stopPropagation();
      if (path === "/") {
        if (getLastPlay()) navigate(backToPlayerTarget(getLastPlay(), isSourceVisible));
        return;
      }
      // 子页面：能回退就回退（保留来路），否则回 home
      if (window.history.length > 1) window.history.back();
      else navigate("/");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [path, navigate, hasUrn]);

  useEffect(() => {
    // 旧地址兜底（Kevin 2026-12-09）：`/library` 已拆进 home 的 tab，落到收藏分栏
    if (path === "/library") {
      navigate("/?tab=fav", { replace: true });
      return;
    }
    if (!KNOWN_ROUTES.includes(path)) {
      navigate("/", { replace: true });
    }
  }, [path, navigate]);

  // 启动落点（flow.settings.startup，默认 home `/`）：只在**冷启动的首页**生效一次，
  // 之后用户自己点去哪就是哪；带 `?urn=` 的 `/` 永远当播放窗口（深链/点卡片落点）。
  const bootRef = useRef(false);
  const startupRef = useRef<StartupPage | null>(null);
  useEffect(() => {
    if (!bootRef.current) {
      bootRef.current = true;
      applyStoredTheme();
    }
    if (startupRef.current === null) startupRef.current = loadSettings().startup;
    if (path !== "/") return;
    if (new URLSearchParams(window.location.search).has("urn")) return;
    if (startupRef.current === "/") return;
    navigate(startupRef.current, { replace: true });
  }, [path, navigate]);

  switch (path) {
    case "/":
      // 老地址兼容：`/?urn=…` 仍是播放窗口；裸 `/` 是 home
      return hasUrn ? <Play /> : <HomePage />;
    case "/play":
      return <Play />;
    case "/sources":
      return (
        <StackedPage>
          <SourcesPage />
        </StackedPage>
      );
    case "/settings":
      return (
        <StackedPage>
          <SettingsPage />
        </StackedPage>
      );
    default:
      return null;
  }
}

/** `getCurrent()` 与 `onOpenUrl()` 可能把同一条 URL 送两次的窗口（ms） */
const DEDUPE_MS = 3000;

/**
 * 深链桥（docs/深链协议ppp.md §四）：
 *  - 冷启动：`getCurrent()` 只取一次，取到即不再读 `current`；
 *  - 热唤起：`onOpenUrl(cb)` 持续监听；
 *  - 两条路都进 `handleDeepLink`（同一入口）：拒绝分级 toast、导入弹预览。
 * 挂在 RouterProvider 内是为了拿 `navigate`；预览弹层与 toast 渲染在 Shell 之外。
 */
function DeepLinkBridge() {
  const { navigate } = useRouter();
  const { notify, node } = useToast();
  /**
   * 预览草稿：`idx` = 计划中可预览行的下标（正常行 + 可显式覆盖的哈希不一致行），
   * `checked` / `overridden` 与 `idx` 一一对应；`overridden` **默认全 false = 默认阻断**。
   */
  const [draft, setDraft] = useState<{
    plan: ImportPlan;
    idx: number[];
    checked: boolean[];
    overridden: boolean[];
  } | null>(null);

  const openPreview = useCallback(
    (plan: ImportPlan) => {
      const okRows = plan.rows.filter((r) => r.ok);
      // `failRows` 含哈希不一致行：只要有一条不符就不再一键装，必须进预览让用户逐条决定
      const failRows = plan.rows.filter((r) => !r.ok);
      // 一键式（Kevin 要求）：单个源且抓取干净（无失败、无哈希不符）→ 直接装，不再让用户点第二下。
      if (okRows.length === 1 && failRows.length === 0) {
        return (async () => {
          const summary = await installPlan({ origin: plan.origin, rows: okRows });
          notify(summaryText(summary));
          // 成功或有重复都要让用户看见落点：重复时那一行本来就在，跳过去并高亮即可自证
          // （Kevin 2026-12-09：只因重复而"没反应"最容易被读成导入失败）
          if (summary.ok > 0 || summary.duplicate > 0) {
            setImportFocus(summary.okIds[0] ?? summary.dupIds[0] ?? null);
            navigate("/sources");
          }
        })();
      }
      const idx = plan.rows
        .map((row, i) => (isPreviewable(row) ? i : -1))
        .filter((i) => i >= 0);
      setDraft({
        plan,
        idx,
        checked: idx.map((i) => plan.rows[i].ok),
        overridden: idx.map(() => false),
      });
    },
    [notify, navigate],
  );

  useEffect(() => {
    let alive = true;
    let consumedCurrent = false;
    const recent = { url: "", at: 0 };

    const run = async (urls: string[]) => {
      for (const url of urls) {
        if (!alive) return;
        const now = Date.now();
        // 冷启动可能被 getCurrent() 与 onOpenUrl() 各送一次：同一条 3s 内只处理一次
        if (url === recent.url && now - recent.at < DEDUPE_MS) continue;
        recent.url = url;
        recent.at = now;
        /**
         * **固定弹出落点 = 源管理页**（Kevin 2026-12-09）：导入类 ppp 链接一到，
         * 先把画面切到 `/sources` —— 用户点链接后的第一眼就是「装到哪了」，
         * 而不是原地停着不知道发生了什么（取数/校验期间也在这页等着）。
         * 播放入口（`ppp://b/…` 条目）不这么切：它的落点本来就是播放窗口。
         */
        try {
          const parsed = parseDeepLink(url);
          if (parsed.ok && parsed.kind === "import") {
            appLog("deep-link → /sources（导入类链接，落源管理页）");
            navigate("/sources");
          }
        } catch {
          /* 解析失败交给 handleDeepLink 统一报错 */
        }
        try {
          await handleDeepLink(url, {
            notify,
            navigate,
            openPreview,
            // 触发点 ①：`ppp://x/…` 撞上未同意 ⇒ 弹用时同意框（确认才继续抓取 / 播放）
            requestAdultConsent,
          });
        } catch (err) {
          try {
            console.warn("[deeplink] 处理失败", err);
          } catch {
            /* 无 console */
          }
        }
      }
    };

    // Sources 页手工输入 ppp:// 时复用同一条管线（解析 → 抓取 → 一键装 / 预览确认）
    setDeepLinkHandler(async (raw) => {
      await run([raw]);
    });

    getCurrent()
      .then((urls) => {
        if (!alive || consumedCurrent || !urls || urls.length === 0) return;
        consumedCurrent = true; // 只取一次：取到即忽略后续
        void run(urls);
      })
      .catch(() => {
        /* 浏览器预览 / 无宿主：只剩热唤起路径 */
      });

    let unlisten: (() => void) | null = null;
    onOpenUrl((urls) => {
      if (alive) void run(urls);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {
        /* 非 Tauri 环境静默降级 */
      });

    return () => {
      alive = false;
      setDeepLinkHandler(null);
      try {
        unlisten?.();
      } catch {
        /* 已卸载 */
      }
    };
  }, [notify, navigate, openPreview]);

  /**
   * 确认导入：勾选的正常行 + **显式覆盖**的哈希不一致行进安装队列；
   * 未覆盖的阻断行与抓取期失败行仍进汇总（按失败计），**不装、不落盘**（D-8 同口径）。
   */
  const confirmImport = async () => {
    if (!draft) return;
    const chosen = new Set<number>();
    const overridden = new Set<number>();
    draft.idx.forEach((rowIdx, k) => {
      if (draft.checked[k]) chosen.add(rowIdx);
      if (draft.overridden[k]) {
        chosen.add(rowIdx);
        overridden.add(rowIdx);
      }
    });
    const rows: ImportRow[] = [];
    draft.plan.rows.forEach((row, i) => {
      if (chosen.has(i)) {
        rows.push(overridden.has(i) ? { ...row, override: true } : row);
      } else if (!row.ok) {
        rows.push(row); // 未覆盖的阻断行 / 失败行：进汇总按失败计，绝不静默装
      }
      // 未勾选的正常行：既不装也不计（与既有口径一致）
    });
    if (rows.length === 0) {
      setDraft(null);
      notify("未选择任何条目，未导入");
      return;
    }
    const plan: ImportPlan = { origin: draft.plan.origin, rows };
    setDraft(null);
    const summary = await installPlan(plan);
    notify(summaryText(summary));
    if (summary.ok > 0 || summary.duplicate > 0) {
      setImportFocus(summary.okIds[0] ?? summary.dupIds[0] ?? null);
      navigate("/sources");
    }
  };

  /** 取消：一行都不装（D-5：`flow.sources` / `flow.hppSources` 前后一致） */
  const cancelImport = useCallback(() => {
    setDraft(null);
    notify("已取消导入，未安装任何源");
  }, [notify]);

  return (
    <>
      {node}
      {draft ? (
        <PreviewModal
          preview={{
            origin: draft.plan.origin,
            entries: draft.idx.map((i) => draft.plan.rows[i].entry!),
            checked: draft.checked,
            notes: draft.idx.map((i) => previewNote(draft.plan.rows[i])),
            adultNote: (() => {
              const hosts = Array.from(
                new Set(
                  draft.plan.rows
                    .filter((r) => r.adult)
                    .map((r) => hostOf(r.url)),
                ),
              );
              return hosts.length > 0
                ? `成人内容 · 来源 ${hosts.join("、")}`
                : undefined;
            })(),
            warnings: draft.idx.map((rowIdx, k) => {
              const m = draft.plan.rows[rowIdx].hashMismatch;
              if (!m) return null;
              const heads = hashHead12(m);
              return {
                title: HASH_MISMATCH_TITLE,
                declared: heads.declared,
                actual: heads.actual,
                overridden: draft.overridden[k],
              };
            }),
            onOverride: (k) =>
              setDraft((d) =>
                d
                  ? {
                      ...d,
                      overridden: d.overridden.map((v, j) =>
                        j === k ? !v : v,
                      ),
                    }
                  : d,
              ),
          }}
          list={loadSources()}
          onCheck={(index) =>
            setDraft((d) =>
              d
                ? {
                    ...d,
                    checked: d.checked.map((c, j) => (j === index ? !c : c)),
                  }
                : d,
            )
          }
          onClose={cancelImport}
          onConfirm={() => void confirmImport()}
        />
      ) : null}
    </>
  );
}

export default function App() {
  // 生产档（FIXTURES=false）启动即清理历史遗留的演示源条目（只动 demo:true，
  // 用户真实导入的源一字不动）；QA 档不在这儿 seed —— seed 仍只发生在首次进源管理，
  // 与开关引入前逐字一致。清理必须早于下面的 runtime 预热，否则恢复会读到脏注册表。
  useEffect(() => {
    if (!FIXTURES) ensureSeeded();
  }, []);
  // 首次启动：写入演示源（按 origin 去重）并弹一次版权告知弹窗 ——
  // 只在浏览器环境跑（Tauri / SSR / 单测的 node 环境没有 localStorage 语义）。
  // manifest 404 不影响这里：条目只标 verify:"pending"，全程无网络请求。
  useEffect(() => {
    if (typeof window !== "undefined") ensureFirstRunDemo();
  }, []);
  // 启动即预热 runtime：导入的源（含"文档缺失时自愈"）在首屏查询前注册好，
  // 否则第一次渲染会闪一下"没有内容"。
  useEffect(() => {
    void getRuntime();
  }, []);

  return (
    <RouterProvider>
      <Shell>
        <Routes />
        {/* 分类覆层（Kevin 2026-12-09）：盖在播放窗口上，播放器缩成 PiP 继续播 */}
        <CategoryOverlay />
        <PageLayerHost />
      </Shell>
      {/* 用时同意对话框：深链（触发点 ①）与片库播放（触发点 ②）共用的全局单例 */}
      <AdultConsentHost />
      {/* 首启版权告知（告知义务：只能二选一，无遮罩关闭） */}
      <FirstRunNoticeHost />
      <DeepLinkBridge />
    </RouterProvider>
  );
}
