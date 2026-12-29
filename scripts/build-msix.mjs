#!/usr/bin/env node
// Builds the Kestrel MSIX package for Microsoft Store submission (and
// optional local sideloading with --sign). MSIX is the Store package alongside
// the NSIS direct-download/auto-update setup and the Tauri MSI fallback
// (see docs/release/build.md and docs/release/microsoft-store.md).
//
// Usage:
//   node scripts/build-msix.mjs                # build frontend + release exe, then pack MSIX
//   node scripts/build-msix.mjs --skip-build   # reuse target/release/kestrel.exe
//   node scripts/build-msix.mjs --skip-build --exe path/to/kestrel.exe
//   node scripts/build-msix.mjs --skip-build --sign --thumbprint <sha1>
//   node scripts/build-msix.mjs --skip-build --sign --pfx cert.pfx  (password: KESTREL_MSIX_PFX_PASSWORD)
//
// `CARGO_TARGET_DIR` is honored for locating/building the release executable
// (useful when `target/release/kestrel.exe` is held open by a running Kestrel),
// and `--exe <path>` / `KESTREL_RELEASE_EXE` reuses a prebuilt executable.
// MSIX output always stays under target/release/bundle/msix.
//
// Requires Windows 10/11 SDK `makeappx.exe` (found automatically under
// Windows Kits\10\bin or via MAKEAPPX_PATH). Packaging for the Microsoft Store
// does not require signing: Partner Center re-signs submitted packages.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAURI_DIR = path.join(ROOT, "apps", "desktop", "src-tauri");
const MSIX_SRC_DIR = path.join(ROOT, "apps", "desktop", "msix");
const BUNDLE_DIR = path.join(ROOT, "target", "release", "bundle", "msix");
const STAGE_DIR = path.join(BUNDLE_DIR, "stage");

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const argValue = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const argArch = argValue("--arch") ?? process.arch;
const requestedArch = normalizeArch(argArch);
if (!requestedArch) fail(`Unsupported architecture: ${argArch}`);
const targetTriple = requestedArch === "arm64" ? "aarch64-pc-windows-msvc" : undefined;
// Tauri invokes Cargo from apps/desktop/src-tauri, so relative CARGO_TARGET_DIR
// values resolve against that directory. Resolve the same way here so the
// script and `tauri build` share one target tree.
const cargoTargetRoot = process.env.CARGO_TARGET_DIR
  ? path.resolve(TAURI_DIR, process.env.CARGO_TARGET_DIR)
  : path.join(ROOT, "target");
const releaseDir = path.join(cargoTargetRoot, ...(targetTriple ? [targetTriple] : []), "release");
const explicitExe = argValue("--exe") ?? process.env.KESTREL_RELEASE_EXE;
const RELEASE_EXE = explicitExe
  ? path.resolve(ROOT, explicitExe)
  : path.join(releaseDir, "kestrel.exe");

