import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    pool: "vmThreads",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    restoreMocks: true,
    clearMocks: true,
    // user-event + Radix modal layers and timer-driven mock operations are
    // timing-sensitive when many jsdom workers run at once; cap concurrency
    // and give the interaction-heavy suites headroom on shared/CI machines.
    maxWorkers: 2,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
