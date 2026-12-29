//! Shared domain types for volume discovery (Phase 15.1).
//!
//! All types are serializable so the Tauri command layer, the elevated
//! read-only scan helper and the webview consume the same normalized DTOs.
//! No raw device handles or arbitrary paths cross the IPC boundary.

use serde::{Deserialize, Serialize};

/// Filesystem family detected from on-disk signatures. Serialized as
/// lowercase strings matching the TypeScript union in `lib/ipc/types.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FsKind {
    Fat12,
    Fat16,
    Fat32,
    Exfat,
    Ntfs,
    Apfs,
    Hfs,
    HfsPlus,
    Ext2,
    Ext3,
    Ext4,
    Btrfs,
    Xfs,
    #[serde(rename = "refs")]
    Refs,
    #[serde(rename = "iso9660")]
    Iso9660,
    Udf,
    Bitlocker,
    Luks,
    Swap,
    Lvm2,
    #[default]
    Unknown,
}

impl FsKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fat12 => "fat12",
            Self::Fat16 => "fat16",
            Self::Fat32 => "fat32",
            Self::Exfat => "exfat",
            Self::Ntfs => "ntfs",
            Self::Apfs => "apfs",
            Self::Hfs => "hfs",
            Self::HfsPlus => "hfsplus",
            Self::Ext2 => "ext2",
            Self::Ext3 => "ext3",
            Self::Ext4 => "ext4",
            Self::Btrfs => "btrfs",
            Self::Xfs => "xfs",
            Self::Refs => "refs",
            Self::Iso9660 => "iso9660",
            Self::Udf => "udf",
            Self::Bitlocker => "bitlocker",
            Self::Luks => "luks",
            Self::Swap => "swap",
            Self::Lvm2 => "lvm2",
            Self::Unknown => "unknown",
        }
    }

    /// Human label used in UI badges and notes.
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Fat12 => "FAT12",
            Self::Fat16 => "FAT16",
            Self::Fat32 => "FAT32",
            Self::Exfat => "exFAT",
            Self::Ntfs => "NTFS",
            Self::Apfs => "APFS",
            Self::Hfs => "HFS",
            Self::HfsPlus => "HFS+",
            Self::Ext2 => "ext2",
            Self::Ext3 => "ext3",
            Self::Ext4 => "ext4",
            Self::Btrfs => "btrfs",
            Self::Xfs => "XFS",
            Self::Refs => "ReFS",
            Self::Iso9660 => "ISO 9660",
            Self::Udf => "UDF",
            Self::Bitlocker => "BitLocker",
            Self::Luks => "LUKS",
            Self::Swap => "swap",
            Self::Lvm2 => "LVM2",
            Self::Unknown => "Unknown",
        }
    }

    /// Maps filesystem names reported by OS drive APIs (for example Windows
    /// `GetVolumeInformationW`: "NTFS", "FAT32", "exFAT", "ReFS", "UDF").
    pub fn from_name(name: &str) -> Self {
        let lower = name.trim().to_ascii_lowercase();
        match lower.as_str() {
            "ntfs" => Self::Ntfs,
            "fat12" => Self::Fat12,
            "fat16" | "fat" => Self::Fat16,
            "fat32" | "vfat" | "msdos" => Self::Fat32,
            "exfat" => Self::Exfat,
            "refs" => Self::Refs,
            "apfs" => Self::Apfs,
            "hfs" => Self::Hfs,
            "hfs+" | "hfsplus" | "hfsx" => Self::HfsPlus,
            "ext2" => Self::Ext2,
            "ext3" => Self::Ext3,
            "ext4" => Self::Ext4,
            "btrfs" => Self::Btrfs,
            "xfs" => Self::Xfs,
            "iso9660" | "iso" | "cdfs" | "cd9660" => Self::Iso9660,
            "udf" => Self::Udf,
            "bitlocker" => Self::Bitlocker,
            "luks" | "crypto_luks" => Self::Luks,
            "swap" => Self::Swap,
            "lvm2" | "lvm" => Self::Lvm2,
            _ => Self::Unknown,
        }
    }
}

/// Filesystem details detected for a partition or whole volume.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FsDetection {
    pub kind: FsKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// `Some(true)` when the volume is marked dirty/needs journal recovery.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dirty: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl FsDetection {
    pub fn unknown() -> Self {
        Self::default()
    }
}

