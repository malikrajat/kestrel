# Frequently asked questions

**Is Kestrel a fork of Windows File Explorer or Finder?**
No. It is a native Tauri 2 app (Rust backend + React webview UI) built from scratch. Finder navigation
ideas (Columns, Quick Look, tags, aliases, Stacks, Smart Folders) are re-implemented natively; no Apple
frameworks or macOS builds are involved.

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
RAR reading is delegated to an optional installed 7-Zip (list/extract only; no RAR creation). Extract
PDF pages and advanced image/audio/video editing are deferred to Phase 14.04; Quick Actions v2 ships
Create PDF from images and Convert image.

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

**Why isn't there a macOS release? Can I help?**
Kestrel is built and maintained by an independent developer. I would love to support the macOS community too,
but I do not currently have a MacBook or Apple hardware to build, sign and test a macOS release properly — and
I would rather not publish an untested build. If you would like to help make macOS (and ongoing Windows/Linux
maintenance) possible, you can support the project via GitHub Sponsors:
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

**How do I report a bug or security issue?**
Use the GitHub issue templates for bugs/features (include diagnostics export if appropriate). Report
security vulnerabilities privately per [`SECURITY.md`](../SECURITY.md) — do not open public issues.
