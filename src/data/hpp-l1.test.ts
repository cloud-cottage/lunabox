// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/// <reference types="vite/client" />
/**
 * M2c 单测：自造 HPP 1.0 插件夹具 `e2e-src/hpp-demo.js` 的**隔离断言** + L0 / L1 双源共存。
 *
 * 隔离断言（两条，硬口径）：
 *   1. 插件运行环境里 `typeof window === 'undefined'`、`typeof document === 'undefined'`，
 *      且真去读 `document.title` 必须 ReferenceError（同 realm 与 Worker 都要过）；
 *   2. 注入给插件的 `hg` 是冻结的：`Object.isFrozen(hg) === true`，插件内写入 `hg` 必 TypeError。
 *
 * 红线：不连网 —— 插件里的 `hg.http.fetch` 打的是**必被拒绝**的本机地址
 * `127.0.0.1:59999`，断言的是「优雅降级」而不是成功；夹具全自造、零 import、无真实内容。
 */
import { entryUri } from "../ppp-addr";
import { describe, expect, it } from "vitest";
import {
  createHgHost,
  createPluginEngine,
  freezeHg,
  loadPluginFromSource,
  type PluginEngine,
} from "@ppp0/hpp-bridge";
import SOURCE from "../../e2e-src/hpp-demo.js?raw";
import {
  BROWSE_PEERS,
  RUNTIME_PEER_ID,
  fetchCategories,
  fetchCategoryGrid,
  fetchSearch,
  getDetail,
  getPlayback,
  getRuntime,
  registerHppPeer,
  search,
  sections,
  setPeerEnabled,
} from "./runtimeProvider";
const L1_PEER_ID = "demo-l1";
const L1_ALIAS = "script-hpp-demo";
const HOST = { policy: { allowHttp: true, allowPrivateHosts: true } };
const ctx = {
  requestId: "m2c-test",
  deadline: null,
  signal: new AbortController().signal,
};

type FixtureModule = {
  meta: { id: string; name: string; version: string; protocol?: number };
  domProbe?: { window?: string; document?: string; documentAccess?: string };
};

type SectionView = {
  title: string;
  items: { title: string; description?: string }[];
};

/** 插件回传的证据行：隔离探针 + hg.storage 回环 + hg.http.fetch 降级，三段都在里面 */
async function evidenceLine(engine: PluginEngine): Promise<string> {
  const data = (await engine.capabilities.home!.getSections({}, ctx)) as {
    items: SectionView[];
  };
  const line = data.items[0]?.items[0]?.description ?? "";
  expect(line).not.toBe("");
  return line;
}

describe("M2c 隔离断言：插件运行环境没有 DOM，hg 被冻结", () => {
  it("模块级探针：typeof window / document 都是 undefined，真读 document.title 必 ReferenceError", async () => {
    const mod = (await loadPluginFromSource(SOURCE)) as unknown as FixtureModule;
    expect(mod.meta.id).toBe(L1_PEER_ID);
    expect(mod.meta.protocol).toBe(1);
    expect(mod.domProbe?.window).toBe("undefined");
    expect(mod.domProbe?.document).toBe("undefined");
    expect(String(mod.domProbe?.documentAccess)).toMatch(/^throw:ReferenceError/);
  });

  it("注入前冻结：Object.isFrozen(hg) === true，且插件内写入 hg 被拒（回传 hg写入=throw:…）", async () => {
    const hg = freezeHg(createHgHost(HOST));
    expect(Object.isFrozen(hg)).toBe(true);

    const engine = await createPluginEngine({ source: SOURCE, isolation: "none", host: HOST });
    expect(Object.isFrozen(engine.hg)).toBe(true);
    const line = await evidenceLine(engine);
    expect(line).toContain("hg冻结=true");
    expect(line).toContain("hg写入=throw:TypeError");
    engine.dispose();
  });

  it("同 realm（isolation=none）：window / document 不可见，两条宿主注入证据都在", async () => {
    const engine = await createPluginEngine({ source: SOURCE, isolation: "none", host: HOST });
    expect(engine.isolation).toBe("none");
    const line = await evidenceLine(engine);
    expect(line).toContain("window=undefined");
    expect(line).toContain("document=undefined");
    expect(line).toContain("访问=throw:ReferenceError");
    expect(line).toContain("storage=loopback-ok:");
    expect(line).toContain("http=degraded:");
    engine.dispose();
  });

  it("Worker 隔离（真实 worker 线程 realm）：同一组断言照样全绿", async () => {
    const engine = await createPluginEngine({ source: SOURCE, isolation: "worker", host: HOST });
    expect(engine.isolation).toBe("worker");
    const line = await evidenceLine(engine);
    expect(line).toContain("window=undefined");
    expect(line).toContain("document=undefined");
    expect(line).toContain("访问=throw:ReferenceError");
    expect(line).toContain("hg冻结=true");
    expect(line).toContain("hg写入=throw:TypeError");
    expect(line).toContain("storage=loopback-ok:");
    expect(line).toContain("http=degraded:");
    engine.dispose();
  });
});

