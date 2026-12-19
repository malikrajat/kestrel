//! Disk usage treemap data collector (item 14.05). Symlink-safe, hard-link
//! aware (Unix) and bounded so huge trees are truncated cleanly.

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const DEFAULT_MAX_ENTRIES: usize = 200_000;
const DEFAULT_MAX_DEPTH: usize = 32;
const MAX_CHILDREN_RETURNED: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DiskUsageRequest {
    pub root: String,
    pub max_entries: usize,
    pub max_depth: usize,
    pub include_hidden: bool,
}

impl Default for DiskUsageRequest {
    fn default() -> Self {
        Self {
            root: String::new(),
            max_entries: DEFAULT_MAX_ENTRIES,
            max_depth: DEFAULT_MAX_DEPTH,
            include_hidden: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsageNode {
    pub name: String,
    pub path: String,
    /// `folder` | `file` | `other`
    pub kind: String,
    pub size: u64,
    pub file_count: u64,
    pub folder_count: u64,
    pub truncated: bool,
    pub children: Vec<DiskUsageNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsageReport {
    pub root: DiskUsageNode,
    pub total_size: u64,
    pub total_files: u64,
    pub total_folders: u64,
    pub symlinks_skipped: usize,
    pub hardlinks_deduped: usize,
    pub truncated: bool,
    pub warnings: Vec<String>,
}

fn hardlink_key(meta: &fs::Metadata) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!("{}:{}", meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

pub fn scan_disk_usage(request: &DiskUsageRequest) -> Result<DiskUsageReport, KestrelError> {
    let root = PathBuf::from(request.root.trim());
    if request.root.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose a folder to analyze disk usage.",
        ));
    }
    let meta =
        fs::symlink_metadata(&root).map_err(|error| KestrelError::from_io(&error, Some(&root)))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(KestrelError::invalid_input(
            "Disk usage analysis requires a folder.",
        ));
    }
    let max_entries = if request.max_entries == 0 {
        DEFAULT_MAX_ENTRIES
    } else {
        request.max_entries.min(DEFAULT_MAX_ENTRIES)
    };
    let max_depth = if request.max_depth == 0 {
        DEFAULT_MAX_DEPTH
    } else {
        request.max_depth.min(DEFAULT_MAX_DEPTH)
    };

    let mut symlinks_skipped = 0usize;
    let mut hardlinks_deduped = 0usize;
    let mut truncated = false;
    let mut warnings = Vec::new();
    let mut seen_inodes: HashSet<String> = HashSet::new();
    let mut entries_seen = 0usize;

    // Depth-first recursion bounded by max_depth.
    #[allow(clippy::too_many_arguments)]
    fn walk(
        dir: &Path,
        depth: usize,
        max_depth: usize,
        include_hidden: bool,
        max_entries: usize,
        entries_seen: &mut usize,
        seen_inodes: &mut HashSet<String>,
        symlinks_skipped: &mut usize,
        hardlinks_deduped: &mut usize,
        truncated: &mut bool,
        warnings: &mut Vec<String>,
    ) -> DiskUsageNode {
        let mut node = DiskUsageNode {
            name: file_name(dir),
            path: dir.to_string_lossy().to_string(),
            kind: "folder".into(),
            size: 0,
            file_count: 0,
            folder_count: 0,
            truncated: false,
            children: Vec::new(),
        };
        let reader = match fs::read_dir(dir) {
            Ok(reader) => reader,
            Err(error) => {
                warnings.push(format!(
                    "{}: {}",
                    dir.display(),
                    KestrelError::from_io(&error, Some(dir)).message
                ));
                return node;
            }
        };
        let mut entries: Vec<_> = reader.flatten().collect();
        entries.sort_by(|a, b| {
            a.file_name()
                .to_string_lossy()
                .to_lowercase()
                .cmp(&b.file_name().to_string_lossy().to_lowercase())
        });
        for entry in entries {
            if *entries_seen >= max_entries {
                *truncated = true;
                node.truncated = true;
                break;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if !include_hidden && name.starts_with('.') {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                *symlinks_skipped += 1;
                continue;
            }
            *entries_seen += 1;
            if meta.is_dir() {
                node.folder_count += 1;
                if depth < max_depth {
                    let child = walk(
                        &path,
                        depth + 1,
                        max_depth,
                        include_hidden,
                        max_entries,
                        entries_seen,
                        seen_inodes,
                        symlinks_skipped,
                        hardlinks_deduped,
                        truncated,
                        warnings,
                    );
                    node.size = node.size.saturating_add(child.size);
                    node.file_count += child.file_count;
                    node.folder_count += child.folder_count;
                    if child.truncated {
                        node.truncated = true;
                    }
                    node.children.push(child);
                } else {
                    node.truncated = true;
                }
            } else if meta.is_file() {
                let mut counted = true;
                if let Some(key) = hardlink_key(&meta) {
                    if !seen_inodes.insert(key) {
                        counted = false;
                        *hardlinks_deduped += 1;
                    }
                }
                let size = if counted { meta.len() } else { 0 };
                node.size = node.size.saturating_add(size);
                node.file_count += 1;
                node.children.push(DiskUsageNode {
                    name,
                    path: path.to_string_lossy().to_string(),
                    kind: "file".into(),
                    size,
                    file_count: if counted { 1 } else { 0 },
                    folder_count: 0,
                    truncated: false,
                    children: Vec::new(),
                });
            }
        }
        node.children.sort_by(|a, b| {
            b.size
                .cmp(&a.size)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        if node.children.len() > MAX_CHILDREN_RETURNED {
            node.children.truncate(MAX_CHILDREN_RETURNED);
            node.truncated = true;
        }
        node
    }

    let mut root_node = walk(
        &root,
        0,
        max_depth,
        request.include_hidden,
        max_entries,
        &mut entries_seen,
        &mut seen_inodes,
        &mut symlinks_skipped,
        &mut hardlinks_deduped,
        &mut truncated,
        &mut warnings,
    );
    root_node.truncated = root_node.truncated || truncated;
    let _ = file_name(&root);
    let root_truncated = root_node.truncated;
    let report = DiskUsageReport {
        total_size: root_node.size,
        total_files: root_node.file_count,
        total_folders: root_node.folder_count,
        root: root_node,
        symlinks_skipped,
        hardlinks_deduped,
        truncated: truncated || root_truncated,
        warnings,
    };
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_sizes_hierarchy_and_dedupes_hardlinks() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub/deep")).unwrap();
        fs::write(dir.path().join("a.bin"), vec![0u8; 100]).unwrap();
        fs::write(dir.path().join("sub/b.bin"), vec![0u8; 50]).unwrap();
        fs::write(dir.path().join("sub/deep/c.bin"), vec![0u8; 25]).unwrap();
        let report = scan_disk_usage(&DiskUsageRequest {
            root: dir.path().to_string_lossy().to_string(),
            ..DiskUsageRequest::default()
        })
        .unwrap();
        assert_eq!(report.total_size, 175);
        assert_eq!(report.total_files, 3);
        assert_eq!(report.total_folders, 2);
        assert_eq!(report.root.children.len(), 2);
        let sub = report
            .root
            .children
            .iter()
            .find(|child| child.name == "sub")
            .unwrap();
        assert_eq!(sub.size, 75);
        let deep = sub
            .children
            .iter()
            .find(|child| child.name == "deep")
            .unwrap();
        assert_eq!(deep.size, 25);
        #[cfg(unix)]
        {
            let link = dir.path().join("hard.bin");
            fs::hard_link(dir.path().join("a.bin"), &link).unwrap();
            let report = scan_disk_usage(&DiskUsageRequest {
                root: dir.path().to_string_lossy().to_string(),
                ..DiskUsageRequest::default()
            })
            .unwrap();
            assert_eq!(report.total_size, 175);
            assert_eq!(report.hardlinks_deduped, 1);
        }
    }

    #[test]
    fn respects_max_depth_and_rejects_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("one/two")).unwrap();
        fs::write(dir.path().join("one/two/file.bin"), vec![0u8; 10]).unwrap();
        let report = scan_disk_usage(&DiskUsageRequest {
            root: dir.path().to_string_lossy().to_string(),
            max_depth: 1,
            ..DiskUsageRequest::default()
        })
        .unwrap();
        assert!(report.truncated);
        let file = dir.path().join("single.txt");
        fs::write(&file, b"x").unwrap();
        assert!(scan_disk_usage(&DiskUsageRequest {
            root: file.to_string_lossy().to_string(),
            ..DiskUsageRequest::default()
        })
        .is_err());
    }
}
