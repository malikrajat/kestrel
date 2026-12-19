// Real Tauri runtime smoke for Phase 8 (Windows WebView2 over CDP).
// Exercises the real Rust search index (crawl, content extraction opt-in,
// tags/comment snapshots, watcher incremental updates), Smart Folders,
// recent searches, Gallery hub (sources/Quick Look/rotate/reveal), Recents and
// index settings (pause/resume/clear/rebuild).
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   pnpm --filter @kestrel/desktop smoke:phase8
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase8");
const configDir = path.join(tmpRoot, "config");
const fixtureHome = path.join(tmpRoot, "home");
const fixture = path.join(fixtureHome, "Documents");
const pictures = path.join(fixtureHome, "Pictures");
const port = 9348;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZip(filePath, entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(filePath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

function buildSimplePdf(text) {
  const stream = `BT /F1 20 Tf 40 120 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return pdf;
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  const appConfigDir = path.join(configDir, "config");
  fs.mkdirSync(appConfigDir, { recursive: true });
  fs.mkdirSync(path.join(fixture, "images"), { recursive: true });
  fs.mkdirSync(path.join(pictures, "album"), { recursive: true });
  fs.mkdirSync(path.join(fixtureHome, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(fixtureHome, ".hidden"), { recursive: true });
  fs.writeFileSync(
    path.join(fixture, "report.txt"),
    "Phase eight smoke report with secret content about budgets and planning.",
  );
  fs.writeFileSync(path.join(fixture, "notes.md"), "# Notes\nPhase eight smoke markdown");
  fs.writeFileSync(path.join(fixture, "plain.txt"), "Nothing matching the special term here");
  fs.writeFileSync(path.join(fixture, "journal.pdf"), buildSimplePdf("Smoke PDF searchable text"));
  writeZip(path.join(fixture, "report.docx"), [
    [
      "word/document.xml",
      "<w:document><w:body><w:p><w:r><w:t>Smoke document text for indexing</w:t></w:r></w:p></w:body></w:document>",
    ],
  ]);
  fs.writeFileSync(path.join(fixtureHome, "node_modules", "ignored.js"), "SMOKEIGNORED");
  fs.writeFileSync(path.join(fixtureHome, ".hidden", "secret.txt"), "hidden content");
  const iconSource = path.join(repo, "apps", "desktop", "src-tauri", "icons", "128x128.png");
  fs.copyFileSync(iconSource, path.join(pictures, "photo.png"));
  fs.copyFileSync(iconSource, path.join(pictures, "album", "beach.png"));
  fs.copyFileSync(iconSource, path.join(fixture, "images", "photo2.png"));
  const settings = {
    schemaVersion: 1,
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
  fs.writeFileSync(path.join(appConfigDir, "settings.json"), JSON.stringify(settings, null, 2));
  // Start on the fixture Documents folder so search defaults to this folder.
  const location = { provider: "local", path: fixture, display: fixture };
  fs.writeFileSync(
    path.join(appConfigDir, "session.json"),
    JSON.stringify({
      windows: {
        main: {
          tabs: [
            {
              location,
              title: "Documents",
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
  // Pre-seed the Gallery source table in index.db so the default Pictures
  // source points at the isolated fixture instead of the real user folder.
  fs.mkdirSync(path.join(configDir, "data"), { recursive: true });
  const indexDb = path.join(configDir, "data", "index.db");
  const picturesKey = pictures.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const python = process.platform === "win32" ? "python" : "python3";
  const seed = spawnSync(
    python,
    [
      "-c",
      [
        "import sqlite3, sys, time",
        "con = sqlite3.connect(sys.argv[1])",
        "con.execute('CREATE TABLE IF NOT EXISTS gallery_sources (path_key TEXT PRIMARY KEY, path TEXT NOT NULL, label TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL)')",
        "con.execute('INSERT OR REPLACE INTO gallery_sources (path_key, path, label, is_default, added_at) VALUES (?, ?, ?, 1, ?)', (sys.argv[2], sys.argv[3], 'Pictures', int(time.time() * 1000)))",
        "con.commit()",
        "con.close()",
      ].join("\n"),
      indexDb,
      picturesKey,
      pictures,
    ],
    { encoding: "utf8" },
  );
  if (seed.status !== 0) {
    throw new Error(`Could not seed gallery source: ${seed.stderr || seed.stdout}`);
  }
}

function launch() {
  const env = {
    ...process.env,
    KESTREL_HOME: configDir,
    KESTREL_DISABLE_TRASH_AUTOPURGE: "1",
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
  };
  const child = spawn(exe, [], { env, stdio: "ignore" });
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
  await page.locator('[data-testid="details-view"], [data-testid="home-hub"]').first().waitFor();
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

async function invoke(page, command, args) {
  return page.evaluate(
    ([cmd, payload]) => window.__TAURI_INTERNALS__.invoke(cmd, payload),
    [command, args],
  );
}

async function waitFor(fn, description, timeoutMs = 20000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for ${description} (last=${String(last)})`);
}

async function runSearch(page, query) {
  const input = page.getByTestId("search-input");
  await input.fill(query);
  await input.press("Enter");
  await page.getByTestId("search-view").waitFor();
}

async function main() {
  setupFixture();
  const child = launch();
  await waitForPages(1);
  const { page, browser } = await connectMain();
  const appInfo = await invoke(page, "get_app_info");
  const indexDbPath = path.join(appInfo.paths.dataDir, "index.db");
  assert(
    await page.evaluate(() => Boolean(window.__TAURI_INTERNALS__)),
    "Tauri runtime connected over CDP",
  );

  // 1. Initial crawl reaches an indexed state and creates index.db.
  const ready = await waitFor(async () => {
    const status = await invoke(page, "get_index_status");
    const fixtureLocation = status.locations.find(
      (location) =>
        location.path.toLowerCase() === fixtureHome.toLowerCase() ||
        location.path.toLowerCase() === fixture.toLowerCase(),
    );
    if (fixtureLocation?.lastIndexedMs && !status.indexing && status.fileCount >= 10) {
      return status;
    }
    return null;
  }, "initial index crawl");
  assert(fs.existsSync(indexDbPath), `index.db created at ${indexDbPath}`);
  assert(ready.fileCount >= 10, `initial crawl indexed ${ready.fileCount} entries`);
  assert(ready.ftsAvailable, "FTS5 trigram full-text index available");
  assert(!ready.corruptionRecovered, "fresh index database opened cleanly");

  // 2. Indexed search + exclusions + tag snapshot sync.
  await runSearch(page, "report");
  await page.getByTestId("search-result-row").filter({ hasText: "report.txt" }).first().waitFor();
  assert(true, "indexed search finds report.txt through the Rust index");

  await runSearch(page, "SMOKEIGNORED");
  await page.getByTestId("search-no-results").waitFor();
  assert(true, "node_modules exclusion prevents indexing ignored files");

  const reportPath = path.join(fixture, "report.txt");
  await invoke(page, "set_tags", {
    paths: [reportPath],
    addTagIds: ["red"],
    removeTagIds: [],
  });
  await invoke(page, "set_comments", { paths: [reportPath], comments: "Smoke comment" });
  await runSearch(page, "tag:red comment:smoke");
  await page.getByTestId("search-result-row").filter({ hasText: "report.txt" }).first().waitFor();
  assert(true, "tag/comment edits sync into the search index snapshots");

  // Filter chips + Show in Folder + Back.
  await page.getByTestId("search-result-row").filter({ hasText: "report.txt" }).first().click();
  await page.getByTestId("search-show-in-folder").click();
  await page.getByTestId("address-bar").filter({ hasText: "Documents" }).waitFor();
  await page.getByTestId("command-bar").getByRole("button", { name: "Back", exact: true }).click();
  await page.getByTestId("search-view").waitFor();
  assert(true, "Show in Folder reveals the real file and Back restores the search tab");

  // 3. Content indexing is opt-in and extracts real text from PDF/DOCX/TXT.
  await runSearch(page, "content:secret");
  await page.getByTestId("search-no-results").waitFor();
  assert(true, "content search returns nothing while content indexing is off (default)");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  const panel = page.getByTestId("settings-search-panel");
  await panel.getByRole("switch", { name: /Index file contents/i }).click();
  const contentStatus = await waitFor(
    async () => {
      const status = await invoke(page, "get_index_status");
      return status.contentCount >= 3 &&
        !status.indexing &&
        status.locations.every((loc) => loc.lastIndexedMs)
        ? status
        : null;
    },
    "content extraction rebuild",
    30000,
  );
  assert(
    contentStatus.contentCount >= 3,
    `content extraction indexed ${contentStatus.contentCount} files`,
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByTestId("search-input").fill("content:secret");
  await page.getByTestId("search-input").press("Enter");
  await page.getByTestId("search-result-row").filter({ hasText: "report.txt" }).first().waitFor();
  await page.getByTestId("search-snippet").first().waitFor();
  const snippetText = await page.getByTestId("search-snippet").first().textContent();
  assert(
    Boolean(snippetText?.includes("secret")),
    "content search returns matched-content snippet from real extraction",
  );
  await runSearch(page, "content:smoke pdf");
  await page.getByTestId("search-result-row").filter({ hasText: "journal.pdf" }).first().waitFor();
  await runSearch(page, "content:smoke document");
  await page.getByTestId("search-result-row").filter({ hasText: "report.docx" }).first().waitFor();
  assert(true, "PDF and DOCX text extraction are searchable");

  // 4. Smart Folders: save, reopen, edit criteria, live watcher update.
  await runSearch(page, "content:secret");
  await page.getByTestId("search-result-row").filter({ hasText: "report.txt" }).first().waitFor();
  await page.getByTestId("search-save").click();
  const smartDialog = page.getByTestId("smart-folder-dialog");
  await smartDialog.getByTestId("smart-name").fill("Smoke secret docs");
  await smartDialog.getByTestId("smart-save").click();
  await smartDialog.waitFor({ state: "detached" });
  const sidebarSmart = page
    .getByTestId("sidebar")
    .getByTestId(/^sidebar-smart-folder-/)
    .first();
  await sidebarSmart.waitFor();
  await sidebarSmart.click();
  await page.getByTestId("search-heading").filter({ hasText: "Smoke secret docs" }).waitFor();
  await page.getByTestId("search-result-row").filter({ hasText: "report.txt" }).first().waitFor();
  assert(true, "Smart Folder saved from search and reopened with live results");

  await page.getByTestId("search-edit-smart-folder").click();
  const editDialog = page.getByTestId("smart-folder-dialog");
  await editDialog.getByTestId("smart-query").fill("kind:image");
  await editDialog.getByTestId("smart-save").click();
  await editDialog.waitFor({ state: "detached" });
  await page.getByTestId("search-result-row").filter({ hasText: "photo2.png" }).first().waitFor();
  assert(true, "Smart Folder criteria edit re-evaluates results");

  const newShot = path.join(fixture, "images", "new-shot.png");
  fs.copyFileSync(path.join(repo, "apps", "desktop", "src-tauri", "icons", "128x128.png"), newShot);
  await waitFor(
    async () => {
      const rows = await page.getByTestId("search-result-row").allTextContents();
      return rows.some((text) => text.includes("new-shot.png"));
    },
    "smart folder live update after watcher event",
    20000,
  );
  assert(
    true,
    "filesystem watcher incrementally indexed a new image and refreshed the Smart Folder",
  );

  const exported = await invoke(page, "export_smart_folders");
  assert(
    fs.existsSync(exported.path) && exported.count >= 1,
    `Smart Folders exported to ${exported.path}`,
  );

  // 5. Gallery hub: default Pictures source, Quick Look, rotate on disk, Show in Folder.
  await page.getByTestId("sidebar-gallery").click();
  const hub = page.getByTestId("gallery-hub");
  await hub.waitFor();
  await page.getByTestId("gallery-card").filter({ hasText: "beach.png" }).first().waitFor();
  const cards = await page.getByTestId("gallery-card").count();
  assert(cards >= 2, `Gallery hub renders ${cards} media cards from Pictures`);

  const photoCard = page.getByTestId("gallery-card").filter({ hasText: "photo.png" }).first();
  await photoCard.click();
  await page.getByTestId("gallery-rotate-left").waitFor();
  await page.getByTestId("gallery-quicklook").click();
  const quicklook = page.getByTestId("quicklook");
  await quicklook.waitFor();
  await page.getByTestId("quicklook-panel").filter({ hasText: "photo.png" }).waitFor();
  await page.getByTestId("quicklook-close").click();
  await quicklook.waitFor({ state: "detached" });

  const photoFile = path.join(pictures, "photo.png");
  const originalBytes = fs.readFileSync(photoFile);
  await page.getByTestId("gallery-rotate-left").click();
  await waitFor(
    async () => !fs.readFileSync(photoFile).equals(originalBytes),
    "gallery rotate rewrites photo.png",
    15000,
  );
  assert(true, "Gallery Quick Look opens and rotate rewrites the real image on disk");

  await page.getByTestId("gallery-show-in-folder").click();
  await page.getByTestId("details-view").waitFor();
  await page.getByTestId("address-bar").filter({ hasText: "Pictures" }).waitFor();
  await page.getByTestId("status-summary").filter({ hasText: "1 selected" }).waitFor();
  assert(true, "Gallery Show in Folder selects the real photo in its parent folder");

  // Add Documents as a gallery folder and filter by it.
  await page.getByTestId("sidebar-gallery").click();
  await page.getByTestId("gallery-hub").waitFor();
  await page.getByTestId("gallery-manage-toggle").click();
  const manage = page.getByTestId("gallery-manage");
  await manage.getByTestId("gallery-add-path").fill(fixture);
  await manage.getByTestId("gallery-add-button").click();
  await waitFor(async () => {
    const texts = await page.getByTestId("gallery-card").allTextContents();
    return (
      texts.some((text) => text.includes("photo2.png")) &&
      texts.some((text) => text.includes("new-shot.png"))
    );
  }, "gallery added folder items");
  assert(true, "Gallery added folder source shows media from Documents incl. watcher-indexed file");

  // 6. Recent searches + recents clear + privacy switch.
  const recentSearches = await invoke(page, "list_recent_searches");
  assert(recentSearches.length > 0, `recent searches persisted (${recentSearches.length})`);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settingsDialog = page.getByTestId("settings-dialog");
  await settingsDialog.getByRole("button", { name: "Search", exact: true }).click();
  const searchPanel = page.getByTestId("settings-search-panel");
  await searchPanel.getByTestId("settings-clear-recent-searches").click();
  await waitFor(
    async () => (await invoke(page, "list_recent_searches")).length === 0,
    "recent searches cleared",
  );
  await searchPanel.getByTestId("settings-clear-recents").click();
  await waitFor(async () => (await invoke(page, "get_recents")).length === 0, "recents cleared");

  // 7. Index settings: pause/resume, exclusion patterns, clear + rebuild.
  await searchPanel.getByTestId("settings-exclusion-input").fill("*.bak");
  await searchPanel.getByTestId("settings-exclusion-add").click();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('[data-testid="settings-exclusion-chip"]')).some((el) =>
      el.textContent?.includes("*.bak"),
    ),
  );
  await searchPanel.getByTestId("settings-index-pause").click();
  await waitFor(async () => (await invoke(page, "get_index_status")).paused, "index paused");
  await searchPanel.getByTestId("settings-index-pause").click();
  await waitFor(async () => !(await invoke(page, "get_index_status")).paused, "index resumed");

  await searchPanel.getByTestId("settings-index-clear").click();
  await searchPanel.getByTestId("settings-index-clear-confirm").click();
  const cleared = await waitFor(async () => {
    const status = await invoke(page, "get_index_status");
    return status.fileCount === 0 && status.contentCount === 0 ? status : null;
  }, "index cleared including derived content");
  assert(
    cleared.fileCount === 0 && cleared.contentCount === 0,
    "Clear index removes indexed items and derived content",
  );
  const savedAfterClear = await invoke(page, "list_smart_folders");
  assert(savedAfterClear.length >= 1, "Smart Folders survive clearing the index");

  await searchPanel.getByTestId("settings-index-rebuild").click();
  await searchPanel.getByTestId("settings-index-rebuild-confirm").click();
  const rebuilt = await waitFor(
    async () => {
      const status = await invoke(page, "get_index_status");
      return status.fileCount >= 10 && status.contentCount >= 3 && !status.indexing ? status : null;
    },
    "index rebuilt",
    40000,
  );
  assert(
    rebuilt.fileCount >= 10 && rebuilt.contentCount >= 3,
    `Rebuild index restored ${rebuilt.fileCount} items and ${rebuilt.contentCount} content entries`,
  );
  await settingsDialog.getByRole("button", { name: "Close", exact: true }).click();

  // 8. Home v2 sections.
  await page.getByTestId("sidebar").getByRole("button", { name: "Home", exact: true }).click();
  await page.getByTestId("home-hub").waitFor();
  await page.getByTestId("home-tags").waitFor();
  await page.getByTestId("home-storage").waitFor();
  await page.getByTestId("home-index-summary").waitFor();
  assert(true, "Home hub v2 shows Quick Access, tags, storage summary and index status");

  // 9. No routine notifications.
  const notifications = await page.evaluate(
    () =>
      document.querySelectorAll(
        '[aria-label="Notifications"] [role="status"], [aria-label="Notifications"] [role="alert"]',
      ).length,
  );
  assert(notifications === 0, "no routine notification toasts are shown");

  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already closed
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("REAL_SMOKE_PHASE8_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
