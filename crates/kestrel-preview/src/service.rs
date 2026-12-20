//! Preview orchestration service (item 7.01): handler registry invocation,
//! LRU memory cache, content-addressed disk cache keyed by path identity +
//! mtime + length + options, bounded pruning, cache management and quick image
//! actions with undo.

use crate::error::PreviewError;
use crate::handlers::build_document;
use crate::rotate::{rotate_image_file, undo_rotate};
use crate::types::{
    PreviewCacheClearResult, PreviewCacheInfo, PreviewDocument, PreviewOptions, PreviewStatus,
    RotateDirection, RotateImageResult, RotateMode, RotateUndoResult,
};
use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MEMORY_CAP_BYTES: usize = 32 * 1024 * 1024;
const MAX_DISK_ENTRY_BYTES: usize = 8 * 1024 * 1024;
const DEFAULT_DISK_LIMIT_BYTES: u64 = 128 * 1024 * 1024;

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn approximate_size(doc: &PreviewDocument) -> usize {
    serde_json::to_vec(doc)
        .map(|bytes| bytes.len())
        .unwrap_or(1024)
}

struct MemoryCache {
    entries: HashMap<String, (PreviewDocument, usize)>,
    order: VecDeque<String>,
    bytes: usize,
    cap_bytes: usize,
}

impl MemoryCache {
    fn new(cap_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            cap_bytes: cap_bytes.max(1024),
        }
    }

    fn touch(&mut self, key: &str) {
        if let Some(index) = self.order.iter().position(|item| item == key) {
            self.order.remove(index);
        }
        self.order.push_back(key.to_string());
    }

    fn get(&mut self, key: &str) -> Option<PreviewDocument> {
        let doc = self.entries.get(key).map(|(doc, _)| doc.clone());
        if doc.is_some() {
            self.touch(key);
        }
        doc
    }

    fn insert(&mut self, key: String, doc: PreviewDocument, size: usize) {
        if size > self.cap_bytes {
            return;
        }
        if let Some((_, old_size)) = self.entries.remove(&key) {
            self.bytes = self.bytes.saturating_sub(old_size);
            if let Some(index) = self.order.iter().position(|item| item == &key) {
                self.order.remove(index);
            }
        }
        while self.bytes + size > self.cap_bytes {
            let Some(evicted) = self.order.pop_front() else {
                break;
            };
            if let Some((_, old_size)) = self.entries.remove(&evicted) {
                self.bytes = self.bytes.saturating_sub(old_size);
            }
        }
        self.entries.insert(key.clone(), (doc, size));
        self.order.push_back(key);
        self.bytes += size;
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.bytes = 0;
    }

    fn remove(&mut self, key: &str) {
        if let Some((_, size)) = self.entries.remove(key) {
            self.bytes = self.bytes.saturating_sub(size);
            if let Some(index) = self.order.iter().position(|item| item == key) {
                self.order.remove(index);
            }
        }
    }
}

pub struct PreviewService {
    cache_dir: PathBuf,
    undo_dir: PathBuf,
    memory: Mutex<MemoryCache>,
    memory_cap_bytes: usize,
}

