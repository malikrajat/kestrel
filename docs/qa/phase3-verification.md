# Phase 3 verification — complete view system, sort, group, Stacks and view options

Date: 2026-12-15
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4, WSLg).
Scope: plan items 3.01–3.19 and the Phase 3 exit gate.

## Implementation summary

Rust (core/platform crates remain Tauri-free):

- `kestrel-core`: `ViewSettings` extended with `alwaysShowIcons`, `showThumbnailOverlay`, `defaultIconSize`, `defaultTextSize`, `defaultGridSpacing` (validated enums, serde defaults).
- `kestrel-fs-local`: streamed entries now include `createdMs` (cheap `metadata.created()`), surfaced as `Entry.createdMs`.
- `kestrel-platform-win`: `extract_shell_thumbnail` through `IShellItemImageFactory` (thumbnail-only/shell best available: images, video frames, PDFs, Office documents, folder composites; native icon fallback).
- `kestrel-platform-linux`: `extract_thumbnail` via gdk-pixbuf for images, best-effort `pdftoppm` (PDF first page) and `ffmpegthumbnailer`/`ffmpeg` (video frames) when installed, desktop icon fallback.
- `apps/desktop/src-tauri`:
  - `media_cache.rs`: `IconService` (memory LRU, PNG data URLs, batch fetch, off-main-thread), `ThumbnailService` (disk + memory cache keyed by path + size + mtime + length, PNG data URLs, bounded disk cache with oldest-first pruning, folder composites assembled from child images, negative caching); tests for PNG encoding, disk/memory hits, mtime/length invalidation, folder composites and LRU pruning.
  - `view_memory.rs`: SQLite (`rusqlite` bundled, WAL) `folder_views` store in the app config dir keyed by `(provider, path)` with validated JSON prefs, corrupt-row recovery, cap, rename migration, `prune_missing`, `reset_all`; tests for persistence across reopen, validation, corrupt rows, rename/migration, reset/prune.
  - New typed commands: `get_native_icons`, `get_thumbnails` (async `spawn_blocking`), `get_view_memory`, `save_view_memory`, `remove_view_memory`, `reset_all_view_memory`, `rename_view_memory`, `prune_view_memory`, `calculate_folder_sizes` (async recursive walk, symlink-safe, cancellable via existing cancel flags); folder-size helper test.

Frontend:

