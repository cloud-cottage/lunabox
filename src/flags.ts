// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

/**
 * 演示数据的**编译期开关**（不是运行时开关）：
 *
 *  - `FIXTURES = true`（QA：`VITE_FIXTURE=1` 起 dev / `qa/run-all.sh`）—— 行为与开关引入前
 *    **逐字一致**：内置演示源、自造 L0 文档、fixture 分类 / 搜索 / 舞台全部在。
 *  - `FIXTURES = false`（生产缺省：`pnpm build` / 不带 VITE_FIXTURE 的 dev）—— 零演示：
 *    不 seed 任何演示源、不注册自造文档与演示 peer、各页只渲染用户真实导入的源，
 *    无源时给空状态（标题 + 说明 + 「去源管理导入」）。
 *
 * 之所以放编译期：`FIXTURES=false` 的分支必须能被 tree-shaking 整段删掉，
 * 否则演示文案（「演示…」）与夹具地址会留在 dist 里。
 * （`vite.config.ts` / `vitest.config.ts` 里对 `import.meta.env.VITE_FIXTURE` 做了 define，
 * 保证即使环境变量没设，这里也是一个可静态求值的字面量。）
 */
export const FIXTURES = import.meta.env.VITE_FIXTURE === "1";
