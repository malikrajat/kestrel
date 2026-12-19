//! Archive location paths, format detection and traversal-safe entry path
//! normalization (Phase 11, item 11.01/11.08).

use kestrel_core::ErrorCode;
use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Separates nested archive levels in an archive location path.
pub const CHAIN_SEP: char = '\u{1e}';
/// Separates the archive chain from the current inner folder path.
pub const INNER_SEP: char = '\u{1f}';
/// Prefix for opaque archive entry ids passed through the UI.
pub const ENTRY_ID_PREFIX: &str = "archive-entry:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArchiveFormat {
    Zip,
    SevenZip,
    Tar,
    TarGz,
    Gz,
    Rar,
    Unknown,
}

impl ArchiveFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::SevenZip => "7z",
            Self::Tar => "tar",
            Self::TarGz => "tar.gz",
            Self::Gz => "gz",
            Self::Rar => "rar",
            Self::Unknown => "unknown",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Zip => "ZIP archive",
            Self::SevenZip => "7z archive",
            Self::Tar => "TAR archive",
            Self::TarGz => "TAR.GZ archive",
            Self::Gz => "GZip archive",
            Self::Rar => "RAR archive",
            Self::Unknown => "Archive",
        }
    }

    pub fn is_supported(self) -> bool {
        !matches!(self, Self::Unknown)
    }
}

/// Parses an archive path chain. `path` is:
/// `archives[0] + CHAIN_SEP + archives[1] + ... + INNER_SEP + inner`
/// where `archives[0]` is a local archive file and `archives[i]` is the entry
/// path of a nested archive inside `archives[i - 1]`. `inner` is the current
/// folder inside the innermost archive (empty for its root).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchivePath {
    pub archives: Vec<String>,
    pub inner: String,
}

impl ArchivePath {
    pub fn root(archive_file: impl Into<String>) -> Self {
        Self {
            archives: vec![archive_file.into()],
            inner: String::new(),
        }
    }

    pub fn parse(path: &str) -> Result<Self, KestrelError> {
        let Some((chain, inner)) = path.split_once(INNER_SEP) else {
            return Err(KestrelError::invalid_input(
                "The archive location is missing its inner path separator.",
            ));
        };
        let archives: Vec<String> = chain
            .split(CHAIN_SEP)
            .filter(|segment| !segment.is_empty())
            .map(|segment| segment.to_string())
            .collect();
        if archives.is_empty() {
            return Err(KestrelError::invalid_input(
                "The archive location has no archive file.",
            ));
        }
        Ok(Self {
            archives,
            inner: normalize_inner_dir(inner),
        })
    }

    pub fn to_path(&self) -> String {
        format!(
            "{}{}{}",
            self.archives.join(&CHAIN_SEP.to_string()),
            INNER_SEP,
            self.inner
        )
    }

