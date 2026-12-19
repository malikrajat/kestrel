# ADR-009 — Archives, shortcuts/aliases, compress and extract

- **Status:** Accepted (Phase 11 implementation decision)
- **Date:** 2026-12-17
- **Context:** Phase 11 adds read-only archive browsing (`ZIP`, `7z`, `TAR`,
  `TAR.GZ`, single-file `.gz`, optional read-only `RAR` via external 7-Zip),
  archive extraction and compression through the existing Job Center, and a
  unified shortcut/alias engine across Windows `.lnk`/`.url` and Linux
  `.desktop` link files/symlinks. Core crates must remain Tauri-free, all IPC
  must stay typed, and security-sensitive paths (zip-slip, expansion bombs,
  malicious `.desktop` `Exec=` lines, symlink targets) must fail safely.

## Decision

### 1. Archive provider architecture (11.01)

`crates/kestrel-archive` is a Tauri-free core crate shared by the desktop
backend and the operation engine:

- **Archive location encoding:** `ArchivePath` stores a chain of archive files
  (outer local archive first, nested archives after it) plus the current inner
  folder. It is encoded as
  `archives.join("\u{1e}") + "\u{1f}" + inner`; the virtual provider is
  `ProviderKind::Archive` (`kestrel://archive/...`, provider string
  `"archive"`). Opaque entry ids use
  `archive-entry:<hex(locationPath)>|<hex(inner)>` so inner paths containing
  separators/Unicode survive IPC round-trips without being parsed by the UI.
- **Lazy indexing:** `ArchiveService` opens an archive, caches up to 8 indexes
  keyed by path/length/mtime/format/password hash, and lists only the central
  directory (ZIP/ZIP64, UTF-8 + CP437 legacy fallback), 7z headers
  (`sevenz-rust2` with `compress` + `util` + `aes256`), TAR headers, or GZ
  metadata. Listing never decompresses entries. Nested archives are
  materialized on demand into the session temp root
  (`cache_dir/archive-temp/session-<pid>-<ms>`) and cached in memory.
- **Formats and capabilities:**
  - ZIP: store/deflate, ZIP64, UTF-8 and legacy CP437 names, AES-256
    encryption/decryption and ZipCrypto read support (`zip` crate with
    `aes-crypto`). Write path supports Store/Fast/Normal/Maximum plus optional
    AES-256 password.
  - 7z: LZMA2/COPY compression via `sevenz-rust2`, optional AES-256 password
    (encrypts headers/content).
  - TAR and TAR.GZ/TGZ via the `tar` + `flate2` crates; single-file `.gz`
    entries are surfaced as one derived file name. TAR.GZ compression uses
    gzip levels mapped from Store/Fast/Normal/Maximum.
  - RAR: read-only via an optional external 7-Zip adapter (`find_7zip` checks
    `KESTREL_7ZIP`, standard install paths and `PATH`). RAR creation is never
    offered. When 7-Zip is absent, the provider returns a typed
    `PROVIDER_UNSUPPORTED` error with `detail = "install-7zip"` and the UI
    shows an Install 7-Zip action plus Open with OS.
- **Columns and entry model:** archive entries reuse the shared `Entry` model
  with `compressed_size`, `compression_ratio`, `link` and `kind_label`
  (`Link` for alias files) added in `kestrel-core`. Archive views request
  `Name, Size, Compressed size, Ratio, Modified, Kind` by default; ratio is a
  computed percentage.
- **Safety limits and path normalization:** every archive path is normalized
  with `sanitize_relative_path` (leading `/`, drive letters, `..` segments and
  backslash traversal are stripped/reduced into the archive root; sanitized
  entries carry a warning and `sanitized = true`). Limits:
  `MAX_ARCHIVE_ENTRIES = 200_000`,
  `MAX_ENTRY_UNCOMPRESSED = 64 GiB`, `MAX_TOTAL_UNCOMPRESSED = 256 GiB`,
  `MAX_COMPRESSION_RATIO = 1000:1`; exceeding any limit returns
  `ARCHIVE_UNSAFE`. Corrupt/truncated data returns `ARCHIVE_CORRUPT`, missing
  passwords/wrong passwords return `ARCHIVE_ENCRYPTED` with details
  `password-required` / `wrong-password`.
