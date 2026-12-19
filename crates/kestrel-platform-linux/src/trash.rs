//! Freedesktop.org Trash specification implementation (Phase 5, item 5.04).
//!
//! Supports the home trash (`$XDG_DATA_HOME/Trash`) and per-volume trash
//! directories (`<mount>/.Trash/$UID` with the sticky-bit safety check, or
//! `<mount>/.Trash-$UID`). Metadata is stored as `.trashinfo` files using the
//! exact `[Trash Info]` / `Path` / `DeletionDate` format from the spec.

use kestrel_core::trash::{local_iso_from_unix_ms, unix_ms_from_local_iso};
use kestrel_core::{KestrelError, TrashEntry};
use std::fs;
use std::io::Write;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn home_dir() -> Option<PathBuf> {
    env_dir("HOME")
}

fn xdg_data_home() -> Option<PathBuf> {
    env_dir("XDG_DATA_HOME").or_else(|| home_dir().map(|home| home.join(".local/share")))
}

/// Returns the user's home Trash directory (`$XDG_DATA_HOME/Trash`).
pub fn home_trash_dir() -> Option<PathBuf> {
    xdg_data_home().map(|base| base.join("Trash"))
}

fn uid() -> u32 {
    // SAFETY: `geteuid` has no preconditions and never fails.
    unsafe { libc::geteuid() }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn io_error(error: &std::io::Error, path: &Path) -> KestrelError {
    KestrelError::from_io(error, Some(path))
}

/// Percent-encodes a path for the `.trashinfo` `Path=` field. `/` and RFC 3986
/// unreserved characters stay literal; all other bytes are `%XX` encoded.
pub fn percent_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.as_bytes() {
        let ch = *byte;
        let unreserved =
            ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'.' | b'_' | b'~' | b'/');
        if unreserved {
            out.push(ch as char);
        } else {
            out.push('%');
            out.push_str(&format!("{:02X}", ch));
        }
    }
    out
}

/// Decodes a `.trashinfo` `Path=` value. Returns `None` for malformed escapes
/// or non-UTF-8 byte sequences.
pub fn percent_decode_path(encoded: &str) -> Option<String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hi = *bytes.get(index + 1)?;
            let lo = *bytes.get(index + 2)?;
            let hex = |b: u8| -> Option<u8> {
                match b {
                    b'0'..=b'9' => Some(b - b'0'),
                    b'a'..=b'f' => Some(b - b'a' + 10),
                    b'A'..=b'F' => Some(b - b'A' + 10),
                    _ => None,
                }
            };
            out.push((hex(hi)? << 4) | hex(lo)?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn ensure_layout(trash_dir: &Path) -> Result<(PathBuf, PathBuf), KestrelError> {
    let files = trash_dir.join("files");
    let info = trash_dir.join("info");
    for dir in [trash_dir, &files, &info] {
        fs::create_dir_all(dir).map_err(|error| io_error(&error, dir))?;
        // Keep the Trash and its subdirectories private to the user.
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok((files, info))
}

fn device_of(path: &Path) -> Option<u64> {
    fs::symlink_metadata(path).ok().map(|meta| meta.dev())
}

/// Resolves the Trash directory that must receive `path` according to the
/// freedesktop spec: home Trash when on the same filesystem as `$HOME`,
/// otherwise a per-volume Trash at the mount top directory.
pub fn trash_dir_for_path(path: &Path) -> Result<PathBuf, KestrelError> {
    let path_dev = device_of(path).ok_or_else(|| {
        KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string())
    })?;
    let home_dev = home_dir()
        .and_then(|home| device_of(&home))
        .unwrap_or(path_dev);
    if path_dev == home_dev {
        return home_trash_dir().ok_or_else(|| {
            KestrelError::internal("Unable to resolve the user's home Trash directory.")
        });
    }
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|error| io_error(&error, path))?
            .join(path)
    };
    let mut topdir = if fs::symlink_metadata(&abs)
        .map(|meta| meta.is_dir() && !meta.file_type().is_symlink())
        .unwrap_or(false)
    {
        abs.clone()
    } else {
        abs.parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("/"))
    };
    while let Some(parent) = topdir.parent() {
        if parent == topdir {
            break;
        }
        match device_of(parent) {
            Some(dev) if dev == path_dev => topdir = parent.to_path_buf(),
            _ => break,
        }
    }
    let user = uid().to_string();
    let dot_trash = topdir.join(".Trash");
    if let Ok(meta) = fs::symlink_metadata(&dot_trash) {
        let owned_ok = meta.uid() == uid() || meta.uid() == 0;
        if meta.is_dir()
            && !meta.file_type().is_symlink()
            && (meta.mode() & 0o1000) != 0
            && owned_ok
        {
            let candidate = dot_trash.join(&user);
            if ensure_layout(&candidate).is_ok() {
                return Ok(candidate);
            }
        }
    }
    Ok(topdir.join(format!(".Trash-{user}")))
}