    pub fn archive_name(&self) -> String {
        self.archives
            .last()
            .map(|path| {
                Path::new(path)
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| path.clone())
            })
            .unwrap_or_default()
    }

    pub fn display(&self) -> String {
        let root_name = self.archive_name();
        if self.inner.is_empty() {
            root_name
        } else {
            format!("{root_name}/{}", self.inner)
        }
    }

    /// Enters a folder inside the innermost archive.
    pub fn join_inner(&self, segment: &str) -> Self {
        let clean = normalize_inner_dir(segment);
        let next = if self.inner.is_empty() {
            clean
        } else if clean.is_empty() {
            self.inner.clone()
        } else {
            format!("{}/{}", self.inner.trim_end_matches('/'), clean)
        };
        Self {
            archives: self.archives.clone(),
            inner: normalize_inner_dir(&next),
        }
    }

    /// Goes up one inner folder, or returns the parent archive info when at an
    /// archive root (for nested archives).
    pub fn parent(&self) -> ArchiveParent {
        if !self.inner.is_empty() {
            let parent = match self.inner.rsplit_once('/') {
                Some((head, _)) => head.to_string(),
                None => String::new(),
            };
            return ArchiveParent::Inner(Self {
                archives: self.archives.clone(),
                inner: normalize_inner_dir(&parent),
            });
        }
        if self.archives.len() > 1 {
            let select = self.archives.last().cloned().unwrap_or_default();
            let mut archives = self.archives.clone();
            archives.pop();
            let parent_inner = match select.rsplit_once('/') {
                Some((head, _)) => head.to_string(),
                None => String::new(),
            };
            let parent = Self {
                archives,
                inner: normalize_inner_dir(&parent_inner),
            };
            let select_path = normalize_inner_dir(&select);
            return ArchiveParent::NestedArchive {
                archive: parent,
                select_entry: select_path,
            };
        }
        ArchiveParent::LocalParent
    }

    /// Creates a nested archive location when an archive file inside the
    /// current archive is opened. `entry_inner` is its path inside this archive.
    pub fn enter_nested(&self, entry_inner: &str) -> Self {
        let entry = join_inner(&self.inner, entry_inner);
        let mut archives = self.archives.clone();
        archives.push(entry);
        Self {
            archives,
            inner: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArchiveParent {
    Inner(ArchivePath),
    NestedArchive {
        archive: ArchivePath,
        select_entry: String,
    },
    /// At the outermost archive root: go to the archive file's real parent.
    LocalParent,
}

/// Normalizes an inner folder path (`\` to `/`, no leading/trailing slash, no
/// empty or `.` segments, `..` resolved without escaping the root).
pub fn normalize_inner_dir(raw: &str) -> String {
    let normalized = sanitize_relative_path(raw).0;
    normalized.trim_end_matches('/').to_string()
}

/// Resolves an entry path from an archive into a safe relative path. Returns
/// the sanitized path and whether the original name was unsafe (absolute,
/// drive-prefixed, or escaped the root with `..`).
pub fn sanitize_relative_path(raw: &str) -> (String, bool) {
    let replaced = raw.replace('\\', "/");
    let mut unsafe_path = false;
    let mut working = replaced.as_str();
    // Strip Windows drive prefixes and leading slashes (absolute paths).
    let bytes = working.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        unsafe_path = true;
        working = &working[2..];
    }
    let trimmed = working.trim_start_matches('/');
    if trimmed.len() != working.len() {
        unsafe_path = true;
        working = trimmed;
    }
    let mut stack: Vec<&str> = Vec::new();
    for segment in working.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            if stack.pop().is_none() {
                unsafe_path = true;
            }
            continue;
        }
        if segment.contains('\0') {
            unsafe_path = true;
            continue;
        }
        stack.push(segment);
    }
    (stack.join("/"), unsafe_path)
}

/// Joins a parent inner folder and a relative path.
pub fn join_inner(parent: &str, child: &str) -> String {
    let parent = normalize_inner_dir(parent);
    let child = normalize_inner_dir(child);
    match (parent.is_empty(), child.is_empty()) {
        (true, true) => String::new(),
        (true, false) => child,
        (false, true) => parent,
        (false, false) => format!("{parent}/{child}"),
    }
}

/// Builds an opaque archive entry id for UI round-trips.
pub fn archive_entry_id(location_path: &str, inner_path: &str) -> String {
    format!(
        "{ENTRY_ID_PREFIX}{}|{}",
        hex_encode(location_path.as_bytes()),
        hex_encode(inner_path.as_bytes())
    )
}

/// Parses an opaque archive entry id into `(location_path, inner_path)`.
pub fn parse_archive_entry_id(id: &str) -> Option<(String, String)> {
    let rest = id.strip_prefix(ENTRY_ID_PREFIX)?;
    let (left, right) = rest.split_once('|')?;
    let location = String::from_utf8(hex_decode(left)?).ok()?;
    let inner = String::from_utf8(hex_decode(right)?).ok()?;
    Some((location, inner))
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub fn hex_decode(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut index = 0;
    while index < bytes.len() {
        let hi = (bytes[index] as char).to_digit(16)?;
        let lo = (bytes[index + 1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
        index += 2;
    }
    Some(out)
}

/// Detects the archive format from the file name and/or magic bytes.
pub fn detect_format(path: &Path) -> ArchiveFormat {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        return ArchiveFormat::TarGz;
    }
    if name.ends_with(".tar") {
        return ArchiveFormat::Tar;
    }
    if name.ends_with(".zip") {
        return ArchiveFormat::Zip;
    }
    if name.ends_with(".7z") {
        return ArchiveFormat::SevenZip;
    }
    if name.ends_with(".rar") {
        return ArchiveFormat::Rar;
    }
    if name.ends_with(".gz") {
        return ArchiveFormat::Gz;
    }
    // Magic sniffing for extension-less/drag-dropped inputs.
    let mut header = [0u8; 264];
    let read = File::open(path)
        .and_then(|mut file| file.read(&mut header))
        .unwrap_or(0);
    let head = &header[..read];
    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        return ArchiveFormat::Zip;
    }
    if head.starts_with(b"7z\xbc\xaf\x27\x1c") {
        return ArchiveFormat::SevenZip;
    }
    if head.starts_with(b"Rar!\x1a\x07") {
        return ArchiveFormat::Rar;
    }
    if head.starts_with(&[0x1f, 0x8b]) {
        return ArchiveFormat::Gz;
    }
    if head.len() >= 262 && &head[257..262] == b"ustar" {
        return ArchiveFormat::Tar;
    }
    ArchiveFormat::Unknown
}

/// True when the file name looks like an archive Kestrel can browse.
pub fn is_archive_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".zip", ".7z", ".tar", ".tar.gz", ".tgz", ".gz", ".rar"]
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

