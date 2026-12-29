//! Lazy archive indexing, directory listing, entry streaming and the optional
//! external 7-Zip adapter for RAR (Phase 11, item 11.01).

use crate::path::{
    archive_entry_id, detect_format, format_unsupported, join_inner, normalize_inner_dir,
    sanitize_relative_path, ArchiveFormat, ArchivePath,
};
use kestrel_core::{Entry, EntryKind, ErrorCode, ItemId, KestrelError, LocationRef, ProviderKind};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::hash::{Hash, Hasher};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MAX_ARCHIVE_ENTRIES: usize = 200_000;
pub const MAX_ENTRY_UNCOMPRESSED: u64 = 64 * 1024 * 1024 * 1024;
pub const MAX_TOTAL_UNCOMPRESSED: u64 = 256 * 1024 * 1024 * 1024;
pub const MAX_COMPRESSION_RATIO: u64 = 1_000;
const MAX_INDEX_CACHE: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntryInfo {
    /// Normalized, traversal-safe path inside the archive (`/` separators).
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub is_hardlink: bool,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compressed_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(default)]
    pub encrypted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unix_mode: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_target: Option<String>,
    #[serde(default)]
    pub sanitized: bool,
    pub kind_label: String,
}

#[derive(Debug, Clone)]
pub struct ArchiveIndex {
    pub format: ArchiveFormat,
    /// On-disk archive file actually parsed (may be a materialized nested copy).
    pub file_path: PathBuf,
    pub entries: Vec<ArchiveEntryInfo>,
    pub by_path: HashMap<String, usize>,
    pub total_uncompressed: u64,
    pub encrypted_any: bool,
    pub encrypted_headers: bool,
    pub warnings: Vec<String>,
    /// For single-file `.gz` archives, the derived output name.
    pub single_name: Option<String>,
}

impl ArchiveIndex {
    pub fn entry(&self, inner: &str) -> Option<&ArchiveEntryInfo> {
        self.by_path
            .get(&normalize_inner_dir(inner))
            .map(|idx| &self.entries[*idx])
    }

    pub fn entry_index(&self, inner: &str) -> Option<usize> {
        self.by_path.get(&normalize_inner_dir(inner)).copied()
    }

    pub fn is_dir(&self, inner: &str) -> bool {
        let normalized = normalize_inner_dir(inner);
        if normalized.is_empty() {
            return true;
        }
        if let Some(entry) = self.entry(&normalized) {
            if entry.is_dir {
                return true;
            }
        }
        let prefix = format!("{normalized}/");
        self.entries
            .iter()
            .any(|entry| entry.path.starts_with(&prefix))
    }

    /// Lists immediate children of `inner`, synthesizing implicit folders for
    /// entries such as `dir/file.txt` without an explicit `dir/` record.
    pub fn list_children(&self, inner: &str) -> Vec<ArchiveEntryInfo> {
        let inner = normalize_inner_dir(inner);
        let prefix = if inner.is_empty() {
            String::new()
        } else {
            format!("{inner}/")
        };
        let mut children: Vec<ArchiveEntryInfo> = Vec::new();
        let mut folders: HashMap<String, ArchiveEntryInfo> = HashMap::new();
        for entry in &self.entries {
            if entry.path.is_empty() || entry.path == inner {
                continue;
            }
            let Some(rest) = entry.path.strip_prefix(&prefix) else {
                continue;
            };
            if rest.is_empty() {
                continue;
            }
            if let Some((folder, _)) = rest.split_once('/') {
                if folder.is_empty() {
                    continue;
                }
                let folder_path = join_inner(&inner, folder);
                folders
                    .entry(folder_path.clone())
                    .or_insert_with(|| ArchiveEntryInfo {
                        path: folder_path,
                        name: folder.to_string(),
                        is_dir: true,
                        is_symlink: false,
                        is_hardlink: false,
                        size: 0,
                        compressed_size: None,
                        modified_ms: entry.modified_ms,
                        encrypted: entry.encrypted,
                        unix_mode: None,
                        link_target: None,
                        sanitized: entry.sanitized,
                        kind_label: "Folder".to_string(),
                    });
                continue;
            }
            if entry.is_dir {
                let info = entry.clone();
                folders.insert(entry.path.clone(), info);
            } else {
                children.push(entry.clone());
            }
        }
        for (path, folder) in folders {
            if children.iter().any(|entry| entry.path == path) {
                continue;
            }
            children.push(folder);
        }
        children.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        children
    }

    /// Every file/dir entry beneath `inner` (inclusive of `inner` itself when
    /// it is an explicit entry), in archive order. Used by extract jobs.
    pub fn entries_under(&self, inner: &str) -> Vec<&ArchiveEntryInfo> {
        let inner = normalize_inner_dir(inner);
        let prefix = if inner.is_empty() {
            String::new()
        } else {
            format!("{inner}/")
        };
        self.entries
            .iter()
            .filter(|entry| {
                entry.path == inner || (entry.path.starts_with(&prefix) && !entry.path.is_empty())
            })
            .collect()
    }

    /// Sum of uncompressed file sizes beneath `inner`.
    pub fn size_under(&self, inner: &str) -> u64 {
        self.entries_under(inner)
            .into_iter()
            .filter(|entry| !entry.is_dir && !entry.is_symlink)
            .map(|entry| entry.size)
            .sum()
    }

    pub fn entry_count_under(&self, inner: &str) -> u64 {
        self.entries_under(inner)
            .into_iter()
            .filter(|entry| !entry.is_dir)
            .count() as u64
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListResult {
    pub entries: Vec<Entry>,
    pub format: String,
    pub format_label: String,
    pub total_entries: u64,
    pub total_uncompressed: u64,
    pub encrypted: bool,
    pub encrypted_headers: bool,
    pub warnings: Vec<String>,
    pub rar_adapter: bool,
}

/// Password wrapper that zeroizes its buffer when dropped or removed.
struct SecretString(String);

impl SecretString {
    fn new(value: &str) -> Self {
        Self(value.to_string())
    }

    fn expose(&self) -> String {
        self.0.clone()
    }
}

impl Drop for SecretString {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.0.zeroize();
    }
}

#[derive(Debug, Clone)]
struct CacheEntry {
    fingerprint: u64,
    index: Arc<ArchiveIndex>,
}

#[derive(Debug, Clone)]
struct NestedCacheEntry {
    fingerprint: String,
    path: PathBuf,
}

/// Archive index cache, in-memory password cache and nested-archive
/// materialization root. Passwords are never persisted or logged.
pub struct ArchiveService {
    cache: Mutex<HashMap<u64, CacheEntry>>,
    passwords: Mutex<HashMap<String, SecretString>>,
    nested: Mutex<HashMap<String, NestedCacheEntry>>,
    temp_root: PathBuf,
    max_entries: usize,
}

impl ArchiveService {
    pub fn new(temp_root: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&temp_root);
        Self {
            cache: Mutex::new(HashMap::new()),
            passwords: Mutex::new(HashMap::new()),
            nested: Mutex::new(HashMap::new()),
            temp_root,
            max_entries: MAX_ARCHIVE_ENTRIES,
        }
    }

    pub fn temp_root(&self) -> &Path {
        &self.temp_root
    }

    /// Drops cached archive indexes/materialization paths from memory while
    /// keeping remembered passwords for this session.
    pub fn trim_memory(&self) {
        self.cache.lock().clear();
        self.nested.lock().retain(|_, entry| entry.path.exists());
    }

