// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/** 写操作反馈条（片库 / 源管理共用）：3s 自动消失，同屏只留一条。 */
const TOAST_MS = 3000;

export type ToastApi = {
  /** 触发一条可见反馈（成功 / 失败文案都走这里，不得静默） */
  notify: (message: string) => void;
  /** 页面里渲染这一段（固定在视口底部） */
  node: ReactNode;
};

export function useToast(): ToastApi {
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const notify = useCallback((next: string) => {
    setMessage(next);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setMessage(null);
      timerRef.current = null;
    }, TOAST_MS);
  }, []);

  const node = message ? (
    <div className="toast" data-testid="toast" role="status">
      {message}
    </div>
  ) : null;

  return { notify, node };
}
