// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 本机源注册表（UI-1 骨架 → UI-3b 源管理）：
 *  - `flow.sources`：已导入源（含内置 fixture 源）的完整元数据 —— 名称 / 版本 / 来源（本地路径或 URL）/
 *    档次（L0 静态 | L1 脚本）/ 风险（gray ⇒ **默认不可见**）/ 启用开关 / 校验状态 / 能力清单。
 *  - 删除 = 墓碑（`deleted: true`）：源列表不再显示，但收藏 / 历史**不清**，只把条目标成「来源不可用」。
 *  - 首次打开「源管理」时 `ensureSeeded()` 把内置 fixture 源并入注册表（只做一次，删掉不会复活）；
 *    未访问过源管理的全新 profile 里注册表为空 —— 首页仍走「无源」空态，未注册的 fixture 源视为可用。
 *  - 纯 localStorage，无网络。
 */
import { BROWSE_PEERS, FIXTURE_ORIGIN_BROWSE, FIXTURE_ORIGIN_STAGE } from "../data";
import { invalidateAll } from "../data/listCache";
import { FIXTURES } from "../flags";
import { getMode } from "./mode";
import { isAdultEnabled } from "./adult";

export type SourceTier = "L0" | "L1";
export type SourceVerify = "ok" | "pending" | "fail";
export type SourceRisk = "safe" | "gray";

export type SourceEntry = {
  peerId: string;
  name: string;
  /** 旧字段（UI-1）：fixture 演示源标记，保留兼容 */
  demo?: boolean;
  /** 语义化版本串（导入清单可覆盖） */
  version: string;
  /** 来源：本地路径或 URL（内置 fixture 源标 fixture 文件路径） */
  origin: string;
  /** 档次：L0 静态 | L1 脚本（UI 只显示标签，不因此区分对待） */
  tier: SourceTier;
  /** 风险：gray ⇒ 默认不可见（需放行态才显示） */
  risk: SourceRisk;
  /** 一句话简介（导入预览与列表共用） */
  description: string;
  /** 能力清单（详情展开区） */
  capabilities: string[];
  /** 校验状态：ok 通过 / pending 待 Runtime 加载 / fail 未通过 */
  verify: SourceVerify;
  enabled: boolean;
  /** 删除墓碑：条目保留以标「来源不可用」，列表隐藏 */
  deleted?: boolean;
  importedAt: number;
  /**
   * 哈希不一致但用户在预览里**显式覆盖**后导入的标记（深链 `add?…&sha256=` 路径）：
   * `hashOverride:true` + 两组哈希 + 覆盖时间，随本条一起存 localStorage `flow.sources`。
   * 缺省即「没有覆盖过」——字段名自定，但四者必须同进同出。
   */
  hashOverride?: boolean;
  /** 发布方声明的 sha256（小写 64 hex） */
  hashDeclared?: string;
  /** 实际抓到内容的 sha256（小写 64 hex） */
  hashActual?: string;
  /** 用户点「仍要导入（不建议）」的时间戳 */
  hashOverrideAt?: number;
  /**
   * **备用域名（Kevin 2026-12-09）**：导入时从 `m=` 与文档自带 `mirrors` 收集，
   * 落盘随源记录一起存。用途两处：
   *  - 数据层：请求失败（连不上 / 403 / 5xx）换镜像域名重试同一条 path+query（`data/mirrorFetch.ts`）；
   *  - 播放层：拿不到播放地址时派生同路径候选（`data/mirrorCandidates.ts`）。
   * 缺省 = 没有镜像（旧记录天然兼容）。
   */
  mirrors?: string[];
  /**
   * 成人内容标记（ppp v0.8）：经 `ppp://x/` 导入的源写 `mature: true`。
   * 只影响展示与播放门禁（成人开关关闭 ⇒ 列表标灰、不可播），不改 `risk` 语义。
   */
  mature?: boolean;
};

export const SOURCES_KEY = "flow.sources";
export const SEEDED_KEY = "flow.sourcesSeeded";

/**
 * 源注册表变更广播（Kevin 2026-12-09：导入后停在 /sources 看不到新源，必须手动刷新）。
 *
 * 根因：装源写在 localStorage，而 `navigate("/sources")` 在**已经位于该页**时是空操作，
 * 页面不重新 mount ⇒ 列表停在挂载时的快照。凡是读写同一份注册表的地方，写完之后
 * 都要让「正停在 /sources 的那棵树」知道。—— 所以广播挂在**所有写入口**，
 * 页面用 `subscribeSources(readList)` 订阅。
 *
 * 用 `window` 事件而不是导入 React 依赖：`state/` 层保持纯 TS（单测可在 node 里跑）。
 */
