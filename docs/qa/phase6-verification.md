# Phase 6 verification — create, rename, duplicate, properties/Get Info and tags

Date: 2026-12-15
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4).
Scope: plan items 6.01–6.15, the Phase 6 exit gate, and the owner's follow-up requests:
a softer macOS-Finder-like light surface palette and suppressing all routine notifications.

## Implementation summary

Rust (core/platform crates remain Tauri-free):

- `crates/kestrel-metadata` (new workspace member):
  - `lib.rs`: bounded `extract_file` pipeline, extension+magic MIME/kind detection, detail rows,
    text encoding decode, limits/fallbacks.
  - `images.rs`, `exif.rs`: image dimensions + EXIF subset (date taken/camera/orientation/GPS).
  - `audio.rs`: ID3v2/MP3, WAV (`LIST/INFO` + format) and FLAC streaminfo/Vorbis comments.
  - `media.rs`: MP4/MOV boxes and PDF page count/title/author.
  - `documents.rs`: OOXML/ODF core properties + sheet/slide counts from bounded ZIP reads.
  - `text.rs`: UTF-8/UTF-16/UTF-32 encoding detection.
  - 14 unit tests covering parser families and magic overrides.
- `kestrel-core`: `FileIdentity`, `OpenWithApp`, `NewTemplate`; `Entry` Phase 6 fields
  (added time, tags, dimensions, duration, title/author/artist/album, comments, folder
  color/label); `TagsSettings { portable_sync }` in settings/reset/sections (15 sections).
- `kestrel-fs-local`: Phase 6 `Entry` field defaults.
- `kestrel-platform-win::phase6_win`: NTFS volume/file id identity, attribute get/set, Open With
  registry app enumeration/launch/chooser/program, `SHObjectProperties` native property bridge,
  ShellNew/template discovery, NTFS ADS portable metadata; 4 platform tests (identity, attributes,
  ADS round-trip/graceful skip, Open With + templates).
- `kestrel-platform-linux::phase6`: dev+inode identity, XDG Templates discovery, MIME desktop-app
  lookup, safe `.desktop` `Exec` tokenizer and launcher (rejects shell/unsafe entries),
  executable launch, `user.kestrel.*` xattrs; 3 tests (identity, tokenizer/unsafe reject,
  Open With default/MIME resolution).
- `kestrel-ops`: `OperationKind::{Create, Rename, Duplicate, NewFolderWithItems}`,
  `OperationRequest.name/template`, Finder-style incremental naming and duplicate paths,
  case-only/Unicode rename handling, single-step undo/redo for New Folder With Items; 4 new
  integration tests (17 engine tests total).
- `apps/desktop/src-tauri`:
  - `content_store.rs`: SQLite `content.db` (`tags`, `file_tags`, `file_properties`,
    `folder_customizations`, `metadata_cache`, `tag_change_log`), built-in tag seeding, tag CRUD,
    batch assignment, persisted tag undo, export/import, comments, folder customization,
    identity+path reconciliation, copy/duplicate inheritance (recursive), metadata cache,
    portable sync merge; 6 tests.
  - `commands.rs` / `lib.rs`: 23 new typed Phase 6 commands (templates, metadata extraction,
    Get Info/file properties, attributes, comments, tags list/create/update/delete/set/undo/
    for-paths/list-tagged/export/import, folder customization, Open With apps/launch/chooser/
    program, native properties, `desktop.ini` icon apply/remove); listing enrichment and
    engine-event reconciliation; `AppState` owns `ContentStore`.

Frontend:

- `lib/ipc/{types,client,mock,mock_fs,mock_ops,mock_content}.ts`: full Phase 6 contract and mock
  behavior (in-memory tags/comments/customizations persisted in mock state, Finder naming,
  operation kinds, reconciliation, Open With/templates/metadata fixtures).
- `stores/rename.ts`: inline rename/new-item/template/New Folder With Items/duplicate flows,
  validation matrix (empty, invalid chars, Windows reserved names, trailing dot/space, length,
  duplicate/case/Unicode-normalization collisions), extension-change confirmation, IME-safe
  commits, Tab/Shift+Tab sequence, click-away commit, Esc placeholder cleanup, quiet operations.
- `stores/tags.ts`: tags CRUD, batch assignment, comments, folder customization, tag undo,
  export/import, tag provider/refresh.
