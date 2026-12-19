# ADR-007 — Platform integration abstraction and Phase 9 OS bridges

- **Status:** Accepted (Phase 9 implementation decision)
- **Date:** 2026-12-16
- **Context:** Phase 9 ("Windows shell and Linux desktop integration") requires native Windows shell menus/icons/overlays/dialogs/extension verbs, terminal launch, share/notifications/taskbar polish, WSL discovery, and Linux XDG/`.desktop`/portal/udisks/launcher/default-file-manager support while keeping the shared UI OS-agnostic.

## Decision

### 1. One normalized service contract

`kestrel-core::platform` defines the DTOs (`ShellVerb`, `ShellMenuResponse`,
`IconOverlay`, `TerminalInfo`, `WslDiscovery`, `WslDistro`, `WslPath`,
`ShellExtensionStatus`, `DefaultFileManagerStatus`, `MountInfo`,
`RecentDocument`, `DesktopEntryStatus`, `SystemAppearance`,
`PlatformCapabilities`, ...) and the `PlatformIntegration` trait
(`kestrel_core::PlatformIntegration`). Each platform crate implements the trait:

- `kestrel-platform-win::platform()` → `phase9::WinPlatform`
- `kestrel-platform-linux::platform()` → `phase9::LinuxPlatform`
- Non-native hosts compile a typed stub returning `PROVIDER_UNSUPPORTED` (or
  empty lists) so `cargo test --workspace` stays portable.

The desktop shell accesses the trait only through
`apps/desktop/src-tauri/src/platform_bridge.rs` (`platform()`); icon/thumbnail
serving, Open With, properties, shell menus, terminals, sharing, appearance,
WSL, mounts, launcher/default-manager status and keyring all go through it.
The webview consumes normalized Tauri commands and declared capability flags
(`get_platform_capabilities`), not raw OS checks. The only host checks left in
shared Rust code are genuinely platform-only capabilities already isolated in
the platform crates (clipboard/DnD/elevation) and the feature-gated build
script.

### 2. Windows COM foundation, isolation, timeout and diagnostics (9.02, 9.06)

- Every in-process shell call initializes COM in an STA via a `ComGuard` RAII
  guard (tolerating `RPC_E_CHANGED_MODE`), and drops the apartment afterwards.
  The shell-menu bridge uses `OleInitialize`/`OleUninitialize` and
  `OleFlushClipboard` so clipboard verbs (Copy) flush delayed-rendered data
  before the isolated helper exits.
- In-process COM shell calls are serialized by a process-wide
  `COM_SHELL_LOCK` to keep shell providers/image-list helpers deterministic
  across `spawn_blocking` worker threads. The lock is never held across a
  nested `ComGuard` (the thumbnail fallback explicitly drops its guard before
  calling icon extraction).
- **Shell context-menu enumeration and invocation run in an isolated helper
  process** (`kestrel --shell-helper <request.json> <response.json>`). The
  helper starts without the Tauri runtime, performs one operation and writes a
  JSON response; it can only hang or crash itself.
  - Enumeration timeout: `4000 ms` (process killed, warning returned to the UI,
    structured failure logged with paths/HRESULT and candidate context-menu
    handler names/CLSIDs read from `HKCR`/`HKCU` handler keys).
  - Invocation wait: `1200 ms`; if the helper is still alive it is assumed to
    be showing a modal dialog/launcher and is deliberately left running.
  - Properties canonical verb is routed to in-process `SHObjectProperties`
    with the real owner HWND so native sheets stay owned by the main window.
- Menu metadata is cached in memory (`TTL = 20 s`, capacity `32`, keyed by
  sorted selection + background folder) with explicit invalidation after
  invocation, cache-clear command, and clearing on settings changes.
- Setting `integrations.shellVerbsEnabled` (Settings → Integrations) disables
  third-party shell-verb enumeration entirely for troubleshooting.

### 3. Compact context menu + "Show more options" (9.05)

We intentionally **do not mirror modern `IExplorerCommand` providers**. The UI
presents app commands first (Open/Quick Look/Open With/Clipboard/Rename/
Duplicate/Tags/New/Delete, etc.), promotes a small allowlist of classic shell
verbs when available (`Print`, `Edit`, `Create shortcut`, `Restore previous
versions`, `Pin to Start`), and exposes the complete classic `IContextMenu`
tree under **Show more options** (recursive submenus, separators, disabled and
checked states, best-effort icons). This guarantees every registered shell verb
(7-Zip, Git/VS Code, Defender, Send to, Cast, Restore previous versions, ...)
is reachable, avoids top-level clutter, and tolerates build-dependent Windows
11 shell differences. Linux has no universal third-party context-menu protocol;
the shared app menu + Open With + Open in Terminal cover the standard needs.

