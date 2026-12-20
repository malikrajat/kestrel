# Kestrel

**Windows power. Finder flow. Kestrel speed.**

Kestrel is a swift, lightweight file manager for **Windows 11 and newer** and **Linux**, pairing Windows File Explorer's file-management power with macOS Finder's navigation and browsing flow. Finder behaviour is re-implemented natively — no Apple frameworks, and macOS is not available yet (see [Help bring Kestrel to macOS](#help-bring-kestrel-to-macos)).

**Website:** [kestrel.rajatmalik.dev](https://kestrel.rajatmalik.dev) · **Source:** [github.com/malikrajat/kestrel](https://github.com/malikrajat/kestrel)

> **Status (December 2026):** Phases 0-12 complete and locally verified on Windows 11 and WSL2 Ubuntu 24.04. Phase 13 hardening is implemented and verified locally (accessibility audit, performance audit, reliability tests, security review, localization readiness, documentation, packaging hooks) with owner-side release-candidate steps (code signing certificates, GitHub push/tag, clean-VM install matrix, owner acceptance) still pending - see [`docs/qa/phase13-verification.md`](docs/qa/phase13-verification.md). Phase 14 optional post-1.0 power features (dual pane, command palette, batch rename, advanced Quick Actions, power tools, plugin API, deferred providers, UX extras) are implemented and verified locally with 14.09 (Flatpak/Snap templates, ARM64 guidance) partially delivered - see [`docs/qa/phase14-verification.md`](docs/qa/phase14-verification.md) and [`docs/plugins.md`](docs/plugins.md). The single source of truth for scope, decisions and roadmap is [`KESTREL-PLAN.md`](KESTREL-PLAN.md).

![Kestrel main window (light)](docs/screenshots/main-window-light.png)

| Dark panes | Quick Look |
|---|---|
| ![Dark theme with preview/details panes](docs/screenshots/panes-dark.png) | ![Quick Look preview](docs/screenshots/quicklook-light.png) |

## Features

- **Fast browsing:** seven virtualized views (Icons with stacks, Tiles, Content, List, Details with sortable/resizable/reorderable columns, Miller Columns, Gallery with filmstrip) plus per-folder view memory, grouping, natural sort and type-ahead selection.
- **Native shell feel:** tabs with tear-out/new-window/context menu, editable breadcrumb path bar, sidebar (Favorites, Quick Access, Locations, folder tree, Drives, Network, Cloud roots, WSL, Tags, Smart Folders, Trash), session restore, multi-window merge.
- **File management:** streaming copy/move, conflict handling (Replace/Skip/Keep Both/Merge + apply-to-all), pause/resume/cancel, Trash/Recycle Bin with restore and auto-purge, undo/redo, operation journal and crash recovery, Job Center, elevation prompts, large-file and long-path support.
- **Create & organize:** templates, New Folder With Items, inline rename with validation/extension warnings, duplicate, Get Info/properties tabs, tags, comments and folder customization.
- **Preview & Quick Look:** sanitized Markdown/HTML/SVG, PDF.js viewer, images (rotate/copy/undo), text/code/CSV/JSON/Office/audio/video cards, archives listing, multi-select slideshow/full-screen, Preview and Details panes.
- **Search & Smart Folders:** indexed SQLite FTS5 search (opt-in locations), cancellable unindexed live search, rich query tokens/filters, Smart Folders, Recents, Gallery hub timeline, privacy-first defaults (no automatically indexed folders; content extraction off by default).
- **Platform integration:** Windows shell context menus/verbs (with delta-only **Show more options**), global **Win+Shift+E** open/focus shortcut, taskbar Jump List quick tasks and recent places, native properties, sharing, terminal, shell-extension/default file-manager hooks, WSL discovery; Linux XDG `.desktop` launchers, Open With, portals, mounts/eject, terminals, trash.
- **Drives, network & cloud:** This PC drives/capacity, SMB/UNC network discovery/map/disconnect, cloud sync-root detection and provider actions (OneDrive, iCloud when present, Dropbox/Nextcloud), WSL sidebar.
- **Archives & links:** browse compressed and nested ZIP/7z/TAR/TAR.GZ archives with extraction (zip-slip/bomb/symlink guards), compression to ZIP/7z/TAR/TAR.GZ, optional AES-256; `.lnk`/`.desktop`/symlink aliases, Make Alias, Show Original, broken-link repair (RAR read via optional 7-Zip install).
- **Nearby Transfer, Share & Actions:** encrypted LAN-only Nearby Transfer (opt-in, mutual TLS, numeric pairing code), consolidated Share menu, user-defined custom Actions with safe argument arrays, Quick Actions v2 (Create PDF from images, Convert image PNG/JPEG/WebP with undoable Replace).
- **Developer tools:** right-click to copy the absolute, relative, quoted, Unix-style, file-URL or Markdown path — or the folder tree structure — and open selections in Terminal or detected editors/IDEs.
- **Settings & onboarding:** complete preference pages, first-run onboarding, F1 help/shortcut cheat sheet/parity notes, diagnostics export, settings export/import, toolbar/sidebar customization.
- **Accessibility & polish:** WCAG A/AA automated checks (0 axe violations), keyboard-first flows, focus traps/restoration, high-contrast/forced-colors tokens, reduced motion, live-region announcements, local UI error capture/logs.
- **Updates:** startup GitHub Release notifications with verified download/install (explicit install launch), About & Updates panel; Store/MSIX installs redirect to the Microsoft Store. No telemetry, no accounts.
- **Automatic maintenance:** a built-in cleanup pass runs shortly after launch and every 30 minutes (plus a lightweight sweep on exit) to prune expired logs/diagnostics/update downloads, stale cache temp files and undo backups, cap disk thumbnail/preview caches, truncate SQLite WAL files, prune old metadata-cache rows and release idle icon/thumbnail/preview/shell-menu memory caches. It only touches Kestrel's own app-data folders and never modifies your files or Trash.

## Platform support

| Platform | Tier | Notes |
|---|---|---|
| Windows 11 x64 (and newer) | 1 | Primary; MSIX (Microsoft Store principal) + MSI fallback |
| Windows 11 Arm64 | 2 | Best-effort / conditional |
| Ubuntu 24.04+ / Fedora current | 1 | Wayland first, X11 supported; AppImage + deb + rpm |
| Debian stable / Arch / openSUSE Tumbleweed | 2 | Community-tested, AppImage recommended |
| Linux Arm64 | 3 | Source builds only |
| macOS / MacBook | — | Not available today — see [Help bring Kestrel to macOS](#help-bring-kestrel-to-macos) |
| Windows 10, iOS, Android | — | Not supported |

### Help bring Kestrel to macOS

Kestrel currently ships for **Windows 11+ and Linux** only. Finder was a big inspiration for Kestrel, and I would genuinely love to make a native macOS release available to the community as well — but Kestrel is built and maintained by an independent developer, and I do not currently have a MacBook or Apple hardware to build, sign and test a macOS release properly. I do not want to ship something I cannot verify on real hardware, so macOS stays unavailable for now rather than offering an untested download.

If Kestrel has been useful to you and you would like to see it reach macOS (and help keep the project sustainable), you can support the work through **GitHub Sponsors**:

**[https://github.com/sponsors/malikrajat](https://github.com/sponsors/malikrajat)**

Sponsorship helps cover the hardware, build/signing setup and time needed for a proper macOS port, while also supporting ongoing maintenance, performance work and security updates for the Windows and Linux releases. Thank you for helping make Kestrel better for everyone — and for supporting an open-source, community-driven project.

## Install

- **Microsoft Store (recommended on Windows):** follow [`docs/release/microsoft-store.md`](docs/release/microsoft-store.md) for packaging (`pnpm msix`) and submission; Store installs are re-signed by Microsoft and update through the Store.
- **Standalone executable (no installer):** run `pnpm build:exe` to build `target/release/kestrel.exe` (Windows) or `target/release/kestrel` (Linux), then launch it with `pnpm start`.
- **Windows MSI fallback:** built locally with `pnpm --filter @kestrel/desktop tauri build --bundles msi` (`target/release/bundle/msi/`).
- **Linux:** build with `pnpm --filter @kestrel/desktop tauri build --bundles appimage,deb,rpm` (`target/release/bundle/`), or install the produced `.AppImage`, `.deb` or `.rpm`. Build prerequisites are listed in [`docs/release/build.md`](docs/release/build.md).
- **From source (both OSes):** see [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`docs/release/build.md`](docs/release/build.md). Requires Node ≥ 22.13, pnpm 11, Rust stable, and Linux WebKitGTK 4.1 dev packages.

## Documentation

- [User guide](docs/user-guide.md) — everyday workflows, Nearby Transfer, Actions, search/indexing, settings.
- [Keyboard shortcut cheat sheet](docs/shortcuts.md) — Windows and macOS-style presets.
- [Troubleshooting & FAQ](docs/troubleshooting.md) — firewall/Nearby Transfer, diagnostics, indexing privacy, common questions.
- [Known limitations / parity audit](docs/qa/parity-audit.md) — documented platform differences and accepted v1.0 gaps.
- [Phase 13 verification](docs/qa/phase13-verification.md) - accessibility, performance, data-safety, security, matrix and verification evidence.
- [Phase 14 verification](docs/qa/phase14-verification.md) - post-1.0 power features evidence (dual pane, command palette, batch rename, power tools, plugins, providers, UX extras; 14.09 partial).
- [Plugin API v1](docs/plugins.md) - manifest reference, runtimes, permission model, samples and security notes.
- [Security audit report (2026-12-20)](docs/security/security-audit-2026-12-20.md) — strict pre-deployment review for company installs, fixes and residual risks.
- [Privacy policy](docs/legal/privacy.md) · [Third-party notices](docs/legal/third-party.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md) · [v1.0.0 release notes](docs/release/notes-v1.0.0.md).

## Known limitations (v1.0)

- Authenticode/GPG signing certificates and Microsoft Store identity are owner/external prerequisites; unsigned builds are produced locally. Clean-VM install/upgrade/uninstall and the physical two-machine Nearby Transfer hardware matrix remain manual release QA. See the [security audit report](docs/security/security-audit-2026-12-20.md) for deployment guidance and residual risks before rolling out in a company.
- macOS is not available yet; see [Help bring Kestrel to macOS](#help-bring-kestrel-to-macos).
- Interactive Narrator/NVDA and Orca/AT-SPI screen-reader passes and physical Fedora/GNOME/KDE desktop checks are manual QA (automated axe-core, keyboard, forced-colors, reduced-motion and 200% layout checks pass). WebKitGTK exposes a less complete AT-SPI bridge than Chromium/UIA.
- RAR reading requires an installed 7-Zip (external adapter); RAR creation is not supported. Extract PDF pages and advanced image/audio/video editing are deferred to Phase 14.04.
- MTP/portable device browsing is deferred (system file manager fallback works); OneDrive/iCloud/cloud verb enrichment depends on installed clients; live SMB/cloud/USB/ISO-gated native dialogs are manual matrix items.
- English-only locale ships in v1.0 (RTL layout mirroring is deferred to the first RTL locale); non-UTF-8 Linux filenames are displayed lossily.
- Idle memory on Windows WebView2 is above the original 150 MB target (measured; budget revision proposal recorded in `docs/qa/performance.md` for owner sign-off).

## License

MIT — see [`LICENSE`](LICENSE) and [`docs/legal/third-party.md`](docs/legal/third-party.md).
