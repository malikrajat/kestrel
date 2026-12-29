#!/usr/bin/env node
// Verifies that all declared application versions agree and, for tag builds,
// that the pushed release tag matches the declared version. Run locally:
//   node scripts/check-release-version.mjs
//   node scripts/check-release-version.mjs --tag v2.0.0
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`release-version: ${message}`);
  process.exit(1);
}

function readJson(relativePath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));
  } catch (error) {
    fail(`cannot read ${relativePath}: ${error.message}`);
  }
}

const args = process.argv.slice(2);
let tag = null;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--tag") {
    tag = args[index + 1] ?? null;
    index += 1;
    if (!tag) fail("--tag requires a value");
  } else if (arg === "--help" || arg === "-h") {
    console.log("Usage: node scripts/check-release-version.mjs [--tag <vX.Y.Z[-beta.N]>]");
    process.exit(0);
  } else {
    fail(`unknown argument: ${arg}`);
  }
}
if (!tag && process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME) {
  tag = process.env.GITHUB_REF_NAME;
}

const rootPackage = readJson("package.json");
const desktopPackage = readJson("apps/desktop/package.json");
const tauriConfig = readJson("apps/desktop/src-tauri/tauri.conf.json");
const cargoToml = fs.readFileSync(path.join(root, "Cargo.toml"), "utf8");
const workspaceSection = cargoToml.match(/\[workspace\.package\]([\s\S]*?)(?:\n\[|$)/);
const cargoVersion = workspaceSection?.[1]?.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];

const versions = {
  "package.json": rootPackage.version,
  "apps/desktop/package.json": desktopPackage.version,
  "apps/desktop/src-tauri/tauri.conf.json": tauriConfig.version,
  "Cargo.toml [workspace.package]": cargoVersion,
};
const missing = Object.entries(versions)
  .filter(([, version]) => typeof version !== "string" || version.trim() === "")
  .map(([source]) => source);
if (missing.length > 0) fail(`missing version in: ${missing.join(", ")}`);
const declared = new Set(Object.values(versions));
if (declared.size !== 1) {
  const detail = Object.entries(versions)
    .map(([source, version]) => `  ${source}: ${version}`)
    .join("\n");
  fail(`version mismatch across release manifests:\n${detail}`);
}
const version = versions["package.json"];

if (tag) {
  const match = tag.match(/^v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?)$/);
  if (!match) {
    fail(`tag "${tag}" must look like vX.Y.Z, vX.Y.Z-beta.N or vX.Y.Z-rc.N`);
  }
  const tagVersion = match[1];
  const baseVersion = tagVersion.split("-")[0];
  if (tagVersion === version) {
    // exact match, including any pre-release declared in package manifests
  } else if (
    version === baseVersion &&
    /^-(?:alpha|beta|rc)\.\d+$/.test(tagVersion.slice(baseVersion.length))
  ) {
    // pre-release tag for the declared base version, e.g. v2.0.0-beta.1
  } else {
    fail(`tag "${tag}" does not match declared application version "${version}"`);
  }
  console.log(`Release version ${version} matches tag ${tag}.`);
} else {
  console.log(`Release version ${version} is consistent across all manifests (no tag to check).`);
}
