# ADR-008 — Drives, This PC, network shares, cloud sync roots and portable-device decision

- **Status:** Accepted (Phase 10 implementation decision)
- **Date:** 2026-12-16
- **Context:** Phase 10 ("Drives, This PC, network, cloud and devices") adds
  drive/volume management, SMB/UNC browsing and discovery, mapped drives /
  Connect to Server, cloud sync-root detection with provider actions, and the
  conditional portable-device/MTP scope. The app must stay Tauri-free in core
  crates, expose all OS access through the `PlatformIntegration` abstraction
  (`kestrel-core::platform`), and never store credentials in plain text.

## Decision

### 1. Normalized Phase 10 contract and capability flags

`crates/kestrel-core/src/phase10.rs` defines the typed DTOs and pure helpers
used by every layer:

- `DriveInfo` (id, label, mount point/label, fs type, `kind` =
  fixed/removable/optical/network/ramdisk/root/unknown, `media_type` =
  ssd/hdd/removable/optical/network/root/unknown, capacity bytes, flags
  read-only/removable/optical/network/ejectable/canUnmount/canMount,
  `mount_state`, source), `DriveToolInfo`, `ComputerOverview`,
  `PortableDevicesInfo`.
- `NetworkResource`, `NetworkDiscovery`, `NetworkConnectionRequest`,
  `NetworkConnection`, `RecentServer`.
- `CloudRoot`, `CloudPreferences`, `CloudFileStatus`, `CloudProviderAction`.

Pure helpers cover SMB/UNC conversion (`smb_uri_to_unc`, `unc_to_smb_uri`,
`is_network_uri`, `is_unc_path`), drive/cloud id normalization, cloud root
dedupe/merge (hidden + custom roots), Dropbox `info.json` and Nextcloud/
ownCloud config parsing, Windows cloud attribute classification, cloud-verb
label matching and fallback actions.

`PlatformCapabilities` gains `supports_drive_tools`,
`supports_mount_images`, `supports_map_network_drive`,
`supports_network_discovery`, `supports_cloud_provider_actions` and
`supports_portable_devices`. The shared UI (hub, sidebar, dialogs, Settings
"Cloud & Network") gates platform-specific affordances on these normalized
flags instead of branching on OS names.

### 2. This PC / Computer hub and drive metadata (10.01, 10.02)

- **Windows** (`kestrel-platform-win::phase10`): `GetLogicalDrives` +
  `GetDriveTypeW` + `GetVolumeInformationW` + `GetDiskFreeSpaceExW`;
  `IOCTL_STORAGE_QUERY_PROPERTY` seek-penalty check classifies SSD vs HDD;
  `WNetGetConnectionW` identifies mapped network drives. Fixed drives are
  never ejectable/unmountable. Mounted/unmounted states are normalized.
- **Linux** (`kestrel-platform-linux::{mounts,phase10}`): `/proc/self/mountinfo`
  parsing enriched with `lsblk --json` (labels, removable, transport,
  rotational) and `statvfs` capacity, including unmounted removable media
  exposed as mountable (`can_mount`, `mount_state = "unmounted"`).
- The desktop `get_computer_overview` command builds the Windows "This PC" /
  Linux "Computer" hub payload (standard folders, drives, cloud roots,
  network availability, Linux/WSL entries, portable-device fallback note).
- **Safe actions:** `mount_drive`, `unmount_drive` and `eject_drive` reject
  unsafe targets with typed `PROVIDER_UNSUPPORTED` explanations (e.g. fixed
  drives); Linux delegates to `udisksctl` with polkit prompts handled by the
  desktop; Windows ejects only removable/optical media.
- **Drive tools** are always delegated to the OS/native UI with confirmation
  in our dialog; Kestrel never implements destructive operations itself:
  - Windows: Format (shell `format` verb → native Format dialog), Optimize /
    TRIM (`dfrgui.exe`), BitLocker (Control Panel applet), Share/Sharing
    properties (native property sheet with fallback), Defender scan
    (`MpCmdRun.exe` when installed, typed `NOT_FOUND` otherwise), Check disk
    (`chkdsk.exe` in a console).
  - ISO/VHD/VHDX/IMG mounting uses PowerShell `Mount-DiskImage` with the path
    passed via the `KESTREL_IMAGE_PATH` environment variable (never string
    interpolation); validation is typed (`NOT_FOUND`, `INVALID_INPUT`).
  - Linux: GNOME Disks (`gnome-disks`) delegation when installed, otherwise a
    documented typed absence — no custom `mkfs` in v1.0.
