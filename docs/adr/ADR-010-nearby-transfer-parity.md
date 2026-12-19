# ADR-010 — Nearby Transfer, custom actions, Quick Actions v2, Finder preferences and parity audit

- **Status:** Accepted (Phase 12 implementation decision)
- **Date:** 2026-12-17
- **Context:** Phase 12 closes the remaining Finder/Windows parity gaps: a
  cross-platform AirDrop equivalent, a consolidated Share menu, user-defined
  custom actions (Services equivalent), Quick Actions v2 (Create PDF from
  images, Convert image), complete Finder preference coverage, toolbar
  customization, first-run onboarding/Help and a formal parity audit. Core
  crates must remain Tauri-free, IPC stays typed, no implicit uploads or cloud
  accounts are introduced, and security-sensitive execution (LAN pairing, custom
  action arguments, shell mode) must fail safely.

## Decision

### 1. Nearby Transfer protocol, pairing and security review (12.01/12.02)

A new Tauri-free crate `crates/kestrel-transfer` implements the protocol,
pairing, discovery, encrypted streaming and job state; the desktop shell wraps
it in `nearby_service.rs` + typed commands:

- **Identity and opt-in:** Each install has a stable non-secret device id stored
  in `config/nearby-device-id` (settings may override it) and a display name
  from Settings or the OS hostname. `Discoverable` is **Off by default** and can
  be enabled in Settings → Nearby Transfer or the Nearby Transfer panel.
  Sending works while Discoverable is off. Allowed devices are stored by device
  id in `settings.nearbyTransfer.allowedDevices` and can be revoked (Forget) in
  Settings or the panel; auto-accept applies only to explicitly allowed ids.
- **LAN discovery:** Opt-in listener binds UDP `0.0.0.0:47823` (also TCP
  `0.0.0.0:47824`). Discovery uses a versioned JSON message (`KESTRELNT`,
  `kind: discover`/`announce`, nonce, protocol version) broadcast to
  `255.255.255.255` as the UDP broadcast fallback (no mDNS dependency; tests
  and embedded environments can target a specific socket address). Responses
  carry device id, name, platform, protocol version and actual transfer port;
  the sender ignores its own device id, deduplicates by device id and filters
  incompatible devices in the UI (`PROTOCOL_MISMATCH` guard on send).
- **Transport encryption and mutual authentication:** TCP connections use
  TLS 1.2/1.3 via `rustls` 0.23.37 (pinned, `ring` provider) +
  `tokio-rustls` 0.26.4. Each node generates an ephemeral self-signed
  certificate/key pair at startup with `rcgen` 0.14 (no CA, no cloud, no
  persisted private key). Both sides present certificates: the client verifies
  the server through a certificate fingerprint pairing code, while the server
  requires a client certificate and authenticates the sender through its
  certificate fingerprint code + explicit user confirmation / allow list.
  Custom `ServerCertVerifier`/`ClientCertVerifier` implementations accept the
  ephemeral certificates and delegate handshake signature checks to rustls;
  identity trust comes from the 6-digit pairing code rather than a PKI chain.
  The numeric pairing code is derived deterministically from the first 4 bytes
  of the SHA-256 certificate fingerprint (`mod 1_000_000`, zero-padded to 6
  digits; displayed as `123 456`). The receiver displays its code; the sender
  must enter it (`confirm_nearby_pairing`). After TLS handshake the sender
  receives a server nonce and returns `proof = SHA-256(code : nonce)` alongside
  its manifest; the receiver validates the proof against its own certificate
  code. A man-in-the-middle presenting a different certificate changes the
  derived code, so either the code comparison fails or the proof fails
  (`PAIRING_FAILED`). The receiver also sees the sender's certificate code for
  mutual verification. Wrong codes end the pairing session immediately, mark
  the sender job failed with `PAIRING_FAILED` and never create a receiver
  offer.
- **Protocol versioning and framing:** `PROTOCOL_VERSION = 1` is sent in
  discovery, `ServerHello`/`ClientHello` and validated on both sides; version
  skew returns typed `PROTOCOL_MISMATCH`. Wire frames are `4-byte big-endian
  length + 1-byte kind (JSON=1, DATA=2) + payload` with an 8 MiB frame cap.
  Messages: `ServerHello`, `ClientHello`, `ClientProof` (proof + manifest),
  `OfferDecision`, `FileStart`, `FileEnd`, `TransferComplete`,
  `TransferCompleteAck`, `TransferError`. Discovery/transfer ports and bind
  host are configurable in `NearbyConfig` for loopback tests.
