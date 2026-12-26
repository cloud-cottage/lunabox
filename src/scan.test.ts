// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 扫码导入的纯函数单测（classifyScanned / isMobileLike）。
 * 红线：零网络零存储；isMobileLike 只改 UA（vi.stubGlobal("navigator", …)）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyScanned, isMobileLike } from "./scan";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("classifyScanned（ppp / url / invalid 三分）", () => {
  it("ppp:// 开头 ⇒ ppp（含大小写与前后空白）", () => {
    expect(classifyScanned("ppp://i/host/path")).toBe("ppp");
    expect(classifyScanned("  ppp://i/host/path  ")).toBe("ppp");
    expect(classifyScanned("PPP://host/x")).toBe("ppp");
    expect(classifyScanned("PpP://host/x")).toBe("ppp");
    expect(classifyScanned("\n\tppp://b/\t")).toBe("ppp");
  });

  it("https:// 开头 ⇒ url", () => {
    expect(classifyScanned("https://example.com/manifest.json")).toBe("url");
    expect(classifyScanned("  https://example.com/m.json ")).toBe("url");
  });

  it("http://（非 https）⇒ invalid", () => {
    expect(classifyScanned("http://example.com/manifest.json")).toBe("invalid");
    expect(classifyScanned("HTTP://example.com/x")).toBe("invalid");
  });

  it("纯文本 / 空串 / 空白 ⇒ invalid", () => {
    expect(classifyScanned("hello world")).toBe("invalid");
    expect(classifyScanned("")).toBe("invalid");
    expect(classifyScanned("   ")).toBe("invalid");
    expect(classifyScanned("ppp:/not-enough-slashes")).toBe("invalid");
  });
});

describe("isMobileLike（UA 门：按钮条件渲染用）", () => {
  const withUA = (ua: string) => {
    vi.stubGlobal("navigator", { userAgent: ua });
  };

  it("Android UA ⇒ true", () => {
    withUA(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
    );
    expect(isMobileLike()).toBe(true);
  });

  it("iPhone UA ⇒ true", () => {
    withUA(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    );
    expect(isMobileLike()).toBe(true);
  });

  it("macOS Safari 桌面 UA ⇒ false", () => {
    withUA(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    expect(isMobileLike()).toBe(false);
  });

  it("macOS Chrome 桌面 UA（不含 iPhone 字样）⇒ false", () => {
    withUA(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );
    expect(isMobileLike()).toBe(false);
  });
});
