import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "../router";
import { useToast } from "../components/Toast";
import {
  DEFAULT_SETTINGS,
  GRID_COLS_KEY,
  SETTINGS_KEY,
  applyTheme,
  loadGridCols,
  loadSettings,
  saveGridCols,
  saveSettings,
  type FlowSettings,
  type GridCols,
} from "../state/settings";
import { notifyAdultChanged } from "../state/sources";
import {
  clearRuntimeCaches,
  listBreakerRows,
  type BreakerRow,
} from "../data";

/**
 * 设置页（docs §「设置」五组）：外观与播放 / 源与风险 / 网络 / 存储 / 关于。
 *  - 每组 = 一行标题 + 一行控件；改动**即时生效并持久化**（`flow.settings`；
 *    每行卡片数仍写既有键 `flow.gridCols`，分类页启动时读它）。
 *  - 主题写 `<html data-theme>`；成人开关改 `gray` 源在首页的可见性；
 *    数据源档位默认 fixture（runtime 未接入前请保持 fixture）。
 *  - 网络：本地媒体代理开关属 src-tauri，此处只展示、置灰；诊断按钮读 `proxy_info`。
 *  - 存储：按 localStorage 各键大小汇总；清空需二次确认，`flow.settings` 默认保留。
 */

const STARTUPS: { value: "/" | "/search" | "/category" | "/library"; label: string }[] = [
  { value: "/", label: "首页" },
  { value: "/search", label: "搜索" },
  { value: "/category", label: "分类" },
  { value: "/library", label: "我的片库" },
];

const COL_OPTS: GridCols[] = ["auto", "4", "5", "6", "7", "8"];

/** 三组全局快捷键（docs §五.4：只展示、无开关；Ctrl+Q/N/H 由 Rust 壳层注册） */
const SHORTCUTS: { keys: string[]; label: string; testid: string }[] = [
  { keys: ["Ctrl", "Q"], label: "老板键：隐藏 / 恢复窗口", testid: "sc-boss" },
  { keys: ["Ctrl", "N"], label: "无痕模式：进入 / 退出", testid: "sc-incognito" },
  { keys: ["Ctrl", "H"], label: "隐藏模式：无痕下进入 / 退出", testid: "sc-hidden" },
];

/* ---------------- 通用小件 ---------------- */

function Row({
  label,
  hint,
  testid,
  children,
}: {
  label: string;
  hint?: string;
  testid?: string;
  children: ReactNode;
}) {
  return (
    <div className="set-row" data-testid={testid}>
      <div className="set-row-text">
        <span className="set-label">{label}</span>
        {hint ? <span className="set-hint">{hint}</span> : null}
      </div>
      <div className="set-ctrl">{children}</div>
    </div>
  );
}

