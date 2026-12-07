// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useSyncExternalStore } from "react";
import {
  getFirstRunPrompt,
  settleFirstRunDemo,
  subscribeFirstRunDemo,
} from "../state/first-run";

/**
 * 首次启动演示源的版权告知弹窗（Kevin 2026-12-07 裁定）：
 * 首启自动加载「哔哩哔哩知识」演示源，**告知义务**必须在首屏说清 ——
 * 因此**不可点遮罩关闭**（没有第三种选择，必须在「同意并继续 / 取消并移除」里选一个）。
 *
 * 全局单例：宿主（App 顶层）挂一个实例；`ensureFirstRunDemo()` 判定待弹后由它渲染。
 * 点「同意并继续」→ `settleFirstRunDemo(true)`（保留源）；
 * 点「取消并移除」→ `settleFirstRunDemo(false)`（墓碑 + 不再弹）。
 * 两者都写 `flow.firstRunDemo="settled"`，保证只弹一次。
 */
export default function FirstRunNoticeHost() {
  const show = useSyncExternalStore(
    subscribeFirstRunDemo,
    getFirstRunPrompt,
    () => false,
  );
  if (!show) return null;
  return (
    <div
      className="pick-mask"
      role="dialog"
      aria-modal="true"
      aria-label="首次启动提示"
      data-testid="first-run-notice"
    >
      <div className="pick-panel first-run-notice">
        <header className="pick-head">
          <div>
            <h2 className="pick-title" data-testid="first-run-notice-title">
              首次启动提示
            </h2>
            <p className="pick-sub" data-testid="first-run-notice-source">
              哔哩哔哩知识 · PPP 演示源
            </p>
          </div>
        </header>
        {/*
          告知义务就落在这一屏：首启自动加载的演示源是什么、合规责任在谁、
          建议试用后立刻移除 —— 两句文案一字不改，按钮二选一（无遮罩关闭）。
        */}
        <p className="adult-consent-hint" data-testid="first-run-notice-body">
          「哔哩哔哩知识」仅为「PPP｜可插拔载荷协议」的演示源，现由应用默认加载。
        </p>
        <p className="adult-consent-hint" data-testid="first-run-notice-warning">
          <strong>重要提示：</strong>您导入的任何媒体源，均需自行承担合规责任。请务必确保内容遵守当地法律，不侵犯任何版权方权益。强烈建议试用结束后立即移除此演示源。
        </p>
        <div className="scope-foot">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="first-run-notice-remove"
            onClick={() => settleFirstRunDemo(false)}
          >
            取消并移除
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="first-run-notice-accept"
            onClick={() => settleFirstRunDemo(true)}
          >
            同意并继续
          </button>
        </div>
      </div>
    </div>
  );
}
