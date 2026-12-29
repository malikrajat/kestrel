# Phase 14 verification — Post-1.0 power features (parking lot)

- **Date:** 2026-12-17 (2026-12-26 follow-ups: plugin UI wiring, folder sync apply, per-folder preset binding, WSL management, Flatpak build, destination picker pins, docs/tests, and third follow-up indexed-search + 100k crawl optimization)
- **Scope:** `KESTREL-PLAN.md` Phase 14 items **14.01–14.10** (optional post-1.0 features; not a v1.0 gate).
  Items 14.01–14.08 and 14.10 are delivered locally; **14.09 remains unchecked/partial** (Flatpak now built,
  bundled, installed and launch-checked locally on WSL2; Snap is still a metadata-validated template only;
  ARM64 guidance without hardware verification; translations deferred under D-17; memory stretch goal not
  met; indexed-search + 100k crawl follow-up now resolved). 13.05/13.09/13.11 remain pending owner/external
  items and are unchanged by Phase 14.
- **Windows host:** Windows 11 Pro build 26300 x64 (Intel i7-10850H, 32 GB RAM, SSD, 125% display scale →
  1024 CSS px at 1280×800), same reference host as Phase 13.
- **Linux verification host:** WSL2 Ubuntu 24.04 (`/home/rajat_malik/kestrel-linux`, rustc/cargo 1.100.1, Node
  24.24.0, pnpm 11.5.1).
- **Supporting docs:** [`../plugins.md`](../plugins.md), [`../adr/ADR-011-phase14.md`](../adr/ADR-011-phase14.md),
  [`../release/build.md`](../release/build.md), [`performance.md`](performance.md),
  [`../../packaging/`](../../packaging/), sample plugins in [`../../plugins/samples/`](../../plugins/samples/).
- **Repository state:** post-1.7.0 changes left uncommitted/untracked in the working tree per `AGENTS.md`; history through 1.7.0 is on `origin/main`; no tags or pushes were created by this session.

## Item evidence

