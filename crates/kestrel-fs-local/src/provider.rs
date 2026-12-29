//! Local filesystem read provider for Phase 2 (items 2.03, 2.04, 2.14).

use crate::{stream_directory, StreamEntryKind, StreamOptions, StreamedEntry};
use kestrel_core::{
    path_rules::display_name_for_path, Capabilities, Entry, EntryKind, ItemId, KestrelError,
    ListRequest, LocationRef, Provider, ProviderKind,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// One subfolder returned for sidebar tree / breadcrumb sibling menus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildFolder {
    pub name: String,
    pub path: String,
}

fn system_time_ms(time: SystemTime) -> Option<i64> {
    match time.duration_since(UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok(),
        Err(e) => i64::try_from(e.duration().as_millis()).ok().map(|v| -v),
    }
}

fn kind_label(kind: StreamEntryKind, extension: Option<&str>) -> String {
    match kind {
        StreamEntryKind::Folder => "File folder".to_string(),
        StreamEntryKind::Symlink => "Symbolic link".to_string(),
        StreamEntryKind::Other => "File".to_string(),
        StreamEntryKind::File => {
            let Some(ext) = extension else {
                return "File".to_string();
            };
            match ext {
                "txt" | "md" | "markdown" | "log" | "ini" | "cfg" | "conf" => {
                    "Text Document".into()
                }
                "pdf" => "PDF Document".into(),
                "doc" | "docx" | "odt" | "rtf" => "Word Document".into(),
                "xls" | "xlsx" | "ods" | "csv" => "Spreadsheet".into(),
                "ppt" | "pptx" | "odp" => "Presentation".into(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "tif" | "tiff"
                | "avif" | "heic" => format!("{} Image", ext.to_ascii_uppercase()),
                "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" => "Audio file".into(),
                "mp4" | "mkv" | "avi" | "mov" | "webm" | "wmv" => "Video file".into(),
                "zip" | "7z" | "rar" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "zst" => {
                    "Archive".into()
                }
                "exe" | "msi" => "Application".into(),
                "lnk" => "Shortcut".into(),
                "desktop" => "Desktop entry".into(),
                "c" | "h" | "cpp" | "hpp" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "java"
                | "go" | "rb" | "php" | "json" | "xml" | "yml" | "yaml" | "toml" | "html"
                | "css" | "sh" | "bat" | "ps1" => format!("{} File", ext.to_ascii_uppercase()),
                other => format!("{} File", other.to_ascii_uppercase()),
            }
        }
    }
}

/// Converts a streamed local entry into the core `Entry` shape used by the UI.
pub fn streamed_to_entry(directory: &Path, entry: StreamedEntry) -> Entry {
    let location = LocationRef::local(directory.to_string_lossy());
    let kind_label = kind_label(entry.kind, entry.extension.as_deref());
    Entry {
        id: ItemId::new(entry.path.clone()),
        location,
        name: entry.name,
        kind: entry.kind.as_core_kind(),
        size: entry.size,
        modified_ms: entry.modified_ms,
        created_ms: entry.created_ms,
        hidden: entry.hidden,
        read_only: entry.read_only,
        is_system: false,
        is_symlink: entry.is_symlink,
        mime: None,
        kind_label: Some(kind_label),
        extension: entry.extension,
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
        compressed_size: None,
        compression_ratio: None,
        link: None,
    }
}

/// Returns metadata for one local path as a core `Entry`.
pub fn stat_location(location: &LocationRef) -> Result<Entry, KestrelError> {
    if location.provider != ProviderKind::Local {
        return Err(KestrelError::unsupported(
            "Only local filesystem locations are supported here.",
        ));
    }
    if location.path.is_empty() {
        return Err(KestrelError::invalid_input("The path is empty."));
    }
    let path = Path::new(&location.path);
    let lookup = kestrel_core::paths::extended_length_path(path);
    let meta = fs::symlink_metadata(&lookup).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    let ft = meta.file_type();
    let is_symlink = ft.is_symlink();
    let kind = if is_symlink {
        EntryKind::Symlink
    } else if ft.is_dir() {
        EntryKind::Folder
    } else if ft.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    };
    let name = display_name_for_path(&location.path);
    let extension = if kind == EntryKind::File {
        name.rsplit_once('.')
            .and_then(|(_, ext)| (!ext.is_empty()).then(|| ext.to_ascii_lowercase()))
    } else {
        None
    };
    #[cfg(windows)]
    let hidden = {
        use std::os::windows::fs::MetadataExt;
        (meta.file_attributes() & 0x2) != 0
    };
    #[cfg(not(windows))]
    let hidden = name.starts_with('.');
    let stream_kind = match kind {
        EntryKind::Folder => StreamEntryKind::Folder,
        EntryKind::Symlink => StreamEntryKind::Symlink,
        EntryKind::File => StreamEntryKind::File,
        _ => StreamEntryKind::Other,
    };
    Ok(Entry {
        id: ItemId::new(location.path.clone()),
        location: location.clone(),
        name,
        kind,
        size: if kind == EntryKind::File {
            Some(meta.len())
        } else {
            None
        },
        modified_ms: meta.modified().ok().and_then(system_time_ms),
        created_ms: meta.created().ok().and_then(system_time_ms),
        hidden,
        read_only: meta.permissions().readonly(),
        is_system: false,
        is_symlink,
        mime: None,
        kind_label: Some(kind_label(stream_kind, extension.as_deref())),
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
        compressed_size: None,
        compression_ratio: None,
        link: None,
    })
}

