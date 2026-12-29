//! Phase 15.1 macOS volume discovery: native DiskArbitration + IOKit
//! enumeration (`DADiskCopyDescription` + `IOMedia` services) with a
//! `diskutil list/info -plist` fallback, plus an optional read-only raw scan
//! when the device node is readable (root or the read-only administrator scan
//! via `osascript`). Unmounted APFS/HFS+/foreign volumes are listed with
//! clear R/O or capability notes.

use crate::pure::{
    fs_from_macos_content, macos_type_label, parse_diskutil_info_plist, parse_diskutil_list_plist,
    shorten_detail, transport_from_bus_protocol, DiskutilDisk, DiskutilInfo, DiskutilPartition,
};
use crate::util::{macos_command, output_text, run_elevated_helper, spawn_elevated_helper};
// `DiskutilDisk`/`DiskutilInfo` are re-exported via `diskutil_entries` below.
use kestrel_core::KestrelError;
use kestrel_volume::{
    scan_with_identity, support_for, BlockDevice, FsDetection, FsKind, PartitionScheme,
    ScannedVolume, VolumeDevice, VolumeDeviceList, VolumeError, VolumeScan,
};
use std::fs::File;
#[cfg(unix)]
use std::io;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

fn fnv1a64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn stable_volume_id(disk: &str, partition: &DiskutilPartition, _index: usize) -> String {
    let identity = format!(
        "{disk}\u{1f}{}\u{1f}{}\u{1f}{}",
        partition.identifier,
        partition.uuid.as_deref().unwrap_or(""),
        partition.name
    );
    format!("vol-{:016x}", fnv1a64(&identity))
}

fn scheme_from_content(content: &str) -> PartitionScheme {
    let lower = content.to_ascii_lowercase();
    if lower.contains("guid_partition_scheme") {
        PartitionScheme::Gpt
    } else if lower.contains("fdisk_partition_scheme") {
        PartitionScheme::Mbr
    } else if lower.contains("apple_partition_scheme") {
        PartitionScheme::Apm
    } else {
        PartitionScheme::Whole
    }
}

fn run_diskutil_list() -> Result<String, String> {
    let diskutil = macos_command("diskutil", "/usr/sbin/diskutil");
    let output = Command::new(&diskutil)
        .args(["list", "-plist"])
        .output()
        .map_err(|error| format!("diskutil could not be started: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "diskutil list exited with {}: {}",
            output.status,
            shorten_detail(&String::from_utf8_lossy(&output.stderr), 300)
        ));
    }
    String::from_utf8(output.stdout)
        .map_err(|error| format!("diskutil output was not UTF-8: {error}"))
}

pub(crate) fn diskutil_info(identifier: &str) -> Option<DiskutilInfo> {
    run_diskutil_info(identifier)
}

fn run_diskutil_info(identifier: &str) -> Option<DiskutilInfo> {
    let diskutil = macos_command("diskutil", "/usr/sbin/diskutil");
    let output = Command::new(&diskutil)
        .args(["info", "-plist", identifier])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_diskutil_info_plist(&output_text(&output))
}

struct MacRawDevice {
    file: File,
    len: u64,
    writable: bool,
}

impl BlockDevice for MacRawDevice {
    fn len(&self) -> u64 {
        self.len
    }