| Item | Status | Evidence |
|---|---|---|
| **14.01** Dual pane / split view | ✅ Delivered | Browser store (`stores/browser.ts`) adds pane assignment per tab, per-pane active tab, horizontal/vertical orientation, clamped integer split ratio, linked navigation, pinned-state-aware close/adopt/reorder, `copyMoveToOtherPane`, and session serialization (`WindowSession`/`TabSession` in `browser_data.rs` + TS). `BrowserWorkspace.tsx` renders two independent pane surfaces with focus regions, responsive minimum widths and a keyboard-resizable ARIA separator; `TitleBar.tsx` shows pane tab strips. Shortcuts: `Ctrl+Shift+D` split toggle, `Ctrl+Shift+Left/Right` pane switch, `F5` copy / `F6` move to other pane (rebindable), `Ctrl+R` refresh. Existing drag/drop, sidebar/tree, command bar and context menus work inside each pane. Evidence: `Phase14.test.tsx` test 1 (independent navigation, linked navigation, copy to other pane, pinned tabs, session fields); `e2e/phase14.spec.ts` scenario 1 (split, secondary pane navigation, pane focus, close split); keymap unit tests. |
| **14.02** Command palette | ✅ Delivered | `SearchCommandPalette.tsx` opens with `Ctrl+Shift+P` / `Ctrl+K`; `lib/palette.ts` fuzzy-scores commands, Settings sections, recent folders, Smart Folders, tags, bookmarks, workspaces, custom actions and `Go to path` (paths, `shell:` aliases, allowlisted env vars); shows shortcuts and categories; persists up to 8 recent commands; fully keyboard-driven combobox/listbox (`aria-activedescendant`) with `registerPaletteCommand` registry seam. Evidence: `lib/phase14.test.ts` fuzzy/registry/recent tests; `Phase14.test.tsx` test 2 (commands, settings section, `shell:Downloads`, recents); e2e scenario 1 (open/search/run/recent). |
| **14.03** Batch rename | ✅ Delivered | Tauri-free `crates/kestrel-power/src/batch_rename.rs`: pure plan preview + execution; plain/regex find-replace with capture groups; template tokens `{original}`, `{name}`, `{ext}`, `{date}`, `{yyyy}`, `{mm}`, `{dd}`, `{n}`, `{nn}`, `{nnn}`, `{nnnn}`; case modes; extension inclusion; start/step numbering; Windows reserved-name/character validation; duplicate/conflict/pre-existing detection; two-phase execution and undo record. Frontend `BatchRenameDialog.tsx` shows live preview/status/conflicts, executes and undoes; context menu + shortcut `Ctrl+Shift+F2`. Evidence: 3 Rust unit tests in `batch_rename.rs`; `Phase14.test.tsx` test 3; e2e scenario 1 (replace, rename 1 item, undo); mock parity. |
| **14.04** Advanced Quick Actions | ✅ Delivered | Tauri-free `advanced_quick_actions.rs` (pure-Rust crop/resize/rotate/format conversion/quality + canvas markup save via PNG data; native PCM WAV trim; optional `ffmpeg` trim/convert with stream-copy vs re-encode, quality, clear missing-ffmpeg error; `KESTREL_FFMPEG` override) and `pdf_ops.rs` (pure-Rust page count, merge, split ranges, extract pages, text watermark + page numbers; encrypted/oversize rejection; valid rebuilt page tree/xref). All writes atomic with Save a Copy (conflict-safe name) / Replace and exact-byte undo. Frontend `AdvancedQuickActionsDialog.tsx` exposes image/PDF/media panels with inline ffmpeg status, source/range/XSS-safe text inputs; create-PDF-from-images already shipped in 12.05 reuses the same undo path. Evidence: 3 Rust tests in `advanced_quick_actions.rs` + 2 in `pdf_ops.rs`; `Phase14.test.tsx` test 5 (image transform/markup/undo, PDF extract/mark, media trim/convert + missing ffmpeg alert); e2e scenario 1 (image rotate/resize/save markup/undo). |
| **14.05** Power tools | ? Delivered (2026-12-26: folder sync apply + undo) | `PowerToolsDialog.tsx` + Tauri-free engines: duplicate finder (size buckets + SHA-256, hardlink/symlink awareness), checksum generator/verifier (CRC32 + SHA-256, manifest write/verify), folder compare + two-way sync preview and **apply** (2026-12-26: `apply_folder_sync` supports suggested/left-to-right/right-to-left, conflict-safe atomic writes, overwrite backups, exact Undo), disk usage treemap data, bulk metadata/tag editor, file split/join (natural order, checksum verify, optional delete-parts undo restores output and parts), secure delete with overwrite/rename/unlink, confirm gate and explicit no-SSD-guarantee disclaimer, and Copy to…/Move to… destination picker delegating to the operations engine with persistable pinned destinations and recent destinations (`extras.pinnedDestinations`/`extras.recentDestinations`, pin/unpin + remove controls; delivered 2026-12-26). Evidence: 14 Rust unit tests across `duplicates`, `checksums`, `folder_compare`, `disk_usage`, `file_split`, `secure_delete`, `undo_store` (plus 11 in advanced Quick Actions/PDF/batch rename/plugins); `Phase14.test.tsx` test 4 (all tabs incl. manifest write, split/join/undo, secure delete, bulk metadata); e2e scenario 1 (duplicates, checksum mismatch, compare, disk treemap, split, secure disclaimer); copy-to dialog test 5 (pinned/recent destination picker assertions). |
| **14.06** Extension / plugin API | ? Delivered (manager + main-UI wiring 2026-12-26) | Tauri-free `plugins.rs`: API v1 manifests under `<config>/plugins/<id>/plugin.json`, strict id/entry/args/extensions validation, entry confinement (canonical path must stay inside plugin folder), six runtimes (`node`, `python`, `pwsh`, `sh`, `executable`) launched out-of-process with argv arrays (no shell), closed stdin, 15 s default timeout (100 ms–120 s clamp), 64 KiB stdout/stderr caps, max 256 items, exported `KESTREL_PLUGIN_*` env, validated advisory permission list (`filesystem:read`, `filesystem:write`, `process:spawn`, `network`, `clipboard`). Actions, preview/column/archive providers runnable through typed commands + mock; sample plugins `sample.hello` and `sample.notes-preview` embedded via `samples.json`; Settings → Plugins manager installs samples, lists valid/error state + permissions, toggles, removes, runs actions and tests preview/column/archive providers; `docs/plugins.md` documents API, security model, versioning and samples. **2026-12-26 update:** enabled plugin actions are wired into item context menus and Quick Look actions (confirmation dialog), preview providers render in Quick Look/Preview, column providers render as Details columns, and archive providers render in Quick Look/Preview + a context-menu archive browser dialog. Remaining limitation: permissions remain advisory/no OS sandbox. Evidence: Rust plugin tests (manifest validation/escape/unknown permissions/duplicate ids, sample install + action/column/archive/preview provider execution, timeout); `Phase14.test.tsx` tests 6 & 7 (install samples, permissions shown, action output, preview provider, manager API logs; context-menu action with confirmation, Quick Look preview provider, Details column provider, archive browser dialog); e2e scenario 2. |
| **14.07** Deferred providers and integrations | ✅ Delivered (external-tool/device live runs documented manual) | Shared DTO/parsers in `kestrel-core::phase14`; Windows `kestrel-platform-win::phase14` parses `%APPDATA%\Microsoft\Windows\Libraries\*.library-ms`, enumerates non-filesystem shell namespace items via PowerShell `Shell.Application` namespace 17 (open via `explorer.exe` fallback), adds WSL distro set-default/terminate/launch plus create/install, import, export and confirmed unregister management (2026-12-26), and an optional Windows Search `SYSTEMINDEX` connector; Linux `kestrel-platform-linux::phase14` discovers GVFS MTP/gphoto mounts under `$XDG_RUNTIME_DIR/gvfs` (open via `xdg-open`), exposes Tracker 3 / Recoll CLI connectors with availability/errors, and accepts `nfs://` network paths alongside existing GVFS schemes. Providers Settings panel shows Libraries, portable devices, connector availability/search and WSL section; This PC hub shows Libraries + portable devices; network dialog accepts `sftp://`/`nfs://`/WebDAV placeholders. Cloud OAuth adapters intentionally omitted per D-06. **Caveat:** live physical MTP device, real Tracker/Recoll/Windows Search index and mutating WSL commands were not executed on this host (mock/e2e + availability/error paths + pure parser tests only); Windows Search/PowerShell bridge requires an interactive Windows user session. Evidence: platform/admin parser tests (core + platform crates), `Phase14.test.tsx` test 6 (libraries, mock portable device, index search mock, `sftp://` dialog, hubs), e2e scenario 2. |
| **14.08** UX extras | ✅ Delivered (with noted scope limits) | Workspaces (save/open/delete tab snapshots in `extras.workspaces`, palette entries), pinned tabs (session field, icon, cannot close while pinned), clickable `~` home breadcrumb + `shell:` alias/env variable expansion in address bar and backend `resolve_path_input` (allowlisted variables only), enriched editable address suggestions (aliases/env/bookmarks), folder color/icon glyph/label palette persisted via metadata customization, icon themes (`system`/`colorful`/`monochrome` → `data-icon-theme` CSS grayscale/stroke/saturation treatment), keybinding editor GUI (validate/record/type/reset, override resolution ahead of presets incl. new actions), extra toolbar customizer IDs, sidebar bookmarks (add/remove, palette entries), and named view presets saved/applied from View Options/Extras, plus existing per-folder view memory. **Limits:** icon themes are visual CSS treatments, not installable icon packs; view presets are named presets with per-folder default binding added 2026-12-26 (View Options selector + Extras "Use for this folder"; manual view changes clear the binding). Evidence: `Phase14.test.tsx` tests 1, 3, 5, 6, 8 (session, shell/env suggestions, folder appearance, keybinding validation/reset, icon theme attr, workspace/view preset, library bookmark, per-folder preset binding); e2e scenarios 1 & 2; `lib/phase14.test.ts`. |
| **14.09** Platform extras | 🟡 Partial — left unchecked | Delivered: Flatpak manifest template (`packaging/flatpak/app.kestrel.desktop.yml` + desktop/metainfo/icon install), Snap template (`packaging/snap/snapcraft.yaml` + `gui/kestrel.desktop`/`gui/kestrel.png`), ARM64 build guidance + `scripts/build-msix.mjs --arch arm64` target-directory/`--target` support, `docs/release/build.md` sections, performance follow-up note in `docs/qa/performance.md`. **Initial state / not done before the 2026-12-26 follow-ups:** Flatpak/Snap were syntax-YAML-parsed only - `flatpak-builder`/`snapcraft` were unavailable, so initially there was no flatpak/snap build, AppStream validation for the Flatpak metainfo, install or launch test; no ARM64 hardware/build was executed; Windows 11 future shell integration updates were not needed/changed; Linux desktop polish is inherited from Phase 13; additional languages/translations remain deferred under D-17 (English-only); memory-below-100 MB stretch goal is not met (466 MB WS / 193 MB private measured Phase 13). **2026-12-26 follow-up (still unchecked):** FTS/query optimization delivered (column-scoped trigram prefilter, deferred content/metadata/tags, precomputed sort keys, page re-query; release benchmark 100k text 243.7→37.4 ms, tag filter 223.1→7.5 ms, 500k 1205.9→157.2 ms / 1113.3→19.4 ms); ARM64 core-crate compile checks pass (10 Windows-ARM64 / 8 Linux-ARM64 crates) and CI repeats them; Flatpak/Snap metadata fixed and validated (`yaml.safe_load`, `appstreamcli validate --no-net`, `desktop-file-validate`, `pnpm verify:packaging` 34 checks). Still not done: Snap build/install/launch/store publishing (`snapcraft` unavailable, `snapd` inactive in WSL), Flathub/store publishing and interactive strict-sandbox QA for the built Flatpak (portals/polkit/removable/GVFS/host shell verbs), ARM64 hardware/bundle verification/promotion, translations (D-17), memory-below-100 MB stretch, Details 10k column virtualization. **2026-12-26 second follow-up:** Flatpak built for real — manifest moved to `org.gnome.Platform`/`org.gnome.Sdk` 50 (Freedesktop 25.08) with `rust-stable` + `node22` extensions, `NPM_CONFIG_PREFIX=/app` and source `skip` list; `flatpak-builder` 1.4.2 built/exported `app.kestrel.desktop` (19,047,584 B binary, installed app 36.9 MB), `flatpak build-bundle` produced `Kestrel_1.7.0_x86_64.flatpak` (9,834,152 B, SHA-256 `141629807fd80d2987befb3ff51984fb47a896eecd411f113c61a21d68fc7aa0`), bundle installed and launched under WSLg (`Kestrel shell ready`, exit 124 after 20 s timeout), built metainfo passes `appstreamcli validate --no-net` and desktop validation reports the FileManager hint only. Real WebView2 100k indexed-search measurement recorded in `docs/qa/indexed-search-2026-12-26.json` (see `performance.md`). |
| **14.10** Parking lot for new ideas | ✅ Delivered | New dated ideas added to `KESTREL-PLAN.md` item 14.10 with date/source (2026-12-17, Phase 13/14 findings): wire plugin providers/actions into main UI surfaces; per-folder default view preset binding; folder compare two-way sync apply; installable icon packs; ARM64 promotion/build matrix; additional languages; Details 10k column virtualization/DOM containment; FTS query optimization; two-way WSL distro management (create/import/export); cloud OAuth adapters. |

