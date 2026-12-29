//! Local filesystem streaming for Kestrel.
//!
//! Phase 1 provides the batched, cancellable directory lister used by the
//! 50k-folder spike (Section 3.3, check 6) and seeds the Phase 2
//! `kestrel-fs-local` provider. Expensive metadata is never collected here:
//! a single cheap stat per entry gives name, kind, size, timestamps and flags.

use kestrel_core::{EntryKind, ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub mod provider;
pub mod watcher;

pub use provider::{
    list_child_folders, stat_location, streamed_to_entry, ChildFolder, LocalFsProvider,
};
pub use watcher::{watch_directory, watch_directory_polling};

/// Lightweight entry kind produced by the local lister.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StreamEntryKind {
    File,
    Folder,
    Symlink,
    Other,
}

impl StreamEntryKind {
    pub fn as_core_kind(self) -> EntryKind {
        match self {
            Self::File => EntryKind::File,
            Self::Folder => EntryKind::Folder,
            Self::Symlink => EntryKind::Symlink,
            Self::Other => EntryKind::Other,
        }
    }
}

/// One streamed item. Paths are included for the OS drag-drop/icon spike and
/// for Phase 2 wiring; the UI receives them only through typed commands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamedEntry {
    pub name: String,
    pub path: String,
    pub kind: StreamEntryKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_ms: Option<i64>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub is_symlink: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
}

/// Upper bound for one streamed batch allocation.
const MAX_STREAM_BATCH_SIZE: usize = 5000;

/// Batch stream options.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamOptions {
    /// Items per emitted batch.
    pub batch_size: usize,
    /// Optional cap on total items read (tests/spikes).
    pub max_items: Option<u64>,
}

impl Default for StreamOptions {
    fn default() -> Self {
        Self {
            batch_size: 256,
            max_items: None,
        }
    }
}

/// Result summary for one streamed directory listing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSummary {
    /// Total entries included in emitted batches.
    pub items: u64,
    pub batches: u32,
    pub cancelled: bool,
    /// Entries that vanished or could not be stat'ed while scanning.
    pub skipped_errors: u64,
    pub elapsed_ms: f64,
    /// Time until the first batch was ready to emit (latency to first paint signal).
    pub first_batch_ms: Option<f64>,
}

/// Streams a directory in batches.
///
/// * `cancel` is polled between entries and before emitting each batch.
/// * `on_batch(entries, is_final)` receives batches in directory order; return
///   `false` to stop early (treated as cancellation).
/// * The final batch always has `is_final = true` (an empty final batch is
///   emitted for empty directories).
pub fn stream_directory<F>(
    directory: &Path,
    options: &StreamOptions,
    cancel: &dyn Fn() -> bool,
    mut on_batch: F,
) -> Result<StreamSummary, KestrelError>
where
    F: FnMut(Vec<StreamedEntry>, bool) -> bool,
{
    let started = Instant::now();
    let lookup = kestrel_core::paths::extended_length_path(directory);
    let meta = fs::metadata(&lookup).map_err(|e| map_io(&e, directory))?;
    if !meta.is_dir() {
        return Err(
            KestrelError::new(ErrorCode::NotADirectory, "The location is not a folder.")
                .with_location(directory.display().to_string()),
        );
    }
    // Clamp caller-provided batch sizes so a huge request cannot trigger a
    // huge upfront allocation.
    let batch_size = options.batch_size.clamp(1, MAX_STREAM_BATCH_SIZE);
    let reader = fs::read_dir(&lookup).map_err(|e| map_io(&e, directory))?;

    let mut batch: Vec<StreamedEntry> = Vec::with_capacity(batch_size);
    let mut items: u64 = 0;
    let mut batches: u32 = 0;
    let mut skipped_errors: u64 = 0;
    let mut cancelled = false;
    let mut first_batch_ms: Option<f64> = None;

    for item in reader {
        if cancel() {
            cancelled = true;
            break;
        }
        if let Some(max) = options.max_items {
            if items >= max {
                break;
            }
        }
        match item {
            Ok(dir_entry) => match convert_entry(&dir_entry, directory) {
                Some(entry) => {
                    batch.push(entry);
                    items += 1;
                    if batch.len() >= batch_size {
                        if first_batch_ms.is_none() {
                            first_batch_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
                        }
                        batches += 1;
                        let keep_going = on_batch(std::mem::take(&mut batch), false);
                        if !keep_going {
                            cancelled = true;
                            break;
                        }
                    }
                }
                None => skipped_errors += 1,
            },
            Err(_) => skipped_errors += 1,
        }
    }

    // Emit the final batch when the scan ended normally (or hit a limit) and we
    // were not cancelled mid-way; empty directories get a single empty batch.
    // `reached_limit` is intentionally included here: a capped scan still ends
    // with a final batch so consumers can stop showing a loading state.
    if !cancelled {
        if first_batch_ms.is_none() {
            first_batch_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
        }
        batches += 1;
        let keep_going = on_batch(batch, true);
        if !keep_going {
            cancelled = true;
        }
    }

    Ok(StreamSummary {
        items,
        batches,
        cancelled,
        skipped_errors,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
        first_batch_ms,
    })
}

