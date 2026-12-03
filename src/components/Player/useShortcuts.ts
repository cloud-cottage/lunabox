import { useEffect, useRef } from "react";

type ShortcutHandlers = {
  /** 锁定时为 false：快捷键整体失效（仍会唤醒控制栏） */
  enabled: boolean;
  onTogglePlay: () => void;
  /** ±秒数（←/→ 用 ±10） */
  onSeekBy: (delta: number) => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
};

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (el as HTMLElement).isContentEditable === true
  );
}

/**
 * 桌面快捷键（docs §2.4）：Space 播放暂停 · ←/→ ±10s · M 静音 · F 全屏。
 * 两条硬规则：输入框/文本域聚焦时全部禁用；锁定（locked=false）时整体禁用。
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditable(document.activeElement)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      const isSeek = k === "ArrowLeft" || k === "ArrowRight";
      const isMain =
        k === " " ||
        k === "Spacebar" ||
        k === "m" ||
        k === "M" ||
        k === "f" ||
        k === "F";
      if (!isSeek && !isMain) return;
      if (!ref.current.enabled) return;
      e.preventDefault();
      if (k === " " || k === "Spacebar") ref.current.onTogglePlay();
      else if (k === "ArrowLeft") ref.current.onSeekBy(-10);
      else if (k === "ArrowRight") ref.current.onSeekBy(10);
      else if (k === "m" || k === "M") ref.current.onToggleMute();
      else ref.current.onToggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
