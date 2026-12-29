# Phase 2 verification — local browsing core, tabs, windows, navigation and sidebar

Date: 2026-12-15
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4, WSLg).
Scope: plan items 2.01–2.22 and the Phase 2 exit gate.

## Implementation summary

Rust (core/platform crates stay Tauri-free):

- `kestrel-core`: platform path rules (`normalize_local_path`, `local_parent`, `display_name_for_path`, `validate_child_name`, `standard_locations`/XDG), `RootInfo` DTO; existing `LocationRef`/`ProviderKind` reserved schemes.
- `kestrel-fs-local`: `LocalFsProvider` (streaming batches + cheap metadata, stat, child folders for tree/breadcrumb menus, typed error mapping, cancellation) and `watch_directory` (`notify` 8.2.2, debounce/coalesce, overflow).
- `kestrel-platform-win`: `open_with_default_app` (ShellExecuteW + no-association/Open-with hint), `list_roots` (drive letters, labels, types, capacity).
- `kestrel-platform-linux`: `open_with_default_app` (non-blocking `xdg-open` spawn), `list_roots` (`/` + `/mnt`, `/media/$USER`, `/run/media/$USER`).
- `apps/desktop/src-tauri`: typed IPC commands — `get_browser_bootstrap`, `resolve_path_input`, `local_parent_location`, `list_directory_stream`, `cancel_stream`, `list_child_folders`, `open_item`, `get_favorites`/`set_favorites`, `get_recents`/`record_recent`/`remove_recent`/`clear_recents`, `set_watched_paths`, `create_kestrel_window` (async to avoid blocking WebView2 window creation), `save_window_session`, `close_window_session`, `merge_all_windows`, `take_cli_request`; `BrowserDataStore` JSON persistence (`favorites.json`, `recents.json`, `session.json`, atomic writes, corrupt-file fallback, merge suppression); single-instance plugin + CLI parser; capabilities allow `main` and `win-*` windows (core window/event permissions + `allow-set-title`).

Frontend:

- `stores/browser.ts`: tabs/history/selection/sort/streaming/refresh, session save/restore/merge, favorites/recents, dropped-tab adoption, in-flight cancellation on new navigation.
- `components/browser/`: `BrowserWorkspace` (init, CLI open events, watcher subscription, delayed skeleton, empty/hidden-only/error states, announcements, title sync), `AddressBar` (breadcrumbs, sibling menus, overflow ellipsis, editable path with suggestions/validation, drop targets, `PathBar`), `DetailsView` (virtualized WAI-ARIA grid, sorting, keyboard + multi-select, row/background context menus via mouse or Shift+F10/Menu, scroll restore), `HomeHub`, `RecentsView`.
- `components/shell/`: real `TitleBar` tabs (reorder, drag-out new window, cross-window drop payload, context menu, shortcuts, draggable proxy icon), `CommandBar` (Back/Forward/Up/Refresh/Stop, History dropdown, Go menu incl. Recent folders, New/View/Sort menus, overflow), `Sidebar` (Favorites pin/unpin/drag reorder/context menu, quick access, Locations/roots/placeholders, lazy `FolderTree`), `StatusBar`, `SettingsDialog` switches, `AppShell` shortcuts.

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 85 files, 0 errors/warnings | 85 files, 0 errors/warnings |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 10 files / 81 tests pass | 10 files / 81 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 8 passed, 2 benchmark tests skipped by default | 8 passed, 2 skipped |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass | pass |
| `cargo test --workspace` | 78 passed + 1 ignored benchmark (core 34, fs-local 15, platform-linux stub 1, platform-win 8, desktop 20) | 80 passed + 1 ignored benchmark (core 35, fs-local 17, platform-linux 8, platform-win 0, desktop 20) |

Test coverage includes: path splitting/URI/drop parsing; store init/navigation/history invariants + cap/forward truncation/selection/range/sort/favorites/recents/watcher refresh/session restore/merge/reveal/dropped tab; multi-batch stream accumulation (1,000 items); rapid navigation cancellation; missing-folder errors; workspace UI flows (sidebar, history, sorting, selection, editable path validation + suggestions, empty/hidden folders, tabs, context menus, keyboard context menu, Ctrl+Shift+G, path bar, tree mode, recents, error recovery, status summary); Rust provider/watcher/browser-data/path-rules tests (deep tree, Unicode/emoji, broken symlink on Unix, permission denied on Unix).

## Performance measurements

### 1. Real filesystem streaming (Rust release, `LocalFsProvider`, batch size 300)

Command: `cargo test --release -p kestrel-fs-local benchmark_large -- --ignored --nocapture`

| Folder size | Platform | First batch (first-paint signal) | Full scan | Cancel after first batch |
|---|---|---|---|---|
| 1,000 files | Windows 11 NTFS (temp) | 0.78 ms | 2.19 ms | 0.61 ms |
| 100,000 files | Windows 11 NTFS (temp) | 13.08 ms | 198.97 ms | 10.22 ms |
| 1,000 files | WSL2 Ubuntu 24.04 ext4 (`$HOME/tmp`) | 1.02 ms | 3.03 ms | 1.00 ms |
| 100,000 files | WSL2 Ubuntu 24.04 ext4 (`$HOME/tmp`) | 0.70 ms | 261.34 ms | 0.73 ms |

Both first-batch numbers are far below the Section 4.8 budget (≤ 500 ms for 100k first paint); cancellation stops after the first emitted batch.

### 2. Browser first paint with mock IPC (Chromium via Playwright)

