# Kestrel v1.0.0 — Release Notes (release candidate draft)

> **Status:** Release-candidate draft. Tagging/publishing `v1.0.0`, signing certificates, clean-VM
> install matrix and owner sign-off are pending (see `docs/qa/phase13-verification.md`).

## Highlights

- **Kestrel branding:** renamed product, identifiers and website (https://kestrel.rajatmalik.dev); original kestrel folder/wing icon; developer right-click Copy Path As variants and Copy Folder Structure.
- **Complete Finder-style + Windows file management:** seven virtualized views, Columns, Quick Look,
  tags, accessibility-aware Smart Folders, aliases/shortcuts, Stacks, Gallery timeline and Recents.
- **Fast and safe file operations:** background jobs with pause/resume/cancel, conflict handling,
  Trash/Recycle Bin restore, undo/redo, crash-recovery journal and Job Center.
- **Productivity tools:** archive browsing/extraction/compression (ZIP/7z/TAR/TAR.GZ with optional
  AES-256), Quick Actions v2 (Create PDF from images, Convert image), custom Actions, safe `.lnk` /
  `.desktop` and symlink management.
- **Nearby Transfer:** opt-in LAN-only encrypted transfer between Windows and Linux machines with
  numeric pairing-code verification; no cloud or accounts.
- **Platform integration:** Windows shell context menus/verbs, native properties, Share, terminals,
  shell-extension/default file-manager hooks, WSL discovery; Linux XDG launchers, Open With, portals,
  mounts/eject and terminals.
- **Drives, network and cloud:** This PC drive management, SMB/UNC discovery and credentials-safe
  mapping, cloud sync-root detection with provider verbs, WSL sidebar.
- **Privacy-first updates:** startup GitHub Release notifications with verified automatic download
  and explicit install; About & Updates panel; Microsoft Store installs update via the Store.
- **Hardening:** automated axe-core WCAG A/AA checks (0 violations), keyboard focus validation,
  forced-colors/reduced-motion/200% layout checks, real-WebView2 performance audit, fault-injection
  and concurrency reliability tests, security review + SBOM/checksums, localized/cleaned copy and full
  documentation.

## Fixes found during Phase 13 hardening

- Contrast tokens adjusted for WCAG AA (tertiary text, interactive accent in light/dark) with
  accessible accent-on-solid text while preserving the brand swatch `#0a7cff`.
- Search command-bar layout no longer overlaps at 1024 CSS px (125% OS scaling on the reference
  machine): secondary toolbar items and search helper buttons collapse responsively.
- Search suggestions/recent dropdowns close when focus leaves the search box.
- Search index no longer implicitly seeds/indexes the user's Home folder on a fresh install; indexing
  is strictly opt-in, cutting idle CPU from ~25–35% to near zero after the fix.
- Window tabs expose accessible pressed-state buttons with separate 24×24 close buttons (no nested
  interactive controls or invalid ARIA tablist structure); ARIA grids/lists corrected across views;
  dialogs reliably restore focus to their opener; menus are non-modal.
- `rustls` upgraded 0.23.37 → 0.23.46 (four RustSec advisories resolved; `cargo audit` reports zero
  vulnerabilities).
- Linux package metadata now includes AppStream metainfo; release workflow generates SBOM + SHA-256
  checksums and includes optional Authenticode/GPG signing steps.

## Known limitations / manual QA

- Signing certificates, Microsoft Store identity, clean Windows 11 / Linux VM install/upgrade/uninstall
  matrix, remote GitHub Actions run, and physical two-machine LAN Nearby Transfer / interactive
  screen-reader and GNOME/KDE desktop checks remain owner/release QA items.
- MTP/portable devices deferred (system file manager fallback); RAR read requires optional 7-Zip and
  creation is unsupported; PDF page extraction/merge/split/watermark and image markup/crop/resize/convert
  were delivered in Phase 14.04; non-WAV audio/video trim/convert requires optional ffmpeg;
  English-only locale with RTL mirroring deferred.
- Windows Arm64 is best-effort, Linux Arm64 is source-only.

## Verification summary

See [`docs/qa/phase13-verification.md`](../qa/phase13-verification.md) for commands, counts, measured
performance, accessibility/security/reliability evidence and residual items.