- UI: `ComputerHub` (folders, drive tiles with accessible capacity
  progressbars and keyboard navigation, cloud roots, network entry, portable
  section), `DrivePropertiesDialog` (capacity, read-only/removable flags,
  refresh, safe action enablement with explanations, tool confirmation,
  mount-image flow), sidebar drive tree with capacity indicators.

### 3. Network filesystem, discovery and Connect to Server / Map Drive (10.03–10.05)

- **Windows:** UNC paths (`\\server\share`) are browsed/operated through the
  existing `LocalFsProvider` using normal Win32 file APIs, with polling
  watcher fallback. Connections use `WNetAddConnection2W`,
  `WNetCancelConnection2W` and `WNetGetConnectionW`; Windows credentials are
  handled by Windows (Credential Manager / `CONNECT_CMD_SAVECRED` when
  "remember" is selected) and never persisted by Kestrel. Discovery uses
  `WNetOpenEnumW`/`WNetEnumResourceW` over the network context with
  `RESOURCEDISPLAYTYPE_SHARE` handling.
- **Linux:** `smb://server/share` and other GVFS URIs are mounted with
  `gio mount` and mapped to the GVFS FUSE path
  (`/run/user/<uid>/gvfs/...`) for normal listing/operations; discovery
  reads `gio list network:///` (and per-server share lists) with an
  `avahi-browse` fallback; disconnect uses `gio mount -u`. Paths are watched
  with the polling watcher fallback where native notify is unavailable.
- **Command layer** (`apps/desktop/src-tauri/src/commands.rs`): network
  discovery runs in `spawn_blocking` with a 6 s timeout and returns normalized
  `NetworkDiscovery` results (`source=timeout` on expiry); all blocking WNet/
  GVFS calls are isolated. `resolve_path_input` recognizes `This PC`/
  `Computer`/`Network` virtual locations, UNC and GVFS URIs (resolving to a
  local browsable path), and keeps `resolve_path_input` free of raw OS
  branching through the platform trait.
- **Persistence:** recent servers are stored in `config/network.json`
  (`Phase10Store`) as URI/label/timestamp only — never passwords. On Linux,
  when "remember" is chosen and Secret Service is available, the password is
  stored in the OS keyring via the existing `secret_store` path; failures
  keep the session credential only and append an explanatory note. On
  Windows, credentials stay with Windows (`WNetAddConnection2W` /
  Credential Manager).
- **UI:** sidebar Network node + `NetworkHub` (explorer servers/shares,
  mapped drives, recent servers, empty/loading/error/timeout states with
  Retry/Cancel, Connect to Server on Linux, Map Network Drive on Windows) and
  `NetworkConnectDialog` (URI validation, drive letter selector, credentials,
  remember/bookmark toggles, platform-specific security copy explaining where
  credentials are stored). Recent servers can be cleared. Errors are mapped
  by Win32 error code / `gio` stderr to typed messages (auth failed,
  unreachable, timeout, offline, not found).

### 4. Cloud roots, iCloud handling and provider actions (10.06–10.08)

- **Detection without accounts or provider API calls:**
  - Windows: OneDrive (environment variables and `Software\Microsoft\OneDrive\
    Accounts` registry), iCloud for Windows **only when its sync root actually
    exists**, Dropbox (`info.json`), Google Drive, Nextcloud/ownCloud config;
    user-added generic sync folders.
  - Linux: known sync folders for Dropbox/Nextcloud/ownCloud/Google Drive/
    OneDrive and custom user folders.
  - Roots are deduped by normalized path and provider id; missing/relocated
    roots are not fabricated. Hidden ids and custom roots persist in
    `config/cloud.json` (`CloudPreferences`, `merge_cloud_roots`); remove
    clears hidden state too.
- **iCloud:** no Apple frameworks, no Apple account prompts, and never a
  fabricated node when iCloud for Windows is absent. About & Updates and
  Settings → Cloud & Network document that iCloud Drive requires Apple's
  Windows client and Apple account.
