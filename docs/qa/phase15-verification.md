# Phase 15 verification — Universal drive access (15.01–15.05)

- **Date:** 2026-12-26 (15.01 originally verified 2026-12-22; 15.02–15.05 added 2026-12-26)
- **Scope:** `KESTREL-PLAN.md` Phase 15 items **15.01, 15.02, 15.03, 15.04, 15.05**.
  **15.06 (macOS backend)** was out of scope for the 2026-12-26 Windows/WSL verification run; the macOS port
  (delivered later on 2026-12-26, updated with direct DiskArbitration/IOKit discovery + `diskutil` fallback)
  adds compile-checked macOS discovery/helper/NTFS paths, but 15.06 remains unchecked pending real-Mac QA and
  signing/notarization (see below).
- **Design:** [`docs/design/universal-volume-access.md`](../design/universal-volume-access.md)
- **Windows host:** Windows 11 x64.
- **Linux verification host:** WSL2 Ubuntu 24.04 (`/home/rajat_malik/kestrel-linux`).
- **Repository state:** latest work left uncommitted/untracked in the working tree per `AGENTS.md`; no commits or tags
  were created by this session (earlier history through 1.7.0 is on origin/main); no pushes were made by this session.
  No version bump or CHANGELOG entry was made for Phase 15 (15.01 precedent).

## Honest compatibility matrix (this build)

Legend: **OS RW** = natively mounted by the host OS and edited through the normal drive/mount path; **in-app R** =
browsable read-only inside Kestrel through the volume provider; **in-app W** = writable inside Kestrel after the
explicit per-session consent dialog and only when clean/unmounted; **gated** = helper/protocol/UI/typed error path
present, engine not shipped; **detect only** = shown with an explanation, no browse; **n/a** = not on that host.

| Filesystem | Windows host | Linux host | Notes / restrictions |
|---|---|---|---|
| FAT12 / FAT16 / FAT32 / exFAT | OS RW; **in-app W** (`hadris-fat` 3.0.0-rc.5, pure Rust) | OS RW; **in-app W** | First open read-only; editing requires confirmation (remember toggle OFF by default, stores only stable id). Dirty/unclean, hibernated or OS-mounted volumes are forced read-only. FAT 4 GB/file limit, illegal/trailing/reserved names and case-collision checks validated before writes. |
| NTFS | OS RW; **in-app R** (`hadris-ntfs` 3.0.0-rc.5) | OS RW (ntfs3/ntfs-3g); **in-app R** | Compressed/encrypted NTFS files return typed unsupported errors; dirty/hibernated volumes flagged read-only. |
| ext2 / ext3 / ext4 | **in-app R** (`ext4-view` 1.0.0); write helper **gated** | OS RW; **in-app R**; write helper **gated** | Optional ext4 write helper is not shipped; enabling writes returns a typed read-only/helper-unavailable error. |
| APFS (containers + child volumes) | **in-app R** via helper (`hadris-apfs` 3.0.0-rc.5) | **in-app R** via helper | Multi-volume containers return a child-volume chooser; each child registers its own stable id. Software FileVault unlock code path exists but is **not validated against a macOS-created FileVault image** (manual QA pending). APFS is **never** writable outside macOS and is never advertised as writable. |
| HFS+ / HFSX | **in-app R** via helper (`hfsplus` 0.6.1); write helper **gated** | **in-app R** via helper; write helper **gated** | Journaled/inconsistent volumes are flagged read-only. Classic HFS (non-plus) is detect-only unsupported. |
| ISO 9660 / UDF | **in-app R** (`hadris-iso`/`hadris-udf`) + OS mount | **in-app R** + OS mount | Read-only by nature. |
| btrfs / XFS | **detect only** | OS RW; **detect only** in-app | Clear detected-but-unsupported note in Volume Hub. |
| ReFS / classic HFS / swap / LVM2 / unknown | **detect only** | **detect only** | No browse; volume left untouched. |
| BitLocker | locked badge + password prompt; unlock helper **gated** (not shipped) | same | Typed `helper:bitlocker` error; no keys persisted/logged; real unlock manual QA pending. |
| LUKS | locked badge + password prompt; unlock helper **gated** (not shipped) | same | Typed `helper:luks` error; real unlock manual QA pending. |

