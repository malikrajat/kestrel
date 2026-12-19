# Kestrel — Security review and threat model (Phase 13.04)

- **Date:** 2026-12-17
- **Scope:** Tauri shell, webview/IPC boundary, local filesystem operations, archive/preview parsing, custom actions, updater, Nearby Transfer, dependency supply chain and secrets.
- **Static gate:** `pnpm verify:security` (`scripts/security-audit.mjs`, 21 checks) — passes.
- **Dependency scans:** `cargo audit` (RustSec DB, 2026-12-17): **0 vulnerabilities** after upgrading `rustls` 0.23.37 → 0.23.46; 3 transitive unmaintained warnings (`zbus_names` 4.3.5, `zvariant` 5.15.1, `zvariant_derive` 5.15.1 — pulled in by Tauri/GTK on Linux, no fixed upgrade, not exploitable by app input; accepted/documented). `pnpm audit --prod --json`: **0 advisories** across 57 production packages. SBOM: `docs/release/sbom.cdx.json` (CycloneDX 1.5, 599 components).

## Trust boundaries and assets

| Asset | Boundary | Primary controls |
|---|---|---|
| User files, tags, comments, session, settings | Local disk, Rust core (`kestrel-core`/`fs-local`/`ops`/`search`/`preview`/`archive`/`transfer`) | All access via typed Tauri commands; validated `LocationRef`/paths; atomic writes + backups; no file contents in logs |
| Webview renderer | Untrusted UI process | Strict CSP, `freezePrototype`, minimal capability set, no `withGlobalTauri`, no generic fs/shell/http/dialog plugin; React escapes output; single sanitized HTML sink |
| IPC surface | Webview → Rust | 100+ typed commands return `Result<T, KestrelError>` envelope; input validation in Rust (never trust UI); no shell string construction from paths |
| Update channel | Internet (GitHub Releases) | HTTPS only; repository slug validation; host/URL allowlist (`api.github.com`, `github.com/<owner>/<repo>`); 512 MiB cap; exact size + SHA-256 digest verification; `.part` cleanup; explicit install launch restricted to app `updates/` folder and installer extensions |
| Nearby Transfer | LAN peers | Off by default; UDP broadcast discovery (`KESTRELNT` v1); rustls 0.23.46 mutual TLS with ephemeral self-signed certs; 6-digit SHA-256 fingerprint pairing code + receiver nonce proof; 8 MiB frame cap; manifest path guards (traversal/ADS/control/reserved names); `.part` atomic rename and `PartialGuard` cleanup |
| Archives & previews | Untrusted file contents | Pure-Rust bounded parsers; zip-slip normalization; bomb guards; symlink policy skip/escape block; HTML/Markdown/SVG sanitizer strips scripts/handlers/styles/remote images and restricts links; PDF.js runs locally bundled |
| Custom actions / terminal | User-configured executables | User-created only; explicit invocation; confirmation by default; argument-array execution with `{path}`/`{paths}`/`{name}`/`{dir}` placeholders (no shell interpolation); shell mode requires opt-in and shows warning; spawn errors typed |
| Secrets & credentials | OS/user | No app secrets/telemetry; network credentials handled by OS Credential Manager (Windows) / Secret Service (`secret-tool`, Linux); archive passwords stay in memory only and are never logged/persisted; no private keys/tokens in repo (scanned) |

## Threat analysis (abuse cases → controls)

