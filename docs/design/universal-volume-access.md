# Universal drive access — open any drive on any OS inside Kestrel

- **Date:** 2026-12-22 (updated 2026-12-26 after 15.02–15.05 implementation and 15.06 DiskArbitration/IOKit discovery)
- **Status:** Design approved by the owner on 2026-12-22 and promoted to **Phase 15** in `KESTREL-PLAN.md`.
  **15.01–15.05 are implemented and verified locally** (read-only discovery, in-app read-only browsing/copy-out,
  safe FAT32/exFAT writes, gated optional write helpers, gated encrypted-volume unlock UX and remaining-format
  detect-only handling) — see `docs/qa/phase15-verification.md`. **15.06 (macOS backend)** was originally out of
  scope; the 2026-12-26 macOS port added compile-checked direct DiskArbitration/IOKit `IOMedia`/`DADiskCopyDescription`
  discovery with `diskutil` fallback, `osascript`-authorized helpers and optional external macFUSE + `ntfs-3g`
  NTFS read-write remount. It remains **unchecked** pending real-Mac hardware QA and Apple Developer
  signing/notarization; no in-app NTFS write helper/FSKit is bundled.
- **Implementation status (2026-12-26):**
  - FAT12/16/32 + exFAT read/write use pure-Rust `hadris-fat` 3.0.0-rc.5 (MIT) in-process; first open of a volume
    is always read-only and editing requires the explicit per-session confirmation dialog (optional remember
    toggle defaults to OFF and stores only stable ids, never secrets).
  - NTFS read uses pure-Rust `hadris-ntfs` 3.0.0-rc.5 (MIT) in-process; ext2/3/4 read uses `ext4-view` 1.0.0
    (MIT/Apache-2.0); ISO 9660/UDF read uses `hadris-iso`/`hadris-udf` (MIT).
  - APFS and HFS+ read run in an out-of-process pure-decoder helper (`kestrel-volume-helper`, same executable
    branch `--volume-read-helper`, `hadris-apfs` 3.0.0-rc.5 + `hfsplus` 0.6.1, both permissive) over a versioned
    stdio protocol with bounded block-read callbacks. APFS is never advertised writable outside macOS; HFS+ is
    read-only (journaled/inconsistent volumes flagged).
  - Raw device access runs through the on-demand elevated broker helper (`--volume-broker-helper`) with a private
    token-authenticated endpoint (0600 Unix socket / ACL-restricted Windows named pipe), identity re-check by
    device re-scan, bounded per-session ranges and read-only handles for read sessions. No resident daemon.
  - Optional ext4/HFS+ write helpers and BitLocker/LUKS unlock helpers are **gated and not shipped in this build**:
    capabilities report them unavailable, the helper protocol returns typed `HELPER_MISSING` errors, the UI shows
    "helper not installed" guidance, and real unlock/write is pending manual QA with a helper build. FileVault
    APFS unlock code paths exist but are not validated against a macOS-created FileVault image yet.
  - btrfs, XFS, ReFS, classic HFS, swap and LVM2 remain detect-only with clear notes.
  - Preview, Open With and drag-out use bounded temp staging with cleanup; copy-out supports progress/ETA/pause/
    cancel, conflicts (Replace/Skip/Keep Both/Merge), verify-copy and the job journal. Volume copy-in writes to a
    temporary name, verifies when requested (always for move), renames and cleans up on failure/cancel; copy-in
    undo removes created entries and move-in undo restores the trashed local source.
- **Owner request (paraphrased from case study):** Drives formatted by another OS (e.g. an NTFS pen drive on a
  MacBook, a Mac APFS/HFS+ pen drive on Windows or Linux, a Linux ext4 stick on Windows, a bootable
  multi-partition installer stick) should not be blocked just because the host OS refuses to mount them.
  Kestrel itself should show the drive, let the user browse it, and copy/paste/move/rename/delete inside Kestrel
  — on whatever OS Kestrel runs on — without the user installing separate plugins or converting the drive.