export const SOURCES_CHANGED = "flow:sources-changed";

function broadcastSourcesChanged(): void {
  try {
    window.dispatchEvent(new Event(SOURCES_CHANGED));
  } catch {
    /* 非浏览器环境（单测 / SSR）：没有订阅者就没有事件 */
  }
}

/** 订阅源注册表变更，返回退订函数（供 React `useEffect` 直接返回） */
export function subscribeSources(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener(SOURCES_CHANGED, handler);
  return () => window.removeEventListener(SOURCES_CHANGED, handler);
}

const CAPS_L0 = ["browse", "search", "detail", "playback"];

/**
 * 内置 fixture 源（占位数据，非真实内容）：三个浏览源 + 首页舞台静态源
 * （demo-gray 是 gray 源，默认不可见）。
 *
 * **只在 `FIXTURES=true`（QA 档）存在** —— 生产档是空数组，
 * 于是 `ensureSeeded()` 一条也 seed 不进去，演示文案也不会进产物。
 */
export const BUILTIN_SOURCES: SourceEntry[] = FIXTURES
  ? [
      ...BROWSE_PEERS.map((p, i) => ({
        peerId: p.peerId,
        name: p.name,
        demo: true,
        version: i === 0 ? "1.4.0" : "1.2.1",
        origin: FIXTURE_ORIGIN_BROWSE,
        tier: "L0" as SourceTier,
        risk: (p.peerId === "demo-gray" ? "gray" : "safe") as SourceRisk,
        description: `示例${p.name}：分类 / 搜索 fixture 数据（占位，非真实内容）`,
        capabilities: CAPS_L0,
        verify: "ok" as SourceVerify,
        enabled: true,
        importedAt: 0,
      })),
      {
        peerId: "demo-peer-local",
        name: "演示源（本机静态）",
        demo: true,
        version: "1.0.0",
        origin: FIXTURE_ORIGIN_STAGE,
        tier: "L0",
        risk: "safe",
        description: "示例本机静态源：首页舞台与详情 fixture（占位，非真实内容）",
        capabilities: ["stage", "detail", "playback"],
        verify: "ok",
        enabled: true,
        importedAt: 0,
      },
    ]
  : [];

/** 内置舞台源（列表末条；runtime 档内置源只有 2 条，写死索引会越界）。
 * 生产档 `BUILTIN_SOURCES` 为空 ⇒ `undefined`（只有 FIXTURES 下的「导入源」按钮会读它）。 */
export const DEMO_SOURCE: SourceEntry | undefined =
  BUILTIN_SOURCES[BUILTIN_SOURCES.length - 1];

function isStr(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** 旧条目（只有 peerId/name/demo）或缺字段条目 → 补齐元数据默认值 */
/** 备用域名的读盘清洗：只留 http(s)、去尾斜杠、去重（与写入侧同口径） */
function mirrorsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const base = typeof item === "string" ? item.trim().replace(/\/+$/, "") : "";
    if (!/^https?:\/\//i.test(base)) continue;
    const key = base.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(base);
  }
  return out;
}

function normalize(raw: unknown): SourceEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Partial<SourceEntry>;
  if (!isStr(r.peerId) || !isStr(r.name)) return null;
  const builtin = BUILTIN_SOURCES.find((b) => b.peerId === r.peerId);
  const caps = Array.isArray(r.capabilities)
    ? r.capabilities.filter((c): c is string => typeof c === "string")
    : (builtin?.capabilities ?? CAPS_L0);
  return {
    peerId: r.peerId,
    name: r.name,
    demo: r.demo ?? builtin?.demo ?? false,
    version: isStr(r.version) ? r.version : (builtin?.version ?? "0.0.0"),
    origin: isStr(r.origin) ? r.origin : (builtin?.origin ?? "—"),
    tier: r.tier === "L1" ? "L1" : "L0",
    risk: r.risk === "gray" ? "gray" : "safe",
    description: isStr(r.description)
      ? r.description
      : (builtin?.description ?? ""),
    capabilities: caps,
    verify:
      r.verify === "pending" || r.verify === "fail" ? r.verify : "ok",
    enabled: r.enabled !== false,
    deleted: r.deleted === true ? true : undefined,
    importedAt: typeof r.importedAt === "number" ? r.importedAt : 0,
    // `mature` 是持久标记：读盘必须原样保留，否则刷新一次徽标与门禁就丢了
    ...(r.mature === true ? { mature: true } : {}),
    // `mirrors` 同理：读盘丢了它 ⇒ 数据层重试 / 播放候选派生全部失效（白名单式 normalize 的坑）
    ...(mirrorsOf(r.mirrors).length > 0 ? { mirrors: mirrorsOf(r.mirrors) } : {}),
  };
}

