// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 深链处理的进程内总线。
 *
 * 只有一个注册者：`App` 里的 `DeepLinkBridge`（它持有 `notify / navigate / openPreview`）。
 * 需要发起导入的地方（如源管理页手工填写 `ppp://`）调 `runDeepLink(raw)`，
 * 于是「网页一键导入」与「手工粘贴」走的是**同一条**解析-抓取-确认管线，
 * 不会出现两套行为不一致。
 */
type DeepLinkHandler = (raw: string) => Promise<void>;

let handler: DeepLinkHandler | null = null;

export function setDeepLinkHandler(next: DeepLinkHandler | null): void {
  handler = next;
}

export function hasDeepLinkHandler(): boolean {
  return handler !== null;
}

export function runDeepLink(raw: string): Promise<void> {
  if (!handler) {
    return Promise.reject(new Error("深链管线尚未就绪"));
  }
  return handler(raw);
}
