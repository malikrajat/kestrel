//! Pure macOS parsing/formatting helpers that are compiled and tested on every
//! host so the fragile text/plist/URL rules stay covered even without a Mac.

use kestrel_core::phase10::{strip_uri_password, unc_to_smb_uri};
use kestrel_core::KestrelError;
use kestrel_volume::FsKind;
use plist::Value;
use std::io::Cursor;
use std::path::PathBuf;

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub fn app_support_dir() -> Option<PathBuf> {
    home_dir().map(|home| home.join("Library").join("Application Support"))
}

pub fn kestrel_app_support_dir() -> Option<PathBuf> {
    app_support_dir().map(|dir| dir.join("Kestrel"))
}

/// Escapes a string for embedding inside an AppleScript double-quoted literal.
pub fn applescript_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 8);
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(ch),
        }
    }
    out
}

/// Quotes a value for a POSIX `/bin/sh` command line (single quotes).
pub fn shell_single_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// Maps Kestrel portable metadata names (`kestrel.tags`) to macOS xattr names
/// (`com.kestrel.tags`).
#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
pub fn xattr_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.starts_with("com.") || trimmed.starts_with("app.") {
        trimmed.to_string()
    } else if trimmed.starts_with("kestrel.") {
        format!("com.{trimmed}")
    } else {
        format!("com.kestrel.{trimmed}")
    }
}

/// Maps Apple's accent-color integer defaults (`AppleAccentColor`) to hex.
pub fn apple_accent_hex(index: i32) -> &'static str {
    match index {
        -1 => "#8e8e93", // Graphite
        0 => "#ff5257",  // Red
        1 => "#ff9f0a",  // Orange
        2 => "#ffd60a",  // Yellow
        3 => "#30d158",  // Green
        4 => "#007aff",  // Blue (default)
        5 => "#bf5af2",  // Purple
        6 => "#ff375f",  // Pink
        _ => "#007aff",
    }
}

/// Parses a `defaults read` boolean (`1`, `true`, `TRUE`, `yes`).
pub fn parse_default_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" => Some(true),
        "0" | "false" | "no" => Some(false),
        _ => None,
    }
}

/// Normalizes a network location entered by the user into a macOS-browsable
/// URI (`smb://`, `afp://`, `nfs://`, `sftp://`, `dav://`, `davs://`).
pub fn normalize_network_uri(input: &str) -> Result<String, KestrelError> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input(
            "Enter a server address such as smb://server/share.",
        ));
    }
    let if_unc = if trimmed.starts_with(r"\\") && !trimmed.starts_with(r"\\?\") {
        unc_to_smb_uri(trimmed)
            .ok_or_else(|| KestrelError::invalid_input("That network path is not valid."))?
    } else {
        trimmed.to_string()
    };
    let Some((scheme, rest)) = if_unc.split_once("://") else {
        return Err(KestrelError::invalid_input(
            "Enter a server address such as smb://server/share.",
        ));
    };
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(
        scheme.as_str(),
        "smb" | "afp" | "nfs" | "sftp" | "dav" | "davs"
    ) {
        return Err(KestrelError::invalid_input(
            "Use smb://, afp:// or nfs:// (dav://, davs:// and sftp:// are also accepted).",
        ));
    }
    let authority = rest.split('/').next().unwrap_or("");
    let host = authority
        .rsplit_once('@')
        .map(|(_, host)| host)
        .unwrap_or(authority)
        .split(':')
        .next()
        .unwrap_or("");
    if host.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "The server address is missing a host name.",
        ));
    }
    if if_unc.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input(
            "The server address contains invalid characters.",
        ));
    }
    Ok(strip_uri_password(&format!("{scheme}://{rest}")))
}

