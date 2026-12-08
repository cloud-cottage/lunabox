// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 导入地址镜像候选调度单测（纯函数 + 依赖注入，零网络、零存储）。
 *
 * 三条链逐条钉：
 *   ① `buildCandidates` —— `src → URI mirrors → 文档 mirrors` 的顺序 / 去重 / host；
 *   ② `orderByHealth`  —— 退避中的 host 沉底但**一个都不删**；
 *   ③ `pickVerified`   —— `2xx → JSON 类 ct → 长度 → sha256 → 采用`，
 *      主 src 不符 ⇒ hash-mismatch（停），镜像不符 ⇒ 镜像失效继续，全失败 ⇒ 带域名的错。
 */
import { webcrypto } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_HASH_BODY_BYTES,
  buildCandidates,
  docMirrorsOf,
  hostOfUrl,
  isJsonContentType,
  orderByHealth,
  pickVerified,
  type Candidate,
  type CandidateResponse,
} from "./importCandidates";

const SRC = "https://src.example.com/a.json";
const M1 = "https://m1.example.com/a.json";
const M2 = "https://m2.example.com/a.json";
const M3 = "https://m3.example.com/a.json";

const ZERO64 = "0".repeat(64);

async function sha256(text: string): Promise<string> {
  const buf = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function bytesOf(text: string): ArrayBuffer {
  const u8 = new TextEncoder().encode(text);
  const out = new ArrayBuffer(u8.byteLength);
  new Uint8Array(out).set(u8);
  return out;
}

/** 正常 JSON 响应（200 + application/json） */
function jsonRes(body: string): CandidateResponse {
  return {
    status: 200,
    contentType: "application/json",
    contentLength: null,
    finalUrl: null,
    body: bytesOf(body),
  };
}

function statusRes(status: number, body = "missing"): CandidateResponse {
  return {
    status,
    contentType: "text/plain",
    contentLength: null,
    finalUrl: null,
    body: bytesOf(body),
  };
}

const doc = (id: string): string =>
  JSON.stringify({
    ppp: "0.2",
    peer: { id, name: `镜像夹具 ${id}`, riskLevel: "safe" },
    items: [],
  });

/** 按 URL 分派的 fetch 桩；未登记的 URL 默认 404 */
function stubFetch(byUrl: Record<string, CandidateResponse | Error>) {
  const spy = vi.fn(async (url: string) => {
    const hit = byUrl[url];
    if (hit instanceof Error) throw hit;
    return hit ?? statusRes(404);
  });
  return spy;
}

function deps(byUrl: Record<string, CandidateResponse | Error>, declared: string) {
  const fetchSpy = stubFetch(byUrl);
  const digestSpy = vi.fn(
    async (bytes: ArrayBuffer): Promise<string> => {
      const buf = await webcrypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    },
  );
  const log = vi.fn();
  return { sha256: declared, fetch: fetchSpy, digest: digestSpy, log, digestSpy };
}

const logText = (spy: { mock: { calls: unknown[][] } }): string =>
  spy.mock.calls.map((c) => String(c[0])).join("\n");

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "NO-THROW";
  } catch (err) {
    return ((err as { code?: string }).code ?? "NO-CODE") as string;
  }
}

/* ---------------- ① 候选列表 ---------------- */

