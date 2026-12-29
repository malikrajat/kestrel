#!/usr/bin/env node
// Writes SHA-256 checksums for built installers and copies the SBOM beside
// them for publishing. Run after Tauri / MSIX packaging: pnpm checksums
//
// Pass `--platform <windows|linux|macos>` in multi-platform release jobs so
// each platform publishes uniquely named checksum and SBOM assets
// (`checksums-<platform>.sha256`, `sbom-<platform>.cdx.json`) instead of
// colliding on the legacy shared names.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let platform = null;
let sbomArg = null;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--platform") {
    platform = args[index + 1] ?? null;
    index += 1;
    if (!platform || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(platform)) {
      console.error("release-checksums: --platform requires a simple identifier (e.g. windows)");
      process.exit(1);
    }
  } else if (arg === "--sbom") {
    sbomArg = args[index + 1] ?? null;
    index += 1;
    if (!sbomArg) {
      console.error("release-checksums: --sbom requires a file path");
      process.exit(1);
    }
  } else if (arg === "--help" || arg === "-h") {
    console.log("Usage: node scripts/release-checksums.mjs [--platform <name>] [--sbom <file>]");
    process.exit(0);
  } else {
    console.error(`release-checksums: unknown argument: ${arg}`);
    process.exit(1);
  }
}
const suffix = platform ? `-${platform}` : "";
const checksumName = `checksums${suffix}.sha256`;
const sbomName = `sbom${suffix}.cdx.json`;

// Host builds use target/release/bundle; the macOS universal build uses
// target/universal-apple-darwin/release/bundle.
const bundleDirs = [
  path.join(root, "target", "release", "bundle"),
  path.join(root, "target", "universal-apple-darwin", "release", "bundle"),
].filter((dir) => fs.existsSync(dir));
const extensions = new Set([".exe", ".msix", ".msi", ".appimage", ".deb", ".rpm", ".dmg", ".pkg"]);

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const sbomSource = sbomArg
  ? path.resolve(process.cwd(), sbomArg)
  : path.join(root, "docs", "release", "sbom.cdx.json");
let total = 0;
for (const bundleDir of bundleDirs) {
  const artifacts = walk(bundleDir)
    .filter((file) => {
      const lower = file.toLowerCase();
      if (lower.endsWith(".sig") || lower.endsWith(".asc")) return false;
      return [...extensions].some((ext) => lower.endsWith(ext));
    })
    .sort();

  if (artifacts.length === 0) continue;
  const lines = [];
  for (const file of artifacts) {
    const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const rel = path.relative(bundleDir, file).replaceAll("\\", "/");
    lines.push(`${hash}  ${rel}`);
    console.log(`${hash}  ${rel}`);
  }
  const outFile = path.join(bundleDir, checksumName);
  fs.writeFileSync(outFile, `${lines.join("\n")}\n`, "utf8");
  if (fs.existsSync(sbomSource)) {
    const sbomDestination = path.join(bundleDir, sbomName);
    if (path.resolve(sbomSource) !== path.resolve(sbomDestination)) {
      fs.copyFileSync(sbomSource, sbomDestination);
    }
    console.log(`Copied SBOM -> ${path.relative(root, path.join(bundleDir, sbomName))}`);
  }
  console.log(`Wrote ${path.relative(root, outFile)} (${artifacts.length} artifacts)`);
  total += artifacts.length;
}

if (total === 0) {
  console.error(`No installer artifacts found under: ${bundleDirs.join(", ") || "target"}`);
  process.exit(1);
}
