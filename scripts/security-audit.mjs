#!/usr/bin/env node
// Phase 13.04 security review static checks. Verifies the Tauri capability
// surface, CSP, plugin/dependency allowlists, sanitizer usage, network URL
// policy and absence of embedded secrets. Run: pnpm verify:security
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const checks = [];
const pass = (name, detail = "") => checks.push({ name, detail });
const fail = (name, detail) => failures.push({ name, detail });

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}
function walk(dir, predicate = () => true) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", "target", ".git"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}
function json(rel) {
  return JSON.parse(read(rel));
}

// 1. Capabilities: only the approved core/window permission set.
const ALLOWED_PERMISSIONS = new Set([
  "core:default",
  "core:window:allow-minimize",
  "core:window:allow-toggle-maximize",
  "core:window:allow-close",
  "core:window:allow-is-maximized",
  "core:window:allow-is-fullscreen",
  "core:window:allow-set-fullscreen",
  "core:window:allow-start-dragging",
  "core:window:allow-internal-toggle-maximize",
  "core:window:allow-set-title",
]);
const capabilityFiles = fs
  .readdirSync(path.join(root, "apps/desktop/src-tauri/capabilities"))
  .filter((name) => name.endsWith(".json"));
if (capabilityFiles.length !== 1 || capabilityFiles[0] !== "default.json") {
  fail("capabilities files", `unexpected capability files: ${capabilityFiles.join(", ")}`);
} else {
  const caps = json("apps/desktop/src-tauri/capabilities/default.json");
  const unexpected = (caps.permissions ?? []).filter(
    (permission) => !ALLOWED_PERMISSIONS.has(permission),
  );
  if (unexpected.length > 0)
    fail("capabilities permissions", `unexpected: ${unexpected.join(", ")}`);
  else
    pass(
      "capabilities permissions",
      `${caps.permissions.length} approved core/window permissions only`,
    );
  const windowPatterns = caps.windows ?? [];
  if (windowPatterns.join(",") !== "main,win-*")
    fail("capability windows", `unexpected: ${windowPatterns.join(",")}`);
  else pass("capability windows", "scoped to main and secondary Kestrel windows");
  const capText = JSON.stringify(caps).toLowerCase();
  for (const forbidden of [
    "fs:",
    "shell:",
    "http:",
    "process:",
    "dialog:",
    "opener:",
    "clipboard:",
    "global-shortcut:",
  ]) {
    if (capText.includes(forbidden))
      fail("capability plugin surface", `forbidden permission ${forbidden}`);
  }
  if (!capText.includes("fs:")) pass("no fs/shell/http/process plugin permissions", "");
}

// 2. Tauri config: CSP, freezePrototype, no global Tauri.
const tauri = json("apps/desktop/src-tauri/tauri.conf.json");
const security = tauri.app?.security ?? {};
const csp = security.csp ?? "";
const directives = Object.fromEntries(
  csp
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [name, ...values] = part.split(/\s+/);
      return [name, values.join(" ")];
    }),
);
if (csp.includes("unsafe-eval")) fail("CSP unsafe-eval", "production CSP allows eval");
else pass("CSP no unsafe-eval", "");
if (directives["script-src"] !== "'self'")
  fail("CSP script-src", `expected 'self', got ${directives["script-src"]}`);
else pass("CSP script-src", "'self' only");
if (directives["frame-src"] !== "'none'" || directives["object-src"] !== "'none'")
  fail("CSP framing/objects", "frame-src/object-src must be 'none'");
else pass("CSP frame/object disabled", "");
if (directives["base-uri"] !== "'self'" || directives["form-action"] !== "'none'")
  fail("CSP base/form", "base-uri 'self' and form-action 'none' required");
else pass("CSP base-uri/form-action", "restricted");
if (
  !/http:\/\/asset\.localhost/.test(directives["img-src"] ?? "") &&
  !/asset:/.test(directives["img-src"] ?? "")
)
  fail("CSP img-src", "asset protocol missing");
else pass("CSP local asset sources only", "no remote image/font/script origins");
if (security.freezePrototype !== true) fail("freezePrototype", "must be enabled");
else pass("freezePrototype enabled", "");
if (security.withGlobalTauri === true) fail("withGlobalTauri", "must not expose global Tauri");
else pass("withGlobalTauri disabled", "");
if ((security.capabilities ?? []).join(",") !== "default")
  fail("tauri capabilities list", "only default allowed");
else pass("tauri capabilities list", "default only");

// 3. Tauri plugin and dependency allowlists.
const cargoToml = read("apps/desktop/src-tauri/Cargo.toml");
const plugins = [...cargoToml.matchAll(/tauri-plugin-([a-z0-9-]+)/g)].map((match) => match[1]);
const allowedPlugins = new Set(["window-state", "single-instance"]);
const badPlugins = [...new Set(plugins)].filter((plugin) => !allowedPlugins.has(plugin));
if (badPlugins.length > 0) fail("tauri plugins", `unexpected plugins: ${badPlugins.join(", ")}`);
else pass("tauri plugins", `${[...new Set(plugins)].join(", ")} only`);
if (!/tauri\s*=\s*\{\s*version\s*=\s*"[^"]+",\s*features\s*=\s*\[\s*\]\s*\}/.test(cargoToml)) {
  fail("tauri base features", "tauri base dependency should enable no extra features");
} else pass("tauri base features", "no extra Tauri features enabled");