/// Best-effort `/Volumes/<name>` candidates for a network URI.
pub fn volume_candidates_for_uri(uri: &str) -> Vec<String> {
    let Some((scheme, rest)) = uri.split_once("://") else {
        return Vec::new();
    };
    let scheme = scheme.to_ascii_lowercase();
    let mut parts = rest.split('/');
    let authority = parts.next().unwrap_or("");
    let host = authority
        .rsplit_once('@')
        .map(|(_, host)| host)
        .unwrap_or(authority)
        .split(':')
        .next()
        .unwrap_or("");
    let share = parts.find(|part| !part.is_empty());
    let base = match scheme.as_str() {
        "smb" | "afp" | "dav" | "davs" => share.unwrap_or(host).to_string(),
        "nfs" | "sftp" => host.to_string(),
        _ => return Vec::new(),
    };
    let base = percent_decode(&base);
    if base.trim().is_empty() {
        return Vec::new();
    }
    let mut out = vec![format!("/Volumes/{base}")];
    for index in 1..=4 {
        out.push(format!("/Volumes/{base}-{index}"));
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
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
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MacMount {
    pub device: String,
    pub mount_point: String,
    pub fs_type: String,
    pub options: Vec<String>,
    pub read_only: bool,
}

/// Parses macOS `mount` output lines:
/// `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)`.
pub fn parse_mount_output(text: &str) -> Vec<MacMount> {
    let mut mounts = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        let Some((device, rest)) = line.split_once(" on ") else {
            continue;
        };
        let Some(open) = rest.rfind(" (") else {
            continue;
        };
        if !rest.ends_with(')') || open == 0 {
            continue;
        }
        let mount_point = rest[..open].trim().to_string();
        let options_text = &rest[open + 2..rest.len() - 1];
        let mut options: Vec<String> = options_text
            .split(',')
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty())
            .collect();
        if options.is_empty() {
            continue;
        }
        let fs_type = options.remove(0);
        let read_only = options.iter().any(|value| value == "read-only");
        if mount_point.is_empty() {
            continue;
        }
        mounts.push(MacMount {
            device: device.trim().to_string(),
            mount_point,
            fs_type,
            options,
            read_only,
        });
    }
    mounts
}

/// Parses `dns-sd -B _smb._tcp local.` Add lines into `(instance, service)`
/// pairs. Remove lines, headers and unresolved rows are ignored.
pub fn parse_dns_sd_output(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 6 {
            continue;
        }
        if !tokens.contains(&"Add") {
            continue;
        }
        let Some(service_index) = tokens
            .iter()
            .position(|token| token.contains("._tcp.") || token.contains("._tcp"))
        else {
            continue;
        };
        let service = tokens[service_index].to_string();
        let instance = tokens[service_index + 1..].join(" ");
        if instance.trim().is_empty() {
            continue;
        }
        if !out.iter().any(|(name, _)| name == &instance) {
            out.push((instance, service));
        }
    }
    out
}

/// Parses a macOS `.webloc` property list into its URL string.
pub fn parse_webloc(text: &str) -> Option<String> {
    let value = Value::from_reader_xml(Cursor::new(text.as_bytes())).ok()?;
    let dict = value.as_dictionary()?;
    let url = dict.get("URL")?.as_string()?.trim();
    if url.is_empty() {
        None
    } else {
        Some(url.to_string())
    }
}

fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Formats a Finder-compatible `.webloc` XML property list.
pub fn format_webloc(url: &str, name: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>URL</key>\n\t<string>{}</string>\n\t<key>Title</key>\n\t<string>{}</string>\n</dict>\n</plist>\n",
        xml_escape(url),
        xml_escape(name)
    )
}

/// Maps `diskutil` content/filesystem strings to shared filesystem kinds.
pub fn fs_from_macos_content(content: &str) -> FsKind {
    let lower = content.trim().to_ascii_lowercase();
    match lower.as_str() {
        "apple_apfs" | "apfs" | "apple_apfs_container" | "apple_apfs_recovery" => FsKind::Apfs,
        "apple_hfs" | "apple_hfsx" | "hfs+" | "hfsplus" | "hfsx" => FsKind::HfsPlus,
        "apple_hfs_classic" | "hfs" => FsKind::Hfs,
        "efi" | "efi system partition" | "dos_fat_32" | "ms-dos fat32" | "msdos" => FsKind::Fat32,
        "dos_fat_16" | "fat16" => FsKind::Fat16,
        "dos_fat_12" | "fat12" => FsKind::Fat12,
        "exfat" | "ms-dos exfat" | "windows_exfat" => FsKind::Exfat,
        "windows_ntfs" | "ntfs" | "microsoft basic data" => {
            if lower == "microsoft basic data" {
                FsKind::Unknown
            } else {
                FsKind::Ntfs
            }
        }
        "linux filesystem" | "linux" => FsKind::Ext4,
        "linux swap" => FsKind::Swap,
        "linux lvm" => FsKind::Lvm2,
        "iso9660" | "cd_9660" => FsKind::Iso9660,
        "udf" => FsKind::Udf,
        other => FsKind::from_name(other),
    }
}

