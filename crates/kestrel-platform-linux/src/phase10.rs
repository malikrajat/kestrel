//! Linux Phase 10 integration: drives (udisks2/lsblk/mountinfo), GNOME Disks
//! format delegation, SMB/GVFS network discovery/connect, cloud root detection
//! and best-effort cloud status.

use crate::xdg;
use kestrel_core::phase10::{
    cloud_root_for_path, cloud_root_id, dedupe_cloud_roots, insert_uri_username,
    parse_dropbox_info_json, parse_nextcloud_config, smb_uri_to_unc, strip_uri_password,
    unc_to_smb_uri, CloudFileStatus, CloudRoot, DriveInfo, DriveToolInfo, NetworkConnection,
    NetworkConnectionRequest, NetworkDiscovery, NetworkResource,
};
use kestrel_core::KestrelError;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub fn list_drives_impl() -> Vec<DriveInfo> {
    crate::mounts::list_drives()
}

pub fn get_drive_impl(id: &str) -> Option<DriveInfo> {
    let target = id.trim();
    list_drives_impl()
        .into_iter()
        .find(|drive| drive.id == target || drive.mount_point == target || drive.device == target)
}

pub fn mount_drive_impl(id: &str) -> Result<(), KestrelError> {
    crate::mounts::mount_volume(id)
}

pub fn unmount_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = get_drive_impl(id).ok_or_else(|| {
        KestrelError::not_found("The volume could not be found.").with_location(id)
    })?;
    if !drive.can_unmount && !drive.ejectable {
        return Err(KestrelError::unsupported(
            "This volume cannot be unmounted safely (it is a fixed system mount).",
        )
        .with_location(drive.mount_point));
    }
    crate::mounts::unmount_volume(&drive.id)
}

pub fn eject_drive_impl(id: &str) -> Result<(), KestrelError> {
    let drive = get_drive_impl(id).ok_or_else(|| {
        KestrelError::not_found("The volume could not be found.").with_location(id)
    })?;
    if !drive.ejectable {
        return Err(
            KestrelError::unsupported("Only removable or optical media can be ejected.")
                .with_location(drive.mount_point),
        );
    }
    crate::mounts::eject_volume(&drive.id)
}

pub fn drive_tools_impl(id: &str) -> Vec<DriveToolInfo> {
    let Some(drive) = get_drive_impl(id) else {
        return Vec::new();
    };
    let disks = xdg::which("gnome-disks");
    let available = disks.is_some() && drive.device.starts_with("/dev/");
    let reason = if disks.is_none() {
        Some(
            "GNOME Disks (gnome-disks) is not installed. Kestrel does not create filesystems directly; install gnome-disks or use your distribution's disk utility.",
        )
    } else {
        Some("This volume has no block device entry.")
    };
    vec![DriveToolInfo {
        id: "format".to_string(),
        label: "Open in Disks (Format…)…".to_string(),
        description:
            "Opens GNOME Disks for this device. Formatting and partitioning are confirmed by the OS/polkit dialog there; Kestrel never runs mkfs itself."
                .to_string(),
        destructive: true,
        available,
        unavailable_reason: if available {
            None
        } else {
            reason.map(str::to_string)
        },
    }]
}

pub fn run_drive_tool_impl(
    id: &str,
    tool_id: &str,
    _owner_hwnd: usize,
) -> Result<(), KestrelError> {
    if tool_id != "format" {
        return Err(KestrelError::invalid_input("Unknown drive tool."));
    }
    let drive = get_drive_impl(id).ok_or_else(|| {
        KestrelError::not_found("The volume could not be found.").with_location(id)
    })?;
    let Some(tool) = drive_tools_impl(id)
        .into_iter()
        .find(|tool| tool.id == tool_id)
    else {
        return Err(KestrelError::invalid_input("Unknown drive tool."));
    };
    if !tool.available {
        return Err(KestrelError::unsupported(
            tool.unavailable_reason
                .unwrap_or_else(|| "GNOME Disks is not available.".to_string()),
        )
        .with_location(drive.mount_point));
    }
    let disks = xdg::which("gnome-disks")
        .ok_or_else(|| KestrelError::unsupported("gnome-disks is not installed."))?;
    Command::new(&disks)
        .args(["--block-device", &drive.device])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(&disks)))
}

