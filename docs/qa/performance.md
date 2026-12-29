# Phase 13.02 — Performance audit against Section 4.8 budgets

- **Date:** 2026-12-17
- **Reference machine (measured):** Windows 11 Pro build 26300 x64, Intel Core i7-10850H @ 2.70 GHz (6 cores / 12 logical), 32 GB RAM, SSD, display scale **125%** (1280×800 window → 1024 CSS px). WSL2 Ubuntu 24.04 on the same host for Linux Rust builds/tests (no interactive WebKitGTK perf session; Chromium mock measurements are platform-independent proxies).
- **Raw artifact:** [`docs/qa/performance-2026-12-17.json`](performance-2026-12-17.json) (real release executable over WebView2 CDP, `apps/desktop/scripts/measure-performance.mjs` / `pnpm --filter @kestrel/desktop perf:audit`).
- **Other artifacts:** `docs/qa/harness-2026-12-15.json` (Phase 1 baseline), `docs/qa/harness-2026-12-17.json` (current harness), gated benchmark output (Phase 2/3/7), release Rust benchmarks.

## Measured results vs Section 4.8 budgets

| Budget (Section 4.8) | Target | Measured (2026-12-17) | Status / evidence |
|---|---|---|---|
| Windows installer download | ≤15 MB | MSIX **7.88 MiB** (8,258,735 bytes; rebuilt 2026-12-26 from the current tree via `target/rebuild-release`, SHA-256 `a8b0c7b3…`); MSI fallback **4.59 MiB** (4,808,704 bytes); release exe **16,287,232 bytes** (release profile, embedded assets; MSIX payload 7.88 MiB) | ✅ Met |
| Installed app payload (excl. shared WebView runtime) | ≤45 MB | MSIX staged payload: kestrel.exe 7.9 MB + assets/static frontend; Linux rebuilt bundles (2026-12-17): deb/rpm ~7.0 MiB, AppImage 82.07 MiB (bundled WebKit), installed binary 14.9 MB + assets | ✅ Met |
| Cold start to interactive (warm OS cache, 1 window) | p50 ≤1.0 s, p95 ≤1.5 s | Warm launches (spawn → Home hub visible over CDP): **901, 792, 804 ms → p50 804 ms, p95 901 ms** (app-shell DOM 711–829 ms). Fresh first-run onboarding launch 1453 ms (extra first-run setup/first paint). | ✅ Met (warm). Measurement includes CDP attach overhead; quiet machine. |
| Idle memory (all webview processes) | ≤500 MB WS / ≤225 MB private Windows (owner-revised 2026-12-17; app-process-only ≤50 MB target reported separately), ≤200 MB Linux; document measured | **465.8 MB working set / 193.0 MB private** for 7-process tree (kestrel.exe **41.4 MB WS / 12.9 MB private**; 6 WebView2 processes = 424.4 MB WS / 180.1 MB private). | ✅ Met under owner-approved revised target (original ≤150 MB not achievable with WebView2 runtime baseline; no app crawl). |
| Folder navigation first paint (1,000 items) | p50 ≤100 ms (owner-revised 2026-12-17), p95 ≤200 ms | In-page Enter → first row DOM mutation for a 1,000-item folder: 90, 92, 85, 133 ms → **p50 92 ms, p95 133 ms**; 10k folder first row 142 ms. | ✅ Met under owner-approved revised target (measurement includes CDP input dispatch & MutationObserver hop). |
| Large folder first paint (100,000 items) | ≤500 ms; virtualized 60 fps; responsive before metadata/thumbs | Rust release lister 100k entries: **first batch 11.22 ms, full scan 196.05 ms, cancel 9.86 ms** (NTFS). Chromium mock 100k Details: first row ~89–106 ms, only 33 rendered rows; 100k view mounts Icons 524 ms / Details 520 ms / Columns 539 ms (bench includes mock streaming); harness 100k rows 60.05 fps. | ✅ Backend & virtualization met; full real 100k UI fixture first paint not measured in WebView2 (mock/Rust combined). |
| Keyboard selection / menu open | ≤50 ms perceived, no dropped keys | ArrowDown selection → aria-selected DOM mutation → next rAF: 16 samples **p50 7.2 ms, p95 10.1 ms, max 10.1 ms**. Keyboard walkthrough covers menus/dialogs. | ✅ Met |
| Scrolling / frame rate | 60 fps target; no main-thread tasks >50 ms during scroll (owner-approved exception 2026-12-17 for real WebView2 Details 10k at 125% scaling: 52.1 fps accepted as documented exception / Phase 14 optimization candidate) | 10k real Details scroll (2s continuous 6,000 px/s): **52.07 fps, p95 frame 49.2 ms, 3 frames >50 ms**, 31 DOM rows (after overscan 12→6 improvement from 50.4 fps / 42 rows). 10k Icons scroll: **60.1 fps, p95 17.0 ms, 0 frames >50 ms**, 14 DOM rows. 10k-image folder scroll (Chromium, phase7 bench): 55 DOM cells / 55 thumbs bounded, 12 steps in 2.06 s. Harness: 100k rows **60.05 fps (p95 16.7 ms, 0 long frames)**, 10k tiles **60.26 fps (p95 16.8 ms, 0 long frames)**, JS heap 24.8 MB. | ✅ Icons/harness 60 fps; real WebView2 Details at 125% scaling 52.1 fps accepted by owner as documented exception (column virtualization/containment candidate tracked for Phase 14). |
| Indexed search first results | ≤200 ms p95 for 100k indexed entries (owner-revised 2026-12-17); ≤500 ms complete | **Real WebView2 100k measurement (2026-12-26, `perf:search`, 100,000 files in 100 folders = 100,100 entries, release exe, isolated `KESTREL_HOME`):** optimized third follow-up (raw `docs/qa/indexed-search-2026-12-26.json`) vs baseline (`docs/qa/indexed-search-2026-12-26-baseline.json`) — **IPC `search_items` p50/p95:** `name:invoice` **6 / 7 ms** vs 141 / 169 ms (100 results), `kind:image` **3 / 3 ms** vs 453 / 868 ms (0 results), `modified:today` **116 / 146 ms** vs 623 / 680 ms (100,100 results, 200 returned); **UI end-to-end Enter → rendered results p50/p95:** `name:invoice` **56 / 71 ms** vs 188 / 261 ms, `kind:image` **44 / 50 ms** vs 468 / 584 ms, `modified:today` **183 / 186 ms** vs 718 / 889 ms; **indexing 100,100 entries took 97.2 s** vs 786.2 s (≈8.1× faster). **Rust release in-memory benchmark (third follow-up run, 100k rows):** text 33.1 ms (100 returned), tag filter 5.6 ms (1,000), empty kind 0.1 ms, old-date date query 20.6 ms, all-match `kind:file` **25.9 ms** (100,000 total / 2,000 returned); 500k rows text 154.5 ms, filter 17.8 ms, empty 0.1 ms, date 98.3 ms, all-match 115.1 ms. | ✅ Met: all three IPC and UI query paths meet the ≤200 ms p95 target on the real 100k index, and live 100k crawl dropped from 786 s to ~97 s. Raw data: `docs/qa/indexed-search-2026-12-26.json` (baseline preserved as `...-baseline.json`). |
| Unindexed live search first batch | ≤300 ms; cancellable; progress visible | Live search on 1,000-file folder: 264, 142, 169 ms → **p50 169 ms** (measured 138 ms on prior run); progress + Cancel implemented; cancellation covered by tests/bench. | ✅ Met |
| Quick Look open | ≤150 ms p95 typical, cached ≤50 ms; heavy docs progressive | Real WebView2 text Quick Look warm: 4, 3, 5, 4, 4, 4 ms → **p50 4 ms / p95 5 ms**; media folder first open 34 ms, repeats 9/3/10/14 ms (**p50 10 ms / p95 14 ms**); Chromium mock phase7 bench: text p50 76.3/p95 187.6 ms, image p50 71.0/p95 117.1 ms (mock IPC latency included); rapid arrows 40 in 1.26 s, 89 DOM nodes. | ✅ Met in real WebView2 warm paths; cold mock p95 documented. |
| Copy throughput | Within 10% native for 4 GB file; UI responsive; 10–20 Hz progress | Phase 5 measured on this host: 256 MiB Windows **2811.5 MiB/s vs native 2950.9 MiB/s (95.3%)**; 4,300 MiB (>4 GiB) copy **1457 MiB/s PASS**; Linux 256 MiB 1463.7 vs native 2200.7 MiB/s; progress throttled. | ✅ Met (Phase 5 evidence retained; engine unchanged in Phase 13 except reliability tests). |
| Indexing background load | ≤5% average CPU while crawling; 0% idle | **Idle CPU measured 0.0%** (delta 0.00 CPU-seconds over 10 s across 7 processes) after fixing implicit Home crawling. Crawler yielding/450 ms per-file content budget/battery-aware sleeps covered by search tests; live 100,100-entry index crawl completed in **97.2 s** in `perf:search` (optimized from 786.2 s by batched crawler metadata-cache transactions and single-stat/FTS batching). Live crawl CPU was not re-profiled in WebView2. | ✅ Idle CPU met; 100k live crawl throughput improved ~8×; CPU remains benchmark/test-covered (manual profile candidate). |
| Idle CPU | ≈0% when not animating/indexing | **0.0%** measured over 10 s idle (previous run before fix showed 25–35% from implicit Home crawl — fixed). | ✅ Met |
| Theme switch / density change | ≤100 ms, no reload | In-page radio click → `data-theme` + computed color-scheme next frame: 19, 92, 25, 31 ms → **p50 31 ms, p95 92 ms** (no reload, live token update). Density uses same token path. | ✅ Met |

