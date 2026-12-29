# ADR-011 — Phase 14 post-1.0 power features

- **Status:** Accepted (Phase 14 implementation decision)
- **Date:** 2026-12-17
- **Context:** Phase 14 is the optional post-1.0 parking lot: dual pane, command palette, batch rename,
  advanced Quick Actions, power tools, an extension API, deferred providers, UX extras and platform extras. It
  must not destabilize the v1.0 surface, core crates remain Tauri-free, IPC stays typed, user data is never
  lost silently, and optional external tools (ffmpeg, Tracker/Recoll, PowerShell, GVFS) must degrade with
  explicit errors rather than assumptions. The repository must remain uncommitted per `AGENTS.md`.

## Decision

### 1. New Tauri-free engine and IPC shape

Engine logic lives in the new `crates/kestrel-power` crate (synchronous filesystem/process work, no Tauri
dependency) with shared DTOs/pure helpers in `kestrel-core::phase14` and OS-specific bridges in
`kestrel-platform-win::phase14` / `kestrel-platform-linux::phase14`. The desktop shell exposes 36 typed
commands from `apps/desktop/src-tauri/src/phase14.rs` (registered in `lib.rs`), runs blocking work through
`spawn_blocking`, and wraps paths that can come from the address bar with the existing
`shell:`/environment-variable resolution in `commands.rs`. The frontend adds matching types/client methods,
a stateful mock (`mock_phase14.ts`) and typed command cases in `mock.ts`. `Settings` gains a validated
`extras` section (icon theme, keybindings, workspaces, bookmarks, view presets) and the session format gains
pane/pin/split fields.

### 2. Dual pane / split view (14.01)

One shared tab list carries a per-tab `pane` assignment (`primary`/`secondary`) plus per-pane active tab ids in
the browser store. Each tab keeps its own location, history, selection and view state, so panes are
independent while remaining normal tabs (reorder/close/duplicate/adopt logic is pane-aware). The window can be
split horizontally or vertically; the divider is a keyboard-resizable `separator` with `aria-valuenow`, and
the stored ratio is an integer percentage clamped to a usable range. Active-pane focus styling and a keyboard
pane-switch shortcut are provided; **linked navigation** follows the other pane when enabled. `F5` copies and
`F6` moves the selection to the other pane through the operations engine; shortcuts are overrideable via the
keybinding editor. Layout/pane/split state serializes in `WindowSession`/`TabSession`. Panes render inside
`BrowserWorkspace` with responsive minimum widths and focus regions.

### 3. Command palette (14.02)

`Ctrl+Shift+P`/`Ctrl+K` opens an accessible combobox/listbox (`SearchCommandPalette`) that fuzzy-ranks
(`fuzzyScore` in `lib/palette.ts`): built-in commands, Settings sections, recent folders, Smart Folders,
tags, bookmarks, workspaces, custom actions and a `Go to path` entry that accepts paths, `shell:` aliases and
allowlisted environment variables. Items display their shortcut, recent commands persist in `localStorage`
(capped at 8) and are surfaced first, and arrow/Enter/Escape handling stays on the input with
`aria-activedescendant`. `registerPaletteCommand` is the extension seam for future command contributors.
Commands execute through existing stores; the palette has no privileged filesystem access.

### 4. Batch rename (14.03)

`kestrel-power::batch_rename` splits planning from execution: `plan_batch_rename` is pure (no filesystem
writes) and produces a per-item preview with `ok`/`unchanged`/`invalid`/`conflict`/`duplicate` statuses.
Options cover plain or regex find/replace (capture-group replacement), templates with numbering
(`{n}`, `{nn}`, `{nnn}`, `{nnnn}`), dates (`{date}`, `{yyyy}`, `{mm}`, `{dd}`), original name (`{original}`,
`{name}`), extension (`{ext}`), case modes, start/step and extension inclusion. Name validation rejects
separators, reserved Windows device names, control characters and trailing dots/spaces; conflict/duplicate
detection accounts for case-insensitive collisions and pre-existing files. `execute_batch_rename` applies the
plan two-phase (temporary names for swaps/case changes) and records one rename undo entry in the shared
`UndoStore`.

