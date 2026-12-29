# Phase 0 decision log

- **Date opened:** 2026-12-15
- **Owner:** Rajat
- **Status:** Recommended defaults applied for Phase 1 start, pending explicit owner confirmation/override.
- **Rule applied:** `KESTREL-PLAN.md` Section 0.1/first decision table: *"If left blank / if you do not change a decision, the recommendation is used."* Every row below uses the recommended option unless the owner edits this file or the plan's Section 2 "Your decision" column. Changing a decision here is a one-line edit; no silent behaviour change.

## D-01 … D-17 resolutions

| ID | Decision | Resolution applied | Alternatives / notes | Status |
|---|---|---|---|---|
| D-01 | Application stack | **Tauri 2 + Rust + React + TypeScript** (ADR-001) | Avalonia/.NET; Qt 6/QML; native Rust GUI | Accepted (default); provisional until 1.18 spike review |
| D-02 | Linux support tier | Tier 1: Ubuntu LTS 24.04+ and Fedora Workstation; Tier 2: Debian stable, Arch, openSUSE. Wayland first, X11 also supported. | Ubuntu-only is less work but narrower | Accepted (default) |
| D-03 | Default keymap | Ship both presets; default to **Windows/PC preset** on Windows and Linux; offer **macOS-style preset** in onboarding and Settings. | Universal hybrid preset (more conflicts) | Accepted (default) |
| D-04 | Visual direction | **Native-adaptive**: same layout everywhere; Windows 11 Fluent-like polish on Windows, clean neutral Linux styling; original icons, no Apple/Microsoft asset copying. | Single Apple-like or Windows-like look everywhere | Accepted (default) |
| D-05 | Tag storage | Local SQLite is source of truth; optional portable sync to NTFS ADS / Linux xattrs **off by default**; JSON export/import. | Portable sync on by default | Accepted (default) |
| D-06 | Cloud scope | Detect sync roots and use local files + provider shell verbs. No cloud OAuth/sync engine in v1.0. | Provider APIs later (Phase 14) | Accepted (default) |
| D-07 | AirDrop equivalent | Ship **Nearby Transfer** (LAN, opt-in, encrypted, pairing code) in Phase 12 before 1.0. | Move to Phase 14 if schedule slips | Accepted (default) |
| D-08 | Office preview fidelity | Best-effort extraction for OOXML/ODF, plus optional LibreOffice adapter if installed; otherwise metadata card + Open. Never bundle an office suite. | Metadata-only; or defer extraction | Accepted (default) |
| D-09 | Windows default file-manager integration | Opt-in shell verbs; optional reversible folder handler; document taskbar/Start limits clearly. | No shell extension at all; aggressive hijack | Accepted (default) |
| D-10 | Indexing defaults | Index names/metadata/tags of user folders by default; **content indexing off** until opt-in; full-drive indexing opt-in. | Metadata-only always; content on by default | Accepted (default) |
| D-11 | Telemetry | None. Local logs only; updates checked manually or on a schedule; diagnostics exported only on user action. | Opt-in anonymous crash reports later | Accepted (default) |
| D-12 | Dual pane, command palette, batch renamer, power tools | Post-1.0 in Phase 14. | Promote into v1.0 | Accepted (default) |
| D-13 | Name, icon, license, identifiers | Working title "Kestrel" until trademark check; original icon; **MIT** license for app (third-party notices included); bundle ID `app.kestrel.desktop`. | GPL-3.0; proprietary; another name | Accepted (default) |
| D-14 | Arm64 builds | x64 is Tier 1 for v1.0; Windows Arm64 best-effort; Linux Arm64 post-1.0 unless requested. | Make Windows Arm64 Tier 1 | Accepted (default) |
| D-15 | Code signing and auto-update | Windows Authenticode + signed update manifests; Linux packages signed; stable + opt-in beta channels. | Unsigned builds; no auto-update | Accepted (default); signing keys deferred to Phase 13 |
| D-16 | Installer formats | Windows NSIS + MSI; Linux AppImage + deb + rpm; optional portable ZIP/tar. | Flatpak/Snap in Phase 14 | Accepted (default) |
| D-17 | App language for v1.0 | English UI, fully externalized strings and locale-aware formatting so translations can be added later. | Second language before 1.0 | Accepted (default) |

## 0.03 Platform matrix and test reference machines

See `docs/qa/reference-machines.md`. Summary: Windows 11 x64 is Tier 1; Linux Tier 1 = Ubuntu 24.04+ (Wayland first, X11 also) and Fedora Workstation; Arm64 decisions follow D-14.

