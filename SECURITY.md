# Security policy

- Report vulnerabilities privately to the repository owner (Rajat) rather than opening a public issue.
- Supported versions: v1.6.x and the latest build on `main`.
- Scope highlights: Tauri capability/CSP bypass, path traversal or command-argument injection (terminal, custom actions, archive extraction, Open With, editor/VS Code shims), unsafe preview sanitization, updater URL/digest/record bypass, credential leakage in logs, plugin output/id handling.
- **Strict audit (2026-12-20):** see [`docs/security/security-audit-2026-12-20.md`](docs/security/security-audit-2026-12-20.md) for the pre-deployment/company review, remediated findings, dependency scan evidence, deployment checklist and residual risks. `pnpm verify:security` runs 26 static checks; `cargo audit` (2026-12-20) reports 0 vulnerabilities (3 allowed unmaintained transitive GTK/zbus warnings); `pnpm audit --prod` reports 0 advisories.

## 2026-12-20 hardening and automatic maintenance

- Windows editor/VS Code batch shims are invoked directly through Rust's safe `Command` batch escaping (no manual `cmd.exe /C` wrapper), blocking command injection through crafted file names.
- Windows `open_with_app` only accepts app ids currently enumerated by `open_with_apps()`; raw command templates from the webview are rejected.
- Unused keyring IPC commands (`secret_store`, `secret_lookup`, `secret_delete`) were removed from the webview surface; credentials stay internal to the platform layer.
- Plugin enable/disable validates plugin ids; plugin stdout/stderr capture is bounded to 64 KiB while reading; `desktop.ini` icon paths reject control characters.
- Built-in **automatic maintenance/garbage collection** (`apps/desktop/src-tauri/src/maintenance.rs`) runs 20 s after launch, every 30 minutes and at exit. It only touches Kestrel's own app-data folders: prunes rotated logs (14 days / 10 files), diagnostics zips (14 days / 5 files), old update downloads/stale `.part` files, cache `.tmp` files, expired undo backups, archive temp files, stale config temp/corrupt copies, old metadata-cache rows and SQLite WAL files, and releases idle in-memory caches and oversized operation/transfer job history. It never modifies user files, Trash, tags, comments or settings and makes no network request. Set `KESTREL_DISABLE_AUTO_MAINTENANCE=1` to disable the periodic timer for troubleshooting.
- Frontend memory guards additionally clear reloadable preview caches every 10 minutes while visible when Quick Look is closed (plus the existing hidden/minimized/pagehide cleanup), and the drag volume cache is capped.

## Offline-by-default model (owner-directed hardening, 2026-12-19)

Kestrel keeps every feature, but makes no unsolicited network connection. The
only automatic network request is the once-per-launch update **check** (which
can be turned off in Settings -> About & Updates). Nothing is downloaded or
installed until the user clicks **Download update** or **Update now**.

### Every network touchpoint and when it runs

| Feature | When it touches the network | Default / guard |
|---|---|---|
| Update check | Once at startup when Settings -> About & Updates -> "Check for updates automatically at startup" and update checks are enabled; or when the user clicks "Check for updates now" | HTTPS GET to the GitHub Releases API for the configured `owner/repo` only; no telemetry, accounts or identifiers (User-Agent `Kestrel/<version>`). Errors stay local unless the user started the check manually. |
| Update download / install | Only after the user explicitly clicks "Download update" or "Update now" (desktop builds). Store/MSIX builds always open Microsoft Store instead of self-updating. | URL must be `https://github.com/<configured repo>/releases/download/...`; 512 MiB cap; exact byte count; SHA-256 verified when GitHub publishes a `sha256:` digest; file saved under the app `updates/` folder. The verified digest is recorded in memory and **re-checked right before launch**, blocking a swapped file; only known installer extensions inside `updates/` can be launched. There is no background auto-download setting anymore (legacy `autoDownload` values in old settings files are ignored). |
| Nearby Transfer (receive) | Only while the user has "Discoverable on local network" switched **on**. While off, Kestrel opens **zero** UDP/TCP ports for Nearby. Turning it off or closing Kestrel aborts the listener tasks and drops the sockets. | Off by default. Enabling it shows a warning banner with the live UDP (discovery) and TCP (transfer) ports. Transfers still use rustls encryption, a fingerprint-derived 6-digit pairing code and nonce proof; every incoming offer must be accepted and can be declined. |
| Nearby Transfer (send/search) | Only when the user clicks "Refresh devices" or starts a send. Opening the Nearby Transfer panel only reads local status. | Uses an ephemeral UDP socket for the manual discovery broadcast, then a TLS TCP connection to the chosen device. |
| Network shares / SMB / "Connect to Server" / mapped drives | Only when the user opens the Network location, presses Refresh (F5 / refresh button) on Computer or Network, or confirms Map/Connect. | Opening This PC no longer scans the LAN. Connections go through Windows `WNet*` APIs or Linux `gio`/GVFS; credentials stay in Windows Credential Manager / desktop keyring or session only, never in settings or logs. |
| Cloud folders / provider actions | Cloud roots are detected from local folders/registry/config files only. Provider actions and hydration run only when the user opens such a file/location or clicks a provider command. | No cloud account sign-in, no cloud sync engine, no background cloud polling by Kestrel. |
| Website / store / mailto buttons | Never by Kestrel itself: the user clicks a link and the OS default browser/mail client opens it. | `open_external_url` allowlists HTTPS hosts and one `mailto:` address; arbitrary schemes/hosts/ports are rejected. |
| Open With, Open in Terminal, custom actions, plugins | Only on explicit user action. | Kestrel starts a separate program/script. Those programs (including third-party plugin scripts run through Node/Python/PowerShell) can access the internet on their own; only use plugins/actions you trust. |