    /// Removes temp files/folders under the session root older than
    /// `max_age`. Returns the number of removed filesystem entries (files are
    /// counted individually; removed folder contents are counted as one).
    pub fn prune_stale_temp(&self, max_age: Duration) -> u64 {
        fn remove_entry(path: &Path) -> u64 {
            let Ok(meta) = std::fs::symlink_metadata(path) else {
                return 0;
            };
            if meta.is_dir() {
                if std::fs::remove_dir_all(path).is_ok() {
                    1
                } else {
                    0
                }
            } else if std::fs::remove_file(path).is_ok() {
                1
            } else {
                0
            }
        }
        fn newest_mtime(path: &Path, meta: &std::fs::Metadata) -> SystemTime {
            if !meta.is_dir() {
                return meta.modified().unwrap_or(UNIX_EPOCH);
            }
            let mut newest: Option<SystemTime> = None;
            if let Ok(entries) = std::fs::read_dir(path) {
                for entry in entries.flatten() {
                    let child = entry.path();
                    if let Ok(child_meta) = std::fs::symlink_metadata(&child) {
                        let child_mtime = newest_mtime(&child, &child_meta);
                        newest = Some(match newest {
                            Some(current) if current >= child_mtime => current,
                            _ => child_mtime,
                        });
                    }
                }
            }
            // An empty folder uses its own mtime; a non-empty folder is as old
            // as its newest descendant (Windows updates a directory's mtime
            // when children are created, so the directory's own mtime is not
            // a reliable freshness signal).
            newest.unwrap_or_else(|| meta.modified().unwrap_or(UNIX_EPOCH))
        }
        let Ok(entries) = std::fs::read_dir(&self.temp_root) else {
            return 0;
        };
        let now = SystemTime::now();
        let mut removed = 0u64;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            let modified = newest_mtime(&path, &meta);
            let old = now
                .duration_since(modified)
                .map(|age| age >= max_age)
                .unwrap_or(false);
            if old {
                removed += remove_entry(&path);
            }
        }
        removed
    }

    /// Stores an archive password in memory for the current session only.
    pub fn remember_password(&self, archive_path: &str, password: &str) {
        if password.is_empty() {
            return;
        }
        self.passwords
            .lock()
            .insert(archive_path.to_string(), SecretString::new(password));
    }

    pub fn forget_password(&self, archive_path: &str) {
        self.passwords.lock().remove(archive_path);
    }

    pub fn password_for(&self, archive_path: &str, explicit: Option<&str>) -> Option<String> {
        if let Some(password) = explicit.filter(|value| !value.is_empty()) {
            return Some(password.to_string());
        }
        self.passwords
            .lock()
            .get(archive_path)
            .map(SecretString::expose)
    }

    /// Returns the index of the innermost archive described by `archive_path`,
    /// materializing intermediate nested archives into the session temp root.
    pub fn index_for_location(
        &self,
        archive_path: &ArchivePath,
        password: Option<&str>,
    ) -> Result<(Arc<ArchiveIndex>, String), KestrelError> {
        if archive_path.archives.is_empty() {
            return Err(KestrelError::invalid_input(
                "The archive location has no archive file.",
            ));
        }
        let mut current: Option<ArchivePath> = Some(ArchivePath {
            archives: vec![archive_path.archives[0].clone()],
            inner: String::new(),
        });
        for nested_entry in archive_path.archives.iter().skip(1) {
            let parent = current.take().unwrap();
            let nested_file = self.materialize_nested(&parent, nested_entry, password)?;
            let mut archives = parent.archives.clone();
            archives.push(nested_entry.clone());
            current = Some(ArchivePath {
                archives,
                inner: String::new(),
            });
            let _ = nested_file;
        }
        let root = current.unwrap();
        let root_file = PathBuf::from(root.archives.first().cloned().unwrap_or_default());
        let materialized = if root.archives.len() == 1 {
            root_file
        } else {
            self.materialize_nested(
                &ArchivePath {
                    archives: root.archives[..root.archives.len() - 1].to_vec(),
                    inner: String::new(),
                },
                root.archives.last().cloned().unwrap_or_default().as_str(),
                password,
            )?
        };
        let effective_password = self.password_for(&materialized.to_string_lossy(), password);
        let index = self.open_index(&materialized, effective_password.as_deref())?;
        Ok((index, materialized.to_string_lossy().to_string()))
    }

    fn materialize_nested(
        &self,
        parent: &ArchivePath,
        entry_inner: &str,
        password: Option<&str>,
    ) -> Result<PathBuf, KestrelError> {
        let entry_inner = normalize_inner_dir(entry_inner);
        let key = format!("{}|{}", parent.to_path(), entry_inner);
        let (parent_index, _) = self.index_for_location(parent, password)?;
        let Some(entry) = parent_index.entry(&entry_inner) else {
            return Err(KestrelError::not_found(
                "The nested archive could not be found inside its parent archive.",
            ));
        };
        let format = detect_format(Path::new(&entry.name));
        if !format.is_supported() {
            return Err(format_unsupported(format));
        }
        let fingerprint = format!(
            "{}|{}|{}|{}",
            key,
            parent_index.file_path.display(),
            entry.size,
            entry.path
        );
        if let Some(cached) = self.nested.lock().get(&key) {
            if cached.fingerprint == fingerprint && cached.path.exists() {
                return Ok(cached.path.clone());
            }
        }
        let _ = std::fs::create_dir_all(&self.temp_root);
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        fingerprint.hash(&mut hasher);
        let hash = hasher.finish();
        let extension = match format {
            ArchiveFormat::Zip => ".zip",
            ArchiveFormat::SevenZip => ".7z",
            ArchiveFormat::Tar => ".tar",
            ArchiveFormat::TarGz => ".tar.gz",
            ArchiveFormat::Gz => ".gz",
            ArchiveFormat::Rar => ".rar",
            ArchiveFormat::Unknown => ".bin",
        };
        let target = self
            .temp_root
            .join(format!("nested-{hash:016x}{extension}"));
        if !target.exists() {
            let partial = target.with_extension("part");
            let mut file = File::create(&partial)
                .map_err(|error| KestrelError::from_io(&error, Some(&partial)))?;
            let parent_password =
                self.password_for(&parent_index.file_path.to_string_lossy(), password);
            let result = extract_entry_stream(
                &parent_index,
                &entry_inner,
                parent_password.as_deref(),
                &mut file,
                &mut |_| {},
                &|| Ok(()),
            );
            if let Err(error) = result {
                drop(file);
                let _ = std::fs::remove_file(&partial);
                return Err(error);
            }
            drop(file);
            std::fs::rename(&partial, &target)
                .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
        }
        self.nested.lock().insert(
            key,
            NestedCacheEntry {
                fingerprint,
                path: target.clone(),
            },
        );
        Ok(target)
    }

    /// Opens (or returns a cached) index for an on-disk archive file.
    pub fn open_index(
        &self,
        path: &Path,
        password: Option<&str>,
    ) -> Result<Arc<ArchiveIndex>, KestrelError> {
        let meta = std::fs::metadata(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
        if !meta.is_file() {
            return Err(KestrelError::new(
                ErrorCode::NotADirectory,
                "The archive path is not a file.",
            )
            .with_location(path.display().to_string()));
        }
        let format = detect_format(path);
        if !format.is_supported() {
            return Err(unsupported_archive_error(path, format));
        }
        let password_used = self.password_for(&path.to_string_lossy(), password);
        let password_hash = password_used.as_deref().map(hash_password).unwrap_or(0);
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        path.to_string_lossy().hash(&mut hasher);
        meta.len().hash(&mut hasher);
        meta.modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos())
            .hash(&mut hasher);
        format.as_str().hash(&mut hasher);
        password_hash.hash(&mut hasher);
        let key = hasher.finish();
        let fingerprint = key;
        if let Some(cached) = self.cache.lock().get(&key) {
            if cached.fingerprint == fingerprint {
                return Ok(Arc::clone(&cached.index));
            }
        }
        let index = build_index(path, format, password_used.as_deref(), self.max_entries)?;
        let index = Arc::new(index);
        if password_used.is_some() {
            self.remember_password(
                &path.to_string_lossy(),
                password_used.as_deref().unwrap_or(""),
            );
        }
        let mut cache = self.cache.lock();
        if cache.len() >= MAX_INDEX_CACHE {
            if let Some(oldest) = cache.keys().next().copied() {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            key,
            CacheEntry {
                fingerprint,
                index: Arc::clone(&index),
            },
        );
        Ok(index)
    }

    /// Lists immediate children of the archive location as UI `Entry` values.
    pub fn list_location(
        &self,
        location: &LocationRef,
        password: Option<&str>,
    ) -> Result<ArchiveListResult, KestrelError> {
        if location.provider != ProviderKind::Archive {
            return Err(KestrelError::unsupported(
                "The location is not an archive location.",
            ));
        }
        let archive_path = ArchivePath::parse(&location.path)?;
        let (index, _) = self.index_for_location(&archive_path, password)?;
        let inner = archive_path.inner.clone();
        let children = index.list_children(&inner);
        let entries = children
            .into_iter()
            .map(|info| archive_entry_to_entry(location, &archive_path, &info))
            .collect();
        Ok(ArchiveListResult {
            entries,
            format: index.format.as_str().to_string(),
            format_label: index.format.label().to_string(),
            total_entries: index.entries.len() as u64,
            total_uncompressed: index.total_uncompressed,
            encrypted: index.encrypted_any || index.encrypted_headers,
            encrypted_headers: index.encrypted_headers,
            warnings: index.warnings.clone(),
            rar_adapter: index.format == ArchiveFormat::Rar && find_7zip().is_some(),
        })
    }

    /// Resolves a parent location for Up navigation.
    pub fn parent_location(&self, location: &LocationRef) -> Option<(LocationRef, Option<String>)> {
        if location.provider != ProviderKind::Archive {
            return None;
        }
        let archive_path = ArchivePath::parse(&location.path).ok()?;
        match archive_path.parent() {
            crate::path::ArchiveParent::Inner(parent) => Some((archive_location(&parent), None)),
            crate::path::ArchiveParent::NestedArchive {
                archive,
                select_entry,
            } => {
                let location = archive_location(&archive);
                let id = archive_entry_id(&location.path, &select_entry);
                Some((location, Some(id)))
            }
            crate::path::ArchiveParent::LocalParent => {
                let outer = archive_path.archives.first()?.clone();
                let parent = kestrel_core::path_rules::local_parent(&outer)?;
                Some((LocationRef::local(parent), Some(outer)))
            }
        }
    }

    /// Extracts one entry safely into the session temp folder and returns the
    /// materialized path (used for external open and previews).
    pub fn extract_entry_to_temp(
        &self,
        archive_path: &ArchivePath,
        entry_inner: &str,
        password: Option<&str>,
    ) -> Result<PathBuf, KestrelError> {
        let (index, archive_file) = self.index_for_location(archive_path, password)?;
        let inner = normalize_inner_dir(entry_inner);
        let entry = index
            .entry(&inner)
            .cloned()
            .ok_or_else(|| KestrelError::not_found("The archive entry could not be found."))?;
        if entry.is_dir {
            return Err(KestrelError::invalid_input(
                "Folders inside archives cannot be opened directly.",
            ));
        }
        let effective_password = self.password_for(&archive_file, password);
        let _ = std::fs::create_dir_all(&self.temp_root);
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        archive_path.to_path().hash(&mut hasher);
        inner.hash(&mut hasher);
        entry.size.hash(&mut hasher);
        entry.modified_ms.hash(&mut hasher);
        let hash = hasher.finish();
        let leaf = sanitize_relative_path(&entry.name)
            .0
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or("entry")
            .to_string();
        let dir = self.temp_root.join(format!("entry-{hash:016x}"));
        std::fs::create_dir_all(&dir).map_err(|error| KestrelError::from_io(&error, Some(&dir)))?;
        let target = dir.join(&leaf);
        if target.exists() {
            return Ok(target);
        }
        let partial = dir.join(format!(".{leaf}.part"));
        let mut file = File::create(&partial)
            .map_err(|error| KestrelError::from_io(&error, Some(&partial)))?;
        let result = extract_entry_stream(
            &index,
            &inner,
            effective_password.as_deref(),
            &mut file,
            &mut |_| {},
            &|| Ok(()),
        );
        if let Err(error) = result {
            drop(file);
            let _ = std::fs::remove_file(&partial);
            return Err(error);
        }
        drop(file);
        std::fs::rename(&partial, &target)
            .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
        Ok(target)
    }

    /// Cleans session temp entries older than the given age.
    pub fn cleanup_temp(&self, max_age_ms: Option<u64>) {
        let Ok(entries) = std::fs::read_dir(&self.temp_root) else {
            return;
        };
        let now = SystemTime::now();
        for item in entries.flatten() {
            let path = item.path();
            if let Some(max_age) = max_age_ms {
                let Ok(meta) = item.metadata() else { continue };
                let modified = meta.modified().unwrap_or(now);
                let age = now
                    .duration_since(modified)
                    .map(|duration| duration.as_millis() as u64)
                    .unwrap_or(0);
                if age < max_age {
                    continue;
                }
            }
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(_) => continue,
            };
            if meta.is_dir() && !meta.file_type().is_symlink() {
                let _ = std::fs::remove_dir_all(&path);
            } else {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
}

fn hash_password(password: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    password.hash(&mut hasher);
    hasher.finish() | 1
}

pub fn archive_location(archive_path: &ArchivePath) -> LocationRef {
    LocationRef::new(
        ProviderKind::Archive,
        archive_path.to_path(),
        archive_path.display(),
    )
}

fn unsupported_archive_error(path: &Path, format: ArchiveFormat) -> KestrelError {
    if format == ArchiveFormat::Rar && find_7zip().is_none() {
        return format_unsupported(format)
            .with_location(path.display().to_string())
            .with_detail("install-7zip");
    }
    format_unsupported(format).with_location(path.display().to_string())
}

fn kind_label_for(entry: &ArchiveEntryInfo) -> String {
    if entry.is_dir {
        return "Folder".to_string();
    }
    if entry.is_symlink {
        return "Symbolic link".to_string();
    }
    let lower = entry.name.to_ascii_lowercase();
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    if crate::path::is_archive_name(&lower) {
        return detect_format(Path::new(&lower)).label().to_string();
    }
    match ext {
        "txt" | "md" | "log" | "ini" | "cfg" | "json" | "xml" | "csv" => "Document".into(),
        "pdf" => "PDF Document".into(),
        "doc" | "docx" => "Word Document".into(),
        "xls" | "xlsx" => "Spreadsheet".into(),
        "ppt" | "pptx" => "Presentation".into(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" => {
            format!("{} Image", ext.to_ascii_uppercase())
        }
        "mp3" | "wav" | "flac" | "ogg" | "m4a" => "Audio file".into(),
        "mp4" | "mkv" | "mov" | "webm" | "avi" => "Video file".into(),
        "lnk" | "desktop" | "url" => entry.kind_label.clone(),
        _ => "File".into(),
    }
}

fn mime_for_archive_entry(name: &str, is_dir: bool) -> Option<String> {
    if is_dir {
        return Some("inode/directory".to_string());
    }
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())?;
    Some(
        match ext.as_str() {
            "txt" | "md" | "log" => "text/plain",
            "json" => "application/json",
            "xml" => "application/xml",
            "csv" => "text/csv",
            "html" | "htm" => "text/html",
            "pdf" => "application/pdf",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            "mp4" => "video/mp4",
            "zip" => "application/zip",
            "7z" => "application/x-7z-compressed",
            "tar" => "application/x-tar",
            "gz" | "tgz" => "application/gzip",
            "rar" => "application/vnd.rar",
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            _ => return None,
        }
        .to_string(),
    )
}

fn archive_entry_to_entry(
    location: &LocationRef,
    archive_path: &ArchivePath,
    info: &ArchiveEntryInfo,
) -> Entry {
    let name = info.name.clone();
    let extension = if info.is_dir {
        None
    } else {
        name.rsplit_once('.')
            .and_then(|(_, ext)| (!ext.is_empty()).then(|| ext.to_ascii_lowercase()))
    };
    let is_link_file = !info.is_dir
        && extension
            .as_deref()
            .map(|ext| matches!(ext, "lnk" | "desktop" | "url"))
            .unwrap_or(false);
    let kind = if info.is_dir {
        EntryKind::Folder
    } else if info.is_symlink {
        EntryKind::Symlink
    } else if is_link_file {
        EntryKind::Alias
    } else {
        EntryKind::File
    };
    let kind_label = if is_link_file {
        Some(match extension.as_deref() {
            Some("lnk") => "Shortcut".to_string(),
            Some("desktop") => "Link".to_string(),
            Some("url") => "Internet Shortcut".to_string(),
            _ => info.kind_label.clone(),
        })
    } else if info.is_dir {
        Some("Folder".to_string())
    } else {
        Some(if info.kind_label.is_empty() {
            kind_label_for(info)
        } else {
            info.kind_label.clone()
        })
    };
    let ratio = info.compressed_size.and_then(|compressed| {
        if info.size > 0 {
            Some(((compressed as u128 * 100) / info.size as u128).min(u32::MAX as u128) as u32)
        } else {
            None
        }
    });
    let mut entry = Entry {
        id: ItemId::new(archive_entry_id(&location.path, &info.path)),
        location: location.clone(),
        name: name.clone(),
        kind,
        size: if info.is_dir { None } else { Some(info.size) },
        modified_ms: info.modified_ms,
        created_ms: None,
        hidden: name.starts_with('.'),
        read_only: true,
        is_system: false,
        is_symlink: info.is_symlink,
        mime: mime_for_archive_entry(&name, info.is_dir),
        kind_label,
        extension,
        added_ms: None,
        tags: None,
        dimensions: None,
        duration_ms: None,
        title: None,
        author: None,
        artist: None,
        album: None,
        comments: None,
        folder_color: None,
        folder_label: None,
        compressed_size: info.compressed_size,
        compression_ratio: ratio,
        link: None,
    };
    if info.is_symlink && info.link_target.is_some() {
        // Expose symlink targets so views can show them; aliases inside archives
        // still require extraction before they can be followed.
        entry.is_symlink = true;
    }
    let _ = archive_path;
    entry
}

// ---------------------------------------------------------------------------
// Index construction
// ---------------------------------------------------------------------------

fn civil_to_unix_ms(
    year: i64,
    month: i64,
    day: i64,
    hour: i64,
    minute: i64,
    second: i64,
) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Howard Hinnant's days-from-civil algorithm.
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 86400) + hour * 3600 + minute * 60 + second) * 1000)
}