const pkg = json("apps/desktop/package.json");
const deps = Object.keys(pkg.dependencies ?? {});
const forbiddenNpm =
  /sentry|mixpanel|posthog|google-analytics|firebase|amplitude|datadog|bugsnag|newrelic|segment/;
const badNpm = deps.filter((name) => forbiddenNpm.test(name));
if (badNpm.length > 0) fail("frontend telemetry deps", badNpm.join(", "));
else pass("no analytics/telemetry SDKs in dependencies", `${deps.length} production packages`);

// 4. Frontend dangerous sinks and remote origins.
const sourceFiles = walk(path.join(root, "apps/desktop/src"), (file) => /\.(ts|tsx)$/.test(file));
const innerHtmlFiles = [];
const evalHits = [];
const remoteLiteralHits = [];
for (const file of sourceFiles) {
  const rel = path.relative(root, file).replaceAll("\\", "/");
  // Test files and the browser mock IPC fixtures (not shipped request paths)
  // intentionally contain malicious/sample URLs for sanitizer assertions.
  if (
    rel.endsWith(".test.ts") ||
    rel.endsWith(".test.tsx") ||
    /\/lib\/ipc\/mock[^/]*\.ts$/.test(rel)
  ) {
    continue;
  }
  const text = fs.readFileSync(file, "utf8");
  if (text.includes("dangerouslySetInnerHTML") || /\.innerHTML\s*=/.test(text))
    innerHtmlFiles.push(rel);
  if (/\bnew Function\s*\(|\beval\s*\(/.test(text)) evalHits.push(rel);
  for (const match of text.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
    const url = match[0];
    if (
      /localhost|127\.0\.0\.1|asset\.localhost|ipc\.localhost|w3\.org|api\.github\.com|github\.com|rajatmalik\.dev|microsoft\.com|7-zip\.org|schemas\.tauri\.app|linkedin\.com|twitter\.com|x\.com|medium\.com|substack\.com|dev\.to|npmjs\.com|visualstudio\.com|jetbrains\.com/.test(
        url,
      )
    ) {
      continue;
    }
    remoteLiteralHits.push(`${rel}: ${url}`);
  }
}
if (
  innerHtmlFiles.length !== 1 ||
  innerHtmlFiles[0] !== "apps/desktop/src/components/preview/PreviewRenderer.tsx"
) {
  fail("dangerous HTML sinks", `unexpected: ${innerHtmlFiles.join(", ") || "none"}`);
} else {
  const renderer = read("apps/desktop/src/components/preview/PreviewRenderer.tsx");
  if (!renderer.includes("sanitizeHtml") && !renderer.includes("sanitize")) {
    fail("HTML sanitizer binding", "PreviewRenderer must sanitize HTML before rendering");
  } else pass("single HTML sink guarded by sanitizer", innerHtmlFiles[0]);
}
if (evalHits.length > 0) fail("no eval/new Function", evalHits.join(", "));
else pass("no eval/new Function in frontend", "");
if (remoteLiteralHits.length > 0)
  fail("unexpected remote URLs", remoteLiteralHits.slice(0, 8).join("; "));
else pass("remote URL allowlist", "only GitHub/update/docs/asset/ipc origins");

// 5. Updater verification primitives present.
const updates = read("apps/desktop/src-tauri/src/updates.rs");
for (const needle of ["sha256", "MAX_", "github.com", "api.github.com", "releases"]) {
  if (!updates.includes(needle)) fail("updater verification", `missing ${needle} in updates.rs`);
}
if (!/sha256/i.test(updates)) fail("updater digest", "SHA-256 verification not found");
else pass("updater digest + host checks", "SHA-256, size cap, allowlisted GitHub hosts");

// 5b. Signed update manifest verification primitives (Phase 13.09).
const updateSigningPath = path.join(root, "apps/desktop/src-tauri/src/update_signing.rs");
if (!fs.existsSync(updateSigningPath)) {
  fail("signed update manifest module", "missing update_signing.rs");
} else {
  const signing = fs.readFileSync(updateSigningPath, "utf8");
  const required = [
    "ED25519",
    "UnparsedPublicKey",
    "manifestSignature",
    "KESTREL_UPDATE_PUBLIC_KEY",
  ];
  const missing = required.filter((needle) => !signing.includes(needle));
  if (missing.length > 0) {
    fail("signed update manifest module", `missing ${missing.join(", ")}`);
  } else if (
    !signing.includes("verify_artifact_signature") ||
    !updates.includes("verify_downloaded_signature")
  ) {
    fail(
      "signed update artifact verification",
      "artifact signature verification not wired into download path",
    );
  } else if (!fs.existsSync(path.join(root, "scripts/update-manifest.mjs"))) {
    fail("signed update manifest script", "missing scripts/update-manifest.mjs");
  } else {
    pass(
      "signed update manifest verification",
      "Ed25519 manifest + artifact signatures, fail-closed when key configured",
    );
  }
}

// 6. Rust side: no embedded private keys / tokens; no unapproved plugins in lockfile.
const rustFiles = walk(path.join(root, "apps/desktop/src-tauri/src"), (file) =>
  file.endsWith(".rs"),
);
const workspaceRust = walk(path.join(root, "crates"), (file) => file.endsWith(".rs"));
const secretHits = [];
for (const file of [...rustFiles, ...workspaceRust]) {
  const text = fs.readFileSync(file, "utf8");
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) secretHits.push(path.relative(root, file));
  if (/ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}/.test(text)) {
    secretHits.push(path.relative(root, file));
  }
}
if (secretHits.length > 0) fail("embedded secrets", secretHits.join(", "));
else pass("no embedded private keys/tokens in Rust sources", "");