- **File status:** Windows reads real file attributes (recall-on-data-access,
  offline, pinned/always-keep, cloud placeholder flags) and maps them to
  `CloudFileStatus` (`cloud`, `provider`, `onlineOnly`, `alwaysKeep`,
  `attributes`); Linux applies best-effort placeholder detection (e.g.
  `.nextcloud` files) with documented limits. Files remain normal local
  filesystem items.
- **Provider actions:** On Windows, cloud-relevant shell verbs enumerated by
  the existing isolated shell-menu helper (e.g. "Always keep on this device",
  "Free up space", "Share", "Copy link", "Version history", "Open online")
  are surfaced in the item context menu and Details/Get Info cloud section;
  when unavailable, typed fallback actions are shown (`fallback_cloud_actions`,
  e.g. Open provider folder / Open web). Linux offers Open provider folder /
  Open web fallbacks. Cloud path handling is local-path based, so copying a
  path writes the local path.
- **UI:** sidebar/Home v3/This PC cloud roots with provider labels and
  show/hide settings (`sidebar.showDrives`, `showNetwork`, `showCloud`);
  entry badges (`online-only`, `always keep`), Details column, hydration
  spinner/handling when opening placeholder files, and failure messages.

### 5. Portable devices / MTP and arbitrary shell namespaces (10.10, conditional)

**Decision: defer full portable-device/MTP support to Phase 14.07 and ship the
plan's approved fallback now.** Effort/risk of a Windows shell namespace
bridge and Linux GVFS MTP integration exceeds Phase 10 budget and carries
device-specific safety concerns (eject/format/rename). `get_computer_overview`
reports `portableDevices: { deferred: true, ... }` with a note naming
Phase 14.07, and this PC UI shows a clear "Open in system file manager"
fallback (`open_system_file_manager`, opening the user's home/selected folder
in the OS file manager) instead of pretending to browse MTP devices. No
fabricated device list is shown. Control Panel/printers and similar
namespaces use the same fallback. The plan's requirement to record the
decision is satisfied by this ADR.

### 6. Home v3, sidebar polish and persistence (10.09)

- Home hub shows drives summary (counts/capacity), cloud roots summary and
  quick access/recents/tags integration through existing stores; drive/cloud
  navigation flows into `ComputerHub` / cloud folder views.
- Sidebar locations render drives (expandable tree with capacity progress
  bars, accessible labels via i18n), Network node, cloud roots and WSL/
  Linux entries, honoring `sidebar.showDrives`, `showNetwork`, `showCloud`
  toggles from Settings → Cloud & Network.
- New UI strings are in `apps/desktop/src/i18n/en.json`; styling uses
  existing design tokens.

### 7. Testing and capabilities

- Pure helpers and platform behavior are unit-tested (core, Windows, Linux
  crates); desktop store persistence and command-level validation are tested.
- Frontend: deterministic mock backend (`mock_phase10.ts`, mock FS fixtures
  for Windows UNC/OneDrive and Linux GVFS/Nextcloud), `Phase10.test.tsx`
  scenarios, Playwright `e2e/phase10.spec.ts`, and real Windows
  `smoke:phase10` over Tauri/WebView2/CDP (real drives/capabilities, typed
  errors, cloud custom root/status/actions, network validation/discovery
  timeout, UI hub/properties/Settings).
- Capability flags mean a platform without a feature (e.g. no ISO mount on
  Linux) surfaces the typed absence instead of broken controls.

## Consequences and accepted gaps

- Real SMB servers with valid/invalid credentials, mapped-drive reconnect at
  sign-in and disconnect-mid-copy behavior remain manual QA; automated tests
  cover normalization, validation, typed error mapping, discovery timeout,
  and recent-server persistence.
- Real OneDrive/iCloud/Dropbox/Nextcloud clients with live accounts remain
  manual QA; detection, dedupe, hide/custom/remove persistence, attribute
  mapping, verb matching and fallbacks are automated-tested.
- Linux interactive GNOME/KDE GVFS SMB connect, GNOME Disks format, and USB
  udisks mount/eject require a Linux desktop session and remain manual QA
  (WSL2 runs cover parsers/arg builders/path mapping/cloud fixture detection
  and the polling watcher).
- Drive tools (Format/Optimize/BitLocker/Sharing/Defender/chkdsk) and real
  ISO/VHD mount are delegated to native OS UI and are intentionally not
  launched by automated smoke (only validation, refusals, and tool
  availability are asserted).
- MTP/portable devices are deferred to Phase 14.07 (this ADR); fallback works.
