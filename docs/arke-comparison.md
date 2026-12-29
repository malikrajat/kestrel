# Kestrel vs Arke — deep feature comparison, design review and adaptation record

**Date:** 2026-12-27
**Our product:** Kestrel 2.0.0 (this repository, working tree after the 2.0.0 release line)
**Comparator:** [Koimsurai/Arke](https://github.com/Koimsurai/Arke) 0.15.1, `main` at commit `cbfdc017cd677908ac17f17ef2affb103f664a15` (2026-12-26, cloned and inspected locally)
**Purpose:** compare both file managers feature by feature and at source level, separate real gaps from cosmetic differences, adapt the useful ideas that fit Kestrel's product and safety model, and record what was built, what was deliberately not copied and what remains on the backlog.

> **How to read this document**
>
> - ✅ = present and described as shipped; ◐ = partial, narrower or different; ❌ = absent in the reviewed source/docs.
> - Kestrel facts were checked against this repository's code, tests, `KESTREL-PLAN.md`, `CHANGELOG.md`, `docs/qa/performance.md`, `docs/qa/phase14-verification.md`, `docs/qa/macos-verification.md`, `docs/limitations.md` and the 2026-12-26 gap audit. Arke facts come from its README, `docs/features.md`, `docs/design.md`, `docs/architecture.md`, `docs/benchmarks.md`, `docs/system-changes.md`, `docs/what-arke-wont-do.md`, `docs/search.md`, `docs/keyboard.md`, the locale catalogs and the source modules named inline.
> - **No head-to-head benchmark was run.** Arke's performance figures were measured on its own machines and workloads; Kestrel's figures use the Kestrel reference host and fixtures. They are reported separately and never combined into a speed winner.
> - **No Arke code was copied.** Arke is AGPL-3.0-only with additional section 7 terms; Kestrel is MIT. See [§9 Licensing and clean-room](#9-licensing-and-clean-room).

**Contents:** [1. Executive summary](#1-executive-summary) · [2. Method and scale](#2-method-and-scale-of-the-review) · [3. At a glance](#3-at-a-glance) · [4. Deep feature comparison](#4-deep-feature-comparison) · [5. Performance claims](#5-performance-claims-side-by-side-with-caveats) · [6. Implemented in this pass](#6-what-was-implemented-in-this-pass) · [7. Adaptation backlog](#7-prioritised-adaptation-backlog) · [8. What not to copy](#8-what-kestrel-should-not-copy) · [9. Licensing and clean-room](#9-licensing-and-clean-room) · [10. Verification and evidence](#10-verification-and-evidence)

---

## 1. Executive summary

Both projects are Rust file managers built around the same core belief: opening a folder, moving files and finding something must never make the user wait. Both are local-first, avoid telemetry, ship rich keyboard flows, batch rename, archive browsing, Quick Look-style preview and tabbed browsing. Beyond that they optimise for different worlds.

**Where Arke leads (and what Kestrel can learn from it)**

1. **Raw Windows I/O speed engineering.** Arke's fast copy uses `CopyFile2` on `min(8, cores)` threads, large files first, SSD detection (parallel writes are avoided on seek-penalty disks), SMB compression hints on network shares and a separate four-thread network lane. Its fast Recycle Bin renames a whole folder into `$Recycle.Bin` in one step with `$I`/`$R` records instead of visiting every file. See `crates/platform/src/windows/fast_copy.rs`, `fast_recycle.rs` and `docs/benchmarks.md`.
2. **Instant whole-drive search.** An optional background service (`arke-indexd`) reads the NTFS MFT and USN change journal (ReFS/Linux equivalents use their own paths), keeps a name index live, and lets "whole computer" search leave out noisy AppData/cache locations while still returning results in seconds on drives Windows Search does not cover.
3. **Window layout as a first-class object.** The in-window layout editor lets you drag toolbar buttons and sidebar sections directly where you want them, hide what you don't use and reset everything. Kestrel's customizer is a settings dialog with checkboxes and up/down buttons.
4. **A real staging area: the Shelf.** Files from several folders can be collected in a persistent shelf and then copied/moved into the current folder, dragged out or opened as a tab. Kestrel relies on the clipboard, tabs and dual pane instead.
5. **Dual-pane maturity.** Arke's split tabs can have their own tab rows per side, drag tabs between sides, open archive output or compressed files into the other pane and run inline folder compare with "Compare folders", "Only here / Newer / Older / Differs" badges and "Select" differences. Kestrel has independent panes, linked navigation, `F5`/`F6` copy/move and a separate Power Tools folder compare + sync, but not inline pane compare.
6. **A richer browsing canvas.** Photos view lays pictures out at their own shapes (uncropped masonry) with months and years; Details can expand folders in place; multi-column sort; per-folder preferences can be pushed to subfolders; Recycle Bin has thumbnail view, sort and follows external changes; List views flow into columns like Explorer.
7. **Visual personalisation and language reach.** Light, dark, dark gray and pure-black themes; accent colours; background tint/image; interface scale 80–150 %; any installed UI font; independent text size; 17 UI languages with locale-aware access keys and plurals. Kestrel has light/dark/system, accent, density, font scale (0.75–1.5) and icon-theme CSS treatments, but English only and no pure-black theme, background image or font picker.
8. **Deep Windows shell citizenship.** Context-menu customizer with pinning of other programs' commands, custom groups and a first-level icon row; phone/MTP browsing with transfer limits; "Not connected" remembered network drives; BitLocker unlock button; "Get access permanently…" for permission-denied folders; `.zip` editing in place with atomic replacement; SFTP/WebDAV/FTP experimental client support; Windows tray, safe eject, Jump List and taskbar progress.
9. **Delivery maturity on its platform.** One small GPUI executable (x64 + ARM64 installers and portable builds), Scoop, self-updating signed downloads, Linux preview packages and a published benchmark methodology.

**Where Kestrel leads**

1. **True three-OS scope.** Windows 11 x64 is primary; Ubuntu/Fedora Linux is Tier 1; macOS 11+ has an implemented universal (Apple Silicon + Intel) port with native Finder/Quick Look/Keychain/`diskutil` wiring. Arke targets Windows 10/11 and ships Linux only as a preview, with no macOS port.
2. **Search and organisation depth.** Opt-in SQLite FTS5 index over names, metadata, tags, comments and optional content (including PDF/Office text); boolean query language with typed tokens; filter builder; Smart Folders; live cancellable unindexed fallback; recent searches; Gallery hub; folder previews.
3. **Metadata model.** Multiple coloured and custom tags per item, comments, extracted metadata, folder colours/icons/labels, optional portable tag sync via NTFS ADS/xattrs, tag manager and export/import. Arke's tags are simpler (name + colour, best-effort `arke.tags` streams).
4. **Operations safety and recovery.** Conflict resolution supports Replace, Skip, Keep Both and Merge with apply-to-all, rollback, automatic sharing-violation retry, crash-recovery journal, Job Center, undo/redo history and a dedicated elevation helper. Arke is fast and careful, but its elevated operations are documented as not undoable and its undo model is narrower.
5. **Built-in tools.** Duplicate finder, CRC32/SHA-256 checksums and manifests, folder compare + two-way sync apply with undo, disk-usage treemap, split/join with undo, bulk metadata editor, secure delete with disclaimer, PDF merge/split/extract/watermark/page numbers, image crop/resize/rotate/markup/convert, media trim/convert, create-PDF-from-images.
6. **Archives with creation and encryption.** Kestrel browses ZIP, 7z, TAR and TAR.GZ (plus GZ and optional 7-Zip RAR), and creates ZIP, 7z and TAR.GZ archives with optional AES-256 and traversal/bomb/symlink guards. Arke browses/extracts more formats (including xz/bz2/zst tar and RAR via Windows libarchive) and can edit ZIP files, but only compresses to ZIP.
7. **Extensibility.** A documented out-of-process plugin API v1 (actions, preview providers, Details columns, archive providers) plus typed custom Actions. Arke deliberately has no plugin API and exposes an external JSON integration API instead.
8. **Cross-platform transfer and volume access.** Encrypted LAN-only Nearby Transfer (mutual TLS, numeric pairing code), consolidated Share menus, plus an in-app read-only universal volume browser (GPT/MBR/APM parsing; FAT/exFAT/NTFS/ext4/ISO/UDF; gated APFS/HFS+ helper and encrypted-volume protocols). Arke has no AirDrop equivalent and relies on the OS for mounts.
9. **Formal safety/quality rails.** Threat model, security audit, axe-core WCAG checks, focus-trap/restoration tests, high-contrast and reduced-motion paths, signed update-manifest verification pipeline, SBOM generation, supply-chain checks and a written 100k-item performance evidence trail.
10. **Licence pragmatism.** MIT versus AGPL-3.0-only with additional terms, which matters to companies embedding or redistributing the app.

**Delivered in this pass (on owner request)**

| Adaptation | Status | Evidence |
|---|---|---|
| Native, read-only Git working-copy context with branch, merge/rebase/cherry-pick/revert/bisect state, conflict + stat-changed marks in every view, and **Show conflicts** selection | ✅ Implemented and tested | `crates/kestrel-core/src/vcs.rs`, `apps/desktop/src-tauri/src/vcs.rs`, `apps/desktop/src/components/browser/VcsContextBar.tsx`, `VcsEntryMark.tsx`, `stores/vcs.ts`; unit, Vitest, Rust and Playwright coverage |
| Operation-specific administrator confirmation dialog | ✅ Implemented and tested | `apps/desktop/src/components/operations/ElevationConfirmDialog.tsx`, operations store flow, updated Phase 5 tests |
| README restyled after Arke's presentation, with fresh screenshots, while keeping the `## Other Libraries` footer byte-for-byte | ✅ Implemented and verified | `README.md`, `docs/assets/kestrel.svg`, `docs/screenshots/*.png`; footer equality checked |
| This comparison, design review and adaptation backlog | ✅ Written | `docs/arke-comparison.md` |

**Do not copy (recommended no-go list):** re-platforming Kestrel to GPUI, AGPL code reuse, default full-drive MFT service, auto-running `git` or repository hooks, silent self-elevation, copying Arke's docs prose or design assets, hand-rolling video decoders, or shipping a broad Windows shell takeover. Reasons are in [§8](#8-what-kestrel-should-not-copy).

---

## 2. Method and scale of the review

| Dimension | Kestrel (this repo) | Arke (inspected clone) |
|---|---|---|
| Review target | Working tree at desktop/workspace version 2.0.0 | `main` at `cbfdc017cd677908ac17f17ef2affb103f664a15` (release 0.15.1, 2026-12-26) |
| Implementation language(s) | Rust 1.95 + TypeScript 5.9 / React 19.3 in Tauri 2 WebView | Rust edition 2024 (toolchain 1.100) + GPUI 0.3.14 snapshots |
| Workspace shape | 14 crates under `crates/` plus `apps/desktop` (Tauri shell, React UI, Playwright e2e, MSIX/Flatpak/Snap packaging) | 13 workspace crates + 3 tools (`genfiles`, `genicon`, `xtask`) + patched `third_party/` forks |
| Code volume (rough `wc -l`, includes tests/comments) | **110,839 Rust lines** (`crates/` + desktop `src-tauri/src`), **99,375 TS/TSX lines** (`apps/desktop/src` + `e2e`) | **606,711 Rust lines** across `crates/` and `tools/` |
| Test surface (static count) | **597** Rust `#[test]`/`#[tokio::test]` attributes; **52** Vitest files; **23** Playwright spec files (plus gated benchmark specs) | **3,770** Rust test attributes across **537** test-bearing source files |
| Languages shipped | English only (strings externalised; translations deferred under D-17) | **17** UI languages in one typed language registry |
| Docs read | `KESTREL-PLAN.md`, `README.md`, `CHANGELOG.md`, `docs/qa/performance.md`, `docs/qa/phase14-verification.md`, `docs/qa/macos-verification.md`, `docs/limitations.md`, `docs/plugins.md`, `docs/faq.md`, `docs/qa/implementation-gap-audit-2026-12-26.md`, plus key Rust/TS modules below | `README.md`, `docs/features.md`, `docs/design.md`, `docs/architecture.md`, `docs/benchmarks.md`, `docs/search.md`, `docs/system-changes.md`, `docs/what-arke-wont-do.md`, `docs/faq.md`, `docs/keyboard.md`, locale catalogs, `crates/ui/src/theme.rs`, `explorer/{elevate,compare,confirm,ops/batch_names}.rs`, `platform/src/windows/{fast_copy,fast_recycle}*`, `core/src/vcs.rs`, `indexd/src/` |
| Hands-on testing | Ran builds, unit/integration tests, Playwright e2e, real DOM screenshots of the app in mock mode, Rust tests | Source/docs review only (no Windows build/run of Arke in this pass) |

**Scale caveat:** raw line and test counts say nothing about quality by themselves. Arke is a much larger codebase with a hand-written Windows platform/rendering stack and 17-locale catalogs; Kestrel carries a separate cross-platform UI and its own QA/test harness. The counts are included to show that the comparison is not based on READMEs alone.

---

## 3. At a glance

| Area | Kestrel 2.0.0 | Arke 0.15.1 |
|---|---|---|
| Positioning | Calm, fast file manager pairing Explorer's file power with Finder's browsing flow, on Windows 11, Linux and macOS | A Windows file explorer that never freezes: GPU-rendered, Rust + GPUI, one small exe |
| UI stack | Tauri 2.13 + Rust + React 19 + Vite; WebView2 / WebKitGTK; OS WebView supplies memory overhead | Native GPUI (Zed's UI framework, pinned/patched snapshot) + Win32/DirectWrite/Direct2D/DirectComposition; patched platform crates |
| Primary platform | Windows 11 x64 (Tier 1); Windows 11 Arm64 best-effort | Windows 10 (1809+) and Windows 11, x64 + ARM64 |
| Other platforms | Ubuntu 24.04+/Fedora Tier 1; Debian/Arch/openSUSE Tier 2; Linux Arm64 source-only; macOS 11+ universal port implemented, awaiting real-Mac QA + signing | Linux preview (X11 + Wayland, x86_64 + ARM64) via `install.sh`, `.deb`, `.rpm`, Arch package; no macOS |
| Latest version in repo | 2.0.0 (`CHANGELOG.md`, 2026-12-26) | 0.15.1 (GitHub release 2026-12-26) |
| Licence | **MIT** | **AGPL-3.0-only** with additional section 7 terms (`NOTICE`, `TRADEMARK.md`) |
| Distribution | Microsoft Store MSIX path, NSIS setup, MSI fallback, standalone exe; Linux AppImage/deb/rpm + locally built Flatpak, Snap template; macOS universal `.app`/`.dmg` build script | x64 + ARM64 setup/portable exe, Scoop, SourceForge mirror; Linux preview installer/packages |
| Install size (published/measured) | MSIX payload ≈ 7.88 MiB; release exe 16.3 MB (2026-12-26 rebuild); AppImage 82 MiB with WebKit bundled | Setup exe ≈ 21.8 MB, portable exe ≈ 67.8 MB (x64); ARM64 setup ≈ 19.9 MB |
| Updates | Startup GitHub Release check (configurable); downloads/installs only on user action; signed-manifest verification pipeline; Store builds update through Store | Checks GitHub about hourly, downloads in background, installs on next restart; Minisign signatures; never installs over metered connections |
| Signing | Local builds unsigned; Authenticode/Store/GPG/update keys are owner/external prerequisites; macOS Apple signing pending | Windows exes are **not** code-signed (SmartScreen warning documented); SignPath code-signing policy exists; update artifacts are Minisign-signed |
| Telemetry/accounts/ads | None | None |
| Languages | English only (externalised catalog; 17+ languages deferred) | 17 languages: English, 简体中文, 繁體中文, 日本語, Deutsch, Español, Português (Brasil), Русский, Français, 한국어, ไทย, Tiếng Việt, Italiano, Polski, Українська, Slovenčina, Čeština |
| Extensibility | Out-of-process plugin API v1 (actions, preview, columns, archives) + typed custom Actions + user keybindings | Deliberately **no** in-process/in-app plugins; custom commands with placeholders; external JSON automation/integration API; external context-menu tools |
| Accessibility | Keyboard-first, axe-core e2e checks, focus traps/restoration, forced-colors/high-contrast, reduced-motion, live regions; manual screen-reader passes still listed as QA | Windows UI Automation support checked with NVDA; F6/Shift+F6 area cycling; access keys; "Read status line" command; some dialogs not yet checked |
| Windows shell integration | Opt-in reversible shell verbs + optional folder handler; Win+Shift+E; Jump List; native properties; no taskbar/Start replacement | Opt-in "open folders in Arke" including Win+E workarounds, optional shell-extension menu takeover, taskbar progress/notifications, tray, safe USB eject, Jump List, COM handler |
| Performance headline (own measurement) | 92 ms p50 first paint (1k folder), 97.2 s index of 100,100 entries, indexed search UI p95 50–186 ms, copy 95.3 % of native throughput (256 MiB) | 20,011-file copy 22.2 s vs Explorer 208.1 s (8×); 20k-file folder to Recycle Bin 0.2 s vs 22.0 s; search whole C: 3.4 s where Explorer had no result after 90 s; 1M-file folder 2.5 s / 319 MB |
| Memory posture | 466 MB WS / 193 MB private for the whole Windows WebView2 process tree; app process 41.4 MB WS / 12.9 MB private | No idle-memory claim in README; 1M-file folder measured at 319 MB working set |
| GitHub traction (API, 2026-12-27) | Local working tree; no remote metrics assessed here | 28,457 stars, 1,128 forks, ~835 open issues/PRs combined, 73 watchers |

---

## 4. Deep feature comparison

### 4.1 Browsing, views and sorting

| Feature | Kestrel | Arke | Verdict / note |
|---|---|---|---|
| View families | ✅ 8 virtualised views: Icons (+ Stacks), Tiles, Content, List, Details, Columns (Miller), Rows tree, Gallery (+ filmstrip) | ✅ 5: Details, List (column-fill), Icons (any size up to 256 px), Columns, Photos (variable-shape masonry) | Kestrel has more Explorer/Finder view names; Arke's Photos view and in-place folder expansion go deeper on their areas |
| Details extras | ✅ Portaled/plugin columns, resizable/reorderable/hideable columns, group headers, per-folder widths, Details pane | ✅ Multi-column sort, group collapse, "Group by" any column or alternate, folders in their own group, in-place folder expansion, link target / image dimensions / video length+bitrate columns | **Arke leads** on Details depth (expand-in-place, multi-sort, rich columns) |
| List view | ✅ Virtualised vertical list | ✅ Explorer-style columns flowing sideways, wheel/Left-Right navigation, width from longest name | Minor Arke edge in dense-file layouts |
| Columns / tree | ✅ Miller Columns with item counts in headers, final Item Info column, plugin preview cell; Rows tree view with lazy inline expansion | ✅ Columns with every path level + preview, drops/drag-out, click-to-jump; tree in sidebar | Kestrel has a dedicated Rows tree view; Arke's Columns includes roomy preview column. Rough parity |
| Icons / Photos | ✅ Icons with label positions, spacing, sizes, Stacks grouping, folder previews, Category icons + native shell icons/thumbnails | ✅ Own ~40-kind file icons with app-icon corner, Windows icon fallback, folder content previews, photos at own aspect ratio uncropped with month/year rails | Arke **visual differentiation** edge; Kestrel **Gallery hub + Stacks** edge |
| Gallery / Photos hub | ✅ Gallery view + Gallery hub (date-bucketed media timeline, sources, Quick Look, slideshow, rotate) | ✅ Photos view (masonry, timeline rails) | Rough parity by different designs |
| Per-folder memory | ✅ View, icon/text size, spacing, label position, sort, grouping, columns, widths, zoom, plugin columns | ✅ View, sort, grouping, folder placement, Details columns (order/width), zoom; "Also apply to subfolders" | **Arke edge:** push preferences to subfolders incl. new folders |
| Sorting / grouping | ✅ Natural sort, 10 sort keys, asc/desc, Group By, Stacks, collapsed groups | ✅ Multi-column sort, grouping by sort or other column, collapse via header/menu, folder grouping choices | **Arke leads** on multi-sort and group mechanics |
| Recycle Bin browsing | ✅ Trash view with restore/empty, original location, size, columns, auto-purge; native Recycle Bin | ✅ Details/icons at any size, thumbnails, sort, remembers view, live-updates from any program, unreadable-count notice | **Arke leads** on Recycle Bin presentation |
| Shortcut / alias display | ✅ Link badges, target details, Make Alias, Show Original, broken-link repair | ✅ `.lnk`/`.url` display by name, shortcut thumbnails, folder-shortcut open semantics | Kestrel more explicit management; Arke more Explorer-native display |
| Status / details on hover | ✅ Status bar count/selection/size, Details pane, Get Info tabs, tooltips | ✅ Rich pointer tooltip (type, program version, dimensions, duration, bitrate, tags, full name) and Properties | **Arke edge** in hover density |
| Folder sizes | ◐ On demand / per-folder calculate, not persisted | ✅ On-demand, remembered after changes, low priority on HDDs | Small gap; low priority for Kestrel |
| Address bar / path bar | ✅ Editable breadcrumbs, `~`, `shell:` aliases, allowlisted env expansion, UNC/`file://`, archive/volume URIs, sibling menus | ✅ Path bar with Home/drives/recent history drop-down, swipe gestures, `\\server` roots, archive paths as first-class locations | Rough parity; Kestrel has `shell:` aliases and archive paths; Arke has touchpad swipe/history affordances |

**Adaptation opportunities:** multi-column sort and group collapse, in-place folder expansion, "apply view settings to subfolders", Recycle Bin thumbnail/sort/live-refresh, optional masonry Photos mode, richer hover card. None were implemented in this pass; they are feature sprints, not copy fixes.

---

### 4.2 Tabs, split view, workspaces and navigation flow

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Tabs | ✅ New/close/reopen, tear-out/new window, rename? (labels come from folder), pin, reorder, context menu, session restore | ✅ Sidebar/top/title-bar tabs, pin, **rename tabs**, reopen closed tab with per-side history/search, drag out to new window, middle-click opens new tab | **Arke edge:** tab naming and per-side tab rows in split view |
| Split / dual pane | ✅ H/V split in one tab, independent location/history/selection/view per pane, active-pane focus, linked navigation, `F5` copy / `F6` move, persisted | ✅ Two panes per tab, synchronized browsing, inline folder compare with badges + "Select", drop folder on split button, archive extract directly to other pane, new-window-open-split memory | Kestrel has solid dual pane; **Arke leads on inline pane compare and archive-to-other-pane** |
| Pane-local tabs | ◐ Store keeps per-pane active tab and pane ownership; the title bar shows pane tab strips, not fully independent multi-tab rows per pane | ✅ With tabs on top/title bar, each side has its own row of tabs; Ctrl+1–9 stays on the active side; drag tabs across sides | **Arke leads** |
| Compare / sync | ✅ Power Tools folder compare with two-way sync apply, conflict-safe copies, backups + undo (read-only preview + apply) | ✅ Inline compare marks `Only here / Newer / Older / Differs`, "N differ · Select" chip, sync browsing | Different UX; Kestrel has **apply + undo**, Arke has **inline visibility** |
| Workspaces | ✅ Named tab-group snapshots saved/opened from command palette; session restore | ✅ Workspaces with name, icon (letter/dot/icon/picture/program/shortcut), colour, orientation, pinned tabs, auto-save toggle, "start with", new-window open, drop icon to set | **Arke leads** on workspace polish/identity |
| Favourites / Home | ✅ Favorites, Quick Access cards, Recents, drives, cloud roots, WSL, tags, bookmarks, pin/unpin, Home cards, context menus | ✅ Favorites as tiles/list/groups with custom names/icons, drag reorder, Quick Access import from Explorer, hide/fold Home parts, Home context menus, "Show all as list" | **Arke edge** in favourite grouping/icons; Kestrel strong hub |
| Search / Go to | ✅ Search box scoped to folder/subfolders/all indexed/custom, command palette, address completion, Smart Folders | ✅ Search box with scope/filters, Go-to-folder box, `Ctrl+P` visited folders, `Ctrl+Shift+A` find tab; command palette | Rough parity; Kestrel has Smart Folders/query tokens |
| Closed-tab / gesture polish | ◐ Reopen/recent nav; standard desktop shortcuts | ✅ Reopen closed tab per side, two-finger swipe back/forward, pinch icon zoom, touch selection/drag, spring-loaded folders | **Arke leads** on touch/gesture polish; Kestrel has spring-loaded folders too |

**Kestrel strengths in this area:** a written Finder/Explorer parity plan, pinned tabs, named view presets, command palette coverage, cross-platform keybindings, session and crash-safe stores.

---

### 4.3 Visual design, typography, icons, themes and dialogs

This is the part most relevant to the request to compare fonts, backgrounds, file/folder icons, clarity, spacing and popup feel.

| Design dimension | Kestrel | Arke | Assessment |
|---|---|---|---|
| Design-token discipline | ✅ `apps/desktop/src/styles/tokens.css`: CSS custom properties for colours, accent, radii, heights, shadows, z-layers; theme/density/reduced-motion/forced-colors overrides. UI strings in `i18n/en.json`; shared dialogs/buttons in `components/ui` | ✅ `arke_ui::theme` + `motion` + `components`: every colour, radius, font size and control comes from tokens; **source checks fail the build** if shared code uses literal colours/sizes or local controls | Both token-driven. Arke enforces it mechanically across a native UI; Kestrel relies on tokens + review/e2e |
| Fonts | ✅ Segoe UI Variable Text → Segoe UI → system sans (Ubuntu/Cantarell/Noto on Linux), Cascadia Mono for mono; **font scale 0.75–1.5** applies to typography tokens; sizes 11–24 px roles | ✅ System UI font by default; **any installed font and weight up to semibold selectable**; independent text-size slider; rows/buttons/columns grow with text; DirectWrite fallback per locale | **Arke leads on typographic choice and independent text scaling.** Kestrel's default stack is native and clean |
| Backgrounds / themes | ✅ Light (cool airy neutrals: `#e7e9ed` app, `#f4f5f8` surface, `#f6f7f9` content, white elevated), Dark (`#1b1c20` / `#26282d` / `#1f2126`), System; accent `os` or any `#rrggbb`; comfortable/compact density; CSS icon themes system/colorful/monochrome | ✅ Light, dark, dark-gray and pure-black OLED theme, accent colours, **background tint and background image**, Mica/Acrylic material, interface scale 80–150 % | **Arke leads on atmosphere/personalisation.** Kestrel's light/dark palette is coherent and calm, but limited to two themes and no background tint/image |
| File/folder icons | ✅ Category-coloured inline SVG glyphs (folder, file, executable, archive, image, video, audio, PDF, document, spreadsheet, presentation, code, shortcut, drive, network), native shell icons/thumbnails via `EntryVisual`, Kestrel logo; folder colour/icon/label customisation | ✅ Own icon set differentiating ~40 file kinds by shape, code/PDF/scripts labelled even in list, archive zip/rar/7z colour differences, app-icon corners, Windows shell icons fallback, custom drive drawings, folder content previews, folder `desktop.ini` names/icons | **Arke leads on bespoke icon richness**; Kestrel combines native shell icons + coloured categories well and follows OS conventions |
| Sizing, spacing, density | ✅ 40 px title bar, 46 px command bar, 28 px rows, 26–36 px controls, radii 4–16 px, 4 px spacing grid; compact density (22 px rows). Subjective: at 1600×1000 the bar carries many controls; recent work moved secondary actions behind overflow/`2xl` breakpoints and improved settings search, but it can still read denser than Arke | ✅ 32 px default rows (density variants), 26/30/32 px controls, radii 4/8/12/full, strict 4 px spacing (`s_2`…`s_32`), icon scale 12/16/20/32/96; 500 px minimum window, icon-only sidebars/categories when narrow | **Arke is roomier and more systematic.** Kestrel is compact/Explorer-dense; larger spacing/typography and fewer simultaneous controls would move it toward Arke's calm |
| Elevation / depth / motion | ✅ Soft shadows for popovers/dialogs, z-index layering rules, 100 ms / 150 ms transitions, reduced-motion zeroing, no pop-in animations by owner choice, Windows-native Fluent-like flat chrome | ✅ Elevation ladder (paper `elev_2`, menus, tooltips, toasts, dialogs `elev_3`), motion constants FAST 120 ms / MENU 80 ms / BASE 180 ms / EXIT 120 ms / FLASH 1600 ms; nothing that should be instant is animated; Windows animation-effects-off honoured | Different philosophies: Kestrel flatter/faster, Arke more explicitly choreographed |
| Dialog / popup design | ✅ Shared `DialogContent`: veil + blur scrim, centred panel, 16 px radius, subtle border, title + description, optional tone-coloured icon badge, focus restored to opener, Tab trapped, sizes 440–960 px, footer actions right-aligned; z-index separates toasts/dialogs/menus | ✅ `design.md` specifies veil + overlay panel, r12, `dialog_pad` 20 px, 420/520 px widths, muted message under title, Cancel then verb-named action, danger colour only for destructive, Esc/veil cancel rules, Open on confirm, Left/Right/Tab/Enter/Space semantics, error line with icon | Both consistent; Arke's spec is more detailed and screen-reader/keyboard-explicit. Kestrel's dialogs are clean and now have a stronger elevation prompt |
| Popups under review | ✅ Error/conflict/delete/cancel/volume/update/settings/tag/archive/etc. dialogs; **new** Administrator permission dialog: warning shield header, context card (Operation / Item / Location / Reason + code), "What happens next" checklist, system-prompt note, Cancel / Continue as administrator | ✅ Operation cards and confirm dialogs named after the operation ("Copying to “Program Files” needs administrator permission"), Skip/Continue, waiting/declined wording, UAC/polkit prompts, toast cards | Kestrel's new admin prompt matches Arke's clarity bar while fitting Kestrel's tokens. Other dialogs would benefit from Arke-style verb-named titles and more explicit "what happens" copy |
| Copywriting | ✅ Sentence case, verb buttons, i18n keys, error envelopes; some titles still generic ("Could not complete the item") | ✅ Strict copy rules: sentence case, ellipsis only when more input is needed, errors say what happened and what to do, undoable actions happen at once and offer Undo, non-undoable actions ask first | **Arke's copy rules are an excellent future checklist** for Kestrel dialogs/menus |
| Onboarding | ✅ First-run onboarding (preset/theme/view/optional index root/playable actions/What's new), F1 Help cheat sheet, Settings search/filter | ✅ Welcome page with Explorer/Total Commander/Directory Opus/Finder presets, live preview, short clips, post-update "What's new" tour with "try it" buttons | Arke's tour is richer; Kestrel's onboarding/help exists and is localized-key ready |

**Direct answer on Kestrel's visual complaints:** the cleanest wins from Arke are not a new engine — they are (1) more breathing room and fewer simultaneous toolbar buttons, (2) stronger dialog copy rules and operation-specific titles, (3) user-selectable font/size and pure-black/background theming, (4) richer custom file icons with consistent shapes, and (5) a direct-manipulation layout editor. Kestrel already has the token foundation, native icons, high-contrast/reduced-motion support and a clean light/dark palette to build these on.

---

### 4.4 Administrator / elevation prompts (the "run as administrator" popup)

**How Arke does it** (`docs/features.md`, `docs/what-arke-wont-do.md`, `docs/system-changes.md`, `crates/app/src/explorer/elevate.rs`, `crates/app/src/explorer/confirm.rs`, locale keys under `elevate.*`):

- Arke never elevates itself. It runs normally even if launched as administrator (it restarts at normal rights). Only the specific operation that needs permission asks Windows via UAC, runs outside the main app window, and returns a result.
- A failed operation keeps only the items refused with *access denied*; items that are in use, missing or have too-long paths are reported normally because permission would not fix them.
- The prompt appears on the operation's own card/dialog: *"Copying to “Program Files” needs administrator permission"*, *"Deleting 3 items needs administrator permission"*, etc. The user chooses **Continue** or **Skip**. While the system prompt is open the card says it is waiting for administrator approval; declining shows *"Not approved. Nothing was changed."* and nothing runs.
- For copies/moves, name conflicts are settled **before** elevation on the job thread; the elevated engine never silently overwrites a taken name. Directories/renames/new items use a separate confirm dialog.
- On Linux the polkit request carries a specific description: "Change files as administrator in Arke" / "Arke needs administrator permission to change files that only an administrator may change".
- Result: permission is tied to one explained operation, never to the app's lifetime.

**How Kestrel handled it before this pass:** Kestrel already had a real elevation helper (`crates/kestrel-ops/src/elevation.rs`, `apps/desktop/src-tauri/src/operation_elevation.rs`), access-denied-only retry, and operation error/Job Center UI. The confirmation was an inline warning panel inside the error dialog triggered by "Retry as administrator"; Job Center's "Retry as administrator" called the retry immediately.

**Delivered redesign** (`ElevationConfirmDialog.tsx`, operations store, `OperationOverlays`, `JobCenter`, `DialogHost`):

- A dedicated modal (not an inline card) opens from both paths through `requestRetryElevated(jobId, errorId?)`:
  - **Title:** "Administrator permission required"; **description:** "Only this step runs with administrator privileges. Kestrel keeps running as your normal account."
  - **Context card:** Operation (translated job title), Item (failing item/source path or "N items"), Location (destination when different), Reason (error message + error code pill).
  - **What happens next:** a separate helper runs only this operation, never the whole app; declining/cancelling changes nothing; Kestrel never stores passwords or credentials.
  - **System note:** the OS shows its own permission prompt next (UAC on Windows).
  - **Actions:** Cancel (safe default surface focus, Esc/close cancels) and **Continue as administrator** (primary shield button). Cancel leaves the unresolved error prompt intact; the retry runs only after confirmation, then the helper handles that failed job/operation. No credentials are accepted by Kestrel itself.
- The same dialog is used from the Job Center, closing the inconsistency where one path asked and another did not.
- Tests verify content, cancel path (nothing elevated, error remains), confirm path, and the existing access-denied → elevated retry → conflict flow.

**Remaining differences vs Arke (honest):**

- Kestrel's wording is generic to the job/error, not yet fully dynamic per verb/place ("Copying to “X” needs administrator permission"). Adding operation-aware titles from `job.kind` + destination is a small follow-up.
- Kestrel retries after the first failure rather than pre-authorising a failed subset; conflict prompts for elevated copies happen through the normal job flow after/around the retry rather than Arke's strict pre-UAC staging. A future hardening pass should ensure no elevated path can ever bypass a pending conflict decision (the engine's normal conflict handling already gates copies; add explicit regression coverage against real UAC).
- Arke has a Linux polkit description and behaviour; Kestrel's Linux/macOS helpers exist (`pkexec` / `osascript with administrator privileges`) and should carry equally specific prompt strings in a follow-up.
- Neither app auto-elevates on startup; both keep the app at normal rights. That principle is identical.

![Kestrel administrator confirmation](screenshots/elevation-prompt.png)

---

### 4.5 File operations, speed, Trash and recovery

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Copy/move engine | ✅ Rust streaming engine; bounded 4-worker pool for sibling small files; OS-specific fast paths (`copy_file_range` on Linux, large-buffer copy on Windows), temp-part writes, verify-copy option, pause/resume/cancel, progress/ETA/speed | ✅ Windows `IFileOperation` engine plus fast copy: `CopyFile2` with `min(8, cores)` threads, big files first, SSD-only parallel rule, SMB compression requests, 4-thread network lane, long-path/wsl retry, optional verify, experimental TeraCopy hand-off | **Arke leads on Windows small-file/network throughput engineering.** Kestrel leads on uniform cross-platform engine + safety controls |
| Conflict handling | ✅ Existing/Incoming comparison dialog (name/location/kind/size/modified), Replace, Skip, Keep Both, Merge (folders), apply-to-all, Replace rollback, retry/skip/skip-all/cancel, auto retry sharing violations | ✅ Shell conflict UI plus Arke's own conflict dialog for elevated copies, apply choices, replacement safeguards; same-folder Ctrl+drag copy; rename-on-existing merge/auto-number | Both thorough; Kestrel's conflict matrix and rollback are more explicitly tested/documented |
| Trash / Recycle Bin | ✅ Native Windows Recycle Bin + freedesktop Trash on Linux + macOS Trash with Put Back metadata; confirmation, restore, empty, auto-purge; not parallelised | ✅ **Fast Recycle Bin** on safe local fixed NTFS drives: renames a folder in one step into the user's bin with exact `$I` version-2 records; falls back to Windows engine for network/cloud/in-use/read-only/policy cases; checks bin ownership, quota, sync placeholders; asks first when items don't fit | **Arke leads on bulk Recycle Bin speed** with careful guardrails. Kestrel has not adopted this yet (see backlog) |
| Permanent delete | ✅ Engine delete with confirmation, read-only clearing, symlink-safe recursion; single worker | ✅ Multi-threaded purge of folders, parallel delete; confirmation dialog | Arke faster on huge deletes; Kestrel safe and tested |
| Undo / redo | ✅ Operations history/undo/redo, exact-byte quick-action undo, batch-rename undo, journal recovery | ✅ Undo/redo for copies/moves/deletes/shortcuts, Windows engine undo, archive operations exceptions documented | Rough parity; Kestrel stronger on power-tool/quick-action undo, Arke strong on shell-sync undo |
| Crash recovery | ✅ SQLite operation journal, recovery summary dialog, part-file cleanup, completion handler | ✅ Operation log/diagnostics, queue pause, but no comparable SQLite recovery dialog found | **Kestrel leads** |
| Queue / Job Center | ✅ Job Center dialog + status popover, pause/resume/cancel, per-item list, error details, retry failed, retry elevated, speed/ETA, taskbar progress setting | ✅ Operation center with per-job cards, queue pause, per-job pause, waiting/approval state, taskbar progress, Windows notification after 10 s in another app | Different surfaces; both strong. Arke's cards ask directly, Kestrel's new modal handles elevation |
| Elevation | ✅ Operation helper via UAC/`pkexec`/`osascript`; access-denied-only retry; new polished confirmation dialog | ✅ Per-operation elevation with pre-settled conflicts, operation-named prompts, polkit description | Arke still ahead in per-operation prompt wording/staging; Kestrel now close in clarity |
| Job visibility / quiet UX | ✅ Quiet by default (no completion toast spam), Job Center/status, live-region announcements; configurable notifications; taskbar progress | ✅ Taskbar progress yellow while waiting, Windows notification after 10 s away, log summaries | Kestrel quiet-by-owner-request; Arke proactive on long jobs |

**Performance — Arke's published numbers (Arke 0.14.0-rc.x, one i9-13900 / 64 GB / 990 PRO PC with managed AV unless noted; source `docs/benchmarks.md`):**

| Operation | Arke | Comparison (same PC) |
|---|---|---|
| Copy 20,011 files (154 MB) into another folder | 22.2 s | File Explorer 208.1 s |
| Send a folder of 20,011 files to the Recycle Bin | 0.2 s | File Explorer 22.0 s |
| Delete 20,011 files permanently (Shift+Delete) | 9.1 s | File Explorer 35.3 s |
| Move 20,000 files on the same drive | 33.6 s | File Explorer 82.1 s |
| Extract 10,019 files from a ZIP | 7.7 s | File Explorer 120.2 s |
| Copy 2,050 small files to a network share | 21.8 s | File Explorer 85.5 s |
| Copy a 1 GB text log to a network share | 15.8 s | File Explorer 46.0 s |
| Find one file anywhere on `C:\` outside Windows Search folders | 3.4 s | File Explorer: no result after 90 s |
| Open a 1,000,000-file folder | 2.5 s total start, 0.3 s from window to full list; 319 MB | File Pilot 0.8.5: 3.1 s / 667 MB; Explorer 5.7 s |
| Index a ReFS drive (1.3M items) from scratch | 10.2 s | Everything 1.4.1: 118 s |
| **With Microsoft Defender only (ARM PC, 20,034 files / 198 MB):** Copy | 7.1 s | Explorer 41.6 s |
| Same ARM PC: Recycle Bin (folder) | 0.1 s | Explorer 1.5 s |
| Same ARM PC: permanent delete | 1.1 s | Explorer 9.1 s |
| Same ARM PC: move 20,000 files | 7.0 s | Explorer 19.9 s |
| Same ARM PC: 20,000 files individually to Recycle Bin | 26.7 s | Explorer 43.6 s |
| Same ARM PC: extract 10,293 files from ZIP | 20.8 s | Explorer 27.7 s |

**Performance — Kestrel's measured numbers (reference Windows 11 host, 2026-12-17/26; `docs/qa/performance.md`):**

| Operation | Kestrel measured | Context |
|---|---|---|
| 1,000-item folder first paint | 92 ms p50 / 133 ms p95 | Real WebView2 release, in-page Enter → first row, CDP + MutationObserver included |
| 100,000-item folder backend scan | 11.22 ms first batch, 196.05 ms full NTFS scan, 9.86 ms cancel | Rust release lister; Chromium mock 100k first row 89–106 ms, 33 DOM rows |
| Native copy throughput | 256 MiB: 2,811.5 MiB/s vs 2,950.9 MiB/s native = **95.3 %**; 4,300 MiB: 1,457 MiB/s | Phase 5 engine measurement; Linux 256 MiB 1,463.7 vs 2,200.7 MiB/s |
| Indexed search, 100,100 entries | IPC p50/p95: `name:invoice` 6/7 ms, `kind:image` 3/3 ms, `modified:today` 116/146 ms; UI p50/p95: 56/71, 44/50, 183/186 ms | Real WebView2, release exe, isolated `KESTREL_HOME`, schema v2 fast paths |
| Live indexing, 100,100 entries | 97.2 s (down from 786.2 s) | Batched metadata-cache writes, single stat, FTS batched writes |
| Warm cold-start (spawn → Home visible) | 804 ms p50 / 901 ms p95 | CDP attach included; fresh first-run 1,453 ms |
| Idle CPU | 0.0 % over 10 s | No implicit Home indexing |
| Idle memory | 465.8 MB WS / 193.0 MB private (7 processes); app process 41.4 MB WS / 12.9 MB private | Owner-approved budget ≤500 MB WS / ≤225 MB private; <100 MB stretch unmet |
| Details scroll, 10k rows at 125 % scaling | 52.07 fps, p95 49.2 ms, 3 frames >50 ms (owner-accepted exception); Icons 60.1 fps; harness 100k 60.05 fps | Remaining perf backlog item: column virtualization |
| Quick Look open | Warm text p50 4 ms / p95 5 ms; media folder p50 10 ms / p95 14 ms | Real WebView2 |
| Indexed search in-memory benchmark | 100k: text 33.1 ms, tag 5.6 ms, empty 0.1 ms, date 20.6 ms, all-match 25.9 ms; 500k: text 154.5 ms, filter 17.8 ms, date 98.3 ms | Rust release / SQLite |

**Reading the two tables together:** Arke is optimising Windows shell I/O hard (fast copy/recycle, NTFS MFT index) and reports dramatic wins against Explorer on its own machine. Kestrel is optimising UI responsiveness, safe streaming operations and indexed search on a different reference machine; its copy engine already reaches ~95 % of native throughput on a large file, but its 4-worker small-file pool and native Recycle Bin are unlikely to match Arke's 8-thread `CopyFile2` + single-rename Recycle Bin path on 20k tiny files. Conversely Arke does not publish Kestrel-style P50/P95 WebView/React interaction budgets or a crash-recovery journal. **No conclusion about "which is faster" overall is justified without a same-machine, same-fixture benchmark.** The most valuable next step would be a shared benchmark kit: 20,000 small files copy, 100k folder open, 1M-file folder scroll, 100k search, bulk delete to Trash, 4 GB copy, 1 GB network copy — run on both apps on the same PC.

---

### 4.6 Creating, renaming, organising and the Shelf

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| New items / templates | ✅ New menu with Folder, Text, Bitmap image, Word/Excel/PowerPoint minimal files, ZIP archive, OS templates, Shortcut/Alias; New Folder With Items | ✅ New folder/file/shortcut; folder templates/desktop.ini; paste text/picture as new file; "Move to new folder"; Arke writes ZIP/templates where smart | Kestrel's office/bitmap/ZIP template writer is broader |
| Inline rename | ✅ Validation, extension-change warning, IME-safe, Tab between name/extension, failure returns typed box | ✅ Failed rename restores box; existing-name auto-number proposal; folder merge prompt; taken names resolved on job thread | Arke has nicer collision/merge prompts; Kestrel richer validation |
| Batch rename | ✅ `Ctrl+Shift+F2`: plain or regex find/replace with capture groups, templates `{original}`, `{name}`, `{ext}`, `{date}`, `{yyyy}`, `{mm}`, `{dd}`, `{n}`, `{nn}`, `{nnn}`, `{nnnn}`, case modes, extension inclusion, start/step numbering, live preview, status/conflict/duplicate detection, execution + undo | ✅ Multi-selection F2 → type one new stem; auto-numbers per extension, skips taken names, handles folders/mixed extensions; collision-free | **Kestrel leads on power**; Arke's one-stem auto-numbering flow is simpler for the common "give these 30 files one base name" case. Good candidate: add an "Auto-number conflicts / one new name" preset |
| Duplicate | ✅ Finder-style numbered duplicate | ✅ Shell-level duplicate, Ctrl+drag copy beside originals | Parity |
| Tags / metadata | ✅ Coloured + custom tags, multi-tag AND, tag manager, tags sidebar, drag/click tagging, comments, metadata extraction, folder colours/icons/labels, optional portable sync | ✅ Coloured tags with name, drag onto items/tags, brush mode, bookmark marks/names in every view, tag list with counts/scrollbar marks, portable `arke.tags`/xattr streams, undo one step | Kestrel deeper data model/UI; Arke's brush + stream sync are neat touches |
| Shelf | ❌ No staging shelf | ✅ Persistent Shelf: collect across folders, select like a list, copy/move selected/all into current folder, drag out, "Open as a tab", keyboard commands | **Clear gap**; medium effort, high workflow value (see backlog) |
| Folder sizes / disk usage | ✅ On-demand calculate folder size, Power Tools disk treemap | ✅ Folder size mode with caching, Properties disk-usage treemap for folders/drives | Rough parity; Arke integrates more directly in Properties |
| Duplicate / power tools | ✅ Duplicate finder, checksums/manifests, compare+sync, treemap, bulk metadata, split/join, secure delete, Copy/Move picker, PDF/image/media tools | ◐ Duplicate finder not listed; Properties has hashes/sizes; folder compare; archive tools; no broad converter suite | **Kestrel leads** |
| Clipboard text/image as file | ❌ File-list clipboard only | ✅ Paste copied picture/text as new file | Small, high-frequency Arke edge; candidate |

---

### 4.7 Search, indexing, Smart Folders and privacy

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Default indexing posture | Privacy-first: index locations opt-in and empty by default (owner-approved D-10 update); content extraction off | Whole-computer name index of local drives active by default (indexed in background), with default exclusions for AppData/caches/browser profiles; content search on demand; optional service for live updates | Different philosophies. Kestrel safer/opt-in; Arke instant out-of-box full-drive discovery |
| Index engine | SQLite FTS5 in `index.db` (WAL), schema v2 folded sort keys, column-scoped trigram prefilters, deferred columns, batched crawler writes; background service in Rust; cancellable unindexed walker fallback | Custom index in `arke-indexd`; Windows: NTFS MFT + USN change journal (elevated service), ReFS support, Linux fanotify/journal; in-memory hot index; live updates | Arke's MFT approach is structurally faster for whole-volume names; Kestrel's FTS5 model supports content/metadata/tags/comments and complex queries with less privilege |
| Query language | ✅ `kind:`, `ext:`, `type:`, `tag:`, `size:`, `modified:`, `created:`, `name:`, `comment:`, `folder:`, `path:`, `content:`, `hidden:`, `system:`; AND/OR/NOT, phrases, ranges, filter builder | ✅ `type:`, `ext:`, `*.ext`, `size:`, `dm:` keywords/relative/date ranges, `tag:`, `file:`/`folder:`, `folder\name`, `content:`, wildcards `*`/`?`, leading `'` exact, comma lists | Both rich. Arke has wildcard/exact shorthands and "similar results" fuzzy fallback; Kestrel has booleans, comment/hidden/system filters, Smart Folders, arbitrary content indexing |
| Live results / updates | ✅ Watcher/index re-query, refresh, Smart Folder live tabs, recents, clear/rebuild, index status/errors | ✅ Whole-computer results stay live across external changes; background service excluded from normal rights; catches up while closed | Arke's OS-service live index is stronger out of the box; Kestrel covers live update for indexed roots |
| Saved searches | ✅ Smart Folders (All/Any rules, pin/reorder/export/import/duplicate/edit) | ❌ Saved Smart Folders not documented; search text/filters restored per tab/workspace | **Kestrel leads** |
| Similar/fuzzy results | ❌ No separate similarity section documented | ✅ Typed matches first; fuzzy letter-order results under "Similar results" when opened, or immediately if none exact | Small UX gap; easy-ish ranking follow-up |
| Privacy controls | ✅ No auto-indexing, content opt-in, per-location enable, pause, exclusions, battery option, clear DB | ✅ Exclusions editable without rebuild, hidden/default AppData exclusions, no telemetry | Both good; Kestrel stricter default, Arke stronger coverage |

---

### 4.8 Preview, Quick Look and document tools

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Quick Look invocation | ✅ Space over selection, arrows preview neighbours, index sheet/slideshow for multi-select, autoplay, zoom/pan, fullscreen `Alt+Shift+Space`, focus restore | ✅ Space, resizable preview pane, zoom with Ctrl+wheel, Space switches to external preview program if chosen | Kestrel richer multi-select/slideshow/fullscreen; Arke has external preview hand-off |
| Images | ✅ PNG/JPEG/GIF/WebP/TIFF/ICO, native thumbnails, SVG sanitised; rotate/save-copy/undo, crop/resize/convert/markup via tools | ✅ Common images + SVG, camera RAW (CR2/CR3/NEF/ARW/DNG/RAF/ORF/RW2…) previews without codec, HEIC/AVIF/JXL through Windows codecs, folder/shortcut thumbnails | **Arke broader image reach (RAW/HEIC/etc.)**; Kestrel deeper editing/actions |
| Documents | ✅ PDF.js viewer; Markdown sanitised; HTML/SVG sanitised; Word/Excel/PowerPoint/ODF best-effort extraction (+ optional LibreOffice adapter); CSV/JSON/XML/text/code cards | ✅ PDF, Word/Excel/PowerPoint, text/code with syntax highlighting, Markdown, `.gz`; font/other program thumbnails via shell; EPUB cover | Kestrel stronger PDF interaction/security and PDF editing suite; Arke stronger syntax highlighting/RAW/Office/EPUB coverage |
| Audio/video | ✅ Native WebView playback/cards; metadata; optional ffmpeg adapter for trim/convert | ✅ Built-in video/audio playback incl. current-frame thumbnails; Linux separate GStreamer video host | Kestrel cross-platform via OS codecs + ffmpeg; Arke owns more of its player pipeline on Windows/Linux |
| Archives/folders in preview | ✅ Archive listing preview, folder preview card/children, actions | ✅ Archives, `.gz`, folders, videos/audio in Quick Look; text select/copy; "Select all" in Quick Look | Rough parity |
| Extensibility | ✅ Plugin preview providers render in Quick Look/Preview; typed custom Actions; consolidated Share submenu | ✅ No plugins; external preview program hand-off; built-in action set | **Kestrel leads** on providers/custom actions |
| Security | ✅ Sanitised HTML/SVG/Markdown, CSP posture, preview memory/disk cache bounds | ✅ No embedded browser engine for pages, shell decoder isolation | Both take preview safety seriously; different attack surfaces |

---

### 4.9 Archives, shortcuts and aliases

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Browse archives as folders | ✅ ZIP, 7z, TAR, TAR.GZ, GZ, RAR (optional 7-Zip adapter); nested archive paths; typed errors for encrypted/missing adapters | ✅ ZIP, 7z, tar (gz/xz/bz2/zst), RAR via Windows 11 libarchive; detects format by bytes; archives have place in path bar/tabs/history/favourites; `.zip` can be opened by Arke argument | **Arke broader read formats**; Kestrel more portable across OS versions and has optional RAR adapter |
| Extract | ✅ Streaming extract with zip-slip/traversal, bomb/size/ratio, symlink guards; conflict options; progress/pause/cancel via engine | ✅ Extract all/selected; conflict prompt in destination; passwords asked once and kept for session; Mark-of-the-Web preserved; permission prompts before extracting where admin needed | Arke has more format edges and MOTW/permission nuance; Kestrel has robust safety tests |
| Create / modify | ✅ Compress to ZIP, 7z, TAR.GZ with levels + optional AES-256; no TAR.XZ/ZST; RAR creation unsupported | ◐ ZIP creation only ("Compress to …zip"), but **edits ZIPs in place** (paste/drop/rename/delete/mkdir) with atomic rewrite beside the original; other formats read/extract only | **Kestrel leads on archive creation + encryption**; **Arke leads on ZIP editing** |
| Links / aliases | ✅ `.lnk`, `.url`, `.desktop`, `.webloc`, symlinks/junctions; Make Alias, Show Original, Paste Shortcut, broken-link repair, archive alias guards | ✅ `.lnk`/`.url` display, shortcut target thumbnails, folders-dropped-on-shortcut semantics, `.lnk` creation, broken link flow? (shortcut drop rules documented) | Kestrel explicit manager; Arke deep Explorer drop semantics |

---

### 4.10 Places, network, remote protocols, devices and volumes

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Local drives | ✅ This PC with capacity bars, drive properties, native tools (Format/BitLocker/Defender/chkdsk/Optimize/Sharing) delegated safely, ISO/VHD mount on Windows, Linux `udisksctl`/GNOME Disks, macOS `diskutil`/Disk Utility | ✅ Drive drawings by media type, safe eject, Format/Disk Cleanup/Properties, BitLocker unlock button, unreadable drive errors with Try again/Format, empty card readers hidden | Arke integrates more native recovery UX; Kestrel strong cross-platform drive tooling |
| Network (SMB/UNC) | ✅ Discovery, Connect to Server/Map, disconnect, recent servers, UNC in address bar, native credentials (keyring), Linux GVFS, macOS Finder mounts + Keychain + Bonjour | ✅ Fast-fail shares with last-known contents, `\\server` share list, mapped network drives, "not connected" remembered drives, WebDAV/SMB thumbnails, rename network places, add share without drive letter | **Arke leads on Windows SMB resilience/presentation** |
| Remote protocols | ◐ Linux via GVFS (SMB/SFTP/WebDAV/NFS, provider-dependent); Windows/macOS through native OS/Finder; no built-in SFTP/WebDAV/FTP client | ✅ SFTP, WebDAV and FTP (experimental) client locations, address typing with credentials kept only for session, Linux GVFS SMB, pasted paths | **Arke leads on built-in remote locations**; Kestrel has plugins/connectors + in-app volumes instead |
| Cloud | ✅ OneDrive/iCloud (real roots)/Dropbox/Nextcloud/ownCloud detection, online-only/always-keep badges, provider verbs, hidden/custom roots, no OAuth/sync engine | ✅ OneDrive and cloud-folder sync status, no online-only download for previews; no cloud OAuth engine | Rough parity; Kestrel has richer root/custom-root UI and tests |
| Phones / portable devices | ◐ MTP/portable devices deferred; system file manager fallback; Linux GVFS/gphoto discovery helper | ✅ USB phones/readers/cameras browse, copy/move/rename/delete within device limits, copy size refusal, cancels, device reset notices, incomplete-copy cleanup | **Arke leads**; explicit Kestrel deferral with fallback |
| In-app volumes / foreign filesystems | ✅ Unique Phase 15 read-only volume browser: GPT/MBR/APM/superfloppy parsing; FAT/exFAT/NTFS/ext4/ISO/UDF drivers in-process; APFS/HFS+ helper; admin scan/broker; safe FAT/exFAT write sessions; capability-gated ext4/HFS+/BitLocker/LUKS helpers (not shipped) | ❌ Relies on OS-mounted filesystems; BitLocker uses Windows dialog; APFS/HFS+ not browsable on Windows | **Kestrel unique lead** |
| WSL | ✅ Discovery, sidebar, launch, set-default, terminate, list/create/import/export/unregister, WSL paths + terminal | ✅ WSL distributions in sidebar/path bar; Linux preview specific rules | Kestrel has deeper WSL management |

---

### 4.11 Developer workflows: Git, rebase, merge conflicts and tooling

This was a focus of the owner request ("rebase, merge conflict … make hard developer things easy and interactive"). A file manager should not become a Git client, but it can remove the blind spots around working copies.

| Developer capability | Kestrel (after this pass) | Arke | Verdict / recommendation |
|---|---|---|---|
| Repository detection | ✅ Walks up from the current local folder, handles `.git` directories and `gitdir:` files/worktrees (case-insensitive `.git`, no external process) | ✅ Reads Git records (`.git` index/objects) and Subversion `wc.db`; never runs `git`/`svn`; handles submodules/worktrees and offline/cloud omissions | Both native/read-only. Arke covers Git + SVN and object-level comparison; Kestrel covers Git working copies + worktrees |
| Branch / HEAD | ✅ Branch name, detached HEAD short id, rebasing branch name recovered from rebase metadata | ◐ VCS marks focus on file status; branch/HEAD UI not documented | **Kestrel new strength** |
| In-progress operations | ✅ Merge, rebase, `git am`, cherry-pick, revert, bisect; rebase/am step + total ("Rebase 2 of 5", "Patch 1 of 3") | ◐ Conflict marks appear, but operation/step metadata is not described in features | **Kestrel new strength** |
| Merge/rebase conflicts | ✅ Unmerged index stages (1/2/3) parsed; marks per file (`bothModified`, `deletedByThem`, `deletedByUs`, `bothDeleted`), rollup badges on folders ("contains conflicts"), counts, **Show conflicts** selects conflicted top-level items in the folder | ✅ `Conflicted` status for items and folders, marks in every view, project folder mark | Kestrel gives conflict kind + actionable selection + operation context; Arke gives marks for everything plus committed/added/untracked |
| Changed files | ✅ Stat-dirty vs index cache (regular files whose size or mtime differs; intent-to-add entries); no content re-hash | ✅ Full status: unchanged, modified, added, untracked, conflicted, ignored; content compare only when timestamps alone differ; caches results | **Arke leads on status breadth/accuracy** (added vs modified vs untracked vs committed) |
| Security of VCS scanning | ✅ Never spawns `git`; reads HEAD/index/operation markers with size caps; split indexes and SHA-256 repos report unavailable instead of guessing; support is Git-only | ✅ Strong rationale: running `git` would execute repository-configured programs (hooks/filters/fsmonitor); native parser; network-linked gitdirs not followed unless repo is remote | Shared principle, independently implemented. Keep `git` execution out |
| UI placement | ✅ Read-only working-copy bar above the folder view: branch, operation chip, conflict/changed pills, **Show conflicts**, refresh; badges beside names in Details, List, Tiles, Content, Rows, Columns, Icons and Gallery; auto-refresh on folder load/focus/15 s while visible | ✅ Small marks after names across views, project folder mark; no bar consuming vertical space | Kestrel is more discoverable and actionable; Arke is quieter/more pervasive |
| Rebase / conflict resolution itself | ❌ Not performed — correctly left to Git/editor/AtlasGit | ❌ Not performed | **Recommendation:** keep Kestrel a viewer/launcher. Optionally add "Open conflicted file in editor" / "Open repo in AtlasGit" actions; never rewrite history from the file manager |
| Path/developer copy tools | ✅ Copy as absolute/relative/parent/quoted/Unix/file URL/Markdown, folder tree copy, copy path in command bar/context menus/Quick Look | ✅ Copy path (quoted, raw or forward-slash variants) | **Kestrel leads** on path formats + tree export |
| Terminal / editors | ✅ Detected editors/IDEs (VS Code, VS Code Insiders, Cursor, Windsurf, VSCodium, Sublime Text, Zed, IntelliJ IDEA, PyCharm, WebStorm, GoLand, CLion) and terminals; open selection/folder; Settings pointer | ✅ Open in Terminal, editor defaults via Windows shell, custom commands with `.exe/.bat/.cmd/.ps1`, PATH and environment variables | Kestrel stronger curated editor detection; Arke stronger user-defined command composition |
| Automation | ◐ Typed plugin API v1 and custom Actions; CLI open/settings; no external read/automation API of Arke's kind | ✅ External JSON automation API (list/read windows, tabs, selection, search, open folder, fill rename text) for launchers/scripts/AutoHotkey | **Arke leads** on scriptable control of a running instance |
| Custom commands/actions | ✅ Typed custom Actions with argv-safe templates (`{path}`, `{paths}`, `{name}`, `{dir}`), built-in actions, shell-mode warning, JSON import/export, confirmations | ✅ Custom commands with `{sources}`, `{file}`, `{dir}`, `{list}`, file-type/selection conditions, command palette and shortcuts, import confirmation | Rough parity; Arke's conditional visibility + `{list}` manifest file are nice future additions |

**Rebase/merge-conflict conclusion:** Kestrel's new bar makes a stopped rebase or merge immediately visible, labelled with step/total and conflict kinds, and selectable in one click; this covers the *awareness* half of the developer pain. The *resolution* half belongs to a Git client/editor — Kestrel should open the file/repo there rather than grow a rebase engine. Arke's VCS layer remains deeper for everyday status richness (SVN, added/untracked/committed), and is the model to follow when extending Kestrel's VCS module.

---

### 4.12 Customisation, context menus, automation and extensibility

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Toolbar customisation | ✅ Settings/overflow dialog: show/hide and up/down order for 20 toolbar items, label style Auto/Always/Never, reset; overflow menu keeps every command reachable | ✅ In-window layout editor: drag buttons/sidebar sections directly, hide, reset all, keyboard operable | **Arke's direct manipulation is more discoverable/fun**; Kestrel functional |
| Sidebar customisation | ✅ Show/hide sections, order via Settings; bookmarks; workspaces | ✅ Drag sections, Edit layout, hide individual drives/cloud/WSL, collapsed icon rail, settings/shelf/trash bottom row | Arke leads |
| Context menu | ✅ Kestrel-owned menus + full Windows shell commands (delta-only "Show more options"), consolidated Share/Actions/Quick Look/Tags/Developer submenus, Copy Path As, plugin actions, custom actions | ✅ Own fast menu with per-file-type ordering customizer, pin other programs' commands, own groups/submenus, icon row, Shift+right-click full menu, native Windows shell extensions isolated out-of-process | **Arke leads** on menu personalisation; Kestrel leads on cross-platform/custom actions/plugins |
| Plugin / extension model | ✅ Plugin API v1: validated manifests, five out-of-process runtimes (`node`, `python`, `pwsh`, `sh`, `executable`), argv arrays, timeouts, output caps, entry confinement, advisory permissions, action/preview/column/archive providers, sample plugins, Settings manager | ❌ Deliberately no plugins (stability/security reasoning); instead external integration API + custom commands; shell extensions never in-process | Different trade-offs. Kestrel should keep out-of-process rules and document lack of OS sandbox |
| Command palette | ✅ `Ctrl+Shift+P` / `Ctrl+K`: commands, settings, recent folders, Smart Folders, tags, bookmarks, workspaces, actions, `shell:`/path; recents; keyboard combobox | ✅ `Ctrl+Shift+P` every command; shortcuts rebindable; search syntax separate | Parity; Kestrel's palette additionally navigates tags/bookmarks/Smart Folders |
| Keybindings | ✅ Windows/macOS presets, rebindable action map, editor UI, reset/validate | ✅ Every shortcut rebindable, multiple keys per command, command palette, OS access-key conventions | Rough parity |
| Settings backup / migration | ✅ Export/import settings, schema migration, recovery backups, portable mode detection | ✅ Settings backup, portable mode, welcome presets, update highlights | Parity |

---

### 4.13 Accessibility, keyboard, languages and onboarding

| Feature | Kestrel | Arke | Verdict |
|---|---|---|---|
| Keyboard-first | ✅ Comprehensive keymaps, presets, F6/regions, shortcuts dialog, focus-trapped dialogs, test-covered | ✅ Every command reachable, F6/Shift+F6 areas, access keys aligned to Windows conventions, command palette + assignable shortcuts | Both excellent; Arke's native access keys are deeper on Windows |
| Screen readers | ✅ Live-region announcements, ARIA roles/names, axe-core Playwright checks; manual Narrator/NVDA/Orca passes still listed as QA | ✅ Windows UI Automation provider; checked with NVDA and UIA tools; F6 areas, read status line; some dialogs not yet checked | Kestrel stronger automated regression coverage; Arke stronger real screen-reader verification claims on Windows |
| High contrast / reduced motion / zoom | ✅ Forced-colors tokens, reduced-motion zeroing, 200 % layout checks, font scale | ✅ OS animation-off honoured, interface scale 80–150 %, text-only scaling, 500 px window | Rough parity; Arke more scaling/font flexibility |
| Languages | ◐ English only; all strings in `en.json` with typed keys and plural helper ready for translation (D-17) | ✅ 17 languages incl. CJK, RTL-name rendering, locale access keys/plurals, regional date/number formats | **Arke leads decisively**; biggest Kestrel ecosystem gap |
| Onboarding/help | ✅ First-run onboarding, What's new, F1 Help dialog, shortcut sheet, diagnostics, parity notes | ✅ Preset-driven welcome page with clips, post-update feature tour, Settings search | Arke more polished tour |

---

### 4.14 Reliability, security and privacy engineering

| Aspect | Kestrel | Arke |
|---|---|---|
| Threat model/audit | ✅ `docs/security/threat-model.md`, `docs/security/security-audit-2026-12-20.md`, local error logs, CSP, typed IPC, `security_tests.rs`, `scripts/security-audit.mjs` | ✅ `docs/system-changes.md` lists every file/registry change and undo, `SECURITY.md`, isolated shell-extension menu/thumbnail hosts, explicit network-access table |
| Operation safety | ✅ Path safety, zip-slip/bomb guards, conflict rollback, journal recovery, read-only clearing, typed errors, fault-injection tests | ✅ Fast-path safety guards (same-volume checks, bin ownership, cloud placeholders, group policy, read-only fallbacks, truncation checks), fault/tests at scale |
| Updates | ✅ Startup check, explicit download/install, host/repository allowlists, size/SHA-256 checks, Ed25519 manifest pipeline, Store redirect | ✅ Hourly check, background download, Minisign signatures, install on restart, route/proxy settings, never over metered connection |
| Privacy | ✅ No telemetry/accounts/ads; documentation of every network endpoint; opt-in indexing/Nearby Transfer | ✅ No telemetry/accounts/ads; network only for updates and locations user opens; documented |
| Permissions | ✅ Normal user at startup; per-operation helper after explicit confirmation; plugin permissions advisory (documented) | ✅ Never elevates itself; per-operation UAC/polkit; shell extensions isolated; no plugins by design |
| Test scale | Unit + integration + Playwright + real-runtime smoke scripts; specific counts in verification section | 3,770 Rust tests/test attributes, extensive Windows shell tests, CI across Windows/Linux |

---

### 4.15 Platforms, packaging, footprint and reach

| Dimension | Kestrel | Arke |
|---|---|---|
| OS floor | Windows 11 only (not Windows 10), Linux Tier 1 distros, macOS 11+ | Windows 10 1809+ and Windows 11, Linux preview |
| Installable formats | MSIX (Store), NSIS, MSI, standalone exe; AppImage/deb/rpm, Flatpak built locally, Snap template; universal `.app`/`.dmg` via script | Inno-style setup + portable x64/ARM64, Scoop, SourceForge mirror; Linux `install.sh`, `.deb`, `.rpm`, Arch package |
| Build/run dependencies | Node 24.24 (CI pin), pnpm 11, Rust 1.95, Xcode CLT on macOS, WebKitGTK 4.1 dev packages on Linux, WebView2 on Windows | Windows 10/11 + MSVC + rustup (cargo aliases); Linux build deps for preview |
| Binary/install size | MSIX ≈ 7.88 MiB; AppImage 82 MiB (bundled WebKit, Linux); release exe ≈ 16.3 MB | Setup ≈ 21.8 MB; portable exe ≈ 67.8 MB; ARM64 portable ≈ 56.5 MB |
| Runtime memory model | OS WebView multi-process tree: 466 MB WS / 193 MB private total (app process 41 MB WS / 13 MB private) | Native GPU UI: 319 MB working set for a 1,000,000-file folder (no idle figure documented) |
| Localization | English only | 17 languages |
| Docs surface | Plan, QA evidence, user guide, shortcuts, plugins, limitations, security audit, plan addenda | Features, design rules, architecture, benchmarks, system changes, search syntax, keyboard guide, integration API, FAQ, what-it-won't-do |
| Traction (2026-12-27) | Not assessed (local working tree) | 28.4k stars, 1.1k forks; press/community coverage listed in README |

---

## 5. Performance claims side by side (with caveats)

| | Arke's claim | Kestrel's claim |
|---|---|---|
| Copy | 20,011 files (154 MB) in 22.2 s vs Explorer 208.1 s; 8-thread `CopyFile2`, SSD-aware, SMB compression | 256 MiB copy at 95.3 % of native single-stream throughput (2,811.5 vs 2,950.9 MiB/s); 4 GiB at 1,457 MiB/s; 4-worker pool for sibling small files |
| Delete/Trash | 20k-file folder to Recycle Bin in 0.2 s vs 22.0 s; permanent delete 9.1 s vs 35.3 s | Native Recycle Bin via shell/desktop trash; crash-safe journal, undo, rollback; no fast-recycle claim yet |
| Open folder | 1M files: 2.5 s total process launch, 0.3 s from window to full list, 319 MB | 1k files first paint 92 ms p50; 100k NTFS scan 196 ms backend, UI virtualisation 33 rendered rows; 100k mock view mount ~520 ms |
| Search/index | Whole C: find in 3.4 s (Explorer none after 90 s); ReFS 1.3M indexed from scratch in 10.2 s vs Everything 118 s | 100,100 entries indexed in 97.2 s; IPC p95 3–146 ms and UI p95 50–186 ms across three query shapes on real WebView2 |
| Resource use | 319 MB for 1M-file folder | 466 MB WS / 193 MB private idle process tree; 0.0 % idle CPU |
| Measurement quality | Documented method, one main PC + one ARM PC, side-by-side vs Explorer, scripts/timers; company AV disclosed | P50/P95 budgets, raw JSON artifacts, real WebView2 + Chromium harness + gated benches; owner-approved budget revisions disclosed |

**Verdict:** both projects present unusually honest, methodology-backed numbers for hobby-scale file managers. Arke's headline wins are concentrated in Windows-native bulk I/O and whole-volume MFT indexing; Kestrel's in interactive latency, indexed search on 100k entries and cross-platform engine safety. They cannot be ranked on speed without a same-host benchmark.

---

## 6. What was implemented in this pass

### 6.1 Native read-only Git working-copy context

**Problem observed:** Kestrel could copy paths and launch editors/terminals, but a developer sitting in a conflicted rebase or merge had no clue in the file list. Arke solves this by reading Git/SVN records natively and marking items. Arke is AGPL, so nothing was copied; the implementation is independent.

**What was added**

1. **Tauri-free core module** `crates/kestrel-core/src/vcs.rs` (exported from `kestrel-core`):
   - `inspect(start: &Path) -> Option<VcsContext>` walks ancestors for `.git` (directory or `gitdir:` file, case-insensitive `.git`, worktrees supported; bare repositories are not working copies).
   - Reads `HEAD`, resolves symbolic/detached state and rebase branch names; detects `merge`, `rebase` (merge/apply backends), `am`, `cherry-pick`, `revert`, `bisect`, including step/total for rebase and `am`.
   - Parses `.git/index` versions 2, 3 and 4 (including v4 prefix-compressed paths and long names), stages 1/2/3 for unmerged entries, skip-worktree/intent-to-add/assume-valid flags, and rejects split indexes (`link` extension), SHA-256 repositories and oversized/corrupt indexes instead of guessing.
   - Reports stat-changed regular files (size or mtime seconds differ from the index cache, plus intent-to-add) as `changed`; ignores symlinks, submodules/gitlinks, directories/sparse entries and zero-mtime caches; never re-hashes contents.
   - Aggregates marks per top-level entry in the inspected folder: conflict wins over change, folders become `containsConflicts`/`containsChanges` with underlying counts, direct conflicts carry `bothModified`/`deletedByThem`/`deletedByUs`/`bothDeleted`.
   - All reads are bounded (metadata 256 KiB, index 128 MiB; malformed indexes fail closed). No process is spawned; no network; no hooks/filters/fsmonitor.
   - 12 Rust unit tests cover v2/v3/v4 parsing, long names, varint round-trips, split/corrupt rejection, conflict/variant mapping, folder aggregation, synthetic merge/rebase/unborn/worktree states, and real `git` merge-conflict + rebase-in-progress end-to-end runs (skipped if `git` is unavailable at test time; production never invokes it).

2. **Desktop command** `apps/desktop/src-tauri/src/vcs.rs`:
   - `get_vcs_context(path)` validates non-empty local paths (rejects URIs/archive schemes), runs `kestrel-core::vcs::inspect` on a blocking worker via `spawn_blocking`, returns typed errors; 2 tests. Registered in `lib.rs`; TypeScript `CommandMap`/client/mock updated (command-contract script reports 261 handlers/257 map keys).

3. **Frontend**
   - `stores/vcs.ts` caches contexts by normalised path, de-duplicates in-flight requests and refreshes after folder loads/focus/15 s intervals while the window is visible; failures silently hide the bar (optional metadata never interrupts browsing).
   - `components/browser/VcsContextBar.tsx` renders above local folder views inside `TabBody` (`BrowserWorkspace`): branch chip with tooltip repository root, operation chip, conflict/changed pills, clean state, **Show conflicts** (selects conflicted entries in the current folder), refresh button, unreadable-index/no-index notes; screen-reader label and reduced-clutter layout.
   - `components/browser/VcsEntryMark.tsx` adds compact **Conflict** / **Changed** marks beside names in Details, List, Tiles, Content, Rows, Columns and Icons (icon-only there) and Gallery metadata, with localized tooltips/aria labels carrying the reason and folder counts.
   - `lib/vcs.ts` centralises label mapping (operation, kind, counts) and `i18n/en.json` adds a complete `vcs.*` block.
   - Mock backend returns a demo merge context for `Documents/Projects` (conflicted `plan.md`, changed `notes.txt`) so the browser/e2e can exercise it without Tauri.

4. **Tests**: 12 Rust unit tests in `kestrel-core::vcs`, 2 desktop command tests, `lib/vcs.test.ts` (3 helper tests), `Vcs.test.tsx` (2 integration tests covering bar, badges, conflict selection, view switch, refresh), and `e2e/arke-adaptations.spec.ts`.

**Honest limits / next VCS steps:** Git only (no SVN); modified = index-stat dirty, not content hash; no untracked/added/committed/staged distinction yet; split index and SHA-256 repositories show "details unavailable"; operation detail lines like merge source branch are not shown. Next: SVN support only if a Tauri-free parser can stay safe/small; untracked detection via directory diff; staged-status via index-vs-HEAD comparison; open-in-editor/AtlasGit actions for conflicted files.

### 6.2 Administrator confirmation redesign

**Files:** `apps/desktop/src/components/operations/ElevationConfirmDialog.tsx` (new), `stores/operations.ts` (`pendingElevation`, `requestRetryElevated`, `cancelRetryElevated`, `confirmRetryElevated`), `OperationOverlays.tsx` (inline card removed; error prompt triggers store), `JobCenter.tsx` (Job Center uses the same flow), `DialogHost.tsx` (overlay condition), `i18n/en.json` (`operations.elevation.*`), `Phase5.test.tsx`.

**Behaviour:** any "Retry as administrator" action opens the modal first; Cancel/Esc/close leaves the error prompt intact and runs nothing; Continue calls the existing elevated retry path. The dialog names the operation, failing item, location and reason, explains the scope/decline/credential guarantees, notes the OS prompt, and uses the existing ShieldCheck warning-tone design language.

**Verification:** `Phase5.test.tsx` checks the dialog title/copy, item path, cancel path (dialog closes, error prompt remains) and confirm path, plus a Job Center scenario (operation/item/location/reason shown; cancel leaves the Job Center open and `pendingElevation` empty); the full Vitest suite and build pass.

### 6.3 README and assets

- New top section written in Arke's presentation style (centred logo/title/tagline/badges, hero picture with dark-mode source, Download table, `[!IMPORTANT]` trust callout, four-cell stat strip, Why/Features with image grid, Performance table + caveats, Install for three OSes, FAQ, What Kestrel won't do, Feedback, Supporting, Building, Code signing policy, Privacy, Acknowledgements, License).
- Everything from `## Other Libraries` to EOF is preserved **byte-for-byte** from the previous README (verified by string equality; 29,816 bytes).
- Seven fresh screenshots generated from the real app in browser/dev mode with seeded mock state, plus Kestrel logo SVG in `docs/assets/kestrel.svg`: `hero.png`, `home.png`, `git-merge-context.png`, `quicklook.png`, `dual-pane-dark.png`, `elevation-prompt.png`, `command-palette.png`.

---

## 7. Prioritised adaptation backlog

> **Execution playbook:** this section is the *what and why*. The ordered, numbered, owner-approvable implementation plan — with Core/Decision/Optional bundles, sub-steps, acceptance criteria, tests and an owner decision register — lives in [`docs/priority-roadmap.md`](priority-roadmap.md). Use that file to say “Start Phase 1”; use this section for the underlying evidence.

| Priority | Arke capability | What Kestrel could adapt | Effort / risk | Recommendation |
|---|---|---|---|---|
| P1 | Fast copy/recycle engineering | Benchmark Kestrel copy vs native on 20k small files; consider raising small-file pool/worker scheduling and Windows `CopyFile2` path; prototype safe folder-rename Recycle Bin with Arke-level guards (ownership, quota, policy, cloud, sync, read-only fallback) only behind fault injection + real-vault tests | High / high | Do the benchmark first; adopt only proven changes. Never bypass OS policy or quota prompts |
| P1 | VCS depth | Extend native Git module: untracked/added/staged/committed status, object-accurate modified check, conflict "open in editor" actions; consider SVN; keep no-`git`-execution rule | Medium / medium | High developer value; builds directly on delivered module |
| P1 | Shelf | Persistent staging area in sidebar: collect items across folders via context menu/drag, copy/move into current folder, open as list, clear; add persistence + keyboard commands | Medium / low-medium | Strong workflow feature; fits existing clipboard/ops/DnD stores |
| P1 | Bulk Recycle Bin/delete speed UX | If fast recycle is not adopted, at least show clear progress/speed for native bulk Trash and avoid UI stalls; test 20k-file delete on real Windows | Low-medium | Pair with benchmark |
| P2 | Layout editor direct manipulation | Drag handles in the in-window toolbar customizer and sidebar order list, plus "Edit layout" mode and Reset all; reuse existing settings arrays | Medium / low | Satisfies "make layout easy and interactive" without new state model |
| P2 | Dialog copy rules | Adopt Arke-style rules: verb-named titles, sentence case, ellipsis only when input follows, "what happens" blocks for destructive/irreversible actions, audit all generic titles | Low / low | Fast quality win across Settings/Errors |
| P2 | Per-pane tabs + inline pane compare | Give each split side its own tab strip; render compare/sync marks inline on the current folder pair with "Select differences" from Power Tools logic | Medium-high / medium | Valuable for heavy dual-pane users |
| P2 | Photos masonry + Recycle Bin view | Add Photos-style uncropped masonry to Gallery hub; add thumbnail/sort/live refresh to Trash view | Medium / low-medium | Visual upgrade with modest risk |
| P2 | Search similarity/wildcards | Add Arke-style `'exact`, `*`/`?` wildcards, relative date and comma lists to the query language; add "Similar results" fuzzy fallback when exact matches are empty | Medium / medium | Makes search friendlier without weakening typed tokens |
| P2 | Personalisation | Add pure-black OLED theme, optional background tint/image, selectable installed UI font and independent text-size scale | Medium / low-medium | Addresses the visual "spacious/clean/beautiful" ask beyond docs |
| P2 | Clipboard-as-file | Paste clipboard image/text as a new file in the current folder (through Rust clipboard where WebView permissions differ) | Low-medium / medium | High-frequency small feature |
| P3 | Context-menu customizer | User reorder/pin of Kestrel categories + pinned third-party commands, custom groups; keep shell enumeration isolated | High / high | Enterprise/power-user win; large surface |
| P3 | Automation API | Local read-only JSON interface for launchers/scripts to query active folder/selection and open Kestrel at paths | Medium / medium-high | Useful, needs threat model + opt-in |
| P3 | Built-in remote locations | SFTP/WebDAV/FTP location providers (or richer plugin provider contract) with credential-manager-backed profiles | High / high | Arke has experimental support; Kestrel has plugin/volume architecture |
| P3 | Full-drive live index | Optional elevated OS-service index (NTFS MFT/USN) with strict privacy defaults | Very high / very high | Keep parked; conflicts with opt-in privacy and adds privileged service surface |
| P3 | Localization | Translate `en.json` into priority languages, locale-aware numbering/dates, RTL layout readiness | Medium-high / low risk | Biggest ecosystem gap; needs translator/owner decisions |
| P3 | Phone/MTP | Native portable-device provider with size pre-checks, transfer limits and cleanup | High / medium-high | Currently documented fallback to system file manager |
| P3 | ZIP editing | Atomic edit-in-place for ZIP (add/rename/delete inside archive) using existing archive writer with temp+rename | Medium-high / high risk | Useful but must preserve security guarantees and conflict semantics |

---

## 8. What Kestrel should not copy

| Arke approach | Why not for Kestrel |
|---|---|
| Re-platforming UI to GPUI | Kestrel's cross-platform Tauri 2 + React stack is its main delivery advantage; a GPUI rewrite would discard three-OS UI, accessibility and test infrastructure. Arke's own Linux support is a preview and it has no macOS port |
| Copying AGPL-3.0 source or locale/doc text | Incompatible with Kestrel's MIT distribution and copyright; ideas and public behaviour can be independently implemented, code and prose cannot |
| Auto-running `git`/`svn` on folder open | Security: repository config can cause hooks/filters/fsmonitor execution. Our VCS module reads records only |
| Default whole-drive MFT service | Requires admin-installed service, NTFS-specific code, and conflicts with Kestrel's opt-in privacy stance; ReFS/Linux paths multiply QA surface |
| Self-elevating or silently staging operations as admin | Violates Kestrel's "normal rights, per-operation helper, explicit confirmation" model and user trust |
| Native Windows shell deep takeover (Start/taskbar/desktop, aggressive Win+E hooks) | High support/security burden, explicitly out of Kestrel's scope (reversible verbs/handler only); Arke itself documents Windows rollout limits |
| In-window fast Recycle Bin without equivalent guarantees | Kestrel has no errant-file safety net as broad as Arke's Windows-specific bin/quota/policy logic yet; a bug could permanently delete data or leave broken `$I` records. Needs guarded prototype + extensive tests first |
| Bundled office suite, browser engine or home-grown video codec | Kestrel deliberately relies on WebView content handlers, PDF.js, optional external adapters; keeps size/attack surface lower |
| Aggressive automatic update install while the user is away | Kestrel's model is explicit download/install with signed manifest checks; avoids surprise restarts |
| 17 machine-translated locales with long-term compatibility promises | Translation must be deliberate; Kestrel externalised strings first (D-17) rather than shipping low-quality translations |
| Massive default toolbar/context surfaces without onboarding | Kestrel already has this risk; Arke's minimal/quiet defaults and progressive discovery are a better guide than adding more visible controls |

---

## 9. Licensing and clean-room

- **Arke** is © 2026 Koimsurai, licensed **AGPL-3.0-only** with additional terms under section 7 (`NOTICE`), plus `TRADEMARK.md` restricting modified distributions' names/logos. Its source files carry AGPL headers.
- **Kestrel** is **MIT** licensed. Incorporating Arke source code (even small snippets) into Kestrel would create AGPL obligations incompatible with distributing Kestrel under MIT alone.
- This review was clean-room: the Arke repository was cloned to a temporary directory and read for behaviour, design rules and benchmark claims only. Nothing from Arke's source, assets, locale catalogs or documentation prose was copied into Kestrel. The new Git context module, elevation dialog, README and screenshots were authored independently from public concepts (read-only VCS context, clear operation-named permission prompts, README layout conventions).
- Arke's README structure and the idea of a logo/tagline/badges/feature-grid/performance/FAQ/trust sections are functional presentation patterns; Kestrel's text, numbers, images and branding are its own. Arke is credited in `README.md` and this document.
- Third-party crates/npm packages used by Kestrel remain under their own licenses (see `docs/legal/third-party.md` and the generated SBOM). Any future crate borrowed from Arke's dependency graph (for example a 7z/GPUI-adjacent crate) must be license-checked against Kestrel's MIT distribution before adoption.

---

## 10. Verification and evidence

### Kestrel checks run for this pass (2026-12-27)

- **Frontend lint/format:** `pnpm exec biome check .` — 322 files checked; exit 0, one pre-existing warning in the untracked `scripts/verify-command-contract.mjs` (comma operator, not touched by this pass).
- **Frontend types/tests/build:** `pnpm --filter @kestrel/desktop typecheck` clean; `pnpm --filter @kestrel/desktop test` — **52 files / 303 tests passed**; `pnpm --filter @kestrel/desktop build` — production build succeeded.
- **Playwright e2e:** `pnpm --filter @kestrel/desktop test:e2e` — **59 passed, 6 skipped, 2 failed**. The two failures are the documented host-only visual comparator problem (`Class constructor Inflate cannot be invoked without 'new'`) on Node v27 alpha for `phase3-visual.spec.ts` and `phase7-visual.spec.ts` (already recorded in `docs/qa/performance.md`, line 151, for previous passes); the new `e2e/arke-adaptations.spec.ts` passed, and no visual baseline was changed by this pass.
- **Rust — Windows 11 x64:** `cargo fmt --all -- --check` clean; `cargo clippy --workspace --all-targets -- -D warnings` clean; `cargo test --workspace` — **533 passed, 0 failed, 2 ignored** across 22 non-empty suites.
- **Rust — WSL2 Ubuntu 24.04 (targeted sync of the working tree to `/home/rajat_malik/kestrel-linux`):** `cargo fmt --all -- --check` clean; `cargo test -p kestrel-core vcs` — 12 passed; `cargo test -p kestrel-desktop vcs` — 2 passed; `cargo clippy -p kestrel-core -p kestrel-desktop --all-targets -- -D warnings` clean. Full workspace Linux test run was not repeated in this pass.
- **Contracts:** `node scripts/verify-command-contract.mjs` → `COMMAND_CONTRACT_OK (261 Rust handlers, 257 CommandMap keys, 261 invoked commands)`.
- **README footer:** equality check against the pre-edit `## Other Libraries` tail passed (29,816 bytes unchanged).
- **Manual capture:** seven fresh screenshots generated from the running Vite app with seeded mock state; the elevation screenshot was produced by triggering the mock `ACCESS_DENIED` fault and opening the real confirmation dialog.

### Files added or changed for this work

| Area | Files |
|---|---|
| Git context (Rust) | `crates/kestrel-core/src/vcs.rs`, `crates/kestrel-core/src/lib.rs`, `apps/desktop/src-tauri/src/vcs.rs`, `apps/desktop/src-tauri/src/lib.rs` |
| Git context (TS/UI) | `apps/desktop/src/lib/ipc/types.ts`, `apps/desktop/src/lib/ipc/client.ts`, `apps/desktop/src/lib/ipc/mock.ts`, `apps/desktop/src/stores/vcs.ts`, `apps/desktop/src/lib/vcs.ts`, `apps/desktop/src/components/browser/VcsContextBar.tsx`, `VcsEntryMark.tsx`, `BrowserWorkspace.tsx`, `DetailsView.tsx`, `ListView.tsx`, `TilesView.tsx`, `ContentView.tsx`, `RowsView.tsx`, `ColumnsView.tsx`, `IconsView.tsx`, `GalleryView.tsx`, `apps/desktop/src/components/icons.tsx` |
| Elevation prompt | `apps/desktop/src/components/operations/ElevationConfirmDialog.tsx`, `OperationOverlays.tsx`, `JobCenter.tsx`, `apps/desktop/src/stores/operations.ts`, `apps/desktop/src/components/shell/DialogHost.tsx` |
| Strings | `apps/desktop/src/i18n/en.json` (`vcs.*`, `operations.elevation.*`) |
| Tests | `apps/desktop/src/lib/vcs.test.ts`, `apps/desktop/src/components/browser/Vcs.test.tsx`, `apps/desktop/src/components/browser/Phase5.test.tsx`, `apps/desktop/e2e/arke-adaptations.spec.ts` |
| Docs/assets | `README.md` (top rewritten, footer preserved), `docs/arke-comparison.md`, `docs/priority-roadmap.md` (prioritised phase playbook), `docs/assets/kestrel.svg`, `docs/screenshots/{hero,home,git-merge-context,quicklook,dual-pane-dark,elevation-prompt,command-palette}.png` |
| Plan/changelog | `KESTREL-PLAN.md` parking-lot/evidence line, `CHANGELOG.md` Unreleased entry |

### Arke sources consulted (all paths relative to `Koimsurai/Arke@cbfdc017`)

`README.md`, `Cargo.toml`, `docs/README.md`, `docs/features.md`, `docs/design.md`, `docs/architecture.md`, `docs/benchmarks.md`, `docs/search.md`, `docs/system-changes.md`, `docs/what-arke-wont-do.md`, `docs/faq.md`, `docs/keyboard.md`, `docs/integration.md`, `docs/onboarding-presets.md`, `crates/app/locales/*.yml`, `crates/lang/src/lib.rs`, `crates/ui/src/theme.rs`, `crates/ui/src/components/dialog.rs`, `crates/app/src/explorer/elevate.rs`, `crates/app/src/explorer/compare.rs`, `crates/app/src/explorer/confirm.rs`, `crates/app/src/explorer/ops/batch_names.rs`, `crates/platform/src/windows/fast_copy.rs`, `crates/platform/src/windows/fast_recycle.rs`, `crates/core/src/vcs.rs`, `crates/indexd/src/*`, `crates/app/src/explorer/view/*` (mark/badge integration references), `docs/architecture.md`, `.github/assets/*`.

### Kestrel sources consulted

`AGENTS.md`, `KESTREL-PLAN.md`, `README.md`, `CHANGELOG.md`, `docs/qa/performance.md`, `docs/qa/phase14-verification.md`, `docs/qa/phase15-verification.md`, `docs/qa/macos-verification.md`, `docs/qa/parity-audit.md`, `docs/qa/implementation-gap-audit-2026-12-26.md`, `docs/limitations.md`, `docs/user-guide.md`, `docs/shortcuts.md`, `docs/plugins.md`, `docs/faq.md`, `docs/security/threat-model.md`, `docs/legal/privacy.md`, `docs/legal/third-party.md`, `crates/kestrel-ops/src/{engine,fs_ops,elevation,worker_pool}.rs`, `crates/kestrel-search/src/*`, `crates/kestrel-power/src/plugins.rs`, `apps/desktop/src/styles/tokens.css`, `apps/desktop/src/components/shell/AppShell.tsx`, `CommandBar.tsx`, `StatusBar.tsx`, `apps/desktop/src/components/operations/OperationOverlays.tsx`, `JobCenter.tsx`, `apps/desktop/src/lib/ipc/mock*.ts`, and the new files listed above.

---

*End of comparison. Keep this file updated as Arke and Kestrel evolve; re-check Arke's licence and release commit before reusing any idea.*
