// Real Tauri runtime smoke for Phase 2 (Windows WebView2 over CDP).
// Launches the built release binary against an isolated KESTREL_HOME and a
// temporary fixture tree, then drives the real UI + Rust backend through
// Playwright CDP. Run after `pnpm --filter @kestrel/desktop tauri build --no-bundle`:
//   pnpm --filter @kestrel/desktop smoke:real
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke");
const configDir = path.join(tmpRoot, "config");
const dataDir = path.join(configDir, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = 9333;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, "Alpha", "Inner"), { recursive: true });
  fs.mkdirSync(path.join(fixture, "Beta"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "hello");
  fs.writeFileSync(path.join(fixture, "data.bin"), Buffer.alloc(2048, 1));
  fs.writeFileSync(path.join(fixture, "café 日本語 😀.txt"), "unicode");
  const hiddenFile = path.join(fixture, ".hidden.txt");
  fs.writeFileSync(hiddenFile, "hidden");
  // Windows treats the hidden attribute (not a dot prefix) as hidden.
  spawnSync("attrib", ["+h", hiddenFile], { stdio: "ignore" });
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
  let raw = "unavailable";
  try {
    raw = await (await fetch(`http://127.0.0.1:${port}/json/list`)).text();
  } catch {
    // ignore
  }
  throw new Error(`Timed out waiting for ${count} webview page(s); targets=${raw}`);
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
  await page.locator('[data-testid="home-hub"], [data-testid="details-view"]').first().waitFor();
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

async function main() {
  setupFixture();
  let child = launch();
  await waitForPages(1);
  let { browser, page } = await connectMain();

  // 1. Bootstrap: Home hub + real sidebar locations + real roots.
  await page.getByTestId("home-hub").waitFor();
  let sidebar = page.getByTestId("sidebar");
  const roots = await sidebar.locator("[data-sidebar-item]").count();
  assert(roots > 5, "sidebar populated from real backend bootstrap");
  await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
  await page.getByTestId("address-bar").filter({ hasText: "Documents" }).waitFor();
  assert(
    (await page.getByTestId("address-bar").textContent()).includes("Documents"),
    "sidebar navigates to Documents on real disk",
  );

  // 2. Editable address path -> fixture on real disk (Unicode + hidden).
  await page.getByRole("button", { name: /Edit path/i }).click();
  const input = page.getByTestId("address-input");
  await input.fill(fixture);
  await input.press("Enter");
  let details = page.getByTestId("details-view");
  await details.getByText("notes.txt", { exact: true }).waitFor();
  assert(
    (await details.locator("[data-entry-id]").count()) === 5,
    "real folder lists 5 visible entries (Windows hidden attribute excluded)",
  );
  assert(
    (await details.getByText("café 日本語 😀.txt", { exact: true }).count()) === 1,
    "Unicode filename rendered",
  );
  assert(
    (await page.getByTestId("address-bar").textContent()).includes("fixture"),
    "breadcrumbs update for real path",
  );

  // 3. Backend watcher: create/delete externally -> rows live-update preserving selection.
  await details.getByText("notes.txt", { exact: true }).click();
  await page.getByTestId("status-summary").filter({ hasText: "1 selected" }).waitFor();
  const watchedFile = path.join(fixture, "watched-new.txt");
  fs.writeFileSync(watchedFile, "live");
  await details.getByText("watched-new.txt", { exact: true }).waitFor({ timeout: 8000 });
  assert(
    (await page.getByTestId("status-summary").textContent()).includes("1 selected"),
    "watcher refresh preserves selection",
  );
  assert(
    (await details.locator("[data-entry-id]").count()) === 6,
    "watcher refresh adds the new row while keeping hidden items excluded",
  );
  fs.unlinkSync(watchedFile);
  await details
    .getByText("watched-new.txt", { exact: true })
    .waitFor({ state: "detached", timeout: 8000 });
  assert(true, "real notify watcher adds and removes rows");

  // 4. Sorting, folder open via double-click, Up selects child.
  const sizeHeader = details.getByRole("button", { name: "Size" });
  await sizeHeader.click();
  await details.locator('[aria-sort="ascending"]').waitFor();
  await sizeHeader.click();
  await details.locator('[aria-sort="descending"]').waitFor();
  assert(true, "sort headers work against real entries");
  await details.getByText("Beta", { exact: true }).dblclick();
  await page.getByTestId("address-bar").filter({ hasText: "Beta" }).waitFor();
  await page.getByTestId("folder-empty").waitFor();
  await page.getByRole("button", { name: "Up", exact: true }).click();
  await details.getByText("Alpha", { exact: true }).waitFor();
  await page.getByTestId("status-summary").filter({ hasText: "1 selected" }).waitFor();
  assert(
    (await page.getByTestId("address-bar").textContent()).includes("fixture"),
    "Up navigates to parent and selects child",
  );

  // 5. Tabs: new, switch, Ctrl+W, Ctrl+Shift+T, middle-click close.
  await page.getByTestId("new-tab-button").click();
  await page.getByTestId("home-hub").waitFor();
  assert((await page.getByRole("tab").count()) === 2, "new tab opens Home");
  await page.getByRole("tab").nth(1).click({ button: "middle" });
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 1);
  await details.waitFor();
  await page.keyboard.press("Control+T");
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 2);
  await page.keyboard.press("Control+W");
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 1);
  await page.keyboard.press("Control+Shift+T");
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 2);
  await page.getByRole("tab").nth(1).click({ button: "middle" });
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 1);
  await details.waitFor();
  assert(
    (await page.getByTestId("details-view").count()) === 1,
    "Ctrl+W/Ctrl+Shift+T/middle-click manage tabs",
  );

  // 6. Context menu pin favorite + copy path.
  await details.getByText("Alpha", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin to Favorites" }).click();
  await sidebar.locator('[data-testid="favorite-Alpha"]').waitFor();
  const favFile = path.join(dataDir, "favorites.json");
  assert(
    fs.existsSync(favFile) && fs.readFileSync(favFile, "utf8").includes("Alpha"),
    "favorites persisted to JSON",
  );
  await details.getByText("notes.txt", { exact: true }).click();
  await page.getByRole("button", { name: "Copy path" }).click();
  await page.getByText("Copied path").waitFor();
  assert(true, "copy path action confirms with toast");

  // 7. Session persistence on main-window close + restore on relaunch.
  await page.getByTestId("new-tab-button").click();
  await page.getByTestId("home-hub").waitFor();
  await page.getByRole("tab").first().click();
  await details.waitFor();
  await page.waitForTimeout(500);
  const sessionFile = path.join(dataDir, "session.json");
  assert(fs.existsSync(sessionFile), "session.json written");
  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // app already gone
  }
  const savedSession = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
  assert(
    savedSession.windows.main?.tabs?.length === 2,
    "closing main keeps saved tabs for restore",
  );

  child = launch();
  await waitForPages(1);
  ({ browser, page } = await connectMain(2));
  sidebar = page.getByTestId("sidebar");
  details = page.getByTestId("details-view");
  await details.waitFor();
  assert(
    (await page.getByTestId("address-bar").textContent()).includes("fixture"),
    "relaunch restores active tab location",
  );
  assert(
    (await sidebar.locator('[data-testid="favorite-Alpha"]').count()) === 1,
    "favorites survive relaunch",
  );
  assert(
    (await page.getByTestId("details-view").locator("[data-entry-id]").count()) === 5,
    "restored folder streams real entries",
  );

  // 8. Multi-window: open folder in new window, merge all windows into tabs.
  await details.getByText("Alpha", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in New Window" }).click();
  await waitForPages(2);
  let pages = [];
  const pageDeadline = Date.now() + 20000;
  while (Date.now() < pageDeadline) {
    pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(pages.length === 2, "Open in New Window creates a real second window");
  const second = pages.find((candidate) => candidate !== page) ?? pages[1];
  second.setDefaultTimeout(20000);
  await second.locator('[data-testid="details-view"], [data-testid="home-hub"]').first().waitFor();
  assert(true, "second window loads its seeded session");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Merge All Windows into Tabs" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 3, null, {
    timeout: 10000,
  });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && (await cdpPages()).length > 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert((await cdpPages()).length === 1, "Merge All Windows closes the other window");
  assert(
    (await page.getByRole("tab").allTextContents()).some((text) => text.includes("Alpha")),
    "merged window tab present",
  );

  // 9. Final close saves the merged 3-tab session.
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  const finalSession = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
  assert(finalSession.windows.main?.tabs?.length === 3, "merged session persisted on close");
  try {
    await browser.close();
  } catch {
    // app already gone
  }
  console.log("REAL_SMOKE_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  // Best effort: make sure no stray app instance remains.
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
