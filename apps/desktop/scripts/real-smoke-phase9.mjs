// Real Tauri runtime smoke for Phase 9 (Windows WebView2 over CDP).
// Exercises the real platform bridge: capabilities/appearance, native icons and
// overlays, isolated shell-menu helper enumeration/caching/invocation, terminal
// detection + real cmd fallback launch, WSL discovery/path mapping, per-user
// shell extension verbs and default-file-manager registry install/restore.
// Run after:
//   pnpm --filter @kestrel/desktop build
//   cargo build --release -p kestrel-desktop --features custom-protocol
//   pnpm --filter @kestrel/desktop smoke:phase9
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-real-smoke-phase9");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
const terminalMarker = path.join(tmpRoot, "terminal-marker-dir");
const port = 9349;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`PASS ${message}`);
}

function setupFixture() {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(fixture, { recursive: true });
  fs.mkdirSync(terminalMarker, { recursive: true });
  fs.writeFileSync(path.join(fixture, "notes.txt"), "phase nine notes");
  fs.writeFileSync(path.join(fixture, "budget.xlsx"), "xlsx placeholder");
  const readOnly = path.join(fixture, "readonly.txt");
  fs.writeFileSync(readOnly, "read only");
  fs.chmodSync(readOnly, 0o444);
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

function regQuery(subkey, valueName) {
  const args = ["query", subkey];
  if (valueName) args.push("/v", valueName);
  const result = spawnSync("reg", args, { encoding: "utf8" });
  return { ok: result.status === 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

async function main() {
  setupFixture();
  const child = launch();
  let browser;
  const initialState = { extInstalled: false, fmActive: false, fmHandler: null };
  let appConfigDir = path.join(configDir, "config");
  const notesPath = path.join(fixture, "notes.txt");
  const readOnlyPath = path.join(fixture, "readonly.txt");
  try {
    await waitForPages(1);
    const connected = await connectMain();
    browser = connected.browser;
    const { page } = connected;
    assert(
      await page.evaluate(() => Boolean(window.__TAURI_INTERNALS__)),
      "Tauri runtime connected over CDP",
    );
    const appInfo = await invoke(page, "get_app_info");
    appConfigDir = appInfo.paths.configDir;

    // 1. Platform capabilities / appearance.
    const caps = await invoke(page, "get_platform_capabilities");
    assert(
      caps.platform === "windows" &&
        caps.supportsShellMenu &&
        caps.supportsShellExtension &&
        caps.supportsDefaultFileManager &&
        caps.supportsWsl &&
        caps.supportsTaskbarOverlay &&
        caps.supportsLongPaths,
      "Windows capabilities report shell menu/extension, default file manager, WSL, taskbar overlay and long paths",
    );
    const appearance = await invoke(page, "get_system_appearance");
    assert(
      appearance.themeSource === "windows-personalize",
      "system appearance reads Windows personalization",
    );
    assert(
      appearance.accentColor === null || /^#[0-9a-f]{6}$/i.test(appearance.accentColor),
      "system accent color is normalized to #rrggbb",
    );
    await invoke(page, "sync_window_theme", {
      dark: appearance.dark,
      highContrast: appearance.highContrast,
    });
    assert(true, "window theme sync accepts current appearance");

    // 2. Native icons and overlays.
    const icons = await invoke(page, "get_native_icons", { paths: [notesPath], size: 48 });
    assert(
      typeof icons[notesPath] === "string" && icons[notesPath].startsWith("data:image/png;base64,"),
      "native icon extraction returns a PNG data URL",
    );
    const overlays = await invoke(page, "get_icon_overlays", { paths: [readOnlyPath] });
    assert(
      (overlays[readOnlyPath] ?? []).some((overlay) => overlay.kind === "readonly"),
      "read-only item reports a shell overlay badge",
    );
    if (process.platform === "win32") {
      fs.chmodSync(readOnlyPath, 0o666);
    }

    // 3. Isolated shell context menu helper, cache and real invocation.
    const first = await invoke(page, "get_shell_context_menu", {
      paths: [notesPath],
      backgroundDir: null,
      forceRefresh: true,
    });
    assert(
      first.isolation === "process-helper",
      "shell menu enumeration runs in an isolated helper process",
    );
    assert(
      first.verbs.length > 0 && first.verbs.some((verb) => verb.isSeparator),
      "shell menu contains verbs and separators",
    );
    const copyVerb = first.verbs.find((verb) => verb.canonical === "copy" && !verb.disabled);
    assert(Boolean(copyVerb), "shell menu exposes the canonical Copy verb");
    assert(
      first.verbs.some((verb) => verb.canonical === "properties"),
      "shell menu exposes Properties",
    );
    const cached = await invoke(page, "get_shell_context_menu", {
      paths: [notesPath],
      backgroundDir: null,
      forceRefresh: false,
    });
    assert(cached.cached === true, "second shell menu request is served from the cache");
    await invoke(page, "invalidate_shell_menu_cache");
    const refreshed = await invoke(page, "get_shell_context_menu", {
      paths: [notesPath],
      backgroundDir: null,
      forceRefresh: false,
    });
    assert(refreshed.cached === false, "shell menu cache invalidates explicitly");

    const background = await invoke(page, "get_shell_context_menu", {
      paths: [],
      backgroundDir: fixture,
      forceRefresh: true,
    });
    assert(background.verbs.length > 0, "folder background shell menu enumerates via helper");

    spawnSync("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value 'smoke-before'"], {
      encoding: "utf8",
    });
    await invoke(page, "invoke_shell_context_menu", {
      paths: [notesPath],
      backgroundDir: null,
      commandId: copyVerb.id,
    });
    assert(true, "Copy shell verb invokes through the isolated helper without hanging");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const clipboard = await invoke(page, "get_clipboard_files");
    assert(
      Array.isArray(clipboard.paths) &&
        clipboard.paths.some((p) => p.toLowerCase().endsWith("notes.txt")),
      "shell Copy verb populated the real OS file clipboard",
    );
    await expectInvokeError(
      page,
      "invoke_shell_context_menu",
      { paths: [notesPath], backgroundDir: null, commandId: 65000 },
      "INVALID_INPUT",
    );

    // Shell verbs troubleshooting switch.
    const settings = await invoke(page, "get_settings");
    await invoke(page, "update_settings", {
      settings: {
        ...settings,
        integrations: { ...settings.integrations, shellVerbsEnabled: false },
      },
    });
    const disabledMenu = await invoke(page, "get_shell_context_menu", {
      paths: [notesPath],
      backgroundDir: null,
      forceRefresh: true,
    });
    assert(
      disabledMenu.verbs.length === 0 && /disabled/i.test(disabledMenu.warning ?? ""),
      "disabling shell verbs in settings skips enumeration with a clear warning",
    );
    await invoke(page, "update_settings", { settings });

    // 4. Terminals: detection, validation and real cmd fallback launch.
    const terminals = await invoke(page, "list_terminals");
    assert(
      terminals.some((terminal) => terminal.kind === "cmd" && terminal.available),
      "terminal detection finds cmd.exe on Windows",
    );
    await expectInvokeError(
      page,
      "open_in_terminal",
      { path: path.join(tmpRoot, "missing-folder"), overrideId: null },
      "NOT_FOUND",
    );
    const launchResult = await invoke(page, "open_in_terminal", {
      path: terminalMarker,
      overrideId: "cmd",
    });
    assert(
      launchResult.terminalId === "cmd" && launchResult.path === terminalMarker,
      "Open in Terminal launches cmd fallback at the selected folder",
    );
    await new Promise((resolve) => setTimeout(resolve, 900));
    const ps = [
      "-NoProfile",
      "-Command",
      `$procs = Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { $_.CommandLine -like '*terminal-marker-dir*' }; ` +
        "if ($procs) { $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Write-Output 'found' } else { Write-Output 'missing' }",
    ];
    const psResult = spawnSync("powershell", ps, { encoding: "utf8" });
    const found = (psResult.stdout ?? "").trim();
    assert(
      found === "found",
      "spawned cmd terminal process is running at the folder and was closed",
    );

    // 5. WSL discovery and path mapping.
    const wsl = await invoke(page, "get_wsl_distros");
    assert(
      wsl.available && wsl.distros.length > 0,
      `WSL discovery finds distributions (${wsl.source})`,
    );
    const distro = wsl.distros.find((item) => item.isDefault) ?? wsl.distros[0];
    assert(
      distro.windowsPath.toLowerCase().startsWith("\\\\wsl.localhost\\"),
      `WSL distribution exposes \\\\wsl.localhost path (${distro.name}, ${distro.state})`,
    );
    const mapped = await invoke(page, "resolve_wsl_path", {
      path: `\\\\wsl.localhost\\${distro.name}\\home\\user`,
    });
    assert(
      mapped && mapped.distro === distro.name && mapped.linuxPath === "/home/user",
      "WSL Windows path maps to the Linux path",
    );
    const echo = spawnSync("wsl.exe", ["-d", distro.name, "--", "echo", "wsl-ok"], {
      encoding: "utf8",
    });
    assert(
      echo.status === 0 && echo.stdout.includes("wsl-ok"),
      `WSL distribution ${distro.name} responds to wsl.exe`,
    );
    const wslPath = await invoke(page, "get_wsl_path", { distro: distro.name });
    assert(
      typeof wslPath === "string" && wslPath.toLowerCase().includes(distro.name.toLowerCase()),
      "WSL path helper returns the distribution UNC root",
    );
    const resolvedWsl = await invoke(page, "resolve_path_input", { input: wslPath });
    assert(
      resolvedWsl.provider === "local" &&
        resolvedWsl.path.toLowerCase().includes(distro.name.toLowerCase()),
      "WSL UNC root resolves as a local navigation location",
    );

    // 6. Per-user shell extension verbs: install/status/uninstall.
    const extInitial = await invoke(page, "get_shell_extension_status");
    initialState.extInstalled = extInitial.installed;
    if (!extInitial.installed) {
      const installed = await invoke(page, "install_shell_extension");
      assert(installed.installed, "shell extension verbs install per-user without admin rights");
      const commandKey = "HKCU\\Software\\Classes\\Directory\\shell\\Kestrel.Open\\command";
      const command = regQuery(commandKey);
      assert(
        command.ok && command.stdout.includes("kestrel.exe"),
        "registry verb command points at kestrel.exe",
      );
      assert(
        regQuery("HKCU\\Software\\Classes\\Drive\\shell\\Kestrel.OpenNewWindow\\command").ok,
        "drive open-in-new-window verb registered",
      );
      assert(
        regQuery("HKCU\\Software\\Classes\\Directory\\Background\\shell\\Kestrel.OpenHere\\command")
          .ok,
        "folder background verb registered",
      );
      const removed = await invoke(page, "uninstall_shell_extension");
      assert(!removed.installed, "shell extension verbs uninstall cleanly");
      assert(!regQuery(commandKey).ok, "registry verb keys are removed on uninstall");
    } else {
      console.log("SKIP shell extension install (already installed before smoke)");
    }

    // 7. Default file manager toggle + restore previous handler.
    const fmInitial = await invoke(page, "get_default_file_manager_status");
    initialState.fmActive = fmInitial.active;
    initialState.fmHandler = fmInitial.currentHandler ?? null;
    assert(fmInitial.supported, "default file manager integration is supported on Windows");
    if (!fmInitial.active) {
      const enabled = await invoke(page, "set_default_file_manager", { enabled: true });
      assert(
        enabled.active && enabled.currentHandler === "Kestrel.Open",
        "default folder handler enables to Kestrel.Open",
      );
      assert(enabled.backupAvailable, "previous shell defaults are backed up");
      const query = regQuery("HKCU\\Software\\Classes\\Directory\\shell");
      assert(
        query.ok && query.stdout.includes("Kestrel.Open"),
        "Directory\\shell default value updated",
      );
      const disabled = await invoke(page, "set_default_file_manager", { enabled: false });
      assert(!disabled.active, "default folder handler disables cleanly");
      assert(
        (disabled.currentHandler ?? null) === initialState.fmHandler,
        `previous Directory\\shell handler restored (${String(disabled.currentHandler)})`,
      );
      assert(
        fs.existsSync(path.join(appConfigDir, "win-integration-backup.json")),
        "integration backup file is stored under the app config folder",
      );
    } else {
      console.log("SKIP default file manager enable (already active before smoke)");
    }

    // 8. Linux-only capabilities report unsupported errors cleanly on Windows.
    await expectInvokeError(
      page,
      "mount_volume",
      { id: "/dev/does-not-exist" },
      "PROVIDER_UNSUPPORTED",
    );
    const mounts = await invoke(page, "list_mounts");
    assert(Array.isArray(mounts), "list_mounts returns a normalized list on Windows");

    await page.getByRole("button", { name: "Close window" }).click();
    await waitExit(child);
    try {
      await browser.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log("REAL_SMOKE_PHASE9_OK");
  } finally {
    // Best-effort cleanup so a failed smoke never leaves registry integration on.
    try {
      const backupFile = path.join(appConfigDir, "win-integration-backup.json");
      if (fs.existsSync(backupFile)) {
        const backup = JSON.parse(fs.readFileSync(backupFile, "utf8"));
        for (const [subkey, previous] of [
          ["HKCU\\Software\\Classes\\Directory\\shell", backup.directoryShellDefault],
          ["HKCU\\Software\\Classes\\Drive\\shell", backup.driveShellDefault],
        ]) {
          if (typeof previous === "string") {
            spawnSync("reg", ["add", subkey, "/ve", "/d", previous, "/f"], {
              stdio: "ignore",
            });
          } else {
            spawnSync("reg", ["delete", subkey, "/ve", "/f"], { stdio: "ignore" });
          }
        }
      }
      if (!initialState.extInstalled) {
        for (const subkey of [
          "HKCU\\Software\\Classes\\Directory\\shell\\Kestrel.Open",
          "HKCU\\Software\\Classes\\Directory\\shell\\Kestrel.OpenNewTab",
          "HKCU\\Software\\Classes\\Directory\\shell\\Kestrel.OpenNewWindow",
          "HKCU\\Software\\Classes\\Drive\\shell\\Kestrel.Open",
          "HKCU\\Software\\Classes\\Drive\\shell\\Kestrel.OpenNewTab",
          "HKCU\\Software\\Classes\\Drive\\shell\\Kestrel.OpenNewWindow",
          "HKCU\\Software\\Classes\\Directory\\Background\\shell\\Kestrel.OpenHere",
          "HKCU\\Software\\Classes\\Directory\\Background\\shell\\Kestrel.OpenHereNewTab",
        ]) {
          spawnSync("reg", ["delete", subkey, "/f"], { stdio: "ignore" });
        }
      }
      spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Get-CimInstance Win32_Process -Filter \"Name = 'cmd.exe'\" | Where-Object { $_.CommandLine -like '*terminal-marker-dir*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
        ],
        { stdio: "ignore" },
      );
    } catch {
      // ignore cleanup errors
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
});