/// Lists direct subfolders of `directory` for tree expansion and breadcrumb
/// sibling menus. Hidden entries are skipped unless `show_hidden` is true.
pub fn list_child_folders(
    directory: &Path,
    show_hidden: bool,
    max_items: usize,
) -> Result<Vec<ChildFolder>, KestrelError> {
    let lookup = kestrel_core::paths::extended_length_path(directory);
    let meta = fs::metadata(&lookup).map_err(|e| KestrelError::from_io(&e, Some(directory)))?;
    if !meta.is_dir() {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::NotADirectory,
            "The location is not a folder.",
        )
        .with_location(directory.display().to_string()));
    }
    let read_dir = fs::read_dir(&lookup).map_err(|e| KestrelError::from_io(&e, Some(directory)))?;
    let mut folders: Vec<ChildFolder> = Vec::new();
    for item in read_dir {
        let Ok(entry) = item else { continue };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // Include real folders and symlinks/junctions pointing to directories
        // (checking metadata only for symlinks).
        let is_dir = if file_type.is_dir() {
            true
        } else if file_type.is_symlink() {
            fs::metadata(entry.path())
                .map(|m| m.is_dir())
                .unwrap_or(false)
        } else {
            false
        };
        if !is_dir {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        #[cfg(windows)]
        if !show_hidden {
            if name.starts_with('.') {
                continue;
            }
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
            const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
            if let Ok(meta) = entry.metadata() {
                let attrs = meta.file_attributes();
                if attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0 {
                    continue;
                }
            }
        }
        #[cfg(not(windows))]
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        folders.push(ChildFolder {
            name,
            path: directory
                .join(entry.file_name())
                .to_string_lossy()
                .to_string(),
        });
    }
    folders.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.name.cmp(&b.name))
    });
    // Apply the caller's cap after sorting so directory-entry order (which
    // varies by filesystem: ext4/xfs/btrfs/NTFS/FAT) never changes which
    // alphabetically-first folders are returned.
    folders.truncate(max_items);
    Ok(folders)
}

/// Read-only local filesystem provider implementing the core `Provider` trait.
#[derive(Debug, Default, Clone, Copy)]
pub struct LocalFsProvider;