export function loadSources(): SourceEntry[] {
  try {
    const raw = localStorage.getItem(SOURCES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalize)
      .filter((s): s is SourceEntry => s !== null);
  } catch {
    return [];
  }
}

export function saveSources(list: SourceEntry[]): void {
  try {
    localStorage.setItem(SOURCES_KEY, JSON.stringify(list));
  } catch {
    /* 存储不可用：静默降级（本次会话内 state 仍生效） */
  }
}

/**
 * 首次进入源管理时把内置 fixture 源并入注册表（`flow.sourcesSeeded` 只写一次）：
 * 已存在的条目保留用户改动，缺失的补上；已删除的墓碑不会被复活。
 *
 * **生产档（`FIXTURES=false`）一条都不 seed**，返回空种子集；同时把历史版本留下的
 * `demo: true` 条目清掉 —— 只清演示（`demo: true` 且 `importedAt <= 0`，
 * 即当年 `BUILTIN_SOURCES` 写进去的那批），**用户真实导入的源一个字都不动**
 * （真导入的条目 `importedAt` 是导入时刻的时间戳）。
 * 要读用户自己的源请用 `loadSources()` / `listedSources()`，别用本函数的返回值。
 */
/**
 * 生产档一次性清掉历史版本 seed 的演示源。
 *
 * 必须**在模块加载时**做，而不是等某个页面的 effect：
 * 否则用户已经停在 /sources 时，首次渲染仍是脏列表，看起来像"删不掉"。
 * 判据：`demo === true` 且 `importedAt <= 0`（当年 BUILTIN_SOURCES 写死 0）；
 * 真实导入的条目 `importedAt` 是时间戳，一律保留。
 */
function purgeLegacyDemoSources(): void {
  if (FIXTURES) return;
  try {
    const current = loadSources();
    const kept = current.filter((s) => !(s.demo === true && !(s.importedAt > 0)));
    if (kept.length !== current.length) saveSources(kept);
  } catch {
    /* 存储不可用：交给 ensureSeeded 的同一判据兜底 */
  }
}
purgeLegacyDemoSources();

export function ensureSeeded(): SourceEntry[] {
  if (!FIXTURES) {
    const current = loadSources();
    const kept = current.filter((s) => !(s.demo === true && !(s.importedAt > 0)));
    if (kept.length !== current.length) saveSources(kept);
    return [];
  }
  let seeded = false;
  try {
    seeded = localStorage.getItem(SEEDED_KEY) === "1";
  } catch {
    seeded = true;
  }
  const current = loadSources();
  if (seeded) return current;
  const next = [...current];
  for (const b of BUILTIN_SOURCES) {
    const i = next.findIndex((s) => s.peerId === b.peerId);
    if (i < 0) next.push({ ...b });
    else next[i] = { ...b, ...next[i] };
  }
  saveSources(next);
  try {
    localStorage.setItem(SEEDED_KEY, "1");
  } catch {
    /* 同上 */
  }
  broadcastSourcesChanged();
  return next;
}

/** 按 peerId 覆盖写入（同 peerId 视为重新导入：清掉删除墓碑） */
export function upsertSource(entry: SourceEntry): SourceEntry[] {
  const list = loadSources();
  const i = list.findIndex((s) => s.peerId === entry.peerId);
  const next =
    i < 0
      ? [...list, entry]
      : list.map((s, idx) => (idx === i ? { ...entry } : s));
  saveSources(next);
  // 源增删改 ⇒ 本地清单缓存整份作废（分区 / 分类 / 舞台 / 详情都可能变）
  void invalidateAll();
  broadcastSourcesChanged();
  return next;
}

/** 删除（二次确认后调用）：留墓碑、不清收藏/历史 */
/**
 * 取某源的备用域名（全量导入地址，如 `https://hm75.iddprxiou.cc`）。
 *
 * 只认 `enabled` 且未删除的记录：源停用后它的域名池也不该再参与重试。
 * 返回值去重、去掉末尾斜杠，交给调用方拼 path+query。
 */
export function mirrorsForPeer(peerId: string): string[] {
  if (!peerId) return [];
  const hit = loadSources().find((s) => s.peerId === peerId && !s.deleted);
  if (!hit?.mirrors?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of hit.mirrors) {
    const base = (raw || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) continue;
    const key = base.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(base);
  }
  return out;
}

export function removeSource(peerId: string): SourceEntry[] {
  const next = loadSources().map((s) =>
    s.peerId === peerId ? { ...s, deleted: true, enabled: false } : s,
  );
  saveSources(next);
  void invalidateAll();
  broadcastSourcesChanged();
  return next;
}

