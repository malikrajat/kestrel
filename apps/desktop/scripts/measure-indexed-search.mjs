// Phase 14.09 indexed-search measurement on the real release app (Windows
// WebView2 over CDP, isolated KESTREL_HOME). Creates a large indexed fixture,
// waits for the Rust index crawler to finish, then measures end-to-end UI
// latency (Enter -> first result row / no-results) for representative indexed
// queries. Complements the Rust release benchmark in `kestrel-search`.
//
// Usage (after `cargo build --release -p kestrel-desktop --features custom-protocol`):
//   pnpm --filter @kestrel/desktop perf:search
// Optional:
//   KESTREL_PERF_EXE=target/rebuild-release/release/kestrel.exe
//   KESTREL_SEARCH_FIXTURE_COUNT=100000
//   KESTREL_SEARCH_KEEP_FIXTURE=1  (reuse fixture/index between runs)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = process.env.KESTREL_PERF_EXE
  ? path.resolve(repo, process.env.KESTREL_PERF_EXE)
  : path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(path.dirname(repo), "kestrel-search-audit");
const configDir = path.join(tmpRoot, "config");
const fixtureHome = path.join(tmpRoot, "fixtures", "indexed");
const count = Number(process.env.KESTREL_SEARCH_FIXTURE_COUNT ?? 100_000);
const keepFixture = process.env.KESTREL_SEARCH_KEEP_FIXTURE === "1";
const port = 9378;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setupFixture() {
  const reuse =
    keepFixture &&
    fs.existsSync(fixtureHome) &&
    fs.existsSync(path.join(configDir, "config", "settings.json"));
  if (reuse) {
    return { files: count, folders: Math.ceil(count / 1000), createMs: 0, reused: true };
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  fs.mkdirSync(path.join(configDir, "config"), { recursive: true });
  fs.mkdirSync(path.join(configDir, "data"), { recursive: true });
  fs.mkdirSync(fixtureHome, { recursive: true });
  const started = Date.now();
  const folders = Math.ceil(count / 1000);
  for (let folder = 0; folder < folders; folder += 1) {
    const dir = path.join(fixtureHome, String(folder).padStart(3, "0"));
    fs.mkdirSync(dir, { recursive: true });
    const end = Math.min(count, (folder + 1) * 1000);
    for (let i = folder * 1000; i < end; i += 1) {
      const name =
        i % 1000 === 0
          ? `invoice-${String(i).padStart(6, "0")}.pdf`
          : `document-${String(i).padStart(6, "0")}.txt`;
      fs.closeSync(fs.openSync(path.join(dir, name), "w"));
    }
  }
  const settings = {
    schemaVersion: 1,
    general: { onboardingCompleted: true },
    search: {
      defaultScope: "current-and-subfolders",
      indexedLocations: [fixtureHome],
      contentIndexing: false,
      exclusionPatterns: ["$RECYCLE.BIN", "System Volume Information", "node_modules", ".git"],
      keepRecentSearches: true,
      indexLocationsEnabled: true,
      batteryAware: false,
    },
  };
  fs.writeFileSync(
    path.join(configDir, "config", "settings.json"),
    `${JSON.stringify(settings, null, 2)}\n`,
  );
  const location = { provider: "local", path: fixtureHome, display: fixtureHome };
  fs.writeFileSync(
    path.join(configDir, "config", "session.json"),
    JSON.stringify({
      windows: {
        main: {
          tabs: [
            {
              location,
              title: "indexed",
              history: [{ location, selection: [], anchorId: null }],
              historyIndex: 0,
              activeView: "details",
            },
          ],
          activeTabIndex: 0,
        },
      },
    }),
  );
  return { files: count, folders, createMs: Date.now() - started };
}

async function cdpPages() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const list = await response.json();
    return list.filter(
      (item) =>
        item.type === "page" &&
        (item.url.includes("tauri.localhost") || item.url.includes("index.html")),
    );
  } catch {
    return [];
  }
}

async function connect() {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    if ((await cdpPages()).length > 0) break;
    await sleep(100);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  let page;
  while (!page && Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const candidate of context.pages()) {
        if (candidate.url().includes("tauri.localhost") || candidate.url().includes("index.html")) {
          page = candidate;
          break;
        }
      }
      if (page) break;
    }
    if (!page) await sleep(100);
  }
  if (!page) throw new Error("No WebView page found");
  page.setDefaultTimeout(30000);
  await page.locator('[data-testid="app-shell"]').first().waitFor();
  const skip = page.getByTestId("onboarding-skip");
  if (await skip.isVisible().catch(() => false)) await skip.click();
  return { browser, page };
}

async function invoke(page, command, args) {
  return page.evaluate(
    ([cmd, payload]) => window.__TAURI_INTERNALS__.invoke(cmd, payload),
    [command, args],
  );
}

