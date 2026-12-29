//! Phase 10 domain types and pure helpers: drives/This PC, network locations,
//! cloud sync roots, cloud file status and provider actions.
//!
//! All platform access goes through [`crate::PlatformIntegration`]; the
//! desktop shell and webview consume these normalized DTOs only.

use crate::error::KestrelError;
use crate::path_rules::StandardLocation;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

/// One drive / mount exposed in This PC / Computer and the sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    /// Stable backend id (Windows root like `C:\`; Linux device or mount point).
    pub id: String,
    /// Full display label (`Local Disk (C:)`, `USB Drive`, `File System`).
    pub label: String,
    /// Volume/device name without the drive letter suffix.
    pub name: String,
    /// Mount point path (`C:\`, `/media/user/USB Drive`, ...).
    pub mount_point: String,
    /// Short mount label (`C:`, `/media/...`).
    pub mount_label: String,
    #[serde(default)]
    pub fs_type: String,
    /// `fixed` | `removable` | `optical` | `network` | `ramdisk` | `root` | `unknown`
    pub kind: String,
    /// `ssd` | `hdd` | `removable` | `optical` | `network` | `root` | `unknown`
    pub media_type: String,
    #[serde(default)]
    pub device: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_bytes: Option<u64>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub removable: bool,
    #[serde(default)]
    pub optical: bool,
    #[serde(default)]
    pub network: bool,
    /// Safe to eject media/device through the OS.
    #[serde(default)]
    pub ejectable: bool,
    /// Safe to unmount/disconnect through the OS.
    #[serde(default)]
    pub can_unmount: bool,
    /// Unmounted device that can be mounted on demand.
    #[serde(default)]
    pub can_mount: bool,
    /// `mounted` | `unmounted`
    #[serde(default = "default_mounted")]
    pub mount_state: String,
    /// Backend that produced the metadata (`win32`, `lsblk`, `mountinfo`, ...).
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

fn default_mounted() -> String {
    "mounted".to_string()
}

impl DriveInfo {
    pub fn is_mounted(&self) -> bool {
        self.mount_state != "unmounted"
    }

    pub fn used_bytes(&self) -> Option<u64> {
        let total = self.total_bytes?;
        let free = self.free_bytes.unwrap_or(0).min(total);
        Some(total.saturating_sub(free))
    }
}

/// One safe drive action exposed by the properties dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveToolInfo {
    /// `format` | `optimize` | `bitlocker` | `share` | `defender` | `checkdisk` | `disks`
    pub id: String,
    pub label: String,
    pub description: String,
    #[serde(default)]
    pub destructive: bool,
    #[serde(default)]
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
}

/// Portable device/MTP entry (Phase 14 follow-up; Phase 10 ships the
/// documented system-file-manager fallback).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableDeviceInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Portable device decision summary shown in the Computer hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableDevicesInfo {
    #[serde(default)]
    pub deferred: bool,
    pub note: String,
    pub fallback_label: String,
    #[serde(default)]
    pub items: Vec<PortableDeviceInfo>,
}

/// This PC / Computer hub payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerOverview {
    pub title: String,
    pub platform: String,
    pub folders: Vec<StandardLocation>,
    pub drives: Vec<DriveInfo>,
    pub cloud_roots: Vec<CloudRoot>,
    pub portable_devices: PortableDevicesInfo,
}

/// One detected cloud sync root (no network calls are made to providers).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRoot {
    pub id: String,
    /// `onedrive` | `onedrive-business` | `icloud` | `dropbox` | `google-drive`
    /// | `nextcloud` | `owncloud` | `generic`
    pub provider: String,
    pub label: String,
    pub path: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub exists: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// `env` | `registry` | `known-folder` | `config` | `custom` | `mock`
    #[serde(default)]
    pub source: String,
}

/// One user-added custom sync folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCloudRoot {
    pub id: String,
    pub label: String,
    pub path: String,
}

/// Persisted cloud hide/custom-folder preferences.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CloudPreferences {
    pub hidden_ids: Vec<String>,
    pub custom_roots: Vec<CustomCloudRoot>,
}

