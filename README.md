<p align="center"><img src="docs/assets/kestrel.svg" width="96" alt="Kestrel logo"></p>

<h1 align="center">Kestrel</h1>

<p align="center"><b>Windows power. Finder flow. Kestrel speed.</b><br>
A calm, fast file manager written in Rust with Tauri 2, React and TypeScript for Windows 11, Linux and macOS.</p>

<p align="center">
  <a href="https://github.com/malikrajat/kestrel/releases"><img src="https://img.shields.io/github/v/release/malikrajat/kestrel?label=release&color=0a7cff" alt="Latest release"></a>
  <a href="https://github.com/malikrajat/kestrel/stargazers"><img src="https://img.shields.io/github/stars/malikrajat/kestrel?style=flat&label=stars&color=0a7cff" alt="GitHub stars"></a>
  <img src="https://img.shields.io/badge/Windows-11%20%7C%20newer-0a7cff" alt="Windows 11 and newer">
  <img src="https://img.shields.io/badge/Linux-tier%201-0a7cff" alt="Linux Tier 1">
  <img src="https://img.shields.io/badge/macOS-universal%20port-0a7cff" alt="macOS universal port">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0a7cff" alt="MIT license"></a>
  <a href="https://github.com/sponsors/malikrajat"><img src="https://img.shields.io/badge/Sponsor-Kestrel-ea4aaa?logo=githubsponsors&logoColor=white" alt="Sponsor Kestrel"></a>
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="docs/user-guide.md">User guide</a> ·
  <a href="docs/shortcuts.md">Keyboard shortcuts</a> ·
  <a href="docs/arke-comparison.md">Kestrel vs Arke</a> ·
  <a href="docs/priority-roadmap.md">Priority roadmap</a> ·
  <a href="https://kestrel.rajatmalik.dev">Website</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dual-pane-dark.png">
  <img src="docs/screenshots/hero.png" alt="Kestrel showing a folder in a Git merge with conflicts marked, the preview pane open, and a rendered Markdown document">
</picture>

<div align="center">

### Download

