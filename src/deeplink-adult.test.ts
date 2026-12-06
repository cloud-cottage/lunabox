// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * ppp v0.8 `ppp://u/` 成人标记前缀 + **用时同意**门禁（单测）。
 *
 * 钉死的行为（每一组都对应验收项，不是「跑通就行」）：
 *  1. **解析**：`x` 作 authority，**无 path ⇒ query 导入**（`ppp://x?src=…`，校验口径与
 *     `ppp://c?src=…` 完全一致，结果多一个 `adult:true`）；**有 path ⇒ 只剥一层、只认条目地址**
 *     （`x/<peerId>/<itemId>[#ep]`）；`ppp://b/x`、`ppp://u/`、`ppp://u/x/…` 与**已废除**的
 *     `ppp://u/a?…`、`ppp://u/i/…` ⇒ `malformed`；校验 / 内层自身被拒不吞码
 *     （`insecure`、`unknown-peer` 等原样透传）。
 *  2. **门禁（触发点 ①）**：未同意 ⇒ 先弹**用时同意对话框**（标题 + 来源域名 + 「我已知晓…」/「取消」），
 *     **fetch spy 零调用**、不弹预览、不导航；确认 ⇒ 写 `flow.settings.adultEnabled="1"` 后才继续抓取 / 播放；
 *     取消（或无对话框宿主）⇒ 拒绝码 `adult-disabled`、文案逐字、**一切不变**。
 *  3. **`?mature=1` 不算成人**：查询参数进内层后当未知参数忽略（不带 `x` 就照旧放行，且不弹框）。
 *  4. **持久标记**：`adult` 行进预览 → `entry.mature === true` → 落 `flow.sources` 后 `loadSources()` 仍保留；
 *     未同意时该源不可见 / 不可用（列表标灰、不可播的唯一真相）。
 *  5. **预览**：成人行 note 首部是 `成人内容 · `，域名沿用既有展示。
 *  6. **触发点 ③**：清同意标记 ⇒ 只让「导入」重新需要确认；可见性/可用性由
 *     **隐藏模式**决定（Kevin 2026-12-05 裁定：同意只在导入时问一次）。
 *
 * 前提（Zang 裁决 2026-12-05）：**设置页不提供成人开关** —— 守卫在 `sources.test.ts`，
 * 本文件只测同意对话框语义，不碰守卫。
 */
import { setMode } from "./state/mode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADULT_PREVIEW_TAG,
  FAIL_TEXT,
  fetchAndPlan,
  handleDeepLink,
  installPlan,
  parseDeepLink,
  previewNote,
  type ImportPlan,
} from "./deeplink";
import {
  ADULT_DISABLED_TEXT,
  ADULT_ENABLED_KEY,
  getAdultConsentPrompt,
  isAdultEnabled,
  requestAdultConsent,
  settleAdultConsent,
  setAdultEnabled,
  subscribeAdult,
  subscribeAdultConsent,
  type AdultConsentPrompt,
} from "./state/adult";
import {
  isMatureLocked,
  isSourceAvailable,
  isSourceVisible,
  loadSources,
  upsertSource,
  visibleSources,
  type SourceEntry,
} from "./state/sources";

const always = () => true;

/** 最小内存 Storage（与浏览器同形：缺键返回 null） */
class MemStorage {
  private m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  clear(): void {
    this.m.clear();
  }
  getItem(key: string): string | null {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.m.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.m.delete(key);
  }
  setItem(key: string, value: string): void {
    this.m.set(key, String(value));
  }
}

const store = new MemStorage();
const glob = globalThis as { localStorage?: unknown };

const SRC_A = "https%3A%2F%2Fexample.com%2Fa.json";
const URL_A = "https://example.com/a.json";
/** 合法的 64 位 hex 声明哈希（只用于「非成人链接带 sha256 也不变」的回归） */
const SHA_OK = "0".repeat(64);

/** 最小合法 L0 静态档（`isStaticDoc` 只要求 items[] + peer.id，且不带 plugins） */
const doc = (id: string) =>
  JSON.stringify({
    ppp: "0.2",
    peer: { id, name: `成人夹具 ${id}`, riskLevel: "safe" },
    items: [],
  });