/// Availability/status of a file inside a cloud sync root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudFileStatus {
    pub path: String,
    #[serde(default)]
    pub cloud: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_id: Option<String>,
    /// True when the file is a placeholder that must be hydrated before use.
    #[serde(default)]
    pub online_only: bool,
    /// True when the provider marks the file as pinned / always available.
    #[serde(default)]
    pub always_keep: bool,
    /// `available` | `online-only` | `always-available` | `unknown`
    #[serde(default)]
    pub availability: String,
    #[serde(default)]
    pub attributes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl CloudFileStatus {
    pub fn none(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            cloud: false,
            provider: None,
            root_id: None,
            online_only: false,
            always_keep: false,
            availability: "available".to_string(),
            attributes: Vec::new(),
            label: None,
            detail: None,
        }
    }
}

/// One provider action (shell verb or Linux fallback) for a cloud file/folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderAction {
    pub id: String,
    pub label: String,
    /// `shell` | `open-folder` | `open-web`
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// One discovered network host/share/container.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkResource {
    pub id: String,
    pub name: String,
    /// Connectable path (`\\SERVER` / `\\SERVER\Share` on Windows,
    /// `smb://host/share` on Linux).
    pub path: String,
    /// `server` | `share` | `workgroup` | `host`
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// True when the resource can be expanded to list child shares.
    #[serde(default)]
    pub is_container: bool,
}

/// Result of network discovery (top-level hosts or shares of one server).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkDiscovery {
    pub available: bool,
    #[serde(default)]
    pub resources: Vec<NetworkResource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// `wnet` | `gvfs` | `avahi` | `mock` | `timeout` | `unavailable`
    #[serde(default)]
    pub source: String,
}

impl NetworkDiscovery {
    pub fn unavailable(message: impl Into<String>, source: impl Into<String>) -> Self {
        Self {
            available: false,
            resources: Vec::new(),
            message: Some(message.into()),
            source: source.into(),
        }
    }
}

/// Request to connect to a network share, optionally mapped to a Windows drive.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NetworkConnectionRequest {
    /// UNC path or GVFS-supported URI (`smb://host/share`, `sftp://...`, ...).
    pub uri: String,
    /// Windows drive letter (`Z:` or `Z`) when mapping a drive.
    pub drive_letter: Option<String>,
    pub username: Option<String>,
    /// Never persisted to settings/logs; Windows Credential Manager or the
    /// Linux Secret Service keyring handles optional persistence.
    pub password: Option<String>,
    /// Reconnect at sign-in (Windows) / remember credentials in keyring (Linux).
    pub remember: bool,
    pub bookmark: bool,
}

/// Result of a successful network connection/resolve.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkConnection {
    /// Stable connection id used for disconnect (drive root or URI).
    pub id: String,
    /// Canonical URI or UNC path.
    pub uri: String,
    /// Local path that can be browsed/operated on (UNC or GVFS FUSE path).
    pub local_path: String,
    /// Friendly display label (`\\server\share`, `smb://server/share`).
    pub display: String,
    #[serde(default)]
    pub mapped_drive: bool,
    #[serde(default)]
    pub remembered: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Recent server persisted in config (addresses only, never passwords).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentServer {
    pub uri: String,
    pub label: String,
    pub last_used_ms: i64,
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

fn fnv1a_64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Stable id for a cloud root derived from provider + normalized path.
pub fn cloud_root_id(provider: &str, path: &str) -> String {
    let normalized = normalize_cloud_path(path);
    format!("{provider}:{:016x}", fnv1a_64(&normalized))
}

fn normalize_cloud_path(path: &str) -> String {
    let mut normalized = path.trim().replace('\\', "/");
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }
    if cfg!(windows) {
        normalized = normalized.to_lowercase();
    }
    normalized
}

fn path_matches_root(path: &str, root: &str) -> bool {
    let p = normalize_cloud_path(path);
    let r = normalize_cloud_path(root);
    if r.is_empty() {
        return false;
    }
    if p == r {
        return true;
    }
    let prefix = if r.ends_with('/') { r } else { format!("{r}/") };
    p.starts_with(&prefix)
}

/// Finds the longest matching cloud root for `path` (path boundary aware).
pub fn cloud_root_for_path<'a>(roots: &'a [CloudRoot], path: &str) -> Option<&'a CloudRoot> {
    roots
        .iter()
        .filter(|root| path_matches_root(path, &root.path))
        .max_by_key(|root| normalize_cloud_path(&root.path).len())
}

