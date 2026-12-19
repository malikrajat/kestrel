# ADR-006 — Search, local index, Smart Folders and Gallery hub (Phase 8)

- Status: Accepted
- Date: 2026-12-16
- Phase: 8 (search, indexing, Smart Folders, Recents and Gallery hub)

## Context

Phase 8 adds fast local search (indexed and unindexed fallback), a token/filter query language,
live Smart Folders, dependable Recents, a Gallery timeline and full index controls without
breaking the Tauri-free core-crate rule, the lightweight footprint, or the privacy requirement
that content indexing be opt-in and local-only.

## Decisions

### 1. Tauri-free `kestrel-search` crate

All search domain logic lives in `crates/kestrel-search` (no Tauri dependency):

- `query.rs`: tokenizer/parser for quoted phrases, escapes, parentheses, `OR`/`AND`/`NOT`/`-term`,
  All/Any default operator, and structured filters `kind:`, `ext:`/`type:`, `name:`, `tag:`,
  `size:` comparisons/ranges, `modified:`/`created:` presets or calendar ranges, `folder:`/`path:`,
  `content:`, `comment:`, `hidden:`, `system:`. Evaluation folds case and common Latin
  diacritics; date presets use local-day boundaries (platform local offset) so "Today" matches
  local midnight-to-midnight.
- `extract.rs`: bounded opt-in content extraction for text/code (UTF-8/UTF-16 BOM, 2 MiB read cap,
  200k-char stored cap), HTML (tag/script/style stripping + entity decode), PDF (FlateDecode +
  simple text operators, 16 MiB cap, `/Encrypt` skip), and OOXML/ODF (ZIP container, 8 MiB and 64
  entry caps, encrypted OLE detection). Binary, encrypted, corrupt and oversized files are skipped
  with typed reasons; extraction has a 450 ms wall-clock budget.
- `index.rs`: separate `index.db` SQLite database (WAL, schema version in `meta`, 0→1 migration
  hook). Tables: `locations`, `files` (identity, path, kind, extension, size, timestamps,
  metadata/tag/comment snapshots, content flags/text), FTS5 `files_fts` using the **trigram**
  tokenizer over folded text (substring-segment matching consistent with the Rust matcher, with
  automatic fallback to full scans if trigram is unavailable), `smart_folders`, `recent_searches`
  and `gallery_sources`. Corruption is detected via `PRAGMA quick_check`; the damaged file is
  preserved as `index.corrupt-<stamp>.db` and a fresh database is created with a
  `corruptionRecovered` flag surfaced in Settings. `clear_index()` deletes files/content/FTS
  and vacuums while keeping saved Smart Folders, recent searches and gallery sources.
- `crawler.rs`: cancellable background crawler with bounded batching, depth/symlink loop
  protection (symlinks/junctions are not followed and canonical directories are tracked
  cycle-safe), exclusion defaults/user patterns (wildcards, component names, absolute paths), and
  a cancellable live directory walk for unindexed scopes with progress callbacks and batched
  result emission.

### 2. Desktop integration (`search_service.rs`)

- `SearchService` owns the index in `data_dir/index.db`, a single background index worker thread
  (bounded concurrency = 1, cooperative yielding and optional battery-aware sleep between batches
  instead of raising OS thread priority), and debounced `notify` recursive watchers for enabled
  roots. Watcher events are coalesced (350 ms), applied incrementally (single-file upsert or
  subtree crawl/remove), and watcher errors/overflows trigger a reconcile rescan. A 15-minute
  periodic reconcile scan covers missed events and offline→online transitions. Windows USN
  Journal catch-up is intentionally not used; the scheduled reconcile + events are the documented
  strategy.
- Metadata extraction reuses `kestrel-metadata` through the Phase 6 metadata cache; tags and
  comments are snapshotted from `content_store` (new `search_snapshot()` single-query read) and
  refreshed on `set_tags`/`set_comments`/tag rename/delete/import/undo.
- Search execution splits requested scopes into indexed roots (inside enabled, indexed locations)
  and live roots; mixed scopes are merged/deduped by normalized path. Indexed rows for disabled or
  offline roots are hidden from results without deleting metadata (the location row keeps its
  last index data until the folder returns and reconcile refreshes it). Live walk results are
  tagged `indexed: false`; content filters match only indexed content (documented difference).
