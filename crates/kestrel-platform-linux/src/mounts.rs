//! Linux mounts, removable media and udisks2 bridge (Phase 9 item 9.15).
//!
//! Enumerates `/proc/self/mountinfo` (with octal unescaping) and enriches
//! entries with `lsblk --json` metadata when available. Mount/unmount/eject
//! delegate to `udisksctl` (polkit prompts are handled by the desktop) with a
//! clean typed error when udisks2 is missing.

use kestrel_core::{DriveInfo, KestrelError, MountInfo};
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::CString;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

const PSEUDO_FS: &[&str] = &[
    "proc",
    "sysfs",
    "devtmpfs",
    "devpts",
    "tmpfs",
    "cgroup",
    "cgroup2",
    "pstore",
    "securityfs",
    "debugfs",
    "tracefs",
    "configfs",
    "fusectl",
    "mqueue",
    "hugetlbfs",
    "binfmt_misc",
    "autofs",
    "rpc_pipefs",
    "nsfs",
    "ramfs",
    "efivarfs",
    "bpf",
    "fuse.gvfsd-fuse",
    "fuse.portal",
];

/// Unescapes mountinfo octal sequences (`\040`, `\011`, `\012`, `\134`).
pub fn unescape_mount_field(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() {
            let code = std::str::from_utf8(&bytes[i + 1..i + 4])
                .ok()
                .and_then(|s| u8::from_str_radix(s, 8).ok());
            if let Some(byte) = code {
                out.push(byte);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawMount {
    pub id: String,
    pub parent: String,
    pub mount_point: String,
    pub source: String,
    pub fs_type: String,
    pub options: String,
    pub super_options: String,
}

/// Parses `/proc/self/mountinfo` content into raw mount records.
pub fn parse_mountinfo(text: &str) -> Vec<RawMount> {
    let mut mounts = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let left_parts: Vec<&str> = left.split_whitespace().collect();
        let right_parts: Vec<&str> = right.split_whitespace().collect();
        if left_parts.len() < 6 || right_parts.len() < 2 {
            continue;
        }
        let mount_point = unescape_mount_field(left_parts[4]);
        let fs_type = right_parts[0].to_string();
        let source = unescape_mount_field(right_parts[1]);
        if PSEUDO_FS.contains(&fs_type.as_str()) && mount_point != "/" {
            continue;
        }
        if mount_point.starts_with("/snap/")
            || mount_point.starts_with("/proc/")
            || mount_point.starts_with("/sys/")
        {
            continue;
        }
        if !seen.insert(mount_point.clone()) {
            continue;
        }
        mounts.push(RawMount {
            id: left_parts[0].to_string(),
            parent: left_parts[1].to_string(),
            mount_point,
            source,
            fs_type,
            options: left_parts[5].to_string(),
            super_options: right_parts.get(2).copied().unwrap_or("").to_string(),
        });
    }
    mounts
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LsblkInfo {
    pub label: Option<String>,
    pub model: Option<String>,
    pub removable: bool,
    pub transport: String,
    pub fstype: Option<String>,
    pub rotational: Option<bool>,
}

fn parse_lsblk_device(device: &Value, map: &mut HashMap<String, LsblkInfo>) {
    let mountpoint = device.get("mountpoint").and_then(Value::as_str);
    if let Some(mountpoint) = mountpoint.filter(|m| !m.is_empty()) {
        let label = device
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);
        let model = device
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let removable = device
            .get("rm")
            .map(|v| v.as_bool().unwrap_or_else(|| v.as_u64().unwrap_or(0) != 0))
            .unwrap_or(false);
        let transport = device
            .get("tran")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let fstype = device
            .get("fstype")
            .and_then(Value::as_str)
            .map(str::to_string);
        let rotational = device
            .get("rota")
            .map(|v| v.as_bool().unwrap_or_else(|| v.as_u64().unwrap_or(0) != 0));
        map.insert(
            mountpoint.to_string(),
            LsblkInfo {
                label,
                model,
                removable,
                transport,
                fstype,
                rotational,
            },
        );
    }
    if let Some(children) = device.get("children").and_then(Value::as_array) {
        for child in children {
            parse_lsblk_device(child, map);
        }
    }
}

/// Parses `lsblk --json` output into a mountpoint → metadata map.
pub fn parse_lsblk_json(text: &str) -> HashMap<String, LsblkInfo> {
    let mut map = HashMap::new();
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return map;
    };
    if let Some(devices) = value.get("blockdevices").and_then(Value::as_array) {
        for device in devices {
            parse_lsblk_device(device, &mut map);
        }
    }
    map
}

fn statvfs_space(mount_point: &str) -> (Option<u64>, Option<u64>) {
    let Ok(c_path) = CString::new(mount_point.as_bytes()) else {
        return (None, None);
    };
    // SAFETY: zeroed statvfs is valid for libc::statvfs to fill; path is a
    // NUL-terminated C string that outlives the call.
    unsafe {
        let mut stat: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(c_path.as_ptr(), &mut stat) != 0 {
            return (None, None);
        }
        let block_size = if stat.f_frsize > 0 {
            stat.f_frsize
        } else {
            stat.f_bsize
        } as u64;
        let total = (stat.f_blocks as u64).saturating_mul(block_size);
        let free = (stat.f_bavail as u64).saturating_mul(block_size);
        (Some(total), Some(free))
    }
}

/// Combines mountinfo records with optional lsblk metadata into UI DTOs.
pub fn build_mounts(raw: &[RawMount], lsblk: &HashMap<String, LsblkInfo>) -> Vec<MountInfo> {
    let mut out = Vec::new();
    for mount in raw {
        let info = lsblk.get(&mount.mount_point);
        let (total, free) = statvfs_space(&mount.mount_point);
        let removable = info.map(|i| i.removable).unwrap_or(false)
            || mount.mount_point.starts_with("/media/")
            || mount.mount_point.starts_with("/run/media/")
            || mount.mount_point.starts_with("/mnt/");
        let optical = mount.fs_type == "iso9660" || mount.fs_type == "udf";
        let source = mount.source.strip_prefix("/dev/").unwrap_or(&mount.source);
        let label = info
            .and_then(|i| i.label.clone().or_else(|| i.model.clone()))
            .or_else(|| {
                if mount.mount_point == "/" {
                    return Some("File System".to_string());
                }
                let cleaned = source.rsplit('/').next().unwrap_or(source).to_string();
                (mount.source.starts_with("/dev/") && !cleaned.is_empty()).then_some(cleaned)
            })
            .unwrap_or_else(|| {
                Path::new(&mount.mount_point)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| mount.mount_point.clone())
            });
        let id = if mount.source.starts_with("/dev/") {
            mount.source.clone()
        } else {
            mount.mount_point.clone()
        };
        out.push(MountInfo {
            id,
            label,
            mount_point: mount.mount_point.clone(),
            device: mount.source.clone(),
            fs_type: mount.fs_type.clone(),
            total_bytes: total,
            free_bytes: free,
            removable,
            optical,
            transport: info.map(|i| i.transport.clone()).unwrap_or_default(),
            source: if info.is_some() {
                "udisks2".to_string()
            } else {
                "mountinfo".to_string()
            },
        });
    }
    out
}