pub fn mount_disk_image_impl(_path: &Path) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Mounting ISO/VHD images through Kestrel is only available on Windows. On Linux use your desktop's disk image mounter.",
    ))
}

// ---------------------------------------------------------------------------
// GVFS/gio network integration
// ---------------------------------------------------------------------------

fn decode_gvfs_component(value: &str) -> String {
    // GVFS uses percent-like or backslash escapes in some daemon names;
    // handle common escapes without pulling in a URL crate.
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[index + 1..index + 3]) {
                if let Ok(value) = u8::from_str_radix(hex, 16) {
                    out.push(value);
                    index += 3;
                    continue;
                }
            }
        } else if bytes[index] == b'\\' && index + 3 < bytes.len() {
            if let Ok(octal) = std::str::from_utf8(&bytes[index + 1..index + 4]) {
                if let Ok(value) = u8::from_str_radix(octal, 8) {
                    out.push(value);
                    index += 4;
                    continue;
                }
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn valid_gio_uri(uri: &str) -> bool {
    let lower = uri.trim().to_ascii_lowercase();
    lower.starts_with("smb://")
        || lower.starts_with("sftp://")
        || lower.starts_with("dav://")
        || lower.starts_with("davs://")
        || lower.starts_with("nfs://")
}

fn normalize_network_uri(input: &str) -> Result<String, KestrelError> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input(
            "Enter a server address such as smb://server/share.",
        ));
    }
    if trimmed.starts_with(r"\\") && !trimmed.starts_with(r"\\?\") {
        return unc_to_smb_uri(trimmed)
            .ok_or_else(|| KestrelError::invalid_input("That network path is not valid."));
    }
    if valid_gio_uri(trimmed) {
        // Never keep an embedded `user:password@` userinfo component in the
        // normalized URI (it would otherwise be shown and persisted in recents).
        return Ok(strip_uri_password(trimmed));
    }
    Err(KestrelError::invalid_input(
        "Enter a server address such as smb://server/share (sftp:// and dav:// are also supported when GVFS provides them).",
    ))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UriParts {
    scheme: String,
    host: String,
    share: Option<String>,
    subpath: Vec<String>,
    username: Option<String>,
}

fn parse_gio_uri(uri: &str) -> Option<UriParts> {
    let (scheme, rest) = uri.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let mut segments = rest.split('/');
    let authority = segments.next()?;
    let (userinfo, hostport) = match authority.rsplit_once('@') {
        Some((user, host)) => (Some(user), host),
        None => (None, authority),
    };
    let host = hostport
        .rsplit_once(':')
        .map(|(host, _)| host)
        .unwrap_or(hostport)
        .to_string();
    if host.is_empty() {
        return None;
    }
    let username = userinfo
        .map(|value| decode_gvfs_component(value.split(':').next().unwrap_or(value)))
        .filter(|value| !value.is_empty());
    let mut parts = segments.filter(|part| !part.is_empty());
    let share = if scheme == "smb" {
        parts.next().map(decode_gvfs_component)
    } else {
        None
    };
    let subpath = parts.map(str::to_string).collect();
    Some(UriParts {
        scheme,
        host,
        share,
        subpath,
        username: username.and_then(|value| (!value.is_empty()).then_some(value)),
    })
}

fn service_prefix(scheme: &str) -> &'static str {
    match scheme {
        "smb" => "smb-share:",
        "sftp" => "sftp:",
        "dav" => "dav:",
        "davs" => "davs:",
        "nfs" => "nfs:",
        _ => "",
    }
}

fn gvfs_name_matches(entry_name: &str, parts: &UriParts) -> bool {
    let prefix = service_prefix(&parts.scheme);
    if prefix.is_empty() || !entry_name.starts_with(prefix) {
        return false;
    }
    let params = &entry_name[prefix.len()..];
    let mut map: HashMap<String, String> = HashMap::new();
    for pair in params.split(',') {
        if let Some((key, value)) = pair.split_once('=') {
            map.insert(key.to_ascii_lowercase(), decode_gvfs_component(value));
        }
    }
    let host_matches = map
        .get("host")
        .or_else(|| map.get("server"))
        .map(|host| host.eq_ignore_ascii_case(&parts.host))
        .unwrap_or(false);
    if !host_matches {
        return false;
    }
    if let Some(share) = &parts.share {
        let share_matches = map
            .get("share")
            .map(|value| value.eq_ignore_ascii_case(share))
            .unwrap_or(false);
        if !share_matches {
            return false;
        }
    }
    if let Some(username) = &parts.username {
        if let Some(value) = map.get("user") {
            if !value.eq_ignore_ascii_case(username) {
                return false;
            }
        }
    }
    true
}