## 0.04 Parity translation and accepted gaps

- Sign-off: **approved as recommended defaults on 2026-12-15** (owner may edit; gaps list remains open for final formal sign-off in Phase 12.09).
- Apple-only capabilities translated per Appendix B.1: AirDrop → Nearby Transfer (Phase 12); iCloud Drive/sharing → detect iCloud for Windows sync root only, no Apple account login or API calls (Phase 10); Spotlight → own SQLite FTS index (Phase 8); Finder tags → own tag system (Phase 6); Finder aliases → `.lnk` / `.desktop` link / symlink unified alias model (Phase 11); Quick Look/Quick Actions → built-in overlay + actions (Phases 7, 12, 14); Time Machine/versions → native "Previous Versions"/version-history shell verbs only (Phases 6, 9).
- Explicitly out of scope: macOS build/testing, Handoff/Continuity/Universal Clipboard/iPhone Mirroring/Sidecar/Messages/FaceTime, Apple proprietary protocols, cloud sync engine/accounts/telemetry/ads, Microsoft 365/Copilot account features, bundled office suite, RAR creation, disc burning, Cover Flow, Stationery Pad, secure-erase promises.
- Accepted v1.0 gaps (pending Phase 12.09 formal audit): see `KESTREL-PLAN.md` Appendix B.3.

## Phase 1 closure addendum (2026-12-15)

- D-01 (Tauri 2 + Rust + React + TypeScript) **retained**: Phase 1 spike S1–S6 passed (see
  `docs/qa/tauri-spike-results.md`); no Avalonia fallback needed.
- Implementation decisions taken during closure (owner may override):
  - Built-in Windows shell verbs are invoked through **canonical ANSI verb strings** (`copy`, `cut`, `delete`,
    `properties`, `open`, `edit`, `print`, `link`, `copyaspath`, `share`, `previousversions`) resolved from the
    enumerated menu label; numeric `MAKEINTRESOURCEA(id)` remains the fallback for other verbs.
  - Drag-out is implemented natively (Windows OLE `IDataObject` + `SHDoDragDrop`; Linux GTK `text/uri-list` +
    GNOME copied-files) after `tauri-plugin-drag` 2.1.1 was rejected for its `gdk-sys 0.18` vs 0.19 `links` conflict
    with Tauri 2.13.1. Phase 1 drag-out is COPY-only; richer move/copy effects continue in Phase 4.
  - Linux icon extraction uses the freedesktop icon theme decoded/scaled with gdk-pixbuf (PNG + scalable SVG).
  - Linux context menu in Phase 1 provides the custom `Open` / `Open With…` verbs with `.desktop` +
    `mimeapps.list` association resolution; full Phase 9 desktop integration continues there.
- Residual non-blocking notes: real GNOME/KDE drag gesture is manual QA in Phase 9/13; remote GitHub Actions run
  starts on first push (workflow validated with actionlint and reproduced locally step-by-step); idle WebView2 memory
  (206.6 MB private commit across the app process tree) exceeds the 150 MB Windows target and is tracked for Phase 13
  optimization/budget revision with measured evidence.

## Phase 9 closure addendum (2026-12-16)

- **D-09 (Windows default file-manager integration)** implemented as opt-in per-user shell
  default (`Directory\shell`/`Drive\shell` → `Kestrel.Open`) with backup/restore and explicit
  limitation copy; not a full Explorer replacement (taskbar/Start and some Windows flows still open
  File Explorer).
- **Windows shell extension (9.08):** signed sparse-MSIX COM `IExplorerCommand` package is blocked on
  signing/package identity; the plan's approved fallback is implemented — safe per-user
  `HKCU\Software\Classes` verbs ("Open in Kestrel", "Open in new tab", "Open in new window",
  background variants) with clean install/uninstall and no admin rights (ADR-007).
- **Modern vs classic context menu (9.05):** app commands first + selected promoted classic verbs +
  "Show more options" exposing the full recursive classic `IContextMenu` tree; modern
  `IExplorerCommand` providers are not mirrored (all verbs remain reachable; build-dependent
  differences documented in ADR-007).
- **Isolation/performance (9.06):** shell menu enumeration/invocation runs in an isolated
  `--shell-helper` process with 4 s enumeration timeout, 1.2 s invoke detach, TTL cache and
  handler diagnostics; troubleshooting switch `integrations.shellVerbsEnabled`.
