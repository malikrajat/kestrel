//! Shared `file://` URI decoding used by clipboard, link, path and library
//! metadata parsing so edge cases (percent escapes, localhost, UNC, drive
//! letters, invalid input) behave consistently across all callers.

/// Strictly percent-decodes a URI path; invalid or truncated escapes fail.
pub fn percent_decode_strict(value: &str) -> Option<Vec<u8>> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[index + 1])?;
            let lo = hex_val(bytes[index + 2])?;
            out.push((hi << 4) | lo);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    Some(out)
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decodes a `file://` URI into a local path string. Drive paths are always
/// normalized to Windows backslash form (so URI lists round-trip across hosts);
/// non-local authorities are rejected on Unix and mapped to UNC paths on
/// Windows. Returns `None` for non-file URIs, malformed percent escapes,
/// NUL bytes, or unsupported remote authorities.
pub fn file_uri_to_local_path(uri: &str) -> Option<String> {
    let trimmed = uri.trim();
    if trimmed.len() < 7 || !trimmed[..7].eq_ignore_ascii_case("file://") {
        return None;
    }
    let rest = &trimmed[7..];
    let (host, raw_path): (Option<&str>, String) = if let Some(after) = rest.strip_prefix('/') {
        (None, format!("/{after}"))
    } else {
        let (host, after) = rest.split_once('/')?;
        if host.is_empty() {
            return None;
        }
        (Some(host), format!("/{after}"))
    };
    if let Some(host) = host {
        if !host.eq_ignore_ascii_case("localhost") && !cfg!(windows) {
            return None;
        }
    }
    let decoded_bytes = percent_decode_strict(&raw_path)?;
    let decoded = String::from_utf8(decoded_bytes).ok()?;
    if decoded.is_empty() || decoded.contains('\0') {
        return None;
    }
    if let Some(host) = host {
        if !host.eq_ignore_ascii_case("localhost") {
            // UNC form: file://server/share/path -> \\server\share\path
            if host.contains([':', '\\', '\0']) || host.chars().any(char::is_whitespace) {
                return None;
            }
            let tail = decoded.trim_start_matches('/').replace('/', "\\");
            if tail.is_empty() {
                return None;
            }
            return Some(format!("\\\\{host}\\{tail}"));
        }
    }
    if let Some(unc_tail) = decoded.strip_prefix("//") {
        return Some(if cfg!(windows) {
            format!("\\\\{}", unc_tail.replace('/', "\\"))
        } else {
            decoded
        });
    }
    let bytes = decoded.as_bytes();
    if bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        return Some(format!(
            "{}{}",
            &decoded[1..3],
            decoded[3..].replace('/', "\\")
        ));
    }
    if !decoded.starts_with('/') {
        return None;
    }
    Some(decoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_local_drive_and_unicode_paths() {
        assert_eq!(
            file_uri_to_local_path("file:///C:/Users/Rajat/My%20Docs").as_deref(),
            Some(r"C:\Users\Rajat\My Docs")
        );
        assert_eq!(
            file_uri_to_local_path("file:///home/user/caf%C3%A9.txt").as_deref(),
            Some("/home/user/caf\u{e9}.txt")
        );
        assert_eq!(
            file_uri_to_local_path("file://localhost/tmp/a%20b").as_deref(),
            Some("/tmp/a b")
        );
    }

    #[test]
    fn rejects_invalid_escapes_and_looks_like_non_file_uris() {
        assert_eq!(file_uri_to_local_path("file:///%ZZ"), None);
        assert_eq!(file_uri_to_local_path("file:///tmp/%4"), None);
        assert_eq!(file_uri_to_local_path("file:///tmp/%00x"), None);
        assert_eq!(file_uri_to_local_path("https://example.com/x"), None);
        #[cfg(not(windows))]
        assert_eq!(file_uri_to_local_path("file://remote/share"), None);
        #[cfg(windows)]
        assert_eq!(
            file_uri_to_local_path("file://remote/share").as_deref(),
            Some(r"\\remote\share")
        );
    }
}
