//! Windows Phase 10 integration: drives/This PC, safe drive actions, network
//! discovery/mapping/connection, cloud root detection, cloud file status and
//! shell-namespace fallback.
//!
//! All Windows handle/COM buffers carry `// SAFETY:` notes. Blocking WNet/shell
//! calls are wrapped by the desktop command layer with timeouts and
//! `spawn_blocking`; this module always maps OS failures to typed envelopes.

use kestrel_core::phase10::{
    cloud_root_for_path, cloud_root_id, cloud_status_from_windows_attributes, dedupe_cloud_roots,
    normalize_drive_letter, parse_dropbox_info_json, parse_nextcloud_config, smb_uri_to_unc,
    unc_to_smb_uri, CloudFileStatus, CloudRoot, DriveInfo, DriveToolInfo, NetworkConnection,
    NetworkConnectionRequest, NetworkDiscovery, NetworkResource,
};
use kestrel_core::{path_rules, KestrelError};
use std::ffi::c_void;
use std::fs;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND};
use windows::Win32::NetworkManagement::WNet::{
    WNetAddConnection2W, WNetCancelConnection2W, WNetCloseEnum, WNetEnumResourceW,
    WNetGetConnectionW, WNetOpenEnumW, CONNECT_CMD_SAVECRED, CONNECT_TEMPORARY, NETRESOURCEW,
    NET_CONNECT_FLAGS, RESOURCETYPE_ANY, RESOURCETYPE_DISK, RESOURCEUSAGE_CONNECTABLE,
    RESOURCE_CONTEXT, RESOURCE_GLOBALNET, WNET_OPEN_ENUM_USAGE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Ioctl::{
    PropertyStandardQuery, StorageDeviceSeekPenaltyProperty, DEVICE_SEEK_PENALTY_DESCRIPTOR,
    STORAGE_PROPERTY_QUERY,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_INVOKEIDLIST, SHELLEXECUTEINFOW};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
const IOCTL_STORAGE_EJECT_MEDIA: u32 = 0x002D_4808;
const FSCTL_LOCK_VOLUME: u32 = 0x0009_0018;
const FSCTL_DISMOUNT_VOLUME: u32 = 0x0009_0020;
const GENERIC_READ_WRITE: u32 = 0xC000_0000;
const FILE_READ_ONLY_VOLUME: u32 = 0x0008_0000;
const RESOURCEDISPLAYTYPE_SHARE: u32 = 3;

fn wide_str(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn hwnd(owner_hwnd: usize) -> HWND {
    HWND(owner_hwnd as *mut c_void)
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

fn which(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(exe);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn trimmed_wide(buffer: &[u16]) -> String {
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..len]).trim().to_string()
}

fn read_pwstr(ptr: PWSTR) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    // SAFETY: WNet returns NUL-terminated UTF-16 pointers into the enum buffer
    // for the duration of the current loop iteration.
    let text = unsafe { ptr.to_string() }.ok()?;
    let trimmed = text.trim().trim_end_matches('\0').to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

// ---------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------

fn network_error_for_code(code: u32, location: Option<&str>) -> KestrelError {
    let mut error = match code {
        0 => return KestrelError::internal("No error."),
        5 | 86 | 1216 | 1219 | 1326 | 1208 => KestrelError::access_denied(
            "Authentication failed or access to the network location was denied.",
        )
        .retryable(false),
        67 => KestrelError::not_found("The network share could not be found."),
        51 | 53 | 59 | 64 | 1222 | 1203 | 1231 | 1232 => KestrelError::new(
            kestrel_core::ErrorCode::NetworkUnavailable,
            "The network location is unreachable or offline.",
        )
        .retryable(true),
        85 => KestrelError::new(
            kestrel_core::ErrorCode::AlreadyExists,
            "That drive letter is already in use.",
        ),
        2250 => KestrelError::not_found("The network connection is no longer connected."),
        2401 => KestrelError::new(
            kestrel_core::ErrorCode::FileInUse,
            "Files are open on this network drive. Close them and try again.",
        ),
        other => KestrelError::internal(format!(
            "The network operation failed (Windows error {other})."
        ))
        .with_detail(format!("Win32 error {other}")),
    };
    if error.detail.is_none() && code != 2401 && code != 85 {
        error.detail = Some(format!("Win32 error {code}"));
    }
    if let Some(location) = location {
        error.location = Some(location.to_string());
    }
    error
}

fn map_io_error(error: &std::io::Error, path: &Path) -> KestrelError {
    if let Some(code) = error.raw_os_error() {
        let is_network_code = matches!(
            code,
            5 | 51 | 53 | 59 | 64 | 67 | 86 | 1203 | 1208 | 1216 | 1219 | 1222 | 1231 | 1232 | 1326
        );
        if is_network_code {
            return network_error_for_code(code as u32, Some(&path.display().to_string()));
        }
    }
    let mut mapped = KestrelError::from_io(error, Some(path));
    if mapped.location.is_none() {
        mapped.location = Some(path.display().to_string());
    }
    mapped
}

// ---------------------------------------------------------------------------
// Drives
// ---------------------------------------------------------------------------

fn query_seek_penalty(letter: char) -> Option<bool> {
    let device = format!(r"\\.\{letter}:");
    let wide_device = wide_str(&device);
    // SAFETY: NUL-terminated device path; handle is closed below.
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wide_device.as_ptr()),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
    }
    .ok()?;
    let query = STORAGE_PROPERTY_QUERY {
        PropertyId: StorageDeviceSeekPenaltyProperty,
        QueryType: PropertyStandardQuery,
        AdditionalParameters: [0],
    };
    let mut descriptor = DEVICE_SEEK_PENALTY_DESCRIPTOR::default();
    let mut returned = 0u32;
    // SAFETY: input/output buffers are sized from their Rust types and live for
    // the synchronous DeviceIoControl call.
    let result = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_STORAGE_QUERY_PROPERTY,
            Some(&query as *const _ as *const c_void),
            size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            Some(&mut descriptor as *mut _ as *mut c_void),
            size_of::<DEVICE_SEEK_PENALTY_DESCRIPTOR>() as u32,
            Some(&mut returned),
            None,
        )
    };
    // SAFETY: handle opened above.
    let _ = unsafe { CloseHandle(handle) };
    result.ok().map(|_| descriptor.IncursSeekPenalty)
}

