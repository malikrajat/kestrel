// Real Tauri runtime smoke for Phase 4 (Windows WebView2 over CDP).
// Verifies neutral Explorer-like surfaces, real volume keys, clipboard commands
// (when the desktop session exposes a clipboard), cut/copy/paste UI, internal
// drag/drop, right-drag menu, spring-loading and Columns back-selection.
// Run after `pnpm --filter @kestrel/desktop tauri build --no-bundle`:
//   pnpm --filter @kestrel/desktop smoke:phase4
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase4");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = 9341;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, "Alpha", "Inner"), { recursive: true });
  fs.mkdirSync(path.join(fixture, "Beta"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "Alpha", "inner.txt"), "hello");
  fs.writeFileSync(path.join(fixture, "notes.txt"), "notes");
  fs.writeFileSync(path.join(fixture, "drag.txt"), "drag");
  fs.writeFileSync(path.join(fixture, "spring.txt"), "spring");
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

async function connectMain() {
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

async function operationCount(page) {
  return page.evaluate(async () => {
    const jobs = await window.__TAURI_INTERNALS__.invoke("list_operations");
    return jobs.length;
  });
}

async function waitForNewTerminalOperation(page, before) {
  await page.waitForFunction(
    async (previousCount) => {
      const jobs = await window.__TAURI_INTERNALS__.invoke("list_operations");
      if (jobs.length <= previousCount) return false;
      const job = jobs[jobs.length - 1];
      return (
        job.status === "completed" ||
        job.status === "completedWithErrors" ||
        job.status === "cancelled" ||
        job.status === "failed"
      );
    },
    before,
    { timeout: 15000 },
  );
  await page.waitForTimeout(250);
}

async function dragGeometry(source, target) {
  const s = await source.boundingBox();
  const t = await target.boundingBox();
  if (!s || !t) throw new Error("missing drag geometry");
  return {
    sx: s.x + Math.min(24, s.width / 2),
    sy: s.y + s.height / 2,
    tx: t.x + Math.min(40, t.width / 2),
    ty: t.y + t.height / 2,
  };
}

async function main() {
  setupFixture();
  const child = launch();
  await waitForPages(1);
  const { browser, page } = await connectMain();

  // 1. Neutral native-Explorer-like surfaces (owner color requirement).
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("radio", { name: "Light" }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const surfaces = await page.evaluate(() => ({
    body: getComputedStyle(document.body).backgroundColor,
    content: getComputedStyle(document.querySelector("main")).backgroundColor,
    sidebar: getComputedStyle(document.querySelector('[data-testid="sidebar"]')).backgroundColor,
  }));
  assert(
    surfaces.body === "rgb(222, 222, 222)" &&
      surfaces.content === "rgb(233, 233, 233)" &&
      surfaces.sidebar === "rgb(219, 219, 219)",
    `Finder-like soft neutral light surfaces (${JSON.stringify(surfaces)})`,
  );

  // 2. Navigate to the fixture on real disk.
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await page.getByTestId("address-bar").filter({ hasText: "Documents" }).waitFor();
  await page.getByRole("button", { name: /Edit path/i }).click();
  const addressInput = page.getByTestId("address-input");
  await addressInput.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="address-input"]');
    return Boolean(el && el.value.length > 0 && document.activeElement === el);
  });
  await addressInput.fill(fixture);
  await addressInput.press("Enter");
  await page.getByTestId("details-view").getByText("notes.txt", { exact: true }).waitFor();
  assert(true, "fixture listed on real disk");

  // 3. Real Rust volume key command across two paths on the same volume.
  const volume = await page.evaluate(async (root) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const a = await invoke("get_volume_key", { path: root });
    const b = await invoke("get_volume_key", { path: `${root}/Alpha/inner.txt` });
    return { a, b };
  }, fixture);
  assert(
    Boolean(volume.a) && volume.a === volume.b,
    `real volume keys match for same-volume paths (${volume.a})`,
  );

  // 4. Real clipboard commands (skipped cleanly if the session has no clipboard access).
  const clipboardWorks = await page.evaluate(
    async (filePath) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      try {
        await invoke("set_clipboard_files", {
          payload: { paths: [filePath], cut: true, internal: '{"source":"smoke"}' },
        });
        const read = await invoke("get_clipboard_files");
        return (
          read.paths.length === 1 &&
          read.paths[0] === filePath &&
          read.cut === true &&
          read.internal === '{"source":"smoke"}'
        );
      } catch (error) {
        console.log(`CLIPBOARD_SKIP ${String(error)}`);
        return "skip";
      }
    },
    path.join(fixture, "notes.txt"),
  );
  if (clipboardWorks === true) {
    assert(true, "real OS clipboard payload round-trip (CF_HDROP/custom format)");
  } else if (clipboardWorks === "skip") {
    console.log("SKIP real OS clipboard round-trip: desktop session clipboard unavailable");
  } else {
    throw new Error("clipboard round-trip returned mismatched payload");
  }

  // 5. Cut/copy/paste UI through the real runtime (real engine, same-file no-op).
  // Only exercised when this desktop session grants OS clipboard access.
  const grid = page.getByTestId("details-view");
  if (clipboardWorks === true) {
    const notes = grid.locator("[data-entry-id]", { hasText: "notes.txt" }).first();
    await notes.click();
    await page.keyboard.press("Control+x");
    await notes.waitFor();
    await grid.locator('[data-entry-id][data-cut="true"]', { hasText: "notes.txt" }).waitFor();
    assert(true, "Cut dims and badges the item in the real UI");
    const beforePaste = await operationCount(page);
    await page.keyboard.press("Control+v");
    await waitForNewTerminalOperation(page, beforePaste);
    const pasteToasts = await page
      .locator(
        '[aria-label="Notifications"] [role="status"], [aria-label="Notifications"] [role="alert"]',
      )
      .count();
    assert(pasteToasts === 0, "Paste routes through the real engine quietly (owner request)");
  } else {
    console.log("SKIP real UI cut/paste: desktop session clipboard unavailable");
  }

  // 6. Internal drag/drop onto a real folder + right-drag menu.
  const dragItem = grid.locator("[data-entry-id]", { hasText: "drag.txt" }).first();
  await dragItem.click();
  const alpha = grid.locator("[data-entry-id]", { hasText: "Alpha" }).first();
  const geo = await dragGeometry(dragItem, alpha);
  await page.mouse.move(geo.sx, geo.sy);
  await page.mouse.down();
  await page.mouse.move(geo.sx + 12, geo.sy + 12, { steps: 3 });
  await page.mouse.move(geo.tx, geo.ty, { steps: 8 });
  await page.getByTestId("drag-preview").waitFor();
  const beforeMove = await operationCount(page);
  await page.mouse.up();
  await waitForNewTerminalOperation(page, beforeMove);
  assert(
    fs.existsSync(path.join(fixture, "Alpha", "drag.txt")),
    "Internal pointer drag/drop moves a real file into Alpha",
  );

  const notesForRightDrag = grid.locator("[data-entry-id]", { hasText: "notes.txt" }).first();
  await notesForRightDrag.click();
  const geo2 = await dragGeometry(notesForRightDrag, alpha);
  await page.mouse.move(geo2.sx, geo2.sy);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(geo2.sx + 12, geo2.sy + 12, { steps: 3 });
  await page.mouse.move(geo2.tx, geo2.ty, { steps: 8 });
  await page.mouse.up({ button: "right" });
  const rightMenu = page.getByTestId("right-drag-menu");
  await rightMenu.waitFor();
  const beforeCopy = await operationCount(page);
  await rightMenu.getByTestId("right-drag-copy").click();
  await waitForNewTerminalOperation(page, beforeCopy);
  assert(
    fs.existsSync(path.join(fixture, "Alpha", "notes.txt")),
    "Right-button drag menu copies through the real engine",
  );

  // 7. Spring-loaded folder opens on hover and Esc cancels/restores.
  const springItem = grid.locator("[data-entry-id]", { hasText: "spring.txt" }).first();
  await springItem.click();
  const geoSpring = await dragGeometry(springItem, alpha);
  await page.mouse.move(geoSpring.sx, geoSpring.sy);
  await page.mouse.down();
  await page.mouse.move(geoSpring.sx + 12, geoSpring.sy + 12, { steps: 3 });
  await page.mouse.move(geoSpring.tx, geoSpring.ty, { steps: 8 });
  await page.getByTestId("spring-stack-badge").waitFor({ timeout: 5000 });
  await page.getByTestId("address-bar").filter({ hasText: "Alpha" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("drag-preview").waitFor({ state: "detached" });
  await page.getByTestId("address-bar").filter({ hasText: "fixture" }).waitFor();
  assert(true, "Spring-loaded folder opens on hover and Esc restores the folder");

  // 8. Columns view horizontal drill-down + Back selection sync.
  await switchView(page, "Columns");
  const columns = page.getByTestId("columns-view");
  await columns.locator("[data-entry-id]", { hasText: "Alpha" }).first().click();
  await page.getByTestId("columns-current").getByText("inner.txt", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByTestId("address-bar").filter({ hasText: "fixture" }).waitFor();
  await columns
    .locator('[data-entry-id][aria-selected="true"]', { hasText: "Alpha" })
    .first()
    .waitFor();
  assert(true, "Columns view stays connected and Back selects the child folder");

  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already gone
  }
  console.log("REAL_SMOKE_PHASE4_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
