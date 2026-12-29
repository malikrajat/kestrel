# Changelog

All notable changes to Kestrel (formerly Explorer 2) are documented in this
file. The format is based on [Keep a Changelog](https://keepachangelog.com/)
and the project follows [Semantic Versioning](https://semver.org/).


## [Unreleased]

## [2.1.0] - 2026-12-29

### Added

- **Read-only Git working-copy context:** inside any local Git working copy Kestrel now shows a compact repository bar (branch, detached state, in-progress merge/rebase/`am`/cherry-pick/revert/bisect with rebase step counts, conflict and changed counts) and marks conflicted/changed items beside their names in every view, including folder rollups. **Show conflicts** selects conflicted entries in the current folder. Data is parsed directly from `.git/HEAD`, operation markers and `.git/index` (v2–v4) by the new Tauri-free `kestrel-core::vcs` module and typed `get_vcs_context` command; Kestrel never runs `git`, hooks or filters, and split/SHA-256/corrupt indexes report status as unavailable.
- **Administrator confirmation dialog:** retrying a failed item or job as administrator now opens a dedicated modal that names the operation, item, location and error, explains the single-operation scope and that declining changes nothing, notes the OS permission prompt, and offers Cancel / Continue as administrator. Both error prompts and the Job Center use it; the old inline confirmation is gone.
- **Arke comparison and README refresh:** new `docs/arke-comparison.md` (source-backed feature, design, performance and developer-workflow comparison with Arke 0.15.1 plus an adaptation backlog), a prioritised phase playbook in `docs/priority-roadmap.md` (Core/Decision/Optional bundles, nested sub-steps, acceptance criteria, owner decision register), and an Arke-style README with fresh screenshots and logo; the `Other Libraries` footer is preserved unchanged.

### Changed

- **Header and command-bar clarity:** View menu, Sort menu, View switcher, split/preview/details/sidebar panes, command palette, batch rename, power tools, copy path and history now each use distinct icons so no two header actions share the same symbol at any window width. Every header control (title bar, navigation, menu triggers, toolbar actions, search controls, panes and settings) shows a hover tooltip with shortcut hints, including disabled actions whose tooltip wrapper still receives hover; native `title` attributes remain on the tested explorer toolbar actions.
- **Version bump to 2.1.0** with refreshed version metadata (workspace Cargo manifests and lockfile, root/desktop package manifests, Tauri config, Windows manifest 2.1.0.0, Snap package, Linux/Flatpak AppStream release history, mock IPC fallbacks, About/update fixtures, onboarding What's new notes), refreshed SBOM and a new Windows executable plus NSIS installer.
- `operations` store tracks `pendingElevation` so error prompts and Job Center share one elevation confirmation flow and always ask before launching the elevated helper.
- Added `vcs.*` and `operations.elevation.*` English strings, `GitBranchIcon`/`GitMergeIcon` icons, and mock Git context for `Documents/Projects` for browser/e2e development.

### Fixed

- **Startup white-flash window and multi-monitor jump:** main and restored windows now start hidden with the theme-matched background colour, restore their saved position/size/maximized state before display, and are revealed only once the React shell has painted (`show_window_ready`). The window-state plugin no longer restores its `VISIBLE` flag, so launches no longer flash a small white window on the primary monitor before jumping to the restored monitor. An 8-second fallback still reveals hidden windows if the webview never reports readiness.
- **Reduced-width header readability:** when toolbar labels collapse in Auto mode, actions keep distinct icons and explanatory tooltips so the command bar stays unambiguous at narrower window sizes.

## [2.0.0] - 2026-12-26

Major release collecting the 2026-12-26 post-1.7.0 work: native macOS universal
support, Flatpak packaging, signed update-manifest verification, expanded plugin
and power-tool integrations, WSL management, and a major indexed-search and
large-folder indexing speed-up.

### Added

- **macOS universal app (Apple Silicon + Intel):** new Tauri-free
  `kestrel-platform-macos` crate and macOS desktop wiring implement the same
  features and options as Windows and Linux: Finder/Quick Look icons and
  thumbnails, Open With application bundles, AppKit clipboard file URLs and
  native drag-out, macOS Trash with Put Back metadata, `diskutil`/`hdiutil`
  drives/mount/eject and Disk Utility, Finder network mounts
  (`smb://`/`afp://`/`nfs://`/`dav://`) with Keychain storage and Bonjour
  discovery, iCloud Drive / `~/Library/CloudStorage` cloud roots, Keychain
  secrets, `osascript` notifications, Terminal/iTerm2/Warp/kitty/Alacritty/
  WezTerm launching, Spotlight/Recoll connectors, `.webloc` + symlink aliases,
  `com.kestrel.*` extended attributes, read-only volume discovery/scanning with
  administrator authorization, and `~/Applications/Kestrel.app` launcher link.
- macOS uses `~/Library/Application Support/Kestrel`, `~/Library/Caches/Kestrel`
  and `~/Library/Logs/Kestrel`, `~/Movies` as the videos folder, and the
  macOS-style keyboard preset by default (Windows-style preset remains
  selectable).
- **Universal build commands:** `pnpm dist:mac` (universal `.app` + `.dmg`),
  `pnpm dist:mac:universal`, `pnpm dist:mac:app`, `pnpm dist:mac:dmg` backed by
  `scripts/build-macos-universal.mjs` (installs both Rust targets, builds with
  `--target universal-apple-darwin`, verifies `x86_64` + `arm64` via
  `lipo -archs`). Added `tauri.macos.conf.json`, generated `icons/icon.icns`
  (`scripts/generate_icns.py`), native Overlay title bar with traffic lights,
  CI `macos-latest` + universal package job, and release universal DMG job.
- macOS-aware updater asset selection (universal `.dmg` preferred, `.pkg`
  fallback), frontend macOS UI strings and `/Applications` navigation.
- **Optional macOS NTFS read-write integration:** when the external
  **macFUSE + `ntfs-3g`** helper is installed, macOS Drive Properties offers
  “Mount read-write with ntfs-3g…” / “Remount read-write with ntfs-3g…”. Kestrel
  detects the helper, unmounts macOS’s read-only mount when needed, requests
  administrator authorization through `osascript`, mounts the volume read-write
  at `/Volumes/<name>`, and falls back to `umount` for FUSE mounts on unmount/eject.
  Without the helper NTFS stays read-only and the drive tool is disabled with
  install guidance. No NTFS driver is bundled.
- Docs: `docs/qa/macos-verification.md`, `docs/limitations.md` (consolidated
  format/platform read-write matrix and compatibility limitations), updated
  README, build, third-party notices and reference-machine matrix.

### Changed

- **Major version bump to 2.0.0** with refreshed version metadata (workspace
  Cargo manifests and lockfile, root/desktop package manifests, Tauri config,
  Windows manifest 2.0.0.0, Snap package, Linux/Flatpak AppStream release
  history, updater examples and tests), onboarding What's new notes, refreshed
  SBOM and a new Windows executable.
- **Indexed search and live indexing speed:** search index schema v2 adds stored
  folded sort keys with an automatic v1→v2 backfill migration and covering
  index. Exact SQL predicate pushdown handles `kind:`, `ext:`, `size:`,
  `modified:`, `created:`, `hidden:` and `system:` filters (plus supported
  AND/OR combinations) with a `COUNT(*)` + `ORDER BY … LIMIT/OFFSET` fast path;
  fallback scans defer unused columns, fold path tie-breakers lazily and use
  top-k selection. The crawler batches metadata-cache writes in 512-row
  transactions (removing per-file autocommit fsyncs), uses one stat per entry,
  precomputes app-dir keys, fast-paths plain exclusions, passes MIME directly and
  writes FTS from memory. On the real WebView2 100k fixture (100,100 entries):
  indexing dropped from 786 s to ~97 s; IPC p95 `name:invoice` 169 → 7 ms,
  `kind:image` 868 → 3 ms, `modified:today` 680 → 146 ms; UI p95 261 → 71 ms,
  584 → 50 ms, 889 → 186 ms.
- Search requests now fetch up to 2000 results per page (matching the backend
  default, with the existing truncated-results notice), skip redundant
  client-side re-sorting for already-sorted backend results, and avoid building
  selection-id sets when no selection is preserved.
- Release/version surfaces updated for the new major release, including the
  release-readiness and in-app About/update fixtures.

## [1.7.0] - 2026-12-22

### Added

- Built-in New menu templates that work without an installed office suite:
  Bitmap image, Microsoft Word Document, Microsoft PowerPoint Presentation,
  Microsoft Excel Worksheet and Compressed (zipped) Folder, alongside Folder,
  Shortcut and Text Document. The Rust engine writes valid minimal BMP, DOCX,
  XLSX, PPTX and ZIP files.
- Sort menu now offers Name, Date modified, Type, More > (all other sort keys),
  Ascending, Descending and Group by >; the View menu also exposes Sort by and
  Group by submenus with a hint when grouping is unavailable in the current
  view.
- Every Details-view column header has an options menu with Sort ascending /
  descending, Group by, Select all / Select none / Invert selection, Fit column,
  Reset column widths and Hide column. Column header right-click adds selection
  commands.
- Expanded keyboard shortcuts shown in menus, Help → Keyboard shortcuts and the
  Settings keybindings editor: `Ctrl+Shift+A` select none, `Ctrl+Enter` open in
  new tab, `Alt+Shift+Up/Down` sort ascending/descending, `Alt+Home`, `Alt+R`
  and `Alt+G` for Home/Recents/Gallery, `Ctrl+B` sidebar, `Alt+P` Preview pane,
  `Alt+Shift+P` Details pane, plus tab/window/settings shortcuts.
- Item counts in Columns view column headers (including `selected/total`) and
  the status bar (`X selected of Y`), plus folder item/file/folder counts in
  Item Info.

### Changed

- Columns view's final column is now named **Item Info** (distinct from the
  right-side Preview and Details panes) and shows richer metadata: kind, size,
  modified, created, accessed, title, author, artist, album, dimensions,
  duration, tags, comments, path and folder contents.
- Preview fallback cards and the Details pane now show additional metadata
  rows (author/title/artist/album, created, accessed, location, comments, tags).
- Date sorts default to newest first when switching to Date modified, Date
  created or Date added.
- Minor version bump to 1.7.0 with refreshed version metadata, onboarding
  What's new notes, SBOM and Windows installer.

### Fixed

- Single-clicking a folder in Columns view immediately updates the Preview and
  Details panes without needing a second click.
- Tag checkbox edits update tag annotations in place and background refreshes
  are silent, eliminating spurious "Could not open this folder" toasts from
  stale background tabs.
- `F5` refresh is no longer swallowed by the split-view copy binding, and `F6`
  correctly switches panes in split view while cycling focus otherwise.

## [1.6.0] - 2026-12-20

### Added

- Navigation sidebar controls: collapse the sidebar into a slim rail with the
  new button in the sidebar itself, expand it from the rail, toggle it from the
  command bar or View menu, or press `Ctrl+B`. The collapsed state persists.
- Preview / Raw source switch for Markdown, HTML and SVG previews, showing the
  actual file text with line numbers and optional line wrapping. Other
  converted previews stay rendered by default.
- Preview content is now fitted to the preview window: Markdown, HTML, code,
  CSV and archive previews wrap/constrain content so horizontal scrollbars do
  not appear, and preview surfaces hide vertical/horizontal scrollbar chrome.
- Explorer command-bar file actions: **Cut, Copy, Paste, Rename and Delete**
  buttons beside New, with tooltips showing their shortcuts, selection-driven
  enable states, Toolbar customization entries, overflow-menu items and command
  palette commands. Added **Ctrl+Shift+N** (new folder) and **F3** (focus
  search).
- Ctrl+Shift+Click adds the clicked range to the existing selection in every
  file view, and clicking empty folder background clears the selection.

### Changed

- PDF previews now fit the full page to the preview window automatically on
  open and resize (until you choose a zoom level); Fit width still works.
- Markdown/HTML preview typography constrains tables, code blocks and images to
  the preview width, and Markdown/HTML text is selectable.
- Minor version bump to 1.6.0 with refreshed version metadata, onboarding
  What's new notes, SBOM and Windows installer.

### Fixed

- Preview panes and Quick Look no longer show unintended horizontal or vertical
  scrollbars when viewing long or wide documents.
- Markdown links inside rendered previews keep working after switching between
  Preview and Raw modes.
- Columns view now highlights the full multi-selection (not only the active
  row), supports Ctrl+Click/Shift+Click/Ctrl+Shift+Click without navigating
  folders, and Ctrl+A selects and highlights every item in the current column.
- Command-bar labels and less-used search controls collapse at narrower window
  widths so the search input stays usable; legacy default toolbar settings
  migrate once to include the new Explorer actions.

## [1.5.0] - 2026-12-20

### Changed

- Minor version bump to 1.5.0 with refreshed Windows installer and version metadata.

### Added

- Automatic application-level garbage collection/maintenance (20 s after launch, every 30 minutes and at exit): prunes old logs/diagnostics/update downloads, cache temp files, expired undo backups, archive temp files and stale config temp/corrupt copies; caps disk thumbnail/preview caches; trims old metadata-cache rows; truncates SQLite WAL files; releases idle in-memory caches; and bounds retained operation/transfer job and undo history in memory. Only Kestrel app-data folders are touched.
- Frontend periodic preview-cache sweep (10-minute idle timer when Quick Look is closed) and bounded drag volume cache.
- README/FAQ section "Help bring Kestrel to macOS" explaining that macOS is not available yet because the independent developer lacks MacBook/Apple hardware and build environment, with GitHub Sponsors link `https://github.com/sponsors/malikrajat` for community support.
- Strict security audit report `docs/security/security-audit-2026-12-20.md` with company deployment checklist.

### Security

- Fixed Windows editor/VS Code `.cmd` shim command injection through crafted file names (removed manual `cmd.exe /D /S /C` wrappers; direct invocation uses Rust's safe batch escaping).
- Windows `open_with_app` now only launches app ids enumerated by `open_with_apps` (no raw command templates from IPC).
- Removed unused keyring IPC commands (`secret_store`/`secret_lookup`/`secret_delete`) from the webview surface.
- Plugin enable/disable validates plugin ids and plugin stdout/stderr reads are bounded to 64 KiB; `desktop.ini` icon paths reject control characters.
- Expanded static security gate from 21 to 26 checks.

## [1.4.0] - 2026-12-19

Offline-by-default hardening release. Every feature stays, but Kestrel no
longer sends any network request on its own except the version check.

### Added

- Clear "Listening on your local network" warning with the live UDP/TCP ports
  whenever Nearby Transfer's Discoverable switch is turned on (panel and
  Settings).
- Guard tests that lock the production CSP, core-window-only webview
  capabilities, absence of developer tools in release builds, and confinement
  of HTTP/socket code to the update module and Nearby Transfer node.
- Documented network model, triggers, hardening and limits in `SECURITY.md`.

### Changed

- Update checks run once at startup (optional) and when "Check for updates
  now" is clicked, but **downloads never start automatically**: the popup and
  toast wait for an explicit click on Download update or Update now.
- Opening This PC no longer scans the local network; discovery only runs when
  you open Network, press Refresh, or connect to a server.
- Opening Nearby Transfer no longer broadcasts a discovery request; click
  Refresh devices to search. Nearby Transfer remains off by default and opens
  zero network ports while off.
- Tightened production page security policy (no remote origins, frames,
  objects, manifests or wildcards; only the bundled PDF worker is allowed as a
  worker) and kept webview permissions limited to core window controls.

### Security

- The downloaded update installer is re-hashed against its verified size and
  SHA-256 record immediately before launch; swapped or unrecorded files are
  blocked.
- On Linux, app data/cache/log folders are restricted to your user account
  (`0700`) and sensitive files (settings, databases, session/history, logs,
  diagnostics, updates, device id, SQLite sidecars) to `0600`, including files
  created by older builds.
- Retired the legacy background auto-download setting; old settings files that
  still contain `autoDownload` load safely and ignore the value.

### Fixed

- Clarified update, network and Nearby Transfer copy in Settings and the
  Nearby panel so the user always knows when Kestrel can use the network.
- Removed the confusing "Download updates automatically in the background"
  switch from About & Updates.

## [1.3.2] - 2026-12-18

### Fixed

- Removed spurious cloud overlay badges that appeared on ordinary local files
  and folders in Explorer-style views.
- Added distinct, Explorer-aligned file type icons so common file kinds are
  easier to recognize at a glance in every view.

### Changed

- UI consistency polish across icon, list and detail views.

## [1.3.1] - 2026-12-18

### Fixed

- Fixed disabled Rename, Duplicate, Cut, Copy, Delete and New Folder With Items
  actions when right-clicking a folder shown in a parent column of Columns
  view; actions now resolve the clicked ancestor folder and refresh the cached
  column afterwards.

### Changed

- Navigation and selection polish in Columns view and related context menus.

## [1.3.0] - 2026-12-18

### Changed

- Minor release with updated version metadata and refreshed desktop
  installers.
- Improved update pipeline and installer checksums/SBOM consistency.
- General performance, navigation and UI polish, plus routine bug fixes.

## [1.2.0] - 2026-12-18

### Changed

- Minor release with refreshed desktop installers and version metadata across
  the app, packaging and documentation.
- General stability, navigation and UI improvements, plus routine bug fixes.

## [1.1.1] - 2026-12-18

### Added

- Automatic upgrade migration from the pre-rename Explorer 2 configuration and
  data folders, preserving bookmarks, tags, comments, view memory, tabs,
  recents, gallery sources and preferences.
- Startup update popup with release notes and an explicit Update now action,
  including Store builds redirecting to Microsoft Store.
- Windows updates now prefer the NSIS setup `.exe` asset.

### Fixed

- Global Win+Shift+E shortcut now reliably reopens or focuses Kestrel after a
  PC restart via the lightweight per-user background helper.
- General bug fixes and stability improvements across startup, navigation and
  UI flows.

## [1.1.0] - 2026-12-18

### Added

- Windows global Win+Shift+E shortcut that also reopens Kestrel after closing
  the window, backed by the lightweight background helper.
- Taskbar Jump List quick actions and recent places.
- Delta-only classic "Show more options" submenu on Windows 11.

### Changed

- Navigation and UI polish across shell integrations and context menus.

## [1.0.0] - 2026-12-17

First stable Kestrel release (renamed from Explorer 2), with the original
Kestrel folder/wing icon and website https://kestrel.rajatmalik.dev.

### Added

- Complete Finder-style and Windows file-management feature set: seven
  virtualized views (Icons, Tiles, Content, List, Details, Columns, Gallery),
  Quick Look previews, tags, Smart Folders, search, Recents, Stack grouping and
  Gallery timeline.
- Safe background file operations with pause/resume/cancel, conflict
  resolution, Trash/Recycle Bin restore, undo/redo, Job Center and crash
  recovery journal.
- Archive browsing/extraction/compression (ZIP, 7z, TAR, TAR.GZ, optional
  AES-256), Quick Actions v2 (Create PDF from images, Convert image), custom
  Actions, and shortcuts/aliases/symlink management.
- Opt-in Nearby Transfer for encrypted LAN transfers between Windows and Linux
  with 6-digit pairing codes.
- Windows shell integration, WSL discovery, Linux XDG/Open With/portal
  integration, This PC drive management, SMB/network discovery, cloud sync-root
  detection and provider actions.
- Developer right-click Copy Path As variants and Copy Folder Structure.
- Privacy-first update checks, startup GitHub release notifications, verified
  download and explicit install, diagnostics export and Microsoft Store
  packaging.
- Hardening: WCAG A/AA accessibility audit, keyboard/focus checks,
  forced-colors/reduced-motion/zoom checks, performance and reliability tests,
  SBOM/checksums and full documentation.

### Fixed

- Contrast, search layout, search suggestion/session behavior and strict
  opt-in search indexing (no implicit Home indexing).
- Accessible window tabs, ARIA grids/lists, dialog focus restore and
  non-modal menus.
- Upgraded `rustls` to 0.23.46, resolving RustSec advisories.

## [0.2.0] - 2026-12-15

Pre-Kestrel Explorer 2 preview release.

### Added

- Local browsing core with a streaming folder provider, file watcher,
  breadcrumbs/editable path, sidebar, folder tree, Home, Recents, Go menu,
  status bar, tabs, multi-window sessions and single-instance CLI.
- Windows NSIS/MSI installer refresh.

### Changed

- Navigation, performance and UI polish across browsing flows, plus bug fixes.

## [0.1.0] - 2026-12-15

Initial pre-Kestrel Explorer 2 preview release.

### Added

- Tauri 2 + Rust workspace + React/TypeScript shell with typed IPC, versioned
  settings, local logging/panic diagnostics, i18n and accessibility rails.
- Native Windows shell icons/context menus/verb invocation and Linux
  freedesktop icons/Open With/drag-out foundations.
- First Windows and Linux installers/packages (NSIS, MSI, AppImage, deb, rpm).