- **Manifest, metadata and path safety:** Senders build a manifest in
  `spawn_blocking` from selected files/folders (canonical directory-cycle
  protection, symlinks skipped, deterministic ordering, unique top-level
  conflict names, 50,000-entry / 64-depth limits, relative paths normalized to
  `/`). The receiver validates every entry through `sanitize_relative_path`:
  rejects empty/`.`/`..` components, absolute/leading-slash paths, drive or ADS
  colons, control characters, reserved Windows characters and over-long/deep
  paths, then maps components under the chosen destination folder. Existing
  top-level names are conflict-renamed (`Name (2)`) consistently for all
  children. Files stream in 64 KiB chunks to a `.part` sibling, are flushed,
  get best-effort mtime preservation, and are atomically renamed on `FileEnd`.
  A `PartialGuard` removes `.part` files, created files and created directories
  on cancel/failure; `TransferComplete` is acknowledged before completion so
  the sender only reports success after the receiver finalized files.
- **Jobs, pause/cancel and retry policy:** Both directions produce typed
  `TransferJob` records (`waiting/transferring/paused/completed/failed/
  cancelled/declined`, bytes/items/current item/destination/error code) emitted
  as `nearby-event` events and shown in the Nearby Transfer panel and Job
  Center section. Pause/resume uses cooperative atomic pause flags in both
  sender and receiver loops; cancel sets an atomic flag, aborts blocking frame
  reads via `select!` polling, closes the socket and triggers partial cleanup.
  Resume-after-disconnect is intentionally not implemented in v1 (clean
  failure + partial cleanup + retry). Received files default to Downloads,
  Documents or Desktop per `nearbyTransfer.saveTo`, or the panel prompt's
  destination (`ask` defaults to Downloads); `always allow` can be enabled per
  sender. Firewall/port guidance (UDP 47823 discovery, TCP 47824 transfer,
  Private networks) is shown in Settings and the panel. No cloud, accounts,
  Apple protocol or telemetry is involved; files stay on the LAN.
- **Windows/Linux:** The crate and desktop service are pure Rust and identical
  on both platforms; loopback TLS transfer tests run on Windows and WSL2
  Ubuntu. Discovery uses UDP broadcast on both OSes; tests use loopback targets
  to avoid relying on a physical LAN. Real two-machine Win↔Win, Win↔Linux and
  Linux↔Linux manual QA remains documented in `docs/qa/phase12-verification.md`.
- **Security review summary:** opt-in listeners; bounded frames/manifests/paths;
  traversal and drive-prefix blocking; TLS with ephemeral client+server certs;
  proof-bound pairing code; no passwords/secrets persisted or logged; explicit
  user accept/decline unless allow-listed; no shell/command execution in the
  transfer path; cancellation cleanup; typed errors. Residual risk: the 6-digit
  code is a session verification code, not a long-term credential; receivers
  should only accept transfers they initiated/expect, as with AirDrop.

### 2. Consolidated Share menu (12.03)

- One Share submenu is used in the item context menu (`context-share` trigger,
  `context-share-nearby`, `context-share-os`, `context-share-copy-path`) and
  the command-bar overflow menu (`command-share-*`) plus Quick Look actions.
- Items: **Send via Nearby Transfer…** (opens the panel with the selected
  paths), **Share with OS…** (`share_items`: Windows shell Share UI/verb with
  existing fallback, Linux portal/fallback), **Copy path**, and, when the
  selection belongs to a cloud provider root and provider actions resolve,
  filtered provider Share/Copy-link verbs. Unavailable cloud verbs show a
  disabled item with an explanation. Multi-select is supported; nothing is
  uploaded implicitly; disabled items explain why.

### 3. Custom Actions / Services equivalent (12.04)

- `kestrel-core::phase12` defines `CustomActionDefinition` (`id`, `name`,
  optional `icon`, `command`, `args[]`, `working_directory`, `open_terminal`,
  `run_hidden`, `confirm_before_run`, `shell_mode`) with validation and
  `plan_custom_action`. Settings persist the typed list in
  `actions.customActions`; `confirmExternalActions` remains the global
  confirm-before-external-action default.
