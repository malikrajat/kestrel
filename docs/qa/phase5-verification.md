# Phase 5 verification — file operation engine, Trash and undo

Date: 2026-12-15
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4).
Scope: plan items 5.01–5.15, the Phase 5 exit gate and the owner's light-theme request (Finder-inspired
soft neutral backgrounds instead of pure white content).

## Implementation summary

Rust (core/platform crates remain Tauri-free):

- `crates/kestrel-ops` (new): ADR-backed job engine (`docs/adr/ADR-003-operation-engine.md`).
  - `model.rs`: operation domain model (`OperationKind` copy/move/trash/delete/restore/deleteFromTrash/
    emptyTrash, `JobStatus`, items, conflict/error prompts, summary, history descriptors, recovery info).
  - `path_safety.rs`: descendant/cycle checks with symlink resolution, same-file identity (Unix dev+ino /
    Windows canonical paths), Windows/Linux name validation, Keep Both naming, long-path `\\?\` helper,
    free-space probe (`statvfs`/`GetDiskFreeSpaceExW`), non-following tree scan.
  - `fs_ops.rs`: `CopyFileExW` progress/cancel callback + `MoveFileExW` replace on Windows;
    `copy_file_range` with buffered fallback on Linux; temp `.kestrel-part-*` staging, optional FNV-1a
    verify, timestamp/permission preservation, symlink copy as link, non-following recursive delete,
    read-only clearing, case-only rename.
  - `engine.rs`: FIFO queue with one active job; 4-worker bounded pool for sibling files ≤4 MiB; 50 ms
    progress throttling with smoothed speed/ETA; pause/resume/cancel; conflict Replace/Skip/KeepBoth/Merge
    + apply-to-all; Replace backup/rollback (`.kestrel-old-*`); auto-retry sharing violations
    (50/150/300 ms) then typed error prompts Retry/Skip/SkipAll/Cancel/RetryElevated; end-of-job summary;
    history undo/redo via inverse outcomes (copy undo trashes new copies, redo restores; move/trash/restore
    symmetric); fault-injection hook; journal/temp hooks.
  - `elevation.rs`: validated single-op helper spec/log protocol, CLI helper runner
    (`--elevated-helper`), progress/result parsing.
- `kestrel-core::trash`: shared `TrashEntry` (opaque id, name, kind, originalPath, deletedMs, size,
  optional error, skipped internal data/meta paths) + local ISO helpers.
- `kestrel-platform-win::trash_win`: Recycle Bin delete via `IFileOperation`
  (`FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOFX_RECYCLEONDELETE`), `$I`
  version-1/2 metadata parser, per-drive current-user SID listing, short/long path matching via
  `GetLongPathNameW`, metadata removal, UAC `runas` helper launch, Windows toast notifications.
- `kestrel-platform-linux::trash`: freedesktop Trash spec (home + per-volume `.Trash/$UID` sticky-bit
  checks / `.Trash-$UID`), percent encoding/decoding, `.trashinfo` parse/write, collision-safe naming,
  corrupt-entry reporting, per-volume listing via `/proc/mounts`, `pkexec` helper launch, `notify-send`.
- `apps/desktop/src-tauri`:
  - `operation_journal.rs`: SQLite `app.db` journal of in-flight jobs + temp paths; recovery scan reports
    incomplete jobs and cleans only `.kestrel-part-*` files; acknowledge clears rows; tests for
    persistence/recovery/user-file safety.
  - `operation_elevation.rs`: desktop `ElevationRunner` launching the helper and polling its JSON-lines log.
  - `commands.rs` / `lib.rs`: 18 new typed commands (start/list/pause/resume/cancel/conflict/error/history/
    undo/redo/retry failed/retry elevated/remove/list trash/auto purge/OS notification/recovery/
    acknowledge); `AppState` owns the engine/journal; engine event sink broadcasts `operation-updated` and
    updates taskbar/launcher progress; launcher auto-purge task runs on launch and every 6 h; main.rs
    dispatches `--elevated-helper` before Tauri starts; settings changes update default transfer flags.
  - `main.rs`: helper mode exits with the helper's status code.
- Copy throughput benchmark example: `crates/kestrel-ops/examples/bench_copy.rs`.

Frontend:

- `lib/ipc/{types,client,mock,mock_fs,mock_ops}.ts`: Phase 5 contract + 18 commands; mock filesystem
  operations (copy/move/delete/trash/restore/empty) and mock job runner mirroring the Rust engine
  (queue, delayed progress for tests, pause/resume/cancel with rollback, conflict/error prompts,
  Trash, undo/redo, fault injection and crash-recovery injection hooks).
- `stores/operations.ts`: event subscription, stale-snapshot protection, job/history/recovery store,
  terminal toasts with Open destination / Open Trash / Show restored / View details / Retry failed /
  Undo actions, live announcements, OS notification hook, cancel/permanent-delete confirmations.
- `stores/clipboard.ts` / `stores/drag.ts`: removed the Phase 4 operation stub (`operationsStub.ts`
  deleted); paste/cut/paste-move (Ctrl+Alt+V), internal/external drop, right-drag menu and Trash drop call
  the real engine; cut clips are consumed only after the move job is accepted; OS drag-out move refreshes
  source folders with feedback.
- `lib/actions.ts` / `lib/keymap.ts`: real enablement for Move to Trash, permanent delete, Trash actions
  (restore/delete/empty), undo/redo; Windows preset Ctrl+Z/Ctrl+Y, macOS-style Ctrl+Z/Ctrl+Shift+Z;
  Shift+Delete permanent delete confirmation; F2/Enter/Space placeholders retained for Phase 6/7.
- `stores/browser.ts`: new `trash` tab provider loading via `listTrash` with original path/date
  deleted/size/kind/error fields, selection preservation, and `handleOperationCompleted` refreshing
  affected local/Trash tabs and selecting newly created items.
- Components:
  - `TrashView`: accessible WAI-ARIA grid with columns Name / Original location / Date deleted / Size /
    Kind, Restore, Restore All, Delete Immediately, Empty Trash (confirmations), context menu, keyboard
    navigation, corrupt-entry warning badge, empty state.
  - `OperationOverlays`: conflict dialog (compare existing vs incoming name/location/kind/size/modified,
    Replace / Skip / Keep Both / Merge Folders when both folders / Apply to all / Cancel operation),
    error dialog (Retry / Skip / Skip All / Cancel / Retry as administrator with scope confirmation),
    permanent-delete confirm, cancel confirm, crash-recovery dialog.
  - `JobCenter`: expanded dialog (job list, origin prefix, progress bar/percent, current path, item
    counts, bytes, speed, ETA, warnings, expandable per-item details, error list, Pause / Resume / Cancel /
    Retry failed / Retry as administrator / Dismiss, undo/redo shortcuts) and compact status-bar job button
    + popover with progress and controls.
  - `Sidebar`: enabled Trash location; `BrowserWorkspace`: Trash view routing; `StatusBar`: Trash summary
    and job status button; `CommandBar`: Undo/Redo/Job Center entries; `SettingsDialog` General: preserve
    timestamps, verify copy, background notifications, OS notifications switches.
  - `Toast`: optional action buttons for completion toasts.
  - `components/browser/TrashView.tsx`, `components/operations/*`: all new strings in
    `apps/desktop/src/i18n/en.json`.
- Theme (owner request): light tokens changed from Explorer neutral white to macOS Finder-inspired soft
  neutral surfaces — app/chrome `#e8e8e8` (titlebar `#e9e9e9`, command bar `#efefef`), sidebar `#e6e6e6`,
  content `#f5f5f5` (no pure white content), elevated dialogs/popovers `#fafafa`, borders `#d8d8d8` /
  `#bfbfbf`, text `#1d1d1f` / `#4b4b4e` / `#717176`; no blue tint. Dark theme unchanged. Phase 3 visual
  snapshots regenerated on Windows and Linux; Phase 4 surface assertions and real smoke checks updated.
  *Note (Phase 6 follow-up): the owner asked for an even calmer light background; current tokens are
  `#dedede` chrome, `#dbdbdb` sidebar and `#e9e9e9` content, with win32/linux snapshots and smoke
  assertions regenerated. See `docs/qa/phase6-verification.md`.*

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 131 files, 0 errors/warnings | 131 files, 0 errors/warnings |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 21 files / 140 tests pass | 21 files / 140 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 22 passed + 4 gated benchmarks skipped (26 total; 3 visual snapshots regenerated win32) | 22 passed + 4 skipped (3 visual snapshots regenerated linux) |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass (rustc 1.95) | pass (rustc 1.100) |
| `cargo test --workspace` | 132 passed + 1 ignored benchmark (core 40, fs-local 15, ops 17 + 13 engine tests, platform-linux stub 1, platform-win 13, desktop 33) | 135 passed + 1 ignored benchmark (core 42, fs-local 17, ops 17 + 13 engine tests, platform-linux 13, platform-win 0, desktop 33) |

New frontend coverage: `Phase5.test.tsx` (8 integration scenarios: apply-to-all Keep Both + selection
follow/undo/redo/Replace, folder Merge with inner conflict prompts, Job Center progress/pause/resume/
expand/cancel confirmation, access-denied retry-as-administrator + disk-full skip/retry summary, Trash
view delete/restore/permanent delete/empty/keyboard, Ctrl+Alt+V paste-move, recovery dialog, Settings
operation flags + confirmTrash toggle). `e2e/phase5.spec.ts` (3 browser scenarios: Trash lifecycle,
Keep Both + undo/redo, Job Center pause/resume + item details). Existing Phase 4 tests updated for the
real engine. New Rust coverage: 17 ops unit tests; 13 engine integration tests (copy/move/undo/redo,
symlinks/cycles, conflict matrix skip/keep-both/replace/apply-all/merge inner conflicts, case-only
name collision, auto-retry sharing violation + disk-full skip/retry/cancel prompts, mock elevated
runner + retry failed elevated, pause/resume/cancel with temp cleanup, Trash round-trip restore/conflict/
permanent delete/empty, auto-purge, real Recycle Bin/Trash integration); 2 SQLite journal/recovery
tests; desktop 33 tests.

## Copy throughput benchmarks (`bench_copy`)

| Platform / size | `std::fs::copy` | Buffered 1 MiB loop | `kestrel-ops` engine |
|---|---|---|---|
| Windows 11, 256 MiB | 2950.9 MiB/s (86.8 ms) | 739.0 MiB/s (346.4 ms) | 2811.5 MiB/s (91.1 ms) — 95.3% of native |
| Windows 11, 4300 MiB (>4 GiB) | skipped | skipped | 1457.2 MiB/s (2.95 s) — full >4 GiB copy succeeded |
| WSL2 Ubuntu 24.04, 256 MiB | 2200.7 MiB/s (116.3 ms) | 1656.2 MiB/s (154.6 ms) | 1463.7 MiB/s (174.9 ms) — 66.5% of native |

Note: the 4.3 GiB Windows run used `BENCH_SKIP_NATIVE=1` because back-to-back 4.3 GiB native + buffered
+ engine writes (≈13 GiB) hit disk writeback throttling; a clean single 4.3 GiB engine copy sustained
1.46 GiB/s. WSL engine copy uses `copy_file_range` in 1 MiB checkpoints (cancel/pause responsive).

## Real runtime verification (Windows 11 WebView2)

`pnpm --filter @kestrel/desktop smoke:phase5` (after `cargo build --release -p kestrel-desktop
--features custom-protocol`) — **REAL_SMOKE_PHASE5_OK**:

- Finder-like light surfaces verified in the real WebView (`rgb(232,232,232)` body/chrome,
  `rgb(245,245,245)` content, `rgb(230,230,230)` sidebar);
- real fixture listing; conflict Replace through the real Rust engine replaced `Alpha/notes.txt` on disk;
- real Job Center listed engine jobs with expandable per-item details;
- real Windows Recycle Bin round-trip: Delete moved `trash-me.txt` through `IFileOperation`, Trash view
  listed the real `$I`/`$R` entry with original location, Restore returned the file with intact content;
- Shift+Delete confirmed and permanently removed `perm.txt`;
- real copy → Ctrl+Z undo (new copy moved to Recycle Bin) → Ctrl+Y redo (restored from Recycle Bin) with
  disk verification;
- real internal drag/drop moved `drag-me.txt` into `Alpha` on disk;
- app exited cleanly (code 0).

`pnpm --filter @kestrel/desktop smoke:phase4` re-verified with the real engine and new palette
(REAL_SMOKE_PHASE4_OK): real volume keys, real OS clipboard round-trip, cut visuals, paste completion,
real drag-move, right-drag copy, spring-loading + Esc and Columns Back selection.

## Linux (WSL2 Ubuntu 24.04)

- Cargo fmt/clippy clean (rustc 1.100); 135 passed + 1 ignored with isolated `XDG_DATA_HOME` Trash tests
  (real `.trashinfo` write/parse/restore/permanent delete/empty/auto-purge) and the 13 engine integration
  tests passing; copy benchmark above.
- Biome/typecheck/140 Vitest/build clean; 22 Playwright passed + 4 skipped; Linux visual baselines
  regenerated; `bench_copy` 256 MiB engine copy 1463.7 MiB/s.

## Residual notes / manual QA items

- 4.3 GiB copy verified on Windows 11; Linux 4.3 GiB run not repeated (256 MiB benchmark + 4 GiB-capable
  u64 paths covered by Rust tests). Cross-volume USB/SMB disconnect and secondary-volume Linux Trash
  (`.Trash-$UID` on a real second mount) remain manual QA items per Appendix D.4 because no removable/SMB
  media is attached in this environment; the per-volume path logic is unit-tested and home-trash +
  Recycle Bin round-trips are automated.
- Real UAC/pkexec elevation prompts are not automatable headlessly; helper protocol/spec/log parsing,
  single-op execution, mocked elevation runner, retry-as-administrator prompt and elevated retry job are
  automated, and "copy a protected-folder file with UAC" remains a manual Windows check.
- Undo scope (documented in ADR-003): copies undo to Trash; moves/trash/restores invert symmetrically;
  permanent deletes and empty-trash are not undoable; replaced destination originals are not restored.
- Windows ACLs/alternate data streams are not cloned by the copy engine; verify-copy uses FNV-1a 64
  (setting default off) and hooks are test-covered. Taskbar/launcher progress is wired through Tauri's
  `set_progress_bar`; OS notification delivery depends on the desktop notification service
  (Windows toast / `notify-send`).
- Local CI reproduction passed; remote GitHub Actions has not yet validated the current uncommitted working tree; every CI step was reproduced
  locally on Windows 11 and WSL2 Ubuntu 24.04.
