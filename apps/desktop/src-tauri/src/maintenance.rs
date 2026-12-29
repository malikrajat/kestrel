//! Automatic application-level garbage collection / storage maintenance.
//!
//! Rust's ownership model reclaims memory deterministically, and the webview's
//! JavaScript engine collects its own heap, but long-lived desktop apps still
//! accumulate *resource* garbage outside the GC's reach: stale disk caches,
//! rotated logs, diagnostics exports, downloaded installers, expired undo
//! backups, SQLite WAL files and idle in-memory caches. This module runs a
//! periodic (and shutdown-time) sweep of those app-owned locations only.
//!
//! Safety rules:
//! * Only paths under Kestrel's own config/data/cache/log/updates/diagnostics
//!   directories are ever touched.
//! * User files and the Trash are never modified (Trash auto-purge stays in
//!   its own scheduled task and its own setting).
//! * All operations are best-effort; failures are ignored/logged and never
//!   block the UI.
//! * Set `KESTREL_DISABLE_AUTO_MAINTENANCE=1` to disable the periodic timer
//!   (tests and troubleshooting).

use crate::commands::AppState;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const LOG_RETENTION_DAYS: u64 = 14;
const LOG_KEEP_FILES: usize = 10;
const LOG_MAX_ERROR_BYTES: u64 = 2 * 1024 * 1024;
const DIAGNOSTICS_RETENTION_DAYS: u64 = 14;
const DIAGNOSTICS_KEEP_FILES: usize = 5;
const UPDATE_VERSION_KEEP: usize = 2;
const UPDATE_PART_MAX_AGE_SECS: u64 = 24 * 3600;
const CACHE_TMP_MAX_AGE_SECS: u64 = 3600;
const CONFIG_TMP_MAX_AGE_SECS: u64 = 24 * 3600;
const UNDO_MAX_AGE_SECS: u64 = 7 * 24 * 3600;
const UNDO_MAX_BYTES: u64 = 512 * 1024 * 1024;
const UNDO_MAX_ENTRIES: usize = 30;
const ARCHIVE_TEMP_MAX_AGE_SECS: u64 = 24 * 3600;
const METADATA_CACHE_RETENTION_DAYS: i64 = 30;
const METADATA_CACHE_MAX_ROWS: i64 = 20_000;
const POWER_UNDO_MAX_AGE_DAYS: i64 = 7;
pub(crate) const MAINTENANCE_INTERVAL_SECS: u64 = 30 * 60;
pub(crate) const MAINTENANCE_STARTUP_DELAY_SECS: u64 = 20;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceReport {
    pub files_removed: u64,
    pub bytes_reclaimed: u64,
    pub log_files_removed: u64,
    pub diagnostics_removed: u64,
    pub update_items_removed: u64,
    pub undo_records_removed: u64,
    pub archive_temp_removed: u64,
    pub metadata_rows_removed: u64,
    pub memory_caches_cleared: bool,
    pub duration_ms: u64,
}

impl MaintenanceReport {
    pub fn reclaimed_anything(&self) -> bool {
        self.files_removed > 0
            || self.bytes_reclaimed > 0
            || self.metadata_rows_removed > 0
            || self.memory_caches_cleared
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn file_age_secs(modified: SystemTime, now: SystemTime) -> u64 {
    now.duration_since(modified)
        .map(|age| age.as_secs())
        .unwrap_or(0)
}

fn tree_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| tree_size(&entry.path()))
        .sum()
}