pub fn lsblk_json_command() -> Vec<String> {
    vec![
        "-J".into(),
        "-b".into(),
        "-o".into(),
        "NAME,LABEL,FSTYPE,MOUNTPOINT,RM,HOTPLUG,MODEL,TRAN,ROTA".into(),
    ]
}

fn is_network_fs(fs_type: &str, source: &str) -> bool {
    matches!(
        fs_type,
        "cifs" | "smb3" | "smbfs" | "nfs" | "nfs4" | "fuse.sshfs" | "9p" | "afs" | "ceph"
    ) || source.starts_with("//")
}

fn format_capacity(total: Option<u64>, free: Option<u64>) -> Option<String> {
    let total = total?;
    let free = free.unwrap_or(0).min(total);
    if total == 0 {
        return None;
    }
    Some(format!(
        "{} free of {}",
        human_bytes(free),
        human_bytes(total)
    ))
}

fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut index = 0usize;
    while value >= 1024.0 && index < UNITS.len() - 1 {
        value /= 1024.0;
        index += 1;
    }
    if index == 0 {
        format!("{bytes} B")
    } else if value >= 100.0 {
        format!("{value:.0} {}", UNITS[index])
    } else {
        format!("{value:.1} {}", UNITS[index])
    }
}

fn media_type_for(kind: &str, rotational: Option<bool>, transport: &str) -> String {
    match kind {
        "network" => "network".to_string(),
        "optical" => "optical".to_string(),
        "removable" => "removable".to_string(),
        _ => match rotational {
            Some(true) => "hdd".to_string(),
            Some(false) => "ssd".to_string(),
            None => {
                if transport.eq_ignore_ascii_case("nvme") {
                    "ssd".to_string()
                } else if transport.eq_ignore_ascii_case("usb") {
                    "removable".to_string()
                } else {
                    "unknown".to_string()
                }
            }
        },
    }
}

