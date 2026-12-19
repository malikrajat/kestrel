// Measures the Phase 1 virtualization harness in a real browser engine.
// Usage: node scripts/measure-harness.mjs   (from apps/desktop)
// Starts `pnpm preview` on 127.0.0.1:4173, runs the 4s scroll benchmark in rows
// and tiles modes, samples memory where available, and writes a JSON artifact.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "..");
const repoRoot = path.resolve(desktopDir, "..", "..");
const baseUrl = process.env.BENCH_URL ?? "http://127.0.0.1:4173";
const channel = process.env.PW_CHANNEL || undefined;

async function waitForServer(url, timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Preview server did not become ready at ${url}`);
}

async function runBenchmark(page, modeLabel) {
  await page.getByRole("button", { name: modeLabel }).click();
  await page.waitForTimeout(300);
  await page.getByTestId("run-benchmark").click();
  const result = page.getByTestId("bench-result");
  await result.waitFor({ state: "visible", timeout: 15_000 });
  const raw = await result.getAttribute("data-json");
  return JSON.parse(raw ?? "{}");
}

const server = spawn("pnpm", ["preview"], {
  cwd: desktopDir,
  shell: true,
  stdio: "ignore",
});

let browser;
try {
  await waitForServer(baseUrl);
  browser = await chromium.launch({ channel });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/?view=harness`);
  await page.getByTestId("virtualization-harness").waitFor({ state: "visible" });
  await page.waitForTimeout(500);

  const memoryBefore = await page.evaluate(() =>
    "memory" in performance
      ? {
          usedJSHeapMB: Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)),
          totalJSHeapMB: Number((performance.memory.totalJSHeapSize / (1024 * 1024)).toFixed(2)),
        }
      : null,
  );

  const rows = await runBenchmark(page, "100k rows");
  const tiles = await runBenchmark(page, "10k tiles");

  const memoryAfter = await page.evaluate(() =>
    "memory" in performance
      ? {
          usedJSHeapMB: Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)),
          totalJSHeapMB: Number((performance.memory.totalJSHeapSize / (1024 * 1024)).toFixed(2)),
        }
      : null,
  );

  const output = {
    measuredAt: new Date().toISOString(),
    userAgent: await page.evaluate(() => navigator.userAgent),
    viewport: { width: 1280, height: 800 },
    browserChannel: channel ?? "chromium-bundled",
    rows,
    tiles,
    jsHeap: { before: memoryBefore, after: memoryAfter },
  };

  const outDir = path.join(repoRoot, "bench-results");
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = path.join(outDir, `harness-${stamp}.json`);
  writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(output, null, 2));
  console.log(`\nWrote ${outFile}`);
} finally {
  if (browser) await browser.close();
  server.kill();
}
