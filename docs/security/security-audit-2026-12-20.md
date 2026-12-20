# Kestrel — Security audit report (2026-12-20)

**Application:** Kestrel 1.6.0 (audited 1.4.0 baseline + 1.5.0 security changes + 1.6.0 sidebar/preview UI changes; Tauri 2 + Rust + React/TypeScript)
**Platforms reviewed:** Windows 11 x64 (primary test host), Linux (code paths reviewed; WSL2 Ubuntu 24.04 test host)
**Audit type:** Strict pre-deployment source/config/dependency review requested by the owner before recommending installation inside a company. This is an independent developer self-audit plus automated gates — not a third-party penetration test or compliance certification.
**Scope:** Tauri shell/capabilities/CSP, typed IPC command surface, local filesystem/archive/preview handling, updater, Nearby Transfer, custom actions/plugins, platform integrations, credential handling, dependency supply chain, and the new automatic maintenance/garbage-collection code.

## 1. Executive summary

| Area | Result |
|---|---|
| Static security gate (`pnpm verify:security`) | **26 / 26 checks PASS** (`scripts/security-audit.mjs`) |
| Rust dependency scan (`cargo audit`, RustSec DB loaded 2026-12-20) | **0 vulnerabilities**; 3 unmaintained transitive warnings (`zbus_names`, `zvariant`, `zvariant_derive` pulled in via Tauri/GTK on Linux — no fixed release available, not reachable from app input; accepted/documented) |
| Frontend production dependencies (`pnpm audit --prod`) | **0 advisories** across 57 production packages |
| Webview capability surface | Only `core:default` + 9 core window controls; no fs/shell/http/process/dialog/clipboard/opener permissions |
| Production CSP | `script-src 'self'`, no `unsafe-eval`, no remote origins/wildcards, `frame-src/object-src 'none'`, `base-uri 'self'`, `form-action 'none'`, `connect-src` limited to Tauri IPC, `freezePrototype: true`, no devtools in release builds |
| Network surface | No telemetry/analytics SDKs; only optional GitHub update check/download (`updates.rs`) and opt-in Nearby Transfer sockets (`kestrel-transfer/src/node.rs`, off by default, zero listeners while off) are enforced by guard tests |
| High/critical open findings | **0 after remediation** |
| Residual risks | Authenticode/GPG/Store signing still pending external certificates; renderer compromise can exercise the file-manager command surface (including user-configured actions/plugins/terminal paths); plugins run as the user without OS sandboxing; see §6 |

**Company-install recommendation:** the codebase has a deliberately small remote/LAN attack surface, defaults to offline/no-listener operation, and the findings below were fixed and regression-tested. For a production rollout, use **signed release artifacts** once the owner provisions the signing certificates/Store identity, leave **Nearby Transfer off** unless needed, keep **update checks** on (or disable them for fully offline fleets), and treat **plugins/custom actions/terminal overrides** as user-configured code execution (allow-list only what your team trusts). Details and honest limits are in §6–§7.

## 2. Method

1. Reviewed Tauri configuration (`apps/desktop/src-tauri/tauri.conf.json`, `capabilities/default.json`), Rust IPC commands (`commands.rs`, `phase12.rs`, `phase14.rs`, `developer.rs`, `platform_bridge.rs`), and platform crates (`kestrel-platform-win`, `kestrel-platform-linux`).
2. Traced untrusted input flows: filenames/paths, archive entries, preview HTML/Markdown/SVG, update manifests/assets, Nearby Transfer frames/manifests, settings/actions/plugins JSON, and webview IPC parameters.
3. Verified path-traversal, command-argument, shell-injection, sanitizer, archive zip-slip/bomb/symlink, update digest/URL/host, Nearby pairing/TLS and credential-handling controls in source and existing tests.
4. Ran automated gates and dependency audits:
   - `node scripts/security-audit.mjs` — 26 checks PASS
   - `cargo audit` — 0 vulnerabilities; 3 unmaintained transitive warnings (accepted)
   - `pnpm audit --prod --json` — 0 advisories
   - `cargo test --workspace`, desktop/unit tests, Biome and TypeScript checks (final results recorded at the end of §8 and in the plan progress log).
