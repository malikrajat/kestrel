#!/usr/bin/env node
// Verifies everything Microsoft Store / MSIX submission needs before packaging:
// identity config, manifest template, tile assets (with exact PNG dimensions),
// privacy policy, listing metadata, Tauri bundle targets and (when present) the
// last built MSIX hash/size. Pure Node, cross-platform, safe for CI.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MSIX_DIR = path.join(ROOT, "apps", "desktop", "msix");
const TAURI_DIR = path.join(ROOT, "apps", "desktop", "src-tauri");
const BUNDLE_DIR = path.join(ROOT, "target", "release", "bundle", "msix");

const issues = [];
const passed = [];

function check(condition, message) {
  if (condition) passed.push(message);
  else issues.push(message);
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    issues.push(`Cannot parse ${path.relative(ROOT, filePath)}: ${error.message}`);
    return null;
  }
}

function readPngSize(filePath) {
  const buffer = fs.readFileSync(filePath);
  const signature = "89504e470d0a1a0a";
  if (buffer.length < 24 || buffer.subarray(0, 8).toString("hex") !== signature) {
    return null;
  }
  if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function isHttps(value) {
  return typeof value === "string" && value.startsWith("https://");
}

function toMsixVersion(version) {
  const core = String(version ?? "")
    .trim()
    .replace(/^v/i, "")
    .split("+")[0]
    .split("-")[0];
  const parts = core.split(".").map((part) => Number(part));
  if (
    parts.length < 3 ||
    parts.length > 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 65535)
  ) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3] ?? 0].join(".");
}

// 1. Store identity config ----------------------------------------------------
const config = readJson(path.join(MSIX_DIR, "store.config.json"));
if (config) {
  check(
    /^[A-Za-z0-9.-]{3,50}$/.test(config.identityName ?? "") &&
      !String(config.identityName).endsWith("."),
    "store.config.json identityName is a valid package identity name",
  );
  check(/^CN=.+/.test(config.publisher ?? ""), "store.config.json publisher starts with CN=");
  check(Boolean(config.publisherDisplayName), "store.config.json publisherDisplayName is set");
  check(Boolean(config.displayName), "store.config.json displayName is set");
  check(Boolean(config.description), "store.config.json description is set");
  check(config.executable === "kestrel.exe", "store.config.json executable is kestrel.exe");
  check(
    /^#[0-9A-Fa-f]{6}$/.test(config.backgroundColor ?? ""),
    "store.config.json backgroundColor is #RRGGBB",
  );
  check(/^\d+(\.\d+){3}$/.test(config.minWindowsVersion ?? ""), "minWindowsVersion is 4-part");
  check(/^\d+(\.\d+){3}$/.test(config.maxVersionTested ?? ""), "maxVersionTested is 4-part");
  check(isHttps(config.websiteUrl), "websiteUrl is HTTPS");
  check(isHttps(config.supportUrl), "supportUrl is HTTPS");
  check(isHttps(config.privacyPolicyUrl), "privacyPolicyUrl is HTTPS");
}

// 2. Manifest template --------------------------------------------------------
const templatePath = path.join(MSIX_DIR, "AppxManifest.xml.template");
if (fs.existsSync(templatePath)) {
  const template = fs.readFileSync(templatePath, "utf8");
  passed.push("AppxManifest.xml.template exists");
  for (const placeholder of [
    "IDENTITY_NAME",
    "PUBLISHER",
    "VERSION_4",
    "ARCH",
    "DISPLAY_NAME",
    "PUBLISHER_DISPLAY_NAME",
    "DESCRIPTION",
    "APPLICATION_ID",
    "EXECUTABLE",
    "BACKGROUND_COLOR",
    "MIN_WINDOWS_VERSION",
    "MAX_VERSION_TESTED",
  ]) {
    check(template.includes(`{{${placeholder}}}`), `manifest template has {{${placeholder}}}`);
  }
  check(
    template.includes('EntryPoint="Windows.FullTrustApplication"'),
    "manifest uses full-trust Win32 entry point",
  );
  check(template.includes('Name="Windows.Desktop"'), "manifest targets Windows.Desktop");
  check(
    template.includes('Name="internetClient"'),
    "manifest declares internetClient for update checks",
  );
  check(
    template.includes('Name="runFullTrust"'),
    "manifest declares runFullTrust restricted capability",
  );
  check(
    template.includes("Assets\\Square150x150Logo.png"),
    "manifest references Square150x150Logo",
  );
  check(template.includes("Assets\\Square44x44Logo.png"), "manifest references Square44x44Logo");
  check(template.includes("Assets\\StoreLogo.png"), "manifest references StoreLogo");
  check(template.includes("Assets\\Wide310x150Logo.png"), "manifest references Wide310x150Logo");
} else {
  issues.push("AppxManifest.xml.template is missing");
}

// 3. Tile assets with exact dimensions ---------------------------------------
const assetSpecs = [
  ["StoreLogo.png", 50, 50],
  ["Square44x44Logo.png", 44, 44],
  ["Square150x150Logo.png", 150, 150],
  ["Wide310x150Logo.png", 310, 150],
  ["LargeTile.png", 310, 310],
  ["SmallTile.png", 71, 71],
  ["SplashScreen.png", 620, 300],
  ["StoreListingPromo.png", 1240, 600],
];
for (const [name, width, height] of assetSpecs) {
  const assetPath = path.join(MSIX_DIR, "Assets", name);
  if (!fs.existsSync(assetPath)) {
    issues.push(`Missing MSIX asset Assets/${name}`);
    continue;
  }
  const size = readPngSize(assetPath);
  if (!size) {
    issues.push(`Assets/${name} is not a valid PNG`);
    continue;
  }
  check(
    size.width === width && size.height === height,
    `Assets/${name} is ${width}x${height} (found ${size.width}x${size.height})`,
  );
}