- `stores/browser.ts`: tag view provider, metadata enrichment after loads, cross-tab refresh,
  preserve-selection live refresh, completion refresh.
- `stores/operations.ts`: `startOperationResult`/`waitForJobTerminal`, quiet completion
  (no toast/OS notification; live-region a11y + history refresh remain).
- `lib/actions.ts`, `stores/drag.ts`: enablement for rename/properties/new/template/duplicate/tag;
  dropping items on sidebar tags assigns the tag.
- Components:
  - `InlineRenameOverlay` (anchors to labels across all eight views), `TagChecklist` +
    `EntryTagDots`, `TagEditorDialog` (assign/create/rename/recolor/delete/undo/export/import),
    `GetInfoDialog` (General, Name & Extension, Tags, Comments, Metadata, Permissions/Security +
    native bridges, Sharing/Previous Versions/History bridges, Open With, Preview/Icon, Customize
    with `desktop.ini` apply/remove), `OpenWithDialog`.
  - Context menus, CommandBar New menu, AppShell dialogs/shortcuts (Ctrl+D, F2, Alt+Enter,
    tag-view Ctrl+Z), dynamic Sidebar Tags section with counts/dots, tag view empty state,
    StatusBar tag provider, Settings portable tag sync switch; all strings in `en.json`.
- Owner request — calm light palette (`styles/tokens.css`): app/titlebar `#dedede/#e1e1e1`,
  sidebar `#dbdbdb`, content `#e9e9e9`, surface/elevated `#e7e7e7/#efefef`, subtle `#e0e0e0`,
  borders `#cecece/#b4b4b4`, text `#1d1d1f/#48484a/#6a6a6e`; dark theme unchanged; computed
  surfaces verified as body `rgb(222,222,222)`, content `rgb(233,233,233)`, sidebar
  `rgb(219,219,219)`. Phase 3 visual baselines regenerated win32 + linux; e2e/smoke surface
  assertions updated.
- Owner request — quiet by default: `stores/toast.ts` drops every non-`danger` tone; operation
  completion toasts and OS notification calls removed (`announceCompletion` only updates the
  screen-reader live region and history); Settings notification switches removed; Rust/mock
  defaults `backgroundNotifications=false` and `osNotifications=false`; only actual errors
  (`danger` alerts) can appear. Phase 4/5 tests and e2e assertions updated to expect no routine
  notifications.

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 143 files, clean | 143 files, clean |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 23 files / 150 tests pass | 23 files / 150 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 25 passed + 4 skipped gated benchmarks (29 total; 3 visual snapshots regenerated win32) | 25 passed + 4 skipped gated benchmarks (29 total; 3 visual snapshots regenerated linux) |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass (rustc 1.95) | pass (rustc 1.100; fixed `chunks_exact` lint with `as_chunks`) |
| `cargo test --workspace` | 160 passed + 1 ignored (core 40, fs-local 15+1 ignored, metadata 14, ops 17, ops engine 17, platform-linux stub 1, platform-win 17, desktop 39) | 158 passed + 1 ignored (core 40, fs-local 15+1 ignored, metadata 14, ops 17, ops engine 17, platform-linux 16, platform-win stub 0, desktop 39) |

New frontend coverage:

- `Phase6.test.tsx` (7 integration scenarios): inline folder/text/template creation + Esc cleanup;
  inline rename with base-name selection, validation, extension warning, Tab sequence, undo/redo;
  New Folder With Items single undo/redo + rename; Finder-style duplicate file/folder selection +
  undo/redo; Get Info single/multi selection editing name/comments/permissions/metadata; tag
  assign/create/edit/remove + Tag view + undo + copy/rename inheritance; folder customization +
  Open With dialog + quiet actions.
- `stores/rename.test.ts` (3 tests): Windows/Linux validation matrix, reserved names, trailing
  dot/space, length, case/Unicode collisions, extension-change detection.
- `e2e/phase6.spec.ts` (3 browser scenarios): create/rename/duplicate/quiet; New Folder With Items
  undo/redo; Get Info comments/tags/folder customization + Tag view filtering.

New Rust coverage beyond unit test counts: metadata parsers (14), Phase 6 engine integration
tests (create/rename/duplicate/NewFolderWithItems, case-only rename, undo/redo, collision naming),
platform ADS/xattr/Open With/templates/attributes/identity tests, 6 SQLite content-store tests
(seeding/CRUD, assignment/batch/undo log, comments/customization persistence+reconcile,
export/import, metadata cache invalidation, portable metadata merge).