5. Audited memory/disk resource ownership and added automatic maintenance (see §5).

## 3. Findings and remediation

All findings below were fixed in the working tree (uncommitted per repository policy) with regression coverage where practical.

| ID | Severity | Finding | Impact | Fix |
|---|---|---|---|---|
| **KA-2026-01** | **High** | `developer.rs::spawn_editor` and `phase12.rs` built-in "Open in VS Code" manually wrapped `.cmd`/`.bat` editor shims in `cmd.exe /D /S /C <script> <paths...>`. | A selected file/folder name containing `cmd.exe` metacharacters (`&`, `|`, `>`, `%VAR%`, etc.) could break out of the argument and execute arbitrary commands when opening an editor. Local user-assisted command injection. | Removed manual `cmd.exe` wrappers; editors/shims are now invoked directly with `Command::new(...)`. Rust 1.95 applies the C++/Rust batch-file argument escaping (`CVE-2024-24576` mitigation). Added Windows behavioural test with `a&b %PATH% (x).txt` plus static security gates. |
| **KA-2026-02** | **High (defense-in-depth)** | Windows `open_with_app(path, app_id)` accepted arbitrary command templates when `app_id` was not `exe:`/`prog:` and ran them via `launch_command_template`. | Any webview compromise (or bug) calling the IPC with a crafted `app_id` could execute an arbitrary program/command. | `open_with_app` now requires `app_id` to match one of the apps currently enumerated by `open_with_apps(path)` (or the `default`/`openas` sentinels); raw templates are rejected with `INVALID_INPUT`. Added Windows unit test. |
| **KA-2026-03** | **Medium** | `secret_store`, `secret_lookup`, and `secret_delete` Tauri commands were registered for the webview even though no UI used them. | A compromised renderer could read/delete OS-keyring entries stored by Kestrel, including saved SMB/network credentials (`network:<uri>`). | Removed all three commands from the Tauri invoke handler and from the typed IPC client/types/mock; credential storage remains internal to `connect_network` in the platform layer. Static gate asserts the commands are not registered; smoke test updated. |
| **KA-2026-04** | **Medium** | `kestrel-power::set_plugin_enabled(plugins_dir, plugin_id, enabled)` joined `plugin_id` without validating it. | A crafted id containing `..`/separators could rewrite a `plugin.json` outside the plugins directory (path traversal limited to files named `plugin.json`). | Added the same `is_valid_id` validation used by the other plugin commands; added traversal rejection test. |
| **KA-2026-05** | **Medium** | Plugin stdout/stderr capture used `fs::read(path)` before truncating to 64 KiB. | A malicious plugin could write a multi-GB output file and exhaust app memory/disk before the cap was applied. | Output is now read through `.take(64 KiB)`; added bounded-reader test. |
| **KA-2026-06** | **Low** | `apply_desktop_ini_icon` inserted `icon_path` into `desktop.ini` without rejecting CR/LF/NUL. | Malformed path could inject extra INI lines into an app-generated `desktop.ini` (Windows filenames normally block this). | Reject control characters in `icon_path`; INI writing remains line-preserving for unrelated keys. |
| **KA-2026-07** | **Low / hygiene** | `Open With`/editor batch handling, plugin output, keyring and `desktop.ini` review also prompted static gate expansion: frontend secret scan, no-manual-`cmd.exe` wrapper scan, Windows Open With allowlist scan, keyring IPC scan. | Future regressions could silently reopen fixed issues. | Added checks to `scripts/security-audit.mjs` (21 → 26 checks) and `security_tests.rs`. |

### Confirmed secure controls (no change needed)