> **Bottom line first.** Kestrel can honestly promise: **every common pen-drive filesystem opens everywhere in
> Kestrel, read and copy-out always work, and writing works wherever a safe driver exists.** "Full read-write for
> every filesystem on every OS" is not technically achievable today: **APFS write outside macOS has no safe
> open-source implementation** (only a commercial SDK), and several Linux filesystems have no production-grade
> Windows/macOS writer. The proposal below delivers the valuable, reliable 90% directly in-app and marks the rest
> clearly as read-only instead of risking data corruption. It also requires admin/root permission to read a drive
> the OS itself has not mounted, and **a MacBook can only run this once Kestrel has a macOS build** (see §6).

---

## 1. Case study mapped to concrete behaviour

| User situation | What happens today | What Kestrel would do |
|---|---|---|
| MacBook + NTFS pen drive | macOS mounts NTFS read-only; writing needs third-party software; Kestrel has no macOS build today | Once macOS Kestrel exists: browse natively; **write through Kestrel's bundled helper (no kernel extension, no reduced security)**; on Windows/Linux the same NTFS stick already mounts natively read-write |
| Windows + Mac-formatted stick (APFS or HFS+) | Windows says the disk is unreadable / offers to format it | Kestrel lists the partition under its physical device ("Other volumes on this device"), opens it **read-only** in-app, lets the user browse and copy files out. No formatting |
| Linux + Mac-formatted stick (APFS or HFS+) | APFS does not mount by default; HFS+ may need a kernel module | Kestrel opens APFS **read-only** in-app (including software FileVault unlock with password/recovery key where supported); HFS+ read in-app / r/w via OS module when available |
| Windows + ext4 stick from Linux | Windows does not mount ext4 | Kestrel opens ext4 **read-only** in-app; optional write helper on Windows later; on Linux it mounts natively read-write |
| Bootable / multi-partition installer stick | OS often mounts only one partition or none (hidden EFI/APFS/ext4/ISO partitions) | Kestrel shows **every partition** (GPT/MBR/APM, superfloppy, hybrid ISO), with filesystem type and R/O or R/W badge; user opens any data partition directly |
| Windows + exFAT/FAT32 stick | Works natively | Works natively (no Kestrel special path needed); Kestrel's in-app driver is the fallback for unassigned/hidden partitions |

---

## 2. Compatibility matrix (host OS × volume filesystem)

Legend: **RW native** = OS mounts read-write, Kestrel uses the normal path with zero extra prompts;
**R in-app** = Kestrel reads the raw partition through its own userspace driver (needs the Kestrel volume helper
with admin/root permission); **W in-app** = Kestrel writes through a userspace driver/helper;
**detect only** = shown with an explanation, no browse; **future** = only after the macOS platform port.

| Volume filesystem | Windows host | Linux host | macOS host (future port) |
|---|---|---|---|
| FAT32 / FAT16 / FAT12 | RW native | RW native | RW native |
| exFAT | RW native | RW native | RW native |
| NTFS | RW native | RW native (ntfs3/ntfs-3g) | R native (macOS); **W via bundled ntfs-3g helper in Kestrel** |
| APFS (incl. APFS container with multiple volumes) | **R in-app** (libfsapfs/apfs-fuse-class reader) | **R in-app** | RW native |
| HFS+ / HFSX | **R in-app** | R in-app; RW via OS `hfsplus` module when mountable | RW native |
| ext2 / ext3 / ext4 | **R in-app** (`ext4-view`); **W in-app** later via lwext4-class helper | RW native | **R in-app**; **W in-app** later via helper |
| btrfs | detect only (no safe userspace access) | RW native | detect only |
| XFS | detect only | RW native | detect only |
| ReFS | RW native (Windows 11 Pro) | detect only | detect only |
| ISO 9660 / UDF (optical, bootable images, hybrid sticks) | **R in-app** + OS mount | **R in-app** + OS mount | **R in-app** + OS mount |
| BitLocker | locked → detect; later R in-app (`libbde` read-only) | detect only (later `libbde`/dislocker) | detect only |
| LUKS | detect only (later read-only unlock helper) | later read-only unlock via `libcryptsetup` helper | detect only |
| FileVault (software-encrypted APFS) | **R in-app** with password / recovery key (driver dependent) | **R in-app** with password / recovery key | RW native (unlock in macOS) |
| Apple T2 / hardware-encrypted internal drives | not supported by any non-Apple tool | not supported | only on the original Mac hardware |
| Unknown / damaged / unformatted | detect only + safe raw-inspect message | same | same |