Command: `KESTREL_BENCH=1 pnpm --filter @kestrel/desktop test:e2e -- phase2-bench` (PowerShell: `$env:KESTREL_BENCH="1"`).

The mock streams synthetic `benchmark-1k` / `benchmark-100k` folders lazily (8 ms initial delay + 3 ms per batch, 256 items/batch, enough to model asynchronous streaming; timings include Playwright input overhead).

| Folder | Time to first row visible | Time to completion (`status` count) | Rendered rows in DOM | Deep scroll |
|---|---|---|---|---|
| 1,000 items | 101 ms | 133 ms | 34 | — |
| 100,000 items | 93 ms | 5,120 ms (mock 391-batch timers + sort) | 34 | row 50,000 renders after scroll |

Cancel benchmark: clicking Stop after the first batch stops the 100k stream at ~4–5k items (4,352 and 5,120 observed in runs) with no error/freeze; status summary shows the partial count. Full 100k-row virtualization scroll baseline was measured in Phase 1 (60.06 fps, `docs/qa/phase1-benchmarks.md`); real WebView2 100k full-render timing remains part of the Phase 13 performance audit (same precedent as Phase 1's harness note).

## Real runtime verification

### Windows 11 WebView2 (release build)

Built with `pnpm --filter @kestrel/desktop tauri build --no-bundle` → `target/release/kestrel.exe`.
Scripts connect to WebView2 CDP (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=...`) against isolated `KESTREL_HOME` config dirs and temp fixtures.

`pnpm --filter @kestrel/desktop smoke:real` — **REAL_SMOKE_OK** (all PASS):

- sidebar populated from real backend bootstrap; sidebar navigates to real `Documents`; editable path navigates to fixture (Windows hidden attribute excluded, Unicode `café 日本語 😀.txt` rendered, breadcrumbs update);
- real `notify` watcher adds/removes an externally created file while preserving the selection and status summary;
- sort headers toggle ascending/descending; double-click opens folder; Up returns to parent and selects the child folder;
- new tab opens Home; Ctrl+T/Ctrl+W/Ctrl+Shift+T and middle-click manage tabs;
- row context menu pins a favorite (persisted in `config/favorites.json`); Copy path toast; session saved to `config/session.json`;
- closing the main window keeps the 2-tab session; relaunch restores active tab location, favorites and real folder entries;
- Open in New Window creates a real second WebView2 window with its seeded session; Merge All Windows into Tabs closes the second window and adds its tab; final 3-tab merged session persisted on close.

`pnpm --filter @kestrel/desktop smoke:cli` — **CLI_SMOKE_OK** (all PASS):

- second-instance activation with `path --new-tab` opens a new tab in the running window;
- second-instance activation with `path --new-window` creates a real second window;
- `--select <file>` opens the parent folder tab and selects the file.

Additional probe (unclean exit): with two windows open (`main` + `win-*`), force-terminating and relaunching restored both saved windows (`restore_saved_windows`) and both pages loaded `Home — Kestrel`.

Defects found and fixed during real-runtime verification:

1. `create_kestrel_window` synchronous Tauri command deadlocked WebView2 window creation on the main thread → made async; new windows now open correctly.
2. Streamed folder refresh appended fresh batches onto the retained snapshot (duplicate rows/selection counts) → first batch now replaces the snapshot; regression test added.
3. Navigating to a folder cleared the stored `requestId` before the new load, so the previous 100k stream was not cancelled → old request is now cancelled explicitly; regression assertion added.
4. Closing the main window deleted `session.json`'s main entry, breaking session restore → main keeps its saved tabs; secondary windows remove themselves on close. `restoreSession` setting now gates main-window restore (`get_browser_bootstrap`).
5. Capabilities only covered the `main` window; secondary `win-*` windows now get the same minimal core permissions.

### Linux (WSL2 Ubuntu 24.04)

- `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`: pass (80 tests + 1 ignored benchmark).
- `pnpm exec biome check .`, `typecheck`, `vitest` (81), `build`, Playwright e2e (8 passed, 2 skipped): pass.
- `pnpm --filter @kestrel/desktop tauri build --no-bundle`: produced 6.4 MiB release binary (`/home/rajat_malik/kestrel-target-linux/release/kestrel`).
- WSLg launch with isolated `KESTREL_HOME`: process alive after 8 s (RSS 195 MB in WSLg), log `Kestrel shell ready`, `config/settings.json` and `config/session.json` written. Software EGL warnings from headless WSLg (`libEGL/MESA ZINK`) are environmental and did not prevent startup.

## Residual notes

- Physical cross-window tab drag gesture (dragging a tab onto another window's tab strip) is implemented through HTML5 drag data (`application/x-kestrel-tab` payload + source close on accepted move) and covered indirectly by unit tests for tab adoption/close; the physical multi-window mouse gesture is manual QA (like the Phase 1 Linux drag gesture).
- Linux interactive WebView2-equivalent driver is not available for WebKitGTK over CDP; real Linux coverage is Rust backend tests + full Playwright UI suite in Chromium (mock IPC) + release binary WSLg launch. The real full-stack UI flow is driven on Windows WebView2.
- Opening external files with their default app is covered by platform unit tests and error mapping; the smoke scripts navigate folders and avoid launching external applications.
- "Open with…" chooser UI is Phase 9; Phase 2 surfaces a clear no-association hint.
- Local CI reproduction passed; remote GitHub Actions has not yet validated the current uncommitted working tree (history through 1.7.0 is on origin/main).
- Phase 2 lazy metadata policy: listings do only cheap stats; asynchronous hydration for thumbnails/folder-size/tags arrives with Phases 3/4/13.