fn convert_entry(dir_entry: &fs::DirEntry, directory: &Path) -> Option<StreamedEntry> {
    // Build the returned path from the caller's directory so a Windows
    // extended-length lookup prefix never leaks into UI/state paths.
    let path = directory.join(dir_entry.file_name());
    let file_type = dir_entry.file_type().ok()?;
    let is_symlink = file_type.is_symlink();
    let kind = if is_symlink {
        StreamEntryKind::Symlink
    } else if file_type.is_dir() {
        StreamEntryKind::Folder
    } else if file_type.is_file() {
        StreamEntryKind::File
    } else {
        StreamEntryKind::Other
    };

    // `DirEntry::metadata` does not traverse symlinks on Windows or Unix.
    let metadata = dir_entry.metadata().ok();
    let size = match (kind, metadata.as_ref()) {
        (StreamEntryKind::File, Some(m)) => Some(m.len()),
        _ => None,
    };
    let modified_ms = metadata
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(system_time_to_ms);
    let created_ms = metadata
        .as_ref()
        .and_then(|m| m.created().ok())
        .and_then(system_time_to_ms);
    let read_only = metadata
        .as_ref()
        .map(|m| m.permissions().readonly())
        .unwrap_or(false);
    let name = dir_entry.file_name().to_string_lossy().into_owned();
    #[cfg(windows)]
    let hidden = {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        metadata
            .as_ref()
            .map(|m| (m.file_attributes() & FILE_ATTRIBUTE_HIDDEN) != 0)
            .unwrap_or(false)
    };
    #[cfg(not(windows))]
    let hidden = name.starts_with('.');
    let extension = if kind == StreamEntryKind::File {
        name.rsplit_once('.')
            .and_then(|(_, ext)| (!ext.is_empty()).then(|| ext.to_ascii_lowercase()))
    } else {
        None
    };

    Some(StreamedEntry {
        name,
        path: path.to_string_lossy().into_owned(),
        kind,
        size,
        modified_ms,
        created_ms,
        hidden,
        read_only,
        is_symlink,
        extension,
    })
}

fn system_time_to_ms(time: SystemTime) -> Option<i64> {
    match time.duration_since(UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok(),
        Err(e) => i64::try_from(e.duration().as_millis()).ok().map(|v| -v),
    }
}

fn map_io(error: &std::io::Error, path: &Path) -> KestrelError {
    let mut mapped = KestrelError::from_io(error, Some(path));
    // Plan Section 4.9 distinguishes NOT_A_DIRECTORY from NOT_FOUND.
    #[cfg(windows)]
    if matches!(
        error.kind(),
        std::io::ErrorKind::Other | std::io::ErrorKind::InvalidInput
    ) && matches!(error.raw_os_error(), Some(267))
    {
        mapped.code = ErrorCode::NotADirectory;
        mapped.message = "The location is not a folder.".to_string();
    }
    #[cfg(not(windows))]
    if error.raw_os_error() == Some(20) {
        mapped.code = ErrorCode::NotADirectory;
        mapped.message = "The location is not a folder.".to_string();
    }
    mapped
}

