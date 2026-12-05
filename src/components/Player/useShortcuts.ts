import { useEffect, useRef } from "react";

type ShortcutHandlers = {
  /** 锁定时为 false：快捷键整体失效（仍会唤醒控制栏） */
  enabled: boolean;
  onTogglePlay: () => void;
  /** ±秒数（←/→ 用 ±10） */
  onSeekBy: (delta: number) => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  /**
   * 画面亮度 ±1 档（裸 ↑ = +1、裸 ↓ = -1；0.3–2.0 夹取由 Player 负责）。
   * **只收裸方向键**：meta/ctrl/alt 一律在下方早退，故 Ctrl+↑/↓ 不会顺带调亮度。
   */
  onBrightnessBy: (delta: number) => void;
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
 * 桌面快捷键（docs §2.4）：Space 播放暂停 · ←/→ ±10s · M 静音 · F 全屏 ·
 * **裸 ↑/↓ 调画面亮度**（切作品是 Ctrl+↑/↓，在 Home 里绑，两者互不串台）。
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
      const isBright = k === "ArrowUp" || k === "ArrowDown";
      const isMain =
        k === " " ||
        k === "Spacebar" ||
        k === "m" ||
        k === "M" ||
        k === "f" ||
        k === "F";
      if (!isSeek && !isMain && !isBright) return;
      if (!ref.current.enabled) return;
      e.preventDefault();
      if (isBright) ref.current.onBrightnessBy(k === "ArrowUp" ? 1 : -1);
      else if (k === " " || k === "Spacebar") ref.current.onTogglePlay();
      else if (k === "ArrowLeft") ref.current.onSeekBy(-10);
      else if (k === "ArrowRight") ref.current.onSeekBy(10);
      else if (k === "m" || k === "M") ref.current.onToggleMute();
      else ref.current.onToggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
