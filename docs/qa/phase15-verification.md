# Phase 15 verification — Universal drive access (15.01)

- **Date:** 2026-12-22
- **Scope:** `KESTREL-PLAN.md` Phase 15 item **15.01** only — read-only partition/filesystem discovery, the
  This PC "Volumes on this PC" section, disk-image inspection and the read-only elevated scan helper. Owner approved
  starting Phase 15 on 2026-12-22 after reviewing `docs/design/universal-volume-access.md`.
  **15.02–15.06 are not implemented** (in-app read-only browsing/copy-out, safe writes, optional write helpers,
  encrypted-volume unlock, macOS backend).
- **Design:** `docs/design/universal-volume-access.md`
- **Windows host:** Windows 11 x64 (non-administrator run for the normal discovery path; elevated UAC scan not
  automated — see limitations).
- **Linux verification host:** WSL2 Ubuntu 24.04 (`/home/rajat_malik/kestrel-linux`, rustc/cargo 1.100.1).
- **Repository state:** all changes left uncommitted/untracked in the working tree per `AGENTS.md`; no commits,
  tags or pushes were created. Temporary probe example used to inspect real Windows discovery output was removed.

## What 15.01 delivers

| Layer | Change |
|---|---|
| `crates/kestrel-volume` (new, Tauri-free, MIT) | Bounded read-only `BlockDevice` / `SliceDevice` / `FileDevice`; GPT primary+backup (CRC32 header + entry array, UTF-16 names, type-GUID labels, bounds clamping); MBR + EBR chain (64-entry loop guard); Apple Partition Map (skips map/free/void entries); superfloppy/whole-disk fallback; sector-size detection (512/4096); filesystem fingerprinting for FAT12/16/32 (incl. FAT[1] clean-shutdown bits), exFAT (dirty/media-failure flags), NTFS, APFS container (`NXSB`), HFS+/HFSX (clean/journaled/inconsistent bits), ext2/3/4 (feature flags, needs-recovery/dirty), btrfs, XFS, ReFS, ISO 9660, UDF, BitLocker, LUKS, LVM2, swap; `scan`, `scan_image`, `mounted_volume`, `support_for` host capability matrix (native RW, APFS/HFS+ read-only outside macOS, ext read-only outside Linux for now, encrypted/unknown detected-only, dirty volumes forced read-only). |
| `crates/kestrel-platform-win/src/phase15.rs` | Read-only `\\.\PhysicalDriveN` scan through `kestrel-volume`; `IOCTL_DISK_GET_LENGTH_INFO`; `IOCTL_STORAGE_QUERY_PROPERTY` (model, serial, bus/removable); `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` attaches OS mount points; mounted-drive fallback when raw access is denied (standard user); UAC `--volume-scan-helper` launch via `ShellExecuteExW` (`runas`, waits for helper exit). |
| `crates/kestrel-platform-linux/src/phase15.rs` | `lsblk -J -b` parsing + merge with raw scan when `/dev/<disk>` is readable; sysfs fallback; partition-number matching; `pkexec --volume-scan-helper`; unit-tested JSON/merge logic; structural `discover_volumes()` test. |
| Desktop (`apps/desktop/src-tauri`) | Typed commands `list_volume_devices`, `scan_volume_devices_elevated`, `scan_volume_image`; helper CLI branch `--volume-scan-helper <out.json>` in `main.rs`; helper output confined to `<temp>/kestrel-elevated/volume-scan-*.json` (canonical parent check, `volume-scan-` prefix, `.json` suffix, temp+rename, 0600 on Unix); helper exits before the caller reads the result; `kestrel-volume` wired into workspace, platform crates and desktop. |
| Frontend | Typed IPC (`types.ts`/`client.ts`) + `mock_phase15.ts` (Windows/Linux base + admin-scan fixtures, image fixtures); `VolumeHubSection` rendered inside This PC (`ComputerHub`) below Drives: device cards, partition rows, FS/bootable/dirty/encrypted/RW-RO badges, mount-point Open action, access notes, warnings, admin-scan button/notice, Inspect image dialog with validation/error/result; i18n keys under `phase15.volumes`; `Phase15.test.tsx` (4 scenarios) and `e2e/phase15.spec.ts`. |

No code in this item writes to a drive, mounts a volume, loads a kernel driver, installs FUSE/WinFsp, or extracts
files from an image.

## Item evidence

| Item | Status | Evidence |
|---|---|---|
| **15.01** Read-only volume discovery + Volume Hub + image inspection + elevated scan helper | ✅ Delivered | `kestrel-volume` 15 unit tests (synthetic GPT/MBR+EBR/APM/superfloppy images, backup-GPT fallback, CRC rejection, dirty FAT, APFS/HFS+/ext/btrfs/XFS/ISO/UDF/LUKS/BitLocker/ReFS/LVM2/swap detection, capability matrix, truncation/bounds sweep, image-file scanning, camelCase JSON shape); Windows platform `phase15::tests::discovers_mounted_drives_without_crashing` + real non-admin probe output (C:/D: NTFS mounted fallback, no raw access, admin hint); Linux platform 5 phase15 tests (lsblk merge, unknown-fs guard, APFS read-only merge, partition numbering, `discover_volumes`); desktop 2 phase15 tests (helper output confinement/traversal, image input validation/ISO detect/missing file); `Phase15.test.tsx` 4 tests; `e2e/phase15.spec.ts` 1 scenario. |

