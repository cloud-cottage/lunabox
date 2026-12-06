// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * P0-1 / P0-2 单测：`failure.ts` 里的**纯函数**（不碰页面、不碰网络、不碰存储）。
 *
 * 钉住四件事：
 *  1. `FAILURE_ADVICE` 命中 → 人话主文案顶到最前；未命中 → 逐字降级成原归因行；
 *  2. `CIRCUIT_OPEN` 的冷却秒：拿得到 `retryAt` 才写 `Ns 后可试`，拿不到**一个数字都不写**；
 *  3. `unreachableStreamHost()` 的命中 / 不误伤（IPv6 全局单播 `[2409:…]` 不在名单里）；
 *  4. `isIpv6DirectStream()` 的正例 / 反例。
 *
 * `Date.now()` 参与冷却计算 → 用区间断言而不是写死某个秒数（机器快慢都得绿）。
 */
import { describe, expect, it } from "vitest";
import {
  FAILURE_ADVICE,
  adviceOf,
  failureText,
  isIpv6DirectStream,
  isRetryNow,
  unreachableStreamHost,
  unreachableStreamText,
  IPV6_DIRECT_FAIL_HINT,
  IPV6_DIRECT_HINT,
  carrierOfStream,
  ipv6DirectHint,
} from "./failure";

/** 造一个带数据层错误码的错误（页面拿到的形状：`Error` + `code`） */
function coded(code: string, message = "boom"): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

describe("FAILURE_ADVICE：命中 / 未命中降级", () => {
  it("命中 RATE_LIMITED：主文案顶到最前，动作是 retryNow", () => {
    const err = coded("RATE_LIMITED");
    const advice = adviceOf(err);

    expect(advice?.message).toBe(FAILURE_ADVICE.RATE_LIMITED.message);
    expect(advice?.action).toBe("retryNow");
    expect(isRetryNow(err)).toBe(true);

    const text = failureText(err, 1234);
    expect(text.startsWith("上游风控限流，稍后自动恢复")).toBe(true);
    expect(text).toContain("RATE_LIMITED");
    expect(text).toContain("1234ms");
  });

  it("命中 TIMEOUT：{host} 有就带上、没有就整段省掉", () => {
    const withHost = coded("TIMEOUT", "fetch failed: https://api.example.com/x");
    expect(adviceOf(withHost)?.message).toBe("网络不可达：api.example.com");

    const noHost = coded("TIMEOUT", "timed out");
    expect(adviceOf(noHost)?.message).toBe("网络不可达");
    expect(adviceOf(noHost)?.message).not.toContain("：");
  });

  it("未命中（表里没有的码）→ adviceOf 为 undefined，failureText 逐字降级成原格式", () => {
    const err = coded("EPISODE_NOT_FOUND", "no such episode");
    const advice = adviceOf(err);

    expect(advice).toBeUndefined();
    expect(isRetryNow(err)).toBe(false);

    const text = failureText(err, 88);
    expect(text).toBe("EPISODE_NOT_FOUND · 88ms · no such episode");
    // 降级行里绝不混进表里的任何一句人话
    for (const hit of Object.values(FAILURE_ADVICE)) {
      expect(text).not.toContain(hit.message.split("{")[0]);
    }
  });

  it("只解释原因、不给重试的码：UPSTREAM_CHANGED / AUTH_REQUIRED → 不是 retryNow", () => {
    expect(isRetryNow(coded("UPSTREAM_CHANGED"))).toBe(false);
    expect(isRetryNow(coded("AUTH_REQUIRED"))).toBe(false);
    expect(adviceOf(coded("AUTH_REQUIRED"))?.action).toBeUndefined();
  });

  it("现行 ppp 形态 UPSTREAM_ERROR + cause.circuitOpen → 按 CIRCUIT_OPEN 行走", () => {
    const err = Object.assign(new Error("circuit open"), {
      code: "UPSTREAM_ERROR",
      cause: { circuitOpen: true },
    });

    expect(adviceOf(err)?.message.startsWith("已暂停请求")).toBe(true);
    expect(isRetryNow(err)).toBe(true);
  });
});

