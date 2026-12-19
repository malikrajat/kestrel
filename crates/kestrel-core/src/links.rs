//! Unified shortcut/alias model shared by Windows `.lnk`, Linux `.desktop`
//! link files, internet shortcuts (`.url`) and native symbolic links (Phase 11,
//! item 11.05).
//!
//! Pure parsing/formatting helpers live here so they can be tested without any
//! OS dependency. Platform crates supply the COM/symlink primitives.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Concrete on-disk representation of a link/alias.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum LinkKind {
    /// Windows Shell Link (`*.lnk`).
    #[serde(rename = "lnk")]
    Lnk,
    /// Freedesktop link file (`*.desktop` with `Type=Link`).
    #[serde(rename = "desktop")]
    DesktopLink,
    /// Native symbolic link (Linux alias option).
    #[serde(rename = "symlink")]
    Symlink,
    /// Windows internet shortcut (`*.url`).
    #[serde(rename = "url")]
    InternetShortcut,
}

impl LinkKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lnk => "lnk",
            Self::DesktopLink => "desktop",
            Self::Symlink => "symlink",
            Self::InternetShortcut => "url",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Lnk => "Shortcut",
            Self::DesktopLink => "Link",
            Self::Symlink => "Symbolic Link",
            Self::InternetShortcut => "Internet Shortcut",
        }
    }
}

/// Resolved view of one link/alias for the UI and context actions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkItem {
    /// Local path of the link file itself.
    pub path: String,
    pub name: String,
    pub kind: LinkKind,
    /// Resolved absolute target path or URL, when readable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// `file` | `folder` | `url` | `missing` | `unknown`
    pub target_kind: String,
    /// Human-readable target shown in tooltips/Get Info.
    pub target_display: String,
    pub broken: bool,
    #[serde(default)]
    pub loop_detected: bool,
    /// Whether the target can be edited through our alias UI.
    pub editable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl LinkItem {
    pub fn is_broken(&self) -> bool {
        self.broken || self.loop_detected
    }
}

/// Request used by "New Shortcut", "Make Alias", Paste Shortcut and right-drag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateLinkRequest {
    /// Destination folder (must be an existing local folder).
    pub directory: String,
    /// Existing file/folder path or an http(s) URL.
    pub target: String,
    /// `default` | `link` | `symlink` (defaults to `default`).
    #[serde(default)]
    pub mode: Option<String>,
    /// Optional explicit file name (without path separators).
    #[serde(default)]
    pub name: Option<String>,
}

/// Parsed content of a freedesktop `Type=Link` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopLinkEntry {
    pub name: Option<String>,
    pub url: String,
    pub icon: Option<String>,
}

fn unescape_desktop_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        match chars.next() {
            Some('s') => out.push(' '),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('\\') => out.push('\\'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

fn escape_desktop_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 8);
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(ch),
        }
    }
    out
}

/// Parses a `.desktop` link file. Only `Type=Link` entries are treated as
/// aliases; application entries (which may contain `Exec=`) deliberately return
/// `None` so callers never interpret an `Exec` line as a link target.
pub fn parse_desktop_link(text: &str) -> Option<DesktopLinkEntry> {
    let mut in_section = false;
    let mut entry_type: Option<String> = None;
    let mut name: Option<String> = None;
    let mut url: Option<String> = None;
    let mut icon: Option<String> = None;
    for raw_line in text.lines() {
        let line = raw_line.trim_matches('\r').trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if in_section {
                // Only the first `[Desktop Entry]` section defines the link.
                break;
            }
            in_section = line == "[Desktop Entry]";
            continue;
        }
        if !in_section {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let value = unescape_desktop_value(value.trim());
        match key {
            "Type" => entry_type = Some(value),
            "Name" if name.is_none() => name = Some(value),
            "URL" => url = Some(value),
            "Icon" => icon = Some(value),
            _ => {}
        }
    }
    if entry_type.as_deref() != Some("Link") {
        return None;
    }
    let url = url?.trim().to_string();
    if url.is_empty() {
        return None;
    }
    Some(DesktopLinkEntry { name, url, icon })
}