/// Builds normalized drive cards from parsed mountinfo + lsblk metadata.
pub fn drives_from_mounts(raw: &[RawMount], lsblk: &HashMap<String, LsblkInfo>) -> Vec<DriveInfo> {
    let mut out = Vec::new();
    for mount in raw {
        let info = lsblk.get(&mount.mount_point);
        let (total, free) = statvfs_space(&mount.mount_point);
        let transport = info.map(|i| i.transport.clone()).unwrap_or_default();
        let fs_type = mount.fs_type.clone();
        let optical = fs_type == "iso9660" || fs_type == "udf";
        let network = is_network_fs(&fs_type, &mount.source);
        let removable = !network
            && (info.map(|i| i.removable).unwrap_or(false)
                || mount.mount_point.starts_with("/media/")
                || mount.mount_point.starts_with("/run/media/")
                || (mount.mount_point.starts_with("/mnt/") && !optical));
        let is_root = mount.mount_point == "/";
        let kind = if is_root {
            "root"
        } else if optical {
            "optical"
        } else if network {
            "network"
        } else if removable {
            "removable"
        } else {
            "fixed"
        };
        let media_type = if is_root {
            info.and_then(|i| i.rotational)
                .map(|rot| if rot { "hdd" } else { "ssd" })
                .or_else(|| {
                    if transport.eq_ignore_ascii_case("nvme") {
                        Some("ssd")
                    } else {
                        None
                    }
                })
                .unwrap_or("ssd")
                .to_string()
        } else {
            media_type_for(kind, info.and_then(|i| i.rotational), &transport)
        };
        let source = mount.source.strip_prefix("/dev/").unwrap_or(&mount.source);
        let name = info
            .and_then(|i| i.label.clone().or_else(|| i.model.clone()))
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| {
                if is_root {
                    return "File System".to_string();
                }
                if network {
                    return mount
                        .mount_point
                        .rsplit('/')
                        .next()
                        .filter(|part| !part.is_empty())
                        .unwrap_or("Network")
                        .to_string();
                }
                let cleaned = source.rsplit('/').next().unwrap_or(source).to_string();
                if !cleaned.is_empty() {
                    cleaned
                } else {
                    Path::new(&mount.mount_point)
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| mount.mount_point.clone())
                }
            });
        let label = name.clone();
        let id = if mount.source.starts_with("/dev/") {
            mount.source.clone()
        } else {
            mount.mount_point.clone()
        };
        let read_only = mount.options.split(',').any(|opt| opt == "ro")
            || mount.source.starts_with("/dev/loop");
        let ejectable = removable || optical;
        let detail = format_capacity(total, free).or_else(|| {
            if optical {
                Some("No media".to_string())
            } else {
                Some(format!("{} filesystem", fs_type))
            }
        });
        out.push(DriveInfo {
            id,
            label,
            name,
            mount_point: mount.mount_point.clone(),
            mount_label: mount.mount_point.clone(),
            fs_type,
            kind: kind.to_string(),
            media_type,
            device: mount.source.clone(),
            total_bytes: total,
            free_bytes: free,
            read_only,
            removable,
            optical,
            network,
            ejectable,
            can_unmount: ejectable || network,
            can_mount: false,
            mount_state: "mounted".to_string(),
            source: if info.is_some() {
                "lsblk".to_string()
            } else {
                "mountinfo".to_string()
            },
            detail,
        });
    }
    out
}

