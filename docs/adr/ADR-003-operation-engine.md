# ADR-003 — Custom Rust file-operation engine

- **Status:** Accepted (Phase 5, item 5.01)
- **Date:** 2026-12-15
- **Owner:** Rajat
- **Related plan items:** 4.08, 4.13, 5.01–5.15, Section 4.6

## Context

Copy, move, delete-to-trash, permanent delete, restore, conflict resolution, retry, pause/resume/cancel,
undo/redo and crash recovery must behave consistently on Windows 11 and Linux, stream progress without
blocking the UI, never lose data on cancel/failure, and interoperate with the native Recycle Bin and
freedesktop Trash. Delegating to the Explorer copy dialog or ad-hoc `std::fs` calls cannot provide a
portable queue, conflict model, journal or undo history.

## Decision

Build a custom job engine in a new Tauri-free crate, `crates/kestrel-ops`:

- **Domain model (`model.rs`)**: serializable camelCase snapshots — `OperationRequest` / `OperationKind`
  (`copy`, `move`, `trash`, `delete`, `restore`, `deleteFromTrash`, `emptyTrash`), `OperationJob`,
  `JobItem`, `JobStatus` (`queued`, `running`, `paused`, `waitingConflict`, `waitingError`, `completed`,
  `completedWithErrors`, `cancelled`, `failed`), `ConflictInfo` / `ConflictResolution`, `ErrorPrompt` /
  `ErrorResolution`, `OperationSummary`, `HistoryState`, `OperationRecoveryInfo`.
- **Queue and concurrency**: FIFO job queue with **one active job at a time** so conflict/error prompts and
  undo-history ordering stay deterministic; queued jobs appear in the Job Center and can be cancelled
  before they start. Within a folder copy, sibling regular files up to 4 MiB are copied by a bounded
  **4-worker** pool; folders, large files and all other steps stay ordered. Progress events are throttled
  to 50 ms (≤20 Hz) and carry bytes done/total, smoothed transfer rate, ETA, current path and item counts.
- **Cancellation / pause**: each job has shared `TransferControl` flags (`AtomicBool` pause/cancel). Copy
  loops check a safe checkpoint at least every 1 MiB; Windows `CopyFileExW` checks the same flags from its
  progress callback. Pause blocks without touching in-flight bytes; resume continues; cancel removes
  partial `.kestrel-part-*` files. A cross-volume move deletes the source only after the copy verifies
  and completes.