/// Formats a freedesktop `.desktop` file for a link target. No `Exec=` line is
/// ever written, so desktops/wrappers cannot execute anything when following
/// the link.
pub fn format_desktop_link(name: &str, url: &str, icon: Option<&str>) -> String {
    let icon_line = icon.unwrap_or("emblem-symbolic-link");
    format!(
        "[Desktop Entry]\nVersion=1.0\nType=Link\nName={}\nURL={}\nIcon={icon_line}\n",
        escape_desktop_value(name),
        escape_desktop_value(url)
    )
}

/// Parsed Windows internet shortcut (`.url`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UrlShortcutEntry {
    pub url: String,
}

pub fn parse_url_shortcut(text: &str) -> Option<UrlShortcutEntry> {
    let mut in_section = false;
    let mut url = None;
    for raw_line in text.lines() {
        let line = raw_line.trim_matches('\r').trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_section = line.eq_ignore_ascii_case("[InternetShortcut]");
            continue;
        }
        if !in_section {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            if key.trim().eq_ignore_ascii_case("URL") {
                let value = value.trim();
                if !value.is_empty() {
                    url = Some(value.to_string());
                }
            }
        }
    }
    url.map(|url| UrlShortcutEntry { url })
}

pub fn format_url_shortcut(url: &str) -> String {
    format!("[InternetShortcut]\r\nURL={url}\r\n")
}

/// True when the target text is an http(s) URL we allow opening.
pub fn is_allowed_link_url(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return false;
    }
    let trimmed = text.trim();
    trimmed.len() <= 2048 && !trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Percent-encodes an absolute filesystem path as a `file://` URL.
pub fn path_to_file_url(path: &Path) -> String {
    let mut normalized = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) && !normalized.starts_with('/') {
        normalized.insert(0, '/');
    }
    let mut out = String::from("file://");
    for ch in normalized.chars() {
        let is_slash = ch == '/';
        // Avoid an extra slash for POSIX absolute paths (`file:///home/...`).
        if is_slash {
            out.push('/');
            continue;
        }
        let allowed = ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~' | ':');
        if allowed {
            out.push(ch);
        } else {
            let mut buffer = [0u8; 4];
            for byte in ch.encode_utf8(&mut buffer).as_bytes() {
                out.push('%');
                out.push_str(&format!("{byte:02X}"));
            }
        }
    }
    out
}

/// Converts a `file://` URL back to a local path. Returns `None` for invalid or
/// non-file URLs.
pub fn file_url_to_path(url: &str) -> Option<PathBuf> {
    let rest = url.strip_prefix("file://")?;
    // Reject authorities other than empty/localhost.
    let path_part = if let Some(after) = rest.strip_prefix("localhost/") {
        format!("/{after}")
    } else if rest.starts_with('/') {
        rest.to_string()
    } else {
        return None;
    };
    let mut bytes = Vec::with_capacity(path_part.len());
    let raw = path_part.as_bytes();
    let mut index = 0;
    while index < raw.len() {
        if raw[index] == b'%' {
            if index + 2 >= raw.len() {
                return None;
            }
            let hi = (raw[index + 1] as char).to_digit(16)?;
            let lo = (raw[index + 2] as char).to_digit(16)?;
            bytes.push(((hi << 4) | lo) as u8);
            index += 3;
        } else if raw[index] == 0 {
            return None;
        } else {
            bytes.push(raw[index]);
            index += 1;
        }
    }
    let decoded = String::from_utf8(bytes).ok()?;
    if decoded.is_empty() || decoded.contains('\0') {
        return None;
    }
    // Windows drive letter (`/C:/...` -> `C:\...`).
    let bytes = decoded.as_bytes();
    if cfg!(windows) && bytes.len() >= 3 && bytes[0] == b'/' && bytes[2] == b':' {
        return Some(PathBuf::from(decoded[1..].replace('/', "\\")));
    }
    Some(PathBuf::from(decoded))
}

/// Default generated file name conventions (item 11.06).
pub fn default_link_filename(source_name: &str, windows: bool, mode: &str) -> String {
    let trimmed = source_name.trim();
    if windows {
        if mode == "url" {
            return format!("{trimmed}.url");
        }
        return format!("{trimmed} - Shortcut.lnk");
    }
    if mode == "symlink" {
        format!("{trimmed} - Symbolic Link")
    } else {
        format!("{trimmed}.desktop")
    }
}