describe("buildCandidates：src → URI mirrors → 文档 mirrors", () => {
  it("顺序固定、来源标记正确、host 小写；没有 mirrors ⇒ 只有主 src", () => {
    expect(buildCandidates({ src: SRC })).toEqual([
      { url: SRC, source: "primary", host: "src.example.com" },
    ]);
    const list = buildCandidates({
      src: SRC,
      uriMirrors: [M1, M2],
      docMirrors: [M3],
    });
    expect(list.map((c) => [c.url, c.source])).toEqual([
      [SRC, "primary"],
      [M1, "uri-mirror"],
      [M2, "uri-mirror"],
      [M3, "doc-mirror"],
    ]);
  });

  it("按地址去重、先出现者优先（镜像重复声明 src 不会挤掉 primary）", () => {
    const list = buildCandidates({
      src: SRC,
      uriMirrors: [SRC, M1, M1],
      docMirrors: [M1, M2],
    });
    expect(list.map((c) => [c.url, c.source])).toEqual([
      [SRC, "primary"],
      [M1, "uri-mirror"],
      [M2, "doc-mirror"],
    ]);
  });

  it("空串 / 非字符串被丢弃；host 抽不出来时回落原文", () => {
    expect(
      buildCandidates({ src: SRC, uriMirrors: ["", "  ", null as unknown as string] }).length,
    ).toBe(1);
    expect(hostOfUrl("not a url")).toBe("not a url");
    expect(hostOfUrl("https://Mixed.Example.COM/x")).toBe("mixed.example.com");
  });

  it("docMirrorsOf：只收非空字符串、保持顺序；非数组 ⇒ []", () => {
    expect(docMirrorsOf({ mirrors: [M1, "", "  ", 7, M2] })).toEqual([M1, M2]);
    expect(docMirrorsOf({})).toEqual([]);
    expect(docMirrorsOf({ mirrors: "x" })).toEqual([]);
    expect(docMirrorsOf(null)).toEqual([]);
    expect(docMirrorsOf("nope")).toEqual([]);
  });

  it("isJsonContentType：json / +json / text/json 通过；空 / html 拒", () => {
    for (const ct of ["application/json", "application/ld+json", "text/json", "application/json; charset=utf-8"]) {
      expect(isJsonContentType(ct)).toBe(true);
    }
    for (const ct of ["", null, undefined, "text/html", "application/octet-stream"]) {
      expect(isJsonContentType(ct)).toBe(false);
    }
  });
});

/* ---------------- ② 健康度排序 ---------------- */

describe("orderByHealth：退避只调顺序、不删候选", () => {
  const cands: Candidate[] = buildCandidates({ src: SRC, uriMirrors: [M1, M2] });

  it("退避中的 host 沉底，其余保持声明顺序；候选一个不少", () => {
    const now = 10_000;
    const out = orderByHealth(
      cands,
      { "src.example.com": { backoffUntil: now + 1 }, "m1.example.com": { backoffUntil: 0 } },
      now,
    );
    expect(out.map((c) => c.url)).toEqual([M1, M2, SRC]);
    expect(out).toHaveLength(cands.length);
    expect(new Set(out.map((c) => c.url))).toEqual(new Set(cands.map((c) => c.url)));
  });

  it("退避已过期 / 没有健康记录 ⇒ 顺序不变", () => {
    const now = 10_000;
    expect(orderByHealth(cands, { "src.example.com": { backoffUntil: now } }, now)).toEqual(cands);
    expect(orderByHealth(cands, undefined, now)).toEqual(cands);
    expect(orderByHealth(cands, {}, now)).toEqual(cands);
  });

  it("多个退避 host 之间也保持原顺序（稳定）", () => {
    const now = 5;
    const out = orderByHealth(
      cands,
      { "src.example.com": { backoffUntil: 9 }, "m1.example.com": { backoffUntil: 9 } },
      now,
    );
    expect(out.map((c) => c.url)).toEqual([M2, SRC, M1]);
  });
});

/* ---------------- ③ 逐候选全链校验 ---------------- */