fn gvfs_root_dir() -> Option<PathBuf> {
    if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR").filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(runtime).join("gvfs"));
    }
    // SAFETY: getuid has no preconditions and never fails.
    let uid = unsafe { libc::getuid() };
    Some(PathBuf::from(format!("/run/user/{uid}/gvfs")))
}

/// Finds the GVFS FUSE directory for a parsed URI (pure/testable with root).
pub fn find_gvfs_mount_dir(gvfs_root: &Path, uri: &str) -> Option<PathBuf> {
    let parts = parse_gio_uri(uri)?;
    let read = fs::read_dir(gvfs_root).ok()?;
    let mut candidates: Vec<PathBuf> = read
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|entry| entry.path())
        .collect();
    candidates.sort();
    for candidate in candidates {
        let name = candidate.file_name()?.to_string_lossy().to_string();
        if gvfs_name_matches(&name, &parts) {
            let mut local = candidate;
            for segment in &parts.subpath {
                local.push(decode_gvfs_component(segment));
            }
            return Some(local);
        }
    }
    None
}

fn gio_output_error(stderr: &str, stdout: &str) -> String {
    let stderr = stderr.trim();
    if !stderr.is_empty() {
        stderr.to_string()
    } else {
        stdout.trim().to_string()
    }
}

fn map_gio_error(output: &str, location: &str) -> KestrelError {
    let lower = output.to_ascii_lowercase();
    let error = if lower.contains("password")
        || lower.contains("authentication")
        || lower.contains("credential")
        || lower.contains("permission denied")
        || lower.contains("access denied")
        || lower.contains("not authorized")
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
        || lower.contains("could not connect")
    {
        KestrelError::new(
            kestrel_core::ErrorCode::NetworkUnavailable,
            "The network location is unreachable or offline.",
        )
        .retryable(true)
    } else if lower.contains("not found")
        || lower.contains("does not exist")
        || lower.contains("no such file")
    {
        KestrelError::not_found("The network location could not be found.")
    } else if lower.contains("not supported")
        || lower.contains("operation not supported")
        || lower.contains("backend")
    {
        KestrelError::unsupported(
            "The desktop's GVFS backend does not support this network protocol.",
        )
    } else {
        KestrelError::internal("The network operation failed.")
    };
    error
        .with_detail("gio-operation-failed")
        .with_location(location.to_string())
}

fn gio_binary() -> Result<PathBuf, KestrelError> {
    xdg::which("gio").ok_or_else(|| {
        KestrelError::unsupported(
            "GVFS (gio) is not installed. Install gvfs and gvfs-fuse to access network shares.",
        )
    })
}

fn gio_uri_accessible(uri: &str) -> bool {
    let Ok(gio) = gio_binary() else {
        return false;
    };
    Command::new(gio)
        .args(["info", "-a", "standard::name", uri])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn gio_mount_with_password(uri: &str, password: Option<&str>) -> Result<(), KestrelError> {
    let gio = gio_binary()?;
    let mut command = Command::new(&gio);
    command
        .args(["mount", uri])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(if password.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        });
    let mut child = command
        .spawn()
        .map_err(|error| KestrelError::from_io(&error, Some(&gio)))?;
    if let (Some(password), Some(mut stdin)) = (password, child.stdin.take()) {
        let _ = stdin.write_all(password.as_bytes());
        let _ = stdin.write_all(b"\n");
        drop(stdin);
    }
    let output = child
        .wait_with_output()
        .map_err(|error| KestrelError::from_io(&error, Some(&gio)))?;
    if output.status.success() {
        return Ok(());
    }
    let text = gio_output_error(
        &String::from_utf8_lossy(&output.stderr),
        &String::from_utf8_lossy(&output.stdout),
    );
    let lower = text.to_ascii_lowercase();
    if lower.contains("already mounted") {
        return Ok(());
    }
    Err(map_gio_error(&text, uri))
}