**Not claimed:** APFS write anywhere outside macOS; ext4/HFS+ write in this build; real BitLocker/LUKS unlock in this
build; FileVault unlock on a real macOS-created volume; copying ACLs, extended attributes, alternate data streams,
resource forks or symbolic links (symbolic links on volumes are rejected/skipped in v1); OS Trash/undo for permanent
volume deletes.

## What was delivered

### 15.01 (already verified 2026-12-22, retained)

Read-only partition/filesystem discovery (`kestrel-volume`), GPT/MBR+EBR/APM/superfloppy parsing, filesystem
fingerprinting, disk-image inspection, Volume Hub and read-only elevated scan helper (`--volume-scan-helper`).

### 15.02 Read-only virtual `Volume` provider

| Layer | Change |
|---|---|
| `kestrel-core` | `ProviderKind::Volume` (scheme `volume`), `Capabilities::volume_writable()`. |
| `kestrel-volume` | Bounded writable-capable `BlockDevice`/`FileDevice`/`SliceDevice` + `SliceDeviceOwned`; stable volume ids (`vol-<16hex>`) derived from serial + disk/partition GUID/MBR signature + fs UUID + offset/size/index, also for image scans and APFS child volumes; `VolumeManager` registrations/sessions/provider locations (`<stable-id>/<partition-index>/<inner>`), opaque `volume-entry:<hex>` ids; drivers: `hadris-fat` FAT12/16/32 + exFAT r/w, `hadris-ntfs` NTFS read-only, `ext4-view` ext4 read-only, `hadris-iso`/`hadris-udf` read-only, `fs/path` inner-path normalization + per-filesystem validation; out-of-process APFS/HFS+ read helper protocol (`fs/helper_proto.rs`, `fs/remote.rs`, `--volume-read-helper` / `kestrel-volume-helper`) with token handshake, bounded line (4 MiB) and block (1 MiB) callbacks, bounded file reads, zeroized passwords, typed errors, no device path access inside the helper; on-demand privileged broker (`broker/mod.rs`, `--volume-broker-helper`): token-authenticated private endpoint (Unix 0600 socket in 0700 dir / Windows named pipe ACL owner+SYSTEM), versioned JSON protocol with base64 chunks <= 1 MiB, identity re-check by re-scanning the device before serving a bounded range, read-only handles for read sessions, bounded read/write/flush, helper exits when session closes, parent and server enforce bounds; `VolumeManager` copy-out streaming with progress/cancel/verify. |
| `kestrel-volume-helper` (new crate, Tauri-free) | Pure-decoder stdio server for APFS containers/child volumes and HFS+/HFSX; lists/stats/reads through bounded block callbacks; APFS FileVault password path (`zeroize`); honest capability JSON (`apfs/hfsplus/filevault` true, `bitlocker/luks/ext4_write/hfsplus_write` false); typed `HELPER_MISSING`/`WRONG_PASSWORD`/`LOCKED`/`UNSUPPORTED` mappings. |
| Platform crates | Windows and Linux `phase15` add `open_raw_device(device, writable)` (strict path validation: only `\\.\PhysicalDriveN` / canonical `/dev/...`, read-only vs writable handles, sector-aligned Windows writer, Linux `O_EXCL` for writable, `BLKGETSIZE64`) and `launch_volume_broker_helper` (UAC `ShellExecuteExW` runas / `pkexec`, no wait). Scan results include serial + stable ids. |
| Desktop (`apps/desktop/src-tauri`) | `AppState` owns `Arc<VolumeManager>` configured with same-exe `--volume-read-helper`, platform broker launcher, consent path under config (no secrets), staging cleanup; typed commands: `get_volume_helper_status`, `open_volume` (password zeroized), `enable_volume_write`, `volume_location_info`, `volume_parent_location`, `list_volume_directory_stream` (off UI thread, channel batches, cancellable through existing `cancel_stream`), `stage_volume_entry` (bounded temp staging for Open With/drag-out, cleared on shutdown/next start), `unlock_volume`, `safely_eject_volume` (refuses while an operation uses the volume, flushes/closes, OS eject for mounted volumes); existing `list_volume_devices`/`scan_volume_devices_elevated`/`scan_volume_image` now register results; `resolve_path_input` accepts `kestrel://volume/<encoded-path>`; `get_preview` handles `volume-entry:` ids via bounded staging copy (max 64 MiB, temp immediately cleaned up) and reuses regular preview handlers; `main.rs` branches `--volume-read-helper` and `--volume-broker-helper <endpoint> <token>`. |
| `kestrel-ops` | `OperationRequest.volume`; `EngineConfig.volume`; volume task plans/execution for copy-out, copy-in, move-in, create, rename, delete; streaming chunked reads/writes, progress/ETA/pause/cancel, conflict engine (Replace/Skip/Keep Both/Merge at folder/file nodes), verify-copy, local temp journal tracking for copy-out, temp-write + verify (always for move) + rename for copy-in, cancellation cleanup, trash-source move-in, undo for copy-in/create/rename (new `HistoryOp::VolumeDelete`/`VolumeRename`), permanent delete confirmation flow; dirty/read-only/helper-missing refusals via typed errors. |
| `kestrel-preview` / staging | Preview for volume entries uses streaming copy into a bounded temp staging file then existing handlers, cleaned up immediately; Open With and drag-out stage read-only copies. |
| Frontend | `TabProvider` adds `volume`; typed IPC types/client/mocks for all new commands; `volumePath.ts` (parse/format location paths, opaque entry id hex encode/decode, URI/breadcrumb helpers); browser store volume branch (streamed batches, cancellation, `volumeInfo` capability fetch, parent navigation, staging open, volatile tabs excluded from persisted window sessions, refresh after volume operations); clipboard copy-out/volume paste-in with cut disabled for volume; `actions.ts` capability matrix (copy allowed, cut disabled, write actions only when `volumeWritable`, permanent delete instead of Trash, copyName/edit helpers disabled, goUp/editPath enabled); rename store volume create/rename; drag store local->volume copy/move-in, volume->local copy-out, OS drag-out staging, volume drop validation; Volume Hub: Open in Kestrel for readable unmounted/helper/image volumes, APFS child-volume chooser dialog, encrypted Unlock password dialog (masked input, retry/cancel, helper-missing and wrong-password inline errors), Safely eject row/tab actions; `VolumeTabControls` in toolbar: FS badge, read-only/writable badge, Enable editing confirmation dialog with identity (label/FS/UUID-capacity), consequence text and "Remember for this volume" checkbox default OFF, and Safely Eject; permanent-delete confirmation dialog with count/size and no-Trash/no-undo warning; volume breadcrumbs and `kestrel://volume/...` editable address; OpenWith dialog stages volume entries; i18n strings under `phase15.volumes`/`phase15.volumeBrowser`/`browser.reason.*`. |