## Automated verification runs (final, 2026-12-17)

### Frontend

- `pnpm exec biome check .` → **clean, 260 files**.
- `pnpm --filter @kestrel/desktop typecheck` (`tsc --noEmit`) → **clean**.
- `pnpm --filter @kestrel/desktop test` (Vitest) → **40 files / 242 tests passed** (includes new
  `src/lib/phase14.test.ts` keybinding/palette tests, `src/components/browser/Phase14.test.tsx` 6 integration
  tests, and i18n catalog checks for the new keys).
- `pnpm --filter @kestrel/desktop build` → **production build succeeded**.
- `pnpm --filter @kestrel/desktop test:e2e` → **53 passed, 6 skipped** (gated benchmark specs skipped as
  before; includes new `e2e/phase14.spec.ts` 2 scenarios and the existing accessibility, visual, feature and
  release-readiness suites; no snapshot updates were needed).

### Rust — Windows 11 x64

- `cargo fmt --all -- --check` → clean.
- `cargo clippy --workspace --all-targets -- -D warnings` → **clean**.
- `cargo test --workspace` → **354 passed, 0 failed, 2 ignored** (previous Phase 13 total was 325; new
  `kestrel-power` 24 tests + `kestrel-core` phase14 helpers + desktop additions: core 67, platform-win 35,
  power 24, desktop 75, preview 28, archive 19, fs-local 17 (+1 ignored), metadata 14, ops 18 + 6 + 17 + 3,
  platform-linux 3, search 13 + 6 (+1 ignored), transfer 9).