- The frontend gets `search_items` (blocking work on `spawn_blocking`), `cancel_search`, index
  lifecycle commands (`get_index_status`, add/remove/enable location, pause, rebuild, clear),
  Smart Folder CRUD/reorder/export/import, recent search commands and Gallery source/item
  commands. Events: `index-progress`, `index-updated`, `search-progress`.

### 3. Recents, Home hub and Gallery

- Recents stay app-observed (`BrowserDataStore`) with existence computed at read time; missing
  items are shown as missing and pruned manually or cleared with confirmation. OS recent-documents
  enumeration is treated as a best-effort Phase 9 shell integration hook (Windows Recent `.lnk`
  target resolution / Linux XBEL refinement); app-observed recents are complete today.
- Home hub v2 adds Quick Access (pinned files/folders), Recent files & folders with Quick Look
  (virtual-entry Quick Look support in `stores/preview.ts` without needing a local tab),
  Show in Folder, tags quick access, storage summary and index status.
- Gallery hub aggregates image/video entries from gallery sources (default Pictures, user-added
  folders; cloud roots light up in Phase 10), querying indexed sources through the index and
  unindexed sources through the live walker, deduping by normalized path and sorting newest-first.
  Date buckets are computed locally (Today, Yesterday, This week, This month, month/year).
  Missing/unsupported media fall back to the shared icon/placeholder card. Gallery tab entries are
  real local paths, so selection, Quick Look, rotate, drag-out, tags and Show in Folder reuse the
  same engine.

### 4. Frontend search state and privacy

- `stores/search.ts` owns index status/progress, Smart Folders, recent searches, Gallery sources
  and an `indexVersion` counter; `index-updated` events bump the counter so search/Smart
  Folder/Gallery tabs refresh live while preserving selection where possible.
- Search/Smart Folder results live in ordinary browser tabs (`provider: "search" | "smart-folder" |
  "gallery"`), preserving history (Back restores the originating folder and selection), tab
  session persistence and real-file actions (Open, Quick Look, Copy/Cut/Move/Trash/Delete,
  drag-out, Tags, Get Info, Show in Folder). Location-creating/renaming actions stay disabled for
  result lists as a capability check.
- Search box: Ctrl+F (both presets) and Ctrl+E (Windows preset), debounced typing, scope selector
  (This Folder, This Folder + Subfolders, Home, All Indexed Locations, Custom), All/Any match mode,
  recent searches dropdown, syntax help, token/tag suggestions and inline validation.
  `lib/search/query.ts` mirrors the Rust parser for validation, filter chips, Add Filter builder
  and match highlighting.
- Smart Folders are stored in `index.db` (`smart_folders`) so they survive app restarts and
  `clear_index`; Save Search / New Smart Folder opens the criteria dialog (name, icon/color,
  query + filter builder, All/Any, scopes, default view/sort/group, pin). Pinned Smart Folders
  appear in the sidebar (with context menu rename/duplicate/pin/delete and drag reordering);
  unpinned ones remain accessible from the Go menu. Export/import uses a versioned JSON bundle.
- Settings → Search exposes index status, indexed locations with status badges and per-root
  enable/disable, add/remove folder, master indexing switch, opt-in content indexing with
  explanation/estimate, exclusion pattern editor, pause/resume, rebuild, clear with confirmation,
  database size/last indexed, battery/performance awareness, recents tracking/clear controls and
  the "nothing leaves this computer" privacy note. Search settings changes trigger the needed
  background rebuild/sync immediately.

## Consequences

- FTS5 trigram plus post-filtering in Rust keeps query semantics consistent between indexed and
  live paths and supports substring/diacritic matching at the cost of scanning matched candidates;
  measured 100k-row queries are ~0.21–0.23 s and 500k-row queries ~1.06–1.20 s (release, in-memory
  benchmark, budgets ≤0.4 s / ≤1.5 s). Inserting 100k/500k rows took 7.2 s / 38.8 s in the same
  benchmark environment.
- Single background worker avoids saturating the machine and keeps indexing near-idle when
  nothing changes; very large initial crawls take longer than a multi-threaded crawler but remain
  cancellable/pausable and do not block browsing.
- `clear_index` drops derived content while preserving user intent (Smart Folders, recent
  searches, gallery sources).
- OS recent-documents integration and cloud gallery roots remain documented residual hooks for
  Phases 9/10.
