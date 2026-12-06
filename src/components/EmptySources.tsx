// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { useRouter } from "../router";

/**
 * 「一个源都没有」的空状态（生产档 `FIXTURES=false` 专用）：
 * 标题 + 一句说明 + 「去源管理导入」按钮（跳 `/sources`）。
 *
 * 生产档不内置任何演示源，首页 / 分类 / 搜索 / 片库四页共用这一份，
 * 免得四页各写一套文案与跳转（文案一处改、四处生效）。
 */
export default function EmptySources({
  testId,
  title,
  sub,
}: {
  /** 页面级 testid（截图与断言用） */
  testId: string;
  title: string;
  sub: string;
}) {
  const { navigate } = useRouter();
  return (
    <div className="empty" data-testid={testId}>
      <h2 className="empty-title" data-testid={`${testId}-title`}>
        {title}
      </h2>
      <p className="empty-sub">{sub}</p>
      <div className="empty-actions">
        <button
          type="button"
          className="btn btn-primary"
          data-testid={`${testId}-go`}
          onClick={() => navigate("/sources")}
        >
          去源管理导入
        </button>
      </div>
    </div>
  );
}
