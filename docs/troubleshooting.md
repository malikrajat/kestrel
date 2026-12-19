# Troubleshooting

## Nearby Transfer

- **No devices found:** Enable *Make this PC discoverable to nearby devices* in Settings → Nearby
  Transfer (off by default). Devices must be on the same LAN/subnet and both running Kestrel with
  Discoverable enabled. UDP broadcast port **47823** is used for discovery; Windows Firewall may block
  the first prompt or silently drop broadcast traffic.
- **Firewall prompts:** allow Kestrel on **Private networks** when Windows Firewall prompts. If the
  prompt was dismissed, open Windows Security → Firewall & network protection → Allow an app through
  firewall and enable Kestrel for Private. On Linux allow UDP 47823 and the negotiated transfer
  port in ufw/firewalld; no cloud relay is used.
- **Pairing fails:** the 6-digit code shown on the receiver must match the code entered on the sender
  (spaces are ignored). Wrong codes return a pairing error and cancel that attempt; retry from the
  Nearby panel. A protocol mismatch error means the two installs run incompatible app versions —
  update both.
- **Transfer fails or says cancelled:** partial `.part` files are removed automatically. Kestrel
  v1.0 does not resume interrupted transfers; retry the send. On Wi-Fi drop/disconnect, wait for the
  network to return and resend.
- **Always allow:** devices marked Always allow can be forgotten in Settings → Nearby Transfer.

## Indexing and search privacy

- **Nothing is indexed until you opt in.** A fresh install has no indexed locations; onboarding's
  "Index my Home folder" is off unless chosen, and Settings → Search starts empty. Search scopes other
  than "All Indexed Locations" also work live without an index (with progress and Cancel).
- **Where data lives:** index database `%LOCALAPPDATA%\Kestrel\index.db` (Linux
  `~/.local/share/kestrel/index.db`). Content search is off by default; when enabled, extracted text
  is stored only in that local database. Clearing the index removes indexed names and derived content
  (Smart Folders, tags and recent searches stay).
- **Rebuild or clear:** Settings → Search shows file/content counts, DB size, errors/warnings,
  per-location status, add/remove folder, pause/resume, rebuild and clear. If `index.db` is corrupted it
  is preserved as `index.corrupt-*.db` and rebuilt automatically.
- **Searching a network/UNC/disabled folder:** these are searched live and never indexed; no files are
  uploaded anywhere.

## Diagnostics, errors and logs

- **Something failed:** error banners/toasts show a friendly message plus **Copy details** where
  available. UI errors are logged to `ui-errors.log`; backend logs are in `kestrel.log.*`.
- **Export diagnostics:** Help (F1) → Guide → Copy diagnostics, or Settings → About & Updates → Export
  diagnostics creates a local zip in `diagnostics/` containing logs, versions and settings (never file
  contents; enable Redact paths in Advanced to redact path-like fields). Open logs folder from the same
  panels.
- **Settings recovery:** if `settings.json` is unreadable, Kestrel restores `settings.backup.json`,
  preserves the corrupt file and shows a recovery banner. Restore defaults per section or Reset all in
  Settings.
- **Crash during copy:** the operation journal records in-flight jobs; on next launch incomplete jobs
  and `.kestrel-part-*` temp files are reported/cleaned in the recovery banner. Check the destination
  and retry the operation.
- **Permission denied / file in use:** close the program using the file and use Retry; protected folders
  may offer an elevated retry on Windows (UAC) or polkit prompt on Linux. Disk-full errors map to
  `DISK_FULL`; free space or choose another destination.

## Updates

- **Startup check fails silently:** automatic checks log failures locally without disturbing you. Use
  Settings → About & Updates → **Check for updates now** to see status/details. The default repository
  `malikrajat/kestrel` must exist and publish Releases; edit the repository field (format
  `owner/repository`) or clear it to disable network checks.
- **Microsoft Store build:** Store-installed packages never self-update; the updater offers
  **Open Microsoft Store** instead. Store installs are identified by an executable under `WindowsApps`.
- **Download failed / digest mismatch:** the download is removed and an error is shown; retry when the
  network is stable. Downloads are capped at 512 MiB and only GitHub release assets for the configured
  repository are accepted.

## Archives, previews and shell integration

- **RAR won't open:** install 7-Zip; Kestrel uses it read-only for RAR listing/extraction. RAR creation
  is not supported. Encrypted archives prompt for a password kept in memory only.
- **Preview is blank for audio/video/Office:** codecs are OS/WebView-dependent; Office text extraction
  is bounded and may show metadata-only cards for corrupt/encrypted/oversized files. Quick Look falls
  back gracefully.
- **Linux `.desktop` launchers don't run:** GNOME/KDE require marking them executable/trusted
  (`gio set file.desktop metadata::trusted true` or “Allow Launching”). Kestrel never executes
  `Exec=` from `.desktop` files during drag/drop or scanning.
- **Windows shell verbs / context menu look empty:** check Settings → Integrations. Third-party shell
  extensions can be disabled there; a hung extension is isolated by a helper timeout and reported as a
  warning. Restart Explorer/Kestrel after toggling default file manager or shell verbs.
- **Cloud placeholders online-only:** Kestrel detects sync roots but provider hydration is handled
  by the installed client; opening/online-only status may require the provider client to be running.
- **WSL entries missing:** enable the WSL feature and install a distro. Refresh the sidebar or use
  Settings → Integrations.

## Accessibility and keyboard

- **Focus looks lost:** F6 cycles regions (sidebar → toolbar → content → panes → status); F1 shows the
  shortcut cheat sheet. Dialog Escape restores focus to the opener.
- **Reduced motion:** set Appearance → Reduced motion to Reduce, or enable the OS setting; animations
  and transitions are disabled.
- **Screen reader differences on Linux:** WebKitGTK's AT-SPI bridge exposes less than Windows UIA;
  use the keyboard and F1 guide as a supplement and report gaps via the issue tracker.