**Rule for promises in product copy:** "Open almost any drive on any OS; copy files out guaranteed. Full editing
where Kestrel has a safe driver — FAT32/exFAT everywhere, NTFS on Windows/Linux, ext4 on Linux; read-only on
Windows/Linux for Mac drives (APFS/HFS+)." Never advertise APFS write on Windows/Linux.

---

## 3. Architecture: in-app virtual volumes, not kernel drivers

Kestrel already has the right shape for this: a provider abstraction (`kestrel-core::ProviderKind` +
`LocationProvider`, currently Local/Network/Trash/Archive/Search/Home/Recents/Computer/SmartFolder) and an
`x` Tauri-free operations engine with elevation helpers (`kestrel-ops`, `kestrel-platform-*`). The archive
provider already browses a non-filesystem container (ZIP/7z/TAR) as a first-class location. Universal volumes
extend that pattern to raw partitions.

**Why not OS drivers / FUSE / macFUSE / WinFsp / kernels?**
- On Apple silicon, macFUSE requires a kernel extension and Reduced Security in Recovery; FSKit modules are
  kext-free but still need the user to enable File System Modules. Third-party Windows filesystem drivers
  (Ext2Fsd, WinBtrfs, etc.) are kernel-mode, GPL/commercial, and a crash corrupts the whole OS.
- Kestrel's requirement is "through the software". A userspace driver inside Kestrel's Rust core avoids system
  installs, kernel attack surface, reduced-security prompts and reboot requirements, works identically on all
  platforms, and can be unit/fuzz-tested against disk images.
- When the OS already mounts a volume read-write, Kestrel simply uses the normal path (fast, coherent with OS
  caches, zero prompts). The Kestrel volume layer is for what the OS will not mount, will only mount read-only,
  or hides (other partitions on the same device).

### 3.1 New crate: `kestrel-volume` (Tauri-free)

```text
crates/kestrel-volume/
  partition/   GPT (primary+backup+CRC), MBR + EBR chain, Apple Partition Map, superfloppy,
               hybrid ISO/El Torito detection, partition bounds validation
  detect/      filesystem fingerprinting by magic + superblock/BPB sanity:
               FAT12/16/32, exFAT, NTFS, APFS (NXSB), HFS+/HFSX, ext2/3/4, btrfs, XFS,
               ISO9660/UDF, ReFS, BitLocker, LUKS, swap; capacity, label, UUID, dirty state
  block/       BlockDevice trait (read_at / write_at / flush / len), bounded slice device,
               caching + read-ahead + write-through option, dirty tracking, range checks
  fs/          VolumeFs trait + drivers (see §3.3); capability flags per driver instance
  image/       file-backed volumes (.img, .iso, raw device images) — same drivers, no admin needed
  service/     block-service protocol shared with the privileged helper (bounded reads/writes,
               session token, device identity re-check, flush, close)
```

Platform discovery stays in the existing platform crates:
- `kestrel-platform-win`: SetupAPI/IOCTL disk + partition enumeration, volume-to-disk extents, removable media
  serial identity, hotplug notifications, mount/eject via shell APIs.
- `kestrel-platform-linux`: `/sys/class/block`, udev, `udisks2` D-Bus (mount/eject/polkit), raw `/dev/*` identity.
- `kestrel-platform-macos`: DiskArbitration + IOKit enumeration implemented (with `diskutil` plist fallback), raw
  `/dev/rdisk*` access and `osascript`-authorized broker/scan helpers.

### 3.2 Privileged Volume Broker (required for raw access)

