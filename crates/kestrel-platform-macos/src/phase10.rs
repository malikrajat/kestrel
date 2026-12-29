//! macOS Phase 10 integration: drives (diskutil + mount + statvfs), Disk
//! Utility delegation, disk image mounting (`hdiutil`), SMB/AFP/NFS network
//! connections through Finder's `mount volume`, Bonjour discovery and cloud
//! sync root detection (iCloud Drive, Library/CloudStorage, Dropbox, ...).

use crate::mac_impl::statvfs_bytes;
use crate::pure::{
    applescript_escape, fs_from_macos_content, is_cloud_placeholder_name, macos_type_label,
    normalize_network_uri, parse_dns_sd_output, parse_mount_output, shell_single_quote,
    shorten_detail, volume_candidates_for_uri, MacMount,
};
use crate::util::{osascript_stdin, output_error_text, output_text, run_admin_shell, which};
use kestrel_core::phase10::{
    cloud_root_for_path, cloud_root_id, dedupe_cloud_roots, parse_dropbox_info_json,
    parse_nextcloud_config, CloudFileStatus, CloudRoot, DriveInfo, DriveToolInfo,
    NetworkConnection, NetworkConnectionRequest, NetworkDiscovery, NetworkResource,
};
use kestrel_core::KestrelError;
use kestrel_volume::FsKind;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const KEYCHAIN_SERVICE: &str = "app.kestrel.desktop.network";

fn diskutil_bin() -> PathBuf {
    crate::util::macos_command("diskutil", "/usr/sbin/diskutil")
}

fn run_diskutil(args: &[&str]) -> Result<String, KestrelError> {
    let diskutil = diskutil_bin();
    let output = Command::new(&diskutil)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&diskutil)))?;
    if output.status.success() {
        return Ok(output_text(&output));
    }
    let detail = shorten_detail(&output_error_text(&output), 400);
    let lower = detail.to_ascii_lowercase();
    if lower.contains("not permitted")
        || lower.contains("permission")
        || lower.contains("not authorized")
        || lower.contains("authentication")
    {
        Err(KestrelError::access_denied("macOS refused the disk operation.").with_detail(detail))
    } else if lower.contains("could not find")
        || lower.contains("not found")
        || lower.contains("no such")
    {
        Err(KestrelError::not_found("The volume could not be found.").with_detail(detail))
    } else {
        Err(KestrelError::internal("The disk operation failed.").with_detail(detail))
    }
}

fn mount_snapshot() -> HashMap<String, MacMount> {
    let mount_bin = crate::util::macos_command("mount", "/sbin/mount");
    let Ok(output) = Command::new(&mount_bin).stdin(Stdio::null()).output() else {
        return HashMap::new();
    };
    parse_mount_output(&output_text(&output))
        .into_iter()
        .map(|mount| (mount.mount_point.clone(), mount))
        .collect()
}

fn partition_diskutil_info(identifier: &str, needed: bool) -> Option<crate::pure::DiskutilInfo> {
    if !needed {
        return None;
    }
    let diskutil = diskutil_bin();
    let output = Command::new(&diskutil)
        .args(["info", "-plist", identifier])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    crate::pure::parse_diskutil_info_plist(&output_text(&output))
}

fn is_mountable_kind(kind: FsKind) -> bool {
    matches!(
        kind,
        FsKind::Apfs
            | FsKind::Hfs
            | FsKind::HfsPlus
            | FsKind::Fat12
            | FsKind::Fat16
            | FsKind::Fat32
            | FsKind::Exfat
            | FsKind::Ntfs
            | FsKind::Iso9660
            | FsKind::Udf
    )
}

fn drive_from_mount(mount: &MacMount, label: Option<String>) -> DriveInfo {
    let (total, free) = statvfs_bytes(Path::new(&mount.mount_point)).unwrap_or((0, 0));
    let name = label.unwrap_or_else(|| {
        Path::new(&mount.mount_point)
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| mount.mount_point.clone())
    });
    let lower_fs = mount.fs_type.to_ascii_lowercase();
    let network = matches!(lower_fs.as_str(), "smbfs" | "afpfs" | "nfs" | "webdav");
    let root = mount.mount_point == "/";
    let kind = if root {
        "root"
    } else if network {
        "network"
    } else if lower_fs == "cd9660" || lower_fs == "udf" {
        "optical"
    } else {
        "fixed"
    };
    let can_unmount = !root && !mount.mount_point.starts_with("/System/Volumes");
    DriveInfo {
        id: mount.device.clone(),
        label: name.clone(),
        name,
        mount_point: mount.mount_point.clone(),
        mount_label: mount.mount_point.clone(),
        fs_type: mount.fs_type.clone(),
        kind: kind.to_string(),
        media_type: if root {
            "root"
        } else if network {
            "network"
        } else {
            "fixed"
        }
        .to_string(),
        device: mount.device.clone(),
        total_bytes: (total > 0).then_some(total),
        free_bytes: (total > 0).then_some(free),
        read_only: mount.read_only,
        removable: false,
        optical: lower_fs == "cd9660" || lower_fs == "udf",
        network,
        ejectable: false,
        can_unmount,
        can_mount: false,
        mount_state: "mounted".to_string(),
        source: "mount".to_string(),
        detail: None,
    }
}