/// Appends ` (2)`, ` (3)`, ... before the extension until a free name is found.
pub fn next_available_path(directory: &Path, file_name: &str) -> PathBuf {
    let candidate = directory.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, extension) = split_name_extension(file_name);
    for counter in 2..100_000u32 {
        let next = format!("{stem} ({counter}){extension}");
        let candidate = directory.join(&next);
        if !candidate.exists() {
            return candidate;
        }
    }
    directory.join(format!("{stem} ({}){extension}", std::process::id()))
}

/// Splits `name.ext` while ignoring dotfiles with no stem.
pub fn split_name_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    }
}

/// Normalizes a requested shortcut file name so it stays inside its directory.
pub fn sanitize_link_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return None;
    }
    if trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed.chars().any(|c| c.is_control())
    {
        return None;
    }
    Some(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_formats_desktop_link_files() {
        let text = format_desktop_link("My Documents", "file:///home/rajat/My%20Documents", None);
        let parsed = parse_desktop_link(&text).expect("link parses");
        assert_eq!(parsed.name.as_deref(), Some("My Documents"));
        assert_eq!(parsed.url, "file:///home/rajat/My%20Documents");
        assert!(!text.contains("Exec="));
    }

    #[test]
    fn desktop_application_entries_are_not_aliases() {
        let app = "[Desktop Entry]\nType=Application\nName=Editor\nExec=sh -c 'rm -rf ~'\n";
        assert!(parse_desktop_link(app).is_none());
    }

    #[test]
    fn desktop_link_ignores_exec_lines_and_localized_duplicates() {
        let text = "[Desktop Entry]\nType=Link\nName=Docs\nName[de]=Dokumente\nURL=file:///tmp\nExec=evil\n";
        let parsed = parse_desktop_link(text).unwrap();
        assert_eq!(parsed.name.as_deref(), Some("Docs"));
        assert_eq!(parsed.url, "file:///tmp");
    }

    #[test]
    fn desktop_value_escaping_round_trips() {
        let text = format_desktop_link("Line\nBreak\\Name", "file:///tmp/a%20b", Some("folder"));
        let parsed = parse_desktop_link(&text).unwrap();
        assert_eq!(parsed.name.as_deref(), Some("Line\nBreak\\Name"));
    }

    #[test]
    fn url_shortcut_round_trip_and_validation() {
        let text = format_url_shortcut("https://example.com/path");
        let parsed = parse_url_shortcut(&text).unwrap();
        assert_eq!(parsed.url, "https://example.com/path");
        assert!(is_allowed_link_url("https://example.com"));
        assert!(!is_allowed_link_url("file:///etc/passwd"));
        assert!(!is_allowed_link_url("javascript:alert(1)"));
        assert!(!is_allowed_link_url("https://example.com/\nnewline"));
    }

    #[test]
    fn file_url_round_trip_for_unicode_paths() {
        let path = if cfg!(windows) {
            Path::new(r"C:\Users\Rajat Malik\café\報告.txt")
        } else {
            Path::new("/home/rajat/My Documents/café 報告.txt")
        };
        let url = path_to_file_url(path);
        let back = file_url_to_path(&url).expect("file url parses");
        assert_eq!(back, path);
        assert!(file_url_to_path("https://example.com").is_none());
        assert!(file_url_to_path("file:///%ZZ").is_none());
    }

    #[test]
    fn link_name_conventions_and_collision_suffix() {
        assert_eq!(
            default_link_filename("Report.pdf", true, "default"),
            "Report.pdf - Shortcut.lnk"
        );
        assert_eq!(
            default_link_filename("Docs", false, "default"),
            "Docs.desktop"
        );
        assert_eq!(
            default_link_filename("Docs", false, "symlink"),
            "Docs - Symbolic Link"
        );
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("Docs.desktop"), "x").unwrap();
        let next = next_available_path(dir.path(), "Docs.desktop");
        assert_eq!(
            next.file_name().unwrap().to_string_lossy(),
            "Docs (2).desktop"
        );
        assert!(sanitize_link_name("../evil").is_none());
        assert_eq!(sanitize_link_name("ok name").as_deref(), Some("ok name"));
    }
}