describe("pickVerified：候选链全链校验", () => {
  it("① 主 src 通过 ⇒ 只请求一次、直接用主 src", async () => {
    const body = doc("ok");
    const d = deps({ [SRC]: jsonRes(body) }, await sha256(body));
    const res = await pickVerified(buildCandidates({ src: SRC, uriMirrors: [M1] }), d);
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.used.source).toBe("primary");
      expect(res.text).toBe(body);
      expect(res.tried).toHaveLength(1);
      expect(res.mirrorFailures).toEqual([]);
    }
    expect(logText(d.log)).toContain("哈希校验通过");
  });

  it("② 主 src 404（且非 JSON）⇒ 依次试 URI 镜像，命中即止", async () => {
    const body = doc("via-m1");
    const d = deps({ [SRC]: statusRes(404), [M1]: jsonRes(body) }, await sha256(body));
    const res = await pickVerified(
      buildCandidates({ src: SRC, uriMirrors: [M1, M2] }),
      d,
    );
    expect(d.fetch.mock.calls.map((c) => c[0])).toEqual([SRC, M1]); // 命中即止，M2 不请求
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.used.url).toBe(M1);
    const text = logText(d.log);
    expect(text).toContain("响应不可用");
    expect(text).toContain("upstream-error");
  });

  it("③ 网络错误也算该候选失败，继续下一个", async () => {
    const body = doc("net-fail");
    const d = deps(
      { [SRC]: new Error("ECONNRESET"), [M1]: jsonRes(body) },
      await sha256(body),
    );
    const res = await pickVerified(buildCandidates({ src: SRC, uriMirrors: [M1] }), d);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.used.url).toBe(M1);
    expect(logText(d.log)).toContain("响应不可用（ECONNRESET）");
  });

  it("④ 主 src sha256 不符 ⇒ hash-mismatch，且**不再试镜像**", async () => {
    const primaryBody = doc("tampered");
    const mirrorBody = doc("good");
    const d = deps(
      { [SRC]: jsonRes(primaryBody), [M1]: jsonRes(mirrorBody) },
      await sha256(mirrorBody), // 声明值 = 镜像内容
    );
    const res = await pickVerified(buildCandidates({ src: SRC, uriMirrors: [M1] }), d);
    expect(d.fetch).toHaveBeenCalledTimes(1); // 主 src 不符就停，镜像一次都不请求
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("hash-mismatch");
      expect(res.used.source).toBe("primary");
      expect(res.mismatch).toEqual({
        declared: await sha256(mirrorBody),
        actual: await sha256(primaryBody),
      });
      expect(res.text).toBe(primaryBody); // 文本照样回给预览（显式覆盖入口要用）
    }
    const text = logText(d.log);
    expect(text).toContain("不匹配，默认阻断（hash-mismatch）");
    expect(text).not.toContain("镜像失效");
  });

  it("⑤ 镜像 sha256 不符 ⇒ 记「镜像失效」并继续，后续候选通过即导入成功", async () => {
    const body = doc("m2-good");
    const d = deps(
      {
        [SRC]: statusRes(502),
        [M1]: jsonRes(doc("m1-stale")),
        [M2]: jsonRes(body),
      },
      await sha256(body),
    );
    const res = await pickVerified(
      buildCandidates({ src: SRC, uriMirrors: [M1, M2] }),
      d,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.used.url).toBe(M2);
      expect(res.mirrorFailures).toHaveLength(1);
      expect(res.mirrorFailures[0]).toMatchObject({
        url: M1,
        host: "m1.example.com",
      });
      expect(res.tried.map((c) => c.url)).toEqual([SRC, M1, M2]);
    }
    const text = logText(d.log);
    expect(text).toContain("镜像失效（m1.example.com）");
    expect(text).not.toContain("hash-mismatch"); // 不升级成主 src 的那种阻断
  });

  it("⑥ 文档内 mirrors：拿到可解析 JSON 后追加到队尾，最后被试到并采用", async () => {
    const body = doc("doc-mirror");
    const staleDoc = JSON.stringify({
      ppp: "0.2",
      peer: { id: "stale", name: "stale", riskLevel: "safe" },
      items: [],
      mirrors: [M2, M1], // 声明顺序 M2 → M1（M1 已经在 URI 候选里）
    });
    const d = deps(
      {
        [SRC]: statusRes(404),
        [M1]: jsonRes(staleDoc), // 三道门都过，但 sha 不符 ⇒ 镜像失效，同时能读到文档 mirrors
        [M2]: jsonRes(body),
      },
      await sha256(body),
    );
    const res = await pickVerified(buildCandidates({ src: SRC, uriMirrors: [M1] }), d);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.used.url).toBe(M2);
      expect(res.used.source).toBe("doc-mirror");
      expect(res.tried.map((c) => [c.url, c.source])).toEqual([
        [SRC, "primary"],
        [M1, "uri-mirror"],
        [M2, "doc-mirror"],
      ]);
    }
    expect(logText(d.log)).toContain("文档声明镜像");
  });

  it("⑦ 全部失败 ⇒ upstream-error，detail 列出按尝试顺序去重后的域名", async () => {
    const d = deps({ [SRC]: statusRes(404), [M1]: statusRes(404), [M2]: statusRes(500) }, ZERO64);
    const err = await pickVerified(
      buildCandidates({ src: SRC, uriMirrors: [M1, M2] }),
      d,
    ).catch((e: unknown) => e as Error & { code?: string });
    expect((err as { code?: string }).code).toBe("upstream-error");
    const msg = (err as Error).message;
    expect(msg).toContain("src.example.com");
    expect(msg).toContain("m1.example.com");
    expect(msg).toContain("m2.example.com");
    expect(msg.indexOf("src.example.com")).toBeLessThan(msg.indexOf("m1.example.com"));
    expect(logText(d.log)).toContain("候选全部失败");
  });

  it("⑧ 单候选失败 ⇒ 原样上抛该候选的码（insecure / 非 2xx 都不改写）", async () => {
    // 单个候选 + 网络错误 ⇒ upstream-error
    const d1 = deps({ [SRC]: new Error("boom") }, ZERO64);
    expect(await codeOf(pickVerified(buildCandidates({ src: SRC }), d1))).toBe(
      "upstream-error",
    );
    // 单个候选 + 重定向到内网 ⇒ insecure（不是 upstream-error）
    const d2 = deps(
      {
        [SRC]: {
          status: 200,
          contentType: "application/json",
          contentLength: null,
          finalUrl: "https://127.0.0.1/a.json",
          body: bytesOf(doc("x")),
        },
      },
      ZERO64,
    );
    expect(await codeOf(pickVerified(buildCandidates({ src: SRC }), d2))).toBe("insecure");
  });

  it("⑨ 非 JSON content-type / 0 字节 / >1 MiB 只废该候选，继续下一个且不白算摘要", async () => {
    const body = doc("after-gates");
    const big = "x".repeat(MAX_HASH_BODY_BYTES + 1);
    const d = deps(
      {
        [SRC]: {
          status: 200,
          contentType: "text/html",
          contentLength: null,
          finalUrl: null,
          body: bytesOf("<html>error</html>"),
        },
        [M1]: {
          status: 200,
          contentType: "application/json",
          contentLength: null,
          finalUrl: null,
          body: new ArrayBuffer(0),
        },
        [M2]: {
          status: 200,
          contentType: "application/json",
          contentLength: big.length,
          finalUrl: null,
          body: null, // content-length 已声明超限 ⇒ 不读体
        },
        [M3]: jsonRes(body),
      },
      await sha256(body),
    );
    const res = await pickVerified(
      buildCandidates({ src: SRC, uriMirrors: [M1, M2, M3] }),
      d,
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.used.url).toBe(M3);
    // 前三道门在算哈希之前 ⇒ 只对真正通过三门的候选算了一次摘要
    expect(d.digestSpy).toHaveBeenCalledTimes(1);
    const text = logText(d.log);
    expect(text).toContain("text/html");
    expect(text).toContain("/ 0B");
    expect(text).toContain(`${big.length}B`);
    expect(text).not.toContain("哈希校验：声明"); // 三门失败绝不进哈希比对
  });

  it("⑩ 摘要算不出来 ⇒ 失败关闭（hash-mismatch），不采用", async () => {
    const d = deps({ [SRC]: jsonRes(doc("no-crypto")) }, ZERO64);
    const err = await pickVerified(buildCandidates({ src: SRC }), {
      ...d,
      digest: async () => {
        throw new Error("SubtleCrypto unavailable");
      },
    }).catch((e: unknown) => e as Error & { code?: string });
    expect((err as { code?: string }).code).toBe("hash-mismatch");
    expect(logText(d.log)).toContain("无法计算 SHA-256");
  });

  it("⑪ onAttempt 逐个候选回执（成功 / 失败都记），便于健康度记账", async () => {
    const body = doc("health-ok");
    const seen: Array<[string, boolean]> = [];
    const base = deps({ [SRC]: statusRes(404), [M1]: jsonRes(body) }, await sha256(body));
    await pickVerified(buildCandidates({ src: SRC, uriMirrors: [M1] }), {
      ...base,
      onAttempt: (c, ok) => seen.push([c.host, ok]),
    });
    expect(seen).toEqual([
      ["src.example.com", false],
      ["m1.example.com", true],
    ]);
  });
});
