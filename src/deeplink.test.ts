// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * `ppp://b/` 深链单测（docs/深链协议ppp.md §六 D-7 / 原 v1 七条校验规则 + 边界）。
 *
 * 红线：**零网络、零存储** —— 全部走纯函数 `parseDeepLink`；`handleDeepLink` 只测
 * 「拒绝分级反馈」分支（这些分支在取到 URL 之后立刻返回，本来就不会发请求），
 * 这里再用一个必炸的 `fetch` 桩把「拒绝不得发起任何网络请求」钉死。
 */
import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

// 哈希校验用 Web Crypto；vitest 的 node 环境不保证暴露全局 crypto，显式补上
if (!(globalThis as { crypto?: unknown }).crypto) {
  (globalThis as { crypto?: unknown }).crypto = webcrypto;
}
import {
  FAIL_TEXT,
  MAX_HASH_BODY_BYTES,
  MAX_IMPORT_URL,
  MAX_PLAY_URL,
  MAX_SEGMENT,
  MAX_SOURCES,
  fetchAndPlan,
  handleDeepLink,
  installPlan,
  isPreviewable,
  parseDeepLink,
  type ImportPlan,
} from "./deeplink";

/** 演示源 A 在 fixture 档的 BROWSE_PEERS 里（缺省 hasPeer 用它） */
const KNOWN = "demo-a";
const KNOWN_ITEM = "demo-a-cat-series-01";

const always = () => true;
const never = () => false;

/** 按整串长度补齐（用未知参数 `pad`，两个形态都忽略它 → 只有「长度」这一条规则受影响） */
function pad(base: string, total: number): string {
  const sep = base.includes("?") ? "&" : "?";
  const head = `${base}${sep}pad=`;
  const need = total - head.length;
  if (need < 0) throw new Error(`base(${base.length}) 已超过 ${total}`);
  return head + "a".repeat(need);
}

const ok = (input: string, hasPeer = always) => parseDeepLink(input, hasPeer);

