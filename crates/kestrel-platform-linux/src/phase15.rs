//! Phase 15.1 Linux volume discovery: `lsblk --json` metadata plus read-only
//! raw partition scanning when the device node is readable (root or an
//! administrator scan through `pkexec`). Unmounted foreign filesystems are
//! listed with clear R/O notes instead of being hidden.

use kestrel_core::KestrelError;
use kestrel_volume::{
    mounted_volume, scan, support_for, FileDevice, FsDetection, FsKind, PartitionScheme,
    ScannedVolume, VolumeDevice, VolumeDeviceList, VolumeScan,
};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;

const LSBLK_COLUMNS: &str =
    "NAME,PATH,SIZE,TYPE,FSTYPE,LABEL,PARTLABEL,PARTTYPE,MOUNTPOINT,RO,RM,MODEL,TRAN";

#[derive(Debug, Clone, PartialEq, Eq)]
struct LsblkPart {
    name: String,
    size: u64,
    fstype: String,
    label: String,
    partlabel: String,
    parttype: String,
    mountpoint: String,
    read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LsblkDisk {
    name: String,
    path: String,
    size: u64,
    model: String,
    transport: String,
    removable: bool,
    fstype: String,
    label: String,
    mountpoint: String,
    read_only: bool,
    children: Vec<LsblkPart>,
}

fn value_u64(value: &Value) -> u64 {
    value
        .as_u64()
        .or_else(|| value.as_str().and_then(|text| text.parse().ok()))
        .unwrap_or(0)
}

fn value_bool(value: &Value) -> bool {
    value.as_bool().unwrap_or_else(|| {
        matches!(
            value.as_str().map(str::trim),
            Some("1" | "true" | "True" | "TRUE")
        ) || value.as_u64() == Some(1)
    })
}

fn value_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.trim().to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn parse_partition(node: &Value) -> LsblkPart {
    LsblkPart {
        name: value_string(&node["name"]),
        size: value_u64(&node["size"]),
        fstype: value_string(&node["fstype"]),
        label: value_string(&node["label"]),
        partlabel: value_string(&node["partlabel"]),
        parttype: value_string(&node["parttype"]),
        mountpoint: value_string(&node["mountpoint"]),
        read_only: value_bool(&node["ro"]),
    }
}

fn parse_lsblk_json(text: &str) -> Result<Vec<LsblkDisk>, String> {
    let root: Value = serde_json::from_str(text).map_err(|error| error.to_string())?;
    let devices = root
        .get("blockdevices")
        .and_then(Value::as_array)
        .ok_or_else(|| "lsblk output has no blockdevices array".to_string())?;
    let mut out = Vec::new();
    for node in devices {
        let kind = value_string(&node["type"]);
        if kind != "disk" {
            continue;
        }
        let name = value_string(&node["name"]);
        if name.is_empty() || name.starts_with("loop") || name.starts_with("ram") {
            continue;
        }
        let path = {
            let listed = value_string(&node["path"]);
            if listed.is_empty() {
                format!("/dev/{name}")
            } else {
                listed
            }
        };
        let mut children = Vec::new();
        if let Some(parts) = node.get("children").and_then(Value::as_array) {
            for child in parts {
                if value_string(&child["type"]) == "part" {
                    children.push(parse_partition(child));
                }
            }
        }
        out.push(LsblkDisk {
            name,
            path,
            size: value_u64(&node["size"]),
            model: value_string(&node["model"]),
            transport: value_string(&node["tran"]),
            removable: value_bool(&node["rm"]),
            fstype: value_string(&node["fstype"]),
            label: value_string(&node["label"]),
            mountpoint: value_string(&node["mountpoint"]),
            read_only: value_bool(&node["ro"]),
            children,
        });
    }
    Ok(out)
}

/// Extracts the kernel partition number from names like `sda1`, `nvme0n1p2`,
/// `mmcblk0p3`. Falls back to `None` when no numeric suffix follows the disk.
fn partition_number(disk_name: &str, part_name: &str) -> Option<u32> {
    let suffix = part_name.strip_prefix(disk_name)?;
    let digits: String = suffix
        .trim_start_matches('p')
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() || digits.len() != suffix.trim_start_matches('p').len() {
        return None;
    }
    digits.parse().ok()
}

fn fs_from_lsblk(part: &LsblkPart) -> FsDetection {
    let kind = FsKind::from_name(&part.fstype);
    let label = if !part.label.is_empty() {
        Some(part.label.clone())
    } else if !part.partlabel.is_empty() {
        Some(part.partlabel.clone())
    } else {
        None
    };
    FsDetection {
        kind,
        label,
        version: (!part.fstype.is_empty()).then(|| part.fstype.clone()),
        ..FsDetection::unknown()
    }
}

fn type_label_for(part: &LsblkPart, kind: FsKind) -> String {
    if !part.partlabel.is_empty() && part.parttype.is_empty() {
        return part.partlabel.clone();
    }
    if kind != FsKind::Unknown {
        return kind.display_name().to_string();
    }
    if !part.parttype.is_empty() {
        return part.parttype.clone();
    }
    "Partition".to_string()
}

fn volume_from_lsblk_part(part: &LsblkPart, position: usize) -> ScannedVolume {
    let fs = fs_from_lsblk(part);
    let support = support_for(fs.kind, "linux");
    let mounted = !part.mountpoint.is_empty();
    let mut note = support.note.to_string();
    if part.fstype.is_empty() {
        note = "Filesystem details need the read-only administrator scan or mounting by Linux."
            .to_string();
    }
    if part.read_only {
        note = format!("{note} The partition is marked read-only.");
    }
    let read_supported = support.read && fs.kind != FsKind::Unknown;
    let write_supported = support.write && !part.read_only && fs.kind != FsKind::Unknown;
    ScannedVolume {
        index: position as u32 + 1,
        scheme: PartitionScheme::Whole,
        name: if !part.partlabel.is_empty() {
            part.partlabel.clone()
        } else if !part.label.is_empty() {
            part.label.clone()
        } else {
            format!("Partition {}", position + 1)
        },
        type_label: type_label_for(part, fs.kind),
        offset: 0,
        size: part.size,
        bootable: false,
        fs,
        read_supported,
        write_supported,
        access_note: note,
        mount_point: mounted.then(|| part.mountpoint.clone()),
        mounted,
        os_read_only: part.read_only,
    }
}

fn apply_lsblk_part(volume: &mut ScannedVolume, part: &LsblkPart) {
    if !part.mountpoint.is_empty() {
        volume.mounted = true;
        volume.mount_point = Some(part.mountpoint.clone());
    }
    volume.os_read_only = part.read_only;
    if volume.fs.kind == FsKind::Unknown && !part.fstype.is_empty() {
        let fs = fs_from_lsblk(part);
        volume.fs.kind = fs.kind;
        if volume.fs.label.is_none() {
            volume.fs.label = fs.label;
        }
        if volume.fs.version.is_none() {
            volume.fs.version = fs.version;
        }
    } else if volume.fs.label.is_none() && !part.label.is_empty() {
        volume.fs.label = Some(part.label.clone());
    }
    let support = support_for(volume.fs.kind, "linux");
    volume.read_supported = support.read && volume.fs.kind != FsKind::Unknown;
    volume.write_supported = support.write
        && !part.read_only
        && volume.fs.dirty != Some(true)
        && volume.fs.kind != FsKind::Unknown;
    volume.access_note = if part.read_only {
        format!("{} The partition is marked read-only.", support.note)
    } else {
        support.note.to_string()
    };
}

fn transport_for(disk: &LsblkDisk) -> &'static str {
    match disk.transport.to_ascii_lowercase().as_str() {
        "usb" => "usb",
        "nvme" => "nvme",
        "sata" | "ata" => "sata",
        "mmc" | "sd" => "sd",
        "virtio" | "scsi" => "virtual",
        _ => "unknown",
    }
}