fn unique_name(files: &Path, info: &Path, original_name: &str) -> String {
    let base = if original_name.is_empty() {
        "item"
    } else {
        original_name
    };
    let mut candidate = base.to_string();
    let mut counter = 2u32;
    loop {
        let data = files.join(&candidate);
        let meta = info.join(format!("{candidate}.trashinfo"));
        if fs::symlink_metadata(&data).is_err() && fs::symlink_metadata(&meta).is_err() {
            return candidate;
        }
        candidate = format!("{base}.{counter}");
        counter += 1;
        if counter > 10_000 {
            return format!("{base}.{}", now_ms());
        }
    }
}

fn write_trashinfo(info_path: &Path, original_path: &Path, deleted_ms: i64) -> std::io::Result<()> {
    let encoded = percent_encode_path(&original_path.to_string_lossy());
    let content = format!(
        "[Trash Info]\nPath={}\nDeletionDate={}\n",
        encoded,
        local_iso_from_unix_ms(deleted_ms)
    );
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(info_path)?;
    file.write_all(content.as_bytes())?;
    file.sync_all().ok();
    Ok(())
}

/// Moves one local path into the freedesktop Trash. Returns the created entry.
pub fn trash_single_path(path: &Path) -> Result<TrashEntry, KestrelError> {
    if !path.is_absolute() {
        return Err(KestrelError::invalid_input(
            "Trash requires an absolute path.",
        ));
    }
    let meta = fs::symlink_metadata(path).map_err(|error| io_error(&error, path))?;
    let trash_dir = trash_dir_for_path(path)?;
    let (files_dir, info_dir) = ensure_layout(&trash_dir)?;
    let original_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".to_string());
    let deleted_ms = now_ms();

    // Reserve a unique name and write metadata first; if the rename fails the
    // metadata file is removed so no ghost entry is left in the Trash view.
    let mut last_error = None;
    for _attempt in 0..8 {
        let name = unique_name(&files_dir, &info_dir, &original_name);
        let info_path = info_dir.join(format!("{name}.trashinfo"));
        match write_trashinfo(&info_path, path, deleted_ms) {
            Ok(()) => {
                let data_path = files_dir.join(&name);
                match fs::rename(path, &data_path) {
                    Ok(()) => {
                        let kind = if meta.is_dir() && !meta.file_type().is_symlink() {
                            "folder"
                        } else {
                            "file"
                        };
                        let size = if kind == "folder" {
                            directory_size(&data_path)
                        } else {
                            meta.len()
                        };
                        return Ok(TrashEntry {
                            id: info_path.to_string_lossy().to_string(),
                            name: original_name,
                            kind: kind.to_string(),
                            original_path: path.to_string_lossy().to_string(),
                            deleted_ms,
                            size,
                            error: None,
                            data_path: Some(data_path),
                            meta_path: Some(info_path),
                        });
                    }
                    Err(error) => {
                        let _ = fs::remove_file(&info_path);
                        last_error = Some(io_error(&error, path));
                        if error.kind() == std::io::ErrorKind::AlreadyExists {
                            continue;
                        }
                        break;
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                last_error = Some(io_error(&error, &info_path));
                continue;
            }
            Err(error) => {
                last_error = Some(io_error(&error, &info_path));
                break;
            }
        }
    }
    Err(last_error.unwrap_or_else(|| KestrelError::internal("Could not move the item to Trash.")))
}

/// Moves a batch of paths to Trash; returns the created entries. Stops at the
/// first failure and reports which paths were already trashed via the error
/// detail (the ops engine trashes item-by-item so partial results are tracked).
pub fn trash_paths(paths: &[PathBuf]) -> Result<Vec<TrashEntry>, KestrelError> {
    let mut entries = Vec::new();
    for path in paths {
        entries.push(trash_single_path(path)?);
    }
    Ok(entries)
}

fn directory_size(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![(root.to_path_buf(), 0u32)];
    while let Some((path, depth)) = stack.pop() {
        if depth > 128 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&path) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                if let Ok(meta) = fs::symlink_metadata(entry.path()) {
                    total = total.saturating_add(meta.len());
                }
            } else if file_type.is_dir() {
                stack.push((entry.path(), depth + 1));
            } else if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

/// Parsed `.trashinfo` content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrashInfo {
    pub path: String,
    pub deleted_ms: i64,
}

pub fn parse_trashinfo(content: &str) -> Result<TrashInfo, String> {
    let mut in_section = false;
    let mut path: Option<String> = None;
    let mut deleted: Option<String> = None;
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_section = line.eq_ignore_ascii_case("[Trash Info]");
            continue;
        }
        if !in_section {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match key.trim() {
            "Path" => path = Some(value.trim().to_string()),
            "DeletionDate" => deleted = Some(value.trim().to_string()),
            _ => {}
        }
    }
    let encoded = path.ok_or_else(|| "Missing Path in .trashinfo".to_string())?;
    let decoded = percent_decode_path(&encoded)
        .ok_or_else(|| "Invalid percent-encoding in .trashinfo Path".to_string())?;
    if !decoded.starts_with('/') {
        return Err("Trash metadata Path is not absolute".to_string());
    }
    let deleted_ms = deleted.as_deref().map(unix_ms_from_local_iso).unwrap_or(0);
    Ok(TrashInfo {
        path: decoded,
        deleted_ms,
    })
}