function fail(message) {
  console.error(`\n[build-msix] ERROR: ${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`[build-msix] ${message}`);
}

function isoNoMillis(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function resolveTimestamp() {
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  if (
    process.env.SOURCE_DATE_EPOCH !== undefined &&
    process.env.SOURCE_DATE_EPOCH !== "" &&
    Number.isFinite(epoch)
  ) {
    return isoNoMillis(new Date(epoch * 1000));
  }
  try {
    const raw = execFileSync("git", ["log", "-1", "--format=%ct"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) return isoNoMillis(new Date(seconds * 1000));
  } catch {
    // not a git checkout
  }
  return isoNoMillis(new Date());
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? ROOT,
    stdio: options.capture ? "pipe" : "inherit",
    encoding: "utf8",
    shell: options.shell ?? false,
    env:
      options.cwd === TAURI_DIR
        ? { ...process.env, CARGO_TARGET_DIR: cargoTargetRoot }
        : process.env,
  });
  if (result.error) fail(`failed to run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const details = options.capture
      ? `\nstdout:\n${result.stdout ?? ""}\nstderr:\n${result.stderr ?? ""}`
      : "";
    fail(`${command} ${commandArgs.join(" ")} exited with ${result.status}.${details}`);
  }
  return result;
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function normalizeArch(raw) {
  if (raw === "x64" || raw === "x86_64" || raw === "amd64") return "x64";
  if (raw === "arm64" || raw === "aarch64") return "arm64";
  return null;
}

function findSdkTool(toolName) {
  const envKey = toolName === "makeappx" ? "MAKEAPPX_PATH" : "SIGNTOOL_PATH";
  const fromEnv = process.env[envKey];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const candidates = [];
  const kitRoot = path.join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Windows Kits",
    "10",
    "bin",
  );
  if (fs.existsSync(kitRoot)) {
    const arches = [arch, "x64", "x86"].filter((item, index, list) => list.indexOf(item) === index);
    for (const version of fs.readdirSync(kitRoot)) {
      for (const binArch of arches) {
        const candidate = path.join(kitRoot, version, binArch, `${toolName}.exe`);
        if (fs.existsSync(candidate)) candidates.push({ version, candidate });
      }
    }
  }
  candidates.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  if (candidates[0]) return candidates[0].candidate;
  const located = spawnSync("where", [`${toolName}.exe`], { encoding: "utf8" });
  const firstLine = (located.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (located.status === 0 && firstLine) return firstLine;
  fail(
    `Could not find ${toolName}.exe. Install the Windows 11 SDK (Windows Kits\\10\\bin) or set ${envKey}.`,
  );
}

function fileSha256(filePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function toMsixVersion(version) {
  const withoutMetadata = version.trim().replace(/^v/i, "").split("+")[0];
  const core = withoutMetadata.split("-")[0];
  const parts = core.split(".").map((part) => Number(part));
  if (
    parts.length < 3 ||
    parts.length > 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 65535)
  ) {
    fail(`Version "${version}" cannot be converted to a 4-part MSIX version.`);
  }
  return [parts[0], parts[1], parts[2], parts[3] ?? 0].join(".");
}

if (process.platform !== "win32") {
  fail("MSIX packaging requires Windows (makeappx.exe from the Windows SDK).");
}

const arch = requestedArch;

const tauriConfig = JSON.parse(fs.readFileSync(path.join(TAURI_DIR, "tauri.conf.json"), "utf8"));
const storeConfig = JSON.parse(
  fs.readFileSync(path.join(MSIX_SRC_DIR, "store.config.json"), "utf8"),
);
const version = argValue("--version") ?? tauriConfig.version;
const msixVersion = toMsixVersion(version);

const config = {
  ...storeConfig,
  identityName: process.env.KESTREL_MSIX_IDENTITY ?? storeConfig.identityName,
  publisher: process.env.KESTREL_MSIX_PUBLISHER ?? storeConfig.publisher,
  publisherDisplayName:
    process.env.KESTREL_MSIX_PUBLISHER_DISPLAY_NAME ?? storeConfig.publisherDisplayName,
};

// Manifest/Store identity validation (fail early with actionable messages).
if (!/^[A-Za-z0-9.-]{3,50}$/.test(config.identityName) || config.identityName.endsWith(".")) {
  fail(
    `identityName "${config.identityName}" is invalid. Use the Package/Identity/Name from Partner Center (3-50 chars: letters, digits, dots, dashes).`,
  );
}
if (!/^CN=.+/.test(config.publisher) || /["'<>&]/.test(config.publisher)) {
  fail(
    `publisher "${config.publisher}" must be a certificate subject starting with CN= (copy Package/Identity/Publisher from Partner Center).`,
  );
}
if (!config.displayName || !config.description || !config.executable) {
  fail("store.config.json is missing displayName, description or executable.");
}
if (!/^#[0-9A-Fa-f]{6}$/.test(config.backgroundColor)) {
  fail(`backgroundColor "${config.backgroundColor}" must be a #RRGGBB color.`);
}
if (!/^\d+(\.\d+){3}$/.test(config.minWindowsVersion)) {
  fail(`minWindowsVersion "${config.minWindowsVersion}" must be a 4-part Windows version.`);
}
const skipBuild = flags.has("--skip-build") || Boolean(explicitExe);
if (!fs.existsSync(RELEASE_EXE) && skipBuild) {
  fail(`Release executable not found at ${RELEASE_EXE}. Run without --skip-build first.`);
}

if (!skipBuild) {
  log("Building frontend (embedded by the Tauri custom-protocol feature)…");
  if (process.platform === "win32") {
    run(process.env.ComSpec ?? "cmd.exe", [
      "/d",
      "/s",
      "/c",
      "pnpm --filter @kestrel/desktop build",
    ]);
  } else {
    run("pnpm", ["--filter", "@kestrel/desktop", "build"]);
  }
  log(
    `Building release executable (cargo build --release -p kestrel-desktop --features custom-protocol${
      targetTriple ? ` --target ${targetTriple}` : ""
    })…`,
  );
  run(
    "cargo",
    [
      "build",
      "--release",
      "-p",
      "kestrel-desktop",
      "--features",
      "custom-protocol",
      ...(targetTriple ? ["--target", targetTriple] : []),
    ],
    { cwd: TAURI_DIR },
  );
}

if (!fs.existsSync(RELEASE_EXE)) fail(`Release executable not found at ${RELEASE_EXE}.`);

const requiredAssets = [
  "StoreLogo.png",
  "Square44x44Logo.png",
  "Square150x150Logo.png",
  "Wide310x150Logo.png",
  "LargeTile.png",
  "SmallTile.png",
  "SplashScreen.png",
];
for (const asset of requiredAssets) {
  const assetPath = path.join(MSIX_SRC_DIR, "Assets", asset);
  if (!fs.existsSync(assetPath)) {
    fail(`Missing MSIX asset ${asset}. Regenerate with "python scripts/generate_msix_assets.py".`);
  }
}

const templatePath = path.join(MSIX_SRC_DIR, "AppxManifest.xml.template");
const template = fs.readFileSync(templatePath, "utf8");
const replacements = {
  IDENTITY_NAME: config.identityName,
  PUBLISHER: config.publisher,
  VERSION_4: msixVersion,
  ARCH: arch,
  DISPLAY_NAME: config.displayName,
  PUBLISHER_DISPLAY_NAME: config.publisherDisplayName,
  DESCRIPTION: config.description,
  MIN_WINDOWS_VERSION: config.minWindowsVersion,
  MAX_VERSION_TESTED: config.maxVersionTested,
  APPLICATION_ID: config.applicationId,
  EXECUTABLE: config.executable,
  BACKGROUND_COLOR: config.backgroundColor,
  SHORT_NAME: config.shortName ?? config.displayName,
};
let manifest = template;
for (const [key, value] of Object.entries(replacements)) {
  manifest = manifest.replaceAll(`{{${key}}}`, xmlEscape(value));
}
const unresolved = manifest.match(/\{\{[A-Z0-9_]+\}\}/g);
if (unresolved) fail(`Unresolved manifest placeholders: ${unresolved.join(", ")}`);

fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });
fs.copyFileSync(RELEASE_EXE, path.join(STAGE_DIR, config.executable));
fs.cpSync(path.join(MSIX_SRC_DIR, "Assets"), path.join(STAGE_DIR, "Assets"), { recursive: true });
fs.writeFileSync(path.join(STAGE_DIR, "AppxManifest.xml"), manifest, "utf8");

