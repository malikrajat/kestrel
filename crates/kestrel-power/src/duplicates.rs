//! Duplicate file finder (item 14.05): size bucket -> chunked SHA-256 with
//! symlink skipping and hard-link grouping.

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_FILES_DEFAULT: usize = 200_000;
const MAX_DEPTH_DEFAULT: usize = 32;
const HASH_BUFFER: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DuplicateRequest {
    pub roots: Vec<String>,
    pub min_size: u64,
    pub include_hidden: bool,
    pub max_files: usize,
    pub max_depth: usize,
}

impl Default for DuplicateRequest {
    fn default() -> Self {
        Self {
            roots: Vec::new(),
            min_size: 1,
            include_hidden: false,
            max_files: MAX_FILES_DEFAULT,
            max_depth: MAX_DEPTH_DEFAULT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateFile {
    pub path: String,
    pub name: String,
    pub modified_ms: i64,
    pub is_symlink: bool,
    /// Shared identity for files that are hard links to the same inode
    /// (Unix; on Windows this is currently `None` and only path/content
    /// duplicates are reported).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hardlink_group: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub size: u64,
    pub sha256: String,
    pub files: Vec<DuplicateFile>,
    pub reclaimable_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateReport {
    pub groups: Vec<DuplicateGroup>,
    pub scanned_files: usize,
    pub hashed_files: usize,
    pub scanned_bytes: u64,
    pub reclaimable_bytes: u64,
    pub symlinks_skipped: usize,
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

fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

fn hardlink_key(meta: &fs::Metadata) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!("inode:{}:{}", meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

fn hash_file(path: &Path) -> Result<String, KestrelError> {
    let mut file = File::open(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; HASH_BUFFER];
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

pub fn find_duplicates(request: &DuplicateRequest) -> Result<DuplicateReport, KestrelError> {
    if request.roots.is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose at least one folder to search for duplicates.",
        ));
    }
    if request.roots.len() > 32 {
        return Err(KestrelError::invalid_input(
            "Duplicate search supports at most 32 root folders.",
        ));
    }
    let max_files = if request.max_files == 0 {
        MAX_FILES_DEFAULT
    } else {
        request.max_files.min(MAX_FILES_DEFAULT)
    };
    let max_depth = if request.max_depth == 0 {
        MAX_DEPTH_DEFAULT
    } else {
        request.max_depth.min(MAX_DEPTH_DEFAULT)
    };

    let mut by_size: BTreeMap<u64, Vec<(PathBuf, DuplicateFile)>> = BTreeMap::new();
    let mut scanned_files = 0usize;
    let mut scanned_bytes = 0u64;
    let mut symlinks_skipped = 0usize;
    let mut truncated = false;
    let mut warnings = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    for root_raw in &request.roots {
        let root = PathBuf::from(root_raw);
        let meta = match fs::symlink_metadata(&root) {
            Ok(meta) => meta,
            Err(error) => {
                warnings.push(format!(
                    "{}: {}",
                    root.display(),
                    KestrelError::from_io(&error, Some(&root)).message
                ));
                continue;
            }
        };
        if meta.file_type().is_symlink() {
            symlinks_skipped += 1;
            continue;
        }
        let mut stack: Vec<(PathBuf, usize)> = Vec::new();
        if meta.is_dir() {
            stack.push((root.clone(), 0));
        } else if meta.is_file() {
            let canonical = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
            if seen_paths.insert(canonical) && meta.len() >= request.min_size {
                scanned_files += 1;
                scanned_bytes += meta.len();
                let name = root
                    .file_name()
                    .map(|value| value.to_string_lossy().to_string())
                    .unwrap_or_default();
                by_size.entry(meta.len()).or_default().push((
                    root.clone(),
                    DuplicateFile {
                        path: root.to_string_lossy().to_string(),
                        name,
                        modified_ms: modified_ms(&meta),
                        is_symlink: false,
                        hardlink_group: hardlink_key(&meta),
                    },
                ));
            }
        }
        while let Some((dir, depth)) = stack.pop() {
            if truncated {
                break;
            }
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
                if scanned_files >= max_files {
                    truncated = true;
                    break;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if !request.include_hidden && is_hidden(&name) {
                    continue;
                }
                let path = entry.path();
                let Ok(file_meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if file_meta.file_type().is_symlink() {
                    symlinks_skipped += 1;
                    continue;
                }
                if file_meta.is_dir() {
                    if depth < max_depth {
                        stack.push((path, depth + 1));
                    }
                } else if file_meta.is_file() {
                    let canonical = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                    if !seen_paths.insert(canonical) {
                        continue;
                    }
                    scanned_files += 1;
                    scanned_bytes += file_meta.len();
                    if file_meta.len() >= request.min_size {
                        by_size.entry(file_meta.len()).or_default().push((
                            path.clone(),
                            DuplicateFile {
                                path: path.to_string_lossy().to_string(),
                                name,
                                modified_ms: modified_ms(&file_meta),
                                is_symlink: false,
                                hardlink_group: hardlink_key(&file_meta),
                            },
                        ));
                    }
                }
            }
        }
    }

    let mut groups = Vec::new();
    let mut hashed_files = 0usize;
    let mut reclaimable_bytes = 0u64;
    for (size, files) in by_size.into_iter().filter(|(_, files)| files.len() > 1) {
        let mut by_hash: HashMap<String, Vec<DuplicateFile>> = HashMap::new();
        for (path, file) in files {
            match hash_file(&path) {
                Ok(hash) => {
                    hashed_files += 1;
                    by_hash.entry(hash).or_default().push(file);
                }
                Err(error) => warnings.push(format!("{}: {}", path.display(), error.message)),
            }
        }
        for (sha256, mut matched) in by_hash {
            if matched.len() <= 1 {
                continue;
            }
            matched.sort_by_key(|a| a.path.to_lowercase());
            // Hard links to the same inode share one underlying file, so a
            // group spanning `N` distinct inodes can reclaim `(N - 1) * size`.
            let distinct = matched
                .iter()
                .enumerate()
                .map(|(index, file)| {
                    file.hardlink_group
                        .clone()
                        .unwrap_or_else(|| format!("path:{index}"))
                })
                .collect::<HashSet<_>>()
                .len();
            let effective_reclaimable = size.saturating_mul(distinct.saturating_sub(1) as u64);
            reclaimable_bytes += effective_reclaimable;
            groups.push(DuplicateGroup {
                size,
                sha256,
                files: matched,
                reclaimable_bytes: effective_reclaimable,
            });
        }
    }
    groups.sort_by(|a, b| {
        b.reclaimable_bytes
            .cmp(&a.reclaimable_bytes)
            .then_with(|| a.sha256.cmp(&b.sha256))
    });
    Ok(DuplicateReport {
        groups,
        scanned_files,
        hashed_files,
        scanned_bytes,
        reclaimable_bytes,
        symlinks_skipped,
        truncated,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_size_and_content_duplicates_and_skips_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        let c = dir.path().join("c.txt");
        let unique = dir.path().join("unique.txt");
        fs::write(&a, b"same content").unwrap();
        fs::write(&b, b"same content").unwrap();
        fs::write(&c, b"same content").unwrap();
        fs::write(&unique, b"different!!!").unwrap();
        let report = find_duplicates(&DuplicateRequest {
            roots: vec![dir.path().to_string_lossy().to_string()],
            ..DuplicateRequest::default()
        })
        .unwrap();
        assert_eq!(report.groups.len(), 1);
        assert_eq!(report.groups[0].files.len(), 3);
        assert_eq!(report.scanned_files, 4);
        assert_eq!(report.reclaimable_bytes, 24);
        assert_eq!(report.hashed_files, 4);
        assert!(report.warnings.is_empty());
    }

    #[test]
    fn deduplicates_overlapping_roots_and_respects_min_size() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("one.bin"), b"0123456789").unwrap();
        fs::write(sub.join("two.bin"), b"0123456789").unwrap();
        let report = find_duplicates(&DuplicateRequest {
            roots: vec![
                dir.path().to_string_lossy().to_string(),
                sub.to_string_lossy().to_string(),
            ],
            min_size: 20,
            ..DuplicateRequest::default()
        })
        .unwrap();
        assert_eq!(report.groups.len(), 0);
        assert_eq!(report.scanned_files, 2);

        let report = find_duplicates(&DuplicateRequest {
            roots: vec![
                dir.path().to_string_lossy().to_string(),
                sub.to_string_lossy().to_string(),
            ],
            ..DuplicateRequest::default()
        })
        .unwrap();
        assert_eq!(report.groups.len(), 1);
        assert_eq!(report.groups[0].files.len(), 2);
        assert_eq!(report.reclaimable_bytes, 10);
    }

    #[cfg(unix)]
    #[test]
    fn marks_hardlinks_and_reports_zero_extra_reclaimable() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        let link = dir.path().join("hard.txt");
        fs::write(&a, b"linked data").unwrap();
        fs::hard_link(&a, &link).unwrap();
        let sym = dir.path().join("sym.txt");
        symlink(&a, &sym).unwrap();
        let report = find_duplicates(&DuplicateRequest {
            roots: vec![dir.path().to_string_lossy().to_string()],
            ..DuplicateRequest::default()
        })
        .unwrap();
        assert_eq!(report.groups.len(), 1);
        assert_eq!(report.groups[0].files.len(), 2);
        assert!(report.groups[0]
            .files
            .iter()
            .all(|file| file.hardlink_group.is_some()));
        assert_eq!(report.reclaimable_bytes, 0);
        assert_eq!(report.symlinks_skipped, 1);
    }
}
