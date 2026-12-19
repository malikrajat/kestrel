// Real Tauri runtime smoke for Phase 5 (Windows WebView2 over CDP).
// Exercises the real Rust operation engine, Windows Recycle Bin, conflict
// resolution, undo/redo, permanent delete, real internal move and Job Center
// against a temporary fixture on disk.
// Run after `pnpm --filter @kestrel/desktop tauri build --no-bundle`:
//   pnpm --filter @kestrel/desktop smoke:phase5
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase5");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = 9342;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, "Alpha"), { recursive: true });
  fs.mkdirSync(path.join(fixture, "Beta"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "updated-notes");
  fs.writeFileSync(path.join(fixture, "Alpha", "notes.txt"), "existing-notes");
  fs.writeFileSync(path.join(fixture, "trash-me.txt"), "trash-content");
  fs.writeFileSync(path.join(fixture, "perm.txt"), "delete-forever");
  fs.writeFileSync(path.join(fixture, "copy-source.txt"), "copy-source");
  fs.writeFileSync(path.join(fixture, "drag-me.txt"), "drag-content");
}

function launch() {
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      KESTREL_HOME: configDir,
      KESTREL_DISABLE_TRASH_AUTOPURGE: "1",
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
  page.setDefaultTimeout(25000);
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

async function openFixture(page) {
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await page.getByTestId("details-view").waitFor();
  await page.getByTestId("address-bar").filter({ hasText: "Documents" }).waitFor();
  await page.getByRole("button", { name: /Edit path/i }).click();
  const input = page.getByTestId("address-input");
  await input.waitFor();
  // Let the edit-mode effect seed the current path before typing, so it cannot
  // overwrite the requested fixture path after fill().
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="address-input"]');
    return Boolean(el && el.value.length > 0 && document.activeElement === el);
  });
  await input.fill(fixture);
  await input.press("Enter");
  await page.getByTestId("address-bar").filter({ hasText: "fixture" }).waitFor();
  await page.getByTestId("details-view").getByText("notes.txt", { exact: true }).waitFor();
}

async function row(page, name) {
  return page.getByTestId("details-view").locator("[data-entry-id]", { hasText: name }).first();
}