### 5. Advanced Quick Actions (14.04)

- **Images:** pure-Rust crop, resize (fit/fill with pixel/dimension guards), 90° rotation, format conversion
  (`preserve`/`png`/`jpeg`/`webp`) and quality controls. An in-dialog canvas adds freehand pen markup and
  saves the composed PNG through `save_image_data`, so annotation stays local.
- **PDF:** pure-Rust page count, merge, split by ranges, extract pages and text watermark/page numbers.
  Encrypted PDFs and files over the size cap return typed unsupported errors; page trees are rebuilt with a
  valid xref/trailer.
- **Media:** native PCM WAV trimming in pure Rust; other audio/video trim/convert uses an optional `ffmpeg`
  found on `PATH` or via `KESTREL_FFMPEG`. When ffmpeg is absent the UI shows the detected status and the
  operation fails with an actionable error instead of guessing at codecs; stream copy vs re-encode and bitrate/
  quality are explicit choices. Converting is codec/format-dependent by design.
- **Atomicity and undo:** every write goes to a sibling temp file and is atomically renamed. Save a Copy
  generates conflict-safe names; Replace backs up the previous bytes in `UndoStore` (30-record cap) or, for
  new files, records a created-file removal. Copy-mode results recorded as created files can be undone too.

### 6. Power tools (14.05)

- **Duplicate finder:** size-bucketed scan with SHA-256 confirmation for equal-size files; tracks distinct
  paths, skips symlinks and accounts for hard links (only `(N-1) * size` is reclaimable for N distinct inodes).
- **Checksums:** streaming CRC32 + SHA-256, verification against an expected hash (algorithm inferred from
  length/format), and `.sha256`/manifest write + verify with missing/failed counts.
- **Folder compare / two-way sync preview:** read-only tree comparison with size/mtime/content-hash equality,
  `same`/`leftOnly`/`rightOnly`/`different`/`typeMismatch`, deterministic suggested copy directions from the
  newer timestamp, and review entries for ambiguous conflicts. It **does not write** to either tree.
- **Disk usage:** bounded depth-first scan with hidden/symlink/size guards and treemap-ready node data.
- **File split/join:** size-capped deterministic part names (`name.part001`), natural sort on join, SHA-256
  verification, optional part deletion after a verified join. Join writes a single `join` undo record that
  removes/restores the joined output and moves part backups back, closing the earlier gap where deleted parts
  were not undoable.
- **Secure delete:** best-effort overwrite (zero fill + fsync) and rename/unlink for regular files only,
  refusing folders/symlinks, with an explicit disclaimer in both result and UI that SSDs, CoW filesystems,
  snapshots and backups may retain data — no physical-erasure guarantee.
- **Bulk metadata/tag editing** reuses the metadata/content store; **Copy to…/Move to…** destination picker
  delegates to the existing operations engine rather than duplicating copy logic.

### 7. Extension / plugin API v1 (14.06)

Plugins are folders under `<config>/plugins/<id>` with a validated `plugin.json` (see `docs/plugins.md`).
API v1 supports out-of-process `actions`, `previewProviders`, `columnProviders` and `archiveProviders` with
runtimes `node`, `python`, `pwsh`, `sh` and `executable`. Entry paths are canonicalized and confined to the
plugin folder; processes receive an argv array, closed stdin, a 15 s default timeout (clamped 100 ms–120 s),
64 KiB stdout/stderr caps, at most 256 paths, and exported `KESTREL_PLUGIN_*` environment values. Declared
permissions are validated against an allowlist and shown in the manager; they are explicitly an advisory
capability contract, **not** an OS sandbox. Two bundled samples and `docs/plugins.md` document manifest fields,
placeholders and limits. The Plugins settings manager installs samples, lists/validates/toggles/removes plugins,
runs actions and tests preview/column/archive providers against the active selection. **Known limitation:**
automatic wiring into main context menus, Quick Look rendering, Details columns and archive browsing is not
done in this slice (recorded in the Phase 14.10 parking lot).

