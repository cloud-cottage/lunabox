/**
 * ppp 契约门 —— 三个解析入口的分工（2026-12-06 修正版，替换上一版）
 *
 * 契约（ppp 仓）：
 *
 *   dep:  @ppp0/core @ppp0/runtime @ppp0/hpp-bridge @0.2.0
 *
 *   parsePppUri(uri)        -> { peerId, itemId, rate, params }     // 仅条目
 *   parsePppBatchUri(uri)   -> { srcs, ignoredParams, rate }        // 导入 ?src= 形态
 *   parsePppImportUri(uri)  -> { url, rate }                        // 导入 <host>/<path> 形态
 *
 *   三者 rate 语义完全一致（字母 a–x，u/v/w/x 为成人）；
 *   错误：形态与字母不符 → INVALID_URI。
 *   **不要靠 try/catch 猜形态，先按首段字母判别。**
 *
 * 本文件锁「契约表面」：字段名、形态分工、错误码、成人字母表。
 * ppp 升版若动了其中任何一条，这里必须红 —— LunaBox 不兜底、不猜字母、不做兼容层。
 *
 * `load` 那条（ppp 插件与 hpp 共用一条加载路径、不再判 bad-payload）由
 * `deeplink-adult.test.ts` 的「ppp 原生插件：正常接收」守住，这里不重复。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  IMPORT_LETTERS,
  ITEM_LETTERS,
  RATING_LETTERS,
  RESOLVE_ERROR_CODES,
  addressIdentity,
  buildPppImportUri,
  isAdultLetter,
  isPppBatchUri,
  isPppImportUri,
  matureFromRate,
  parsePppBatchUri,
  parsePppImportUri,
  parsePppUri,
  rateClass,
} from "@ppp0/core";
import { FAIL_TEXT, parseDeepLink } from "./deeplink";
import { batchMirrors, parseEntryUri, parseImportUri, readMirrors } from "./ppp-addr";

/** 契约点名的四个成人字母：条目 u/v、导入 w/x */
const ADULT_LETTERS = ["u", "v", "w", "x"] as const;

/** 三入口的标准样本 */
const ITEM = "ppp://u/bilibili.vod/BV1ABC#2-1";
const BATCH = "ppp://w?src=https%3A%2F%2Fa.com%2Fs.json";
const IMPORT_PATH = "ppp://x/a.com/s.json"; // path 形态必须两段：<host>/<path>

const code = (fn: () => unknown): string => {
  try {
    fn();
    return "NO-THROW";
  } catch (err) {
    return (err as { code?: string }).code ?? "NO-CODE";
  }
};

describe("init: 三个解析入口的返回形态", () => {
  it("parsePppUri（仅条目）→ peerId / itemId / rate / params", () => {
    const r = parsePppUri(ITEM);
    expect(r.peerId).toBe("bilibili.vod");
    expect(r.itemId).toBe("BV1ABC");
    expect(r.rate).toBe("u");
    expect(r.params).toEqual({});
    expect(r.episodeId).toBe("2-1");
  });

  it("parsePppBatchUri（导入 ?src=）→ srcs / ignoredParams / rate", () => {
    const r = parsePppBatchUri(BATCH);
    expect(r.srcs).toEqual(["https://a.com/s.json"]);
    expect(r.rate).toBe("w");
    expect(r.ignoredParams).toEqual([]);
  });

  it("parsePppImportUri（导入 <host>/<path>）→ url / rate", () => {
    const r = parsePppImportUri(IMPORT_PATH);
    expect(r.url).toBe("https://a.com/s.json");
    expect(r.rate).toBe("x");
  });

  it("peerId 小写化、itemId 大小写保真（BV 号 / sha 不能被折）", () => {
    const r = parsePppUri("ppp://a/MyPeer/bv1AbC");
    expect(r.peerId).toBe("mypeer");
    expect(r.itemId).toBe("bv1AbC");
  });

  it("条目未知参数只进 ignoredParams，不污染 params", () => {
    const r = parsePppUri("ppp://a/peer/1?ref=x");
    expect(r.params).toEqual({});
    expect(r.ignoredParams).toEqual(["ref"]);
  });
});

