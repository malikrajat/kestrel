#!/usr/bin/env node
// Generates or verifies the Phase 13.09 signed update manifest
// (`update-manifest.json`, contract in docs/release/update-manifest.schema.json).
//
// Sign mode (default):
//   UPDATE_SIGNING_KEY=<base64 PKCS#8 DER or base64/hex raw 32-byte seed> \
//   node scripts/update-manifest.mjs [--artifacts <dir> ...] [--out <file>]
//
// Verify mode:
//   UPDATE_PUBLIC_KEY=<base64/hex raw 32-byte key or SPKI DER> \
//   node scripts/update-manifest.mjs --verify --manifest <file> \
//     [--artifacts <dir> ...]
//
// The Ed25519 manifest signature covers the canonical JSON body (all fields
// except `manifestSignature`, compact, object keys sorted lexicographically).
// Each platform's `signature` covers the raw 32-byte SHA-256 digest of that
// artifact. Kestrel verifies both before trusting an update
// (apps/desktop/src-tauri/src/update_signing.rs).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const ARTIFACT_EXTENSIONS = [".exe", ".msix", ".msi", ".appimage", ".deb", ".rpm", ".dmg", ".pkg"];
const REPOSITORY = (process.env.GITHUB_REPOSITORY || "malikrajat/kestrel").trim();