### 8. Deferred providers and integrations (14.07)

- **Windows:** parses `%APPDATA%\Microsoft\Windows\Libraries\*.library-ms` into library descriptors; lists
  non-filesystem shell-namespace items (MTP/portable devices) through a PowerShell `Shell.Application`
  namespace 17 bridge and opens them with `explorer.exe` as system-file-manager fallback; WSL management adds
  validated set-default, terminate and launch-terminal actions; optional Windows Search queries
  `SYSTEMINDEX` through an ADO/PowerShell connector (opt-in, bounded results).
- **Linux:** discovers GVFS MTP/gphoto mounts under `$XDG_RUNTIME_DIR/gvfs` and opens them via `xdg-open`;
  optional Tracker 3 and Recoll connectors run their search CLIs when present on `PATH` and parse
  `file://`/absolute results with a limit; `nfs://` is accepted alongside existing `smb://`, `sftp://` and
  `webdav://` network input paths.
- **Cloud OAuth adapters** remain intentionally out of scope per D-06 (shell-root detection and provider
  verbs only).
- The Providers settings panel plus This PC hub expose libraries, portable devices, connectors and the WSL
  section; missing external tools report availability clearly.

### 9. UX extras (14.08)

- **Workspaces/tab groups** snapshot tabs + active index in validated `extras.workspaces`; **pinned tabs** get a
  `pinned` flag and cannot be closed until unpinned (session-persisted).
- **Address bar:** `shell:` aliases (`shell:Downloads`, `shell:Documents`, `shell:Personal`, `shell:Computer`,
  `shell:Network`, …) and allowlisted environment variables (`%USERPROFILE%`, `$HOME`, `${XDG_CONFIG_HOME}`, …)
  expand on submit and in the native command resolver; the home prefix renders as a clickable `~` breadcrumb;
  editable suggestions include aliases, env vars and bookmarks. Sensitive variables are deliberately excluded.
- **Folder appearance:** color palette, icon glyph and label persist in existing folder customization.
- **Icon themes:** `system`/`colorful`/`monochrome` stored in `extras.iconTheme`, applied via
  `data-icon-theme` on `<html>` with CSS treatment (grayscale/thinner strokes, saturation). This is a visual
  treatment rather than a full third-party icon-pack loader.
- **Keybindings editor:** validates combos, supports recording or typing, resets per action, and resolves user
  overrides ahead of preset defaults (`lib/keymap.ts`), covering the new split/palette/batch-rename/power-tools
  actions.
- **Toolbar:** new split/palette/batch-rename/power-tools IDs integrate with the existing customizer and
  overflow menu; secondary buttons collapse below `2xl` to preserve the 125%-scale layout budget.
- **Bookmarks** (`extras.bookmarks`) appear in the sidebar with add/remove and in the palette; **view presets**
  (`extras.viewPresets`) capture the active view/sort/group/stacks/icon/text/grid settings and apply from
  View Options on demand. Named presets are global; 2026-12-26 follow-up adds per-folder default preset binding via `presetId` in view memory and View Options/Extras (manual view changes clear the binding).

### 10. Platform extras (14.09)