- **Residual gaps recorded for Phase 12 parity audit:** multi-selection shell menus require one
  parent folder; owner-drawn shell icons best-effort; snap layouts / native Alt+Space with custom
  title bar; optional jump-list tasks deferred; Share UI depends on shell share verb/support;
  Linux interactive GNOME/KDE Wayland+X11/USB/portal/keyring QA manual; MTP remains Phase 10/14;
  Flatpak not a v1.0 target.

## Phase 10 closure addendum (2026-12-16)

- **Portable devices/MTP (10.10 conditional):** decided with the plan's approved fallback —
  **deferred to Phase 14.07**; This PC exposes a working "Open in system file manager" fallback
  (`open_system_file_manager`) and reports the deferred state instead of fabricating MTP devices
  (ADR-008).
- **Drives/This PC:** normalized `DriveInfo`/`ComputerOverview`/drive-tool contracts in
  `kestrel-core::phase10`; Windows Win32 drive/capacity/media-type/mapped-drive enumeration and
  Linux mountinfo+lsblk+statvfs enumeration (including unmounted removable media); Computer hub,
  sidebar drive tree with accessible capacity bars, drive properties dialog with safe-action
  explanations; fixed drives refuse eject/unmount/mount with typed `PROVIDER_UNSUPPORTED`; native
  Windows tools delegated to native dialogs/shell (Format/Optimize/BitLocker/Sharing/Defender/
  chkdsk; ISO/VHD via `Mount-DiskImage` with env-var path), Linux GNOME Disks delegation (no
  custom mkfs).
- **Network:** Windows UNC through the local provider + WNet connection/mapping/disconnect and
  network enumeration; Linux `gio mount`/GVFS FUSE path mapping + `gio` network/avahi discovery;
  polling watcher fallback for UNC/GVFS; 6 s discovery timeout with cancellation/timeout state;
  recent servers stored without credentials in `config/network.json` (Windows delegates to WNet/
  Credential Manager; Linux optional password goes to Secret Service keyring when available).
- **Cloud:** account-free root detection (OneDrive env/registry, iCloud only when its sync root
  exists, Dropbox/Google Drive/Nextcloud/ownCloud + custom folders), dedupe, hide/custom prefs in
  `config/cloud.json`; Windows cloud attribute status + cloud shell-verb actions with fallbacks,
  Linux best-effort placeholder status/open-folder fallback; badges/columns/hydration spinner;
  iCloud requirements documented in About and Settings → Cloud & Network (no Apple frameworks).
- **Verified:** Biome 204 files clean, tsc clean, 34 Vitest files/209 tests, production build,
  Playwright 41 passed + 6 skipped gated benchmarks (2 new Phase 10 e2e scenarios; snapshots
  unchanged); Windows cargo fmt/clippy clean and 260 tests passed + 2 ignored; WSL2 Ubuntu 24.04
  cargo fmt/clippy clean and 271 tests passed + 2 ignored; real Windows `smoke:phase10` PASS
  (`REAL_SMOKE_PHASE10_OK`, 39 checks). Added ADR-008 + `phase10-verification.md`, updated plan
  checkboxes/gates/status/progress log. Manual QA residuals: live SMB server auth/disconnect-mid-
  copy, real cloud client placeholder/provider verbs, real USB/ISO mount flows, Linux desktop
  GVFS/GNOME Disks/polkit checks; remote CI run pending push.

## Phase 11 closure addendum (2026-12-17)

- **Archive provider (11.01/11.08):** Tauri-free `kestrel-archive` crate with
  `kestrel://archive/...` locations, lazy ZIP/7z/TAR/TAR.GZ/GZ indexes, safe path
  normalization (zip-slip/absolute/traversal into archive root), entry/size/ratio
  bomb limits, optional external 7-Zip read-only RAR adapter (typed `install-7zip`
  fallback; no RAR creation), memory-only session passwords, and symlink policy
  (default skip; opt-in internal-only Unix symlinks with escaping links always
  blocked). Archive browsing/extract/compress jobs reuse the Job Center engine
  (`OperationKind::Extract/Compress`, not undoable); adding to existing archives and
  split volumes are intentionally unsupported with clear disabled reasons.
- **Compression/encryption (11.04):** ZIP (store/deflate, levels, ZIP64, optional
  AES-256 write, AES-256 + ZipCrypto read), 7z (LZMA2/COPY + optional AES-256) and
  TAR/TAR.GZ (TAR.GZ levels). Aliases are stored as link items, never target
  contents; trash/temp partial files are excluded; empty-folder-only selections
  are rejected; symlink-only selections are allowed.