Opening `/dev/sdX`, `\\.\PhysicalDriveN` or `/dev/rdisk*` requires Administrator (Windows), root/polkit (Linux)
or root (macOS). Kestrel already ships the pattern: the elevated helper is the same executable launched with
`--elevated-helper <spec>` via UAC on Windows and `pkexec` on Linux (`crates/kestrel-ops/src/elevation.rs`).

Design for the volume broker:

- **On-demand elevated helper process**, not a permanent service. The webview never talks to it directly.
- **Narrow protocol:** open only a specific device+partition range after re-validating the volume identity
  (serial + partition GUID/signature + filesystem UUID) to prevent writing to the wrong disk after a hotplug
  race. Then serve only bounded block read (read-only session) or bounded block read/write/flush (write session)
  over a private IPC channel (Windows named pipe ACL-restricted to the current user SID; Unix domain
  socket/pipe with a random token, directory permissions 0700). No arbitrary file paths, no shell, no raw
  device passthrough beyond the approved range.
- **Parent and helper both enforce bounds**; every offset/length is validated against the partition slice.
- **Read sessions open the device read-only** (`GENERIC_READ` / `O_RDONLY`). **Write sessions** are explicit:
  user confirms "Open this drive for editing in Kestrel", helper asks the OS to unmount any read-only OS mount
  of that partition first (so caches cannot diverge), opens exclusively where possible, tracks dirty state, and
  flushes before release.
- **No resident elevated daemon in v1.** UAC/polkit prompt appears the first time an OS-unmounted drive is
  opened; Linux distro packages can later add a polkit action so desktop users authenticate once per session.
  A future optional installed service (opt-in at install) could remove repeated prompts; not required.
- **App close/crash/eject:** helper exits, handles close, OS cache flushed. Eject in Kestrel refuses while writes
  are pending, flushes, then requests OS unmount/eject.

### 3.3 Filesystem drivers — candidate engines and licenses (verify again before adoption)

| Filesystem | Read | Write | Candidate (license at review time) | Notes |
|---|---|---|---|---|
| FAT12/16/32 + exFAT | Pure Rust | Pure Rust | `hadris-fat` / `hadris` v3 (MIT) — FAT + exFAT read/write/edit/format; alternatives: `fatfs` (MIT, FAT only), `rust-fs-exfat` (MIT, experimental), `unifat` (MPL-2.0) | Best first driver: safe, no helper needed beyond raw block reads |
| NTFS | Pure Rust read (`ntfs` crate stable read-only; `hadris-ntfs` preview; `rust-fs-ntfs` partial writes not production-ready) | OS native on Windows/Linux; **macOS (future) via `libntfs-3g` in a separate GPL-2.0 helper process** | `ntfs` (MIT/Apache read-only); `ntfs-3g` low-level library (GPL-2.0, must stay a separate executable/helper); evaluate FSKit modules on macOS 26 as an alternative | Never link GPL code into Kestrel's MIT core; ship helper source/notices |
| APFS | `libfsapfs` (LGPL-3.0-or-later, experimental; v2, compression, software encryption; no Fusion/snapshots/T2) or `apfs-fuse` (GPL-2.0, stalled) as a helper; `hadris-apfs` preview/experimental | **macOS native only** | Read helper + APFS container expansion (multiple volumes). No write outside macOS | Expands APFS containers into their child volumes (e.g. "Macintosh HD", "… - Data") |
| HFS+/HFSX | `libhfsp` (`hfsplus`/`hfsfuse`, check license) helper | macOS native; Linux via kernel `hfsplus` when available; Windows helper later | Journaled HFS+ must be opened read-only unless the driver can replay/safely ignore the journal |
| ext2/3/4 | Pure Rust `ext4-view` v1 (MIT/Apache-2.0, safe read-only, well tested) | Linux native; `lwext4` C library via `ext4-lwext4` wrapper (GPL-2.0, separate helper; journal recovery) or `ext4plus` (Apache-2.0/MIT, beta, no journaling write) when mature | Start read-only on Windows/macOS; add helper write only after extensive image-based testing |
| ISO9660 / UDF | Pure Rust `hadris-iso` / `hadris-udf` (MIT) or `iso9660` crate | not needed (read-only media/images) | Bootable installers, hybrid sticks, optical images |
| btrfs / XFS / ReFS | OS native on their home OS | detect only elsewhere | Never auto-mount with unsupported third-party kernel drivers |
| BitLocker / LUKS | later read-only unlock via `libbde` / `libcryptsetup` helpers | later helper-dependent | UX: locked badge + password prompt; keys never stored |
| FileVault APFS | via APFS read helper (password or recovery key, driver support dependent) | n/a off macOS | Same |

