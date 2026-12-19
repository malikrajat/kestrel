# Phase 14 verification — Post-1.0 power features (parking lot)

- **Date:** 2026-12-17
- **Scope:** `KESTREL-PLAN.md` Phase 14 items **14.01–14.10** (optional post-1.0 features; not a v1.0 gate).
  Items 14.01–14.08 and 14.10 are delivered locally; **14.09 remains unchecked/partial** (Flatpak/Snap
  templates only, ARM64 guidance without hardware verification, translations deferred under D-17, memory
  stretch goal not met). 13.05/13.09/13.11 remain pending owner/external items and are unchanged by Phase 14.
- **Windows host:** Windows 11 Pro build 26300 x64 (Intel i7-10850H, 32 GB RAM, SSD, 125% display scale →
  1024 CSS px at 1280×800), same reference host as Phase 13.
- **Linux verification host:** WSL2 Ubuntu 24.04 (`/home/rajat_malik/kestrel-linux`, rustc/cargo 1.100.1, Node
  24.24.0, pnpm 11.5.1).
- **Supporting docs:** [`../plugins.md`](../plugins.md), [`../adr/ADR-011-phase14.md`](../adr/ADR-011-phase14.md),
  [`../release/build.md`](../release/build.md), [`performance.md`](performance.md),
  [`../../packaging/`](../../packaging/), sample plugins in [`../../plugins/samples/`](../../plugins/samples/).
- **Repository state:** all changes left uncommitted/untracked in the working tree per `AGENTS.md`; no commits,
  tags or pushes were created.

## Item evidence