fn zip_datetime_to_ms(dt: zip::DateTime) -> Option<i64> {
    civil_to_unix_ms(
        dt.year() as i64,
        dt.month() as i64,
        dt.day() as i64,
        dt.hour() as i64,
        dt.minute() as i64,
        dt.second() as i64,
    )
}

fn decode_zip_name(entry: &zip::read::ZipFile<'_, File>) -> String {
    let raw = entry.name_raw();
    if let Ok(text) = std::str::from_utf8(raw) {
        if !text.is_empty() {
            return text.to_string();
        }
    }
    match entry.name() {
        Ok(name) => name.into_owned(),
        Err(_) => String::from_utf8_lossy(raw).to_string(),
    }
}

fn kind_label_from_ext(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    match ext {
        "lnk" => "Shortcut".into(),
        "desktop" => "Link".into(),
        "url" => "Internet Shortcut".into(),
        _ => "File".into(),
    }
}

fn build_index(
    path: &Path,
    format: ArchiveFormat,
    password: Option<&str>,
    max_entries: usize,
) -> Result<ArchiveIndex, KestrelError> {
    let index = match format {
        ArchiveFormat::Zip => build_zip_index(path, max_entries)?,
        ArchiveFormat::SevenZip => build_7z_index(path, password, max_entries)?,
        ArchiveFormat::Tar => build_tar_index(path, false, max_entries)?,
        ArchiveFormat::TarGz => build_tar_index(path, true, max_entries)?,
        ArchiveFormat::Gz => build_gz_index(path)?,
        ArchiveFormat::Rar => build_rar_index(path, password, max_entries)?,
        ArchiveFormat::Unknown => return Err(format_unsupported(format)),
    };
    validate_index_limits(&index)?;
    Ok(index)
}