- **Passwords:** kept only in memory in `ArchiveService` for the session (and
  in tab state in the webview). They are never written to disk, logs,
  diagnostics or `Debug` output (custom `Debug` redacts `CompressOptions`).
- **Read-only provider:** archive locations never accept paste/new/rename/
  delete operations. Copy-out, preview, external open and extraction are the
  only mutations, and they flow through extraction helpers or the job engine.

### 2. Archive browsing UX (11.02)

- Double-clicking an archive navigates the active tab to the archive provider
  in place (Windows 11 compressed-folder style). Breadcrumbs show the archive
  name and inner folders; the address bar accepts archive paths and drops.
  Up navigates inner folders, nested archives and finally back to the real
  parent archive file. "Show in Folder" navigates to the archive's real local
  parent and selects the archive file.
- Quick Look/Preview extracts a single entry into the session temp root and
  previews the materialized file; opening an entry externally also extracts to
  the session temp root and launches the default app (disclosed in the archive
  notice/error UI). Temp files are confined to `archive-temp/session-*` and
  cleaned on app exit; stale >24 h folders are removed at startup.
- Corrupt/unsupported/unsafe archives and encrypted-header archives show an
  error page with clear copy, **Show in Folder**, **Open with OS**, **Copy
  details**, and (for `ARCHIVE_ENCRYPTED` or the missing-7-Zip RAR case) a
  password unlock form or **Install 7-Zip** link.
- Searching inside archives is intentionally out of scope for v1.0.

### 3. Extract and Compress workflows (11.03, 11.04)

- `kestrel-ops` gains `OperationKind::Extract` and `OperationKind::Compress`
  with `TaskSpec::Extract`/`TaskSpec::Compress`. They reuse the existing job
  queue, progress throttling/speed/ETA, pause/resume/cancel checkpoints,
  conflict prompts (`Replace`/`Skip`/`Keep Both`/`Merge` via the existing
  pending-conflict mechanism), error recording, notifications and Job Center.
  Archive extract/compress jobs are **not undoable** (`is_undoable = false`);
  cancelled/failed jobs remove partial files/folders and archive temp output.
- **Extract requests** take `archive` (encoded `ArchivePath`), optional
  `entries` selection (empty = current folder/all), `destination`, optional
  `password`, and `allow_symlinks` (default `false`). Planning rejects missing
  selections and missing passwords for encrypted entries
  (`ARCHIVE_ENCRYPTED`). Extraction preserves modified timestamps and Unix
  permissions where the platform/archive provides them, strips the current
  inner prefix when extracting a subfolder, and never allows destinations to
  escape the destination root.
- **Symlink policy:** default safe extraction skips symlinks/hardlinks with a
  visible warning. With `allow_symlinks = true`, links whose normalized target
  stays inside the destination root are created on Unix (and skipped with an
  error/warning on Windows); links targeting outside the destination
  (absolute or `..` escapes) are always blocked with a "Blocked symbolic link"
  warning. `.desktop`/`.lnk` files are extracted as ordinary data files and
  never interpreted/executed by the engine.
- **Compress requests** take `sources`, `destination` folder, optional `name`,
  `format` (`zip` | `7z` | `tar.gz` | `tar`), `level`
  (`store` | `fast` | `normal` | `maximum`) and optional `password`. Default
  naming uses the source base name (single source) or `Archive.zip`
  (multi-selection); conflicts use numbered names (`Archive (2).zip`).
  `scan_compress_sources` rejects selections containing only empty folders
  (`INVALID_INPUT`) and excludes OS/trash/system and app temp/partial files
  (`$RECYCLE.BIN`, `.Trash`, `System Volume Information`, `.kestrel-part-*`,
  etc.). Empty folders and folders containing only symlinks/items remain valid
  when they contain real entries. Output is written atomically (temp output +
  finalize rename) and reported as `created_paths`/destination for selection
  or reveal.
- **Encryption:** ZIP writes AES-256 when a password is supplied (never weak
  ZipCrypto for writing) and reads both AES and ZipCrypto; the dialog notes
  AES-256 and that passwords are not saved. 7z writes AES-256 with
  sevenz-rust2. TAR/TAR.GZ have no encryption (password ignored/not offered).