describe("CIRCUIT_OPEN 的冷却秒：有 retryAt 才写，拿不到一个数字都不写", () => {
  it("带 retryAt（还剩 ~5s）→ 文案里出现 `Ns 后可试`", () => {
    const err = coded("CIRCUIT_OPEN", "breaker open");
    const advice = adviceOf(err, { retryAt: Date.now() + 5000 });

    expect(advice?.message).toMatch(/，\d+s 后可试$/);
    expect(advice?.message.startsWith("已暂停请求，避免继续触发上游风控")).toBe(true);
    expect(Number(/(\d+)s 后可试/.exec(advice?.message ?? "")?.[1] ?? 0)).toBeGreaterThanOrEqual(1);
    expect(Number(/(\d+)s 后可试/.exec(advice?.message ?? "")?.[1] ?? 0)).toBeLessThanOrEqual(5);
  });

  it("拿不到 retryAt（null / undefined / 非数）→ 整段省略，不编秒数", () => {
    const err = coded("CIRCUIT_OPEN", "breaker open");

    for (const ctx of [
      undefined,
      {},
      { retryAt: null },
      { retryAt: undefined },
      { retryAt: Number.NaN },
      { retryAt: Infinity },
    ] as const) {
      const advice = adviceOf(err, ctx);
      expect(advice?.message).toBe("已暂停请求，避免继续触发上游风控");
      expect(advice?.message).not.toMatch(/\d/);
    }
  });

  it("retryAt 已到期（冷却结束）→ 同样不写秒数", () => {
    const err = coded("CIRCUIT_OPEN");
    const advice = adviceOf(err, { retryAt: Date.now() - 1000 });

    expect(advice?.message).toBe("已暂停请求，避免继续触发上游风控");
    expect(failureText(err, 10, { retryAt: Date.now() - 1000 })).not.toMatch(
      /\d+s 后可试/,
    );
  });

  it("failureText 命中熔断行时：主文案 · CODE · Nms 都在", () => {
    const text = failureText(coded("CIRCUIT_OPEN", "breaker open"), 250, {
      retryAt: Date.now() + 3000,
    });

    expect(text.startsWith("已暂停请求")).toBe(true);
    expect(text).toContain("CIRCUIT_OPEN");
    expect(text).toContain("250ms");
    expect(text).toMatch(/\d+s 后可试/);
  });
});

describe("unreachableStreamHost：真·不可达的名单", () => {
  const hits: [string, string][] = [
    ["http://127.0.0.1:5297/index.m3u8", "127.0.0.1"],
    ["http://10.1.2.3/live.m3u8", "10.1.2.3"],
    ["http://192.168.1.9/live.m3u8", "192.168.1.9"],
    ["http://169.254.7.7/live.m3u8", "169.254.7.7"],
    ["http://[::1]/index.m3u8", "[::1]"],
    ["http://[fc00::1]/index.m3u8", "[fc00::1]"],
    ["http://[fe80::1]/index.m3u8", "[fe80::1]"],
    ["http://localhost:5316/demo.m3u8", "localhost"],
  ];

  it.each(hits)("%s → 命中 %s", (raw, host) => {
    expect(unreachableStreamHost(raw)).toBe(host);
    expect(unreachableStreamText(host)).toBe(`播放地址在你的网络不可达（${host}）`);
  });

  it("不误伤：IPv6 全局单播（含运营商 [2409:…]）与普通域名一律放行", () => {
    expect(unreachableStreamHost("http://[2409:8087::18]/index.m3u8")).toBeUndefined();
    expect(unreachableStreamHost("http://[2606:4700::1111]/index.m3u8")).toBeUndefined();
    expect(unreachableStreamHost("https://cdn.example.com/index.m3u8")).toBeUndefined();
    expect(unreachableStreamHost("http://8.8.8.8/index.m3u8")).toBeUndefined();
    expect(unreachableStreamHost(undefined)).toBeUndefined();
    expect(unreachableStreamHost("")).toBeUndefined();
  });
});