1. **Renderer compromise / XSS through previews or filenames.** CSP allows only `'self'` scripts (production; no `unsafe-eval`, `frame-src/object-src 'none'`, `base-uri 'self'`, `form-action 'none'`), `freezePrototype: true`, no remote origins. Only one `dangerouslySetInnerHTML` exists (`PreviewRenderer.tsx`) and always consumes output of `lib/preview/sanitize.ts` (tested against injection payloads/`javascript:`/remote images). Filenames are rendered as React text. Capabilities grant only core/window permissions; no fs/shell/http/clipboard plugin is exposed, so a compromised renderer still cannot read arbitrary files or execute commands beyond the validated command API.
2. **IPC abuse / path traversal.** Commands validate/parse paths and provider locations in Rust; archive entries and Nearby manifests reject traversal/absolute/ADS/control names; link creation validates targets; external URLs are restricted to allowlisted HTTPS hosts (`kestrel.rajatmalik.dev`, `rajatmalik.dev`, `github.com`, `apps.microsoft.com`, `learn.microsoft.com`, `7-zip.org`) with userinfo/port/whitespace/control rejection. Tests: `validates_external_url_allowlist`, archive zip-slip/path normalization, link target validation, command argument validation.
3. **Command/argument injection.** Custom actions/terminal/Open With pass argv arrays; shell mode is explicit with quoting and Windows rejection of unsafe constructs; tests cover spaces, quotes, newlines and `--flags` filenames (`kestrel-core::phase12`). `.desktop` `Exec=` is never executed during listing/drag-drop (Phase 11 tests). Open With resolves `.desktop` entries with a safe tokenizer and typed fallbacks.
4. **Malicious archives / previews.** Expansion-ratio/size/entry limits, corrupt/truncated handling, encrypted archive password prompt, symlink skip/escape blocking, bounded content extraction, sanitizer tests, oversized/corrupt image handling. No extraction outside destination.
5. **Update tampering / downgrade.** HTTPS with GitHub allowlist (repo validated); asset URL must belong to configured repo; exact byte size and GitHub SHA-256 digest verified when published; size cap; protocol/host allowlist for external links; SemVer prevents downgrades and pre-releases are ignored on stable. **Residual:** Authenticode/GPG signing identities and detached manifest signatures are not active until owner certificates are provisioned (hooks + schema ready; see `docs/release/rollback.md`); GitHub digest verification relies on GitHub account/TLS security in the interim.
6. **Nearby Transfer MITM/eavesdropping.** rustls 0.23.46 mutual TLS 1.2/1.3 with ephemeral self-signed certs (ring provider); sender confirms 6-digit fingerprint code and receiver validates SHA-256(code:nonce) proof; wrong code/decline/protocol mismatch fail cleanly; no plaintext transfer, no cloud relay. Discovery is broadcast-only on LAN, opt-in off by default. Physical LAN attacker without pairing code cannot complete TLS authorization. Residual: numeric 6-digit code has limited online guessing window; attempts are per-session and failures abort the transfer.
7. **Network egress policy.** Static audit confirms no telemetry/analytics SDKs; Rust external URL literals are limited to GitHub update API/assets, allowlisted external links and documentation URLs (tests use localhost/mock fixtures). Nearby Transfer only when enabled/sent; network shares/cloud operations are OS/provider-mediated. Process tree makes no other outbound requests during the performance/idle audit.
8. **Local data leakage.** Logs/diagnostics never include file contents; credentials not logged; path redaction option; archive passwords memory-only; no crash upload. Logs/diagnostics locations documented in privacy policy.
9. **Dependency supply chain.** `pnpm audit --prod` clean; `cargo audit` clean after rustls 0.23.46 update (3 unmaintained GTK transitive warnings accepted); `cargo-deny` config in CI enforces license allowlist/bans/sources; CycloneDX SBOM generated; third-party notices maintained; `@axe-core/playwright` added as dev-only dependency for accessibility tests.

## Security test evidence

- `apps/desktop/src-tauri/src/commands.rs`: `validates_external_url_allowlist`; IPC error envelope tests; settings invalid update rejection.
- `apps/desktop/src-tauri/src/updates.rs`: `validates_download_urls_belonging_to_repository`, `computes_digest_and_streams_download_from_local_http`, `rejects_download_with_bad_digest_and_cleans_temp`, release/channel/asset selection rules.
- `apps/desktop/src/lib/ipc/client.test.ts`, `clientStream.test.ts`: typed error normalization/cancel/chunk handling.
- `crates/kestrel-core/src/phase12.rs`: custom action validation/argv safety/shell quoting.
- `crates/kestrel-preview/src/sanitize.rs` + TS `lib/preview/sanitize.test.ts`: sanitizer payload matrix.
- `crates/kestrel-archive/src/tests.rs`, `crates/kestrel-ops/tests/archive_engine_tests.rs`: zip-slip, bombs, symlink policy, cancellation cleanup.
- `crates/kestrel-transfer`: pairing code determinism, wrong code, malformed manifest paths, protocol mismatch, loopback TLS tests.
- `scripts/security-audit.mjs` (`pnpm verify:security`): capability allowlist, CSP directives, plugin/dependency allowlists, single sanitized HTML sink, no eval/new Function, no embedded keys/tokens, updater digest/host checks, Cargo.lock plugin audit.
- `docs/legal/privacy.md` states the privacy policy; `docs/release/rollback.md` covers signing requirements and rollback.

## Residual risks / manual items

- Code-signing certificates (Windows Authenticode, Linux GPG, manifest/updater signing) are external owner prerequisites; release workflow hooks exist and are conditional on secrets.
- Real hostile-archive fuzzing campaigns, third-party shell-extension hostile tests, live SMB/Nearby LAN attackers, and OS code-signing verification are release/manual QA items.
- Tauri/WebView2/WebKitGTK runtime patches are delivered via OS/WebView2 updates; dependency refresh stays in Dependabot/CI.
