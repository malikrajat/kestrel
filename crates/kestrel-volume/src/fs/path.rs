//! Inner-path normalization and per-filesystem name/size validation.

use super::VolumeFsError;
use crate::types::FsKind;

/// Maximum inner path length accepted from IPC/UI.
pub const MAX_INNER_PATH_BYTES: usize = 4096;
/// Maximum directory nesting for recursive operations.
pub const MAX_PATH_DEPTH: usize = 256;

/// Normalizes a volume-inner path: `\` becomes `/`, `.` segments are
/// dropped, empty segments collapse, and `..`/NUL are rejected (path
/// traversal never leaves the volume root).
pub fn normalize_inner_path(input: &str) -> Result<String, VolumeFsError> {
    if input.len() > MAX_INNER_PATH_BYTES {
        return Err(VolumeFsError::InvalidName(
            "The path is too long.".to_string(),
        ));
    }
    if input.contains('\0') {
        return Err(VolumeFsError::InvalidName(
            "The path contains an invalid character.".to_string(),
        ));
    }
    let normalized = input.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(VolumeFsError::InvalidName(
                "Path traversal outside the volume is not allowed.".to_string(),
            ));
        }
        parts.push(part);
    }
    if parts.len() > MAX_PATH_DEPTH {
        return Err(VolumeFsError::InvalidName(
            "The folder path is nested too deeply.".to_string(),
        ));
    }
    Ok(parts.join("/"))
}

/// Joins a normalized parent inner path and a single child name.
pub fn join_inner_path(parent: &str, child: &str) -> String {
    let parent = parent.trim_matches('/');
    let child = child.trim_matches('/');
    if parent.is_empty() {
        child.to_string()
    } else if child.is_empty() {
        parent.to_string()
    } else {
        format!("{parent}/{child}")
    }
}

/// Returns the parent inner path, or `None` when already at the root.
pub fn parent_inner_path(path: &str) -> Option<String> {
    let normalized = path.trim_matches('/');
    if normalized.is_empty() {
        return None;
    }
    match normalized.rsplit_once('/') {
        Some((parent, _)) => Some(parent.to_string()),
        None => Some(String::new()),
    }
}

/// Returns the final component of an inner path.
pub fn file_name_of(path: &str) -> &str {
    path.trim_matches('/')
        .rsplit_once('/')
        .map(|(_, name)| name)
        .unwrap_or_else(|| path.trim_matches('/'))
}

/// Whether the filesystem compares names case-insensitively.
pub fn is_case_insensitive(kind: FsKind) -> bool {
    matches!(
        kind,
        FsKind::Fat12
            | FsKind::Fat16
            | FsKind::Fat32
            | FsKind::Exfat
            | FsKind::Ntfs
            | FsKind::Apfs
            | FsKind::Hfs
            | FsKind::HfsPlus
            | FsKind::Iso9660
            | FsKind::Udf
    )
}

/// Validates a new single-component name for a filesystem before a write.
pub fn validate_new_name(kind: FsKind, name: &str) -> Result<(), VolumeFsError> {
    if name.is_empty() || name == "." || name == ".." {
        return Err(VolumeFsError::InvalidName(
            "The name is empty or reserved.".to_string(),
        ));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(VolumeFsError::InvalidName(
            "The name contains a path separator or invalid character.".to_string(),
        ));
    }
    let units = name.encode_utf16().count();
    let max_units = match kind {
        FsKind::Fat12 | FsKind::Fat16 | FsKind::Fat32 | FsKind::Exfat | FsKind::Ntfs => 255,
        FsKind::Ext2 | FsKind::Ext3 | FsKind::Ext4 => 255,
        _ => 255,
    };
    if units > max_units {
        return Err(VolumeFsError::NameTooLong(format!(
            "The name is too long for {} (maximum {max_units} characters).",
            kind.display_name()
        )));
    }
    match kind {
        FsKind::Fat12 | FsKind::Fat16 | FsKind::Fat32 | FsKind::Exfat => {
            validate_fat_exfat_name(name, kind)?;
        }
        _ => {}
    }
    Ok(())
}

