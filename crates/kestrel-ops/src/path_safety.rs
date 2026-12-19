//! Path safety, name validation, conflict naming and filesystem preflight
//! helpers (Phase 5, item 5.02).

use kestrel_core::{ErrorCode, KestrelError};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

/// Returns a path suitable for OS filesystem calls. On Windows, absolute paths
/// that approach or exceed the legacy 260-character limit are converted to the
/// extended-length `\\?\` form; normal paths are returned untouched so shell
/// features (e.g. junctions) work as usual.
pub fn fs_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if text.starts_with(r"\\?\") || text.starts_with(r"\\.\") {
            return path.to_path_buf();
        }
        // Keep normal paths short and natural; prefix long or deeply nested
        // paths so copy/delete operations do not hit MAX_PATH.
        if text.len() >= 240 {
            if let Some(rest) = text.strip_prefix(r"\\") {
                return PathBuf::from(format!(r"\\?\UNC\{rest}"));
            }
            if text.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(format!(r"\\?\{text}"));
            }
        }
        path.to_path_buf()
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

/// Lexically normalizes a path without touching the filesystem (removes `.`,
/// collapses repeated separators and trailing separators except for roots).
pub fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

/// Case-insensitive comparison key for Windows paths; used only for safety
/// checks (real filesystem operations keep the user's original casing).
fn compare_key(path: &Path) -> String {
    let text = lexical_normalize(path).to_string_lossy().to_string();
    #[cfg(windows)]
    {
        let trimmed = text.trim_end_matches(['\\', '/']).to_lowercase();
        if trimmed.is_empty() {
            text.to_lowercase()
        } else {
            trimmed
        }
    }
    #[cfg(not(windows))]
    {
        let trimmed = text.trim_end_matches('/');
        if trimmed.is_empty() {
            "/".to_string()
        } else {
            trimmed.to_string()
        }
    }
}

/// Resolves symlinks for an existing path, or for the deepest existing
/// ancestor joined with the remaining components when the path does not exist.
fn resolve_for_safety(path: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(fs_path(path)) {
        return canonical;
    }
    let normalized = if path.is_absolute() {
        lexical_normalize(path)
    } else {
        std::env::current_dir()
            .map(|cwd| lexical_normalize(&cwd.join(path)))
            .unwrap_or_else(|_| lexical_normalize(path))
    };
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut current = normalized.clone();
    loop {
        if let Ok(canonical) = fs::canonicalize(fs_path(&current)) {
            let mut out = canonical;
            for name in tail.iter().rev() {
                out.push(name);
            }
            return out;
        }
        match current.file_name() {
            Some(name) => {
                tail.push(name.to_os_string());
                if !current.pop() {
                    break;
                }
            }
            None => break,
        }
    }
    normalized
}

/// True when `candidate` equals `ancestor` or lies inside it (after resolving
/// existing symlinks component-by-component as far as possible).
pub fn is_same_or_descendant(candidate: &Path, ancestor: &Path) -> bool {
    let candidate_key = compare_key(&resolve_for_safety(candidate));
    let ancestor_key = compare_key(&resolve_for_safety(ancestor));
    if candidate_key == ancestor_key {
        return true;
    }
    #[cfg(windows)]
    let (sep, prefix) = ('\\', format!("{ancestor_key}\\"));
    #[cfg(not(windows))]
    let (sep, prefix) = ('/', format!("{ancestor_key}/"));
    let _ = sep;
    if ancestor_key.ends_with(['\\', '/']) {
        candidate_key.starts_with(&ancestor_key)
    } else {
        candidate_key.starts_with(&prefix)
    }
}

/// True when moving/copying `source` into `destination_dir` would place the
/// item inside itself or one of its descendants.
pub fn would_create_cycle(source: &Path, destination_dir: &Path) -> bool {
    is_same_or_descendant(destination_dir, source)
}