fn remote_name_for_drive(letter_colon: &str) -> Option<String> {
    let mut buffer = [0u16; 1024];
    let mut size = buffer.len() as u32;
    let wide_name = wide_str(letter_colon);
    // SAFETY: buffer is writable and size is its length in UTF-16 units.
    let status = unsafe {
        WNetGetConnectionW(
            PCWSTR(wide_name.as_ptr()),
            Some(PWSTR(buffer.as_mut_ptr())),
            &mut size,
        )
    };
    if status.0 != 0 {
        return None;
    }
    let text = trimmed_wide(&buffer);
    (!text.is_empty()).then_some(text)
}

fn volume_information(root: &str) -> (String, String, bool) {
    let wide_root = wide_str(root);
    let mut volume = [0u16; 261];
    let mut filesystem = [0u16; 261];
    let mut flags = 0u32;
    // SAFETY: output buffers outlive the call and sizes match array lengths.
    let ok = unsafe {
        GetVolumeInformationW(
            PCWSTR(wide_root.as_ptr()),
            Some(&mut volume),
            None,
            None,
            Some(&mut flags),
            Some(&mut filesystem),
        )
    }
    .is_ok();
    if !ok {
        return (String::new(), String::new(), false);
    }
    (
        trimmed_wide(&volume),
        trimmed_wide(&filesystem),
        (flags & FILE_READ_ONLY_VOLUME) != 0,
    )
}

fn drive_from_scope(index: u32) -> Option<DriveInfo> {
    let letter = (b'A' + index as u8) as char;
    let root = format!("{letter}:\\");
    let wide_root = wide_str(&root);
    // SAFETY: NUL-terminated root path.
    let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) };
    if drive_type == 0 || drive_type == 1 {
        return None;
    }
    let kind = match drive_type {
        2 => "removable",
        3 => "fixed",
        4 => "network",
        5 => "optical",
        6 => "ramdisk",
        _ => "unknown",
    };
    let (volume, filesystem, read_only) = volume_information(&root);
    let mut free_available = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    // SAFETY: output pointers reference stack variables.
    let has_space = unsafe {
        GetDiskFreeSpaceExW(
            PCWSTR(wide_root.as_ptr()),
            Some(&mut free_available),
            Some(&mut total),
            Some(&mut total_free),
        )
    }
    .is_ok()
        && total > 0;
    let default_label = match kind {
        "fixed" => "Local Disk",
        "removable" => "Removable Disk",
        "network" => "Network Drive",
        "optical" => "DVD Drive",
        "ramdisk" => "RAM Disk",
        _ => "Drive",
    };
    let (media_type, network_remote) = if drive_type == 4 {
        (
            "network".to_string(),
            remote_name_for_drive(&format!("{letter}:")),
        )
    } else if drive_type == 5 {
        ("optical".to_string(), None)
    } else if drive_type == 2 {
        ("removable".to_string(), None)
    } else if drive_type == 6 {
        ("ssd".to_string(), None)
    } else if drive_type == 3 {
        let media = match query_seek_penalty(letter) {
            Some(true) => "hdd",
            Some(false) => "ssd",
            None => "unknown",
        };
        (media.to_string(), None)
    } else {
        ("unknown".to_string(), None)
    };
    let name = if volume.is_empty() {
        network_remote
            .as_deref()
            .and_then(|remote| remote.rsplit('\\').next())
            .filter(|part| !part.is_empty())
            .unwrap_or(default_label)
            .to_string()
    } else {
        volume
    };
    let label = format!("{name} ({letter}:)");
    let mount_label = format!("{letter}:");
    let detail = if has_space {
        Some(format!(
            "{} free of {}",
            human_bytes(free_available),
            human_bytes(total)
        ))
    } else if drive_type == 5 {
        Some("No media".to_string())
    } else {
        network_remote.clone()
    };
    let ejectable = matches!(drive_type, 2 | 5);
    let can_unmount = ejectable || drive_type == 4;
    Some(DriveInfo {
        id: root.clone(),
        label,
        name,
        mount_point: root,
        mount_label,
        fs_type: filesystem,
        kind: kind.to_string(),
        media_type,
        device: network_remote
            .clone()
            .unwrap_or_else(|| format!(r"\\.\{letter}:")),
        total_bytes: has_space.then_some(total),
        free_bytes: has_space.then_some(free_available),
        read_only,
        removable: drive_type == 2,
        optical: drive_type == 5,
        network: drive_type == 4,
        ejectable,
        can_unmount,
        can_mount: false,
        mount_state: "mounted".to_string(),
        source: "win32".to_string(),
        detail,
    })
}

pub fn list_drives_impl() -> Vec<DriveInfo> {
    // SAFETY: no pointers; returns a bitmask of available drive letters.
    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();
    for index in 0..26u32 {
        if mask & (1 << index) == 0 {
            continue;
        }
        if let Some(drive) = drive_from_scope(index) {
            drives.push(drive);
        }
    }
    drives
}

pub fn get_drive_impl(id: &str) -> Option<DriveInfo> {
    let normalized = id.trim();
    list_drives_impl().into_iter().find(|drive| {
        drive.id.eq_ignore_ascii_case(normalized)
            || drive.mount_point.eq_ignore_ascii_case(normalized)
            || drive.mount_label.eq_ignore_ascii_case(normalized)
            || drive
                .mount_label
                .eq_ignore_ascii_case(normalized.trim_end_matches('\\'))
    })
}

fn drive_letter_of(drive: &DriveInfo) -> Option<char> {
    let bytes = drive.mount_point.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Some((bytes[0] as char).to_ascii_uppercase());
    }
    None
}

fn fixed_drive_error(action: &str, location: &str) -> KestrelError {
    KestrelError::unsupported(format!(
        "Fixed drives cannot {action} safely. Only removable/optical media and network drives support this action."
    ))
    .with_location(location.to_string())
}

pub fn mount_drive_impl(_id: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Windows does not expose unmounted drives for in-app mounting. Use Mount ISO/VHD for disc images, or Map Network Drive for network shares.",
    ))
}

