#!/usr/bin/env node
// Generates a CycloneDX 1.5 SBOM for Kestrel from Cargo.lock metadata and
// the pnpm production dependency tree. Output: docs/release/sbom.cdx.json
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appPkg = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/package.json"), "utf8"));
const version = appPkg.version ?? "0.1.0";

function cargoComponents() {
  const raw = execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--locked", "--offline"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    },
  );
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
const bom = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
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
const outFile = path.join(root, "docs", "release", "sbom.cdx.json");
fs.writeFileSync(outFile, `${JSON.stringify(bom, null, 2)}\n`, "utf8");
const unknown = components.filter((c) => c.licenses?.[0]?.license?.name === "UNKNOWN").length;
console.log(
  `SBOM wrote ${components.length} components (rust=${rust.length}, npm=${npm.length}, unknown-license=${unknown}) -> ${path.relative(root, outFile)}`,
);