### Rust — Linux (WSL2 Ubuntu 24.04)

- Source synced to `/home/rajat_malik/kestrel-linux` (excluding build/node_modules dirs) with `rsync`.
- `cargo fmt --all -- --check` → clean.
- `cargo clippy --workspace --all-targets -- -D warnings` → **clean** after fixing Linux-only findings:
  `mod phase11` in `kestrel-platform-win` is now gated with `#[cfg(windows)]` (it had been compiled on Linux
  and referenced the Windows-only `windows` crate), `ExternalIndexItem` is fully qualified in the Linux
  provider code, and the `file://` prefix handling uses `strip_prefix` (clippy `manual_strip`).
- `cargo test --workspace` → **368 passed, 0 failed, 2 ignored** (previous Phase 13 total was 339):
  archive 20, core 69, fs-local 20 (+1 ignored), metadata 14, ops 18 + archive_engine 7 + engine 17 +
  reliability 3, platform-linux 44, power 25, preview 28, search 13 + 6 (+1 ignored), transfer 9, desktop 75.
- Fixed `folder_compare::tests::compares_identical_modified_and_one_sided_entries` to set explicit mtimes so
  the suggested copy direction is deterministic on filesystems with coarse timestamp resolution (it failed on
  ext4 because two writes landed in the same millisecond).

