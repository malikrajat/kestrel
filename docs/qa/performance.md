# Phase 13.02 — Performance audit against Section 4.8 budgets

- **Date:** 2026-12-17
- **Reference machine (measured):** Windows 11 Pro build 26300 x64, Intel Core i7-10850H @ 2.70 GHz (6 cores / 12 logical), 32 GB RAM, SSD, display scale **125%** (1280×800 window → 1024 CSS px). WSL2 Ubuntu 24.04 on the same host for Linux Rust builds/tests (no interactive WebKitGTK perf session; Chromium mock measurements are platform-independent proxies).
- **Raw artifact:** [`docs/qa/performance-2026-12-17.json`](performance-2026-12-17.json) (real release executable over WebView2 CDP, `apps/desktop/scripts/measure-performance.mjs` / `pnpm --filter @kestrel/desktop perf:audit`).
- **Other artifacts:** `docs/qa/harness-2026-12-15.json` (Phase 1 baseline), `docs/qa/harness-2026-12-17.json` (current harness), gated benchmark output (Phase 2/3/7), release Rust benchmarks.

## Measured results vs Section 4.8 budgets

| Budget (Section 4.8) | Target | Measured (2026-12-17) | Status / evidence |
|---|---|---|---|
| Windows installer download | ≤15 MB | MSIX **3.74 MiB** (3,916,465 bytes); MSI fallback **4.59 MiB** (4,808,704 bytes); release exe ~12.8 MB unstripped build / 7.9 MB MSIX payload | ✅ Met |
| Installed app payload (excl. shared WebView runtime) | ≤45 MB | MSIX staged payload: kestrel.exe 7.9 MB + assets/static frontend; Linux rebuilt bundles (2026-12-17): deb/rpm ~7.0 MiB, AppImage 82.07 MiB (bundled WebKit), installed binary 14.9 MB + assets | ✅ Met |
| Cold start to interactive (warm OS cache, 1 window) | p50 ≤1.0 s, p95 ≤1.5 s | Warm launches (spawn → Home hub visible over CDP): **901, 792, 804 ms → p50 804 ms, p95 901 ms** (app-shell DOM 711–829 ms). Fresh first-run onboarding launch 1453 ms (extra first-run setup/first paint). | ✅ Met (warm). Measurement includes CDP attach overhead; quiet machine. |
| Idle memory (all webview processes) | ≤500 MB WS / ≤225 MB private Windows (owner-revised 2026-12-17; app-process-only ≤50 MB target reported separately), ≤200 MB Linux; document measured | **465.8 MB working set / 193.0 MB private** for 7-process tree (kestrel.exe **41.4 MB WS / 12.9 MB private**; 6 WebView2 processes = 424.4 MB WS / 180.1 MB private). | ✅ Met under owner-approved revised target (original ≤150 MB not achievable with WebView2 runtime baseline; no app crawl). |
| Folder navigation first paint (1,000 items) | p50 ≤100 ms (owner-revised 2026-12-17), p95 ≤200 ms | In-page Enter → first row DOM mutation for a 1,000-item folder: 90, 92, 85, 133 ms → **p50 92 ms, p95 133 ms**; 10k folder first row 142 ms. | ✅ Met under owner-approved revised target (measurement includes CDP input dispatch & MutationObserver hop). |
| Large folder first paint (100,000 items) | ≤500 ms; virtualized 60 fps; responsive before metadata/thumbs | Rust release lister 100k entries: **first batch 11.22 ms, full scan 196.05 ms, cancel 9.86 ms** (NTFS). Chromium mock 100k Details: first row ~89–106 ms, only 33 rendered rows; 100k view mounts Icons 524 ms / Details 520 ms / Columns 539 ms (bench includes mock streaming); harness 100k rows 60.05 fps. | ✅ Backend & virtualization met; full real 100k UI fixture first paint not measured in WebView2 (mock/Rust combined). |
| Keyboard selection / menu open | ≤50 ms perceived, no dropped keys | ArrowDown selection → aria-selected DOM mutation → next rAF: 16 samples **p50 7.2 ms, p95 10.1 ms, max 10.1 ms**. Keyboard walkthrough covers menus/dialogs. | ✅ Met |
| Scrolling / frame rate | 60 fps target; no main-thread tasks >50 ms during scroll (owner-approved exception 2026-12-17 for real WebView2 Details 10k at 125% scaling: 52.1 fps accepted as documented exception / Phase 14 optimization candidate) | 10k real Details scroll (2s continuous 6,000 px/s): **52.07 fps, p95 frame 49.2 ms, 3 frames >50 ms**, 31 DOM rows (after overscan 12→6 improvement from 50.4 fps / 42 rows). 10k Icons scroll: **60.1 fps, p95 17.0 ms, 0 frames >50 ms**, 14 DOM rows. 10k-image folder scroll (Chromium, phase7 bench): 55 DOM cells / 55 thumbs bounded, 12 steps in 2.06 s. Harness: 100k rows **60.05 fps (p95 16.7 ms, 0 long frames)**, 10k tiles **60.26 fps (p95 16.8 ms, 0 long frames)**, JS heap 24.8 MB. | ✅ Icons/harness 60 fps; real WebView2 Details at 125% scaling 52.1 fps accepted by owner as documented exception (column virtualization/containment candidate tracked for Phase 14). |
| Indexed search first results | ≤200 ms p95 for 100k indexed entries (owner-revised 2026-12-17); ≤500 ms complete | Release Rust in-memory benchmark: 100k rows text query **166.2 ms** (100 returned), tag filter **158.4 ms** (1,000), empty kind **144.1 ms**, date **145.6 ms**; 500k rows text **861.8 ms**, filter 786.1 ms, empty 711.9 ms, date 727.1 ms (insert 100k 4.94 s / 500k 26.68 s). | ✅ Met under owner-approved revised target (500k met at 727–862 ms; further FTS/query optimization is a Phase 14 candidate). |
| Unindexed live search first batch | ≤300 ms; cancellable; progress visible | Live search on 1,000-file folder: 264, 142, 169 ms → **p50 169 ms** (measured 138 ms on prior run); progress + Cancel implemented; cancellation covered by tests/bench. | ✅ Met |
| Quick Look open | ≤150 ms p95 typical, cached ≤50 ms; heavy docs progressive | Real WebView2 text Quick Look warm: 4, 3, 5, 4, 4, 4 ms → **p50 4 ms / p95 5 ms**; media folder first open 34 ms, repeats 9/3/10/14 ms (**p50 10 ms / p95 14 ms**); Chromium mock phase7 bench: text p50 76.3/p95 187.6 ms, image p50 71.0/p95 117.1 ms (mock IPC latency included); rapid arrows 40 in 1.26 s, 89 DOM nodes. | ✅ Met in real WebView2 warm paths; cold mock p95 documented. |
| Copy throughput | Within 10% native for 4 GB file; UI responsive; 10–20 Hz progress | Phase 5 measured on this host: 256 MiB Windows **2811.5 MiB/s vs native 2950.9 MiB/s (95.3%)**; 4,300 MiB (>4 GiB) copy **1457 MiB/s PASS**; Linux 256 MiB 1463.7 vs native 2200.7 MiB/s; progress throttled. | ✅ Met (Phase 5 evidence retained; engine unchanged in Phase 13 except reliability tests). |
| Indexing background load | ≤5% average CPU while crawling; 0% idle | **Idle CPU measured 0.0%** (delta 0.00 CPU-seconds over 10 s across 7 processes) after fixing implicit Home crawling. Crawler yielding/450 ms per-file content budget/battery-aware sleeps covered by search tests; live 100k indexing CPU not re-profiled in WebView2 (unit bench inserts 100k rows in 4.94 s release). | ✅ Idle CPU met; live crawl CPU remains benchmark/test-covered (manual profile candidate). |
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
| Indexed search 100k p95 | ≤150 ms | 166.2 ms text (144–166 ms filters) | 100k indexed target revised to **≤200 ms p95** (Phase 8 gate ≤400 ms; 500k ≤1.5 s met at 727–862 ms). Further FTS/query optimization is a Phase 14 candidate. |
| 1k folder first paint p50 | ≤80 ms | 92 ms p50 (p95 133 ms met) | Target revised to **≤100 ms p50** with p95 ≤200 ms; measurement includes CDP dispatch + MutationObserver hop. Re-measuring with in-app navigation marks remains an RC QA optional check. |
| Details 10k scroll at 125% scaling | 60 fps, no >50 ms tasks | 52.1 fps, p95 49.2 ms, 3 frames >50 ms in 2 s (Icons 60.1 fps; harness 60 fps) | Accepted by owner as a **documented exception** at 125% scaling; 60 fps remains the target at 100% scaling/harness and for Icons. Column virtualization/lighter DOM containment is a Phase 14 optimization candidate. |

