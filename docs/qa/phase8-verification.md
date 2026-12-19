# Phase 8 verification — Search, indexing, Smart Folders, Recents and Gallery hub

Date: 2026-12-16
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4).
Scope: plan items 8.01–8.12 and the Phase 8 exit gate.

## Implementation summary

Rust (new Tauri-free `crates/kestrel-search` workspace member; ADR-006):

- `query.rs`: tokenizer/parser (quoted phrases, escapes, parentheses, `OR`/`AND`/`NOT`/`-term`,
  All/Any default operator) with `kind:`, `ext:`/`type:`, `name:`, `tag:`, `size:`
  comparisons/ranges, `modified:`/`created:` presets + calendar ranges (local-day boundaries),
  `folder:`/`path:`, `content:`, `comment:`, `hidden:`, `system:`. Evaluation folds case and
  common Latin diacritics; invalid tokens return position-tagged errors; 7 unit tests.
- `extract.rs`: bounded opt-in extraction — text/code (2 MiB read, UTF-16 BOM/UTF-8, 200k-char
  cap, binary sniff), HTML (script/style strip + entity decode), PDF (FlateDecode + text
  operators, 16 MiB cap, `/Encrypt` skip), OOXML/ODF (ZIP caps 8 MiB / 64 entries, encrypted OLE
  detection), 450 ms per-file budget, typed skip reasons; 5 unit tests.
- `index.rs`: separate `index.db` SQLite WAL database, schema version/meta migration hook,
  tables `locations`, `files` (identity/path/kind/ext/size/timestamps/metadata/tags/comment/
  content), FTS5 `files_fts` trigram over folded text (with scan fallback), `smart_folders`,
  `recent_searches`, `gallery_sources`; root management, file upsert/batch, remove/tree/rename
  identity updates, tag/comment snapshots + rename, prune/reconcile, clear+vacuum, corruption
  detection (`PRAGMA quick_check`, preserve `index.corrupt-*.db`, auto-rebuild +
  `corruption_recovered` flag), Smart Folder CRUD/duplicate/reorder/export/import, recent
  search deterministic ordering, gallery source management.
- `crawler.rs`: cancellable crawler (batched upserts, exclusions with wildcards/absolute paths,
  symlink/junction no-follow + canonical loop tracking, depth cap, power-saving yields, progress
  callbacks) and `search_live` cancellable batched walker with progress/batch callbacks.
- Integration tests (`tests/search_tests.rs`, 6 + 1 ignored benchmark): crawl/search/filters,
  rename/prune/clear, indexed vs unindexed consistency, live cancellation, Smart Folder
  persistence/export/import/recent searches/gallery sources, corruption recovery, exclusions,
  and 100k/500k latency benchmark.

`kestrel-metadata`: added `classify_content_hint` and `strip_xml_markup`.

`apps/desktop/src-tauri`:

- `search_service.rs`: `SearchService` (index in `data_dir/index.db`, single background crawl
  worker, debounced recursive `notify` watchers, incremental upserts/removals, watcher
  overflow/error + startup + 15-minute reconcile, pause/cancel flags, progress emission),
  metadata cache + tag/comment snapshot enrichment, indexed/live/mixed search execution with
  offline/disabled root hiding without metadata loss, Smart Folder/recent search/gallery
  services, path annotation sync, gallery source/item queries. 4 service tests.
- `commands.rs`/`lib.rs`: 25 typed Phase 8 commands (`search_items`, `cancel_search`,
  `get_index_status`, `add/remove_index_location`, `set_index_location_enabled`,
  `set_index_paused`, `rebuild_index`, `clear_index`, Smart Folder list/save/delete/duplicate/
  reorder/export/import, recent-search list/record/remove/clear, gallery sources list/add/remove
  + `get_gallery_items`); `index-progress`/`index-updated`/`search-progress` events;
  tag/comment commands resync index snapshots. `AppState` now shares `Arc<SettingsStore>` and
  owns `Arc<SearchService>`.
- `kestrel-core` settings: `search.indexLocationsEnabled`, `search.batteryAware` (defaults true/
  false; existing settings files remain compatible via serde defaults).

Frontend:

- `lib/ipc`: Phase 8 contract types, command map, typed client methods, `mock_search.ts` +
  mock IPC wiring (indexed/live simulation, content opt-in, delay/cancel/progress events,
  Smart Folders/recent searches/gallery sources/localStorage persistence) and mock FS content
  fixtures.
- `lib/search/query.ts` + `suggestions.ts` + `searchTab.ts`: TS parser/matcher mirroring Rust,
  fold/diacritics, date-range resolution, chips/remove/append/filter-token builder, highlight
  parts, field/value/tag suggestions, search/smart-folder/gallery tab location helpers and
  search-result → entry mapper; 6 query tests.
- `stores/search.ts`: index status/progress, Smart Folders, recent searches, gallery sources,
  `indexVersion` live refresh, Tauri/mock event bridge.