fn lsblk_bool(value: Option<&Value>) -> bool {
    value
        .map(|v| v.as_bool().unwrap_or_else(|| v.as_u64().unwrap_or(0) != 0))
        .unwrap_or(false)
}

fn collect_unmounted_devices(device: &Value, inherited_rm: bool, out: &mut Vec<DriveInfo>) {
    let children = device
        .get("children")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let is_removable =
        inherited_rm || lsblk_bool(device.get("rm")) || lsblk_bool(device.get("hotplug"));
    if !children.is_empty() {
        for child in children {
            collect_unmounted_devices(child, is_removable, out);
        }
        return;
    }
    let name = device
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let dev_type = device
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let fstype = device
        .get("fstype")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let mountpoint = device
        .get("mountpoint")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if name.is_empty() || !mountpoint.is_empty() {
        return;
    }
    if name.starts_with("loop")
        || name.starts_with("zram")
        || name.starts_with("ram")
        || name.starts_with("sr")
        || !matches!(dev_type, "part" | "disk" | "crypt")
    {
        return;
    }
    let optical = matches!(fstype, "iso9660" | "udf");
    if !is_removable && !optical {
        return;
    }
    let label = device
        .get("label")
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty())
        .or_else(|| {
            device
                .get("model")
                .and_then(Value::as_str)
                .filter(|v| !v.trim().is_empty())
        })
        .unwrap_or(name)
        .to_string();
    let kind = if optical { "optical" } else { "removable" };
    let device_path = format!("/dev/{name}");
    out.push(DriveInfo {
        id: device_path.clone(),
        label: label.clone(),
        name: label,
        mount_point: String::new(),
        mount_label: device_path.clone(),
        fs_type: fstype.to_string(),
        kind: kind.to_string(),
        media_type: if optical { "optical" } else { "removable" }.to_string(),
        device: device_path,
        total_bytes: None,
        free_bytes: None,
        read_only: false,
        removable: !optical,
        optical,
        network: false,
        ejectable: false,
        can_unmount: false,
        can_mount: !fstype.is_empty() || is_removable,
        mount_state: "unmounted".to_string(),
        source: "lsblk".to_string(),
        detail: Some("Not mounted".to_string()),
    });
}

fn parse_lsblk_drives(text: &str) -> Vec<DriveInfo> {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(devices) = value.get("blockdevices").and_then(Value::as_array) {
        for device in devices {
            collect_unmounted_devices(device, false, &mut out);
        }
    }
    out
}

/// Lists mounted drives and unmounted removable devices with capacity/type.
pub fn list_drives() -> Vec<DriveInfo> {
    let Ok(text) = fs::read_to_string("/proc/self/mountinfo") else {
        return Vec::new();
    };
    let raw = parse_mountinfo(&text);
    let lsblk_output = crate::xdg::which("lsblk")
        .and_then(|lsblk| {
            Command::new(lsblk)
                .args(lsblk_json_command())
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .ok()
        })
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).to_string());
    let lsblk = lsblk_output
        .as_deref()
        .map(parse_lsblk_json)
        .unwrap_or_default();
    let mut drives = drives_from_mounts(&raw, &lsblk);
    if let Some(text) = lsblk_output.as_deref() {
        for unmounted in parse_lsblk_drives(text) {
            if !drives.iter().any(|drive| drive.id == unmounted.id) {
                drives.push(unmounted);
            }
        }
    }
    drives.sort_by(|a, b| {
        let rank = |d: &DriveInfo| {
            if d.mount_point == "/" && d.is_mounted() {
                0
            } else if d.is_mounted() && d.removable {
                1
            } else if d.is_mounted() {
                2
            } else {
                3
            }
        };
        rank(a)
            .cmp(&rank(b))
            .then_with(|| a.mount_point.cmp(&b.mount_point))
            .then_with(|| a.label.to_lowercase().cmp(&b.label.to_lowercase()))
    });
    drives
}

