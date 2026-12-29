//! Folder compare and two-way sync preview (item 14.05). Pure preview: never
//! modifies either tree; suggested actions can be reviewed before applying.

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::undo_store::{RenamePair, UndoStore};

const DEFAULT_MAX_ENTRIES: usize = 200_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FolderCompareRequest {
    pub left: String,
    pub right: String,
    /// Hash files with equal size but different timestamps to prove equality.
    pub compare_content: bool,
    pub include_hidden: bool,
    pub max_entries: usize,
}

impl Default for FolderCompareRequest {
    fn default() -> Self {
        Self {
            left: String::new(),
            right: String::new(),
            compare_content: true,
            include_hidden: false,
            max_entries: DEFAULT_MAX_ENTRIES,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareEntry {
    pub relative_path: String,
    /// `file` | `folder`
    pub kind: String,
    /// `same` | `leftOnly` | `rightOnly` | `different` | `typeMismatch` | `conflict`
    pub state: String,
    pub left_size: Option<u64>,
    pub right_size: Option<u64>,
    pub left_modified_ms: Option<i64>,
    pub right_modified_ms: Option<i64>,
    pub left_hash: Option<String>,
    pub right_hash: Option<String>,
    /// `none` | `copyLeftToRight` | `copyRightToLeft` | `review`
    pub suggested_action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderComparison {
    pub left: String,
    pub right: String,
    pub entries: Vec<CompareEntry>,
    pub same: usize,
    pub left_only: usize,
    pub right_only: usize,
    pub different: usize,
    pub type_mismatch: usize,
    pub truncated: bool,
    pub warnings: Vec<String>,
}

fn modified_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn hash_file(path: &Path) -> Result<String, KestrelError> {
    let mut file = File::open(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

struct ScanEntry {
    is_dir: bool,
    size: u64,
    modified_ms: i64,
}

fn scan_tree(
    root: &Path,
    include_hidden: bool,
    max_entries: usize,
    warnings: &mut Vec<String>,
) -> Result<(BTreeMap<String, ScanEntry>, bool), KestrelError> {
    let meta =
        fs::symlink_metadata(root).map_err(|error| KestrelError::from_io(&error, Some(root)))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(KestrelError::invalid_input(
            "Both compare locations must be folders.",
        ));
    }
    let mut out = BTreeMap::new();
    let mut stack: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];
    let mut truncated = false;
    while let Some((dir, prefix)) = stack.pop() {
        let reader = match fs::read_dir(&dir) {
            Ok(reader) => reader,
            Err(error) => {
                warnings.push(format!(
                    "{}: {}",
                    dir.display(),
                    KestrelError::from_io(&error, Some(&dir)).message
                ));
                continue;
            }
        };
        for entry in reader.flatten() {
            if out.len() >= max_entries {
                truncated = true;
                break;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !include_hidden && name.starts_with('.') {
                continue;
            }
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                warnings.push(format!("Skipped symbolic link {rel}"));
                continue;
            }
            if meta.is_dir() {
                out.insert(
                    rel.clone(),
                    ScanEntry {
                        is_dir: true,
                        size: 0,
                        modified_ms: modified_ms(&meta),
                    },
                );
                stack.push((path, rel));
            } else if meta.is_file() {
                out.insert(
                    rel,
                    ScanEntry {
                        is_dir: false,
                        size: meta.len(),
                        modified_ms: modified_ms(&meta),
                    },
                );
            }
        }
    }
    Ok((out, truncated))
}

pub fn compare_folders(request: &FolderCompareRequest) -> Result<FolderComparison, KestrelError> {
    let left_root = PathBuf::from(request.left.trim());
    let right_root = PathBuf::from(request.right.trim());
    if request.left.trim().is_empty() || request.right.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose a left and a right folder to compare.",
        ));
    }
    if left_root == right_root {
        return Err(KestrelError::invalid_input(
            "Choose two different folders to compare.",
        ));
    }
    let max_entries = if request.max_entries == 0 {
        DEFAULT_MAX_ENTRIES
    } else {
        request.max_entries.min(DEFAULT_MAX_ENTRIES)
    };
    let mut warnings = Vec::new();
    let (left, left_truncated) = scan_tree(
        &left_root,
        request.include_hidden,
        max_entries,
        &mut warnings,
    )?;
    let (right, right_truncated) = scan_tree(
        &right_root,
        request.include_hidden,
        max_entries,
        &mut warnings,
    )?;

    let mut keys: Vec<String> = left.keys().chain(right.keys()).cloned().collect();
    keys.sort();
    keys.dedup();
    let mut entries = Vec::new();
    let (mut same, mut left_only, mut right_only, mut different, mut type_mismatch) =
        (0usize, 0usize, 0usize, 0usize, 0usize);
    for rel in keys {
        match (left.get(&rel), right.get(&rel)) {
            (Some(l), None) => {
                left_only += 1;
                entries.push(CompareEntry {
                    relative_path: rel,
                    kind: if l.is_dir { "folder" } else { "file" }.into(),
                    state: "leftOnly".into(),
                    left_size: (!l.is_dir).then_some(l.size),
                    right_size: None,
                    left_modified_ms: Some(l.modified_ms),
                    right_modified_ms: None,
                    left_hash: None,
                    right_hash: None,
                    suggested_action: "copyLeftToRight".into(),
                    detail: None,
                });
            }
            (None, Some(r)) => {
                right_only += 1;
                entries.push(CompareEntry {
                    relative_path: rel,
                    kind: if r.is_dir { "folder" } else { "file" }.into(),
                    state: "rightOnly".into(),
                    left_size: None,
                    right_size: (!r.is_dir).then_some(r.size),
                    left_modified_ms: None,
                    right_modified_ms: Some(r.modified_ms),
                    left_hash: None,
                    right_hash: None,
                    suggested_action: "copyRightToLeft".into(),
                    detail: None,
                });
            }
            (Some(l), Some(r)) => {
                if l.is_dir != r.is_dir {
                    type_mismatch += 1;
                    entries.push(CompareEntry {
                        relative_path: rel,
                        kind: "file".into(),
                        state: "typeMismatch".into(),
                        left_size: (!l.is_dir).then_some(l.size),
                        right_size: (!r.is_dir).then_some(r.size),
                        left_modified_ms: Some(l.modified_ms),
                        right_modified_ms: Some(r.modified_ms),
                        left_hash: None,
                        right_hash: None,
                        suggested_action: "review".into(),
                        detail: Some("A file on one side matches a folder on the other.".into()),
                    });
                } else if l.is_dir {
                    same += 1;
                    entries.push(CompareEntry {
                        relative_path: rel,
                        kind: "folder".into(),
                        state: "same".into(),
                        left_size: None,
                        right_size: None,
                        left_modified_ms: Some(l.modified_ms),
                        right_modified_ms: Some(r.modified_ms),
                        left_hash: None,
                        right_hash: None,
                        suggested_action: "none".into(),
                        detail: None,
                    });
                } else {
                    let left_path = left_root.join(&rel);
                    let right_path = right_root.join(&rel);
                    let mut left_hash = None;
                    let mut right_hash = None;
                    let mut equal = l.size == r.size;
                    let mut detail = None;
                    if equal && (request.compare_content || l.modified_ms != r.modified_ms) {
                        match (hash_file(&left_path), hash_file(&right_path)) {
                            (Ok(lh), Ok(rh)) => {
                                equal = lh == rh;
                                left_hash = Some(lh);
                                right_hash = Some(rh);
                            }
                            (Err(error), _) | (_, Err(error)) => {
                                equal = false;
                                detail = Some(error.message);
                            }
                        }
                    }
                    if equal {
                        same += 1;
                        entries.push(CompareEntry {
                            relative_path: rel,
                            kind: "file".into(),
                            state: "same".into(),
                            left_size: Some(l.size),
                            right_size: Some(r.size),
                            left_modified_ms: Some(l.modified_ms),
                            right_modified_ms: Some(r.modified_ms),
                            left_hash,
                            right_hash,
                            suggested_action: "none".into(),
                            detail: None,
                        });
                    } else {
                        different += 1;
                        let action = if l.modified_ms > r.modified_ms {
                            "copyLeftToRight"
                        } else if r.modified_ms > l.modified_ms {
                            "copyRightToLeft"
                        } else {
                            "review"
                        };
                        entries.push(CompareEntry {
                            relative_path: rel,
                            kind: "file".into(),
                            state: "different".into(),
                            left_size: Some(l.size),
                            right_size: Some(r.size),
                            left_modified_ms: Some(l.modified_ms),
                            right_modified_ms: Some(r.modified_ms),
                            left_hash,
                            right_hash,
                            suggested_action: action.into(),
                            detail,
                        });
                    }
                }
            }
            (None, None) => {}
        }
    }
    Ok(FolderComparison {
        left: request.left.clone(),
        right: request.right.clone(),
        entries,
        same,
        left_only,
        right_only,
        different,
        type_mismatch,
        truncated: left_truncated || right_truncated,
        warnings,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FolderSyncRequest {
    pub left: String,
    pub right: String,
    pub compare_content: bool,
    pub include_hidden: bool,
    pub max_entries: usize,
    /// `suggested` (two-way using newer/one-sided suggestions), `leftToRight` or `rightToLeft`.
    pub mode: String,
    /// Optional relative-path allow-list; empty applies to every eligible entry.
    #[serde(default)]
    pub paths: Vec<String>,
    /// Allow replacing differing destination files (backed up for Undo).
    pub replace_existing: bool,
}

impl Default for FolderSyncRequest {
    fn default() -> Self {
        Self {
            left: String::new(),
            right: String::new(),
            compare_content: true,
            include_hidden: false,
            max_entries: DEFAULT_MAX_ENTRIES,
            mode: "suggested".into(),
            paths: Vec::new(),
            replace_existing: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSyncItem {
    pub relative_path: String,
    /// `copyLeftToRight` | `copyRightToLeft`
    pub action: String,
    /// `copied` | `overwritten` | `folderCreated` | `skipped` | `error`
    pub outcome: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSyncResult {
    pub left: String,
    pub right: String,
    pub mode: String,
    pub copied: usize,
    pub overwritten: usize,
    pub skipped: usize,
    pub bytes_copied: u64,
    pub directories_created: usize,
    pub undo_id: Option<String>,
    pub warnings: Vec<String>,
    pub items: Vec<FolderSyncItem>,
}

fn safe_join(root: &Path, relative: &str) -> Result<PathBuf, KestrelError> {
    let rel = Path::new(relative);
    if rel.is_absolute()
        || rel
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err(KestrelError::invalid_input(format!(
            "Unsafe compare entry path: {relative}"
        )));
    }
    Ok(root.join(rel))
}

fn ensure_parent_dirs(
    root: &Path,
    parent: &Path,
    created_dirs: &mut Vec<String>,
) -> Result<(), KestrelError> {
    let mut missing = Vec::new();
    let mut cursor = parent.to_path_buf();
    while cursor != root && !cursor.exists() {
        missing.push(cursor.clone());
        if !cursor.pop() {
            break;
        }
    }
    fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    missing.reverse();
    for dir in missing {
        let text = dir.to_string_lossy().to_string();
        if !created_dirs.iter().any(|item| item == &text) {
            created_dirs.push(text);
        }
    }
    Ok(())
}

fn copy_file_atomic(source: &Path, destination: &Path) -> Result<u64, KestrelError> {
    let metadata = fs::symlink_metadata(source)
        .map_err(|error| KestrelError::from_io(&error, Some(source)))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(KestrelError::invalid_input(format!(
            "Not a regular file: {}",
            source.display()
        )));
    }
    let parent = destination
        .parent()
        .ok_or_else(|| KestrelError::invalid_input("Destination has no parent folder."))?;
    fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = parent.join(format!(".kestrel-sync-{}-{nanos}.tmp", std::process::id()));
    let result = (|| -> Result<u64, KestrelError> {
        let bytes =
            fs::copy(source, &temp).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        if let Ok(modified) = metadata.modified() {
            if let Ok(file) = fs::OpenOptions::new().write(true).open(&temp) {
                let _ = file.set_times(fs::FileTimes::new().set_modified(modified));
            }
        }
        if let Ok(file) = fs::OpenOptions::new().read(true).open(&temp) {
            let _ = file.sync_all();
        }
        fs::rename(&temp, destination)
            .map_err(|error| KestrelError::from_io(&error, Some(destination)))?;
        Ok(bytes)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Applies a folder compare result (two-way suggested actions or a one-way
/// copy) with atomic per-file writes and an Undo record that restores every
/// overwritten file and removes newly created files/folders.
pub fn apply_folder_sync(
    request: &FolderSyncRequest,
    undo: &UndoStore,
) -> Result<FolderSyncResult, KestrelError> {
    let mode = match request.mode.trim() {
        "" | "suggested" => "suggested",
        "leftToRight" => "leftToRight",
        "rightToLeft" => "rightToLeft",
        other => {
            return Err(KestrelError::invalid_input(format!(
                "Unknown folder sync mode: {other}"
            )))
        }
    };
    let left_root = PathBuf::from(request.left.trim());
    let right_root = PathBuf::from(request.right.trim());
    let compare_request = FolderCompareRequest {
        left: request.left.clone(),
        right: request.right.clone(),
        compare_content: request.compare_content,
        include_hidden: request.include_hidden,
        max_entries: request.max_entries,
    };
    let comparison = compare_folders(&compare_request)?;
    if comparison.truncated {
        return Err(KestrelError::invalid_input(
            "Folder comparison was truncated; reduce the folder size or entry limit before syncing.",
        ));
    }
    let selected: std::collections::BTreeSet<&str> =
        request.paths.iter().map(|path| path.as_str()).collect();

    let mut copied = 0usize;
    let mut overwritten = 0usize;
    let mut skipped = 0usize;
    let mut bytes_copied = 0u64;
    let mut created_files: Vec<String> = Vec::new();
    let mut created_dirs: Vec<String> = Vec::new();
    let mut backups: Vec<RenamePair> = Vec::new();
    let mut items: Vec<FolderSyncItem> = Vec::new();
    let mut warnings = comparison.warnings.clone();

    for entry in &comparison.entries {
        if !selected.is_empty() && !selected.contains(entry.relative_path.as_str()) {
            continue;
        }
        let action = match mode {
            "leftToRight" => match entry.state.as_str() {
                "leftOnly" | "rightOnly" | "different" => "copyLeftToRight",
                _ => "skip",
            },
            "rightToLeft" => match entry.state.as_str() {
                "leftOnly" | "rightOnly" | "different" => "copyRightToLeft",
                _ => "skip",
            },
            _ => match entry.suggested_action.as_str() {
                "copyLeftToRight" => "copyLeftToRight",
                "copyRightToLeft" => "copyRightToLeft",
                _ => "skip",
            },
        };
        if mode == "suggested" && entry.state != "same" && action == "skip" {
            skipped += 1;
            items.push(FolderSyncItem {
                relative_path: entry.relative_path.clone(),
                action: "review".into(),
                outcome: "skipped".into(),
                detail: Some("Marked for manual review.".into()),
            });
            continue;
        }
        if action == "skip" || entry.state == "typeMismatch" || entry.state == "conflict" {
            if entry.state != "same" {
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: "review".into(),
                    outcome: "skipped".into(),
                    detail: Some(
                        "Type mismatch or conflicting entry requires manual review.".into(),
                    ),
                });
            }
            continue;
        }
        let (source_root, destination_root) = if action == "copyLeftToRight" {
            (&left_root, &right_root)
        } else {
            (&right_root, &left_root)
        };
        let source = match safe_join(source_root, &entry.relative_path) {
            Ok(path) => path,
            Err(error) => {
                warnings.push(format!("{}: {}", entry.relative_path, error.message));
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    outcome: "skipped".into(),
                    detail: Some(error.message),
                });
                continue;
            }
        };
        let destination = match safe_join(destination_root, &entry.relative_path) {
            Ok(path) => path,
            Err(error) => {
                warnings.push(format!("{}: {}", entry.relative_path, error.message));
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    outcome: "skipped".into(),
                    detail: Some(error.message),
                });
                continue;
            }
        };
        if entry.kind == "folder" {
            match fs::symlink_metadata(&source) {
                Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
                _ => {
                    skipped += 1;
                    items.push(FolderSyncItem {
                        relative_path: entry.relative_path.clone(),
                        action: action.into(),
                        outcome: "skipped".into(),
                        detail: Some("Source folder is missing or is a link.".into()),
                    });
                    continue;
                }
            }
            let existed = destination.is_dir();
            if let Some(parent) = destination.parent() {
                if let Err(error) = ensure_parent_dirs(destination_root, parent, &mut created_dirs)
                {
                    skipped += 1;
                    items.push(FolderSyncItem {
                        relative_path: entry.relative_path.clone(),
                        action: action.into(),
                        outcome: "error".into(),
                        detail: Some(error.message),
                    });
                    continue;
                }
            }
            if !existed {
                match fs::create_dir_all(&destination) {
                    Ok(()) => {
                        let text = destination.to_string_lossy().to_string();
                        if !created_dirs.iter().any(|dir| dir == &text) {
                            created_dirs.push(text);
                        }
                        items.push(FolderSyncItem {
                            relative_path: entry.relative_path.clone(),
                            action: action.into(),
                            outcome: "folderCreated".into(),
                            detail: None,
                        });
                    }
                    Err(error) => {
                        skipped += 1;
                        items.push(FolderSyncItem {
                            relative_path: entry.relative_path.clone(),
                            action: action.into(),
                            outcome: "error".into(),
                            detail: Some(KestrelError::from_io(&error, Some(&destination)).message),
                        });
                    }
                }
            }
            continue;
        }
        let destination_meta = fs::symlink_metadata(&destination).ok();
        if destination_meta.is_some() {
            let is_regular = destination_meta
                .as_ref()
                .is_some_and(|meta| meta.is_file() && !meta.file_type().is_symlink());
            if !is_regular {
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    outcome: "skipped".into(),
                    detail: Some("Destination is a folder or link.".into()),
                });
                continue;
            }
            if !request.replace_existing {
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    outcome: "skipped".into(),
                    detail: Some("Destination exists and replacement is disabled.".into()),
                });
                continue;
            }
        }
        if let Some(parent) = destination.parent() {
            if let Err(error) = ensure_parent_dirs(destination_root, parent, &mut created_dirs) {
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    outcome: "error".into(),
                    detail: Some(error.message),
                });
                continue;
            }
        }
        let backup = if destination_meta.is_some() {
            match undo.stage_backup(&destination) {
                Ok(pair) => Some(pair),
                Err(error) => {
                    skipped += 1;
                    items.push(FolderSyncItem {
                        relative_path: entry.relative_path.clone(),
                        action: action.into(),
                        outcome: "error".into(),
                        detail: Some(error.message),
                    });
                    continue;
                }
            }
        } else {
            None
        };
        match copy_file_atomic(&source, &destination) {
            Ok(bytes) => {
                bytes_copied += bytes;
                if let Some(pair) = backup {
                    backups.push(pair);
                    overwritten += 1;
                    items.push(FolderSyncItem {
                        relative_path: entry.relative_path.clone(),
                        action: action.into(),
                        outcome: "overwritten".into(),
                        detail: None,
                    });
                } else {
                    created_files.push(destination.to_string_lossy().to_string());
                    copied += 1;
                    items.push(FolderSyncItem {
                        relative_path: entry.relative_path.clone(),
                        action: action.into(),
                        outcome: "copied".into(),
                        detail: None,
                    });
                }
            }
            Err(error) => {
                if let Some(pair) = backup {
                    let _ = fs::remove_file(&pair.to);
                }
                skipped += 1;
                items.push(FolderSyncItem {
                    relative_path: entry.relative_path.clone(),
                    action: action.into(),
                    outcome: "error".into(),
                    detail: Some(error.message),
                });
            }
        }
    }

    let undo_id = if created_files.is_empty() && created_dirs.is_empty() && backups.is_empty() {
        None
    } else {
        Some(undo.record_folder_sync(
            created_files,
            created_dirs.clone(),
            backups,
            "Folder sync",
        )?)
    };
    Ok(FolderSyncResult {
        left: request.left.clone(),
        right: request.right.clone(),
        mode: mode.to_string(),
        copied,
        overwritten,
        skipped,
        bytes_copied,
        directories_created: created_dirs.len(),
        undo_id,
        warnings,
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    fn set_modified_time(path: &Path, time: SystemTime) {
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    #[test]
    fn compares_identical_modified_and_one_sided_entries() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(left.join("sub")).unwrap();
        fs::create_dir_all(&right).unwrap();
        fs::write(left.join("same.txt"), b"hello").unwrap();
        fs::write(right.join("same.txt"), b"hello").unwrap();
        fs::write(left.join("changed.txt"), b"left version").unwrap();
        fs::write(right.join("changed.txt"), b"right version longer").unwrap();
        // Give the right copy a clearly newer timestamp so the suggested action
        // is deterministic even on filesystems with coarse mtime resolution.
        let now = SystemTime::now();
        set_modified_time(&left.join("changed.txt"), now - Duration::from_secs(60));
        set_modified_time(&right.join("changed.txt"), now);
        fs::write(left.join("only-left.txt"), b"L").unwrap();
        fs::write(right.join("only-right.txt"), b"R").unwrap();
        fs::write(right.join("sub"), b"file vs folder").unwrap();
        let result = compare_folders(&FolderCompareRequest {
            left: left.to_string_lossy().to_string(),
            right: right.to_string_lossy().to_string(),
            ..FolderCompareRequest::default()
        })
        .unwrap();
        assert_eq!(result.same, 1);
        assert_eq!(result.different, 1);
        assert_eq!(result.left_only, 1);
        assert_eq!(result.right_only, 1);
        assert_eq!(result.type_mismatch, 1);
        let changed = result
            .entries
            .iter()
            .find(|entry| entry.relative_path == "changed.txt")
            .unwrap();
        assert_eq!(changed.state, "different");
        assert_eq!(changed.suggested_action, "copyRightToLeft");
        let same_entry = result
            .entries
            .iter()
            .find(|entry| entry.relative_path == "same.txt")
            .unwrap();
        assert_eq!(same_entry.state, "same");
        assert!(same_entry.left_hash.is_some());
        let mismatch = result
            .entries
            .iter()
            .find(|entry| entry.relative_path == "sub")
            .unwrap();
        assert_eq!(mismatch.state, "typeMismatch");
        assert_eq!(mismatch.suggested_action, "review");
    }

    #[test]
    fn rejects_invalid_roots() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        assert!(compare_folders(&FolderCompareRequest {
            left: missing.to_string_lossy().to_string(),
            right: dir.path().to_string_lossy().to_string(),
            ..FolderCompareRequest::default()
        })
        .is_err());
        assert!(compare_folders(&FolderCompareRequest {
            left: dir.path().to_string_lossy().to_string(),
            right: dir.path().to_string_lossy().to_string(),
            ..FolderCompareRequest::default()
        })
        .is_err());
    }

    #[test]
    fn applies_suggested_sync_and_undo_restores_everything() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        let now = SystemTime::now();
        fs::write(left.join("keep.txt"), b"same").unwrap();
        fs::write(right.join("keep.txt"), b"same").unwrap();
        fs::write(left.join("budget.csv"), b"left older").unwrap();
        fs::write(right.join("budget.csv"), b"right newer content").unwrap();
        set_modified_time(&left.join("budget.csv"), now - Duration::from_secs(60));
        set_modified_time(&right.join("budget.csv"), now);
        fs::create_dir_all(left.join("nested")).unwrap();
        fs::write(left.join("nested").join("only-left.txt"), b"L").unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let result = apply_folder_sync(
            &FolderSyncRequest {
                left: left.to_string_lossy().to_string(),
                right: right.to_string_lossy().to_string(),
                ..FolderSyncRequest::default()
            },
            &store,
        )
        .unwrap();
        assert_eq!(result.overwritten, 1);
        assert_eq!(result.copied, 1);
        assert_eq!(result.bytes_copied, 19 + 1);
        assert_eq!(result.directories_created, 1);
        assert_eq!(
            fs::read(left.join("budget.csv")).unwrap(),
            b"right newer content"
        );
        assert_eq!(fs::read(right.join("nested/only-left.txt")).unwrap(), b"L");
        let undo_id = result.undo_id.expect("undo id");
        store.undo(&undo_id).unwrap();
        assert_eq!(fs::read(left.join("budget.csv")).unwrap(), b"left older");
        assert!(!right.join("nested/only-left.txt").exists());
        assert!(!right.join("nested").exists());
    }

    #[test]
    fn one_way_sync_respects_replace_flag_and_path_filter() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        fs::write(left.join("a.txt"), b"new").unwrap();
        fs::write(right.join("a.txt"), b"old").unwrap();
        fs::write(left.join("b.txt"), b"b").unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let skipped = apply_folder_sync(
            &FolderSyncRequest {
                left: left.to_string_lossy().to_string(),
                right: right.to_string_lossy().to_string(),
                mode: "leftToRight".into(),
                replace_existing: false,
                ..FolderSyncRequest::default()
            },
            &store,
        )
        .unwrap();
        assert_eq!(skipped.overwritten, 0);
        assert_eq!(skipped.copied, 1);
        assert_eq!(fs::read(right.join("a.txt")).unwrap(), b"old");
        assert_eq!(fs::read(right.join("b.txt")).unwrap(), b"b");
        let filtered = apply_folder_sync(
            &FolderSyncRequest {
                left: left.to_string_lossy().to_string(),
                right: right.to_string_lossy().to_string(),
                mode: "leftToRight".into(),
                replace_existing: true,
                paths: vec!["a.txt".into()],
                ..FolderSyncRequest::default()
            },
            &store,
        )
        .unwrap();
        assert_eq!(filtered.overwritten, 1);
        assert_eq!(fs::read(right.join("a.txt")).unwrap(), b"new");
        store.undo(filtered.undo_id.as_deref().unwrap()).unwrap();
        assert_eq!(fs::read(right.join("a.txt")).unwrap(), b"old");
    }
}