|  | Windows 11 x64 | Linux x64 | macOS 11+ (universal) |
| --- | --- | --- | --- |
| **Install** | [Microsoft Store MSIX](#install) (recommended) · [NSIS setup](https://github.com/malikrajat/kestrel/releases/latest) · MSI fallback | [AppImage, `.deb` or `.rpm`](https://github.com/malikrajat/kestrel/releases/latest) | Build with `pnpm dist:mac` → universal `.app` + `.dmg` ([details](#macos-universal)) |
| **Portable** | Standalone `kestrel.exe` (`pnpm build:exe` → `target/release/kestrel.exe`) | AppImage | Universal `.app` bundle |

Not sure which one? Most PCs are Windows 11 x64. Windows 10 is not supported. Windows 11 Arm64 is best-effort. The macOS universal build contains both Apple Silicon and Intel code; real-Mac QA and Apple signing/notarization are still manual release steps.

[All releases](https://github.com/malikrajat/kestrel/releases) · [Build from source](docs/release/build.md) · [What works on each OS](docs/limitations.md)

</div>

> [!IMPORTANT]
> Kestrel is published from [GitHub Releases](https://github.com/malikrajat/kestrel/releases) and the Microsoft Store (when the Store listing is live). Release artifacts carry SHA-256 checksums, and the signed update-manifest verification pipeline (Ed25519) is implemented and tested; real signing keys are still an owner-side release prerequisite. Kestrel has **no telemetry, accounts or ads**, never asks for administrator rights at startup, and only elevates the single operation that needs it after a clear confirmation and your system's own permission prompt. macOS builds are unsigned locally until Apple Developer credentials are configured.

| ### 92 ms to first paint a 1,000-item folder<br>Real WebView2 p50; p95 133 ms | ### 97 s to index 100,100 entries<br>Down from 786 s after batched indexing | ### ≤ 186 ms p95 for 100k indexed search<br>Real WebView2 UI path, three query shapes | ### 0 telemetry, accounts or ads<br>Free and open source under MIT |
| --- | --- | --- | --- |

<sub>Kestrel 2.0.0 measurements on the reference Windows 11 host; real-world numbers vary with hardware, antivirus and disk state. See [Performance](#performance) and [`docs/qa/performance.md`](docs/qa/performance.md).</sub>

## Why Kestrel

- **It stays responsive.** Directory listings stream in batches, all eight views are virtualized, search is cancellable, and file work runs on a background Rust engine. Opening a huge folder or a slow network path never freezes the window.

- **It is quick with files too.** Copies and moves stream with bounded parallel workers for small files, verify-copy is optional, and every job can be paused, resumed or cancelled. Conflicts never overwrite silently: choose Replace, Skip, Keep Both or Merge, with apply-to-all, rollback and undo.

- **It recovers and explains.** A SQLite operation journal brings back the story after a crash, the Job Center shows progress, speed, ETA and per-item errors, and access-denied items can be retried as administrator through a separate helper after you confirm exactly what will run.

- **It finds anything.** Opt-in SQLite FTS5 search covers names, metadata, tags, comments and optional file content. Query tokens, booleans, Smart Folders, recent searches and a cancellable live walker cover folders that are not indexed — privacy-first by default.

- **It is built for many folders at once.** Tabs, pinned tabs, named workspaces, a resizable dual-pane split with linked navigation, and eight views including Miller Columns, a Rows tree and Gallery with a filmstrip.

- **It gives developers context without running repository code.** Inside a Git working copy, Kestrel reads `.git/HEAD`, operation markers and `.git/index` itself to show the branch, in-progress merge, rebase, cherry-pick, revert or bisect, conflicts and modified files. It never launches `git`, hooks or filters just because a folder is open.

- **It is safe with your system.** Nothing changes unless you ask. The default folder handler is reversible, shell verbs are opt-in, cloud roots are detected rather than synced by us, and Apple-only services are out of scope. See [What Kestrel won't do](#what-kestrel-wont-do).

- **It feels at home on three systems.** Windows 11 gets Explorer-style commands, shell menus and the Recycle Bin; Linux gets XDG, GVFS, portals, udisks2 and Wayland/X11; macOS gets a native universal port with Finder, Quick Look, Keychain and `diskutil` integration.

If Kestrel is useful to you, a ⭐ on GitHub helps other people find it.

## Features

| <img src="docs/screenshots/git-merge-context.png" alt="Kestrel showing a Git merge in progress with a conflicted file marked and selected"> **Git working-copy context** A merge, rebase, cherry-pick, revert or bisect is shown above the folder; conflicts and changed files are marked in every view, and **Show conflicts** selects them. Parsed read-only, never by running `git`. | <img src="docs/screenshots/quicklook.png" alt="Quick Look showing the contents of a ZIP archive"> **Quick Look** Press `Space` to preview images, PDF, Markdown, code, Office and ODF documents, audio, video, folders and archive listings with actions beside them. |
| --- | --- |
| <img src="docs/screenshots/dual-pane-dark.png" alt="Kestrel in dark theme with two panes, the left one showing a Git merge and the right one showing Reports"> **Split view** Two independent panes in one tab with linked navigation, drag between panes, `F5` copy and `F6` move to the other pane. | <img src="docs/screenshots/home.png" alt="Kestrel Home with quick access cards, locations, drives and a recent files timeline"> **Home, drives and places** Pinned folders and files, recent items, locations, drives with capacity, cloud roots, WSL distributions and tags in one calm hub. |
| <img src="docs/screenshots/command-palette.png" alt="Kestrel command palette searching for batch rename"> **Command palette** `Ctrl+Shift+P` or `Ctrl+K` searches commands, settings, recent folders, Smart Folders, tags, bookmarks, workspaces, custom actions and paths. | <img src="docs/screenshots/elevation-prompt.png" alt="Kestrel administrator confirmation showing the operation, item, location, reason and what happens next"> **Clear administrator prompts** When an item truly needs administrator permission, Kestrel explains the operation, item, location and reason, and states plainly that only that step runs elevated. |

- **Views:** Details, List, Icons (with Stacks), Tiles, Content, Miller Columns, Rows tree and Gallery with filmstrip. Sortable, resizable and reorderable Details columns; grouping; natural sort; type-ahead selection; per-folder view, sort, grouping and column memory; named view presets.

- **File management:** Streaming copy and move, conflicts (Replace, Skip, Keep Both, Merge with apply-to-all), pause, resume and cancel, Trash/Recycle Bin with Put Back, permanent delete confirmations, undo/redo, operation journal and crash recovery, Job Center, long-path support and access-denied retry as administrator.

- **Create and organise:** Folder, text document, bitmap image, Word/Excel/PowerPoint and ZIP archive templates; New Folder With Items; inline rename with validation and extension warnings; batch rename with plain or regex replacement, templates, case modes and undo; duplicate; Get Info; tags, comments and folder colours/icons/labels.

- **Search and Smart Folders:** Indexed SQLite FTS5 search over opt-in locations, unindexed live search, query tokens (`kind:`, `ext:`, `tag:`, `size:`, `modified:`, `folder:`, `path:`, `content:`, `comment:`, `hidden:`, `system:`), AND/OR/NOT, filter builder, Smart Folders and recent searches.

- **Preview and tools:** Quick Look, Preview and Details panes; PDF.js viewer; sanitized Markdown, HTML and SVG; images, text, code, CSV, JSON, Office/ODF best-effort, audio, video, folders and archives; Quick Actions for PDF creation, image conversion, image crop/resize/rotate/markup, PDF merge/split/extract/watermark/page numbers and WAV/FFmpeg media trim or convert.

- **Power Tools:** Duplicate finder with SHA-256, CRC32/SHA-256 checksums and manifests, folder compare with two-way sync apply and undo, disk-usage treemap, bulk metadata/tag editing, split/join with undo, the Copy/Move destination picker with pinned and recent places, and secure delete with an explicit no-SSD-guarantee disclaimer.

- **Archives and links:** Browse and extract ZIP, 7z, TAR, TAR.GZ and GZ with zip-slip, bomb and symlink guards; compress to ZIP, 7z or TAR.GZ with optional AES-256; inspect `.lnk`, `.url`, `.desktop`, `.webloc` and symlinks; Make Alias, Show Original, Paste Shortcut and broken-link repair. RAR read uses an optional installed 7-Zip adapter.

- **Places, network and volumes:** This PC with capacity and native drive tools, SMB/UNC discovery, map and disconnect, cloud sync-root detection with provider verbs, WSL management, Linux GVFS/portals/udisks2, macOS Finder/Quick Look/Keychain/`diskutil`/`hdiutil`, and an in-app read-only volume browser for FAT/exFAT/NTFS/ext4/ISO/UDF (safe FAT/exFAT write sessions are opt-in; APFS/HFS+ helpers and encrypted-volume unlock engines remain gated).

- **Share, transfer and actions:** Encrypted LAN-only **Nearby Transfer** (opt-in, mutual TLS, numeric pairing code), consolidated Share menus, typed custom Actions with argv-safe templates, and an out-of-process **plugin API v1** for actions, preview/column providers and archive providers.

- **Developer tools:** Native Git working-copy context (branch, merge/rebase state, conflicts, changed files, conflict selection), Copy Path As (absolute, relative, quoted, Unix, file URL, Markdown, folder tree), open in Terminal or detected editors/IDEs, custom Actions, command palette and rebindable shortcuts.

- **Accessibility, privacy and updates:** Keyboard-first flows, focus traps and restoration, axe-core WCAG checks, high-contrast and forced-colors tokens, reduced motion, live-region announcements; no telemetry or accounts; explicit update checks and downloads with signed-manifest verification when a release key is configured, plus automatic maintenance limited to Kestrel's own app-data folders.

[User guide](docs/user-guide.md) · [Keyboard shortcuts](docs/shortcuts.md) · [Known limitations](docs/limitations.md) · [Comparison with Arke](docs/arke-comparison.md) · [Plugin API](docs/plugins.md) · [Changelog](CHANGELOG.md)

## Performance

Media playback and real-world folders vary; these are Kestrel's own reproducible measurements, not a head-to-head race against another app. The reference machine is a Windows 11 Pro x64 host (Intel Core i7-10850H, 32 GB RAM, SSD, 125% scaling) unless noted. Arke's published numbers use a different PC and workload; read the caveats in [`docs/arke-comparison.md`](docs/arke-comparison.md#5-performance-claims-side-by-side-with-caveats).

| Measure | Kestrel 2.0.0 | What it means |
| --- | --- | --- |
| First paint, 1,000-item folder (real WebView2) | **92 ms p50 · 133 ms p95** | Owner-approved budget ≤100 ms p50 / ≤200 ms p95 |
| 100,000-item folder, backend scan (NTFS release) | **11.2 ms** first batch · **196 ms** full scan | Streamed in batches to a virtualized view |
| 100k indexed search, IPC p95 (real WebView2) | `name:invoice` **7 ms** · `kind:image` **3 ms** · `modified:today` **146 ms** | 100,100-entry fixture; ≤200 ms p95 target |
| 100k indexed search, UI p95 (real WebView2) | **71 ms** · **50 ms** · **186 ms** | Enter → rendered results, same three queries |
| Index 100,100 entries | **97.2 s** | Down from 786.2 s after batched metadata/FTS writes and query fast paths |
| Copy throughput | **95.3%** of native (256 MiB) · **1,457 MiB/s** on a 4 GiB file | Release engine on the reference host |
| Warm cold-start, spawn → Home visible | **804 ms p50 · 901 ms p95** | Real WebView2 release build, warm OS cache |
| Idle CPU | **0.0%** over 10 s | After removing implicit Home indexing on fresh installs |
| Idle memory, Windows WebView2 process tree | **466 MB working set · 193 MB private** | App process alone: 41.4 MB WS / 12.9 MB private; approved budget ≤500 MB WS / ≤225 MB private |

<details>
<summary><b>Known performance caveats</b></summary>

- The original &lt;150 MB idle-memory goal is not met with WebView2's multi-process runtime; the owner-approved revised budget is met and reported honestly.
- Details-view scroll of 10,000 rows at 125% scaling measured 52.1 fps (Icons and the harness reach 60 fps); this remains a documented exception.
- Linux interactive WebKitGTK sessions, real-Mac hardware, ARM64 hardware, live 150%/200% multi-monitor runs and long multi-window soaks remain manual QA items.
- Indexed search is opt-in; an unindexed folder uses the cancellable live walker and has different timings. Content extraction is off by default.

</details>

Raw data: [`docs/qa/performance.md`](docs/qa/performance.md) · [`docs/qa/indexed-search-2026-12-26.json`](docs/qa/indexed-search-2026-12-26.json) · [`docs/qa/phase14-verification.md`](docs/qa/phase14-verification.md)

## Install

Kestrel 2.0.0 is the current release line in this repository. Pick the download for your OS; every option ships the same features and settings.

### Windows 11

- **Microsoft Store MSIX (recommended once listed):** Store installs are signed and updated by Microsoft. Package locally with `pnpm msix` and follow [`docs/release/microsoft-store.md`](docs/release/microsoft-store.md).
- **NSIS setup (direct download and auto-update asset):** built by `pnpm dist:win` into `target/release/bundle/nsis/`; releases are attached to [GitHub Releases](https://github.com/malikrajat/kestrel/releases).
- **MSI fallback:** `pnpm --filter @kestrel/desktop tauri build --bundles msi`.
- **Standalone executable:** `pnpm build:exe` produces `target/release/kestrel.exe`; run it with `pnpm start`.

Kestrel checks GitHub Releases for updates on startup when enabled, verifies the signed update manifest and exact artifact digest, and downloads or installs only when you ask (except Store builds, which update through the Store). No administrator rights are requested at startup.

### Linux

Ubuntu 24.04+ and Fedora Workstation are Tier 1 (Wayland first, X11 supported); Debian stable, Arch and openSUSE Tumbleweed are Tier 2 with community testing. Build or install:

```bash
pnpm --filter @kestrel/desktop tauri build --bundles appimage,deb,rpm
```

AppImage, `.deb` and `.rpm` assets are published on releases. A Flatpak manifest is included and has been built, bundled, installed and launch-checked locally on GNOME 50; Snap is currently a metadata-validated template only. ARM64 Linux is source-build only.

### macOS universal

```bash
# On a Mac with Xcode Command Line Tools, rustup and pnpm:
pnpm install --frozen-lockfile
pnpm dist:mac          # universal .app + .dmg (verifies arm64 + x86_64 with lipo)
pnpm dist:mac:app      # universal .app only
pnpm dist:mac:dmg      # universal .dmg only
```

The macOS port lives in `crates/kestrel-platform-macos` and the macOS desktop wiring, keeping shared crates OS-neutral. It integrates Finder/Quick Look icons and thumbnails, Open With, native clipboard and drag-out, Trash with Put Back, `diskutil`/`hdiutil`, Disk Utility, Keychain-backed network mounts, Bonjour discovery, notifications, editors and terminals, `.webloc`/symlink aliases and `com.kestrel.*` extended attributes. Apple-only services (AirDrop, iCloud authentication, Handoff, Continuity) are intentionally out of scope. The universal build pipeline is implemented, but **real-Mac hardware QA and Apple Developer signing/notarization remain manual release steps**; local macOS builds are unsigned. See [`docs/qa/macos-verification.md`](docs/qa/macos-verification.md).

### Build from source

Requires Node 24.24.0 (CI pin; ≥22.13 works locally), pnpm 11, Rust 1.95.0 (`rust-toolchain.toml`), and on Linux the WebKitGTK 4.1 development packages. On macOS, Xcode Command Line Tools are required.

```bash
pnpm install --frozen-lockfile
pnpm tauri:dev        # run Kestrel in development
pnpm build:web        # type-check + production frontend build
pnpm test             # Vitest unit/integration tests
cargo test --workspace
```

Full prerequisites, bundling and release steps: [`docs/release/build.md`](docs/release/build.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## FAQ

### Is Kestrel really free?

Yes. Kestrel is MIT-licensed with no paid tier, upsell or feature gate. Sponsorship is optional and helps fund maintenance, Apple signing/notarization and hardware testing.

### Does Kestrel need administrator rights?

No. Kestrel runs as your normal account and never elevates itself. When a single copy, move, delete or in-app volume step is refused for lack of permission, Kestrel explains what needs administrator permission and why, then — only after you choose **Continue as administrator** — asks Windows (UAC), Linux (polkit/`pkexec`) or macOS (`osascript`) for that operation. Declining changes nothing. Credentials are never stored by Kestrel.

### Does Kestrel run `git` to show conflicts?

No. The working-copy bar and entry marks come from reading `.git/HEAD`, in-progress operation markers and `.git/index` directly. Hooks, filters, fsmonitor and repository-configured programs are never executed. The first version reports branch, merge/rebase/cherry-pick/revert/bisect state, conflicts and stat-changed files; split indexes and SHA-256 repositories report status as unavailable instead of guessing.

### Why is macOS marked as a universal port rather than a signed download?

The Rust port, platform crate, desktop wiring and `pnpm dist:mac` universal build command are implemented. Real-Mac hardware verification, Apple Developer signing and notarization require hardware and credentials the project does not yet have in its release pipeline, so local builds are unsigned and the macOS QA items stay documented rather than claimed as complete.

### Does Kestrel collect any data?

No telemetry, analytics, accounts or ads. Kestrel contacts GitHub only for update checks and downloads (which you can disable), and reaches network locations you open yourself. Indexing, Nearby Transfer, shell integration and updates' automatic checks are opt-in or configurable. See [`docs/legal/privacy.md`](docs/legal/privacy.md).

### How does Kestrel compare with Arke?

They share a speed-first Rust philosophy, but make different trade-offs. Arke is a GPUI Windows explorer with a Linux preview, a layout editor, Shelf, a fast Recycle Bin path and very fast CopyFile2-based copies. Kestrel is a Tauri 2 + React app on Windows, Linux and macOS with deeper search, tags, tools, plugins, crash-resilient operations, an in-app volume browser and a separate elevation prompt. The full source-backed comparison is in [`docs/arke-comparison.md`](docs/arke-comparison.md).

## What Kestrel won't do

These boundaries are deliberate; details and alternatives live in [`docs/limitations.md`](docs/limitations.md) and [`docs/faq.md`](docs/faq.md).

- **No telemetry, accounts, ads or cloud sync engine.** Kestrel detects cloud sync roots and uses provider verbs; it does not log you into OneDrive, iCloud or Google Drive.
- **No self-elevation and no stored credentials.** Only the operation that needs administrator permission asks; the app itself stays at normal rights.
- **No silent overwrites or unrecoverable guesses.** Conflicts ask first; elevation runs only after confirmation; updates download and install only on request.
- **No executing repository code to inspect a folder.** No `git`, hook, fsmonitor or extension runs in-process just because you opened a folder.
- **No replacing Windows shell components wholesale.** No Start menu, taskbar, desktop or Open/Save dialog hijack. Kestrel offers opt-in, reversible shell verbs and an optional folder handler with File Explorer kept as the fallback.
- **No bundled office suite, browser engine or video decoder.** Previews use local handlers, the OS webview and optional external adapters (LibreOffice, 7-Zip, `ffmpeg`).
- **No Windows 10, iOS or Android.** Windows 11+ x64 is primary; Arm64 is best-effort; Linux ARM64 is source-only; macOS is a universal port awaiting real-Mac signing and QA.
- **No RAR creation, disc burning or SSD secure-erase promise.** RAR reading uses an optional installed 7-Zip; secure delete states clearly that SSDs, copy-on-write filesystems and backups cannot be guaranteed.
- **No in-process plugin code.** Plugin runtimes run out-of-process with argv arrays, timeouts and output caps; note that plugin permissions remain advisory and not an OS sandbox (see [`docs/plugins.md`](docs/plugins.md)).

## Feedback

- **Report a bug or request a feature:** open a [GitHub issue](https://github.com/malikrajat/kestrel/issues) with your Kestrel version, OS and steps to reproduce.
- **Export diagnostics first:** Settings → About & Updates → **Export diagnostics** writes a local zip with versions, settings shape and logs (no file contents). UI and failed-operation errors are also captured in Kestrel's local logs.
- **Security problems:** follow [`SECURITY.md`](SECURITY.md) instead of opening a public issue.
- **Troubleshooting:** [`docs/troubleshooting.md`](docs/troubleshooting.md) covers Nearby Transfer/firewalls, indexing privacy, logs, updates, archives and volumes.

## Supporting Kestrel

Kestrel is free and MIT-licensed. If it helps you or your company, please consider sponsoring its maintenance, Apple signing/notarization and hardware-testing fund:

[![Sponsor Kestrel on GitHub Sponsors](https://img.shields.io/badge/Sponsor%20Kestrel-%E2%9D%A4-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/malikrajat)

**Sponsor link:** https://github.com/sponsors/malikrajat

The same Sponsor button appears in the software itself — in the title bar, on the Home page, in the Help menu and command palette, and in Settings → About & Updates — so you can support Kestrel without leaving the app. GitHub also shows a **Sponsor** button on the repository thanks to [`.github/FUNDING.yml`](.github/FUNDING.yml).

## Building from source

```bash
pnpm install --frozen-lockfile
pnpm tauri:dev                         # run
pnpm exec biome check .                # lint + format check
pnpm --filter @kestrel/desktop typecheck
pnpm --filter @kestrel/desktop test    # Vitest
pnpm --filter @kestrel/desktop test:e2e
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

`CARGO_TARGET_DIR=target/rebuild-release pnpm build:exe` builds an isolated release executable without touching a running app's binary. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers conventions, [`docs/release/build.md`](docs/release/build.md) covers packaging, and [`KESTREL-PLAN.md`](KESTREL-PLAN.md) is the single source of truth for scope, decisions and roadmap.

## Code signing policy

Local builds produced from this repository are **unsigned** unless release credentials are configured. Windows Authenticode certificates, Microsoft Store Partner Center identity, Linux package-signing keys and the Ed25519 update-signing key are owner/external release prerequisites; the signed update-manifest verification pipeline, canonical JSON schema and release-workflow hooks are implemented and tested, while real certificates and signed artifacts are still pending. On macOS, unsigned local builds trigger Gatekeeper's standard "unidentified developer" prompt; Apple Developer ID signing/notarization is optional in the release workflow and awaiting real-Mac validation. No signing identity, Store listing or notarized build is claimed before it exists.

## Privacy

Kestrel does not collect or send telemetry about you or your files. It contacts only:

- GitHub (`api.github.com`, `github.com`, release asset hosts) to check for and download updates when you enable or request them;
- network shares, cloud provider folders, remote mounts or Nearby Transfer peers that **you** open or opt into;
- plugin runtimes that you install and explicitly run (out-of-process, local).

Settings, tags, comments, favorites, recents, view memory, index databases and logs stay in Kestrel's local app-data folders (`%APPDATA%\Kestrel`, `%LOCALAPPDATA%\Kestrel`; XDG paths on Linux; `~/Library/Application Support/Kestrel`, `~/Library/Caches/Kestrel`, `~/Library/Logs/Kestrel` on macOS). Secrets such as SFTP/WebDAV/network credentials go to the OS credential store. Full policy: [`docs/legal/privacy.md`](docs/legal/privacy.md) · threat model: [`docs/security/threat-model.md`](docs/security/threat-model.md) · security audit: [`docs/security/security-audit-2026-12-20.md`](docs/security/security-audit-2026-12-20.md).

## Acknowledgements

Kestrel is built with [Tauri 2](https://tauri.app/), [Rust](https://www.rust-lang.org/), [React](https://react.dev/), [Vite](https://vite.dev/), [Radix UI](https://www.radix-ui.com/), [TanStack Virtual](https://tanstack.com/virtual), SQLite FTS5 and [PDF.js](https://mozilla.github.io/pdf.js/). Third-party license texts and notices are in [`docs/legal/third-party.md`](docs/legal/third-party.md).

Thanks to [Koimsurai/Arke](https://github.com/Koimsurai/Arke) for openly documenting its design rules, operation semantics and benchmarks. Arke is AGPL-3.0 and none of its source code is used or copied here; the comparison in [`docs/arke-comparison.md`](docs/arke-comparison.md) is clean-room research, and the Git working-copy context and administrator confirmation were implemented independently from public behaviour and ideas. The README layout also follows Arke's structure with Kestrel's own words, facts and screenshots.

## License

[MIT](LICENSE) © Rajat Malik. Kestrel is free and open source; third-party components remain under their own licenses (see [`docs/legal/third-party.md`](docs/legal/third-party.md)). No AGPL-3.0 code from Arke is included.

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
| **Kestrel** | Swift, lightweight file manager for Windows 11 and Linux, pairing File Explorer’s file-management power with Finder-style browsing. Eight views, tabs, Quick Look, tags, Smart Folders and fast indexed search. | [![Website](https://img.shields.io/badge/Website-kestrel.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://kestrel.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows_%7C_Linux-success?logo=github&logoColor=white)](https://github.com/malikrajat/kestrel/releases/latest) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/kestrel) |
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
| **kestrel.rajatmalik.dev** | **Kestrel** — product site for the private, offline file manager for Windows 11 and Linux, showing its eight views, Finder-style flow, power tools and performance figures. | [![Website](https://img.shields.io/badge/Website-kestrel.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://kestrel.rajatmalik.dev/) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/kestrel-web) |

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