### Scripts / packaging syntax

- `node --check scripts/build-msix.mjs` → pass.
- `python -c "yaml.safe_load(...)"` for `packaging/flatpak/app.kestrel.desktop.yml` and
  `packaging/snap/snapcraft.yaml` → **YAML_OK**.
- Not run (tools/hardware unavailable): real Snap build/install/launch, Windows ARM64 bundle build/MSIX pack
  (x64 MSVC build tools lack the ARM64 linker), Flathub/store publishing and interactive strict-sandbox QA
  for the built Flatpak; Release build + real Tauri app smoke for Phase 14 commands (mock/Playwright + Rust
  tests cover the logic).

## Residual / manual QA and known limitations

- **Plugins:** main-UI integration added 2026-12-26 (context-menu/Quick Look actions with confirmation, Quick
  Look/Preview preview providers, Details column providers, archive provider browser/preview). Permission list
  remains advisory; plugins run out-of-process as the current user with no OS sandbox. Live sample execution
  was verified via Vitest/mock UI (Rust tests also run the bundled Node samples when `node` is on PATH).
- **External providers:** real MTP/portable device enumeration (Windows PowerShell bridge needs an interactive
  desktop session), GVFS MTP mounts, live Tracker/Recoll/Windows Search index queries, and WSL distro
  management commands (set-default/terminate/launch/create/import/export/unregister) require manual verification on
  machines with a real WSL/desktop session and appropriate permissions; destructive mutations were not executed here.
- **Media:** ffmpeg-dependent trim/convert (non-WAV formats) needs ffmpeg on PATH or `KESTREL_FFMPEG`; only
  native PCM WAV trim is fully self-contained. Format/codec support is ffmpeg-dependent.
- **Secure delete:** best-effort overwrite only; UI and result text include the explicit SSD/CoW/snapshot
  disclaimer.
