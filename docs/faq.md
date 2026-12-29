# Frequently asked questions

**Is Kestrel a fork of Windows File Explorer or Finder?**
No. It is a native Tauri 2 app (Rust backend + React webview UI) built from scratch for Windows 11+,
Linux and macOS. Finder navigation ideas (Columns, Quick Look, tags, aliases, Stacks, Smart Folders)
are re-implemented natively; on macOS Kestrel uses native macOS integrations (Quick Look, AppKit
clipboard/drag-out, Keychain, `diskutil`, Trash) while Apple-only protocols/services remain out of
scope. See [`docs/limitations.md`](limitations.md) and
[`docs/qa/macos-verification.md`](qa/macos-verification.md).

**Does it send telemetry or upload my files?**
No. There is no analytics/crash-upload SDK and all tags, settings, index data and logs stay local. The
only app-originated network requests are optional GitHub Release update checks/downloads for the
repository you configure, links you explicitly click (allowlisted HTTPS hosts), and Nearby Transfer
when you opt in and send/accept files on your LAN. OS-mediated SMB/cloud operations go through the OS
and its installed provider clients. See [`docs/legal/privacy.md`](legal/privacy.md).

**Is my Home folder indexed by default?**
No. Indexing is strictly opt-in: fresh installs have no indexed locations until you add one in
Settings → Search or tick the onboarding option. Content search is additionally off by default.

**Which package should I install on Windows?**
Microsoft Store MSIX is recommended (Store manages signing and updates). The MSI is the local/offline
fallback; MSIX sideloading requires trusting the signing certificate. See
[`docs/release/microsoft-store.md`](release/microsoft-store.md).

**Why is the MSIX/installer unsigned in this build?**
The signing pipeline hooks are implemented, but Authenticode/GPG certificates, Store identity and
signed-release keys are external owner prerequisites. Microsoft Store submissions are re-signed by
Microsoft; local builds are development/QA artifacts until certificates are installed.

**Why does Nearby Transfer need a firewall rule?**
It uses LAN discovery (UDP broadcast, default port 47823) and direct TLS connections between devices.
No internet relay is used. Allow Kestrel on private networks; see [`docs/troubleshooting.md`](troubleshooting.md).

**Does Nearby Transfer use the cloud or Apple AirDrop?**
No. It is an independent opt-in LAN protocol with mutual TLS, ephemeral certificates and a 6-digit
pairing code confirmation, implemented with rustls in `crates/kestrel-transfer`.

**Can I run custom commands on files?**
Yes, via Settings → Actions. Commands are user-defined and normally run with argument arrays (paths are
never shell-interpolated); an explicit shell mode is available with a warning. Actions require
confirmation by default and never run automatically on selection/preview.

**Why can't I open RAR archives or extract PDF pages?**
RAR reading is delegated to an optional installed 7-Zip (list/extract only; no RAR creation). PDF page
extraction/merge/split/watermark and image crop/resize/rotate/convert/markup are built in (Phase 14.04);
audio/video trim/convert beyond native PCM WAV requires an optional `ffmpeg` on PATH or
`KESTREL_FFMPEG`.

**What about MTP phones/portable devices?**
In-app MTP browsing is deferred (Phase 14.07). Use the "Open in system file manager" fallback from This
PC; drives, SMB shares, cloud sync roots and WSL are supported natively/best-effort.

**How do I back up or move my settings, tags and Smart Folders?**
Settings → Advanced exports/imports settings JSON; Actions and Smart Folders also support JSON
export/import. Diagnostics export creates a local zip of logs/versions/settings (no file contents).
User data lives under `%LOCALAPPDATA%\Kestrel` / `%APPDATA%\Kestrel` (Windows) or XDG directories on
Linux.

**Is Linux Wayland supported? Does it need X11?**
Wayland is the primary target and X11 is supported; GNOME and KDE are reference desktops. Interactive
GNOME/KDE trust prompts, portals, polkit and udisks dialogs are documented manual QA items.

**Why is text/scroll slightly different on Linux?**
Linux uses WebKitGTK (vs WebView2/Chromium on Windows). Media codecs and AT-SPI screen-reader support
depend on the distro; previews and accessibility expose fallbacks and known limitations are documented
in [`docs/qa/parity-audit.md`](qa/parity-audit.md).