export function setSourceEnabled(
  peerId: string,
  enabled: boolean,
): SourceEntry[] {
  const next = loadSources().map((s) =>
    s.peerId === peerId ? { ...s, enabled } : s,
  );
  saveSources(next);
  void invalidateAll();
  broadcastSourcesChanged();
  return next;
}

/**
 * 源管理列表：非墓碑条目 **且符合当前模式的成人可见性**。
 *
 * Kevin 2026-12-05 裁定：`ppp://x/` 导入的源属成人内容，
 * **默认不可见**；放行态下**有且仅有**成人源。
 * 所以这张表也按模式过滤 —— 普通/无痕下连"管理"入口都不该看到它们。
 */
export function listedSources(): SourceEntry[] {
  const adult = adultVisible();
  return loadSources().filter((s) => !s.deleted && isAdultSource(s) === adult);
}

/** 首页源集合：已导入且启用（不过滤 gray —— 需按模式过滤时用 visibleSources） */
export function availableSources(): SourceEntry[] {
  return loadSources().filter((s) => !s.deleted && s.enabled !== false);
}

/**
 * gray 源可见性（成人内容默认开启、**默认不可见**）：
 * 普通 / 无痕一律 false，仅 `hidden` 为 true。纯内存读 `getMode()`，无持久化。
 */
export function grayVisible(): boolean {
  return getMode() === "hidden";
}

/**
 * 成人源判定（单一口径）：`ppp://x/` 导入的源写 `mature: true`；
 * 历史上标 `risk: "gray"` 的源同属成人内容。
 */
export function isAdultSource(s: Pick<SourceEntry, "mature" | "risk">): boolean {
  return s.mature === true || s.risk === "gray";
}

/** 成人内容是否可见：**只有放行态才显示** */
export function adultVisible(): boolean {
  return getMode() === "hidden";
}

/**
 * ppp v0.8 成人门禁：`mature: true` 的源在**未确认用时同意**时锁住
 * （源列表标灰、开关不可用、条目不可播）。标记只看 `flow.settings.adultEnabled`。
 */
export function isMatureLocked(s: Pick<SourceEntry, "mature">): boolean {
  return s.mature === true && !isAdultEnabled();
}

/**
 * 按 peerId 查成人门禁。
 *
 * **已废弃为常量 false**（Kevin 2026-12-05 裁定：同意只在**导入时**问一次，
 * 可见性/播放不再看 `adultEnabled`；门就是放行态本身）。
 * 保留导出是为了不改调用方签名 —— 播放入口据此弹框的分支自然不再触发。
 */
export function isMatureLockedPeer(_peerId: string): boolean {
  return false;
}

/**
 * 源可见集合：已导入 + 启用 + **模式与成人属性匹配**（首页 / 分类 / 搜索 / 片库共用）。
 *
 * 成人源 = `ppp://x/` 导入（`mature: true`）或旧 `gray` 风险源：
 *  - 普通 / 无痕：**只**看到非成人源；
 *  - 放行态：**只**看到成人源（有且仅有）。
 */
export function visibleSources(): SourceEntry[] {
  const adult = adultVisible();
  return loadSources().filter(
    (s) =>
      !s.deleted &&
      s.enabled !== false &&
      // 成人内容的门就是「放行态」本身；导入时的同意弹窗是另一道、只在那时出现。
      // 可见性这里**不再**看 `adultEnabled`（Kevin 2026-12-05 裁定）。
      isAdultSource(s) === adult,
  );
}

/**
 * 单个 peer 是否可见（分类 / 搜索按 fixture peerId 过滤）：
 * 注册表里有该源 ⇒ 看墓碑 / 开关 / 风险 / 成人门禁；没有（未访问源管理）⇒ 回落内置
 * fixture 源的风险（内置里也没有 ⇒ 视为安全）。语义与「peer ∈ visibleSources()」一致。
 */
export function isSourceVisible(peerId: string): boolean {
  const e = loadSources().find((s) => s.peerId === peerId);
  if (e && (e.deleted || e.enabled === false)) return false;
  const adult =
    e !== undefined
      ? isAdultSource(e)
      : (BUILTIN_SOURCES.find((b) => b.peerId === peerId)?.risk ?? "safe") === "gray";
  return adult === adultVisible();
}

/**
 * 条目所属源是否可用：注册表里有该源 ⇒ 看墓碑与开关（含成人门禁）；
 * 注册表里没有（尚未访问源管理 / 未导入）⇒ 视为可用（无从禁用）。
 */