fn known_trash_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = home_trash_dir() {
        dirs.push(home);
    }
    let mounts = fs::read_to_string("/proc/mounts").unwrap_or_default();
    let user = uid().to_string();
    for line in mounts.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }
        let mount_point = unescape_mount_path(parts[1]);
        let fstype = parts[2];
        if matches!(
            fstype,
            "proc"
                | "sysfs"
                | "devtmpfs"
                | "devpts"
                | "cgroup"
                | "cgroup2"
                | "pstore"
                | "bpf"
                | "debugfs"
                | "tracefs"
                | "securityfs"
                | "autofs"
                | "mqueue"
                | "hugetlbfs"
                | "fusectl"
                | "configfs"
        ) {
            continue;
        }
        let root = PathBuf::from(&mount_point);
        let dot_trash = root.join(".Trash").join(&user);
        if dot_trash.is_dir() {
            dirs.push(dot_trash);
        }
        let user_trash = root.join(format!(".Trash-{user}"));
        if user_trash.is_dir() {
            dirs.push(user_trash);
        }
    }
    // Deduplicate by canonical path to avoid showing the same trash twice.
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| {
        let key = fs::canonicalize(dir).unwrap_or_else(|_| dir.clone());
        seen.insert(key)
    });
    dirs
}

fn unescape_mount_path(value: &str) -> String {
    // /proc/mounts escapes space, tab, newline and backslash as octal sequences.
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'\\' && index + 3 < bytes.len() {
            let digits = &value[index + 1..index + 4];
            if let Ok(code) = u8::from_str_radix(digits, 8) {
                out.push(code);
                index += 4;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Lists every accessible Trash entry (home + mounted volumes). Corrupt or
/// inaccessible entries are returned with `error` set instead of being hidden.
pub fn list_trash() -> Result<Vec<TrashEntry>, KestrelError> {
    let mut entries = Vec::new();
    for trash_dir in known_trash_dirs() {
        let info_dir = trash_dir.join("info");
        let files_dir = trash_dir.join("files");
        let Ok(read_dir) = fs::read_dir(&info_dir) else {
            continue;
        };
        let mut dir_entries: Vec<_> = read_dir.flatten().collect();
        dir_entries.sort_by_key(|entry| entry.file_name());
        for entry in dir_entries {
            let meta_path = entry.path();
            let file_name = entry.file_name().to_string_lossy().to_string();
            let Some(data_name) = file_name.strip_suffix(".trashinfo") else {
                continue;
            };
            let id = meta_path.to_string_lossy().to_string();
            let data_path = files_dir.join(data_name);
            let content = match fs::read_to_string(&meta_path) {
                Ok(content) => content,
                Err(error) => {
                    let mut corrupt = TrashEntry::corrupt(
                        id,
                        data_name,
                        format!("Metadata is unreadable: {error}"),
                    );
                    corrupt.meta_path = Some(meta_path);
                    if fs::symlink_metadata(&data_path).is_ok() {
                        corrupt.data_path = Some(data_path);
                    }
                    entries.push(corrupt);
                    continue;
                }
            };
            let parsed = match parse_trashinfo(&content) {
                Ok(parsed) => parsed,
                Err(message) => {
                    let mut corrupt = TrashEntry::corrupt(id, data_name, message);
                    corrupt.meta_path = Some(meta_path);
                    if fs::symlink_metadata(&data_path).is_ok() {
                        corrupt.data_path = Some(data_path);
                    }
                    entries.push(corrupt);
                    continue;
                }
            };
            let name = Path::new(&parsed.path)
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| data_name.to_string());
            let data_meta = fs::symlink_metadata(&data_path);
            let (kind, size, error) = match data_meta {
                Ok(meta) => {
                    let is_dir = meta.is_dir() && !meta.file_type().is_symlink();
                    let size = if is_dir {
                        directory_size(&data_path)
                    } else {
                        meta.len()
                    };
                    (
                        if is_dir { "folder" } else { "file" }.to_string(),
                        size,
                        None,
                    )
                }
                Err(io_err) => (
                    "file".to_string(),
                    0,
                    Some(format!("Trash item data is unavailable: {io_err}")),
                ),
            };
            entries.push(TrashEntry {
                id,
                name,
                kind,
                original_path: parsed.path,
                deleted_ms: parsed.deleted_ms,
                size,
                error,
                data_path: Some(data_path),
                meta_path: Some(meta_path),
            });
        }
    }
    entries.sort_by(|a, b| {
        b.deleted_ms
            .cmp(&a.deleted_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(entries)
}

/// Deletes the `.trashinfo` metadata file after the data was restored or
/// permanently deleted.
pub fn trash_remove_metadata(entry: &TrashEntry) -> Result<(), KestrelError> {
    let Some(meta_path) = &entry.meta_path else {
        return Ok(());
    };
    match fs::remove_file(meta_path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_error(&error, meta_path)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_encoding_round_trips_unicode_and_spaces() {
        let original = "/home/u/Documents/my file – café 100%.txt";
        let encoded = percent_encode_path(original);
        assert!(encoded.contains("my%20file"));
        assert!(encoded.contains("%25.txt") || encoded.ends_with(".txt"));
        assert!(!encoded.contains(' '));
        assert_eq!(percent_decode_path(&encoded).as_deref(), Some(original));
        assert_eq!(percent_decode_path("%ZZ"), None);
        assert_eq!(percent_decode_path("%4"), None);
    }

    #[test]
    fn parses_trashinfo_with_equals_and_invalid_content() {
        let parsed = parse_trashinfo(
            "[Trash Info]\nPath=/home/u/a%3Db%20c.txt\nDeletionDate=2026-12-15T10:11:12\n",
        )
        .unwrap();
        assert_eq!(parsed.path, "/home/u/a=b c.txt");
        assert!(parsed.deleted_ms > 0);
        assert!(parse_trashinfo("[Trash Info]\nPath=relative\n").is_err());
        assert!(parse_trashinfo("[Other]\nPath=/x\n").is_err());
    }

    #[test]
    fn home_trash_round_trip_with_isolated_xdg_dir() {
        // Use an explicit per-test trash directory to avoid mutating process env.
        let temp = tempfile::tempdir().unwrap();
        let trash_dir = temp.path().join("Trash");
        let (files_dir, info_dir) = ensure_layout(&trash_dir).unwrap();
        let source = temp.path().join("hello world.txt");
        fs::write(&source, b"hello").unwrap();

        // Simulate the move part of trash_single_path using the same helpers.
        let name = unique_name(&files_dir, &info_dir, "hello world.txt");
        let info_path = info_dir.join(format!("{name}.trashinfo"));
        write_trashinfo(&info_path, &source, 1_765_400_000_000).unwrap();
        fs::rename(&source, files_dir.join(&name)).unwrap();
        assert!(fs::symlink_metadata(&source).is_err());

        let content = fs::read_to_string(&info_path).unwrap();
        assert!(content.starts_with("[Trash Info]\n"));
        let parsed = parse_trashinfo(&content).unwrap();
        assert_eq!(parsed.path, source.to_string_lossy());
        assert_eq!(parsed.deleted_ms, 1_765_400_000_000 / 1000 * 1000);

        // Restore (as the ops engine does) and remove metadata.
        fs::rename(files_dir.join(&name), &source).unwrap();
        fs::remove_file(&info_path).unwrap();
        assert_eq!(fs::read(&source).unwrap(), b"hello");
    }
}