### 15.03 Safe write support (FAT32/exFAT)

- FAT12/16/32 + exFAT in-process read/write through `hadris-fat`; writing only after first read-only open and explicit
  per-session `enable_volume_write` confirmation; `remember` optionally persists only stable ids (JSON list under
  config dir, 0600 on Unix, no secrets).
- Dirty/unclean/exFAT dirty flag, hibernated NTFS, OS-mounted and read-only partitions refuse writes (forced
  read-only with explanation).
- Per-filesystem validation: illegal characters, trailing dot/space, reserved device names, max name/UTF-16, case
  conflicts (`names_conflict`), FAT 4 GB per-file limit; write path validates every newly created file/folder.
- Tested write flows: create folder/text/template, copy-in (files + recursive folders), move-in
  (copy + verify + trash local source), rename (including undo/redo), permanent delete (not undoable, confirmation
  summary), copy-out (files/folders, conflict Skip/Replace/Merge, verify-copy), conflict Keep Both naming.
- Cancellation/failure cleans up temporary volume file / local temp part file; successful writes flush the volume and
  device; copy-out local temp files tracked in the operation journal; `Safely eject` refuses while an operation uses
  the volume, flushes and closes the session, and asks the OS to eject OS-mounted volumes.
- Known v1 write limits: no ACL/xattr/ADS/resource-fork/symlink copy; POSIX ownership/mode not synthesized on
  FAT/exFAT; no OS Trash on raw volumes (permanent delete requires the confirmation dialog).