/// Existing-file identity check. On Unix this compares device + inode (so
/// hard links/symlinks resolve to the same file); on Windows canonical paths
/// are compared case-insensitively.
pub fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(meta_a), Ok(meta_b)) = (fs::metadata(fs_path(a)), fs::metadata(fs_path(b))) {
            return meta_a.dev() == meta_b.dev() && meta_a.ino() == meta_b.ino();
        }
    }
    match (fs::canonicalize(fs_path(a)), fs::canonicalize(fs_path(b))) {
        (Ok(ca), Ok(cb)) => compare_key(&ca) == compare_key(&cb),
        _ => compare_key(&resolve_for_safety(a)) == compare_key(&resolve_for_safety(b)),
    }
}

/// Case-only rename detection (`file.txt` -> `File.txt` in the same directory).
/// On Windows paths are always case-insensitive; on Unix this only matches when
/// both names resolve to the same file (case-insensitive exFAT/FAT32 mounts)
/// and no distinct directory entry already uses the destination casing.
pub fn is_case_only_rename(source: &Path, destination: &Path) -> bool {
    let (Some(src_parent), Some(dst_parent)) = (source.parent(), destination.parent()) else {
        return false;
    };
    if compare_key(src_parent) != compare_key(dst_parent) {
        return false;
    }
    let (Some(src_name), Some(dst_name)) = (source.file_name(), destination.file_name()) else {
        return false;
    };
    let src_text = src_name.to_string_lossy();
    let dst_text = dst_name.to_string_lossy();
    if src_text == dst_text || src_text.to_lowercase() != dst_text.to_lowercase() {
        return false;
    }
    #[cfg(windows)]
    {
        true
    }
    #[cfg(not(windows))]
    {
        if !same_file(source, destination) {
            return false;
        }
        // On a case-sensitive filesystem with two hard links differing only by
        // case, both entries exist in the directory: treat that as a collision
        // rather than a case-only rename.
        if let Ok(entries) = fs::read_dir(src_parent) {
            let distinct_destination_entry = entries.flatten().any(|entry| {
                let name = entry.file_name();
                name == dst_name && name != src_name
            });
            if distinct_destination_entry {
                return false;
            }
        }
        true
    }
}

/// Validates a single file/folder name against the rules of the target
/// platform. `is_windows` is parameterized so Windows rules are unit-tested on
/// Linux CI too.
pub fn validate_name_for(name: &str, is_windows: bool) -> Result<(), KestrelError> {
    if name.is_empty() {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name cannot be empty.",
        ));
    }
    if name == "." || name == ".." {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name is reserved.",
        ));
    }
    if name.contains('\0') {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name contains an invalid character.",
        ));
    }
    if is_windows {
        if name.chars().any(|ch| {
            ch < '\u{20}' || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        }) {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "The name contains characters that are not allowed on Windows.",
            ));
        }
        if name.ends_with(' ') || name.ends_with('.') {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "Windows names cannot end with a space or a period.",
            ));
        }
        let stem = name.split('.').next().unwrap_or(name).to_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.len() == 4
                && stem.as_bytes()[3].is_ascii_digit()
                && stem.as_bytes()[3] != b'0');
        if reserved {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "The name is reserved on Windows.",
            ));
        }
        if name.encode_utf16().count() > 255 {
            return Err(KestrelError::new(
                ErrorCode::NameTooLong,
                "The name is too long.",
            ));
        }
    } else {
        if name.contains('/') {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "The name cannot contain a slash.",
            ));
        }
        if name.len() > 255 {
            return Err(KestrelError::new(
                ErrorCode::NameTooLong,
                "The name is too long.",
            ));
        }
    }
    Ok(())
}