pub fn list_drives_impl() -> Vec<DriveInfo> {
    let mounts = mount_snapshot();
    let (entries, _warnings) = crate::phase15::diskutil_entries();
    let mut drives: Vec<DriveInfo> = Vec::new();
    let mut seen_mounts: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut seen_identifiers: std::collections::HashSet<String> = std::collections::HashSet::new();

    for (disk, disk_info) in &entries {
        let disk_removable = disk_info
            .as_ref()
            .and_then(|info| info.ejectable.or(info.removable_media))
            .or(disk.ejectable)
            .unwrap_or(false);
        let bus = disk_info
            .as_ref()
            .and_then(|info| info.bus_protocol.as_deref())
            .unwrap_or("")
            .to_ascii_lowercase();
        let removable = disk_removable || bus.contains("usb");
        let optical = disk.content.to_ascii_lowercase().contains("cd")
            || disk.content.to_ascii_lowercase().contains("dvd");
        let parts: Vec<&crate::pure::DiskutilPartition> = disk.partitions.iter().collect();
        if parts.is_empty() {
            continue;
        }
        for (position, part) in parts.into_iter().enumerate() {
            if !seen_identifiers.insert(part.identifier.clone()) {
                continue;
            }
            let content_lower = part.content.to_ascii_lowercase();
            let is_container_partition = content_lower == "apple_apfs"
                || content_lower == "apple_apfs_recovery"
                || content_lower.contains("partition_scheme");
            let mut kind_fs = fs_from_macos_content(&part.content);
            let mut info = None;
            if kind_fs == FsKind::Unknown || content_lower.contains("microsoft basic data") {
                info = partition_diskutil_info(&part.identifier, true);
                if let Some(filesystem) =
                    info.as_ref().and_then(|value| value.filesystem.as_deref())
                {
                    kind_fs = FsKind::from_name(filesystem);
                }
            }
            let device_node = format!("/dev/{}", part.identifier);
            let mounted_by_device = mounts
                .values()
                .find(|mount| mount_device_matches(&mount.device, &device_node));
            let mount_point = part
                .mount_point
                .clone()
                .or_else(|| info.as_ref().and_then(|value| value.mount_point.clone()))
                .or_else(|| mounted_by_device.map(|mount| mount.mount_point.clone()))
                .filter(|value| !value.is_empty());
            let mounted = mount_point.is_some();
            if let Some(point) = &mount_point {
                seen_mounts.insert(point.clone());
            }
            let mount_entry = mount_point
                .as_ref()
                .and_then(|point| mounts.get(point))
                .or(mounted_by_device)
                .cloned();
            let (total, free) = mount_point
                .as_deref()
                .and_then(|point| statvfs_bytes(Path::new(point)))
                .unwrap_or((part.size, 0));
            let read_only = part.read_only
                || info
                    .as_ref()
                    .and_then(|value| value.read_only)
                    .unwrap_or(false)
                || mount_entry
                    .as_ref()
                    .map(|mount| mount.read_only)
                    .unwrap_or(false);
            let name = if !part.name.is_empty() {
                part.name.clone()
            } else if let Some(volume_name) = info
                .as_ref()
                .and_then(|value| value.volume_name.clone())
                .filter(|value| !value.is_empty())
            {
                volume_name
            } else if content_lower == "efi" {
                "EFI".to_string()
            } else if is_container_partition {
                format!("{} container", disk.identifier)
            } else {
                format!("Untitled ({})", part.identifier)
            };
            let root = mount_point.as_deref() == Some("/");
            let network = mount_entry
                .as_ref()
                .map(|mount| {
                    matches!(
                        mount.fs_type.to_ascii_lowercase().as_str(),
                        "smbfs" | "afpfs" | "nfs" | "webdav"
                    )
                })
                .unwrap_or(false);
            let kind = if root {
                "root"
            } else if network {
                "network"
            } else if optical || matches!(kind_fs, FsKind::Iso9660 | FsKind::Udf) {
                "optical"
            } else if removable {
                "removable"
            } else {
                "fixed"
            };
            let can_unmount = mounted
                && !root
                && !mount_point
                    .as_deref()
                    .map(|point| point.starts_with("/System/Volumes"))
                    .unwrap_or(false);
            let ejectable = can_unmount && (removable || optical);
            let can_mount = !mounted && !is_container_partition && is_mountable_kind(kind_fs);
            let fs_label = if kind_fs == FsKind::Unknown {
                if part.content.is_empty() {
                    "Unknown".to_string()
                } else {
                    part.content.clone()
                }
            } else {
                macos_type_label(kind_fs).to_string()
            };
            let detail = if mounted {
                let base = format!("{} volume on {}", fs_label, disk.identifier);
                if kind_fs == FsKind::Ntfs {
                    if read_only {
                        Some(format!(
                            "{base} — read-only; install macFUSE + ntfs-3g to mount read-write"
                        ))
                    } else {
                        Some(format!("{base} — read-write via ntfs-3g"))
                    }
                } else {
                    Some(base)
                }
            } else if kind_fs == FsKind::Ntfs {
                let support = ntfs_write_support();
                if support.available {
                    Some(
                        "Not mounted — NTFS read-only by macOS; Kestrel can mount it read-write with ntfs-3g"
                            .to_string(),
                    )
                } else {
                    Some(format!(
                        "Not mounted — NTFS read-only on macOS; {}",
                        support.install_hint
                    ))
                }
            } else if is_container_partition {
                Some(
                    "APFS container — open the APFS volume entries for individual volumes."
                        .to_string(),
                )
            } else {
                Some(format!("Not mounted — {}", fs_label))
            };
            drives.push(DriveInfo {
                id: format!("/dev/{}", part.identifier),
                label: name.clone(),
                name,
                mount_point: mount_point.clone().unwrap_or_default(),
                mount_label: mount_point.clone().unwrap_or_else(|| {
                    format!(
                        "disk{} partition {}",
                        disk.identifier.trim_start_matches("disk"),
                        position + 1
                    )
                }),
                fs_type: kind_fs.as_str().to_string(),
                kind: kind.to_string(),
                media_type: if root {
                    "root"
                } else if network {
                    "network"
                } else if optical {
                    "optical"
                } else if removable {
                    "removable"
                } else {
                    "fixed"
                }
                .to_string(),
                device: format!("/dev/{}", part.identifier),
                total_bytes: (total > 0).then_some(total),
                free_bytes: (mounted && total > 0).then_some(free),
                read_only,
                removable,
                optical,
                network,
                ejectable,
                can_unmount,
                can_mount,
                mount_state: if mounted { "mounted" } else { "unmounted" }.to_string(),
                source: "diskutil".to_string(),
                detail,
            });
        }
    }

    // Add any mounted volumes macOS reports that diskutil did not enumerate
    // (network shares, disk images, or a minimal diskutil fallback).
    let mut extra: Vec<DriveInfo> = mounts
        .values()
        .filter(|mount| !seen_mounts.contains(&mount.mount_point))
        .filter(|mount| {
            mount.mount_point == "/"
                || mount.mount_point.starts_with("/Volumes/")
                || matches!(
                    mount.fs_type.to_ascii_lowercase().as_str(),
                    "smbfs" | "afpfs" | "nfs" | "webdav"
                )
        })
        .map(|mount| drive_from_mount(mount, None))
        .collect();
    extra.sort_by(|a, b| a.mount_point.cmp(&b.mount_point));
    drives.extend(extra);
    drives.sort_by(|a, b| {
        (a.mount_state != "mounted")
            .cmp(&(b.mount_state != "mounted"))
            .then_with(|| (a.kind != "root").cmp(&(b.kind != "root")))
            .then_with(|| {
                a.label
                    .to_ascii_lowercase()
                    .cmp(&b.label.to_ascii_lowercase())
            })
    });
    drives
}

pub fn get_drive_impl(id: &str) -> Option<DriveInfo> {
    let target = id.trim();
    list_drives_impl()
        .into_iter()
        .find(|drive| drive.id == target || drive.mount_point == target || drive.device == target)
}

fn resolve_target(id: &str) -> Result<DriveInfo, KestrelError> {
    get_drive_impl(id)
        .ok_or_else(|| KestrelError::not_found("The volume could not be found.").with_location(id))
}

fn target_for_diskutil(drive: &DriveInfo) -> String {
    if !drive.device.is_empty() {
        drive.device.clone()
    } else if !drive.mount_point.is_empty() {
        drive.mount_point.clone()
    } else {
        drive.id.clone()
    }
}

// ---------------------------------------------------------------------------
// Optional NTFS read-write integration (external macFUSE + ntfs-3g helper)
// ---------------------------------------------------------------------------