- **Argument safety:** Default mode passes an argv array directly to the OS
  process (no shell interpolation). Placeholders: `{path}` switches to
  per-item invocations with one exact argument slot per selected item;
  `{paths}` must be a standalone argument and expands to each path as its own
  argv entry; `{name}`/`{dir}` are also supported. Paths with spaces, quotes,
  newlines and names beginning with `--` remain literal argument values (unit
  tested in `phase12.rs`). Unknown placeholders and mixing `{path}`/`{paths}`
  are rejected. In addition, `KESTREL_PATH`, `KESTREL_PATHS` (newline
  separated), `KESTREL_NAME` and `KESTREL_DIR` are exposed as environment
  variables to the child process.
- **Explicit shell mode:** Only when the user checks `shell_mode` does the
  planner wrap the command in `cmd.exe /D /S /C <line>` (Windows) or
  `/bin/sh -c <line>` (Unix). Arguments are shell-quoted (`'` escaping on
  Unix; conservative double-quoting on Windows rejecting newlines/quotes/`%`),
  and the UI/confirmation dialog displays a warning banner. Non-shell mode is
  the default and recommended path.
- **Execution and UX:** `list_custom_actions` returns user actions plus built-in
  starter info (Open in Terminal, Open in VS Code only when the `code` CLI is
  detected, Calculate SHA-256). `run_custom_action` handles built-ins
  (terminal via the platform integration; VS Code detection; SHA-256 streaming
  hash returning `FileHashResult`s shown in a copyable dialog) and user actions
  (spawning with optional working-directory validation, `open_terminal`
  console/new terminal window, `run_hidden` no-window/null stdio, typed
  `NOT_FOUND`/`ACCESS_DENIED` errors). Context menu Actions submenu, Quick Look
  Actions section, command-bar overflow Actions submenu and Settings → Actions
  share the catalog. External user actions show an `ActionConfirmDialog` when
  `confirmBeforeRun` or the global confirm setting is enabled (including a
  shell-mode warning); built-in read-only/launcher actions don't. Settings
  provides add/edit/delete, shell-mode warning, built-in availability, JSON
  export/import (`kestrel-actions.json`, duplicate/invalid entries skipped
  and reported), and validation via the settings store. Actions are user-created
  or explicitly imported only; nothing executes automatically on selection or
  preview.

### 4. Quick Actions v2 (12.05)

- **Create PDF from images** (`kestrel-preview::quick_actions`,
  `create_pdf_from_images`): pure-Rust local PDF writer (no external tools) with
  one image per page in selection/current-sort order, EXIF orientation
  normalized once, transparency composited on white, RGB JPEG `DCTDecode`
  image streams, correct xref offsets/catalog/pages; page sizes `fit`
  (1 px = 1 pt capped at 14,400 pt preserving aspect), `a4` and `letter`
  centered with margins; atomic `.tmp` write + rename; conflict-safe output
  names (`Name.pdf`, `Name (2).pdf`) never overwrite; validation limits (≤500
  pages, image size/pixels, total bytes) and typed errors. UI dialog exposes
  output folder, name, page size and image count/order.
- **Convert image** (`convert_image_file`, `convert_image`): PNG/JPEG/WebP
  conversion with quality option, EXIF orientation normalized once, atomic
  writes, Save a Copy default `<stem> - Converted.<ext>` with numbered conflict
  names, or explicit Replace atomically replacing the file with a lossless
  original-bytes backup in `cache/quick-undo` (pruned to 30 entries).
  `undo_quick_action` restores the exact bytes (Ctrl+Z uses the quick action
  undo stack; dialog copy warns before Replace; Save a Copy preserves originals).
  UI dialog supports multiple selected images, format, quality, mode and
  warning banner; context menu Quick Actions submenu retains rotate v1 and adds
  Create PDF from Images… / Convert Image… for image selections.
- **Extract PDF pages** was the conditional low-cost item in 12.05; it is not
  implemented in v1.0 and is explicitly deferred to Phase 14.04 together with
  markup/trim/convert media (documented in Help parity notes and the accepted
  gaps list). Create PDF from images and Convert image are approved and shipped.