/// Picks the next free `name (N).ext` / `name (N)` path for "Keep Both".
pub fn keep_both_path(destination: &Path, is_folder: bool) -> PathBuf {
    let parent = destination.parent().unwrap_or_else(|| Path::new(""));
    let Some(file_name) = destination.file_name() else {
        return destination.to_path_buf();
    };
    let name = file_name.to_string_lossy();
    let (stem, extension) = if is_folder {
        (name.to_string(), None)
    } else {
        match name.rfind('.') {
            Some(index) if index > 0 => {
                (name[..index].to_string(), Some(name[index..].to_string()))
            }
            _ => (name.to_string(), None),
        }
    };
    let mut counter = 1u32;
    loop {
        let candidate_name = match &extension {
            Some(ext) => format!("{stem} ({counter}){ext}"),
            None => format!("{stem} ({counter})"),
        };
        let candidate = parent.join(candidate_name);
        if fs::symlink_metadata(fs_path(&candidate)).is_err() {
            return candidate;
        }
        counter += 1;
        if counter > 100_000 {
            let suffix = uuid::Uuid::new_v4().simple().to_string();
            return parent.join(format!("{stem} ({suffix})"));
        }
    }
}

fn split_name_extension(name: &str, is_folder: bool) -> (String, Option<String>) {
    if is_folder {
        return (name.to_string(), None);
    }
    match name.rfind('.') {
        Some(index) if index > 0 => (name[..index].to_string(), Some(name[index..].to_string())),
        _ => (name.to_string(), None),
    }
}

/// Picks the Finder-style duplicate path: `name - Copy.ext`, then
/// `name - Copy (2).ext` (or folder equivalents without an extension).
pub fn duplicate_path(source: &Path, is_folder: bool) -> PathBuf {
    let parent = source.parent().unwrap_or_else(|| Path::new(""));
    let Some(file_name) = source.file_name() else {
        return source.to_path_buf();
    };
    let name = file_name.to_string_lossy();
    let (stem, extension) = split_name_extension(&name, is_folder);
    let mut counter = 1u32;
    loop {
        let suffix = if counter == 1 {
            " - Copy".to_string()
        } else {
            format!(" - Copy ({counter})")
        };
        let candidate_name = match &extension {
            Some(ext) => format!("{stem}{suffix}{ext}"),
            None => format!("{stem}{suffix}"),
        };
        let candidate = parent.join(candidate_name);
        if fs::symlink_metadata(fs_path(&candidate)).is_err() {
            return candidate;
        }
        counter += 1;
        if counter > 100_000 {
            let suffix = uuid::Uuid::new_v4().simple().to_string();
            return parent.join(format!("{stem} - Copy ({suffix})"));
        }
    }
}

/// Picks an incremental free name under `parent` for a new item: `base`
/// first, then `base (2)`, `base (3)`, ... Splits a file extension when
/// `is_folder` is false so `name (2).ext` stays a valid extension.
pub fn incremental_child_path(parent: &Path, base: &str, is_folder: bool) -> PathBuf {
    let (stem, extension) = split_name_extension(base, is_folder);
    let mut counter = 1u32;
    loop {
        let candidate_name = if counter == 1 {
            base.to_string()
        } else {
            match &extension {
                Some(ext) => format!("{stem} ({counter}){ext}"),
                None => format!("{stem} ({counter})"),
            }
        };
        let candidate = parent.join(candidate_name);
        if fs::symlink_metadata(fs_path(&candidate)).is_err() {
            return candidate;
        }
        counter += 1;
        if counter > 100_000 {
            let suffix = uuid::Uuid::new_v4().simple().to_string();
            return parent.join(match &extension {
                Some(ext) => format!("{stem} ({suffix}){ext}"),
                None => format!("{stem} ({suffix})"),
            });
        }
    }
}

/// True when an I/O error means the rename crossed filesystem boundaries.
pub fn is_cross_device_error(error: &io::Error) -> bool {
    // 17 = ERROR_NOT_SAME_DEVICE (Windows), 18 = EXDEV (Linux/Unix).
    matches!(error.raw_os_error(), Some(17) | Some(18))
}

/// True when an I/O error is a transient Windows sharing violation or lock
/// conflict, which the engine retries automatically before prompting.
pub fn is_sharing_violation(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(32) | Some(33))
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TreeStats {
    pub bytes: u64,
    pub files: u64,
    pub dirs: u64,
    pub links: u64,
}