- **Folder compare:** two-way suggested sync and one-way left→right / right→left apply are implemented
  (`apply_folder_sync`) with atomic per-file writes, overwrite backups and Undo.
- **Destination picker:** Copy to…/Move to… remembers recent destinations (max 8) and supports pinned folders
  (max 30) persisted in `extras.pinnedDestinations` / `extras.recentDestinations` (validated in Rust and mock).
- **14.08 scope limits:** per-folder default view preset binding is implemented (View Options default-preset
  selector + Extras "Use for this folder"; manual view changes clear the binding). Icon themes remain CSS
  visual treatments, not installable third-party icon packs.
- **WSL:** create/install (`--install --no-launch`), import, export and confirmed unregister are implemented
  via typed commands/UI (mock-verified); live destructive WSL mutations remain manual QA.
- **14.09:** Flatpak is built/bundled/installed/launch-checked locally (GNOME 50/25.08 runtime); Snap is
  still an unbuilt, metadata-validated template (no `snapcraft`; `snapd` unavailable in WSL); Flathub/store
  publishing and interactive strict-sandbox QA remain; ARM64 hardware/build promotion is not verified
  (core-crate compile checks only); translations are deferred under D-17; memory-below-100 MB stretch is
  unmet. 13.05/13.09/13.11 remain pending owner/external actions as previously documented; the working tree
  remains uncommitted per AGENTS.md; history through 1.7.0 is on origin/main, and no git tags have been created.

## 2026-12-26 follow-up session (14.09 + shared packaging/updater work)

- **Search/FTS optimization (14.09 perf):** `crates/kestrel-search/src/index.rs` now scopes FTS trigram
  prefilters per column for `name:`/`tag:`/`comment:`/`content:` filters, only selects/parses
  `content_text`/`metadata_json`/`tags_json` when the expression or sort needs them, re-queries only the final
  page, and precomputes folded sort keys once per matched row. New regression test
  `indexed_search_column_scoped_fts_and_deferred_fields`; release benchmark baseline → optimized:
  100k rows text 243.7→**37.4 ms**, filter 223.1→**7.5 ms**, empty 252.1→**101.2 ms**, date 225.5→**105.1 ms**;
  500k rows text 1205.9→**157.2 ms**, filter 1113.3→**19.4 ms**, empty 1222.0→**453.9 ms**, date 967.5→**439.8 ms**
  (full table in `docs/qa/performance.md`).
- **ARM64 compile coverage:** `cargo check` passed for 10 crates on `aarch64-pc-windows-msvc` (`kestrel-core`,
  `kestrel-platform-win`, `kestrel-volume`, `kestrel-fs-local`, `kestrel-metadata`, `kestrel-archive`,
  `kestrel-power`, `kestrel-preview`, `kestrel-ops`, `kestrel-volume-helper`) and 8 crates on
  `aarch64-unknown-linux-gnu` (same minus `platform-win`/`ops`, incl. `volume-helper`); CI adds both compile-check
  steps. No ARM64 bundle/hardware smoke yet.
- **Flatpak/Snap metadata:** fixed canonical/Flatpak AppStream metainfo summary+description (macOS), bugtracker
  URL (`malikrajat/kestrel`), Flatpak vs deb/rpm launchable difference preserved; fixed Snap desktop `Icon=kestrel`
  and a quoted `summary` that previously broke YAML parsing. Validated: `yaml.safe_load` for both workflows +
  Flatpak/Snap manifests, `appstreamcli validate --no-net` success for both metainfo files, `desktop-file-validate`
  clean (category hints only), new `scripts/verify-packaging.mjs` / `pnpm verify:packaging` 34 checks. Snap
  remains an unbuilt metadata-validated template.