| Item | Status | Evidence |
|---|---|---|
| **14.01** Dual pane / split view | ✅ Delivered | Browser store (`stores/browser.ts`) adds pane assignment per tab, per-pane active tab, horizontal/vertical orientation, clamped integer split ratio, linked navigation, pinned-state-aware close/adopt/reorder, `copyMoveToOtherPane`, and session serialization (`WindowSession`/`TabSession` in `browser_data.rs` + TS). `BrowserWorkspace.tsx` renders two independent pane surfaces with focus regions, responsive minimum widths and a keyboard-resizable ARIA separator; `TitleBar.tsx` shows pane tab strips. Shortcuts: `Ctrl+Shift+D` split toggle, `Ctrl+Shift+Left/Right` pane switch, `F5` copy / `F6` move to other pane (rebindable), `Ctrl+R` refresh. Existing drag/drop, sidebar/tree, command bar and context menus work inside each pane. Evidence: `Phase14.test.tsx` test 1 (independent navigation, linked navigation, copy to other pane, pinned tabs, session fields); `e2e/phase14.spec.ts` scenario 1 (split, secondary pane navigation, pane focus, close split); keymap unit tests. |
| **14.02** Command palette | ✅ Delivered | `SearchCommandPalette.tsx` opens with `Ctrl+Shift+P` / `Ctrl+K`; `lib/palette.ts` fuzzy-scores commands, Settings sections, recent folders, Smart Folders, tags, bookmarks, workspaces, custom actions and `Go to path` (paths, `shell:` aliases, allowlisted env vars); shows shortcuts and categories; persists up to 8 recent commands; fully keyboard-driven combobox/listbox (`aria-activedescendant`) with `registerPaletteCommand` registry seam. Evidence: `lib/phase14.test.ts` fuzzy/registry/recent tests; `Phase14.test.tsx` test 2 (commands, settings section, `shell:Downloads`, recents); e2e scenario 1 (open/search/run/recent). |
| **14.03** Batch rename | ✅ Delivered | Tauri-free `crates/kestrel-power/src/batch_rename.rs`: pure plan preview + execution; plain/regex find-replace with capture groups; template tokens `{original}`, `{name}`, `{ext}`, `{date}`, `{yyyy}`, `{mm}`, `{dd}`, `{n}`, `{nn}`, `{nnn}`, `{nnnn}`; case modes; extension inclusion; start/step numbering; Windows reserved-name/character validation; duplicate/conflict/pre-existing detection; two-phase execution and undo record. Frontend `BatchRenameDialog.tsx` shows live preview/status/conflicts, executes and undoes; context menu + shortcut `Ctrl+Shift+F2`. Evidence: 3 Rust unit tests in `batch_rename.rs`; `Phase14.test.tsx` test 3; e2e scenario 1 (replace, rename 1 item, undo); mock parity. |
| **14.04** Advanced Quick Actions | ✅ Delivered | Tauri-free `advanced_quick_actions.rs` (pure-Rust crop/resize/rotate/format conversion/quality + canvas markup save via PNG data; native PCM WAV trim; optional `ffmpeg` trim/convert with stream-copy vs re-encode, quality, clear missing-ffmpeg error; `KESTREL_FFMPEG` override) and `pdf_ops.rs` (pure-Rust page count, merge, split ranges, extract pages, text watermark + page numbers; encrypted/oversize rejection; valid rebuilt page tree/xref). All writes atomic with Save a Copy (conflict-safe name) / Replace and exact-byte undo. Frontend `AdvancedQuickActionsDialog.tsx` exposes image/PDF/media panels with inline ffmpeg status, source/range/XSS-safe text inputs; create-PDF-from-images already shipped in 12.05 reuses the same undo path. Evidence: 3 Rust tests in `advanced_quick_actions.rs` + 2 in `pdf_ops.rs`; `Phase14.test.tsx` test 5 (image transform/markup/undo, PDF extract/mark, media trim/convert + missing ffmpeg alert); e2e scenario 1 (image rotate/resize/save markup/undo). |
| **14.05** Power tools | ✅ Delivered | `PowerToolsDialog.tsx` + Tauri-free engines: duplicate finder (size buckets + SHA-256, hardlink/symlink awareness), checksum generator/verifier (CRC32 + SHA-256, manifest write/verify), folder compare / two-way sync **preview** (read-only, content hash, state + suggested actions), disk usage treemap data, bulk metadata/tag editor, file split/join (natural order, checksum verify, optional delete-parts undo restores output and parts), secure delete with overwrite/rename/unlink, confirm gate and explicit no-SSD-guarantee disclaimer, and Copy to…/Move to… destination picker delegating to the operations engine. Evidence: 14 Rust unit tests across `duplicates`, `checksums`, `folder_compare`, `disk_usage`, `file_split`, `secure_delete`, `undo_store` (plus 11 in advanced Quick Actions/PDF/batch rename/plugins); `Phase14.test.tsx` test 4 (all tabs incl. manifest write, split/join/undo, secure delete, bulk metadata); e2e scenario 1 (duplicates, checksum mismatch, compare, disk treemap, split, secure disclaimer); copy-to dialog in test 5. |
| **14.06** Extension / plugin API | ✅ Delivered (manager test harness; main-UI provider wiring parked in 14.10) | Tauri-free `plugins.rs`: API v1 manifests under `<config>/plugins/<id>/plugin.json`, strict id/entry/args/extensions validation, entry confinement (canonical path must stay inside plugin folder), six runtimes (`node`, `python`, `pwsh`, `sh`, `executable`) launched out-of-process with argv arrays (no shell), closed stdin, 15 s default timeout (100 ms–120 s clamp), 64 KiB stdout/stderr caps, max 256 items, exported `KESTREL_PLUGIN_*` env, validated advisory permission list (`filesystem:read`, `filesystem:write`, `process:spawn`, `network`, `clipboard`). Actions, preview/column/archive providers runnable through typed commands + mock; sample plugins `sample.hello` and `sample.notes-preview` embedded via `samples.json`; Settings → Plugins manager installs samples, lists valid/error state + permissions, toggles, removes, runs actions and tests preview/column/archive providers; `docs/plugins.md` documents API, security model, versioning and samples. **Limitation:** plugins are exercised from the Plugins manager/API and palette registry seam; automatic insertion into item context menus/Quick Actions, Quick Look preview rendering by extension, Details columns and archive browsing are not wired yet. Evidence: 3 Rust plugin tests (manifest validation/escape/unknown permissions/duplicate ids, sample install + action + provider execution, timeout); `Phase14.test.tsx` test 6 (install samples, permissions shown, action output, preview provider, manager API logs); e2e scenario 2. |
| **14.07** Deferred providers and integrations | ✅ Delivered (external-tool/device live runs documented manual) | Shared DTO/parsers in `kestrel-core::phase14`; Windows `kestrel-platform-win::phase14` parses `%APPDATA%\Microsoft\Windows\Libraries\*.library-ms`, enumerates non-filesystem shell namespace items via PowerShell `Shell.Application` namespace 17 (open via `explorer.exe` fallback), adds WSL distro set-default/terminate/launch terminal management, and an optional Windows Search `SYSTEMINDEX` connector; Linux `kestrel-platform-linux::phase14` discovers GVFS MTP/gphoto mounts under `$XDG_RUNTIME_DIR/gvfs` (open via `xdg-open`), exposes Tracker 3 / Recoll CLI connectors with availability/errors, and accepts `nfs://` network paths alongside existing GVFS schemes. Providers Settings panel shows Libraries, portable devices, connector availability/search and WSL section; This PC hub shows Libraries + portable devices; network dialog accepts `sftp://`/`nfs://`/WebDAV placeholders. Cloud OAuth adapters intentionally omitted per D-06. **Caveat:** live physical MTP device, real Tracker/Recoll/Windows Search index and mutating WSL commands were not executed on this host (mock/e2e + availability/error paths + pure parser tests only); Windows Search/PowerShell bridge requires an interactive Windows user session. Evidence: platform/admin parser tests (core + platform crates), `Phase14.test.tsx` test 6 (libraries, mock portable device, index search mock, `sftp://` dialog, hubs), e2e scenario 2. |
| **14.08** UX extras | ✅ Delivered (with noted scope limits) | Workspaces (save/open/delete tab snapshots in `extras.workspaces`, palette entries), pinned tabs (session field, icon, cannot close while pinned), clickable `~` home breadcrumb + `shell:` alias/env variable expansion in address bar and backend `resolve_path_input` (allowlisted variables only), enriched editable address suggestions (aliases/env/bookmarks), folder color/icon glyph/label palette persisted via metadata customization, icon themes (`system`/`colorful`/`monochrome` → `data-icon-theme` CSS grayscale/stroke/saturation treatment), keybinding editor GUI (validate/record/type/reset, override resolution ahead of presets incl. new actions), extra toolbar customizer IDs, sidebar bookmarks (add/remove, palette entries), and named view presets saved/applied from View Options/Extras, plus existing per-folder view memory. **Limits:** icon themes are visual CSS treatments, not installable icon packs; view presets are global named presets applied on demand (binding a default preset to each folder is parked in 14.10). Evidence: `Phase14.test.tsx` tests 1, 3, 5, 6 (session, shell/env suggestions, folder appearance, keybinding validation/reset, icon theme attr, workspace/view preset, bookmark add); e2e scenarios 1 & 2; `lib/phase14.test.ts`. |
| **14.09** Platform extras | 🟡 Partial — left unchecked | Delivered: Flatpak manifest template (`packaging/flatpak/app.kestrel.desktop.yml` + desktop/metainfo/icon install), Snap template (`packaging/snap/snapcraft.yaml` + `gui/kestrel.desktop`/`gui/kestrel.png`), ARM64 build guidance + `scripts/build-msix.mjs --arch arm64` target-directory/`--target` support, `docs/release/build.md` sections, performance follow-up note in `docs/qa/performance.md`. **Not done / unverified:** Flatpak/Snap were syntax-YAML-parsed only — `flatpak-builder`/`snapcraft` are unavailable here, so no flatpak/snap build, AppStream validation for the Flatpak metainfo, install or launch test; no ARM64 hardware/build was executed; Windows 11 future shell integration updates were not needed/changed; Linux desktop polish is inherited from Phase 13; additional languages/translations remain deferred under D-17 (English-only); memory-below-100 MB stretch goal is not met (466 MB WS / 193 MB private measured Phase 13). |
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
- Not run (tools/hardware unavailable): real Flatpak/Snap builds, Windows ARM64 build/MSIX pack, Release
  build + real Tauri app smoke for Phase 14 commands (mock/Playwright + Rust tests cover the logic).