pub fn unmount_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = get_drive_impl(id).ok_or_else(|| {
        KestrelError::not_found("The drive could not be found.").with_location(id)
    })?;
    if drive.network {
        return disconnect_network_impl(&drive.mount_point);
    }
    if drive.ejectable {
        return eject_network_or_media(&drive);
    }
    Err(fixed_drive_error("be unmounted", &drive.mount_point))
}

pub fn eject_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = get_drive_impl(id).ok_or_else(|| {
        KestrelError::not_found("The drive could not be found.").with_location(id)
    })?;
    if drive.network {
        return disconnect_network_impl(&drive.mount_point);
    }
    if !drive.ejectable {
        return Err(fixed_drive_error("be ejected", &drive.mount_point));
    }
    eject_network_or_media(&drive)
}

fn eject_network_or_media(drive: &DriveInfo) -> Result<(), KestrelError> {
    let Some(letter) = drive_letter_of(drive) else {
        return Err(
            KestrelError::unsupported("This volume has no drive letter to eject.")
                .with_location(drive.mount_point.clone()),
        );
    };
    let device = format!(r"\\.\{letter}:");
    let wide_device = wide_str(&device);
    // SAFETY: NUL-terminated device path; handle closed below.
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wide_device.as_ptr()),
            GENERIC_READ_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
    }
    .map_err(|error| {
        let code = error.code().0 as u32 & 0xFFFF;
        network_error_for_code(code, Some(&drive.mount_point)).with_detail(error.to_string())
    })?;
    let mut returned = 0u32;
    if !drive.optical {
        // SAFETY: no input/output buffers required for volume lock/dismount.
        let lock = unsafe {
            DeviceIoControl(
                handle,
                FSCTL_LOCK_VOLUME,
                None,
                0,
                None,
                0,
                Some(&mut returned),
                None,
            )
        };
        if let Err(error) = lock {
            // SAFETY: handle opened above.
            let _ = unsafe { CloseHandle(handle) };
            let code = error.code().0 as u32 & 0xFFFF;
            return Err(network_error_for_code(code, Some(&drive.mount_point))
                .with_detail(error.to_string()));
        }
        // SAFETY: no input/output buffers required for volume dismount.
        let _ = unsafe {
            DeviceIoControl(
                handle,
                FSCTL_DISMOUNT_VOLUME,
                None,
                0,
                None,
                0,
                Some(&mut returned),
                None,
            )
        };
    }
    // SAFETY: no input/output buffers required for media ejection.
    let eject = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_STORAGE_EJECT_MEDIA,
            None,
            0,
            None,
            0,
            Some(&mut returned),
            None,
        )
    };
    // SAFETY: handle opened above.
    let _ = unsafe { CloseHandle(handle) };
    eject.map_err(|error| {
        let code = error.code().0 as u32 & 0xFFFF;
        let mapped = match code {
            21 | 1117 => KestrelError::not_found("No media is present in the drive.")
                .with_location(drive.mount_point.clone()),
            32 | 33 => KestrelError::new(
                kestrel_core::ErrorCode::FileInUse,
                "The drive is in use. Close open files or programs and try again.",
            )
            .with_location(drive.mount_point.clone()),
            _ => network_error_for_code(code, Some(&drive.mount_point)),
        };
        mapped.with_detail(error.to_string())
    })
}

pub fn drive_tools_impl(id: &str) -> Vec<DriveToolInfo> {
    let Some(drive) = get_drive_impl(id) else {
        return Vec::new();
    };
    let network = drive.network;
    let optical = drive.optical;
    let tool = |id: &str,
                label: &str,
                description: &str,
                destructive: bool,
                available: bool,
                reason: Option<&str>| DriveToolInfo {
        id: id.to_string(),
        label: label.to_string(),
        description: description.to_string(),
        destructive,
        available,
        unavailable_reason: reason.map(str::to_string),
    };
    vec![
        tool(
            "format",
            "Format…",
            "Opens Windows' native Format dialog with its own confirmation. Kestrel never formats a volume directly.",
            true,
            !network && !optical,
            if network {
                Some("Network drives cannot be formatted by Windows.")
            } else if optical {
                Some("Optical media is read-only.")
            } else {
                None
            },
        ),
        tool(
            "optimize",
            "Optimize / TRIM…",
            "Opens the native Optimize Drives window (defrag/TRIM).",
            false,
            !network && !optical,
            if network || optical {
                Some("Optimize Drives only supports local volumes.")
            } else {
                None
            },
        ),
        tool(
            "bitlocker",
            "BitLocker…",
            "Opens the native BitLocker Drive Encryption control panel.",
            false,
            !network && !optical,
            if network || optical {
                Some("BitLocker is only available for local volumes.")
            } else {
                None
            },
        ),
        tool(
            "share",
            "Share / Sharing properties…",
            "Opens the native drive Properties dialog (Sharing).",
            false,
            !optical,
            if optical {
                Some("Optical media cannot be shared.")
            } else {
                None
            },
        ),
        tool(
            "defender",
            "Scan with Microsoft Defender…",
            "Runs Microsoft Defender's scan on the drive using the installed native scanner.",
            false,
            !network,
            if network {
                Some("Microsoft Defender does not scan network drives.")
            } else {
                None
            },
        ),
        tool(
            "checkdisk",
            "Check disk…",
            "Opens a console running the read-only chkdsk scan for this volume.",
            false,
            !network && !optical,
            if network || optical {
                Some("Check disk is only available for local volumes.")
            } else {
                None
            },
        ),
    ]
}