- **Unified aliases (11.05–11.07):** `LinkItem` (`lnk`/`desktop`/`symlink`/`url`)
  with Windows `.lnk` via `IShellLinkW`/`IPersistFile` (SLGP_RAWPATH) and `.url`,
  Linux `Type=Link` `.desktop` files (never `Exec=`) and native symlinks; Make
  Alias, Paste Shortcut, right-drag Create shortcut here, Show Original, New
  Shortcut wizard, Get Info editable target and broken/loop recovery (Change
  Target/Delete Alias never deletes the target). `.desktop` application entries
  are never followed as aliases.
- **Latent Tauri channel issue fixed:** payloads >8 KiB use Tauri 2.13's async
  fetch channel path and could arrive after the invoke promise resolved, dropping
  directory entries in folders with ~15+ items; `listDirectoryStream` now waits
  for the final batch (`clientStream.test.ts` regression test). Context menus
  gained max-height/scroll so long menus remain usable.
- **Residual gaps:** optional 7-Zip installed RAR reads, physical right-drag/OS
  drag gestures on real desktops, GNOME/KDE `.desktop` trust prompts, and
  third-party 7-Zip/Explorer manual spot checks remain manual QA; remote CI run
  pending push (ADR-009, `docs/qa/phase11-verification.md`).

## 0.05 Unified UX contract sign-off

- Section 5 of `KESTREL-PLAN.md` is **approved as-is on 2026-12-15** for Phase 1–2 implementation (owner may edit Section 5 at any time; the plan wins over earlier instructions per Section 0.2 rule 8).
- Key conflict resolutions accepted: Enter opens with F2 rename in Windows preset; Enter/Return renames with Ctrl+Down/Ctrl+O open in macOS-style preset; Delete always trashes; Shift+Delete permanent delete with confirmation default on; Ctrl+click stays selection toggle; Space toggles Quick Look; Alt+Shift+Space full-screen Quick Look; Ctrl+Shift+C copies path.
- Wireframes are low-fidelity and live in `docs/ux/wireframes.md`; visual design will be validated in Phase 2 usability tests without changing the behavioural contract.


## Phase 12 closure addendum (2026-12-17)

- **Nearby Transfer (12.01/12.02, ADR-010):** Tauri-free `kestrel-transfer` crate:
  opt-in LAN UDP broadcast discovery (`KESTRELNT` protocol v1, fallback to UDP broadcast; no
  mDNS dependency), TLS 1.2/1.3 via pinned `rustls` 0.23.37 + `tokio-rustls` 0.26.4
  with ephemeral mutual self-signed client+server certificates via `rcgen` 0.14,
  SHA-256 certificate-fingerprint-derived 6-digit pairing code confirmed by the sender
  and bound to a server nonce proof (anti-MITM, wrong-code `PAIRING_FAILED`), sender
  certificate code shown to receiver, per-offer accept/decline + optional always-allow
  device ids with Forget revocation, protocol version rejection (`PROTOCOL_MISMATCH`),
  framed JSON/data messages (8 MiB cap), folder manifests with traversal/ADS/control/
  50k-entry/64-depth guards, conflict-safe top-level rename, 64 KiB streaming, mtime
  best-effort, atomic `.part` rename + `PartialGuard` cleanup on cancel/failure,
  pause/resume/cancel cooperative control, default save-to Downloads/Documents/Desktop/Ask,
  firewall guidance (UDP 47823/TCP 47824) and no cloud/accounts/telemetry. Desktop
  `nearby_service.rs` + 8 typed commands/events, Nearby Transfer panel + Settings +
  Job Center job list, loopback TLS tests on Windows+Linux and real Windows listener/status
  smoke; physical two-machine LAN matrix remains documented manual QA.
- **Share / Custom Actions / Quick Actions v2 (12.03?12.05):** Consolidated Share submenu
  in context menu/command-bar overflow/Quick Look (Nearby Transfer, OS share, Copy path,
  filtered cloud provider Share/Copy link verbs, disabled explanations, no implicit upload).
  `kestrel-core::phase12` custom actions with argv-safe templates (`{path}` per item,
  standalone `{paths}`, `{name}`, `{dir}`), validation, explicit shell-mode warning +
  conservative quoting, confirm-before-run dialog, built-ins Open in Terminal / VS Code
  only when detected / Calculate SHA-256 checksum dialog, JSON export/import, typed spawn
  errors; tested with spaces/quotes/newlines/`--flags` paths. `kestrel-preview::quick_actions`:
  pure-Rust PDF writer from images (fit/A4/Letter, JPEG DCTDecode, xref, conflict-safe
  atomic output) and PNG/JPEG/WebP conversion (EXIF normalization, quality, Save a Copy
  naming, atomic Replace + lossless 30-entry quick-undo backup, exact-byte undo); optional
  Extract PDF pages deferred to Phase 14.04.