/// Trims an append-only error log to its newest half when it exceeds the cap.
/// Returns the approximate number of bytes reclaimed.
fn trim_error_log(path: &Path, max_bytes: u64) -> u64 {
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    if !meta.is_file() || meta.len() <= max_bytes {
        return 0;
    }
    let keep = (max_bytes / 2) as usize;
    let Ok(mut file) = fs::File::open(path) else {
        return 0;
    };
    use std::io::{Read, Seek, SeekFrom};
    let start = meta.len().saturating_sub(keep as u64);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return 0;
    }
    let mut tail = Vec::with_capacity(keep);
    if file.read_to_end(&mut tail).is_err() || tail.is_empty() {
        return 0;
    }
    // Start on a clean line boundary so the retained tail is readable.
    if let Some(index) = tail.iter().position(|byte| *byte == b'\n') {
        if index + 1 < tail.len() {
            tail.drain(0..=index);
        }
    }
    let marker = b"... [older log entries removed by automatic cleanup] ...\n";
    let mut replacement = Vec::with_capacity(marker.len() + tail.len());
    replacement.extend_from_slice(marker);
    replacement.extend_from_slice(&tail);
    let temp = path.with_file_name(format!(
        ".{}.trim.tmp",
        path.file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "log".into())
    ));
    if fs::write(&temp, &replacement).is_err() {
        let _ = fs::remove_file(&temp);
        return 0;
    }
    let _ = kestrel_core::restrict_file_permissions(&temp);
    // Keep the same write path as logging.rs (write temp, replace in place).
    if fs::rename(&temp, path).is_err() {
        let _ = fs::remove_file(&temp);
        return 0;
    }
    meta.len().saturating_sub(replacement.len() as u64)
}

/// Removes old rotated daily logs (retention + count cap) and trims unbounded
/// `ui-errors.log` / `panic.log` files. Returns `(files_removed, bytes)`.
pub fn cleanup_logs(log_dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(log_dir) else {
        return (0, 0);
    };
    let now = SystemTime::now();
    let mut daily_logs: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    let mut removed_files = 0u64;
    let mut removed_bytes = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "ui-errors.log" || name == "panic.log" {
            removed_bytes =
                removed_bytes.saturating_add(trim_error_log(&path, LOG_MAX_ERROR_BYTES));
            continue;
        }
        // `.trim.tmp` leftovers from an interrupted trim.
        if name.starts_with('.') && name.ends_with(".trim.tmp") {
            let modified = meta.modified().unwrap_or(now);
            if file_age_secs(modified, now) >= CACHE_TMP_MAX_AGE_SECS
                && fs::remove_file(&path).is_ok()
            {
                removed_files += 1;
                removed_bytes = removed_bytes.saturating_add(meta.len());
            }
            continue;
        }
        if name.starts_with("kestrel.log") {
            daily_logs.push((path, meta.modified().unwrap_or(UNIX_EPOCH), meta.len()));
        }
    }
    daily_logs.sort_by_key(|(_, modified, _)| *modified);
    let cutoff = now.checked_sub(Duration::from_secs(LOG_RETENTION_DAYS * 86_400));
    let total = daily_logs.len();
    let keep_from_index = total.saturating_sub(LOG_KEEP_FILES);
    for (index, (path, modified, size)) in daily_logs.into_iter().enumerate() {
        // Always keep at least the newest (possibly active) log file.
        if index + 1 >= total {
            continue;
        }
        let expired = cutoff.map(|cutoff| modified < cutoff).unwrap_or(false);
        let over_count = index < keep_from_index;
        if (expired || over_count) && fs::remove_file(&path).is_ok() {
            removed_files += 1;
            removed_bytes = removed_bytes.saturating_add(size);
        }
    }
    (removed_files, removed_bytes)
}

/// Keeps only the newest diagnostics zips within the age/count limits.
pub fn cleanup_diagnostics(diagnostics_dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(diagnostics_dir) else {
        return (0, 0);
    };
    let now = SystemTime::now();
    let cutoff = now.checked_sub(Duration::from_secs(DIAGNOSTICS_RETENTION_DAYS * 86_400));
    let mut exports: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("kestrel-diagnostics-") && name.ends_with(".zip") {
            exports.push((path, meta.modified().unwrap_or(UNIX_EPOCH), meta.len()));
        }
    }
    exports.sort_by_key(|(_, modified, _)| *modified);
    let total = exports.len();
    let keep_from_index = total.saturating_sub(DIAGNOSTICS_KEEP_FILES);
    let mut removed_files = 0u64;
    let mut removed_bytes = 0u64;
    for (index, (path, modified, size)) in exports.into_iter().enumerate() {
        if index + 1 >= total {
            continue;
        }
        let expired = cutoff.map(|cutoff| modified < cutoff).unwrap_or(false);
        if (expired || index < keep_from_index) && fs::remove_file(&path).is_ok() {
            removed_files += 1;
            removed_bytes = removed_bytes.saturating_add(size);
        }
    }
    (removed_files, removed_bytes)
}