export function isSourceAvailable(peerId: string): boolean {
  const e = loadSources().find((s) => s.peerId === peerId);
  if (!e) return true;
  return !e.deleted && e.enabled !== false;
}

/**
 * 该 peer 是否成人内容（供「分享链接带 x/」等界面逻辑用）。
 * 口径与可见性一致：注册表里 `mature: true` 或 `risk: "gray"`；
 * 注册表没有 ⇒ 回落到内置源的风险。
 */
export function isAdultPeer(peerId: string): boolean {
  const e = loadSources().find((s) => s.peerId === peerId);
  if (e) return isAdultSource(e);
  return (BUILTIN_SOURCES.find((b) => b.peerId === peerId)?.risk ?? "safe") === "gray";
}

export function sourceName(peerId: string): string | undefined {
  return loadSources().find((s) => s.peerId === peerId && !s.deleted)?.name;
}

/* ---------------- 导入 / 导出（UI 层；真加载由 Runtime 后接） ---------------- */

export type ImportErr = "invalid-url" | "not-https" | "parse-failed";

export const IMPORT_ERR_TEXT: Record<ImportErr, string> = {
  "invalid-url": "URL 不合法",
  "not-https": "非 https",
  "parse-failed": "解析失败",
};

export type UrlCheck =
  | { ok: true; url: URL }
  | { ok: false; code: ImportErr; detail: string };

/** 清单 / 脚本地址校验：必须是合法 URL 且协议为 https */
export function validateHttpsUrl(raw: string): UrlCheck {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return {
      ok: false,
      code: "invalid-url",
      detail: `「${text.slice(0, 60)}」不是合法 URL（需含协议，如 https://example.com/manifest.json）`,
    };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      code: "not-https",
      detail: `仅支持 https，当前为 ${url.protocol.replace(":", "")}：${text}`,
    };
  }
  return { ok: true, url };
}

export type ParseResult =
  | { ok: true; entries: SourceEntry[] }
  | { ok: false; code: ImportErr; detail: string };

function entryFromRaw(raw: unknown): SourceEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Partial<SourceEntry>;
  if (!isStr(r.peerId) || !isStr(r.name)) return null;
  const builtin = BUILTIN_SOURCES.find((b) => b.peerId === r.peerId);
  return {
    peerId: r.peerId,
    name: r.name,
    demo: r.demo ?? builtin?.demo ?? false,
    version: isStr(r.version) ? r.version : "0.0.0",
    origin: isStr(r.origin) ? r.origin : "—",
    tier: r.tier === "L1" ? "L1" : "L0",
    risk: r.risk === "gray" ? "gray" : "safe",
    description: isStr(r.description) ? r.description : "",
    capabilities: Array.isArray(r.capabilities)
      ? r.capabilities.filter((c): c is string => typeof c === "string")
      : CAPS_L0,
    verify:
      r.verify === "pending" || r.verify === "fail" ? r.verify : "ok",
    enabled: r.enabled !== false,
    importedAt: typeof r.importedAt === "number" ? r.importedAt : Date.now(),
    ...(r.mature === true ? { mature: true } : {}),
  };
}

/**
 * 解析清单文本：接受 `{ schema, sources: [...] }`（导出格式）或裸数组。
 * 结构不合法一律归「解析失败」。
 */
export function parseManifest(text: string): ParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      code: "parse-failed",
      detail: `JSON 解析出错：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const arr: unknown[] | null = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { sources?: unknown }).sources)
      ? (parsed as { sources: unknown[] }).sources
      : null;
  if (arr === null) {
    return {
      ok: false,
      code: "parse-failed",
      detail: "清单结构不合法：需要 sources 数组（或直接是数组）",
    };
  }
  const entries: SourceEntry[] = [];
  for (let i = 0; i < arr.length; i += 1) {
    const e = entryFromRaw(arr[i]);
    if (!e) {
      return {
        ok: false,
        code: "parse-failed",
        detail: `清单结构不合法：第 ${i + 1} 条缺少 peerId / name`,
      };
    }
    entries.push(e);
  }
  if (entries.length === 0) {
    return {
      ok: false,
      code: "parse-failed",
      detail: "清单为空：sources 里没有任何条目",
    };
  }
  return { ok: true, entries };
}

/** 导出：当前源列表 → 可被本页导入通道重新解析的 JSON 文本 */
export function buildManifest(list: SourceEntry[]): string {
  return JSON.stringify(
    {
      schema: "lunabox.sources/1",
      exportedAt: new Date().toISOString(),
      sources: list.map((s) => ({ ...s, deleted: undefined })),
    },
    null,
    2,
  );
}
