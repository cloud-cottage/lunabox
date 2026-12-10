// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 播放候选派生单测（Kevin 2026-12-09 C 件）。
 * 钉住四件事：主候选永远在前、路径与 query 原样保留、同域/非 http 不派生、无镜像时零变化。
 */
import { describe, expect, it } from "vitest";
import {
  deriveMirrorStreams,
  hostOfMediaUrl,
  originOfUrl,
  rewriteMediaUrl,
} from "./mirrorCandidates";

const stream = (url: string, extra: Record<string, unknown> = {}) => ({
  url,
  ...extra,
}) as never;

describe("originOfUrl / hostOfMediaUrl", () => {
  it("取 origin，保留端口；非 http(s) 返回 null / 空串", () => {
    expect(originOfUrl("https://a.example.com:8443/v/1.m3u8?x=1")).toBe(
      "https://a.example.com:8443",
    );
    expect(originOfUrl("blob:https://a/123")).toBeNull();
    expect(originOfUrl("/relative/path.m3u8")).toBeNull();
    expect(hostOfMediaUrl("https://a.example.com:8443/v/1.m3u8")).toBe("a.example.com:8443");
    expect(hostOfMediaUrl("nope")).toBe("");
  });
});

describe("rewriteMediaUrl", () => {
  it("换域保留 path + query + hash", () => {
    expect(
      rewriteMediaUrl(
        "https://a.example.com/v/1/index.m3u8?sign=abc#frag",
        "https://b.example.com",
      ),
    ).toBe("https://b.example.com/v/1/index.m3u8?sign=abc#frag");
  });

  it("镜像带路径前缀 / 尾斜杠也能拼对", () => {
    expect(rewriteMediaUrl("https://a.example.com/v/1.m3u8", "https://b.example.com/mirror/")).toBe(
      "https://b.example.com/mirror/v/1.m3u8",
    );
  });

  it("同域 / 非 http(s) / 坏输入 ⇒ null", () => {
    expect(rewriteMediaUrl("https://a.example.com/x.m3u8", "https://A.example.com")).toBeNull();
    expect(rewriteMediaUrl("blob:https://a.example.com/x", "https://b.example.com")).toBeNull();
    expect(rewriteMediaUrl("https://a.example.com/x", "ftp://b.example.com")).toBeNull();
    expect(rewriteMediaUrl("https://a.example.com/x", "not a url")).toBeNull();
  });
});

describe("deriveMirrorStreams", () => {
  it("主候选在前，镜像副本按镜像顺序追加，其余字段继承", () => {
    const out = deriveMirrorStreams(
      [stream("https://a.example.com/v/1.m3u8", { headers: { referer: "r" }, format: "hls" })],
      ["https://b.example.com", "https://c.example.com"],
    );
    expect(out.map((s) => s.url)).toEqual([
      "https://a.example.com/v/1.m3u8",
      "https://b.example.com/v/1.m3u8",
      "https://c.example.com/v/1.m3u8",
    ]);
    expect(out[1].headers).toEqual({ referer: "r" });
    expect((out[1] as { format?: string }).format).toBe("hls");
  });

  it("多条原候选：先全部原样，再各自派生；重复 url 只留一次", () => {
    const out = deriveMirrorStreams(
      [
        stream("https://a.example.com/v/1.m3u8"),
        stream("https://a.example.com/v/1.m3u8"), // 重复
        stream("https://cdn2.example.com/v/2.m3u8"),
      ],
      ["https://b.example.com"],
    );
    expect(out.map((s) => s.url)).toEqual([
      "https://a.example.com/v/1.m3u8",
      "https://cdn2.example.com/v/2.m3u8",
      "https://b.example.com/v/1.m3u8",
      "https://b.example.com/v/2.m3u8",
    ]);
  });

  it("镜像与某候选同域时不自我派生；blob 地址不派生", () => {
    const out = deriveMirrorStreams(
      [stream("https://a.example.com/v/1.m3u8"), stream("blob:https://a/xyz")],
      ["https://a.example.com", "https://b.example.com"],
    );
    expect(out.map((s) => s.url)).toEqual([
      "https://a.example.com/v/1.m3u8",
      "blob:https://a/xyz",
      "https://b.example.com/v/1.m3u8",
    ]);
  });

  it("没有镜像 / 没有候选 ⇒ 内容不变", () => {
    const one = [stream("https://a.example.com/v/1.m3u8")];
    expect(deriveMirrorStreams(one, []).map((s) => s.url)).toEqual([
      "https://a.example.com/v/1.m3u8",
    ]);
    expect(deriveMirrorStreams([], ["https://b.example.com"])).toEqual([]);
  });
});
