// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 导入源健康度：按 `(addressIdentity, host)` 记成功 / 失败与时间，失败走指数退避。
 *
 * 用途只有一件：给 `importCandidates.orderByHealth()` 判「谁先试、谁缓一缓」。
 * **退避只调顺序，不跳过候选** —— 调度器仍然会把每个候选都试到，只是把退避中的 host 沉底。
 *
 * 红线：
 *  - 读写**全部 try/catch 降级**：没 localStorage / 坏 JSON / 写满一律不抛（导入不能因记账失败挂掉）；
 *  - **无痕 / 隐藏态照写**（Kevin 2026-12-09 决定）：这张表只有「域名 + 成败 + 时间」，
 *    不含任何内容标识或观看痕迹，因此不受 history 的写入闸约束；反过来说，**不得**往这里
 *    加任何可反推内容的字段（如 itemId / 标题）；
 *  - key = `addressIdentity + "|" + host`（addressIdentity 由调用方算好传进来）。
 *
 * 退避阶梯：1min → 5min → 30min → 上限 1h；成功即清零（fail=0、backoffUntil=0）。
 */

export const SOURCE_HEALTH_KEY = "flow.sourceHealth";

export type SourceHealth = {
  /** 成功次数（采用该候选的次数） */
  ok: number;
  /** 连续失败次数（成功即清零） */
  fail: number;
  lastOkAt: number;
  lastFailAt: number;
  /** 退避截止时间（epoch ms；0 = 不在退避） */
  backoffUntil: number;
};

/** 导入侧退避阶梯：1min → 5min → 30min → 1h（索引 = 连续失败次数 - 1，超出取最后一档） */
export const BACKOFF_STEPS_MS: readonly number[] = [60_000, 300_000, 1_800_000, 3_600_000];

/**
 * **播放侧**退避阶梯（Kevin 2026-12-09 定稿，A 版）：
 * 媒体失败是域名级、瞬时的（CDN 边缘抖动 / 限速 / DNS 慢），不能套导入那套分钟级阶梯。
 * 5s → 15s → 60s → 5min 封顶；一次成功立即清零。
 */
export const MEDIA_BACKOFF_STEPS_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];

/** 表规模上限（防长期累积无限膨胀；超出按最近活动时间淘汰最旧的） */
export const MAX_HEALTH_ENTRIES = 200;

const EMPTY: SourceHealth = { ok: 0, fail: 0, lastOkAt: 0, lastFailAt: 0, backoffUntil: 0 };

/** 健康度 key：`addressIdentity|host` */
export function healthKey(identity: string, host: string): string {
  return `${identity}|${host}`;
}

/** 第 `fail` 次连续失败对应的退避时长（毫秒）；`fail <= 0` ⇒ 0。
 *  `ladder` 缺省 = 导入侧阶梯；播放侧传 `MEDIA_BACKOFF_STEPS_MS`。 */
export function backoffStep(
  fail: number,
  ladder: readonly number[] = BACKOFF_STEPS_MS,
): number {
  if (!Number.isFinite(fail) || fail <= 0) return 0;
  if (ladder.length === 0) return 0;
  const i = Math.min(Math.floor(fail), ladder.length) - 1;
  return ladder[i];
}

/** localStorage 句柄（node / 隐私模式下没有 ⇒ null；绝不抛） */
function storage(): Storage | null {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

function isSourceHealth(v: unknown): v is SourceHealth {
  if (!v || typeof v !== "object") return false;
  const h = v as Record<string, unknown>;
  return (
    typeof h.ok === "number" &&
    typeof h.fail === "number" &&
    typeof h.lastOkAt === "number" &&
    typeof h.lastFailAt === "number" &&
    typeof h.backoffUntil === "number"
  );
}

/** 读整张表；坏 JSON / 非对象 / 字段不全的条目一律丢弃（不抛） */
export function loadHealthTable(): Record<string, SourceHealth> {
  const ls = storage();
  if (!ls) return {};
  let raw: string | null = null;
  try {
    raw = ls.getItem(SOURCE_HEALTH_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, SourceHealth> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (isSourceHealth(value)) out[key] = value;
  }
  return out;
}

/**
 * 某个 addressIdentity 的 **host → 健康度**视图（`orderByHealth()` 直接吃这个形态）。
 * 表里其他 identity 的条目不会串进来。
 */
export function healthFor(
  identity: string,
  table: Record<string, SourceHealth> = loadHealthTable(),
): Record<string, SourceHealth | undefined> {
  const prefix = `${identity}|`;
  const out: Record<string, SourceHealth | undefined> = {};
  for (const [key, value] of Object.entries(table)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = value;
  }
  return out;
}

/** 单条健康度（没有记录 ⇒ 全 0 的初值，不写盘） */
export function healthOf(
  identity: string,
  host: string,
  table: Record<string, SourceHealth> = loadHealthTable(),
): SourceHealth {
  return table[healthKey(identity, host)] ?? { ...EMPTY };
}

/**
 * 记一次尝试结果（成功清零退避；失败按次数进下一档退避）。
 * 无痕 / 隐藏态 / 没有 localStorage / 写失败一律静默降级（零抛出）。
 */
export function recordHealth(
  identity: string,
  host: string,
  ok: boolean,
  now: number = Date.now(),
  ladder: readonly number[] = BACKOFF_STEPS_MS,
): void {
  const ls = storage();
  if (!ls) return;
  const table = loadHealthTable();
  const key = healthKey(identity, host);
  const prev = table[key] ?? EMPTY;
  const next: SourceHealth = ok
    ? {
        ok: prev.ok + 1,
        fail: 0, // 成功即清零
        lastOkAt: now,
        lastFailAt: prev.lastFailAt,
        backoffUntil: 0,
      }
    : {
        ok: prev.ok,
        fail: prev.fail + 1,
        lastOkAt: prev.lastOkAt,
        lastFailAt: now,
        backoffUntil: now + backoffStep(prev.fail + 1, ladder),
      };
  table[key] = next;
  const entries = Object.entries(table);
  if (entries.length > MAX_HEALTH_ENTRIES) {
    entries.sort((a, b) => activityOf(b[1]) - activityOf(a[1]));
    for (const [oldKey] of entries.slice(MAX_HEALTH_ENTRIES)) delete table[oldKey];
  }
  try {
    ls.setItem(SOURCE_HEALTH_KEY, JSON.stringify(table));
  } catch {
    /* 存储不可用 / 写满：静默降级 */
  }
}

function activityOf(h: SourceHealth): number {
  return Math.max(h.lastOkAt, h.lastFailAt);
}
