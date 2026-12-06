// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 流播 LunaBox contributors

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

// 版本号单一来源：package.json（避免界面里再出现手写版本号）
const APP_VERSION = pkg.version ?? "0.0.0";

// 演示数据编译期开关的取值（本仓没有 @types/node，直接给 globalThis 一个最小结构类型）
const RUN_ENV = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env;
/** `VITE_FIXTURE`：QA 起 dev / 跑门时 export 成 "1"；缺省（生产）= "" ⇒ FIXTURES=false */
const VITE_FIXTURE = RUN_ENV?.VITE_FIXTURE ?? "";

// 端口纪律：dev server 固定 5296 --strictPort
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    // 构建时刻，用于回答「我跑的到底是哪一版」
    __BUILD_TIME__: JSON.stringify(new Date().toISOString().slice(0, 16).replace("T", " ")),
    // 演示数据编译期开关（src/flags.ts）：缺省 = "" ⇒ FIXTURES=false（生产零演示）；
    // 显式 define 是为了让 `FIXTURES` 在产物里是**可静态求值的字面量**，
    // 否则 `import.meta.env.VITE_FIXTURE` 留到运行时才求值，演示分支就删不干净。
    "import.meta.env.VITE_FIXTURE": JSON.stringify(VITE_FIXTURE),
  },
  server: {
    host: "127.0.0.1",
    port: 5296,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    target: "es2021",
  },
});