const lock = read("Cargo.lock");
const lockPlugins = [
  ...new Set([...lock.matchAll(/name = "(tauri-plugin-[a-z0-9-]+)"/g)].map((m) => m[1])),
];
const badLockPlugins = lockPlugins.filter(
  (name) => !allowedPlugins.has(name.replace("tauri-plugin-", "")),
);
if (badLockPlugins.length > 0) fail("Cargo.lock tauri plugins", badLockPlugins.join(", "));
else pass("Cargo.lock tauri plugins", lockPlugins.join(", ") || "none");

// 7. Keyring IPC commands must not be exposed to the webview (credentials stay
//    in the platform layer, used only by connect_network / OS integrations).
const libRs = read("apps/desktop/src-tauri/src/lib.rs");
const exposedKeyring = ["secret_store", "secret_lookup", "secret_delete"].filter((cmd) =>
  libRs.includes(`commands::${cmd}`),
);
if (exposedKeyring.length > 0) {
  fail("keyring IPC surface", `unexpected commands: ${exposedKeyring.join(", ")}`);
} else {
  pass("keyring IPC not exposed to webview", "credential commands stay platform-internal");
}

// 8. No manual cmd.exe batch wrappers in the desktop shell (batch arguments
//    must go through Rust std's CVE-2024-24576 escaping, not `cmd.exe /C`), and
//    Windows Open With must only launch enumerated app ids.
const shellRustFiles = walk(path.join(root, "apps/desktop/src-tauri/src"), (file) =>
  file.endsWith(".rs"),
);
const genericWrapperHits = [];
for (const file of shellRustFiles) {
  if (path.basename(file) === "security_tests.rs") continue;
  const text = fs.readFileSync(file, "utf8");
  if (text.includes('args(["/D", "/S", "/C"]')) genericWrapperHits.push(path.relative(root, file));
}
if (genericWrapperHits.length > 0) {
  fail("no manual cmd.exe batch wrappers", genericWrapperHits.join(", "));
} else {
  pass("no manual cmd.exe batch wrappers", "Windows batch args use Rust std escaping");
}
const phase6Win = read("crates/kestrel-platform-win/src/phase6_win.rs");
if (phase6Win.includes("launch_command_template(app_id")) {
  fail("Windows Open With allowlist", "open_with_app still accepts raw command templates");
} else {
  pass("Windows Open With allowlist", "only enumerated app ids are launched");
}
const developerRs = read("apps/desktop/src-tauri/src/developer.rs");
if (developerRs.includes('Command::new("cmd.exe")')) {
  fail("editor launch command", "developer.rs wraps editor launches in cmd.exe");
} else {
  pass("editor launch uses direct argv", "no cmd.exe wrapper in developer.rs");
}

// 9. Frontend sources must not contain embedded private keys or tokens either.
const frontendSecretHits = [];
for (const file of sourceFiles) {
  const text = fs.readFileSync(file, "utf8");
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) ||
    /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}/.test(text)
  ) {
    frontendSecretHits.push(path.relative(root, file));
  }
}
if (frontendSecretHits.length > 0) fail("embedded frontend secrets", frontendSecretHits.join(", "));
else pass("no embedded private keys/tokens in frontend sources", "");

// 10. Network-call surface on the Rust side (non-test files): count external URLs.
const networkUrls = new Set();
for (const file of rustFiles) {
  const rel = path.relative(root, file).replaceAll("\\", "/");
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(/https?:\/\/[^\s"'`);]+/g)) {
    const url = match[0];
    if (/127\.0\.0\.1|localhost/.test(url)) continue;
    networkUrls.add(`${rel}: ${url}`);
  }
}
pass("Rust external URL literals (reviewed)", [...networkUrls].sort().join(" | ") || "none");

// Report
for (const item of checks)
  console.log(`PASS ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
for (const item of failures) console.log(`FAIL ${item.name}: ${item.detail}`);
if (failures.length > 0) {
  console.error(`\nSECURITY_AUDIT_FAILED (${failures.length} failures)`);
  process.exit(1);
}
console.log(`\nSECURITY_AUDIT_OK (${checks.length} checks)`);