### 15.04 Optional write helpers (gated)

- Capability probe (`get_volume_helper_status`) reports `ext4Write: false`, `hfsplusWrite: false` in this build.
- `VolumeManager::write_available` gates ext4/HFS+ on helper capabilities; `enable_write` returns a typed read-only
  error, `VolumeFs`/helper `Write` requests return `HELPER_MISSING` with detail; UI shows read-only badge and no
  enabled write actions; smoke test asserts ext4 image opens read-only and enabling edits is refused without the
  optional helper.
- No ext4/HFS+ write helper engine is vendored or shipped, and no ext4/HFS+ write capability is claimed. The
  separate-process protocol/gating is ready for a future helper build; real helper qualification remains manual QA.

### 15.05 Encrypted and remaining formats

- BitLocker/LUKS volumes show **Encrypted** badge, **Unlock...** action and masked password dialog with retry/cancel;
  passwords are sent only to the local helper protocol, zeroized (`Zeroizing`) and never logged/persisted; wrong
  passwords show inline errors; helper-unavailable shows the typed helper-missing message.
- Helper capability JSON honestly reports `bitlocker: false`, `luks: false`; `unlock_volume`/helper `Unlock` returns
  typed `HELPER_MISSING` (`helper:bitlocker`/`helper:luks`) without echoing passwords. Real BitLocker (libbde-class)
  and LUKS (libcryptsetup-class) engines are **not shipped** in this build; protocol + typed errors + UI gating +
  fixture tests are in place, real unlock is pending manual QA.
- APFS FileVault: `open_volume` with password threaded through the helper; UI shows locked password prompt and
  retries on wrong password. Code path is present (`hadris-apfs` encryption feature) but has **not** been validated
  against a macOS-created FileVault image (no such fixture available here) — documented limitation, never claimed as
  tested.
- btrfs / XFS / ReFS / classic HFS / swap / LVM2 / unknown remain detect-only with clear Volume Hub notes and no
  browse/write actions.

## New crates / dependencies / licenses

- New workspace crates: `kestrel-volume` (MIT, Tauri-free), `kestrel-volume-helper` (MIT, Tauri-free, pure decoder).
- New runtime deps: `hadris-fat`/`hadris-fat-raw`, `hadris-ntfs`, `hadris-iso`/`hadris-iso-raw`, `hadris-udf`/
  `hadris-udf-raw`, `hadris-fs`, `hadris-storage`, `hadris-io`, `hadris-common`, `hadris-macros` (all
  `=3.0.0-rc.5`, MIT); `hadris-apfs` `=3.0.0-rc.5` (MIT, features `std/sync/alloc/encryption/compression`); `hfsplus`
  0.6.1 (MIT); `ext4-view` 1.0.0 (MIT OR Apache-2.0); `zeroize` 1.9.2 (MIT OR Apache-2.0); `base64` (already in
  workspace). Dev-only: `flate2` for decompressing checked-in fixtures, `hfsplus` `testutil`, `hadris-apfs` `write`
  and `hadris-udf` `write` for synthetic test images. No GPL/LGPL code linked; no optional GPL/LGPL helpers shipped.
- `Cargo.lock` resolved graph: 592 external Rust crates (was 537), licenses permissive/weak-copyleft-compatible, no
  GPL/AGPL-only crates; `docs/legal/third-party.md` updated; SBOM regenerated:
  `docs/release/sbom.cdx.json` **654 components** (592 Rust + 62 npm, 0 unknown licenses).
