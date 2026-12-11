// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 第三层页面的顶栏（Kevin 2026-12-09：与第二层 home 统一）。
 *
 * 与 `.home-topbar` 同一套度量：一行、40px 高、`gap 14`、下留 16、关闭钮在最右、
 * 40px 圆形、常态 `opacity .42`（悬停 .95）。左半是标题块（标题 + 一行说明），
 * 中段留给页面自己的动作（如源管理的「导出清单」）。
 */
import type { ReactNode } from "react";
import PageClose from "./PageClose";

type Props = {
  title: string;
  /** 标题下一行说明（可缺省） */
  note?: ReactNode;
  /** 关闭钮 testid（沿用各页原来的 `settings-close` / `sources-close`） */
  closeTestId: string;
  closeLabel: string;
  /** 关闭动作（缺省 = 退最上层：层 / 覆层 / 回播放窗口） */
  onClose?: () => void;
  /** 中段动作区（贴右，关闭钮左边） */
  right?: ReactNode;
};

export default function PageTopBar({
  title,
  note,
  closeTestId,
  closeLabel,
  onClose,
  right,
}: Props) {
  return (
    <div className="page-topbar" data-testid="page-topbar">
      <div className="page-topbar-text">
        <h1 className="page-title">{title}</h1>
        {note ? <p className="page-note">{note}</p> : null}
      </div>
      {right ? <div className="page-topbar-actions">{right}</div> : null}
      <PageClose testId={closeTestId} label={closeLabel} onClose={onClose} inline />
    </div>
  );
}
