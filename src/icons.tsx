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