/// Cleans stale update downloads: old version folders keep only the newest
/// [`UPDATE_VERSION_KEEP`], and abandoned `.part` files older than a day are
/// removed (including hidden `.name.part` files inside version folders).
/// Returns `(entries_removed, bytes)`.
pub fn cleanup_updates(updates_dir: &Path) -> (u64, u64) {
    fn cleanup_parts(dir: &Path, now: SystemTime, removed: &mut u64, bytes: &mut u64, depth: u8) {
        if depth > 4 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.is_dir() {
                cleanup_parts(&path, now, removed, bytes, depth + 1);
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let age = file_age_secs(meta.modified().unwrap_or(now), now);
            if name.ends_with(".part")
                && age >= UPDATE_PART_MAX_AGE_SECS
                && fs::remove_file(&path).is_ok()
            {
                *removed += 1;
                *bytes = bytes.saturating_add(meta.len());
            }
        }
    }
    let Ok(entries) = fs::read_dir(updates_dir) else {
        return (0, 0);
    };
    let now = SystemTime::now();
    let mut removed = 0u64;
    let mut bytes = 0u64;
    let mut version_dirs: Vec<(PathBuf, SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            version_dirs.push((path, meta.modified().unwrap_or(UNIX_EPOCH)));
        }
    }
    cleanup_parts(updates_dir, now, &mut removed, &mut bytes, 0);
    version_dirs.sort_by_key(|(_, modified)| *modified);
    let total = version_dirs.len();
    let keep_from = total.saturating_sub(UPDATE_VERSION_KEEP);
    for (index, (dir, _)) in version_dirs.into_iter().enumerate() {
        if index >= keep_from || index + 1 >= total {
            continue;
        }
        let size = tree_size(&dir);
        if fs::remove_dir_all(&dir).is_ok() {
            removed += 1;
            bytes = bytes.saturating_add(size);
        }
    }
    (removed, bytes)
}

/// Removes cache `.tmp` leftovers and caps the disk thumbnail/preview caches.
fn cleanup_cache_dirs(state: &AppState, cache_limit_bytes: u64) -> (u64, u64) {
    let now = SystemTime::now();
    let mut removed_files = 0u64;
    let mut removed_bytes = 0u64;
    let tmp_dirs = [
        state.paths.cache_dir.join("thumbnails"),
        state.paths.cache_dir.join("previews"),
    ];
    for dir in tmp_dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let is_tmp = path
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("tmp"))
                .unwrap_or(false);
            if is_tmp
                && file_age_secs(meta.modified().unwrap_or(now), now) >= CACHE_TMP_MAX_AGE_SECS
                && fs::remove_file(&path).is_ok()
            {
                removed_files += 1;
                removed_bytes = removed_bytes.saturating_add(meta.len());
            }
        }
    }
    let thumb_bytes = state.thumbnails.prune_to_limit(cache_limit_bytes);
    let preview_bytes = state.previews.prune_to_limit(cache_limit_bytes);
    removed_bytes = removed_bytes
        .saturating_add(thumb_bytes)
        .saturating_add(preview_bytes);
    (removed_files, removed_bytes)
}

/// Prunes paired `<id>.bin` / `<id>.json` quick-action undo backups (used by
/// image rotate and image convert) by age, total size and entry count.
pub fn prune_undo_pairs(dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let now = SystemTime::now();
    let mut bins: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    let mut json_files: Vec<(PathBuf, SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        match path.extension().and_then(|ext| ext.to_str()) {
            Some("bin") => bins.push((path, meta.modified().unwrap_or(UNIX_EPOCH), meta.len())),
            Some("json") => json_files.push((path, meta.modified().unwrap_or(UNIX_EPOCH))),
            Some("tmp")
                if file_age_secs(meta.modified().unwrap_or(now), now) >= CACHE_TMP_MAX_AGE_SECS =>
            {
                let _ = fs::remove_file(&path);
            }
            _ => {}
        }
    }
    bins.sort_by_key(|(_, modified, _)| std::cmp::Reverse(*modified));
    let mut removed_files = 0u64;
    let mut removed_bytes = 0u64;
    let mut kept_bytes = 0u64;
    for (index, (path, modified, size)) in bins.into_iter().enumerate() {
        let expired = file_age_secs(modified, now) >= UNDO_MAX_AGE_SECS;
        let over_count = index >= UNDO_MAX_ENTRIES;
        let over_bytes = kept_bytes.saturating_add(size) > UNDO_MAX_BYTES;
        if expired || over_count || over_bytes {
            if fs::remove_file(&path).is_ok() {
                removed_files += 1;
                removed_bytes = removed_bytes.saturating_add(size);
                let json = path.with_extension("json");
                if fs::remove_file(&json).is_ok() {
                    removed_files += 1;
                }
            }
        } else {
            kept_bytes = kept_bytes.saturating_add(size);
        }
    }
    // Orphaned metadata files (no matching backup) older than a day.
    for (json, modified) in json_files {
        if json.with_extension("bin").exists() {
            continue;
        }
        if file_age_secs(modified, now) >= UPDATE_PART_MAX_AGE_SECS {
            if let Ok(meta) = fs::metadata(&json) {
                if fs::remove_file(&json).is_ok() {
                    removed_files += 1;
                    removed_bytes = removed_bytes.saturating_add(meta.len());
                }
            }
        }
    }
    (removed_files, removed_bytes)
}

