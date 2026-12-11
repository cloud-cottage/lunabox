// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 每行卡片数设置（`flow.gridCols`：auto|4|5|6|7|8，默认 auto）。
 * 设置页的 UI 在 UI-3b 接线；本文件只负责读写与校验，分类/搜索两页的网格与横滑预览共用。
 * 手动值优先于断点（页面侧直接写 data-cols，CSS 里手动档位的选择器覆盖 auto 档）。
 */

export type GridCols = "auto" | "4" | "5" | "6" | "7" | "8";

export const GRID_COLS_KEY = "flow.gridCols";

const VALID: readonly string[] = ["auto", "4", "5", "6", "7", "8"];

export function loadGridCols(): GridCols {
  try {
    const raw = localStorage.getItem(GRID_COLS_KEY);
    if (raw !== null && VALID.includes(raw)) return raw as GridCols;
  } catch {
    /* 存储不可用（隐私模式等）：回落默认值 */
  }
  return "auto";
}

export function saveGridCols(value: GridCols): void {
  try {
    localStorage.setItem(GRID_COLS_KEY, VALID.includes(value) ? value : "auto");
  } catch {
    /* 同上：静默降级 */
  }
}

/* ---------------- 全局设置 flow.settings（UI-3c 设置页） ---------------- */

export const SETTINGS_KEY = "flow.settings";

/** 启动后打开（路由 path；未知值回落 `/category`，存量 `"/"` 归一成 `/category`） */
export type StartupPage = "/" | "/sources" | "/settings";
export type ThemeMode = "dark" | "light";
export type DataSourceMode = "fixture" | "runtime";

export type FlowSettings = {
  /** 启动后打开 */
  startup: StartupPage;
  /** 首页自动播放（默认开） */
  autoplay: boolean;
  /** 默认倍速记忆（记住上次档位，默认开） */
  rateMemory: boolean;
  /** 记住的倍速档位（rateMemory 开时读写） */
  rate: number;
  /** 数据源档位（默认 fixture；runtime 未接入前保持 fixture） */
  dataSource: DataSourceMode;
  /** 主题（写 <html data-theme>） */
  theme: ThemeMode;
  /**
   * 画面亮度 0.3–2.0（默认 1.0）：**观看习惯，跨内容与重启沿用**
   * （播放器裸 ↑/↓ 调档时回写；换集 / 换作品不再重置）。
   */
  brightness: number;
  /**
   * **分类覆层打开时**的音量比例 0–1（默认 0.4，Kevin 2026-12-09：「降到原音量的一定比例，可以设置」）。
   * 只影响覆层期间的 `video.volume`，关掉覆层立刻回到 1.0；不写进静音状态。
   */
  bgVolume: number;
  /**
   * **更新源**（JSON 清单 URL；空 = 未配置）。
   * 清单契约（`latest.json`）：`{ "latest": "1.0.45", "url": "https://…/LunaBox_1.0.45.dmg", "notes": "..." }`
   * 只认 http(s)；`btn_update` 用它做版本比较，优于内置默认（`HomeBar.UPDATE_FEED`）。
   */
  updateFeed: string;
};

export const DEFAULT_SETTINGS: FlowSettings = {
  startup: "/",
  autoplay: true,
  rateMemory: true,
  rate: 1,
  dataSource: "fixture",
  theme: "dark",
  brightness: 1,
  bgVolume: 0.4,
  updateFeed: "",
};

/** 更新源归一：只认 http(s) URL，其余（空串 / 残缺 / 非字符串）一律回落空 = 未配置 */
export function normalizeUpdateFeed(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = v.trim();
  return /^https?:\/\/\S+$/i.test(t) ? t : "";
}

/** 背景播放音量上下界（0 = 静音保留画面，1 = 不降） */
export const BG_VOLUME_MIN = 0;
export const BG_VOLUME_MAX = 1;

/**
 * 背景音量归一：缺失 / 非 number / NaN 回落 0.4；越界夹到 0–1。
 * 读（loadSettings）与写（saveSettings 合并）都过这一道。
 */
