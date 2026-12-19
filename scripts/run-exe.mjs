#!/usr/bin/env node
// Launches the standalone Kestrel executable built by `pnpm build:exe`
// (target/release/kestrel.exe on Windows, target/release/kestrel on Linux).
// Extra arguments are forwarded to the app: `pnpm start -- --portable`.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exeName = process.platform === "win32" ? "kestrel.exe" : "kestrel";
const exePath = join(ROOT, "target", "release", exeName);

if (!existsSync(exePath)) {
  console.error(`[run-exe] Executable not found: ${exePath}`);
  console.error("[run-exe] Build it first with: pnpm build:exe");
  process.exit(1);
}

const child = spawn(exePath, process.argv.slice(2), {
  cwd: process.cwd(),
  stdio: "inherit",
});

child.on("error", (error) => {
  console.error(`[run-exe] Failed to launch ${exePath}: ${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code ?? 0;
});