- Checked-in tiny gzipped fixtures (total ~180 KB) under `crates/kestrel-volume/tests/fixtures/`:
  `fat16.img.gz`, `exfat.img.gz`, `ntfs.img.gz`, `ext4.img.gz`, `iso.iso.gz`, `hfsplus.img.gz`, generated by
  `generate-fixtures.sh` using WSL Ubuntu tools (scripts record provenance). Additional APFS/HFS+ synthetic images
  are generated in-process by hadris-apfs writer / `hfsplus::testutil` in helper tests (no large binaries checked in).

## Item evidence

| Item | Status | Evidence |
|---|---|---|
| **15.01** Read-only discovery + Volume Hub + image inspection + elevated scan | Done (verified 2026-12-22) | `kestrel-volume` 21 unit tests (includes 15.01 discovery cases and broker tests); platform Windows phase 15 tests (path validation + discovery); platform Linux 6 phase15 tests (lsblk merge, unknown-fs guard, APFS read-only merge, partition numbering, discovery, raw path validation); desktop phase15 4 tests; frontend `Phase15.test.tsx` 8 scenarios total; `e2e/phase15.spec.ts` 2 scenarios. |
| **15.02** Read-only virtual Volume provider, drivers, helper, broker, streaming browse, preview/copy-out | Done | `kestrel-volume` unit 21 + `tests/drivers.rs` 10 image tests (FAT16 r/w + fsck.vfat oracle, exFAT r/w, ext4 read, NTFS read, ISO names, UDF writer round-trip, corrupt/truncated sweep, manager provider copy/write/consent/dirty/stale/helper-missing/unlock, location path parsing); `kestrel-volume-helper` unit 3 + `tests/helper_engine.rs` 4 spawned-process tests (HFS+ synthetic image, APFS container/list/read/symlink via real stdio helper, capabilities honesty + password non-echo, wrong-handshake token rejection); `kestrel-ops` `tests/volume_ops.rs` 4 tests (copy-out + Skip conflict, copy-in + Keep Both/undo, Merge/Replace/copy-out Replace conflicts, move-in verify/trash/undo); frontend `Phase15.test.tsx` (APFS chooser + Quick Look preview + copy-out; ext4 read-only with disabled write actions); e2e scenario 2 (APFS child chooser read-only); real smoke checks helper capability probe, scan/open read-only, staging, copy-out and copy-in. |
| **15.03** Safe FAT32/exFAT writes | Done | `fs::path` validation tests (traversal, FAT illegal/trailing/reserved names, case conflicts, 4 GB limit); driver tests FAT16/exFAT round-trip + `fsck.vfat -n`/`fsck.exfat -n` oracle + read-only driver refusal; manager tests first-open read-only, explicit enable write, remembered consent, dirty refusal, mounted refusal; `volume_ops` tests create/rename/undo/redo/delete/conflict matrix/move-in undo/temp cleanup; desktop smoke real FAT16 image: first open read-only, enable write, create/rename/delete, copy-out, copy-in verify, ext4 refusal, safely eject closes writable session; frontend test: enable dialog default-OFF remember toggle, writable badge, create/rename/delete confirmation count/size, safely eject; e2e same enable/eject flow. |
| **15.04** Optional write helpers (gated) | Done as gated (helper engines not shipped; manual QA pending) | Capabilities helper test asserts `ext4_write == false`, `hfsplus_write == false`; helper `Write` returns typed `HELPER_MISSING`; drivers test manager helper-missing on HFS+/APFS; smoke asserts ext4 opens read-only with `writeAvailable == false` and `enable_volume_write` refused; frontend ext4 test checks read-only badge/no enable button/disabled write actions; UI copy documents optional helper gating. **Residual:** actual ext4/HFS+ write helper build and real-image r/w verification are future manual QA; not claimed as supported. |
| **15.05** Encrypted unlock UX + remaining formats | Done as gated (real BitLocker/LUKS engines not shipped; FileVault real-image QA pending) | Helper unit/integration tests: capabilities `bitlocker == false`, `luks == false`, `invoke_unlock_helper` returns typed `HelperMissing` without echoing/formatting passwords; frontend encrypted test: helper-missing inline error, wrong-password retry and unlocked notice with test capability override; UI masked password dialog, locked/encrypted badge, helper-missing handling; btrfs/XFS/other detect-only capability matrix unit test + Volume Hub no-browse rows; smoke asserts helper capabilities honestly false for BitLocker/LUKS. **Residual:** real BitLocker/LUKS unlock engines not shipped; FileVault validated only with synthetic/unlocked or fixture code paths—not a real macOS-created FileVault image; no claim these untested formats open today. |

