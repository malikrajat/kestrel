#!/usr/bin/env node
// Verifies that every declared application version surface agrees. Run:
//   pnpm verify:versions
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const issues = [];
const passed = [];

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}
function json(rel) {
  return JSON.parse(read(rel));
}
function check(condition, message) {
  if (condition) passed.push(message);
  else issues.push(message);
}

const packageVersion = json("package.json").version;
const desktopVersion = json("apps/desktop/package.json").version;
const tauriVersion = json("apps/desktop/src-tauri/tauri.conf.json").version;
const cargoToml = read("Cargo.toml");
const workspaceSection = cargoToml.match(/\[workspace\.package\]([\s\S]*?)(?:\n\[|$)/);
const cargoVersion = workspaceSection?.[1]?.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];
const snapVersion = read("packaging/snap/snapcraft.yaml").match(
  /^version:\s*["']?([^"'\s]+)/m,
)?.[1];

const versions = {
  "package.json": packageVersion,
  "apps/desktop/package.json": desktopVersion,
  "apps/desktop/src-tauri/tauri.conf.json": tauriVersion,
  "Cargo.toml [workspace.package]": cargoVersion,
  "packaging/snap/snapcraft.yaml": snapVersion,
};

const missing = Object.entries(versions)
  .filter(([, value]) => typeof value !== "string" || value.trim() === "")
  .map(([source]) => source);
if (missing.length > 0) issues.push(`Missing version in: ${missing.join(", ")}`);

const expected = packageVersion;
for (const [source, version] of Object.entries(versions)) {
  check(version === expected, `${source} version matches ${expected} (found ${version})`);
}

// Every workspace crate inherits the workspace version; also confirm Cargo.lock
// has the same resolved version for all kestrel-* workspace packages.
const memberCargoFiles = [
  "apps/desktop/src-tauri/Cargo.toml",
  ...fs
    .readdirSync(path.join(root, "crates"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `crates/${entry.name}/Cargo.toml`)
    .filter((rel) => fs.existsSync(path.join(root, rel))),
];
for (const rel of memberCargoFiles) {
  const manifest = read(rel);
  const inherits = /^version\.workspace\s*=\s*true/m.test(manifest);
  const literal = manifest.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (inherits) {
    passed.push(`${rel} inherits the workspace version`);
  } else {
    check(
      literal === expected,
      `${rel} version matches ${expected} (found ${literal ?? "missing"})`,
    );
  }
}

const lock = read("Cargo.lock");
const lockVersions = new Map();
for (const block of lock.split("[[package]]").slice(1)) {
  const name = block.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
  const version = block.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (name && version && (name === "kestrel" || name.startsWith("kestrel-"))) {
    lockVersions.set(name, version);
  }
}
check(lockVersions.size > 0, "Cargo.lock contains workspace package entries");
for (const [name, version] of [...lockVersions.entries()].sort()) {
  check(version === expected, `Cargo.lock ${name} version matches ${expected} (found ${version})`);
}

for (const rel of [
  "apps/desktop/src-tauri/linux/app.kestrel.desktop.metainfo.xml",
  "packaging/flatpak/app.kestrel.desktop.metainfo.xml",
]) {
  const xml = read(rel);
  const latest = xml.match(/<release\b[^>]*\bversion="([^"]+)"/)?.[1];
  check(
    latest === expected,
    `${rel} newest release version matches ${expected} (found ${latest ?? "missing"})`,
  );
}

const buildRs = read("apps/desktop/src-tauri/build.rs");
check(
  !/name="app\.kestrel\.desktop"\s+version="\d+\.\d+\.\d+/.test(buildRs),
  "Windows manifest version in build.rs is derived rather than hard-coded",
);

console.log(`Version parity check: ${passed.length} passed, ${issues.length} failed`);
if (issues.length > 0) {
  for (const issue of issues) console.error(`  - ${issue}`);
  process.exit(1);
}
for (const item of passed) console.log(`  ✓ ${item}`);
console.log(`\nAll version surfaces match ${expected}.`);