fn validate_index_limits(index: &ArchiveIndex) -> Result<(), KestrelError> {
    if index.entries.len() > MAX_ARCHIVE_ENTRIES {
        return Err(KestrelError::new(
            ErrorCode::ArchiveUnsafe,
            "The archive contains too many entries to open safely.",
        )
        .with_detail(format!("entries={}", index.entries.len())));
    }
    let mut total: u64 = 0;
    for entry in &index.entries {
        if entry.is_dir {
            continue;
        }
        if entry.size > MAX_ENTRY_UNCOMPRESSED {
            return Err(KestrelError::new(
                ErrorCode::ArchiveUnsafe,
                format!(
                    "The archive entry '{}' is too large to extract safely.",
                    entry.name
                ),
            )
            .with_detail("size-limit"));
        }
        if let Some(compressed) = entry.compressed_size {
            if entry.size > 64 * 1024 * 1024
                && compressed > 0
                && entry.size / compressed.max(1) > MAX_COMPRESSION_RATIO
            {
                return Err(KestrelError::new(
                    ErrorCode::ArchiveUnsafe,
                    format!(
                        "The archive entry '{}' expands suspiciously (possible archive bomb).",
                        entry.name
                    ),
                )
                .with_detail("compression-ratio"));
            }
        }
        total = total.saturating_add(entry.size);
        if total > MAX_TOTAL_UNCOMPRESSED {
            return Err(KestrelError::new(
                ErrorCode::ArchiveUnsafe,
                "The archive's total uncompressed size exceeds the safety limit.",
            )
            .with_detail("total-size-limit"));
        }
    }
    Ok(())
}

struct RawEntry<'a> {
    raw_name: &'a str,
    is_dir: bool,
    is_symlink: bool,
    is_hardlink: bool,
    size: u64,
    compressed_size: Option<u64>,
    modified_ms: Option<i64>,
    encrypted: bool,
    unix_mode: Option<u32>,
    link_target: Option<String>,
    kind_label_override: Option<String>,
}