### 4. Windows icons, overlays, shell dialogs and special verbs (9.03, 9.07)

- Icons: `IShellItemImageFactory::GetImage` then `SHGetFileInfoW` fallback;
  thumbnails: `IShellItemImageFactory` thumbnail/bigger-size passes then icon
  fallback; frontend keeps SVG fallback glyphs.
- Overlays: `SHGetFileInfoW(SHGFI_OVERLAYINDEX)` maps shortcut/shared/offline/
  cloud/sync indices (unknown indices as `other:<n>`) and read-only metadata is
  reported separately; the UI renders deduplicated accessible badges (the
  webview batches `get_icon_overlays` requests and falls back silently).
- Native dialogs/special verbs: `open_native_properties` (`SHObjectProperties`
  with tab/page names, foreground owner HWND), `open_windows_shell_verb` via
  `ShellExecuteExW` with `SEE_MASK_INVOKEIDLIST`, `open_default_apps_settings`
  (`ms-settings:defaultapps`), and `open_shortcut_location` (`.lnk` target
  resolution through `IShellLinkW`/`IPersistFile` then reveal). Native security
  dialogs are never impersonated.

### 5. Shell extension fallback (9.08)

A signed sparse-MSIX COM `IExplorerCommand` package would require package
identity/partner signing and is not shippable in this unsigned local stage.
Per the plan's explicit fallback, Kestrel installs **per-user registry
verbs** under `HKCU\Software\Classes` (no admin rights): "Open in Kestrel",
"Open in new tab", "Open in new window" for `Directory`/`Drive` and "Open in
Kestrel"/"Open in new tab" for `Directory\Background`. Install/uninstall is
clean and reversible (`get/install/uninstall_shell_extension`), survives
Explorer restarts, and the optional signed COM sparse-MSIX package remains a
documented future upgrade.

### 6. Default file manager (9.09 / 9.16, D-09)

- Windows: opt-in per-user shell default (`Directory\shell`/`Drive\shell`
  default value → `Kestrel.Open`), with previous values backed up to
  `config/win-integration-backup.json` before the first change and one-click
  restore. The UI displays the limitations verbatim: taskbar/Start and some
  Windows Explorer flows still open File Explorer; this is not a full
  replacement.
- Linux: installs `kestrel.desktop` into `$XDG_DATA_HOME/applications` and
  sets `inode/directory` default via `xdg-mime default` when available with a
  direct `mimeapps.list` fallback; previous handler is backed up to
  `config/linux-integration-backup.json` and restored on disable. DE caveats
  are shown in the UI.

### 7. Open in Terminal (9.10)

Neither platform builds a shell command string from user-controlled input;
Linux spawns an argument array, and Windows launches console programs through
`ShellExecuteExW` with a validated parameter string so the new console gets
valid stdio handles (direct `Command` spawning with NUL stdio made `cmd.exe`
exit immediately, found by real smoke and fixed):

- Windows: tries Windows Terminal (`wt -d <dir>`), then PowerShell 7
  (`pwsh -NoExit -WorkingDirectory`), Windows PowerShell
  (`-NoExit -Command Set-Location -LiteralPath '<escaped>'`), or `cmd /K`
  fallback; setting override selects an id/path. WSL UNC paths call
  `wsl.exe -d <distro> --cd <linux-path>`.
- Linux: detects `x-terminal-emulator`, `gnome-terminal`, `konsole`, `kitty`,
  `alacritty`, `wezterm`, `foot`, `xfce4-terminal` in order with each
  emulator's correct working-directory flag (`--working-directory=`,
  `--workdir`, `--directory`, `--working-directory`, `start --cwd`) or
  inherited cwd; unknown override paths get a plain launch.

The selected file resolves to its parent folder; a folder resolves to itself;
missing paths return typed `NOT_FOUND`.

### 8. Share, notifications and taskbar (9.11)

- Share: Windows first finds and invokes the shell `share` canonical verb via
  the isolated helper (Windows Share UI for the selection), falling back to
  `ShellExecuteExW("share")`; Linux uses portal OpenURI/share hook or exposes
  the unsupported method. Share failures surface a clear message pointing to
  Show more options → Share and Nearby Transfer (Phase 12).
- Toast notifications: existing `tauri-winrt-notification` path with
  `app.kestrel.desktop` identity; now opt-in (`operations.osNotifications`,
  default off so routine operations stay quiet). Linux uses the portal
  notification method via `gdbus` with `notify-send` fallback.
