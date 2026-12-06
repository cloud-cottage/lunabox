// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { defineConfig } from "vitest/config";

/**
 * M2b 最小测试配置：只跑转换函数 / 错误映射 / runtime 数据链的单测。
 * 与 vite.config.ts 分开，避免 dev server 的端口与 react 插件进入测试进程。
 *
 * 单测钉的是 **QA 档（FIXTURES=true）** 的行为：断言里写死了内置演示源 / 自造 L0 文档
 * 的 peerId 与条目。所以这里把 `import.meta.env.VITE_FIXTURE` define 成 `"1"` ——
 * 与 `qa/run-all.sh` 起 dev 时 `export VITE_FIXTURE=1` 同一口径。
 */
export default defineConfig({
  define: {
    // 单测钉的是 QA 档（FIXTURES=true）：缺省就当 VITE_FIXTURE=1（与 qa/run-all.sh 同口径）
    "import.meta.env.VITE_FIXTURE": JSON.stringify(
      (globalThis as { process?: { env?: Record<string, string | undefined> } })
        .process?.env?.VITE_FIXTURE ?? "1",
    ),
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globals: false,
  },
});
