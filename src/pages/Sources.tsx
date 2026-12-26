// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useCallback, useEffect, useRef, useState } from "react";
import { ensureRuntimeVisible, parseDeepLink } from "../deeplink";
import { forgetHppSource, forgetL0Source, getDataSource, setDataSource } from "../data";
import { hasDeepLinkHandler, runDeepLink } from "../deeplink-bus";
import PageTopBar from "../components/PageTopBar";
import ConfirmDialog from "../components/ConfirmDialog";
import {
  registerHppPeer,
  setPeerEnabled,
  type HppSourceInfo,
} from "../data";
import {
  IMPORT_ERR_TEXT,
  buildManifest,
  adultVisible,
  ensureSeeded,
  isAdultSource,
  loadSources,
  parseManifest,
  removeSource,
  setSourceEnabled,
  subscribeSources,
  upsertSource,
  validateHttpsUrl,
  type ImportErr,
  type SourceEntry,
} from "../state/sources";
import { FIXTURES } from "../flags";
import { subscribeMode } from "../state/mode";
import { useToast } from "../components/Toast";
import { subscribeImportFocus, takeImportFocus } from "../state/importFocus";
import { classifyScanned, isMobileLike, runScan, type ScanResult } from "../scan";
import {
  IconChevronDown,
  IconClose,
  IconDownload,
  IconQrCodeScanner,
  IconTrash,
  IconUpload,
} from "../icons";

/**
 * 源管理（docs §2.2「源管理」= 导航里的插件位）：
 *  - 已导入源列表：名称 / 版本 / 来源（本地路径或 URL）/ 档次标签（L0 静态 | L1 脚本）/
 *    风险标记（gray ⇒ 成人内容）/ 启用开关 / 删除（二次确认，留墓碑不清收藏历史）/
 *    详情展开（能力清单 + 校验状态）；
 *  - 导入三通道（UI 层，真加载由 Runtime 后接）：① 清单 URL 或 JSON 粘贴 → 预览弹层（默认全选）→
 *    确认导入；② 脚本 URL 单源导入；③ 本地文件（.json / .js）；
 *    每个通道的错误分类提示：URL 不合法 / 非 https / 解析失败（另附获取失败与文件类型）；
 *  - 导出：当前源列表 → blob 下载 `lunabox-sources.json`，内容可被本页导入通道重新解析；
 *  - 所有写操作都经 useToast 给可见反馈，不静默。
 */

/** 错误分类 → 界面文案（三类必有：URL 不合法 / 非 https / 解析失败） */
const ERR_LABEL: Record<ImportErr | "fetch-failed" | "bad-file", string> = {
  "invalid-url": IMPORT_ERR_TEXT["invalid-url"],
  "not-https": IMPORT_ERR_TEXT["not-https"],
  "parse-failed": IMPORT_ERR_TEXT["parse-failed"],
  "fetch-failed": "获取失败",
  "bad-file": "文件类型不支持",
};

type ErrCode = keyof typeof ERR_LABEL;

type ErrState = { channel: "manifest" | "script" | "file"; code: ErrCode; text: string };

/**
 * 列表读取：QA 档（FIXTURES=true）先 `ensureSeeded()` —— 内置演示源首次进本页时并入注册表，
 * 与开关引入前逐字一致；生产档**不 seed**，只读用户自己的源（`ensureSeeded()` 在生产档
 * 另有「清掉历史遗留 demo:true 条目」的职责，返回值是空种子集，不能当列表用）。
 */
function readList(): SourceEntry[] {
  // 成人源（`ppp://x/` 导入 / 旧 gray）默认不可见
  const adult = adultVisible();
  return (FIXTURES ? ensureSeeded() : loadSources()).filter(
    (s) => !s.deleted && isAdultSource(s) === adult,
  );
}

/** 预览里一条「哈希与发布时不一致」的行：默认阻断，只有显式覆盖才进安装队列 */
export type PreviewWarning = {
  /** 固定标题：`内容与发布时不一致` */
  title: string;
  /** 声明哈希前 12 位 */
  declared: string;
  /** 实测哈希前 12 位 */
  actual: string;
  /** 用户是否已点「仍要导入（不建议）」（缺省 false = 阻断） */
  overridden: boolean;
};