fn device_from_disk(disk: &LsblkDisk, scan_result: Option<VolumeScan>) -> VolumeDevice {
    let mut warnings = Vec::new();
    let (scheme, table_name, mut volumes, raw_access) = match scan_result {
        Some(result) => {
            warnings.extend(result.warnings);
            let mut volumes = result.volumes;
            for (position, part) in disk.children.iter().enumerate() {
                let by_number = partition_number(&disk.name, &part.name);
                let target = volumes
                    .iter()
                    .position(|volume| by_number.is_some_and(|number| volume.index == number))
                    .or_else(|| (position < volumes.len()).then_some(position));
                if let Some(index) = target {
                    apply_lsblk_part(&mut volumes[index], part);
                }
            }
            (result.scheme, result.table_name, volumes, true)
        }
        None => {
            let mut volumes = Vec::new();
            if disk.children.is_empty() && !disk.fstype.is_empty() {
                let part = LsblkPart {
                    name: disk.name.clone(),
                    size: disk.size,
                    fstype: disk.fstype.clone(),
                    label: disk.label.clone(),
                    partlabel: String::new(),
                    parttype: String::new(),
                    mountpoint: disk.mountpoint.clone(),
                    read_only: disk.read_only,
                };
                let mut volume = mounted_volume(
                    if part.label.is_empty() {
                        "Whole device"
                    } else {
                        &part.label
                    },
                    &part.fstype,
                    &part.mountpoint,
                    part.size,
                    fs_from_lsblk(&part),
                    part.read_only,
                    "linux",
                );
                if part.mountpoint.is_empty() {
                    volume.mounted = false;
                    volume.mount_point = None;
                }
                volumes.push(volume);
            } else {
                for (position, part) in disk.children.iter().enumerate() {
                    volumes.push(volume_from_lsblk_part(part, position));
                }
            }
            if volumes.is_empty() {
                warnings.push(
                    "This disk has no partitions Linux can describe; try the read-only administrator scan."
                        .to_string(),
                );
            }
            (
                PartitionScheme::Whole,
                "Unparsed".to_string(),
                volumes,
                false,
            )
        }
    };
    // De-duplicate: keep stable ordering by partition index when present.
    volumes.sort_by_key(|volume| volume.index);
    let kind = if disk.removable || disk.transport.eq_ignore_ascii_case("usb") {
        "removable"
    } else {
        "fixed"
    };
    let size = if disk.size > 0 {
        disk.size
    } else {
        volumes.iter().map(|v| v.size).sum()
    };
    VolumeDevice {
        id: format!("physical:{}", disk.name),
        name: if disk.model.is_empty() {
            format!("Disk /dev/{}", disk.name)
        } else {
            format!("{} (/dev/{})", disk.model, disk.name)
        },
        kind: kind.to_string(),
        transport: transport_for(disk).to_string(),
        size,
        scheme,
        table_name,
        volumes,
        warnings,
        raw_access,
        elevated: false,
    }
}