All drivers implement one trait so the rest of Kestrel does not care which engine is behind a volume:

```rust
trait VolumeFs {
    fn kind(&self) -> FsKind;
    fn info(&self) -> VolumeInfo;                 // label, UUID, capacity, dirty/clean, read-only reason
    fn capabilities(&self) -> FsCapabilities;     // read, write, create, rename, delete, watch, case rules...
    fn read_dir(&self, path: &str) -> Result<Vec<VolumeEntry>>;
    fn stat(&self, path: &str) -> Result<VolumeMetadata>;
    fn open_read(&self, path: &str) -> Result<Box<dyn ReadAt + Send>>;
    // write methods return Unsupported when capabilities().write == false
}
```

### 3.4 Integration into Kestrel

1. **New provider kind `Volume`** — `LocationRef` scheme `volume://<stable-device-id>/<partition-index>/<path>`
   (stable ID from serial + partition GUID/signature + FS UUID; never drive letter). `Capabilities` already
   models read/write/create/rename/delete/trash/watch/copy-in/out/drop/preview, so all views, context menus and
   actions automatically respect a read-only volume (`Capabilities::read_only()`); write-capable volumes expose
   the same capability set as local folders minus Trash.
2. **Volume Hub UI** (extends This PC / sidebar): each physical device lists natively mounted partitions plus
   **"Other volumes on this device"** — filesystem badge (NTFS, APFS, ext4, HFS+, ISO…), capacity, R/O or R/W
   badge, locked/unsupported reason, "Safely eject". Sidebar section for removable volumes. Hotplug shows the
   device quietly (no noisy toasts, consistent with current notifications policy).
3. **Browsing, preview, Quick Look:** `listDir` streams in batches through the existing `ListRequest`/virtualized
   views; icons/thumbnails/Quick Look reuse the existing pipeline — previewers gain a stream-based input so a
   file can be previewed without extracting it to disk first. Search inside the volume is an explicit on-demand
   live walker (never indexed by default; removable/untrusted media excluded from the persistent index).
4. **Operations routing (`kestrel-ops`):** the job engine accepts VFS sources/destinations alongside local:
   - Copy out of a read-only volume: streaming `ReadAt` → local file, progress/ETA/pause/cancel, conflict engine
     (Replace/Skip/Keep Both/Merge applies), verify-copy option, existing job journal.
   - Copy/move into a writable volume: stream in, flush, verify-then-finalize (write temp name if the driver
     supports rename, otherwise direct with journal), conflict handling, undo where meaningful (copy-in undo =
     remove created entries; move = copy+verify+delete source through existing Trash).
   - Delete on a raw foreign volume: no OS Recycle Bin exists → no Trash on `Volume` locations by default;
     require an explicit permanent-delete confirmation with count/size summary, or an optional Kestrel-managed
     `.kestrel-trash` folder on the same volume for writable volumes (off by default; visible to other OSes —
     decide during implementation). Never claim Put Back works for raw volumes.
   - Rename/new folder/paste/drag-in work through the driver; drag-*out* and "Open with" materialize the file
     to a temp staging copy first (same pattern as virtual archive entries), because external apps need real
     paths.
5. **Keep normal OS paths primary.** If a volume is mounted read-write by the OS, Kestrel uses the OS path
   (fastest, no UAC/polkit, full OS feature support). The in-app driver activates only when the OS cannot mount
   the filesystem, mounts it read-only, or hides partitions. If the user wants to write to something macOS
   mounted read-only (NTFS) or Linux mounts with limited permissions, Kestrel can open it through the volume
   session after unmounting the OS mount.