/// Partition table scheme that produced a volume entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PartitionScheme {
    Gpt,
    Mbr,
    Apm,
    #[default]
    Whole,
}

impl PartitionScheme {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gpt => "gpt",
            Self::Mbr => "mbr",
            Self::Apm => "apm",
            Self::Whole => "whole",
        }
    }
}

/// One partition (or whole-device filesystem) with detected filesystem and
/// host capability classification. `mount_point`/`mounted`/`os_read_only` are
/// filled by the platform discovery layer when the OS has the volume mounted;
/// the pure scanner leaves them at their defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedVolume {
    /// 1-based partition number from the table; 0 for a whole-device filesystem.
    pub index: u32,
    pub scheme: PartitionScheme,
    pub name: String,
    pub type_label: String,
    pub offset: u64,
    pub size: u64,
    #[serde(default)]
    pub bootable: bool,
    pub fs: FsDetection,
    /// Kestrel can read this volume (natively or through an in-app driver).
    #[serde(default)]
    pub read_supported: bool,
    /// Kestrel can write this volume when it is not mounted read-only.
    #[serde(default)]
    pub write_supported: bool,
    /// Short human explanation of the capability, read-only/dirty/encrypted notes.
    #[serde(default)]
    pub access_note: String,
    /// OS mount point when the host mounted this volume (e.g. `E:\` or `/media/usb`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mount_point: Option<String>,
    #[serde(default)]
    pub mounted: bool,
    /// The OS itself mounted this volume read-only.
    #[serde(default)]
    pub os_read_only: bool,
    /// Opaque stable volume id derived from device serial + partition
    /// GUID/MBR signature + filesystem UUID (never a drive letter). Used by
    /// `volume://` locations and re-validated before every open.
    #[serde(default)]
    pub stable_id: String,
}

/// Result of scanning a block device or image for partitions and filesystems.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VolumeScan {
    pub scheme: PartitionScheme,
    pub table_name: String,
    #[serde(default)]
    pub sector_size: u32,
    #[serde(default)]
    pub volumes: Vec<ScannedVolume>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// One physical disk (or mounted-only fallback entry) with its volumes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VolumeDevice {
    /// Opaque stable-ish id (`physical:0`, `drive:C:`, ...). Never used to open
    /// raw devices directly from the webview.
    pub id: String,
    pub name: String,
    /// `removable` | `fixed` | `optical` | `mounted` | `image`
    #[serde(default)]
    pub kind: String,
    /// `usb` | `sd` | `nvme` | `sata` | `virtual` | `unknown`
    #[serde(default)]
    pub transport: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub scheme: PartitionScheme,
    #[serde(default)]
    pub table_name: String,
    #[serde(default)]
    pub volumes: Vec<ScannedVolume>,
    #[serde(default)]
    pub warnings: Vec<String>,
    /// True when the full partition table was read (not the mounted-only fallback).
    #[serde(default)]
    pub raw_access: bool,
    /// True when this result came from the elevated read-only scan helper.
    #[serde(default)]
    pub elevated: bool,
    /// Device serial identity used for stable volume ids and hotplug
    /// re-validation (never a drive letter or secret).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
}

/// Full platform discovery payload for the Volume Hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VolumeDeviceList {
    #[serde(default)]
    pub devices: Vec<VolumeDevice>,
    #[serde(default)]
    pub warnings: Vec<String>,
    /// Result of an elevated (Administrator/root) read-only scan.
    #[serde(default)]
    pub elevated: bool,
    /// Platform supports a read-only elevated scan to reveal hidden partitions.
    #[serde(default)]
    pub can_scan_elevated: bool,
    /// Explanation shown when raw access was unavailable or elevated scan is offered.
    #[serde(default)]
    pub elevated_hint: String,
    #[serde(default)]
    pub host_platform: String,
}

/// Result of inspecting a disk image file (`.img`, `.iso`, `.bin`, raw dump).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VolumeImageScan {
    pub path: String,
    pub file_name: String,
    pub size: u64,
    pub scheme: PartitionScheme,
    pub table_name: String,
    #[serde(default)]
    pub sector_size: u32,
    #[serde(default)]
    pub volumes: Vec<ScannedVolume>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// Capability classification for the current Kestrel release on a host OS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FsSupport {
    pub read: bool,
    pub write: bool,
    pub note: &'static str,
}