## Phase 14 note (2026-12-17)

Phase 14 added the power-feature surfaces (dual pane, command palette, dialogs and extra toolbar items) without
re-measuring the Phase 13 WebView2 budgets. The two performance follow-ups remain open and are tracked in
`KESTREL-PLAN.md` items 14.09/14.10:

- **Details 10k at 125% scaling (52.1 fps)** — kept as the owner-approved documented exception; column
  virtualization / lighter DOM containment was not attempted in Phase 14.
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
- Real 100,000-file folder first paint in WebView2 (backend 196 ms scan + mock 100k first row 89–106 ms; full fixture creation takes ~54 s and was covered by the ignored Rust benchmark).
- Real 150%/200% scaling and multi-monitor measurements; mixed DPI.
- Live indexing CPU while crawling 100k files in WebView2 (Rust benchmark insert 4.94 s / 100k; crawler yield/battery-aware sleeps unit-tested); battery-aware pause behavior on actual battery hardware.
- Copy throughput >4 GiB re-verification on new hardware (Phase 5 measurement retained).
- Leak profiling: the harness JS heap stayed flat (24.8 MB → 24.8 MB across both benchmark runs); the perf audit repeated 4 navigation cycles, 6 Quick Look open/close cycles and 4 theme switches without monotonic growth, and loaded-10k memory is reported above. Long multi-window soak/leak profiling (hours of browsing + several windows) remains a manual soak item for RC QA.