- File operations remain local; no network calls and no cloud processing.

### 5. Finder preference parity, toolbar customization and Home parity (12.06–12.08)

- **Preferences (12.06):** Settings now exposes new tab location, new window
  location (migrated from legacy `defaultLocation` for older JSON),
  open-folders-in-tabs default, confirm-before-emptying-Trash, and keeps all
  General/Views/Advanced mappings including single-click open, spring-loading
  toggle + delay, restore session, Trash auto-purge days, default search scope,
  extensions/extension-warning, keep-folders-on-top, hidden/protected OS files,
  sync notifications, and path/status/tab bar toggles (`sidebar.showStatusBar`,
  `sidebar.showTabBar`; tab bar hidden via `hidden`, status bar conditionally
  rendered). New Settings → Sidebar provides show/hide toggles for every
  sidebar section/group (Favorites, Home, Recents, Gallery, Locations, Drives,
  Network, Cloud, WSL, Tags, Smart Folders, Trash) and keyboard-accessible
  reorder buttons persisted in `sidebar.sectionOrder` (validated ids); Sidebar
  applies visual order via CSS `order` per section. New Settings → Tags manages
  tags (create/rename/recolor/delete/export/import) directly. Toolbar
  customization is in both Settings → Toolbar and the overflow dialog.
- **Toolbar (12.07):** `kestrel-core::phase12::TOOLBAR_ITEM_IDS` +
  `shell.toolbarItems` (ordered/unique validated) drive the command bar
  customization items: New menu, Copy path, View menu, Sort menu, View
  switcher, Quick Look, Sidebar, Preview, Details and Settings. The
  `ToolbarCustomizer` component offers a checklist with Up/Down reorder buttons
  (not drag-only), reset to defaults, and label style (`auto`/`always`/`never`)
  using the existing `appearance.toolbarLabels` setting; `CommandBar` renders
  the configured order/visibility and `ToolbarIconButton` switches between
  icon-only and icon+label; left-group ordering is applied with CSS order to
  preserve the default visual layout. The overflow menu, context menus,
  shortcuts and Settings keep every command reachable when removed from the
  toolbar; narrow-window overflow/responsive behavior remains.
- **Windows Home parity (12.08):** Home context menus on folder tiles,
  Quick Access favorites and recent rows expose Pin/Unpin Quick
  Access/Favorites, Open in New Tab, Open in New Window and (Windows) Pin to
  Start via the shell verb; Recent rows have Remove; Gallery hub source
  add/remove was already complete and remains local-only. Microsoft 365 feeds,
  Copilot recommendations, ads and promotions are intentionally absent and
  documented in Help and the parity audit.
- **Settings, onboarding and help (12.10):** Settings sections cover
  Appearance, General, Views, Sidebar, Tags, Preview, Search, Integrations,
  Cloud & Network, Actions, Nearby Transfer, Toolbar, Advanced and About;
  footer Reset section maps to the correct settings section, Reset all
  requires confirmation. Advanced exports/imports a validated JSON settings
  backup (`export_settings`/`import_settings` atomic write, `Settings::from_json_str`
  migration+validation, store update, side-effect reapplication including
  Nearby listener configuration). First-run detection (`SettingsStore` records
  whether neither settings nor backup existed at launch, exposed as
  `AppInfo.firstRun`) shows `OnboardingDialog` only when
  `appInfo.firstRun && !settings.general.onboardingCompleted`: welcome, preset,
  theme, starting view, optional Home index root with local-only privacy note,
  optional Discoverable, What's new; Skip/Finish persist
  `onboardingCompleted`. F1 Help dialog has keyboard cheat sheet (both
  presets), getting-started/privacy/Nearby/Actions/Home guide, diagnostics
  copy/open logs, parity notes/known limitations and About/licenses details;
  the overflow menu also opens Help and Customize Toolbar. Settings persists
  and validates all new fields (`onboardingCompleted`, section order, toolbar
  items, nearby device name/id/allowed ids, custom actions, new locations,
  confirm-empty-trash, etc.).

### 6. Parity audit and accepted gaps (12.09)

