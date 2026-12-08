// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * M2b 单测：runtimeProvider 的转换函数 + 错误映射 + 自造 L0 夹具的真数据链。
 *
 * 红线：不连网、不碰真实站点 —— `e2e-src/l0-demo.json` 是自造夹具，
 * 播放地址是本地占位 `http://127.0.0.1:5316/demo.m3u8`。
 */
import { entryUri } from "../ppp-addr";
import { describe, expect, it, vi } from "vitest";
import { PppError, type PppCategory, type PppItem } from "@ppp0/core";
import {
  RUNTIME_PEER_ID,
  createRuntime,
  fetchCategories,
  fetchCategoryGrid,
  fetchCategoryPreview,
  fetchSearch,
  fetchStage,
  getDetail,
  getPlayback,
  getRuntime,
  sections,
  toBrowseCategory,
  toBrowseItem,
  toStageItem,
  uiErrorOf,
} from "./runtimeProvider";
import {
  __setBackendForTests,
  createMemoryBackend,
  invalidateAll,
} from "./listCache";

const DEMO_URL = "http://127.0.0.1:5316/demo.m3u8";

const sampleItem: PppItem = {
  urn: entryUri(RUNTIME_PEER_ID, "s01"),
  peerId: RUNTIME_PEER_ID,
  id: "s01",
  title: "示例剧集 01",
  type: "series",
  riskLevel: "safe",
  author: { id: "author-1", name: "示例作者 1" },
  stats: { plays: 1280, likes: 264 },
};

describe("转换函数：PPP 视图 → UI 数据结构", () => {
  it("toBrowseCategory：label→name，icon 缺省回落 doc，subs 缺省给「全部」", () => {
    const full = toBrowseCategory({
      id: "cat-demo-series",
      label: "示例剧集",
    } as PppCategory & { name?: string; desc?: string; icon?: string; subs?: string[] });
    expect(full.name).toBe("示例剧集");
    expect(full.icon).toBe("doc");
    expect(full.subs).toEqual(["全部"]);

    const raw = toBrowseCategory({
      id: "cat-demo-movie",
      label: "示例电影",
      name: "示例电影",
      desc: "自造占位",
      icon: "film",
      subs: ["全部", "示例子类甲"],
    } as PppCategory & { name?: string; desc?: string; icon?: string; subs?: string[] });
    expect(raw.name).toBe("示例电影");
    expect(raw.desc).toBe("自造占位");
    expect(raw.icon).toBe("film");
    expect(raw.subs).toEqual(["全部", "示例子类甲"]);
  });

  it("toBrowseItem：分类 / 子分类 / 作者 / 播放点赞 / 播放地址取自 L0 文档元数据", () => {
    const item = toBrowseItem(sampleItem);
    expect(item.categoryId).toBe("cat-demo-series");
    expect(item.sub).toBe("示例子类甲");
    expect(item.author).toBe("示例作者 1");
    expect(item.playCount).toBe(1280);
    expect(item.likeCount).toBe(264);
    expect(item.streamUrl).toBe(DEMO_URL);
    expect(item.riskLevel).toBe("safe");
    expect(item.id).toBe("s01");
    expect(item.peerId).toBe(RUNTIME_PEER_ID);
  });

  it("toStageItem：舞台条目先不带播放地址（等 runtime.playback 回填）", () => {
    const stage = toStageItem(sampleItem);
    expect(stage.streamUrl).toBe("");
    expect(stage.urn).toBe(entryUri(RUNTIME_PEER_ID, "s01"));
    expect(stage.title).toBe("示例剧集 01");
  });
});

describe("错误映射：CANCELLED/TIMEOUT 原样上抛，circuitOpen 保留", () => {
  it("CANCELLED 返回同一个对象（code / cause 都不动）", () => {
    const err = new PppError("CANCELLED", "用户取消");
    expect(uiErrorOf(err)).toBe(err);
  });

  it("TIMEOUT 返回同一个对象", () => {
    const err = new PppError("TIMEOUT", "上游超时");
    expect(uiErrorOf(err)).toBe(err);
  });

  it("熔断的 UPSTREAM_ERROR 换成 Error，但 cause.circuitOpen 与 code 保留", () => {
    const source = new PppError("UPSTREAM_ERROR", "已熔断", {
      cause: { circuitOpen: true },
    });
    const mapped = uiErrorOf(source);
    expect(mapped).not.toBe(source);
    expect(mapped).toBeInstanceOf(Error);
    expect((mapped as Error).message).toBe("已熔断");
    expect((mapped as Error & { code?: string }).code).toBe("UPSTREAM_ERROR");
    expect(
      ((mapped as Error & { cause?: { circuitOpen?: boolean } }).cause ?? {})
        .circuitOpen,
    ).toBe(true);
  });

  it("普通 Error 原样返回（页面的 isAbortError 口径不受影响）", () => {
    const err = new Error("aborted");
    err.name = "AbortError";
    expect(uiErrorOf(err)).toBe(err);
  });
});

