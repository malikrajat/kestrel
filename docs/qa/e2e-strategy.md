# End-to-end testing strategy (1.15)

## Automated layers in Phase 1

| Layer | Tool | Location | Runs in |
|---|---|---|---|
| Rust unit + integration | `cargo test --workspace` | inline `#[cfg(test)]` modules in crates + `apps/desktop/src-tauri` | CI (Windows + Linux), local |
| Frontend unit/component | Vitest + Testing Library + jsdom | `apps/desktop/src/**/*.test.{ts,tsx}` | CI, local |
| Browser-level UI smoke | Playwright (Chromium) against production build with mock IPC | `apps/desktop/e2e/smoke.spec.ts` | CI (frontend job), local |
| Virtualization benchmark | Playwright script using production build | `apps/desktop/scripts/measure-harness.mjs` | Local / CI artifact (optional) |
| Native Windows drag QA | UI Automation + `user32` mouse automation (`scripts/qa/*.ps1`) | `scripts/qa/windows_drag_out.ps1`, `windows_drag_in.ps1` | Local interactive Windows desktop |
| Native desktop smoke | Manual QA script + runtime smoke commands | `docs/qa/tauri-spike-results.md`, `docs/release/build.md` | Local, release |
| Native E2E driver (`tauri-driver` + Edge WebDriver/WebKitWebDriver) | **Deferred fallback** | — | Not in Phase 1 CI |

Latest suite counts (2026-12-15): Vitest **45 tests** (7 files) and Playwright **3 smoke tests** pass on both Windows 11
and WSL2 Ubuntu 24.04; Rust **56 tests** on Windows and **55 tests** on Linux pass; native Windows drag-out + drag-in
scripts pass against the release exe. Linux GUI drag gestures remain in the manual GNOME/KDE QA matrix.

## Why `tauri-driver` is not in the Phase 1 gate

The plan allows a documented fallback when the native WebDriver setup is too brittle (item 1.15). In this session:

- `tauri-driver` is not installed in the environment and needs a matching `msedgedriver` binary on Windows
  (version-locked to the installed WebView2/Edge) and `WebKitWebDriver` on Linux; Tauri 2's Windows driver support
  requires additional `tauri-driver` + Edge WebDriver plumbing and desktop-session interaction that is unreliable on
  headless CI runners.
- The application's UI logic is exercised against the same typed IPC contract through the browser mock backend
  (Playwright, 3 smoke tests covering shell, settings persistence, layout toggles, F6 focus, virtualization
  benchmark and spike panel controls).
- Native-only surfaces (real OS drag-drop, native shell menus, WebView2 drag events, window controls, installer
  install/uninstall) are covered by the manual QA script in Phase 2+ and the runtime smoke performed for the release
  binary (`docs/qa/phase1-benchmarks.md` §3).

## Fallback manual automation plan (until native driver is adopted)

1. **Build + run release binary** with an isolated `KESTREL_HOME` temp directory (keeps user config untouched).
2. **Scripted UI walkthrough** using the Appendix D.4 manual QA script (Phase 2+ expands it per feature).
3. **Evidence capture**: log file (`logs/kestrel.log.*`), diagnostics zip export, screenshots, and a filled
   results row in Appendix E of `KESTREL-PLAN.md`.
4. **Revisit `tauri-driver`** in Phase 2 once a stable driver/Edge combination is verified on Windows and Linux CI
   (WebKitWebDriver + xvfb on Ubuntu). If adopted, add a `e2e:native` job that runs the same core flows with real
   commands instead of the mock.

## Running the automated suites locally

```bash
# Frontend unit/component tests (45 tests)
pnpm --filter @kestrel/desktop test

# Production build + browser smoke (3 tests; starts `pnpm preview` on 127.0.0.1:4173)
pnpm --filter @kestrel/desktop build
pnpm --filter @kestrel/desktop test:e2e

# Harness benchmark (starts preview server, writes bench-results/harness-*.json)
pnpm --filter @kestrel/desktop bench:ui

# Rust tests
cargo test --workspace
```