fn finish_connection(
    uri: &str,
    password: Option<&str>,
    remember: bool,
) -> Result<NetworkConnection, KestrelError> {
    if !gio_uri_accessible(uri) {
        gio_mount_with_password(uri, password)?;
    }
    if !gio_uri_accessible(uri) {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::NetworkUnavailable,
            "The network share mounted but is not accessible yet.",
        )
        .retryable(true)
        .with_location(uri.to_string()));
    }
    let root = gvfs_root_dir().ok_or_else(|| {
        KestrelError::unsupported(
            "Could not determine the GVFS runtime directory. Install gvfs-fuse.",
        )
    })?;
    let local = find_gvfs_mount_dir(&root, uri).ok_or_else(|| {
        KestrelError::unsupported(
            "The share was mounted with GVFS, but its FUSE folder could not be found. Install gvfs-fuse so network shares appear as local folders.",
        )
        .with_detail(format!("Looked under {}", root.display()))
        .with_location(uri.to_string())
    })?;
    let text = local.to_string_lossy().to_string();
    Ok(NetworkConnection {
        id: uri.to_string(),
        uri: uri.to_string(),
        local_path: text.clone(),
        display: uri.to_string(),
        mapped_drive: false,
        remembered: remember,
        detail: Some(format!("Mounted at {text}")),
    })
}

pub fn resolve_network_input_impl(input: &str) -> Result<NetworkConnection, KestrelError> {
    let uri = normalize_network_uri(input)?;
    let canonical = if uri.to_ascii_lowercase().starts_with("smb://") {
        // Validate/unify SMB URIs through the shared UNC round-trip helpers.
        if let Some(unc) = smb_uri_to_unc(&uri) {
            unc_to_smb_uri(&unc).unwrap_or(uri)
        } else {
            uri
        }
    } else {
        uri
    };
    finish_connection(&canonical, None, false)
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
    let uri = username
        .map(|username| insert_uri_username(&base, username))
        .unwrap_or(base);
    let password = request
        .password
        .as_deref()
        .filter(|value| !value.is_empty());
    finish_connection(&uri, password, request.remember)
}

pub fn disconnect_network_impl(connection_id: &str) -> Result<(), KestrelError> {
    let uri = normalize_network_uri(connection_id)?;
    let gio = gio_binary()?;
    let output = Command::new(&gio)
        .args(["mount", "-u", &uri])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&gio)))?;
    if output.status.success() {
        return Ok(());
    }
    let text = gio_output_error(
        &String::from_utf8_lossy(&output.stderr),
        &String::from_utf8_lossy(&output.stdout),
    );
    let lower = text.to_ascii_lowercase();
    if lower.contains("not mounted") || lower.contains("not found") {
        return Err(
            KestrelError::not_found("The network location is not mounted.").with_location(uri),
        );
    }
    Err(map_gio_error(&text, &uri))
}

// ---------------------------------------------------------------------------
// Network discovery parsers (testable, pure)
// ---------------------------------------------------------------------------

fn parse_uri_line(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    // `gio list` prints `<uri>: <display name>` (or just `<uri>`).
    let (uri, name) = match trimmed.split_once(": ") {
        Some((uri, name)) => (uri.trim(), name.trim()),
        None => {
            if trimmed.contains("://") {
                (trimmed, "")
            } else {
                return None;
            }
        }
    };
    let lower = uri.to_ascii_lowercase();
    if !(lower.starts_with("smb://")
        || lower.starts_with("sftp://")
        || lower.starts_with("dav://")
        || lower.starts_with("davs://")
        || lower.starts_with("nfs://"))
    {
        return None;
    }
    let label = if name.is_empty() {
        uri.trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or(uri)
            .to_string()
    } else {
        name.to_string()
    };
    Some((uri.to_string(), label))
}

