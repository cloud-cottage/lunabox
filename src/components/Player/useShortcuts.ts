import { useEffect, useRef } from "react";
import { createArrowGesture } from "./arrowGesture";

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
   *
   * 注意：单按**延迟 350ms**（`ARROW_DOUBLE_MS`）才生效 —— 第一下要先挂待定，
   * 等窗口过去没有第二下才转亮度（双击则从不产生亮度）。
   */
  onBrightnessBy: (delta: number) => void;
  /**
   * 连续双击 ↑/↓（350ms 窗口内同方向两下）⇒ 换片。**双击判定只在这一处**。
   * 不传 ⇒ 双击退化为两次单按亮度（Search/Library 等不接换片的播放器）。
   */
  onSwitchBy?: (delta: number) => void;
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
 * **裸 ↑/↓ = 单按调亮度、双击换片**（判定与计时器都收在 `arrowGesture` 里，
 * 唯一一份，不会和宿主 Home 的监听各算一次）。
 * 两条硬规则：输入框/文本域聚焦时全部禁用；锁定（locked=false）时整体禁用。
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    // 双击判定 + 待定计时器的唯一持有者；卸载时 dispose 清光（不发幽灵亮度）
    const gesture = createArrowGesture({
      onBrightness: (delta) => ref.current.onBrightnessBy(delta),
      onSwitch: (delta) => {
        const h = ref.current.onSwitchBy;
        if (!h) return false;
        // 方向语义相反：亮度 ↑=调亮(+1)、↓=调暗(-1)；换片 ↓=下一条(+1)、↑=上一条(-1)。
        // 这里必须取反，否则「双击 ↓」会切到上一条（实测 1/3 → 3/3 而不是 2/3）。
        h(-delta);
        return true;
      },
      isEnabled: () => ref.current.enabled,
    });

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
      if (isBright) gesture.press(k);
      else if (k === " " || k === "Spacebar") ref.current.onTogglePlay();
      else if (k === "ArrowLeft") ref.current.onSeekBy(-10);
      else if (k === "ArrowRight") ref.current.onSeekBy(10);
      else if (k === "m" || k === "M") ref.current.onToggleMute();
      else ref.current.onToggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      gesture.dispose();
    };
  }, []);
}
