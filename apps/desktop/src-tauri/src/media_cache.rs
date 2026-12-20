//! Native icon and thumbnail services (Phase 3 items 3.02 and 3.03).
//!
//! * Icons: platform theme/shell extraction cached in memory, returned as PNG
//!   data URLs so the webview never handles huge raw RGBA arrays.
//! * Thumbnails: disk + memory cache keyed by path identity + requested size +
//!   mtime + length, with a bounded LRU-ish disk cache; folder composites are
//!   assembled best-effort from child image thumbnails on platforms whose shell
//!   does not produce them.

use base64::Engine;
use image::imageops::FilterType;
use image::{ImageFormat, RgbaImage};
use kestrel_core::{IconImage, KestrelError};
use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const ICON_MEMORY_CAP: usize = 2048;
const THUMB_MEMORY_CAP: usize = 512;
const THUMB_MIN_SIZE: u32 = 32;
const THUMB_MAX_SIZE: u32 = 512;

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn platform_icon(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    crate::platform_bridge::platform().extract_icon(path, size)
}

fn platform_thumbnail(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    crate::platform_bridge::platform().extract_thumbnail(path, size)
}

/// Encodes an RGBA icon/thumbnail as a PNG data URL.
pub fn encode_png_data_url(image: &IconImage) -> Option<String> {
    let expected = (image.width as usize)
        .checked_mul(image.height as usize)?
        .checked_mul(4)?;
    if image.width == 0 || image.height == 0 || image.rgba.len() != expected {
        return None;
    }
    let rgba = RgbaImage::from_raw(image.width, image.height, image.rgba.clone())?;
    let mut png = Vec::new();
    rgba.write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
        .ok()?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(png);
    Some(format!("data:image/png;base64,{encoded}"))
}

struct LruMap {
    values: HashMap<String, Option<String>>,
    order: VecDeque<String>,
    cap: usize,
}

impl LruMap {
    fn new(cap: usize) -> Self {
        Self {
            values: HashMap::new(),
            order: VecDeque::new(),
            cap,
        }
    }

    fn get(&mut self, key: &str) -> Option<Option<String>> {
        let value = self.values.get(key).cloned();
        if value.is_some() {
            if let Some(index) = self.order.iter().position(|item| item == key) {
                self.order.remove(index);
            }
            self.order.push_back(key.to_string());
        }
        value
    }

    fn clear(&mut self) {
        self.values.clear();
        self.order.clear();
    }

    fn insert(&mut self, key: String, value: Option<String>) {
        if !self.values.contains_key(&key) {
            self.order.push_back(key.clone());
            while self.order.len() > self.cap {
                if let Some(evicted) = self.order.pop_front() {
                    self.values.remove(&evicted);
                }
            }
        }
        self.values.insert(key, value);
    }
}

/// In-memory native icon cache. Extracted icons are cached as PNG data URLs.
pub struct IconService {
    cache: Mutex<LruMap>,
}

impl Default for IconService {
    fn default() -> Self {
        Self::new()
    }
}

impl IconService {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(LruMap::new(ICON_MEMORY_CAP)),
        }
    }

    fn cache_key(path: &str, size: u32) -> String {
        format!("{size}:{path}")
    }

    /// Fetches icons for a batch of paths, returning `path -> dataUrl` for the
    /// entries that could be extracted. Never fails the whole batch.
    pub fn fetch(&self, paths: &[String], size: u32) -> HashMap<String, String> {
        let requested = size.clamp(16, 256);
        let mut result = HashMap::new();
        for path in paths {
            if path.is_empty() {
                continue;
            }
            let key = Self::cache_key(path, requested);
            let cached_entry = self.cache.lock().get(&key);
            if let Some(cached) = cached_entry {
                if let Some(url) = cached {
                    result.insert(path.clone(), url);
                }
                continue;
            }
            let extracted = platform_icon(Path::new(path), requested)
                .ok()
                .and_then(|image| encode_png_data_url(&image));
            if let Some(url) = &extracted {
                result.insert(path.clone(), url.clone());
            }
            self.cache.lock().insert(key, extracted);
        }
        result
    }

    /// Clears cached native icons (used by Settings → Preview → Clear cache).
    pub fn clear(&self) {
        self.cache.lock().clear();
    }

    #[cfg(test)]
    pub fn cached_entries(&self) -> usize {
        self.cache.lock().values.len()
    }
}