## Verification runs (2026-12-22)

### Frontend

- `pnpm exec biome check .` → **clean, 286 files**.
- `pnpm --filter @kestrel/desktop typecheck` (`tsc --noEmit`) → **clean**.
- `pnpm --filter @kestrel/desktop test` (Vitest) → **49 files / 279 tests passed** (includes new
  `src/components/browser/Phase15.test.tsx` 4 tests).
- `pnpm --filter @kestrel/desktop build` → **production build succeeded**.
- `pnpm --filter @kestrel/desktop exec playwright test e2e/phase15.spec.ts --workers=1` → **1 passed**.
- `pnpm --filter @kestrel/desktop test:e2e` (full, parallel) → **56 passed, 6 skipped, 3 failed**:
  - `e2e/a11y.spec.ts` two axe-heavy scenarios timed out under parallel-worker CPU contention — the same two
    scenarios pass when the spec is run standalone: `playwright test e2e/a11y.spec.ts --workers=1` → **6/6 passed**.
  - `e2e/phase3-visual.spec.ts` fails before comparison with the pre-existing host Node v27-alpha comparator error
    `Class constructor Inflate cannot be invoked without 'new'` (documented in earlier release log rows; not caused
    by this change and this change does not touch the snapshot views).

### Rust — Windows 11 x64

- `cargo fmt --all -- --check` → **clean**.
- `cargo clippy --workspace --all-targets -- -D warnings` → **clean**.
- `cargo test --workspace` → **31 suites, 411 passed, 0 failed, 2 ignored** (previous total 393 was recorded for
  1.22; additions: `kestrel-volume` 15, `kestrel-platform-win` phase15 1, `kestrel-desktop` phase15 2; desktop suite
  now 102 tests).
- Real non-admin Windows discovery probe (temporary example, removed after inspection): returned mounted fallback
  devices `drive:C:` (NTFS, RW, `C:\`) and `drive:D:` (NTFS, "New Volume"), `rawAccess=false`, warning about
  Administrator permission, `canScanElevated=true`.

### Rust — Linux (WSL2 Ubuntu 24.04)

- Source synced to `/home/rajat_malik/kestrel-linux` (excluding `target`, `node_modules`, `.git`, `artifacts`,
  `bench-results`).
- `cargo fmt --all -- --check` → **clean**.
- `cargo clippy --workspace --all-targets -- -D warnings` → **clean**.
- `CARGO_INCREMENTAL=0 cargo test --workspace` (stale incremental cache from earlier builds caused a rustc
  incremental-verification ICE on the unchanged `kestrel-ops`; clearing `target/debug/incremental` and disabling
  incremental resolved it) → **31 suites, 426 passed, 0 failed, 2 ignored, exit 0**.

## Residual / manual QA and known limitations

- **Read-only discovery only.** This item lists partitions, classifies filesystems and opens disk images for
  inspection. Browsing a raw partition inside Kestrel, Quick Look and copy-out are **15.02**; writing is
  **15.03/15.04**; encrypted-volume unlock is **15.05**.
- **No live foreign USB media was tested here.** Verification used synthetic images for GPT/MBR/APM/APFS/ext/FAT/
  exFAT/NTFS/ISO, host mounted-drive fallback on Windows, `lsblk` discovery in WSL, UI mocks/e2e and Rust tests.
  Physical pen drives (Mac APFS/HFS+ stick on Windows/Linux, NTFS stick, bootable multi-partition installer sticks)
  and file-manager access to real `/dev/sdX` remain manual QA.
- **Elevated helper prompt not automated.** UAC (`runas`) and `pkexec` required interactive authentication and was
  not exercised end-to-end; unit tests cover helper output-path confinement, helper protocol/parse logic, and the
  helper CLI branch is wired in `main.rs`. On cancellation/failure the command returns a typed access-denied error.
- **macOS is not available.** No macOS backend exists in this item; the MacBook case study remains gated on a
  future macOS Kestrel port (15.06) and the read-only boundary for APFS/HFS+ outside macOS stands.
- **Windows raw-scan path** (`IOCTL_*`/`StorageDeviceProperty`/`PhysicalDriveN`) compiles and clippy passes, but
  the non-admin host run only exercised the mounted fallback; an Administrator run should be checked on real
  hardware during manual QA.
- **Volume names**: APFS containers currently report the container (child-volume names are resolved by the 15.02
  read driver); NTFS/exFAT labels are refined from OS mount metadata where available.
- **Docs/plan updates:** Phase 15 section + overview row + Appendix E row added to `KESTREL-PLAN.md`; 14.10 parking
  lot bullet marked promoted. No version bump/CHANGELOG entry was made for this item.
