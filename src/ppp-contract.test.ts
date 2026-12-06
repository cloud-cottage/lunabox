/**
 * ppp 契约门 —— 与 ppp 仓对齐的三条接口面（2026-12-06）
 *
 * 契约原文（ppp 仓给出）：
 *
 *   dep:  @ppp0/core @ppp0/runtime @ppp0/hpp-bridge @0.2.0
 *   init: parsePppUri(uri) -> { peerId, itemId, rate, params }
 *   load: 同 hpp 路径；protocol === "ppp" 走同一 loader
 *   gate: rate ∈ {u,v,w,x} = 成人，宿主自行决定是否门禁
 *
 * 本文件只锁「契约表面」：字段名、形态分工、成人字母表。
 * ppp 升版若动了其中任何一条，这里必须红 —— LunaBox 不做兜底、不猜字母、不做兼容层。
 *
 * `load` 那条的宿主侧实现（ppp 插件与 hpp 共用一条加载路径、不再判 bad-payload）
 * 由 `deeplink-adult.test.ts` 的「ppp 原生插件：正常接收」守住，这里不重复。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  IMPORT_LETTERS,
  ITEM_LETTERS,
  RATING_LETTERS,
  isAdultLetter,
  matureFromRate,
  parsePppUri,
  rateClass,
} from "@ppp0/core";

/** 契约点名的四个成人字母：条目 u/v、导入 w/x */
const ADULT_LETTERS = ["u", "v", "w", "x"] as const;

const parseOk = (uri: string) => parsePppUri(uri);
const parseErr = (uri: string): string => {
  try {
    parsePppUri(uri);
    return "NO-THROW";
  } catch (err) {
    return (err as { code?: string }).code ?? "NO-CODE";
  }
};

describe("init: parsePppUri 的返回形态（契约四件套 peerId/itemId/rate/params）", () => {
  it("条目地址给出 peerId + itemId + rate + params", () => {
    const r = parseOk("ppp://u/bilibili.vod/BV1ABC");
    expect(r.peerId).toBe("bilibili.vod");
    expect(r.itemId).toBe("BV1ABC");
    expect(r.rate).toBe("u");
    expect(r.params).toEqual({});
  });

  it("peerId 小写化、itemId 大小写保真（BV 号 / sha 不能被折）", () => {
    const r = parseOk("ppp://a/MyPeer/bv1AbC");
    expect(r.peerId).toBe("mypeer");
    expect(r.itemId).toBe("bv1AbC");
  });

  it("分集进 episodeId，不塞进 params", () => {
    const r = parseOk("ppp://u/bilibili.vod/BV1ABC#2-1");
    expect(r.episodeId).toBe("2-1");
    expect(r.params).toEqual({});
  });

  it("未知参数落 ignoredParams，不污染 params（宿主不得把 ignoredParams 当业务参数）", () => {
    const r = parseOk("ppp://a/peer/1?ref=x");
    expect(r.params).toEqual({});
    expect(r.ignoredParams).toEqual(["ref"]);
  });

  it("裸地址 / 大写字母一律 INVALID_URI —— 不折叠、不猜测、不给兼容层", () => {
    expect(parseErr("ppp://peer/1")).toBe("INVALID_URI");
    expect(parseErr("ppp://U/peer/1")).toBe("INVALID_URI");
  });
});

describe("gate: 成人只由 rate ∈ {u,v,w,x} 决定", () => {
  it("24 个评级字母里，判成人恰好是 u/v/w/x —— 一个不多一个不少", () => {
    const adult = RATING_LETTERS.filter((letter) => matureFromRate(letter));
    expect(adult.sort()).toEqual([...ADULT_LETTERS].sort());
  });

  it("u/v/w/x 的评级类恒为 nc17（宿主门禁只看字母，不另立评级字段）", () => {
    for (const letter of ADULT_LETTERS) {
      expect(rateClass(letter)).toBe("nc17");
    }
  });

  it("非成人字母一个都不许误判（含 g/pg/pg13/r 等中间档）", () => {
    const others = RATING_LETTERS.filter(
      (letter) => !(ADULT_LETTERS as readonly string[]).includes(letter),
    );
    expect(others).toHaveLength(20);
    for (const letter of others) {
      expect(matureFromRate(letter)).toBe(false);
    }
  });

  it("isAdultLetter 与 matureFromRate 口径一致（24 个字母逐个比对）", () => {
    for (const letter of RATING_LETTERS) {
      expect(isAdultLetter(letter)).toBe(matureFromRate(letter));
    }
    expect(isAdultLetter("y")).toBe(false);
    expect(isAdultLetter("")).toBe(false);
  });

  it("字母表分工：条目 12 + 导入 12、互不相交；成人字母条目占 u/v、导入占 w/x", () => {
    expect(ITEM_LETTERS).toHaveLength(12);
    expect(IMPORT_LETTERS).toHaveLength(12);
    expect(ITEM_LETTERS.filter((l) => IMPORT_LETTERS.includes(l))).toEqual([]);
    expect(ITEM_LETTERS.filter((l) => matureFromRate(l))).toEqual(["u", "v"]);
    expect(IMPORT_LETTERS.filter((l) => matureFromRate(l))).toEqual(["w", "x"]);
  });
});

describe("dep: 三个 @ppp0 包版本保持一致（否则运行时/编译期会错位）", () => {
  const root = new URL("../node_modules/", import.meta.url);
  const readPkg = (name: string) =>
    JSON.parse(readFileSync(new URL(`${name}/package.json`, root), "utf8")) as {
      name: string;
      version: string;
    };

  it("core / runtime / hpp-bridge 已安装且同名同版（0.2.0 契约）", () => {
    const pkgs = ["@ppp0/core", "@ppp0/runtime", "@ppp0/hpp-bridge"].map(readPkg);
    for (const p of pkgs) expect(p).toBeDefined();
    const versions = new Set(pkgs.map((p) => p.version));
    expect(versions.size).toBe(1);
    expect([...versions][0]).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("版本形态可识别（npm semver 或本地 file: 过渡态），且不含 latest/*/空", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const dep = pkg.dependencies["@ppp0/core"];
    expect(dep).toBeTruthy();
    expect(dep).toMatch(/^(\^|~)?\d+\.\d+\.\d+(-[\w.]+)?$|^file:/);
    expect(dep).not.toMatch(/^(\*|latest|)$/);
  });
});
