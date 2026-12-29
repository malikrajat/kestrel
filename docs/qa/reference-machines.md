# Reference machines and platform matrix (0.03)

## Supported platforms

| Platform | Tier | v1.0 support | Notes |
|---|---|---|---|
| Windows 11 x64 (current supported releases) | 1 | Fully supported — primary | Windows 11 and newer only; runtime feature detection with graceful degradation |
| Windows 11 Arm64 | 2 | Best-effort / conditional | Basic CI/smoke; promote only if tooling + shell extension tests pass (D-14) |
| Ubuntu LTS 24.04+ | 1 | Fully supported | Wayland first, X11 supported; GNOME + KDE reference desktops |
| Fedora Workstation (current + previous) | 1 | Fully supported | Wayland first, X11 supported |
| Debian stable, Arch, openSUSE Tumbleweed | 2 | Community-tested | AppImage fallback; dependencies documented |
| Linux Arm64 | 3 | Not guaranteed for v1.0 | Source builds only unless promoted |
| macOS 11+ (Apple Silicon + Intel universal) | 1 | Fully supported (universal build) | `pnpm dist:mac` universal `.app` + `.dmg`; native platform crate `kestrel-platform-macos`; real-Mac hardware QA listed in `docs/qa/macos-verification.md` |
| iOS / Android / Windows 10 | — | Not supported | Desktop file manager only |

## File systems in scope for v1.0 testing

- Windows: NTFS (primary), ReFS (basic), exFAT, FAT32, SMB/UNC.
- Linux: ext4, btrfs, XFS, exFAT, FAT32, SMB via GVFS.
- macOS: APFS, HFS+, exFAT, FAT32, SMB/AFP/NFS via Finder mount (diskutil/hdiutil).
- WSL paths (`\\wsl.localhost\...`): covered in Phase 9.

## Test reference machines

| Role | Machine | OS / build | Hardware | Verified |
|---|---|---|---|---|
| Windows dev/reference | `DESKTOP-9UA46NB` | Windows 11 Pro, build 26300 (x64) | 4+ cores, 16 GB RAM, SSD assumed | Local Phase 1 builds/tests run here on 2026-12-15 |
| Linux dev/reference (WSL2) | `DESKTOP-9UA46NB` WSL2 | Ubuntu 24.04 LTS, kernel 6.18.33.2-microsoft-standard-WSL2, x86_64 | WSL VM on same host; Node 18 + rustc/cargo 1.100 available; webkit2gtk-4.1 2.52.6, gtk+-3.0 3.24.41, libsoup-3.0 3.4.4 | Used for Linux Rust compile/test checks in Phase 1 |
| Fedora / GNOME / KDE bare-metal matrix | To be provisioned | Fedora Workstation current, Ubuntu GNOME + KDE, Wayland + X11 | Reference 4-core/16 GB/SSD | **Not yet provisioned** — manual QA in Phases 9, 13 |

### Reference-machine definition for performance budgets (Section 4.8)

4-core x64 CPU, 16 GB RAM, SSD, Windows 11 current or Ubuntu 24.04 LTS, 100% scaling, power connected. Record actual hardware details alongside benchmark numbers in `docs/qa/performance.md` (Phase 13) and `docs/qa/phase1-benchmarks.md` (Phase 1 baseline).

### Open items for owner

- Confirm whether Windows Arm64 should be promoted to Tier 1 (D-14; default: best-effort).
- Confirm availability of physical Fedora/GNOME/KDE test hardware or VMs for Phase 9/13 manual QA (CI runners cover build + unit tests only).
