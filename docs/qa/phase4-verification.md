# Phase 4 verification — selection, keyboard, clipboard and drag-and-drop

Date: 2026-12-15
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4).
Scope: plan items 4.01–4.17 and the Phase 4 exit gate (including the owner's neutral-Explorer color and Columns horizontal continuity requests).

## Implementation summary

Rust (core/platform crates remain Tauri-free):

- `kestrel-core`: `ClipboardPayload`; pure URI-list / GNOME copied-files / `%XX` encoding helpers and tests.
- `kestrel-platform-win`: Windows clipboard interop with `CF_HDROP` (wide `DROPFILES`), `Preferred DropEffect` (copy/move), private `KestrelFiles` JSON format; `volume_key` via `GetVolumePathNameW`; `start_drag_out_with_effects` advertises COPY/MOVE; tests for HDROP round-trip, clipboard payload round-trip (skips cleanly when the desktop session has no clipboard access) and volume keys.
- `kestrel-platform-linux`: GTK clipboard read/write (`text/uri-list`, `x-special/gnome-copied-files`, plain paths, `x-kestrel-files`), pure helper tests, `volume_key` via `st_dev` nearest-existing-ancestor, GTK drag-out with copy/move action.
- `apps/desktop/src-tauri`: typed commands `get_clipboard_files`, `set_clipboard_files`, `get_volume_key`, `start_drag_out` (plus existing `spike_start_drag_out`), all registered and validated.

Frontend:

- `lib/selection.ts`: pure selection helpers (`invertSelection`, `rangeSelection`, `toggleSelection`, `reconcileSelection`, `moveSelectionTo`, marquee normalization/intersection).
- `lib/keymap.ts`: Windows/PC and macOS-style preset resolver (Enter open vs rename, Ctrl+Down/Ctrl+O open, F2 rename, Space Quick Look hook, back/forward/up/edit-path/copy-path/paste-move/delete/permanent-delete/properties/toggle-hidden/context-menu), shortcut labels, IME composition detection.
- `lib/actions.ts`: central action enablement matrix (`getActionState`) covering empty/multi selection, read-only providers (Trash/search/archive), in-progress rename, clipboard availability and navigation state; used by context menus, CommandBar overflow and shortcuts.
- `lib/dragRules.ts`: same-volume move / cross-volume copy, Ctrl copy, Shift move, Ctrl+Shift shortcut, right-drag default; invalid drop validation (same parent, into itself/descendant, read-only, Smart Folder no-op, Favorites/Tab folder-only, tags, Trash); platform-aware `parentPath`.
- `lib/typeAhead.ts`: buffered Unicode type-ahead with repeated-prefix cycling and contained fallback.
- `stores/clipboard.ts`: OS clipboard synchronization on focus/external change, copy/cut payload writes, cut dimming + badge state, stale cut clearing, paste through the Phase 5 operation stub, copy names, external clipboard adoption.
- `stores/operationsStub.ts`: typed copy/move/trash/shortcut request recorder with toast + live-region announcements (no filesystem mutation before Phase 5).
- `stores/drag.ts`: pointer drag controller (5 px threshold, multi-select source, preview/count badge, Esc cancel, auto-scroll near edges), drop target highlight/resolution, spring-loaded folders (configurable delay, nested stack, Space immediate, Esc/leave restore), right-drag menu, Trash confirmation, OS drag-out on leaving the window, Tauri `onDragDropEvent` drag-in pipeline, long-press context menu for touch/pen.
- Views/components: unified selection + marquee (Icons/Tiles/Content/List/Details), cut attrs/badges, drop-target attributes on entries/empty folder/sidebar/breadcrumbs/path bar/tabs/columns, middle-click folder new tab, F10/Shift+F10 context menu, Ctrl+movement focus-only, Shift+movement range, type-ahead IME guard, Ctrl+wheel zoom in Icons/Tiles/Gallery, Shift+wheel horizontal scroll in Columns/List/Gallery; `EntryVisual` cut badge; `DragOverlay` preview/right-drag menu/Trash dialog; `AppShell` clipboard shortcut handling, OS drag-in listener, mouse back/forward buttons, clipboard focus sync.
- Columns view continuity + neutral colors: same-folder navigation no longer pushes duplicate history; navigating into a child remembers the child in the parent history entry so Back/Forward selects it; Columns view syncs ancestors/current path and keeps horizontal Shift+wheel scroll; design tokens now use neutral Windows 11 File Explorer surfaces (`#f3f3f3` / `#ffffff` light, `#202020` / `#2b2b2b` dark) with no blue-tinted background; accent/icon colors remain independent.

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 124 files, 0 errors/warnings | 124 files, 0 errors/warnings |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 20 files / 132 tests pass | 20 files / 132 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 19 passed + 4 gated benchmarks skipped (3 visual snapshots updated to neutral surfaces, win32) | 19 passed + 4 skipped (3 visual snapshots updated, linux) |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass | pass |
| `cargo test --workspace` | 96 passed + 1 ignored benchmark (core 38, fs-local 15, platform-linux stub 1, platform-win 11, desktop 31) | 97 passed + 1 ignored benchmark (core 39, fs-local 17, platform-linux 10, desktop 31) |

New frontend coverage: `selection.test.ts`, `keymap.test.ts`, `actions.test.ts`, `dragRules.test.ts`, `typeAhead.test.ts`, `Phase4.test.tsx` (7 integration scenarios: selection/invert/marquee/Back restore, clipboard push/paste/cut/dim/external adoption/context enablement, keymap presets/type-ahead/middle-click, mouse back-forward/Shift+wheel, Columns hierarchy/Back child selection/no duplicate history, internal drag/drop/right-drag/invalid drops/sidebar folder/Trash confirm/tab/Favorites, spring-loading/Esc/external OS drop), and `e2e/phase4.spec.ts` (5 browser scenarios: neutral surfaces, clipboard keyboard/context menu, marquee/type-ahead/F2/Space, drag/right-drag/spring-loading, Columns continuity).

## Real runtime verification (Windows 11 WebView2)

`pnpm --filter @kestrel/desktop smoke:phase4` (after `tauri build --no-bundle`, release binary) — **REAL_SMOKE_PHASE4_OK**:

- neutral Explorer light surfaces verified in the real WebView (`rgb(243,243,243)` chrome/sidebar, `rgb(255,255,255)` content);
- fixture listing from real disk; real Rust `get_volume_key` returned matching volume keys for two same-volume paths;
- real OS clipboard payload round-trip PASS (`CF_HDROP` + `Preferred DropEffect` + `KestrelFiles` JSON via Rust commands; matches the encoding/format helpers covered by Rust tests and mock UI tests);
- Cut dims/badges the row; paste queues a move through the operation stub with toast; internal pointer drag queues a move onto a real folder; right-button drag menu queues a copy; spring-loaded folder opens on hover and Esc restores the original folder; Columns view drills into a real folder and Back selects the child folder.

## Linux (WSL2 Ubuntu 24.04)

- Cargo fmt/clippy clean; 97 passed + 1 ignored including new core clipboard URI helpers, Linux clipboard/volume tests and GTK drag-out compile.
- Biome/typecheck/132 Vitest/build clean; 19 Playwright passed + 4 gated benchmarks skipped; Linux visual baselines regenerated for neutral surfaces.

## Residual notes

- File operations (paste, internal drop, Trash) route through the typed Phase 4 operation stub; actual filesystem mutation, Trash restore and undo arrive in Phase 5 (item 5.12 wires the real engine).
- OS drag-out advertises copy/move effects and drag-in consumes Tauri native drag events; physical cross-app drag gestures (Explorer/Nautilus/Dolphin) remain a manual/desktop-session QA item because Linux WebKitGTK CDP automation is unavailable and a blocking OLE drag loop cannot be driven through headless CDP. The platform drag-out primitives and Windows native drag QA remain covered by the Phase 1 spike tests/scripts.
- Quick Look (Space), rename (F2/Enter in macOS-style) and properties are spec-compliant placeholders with clear feedback until Phases 6/7; shortcuts are enabled/disabled through the central action matrix.
- Trackpad pinch zoom uses browser Ctrl+wheel events and is covered by the Icons/Tiles/Gallery zoom path; touch long-press context menu is implemented with a 550 ms timer and documented for manual device QA.
- Local CI reproduction passed; remote GitHub Actions has not yet validated the current uncommitted working tree (history through 1.7.0 is on origin/main).