**Is there a macOS release? Can I help test or sponsor it?**
Kestrel now includes a universal macOS port for Apple Silicon and Intel Macs (`pnpm dist:mac` builds a
universal `.app` + `.dmg`); see the README and [`docs/qa/macos-verification.md`](qa/macos-verification.md).
The macOS code is compile-checked and helper-tested, but a signed/notarized public release still needs
real-Mac hardware QA, Apple Developer signing/notarization and Gatekeeper acceptance. If you would like
to help test on a Mac or support signing/hardware costs, you can sponsor the project via GitHub Sponsors:
[https://github.com/sponsors/malikrajat](https://github.com/sponsors/malikrajat). Thank you!

**Does Kestrel clean up its own caches and temporary data automatically?**
Yes. In addition to Rust's compile-time memory safety and the webview's own JavaScript garbage collector,
Kestrel runs an automatic maintenance sweep shortly after launch, every 30 minutes while open, and a
lightweight sweep on exit. It prunes old logs/diagnostics/update downloads, stale cache temp files and
expired undo backups, caps thumbnail/preview caches, truncates SQLite WAL files, trims old metadata-cache
rows and releases idle in-memory caches. Only Kestrel's own app-data folders are touched; your files and
Trash are never modified by this sweep (Trash auto-purge is a separate setting). You can still clear
preview/thumbnail caches manually in Settings → Preview. Set `KESTREL_DISABLE_AUTO_MAINTENANCE=1` only for
troubleshooting.

**Has Kestrel been security reviewed for company installs?**
Yes — see [`docs/security/security-audit-2026-12-20.md`](security/security-audit-2026-12-20.md) for the
strict review, fixed findings, dependency scan results, deployment guidance and residual risks (notably that
code-signed release artifacts still depend on external certificates/Store identity).

**Can Kestrel open drives formatted for another OS (APFS, HFS+, ext4, NTFS, ISO)?**
Yes, under **This PC → Volumes on this PC**. Kestrel lists partitions from every physical
disk (GPT/MBR/APM, including hidden/unmounted ones). Readable foreign filesystems open in
Kestrel read-only through a versioned userspace provider; Quick Look, Open With and drag-out
stage a bounded temporary copy, and copy-out uses the normal operation engine (progress,
pause/cancel, conflicts, verify-copy, journal). FAT32/exFAT can be edited in-app only after
the explicit "Open this drive for editing in Kestrel" confirmation. APFS is **never**
advertised writable on Windows/Linux. btrfs, XFS, ReFS, classic HFS, swap and LVM2 are
detected-only with an explanation.

**Which filesystems can Kestrel write to without extra helpers?**
FAT12/FAT16/FAT32 and exFAT. Volumes that are dirty/unclean, hibernated, or mounted by the OS
stay read-only. On Windows/Linux the normal OS drive letter/mount point remains the primary
path for natively mounted volumes; the in-app volume provider is for drives the OS will not
mount (or mounts read-only) and hidden partitions. ext4/HFS+ write helpers are optional,
gated and **not shipped** in this build; enabling writes on those filesystems returns a typed
error. Optional BitLocker/LUKS unlock helpers report "not installed" until a helper build is
installed and manually verified; APFS FileVault unlock code exists but real macOS-created
FileVault images are still pending manual QA. See
[`docs/qa/phase15-verification.md`](qa/phase15-verification.md) and the consolidated
[`docs/limitations.md`](limitations.md) for the full cross-platform format matrix (including
optional NTFS read-write on macOS and Mac-formatted drives on Windows).

**Can I use a Windows NTFS pen drive on a MacBook with full read/write?**
macOS reads NTFS out of the box but mounts it read-only. If you install the optional external
**macFUSE + `ntfs-3g`** helper, Kestrel detects it and Drive Properties offers **“Mount
read-write with ntfs-3g…”** / **“Remount read-write with ntfs-3g…”** (administrator
authorization required; no driver is bundled). Without it, use a third-party NTFS driver or
format the drive as **exFAT**, which is read-write on Windows, macOS and Linux. Kestrel’s
in-app volume browser remains NTFS read-only on every platform.

**Can I use an APFS or HFS+ (Mac-formatted) drive on Windows with full read/write?**
No — not natively and not in Kestrel. Windows does not mount APFS/HFS+; Kestrel’s in-app
volume browser can browse/preview and copy files out **read-only** via its helper with admin
permission, but cannot write/rename/delete. Use **exFAT** for cross-platform read-write, or a
third-party Windows APFS/HFS+ driver. Details: [`docs/limitations.md`](limitations.md).

**How do I report a bug or security issue?**
Use the GitHub issue templates for bugs/features (include diagnostics export if appropriate). Report
security vulnerabilities privately per [`SECURITY.md`](../SECURITY.md) — do not open public issues.
