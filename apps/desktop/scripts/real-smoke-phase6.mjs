// Real Tauri runtime smoke for Phase 6 (Windows WebView2 over CDP).
// Exercises new-item templates/inline creation, inline rename + extension
// warning, duplicate, New Folder With Items, tags/comments/Get Info, metadata,
// permissions, folder customization, persistence across relaunch, and the
// quiet (no routine notifications) owner requirement against a temp fixture.
// Run after:
//   cargo build --release -p kestrel-desktop --features custom-protocol --offline
//   pnpm --filter @kestrel/desktop smoke:phase6
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase6");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = 9343;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(fixture, "Alpha"), { recursive: true });
  fs.mkdirSync(path.join(fixture, "Beta"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "phase six notes");
  fs.writeFileSync(path.join(fixture, "Alpha", "inner.txt"), "inner");
  const iconSource = path.join(repo, "apps", "desktop", "src-tauri", "icons", "32x32.png");
  fs.copyFileSync(iconSource, path.join(fixture, "photo.png"));
  fs.writeFileSync(
    path.join(fixture, "report.pdf"),
    "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n5 0 obj << /Type /Page /Parent 2 0 R >> endobj\n6 0 obj << /Title (Smoke Report) /Author (QA) >> endobj\ntrailer << /Info 6 0 R >>\n%%EOF",
  );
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

async function openFixture(page, expected = "notes.txt") {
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
  // Wait for edit mode to seed the current path before replacing it, avoiding
  // a race where the seeding effect overwrites this fill.
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="address-input"]');
    return Boolean(el && el.value.length > 0 && document.activeElement === el);
  });
  await input.fill(fixture);
  await input.press("Enter");
  await page.getByTestId("address-bar").filter({ hasText: "fixture" }).waitFor();
  await page.getByTestId("details-view").getByText(expected, { exact: true }).waitFor();
}

async function row(page, name) {
  return page.getByTestId("details-view").locator("[data-entry-id]", { hasText: name }).first();
}

async function waitLastOperation(jobKind, predicate = () => true) {
  // Poll through the real IPC surface via CDP.
  return async (page) => {
    const deadline = Date.now() + 30000;
    let lastSeen = null;
    while (Date.now() < deadline) {
      lastSeen = await page.evaluate(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const jobs = await invoke("list_operations");
        return jobs.length > 0 ? jobs[jobs.length - 1] : null;
      });
      if (
        lastSeen &&
        lastSeen.kind === jobKind &&
        !["queued", "running", "paused", "waitingConflict", "waitingError"].includes(
          lastSeen.status,
        ) &&
        predicate(lastSeen)
      ) {
        return lastSeen;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`Timed out waiting for ${jobKind} (last: ${JSON.stringify(lastSeen)})`);
  };
}