### Local hardening (other software on the same computer)

- **No local web server / no listening ports by default.** Kestrel's UI talks to
  the Rust backend through Tauri's typed IPC commands only; the sole socket
  listener in the codebase is the opt-in Nearby Transfer node
  (`crates/kestrel-transfer/src/node.rs`), and it is not started while
  Discoverable is off. Closing Kestrel explicitly shuts it down.
- **Typed commands only.** The webview receives no generic filesystem, shell,
  HTTP, process, dialog or clipboard plugins. `apps/desktop/src-tauri/capabilities/default.json`
  grants only `core:default` plus the window controls needed by the custom title bar.
- **Locked-down page.** The production CSP in `apps/desktop/src-tauri/tauri.conf.json`
  allows only bundled `'self'` scripts/styles, local asset/IPC pseudo-origins
  (`asset:`/`http://asset.localhost`, `ipc:`/`http://ipc.localhost`), `data:`/`blob:`
  images/media needed by previews, and `'self'` workers for the bundled PDF.js
  worker. `connect-src` is limited to `ipc: http://ipc.localhost`; frames, objects,
  manifests, forms and external bases are blocked. `freezePrototype` is on.
  HTML/Markdown/SVG previews stay sanitized.
- **Release builds have no developer tools.** The desktop `Cargo.toml` does not
  enable Tauri's `devtools` feature, and `withGlobalTauri` is not enabled.
- **Owner-only app data.** On Linux Kestrel sets its config/data/cache/log
  directories to `0700` and tightens known settings, database, session/history,
  log, diagnostics, update and device-id files to `0600` (including existing
  files created by older builds and SQLite `-wal`/`-shm` sidecars). On Windows
  Kestrel lives under the per-user `%APPDATA%\Kestrel` and
  `%LOCALAPPDATA%\Kestrel` profile folders whose inherited ACLs already restrict
  access to the user, SYSTEM and Administrators. These permission calls are
  best-effort so a portable install on a filesystem without POSIX permissions
  still works.
- **Guard tests.** `apps/desktop/src-tauri/src/security_tests.rs` asserts the
  production CSP has no remote origins/wildcards, capabilities expose only core
  window APIs, devtools are not enabled, `minreq` HTTP calls exist only in
  `updates.rs`, and direct socket bind/connect code exists only in the Nearby
  Transfer node. `crates/kestrel-transfer` tests prove a non-discoverable node
  binds no listeners and turning Discoverable off releases both ports.
  `crates/kestrel-core` tests cover owner-only directory/file permissions and
  legacy `autoDownload` settings compatibility.

### Honest limits

- A malicious program running as **your own OS user** can still read your files,
  inspect process memory or manipulate your user profile; no normal desktop app
  can fully prevent that. The hardening above removes Kestrel's own doors and
  blocks remote/LAN access and casual tampering by other local users/processes.
- Features the user turns on (Nearby Transfer while Discoverable is on, opening
  a network share/cloud file, downloading an update, launching a custom
  action/plugin or external app) intentionally perform the network/OS activity
  described in the table above.
- Local logs never include file contents or credentials; diagnostics export is
  manual and local only.