/// Removes stale temporary files left in the config directory by interrupted
/// atomic writes and old preserved corrupt-settings copies.
fn cleanup_config_dir(config_dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(config_dir) else {
        return (0, 0);
    };
    let now = SystemTime::now();
    let mut removed = 0u64;
    let mut bytes = 0u64;
    let mut corrupt: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(".tmp") {
            if file_age_secs(meta.modified().unwrap_or(now), now) >= CONFIG_TMP_MAX_AGE_SECS
                && fs::remove_file(&path).is_ok()
            {
                removed += 1;
                bytes = bytes.saturating_add(meta.len());
            }
            continue;
        }
        if name.starts_with("settings.corrupt-") && name.ends_with(".json") {
            corrupt.push((path, meta.modified().unwrap_or(UNIX_EPOCH), meta.len()));
        }
    }
    corrupt.sort_by_key(|(_, modified, _)| std::cmp::Reverse(*modified));
    for (index, (path, _, size)) in corrupt.into_iter().enumerate() {
        if index >= 3 && fs::remove_file(&path).is_ok() {
            removed += 1;
            bytes = bytes.saturating_add(size);
        }
    }
    (removed, bytes)
}

/// Runs one full best-effort cleanup pass and returns a summary.
pub fn run_maintenance(state: &AppState) -> MaintenanceReport {
    let started = std::time::Instant::now();
    let settings = state.store.get();
    let cache_limit =
        u64::from(settings.preview.thumbnail_cache_limit_mb).saturating_mul(1024 * 1024);
    let mut report = MaintenanceReport::default();

    let (log_files, log_bytes) = cleanup_logs(&state.paths.log_dir);
    report.log_files_removed = log_files;
    report.files_removed += log_files;
    report.bytes_reclaimed += log_bytes;

    let (diag_files, diag_bytes) = cleanup_diagnostics(&state.paths.diagnostics_dir());
    report.diagnostics_removed = diag_files;
    report.files_removed += diag_files;
    report.bytes_reclaimed += diag_bytes;

    let (update_items, update_bytes) = cleanup_updates(&state.paths.updates_dir());
    report.update_items_removed = update_items;
    report.files_removed += update_items;
    report.bytes_reclaimed += update_bytes;

    let (cache_files, cache_bytes) = cleanup_cache_dirs(state, cache_limit);
    report.files_removed += cache_files;
    report.bytes_reclaimed += cache_bytes;

    for undo_dir in [
        state.paths.cache_dir.join("rotate-undo"),
        state.paths.cache_dir.join("quick-undo"),
    ] {
        let (files, bytes) = prune_undo_pairs(&undo_dir);
        report.undo_records_removed += files;
        report.files_removed += files;
        report.bytes_reclaimed += bytes;
    }
    let power_undo = kestrel_power::UndoStore::new(state.paths.cache_dir.join("power-undo"));
    let expired_power = power_undo.prune_expired(POWER_UNDO_MAX_AGE_DAYS * 86_400_000);
    report.undo_records_removed += expired_power as u64;
    report.files_removed += expired_power as u64;

    let (config_files, config_bytes) = cleanup_config_dir(&state.paths.config_dir);
    report.files_removed += config_files;
    report.bytes_reclaimed += config_bytes;

    crate::phase11::cleanup_stale_archive_temp(&state.paths.cache_dir);
    let archive_removed = state
        .archive
        .prune_stale_temp(Duration::from_secs(ARCHIVE_TEMP_MAX_AGE_SECS));
    report.archive_temp_removed = archive_removed;
    report.files_removed += archive_removed;

    let cutoff = now_ms().saturating_sub(METADATA_CACHE_RETENTION_DAYS * 86_400_000);
    let metadata_removed = state
        .content
        .prune_metadata_cache(cutoff, METADATA_CACHE_MAX_ROWS);
    report.metadata_rows_removed = metadata_removed as u64;
    state.content.checkpoint();
    state.operation_journal.checkpoint();
    state.view_memory.checkpoint();
    state.search.run_maintenance();

    // Reclaim idle in-memory caches; they repopulate lazily on demand. This
    // keeps long-running sessions from retaining stale icons/thumbnails/
    // previews/shell-menu metadata after folders have been closed.
    state.icons.clear();
    state.thumbnails.clear_memory();
    state.previews.clear_memory();
    state.shell_menu_cache.clear();
    state.archive.trim_memory();
    report.memory_caches_cleared = true;

    report.duration_ms = started.elapsed().as_millis() as u64;
    report
}

