# Tauri security baseline (1.05)

Plan references: Section 4.7, item 1.05. This note records what is enforced in Phase 1 and what must stay true as
commands are added.

## Capabilities and plugins

- One capability file: `apps/desktop/src-tauri/capabilities/default.json`, scoped to the `main` window.
- Permissions granted: `core:default` (IPC/event/app/window getters), plus the minimum window mutations needed by
  the custom title bar (`allow-minimize`, `allow-toggle-maximize`, `allow-close`, `allow-is-maximized`,
  `allow-is-fullscreen`, `allow-set-fullscreen`, `allow-start-dragging`, `allow-internal-toggle-maximize`).
- Plugins registered: `tauri-plugin-window-state` only (persists window size/position/maximized across launches).
  No `fs`, `shell`, `http`, `process`, `dialog`, `clipboard` or `opener` plugin is exposed to the webview.
- All application data access goes through explicit commands in `src-tauri/src/commands.rs`. Future commands must
  validate `LocationRef`/paths and enforce provider capabilities in Rust, never by trusting the UI.

## Content Security Policy

Production CSP (`app.security.csp` in `tauri.conf.json`):

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' asset: http://asset.localhost data: blob:;
font-src 'self' data:; media-src 'self' asset: http://asset.localhost blob:;
connect-src ipc: http://ipc.localhost; frame-src 'none'; object-src 'none';
base-uri 'self'; form-action 'none'
```

- No remote scripts, fonts, analytics or images; `frame-src 'none'`, `object-src 'none'`.
- `devCsp` is relaxed only for the Vite dev server on localhost (HMR websocket + inline style injection) and is
  not used in packaged builds.
- `freezePrototype: true` is enabled to reduce prototype-pollution risk in the webview.

## Frontend conventions

- All IPC calls go through `apps/desktop/src/lib/ipc/client.ts` which normalizes failures into the stable
  `ErrorEnvelope` and never passes raw paths to the shell.
- No `dangerouslySetInnerHTML` is used in Phase 1; preview rendering in Phase 7 must sanitize HTML/SVG/Markdown
  and disable scripts/remote loads.
- External links (Phase 12+) will use the OS opener via Rust commands with explicit user action; no shell string
  construction from file paths (argument arrays only).
- Logs never print file contents or credentials. `Settings.advanced.redactPaths` redacts path-like fields from
  diagnostics export and can be passed when initializing logging (`with_file(redact_paths)`).

## Verification

- Command surface reviewed in `apps/desktop/src-tauri/src/commands.rs` (11 commands). The drag-out command
  (`spike_start_drag_out`) only accepts existing local paths and runs the OS-native drag loop for the current window;
  it does not read or expose file contents to the webview.
- `cargo clippy -D warnings` + tests on Windows and Linux.
- Capability/config are validated at compile time by `tauri::generate_context!` / `tauri-build` when building both
  platforms (executed on Windows release build and Linux WSL debug build in Phase 1).
- Phase 13.04 performed the formal security review (IPC input validation, traversal tests, updater digest/host
  tests, `cargo audit` + `pnpm audit`, SBOM, static `pnpm verify:security` gate); see
  [`docs/security/threat-model.md`](threat-model.md). Menu primitives are non-modal by default so opening menus never
  `aria-hidden`s focusable app content. `rustls` was upgraded to 0.23.46 to resolve four RustSec advisories.
- The 2026-12-20 strict audit (`docs/security/security-audit-2026-12-20.md`) expanded `pnpm verify:security` to 26
  checks (keyring IPC removal, no manual `cmd.exe` batch wrappers, Windows Open With allowlist, frontend secret
  scan) and added automatic maintenance; review that report before company deployment.
