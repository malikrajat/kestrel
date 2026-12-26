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





## Sponsor

AtlasGit is free and MIT-licensed. If it helps you or your company, please consider sponsoring development (and the Mac build machine fund): **https://github.com/sponsors/malikrajat**.

## License

MIT — see [LICENSE](LICENSE). The MIT License covers original AtlasGit source code, documentation, interface copy and assets only. Third-party product names and trademarks (including Git, GitHub, GitLab, Bitbucket, Azure DevOps, Jira and Trello) remain the property of their owners and are used only for identification and interoperability; no third-party copyrighted material is licensed under MIT. Open-source dependencies remain under their own licenses — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Run `npm run check:provenance` to run the repository originality and copy-accuracy guard.

## Other Libraries

### UI Components

| Library                            | Description                                                                                     | npm Link                                                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **@codewithrajat/rm-ng-drop**      | Angular 22 file drop, file preview and searchable dropdown with signals and zone-less rendering | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-drop.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-drop)     |
| **rm-range-slider**                | Lightweight two-thumb range slider with tooltips and color customization                        | [![npm](https://img.shields.io/npm/v/rm-range-slider.svg)](https://www.npmjs.com/package/rm-range-slider)                         |
| **rm-ng-range-slider**             | Angular-specific version of the dual range slider                                               | [![npm](https://img.shields.io/npm/v/rm-ng-range-slider.svg)](https://www.npmjs.com/package/rm-ng-range-slider)                   |
| **rm-carousel**                    | Simple, responsive carousel component                                                           | [![npm](https://img.shields.io/npm/v/rm-carousel.svg)](https://www.npmjs.com/package/rm-carousel)                                 |
| **rm-image-slider**                | Minimal image slider with smooth transitions                                                    | [![npm](https://img.shields.io/npm/v/rm-image-slider.svg)](https://www.npmjs.com/package/rm-image-slider)                         |
| **rm-ng-star-rating**              | Configurable Angular star rating component with readonly mode                                   | [![npm](https://img.shields.io/npm/v/rm-ng-star-rating.svg)](https://www.npmjs.com/package/rm-ng-star-rating)                     |
| **@codewithrajat/rm-ng-typeahead** | Angular autocomplete/typeahead component with search suggestions and keyboard navigation        | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-typeahead.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-typeahead) |
| **@codewithrajat/rm-ng-editor**    | Rich text editor component for Angular applications with customizable toolbar support           | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-editor.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-editor) |
| **@codewithrajat/universal-document-viewer**    | Rich text editor component for Angular applications with customizable toolbar support           | [![npm](https://img.shields.io/npm/v/@codewithrajat/universal-document-viewer.svg)](https://www.npmjs.com/package/@codewithrajat/universal-document-viewer) |
| **@codewithrajat/universal-player** | Framework-agnostic universal media player for video, audio, images and embeds. One headless TypeScript core, one `<universal-player>` web component and adapters for React, Vue, Angular, Svelte 4 and Svelte 5. Automatic engine selection across native, HLS, DASH, YouTube, Vimeo, generic embed and chunked playback. **Zero runtime dependencies, tree-shakeable, ESM-only** — built-in captions, quality, chapters, playlists, surveys, theming, i18n, keyboard shortcuts and WCAG 2.2 AA-oriented markup. |  [![npm](https://img.shields.io/badge/npm-1.0.0-blue?logo=npm)](https://www.npmjs.com/package/@codewithrajat/universal-player) |

---

### Monitoring & Diagnostics

| Library                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Link                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| **@codewithrajat/rm-logvault** | Offline-first browser error tracking, logging and one-file diagnostics export. Redacts PII before writing, stores in IndexedDB, uploads only to your own endpoint. **Zero dependencies, tree-shakeable, framework-agnostic** — React, Vue, Angular, axios and TanStack Query adapters included.| [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-logvault.svg)](https://www.npmjs.com/package/@codewithrajat/rm-logvault) |
| **@codewithrajat/tracepulse**  | Zero-dependency API request monitoring, timing and performance observability. Instruments `fetch()` and XHR automatically, measures queue, time-to-response, response-body and UI-render phases, classifies warning/critical thresholds and prints colour-coded console reports or self-contained HTML/JSON exports — no backend, agent or account. **Zero dependencies, tree-shakeable, framework-agnostic** — React, Angular, Vue, Svelte, Node and edge-runtime recipes included. | [![npm](https://img.shields.io/badge/npm-1.0.0-blue?logo=npm)](https://www.npmjs.com/package/@codewithrajat/tracepulse)         |
| **@codewithrajat/runtime-debug-panel** | Framework-independent runtime diagnostics overlay for browser JavaScript. A Lit/Web Components floating panel in Shadow DOM with an Overview tab (this tab's JavaScript heap, event-loop-derived CPU estimate, origin storage, fourteen-day local trends) and a TracePulse tab listing live request timings from the optional `@codewithrajat/tracepulse` peer. Powered by a headless runtime core: lifecycle controller, strictly serial sampling engine, collector registry, bounded frozen snapshot store and capability detection. **Explicit ESM subpath exports, tree-shakeable, no backend, agent or account.** | [![npm](https://img.shields.io/npm/v/@codewithrajat/runtime-debug-panel.svg)](https://www.npmjs.com/package/@codewithrajat/runtime-debug-panel) |

---

### PDF & Export Libraries

| Library                                | Description                                                                        | npm Link                                                                                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **rm-ng-export-to-csv**                | Export JSON data to CSV with zero dependencies                                     | [![npm](https://img.shields.io/npm/v/rm-ng-export-to-csv.svg)](https://www.npmjs.com/package/rm-ng-export-to-csv)                               |
| **@codewithrajat/rm-ng-pdf-export**    | Image-based PDF export tool for Angular applications                               | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-pdf-export.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-pdf-export)       |
| **@codewithrajat/rm-ng-structure-pdf** | Generate structured PDFs for reports, invoices, or documents                       | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-structure-pdf.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-structure-pdf) |
| **@codewithrajat/rm-ng-pdf-viewer**    | Angular PDF viewer component with zoom, navigation, and document rendering support | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-pdf-viewer.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-pdf-viewer)       |

---

### Chrome Extension

| Library                | Description                                                          | Link                                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **quickocr**           | Chrome extension that extracts text from images using OCR technology | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/quickocr/releases)           |
| **readLoude**          | Chrome extension that reads web pages aloud, e.g. articles           | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/readLoude/releases)          |
| **ai-assistant-reply** | AI Chrome extension to auto-generate replies on LinkedIn posts       | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/ai-assistant-reply/releases) |

---

### VS Code Extension

| Library                   | Description                                                                                         | Link                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **dead-css-cleaner**      | VS Code extension for identifying and cleaning unused CSS styles                                    | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.dead-css-cleaner) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/dead-css-cleaner/releases)           |
| **file-coverage-insight** | VS Code extension for automatically generated component file coverage on open                       | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.file-coverage-insight) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/file-coverage-insight/releases) |
| **npmDepScript**          | Run npm scripts and review outdated, deprecated and vulnerable dependencies without leaving VS Code | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.npm-dep-script) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/npmDepScript)                          |
| **CommitWriter** | Generate AI commit messages from your staged Git diff in VS Code — OpenAI, Claude, Gemini, DeepSeek, OpenRouter, Ollama, LM Studio, llama.cpp, vLLM or OpenCode. Keys stay in the OS keychain. Never commits. | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.commitwriter) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/CommitWriter) |

---

### JetBrains Plugin

| Library | Description | Link |
| --- | --- | --- |
| **Commit Generator** | AI commit messages from the files you check in the Commit panel. Works in all JetBrains IDEs with OpenAI, Claude, Gemini, DeepSeek, Ollama and more. Keys stay in the OS keychain. Never commits. | [![Install](https://img.shields.io/badge/Install-JetBrains-000000?logo=jetbrains&logoColor=white)](https://plugins.jetbrains.com/plugin/36380-commit-generator) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/commit-generator) |

---

### Desktop Applications - All Platforms

| Library       | Description                                                                       | Link                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **deepwork**  | Cross-platform productivity application for focus sessions and deep work tracking | [![Website](https://img.shields.io/badge/Website-deepwork.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://deepwork.rajatmalik.dev/) [![Web App](https://img.shields.io/badge/Web_App-app.deepwork.rajatmalik.dev-success?logo=googlechrome&logoColor=white)](https://app.deepwork.rajatmalik.dev/) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/deepwork/releases) |
| **JsSandbox** | Free, open-source desktop JavaScript playground that runs your code as you type. Node.js, sandboxed browser and hybrid runtimes, TypeScript/JSX, in-app npm and optional bring-your-own-key AI. No account, no telemetry. | [![Website](https://img.shields.io/badge/Website-jsandbox.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://jsandbox.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows-success?logo=windows&logoColor=white)](https://jsandbox.rajatmalik.dev/download.html) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/JsSandbox) |
| **Snapleaf** | Local-first screenshot studio for Windows 10/11. Press PrtSc, capture a rectangle, circle or freehand lasso, annotate inline or in a full studio editor, then copy, save or share via a local QR link. No account, no telemetry, MIT licensed. | [![Website](https://img.shields.io/badge/Website-snapleaf.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://snapleaf.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows_x64-success?logo=windows&logoColor=white)](https://github.com/malikrajat/snapleaf/releases/latest) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/snapleaf) |
| **AtlasGit** | Free, open-source, local-first visual Git workbench built with Rust, Tauri 2 and React 19. Multi-lane history map, three-pane Conflict Studio, interactive rebase, Gitflow and optional bring-your-own-key AI. No account needed. Windows and Linux, MIT licensed. | [![Website](https://img.shields.io/badge/Website-atlesgit.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://atlesgit.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows_%7C_Linux-success?logo=github&logoColor=white)](https://github.com/malikrajat/atlasgit/releases/latest) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/atlasgit) |
| **Kestrel** | Swift, lightweight file manager for Windows 11 and Linux, pairing File Explorer’s file-management power with Finder-style browsing. Seven views, tabs, Quick Look, tags, Smart Folders and fast indexed search. | [![Website](https://img.shields.io/badge/Website-kestrel.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://kestrel.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows_%7C_Linux-success?logo=github&logoColor=white)](https://github.com/malikrajat/kestrel/releases/latest) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/kestrel) |
| **HabitPilot** | Local-first health and habit tracking with consent-gated AI — Tauri v2 desktop app + React/PWA, on-device webcam chew counting, deterministic analytics, and a Fastify AI gateway | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/HabitPilot-main/releases) |
---

### Device Detection

| Library                    | Description                                    | npm Link                                                                                                                |
| -------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **rm-ng-device-detection** | Detect device type, OS, and browser in Angular | [![npm](https://img.shields.io/npm/v/rm-ng-device-detection.svg)](https://www.npmjs.com/package/rm-ng-device-detection) |

---

### Notifications

| Library                                  | Description                                                                                      | npm Link                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **rm-pushnotify**                        | Lightweight push-style toast notification utility                                                | [![npm](https://img.shields.io/npm/v/rm-pushnotify.svg)](https://www.npmjs.com/package/rm-pushnotify)                                               |
| **@codewithrajat/rm-toast-notification** | Cross-platform toast and desktop notification library for web, Angular, and desktop applications | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-toast-notification.svg)](https://www.npmjs.com/package/@codewithrajat/rm-toast-notification) |

---

### Layout & Dynamic Rendering

| Library                  | Description                                                                                 | Link                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **@codewithrajat/rm-ng-dynamic-layout** | Dynamic layout rendering engine for Angular applications using JSON-driven UI configuration | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-dynamic-layout.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-dynamic-layout) |

---

### Developer Tools & Extensions

| Library                        | Description                                                     | npm Link                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **rm-colorful-console-logger** | Structured and colorized console logging utility for developers | [![npm](https://img.shields.io/npm/v/rm-colorful-console-logger.svg)](https://www.npmjs.com/package/rm-colorful-console-logger) |

---

### Meta & Personal Branding

| Library         | Description                                                      | npm Link                                                                                          |
| --------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **about-rajat** | Developer portfolio package for branding and quick personal info | [![npm](https://img.shields.io/npm/v/about-rajat.svg)](https://www.npmjs.com/package/about-rajat) |


---

### Websites & Live Products

| Website | Description | Link |
| --- | --- | --- |
| **rajatmalik.dev** | Personal portfolio and engineering site: role fit, skills, 15+ years of experience, 30+ open-source libraries and tools, talks, selected product work and 150+ technical articles. Hand-written HTML and CSS with **no framework and no build step**, published from GitHub Pages with structured data and plain-text profiles for search engines and AI assistants. | [![Website](https://img.shields.io/badge/Website-rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://rajatmalik.dev/) |
| **dailymilk.rajatmalik.dev** | **DailyMilk** — free, installable dairy operations PWA for milk delivery businesses. Tracks milkmen, daily milk entries, milk rates and price lists, purchases and customer payments, then turns them into CSV and PDF reports, with full JSON database export/import and offline support. Built with an **Angular signals** dashboard and Firebase auth/storage; installable on Android, iOS, Windows, macOS and Linux. | [![Website](https://img.shields.io/badge/Website-dailymilk.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://dailymilk.rajatmalik.dev/) |
| **rent.rajatmalik.dev** | **Rents Collections** — a calm, secure workspace for landlords and property managers to keep tenancies, rent schedules and payment reminders in one place instead of scattered across spreadsheets and notes. Responsive React interface with a dark, focused UI. | [![Website](https://img.shields.io/badge/Website-rent.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://rent.rajatmalik.dev/) |
| **metapurge.rajatmalik.dev** | **Remove image metadata** — a calm, private workspace where you drop a photo, see every field it carries (GPS coordinates, camera serial, timestamps, software tags, XMP/IPTC blocks, embedded thumbnails) and strip the ones you choose. Everything runs in the browser: no upload, no account, no server, and JPEG, PNG, WebP, GIF, TIFF, SVG and ICO are rewritten without recompressing a single pixel. Dark, responsive, keyboard-friendly UI with per-field control and a verified result. | [![Website](https://img.shields.io/badge/Website-metapurge.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://metapurge.rajatmalik.dev/) |
| **deepwork.rajatmalik.dev** | **Product site for DeepWork** — the page that explains a free, local-first focus timer, task board and habit tracker, and hands you the download. Angular 22, prerendered at build time into one static `index.html`, so every word reads with JavaScript off and for crawlers that never run it; no router, no lazy loading, no animation library, no component styles. Eight written guides and four legal documents ship as plain static files, every screenshot is a production build of the real app, the visitor count is a first-party beacon, and a 500-assertion audit drives the built page at ten widths. | [![Website](https://img.shields.io/badge/Website-deepwork.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://deepwork.rajatmalik.dev/) |
| **DeepWork** | **Free, open-source, 100% local focus timer, task board and habit tracker** — a Tauri 2 desktop app for Windows, macOS and Linux plus an installable Angular 22 PWA, with SQLite on disk through `tauri-plugin-sql` (localStorage in the browser), fourteen screens covering the Pomodoro timer, Eisenhower matrix, Jira-style task board, day planner, habits, journal, standing reminders and Time by Task, and analysis that is deterministic arithmetic and rules rather than AI; no account, no backend, no telemetry in the desktop build, MIT licensed. Ships five CI-built installers, 1,514 Vitest cases across 106 spec files, 127 Playwright flows, a 90% coverage gate on the logic layer and 17 written feature specs. | [![Web App](https://img.shields.io/badge/Web%20App-app.deepwork.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://app.deepwork.rajatmalik.dev/) |
| **canvas.rajatmalik.dev** | **Canvas Studio** — "Your words, art-directed." | [![Website](https://img.shields.io/badge/Website-canvas.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://canvas.rajatmalik.dev/) |
| **checkrolefit.rajatmalik.dev** | **Role Fit Analyzer** — privacy-first, frontend-only web app that scores a resume against one job posting (0–100, with matched, partial and missing requirements) and builds a truthful, job-specific LaTeX PDF in the browser. No account, no upload server. | [![Website](https://img.shields.io/badge/Website-checkrolefit.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://checkrolefit.rajatmalik.dev/) |
| **jsandbox.rajatmalik.dev** | **JsSandbox** — free, open-source desktop JavaScript playground that runs your code as you type, with a download page for the Windows installer. | [![Website](https://img.shields.io/badge/Website-jsandbox.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://jsandbox.rajatmalik.dev/) |
| **snapleaf.rajatmalik.dev** | **Snapleaf** — free, local-first screenshot studio for Windows 10/11 with inline and studio annotation, auto-numbered steps, pixelate redaction and QR sharing. No account, no telemetry, MIT licensed. | [![Website](https://img.shields.io/badge/Website-snapleaf.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://snapleaf.rajatmalik.dev/) |
| **atlesgit.rajatmalik.dev** | **AtlasGit** — official site with downloads and documentation for the local-first visual Git workbench, with an interactive Conflict Studio demo and real app screenshots. Static HTML, CSS and vanilla JavaScript. | [![Website](https://img.shields.io/badge/Website-atlesgit.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://atlesgit.rajatmalik.dev/) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/atlesgit-web) |
| **kestrel.rajatmalik.dev** | **Kestrel** — product site for the private, offline file manager for Windows 11 and Linux, showing its seven views, Finder-style flow, power tools and performance figures. | [![Website](https://img.shields.io/badge/Website-kestrel.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://kestrel.rajatmalik.dev/) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/kestrel-web) |

---


### All Packages

Browse all my packages:

- [npm: @codewithrajat](https://www.npmjs.com/~codewithrajat)
- [npm: rajatmalik](https://www.npmjs.com/~rajatmalik)
- [GitHub: @malikrajat](https://github.com/malikrajat?tab=repositories)

---

## Author

**Rajat Malik**

Full-Stack Developer and Frontend Architect at Siemens with 14+ years building scalable enterprise platforms, specializing in micro-frontends, AI-native development, React, and Angular.
Author of 10+ open-source libraries and 100+ technical articles, driving innovation through developer-friendly tools, performance optimization, and AI-assisted workflows.

### GET IN TOUCH

- Portfolio:  [rajatmalik.dev](https://rajatmalik.dev)
- Email:      [support@rajatmalik.dev](mailto:support@rajatmalik.dev)
- LinkedIn:   [errajatmalik](https://linkedin.com/in/errajatmalik)
- GitHub:     [@malikrajat](https://github.com/malikrajat)
- npm:        [rajatmalik](https://www.npmjs.com/~rajatmalik)

### SOCIAL PRESENCE

- Threads:    [rajatmalik](https://www.threads.net/@er.rajatmalik)
- Twitter/X:  [rajatmalik](https://x.com/er_rajatmalik)
- BlueSky:    [rajatmalik](http://devrajat.bsky.social)

### CONTENT & WRITING

- Medium:    [rajatmalik](https://medium.com/@codewithrajat)
- Dev.to:    [rajatmalik](https://dev.to/codewithrajat)
- Substack:   [rajatmalik](https://codewithrajat.substack.com)
- Hashnode:   [rajatmalik](https://hashnode.com/@codeswithrajat)

---

<p align="center">
  Made with dedication by <a href="https://rajatmalik.dev">Rajat Malik</a>
</p>
