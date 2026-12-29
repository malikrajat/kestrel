# Kestrel — Known limitations, format support and compatibility notes

**Last updated:** 2026-12-26

This is the consolidated, user-facing list of what Kestrel supports, what it
does not support yet, and which features depend on macOS/Windows/Linux itself or
on optional external tools. For implementation evidence see
[`docs/qa/parity-audit.md`](qa/parity-audit.md),
[`docs/qa/macos-verification.md`](qa/macos-verification.md) and
[`docs/qa/phase13-verification.md`](qa/phase13-verification.md).

---

## 1. Platform support and verification status

| Platform | Status | Notes |
|---|---|---|
| Windows 11 x64 (and newer) | Fully supported | Windows 10 is not supported. Windows 11 Arm64 is best-effort/conditional. |
| Ubuntu 24.04+ / Fedora Workstation | Fully supported | Wayland first, X11 supported; AppImage + deb + rpm. Interactive GNOME/KDE desktop checks are manual QA. |
| Debian stable / Arch / openSUSE Tumbleweed | Supported with community testing | AppImage recommended; Linux Arm64 source builds only. |
| macOS 11+ (Apple Silicon + Intel) | Implemented, universal build | `pnpm dist:mac` builds a universal `.app` + `.dmg` (`arm64` + `x86_64`). Compiled/cross-checked and pure-helper tested; **real Mac hardware QA and Apple signing/notarization are still manual release steps** (see `docs/qa/macos-verification.md`). |
| iOS / Android | Not supported | Desktop file manager only. |