/// Parses Dropbox `info.json` into `(kind, path)` entries.
pub fn parse_dropbox_info_json(text: &str) -> Vec<(String, String)> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let Some(object) = value.as_object() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (kind, entry) in object {
        let lower = kind.to_ascii_lowercase();
        if lower != "personal" && lower != "business" && lower != "team" {
            continue;
        }
        let Some(path) = entry.get("path").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let path = path.trim();
        if !path.is_empty() {
            out.push((lower, path.to_string()));
        }
    }
    out
}

/// Parses Nextcloud/ownCloud desktop client `*.cfg` text for `localFolder=`.
pub fn parse_nextcloud_config(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        let Some((prefix, rest)) = line.rsplit_once("localFolder=") else {
            continue;
        };
        if !prefix.chars().all(|ch| ch.is_ascii_digit() || ch == '\\') {
            continue;
        }
        let value = rest.trim().trim_matches('"');
        if !value.is_empty() && !out.iter().any(|existing| existing == value) {
            out.push(value.to_string());
        }
    }
    out
}

/// Deduplicates roots by normalized path and drops missing relocated entries
/// when another existing root for the same provider/kind is present.
pub fn dedupe_cloud_roots(roots: Vec<CloudRoot>) -> Vec<CloudRoot> {
    // Prefer existing roots over missing ones with the same path.
    let mut by_path: Vec<CloudRoot> = Vec::new();
    for root in roots {
        let key = normalize_cloud_path(&root.path);
        if key.is_empty() {
            continue;
        }
        if let Some(existing) = by_path
            .iter_mut()
            .find(|item| normalize_cloud_path(&item.path) == key)
        {
            if root.exists && !existing.exists {
                *existing = root;
            }
            continue;
        }
        by_path.push(root);
    }
    // For each non-custom provider/kind with at least one existing root, drop
    // stale missing paths (e.g. a relocated sync folder).
    let existing_provider_kinds: HashSet<(String, String)> = by_path
        .iter()
        .filter(|root| root.exists && root.source != "custom")
        .map(|root| (root.provider.clone(), root.kind.clone()))
        .collect();
    let mut seen_paths: HashSet<String> = HashSet::new();
    by_path
        .into_iter()
        .filter(|root| {
            if root.source != "custom"
                && !root.exists
                && existing_provider_kinds.contains(&(root.provider.clone(), root.kind.clone()))
            {
                return false;
            }
            seen_paths.insert(normalize_cloud_path(&root.path))
        })
        .collect()
}

/// Applies persisted hide/custom-folder preferences to detected roots.
pub fn merge_cloud_roots(mut detected: Vec<CloudRoot>, prefs: &CloudPreferences) -> Vec<CloudRoot> {
    let hidden: HashSet<&str> = prefs.hidden_ids.iter().map(String::as_str).collect();
    let mut roots: Vec<CloudRoot> = Vec::new();
    for mut root in detected.drain(..) {
        if root.id.is_empty() {
            root.id = cloud_root_id(&root.provider, &root.path);
        }
        root.hidden = hidden.contains(root.id.as_str());
        roots.push(root);
    }
    let existing_paths: HashSet<String> = roots
        .iter()
        .map(|root| normalize_cloud_path(&root.path))
        .collect();
    for custom in &prefs.custom_roots {
        let normalized = normalize_cloud_path(&custom.path);
        if normalized.is_empty() || existing_paths.contains(&normalized) {
            continue;
        }
        let id = if custom.id.is_empty() {
            cloud_root_id("generic", &custom.path)
        } else {
            custom.id.clone()
        };
        let label = if custom.label.trim().is_empty() {
            Path::new(&custom.path)
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| custom.path.clone())
        } else {
            custom.label.trim().to_string()
        };
        let exists = Path::new(&custom.path).is_dir();
        roots.push(CloudRoot {
            id: id.clone(),
            provider: "generic".to_string(),
            label,
            path: custom.path.clone(),
            kind: "custom".to_string(),
            icon: "cloud".to_string(),
            exists,
            hidden: hidden.contains(id.as_str()),
            web_url: None,
            detail: Some(if exists {
                "Custom sync folder".to_string()
            } else {
                "Folder not found".to_string()
            }),
            source: "custom".to_string(),
        });
    }
    dedupe_cloud_roots(roots)
}

