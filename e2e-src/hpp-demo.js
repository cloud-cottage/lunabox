// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * M2c 自造 HPP 1.0 插件夹具（e2e-src/hpp-demo.js）
 *
 * 红线：**全自造、单文件、零 import**；不含任何真实站点 / 剧集 / 直链。
 * 数据一律是「示例 L1 条目 N」这类占位；播放地址是本机占位
 * `http://127.0.0.1:5324/demo-l1.m3u8`（浏览器内无宿主代理时预期「加载失败但 URL 正确」）。
 *
 * 结构（对齐 hpp-bridge 的 `HppModule`）：
 *   - `export const meta`      —— HPP 1.0 元数据（protocol: 1）
 *   - `export const domProbe`  —— 模块级隔离探针：插件在哪个 realm 被 import，这里就反映哪个 realm
 *   - `export default (hg) => …` —— 8 个能力面（endpoints / home×2 / catalog×2 /
 *                                  search / media×2 / comments）
 *
 * 每次能力调用都会先跑一次「宿主注入自检」（只跑一次，结果缓存）：
 *   1. `hg.storage.set → hg.storage.get` 写读回环；
 *   2. `hg.http.fetch` 打一个**不存在的本地地址** `127.0.0.1:59999` 并优雅降级；
 *   3. 两条证据 `console.log` 出去，同时写进条目 `description` 回传给宿主。
 *
 * M2d 追加：每条占位条目带 **AES-128-CBC 加密封面**（`e2e-src/cover-aes-cbc.enc`，
 * key/iv = Base64(UTF-8)）；另有一个熔断压测条目 `l1-item-fail`（不进任何分类，
 * 只有搜索能搜到），`resolvePlayback` 对它必抛 `UPSTREAM_ERROR` —— 连续 5 次播放失败
 * 即把 `demo-l1:media` 的熔断打开，供设置页「网络 · 诊断」观测。
 */

/** HPP 1.0 插件元数据（loader 会校验 id / name / default / protocol） */
export const meta = {
  id: "demo-l1",
  name: "演示 L1 脚本源",
  version: "1.0.0",
  protocol: 1,
  kind: "source",
  mature: false,
  description: "自造 L1 脚本源夹具：分类 / 搜索 / 详情 / 播放占位数据（非真实内容）",
};

/**
 * 模块级隔离探针：在插件被 import 的那个 realm 里求值。
 * 沙箱（worker / Node realm）里没有 window/document —— `typeof` 拿到 "undefined"，
 * 真去读 `document.title` 必须 ReferenceError。
 */
export const domProbe = (() => {
  const p = { window: typeof window, document: typeof document };
  try {
    p.documentAccess = String(document.title);
  } catch (e) {
    p.documentAccess = `throw:${e && e.name ? e.name : "Error"}`;
  }
  return p;
})();

/** 不存在的本地地址：连接必被拒绝，用来证明 hg.http.fetch 真的由宿主代发并可降级 */
const PROBE_URL = "http://127.0.0.1:59999/hpp-demo-probe";
/** hg.storage 写读回环用的键（宿主侧后端，浏览器 = localStorage） */
const STORE_KEY = "demo-l1:loopback";
/** 播放占位地址（本机 dev server，仅占位，允许加载失败） */
const STREAM_URL = "http://127.0.0.1:5342/index.m3u8";

/**
 * M2d 自造封面（`e2e-src/cover-aes-cbc.enc`）：
 * 一张 **64×64 纯色 PNG** 经 AES-128-CBC + PKCS7 加密后的密文（144 字节），不含任何真实图片。
 * `key` / `iv` 是 **Base64(UTF-8)**（解码后各 16 字节明文），与 `hpp-bridge` 的
 * `decryptAesCbc` 同一口径（不是 hex）。同源相对路径：宿主用插件 URL 的 origin 解析。
 */
const COVER_URL = "/e2e-src/cover-aes-cbc.enc";
const COVER_TRANSFORM = {
  type: "aes-cbc",
  key: "bGl1Ym8tbTJkLWtleS0wMQ==",
  iv: "bGl1Ym8tbTJkLWl2LTAwMQ==",
  padding: "pkcs7",
};

const CATEGORIES = [
  { id: "l1-cat-series", label: "示例 L1 剧集", subs: ["全部", "示例 L1 子类甲"] },
  { id: "l1-cat-short", label: "示例 L1 短片", subs: ["全部"] },
];

