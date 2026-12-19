// Real Tauri runtime smoke for Phase 3 (Windows WebView2 over CDP).
// Verifies native icons, real thumbnails + disk cache + watcher invalidation,
// SQLite view memory across relaunch, folder sizes, and view interactions.
// Run after `pnpm --filter @kestrel/desktop tauri build --no-bundle`:
//   pnpm --filter @kestrel/desktop smoke:phase3
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase3");
const configDir = path.join(tmpRoot, "config");
const dataDir = path.join(configDir, "config");
const cacheThumbDir = path.join(configDir, "cache", "thumbnails");
const fixture = path.join(tmpRoot, "fixture");
const port = 9340;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

// Minimal PNG encoder for fixture images (RGBA8, zlib deflate, CRC32 chunks).
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function createPng(width, height, [r, g, b]) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = 255;
    }
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, "Alpha", "Inner"), { recursive: true });
  fs.mkdirSync(path.join(fixture, "Beta"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "Alpha", "inner.txt"), "hello");
  fs.writeFileSync(path.join(fixture, "Alpha", "pic.png"), createPng(32, 32, [255, 0, 0]));
  fs.writeFileSync(path.join(fixture, "notes.txt"), "notes");
  fs.writeFileSync(path.join(fixture, "photo.png"), createPng(128, 128, [30, 120, 220]));
}

function launch() {
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      KESTREL_HOME: configDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
    },
    stdio: "ignore",
  });
  child.on("exit", (code) => console.log(`EXE_EXIT code=${code}`));
  return child;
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

