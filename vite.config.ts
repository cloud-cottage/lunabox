import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 端口纪律：dev server 固定 5296 --strictPort
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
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