fn push_entry(
    entries: &mut Vec<ArchiveEntryInfo>,
    warnings: &mut Vec<String>,
    entry: RawEntry<'_>,
) {
    let RawEntry {
        raw_name,
        is_dir,
        is_symlink,
        is_hardlink,
        size,
        compressed_size,
        modified_ms,
        encrypted,
        unix_mode,
        link_target,
        kind_label_override,
    } = entry;
    let (path, sanitized) = sanitize_relative_path(raw_name);
    if path.is_empty() {
        if !is_dir {
            warnings.push(format!(
                "Skipped archive entry with an empty name: {raw_name}"
            ));
        }
        return;
    }
    if sanitized && warnings.len() < 32 {
        warnings.push(format!(
            "Unsafe archive path normalized to stay inside the destination: {raw_name} -> {path}"
        ));
    }
    let name = path.rsplit('/').next().unwrap_or(&path).to_string();
    let lower = name.to_ascii_lowercase();
    let kind_label = kind_label_override.unwrap_or_else(|| {
        if is_dir {
            "Folder".to_string()
        } else if is_symlink {
            "Symbolic link".to_string()
        } else if crate::path::is_archive_name(&lower) {
            detect_format(Path::new(&lower)).label().to_string()
        } else {
            kind_label_from_ext(&lower)
        }
    });
    entries.push(ArchiveEntryInfo {
        path,
        name,
        is_dir,
        is_symlink,
        is_hardlink,
        size,
        compressed_size,
        modified_ms,
        encrypted,
        unix_mode,
        link_target,
        sanitized,
        kind_label,
    });
}

fn build_zip_index(path: &Path, max_entries: usize) -> Result<ArchiveIndex, KestrelError> {
    let file = File::open(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| zip_error(e, path))?;
    let total = archive.len();
    if total > max_entries {
        return Err(KestrelError::new(
            ErrorCode::ArchiveUnsafe,
            "The archive contains too many entries to open safely.",
        )
        .with_detail(format!("entries={total}")));
    }
    let mut entries = Vec::with_capacity(total);
    let mut warnings = Vec::new();
    let mut encrypted_any = false;
    let mut total_uncompressed = 0u64;
    for index in 0..total {
        let Ok(entry) = archive.by_index_raw(index) else {
            warnings.push(format!("Could not read ZIP entry #{index}"));
            continue;
        };
        let raw_name = decode_zip_name(&entry);
        let encrypted = entry.encrypted();
        encrypted_any |= encrypted;
        let is_symlink = entry.is_symlink();
        let unix_mode = entry.unix_mode();
        let is_dir = entry.is_dir() || raw_name.ends_with('/');
        let modified_ms = entry.last_modified().and_then(zip_datetime_to_ms);
        let size = entry.size();
        let compressed = Some(entry.compressed_size());
        total_uncompressed = total_uncompressed.saturating_add(if is_dir { 0 } else { size });
        let _ = entry.name_raw();
        push_entry(
            &mut entries,
            &mut warnings,
            RawEntry {
                raw_name: &raw_name,
                is_dir,
                is_symlink,
                is_hardlink: false,
                size,
                compressed_size: compressed,
                modified_ms,
                encrypted,
                unix_mode,
                link_target: None,
                kind_label_override: None,
            },
        );
    }
    let mut by_path = HashMap::with_capacity(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        by_path.entry(entry.path.clone()).or_insert(index);
    }
    Ok(ArchiveIndex {
        format: ArchiveFormat::Zip,
        file_path: path.to_path_buf(),
        entries,
        by_path,
        total_uncompressed,
        encrypted_any,
        encrypted_headers: false,
        warnings,
        single_name: None,
    })
}

fn sevenz_error(error: sevenz_rust2::Error, path: &Path, had_password: bool) -> KestrelError {
    use sevenz_rust2::Error as E;
    match error {
        E::PasswordRequired => KestrelError::new(
            ErrorCode::ArchiveEncrypted,
            "This 7z archive is password-protected.",
        )
        .with_detail("password-required")
        .with_location(path.display().to_string()),
        E::MaybeBadPassword(_) | E::ChecksumVerificationFailed if had_password => {
            KestrelError::new(
                ErrorCode::ArchiveEncrypted,
                "The archive password is incorrect.",
            )
            .with_detail("wrong-password")
            .with_location(path.display().to_string())
        }
        E::UnsupportedCompressionMethod(method) => {
            KestrelError::unsupported(format!("Unsupported 7z compression method: {method}"))
                .with_location(path.display().to_string())
        }
        E::Unsupported(message) => {
            KestrelError::unsupported(message.to_string()).with_location(path.display().to_string())
        }
        E::FileNotFound => KestrelError::not_found("The archive entry could not be found.")
            .with_location(path.display().to_string()),
        E::EntryLimitExceeded { .. } | E::TotalSizeLimitExceeded { .. } => KestrelError::new(
            ErrorCode::ArchiveUnsafe,
            "The 7z archive exceeds safety limits.",
        )
        .with_detail(error.to_string()),
        other => KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "The 7z archive appears to be damaged or uses an unsupported feature.",
        )
        .with_detail(other.to_string())
        .with_location(path.display().to_string()),
    }
}

fn nt_time_to_ms(time: sevenz_rust2::NtTime) -> Option<i64> {
    let file_time: u64 = time.into();
    if file_time == 0 {
        return None;
    }
    const TICKS_PER_MS: u64 = 10_000;
    const UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
    if file_time < UNIX_EPOCH_TICKS {
        return None;
    }
    Some(((file_time - UNIX_EPOCH_TICKS) / TICKS_PER_MS) as i64)
}

fn build_7z_index(
    path: &Path,
    password: Option<&str>,
    max_entries: usize,
) -> Result<ArchiveIndex, KestrelError> {
    let had_password = password.map(|value| !value.is_empty()).unwrap_or(false);
    let archive = if let Some(password) = password.filter(|value| !value.is_empty()) {
        sevenz_rust2::Archive::open_with_password(path, &sevenz_rust2::Password::new(password))
    } else {
        sevenz_rust2::Archive::open(path)
    }
    .map_err(|error| sevenz_error(error, path, had_password))?;
    if archive.files.len() > max_entries {
        return Err(KestrelError::new(
            ErrorCode::ArchiveUnsafe,
            "The archive contains too many entries to open safely.",
        ));
    }
    let mut entries = Vec::with_capacity(archive.files.len());
    let mut warnings = Vec::new();
    let mut encrypted_any = false;
    let mut total_uncompressed = 0u64;
    for (index, entry) in archive.files.iter().enumerate() {
        if entry.is_anti_item {
            continue;
        }
        let encrypted = archive.is_file_encrypted(index);
        encrypted_any |= encrypted;
        let modified_ms = if entry.has_last_modified_date {
            nt_time_to_ms(entry.last_modified_date)
        } else {
            None
        };
        let is_dir = entry.is_directory;
        total_uncompressed = total_uncompressed.saturating_add(if is_dir { 0 } else { entry.size });
        let unix_mode = if entry.has_windows_attributes {
            Some(if entry.windows_attributes & 0x01 != 0 {
                0o444
            } else {
                0o644
            })
        } else {
            None
        };
        push_entry(
            &mut entries,
            &mut warnings,
            RawEntry {
                raw_name: &entry.name,
                is_dir,
                is_symlink: false,
                is_hardlink: false,
                size: entry.size,
                compressed_size: Some(entry.compressed_size),
                modified_ms,
                encrypted,
                unix_mode,
                link_target: None,
                kind_label_override: None,
            },
        );
    }
    let mut by_path = HashMap::with_capacity(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        by_path.entry(entry.path.clone()).or_insert(index);
    }
    Ok(ArchiveIndex {
        format: ArchiveFormat::SevenZip,
        file_path: path.to_path_buf(),
        entries,
        by_path,
        total_uncompressed,
        encrypted_any,
        encrypted_headers: false,
        warnings,
        single_name: None,
    })
}

fn tar_reader<'a>(path: &'a Path, gzip: bool) -> Result<Box<dyn Read + 'a>, KestrelError> {
    let file = File::open(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    if gzip {
        Ok(Box::new(flate2::read::GzDecoder::new(BufReader::new(file))))
    } else {
        Ok(Box::new(BufReader::new(file)))
    }
}

