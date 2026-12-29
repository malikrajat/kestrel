//! Volume scan orchestration: choose the partition table, build bounded
//! partition slices, detect filesystems and classify host capabilities.

use crate::block::{read_prefix, BlockDevice, FileDevice, SliceDevice, VolumeError};
use crate::detect::detect_filesystem;
use crate::partition::{
    detect_sector_size, has_gpt_header, parse_apm, parse_gpt, parse_mbr, DetectedTable,
    RawPartition,
};
use crate::types::{
    support_for, FsDetection, FsKind, PartitionScheme, ScannedVolume, VolumeImageScan, VolumeScan,
};
use std::path::Path;

/// Scans a block device for partitions/filesystems without mounting it.
/// Reads are bounded by `device.len()`; a malformed table degrades to clear
/// warnings instead of errors or panics.
pub fn scan(device: &dyn BlockDevice, host: &str) -> VolumeScan {
    scan_with_identity(device, host, None)
}

/// Same as [`scan`], with a device-level identity salt (Windows/Linux disk
/// serial or image fingerprint) folded into each volume's stable id.
pub fn scan_with_identity(
    device: &dyn BlockDevice,
    host: &str,
    device_serial: Option<&str>,
) -> VolumeScan {
    let len = device.len();
    if len < 512 {
        return VolumeScan {
            scheme: PartitionScheme::Whole,
            table_name: "Unknown".into(),
            sector_size: 0,
            volumes: Vec::new(),
            warnings: vec!["The device is too small to contain a filesystem.".into()],
        };
    }
    let sector_size = detect_sector_size(device);
    let mut warnings: Vec<String> = Vec::new();
    let mut table: Option<DetectedTable> = None;

    let gpt_expected = has_gpt_header(device, sector_size) || has_protective_mbr(device);
    if gpt_expected {
        match parse_gpt(device, sector_size) {
            Ok(parsed) => {
                if parsed.partitions.is_empty() {
                    warnings.extend(parsed.warnings.iter().cloned());
                } else {
                    table = Some(parsed);
                }
            }
            Err(error) => {
                warnings.push(format!(
                    "GPT partition table is invalid ({error}); falling back to MBR."
                ));
            }
        }
    }

    if table.is_none() {
        if let Some(parsed) = parse_apm(device) {
            if !parsed.partitions.is_empty() {
                table = Some(parsed);
            }
        }
    }

    if table.is_none() {
        match parse_mbr(device, sector_size) {
            Ok(parsed) => {
                if !parsed.partitions.is_empty() {
                    table = Some(parsed);
                } else {
                    warnings.extend(parsed.warnings.iter().cloned());
                }
            }
            Err(error) if !gpt_expected => warnings.push(format!("MBR partition table: {error}.")),
            Err(_) => {}
        }
    }

    if let Some(parsed) = table {
        warnings.extend(parsed.warnings.iter().cloned());
        let disk_id = parsed.disk_id.as_deref();
        let volumes = parsed
            .partitions
            .iter()
            .map(|raw| scan_partition(device, raw, host, device_serial, disk_id))
            .collect();
        return VolumeScan {
            scheme: parsed.scheme,
            table_name: parsed.table_name,
            sector_size,
            volumes,
            warnings,
        };
    }

    // No usable partition table: maybe the whole device is one filesystem
    // (superfloppy, ISO image, partitioned-image dump, etc.).
    let fs = detect_filesystem(device);
    if fs.kind != FsKind::Unknown {
        let name = fs.label.clone().unwrap_or_else(|| "Whole device".into());
        let volume = build_volume(
            &RawPartition {
                index: 0,
                scheme: PartitionScheme::Whole,
                name,
                type_label: "Whole-disk filesystem".into(),
                offset: 0,
                size: len,
                bootable: false,
                unique_id: None,
            },
            fs,
            host,
            device_serial,
            None,
        );
        return VolumeScan {
            scheme: PartitionScheme::Whole,
            table_name: "Whole device".into(),
            sector_size,
            volumes: vec![volume],
            warnings,
        };
    }

    warnings.push("No partition table or known filesystem was found.".into());
    VolumeScan {
        scheme: PartitionScheme::Whole,
        table_name: "None".into(),
        sector_size,
        volumes: Vec::new(),
        warnings,
    }
}