    fn writable(&self) -> bool {
        self.writable
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            let end = offset
                .checked_add(buf.len() as u64)
                .ok_or_else(|| VolumeError::new("Read range overflow."))?;
            if end > self.len {
                return Err(VolumeError::new("Read past the end of the device."));
            }
            let mut done = 0usize;
            while done < buf.len() {
                let read = self
                    .file
                    .read_at(&mut buf[done..], offset + done as u64)
                    .map_err(|error| VolumeError::new(error.to_string()))?;
                if read == 0 {
                    return Err(VolumeError::new("Unexpected end of device."));
                }
                done += read;
            }
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let _ = (offset, buf);
            Err(VolumeError::new(
                "Raw macOS devices are only readable on macOS.",
            ))
        }
    }

    fn write_at(&self, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
        if !self.writable {
            return Err(VolumeError::new(
                "This volume is opened read-only; enable editing first.",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            let end = offset
                .checked_add(buf.len() as u64)
                .ok_or_else(|| VolumeError::new("Write range overflow."))?;
            if end > self.len {
                return Err(VolumeError::new("Write past the end of the device."));
            }
            let mut done = 0usize;
            while done < buf.len() {
                let written = self
                    .file
                    .write_at(&buf[done..], offset + done as u64)
                    .map_err(|error| VolumeError::new(error.to_string()))?;
                if written == 0 {
                    return Err(VolumeError::new("The device accepted no write bytes."));
                }
                done += written;
            }
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let _ = (offset, buf);
            Err(VolumeError::new(
                "Raw macOS devices are only writable on macOS.",
            ))
        }
    }

    fn flush(&self) -> Result<(), VolumeError> {
        self.file.sync_all().map_err(|error| {
            VolumeError::new(format!("The device cache could not be flushed: {error}"))
        })
    }
}

/// Only plain `/dev/disk*` and `/dev/rdisk*` block-device paths are accepted.
pub fn is_valid_raw_device_path(path: &str) -> bool {
    let Some(name) = path.strip_prefix("/dev/") else {
        return false;
    };
    let Some(rest) = name
        .strip_prefix("rdisk")
        .or_else(|| name.strip_prefix("disk"))
    else {
        return false;
    };
    !rest.is_empty()
        && rest.chars().all(|ch| ch.is_ascii_alphanumeric())
        && rest.chars().next().is_some_and(|ch| ch.is_ascii_digit())
}

fn open_raw_file(device: &str, writable: bool) -> Result<(File, u64), String> {
    if !is_valid_raw_device_path(device) {
        return Err("The raw device path is not a /dev/disk device.".into());
    }
    let canonical = std::fs::canonicalize(device)
        .map_err(|error| format!("The block device could not be resolved: {error}"))?;
    let canonical_text = canonical.to_string_lossy();
    if !canonical_text.starts_with("/dev/") || canonical_text.contains("..") {
        return Err("The block device path resolves outside /dev.".into());
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(writable)
        .open(&canonical)
        .map_err(|error| {
            format!(
                "The block device could not be opened: {error}. Administrator permission may be required."
            )
        })?;
    #[cfg(unix)]
    let len = {
        use std::io::Seek;
        let mut probe = file
            .try_clone()
            .map_err(|error| format!("The block device size could not be determined: {error}"))?;
        probe
            .seek(io::SeekFrom::End(0))
            .map_err(|error| format!("The block device size could not be determined: {error}"))?
    };
    #[cfg(not(unix))]
    let len = 0u64;
    Ok((file, len))
}

/// Opens a raw macOS block device for the privileged broker helper.
pub fn open_raw_device(device: &str, writable: bool) -> Result<Arc<dyn BlockDevice>, String> {
    let (file, len) = open_raw_file(device, writable)?;
    Ok(Arc::new(MacRawDevice {
        file,
        len,
        writable,
    }))
}

fn try_raw_scan(identifier: &str, serial: Option<&str>) -> Option<VolumeScan> {
    for candidate in [format!("/dev/r{identifier}"), format!("/dev/{identifier}")] {
        if let Ok((file, len)) = open_raw_file(&candidate, false) {
            if len == 0 {
                continue;
            }
            let device = MacRawDevice {
                file,
                len,
                writable: false,
            };
            return Some(scan_with_identity(&device, "macos", serial));
        }
    }
    None
}

fn fs_for_partition(part: &DiskutilPartition, info: Option<&DiskutilInfo>) -> FsDetection {
    let mut kind = fs_from_macos_content(&part.content);
    if kind == FsKind::Unknown {
        if let Some(filesystem) = info.and_then(|info| info.filesystem.as_deref()) {
            kind = FsKind::from_name(filesystem);
        }
    }
    let label = if !part.name.is_empty() {
        Some(part.name.clone())
    } else {
        info.and_then(|info| info.volume_name.clone())
    };
    FsDetection {
        kind,
        label,
        uuid: part
            .uuid
            .clone()
            .or_else(|| info.and_then(|info| info.volume_uuid.clone())),
        version: (!part.content.is_empty()).then(|| part.content.clone()),
        dirty: None,
        note: None,
    }
}

fn volume_from_partition(
    disk: &DiskutilDisk,
    part: &DiskutilPartition,
    index: usize,
    host: &str,
) -> ScannedVolume {
    let is_basic_data = part
        .content
        .to_ascii_lowercase()
        .contains("microsoft basic data")
        || part.content.to_ascii_lowercase().contains("linux");
    let info = if fs_from_macos_content(&part.content) == FsKind::Unknown || is_basic_data {
        run_diskutil_info(&part.identifier)
    } else {
        None
    };
    let fs = fs_for_partition(part, info.as_ref());
    let support = support_for(fs.kind, host);
    let mount_point = part
        .mount_point
        .clone()
        .or_else(|| info.as_ref().and_then(|value| value.mount_point.clone()));
    let read_only = part.read_only
        || info
            .as_ref()
            .and_then(|value| value.read_only)
            .unwrap_or(false);
    let mounted = mount_point
        .as_deref()
        .is_some_and(|value| !value.is_empty());
    let known = fs.kind != FsKind::Unknown;
    let mut note = support.note.to_string();
    if !known {
        note = "Filesystem type is not recognized from OS metadata; run the read-only administrator scan to inspect it.".to_string();
    } else if part.content.eq_ignore_ascii_case("Apple_APFS") {
        note =
            "APFS container partition — open the APFS volume entries for its individual volumes."
                .to_string();
    }
    if read_only {
        note = format!("{note} The volume is marked read-only.");
    }
    let size = if part.size > 0 {
        part.size
    } else {
        info.as_ref()
            .and_then(|value| value.total_size)
            .unwrap_or(0)
    };
    let name = if !part.name.is_empty() {
        part.name.clone()
    } else {
        format!("Partition {}", index + 1)
    };
    let type_label = if known {
        macos_type_label(fs.kind).to_string()
    } else if !part.content.is_empty() {
        part.content.clone()
    } else {
        "Partition".to_string()
    };
    ScannedVolume {
        index: index as u32 + 1,
        scheme: PartitionScheme::Whole,
        name,
        type_label,
        offset: 0,
        size,
        bootable: false,
        fs,
        read_supported: known && support.read,
        write_supported: known && support.write && !read_only,
        access_note: note,
        mount_point: mounted.then(|| mount_point.unwrap_or_default()),
        mounted,
        os_read_only: read_only,
        stable_id: stable_volume_id(&disk.identifier, part, index),
    }
}

fn apply_partition_mount_info(volume: &mut ScannedVolume, part: &DiskutilPartition) {
    if let Some(mount_point) = &part.mount_point {
        if !mount_point.is_empty() {
            volume.mounted = true;
            volume.mount_point = Some(mount_point.clone());
        }
    }
    if !part.name.is_empty() && (volume.name.starts_with("Partition ") || volume.name.is_empty()) {
        volume.name = part.name.clone();
    }
    volume.os_read_only = volume.os_read_only || part.read_only;
    if volume.os_read_only {
        volume.write_supported = false;
    }
}

fn device_from_disk(
    disk: &DiskutilDisk,
    meta: Option<&DiskutilInfo>,
    elevated: bool,
    allow_raw: bool,
) -> VolumeDevice {
    let serial = meta.and_then(|info| info.serial.clone());
    let mut warnings = Vec::new();
    let raw_scan = if allow_raw {
        try_raw_scan(&disk.identifier, serial.as_deref())
    } else {
        None
    };
    let (scheme, table_name, mut volumes, raw_access) = match raw_scan {
        Some(result) => {
            warnings.extend(result.warnings);
            let mut volumes = result.volumes;
            for (position, part) in disk.partitions.iter().enumerate() {
                let target = volumes
                    .iter()
                    .position(|volume| volume.index as usize == position + 1)
                    .or_else(|| (position < volumes.len()).then_some(position));
                if let Some(index) = target {
                    apply_partition_mount_info(&mut volumes[index], part);
                }
            }
            (result.scheme, result.table_name, volumes, true)
        }
        None => {
            let mut volumes: Vec<ScannedVolume> = disk
                .partitions
                .iter()
                .enumerate()
                .map(|(index, part)| volume_from_partition(disk, part, index, "macos"))
                .collect();
            if volumes.is_empty() && !disk.content.is_empty() {
                // Whole-disk filesystem without a partition list.
                let part = DiskutilPartition {
                    identifier: disk.identifier.clone(),
                    size: disk.size,
                    content: disk.content.clone(),
                    name: disk.media_name.clone().unwrap_or_default(),
                    mount_point: meta.and_then(|info| info.mount_point.clone()),
                    uuid: meta.and_then(|info| info.volume_uuid.clone()),
                    read_only: meta.and_then(|info| info.read_only).unwrap_or(false),
                };
                volumes.push(volume_from_partition(disk, &part, 0, "macos"));
            }
            if volumes.is_empty() && !elevated {
                warnings.push(
                    "This disk has no partitions macOS can describe; run the read-only administrator scan."
                        .to_string(),
                );
            }
            (
                scheme_from_content(&disk.content),
                if disk.content.is_empty() {
                    "Unparsed".to_string()
                } else {
                    disk.content.clone()
                },
                volumes,
                false,
            )
        }
    };
    volumes.sort_by_key(|volume| volume.index);
    let ejectable = meta
        .and_then(|info| info.ejectable)
        .or(disk.ejectable)
        .unwrap_or(false)
        || meta.and_then(|info| info.removable_media).unwrap_or(false);
    let internal = meta
        .and_then(|info| info.internal)
        .or(disk.internal)
        .unwrap_or(true);
    let transport = meta
        .and_then(|info| info.bus_protocol.as_deref())
        .map(transport_from_bus_protocol)
        .unwrap_or("unknown");
    let kind = if ejectable || transport == "usb" {
        "removable"
    } else {
        "fixed"
    };
    let size = if disk.size > 0 {
        disk.size
    } else {
        meta.and_then(|info| info.total_size)
            .unwrap_or_else(|| volumes.iter().map(|volume| volume.size).sum())
    };
    let name = meta
        .and_then(|info| info.media_name.clone())
        .or_else(|| disk.media_name.clone())
        .or_else(|| (!internal).then(|| disk.identifier.clone()))
        .unwrap_or_else(|| format!("Disk {}", disk.identifier));
    VolumeDevice {
        id: format!("physical:{}", disk.identifier),
        name: format!("{name} ({})", disk.identifier),
        kind: kind.to_string(),
        transport: transport.to_string(),
        size,
        scheme,
        table_name,
        volumes,
        warnings,
        raw_access,
        elevated,
        serial: serial.filter(|value| !value.trim().is_empty()),
    }
}

/// Shared discovery snapshot: native DiskArbitration/IOKit metadata first,
/// falling back to the `diskutil list/info` CLI when the frameworks return
/// nothing. Used by drive listing and the read-only Volume Hub.
pub(crate) fn diskutil_entries() -> (Vec<(DiskutilDisk, Option<DiskutilInfo>)>, Vec<String>) {
    if let Some(raw) = crate::disk_arb::enumerate() {
        if !raw.is_empty() {
            return (crate::disk_arb::entries_from_da(raw), Vec::new());
        }
    }
    diskutil_entries_cli()
}

fn diskutil_entries_cli() -> (Vec<(DiskutilDisk, Option<DiskutilInfo>)>, Vec<String>) {
    let mut warnings = Vec::new();
    let disks = match run_diskutil_list() {
        Ok(text) => match parse_diskutil_list_plist(&text) {
            Ok(disks) => disks,
            Err(error) => {
                warnings.push(error);
                Vec::new()
            }
        },
        Err(error) => {
            warnings.push(error);
            Vec::new()
        }
    };
    let entries = disks
        .into_iter()
        .map(|disk| {
            let meta = run_diskutil_info(&disk.identifier);
            (disk, meta)
        })
        .collect();
    (entries, warnings)
}

fn build_discovery(elevated: bool) -> VolumeDeviceList {
    let (entries, mut warnings) = diskutil_entries();
    let mut devices: Vec<VolumeDevice> = entries
        .iter()
        .map(|(disk, meta)| device_from_disk(disk, meta.as_ref(), elevated, true))
        .collect();
    devices.sort_by(|a, b| a.id.cmp(&b.id));
    let any_raw = devices.iter().any(|device| device.raw_access);
    let elevated_hint = if elevated {
        "Scanned read-only with administrator permission.".to_string()
    } else if any_raw {
        "Raw device metadata is readable; volumes are listed with read-only capability notes."
            .to_string()
    } else {
        "Run the read-only administrator scan (authorization prompt) to read raw partitions and hidden or unmounted filesystems."
            .to_string()
    };
    if !any_raw && warnings.is_empty() && !devices.is_empty() {
        warnings.push(
            "Without raw access only macOS diskutil metadata is shown; some filesystems may need the read-only administrator scan."
                .to_string(),
        );
    }
    VolumeDeviceList {
        devices,
        warnings,
        elevated,
        can_scan_elevated: true,
        elevated_hint,
        host_platform: "macos".to_string(),
    }
}

/// Normal discovery used by the Volume Hub.
pub fn discover_volumes() -> VolumeDeviceList {
    build_discovery(false)
}

/// Read-only administrator scan executed inside the helper process.
pub fn elevated_scan() -> VolumeDeviceList {
    build_discovery(true)
}

/// Launches the privileged read-only scan helper through macOS authorization.
pub fn launch_volume_scan_helper(exe: &Path, out_path: &Path) -> Result<(), KestrelError> {
    run_elevated_helper(
        exe,
        &[
            "--volume-scan-helper".to_string(),
            out_path.to_string_lossy().to_string(),
        ],
    )
}

/// Launches the on-demand privileged volume broker helper. Returns as soon as
/// the authorization prompt process is started; the helper exits when its
/// single broker session closes.
pub fn launch_volume_broker_helper(
    exe: &Path,
    endpoint: &str,
    token: &str,
) -> Result<(), KestrelError> {
    spawn_elevated_helper(
        exe,
        &[
            "--volume-broker-helper".to_string(),
            endpoint.to_string(),
            token.to_string(),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_raw_device_paths_strictly() {
        assert!(is_valid_raw_device_path("/dev/disk0"));
        assert!(is_valid_raw_device_path("/dev/rdisk3s1"));
        assert!(!is_valid_raw_device_path("/dev/../etc/passwd"));
        assert!(!is_valid_raw_device_path("/dev/disk0/../../etc/passwd"));
        assert!(!is_valid_raw_device_path("/tmp/disk.img"));
        assert!(!is_valid_raw_device_path(r"\\.\PhysicalDrive0"));
        assert!(!is_valid_raw_device_path("/dev/zero"));
        assert!(!is_valid_raw_device_path("/dev/disk"));
    }

    #[test]
    fn discovers_devices_without_panicking() {
        let list = discover_volumes();
        assert_eq!(list.host_platform, "macos");
    }
}
