/**
 * `ppp://` 深链单测（docs/深链协议ppp.md §六 D-7 / 原 v1 七条校验规则 + 边界）。
 *
 * 红线：**零网络、零存储** —— 全部走纯函数 `parseDeepLink`；`handleDeepLink` 只测
 * 「拒绝分级反馈」分支（这些分支在取到 URL 之后立刻返回，本来就不会发请求），
 * 这里再用一个必炸的 `fetch` 桩把「拒绝不得发起任何网络请求」钉死。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FAIL_TEXT,
  MAX_IMPORT_URL,
  MAX_PLAY_URL,
  MAX_SEGMENT,
  MAX_SOURCES,
  handleDeepLink,
  parseDeepLink,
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
    expect(ok("ppp://")).toEqual({ ok: false, reason: "malformed" });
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
    expect(ok("ppp://peer")).toEqual({ ok: false, reason: "malformed" });
    expect(ok("ppp://demo-a/")).toEqual({ ok: false, reason: "malformed" });
    expect(ok(`ppp://${KNOWN}`)).toEqual({ ok: false, reason: "malformed" });
  });

  it("③ 多余段（ppp://a/b/c）⇒ malformed", () => {
    expect(ok("ppp://a/b/c")).toEqual({ ok: false, reason: "malformed" });
    expect(ok(`ppp://${KNOWN}/x/y/z`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("④ 百分号解码抛错（%ZZ）⇒ malformed", () => {
    expect(ok(`ppp://${KNOWN}/${KNOWN_ITEM}#%ZZ`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(ok(`ppp://${KNOWN}/it%em`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("③⑤ `//` 形态（ppp:///item、ppp://peer//item）⇒ malformed", () => {
    expect(ok(`ppp:///${KNOWN_ITEM}`)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(ok(`ppp://${KNOWN}//item`)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("⑥ peer 不存在 ⇒ unknown-peer（hasPeer 由调用方注入）", () => {
    expect(parseDeepLink(`ppp://nope/${KNOWN_ITEM}`, (id) => id === KNOWN)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
    expect(parseDeepLink(`ppp://nope/${KNOWN_ITEM}`, never)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
    // 缺省 hasPeer = fixture 档 BROWSE_PEERS（demo-a / demo-b）
    expect(parseDeepLink(`ppp://nope/${KNOWN_ITEM}`)).toEqual({
      ok: false,
      reason: "unknown-peer",
    });
  });

  it("⑦ 整串 2048 通过 / 2049 拒绝（其余规则都满足，只越长度线）", () => {
    const base = `ppp://${KNOWN}/${KNOWN_ITEM}`;
    const at2048 = pad(base, MAX_PLAY_URL);
    const at2049 = pad(base, MAX_PLAY_URL + 1);
    expect(at2048).toHaveLength(2048);
    expect(at2049).toHaveLength(2049);
    expect(parseDeepLink(at2048)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://${KNOWN}/${KNOWN_ITEM}`,
      peerId: KNOWN,
      itemId: KNOWN_ITEM,
    });
    expect(parseDeepLink(at2049)).toEqual({ ok: false, reason: "malformed" });
  });

  it("⑦ peerId 256 通过 / 257 拒绝", () => {
    const at256 = `ppp://${"p".repeat(MAX_SEGMENT)}/x`;
    const at257 = `ppp://${"p".repeat(MAX_SEGMENT + 1)}/x`;
    expect(parseDeepLink(at256, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://${"p".repeat(MAX_SEGMENT)}/x`,
      peerId: "p".repeat(MAX_SEGMENT),
      itemId: "x",
    });
    expect(parseDeepLink(at257, always)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("⑦ itemId 256 通过 / 257 拒绝", () => {
    const at256 = `ppp://peer/${"i".repeat(MAX_SEGMENT)}`;
    const at257 = `ppp://peer/${"i".repeat(MAX_SEGMENT + 1)}`;
    expect(parseDeepLink(at256, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://peer/${"i".repeat(MAX_SEGMENT)}`,
      peerId: "peer",
      itemId: "i".repeat(MAX_SEGMENT),
    });
    expect(parseDeepLink(at257, always)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("合法链接：urn / peerId / itemId / episodeId 都取得到", () => {
    expect(parseDeepLink(`ppp://${KNOWN}/${KNOWN_ITEM}`, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://${KNOWN}/${KNOWN_ITEM}`,
      peerId: KNOWN,
      itemId: KNOWN_ITEM,
    });
    expect(parseDeepLink(`ppp://${KNOWN}/${KNOWN_ITEM}#1-2`, always)).toEqual({
      ok: true,
      kind: "play",
      urn: `ppp://${KNOWN}/${KNOWN_ITEM}#1-2`,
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
    expect(parseDeepLink("ppp://add")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(parseDeepLink("ppp://add?foo=1&v=2")).toEqual({
      ok: false,
      reason: "malformed",
    });
    const six = Array.from({ length: MAX_SOURCES + 1 }, () => `src=${L0}`).join("&");
    expect(parseDeepLink(`ppp://add?${six}`)).toEqual({
      ok: false,
      reason: "too-many",
    });
    const five = Array.from({ length: MAX_SOURCES }, (_, i) =>
      i === 1 ? `src=${L1}` : `src=${L0}`,
    ).join("&");
    const fiveRes = parseDeepLink(`ppp://add?${five}`);
    expect(fiveRes.ok).toBe(true);
    if (fiveRes.ok && fiveRes.kind === "import") {
      expect(fiveRes.urls).toHaveLength(MAX_SOURCES);
      expect(fiveRes.urls[1]).toContain("manifest.json");
    }
  });

  it("① 整串 4096 通过 / 4097 拒绝", () => {
    const base = `ppp://add?src=${L0}`;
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
      expect(parseDeepLink(`ppp://add?src=${src}`)).toEqual({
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
      expect(parseDeepLink(`ppp://add?src=${src}`)).toEqual({
        ok: false,
        reason: "insecure",
      });
    }
  });

  it("真实样例（D-4 的两条 src）解析通过且只解一次", () => {
    const res = parseDeepLink(`ppp://add?src=${L0}&src=${L1}`);
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === "import") {
      expect(res.urls).toEqual([
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json",
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json",
      ]);
    }
  });

  it("import 是 add 的同义保留字；未知参数（label / v）忽略", () => {
    const res = parseDeepLink(`ppp://import?label=x&v=1&src=${L0}`);
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === "import") expect(res.urls).toHaveLength(1);
    // query 之外的段（path / fragment）不参与 src 提取
    expect(parseDeepLink(`ppp://add/x?src=${L0}#frag`).ok).toBe(true);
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
    const res = await handleDeepLink("ppp://", { notify, log });
    expect(res).toEqual({ ok: false, reason: "malformed" });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(FAIL_TEXT.malformed);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unknown-peer ⇒ 弹一次「未导入该源」，零请求", async () => {
    const { notify, log } = harness();
    const res = await handleDeepLink("ppp://nope/some-item", {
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
      "ppp://add?src=https%3A%2F%2Fcdn.jsdelivr.net%2Fa.json",
      { notify, log, navigate },
    );
    expect(res.ok).toBe(true);
    if (res.ok && res.kind === "import") expect(res.plan).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("合法播放形态 ⇒ 切到既有路由 /?urn=…", async () => {
    const { notify, log, navigate } = harness();
    const res = await handleDeepLink(`ppp://${KNOWN}/${KNOWN_ITEM}#1-2`, {
      notify,
      log,
      navigate,
      hasPeer: () => true,
    });
    expect(res.ok).toBe(true);
    expect(navigate).toHaveBeenCalledWith(
      `/?urn=${encodeURIComponent(`ppp://${KNOWN}/${KNOWN_ITEM}#1-2`)}`,
    );
    expect(notify).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/**
 * ppp v0.4：`ppp://` 收敛为「与同址 https 等价、仅导入源」。
 *   - `ppp://i/<host>/<path>`：`i` 标记（Kevin 给的形态）
 *   - `ppp://<host>/<path>`（host 含点）：逐字节换 scheme
 * 旧 `ppp://add?src=` / `ppp://import?url=` 仍兼容。
 */