function Chips<T extends string>({
  value,
  options,
  onChange,
  testid,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  testid: string;
}) {
  return (
    <div className="set-chips" role="group" data-testid={testid}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="chip"
          aria-pressed={value === o.value}
          data-testid={`${testid}-${o.value.replace(/\W/g, "")}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Switch({
  on,
  onToggle,
  disabled,
  label,
  testid,
}: {
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
  label: string;
  testid: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`src-switch${on ? " is-on" : ""}`}
      data-testid={testid}
      onClick={onToggle}
    >
      <span className="src-knob" aria-hidden="true" />
    </button>
  );
}

type UsageRow = { key: string; bytes: number };

function readUsage(): UsageRow[] {
  const rows: UsageRow[] = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key === null) continue;
      const val = localStorage.getItem(key) ?? "";
      rows.push({ key, bytes: new Blob([key, val]).size });
    }
  } catch {
    /* 存储不可用：空列表 */
  }
  return rows.sort((a, b) => b.bytes - a.bytes);
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

/* ---------------- 页面 ---------------- */

export default function Settings() {
  const { navigate } = useRouter();
  const { notify, node } = useToast();
  const [s, setS] = useState<FlowSettings>(() => loadSettings());
  const [cols, setCols] = useState<GridCols>(() => loadGridCols());
  const [usage, setUsage] = useState<UsageRow[]>(() => readUsage());
  const [diag, setDiag] = useState<string | null>(null);
  const [breakRows, setBreakRows] = useState<BreakerRow[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [wipeSettings, setWipeSettings] = useState(false);

  // 进页即把持久化主题落到 <html>（与 App 挂载时的兜底一致）
  useEffect(() => {
    applyTheme(s.theme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<FlowSettings>) => {
    const next = saveSettings(patch);
    // 成人开关变了 → 广播给首页 / 分类 / 搜索重算源可见性（同页即时生效，无需刷新）
    if (next.adult !== s.adult) notifyAdultChanged();
    setS(next);
  };

  /** 网络诊断：读宿主 proxy_info（浏览器预览下不可用 → 如实报未就绪） */
  const runDiag = async () => {
    setDiag("诊断中…");
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const info = await invoke<{ port: number; token: string }>("proxy_info");
      setDiag(
        `本地代理就绪：127.0.0.1:${info.port} · token ${info.token.slice(0, 8)}…（已就绪）`,
      );
    } catch (e) {
      setDiag(
        `本地代理未就绪（浏览器预览无宿主）：${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  /** 熔断快照：按 peer × 能力列出（fixture 档恒为空） */
  const refreshBreakers = async () => {
    try {
      setBreakRows(await listBreakerRows());
    } catch {
      setBreakRows([]);
    }
  };
  useEffect(() => {
    void refreshBreakers();
  }, []);

  /** 清空熔断与缓存后立刻重读（重建单例 → 所有计数归零） */
  const clearAndRefresh = async () => {
    try {
      await clearRuntimeCaches();
    } finally {
      await refreshBreakers();
    }
  };

  const doClear = () => {
    const kept: string[] = [];
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k !== null) keys.push(k);
      }
      for (const k of keys) {
        if (k === SETTINGS_KEY && !wipeSettings) {
          kept.push(k);
          continue;
        }
        localStorage.removeItem(k);
      }
    } catch {
      /* 存储不可用：忽略 */
    }
    // 连 flow.settings 一起清 ⇒ 成人开关回落默认关，同样要广播（只保留时开关值不变，不用）
    if (wipeSettings && s.adult) notifyAdultChanged();
    setUsage(readUsage());
    setConfirming(false);
    notify(
      wipeSettings
        ? "已清空全部本地数据（含 flow.settings，设置回落默认）"
        : `已清空本地数据，保留 flow.settings（${kept.length} 键）`,
    );
  };

  return (
    <div className="page page-settings" data-testid="page-settings">
      <h1 className="page-title">设置</h1>
      <p className="page-note">
        改动即时生效并持久化：flow.settings（每行卡片数另存 {GRID_COLS_KEY}）
      </p>

      {/* 1. 外观与播放 */}
      <section className="set-group" data-testid="set-appearance">
        <h2 className="set-h">外观与播放</h2>
        <Row
          label="启动后打开"
          hint="下次启动生效；本页改动不跳转"
          testid="set-startup"
        >
          <Chips
            value={s.startup}
            options={STARTUPS}
            onChange={(v) => update({ startup: v })}
            testid="set-startup"
          />
        </Row>
        <Row label="首页自动播放" hint="有真实媒体时进入即播；演示态不自动播" testid="set-autoplay">
          <Switch
            on={s.autoplay}
            label="首页自动播放"
            testid="set-autoplay-switch"
            onToggle={() => update({ autoplay: !s.autoplay })}
          />
        </Row>
        <Row
          label="默认倍速记忆"
          hint="记住上次倍速档位，下次进入恢复"
          testid="set-ratememory"
        >
          <Switch
            on={s.rateMemory}
            label="默认倍速记忆"
            testid="set-ratememory-switch"
            onToggle={() => update({ rateMemory: !s.rateMemory })}
          />
        </Row>
        <Row label="每行卡片数" hint="auto = 断点自适应；分类/搜索网格与横滑预览共用" testid="set-gridcols">
          <Chips
            value={cols}
            options={COL_OPTS.map((c) => ({ value: c, label: c }))}
            onChange={(v) => {
              setCols(v);
              saveGridCols(v);
            }}
            testid="set-gridcols"
          />
        </Row>
        <Row label="主题" hint="写 <html data-theme>，全站即时换肤" testid="set-theme">
          <Chips
            value={s.theme}
            options={[
              { value: "dark", label: "暗色" },
              { value: "light", label: "浅色" },
            ]}
            onChange={(v) => {
              applyTheme(v);
              update({ theme: v });
            }}
            testid="set-theme"
          />
        </Row>
      </section>

      {/* 2. 源与风险 */}
      <section className="set-group" data-testid="set-sources">
        <h2 className="set-h">源与风险</h2>
        <Row
          label="成人内容"
          hint="关 ⇒ 首页源集合不含 gray 源（默认关，PRD 十三）"
          testid="set-adult"
        >
          <Switch
            on={s.adult}
            label="成人内容"
            testid="set-adult-switch"
            onToggle={() => update({ adult: !s.adult })}
          />
        </Row>
        <Row
          label="数据源"
          hint="fixture = 内置夹具；runtime = @ppp/runtime + 自造 L0 夹具 e2e-src/l0-demo.json（M2b 已接入，切换后刷新生效）"
          testid="set-datasource"
        >
          <Chips
            value={s.dataSource}
            options={[
              { value: "fixture", label: "fixture" },
              { value: "runtime", label: "runtime" },
            ]}
            onChange={(v) => {
              if (v === s.dataSource) return;
              update({ dataSource: v });
              // 分档在模块加载时定：落盘后刷新页面，新档立即生效（M2b）
              window.location.reload();
            }}
            testid="set-datasource"
          />
        </Row>
      </section>

      {/* 3. 网络 */}
      <section className="set-group" data-testid="set-network">
        <h2 className="set-h">网络</h2>
        <Row
          label="本地媒体代理"
          hint="实际开关属 src-tauri 壳层，此处仅展示状态，不可切换"
          testid="set-proxy"
        >
          <Switch
            on={false}
            disabled
            label="本地媒体代理（src-tauri 管辖）"
            testid="set-proxy-switch"
            onToggle={() => undefined}
          />
        </Row>
        <Row label="网络诊断" hint="读 proxy_info：端口 / token 是否就绪" testid="set-diag">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="set-diag-btn"
            onClick={() => void runDiag()}
          >
            诊断
          </button>
        </Row>
        {diag ? (
          <p className="set-diag" data-testid="set-diag-result" role="status">
            {diag}
          </p>
        ) : null}

        <Row
          label="熔断状态"
          hint="按 peer × 能力；闭合=正常，打开=冷却中"
          testid="set-breaker"
        >
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="set-breaker-refresh"
            onClick={() => void refreshBreakers()}
          >
            刷新
          </button>
        </Row>
        {breakRows.length > 0 ? (
          <ul className="set-breakers" data-testid="set-breaker-list">
            {breakRows.map((r) => (
              <li
                key={`${r.peerId}:${r.capability}`}
                data-testid={`set-breaker-${r.peerId}-${r.capability}`}
              >
                <span className="set-breaker-id">
                  {r.peerId} · {r.capability}
                </span>
                <span className={`set-breaker-state is-${r.state}`}>
                  {r.state === "open"
                    ? "打开（冷却中）"
                    : r.state === "half-open"
                      ? "半开（试探中）"
                      : "闭合"}
                  {` · 失败 ${r.failures}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="set-diag" data-testid="set-breaker-empty">
            暂无熔断记录（还没有发生过连续失败）
          </p>
        )}
        <Row
          label="清空熔断与缓存"
          hint="重建 runtime 单例；已导入的源会重新注册"
          testid="set-breaker-clear"
        >
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="set-breaker-clear-btn"
            onClick={() => void clearAndRefresh()}
          >
            清空
          </button>
        </Row>
      </section>

      {/* 4. 存储 */}
      <section className="set-group" data-testid="set-storage">
        <h2 className="set-h">存储</h2>
        <div className="set-usage" data-testid="set-usage">
          <div className="set-usage-head">
            <span>本地数据占用</span>
            <span data-testid="set-usage-total">
              {usage.length} 键 ·{" "}
              {fmtBytes(usage.reduce((n, r) => n + r.bytes, 0))}
            </span>
          </div>
          <ul className="set-usage-list">
            {usage.map((r) => (
              <li key={r.key} className="set-usage-row" data-testid={`set-usage-${r.key}`}>
                <span className="set-usage-key">{r.key}</span>
                <span className="set-usage-bytes">{fmtBytes(r.bytes)}</span>
              </li>
            ))}
          </ul>
        </div>
        <Row
          label="清空本地数据"
          hint="二次确认；flow.settings 默认保留，除非明确勾选一并清除"
          testid="set-clear"
        >
          {confirming ? (
            <span className="set-confirm">
              <label className="set-confirm-check">
                <input
                  type="checkbox"
                  checked={wipeSettings}
                  data-testid="set-clear-wipe-settings"
                  onChange={(e) => setWipeSettings(e.target.checked)}
                />
                含 flow.settings
              </label>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="set-clear-confirm"
                onClick={doClear}
              >
                确认清空
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="set-clear-cancel"
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="set-clear-ask"
              onClick={() => setConfirming(true)}
            >
              清空…
            </button>
          )}
        </Row>
      </section>

      {/* 5. 快捷键（只展示，无开关 —— 隐藏模式的前提） */}
      <section className="set-group" data-testid="set-shortcuts">
        <h2 className="set-h">快捷键</h2>
        <div className="set-shortcuts" data-testid="set-shortcuts-list">
          {SHORTCUTS.map((s) => (
            <div
              key={s.testid}
              className="set-shortcut"
              data-testid={s.testid}
            >
              <span className="set-shortcut-label">{s.label}</span>
              <span className="set-shortcut-keys">
                {s.keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
        <p className="set-hint">固定生效，不提供关闭开关（隐藏模式的前提）</p>
      </section>

      {/* 6. 关于 */}
      <section className="set-group" data-testid="set-about">
        <h2 className="set-h">关于</h2>
        <dl className="set-about">
          <div className="set-about-row">
            <dt>版本</dt>
            <dd data-testid="set-version">0.1.0</dd>
          </div>
          <div className="set-about-row">
            <dt>名称</dt>
            <dd data-testid="set-name">LunaBox · 流播</dd>
          </div>
          <div className="set-about-row">
            <dt>协议</dt>
            <dd data-testid="set-protocol">PPP v0.2</dd>
          </div>
          <div className="set-about-row">
            <dt>许可证</dt>
            <dd data-testid="set-license">
              <a href="LICENSE" target="_blank" rel="noreferrer">
                CC BY-NC-SA 4.0（LICENSE 文本）
              </a>
            </dd>
          </div>
        </dl>
        <p className="set-hint">
          全部设置存 localStorage · {GRID_COLS_KEY} 单列；未改动时即为上表默认值
        </p>
      </section>

      <button
        type="button"
        className="btn btn-ghost btn-sm set-reset"
        data-testid="set-reset"
        onClick={() => {
          setS(saveSettings(DEFAULT_SETTINGS));
          saveGridCols("auto");
          setCols("auto");
          applyTheme(DEFAULT_SETTINGS.theme);
          navigate("/");
          notify("已恢复默认设置并回首页");
        }}
      >
        恢复默认设置并回首页
      </button>

      {node}
    </div>
  );
}