- **Flatpak built/installed/launched (14.09):** manifest moved to GNOME 50 / Freedesktop 25.08 SDK with
  `rust-stable` + `node22` extensions, `NPM_CONFIG_PREFIX=/app` (SDK npm prefix is read-only) and a dir-source
  `skip` list; installed `flatpak` 1.14.6 + `flatpak-builder` 1.4.2, added Flathub, built
  `packaging/flatpak/app.kestrel.desktop.yml` successfully, bundled
  `artifacts/linux/Kestrel_1.7.0_x86_64.flatpak` (9,834,152 B, SHA-256
  `141629807fd80d2987befb3ff51984fb47a896eecd411f113c61a21d68fc7aa0`), installed the bundle with
  `flatpak install --user` (Version 1.7.0, runtime GNOME 50, 36.9 MB) and launched under WSLg
  (`Kestrel shell ready` in `kestrel.log`; stayed alive until the 20 s timeout, exit 124). Built metainfo
  passes `appstreamcli validate --no-net`; desktop validation reports only the FileManager hint. Not done:
  Flathub/store publishing, interactive strict-sandbox QA, Snap build.
- **Destination picker (14.05/14.10 parked item):** Copy to…/Move to… dialog now persists pinned folders
  (`extras.pinnedDestinations`, max 30) and recent destinations (`extras.recentDestinations`, max 8) via
  `Settings`, with pin/unpin, recent-chip reuse and remove controls; validated in Rust settings + mock validation,
  covered by `Phase14.test.tsx` (pin, reuse pinned chip, submit records recent, remove recent, unpin).
- **Verification rerun:** Biome clean (305 files), TypeScript clean, Vitest **49 files / 292 tests passed**,
  production build passed, targeted Playwright Phase 12/14/15 **6 passed**, `pnpm verify:security`
  **SECURITY_AUDIT_OK (27 checks)**, `pnpm verify:packaging` 34 checks PASS, `pnpm verify:store` valid on
  the rebuilt MSIX (8,258,735 B, 64 checks), Windows `cargo test --workspace` **480 passed / 2 ignored**
  (new pinned/recent settings test), Linux WSL `cargo test --workspace` (re-run after sync; see audit §9),
  Windows `cargo clippy --workspace --all-targets -- -D warnings` clean, macOS aarch64 check+clippy clean,
  Linux bundles rebuilt (`Kestrel_1.7.0_*`: AppImage 87,624,184 B, deb 9,076,244 B, rpm 9,082,469 B),
  deb/rpm install/remove clean, RPM post-remove removes `/usr/share/licenses/kestrel`. Release exe built
  into `target/rebuild-release` (16,287,232 B) without touching running PID 17512 and packed via
  `node scripts/build-msix.mjs --exe target/rebuild-release/release/kestrel.exe`.

## 2026-12-26 third follow-up — indexed-search + 100k crawl optimization (14.09 perf)

- **Search index (`crates/kestrel-search/src/index.rs`):** schema **v2** stores folded sort keys
  (`name_fold`, `path_fold`) with `idx_files_name_fold(name_fold, path_fold, id)` and an atomic v1→v2 backfill
  migration (`migrate_v1_to_v2`, test `schema_v1_database_migrates_folded_sort_columns`). Exact SQL predicate
  pushdown covers `kind:`, `ext:`, `size:`, `modified:`, `created:`, `hidden:`, `system:` plus supported AND/OR
  combinations; when the whole expression compiles exactly, `COUNT(*)` + `ORDER BY … LIMIT/OFFSET` runs in SQL
  using stored sort keys instead of materializing/folding every matched row in Rust. Fallback scans select
  nullable columns only when needed, fold path tie-breakers lazily, and use top-k partial selection. Upsert uses
  one `INSERT … ON CONFLICT(path_key) DO UPDATE … RETURNING id` and writes FTS from the in-memory row.
- **Service/crawler (`search_service.rs`, `content_store.rs`, `crawler.rs`):** `locations_lite()` + matched-row
  `scanned` remove per-search full-index count scans; crawl batches metadata-cache writes in 512-row
  transactions (`store_metadata_batch`, test `metadata_cache_batch_store_upserts_and_reads_back`) instead of
  per-file autocommit writes (the 786 s bottleneck), with one stat per entry, precomputed app-dir keys, lazy
  exclusion normalization, wildcard fast paths, direct MIME enrichment, FTS from memory and batch size 512.