export function normalizeBgVolume(v: unknown): number {
  if (typeof v !== "number" || Number.isNaN(v)) return DEFAULT_SETTINGS.bgVolume;
  return Math.min(BG_VOLUME_MAX, Math.max(BG_VOLUME_MIN, v));
}

/** 画面亮度上下界（与 Player 的 clampBrightness 同口径） */
export const BRIGHTNESS_MIN = 0.3;
export const BRIGHTNESS_MAX = 2;

/**
 * 亮度归一：缺失 / 非 number / NaN 回落 1.0；±Infinity 与越界值夹到 0.3–2.0。
 * 读（loadSettings）与写（saveSettings 合并）都过这一道，保证落盘的永远是合法档。
 */
export function normalizeBrightness(v: unknown): number {
  if (typeof v !== "number" || Number.isNaN(v)) return DEFAULT_SETTINGS.brightness;
  return Math.min(BRIGHTNESS_MAX, Math.max(BRIGHTNESS_MIN, v));
}

/* "/" 仍受理（老数据），但 loadSettings 一律归一成 "/category"；设置页只罗列其余三项。 */
const STARTUPS: readonly string[] = ["/", "/sources", "/settings"];

function readStored(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** 读设置：逐字段校验，坏值回落默认（存储不可用也回落默认）。
 * 旧数据里残留的已删除字段（成人开关）一律不读不写 —— 下次 saveSettings 合并时自然被淘汰。
 * 存量 `startup: "/"`（老首页启动）一律归一成 `/category`：升级后不再把首页当启动页。 */
export function loadSettings(): FlowSettings {
  const r = readStored();
  const raw = typeof r.startup === "string" ? r.startup : "";
  // 存量的 `/category`（旧分类页）与 `/search`（搜索已并入 home）一律归一成 home `/`
  const legacy =
    raw === "/category" || raw === "/search" || raw === "/library" ? "/" : raw;
  const startup: StartupPage = STARTUPS.includes(legacy)
    ? (legacy as StartupPage)
    : DEFAULT_SETTINGS.startup;
  const dataSource: DataSourceMode =
    r.dataSource === "runtime" ? "runtime" : "fixture";
  const theme: ThemeMode = r.theme === "light" ? "light" : "dark";
  const rate =
    typeof r.rate === "number" && Number.isFinite(r.rate) && r.rate > 0
      ? r.rate
      : DEFAULT_SETTINGS.rate;
  return {
    startup,
    autoplay: typeof r.autoplay === "boolean" ? r.autoplay : true,
    rateMemory: typeof r.rateMemory === "boolean" ? r.rateMemory : true,
    rate,
    dataSource,
    theme,
    brightness: normalizeBrightness(r.brightness),
    bgVolume: normalizeBgVolume(r.bgVolume),
    updateFeed: normalizeUpdateFeed(r.updateFeed),
  };
}

/**
 * 合并写入：先读盘再合并，避免页面间互相覆盖
 * （设置页 state 与播放器倍速 / 亮度回写都走这里）。
 * `brightness` 合并后再归一一次：调用方传越界值也只落合法档。
 */
export function saveSettings(patch: Partial<FlowSettings>): FlowSettings {
  const next: FlowSettings = { ...loadSettings(), ...patch };
  next.brightness = normalizeBrightness(next.brightness);
  next.bgVolume = normalizeBgVolume(next.bgVolume);
  next.updateFeed = normalizeUpdateFeed(next.updateFeed);
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* 存储不可用：静默降级（本次会话内 state 仍生效） */
  }
  return next;
}

/** 主题即时生效：<html data-theme="dark|light"> */
export function applyTheme(theme: ThemeMode): void {
  document.documentElement.dataset.theme = theme;
}

/** 启动时把持久化的主题落到 <html>（App 挂载即调） */
export function applyStoredTheme(): void {
  applyTheme(loadSettings().theme);
}
