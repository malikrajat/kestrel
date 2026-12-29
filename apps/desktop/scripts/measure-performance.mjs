// Phase 13.02 performance audit on the real release app (Windows WebView2 over CDP).
// Measures startup, idle/loaded memory & CPU, navigation/scroll frame rate,
// keyboard latency, Quick Look, live search and live theme switching against
// the Section 4.8 budgets, writing a JSON artifact under docs/qa/.
//
// Usage (after `cargo build --release -p kestrel-desktop --features custom-protocol`):
//   pnpm --filter @kestrel/desktop perf:audit
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = process.env.KESTREL_PERF_EXE
  ? path.resolve(repo, process.env.KESTREL_PERF_EXE)
  : path.join(repo, "target", "release", "kestrel.exe");
// Keep audit fixtures outside the default Home index root (C:\Users\<user>) so
// the live unindexed search path is exercised deterministically.
const tmpRoot = path.join(path.dirname(repo), "kestrel-perf-audit");
const configDir = path.join(tmpRoot, "config");
const fixtures = path.join(tmpRoot, "fixtures");
const oneK = path.join(fixtures, "perf-1k");
const tenK = path.join(fixtures, "perf-10k");
const media = path.join(fixtures, "media");
const port = 9377;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value, digits = 1) => Number(value.toFixed(digits));

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}
function makePng(width, height, [red, green, blue]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = red;
    row[2 + x * 3] = green;
    row[3 + x * 3] = blue;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function setupFixtures() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  for (const dir of [oneK, tenK, media]) fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  for (let i = 0; i < 1000; i += 1) {
    fs.writeFileSync(
      path.join(oneK, `item-${String(i).padStart(5, "0")}.txt`),
      `Kestrel performance fixture row ${i}\n`,
    );
  }
  for (let i = 0; i < 10000; i += 1) {
    fs.writeFileSync(path.join(tenK, `file-${String(i).padStart(5, "0")}.dat`), "");
  }
  for (let i = 0; i < 16; i += 1) {
    fs.writeFileSync(
      path.join(media, `photo-${String(i).padStart(2, "0")}.png`),
      makePng(192, 128, [(i * 37) % 255, (i * 73) % 255, (i * 113) % 255]),
    );
  }
  fs.writeFileSync(
    path.join(media, "notes.txt"),
    `${"Kestrel Quick Look performance fixture text. ".repeat(200)}\n`,
  );
  return { files: 11017, createMs: Date.now() - started };
}

function environment() {
  const script = [
    "$os = Get-CimInstance Win32_OperatingSystem",
    "$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1",
    "$disk = Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\"",
    "@{os=$os.Caption; version=$os.Version; build=$os.BuildNumber; ramMB=[math]::Round($os.TotalVisibleMemorySize/1024); cpu=$cpu.Name.Trim(); cores=$cpu.NumberOfCores; logical=$cpu.NumberOfLogicalProcessors; diskFreeGB=[math]::Round($disk.FreeSpace/1GB,1)} | ConvertTo-Json -Compress",
  ].join("; ");
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  });
  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    return { raw: result.stdout.trim() };
  }
}

function treeMetrics(rootPid) {
  const script = [
    `$root = ${rootPid}`,
    "$procs = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name",
    "$ids = New-Object 'System.Collections.Generic.HashSet[int]'",
    "[void]$ids.Add($root)",
    "$changed = $true",
    "while ($changed) { $changed = $false; foreach ($p in $procs) { if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) { [void]$ids.Add([int]$p.ProcessId); $changed = $true } } }",
    "$out = @()",
    "foreach ($id in $ids) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { $out += [pscustomobject]@{ pid=$p.Id; name=$p.ProcessName; ws=$p.WorkingSet64; private=$p.PrivateMemorySize64; cpu=$p.CPU } } }",
    "ConvertTo-Json -InputObject @($out) -Compress",
  ].join("; ");
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  });
  try {
    const parsed = JSON.parse(result.stdout.trim());
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const sum = (key) => list.reduce((total, item) => total + Number(item[key] ?? 0), 0);
    return {
      processes: list.length,
      workingSetMB: round(sum("ws") / (1024 * 1024)),
      privateMB: round(sum("private") / (1024 * 1024)),
      cpuSeconds: round(sum("cpu"), 2),
      breakdown: list.map((item) => ({
        name: item.name,
        wsMB: round(Number(item.ws) / (1024 * 1024)),
        privateMB: round(Number(item.private) / (1024 * 1024)),
        cpuSeconds: round(Number(item.cpu), 2),
      })),
    };
  } catch {
    return { processes: 0, raw: result.stdout.trim(), error: result.stderr.trim() };
  }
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

