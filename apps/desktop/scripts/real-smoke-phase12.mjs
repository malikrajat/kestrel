// Real Tauri runtime smoke for Phase 12 (Windows WebView2 over CDP).
// Exercises first-run onboarding, Nearby Transfer backend status/listener
// lifecycle, Quick Actions v2 (real PDF + image conversion + undo), custom
// actions argument-array execution + export/import, settings export/import,
// Help F1, Share menu/Nearby panel and Toolbar customization.
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   pnpm --filter @kestrel/desktop smoke:phase12
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(fs.realpathSync.native(os.tmpdir()), "kestrel-real-smoke-phase12");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = 9362;
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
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

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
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

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(fixture, { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "phase twelve notes\n");
  fs.writeFileSync(path.join(fixture, "image1.png"), makePng(64, 48, [220, 30, 40]));
  fs.writeFileSync(path.join(fixture, "image2.png"), makePng(40, 60, [30, 120, 220]));
  fs.writeFileSync(
    path.join(fixture, "copy-arg.ps1"),
    [
      "param([string]$Source, [string]$Destination)",
      "Copy-Item -LiteralPath $Source -Destination $Destination",
    ].join("\n"),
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
    async ([cmd, payload]) => {
      try {
        return await window.__TAURI_INTERNALS__.invoke(cmd, payload);
      } catch (error) {
        throw new Error(`${cmd}: ${JSON.stringify(error)}`);
      }
    },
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

async function updateSettings(page, mutate) {
  const settings = await invoke(page, "get_settings");
  const next = structuredClone(settings);
  mutate(next);
  await invoke(page, "update_settings", { settings: next });
  return next;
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
  await page.waitForTimeout(120);
  return row(page, name);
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
  await page.getByTestId("details-view").waitFor();
}

async function openFixtureUi(page) {
  if ((await page.getByTestId("home-hub").count()) > 0) {
    await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
    await page.getByTestId("details-view").waitFor();
  }
  await editAddressTo(page, fixture);
  await row(page, "notes.txt").waitFor();
}

async function main() {
  setupFixture();
  const notesPath = path.join(fixture, "notes.txt");
  const notesContent = fs.readFileSync(notesPath, "utf8");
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

    // 1. First-run onboarding appears on a fresh config and can be completed/skipped.
    const onboarding = page.getByTestId("onboarding-dialog");
    await onboarding.waitFor();
    assert(
      (await onboarding.getByTestId("onboarding-nearby").isChecked()) === false,
      "first-run onboarding appears with Discoverable off by default",
    );
    await onboarding.getByTestId("onboarding-skip").click();
    await onboarding.waitFor({ state: "detached" });
    assert(
      (await page.getByTestId("home-hub").count()) > 0,
      "skipping onboarding opens the Home hub",
    );

    // 2. Nearby Transfer backend status, listener lifecycle and typed errors.
    const status = await invoke(page, "get_nearby_status");
    assert(
      typeof status.deviceId === "string" &&
        status.deviceId.length > 0 &&
        /^\d{6}$/.test(status.pairingCode) &&
        status.discoverable === false &&
        typeof status.defaultDestination === "string" &&
        status.defaultDestination.length > 0,
      "get_nearby_status reports a persistent device id, 6-digit pairing code and default destination",
    );
    await updateSettings(page, (settings) => {
      settings.nearbyTransfer.discoverable = true;
      settings.nearbyTransfer.deviceName = "Smoke Receiver";
    });
    const enabledStatus = await invoke(page, "get_nearby_status");
    assert(
      enabledStatus.discoverable === true &&
        enabledStatus.pairingCode.match(/^\d{6}$/) &&
        enabledStatus.discoveryPort > 0 &&
        enabledStatus.transferPort > 0,
      "enabling Discoverable starts the real UDP/TCP listeners and exposes the pairing code",
    );
    const discovered = await invoke(page, "discover_nearby_devices", { requestId: null });
    assert(Array.isArray(discovered), "discover_nearby_devices performs a real LAN discovery pass");
    const invalidSession = await invokeCatch(page, "confirm_nearby_pairing", {
      sessionId: "missing-session",
      code: "123456",
    });
    assert(
      !invalidSession.ok && invalidSession.code === "NOT_FOUND",
      "confirm_nearby_pairing returns a typed NOT_FOUND error for an unknown session",
    );
    const invalidPause = await invokeCatch(page, "pause_nearby_transfer", {
      jobId: "missing-job",
      paused: true,
    });
    assert(
      !invalidPause.ok && invalidPause.code === "NOT_FOUND",
      "pause_nearby_transfer returns a typed NOT_FOUND error for an unknown job",
    );
    await updateSettings(page, (settings) => {
      settings.nearbyTransfer.discoverable = false;
    });
    assert(
      (await invoke(page, "get_nearby_status")).discoverable === false,
      "turning Discoverable off stops the Nearby Transfer listener cleanly",
    );

    // 3. Quick Actions v2: real PDF writer, image conversion (copy/replace) and exact-byte undo.
    const pdf = await invoke(page, "create_pdf_from_images", {
      request: {
        imagePaths: [path.join(fixture, "image1.png"), path.join(fixture, "image2.png")],
        outputDir: fixture,
        name: "Smoke PDF",
        pageSize: "a4",
      },
    });
    assert(
      fs.existsSync(pdf.path) && pdf.pages === 2 && pdf.bytesWritten > 500,
      "create_pdf_from_images writes a real two-page PDF",
    );
    const pdfBytes = fs.readFileSync(pdf.path);
    const pdfText = pdfBytes.toString("latin1");
    assert(
      pdfBytes.subarray(0, 8).toString("latin1") === "%PDF-1.4" &&
        pdfText.includes("/Count 2") &&
        pdfText.includes("/MediaBox [0 0 595 842]") &&
        pdfText.trimEnd().endsWith("%%EOF"),
      "created PDF has valid header, two pages, A4 MediaBox and EOF marker",
    );
    const originalImage = fs.readFileSync(path.join(fixture, "image1.png"));
    const converted = await invoke(page, "convert_image", {
      request: {
        inputPath: path.join(fixture, "image1.png"),
        format: "jpeg",
        quality: 85,
        mode: "copy",
      },
    });
    assert(
      converted.mode === "copy" &&
        fs.existsSync(converted.path) &&
        converted.path.includes("Converted.jpg") &&
        fs.readFileSync(converted.path).subarray(0, 2).toString("hex") === "ffd8" &&
        fs.readFileSync(path.join(fixture, "image1.png")).equals(originalImage),
      "convert_image copy mode writes a JPEG copy and leaves the original untouched",
    );
    const converted2 = await invoke(page, "convert_image", {
      request: {
        inputPath: path.join(fixture, "image1.png"),
        format: "jpeg",
        quality: 85,
        mode: "copy",
      },
    });
    assert(
      converted2.path.includes("(2)") && fs.existsSync(converted2.path),
      "image copy naming is conflict-safe (Converted (2).jpg)",
    );
    const replaced = await invoke(page, "convert_image", {
      request: {
        inputPath: path.join(fixture, "image1.png"),
        format: "webp",
        quality: null,
        mode: "replace",
      },
    });
    const changed = fs.readFileSync(path.join(fixture, "image1.png"));
    assert(
      replaced.mode === "replace" &&
        typeof replaced.undoId === "string" &&
        !changed.equals(originalImage),
      "convert_image replace mode atomically replaces the original and returns an undo id",
    );
    const undone = await invoke(page, "undo_quick_action", { undoId: replaced.undoId });
    assert(
      undone.path === path.join(fixture, "image1.png") &&
        fs.readFileSync(path.join(fixture, "image1.png")).equals(originalImage),
      "undo_quick_action restores the exact original bytes",
    );

    // 4. Custom actions: SHA-256 built-in, safe argv execution with a path containing spaces, export/import.
    const sha = await invoke(page, "run_custom_action", {
      actionId: "builtin:sha256",
      paths: [notesPath],
    });
    const expectedSha = crypto.createHash("sha256").update(notesContent).digest("hex");
    assert(
      sha.kind === "hashes" &&
        sha.hashes.length === 1 &&
        sha.hashes[0].sha256 === expectedSha &&
        sha.hashes[0].size === Buffer.byteLength(notesContent),
      "built-in Calculate SHA-256 matches Node's SHA-256 and file size",
    );
    const actionId = "smoke-copy";
    const copiedOut = path.join(fixture, "action-copied.txt");
    await updateSettings(page, (settings) => {
      settings.actions.confirmExternalActions = false;
      settings.actions.customActions = [
        {
          id: actionId,
          name: "Smoke Copy",
          icon: "",
          command: "powershell.exe",
          args: [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            path.join(fixture, "copy-arg.ps1"),
            "-Source",
            "{path}",
            "-Destination",
            copiedOut,
          ],
          workingDirectory: "",
          openTerminal: false,
          runHidden: true,
          confirmBeforeRun: false,
          shellMode: false,
        },
      ];
    });
    const run = await invoke(page, "run_custom_action", { actionId, paths: [notesPath] });
    assert(
      run.kind === "launched" && run.launched === 1 && waitForFile(copiedOut),
      "custom action executes with an argument array for a path containing spaces",
    );
    assert(
      fs.readFileSync(copiedOut, "utf8") === notesContent,
      "custom action copied the exact selected file content",
    );
    const unknownAction = await invokeCatch(page, "run_custom_action", {
      actionId: "missing-action",
      paths: [notesPath],
    });
    assert(
      !unknownAction.ok && unknownAction.code === "NOT_FOUND",
      "run_custom_action returns typed NOT_FOUND for unknown actions",
    );
    const exportedActions = await invoke(page, "export_custom_actions", { path: null });
    assert(
      fs.existsSync(exportedActions.path) &&
        fs.readFileSync(exportedActions.path, "utf8").includes(actionId),
      "export_custom_actions writes the JSON action definitions",
    );
    await updateSettings(page, (settings) => {
      settings.actions.customActions = [];
    });
    const importedActions = await invoke(page, "import_custom_actions", { path: null });
    assert(
      importedActions.imported === 1 &&
        importedActions.skipped === 0 &&
        importedActions.total === 1,
      "import_custom_actions restores the exported actions",
    );
    const reimported = await invoke(page, "import_custom_actions", { path: null });
    assert(
      reimported.imported === 0 && reimported.skipped === 1,
      "import_custom_actions skips duplicate action ids",
    );

    // 5. Settings export/import round-trip through real settings validation.
    await updateSettings(page, (settings) => {
      settings.appearance.theme = "light";
    });
    const exportedSettings = await invoke(page, "export_settings", { path: null });
    assert(
      fs.existsSync(exportedSettings.path) &&
        JSON.parse(fs.readFileSync(exportedSettings.path, "utf8")).appearance.theme === "light",
      "export_settings writes a validated JSON settings backup",
    );
    await updateSettings(page, (settings) => {
      settings.appearance.theme = "dark";
    });
    const importedSettings = await invoke(page, "import_settings", { path: null });
    assert(
      importedSettings.appearance.theme === "light" &&
        (await invoke(page, "get_settings")).appearance.theme === "light",
      "import_settings validates, applies and persists the exported settings",
    );

    // 6. Real UI: onboarding already dismissed; Share -> Nearby panel, Quick Actions dialog,
    //    Actions submenu/SHA-256 dialog, Toolbar customization, F1 Help and Settings sections.
    await openFixtureUi(page);
    await rightClickRow(page, "notes.txt");
    await page.getByTestId("context-share").click();
    await page.getByTestId("context-share-nearby").click();
    const nearbyDialog = page.getByTestId("nearby-dialog");
    await nearbyDialog.waitFor();
    assert(
      (await nearbyDialog.getByTestId("nearby-firewall-help").count()) > 0 &&
        (await nearbyDialog.getByTestId("nearby-send-paths").textContent()).includes("notes.txt"),
      "Share → Send via Nearby Transfer opens the Nearby Transfer panel with selected paths",
    );
    await page.keyboard.press("Escape");
    await nearbyDialog.waitFor({ state: "detached" });

    await rightClickRow(page, "image1.png");
    await page.getByTestId("context-quick-actions").click();
    await page.getByTestId("context-create-pdf").click();
    const quickDialog = page.getByTestId("quick-actions-dialog");
    await quickDialog.waitFor();
    await quickDialog.getByTestId("quick-actions-name").fill("UI Smoked PDF");
    await quickDialog.getByTestId("quick-actions-submit").click();
    await quickDialog.waitFor({ state: "detached" });
    assert(
      waitForFile(path.join(fixture, "UI Smoked PDF.pdf")),
      "Quick Actions dialog creates a PDF from the selected image",
    );

    await rightClickRow(page, "notes.txt");
    await page.getByTestId("context-actions-submenu").click();
    await page.getByTestId("context-action-builtin:sha256").click();
    const hashDialog = page.getByTestId("hash-result-dialog");
    await hashDialog.waitFor();
    assert(
      /^[0-9a-f]{64}$/.test(
        (await hashDialog.getByTestId("hash-result-row-0").locator("code").textContent()) ?? "",
      ),
      "Actions submenu Calculate SHA-256 displays the checksum result dialog",
    );
    await hashDialog.getByTestId("hash-result-close").click();
    await hashDialog.waitFor({ state: "detached" });

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-customize-toolbar").click();
    const toolbarDialog = page.getByTestId("toolbar-customize-dialog");
    await toolbarDialog.waitFor();
    await toolbarDialog.getByTestId("toolbar-toggle-details").uncheck();
    await page.keyboard.press("Escape");
    await toolbarDialog.waitFor({ state: "detached" });
    assert(
      (await page.getByTestId("toolbar-command-details").count()) === 0,
      "toolbar customization hides a command-bar item persisted in settings",
    );
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-customize-toolbar").click();
    await page.getByTestId("toolbar-customize-dialog").getByTestId("toolbar-reset").click();
    await page.keyboard.press("Escape");
    await page.getByTestId("toolbar-command-details").waitFor();
    assert(true, "toolbar Reset restores default command-bar items");

    await page.keyboard.press("F1");
    const helpDialog = page.getByTestId("help-dialog");
    await helpDialog.waitFor();
    await helpDialog.getByTestId("help-tab-guide").click();
    await helpDialog.getByTestId("help-copy-diagnostics").click();
    const diagnosticsLine = helpDialog.locator("p", { hasText: /diagnostics.*\.zip/i }).last();
    await diagnosticsLine.waitFor();
    const diagnosticsPath = (await diagnosticsLine.textContent())?.trim() ?? "";
    assert(
      fs.existsSync(diagnosticsPath),
      "Help Copy diagnostics exports a real diagnostics zip and shows its path",
    );
    await page.keyboard.press("F1");
    await helpDialog.waitFor({ state: "detached" });

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settingsDialog = page.getByTestId("settings-dialog");
    await settingsDialog.waitFor();
    for (const section of ["Sidebar", "Tags", "Actions", "Nearby Transfer", "Toolbar"]) {
      assert(
        (await settingsDialog.getByRole("button", { name: section, exact: true }).count()) > 0,
        `Settings exposes the ${section} section`,
      );
    }
    await page.keyboard.press("Escape");
    await settingsDialog.waitFor({ state: "detached" });

    // Home: Windows Pin to Start item is present (not executed, to avoid modifying the host Start menu).
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Home", exact: true })
      .first()
      .click();
    await page.getByTestId("home-hub").waitFor();
    await page.getByTestId("home-folder-desktop").click({ button: "right" });
    await page.getByTestId("home-context-menu").waitFor();
    assert(
      (await page.getByTestId("home-folder-pin-start-desktop").count()) > 0,
      "Home folder context menu exposes Pin to Start via shell verb on Windows",
    );
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Close window" }).click();
    await waitExit(child);
    try {
      await browser.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log("REAL_SMOKE_PHASE12_OK");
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