## Real runtime verification (Windows 11 WebView2)

`pnpm --filter @kestrel/desktop smoke:phase6` (after rebuilding release with
`cargo build --release -p kestrel-desktop --features custom-protocol --offline`) —
**REAL_SMOKE_PHASE6_OK**:

- Calm light surfaces verified in the real WebView (`rgb(222,222,222)` body,
  `rgb(233,233,233)` content, `rgb(219,219,219)` sidebar).
- Fixture listing; no routine notification toasts/alert shown.
- New > Folder inline default name selected, commit creates folder on disk; New > Text Document
  template creates placeholder, Esc removes empty placeholder on disk.
- F2 inline rename opens with full name; empty submit keeps editor with inline error; extension
  change (`notes.txt` -> `notes.pdf`) prompts confirmation; rename/undo/redo verified on disk.
- Ctrl+D duplicate (`notes - Copy.pdf`) and undo/redo verified on disk.
- New Folder With Items moves selected folder on disk, starts inline rename, single undo restores
  item/removes folder, single redo re-applies.
- Get Info: comments save, Red tag assigned, read-only attribute apply/clear, Open With tab lists
  OS apps; PNG dimensions (`32 x 32`) and PDF metadata (Smoke Report / QA / pages) extracted.
- Folder color/label customization applied and shown in Details; tag/comments/folder
  customization survive app restart; Tag view lists the persisted tagged item after restart; no
  routine notifications at any point; app exited with code 0 on both runs.

`pnpm --filter @kestrel/desktop smoke:phase5` — **REAL_SMOKE_PHASE5_OK** (real conflict Replace,
Job Center, Recycle Bin delete/list/restore, permanent delete, copy->undo->redo, drag-move, calm
palette). `smoke:phase4` — **REAL_SMOKE_PHASE4_OK** (calm palette, real volume keys, real
drag-move, right-drag copy, spring-loading + Esc, Columns Back). In the current shell session the
optional direct OS clipboard round-trip/UI cut-paste check reported "desktop session clipboard
unavailable" and skipped cleanly; clipboard interoperability remains covered by Rust platform
tests, Vitest/Playwright and the earlier Phase 4/5 runs.

## Linux (WSL2 Ubuntu 24.04)

- Biome/typecheck/150 Vitest/build clean; 25 Playwright passed + 4 skipped gated benchmarks;
  Linux visual baselines regenerated against the new palette.
- Cargo fmt/clippy clean (rustc 1.100: metadata `chunks_exact` replaced with `as_chunks`,
  desktop Unix attributes import fixed for `MetadataExt`); 158 passed + 1 ignored, including
  Linux platform Phase 6 tests (dev+ino identity, safe `.desktop` launcher, Open With MIME
  resolution) and content-store portable xattr merge test on ext4.
- Release build (`cargo build --release -p kestrel-desktop --features custom-protocol`) compiles
  cleanly against the current `dist`.

## Residual notes / manual QA items

- Rename validation matrix is automated with platform rule tests (NTFS/Windows + ext4/Linux
  semantics); an actual exFAT USB volume and SMB share were not attached in this environment, so
  those filesystem-specific edge checks remain manual QA. Portable ADS/xattr sync is verified on
  NTFS (Windows) and ext4 (Linux); exFAT/FAT/SMB graceful-skip paths are covered by fallback tests
  and do not block operations.
- Demo/built-in template list plus OS templates (Windows ShellNew, Linux XDG) are implemented and
  unit/e2e covered; creating a new item from a custom user template on a real OS template
  directory is covered by platform tests where templates exist.
- Real UAC elevation/clipboard session availability and interactive Linux WebView flows remain
  environment-dependent; interactive Linux UI behavior is covered by Chromium mock-IPC Playwright
  + Rust/platform tests.
- Local CI reproduction passed; remote GitHub Actions has not yet validated the current uncommitted
  working tree (history through 1.7.0 is on origin/main); every CI step was reproduced locally on Windows 11
  and WSL2 Ubuntu 24.04.
- Quiet notifications: errors (danger alerts) still surface as required for failure feedback;
  routine completion/copy/move/delete/tag notifications are intentionally suppressed per owner
  request.