pub fn run_drive_tool_impl(id: &str, tool_id: &str, owner_hwnd: usize) -> Result<(), KestrelError> {
    let drive = get_drive_impl(id).ok_or_else(|| {
        KestrelError::not_found("The drive could not be found.").with_location(id)
    })?;
    if let Some(tool) = drive_tools_impl(id)
        .into_iter()
        .find(|tool| tool.id == tool_id)
    {
        if !tool.available {
            return Err(KestrelError::unsupported(
                tool.unavailable_reason
                    .unwrap_or_else(|| "This drive tool is not available.".to_string()),
            )
            .with_location(drive.mount_point.clone()));
        }
    } else {
        return Err(KestrelError::invalid_input("Unknown drive tool."));
    }
    let root = PathBuf::from(&drive.mount_point);
    let letter = drive_letter_of(&drive)
        .ok_or_else(|| KestrelError::invalid_input("The drive has no drive letter."))?;
    let letter_colon = format!("{letter}:");
    match tool_id {
        "format" => execute_shell_verb(&root, "format", owner_hwnd),
        "optimize" => {
            let exe = which("dfrgui.exe").unwrap_or_else(|| PathBuf::from("dfrgui.exe"));
            spawn_detached(&exe, &[], false)
        }
        "bitlocker" => {
            let control = which("control.exe").unwrap_or_else(|| PathBuf::from("control.exe"));
            spawn_detached(
                &control,
                &["/name", "Microsoft.BitLockerDriveEncryption"],
                false,
            )
        }
        "share" => {
            if let Err(primary) = crate::open_native_properties(&root, Some("Sharing"), owner_hwnd)
            {
                execute_shell_verb(&root, "properties", owner_hwnd).map_err(|fallback| {
                    KestrelError::internal(format!(
                        "Could not open drive sharing properties: {} ({fallback})",
                        primary.message
                    ))
                    .with_location(drive.mount_point.clone())
                })
            } else {
                Ok(())
            }
        }
        "defender" => {
            let program_files = std::env::var_os("ProgramFiles")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
            let candidates = [
                program_files.join(r"Windows Defender\MpCmdRun.exe"),
                program_files.join(r"Windows Defender Platform\MpCmdRun.exe"),
            ];
            let Some(exe) = candidates.iter().find(|candidate| candidate.is_file()) else {
                return Err(KestrelError::not_found(
                    "Microsoft Defender's command-line scanner (MpCmdRun.exe) was not found. Open Windows Security to run a scan.",
                )
                .with_location(drive.mount_point.clone()));
            };
            let mut child = Command::new(exe)
                .arg("-Scan")
                .arg("-ScanType")
                .arg("3")
                .arg("-File")
                .arg(&drive.mount_point)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|error| {
                    KestrelError::from_io(&error, Some(exe)).with_detail(error.to_string())
                })?;
            // Reap in the background so the scanner does not become a zombie.
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(())
        }
        "checkdisk" => {
            let cmd = which("cmd.exe").unwrap_or_else(|| PathBuf::from("cmd.exe"));
            spawn_detached(
                &cmd,
                &[
                    "/C",
                    "start",
                    "",
                    "cmd.exe",
                    "/K",
                    "chkdsk.exe",
                    &letter_colon,
                ],
                true,
            )
        }
        other => Err(KestrelError::invalid_input(format!(
            "Unknown drive tool: {other}"
        ))),
    }
}

fn spawn_detached(exe: &Path, args: &[&str], _console: bool) -> Result<(), KestrelError> {
    let mut command = Command::new(exe);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(exe)).with_detail(error.to_string()))
}

fn execute_shell_verb(path: &Path, verb: &str, owner_hwnd: usize) -> Result<(), KestrelError> {
    let wide_verb = wide_str(verb);
    let wide_file = wide(path);
    // SAFETY: strings are NUL-terminated and live through the call.
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST,
        hwnd: hwnd(owner_hwnd),
        lpVerb: PCWSTR(wide_verb.as_ptr()),
        lpFile: PCWSTR(wide_file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: valid SHELLEXECUTEINFOW.
    unsafe { ShellExecuteExW(&mut info) }.map_err(|error| {
        KestrelError::internal(format!("Windows shell verb '{verb}' failed: {error}"))
            .with_location(path.display().to_string())
    })
}

pub fn mount_disk_image_impl(path: &Path) -> Result<(), KestrelError> {
    if !path.is_file() {
        return Err(
            KestrelError::not_found("The disc image file could not be found.")
                .with_location(path.display().to_string()),
        );
    }
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "iso" | "vhd" | "vhdx" | "img") {
        return Err(KestrelError::invalid_input(
            "Choose an ISO, VHD, VHDX or IMG disc image.",
        ));
    }
    let powershell = which("powershell.exe").unwrap_or_else(|| PathBuf::from("powershell.exe"));
    // The image path is passed through the environment, never interpolated
    // into a shell command string.
    let script = "$ErrorActionPreference='Stop'; Mount-DiskImage -ImagePath $env:KESTREL_IMAGE_PATH -ErrorAction Stop | Out-Null";
    let output = Command::new(&powershell)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .env("KESTREL_IMAGE_PATH", path)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::piped())
        .stdout(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&powershell)))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(KestrelError::internal(
            "Windows could not mount the disc image. The image may be corrupt, in use or unsupported by this Windows build.",
        )
        .with_detail(stderr)
        .with_location(path.display().to_string()))
    }
}

use std::os::windows::process::CommandExt;

// ---------------------------------------------------------------------------
// Network discovery and connections
// ---------------------------------------------------------------------------

fn normalize_network_input(input: &str) -> Result<String, KestrelError> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input("Enter a network path."));
    }
    let candidate = if trimmed.to_ascii_lowercase().starts_with("smb://") {
        smb_uri_to_unc(trimmed)
            .ok_or_else(|| KestrelError::invalid_input("That smb:// address is not valid."))?
    } else {
        trimmed.to_string()
    };
    if !candidate.starts_with(r"\\") || candidate.starts_with(r"\\?\") {
        return Err(KestrelError::invalid_input(
            "Enter a UNC path such as \\\\server\\share or an smb:// address.",
        ));
    }
    path_rules::normalize_local_path(&candidate)
}

pub fn resolve_network_input_impl(input: &str) -> Result<NetworkConnection, KestrelError> {
    let normalized = normalize_network_input(input)?;
    let path = PathBuf::from(&normalized);
    let meta = fs::metadata(&path).map_err(|error| map_io_error(&error, &path))?;
    if !meta.is_dir() {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::NotADirectory,
            "The network location is not a folder.",
        )
        .with_location(normalized));
    }
    Ok(NetworkConnection {
        id: normalized.clone(),
        uri: normalized.clone(),
        local_path: normalized.clone(),
        display: normalized,
        mapped_drive: false,
        remembered: false,
        detail: None,
    })
}