async function waitLastOperation(page, predicate) {
  const deadline = Date.now() + 25000;
  let lastSeen = null;
  while (Date.now() < deadline) {
    lastSeen = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const jobs = await invoke("list_operations");
      return jobs.length > 0 ? jobs[jobs.length - 1] : null;
    });
    if (
      lastSeen &&
      lastSeen.status !== "queued" &&
      lastSeen.status !== "running" &&
      lastSeen.status !== "paused" &&
      lastSeen.status !== "waitingConflict" &&
      lastSeen.status !== "waitingError" &&
      predicate(lastSeen)
    ) {
      return lastSeen;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for operation to finish (last: ${JSON.stringify(lastSeen)})`);
}

async function openJobCenter(page) {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByTestId("menu-job-center").click();
  const center = page.getByTestId("job-center");
  await center.waitFor();
  return center;
}

async function main() {
  setupFixture();
  const child = launch();
  await waitForPages(1);
  const { browser, page } = await connectMain();

  // 1. Finder-like soft neutral light surfaces (owner color request).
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
  await openFixture(page);
  assert(true, "fixture listed on real disk");

  // 3. Conflict resolution with Replace through the real Rust engine.
  const notes = await row(page, "notes.txt");
  await notes.click();
  await page.keyboard.press("Control+c");
  await page
    .getByTestId("details-view")
    .locator("[data-entry-id]", { hasText: "Alpha" })
    .first()
    .dblclick();
  await page.getByTestId("address-bar").filter({ hasText: "Alpha" }).waitFor();
  await page.keyboard.press("Control+v");
  const conflict = page.getByTestId("conflict-dialog");
  await conflict.waitFor();
  await conflict.getByTestId("conflict-replace").click();
  await waitLastOperation(page, (job) => job.kind === "copy" && job.status === "completed");
  assert(true, "Replace conflict resolves through the real engine");
  assert(
    fs.readFileSync(path.join(fixture, "Alpha", "notes.txt"), "utf8") === "updated-notes",
    "real file content replaced after conflict resolution",
  );

  // 4. Jobs appear in the real Job Center.
  const center = await openJobCenter(page);
  await center.getByTestId("job-row").first().waitFor();
  const firstJob = center.getByTestId("job-row").first();
  await firstJob.getByTestId("job-items-toggle").click();
  await firstJob.getByTestId("job-items").waitFor();
  assert(true, "Job Center lists real engine jobs with expandable items");
  await page.getByRole("button", { name: "Close dialog" }).click();

  // 5. Navigate back to fixture root; delete to Recycle Bin, Trash view, restore.
  await openFixture(page);
  await page.getByTestId("details-view").getByText("trash-me.txt", { exact: true }).waitFor();
  await (await row(page, "trash-me.txt")).click();
  await page.keyboard.press("Delete");
  const trashConfirm = page.getByTestId("trash-confirm");
  await trashConfirm.waitFor();
  await trashConfirm.getByTestId("trash-confirm-button").click();
  await waitLastOperation(page, (job) => job.kind === "trash" && job.status === "completed");
  assert(true, "Delete moves the item to the real Recycle Bin");
  assert(!fs.existsSync(path.join(fixture, "trash-me.txt")), "file removed from original folder");

  await page.getByTestId("sidebar-trash").click();
  const trashView = page.getByTestId("trash-view");
  await trashView.waitFor();
  await trashView.getByText("trash-me.txt", { exact: true }).waitFor();
  assert(true, "Trash view lists the real Recycle Bin entry");
  await trashView.getByText("trash-me.txt", { exact: true }).click();
  await trashView.getByTestId("trash-restore").click();
  await waitLastOperation(page, (job) => job.kind === "restore" && job.status === "completed");
  assert(true, "Restore (Put Back) returns the item from the Recycle Bin");
  assert(
    fs.existsSync(path.join(fixture, "trash-me.txt")) &&
      fs.readFileSync(path.join(fixture, "trash-me.txt"), "utf8") === "trash-content",
    "restored file content is intact on disk",
  );

  // 6. Permanent delete via Shift+Delete confirmation.
  await openFixture(page);
  await page.getByTestId("details-view").getByText("perm.txt", { exact: true }).waitFor();
  await (await row(page, "perm.txt")).click();
  await page.keyboard.press("Shift+Delete");
  const permanentDialog = page.getByTestId("permanent-delete-dialog");
  await permanentDialog.waitFor();
  await permanentDialog.getByTestId("permanent-delete-confirm").click();
  await waitLastOperation(page, (job) => job.kind === "delete" && job.status === "completed");
  assert(true, "Shift+Delete permanently removes the item");
  assert(!fs.existsSync(path.join(fixture, "perm.txt")), "permanently deleted file is gone");

  // 7. Copy -> Undo (moves copy to Trash) -> Redo (restores) with real engine.
  await (await row(page, "copy-source.txt")).click();
  await page.keyboard.press("Control+c");
  await page
    .getByTestId("details-view")
    .locator("[data-entry-id]", { hasText: "Beta" })
    .first()
    .dblclick();
  await page.getByTestId("address-bar").filter({ hasText: "Beta" }).waitFor();
  await page.keyboard.press("Control+v");
  await waitLastOperation(page, (job) => job.kind === "copy" && job.status === "completed");
  assert(true, "Copy creates a real file in the destination");
  assert(
    fs.existsSync(path.join(fixture, "Beta", "copy-source.txt")),
    "copied file exists on disk",
  );
  await page.keyboard.press("Control+z");
  await waitLastOperation(page, (job) => job.origin === "undo" && job.status === "completed");
  assert(true, "Undo moves the new copy to the Recycle Bin");
  assert(
    !fs.existsSync(path.join(fixture, "Beta", "copy-source.txt")),
    "undo removed the new copy",
  );
  await page.keyboard.press("Control+y");
  await waitLastOperation(page, (job) => job.origin === "redo" && job.status === "completed");
  assert(true, "Redo restores the copy from the Recycle Bin");
  assert(fs.existsSync(path.join(fixture, "Beta", "copy-source.txt")), "redo restored the copy");

  // 8. Internal drag/drop real move to a folder.
  await openFixture(page);
  await page.getByTestId("details-view").getByText("drag-me.txt", { exact: true }).waitFor();
  const dragSource = await row(page, "drag-me.txt");
  const dragTarget = page
    .getByTestId("details-view")
    .locator("[data-entry-id]", { hasText: "Alpha" })
    .first();
  const s = await dragSource.boundingBox();
  const t = await dragTarget.boundingBox();
  if (!s || !t) throw new Error("missing drag geometry");
  await dragSource.click();
  await page.mouse.move(s.x + Math.min(24, s.width / 2), s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + 40, s.y + s.height / 2, { steps: 3 });
  await page.mouse.move(t.x + Math.min(40, t.width / 2), t.y + t.height / 2, { steps: 8 });
  await page.getByTestId("drag-preview").waitFor();
  await page.mouse.up();
  await waitLastOperation(page, (job) => job.kind === "move" && job.status === "completed");
  assert(true, "Internal drag/drop moves the file through the real engine");
  assert(
    fs.existsSync(path.join(fixture, "Alpha", "drag-me.txt")) &&
      !fs.existsSync(path.join(fixture, "drag-me.txt")),
    "dragged file physically moved into Alpha",
  );

  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already gone
  }
  console.log("REAL_SMOKE_PHASE5_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