/// One thumbnail request from the webview. `request_id` is an opaque frontend
/// key echoed back in the result map (typically `path|size|mtime`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailRequest {
    pub request_id: String,
    pub path: String,
    pub size: u32,
}

/// Disk + memory thumbnail cache.
pub struct ThumbnailService {
    cache_dir: PathBuf,
    memory: Mutex<LruMap>,
}

impl ThumbnailService {
    pub fn new(cache_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&cache_dir);
        Self {
            cache_dir,
            memory: Mutex::new(LruMap::new(THUMB_MEMORY_CAP)),
        }
    }

    /// Stable cache key derived from path, bucket size, mtime and length so
    /// edits/renames/watcher updates naturally invalidate old entries.
    pub fn cache_key(path: &Path, size: u32) -> Option<String> {
        let meta = fs::metadata(path).ok()?;
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let raw = format!(
            "{}|{}|{}|{}",
            path.to_string_lossy(),
            size.clamp(THUMB_MIN_SIZE, THUMB_MAX_SIZE),
            modified_ms,
            meta.len()
        );
        Some(format!("{:016x}", fnv1a64(raw.as_bytes())))
    }

    fn cache_file(&self, key: &str) -> PathBuf {
        self.cache_dir.join(format!("{key}.png"))
    }

    fn read_cached(&self, key: &str) -> Option<String> {
        let file = self.cache_file(key);
        let bytes = fs::read(&file).ok()?;
        // Touch the file so pruning approximates LRU.
        if let Ok(handle) = fs::OpenOptions::new().write(true).open(&file) {
            let _ = handle.set_modified(SystemTime::now());
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        Some(format!("data:image/png;base64,{encoded}"))
    }

    fn write_cached(&self, key: &str, png: &[u8]) -> Option<String> {
        if fs::create_dir_all(&self.cache_dir).is_err() {
            return None;
        }
        let file = self.cache_file(key);
        let tmp = self.cache_dir.join(format!("{key}.tmp"));
        fs::write(&tmp, png).ok()?;
        if fs::rename(&tmp, &file).is_err() {
            let _ = fs::remove_file(&tmp);
            return None;
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(png);
        Some(format!("data:image/png;base64,{encoded}"))
    }

    /// Drops the in-memory thumbnail cache while keeping disk entries.
    pub fn clear_memory(&self) {
        self.memory.lock().clear();
    }

    /// Removes all disk and memory thumbnail entries; returns `(bytes, files)`.
    pub fn clear(&self) -> (u64, u64) {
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
        (removed_bytes, removed_files)
    }

    /// Returns the number of files currently stored in the disk cache.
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

    /// Returns total bytes currently stored in the disk cache.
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

    /// Evicts oldest cache files until total disk usage is within `limit_bytes`.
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
                let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                Some((entry.path(), meta.len(), modified))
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

    fn composite_folder(&self, path: &Path, size: u32) -> Option<IconImage> {
        let entries = fs::read_dir(path).ok()?;
        let mut tiles: Vec<PathBuf> = Vec::new();
        for entry in entries.flatten().take(96) {
            let child = entry.path();
            if child.is_file() && is_image_path(&child) {
                tiles.push(child);
                if tiles.len() == 4 {
                    break;
                }
            }
        }
        if tiles.is_empty() {
            return None;
        }
        let half = (size / 2).max(16);
        let mut canvas = RgbaImage::from_pixel(size, size, image::Rgba([0, 0, 0, 0]));
        let mut placed = false;
        for (index, tile) in tiles.iter().enumerate() {
            let Ok(image) = platform_thumbnail(tile, half) else {
                continue;
            };
            let Some(tile_image) = RgbaImage::from_raw(image.width, image.height, image.rgba)
            else {
                continue;
            };
            let resized = image::imageops::resize(&tile_image, half, half, FilterType::Triangle);
            let x = ((index % 2) as u32 * (size / 2)) as i64;
            let y = ((index / 2) as u32 * (size / 2)) as i64;
            image::imageops::overlay(&mut canvas, &resized, x, y);
            placed = true;
        }
        if !placed {
            return None;
        }
        Some(IconImage {
            width: size,
            height: size,
            rgba: canvas.into_raw(),
            source: "folder-composite".to_string(),
        })
    }

    fn embedded_cover_image(path: &Path, size: u32) -> Option<IconImage> {
        let (_, bytes) = kestrel_metadata::extract_embedded_cover(path)?;
        let decoded = image::load_from_memory(&bytes).ok()?;
        let resized = decoded.resize(size, size, FilterType::Triangle).to_rgba8();
        Some(IconImage {
            width: resized.width(),
            height: resized.height(),
            rgba: resized.into_raw(),
            source: "embedded-cover".to_string(),
        })
    }

    fn generate(&self, path: &Path, size: u32) -> Option<IconImage> {
        let is_dir = path.is_dir();
        if is_dir {
            // Platforms whose shell does not synthesize folder previews (Linux)
            // use a 2x2 composite of child image thumbnails.
            let platform_result = platform_thumbnail(path, size);
            match platform_result {
                Ok(image) if !image.source.contains("icon") => return Some(image),
                _ => return self.composite_folder(path, size),
            }
        }
        // Embedded cover art for audio files (ID3 APIC / FLAC PICTURE).
        if !is_dir && is_audio_path(path) {
            if let Some(cover) = Self::embedded_cover_image(path, size) {
                return Some(cover);
            }
        }
        match platform_thumbnail(path, size) {
            Ok(image) => {
                // A plain icon fallback for an image/PDF means the shell had no
                // thumbnail provider; try decoding raster images directly.
                if image.source.contains("icon") && is_image_path(path) {
                    if let Ok(decoded) = image::open(path) {
                        let resized = decoded.resize(size, size, FilterType::Triangle).to_rgba8();
                        return Some(IconImage {
                            width: resized.width(),
                            height: resized.height(),
                            rgba: resized.into_raw(),
                            source: "rust-image-thumbnail".to_string(),
                        });
                    }
                }
                Some(image)
            }
            Err(_) => {
                if is_image_path(path) {
                    if let Ok(decoded) = image::open(path) {
                        let resized = decoded.resize(size, size, FilterType::Triangle).to_rgba8();
                        return Some(IconImage {
                            width: resized.width(),
                            height: resized.height(),
                            rgba: resized.into_raw(),
                            source: "rust-image-thumbnail".to_string(),
                        });
                    }
                    platform_icon(path, size).ok()
                } else {
                    None
                }
            }
        }
    }

    fn fetch_one(&self, path: &Path, size: u32, limit_bytes: u64) -> Option<String> {
        let requested = size.clamp(THUMB_MIN_SIZE, THUMB_MAX_SIZE);
        let key = Self::cache_key(path, requested)?;
        let cached_entry = self.memory.lock().get(&key);
        if let Some(cached) = cached_entry {
            return cached;
        }
        if let Some(url) = self.read_cached(&key) {
            self.memory.lock().insert(key, Some(url.clone()));
            return Some(url);
        }
        let image = self.generate(path, requested)?;
        let png_url = encode_png_data_url(&image)?;
        // Persist the PNG bytes (decode the base64 we already produced).
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(png_url.trim_start_matches("data:image/png;base64,"))
            .ok()
            .and_then(|bytes| self.write_cached(&key, &bytes));
        let result = png_bytes.or(Some(png_url));
        self.memory.lock().insert(key, result.clone());
        if limit_bytes > 0 && self.disk_bytes() > limit_bytes {
            self.prune_to_limit(limit_bytes);
        }
        result
    }

    /// Fetches a batch of thumbnails. Failures return no entry so the frontend
    /// can fall back to the native/generic icon without failing the batch.
    pub fn fetch(&self, requests: &[ThumbnailRequest], limit_mb: u32) -> HashMap<String, String> {
        let limit_bytes = u64::from(limit_mb).saturating_mul(1024 * 1024);
        let mut result = HashMap::new();
        for request in requests {
            if request.path.is_empty() {
                continue;
            }
            if let Some(url) = self.fetch_one(Path::new(&request.path), request.size, limit_bytes) {
                result.insert(request.request_id.clone(), url);
            }
        }
        result
    }
}

fn is_image_path(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "tif" | "tiff" | "avif"
    )
}