/// Convenience helper used by tests and spikes: collects all entries of a
/// directory into a vector.
pub fn collect_directory(directory: &Path) -> Result<Vec<StreamedEntry>, KestrelError> {
    let mut all = Vec::new();
    stream_directory(
        directory,
        &StreamOptions::default(),
        &|| false,
        |batch, _| {
            all.extend(batch);
            true
        },
    )?;
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn touch(dir: &Path, name: &str, bytes: usize) -> std::path::PathBuf {
        let path = dir.join(name);
        fs::write(&path, vec![b'x'; bytes]).unwrap();
        path
    }

    #[test]
    fn streams_batches_in_order_with_final_flag() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..25 {
            touch(dir.path(), &format!("file{i:02}.txt"), i);
        }
        fs::create_dir(dir.path().join("sub")).unwrap();

        let mut seen_batches: Vec<(usize, bool)> = Vec::new();
        let mut total = 0usize;
        let summary = stream_directory(
            dir.path(),
            &StreamOptions {
                batch_size: 10,
                max_items: None,
            },
            &|| false,
            |batch, is_final| {
                seen_batches.push((batch.len(), is_final));
                total += batch.len();
                true
            },
        )
        .unwrap();

        assert_eq!(summary.items, 26);
        assert_eq!(total, 26);
        assert_eq!(summary.batches as usize, seen_batches.len());
        assert!(!summary.cancelled);
        assert_eq!(seen_batches.last().copied(), Some((6, true)));
        assert_eq!(summary.skipped_errors, 0);
        assert!(summary.first_batch_ms.is_some());
    }

    #[test]
    fn empty_directory_emits_one_final_empty_batch() {
        let dir = tempfile::tempdir().unwrap();
        let mut calls = Vec::new();
        let summary = stream_directory(dir.path(), &StreamOptions::default(), &|| false, |b, f| {
            calls.push((b.len(), f));
            true
        })
        .unwrap();
        assert_eq!(calls, vec![(0, true)]);
        assert_eq!(summary.items, 0);
        assert_eq!(summary.batches, 1);
    }

    #[test]
    fn cancellation_stops_streaming_early() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..100 {
            touch(dir.path(), &format!("f{i}.bin"), 1);
        }
        let cancel = AtomicBool::new(false);
        let mut seen = 0u64;
        let summary = stream_directory(
            dir.path(),
            &StreamOptions {
                batch_size: 5,
                max_items: None,
            },
            &|| cancel.load(Ordering::SeqCst),
            |batch, _| {
                seen += batch.len() as u64;
                cancel.store(true, Ordering::SeqCst);
                true
            },
        )
        .unwrap();
        assert!(summary.cancelled);
        assert_eq!(seen, 5);
        assert_eq!(summary.items, 5);
    }

    #[test]
    fn callback_false_is_treated_as_cancel() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..30 {
            touch(dir.path(), &format!("f{i}.bin"), 1);
        }
        let mut batches = 0;
        let summary = stream_directory(
            dir.path(),
            &StreamOptions {
                batch_size: 4,
                max_items: None,
            },
            &|| false,
            |_batch, _| {
                batches += 1;
                false
            },
        )
        .unwrap();
        assert!(summary.cancelled);
        assert_eq!(batches, 1);
    }

    #[test]
    fn unicode_names_and_kinds_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "café 日本語 😀.TXT", 3);
        fs::create_dir(dir.path().join("Folder.Name")).unwrap();
        let entries = collect_directory(dir.path()).unwrap();
        assert_eq!(entries.len(), 2);
        let file = entries.iter().find(|e| e.name.starts_with("café")).unwrap();
        assert_eq!(file.kind, StreamEntryKind::File);
        assert_eq!(file.size, Some(3));
        assert_eq!(file.extension.as_deref(), Some("txt"));
        let folder = entries.iter().find(|e| e.name == "Folder.Name").unwrap();
        assert_eq!(folder.kind, StreamEntryKind::Folder);
        assert_eq!(folder.size, None);
        assert_eq!(folder.extension, None);
    }

    #[test]
    fn missing_and_non_directory_errors_are_typed() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope");
        let err = stream_directory(&missing, &StreamOptions::default(), &|| false, |_, _| true)
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);

        let file = touch(dir.path(), "a.txt", 1);
        let err =
            stream_directory(&file, &StreamOptions::default(), &|| false, |_, _| true).unwrap_err();
        assert_eq!(err.code, ErrorCode::NotADirectory);
    }

    #[test]
    fn max_items_caps_the_scan() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..20 {
            touch(dir.path(), &format!("f{i}.bin"), 1);
        }
        let entries = collect_directory(dir.path()).unwrap();
        assert_eq!(entries.len(), 20);
        let mut count = 0;
        let summary = stream_directory(
            dir.path(),
            &StreamOptions {
                batch_size: 3,
                max_items: Some(7),
            },
            &|| false,
            |batch, _| {
                count += batch.len();
                true
            },
        )
        .unwrap();
        assert_eq!(count, 7);
        assert_eq!(summary.items, 7);
        assert!(!summary.cancelled);
    }

    #[cfg(unix)]
    #[test]
    fn broken_symlink_is_reported_without_following() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        symlink(dir.path().join("does-not-exist"), dir.path().join("broken")).unwrap();
        let entries = collect_directory(dir.path()).unwrap();
        let link = entries.iter().find(|e| e.name == "broken").unwrap();
        assert_eq!(link.kind, StreamEntryKind::Symlink);
        assert!(link.is_symlink);
    }
}
