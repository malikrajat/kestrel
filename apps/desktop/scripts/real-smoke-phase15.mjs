// Real Tauri runtime smoke for Phase 15.2–15.05 (Windows WebView2 over CDP).
// Exercises the real volume provider against the checked-in FAT16/ext4
// fixtures: image scan, read-only open, helper status, explicit write consent,
// create/rename/delete on a writable volume session, copy-out, copy-in,
// staging and safely eject.
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   pnpm --filter @kestrel/desktop smoke:phase15
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(fs.realpathSync.native(os.tmpdir()), "kestrel-real-smoke-phase15");
const configDir = path.join(tmpRoot, "config");
const fixtureDir = path.join(tmpRoot, "fixtures");
const outputDir = path.join(tmpRoot, "out");
const port = 9365;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixtures() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });
  const sourceDir = path.join(repo, "crates", "kestrel-volume", "tests", "fixtures");
  for (const name of ["fat16.img.gz", "ext4.img.gz"]) {
    const compressed = fs.readFileSync(path.join(sourceDir, name));
    const image = zlib.gunzipSync(compressed);
    fs.writeFileSync(path.join(fixtureDir, name.replace(/\.gz$/, "")), image);
  }
  fs.writeFileSync(path.join(fixtureDir, "local-copy.txt"), "copied into volume\n");
  return {
    fatImage: path.join(fixtureDir, "fat16.img"),
    extImage: path.join(fixtureDir, "ext4.img"),
    localSource: path.join(fixtureDir, "local-copy.txt"),
  };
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

async function connectMain() {
  let browser;
  const connectDeadline = Date.now() + 40000;
  while (Date.now() < connectDeadline) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  if (!browser) throw new Error("Timed out connecting to the WebView2 CDP port");
  let page;
  const deadline = Date.now() + 40000;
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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!page) throw new Error("No page after connectOverCDP");
  page.setDefaultTimeout(25000);
  await page.locator('[data-testid="details-view"], [data-testid="home-hub"]').first().waitFor();
  return { browser, page };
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

async function invoke(page, command, args) {
  const result = await invokeCatch(page, command, args);
  if (!result.ok) {
    throw new Error(`${command} failed: ${JSON.stringify(result)}`);
  }
  return result.value;
}