let runningInstance = null;

async function launch() {
  const startedAt = Date.now();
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
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    if ((await cdpPages()).length > 0) break;
    await sleep(50);
  }
  const cdpReadyMs = Date.now() - startedAt;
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
    if (!page) await sleep(50);
  }
  if (!page) throw new Error("No WebView page found");
  page.setDefaultTimeout(30000);
  await page.locator('[data-testid="app-shell"]').first().waitFor();
  const shellMs = Date.now() - startedAt;
  await page.locator('[data-testid="home-hub"]').first().waitFor();
  const interactiveMs = Date.now() - startedAt;
  const instance = {
    child,
    browser,
    page,
    startup: { cdpReadyMs, shellMs, interactiveMs },
  };
  runningInstance = instance;
  return instance;
}

async function closeApp(instance) {
  try {
    await instance.page.getByRole("button", { name: "Close window" }).click();
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && instance.child.exitCode === null) await sleep(100);
  } catch {
    // fall through to kill
  }
  if (instance.child.exitCode === null) {
    spawnSync("taskkill", ["/PID", String(instance.child.pid), "/T", "/F"], { stdio: "ignore" });
  }
  try {
    await instance.browser.close();
  } catch {
    // already closed
  }
  if (runningInstance === instance) runningInstance = null;
  await sleep(500);
}

async function navigateTo(page, targetPath) {
  await page.keyboard.press("Control+L");
  const input = page.getByTestId("address-input");
  await input.waitFor();
  await input.fill(targetPath);
  const started = Date.now();
  await input.press("Enter");
  await page.locator("[data-entry-id]").first().waitFor();
  return Date.now() - started;
}