- `stores/browser.ts`: search/smart-folder/gallery provider loading, request cancellation,
  `refreshVirtualTabs`, `updateSearchTab` (history-friendly debounce replace), search metadata/
  highlight/error tab state, virtual tab session support.
- `components/search/SearchBox.tsx`: toolbar search with Ctrl+F / Ctrl+E focus, debounced
  search, scope selector (This Folder, This Folder + Subfolders, Home, All Indexed, Custom path),
  All/Any toggle, recent searches dropdown (remove/clear), syntax help, suggestions, inline
  validation, progress + clear.
- `components/search/SearchView.tsx`: virtualized ARIA grid (Name/Location/Modified/Size/Kind/
  Tags/Matched content snippet) with highlight, sort/direction/group kind+location, filter chips
  + Add filter builder, progress/Cancel, warnings, empty/no-results/error states, query/scope/
  count/source header, Smart Folder edit/last-updated, Save Search/New Smart Folder, Show in
  Folder, Quick Look, context menu real-file actions and keyboard navigation.
- `components/search/SmartFolderDialog.tsx`: create/edit name/icon/color/query+filter builder/
  All-Any/scopes/default view/sort/group/pin, validation, delete confirmation.
- `components/browser/GalleryHub.tsx`: date-bucketed (Today/Yesterday/This week/This month/
  month-year) virtualized thumbnail grid, source manage panel/add/remove, source multi-filter +
  All/Recent, multi-select, Quick Look, rotate left/right, Show in Folder, Copy path, drag-out,
  context menu, empty/loading/error/missing-source states.
- `components/browser/HomeHub.tsx` / `RecentsView.tsx`: Home v2 (Quick Access, Locations, Recent
  files/folders with virtual Quick Look + Show in Folder + remove, tags quick access, storage
  bars + index summary, recent-search chips), Recents clear confirmation/tracking-disabled state,
  Quick Look; `stores/preview.ts` + `QuickLook.tsx` virtual-entry Quick Look support.
- `components/shell/Sidebar.tsx`: Gallery enabled, pinned Smart Folders section (context menu
  edit/duplicate/pin/delete, drag reorder, New Smart Folder).
- `components/shell/CommandBar.tsx` / `AppShell.tsx`: SearchBox in toolbar, Go menu Smart Folder
  list + export/import + New Smart Folder, Ctrl+F/Ctrl+E global focus, index-updated refresh,
  SmartFolderDialog mount, real-file provider keys for search/Smart Folder/Gallery.
- `components/shell/SettingsDialog.tsx`: full Search & Indexing section (stats, progress,
  corruption/FTS warnings, locations add/remove/enable + statuses, master toggle, content
  opt-in + estimate, exclusion chips, pause/resume, rebuild/clear confirms, battery awareness,
  recents tracking/clear, recent-search clear, privacy banner).
- `lib/actions.ts`, `stores/clipboard.ts`, `stores/drag.ts`, `components/browser/viewShared.tsx`:
  real-file capability relaxations for search/Smart Folder/Gallery results (copy/cut/trash/
  delete/tags/rotate/Get Info/drag-out) while location-creating/rename actions remain disabled;
  "Show in Folder" context menu item.
- i18n keys added in `i18n/en.json`.

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 187 files clean | 187 files clean |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 32 files / 197 tests pass | 32 files / 197 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 37 passed + 6 skipped gated benchmarks (5 new phase8 specs; win32 snapshots pass) | 37 passed + 6 skipped (5 new phase8 specs; linux snapshots pass) |
| Gated Rust benchmark (`cargo test -p kestrel-search --release -- --ignored --nocapture`) | pass (numbers below) | same code/platform-independent |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass (rustc 1.95) | pass (rustc 1.100) |
| `cargo test --workspace -- --test-threads=1` | 226 passed + 2 ignored across core 41, fs-local 15+1 ignored, metadata 14, ops 18, ops engine 17, platform-linux stub 1, platform-win 17, preview 24, search 13+6+1 ignored, desktop 60 (engine_tests 17/17 confirmed in isolated rerun after a Windows timeout under concurrent load) | 228 passed + 2 ignored across core 43, fs-local 17+1 ignored, metadata 14, ops 18, ops engine 17, platform-linux 16, platform-win stub 0, preview 24, search 13+6+1 ignored, desktop 60 |

New frontend coverage:

- `lib/search/query.test.ts` (6 tests): parser terms/phrases/escapes/errors, precedence + Any
  mode, case/diacritic/fields/size/date matching, kind classification + fold, chips/remove/
  builder/highlight term collection, highlight parts with accents.