describe("M2c L0 + L1 双源共存（runtime 分支全链路）", () => {
  it("registerHppPeer：插件装成 L1 peer，与 L0 并存且别名可解析", async () => {
    const info = await registerHppPeer(L1_ALIAS, SOURCE);
    expect(info.peerId).toBe(L1_PEER_ID);
    expect(info.name).toBe("演示 L1 脚本源");
    expect(info.version).toBe("1.0.0");
    expect(info.riskLevel).toBe("safe");
    expect(info.capabilities).toEqual(
      expect.arrayContaining(["endpoints", "browse", "catalog", "search", "detail", "playback", "comments"]),
    );

    const runtime = await getRuntime();
    expect(runtime.listPeers().map((p) => p.id)).toEqual([RUNTIME_PEER_ID, L1_PEER_ID]);
    expect(runtime.getPeer(L1_ALIAS).id).toBe(L1_PEER_ID);
    expect(BROWSE_PEERS.map((p) => p.peerId)).toEqual([RUNTIME_PEER_ID, L1_PEER_ID]);
  });

  it("首页分区：L0 与 L1 的分区同时在，各源条目标题是自己的占位数据", async () => {
    const secs = await sections();
    const titles = secs.map((s) => s.title);
    expect(titles).toContain("示例剧集"); // L0
    expect(titles).toContain("示例电影"); // L0
    expect(titles).toContain("示例 L1 剧集"); // L1
    expect(titles).toContain("示例 L1 短片"); // L1

    const l0 = secs.find((s) => s.title === "示例剧集")!.items.map((i) => i.title);
    const l1 = secs.find((s) => s.title === "示例 L1 剧集")!.items.map((i) => i.title);
    expect(l0[0]).toMatch(/^示例剧集 \d\d$/);
    expect(l1).toEqual(["示例 L1 条目 1", "示例 L1 条目 2", "示例 L1 条目 3"]);
  });

  it("分类：两个源的分类都在；网格按「分类归属的源」路由（传错 peerId 也回正）", async () => {
    const ids = (await fetchCategories()).map((c) => c.id);
    expect(ids).toContain("cat-demo-series");
    expect(ids).toContain("cat-demo-movie");
    expect(ids).toContain("l1-cat-series");
    expect(ids).toContain("l1-cat-short");

    const l0 = await fetchCategoryGrid({
      peerId: RUNTIME_PEER_ID,
      categoryId: "cat-demo-series",
      sub: "全部",
      sort: "new",
    });
    expect(l0.items).toHaveLength(6);
    expect(l0.items.every((i) => i.peerId === RUNTIME_PEER_ID)).toBe(true);

    const l1 = await fetchCategoryGrid({
      peerId: L1_PEER_ID,
      categoryId: "l1-cat-series",
      sub: "全部",
      sort: "new",
    });
    expect(l1.items).toHaveLength(3);
    expect(l1.items.every((i) => i.peerId === L1_PEER_ID)).toBe(true);

    const routed = await fetchCategoryGrid({
      peerId: RUNTIME_PEER_ID,
      categoryId: "l1-cat-short",
      sub: "全部",
      sort: "new",
    });
    expect(routed.items).toHaveLength(3);
    expect(routed.items.every((i) => i.peerId === L1_PEER_ID)).toBe(true);
  });

  it("搜索：单源档命中 L1；综合档（不传 peerId）两个源都命中", async () => {
    const single = await fetchSearch(L1_PEER_ID, "示例 L1");
    expect(single.length).toBeGreaterThan(0);
    expect(single.every((i) => i.peerId === L1_PEER_ID)).toBe(true);
    expect(single[0].title).toMatch(/^示例 L1 条目 /);

    const both = await search("示例");
    expect(both.items.some((i) => i.peerId === RUNTIME_PEER_ID)).toBe(true);
    expect(both.items.some((i) => i.peerId === L1_PEER_ID)).toBe(true);
  });

  it("详情 / 播放：线路与分集来自插件，播放地址来自插件声明的 STREAM_URL", async () => {
    const detail = await getDetail(entryUri(L1_PEER_ID, "l1-item-1"));
    expect(detail.peerId).toBe(L1_PEER_ID);
    expect(detail.title).toBe("示例 L1 条目 1");
    expect(detail.playlists).toHaveLength(2);
    expect(detail.playlists[0].label).toBe("示例 L1 线路 A");
    expect(detail.playlists[0].episodes).toHaveLength(3);
    expect(detail.playlists[1].episodes).toHaveLength(2);

    const pb = await getPlayback(`${entryUri(L1_PEER_ID, "l1-item-1")}#l1-line-a-1`);
    expect(pb.streams).toHaveLength(1);
    // 夹具的 STREAM_URL 指向本机真 HLS（e2e 用），断言「是插件给的那个 m3u8」而不是写死文件名
    expect(pb.streams[0].url).toMatch(/127\.0\.0\.1:\d+\/index\.m3u8$/);
    expect(pb.streams[0].label).toBe("示例 L1 720p");
    expect(pb.durationSec).toBe(900);
  });

  it("宿主注入自检：hg.storage 写读回环 + hg.http.fetch 降级两条证据随字段回传", async () => {
    const secs = await sections();
    const l1 = secs.find((s) => s.title === "示例 L1 剧集")!;
    const line = l1.items[0].description ?? "";
    expect(line).toContain("storage=loopback-ok:");
    expect(line).toContain("http=degraded:");
    expect(line).toContain("window=undefined");
    expect(line).toContain("hg冻结=true");
  });

  it("启停：停用 L1 后聚合只剩 L0，再启用立即恢复", async () => {
    await setPeerEnabled(L1_PEER_ID, false);
    const off = await sections();
    expect(off.some((s) => s.title.startsWith("示例 L1"))).toBe(false);

    await setPeerEnabled(L1_PEER_ID, true);
    const on = await sections();
    expect(on.some((s) => s.title.startsWith("示例 L1"))).toBe(true);
  });
});