describe("自造 L0 夹具 → @ppp0/runtime 真数据链", () => {
  it("sections()：分区标题全部 ⊆ 夹具分类名（首页分区标题断言的同款口径）", async () => {
    const list = await sections();
    const names = await fetchCategories();
    expect(list.length).toBeGreaterThan(0);
    for (const section of list) {
      expect(names.map((c) => c.name)).toContain(section.title);
    }
  });

  it("createRuntime()：单例可重复调用且只注册一个 peer", async () => {
    const a = await createRuntime();
    const b = await createRuntime();
    expect(a).not.toBe(b);
    expect(a.listPeers().map((p) => p.id)).toEqual([RUNTIME_PEER_ID]);
    expect(b.listPeers()).toHaveLength(1);
  });

  it("fetchCategories()：2 个分类，字段齐（与夹具一致）", async () => {
    const cats = await fetchCategories();
    expect(cats.map((c) => c.id)).toEqual([
      "cat-demo-series",
      "cat-demo-movie",
    ]);
    expect(cats[0].icon).toBe("tv");
    expect(cats[1].subs[0]).toBe("全部");
  });

  it("fetchCategoryGrid()：每类 6 条；子分类过滤后 3 条", async () => {
    const all = await fetchCategoryGrid({
      peerId: RUNTIME_PEER_ID,
      categoryId: "cat-demo-series",
      sub: "全部",
      sort: "new",
    });
    expect(all.items).toHaveLength(6);
    expect(all.nextCursor).toBeNull();

    const sub = await fetchCategoryGrid({
      peerId: RUNTIME_PEER_ID,
      categoryId: "cat-demo-series",
      sub: "示例子类甲",
      sort: "hot",
    });
    expect(sub.items).toHaveLength(3);
    expect(sub.items.every((i) => i.sub === "示例子类甲")).toBe(true);
  });

  it("fetchCategoryPreview() / fetchSearch()：预览取前 12 条，搜索按关键词命中", async () => {
    const preview = await fetchCategoryPreview(
      RUNTIME_PEER_ID,
      "cat-demo-movie",
    );
    expect(preview).toHaveLength(6);
    const hits = await fetchSearch(RUNTIME_PEER_ID, "示例剧集");
    expect(hits).toHaveLength(6);
    expect(hits.every((i) => i.categoryId === "cat-demo-series")).toBe(true);
  });

  it("getDetail()：带分集条目 2 条线路 × 3 集", async () => {
    const detail = await getDetail(entryUri(RUNTIME_PEER_ID, "s01"));
    expect(detail.playlists).toHaveLength(2);
    expect(detail.playlists[0].episodes).toHaveLength(3);
    expect(detail.playlists[1].episodes).toHaveLength(3);
  });

  it("getPlayback()：播放地址来自 runtime（本地占位 demo.m3u8）", async () => {
    const pb = await getPlayback(`${entryUri(RUNTIME_PEER_ID, "s01")}#pl-a-1`);
    expect(pb.streams).toHaveLength(1);
    expect(pb.streams[0].url).toBe(DEMO_URL);
    expect(pb.durationSec).toBe(1260);
  });

  it("非法 urn：getDetail 拒绝且 message 可见", async () => {
    await expect(getDetail(entryUri("demo-l0", "does-not-exist"))).rejects.toThrow(
      /does-not-exist/,
    );
    // v1.0：首段必须是评级字母，`ppp://bad` 属裸/非法形态 ⇒ core 直接 INVALID_URI
    await expect(getDetail("ppp://bad")).rejects.toThrow(/地址语法非法|INVALID_URI/);
  });
});

describe("本地清单缓存接入：第二次取数不再触底 runtime", () => {
  it("fetchStage()：第二次调用命中缓存，runtime.home 不再被调用", async () => {
    __setBackendForTests(createMemoryBackend());
    await invalidateAll();
    const runtime = await getRuntime();
    const home = vi.spyOn(runtime, "home");

    const first = await fetchStage([RUNTIME_PEER_ID]);
    const callsAfterFirst = home.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(first.items.length).toBeGreaterThan(0);

    const second = await fetchStage([RUNTIME_PEER_ID]);
    expect(home.mock.calls.length).toBe(callsAfterFirst);
    expect(second).toEqual(first);
    home.mockRestore();
  });

  it("getDetail()：第二次调用命中缓存，runtime.detail 不再被调用", async () => {
    __setBackendForTests(createMemoryBackend());
    await invalidateAll();
    const runtime = await getRuntime();
    const detail = vi.spyOn(runtime, "detail");
    const urn = entryUri(RUNTIME_PEER_ID, "s01");

    await getDetail(urn);
    const callsAfterFirst = detail.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    await getDetail(urn);
    expect(detail.mock.calls.length).toBe(callsAfterFirst);
    detail.mockRestore();
  });

  it("fetchCategoryPreview()：第二次调用命中分类页缓存，runtime.catalog 不再被调用", async () => {
    __setBackendForTests(createMemoryBackend());
    await invalidateAll();
    const runtime = await getRuntime();
    const catalog = vi.spyOn(runtime, "catalog");

    const first = await fetchCategoryPreview(RUNTIME_PEER_ID, "cat-demo-series");
    const callsAfterFirst = catalog.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(first.length).toBeGreaterThan(0);

    const second = await fetchCategoryPreview(RUNTIME_PEER_ID, "cat-demo-series");
    expect(catalog.mock.calls.length).toBe(callsAfterFirst);
    expect(second).toEqual(first);
    catalog.mockRestore();
  });

  it("invalidateAll() 之后重新取数：runtime.home 再被调用", async () => {
    __setBackendForTests(createMemoryBackend());
    await invalidateAll();
    const runtime = await getRuntime();
    const home = vi.spyOn(runtime, "home");

    await fetchStage([RUNTIME_PEER_ID]);
    const callsAfterFirst = home.mock.calls.length;

    await invalidateAll();
    await fetchStage([RUNTIME_PEER_ID]);
    expect(home.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    home.mockRestore();
  });
});
