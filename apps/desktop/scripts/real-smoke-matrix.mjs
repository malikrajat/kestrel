// Real Tauri runtime matrix smoke for Phase 13.05 manual/hardware rows
// (Windows WebView2 over CDP, isolated KESTREL_HOME).
//
// Supported environment-driven checks:
//   KESTREL_SCALE=1.5|2       launch WebView2 with --force-device-scale-factor and
//                         verify devicePixelRatio + no horizontal overflow
//   KESTREL_RAR_FIXTURE=<rar> with KESTREL_7ZIP pointing at a real 7z.exe and a
//                         real RAR archive: list/browse + extract + verify bytes
//   KESTREL_SMB_UNC=\\host\share (KESTREL_SMB_USER / KESTREL_SMB_PASSWORD / KESTREL_SMB_DRIVE)
//                         connect/map a live SMB share, wrong-password error,
//                         browse in UI, copy both directions, disconnect
//
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   node apps/desktop/scripts/real-smoke-matrix.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(fs.realpathSync.native(os.tmpdir()), "kestrel-real-smoke-matrix");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const port = Number(process.env.KESTREL_CDP_PORT ?? 9365);
const expectedScale = process.env.KESTREL_SCALE ? Number(process.env.KESTREL_SCALE) : null;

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
  fs.writeFileSync(path.join(fixture, "notes.txt"), "matrix smoke notes\n");
  if (process.env.KESTREL_RAR_FIXTURE) {
    fs.copyFileSync(process.env.KESTREL_RAR_FIXTURE, path.join(fixture, "real-sample.rar"));
  }
}