- **Tauri capabilities:** one capability file (`default.json`), windows scoped to `main`/`win-*`, only `core:default` + window controls; no `fs:`, `shell:`, `http:`, `process:`, `dialog:`, `opener:`, `clipboard:` or `global-shortcut:` permissions. Only `tauri-plugin-window-state` and `tauri-plugin-single-instance` are used; no extra Tauri crate features/devtools.
- **CSP / webview:** strict production CSP; no remote scripts/fonts/frames/objects; `freezePrototype`; `withGlobalTauri` off; single `dangerouslySetInnerHTML` sink in `PreviewRenderer.tsx` fed only by the allowlist sanitizer (`lib/preview/sanitize.ts`, tested against script/style/handler/`javascript:`/remote image/SVG foreignObject payloads). HTML previews render in a fully sandboxed `srcdoc` iframe with its own strict CSP.
- **IPC/path handling:** typed Rust commands return the stable error envelope; archive extraction normalizes paths and rejects zip-slip/absolute/ADS/control names, symlink escapes and bombs; Nearby manifest path validation rejects traversal/reserved/control names and uses atomic `.part` files with cleanup guard. Search SQL uses bound parameters (FTS query bound as a value).
- **External links:** `open_external_url` enforces an HTTPS host allowlist + fixed `mailto:`, rejects userinfo/non-443 ports/whitespace/control characters, and blocks arbitrary schemes (tested). Markdown link clicks route through the same command.
- **Updater:** repository slug validation; HTTPS GitHub-only URL allowlist; 512 MiB cap; exact size/`sha256:` digest verification; `.part` cleanup; verified size+SHA-256 recorded and re-hashed immediately before installer launch; installer extension/location restricted to the app `updates/` folder; Store/MSIX builds redirect to Microsoft Store instead of self-updating.
- **Nearby Transfer:** off by default; zero sockets bound while off (tested); rustls 0.23.46 mutual TLS with ephemeral self-signed certs; 6-digit fingerprint-derived pairing code + nonce proof; 8 MiB frame cap; opt-in only; shutdown aborts listeners.
- **Custom actions:** argv-array execution without shell interpolation; placeholders are substituted as separate args; explicit opt-in shell mode quotes/rejects unsafe characters and warns in UI; actions require explicit user invocation/confirmation.
- **Local data permissions:** Unix app directories `0700`, known settings/DB/history/logs/device-id files `0600` (including pre-existing files and SQLite sidecars); Windows uses per-user `%APPDATA%`/`%LOCALAPPDATA%` inherited ACLs. Diagnostics export is manual and local; paths redacted when configured; no file contents in logs.
- **No secrets/telemetry:** no embedded private keys/tokens in Rust or frontend sources (scanned); no analytics/crash-upload SDKs in production dependencies; no accounts, no remote code.

## 4. Dependency and supply-chain evidence

```text
$ cargo audit
    Loaded 1663 security advisories
    Scanning Cargo.lock for vulnerabilities (549 crate dependencies)
    Crate: zbus_names 4.3.5    Warning: unmaintained (RUSTSEC-2026-0371)
    Crate: zvariant 5.15.1     Warning: unmaintained (RUSTSEC-2026-0370)
    Crate: zvariant_derive 5.15.1 Warning: unmaintained (RUSTSEC-2026-0372)
    warning: 3 allowed warnings found    (0 vulnerabilities)

$ pnpm audit --prod --json
    {"metadata":{"vulnerabilities":{"info":0,"low":0,"moderate":0,"high":0,"critical":0},"dependencies":57}}

$ node scripts/security-audit.mjs
    SECURITY_AUDIT_OK (26 checks)
```

The three RustSec warnings are unmaintained-crate notices for transitive GTK/zbus dependencies on Linux with no fixed upgrade path; they are not vulnerability advisories and the affected crates are not exposed to app input. `cargo-deny`/Dependabot configuration and the CycloneDX SBOM remain part of the repository; `cargo-deny` is not installed on this Windows host (CI installs/runs it).

## 5. Automatic maintenance / garbage collection added

Rust frees memory deterministically and the webview's JS engine runs its own garbage collector, but long-running desktop use accumulates resource garbage outside those collectors. The new `apps/desktop/src-tauri/src/maintenance.rs` sweep runs **20 s after launch, every 30 minutes, and at exit** (`KESTREL_DISABLE_AUTO_MAINTENANCE=1` disables the periodic timer for troubleshooting). It touches **only Kestrel-owned app-data paths** and is best-effort:

- **Logs:** keeps the newest 10 rotated daily logs and deletes logs older than 14 days; trims `ui-errors.log`/`panic.log` above 2 MiB to their newest half; removes abandoned `.trim.tmp` files.
- **Diagnostics:** keeps the newest 5 `kestrel-diagnostics-*.zip` exports and removes ones older than 14 days.
- **Updates:** keeps the newest 2 downloaded version folders and removes abandoned `.part` files older than 24 h.
- **Caches:** removes stale `.tmp` files from thumbnail/preview caches; enforces the configured `preview.thumbnailCacheLimitMb` on both disk caches; clears idle in-memory icon/thumbnail/preview/shell-menu/archive-index caches.
- **Undo/temp:** prunes rotate-image and image-convert undo pairs older than 7 days, over 30 entries or over 512 MiB; prunes expired power-action undo records (>7 days) and orphan backups; prunes archive temp files/folders older than 24 h; removes stale config `.tmp` files (>24 h) and keeps at most 3 corrupt-settings preservation copies.
- **Databases:** prunes `content.db` metadata-cache rows older than 30 days and caps them to 20,000 rows; runs `PRAGMA optimize` + `wal_checkpoint(TRUNCATE)` on content/operation-journal/view-memory/search databases.
- **Long-running in-memory bounds:** operation engine keeps at most 200 retained Job Center entries (terminal only never active ones) and 50 undo/redo history entries; Nearby Transfer keeps at most 200 retained transfer jobs (active jobs are never dropped). Frontend `runtimeCleanup.ts` also clears reloadable preview documents every 10 minutes when Quick Look is closed and visible, in addition to existing hidden/pagehide cleanup and bounded caches; drag volume cache is capped at 512 entries.

The sweep does **not** empty the Trash (a separate user setting/task), modify user files, delete tags/comments/settings, or make any network request.

## 6. Residual risks and honest limits

These are documented rather than hidden; they matter for enterprise acceptance decisions:

1. **Signing is still an external prerequisite.** Local artifacts are unsigned until the owner provisions Windows Authenticode/Linux GPG certificates, Store identity and release secrets. Windows SmartScreen will warn on unsigned builds; update digest verification relies on GitHub-published `sha256:` digests (byte count + in-memory re-hash otherwise).
2. **Webview compromise is still a file-manager capability boundary.** The webview has no generic fs/shell/network plugins, strict CSP, no remote content and one sanitized HTML sink, which makes remote XSS unlikely. However, by design the typed IPC includes file operations, opening selected paths/programs, and (only if configured) custom actions, plugins, terminal/LibreOffice overrides. A malicious script running in the renderer could invoke those file-manager capabilities as the user. Do not load untrusted content into the renderer; keep CSP/capabilities locked.
3. **Plugins and custom actions are arbitrary code.** Plugins run external Node/Python/PowerShell/shell/executable scripts as the logged-in user; declared permissions are shown to the user and passed via env, not enforced by an OS sandbox. Custom actions/Open With/program chooser also launch user-chosen programs. Install/use only plugins and actions your organization trusts. Sample plugins are not installed unless the user clicks install, and plugins are disabled via their manifest toggle.
4. **User-configured paths are powerful.** High-impact settings such as `preview.libreofficePath`, `integrations.terminalOverride`, update repository, and imported custom actions are explicit user configuration; a compromised renderer or imported untrusted settings file can point them at other programs. Treat settings/action exports as executable configuration and review before importing.
5. **Unix keyring.** Network credentials are stored via `secret-tool` (Secret Service) when available; desktop keyring security depends on the user's session keyring/daemon. Credentials are never written to config/logs. On Windows SMB credentials use Credential Manager via `WNet*`.
6. **Same-user local attacker.** Any program running as the same OS user can read that user's files, inspect process memory or alter app data; no normal desktop app can prevent that. Unix `0700/0600` stops other local users; Windows inherited per-user ACLs apply.
7. **Nearby Transfer.** Off by default and encrypted (mutual TLS + pairing code), but a LAN attacker who observes/guesses the 6-digit code during an active pairing window or a user who accepts an unexpected incoming offer remains a social/network risk. Firewall rules and `Discoverable` warnings are documented; keep it off on untrusted networks.
8. **Transitive dependency warnings.** Three unmaintained GTK/zbus crates on Linux with no fixed upgrade; no known exploit path from app input. WebView2/WebKitGTK runtime patching is delivered by OS/vendor updates.
9. **`style-src 'unsafe-inline'`** is required by React inline style attributes/CSS variables; scripts remain `'self'` only, so this does not enable script execution. HTML/Markdown/SVG previews are sanitized and scripts disabled.
10. **No third-party penetration test / hostile fuzzing campaign** was performed; archive/preview/sanitizer/transfer have unit + malformed-input suites and the review above, but a company with strict assurance requirements may want an independent assessment and signed-build verification in its own environment.

