// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 成人内容「用时同意」（ppp v0.8 `ppp://x/` 门禁的唯一状态源）。
 *
 * **独立 localStorage 键** `flow.settings.adultEnabled`（`"1"` = 已知晓 / 其余 = 未同意），
 * 刻意不放进 `flow.settings` 这个 JSON 对象里：那里是 `FlowSettings` 的白名单字段，
 * `loadSettings()` 只读已知字段、`saveSettings()` 合并时会把未知键淘汰 —— 放进去
 * 等于下次改任意设置就被静默清掉。
 *
 * 产品裁决（Zang，2026-12-05）：**设置页不提供成人开关**（源码里连 `adult` 字样都不许出现），
 * 同意只能「用时征得」—— 深链 / 播放撞上未同意状态时弹对话框，确认才写标记并继续。
 *
 * 语义（与上游 v0.8 对齐）：
 *  - 带 `x` 前缀 ⇒ 成人内容；不带 `x` 不代表非成人（仍看文档自身标记）；
 *  - 带 `x` **不等于**用户已同意 —— 未同意时，深链不抓取、不预览、不播放。
 *
 * 缺省（未设置 / 存储不可用）一律 **未同意**：拒绝是安全侧默认。
 */

export const ADULT_ENABLED_KEY = "flow.settings.adultEnabled";

/** 门禁拒绝文案（深链拒绝码 `adult-disabled` 的唯一出处，一字不改） */
export const ADULT_DISABLED_TEXT =
  "该链接标记为成人内容，未经确认不抓取、不导入";

/** 同意状态：只有显式写入 `"1"` 才算已同意；缺键 / 坏值 / 存储不可用 ⇒ 未同意 */
export function isAdultEnabled(): boolean {
  try {
    return localStorage.getItem(ADULT_ENABLED_KEY) === "1";
  } catch {
    return false;
  }
}

/** 写同意标记（对话框确认后由调用方落盘）；存储不可用静默降级为「本次会话内不生效」 */
export function setAdultEnabled(on: boolean): void {
  try {
    localStorage.setItem(ADULT_ENABLED_KEY, on ? "1" : "0");
  } catch {
    /* 隐私模式等：不持久化，仍按「未同意」处理 */
  }
  for (const cb of flagListeners) cb();
}

/* ---------------- 同意标记的订阅（源列表 / 片库随同意状态即时重渲染） ---------------- */

const flagListeners = new Set<() => void>();

/** 订阅同意标记变化；返回退订函数（`setAdultEnabled` 每次写入都会广播） */
export function subscribeAdult(cb: () => void): () => void {
  flagListeners.add(cb);
  return () => {
    flagListeners.delete(cb);
  };
}

/* ---------------- 用时同意对话框（唯一入口：触发点 ① 深链 / ② 播放） ---------------- */

/** 弹框内容：标题固定「该链接标记为成人内容」，来源域名与确认按钮文案按触发点给 */
export type AdultConsentPrompt = {
  /** 弹框标题 */
  title: string;
  /** 来源域名（一个或多个，`、` 分隔）——深链取 URL host，播放取源名 */
  source: string;
  /** 确认按钮文案：导入「我已知晓，仍要导入」/ 播放「我已知晓，继续播放」 */
  confirmLabel: string;
};

let pendingPrompt: AdultConsentPrompt | null = null;
let pendingResolve: ((ok: boolean) => void) | null = null;
const promptListeners = new Set<(p: AdultConsentPrompt | null) => void>();

function broadcastPrompt(): void {
  for (const cb of promptListeners) cb(pendingPrompt);
}

/** 订阅当前待确认的弹框（`null` = 没有弹框）；宿主组件据此渲染 / 卸载 */
export function subscribeAdultConsent(
  cb: (p: AdultConsentPrompt | null) => void,
): () => void {
  promptListeners.add(cb);
  return () => {
    promptListeners.delete(cb);
  };
}

/** 当前待确认的弹框（宿主组件的快照源） */
export function getAdultConsentPrompt(): AdultConsentPrompt | null {
  return pendingPrompt;
}

/**
 * 征求同意：挂起一个弹框并等用户决定。
 * 返回 `true` = 用户确认（此时标记已由 `settleAdultConsent(true)` 落盘）；
 * `false` = 取消 / 被新的征询顶掉（调用方必须按「未同意」处理：零抓取、零导航）。
 */
export function requestAdultConsent(
  prompt: AdultConsentPrompt,
): Promise<boolean> {
  return new Promise((resolve) => {
    // 上一个弹框还没答：按取消收掉，绝不让它挂死
    if (pendingResolve) {
      const prev = pendingResolve;
      pendingPrompt = null;
      pendingResolve = null;
      prev(false);
    }
    pendingPrompt = prompt;
    pendingResolve = resolve;
    broadcastPrompt();
  });
}

/**
 * 用户点了确认 / 取消：关掉弹框并 resolve 等待中的调用方。
 * 确认 ⇒ **先写** `flow.settings.adultEnabled="1"` 再放行（标记是放行的唯一依据）。
 */
export function settleAdultConsent(ok: boolean): void {
  const resolve = pendingResolve;
  pendingPrompt = null;
  pendingResolve = null;
  if (ok) setAdultEnabled(true);
  broadcastPrompt();
  resolve?.(ok);
}