- **Frontend:** `sortEntries` O(n) already-sorted fast path (new test in `sorting.test.ts`), search UI page
  limit 2000 with existing truncated indicator, selection-id Set skipped when not preserving selection.
- **Real WebView2 100k re-measurement (`perf:search`, fresh release exe `target/rebuild-release/release/kestrel.exe`,
  100,100 entries):** indexing **97.2 s** (baseline 786.2 s); IPC p50/p95 `name:invoice` **6/7 ms** (baseline
  141/169), `kind:image` **3/3 ms** (453/868), `modified:today` **116/146 ms** (623/680, 100,100 results/200
  returned); UI p50/p95 **56/71 ms** (188/261), **44/50 ms** (468/584), **183/186 ms** (718/889) — all IPC/UI
  p95 ≤200 ms. Artifacts: `docs/qa/indexed-search-2026-12-26.json` (optimized) and
  `docs/qa/indexed-search-2026-12-26-baseline.json` (baseline). Release in-memory benchmark adds all-match
  `kind:file`: 100k **25.9 ms** (500k 115.1 ms); text 33.1 ms (500k 154.5 ms); filter 5.6 ms (500k 17.8 ms).
- **Verification:** Biome clean (311 files), tsc clean, Vitest **50 files / 296 tests passed**, production
  build passed, Playwright Phase 8/12/14/15 targeted **11 passed**, Windows `cargo fmt` + `cargo clippy
  --workspace --all-targets -- -D warnings` clean, `cargo test --workspace` **484 passed / 2 ignored / 0
  failed**. Targeted Phase 8 e2e confirms indexed search, content opt-in, Smart Folders, Gallery and Home
  search flows still pass with the 2000-result page limit.

## 2026-12-26 gap-fix verification

- **Plugin UI wiring:** enabled actions appear in item context menus and Quick Look actions with confirmation
  (`PluginActionConfirmDialog`); preview providers render in Quick Look/Preview; column providers appear as
  toggleable Details columns; archive providers render in Quick Look/Preview and a read-only archive browser
  dialog; sample plugin `sample.hello` now ships column (`summary`) and archive (`knote-archive`) providers too.
- **Folder sync apply:** `apply_folder_sync` + `FolderSyncRequest/Result` + `use_power` undo kind `folderSync`
  (atomic temp copy, overwrite backups, created files/dirs cleanup on Undo); Power Tools Compare tab adds
  mode/replace controls, two-step confirm, result summary and Undo; mock parity added.
- **Per-folder preset binding:** `FolderViewPrefs.presetId` / `TabViewPrefs.presetId` / `TabState.presetId`
  persisted in view memory; bound preset re-applies on load; manual view-shape changes clear the binding;
  View Options selector and Settings Extras "Use for this folder" button.
- **WSL management:** platform `phase14` adds validated `create_wsl_distro` (`--install --no-launch`),
  `import_wsl_distro`, `export_wsl_distro`, `unregister_wsl_distro`; Windows implements real `wsl.exe` argv
  calls, Linux/macOS return typed unsupported; desktop commands/IPC/mock + Providers settings UI with
  two-step unregister confirmation.
- **Verification:** Biome clean (300 files), TypeScript clean, Vitest **49 files / 292 tests passed**
  (`Phase14.test.tsx` 8 scenarios incl. plugin providers/actions, archive dialog, compare apply/undo,
  per-folder preset binding, WSL create/import), production build passed, targeted Playwright Phase 12/14/15
  **6 passed**, `cargo test --workspace` **469 passed / 2 ignored / 0 failed** (new: `kestrel-power` 29 incl.
  sync/undo tests; `kestrel-platform-win` 42 incl. WSL validation; sample plugin column/archive execution),
  `cargo fmt --check` clean, `pnpm verify:security` 27 checks PASS, `pnpm verify:store` valid after rebuilding
  the MSIX with the current checkout path, macOS aarch64 target check for platform/core/ops clean.
  `cargo build --release` could not overwrite `target/release/kestrel.exe` because an existing Kestrel process
  (PID 17512 from before this session) was running; debug/test builds and the frontend production build passed.