Flatpak and Snap **reference templates** are added under `packaging/flatpak/` and `packaging/snap/` with
desktop/metainfo/icon assets and build instructions in `docs/release/build.md`. **2026-12-26 second
follow-up:** the Flatpak manifest was updated to GNOME 50 / Freedesktop 25.08 (`rust-stable` + `node22`,
`NPM_CONFIG_PREFIX=/app`, source skip list), built with `flatpak-builder` 1.4.2 in WSL2 Ubuntu 24.04,
bundled (`Kestrel_1.7.0_x86_64.flatpak` 9,834,152 B), installed via `flatpak install --user` and launched
under WSLg (`Kestrel shell ready`); built metainfo passes `appstreamcli validate --no-net`. Snap remains a
metadata-validated template only (`snapcraft` unavailable, `snapd` inactive in WSL); Flathub/store
publishing and interactive strict-sandbox QA are still open. ARM64 guidance is
documented (Windows Arm64 best-effort via the standard `aarch64-pc-windows-msvc` Rust target; Linux Arm64
source builds only per D-14) and `scripts/build-msix.mjs` resolves the `target/aarch64-pc-windows-msvc`
release directory and passes `--target` when `--arch arm64` is requested, while preserving fixed MSIX output
paths (local x64 MSVC tools lack the ARM64 linker, so no ARM64 bundle was built here). Additional languages
remain deferred under D-17 (English-only catalog but fully externalized), the memory-below-100 MB stretch
goal is not met (466 MB WS/193 MB private measured in Phase 13), and the Details 10k@125% performance gap
remains a documented candidate for future column virtualization/DOM containment work.

### 11. Verification strategy

- Rust: unit tests inside `kestrel-power` cover every engine area including undo/split/join, PDF ops,
  advanced image/media paths, duplicates/checksums/compare/disk/split/secure-delete, plugin validation/escape
  rejection/timeout; `kestrel-core` covers path alias/env/library parsing; platform crates keep pure parsing
  helpers testable cross-platform.
- Frontend: `apps/desktop/src/lib/phase14.test.ts` covers keybinding helpers and palette fuzzy/recent/registry
  behavior; `apps/desktop/src/components/browser/Phase14.test.tsx` is a 6-test integration suite exercising
  dual pane/session/pin/copy-to-other-pane, palette commands/settings/shell aliases/recents, batch rename,
  all power tool tabs, advanced image/PDF/media actions, folder appearance/copy-to, plugins/extras/keybindings/
  bookmarks/view presets/providers/hubs; `e2e/phase14.spec.ts` runs two Playwright scenarios against the
  production build and mock backend. Existing accessibility, visual and feature suites must stay green.
- Cross-platform: `cargo fmt/clippy/test` on Windows and WSL2 Ubuntu 24.04; Linux compile checks ensure
  Windows-only modules remain correctly gated and Linux provider code compiles cleanly.

## Consequences

**Positive:** Phase 14 features reuse the existing tab/operations/metadata/settings architecture; destructive
or external-tool paths fail safely with typed errors and undo where feasible; the plugin API has a clear
versioned contract and samples; deferred providers degrade gracefully across both OSes; packaging templates
and ARM64 guidance give release engineering a starting point.

**Trade-offs and follow-ups (tracked in 14.10):** plugin actions/providers are wired into item context menus/Quick Look, preview panes, Details columns and archive browsing (2026-12-26); the plugin permission model is advisory rather than sandboxed;
icon themes are CSS treatments rather than installable icon packs; per-folder default view preset binding and folder compare apply/sync were added in the 2026-12-26 follow-up; media
trim/convert beyond PCM WAV depends on optional ffmpeg; Tracker/Recoll/Windows Search connectors depend on
external binaries/indexes; WSL management covers set-default/terminate/launch plus create/import/export/unregister (2026-12-26);
Flatpak is now built/bundled/installed/launch-checked locally (Snap still needs a real Linux packaging run); 14.09 translations/ARM64 promotion/memory stretch are
not complete, so item 14.09 stays unchecked with partial-delivery notes.

**References:** `KESTREL-PLAN.md` Phase 14, `docs/plugins.md`, `docs/qa/phase14-verification.md`,
`docs/release/build.md`, `crates/kestrel-power/src/`, `apps/desktop/src-tauri/src/phase14.rs`,
`apps/desktop/src/lib/phase14.test.ts`, `apps/desktop/src/components/browser/Phase14.test.tsx`,
`apps/desktop/e2e/phase14.spec.ts`, `plugins/samples/`, `packaging/`.