## Residual / manual QA and known limitations

- **Plugins:** main-UI integration (context-menu actions, Quick Look preview provider rendering, Details
  column providers, archive provider browsing) is not done — the manager executes all kinds and the palette
  registry seam exists. Permission list is advisory; plugins run as the user with no OS sandbox. Live sample
  execution was verified via mock UI/e2e and Rust tests (`node` runtime if present on PATH).
- **External providers:** real MTP/portable device enumeration (Windows PowerShell bridge needs an interactive
  desktop session), GVFS MTP mounts, live Tracker/Recoll/Windows Search index queries, and WSL distro
  management commands (set-default/terminate/launch) require manual verification on appropriately configured
  machines; they were not executed here.
- **Media:** ffmpeg-dependent trim/convert (non-WAV formats) needs ffmpeg on PATH or `KESTREL_FFMPEG`; only
  native PCM WAV trim is fully self-contained. Format/codec support is ffmpeg-dependent.
- **Secure delete:** best-effort overwrite only; UI and result text include the explicit SSD/CoW/snapshot
  disclaimer.
- **Folder compare:** preview-only; applying a two-way sync is not implemented.
- **14.08 scope limits:** icon themes are CSS visual treatments, not third-party icon packs; view presets are
  global named presets, not per-folder default bindings.
- **14.09:** Flatpak/Snap templates are unbuilt/unvalidated; ARM64 builds are guidance only; translations are
  deferred under D-17; memory-below-100 MB stretch is unmet. 13.05/13.09/13.11 remain pending owner/external
  actions as previously documented; repository remains uncommitted with no push/tag/publish.