describe("播放形态（v1 §三 七条，顺序固定）", () => {
  it("① 新 URL 解析不了 ⇒ malformed", () => {
    expect(parseDeepLink("")).toEqual({ ok: false, reason: "malformed" });
    expect(parseDeepLink("ppp:// host/x")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDeepLink("   ")).toEqual({ ok: false, reason: "malformed" });
  });

  it("② 空 host（ppp:// 与 ppp:///item）⇒ malformed", () => {
    expect(ok("ppp://b/")).toEqual({ ok: false, reason: "malformed" });
    expect(ok("ppp:///item")).toEqual({ ok: false, reason: "malformed" });
  });

  it("② 非 ppp scheme ⇒ scheme（D-6/D-7，应用内不处理）", () => {
    for (const input of [
      `https://${KNOWN}/${KNOWN_ITEM}`,
      `http://${KNOWN}/${KNOWN_ITEM}`,
      "tauri://localhost/x",
      "file:///etc/passwd",
      "mailto:a@b.c",
    ]) {
      expect(parseDeepLink(input)).toEqual({ ok: false, reason: "scheme" });
    }
  });

  it("③ peerId / itemId 任一为空 ⇒ malformed", () => {
    expect(ok("ppp://b/peer")).toEqual({ ok: false, reason: "malformed" });
    expect(ok("ppp://b/demo-a/")).toEqual({ ok: false, reason: "malformed" });
    expect(ok(`ppp://b/${KNOWN}`)).toEqual({ ok: false, reason: "malformed" });
  });

  it("③ 多余段（ppp://b/a/b/c）⇒ malformed", () => {
    expect(ok("ppp://b/a/b/c")).toEqual({ ok: false, reason: "malformed" });
    expect(ok(`ppp://b/${KNOWN}/x/y/z`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("④ 百分号解码抛错（%ZZ）⇒ malformed", () => {
    expect(ok(`ppp://b/${KNOWN}/${KNOWN_ITEM}#%ZZ`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(ok(`ppp://b/${KNOWN}/it%em`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("③⑤ `//` 形态（ppp:///item、ppp://b/peer//item）⇒ malformed", () => {
    expect(ok(`ppp:///${KNOWN_ITEM}`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(ok(`ppp://b/${KNOWN}//item`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("⑥ peer 不存在 ⇒ unknown-peer（hasPeer 由调用方注入）", () => {
    expect(parseDeepLink(`ppp://b/nope/${KNOWN_ITEM}`, (id) => id === KNOWN)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
    expect(parseDeepLink(`ppp://b/nope/${KNOWN_ITEM}`, never)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
    // 缺省 hasPeer = fixture 档 BROWSE_PEERS（demo-a / demo-b）
    expect(parseDeepLink(`ppp://b/nope/${KNOWN_ITEM}`)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
  });

  it("⑦ 整串 2048 通过 / 2049 拒绝（其余规则都满足，只越长度线）", () => {
    const base = `ppp://b/${KNOWN}/${KNOWN_ITEM}`;
    const at2048 = pad(base, MAX_PLAY_URL);
    const at2049 = pad(base, MAX_PLAY_URL + 1);
    expect(at2048).toHaveLength(2048);
    expect(at2049).toHaveLength(2049);
    expect(parseDeepLink(at2048)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://b/${KNOWN}/${KNOWN_ITEM}`,
      peerId: KNOWN,
      itemId: KNOWN_ITEM,
    });
    expect(parseDeepLink(at2049)).toEqual({ ok: false, reason: "malformed" });
  });

  it("⑦ peerId 64 通过 / 65 拒绝（v1.0 core 的 PEER_ID_RE 口径）", () => {
    const at256 = `ppp://b/${"p".repeat(64)}/x`;
    const at257 = `ppp://b/${"p".repeat(65)}/x`;
    expect(parseDeepLink(at256, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://b/${"p".repeat(64)}/x`,
      peerId: "p".repeat(64),
      itemId: "x",
    });
    expect(parseDeepLink(at257, always)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("⑦ itemId 256 通过 / 257 拒绝", () => {
    const at256 = `ppp://b/peer/${"i".repeat(MAX_SEGMENT)}`;
    const at257 = `ppp://b/peer/${"i".repeat(MAX_SEGMENT + 1)}`;
    expect(parseDeepLink(at256, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://b/peer/${"i".repeat(MAX_SEGMENT)}`,
      peerId: "peer",
      itemId: "i".repeat(MAX_SEGMENT),
    });
    expect(parseDeepLink(at257, always)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("合法链接：urn / peerId / itemId / episodeId 都取得到", () => {
    expect(parseDeepLink(`ppp://b/${KNOWN}/${KNOWN_ITEM}`, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://b/${KNOWN}/${KNOWN_ITEM}`,
      peerId: KNOWN,
      itemId: KNOWN_ITEM,
    });
    expect(parseDeepLink(`ppp://b/${KNOWN}/${KNOWN_ITEM}#1-2`, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://b/${KNOWN}/${KNOWN_ITEM}#1-2`,
      peerId: KNOWN,
      itemId: KNOWN_ITEM,
      episodeId: "1-2",
    });
  });

  it("保留字 add / import 不作 peerId（优先当导入命令）", () => {
    expect(parseDeepLink(`ppp://add/${KNOWN_ITEM}`)).toEqual({
      ok: false,
      reason: "malformed", // 没有 src ⇒ 导入形态拒绝，而不是把它当 peerId
    });
    expect(parseDeepLink(`ppp://import/${KNOWN_ITEM}`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });
});

describe("导入形态（§三 七条）", () => {
  const L0 =
    "https%3A%2F%2Fcdn.jsdelivr.net%2Fgh%2Fco-drink%2Fppp_fanmingming%40main%2Fdist%2Ftv.json";
  const L1 =
    "https%3A%2F%2Fcdn.jsdelivr.net%2Fgh%2Fco-drink%2Fppp_bilibili%40main%2Fmanifest.json";

  it("① 没有 src ⇒ malformed；>5 个 ⇒ too-many；恰好 5 个 ⇒ 通过", () => {
    expect(parseDeepLink("ppp://b/a")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDeepLink("ppp://c?foo=1&v=2")).toEqual({
      ok: false,
      reason: "malformed",
    });
    const six = Array.from({ length: MAX_SOURCES + 1 }, () => `src=${L0}`).join("&");
    expect(parseDeepLink(`ppp://c?${six}`)).toEqual({
      ok: false,
      reason: "too-many",
    });
    const five = Array.from({ length: MAX_SOURCES }, (_, i) =>
      i === 1 ? `src=${L1}` : `src=${L0}`,
    ).join("&");
    const fiveRes = parseDeepLink(`ppp://c?${five}`);
    expect(fiveRes.ok).toBe(true);
    if (fiveRes.ok && fiveRes.kind === "import") {
      expect(fiveRes.urls).toHaveLength(MAX_SOURCES);
      expect(fiveRes.urls[1]).toContain("manifest.json");
    }
  });

  it("① 整串 4096 通过 / 4097 拒绝", () => {
    const base = `ppp://c?src=${L0}`;
    expect(parseDeepLink(pad(base, MAX_IMPORT_URL)).ok).toBe(true);
    expect(parseDeepLink(pad(base, MAX_IMPORT_URL + 1))).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("② src 只解一次：%ZZ 抛错 ⇒ malformed；双重编码 ⇒ malformed", () => {
    expect(parseDeepLink("ppp://add?src=%ZZ")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDeepLink(`ppp://add?src=${L0}&src=%E4%B8%AD`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    // 双重编码：解一次后仍是 `https%3A%2F%2F…`，不是合法 URL ⇒ malformed（没有第二次解码）
    const doubleEncoded = encodeURIComponent(
      "https%3A%2F%2Fcdn.jsdelivr.net%2Fa.json",
    );
    expect(parseDeepLink(`ppp://add?src=${doubleEncoded}`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    // 空 src 值
    expect(parseDeepLink("ppp://add?src=")).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("③ 只接受 https：http / file / data ⇒ insecure", () => {
    const cases = [
      "http%3A%2F%2Fexample.com%2Fa.json",
      "file%3A%2F%2F%2Fetc%2Fpasswd",
      "data%3Atext%2Fjson%2C%7B%7D",
      "ftp%3A%2F%2Fexample.com%2Fa",
      "ws%3A%2F%2Fexample.com%2Fa",
    ];
    for (const src of cases) {
      expect(parseDeepLink(`ppp://c?src=${src}`)).toEqual({
        ok: false,
        reason: "insecure",
      });
    }
  });

  it("③ 拒绝 userinfo / 字面 IP / 回环 / 内网 / 单标签主机", () => {
    const cases = [
      "https%3A%2F%2Fuser%3Apass%40example.com%2Fa.json", // userinfo
      "https%3A%2F%2F1.2.3.4%2Fa.json", // 字面公网 IP
      "https%3A%2F%2F127.0.0.1%2Fa.json", // 回环
      "https%3A%2F%2F192.168.1.5%2Fa.json", // 内网
      "https%3A%2F%2F10.0.0.1%2Fa.json",
      "https%3A%2F%2F%5B%3A%3A1%5D%2Fa.json", // IPv6 回环
      "https%3A%2F%2Flocalhost%2Fa.json",
      "https%3A%2F%2Fnas.local%2Fa.json",
      "https%3A%2F%2Frouter%2Fa.json", // 单标签主机
    ];
    for (const src of cases) {
      expect(parseDeepLink(`ppp://c?src=${src}`)).toEqual({
        ok: false,
        reason: "insecure",
      });
    }
  });

  it("真实样例（D-4 的两条 src）解析通过且只解一次", () => {
    const res = parseDeepLink(`ppp://c?src=${L0}&src=${L1}`);
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === "import") {
      expect(res.urls).toEqual([
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json",
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json",
      ]);
    }
  });

  it("废止（v0.7.1）：ppp://add 不再是导入命令 ⇒ malformed；未知参数与 path/fragment 照旧忽略", () => {
    // 裁决二（2026-12-05，无历史数据故不做兼容）：`add` 直接拒，不留兼容层
    expect(parseDeepLink(`ppp://add?src=${L0}`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDeepLink("ppp://add")).toEqual({
      ok: false,
      reason: "malformed",
    });
    // 覆盖点保留（换 `a` 形式）：未知参数（label / v）忽略
    const res = parseDeepLink(`ppp://c?label=x&v=1&src=${L0}`);
    expect(res).toEqual({
      ok: true,
      kind: "import",
      urls: [
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json",
      ],
    });
    // query 之外的段（path / fragment）不参与 src 提取
    // v1.0：fragment 必须在 query **之前**（`…#ep?params`），`?src=…#frag` 属语法非法
    expect(parseDeepLink(`ppp://b/peer/x#frag?src=${L0}`, always).ok).toBe(true);
    expect(parseDeepLink(`ppp://b/peer/x?src=${L0}#frag`).ok).toBe(false);
  });
});

describe("handleDeepLink 分级反馈（D-6 / D-7）", () => {
  const fetchSpy = vi.fn(() => {
    throw new Error("拒绝路径不得发起网络请求");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function harness() {
    vi.stubGlobal("fetch", fetchSpy);
    fetchSpy.mockClear();
    const notify = vi.fn();
    const log = vi.fn();
    const navigate = vi.fn();
    return { notify, log, navigate };
  }

  it("非 ppp scheme ⇒ 返回 scheme，只打一行日志，不弹提示、不请求", async () => {
    const { notify, log, navigate } = harness();
    const res = await handleDeepLink("https://example.com/a.json", {
      notify,
      log,
      navigate,
    });
    expect(res).toEqual({ ok: false, reason: "scheme" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("malformed ⇒ 弹一次「链接格式不正确」，零请求", async () => {
    const { notify, log } = harness();
    const res = await handleDeepLink("ppp://b/", { notify, log });
    expect(res).toEqual({ ok: false, reason: "malformed" });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(FAIL_TEXT.malformed);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unknown-peer ⇒ 弹一次「未导入该源」，零请求", async () => {
    const { notify, log } = harness();
    const res = await handleDeepLink("ppp://b/nope/some-item", {
      notify,
      log,
      hasPeer: () => false,
    });
    expect(res).toEqual({ ok: false, reason: "unknown-peer" });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(FAIL_TEXT["unknown-peer"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("导入形态没有预览宿主 ⇒ 不抓取（绝不静默安装的前提）", async () => {
    const { notify, log, navigate } = harness();
    const res = await handleDeepLink(
      "ppp://c?src=https%3A%2F%2Fcdn.jsdelivr.net%2Fa.json",
      { notify, log, navigate },
    );
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === "import") expect(res.plan).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("合法播放形态 ⇒ 切到既有路由 /?urn=…", async () => {
    const { notify, log, navigate } = harness();
    const res = await handleDeepLink(`ppp://b/${KNOWN}/${KNOWN_ITEM}#1-2`, {
      notify,
      log,
      navigate,
      hasPeer: () => true,
    });
    expect(res.ok).toBe(true);
    expect(navigate).toHaveBeenCalledWith(
      `/?urn=${encodeURIComponent(`ppp://b/${KNOWN}/${KNOWN_ITEM}#1-2`)}`,
    );
    expect(notify).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/**
 * `ppp://b/` 的两种职责（Zang 2026-12-05 裁决后）：
 *   - `ppp://c/<host>/<path>`：导入（`i` 标记，Kevin 给的形态，无哈希）；
 *   - `ppp://c?src=…[&sha256=…]`：导入主形态（可带内容哈希）；
 *   - **其余（含带点号的 host）一律是条目分享** —— 「host 含 `.` 即导入」的
 *     scheme-swap 分支已删除（`bilibili.vod` / `hghub.huangguo` 都是现役 peerId）。
 */
describe("ppp v0.4 导入形态", () => {
  it("i 标记：ppp://c/<host>/<path> 还原成 https", () => {
    expect(
      parseDeepLink(
        "ppp://c/cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json",
      ),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: [
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json",
      ],
    });
  });

  it("带点号的 host 是 peerId，不是导入（scheme-swap 分支已删除）", () => {
    // ① 条目分享：itemId 大小写保真
    expect(parseDeepLink("ppp://b/bilibili.vod/BV1Mr1ezGEva", always)).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://b/bilibili.vod/BV1Mr1ezGEva",
      peerId: "bilibili.vod",
      itemId: "BV1Mr1ezGEva",
    });
    // ② 条目分享带 episodeId
    expect(parseDeepLink("ppp://b/hghub.huangguo/42#1", always)).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://b/hghub.huangguo/42#1",
      peerId: "hghub.huangguo",
      itemId: "42",
      episodeId: "1",
    });
    // ③ 带点 host 但 peer 不存在 ⇒ unknown-peer（而不是当成 https 去抓）
    expect(parseDeepLink("ppp://b/nope.vod/x", never)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
  });

  it("query 原样透传", () => {
    expect(parseDeepLink("ppp://c/example.com/s.json?v=1")).toEqual({
      ok: true,
      kind: "import",
      urls: ["https://example.com/s.json?v=1"],
    });
  });

  it("i 标记缺 path ⇒ malformed", () => {
    expect(parseDeepLink("ppp://c/").ok).toBe(false);
    expect(parseDeepLink("ppp://b/i")).toEqual({ ok: false, reason: "malformed" });
  });

  it("回环 / 字面 IP ⇒ insecure", () => {
    expect(parseDeepLink("ppp://c/127.0.0.1/x.json")).toEqual({
      ok: false,
      reason: "insecure",
    });
  });

  it("fragment 不得携带 ⇒ malformed", () => {
    expect(parseDeepLink("ppp://c/example.com/x.json#frag")).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("废止（v0.7.1）：ppp://import?url=… 不再是导入命令 ⇒ malformed", () => {
    // 裁决二（2026-12-05，无历史数据故不做兼容）：`import` 与 `add` 一并废止
    expect(
      parseDeepLink("ppp://import?url=https%3A%2F%2Fexample.com%2Fm.json"),
    ).toEqual({ ok: false, reason: "malformed" });
    // 旧 src 形态同样废止
    expect(
      parseDeepLink("ppp://import?src=https%3A%2F%2Fexample.com%2Fm.json"),
    ).toEqual({ ok: false, reason: "malformed" });
  });
});

/**
 * ppp v0.5 §3.8 规则 4（联调 J-6）：`ppp://c?src=…&sha256=<64HEX>` 的**内容哈希**门。
 *  - 解析期：格式不符 ⇒ `sha256-invalid`，整条拒绝且**零网络**；
 *  - 抓取期：先过「响应可用性」三门（非 2xx / 非 JSON ct / 0B 或 >1MiB ⇒ `upstream-error`，
 *    **不进哈希比对**），三门都过才对**原始字节**算 SHA-256；
 *  - 不匹配 ⇒ `hash-mismatch`：**不再抛错**，返回带 `{declared, actual}` 的可预览结果
 *    （`ok:false`，默认阻断，预览里可显式覆盖）；
 *  - 逐条独立：一条不符只废一条；
 *  - `i` 形式 query 里的 `sha256` 属**源地址**，不当协议参数。
 */
describe("§3.8 a 形式 sha256 内容哈希（J-6）", () => {
  const SRC_A = "https%3A%2F%2Fexample.com%2Fa.json";
  const URL_A = "https://example.com/a.json";
  const URL_B = "https://example.com/b.json";
  const ZERO64 = "0".repeat(64);
  const LOWER64 = "ab".repeat(32);

  /** 最小合法 L0 静态档（`isStaticDoc` 只要求 items[] + peer.id，且不带 plugins） */
  const doc = (id: string) =>
    JSON.stringify({
      ppp: "0.2",
      peer: { id, name: `哈希夹具 ${id}`, riskLevel: "safe" },
      items: [],
    });

  /** 正文 → 小写 hex SHA-256（与被测实现同一口径：Web Crypto + 原始 UTF-8 字节） */
  async function digest(text: string): Promise<string> {
    const buf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    );
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  /** 按 URL 返回固定正文的 fetch 桩：**零真实网络**；正文一律带 JSON content-type
   *  （`new Response(字符串)` 默认 `text/plain`，会被 §3.8 的「响应可用性」三门按
   *   非 JSON 判成 `upstream-error`，不是本组用例要钉的哈希行为） */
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

  const lines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => String(c[0]));

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("解析：合法 64 位 hex 通过并归一为小写；不带 sha256 则不声明", () => {
    expect(
      parseDeepLink(`ppp://c?src=${SRC_A}&sha256=${LOWER64.toUpperCase()}`),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: [URL_A],
      sha256: LOWER64,
    });
    // 不带 sha256 ⇒ 没有该字段（不校验）
    expect(parseDeepLink(`ppp://c?src=${SRC_A}`)).toEqual({
      ok: true,
      kind: "import",
      urls: [URL_A],
    });
    // `import` 已废止（v0.7.1）：同一条带 sha256 的链接走 `import` ⇒ 整条拒
    expect(
      parseDeepLink(`ppp://import?src=${SRC_A}&sha256=${LOWER64}`),
    ).toEqual({ ok: false, reason: "malformed" });
  });

  it("解析：非法格式（长度 / 非 hex / 空值 / 矛盾值）⇒ 整条 sha256-invalid", () => {
    const bad = [
      "0".repeat(63), // 少一位
      "0".repeat(65), // 多一位
      "0".repeat(32), // 只有一半
      "z".repeat(64), // 非 hex
      "0".repeat(63) + "g", // 末位非 hex
      "0".repeat(63) + "G", // 大写也不行（只能是 hex 字符）
      "", // `sha256=` 空值
      " ".repeat(64), // 长度对但不是 hex
      "0".repeat(32) + "%2", // 非法 pct（解码抛错）
      `${LOWER64.slice(0, 63)}`, // 恰好 63
    ];
    for (const v of bad) {
      expect(parseDeepLink(`ppp://c?src=${SRC_A}&sha256=${v}`)).toEqual({
        ok: false,
        reason: "sha256-invalid",
      });
    }
    // 只给参数名不给值
    expect(parseDeepLink(`ppp://c?src=${SRC_A}&sha256`)).toEqual({
      ok: false,
      reason: "sha256-invalid",
    });
    // 同名参数给两个互相矛盾的哈希 ⇒ 不可判定，拒绝
    expect(
      parseDeepLink(
        `ppp://c?src=${SRC_A}&sha256=${"0".repeat(64)}&sha256=${"1".repeat(64)}`,
      ),
    ).toEqual({ ok: false, reason: "sha256-invalid" });
    // 重复但相同 ⇒ 合法
    expect(
      parseDeepLink(
        `ppp://c?src=${SRC_A}&sha256=${LOWER64}&sha256=${LOWER64.toUpperCase()}`,
      ),
    ).toEqual({ ok: true, kind: "import", urls: [URL_A], sha256: LOWER64 });
  });

  it("sha256-invalid ⇒ 零网络、弹一次提示、日志带原因", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("拒绝路径不得发起网络请求");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const notify = vi.fn();
    const log = vi.fn();
    const res = await handleDeepLink(
      `ppp://c?src=${SRC_A}&sha256=${"0".repeat(63)}`,
      { notify, log },
    );
    expect(res).toEqual({ ok: false, reason: "sha256-invalid" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(FAIL_TEXT["sha256-invalid"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(lines(log)[0]).toContain("sha256-invalid");
  });

  it("抓取后先算哈希：匹配 ⇒ 通过（可预览），日志写「哈希校验通过」", async () => {
    const body = doc("hash-ok");
    const fetchSpy = stubFetch({ [URL_A]: body });
    const log = vi.fn();
    const plan = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: await digest(body),
      log,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(plan.rows).toHaveLength(1);
    const row = plan.rows[0];
    expect(row.ok).toBe(true);
    expect(row.tier).toBe("L0");
    expect(row.entry?.peerId).toBe("hash-ok");
    expect(row.payload?.kind).toBe("L0");
    const text = lines(log).join("\n");
    expect(text).toContain("哈希校验通过");
    expect(text).toContain("一致");
  });

  it("不匹配 ⇒ hash-mismatch：不抛错、返回 {declared, actual} 可预览、默认不安装", async () => {
    const body = doc("hash-bad");
    const fetchSpy = stubFetch({ [URL_A]: body });
    const log = vi.fn();
    const plan = await fetchAndPlan([URL_A], `ppp://c?src=${SRC_A}`, {
      sha256: ZERO64,
      log,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const row = plan.rows[0];
    expect(row).toMatchObject({ url: URL_A, ok: false, reason: "hash-mismatch" });
    // 新契约：不匹配**不再抛错**，返回带两组哈希的可预览结果（`ok=false` 默认阻断）
    expect(row.hashMismatch).toEqual({
      declared: ZERO64,
      actual: await digest(body),
    });
    expect(row.entry?.peerId).toBe("hash-bad");
    expect(row.payload?.kind).toBe("L0");
    expect(isPreviewable(row)).toBe(true);
    const text = lines(log).join("\n");
    expect(text).toContain("哈希校验：声明 000000000000…");
    expect(text).toContain("→ 不匹配，默认阻断（hash-mismatch）");
    expect(text).toContain("hash-mismatch");
    expect(text).not.toContain("哈希校验通过");

    // 默认阻断：installPlan 对该行只计 failed，零存储写入、零「已导入」
    const writes: string[] = [];
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: (key: string) => {
        writes.push(key);
      },
      removeItem: () => undefined,
    });
    const summary = await installPlan(plan, { log });
    expect(summary).toMatchObject({ ok: 0, failed: 1 });
    expect(summary.reasons.join("")).toContain("哈希校验不匹配");
    expect(writes).toEqual([]);
  });

  it("错误哈希走完整链路：进预览待显式覆盖、日志有哈希校验行且无「已导入」", async () => {
    stubFetch({ [URL_A]: doc("hash-link") });
    const notify = vi.fn();
    const log = vi.fn();
    const openPreview = vi.fn<(plan: ImportPlan) => void>();
    const res = await handleDeepLink(
      `ppp://c?src=${SRC_A}&sha256=${ZERO64}`,
      { notify, log, openPreview },
    );
    expect(res.ok).toBe(true);
    // 新契约：哈希不符的行**可预览**（默认阻断、默认不勾选，点了「仍要导入」才覆盖）
    expect(openPreview).toHaveBeenCalledTimes(1);
    const shown = openPreview.mock.calls[0][0];
    expect(shown.rows).toHaveLength(1);
    expect(shown.rows[0]).toMatchObject({
      ok: false,
      reason: "hash-mismatch",
    });
    expect(shown.rows[0].hashMismatch?.declared).toBe(ZERO64);
    const text = lines(log).join("\n");
    expect(text).toContain("→ import（1 个 src）");
    expect(text).toContain("抓取完成：可预览 0 · 失败 0 · 哈希不一致待覆盖 1");
    expect(text).toContain("哈希校验：声明 000000000000…");
    expect(text).toContain("hash-mismatch");
    expect(text).not.toContain("已导入");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toContain("内容哈希不一致");
  });

  it("多 src 逐条独立：一条不符只废那一条，其余照常可预览", async () => {
    const bodyA = doc("hash-a");
    const bodyB = doc("hash-b");
    stubFetch({ [URL_A]: bodyA, [URL_B]: bodyB });
    const log = vi.fn();
    // 规范只允许一个 sha256 ⇒ 同一声明值逐条套用：只有与它一致的那条通过
    const plan = await fetchAndPlan([URL_A, URL_B], "ppp://c?src=…", {
      sha256: await digest(bodyB),
      log,
    });
    expect(plan.rows).toHaveLength(2);
    expect(plan.rows[0]).toMatchObject({
      url: URL_A,
      ok: false,
      reason: "hash-mismatch",
    });
    expect(plan.rows[1]).toMatchObject({ url: URL_B, ok: true, tier: "L0" });
    expect(plan.rows[1].entry?.peerId).toBe("hash-b");
    expect(lines(log).join("\n")).toContain("哈希校验：声明");
  });

  it("i 形式：query 里的 sha256 属源地址，不当协议参数", () => {
    // 非法哈希值也不拒绝——它是源地址 query 的一部分，协议层原样透传
    expect(
      parseDeepLink(`ppp://c/example.com/a.json?sha256=not-a-hash`),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: ["https://example.com/a.json?sha256=not-a-hash"],
    });
    // 即使长得像合法 64 hex，也不当协议参数（不做格式门、不进校验）
    expect(
      parseDeepLink(`ppp://c/example.com/a.json?sha256=${ZERO64}`),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: [`https://example.com/a.json?sha256=${ZERO64}`],
    });
    // scheme-swap 已废：带点号 host 不再是导入形态（见上一组「带点号的 host 是 peerId」）
  });
});

/**
 * v0.7.1 关键契约（本单新增 8 条）：单字母保留 host / 带点号 peerId 的条目分享 /
 * 抓取「响应可用性」三门（`upstream-error` **不进哈希比对**，`crypto.subtle.digest` 零调用）/
 * 哈希不匹配默认阻断 + `override` 显式覆盖。
 */
describe("v0.7.1 关键契约（新增 8 条）", () => {
  const URL_A = "https://example.com/a.json";
  const ZERO64 = "0".repeat(64);

  /** 最小合法 L0 静态档（`isStaticDoc` 只要求 items[] + peer.id） */
  const doc = (id: string) =>
    JSON.stringify({
      ppp: "0.2",
      peer: { id, name: `覆盖夹具 ${id}`, riskLevel: "safe" },
      items: [],
    });

  /** 正文 → 小写 hex SHA-256（Web Crypto + 原始 UTF-8 字节，与被测实现同口径） */
  async function digest(text: string): Promise<string> {
    const buf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    );
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  /** 把 `crypto.subtle.digest` 换成**可计数的透传桩**（真哈希照算，只数调用次数） */
  function spyDigest() {
    const real = globalThis.crypto;
    const bound = real.subtle.digest.bind(real.subtle);
    const fn = vi.fn((...args: unknown[]) =>
      (bound as (...a: unknown[]) => Promise<ArrayBuffer>)(...args),
    );
    vi.stubGlobal("crypto", {
      subtle: { digest: fn },
      getRandomValues: real.getRandomValues.bind(real),
    } as unknown as Crypto);
    return fn;
  }

  /** 日志桩 → 全文（断言用） */
  const logText = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => String(c[0])).join("\n");

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("① ppp://b/bilibili.vod/BV1Mr1ezGEva ⇒ play（peerId 带点、itemId 大小写保真）", () => {
    expect(parseDeepLink("ppp://b/bilibili.vod/BV1Mr1ezGEva", always)).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://b/bilibili.vod/BV1Mr1ezGEva",
      peerId: "bilibili.vod",
      itemId: "BV1Mr1ezGEva",
    });
  });

  it("② ppp://b/hghub.huangguo/42#1 ⇒ play 且 episodeId=1", () => {
    expect(parseDeepLink("ppp://b/hghub.huangguo/42#1", always)).toEqual({
      ok: true,
      kind: "play",
      urn: "ppp://b/hghub.huangguo/42#1",
      peerId: "hghub.huangguo",
      itemId: "42",
      episodeId: "1",
    });
  });

  it("③ 单字母非保留 host（ppp://y/demo-a/item）⇒ malformed（保留路由空间，不进条目寻址）", () => {
    expect(parseDeepLink("ppp://y/demo-a/item")).toEqual({
      ok: false,
      reason: "malformed",
    });
    // 注入 hasPeer 也不放行 —— 单字母 host 一律不解析成 play
    expect(parseDeepLink("ppp://y/demo-a/item", always)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("④ 非 2xx ⇒ upstream-error，且 crypto.subtle.digest 调用次数 = 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>bad gateway</html>", {
            status: 502,
            headers: { "content-type": "text/html" },
          }),
      ),
    );
    const digestSpy = spyDigest();
    const log = vi.fn();
    const plan = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: ZERO64,
      log,
    });
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({
      url: URL_A,
      ok: false,
      reason: "upstream-error",
    });
    // 抓取失败不进哈希比对：一次 digest 都没算
    expect(digestSpy).toHaveBeenCalledTimes(0);
    expect(logText(log)).toContain("upstream-error");
    expect(logText(log)).toContain("不参与哈希校验");
    expect(logText(log)).not.toContain("哈希校验：声明");
  });

  it("⑤ content-type: text/html ⇒ upstream-error，且零 digest", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(doc("html-doc"), {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      ),
    );
    const digestSpy = spyDigest();
    const log = vi.fn();
    const plan = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: ZERO64,
      log,
    });
    expect(plan.rows[0]).toMatchObject({
      ok: false,
      reason: "upstream-error",
    });
    expect(digestSpy).toHaveBeenCalledTimes(0);
    expect(logText(log)).toContain("text/html");
    expect(logText(log)).toContain("不参与哈希校验");
  });

  it("⑥ 空 content-type 或 0 字节 ⇒ upstream-error，且零 digest", async () => {
    const digestSpy = spyDigest();
    // ① 空 content-type：正文走字节数组 ⇒ Response 不会自动补 text/plain
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new TextEncoder().encode('{"ppp":"0.2"}'), {
            status: 200,
          }),
      ),
    );
    const logA = vi.fn();
    const planA = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: ZERO64,
      log: logA,
    });
    expect(planA.rows[0]).toMatchObject({
      ok: false,
      reason: "upstream-error",
    });
    expect(logText(logA)).toContain("HTTP 200 / (空)");

    // ② 0 字节：content-type 正常，体是空的
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array(0), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const logB = vi.fn();
    const planB = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: ZERO64,
      log: logB,
    });
    expect(planB.rows[0]).toMatchObject({
      ok: false,
      reason: "upstream-error",
    });
    expect(logText(logB)).toContain("/ 0B");
    // 两扇门都在算哈希之前：全程零 digest
    expect(digestSpy).toHaveBeenCalledTimes(0);
  });

  it("⑦ 响应体 > 1 MiB ⇒ upstream-error（构造大字符串，不真下载），且零 digest", async () => {
    const big = "x".repeat(MAX_HASH_BODY_BYTES + 1); // 1048577 B
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(big, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const digestSpy = spyDigest();
    const log = vi.fn();
    const plan = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: ZERO64,
      log,
    });
    expect(plan.rows[0]).toMatchObject({
      ok: false,
      reason: "upstream-error",
    });
    expect(logText(log)).toContain("1048577B");
    expect(digestSpy).toHaveBeenCalledTimes(0);
    expect(logText(log)).not.toContain("哈希校验：声明");
  });

  it("⑧ 哈希不匹配 ⇒ 默认不安装；override:true ⇒ 安装且日志含 override", async () => {
    const body = doc("override-peer");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(body, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const log = vi.fn();
    const plan = await fetchAndPlan([URL_A], "ppp://c?src=…", {
      sha256: ZERO64,
      log,
    });
    const row = plan.rows[0];
    expect(row).toMatchObject({ ok: false, reason: "hash-mismatch" });
    expect(row.hashMismatch).toEqual({
      declared: ZERO64,
      actual: await digest(body),
    });

    // ① 默认阻断：installPlan 没有成功项、零落盘
    const writes: string[] = [];
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: (key: string) => {
        writes.push(key);
      },
      removeItem: () => undefined,
    });
    const blockedLog = vi.fn();
    const blocked = await installPlan(plan, { log: blockedLog });
    expect(blocked).toMatchObject({ ok: 0, failed: 1 });
    expect(writes).toEqual([]);

    // ② 显式覆盖：装得上、日志带 override、覆盖字段随源元数据落盘
    row.override = true;
    const overrideLog = vi.fn();
    const done = await installPlan(plan, { log: overrideLog });
    expect(done).toMatchObject({ ok: 1, failed: 0 });
    const text = logText(overrideLog);
    expect(text).toContain("哈希不一致但用户显式覆盖");
    expect(text).toContain("override");
    expect(writes).toContain("flow.sources");
  });
});


/**
 * 导入地址镜像（`m=`）候选调度（ppp 0.3.0 契约，0.2.x 下按「可选字段」实现）。
 *
 * 钉的是**端到端**行为：`fetchAndPlan(urls, origin, { sha256, mirrors })` 里
 * `src → URI mirrors → 文档 mirrors` 的顺序、主 / 备 sha256 的不同处置、
 * 全失败时的域名清单，以及「有 mirrors 没 sha256 ⇒ 拒导」的破契约门。
 */
describe("导入地址镜像（m=）候选调度", () => {
  const SRC = "https://example.com/a.json";
  const M1 = "https://m1.example.com/a.json";
  const M2 = "https://m2.example.com/a.json";
  const ZERO64 = "0".repeat(64);

  const doc = (id: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      ppp: "0.2",
      peer: { id, name: `镜像夹具 ${id}`, riskLevel: "safe" },
      items: [],
      ...extra,
    });

  async function digest(text: string): Promise<string> {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  /** 按 URL 返回固定响应的 fetch 桩（零真实网络） */
  function stubFetch(byUrl: Record<string, { body: string; contentType?: string; status?: number }>) {
    const spy = vi.fn(async (input: unknown) => {
      const hit = byUrl[String(input)];
      if (!hit) return new Response("missing", { status: 404 });
      return new Response(hit.body, {
        status: hit.status ?? 200,
        headers: { "content-type": hit.contentType ?? "application/json" },
      });
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  /** 可计数的 digest 透传桩（真哈希照算，只数次数） */
  function spyDigest() {
    const real = globalThis.crypto;
    const bound = real.subtle.digest.bind(real.subtle);
    const fn = vi.fn((...args: unknown[]) =>
      (bound as (...a: unknown[]) => Promise<ArrayBuffer>)(...args),
    );
    vi.stubGlobal("crypto", {
      subtle: { digest: fn },
      getRandomValues: real.getRandomValues.bind(real),
    } as unknown as Crypto);
    return fn;
  }

  const logText = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => String(c[0])).join("\n");

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("src 成功时零额外请求（即使声明了镜像，fetch 计数 = 1）", async () => {
    const body = doc("mirror-skip");
    const fetchSpy = stubFetch({ [SRC]: { body } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: await digest(body),
      mirrors: [M1, M2],
      log,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ url: SRC, ok: true, tier: "L0" });
    expect(plan.rows[0].entry?.peerId).toBe("mirror-skip");
    expect(logText(log)).not.toContain("镜像命中");
  });

  it("src 404 ⇒ 依次试 URI mirrors，命中即止（后续镜像零请求）", async () => {
    const body = doc("via-m1");
    const fetchSpy = stubFetch({ [M1]: { body } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: await digest(body),
      mirrors: [M1, M2],
      log,
    });
    expect(fetchSpy.mock.calls.map((c) => String(c[0]))).toEqual([SRC, M1]);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ url: SRC, ok: true });
    expect(plan.rows[0].entry?.peerId).toBe("via-m1");
    const text = logText(log);
    expect(text).toContain("镜像命中：");
    expect(text).toContain(M1);
  });

  it("全部失败 ⇒ upstream-error，日志列出按尝试顺序去重后的域名", async () => {
    stubFetch({});
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: ZERO64,
      mirrors: [M1, M2],
      log,
    });
    expect(plan.rows[0]).toMatchObject({ url: SRC, ok: false, reason: "upstream-error" });
    const text = logText(log);
    expect(text).toContain("候选全部失败");
    expect(text).toContain("example.com");
    expect(text).toContain("m1.example.com");
    expect(text).toContain("m2.example.com");
    expect(text.indexOf("example.com")).toBeLessThan(text.indexOf("m1.example.com"));
  });

  it("主 src sha256 不符 ⇒ hash-mismatch（现有语义），且不再试镜像", async () => {
    const primary = doc("tampered");
    const mirror = doc("authentic");
    const fetchSpy = stubFetch({ [SRC]: { body: primary }, [M1]: { body: mirror } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: await digest(mirror), // 声明值 = 镜像内容 ⇒ 主 src 不符
      mirrors: [M1],
      log,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const row = plan.rows[0];
    expect(row).toMatchObject({ ok: false, reason: "hash-mismatch" });
    expect(row.hashMismatch?.declared).toBe(await digest(mirror));
    expect(row.hashMismatch?.actual).toBe(await digest(primary));
    expect(row.entry?.peerId).toBe("tampered");
    expect(isPreviewable(row)).toBe(true); // 预览里仍可显式覆盖
    expect(logText(log)).not.toContain("镜像失效");
  });

  it("镜像 sha256 不符 ⇒ 只记「镜像失效」并继续，后续候选通过即导入成功", async () => {
    const stale = doc("stale-on-m1");
    const good = doc("good-on-m2");
    stubFetch({ [M1]: { body: stale }, [M2]: { body: good } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: await digest(good),
      mirrors: [M1, M2],
      log,
    });
    const row = plan.rows[0];
    expect(row).toMatchObject({ url: SRC, ok: true });
    expect(row.entry?.peerId).toBe("good-on-m2");
    const text = logText(log);
    expect(text).toContain("镜像失效：m1.example.com");
    expect(text).not.toContain("hash-mismatch");
  });

  it("文档内 mirrors：拿到可解析 JSON 后追加到队尾，最终被采用", async () => {
    const staleWithMirrors = doc("stale", { mirrors: [M2] });
    const good = doc("doc-mirror-hit");
    const fetchSpy = stubFetch({ [M1]: { body: staleWithMirrors }, [M2]: { body: good } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: await digest(good),
      mirrors: [M1],
      log,
    });
    expect(plan.rows[0]).toMatchObject({ ok: true });
    expect(plan.rows[0].entry?.peerId).toBe("doc-mirror-hit");
    expect(fetchSpy.mock.calls.map((c) => String(c[0]))).toEqual([SRC, M1, M2]);
    const text = logText(log);
    expect(text).toContain("文档声明镜像");
    expect(text).toContain("doc-mirror");
  });

  it("非 JSON content-type / 0 字节的候选被跳过并继续下一个（零白算摘要）", async () => {
    const good = doc("after-bad-gates");
    const declared = await digest(good); // 先算好声明值，再装计数桩（否则会把这次也算进去）
    stubFetch({
      [SRC]: { body: "<html>bad gateway</html>", contentType: "text/html" },
      [M1]: { body: "" },
      [M2]: { body: good },
    });
    const digestSpy = spyDigest();
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      sha256: declared,
      mirrors: [M1, M2],
      log,
    });
    expect(plan.rows[0]).toMatchObject({ ok: true });
    expect(plan.rows[0].entry?.peerId).toBe("after-bad-gates");
    // 两次门失败（html / 0B）都在算哈希之前 ⇒ 只对通过的 M2 算了一次
    expect(digestSpy).toHaveBeenCalledTimes(1);
    const text = logText(log);
    expect(text).toContain("text/html");
    expect(text).toContain("/ 0B");
    expect(text).not.toContain("哈希校验：声明");
  });

  it("有 mirrors 但没 sha256 ⇒ 拒导 + 日志（不抓取、不静默放行）", async () => {
    const fetchSpy = stubFetch({ [SRC]: { body: doc("no-sha") } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, {
      mirrors: [M1],
      log,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(plan.rows[0]).toMatchObject({ ok: false, reason: "sha256-invalid" });
    expect(isPreviewable(plan.rows[0])).toBe(false);
    expect(logText(log)).toContain("mirrors 但未携带 sha256");
  });

  it("文档自带 mirrors 但深链没带 sha256 ⇒ 拒导 + 日志（破契约输入）", async () => {
    const body = doc("doc-with-mirrors", { mirrors: [M1] });
    stubFetch({ [SRC]: { body } });
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC], `ppp://c?src=${SRC}`, { log });
    expect(plan.rows[0]).toMatchObject({ ok: false, reason: "sha256-invalid" });
    expect(logText(log)).toContain("破契约");
    expect(logText(log)).toContain("拒导");
  });

  it("多 src 逐条独立：一条全失败、另一条照常成功（镜像列表共用，互不污染）", async () => {
    const OTHER = "https://other.example.com/b.json";
    const body = doc("multi-src");
    stubFetch({ [OTHER]: { body } }); // SRC 与 M1/M2 全部 404
    const log = vi.fn();
    const plan = await fetchAndPlan([SRC, OTHER], `ppp://c?src=${SRC}`, {
      sha256: await digest(body),
      mirrors: [M1, M2],
      log,
    });
    expect(plan.rows).toHaveLength(2);
    expect(plan.rows[0]).toMatchObject({ url: SRC, ok: false, reason: "upstream-error" });
    expect(plan.rows[1]).toMatchObject({ url: OTHER, ok: true });
    expect(plan.rows[1].entry?.peerId).toBe("multi-src");
  });
});

describe("备用域名落进源记录（Kevin 2026-12-09 A 件）", () => {
  const URL_M = "https://example.com/m.json";
  const SRC_M = encodeURIComponent(URL_M);

  const docOf = (id: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      ppp: "0.2",
      peer: { id, name: `镜像演示源 ${id}`, riskLevel: "safe" },
      ...extra,
      items: [
        {
          id: "e1",
          title: "条目",
          kind: "series",
          episodes: [
            {
              id: "ep1",
              title: "第 1 集",
              lines: [{ id: "l1", format: "hls", url: "https://v.example.com/1.m3u8" }],
            },
          ],
        },
      ],
    });

  async function digest(text: string): Promise<string> {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function stubFetch(body: string) {
    const spy = vi.fn(async () =>
      new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("URI 的 m= 写进 entry.mirrors（去尾斜杠、保序）", async () => {
    const body = docOf("mirror-src-a");
    stubFetch(body);
    const plan = await fetchAndPlan([URL_M], `ppp://w?src=${SRC_M}`, {
      sha256: await digest(body),
      mirrors: ["https://m1.example.com/", "https://m2.example.com"],
      log: vi.fn(),
    });
    expect(plan.rows[0].ok).toBe(true);
    expect(plan.rows[0].entry?.mirrors).toEqual([
      "https://m1.example.com",
      "https://m2.example.com",
    ]);
  });

  it("没有镜像 ⇒ 不写 mirrors 字段（旧记录形态不变）", async () => {
    const body = docOf("mirror-src-b");
    stubFetch(body);
    const plan = await fetchAndPlan([URL_M], `ppp://c?src=${SRC_M}`, { log: vi.fn() });
    expect(plan.rows[0].entry?.mirrors).toBeUndefined();
  });

  it("文档自带 mirrors 与 URI 镜像合并：URI 在前、文档在后、重复只留一次", async () => {
    const body = docOf("mirror-src-c", {
      mirrors: ["https://m2.example.com", "https://doc-only.example.com"],
    });
    stubFetch(body);
    const plan = await fetchAndPlan([URL_M], `ppp://w?src=${SRC_M}`, {
      sha256: await digest(body),
      mirrors: ["https://m1.example.com", "https://m2.example.com"],
      log: vi.fn(),
    });
    expect(plan.rows[0].entry?.mirrors).toEqual([
      "https://m1.example.com",
      "https://m2.example.com",
      "https://doc-only.example.com",
    ]);
  });
});
