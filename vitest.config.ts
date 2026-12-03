import { defineConfig } from "vitest/config";

/**
 * M2b 最小测试配置：只跑转换函数 / 错误映射 / runtime 数据链的单测。
 * 与 vite.config.ts 分开，避免 dev server 的端口与 react 插件进入测试进程。
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globals: false,
  },
});