- `lib/views.ts`: view registry (`icons`, `tiles`, `content`, `list`, `details`, `columns`, `gallery`), column definitions (15 columns incl. created/added/tags/dimensions/duration/path/extension/comments/title/author/album), size/spacing/text presets, `TabViewPrefs`, defaults from settings, validated folder-memory merge, column normalization, serialization helpers.
- `lib/sorting.ts`: natural locale-aware collation with deterministic case/diacritic tie-break, all sort keys, folders-on-top both directions, missing values last, stable tie-break; exported from browser store for compatibility.
- `lib/grouping.ts`: deterministic buckets/order for Kind, Date modified/created (Today/Yesterday/Previous 7/Previous 30/Earlier/Unknown), Size (Empty/Small/Medium/Large/Huge/Unknown), Tags, First letter, Location/provider; preserves sorted order inside groups.
- `lib/viewFormat.ts`: visibility rules (hidden + Windows-protected OS files), display names/extensions, formatting helpers, previewable-entry classification, column value formatting, HiDPI thumbnail request sizing.
- `stores/resources.ts`: batched lazy icon/thumbnail request queue (12 ms coalescing, 80-item thumbnail batches, bounded memory caches, pending-request cancellation on unmount/scroll, request keys include mtime/size for watcher invalidation); only mounted (virtualized) cells request work.
- `stores/browser.ts`: per-tab view prefs, per-folder view-memory load on navigation and debounced save, `updateViewPrefs`, `setViewMode`, `setGroupBy`, `setStacks`, `zoomView`, `calculateFolderSizes`, `applyViewDefaults`, `applyViewToAllFolders`, `resetFolderView`, `resetAllFolderViews`, `moveActiveTo`, view scroll memory, session `activeView`, `resetBrowserRuntimeState` for test isolation.
- Components:
  - `EntryVisual` / `EntryCheckbox`: native icon or thumbnail with shimmer placeholder, fallback SVG icons, overlay badges (shortcut/cloud/read-only), thumbnail overlay icon setting, live DPR-aware requests.
  - `IconsView`: virtualized grid (16/48/96/256 px presets, text size/line clamping, grid spacing, label position, item info, checkboxes, Ctrl+wheel + slider + status zoom, type-ahead, keyboard grid movement, stacks mode with expand/collapse + keyboard + reduced-motion-safe transitions).
  - `TilesView`: virtualized multi-column tile flow with metadata lines, narrow-width layout, grouping, checkboxes, stacks.
  - `ContentView`: virtualized metadata rows with grouping, checkboxes, type-ahead.
  - `ListView`: horizontal virtualized compact column-flow list, keyboard/type-ahead, checkboxes.
  - `DetailsView`: resizable/reorderable columns, double-click auto-fit + Fit columns + Reset widths, header context menu with column chooser, sticky header, group headers with collapse and sticky current-group overlay, relative dates, density comfortable/compact, async folder sizes with pending cells, checkboxes, keyboard/type-ahead, F2 rename hook, shared context menu.
  - `ColumnsView`: horizontally virtualized Miller columns, lazy ancestor loading with per-column loading/empty/error states, sibling menus, click folder to open/replace, preview/metadata column, keyboard Left/Right/Up/Down, type-ahead, per-folder column widths persisted, drop-target attributes/handlers, narrow single-column fallback.
  - `GalleryView`: large preview, metadata card, virtualized filmstrip with selection sync, keyboard arrows/Home/End/PageUp/Down, zoom/fit/actual, rotate button, Open + Quick Look placeholder, checkboxes, type-ahead.
  - `ViewOptionsDialog`: per-folder view/icon size/text size/spacing/label position/sort/group/item info/icon previews/relative dates/calculate sizes/stacks/zoom or column-width sliders/columns view width, global visibility switches (hidden/extensions/checkboxes), Use as Defaults / Apply to All Folders / Reset This Folder / Reset All Folder Views / Done.
  - `CommandBar`: toolbar view switcher menu, View menu with view modes/Group By submenu/Stacks/zoom/View Options, expanded Sort menu with all keys.
  - `StatusBar` v2: counts, lazy selection/folder sizes, Calculate size action for a selected folder, view/sort/group summary, quick zoom controls, sync placeholder.
  - `Sidebar`: native icons for standard folders, favorites and roots.
  - `AppShell`: view shortcuts (Windows Ctrl+Shift+1…0; macOS-style Ctrl+1…4), Ctrl+=/−/0 zoom, View Options dialog, focus restoration on view switch; `BrowserWorkspace` view routing and keep-folders-on-top re-sort.
  - Settings → Views: default icon/text/spacing selects, always-show-icons, thumbnail overlay, sync notifications placeholder, protected-OS warning banner.

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 107 files, 0 errors/warnings | 107 files, 0 errors/warnings |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 14 files / 108 tests pass | 14 files / 108 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 14 passed + 4 gated benchmarks skipped (3 visual snapshots pass) | 14 passed + 4 skipped (3 visual snapshots pass with Linux baselines) |
| Gated benchmarks `KESTREL_BENCH=1 ... phase2-bench` / `phase3-bench` | all 4 pass | all 4 pass (Phase 2 bench previously verified; Phase 3 bench verified on both) |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass | pass |
| `cargo test --workspace` | 89 passed + 1 ignored benchmark (core 34, fs-local 15, platform-linux stub 1, platform-win 8, desktop 31) | 91 passed + 1 ignored benchmark (core 35, fs-local 17, platform-linux 8, platform-win 0, desktop 31) |

New frontend coverage: `sorting.test.ts` (natural/diacritics/case, folders-on-top, missing-last, stability, all metadata keys), `grouping.test.ts` (date/size boundaries, tag/letter/kind/location groups, bucket ordering), `views.test.ts` (registry, presets, memory round-trip/validation, columns normalization, visibility/preview rules), `Views.test.tsx` (12 UI scenarios: view switching + keyboard shortcuts + focus/selection preservation, Icons keyboard/type-ahead/checkboxes/zoom/Ctrl+wheel/thumbnails/always-icons, Details grouping/collapse/sticky header, Icons stacks click/keyboard, Details column chooser/drag reorder/auto-fit/fit/reset/density/folder sizes/F2 rename hook, Tiles/Content/List keyboard/type-ahead, Columns navigation/preview/sibling menu/keyboard/width fallback/drop targets, deep 50-level Columns virtualization, Gallery preview/filmstrip/zoom/rotate/metadata/placeholder, per-folder SQLite memory via mock across navigation + View Options slider/switches/defaults/apply-all/reset, live visibility options, session view prefs restore).

## Benchmarks and visual snapshots

### 100k folder view mounts (Playwright Chromium, mock IPC, release-shaped frontend build)

Command: `KESTREL_BENCH=1 pnpm --filter @kestrel/desktop test:e2e -- phase3-bench` (mock streams 391 batches; folder fully loaded before measuring view switch incl. menu interaction).