### macOS signing / Gatekeeper
- Local macOS builds are unsigned unless Apple Developer signing/notarization
  credentials (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`) are
  provided to the release workflow. Unsigned `.dmg` downloads trigger the
  standard Gatekeeper “unidentified developer” prompt (open via right-click →
  Open). No signed/notarized macOS artifact has been validated on real hardware
  in this workspace.
- Windows Authenticode / Microsoft Store identity / signed update manifests are
  likewise owner/external release prerequisites; local builds are unsigned. The
  signed update-manifest verification pipeline (Ed25519 canonical manifest +
  artifact-digest signatures, scripts, release-workflow hooks) is implemented
  and tested, but releases remain unsigned until the owner configures the real
  keys/certificates and signed artifacts are produced.

---

## 2. Filesystem and removable-drive support

Kestrel has two relevant layers:

1. **Normal local browsing** — whatever macOS/Windows/Linux mounts. Kestrel
   reads/writes it as the OS allows.
2. **In-app universal volume browser (Phase 15)** — can open an unmounted disk
   image or raw device read-only/read-write through a privileged helper, without
   the OS mounting it. Its write support is intentionally limited to filesystems
   with a safe in-app driver.

### 2.1 What each operating system mounts natively

| Format | Windows | Linux | macOS |
|---|---|---|---|
| NTFS | Read + write | Read + write (with kernel/ntfs3/ntfs-3g) | **Read-only by default** |
| FAT32 | Read + write | Read + write | Read + write (4 GB single-file limit) |
| exFAT | Read + write | Read + write | Read + write |
| APFS | Not mountable natively | Not mountable natively (Kestrel read-only in-app helper) | Read + write |
| HFS+ | Not mountable natively | Kernels may mount read-only/read-write; Kestrel read-only in-app | Read + write |
| ext2/3/4 | Not mountable natively | Read + write | Not mountable natively |
| btrfs / XFS | Not mountable | Read + write | Not mountable |
| ReFS | Read + write (basic) | Not mountable | Not mountable |
| ISO 9660 / UDF | Read-only | Read-only | Read-only |
| BitLocker / LUKS / FileVault | Detected; unlock helpers not shipped | Detected; unlock helpers not shipped | Detected; unlock helpers not shipped |

### 2.2 Kestrel in-app volume browser (all platforms)

| Format | Read | Write in-app |
|---|---|---|
| FAT12 / FAT16 / FAT32 / exFAT | Yes (pure-Rust `hadris-fat`) | Yes (explicit consent, admin helper) |
| NTFS | Yes, read-only (`hadris-ntfs`) | **No** (no in-app NTFS write engine) |
| ext2 / ext3 / ext4 | Yes, read-only (`ext4-view`) | No (optional ext write helper not shipped) |
| APFS (incl. multiple child volumes, FileVault code path) | Yes, read-only via `kestrel-volume-helper` (`hadris-apfs`) | No (optional write helper not shipped) |
| HFS+/HFSX | Yes, read-only via helper (`hfsplus`) | No (optional write helper not shipped) |
| Classic HFS (non-plus) | No | No |
| btrfs / XFS / ReFS / swap / LVM2 | Detection only, not browsable | No |
| ISO 9660 / UDF | Yes, read-only | No |
| BitLocker / LUKS / FileVault unlock | Not available (helper engines not shipped) | No |

- In-app volume open on a physical device requires the privileged broker helper
  (UAC on Windows, `pkexec` on Linux, macOS administrator authorization via
  `osascript`). Without admin permission only OS-mounted metadata is shown.
- In-app volume writes never modify a volume the OS has mounted (the OS mount
  path is used instead), are opt-in with an explicit consent dialog, and are
  unavailable for dirty/encrypted/unsupported filesystems.
- Kestrel never formats, partitions, repairs or runs `mkfs`-style commands.
  Formatting is delegated to Disk Utility (macOS), GNOME Disks (Linux) or the
  Windows format/shell tools.
- APFS/HFS+ in-app write helpers, ext4/HFS+ write helpers, and
  BitLocker/LUKS/FileVault unlock engines are **not shipped**; protocol/UI/
  typed-error paths are present and gated. Real FileVault validation is pending.

### 2.3 Windows pen drive on a MacBook

| Pen drive format | Result on macOS / Kestrel |
|---|---|
| **exFAT** | Full read + write out of the box. Best cross-platform choice. |
| **FAT32** | Full read + write out of the box (4 GB per-file limit). |
| **NTFS** | **Reads out of the box** (macOS mounts NTFS read-only; Kestrel browses/previews/copies files off it). Writing/renaming/deleting requires the optional NTFS read-write integration below. |

#### Optional NTFS read-write on macOS (`ntfs-3g` + macFUSE)
- macOS itself does not provide NTFS writing. Kestrel integrates with an
  **optional external** macFUSE + `ntfs-3g` helper; it does **not** bundle or
  install a driver automatically.
- Install on the Mac (example via Homebrew):
  ```bash
  brew install --cask macfuse
  brew install gromgit/fuse/ntfs-3g-mac
  # approve the macFUSE system extension in System Settings if macOS asks, then reopen Kestrel
  ```
- When macFUSE and `ntfs-3g` are detected:
  - Drive Properties for an NTFS volume shows **“Mount read-write with ntfs-3g…”**
    / **“Remount read-write with ntfs-3g…”**.
  - Kestrel unmounts macOS’s read-only mount if needed, asks for administrator
    authorization, mounts the volume read-write at `/Volumes/<name>`, and then
    the normal Kestrel copy/move/rename/delete features work on that mounted
    folder.
  - Eject/Unmount tries `diskutil` first and falls back to an administrator
    `umount` for FUSE mounts, then ejects the device.
- **Limitations of the macOS NTFS integration:**
  - Requires external macFUSE + `ntfs-3g` (not bundled); without them NTFS stays
    read-only and the drive tool is shown disabled with the install hint.
  - Requires macOS administrator authorization for mounting/remounting and
    sometimes for unmounting FUSE mounts.
  - The volume is mounted at `/Volumes/<name>` (or `/Volumes/<name>-1` if that
    name is already used by another mounted volume); it may not appear in
    Finder’s sidebar as a regular disk, but it appears in Kestrel under Computer
    and as a normal `/Volumes/...` folder.
  - If an NTFS drive was unplugged without ejecting, or is dirty/hibernated
    Windows, `ntfs-3g` may refuse or mount read-only; reconnect it to Windows and
    run `chkdsk`/eject cleanly first.
  - Do not use Kestrel’s in-app volume browser expecting NTFS writes: the
    in-app NTFS driver is read-only on every platform. Writing NTFS on macOS
    relies on the OS-mounted `ntfs-3g` volume.
  - Alternative: install a third-party NTFS driver (Paragon Microsoft NTFS,
    Tuxera NTFS, etc.); once macOS mounts the drive read-write, Kestrel uses it
    as a normal local folder. Or format the pen drive as exFAT.
  - This NTFS helper path has not been exercised on real Mac hardware in this
    workspace (macFUSE requires a real macOS system extension); it is a manual
    QA item in `docs/qa/macos-verification.md`.

### 2.4 Mac-formatted drive (APFS / HFS+) on Windows

**Short answer: not full read-write out of the box; no, Windows and Kestrel
cannot write to APFS/HFS+ on Windows.**

| Mac format | On Windows with Kestrel |
|---|---|
| **APFS** | Windows does not mount APFS. Kestrel can open the volume **read-only** with its in-app volume browser/helper (when admin scan/helper is available): browse, preview and copy files out. **No write/rename/delete**; no in-app APFS write helper is shipped. |
| **HFS+ / HFSX** | Same: Windows does not mount it; Kestrel in-app volume helper reads it **read-only** and can copy files out. **No write**. |
| **exFAT / FAT32** | Full read-write on Windows (and macOS/Linux), as above. |

Options for full read-write on Windows:
1. **Format the drive as exFAT** (best cross-platform format; works on Windows,
   macOS and Linux; note exFAT has no journaling and a 4 GB+ file support).
2. Use a third-party Windows APFS/HFS+ driver (e.g. Paragon APFS for Windows,
   Paragon HFS+ for Windows, MacDrive) so Windows mounts it read-write; Kestrel
   then accesses it as a normal Windows drive. Kestrel does not bundle such a
   driver.
3. Future Kestrel work: optional APFS/HFS+/NTFS/ext write helpers are not part
   of this release.

On Linux, APFS is likewise **read-only** in Kestrel; HFS+ may be kernel-mounted
(and writable if the kernel supports it), while Kestrel’s in-app helper remains
read-only.

### 2.5 Other drive/media limitations

- **MTP / portable devices (phones, cameras)** are deferred; Kestrel falls back
  to opening them through the system file manager (Windows shell namespace /
  Linux GVFS).
- **Optical/ISO/UDF** volumes are read-only.
- **Disk images** (`.img`, `.iso`, `.bin`) are inspected read-only in-app; macOS
  mounts `.dmg`/`.iso` read-only via `hdiutil`; Linux does not mount disk images
  through Kestrel (use the desktop’s disk-image mounter); Windows uses
  `Mount-DiskImage`.
- **Network shares**: SMB/UNC on Windows; SMB/SFTP/WebDAV/NFS through GVFS on
  Linux; SMB/AFP/NFS/WebDAV via Finder on macOS. SFTP is not natively mountable
  by Finder on macOS. Credentials are never written to settings/logs; optional
  remember uses Credential Manager (Windows), Secret Service keyring (Linux) or
  macOS Keychain.
- **Cloud**: no provider APIs, OAuth or sync engine. Kestrel only detects local
  sync roots (OneDrive, Dropbox, Google Drive, Nextcloud, ownCloud, iCloud Drive
  local folder on macOS or iCloud for Windows when present). iCloud Drive sync
  requires Apple’s client/account; Kestrel never asks for Apple credentials and
  does not link Apple frameworks in shared crates. On macOS, iCloud Drive is
  browsed only as the local `~/Library/Mobile Documents/com~apple~CloudDocs`
  folder.
- **Network discovery on macOS** is best-effort Bonjour (`dns-sd` / `smbutil`);
  Windows network discovery uses Win32 WNet; Linux uses GVFS/Avahi.

---

## 3. Feature limitations and accepted gaps

### macOS-specific
- Finder cannot be replaced as the default folder handler; the
  default-file-manager toggle is Windows/Linux-only. macOS offers a
  `~/Applications/Kestrel.app` launcher link instead.
- The macOS window uses a native Overlay title bar with traffic lights; the
  Windows-style minimize/maximize/close buttons are hidden on macOS.
- macOS system “Recent Documents” is not imported into the OS recent list (Kestrel
  keeps its own Recents). Desktop Trash shows Finder-deleted items and Kestrel’s
  own Put Back metadata; Finder-deleted items without Kestrel metadata restore to
  the home folder by fallback.
- macOS Keychain/notifications/Quick Look/Trash/network/keychain operations were
  compile-checked and helper-tested; interactive macOS prompts and VoiceOver
  remain manual QA on a physical Mac.
- `osascript` admin helpers show macOS’s own authorization dialog; if it is
  cancelled, operations return a typed access-denied error.

### Apple-only services (out of scope)
- AirDrop, iCloud authentication/sync engine, Handoff, Continuity, Universal
  Clipboard, iPhone Mirroring and Sidecar are not implemented. Nearby Transfer
  is a separate encrypted LAN protocol between Kestrel instances, not AirDrop.
- No Apple proprietary assets/fonts/icons are bundled.

### Windows / Linux platform-specific
- **Windows-only:** Explorer shell context-menu extensions, shell verbs
  (`Open in Kestrel`), default file-manager takeover, taskbar Jump Lists,
  taskbar overlay/flash, Win+Shift+E global shortcut, native Explorer property
  sheets, OS Share UI, WSL discovery/terminal integration.
- **Linux-only:** `.desktop` launcher installation and default file-manager
  toggle, XDG portal notifications, GVFS, udisks2 mounts, GNOME Disks
  delegation, Secret Service keyring via `secret-tool`.
- **macOS-only:** Quick Look icons/thumbnails, AppKit clipboard/drag-out,
  `diskutil`/`hdiutil` mount flow, Finder network mounts, macOS Keychain,
  `defaults` accent/appearance, Terminal/iTerm2/etc. app launching.
- **OS Share sheet:** supported on Windows only (`supportsShare` is false on
  Linux and macOS; Nearby Transfer, Copy Path and cloud provider actions remain
  available).

### Archives, previews and documents
- Office/iWork previews are best-effort extraction (OOXML/ODF/text/PDF); there is
  no bundled office suite. Optional LibreOffice adapter requires a local
  `soffice` install.
- RAR archives are **read-only** and require an optional installed 7-Zip
  external adapter; RAR creation is not supported.
- Archive extract/compress jobs are not undoable (source archives are preserved;
  extracted/created files can be deleted manually). Nested archives are browsed
  lazily; very large/malformed archives can hit safety limits (zip-slip/bomb/
  size guards).
- Archive contents are not indexed by search; browse the archive directly.
- PDF page extraction/merge/split/watermark/page numbers and image crop/resize/
  rotate/convert/markup are built in (Phase 14.04). Audio/video trim/convert with
  non-PCM-WAV formats requires an optional `ffmpeg` on PATH or `KESTREL_FFMPEG`;
  codecs are limited to what that ffmpeg build supports and native PCM WAV trim
  works without ffmpeg. RAR creation and advanced repair remain unsupported.
- Search full-text indexing is opt-in and bounded; content inside archives is not
  indexed; huge drives are limited to configured index roots.

### Operations, Trash and updates
- In-app volume writes are limited to the formats listed in §2.2; everything
  else is read-only or unsupported.
- Trash auto-purge and Empty Trash follow the OS Trash/Recycle Bin semantics;
  corrupt Trash entries are shown with an error rather than hidden.
- Kestrel does not replace Windows Explorer taskbar/Start/search entry points and
  cannot fully replace Finder; shell integration is opt-in/limited as above.
- Updates check GitHub Releases (when configured) and download verified assets
  only on explicit user action; **code signing/notarization keys are external
  prerequisites**. Store/MSIX installs update through Microsoft Store.
- No telemetry, no accounts, no cloud sync, no ads. Diagnostics export is manual
  and redacts file contents; logs include paths unless “Redact paths” is enabled.

### Accessibility, performance, localization
- Automated axe checks and keyboard/focus tests pass; manual screen-reader
  passes (Narrator/NVDA, Orca/AT-SPI, VoiceOver) and physical 150–200% scaling/
  multi-monitor checks remain manual QA.
- Linux WebKitGTK exposes a less complete AT-SPI bridge than Chromium/UIA.
- Idle memory on Windows WebView2 is above the original 150 MB target; the
  revised budget is recorded in `docs/qa/performance.md` (owner-approved).
- Performance measurements were taken on Windows 11 + WSL; macOS real-hardware
  performance has not been measured.
- English-only UI in this release (all strings are externalized in
  `apps/desktop/src/i18n/en.json`); RTL layout mirroring and translations are
  deferred.
- Non-UTF-8 Linux filenames are displayed lossily.

### Packaging and deployment
- Flatpak is built, bundled, installed and launch-checked locally (WSL2 Ubuntu 24.04, GNOME 50/25.08
  runtime; `Kestrel_1.7.0_x86_64.flatpak`), but Flathub/store publishing and interactive strict-sandbox QA
  are still pending. Snap remains a reference template whose YAML/AppStream/desktop metadata is validated
  (`pnpm verify:packaging`, `appstreamcli validate`, `desktop-file-validate`, YAML parse) but unbuilt,
  install-untested and unpublished. Official Linux release bundles are AppImage/deb/rpm.
- Windows Arm64 and Linux Arm64 are best-effort/source-build-only targets; core
  crates pass ARM64 compile checks (CI repeats them), but no ARM64 bundle or
  hardware run is verified.
- Git history through 1.7.0 is on `origin/main`; the current post-1.7.0 working
  tree (macOS port, Phase 15.02-15.05, Phase 14 gap fixes/docs) is uncommitted,
  so remote GitHub Actions has not yet validated those changes. Local CI
  equivalents were reproduced on Windows 11 and WSL2 Ubuntu 24.04. No git tags
  have been created yet.

---

## 4. Quick compatibility cheat-sheet

| Scenario | Expected result |
|---|---|
| Windows NTFS pen drive → MacBook, read files | Yes, works out of the box (read-only mount). |
| Windows NTFS pen drive → MacBook, write files | Only with macFUSE + `ntfs-3g` installed (Kestrel drive tool “Mount read-write with ntfs-3g…”) or a third-party NTFS driver. Not bundled. |
| Windows exFAT/FAT32 pen drive → MacBook | Read + write out of the box. |
| Mac APFS/HFS+ pen drive → Windows, read files | Kestrel in-app volume browser can read (read-only) via helper with admin permission; Windows itself does not mount APFS/HFS+. |
| Mac APFS/HFS+ pen drive → Windows, write files | **No** in Kestrel; use exFAT/FAT32 or a third-party Windows driver. |
| Mac exFAT/FAT32 pen drive → Windows | Read + write out of the box. |
| Linux ext4 pen drive → Windows | Kestrel in-app volume browser reads ext4 read-only; Windows does not mount it; no write. |
| Windows NTFS pen drive → Linux | Read + write (kernel ntfs3 or ntfs-3g); in-app Kestrel NTFS browser is read-only. |
| Encrypted BitLocker/LUKS/FileVault drive | Detected; unlock not available in this build. |
| Android phone via USB (MTP) | Not browsed in-app; opens in system file manager fallback. |

If you need a format that works everywhere with full read-write support, use
**exFAT** (or FAT32 for small drives/files under 4 GB).