fn build_tar_index(
    path: &Path,
    gzip: bool,
    max_entries: usize,
) -> Result<ArchiveIndex, KestrelError> {
    let reader = tar_reader(path, gzip)?;
    let mut archive = tar::Archive::new(reader);
    let entries_iter = archive.entries().map_err(|error| {
        KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "The TAR archive appears to be damaged.",
        )
        .with_detail(error.to_string())
        .with_location(path.display().to_string())
    })?;
    let mut entries = Vec::new();
    let mut warnings = Vec::new();
    let mut total_uncompressed = 0u64;
    let mut count = 0usize;
    for entry in entries_iter {
        let Ok(entry) = entry else {
            warnings.push("Skipped a damaged TAR header.".to_string());
            break;
        };
        count += 1;
        if count > max_entries {
            return Err(KestrelError::new(
                ErrorCode::ArchiveUnsafe,
                "The archive contains too many entries to open safely.",
            ));
        }
        let header = entry.header();
        let entry_type = header.entry_type();
        let is_dir = entry_type.is_dir();
        let is_symlink = entry_type.is_symlink();
        let is_hardlink = entry_type.is_hard_link();
        let size = header.size().unwrap_or(0);
        let mtime = header.mtime().ok().map(|secs| (secs as i64) * 1000);
        let unix_mode = header.mode().ok().map(|mode| mode & 0o777);
        let link_target = if is_symlink || is_hardlink {
            entry
                .link_name()
                .ok()
                .flatten()
                .map(|path| path.to_string_lossy().to_string())
        } else {
            None
        };
        let path_buf = match entry.path() {
            Ok(path) => path.to_path_buf(),
            Err(_) => {
                warnings.push("Skipped a TAR entry with a non-decodable name.".to_string());
                continue;
            }
        };
        let raw_name = path_buf.to_string_lossy().to_string();
        if !is_dir {
            total_uncompressed = total_uncompressed.saturating_add(size);
        }
        push_entry(
            &mut entries,
            &mut warnings,
            RawEntry {
                raw_name: &raw_name,
                is_dir,
                is_symlink,
                is_hardlink,
                size,
                compressed_size: None,
                modified_ms: mtime,
                encrypted: false,
                unix_mode,
                link_target,
                kind_label_override: None,
            },
        );
    }
    if entries.is_empty() && count == 0 {
        return Err(KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "The TAR archive has no readable entries.",
        )
        .with_location(path.display().to_string()));
    }
    let mut by_path = HashMap::with_capacity(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        by_path.entry(entry.path.clone()).or_insert(index);
    }
    Ok(ArchiveIndex {
        format: if gzip {
            ArchiveFormat::TarGz
        } else {
            ArchiveFormat::Tar
        },
        file_path: path.to_path_buf(),
        entries,
        by_path,
        total_uncompressed,
        encrypted_any: false,
        encrypted_headers: false,
        warnings,
        single_name: None,
    })
}

fn build_gz_index(path: &Path) -> Result<ArchiveIndex, KestrelError> {
    let meta = std::fs::metadata(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let lower = file_name.to_ascii_lowercase();
    let single_name = if lower.ends_with(".gz") && file_name.len() > 3 {
        file_name[..file_name.len() - 3].to_string()
    } else {
        format!("{file_name}.out")
    };
    let mut file = File::open(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    // GZip ISIZE is the uncompressed size modulo 2^32 (last 4 bytes).
    let mut isize_bytes = [0u8; 4];
    let size = if meta.len() >= 18 {
        file.seek(SeekFrom::End(-4))
            .ok()
            .and_then(|_| file.read_exact(&mut isize_bytes).ok())
            .map(|_| u32::from_le_bytes(isize_bytes) as u64)
            .unwrap_or(0)
    } else {
        0
    };
    // Verify gzip magic; truncated files fail here.
    let mut head = [0u8; 2];
    let mut probe = File::open(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    if probe.read_exact(&mut head).is_err() || head != [0x1f, 0x8b] {
        return Err(KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "The GZip file appears to be damaged.",
        )
        .with_location(path.display().to_string()));
    }
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64);
    let mut warnings = Vec::new();
    let mut entries = Vec::new();
    push_entry(
        &mut entries,
        &mut warnings,
        RawEntry {
            raw_name: &single_name,
            is_dir: false,
            is_symlink: false,
            is_hardlink: false,
            size,
            compressed_size: Some(meta.len()),
            modified_ms,
            encrypted: false,
            unix_mode: Some(0o644),
            link_target: None,
            kind_label_override: None,
        },
    );
    let mut by_path = HashMap::new();
    if let Some(entry) = entries.first() {
        by_path.insert(entry.path.clone(), 0);
    }
    Ok(ArchiveIndex {
        format: ArchiveFormat::Gz,
        file_path: path.to_path_buf(),
        entries,
        by_path,
        total_uncompressed: size,
        encrypted_any: false,
        encrypted_headers: false,
        warnings,
        single_name: Some(single_name),
    })
}

// ---------------------------------------------------------------------------
// Optional external 7-Zip adapter (RAR read-only)
// ---------------------------------------------------------------------------

pub fn find_7zip() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("KESTREL_7ZIP") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        candidates.push(PathBuf::from(r"C:\Program Files\7-Zip\7z.exe"));
        candidates.push(PathBuf::from(r"C:\Program Files (x86)\7-Zip\7z.exe"));
        candidates.push(PathBuf::from(r"C:\Program Files\7-Zip\7zz.exe"));
    }
    #[cfg(not(windows))]
    {
        for path in [
            "/usr/bin/7z",
            "/usr/bin/7zz",
            "/usr/bin/7za",
            "/usr/local/bin/7z",
            "/usr/local/bin/7zz",
            "/snap/bin/7zz",
        ] {
            candidates.push(PathBuf::from(path));
        }
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let names: &[&str] = if cfg!(windows) {
        &["7z.exe", "7zz.exe", "7za.exe"]
    } else {
        &["7z", "7zz", "7za"]
    };
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn run_7zip_list(
    exe: &Path,
    archive: &Path,
    password: Option<&str>,
) -> Result<String, KestrelError> {
    let mut command = Command::new(exe);
    command.arg("l").arg("-slt").arg("-sccUTF-8").arg("-y");
    // 7-Zip only accepts passwords as an argv switch (`-p...`); the cache
    // above zeroizes stored copies and error details never echo process output.
    if let Some(password) = password.filter(|value| !value.is_empty()) {
        command.arg(format!("-p{password}"));
    } else {
        command.arg("-p-");
    }
    command
        .arg("--")
        .arg(archive)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let output = command
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(exe)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let lower = stderr.to_ascii_lowercase();
        if lower.contains("wrong password") || lower.contains("can not open encrypted") {
            return Err(KestrelError::new(
                ErrorCode::ArchiveEncrypted,
                "The archive password is incorrect.",
            )
            .with_detail("wrong-password"));
        }
        return Err(KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "7-Zip could not read this archive.",
        )
        .with_detail("7zip-list-failed")
        .with_location(archive.display().to_string()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn parse_7zip_slt(text: &str) -> Vec<HashMap<String, String>> {
    let mut blocks = Vec::new();
    let mut current: HashMap<String, String> = HashMap::new();
    let mut started = false;
    for raw_line in text.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.starts_with("----------") {
            started = true;
            if !current.is_empty() {
                blocks.push(std::mem::take(&mut current));
            }
            continue;
        }
        if !started {
            continue;
        }
        if line.trim().is_empty() {
            if !current.is_empty() {
                blocks.push(std::mem::take(&mut current));
            }
            continue;
        }
        if let Some((key, value)) = line.split_once(" = ") {
            current.insert(key.trim().to_string(), value.trim().to_string());
        }
    }
    if !current.is_empty() {
        blocks.push(current);
    }
    blocks
}

fn parse_7zip_time(value: &str) -> Option<i64> {
    // `YYYY-MM-DD HH:MM:SS`
    let (date, time) = value.split_once(' ')?;
    let mut date_parts = date.split('-');
    let year: i64 = date_parts.next()?.parse().ok()?;
    let month: i64 = date_parts.next()?.parse().ok()?;
    let day: i64 = date_parts.next()?.parse().ok()?;
    let mut time_parts = time.split(':');
    let hour: i64 = time_parts.next()?.parse().ok()?;
    let minute: i64 = time_parts.next()?.parse().ok()?;
    let second: i64 = time_parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    civil_to_unix_ms(year, month, day, hour, minute, second)
}

fn build_rar_index(
    path: &Path,
    password: Option<&str>,
    max_entries: usize,
) -> Result<ArchiveIndex, KestrelError> {
    let Some(exe) = find_7zip() else {
        return Err(format_unsupported(ArchiveFormat::Rar).with_detail("install-7zip"));
    };
    let listing = run_7zip_list(&exe, path, password)?;
    let blocks = parse_7zip_slt(&listing);
    let mut entries = Vec::new();
    let mut warnings = Vec::new();
    let mut encrypted_any = false;
    let mut total_uncompressed = 0u64;
    for block in blocks {
        let Some(name) = block.get("Path") else {
            continue;
        };
        // Skip the archive summary block (entries always report `Folder = +/-`).
        let Some(folder_flag) = block.get("Folder") else {
            continue;
        };
        if entries.len() >= max_entries {
            return Err(KestrelError::new(
                ErrorCode::ArchiveUnsafe,
                "The archive contains too many entries to open safely.",
            ));
        }
        let is_dir = folder_flag == "+";
        let encrypted = block.get("Encrypted").map(|v| v == "+").unwrap_or(false);
        let is_symlink = block
            .get("Symbolic Link")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false);
        encrypted_any |= encrypted;
        let size = block
            .get("Size")
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        let compressed = block
            .get("Packed Size")
            .and_then(|value| value.parse::<u64>().ok());
        let modified = block
            .get("Modified")
            .and_then(|value| parse_7zip_time(value));
        let attributes = block.get("Attributes").cloned().unwrap_or_default();
        let unix_mode = if attributes.contains('D') || is_dir {
            Some(0o755)
        } else {
            Some(0o644)
        };
        let link_target = block
            .get("Symbolic Link")
            .cloned()
            .filter(|v| !v.is_empty());
        if !is_dir {
            total_uncompressed = total_uncompressed.saturating_add(size);
        }
        push_entry(
            &mut entries,
            &mut warnings,
            RawEntry {
                raw_name: name,
                is_dir,
                is_symlink,
                is_hardlink: false,
                size,
                compressed_size: compressed,
                modified_ms: modified,
                encrypted,
                unix_mode,
                link_target,
                kind_label_override: None,
            },
        );
    }
    let mut by_path = HashMap::with_capacity(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        by_path.entry(entry.path.clone()).or_insert(index);
    }
    Ok(ArchiveIndex {
        format: ArchiveFormat::Rar,
        file_path: path.to_path_buf(),
        entries,
        by_path,
        total_uncompressed,
        encrypted_any,
        encrypted_headers: false,
        warnings,
        single_name: None,
    })
}

// ---------------------------------------------------------------------------
// Entry streaming
// ---------------------------------------------------------------------------

fn zip_error(error: zip::result::ZipError, path: &Path) -> KestrelError {
    use zip::result::ZipError as Z;
    match error {
        Z::InvalidPassword => KestrelError::new(
            ErrorCode::ArchiveEncrypted,
            "This ZIP archive is encrypted.",
        )
        .with_detail("password-required")
        .with_location(path.display().to_string()),
        Z::UnsupportedArchive(message) => {
            KestrelError::unsupported(format!("Unsupported ZIP feature: {message}"))
                .with_location(path.display().to_string())
        }
        Z::Io(io) => KestrelError::from_io(&io, Some(path)),
        other => KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "The ZIP archive appears to be damaged.",
        )
        .with_detail(other.to_string())
        .with_location(path.display().to_string()),
    }
}

