# ADR-001 — Application stack: Tauri 2 + Rust + React + TypeScript

- **Status:** Accepted (spike review 1.18/1.19 completed 2026-12-15; D-01 retained — no fallback required)
- **Date:** 2026-12-15
- **Owner:** Rajat
- **Related plan items:** D-01, D-02, D-14, 0.06, 1.18

## Context

Kestrel must be a lightweight, fast file manager for Windows 11+ and Linux with deep native OS integration (shell icons, context menus, Recycle Bin, MFT/COM-free shell APIs, udisks2/portals) while keeping the UI iteration speed high for dense virtualized views (100k rows/tiles), drag-and-drop, accessibility, and a Tauri-class memory/installer footprint. macOS/iOS/Android and Windows 10 are explicitly out of scope.

## Decision

Use **Tauri 2 (current stable 2.x) + Rust stable + React 19 + TypeScript (strict) + Vite**, with:

- **UI state:** Zustand stores; **virtualization:** TanStack Virtual; **accessible primitives:** Radix UI; **styling:** CSS custom-property design tokens + Tailwind CSS v4 utility layer.
- **Core logic:** Cargo workspace crates that do **not** depend on Tauri (`kestrel-core`, `kestrel-fs-local`, `kestrel-platform-win`, `kestrel-platform-linux`; later `kestrel-ops`, `kestrel-index`, `kestrel-preview`, `kestrel-archive`, `kestrel-transfer`).
- **Typed IPC:** Tauri commands with a versioned Rust/TypeScript contract and generated-looking hand-maintained bindings as the Phase 1 fallback. The planned `tauri-specta` 2.x is still a release candidate (`2.0.0-rc.30` at time of writing), so it is **not** on the critical path; revisit when it has a stable release.
- **Persistence:** versioned JSON settings (`serde` + `serde_json`) with atomic writes, backup and migration hook; SQLite (`rusqlite`, bundled) is reserved for Phase 3+ data.
- **Platform integration:** `windows` crate on Windows; XDG/D-Bus/portals on Linux; OS keyring for secrets (later phases).
- **Tooling:** pnpm workspace, Biome for TS/JSON lint + format, `cargo fmt` + `cargo clippy -D warnings`, GitHub Actions on `windows-latest` + `ubuntu-latest`.

Exact versions are pinned by `Cargo.lock` and `pnpm-lock.yaml`.

## Alternatives considered

| Option | Strengths | Weaknesses for this project | Verdict |
|---|---|---|---|
| Tauri 2 + Rust + React/TS | Small installer; Rust core with direct OS APIs; fast UI iteration; virtualization ecosystem; one codebase for Windows + Linux | Two webview engines (WebView2, WebKitGTK) need testing; native DnD/shell menus must be bridged; Linux depends on WebKitGTK | **Chosen** |
| Avalonia (.NET 10 LTS, C#/XAML) | Mature native-drawn virtualized controls; single language; lower memory than webview; CsWin32 for COM | Larger self-contained binaries; Linux theming/accessibility less consistent; shell extension still separate; slower UI iteration | **Fallback** if Phase 1 spike fails |
| Qt 6 + QML/C++ | Excellent performance/footprint; mature model/view, DnD, accessibility | C++/QML complexity; LGPL/commercial compliance; heavier packaging | Viable only if team is Qt-strong |
| WinUI 3 / WPF | Best Windows look/integration | Windows-only; second app or rewrite needed for Linux | Rejected |
| Rust-native GUI (Slint, Iced, egui) | Smallest footprint; single language | Accessible, virtualized tree/grid/table, rich DnD and menus from scratch is slow/risky | Rejected |
| Electron | Uniform Chromium UI | 100+ MB runtime, higher RAM, contradicts lightweight goal | Rejected |

## Consequences

- Positive: small binaries, direct Rust access to Win32/COM and Linux desktop APIs, fast React UI iteration, single IPC contract.
- Trade-offs: two webview engines; WebView2 runtime prerequisite on Windows and WebKitGTK on Linux; shell extension needs a small native COM component (Phase 9).
- Follow-up: 1.18 spike executes the six kill criteria in Section 3.3 of `KESTREL-PLAN.md`; if checks 1–4 fail on either OS without a fix during the spike, reopen D-01 with Avalonia as the fallback.

## Evidence

- `KESTREL-PLAN.md` Sections 3, 4, and 6.2.
- [`docs/qa/tauri-spike-results.md`](../qa/tauri-spike-results.md) — all six Section 3.3 checks S1–S6 pass on
  Windows 11 with Linux build/test/bundle/runtime evidence (physical Linux GNOME/KDE drag gesture remains in the
  manual QA matrix).
- [`docs/qa/phase1-benchmarks.md`](../qa/phase1-benchmarks.md) — measured startup, packaging, virtualization, 50k
  streaming, shell integration, drag-drop automation and the full verification matrix.
- `Cargo.lock`, `pnpm-lock.yaml`.
