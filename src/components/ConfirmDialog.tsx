// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 通用二次确认模态框（Kevin 2026-12-09：删除媒体源这类**不可撤销**的动作要用模态框，
 * 不再把「确认删除 / 取消」塞进行内按钮 —— 行内两枚钮太容易被连点误触）。
 *
 * 与导入预览共用同一套面（`.pick-mask` + `.pick-panel`）：遮罩点击 = 取消，
 * Esc = 取消，Enter = 确认，打开时焦点落在「取消」（默认不动手，符合破坏性操作的安全默认）。
 *
 * 调用方只负责 `open` 与三个回调；文案与按钮字都从 props 来。
 */
import { useEffect, useRef } from "react";
import { IconClose } from "../icons";

type Props = {
  open: boolean;
  title: string;
  /** 正文：一句到两句话，说明「会发生什么、什么会保留」 */
  body?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 危险动作（删除类）⇒ 确认钮用警示色 */
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** testid 前缀：`<prefix>`（面板）/`<prefix>-ok`/`<prefix>-cancel` */
  testId?: string;
};

export default function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "确认",
  cancelLabel = "取消",
  danger = false,
  onConfirm,
  onCancel,
  testId = "confirm",
}: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onConfirm();
      }
    };
    // 捕获阶段：比全局 ESC 处理更早拿到按键，避免它顺手关掉整页
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onCancel, onConfirm]);

  if (!open) return null;

  return (
    <div
      className="pick-mask"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      onClick={(e) => {
        // 只有点遮罩本身才算取消（点面板内部不关）
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="pick-panel confirm-panel">
        <header className="pick-head">
          <h2 className="pick-title">{title}</h2>
          <button
            type="button"
            className="pick-close"
            data-testid={`${testId}-close`}
            aria-label={cancelLabel}
            onClick={onCancel}
          >
            <IconClose />
          </button>
        </header>
        {body ? <div className="confirm-body">{body}</div> : null}
        <div className="confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-ghost"
            data-testid={`${testId}-cancel`}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            data-testid={`${testId}-ok`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
