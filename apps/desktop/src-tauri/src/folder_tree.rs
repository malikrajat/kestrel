//! Developer helper: render a bounded, human-readable folder tree that can be
//! copied to the clipboard from the context menu.

use kestrel_core::path_rules::normalize_local_path;
use kestrel_core::{ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const DEFAULT_FOLDER_TREE_MAX_DEPTH: u32 = 5;
pub const DEFAULT_FOLDER_TREE_MAX_ENTRIES: u32 = 500;
pub const FOLDER_TREE_TRUNCATED_LINE: &str = "… (truncated)";

const SKIPPED_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderStructureResult {
    pub root_name: String,
    pub text: String,
    pub entries: u32,
    pub truncated: bool,
    pub max_depth: u32,
    pub max_entries: u32,
}

struct ScanState {
    entries: u32,
    max_entries: u32,
    max_depth: u32,
    truncated: bool,
}

struct ChildItem {
    name: String,
    path: std::path::PathBuf,
    is_dir: bool,
    is_symlink: bool,
}

fn dir_has_children(path: &Path) -> bool {
    fs::read_dir(path)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false)
}

fn list_children(dir: &Path) -> Vec<ChildItem> {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut items: Vec<ChildItem> = Vec::new();
    for item in read_dir.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        let path = item.path();
        let file_type = item.file_type().ok();
        let is_symlink = file_type.as_ref().is_some_and(|kind| kind.is_symlink());
        // Do not follow symlinks/junctions while expanding the tree (avoids
        // loops and accidental scans outside the chosen folder).
        let is_dir = !is_symlink && file_type.as_ref().is_some_and(|kind| kind.is_dir());
        items.push(ChildItem {
            name,
            path,
            is_dir,
            is_symlink,
        });
    }
    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    items
}

fn append_dir(
    dir: &Path,
    prefix: &str,
    depth: u32,
    lines: &mut Vec<String>,
    state: &mut ScanState,
) {
    if depth >= state.max_depth {
        if dir_has_children(dir) {
            state.truncated = true;
        }
        return;
    }
    let items = list_children(dir);
    let total = items.len();
    for (index, item) in items.into_iter().enumerate() {
        if state.entries >= state.max_entries {
            state.truncated = true;
            break;
        }
        state.entries += 1;
        let last = index + 1 == total;
        let connector = if last { "└── " } else { "├── " };
        let child_prefix = format!("{prefix}{}", if last { "    " } else { "│   " });
        if item.is_dir {
            if SKIPPED_DIRS.contains(&item.name.as_str()) {
                lines.push(format!("{prefix}{connector}{}/ (skipped)", item.name));
            } else {
                lines.push(format!("{prefix}{connector}{}/", item.name));
                append_dir(&item.path, &child_prefix, depth + 1, lines, state);
            }
        } else if item.is_symlink {
            lines.push(format!("{prefix}{connector}{} (symlink)", item.name));
        } else {
            lines.push(format!("{prefix}{connector}{}", item.name));
        }
    }
}

pub fn build_folder_structure(path: &str) -> Result<FolderStructureResult, KestrelError> {
    build_folder_structure_with_limits(
        path,
        DEFAULT_FOLDER_TREE_MAX_DEPTH,
        DEFAULT_FOLDER_TREE_MAX_ENTRIES,
    )
}

pub fn build_folder_structure_with_limits(
    path: &str,
    max_depth: u32,
    max_entries: u32,
) -> Result<FolderStructureResult, KestrelError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input("The folder path is empty."));
    }
    let normalized = normalize_local_path(trimmed)?;
    let root = Path::new(&normalized);
    let metadata = fs::metadata(root).map_err(|error| KestrelError::from_io(&error, Some(root)))?;
    if !metadata.is_dir() {
        return Err(
            KestrelError::new(ErrorCode::NotADirectory, "The location is not a folder.")
                .with_location(normalized),
        );
    }
    let root_name = root
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| normalized.clone());
    let header = if root_name.ends_with('/') || root_name.ends_with('\\') {
        root_name.clone()
    } else {
        format!("{root_name}/")
    };
    let max_depth = max_depth.max(1);
    let max_entries = max_entries.max(1);
    let mut state = ScanState {
        entries: 0,
        max_entries,
        max_depth,
        truncated: false,
    };
    let mut lines = vec![header];
    append_dir(root, "", 0, &mut lines, &mut state);
    if state.truncated {
        lines.push(FOLDER_TREE_TRUNCATED_LINE.to_string());
    }
    Ok(FolderStructureResult {
        root_name,
        text: lines.join("\n"),
        entries: state.entries,
        truncated: state.truncated,
        max_depth,
        max_entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_sorted_tree_and_skips_heavy_directories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("beta/nested")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git/objects")).unwrap();
        fs::write(root.join("alpha.txt"), "a").unwrap();
        fs::write(root.join("beta/nested/deep.txt"), "b").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "c").unwrap();
        fs::write(root.join(".git/objects/blob"), "d").unwrap();

        let result = build_folder_structure(&root.to_string_lossy()).unwrap();
        assert!(result.text.starts_with(&format!("{}/", result.root_name)));
        assert!(result.text.contains("├── beta/"));
        assert!(result.text.contains("│   └── nested/"));
        assert!(result.text.contains("│       └── deep.txt"));
        assert!(result.text.contains("node_modules/ (skipped)"));
        assert!(result.text.contains(".git/ (skipped)"));
        assert!(!result.text.contains("pkg/"));
        assert!(!result.text.contains("objects/"));
        assert!(result.text.contains("alpha.txt"));
        assert!(
            result.text.find("beta/").unwrap() < result.text.find("alpha.txt").unwrap(),
            "directories should sort before files"
        );
        assert!(!result.truncated);
        assert_eq!(result.entries, 6);
    }

    #[test]
    fn caps_entries_and_marks_truncation() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..10 {
            fs::write(dir.path().join(format!("file-{index:02}.txt")), "x").unwrap();
        }
        let result =
            build_folder_structure_with_limits(&dir.path().to_string_lossy(), 5, 4).unwrap();
        assert!(result.truncated);
        assert_eq!(result.entries, 4);
        assert!(result.text.ends_with(FOLDER_TREE_TRUNCATED_LINE));
        assert!(result.text.contains("file-00.txt"));
        assert!(!result.text.contains("file-09.txt"));
    }

    #[test]
    fn caps_depth_without_recursing_forever() {
        let dir = tempfile::tempdir().unwrap();
        let deep = dir.path().join("a/b/c/d/e");
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("leaf.txt"), "x").unwrap();
        let result =
            build_folder_structure_with_limits(&dir.path().to_string_lossy(), 2, 100).unwrap();
        assert!(result.truncated);
        assert!(result.text.contains("a/"));
        assert!(result.text.contains("b/"));
        assert!(!result.text.contains("leaf.txt"));
        assert!(result.text.ends_with(FOLDER_TREE_TRUNCATED_LINE));
    }

    #[test]
    fn rejects_missing_or_non_folder_paths() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, "x").unwrap();
        let err = build_folder_structure(&file.to_string_lossy()).unwrap_err();
        assert_eq!(err.code, ErrorCode::NotADirectory);
        let missing = dir.path().join("does-not-exist");
        let err = build_folder_structure(&missing.to_string_lossy()).unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);
        let err = build_folder_structure("  ").unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidInput);
    }
}
