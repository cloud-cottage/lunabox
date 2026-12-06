// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useSyncExternalStore } from "react";
import {
  getAdultConsentPrompt,
  settleAdultConsent,
  subscribeAdultConsent,
} from "../state/adult";

/**
 * 用时同意对话框（触发点 ① 深链 / ② 播放共用，Zang 裁决 2026-12-05）：
 * 成人开关**不进设置页**，同意只能在用到时征询 —— 未确认前调用方零抓取、零导航。
 *
 * 全局单例：宿主（App 顶层）挂一个实例，任何页面经 `requestAdultConsent()` 都能弹；
 * 用户点「我已知晓…」→ `settleAdultConsent(true)`（先落 `flow.settings.adultEnabled="1"` 再放行），
 * 点「取消」→ `settleAdultConsent(false)`（调用方按 `adult-disabled` 收尾，一切不变）。
 */
export default function AdultConsentHost() {
  const prompt = useSyncExternalStore(
    subscribeAdultConsent,
    getAdultConsentPrompt,
    () => null,
  );
  if (!prompt) return null;
  return (
    <div
      className="pick-mask"
      role="dialog"
      aria-modal="true"
      aria-label={prompt.title}
      data-testid="adult-consent"
    >
      <div className="pick-panel adult-consent">
        <header className="pick-head">
          <div>
            <h2 className="pick-title" data-testid="adult-consent-title">
              {prompt.title}
            </h2>
            <p className="pick-sub">
              来源 <span data-testid="adult-consent-source">{prompt.source}</span>
            </p>
          </div>
        </header>
        {/*
          告知义务就落在这一屏（Kevin 2026-12-05）：导入前一次说清「这是成人内容、
          只在隐藏模式可见、合规由你自己负责」；确认后不再提供「关闭成人内容」入口。
        */}
        <p className="adult-consent-hint" data-testid="adult-consent-hint">
          该源为<strong>成人内容</strong>，导入后<strong>仅在隐藏模式（Ctrl+H）下可见</strong>，
          普通 / 无痕模式下完全不显示。请确认你已达到法定年龄，并自行承担在所在地
          观看与传播的全部合规责任；应用不为内容的合法性背书。
        </p>
        <p className="adult-consent-hint" data-testid="adult-consent-hint-2">
          确认后写入「已知晓」标记并继续；取消则不抓取、不预览、不导入，什么都不变。
        </p>
        <div className="scope-foot">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="adult-consent-cancel"
            onClick={() => settleAdultConsent(false)}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="adult-consent-confirm"
            onClick={() => settleAdultConsent(true)}
          >
            {prompt.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