- **Primitives (`fs_ops.rs` / `path_safety.rs`)**: Windows copy uses `CopyFileExW` with progress/cancel
  callback and `MoveFileExW` replace; Linux copy uses `copy_file_range` with a buffered fallback.
  Temporary files live next to the destination as `.kestrel-part-<job>-<n>` and are renamed only after
  optional FNV-1a verification. Symlinks/junctions are copied as links and never followed while recursing
  or deleting; extended-length `\\?\` paths are used for long Windows paths; reserved names, trailing
  dots/spaces, case-only renames, same-file/descendant checks and free-space preflight are centralized.
  Preserve-timestamps/permissions is best-effort (POSIX mode, file times; Windows ACLs are not cloned).
  Source-modified-during-copy semantics are snapshot/best-effort; an optional FNV checksum verification
  mode is available.
- **Trash providers (`kestrel-platform-win` / `kestrel-platform-linux` + `kestrel-core::TrashEntry`)**:
  Windows delete uses `IFileOperation` with undo enabled and `FOFX_RECYCLEONDELETE` (no silent permanent
  fallback); entries are listed from per-drive `$Recycle.Bin/<SID>` `$I`/`$R` pairs and restored by moving
  `$R` back to the stored original path and removing `$I`. Linux implements the freedesktop Trash spec
  (home `$XDG_DATA_HOME/Trash` and per-volume `.Trash/$UID` / `.Trash-$UID` with sticky-bit/symlink safety
  checks, `.trashinfo` percent-encoded paths and local deletion dates). Corrupt/inaccessible entries are
  surfaced with an error instead of being hidden. Auto-purge (default 30 days, 0 = never) runs on launch
  and every 6 hours.
- **Conflict handling**: replace, skip, keep-both (`name (1).ext` / `name (1)` collision loop), merge folders
  (nested folder/folder conflicts merge automatically; inner file conflicts prompt) and apply-to-all.
  Replace stages the existing destination under `.kestrel-old-*` and rolls back if the replacement fails
  or is cancelled.
- **Error handling**: sharing violations (`FILE_IN_USE`) auto-retry up to 3 times with 50/150/300 ms
  backoff, then prompt with Retry / Skip / Skip All / Cancel / Retry as administrator; retryable typed
  errors follow the same prompt; an end-of-job summary carries every error with path/code/message/detail.
- **Elevation helper (`elevation.rs`)**: the same executable invoked with `--elevated-helper <spec.json>`
  runs a single validated copy/move/delete spec (UAC `runas` on Windows, `pkexec` on Linux). The helper
  receives only that spec, writes JSON-lines progress/results to a private log file, and the main app
  polls it. No credentials are stored; if elevation is denied/unavailable the original error prompt remains.
- **Undo/redo**: session-wide stacks of `HistoryEntry { descriptor, action: Vec<HistoryOp> }` where actions
  are explicit inverse operations (`MoveExact`, `TrashPath`, `RestoreTrash`). Copy undo moves newly created
  copies to Trash; redo restores them; move/trash/restore invert symmetrically. Undo snapshots only the
  actually completed outcomes; partially failed items leave the unaffected items reversible. New user
  operations clear the redo stack. Undo/redo run as normal engine jobs (visible in Job Center) with the
  same conflicts/errors/cancel semantics.
- **Journal and recovery**: `apps/desktop/src-tauri/src/operation_journal.rs` persists in-flight job
  snapshots and `.kestrel-part-*` temp paths in SQLite `app.db`; completed jobs delete their rows. On
  startup, unfinished jobs are reported in a recovery dialog and only recorded Kestrel part files are
  cleaned; no unknown user file is silently removed.
- **Wiring**: `apps/desktop/src-tauri/src/commands.rs` exposes typed commands (`start_operation`,
  `list_operations`, pause/resume/cancel, conflict/error resolution, history, undo/redo, retry failed /
  elevated, remove, `list_trash`, `run_trash_auto_purge`, `send_operation_notification`,
  `get_operation_recovery`, `acknowledge_operation_recovery`). The engine event sink broadcasts
  `operation-updated` to webviews and updates the OS taskbar/launcher progress bar. Background completion
  notifications are opt-in; OS notifications call the Windows toast API or `notify-send` on Linux.
  The Phase 4 `operationsStub.ts` was removed; clipboard paste, drag/drop, Trash drop, Shift+Delete,
  context menus and shortcuts all call the real engine. Completion events refresh affected folders/Trash
  and select newly created items without flicker.

## Alternatives considered

| Option | Why not |
|---|---|
| Delegate copy/move/delete to Explorer / Nautilus dialogs | No portable queue, progress, conflict policy, undo journal or background operation; blocks the app UI. |
| Use a third-party file-manager backend crate | Few provide Recycle Bin/Trash restore, pause/resume, conflict/undo and fault-tolerant temp-file semantics on both OSes; hard to audit for data safety. |
| Windows `SHFileOperation` / Linux shell scripts | Legacy/shell-dependent, no typed errors, no pause/cancel control, weak journaling/recovery. |
| Multiple concurrent jobs | Faster for unrelated jobs but complicates conflict prompts, job history ordering and undo stack consistency; revisit in Phase 13/14 if benchmarks justify it. |

## Consequences

- Positive: one portable, testable engine with deterministic behavior, typed errors, fault-injection
  hooks, native Trash interop, crash journal and undo/redo; core crates remain Tauri-free.
- Trade-offs: one active job at a time; Windows ACLs/creation time beyond `CopyFileExW` behavior are not
  cloned; Linux `copy_file_range`/buffered fallback does not copy extended attributes/ACLs; undo does not
  restore overwritten destination files (Replace is consented data replacement; backup is used only for
  rollback on failure/cancel); elevated helper is a single-operation scope and must be triggered from the
  error prompt/summary.
- Verification: `docs/qa/phase5-verification.md` (unit/integration/UI/E2E/real WebView2 smoke on Windows
  and WSL2 Ubuntu 24.04; fault injection for sharing violations/disk full/access denied; real SQLite
  journal recovery; 256 MiB and 4.3 GiB copy benchmarks).