pub fn macos_type_label(kind: FsKind) -> &'static str {
    match kind {
        FsKind::Apfs => "Apple APFS",
        FsKind::HfsPlus => "Apple HFS+",
        FsKind::Hfs => "Apple HFS",
        FsKind::Ntfs => "Windows NTFS",
        FsKind::Exfat => "exFAT",
        FsKind::Fat32 => "FAT32",
        FsKind::Fat16 => "FAT16",
        FsKind::Fat12 => "FAT12",
        other => other.display_name(),
    }
}

pub fn is_cloud_placeholder_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".icloud")
        || lower.ends_with(".nextcloud")
        || lower.ends_with(".owncloud")
        || lower.ends_with(".dropbox")
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DiskutilPartition {
    pub identifier: String,
    pub size: u64,
    pub content: String,
    pub name: String,
    pub mount_point: Option<String>,
    pub uuid: Option<String>,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DiskutilDisk {
    pub identifier: String,
    pub size: u64,
    pub content: String,
    pub media_name: Option<String>,
    pub internal: Option<bool>,
    pub ejectable: Option<bool>,
    pub partitions: Vec<DiskutilPartition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DiskutilInfo {
    pub media_name: Option<String>,
    pub volume_name: Option<String>,
    pub bus_protocol: Option<String>,
    pub ejectable: Option<bool>,
    pub internal: Option<bool>,
    pub removable_media: Option<bool>,
    pub total_size: Option<u64>,
    pub filesystem: Option<String>,
    pub volume_uuid: Option<String>,
    pub serial: Option<String>,
    pub mount_point: Option<String>,
    pub read_only: Option<bool>,
}

fn text_field(dict: &plist::Dictionary, key: &str) -> Option<String> {
    match dict.get(key)? {
        Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Integer(value) => Some(value.to_string()),
        _ => None,
    }
}

fn bool_field(dict: &plist::Dictionary, key: &str) -> Option<bool> {
    match dict.get(key)? {
        Value::Boolean(value) => Some(*value),
        Value::String(text) => parse_default_bool(text),
        Value::Integer(value) => Some(value.as_unsigned().map(|v| v != 0).unwrap_or(false)),
        _ => None,
    }
}

fn u64_field(dict: &plist::Dictionary, key: &str) -> Option<u64> {
    match dict.get(key)? {
        Value::Integer(value) => value.as_unsigned(),
        Value::Real(value) => Some(*value as u64),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

fn parse_partition(value: &Value) -> Option<DiskutilPartition> {
    let dict = value.as_dictionary()?;
    let identifier = text_field(dict, "DeviceIdentifier")
        .or_else(|| text_field(dict, "DeviceNode"))
        .unwrap_or_default();
    let content = text_field(dict, "Content").unwrap_or_default();
    let name = text_field(dict, "VolumeName")
        .or_else(|| text_field(dict, "VolumeLabel"))
        .or_else(|| text_field(dict, "Name"))
        .unwrap_or_default();
    let mount_point = text_field(dict, "MountPoint");
    let uuid = text_field(dict, "VolumeUUID").or_else(|| text_field(dict, "DiskUUID"));
    let read_only = bool_field(dict, "VolumeReadOnly")
        .or_else(|| bool_field(dict, "ReadOnlyVolume"))
        .or_else(|| bool_field(dict, "ReadOnly"))
        .unwrap_or(false);
    let size = u64_field(dict, "Size").unwrap_or(0);
    Some(DiskutilPartition {
        identifier,
        size,
        content,
        name,
        mount_point,
        uuid,
        read_only,
    })
}

fn parse_disk(value: &Value) -> Option<DiskutilDisk> {
    let dict = value.as_dictionary()?;
    let identifier = text_field(dict, "DeviceIdentifier")
        .or_else(|| text_field(dict, "DeviceNode"))
        .unwrap_or_default();
    if identifier.is_empty() {
        return None;
    }
    let size = u64_field(dict, "Size").unwrap_or(0);
    let content = text_field(dict, "Content").unwrap_or_default();
    let media_name = text_field(dict, "MediaName")
        .or_else(|| text_field(dict, "VolumeName"))
        .or_else(|| text_field(dict, "Name"));
    let mut partitions: Vec<DiskutilPartition> = Vec::new();
    for key in ["Partitions", "APFSVolumes", "APFSPhysicalStores"] {
        if let Some(array) = dict.get(key).and_then(Value::as_array) {
            for item in array {
                if let Some(partition) = parse_partition(item) {
                    partitions.push(partition);
                }
            }
        }
    }
    Some(DiskutilDisk {
        identifier,
        size,
        content,
        media_name,
        internal: bool_field(dict, "Internal"),
        ejectable: bool_field(dict, "Ejectable"),
        partitions,
    })
}

/// Parses `diskutil list -plist` XML output.
pub fn parse_diskutil_list_plist(text: &str) -> Result<Vec<DiskutilDisk>, String> {
    let value = Value::from_reader_xml(Cursor::new(text.as_bytes()))
        .map_err(|error| format!("diskutil plist could not be parsed: {error}"))?;
    let dict = value
        .as_dictionary()
        .ok_or_else(|| "diskutil plist root is not a dictionary".to_string())?;
    let entries = dict
        .get("AllDisksAndPartitions")
        .and_then(Value::as_array)
        .ok_or_else(|| "diskutil plist has no AllDisksAndPartitions array".to_string())?;
    Ok(entries.iter().filter_map(parse_disk).collect())
}

/// Parses `diskutil info -plist <device>` output.
pub fn parse_diskutil_info_plist(text: &str) -> Option<DiskutilInfo> {
    let value = Value::from_reader_xml(Cursor::new(text.as_bytes())).ok()?;
    let dict = value.as_dictionary()?;
    Some(DiskutilInfo {
        media_name: text_field(dict, "MediaName"),
        volume_name: text_field(dict, "VolumeName"),
        bus_protocol: text_field(dict, "BusProtocol"),
        ejectable: bool_field(dict, "Ejectable"),
        internal: bool_field(dict, "Internal"),
        removable_media: bool_field(dict, "RemovableMedia")
            .or_else(|| bool_field(dict, "RemovableMediaOrExternalDevice")),
        total_size: u64_field(dict, "TotalSize").or_else(|| u64_field(dict, "Size")),
        filesystem: text_field(dict, "FilesystemType")
            .or_else(|| text_field(dict, "FilesystemName")),
        volume_uuid: text_field(dict, "VolumeUUID").or_else(|| text_field(dict, "DiskUUID")),
        serial: text_field(dict, "DiskSerialNumber").or_else(|| text_field(dict, "SerialNumber")),
        mount_point: text_field(dict, "MountPoint"),
        read_only: bool_field(dict, "ReadOnlyVolume").or_else(|| bool_field(dict, "ReadOnly")),
    })
}

/// Guesses `diskutil info` media kind/transport strings for the UI.
pub fn transport_from_bus_protocol(protocol: &str) -> &'static str {
    let lower = protocol.to_ascii_lowercase();
    if lower.contains("usb") {
        "usb"
    } else if lower.contains("pci") || lower.contains("sata") || lower.contains("ahci") {
        "sata"
    } else if lower.contains("nvme") {
        "nvme"
    } else if lower.contains("sd") {
        "sd"
    } else if lower.contains("virtual") || lower.contains("disk image") {
        "virtual"
    } else {
        "unknown"
    }
}

/// Truncates an error/output string for typed error details.
pub fn shorten_detail(text: &str, limit: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= limit {
        return trimmed.to_string();
    }
    let shortened: String = trimmed.chars().take(limit).collect();
    format!("{shortened}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_applescript_and_shell_values() {
        assert_eq!(
            applescript_escape("a \"b\" \\ c\nd"),
            "a \\\"b\\\" \\\\ c\\nd"
        );
        assert_eq!(shell_single_quote("it's ok"), "'it'\\''s ok'");
        assert_eq!(xattr_name("kestrel.tags"), "com.kestrel.tags");
        assert_eq!(xattr_name("com.kestrel.comments"), "com.kestrel.comments");
        assert_eq!(xattr_name("custom"), "com.kestrel.custom");
    }

    #[test]
    fn normalizes_network_uris_and_predicts_volume_paths() {
        assert_eq!(
            normalize_network_uri("smb://nas.local/Team Share/").unwrap(),
            "smb://nas.local/Team Share"
        );
        assert_eq!(
            normalize_network_uri(r"\\nas.local\Team").unwrap(),
            "smb://nas.local/Team"
        );
        assert!(normalize_network_uri("http://example.com").is_err());
        assert!(normalize_network_uri("smb:///share").is_err());
        assert!(normalize_network_uri("").is_err());
        let candidates = volume_candidates_for_uri("smb://nas.local/Team%20Share");
        assert_eq!(candidates[0], "/Volumes/Team Share");
        assert_eq!(candidates[1], "/Volumes/Team Share-1");
        assert_eq!(
            volume_candidates_for_uri("nfs://server/export")[0],
            "/Volumes/server"
        );
    }

    #[test]
    fn parses_mount_output_with_spaces_and_flags() {
        let text = "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n\
                    /dev/disk4s1 on /Volumes/My USB Drive (exfat, local, nodev, nosuid, noowners)\n";
        let mounts = parse_mount_output(text);
        assert_eq!(mounts.len(), 2);
        assert_eq!(mounts[0].mount_point, "/");
        assert_eq!(mounts[0].fs_type, "apfs");
        assert!(mounts[0].read_only);
        assert_eq!(mounts[1].mount_point, "/Volumes/My USB Drive");
        assert_eq!(mounts[1].fs_type, "exfat");
        assert!(!mounts[1].read_only);
    }

    #[test]
    fn parses_dns_sd_browse_output() {
        let text = "Browsing for _smb._tcp.local.\n\
DATE: ---Sat 26 Dec 2026---\n\
12:00:00.100  Add        3   4 local.               _smb._tcp.          Home NAS\n\
12:00:01.200  Add        2   5 local.               _afp._tcp.          Time Capsule\n\
12:00:02.300  Remove     3   4 local.               _smb._tcp.          Home NAS\n";
        let hosts = parse_dns_sd_output(text);
        assert_eq!(
            hosts,
            vec![
                ("Home NAS".to_string(), "_smb._tcp.".to_string()),
                ("Time Capsule".to_string(), "_afp._tcp.".to_string())
            ]
        );
    }

    #[test]
    fn webloc_round_trips_and_escapes_xml() {
        let url = "https://example.com/a?x=1&y=2";
        let text = format_webloc(url, "A & B");
        assert!(text.contains("&amp;"));
        assert_eq!(parse_webloc(&text).as_deref(), Some(url));
        assert!(parse_webloc("not a plist").is_none());
    }

    #[test]
    fn maps_macos_content_and_cloud_placeholders() {
        assert_eq!(fs_from_macos_content("Apple_APFS"), FsKind::Apfs);
        assert_eq!(fs_from_macos_content("Apple_HFS"), FsKind::HfsPlus);
        assert_eq!(fs_from_macos_content("EFI"), FsKind::Fat32);
        assert_eq!(fs_from_macos_content("Windows_NTFS"), FsKind::Ntfs);
        assert_eq!(
            fs_from_macos_content("Microsoft Basic Data"),
            FsKind::Unknown
        );
        assert!(is_cloud_placeholder_name("Report.pdf.icloud"));
        assert!(is_cloud_placeholder_name("Photo.nextcloud"));
        assert!(!is_cloud_placeholder_name("Report.pdf"));
    }

    #[test]
    fn parses_diskutil_list_and_info_plists() {
        let list = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>AllDisksAndPartitions</key><array>
<dict>
  <key>DeviceIdentifier</key><string>disk0</string>
  <key>Size</key><integer>1000000000</integer>
  <key>Content</key><string>GUID_partition_scheme</string>
  <key>Internal</key><true/>
  <key>Partitions</key><array>
    <dict>
      <key>DeviceIdentifier</key><string>disk0s1</string>
      <key>Size</key><integer>200000000</integer>
      <key>Content</key><string>EFI</string>
    </dict>
    <dict>
      <key>DeviceIdentifier</key><string>disk0s2</string>
      <key>Size</key><integer>800000000</integer>
      <key>Content</key><string>Apple_APFS</string>
    </dict>
  </array>
</dict>
<dict>
  <key>DeviceIdentifier</key><string>disk3</string>
  <key>Size</key><integer>800000000</integer>
  <key>Content</key><string>Apple_APFS</string>
  <key>Partitions</key><array>
    <dict>
      <key>DeviceIdentifier</key><string>disk3s1</string>
      <key>Size</key><integer>800000000</integer>
      <key>Content</key><string>APFS</string>
      <key>VolumeName</key><string>Macintosh HD</string>
      <key>MountPoint</key><string>/</string>
      <key>VolumeUUID</key><string>11111111-2222-3333-4444-555555555555</string>
    </dict>
  </array>
</dict>
</array></dict></plist>"#;
        let disks = parse_diskutil_list_plist(list).unwrap();
        assert_eq!(disks.len(), 2);
        assert_eq!(disks[0].identifier, "disk0");
        assert_eq!(disks[0].partitions.len(), 2);
        assert_eq!(disks[0].partitions[1].content, "Apple_APFS");
        assert_eq!(disks[1].partitions[0].name, "Macintosh HD");
        assert_eq!(disks[1].partitions[0].mount_point.as_deref(), Some("/"));
        assert!(parse_diskutil_list_plist("not xml").is_err());

        let info = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>MediaName</key><string>USB Drive</string>
  <key>BusProtocol</key><string>USB</string>
  <key>Ejectable</key><true/>
  <key>RemovableMedia</key><true/>
  <key>TotalSize</key><integer>32000000000</integer>
  <key>FilesystemType</key><string>exfat</string>
  <key>DiskSerialNumber</key><string>ABC123</string>
  <key>MountPoint</key><string>/Volumes/USB Drive</string>
  <key>ReadOnlyVolume</key><false/>
</dict></plist>"#;
        let parsed = parse_diskutil_info_plist(info).unwrap();
        assert_eq!(parsed.media_name.as_deref(), Some("USB Drive"));
        assert_eq!(parsed.bus_protocol.as_deref(), Some("USB"));
        assert_eq!(parsed.ejectable, Some(true));
        assert_eq!(parsed.total_size, Some(32_000_000_000));
        assert_eq!(parsed.filesystem.as_deref(), Some("exfat"));
        assert_eq!(parsed.serial.as_deref(), Some("ABC123"));
        assert_eq!(transport_from_bus_protocol("USB"), "usb");
        assert_eq!(transport_from_bus_protocol("Apple Fabric"), "unknown");
    }

    #[test]
    fn maps_apple_accent_colors_and_booleans() {
        assert_eq!(apple_accent_hex(4), "#007aff");
        assert_eq!(apple_accent_hex(0), "#ff5257");
        assert_eq!(apple_accent_hex(99), "#007aff");
        assert_eq!(parse_default_bool("1"), Some(true));
        assert_eq!(parse_default_bool("0"), Some(false));
        assert_eq!(parse_default_bool("maybe"), None);
        assert_eq!(shorten_detail("  abcdef  ", 3), "abc…");
    }
}