async function waitOperation(page, jobId) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const jobs = await invoke(page, "list_operations", undefined);
    const job = jobs.find((item) => item.id === jobId);
    if (job && ["completed", "completedWithErrors", "cancelled", "failed"].includes(job.status)) {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Operation ${jobId} did not finish`);
}

async function runOperation(page, request) {
  const job = await invoke(page, "start_operation", { request });
  const done = await waitOperation(page, job.id);
  assert(
    done.status === "completed",
    `${request.kind} volume operation completed (${done.status})`,
  );
  return done;
}

function entryId(volumePath, inner) {
  const full = `${volumePath.replace(/\/+$/, "")}/${inner}`;
  return `volume-entry:${Buffer.from(full, "utf8").toString("hex")}`;
}

async function main() {
  const fixtures = setupFixtures();
  const child = launch();
  let browser;
  try {
    const connected = await connectMain();
    browser = connected.browser;
    const page = connected.page;

    const status = await invoke(page, "get_volume_helper_status", undefined);
    assert(status.available === true, "read helper process starts and reports capabilities");
    assert(status.capabilities.apfs === true, "APFS read helper engine is enabled");
    assert(status.capabilities.hfsplus === true, "HFS+ read helper engine is enabled");
    assert(status.capabilities.bitlocker === false, "BitLocker unlock helper is honestly gated");
    assert(status.capabilities.luks === false, "LUKS unlock helper is honestly gated");
    assert(status.capabilities.ext4Write === false, "ext4 write helper is honestly gated");
    assert(status.capabilities.hfsplusWrite === false, "HFS+ write helper is honestly gated");

    // FAT16 image: open read-only, then explicitly enable editing.
    const fatScan = await invoke(page, "scan_volume_image", { path: fixtures.fatImage });
    assert(fatScan.volumes.length === 1, "FAT16 fixture scan finds one volume");
    const fat = fatScan.volumes[0];
    const fatStableId = fat.stableId;
    assert(Boolean(fatStableId), "scanned volume carries a stable id");
    const opened = await invoke(page, "open_volume", {
      stableId: fatStableId,
      password: null,
      selector: null,
    });
    assert(opened.kind === "opened", "FAT16 volume opens read-only");
    assert(opened.volume.writeEnabled === false, "first open is read-only");
    assert(opened.volume.writeAvailable === true, "unmounted FAT16 is writable after confirmation");
    const rootLocation = opened.volume.location;
    assert(rootLocation.provider === "volume", "volume provider location is returned");

    const stagedHello = await invoke(page, "stage_volume_entry", {
      entryId: entryId(rootLocation.path, "hello.txt"),
    });
    assert(
      fs.readFileSync(stagedHello.path, "utf8") === "Hello from Kestrel fixtures!\n",
      "staging copies hello.txt out of the FAT16 volume",
    );

    const enabled = await invoke(page, "enable_volume_write", {
      location: rootLocation,
      remember: false,
    });
    assert(enabled.writeEnabled === true, "explicit confirmation enables a writable session");

    await runOperation(page, {
      kind: "create",
      sources: [],
      volume: rootLocation.path,
      name: "Created",
      template: "folder",
    });
    const stagedCreated = await invoke(page, "stage_volume_entry", {
      entryId: entryId(rootLocation.path, "Created"),
    });
    assert(stagedCreated.isFolder === true, "create folder writes to the FAT16 image");

    await runOperation(page, {
      kind: "rename",
      sources: [],
      volume: rootLocation.path,
      entries: ["Created"],
      name: "Renamed",
    });
    const missingOld = await invokeCatch(page, "stage_volume_entry", {
      entryId: entryId(rootLocation.path, "Created"),
    });
    assert(!missingOld.ok, "rename removed the old volume entry");
    const stagedRenamed = await invoke(page, "stage_volume_entry", {
      entryId: entryId(rootLocation.path, "Renamed"),
    });
    assert(stagedRenamed.isFolder === true, "renamed folder exists on the volume");

    await runOperation(page, {
      kind: "delete",
      sources: [],
      volume: rootLocation.path,
      entries: ["Renamed"],
    });
    const missingDeleted = await invokeCatch(page, "stage_volume_entry", {
      entryId: entryId(rootLocation.path, "Renamed"),
    });
    assert(!missingDeleted.ok, "permanent delete removes the volume entry");

    // Copy-out through kestrel-ops.
    await runOperation(page, {
      kind: "copy",
      sources: [],
      volume: rootLocation.path,
      entries: ["docs"],
      destination: outputDir,
    });
    const copiedReadme = path.join(outputDir, "docs", "readme.md");
    assert(fs.existsSync(copiedReadme), "copy-out writes the docs folder locally");
    assert(
      fs.readFileSync(copiedReadme, "utf8") === "Read me in a folder.\n",
      "copy-out preserves file contents",
    );

    // Copy-in through kestrel-ops + verify + staging readback.
    await runOperation(page, {
      kind: "copy",
      sources: [fixtures.localSource],
      volume: rootLocation.path,
      verifyCopy: true,
    });
    const stagedLocal = await invoke(page, "stage_volume_entry", {
      entryId: entryId(rootLocation.path, "local-copy.txt"),
    });
    assert(
      fs.readFileSync(stagedLocal.path, "utf8") === "copied into volume\n",
      "copy-in writes and verifies local-copy.txt on the volume",
    );

    // Typed read-only refusal for a filesystem whose write helper is absent.
    const extScan = await invoke(page, "scan_volume_image", { path: fixtures.extImage });
    const ext = extScan.volumes[0];
    const extOpened = await invoke(page, "open_volume", {
      stableId: ext.stableId,
      password: null,
      selector: null,
    });
    assert(extOpened.kind === "opened", "ext4 image opens read-only");
    assert(extOpened.volume.writeAvailable === false, "ext4 write helper is gated");
    const extEnable = await invokeCatch(page, "enable_volume_write", {
      location: extOpened.volume.location,
      remember: false,
    });
    assert(!extEnable.ok, "enabling ext4 writes is refused without the optional helper");

    await invoke(page, "safely_eject_volume", { stableId: fatStableId });
    const reopenedAfterEject = await invoke(page, "open_volume", {
      stableId: fatStableId,
      password: null,
      selector: null,
    });
    assert(
      reopenedAfterEject.kind === "opened" && reopenedAfterEject.volume.writeEnabled === false,
      "safely eject flushes and closes the writable session",
    );

    console.log("PHASE15_SMOKE_OK");
  } finally {
    if (browser) await browser.close().catch(() => {});
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