impl Provider for LocalFsProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Local
    }

    fn capabilities(&self, _location: &LocationRef) -> Capabilities {
        Capabilities::local_full()
    }

    fn stat(&self, location: &LocationRef) -> Result<Entry, KestrelError> {
        stat_location(location)
    }

    fn list_batched(
        &self,
        location: &LocationRef,
        request: &ListRequest,
        on_batch: &mut dyn FnMut(Vec<Entry>, bool) -> bool,
    ) -> Result<(), KestrelError> {
        if location.provider != ProviderKind::Local {
            return Err(KestrelError::unsupported(
                "Only local filesystem locations are supported here.",
            ));
        }
        let directory = Path::new(&location.path);
        let options = StreamOptions {
            batch_size: request.batch_size.clamp(1, 5000),
            max_items: request.max_items,
        };
        stream_directory(directory, &options, &|| false, |batch, is_final| {
            let entries = batch
                .into_iter()
                .map(|entry| streamed_to_entry(directory, entry))
                .collect();
            on_batch(entries, is_final)
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn write_file(path: &Path, bytes: usize) {
        fs::write(path, vec![b'a'; bytes]).unwrap();
    }

    #[test]
    fn provider_lists_entries_in_batches_with_core_shape() {
        let dir = tempfile::tempdir().unwrap();
        write_file(&dir.path().join("alpha.txt"), 5);
        write_file(&dir.path().join("photo.PNG"), 10);
        fs::create_dir(dir.path().join("sub")).unwrap();

        let location = LocationRef::local(dir.path().to_string_lossy());
        let provider = LocalFsProvider;
        let request = ListRequest::new(2);
        let mut batches: Vec<(usize, bool)> = Vec::new();
        let mut all: Vec<Entry> = Vec::new();
        provider
            .list_batched(&location, &request, &mut |batch, is_final| {
                batches.push((batch.len(), is_final));
                all.extend(batch);
                true
            })
            .unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(batches.iter().map(|b| b.0).sum::<usize>(), 3);
        assert!(batches.last().unwrap().1);
        let txt = all.iter().find(|e| e.name == "alpha.txt").unwrap();
        assert_eq!(txt.kind, EntryKind::File);
        assert_eq!(txt.size, Some(5));
        assert_eq!(txt.kind_label.as_deref(), Some("Text Document"));
        assert_eq!(txt.extension.as_deref(), Some("txt"));
        let image = all.iter().find(|e| e.name == "photo.PNG").unwrap();
        assert_eq!(image.kind_label.as_deref(), Some("PNG Image"));
        let folder = all.iter().find(|e| e.name == "sub").unwrap();
        assert_eq!(folder.kind, EntryKind::Folder);
        assert_eq!(folder.kind_label.as_deref(), Some("File folder"));
        assert!(folder.size.is_none());
    }

    #[test]
    fn provider_cancels_when_callback_returns_false() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..20 {
            write_file(&dir.path().join(format!("file-{i:02}.txt")), 1);
        }
        let location = LocationRef::local(dir.path().to_string_lossy());
        let mut seen = 0usize;
        LocalFsProvider
            .list_batched(&location, &ListRequest::new(3), &mut |batch, _| {
                seen += batch.len();
                false
            })
            .unwrap();
        assert_eq!(seen, 3);
    }

    #[test]
    fn stat_reports_file_folder_and_missing_errors() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.md");
        write_file(&file, 7);
        let file_entry = stat_location(&LocationRef::local(file.to_string_lossy())).unwrap();
        assert_eq!(file_entry.kind, EntryKind::File);
        assert_eq!(file_entry.size, Some(7));
        assert_eq!(file_entry.kind_label.as_deref(), Some("Text Document"));

        let folder_entry =
            stat_location(&LocationRef::local(dir.path().to_string_lossy())).unwrap();
        assert_eq!(folder_entry.kind, EntryKind::Folder);

        let missing = dir.path().join("nope");
        let err = stat_location(&LocationRef::local(missing.to_string_lossy())).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::NotFound);
    }

    #[test]
    fn deep_tree_of_fifty_levels_streams() {
        let dir = tempfile::tempdir().unwrap();
        let mut current = dir.path().to_path_buf();
        for level in 0..50 {
            current = current.join(format!("level-{level:02}"));
        }
        fs::create_dir_all(&current).unwrap();
        write_file(&current.join("leaf.txt"), 3);
        let entries = crate::collect_directory(&current).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "leaf.txt");
        // Walk back up fifty levels using core parent rules.
        let mut path = current.to_string_lossy().to_string();
        for level in 0..50 {
            path = kestrel_core::path_rules::local_parent(&path)
                .unwrap_or_else(|| panic!("missing parent at hop {level}"));
        }
        assert_eq!(Path::new(&path), dir.path());
    }

    #[test]
    fn child_folders_are_sorted_folders_only() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("zeta")).unwrap();
        fs::create_dir(dir.path().join("Alpha")).unwrap();
        fs::create_dir(dir.path().join(".hidden")).unwrap();
        write_file(&dir.path().join("file.txt"), 1);

        let folders = list_child_folders(dir.path(), false, 100).unwrap();
        let names: Vec<&str> = folders.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "zeta"]);
        let with_hidden = list_child_folders(dir.path(), true, 100).unwrap();
        assert!(with_hidden.iter().any(|f| f.name == ".hidden"));
        let limited = list_child_folders(dir.path(), false, 1).unwrap();
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].name, "Alpha");

        let err = list_child_folders(&dir.path().join("file.txt"), false, 100).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::NotADirectory);
    }

    #[test]
    fn broken_symlink_and_unicode_names_are_represented() {
        let dir = tempfile::tempdir().unwrap();
        write_file(&dir.path().join("café 日本語 😀.txt"), 2);
        let location = LocationRef::local(dir.path().to_string_lossy());
        let mut all = HashMap::new();
        LocalFsProvider
            .list_batched(&location, &ListRequest::new(10), &mut |batch, _| {
                for entry in batch {
                    all.insert(entry.name.clone(), entry);
                }
                true
            })
            .unwrap();
        let unicode = all.get("café 日本語 😀.txt").expect("unicode entry");
        assert_eq!(unicode.kind_label.as_deref(), Some("Text Document"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(
                dir.path().join("does-not-exist"),
                dir.path().join("broken-link"),
            )
            .unwrap();
            let link = stat_location(&LocationRef::local(
                dir.path().join("broken-link").to_string_lossy(),
            ))
            .unwrap();
            assert_eq!(link.kind, EntryKind::Symlink);
            assert!(link.is_symlink);
        }
    }

    #[cfg(unix)]
    #[test]
    fn permission_denied_directory_maps_to_access_denied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("locked");
        fs::create_dir(&locked).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        let result = crate::collect_directory(&locked);
        // Restore permissions before asserting so tempdir cleanup succeeds.
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        let err = result.unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::AccessDenied);
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_file_names_list_without_panicking_or_failing() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;
        let dir = tempfile::tempdir().unwrap();
        let raw_name =
            OsString::from_vec(vec![b'b', b'a', b'd', 0xff, b'-', b'n', b'a', b'm', b'e']);
        let file_path = dir.path().join(&raw_name);
        fs::write(&file_path, b"data").unwrap();
        write_file(&dir.path().join("good.txt"), 1);

        let location = LocationRef::local(dir.path().to_string_lossy());
        let mut names = Vec::new();
        LocalFsProvider
            .list_batched(&location, &ListRequest::new(10), &mut |batch, _| {
                names.extend(batch.into_iter().map(|entry| entry.name));
                true
            })
            .unwrap();
        assert!(names.iter().any(|name| name == "good.txt"));
        // The non-UTF-8 name is surfaced lossily (with replacement char) rather
        // than panicking; no partial batch or stream error is produced.
        let lossy = raw_name.to_string_lossy().into_owned();
        assert!(lossy.contains('\u{fffd}'));
        assert!(names.iter().any(|name| name == &lossy));
    }

    /// Manual benchmark (item 2.22): creates 1,000 and 100,000 files in a real
    /// temp directory and reports provider first-batch (first-paint signal) and
    /// full-scan latency plus cancellation latency.
    ///
    /// Run with:
    /// `cargo test --release -p kestrel-fs-local benchmark_large -- --ignored --nocapture`
    #[test]
    #[ignore = "manual benchmark: creates 100k files in a temp directory"]
    fn benchmark_large_directory_first_batch_and_cancel() {
        use std::time::Instant;

        for count in [1_000usize, 100_000usize] {
            let dir = tempfile::tempdir().unwrap();
            let create_started = Instant::now();
            for i in 0..count {
                // Unique names; empty files keep NTFS creation cheap.
                fs::File::create(dir.path().join(format!("entry-{i:06}.txt"))).unwrap();
            }
            let create_ms = create_started.elapsed().as_secs_f64() * 1000.0;

            let location = LocationRef::local(dir.path().to_string_lossy());
            let request = ListRequest::new(300);
            let started = Instant::now();
            let mut first_batch_ms: Option<f64> = None;
            let mut first_batch_items = 0usize;
            let mut total_items = 0usize;
            let mut batches = 0u32;
            LocalFsProvider
                .list_batched(&location, &request, &mut |batch, is_final| {
                    if first_batch_ms.is_none() {
                        first_batch_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
                        first_batch_items = batch.len();
                    }
                    batches += 1;
                    total_items += batch.len();
                    let _ = is_final;
                    true
                })
                .unwrap();
            let total_ms = started.elapsed().as_secs_f64() * 1000.0;
            assert_eq!(total_items, count);
            assert_eq!(first_batch_items, 300);

            // Cancellation: stop after the first emitted batch.
            let cancel_started = Instant::now();
            let summary = crate::stream_directory(
                dir.path(),
                &crate::StreamOptions {
                    batch_size: 300,
                    max_items: None,
                },
                &|| false,
                |_batch, _| false,
            )
            .unwrap();
            let cancel_ms = cancel_started.elapsed().as_secs_f64() * 1000.0;
            assert!(summary.cancelled);
            assert_eq!(summary.items, 300);

            println!(
                "BENCH count={count} create_ms={create_ms:.1} first_batch_ms={:.2} total_ms={total_ms:.2} batches={batches} cancel_ms={cancel_ms:.2}",
                first_batch_ms.unwrap_or(f64::NAN)
            );
        }
    }
}