## 7. Company deployment checklist

- Prefer a **signed** build/MSIX from the owner when available; verify checksums/SBOM attached to the release. Unsigned local builds are QA artifacts.
- Keep **Nearby Transfer off** unless LAN transfer is required; if enabled, allow only private-network firewall scope.
- Update checks: leave enabled for security updates, or disable for fully air-gapped fleets (Settings → About & Updates). No telemetry/accounts exist either way.
- Do not install third-party plugins or import custom actions/settings files from untrusted sources. Review `Actions`, terminal override and LibreOffice path settings.
- Run Kestrel as the standard user (least privilege); elevation is only requested for explicit elevated retry operations via UAC/pkexec.
- App data lives under `%APPDATA%\Kestrel`, `%LOCALAPPDATA%\Kestrel` (Windows) or XDG dirs (Linux); automatic cleanup only touches those app-owned folders.
- Report vulnerabilities privately per [`SECURITY.md`](../../SECURITY.md).

## 8. Verification evidence (2026-12-20)

- Static security gate: `node scripts/security-audit.mjs` — **SECURITY_AUDIT_OK (26 checks)**.
- Dependency scans: `cargo audit` — **0 vulnerabilities** (3 allowed unmaintained warnings); `pnpm audit --prod` — **0 advisories** (57 production packages).
- Frontend: `pnpm exec biome check .` — **279 files clean**; `pnpm --filter @kestrel/desktop typecheck` — clean; `pnpm --filter @kestrel/desktop test` — **46 files / 267 tests passed**; `pnpm --filter @kestrel/desktop build` — production build succeeded; Playwright `pnpm --filter @kestrel/desktop test:e2e` — **52 passed, 6 skipped gated benchmarks, 1 a11y timeout flake that passed standalone (17.9 s), and 2 pre-existing host visual-snapshot comparator failures** (`Class constructor Inflate cannot be invoked without 'new'`, documented host Node issue from earlier releases).
- Windows Rust: `cargo fmt --all -- --check`; `cargo clippy --workspace --all-targets -- -D warnings` — clean; `cargo test --workspace --no-fail-fast` — **392 passed, 0 failed, 2 ignored** (including new maintenance, plugin, Open With, editor batch-injection, metadata-cache, undo-expiry, archive-temp and Nearby-job-cap tests).
- WSL2 Ubuntu 24.04 Rust: `cargo fmt --all -- --check`; `cargo clippy --workspace --all-targets -- -D warnings` — clean; `CARGO_INCREMENTAL=0 cargo test --workspace --no-fail-fast` — **402 passed, 2 ignored**, with one known parallel Trash-env test flake (`kestrel-ops engine_tests::copies_file_with_progress_journal_and_undo_redo`) that passed standalone (1/1) after clearing a stale incremental-compilation cache that triggered a rustc ICE.
- New regression tests: Windows batch metacharacter editor launch (`developer.rs`), unregistered Open With rejection (`phase6_win.rs`), plugin id traversal + bounded output (`plugins.rs`), metadata cache pruning (`content_store.rs`), power-undo expiry (`undo_store.rs`), archive temp pruning (`kestrel-archive`), Nearby job cap (`kestrel-transfer`), maintenance sweep/log/diagnostics/updates/undo tests (`maintenance.rs`), frontend runtime cleanup (`runtimeCleanup.test.ts`).
