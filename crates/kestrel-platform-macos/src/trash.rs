//! macOS Trash implementation for Kestrel.
//!
//! Items are moved into `~/.Trash` (or `/Volumes/<volume>/.Trashes/<uid>` for
//! other volumes), matching Finder's Trash locations. Kestrel stores Put Back
//! metadata in its own Application Support folder so it never adds extra files
//! to `~/.Trash` and Finder-deleted items still appear in the Trash view.

use crate::pure::kestrel_app_support_dir;
use kestrel_core::{KestrelError, TrashEntry};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub fn home_trash_dir() -> Option<PathBuf> {
    home_dir().map(|home| home.join(".Trash"))
}

fn metadata_dir() -> Option<PathBuf> {
    kestrel_app_support_dir().map(|dir| dir.join("trash-metadata"))
}

fn uid() -> u32 {
    #[cfg(unix)]
    // SAFETY: geteuid has no preconditions and never fails.
    unsafe {
        libc::geteuid()
    }
    #[cfg(not(unix))]
    {
        0
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn io_error(error: &std::io::Error, path: &Path) -> KestrelError {
    KestrelError::from_io(error, Some(path))
}

fn fnv1a64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Stable metadata filename for a Trash data path.
pub fn metadata_file_name(data_path: &Path) -> String {
    format!("{:016x}.json", fnv1a64(&data_path.to_string_lossy()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashMeta {
    original_path: String,
    name: String,
    deleted_ms: i64,
    data_path: String,
}

fn write_meta(meta_dir: &Path, data_path: &Path, meta: &TrashMeta) -> std::io::Result<PathBuf> {
    fs::create_dir_all(meta_dir)?;
    let path = meta_dir.join(metadata_file_name(data_path));
    let json = serde_json::to_vec(meta).map_err(std::io::Error::other)?;
    let mut file = fs::File::create(&path)?;
    file.write_all(&json)?;
    file.sync_all().ok();
    Ok(path)
}

#[cfg(unix)]
fn device_of(path: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    fs::symlink_metadata(path).ok().map(|meta| meta.dev())
}

#[cfg(not(unix))]
fn device_of(_path: &Path) -> Option<u64> {
    None
}

fn ensure_dir(dir: &Path) -> Result<(), KestrelError> {
    fs::create_dir_all(dir).map_err(|error| io_error(&error, dir))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Resolves the Trash directory for `path`: the home Trash on the boot volume,
/// otherwise the per-volume `.Trashes/<uid>` directory when writable.
pub fn trash_dir_for_path(path: &Path) -> Result<PathBuf, KestrelError> {
    let home = home_dir().ok_or_else(|| {
        KestrelError::internal("Unable to resolve the user's home Trash directory.")
    })?;
    let home_trash = home.join(".Trash");
    let path_dev = device_of(path).ok_or_else(|| {
        KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string())
    })?;
    let home_dev = device_of(&home).unwrap_or(path_dev);
    if path_dev == home_dev {
        ensure_dir(&home_trash)?;
        return Ok(home_trash);
    }
    // Find the volume mount point by walking up while the device stays the same.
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
    let volume_trash = topdir.join(".Trashes").join(uid().to_string());
    if ensure_dir(&volume_trash).is_ok() {
        return Ok(volume_trash);
    }
    // Read-only or permission-restricted volume trash: fall back to home Trash
    // (the item is copied across volumes and then removed).
    ensure_dir(&home_trash)?;
    Ok(home_trash)
}

fn unique_name(trash_dir: &Path, original_name: &str) -> String {
    let base = if original_name.is_empty() {
        "item"
    } else {
        original_name
    };
    let mut candidate = base.to_string();
    let mut counter = 2u32;
    loop {
        if fs::symlink_metadata(trash_dir.join(&candidate)).is_err() {
            return candidate;
        }
        candidate = format!("{base} {counter}");
        counter += 1;
        if counter > 10_000 {
            return format!("{base} {}", now_ms());
        }
    }
}

fn copy_tree(source: &Path, destination: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(source)?;
    if meta.file_type().is_symlink() {
        #[cfg(unix)]
        {
            let target = fs::read_link(source)?;
            return std::os::unix::fs::symlink(target, destination);
        }
        #[cfg(not(unix))]
        {
            return Err(std::io::Error::other("symlinks are not supported"));
        }
    }
    if meta.is_dir() {
        fs::create_dir(destination)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_tree(&entry.path(), &destination.join(entry.file_name()))?;
        }
        return Ok(());
    }
    fs::copy(source, destination).map(|_| ())
}

fn remove_tree(path: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() && !meta.file_type().is_symlink() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

fn move_into_trash(source: &Path, destination: &Path) -> std::io::Result<()> {
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(error) if error.raw_os_error() == Some(18) => {
            // EXDEV: cross-volume move. Copy first, then remove the original.
            copy_tree(source, destination)?;
            if let Err(remove_error) = remove_tree(source) {
                let _ = remove_tree(destination);
                return Err(remove_error);
            }
            Ok(())
        }
        Err(error) => Err(error),
    }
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

/// Moves one absolute local path into the macOS Trash.
pub fn trash_single_path(path: &Path) -> Result<TrashEntry, KestrelError> {
    if !path.is_absolute() {
        return Err(KestrelError::invalid_input(
            "Trash requires an absolute path.",
        ));
    }
    let meta = fs::symlink_metadata(path).map_err(|error| io_error(&error, path))?;
    let trash_dir = trash_dir_for_path(path)?;
    let original_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".to_string());
    let deleted_ms = now_ms();
    let mut last_error = None;
    for _attempt in 0..8 {
        let name = unique_name(&trash_dir, &original_name);
        let data_path = trash_dir.join(&name);
        match move_into_trash(path, &data_path) {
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
                let meta_entry = TrashMeta {
                    original_path: path.to_string_lossy().to_string(),
                    name: original_name.clone(),
                    deleted_ms,
                    data_path: data_path.to_string_lossy().to_string(),
                };
                let meta_path = metadata_dir().and_then(|dir| {
                    write_meta(
                        &dir,
                        &data_path,
                        &TrashMeta {
                            original_path: meta_entry.original_path.clone(),
                            name: meta_entry.name.clone(),
                            deleted_ms: meta_entry.deleted_ms,
                            data_path: meta_entry.data_path.clone(),
                        },
                    )
                    .ok()
                });
                return Ok(TrashEntry {
                    id: meta_path
                        .as_ref()
                        .map(|p| p.to_string_lossy().to_string())
                        .unwrap_or_else(|| data_path.to_string_lossy().to_string()),
                    name: original_name,
                    kind: kind.to_string(),
                    original_path: path.to_string_lossy().to_string(),
                    deleted_ms,
                    size,
                    error: None,
                    data_path: Some(data_path),
                    meta_path,
                });
            }
            Err(error) => {
                last_error = Some(io_error(&error, path));
                if error.kind() != std::io::ErrorKind::AlreadyExists {
                    break;
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| KestrelError::internal("Could not move the item to Trash.")))
}

pub fn trash_paths(paths: &[PathBuf]) -> Result<Vec<TrashEntry>, KestrelError> {
    let mut entries = Vec::new();
    for path in paths {
        entries.push(trash_single_path(path)?);
    }
    Ok(entries)
}

fn known_trash_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home_trash_dir() {
        if home.is_dir() {
            dirs.push(home);
        }
    }
    let uid = uid().to_string();
    if let Ok(volumes) = fs::read_dir("/Volumes") {
        let mut names: Vec<PathBuf> = volumes
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        names.sort();
        for volume in names {
            let candidate = volume.join(".Trashes").join(&uid);
            if candidate.is_dir() {
                dirs.push(candidate);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| {
        let key = fs::canonicalize(dir).unwrap_or_else(|_| dir.clone());
        seen.insert(key)
    });
    dirs
}

/// Lists every accessible macOS Trash entry (home + mounted volumes). Orphaned
/// Kestrel metadata and unreadable items are reported with `error` set.
pub fn list_trash() -> Result<Vec<TrashEntry>, KestrelError> {
    let home = home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let meta_dir = metadata_dir();
    let mut entries: Vec<TrashEntry> = Vec::new();
    let mut seen_meta: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();

    for trash_dir in known_trash_dirs() {
        let Ok(read_dir) = fs::read_dir(&trash_dir) else {
            continue;
        };
        let mut items: Vec<_> = read_dir.flatten().collect();
        items.sort_by_key(|entry| entry.file_name());
        for item in items {
            let file_name = item.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') {
                continue;
            }
            let data_path = item.path();
            let meta_path = meta_dir
                .as_ref()
                .map(|dir| dir.join(metadata_file_name(&data_path)));
            let mut parsed: Option<TrashMeta> = None;
            let mut meta_error: Option<String> = None;
            if let Some(meta_path) = &meta_path {
                if meta_path.is_file() {
                    match fs::read_to_string(meta_path)
                        .map_err(|error| error.to_string())
                        .and_then(|text| {
                            serde_json::from_str::<TrashMeta>(&text)
                                .map_err(|error| error.to_string())
                        }) {
                        Ok(meta) => {
                            seen_meta.insert(meta_path.clone());
                            parsed = Some(meta);
                        }
                        Err(error) => {
                            seen_meta.insert(meta_path.clone());
                            meta_error = Some(format!("Trash metadata is unreadable: {error}"));
                        }
                    }
                }
            }
            let data_meta = fs::symlink_metadata(&data_path);
            let (kind, size) = match &data_meta {
                Ok(meta) => {
                    let is_dir = meta.is_dir() && !meta.file_type().is_symlink();
                    let size = if is_dir {
                        directory_size(&data_path)
                    } else {
                        meta.len()
                    };
                    (if is_dir { "folder" } else { "file" }.to_string(), size)
                }
                Err(_) => ("file".to_string(), 0),
            };
            let fallback_deleted_ms = data_meta
                .as_ref()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as i64)
                .unwrap_or(0);
            let (name, original_path, deleted_ms, error) = match parsed {
                Some(meta) => (
                    if meta.name.is_empty() {
                        file_name.clone()
                    } else {
                        meta.name
                    },
                    meta.original_path,
                    meta.deleted_ms,
                    None,
                ),
                None => (
                    file_name.clone(),
                    home.join(&file_name).to_string_lossy().to_string(),
                    fallback_deleted_ms,
                    meta_error,
                ),
            };
            let id = meta_path
                .as_ref()
                .filter(|path| path.is_file())
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_else(|| data_path.to_string_lossy().to_string());
            entries.push(TrashEntry {
                id,
                name,
                kind,
                original_path,
                deleted_ms,
                size,
                error,
                data_path: Some(data_path),
                meta_path: meta_path.filter(|path| path.is_file()),
            });
        }
    }

    // Orphaned metadata (data already removed outside Kestrel) is still shown
    // as a corrupt entry instead of being silently hidden.
    if let Some(meta_dir) = meta_dir {
        if let Ok(read_dir) = fs::read_dir(&meta_dir) {
            let mut files: Vec<PathBuf> = read_dir
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.extension().map(|ext| ext == "json").unwrap_or(false))
                .collect();
            files.sort();
            for path in files.into_iter().take(4000) {
                if seen_meta.contains(&path) {
                    continue;
                }
                let parsed = fs::read_to_string(&path)
                    .ok()
                    .and_then(|text| serde_json::from_str::<TrashMeta>(&text).ok());
                let data_path = parsed
                    .as_ref()
                    .map(|meta| PathBuf::from(&meta.data_path))
                    .unwrap_or_default();
                if !data_path.as_os_str().is_empty() && fs::symlink_metadata(&data_path).is_ok() {
                    continue;
                }
                let name = parsed
                    .as_ref()
                    .map(|meta| meta.name.clone())
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| "Trash item".to_string());
                let mut corrupt = TrashEntry::corrupt(
                    path.to_string_lossy().to_string(),
                    name,
                    "Trash item data is missing.",
                );
                if let Some(meta) = parsed {
                    corrupt.original_path = meta.original_path;
                    corrupt.deleted_ms = meta.deleted_ms;
                }
                corrupt.meta_path = Some(path);
                entries.push(corrupt);
            }
        }
    }

    entries.sort_by(|a, b| {
        b.deleted_ms
            .cmp(&a.deleted_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(entries)
}

/// Deletes the Kestrel Put Back metadata after restore or permanent deletion.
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
    fn metadata_names_are_deterministic_and_distinct() {
        let a = metadata_file_name(Path::new("/Users/u/.Trash/a.txt"));
        let b = metadata_file_name(Path::new("/Users/u/.Trash/a.txt"));
        let c = metadata_file_name(Path::new("/Users/u/.Trash/b.txt"));
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.ends_with(".json"));
    }
}