impl PreviewService {
    pub fn new(cache_dir: PathBuf, undo_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&cache_dir);
        let _ = fs::create_dir_all(&undo_dir);
        Self {
            cache_dir,
            undo_dir,
            memory: Mutex::new(MemoryCache::new(MEMORY_CAP_BYTES)),
            memory_cap_bytes: MEMORY_CAP_BYTES,
        }
    }

    #[cfg(test)]
    pub fn with_memory_cap(cache_dir: PathBuf, undo_dir: PathBuf, cap_bytes: usize) -> Self {
        let _ = fs::create_dir_all(&cache_dir);
        let _ = fs::create_dir_all(&undo_dir);
        Self {
            cache_dir,
            undo_dir,
            memory: Mutex::new(MemoryCache::new(cap_bytes)),
            memory_cap_bytes: cap_bytes,
        }
    }

    fn cache_file(&self, key: &str) -> PathBuf {
        self.cache_dir.join(format!("{key}.json"))
    }

    /// Cache key derived from path, mtime, length and preview options so file
    /// modifications and option changes invalidate old entries naturally.
    pub fn cache_key(path: &Path, options: &PreviewOptions) -> String {
        let meta = fs::metadata(path).ok();
        let modified_ms = meta
            .as_ref()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let len = meta.as_ref().map(|meta| meta.len()).unwrap_or(0);
        let raw = format!(
            "{}|{}|{}|{}|{}|{}",
            path.to_string_lossy(),
            len,
            modified_ms,
            options.max_text_bytes,
            options.office_builtin_extraction,
            options.libreoffice_path.as_deref().unwrap_or("")
        );
        format!("{:016x}", fnv1a64(raw.as_bytes()))
    }

    fn read_disk(&self, key: &str) -> Option<PreviewDocument> {
        let file = self.cache_file(key);
        let bytes = fs::read(&file).ok()?;
        let mut doc: PreviewDocument = serde_json::from_slice(&bytes).ok()?;
        if let Ok(handle) = fs::OpenOptions::new().write(true).open(&file) {
            let _ = handle.set_modified(SystemTime::now());
        }
        doc.cache_hit = true;
        Some(doc)
    }

    fn write_disk(&self, key: &str, bytes: &[u8], disk_limit_bytes: u64) {
        if bytes.len() > MAX_DISK_ENTRY_BYTES {
            return;
        }
        if fs::create_dir_all(&self.cache_dir).is_err() {
            return;
        }
        let file = self.cache_file(key);
        let tmp = self.cache_dir.join(format!("{key}.tmp"));
        if fs::write(&tmp, bytes).is_err() {
            let _ = fs::remove_file(&tmp);
            return;
        }
        if fs::rename(&tmp, &file).is_err() {
            let _ = fs::remove_file(&tmp);
            return;
        }
        if disk_limit_bytes > 0 && self.disk_bytes() > disk_limit_bytes {
            self.prune_to_limit(disk_limit_bytes);
        }
    }

    pub fn disk_bytes(&self) -> u64 {
        let Ok(entries) = fs::read_dir(&self.cache_dir) else {
            return 0;
        };
        entries
            .flatten()
            .filter_map(|entry| entry.metadata().ok())
            .filter(|meta| meta.is_file())
            .map(|meta| meta.len())
            .sum()
    }

    pub fn disk_entries(&self) -> u64 {
        let Ok(entries) = fs::read_dir(&self.cache_dir) else {
            return 0;
        };
        entries
            .flatten()
            .filter_map(|entry| entry.metadata().ok())
            .filter(|meta| meta.is_file())
            .count() as u64
    }

    pub fn prune_to_limit(&self, limit_bytes: u64) -> u64 {
        let Ok(entries) = fs::read_dir(&self.cache_dir) else {
            return 0;
        };
        let mut files: Vec<(PathBuf, u64, SystemTime)> = entries
            .flatten()
            .filter_map(|entry| {
                let meta = entry.metadata().ok()?;
                if !meta.is_file() {
                    return None;
                }
                Some((
                    entry.path(),
                    meta.len(),
                    meta.modified().unwrap_or(UNIX_EPOCH),
                ))
            })
            .collect();
        let mut total: u64 = files.iter().map(|item| item.1).sum();
        if total <= limit_bytes {
            return 0;
        }
        files.sort_by_key(|item| item.2);
        let mut removed = 0u64;
        for (path, size, _) in files {
            if total <= limit_bytes {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(size);
                removed += size;
            }
        }
        removed
    }

    /// Builds or fetches a preview. Cancellation is checked before/after
    /// handler work so stale requests never populate the cache.
    pub fn preview(
        &self,
        path: &str,
        options: &PreviewOptions,
        cancel: &dyn Fn() -> bool,
        disk_limit_bytes: u64,
    ) -> PreviewDocument {
        let path_obj = Path::new(path);
        if cancel() {
            return PreviewDocument::new(PreviewStatus::Cancelled, "unknown", path, path)
                .message("Preview was cancelled.");
        }
        let key = Self::cache_key(path_obj, options);
        if let Some(mut cached) = self.memory.lock().get(&key) {
            cached.cache_hit = true;
            return cached;
        }
        if let Some(mut disk) = self.read_disk(&key) {
            let size = approximate_size(&disk);
            self.memory.lock().insert(key, disk.clone(), size);
            disk.cache_hit = true;
            return disk;
        }
        let mut doc = build_document(path_obj, options, cancel);
        if cancel() && doc.status == PreviewStatus::Ready {
            doc = PreviewDocument::new(PreviewStatus::Cancelled, doc.kind, path, &doc.name)
                .message("Preview was cancelled.");
        }
        if doc.status != PreviewStatus::Cancelled {
            let size = approximate_size(&doc);
            self.memory.lock().insert(key.clone(), doc.clone(), size);
            if let Ok(bytes) = serde_json::to_vec(&doc) {
                if bytes.len() <= MAX_DISK_ENTRY_BYTES {
                    self.write_disk(&key, &bytes, disk_limit_bytes);
                }
            }
        }
        doc
    }

    /// Removes cached entries for a path (used after in-place quick actions).
    pub fn invalidate_path(&self, path: &str) {
        let mut keys_to_remove = Vec::new();
        {
            let mut memory = self.memory.lock();
            for (key, (doc, _)) in memory.entries.iter() {
                if doc.path == path {
                    keys_to_remove.push(key.clone());
                }
            }
            for key in &keys_to_remove {
                memory.remove(key);
            }
        }
        if let Ok(entries) = fs::read_dir(&self.cache_dir) {
            for entry in entries.flatten() {
                let file_path = entry.path();
                if file_path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                    continue;
                }
                if let Ok(bytes) = fs::read(&file_path) {
                    if let Ok(doc) = serde_json::from_slice::<PreviewDocument>(&bytes) {
                        if doc.path == path {
                            let _ = fs::remove_file(&file_path);
                        }
                    }
                }
            }
        }
    }

    /// Drops only the in-memory preview cache (disk cache is untouched).
    pub fn clear_memory(&self) {
        self.memory.lock().clear();
    }

    pub fn clear_cache(&self) -> PreviewCacheClearResult {
        self.memory.lock().clear();
        let mut removed_bytes = 0u64;
        let mut removed_files = 0u64;
        if let Ok(entries) = fs::read_dir(&self.cache_dir) {
            for entry in entries.flatten() {
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if meta.is_file() && fs::remove_file(entry.path()).is_ok() {
                    removed_bytes = removed_bytes.saturating_add(meta.len());
                    removed_files += 1;
                }
            }
        }
        PreviewCacheClearResult {
            removed_bytes,
            removed_files,
        }
    }

    pub fn cache_info(&self, disk_limit_bytes: u64) -> PreviewCacheInfo {
        let memory = self.memory.lock();
        PreviewCacheInfo {
            preview_bytes: self.disk_bytes(),
            preview_entries: self.disk_entries(),
            memory_entries: memory.entries.len() as u64,
            memory_bytes: memory.bytes as u64,
            memory_cap_bytes: self.memory_cap_bytes as u64,
            disk_limit_bytes: if disk_limit_bytes == 0 {
                DEFAULT_DISK_LIMIT_BYTES
            } else {
                disk_limit_bytes
            },
        }
    }

    pub fn rotate_image(
        &self,
        path: &str,
        direction: RotateDirection,
        mode: RotateMode,
    ) -> Result<RotateImageResult, PreviewError> {
        let result = rotate_image_file(Path::new(path), direction, mode, &self.undo_dir)?;
        if mode == RotateMode::Overwrite {
            self.invalidate_path(path);
        }
        Ok(result)
    }

    pub fn undo_rotate(&self, undo_id: &str) -> Result<RotateUndoResult, PreviewError> {
        let result = undo_rotate(&self.undo_dir, undo_id)?;
        self.invalidate_path(&result.path);
        Ok(result)
    }
}