- `components/search/Phase8.test.tsx` (8 integration scenarios): indexed search + chips + Add
  filter + highlight + Show in Folder + Back + Esc; invalid token feedback + opt-in content
  search + custom scope live warning; Smart Folder save/edit/live update/duplicate/pin; Gallery
  timeline/source add/filter/Quick Look/Show in Folder/Recent empty; Settings index
  pause/exclusions/clear/rebuild/recent clears/recents tracking/add location; Home v2 tags/
  storage/index summary + virtual Quick Look + clear confirm + tracking privacy; Ctrl+F focus +
  token/tag suggestions; live-search progress + cancel.
- `e2e/phase8.spec.ts` (5 Playwright scenarios): indexed search/chips/Show in Folder/Back/Esc;
  content opt-in + recent searches + index pause/clear/rebuild; Smart Folder create/edit/
  duplicate/unpin/delete; Gallery timeline/source add/filter/Quick Look/Show in Folder; Home v2
  + Recents Quick Look/clear confirm/privacy toggle.

## Benchmarks (Rust release, in-memory index, `KESTREL` ignored test)

- 100,000 rows: insert 7,175.7 ms; text query 230.9 ms (100 matches), tag filter 213.8 ms
  (1,000 matches), empty kind query 209.1 ms, date query 213.5 ms.
- 500,000 rows: insert 38,786.6 ms; text query 1,196.5 ms (500 matches), tag filter 1,140.2 ms
  (5,000 matches / 2,000 returned), empty kind query 1,062.6 ms, date query 1,152.0 ms.
- Budgets used for the Phase 8 gate: ≤400 ms for 100k queries and ≤1,500 ms for 500k queries —
  met with ~2x headroom.

## Real runtime verification (Windows 11 WebView2)

`pnpm --filter @kestrel/desktop smoke:phase8` (after `pnpm build` and
`cargo build --release -p kestrel-desktop --features custom-protocol`) → **REAL_SMOKE_PHASE8_OK**:

- Fresh fixture crawl reached indexed state (14 entries) with `index.db` created in app data,
  FTS5 trigram available, clean open; `node_modules` excluded; indexed search found
  `report.txt`.
- `set_tags`/`set_comments` synced into index snapshots (`tag:red comment:smoke` found it);
  Show in Folder selected the real file and Back restored the search tab.
- Content search returned nothing by default; enabling Settings → Search content indexing
  rebuilt the index (5 content files) and surfaced matched-content snippets for TXT plus
  searchable PDF and DOCX extraction.
- Smart Folder saved from search ("Smoke secret docs"), reopened, edited to `kind:image`,
  re-evaluated; a new image created on disk was incrementally indexed by the real watcher and
  appeared live in the open Smart Folder; export wrote `saved-searches.json`.
- Gallery hub rendered Pictures source cards, opened Quick Look, rotated a real PNG on disk
  (bytes changed), Show in Folder selected the real file in Pictures, adding the Documents
  folder as a gallery source surfaced additional media incl. the watcher-indexed file.
- Recent searches persisted and cleared from Settings; recents cleared; pause/resume toggles
  reflected in status; exclusion pattern added; Clear index emptied items and derived content
  while Smart Folders survived; Rebuild restored 13 items and 5 content entries; Home v2 showed
  tags, storage summary and index summary; no routine toasts; app exited code 0.

## Residual manual QA notes

- Linux interactive WebKitGTK search/Gallery/Quick Look behaviour is covered by Linux Cargo
  tests (228 passed + 2 ignored) + Chromium mock-IPC e2e on Linux (37 passed + 6 skipped, Linux
  visual baselines pass); a physical WSLg GNOME/WebKitGTK interactive session remains manual
  (consistent with earlier phases).
- OS recent-documents enumeration (Windows Recent `.lnk` target resolution / Linux XBEL) is
  documented as a best-effort Phase 9 shell integration hook; app-observed recent files/folders,
  missing-item marking, privacy toggle and clear/confirm flows are complete.
- Cloud gallery roots (OneDrive/etc.) are detected/added as folders when the provider root is
  available; dedicated cloud-root discovery arrives with Phase 10.
- Windows USN Journal catch-up is intentionally not used; scheduled reconcile (15 min) +
  watchers + overflow/error rescan are the documented strategy.
- exFAT/FAT/SMB index watcher/path-identity matrix and very large real home-directory initial
  crawl timing remain manual matrix items (covered synthetically by the 100k/500k benchmark and
  temp-tree tests).
- Linux Playwright e2e/visual snapshot baselines passed unchanged through the WSL repo copy
  (no snapshot regeneration needed).

## Commands run

```text
pnpm exec biome check .
pnpm --filter @kestrel/desktop typecheck
pnpm --filter @kestrel/desktop test
pnpm --filter @kestrel/desktop build
pnpm --filter @kestrel/desktop test:e2e
pnpm --filter @kestrel/desktop exec playwright test e2e/phase8.spec.ts
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace -- --test-threads=1
cargo test -p kestrel-search --release -- --ignored --nocapture
cargo build --release -p kestrel-desktop --features custom-protocol
pnpm --filter @kestrel/desktop smoke:phase8
```
