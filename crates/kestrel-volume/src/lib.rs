//! Kestrel universal volume discovery engine (Phase 15.1, Tauri-free).
//!
//! - Partition-table parsers: GPT (primary/backup + CRC), MBR + EBR chain,
//!   Apple Partition Map, superfloppy/whole-disk filesystems.
//! - Filesystem fingerprinting: FAT12/16/32, exFAT, NTFS, APFS, HFS+/HFSX,
//!   ext2/3/4, btrfs, XFS, ReFS, ISO 9660, UDF, BitLocker, LUKS, LVM2, swap.
//! - Read-only scanning of block devices and disk image files with bounded
//!   reads and host capability classification (`support_for`).
//!
//! Nothing in this crate mounts, writes or executes anything. Raw device
//! access and UI live in the platform crates and the desktop command layer.

mod block;
pub mod broker;
mod detect;
pub mod fs;
mod partition;
mod scan;
pub mod service;
mod types;

#[cfg(test)]
mod tests;

pub use block::{
    read_exact_at, read_prefix, BlockDevice, FileDevice, SliceDevice, SliceDeviceOwned, VolumeError,
};
pub use detect::detect_filesystem;
pub use scan::{mounted_volume, scan, scan_image, scan_with_identity};
pub use service::{
    in_app_write_supported, parse_volume_entry_id, stable_child_volume_id, volume_entry_id,
    OpenedVolume, VolumeChoice, VolumeLocationPath, VolumeManager, VolumeOpenOutcome,
    VolumeRegistration, VolumeSession, VolumeSource,
};
pub use types::{
    support_for, FsDetection, FsKind, FsSupport, PartitionScheme, ScannedVolume, VolumeDevice,
    VolumeDeviceList, VolumeImageScan, VolumeScan,
};