/** 6 个占位条目：前 3 条归剧集，后 3 条归短片 */
const ITEMS = Array.from({ length: 6 }, (_, i) => {
  const n = i + 1;
  return {
    id: `l1-item-${n}`,
    title: `示例 L1 条目 ${n}`,
    // M2d：每条都带自造的 AES-CBC 加密封面（解密后是 64×64 纯色 PNG）
    cover: { url: COVER_URL, transform: COVER_TRANSFORM },
    type: n <= 3 ? "series" : "short",
    tags: ["示例", "占位"],
    score: 7 + (n % 3),
    stats: { plays: 100 + n * 7, likes: 10 + n },
    author: { id: "l1-author", name: "示例 L1 作者" },
    episodeCount: 3,
    status: n % 2 === 1 ? "ongoing" : "finished",
    categoryId: n <= 3 ? "l1-cat-series" : "l1-cat-short",
    sub: n % 2 === 1 ? "示例 L1 子类甲" : "全部",
    addedAt: 1700000000000 + n * 86400000,
    hot: 60 + n * 11,
  };
});

/**
 * M2d 熔断压测条目：`resolvePlayback` 对它**必抛 `UPSTREAM_ERROR`**，
 * 连续 5 次播放失败即可把 `demo-l1:media` 的熔断打开（设置页诊断可见）。
 * `categoryId` 故意不在 `CATEGORIES` 里 —— 首页 / 分类都不出现它，只有搜索能搜到
 * （搜「熔断」），标题里也不含「示例」，不影响既有搜索计数口径。
 */
ITEMS.push({
  id: "l1-item-fail",
  title: "熔断压测条目",
  type: "short",
  tags: ["熔断", "压测"],
  score: 1,
  stats: { plays: 0, likes: 0 },
  author: { id: "l1-author", name: "示例 L1 作者" },
  episodeCount: 1,
  status: "ongoing",
  categoryId: "l1-cat-internal",
  sub: "全部",
  addedAt: 1700000000000,
  hot: 1,
});