function fail(message) {
  console.error(`update-manifest: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    verify: false,
    artifacts: [],
    out: null,
    manifest: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--verify") options.verify = true;
    else if (arg === "--artifacts") {
      const value = argv[++i];
      if (!value) fail("--artifacts requires a directory");
      options.artifacts.push(value);
    } else if (arg === "--out") {
      options.out = argv[++i];
      if (!options.out) fail("--out requires a file path");
    } else if (arg === "--manifest") {
      options.manifest = argv[++i];
      if (!options.manifest) fail("--manifest requires a file path");
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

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

function defaultArtifactDirs() {
  const candidates = [
    path.join(root, "target", "release", "bundle"),
    path.join(root, "target", "universal-apple-darwin", "release", "bundle"),
  ];
  const existing = candidates.filter((dir) => fs.existsSync(dir));
  return existing.length > 0 ? existing : [];
}

function artifactKind(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".appimage")) return "appimage";
  for (const ext of ARTIFACT_EXTENSIONS) {
    if (lower.endsWith(ext)) return ext.slice(1);
  }
  return "other";
}

function platformKey(name, kind) {
  const lower = name.toLowerCase();
  const arm64 = lower.includes("arm64") || lower.includes("aarch64");
  if (["exe", "msix", "msi"].includes(kind)) {
    return arm64 ? "windows-aarch64" : "windows-x86_64";
  }
  if (["appimage", "deb", "rpm"].includes(kind)) {
    return arm64 ? "linux-aarch64" : "linux-x86_64";
  }
  if (["dmg", "pkg"].includes(kind)) return "macos-universal";
  return null;
}

// Lower score wins inside a platform. NSIS EXE is the desktop/auto-update
// primary, MSI the fallback, MSIX for Store/Store-style installs; AppImage is
// the Linux primary; universal DMG is the macOS primary.
function artifactPreference(kind, name) {
  const lower = name.toLowerCase();
  if (kind === "exe") return 10;
  if (kind === "msi") return 20;
  if (kind === "msix") return 30;
  if (kind === "appimage") return 10;
  if (kind === "deb") return 20;
  if (kind === "rpm") return 30;
  if (kind === "dmg") return lower.includes("universal") ? 10 : 15;
  if (kind === "pkg") return 25;
  return 100;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function decodeKey(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return null;
  if (trimmed.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  return Buffer.from(trimmed, "base64");
}

function privateKeyFromEnv() {
  const raw = decodeKey(process.env.UPDATE_SIGNING_KEY);
  if (!raw || raw.length === 0) {
    fail(
      "UPDATE_SIGNING_KEY is required for signing (base64 PKCS#8 DER or base64/hex 32-byte seed)",
    );
  }
  let der = raw;
  if (raw.length === 32) der = Buffer.concat([PKCS8_ED25519_PREFIX, raw]);
  else if (!raw.subarray(0, PKCS8_ED25519_PREFIX.length).equals(PKCS8_ED25519_PREFIX)) {
    fail("UPDATE_SIGNING_KEY is not an Ed25519 PKCS#8 DER key or 32-byte seed");
  }
  try {
    return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  } catch (error) {
    fail(`UPDATE_SIGNING_KEY could not be parsed: ${error.message}`);
  }
}

function publicKeyFromEnv() {
  const raw = decodeKey(process.env.UPDATE_PUBLIC_KEY);
  if (!raw || raw.length === 0) {
    fail("UPDATE_PUBLIC_KEY is required for --verify (base64/hex raw 32-byte key or SPKI DER)");
  }
  let der;
  if (raw.length === 32) der = Buffer.concat([SPKI_ED25519_PREFIX, raw]);
  else if (
    raw.length === SPKI_ED25519_PREFIX.length + 32 &&
    raw.subarray(0, SPKI_ED25519_PREFIX.length).equals(SPKI_ED25519_PREFIX)
  ) {
    der = raw;
  } else {
    fail("UPDATE_PUBLIC_KEY is not an Ed25519 raw 32-byte key or SPKI DER key");
  }
  try {
    return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
  } catch (error) {
    fail(`UPDATE_PUBLIC_KEY could not be parsed: ${error.message}`);
  }
}

function sha256Bytes(bytes) {
  return crypto.createHash("sha256").update(bytes).digest();
}

function signDigest(privateKey, digestBytes) {
  return crypto.sign(null, digestBytes, privateKey).toString("base64");
}

function verifyDigest(publicKey, digestBytes, signatureB64) {
  try {
    return crypto.verify(null, digestBytes, publicKey, Buffer.from(signatureB64, "base64"));
  } catch {
    return false;
  }
}

function buildManifest(options) {
  const privateKey = privateKeyFromEnv();
  const packageVersion = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ).version;
  const tag = (
    process.env.KESTREL_TAG ||
    process.env.GITHUB_REF_NAME ||
    `v${packageVersion}`
  ).trim();
  const tagVersion = tag.replace(/^v/i, "");
  const version = process.env.KESTREL_VERSION || tagVersion;
  if (!/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version)) {
    fail(`release tag "${tag}" does not contain a valid semantic version`);
  }
  const channel = process.env.KESTREL_CHANNEL || (tag.includes("-") ? "beta" : "stable");
  const publishedAt =
    process.env.KESTREL_PUBLISHED_AT || new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const artifactDirs = options.artifacts.length > 0 ? options.artifacts : defaultArtifactDirs();
  if (artifactDirs.length === 0) fail("no artifact directories found (pass --artifacts <dir>)");

  const candidates = [];
  for (const dir of artifactDirs) {
    const absolute = path.resolve(dir);
    for (const file of walk(absolute)) {
      const name = path.basename(file);
      const kind = artifactKind(name);
      if (kind === "other") continue;
      const key = platformKey(name, kind);
      if (!key) continue;
      candidates.push({
        file,
        name,
        kind,
        key,
        preference: artifactPreference(kind, name),
      });
    }
  }
  if (candidates.length === 0)
    fail(`no installer artifacts found under: ${artifactDirs.join(", ")}`);

  const platforms = {};
  const chosen = new Map();
  for (const candidate of candidates.sort(
    (a, b) => a.preference - b.preference || a.name.localeCompare(b.name),
  )) {
    if (chosen.has(candidate.key)) continue;
    chosen.set(candidate.key, candidate);
    const bytes = fs.readFileSync(candidate.file);
    const digest = sha256Bytes(bytes);
    platforms[candidate.key] = {
      url: `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(candidate.name)}`,
      signature: signDigest(privateKey, digest),
      sizeBytes: bytes.length,
      sha256: digest.toString("hex"),
    };
    console.log(
      `[${candidate.key}] ${candidate.name} (${bytes.length} bytes, sha256 ${digest.toString("hex")})`,
    );
  }

  const body = {
    schemaVersion: 1,
    version,
    channel,
    publishedAt,
    notes: process.env.KESTREL_RELEASE_NOTES || "",
    mandatory: process.env.KESTREL_MANDATORY === "1",
    rollbackFrom: (process.env.KESTREL_ROLLBACK_FROM || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    platforms,
  };
  const manifestSignature = crypto
    .sign(null, Buffer.from(canonicalJson(body), "utf8"), privateKey)
    .toString("base64");
  const manifest = { ...body, manifestSignature };
  const outFile = options.out
    ? path.resolve(options.out)
    : path.join(path.resolve(artifactDirs[0]), "update-manifest.json");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    `Wrote ${outFile} (tag ${tag}, channel ${channel}, ${Object.keys(platforms).length} platform(s))`,
  );
}

function verifyManifest(options) {
  const publicKey = publicKeyFromEnv();
  const manifestPath = options.manifest
    ? path.resolve(options.manifest)
    : path.join(defaultArtifactDirs()[0] || "", "update-manifest.json");
  if (!fs.existsSync(manifestPath)) fail(`manifest not found: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (typeof manifest.manifestSignature !== "string") fail("manifestSignature is missing");
  const body = { ...manifest };
  delete body.manifestSignature;
  const canonical = canonicalJson(body);
  const manifestOk = crypto.verify(
    null,
    Buffer.from(canonical, "utf8"),
    publicKey,
    Buffer.from(manifest.manifestSignature, "base64"),
  );
  if (!manifestOk) fail("manifestSignature verification failed");
  console.log("manifest signature: OK");

  const dirs = options.artifacts.length > 0 ? options.artifacts : defaultArtifactDirs();
  const files = new Map();
  for (const dir of dirs) {
    for (const file of walk(path.resolve(dir))) files.set(path.basename(file), file);
  }
  let verified = 0;
  for (const [key, platform] of Object.entries(manifest.platforms || {})) {
    if (!/^https:\/\/github\.com\//.test(platform.url)) fail(`${key}: URL must be HTTPS GitHub`);
    if (!/^[a-f0-9]{64}$/.test(platform.sha256)) fail(`${key}: invalid sha256`);
    if (!Number.isInteger(platform.sizeBytes) || platform.sizeBytes <= 0)
      fail(`${key}: invalid sizeBytes`);
    const name = decodeURIComponent(platform.url.split("/").pop());
    const file = files.get(name);
    if (!file) {
      if (options.artifacts.length > 0) fail(`${key}: artifact ${name} not found`);
      console.log(`${key}: artifact ${name} not present locally (signature format checked only)`);
      if (!/^[A-Za-z0-9+/=]{88}$/.test(platform.signature))
        fail(`${key}: invalid signature encoding`);
      continue;
    }
    const bytes = fs.readFileSync(file);
    const digest = sha256Bytes(bytes);
    if (bytes.length !== platform.sizeBytes) fail(`${key}: size mismatch for ${name}`);
    if (digest.toString("hex") !== platform.sha256) fail(`${key}: sha256 mismatch for ${name}`);
    if (!verifyDigest(publicKey, digest, platform.signature)) {
      fail(`${key}: artifact signature verification failed for ${name}`);
    }
    console.log(`${key}: ${name} signature OK`);
    verified += 1;
  }
  console.log(`Verified ${verified} artifact(s) plus manifest signature.`);
}

const options = parseArgs(process.argv.slice(2));
if (options.verify) verifyManifest(options);
else buildManifest(options);
