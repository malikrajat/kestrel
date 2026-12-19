// Real Tauri runtime smoke for Phase 7 (Windows WebView2 over CDP).
// Exercises real Rust preview handlers (text, Markdown, HTML, CSV, JSON, PDF,
// ZIP, DOCX, folder, image), Quick Look keyboard flow, preview/details panes,
// Quick Actions rotate/save-copy/undo on disk, and cache management/clear.
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol --offline
//   pnpm --filter @kestrel/desktop smoke:phase7
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase7");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = 9344;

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

/** Minimal STORE-only ZIP writer (enough for archive/DOCX preview fixtures). */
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
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  fs.writeFileSync(filePath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

function buildSimplePdf() {
  const stream = "BT /F1 20 Tf 40 120 Td (Hello PDF preview) Tj ET";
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
  fs.mkdirSync(path.join(fixture, "Album"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "Phase seven notes\nSecond line for preview");
  fs.writeFileSync(
    path.join(fixture, "plan.md"),
    '# Weekly plan\n\n- item one\n\n**Bold** and `code`\n\n<script>alert("blocked")</script>\n\n![Remote](https://evil.example/x.png)\n\n[Safe](https://rajatmalik.dev)\n\n[Danger](javascript:alert(1))\n',
  );
  fs.writeFileSync(
    path.join(fixture, "page.html"),
    '<h1>Static HTML</h1><script>alert("blocked")</script><p onclick="steal()">Body text</p><img src="https://evil.example/track.png"><a href="javascript:alert(1)">bad</a>',
  );
  fs.writeFileSync(
    path.join(fixture, "data.csv"),
    "name,role,score\nAda,Engineer,98\nGrace,Admiral,97\n",
  );
  fs.writeFileSync(
    path.join(fixture, "data.json"),
    JSON.stringify({ app: "kestrel", phase: 7, nested: { ok: true } }),
  );
  fs.writeFileSync(path.join(fixture, "report.pdf"), buildSimplePdf());
  writeZip(path.join(fixture, "archive.zip"), [
    ["inside.txt", "zipped contents"],
    ["docs/", ""],
    ["docs/guide.md", "# Guide"],
  ]);
  writeZip(path.join(fixture, "report.docx"), [
    [
      "[Content_Types].xml",
      '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      "word/document.xml",
      "<w:document><w:body><w:p><w:r><w:t>Smoke document text</w:t></w:r></w:p></w:body></w:document>",
    ],
  ]);
  const iconSource = path.join(repo, "apps", "desktop", "src-tauri", "icons", "128x128.png");
  fs.copyFileSync(iconSource, path.join(fixture, "photo.png"));
  fs.copyFileSync(iconSource, path.join(fixture, "Album", "cover.png"));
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
  await page.getByRole("button", { name: /Edit path/i }).click();
  const input = page.getByTestId("address-input");
  await input.waitFor();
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

async function openQuickLook(page, name) {
  await (await row(page, name)).click();
  const details = page.getByTestId("details-view");
  await details.focus();
  await page.keyboard.press("Space");
  await page.getByTestId("quicklook").waitFor();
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
  setupFixture();
  const child = launch();
  await waitForPages(1);
  const { page } = await connectMain();
  await openFixture(page);
  console.log("STEP openFixture done");

  // 1. Preview + Details panes follow selection and handle folder/multi-selection.
  await page.getByRole("button", { name: /Toggle Preview pane/i }).click();
  await page.getByRole("button", { name: /Toggle Details pane/i }).click();
  await page.getByTestId("preview-pane").waitFor();
  await page.getByTestId("details-pane").waitFor();
  await (await row(page, "notes.txt")).click();
  await page
    .getByTestId("preview-pane")
    .getByTestId("preview-text-wrap")
    .filter({ hasText: "Phase seven notes" })
    .waitFor();
  await page.getByTestId("details-name").filter({ hasText: "notes.txt" }).waitFor();
  assert(true, "Preview and Details panes render real text file");

  await (await row(page, "photo.png")).click();
  await page.getByTestId("preview-pane").getByTestId("preview-image").waitFor();
  assert(true, "Preview pane renders real PNG image");

  await (await row(page, "notes.txt")).click();
  await (await row(page, "photo.png")).click({ modifiers: ["Control"] });
  await page.getByTestId("preview-multi-summary").waitFor();
  await page.getByTestId("details-multi-summary").waitFor();
  assert(true, "Multi-selection pane summaries render");

  await (await row(page, "Album")).click();
  await page.getByTestId("preview-folder").waitFor();
  const sizeBefore = await page.getByTestId("details-folder-size").textContent();
  await page.getByTestId("details-calculate-size").click();
  await page.waitForFunction(
    (before) =>
      document.querySelector('[data-testid="details-folder-size"]')?.textContent !== before,
    sizeBefore,
  );
  assert(true, "Folder preview and recursive folder size calculation work");
  await assertNoNotifications(page);

  // 2. Quick Look keyboard flow on real files.
  await (await row(page, "notes.txt")).click();
  await page.getByTestId("details-view").focus();
  await page.keyboard.press("Space");
  const ql = page.getByTestId("quicklook");
  await ql.waitFor();
  await ql.getByTestId("preview-text-wrap").filter({ hasText: "Phase seven notes" }).waitFor();
  assert(true, "Space opens Quick Look for text");
  await page.keyboard.press("Alt+Shift+Space");
  await page.getByTestId("quicklook").and(page.locator('[data-fullscreen="true"]')).waitFor();
  assert(true, "Alt+Shift+Space enters Quick Look full screen");
  await page.keyboard.press("Alt+Shift+Space");
  await page.getByTestId("quicklook").and(page.locator('[data-fullscreen="false"]')).waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("quicklook").waitFor({ state: "detached" });
  const focused = await page.evaluate(
    () => document.activeElement?.getAttribute("data-testid") ?? "",
  );
  assert(focused === "details-view", "Esc closes Quick Look and restores focus");

  // 3. Markdown/HTML sanitized previews.
  await openQuickLook(page, "plan.md");
  const markdown = ql.getByTestId("preview-markdown");
  await markdown.filter({ hasText: "Weekly plan" }).waitFor();
  const mdInfo = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="preview-markdown"]');
    return {
      scripts: root?.querySelectorAll("script").length ?? -1,
      images: root?.querySelectorAll("img").length ?? -1,
      html: root?.innerHTML ?? "",
    };
  });
  assert(
    mdInfo.scripts === 0 &&
      mdInfo.images === 0 &&
      !mdInfo.html.includes("evil.example") &&
      !mdInfo.html.includes("javascript:"),
    "Markdown sanitizes raw HTML, scripts, remote images and javascript: links",
  );
  await page.keyboard.press("Escape");

  await openQuickLook(page, "page.html");
  const iframe = ql.getByTestId("preview-html");
  await iframe.waitFor();
  const htmlInfo = await iframe.evaluate((element) => ({
    sandbox: element.getAttribute("sandbox"),
    srcdoc: element.getAttribute("srcdoc") ?? "",
  }));
  assert(
    htmlInfo.sandbox === "" &&
      htmlInfo.srcdoc.includes("Content-Security-Policy") &&
      htmlInfo.srcdoc.includes("default-src 'none'") &&
      !htmlInfo.srcdoc.includes("alert(") &&
      !htmlInfo.srcdoc.includes("evil.example"),
    "HTML preview runs in a sandboxed iframe with strict CSP and sanitized markup",
  );
  await page.keyboard.press("Escape");

  // 4. CSV, JSON, archive, Office and PDF previews.
  await openQuickLook(page, "data.csv");
  await ql.getByTestId("preview-csv").filter({ hasText: "Ada" }).waitFor();
  await page.keyboard.press("Escape");
  await openQuickLook(page, "data.json");
  await ql.getByTestId("preview-structured").filter({ hasText: '"phase": 7' }).waitFor();
  await page.keyboard.press("Escape");
  await openQuickLook(page, "archive.zip");
  await ql.getByTestId("preview-archive").filter({ hasText: "inside.txt" }).waitFor();
  await page.keyboard.press("Escape");
  await openQuickLook(page, "report.docx");
  await ql.getByTestId("preview-office").filter({ hasText: "Smoke document text" }).waitFor();
  await page.keyboard.press("Escape");
  assert(true, "CSV, JSON, ZIP and DOCX previews render real files");

  await openQuickLook(page, "report.pdf");
  await ql.getByTestId("preview-pdf").waitFor();
  await ql.getByTestId("pdf-canvas").waitFor();
  await ql.getByTestId("pdf-text-layer").filter({ hasText: "Hello PDF preview" }).waitFor();
  await ql.getByTestId("pdf-search").fill("Hello");
  await ql.getByTestId("pdf-search").press("Enter");
  await ql.getByTestId("pdf-search-status").filter({ hasText: /match/i }).waitFor();
  assert(true, "Real PDF.js renders canvas/text layer and search in WebView2");
  await page.keyboard.press("Escape");

  // 5. Quick Actions: rotate in place, atomic bytes change, save copy, lossless undo.
  const photoPath = path.join(fixture, "photo.png");
  const originalBytes = fs.readFileSync(photoPath);
  await openQuickLook(page, "photo.png");
  await ql.getByTestId("preview-image").waitFor();
  await ql.getByTestId("quicklook-rotate-right").click();
  await ql.getByTestId("quicklook-undo-rotate").and(page.locator(":not([disabled])")).waitFor();
  const rotateDeadline = Date.now() + 10000;
  while (Date.now() < rotateDeadline) {
    if (!fs.readFileSync(photoPath).equals(originalBytes)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const rotatedBytes = fs.readFileSync(photoPath);
  assert(
    rotatedBytes.length > 0 && !rotatedBytes.equals(originalBytes),
    "Rotate Right rewrites the image atomically on disk",
  );
  await ql.getByTestId("quicklook-save-copy").click();
  const copyPath = path.join(fixture, "photo - Rotated.png");
  const deadline = Date.now() + 10000;
  while (!fs.existsSync(copyPath) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert(fs.existsSync(copyPath), "Save a Copy creates a sibling rotated copy");
  await ql.getByTestId("quicklook-undo-rotate").click();
  const undoDeadline = Date.now() + 10000;
  while (Date.now() < undoDeadline) {
    if (fs.readFileSync(photoPath).equals(originalBytes)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert(
    fs.readFileSync(photoPath).equals(originalBytes),
    "Undo Rotation restores the exact original image bytes",
  );
  await page.keyboard.press("Escape");
  await page.getByTestId("quicklook").waitFor({ state: "detached" });

  // Context menu Quick Actions + Gallery rotate/undo.
  await (await row(page, "photo.png")).click({ button: "right" });
  await page.getByTestId("context-quick-actions").click();
  await page.getByTestId("context-rotate-left").click();
  const contextDeadline = Date.now() + 10000;
  while (Date.now() < contextDeadline) {
    if (!fs.readFileSync(photoPath).equals(originalBytes)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert(
    !fs.readFileSync(photoPath).equals(originalBytes),
    "Context menu Quick Actions rotate left in place",
  );
  await page.getByRole("button", { name: /Toggle Preview pane/i }).click();
  await page.getByRole("button", { name: /Toggle Details pane/i }).click();
  await page.getByTestId("view-switcher").click();
  await page.getByRole("menuitem", { name: "Gallery", exact: true }).click();
  await page.getByTestId("gallery-view").waitFor();
  await page
    .getByTestId("gallery-view")
    .locator('[data-testid^="filmstrip-item-"]', { hasText: "photo.png" })
    .first()
    .click();
  await page.getByTestId("gallery-preview").getByTestId("preview-image").waitFor();
  await page.getByTestId("gallery-rotate-right").click();
  await page.getByTestId("gallery-undo-rotate").waitFor();
  assert(true, "Gallery rotates selected image and exposes undo");
  await assertNoNotifications(page);

  // 6. Settings → Preview cache management (real backend disk cache clear).
  const appInfo = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("get_app_info"));
  const cacheRoot = appInfo.paths.cacheDir;
  const previewDir = path.join(cacheRoot, "previews");
  const thumbsDir = path.join(cacheRoot, "thumbnails");
  const previewFilesBefore = fs.existsSync(previewDir) ? fs.readdirSync(previewDir).length : 0;
  assert(previewFilesBefore > 0, `preview disk cache populated (${previewFilesBefore} files)`);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  await dialog.getByTestId("preview-cache-status").waitFor();
  const cacheText = await dialog.getByTestId("preview-cache-total").textContent();
  assert(Boolean(cacheText && /B|KB|MB/.test(cacheText)), `cache size shown (${cacheText})`);
  await dialog.getByTestId("preview-cache-clear").click();
  await dialog.getByTestId("preview-cache-cleared").waitFor();
  const previewFilesAfter = fs.existsSync(previewDir) ? fs.readdirSync(previewDir).length : 0;
  const thumbFilesAfter = fs.existsSync(thumbsDir) ? fs.readdirSync(thumbsDir).length : 0;
  assert(
    previewFilesAfter === 0 && thumbFilesAfter === 0,
    "Clear cache removes preview and thumbnail cache files from disk",
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await assertNoNotifications(page);

  await page.getByRole("button", { name: "Close window" }).click();
  await waitExit(child);
  try {
    await browser.close();
  } catch {
    // already closed
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("REAL_SMOKE_PHASE7_OK");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