6. **Safety rules for writes:**
   - Unknown/reserved filesystems and any volume with an unclean journal/dirty flag (NTFS dirty bit, ext4
     needs_recovery, exFAT dirty flag, HFS+ journaled state, hibernated/Windows Fast Startup volumes) open
     **read-only** with an explanation.
   - First open of a foreign volume is read-only. Write capability is shown only when the driver proves it;
     enabling write on a raw session asks for explicit confirmation.
   - Character/filename rules per FS (FAT/exFAT illegal characters and 64 KB/4 GB limits; trailing dot/space;
     case-insensitivity vs case-sensitivity conflicts) are validated before work starts and surfaced as clear
     per-file errors.
   - Timestamps preserved where supported. Ownership/mode policy for POSIX filesystems on Windows: preserve
     existing nodes; new files inherit the target directory's uid/gid (fallback documented default), modes
     0644/0755. ACLs, xattrs, alternate data streams, resource forks and symlinks are not copied in v1 and are
     listed as known limitations (read follows in-volume links with loop guards).
   - No writes while an OS mount holds the same volume (unmount first); flush + verify + release before release;
     "Safely eject" always available and refuses while jobs are pending.

---

## 4. Security and reliability model

- All raw-device and filesystem decoding lives in Tauri-free crates; the webview sees only typed IPC commands
  with opaque volume IDs and validated inner paths. No raw read/write IPC, no generic shell or fs plugins.
- The elevated broker accepts only a single bounded block range per session, re-verifies device identity, and
  uses read-only handles for read sessions. Its protocol is versioned and covered by Rust tests for range
  violations, stale device IDs and token misuse.
- Every parser is treated as hostile input: checked arithmetic, entry/depth/size caps, no panics, fuzz targets
  for partition tables, FAT/exFAT/NTFS/ext4/APFS/HFS+ metadata readers, and corruption fixtures. APFS/HFS+
  external helper processes run out-of-process with strict argv/stdin/stdout framing and timeouts so a crash
  cannot take Kestrel down.
- Read-only is the default for anything uncertain; write sessions are explicit, logged (local log, no content)
  and flushed.
- Existing Kestrel protections stay: offline-by-default networking, telemetry-free, local app-data cleanup,
  strict CSP, typed IPC.

---

## 5. Testing and verification strategy

- **Pure-Rust unit/property/fuzz tests** using synthetic disk images for every partition table and filesystem
  signature; checked-in tiny fixtures for real filesystems (generated with OS tools in CI where available:
  `mkfs.vfat`/`mkfs.exfat`/`mkfs.ext4`/`mkfs.ntfs` on Linux, `hdiutil`/`diskutil` on macOS runners for APFS/HFS+
  when/if available; small checked-in images for reproducible local tests).
- **File-backed volumes (`.img`/`.iso`) first:** they exercise the entire stack (partition parse → detect →
  driver → browse/preview/copy/write) with no admin rights and no physical USB, on both Windows and WSL2 Ubuntu.
- **Cross-engine oracle tests** (like the archive/real-smoke approach): images created by OS tools are read by
  Kestrel and compared byte-for-byte; Kestrel-written images are verified by OS tools (`fsck.vfat`,
  `fsck.exfat`, `ntfsfix`, `e2fsck -fn`) in WSL2/Linux CI and, where practical, by mounting on Windows.
- **Manual matrix** for physical devices: USB sticks formatted as NTFS/exFAT/FAT32/APFS/HFS+/ext4/btrfs, bootable
  Windows/Linux/macOS installer sticks (multi-partition), read-only switches / write-protected cards, sudden
  unplug during writes, dirty volumes, locked BitLocker/FileVault/LUKS volumes, APFS containers with multiple
  volumes, 4 GB+ file copy to FAT32 (clear failure), Unicode/long names.
- **macOS** tests only when the macOS port exists (real hardware required per plan policy — no untested macOS
  claims).

---

## 6. macOS prerequisite (critical for the MacBook case study)

Kestrel currently ships **Windows 11+ and Linux only**; there is no macOS build, no Mac hardware and no Apple
Developer signing identity in this project (see README "Help bring Kestrel to macOS"). That means:

- The "MacBook + NTFS pen drive" scenario **cannot be served until Kestrel has a working macOS port** (Tauri
  macOS target, DiskArbitration/IOKit platform bridge, privileged helper signed with Developer ID and notarized,
  accessibility/QA on real hardware). That port is a separate large workstream and currently sponsorship-dependent.
- Once macOS exists, the Mac case is well understood: macOS already mounts NTFS **read-only** natively; Kestrel
  adds real write support via an in-app `libntfs-3g` helper process over the volume broker (no kernel extension,
  no macFUSE, no Reduced Security), or alternatively an FSKit filesystem module (the modern kext-free macOS path,
  but users must enable File System Modules). The in-app helper matches the architecture in §3.
- APFS and HFS+ are native read-write on macOS, so no driver work is needed there.
- Apple-silicon/T2 internal drives stay off-limits to non-Apple tools; external USB drives with software
  FileVault encryption can be unlocked by the APFS reader when supported.

---

## 7. Proposed phasing (candidate Phase 15 — not yet approved)

| Item | Deliverable | Depends on | Rough size |
|---|---|---|---|
| **15.1** | Partition map + filesystem detection + privileged **read-only** Volume Broker + Volume Hub listing of all partitions on every physical device (incl. hidden/multi-partition boot sticks), eject, hotplug; file-backed image volumes | v1.0; existing elevation helper | M–L |
| **15.2** | Read-only virtual `Volume` provider: browse, Quick Look, preview, copy-out through `kestrel-ops`; drivers FAT/exFAT (also r/w), NTFS read, ext4 read (`ext4-view`), ISO9660/UDF; APFS read helper + container expansion + software FileVault unlock; HFS+ read helper | 15.1 | L–XL |
| **15.3** | Write support for safe filesystems: FAT32/exFAT in-process r/w (copy-in, move, rename, delete, new folder, drag-in, conflict engine, undo for copy-in, safe eject); OS-native write used wherever available; explicit write-session confirmation and read-only fallbacks | 15.2 | L–XL |
| **15.4** | Optional write helpers: ext4 r/w via lwext4 helper (Windows/macOS) with journal safeguards; HFS+ helper writes (Windows/Linux); evaluate `ext4plus` maturity; never enable by default until verified | 15.3 | L |
| **15.5** | Encrypted volumes & remaining formats: BitLocker read-only (`libbde`), FileVault (already read), LUKS read-only unlock; btrfs/XFS read evaluation; clear "detected but unsupported" UX | 15.2 | M |
| **15.6** | macOS backend (DiskArbitration/IOKit, signed helper, notarization, tests) and NTFS write helper on macOS — **gated on a macOS Kestrel port** | macOS port | XL |

Each item lands with plan checkboxes, Rust unit/fuzz/image tests, UI/mock + e2e coverage, real smoke on Windows
and WSL2 Ubuntu, docs and verification notes per `AGENTS.md`.

**Estimated total:** multi-month workstream (larger than Phase 14). Do not start in parallel with closing
existing owner-pending release items unless the owner explicitly reprioritises.

---

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Data corruption from writing a foreign filesystem | Read-only by default; only drivers with mature, tested write support exposed; dirty/unsupported volumes forced read-only; unmount OS mounts before raw writes; flush/verify; write confirmation; extensive fsck/oracle tests; copy-in writes via temp + verify where supported |
| Running the wrong disk after hotplug/replug | Stable identity (serial + partition GUID/MBR signature + FS UUID) re-checked by helper at open; bounds enforced in parent and helper |
| Elevation/security exposure | Narrow block-range protocol, no arbitrary paths/shell, read-only handles for read sessions, ACL-restricted local IPC, random token, helper exits with app; audit + tests of range/token/identity checks |
| GPL/LGPL helper licensing | Keep GPL engines (`ntfs-3g`, `lwext4`, `apfs-fuse`) as separate executables invoked over typed IPC, never linked into MIT crates; LGPL `libfsapfs` dynamic linking/helper with notices + source offer; update `docs/legal/third-party.md`; legal review before shipping |
| Crash or slowness in a decoder on bad media | Checked parsers, caps, fuzz targets, out-of-process external helpers with timeouts, streaming batches, cancellable jobs |
| macOS unavailable / Apple security constraints | Keep volume layer OS-agnostic; macOS backend only after platform port; use in-app helper (no kext) or FSKit; no untested macOS claims |
| User expects APFS/HFS+ write on Windows/Linux | Clear read-only badge and explanation in Volume Hub and error strings; docs/FAQ state the limitation and suggest exFAT for cross-OS writing |
| FAT32 4 GB limit / illegal names | Pre-flight validation with clear errors before copying; suggest splitting or exFAT |
| Confusion with OS "Format disk?" prompts | Kestrel documentation/popup guidance: cancel OS format prompts for foreign drives, open in Kestrel instead |