export type PreviewState = {
  origin: string;
  entries: SourceEntry[];
  checked: boolean[];
  /**
   * 每行的补充说明（深链 `ppp://add?src=…` 导入用）：条目数 + 来源域名 + 「下载并安装」警示
   * + 可变引用提示。通道 ① / ③ 不传（`e.description` 已够），字段可选故不改既有行为。
   */
  notes?: (string | null)[];
  /**
   * 逐行警告（深链哈希不一致用）：有值的行**不能靠勾选导入**（勾选框禁用），
   * 必须点行内「仍要导入（不建议）」显式覆盖；缺省 = 既有通道，行为一字不变。
   */
  warnings?: (PreviewWarning | null)[];
  /** 显式覆盖开关（下标与 `entries` 对齐） */
  onOverride?: (index: number) => void;
  /**
   * 成人内容首行警示（`ppp://x/` 导入专用）：`成人内容 · 来源 <域名>`。
   * 缺省（通道 ① / ③）不渲染，行为一字不变。
   */
  adultNote?: string;
};

function tierText(s: SourceEntry): string {
  return s.tier === "L1" ? "L1 脚本" : "L0 静态";
}

function verifyText(s: SourceEntry): string {
  return s.verify === "ok"
    ? "校验通过"
    : s.verify === "pending"
      ? "待 Runtime 加载校验"
      : "校验未通过";
}

/* ---------------- 导入预览弹层（通道 ① / ③ / ppp:// 深链 共用） ---------------- */

