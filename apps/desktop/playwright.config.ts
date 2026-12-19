import { defineConfig, devices } from "@playwright/test";

// Browser-level smoke tests run against the production build using the mock
// IPC backend (`pnpm build` first, or let the webServer command serve dist).
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 6_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "pnpm preview",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
