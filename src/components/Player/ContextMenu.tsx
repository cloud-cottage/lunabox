// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type MenuItem =
  | { id: string; label: string; hint?: string; disabled?: boolean; onSelect: () => void }
  | { sep: true };

type Props = {
  /** 触发点（视口坐标，通常是 contextmenu 事件的 clientX/clientY） */
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
};

/**
 * 画面右键菜单（规格：Kevin 2026-12-06「右键：菜单」）。
 *
 * 不用系统原生菜单：WKWebView 的原生菜单里没有播放器动作，且无法定制。
 * 定位规则：先把菜单按视口夹住（右下角弹出时向左上翻），再落地。
 */
export default function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(8, Math.min(x, vw - r.width - 8));
    const top = Math.max(8, Math.min(y, vh - r.height - 8));
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      data-testid="player-ctx-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) =>
        "sep" in it ? (
          <div key={`sep-${i}`} className="ctx-sep" role="separator" />
        ) : (
          <button
            key={it.id}
            type="button"
            role="menuitem"
            className="ctx-item"
            data-testid={`ctx-${it.id}`}
            disabled={it.disabled}
            onClick={() => {
              it.onSelect();
              onClose();
            }}
          >
            <span className="ctx-label">{it.label}</span>
            {it.hint ? <span className="ctx-hint">{it.hint}</span> : null}
          </button>
        ),
      )}
    </div>
  );
}