/// Recursively measures a tree without following symlinks/junctions. The
/// `cancel` callback is polled between directories.
pub fn scan_tree_size(path: &Path, cancel: &dyn Fn() -> bool) -> Result<TreeStats, KestrelError> {
    let meta = fs::symlink_metadata(fs_path(path))
        .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    if meta.file_type().is_symlink() {
        return Ok(TreeStats {
            links: 1,
            ..TreeStats::default()
        });
    }
    if meta.is_file() {
        return Ok(TreeStats {
            bytes: meta.len(),
            files: 1,
            ..TreeStats::default()
        });
    }
    if !meta.is_dir() {
        return Ok(TreeStats {
            files: 1,
            ..TreeStats::default()
        });
    }
    let mut stats = TreeStats {
        dirs: 1,
        ..TreeStats::default()
    };
    let mut stack = vec![(path.to_path_buf(), 0u32)];
    while let Some((dir, depth)) = stack.pop() {
        if cancel() {
            return Err(KestrelError::cancelled());
        }
        if depth > 512 {
            return Err(KestrelError::invalid_input(
                "The folder tree is too deep to process safely.",
            )
            .with_location(dir.display().to_string()));
        }
        let entries = match fs::read_dir(fs_path(&dir)) {
            Ok(entries) => entries,
            Err(error) => return Err(KestrelError::from_io(&error, Some(&dir))),
        };
        for entry in entries {
            let entry = entry.map_err(|error| KestrelError::from_io(&error, Some(&dir)))?;
            let child = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|error| KestrelError::from_io(&error, Some(&child)))?;
            if file_type.is_symlink() {
                stats.links += 1;
            } else if file_type.is_dir() {
                stats.dirs += 1;
                stack.push((child, depth + 1));
            } else if file_type.is_file() {
                stats.files += 1;
                if let Ok(meta) = entry.metadata() {
                    stats.bytes = stats.bytes.saturating_add(meta.len());
                }
            } else {
                stats.files += 1;
            }
        }
    }
    Ok(stats)
}

/// Returns available bytes on the filesystem containing `path` when known.
pub fn free_space_available(path: &Path) -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let probe = if path.exists() {
            path.to_path_buf()
        } else {
            path.parent()?.to_path_buf()
        };
        let c_path = CString::new(probe.as_os_str().as_bytes()).ok()?;
        // SAFETY: `statvfs` fills the provided struct and only reads the
        // NUL-terminated path string.
        let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stats) };
        if rc != 0 {
            return None;
        }
        let block_size = if stats.f_frsize > 0 {
            stats.f_frsize as u64
        } else {
            stats.f_bsize as u64
        };
        Some((stats.f_bavail as u64).saturating_mul(block_size))
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let probe = if path.exists() {
            path.to_path_buf()
        } else {
            path.parent()?.to_path_buf()
        };
        let wide: Vec<u16> = probe
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut available = 0u64;
        // SAFETY: NUL-terminated path and valid out pointer.
        let ok = unsafe {
            windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                windows::core::PCWSTR(wide.as_ptr()),
                Some(&mut available),
                None,
                None,
            )
        };
        ok.ok().map(|_| available)
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = path;
        None
    }
}