export function PreviewModal({
  preview,
  list,
  onCheck,
  onClose,
  onConfirm,
}: {
  preview: PreviewState;
  list: SourceEntry[];
  onCheck: (index: number) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const overriddenCount = (preview.warnings ?? []).filter(
    (w) => w?.overridden,
  ).length;
  const selected = preview.checked.filter(Boolean).length + overriddenCount;
  return (
    <div
      className="pick-mask"
      role="dialog"
      aria-modal="true"
      aria-label="导入预览"
      data-testid="import-preview"
    >
      <div className="pick-panel src-preview">
        <header className="pick-head">
          <div>
            <h2 className="pick-title">导入预览</h2>
            <p className="pick-sub" data-testid="preview-origin">
              {preview.origin} · {preview.entries.length} 条
            </p>
          </div>
          <button
            type="button"
            className="pick-close"
            data-testid="preview-close"
            aria-label="关闭预览"
            onClick={onClose}
          >
            <IconClose />
          </button>
        </header>

        {preview.adultNote ? (
          <p
            className="src-preview-adult"
            data-testid="preview-adult"
            role="alert"
          >
            {preview.adultNote}
          </p>
        ) : null}

        <ul className="src-preview-list">
          {preview.entries.map((e, i) => {
            const imported = list.some(
              (s) => s.peerId === e.peerId && !s.deleted,
            );
            return (
              <li
                className="src-preview-item"
                key={e.peerId}
                data-testid={`preview-item-${i}`}
              >
                <label className="src-preview-row">
                  <input
                    type="checkbox"
                    className="src-check"
                    data-testid={`preview-check-${i}`}
                    checked={preview.checked[i] ?? false}
                    disabled={!!preview.warnings?.[i]}
                    onChange={() => onCheck(i)}
                  />
                  <span className="src-preview-main">
                    <span className="src-preview-name">
                      {e.name}
                      <span className="src-tag" data-testid={`preview-imported-${i}`}>
                        {imported ? "已导入" : "未导入"}
                      </span>
                    </span>
                    <span className="src-preview-meta" data-testid={`preview-meta-${i}`}>
                      v{e.version} · {tierText(e)} · {e.origin}
                    </span>
                    <span className="src-preview-desc">
                      {e.description || "（无简介）"}
                      {preview.notes?.[i] ? (
                        <>
                          {" · "}
                          <span data-testid={`preview-note-${i}`}>
                            {preview.notes[i]}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                </label>
                {preview.warnings?.[i] ? (
                  <div
                    className="src-preview-warn"
                    data-testid={`preview-warn-${i}`}
                  >
                    <span
                      className="src-preview-warn-t"
                      data-testid={`preview-warn-title-${i}`}
                    >
                      {preview.warnings[i]!.title}
                    </span>
                    <span
                      className="src-preview-warn-h"
                      data-testid={`preview-warn-hash-${i}`}
                    >
                      声明 {preview.warnings[i]!.declared}… vs 实测{" "}
                      {preview.warnings[i]!.actual}…
                    </span>
                    {preview.warnings[i]!.overridden ? (
                      <span
                        className="src-preview-warn-state"
                        data-testid={`preview-overridden-${i}`}
                      >
                        已显式覆盖，将随本次导入（不建议）
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid={`preview-override-${i}`}
                        onClick={() => preview.onOverride?.(i)}
                      >
                        仍要导入（不建议）
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>

        <div className="scope-foot">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="preview-cancel"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="preview-confirm"
            onClick={onConfirm}
          >
            导入所选（{selected}）
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 单个源行 ---------------- */

function SourceRow({
  s,
  i,
  expanded,
  focused = false,
  onToggle,
  onAskDelete,
  onExpand,
}: {
  s: SourceEntry;
  i: number;
  expanded: boolean;
  /** 刚装/判定重复的那一行：短暂高亮（导入后"看得见"的落点） */
  focused?: boolean;
  onToggle: (next: boolean) => void;
  /** 打开二次确认模态框（Kevin 2026-12-09：不再用行内两枚钮） */
  onAskDelete: () => void;
  onExpand: () => void;
}) {
  const longVerify = verifyText(s);
  return (
    <li
      className={`src-row${s.mature ? " is-mature" : ""}${
        focused ? " is-focused" : ""
      }`}
      data-testid={`src-row-${i}`}
      data-peer={s.peerId}
      data-focused={focused ? "1" : "0"}
      data-enabled={s.enabled ? "1" : "0"}
      data-mature={s.mature ? "1" : "0"}
    >
      <div className="src-main">
        <div className="src-id">
          <span className="src-name" data-testid={`src-name-${i}`}>
            {s.name}
          </span>
          <span className="src-ver" data-testid={`src-ver-${i}`}>
            v{s.version}
          </span>
        </div>
        <p className="src-meta" data-testid={`src-meta-${i}`}>
          <span className="src-k">来源 </span>
          <span className="src-origin">{s.origin}</span>
          <span className="src-tag src-tier" data-testid={`src-tier-${i}`}>
            {tierText(s)}
          </span>
          {s.mature ? (
            <span
              className="src-tag src-mature"
              data-testid={`src-mature-${i}`}
              title="成人内容源：导入时已提示并确认；默认不显示"
            >
              成人
            </span>
          ) : null}
          <span
            className={`src-tag src-risk is-${s.risk}`}
            data-testid={`src-risk-${i}`}
          >
            {s.risk === "gray" ? "成人内容" : "安全"}
          </span>
          <span
            className={`src-tag src-verify is-${s.verify}`}
            data-testid={`src-verify-${i}`}
          >
            {longVerify}
          </span>
        </p>
        <p className="src-desc">{s.description}</p>
      </div>

      <div className="src-ops">
        <button
          type="button"
          role="switch"
          aria-checked={s.enabled}
          aria-label={`${s.enabled ? "停用" : "启用"} ${s.name}`}
          className={`src-switch${s.enabled ? " is-on" : ""}`}
          data-testid={`src-switch-${i}`}
          onClick={() => onToggle(!s.enabled)}
        >
          <span className="src-knob" aria-hidden="true" />
        </button>
        <span className="src-state" data-testid={`src-state-${i}`}>
          {s.enabled ? "已启用" : "已停用"}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid={`src-detail-${i}`}
          aria-expanded={expanded}
          onClick={onExpand}
        >
          <IconChevronDown
            className={`btn-icon${expanded ? " is-up" : ""}`}
          />
          详情
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid={`src-del-${i}`}
          onClick={onAskDelete}
        >
          <IconTrash className="btn-icon" />
          删除
        </button>
      </div>

      {expanded ? (
        <div className="src-detail-pane" data-testid={`src-detail-pane-${i}`}>
          <h3 className="src-detail-h">能力清单</h3>
          <ul className="src-caps" data-testid={`src-caps-${i}`}>
            {s.capabilities.map((c) => (
              <li key={c} className="src-tag">
                {c}
              </li>
            ))}
          </ul>
          <h3 className="src-detail-h">校验状态</h3>
          <p className="src-detail-p" data-testid={`src-verify-long-${i}`}>
            {longVerify}
            {s.verify === "ok" && s.importedAt > 0
              ? ` · 导入于 ${new Date(s.importedAt).toLocaleString("zh-CN", {
                  hour12: false,
                })}`
              : ""}
          </p>
          <p className="src-detail-p">来源：{s.origin}</p>
        </div>
      ) : null}
    </li>
  );
}

/* ---------------- 导入三通道（UI 层；真加载由 Runtime 后接） ---------------- */

function slug(text: string): string {
  return (
    text
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 48) || "source"
  );
}

function makeScriptEntry(name: string, origin: string): SourceEntry {
  return {
    peerId: `script-${slug(origin)}`,
    name,
    version: "0.0.0",
    origin,
    tier: "L1",
    risk: "safe",
    description: `脚本源「${name}」：UI 层登记，待 Runtime 加载校验`,
    capabilities: ["script", "playback"],
    verify: "pending",
    enabled: true,
    importedAt: Date.now(),
  };
}

/** 通道 ② 输入判定：含 `export const/default …` 就当插件源码（URL 里不会出现这种串） */
function looksLikePluginSource(raw: string): boolean {
  return /\bexport\s+(const|default|let|var|function|class)\b/.test(raw);
}

/**
 * 脚本地址解析：https 一律放行；http 只放行**同源**（dev server 上的
 * `/e2e-src/*.js`）；`file://` 浏览器取不到码 → 明确提示改用同源路径或粘贴源码。
 */
function resolveScriptUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; code: ErrCode; detail: string } {
  const text = raw.trim();
  if (/^file:/i.test(text)) {
    return {
      ok: false,
      code: "invalid-url",
      detail:
        "浏览器禁止从 file:// 取码：请改用同源路径（如 /e2e-src/hpp-demo.js）或直接粘贴源码",
    };
  }
  try {
    const base = typeof location !== "undefined" ? location.href : undefined;
    const url = new URL(text, base);
    if (url.protocol === "https:") return { ok: true, url: url.href };
    if (url.protocol === "http:" && base && url.origin === new URL(base).origin) {
      return { ok: true, url: url.href };
    }
    return {
      ok: false,
      code: "not-https",
      detail: `仅支持 https 或同源 http，当前为 ${url.protocol.replace(":", "")}：${text}`,
    };
  } catch {
    return {
      ok: false,
      code: "invalid-url",
      detail: `「${text.slice(0, 60)}」不是合法 URL（需含协议，或以 / 开头的同源路径）`,
    };
  }
}

/** 注册成功 → 落源注册表（peerId 用插件自己的 meta.id） */
function entryFromHpp(info: HppSourceInfo, origin: string, note: string): SourceEntry {
  return {
    ...makeScriptEntry(info.name, origin),
    peerId: info.peerId,
    version: info.version,
    risk: info.riskLevel === "gray" ? "gray" : "safe",
    description: `HPP 1.0 脚本源 · ${note} · 能力 ${info.capabilities.join(" / ")}`,
    capabilities: info.capabilities,
    verify: "ok",
    enabled: true,
    importedAt: Date.now(),
    deleted: undefined,
  };
}

function isolationNote(info: HppSourceInfo): string {
  return info.isolation === "worker" ? "Worker 隔离" : "同 realm 加载";
}

function ErrLine({ err }: { err: ErrState }) {
  return (
    <p
      className="src-err"
      data-testid={`err-${err.channel}`}
      data-code={err.code}
      role="alert"
    >
      {ERR_LABEL[err.code]}：{err.text}
    </p>
  );
}

function ImportPanel({
  list,
  notify,
  onImported,
}: {
  list: SourceEntry[];
  notify: (msg: string) => void;
  onImported: (next: SourceEntry[]) => void;
}) {
  const [manifestUrl, setManifestUrl] = useState("");
  const [scriptUrl, setScriptUrl] = useState("");
  const [err, setErr] = useState<ErrState | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const fail = (channel: ErrState["channel"], code: ErrCode, text: string) =>
    setErr({ channel, code, text });

  const openPreview = (origin: string, entries: SourceEntry[]) =>
    setPreview({ origin, entries, checked: entries.map(() => true) });

  const isJson = (text: string) =>
    text.startsWith("{") || text.startsWith("[");

  /** 通道 ①：清单 URL / ppp:// 导入地址 / 粘贴 JSON → 校验 → 预览弹层（默认全选）
   *  `override`：扫码导入写入的文本直接传进来（setManifestUrl 是异步 state，同 tick 读不到）；
   *  不传 = 读输入框 state，行为与既有「解析并预览」一字不变。 */
  const importManifest = async (override?: string) => {
    const raw = (override ?? manifestUrl).trim();
    setErr(null);
    if (!raw) {
      fail("manifest", "invalid-url", "请先粘贴清单 URL、ppp:// 导入地址，或导出的 JSON 文本");
      return;
    }

    // ppp:// 导入地址（ppp://i/<host>/<path>、ppp://<host>/<path>、旧 ppp://add?src=…）
    // 手工填写与网页一键导入走**同一套**解析，不允许两条路径行为不一致。
    let target: string;
    let origin = raw;
    let pastedJson = false;
    if (isJson(raw)) {
      target = "";
      pastedJson = true;
    } else if (/^ppp:\/\//i.test(raw)) {
      // 手工填 ppp:// 与网页一键导入走**同一条**管线（App.handleDeepLink）：
      // 解析 → 抓取 → 单源干净则直接装、否则弹预览确认。这里只做前置校验与错误回显。
      const d = parseDeepLink(raw);
      if (!d.ok) {
        fail(
          "manifest",
          "invalid-url",
          d.reason === "insecure"
            ? `ppp 地址指向不安全的目标（仅允许 https 公网地址）：${raw}`
            : `ppp 地址格式不正确：${raw}`,
        );
        return;
      }
      if (d.kind !== "import") {
        fail(
          "manifest",
          "invalid-url",
          "这是条目分享链接（ppp://<源>/<条目>），不是源导入链接",
        );
        return;
      }
      if (!hasDeepLinkHandler()) {
        fail("manifest", "invalid-url", "深链管线尚未就绪，请稍后重试");
        return;
      }
      await runDeepLink(raw);
      setManifestUrl("");
      // 深链管线自己会落盘（installPlan），这里把列表刷成最新，避免"装上了但页面看不见"
      onImported(readList());
      return;
    } else {
      const check = validateHttpsUrl(raw);
      if (!check.ok) {
        fail("manifest", check.code, check.detail);
        return;
      }
      target = check.url.toString();
    }

    let text: string;
    if (pastedJson) {
      text = raw;
      origin = "粘贴的 JSON";
    } else {
      try {
        const res = await fetch(target);
        if (!res.ok) {
          fail("manifest", "fetch-failed", `HTTP ${res.status}：${target}`);
          return;
        }
        text = await res.text();
      } catch (e) {
        fail("manifest", "fetch-failed", `${target}：${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    const parsed = parseManifest(text);
    if (!parsed.ok) {
      fail("manifest", parsed.code, parsed.detail);
      return;
    }
    openPreview(origin, parsed.entries);
  };

  const confirmImport = () => {
    if (!preview) return;
    const chosen = preview.entries.filter((_, i) => preview.checked[i]);
    if (chosen.length === 0) {
      notify("未选择任何条目，未导入");
      return;
    }
    let next: SourceEntry[] = [];
    let added = 0;
    let updated = 0;
    for (const e of chosen) {
      const existed = list.some((s) => s.peerId === e.peerId && !s.deleted);
      next = upsertSource({
        ...e,
        deleted: undefined,
        importedAt: e.importedAt || Date.now(),
      });
      if (existed) updated += 1;
      else added += 1;
    }
    setPreview(null);
    onImported(next);
    const switched = ensureRuntimeVisible();
    notify(
      `已导入 ${chosen.length} 个源（新增 ${added} · 更新 ${updated}）${
        switched ? " · 已切到「已导入源」数据档，去分类/搜索即可看到" : ""
      }`,
    );
  };

  /**
   * 通道 ②：脚本 URL / 同源相对路径 / 直接粘贴源码 → **真加载进 runtime**
   * （`registerHppPeer` → hpp-bridge loader/sandbox → `runtime.registerPeer`）。
   * 成功才落源注册表并出现在源列表；失败按错误分类提示，不登记半成品。
   */
  const importScript = async () => {
    const raw = scriptUrl.trim();
    setErr(null);
    if (!raw) {
      fail("script", "invalid-url", "请粘贴脚本 URL、同源路径或插件源码");
      return;
    }
    let text: string;
    let origin: string;
    let sourceUrl: string | undefined;
    if (looksLikePluginSource(raw)) {
      text = raw;
      origin = "粘贴的插件源码";
    } else {
      const check = resolveScriptUrl(raw);
      if (!check.ok) {
        fail("script", check.code, check.detail);
        return;
      }
      sourceUrl = check.url;
      origin = check.url;
      try {
        const res = await fetch(check.url);
        if (!res.ok) {
          fail("script", "fetch-failed", `HTTP ${res.status}：${check.url}`);
          return;
        }
        text = await res.text();
      } catch (e) {
        fail(
          "script",
          "fetch-failed",
          `${check.url}：${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
    }
    let info: HppSourceInfo;
    try {
      info = await registerHppPeer(`script-${slug(origin)}`, text, {
        url: sourceUrl,
      });
    } catch (e) {
      fail(
        "script",
        "parse-failed",
        `插件加载失败：${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    // 先落注册表（启停的唯一真相），再把 runtime 侧的开关对齐到「启用」
    const next = upsertSource(entryFromHpp(info, origin, isolationNote(info)));
    await setPeerEnabled(info.peerId, true);
    onImported(next);
    setScriptUrl("");
    notify(`已导入脚本源「${info.name}」（L1 · ${info.capabilities.length} 项能力）`);
  };

  /** 通道 ③：本地 .js 脚本同样真加载（读文件 → registerHppPeer） */
  const importLocalScript = async (file: File, text: string) => {
    const origin = `local:${file.name}`;
    try {
      const info = await registerHppPeer(`script-${slug(file.name)}`, text);
      const next = upsertSource(entryFromHpp(info, origin, isolationNote(info)));
      await setPeerEnabled(info.peerId, true);
      onImported(next);
      notify(`已导入本地脚本「${info.name}」（L1 · ${info.capabilities.length} 项能力）`);
    } catch (e) {
      fail(
        "file",
        "parse-failed",
        `插件加载失败：${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  /** 通道 ③：本地文件（.json 走预览；.js / .mjs 单源真加载） */
  const onFile = async (file: File) => {
    setErr(null);
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".json")) {
      let text = "";
      try {
        text = await file.text();
      } catch {
        fail("file", "parse-failed", `读取文件失败：${file.name}`);
        return;
      }
      const parsed = parseManifest(text);
      if (!parsed.ok) {
        fail("file", parsed.code, `${file.name}：${parsed.detail}`);
        return;
      }
      openPreview(file.name, parsed.entries);
      notify(`已读取 ${file.name}：${parsed.entries.length} 条待确认导入`);
      return;
    }
    if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
      let text = "";
      try {
        text = await file.text();
      } catch {
        fail("file", "parse-failed", `读取文件失败：${file.name}`);
        return;
      }
      await importLocalScript(file, text);
      return;
    }
    fail("file", "bad-file", `${file.name}：只接受 .json / .js 文件`);
  };

  /**
   * 扫码导入（通道 ①，仅移动端）：runScan() 拿回文本后按 classifyScanned 分流——
   * ppp / url 都**复用**手工粘贴的同一套分支（ppp→runDeepLink 深链管线；
   * url→写 manifestUrl 并 importManifest()，与点「解析并预览」等效），不另写解析。
   */
  const onScan = async () => {
    const r: ScanResult = await runScan();
    if (r.kind === "cancelled") return; // 用户取消：不弹任何提示
    if (r.kind === "error") {
      notify(
        r.reason === "unsupported"
          ? "当前设备不支持扫码，请手动粘贴"
          : r.reason === "denied"
            ? "未获得相机权限，请在系统设置里允许 LunaBox 使用相机，或改用手动粘贴"
            : "扫码失败，请重试或改用粘贴",
      );
      return;
    }
    const kind = classifyScanned(r.text);
    if (kind === "ppp") {
      // 与粘贴 ppp:// 完全相同的一条分支（见 importManifest 里的 ppp:// 段）
      setErr(null);
      const d = parseDeepLink(r.text.trim());
      if (!d.ok) {
        fail(
          "manifest",
          "invalid-url",
          d.reason === "insecure"
            ? `ppp 地址指向不安全的目标（仅允许 https 公网地址）：${r.text.trim()}`
            : `ppp 地址格式不正确：${r.text.trim()}`,
        );
        return;
      }
      if (d.kind !== "import") {
        fail(
          "manifest",
          "invalid-url",
          "这是条目分享链接（ppp://<源>/<条目>），不是源导入链接",
        );
        return;
      }
      if (!hasDeepLinkHandler()) {
        fail("manifest", "invalid-url", "深链管线尚未就绪，请稍后重试");
        return;
      }
      await runDeepLink(r.text.trim());
      setManifestUrl("");
      onImported(readList());
      return;
    }
    if (kind === "url") {
      // 写进 manifestUrl 状态（界面可见）并触发 importManifest()，与点「解析并预览」等效；
      // 文本经 override 传入，避免 setState 同 tick 读不到。
      setManifestUrl(r.text.trim());
      await importManifest(r.text.trim());
      return;
    }
    notify("这不是 PPP 导入地址");
  };

  return (
    <section className="src-import" data-testid="import-panel">
      <h2 className="src-h">导入</h2>
      <div className="src-channels">
        <div className="src-channel" data-testid="ch-manifest">
          <h3 className="src-ch-title">① 源清单</h3>
          <p className="src-ch-hint">
            粘贴清单 https URL、ppp:// 导入地址，或直接粘贴导出的 JSON 文本
          </p>
          <form
            className="src-field"
            onSubmit={(e) => {
              e.preventDefault();
              void importManifest();
            }}
          >
            <input
              className="src-input"
              data-testid="manifest-input"
              value={manifestUrl}
              placeholder="https://example.com/manifest.json 或 ppp://i/…"
              aria-label="清单 URL 或 JSON"
              spellCheck={false}
              onChange={(e) => setManifestUrl(e.target.value)}
            />
            {/* 扫码导入：仅移动端渲染（isMobileLike 条件渲染，不是 CSS 隐藏）；
                type=button 防止提交 form；点击走 runScan() → classifyScanned 分流（见 onScan） */}
            {isMobileLike() ? (
              <button
                type="button"
                className="btn btn-sm"
                data-testid="manifest-scan"
                aria-label="扫码导入"
                onClick={() => void onScan()}
              >
                <IconQrCodeScanner className="btn-icon" />
                扫码导入
              </button>
            ) : null}
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              data-testid="manifest-parse"
            >
              解析并预览
            </button>
          </form>
          {err?.channel === "manifest" ? <ErrLine err={err} /> : null}
        </div>

        <div className="src-channel" data-testid="ch-script">
          <h3 className="src-ch-title">② 脚本 URL</h3>
          <p className="src-ch-hint">
            L1 脚本源：https URL、同源路径（/e2e-src/*.js）或直接粘贴源码
          </p>
          <form
            className="src-field"
            onSubmit={(e) => {
              e.preventDefault();
              void importScript();
            }}
          >
            <input
              className="src-input"
              data-testid="script-input"
              value={scriptUrl}
              placeholder="https://example.com/source.js 或 /e2e-src/hpp-demo.js"
              aria-label="脚本 URL"
              spellCheck={false}
              onChange={(e) => setScriptUrl(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              data-testid="script-import"
            >
              导入
            </button>
          </form>
          {err?.channel === "script" ? <ErrLine err={err} /> : null}
        </div>

        <div className="src-channel" data-testid="ch-file">
          <h3 className="src-ch-title">③ 本地文件</h3>
          <p className="src-ch-hint">选择 .json 清单或 .js 脚本文件</p>
          <input
            ref={fileRef}
            type="file"
            className="src-file"
            data-testid="file-input"
            accept=".json,.js,.mjs,application/json,text/javascript"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void onFile(f);
            }}
          />
          <p className="src-ch-hint">
            <IconUpload className="btn-icon" />
            文件只在本机读取，不上传
          </p>
          {err?.channel === "file" ? <ErrLine err={err} /> : null}
        </div>
      </div>

      {preview ? (
        <PreviewModal
          preview={preview}
          list={list}
          onCheck={(i) =>
            setPreview((p) =>
              p
                ? {
                    ...p,
                    checked: p.checked.map((c, j) => (j === i ? !c : c)),
                  }
                : p,
            )
          }
          onClose={() => setPreview(null)}
          onConfirm={confirmImport}
        />
      ) : null}
    </section>
  );
}

/* ---------------- 页面 ---------------- */

export default function Sources() {
  const { notify, node } = useToast();
  const [list, setList] = useState<SourceEntry[]>(() => readList());
  const [expanded, setExpanded] = useState<string | null>(null);
  /** 待删除的那一条（模态框的数据源；null = 没有待确认的删除） */
  const [pendingDelete, setPendingDelete] = useState<SourceEntry | null>(null);
  /** 刚导入/判定重复的源：滚动到它并高亮 2.6s（导入后"看得见"的落点） */
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusTimerRef = useRef(0);

  /** 收下落点：冷通道（挂载时 take）+ 热通道（subscribeImportFocus 推送）共用 */
  const landFocus = useCallback((id: string | null) => {
    if (!id) return;
    setFocusId(id);
    window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => setFocusId(null), 2600);
  }, []);

  useEffect(() => {
    landFocus(takeImportFocus());
    const off = subscribeImportFocus(landFocus);
    return () => {
      off();
      window.clearTimeout(focusTimerRef.current);
    };
  }, [landFocus]);

  useEffect(() => {
    if (!focusId) return;
    const row = document.querySelector(
      `[data-testid="src-list"] li[data-peer="${CSS.escape(focusId)}"]`,
    );
    try {
      row?.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {
      /* 老 webview 不支持 options：滚动不是关键路径 */
    }
  }, [focusId]);

  // 状态即时生效：切态后立即重读列表（否则会停在旧集合，直到下一次导入/删除/开关）
  useEffect(() => subscribeMode(() => setList(readList())), []);
  // 注册表在**别处**被写（深链装源后 navigate("/sources") 在已停留时是空操作、
  // 首启种子、另一窗口导入……）⇒ 立刻重读，不必手动刷新（Kevin 2026-12-09）
  useEffect(() => subscribeSources(() => setList(readList())), []);
  const toggle = (s: SourceEntry, next: boolean) => {
    setList(
      setSourceEnabled(s.peerId, next).filter((x) => !x.deleted),
    );
    // runtime 档：开关立刻落到 runtime（L1 的 registerPeer / L0 的静态 peer 同一口径）
    void setPeerEnabled(s.peerId, next);
    notify(
      next
        ? `已启用「${s.name}」`
        : `已停用「${s.name}」：其条目将标为来源不可用`,
    );
  };

  const doDelete = (s: SourceEntry) => {
    setList(removeSource(s.peerId).filter((x) => !x.deleted));
    void setPeerEnabled(s.peerId, false);
    // L0 文档也要清：只删元数据会在下次启动被 restoreL0Sources 重新注册回来
    forgetL0Source(s.peerId);
    // L1 脚本同理：缓存里留着就会被判成「这个源还在」（再导入报「已经有此媒体源」）
    forgetHppSource(s.peerId);
    setPendingDelete(null);
    setExpanded(null);
    notify(`已删除「${s.name}」：收藏与历史保留，条目标为来源不可用`);
  };

  const exportManifest = () => {
    try {
      const text = buildManifest(list);
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "lunabox-sources.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      notify(`已导出 ${list.length} 个源 → lunabox-sources.json`);
    } catch (e) {
      notify(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="page page-sources" data-testid="page-sources">
      <PageTopBar
        title="源管理"
        note={
          <span data-testid="src-count">
            已导入 {list.length} 个源 · 档次标签与校验状态只在此显示，UI 不因档次区别对待
          </span>
        }
        closeTestId="sources-close"
        closeLabel="关闭源管理"
        right={
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="export-btn"
            onClick={exportManifest}
          >
            <IconDownload className="btn-icon" />
            导出清单
          </button>
        }
      />

      {FIXTURES && getDataSource() !== "runtime" && list.some((s) => !s.demo) ? (
        <div className="src-datamode" data-testid="src-datamode-banner">
          当前数据档是「内置演示」，你导入的源不会出现在首页/分类/搜索。
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="src-datamode-switch"
            onClick={() => {
              setDataSource("runtime");
              notify("已切到「已导入源」数据档");
              setList(readList());
            }}
          >
            切换到已导入源
          </button>
        </div>
      ) : null}

      <section className="src-list-sec">
        <h2 className="src-h">已导入源</h2>
        {list.length === 0 ? (
          <div className="lib-empty" data-testid="src-empty">
            <p className="lib-empty-text">还没有导入任何源</p>
            <p className="lib-empty-sub">
              用下面三个通道导入清单 URL、脚本 URL 或本地文件
            </p>
          </div>
        ) : (
          <ul className="src-list" data-testid="src-list">
            {list.map((s, i) => (
              <SourceRow
                key={s.peerId}
                s={s}
                i={i}
                expanded={expanded === s.peerId}
                focused={s.peerId === focusId}
                onToggle={(next) => toggle(s, next)}
                onAskDelete={() => setPendingDelete(s)}
                onExpand={() =>
                  setExpanded(expanded === s.peerId ? null : s.peerId)
                }
              />
            ))}
          </ul>
        )}
      </section>

      <ImportPanel
        list={list}
        notify={notify}
        onImported={(next) => setList(next.filter((s) => !s.deleted))}
      />

      {/* 删除源的二次确认（Kevin 2026-12-09：模态框，不再用行内两枚钮） */}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除这个媒体源？"
        danger
        confirmLabel="删除"
        cancelLabel="取消"
        testId="src-del-confirm"
        body={
          pendingDelete ? (
            <>
              将从列表移除 <strong>「{pendingDelete.name}」</strong>（{pendingDelete.origin}）。
              <br />
              已收藏的条目与观看历史<strong>保留</strong>，只会标为「来源不可用」；
              删除后想再要回来，需要重新导入这个源。
            </>
          ) : null
        }
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) doDelete(pendingDelete);
        }}
      />

      {node}
    </div>
  );
}
