// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 中央提示（Kevin 2026-12-09 定稿）：**图标 + 4~5 个汉字**，图标取该模式在按钮上的同一枚。
 *
 * 八种文案：
 *   普通模式 / 无痕模式 /（第三态）/ 单视频循环 / 列表循环 /
 *   分类列表 / 剧集列表 / 自选列表（+ 自然列表，与自选列表对称）
 *
 * 数据源是 `state/modeToast.ts` 的单例 store；两个挂载点（播放器内 / 壳级）读同一份，
 * 位置由 `className` 决定 —— 播放窗口里那份跟着 `.player` 子树，元素全屏也看得见。
 */
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { getModeToast, subscribeModeToast, type ToastKey, MODE_TOAST_MS } from "../state/modeToast";
import {
  IconEye,
  IconFootprintOff,
  IconListCustom,
  IconListNature,
  IconLockOpen,
  IconLoopList,
  IconLoopOne,
  IconViewGenre,
  IconViewSeries,
} from "../icons";

export { MODE_TOAST_MS };

/** 每一条提示的「图标 + 文案」，图标与对应按钮同一族 */
const META: Record<ToastKey, { label: string; icon: () => JSX.Element }> = {
  normal: { label: "普通模式", icon: () => <IconEye /> },
  incognito: { label: "无痕模式", icon: () => <IconFootprintOff /> },
  hidden: { label: "隐藏模式", icon: () => <IconLockOpen /> },
  single_loop: { label: "单视频循环", icon: () => <IconLoopOne /> },
  list_loop: { label: "列表循环", icon: () => <IconLoopList /> },
  genre_list: { label: "分类列表", icon: () => <IconViewGenre /> },
  series_list: { label: "剧集列表", icon: () => <IconViewSeries /> },
  custom_list: { label: "自选列表", icon: () => <IconListCustom /> },
  nature_list: { label: "自然列表", icon: () => <IconListNature /> },
};

export function ModeToast({
  className,
  portal = false,
}: {
  className?: string;
  /** `true` ⇒ 挂到 `document.body`：跨过壳的层叠上下文，真正做到「所有页面最上层」 */
  portal?: boolean;
}) {
  const state = useSyncExternalStore(subscribeModeToast, getModeToast, getModeToast);
  if (!state) return null;
  const { key, seq } = state;
  const { label, icon: Icon } = META[key];
  const node = (
    <div
      key={seq}
      className={`mode-toast${className ? ` ${className}` : ""}`}
      data-testid="mode-toast"
      data-toast={key}
      data-seq={seq}
      role="status"
      aria-live="polite"
      aria-label={label}
      title={label}
    >
      <Icon />
      <span className="mode-toast-label">{label}</span>
    </div>
  );
  return portal ? createPortal(node, document.body) : node;
}