fn net_resource_for(
    local_name: Option<&mut Vec<u16>>,
    remote: &mut Vec<u16>,
    scope: windows::Win32::NetworkManagement::WNet::NET_RESOURCE_SCOPE,
    res_type: windows::Win32::NetworkManagement::WNet::NET_RESOURCE_TYPE,
) -> NETRESOURCEW {
    let local_ptr = match local_name {
        Some(local) => PWSTR(local.as_mut_ptr()),
        None => PWSTR::null(),
    };
    NETRESOURCEW {
        dwScope: scope,
        dwType: res_type,
        dwDisplayType: 0,
        dwUsage: 0,
        lpLocalName: local_ptr,
        lpRemoteName: PWSTR(remote.as_mut_ptr()),
        lpComment: PWSTR::null(),
        lpProvider: PWSTR::null(),
    }
}

pub fn connect_network_impl(
    request: &NetworkConnectionRequest,
    _owner_hwnd: usize,
) -> Result<NetworkConnection, KestrelError> {
    let remote = normalize_network_input(&request.uri)?;
    let drive_letter = match request.drive_letter.as_deref() {
        Some(letter) if !letter.trim().is_empty() => Some(normalize_drive_letter(letter)?),
        _ => None,
    };
    let mut remote_wide = wide_str(&remote);
    let mut local_wide = drive_letter.as_deref().map(wide_str);
    let resource = net_resource_for(
        local_wide.as_mut(),
        &mut remote_wide,
        RESOURCE_GLOBALNET,
        RESOURCETYPE_DISK,
    );
    let username = request
        .username
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(wide_str);
    let password = request.password.as_deref().map(wide_str);
    let has_credentials = username.is_some() || password.is_some();
    let mut flags = if request.remember {
        NET_CONNECT_FLAGS(0)
    } else {
        CONNECT_TEMPORARY
    };
    if request.remember && has_credentials {
        flags |= CONNECT_CMD_SAVECRED;
    }
    // SAFETY: all pointers reference NUL-terminated buffers that outlive the call.
    let status = unsafe {
        WNetAddConnection2W(
            &resource,
            password
                .as_ref()
                .map(|value| PCWSTR(value.as_ptr()))
                .unwrap_or_else(PCWSTR::null),
            username
                .as_ref()
                .map(|value| PCWSTR(value.as_ptr()))
                .unwrap_or_else(PCWSTR::null),
            flags,
        )
    };
    if status.0 != 0 {
        return Err(network_error_for_code(status.0, Some(&remote)));
    }
    let (local_path, id, detail) = if let Some(letter) = &drive_letter {
        (
            format!("{letter}\\"),
            format!("{letter}\\"),
            Some(format!("Mapped network drive {letter}")),
        )
    } else {
        (remote.clone(), remote.clone(), None)
    };
    Ok(NetworkConnection {
        id,
        uri: remote.clone(),
        local_path,
        display: remote,
        mapped_drive: drive_letter.is_some(),
        remembered: request.remember,
        detail,
    })
}

pub fn disconnect_network_impl(id: &str) -> Result<(), KestrelError> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input("A connection id is required."));
    }
    let name = if trimmed.len() >= 2
        && trimmed.as_bytes()[0].is_ascii_alphabetic()
        && trimmed.as_bytes()[1] == b':'
    {
        format!("{}:", (trimmed.as_bytes()[0] as char).to_ascii_uppercase())
    } else {
        normalize_network_input(trimmed)?
    };
    let wide_name = wide_str(&name);
    // SAFETY: NUL-terminated name; WNetCancelConnection2W blocks briefly at
    // worst and forces disconnect so open handles return an error to callers.
    let status =
        unsafe { WNetCancelConnection2W(PCWSTR(wide_name.as_ptr()), NET_CONNECT_FLAGS(0), true) };
    if status.0 == 0 {
        Ok(())
    } else {
        Err(network_error_for_code(status.0, Some(&name)))
    }
}

