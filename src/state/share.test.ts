import { describe, expect, it } from "vitest";
import { hasAdultPrefix, shareItemUri, stripAdultPrefix } from "./share";

/**
 * 分享链接的成人标记（ppp v0.8.1）：成人源的条目链接必须带最外层 `x/`，
 * 非成人源保持原样；已经带前缀的必须幂等（不允许出现 `ppp://x/x/…` 的非法嵌套）。
 */
describe("shareItemUri（条目分享链接的成人标记）", () => {
  it("非成人源：原样返回，不加 x/", () => {
    expect(shareItemUri("ppp://bilibili.vod/BV1Mr1ezGEva", false)).toBe(
      "ppp://bilibili.vod/BV1Mr1ezGEva",
    );
  });

  it("成人源：加最外层 x/，并保留分集与参数", () => {
    expect(shareItemUri("ppp://hghub.huangguo/42", true)).toBe("ppp://x/hghub.huangguo/42");
    expect(shareItemUri("ppp://hghub.huangguo/42#1", true)).toBe("ppp://x/hghub.huangguo/42#1");
    expect(shareItemUri("ppp://bilibili.vod/BV1?qn=720", true)).toBe(
      "ppp://x/bilibili.vod/BV1?qn=720",
    );
  });

  it("幂等：已带 x/ 不再叠加（防 ppp://x/x/… 非法嵌套）", () => {
    const already = "ppp://x/hghub.huangguo/42";
    expect(shareItemUri(already, true)).toBe(already);
    expect(shareItemUri(already, false)).toBe(already);
  });

  it("非 ppp 地址（fixture 的 search: / 空串）原样返回，不当成可分享条目", () => {
    expect(shareItemUri("search:demo-a/1#1-1", true)).toBe("search:demo-a/1#1-1");
    expect(shareItemUri("", true)).toBe("");
    expect(hasAdultPrefix("search:demo-a/1#1-1")).toBe(false);
  });

  it("前缀识别大小写不敏感（PPP://X/… 也算已标记）", () => {
    expect(hasAdultPrefix("ppp://X/hghub.huangguo/42")).toBe(true);
    expect(shareItemUri("ppp://X/hghub.huangguo/42", true)).toBe("ppp://X/hghub.huangguo/42");
  });

  it("stripAdultPrefix 能还原回普通条目地址（贴回来时对照源用）", () => {
    expect(stripAdultPrefix("ppp://x/hghub.huangguo/42#1")).toBe("ppp://hghub.huangguo/42#1");
    expect(stripAdultPrefix("ppp://hghub.huangguo/42")).toBe("ppp://hghub.huangguo/42");
  });
});