pub fn format_unsupported(format: ArchiveFormat) -> KestrelError {
    match format {
        ArchiveFormat::Rar => {
            KestrelError::unsupported("RAR archives require 7-Zip to be installed.")
                .with_detail("install-7zip")
        }
        ArchiveFormat::Unknown => KestrelError::new(
            ErrorCode::InvalidInput,
            "This file is not a supported archive.",
        ),
        _ => KestrelError::unsupported("This archive format is not supported."),
    }
}

/// Naming helper for `Extract to <archive-name>`.
pub fn default_extract_folder_name(archive_name: &str) -> String {
    let lower = archive_name.to_ascii_lowercase();
    for suffix in [".tar.gz", ".tgz", ".zip", ".7z", ".tar", ".rar", ".gz"] {
        if lower.ends_with(suffix) && archive_name.len() > suffix.len() {
            return archive_name[..archive_name.len() - suffix.len()].to_string();
        }
    }
    archive_name.to_string()
}

pub fn archive_file_path(path: &ArchivePath) -> PathBuf {
    PathBuf::from(path.archives.first().cloned().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_traversal_and_absolute_entry_paths() {
        assert_eq!(
            sanitize_relative_path("../../etc/passwd"),
            ("etc/passwd".to_string(), true)
        );
        assert_eq!(
            sanitize_relative_path("/absolute/evil.txt"),
            ("absolute/evil.txt".to_string(), true)
        );
        assert_eq!(
            sanitize_relative_path(r"C:\Windows\evil.dll"),
            ("Windows/evil.dll".to_string(), true)
        );
        assert_eq!(
            sanitize_relative_path(r"dir\..\ok\file.txt"),
            ("ok/file.txt".to_string(), false)
        );
        assert_eq!(
            sanitize_relative_path("a/./b//c"),
            ("a/b/c".to_string(), false)
        );
    }

    #[test]
    fn archive_path_round_trip_and_nested_navigation() {
        let root = ArchivePath::root(r"C:\tmp\a.zip");
        let encoded = root.to_path();
        assert!(encoded.ends_with(INNER_SEP));
        assert_eq!(ArchivePath::parse(&encoded).unwrap(), root);

        let sub = root.join_inner("dir");
        assert_eq!(sub.inner, "dir");
        let nested = sub.enter_nested("inner.tar.gz");
        assert_eq!(nested.archives.len(), 2);
        assert_eq!(nested.archives[1], "dir/inner.tar.gz");
        assert_eq!(nested.inner, "");
        assert_eq!(ArchivePath::parse(&nested.to_path()).unwrap(), nested);
        match nested.parent() {
            ArchiveParent::NestedArchive {
                archive,
                select_entry,
            } => {
                assert_eq!(archive, sub);
                assert_eq!(select_entry, "dir/inner.tar.gz");
            }
            other => panic!("unexpected parent {other:?}"),
        }
        assert_eq!(root.parent(), ArchiveParent::LocalParent);
    }

    #[test]
    fn archive_entry_ids_round_trip_unicode_and_separators() {
        let location = format!("C:\\a.zip{INNER_SEP}dir");
        let inner = "dír/😀 file.txt";
        let id = archive_entry_id(&location, inner);
        assert_eq!(
            parse_archive_entry_id(&id),
            Some((location, inner.to_string()))
        );
        assert!(parse_archive_entry_id("local:foo").is_none());
    }

    #[test]
    fn extract_folder_name_strips_archive_extension() {
        assert_eq!(default_extract_folder_name("Photos.zip"), "Photos");
        assert_eq!(default_extract_folder_name("Backup.tar.gz"), "Backup");
        assert_eq!(default_extract_folder_name("x.tgz"), "x");
        assert_eq!(default_extract_folder_name(".zip"), ".zip");
    }

    #[test]
    fn detects_formats_by_extension_and_magic() {
        assert_eq!(detect_format(Path::new("a.tar.gz")), ArchiveFormat::TarGz);
        assert_eq!(detect_format(Path::new("a.TGZ")), ArchiveFormat::TarGz);
        assert_eq!(detect_format(Path::new("a.zip")), ArchiveFormat::Zip);
        assert_eq!(detect_format(Path::new("a.7z")), ArchiveFormat::SevenZip);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("noext");
        std::fs::write(&file, b"PK\x03\x04rest").unwrap();
        assert_eq!(detect_format(&file), ArchiveFormat::Zip);
    }
}