const makeappx = findSdkTool("makeappx");
fs.mkdirSync(BUNDLE_DIR, { recursive: true });
const outputName = `Kestrel_${msixVersion}_${arch}.msix`;
const outputPath = path.join(BUNDLE_DIR, outputName);
log(`Packing ${outputName} with ${makeappx}…`);
run(makeappx, ["pack", "/d", STAGE_DIR, "/p", outputPath, "/o"]);

if (!fs.existsSync(outputPath)) fail(`makeappx reported success but ${outputPath} is missing.`);

if (flags.has("--sign")) {
  const signtool = findSdkTool("signtool");
  const pfx = process.env.KESTREL_MSIX_PFX ?? argValue("--pfx");
  const thumbprint = process.env.KESTREL_MSIX_CERT_THUMBPRINT ?? argValue("--thumbprint");
  const timestampUrl = "http://timestamp.digicert.com";
  if (pfx) {
    const password = process.env.KESTREL_MSIX_PFX_PASSWORD ?? "";
    log("Signing MSIX with PFX certificate…");
    run(signtool, [
      "sign",
      "/fd",
      "SHA256",
      "/f",
      pfx,
      ...(password ? ["/p", password] : []),
      "/tr",
      timestampUrl,
      "/td",
      "SHA256",
      outputPath,
    ]);
  } else if (thumbprint) {
    log("Signing MSIX with certificate thumbprint…");
    run(signtool, [
      "sign",
      "/fd",
      "SHA256",
      "/sha1",
      thumbprint,
      "/tr",
      timestampUrl,
      "/td",
      "SHA256",
      outputPath,
    ]);
  } else {
    fail(
      "--sign requires --thumbprint <sha1> (CurrentUser\\My code-signing cert) or --pfx <file> (password via KESTREL_MSIX_PFX_PASSWORD). Store submissions do not need signing.",
    );
  }
}

const bytes = fs.statSync(outputPath).size;
const sha256 = fileSha256(outputPath);
fs.writeFileSync(`${outputPath}.sha256`, `${sha256}  ${outputName}\n`, "utf8");
const buildInfo = {
  package: outputName,
  path: path.relative(ROOT, outputPath).replaceAll("\\", "/"),
  identityName: config.identityName,
  publisher: config.publisher,
  version: msixVersion,
  arch,
  bytes,
  sha256,
  signed: flags.has("--sign"),
  builtAt: resolveTimestamp(),
};
fs.writeFileSync(
  path.join(BUNDLE_DIR, "build-info.json"),
  `${JSON.stringify(buildInfo, null, 2)}\n`,
  "utf8",
);

log(`MSIX created: ${outputPath}`);
log(`Size: ${(bytes / 1024 / 1024).toFixed(2)} MiB (${bytes} bytes)`);
log(`SHA-256: ${sha256}`);
if (
  config.publisher === storeConfig.publisher &&
  config.identityName === storeConfig.identityName
) {
  log(
    "Note: using the default development identity. Before Store submission copy Package/Identity/Name and Package/Identity/Publisher from Partner Center into apps/desktop/msix/store.config.json.",
  );
}
if (!flags.has("--sign")) {
  log(
    "Package is unsigned (expected for Store upload — Partner Center re-signs). For local sideload testing re-run with --sign.",
  );
}