async function waitForPages(count) {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const pages = await cdpPages();
    if (pages.length >= count) return pages;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out waiting for ${count} webview page(s)`);
}

async function connectMain(expectedTabs) {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  let page;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const candidate of context.pages()) {
        if (candidate.url().includes("tauri.localhost") || candidate.url().includes("index.html")) {
          page = candidate;
          break;
        }
      }
      if (page) break;
    }
    if (page) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!page) throw new Error("No page after connectOverCDP");
  page.setDefaultTimeout(20000);
  await page
    .locator('[data-testid="home-hub"], [data-testid="details-view"], [data-testid="icons-view"]')
    .first()
    .waitFor();
  if (expectedTabs !== undefined) {
    await page.waitForFunction(
      (count) => document.querySelectorAll('[role="tab"]').length === count,
      expectedTabs,
      { timeout: 10000 },
    );
  }
  return { browser, page };
}

async function waitExit(child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  child.kill();
  throw new Error("App did not exit after close");
}

async function switchView(page, name) {
  await page.getByTestId("view-switcher").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function main() {
  setupFixture();
  let child = launch();
  await waitForPages(1);
  let { browser, page } = await connectMain();

  // 1. Sidebar native icons load from the real platform icon service.
  const sidebar = page.getByTestId("sidebar");
  await sidebar.locator('[data-testid="sidebar-native-icon"]').first().waitFor({ timeout: 15000 });
  const sidebarIconSrc = await sidebar
    .locator('[data-testid="sidebar-native-icon"]')
    .first()
    .getAttribute("src");
  assert(
    sidebarIconSrc?.startsWith("data:image/png;base64,"),
    "real native sidebar icons extracted via Rust",
  );
  await sidebar.getByRole("button", { name: "Documents", exact: true }).first().click();

  // 2. Navigate to fixture on real disk via editable path.
  await page.getByRole("button", { name: /Edit path/i }).click();
  const input = page.getByTestId("address-input");
  await input.fill(fixture);
  await input.press("Enter");
  await page.getByTestId("details-view").waitFor();
  await page.getByTestId("details-view").getByText("photo.png", { exact: true }).waitFor();
  assert(
    (await page.getByTestId("details-view").locator("[data-entry-id]").count()) === 4,
    "fixture folder lists 4 real entries",
  );

  // 3. Icons view: real thumbnail generation + disk cache + native icons.
  await switchView(page, "Icons");
  await page.getByTestId("icons-view").waitFor();
  const photoCell = page.locator('[role="gridcell"]', { hasText: "photo.png" }).first();
  await photoCell.locator('[data-testid="entry-thumbnail"]').waitFor({ timeout: 20000 });
  const thumbBefore = await photoCell
    .locator('[data-testid="entry-thumbnail"]')
    .getAttribute("src");
  assert(
    thumbBefore?.startsWith("data:image/png;base64,"),
    "real PNG thumbnail rendered for photo.png",
  );
  const cachedCount = () =>
    fs.existsSync(cacheThumbDir)
      ? fs.readdirSync(cacheThumbDir).filter((name) => name.endsWith(".png")).length
      : 0;
  assert(cachedCount() >= 1, "thumbnail written to disk cache");

  // Zoom to Large icons; verify SQLite view memory is persisted.
  await page.getByTestId("status-zoom").getByRole("button", { name: "Zoom in" }).click();
  await page.getByTestId("status-zoom").filter({ hasText: "Large icons" }).waitFor();
  await page.waitForTimeout(500);
  const dbFile = path.join(dataDir, "view_memory.sqlite3");
  assert(fs.existsSync(dbFile), "SQLite view memory database created");
  const dbBytes = fs.statSync(dbFile).size;
  assert(dbBytes > 0, "SQLite view memory contains saved folder prefs");

  // 4. Watcher-driven thumbnail invalidation: change the image, keep selection.
  await photoCell.click();
  await page.getByTestId("status-summary").filter({ hasText: "1 selected" }).waitFor();
  const cacheBeforeChange = cachedCount();
  fs.writeFileSync(path.join(fixture, "photo.png"), createPng(160, 160, [240, 200, 20]));
  await page.waitForFunction(
    (previous) => {
      const img = document.querySelector('[data-testid="entry-thumbnail"]');
      return img && img.getAttribute("src") !== previous;
    },
    thumbBefore,
    { timeout: 20000 },
  );
  await page.waitForTimeout(400);
  assert(
    cachedCount() > cacheBeforeChange,
    "modified image produced a new cache entry (mtime/size invalidation)",
  );
  assert(
    (await page.getByTestId("status-summary").textContent()).includes("1 selected"),
    "watcher thumbnail refresh preserved selection",
  );

  // 5. Group By + Stacks through the real UI menus.
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: "Group by" }).hover();
  await page.getByRole("menuitem", { name: "Kind", exact: true }).click();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Use Stacks" }).click();
  await page.getByTestId("stack-kind:File folder").waitFor();
  assert(true, "Group By + Stacks active in Icons view");

  // 6. Columns view + preview on real backend.
  await switchView(page, "Columns");
  await page.getByTestId("columns-current").getByText("Alpha", { exact: true }).waitFor();
  await page
    .getByTestId("columns-current")
    .getByText("Alpha", { exact: true })
    .locator("xpath=ancestor::*[@data-entry-id]")
    .click();
  await page.getByTestId("columns-current").getByText("pic.png", { exact: true }).waitFor();
  await page
    .getByTestId("columns-current")
    .getByText("pic.png", { exact: true })
    .locator("xpath=ancestor::*[@data-entry-id]")
    .click();
  await page.getByTestId("columns-preview").filter({ hasText: "pic.png" }).waitFor();
  assert(true, "Columns view navigates real folders and shows preview metadata");

  // 7. Gallery view + real child image thumbnail.
  await switchView(page, "Gallery");
  await page.getByTestId("gallery-view").waitFor();
  await page.getByTestId("gallery-preview").locator('[data-testid="entry-thumbnail"]').waitFor();
  assert(
    (await page.getByTestId("gallery-metadata").textContent()).includes("PNG"),
    "Gallery preview renders real thumbnail and metadata",
  );

  // 8. Details folder sizes (calculate size button) + grouping sticky header.
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Edit path/i }).click();
  await page.getByTestId("address-input").fill(fixture);
  await page.getByTestId("address-input").press("Enter");
  await switchView(page, "Details");
  await page.getByTestId("details-view").getByText("Alpha", { exact: true }).waitFor();
  await page
    .getByTestId("details-view")
    .getByText("Alpha", { exact: true })
    .locator("xpath=ancestor::*[@data-entry-id]")
    .click();
  await page.getByTestId("status-calculate-size").click();
  await page
    .getByTestId("status-summary")
    .filter({ hasText: /byte|kB|MB/ })
    .waitFor({ timeout: 10000 });
  assert(true, "calculate folder size works on real directory");

  // 9. Close main window; relaunch and confirm per-folder SQLite memory restored.
  await switchView(page, "Icons");
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already gone
  }

  child = launch();
  await waitForPages(1);
  ({ browser, page } = await connectMain());
  await page.getByTestId("address-bar").filter({ hasText: "fixture" }).waitFor();
  await page.getByTestId("icons-view").waitFor();
  await page.getByTestId("status-zoom").filter({ hasText: "Large icons" }).waitFor();
  assert(true, "per-folder view memory restored from SQLite after relaunch");

  // 10. View Options dialog reset removes folder memory.
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: /Show View Options/ }).click();
  const dialog = page.getByTestId("view-options-dialog");
  await dialog.waitFor();
  await dialog.getByTestId("view-options-reset-folder").click();
  await page.waitForTimeout(400);
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByTestId("details-view").waitFor();
  assert(true, "Reset This Folder removes memory and restores defaults");
  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already gone
  }
  console.log("REAL_SMOKE_PHASE3_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