/// Lists mounted filesystems enriched with lsblk metadata.
pub fn list_mounts() -> Vec<MountInfo> {
    let Ok(text) = fs::read_to_string("/proc/self/mountinfo") else {
        return Vec::new();
    };
    let raw = parse_mountinfo(&text);
    let lsblk = crate::xdg::which("lsblk")
        .and_then(|lsblk| {
            Command::new(lsblk)
                .args(lsblk_json_command())
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .ok()
        })
        .filter(|output| output.status.success())
        .map(|output| parse_lsblk_json(&String::from_utf8_lossy(&output.stdout)))
        .unwrap_or_default();
    let mut mounts = build_mounts(&raw, &lsblk);
    mounts.sort_by(|a, b| {
        let rank = |m: &MountInfo| {
            if m.mount_point == "/" {
                0
            } else if m.removable {
                1
            } else {
                2
            }
        };
        rank(a)
            .cmp(&rank(b))
            .then_with(|| a.mount_point.cmp(&b.mount_point))
    });
    mounts
}

pub fn udisksctl_mount_args(device: &str) -> Vec<String> {
    vec!["mount".into(), "-b".into(), device.into()]
}

pub fn udisksctl_unmount_args(device: &str) -> Vec<String> {
    vec!["unmount".into(), "-b".into(), device.into()]
}

pub fn udisksctl_eject_args(device: &str) -> Vec<String> {
    vec!["power-off".into(), "-b".into(), device.into()]
}

fn resolve_device(target: &str) -> String {
    if target.starts_with("/dev/") {
        return target.to_string();
    }
    // Resolve a mount point/id back to its backing device.
    list_mounts()
        .into_iter()
        .find(|mount| mount.id == target || mount.mount_point == target)
        .map(|mount| {
            if mount.device.starts_with("/dev/") {
                mount.device
            } else {
                mount.id
            }
        })
        .filter(|device| device.starts_with("/dev/"))
        .unwrap_or_else(|| target.to_string())
}

fn run_udisks(args: Vec<String>, action: &str, target: &str) -> Result<(), KestrelError> {
    let Some(udisksctl) = crate::xdg::which("udisksctl") else {
        return Err(KestrelError::unsupported(format!(
            "Cannot {action} volume: udisks2 (udisksctl) is not installed. Install udisks2, or use your desktop's disk utility."
        ))
        .with_location(target.to_string()));
    };
    let output = Command::new(&udisksctl)
        .args(&args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&udisksctl)))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        let code = if detail.to_ascii_lowercase().contains("not authorized")
            || detail.to_ascii_lowercase().contains("authentication")
        {
            KestrelError::access_denied(format!(
                "Could not {action} the volume (authorization was denied or cancelled)."
            ))
        } else if detail.to_ascii_lowercase().contains("not mounted")
            || detail.to_ascii_lowercase().contains("no such")
        {
            KestrelError::not_found(format!("Could not {action} the volume."))
        } else {
            KestrelError::internal(format!("udisksctl could not {action} the volume."))
        };
        Err(code.with_detail(detail).with_location(target.to_string()))
    }
}

pub fn mount_volume(target: &str) -> Result<(), KestrelError> {
    let device = resolve_device(target);
    if !device.starts_with("/dev/") {
        return Err(KestrelError::invalid_input(
            "Select a block device (for example /dev/sdb1) to mount.",
        ));
    }
    run_udisks(udisksctl_mount_args(&device), "mount", &device)
}

pub fn unmount_volume(target: &str) -> Result<(), KestrelError> {
    let device = resolve_device(target);
    if !device.starts_with("/dev/") {
        return Err(KestrelError::invalid_input(
            "Select a mounted block device to unmount.",
        ));
    }
    run_udisks(udisksctl_unmount_args(&device), "unmount", &device)
}