## Verification runs (2026-12-26)

### Frontend / desktop web

- `pnpm exec biome check .` -> **clean, 290 files**.
- `pnpm --filter @kestrel/desktop typecheck` (`tsc --noEmit`) -> **clean**.
- `pnpm --filter @kestrel/desktop test` (Vitest) -> **50 files / 296 tests passed**.
- `pnpm --filter @kestrel/desktop build` -> **production build succeeded** (tsc + vite, 285 modules).
- `pnpm --filter @kestrel/desktop exec playwright test e2e/phase15.spec.ts --workers=1` -> **2 passed**.
- `pnpm --filter @kestrel/desktop test:e2e` (full, parallel) -> **57 passed, 6 skipped, 3 failed**:
  - `e2e/a11y.spec.ts` one axe-heavy scenario timed out under parallel-worker CPU contention; the same spec passes
    standalone: `playwright test e2e/a11y.spec.ts --workers=1` -> **6/6 passed**.
  - `e2e/phase3-visual.spec.ts` and `e2e/phase7-visual.spec.ts` fail before comparison with the pre-existing host Node
    comparator error `Class constructor Inflate cannot be invoked without 'new'` (documented in earlier release logs;
    not caused by this change and snapshots were not modified).
- `pnpm verify:security` -> **SECURITY_AUDIT_OK (27 checks)**.
- `pnpm generate:sbom` -> **654 components (rust=592, npm=62, unknown-license=0)**.
- `pnpm --filter @kestrel/desktop smoke:phase15` (real Tauri release build with `--features custom-protocol` on
  Windows WebView2 over CDP) -> **31 PASS checks + `PHASE15_SMOKE_OK`**, including helper startup/capability honesty,
  FAT16 image scan/open read-only, staging readback, explicit writable session, create/rename/delete, copy-out,
  copy-in + verify, ext4 read-only + gated write refusal, and safely eject closing the writable session.

### Rust — Windows 11 x64

- `cargo fmt --all -- --check` -> **clean**.
- `cargo clippy --workspace --all-targets -- -D warnings` -> **clean (exit 0)**.
- `cargo test --workspace` -> **442 passed, 0 failed, 2 ignored** (exit 0). Phase 15 additions: `kestrel-volume`
  21 unit + 10 `drivers` integration tests, `kestrel-volume-helper` 3 unit + 4 `helper_engine` integration tests,
  `kestrel-platform-win` phase15 path/discovery tests, `kestrel-ops` 4 `volume_ops` tests + 18 existing engine tests,
  desktop 4 phase15 tests.

### Rust — Linux (WSL2 Ubuntu 24.04)

- Source synced to `/home/rajat_malik/kestrel-linux` (excluding `target`, `node_modules`, `.git`, `artifacts`,
  `bench-results`).
- `cargo fmt --all -- --check` -> **clean**.
- `cargo clippy --workspace --all-targets -- -D warnings` -> **clean**.
- `cargo test --workspace` -> **457 passed, 0 failed, 2 ignored** (exit 0). Includes Linux-only platform/trash tests.
  One pre-existing `engine_tests::copies_file_with_progress_journal_and_undo_redo` race with parallel trash env
  isolation was made deterministic by isolating `XDG_DATA_HOME` for that test (test-only change; engine behavior
  unchanged).

## Residual / manual QA and known limitations

