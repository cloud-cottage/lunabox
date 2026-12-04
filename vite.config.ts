import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

// 版本号单一来源：package.json（避免界面里再出现手写版本号）
const APP_VERSION = pkg.version ?? "0.0.0";

// 端口纪律：dev server 固定 5296 --strictPort
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    // 构建时刻，用于回答「我跑的到底是哪一版」
    __BUILD_TIME__: JSON.stringify(new Date().toISOString().slice(0, 16).replace("T", " ")),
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