/** 按 URL 返回固定正文的 fetch 桩（零真实网络；JSON content-type） */
function stubFetch(byUrl: Record<string, string>) {
  const spy = vi.fn(async (input: unknown) => {
    const body = byUrl[String(input)];
    return body === undefined
      ? new Response("missing", { status: 404 })
      : new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

/** 拒绝路径用的 fetch 桩：一被调用就炸（证明「零抓取」而不是「抓了又丢」） */
function forbiddenFetch() {
  const spy = vi.fn((input: unknown) => {
    throw new Error(`成人门禁拒绝后不得发起网络请求：${String(input)}`);
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

beforeEach(() => {
  glob.localStorage = store;
  store.clear();
});

afterEach(() => {
  // 有未决弹框就按「取消」收掉：不写标记，且不给下一个用例留悬挂的 Promise
  settleAdultConsent(false);
  store.clear();
  delete glob.localStorage;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ---------------- 1. 解析：x/ 只剥一层 ---------------- */

describe("ppp://x / ppp://u 解析（v1.0 评级字母：导入字母 x ⇒ 成人导入；条目字母 u ⇒ 成人条目）", () => {
  it("条目分享：ppp://u/bilibili.vod/BV1 ⇒ play + adult，不被当成导入", () => {
    expect(parseDeepLink("ppp://u/bilibili.vod/BV1", always)).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://u/bilibili.vod/BV1",
      peerId: "bilibili.vod",
      itemId: "BV1",
      adult: true,
    });
  });

  it("条目分享保留分集：#ep 进 episodeId", () => {
    expect(parseDeepLink("ppp://u/bilibili.vod/BV1#2-3", always)).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://u/bilibili.vod/BV1#2-3",
      peerId: "bilibili.vod",
      itemId: "BV1",
      episodeId: "2-3",
      adult: true,
    });
  });

  it("批量导入：ppp://x?src=…（authority=x、无 path、只有 query）⇒ import（1 条）+ adult", () => {
    expect(parseDeepLink(`ppp://x?src=${SRC_A}`, always)).toEqual({
      ok: true,
      kind: "import",
      urls: [URL_A],
      adult: true,
    });
  });

  it("批量导入保留 sha256 门：坏哈希仍是 sha256-invalid（不是 adult 相关）", () => {
    expect(
      parseDeepLink(`ppp://x?src=${SRC_A}&sha256=zz`, always),
    ).toEqual({ ok: false, reason: "sha256-invalid" });
  });

  it("单源导入：ppp://x?src=<pct-encoded> ⇒ import + adult（query 属源地址，只解一次）", () => {
    expect(
      parseDeepLink(
        "ppp://x?src=https%3A%2F%2Fa.com%2Fm.json%3Fraw%3D1",
        always,
      ),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: ["https://a.com/m.json?raw=1"],
      adult: true,
    });
  });

  it("校验 / 内层被拒不吞码 ⇒ 拒绝码原样透传（不吞成 adult）", () => {
    // src 是 http ⇒ 出口策略拒（与 `ppp://b/c?` 同一口径）
    expect(
      parseDeepLink("ppp://x?src=http%3A%2F%2Fa.com%2Fm.json", always),
    ).toEqual({ ok: false, reason: "insecure" });
    // src 空 ⇒ 结构不合法
    expect(parseDeepLink("ppp://x?src=", always)).toEqual({
      ok: false,
      reason: "malformed",
    });
    // 条目形态：内层 peer 不存在 ⇒ unknown-peer（剥一层后原样透传）
    expect(parseDeepLink("ppp://u/nope.vod/item", () => false)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
  });

  it("ppp://b/x、ppp://u/、ppp://u/x/… 一律 malformed（只剥一层）", () => {
    const bad = [
      "ppp://b/x",
      "ppp://u/",
      "ppp://u/?src=x",
      "ppp://u/x/abc",
      "ppp://u/x/i/example.com/s.json",
      `ppp://u/x/a?src=${SRC_A}`,
      "ppp://u//i/example.com/s.json",
    ];
    for (const input of bad) {
      expect(parseDeepLink(input, always)).toEqual({
        ok: false,
        reason: "malformed",
      });
    }
  });

  it("已废除的旧写法一律 malformed：ppp://u/a?src=… 与 ppp://u/i/<host>/<path>", () => {
    // 2026-12-05 口径：导入只走 `x?src=`（无 path）；`a` / `i` 在 x 下只是普通 path 段，
    // 剥一层后属单字母保留路由 / 非条目地址 ⇒ 一律 malformed，绝不当导入放行。
    const obsolete = [
      `ppp://u/a?src=${SRC_A}`,
      "ppp://u/i/cdn.jsdelivr.net/gh/a@main/m.json",
    ];
    for (const input of obsolete) {
      expect(parseDeepLink(input, always)).toEqual({
        ok: false,
        reason: "malformed",
      });
    }
  });

  it("成人导入不得带 fragment（规范 INVALID_URI ⇒ 客户端 malformed）", () => {
    const r = parseDeepLink(
      "ppp://x?src=https%3A%2F%2Fexample.com%2Fa.json#frag",
      () => true,
    );
    expect(r.ok).toBe(false);
  });

  it("v1.0：大写字母一律 malformed（首段字母必须小写，不折叠不猜测）；`/` 只是 path 空段", () => {
    // 大写字母：core 明确 INVALID_URI
    expect(parseDeepLink("PPP://X?src=https%3A%2F%2Fexample.com%2Fa.json", () => true)).toEqual({
      ok: false,
      reason: "malformed",
    });
    // 小写 x（NC-17·严导入）+ 仅 `/` 的 path ⇒ 同 query 形态
    const r = parseDeepLink("ppp://x/?src=https%3A%2F%2Fexample.com%2Fa.json", () => true);
    expect(r.ok && r.kind === "import" && r.adult).toBeTruthy();
  });

  it("未分级字母的同类链接没有 adult 字段（成人只看 NC-17 字母 u/v/w/x）", () => {
    const plain = parseDeepLink("ppp://b/bilibili.vod/BV1", always);
    expect(plain).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://b/bilibili.vod/BV1",
      peerId: "bilibili.vod",
      itemId: "BV1",
    });
    expect(plain).not.toHaveProperty("adult");
  });

  it("回归：ppp://c?src=…&sha256=… 无 adult 字段、不触发同意对话框（成人判定只认 NC-17 字母）", async () => {
    const link = `ppp://c?src=${SRC_A}&sha256=${SHA_OK}`;
    const parsed = parseDeepLink(link, always);
    expect(parsed).toEqual({
      ok: true,
      kind: "import",
      urls: [URL_A],
      sha256: SHA_OK,
    });
    expect(parsed).not.toHaveProperty("adult");
    // 深链入口同样一次框都不弹；无预览宿主 ⇒ 零抓取
    const fetchSpy = forbiddenFetch();
    const ask = stubConsent(true);
    const res = await handleDeepLink(link, {
      notify: vi.fn(),
      log: vi.fn(),
      requestAdultConsent: ask,
    });
    expect(res.ok).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(store.getItem(ADULT_ENABLED_KEY)).toBeNull();
  });
});

/* ---------------- 2. ?mature=1 不是成人信号 ---------------- */

describe("?mature=1 不得判成人（未知参数，忽略）", () => {
  it("解析：ppp://b/bilibili.vod/BV1?mature=1 ⇒ 普通播放，无 adult 字段", () => {
    const res = parseDeepLink("ppp://b/bilibili.vod/BV1?mature=1", always);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.kind).toBe("play");
      expect(res).not.toHaveProperty("adult");
    }
  });

  it("未同意时，带 ?mature=1 的普通链接照常播放（零抓取、一次框都不弹）", async () => {
    setAdultEnabled(false);
    const fetchSpy = forbiddenFetch();
    const navigate = vi.fn();
    const notify = vi.fn();
    const log = vi.fn();
    const ask = stubConsent(false);
    const res = await handleDeepLink("ppp://b/bilibili.vod/BV1?mature=1", {
      hasPeer: always,
      navigate,
      notify,
      log,
      requestAdultConsent: ask,
    });
    expect(res.ok).toBe(true);
    expect(ask).not.toHaveBeenCalled(); // ← 查询参数不触发成人判定 ⇒ 零弹框
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it("反过来：带 x 的链接即使没有 mature 参数，未同意也先弹框；无宿主则拒绝（零抓取）", async () => {
    setAdultEnabled(false);
    const fetchSpy = forbiddenFetch();
    const navigate = vi.fn();
    const notify = vi.fn();
    const log = vi.fn();
    const ask = stubConsent(false);
    const res = await handleDeepLink("ppp://u/bilibili.vod/BV1", {
      hasPeer: always,
      navigate,
      notify,
      log,
      requestAdultConsent: ask,
    });
    expect(res).toEqual({ ok: false, reason: "adult-disabled" });
    expect(ask).toHaveBeenCalledTimes(1); // ← 先弹框，答「取消」才拒
    expect(ask.mock.calls[0][0].title).toBe("该链接标记为成人内容");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(ADULT_DISABLED_TEXT);
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
      "adult-disabled",
    );
  });
});

/* ---------------- 3. 用时同意对话框（触发点 ① 深链） ---------------- */

/** 同意框桩：记录收到的 prompt，按给定答案 resolve（`true` = 点了「我已知晓…」） */
function stubConsent(answer: boolean) {
  return vi.fn<(p: AdultConsentPrompt) => Promise<boolean>>(async () => answer);
}

describe("用时同意（未同意 ⇒ 弹框 + 零抓取；确认 ⇒ 写标记继续；取消 ⇒ 一切不变）", () => {
  it("拒绝码文案逐字 + FAIL_TEXT 对齐（文案不再指向设置页开关）", () => {
    expect(FAIL_TEXT["adult-disabled"]).toBe(
      "该链接标记为成人内容，未经确认不抓取、不导入",
    );
    expect(ADULT_DISABLED_TEXT).toBe(FAIL_TEXT["adult-disabled"]);
    expect(FAIL_TEXT["adult-disabled"]).not.toMatch(/设置/);
  });

  it("取消：x?src 导入 ⇒ 弹框（标题 + 来源域名 + 导入文案），fetch 零调用、不弹预览、标记不写", async () => {
    expect(isAdultEnabled()).toBe(false); // 缺省就是未同意（安全侧默认）
    const fetchSpy = forbiddenFetch();
    const notify = vi.fn();
    const log = vi.fn();
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const ask = stubConsent(false);
    const res = await handleDeepLink(
      "ppp://x?src=https%3A%2F%2Flove3p.com%2Fsmoke%2Flunabox-d.json",
      { notify, log, openPreview, requestAdultConsent: ask },
    );
    expect(res).toEqual({ ok: false, reason: "adult-disabled" });
    // 弹框：标题逐字 + 来源域名 + 「我已知晓，仍要导入」
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toEqual({
      title: "该链接标记为成人内容",
      source: "love3p.com",
      confirmLabel: "我已知晓，仍要导入",
    });
    expect(fetchSpy).not.toHaveBeenCalled(); // ← 零抓取（桩会抛错，抓到就炸）
    expect(openPreview).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(ADULT_DISABLED_TEXT);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain("adult-disabled");
    // 取消 ⇒ 一切不变
    expect(isAdultEnabled()).toBe(false);
    expect(store.getItem(ADULT_ENABLED_KEY)).toBeNull();
  });

  it("取消：x?src 批量导入同样零抓取、零预览、不写标记", async () => {
    const fetchSpy = forbiddenFetch();
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const ask = stubConsent(false);
    const res = await handleDeepLink(`ppp://x?src=${SRC_A}`, {
      notify: vi.fn(),
      log: vi.fn(),
      openPreview,
      requestAdultConsent: ask,
    });
    expect(res).toEqual({ ok: false, reason: "adult-disabled" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0].source).toBe("example.com");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(openPreview).not.toHaveBeenCalled();
    expect(store.getItem(ADULT_ENABLED_KEY)).toBeNull();
  });

  it("取消：播放形态不导航（prompt 给来源域名 + 「继续播放」文案）", async () => {
    const navigate = vi.fn();
    const ask = stubConsent(false);
    const res = await handleDeepLink("ppp://u/bilibili.vod/BV1", {
      hasPeer: always,
      navigate,
      notify: vi.fn(),
      log: vi.fn(),
      requestAdultConsent: ask,
    });
    expect(res).toEqual({ ok: false, reason: "adult-disabled" });
    expect(ask.mock.calls[0][0]).toEqual({
      title: "该链接标记为成人内容",
      source: "bilibili.vod",
      confirmLabel: "我已知晓，继续播放",
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(store.getItem(ADULT_ENABLED_KEY)).toBeNull();
  });

  it("确认：先写 flow.settings.adultEnabled=1，才继续抓取并进预览（行与源元数据带成人标记）", async () => {
    const fetchSpy = stubFetch({ [URL_A]: doc("adult-consent") });
    const ask = stubConsent(true);
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const notify = vi.fn();
    const res = await handleDeepLink(`ppp://x?src=${SRC_A}`, {
      notify,
      log: vi.fn(),
      openPreview,
      requestAdultConsent: ask,
    });
    expect(res.ok).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    // 确认 ⇒ 标记落盘（独立键，不进 flow.settings 对象）
    expect(store.getItem(ADULT_ENABLED_KEY)).toBe("1");
    expect(isAdultEnabled()).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(openPreview).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled(); // 确认不是拒绝，不弹 toast
    const plan = openPreview.mock.calls[0][0];
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0].adult).toBe(true);
    expect(plan.rows[0].entry?.mature).toBe(true);
    expect(plan.rows[0].entry?.peerId).toBe("adult-consent");
    // 预览首行：成人内容 + 来源域名（沿用既有域名展示）
    const note = previewNote(plan.rows[0]);
    expect(note.startsWith(`${ADULT_PREVIEW_TAG} · `)).toBe(true);
    expect(note).toContain("成人内容");
    expect(note).toContain("example.com");
  });

  it("已是「已同意」：下一条 x 链接不再弹框，直接抓取", async () => {
    setAdultEnabled(true);
    const fetchSpy = stubFetch({ [URL_A]: doc("adult-on") });
    const ask = stubConsent(true);
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const res = await handleDeepLink(`ppp://x?src=${SRC_A}`, {
      notify: vi.fn(),
      log: vi.fn(),
      openPreview,
      requestAdultConsent: ask,
    });
    expect(res.ok).toBe(true);
    expect(ask).not.toHaveBeenCalled(); // ← 已同意 ⇒ 零弹框
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(openPreview).toHaveBeenCalledTimes(1);
    expect(openPreview.mock.calls[0][0].rows[0].entry?.mature).toBe(true);
  });

  it("确认：播放形态照常导航（播放本就不联网，fetch 桩零调用）", async () => {
    const fetchSpy = forbiddenFetch();
    const navigate = vi.fn();
    const ask = stubConsent(true);
    const res = await handleDeepLink("ppp://u/bilibili.vod/BV1", {
      hasPeer: always,
      navigate,
      notify: vi.fn(),
      log: vi.fn(),
      requestAdultConsent: ask,
    });
    expect(res.ok).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(store.getItem(ADULT_ENABLED_KEY)).toBe("1");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(String(navigate.mock.calls[0][0])).toContain("urn=ppp%3A%2F%2F");
  });

  it("无对话框宿主（deps 不给 requestAdultConsent）⇒ 直接拒绝，仍零抓取", async () => {
    const fetchSpy = forbiddenFetch();
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const notify = vi.fn();
    const res = await handleDeepLink(`ppp://x?src=${SRC_A}`, {
      notify,
      log: vi.fn(),
      openPreview,
    });
    expect(res).toEqual({ ok: false, reason: "adult-disabled" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(openPreview).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(ADULT_DISABLED_TEXT);
  });

  it("已同意：x/a 批量导入 ⇒ 每条 src 都带 adult（多源逐条独立）", async () => {
    setAdultEnabled(true);
    const URL_B = "https://example.com/b.json";
    stubFetch({ [URL_A]: doc("adult-a"), [URL_B]: doc("adult-b") });
    const plan = await fetchAndPlan(
      [URL_A, URL_B],
      `ppp://x?src=${SRC_A}&src=${SRC_A.replace("a.json", "b.json")}`,
      { adult: true, log: vi.fn() },
    );
    expect(plan.rows).toHaveLength(2);
    expect(plan.rows.every((r) => r.adult === true)).toBe(true);
    expect(plan.rows.map((r) => r.entry?.mature)).toEqual([true, true]);
  });

  it("非成人导入不受门禁影响（不弹框、照常抓取，但无 adult 标记）", async () => {
    setAdultEnabled(false);
    const fetchSpy = stubFetch({ [URL_A]: doc("plain") });
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const ask = stubConsent(true);
    const res = await handleDeepLink(`ppp://c?src=${SRC_A}`, {
      notify: vi.fn(),
      log: vi.fn(),
      openPreview,
      requestAdultConsent: ask,
    });
    expect(res.ok).toBe(true);
    expect(ask).not.toHaveBeenCalled(); // ← 非成人链接一次框都不弹
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const row = openPreview.mock.calls[0][0].rows[0];
    expect(row.adult).toBeUndefined();
    expect(row.entry?.mature).toBeUndefined();
    expect(previewNote(row).startsWith(ADULT_PREVIEW_TAG)).toBe(false);
    expect(store.getItem(ADULT_ENABLED_KEY)).toBe("0"); // 没弹框就绝不写「1」（未同意）
    expect(isAdultEnabled()).toBe(false);
  });
});

/* ---------------- 4. 已安装源：持久标记 + 门禁 ---------------- */

/** 一条成熟的成人源条目（`mature` 是唯一新增字段） */
function matureEntry(peerId: string): SourceEntry {
  return {
    peerId,
    name: `成人源 ${peerId}`,
    version: "1.0.0",
    origin: "https://example.com/a.json",
    tier: "L0",
    risk: "safe",
    description: "L0 静态源 · 0 条",
    capabilities: ["browse", "search", "detail", "playback"],
    verify: "ok",
    enabled: true,
    importedAt: Date.now(),
    mature: true,
  };
}

describe("已安装源的 adult 持久标记（写元数据 → 读回 → 门禁）", () => {
  it("经 x 导入的条目 adult ⇒ mature:true，写 flow.sources 后 loadSources() 仍保留", async () => {
    setAdultEnabled(true);
    stubFetch({ [URL_A]: doc("persist") });
    const plan = await fetchAndPlan([URL_A], `ppp://x?src=${SRC_A}`, {
      adult: true,
      log: vi.fn(),
    });
    const entry = plan.rows[0].entry as SourceEntry;
    expect(entry.mature).toBe(true);
    // installPlan 落盘的正是这条 entry（同一个 upsertSource 通道）
    upsertSource(entry);
    const back = loadSources().find((s) => s.peerId === "persist");
    expect(back?.mature).toBe(true);
  });

  it("成人源的可见性由隐藏模式决定，与 `adultEnabled` 无关（同意只在导入时问）", () => {
    store.setItem("flow.sources", JSON.stringify([matureEntry("adm")]));

    // 普通 / 无痕：成人源一律不可见
    setAdultEnabled(false);
    setMode("normal");
    expect(visibleSources().map((s) => s.peerId)).not.toContain("adm");
    expect(isSourceVisible("adm")).toBe(false);

    // 隐藏模式：可见、可用 —— 即使从未点过「已同意」（Kevin 2026-12-05 裁定）
    setMode("hidden");
    expect(visibleSources().map((s) => s.peerId)).toContain("adm");
    expect(isSourceVisible("adm")).toBe(true);
    expect(isSourceAvailable("adm")).toBe(true);

    // 反过来：已同意也不代表普通模式下可见
    setAdultEnabled(true);
    setMode("normal");
    expect(isSourceVisible("adm")).toBe(false);
  });

  it("非成人源不受同意状态影响（门禁只认 mature 标记）", () => {
    store.setItem(
      "flow.sources",
      JSON.stringify([{ ...matureEntry("plain-src"), mature: undefined }]),
    );
    setAdultEnabled(false);
    expect(isSourceVisible("plain-src")).toBe(true);
    expect(isSourceAvailable("plain-src")).toBe(true);
  });

  it("同意标记在预览→确认之间被清掉（触发点 ③）⇒ installPlan 拒绝落盘（零写入）", async () => {
    setAdultEnabled(true);
    stubFetch({ [URL_A]: doc("late-lock") });
    const plan = await fetchAndPlan([URL_A], `ppp://x?src=${SRC_A}`, {
      adult: true,
      log: vi.fn(),
    });
    setAdultEnabled(false);
    const writeSpy = vi.spyOn(store, "setItem");
    const summary = await installPlan(plan, { log: vi.fn() });
    expect(summary.ok).toBe(0);
    expect(summary.failed).toBe(1);
    expect(summary.reasons.join("")).toContain(ADULT_DISABLED_TEXT);
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("同意标记是独立 localStorage 键（不写进 flow.settings 对象）", () => {
    setAdultEnabled(true);
    expect(store.getItem(ADULT_ENABLED_KEY)).toBe("1");
    expect(store.getItem("flow.settings")).toBeNull();
    setAdultEnabled(false);
    expect(store.getItem(ADULT_ENABLED_KEY)).toBe("0");
  });
});

/* ---------------- 5. 同意对话框 store（触发点 ② 播放；导入时的一次性征询） ---------------- */

describe("用时同意 store（弹框往返 + 清标记立即锁）", () => {
  const PROMPT: AdultConsentPrompt = {
    title: "该链接标记为成人内容",
    source: "adm.example",
    confirmLabel: "我已知晓，继续播放",
  };

  it("确认：订阅者看到 prompt → settle(true) 写标记并 resolve true，弹框清空", async () => {
    const seen: (AdultConsentPrompt | null)[] = [];
    const off = subscribeAdultConsent((p) => seen.push(p));
    const pending = requestAdultConsent(PROMPT);
    expect(getAdultConsentPrompt()).toEqual(PROMPT); // 宿主据此渲染
    settleAdultConsent(true);
    expect(await pending).toBe(true);
    expect(getAdultConsentPrompt()).toBeNull();
    expect(seen).toEqual([PROMPT, null]); // 有待确认 → 无
    expect(store.getItem(ADULT_ENABLED_KEY)).toBe("1"); // 确认先落标记
    expect(isAdultEnabled()).toBe(true);
    off();
  });

  it("取消：resolve false、弹框清空、标记一个字节都不写（触发点 ② 播放被取消）", async () => {
    const pending = requestAdultConsent(PROMPT);
    settleAdultConsent(false);
    expect(await pending).toBe(false);
    expect(getAdultConsentPrompt()).toBeNull();
    expect(store.getItem(ADULT_ENABLED_KEY)).toBeNull();
    expect(isAdultEnabled()).toBe(false);
  });

  it("新征询会把上一个未决请求按取消收掉（不挂死、不串台）", async () => {
    const first = requestAdultConsent(PROMPT);
    const second = requestAdultConsent({ ...PROMPT, source: "other.example" });
    expect(await first).toBe(false); // 被顶掉 = 按取消处理
    expect(getAdultConsentPrompt()?.source).toBe("other.example");
    settleAdultConsent(false);
    expect(await second).toBe(false);
  });

  it("清标记只影响「导入是否需要再次确认」：可见性/可用性由隐藏模式决定", () => {
    store.setItem("flow.sources", JSON.stringify([matureEntry("adm")]));
    setAdultEnabled(true);
    expect(isSourceAvailable("adm")).toBe(true);
    expect(isMatureLocked({ mature: true })).toBe(false);

    let wakes = 0;
    const off = subscribeAdult(() => {
      wakes += 1;
    });
    setAdultEnabled(false); // 导入路径上的「未同意」状态（UI 不提供手动关闭入口）
    off();

    expect(wakes).toBe(1); // 源列表 / 片库据此立刻重渲染
    // 但可见性/可用性**不再**看同意标记（Kevin 2026-12-05：同意只在导入时问）——
    // 清标记只让「导入」重新需要确认，不会把已装好的源藏起来或禁用。
    expect(isMatureLocked({ mature: true })).toBe(true);
    setMode("hidden");
    expect(visibleSources().map((s) => s.peerId)).toContain("adm");
    expect(isSourceVisible("adm")).toBe(true);
    expect(isSourceAvailable("adm")).toBe(true);
    setMode("normal");
    expect(isSourceVisible("adm")).toBe(false);

    // 非成人源不受影响（门禁只认 mature 标记）
    store.setItem(
      "flow.sources",
      JSON.stringify([{ ...matureEntry("plain"), mature: undefined }]),
    );
    expect(isSourceAvailable("plain")).toBe(true);
  });
});

/* ---------------- 7. ppp v1.0.5：评级由源文档判定（只收紧不放宽） ---------------- */

describe("ppp v1.0.5 评级三档", () => {
  /** L0 文档：带 `peer.mature` */
  const l0 = (id: string, mature?: boolean) =>
    JSON.stringify({
      ppp: "1.0",
      peer: { id, name: `夹具 ${id}`, riskLevel: "safe", ...(mature === undefined ? {} : { mature }) },
      items: [],
    });

  /** manifest：一个插件 */
  const manifest = (protocol: "hpp" | "ppp") =>
    JSON.stringify({
      name: "清单夹具",
      plugins: [
        {
          id: `plugin-${protocol}`,
          name: `插件 ${protocol}`,
          version: "1.0.0",
          url: "https://example.com/plugin.js",
          protocol,
          riskLevel: "safe",
          priority: 10,
          enabled: true,
        },
      ],
    });

  it("L0 `peer.mature: true` + 未分级字母 ⇒ 仍然成人（文档判定优先）", async () => {
    stubFetch({ [URL_A]: l0("mature-l0", true) });
    const plan = await fetchAndPlan([URL_A], `ppp://c?src=${SRC_A}`, { log: vi.fn() });
    const row = plan.rows[0];
    expect(row.ok).toBe(true);
    expect(row.entry?.mature).toBe(true); // 源登记带成人标记
    expect(row.adult).toBe(true); // 与字母成人同门禁（预览警示 + 同意 + 隐藏模式）
  });

  it("L0 `peer.mature` 缺省 ⇒ 不误伤（仍按字母，普通源）", async () => {
    stubFetch({ [URL_A]: l0("plain-l0") });
    const plan = await fetchAndPlan([URL_A], `ppp://c?src=${SRC_A}`, { log: vi.fn() });
    expect(plan.rows[0].entry?.mature).toBeUndefined();
    expect(plan.rows[0].adult).toBeUndefined();
  });

  it("HPP 插件恒 NC-17：即使 riskLevel=safe（meta.mature=false）也按成人", async () => {
    stubFetch({ [URL_A]: manifest("hpp") });
    const plan = await fetchAndPlan([URL_A], `ppp://c?src=${SRC_A}`, { log: vi.fn() });
    const row = plan.rows[0];
    expect(row.ok).toBe(true);
    expect(row.entry?.risk).toBe("gray");
    expect(row.entry?.mature).toBe(true);
    expect(row.adult).toBe(true);
  });

  it("ppp 原生插件：正常接收（不再判 bad-payload），未声明成人则不收紧", async () => {
    stubFetch({ [URL_A]: manifest("ppp") });
    const plan = await fetchAndPlan([URL_A], `ppp://c?src=${SRC_A}`, { log: vi.fn() });
    const row = plan.rows[0];
    expect(row.ok).toBe(true); // v1.0.5 更正：ppp 不再是「无模块格式 / UNSUPPORTED」
    expect(row.entry?.risk).toBe("safe");
    expect(row.entry?.mature).toBeUndefined();
  });

  it("HPP 行在未同意成人时不得安装（与字母成人同门禁）", async () => {
    setAdultEnabled(false);
    stubFetch({ [URL_A]: manifest("hpp") });
    const plan = await fetchAndPlan([URL_A], `ppp://c?src=${SRC_A}`, { log: vi.fn() });
    expect(plan.rows.some((r) => r.adult === true)).toBe(true);
    const summary = await installPlan(plan, { log: vi.fn() });
    expect(summary.ok).toBe(0);
    expect(summary.reasons[0]).toContain("成人");
  });
});