- Taskbar: existing Tauri progress bar stays wired; Windows adds a taskbar
  overlay icon (`ITaskbarList3::SetOverlayIcon`, stock status icons for
  active/paused/error, cleared when idle), opt-in `flash_taskbar_on_completion`
  uses `FlashWindowEx`, and both only run when the setting is enabled.
- Jump list tasks are optional and deferred; single-instance activation already
  exists from Phase 2.

### 9. DPI, theme, accent and long paths (9.12)

`build.rs` embeds a custom Windows manifest with Common Controls v6,
Windows 10/11 `supportedOS`, `dpiAware true/pm`, `dpiAwareness PerMonitorV2`,
`longPathAware true` and UTF-8 active code page. The webview maps OS
appearance (Windows personalization/accent registry; Linux gsettings/KDE
config) on theme/accent = "os", bridges dark/high-contrast to
`DwmSetWindowAttribute(DWMWA_USE_IMMERSIVE_DARK_MODE)`, and keeps the existing
`forced-colors` CSS. Snap layouts on the custom title bar and native
`Alt+Space` system menu are documented gaps (custom decorated=false window).
Long-path round-trip is covered by a Rust test (path > 260 chars).

### 10. WSL (9.13)

`wsl.exe --list --verbose` is decoded as UTF-16LE (BOM/zero-byte heuristic),
with quiet-list + registry (`HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss`)
fallback. Discovered distributions appear in the sidebar Linux (WSL) section
with default/state/version in the tooltip, refresh, context-menu Open / Open in
New Tab / Open in Terminal / Refresh, and navigate to
`\\wsl.localhost\<distro>\` (`\\wsl$\<distro>\` fallback when reachable). First
access can start a stopped distribution; the folder loading view shows a WSL
"Connecting…" state with a Cancel button. `resolve_wsl_path` maps UNC paths to
Linux paths for "Copy Linux path"; operations go through the local filesystem
provider on the UNC path (POSIX metadata limitations documented in UI/docs).

### 11. Linux XDG, mounts, portals and keyring (9.14–9.16)

- XDG base dirs/`user-dirs.dirs`, executable lookup, built-in MIME map plus
  `xdg-mime query filetype`, freedesktop icon theme (existing), robust
  `.desktop` parser (localized `Name[]`, `OnlyShowIn`/`NotShowIn`, `NoDisplay`,
  `Hidden`, `TryExec`, `MimeType`, `Categories`, `Path`), field-code-safe Exec
  tokenization/expansion (`%f %F %u %U %i %c %k %%`; deprecated codes dropped),
  `gio open`/portal/xdg-open fallback, recent-files XBEL parser (best-effort
  read-only command `list_recent_documents`), theme/font/accent detection
  (gsettings + kdeglobals + GTK env), and Secret Service access via
  `secret-tool` (store value on stdin, lookup, clear; clear error when
  libsecret is unavailable). No hard GNOME/KDE library dependency is added.
- Mounts: `/proc/self/mountinfo` parser with octal unescaping and pseudo/
  snap filtering, enriched with `lsblk --json` (labels/removable/transport),
  `statvfs` capacity, and `udisksctl mount/unmount/power-off` actions with
  typed authorization/not-found/missing-udisks errors (polkit prompts appear
  through the desktop). Settings → Integrations lists removable/optical mounts
  with Unmount/Eject.
- Desktop launcher: `kestrel.desktop` template with Name/Comment/Exec
  quoting/Icon/Categories/FileManager/System/FileTools/MimeType/
  StartupWMClass, installed to `$XDG_DATA_HOME/applications` with
  `update-desktop-database` best effort, plus uninstall. "Send to device"
  hook is optional/deferred. Flatpak is not a v1.0 target; AppImage/deb/rpm
  caveats are documented.

### 12. Consequences and accepted gaps

- UI stays platform-agnostic; new features are declared via capabilities.
- Known gaps recorded for the Phase 12 parity audit:
  - multi-selection shell menus require items from the same folder;
  - modern `IExplorerCommand` providers are not mirrored (all verbs remain
    reachable through classic Show more options);
  - owner-drawn shell menu icons are best-effort (only real HBITMAPs extracted;
    frontend shows semantic/fallback icons otherwise);
  - snap layouts / native Alt+Space system menu with the custom title bar;
  - jump list tasks (optional in 9.11);
  - Windows Share UI depends on the shell share verb/support for the item type;
  - Linux interactive GNOME/KDE Wayland+X11/USB/portal verification cannot be
    fully automated in WSL2; covered by parser/unit tests, a headless WSL
    launcher test and documented manual QA.items;
  - MTP/portable devices remain Phase 10 conditional / Phase 14.