const NTFS_INSTALL_HINT: &str = "Install macFUSE (brew install --cask macfuse) and ntfs-3g (brew install gromgit/fuse/ntfs-3g-mac), approve the macOS system extension if prompted, then reopen Kestrel. Alternatively format the pen drive as exFAT for read-write on both macOS and Windows.";

/// Availability of the optional external NTFS write helper on this Mac.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NtfsWriteSupport {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_path: Option<String>,
    pub macfuse_installed: bool,
    pub detail: String,
    pub install_hint: String,
}

fn find_ntfs_3g() -> Option<PathBuf> {
    if let Some(found) = which("ntfs-3g") {
        return Some(found);
    }
    for candidate in [
        "/opt/homebrew/bin/ntfs-3g",
        "/usr/local/bin/ntfs-3g",
        "/opt/local/bin/ntfs-3g",
        "/opt/homebrew/sbin/ntfs-3g",
        "/usr/local/sbin/ntfs-3g",
        "/opt/homebrew/opt/ntfs-3g-mac/bin/ntfs-3g",
    ] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

fn macfuse_installed() -> bool {
    [
        "/Library/Filesystems/macfuse.fs",
        "/Library/Filesystems/osxfuse.fs",
        "/Library/Filesystems/fuse.fs",
    ]
    .iter()
    .any(|path| Path::new(path).is_dir())
        || which("mount_macfuse").is_some()
}

fn ntfs_support_from(tool: Option<PathBuf>, macfuse: bool) -> NtfsWriteSupport {
    let available = tool.is_some() && macfuse;
    let detail = match (&tool, macfuse) {
        (Some(path), true) => format!(
            "ntfs-3g found at {} with macFUSE; NTFS volumes can be mounted read-write.",
            path.display()
        ),
        (Some(path), false) => format!(
            "ntfs-3g was found at {} but macFUSE is missing; install macFUSE to mount NTFS read-write.",
            path.display()
        ),
        (None, true) => "macFUSE is installed but ntfs-3g was not found on PATH or in the common Homebrew/MacPorts locations.".to_string(),
        (None, false) => "Neither macFUSE nor ntfs-3g is installed. NTFS drives stay read-only on macOS unless a third-party NTFS driver is installed.".to_string(),
    };
    NtfsWriteSupport {
        available,
        tool_path: tool.map(|path| path.to_string_lossy().to_string()),
        macfuse_installed: macfuse,
        detail,
        install_hint: NTFS_INSTALL_HINT.to_string(),
    }
}

/// Detects the optional macFUSE + ntfs-3g helper. Nothing is bundled or
/// installed automatically; when absent NTFS volumes remain read-only on macOS.
pub fn ntfs_write_support() -> NtfsWriteSupport {
    ntfs_support_from(find_ntfs_3g(), macfuse_installed())
}

fn mount_device_matches(mount_device: &str, device: &str) -> bool {
    mount_device == device
        || mount_device.ends_with(device)
        || mount_device.ends_with(&device.replace("/dev/rdisk", "/dev/disk"))
}

fn sanitize_volume_name(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|ch| {
            if ch == '/' || ch == ':' || ch == '\0' || ch.is_control() {
                '-'
            } else {
                ch
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches(['.', ' ']).to_string();
    if cleaned.is_empty() {
        "NTFS".to_string()
    } else {
        cleaned.chars().take(60).collect()
    }
}

fn choose_ntfs_mount_point(
    label: &str,
    device: &str,
    mounts: &HashMap<String, MacMount>,
) -> PathBuf {
    let base = sanitize_volume_name(label);
    for attempt in 0..16u32 {
        let name = if attempt == 0 {
            base.clone()
        } else {
            format!("{base}-{attempt}")
        };
        let candidate = PathBuf::from("/Volumes").join(name);
        let candidate_text = candidate.to_string_lossy().to_string();
        match mounts.get(&candidate_text) {
            Some(mount) if !mount_device_matches(&mount.device, device) => continue,
            _ => return candidate,
        }
    }
    PathBuf::from("/Volumes").join(format!("{base}-kestrel"))
}

fn mount_snapshot_key(mounts: &HashMap<String, MacMount>, mount_point: &Path) -> Option<MacMount> {
    mounts
        .get(&mount_point.to_string_lossy().to_string())
        .cloned()
}

#[cfg(unix)]
fn current_uid_gid() -> (u32, u32) {
    // SAFETY: getuid/getgid have no preconditions and never fail.
    unsafe { (libc::getuid(), libc::getgid()) }
}

#[cfg(not(unix))]
fn current_uid_gid() -> (u32, u32) {
    (501, 20)
}

/// Mounts an NTFS block device read-write using the optional macFUSE +
/// ntfs-3g helper. If macOS already mounted the volume read-only, it is
/// unmounted first and remounted at `/Volumes/<name>` with user ownership.
pub fn mount_ntfs_write(
    device: &str,
    preferred_mount_point: Option<&Path>,
) -> Result<PathBuf, KestrelError> {
    let device = device.trim();
    if !crate::phase15::is_valid_raw_device_path(device) {
        return Err(KestrelError::invalid_input(
            "Expected an NTFS block device path such as /dev/disk2s1.",
        ));
    }
    let support = ntfs_write_support();
    if !support.available {
        return Err(KestrelError::unsupported(
            "NTFS read-write mounting requires the optional macFUSE + ntfs-3g helper.",
        )
        .with_detail(format!("{} {}", support.detail, support.install_hint)));
    }
    let tool = support
        .tool_path
        .as_deref()
        .map(PathBuf::from)
        .ok_or_else(|| KestrelError::internal("The ntfs-3g helper path was lost."))?;

    let info = crate::phase15::diskutil_info(device)
        .or_else(|| crate::phase15::diskutil_info(device.trim_start_matches("/dev/")));
    let label = info
        .as_ref()
        .and_then(|value| {
            value
                .volume_name
                .clone()
                .or_else(|| value.media_name.clone())
        })
        .unwrap_or_else(|| "NTFS".to_string());
    let mounts = mount_snapshot();
    let mount_point = preferred_mount_point
        .filter(|path| path.is_absolute() && *path != Path::new("/"))
        .map(Path::to_path_buf)
        .unwrap_or_else(|| choose_ntfs_mount_point(&label, device, &mounts));

    if let Some(existing) = mounts
        .values()
        .find(|mount| mount_device_matches(&mount.device, device))
    {
        if !existing.read_only {
            // Already mounted read-write (for example by a previous ntfs-3g run
            // or a third-party NTFS driver).
            return Ok(PathBuf::from(&existing.mount_point));
        }
        let existing_point = existing.mount_point.clone();
        run_diskutil(&["unmount", &existing_point]).map_err(|error| {
            KestrelError::invalid_input("Unmount the NTFS volume before remounting it read-write.")
                .with_location(existing_point.clone())
                .with_detail(format!(
                    "{}: {}",
                    error.message,
                    error.detail.unwrap_or_default()
                ))
        })?;
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(3) {
            if !mount_snapshot().contains_key(&existing_point) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if mount_snapshot().contains_key(&existing_point) {
            return Err(KestrelError::invalid_input(
                "The NTFS volume is still busy after unmounting; close open files or Finder windows and try again.",
            )
            .with_location(existing_point));
        }
    }

    let (uid, gid) = current_uid_gid();
    let options = format!("local,allow_other,auto_xattr,uid={uid},gid={gid},umask=022");
    let log_path =
        std::env::temp_dir().join(format!("kestrel-ntfs-mount-{}.log", std::process::id()));
    let _ = fs::remove_file(&log_path);
    let line = format!(
        "( mkdir -p {mount} && {tool} -o {options} {device} {mount} ) </dev/null >{log} 2>&1 &",
        mount = shell_single_quote(&mount_point.to_string_lossy()),
        tool = shell_single_quote(&tool.to_string_lossy()),
        options = shell_single_quote(&options),
        device = shell_single_quote(device),
        log = shell_single_quote(&log_path.to_string_lossy()),
    );
    run_admin_shell(&line)?;

    let started = Instant::now();
    loop {
        let mounts = mount_snapshot();
        if let Some(mounted) = mount_snapshot_key(&mounts, &mount_point) {
            let _ = fs::remove_file(&log_path);
            if mounted.read_only {
                return Err(KestrelError::unsupported(
                    "ntfs-3g mounted the volume read-only; check the drive health and try again.",
                )
                .with_location(mount_point.display().to_string()));
            }
            return Ok(mount_point);
        }
        if started.elapsed() >= Duration::from_secs(6) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let log = fs::read_to_string(&log_path).unwrap_or_default();
    let _ = fs::remove_file(&log_path);
    let log = shorten_detail(&log, 400);
    Err(
        KestrelError::internal("ntfs-3g could not mount the NTFS volume read-write.")
            .with_location(mount_point.display().to_string())
            .with_detail(if log.is_empty() {
                format!(
                    "No mount appeared at {}. {}",
                    mount_point.display(),
                    support.install_hint
                )
            } else {
                log
            }),
    )
}

pub fn mount_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = resolve_target(id)?;
    if drive.is_mounted() {
        if drive.fs_type.eq_ignore_ascii_case("ntfs")
            && drive.read_only
            && ntfs_write_support().available
        {
            mount_ntfs_write(&drive.device, None)?;
        }
        return Ok(());
    }
    if drive.fs_type.eq_ignore_ascii_case("ntfs") && ntfs_write_support().available {
        mount_ntfs_write(&drive.device, None)?;
        return Ok(());
    }
    if !drive.can_mount {
        return Err(KestrelError::unsupported(
            "macOS cannot mount this volume directly. Open Disk Utility to inspect it.",
        )
        .with_location(drive.mount_label));
    }
    run_diskutil(&["mount", &target_for_diskutil(&drive)]).map(|_| ())
}

pub fn unmount_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = resolve_target(id)?;
    if !drive.can_unmount {
        return Err(KestrelError::unsupported(
            "This volume cannot be unmounted safely (it is a system or startup volume).",
        )
        .with_location(drive.mount_point));
    }
    let target = if drive.mount_point.is_empty() {
        target_for_diskutil(&drive)
    } else {
        drive.mount_point.clone()
    };
    if run_diskutil(&["unmount", &target]).is_ok() {
        return Ok(());
    }
    // macFUSE/ntfs-3g mounts are not always known to diskutil; try the POSIX
    // unmount path, then an administrator unmount for root-owned FUSE mounts.
    let umount = crate::util::macos_command("umount", "/sbin/umount");
    if Command::new(&umount)
        .arg(&target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
    {
        return Ok(());
    }
    let line = format!(
        "{} {}",
        shell_single_quote("/sbin/umount"),
        shell_single_quote(&target)
    );
    run_admin_shell(&line).map_err(|error| {
        KestrelError::internal("The volume could not be unmounted.")
            .with_location(target.clone())
            .with_detail(format!(
                "{} {}",
                error.message,
                error.detail.unwrap_or_default()
            ))
    })
}

pub fn eject_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = resolve_target(id)?;
    if !drive.ejectable {
        return Err(
            KestrelError::unsupported("Only removable or optical media can be ejected.")
                .with_location(drive.mount_point),
        );
    }
    let target = if drive.mount_point.is_empty() {
        target_for_diskutil(&drive)
    } else {
        drive.mount_point.clone()
    };
    if run_diskutil(&["eject", &target]).is_ok() {
        return Ok(());
    }
    // FUSE-mounted NTFS media may not be ejected by diskutil directly: unmount
    // it first, then eject the underlying device.
    unmount_drive_impl(id)?;
    let device = if drive.device.is_empty() {
        target
    } else {
        drive.device.clone()
    };
    run_diskutil(&["eject", &device]).map(|_| ())
}

pub fn drive_tools_impl(id: &str) -> Vec<DriveToolInfo> {
    let Some(drive) = get_drive_impl(id) else {
        return Vec::new();
    };
    let disk_utility = Path::new("/System/Applications/Utilities/Disk Utility.app");
    let disk_utility_available = disk_utility.is_dir() && !drive.device.is_empty();
    let mut tools = vec![DriveToolInfo {
        id: "format".to_string(),
        label: "Open Disk Utility…".to_string(),
        description: "Opens macOS Disk Utility for this disk. Erase, partition and First Aid operations are confirmed by macOS there; Kestrel never runs destructive disk commands itself.".to_string(),
        destructive: true,
        available: disk_utility_available,
        unavailable_reason: if disk_utility_available {
            None
        } else if drive.device.is_empty() {
            Some("This volume has no block device entry.".to_string())
        } else {
            Some("macOS Disk Utility was not found on this system.".to_string())
        },
    }];
    if drive.fs_type.eq_ignore_ascii_case("ntfs") {
        let support = ntfs_write_support();
        let already_writable = drive.is_mounted() && !drive.read_only;
        let available = !already_writable && support.available && !drive.device.is_empty();
        let unavailable_reason = if already_writable {
            Some("This NTFS volume is already mounted read-write.".to_string())
        } else if drive.device.is_empty() {
            Some("This volume has no block device entry.".to_string())
        } else if !support.available {
            Some(format!("{} {}", support.detail, support.install_hint))
        } else {
            None
        };
        tools.push(DriveToolInfo {
            id: "ntfs-write".to_string(),
            label: if drive.is_mounted() {
                "Remount read-write with ntfs-3g…".to_string()
            } else {
                "Mount read-write with ntfs-3g…".to_string()
            },
            description: "Mounts this Windows NTFS volume read-write using the optional macFUSE + ntfs-3g helper. Kestrel does not bundle NTFS drivers; macOS administrator authorization is required, the volume is mounted at /Volumes/<name>, and it should be ejected before unplugging.".to_string(),
            destructive: false,
            available,
            unavailable_reason,
        });
    }
    tools
}

pub fn run_drive_tool_impl(
    id: &str,
    tool_id: &str,
    _owner_hwnd: usize,
) -> Result<(), KestrelError> {
    if tool_id == "ntfs-write" {
        let drive = resolve_target(id)?;
        let Some(tool) = drive_tools_impl(id)
            .into_iter()
            .find(|tool| tool.id == "ntfs-write")
        else {
            return Err(KestrelError::invalid_input("Unknown drive tool."));
        };
        if !tool.available {
            return Err(KestrelError::unsupported(
                tool.unavailable_reason
                    .unwrap_or_else(|| "NTFS read-write helper is not available.".to_string()),
            )
            .with_location(drive.mount_point));
        }
        mount_ntfs_write(&drive.device, None)?;
        return Ok(());
    }
    if tool_id != "format" && tool_id != "disks" {
        return Err(KestrelError::invalid_input("Unknown drive tool."));
    }
    let drive = resolve_target(id)?;
    let Some(tool) = drive_tools_impl(id)
        .into_iter()
        .find(|tool| tool.id == "format")
    else {
        return Err(KestrelError::invalid_input("Unknown drive tool."));
    };
    if !tool.available {
        return Err(KestrelError::unsupported(
            tool.unavailable_reason
                .unwrap_or_else(|| "Disk Utility is not available.".to_string()),
        )
        .with_location(drive.mount_point));
    }
    let open = crate::util::macos_command("open", "/usr/bin/open");
    Command::new(&open)
        .args(["-a", "Disk Utility"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, None))
}

pub fn mount_disk_image_impl(path: &Path) -> Result<(), KestrelError> {
    let trimmed = path.to_string_lossy().trim().to_string();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose a disk image (.dmg, .iso).",
        ));
    }
    let path = Path::new(&trimmed);
    let meta = fs::metadata(path).map_err(|error| {
        KestrelError::not_found("The disk image could not be found.")
            .with_location(trimmed.clone())
            .with_detail(error.to_string())
    })?;
    if !meta.is_file() {
        return Err(KestrelError::invalid_input("The image path is not a file."));
    }
    let hdiutil = crate::util::macos_command("hdiutil", "/usr/bin/hdiutil");
    let output = Command::new(&hdiutil)
        .args(["attach", "-nobrowse", "-noautoopen", "-readonly"])
        .arg(path)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&hdiutil)))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(
            KestrelError::invalid_input("macOS could not mount the disk image.")
                .with_location(trimmed)
                .with_detail(shorten_detail(&output_error_text(&output), 400)),
        )
    }
}