describe("isIpv6DirectStream：正例 / 反例", () => {
  it("正例：IPv6 全局单播 → true（只给「可能」级提示，不判不可达）", () => {
    expect(isIpv6DirectStream("http://[2409:8087::18]/index.m3u8")).toBe(true);
    expect(isIpv6DirectStream("http://[2606:4700::1111]/v1/index.m3u8")).toBe(true);
  });

  it("反例：不可达的 IPv6（回环 / ULA / 链路本地）、IPv4、域名、空串", () => {
    expect(isIpv6DirectStream("http://[::1]/index.m3u8")).toBe(false);
    expect(isIpv6DirectStream("http://[fc00::1]/index.m3u8")).toBe(false);
    expect(isIpv6DirectStream("http://[fe80::1]/index.m3u8")).toBe(false);
    expect(isIpv6DirectStream("http://127.0.0.1:5297/index.m3u8")).toBe(false);
    expect(isIpv6DirectStream("http://192.168.1.9/index.m3u8")).toBe(false);
    expect(isIpv6DirectStream("https://cdn.example.com/index.m3u8")).toBe(false);
    expect(isIpv6DirectStream(undefined)).toBe(false);
    expect(isIpv6DirectStream("")).toBe(false);
  });

  it("IPv6 提示直说「运营商专网 / 无路由」，并按前缀认运营商", () => {
    // 2409 = 中国移动（fanmingming 的移动 IPTV 正是这个段）
    expect(ipv6DirectHint("http://[2409:8087:8:21::18]:6610/a.m3u8")).toContain("中国移动");
    expect(ipv6DirectHint("http://[2409:8087:8:21::18]:6610/a.m3u8")).toContain("IPTV");
    expect(ipv6DirectHint("http://[2409:8087:8:21::18]:6610/a.m3u8")).toContain("无路由可达");
    // 2408 = 联通、240e = 电信
    expect(ipv6DirectHint("http://[2408:841e::1]/a.m3u8")).toContain("中国联通");
    expect(ipv6DirectHint("http://[240e:3a0::1]/a.m3u8")).toContain("中国电信");
    // 认不出的公网 IPv6（Cloudflare）不硬写运营商
    expect(ipv6DirectHint("http://[2606:4700::1111]/a.m3u8")).toContain("运营商专网");
    expect(ipv6DirectHint("http://[2606:4700::1111]/a.m3u8")).not.toContain("中国移动");
    // 非 IPv6 一律 null
    expect(carrierOfStream("https://cdn.example.com/a.m3u8")).toBeNull();
    expect(carrierOfStream("http://127.0.0.1:5297/a.m3u8")).toBeNull();
    // 旧常量仍可用，且语义一致（不带运营商）
    expect(IPV6_DIRECT_HINT).toContain("运营商专网");
    expect(IPV6_DIRECT_FAIL_HINT).toContain("运营商专网");
  });
});

describe("failureText：CODE 与 Nms 恒在（命中与否都留着可归因的两段）", () => {
  it("命中表的码：主文案 · CODE · Nms 都在", () => {
    const text = failureText(coded("RATE_LIMITED", "452 risk control"), 4321);

    expect(text).toContain("上游风控限流，稍后自动恢复");
    expect(text).toContain("RATE_LIMITED");
    expect(text).toContain("4321ms");
  });

  it("未命中表的码：CODE · Nms 也在（原格式逐字保留）", () => {
    const text = failureText(coded("UPSTREAM_GONE", "404"), 99);

    expect(text).toContain("UPSTREAM_GONE");
    expect(text).toContain("99ms");
    expect(text).toContain("404");
  });

  it("没有 code 的普通错误：只写 Nms，绝不编造错误码", () => {
    const text = failureText(new TypeError("fetch failed"), 15);

    expect(text).toContain("15ms");
    expect(text).not.toMatch(/·\s*[A-Z_]{4,}\s*·/);
  });

  it("耗时取整且不为负", () => {
    expect(failureText(coded("TIMEOUT"), -3.4)).toContain("0ms");
    expect(failureText(coded("TIMEOUT"), 12.6)).toContain("13ms");
  });
});
