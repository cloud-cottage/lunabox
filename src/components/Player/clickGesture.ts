// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 画面左键单击 / 双击判定（唯一一处）。
 *
 * 规格（Kevin 2026-12-06）：**左键单击 = 播放/暂停，左键双击 = 全屏**。
 * 两者互斥 ⇒ 单击必须等双击窗口过去才生效（否则双击会先闪一次暂停）。
 * 代价与 ↑/↓ 的亮度一致：单点有 250ms 延迟（有意取舍，双击不产生播放态抖动）。
 */

export const CLICK_DOUBLE_MS = 250;

type Options = {
  onSingle: () => void;
  onDouble: () => void;
  isEnabled: () => boolean;
};

export type ClickGesture = {
  /** 记一次左键点击（pointerup / click 都行，必须同一来源，别混着调） */
  click: () => void;
  dispose: () => void;
};

export function createClickGesture({ onSingle, onDouble, isEnabled }: Options): ClickGesture {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    click() {
      if (!isEnabled()) return;
      if (timer !== null) {
        // 窗口内第二下 ⇒ 双击：撤销待定的单击，不再触发播放态翻转
        clear();
        onDouble();
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        onSingle();
      }, CLICK_DOUBLE_MS);
    },
    dispose() {
      clear();
    },
  };
}