// ---------------------------------------------------------------------------
// Network connections (Finder `mount volume` + Keychain)
// ---------------------------------------------------------------------------

fn keychain_store(account: &str, password: &str) -> bool {
    let security = crate::util::macos_command("security", "/usr/bin/security");
    Command::new(security)
        .args([
            "add-generic-password",
            "-U",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            account,
            "-w",
            password,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn keychain_lookup(account: &str) -> Option<String> {
    let security = crate::util::macos_command("security", "/usr/bin/security");
    let output = Command::new(security)
        .args([
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            account,
            "-w",
        ])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let password = output_text(&output)
        .trim_end_matches(['\r', '\n'])
        .to_string();
    (!password.is_empty()).then_some(password)
}

fn keychain_delete(account: &str) {
    let security = crate::util::macos_command("security", "/usr/bin/security");
    let _ = Command::new(security)
        .args([
            "delete-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            account,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn existing_mount_for_uri(uri: &str) -> Option<PathBuf> {
    volume_candidates_for_uri(uri)
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.is_dir())
}

fn map_mount_error(output: &str, location: &str) -> KestrelError {
    let lower = output.to_ascii_lowercase();
    let error = if lower.contains("password")
        || lower.contains("authentication")
        || lower.contains("user name")
        || lower.contains("login")
        || lower.contains("permission denied")
        || lower.contains("not authorized")
        || lower.contains("denied")
    {
        KestrelError::access_denied(
            "Authentication failed or credentials are required for this network location.",
        )
    } else if lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("unreachable")
        || lower.contains("host is down")
        || lower.contains("connection refused")
        || lower.contains("network is down")
        || lower.contains("can't be found")
        || lower.contains("could not be found")
    {
        KestrelError::new(
            kestrel_core::ErrorCode::NetworkUnavailable,
            "The network location is unreachable or offline.",
        )
        .retryable(true)
    } else if lower.contains("not found") || lower.contains("does not exist") {
        KestrelError::not_found("The network location could not be found.")
    } else if lower.contains("not supported") || lower.contains("not mounted") {
        KestrelError::unsupported("macOS does not support mounting this network protocol.")
    } else {
        KestrelError::internal("The network mount failed.")
    };
    error
        .with_detail(shorten_detail(output, 400))
        .with_location(location.to_string())
}

fn finish_connection(
    uri: &str,
    username: Option<&str>,
    password: Option<&str>,
    remember: bool,
) -> Result<NetworkConnection, KestrelError> {
    let scheme = uri
        .split_once("://")
        .map(|(scheme, _)| scheme.to_ascii_lowercase())
        .unwrap_or_default();
    if scheme == "sftp" {
        return Err(KestrelError::unsupported(
            "Finder can mount smb://, afp://, nfs:// and WebDAV (dav://) locations. Use an SFTP client for sftp://.",
        ));
    }
    if let Some(path) = existing_mount_for_uri(uri) {
        let local_path = path.to_string_lossy().to_string();
        let joined = username
            .filter(|value| !value.is_empty())
            .map(|user| kestrel_core::phase10::insert_uri_username(uri, user))
            .unwrap_or_else(|| uri.to_string());
        return Ok(NetworkConnection {
            id: joined.clone(),
            uri: joined.clone(),
            local_path: local_path.clone(),
            display: joined,
            mapped_drive: false,
            remembered: remember,
            detail: Some(format!("Already mounted at {local_path}")),
        });
    }
    let stored_password = if password.is_none() {
        keychain_lookup(uri)
    } else {
        None
    };
    let effective_password = password.or(stored_password.as_deref());
    let script = match (
        username.filter(|value| !value.is_empty()),
        effective_password,
    ) {
        (Some(user), Some(pass)) => format!(
            "mount volume \"{}\" as user name \"{}\" with password \"{}\"",
            applescript_escape(uri),
            applescript_escape(user),
            applescript_escape(pass)
        ),
        (Some(user), None) => format!(
            "mount volume \"{}\" as user name \"{}\"",
            applescript_escape(uri),
            applescript_escape(user)
        ),
        (None, _) => format!("mount volume \"{}\"", applescript_escape(uri)),
    };
    let output = osascript_stdin(&script)?;
    if !output.status.success() {
        let text = output_error_text(&output);
        if text.to_ascii_lowercase().contains("already mounted") {
            // fall through to locate the existing mount
        } else {
            return Err(map_mount_error(&text, uri));
        }
    }
    let started = Instant::now();
    let mut mounted: Option<PathBuf> = None;
    while started.elapsed() < Duration::from_secs(4) {
        if let Some(path) = existing_mount_for_uri(uri) {
            mounted = Some(path);
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let Some(path) = mounted else {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::NetworkUnavailable,
            "The network share mounted but is not accessible yet.",
        )
        .retryable(true)
        .with_location(uri.to_string())
        .with_detail("Looked under /Volumes for the mounted share."));
    };
    if remember {
        if let Some(pass) = password {
            let _ = keychain_store(uri, pass);
        }
    }
    let local_path = path.to_string_lossy().to_string();
    let joined = username
        .filter(|value| !value.is_empty())
        .map(|user| kestrel_core::phase10::insert_uri_username(uri, user))
        .unwrap_or_else(|| uri.to_string());
    Ok(NetworkConnection {
        id: joined.clone(),
        uri: joined.clone(),
        local_path: local_path.clone(),
        display: joined,
        mapped_drive: false,
        remembered: remember,
        detail: Some(format!("Mounted at {local_path}")),
    })
}

pub fn resolve_network_input_impl(input: &str) -> Result<NetworkConnection, KestrelError> {
    let uri = normalize_network_uri(input)?;
    finish_connection(&uri, None, None, false)
}

pub fn connect_network_impl(
    request: &NetworkConnectionRequest,
    _owner_hwnd: usize,
) -> Result<NetworkConnection, KestrelError> {
    let base = normalize_network_uri(&request.uri)?;
    let username = request
        .username
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let password = request
        .password
        .as_deref()
        .filter(|value| !value.is_empty());
    finish_connection(&base, username, password, request.remember)
}

pub fn disconnect_network_impl(connection_id: &str) -> Result<(), KestrelError> {
    let uri = normalize_network_uri(connection_id)?;
    let mount_point = existing_mount_for_uri(&uri).ok_or_else(|| {
        KestrelError::not_found("The network location is not mounted.").with_location(uri.clone())
    })?;
    let path_text = mount_point.to_string_lossy().to_string();
    run_diskutil(&["unmount", &path_text])?;
    keychain_delete(&uri);
    Ok(())
}

/// Parses `smbutil view -g //host` output into share resources.
pub fn parse_smbutil_view(text: &str, host: &str) -> Vec<NetworkResource> {
    let mut out: Vec<NetworkResource> = Vec::new();
    let mut in_table = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("Share") && trimmed.contains("Type") {
            in_table = true;
            continue;
        }
        if trimmed.chars().all(|ch| ch == '-' || ch.is_whitespace()) {
            continue;
        }
        if !in_table {
            continue;
        }
        let tokens: Vec<&str> = trimmed.split_whitespace().collect();
        let Some(type_index) = tokens
            .iter()
            .enumerate()
            .skip(1)
            .position(|(_, token)| {
                matches!(
                    token.to_ascii_lowercase().as_str(),
                    "disk" | "pipe" | "printer" | "cd" | "cd-rom"
                )
            })
            .map(|offset| offset + 1)
        else {
            continue;
        };
        let name = tokens[..type_index].join(" ");
        let kind_token = tokens[type_index];
        if name.is_empty()
            || name.eq_ignore_ascii_case("IPC$")
            || kind_token.eq_ignore_ascii_case("Pipe")
        {
            continue;
        }
        let path = format!("smb://{host}/{}", name.replace(' ', "%20"));
        if out.iter().any(|item| item.path.eq_ignore_ascii_case(&path)) {
            continue;
        }
        out.push(NetworkResource {
            id: path.to_ascii_lowercase(),
            name: name.to_string(),
            path,
            kind: "share".to_string(),
            comment: None,
            is_container: false,
        });
    }
    out
}

fn run_dns_sd(service: &str) -> Vec<(String, String)> {
    let dns_sd = which("dns-sd").unwrap_or_else(|| PathBuf::from("/usr/bin/dns-sd"));
    let Ok(mut child) = Command::new(&dns_sd)
        .args(["-B", service, "local."])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Vec::new();
    };
    std::thread::sleep(Duration::from_millis(1400));
    let _ = child.kill();
    let Ok(output) = child.wait_with_output() else {
        return Vec::new();
    };
    parse_dns_sd_output(&String::from_utf8_lossy(&output.stdout))
}

pub fn discover_network_impl(server: Option<&str>) -> NetworkDiscovery {
    if let Some(server) = server {
        let uri = match normalize_network_uri(server) {
            Ok(uri) => uri,
            Err(error) => return NetworkDiscovery::unavailable(error.message, "smbutil"),
        };
        let rest = uri.split_once("://").map(|(_, rest)| rest).unwrap_or("");
        let (authority, path) = match rest.split_once('/') {
            Some((authority, path)) => (authority, path),
            None => (rest, ""),
        };
        let host = authority
            .rsplit_once('@')
            .map(|(_, host)| host)
            .unwrap_or(authority);
        if uri.starts_with("smb://") {
            if !path.is_empty() {
                return NetworkDiscovery {
                    available: true,
                    resources: vec![NetworkResource {
                        id: uri.to_ascii_lowercase(),
                        name: path.to_string(),
                        path: uri.clone(),
                        kind: "share".to_string(),
                        comment: None,
                        is_container: false,
                    }],
                    message: None,
                    source: "smb".to_string(),
                };
            }
            if let Some(smbutil) = crate::util::which("smbutil") {
                if let Ok(output) = Command::new(&smbutil)
                    .args(["view", "-g", &format!("//{host}")])
                    .stdin(Stdio::null())
                    .output()
                {
                    if output.status.success() {
                        let resources = parse_smbutil_view(&output_text(&output), host);
                        return NetworkDiscovery {
                            available: true,
                            resources,
                            message: None,
                            source: "smbutil".to_string(),
                        };
                    }
                    return NetworkDiscovery::unavailable(
                        map_mount_error(&output_error_text(&output), &uri).message,
                        "smbutil",
                    );
                }
            }
        }
        return NetworkDiscovery::unavailable(
            "Enter the full share address (for example smb://server/share) to connect.",
            "unavailable",
        );
    }
    let mut resources: Vec<NetworkResource> = Vec::new();
    let mut sources: Vec<&str> = Vec::new();
    for (service, _label) in [("_smb._tcp", "smb"), ("_afp._tcp", "afp")] {
        let hosts = run_dns_sd(service);
        if !hosts.is_empty() {
            sources.push(if service == "_smb._tcp" { "smb" } else { "afp" });
        }
        let scheme = if service == "_smb._tcp" { "smb" } else { "afp" };
        for (instance, _) in hosts {
            let host = format!("{instance}.local");
            let path = format!("{scheme}://{host}/");
            if resources
                .iter()
                .any(|item| item.path.eq_ignore_ascii_case(&path))
            {
                continue;
            }
            resources.push(NetworkResource {
                id: path.to_ascii_lowercase(),
                name: instance,
                path,
                kind: "server".to_string(),
                comment: None,
                is_container: true,
            });
        }
    }
    if sources.is_empty() {
        let available = which("dns-sd").is_some();
        return NetworkDiscovery {
            available,
            resources: Vec::new(),
            message: Some(if available {
                "No network hosts were discovered. You can still connect to a server directly (smb://server/share).".to_string()
            } else {
                "Bonjour discovery (dns-sd) was not found. Connect to a server directly (smb://server/share).".to_string()
            }),
            source: if available {
                "dns-sd".to_string()
            } else {
                "unavailable".to_string()
            },
        };
    }
    resources.sort_by_key(|item| item.name.to_ascii_lowercase());
    NetworkDiscovery {
        available: true,
        resources,
        message: None,
        source: sources.join("+"),
    }
}

// ---------------------------------------------------------------------------
// Cloud roots and status
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn cloud_root(
    provider: &str,
    label: &str,
    path: PathBuf,
    kind: &str,
    icon: &str,
    web_url: Option<&str>,
    detail: Option<&str>,
    source: &str,
) -> Option<CloudRoot> {
    let text = path.to_string_lossy().trim().to_string();
    if text.is_empty() {
        return None;
    }
    Some(CloudRoot {
        id: cloud_root_id(provider, &text),
        provider: provider.to_string(),
        label: label.to_string(),
        path: text,
        kind: kind.to_string(),
        icon: icon.to_string(),
        exists: path.is_dir(),
        hidden: false,
        web_url: web_url.map(str::to_string),
        detail: detail.map(str::to_string),
        source: source.to_string(),
    })
}

fn cloud_provider_for_folder_name(
    name: &str,
) -> Option<(
    &'static str,
    &'static str,
    &'static str,
    Option<&'static str>,
    &'static str,
)> {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with("icloud~") || lower.starts_with("icloud") {
        Some((
            "icloud",
            "iCloud Drive",
            "icloud",
            Some("https://www.icloud.com/"),
            "Synced by macOS iCloud Drive.",
        ))
    } else if lower.starts_with("onedrive") {
        let business = lower.contains("business");
        Some((
            if business {
                "onedrive-business"
            } else {
                "onedrive"
            },
            if business {
                "OneDrive (Work)"
            } else {
                "OneDrive"
            },
            "onedrive",
            Some("https://onedrive.live.com/"),
            "Managed by the OneDrive desktop app in Library/CloudStorage.",
        ))
    } else if lower.starts_with("googledrive") || lower.starts_with("google drive") {
        Some((
            "google-drive",
            "Google Drive",
            "google-drive",
            Some("https://drive.google.com/"),
            "Managed by Google Drive for desktop in Library/CloudStorage.",
        ))
    } else if lower.starts_with("dropbox") {
        Some((
            "dropbox",
            "Dropbox",
            "dropbox",
            Some("https://www.dropbox.com/home"),
            "Managed by the Dropbox desktop app in Library/CloudStorage.",
        ))
    } else if lower.starts_with("box") {
        Some((
            "generic",
            "Box",
            "generic",
            Some("https://app.box.com/"),
            "Managed by the Box desktop app in Library/CloudStorage.",
        ))
    } else {
        None
    }
}

/// Detects installed sync roots without network calls/accounts. Pure over the
/// supplied home directory so it can be unit-tested in a temp home.
pub fn detect_cloud_roots_in(home: &Path) -> Vec<CloudRoot> {
    let mut roots: Vec<CloudRoot> = Vec::new();
    let mut push = |root: Option<CloudRoot>| {
        if let Some(root) = root {
            roots.push(root);
        }
    };
    let library = home.join("Library");

    let icloud_drive = library.join("Mobile Documents").join("com~apple~CloudDocs");
    if icloud_drive.is_dir() {
        push(cloud_root(
            "icloud",
            "iCloud Drive",
            icloud_drive,
            "personal",
            "icloud",
            Some("https://www.icloud.com/"),
            Some("Synced by macOS iCloud Drive."),
            "known-folder",
        ));
    }

    let cloud_storage = library.join("CloudStorage");
    if let Ok(entries) = fs::read_dir(&cloud_storage) {
        let mut folders: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        folders.sort();
        for folder in folders {
            let name = folder
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_default();
            if let Some((provider, label, icon, url, detail)) =
                cloud_provider_for_folder_name(&name)
            {
                let business = provider.ends_with("-business");
                push(cloud_root(
                    provider,
                    label,
                    folder,
                    if business { "business" } else { "personal" },
                    icon,
                    url,
                    Some(detail),
                    "known-folder",
                ));
            }
        }
    }

    // Dropbox info.json (older installs) or ~/Dropbox.
    let dropbox_info = home.join(".dropbox").join("info.json");
    if let Ok(text) = fs::read_to_string(&dropbox_info) {
        for (kind, path) in parse_dropbox_info_json(&text) {
            let business = kind == "business" || kind == "team";
            push(cloud_root(
                "dropbox",
                if business {
                    "Dropbox (Work)"
                } else {
                    "Dropbox"
                },
                PathBuf::from(path),
                if business { "business" } else { "personal" },
                "dropbox",
                Some("https://www.dropbox.com/home"),
                Some("Managed by the Dropbox desktop client."),
                "config",
            ));
        }
    }
    let dropbox_folder = home.join("Dropbox");
    if dropbox_folder.is_dir() {
        push(cloud_root(
            "dropbox",
            "Dropbox",
            dropbox_folder,
            "personal",
            "dropbox",
            Some("https://www.dropbox.com/home"),
            Some("Managed by the Dropbox desktop client."),
            "known-folder",
        ));
    }

    for name in ["Google Drive", "GoogleDrive", "My Drive"] {
        let path = home.join(name);
        if path.is_dir() {
            push(cloud_root(
                "google-drive",
                "Google Drive",
                path,
                "personal",
                "google-drive",
                Some("https://drive.google.com/"),
                Some("Sync folder detected in your home directory."),
                "known-folder",
            ));
        }
    }

    // Nextcloud / ownCloud desktop client configs (macOS Preferences or XDG path).
    for (provider, label, icon, dir_name, cfg_name) in [
        (
            "nextcloud",
            "Nextcloud",
            "nextcloud",
            "Nextcloud",
            "nextcloud.cfg",
        ),
        (
            "owncloud",
            "ownCloud",
            "owncloud",
            "ownCloud",
            "owncloud.cfg",
        ),
    ] {
        for config in [
            library.join("Preferences").join(dir_name).join(cfg_name),
            home.join(".config").join(dir_name).join(cfg_name),
        ] {
            if let Ok(text) = fs::read_to_string(&config) {
                for path in parse_nextcloud_config(&text) {
                    push(cloud_root(
                        provider,
                        label,
                        PathBuf::from(path),
                        "personal",
                        icon,
                        None,
                        Some("Sync folder configured in the desktop client."),
                        "config",
                    ));
                }
            }
        }
    }

    if let Some(path) = std::env::var_os("GOOGLE_DRIVE_PATH")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
    {
        push(cloud_root(
            "google-drive",
            "Google Drive",
            path,
            "personal",
            "google-drive",
            Some("https://drive.google.com/"),
            Some("Sync folder from GOOGLE_DRIVE_PATH."),
            "env",
        ));
    }
    if let Some(path) = std::env::var_os("ONEDRIVE_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
    {
        push(cloud_root(
            "onedrive",
            "OneDrive",
            path,
            "personal",
            "onedrive",
            Some("https://onedrive.live.com/"),
            Some("Sync folder from ONEDRIVE_DIR."),
            "env",
        ));
    }
    dedupe_cloud_roots(roots)
}

pub fn detect_cloud_roots_impl() -> Vec<CloudRoot> {
    let home = crate::util::home_dir_or_current();
    detect_cloud_roots_in(&home)
}

pub fn cloud_file_status_impl(roots: &[CloudRoot], path: &Path) -> CloudFileStatus {
    let text = path.to_string_lossy().to_string();
    let root = cloud_root_for_path(roots, &text);
    let mut status = CloudFileStatus {
        path: text.clone(),
        cloud: false,
        provider: None,
        root_id: None,
        online_only: false,
        always_keep: false,
        availability: "unknown".to_string(),
        attributes: Vec::new(),
        label: None,
        detail: None,
    };
    let Some(root) = root else {
        return status;
    };
    status.cloud = true;
    status.provider = Some(root.provider.clone());
    status.root_id = Some(root.id.clone());
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    if is_cloud_placeholder_name(&name) {
        status.online_only = true;
        status.availability = "online-only".to_string();
        status.attributes = vec!["placeholder".to_string()];
        status.label = Some("Online only".to_string());
        status.detail = Some(format!(
            "Dataless placeholder managed by {}. Opening the synced file downloads it locally.",
            root.label
        ));
    } else {
        status.availability = "available".to_string();
        status.label = Some(format!("Synced with {}", root.label));
        status.detail = Some(
            "Sync state icons are managed by the desktop client; opening uses the local synced file."
                .to_string(),
        );
    }
    status
}

pub fn open_system_file_manager_impl(path: Option<&Path>) -> Result<(), KestrelError> {
    let target = path
        .map(Path::to_path_buf)
        .unwrap_or_else(crate::util::home_dir_or_current);
    if !target.exists() {
        return Err(KestrelError::not_found("The folder could not be found.")
            .with_location(target.display().to_string()));
    }
    let open = crate::util::macos_command("open", "/usr/bin/open");
    let mut command = Command::new(&open);
    if target.is_dir() {
        command.arg(&target);
    } else {
        command.arg("-R").arg(&target);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(&open)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_smbutil_share_listing() {
        let text = "Share        Type    Comments\n----------   ------  --------\nTeam Share   Disk    Team files\nIPC$         Pipe    IPC Service\nBackup       Disk\n";
        let shares = parse_smbutil_view(text, "nas.local");
        assert_eq!(shares.len(), 2);
        assert_eq!(shares[0].name, "Team Share");
        assert_eq!(shares[0].path, "smb://nas.local/Team%20Share");
        assert_eq!(shares[1].name, "Backup");
    }

    #[test]
    fn detects_icloud_cloudstorage_and_dropbox_roots() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let library = home.join("Library");
        fs::create_dir_all(library.join("Mobile Documents").join("com~apple~CloudDocs")).unwrap();
        fs::create_dir_all(library.join("CloudStorage").join("OneDrive-Personal")).unwrap();
        fs::create_dir_all(
            library
                .join("CloudStorage")
                .join("GoogleDrive-user@example.com"),
        )
        .unwrap();
        fs::create_dir_all(home.join("Dropbox")).unwrap();
        let roots = detect_cloud_roots_in(&home);
        assert!(roots.iter().any(|root| root.provider == "icloud"));
        assert!(roots.iter().any(|root| root.provider == "onedrive"));
        assert!(roots.iter().any(|root| root.provider == "google-drive"));
        assert!(roots.iter().any(|root| root.provider == "dropbox"));
        let icloud = roots.iter().find(|root| root.provider == "icloud").unwrap();
        let placeholder = Path::new(&icloud.path).join("Report.pdf.icloud");
        let status = cloud_file_status_impl(&roots, &placeholder);
        assert!(status.cloud);
        assert!(status.online_only);
        assert_eq!(status.availability, "online-only");
        let real = Path::new(&icloud.path).join("Report.pdf");
        let status = cloud_file_status_impl(&roots, &real);
        assert!(status.cloud);
        assert!(!status.online_only);
    }

    #[test]
    fn path_helpers_keep_platform_rules() {
        assert_eq!(
            normalize_network_uri("smb://nas.local/share/").unwrap(),
            "smb://nas.local/share"
        );
        let list = list_drives_impl();
        assert!(list.iter().all(|drive| !drive.id.is_empty()));
    }

    #[test]
    fn ntfs_support_detection_requires_tool_and_macfuse() {
        let none = ntfs_support_from(None, false);
        assert!(!none.available);
        assert!(none.install_hint.contains("macFUSE"));
        assert!(none.install_hint.contains("exFAT"));
        let tool_only = ntfs_support_from(Some(PathBuf::from("/opt/homebrew/bin/ntfs-3g")), false);
        assert!(!tool_only.available);
        assert!(tool_only.detail.contains("macFUSE is missing"));
        let fusing_only = ntfs_support_from(None, true);
        assert!(!fusing_only.available);
        assert!(fusing_only.detail.contains("ntfs-3g was not found"));
        let both = ntfs_support_from(Some(PathBuf::from("/opt/homebrew/bin/ntfs-3g")), true);
        assert!(both.available);
        assert_eq!(both.tool_path.as_deref(), Some("/opt/homebrew/bin/ntfs-3g"));
        assert!(both.detail.contains("read-write"));
    }

    #[test]
    fn ntfs_mount_validation_and_mount_point_choice() {
        assert_eq!(sanitize_volume_name(" My:USB/Drive "), "My-USB-Drive");
        assert_eq!(sanitize_volume_name("..."), "NTFS");
        let mut mounts = HashMap::new();
        let data_path = PathBuf::from("/Volumes").join("Data");
        let data_text = data_path.to_string_lossy().to_string();
        mounts.insert(
            data_text.clone(),
            MacMount {
                device: "/dev/disk9s1".to_string(),
                mount_point: data_text,
                fs_type: "apfs".to_string(),
                options: Vec::new(),
                read_only: false,
            },
        );
        assert_eq!(
            choose_ntfs_mount_point("Data", "/dev/disk2s1", &mounts),
            PathBuf::from("/Volumes").join("Data-1")
        );
        assert_eq!(
            choose_ntfs_mount_point("Data", "/dev/disk9s1", &mounts),
            PathBuf::from("/Volumes").join("Data")
        );
        assert!(mount_device_matches("ntfs-3g@/dev/disk2s1", "/dev/disk2s1"));
        assert!(mount_ntfs_write("/dev/../etc/passwd", None).is_err());
    }
}