// 4. Store readiness docs / metadata -----------------------------------------
const privacyPath = path.join(ROOT, "docs", "legal", "privacy.md");
if (fs.existsSync(privacyPath)) {
  const privacy = fs.readFileSync(privacyPath, "utf8");
  check(/no telemetry/i.test(privacy), "privacy policy states no telemetry");
  check(/rajat/i.test(privacy), "privacy policy names the developer");
  check(/GitHub/i.test(privacy), "privacy policy discloses GitHub update requests");
} else {
  issues.push("docs/legal/privacy.md is missing (required for Store privacy policy URL)");
}

const guidePath = path.join(ROOT, "docs", "release", "microsoft-store.md");
check(fs.existsSync(guidePath), "docs/release/microsoft-store.md submission guide exists");

const listing = readJson(path.join(MSIX_DIR, "store-listing.json"));
if (listing) {
  for (const field of [
    "displayName",
    "shortDescription",
    "description",
    "category",
    "supportUrl",
    "websiteUrl",
    "privacyPolicyUrl",
    "permissionsJustification",
    "screenshots",
  ]) {
    check(Boolean(listing[field]), `store-listing.json has ${field}`);
  }
  check(
    typeof listing.shortDescription === "string" && listing.shortDescription.length <= 270,
    "store-listing.json shortDescription is within 270 characters",
  );
  check(
    typeof listing.description === "string" && listing.description.length <= 10000,
    "store-listing.json description is within 10,000 characters",
  );
  check(
    Array.isArray(listing.screenshots) && listing.screenshots.length >= 1,
    "store-listing.json includes screenshot requirements",
  );
}

// 5. Tauri default bundle configuration: MSI default; NSIS via explicit scripts ---
const tauriConfig = readJson(path.join(TAURI_DIR, "tauri.conf.json"));
if (tauriConfig) {
  const windowsTargets = tauriConfig.bundle?.targets ?? [];
  check(
    Array.isArray(windowsTargets) && !windowsTargets.includes("nsis"),
    "tauri.conf.json default Windows target does not bundle NSIS (NSIS is built explicitly by release scripts)",
  );
  check(!tauriConfig.bundle?.windows?.nsis, "tauri.conf.json has no NSIS configuration");
}
const windowsConfig = readJson(path.join(TAURI_DIR, "tauri.windows.conf.json"));
const windowsOverrideTargets = windowsConfig?.bundle?.targets ?? [];
check(
  Array.isArray(windowsOverrideTargets) &&
    windowsOverrideTargets.includes("msi") &&
    !windowsOverrideTargets.includes("nsis"),
  "tauri.windows.conf.json targets MSI (local fallback); MSIX is built by scripts/build-msix.mjs",
);
const linuxConfig = readJson(path.join(TAURI_DIR, "tauri.linux.conf.json"));
const linuxTargets = linuxConfig?.bundle?.targets ?? [];
check(
  ["appimage", "deb", "rpm"].every((target) => linuxTargets.includes(target)),
  "tauri.linux.conf.json targets appimage, deb and rpm",
);

// 6. Build outputs (when present) --------------------------------------------
const expectedMsixVersion = tauriConfig ? toMsixVersion(tauriConfig.version) : null;
check(
  Boolean(expectedMsixVersion),
  `tauri.conf.json version is a valid MSIX version (${expectedMsixVersion})`,
);
const buildInfoPath = path.join(BUNDLE_DIR, "build-info.json");
if (fs.existsSync(buildInfoPath)) {
  const info = readJson(buildInfoPath);
  if (info) {
    const packagePath = info.path
      ? path.resolve(ROOT, info.path)
      : path.join(BUNDLE_DIR, info.package ?? "");
    check(
      info.version === expectedMsixVersion,
      `built MSIX version matches current project version ${expectedMsixVersion} (found ${info.version})`,
    );
    const expectedPackage = `Kestrel_${expectedMsixVersion}_${info.arch}.msix`;
    check(
      info.package === expectedPackage,
      `built MSIX package name matches Kestrel_${expectedMsixVersion}_<arch>.msix (found ${info.package})`,
    );
    if (fs.existsSync(packagePath)) {
      const bytes = fs.statSync(packagePath).size;
      const hash = createHash("sha256").update(fs.readFileSync(packagePath)).digest("hex");
      check(bytes === info.bytes, "built MSIX size matches build-info.json");
      check(hash === info.sha256, "built MSIX sha256 matches build-info.json");
    } else {
      issues.push(`build-info.json points to a missing MSIX: ${packagePath}`);
    }
  }
} else {
  passed.push("No built MSIX yet (run `pnpm msix` to create one)");
}

// Report ----------------------------------------------------------------------
console.log(`Microsoft Store readiness check: ${passed.length} passed, ${issues.length} failed`);
if (issues.length > 0) {
  for (const issue of issues) console.error(`  ✗ ${issue}`);
  process.exit(1);
}
for (const item of passed) console.log(`  ✓ ${item}`);
console.log("\nStore readiness inputs are valid.");
