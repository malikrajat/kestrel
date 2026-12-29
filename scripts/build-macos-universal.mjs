#!/usr/bin/env node
// Builds Kestrel for macOS as a UNIVERSAL binary (Apple Silicon arm64 + Intel
// x86_64 in one .app / .dmg). Must be run on macOS with Rust + pnpm installed.
//
// Usage:
//   node scripts/build-macos-universal.mjs            # universal app + dmg
//   node scripts/build-macos-universal.mjs app        # universal .app only
//   node scripts/build-macos-universal.mjs dmg        # universal .dmg only
//   node scripts/build-macos-universal.mjs app,dmg -- --verbose
//
// Also available via package.json: pnpm dist:mac / dist:mac:app / dist:mac:dmg

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = "universal-apple-darwin";
const REQUIRED_RUST_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(command),
    env: process.env,
  });
  return result;
}

function fail(message) {
  console.error(`[dist:mac] ${message}`);
  process.exit(1);
}

if (process.platform !== "darwin") {
  fail(
    "Universal macOS builds must be created on macOS (the Rust linker and Tauri bundler need Xcode Command Line Tools). Run this command on a MacBook / Mac.",
  );
}

const rawArgs = process.argv.slice(2);
const separator = rawArgs.indexOf("--");
const ownArgs = separator === -1 ? rawArgs : rawArgs.slice(0, separator);
const passthrough = separator === -1 ? [] : rawArgs.slice(separator + 1);
const bundles = (ownArgs[0] ?? "app,dmg").replace(/^--bundles=?/, "");

// 1. Ensure both Rust targets are installed so the universal lipo merge works.
const installedTargets = new Set(
  (run("rustup", ["target", "list", "--installed"], { capture: true }).stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean),
);
for (const target of REQUIRED_RUST_TARGETS) {
  if (!installedTargets.has(target)) {
    console.log(`[dist:mac] Installing Rust target ${target}...`);
    const add = run("rustup", ["target", "add", target]);
    if (add.status !== 0) fail(`Could not install Rust target ${target}.`);
  }
}

// 2. Build the frontend and both architecture binaries, then merge + bundle.
console.log(`[dist:mac] Building universal macOS bundles (${bundles}) for ${TARGET}...`);
const env = {
  ...process.env,
  // Do not let a host-only architecture sneak into the universal build.
  MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET ?? "11.0",
};
const build = spawnSync(
  "pnpm",
  [
    "--filter",
    "@kestrel/desktop",
    "tauri",
    "build",
    "--target",
    TARGET,
    "--bundles",
    bundles,
    ...passthrough,
  ],
  { cwd: ROOT, stdio: "inherit", env },
);
if (build.status !== 0) fail("Tauri universal build failed.");

// 3. Verify the produced binary contains both architectures.
const releaseDir = join(ROOT, "target", TARGET, "release");
const candidates = [
  join(releaseDir, "kestrel"),
  join(releaseDir, "bundle", "macos", "Kestrel.app", "Contents", "MacOS", "kestrel"),
];
const binary = candidates.find((candidate) => existsSync(candidate));
if (!binary) {
  fail(`Could not find the built universal binary under ${releaseDir}.`);
}
const lipo = run("lipo", ["-archs", binary], { capture: true });
const arches = new Set((lipo.stdout ?? "").trim().split(/\s+/).filter(Boolean));
for (const required of ["x86_64", "arm64"]) {
  if (!arches.has(required)) {
    fail(
      `Built binary is not universal: missing ${required} (lipo reported: ${[...arches].join(" ") || "none"}).`,
    );
  }
}

const bundleDir = join(releaseDir, "bundle");
const outputs = [];
if (existsSync(bundleDir)) {
  for (const kind of ["macos", "dmg"]) {
    const dir = join(bundleDir, kind);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (entry === "Kestrel.app" || entry.endsWith(".dmg")) {
        outputs.push(join(dir, entry));
      }
    }
  }
}

console.log(`[dist:mac] Universal binary verified: ${[...arches].sort().join(" + ")}`);
if (outputs.length > 0) {
  for (const output of outputs) console.log(`[dist:mac] Output: ${output}`);
} else {
  console.log(`[dist:mac] Bundle directory: ${bundleDir}`);
}
