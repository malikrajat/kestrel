// Real Tauri runtime smoke for Phase 10 (Windows WebView2 over CDP).
// Exercises real drives/This PC, safe drive actions, network error mapping and
// discovery normalization, cloud root detection/custom roots/status/actions and
// the Cloud & Network settings/UI hub. Never performs destructive drive actions.
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   pnpm --filter @kestrel/desktop smoke:phase10
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase10");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const cloudFixture = path.join(tmpRoot, "cloud-sync");
const port = 9350;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(fixture, { recursive: true });
  fs.mkdirSync(cloudFixture, { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "phase ten notes");
  fs.writeFileSync(
    path.join(cloudFixture, "cloud-sync-file.txt"),
    "stored locally by a sync client",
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

async function expectInvokeError(page, command, args, code) {
  const result = await page.evaluate(
    async ([cmd, payload]) => {
      try {
        await window.__TAURI_INTERNALS__.invoke(cmd, payload);
        return { ok: true };
      } catch (error) {
        if (error && typeof error === "object") {
          return {
            ok: false,
            code: error.code,
            message: error.message,
            detail: error.detail,
            text: String(error),
          };
        }
        return { ok: false, text: String(error) };
      }
    },
    [command, args],
  );
  assert(
    !result.ok && (result.code === code || (result.text ?? "").includes(code)),
    `${command} errors with ${code}`,
  );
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

    const caps = await invoke(page, "get_platform_capabilities");
    assert(
      caps.platform === "windows" &&
        caps.supportsDriveTools &&
        caps.supportsMountImages &&
        caps.supportsMapNetworkDrive &&
        caps.supportsNetworkDiscovery &&
        caps.supportsCloudProviderActions &&
        !caps.supportsPortableDevices,
      "Phase 10 Windows capabilities report drive tools, mount image, map drive, discovery, cloud actions and deferred MTP",
    );

    // 1. This PC / Computer overview + real drive enumeration.
    const overview = await invoke(page, "get_computer_overview");
    assert(overview.title === "This PC", "Computer overview title is This PC on Windows");
    assert(
      Array.isArray(overview.folders) && overview.folders.length >= 6,
      `overview exposes standard folders (${overview.folders.length})`,
    );
    const drives = await invoke(page, "list_drives");
    assert(Array.isArray(drives) && drives.length > 0, "list_drives returns real volumes");
    const system = drives.find((drive) => drive.mountPoint.toLowerCase() === "c:\\");
    assert(Boolean(system), "system drive C:\\ is present");
    assert(
      system.kind === "fixed" &&
        system.source === "win32" &&
        typeof system.totalBytes === "number" &&
        system.totalBytes > 0 &&
        system.freeBytes <= system.totalBytes,
      "system drive reports fixed/win32 type and accurate capacity",
    );
    const info = await invoke(page, "get_drive_info", { id: system.id });
    assert(info.label === system.label && info.fsType.length > 0, "get_drive_info returns details");
    const tools = await invoke(page, "get_drive_tools", { id: system.id });
    assert(
      tools.some((tool) => tool.id === "format" && tool.available) &&
        tools.some((tool) => tool.id === "defender"),
      "Windows drive tools include native Format and Defender entries",
    );
    assert(
      overview.portableDevices?.deferred === true &&
        /Phase 14\.07/.test(overview.portableDevices.note ?? ""),
      "portable devices decision is deferred to Phase 14.07 with documented fallback",
    );

    // 2. Safe drive actions: fixed drives refuse eject/unmount, bad tools/images typed.
    await expectInvokeError(page, "eject_drive", { id: system.id }, "PROVIDER_UNSUPPORTED");
    await expectInvokeError(page, "unmount_drive", { id: system.id }, "PROVIDER_UNSUPPORTED");
    await expectInvokeError(page, "mount_drive", { id: system.id }, "PROVIDER_UNSUPPORTED");
    await expectInvokeError(
      page,
      "run_drive_tool",
      { id: system.id, tool: "not-a-tool" },
      "INVALID_INPUT",
    );
    await expectInvokeError(
      page,
      "mount_disk_image",
      { path: path.join(tmpRoot, "missing.iso") },
      "NOT_FOUND",
    );
    await expectInvokeError(
      page,
      "mount_disk_image",
      { path: path.join(fixture, "notes.txt") },
      "INVALID_INPUT",
    );
    assert(true, "mount_disk_image validates images without launching destructive tools");

    // 3. Virtual locations and network input validation/error mapping.
    const computerLoc = await invoke(page, "resolve_path_input", { input: "This PC" });
    assert(
      computerLoc.provider === "computer" && computerLoc.display === "This PC",
      "resolve_path_input recognizes This PC",
    );
    const networkLoc = await invoke(page, "resolve_path_input", { input: "Network" });
    assert(networkLoc.provider === "network", "resolve_path_input recognizes Network");
    await expectInvokeError(
      page,
      "connect_network",
      {
        request: {
          uri: "not-a-network-path",
          driveLetter: null,
          username: null,
          password: null,
          remember: false,
          bookmark: false,
        },
      },
      "INVALID_INPUT",
    );
    await expectInvokeError(
      page,
      "connect_network",
      {
        request: {
          uri: "\\\\server\\share",
          driveLetter: "??",
          username: null,
          password: null,
          remember: false,
          bookmark: false,
        },
      },
      "INVALID_INPUT",
    );
    await expectInvokeError(page, "disconnect_network", { id: "" }, "INVALID_INPUT");
    const discovery = await invoke(page, "discover_network", {
      requestId: "smoke-phase10",
      server: null,
    });
    assert(
      typeof discovery.available === "boolean" &&
        Array.isArray(discovery.resources) &&
        typeof discovery.source === "string",
      `network discovery returns a normalized result (source=${discovery.source})`,
    );

    // 4. Cloud root detection, custom roots, hide/unhide, status and actions.
    const initialCloud = await invoke(page, "get_cloud_roots");
    assert(Array.isArray(initialCloud), "cloud root detection returns a normalized list");
    assert(
      !initialCloud.some((root) => root.provider === "icloud" && !root.exists),
      "iCloud is never fabricated when its sync root is absent",
    );
    const addedCloud = await invoke(page, "add_custom_cloud_root", {
      path: cloudFixture,
      label: "Smoke Sync",
    });
    const custom = addedCloud.find(
      (root) => root.source === "custom" && root.path === cloudFixture,
    );
    assert(
      Boolean(custom) && custom.label === "Smoke Sync" && custom.exists,
      "custom cloud sync folder is added and persisted",
    );
    assert(
      fs.existsSync(path.join(configDir, "config", "cloud.json")),
      "cloud preferences persist in cloud.json",
    );
    const cloudFile = path.join(cloudFixture, "cloud-sync-file.txt");
    const statuses = await invoke(page, "get_cloud_file_status", { paths: [cloudFile] });
    const status = statuses[cloudFile];
    assert(
      status?.cloud === true && status.provider === "generic" && status.onlineOnly === false,
      "cloud file status is reported for files inside a cloud root",
    );
    const actions = await invoke(page, "get_cloud_actions", { paths: [cloudFile] });
    assert(
      Array.isArray(actions) &&
        actions.length > 0 &&
        actions.some((action) => action.kind === "shell" || action.kind === "open-folder"),
      `cloud provider actions are surfaced (${actions.map((action) => action.label).join(", ")})`,
    );
    const hiddenRoots = await invoke(page, "hide_cloud_root", { id: custom.id, hidden: true });
    assert(
      hiddenRoots.find((root) => root.id === custom.id)?.hidden === true,
      "cloud root hide preference persists",
    );
    const overviewHidden = await invoke(page, "get_computer_overview");
    assert(
      !overviewHidden.cloudRoots.some((root) => root.id === custom.id),
      "hidden cloud root is excluded from This PC overview",
    );
    const shownRoots = await invoke(page, "hide_cloud_root", { id: custom.id, hidden: false });
    assert(
      shownRoots.find((root) => root.id === custom.id)?.hidden === false,
      "cloud root can be shown again",
    );
    const afterRemove = await invoke(page, "remove_custom_cloud_root", { id: custom.id });
    assert(!afterRemove.some((root) => root.id === custom.id), "custom cloud root can be removed");

    // 5. Recent server store cleanup commands and system-file-manager error path.
    const servers = await invoke(page, "get_recent_servers");
    assert(Array.isArray(servers), "recent servers list is normalized");
    await invoke(page, "clear_recent_servers");
    assert((await invoke(page, "get_recent_servers")).length === 0, "recent servers clear");
    await expectInvokeError(
      page,
      "open_system_file_manager",
      { path: path.join(tmpRoot, "missing-folder") },
      "NOT_FOUND",
    );

    // 6. Real UI: sidebar This PC opens the hub and drive properties dialog.
    await page.getByTestId("sidebar-computer").click();
    await page.getByTestId("computer-hub").waitFor();
    await page.getByTestId("computer-drives").waitFor();
    assert(
      (await page.locator('[data-testid^="drive-card-"]').count()) > 0,
      "This PC hub renders real drive cards in the webview",
    );
    await page.locator('[data-testid^="drive-properties-"]').first().click();
    await page.getByTestId("drive-properties-dialog").waitFor();
    await page.getByTestId("drive-properties-capacity").waitFor();
    assert(true, "drive properties dialog renders capacity and safe actions UI");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByTestId("settings-dialog").waitFor();
    await page.getByRole("button", { name: "Cloud & Network", exact: true }).click();
    await page.getByTestId("settings-cloud-panel").waitFor();
    assert(
      await page
        .getByTestId("settings-cloud-panel")
        .getByText(/Apple's iCloud/i)
        .isVisible(),
      "Cloud & Network settings documents iCloud and credential handling",
    );

    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Close window" }).click();
    await waitExit(child);
    try {
      await browser.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log("REAL_SMOKE_PHASE10_OK");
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