/** In-page keydown(Enter) -> first row for target path mutation latency + wall clock. */
async function navigateToMeasured(page, targetPath) {
  await page.keyboard.press("Control+L");
  const input = page.getByTestId("address-input");
  await input.waitFor();
  await input.fill(targetPath);
  await page.evaluate((target) => {
    const perf = { start: null, first: null };
    window.__kestrelPerf = perf;
    window.__kestrelCleanup?.();
    const onKey = (event) => {
      if (event.key === "Enter" && perf.start === null) perf.start = performance.now();
    };
    const matches = () =>
      [...document.querySelectorAll("[data-entry-id]")].some((node) =>
        (node.getAttribute("data-entry-id") ?? "").startsWith(target),
      );
    const observer = new MutationObserver(() => {
      if (perf.start !== null && perf.first === null && matches()) perf.first = performance.now();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("keydown", onKey, true);
    window.__kestrelCleanup = () => {
      observer.disconnect();
      window.removeEventListener("keydown", onKey, true);
    };
  }, targetPath);
  const wallStart = Date.now();
  await input.press("Enter");
  await page.locator("[data-entry-id]").first().waitFor();
  const wallMs = Date.now() - wallStart;
  const pageMs = await page.evaluate(() => {
    const perf = window.__kestrelPerf;
    window.__kestrelCleanup?.();
    return perf && perf.start !== null && perf.first !== null
      ? Math.round(perf.first - perf.start)
      : null;
  });
  return { wallMs, pageMs };
}

async function measureScrollFps(page, selector) {
  return page.evaluate(async (containerSelector) => {
    const container = document.querySelector(containerSelector);
    if (!container) return { error: "container not found" };
    const frames = [];
    let last = performance.now();
    const started = last;
    const step = 6000; // 1,400,000px/s equivalent
    await new Promise((resolve) => {
      const tick = (now) => {
        frames.push(now - last);
        last = now;
        const elapsed = now - started;
        container.scrollTop = Math.floor((elapsed / 1000) * step);
        if (elapsed < 2000) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    const intervals = frames.slice(1);
    const sorted = [...intervals].sort((a, b) => a - b);
    const avg = intervals.reduce((sum, value) => sum + value, 0) / Math.max(1, intervals.length);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    return {
      durationMs: Math.round(performance.now() - started),
      frames: frames.length,
      avgFps: Number((1000 / avg).toFixed(2)),
      p95FrameMs: Number(p95.toFixed(1)),
      framesOver50ms: intervals.filter((value) => value > 50).length,
      finalScrollTop: container.scrollTop,
      domItems: container.querySelectorAll("[data-entry-id]").length,
    };
  }, selector);
}

async function measureQuickLook(page, count = 6) {
  const results = [];
  for (let i = 0; i < count; i += 1) {
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("Space");
    const started = Date.now();
    await page.getByTestId("quicklook").waitFor();
    results.push(Date.now() - started);
    await page.keyboard.press("Escape");
    await page.getByTestId("quicklook").waitFor({ state: "detached" });
    await sleep(80);
  }
  const sorted = [...results].sort((a, b) => a - b);
  return {
    samplesMs: results,
    p50Ms: sorted[Math.floor(sorted.length * 0.5)],
    p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
  };
}

async function main() {
  if (!fs.existsSync(exe)) throw new Error(`Release exe not found at ${exe}`);
  const env = environment();
  const fixtureInfo = setupFixtures();
  const report = {
    measuredAt: new Date().toISOString(),
    environment: env,
    fixture: fixtureInfo,
    startupWarm: [],
    firstRunOnboarding: null,
  };

  // Run 1: fresh config, measures first-run onboarding launch and skips it.
  let instance = await launch();
  report.firstRunOnboarding = instance.startup;
  await instance.page.getByTestId("onboarding-dialog").waitFor();
  await instance.page.getByTestId("onboarding-skip").click();
  await instance.page.getByTestId("onboarding-dialog").waitFor({ state: "detached" });
  await closeApp(instance);

  // Runs 2-4: warm OS cache, normal startup (one window).
  for (let run = 0; run < 3; run += 1) {
    instance = await launch();
    report.startupWarm.push(instance.startup);
    if (run < 2) {
      await closeApp(instance);
    }
  }
  const interactive = instance.page;
  const child = instance.child;

  // Idle memory (8s settle) and idle CPU over a 10s window.
  await sleep(8000);
  const idleBefore = treeMetrics(child.pid);
  await sleep(10000);
  const idleAfter = treeMetrics(child.pid);
  const idleCpuDelta = idleAfter.cpuSeconds - idleBefore.cpuSeconds;
  report.idle = {
    memory: idleAfter,
    cpuPercent: round((idleCpuDelta / 10) * 100, 2),
    cpuSecondsDelta: round(idleCpuDelta, 2),
  };

  // Live theme switch (Settings → Appearance → Dark/Light).
  await interactive.keyboard.press("Control+,");
  const settings = interactive.getByTestId("settings-dialog");
  await settings.waitFor();
  const themeTimes = [];
  for (let i = 0; i < 4; i += 1) {
    const target = i % 2 === 0 ? "dark" : "light";
    const pageMs = await interactive.evaluate(async (theme) => {
      const labelText = theme === "dark" ? "Dark" : "Light";
      const radio = [...document.querySelectorAll('[role="radio"]')].find((node) => {
        const label = node.id
          ? document.querySelector(`label[for="${CSS.escape(node.id)}"]`)
          : null;
        return label?.textContent?.trim() === labelText;
      });
      if (!radio) throw new Error(`theme radio ${labelText} not found`);
      const started = performance.now();
      radio.click();
      await new Promise((resolve, reject) => {
        const limit = started + 5000;
        const tick = () => {
          if (
            document.documentElement.dataset.theme === theme &&
            getComputedStyle(document.documentElement).colorScheme === theme
          ) {
            resolve();
          } else if (performance.now() > limit) {
            reject(new Error("theme switch timeout"));
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
      return Math.round(performance.now() - started);
    }, target);
    themeTimes.push(pageMs);
  }
  await settings.getByRole("button", { name: "Close", exact: true }).last().click();
  await settings.waitFor({ state: "detached" });
  report.themeSwitch = {
    samplesMs: themeTimes,
    p50Ms: [...themeTimes].sort((a, b) => a - b)[Math.floor(themeTimes.length / 2)],
    p95Ms: [...themeTimes].sort((a, b) => a - b)[
      Math.min(themeTimes.length - 1, Math.floor(themeTimes.length * 0.95))
    ],
  };

  // 1k folder navigation first paint (repeat 4, from Home each time, in-page
  // Enter -> first row for the target folder).
  const nav1k = [];
  for (let i = 0; i < 4; i += 1) {
    await interactive
      .getByTestId("sidebar")
      .getByRole("button", { name: "Home", exact: true })
      .first()
      .click();
    await interactive.getByTestId("home-hub").waitFor();
    await sleep(120);
    const timing = await navigateToMeasured(interactive, oneK);
    nav1k.push(timing.pageMs ?? timing.wallMs);
    await sleep(150);
  }
  report.navigation1k = {
    samplesMs: nav1k,
    p50Ms: [...nav1k].sort((a, b) => a - b)[Math.floor(nav1k.length / 2)],
    p95Ms: [...nav1k].sort((a, b) => a - b)[
      Math.min(nav1k.length - 1, Math.floor(nav1k.length * 0.95))
    ],
  };

  // Keyboard selection latency in the 1k folder: in-page keydown handler
  // timestamp -> DOM aria-selected mutation -> next animation frame.
  await interactive.getByTestId("details-view").focus();
  await sleep(300);
  await interactive.evaluate(() => {
    const view = document.querySelector('[data-testid="details-view"]');
    const activeId = () =>
      view?.querySelector('[aria-selected="true"]')?.getAttribute("data-entry-id") ?? null;
    const perf = { samples: [], pending: null };
    window.__kestrelKeyPerf = perf;
    window.__kestrelKeyHandler = (event) => {
      if (event.key === "ArrowDown") {
        perf.pending = { start: performance.now(), before: activeId(), done: false };
      }
    };
    window.addEventListener("keydown", window.__kestrelKeyHandler, true);
    const observer = new MutationObserver(() => {
      const pending = perf.pending;
      if (!pending || pending.done) return;
      const now = activeId();
      if (now && now !== pending.before) {
        pending.done = true;
        requestAnimationFrame(() => {
          perf.samples.push(performance.now() - pending.start);
        });
      }
    });
    observer.observe(view, {
      attributes: true,
      subtree: true,
      attributeFilter: ["aria-selected", "class"],
    });
    window.__kestrelKeyCleanup = () => {
      observer.disconnect();
      window.removeEventListener("keydown", window.__kestrelKeyHandler, true);
    };
  });
  for (let i = 0; i < 16; i += 1) {
    await interactive.keyboard.press("ArrowDown");
    await sleep(45);
  }
  const eventDurations = await interactive.evaluate(() => {
    const samples = [...(window.__kestrelKeyPerf?.samples ?? [])];
    window.__kestrelKeyCleanup?.();
    return samples;
  });
  const sortedKey = [...eventDurations].sort((a, b) => a - b);
  report.keyboardLatency = {
    samples: eventDurations.length,
    p50Ms: sortedKey.length ? round(sortedKey[Math.floor(sortedKey.length * 0.5)]) : null,
    p95Ms: sortedKey.length
      ? round(sortedKey[Math.min(sortedKey.length - 1, Math.floor(sortedKey.length * 0.95))])
      : null,
    maxMs: sortedKey.length ? round(sortedKey[sortedKey.length - 1]) : null,
  };

  // Quick Look open latency (same file repeated → includes warm cache path).
  await interactive.locator('[data-testid="details-view"] [data-entry-id]').first().click();
  report.quickLook = await measureQuickLook(interactive);

  // Live unindexed search first results in the 1k folder.
  const searchTimes = [];
  for (let i = 0; i < 3; i += 1) {
    await navigateTo(interactive, oneK);
    await interactive.getByTestId("search-scope").selectOption("current");
    const input = interactive.getByTestId("search-input");
    await input.fill("item");
    await sleep(50);
    const started = Date.now();
    await input.press("Enter");
    await interactive.getByTestId("search-view").waitFor();
    try {
      await interactive.getByTestId("search-result-row").first().waitFor({ timeout: 15000 });
    } catch (error) {
      const text = await interactive.getByTestId("search-view").innerText();
      console.error("SEARCH_DEBUG", text.slice(0, 400));
      throw error;
    }
    searchTimes.push(Date.now() - started);
    await interactive.getByTestId("search-clear").click();
    // Dismiss the empty-query recent-searches dropdown before navigating again.
    await interactive.mouse.click(1000, 600);
    await sleep(250);
  }
  report.liveSearch1k = {
    samplesMs: searchTimes,
    p50Ms: [...searchTimes].sort((a, b) => a - b)[Math.floor(searchTimes.length / 2)],
  };

  // Loaded state + scroll frame rate on the 10k folder.
  const nav10k = await navigateToMeasured(interactive, tenK);
  await sleep(1200);
  report.navigation10k = {
    firstRowMs: nav10k.pageMs ?? nav10k.wallMs,
    wallMs: nav10k.wallMs,
  };
  report.loaded10k = { memory: treeMetrics(child.pid) };
  report.scroll10kDetails = await measureScrollFps(
    interactive,
    '[data-testid="details-view"] .scroll-area',
  );

  // Switch to Icons view (10k) via keyboard shortcut and scroll (CSS viewport
  // may be 1024 at 125% OS scaling, where secondary toolbar menus collapse).
  const switchStarted = Date.now();
  await interactive.getByTestId("details-view").focus();
  await interactive.keyboard.press("Control+Shift+1");
  await interactive.getByTestId("icons-view").waitFor();
  report.viewSwitch10kIcons = { mountMs: Date.now() - switchStarted };
  await sleep(800);
  report.scroll10kIcons = await measureScrollFps(interactive, '[data-testid="icons-view"]');
  report.rendered10kIcons = {
    domItems: await interactive.locator('[data-testid="icons-view"] [data-entry-id]').count(),
  };

  // Media folder: switch back to Details and Quick Look a text/image file.
  await navigateTo(interactive, media);
  await interactive.keyboard.press("Control+Shift+6");
  await interactive.getByTestId("details-view").waitFor();
  await interactive.locator("[data-entry-id]", { hasText: "notes.txt" }).first().click();
  await interactive.getByTestId("details-view").focus();
  const mediaQuickStart = Date.now();
  await interactive.keyboard.press("Space");
  await interactive.getByTestId("quicklook").waitFor();
  const mediaQuickFirst = Date.now() - mediaQuickStart;
  await interactive.keyboard.press("Escape");
  await interactive.getByTestId("quicklook").waitFor({ state: "detached" });
  const mediaQuickRepeat = await measureQuickLook(interactive, 4);
  report.quickLookMedia = { firstOpenMs: mediaQuickFirst, ...mediaQuickRepeat };

  await closeApp(instance);

  // Summary percentiles for warm startup.
  const warm = report.startupWarm.map((item) => item.interactiveMs).sort((a, b) => a - b);
  report.summary = {
    startupWarmInteractiveMs: warm,
    startupP50Ms: warm[Math.floor(warm.length / 2)] ?? null,
    startupP95Ms: warm[Math.min(warm.length - 1, Math.floor(warm.length * 0.95))] ?? null,
    idleMemoryMB: report.idle.memory.workingSetMB,
    idlePrivateMB: report.idle.memory.privateMB,
    loaded10kMemoryMB: report.loaded10k.memory.workingSetMB,
    idleCpuPercent: report.idle.cpuPercent,
  };

  const outDir = path.join(repo, "docs", "qa");
  const outFile = path.join(outDir, `performance-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report.summary, null, 2));
  console.log(`Wrote ${outFile}`);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error);
  try {
    if (runningInstance?.child?.exitCode === null) {
      spawnSync("taskkill", ["/PID", String(runningInstance.child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    }
  } catch {
    // ignore
  }
  process.exitCode = 1;
});
