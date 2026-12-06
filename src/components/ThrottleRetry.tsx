// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useRef, useState } from "react";
import { clearRuntimeCaches } from "../data";
import { IconRefresh } from "../icons";

type Props = {
  /**
   * 清完熔断 / 缓存之后要重跑的取数（页面给：`attempt + 1` / `rtRetry + 1` 之类）。
   * 组件先 `await clearRuntimeCaches()` 再调它 —— **顺序不能反**，否则刚关的熔断
   * 会被旧缓存立刻又带回来。
   */
  onRetry: () => void;
  /** 挂在按钮上的 testid（缺省 `retry-now`） */
  testId?: string;
  /**
   * 忙碌态回抛：宿主页据此把同屏的普通「重试」一起禁掉 —— 限流 / 熔断两类失败
   * 的口径是「禁用重复点击」（P0-1）。
   */
  onBusyChange?: (busy: boolean) => void;
};

/**
 * 限流 / 熔断失败态旁的「立即重试（清熔断）」入口（**只在这两类错误时渲染**）。
 *
 * 复用设置页已有的清缓存 / 清熔断能力 `clearRuntimeCaches()`（重建 runtime 单例，
 * 熔断计数与视图缓存一起回初始），**再**触发一次取数。
 * 进行中自锁（`disabled` + ref 双保险），不吞异常：清失败也照样把取数触发掉。
 */
export default function ThrottleRetry({
  onRetry,
  testId = "retry-now",
  onBusyChange,
}: Props) {
  const [busy, setBusy] = useState(false);
  /** ref 版 busy：组件可能在 clearRuntimeCaches 期间被卸载，靠 ref 挡住重复点击 */
  const busyRef = useRef(false);

  const mark = (next: boolean) => {
    busyRef.current = next;
    setBusy(next);
    onBusyChange?.(next);
  };

  const run = () => {
    if (busyRef.current) return;
    mark(true);
    void (async () => {
      try {
        await clearRuntimeCaches();
        onRetry();
      } finally {
        mark(false);
      }
    })();
  };

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      data-testid={testId}
      disabled={busy}
      onClick={run}
    >
      <IconRefresh className="btn-icon" />
      {busy ? "重试中…" : "立即重试（清熔断）"}
    </button>
  );
}
