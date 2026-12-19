# ADR-004 — Tags, metadata and file content persistence

- **Status:** Accepted (Phase 6, items 6.06–6.14)
- **Date:** 2026-12-15
- **Owner:** Rajat
- **Related plan items:** 2.04, 6.06–6.14, D-05, Section 4.13

## Context

Phase 6 adds file properties that do not live in the filesystem itself: tags, comments, folder
customization, extracted metadata and cached previews. These need to:

- survive rename, move, duplicate, app restart and offline volumes;
- stay keyed to the file itself rather than only to a mutable path;
- avoid writing into user folders by default, while offering an explicit portable mode (D-05);
- work without Tauri dependencies in the core/platform crates;
- stay best-effort and bounded for arbitrary/corrupt media files;
- expose a typed IPC surface and remain testable with the browser mock backend.

## Decision

### 1. Metadata extraction lives in a Tauri-free crate

Create `crates/kestrel-metadata` with bounded, best-effort parsers:

- MIME/kind detection from magic bytes with extension fallback; human-readable kind labels.
- Image dimensions (PNG/JPEG/GIF/WebP/BMP/SVG and more) plus a small EXIF subset (date taken,
  camera make/model, orientation, GPS if present).
- Audio tags/duration/codec for MP3 (ID3v2 + frame headers), WAV (`LIST/INFO` + format chunk) and
  FLAC (streaminfo + Vorbis comments).
- Video basics for MP4/MOV boxes (duration, resolution, codec when parseable).
- PDF page count and Info dictionary title/author.
- OOXML/ODF core properties and sheet/slide counts from bounded ZIP reads.
- Text encoding detection (UTF-8/UTF-16/UTF-32/BOM-aware and fallback) for text-like files.

Limits (prefix/whole-file caps, recursion caps) are enforced in the parsers. Any malformed or
unsupported file returns extension-derived metadata or empty optional fields — failures are silent
and never block listing or Get Info. Extraction never executes content or follows external
references. Unit tests cover each parser family with synthetic fixtures.

Extraction results are cached in SQLite `metadata_cache` keyed by normalized path, file identity,
mtime and size; callers request extraction lazily through `extract_metadata` and Get Info/listing
enrichment.

### 2. Durable content store in the desktop layer

`apps/desktop/src-tauri/src/content_store.rs` owns `content.db` (SQLite WAL in the app config
directory, separate from `app.db` operations journal and view memory):

- `tags` — seven built-in colored tags seeded once, plus custom tags with validated names/colors.
- `file_tags` — `(identity_key, tag_id)` primary key with denormalized `path_key`/`path` for fast
  lookups and reconciliation.
- `file_properties` — comments keyed by `identity_key` with `path_key`/`path`.
- `folder_customizations` — app-level folder `color`, `label` and optional `icon` (keyed by
  `path_key`; no files are modified unless the user explicitly applies a Windows `desktop.ini`).
- `metadata_cache` — extracted metadata cache keyed by `path_key` + identity + mtime/size.
- `tag_change_log` — persisted batch tag mutation snapshots so tag undo works across commands and
  after restart.

All mutations are validated and wrapped in transactions where a batch operation must be atomic.
Deleting a tag cascades only `file_tags` rows; files themselves are never touched.

### 3. File identity and lifecycle reconciliation

Identity is sourced from the platform crates:

- Windows: volume serial number + 64-bit NTFS file index via `GetFileInformationByHandle`
  (`ntfs:<volume>:<file-index>`).
- Linux: `st_dev` + `st_ino` (`unix:<dev>:<ino>`).
- Fallback: normalized path-based key when the identity API fails (e.g. inaccessible path).

Tags/comments are stored under the identity key but carry `path_key` for path lookups. When an
operation engine job completes with `Completed`/`CompletedWithErrors`, the engine event sink calls
`ContentStore::handle_operation_completed`:

- `Copy`/`Duplicate` (user origin): tags and comments are inherited from source to destination
  (recursively for folders, with a depth cap and cycle protection). External copies are not tracked.
- `Move`/`Rename`/`NewFolderWithItems`: rows pointing at the old path/identity are reconciled to the
  new path/identity. Folder rows are reconciled recursively.
- Other operations (trash/delete/restore) leave rows in place so metadata survives offline volumes;
  missing items remain resolvable if the volume reconnects, and UI lists simply omit files that are
  currently unreachable.