fn resource_from_uri(uri: &str, label: &str, server_mode: bool) -> NetworkResource {
    let trimmed = uri.trim_end_matches('/');
    let normalized = trimmed.to_string();
    let parts = parse_gio_uri(&normalized);
    let host = parts.as_ref().map(|p| p.host.clone()).unwrap_or_default();
    let share = parts.as_ref().and_then(|p| p.share.clone());
    let kind = if share.is_some() || server_mode {
        "share"
    } else {
        "server"
    };
    NetworkResource {
        id: normalized.to_lowercase(),
        name: if label.trim().is_empty() {
            share.unwrap_or(host)
        } else {
            label.trim().to_string()
        },
        path: normalized,
        kind: kind.to_string(),
        comment: None,
        is_container: kind == "server",
    }
}

/// Parses `gio list network:///` output into server resources.
pub fn parse_gio_network_hosts(text: &str) -> Vec<NetworkResource> {
    let mut out: Vec<NetworkResource> = Vec::new();
    for line in text.lines() {
        let Some((uri, label)) = parse_uri_line(line) else {
            continue;
        };
        let resource = resource_from_uri(&uri, &label, false);
        if resource.kind == "server"
            && !out
                .iter()
                .any(|item| item.path.eq_ignore_ascii_case(&resource.path))
        {
            out.push(resource);
        }
    }
    out
}

/// Parses `gio list <server>` output into share resources.
pub fn parse_gio_server_shares(text: &str, server_uri: &str) -> Vec<NetworkResource> {
    let base = server_uri.trim_end_matches('/');
    let mut out: Vec<NetworkResource> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (uri, label) = if let Some((uri, label)) = parse_uri_line(trimmed) {
            (uri, label)
        } else {
            // Some gio builds print bare share names.
            let name = trimmed.trim_end_matches('/').trim();
            if name.is_empty() || name.contains(['\t']) {
                continue;
            }
            (format!("{base}/{name}"), name.to_string())
        };
        let lower = uri.to_ascii_lowercase();
        if !lower.starts_with(&base.to_ascii_lowercase()) {
            continue;
        }
        if parse_gio_uri(&uri).and_then(|parts| parts.share).is_none() {
            continue;
        }
        let resource = resource_from_uri(&uri, &label, true);
        if !out
            .iter()
            .any(|item| item.path.eq_ignore_ascii_case(&resource.path))
        {
            out.push(resource);
        }
    }
    out
}

/// Parses `avahi-browse -rpt _smb._tcp` resolved records.
pub fn parse_avahi_smb_output(text: &str) -> Vec<NetworkResource> {
    let mut out: Vec<NetworkResource> = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split(';').collect();
        if fields.len() < 8 || fields[0] != "=" || !fields[2].starts_with("IPv4") {
            continue;
        }
        let name = fields[3].trim();
        let host = fields[6].trim().trim_end_matches('.');
        let address = fields[7].trim();
        if host.is_empty() {
            continue;
        }
        let path = format!("smb://{host}/");
        if out.iter().any(|item| item.path.eq_ignore_ascii_case(&path)) {
            continue;
        }
        out.push(NetworkResource {
            id: path.to_lowercase(),
            name: if name.is_empty() {
                host.to_string()
            } else {
                name.to_string()
            },
            path,
            kind: "server".to_string(),
            comment: (!address.is_empty()).then(|| address.to_string()),
            is_container: true,
        });
    }
    out.sort_by_key(|item| item.name.to_lowercase());
    out
}