/// Converts an `smb://[user@]host/share[/path]` URI into a Windows UNC path.
pub fn smb_uri_to_unc(input: &str) -> Option<String> {
    let trimmed = input.trim();
    let rest = if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("smb://") {
        &trimmed[6..]
    } else {
        return None;
    };
    let rest = rest.trim_end_matches('/');
    let mut parts = rest.split('/');
    let authority = parts.next()?;
    let host = authority
        .rsplit_once('@')
        .map(|(_, host)| host)
        .unwrap_or(authority);
    if host.is_empty() || host.contains(['\\', ' ', '\t']) {
        return None;
    }
    let share = parts.next().filter(|share| !share.is_empty());
    let Some(share) = share else {
        return Some(format!(r"\\{host}"));
    };
    let mut out = format!(r"\\{host}\{share}");
    for segment in parts {
        if !segment.is_empty() {
            out.push('\\');
            out.push_str(segment);
        }
    }
    Some(out)
}

/// Converts a UNC path `\\host\share[\path]` into an `smb://host/share/path` URI.
pub fn unc_to_smb_uri(input: &str) -> Option<String> {
    let trimmed = input.trim();
    let normalized = trimmed.replace('/', "\\");
    let rest = normalized.strip_prefix(r"\\")?;
    let parts: Vec<&str> = rest.split('\\').filter(|part| !part.is_empty()).collect();
    let host = parts.first()?;
    if host.is_empty() {
        return None;
    }
    let mut out = format!("smb://{host}");
    for part in parts.iter().skip(1) {
        out.push('/');
        out.push_str(part);
    }
    Some(out)
}

/// Validates/normalizes a network input into either UNC (Windows) or URI.
pub fn is_network_uri(input: &str) -> bool {
    let lower = input.trim().to_ascii_lowercase();
    lower.starts_with("smb://")
        || lower.starts_with("sftp://")
        || lower.starts_with("dav://")
        || lower.starts_with("davs://")
        || lower.starts_with("nfs://")
}

pub fn is_unc_path(input: &str) -> bool {
    let trimmed = input.trim();
    trimmed.starts_with(r"\\") && trimmed.len() > 2 && !trimmed.starts_with("\\\\?\\")
}

/// Extracts a username embedded in `scheme://user@host/...` (without password).
pub fn uri_username(input: &str) -> Option<String> {
    let (_, rest) = input.split_once("://")?;
    let authority = rest.split('/').next()?;
    let (userinfo, _) = authority.rsplit_once('@')?;
    let username = userinfo.split(':').next().unwrap_or(userinfo);
    (!username.is_empty()).then(|| username.to_string())
}