Duplicate/rename/create operations are normal typed engine jobs in `kestrel-ops`; their inverse
history actions are ordered so undo restores trashed items, reverses moves and removes newly created
copies/folders in a single coherent step. Tag mutations have their own persisted undo log exposed via
`undo_tag_change`.

### 4. Portable metadata sync (D-05)

Portable sync is opt-in (`settings.tags.portableSync`, default **off**; local SQLite remains the
source of truth):

- Windows NTFS: alternate data streams `kestrel.tags` and `kestrel.comments` (JSON payload).
- Linux: extended attributes `user.kestrel.tags` and `user.kestrel.comments` on filesystems that
  support user xattrs.
- If the filesystem does not support ADS/xattrs (exFAT/FAT/SMB/read-only/no-permission), writes are
  skipped gracefully and never block file operations; no error popup is raised for routine skip.
- When enabled, a file first seen by the store is checked for portable metadata and merged into local
  rows without overwriting existing local edits. Get Info shows whether the item has portable metadata
  present and whether sync is enabled.
- JSON export/import (`export_tags`/`import_tags`) transfers tag definitions plus path/identity
  entries and merges into a fresh or existing store.

### 5. Attributes, Open With, templates and native bridges

Platform crates own OS-specific concerns:

- Windows (`kestrel-platform-win::phase6_win`): read-only/hidden/system/archive attribute
  get/set, Shell `Open With` registry enumeration and launch/chooser, `SHObjectProperties` native
  property dialog bridge (General/Details/Security/Advanced Attributes/Previous Versions/Sharing),
  ShellNew/template discovery, and NTFS ADS read/write.
- Linux (`kestrel-platform-linux::phase6`): Unix mode bits, executable/read-only mapping, XDG
  Templates discovery, MIME-associated `.desktop` application lookup, safe `.desktop` `Exec`
  tokenization (no shell expansion, rejects unsafe constructs/autostart abuse), executable launch,
  and `user.kestrel.*` xattrs.
- Folder icons via `desktop.ini` are only written after explicit user action; existing files are
  preserved/updated through a safe helper and the action is reversible.

### 6. Operation engine and IPC surface

`kestrel-ops` gains `Create`, `Rename`, `Duplicate` and `NewFolderWithItems` operation kinds and
`OperationRequest.name`/`template` fields, with platform-aware validation, case-only and Unicode
rename support, Finder-style naming (`New folder`, `New folder (2)`, `name - Copy.ext`,
`name - Copy (2).ext`) and single-step undo/redo.

The desktop layer registers 23 Phase 6 typed commands in `commands.rs`/`lib.rs` (templates,
metadata, file info/attributes/comments, tag CRUD/assignment/undo/export/import/list tagged, folder
customization, Open With, native properties, `desktop.ini` apply/remove). The webview never gets a
generic filesystem or shell plugin; the typed client in `src/lib/ipc/` and mock backend
(`mock_content.ts`/`mock_ops.ts`) mirror the Rust behavior for tests.

## Alternatives considered

| Option | Why not |
|---|---|
| Store tags in filenames or folders | Destroys names, breaks external apps, cannot represent multi-tags. |
| Always write ADS/xattrs (D-05 reversed) | Surprises on exFAT/SMB/network shares, permissions failures, and modifies files without explicit opt-in. |
| Use only path keys (no file identity) | Breaks across rename/move and copy-vs-move ambiguity; identity gives stable ownership and safe reconciliation. |
| Depend on `lofty`/heavy parser crates in core | Adds binary size/dependency risk; bounded in-house parsers cover required formats and stay Tauri-free and auditable. |
| Store folder color/label as `.desktop.ini`/`folder.jpg` | Pollutes user folders and conflicts with existing shell customization; app DB overlay is reversible and safe. |

## Consequences

- Positive: tags/comments/customization survive rename/move/restart; portable sync is opt-in and
  graceful; core/platform crates stay Tauri-free; metadata extraction is bounded and testable;
  operations remain undoable through the existing job engine.
- Trade-offs: identity is NTFS-volume/ext4-inode based, so moving a file to another volume creates a
  new identity (portable sync is the cross-volume path); external copies are not tagged; a few
  exotic formats fall back to extension metadata; exFAT/FAT/SMB portable-sync skip paths are
  exercised by fallback tests/stubs rather than attached removable media in CI.
- Verification: `docs/qa/phase6-verification.md` (unit/integration/UI/E2E/real WebView2 smoke on
  Windows 11 and WSL2 Ubuntu 24.04).
