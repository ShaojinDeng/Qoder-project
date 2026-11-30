import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * 测试配置。
 * 与 vite.config.ts 分开：测试跑在 node 环境（纯函数为主），
 * 不需要 React / Tailwind 插件，启动更快。
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    globals: false,
    coverage: {
      provider: "v8",
      include: ["src/utils/**", "src/adapters/**"],
      exclude: ["src/**/*.d.ts"],
    },
  },
});