fn copy_limited(
    mut reader: impl Read,
    writer: &mut dyn Write,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<u64, KestrelError> {
    let mut buffer = vec![0u8; 128 * 1024];
    let mut total = 0u64;
    loop {
        checkpoint()?;
        let read = reader
            .read(&mut buffer)
            .map_err(|error| KestrelError::from_io(&error, None))?;
        if read == 0 {
            break;
        }
        total = total.saturating_add(read as u64);
        writer
            .write_all(&buffer[..read])
            .map_err(|error| KestrelError::from_io(&error, None))?;
        progress(read as u64);
    }
    writer
        .flush()
        .map_err(|error| KestrelError::from_io(&error, None))?;
    Ok(total)
}

fn encrypted_password(entry_path: &str) -> KestrelError {
    KestrelError::new(
        ErrorCode::ArchiveEncrypted,
        format!("'{entry_path}' is encrypted. Enter a password to continue."),
    )
    .with_detail("password-required")
}

/// Streams one archive entry to `writer`, reporting decompressed bytes and
/// checking pause/cancel through `checkpoint`.
pub fn extract_entry_stream(
    index: &ArchiveIndex,
    entry_path: &str,
    password: Option<&str>,
    writer: &mut dyn Write,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<u64, KestrelError> {
    let normalized = normalize_inner_dir(entry_path);
    let Some(entry) = index.entry(&normalized).cloned() else {
        return Err(KestrelError::not_found(
            "The archive entry could not be found.",
        ));
    };
    if entry.is_dir {
        return Ok(0);
    }
    let had_password = password.map(|value| !value.is_empty()).unwrap_or(false);
    match index.format {
        ArchiveFormat::Zip => {
            let file = File::open(&index.file_path)
                .map_err(|e| KestrelError::from_io(&e, Some(&index.file_path)))?;
            let mut archive =
                zip::ZipArchive::new(file).map_err(|e| zip_error(e, &index.file_path))?;
            let entry_index = archive.index_for_name(&normalized).or_else(|| {
                index.entries.iter().position(|candidate| {
                    candidate.path == normalized && candidate.name == entry.name
                })
            });
            // Duplicate/sanitized names may not match the raw archive name, so
            // scan entries by decoded sanitized path when needed.
            let entry_index = match entry_index {
                Some(found) => found,
                None => {
                    let mut found = None;
                    for i in 0..archive.len() {
                        if let Ok(raw) = archive.by_index_raw(i) {
                            let raw_name = decode_zip_name(&raw);
                            if sanitize_relative_path(&raw_name).0 == normalized {
                                found = Some(i);
                                break;
                            }
                        }
                    }
                    found.ok_or_else(|| {
                        KestrelError::not_found("The archive entry could not be found.")
                    })?
                }
            };
            let mut zip_file = if entry.encrypted {
                let Some(password) = password.filter(|value| !value.is_empty()) else {
                    return Err(encrypted_password(&entry.path));
                };
                match archive.by_index_decrypt(entry_index, password.as_bytes()) {
                    Ok(file) => file,
                    Err(zip::result::ZipError::InvalidPassword) => {
                        return Err(KestrelError::new(
                            ErrorCode::ArchiveEncrypted,
                            "The archive password is incorrect.",
                        )
                        .with_detail("wrong-password"))
                    }
                    Err(error) => return Err(zip_error(error, &index.file_path)),
                }
            } else {
                archive
                    .by_index(entry_index)
                    .map_err(|error| zip_error(error, &index.file_path))?
            };
            copy_limited(&mut zip_file, writer, progress, checkpoint)
        }
        ArchiveFormat::SevenZip => {
            let password_value = password.filter(|value| !value.is_empty());
            let mut reader = if let Some(password) = password_value {
                sevenz_rust2::ArchiveReader::open(
                    &index.file_path,
                    sevenz_rust2::Password::new(password),
                )
            } else {
                sevenz_rust2::ArchiveReader::open(&index.file_path, sevenz_rust2::Password::empty())
            }
            .map_err(|error| sevenz_error(error, &index.file_path, had_password))?;
            let mut result: Option<Result<u64, KestrelError>> = None;
            let mut captured_error: Option<KestrelError> = None;
            let entry_path_owned = normalized.clone();
            let iteration = reader.for_each_entries(|item, item_reader| {
                let item_path = sanitize_relative_path(&item.name).0;
                if item_path != entry_path_owned || item.is_directory {
                    return Ok(true);
                }
                let outcome = copy_limited(item_reader, writer, progress, checkpoint);
                if let Err(error) = &outcome {
                    captured_error = Some(error.clone());
                }
                result = Some(outcome);
                Ok(false)
            });
            if let Err(error) = iteration {
                if result.is_none() {
                    return Err(sevenz_error(error, &index.file_path, had_password));
                }
            }
            if let Some(error) = captured_error {
                return Err(error);
            }
            match result {
                Some(Ok(bytes)) => Ok(bytes),
                Some(Err(error)) => Err(error),
                None => Err(KestrelError::not_found(
                    "The archive entry could not be found.",
                )),
            }
        }
        ArchiveFormat::Tar | ArchiveFormat::TarGz => {
            let reader = tar_reader(&index.file_path, index.format == ArchiveFormat::TarGz)?;
            let mut archive = tar::Archive::new(reader);
            let entries = archive
                .entries()
                .map_err(|e| KestrelError::from_io(&e, Some(&index.file_path)))?;
            for item in entries {
                let mut item =
                    item.map_err(|e| KestrelError::from_io(&e, Some(&index.file_path)))?;
                let item_path = item
                    .path()
                    .map(|path| sanitize_relative_path(&path.to_string_lossy()).0)
                    .unwrap_or_default();
                if item_path != normalized {
                    continue;
                }
                if item.header().entry_type().is_symlink()
                    || item.header().entry_type().is_hard_link()
                {
                    // Symlink content is the target path stored in the header.
                    if let Some(target) = entry.link_target {
                        writer
                            .write_all(target.as_bytes())
                            .map_err(|e| KestrelError::from_io(&e, None))?;
                        progress(target.len() as u64);
                        return Ok(target.len() as u64);
                    }
                    return Ok(0);
                }
                return copy_limited(&mut item, writer, progress, checkpoint);
            }
            Err(KestrelError::not_found(
                "The archive entry could not be found.",
            ))
        }
        ArchiveFormat::Gz => {
            let file = File::open(&index.file_path)
                .map_err(|e| KestrelError::from_io(&e, Some(&index.file_path)))?;
            let mut decoder = flate2::read::GzDecoder::new(BufReader::new(file));
            copy_limited(&mut decoder, writer, progress, checkpoint).map_err(|error| {
                if error.code == ErrorCode::InvalidInput {
                    KestrelError::new(
                        ErrorCode::ArchiveCorrupt,
                        "The GZip file appears to be damaged.",
                    )
                    .with_detail(
                        error
                            .detail
                            .unwrap_or_else(|| "The GZip stream could not be decoded.".to_string()),
                    )
                } else {
                    error
                }
            })
        }
        ArchiveFormat::Rar => extract_rar_entry(
            &index.file_path,
            &normalized,
            password,
            entry.encrypted,
            writer,
            progress,
            checkpoint,
        ),
        ArchiveFormat::Unknown => Err(format_unsupported(ArchiveFormat::Unknown)),
    }
}

fn extract_rar_entry(
    archive: &Path,
    entry_path: &str,
    password: Option<&str>,
    encrypted: bool,
    writer: &mut dyn Write,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<u64, KestrelError> {
    if encrypted && password.map(|value| value.is_empty()).unwrap_or(true) {
        return Err(encrypted_password(entry_path));
    }
    let Some(exe) = find_7zip() else {
        return Err(format_unsupported(ArchiveFormat::Rar).with_detail("install-7zip"));
    };
    let mut command = Command::new(&exe);
    command
        .arg("x")
        .arg("-so")
        .arg("-y")
        .arg("-bd")
        .arg("-bsp0");
    if let Some(password) = password.filter(|value| !value.is_empty()) {
        command.arg(format!("-p{password}"));
    } else {
        command.arg("-p-");
    }
    command
        .arg("--")
        .arg(archive)
        .arg(entry_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| KestrelError::from_io(&error, Some(&exe)))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| KestrelError::internal("7-Zip stdout was unavailable."))?;
    let copy_result = copy_limited(stdout, writer, progress, checkpoint);
    if let Err(error) = copy_result {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let output = child
        .wait_with_output()
        .map_err(|error| KestrelError::from_io(&error, Some(&exe)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
        if stderr.contains("wrong password") || stderr.contains("encrypted") {
            return Err(KestrelError::new(
                ErrorCode::ArchiveEncrypted,
                "The archive password is incorrect.",
            )
            .with_detail("wrong-password"));
        }
        return Err(KestrelError::new(
            ErrorCode::ArchiveCorrupt,
            "7-Zip could not extract this entry.",
        )
        .with_detail("7zip-extract-failed"));
    }
    Ok(0)
}

/// Convenience helper used by tests and small internal extractions.
pub fn read_entry_bytes(
    index: &ArchiveIndex,
    entry_path: &str,
    password: Option<&str>,
    max_bytes: u64,
) -> Result<Vec<u8>, KestrelError> {
    struct LimitedWriter {
        bytes: Vec<u8>,
        limit: u64,
    }
    impl Write for LimitedWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if self.bytes.len() as u64 + buf.len() as u64 > self.limit {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "entry exceeds in-memory limit",
                ));
            }
            self.bytes.extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut writer = LimitedWriter {
        bytes: Vec::new(),
        limit: max_bytes,
    };
    extract_entry_stream(
        index,
        entry_path,
        password,
        &mut writer,
        &mut |_| {},
        &|| Ok(()),
    )?;
    Ok(writer.bytes)
}

/// Returns the target path of a symlink entry (reading ZIP symlink content lazily).
pub fn symlink_target(
    index: &ArchiveIndex,
    entry: &ArchiveEntryInfo,
    password: Option<&str>,
) -> Result<String, KestrelError> {
    if let Some(target) = &entry.link_target {
        return Ok(target.clone());
    }
    if entry.is_symlink && entry.size <= 4096 {
        let bytes = read_entry_bytes(index, &entry.path, password, 4096)?;
        return Ok(String::from_utf8_lossy(&bytes).to_string());
    }
    Ok(String::new())
}

/// Guards against archives where many unsafe names collapse onto the same
/// sanitized path; extraction uses this set to avoid silently overwriting.
pub fn duplicate_sanitized_paths(index: &ArchiveIndex) -> HashSet<String> {
    let mut seen = HashSet::new();
    let mut duplicates = HashSet::new();
    for entry in &index.entries {
        if !seen.insert(entry.path.clone()) {
            duplicates.insert(entry.path.clone());
        }
    }
    duplicates
}