async function measureIpc(page, query, samples) {
  const results = [];
  let responseMeta = null;
  for (let sample = 0; sample < samples; sample += 1) {
    const result = await page.evaluate(
      async ({ queryText, root, nonce }) => {
        const started = performance.now();
        const response = await window.__TAURI_INTERNALS__.invoke("search_items", {
          request: {
            requestId: `perf-${nonce}-${Date.now()}-${Math.random()}`,
            query: queryText,
            scopeRoots: [{ path: root, recursive: true }],
            allIndexed: false,
            matchMode: "all",
            includeHidden: false,
            includeSystem: false,
            sortKey: "name",
            sortDir: "asc",
            expandSubfolders: true,
            limit: 200,
            offset: 0,
          },
        });
        return {
          ms: performance.now() - started,
          total: response.total,
          tookMs: response.tookMs,
          source: response.source,
          items: response.items.length,
        };
      },
      { queryText: query, root: fixtureHome, nonce: samples },
    );
    results.push(Math.round(result.ms));
    responseMeta = result;
  }
  const sorted = [...results].sort((a, b) => a - b);
  return {
    samplesMs: results,
    p50Ms: sorted[Math.floor(sorted.length * 0.5)],
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
    response: responseMeta
      ? {
          total: responseMeta.total,
          tookMs: responseMeta.tookMs,
          source: responseMeta.source,
          items: responseMeta.items,
        }
      : null,
  };
}

async function measureQuery(page, query, samples) {
  const results = [];
  let hitCount = 0;
  let resultCountText = "";
  for (let sample = 0; sample < samples; sample += 1) {
    const input = page.getByTestId("search-input");
    await input.click();
    await input.fill(query);
    const started = Date.now();
    await input.press("Enter");
    await page.waitForFunction(
      (expected) => {
        const heading = document.querySelector('[data-testid="search-heading"]')?.textContent ?? "";
        const count = document.querySelector('[data-testid="search-result-count"]');
        const loading = document.querySelector('[data-testid="search-progress"]');
        return heading.includes(expected) && count !== null && loading === null;
      },
      query,
      { timeout: 30000 },
    );
    const empty = page.getByTestId("search-no-results");
    const row = page.getByTestId("search-result-row").first();
    await Promise.race([row.waitFor({ timeout: 30000 }), empty.waitFor({ timeout: 30000 })]);
    results.push(Date.now() - started);
    resultCountText =
      (await page
        .getByTestId("search-result-count")
        .textContent()
        .catch(() => "")) ?? "";
    hitCount =
      (await page
        .getByTestId("search-result-row")
        .count()
        .catch(() => 0)) || hitCount;
  }
  const sorted = [...results].sort((a, b) => a - b);
  return {
    samplesMs: results,
    p50Ms: sorted[Math.floor(sorted.length * 0.5)],
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
    renderedRows: hitCount,
    resultCountText,
  };
}

function stringifyReport(report) {
  const json = JSON.stringify(report, null, 2);
  return `${json.replace(/\[\n\s+([^[\]{}]*?)\n\s+\]/g, (_, inner) => {
    const items = inner
      .split(/,\n\s+/)
      .map((item) => item.trim())
      .join(", ");
    return `[${items}]`;
  })}\n`;
}

async function main() {
  if (!fs.existsSync(exe)) throw new Error(`Release exe not found at ${exe}`);
  const fixture = setupFixture();
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      KESTREL_HOME: configDir,
      KESTREL_DISABLE_TRASH_AUTOPURGE: "1",
      KESTREL_DISABLE_SINGLE_INSTANCE: "1",
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
    },
    stdio: "ignore",
  });
  let browser;
  let failed = false;
  try {
    const connected = await connect();
    browser = connected.browser;
    const page = connected.page;
    await page.locator('[data-testid="details-view"], [data-testid="home-hub"]').first().waitFor();

    const indexStarted = Date.now();
    const deadline = Date.now() + 900_000;
    let status = null;
    while (Date.now() < deadline) {
      status = await invoke(page, "get_index_status");
      const location = status.locations?.find(
        (item) => path.resolve(item.path).toLowerCase() === path.resolve(fixtureHome).toLowerCase(),
      );
      if (location?.lastIndexedMs && !status.indexing && status.fileCount >= count) break;
      await sleep(1000);
    }
    if (!status || status.fileCount < count || status.indexing) {
      throw new Error(`Indexing did not finish: ${JSON.stringify(status)}`);
    }
    const indexMs = Date.now() - indexStarted;

    // Warm up the search UI path once, then record samples.
    await page.locator('[data-testid="details-view"] [data-entry-id]').first().waitFor();
    await measureQuery(page, "name:invoice", 1);
    const queries = {};
    const ipc = {};
    for (const query of ["name:invoice", "kind:image", "modified:today"]) {
      ipc[query] = await measureIpc(page, query, 5);
      queries[query] = await measureQuery(page, query, 5);
    }
    const report = {
      measuredAt: new Date().toISOString(),
      exe,
      fixture,
      index: {
        fileCount: status.fileCount,
        ftsAvailable: status.ftsAvailable,
        indexMs,
      },
      ipc,
      queries,
    };
    const outDir = path.join(repo, "docs", "qa");
    const outFile = path.join(
      outDir,
      `indexed-search-${new Date().toISOString().slice(0, 10)}.json`,
    );
    fs.writeFileSync(outFile, stringifyReport(report), "utf8");
    console.log(JSON.stringify({ fixture, index: report.index, ipc, queries }, null, 2));
    console.log(`Wrote ${outFile}`);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      if (browser) await browser.close();
    } catch {
      // ignore
    }
    if (child.exitCode === null) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    }
    if (!failed && !keepFixture) {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      } catch {
        // The WebView2 child may briefly hold files after exit; the temp
        // directory is outside the repository and can be removed manually.
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
