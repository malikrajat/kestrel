#!/usr/bin/env node
// Generates a CycloneDX 1.5 SBOM for Kestrel from Cargo.lock metadata and
// the pnpm production dependency tree. Output: docs/release/sbom.cdx.json
//
// By default `cargo metadata` may access the registry/cache to fetch missing
// crates (needed on fresh CI runners). Pass `--offline` to forbid network use.
// The timestamp is derived from SOURCE_DATE_EPOCH or the last git commit time
// so repeated generation from the same revision is reproducible.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let offline = false;
let outArg = null;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--offline") offline = true;
  else if (arg === "--out") {
    outArg = args[index + 1];
    index += 1;
    if (!outArg) {
      console.error("generate-sbom: --out requires a file path");
      process.exit(1);
    }
  } else if (arg === "--help" || arg === "-h") {
    console.log("Usage: node scripts/generate-sbom.mjs [--offline] [--out <file>]");
    process.exit(0);
  } else {
    console.error(`generate-sbom: unknown argument: ${arg}`);
    process.exit(1);
  }
}

const appPkg = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/package.json"), "utf8"));
const version = appPkg.version ?? "0.1.0";

function isoNoMillis(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function resolveTimestamp() {
  const rawEpoch = process.env.SOURCE_DATE_EPOCH;
  if (rawEpoch !== undefined && rawEpoch !== "") {
    const epoch = Number(rawEpoch);
    if (!Number.isFinite(epoch)) {
      console.error("generate-sbom: SOURCE_DATE_EPOCH must be a Unix timestamp in seconds");
      process.exit(1);
    }
    return isoNoMillis(new Date(epoch * 1000));
  }
  try {
    const raw = execFileSync("git", ["log", "-1", "--format=%ct"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) {
      return isoNoMillis(new Date(seconds * 1000));
    }
  } catch {
    // Not a git checkout or git is unavailable; fall back to wall clock time.
  }
  return isoNoMillis(new Date());
}

function cargoComponents() {
  const cargoArgs = ["metadata", "--format-version", "1", "--locked"];
  if (offline) cargoArgs.push("--offline");
  const raw = execFileSync("cargo", cargoArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  const meta = JSON.parse(raw);
  const seen = new Set();
  const components = [];
  for (const pkg of meta.packages) {
    if (!pkg.source) continue; // local workspace crates are represented by the root component
    const purl = `pkg:cargo/${pkg.name}@${pkg.version}`;
    if (seen.has(purl)) continue;
    seen.add(purl);
    const license = pkg.license ? pkg.license.trim() : "";
    components.push({
      type: "library",
      name: pkg.name,
      version: pkg.version,
      scope: "required",
      purl,
      ...(license
        ? { licenses: [{ expression: license }] }
        : { licenses: [{ license: { name: "UNKNOWN" } }] }),
    });
  }
  return components;
}

function npmComponents() {
  const proc = spawnSync(
    "pnpm",
    ["--filter", "@kestrel/desktop", "licenses", "list", "--prod", "--json"],
    { cwd: root, encoding: "utf8", shell: process.platform === "win32" },
  );
  if (proc.status !== 0) throw new Error(`pnpm licenses failed: ${proc.stderr}`);
  const data = JSON.parse(proc.stdout);
  const seen = new Set();
  const components = [];
  for (const [license, entries] of Object.entries(data)) {
    for (const entry of entries) {
      const versions = Array.isArray(entry.versions) ? entry.versions : [];
      for (const pkgVersion of versions) {
        const purl = `pkg:npm/${encodeURIComponent(entry.name)}@${pkgVersion}`;
        if (seen.has(purl)) continue;
        seen.add(purl);
        components.push({
          type: "library",
          name: entry.name,
          version: pkgVersion,
          scope: "required",
          purl,
          ...(license && license !== "UNKNOWN"
            ? { licenses: [{ expression: license }] }
            : { licenses: [{ license: { name: "UNKNOWN" } }] }),
        });
      }
    }
  }
  return components;
}

const rust = cargoComponents();
const npm = npmComponents();
const components = [...rust, ...npm].sort((a, b) =>
  `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
);
const timestamp = resolveTimestamp();
const bom = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  version: 1,
  metadata: {
    timestamp,
    tools: {
      components: [{ type: "application", name: "kestrel-sbom-generator", version: "1.0.0" }],
    },
    authors: [{ name: "Rajat Malik" }],
    component: {
      type: "application",
      "bom-ref": `pkg:generic/kestrel@${version}`,
      name: "Kestrel",
      version,
      licenses: [{ license: { id: "MIT" } }],
      purl: `pkg:generic/kestrel@${version}`,
      externalReferences: [
        { type: "website", url: "https://kestrel.rajatmalik.dev" },
        { type: "vcs", url: "https://github.com/malikrajat/kestrel" },
      ],
    },
  },
  components,
};
const outFile = outArg
  ? path.resolve(process.cwd(), outArg)
  : path.join(root, "docs", "release", "sbom.cdx.json");
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(bom, null, 2)}\n`, "utf8");
const unknown = components.filter((c) => c.licenses?.[0]?.license?.name === "UNKNOWN").length;
console.log(
  `SBOM wrote ${components.length} components (rust=${rust.length}, npm=${npm.length}, unknown-license=${unknown}, timestamp=${timestamp}) -> ${path.relative(root, outFile) || outFile}`,
);