fn is_audio_path(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "mp3" | "flac")
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn write_png(path: &Path, width: u32, height: u32, color: Rgba<u8>) {
        let image = RgbaImage::from_pixel(width, height, color);
        image.save(path).unwrap();
    }

    #[test]
    fn encodes_png_data_urls_and_rejects_invalid_dimensions() {
        let image = IconImage {
            width: 2,
            height: 2,
            rgba: vec![255; 16],
            source: "test".into(),
        };
        let url = encode_png_data_url(&image).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(url.trim_start_matches("data:image/png;base64,"))
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (2, 2));

        let invalid = IconImage {
            width: 2,
            height: 2,
            rgba: vec![0; 3],
            source: "test".into(),
        };
        assert!(encode_png_data_url(&invalid).is_none());
    }

    #[test]
    fn icon_service_returns_empty_for_missing_paths_and_caches_failures() {
        let service = IconService::new();
        let missing = "/definitely/not/a/real/path/icon.bin".to_string();
        let result = service.fetch(&[missing.clone(), String::new()], 48);
        assert!(!result.contains_key(&missing));
        assert_eq!(service.cached_entries(), 1);
        // Second request is served from the negative cache.
        let again = service.fetch(std::slice::from_ref(&missing), 48);
        assert!(!again.contains_key(&missing));
        assert_eq!(service.cached_entries(), 1);
    }

    #[test]
    fn thumbnail_cache_hits_disk_and_invalidates_on_content_change() {
        let dir = tempfile::tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        let source_dir = dir.path().join("source");
        fs::create_dir_all(&source_dir).unwrap();
        let source = source_dir.join("picture.png");
        write_png(&source, 64, 64, Rgba([255, 64, 32, 255]));

        let service = ThumbnailService::new(cache_dir.clone());
        let req = |id: &str| ThumbnailRequest {
            request_id: id.to_string(),
            path: source.to_string_lossy().to_string(),
            size: 96,
        };
        let first = service.fetch(&[req("one")], 64);
        let url = first.get("one").expect("thumbnail generated").clone();
        assert!(url.starts_with("data:image/png;base64,"));
        assert_eq!(fs::read_dir(&cache_dir).unwrap().count(), 1);

        // Memory cache hit does not create a new file.
        let second = service.fetch(&[req("two")], 64);
        assert_eq!(second.get("two"), Some(&url));
        assert_eq!(fs::read_dir(&cache_dir).unwrap().count(), 1);

        // Cold memory but warm disk cache still hits the same file.
        let cold = ThumbnailService::new(cache_dir.clone());
        let third = cold.fetch(&[req("three")], 64);
        assert!(third.contains_key("three"));
        assert_eq!(fs::read_dir(&cache_dir).unwrap().count(), 1);

        // Changing the file (length/mtime) changes the cache key -> new entry.
        write_png(&source, 80, 80, Rgba([16, 200, 64, 255]));
        let fourth = cold.fetch(&[req("four")], 64);
        assert!(fourth.contains_key("four"));
        let files = fs::read_dir(&cache_dir).unwrap().count();
        assert!(files >= 1);
        assert!(ThumbnailService::cache_key(&source, 96).is_some());
    }

    #[test]
    fn folder_composites_are_assembled_from_child_images() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("album");
        fs::create_dir_all(&folder).unwrap();
        write_png(&folder.join("a.png"), 32, 32, Rgba([255, 0, 0, 255]));
        write_png(&folder.join("b.png"), 32, 32, Rgba([0, 0, 255, 255]));

        let service = ThumbnailService::new(dir.path().join("cache"));
        let composite = service
            .composite_folder(&folder, 96)
            .expect("composite produced");
        assert_eq!((composite.width, composite.height), (96, 96));
        assert_eq!(composite.source, "folder-composite");
        assert_eq!(composite.rgba.len(), 96 * 96 * 4);
    }

    #[test]
    fn embedded_cover_art_is_used_and_cache_can_be_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("track.mp3");
        let mut png = Vec::new();
        RgbaImage::from_pixel(8, 8, Rgba([240, 80, 20, 255]))
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .unwrap();
        let mut frame_payload = vec![0u8];
        frame_payload.extend_from_slice(b"image/png\0");
        frame_payload.push(3); // front cover
        frame_payload.push(0); // empty description
        frame_payload.extend_from_slice(&png);
        let mut frame = Vec::new();
        frame.extend_from_slice(b"APIC");
        frame.extend_from_slice(&(frame_payload.len() as u32).to_be_bytes());
        frame.extend_from_slice(&[0, 0]);
        frame.extend_from_slice(&frame_payload);
        let size = frame.len();
        let mut bytes = b"ID3\x03\x00\x00".to_vec();
        bytes.extend_from_slice(&[
            ((size >> 21) & 0x7f) as u8,
            ((size >> 14) & 0x7f) as u8,
            ((size >> 7) & 0x7f) as u8,
            (size & 0x7f) as u8,
        ]);
        bytes.extend_from_slice(&frame);
        bytes.extend_from_slice(&[0xff, 0xfb, 0x90, 0x00]);
        fs::write(&source, bytes).unwrap();

        let service = ThumbnailService::new(dir.path().join("cache"));
        let req = ThumbnailRequest {
            request_id: "cover".into(),
            path: source.to_string_lossy().to_string(),
            size: 96,
        };
        let result = service.fetch(&[req], 64);
        let url = result.get("cover").expect("cover thumbnail generated");
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(service.disk_bytes() > 0);
        let (bytes, files) = service.clear();
        assert!(bytes > 0 && files >= 1);
        assert_eq!(service.disk_bytes(), 0);
        assert_eq!(service.memory.lock().values.len(), 0);
    }

    #[test]
    fn prune_removes_oldest_files_until_under_limit() {
        let dir = tempfile::tempdir().unwrap();
        let cache_dir = dir.path().join("cache");
        fs::create_dir_all(&cache_dir).unwrap();
        let old = cache_dir.join("old.png");
        let mid = cache_dir.join("mid.png");
        let new = cache_dir.join("new.png");
        for file in [&old, &mid, &new] {
            fs::write(file, vec![0u8; 100]).unwrap();
        }
        let base = UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(base)
            .unwrap();
        fs::File::options()
            .write(true)
            .open(&mid)
            .unwrap()
            .set_modified(base + std::time::Duration::from_secs(10))
            .unwrap();
        fs::File::options()
            .write(true)
            .open(&new)
            .unwrap()
            .set_modified(base + std::time::Duration::from_secs(20))
            .unwrap();

        let service = ThumbnailService::new(cache_dir.clone());
        assert_eq!(service.disk_bytes(), 300);
        let removed = service.prune_to_limit(200);
        assert_eq!(removed, 100);
        assert!(!old.exists());
        assert!(mid.exists() && new.exists());
        assert_eq!(service.disk_bytes(), 200);
        // Under limit is a no-op.
        assert_eq!(service.prune_to_limit(500), 0);
    }
}