fn enumerate_network_resources(server: Option<&str>) -> Result<Vec<NetworkResource>, u32> {
    let mut handle = HANDLE::default();
    let mut server_wide;
    let open_status = if let Some(server) = server {
        let normalized = normalize_network_input(server).map_err(|error| {
            let code = error
                .detail
                .as_deref()
                .and_then(|detail| detail.rsplit(' ').next())
                .and_then(|value| value.parse::<u32>().ok())
                .unwrap_or(53);
            code
        })?;
        server_wide = wide_str(&normalized);
        let resource = net_resource_for(
            None,
            &mut server_wide,
            RESOURCE_GLOBALNET,
            RESOURCETYPE_DISK,
        );
        // SAFETY: valid NETRESOURCEW and output handle; handle closed below.
        unsafe {
            WNetOpenEnumW(
                RESOURCE_GLOBALNET,
                RESOURCETYPE_DISK,
                RESOURCEUSAGE_CONNECTABLE,
                Some(&resource as *const NETRESOURCEW),
                &mut handle,
            )
        }
    } else {
        // SAFETY: context-level enumeration with no resource struct; handle
        // is closed below.
        unsafe {
            WNetOpenEnumW(
                RESOURCE_CONTEXT,
                RESOURCETYPE_ANY,
                WNET_OPEN_ENUM_USAGE(0),
                None,
                &mut handle,
            )
        }
    };
    if open_status.0 != 0 {
        return Err(open_status.0);
    }
    let mut out: Vec<NetworkResource> = Vec::new();
    let mut buffer_words = vec![0usize; 4096]; // 32 KiB, pointer aligned
    const MAX_ENTRIES_PER_CALL: u32 = 64;
    let mut iterations = 0usize;
    loop {
        if iterations > 64 || out.len() >= 256 {
            break;
        }
        iterations += 1;
        let mut count = MAX_ENTRIES_PER_CALL;
        let mut size = (buffer_words.len() * size_of::<usize>()) as u32;
        // SAFETY: buffer is pointer-aligned, sized in bytes and writable.
        let status = unsafe {
            WNetEnumResourceW(
                handle,
                &mut count,
                buffer_words.as_mut_ptr() as *mut c_void,
                &mut size,
            )
        };
        let fetched = count.min(MAX_ENTRIES_PER_CALL) as usize;
        let stride = size_of::<NETRESOURCEW>();
        for index in 0..fetched {
            // SAFETY: WNetEnumResource fills an array of NETRESOURCEW at the
            // start of the buffer; read_unaligned is safe for the buffer.
            let resource = unsafe {
                std::ptr::read_unaligned(
                    (buffer_words.as_ptr() as *const u8).add(index * stride) as *const NETRESOURCEW
                )
            };
            let remote = read_pwstr(resource.lpRemoteName);
            let comment = read_pwstr(resource.lpComment);
            let Some(remote) = remote else {
                continue;
            };
            let normalized = remote.replace('/', "\\");
            let trimmed = normalized.trim_end_matches('\\').to_string();
            if trimmed.is_empty() {
                continue;
            }
            let parts: Vec<&str> = trimmed
                .trim_start_matches('\\')
                .split('\\')
                .filter(|part| !part.is_empty())
                .collect();
            if parts.is_empty() {
                continue;
            }
            let is_share =
                parts.len() >= 2 || matches!(resource.dwDisplayType, RESOURCEDISPLAYTYPE_SHARE);
            let kind = if is_share || server.is_some() {
                "share"
            } else {
                "server"
            };
            let name = parts.last().copied().unwrap_or("").to_string();
            if out
                .iter()
                .any(|item| item.path.eq_ignore_ascii_case(&trimmed))
            {
                continue;
            }
            out.push(NetworkResource {
                id: trimmed.to_lowercase(),
                name,
                path: trimmed,
                kind: kind.to_string(),
                comment,
                is_container: kind == "server",
            });
        }
        if status.0 == 0 {
            continue;
        }
        if status.0 == 259 {
            break;
        }
        if status.0 == 234 {
            continue;
        }
        // SAFETY: handle opened above.
        let _ = unsafe { WNetCloseEnum(handle) };
        return Err(status.0);
    }
    // SAFETY: handle opened above.
    let _ = unsafe { WNetCloseEnum(handle) };
    out.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

pub fn discover_network_impl(server: Option<&str>) -> NetworkDiscovery {
    match enumerate_network_resources(server) {
        Ok(resources) => NetworkDiscovery {
            available: true,
            resources,
            message: None,
            source: "wnet".to_string(),
        },
        Err(code) => {
            let error = network_error_for_code(code, server);
            NetworkDiscovery {
                available: false,
                resources: Vec::new(),
                message: Some(error.message),
                source: "wnet".to_string(),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Cloud root detection and status
// ---------------------------------------------------------------------------

fn reg_enum_subkeys(root: HKEY, subkey: &str) -> Vec<String> {
    let wide_key = wide_str(subkey);
    let mut key = HKEY::default();
    // SAFETY: valid NUL-terminated subkey; key closed below.
    let opened =
        unsafe { RegOpenKeyExW(root, PCWSTR(wide_key.as_ptr()), None, KEY_READ, &mut key) };
    if opened.is_err() {
        return Vec::new();
    }
    let mut names = Vec::new();
    let mut index = 0u32;
    loop {
        let mut buffer = [0u16; 512];
        let mut len = buffer.len() as u32;
        // SAFETY: key valid and buffer sized for the API.
        let status = unsafe {
            RegEnumKeyExW(
                key,
                index,
                Some(PWSTR(buffer.as_mut_ptr())),
                &mut len,
                None,
                None,
                None,
                None,
            )
        };
        if status.is_err() {
            break;
        }
        names.push(String::from_utf16_lossy(&buffer[..len as usize]));
        index += 1;
        if index > 256 {
            break;
        }
    }
    // SAFETY: closes key opened above.
    let _ = unsafe { RegCloseKey(key) };
    names
}

fn reg_query_string_value(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
    let wide_key = wide_str(subkey);
    let mut key = HKEY::default();
    // SAFETY: valid NUL-terminated subkey; key closed below.
    let opened =
        unsafe { RegOpenKeyExW(root, PCWSTR(wide_key.as_ptr()), None, KEY_READ, &mut key) };
    if opened.is_err() {
        return None;
    }
    let wide_value = value_name.map(wide_str);
    let name_ptr = wide_value
        .as_ref()
        .map(|buffer| PCWSTR(buffer.as_ptr()))
        .unwrap_or_else(PCWSTR::null);
    let mut kind = REG_VALUE_TYPE::default();
    let mut size = 0u32;
    // SAFETY: sizing query; key valid.
    let status =
        unsafe { RegQueryValueExW(key, name_ptr, None, Some(&mut kind), None, Some(&mut size)) };
    if status.is_err() || size == 0 || size > 32 * 1024 {
        // SAFETY: closes key opened above.
        let _ = unsafe { RegCloseKey(key) };
        return None;
    }
    let mut buffer = vec![0u8; size as usize];
    // SAFETY: buffer sized from the query above.
    let status = unsafe {
        RegQueryValueExW(
            key,
            name_ptr,
            None,
            Some(&mut kind),
            Some(buffer.as_mut_ptr()),
            Some(&mut size),
        )
    };
    // SAFETY: closes key opened above.
    let _ = unsafe { RegCloseKey(key) };
    if status.is_err() || kind != REG_SZ {
        return None;
    }
    let units: Vec<u16> = buffer
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .take_while(|unit| *unit != 0)
        .collect();
    let text = String::from_utf16_lossy(&units).trim().to_string();
    (!text.is_empty()).then_some(text)
}

#[allow(clippy::too_many_arguments)]
fn push_cloud_candidate(
    roots: &mut Vec<CloudRoot>,
    provider: &str,
    label: &str,
    kind: &str,
    icon: &str,
    path: PathBuf,
    web_url: Option<&str>,
    detail: Option<&str>,
    source: &str,
) {
    let text = path.to_string_lossy().trim().to_string();
    if text.is_empty() {
        return;
    }
    let exists = Path::new(&text).is_dir();
    roots.push(CloudRoot {
        id: cloud_root_id(provider, &text),
        provider: provider.to_string(),
        label: label.to_string(),
        path: text,
        kind: kind.to_string(),
        icon: icon.to_string(),
        exists,
        hidden: false,
        web_url: web_url.map(str::to_string),
        detail: detail.map(str::to_string),
        source: source.to_string(),
    });
}

fn add_onedrive_from_env(roots: &mut Vec<CloudRoot>, name: &str, business: bool) {
    if let Some(path) = std::env::var_os(name).filter(|value| !value.is_empty()) {
        push_cloud_candidate(
            roots,
            if business {
                "onedrive-business"
            } else {
                "onedrive"
            },
            if business {
                "OneDrive for Business"
            } else {
                "OneDrive"
            },
            if business { "business" } else { "personal" },
            "onedrive",
            PathBuf::from(path),
            Some("https://onedrive.live.com/"),
            Some("Managed by the OneDrive sync client."),
            "env",
        );
    }
}

fn add_dropbox_roots(roots: &mut Vec<CloudRoot>, info_json: &Path) {
    let Ok(text) = fs::read_to_string(info_json) else {
        return;
    };
    for (kind, path) in parse_dropbox_info_json(&text) {
        let business = kind == "business" || kind == "team";
        push_cloud_candidate(
            roots,
            "dropbox",
            if business {
                "Dropbox (Work)"
            } else {
                "Dropbox"
            },
            if business { "business" } else { "personal" },
            "dropbox",
            PathBuf::from(path),
            Some("https://www.dropbox.com/home"),
            Some("Managed by the Dropbox desktop client."),
            "config",
        );
    }
}

fn add_nextcloud_roots(
    roots: &mut Vec<CloudRoot>,
    provider: &str,
    label: &str,
    icon: &str,
    config: &Path,
) {
    let Ok(text) = fs::read_to_string(config) else {
        return;
    };
    for path in parse_nextcloud_config(&text) {
        push_cloud_candidate(
            roots,
            provider,
            label,
            "personal",
            icon,
            PathBuf::from(path),
            None,
            Some("Sync folder configured in the desktop client."),
            "config",
        );
    }
}

pub fn detect_cloud_roots_impl() -> Vec<CloudRoot> {
    let mut roots: Vec<CloudRoot> = Vec::new();
    let profile = std::env::var_os("USERPROFILE")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let app_data = std::env::var_os("APPDATA")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);

    // OneDrive env + registry accounts (handles relocated folders).
    add_onedrive_from_env(&mut roots, "OneDrive", false);
    add_onedrive_from_env(&mut roots, "OneDriveConsumer", false);
    add_onedrive_from_env(&mut roots, "OneDriveCommercial", true);
    for account in reg_enum_subkeys(HKEY_CURRENT_USER, r"Software\Microsoft\OneDrive\Accounts") {
        let subkey = format!(r"Software\Microsoft\OneDrive\Accounts\{account}");
        if let Some(folder) = reg_query_string_value(HKEY_CURRENT_USER, &subkey, Some("UserFolder"))
        {
            let business = account.to_ascii_lowercase().contains("business");
            push_cloud_candidate(
                &mut roots,
                if business {
                    "onedrive-business"
                } else {
                    "onedrive"
                },
                if business {
                    "OneDrive for Business"
                } else {
                    "OneDrive"
                },
                if business { "business" } else { "personal" },
                "onedrive",
                PathBuf::from(folder),
                Some("https://onedrive.live.com/"),
                Some("Managed by the OneDrive sync client."),
                "registry",
            );
        }
    }
    if let Some(profile) = &profile {
        let default_onedrive = profile.join("OneDrive");
        if default_onedrive.is_dir() {
            push_cloud_candidate(
                &mut roots,
                "onedrive",
                "OneDrive",
                "personal",
                "onedrive",
                default_onedrive,
                Some("https://onedrive.live.com/"),
                Some("Managed by the OneDrive sync client."),
                "known-folder",
            );
        }
        // iCloud for Windows: only shown when the client installed a sync root.
        let icloud = profile.join("iCloudDrive");
        if icloud.is_dir() {
            push_cloud_candidate(
                &mut roots,
                "icloud",
                "iCloud Drive",
                "icloud",
                "icloud",
                icloud,
                Some("https://www.icloud.com/iclouddrive/"),
                Some(
                    "Requires Apple's iCloud for Windows client and an Apple account. Kestrel only accesses the local sync folder and never asks for Apple credentials.",
                ),
                "known-folder",
            );
        }
        for (name, provider, label, icon) in [
            ("Nextcloud", "nextcloud", "Nextcloud", "nextcloud"),
            ("ownCloud", "owncloud", "ownCloud", "owncloud"),
        ] {
            let fallback = profile.join(name);
            if fallback.is_dir() {
                push_cloud_candidate(
                    &mut roots,
                    provider,
                    label,
                    "personal",
                    icon,
                    fallback,
                    None,
                    Some("Sync folder configured in the desktop client."),
                    "known-folder",
                );
            }
        }
        for (dir, label) in [
            ("Google Drive", "Google Drive"),
            ("GoogleDrive", "Google Drive"),
            ("My Drive", "Google Drive"),
        ] {
            let candidate = profile.join(dir);
            if candidate.is_dir() {
                push_cloud_candidate(
                    &mut roots,
                    "google-drive",
                    label,
                    "personal",
                    "google-drive",
                    candidate,
                    Some("https://drive.google.com/"),
                    Some("Managed by the Google Drive desktop client."),
                    "known-folder",
                );
            }
        }
        let dropbox_fallback = profile.join("Dropbox");
        if dropbox_fallback.is_dir() {
            push_cloud_candidate(
                &mut roots,
                "dropbox",
                "Dropbox",
                "personal",
                "dropbox",
                dropbox_fallback,
                Some("https://www.dropbox.com/home"),
                Some("Managed by the Dropbox desktop client."),
                "known-folder",
            );
        }
        for info in [
            local_app_data
                .as_ref()
                .map(|dir| dir.join("Dropbox").join("info.json")),
            app_data
                .as_ref()
                .map(|dir| dir.join("Dropbox").join("info.json")),
        ]
        .into_iter()
        .flatten()
        {
            add_dropbox_roots(&mut roots, &info);
        }
    }
    for base in [local_app_data.as_ref(), app_data.as_ref()]
        .into_iter()
        .flatten()
    {
        let nextcloud = base.join("Nextcloud").join("nextcloud.cfg");
        add_nextcloud_roots(
            &mut roots,
            "nextcloud",
            "Nextcloud",
            "nextcloud",
            &nextcloud,
        );
        let owncloud = base.join("ownCloud").join("owncloud.cfg");
        add_nextcloud_roots(&mut roots, "owncloud", "ownCloud", "owncloud", &owncloud);
    }
    if let Some(path) = std::env::var_os("GOOGLE_DRIVE_PATH").filter(|value| !value.is_empty()) {
        push_cloud_candidate(
            &mut roots,
            "google-drive",
            "Google Drive",
            "personal",
            "google-drive",
            PathBuf::from(path),
            Some("https://drive.google.com/"),
            Some("Managed by the Google Drive desktop client."),
            "env",
        );
    }
    dedupe_cloud_roots(roots)
}

pub fn cloud_file_status_impl(roots: &[CloudRoot], path: &Path) -> CloudFileStatus {
    let text = path.to_string_lossy().to_string();
    let root = cloud_root_for_path(roots, &text);
    // symlink_metadata avoids following reparse points / triggering hydration.
    let attrs = fs::symlink_metadata(path)
        .map(|meta| meta.file_attributes())
        .unwrap_or(0);
    cloud_status_from_windows_attributes(&text, attrs, root)
}

pub fn open_system_file_manager_impl(path: Option<&Path>) -> Result<(), KestrelError> {
    let explorer = which("explorer.exe").unwrap_or_else(|| PathBuf::from("explorer.exe"));
    let mut command = Command::new(&explorer);
    match path {
        Some(path) => {
            if !path.exists() {
                return Err(KestrelError::not_found("The folder could not be found.")
                    .with_location(path.display().to_string()));
            }
            command.arg(path);
        }
        None => {
            command.arg("shell:MyComputerFolder");
        }
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(&explorer)))
}

/// Exported for unit tests: converts an SMB URI for validation parity.
#[allow(dead_code)]
pub(crate) fn debug_network_normalize(input: &str) -> Result<String, KestrelError> {
    normalize_network_input(input)
}

#[allow(dead_code)]
pub(crate) fn debug_unc_to_smb(input: &str) -> Option<String> {
    unc_to_smb_uri(input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::ErrorCode;

    #[test]
    fn maps_network_errors_to_typed_envelopes() {
        assert_eq!(
            network_error_for_code(53, None).code,
            ErrorCode::NetworkUnavailable
        );
        assert!(network_error_for_code(53, None).retryable);
        assert_eq!(
            network_error_for_code(1326, None).code,
            ErrorCode::AccessDenied
        );
        assert_eq!(
            network_error_for_code(86, None).code,
            ErrorCode::AccessDenied
        );
        assert_eq!(network_error_for_code(67, None).code, ErrorCode::NotFound);
        assert_eq!(
            network_error_for_code(85, None).code,
            ErrorCode::AlreadyExists
        );
        assert_eq!(
            network_error_for_code(2401, None).code,
            ErrorCode::FileInUse
        );
        let located = network_error_for_code(1231, Some(r"\\server\share"));
        assert_eq!(located.location.as_deref(), Some(r"\\server\share"));
    }

    #[test]
    fn normalizes_smb_uri_and_rejects_bad_network_input() {
        assert_eq!(
            debug_network_normalize("smb://server/share").unwrap(),
            r"\\server\share"
        );
        assert!(debug_network_normalize("C:\\Users").is_err());
        assert!(normalize_drive_letter("q").is_ok());
        assert_eq!(
            debug_unc_to_smb(r"\\server\share\dir").as_deref(),
            Some("smb://server/share/dir")
        );
    }

    #[test]
    fn lists_windows_drives_with_capacity_and_types() {
        let drives = list_drives_impl();
        assert!(!drives.is_empty(), "Windows should expose at least C:");
        let system = drives
            .iter()
            .find(|drive| drive.mount_point.eq_ignore_ascii_case(r"C:\"))
            .expect("system drive present");
        assert_eq!(system.kind, "fixed");
        assert_eq!(system.source, "win32");
        assert!(system.mount_label.eq_ignore_ascii_case("C:"));
        assert!(system.total_bytes.unwrap_or(0) > 0);
        assert!(system.free_bytes.unwrap_or(0) <= system.total_bytes.unwrap_or(0));
        assert!(!system.ejectable);
        assert!(!system.can_unmount);
        let tools = drive_tools_impl(&system.id);
        assert!(tools
            .iter()
            .any(|tool| tool.id == "format" && tool.available));
        // Fixed drives reject eject/unmount with a clear explanation.
        let err = eject_drive_impl(&system.id).unwrap_err();
        assert_eq!(err.code, ErrorCode::ProviderUnsupported);
        let err = unmount_drive_impl(&system.id).unwrap_err();
        assert_eq!(err.code, ErrorCode::ProviderUnsupported);
    }

    #[test]
    fn detects_cloud_roots_without_fabricating_icloud() {
        let roots = detect_cloud_roots_impl();
        for root in &roots {
            assert!(!root.id.is_empty());
            assert!(!root.path.is_empty());
            if root.provider == "icloud" {
                assert!(
                    root.exists,
                    "iCloud must only be reported when its sync root exists"
                );
            }
        }
        let deduped = dedupe_cloud_roots(roots.clone());
        assert_eq!(deduped.len(), roots.len());
    }

    #[test]
    fn cloud_status_reads_real_attributes_for_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("local.txt");
        fs::write(&file, "x").unwrap();
        let root = CloudRoot {
            id: "onedrive:test".into(),
            provider: "onedrive".into(),
            label: "OneDrive".into(),
            path: dir.path().to_string_lossy().to_string(),
            kind: "personal".into(),
            icon: "onedrive".into(),
            exists: true,
            hidden: false,
            web_url: None,
            detail: None,
            source: "env".into(),
        };
        let status = cloud_file_status_impl(&[root], &file);
        assert!(status.cloud);
        assert_eq!(status.provider.as_deref(), Some("onedrive"));
        assert!(!status.online_only);
        let missing = cloud_file_status_impl(&[], &dir.path().join("nope.txt"));
        assert!(!missing.cloud);
    }

    #[test]
    fn mounts_reject_missing_and_wrong_image_extensions() {
        let dir = tempfile::tempdir().unwrap();
        let err = mount_disk_image_impl(&dir.path().join("missing.iso")).unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);
        let txt = dir.path().join("note.txt");
        fs::write(&txt, "x").unwrap();
        let err = mount_disk_image_impl(&txt).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidInput);
    }
}