/// Host/filesystem support matrix from `docs/design/universal-volume-access.md`.
///
/// The matrix describes what Kestrel's volume layer can do safely on each
/// host: native filesystems are read-write, Mac filesystems are read-only
/// outside macOS, ext is read-only outside Linux until the optional helper is
/// shipped, and encrypted/unknown volumes are never written.
pub fn support_for(kind: FsKind, host: &str) -> FsSupport {
    use FsKind::*;
    const RW_NATIVE_WIN: FsSupport = FsSupport {
        read: true,
        write: true,
        note: "Opened read-write by Windows.",
    };
    const RW_NATIVE_LINUX: FsSupport = FsSupport {
        read: true,
        write: true,
        note: "Opened read-write by Linux.",
    };
    const RW_NATIVE_MAC: FsSupport = FsSupport {
        read: true,
        write: true,
        note: "Opened read-write by macOS.",
    };
    let read_only = |note: &'static str| FsSupport {
        read: true,
        write: false,
        note,
    };
    let unsupported = |note: &'static str| FsSupport {
        read: false,
        write: false,
        note,
    };
    match host {
        "windows" => match kind {
            Fat12 | Fat16 | Fat32 | Exfat | Ntfs | Refs => RW_NATIVE_WIN,
            Apfs => read_only("Read-only in Kestrel: APFS writing is only safe on macOS."),
            Hfs | HfsPlus => read_only("Read-only in Kestrel on Windows."),
            Ext2 | Ext3 | Ext4 => read_only(
                "Read-only in Kestrel for now; ext writing needs the optional helper (planned).",
            ),
            Iso9660 | Udf => read_only("Read-only image or optical filesystem."),
            Btrfs | Xfs | Swap | Lvm2 => unsupported("No safe filesystem driver on Windows."),
            Bitlocker | Luks => unsupported("Encrypted volume — unlock support is planned."),
            Unknown => unsupported("Unrecognized or unformatted volume — left untouched."),
        },
        "linux" => match kind {
            Fat12 | Fat16 | Fat32 | Exfat | Ntfs | Ext2 | Ext3 | Ext4 | Btrfs | Xfs | Swap => {
                RW_NATIVE_LINUX
            }
            Apfs => read_only("Read-only in Kestrel: APFS writing is only safe on macOS."),
            Hfs | HfsPlus => read_only(
                "Read-only in Kestrel; Linux can mount HFS+ read-write when its hfsplus module is available.",
            ),
            Refs => unsupported("No safe filesystem driver on Linux."),
            Iso9660 | Udf => read_only("Read-only image or optical filesystem."),
            Lvm2 => unsupported("LVM volumes need activation by Linux first."),
            Bitlocker | Luks => unsupported("Encrypted volume — unlock support is planned."),
            Unknown => unsupported("Unrecognized or unformatted volume — left untouched."),
        },
        "macos" => match kind {
            Apfs | Hfs | HfsPlus | Fat12 | Fat16 | Fat32 | Exfat => RW_NATIVE_MAC,
            Ntfs => read_only("Read-only on macOS without Kestrel's optional write helper."),
            Ext2 | Ext3 | Ext4 => read_only(
                "Read-only in Kestrel on macOS; ext writing needs the optional helper (planned).",
            ),
            Iso9660 | Udf => read_only("Read-only image or optical filesystem."),
            Btrfs | Xfs | Refs | Swap | Lvm2 => unsupported("No safe filesystem driver on macOS."),
            Bitlocker | Luks => unsupported("Encrypted volume — unlock support is planned."),
            Unknown => unsupported("Unrecognized or unformatted volume — left untouched."),
        },
        _ => match kind {
            Fat12 | Fat16 | Fat32 | Exfat | Ntfs | Apfs | Hfs | HfsPlus | Ext2 | Ext3 | Ext4
            | Iso9660 | Udf => read_only("Read-only: host platform not recognized."),
            _ => unsupported("No safe filesystem driver on this platform."),
        },
    }
}