const SORTERS = {
  new: (a, b) => b.addedAt - a.addedAt,
  hot: (a, b) => b.hot - a.hot,
  name: (a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"),
};

function msgOf(err) {
  return err && err.message ? err.message : String(err);
}

function codeOf(err) {
  if (err && typeof err.code === "string" && err.code) return err.code;
  return err && err.name ? err.name : "Error";
}

export default function (hg) {
  /* ---------------- 隔离探针（工厂里同步求值一次） ---------------- */
  const probe = {
    window: domProbe.window,
    document: domProbe.document,
    documentAccess: domProbe.documentAccess,
    hgFrozen: Object.isFrozen(hg),
  };
  try {
    // ESM 严格模式 + 注入前冻结 ⇒ 写入必须 TypeError；写进去了就说明 hg 没冻住
    hg.__tamper = 1;
    probe.hgWrite = "accepted";
  } catch (e) {
    probe.hgWrite = `throw:${e && e.name ? e.name : "Error"}`;
  }

  /* ---------------- 宿主注入自检（只跑一次，结果缓存） ---------------- */
  let evidencePromise = null;
  let evidenceLine = "";

  function runEvidence() {
    const out = { storage: "pending", http: "pending" };
    const token = `demo-l1-${Date.now()}`;
    return hg.storage
      .set(STORE_KEY, { token, at: Date.now() })
      .then(() => hg.storage.get(STORE_KEY))
      .then(
        (back) => {
          out.storage =
            back && back.token === token
              ? `loopback-ok:${back.token}`
              : `loopback-mismatch:${JSON.stringify(back === undefined ? null : back)}`;
        },
        (err) => {
          out.storage = `error:${msgOf(err)}`;
        },
      )
      .then(() =>
        hg.http.fetch({ url: PROBE_URL, timeoutMs: 2000, responseType: "text" }),
      )
      .then(
        (res) => {
          out.http = `unexpected-ok:${res.status}`;
        },
        (err) => {
          out.http = `degraded:${codeOf(err)}:${msgOf(err)}`;
        },
      )
      .then(() => {
        evidenceLine =
          `隔离 window=${probe.window} document=${probe.document}` +
          ` 访问=${probe.documentAccess} hg冻结=${probe.hgFrozen} hg写入=${probe.hgWrite}` +
          ` | storage=${out.storage} | http=${out.http}`;
        out.line = evidenceLine;
        try {
          console.log(`[hpp-demo] hg.storage 回环 → ${out.storage}`);
          console.log(`[hpp-demo] hg.http.fetch 降级 → ${out.http}`);
          console.log(`[hpp-demo] 隔离探针 → ${JSON.stringify(probe)}`);
        } catch {
          /* 沙箱没有 console 时静默降级：证据已随字段回传 */
        }
        return out;
      });
  }

  function evidence() {
    if (!evidencePromise) evidencePromise = runEvidence();
    return evidencePromise;
  }

  const line = () => evidenceLine || "（宿主注入自检尚未完成）";

  /** 占位条目 → 回传视图（description 携带两条证据，便于宿主 / 单测断言） */
  const view = (item) => ({ ...item, description: line() });

  const itemsOf = (categoryId) =>
    ITEMS.filter((item) => item.categoryId === categoryId);

  function pageOf(list, sort, cursor) {
    const key = sort === "hot" || sort === "name" ? sort : "new";
    const ordered = [...list].sort(SORTERS[key]);
    const startRaw = cursor ? Number(cursor) : 0;
    const start = Number.isFinite(startRaw) && startRaw > 0 ? Math.floor(startRaw) : 0;
    const slice = ordered.slice(start, start + 4);
    return {
      items: slice.map(view),
      next: start + 4 < ordered.length ? String(start + 4) : null,
    };
  }

  function episodes(lineId, count) {
    return Array.from({ length: count }, (_, i) => ({
      id: `${lineId}-e${i + 1}`,
      index: i + 1,
      episodeNumber: i + 1,
      label: `第 ${i + 1} 集`,
      title: `示例 L1 第 ${i + 1} 集`,
      durationSec: 600 + i * 30,
      urls: [
        {
          url: STREAM_URL,
          kind: "media",
          format: "hls",
          codec: "h264",
          label: "示例 L1 720p",
        },
      ],
    }));
  }

  const LINES = [
    { id: "l1-line-a", kind: "main", label: "示例 L1 线路 A" },
    { id: "l1-line-b", kind: "extra", label: "示例 L1 线路 B" },
  ];

  const COMMENTS = [
    {
      id: "l1-comment-1",
      text: "示例 L1 评论 1（占位，非真实内容）",
      author: { name: "示例 L1 读者" },
      likes: 3,
    },
    {
      id: "l1-comment-2",
      text: "示例 L1 评论 2（占位，非真实内容）",
      author: { name: "示例 L1 路人" },
      likes: 1,
    },
  ];

  /* ---------------- 8 个能力面 ---------------- */
  return {
    endpoints: {
      /** 固定主站（本机占位），离线也必须非空 —— HPP 约定 */
      async list() {
        return [{ id: "main", url: "http://127.0.0.1:5324/", label: "示例 L1 线路" }];
      },
    },

    home: {
      async getSections() {
        await evidence();
        return {
          items: CATEGORIES.map((cat) => ({
            id: cat.id,
            title: cat.label,
            layout: "row",
            items: itemsOf(cat.id).map(view),
          })),
        };
      },
      async listSection(params) {
        await evidence();
        const sectionId = params && params.sectionId;
        if (!CATEGORIES.some((c) => c.id === sectionId)) {
          throw new hg.PluginError("NOT_FOUND", `未知分区：${sectionId}`);
        }
        return pageOf(itemsOf(sectionId), undefined, params && params.cursor);
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map((c) => ({ id: c.id, label: c.label }));
      },
      async list(params) {
        await evidence();
        const wanted = params && params.categoryId;
        const categoryId =
          !wanted || wanted === "all" ? CATEGORIES[0].id : wanted;
        if (!CATEGORIES.some((c) => c.id === categoryId)) {
          throw new hg.PluginError("NOT_FOUND", `未知分类：${categoryId}`);
        }
        return pageOf(itemsOf(categoryId), params && params.sort, params && params.cursor);
      },
    },

    search: {
      async search(params) {
        await evidence();
        const q = String((params && params.query) || "")
          .trim()
          .toLowerCase();
        const hits = ITEMS.filter((item) => {
          if (!q) return true;
          const hay = `${item.title} ${item.tags.join(" ")}`.toLowerCase();
          return hay.indexOf(q) >= 0;
        });
        return { items: hits.map(view), next: null };
      },
    },

    media: {
      async getDetail(params) {
        await evidence();
        const id = String((params && params.id) || "");
        const base = ITEMS.find((item) => item.id === id);
        if (!base) throw new hg.PluginError("NOT_FOUND", `未知条目：${id}`);
        return {
          ...base,
          description: line(),
          playlists: LINES.map((l) => ({
            id: l.id,
            kind: l.kind,
            label: l.label,
            episodes: episodes(l.id, l.id === "l1-line-a" ? 3 : 2),
          })),
        };
      },
      async resolvePlayback(params) {
        await evidence();
        // M2d 熔断压测：`l1-item-fail` 必抛 UPSTREAM_ERROR（连续 5 次 → media 熔断打开）
        const mediaId = String((params && params.mediaId) || "");
        if (mediaId.includes("fail")) {
          throw new hg.PluginError(
            "UPSTREAM_ERROR",
            `示例上游拒绝解析播放地址：${mediaId}`,
          );
        }
        return {
          streams: [
            {
              url: STREAM_URL,
              kind: "media",
              format: "hls",
              codec: "h264",
              label: "示例 L1 720p",
            },
          ],
          durationSec: 900,
        };
      },
    },

    comments: {
      async list() {
        await evidence();
        return { items: COMMENTS.map((c) => ({ ...c })), next: null };
      },
    },
  };
}
