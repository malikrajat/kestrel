//! Folder compare and two-way sync preview (item 14.05). Pure preview: never
//! modifies either tree; suggested actions can be reviewed before applying.

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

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
}
