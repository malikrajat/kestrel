# Phase 9 verification — Windows shell and Linux desktop integration

- **Date:** 2026-12-16
- **Scope:** `KESTREL-PLAN.md` Phase 9 items 9.01–9.17 and exit gate.
- **Windows host:** Windows 11 x64 (primary), WSL2 Ubuntu 24.04 available.
- **Linux verification host:** WSL2 Ubuntu 24.04 (`/home/rajat_malik/kestrel-linux`, Rust 1.100.1, Node 24.24/pnpm 11.5.1).
- **Decision record:** `docs/adr/ADR-007-platform-integration.md`.

## Implemented evidence by item

| Item | Implementation evidence |
|---|---|
| 9.01 | `crates/kestrel-core/src/platform.rs` DTOs + `PlatformIntegration` trait; `crates/kestrel-platform-win/src/phase9.rs` `WinPlatform`; `crates/kestrel-platform-linux/src/phase9.rs` `LinuxPlatform`; `apps/desktop/src-tauri/src/platform_bridge.rs` (single trait access point; `media_cache.rs`/`commands.rs` routed through it); typed capabilities command; frontend consumes capability flags via `stores/platform.ts` (WSL/desktop-launcher/shell/taskbar flags), no OS branching in new shared UI. |
| 9.02 | STA COM guards with shared in-process `COM_SHELL_LOCK`, `OleInitialize` for shell menu/clipboard flush, owner HWND plumbing, HRESULT error mapping, PIDL/`IShellItemImageFactory`/`IContextMenu` helpers; helper-process protocol (`--shell-helper`) with response JSON files; `ShellHelperResponse` preserves typed error codes. Tests: `win_impl` COM/icon/menu tests, `shell_menu` tests, `platform_bridge` cache/response tests. |
| 9.03 | Windows shell icons (`IShellItemImageFactory`, `SHGetFileInfoW` fallback), shell thumbnails fallback, overlay detection (`SHGFI_OVERLAYINDEX` + read-only attribute) → `get_icon_overlays`; frontend batches overlays in `stores/resources.ts` and renders accessible badges in `EntryVisual.tsx` with SVG fallback glyphs. Tests: `reports_readonly_and_shell_overlays`, real smoke PNG icon + read-only overlay. |
| 9.04 | `crates/kestrel-platform-win/src/shell_menu.rs`: recursive classic `IContextMenu` tree enumeration (separators, submenus, disabled/checked, canonical verbs, best-effort HBITMAP icons), canonical ANSI verb dispatch with owner HWND/`OleFlushClipboard`. Tests: `enumerates_rich_shell_menu_for_file_and_background`, `multi_selection_within_one_folder_is_supported`, real smoke Copy verb → real OS clipboard, background menu. |
| 9.05 | Frontend `viewShared.tsx`: app commands first, promoted shell verbs (`Print`/`Edit`/`Create shortcut`/`Restore previous versions`/`Pin to Start`), `Show more options` submenu rendering the complete nested classic menu with loading/warning/error/empty states. ADR-007 records classic-bridge approach (not mirroring modern `IExplorerCommand`). Tests: Phase9 Vitest + Playwright e2e nested 7-Zip submenu invocation. |
| 9.06 | Helper process isolation (4 s enumeration timeout → killed with warning/diagnostics; 1.2 s invocation detach), 20 s/32-entry cache with invalidation/clear and settings change clearing, `shellVerbsEnabled` troubleshooting switch, handler name/CLSID diagnostics (`context_menu_diagnostic_handlers`), `tracing::warn!` failure log; async Tauri commands via `spawn_blocking`. Tests: cache unit tests, smoke timeout/isolation/cache/disabled-setting checks. |
| 9.07 | `open_native_properties` owner HWND/pages (existing extended), `open_windows_shell_verb` (`ShellExecuteExW`), `open_default_apps_settings`, `open_shortcut_location` (`IShellLinkW`/`IPersistFile`), Settings button for Default apps, shortcut "Open file location" menu item, drive verbs available through shell command bridge for Phase 10 entry points. |
| 9.08 | Per-user `HKCU\Software\Classes` verbs for Directory/Drive/Background ("Open in Kestrel", "Open in new tab", "Open in new window", background variants), status/install/uninstall commands, Settings panel, clean unregister; documented approved fallback in ADR-007 (signed sparse-MSIX COM package optional future). Real smoke verifies registry install/status/command paths/uninstall. |
| 9.09 | Windows default folder handler toggle (`Directory\shell`/`Drive\shell` → `Kestrel.Open`) with backup file `win-integration-backup.json`, one-click disable/restore, limitations copy, Default apps button; Settings switch updates persisted `integrations.defaultFileManager`. Real smoke verifies enable, backup file, restore previous value (and `Directory\shell`/`Drive\shell` results). |
| 9.10 | Windows `wt.exe -d`, `pwsh -NoExit -WorkingDirectory`, `powershell -NoExit -Command Set-Location -LiteralPath`, `cmd /K cd /d`, override support, WSL UNC → `wsl.exe -d <distro> --cd <path>`, launched through `ShellExecuteExW` so consoles get valid stdio (direct NUL stdio caused cmd exit in smoke and was fixed). Linux terminal detection order and per-emulator arguments (`--working-directory=`, `--workdir`, `--directory`, `--working-directory`, `start --cwd`, inherited cwd). UI: context menu (items/background/WSL), command bar, Settings override/detected list, i18n, accessible labels. Tests: Linux `builds_terminal_arguments_per_emulator`, `detects_terminals_in_preference_order`; Windows terminal tests + smoke real cmd process verified running at folder then closed; missing path typed errors. |
| 9.11 | `share_items` via shell Share verb (helper) + `ShellExecuteExW` fallback, Linux portal/unsupported result; context menu + command bar Share; opt-in OS notifications (`operations.osNotifications`, default off) wired to operation engine terminal events; Windows toast identity `app.kestrel.desktop`; taskbar overlay (`ITaskbarList3::SetOverlayIcon` active/paused/error/none), flash taskbar opt-in (`flashTaskbarOnCompletion`, `FlashWindowEx`), taskbar progress preserved; single-instance activation existing; jump-list tasks deferred (optional). Settings switches + i18n. Tests: Settings Phase9 Vitest/Playwright, code inspection wiring, smoke theme/appearance; actual share sheet/toasts/flash visually manual. |
| 9.12 | Custom manifest embedded via `apps/desktop/src-tauri/build.rs`: Common Controls v6, Windows supportedOS, `dpiAware true/pm`, `dpiAwareness PerMonitorV2`, `longPathAware true`, UTF-8 active code page; `get_system_appearance` (personalization, accent registry, high contrast), theme/accent sync in `AppShell`/`theme.ts`, `sync_window_theme` → `DwmSetWindowAttribute(DWMWA_USE_IMMERSIVE_DARK_MODE)`, preserved `forced-colors` CSS; long path >260 char Rust test; snap layouts/Alt+Space custom-titlebar falls documented gap. Smoke verifies appearance/accent/theme command. |
| 9.13 | `list_wsl_distros` UTF-16LE-aware `wsl.exe --list --verbose` with quiet+registry fallback, states/versions/default; sidebar Linux (WSL) section (capability gated) with refresh/spinner/unavailable/empty states, distro tooltip/default marker, navigation to `\\wsl.localhost\<distro>\` (`wsl$` fallback helper), context menu Open/New Tab/Open in Terminal/Refresh; `resolve_wsl_path` + "Copy Linux path"; WSL "Connecting…" loading state with Cancel; `open_in_terminal` maps WSL UNC to `wsl.exe --cd`. Tests: Windows parser/UTF-16/UNC/args unit tests; Vitest/Playwright sidebar + terminal; real smoke finds real Ubuntu-24.04 distro, maps path, resolves UNC root, verifies `wsl.exe` echo. |
| 9.14 | `crates/kestrel-platform-linux/src/xdg.rs`: XDG base dirs + `user-dirs.dirs`, executable lookup, MIME lookup (`xdg-mime` + built-in map), robust `.desktop` parser (localized names, TryExec/OnlyShowIn/NotShowIn/NoDisplay/Hidden/MimeType/Categories/Path), safe Exec tokenizer + field-code expansion, `gio open`/portal fallback, recent XBEL parser + `list_recent_documents` command, gsettings/kdeglobals/GTK appearance/font/accent detection, Secret Service via `secret-tool` (stdin store/lookup/delete + commands). 10 Linux unit tests cover parsers/args. |
| 9.15 | `crates/kestrel-platform-linux/src/mounts.rs`: mountinfo parser (octal unescape, pseudo/snap filter, dedupe), `lsblk --json` enrichment, `statvfs` capacity, udisksctl mount/unmount/power-off with typed errors, Settings mounts list with Unmount/Eject/Refresh; portal notifications/OpenURI via `gdbus` with notify-send/xdg-open fallback; no GNOME/KDE libs; MTP deferred Phase 10. 4 Linux mount unit tests; smoke Windows list_mounts; Linux Settings e2e mock. |
| 9.16 | `.desktop` launcher generation/install/uninstall (`kestrel.desktop` with Name/Comment/Exec quoting/Icon/Categories/MimeType/StartupWMClass) + `update-desktop-database` best effort + Settings panel/commands; Linux default file manager via `xdg-mime default` with `mimeapps.list` fallback, backup file `linux-integration-backup.json`, restore previous on disable, DE caveats copy. Tests: `generates_quoted_desktop_entry…`, `default_file_manager_toggle_sets_and_restores_previous_handler`, `default_file_manager_toggle_without_previous_removes_association`, `installs_and_uninstalls_desktop_entry`; e2e mock panel. Send-to-device hook deferred/document; Wayland/X11 desktop session manual. |
| 9.17 | Verification runs below; real Windows `smoke:phase9`; Phase9 Vitest + Playwright specs; this QA document; ADR-007; plan checkboxes/gates/progress log updated. |

## Automated verification runs

### Frontend (Windows host, 2026-12-16)

- `pnpm exec biome check .` → clean (192 files).
- `pnpm --filter @kestrel/desktop typecheck` → clean.
- `pnpm --filter @kestrel/desktop test` → **33 files / 202 tests passed** (adds `Phase9.test.tsx` 5 scenarios + client/mock updates).
- `pnpm --filter @kestrel/desktop build` → production build succeeded.
- `pnpm --filter @kestrel/desktop test:e2e` → **39 passed, 6 skipped** (gated benchmark specs), including new `e2e/phase9.spec.ts` (2 scenarios: context-menu/Show more options/WSL terminal; Integrations settings shell-extension/default-file-manager/launcher/mounts) and unchanged visual snapshots.

### Rust — Windows 11 x64

- `cargo fmt --all -- --check` → clean.
- `cargo clippy --workspace --all-targets -- -D warnings` → clean.
- `cargo test --workspace` → **242 passed, 2 ignored** (ignored are the existing long-running manual benchmark tests), including new platform-win Phase 9/shell-menu/overlay/WSL/terminal/long-path tests (28 total in platform-win, up from 17), platform-bridge cache/response tests (desktop 65, up from 60), and platform-linux stub test.
  - Summary per crate: core 41; fs-local 15 (+1 ignored); metadata 14; ops 18 + engine 17; platform-linux stub 1; platform-win 28; preview 24; search 13 + 6 (+1 ignored); desktop 65.
- `cargo build --release -p kestrel-desktop --features custom-protocol` → succeeded (release LTO build).
- `pnpm --filter @kestrel/desktop smoke:phase9` → **REAL_SMOKE_PHASE9_OK** (real Tauri/WebView2 over CDP):
  - capabilities (shell menu/extension/default FM/WSL/taskbar overlay/long paths), Windows appearance/accent/theme sync;
  - native icon PNG data URL + read-only overlay badge;
  - isolated helper enumeration (`process-helper`), verbs + separators, canonical Copy/Properties, cache hit/invalidation/reset, folder background menu, real Copy verb populates real OS file clipboard, invalid id → `INVALID_INPUT`, disabled setting warning;
  - terminal detection (`cmd.exe`), missing path `NOT_FOUND`, real cmd override launch verified running at marker folder then closed;
  - real WSL discovery (`Ubuntu-24.04`, `wsl-cli`), `\\wsl.localhost` path, Linux path mapping, `wsl.exe` echo, UNC root resolves as local location;
  - shell extension registry verbs install/status/command/drive/background/uninstall cleanup;
  - default file manager enable → `Kestrel.Open`, backup file under app config dir, disable → previous handler restored;
  - Windows unsupported Linux keyring returns `PROVIDER_UNSUPPORTED`, `list_mounts` returns normalized list.

### Rust — Linux (WSL2 Ubuntu 24.04)

- `cargo fmt --all -- --check` → clean.
- `cargo clippy --workspace --all-targets -- -D warnings` → clean (Linux rustc 1.100.1).
- `cargo test --workspace` → **253 passed, 2 ignored** (core 43; fs-local 17 +1 ignored; metadata 14; ops 18 + engine 17; platform-linux 36; platform-win stub 0; preview 24; search 13 + 6 +1 ignored; desktop 65). `kestrel-platform-linux`'s **36 tests** include 10 XDG/desktop/MIME/XBEL/theme/keyring-arg tests, 4 mountinfo/lsblk/udisks tests and 7 Phase 9 Linux platform tests (terminal arg builders/order, desktop entry generation, default file manager toggle+restore+deselect, launcher install/uninstall, terminal error handling).
- Frontend e2e platform-agnostic branches are covered by the mock Linux override in Vitest and by the same Playwright spec when run on a Linux Chromium host in CI.

## Residual / manual QA notes (documented gaps)

- Windows third-party shell extensions with hung/broken handlers (7-Zip/VS Code/Git/OneDrive/Defender/Cast/Send to): enumeration/invocation architecture is isolated with timeout and diagnostics; actual third-party matrix and a deliberately hung handler remain manual QA (build-dependent shell differences).
- Owner-drawn shell-menu icons are best-effort (real `HBITMAP` only; semantic/fallback icons otherwise).
- Windows Share UI, toast notifications, taskbar overlay glyphs and `FlashWindowEx` completion flash are wired and unit/type-checked; visual/manual sign-off on a desktop session remains manual (smoke avoids opening the modal Share sheet).
- Snap layouts on the custom title bar and native `Alt+Space` system menu are known gaps (custom titlebar).
- Jump-list tasks are optional and deferred.
- Linux interactive GNOME (Wayland + X11) and KDE Plasma (Wayland + X11) checks — Open With launches, portal notifications/OpenURI, USB udisks2 mount/unmount/eject with polkit prompts, `.desktop` launcher trust, Secret Service `secret-tool` store/lookup, MIME default set/revert via GUI — require a Linux desktop session and remain manual QA; WSL2 automated runs cover parsers, argument builders, isolated temp-XDG launcher/default-manager flows and the full Rust suite.
- WSL Open Terminal actual window launch is not spawned by the smoke script; command argument construction is unit-tested, `wsl.exe` execution and UNC path resolution are verified live, and WSL terminal launch is manual QA.
- MTP/portable devices remain Phase 10 conditional / Phase 14; Flatpak is not a v1.0 target; AppImage/deb/rpm sandbox caveats documented in ADR-007.
- Real SMB/exFAT metadata and Linux filesystem matrix checks remain in Phase 10/13 QA.