fn validate_fat_exfat_name(name: &str, kind: FsKind) -> Result<(), VolumeFsError> {
    for ch in name.chars() {
        let code = ch as u32;
        if code < 0x20 {
            return Err(VolumeFsError::InvalidName(
                "The name contains a control character that FAT/exFAT cannot store.".to_string(),
            ));
        }
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            return Err(VolumeFsError::InvalidName(format!(
                "The name contains a character that {} cannot store: {ch}",
                kind.display_name()
            )));
        }
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(VolumeFsError::InvalidName(
            "FAT/exFAT names cannot end with a dot or a space.".to_string(),
        ));
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end_matches([' ', '.']);
    let upper = stem.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && matches!(upper.as_bytes()[3], b'1'..=b'9'));
    if reserved {
        return Err(VolumeFsError::InvalidName(format!(
            "'{name}' uses a reserved device name that FAT/exFAT cannot store."
        )));
    }
    Ok(())
}

/// Maximum file size for a filesystem (`None` = no practical limit).
pub fn max_file_size(kind: FsKind) -> Option<u64> {
    match kind {
        FsKind::Fat12 | FsKind::Fat16 | FsKind::Fat32 => Some(4_294_967_295),
        _ => None,
    }
}

/// Validates a file size before writing to a filesystem.
pub fn validate_file_size(kind: FsKind, size: u64) -> Result<(), VolumeFsError> {
    if let Some(limit) = max_file_size(kind) {
        if size > limit {
            return Err(VolumeFsError::TooLarge(format!(
                "{} cannot store files larger than 4 GB (this file is {:.2} GB). Use exFAT or split the file.",
                kind.display_name(),
                size as f64 / (1024.0 * 1024.0 * 1024.0)
            )));
        }
    }
    Ok(())
}

/// Case-insensitive comparison used to detect collisions on FAT/exFAT/NTFS.
pub fn names_conflict(kind: FsKind, left: &str, right: &str) -> bool {
    if is_case_insensitive(kind) {
        left.to_lowercase() == right.to_lowercase()
    } else {
        left == right
    }
}

/// Generates a safe temporary file name for atomic write-then-rename
/// (within the 255-character limit).
pub fn temp_write_name(token: &str) -> String {
    format!(
        ".kestrel-tmp-{}",
        token.chars().take(24).collect::<String>()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_rejects_traversal() {
        assert_eq!(normalize_inner_path("").unwrap(), "");
        assert_eq!(normalize_inner_path("/").unwrap(), "");
        assert_eq!(normalize_inner_path("a\\b/./c").unwrap(), "a/b/c");
        assert!(normalize_inner_path("../etc").is_err());
        assert!(normalize_inner_path("a/../../b").is_err());
        assert!(normalize_inner_path("a\0b").is_err());
        assert_eq!(join_inner_path("a/b", "c"), "a/b/c");
        assert_eq!(parent_inner_path("a/b"), Some("a".into()));
        assert_eq!(parent_inner_path("a"), Some(String::new()));
        assert_eq!(parent_inner_path(""), None);
        assert_eq!(file_name_of("a/b.txt"), "b.txt");
    }

    #[test]
    fn fat_and_exfat_name_validation_matches_windows_rules() {
        for kind in [FsKind::Fat32, FsKind::Exfat] {
            assert!(validate_new_name(kind, "normal name.txt").is_ok());
            for bad in [
                "bad:name.txt",
                "bad?name",
                "trailing.",
                "trailing ",
                "CON",
                "com1.txt",
                "lpt9.log",
                "a<b",
                "pipe|name",
                "quote\"name",
                "star*",
                "ctrl\u{1}",
            ] {
                assert!(validate_new_name(kind, bad).is_err(), "{bad} should fail");
            }
            assert!(validate_new_name(kind, &"a".repeat(256)).is_err());
        }
        assert!(validate_new_name(FsKind::Ext4, "a:b|c").is_ok());
        assert!(validate_file_size(FsKind::Fat32, 4_294_967_295).is_ok());
        assert!(validate_file_size(FsKind::Fat32, 4_294_967_296).is_err());
        assert!(validate_file_size(FsKind::Exfat, u64::MAX).is_ok());
    }

    #[test]
    fn case_conflict_rules_follow_filesystem() {
        assert!(names_conflict(FsKind::Exfat, "Photo.JPG", "photo.jpg"));
        assert!(names_conflict(FsKind::Ntfs, "Readme", "README"));
        assert!(!names_conflict(FsKind::Ext4, "Readme", "README"));
    }
}