/// Removes any password component from URI userinfo:
/// `smb://alice:secret@host/share` becomes `smb://alice@host/share`.
/// Non-URI inputs (UNC paths, drive paths) are returned unchanged.
pub fn strip_uri_password(uri: &str) -> String {
    let Some((scheme, rest)) = uri.split_once("://") else {
        return uri.to_string();
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let Some((userinfo, host)) = authority.rsplit_once('@') else {
        return uri.to_string();
    };
    let Some((username, _password)) = userinfo.split_once(':') else {
        return uri.to_string();
    };
    format!("{scheme}://{username}@{host}{}", &rest[authority_end..])
}

/// Returns a copy of `uri` with `username` inserted as URI userinfo when no
/// userinfo is already present. Never includes passwords.
pub fn insert_uri_username(uri: &str, username: &str) -> String {
    let username = username.trim();
    if username.is_empty() || uri_username(uri).is_some() {
        return uri.to_string();
    }
    let Some((scheme, rest)) = uri.split_once("://") else {
        return uri.to_string();
    };
    let mut encoded = String::with_capacity(username.len());
    for byte in username.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'_' | b'.' | b'~' | b';' | b'\\')
        {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("{scheme}://{encoded}@{rest}")
}

/// Windows cloud placeholder file attributes (documented Win32 values).
pub const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
pub const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
pub const FILE_ATTRIBUTE_PINNED: u32 = 0x0008_0000;
pub const FILE_ATTRIBUTE_UNPINNED: u32 = 0x0010_0000;
pub const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;

/// Builds a cloud status from raw Windows file attributes + matched root.
pub fn cloud_status_from_windows_attributes(
    path: &str,
    attributes: u32,
    root: Option<&CloudRoot>,
) -> CloudFileStatus {
    let mut labels = Vec::new();
    if attributes & FILE_ATTRIBUTE_PINNED != 0 {
        labels.push("pinned".to_string());
    }
    if attributes & FILE_ATTRIBUTE_UNPINNED != 0 {
        labels.push("unpinned".to_string());
    }
    if attributes & FILE_ATTRIBUTE_RECALL_ON_OPEN != 0 {
        labels.push("recall-on-open".to_string());
    }
    if attributes & FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS != 0 {
        labels.push("recall-on-data-access".to_string());
    }
    if attributes & FILE_ATTRIBUTE_OFFLINE != 0 {
        labels.push("offline".to_string());
    }
    let always_keep = attributes & FILE_ATTRIBUTE_PINNED != 0;
    let placeholder = attributes
        & (FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
            | FILE_ATTRIBUTE_OFFLINE)
        != 0;
    let online_only = placeholder && !always_keep;
    let cloud = root.is_some() || !labels.is_empty();
    let availability = if always_keep {
        "always-available"
    } else if online_only {
        "online-only"
    } else {
        "available"
    };
    let label = if online_only {
        Some("Online only".to_string())
    } else if always_keep {
        Some("Always available".to_string())
    } else if cloud {
        Some("Available on this device".to_string())
    } else {
        None
    };
    let detail = root.map(|root| {
        if online_only {
            format!(
                "Stored online by {}. Opening the file downloads it to this device.",
                root.label
            )
        } else if always_keep {
            format!("Kept on this device by {}.", root.label)
        } else {
            format!("Synced with {}.", root.label)
        }
    });
    CloudFileStatus {
        path: path.to_string(),
        cloud,
        provider: root.map(|root| root.provider.clone()),
        root_id: root.map(|root| root.id.clone()),
        online_only,
        always_keep,
        availability: availability.to_string(),
        attributes: labels,
        label,
        detail,
    }
}

/// Fallback actions offered on Linux (and when no shell cloud verbs exist).
pub fn fallback_cloud_actions(root: &CloudRoot) -> Vec<CloudProviderAction> {
    let mut actions = vec![CloudProviderAction {
        id: "open-folder".to_string(),
        label: "Open provider folder".to_string(),
        kind: "open-folder".to_string(),
        command_id: None,
        target: Some(root.path.clone()),
        detail: Some(format!("Open the local {} sync folder.", root.label)),
    }];
    if let Some(url) = root.web_url.as_deref().filter(|url| !url.trim().is_empty()) {
        actions.push(CloudProviderAction {
            id: "open-web".to_string(),
            label: "Open web".to_string(),
            kind: "open-web".to_string(),
            command_id: None,
            target: Some(url.to_string()),
            detail: Some(format!("Open {} in your browser.", root.label)),
        });
    }
    actions
}

/// Matches known cloud provider shell verbs by label/canonical string.
pub fn is_cloud_verb_label(label: &str, canonical: Option<&str>) -> bool {
    let lower = label.to_ascii_lowercase();
    let canonical_lower = canonical.unwrap_or_default().to_ascii_lowercase();
    let needles = [
        "always keep on this device",
        "free up space",
        "keep on this device",
        "keep on device",
        "available offline",
        "make available offline",
        "copy link",
        "share",
        "version history",
        "open online",
        "view online",
        "sync",
        "onedrive",
        "icloud",
        "dropbox",
        "google drive",
        "nextcloud",
        "owncloud",
        "restore previous versions",
    ];
    let canonical_needles = [
        "keepondevice",
        "freeupspace",
        "alwayskeep",
        "sharelink",
        "copyLink",
        "versionhistory",
        "openonline",
    ];
    needles.iter().any(|needle| lower.contains(needle))
        || canonical_needles
            .iter()
            .any(|needle| canonical_lower.contains(&needle.to_ascii_lowercase()))
}

/// Validates a Windows drive letter option (`Z:` or `Z`) into `Z:`.
pub fn normalize_drive_letter(input: &str) -> Result<String, KestrelError> {
    let trimmed = input.trim().trim_end_matches(['\\', '/']);
    let bytes = trimmed.as_bytes();
    if bytes.len() == 1 && bytes[0].is_ascii_alphabetic() {
        return Ok(format!("{}:", (bytes[0] as char).to_ascii_uppercase()));
    }
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && (bytes[1] == b':') {
        return Ok(format!("{}:", (bytes[0] as char).to_ascii_uppercase()));
    }
    Err(KestrelError::invalid_input(
        "Choose a drive letter from A to Z.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_root(provider: &str, path: &str, exists: bool) -> CloudRoot {
        CloudRoot {
            id: cloud_root_id(provider, path),
            provider: provider.to_string(),
            label: provider.to_string(),
            path: path.to_string(),
            kind: "personal".to_string(),
            icon: provider.to_string(),
            exists,
            hidden: false,
            web_url: None,
            detail: None,
            source: "env".to_string(),
        }
    }

    #[test]
    fn drive_used_bytes_and_mounted_state() {
        let mut drive = DriveInfo {
            id: "C:\\".into(),
            label: "Local Disk (C:)".into(),
            name: "Local Disk".into(),
            mount_point: "C:\\".into(),
            mount_label: "C:".into(),
            fs_type: "NTFS".into(),
            kind: "fixed".into(),
            media_type: "ssd".into(),
            device: "\\\\.\\C:".into(),
            total_bytes: Some(1000),
            free_bytes: Some(250),
            read_only: false,
            removable: false,
            optical: false,
            network: false,
            ejectable: false,
            can_unmount: false,
            can_mount: false,
            mount_state: "mounted".into(),
            source: "win32".into(),
            detail: None,
        };
        assert_eq!(drive.used_bytes(), Some(750));
        assert!(drive.is_mounted());
        drive.mount_state = "unmounted".into();
        drive.free_bytes = Some(5000);
        assert!(!drive.is_mounted());
        assert_eq!(drive.used_bytes(), Some(0));
    }

    #[test]
    fn network_uri_unc_round_trips() {
        assert_eq!(
            smb_uri_to_unc("smb://server/share/folder name").unwrap(),
            r"\\server\share\folder name"
        );
        assert_eq!(smb_uri_to_unc("smb://user@server").unwrap(), r"\\server");
        assert_eq!(
            unc_to_smb_uri(r"\\server\share\dir").unwrap(),
            "smb://server/share/dir"
        );
        assert!(smb_uri_to_unc("http://x/y").is_none());
        assert!(unc_to_smb_uri("C:/temp").is_none());
        assert!(is_network_uri("smb://h/s"));
        assert!(is_network_uri("davs://h/s"));
        assert!(is_unc_path(r"\\h\s"));
        assert!(!is_unc_path(r"\\?\C:\x"));
        assert_eq!(
            insert_uri_username("smb://host/share", "alice"),
            "smb://alice@host/share"
        );
        assert_eq!(
            insert_uri_username("smb://bob@host/share", "alice"),
            "smb://bob@host/share"
        );
        assert_eq!(uri_username("smb://bob@host/share").as_deref(), Some("bob"));
        assert_eq!(
            strip_uri_password("smb://alice:secret@host/share"),
            "smb://alice@host/share"
        );
        assert_eq!(
            strip_uri_password("sftp://alice:p%40ss@host:22/dir?x=1"),
            "sftp://alice@host:22/dir?x=1"
        );
        // No password / no userinfo / non-URI inputs are unchanged.
        assert_eq!(
            strip_uri_password("smb://alice@host/share"),
            "smb://alice@host/share"
        );
        assert_eq!(strip_uri_password("smb://host/share"), "smb://host/share");
        assert_eq!(strip_uri_password(r"\\host\share"), r"\\host\share");
    }

    #[test]
    fn drive_letter_normalization() {
        assert_eq!(normalize_drive_letter("z").unwrap(), "Z:");
        assert_eq!(normalize_drive_letter("z:\\").unwrap(), "Z:");
        assert!(normalize_drive_letter("ZZ").is_err());
        assert!(normalize_drive_letter("").is_err());
    }

    #[test]
    fn cloud_root_matching_uses_longest_path_boundary() {
        let roots = vec![
            sample_root("dropbox", "/home/u/Dropbox", true),
            sample_root("generic", "/home/u/Dropbox/Work", true),
        ];
        let matched = cloud_root_for_path(&roots, "/home/u/Dropbox/Work/file.txt").unwrap();
        assert_eq!(matched.provider, "generic");
        assert!(cloud_root_for_path(&roots, "/home/u/Dropbox2/file.txt").is_none());
        assert!(cloud_root_for_path(&roots, "/home/u/Dropbox").is_some());
    }

    #[test]
    fn parses_dropbox_and_nextcloud_configs() {
        let dropbox = r#"{"personal":{"path":"/home/u/Dropbox"},"business":{"path":"/home/u/Dropbox (Work)"},"bad":5}"#;
        let parsed = parse_dropbox_info_json(dropbox);
        assert_eq!(parsed.len(), 2);
        assert!(parsed
            .iter()
            .any(|(kind, path)| kind == "personal" && path == "/home/u/Dropbox"));
        assert!(parse_dropbox_info_json("not json").is_empty());

        let nextcloud =
            "[Accounts]\n0\\localFolder=/home/u/Nextcloud\n1\\localFolder=\"/mnt/sync\"\n";
        assert_eq!(
            parse_nextcloud_config(nextcloud),
            vec!["/home/u/Nextcloud".to_string(), "/mnt/sync".to_string()]
        );
    }

    #[test]
    fn dedupes_relocated_and_custom_cloud_roots() {
        let old_missing = sample_root("onedrive", "/old/OneDrive", false);
        let new_existing = sample_root("onedrive", "/new/OneDrive", true);
        let duplicate_new = sample_root("onedrive", "/new/OneDrive/", true);
        let deduped = dedupe_cloud_roots(vec![old_missing, new_existing, duplicate_new]);
        assert_eq!(deduped.len(), 1);
        assert_eq!(deduped[0].path, "/new/OneDrive");

        let prefs = CloudPreferences {
            hidden_ids: vec![deduped[0].id.clone()],
            custom_roots: vec![
                CustomCloudRoot {
                    id: "custom:1".into(),
                    label: "My Sync".into(),
                    path: "/tmp/definitely-not-a-real-sync-root-xyz".into(),
                },
                CustomCloudRoot {
                    id: "custom:dup".into(),
                    label: "Dup".into(),
                    path: "/new/OneDrive".into(),
                },
            ],
        };
        let merged = merge_cloud_roots(deduped, &prefs);
        assert_eq!(merged.len(), 2);
        assert!(merged[0].hidden);
        assert_eq!(merged[1].label, "My Sync");
        assert!(merged[1].source == "custom");
    }

    #[test]
    fn windows_cloud_attributes_classify_online_only_and_pinned() {
        let root = sample_root("onedrive", "C:\\Users\\u\\OneDrive", true);
        let online = cloud_status_from_windows_attributes(
            "C:\\Users\\u\\OneDrive\\a.docx",
            FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_UNPINNED,
            Some(&root),
        );
        assert!(online.cloud && online.online_only && !online.always_keep);
        assert_eq!(online.availability, "online-only");
        assert_eq!(online.label.as_deref(), Some("Online only"));
        assert!(online
            .attributes
            .contains(&"recall-on-data-access".to_string()));

        let pinned = cloud_status_from_windows_attributes(
            "C:\\Users\\u\\OneDrive\\b.docx",
            FILE_ATTRIBUTE_PINNED,
            Some(&root),
        );
        assert!(pinned.always_keep && !pinned.online_only);
        assert_eq!(pinned.availability, "always-available");

        let local = cloud_status_from_windows_attributes("C:\\temp\\c.txt", 0, None);
        assert!(!local.cloud);
        assert_eq!(local.label, None);
    }

    #[test]
    fn cloud_verb_matching_and_fallbacks() {
        assert!(is_cloud_verb_label("Always keep on this device", None));
        assert!(is_cloud_verb_label("Free up space", None));
        assert!(is_cloud_verb_label("Copy link", None));
        assert!(is_cloud_verb_label("Version history", None));
        assert!(!is_cloud_verb_label("7-Zip", Some("7zip")));

        let mut root = sample_root("dropbox", "/home/u/Dropbox", true);
        root.web_url = Some("https://www.dropbox.com/".into());
        let actions = fallback_cloud_actions(&root);
        assert_eq!(actions.len(), 2);
        assert_eq!(actions[0].kind, "open-folder");
        assert_eq!(
            actions[1].target.as_deref(),
            Some("https://www.dropbox.com/")
        );
    }
}