function launch() {
  const extraArgs = [`--remote-debugging-port=${port}`, "--remote-allow-origins=*"];
  if (expectedScale) extraArgs.push(`--force-device-scale-factor=${expectedScale}`);
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      KESTREL_HOME: configDir,
      KESTREL_DISABLE_TRASH_AUTOPURGE: "1",
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: extraArgs.join(" "),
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
    .locator(
      '[data-testid="onboarding-dialog"], [data-testid="home-hub"], [data-testid="details-view"]',
    )
    .first()
    .waitFor();
  if ((await page.getByTestId("onboarding-dialog").count()) > 0) {
    await page.getByTestId("onboarding-skip").click();
    await page.getByTestId("onboarding-dialog").waitFor({ state: "detached" });
  }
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

async function runJob(page, request) {
  const job = await invoke(page, "start_operation", { request });
  return waitJob(page, job.id);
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
  await page.getByTestId("details-view").waitFor();
}

async function openFixtureUi(page) {
  if ((await page.getByTestId("details-view").count()) === 0) {
    await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
    await page.getByTestId("details-view").waitFor();
  }
  await editAddressTo(page, fixture);
  await row(page, "notes.txt").waitFor();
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

async function runScaleChecks(page) {
  const metrics = await page.evaluate(() => ({
    dpr: window.devicePixelRatio,
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert(
    Math.abs(metrics.dpr - expectedScale) < 0.01,
    `WebView2 devicePixelRatio is ${metrics.dpr} at forced scale ${expectedScale}`,
  );
  assert(
    metrics.scrollWidth <= metrics.innerWidth + 1 &&
      metrics.bodyScrollWidth <= metrics.innerWidth + 1,
    `no horizontal overflow at ${expectedScale * 100}% scale (${metrics.innerWidth} CSS px)`,
  );
  await openFixtureUi(page);
  const afterNav = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert(
    afterNav.scrollWidth <= afterNav.innerWidth + 1,
    `details view fits viewport at ${expectedScale * 100}% scale`,
  );
}

async function runRarChecks(page) {
  const rarPath = path.join(fixture, "real-sample.rar");
  assert(fs.existsSync(rarPath), "real RAR fixture is staged in the test folder");
  const listing = await invoke(page, "list_archive_directory", {
    location: archiveLocation(rarPath),
    password: null,
  });
  const names = listing.entries.map((entry) => entry.name);
  assert(listing.format === "rar", "list_archive_directory detects RAR format via live 7-Zip");
  assert(
    names.includes("hello.txt") && names.includes("sub"),
    `live 7-Zip lists RAR root entries (${names.join(", ")})`,
  );
  const sub = await invoke(page, "list_archive_directory", {
    location: archiveLocation(rarPath, "sub"),
    password: null,
  });
  const subNames = sub.entries.map((entry) => entry.name);
  assert(
    subNames.includes("café 中文.txt"),
    `live 7-Zip lists UTF-8 RAR inner filename (${subNames.join(", ")})`,
  );
  const outDir = path.join(fixture, "out-rar");
  const job = await runJob(page, {
    kind: "extract",
    archive: archivePath(rarPath),
    destination: outDir,
  });
  assert(job.status === "completed", `live RAR extract job completed (status=${job.status})`);
  assert(
    fs.readFileSync(path.join(outDir, "hello.txt"), "utf8") === "hello from real rar",
    "live RAR extracted root file content matches",
  );
  const unicodePath = path.join(outDir, "sub", "café 中文.txt");
  assert(
    waitForFile(unicodePath) && fs.readFileSync(unicodePath, "utf8") === "unicode rar content",
    "live RAR extracted nested UTF-8 filename/content matches",
  );
}

async function runSmbChecks(page) {
  const unc = process.env.KESTREL_SMB_UNC;
  const username = process.env.KESTREL_SMB_USER ?? null;
  const password = process.env.KESTREL_SMB_PASSWORD ?? null;
  const drive = process.env.KESTREL_SMB_DRIVE ?? "Z:";
  assert(Boolean(unc), "KESTREL_SMB_UNC is configured for live SMB checks");

  const wrong = await invokeCatch(page, "connect_network", {
    request: {
      uri: unc,
      driveLetter: drive,
      username,
      password: `${password ?? ""}-wrong`,
      remember: false,
      bookmark: false,
    },
  });
  assert(
    !wrong.ok && typeof wrong.code === "string",
    `wrong SMB credentials return a typed error (${wrong.code ?? wrong.text})`,
  );

  await invokeCatch(page, "disconnect_network", { id: drive });
  const connection = await invoke(page, "connect_network", {
    request: {
      uri: unc,
      driveLetter: drive,
      username,
      password,
      remember: false,
      bookmark: false,
    },
  });
  assert(
    connection.mappedDrive === true && connection.localPath === `${drive}\\`,
    `live SMB share mapped as ${connection.localPath}`,
  );
  const driveRoot = `${drive}\\`;
  const drives = await invoke(page, "list_drives");
  assert(
    drives.some((item) =>
      String(item.id ?? item.path ?? "")
        .toUpperCase()
        .startsWith(drive),
    ),
    "mapped SMB drive appears in list_drives",
  );

  const discovery = await invoke(page, "discover_network", {
    requestId: "matrix-smb",
    server: unc.replace(/^\\\\/, "").split("\\")[0],
  });
  assert(
    typeof discovery.available === "boolean" && Array.isArray(discovery.resources),
    `network discovery against SMB server returns normalized result (source=${discovery.source})`,
  );

  await openFixtureUi(page);
  await editAddressTo(page, driveRoot);
  await row(page, "share.txt").waitFor();
  assert(true, "SMB mapped drive browses in the real UI");

  const copiedIn = path.join(fixture, "share-copied-in.txt");
  const pull = await runJob(page, {
    kind: "copy",
    sources: [path.join(driveRoot, "share.txt")],
    destination: fixture,
  });
  assert(pull.status === "completed", `copy from SMB share completed (status=${pull.status})`);
  assert(
    fs.existsSync(path.join(fixture, "share.txt")) &&
      fs.readFileSync(path.join(fixture, "share.txt"), "utf8") === "smb share file\n",
    "file copied from SMB share has exact content",
  );
  assert(!fs.existsSync(copiedIn), "no stray local sentinel file");

  const localUpload = path.join(fixture, "upload-to-smb.txt");
  fs.writeFileSync(localUpload, "written through Kestrel to SMB\n");
  const push = await runJob(page, {
    kind: "copy",
    sources: [localUpload],
    destination: driveRoot,
  });
  assert(push.status === "completed", `copy to SMB share completed (status=${push.status})`);
  const uploaded = path.join(driveRoot, "upload-to-smb.txt");
  assert(
    fs.readFileSync(uploaded, "utf8") === "written through Kestrel to SMB\n",
    "file copied to SMB share has exact content",
  );
  fs.unlinkSync(uploaded);
  fs.rmSync(path.join(fixture, "share.txt"), { force: true });

  await invoke(page, "disconnect_network", { id: drive });
  assert(true, "SMB mapped drive disconnected");
}

async function runCloudChecks(page) {
  const roots = await invoke(page, "get_cloud_roots");
  assert(Array.isArray(roots), `get_cloud_roots returns normalized roots (${roots.length})`);
  const oneDrive = roots.find((root) => root.provider === "onedrive");
  console.log(
    `INFO cloud roots: ${roots.map((root) => `${root.provider}:${root.path}:exists=${root.exists}`).join(" | ") || "(none)"}`,
  );
  if (oneDrive) {
    console.log(`PASS live OneDrive root detected at ${oneDrive.path} (exists=${oneDrive.exists})`);
  } else {
    console.log("INFO no live OneDrive account/root configured on this host");
  }
}

async function main() {
  setupFixture();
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
    if (expectedScale) {
      await runScaleChecks(page);
    } else {
      await openFixtureUi(page);
    }
    if (process.env.KESTREL_RAR_FIXTURE) {
      await runRarChecks(page);
    }
    if (process.env.KESTREL_SMB_UNC) {
      await runSmbChecks(page);
    }
    await runCloudChecks(page);

    if (expectedScale) {
      console.log(`MATRIX_SCALE_${expectedScale}_OK`);
    } else {
      console.log("REAL_SMOKE_MATRIX_OK");
    }
    await page.getByRole("button", { name: "Close window" }).click();
    await waitExit(child);
    try {
      await browser.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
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