describe("ppp v0.4 导入形态", () => {
  it("i 标记：ppp://i/<host>/<path> 还原成 https", () => {
    expect(
      parseDeepLink(
        "ppp://i/cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json",
      ),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: [
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json",
      ],
    });
  });

  it("scheme 互换：ppp://<host>/<path> 等价于 https", () => {
    expect(
      parseDeepLink(
        "ppp://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json",
      ),
    ).toEqual({
      ok: true,
      kind: "import",
      urls: [
        "https://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json",
      ],
    });
  });

  it("query 原样透传", () => {
    expect(parseDeepLink("ppp://i/example.com/s.json?v=1")).toEqual({
      ok: true,
      kind: "import",
      urls: ["https://example.com/s.json?v=1"],
    });
  });

  it("i 标记缺 path ⇒ malformed", () => {
    expect(parseDeepLink("ppp://i/").ok).toBe(false);
    expect(parseDeepLink("ppp://i")).toEqual({ ok: false, reason: "malformed" });
  });

  it("回环 / 字面 IP ⇒ insecure", () => {
    expect(parseDeepLink("ppp://i/127.0.0.1/x.json")).toEqual({
      ok: false,
      reason: "insecure",
    });
  });

  it("fragment 不得携带 ⇒ malformed", () => {
    expect(parseDeepLink("ppp://i/example.com/x.json#frag")).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("旧形态 add?src= 仍可用", () => {
    const r = parseDeepLink(
      "ppp://add?src=https%3A%2F%2Fexample.com%2Fm.json",
    );
    expect(r).toEqual({
      ok: true,
      kind: "import",
      urls: ["https://example.com/m.json"],
    });
  });
});