| View | View-switch to first item visible | Rendered DOM items | Notes |
|---|---|---|---|
| Icons | 437 ms | 72 grid cells | virtualized grid rows; thumbnails requested lazily for visible cells only |
| Details | 541 ms | 33 rows | virtualized rows (window fits ~33 with overscan) |
| Columns | 327 ms | 45 row elements across mounted columns | current column virtualized vertically, ancestors horizontally |
| 50-level deep path → Columns | 422 ms | 15 column wrappers mounted out of 53 | horizontal column virtualization; current column shows `deep.txt`, preview mounted |

The Phase 2 streaming benchmark remains: 100k backend first batch 13.08 ms Windows NTFS / 0.70 ms Linux ext4, cancel 10.22/0.73 ms; full 100k-detail scroll baseline 60.06 fps from Phase 1.

### Visual snapshots

`e2e/phase3-visual.spec.ts` captures light Icons, dark Icons and light+compact Details at 1280×800 with animations disabled (`maxDiffPixelRatio: 0.03`). Platform-suffixed baselines are stored in `apps/desktop/e2e/phase3-visual.spec.ts-snapshots/` for `-win32` and `-linux` and pass on both platforms.

## Real runtime verification (Windows 11 WebView2)

`pnpm --filter @kestrel/desktop smoke:phase3` (after `tauri build --no-bundle`, release binary) — **REAL_SMOKE_PHASE3_OK**:

- native sidebar icons extracted through the Rust platform icon service and rendered as PNG data URLs;
- real fixture listed with 4 entries; Icons view renders a generated PNG thumbnail (`photo.png`) and writes the disk cache (`cache/thumbnails/*.png`);
- zooming to Large icons persists folder prefs into `config/view_memory.sqlite3` (SQLite file created and non-empty);
- modifying the image externally triggers the real watcher refresh, keeps the selection, produces a new cache entry (mtime/length invalidation) and updates the displayed thumbnail;
- Group By Kind + Stacks active in Icons view; Columns view navigates real folders, opens a subfolder column and shows preview metadata; Gallery renders the real thumbnail and metadata; Calculate size button computes the real folder size;
- closing and relaunching the app restores the per-folder view mode and icon size from SQLite;
- View Options → Reset This Folder removes the memory and restores defaults.

Existing `smoke:real` (Phase 2) and `smoke:cli` were re-run against the same final build and remain green.

## Linux (WSL2 Ubuntu 24.04)

- Cargo fmt/clippy/tests: 91 passed + 1 ignored, including `media_cache` thumbnail tests via gdk-pixbuf and `view_memory` SQLite tests (bundled SQLite compiles and runs on Linux).
- Biome/typecheck/Vitest (108)/build/Playwright (14 passed, 4 skipped, visual baselines regenerated for Linux and pass).
- `pnpm --filter @kestrel/desktop tauri build --no-bundle`: release binary 7.7 MiB.
- WSLg launch with isolated `KESTREL_HOME`: process alive after 8 s (197 MB RSS in WSLg), log `Kestrel shell ready`, `settings.json`, `session.json` and `view_memory.sqlite3` (+ WAL/SHM) created. Software EGL warnings are environmental.

## Residual notes

- Rich metadata columns (Tags, Dimensions, Duration, Title, Author, Album, Comments) are fully modelled, rendered, sorted and grouped in the frontend and populated by mock fixtures; real Rust listing does not yet hydrate that metadata until Phase 6/7 tag & metadata services. Columns show `—` for real entries without that data.
- Linux PDF/video thumbnails depend on optional external tools (`pdftoppm`, `ffmpegthumbnailer`/`ffmpeg`); when absent the desktop icon is used. Windows relies on installed shell thumbnail providers (Shell handles images/video/PDF/Office/folder composites best-effort).
- Physical drag-and-drop targeting onto columns/sidebar/breadcrumbs and moving files is Phase 4; Phase 3 exposes drop-target attributes and link-navigation handlers plus proxy-icon payload support.
- Type-ahead is selection-only (no overlay cycling/IME composition handling); full selection engine, marquee, checkboxes-by-keyboard and Enter/Space preset rules land in Phase 4.
- Inline rename is an F2 hook/toast only (rename UI Phase 6); the SQLite view-memory rename migration command is implemented and tested but not wired to a rename UI yet.
- Folder View Options is a modal dialog (not a popover); "Apply to All Folders" updates defaults and clears per-folder overrides.
- Interactive WebKitGTK UI automation is not available over CDP; Linux coverage uses Rust tests + Chromium Playwright suite + WSLg launch, matching the Phase 2 precedent. Remote GitHub Actions run still pending push.