pub fn eject_volume(target: &str) -> Result<(), KestrelError> {
    let device = resolve_device(target);
    if !device.starts_with("/dev/") {
        return Err(KestrelError::invalid_input(
            "Select an optical or removable block device to eject.",
        ));
    }
    run_udisks(udisksctl_eject_args(&device), "eject", &device)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"22 1 0:21 / / rw,relatime shared:1 - ext4 /dev/sda2 rw
23 22 0:22 / /proc rw,nosuid - proc proc rw
24 22 0:23 / /sys rw,nosuid - sysfs sysfs rw
25 22 0:24 / /dev rw - devtmpfs devtmpfs rw
30 22 8:1 / /media/user/USB\040Drive rw,nosuid,nodev - exfat /dev/sdb1 rw
31 22 259:1 / /boot/efi rw - vfat /dev/sda1 rw
32 22 7:0 / /snap/core/123 ro - squashfs /dev/loop0 ro
33 22 0:40 / /run/user/1000/doc rw - fuse.portal portal rw
"#;

    #[test]
    fn unescapes_mountinfo_octal_sequences() {
        assert_eq!(
            unescape_mount_field("/media/a\\040b\\011c\\134d"),
            "/media/a b\tc\\d"
        );
        assert_eq!(unescape_mount_field("plain"), "plain");
    }

    #[test]
    fn parses_and_filters_mountinfo() {
        let raw = parse_mountinfo(SAMPLE);
        let points: Vec<&str> = raw.iter().map(|m| m.mount_point.as_str()).collect();
        assert!(points.contains(&"/"));
        assert!(points.contains(&"/media/user/USB Drive"));
        assert!(points.contains(&"/boot/efi"));
        assert!(!points.contains(&"/proc"));
        assert!(!points.contains(&"/sys"));
        assert!(!points.contains(&"/dev"));
        assert!(!points.iter().any(|p| p.starts_with("/snap/")));
        assert!(!points.contains(&"/run/user/1000/doc"));
        let usb = raw.iter().find(|m| m.mount_point.contains("USB")).unwrap();
        assert_eq!(usb.source, "/dev/sdb1");
        assert_eq!(usb.fs_type, "exfat");
    }

    #[test]
    fn parses_lsblk_json_and_merges_mounts() {
        let json = r#"{
          "blockdevices": [
            {"name":"sdb","rm":true,"tran":"usb","model":"USB Stick","children":[
              {"name":"sdb1","label":"USB Drive","fstype":"exfat","mountpoint":"/media/user/USB Drive","rm":true,"tran":"usb","model":"USB Stick"}
            ]},
            {"name":"sr0","fstype":"iso9660","mountpoint":"/mnt/cdrom","rm":true,"tran":"sata","label":null}
          ]
        }"#;
        let lsblk = parse_lsblk_json(json);
        assert_eq!(
            lsblk.get("/media/user/USB Drive").unwrap().label.as_deref(),
            Some("USB Drive")
        );
        assert!(lsblk.get("/media/user/USB Drive").unwrap().removable);
        assert_eq!(lsblk.get("/mnt/cdrom").unwrap().transport, "sata");
        let raw = parse_mountinfo(SAMPLE);
        let mounts = build_mounts(&raw, &lsblk);
        let usb = mounts
            .iter()
            .find(|m| m.mount_point.contains("USB"))
            .unwrap();
        assert_eq!(usb.label, "USB Drive");
        assert!(usb.removable);
        assert_eq!(usb.transport, "usb");
        assert_eq!(usb.source, "udisks2");
        assert_eq!(usb.id, "/dev/sdb1");
        let root = mounts.iter().find(|m| m.mount_point == "/").unwrap();
        assert_eq!(root.label, "File System");
        assert!(!root.removable);
        let cd = build_mounts(
            &[RawMount {
                id: "34".into(),
                parent: "22".into(),
                mount_point: "/mnt/cdrom".into(),
                source: "/dev/sr0".into(),
                fs_type: "iso9660".into(),
                options: "ro".into(),
                super_options: "ro".into(),
            }],
            &lsblk,
        );
        assert!(cd[0].optical);
    }

    #[test]
    fn builds_udisksctl_argument_arrays() {
        assert_eq!(
            udisksctl_mount_args("/dev/sdb1"),
            vec!["mount", "-b", "/dev/sdb1"]
        );
        assert_eq!(
            udisksctl_unmount_args("/dev/sdb1"),
            vec!["unmount", "-b", "/dev/sdb1"]
        );
        assert_eq!(
            udisksctl_eject_args("/dev/sr0"),
            vec!["power-off", "-b", "/dev/sr0"]
        );
        assert!(lsblk_json_command()
            .iter()
            .any(|arg| arg.contains("MOUNTPOINT")));
    }
}