fn run_gio_list(uri: &str) -> Result<String, String> {
    let gio = xdg::which("gio").ok_or_else(|| "gio (GVFS) is not installed.".to_string())?;
    let output = Command::new(&gio)
        .args([
            "list",
            "-a",
            "standard::name,standard::type,standard::icon",
            uri,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        Err(gio_output_error(
            &String::from_utf8_lossy(&output.stderr),
            &String::from_utf8_lossy(&output.stdout),
        ))
    }
}

fn run_avahi_smb() -> Result<String, String> {
    let avahi =
        xdg::which("avahi-browse").ok_or_else(|| "avahi-browse is not installed.".to_string())?;
    let output = Command::new(&avahi)
        .args(["-rpt", "_smb._tcp"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        Err("avahi-browse did not return results.".to_string())
    }
}

pub fn discover_network_impl(server: Option<&str>) -> NetworkDiscovery {
    if let Some(server) = server {
        let uri = match normalize_network_uri(server) {
            Ok(uri) => uri,
            Err(error) => {
                return NetworkDiscovery::unavailable(error.message, "gvfs");
            }
        };
        let base = format!("{}/", uri.trim_end_matches('/'));
        return match run_gio_list(&base) {
            Ok(text) => {
                let resources = parse_gio_server_shares(&text, &base);
                NetworkDiscovery {
                    available: true,
                    resources,
                    message: None,
                    source: "gvfs".to_string(),
                }
            }
            Err(error) => {
                let mapped = map_gio_error(&error, &uri);
                NetworkDiscovery {
                    available: false,
                    resources: Vec::new(),
                    message: Some(mapped.message),
                    source: "gvfs".to_string(),
                }
            }
        };
    }
    let mut resources = Vec::new();
    let mut sources: Vec<&str> = Vec::new();
    let mut messages: Vec<String> = Vec::new();
    match run_gio_list("network:///") {
        Ok(text) => {
            sources.push("gvfs");
            let hosts = parse_gio_network_hosts(&text);
            for host in hosts {
                if !resources
                    .iter()
                    .any(|item: &NetworkResource| item.path.eq_ignore_ascii_case(&host.path))
                {
                    resources.push(host);
                }
            }
        }
        Err(error) => messages.push(error),
    }
    if resources.is_empty() {
        match run_avahi_smb() {
            Ok(text) => {
                let hosts = parse_avahi_smb_output(&text);
                if !hosts.is_empty() {
                    sources.push("avahi");
                }
                for host in hosts {
                    if !resources
                        .iter()
                        .any(|item: &NetworkResource| item.path.eq_ignore_ascii_case(&host.path))
                    {
                        resources.push(host);
                    }
                }
            }
            Err(error) => {
                if messages.is_empty() {
                    messages.push(error);
                }
            }
        }
    }
    if sources.is_empty() {
        let core_available = xdg::which("gio").is_some() || xdg::which("avahi-browse").is_some();
        let message = if core_available {
            "No network hosts were discovered. You can still connect to a server directly."
                .to_string()
        } else {
            "Install gvfs (gio) or avahi-browse to discover SMB hosts, or connect to a server directly.".to_string()
        };
        NetworkDiscovery {
            available: core_available,
            resources: Vec::new(),
            message: Some(message),
            source: if core_available {
                "gvfs".to_string()
            } else {
                "unavailable".to_string()
            },
        }
    } else {
        resources.sort_by_key(|item| item.name.to_lowercase());
        NetworkDiscovery {
            available: true,
            resources,
            message: None,
            source: sources.join("+"),
        }
    }
}

// ---------------------------------------------------------------------------
// Cloud root detection and status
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

/// Detects installed sync roots without network calls/accounts. Pure over the
/// supplied directories so it can be unit-tested in a temp home.
pub fn detect_cloud_roots_in(home: &Path, config_home: &Path) -> Vec<CloudRoot> {
    let mut roots: Vec<CloudRoot> = Vec::new();
    let mut push = |root: Option<CloudRoot>| {
        if let Some(root) = root {
            roots.push(root);
        }
    };
    let profile = |name: &str| home.join(name);

    // OneDrive via known folder (used by onedriver/abra clients).
    for (name, label, provider, icon) in [
        ("OneDrive", "OneDrive", "onedrive", "onedrive"),
        ("Nextcloud", "Nextcloud", "nextcloud", "nextcloud"),
        ("ownCloud", "ownCloud", "owncloud", "owncloud"),
        ("Nextcloud Sync", "Nextcloud", "nextcloud", "nextcloud"),
    ] {
        let path = profile(name);
        if path.is_dir() {
            push(cloud_root(
                provider,
                label,
                path,
                "personal",
                icon,
                if provider == "onedrive" {
                    Some("https://onedrive.live.com/")
                } else {
                    None
                },
                Some("Sync folder detected in your home directory."),
                "known-folder",
            ));
        }
    }

    // Dropbox info.json or ~/Dropbox.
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

    // Google Drive desktop / backup-and-sync folders.
    for (name, label) in [
        ("Google Drive", "Google Drive"),
        ("GoogleDrive", "Google Drive"),
        ("My Drive", "Google Drive"),
    ] {
        let path = profile(name);
        if path.is_dir() {
            push(cloud_root(
                "google-drive",
                label,
                path,
                "personal",
                "google-drive",
                Some("https://drive.google.com/"),
                Some("Sync folder detected in your home directory."),
                "known-folder",
            ));
        }
    }

    // Nextcloud / ownCloud .cfg files.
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
        let config = config_home.join(dir_name).join(cfg_name);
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
    let dirs = xdg::xdg_dirs();
    detect_cloud_roots_in(&dirs.home, &dirs.config_home)
}

fn is_placeholder_name(path: &Path) -> bool {
    path.file_name()
        .and_then(OsStr::to_str)
        .map(|name| name.to_ascii_lowercase())
        .map(|name| name.ends_with(".nextcloud") || name.ends_with(".owncloud"))
        .unwrap_or(false)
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
    if is_placeholder_name(path) {
        status.online_only = true;
        status.availability = "online-only".to_string();
        status.attributes = vec!["placeholder".to_string()];
        status.label = Some("Online only".to_string());
        status.detail = Some(format!(
            "Placeholder managed by {}. Opening the synced file materializes it locally.",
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
    let dirs = xdg::xdg_dirs();
    let target = path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| dirs.home.clone());
    if !target.exists() {
        return Err(KestrelError::not_found("The folder could not be found.")
            .with_location(target.display().to_string()));
    }
    xdg::open_path_with_gio(&dirs, &target).or_else(|primary| {
        if let Some(opener) = xdg::which("xdg-open") {
            Command::new(&opener)
                .arg(&target)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|error| KestrelError::from_io(&error, Some(&opener)))
        } else {
            Err(primary)
        }
    })
}

/// Helper used by the desktop layer for network error-state tests.
#[cfg(test)]
pub(crate) fn describe_gio_error(stderr: &str, location: &str) -> KestrelError {
    map_gio_error(stderr, location)
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::ErrorCode;

    #[test]
    fn normalizes_gio_uris_and_rejects_bad_input() {
        assert_eq!(
            normalize_network_uri("smb://server/share/").unwrap(),
            "smb://server/share"
        );
        assert_eq!(
            normalize_network_uri(r"\\server\share").unwrap(),
            "smb://server/share"
        );
        assert!(normalize_network_uri("http://example.com").is_err());
        assert!(normalize_network_uri("").is_err());
        let parts = parse_gio_uri("smb://user@host/share/dir").unwrap();
        assert_eq!(parts.scheme, "smb");
        assert_eq!(parts.host, "host");
        assert_eq!(parts.share.as_deref(), Some("share"));
        assert_eq!(parts.subpath, vec!["dir".to_string()]);
        assert_eq!(parts.username.as_deref(), Some("user"));
    }

    #[test]
    fn finds_gvfs_fuse_mount_directory_and_subpath() {
        let dir = tempfile::tempdir().unwrap();
        let gvfs = dir.path().join("gvfs");
        fs::create_dir_all(gvfs.join("smb-share:server=nas.local,share=Team Share")).unwrap();
        fs::create_dir_all(gvfs.join("smb-share:server=other,share=docs")).unwrap();
        fs::create_dir_all(gvfs.join("sftp:host=unixhost,user=rajat")).unwrap();

        let smb = find_gvfs_mount_dir(&gvfs, "smb://nas.local/Team%20Share/sub").unwrap();
        assert!(smb.ends_with("sub"));
        assert!(smb.to_string_lossy().contains("share=Team Share"));
        let sftp = find_gvfs_mount_dir(&gvfs, "sftp://unixhost/home/rajat").unwrap();
        assert!(sftp.ends_with("sftp:host=unixhost,user=rajat/home/rajat"));
        assert!(find_gvfs_mount_dir(&gvfs, "smb://missing/share").is_none());
    }

    #[test]
    fn parses_gio_and_avahi_discovery_output() {
        let hosts = parse_gio_network_hosts(
            "smb://nas.local/: nas\nsmb://other.local/: other\nnot a uri\n",
        );
        assert_eq!(hosts.len(), 2);
        assert_eq!(hosts[0].path, "smb://nas.local");
        assert_eq!(hosts[0].kind, "server");
        assert!(hosts[0].is_container);

        let shares = parse_gio_server_shares(
            "smb://nas.local/Team: Team\nsmb://nas.local/Photos: Photos\nbare-share\n",
            "smb://nas.local/",
        );
        assert_eq!(shares.len(), 3);
        assert!(shares
            .iter()
            .any(|share| share.path == "smb://nas.local/Team"));
        assert!(shares
            .iter()
            .any(|share| share.path == "smb://nas.local/bare-share"));
        let avahi = parse_avahi_smb_output(
            "+;eth0;IPv4;NAS;_smb._tcp;local\n=;eth0;IPv4;NAS;_smb._tcp;local;nas.local;192.168.1.5;445;\n",
        );
        assert_eq!(avahi.len(), 1);
        assert_eq!(avahi[0].path, "smb://nas.local/");
        assert_eq!(avahi[0].comment.as_deref(), Some("192.168.1.5"));
    }

    #[test]
    fn maps_gio_failures_to_typed_errors() {
        let auth = describe_gio_error("Password required for share", "smb://h/s");
        assert_eq!(auth.code, ErrorCode::AccessDenied);
        let unreachable = describe_gio_error("Network is unreachable", "smb://h/s");
        assert_eq!(unreachable.code, ErrorCode::NetworkUnavailable);
        assert!(unreachable.retryable);
        let unsupported = describe_gio_error("Operation not supported by backend", "smb://h/s");
        assert_eq!(unsupported.code, ErrorCode::ProviderUnsupported);
        let internal = describe_gio_error("weird failure", "smb://h/s");
        assert_eq!(internal.code, ErrorCode::Internal);
    }

    #[test]
    fn detects_cloud_roots_and_builds_status() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let config = home.join(".config");
        fs::create_dir_all(home.join("Nextcloud")).unwrap();
        fs::create_dir_all(home.join("Dropbox")).unwrap();
        fs::create_dir_all(home.join(".dropbox")).unwrap();
        fs::write(
            home.join(".dropbox").join("info.json"),
            r#"{"personal":{"path":"{}"},"business":{"path":"{}"}}"#
                .replace("{}", &home.join("Dropbox").to_string_lossy()),
        )
        .unwrap();
        fs::create_dir_all(config.join("Nextcloud")).unwrap();
        fs::write(
            config.join("Nextcloud").join("nextcloud.cfg"),
            format!(
                "[Accounts]\n0\\localFolder={}\n",
                home.join("Nextcloud").display()
            ),
        )
        .unwrap();
        let roots = detect_cloud_roots_in(&home, &config);
        assert!(roots.iter().any(|root| root.provider == "dropbox"));
        assert!(roots.iter().any(|root| root.provider == "nextcloud"));
        let paths: Vec<&str> = roots.iter().map(|root| root.path.as_str()).collect();
        let mut unique = paths.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(paths.len(), unique.len(), "roots must be deduped");

        let nextcloud = roots
            .iter()
            .find(|root| root.provider == "nextcloud")
            .unwrap();
        let real_file = home.join("Nextcloud").join("note.txt");
        fs::write(&real_file, "x").unwrap();
        let status = cloud_file_status_impl(&roots, &real_file);
        assert!(status.cloud);
        assert_eq!(status.provider.as_deref(), Some("nextcloud"));
        assert!(!status.online_only);
        let placeholder = home.join("Nextcloud").join("remote.docx.nextcloud");
        let status = cloud_file_status_impl(&roots, &placeholder);
        assert!(status.online_only);
        assert_eq!(status.availability, "online-only");
        assert!(nextcloud.exists);
    }

    #[test]
    fn lists_linux_drives_with_root_capacity_and_tools() {
        let drives = list_drives_impl();
        assert!(!drives.is_empty());
        let root = drives
            .iter()
            .find(|drive| drive.mount_point == "/")
            .expect("root drive present");
        assert_eq!(root.kind, "root");
        assert!(root.total_bytes.unwrap_or(0) > 0);
        assert!(!root.ejectable);
        let tools = drive_tools_impl(&root.id);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].id, "format");
        // If gnome-disks is absent, the tool explains the absence.
        if !tools[0].available {
            assert!(tools[0]
                .unavailable_reason
                .as_deref()
                .unwrap_or_default()
                .contains("gnome-disks"));
        }
    }
}