/// Runs the lightweight exit-time part of the cleanup (memory + WAL
/// checkpoints) without touching potentially large disk caches.
pub fn run_shutdown_maintenance(state: &AppState) {
    state.thumbnails.clear_memory();
    state.previews.clear_memory();
    state.icons.clear();
    state.shell_menu_cache.clear();
    state.archive.trim_memory();
    state.content.checkpoint();
    state.operation_journal.checkpoint();
    state.view_memory.checkpoint();
    state.search.run_maintenance();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::AppState;
    use crate::settings_store::SettingsStore;
    use kestrel_core::AppPaths;

    fn test_paths(root: &Path) -> AppPaths {
        AppPaths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            cache_dir: root.join("cache"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    fn set_age(path: &Path, days: u64) {
        let old = SystemTime::now() - Duration::from_secs(days * 86_400);
        let file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(old).unwrap();
    }

    #[test]
    fn cleanup_logs_prunes_old_daily_logs_and_trims_oversized_error_log() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..12u64 {
            let path = dir.path().join(format!("kestrel.log.2026-01-{index:02}"));
            fs::write(&path, format!("log {index}")).unwrap();
            set_age(&path, 30 - index);
        }
        fs::write(dir.path().join("kestrel.log.keep"), "keep").unwrap();
        fs::write(dir.path().join("unrelated.txt"), "keep").unwrap();
        fs::write(
            dir.path().join("ui-errors.log"),
            "x".repeat((LOG_MAX_ERROR_BYTES as usize) + 1000),
        )
        .unwrap();

        let (removed, bytes) = cleanup_logs(dir.path());
        assert!(removed > 0);
        assert!(bytes > 0);
        let remaining_logs = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("kestrel.log")
            })
            .count();
        assert!(remaining_logs <= LOG_KEEP_FILES + 1);
        assert!(dir.path().join("unrelated.txt").exists());
        let trimmed = fs::metadata(dir.path().join("ui-errors.log"))
            .unwrap()
            .len();
        assert!(trimmed <= LOG_MAX_ERROR_BYTES);
        assert!(fs::read_to_string(dir.path().join("ui-errors.log"))
            .unwrap()
            .contains("automatic cleanup"));
    }

    #[test]
    fn cleanup_diagnostics_and_updates_keep_newest_entries() {
        let dir = tempfile::tempdir().unwrap();
        let diag = dir.path().join("diagnostics");
        fs::create_dir_all(&diag).unwrap();
        for index in 0..8u64 {
            let path = diag.join(format!("kestrel-diagnostics-{index}.zip"));
            fs::write(&path, b"zip").unwrap();
            set_age(&path, 8 - index);
        }
        let (removed, _) = cleanup_diagnostics(&diag);
        assert_eq!(removed, 3);
        assert_eq!(fs::read_dir(&diag).unwrap().count(), DIAGNOSTICS_KEEP_FILES);

        let updates = dir.path().join("updates");
        for name in ["1.0.0", "1.1.0", "1.2.0"] {
            fs::create_dir_all(updates.join(name)).unwrap();
        }
        fs::write(updates.join("1.0.0").join("old.exe"), b"old").unwrap();
        fs::write(updates.join("1.1.0").join("new.exe"), b"new").unwrap();
        let part = updates.join("1.2.0").join(".file.part");
        fs::write(&part, b"partial").unwrap();
        set_age(&part, 2);
        // Make 1.0.0 clearly the oldest version folder.
        let old_dir = updates.join("1.0.0");
        let old_time = SystemTime::now() - Duration::from_secs(10 * 86_400);
        fs::File::open(&old_dir)
            .and_then(|file| file.set_modified(old_time))
            .ok();
        let (removed, _) = cleanup_updates(&updates);
        assert!(removed >= 1);
        assert!(!part.exists());
        assert!(!updates.join("1.0.0").exists() || fs::metadata(&old_dir).is_err());
    }

    #[test]
    fn prune_undo_pairs_removes_expired_and_orphaned_backups() {
        let dir = tempfile::tempdir().unwrap();
        for (id, days) in [("old", 10), ("fresh", 1)] {
            let bin = dir.path().join(format!("{id}.bin"));
            let json = dir.path().join(format!("{id}.json"));
            fs::write(&bin, b"backup").unwrap();
            fs::write(&json, b"{\"id\":\"x\"}").unwrap();
            set_age(&bin, days);
            set_age(&json, days);
        }
        let orphan = dir.path().join("orphan.json");
        fs::write(&orphan, b"{}").unwrap();
        set_age(&orphan, 3);
        let (removed, bytes) = prune_undo_pairs(dir.path());
        assert!(removed >= 3);
        assert!(bytes > 0);
        assert!(!dir.path().join("old.bin").exists());
        assert!(!dir.path().join("old.json").exists());
        assert!(dir.path().join("fresh.bin").exists());
        assert!(dir.path().join("fresh.json").exists());
        assert!(!orphan.exists());
    }

    #[test]
    fn run_maintenance_sweeps_app_owned_garbage_and_clears_memory_caches() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        paths.ensure_dirs().unwrap();
        let (store, note) = SettingsStore::load(paths.clone());
        let state = AppState::new(store, paths.clone(), note).unwrap();

        // Old rotated log + current log + old diagnostics export + old temp file.
        let old_log = paths.log_dir.join("kestrel.log.2020-01-01");
        fs::write(&old_log, "old").unwrap();
        set_age(&old_log, 40);
        fs::write(paths.log_dir.join("kestrel.log.current"), "current").unwrap();
        fs::create_dir_all(paths.diagnostics_dir()).unwrap();
        let old_diag = paths.diagnostics_dir().join("kestrel-diagnostics-1.zip");
        fs::write(&old_diag, b"zip").unwrap();
        set_age(&old_diag, 40);
        fs::write(
            paths
                .diagnostics_dir()
                .join("kestrel-diagnostics-current.zip"),
            b"zip",
        )
        .unwrap();
        let thumb_dir = paths.cache_dir.join("thumbnails");
        fs::create_dir_all(&thumb_dir).unwrap();
        let tmp = thumb_dir.join("leftover.tmp");
        fs::write(&tmp, b"tmp").unwrap();
        set_age(&tmp, 2);
        let old_rotate = paths.cache_dir.join("rotate-undo").join("old.bin");
        fs::create_dir_all(old_rotate.parent().unwrap()).unwrap();
        fs::write(&old_rotate, b"backup").unwrap();
        fs::write(old_rotate.with_extension("json"), b"{}").unwrap();
        set_age(&old_rotate, 10);

        // Populate in-memory icon cache.
        let missing = "/definitely/not/here/icon.png".to_string();
        let _ = state.icons.fetch(std::slice::from_ref(&missing), 32);
        assert_eq!(state.icons.cached_entries(), 1);

        let report = run_maintenance(&state);
        assert!(!old_log.exists());
        assert!(!old_diag.exists());
        assert!(!tmp.exists());
        assert!(!old_rotate.exists());
        assert_eq!(state.icons.cached_entries(), 0);
        assert!(report.memory_caches_cleared);
        assert!(report.reclaimed_anything());
        run_shutdown_maintenance(&state);
    }
}