/// Verifies that a local path exists and returns its symlink metadata.
pub fn require_existing(path: &Path) -> Result<fs::Metadata, KestrelError> {
    fs::symlink_metadata(fs_path(path)).map_err(|error| KestrelError::from_io(&error, Some(path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_windows_and_linux_names() {
        assert!(validate_name_for("normal file.txt", true).is_ok());
        assert!(validate_name_for("CON", true).is_err());
        assert!(validate_name_for("con.txt", true).is_err());
        assert!(validate_name_for("COM1", true).is_err());
        assert!(validate_name_for("COM0.log", true).is_ok());
        assert!(validate_name_for("trailing.", true).is_err());
        assert!(validate_name_for("trailing ", true).is_err());
        assert!(validate_name_for("a:b", true).is_err());
        assert!(validate_name_for("a:b", false).is_ok());
        assert!(validate_name_for("a/b", false).is_err());
        assert!(validate_name_for("", false).is_err());
        assert!(validate_name_for("..", false).is_err());
        assert!(validate_name_for(&"x".repeat(256), false).is_err());
        assert!(validate_name_for("café 📁.txt", false).is_ok());
    }

    #[test]
    fn detects_descendant_cycles_without_touching_the_fs() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.txt"), b"a").unwrap();
        assert!(would_create_cycle(&root, &root));
        assert!(would_create_cycle(&root, &root.join("sub")));
        assert!(would_create_cycle(&root, &root.join("sub").join("new")));
        assert!(!would_create_cycle(&root, temp.path()));
        assert!(!would_create_cycle(&root.join("a.txt"), temp.path()));
        // Sibling with a shared prefix but different folder is not a descendant.
        let sibling = temp.path().join("root2");
        fs::create_dir_all(&sibling).unwrap();
        assert!(!would_create_cycle(&root, &sibling));
    }

    #[test]
    fn same_file_detects_symlinks_and_hardlinks() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("a.txt");
        fs::write(&file, b"hello").unwrap();
        assert!(same_file(&file, &file));
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let link = temp.path().join("link.txt");
            symlink(&file, &link).unwrap();
            assert!(same_file(&file, &link));
            let hard = temp.path().join("hard.txt");
            fs::hard_link(&file, &hard).unwrap();
            assert!(same_file(&file, &hard));
        }
    }

    #[test]
    fn keep_both_generates_incremental_names() {
        let temp = tempfile::tempdir().unwrap();
        let dest = temp.path().join("report.txt");
        assert_eq!(
            keep_both_path(&dest, false),
            temp.path().join("report (1).txt")
        );
        fs::write(&dest, b"x").unwrap();
        fs::write(temp.path().join("report (1).txt"), b"y").unwrap();
        assert_eq!(
            keep_both_path(&dest, false),
            temp.path().join("report (2).txt")
        );
        let folder = temp.path().join("Folder.v2");
        fs::create_dir_all(&folder).unwrap();
        assert_eq!(
            keep_both_path(&folder, true),
            temp.path().join("Folder.v2 (1)")
        );
    }

    #[test]
    fn scans_tree_sizes_without_following_symlinks() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir_all(temp.path().join("sub")).unwrap();
        fs::write(temp.path().join("a.bin"), vec![0u8; 10]).unwrap();
        fs::write(temp.path().join("sub/b.bin"), vec![0u8; 20]).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path(), temp.path().join("loop")).unwrap();
        }
        let stats = scan_tree_size(temp.path(), &|| false).unwrap();
        assert_eq!(stats.bytes, 30);
        assert_eq!(stats.files, 2);
        assert!(stats.dirs >= 2);
        let cancelled = scan_tree_size(temp.path(), &|| true).unwrap_err();
        assert_eq!(cancelled.code, ErrorCode::Cancelled);
    }

    #[test]
    fn free_space_probe_returns_a_number_for_existing_temp_dir() {
        let temp = tempfile::tempdir().unwrap();
        let available = free_space_available(temp.path());
        if cfg!(any(windows, target_os = "linux")) {
            assert!(available.is_some());
            assert!(available.unwrap() > 0);
        }
    }

    #[test]
    fn cross_device_and_sharing_error_codes() {
        assert!(is_cross_device_error(&io::Error::from_raw_os_error(18)));
        assert!(is_cross_device_error(&io::Error::from_raw_os_error(17)));
        assert!(!is_cross_device_error(&io::Error::from_raw_os_error(2)));
        assert!(is_sharing_violation(&io::Error::from_raw_os_error(32)));
        assert!(!is_sharing_violation(&io::Error::from_raw_os_error(5)));
    }
}
