// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 数据层镜像重试单测（Kevin 2026-12-09 B 件）。
 *
 * 钉住：成功路径不碰镜像（零开销）、失败才换域、代理形态只改 `u=` 不动 `t=`、
 * 4xx 语义错误不重试、全失败原样抛出/返回（不吞错误）。
 */
import { describe, expect, it, vi } from "vitest";
import {
  dataHealthIdentity,
  mirrorFetch,
  requestShapeOf,
  retryableStatus,
  rewriteRequest,
} from "./mirrorFetch";

const ok = (body = "ok") => new Response(body, { status: 200 });
const status = (code: number) => new Response("x", { status: code, statusText: String(code) });

const PROXY = (up: string, token = "tok123") =>
  `http://127.0.0.1:51468/p?u=${encodeURIComponent(up)}&t=${token}`;

describe("requestShapeOf / rewriteRequest", () => {
  it("直连形态：upstream 就是自身", () => {
    expect(requestShapeOf("https://a.example.com/v/1.m3u8")).toEqual({
      upstream: "https://a.example.com/v/1.m3u8",
      proxied: false,
    });
  });

  it("代理形态：取 u= 为上游，t= 留在原处", () => {
    expect(requestShapeOf(PROXY("https://a.example.com/api/v?page=1"))).toEqual({
      upstream: "https://a.example.com/api/v?page=1",
      proxied: true,
    });
  });

  it("代理形态换域：只改 u=，t= 一字不动（token 是会话级，不绑 URL）", () => {
    const alt = rewriteRequest(PROXY("https://a.example.com/api/v?page=1"), "https://b.example.com");
    expect(alt).toBeTruthy();
    const u = new URL(alt as string);
    expect(u.searchParams.get("t")).toBe("tok123");
    expect(u.searchParams.get("u")).toBe("https://b.example.com/api/v?page=1");
  });

  it("直连形态换域：path + query 原样", () => {
    expect(
      rewriteRequest("https://a.example.com/api/v?page=1&size=20", "https://b.example.com"),
    ).toBe("https://b.example.com/api/v?page=1&size=20");
  });

  it("同域 / 坏输入 ⇒ null", () => {
    expect(rewriteRequest("https://a.example.com/x", "https://a.example.com")).toBeNull();
    expect(rewriteRequest("nope", "https://b.example.com")).toBeNull();
    expect(rewriteRequest("https://a.example.com/x", "ftp://b.example.com")).toBeNull();
  });
});

describe("retryableStatus", () => {
  it("403/429/5xx 换镜像；404/401/400 不换", () => {
    for (const code of [403, 408, 429, 500, 502, 503, 504]) {
      expect(retryableStatus(code)).toBe(true);
    }
    for (const code of [200, 400, 401, 404, 410, 422]) {
      expect(retryableStatus(code)).toBe(false);
    }
  });
});

describe("mirrorFetch", () => {
  it("成功时一次就返回，镜像一次都不试（零开销）", async () => {
    const base = vi.fn(async () => ok("primary"));
    const mirrors = vi.fn(() => ["https://b.example.com"]);
    const f = mirrorFetch(base as unknown as typeof fetch, mirrors, "p1");
    const res = await f("https://a.example.com/x");
    expect(await res.text()).toBe("primary");
    expect(base).toHaveBeenCalledTimes(1);
    expect(mirrors).not.toHaveBeenCalled();
  });

  it("主域 503 ⇒ 换镜像成功，返回镜像响应，base 被调 2 次", async () => {
    const calls: string[] = [];
    const base = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return url.includes("b.example.com") ? ok("mirror") : status(503);
    });
    const f = mirrorFetch(base as unknown as typeof fetch, () => ["https://b.example.com"], "p1");
    const res = await f("https://a.example.com/x?q=1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("mirror");
    expect(calls).toEqual(["https://a.example.com/x?q=1", "https://b.example.com/x?q=1"]);
  });

  it("网络错误也算失败 ⇒ 换镜像；全失败时抛第一次的错误", async () => {
    const boom = new TypeError("connect refused");
    const base = vi.fn(async (input: RequestInfo | URL) => {
      throw new TypeError(`${String(input)} ${boom.message}`);
    });
    const f = mirrorFetch(base as unknown as typeof fetch, () => ["https://b.example.com"], "p1");
    await expect(f("https://a.example.com/x")).rejects.toThrow(/a\.example\.com/);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it("404 不换镜像（语义错误，镜像也不会有）", async () => {
    const base = vi.fn(async () => status(404));
    const f = mirrorFetch(base as unknown as typeof fetch, () => ["https://b.example.com"], "p1");
    const res = await f("https://a.example.com/x");
    expect(res.status).toBe(404);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it("容器有多镜像：第一个失败继续下一个", async () => {
    const seen: string[] = [];
    const base = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("b.example.com")) return status(502);
      if (url.includes("c.example.com")) return ok("c");
      return status(500);
    });
    const f = mirrorFetch(
      base as unknown as typeof fetch,
      () => ["https://b.example.com", "https://c.example.com"],
      "p1",
    );
    const res = await f("https://a.example.com/x");
    expect(await res.text()).toBe("c");
    expect(seen).toHaveLength(3);
  });

  it("代理形态透传：换域后仍是 /p?u=…&t=… 形态", async () => {
    const seen: string[] = [];
    const base = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      // 代理形态下外层恒是 127.0.0.1：要判的是 `u=` 里的上游
      const upstream = new URL(url).searchParams.get("u") ?? url;
      return upstream.includes("b.example.com") ? ok("mirror") : status(403);
    });
    const f = mirrorFetch(base as unknown as typeof fetch, () => ["https://b.example.com"], "p1");
    const res = await f(PROXY("https://a.example.com/api/v?page=1"));
    expect(await res.text()).toBe("mirror");
    const second = new URL(seen[1]);
    expect(second.pathname).toBe("/p");
    expect(second.searchParams.get("t")).toBe("tok123");
    expect(second.searchParams.get("u")).toBe("https://b.example.com/api/v?page=1");
  });

  it("identity 用 data|<peerId>，与播放层账本分开", () => {
    expect(dataHealthIdentity("hghub.huangguo")).toBe("data|hghub.huangguo");
    expect(dataHealthIdentity("")).toBe("data|runtime");
  });
});