- `docs/qa/parity-audit.md` traces every checkbox tagged `[Win]`, `[Finder]`,
  `[Linux]` or `[Both]` across Phases 0–12 with per-platform results
  (Pass / Pass with documented difference / Accepted gap) and evidence
  references, plus native convention spot checks (Enter/F2/Delete/Backspace,
  clipboard, context menus, New menu, properties tabs, zip extract/compress,
  WSL node, OneDrive verbs, columns, Quick Look, tags, Smart Folders, Put Back,
  spring-loading, aliases, path bar, Go to Folder, merge windows, Gallery,
  Stacks, Trash auto-purge, icon preview → Quick Look, Make Alias → Show
  Original). No open P0/P1 bug remains.
- Accepted gaps in Appendix B.3 are updated with Phase 12 items and owner
  sign-off reference (Phase 0 decisions D-01…D-17 accepted defaults, plus the
  Phase 12.09 audit record): no macOS/Apple protocols, best-effort Office
  preview, RAR read-only/no creation, MTP delegated to system file manager,
  Windows shell replacement limits/legacy namespaces, archive-content search
  excluded, third-party Linux file-manager plugins not replicated, Linux
  AT-SPI caveat, archive extract/compress not undoable, split/append archive
  unsupported, RAR live adapter manual, interactive Linux desktop trust
  checks/manual two-machine Nearby Transfer matrix documented as manual QA
  limits, and Extract PDF pages / advanced Quick Actions deferred to Phase
  14.04.

## Alternatives considered

- **Reuse an existing AirDrop-compatible protocol or mDNS crate:** Apple
  protocols are explicitly out of scope; a small dependency-free UDP broadcast
  fallback keeps discovery self-contained and testable across Windows/Linux and
  loopback tests, while the protocol remains versioned for future mDNS
  transport.
- **Trust a fixed CA bundle or passwordless TLS:** there is no server/account
  infrastructure; ephemeral self-signed certificates plus a fingerprint-derived
  numeric code confirmed by the sender and proof-bound to the TLS session
  provide MITM resistance without cloud dependencies. Mutual client
  certificates give both sides identity codes.
- **Shell-interpolating action templates:** rejected for command injection via
  filenames (`;`, quotes, newlines, `--flags`). Argument arrays are the default;
  explicit shell mode is opt-in with a warning and conservative quoting.
- **External libraries/tools for PDF creation or image conversion:** avoided to
  keep installer size and offline behavior predictable; the existing `image`
  crate handles decode/encode and a small pure-Rust PDF writer handles image
  pages. Extract PDF pages would require materially more parser/writer work and
  is deferred to Phase 14.04.
- **Synchronous unlimited transfer jobs or resume:** rejected for v1; bounded
  frames/manifests, streaming chunks with pause/cancel, atomic `.part`
  cleanup and clean retry keep the complexity contained and data-safe.

## Consequences

- Positive: Finder parity gaps close with a dependency-light encrypted LAN
  transfer engine, consolidated share actions, safe custom tools, useful PDF /
  image quick actions, full preference/toolbar/onboarding/help coverage, and a
  traceable parity audit. Core crates stay Tauri-free; all commands are typed
  and mock-mirrored; existing Windows + Linux test suites and visual baselines
  remain clean.
- Negative/limitations: live two-machine Nearby Transfer across a physical LAN
  (Win↔Win, Win↔Linux, Linux↔Linux), Windows Firewall allow/deny prompts and
  Linux desktop interactive checks remain manual QA; resume-after-disconnect is
  not implemented (clean failure/retry); Extract PDF pages and advanced Quick
  Actions remain Phase 14.04; toolbar customization reorders within the
  before/after Search box groups visually (all items stay reachable); remote CI
  run remains pending push.
- Reference: `docs/qa/phase12-verification.md`, `docs/qa/parity-audit.md`,
  `crates/kestrel-transfer/`, `crates/kestrel-core/src/phase12.rs`,
  `crates/kestrel-preview/src/quick_actions.rs`,
  `apps/desktop/src-tauri/src/{nearby_service,phase12}.rs`,
  `apps/desktop/src/components/browser/{NearbyTransfer,QuickActionsDialog,ActionConfirmDialog,HashResultDialog,Phase12.test}.tsx`,
  `apps/desktop/scripts/real-smoke-phase12.mjs`.