describe("互斥: 喂错形态一律 INVALID_URI（不靠 try/catch 猜）", () => {
  it("条目地址喂给两个导入解析器 ⇒ 双双 INVALID_URI", () => {
    expect(code(() => parsePppBatchUri(ITEM))).toBe("INVALID_URI");
    expect(code(() => parsePppImportUri(ITEM))).toBe("INVALID_URI");
  });

  it("导入 ?src= 喂给条目 / path 解析器 ⇒ 双双 INVALID_URI", () => {
    expect(code(() => parsePppUri(BATCH))).toBe("INVALID_URI");
    expect(code(() => parsePppImportUri(BATCH))).toBe("INVALID_URI");
  });

  it("导入 <host>/<path> 喂给条目 / ?src= 解析器 ⇒ 双双 INVALID_URI", () => {
    expect(code(() => parsePppUri(IMPORT_PATH))).toBe("INVALID_URI");
    expect(code(() => parsePppBatchUri(IMPORT_PATH))).toBe("INVALID_URI");
  });

  it("裸地址 / 大写字母一律 INVALID_URI —— 不折叠、不猜测、不给兼容层", () => {
    expect(code(() => parsePppUri("ppp://peer/1"))).toBe("INVALID_URI");
    expect(code(() => parsePppUri("ppp://U/peer/1"))).toBe("INVALID_URI");
  });
});

describe("判别: 先按首段字母 + 形态判别器，再进对应解析器", () => {
  it("isPppBatchUri / isPppImportUri 对三个样本的判别矩阵与契约一致", () => {
    const matrix: Array<[string, boolean, boolean]> = [
      [BATCH, true, false],
      [IMPORT_PATH, false, true],
      [ITEM, false, false], // 条目：两个导入判别器都为 false
    ];
    for (const [uri, batch, importPath] of matrix) {
      expect(isPppBatchUri(uri)).toBe(batch);
      expect(isPppImportUri(uri)).toBe(importPath);
    }
  });

  it("导入字母两形态都归导入，条目字母两形态都不归（字母表 12+12 不相交）", () => {
    expect(ITEM_LETTERS.filter((l: string) => IMPORT_LETTERS.includes(l))).toEqual([]);
    for (const letter of ITEM_LETTERS) {
      expect(isPppBatchUri(`ppp://${letter}?src=https%3A%2F%2Fa.com%2Fs.json`)).toBe(false);
      expect(isPppImportUri(`ppp://${letter}/a.com/s.json`)).toBe(false);
    }
    for (const letter of IMPORT_LETTERS) {
      expect(isPppBatchUri(`ppp://${letter}?src=https%3A%2F%2Fa.com%2Fs.json`)).toBe(true);
      expect(isPppImportUri(`ppp://${letter}/a.com/s.json`)).toBe(true);
    }
  });
});

