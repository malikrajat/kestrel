//! Shared clipboard payload used by both platform clipboard adapters and the
//! frontend IPC contract (Phase 4, items 4.05/4.06).

use serde::{Deserialize, Serialize};

/// File clipboard payload exchanged with the OS clipboard.
///
/// `paths` are local filesystem paths (or virtual item identifiers for future
/// providers); `cut` distinguishes cut from copy; `internal` carries an opaque
/// JSON payload describing app-internal items (for virtual locations).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPayload {
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub cut: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub internal: Option<String>,
}

impl ClipboardPayload {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.paths.is_empty() && self.internal.is_none()
    }
}

/// Percent-encodes a URI path segment (keeps `/` separators).
pub fn percent_encode_path(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~' | b':' | b'\\');
        if keep {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

/// Decodes `%XX` escapes from a URI path.
pub fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Builds `file://` URIs for local paths.
pub fn paths_to_file_uris(paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .map(|path| {
            let normalized = path.replace('\\', "/");
            if normalized.starts_with("//") {
                // UNC path: file://server/share/...
                format!("file:{}", percent_encode_path(&normalized))
            } else if normalized.starts_with('/') {
                format!("file://{}", percent_encode_path(&normalized))
            } else {
                format!("file:///{}", percent_encode_path(&normalized))
            }
        })
        .collect()
}

/// Parses a single `file://` URI (or plain absolute path) into a local path.
pub fn file_uri_to_path(uri: &str) -> Option<String> {
    let trimmed = uri.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("file://") {
        let decoded = percent_decode(rest);
        // Windows file:///C:/... -> strip the leading slash before the drive.
        if decoded.len() >= 3 {
            let bytes = decoded.as_bytes();
            if bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
                return Some(decoded[1..].replace('/', "\\"));
            }
        }
        if let Some(unc) = decoded.strip_prefix("//") {
            return Some(format!("\\\\{}", unc.replace('/', "\\")));
        }
        if decoded.starts_with('/') {
            return Some(decoded);
        }
        return None;
    }
    if trimmed.starts_with('/') || trimmed.starts_with("\\\\") {
        return Some(trimmed.to_string());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Some(trimmed.to_string());
    }
    None
}

/// Encodes a `text/uri-list` payload (CRLF separated lines).
pub fn format_uri_list(paths: &[String]) -> String {
    let mut out = String::new();
    for uri in paths_to_file_uris(paths) {
        out.push_str(&uri);
        out.push_str("\r\n");
    }
    out
}

/// Parses `text/uri-list` (ignores comments and blank lines).
pub fn parse_uri_list(text: &str) -> Vec<String> {
    let mut paths = Vec::new();
    for line in text.lines() {
        if let Some(path) = file_uri_to_path(line) {
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    paths
}

/// Encodes the GNOME copied-files payload (`copy`/`cut` + URIs).
pub fn format_gnome_copied_files(paths: &[String], cut: bool) -> String {
    let mut out = String::from(if cut { "cut" } else { "copy" });
    out.push('\n');
    for uri in paths_to_file_uris(paths) {
        out.push_str(&uri);
        out.push('\n');
    }
    out
}

/// Parses GNOME copied-files payload -> (cut, paths).
pub fn parse_gnome_copied_files(text: &str) -> (bool, Vec<String>) {
    let mut lines = text.lines();
    let first = lines.next().unwrap_or("").trim().to_ascii_lowercase();
    let cut = first == "cut";
    let mut paths = Vec::new();
    for line in lines {
        if let Some(path) = file_uri_to_path(line) {
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    (cut, paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uri_list_round_trip_handles_spaces_unicode_and_windows_drives() {
        let paths = vec![
            "/home/user/My Files/caf\u{e9}.txt".to_string(),
            "C:\\Users\\Rajat\\My Documents\\report #1.pdf".to_string(),
        ];
        let encoded = format_uri_list(&paths);
        assert!(encoded.contains("%20"));
        assert!(encoded.contains("file:///C:/Users/Rajat/My%20Documents"));
        let decoded = parse_uri_list(&encoded);
        assert_eq!(decoded, paths);
    }

    #[test]
    fn gnome_copied_files_marks_cut_and_copy() {
        let paths = vec!["/tmp/a b.txt".to_string()];
        let cut = format_gnome_copied_files(&paths, true);
        assert!(cut.starts_with("cut\n"));
        let (is_cut, parsed) = parse_gnome_copied_files(&cut);
        assert!(is_cut);
        assert_eq!(parsed, paths);
        let copy = format_gnome_copied_files(&paths, false);
        let (is_cut, parsed) = parse_gnome_copied_files(&copy);
        assert!(!is_cut);
        assert_eq!(parsed, paths);
    }

    #[test]
    fn ignores_comments_and_non_file_text() {
        let parsed = parse_uri_list("# comment\r\nfile:///tmp/a.txt\r\nhttps://example.com\r\n");
        assert_eq!(parsed, vec!["/tmp/a.txt".to_string()]);
        assert!(parse_uri_list("just some notes").is_empty());
    }

    #[test]
    fn clipboard_payload_serde_is_camel_case() {
        let payload = ClipboardPayload {
            paths: vec!["/tmp/a".into()],
            cut: true,
            internal: Some("{\"x\":1}".into()),
        };
        let json = serde_json::to_string(&payload).unwrap();
        assert!(json.contains("\"cut\":true"));
        assert!(json.contains("\"internal\""));
        let back: ClipboardPayload = serde_json::from_str(&json).unwrap();
        assert_eq!(back, payload);
    }
}
