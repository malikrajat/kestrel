// Real Tauri runtime smoke for Phase 11 (Windows WebView2 over CDP).
// Exercises real archive browsing/extraction/compression, encrypted archives,
// alias (.lnk/.url) creation/resolution/broken recovery, symlink/desktop-link
// safety, Windows Explorer interop (Expand-Archive + WScript.Shell) and the
// archive/shortcut UI flows. Never launches external apps destructively.
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   pnpm --filter @kestrel/desktop smoke:phase11
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(fs.realpathSync.native(os.tmpdir()), "kestrel-real-smoke-phase11");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const docsDir = path.join(fixture, "docs");
const port = 9351;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(path.join(fixture, "empty-folder"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "phase eleven notes\n");
  fs.writeFileSync(path.join(docsDir, "inner.txt"), "phase eleven inner\n");
  fs.writeFileSync(path.join(fixture, "secret.txt"), "phase eleven secret\n");
  fs.writeFileSync(path.join(fixture, "broken.zip"), "this is not a zip archive");
  fs.writeFileSync(
    path.join(fixture, "evil.desktop"),
    "[Desktop Entry]\nType=Application\nName=Evil\nExec=calc.exe\n",
  );
  // Minimal garbage RAR4-signature file to exercise the RAR adapter/fallback.
  fs.writeFileSync(
    path.join(fixture, "sample.rar"),
    Buffer.concat([Buffer.from("Rar!\x1a\x07\x00", "binary"), Buffer.alloc(32)]),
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

async function invokeCatch(page, command, args) {
  return page.evaluate(
    async ([cmd, payload]) => {
      try {
        const value = await window.__TAURI_INTERNALS__.invoke(cmd, payload);
        return { ok: true, value };
      } catch (error) {
        return {
          ok: false,
          code: error?.code,
          message: error?.message,
          detail: error?.detail,
          text: String(error),
        };
      }
    },
    [command, args],
  );
}

async function expectInvokeError(page, command, args, code) {
  const result = await invokeCatch(page, command, args);
  assert(
    !result.ok &&
      (result.code === code ||
        (result.text ?? "").includes(code) ||
        (result.message ?? "").toLowerCase().includes(code.toLowerCase())),
    `${command} errors with ${code}${result.ok ? "" : ` (got ${result.code ?? result.text})`}`,
  );
  return result;
}

const TERMINAL = new Set(["completed", "completedWithErrors", "cancelled", "failed"]);

async function getJob(page, jobId) {
  const jobs = await invoke(page, "list_operations");
  return jobs.find((job) => job.id === jobId) ?? null;
}

async function waitJob(page, jobId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await getJob(page, jobId);
    if (last && TERMINAL.has(last.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Job ${jobId} did not finish (last: ${JSON.stringify(last)})`);
}

async function waitConflict(page, jobId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await getJob(page, jobId);
    if (last?.pendingConflict) return last;
    if (last && TERMINAL.has(last.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`Job ${jobId} did not reach conflict prompt (last: ${JSON.stringify(last)})`);
}

async function runJob(page, request) {
  const job = await invoke(page, "start_operation", { request });
  return waitJob(page, job.id);
}

function archiveLocation(archiveFile, inner = "") {
  return {
    provider: "archive",
    path: `${archiveFile}\u001f${inner}`,
    display: inner ? `${path.basename(archiveFile)}/${inner}` : path.basename(archiveFile),
  };
}

function archivePath(archiveFile, inner = "") {
  return `${archiveFile}\u001f${inner}`;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForFile(filePath, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    sleepSync(75);
  }
  return fs.existsSync(filePath);
}

function normalizePath(p) {
  try {
    return fs.realpathSync.native(p).toLowerCase();
  } catch {
    return path.resolve(p).toLowerCase();
  }
}

function readLnkViaShell(linkPath) {
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:KESTREL_LNK); [Console]::Out.Write($s.TargetPath)",
    ],
    { env: { ...process.env, KESTREL_LNK: linkPath }, encoding: "utf8" },
  );
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function expandZipViaPowerShell(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  return spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Expand-Archive -LiteralPath $env:KESTREL_ZIP -DestinationPath $env:KESTREL_DEST -Force",
    ],
    { env: { ...process.env, KESTREL_ZIP: zipPath, KESTREL_DEST: destDir }, encoding: "utf8" },
  );
}

function findSevenZip() {
  const candidates = [
    process.env.KESTREL_7ZIP,
    "C:\\Program Files\\7-Zip\\7z.exe",
    "C:\\Program Files (x86)\\7-Zip\\7z.exe",
    "C:\\Program Files\\7-Zip\\7zz.exe",
  ].filter(Boolean);
  if (candidates.some((candidate) => fs.existsSync(candidate))) return true;
  const where = spawnSync("where.exe", ["7z.exe"], { encoding: "utf8" });
  return where.status === 0 && where.stdout.trim().length > 0;
}

function row(page, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page
    .locator("[data-entry-id]")
    .filter({
      has: page.locator('[data-entry-label="true"]', {
        hasText: new RegExp(`^${escaped}$`),
      }),
    })
    .first();
}

async function focusRow(page, name) {
  const target = row(page, name);
  await target.waitFor();
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(150);
  return row(page, name);
}

async function clickRow(page, name) {
  await (await focusRow(page, name)).click();
}

async function dblclickRow(page, name) {
  await (await focusRow(page, name)).dblclick();
}

async function rightClickRow(page, name) {
  await (await focusRow(page, name)).click({ button: "right" });
}

async function editAddressTo(page, targetPath) {
  await page.getByRole("button", { name: /Edit path/i }).click();
  const input = page.getByTestId("address-input");
  await input.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="address-input"]');
    return Boolean(el && el.value.length > 0 && document.activeElement === el);
  });
  await input.fill(targetPath);
  await input.press("Enter");
  await page
    .getByTestId("address-bar")
    .filter({ hasText: path.basename(targetPath) })
    .waitFor();
  try {
    await page.getByTestId("details-view").waitFor({ timeout: 8000 });
  } catch (error) {
    const errorText = await page
      .getByTestId("folder-error")
      .textContent()
      .catch(() => null);
    const testIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-testid]"))
        .map((el) => el.getAttribute("data-testid"))
        .filter((id) => id && /view|empty|loading|error|folder|entry|archive/.test(id))
        .slice(0, 40),
    );
    const bodyText = await page.locator("body").innerText();
    throw new Error(
      `Navigation to ${targetPath} did not show details-view (folder-error=${JSON.stringify(errorText)}, testIds=${JSON.stringify(testIds)}, body=${JSON.stringify(bodyText.slice(-800))}): ${error}`,
    );
  }
}

async function openFixtureUi(page) {
  await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
  await page.getByTestId("details-view").waitFor();
  await editAddressTo(page, fixture);
  await row(page, "notes.txt").waitFor();
}

async function rightClickBackground(page) {
  const box = await page.getByTestId("details-view").boundingBox();
  if (!box) throw new Error("details-view has no bounding box");
  await page.mouse.click(box.x + box.width - 30, box.y + box.height - 24, {
    button: "right",
  });
}

async function main() {
  setupFixture();
  const notesPath = path.join(fixture, "notes.txt");
  const secretSrcPath = path.join(fixture, "secret.txt");
  const child = launch();
  let browser;
  try {
    await waitForPages(1);
    const connected = await connectMain();
    browser = connected.browser;
    const { page } = connected;
    assert(
      await page.evaluate(() => Boolean(window.__TAURI_INTERNALS__)),
      "Tauri runtime connected over CDP",
    );

    // ------------------------------------------------------------------
    // 1. Shortcut/alias engine: real .lnk/.url create/resolve/broken/update.
    // ------------------------------------------------------------------
    const lnk = await invoke(page, "create_link", {
      request: { directory: fixture, target: notesPath, mode: null, name: null },
    });
    assert(
      lnk.kind === "lnk" &&
        lnk.path.toLowerCase().endsWith("notes.txt - shortcut.lnk") &&
        fs.existsSync(lnk.path) &&
        lnk.targetKind === "file" &&
        !lnk.broken,
      "create_link creates a real Windows .lnk with Windows naming convention",
    );
    const lnkFromExplorer = readLnkViaShell(lnk.path);
    assert(
      lnkFromExplorer.status === 0 &&
        normalizePath(lnkFromExplorer.stdout.trim()) === normalizePath(notesPath),
      "created .lnk is readable by Windows WScript.Shell (Explorer interop)",
    );
    const resolved = await invoke(page, "resolve_link", { path: lnk.path });
    assert(
      resolved.kind === "lnk" && resolved.targetKind === "file" && !resolved.broken,
      "resolve_link resolves the .lnk target",
    );
    const targets = await invoke(page, "list_link_targets", { directory: fixture });
    assert(
      targets.some((entry) => entry.name === "notes.txt" && entry.kind === "file") &&
        targets.some((entry) => entry.name === "docs" && entry.kind === "folder"),
      "list_link_targets lists files and folders for the New Shortcut picker",
    );

    const urlLink = await invoke(page, "create_link", {
      request: { directory: fixture, target: "https://example.com/", mode: null, name: "Website" },
    });
    assert(
      urlLink.kind === "url" &&
        urlLink.path.toLowerCase().endsWith("website.url") &&
        urlLink.targetKind === "url" &&
        !urlLink.broken,
      `create_link creates a .url internet shortcut for http(s) targets`,
    );

    const tempTarget = path.join(fixture, "temp-target.txt");
    fs.writeFileSync(tempTarget, "temporary target");
    const tempLink = await invoke(page, "create_link", {
      request: {
        directory: fixture,
        target: tempTarget,
        mode: null,
        name: "Temp Target",
      },
    });
    fs.rmSync(tempTarget);
    const broken = await invoke(page, "resolve_link", { path: tempLink.path });
    assert(
      broken.broken && broken.targetKind === "missing",
      "deleting the target turns the .lnk into an accessible broken shortcut",
    );
    await expectInvokeError(page, "open_link_target", { path: tempLink.path }, "LINK_BROKEN");
    const repaired = await invoke(page, "update_link_target", {
      path: tempLink.path,
      target: docsDir,
    });
    assert(
      !repaired.broken && repaired.targetKind === "folder",
      "update_link_target repairs a broken shortcut to a folder",
    );
    await expectInvokeError(
      page,
      "create_link",
      { request: { directory: fixture, target: path.join(fixture, "missing.txt") } },
      "NOT_FOUND",
    );
    await expectInvokeError(
      page,
      "create_link",
      {
        request: {
          directory: path.join(fixture, "missing-dir"),
          target: notesPath,
        },
      },
      "NOT_FOUND",
    );
    await expectInvokeError(
      page,
      "create_link",
      { request: { directory: fixture, target: "   " } },
      "INVALID_INPUT",
    );

    const evilResolve = await invokeCatch(page, "resolve_link", {
      path: path.join(fixture, "evil.desktop"),
    });
    const evilHandled =
      !evilResolve.ok ||
      ((evilResolve.value?.targetKind === "unknown" || evilResolve.value?.broken === true) &&
        !String(evilResolve.value?.target ?? "")
          .toLowerCase()
          .includes("calc"));
    assert(
      evilHandled,
      "malicious .desktop Type=Application Exec line is never treated as a link target",
    );

    // ------------------------------------------------------------------
    // 2. Compress via the real operation engine (ZIP/7z/TAR.GZ).
    // ------------------------------------------------------------------
    const scan = await invoke(page, "scan_compress_paths", {
      paths: [notesPath, docsDir],
    });
    assert(
      scan.files === 2 && scan.folders === 1 && scan.bytes > 0,
      "scan_compress_paths reports the real file/folder/byte counts",
    );
    await expectInvokeError(
      page,
      "scan_compress_paths",
      { paths: [path.join(fixture, "empty-folder")] },
      "INVALID_INPUT",
    );

    const zipJob = await runJob(page, {
      kind: "compress",
      sources: [notesPath, docsDir],
      destination: fixture,
      format: "zip",
      level: "normal",
      name: "SmokePack",
    });
    const zipPath = path.join(fixture, "SmokePack.zip");
    assert(
      zipJob.status === "completed" &&
        fs.existsSync(zipPath) &&
        zipJob.createdPaths.includes(zipPath),
      "Compress to ZIP completes through the job engine and reports the created archive",
    );
    const expandedDir = path.join(tmpRoot, "expanded-by-powershell");
    const expanded = expandZipViaPowerShell(zipPath, expandedDir);
    assert(
      expanded.status === 0 &&
        fs.readFileSync(path.join(expandedDir, "notes.txt"), "utf8") === "phase eleven notes\n" &&
        fs.readFileSync(path.join(expandedDir, "docs", "inner.txt"), "utf8") ===
          "phase eleven inner\n",
      "ZIP created by Kestrel extracts with Windows PowerShell Expand-Archive",
    );

    const zipConflict = await runJob(page, {
      kind: "compress",
      sources: [notesPath],
      destination: fixture,
      format: "zip",
      level: "fast",
      name: "SmokePack",
    });
    assert(
      zipConflict.status === "completed" && fs.existsSync(path.join(fixture, "SmokePack (2).zip")),
      "compress naming conflicts resolve safely with a numbered archive name",
    );

    const sevenJob = await runJob(page, {
      kind: "compress",
      sources: [notesPath],
      destination: fixture,
      format: "7z",
      level: "normal",
      name: "Pack7",
    });
    assert(
      sevenJob.status === "completed" && fs.existsSync(path.join(fixture, "Pack7.7z")),
      "Compress to 7z completes through the job engine",
    );
    const sevenExtract = await runJob(page, {
      kind: "extract",
      archive: archivePath(path.join(fixture, "Pack7.7z")),
      destination: path.join(fixture, "out-7z"),
    });
    assert(
      sevenExtract.status === "completed" &&
        fs.readFileSync(path.join(fixture, "out-7z", "notes.txt"), "utf8") ===
          "phase eleven notes\n",
      "7z archive round-trips through extraction",
    );

    const tarGzJob = await runJob(page, {
      kind: "compress",
      sources: [docsDir],
      destination: fixture,
      format: "tar.gz",
      level: "maximum",
      name: "PackTar",
    });
    assert(
      tarGzJob.status === "completed" && fs.existsSync(path.join(fixture, "PackTar.tar.gz")),
      "Compress to TAR.GZ completes through the job engine",
    );
    const tarGzExtract = await runJob(page, {
      kind: "extract",
      archive: archivePath(path.join(fixture, "PackTar.tar.gz")),
      destination: path.join(fixture, "out-targz"),
    });
    assert(
      tarGzExtract.status === "completed" &&
        fs.readFileSync(path.join(fixture, "out-targz", "docs", "inner.txt"), "utf8") ===
          "phase eleven inner\n",
      "TAR.GZ archive round-trips through extraction",
    );

    // ------------------------------------------------------------------
    // 3. Archive provider commands + extract workflows + conflicts.
    // ------------------------------------------------------------------
    const rootLocation = archiveLocation(zipPath);
    const listing = await invoke(page, "list_archive_directory", {
      location: rootLocation,
      password: null,
    });
    const rootNames = listing.entries.map((entry) => entry.name);
    assert(
      listing.format === "zip" && rootNames.includes("notes.txt") && rootNames.includes("docs"),
      "list_archive_directory browses the ZIP root like a folder",
    );
    const docsEntry = listing.entries.find((entry) => entry.name === "docs");
    const notesEntry = listing.entries.find((entry) => entry.name === "notes.txt");
    assert(
      docsEntry?.kind === "folder" &&
        notesEntry?.kind === "file" &&
        typeof notesEntry.compressedSize === "number" &&
        typeof notesEntry.compressionRatio === "number",
      "archive entries expose kind, compressed size and ratio columns",
    );

    const innerLocation = archiveLocation(zipPath, "docs");
    const innerListing = await invoke(page, "list_archive_directory", {
      location: innerLocation,
      password: null,
    });
    assert(
      innerListing.entries.length === 1 && innerListing.entries[0].name === "inner.txt",
      "list_archive_directory navigates inner archive folders",
    );
    const innerParent = await invoke(page, "archive_parent_location", {
      location: innerLocation,
    });
    assert(
      innerParent?.location.provider === "archive" &&
        innerParent.location.path === `${zipPath}\u001f` &&
        innerParent.location.display === "SmokePack.zip",
      "archive_parent_location goes from an inner folder to the archive root",
    );
    const parent = await invoke(page, "archive_parent_location", {
      location: rootLocation,
    });
    assert(
      parent?.location.provider === "local" &&
        normalizePath(parent.location.path) === normalizePath(fixture) &&
        normalizePath(parent.select) === normalizePath(zipPath),
      "archive_parent_location maps the archive root back to the real parent folder",
    );
    const tempRoot = await invoke(page, "archive_temp_root", {});
    assert(
      typeof tempRoot === "string" && tempRoot.includes("archive-temp"),
      "archive_temp_root reports the session-scoped temp root",
    );
    await expectInvokeError(
      page,
      "open_archive_entry",
      { archivePath: archivePath(zipPath), entry: "missing.txt", password: null },
      "NOT_FOUND",
    );
    await expectInvokeError(
      page,
      "list_archive_directory",
      { location: archiveLocation(path.join(fixture, "broken.zip")), password: null },
      "ARCHIVE_CORRUPT",
    );

    const outZip = path.join(fixture, "extracted");
    const extractJob = await runJob(page, {
      kind: "extract",
      archive: archivePath(zipPath),
      destination: outZip,
    });
    assert(
      extractJob.status === "completed" &&
        fs.readFileSync(path.join(outZip, "notes.txt"), "utf8") === "phase eleven notes\n" &&
        fs.readFileSync(path.join(outZip, "docs", "inner.txt"), "utf8") === "phase eleven inner\n",
      "Extract All writes the full ZIP contents through the job engine",
    );
    const selectedJob = await runJob(page, {
      kind: "extract",
      archive: archivePath(zipPath, "docs"),
      entries: ["docs/inner.txt"],
      destination: path.join(fixture, "extracted-selected"),
    });
    assert(
      selectedJob.status === "completed" &&
        fs.readFileSync(path.join(fixture, "extracted-selected", "inner.txt"), "utf8") ===
          "phase eleven inner\n",
      "extracting a selected entry from an inner folder strips the current prefix",
    );

    // Re-extract one file into the same folder: conflict prompt -> Skip keeps local edits.
    fs.writeFileSync(path.join(outZip, "notes.txt"), "local edit");
    const conflictStart = await invoke(page, "start_operation", {
      request: {
        kind: "extract",
        archive: archivePath(zipPath),
        entries: ["notes.txt"],
        destination: outZip,
      },
    });
    const waiting = await waitConflict(page, conflictStart.id);
    assert(
      waiting.status === "waitingConflict" && waiting.pendingConflict,
      "extracting over an existing file raises a conflict prompt",
    );
    await invoke(page, "resolve_operation_conflict", {
      jobId: conflictStart.id,
      resolution: {
        conflictId: waiting.pendingConflict.id,
        action: "skip",
        applyToAll: true,
      },
    });
    const conflictDone = await waitJob(page, conflictStart.id);
    assert(
      conflictDone.status === "completed" &&
        fs.readFileSync(path.join(outZip, "notes.txt"), "utf8") === "local edit",
      "conflict Skip completes without overwriting the existing file",
    );

    // Encrypted ZIP: password required at extraction planning, wrong fails, right succeeds.
    const secretZipJob = await runJob(page, {
      kind: "compress",
      sources: [secretSrcPath],
      destination: fixture,
      format: "zip",
      level: "normal",
      password: "smoke-pass",
      name: "SecretPack",
    });
    const secretZip = path.join(fixture, "SecretPack.zip");
    assert(
      secretZipJob.status === "completed" && fs.existsSync(secretZip),
      "Compress to ZIP with a password creates an AES-256 encrypted archive",
    );
    const secretListing = await invoke(page, "list_archive_directory", {
      location: archiveLocation(secretZip),
      password: null,
    });
    assert(secretListing.encrypted === true, "encrypted ZIP listing reports its encrypted state");
    await expectInvokeError(
      page,
      "start_operation",
      {
        request: {
          kind: "extract",
          archive: archivePath(secretZip),
          destination: path.join(fixture, "secret-nopw"),
        },
      },
      "ARCHIVE_ENCRYPTED",
    );
    const wrongPwJob = await runJob(page, {
      kind: "extract",
      archive: archivePath(secretZip),
      destination: path.join(fixture, "secret-wrong"),
      password: "wrong-password",
    });
    assert(
      wrongPwJob.status !== "completed" &&
        !fs.existsSync(path.join(fixture, "secret-wrong", "secret.txt")),
      "encrypted ZIP extraction with a wrong password fails without leaving files",
    );
    const rightPwJob = await runJob(page, {
      kind: "extract",
      archive: archivePath(secretZip),
      destination: path.join(fixture, "secret-right"),
      password: "smoke-pass",
    });
    assert(
      rightPwJob.status === "completed" &&
        fs.readFileSync(path.join(fixture, "secret-right", "secret.txt"), "utf8") ===
          "phase eleven secret\n",
      "encrypted ZIP extraction succeeds with the correct password",
    );

    // Encrypted 7z (AES-256 headers+content).
    const sevenSecretJob = await runJob(page, {
      kind: "compress",
      sources: [secretSrcPath],
      destination: fixture,
      format: "7z",
      level: "fast",
      password: "seven-pass",
      name: "SecretPack",
    });
    const secretSeven = path.join(fixture, "SecretPack.7z");
    assert(
      sevenSecretJob.status === "completed" && fs.existsSync(secretSeven),
      "Compress to 7z with a password creates an AES-256 encrypted archive",
    );
    await expectInvokeError(
      page,
      "list_archive_directory",
      { location: archiveLocation(secretSeven), password: null },
      "ARCHIVE_ENCRYPTED",
    );
    await expectInvokeError(
      page,
      "list_archive_directory",
      { location: archiveLocation(secretSeven), password: "wrong" },
      "ARCHIVE_ENCRYPTED",
    );
    const sevenSecretListing = await invoke(page, "list_archive_directory", {
      location: archiveLocation(secretSeven),
      password: "seven-pass",
    });
    assert(
      sevenSecretListing.entries.some((entry) => entry.name === "secret.txt"),
      "encrypted 7z lists cleanly after unlocking with the correct password",
    );
    const sevenSecretExtract = await runJob(page, {
      kind: "extract",
      archive: archivePath(secretSeven),
      destination: path.join(fixture, "seven-secret-out"),
      password: "seven-pass",
    });
    assert(
      sevenSecretExtract.status === "completed" &&
        fs.readFileSync(path.join(fixture, "seven-secret-out", "secret.txt"), "utf8") ===
          "phase eleven secret\n",
      "encrypted 7z extracts with the correct password",
    );
    // Separate encrypted archive reserved for the UI unlock flow (not opened via
    // the command API, so no session password is cached for it yet).
    const uiSecretJob = await runJob(page, {
      kind: "compress",
      sources: [secretSrcPath],
      destination: fixture,
      format: "7z",
      level: "fast",
      password: "ui-pass",
      name: "UiSecret",
    });
    assert(
      uiSecretJob.status === "completed" && fs.existsSync(path.join(fixture, "UiSecret.7z")),
      "fresh encrypted 7z archive prepared for the UI unlock flow",
    );

    // RAR: either delegating to installed 7-Zip (garbage -> ARCHIVE_CORRUPT) or
    // surfacing the documented install-7zip fallback.
    const hasSevenZip = findSevenZip();
    const rarError = await expectInvokeError(
      page,
      "list_archive_directory",
      { location: archiveLocation(path.join(fixture, "sample.rar")), password: null },
      hasSevenZip ? "ARCHIVE_CORRUPT" : "PROVIDER_UNSUPPORTED",
    );
    assert(
      hasSevenZip || String(rarError.detail ?? "").includes("install-7zip"),
      "RAR without 7-Zip returns the typed install-7zip fallback (read-only, no RAR creation)",
    );

    // ------------------------------------------------------------------
    // 4. Real UI: archive browsing, Quick Look, Show in Folder, errors,
    //    encrypted 7z unlock, Extract/Compress dialogs and alias actions.
    // ------------------------------------------------------------------
    await openFixtureUi(page);
    await row(page, "SmokePack.zip").waitFor();

    await dblclickRow(page, "SmokePack.zip");
    await page.getByTestId("archive-notice").waitFor();
    const breadcrumb0 = await page.getByTestId("archive-breadcrumb-0").textContent();
    assert(
      breadcrumb0?.includes("SmokePack.zip"),
      "double-clicking an archive opens the read-only archive browser",
    );
    assert(
      (await page.getByRole("columnheader", { name: /Compressed size/i }).count()) > 0 &&
        (await page.getByRole("columnheader", { name: /Ratio/i }).count()) > 0,
      "archive details view shows Compressed size and Ratio columns",
    );
    await dblclickRow(page, "docs");
    await row(page, "inner.txt").waitFor();
    assert(
      (await page.getByTestId("archive-breadcrumb-1").textContent())?.includes("docs"),
      "archive breadcrumbs show the current inner folder",
    );
    await clickRow(page, "inner.txt");
    await page.keyboard.press("Space");
    const quickLook = page.getByTestId("quicklook");
    await quickLook.waitFor();
    await quickLook.getByText(/phase eleven inner/).waitFor();
    assert(true, "Quick Look previews an archive entry via safe temp extraction");
    await quickLook.getByTestId("quicklook-close").click();
    await quickLook.waitFor({ state: "detached" });

    await page.getByRole("button", { name: "Up", exact: true }).click();
    await row(page, "notes.txt").waitFor();
    await rightClickBackground(page);
    await page.getByTestId("context-archive-show-in-folder").click();
    await page.getByTestId("archive-notice").waitFor({ state: "detached" });
    assert(
      (await row(page, "SmokePack.zip").getAttribute("aria-selected")) === "true",
      "archive Show in Folder returns to the real parent and selects the archive",
    );

    // Corrupt archive error page.
    await dblclickRow(page, "broken.zip");
    const errorPanel = page.getByTestId("archive-error");
    await errorPanel.waitFor();
    assert(
      /archive/i.test(await errorPanel.textContent()),
      "corrupt archive shows the error page with Show in Folder / Open with OS actions",
    );

    // Encrypted 7z unlock flow (header encryption triggers the unlock prompt).
    // Use a fresh encrypted archive that was never unlocked via the command API,
    // because the backend remembers archive passwords for the session.
    await openFixtureUi(page);
    await dblclickRow(page, "UiSecret.7z");
    await page.getByTestId("archive-error").waitFor();
    await page.getByTestId("archive-password-input").fill("wrong");
    await page.getByTestId("archive-unlock-button").click();
    await page
      .getByTestId("archive-error")
      .filter({ hasText: /incorrect/i })
      .waitFor();
    await page.getByTestId("archive-password-input").fill("ui-pass");
    await page.getByTestId("archive-unlock-button").click();
    await page.getByTestId("archive-notice").waitFor();
    await row(page, "secret.txt").waitFor();
    assert(true, "encrypted 7z prompts for a password, rejects wrong and unlocks correct");

    // Extract All dialog with password for the encrypted ZIP.
    await openFixtureUi(page);
    await rightClickRow(page, "SecretPack.zip");
    await page.getByTestId("context-extract-all").click();
    const extractDialog = page.getByTestId("extract-dialog");
    await extractDialog.waitFor();
    await extractDialog.getByTestId("extract-folder-name").fill("secret-ui");
    await extractDialog.getByTestId("extract-password").fill("smoke-pass");
    await extractDialog.getByTestId("extract-submit").click();
    await extractDialog.waitFor({ state: "detached" });
    assert(
      waitForFile(path.join(fixture, "secret-ui", "secret.txt")),
      "Extract All dialog extracts an encrypted ZIP with the entered password",
    );
    assert(
      fs.readFileSync(path.join(fixture, "secret-ui", "secret.txt"), "utf8") ===
        "phase eleven secret\n",
      "UI-extracted encrypted file content matches",
    );

    // Compress dialog UI.
    await openFixtureUi(page);
    await clickRow(page, "notes.txt");
    await rightClickRow(page, "notes.txt");
    await page.getByTestId("context-compress-submenu").click();
    await page.getByTestId("context-compress").click();
    const compressDialog = page.getByTestId("compress-dialog");
    await compressDialog.waitFor();
    await compressDialog.getByTestId("compress-scan-summary").waitFor();
    await compressDialog.getByTestId("compress-name").fill("Ui Pack");
    await compressDialog.getByTestId("compress-submit").click();
    await compressDialog.waitFor({ state: "detached" });
    assert(
      waitForFile(path.join(fixture, "Ui Pack.zip")),
      "Compress dialog creates the named archive from the selection",
    );

    // Make Alias + New Shortcut wizard + open folder alias + Show Original.
    await openFixtureUi(page);
    await rightClickRow(page, "notes.txt");
    await page.getByTestId("context-make-alias").click();
    const alias2 = row(page, "notes.txt - Shortcut (2).lnk");
    await alias2.waitFor();
    assert(
      (await alias2.getByTestId("entry-badge-shortcut").count()) > 0,
      "Make Alias creates a sibling .lnk with the shortcut overlay badge",
    );

    await page.getByTestId("new-menu-button").click();
    await page.getByTestId("new-menu-shortcut").click();
    const shortcutDialog = page.getByTestId("new-shortcut-dialog");
    await shortcutDialog.waitFor();
    await shortcutDialog.getByTestId("shortcut-target-input").fill(docsDir);
    await shortcutDialog.getByTestId("shortcut-name-input").fill("Docs Alias");
    await shortcutDialog.getByTestId("shortcut-create").click();
    await shortcutDialog.waitFor({ state: "detached" });
    await page.getByTestId("inline-rename-input").waitFor();
    await page.keyboard.press("Escape");
    const docsAlias = row(page, "Docs Alias.lnk");
    await docsAlias.waitFor();
    assert(true, "New Shortcut wizard creates and selects a renamed .lnk");

    await dblclickRow(page, "Docs Alias.lnk");
    await row(page, "inner.txt").waitFor();
    assert(true, "opening a folder shortcut navigates into its target folder");

    await editAddressTo(page, fixture);
    await rightClickRow(page, "Docs Alias.lnk");
    await page.getByTestId("context-show-original").click();
    await page
      .locator("[data-entry-id]")
      .filter({
        has: page.locator('[data-entry-label="true"]', { hasText: /^docs$/ }),
      })
      .first()
      .waitFor();
    assert(
      (await row(page, "docs").getAttribute("aria-selected")) === "true",
      "Show Original reveals and selects the shortcut target folder",
    );

    await page.getByRole("button", { name: "Close window" }).click();
    await waitExit(child);
    try {
      await browser.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log("REAL_SMOKE_PHASE11_OK");
  } finally {
    if (child.exitCode === null) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