- **Adding to existing archives** and **split/multi-volume archives** are
  intentionally unsupported in v1.0; the Create menu shows disabled reasons
  ("Adding files to an existing archive is not supported yet." / "Split
  volumes are not supported in this version.").
- **UI:** shared Extract dialog (destination with quick locations, target
  folder name, live final destination, optional password, "Show extracted
  files when finished", Linux allow-symlinks option, inline error), Compress
  dialog (name, format, level, optional password, async scan summary,
  notes), context menus (Extract All/Here/to Folder/Selected, Compress
  submenu with quick ZIP/7z/TAR.GZ), background menus and command bar
  integration. Archive entries copied to the Kestrel clipboard use an
  internal virtual clipboard payload; pasting starts an `extract` job.
  Dragging archive entries out via the internal drag engine also extracts
  through the operation engine.

### 4. Unified shortcut/alias engine (11.05–11.07)

- `kestrel-core::links` defines the cross-platform `LinkItem` model (`path`,
  `name`, `kind` = `"lnk" | "desktop" | "symlink" | "url"`, `target`,
  `target_kind` = `file | folder | url | missing | unknown`, `target_display`,
  `broken`, `loop_detected`, `editable`, `detail`) and `CreateLinkRequest`
  (`directory`, `target`, `mode` = `default | link | symlink`, optional
  `name`). Pure helpers handle sanitization, naming, collision suffixes
  (` (2)`...), file-URL encoding and `.desktop`/`.url` parsing/formatting.
- **Platform implementations:**
  - Windows (`kestrel-platform-win::phase11`): `.lnk` via `IShellLinkW` +
    `IPersistFile` with `SLGP_RAWPATH` reads; URL targets create standard
    `.url` `[InternetShortcut]` files; `.desktop` `Type=Link` data is parsed
    for cross-OS visibility but never treated as executable; loop/broken
    detection follows the resolution chain safely up to a depth limit.
  - Linux (`kestrel-platform-linux::phase11`): default link files are
    Freedesktop `.desktop` entries with `Type=Link`, `Name=`, `URL=file://...`
    (never `Exec=`); `mode = symlink` creates a native filesystem symlink
    named `<name> - Symbolic Link`; symlink loops and broken links are
    detected via `symlink_metadata` + visited-chain tracking.
  - Naming conventions: Windows `<name> - Shortcut.lnk` (or `.url` for URLs);
    Linux `<name>.desktop` / `<name> - Symbolic Link`; collisions append
    ` (2)`, ` (3)` before the extension.
- **Opening behavior:** folder aliases navigate into the resolved target
  folder in the current tab; file targets open via the default app; URL
  shortcuts require user confirmation (or open via `open_link_target` with an
  http(s) allowlist check) and only http/https URLs are accepted. Alias
  opening never executes arbitrary `.desktop` `Exec=` lines; `.desktop`
  `Type=Application` files are treated as plain files.
- **Broken and looping links:** deleted/missing targets surface a broken badge
  in all views and an accessible **Broken Link** dialog on open, offering
  **Change Target** (edit/browse target, updates the alias in place) and
  **Delete Alias** (never deletes the target). Looping aliases are detected
  and reported with `LINK_LOOP`/loop copy instead of recursing.
- **Actions and UX:** context menu/File menu **Make Alias** /
  **Create Shortcut** (`Ctrl+L` in macOS-style preset), Linux submenu
  **Make Alias (Link File)** / **Make Symbolic Link**, **Show Original /
  Reveal Target** (navigates to parent and selects target, including from
  Get Info and search results), **Paste Shortcut** (`Ctrl+Shift+V`) from
  clipboard files/selection, right-drag **Create shortcut(s) here** via the
  drag engine, and **New > Shortcut/Alias** wizard (target text field +
  folder/tree picker, optional URL target, validation, create in current
  folder, inline rename). Get Info shows alias target/kind and an editable
  target with Save. Aliases display an overlay arrow/shortcut badge and
  accessible kind label; copy/move/rename preserve the link file; delete
  removes only the alias file. `.desktop` launcher caveat on GNOME/KDE
  (trusted-launcher prompt for desktop-integrated files) is documented in the
  UI copy/QA notes.

### 5. Archive + alias interoperability (11.08)

- Aliases inside archives are listed with their badge, but opening one shows
  an explanation dialog ("stored inside the archive; extract it first") with
  an **Extract** action that opens the Extract dialog scoped to that entry;
  aliases are never followed/executed from inside an archive.
- Compressing aliases stores the link item itself (`.lnk`/`.url`/`.desktop`
  file contents or symlink metadata), never the target's contents. Symlinks
  inside TAR/7z/ZIP are stored as links/entries without following them.
- Extracted files get normal OS behavior; extracted `.desktop` files are not
  auto-trusted/executed. Symlink extraction follows the safe policy above.

### 6. Security tests and IPC/UX contract

- Typed Tauri commands in `apps/desktop/src-tauri/src/phase11.rs`:
  `list_archive_directory`, `archive_parent_location`, `open_archive_entry`,
  `archive_temp_root`, `list_link_targets`, `resolve_link`, `create_link`,
  `update_link_target`, `open_link_target`, `scan_compress_paths`; plus
  archive URI/file handling in commands (`resolve_path_input`,
  `list_directory_stream`/preview integration, `open_external_url` allowlist
  additions for 7-Zip). Frontend client/types and the in-browser mock backend
  (`mock_phase11`, mock FS/ops/preview) mirror the same contracts.
- Security coverage: zip-slip and absolute path sanitization; expansion bomb
  rejection (ratio + size limits); nested archive confinement/temp cleanup;
  encrypted archive wrong/missing password errors; TAR symlink policy
  (default skip, internal-only opt-in, escaping blocked); `.desktop`
  `Exec=`/application entries never followed; URL scheme allowlist; link
  loop/broken handling; alias delete never deletes target; no password
  persistence/logging.
- UI strings live in `apps/desktop/src/i18n/en.json`; new components use
  existing design tokens; archive/shortcut icons are original inline SVGs.

## Alternatives considered

- **Mounting archives via OS shell virtual folders** (Windows Shell
  namespace / GVFS): rejected because it couples browsing to OS shell
  integration, does not work consistently cross-platform, and makes lazy
  indexing/security limits and progress-aware extraction harder to control.
- **Always extracting archives to temp before listing**: rejected for large
  archives; lazy central-directory/header parsing keeps opening fast and
  bounded.
- **Using external 7-Zip for all formats/creation**: rejected to avoid a hard
  runtime dependency; pure-Rust crates handle ZIP/7z/TAR/GZ, with 7-Zip only
  as an optional read adapter for RAR.
- **Treating `.desktop` `Exec=` lines as link targets**: rejected for security;
  only `Type=Link` files are aliases and are never executed.
- **Making archive extract/compress undoable**: rejected initially because
  inverse extraction/compression semantics (trash extracted files vs
  re-compress) are ambiguous and disk-heavy; job records still surface
  outputs and history remains consistent (ADR-003 scope).

## Consequences

- Positive: archives behave like read-only folders inside the same tab/view
  system; extraction/compression share the tested operation engine
  (conflicts, pause/cancel, cleanup, notifications); aliases have one typed
  model across Windows and Linux with clear broken/loop recovery; security
  limits and symlink policy are centralized and unit-tested.
- Negative/limitations: RAR browsing requires 7-Zip (clear fallback otherwise),
  RAR creation and writing into existing archives are not supported; split
  volumes are parked; archive search is out of scope for v1.0; extract/compress
  jobs are not undoable; Linux `.desktop` launchers still depend on desktop
  environment trust/allow-launch behavior when launched outside Kestrel;
  physical drag-out/right-drag gestures and `.desktop` GNOME/KDE trust prompts
  remain manual QA items.
- Reference: `docs/qa/phase11-verification.md`, `KESTREL-PLAN.md` Appendix E,
  `crates/kestrel-archive/`, `crates/kestrel-core/src/links.rs`,
  `crates/kestrel-ops/tests/archive_engine_tests.rs`,
  `apps/desktop/src-tauri/src/phase11.rs`,
  `apps/desktop/src/components/browser/{ArchiveViews,ArchiveDialogs,LinkDialogs}.tsx`,
  `apps/desktop/scripts/real-smoke-phase11.mjs`.