- **Real physical media not exercised here.** All partition/filesystem driver tests use synthetic images/fixtures
  (plus OS-mounted discovery fallback on Windows and lsblk/sysfs in WSL). Manual QA matrix still required:
  1. **Windows + real APFS/HFS+ USB stick:** admin scan → Open in Kestrel read-only → browse nested folders, Quick
     Look text/image, copy-out to Documents, drag-out, Open With, multi-volume APFS chooser, Safely eject.
  2. **Linux + real APFS/HFS+ stick:** pkexec admin scan → same read-only flow; verify helper process starts from the
     installed executable and exits after closing.
  3. **Windows + ext4 USB stick:** read-only browse/copy-out; confirm Enable editing is absent/refused with helper
     unavailable; Linux same stick via native OS mount for writing.
  4. **Bootable multi-partition installer stick (GPT + MBR/EFI/ISO/exFAT):** verify all partitions listed, hidden
     partitions readable/ejectable, no destructive prompts.
  5. **Dirty/unclean volumes:** FAT dirty bit, exFAT dirty flag, ext4 needs_recovery, NTFS dirty/hibernated (Windows
     Fast Startup) → verify forced read-only badge/note and refused write confirmation.
  6. **Real BitLocker and LUKS media:** with current build expect typed "optional unlock helper is not installed" error;
     after a future helper build, verify wrong password retry/cancel, successful unlock through the same provider,
     password never logged/persisted; verify LUKS on Linux and BitLocker on Windows/Linux.
  7. **FileVault APFS real volume:** verify password/recovery-key unlock and wrong-password handling on a real
     macOS-created FileVault image/USB (currently pending; code path unvalidated).
  8. **Raw physical device broker helper (UAC/pkexec):** opening an OS-unmounted physical partition through
     `\\.\PhysicalDriveN` / `/dev/sdX` was compiled and unit-tested via file-backed broker tests but the interactive
     UAC/pkexec prompt and real raw-device read/write path need manual QA on each host. Verify identity mismatch
     refusal after media swap/hot-unplug and that the helper exits on close/crash.
  9. **ext4/HFS+ write helper (future build):** not shipped; must be a separate executable over the typed protocol,
     with journaling/safety qualification, permissions/ownership policy and license notices before claiming support.
  10. **Safely eject OS behaviour:** Windows removable drive lock/dismount/eject and Linux udisks/polkit prompt are
      manual QA on real removable hardware.
- **Preview staging limit:** volume previews copy up to 64 MiB into a temporary cache file (cleaned immediately) rather
  than parsing directly from a stream; larger files return a `tooLarge` preview card. Open With/drag-out staging is
  bounded by available temp space and cleared on shutdown/startup; folder staging skips symbolic links.
- **Symlinks/metadata:** symbolic links on volumes are rejected/skipped for copy/preview/staging in v1; ACLs, xattrs,
  ADS and resource forks are not copied. POSIX mode/ownership mapping on FAT/exFAT is not synthesized.
- **Undo/redo nuance:** copy-in undo removes created volume entries; redo of that permanent volume deletion is not
  available (history entry is consumed rather than re-offered); move-in undo deletes volume copies and restores the
  trashed local source; permanent volume delete is never undoable and always requires the confirmation summary dialog.
- **Windows/Linux broker launcher** (`ShellExecuteExW runas`, `pkexec`) could not be tested automatically without
  interactive authentication; path validation/helpers are unit-tested and CLI branches exist in `main.rs`.
- **macOS (15.06)** is implemented in `kestrel-platform-macos::phase15` + `disk_arb` (direct DiskArbitration/IOKit `IOMedia`/`DADiskCopyDescription` discovery with `diskutil list/info` fallback) plus desktop macOS wiring and cross-compile-checked (`aarch64-apple-darwin` check + clippy clean for the platform/core/ops crates; pure grouping tests run on all hosts): raw device opening and broker helper launch via `osascript` administrator authorization, and optional NTFS read-write via external macFUSE + `ntfs-3g`. It remains unchecked: no real-Mac runtime QA, no Apple Developer signing/notarization, and no NTFS driver/FSKit is bundled. APFS write remains unavailable outside macOS.
- **Docs/plan:** `KESTREL-PLAN.md` Phase 15 checkboxes/overview/Appendix E updated with this evidence; design,
  legal/third-party, FAQ, troubleshooting, threat model and SBOM updated. No version bump/CHANGELOG entry.