- **Finder parity, toolbar, Home, settings/onboarding/help, parity audit (12.06?12.11):**
  new tab/window location settings with legacy migration, open-folders-in-tabs default,
  confirm-empty-Trash, sidebar show/hide + section ordering + status/tab/path toggles,
  Settings Tags manager, Toolbar customizer checklist/reorder/reset + Auto/Always/Never
  labels persisted in validated `shell.toolbarItems` with overflow/context/shortcut
  fallback, Windows Home context actions (Quick Access pin/unpin, open in new tab/window,
  Pin to Start shell verb, remove recent) and documented local-only Home omissions,
  validated settings JSON export/import, first-run onboarding (`SettingsStore first_run`
  + `onboardingCompleted`) and F1 Help cheat sheet/guide/parity/licenses/diagnostics.
  `docs/qa/parity-audit.md` traces 186 tagged checkboxes Phases 0?12 (167 Pass, 8 Pass
  with documented difference, 1 owner-approved accepted gap, 10 decision-record pass,
  0 open bugs) with native convention spot checks and Appendix B.3 accepted-gap owner
  sign-off (2026-12-17). Residual manual QA documented (physical two-machine LAN,
  interactive GNOME/KDE desktop trust/polkit/portal checks, remote CI pending push).

## Phase 14 closure addendum (2026-12-17)

- **Post-1.0 power features (14.01-14.08, 14.10, ADR-011):** new Tauri-free `kestrel-power` crate
  (batch rename plan/execute/undo, CRC32/SHA-256 checksums + manifests, duplicates with hardlink awareness,
  folder compare preview, disk usage treemap, split/join with restoring join undo, secure delete disclaimer,
  pure-Rust image/PDF actions + native PCM WAV trim + optional ffmpeg media, plugin API v1 with
  out-of-process argv runtimes/timeout/caps); `kestrel-core::phase14` DTO/alias/env/library helpers;
  platform phase14 bridges (Windows Libraries/MTP shell bridge/WSL management/Windows Search, Linux
  GVFS MTP/Tracker/Recoll/nfs://); 36 typed desktop commands + stateful mock; dual pane/split view with
  independent panes and session persistence; accessible command palette; batch rename/Power Tools/Advanced
  Quick Actions/folder appearance/copy-to dialogs; Plugins/Extras/Keybindings/Providers settings; workspaces,
  pinned tabs, bookmarks, shell:/env breadcrumbs, CSS icon themes, named view presets. Documented in
  `docs/plugins.md`, `docs/adr/ADR-011-phase14.md` and `docs/qa/phase14-verification.md`.
- **Verification:** Biome 260 clean, tsc clean, 40 Vitest files/242 tests, production build, Playwright
  53 passed + 6 skipped (2 new Phase 14 e2e scenarios, existing a11y/visual/feature suites green);
  Windows cargo fmt/clippy clean + 354 tests (+2 ignored); WSL2 Ubuntu 24.04 cargo fmt/clippy clean +
  368 tests (+2 ignored). Linux-only fixes: `phase11` module gated `#[cfg(windows)]` in
  `kestrel-platform-win`, `strip_prefix` in Linux provider code, deterministic mtime test in
  folder compare.
- **14.09 partial / Open follow-ups:** Flatpak/Snap templates added under `packaging/`; **2026-12-26
  second follow-up:** Flatpak was built/bundled/installed/launch-checked locally in WSL2 Ubuntu 24.04
  (GNOME 50 / 25.08 runtime; 9,834,152 B bundle, `Kestrel shell ready`), while Snap remains unbuilt and
  Flathub/store publishing/ARM64 hardware remain open; ARM64 guidance +
  `build-msix.mjs --arch arm64` target support added but not hardware-tested; translations remain deferred per D-17; memory-below-100 MB stretch unmet; plugin
  actions/providers not yet wired into main context menus/Quick Look/columns/archive browsing; folder
  compare apply/sync and per-folder view presets were added in the 2026-12-26 follow-up. These and performance candidates
  (Details 10k@125% column virtualization, FTS tuning) are recorded in plan item 14.10. Repository remains
  uncommitted/unpushed per owner/AGENTS.