describe("gate: 成人只由 rate ∈ {u,v,w,x} 决定，三入口语义一致", () => {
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

  it("三个入口给出的 rate 语义相同：u/v/w/x ⇒ 成人，a/c ⇒ 非成人", () => {
    expect(matureFromRate(parsePppUri("ppp://u/peer/1").rate)).toBe(true);
    expect(matureFromRate(parsePppUri("ppp://v/peer/1").rate)).toBe(true);
    expect(
      matureFromRate(parsePppBatchUri("ppp://w?src=https%3A%2F%2Fa.com%2Fs.json").rate),
    ).toBe(true);
    expect(matureFromRate(parsePppImportUri("ppp://x/a.com/s.json").rate)).toBe(true);
    expect(matureFromRate(parsePppUri("ppp://a/peer/1").rate)).toBe(false);
    expect(
      matureFromRate(parsePppBatchUri("ppp://c?src=https%3A%2F%2Fa.com%2Fs.json").rate),
    ).toBe(false);
  });

  it("字母表分工：条目 12 + 导入 12；成人字母条目占 u/v、导入占 w/x", () => {
    expect(ITEM_LETTERS).toHaveLength(12);
    expect(IMPORT_LETTERS).toHaveLength(12);
    expect(ITEM_LETTERS.filter((l: string) => matureFromRate(l))).toEqual(["u", "v"]);
    expect(IMPORT_LETTERS.filter((l: string) => matureFromRate(l))).toEqual(["w", "x"]);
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

describe("v1.0.6 · 错误码：14 个稳定码（13 解析 + 宿主侧 SHA256_MISMATCH）", () => {
  it("RESOLVE_ERROR_CODES 恰为 13 个，且不含 SHA256_MISMATCH（它在导入层由宿主判）", () => {
    expect(RESOLVE_ERROR_CODES).toHaveLength(13);
    expect((RESOLVE_ERROR_CODES as readonly string[]).includes("SHA256_MISMATCH")).toBe(false);
    // 13 + 1 = 契约的 14
    expect(new Set([...RESOLVE_ERROR_CODES, "SHA256_MISMATCH"]).size).toBe(14);
  });

  it("13 个码逐个钉住（扩/删都会红）", () => {
    expect([...RESOLVE_ERROR_CODES].sort()).toEqual(
      [
        "AUTH_REQUIRED",
        "BAD_PARAM",
        "EPISODE_NOT_FOUND",
        "INVALID_URI",
        "ITEM_NOT_FOUND",
        "NO_STREAMS",
        "PEER_DISABLED",
        "PEER_NOT_LOADED",
        "RATE_LIMITED",
        "TIMEOUT",
        "UNKNOWN_PEER",
        "UPSTREAM_CHANGED",
        "UPSTREAM_ERROR",
      ].sort(),
    );
  });

  it("宿主侧把「取不到」与「内容被替换」分成两种结果，文案不同", () => {
    const upstream = FAIL_TEXT["upstream-error"];
    const mismatch = FAIL_TEXT["hash-mismatch"];
    expect(upstream).toBeTruthy();
    expect(mismatch).toBeTruthy();
    expect(upstream).not.toBe(mismatch);
    expect(upstream).toContain("未做哈希校验");
  });
});

describe("v1.0.6 · 导入 path 形态：分隔符必须字面 /", () => {
  it("两段 / 尾斜杠合法，%2F 不参与分段 ⇒ INVALID_URI", () => {
    expect(parsePppImportUri("ppp://x/a.com/s.json")).toEqual({
      url: "https://a.com/s.json",
      rate: "x",
    });
    expect(parsePppImportUri("ppp://x/a.com/").url).toBe("https://a.com/");
    expect(code(() => parsePppImportUri("ppp://x/a.com%2Fs.json"))).toBe("INVALID_URI");
  });

  it("构建侧不得编码分隔符（/ : @ ? = & 保持字面）", () => {
    const uri = buildPppImportUri("https://cdn.jsdelivr.net/gh/x/y@main/m.json", { rate: "c" });
    expect(uri).toContain("/gh/x/y@main/m.json");
    expect(uri).not.toContain("%2F");
    expect(uri).not.toContain("%40");
    // 构建结果必须能被解析回来（往返一致）
    expect(parsePppImportUri(uri)).toEqual({
      url: "https://cdn.jsdelivr.net/gh/x/y@main/m.json",
      rate: "c",
    });
  });
});

describe("v1.0.6 · 评级字母边界", () => {
  it("y / z 保留无含义 ⇒ INVALID_URI（不是未分级）", () => {
    expect(code(() => parsePppUri("ppp://y/demo/1"))).toBe("INVALID_URI");
    expect(code(() => parsePppUri("ppp://z/demo/1"))).toBe("INVALID_URI");
  });

  it("24 个字母全可用（a–x），成人仍是 u/v/w/x", () => {
    expect(RATING_LETTERS).toHaveLength(24);
    expect(RATING_LETTERS.filter((l: string) => matureFromRate(l))).toEqual(["u", "v", "w", "x"]);
  });
});

/* ========================================================================
 * m= 兼容面（ppp 0.3.0 契约，宿主按「可选字段」前向兼容）
 *
 * 现状：已安装 @ppp0/core 是 0.2.x，`parsePppBatchUri()` **没有** `mirrors` 字段，
 * `m=` 全量落进 `ignoredParams`。宿主侧 `readMirrors()` / `batchMirrors()` 按
 * 「可选 + 降级读取」实现，0.2.x 下行为必须与升级前一模一样。
 *
 * ⇒ 本组断言钉的是 **0.2.x 的真实行为**；升 0.3.0 那一天这里必须红（红即是提醒
 *    「契约变了，改成断言 mirrors」），按下方每条的「升 0.3.0 后」注释改写。
 * ===================================================================== */
describe("m= 兼容面 · parsePppBatchUri 把 m= 归 ignoredParams（0.2.x 现状）", () => {
  const SHA = "a".repeat(64);
  /** 主 + 两条镜像 + 哈希：ppp 认可的 `&m=` 重复参数形态（不用单字符分隔符） */
  const BATCH_M = `ppp://c?src=https%3A%2F%2Fa.com%2Fs.json&m=https%3A%2F%2Fb.com%2Fs.json&m=https%3A%2F%2Fc.com%2Fs.json&sha256=${SHA}`;
  const PLAIN = "ppp://c?src=https%3A%2F%2Fa.com%2Fs.json";

  it("m= 每条都进 ignoredParams，srcs / rate / sha256 完全不受影响", () => {
    const r = parsePppBatchUri(BATCH_M);
    // 升 0.3.0 后：改成 `expect(r.ignoredParams).toEqual([])` + `expect(r.mirrors).toEqual([...])`
    expect(r.ignoredParams).toEqual(["m", "m"]);
    // 升 0.3.0 后：改成 `expect(r.mirrors).toEqual(["https://b.com/s.json","https://c.com/s.json"])`
    expect((r as { mirrors?: unknown }).mirrors).toBeUndefined();
    // 下面这几条升级后必须一字不变（m= 不许污染主地址 / 评级 / 哈希）
    expect(r.srcs).toEqual(["https://a.com/s.json"]);
    expect(r.rate).toBe("c");
    expect((r as { sha256?: string }).sha256).toBe(SHA);
  });

  it("宿主 batchMirrors() 在 0.2.x 下恒为 []（不自己解析 query、不抛）", () => {
    expect(() => batchMirrors(BATCH_M)).not.toThrow();
    expect(batchMirrors(BATCH_M)).toEqual([]);
    expect(batchMirrors(PLAIN)).toEqual([]);
    // 非法地址同样回落 []（只读取、不校验）
    expect(batchMirrors("ppp://nope")).toEqual([]);
  });

  it("m= 不进 addressIdentity：加/删镜像不多一条源", () => {
    expect(addressIdentity(BATCH_M)).toBe(addressIdentity(PLAIN));
  });

  it("parseImportUri 的返回形态在 0.2.x 下不带 mirrors 字段（逐字不变）", () => {
    const r = parseImportUri(BATCH_M);
    expect(r).not.toBeNull();
    expect(r?.src).toEqual(["https://a.com/s.json"]);
    expect(r && "mirrors" in r).toBe(false);
  });
});

describe("m= 兼容面 · 条目地址收到 m= 只忽略，行为与不带逐字一致", () => {
  const ENTRY = "ppp://a/demo-peer-local/item-1";
  const ENTRY_M = `${ENTRY}?m=https%3A%2F%2Fb.com%2Fs.json`;
  /** 条目地址永远不触发镜像逻辑 —— 判别器就该把它挡在导入解析之外 */
  const hasPeer = () => true;

  it("条目解析（parseEntryUri / parseDeepLink）带不带 m= 完全一致", () => {
    expect(parseEntryUri(ENTRY)).not.toBeNull();
    expect(parseEntryUri(ENTRY_M)).toEqual(parseEntryUri(ENTRY));
    // 深链层：urn / peerId / itemId 逐字相同（m 不进 urn、不进分集、不改 adult）
    expect(parseDeepLink(ENTRY_M, hasPeer)).toEqual(parseDeepLink(ENTRY, hasPeer));
  });

  it("导入解析对条目地址双双 null（m= 不改变形态判定）", () => {
    expect(parseImportUri(ENTRY)).toBeNull();
    expect(parseImportUri(ENTRY_M)).toBe(parseImportUri(ENTRY));
  });

  it("条目的 m= 只进 ignoredParams，不产生任何镜像候选", () => {
    const withM = parsePppUri(ENTRY_M);
    expect(withM.ignoredParams).toEqual(["m"]);
    expect(withM.params).toEqual({});
    expect(parsePppUri(ENTRY).ignoredParams).toEqual([]);
    // 镜像逻辑唯一的读数入口：条目地址喂批量解析器必须 INVALID_URI，镜像永不出现
    expect(code(() => parsePppBatchUri(ENTRY_M))).toBe("INVALID_URI");
    expect(batchMirrors(ENTRY_M)).toEqual([]);
    expect(batchMirrors(ENTRY)).toEqual([]);
  });
});

describe("m= 兼容面 · readMirrors 前向兼容（升 0.3.0 只需改口径，不改实现）", () => {
  it("合法 mirrors 原序返回（声明顺序 = 回退顺序）", () => {
    expect(readMirrors({ mirrors: ["https://a", "https://b"] })).toEqual([
      "https://a",
      "https://b",
    ]);
  });

  it("缺字段 / null / 非数组 / 非字符串项 一律 []，全程不抛", () => {
    const bad: unknown[] = [{}, null, { mirrors: "x" }, { mirrors: [1, null] }];
    for (const input of bad) {
      expect(() => readMirrors(input)).not.toThrow();
      expect(readMirrors(input)).toEqual([]);
    }
  });
});