fn scan_partition(
    device: &dyn BlockDevice,
    raw: &RawPartition,
    host: &str,
    device_serial: Option<&str>,
    disk_id: Option<&str>,
) -> ScannedVolume {
    let fs = match SliceDevice::new(device, raw.offset, raw.size) {
        Ok(slice) => detect_filesystem(&slice),
        Err(_) => FsDetection::unknown(),
    };
    build_volume(raw, fs, host, device_serial, disk_id)
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Derives the opaque stable id from serial + partition GUID/signature +
/// filesystem UUID (with offset/size/index as a deterministic fallback for
/// tables/filesystems without UUIDs). Never contains a drive letter.
#[allow(clippy::too_many_arguments)]
pub(crate) fn derive_stable_id(
    serial: Option<&str>,
    disk_id: Option<&str>,
    partition_unique_id: Option<&str>,
    fs: &FsDetection,
    offset: u64,
    size: u64,
    index: u32,
) -> String {
    let mut identity = String::new();
    for part in [
        serial.unwrap_or(""),
        disk_id.unwrap_or(""),
        partition_unique_id.unwrap_or(""),
        fs.uuid.as_deref().unwrap_or(""),
        fs.kind.as_str(),
    ] {
        identity.push_str(part);
        identity.push('\u{1f}');
    }
    identity.push_str(&format!("{offset}:{size}:{index}"));
    format!("vol-{:016x}", fnv1a64(identity.as_bytes()))
}

fn build_volume(
    raw: &RawPartition,
    fs: FsDetection,
    host: &str,
    device_serial: Option<&str>,
    disk_id: Option<&str>,
) -> ScannedVolume {
    let mut support = support_for(fs.kind, host);
    let mut note = support.note.to_string();
    if fs.dirty == Some(true) && support.write {
        support.write = false;
        note = format!("{note} The volume is marked dirty — opened read-only until repaired.");
    }
    if fs.kind == FsKind::Unknown {
        support.read = false;
        support.write = false;
        note = "Unrecognized filesystem — left untouched.".into();
    }
    let stable_id = derive_stable_id(
        device_serial,
        disk_id,
        raw.unique_id.as_deref(),
        &fs,
        raw.offset,
        raw.size,
        raw.index,
    );
    ScannedVolume {
        index: raw.index,
        scheme: raw.scheme,
        name: raw.name.clone(),
        type_label: raw.type_label.clone(),
        offset: raw.offset,
        size: raw.size,
        bootable: raw.bootable,
        fs,
        read_supported: support.read,
        write_supported: support.write,
        access_note: note,
        mount_point: None,
        mounted: false,
        os_read_only: false,
        stable_id,
    }
}

fn has_protective_mbr(device: &dyn BlockDevice) -> bool {
    let Some(mbr) = read_prefix(device, 0, 512) else {
        return false;
    };
    if mbr.len() < 512 || mbr[510] != 0x55 || mbr[511] != 0xAA {
        return false;
    }
    mbr[446..510]
        .as_chunks::<16>()
        .0
        .iter()
        .any(|entry| entry[4] == 0xEE)
}

/// Convenience helper for platform fallbacks: builds a `ScannedVolume` for a
/// volume the OS has mounted (e.g. when raw partition access is unavailable).
#[allow(clippy::too_many_arguments)]
pub fn mounted_volume(
    name: &str,
    type_label: &str,
    mount_point: &str,
    size: u64,
    fs: FsDetection,
    os_read_only: bool,
    host: &str,
) -> ScannedVolume {
    let support = support_for(fs.kind, host);
    let write_supported = support.write && !os_read_only && fs.dirty != Some(true);
    let mut note = support.note.to_string();
    if os_read_only {
        note = format!("{note} The OS mounted this volume read-only.");
    }
    let read_supported = support.read || fs.kind != FsKind::Unknown;
    let stable_id = derive_stable_id(Some(mount_point), None, None, &fs, 0, size, 0);
    ScannedVolume {
        index: 0,
        scheme: PartitionScheme::Whole,
        name: name.to_string(),
        type_label: type_label.to_string(),
        offset: 0,
        size,
        bootable: false,
        fs,
        read_supported,
        write_supported,
        access_note: note,
        mount_point: Some(mount_point.to_string()),
        mounted: true,
        os_read_only,
        stable_id,
    }
}

/// Inspects a disk image file (`.img`, `.iso`, raw dump, ...) read-only with
/// the same partition/filesystem parsers used for physical devices.
pub fn scan_image(path: &Path, host: &str) -> Result<VolumeImageScan, VolumeError> {
    let file_name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());
    let device = FileDevice::open(path)?;
    let size = device.len();
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let salt = format!("image|{}|{size}", canonical.display());
    let result = scan_with_identity(&device, host, Some(&salt));
    Ok(VolumeImageScan {
        path: path.display().to_string(),
        file_name,
        size,
        scheme: result.scheme,
        table_name: result.table_name,
        sector_size: result.sector_size,
        volumes: result.volumes,
        warnings: result.warnings,
    })
}