fn try_raw_scan(path: &str) -> Option<VolumeScan> {
    let device = FileDevice::open(Path::new(path)).ok()?;
    Some(scan(&device, "linux"))
}

fn run_lsblk() -> Result<String, String> {
    let output = Command::new("lsblk")
        .args(["-J", "-b", "-o", LSBLK_COLUMNS])
        .output()
        .map_err(|error| format!("lsblk could not be started: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "lsblk exited with {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8(output.stdout).map_err(|error| format!("lsblk output was not UTF-8: {error}"))
}

fn sysfs_disks() -> Vec<String> {
    let mut names = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/class/block") else {
        return names;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("loop")
            || name.starts_with("ram")
            || name.starts_with("zram")
            || name.starts_with("fd")
            || name.starts_with("dm-")
            || name.starts_with("md")
        {
            continue;
        }
        let path = entry.path();
        // Partitions have a `partition` attribute; only whole disks here.
        if path.join("partition").exists() {
            continue;
        }
        names.push(name);
    }
    names.sort();
    names
}

fn sysfs_size(name: &str) -> u64 {
    std::fs::read_to_string(format!("/sys/class/block/{name}/size"))
        .ok()
        .and_then(|text| text.trim().parse::<u64>().ok())
        .map(|sectors| sectors.saturating_mul(512))
        .unwrap_or(0)
}

fn sysfs_fallback_devices() -> Vec<VolumeDevice> {
    let mut devices = Vec::new();
    for name in sysfs_disks() {
        let path = format!("/dev/{name}");
        let scan_result = try_raw_scan(&path);
        let size = sysfs_size(&name);
        let mut warnings = Vec::new();
        let (scheme, table_name, volumes, raw_access) = match scan_result {
            Some(result) => {
                warnings.extend(result.warnings);
                (result.scheme, result.table_name, result.volumes, true)
            }
            None => {
                warnings.push(format!(
                    "/dev/{name} could not be read without administrator permission."
                ));
                (
                    PartitionScheme::Whole,
                    "Unparsed".to_string(),
                    Vec::new(),
                    false,
                )
            }
        };
        let removable = std::fs::read_to_string(format!("/sys/class/block/{name}/removable"))
            .map(|text| text.trim() == "1")
            .unwrap_or(false);
        devices.push(VolumeDevice {
            id: format!("physical:{name}"),
            name: format!("Disk /dev/{name}"),
            kind: if removable { "removable" } else { "fixed" }.to_string(),
            transport: "unknown".to_string(),
            size,
            scheme,
            table_name,
            volumes,
            warnings,
            raw_access,
            elevated: false,
        });
    }
    devices
}

fn build_discovery(elevated: bool, allow_raw: bool) -> VolumeDeviceList {
    let mut warnings = Vec::new();
    let devices = match run_lsblk() {
        Ok(text) => match parse_lsblk_json(&text) {
            Ok(disks) => disks
                .iter()
                .map(|disk| {
                    let scan_result = if allow_raw {
                        try_raw_scan(&disk.path)
                    } else {
                        None
                    };
                    device_from_disk(disk, scan_result)
                })
                .collect(),
            Err(error) => {
                warnings.push(format!("lsblk output could not be parsed: {error}"));
                sysfs_fallback_devices()
            }
        },
        Err(error) => {
            warnings.push(format!("{error}; showing raw devices only."));
            sysfs_fallback_devices()
        }
    };
    let any_raw = devices.iter().any(|device| device.raw_access);
    let pkexec = which("pkexec");
    let can_scan_elevated = pkexec.is_some();
    let elevated_hint = if elevated {
        "Scanned read-only with administrator permission.".to_string()
    } else if !can_scan_elevated {
        "Install polkit (pkexec) to run the read-only administrator scan for hidden partitions."
            .to_string()
    } else if any_raw {
        "Some unmounted partitions may still need the read-only administrator scan.".to_string()
    } else {
        "Run the read-only administrator scan (pkexec) to read hidden partitions and Mac/Linux filesystems the desktop has not mounted."
            .to_string()
    };
    if !any_raw && warnings.is_empty() && !devices.is_empty() {
        warnings.push(
            "Without raw access only OS metadata is shown; some filesystems may appear as unknown until the read-only administrator scan (or mounting) is used."
                .to_string(),
        );
    }
    VolumeDeviceList {
        devices,
        warnings,
        elevated,
        can_scan_elevated,
        elevated_hint,
        host_platform: "linux".to_string(),
    }
}

fn which(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
}

/// Normal discovery used by the Volume Hub (raw scan when the device nodes
/// happen to be readable, otherwise lsblk/mount metadata).
pub fn discover_volumes() -> VolumeDeviceList {
    build_discovery(false, true)
}

/// Read-only root scan executed inside the helper process.
pub fn elevated_scan() -> VolumeDeviceList {
    build_discovery(true, true)
}

/// Launches the privileged read-only scan helper through `pkexec`.
pub fn launch_volume_scan_helper(exe: &Path, out_path: &Path) -> Result<(), KestrelError> {
    Command::new("pkexec")
        .arg(exe)
        .arg("--volume-scan-helper")
        .arg(out_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, Some(exe)).with_detail(
                "Could not start pkexec. Install polkit/pkexec or run Kestrel with the required permissions.",
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_devices_without_panicking() {
        let list = discover_volumes();
        assert_eq!(list.host_platform, "linux");
        for device in &list.devices {
            assert!(!device.id.is_empty());
            assert!(!device.kind.is_empty());
        }
    }

    #[test]
    fn parses_partition_numbers_for_common_device_names() {
        assert_eq!(partition_number("sda", "sda1"), Some(1));
        assert_eq!(partition_number("sda", "sda12"), Some(12));
        assert_eq!(partition_number("nvme0n1", "nvme0n1p2"), Some(2));
        assert_eq!(partition_number("mmcblk0", "mmcblk0p3"), Some(3));
        assert_eq!(partition_number("sda", "sdb1"), None);
        assert_eq!(partition_number("sda", "sda"), None);
    }

    #[test]
    fn builds_volumes_from_lsblk_without_raw_access() {
        let json = r#"{
          "blockdevices": [
            {
              "name": "sdb", "path": "/dev/sdb", "size": 15634432, "type": "disk",
              "fstype": null, "label": null, "mountpoint": null, "ro": false, "rm": true,
              "model": "USB Disk", "tran": "usb",
              "children": [
                {"name": "sdb1", "size": 1048576, "type": "part", "fstype": "vfat",
                 "label": "EFI", "partlabel": "EFI System", "parttype": "c12a7328-f81f-11d2-ba4b-00a0c93ec93b",
                 "mountpoint": null, "ro": false},
                {"name": "sdb2", "size": 14625856, "type": "part", "fstype": "apfs",
                 "label": null, "partlabel": "Mac Data", "parttype": "7c3457ef-0000-11aa-aa11-00306543ecac",
                 "mountpoint": null, "ro": false}
              ]
            },
            {
              "name": "sda", "path": "/dev/sda", "size": 536870912, "type": "disk",
              "fstype": null, "label": null, "mountpoint": null, "ro": false, "rm": false,
              "model": "Virtual Disk", "tran": null,
              "children": [
                {"name": "sda1", "size": 536870912, "type": "part", "fstype": "ext4",
                 "label": null, "partlabel": null, "parttype": null,
                 "mountpoint": "/", "ro": false}
              ]
            },
            {"name": "loop0", "type": "loop", "size": 1024}
          ]
        }"#;
        let disks = parse_lsblk_json(json).unwrap();
        assert_eq!(disks.len(), 2);
        let usb = device_from_disk(&disks[0], None);
        assert_eq!(usb.id, "physical:sdb");
        assert_eq!(usb.kind, "removable");
        assert_eq!(usb.transport, "usb");
        assert!(!usb.raw_access);
        assert_eq!(usb.volumes.len(), 2);
        assert_eq!(usb.volumes[0].fs.kind, FsKind::Fat32);
        assert_eq!(usb.volumes[0].name, "EFI System");
        assert_eq!(usb.volumes[0].type_label, "FAT32");
        assert!(usb.volumes[0].write_supported);
        assert_eq!(usb.volumes[1].fs.kind, FsKind::Apfs);
        assert!(usb.volumes[1].read_supported);
        assert!(!usb.volumes[1].write_supported);
        assert!(usb.volumes[1].access_note.contains("APFS"));
        assert!(!usb.volumes[1].mounted);

        let system = device_from_disk(&disks[1], None);
        assert_eq!(system.volumes.len(), 1);
        assert!(system.volumes[0].mounted);
        assert_eq!(system.volumes[0].mount_point.as_deref(), Some("/"));
        assert!(system.volumes[0].write_supported);
    }

    #[test]
    fn unknown_filesystem_is_not_claimed_readable_without_raw_scan() {
        let json = r#"{
          "blockdevices": [
            {"name": "sdc", "path": "/dev/sdc", "size": 8388608, "type": "disk",
             "fstype": null, "label": null, "mountpoint": null, "ro": false, "rm": true,
             "model": "Card Reader", "tran": "usb",
             "children": [
               {"name": "sdc1", "size": 8388608, "type": "part", "fstype": null,
                "label": null, "partlabel": null, "parttype": null,
                "mountpoint": null, "ro": false}
             ]}
          ]
        }"#;
        let disks = parse_lsblk_json(json).unwrap();
        let device = device_from_disk(&disks[0], None);
        let volume = &device.volumes[0];
        assert_eq!(volume.fs.kind, FsKind::Unknown);
        assert!(!volume.read_supported);
        assert!(!volume.write_supported);
        assert!(volume.access_note.contains("administrator scan"));
    }

    #[test]
    fn merged_raw_scan_keeps_apfs_read_only_and_attaches_mounts() {
        let json = r#"{
          "blockdevices": [
            {"name": "sdb", "path": "/dev/sdb", "size": 4194304, "type": "disk",
             "fstype": null, "label": null, "mountpoint": null, "ro": false, "rm": true,
             "model": "USB Stick", "tran": "usb",
             "children": [
               {"name": "sdb1", "size": 1048576, "type": "part", "fstype": "vfat",
                "label": "EFI", "partlabel": "EFI System", "parttype": null,
                "mountpoint": "/media/user/EFI", "ro": false},
               {"name": "sdb2", "size": 2097152, "type": "part", "fstype": "apfs",
                "label": null, "partlabel": "Mac Data", "parttype": null,
                "mountpoint": null, "ro": false}
             ]}
          ]
        }"#;
        let disks = parse_lsblk_json(json).unwrap();
        let raw = VolumeScan {
            scheme: PartitionScheme::Gpt,
            table_name: "GPT".to_string(),
            sector_size: 512,
            volumes: vec![
                ScannedVolume {
                    index: 1,
                    scheme: PartitionScheme::Gpt,
                    name: "EFI System".to_string(),
                    type_label: "EFI System".to_string(),
                    offset: 2048 * 512,
                    size: 1048576,
                    bootable: false,
                    fs: FsDetection {
                        kind: FsKind::Fat32,
                        label: None,
                        ..FsDetection::unknown()
                    },
                    read_supported: true,
                    write_supported: true,
                    access_note: String::new(),
                    mount_point: None,
                    mounted: false,
                    os_read_only: false,
                },
                ScannedVolume {
                    index: 2,
                    scheme: PartitionScheme::Gpt,
                    name: "Mac Data".to_string(),
                    type_label: "Apple APFS".to_string(),
                    offset: 4096 * 512,
                    size: 2097152,
                    bootable: false,
                    fs: FsDetection {
                        kind: FsKind::Apfs,
                        label: None,
                        version: Some("APFS container (4 KiB blocks)".to_string()),
                        ..FsDetection::unknown()
                    },
                    read_supported: true,
                    write_supported: false,
                    access_note: "Read-only in Kestrel".to_string(),
                    mount_point: None,
                    mounted: false,
                    os_read_only: false,
                },
            ],
            warnings: Vec::new(),
        };
        let device = device_from_disk(&disks[0], Some(raw));
        assert!(device.raw_access);
        assert_eq!(device.scheme, PartitionScheme::Gpt);
        assert_eq!(device.table_name, "GPT");
        assert_eq!(
            device.volumes[0].mount_point.as_deref(),
            Some("/media/user/EFI")
        );
        assert!(device.volumes[0].mounted);
        assert_eq!(device.volumes[1].fs.kind, FsKind::Apfs);
        assert!(device.volumes[1].read_supported);
        assert!(!device.volumes[1].write_supported);
    }
}