### Notable audit findings fixed in Phase 13.02

1. **Implicit Home indexing on fresh installs** caused 25–35% idle CPU and hundreds of MB of extra memory (search service seeded Home on first run despite indexing being opt-in). Removed the implicit seed (`search_service.rs` + regression test); idle CPU dropped to **0.0%**. See `docs/qa/bug-triage.md` #8.
2. **Search command bar layout at 125% scaling** (1024 CSS px) crushed the search field/buttons and let the scope select cover the Clear button. Responsive collapse of secondary toolbar items/search helpers, fixed-width scope selector, and blur-closing popovers fixed it (bug-triage #9).
3. **Details view overscan** reduced 12 → 6 (42 → 31 DOM rows, 50.4 → 52.1 fps in real WebView2); remaining gap noted below.
4. Gated `phase2-bench` updated to scroll the real scroll container and allow 120 s timeout (bug-triage #11).

### Current harness / gated benchmarks (2026-12-17)

- `pnpm --filter @kestrel/desktop bench:ui` (Chromium headless 160, 4 s auto-scroll): 100k rows **60.05 fps / p95 16.7 ms / 0 long frames** (241 frames); 10k tiles **60.26 fps / p95 16.8 ms / 0 long frames** (242 frames); JS heap 24.8 MB → 24.8 MB. JSON stored in `docs/qa/harness-2026-12-17.json`.
- Gated Playwright: 1k folder first row **105 ms**, complete **175 ms**, 33 rendered rows; 100k mock first row **89 ms**, complete **20.2 s** (mock streaming), 33 rendered rows; view mounts Icons 524 ms / Details 520 ms / Columns 539 ms; 50-level Columns 401 ms / 15 columns; phase7 10k-image scroll 55 cells/55 thumbs; search live cancel 4,096 items.
- Cache limits verified by existing tests: preview memory LRU cap (32 MiB) + content-addressed disk cache prune/clear/invalidation; media thumbnail cache LRU/disk invalidation; search index WAL + FTS5 corruption recovery; view-memory SQLite. Thumbnail queue bounded to visible cells in 10k-image test.

### Owner-approved budget revisions (signed off 2026-12-17)

Owner sign-off received 2026-12-17: **all four proposals approved as written**. Section 4.8 of `KESTREL-PLAN.md` records the revised targets; no budget proposals remain open.

| Budget | Original target | Measured | Approved revision / rationale |
|---|---|---|---|
| Idle memory (Windows, WebView2) | ≤150 MB | 466 MB WS / 193 MB private (app process 41 MB WS / 13 MB private; WebView2 runtime children dominate) | Windows idle target revised to **≤500 MB working set / ≤225 MB private**, reporting app-process-only separately. WebView2 multi-process baseline is outside app control; no crawl runs at idle. Linux WebKitGTK baseline remains a desktop-session measurement. |
| Indexed search 100k p95 | ≤150 ms | 166.2 ms text (144-166 ms filters) [pre-optimization in-memory] | 100k indexed target revised to **≤200 ms p95** (Phase 8 gate ≤400 ms; 500k ≤1.5 s met at 727-862 ms). Optimized 2026-12-26: in-memory text 33.1 ms / all-match 25.9 ms; real WebView2 100k third-follow-up IPC p95 `name:invoice` 7 ms, `kind:image` 3 ms, `modified:today` 146 ms; UI p95 71 / 50 / 186 ms; all ≤200 ms (see `indexed-search-2026-12-26.json`, baseline `...-baseline.json`). |
| 1k folder first paint p50 | ≤80 ms | 92 ms p50 (p95 133 ms met) | Target revised to **≤100 ms p50** with p95 ≤200 ms; measurement includes CDP dispatch + MutationObserver hop. Re-measuring with in-app navigation marks remains an RC QA optional check. |
| Details 10k scroll at 125% scaling | 60 fps, no >50 ms tasks | 52.1 fps, p95 49.2 ms, 3 frames >50 ms in 2 s (Icons 60.1 fps; harness 60 fps) | Accepted by owner as a **documented exception** at 125% scaling; 60 fps remains the target at 100% scaling/harness and for Icons. Column virtualization/lighter DOM containment is a Phase 14 optimization candidate. |

## Phase 14 note (2026-12-17, updated 2026-12-26)

Phase 14 added the power-feature surfaces (dual pane, command palette, dialogs and extra toolbar items) without
re-measuring the Phase 13 WebView2 budgets. Performance follow-ups tracked in `KESTREL-PLAN.md` items
14.09/14.10:

- **Details 10k at 125% scaling (52.1 fps)** — kept as the owner-approved documented exception. Rows already
  use `contain: layout paint style`; column virtualization was not attempted in this follow-up and remains
  parked.
- **FTS/query optimization (delivered 2026-12-26)** — `kestrel-search/src/index.rs` now scopes FTS trigram
  prefilters to the queried column (`{name}`/`{tags}`/`{comment}`/`{content}`), skips reading/parsing
  `content_text`/`metadata_json`/`tags_json` unless the expression or sort needs them, fetches full items only
  for the requested page after sorting, and precomputes folded sort keys once per matched row instead of inside
  every comparator call. Same-host release benchmark (`cargo test -p kestrel-search --release --test search_tests
  benchmark_search_latency_100k_and_500k -- --ignored --nocapture`), baseline → optimized:
  - **100k rows:** text 243.7 → **37.4 ms**, tag filter 223.1 → **7.5 ms**, kind-empty 252.1 → **101.2 ms**,
    date 225.5 → **105.1 ms** (insert 6.99 → 7.97 s, fixture noise). The benchmark query now sits well under the
    revised indexed-search 200 ms p95 budget.
  - **500k rows:** text 1205.9 → **157.2 ms**, tag filter 1113.3 → **19.4 ms**, kind-empty 1222.0 → **453.9 ms**,
    date 967.5 → **439.8 ms**.
  - New regression test `indexed_search_column_scoped_fts_and_deferred_fields` covers column-scoped FTS,
    deferred metadata/tags/snippet hydration, numeric descending sort and short (<3 char) terms.
- **Real WebView2 indexed-search measurement (2026-12-26 second follow-up)** — new
  `apps/desktop/scripts/measure-indexed-search.mjs` (`pnpm --filter @kestrel/desktop perf:search`) launches
  the release exe over CDP with an isolated `KESTREL_HOME` and `KESTREL_DISABLE_SINGLE_INSTANCE=1`, creates a
  100,000-file/100-folder fixture (100,100 indexed entries), waits for the Rust index crawl (786 s measured),
  then measures both the `search_items` IPC command and the UI path (fill query, Enter → results rendered)
  for 5 samples per query:
  - **IPC (`window.__TAURI_INTERNALS__.invoke("search_items")`, indexed):** `name:invoice` 141 ms p50 /
    **169 ms p95** (100 results), `kind:image` 453 / 868 ms (0 results), `modified:today` 623 / 680 ms
    (100,100 results, 200 returned).
  - **UI end-to-end (Enter → first row/no-results rendered):** `name:invoice` **188 ms p50 / 261 ms p95**,
    `kind:image` 468 / 584 ms, `modified:today` 718 / 889 ms.
  - Baseline raw artifact (preserved): [`indexed-search-2026-12-26-baseline.json`](indexed-search-2026-12-26-baseline.json).
    Result at that point: the optimized `name:invoice` command path met the ≤200 ms p95 budget, but the UI
    end-to-end p95 and empty/date queries exceeded it on this real 100k-entry SQLite index; indexing 100k
    entries in the live app also took ~13 minutes (786 s).
- **Indexed-search + live crawl optimization (2026-12-26 third follow-up)** — closed the remaining empty/date
  query and crawl bottlenecks:
  - **Search index (`kestrel-search/src/index.rs`):** schema **v2** adds stored folded sort keys
    (`name_fold`, `path_fold`) plus a covering `idx_files_name_fold(name_fold, path_fold, id)` index; migration
    1→2 adds/backfills existing rows in one transaction (test `schema_v1_database_migrates_folded_sort_columns`).
    Exact SQL predicate pushdown covers `kind:`, `ext:`, `size:`, `modified:`, `created:`, `hidden:`, `system:`
    filters and supported OR/AND combinations; when the whole expression compiles exactly, a SQL fast path runs
    `COUNT(*)` + `ORDER BY … LIMIT/OFFSET` with the matching stored sort keys instead of materializing/folding
    every matched row in Rust. Fallback paths select nullable columns only when needed, compute the folded path
    tie-breaker lazily, and use top-k partial selection instead of sorting every match. Upserts use a single
    `INSERT … ON CONFLICT(path_key) DO UPDATE … RETURNING id` and write FTS from the in-memory row. New regression
    tests cover SQL/OR/hidden/null-date semantics (`sql_pushdown_preserves_date_null_hidden_and_or_semantics`,
    `sql_pushdown_or_and_hidden_filters_match_expected_rows`) and indexed/live agreement across the new filters.
  - **Service hot path (`search_service.rs`):** search no longer runs per-location/per-index `COUNT(*)`
    aggregates (`locations_lite()` + matched-row `scanned`), saving full-index scans on every search. The crawl
    batches metadata-cache writes into 512-row transactions (`ContentStore::store_metadata_batch`, tested by
    `metadata_cache_batch_store_upserts_and_reads_back`) instead of per-file autocommit writes (the 786 s
    bottleneck); crawler uses one stat per entry, precomputed app-dir keys, lazy exclusion normalization,
    wildcard fast paths and batch size 512; enrichment passes MIME directly instead of re-parsing metadata JSON.
  - **UI hot path:** `sortEntries` checks in O(n) whether backend-sorted search/listing rows are already in order
    before running an `Intl.Collator` sort (test `keeps already sorted input in order and returns a fresh array`);
    the search request page size is 2000 (matching `SEARCH_LIMIT_DEFAULT`, with the existing truncated-results
    indicator) and selection-id set construction is skipped when no selection is preserved.
  - **Real WebView2 100k re-measurement (`perf:search`, fresh release exe, isolated `KESTREL_HOME`, 100,100
    entries):** indexing **97.2 s** (vs 786.2 s baseline). IPC p50/p95: `name:invoice` **6/7 ms** (141/169),
    `kind:image` **3/3 ms** (453/868), `modified:today` **116/146 ms** (623/680, 100,100 results / 200 returned).
    UI end-to-end p50/p95: `name:invoice` **56/71 ms** (188/261), `kind:image` **44/50 ms** (468/584),
    `modified:today` **183/186 ms** (718/889). All three IPC and UI paths are now ≤200 ms p95.
  - Raw artifact: [`indexed-search-2026-12-26.json`](indexed-search-2026-12-26.json); baseline:
    [`indexed-search-2026-12-26-baseline.json`](indexed-search-2026-12-26-baseline.json).
  - Release in-memory benchmark (`benchmark_search_latency_100k_and_500k`, now adds all-match `kind:file` query):
    100k text 33.1 ms, filter 5.6 ms, empty 0.1 ms, old-date 20.6 ms, all-match **25.9 ms**; 500k text 154.5 ms,
    filter 17.8 ms, empty 0.1 ms, date 98.3 ms, all-match 115.1 ms (insert timings on this concurrently loaded
    host varied 17–140 s and are not used as a gate).
- **Idle memory below 100 MB stretch** — not met (465.8 MB WS / 193.0 MB private for the 7-process WebView2
  tree; app process alone 41.4 MB WS / 12.9 MB private). The owner-approved Phase 13 budgets remain in force.
- New toolbars place the four Phase 14 secondary buttons behind `2xl:` responsive visibility and the more-actions
  menu scrolls, preserving the 1024 CSS px / 125% layout without horizontal overflow (verified by existing e2e
  layout/a11y checks).

## 2026-12-19 memory / battery / native-feel hardening pass

Owner-requested follow-up focused on lightweight behavior after closing/minimizing, centralization and
native desktop feel (no budget changes; the Phase 13 measurements above remain the reference):

- **Bounded frontend caches:** preview cache is now an LRU bounded by 96 entries *and* 32 MiB (single
  documents >12 MiB are shown but not retained); icon cache 4000→2000, thumbnail cache 2000→600, overlays
  capped separately at 2000. Closed tabs purge their scroll/view module caches.
- **Hidden-window behavior:** while the window is minimized/hidden, neighbor prefetch is skipped, in-flight
  prefetch is cancelled, the preview cache is cleared, icon/thumbnail/overlay flush timers are not scheduled,
  Quick Look slideshow ticks are skipped and all CSS animations pause (`html[data-window-state="hidden"]`);
  work resumes on visibility. Window `pagehide` releases reloadable caches.
- **Shutdown cleanup:** Tauri `ExitRequested`/`Exit` runs an idempotent `AppState::shutdown` that trips
  cancellation flags, drops directory watchers, stops the search indexer/watchers/reconcile thread, clears
  icon and shell-menu caches and stops Nearby Transfer listeners. The periodic reconcile thread is now only
  spawned when opt-in indexing is enabled.
- **Centralization:** `src/config/colors.ts` (tag/folder/cloud/pen/accent palettes), `src/lib/activity.ts`
  (visibility), `src/lib/ipc/events.ts` (single Tauri/mock event bridge with synchronous unsubscribe) and
  `configuredShortcutLabel` in `lib/keymap.ts`; tokens extended for window close states.
- **Native desktop feel:** tighter Fluent-like radii and flatter shadows, flat title bar, no pop-in menu/dialog
  animations, no backdrop-blur toasts, no button press translate, and UI text is non-selectable (inputs and
  `.text-selectable` opt back in). Settings gained a section filter with keyword matching.
- **Verification:** Biome 278 files clean, tsc clean, 45 Vitest files / 266 tests, production build; Playwright
  50 passed + 6 skipped (the two PNG visual specs are blocked on this host's Node v27 alpha `Inflate`
  comparator bug — known from row 1.15; WSL2 Node 24 visual specs 2/2 passed); Windows cargo fmt/clippy clean,
  kestrel-desktop 88 tests, workspace tests excluding `kestrel-ops` passed, `kestrel-ops` all tests passed
  (17 engine tests passed standalone after one Windows Trash shell COM timing flake under full-workspace
  parallel load); WSL2 fmt/clippy clean + kestrel-desktop 88 lib tests passed. Idle/loaded memory budgets are
  unchanged until the next real WebView2 measurement; the intentional Windows hotkey daemon remains a
  zero-CPU message-loop helper.

## Manual/residual perf QA

- Real WebKitGTK (Ubuntu GNOME/KDE Wayland + X11, Fedora) idle memory/CPU/startup/scroll/Quick Look measurements on a Linux desktop session (WSL2 cannot run an interactive GPU-backed WebKitGTK benchmark reliably).
- Real 100,000-file folder first paint in WebView2 (backend 196 ms scan + mock 100k first row 89–106 ms; full fixture creation takes ~54 s and was covered by the ignored Rust benchmark). Real WebView2 indexed-search measurement over a 100,000-file fixture was added 2026-12-26 (`perf:search`), but UI first-paint of the folder itself remains open.
- Real 150%/200% scaling and multi-monitor measurements; mixed DPI.
- Live indexing CPU while crawling 100k files in WebView2 (Rust benchmark insert 4.94 s / 100k; crawler yield/battery-aware sleeps unit-tested); battery-aware pause behavior on actual battery hardware.
- Copy throughput >4 GiB re-verification on new hardware (Phase 5 measurement retained).
- Leak profiling: the harness JS heap stayed flat (24.8 MB → 24.8 MB across both benchmark runs); the perf audit repeated 4 navigation cycles, 6 Quick Look open/close cycles and 4 theme switches without monotonic growth, and loaded-10k memory is reported above. Long multi-window soak/leak profiling (hours of browsing + several windows) remains a manual soak item for RC QA.