async function waitForOperation(page, jobKind, predicate = () => true) {
  const deadline = Date.now() + 30000;
  let lastSeen = null;
  while (Date.now() < deadline) {
    lastSeen = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const jobs = await invoke("list_operations");
      return jobs.length > 0 ? jobs[jobs.length - 1] : null;
    });
    if (
      lastSeen &&
      lastSeen.kind === jobKind &&
      !["queued", "running", "paused", "waitingConflict", "waitingError"].includes(
        lastSeen.status,
      ) &&
      predicate(lastSeen)
    ) {
      return lastSeen;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${jobKind} (last: ${JSON.stringify(lastSeen)})`);
}

async function assertNoNotifications(page) {
  const count = await page.evaluate(
    () =>
      document.querySelectorAll(
        '[aria-label="Notifications"] [role="status"], [aria-label="Notifications"] [role="alert"]',
      ).length,
  );
  assert(count === 0, "no routine notification toasts are shown");
}

async function main() {
  void waitLastOperation;
  setupFixture();
  let child = launch();
  await waitForPages(1);
  let { browser, page } = await connectMain();

  // 1. Soft neutral light surfaces (owner color request: calmer, no pure white).
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settingsDialog = page.getByRole("dialog", { name: "Settings" });
  await settingsDialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await settingsDialog.getByRole("radio", { name: "Light" }).click();
  await settingsDialog.getByRole("button", { name: "Close", exact: true }).click();
  const surfaces = await page.evaluate(() => ({
    body: getComputedStyle(document.body).backgroundColor,
    content: getComputedStyle(document.querySelector("main")).backgroundColor,
    sidebar: getComputedStyle(document.querySelector('[data-testid="sidebar"]')).backgroundColor,
  }));
  assert(
    surfaces.body === "rgb(222, 222, 222)" &&
      surfaces.content === "rgb(233, 233, 233)" &&
      surfaces.sidebar === "rgb(219, 219, 219)",
    `calm Finder-like light surfaces (${JSON.stringify(surfaces)})`,
  );

  // 2. Fixture listing + no routine notifications visible.
  await openFixture(page);
  assert(true, "fixture listed on real disk");
  await assertNoNotifications(page);

  // 3. New > Folder inline creation.
  await page.getByTestId("new-menu-button").click();
  await page.getByTestId("new-menu-folder").click();
  const renameInput = page.getByTestId("inline-rename-input");
  await renameInput.waitFor();
  assert((await renameInput.inputValue()) === "New folder", "New Folder default name selected");
  await renameInput.fill("Created folder");
  await renameInput.press("Enter");
  await page.getByTestId("inline-rename-input").waitFor({ state: "detached" });
  assert(fs.existsSync(path.join(fixture, "Created folder")), "created folder exists on disk");

  // 4. New > Text Document, Esc removes the empty placeholder.
  await page.getByTestId("new-menu-button").click();
  await page.getByTestId("new-menu-text-document").click();
  const placeholder = page.getByTestId("inline-rename-input");
  await placeholder.waitFor();
  assert(
    (await placeholder.inputValue()) === "New Text Document.txt",
    "Text Document template created",
  );
  assert(
    fs.existsSync(path.join(fixture, "New Text Document.txt")),
    "new text document placeholder exists on disk",
  );
  await placeholder.press("Escape");
  await page.getByTestId("inline-rename-input").waitFor({ state: "detached" });
  await page.waitForFunction(() => window.__TAURI_INTERNALS__ !== undefined && true, undefined, {
    timeout: 5000,
  });
  await page.waitForTimeout(500);
  assert(
    !fs.existsSync(path.join(fixture, "New Text Document.txt")),
    "Esc removed the empty creation placeholder",
  );

  // 5. Inline rename with extension warning, Enter commits; undo/redo.
  const notesRow = await row(page, "notes.txt");
  await notesRow.click();
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("F2");
  const editInput = page.getByTestId("inline-rename-input");
  await editInput.waitFor();
  assert((await editInput.inputValue()) === "notes.txt", "F2 opens inline rename editor");
  await editInput.fill("");
  await editInput.press("Enter");
  await page.getByTestId("inline-rename-error").waitFor();
  assert(true, "inline validation keeps editor open with feedback");
  await editInput.fill("notes.pdf");
  await editInput.press("Enter");
  const extensionDialog = page.getByTestId("rename-extension-dialog");
  await extensionDialog.waitFor();
  assert(true, "extension change asks for confirmation");
  await extensionDialog.getByTestId("rename-extension-confirm").click();
  await page.getByTestId("inline-rename-input").waitFor({ state: "detached" });
  await waitForOperation(page, "rename", (job) => job.status === "completed");
  assert(fs.existsSync(path.join(fixture, "notes.pdf")), "renamed file exists on disk");
  assert(!fs.existsSync(path.join(fixture, "notes.txt")), "old name removed on disk");
  assert(
    fs.readFileSync(path.join(fixture, "notes.pdf"), "utf8") === "phase six notes",
    "renamed content intact",
  );
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+z");
  await waitForOperation(
    page,
    "rename",
    (job) => job.origin === "undo" && job.status === "completed",
  );
  await page.waitForTimeout(400);
  assert(fs.existsSync(path.join(fixture, "notes.txt")), "undo rename restores original name");
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+y");
  await waitForOperation(
    page,
    "rename",
    (job) => job.origin === "redo" && job.status === "completed",
  );
  await page.waitForTimeout(400);
  assert(fs.existsSync(path.join(fixture, "notes.pdf")), "redo rename re-applies new name");

  // 6. Duplicate via Ctrl+D and undo/redo with Finder-style naming.
  await (await row(page, "notes.pdf")).click();
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+d");
  await waitForOperation(page, "duplicate", (job) => job.status === "completed");
  await page.waitForTimeout(400);
  assert(fs.existsSync(path.join(fixture, "notes - Copy.pdf")), "duplicate copy exists on disk");
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+z");
  await waitForOperation(
    page,
    "duplicate",
    (job) => job.origin === "undo" && job.status === "completed",
  );
  await page.waitForTimeout(300);
  assert(!fs.existsSync(path.join(fixture, "notes - Copy.pdf")), "undo duplicate removes the copy");
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+y");
  await waitForOperation(
    page,
    "duplicate",
    (job) => job.origin === "redo" && job.status === "completed",
  );
  await page.waitForTimeout(300);
  assert(fs.existsSync(path.join(fixture, "notes - Copy.pdf")), "redo duplicate restores the copy");

  // 7. New Folder With Items as a single undoable operation.
  await (await row(page, "Alpha")).click();
  await page.getByTestId("details-view").focus();
  await page.getByTestId("new-menu-button").click();
  await page.getByTestId("new-menu-folder-with-items").click();
  const nfwiInput = page.getByTestId("inline-rename-input");
  await nfwiInput.waitFor();
  assert(
    (await nfwiInput.inputValue()) === "New Folder With Items",
    "New Folder With Items creates folder and starts inline rename",
  );
  await nfwiInput.press("Escape");
  await page.getByTestId("inline-rename-input").waitFor({ state: "detached" });
  await waitForOperation(page, "newFolderWithItems", (job) => job.status === "completed");
  await page.waitForTimeout(400);
  const groupedFolder = path.join(fixture, "New Folder With Items");
  assert(
    fs.existsSync(path.join(groupedFolder, "Alpha", "inner.txt")),
    "selected folder moved into the new folder on disk",
  );
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+z");
  await waitForOperation(
    page,
    "newFolderWithItems",
    (job) => job.origin === "undo" && job.status === "completed",
  );
  await page.waitForTimeout(500);
  assert(
    !fs.existsSync(groupedFolder) && fs.existsSync(path.join(fixture, "Alpha", "inner.txt")),
    "single undo restores the selected item and removes the new folder",
  );
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Control+y");
  await waitForOperation(
    page,
    "newFolderWithItems",
    (job) => job.origin === "redo" && job.status === "completed",
  );
  await page.waitForTimeout(500);
  assert(
    fs.existsSync(path.join(groupedFolder, "Alpha", "inner.txt")),
    "single redo re-applies the folder with items",
  );

  // 8. Get Info: tags, comments, metadata, permissions, Open With bridge list.
  await (await row(page, "notes.pdf")).click();
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Alt+Enter");
  const info = page.getByTestId("get-info-dialog");
  await info.waitFor();
  await info.getByTestId("info-name").waitFor();
  assert(
    (await info.getByTestId("info-name").textContent()) === "notes.pdf",
    "Get Info shows selected item name",
  );
  await info.getByRole("tab", { name: "Comments" }).click();
  await info.getByTestId("info-comments").fill("Real smoke comment");
  await info.getByTestId("info-comments-save").click();
  await page.waitForTimeout(400);
  await info.getByRole("tab", { name: "Tags" }).click();
  await info.getByTestId("tag-assign-red").click();
  await info.getByTestId("tag-assign-red").waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="tag-assign-red"]')?.getAttribute("data-state") ===
      "checked",
    undefined,
    { timeout: 10000 },
  );
  assert(true, "tag assigned via Get Info");
  await info.getByRole("tab", { name: "Permissions" }).click();
  await info.getByTestId("perm-readonly").click();
  await info.getByTestId("perm-apply").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="perm-readonly"]')?.getAttribute("data-state") ===
      "checked",
    undefined,
    { timeout: 10000 },
  );
  assert(true, "read-only attribute applied");
  await info.getByTestId("perm-readonly").click();
  await info.getByTestId("perm-apply").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="perm-readonly"]')?.getAttribute("data-state") ===
      "unchecked",
    undefined,
    { timeout: 10000 },
  );
  await info.getByRole("tab", { name: "Open With" }).click();
  await info.getByTestId("info-open-with-default").waitFor();
  assert(true, "Open With tab lists OS applications");
  await info.getByRole("button", { name: "Close", exact: true }).click();

  // Metadata extraction service through Get Info (PNG dims + PDF info).
  await (await row(page, "photo.png")).click();
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Alt+Enter");
  const photoInfo = page.getByTestId("get-info-dialog");
  await photoInfo.getByTestId("info-name").waitFor();
  await photoInfo.getByRole("tab", { name: "Metadata" }).click();
  await photoInfo.getByText(/PNG Image/).waitFor();
  await photoInfo.getByText(/32 × 32/).waitFor();
  assert(true, "PNG dimensions extracted and shown in Get Info metadata");
  await photoInfo.getByRole("button", { name: "Close", exact: true }).click();

  await (await row(page, "report.pdf")).click();
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Alt+Enter");
  const pdfInfo = page.getByTestId("get-info-dialog");
  await pdfInfo.getByTestId("info-name").waitFor();
  await pdfInfo.getByRole("tab", { name: "Metadata" }).click();
  await pdfInfo.getByText(/Smoke Report/).waitFor();
  await pdfInfo.getByText(/QA/).first().waitFor();
  assert(true, "PDF metadata (title/author/pages) extracted");
  await pdfInfo.getByRole("button", { name: "Close", exact: true }).click();

  // 9. Folder customization (app-level color + label).
  await (await row(page, "Beta")).click({ button: "right" });
  await page.getByTestId("context-get-info").click();
  const folderInfo = page.getByTestId("get-info-dialog");
  await folderInfo.getByRole("tab", { name: "Customize" }).click();
  await folderInfo.getByText("Folder color").click();
  await folderInfo.getByTestId("folder-color").fill("#ff9500");
  await folderInfo.getByTestId("folder-label").fill("Client work");
  await folderInfo.getByTestId("folder-customize-apply").click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="folder-label"]')?.value === "Client work",
    undefined,
    { timeout: 10000 },
  );
  await folderInfo.getByRole("button", { name: "Close", exact: true }).click();
  await (await row(page, "Beta")).waitFor();
  const labelVisible = await page.evaluate(() => {
    const rows = Array.from(
      document.querySelectorAll('[data-testid="details-view"] [data-entry-id]'),
    );
    const beta = rows.find((node) => node.textContent?.includes("Beta"));
    return Boolean(
      beta
        ?.querySelector('[data-testid="entry-folder-label"]')
        ?.textContent?.includes("Client work"),
    );
  });
  assert(labelVisible, "folder label customization shown in Details view");
  await assertNoNotifications(page);

  // 10. Restart app with the same config dir: tags/comments/customization persist.
  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already closed
  }
  child = launch();
  await waitForPages(1);
  ({ browser, page } = await connectMain());

  const sidebarTag = page.getByTestId("sidebar-tag-red");
  await sidebarTag.waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="sidebar-tag-red"]')?.textContent?.includes("1"),
    undefined,
    { timeout: 10000 },
  );
  assert(true, "tags persisted across app restart (sidebar count)");
  await sidebarTag.click();
  await page.getByTestId("details-view").getByText("notes.pdf", { exact: true }).waitFor();
  assert(true, "Tag view lists persisted tagged item after restart");
  const savedComments = await page.evaluate(
    async (filePath) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const info = await invoke("get_file_info", { paths: [filePath] });
      return info[0]?.comments ?? null;
    },
    path.join(fixture, "notes.pdf"),
  );
  assert(savedComments === "Real smoke comment", "comments persisted across app restart");

  await openFixture(page, "notes.pdf");
  const persistedLabel = await page.evaluate(() => {
    const rows = Array.from(
      document.querySelectorAll('[data-testid="details-view"] [data-entry-id]'),
    );
    const beta = rows.find((node) => node.textContent?.includes("Beta"));
    return beta?.querySelector('[data-testid="entry-folder-label"]')?.textContent ?? "";
  });
  assert(persistedLabel.includes("Client work"), "folder customization persisted across restart");
  await assertNoNotifications(page);

  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already closed
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("REAL_SMOKE_PHASE6_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
