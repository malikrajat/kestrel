// Single-instance CLI smoke for item 2.16 (Windows WebView2 over CDP):
// second-instance activations with `path --new-tab`, `--new-window` and
// `--select path` are forwarded to the running window. Run after
// `pnpm --filter @kestrel/desktop tauri build --no-bundle`:
//   pnpm --filter @kestrel/desktop smoke:cli
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, "../../..");
const exe = path.join(repo, "target", "release", "kestrel.exe");
const tmpRoot = path.join(os.tmpdir(), "kestrel-probe-cli");
const configDir = path.join(tmpRoot, "config");
const fixture = path.join(tmpRoot, "fixture");
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(fixture, "Alpha"), { recursive: true });
fs.writeFileSync(path.join(fixture, "notes.txt"), "hello");
const port = 9336;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = {
  ...process.env,
  KESTREL_HOME: configDir,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
};
async function realPages() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    return (await res.json()).filter((p) => p.type === "page" && p.url.includes("tauri.localhost"));
  } catch {
    return [];
  }
}
async function waitPages(count) {
  for (let i = 0; i < 80; i++) {
    const pages = await realPages();
    if (pages.length >= count) return pages;
    await sleep(300);
  }
  throw new Error(`timeout waiting for ${count} pages; got ${(await realPages()).length}`);
}
function secondInstance(args) {
  return spawnSync(exe, args, { env, timeout: 15000 });
}
spawn(exe, [], { env, stdio: "ignore" });
try {
  await waitPages(1);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser
    .contexts()[0]
    .pages()
    .find((p) => p.url().includes("tauri.localhost"));
  await page.locator('[data-testid="home-hub"], [data-testid="details-view"]').first().waitFor();
  console.log("INITIAL_TABS", await page.getByRole("tab").count());

  const r1 = secondInstance([fixture, "--new-tab"]);
  console.log("SECOND_TAB_EXIT", r1.status);
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 2, null, {
    timeout: 10000,
  });
  console.log("AFTER_TAB", await page.getByTestId("address-bar").textContent());

  const r2 = secondInstance([fixture, "--new-window"]);
  console.log("SECOND_WINDOW_EXIT", r2.status);
  await waitPages(2);
  console.log("AFTER_WINDOW_PAGES", (await realPages()).length);

  const r3 = secondInstance(["--select", path.join(fixture, "notes.txt")]);
  console.log("SECOND_SELECT_EXIT", r3.status);
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 3, null, {
    timeout: 10000,
  });
  await page.getByTestId("status-summary").filter({ hasText: "1 selected" }).waitFor();
  console.log("PASS --select opens the parent folder and selects the file");
  console.log("CLI_SMOKE_OK");
} catch (error) {
  console.error(error);
} finally {
  spawnSync("taskkill", ["/IM", "kestrel.exe", "/F"], { stdio: "ignore" });
}