---

## 9. Decisions needed from the owner

1. **Promote this to a new Phase 15** and start with **15.1** (discovery + Volume Hub) — or keep it in the
   parking lot for now?
2. **Accept the read-only boundary:** APFS/HFS+ are read-only on Windows/Linux (no safe open-source writer);
   writing is guaranteed for FAT32/exFAT everywhere, NTFS on Windows/Linux, ext4 on Linux (+ optional helpers
   later). If APFS write on Windows is a hard requirement, the only realistic route is licensing a commercial
   APFS driver SDK — a business/licensing decision with per-seat cost, not an open-source implementation.
3. **macOS:** the MacBook NTFS case requires a macOS Kestrel port first (hardware + signing + QA). Should macOS
   port planning run alongside or before this workstream?
4. **GPL helper binaries:** OK to ship separate helper executables (ntfs-3g / lwext4 / apfs-fuse class) with
   source offers and notices, while Kestrel's own crates stay MIT? If not, NTFS/ext4 write helpers off macOS
   would wait for permissively licensed engines to mature (e.g. `ext4plus`).
5. **Always-ask vs remembered write consent** on foreign volumes (recommended: confirm every new write session,
   with an optional "remember for this device" toggle, default off).

---

## 10. References reviewed (2026-12-22)

- Kestrel: `KESTREL-PLAN.md` (§1.3 platform support, §4 architecture, Phase 9/10/14), `crates/kestrel-core/src/provider.rs`,
  `location.rs`, `crates/kestrel-ops/src/elevation.rs`, `crates/kestrel-platform-win/src/phase10.rs`,
  `crates/kestrel-platform-linux/src/phase10.rs`, `docs/rustyfiles-comparison.md`.
- Filesystem engines / compatibility:
  - Hadris (MIT): FAT/exFAT read-write, ISO 9660/UDF, MBR/GPT, NTFS/APFS preview readers — https://github.com/hxyulin/hadris
  - `ext4-view` (MIT/Apache-2.0, read-only) — https://github.com/nicholasbishop/ext4-view-rs
  - `ext4plus` (Apache-2.0/MIT, RW beta, no journal writes) — https://github.com/arihant2math/ext4plus
  - `ext4-lwext4` / lwext4 (GPL-2.0 helper) — https://github.com/arcboxlabs/ext4-lwext4
  - `rust-fs-exfat` (MIT, experimental R/W) — https://crates.io/crates/rust-fs-exfat ; `unifat` (MPL-2.0) — https://crates.io/crates/unifat
  - `rust-fs-ntfs` / `am-fs-ntfs` (Apache-2.0/MIT, partial writes not production-ready) — https://github.com/antimatter-studios/rust-fs-ntfs
  - libfsapfs (LGPL-3.0-or-later, read-only APFS, software encryption; no Fusion/snapshots/T2) — https://github.com/libyal/libfsapfs
  - apfs-fuse (GPL-2.0, read-only, FileVault) — https://github.com/sgan81/apfs-fuse ; third-party APFS implementations overview — Wikipedia "Apple File System"
  - macOS kext-free NTFS write via FSKit (2026 ecosystem projects such as ntfs4mac, ntfskit, mountee) — referenced only as an alternative path for a future macOS build
