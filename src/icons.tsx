// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 自绘内联 SVG 图标：stroke 线框 1.5px，currentColor 着色。
 * 不引入图标库，不引用任何第三方图标文件。
 */

type IconProps = { className?: string };

const base = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  viewBox: "0 0 24 24",
  "aria-hidden": true as const,
};

export function IconHome({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4 10.6 12 4l8 6.6V19a1.5 1.5 0 0 1-1.5 1.5H15V15H9v5.5H5.5A1.5 1.5 0 0 1 4 19z" />
    </svg>
  );
}

export function IconGrid({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.4" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.4" />
    </svg>
  );
}

export function IconSource({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M12 3.5 4.5 7.6v8.8L12 20.5l7.5-4.1V7.6z" />
      <path d="M4.5 7.6 12 11.8l7.5-4.2" />
      <path d="M12 11.8v8.7" />
    </svg>
  );
}

export function IconGear({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 3.2v2.4M12 18.4v2.4M3.2 12h2.4M18.4 12h2.4M5.8 5.8l1.7 1.7M16.5 16.5l1.7 1.7M18.2 5.8l-1.7 1.7M7.5 16.5l-1.7 1.7" />
    </svg>
  );
}

export function IconBookmark({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M6.5 4.5h11v15.2L12 15.9l-5.5 3.8z" />
    </svg>
  );
}

export function IconSearch({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="11" cy="11" r="6.2" />
      <path d="m15.6 15.6 4.2 4.2" />
    </svg>
  );
}

export function IconChevronLeft({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="m14 6-6 6 6 6" />
    </svg>
  );
}

export function IconChevronRight({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="m10 6 6 6-6 6" />
    </svg>
  );
}

export function IconChevronUp({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="m6 14 6-6 6 6" />
    </svg>
  );
}

export function IconChevronDown({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="m6 10 6 6 6-6" />
    </svg>
  );
}

export function IconPlay({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M8.5 5.8v12.4L18.5 12z" />
    </svg>
  );
}

export function IconPause({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M9.2 5.8v12.4M14.8 5.8v12.4" />
    </svg>
  );
}

export function IconVolume({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4 9.5h3.4L12 5.9v12.2L7.4 14.5H4z" />
      <path d="M15.3 9.6a3.6 3.6 0 0 1 0 4.8" />
      <path d="M17.9 7.3a7 7 0 0 1 0 9.4" />
    </svg>
  );
}

export function IconMute({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4 9.5h3.4L12 5.9v12.2L7.4 14.5H4z" />
      <path d="m15.6 9.8 4.6 4.4M20.2 9.8l-4.6 4.4" />
    </svg>
  );
}

export function IconFullscreen({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4.5 9.2V4.5h4.7M19.5 9.2V4.5h-4.7M4.5 14.8v4.7h4.7M19.5 14.8v4.7h-4.7" />
    </svg>
  );
}

export function IconLock({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="5.2" y="10.4" width="13.6" height="9.1" rx="2" />
      <path d="M8.6 10.4V7.9a3.4 3.4 0 0 1 6.8 0v2.5" />
    </svg>
  );
}

export function IconUnlock({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="5.2" y="10.4" width="13.6" height="9.1" rx="2" />
      <path d="M8.6 10.4V7.9a3.4 3.4 0 0 1 6.6-1.2" />
    </svg>
  );
}

export function IconClose({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />
    </svg>
  );
}

/** 字幕/CC（UI-2 控制栏） */
export function IconCaptions({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.4" />
      <path d="M10.2 10.6a2.6 2.6 0 1 0 0 3.1M17.4 10.6a2.6 2.6 0 1 0 0 3.1" />
    </svg>
  );
}

/** 详情抽屉入口「更多信息」（UI-2b） */
export function IconInfo({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 11v5.2M12 7.9v.6" />
    </svg>
  );
}

/** 画中画（UI-2 控制栏） */
export function IconPip({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3.5" y="5" width="17" height="14" rx="2.4" />
      <rect x="12" y="12" width="6.5" height="5" rx="1.3" />
    </svg>
  );
}

/** 分类页：剧集 */
export function IconTv({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3.5" y="7.5" width="17" height="11.5" rx="2" />
      <path d="m8.6 3.6 3.4 3.9 3.4-3.9" />
      <path d="M9.5 12.2h5" />
    </svg>
  );
}

/** 分类页：电影 */
export function IconFilm({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3.5" y="5" width="17" height="14" rx="2.2" />
      <path d="M8 5v14M16 5v14M3.5 12h17M3.5 8.5h4.5M3.5 15.5h4.5M16 8.5h4.5M16 15.5h4.5" />
    </svg>
  );
}

/** 分类页：短片 */
export function IconShort({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M13.4 3.5 5.8 13.2h5.3l-.9 7.3 7.7-9.8h-5.3z" />
    </svg>
  );
}

/** 分类页：纪录片 */
export function IconDoc({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M6.2 3.8h7.4l4.2 4.2v12.2H6.2z" />
      <path d="M13.6 3.8v4.2h4.2M9 12.4h6M9 15.8h6" />
    </svg>
  );
}

/** 重试（分类块 / 分栏独立重试） */
export function IconRefresh({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5" />
      <path d="M19.7 4.6v4.2h-4.2" />
    </svg>
  );
}

/** 搜索页：范围 */
export function IconFilter({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4 7.5h16M4 12h16M4 16.5h16" />
      <circle cx="9" cy="7.5" r="1.9" />
      <circle cx="15" cy="12" r="1.9" />
      <circle cx="8" cy="16.5" r="1.9" />
    </svg>
  );
}

/** 搜索页：历史 */
export function IconClock({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 7.4V12l3.2 2" />
    </svg>
  );
}

/** 源管理 / 片库：删除（清历史、删源） */
export function IconTrash({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4.5 6.5h15M9.5 6.5V4.8h5v1.7M6.8 6.5l.8 12.2a1.5 1.5 0 0 0 1.5 1.4h5.8a1.5 1.5 0 0 0 1.5-1.4l.8-12.2" />
      <path d="M10.3 10v6.4M13.7 10v6.4" />
    </svg>
  );
}

/** 源管理：导出清单 */
export function IconDownload({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M12 4v10.5M8.2 11l3.8 3.8 3.8-3.8" />
      <path d="M4.5 16.5v2a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2" />
    </svg>
  );
}

/** 源管理：导入（本地文件） */
export function IconUpload({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M12 20V9.5M8.2 13l3.8-3.8 3.8 3.8" />
      <path d="M4.5 7.5v-2A1.5 1.5 0 0 1 6 4h12a1.5 1.5 0 0 1 1.5 1.5v2" />
    </svg>
  );
}

/** 无痕模式视觉入口：眼罩（睡眠眼罩，罩在眼睛上的那种） */
export function IconMask({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4.2 11.4a7.8 4.2 0 0 1 15.6 0v1.9a3.2 3.2 0 0 1-3.2 3.2h-3l-1.6-1.8-1.6 1.8h-3a3.2 3.2 0 0 1-3.2-3.2z" />
      <path d="M4.2 11.4 2.1 10.5M19.8 11.4l2.1-.9" />
    </svg>
  );
}
