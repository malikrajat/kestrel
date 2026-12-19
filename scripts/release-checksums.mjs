#!/usr/bin/env node
// Writes SHA-256 checksums for built installers and copies the SBOM beside
// them for publishing. Run after Tauri / MSIX packaging: pnpm checksums
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundleDir = path.join(root, "target", "release", "bundle");
const extensions = new Set([".exe", ".msix", ".msi", ".appimage", ".deb", ".rpm"]);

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

const artifacts = walk(bundleDir)
  .filter((file) => {
    const lower = file.toLowerCase();
    if (lower.endsWith(".sig") || lower.endsWith(".asc")) return false;
    return [...extensions].some((ext) => lower.endsWith(ext));
  })
  .sort();

if (artifacts.length === 0) {
  console.error(`No installer artifacts found under ${bundleDir}`);
  process.exit(1);
}

const lines = [];
for (const file of artifacts) {
  const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const rel = path.relative(bundleDir, file).replaceAll("\\", "/");
  lines.push(`${hash}  ${rel}`);
  console.log(`${hash}  ${rel}`);
}
const outFile = path.join(bundleDir, "checksums.sha256");
fs.writeFileSync(outFile, `${lines.join("\n")}\n`, "utf8");

const sbomSource = path.join(root, "docs", "release", "sbom.cdx.json");
if (fs.existsSync(sbomSource)) {
  fs.copyFileSync(sbomSource, path.join(bundleDir, "sbom.cdx.json"));
  console.log("Copied SBOM -> target/release/bundle/sbom.cdx.json");
}
console.log(`Wrote ${path.relative(root, outFile)} (${artifacts.length} artifacts)`);
