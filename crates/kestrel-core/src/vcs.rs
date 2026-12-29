//! Read-only Git working-copy context, parsed straight from the repository's
//! own records (never by running `git`).
//!
//! Running a repository's configured tools just because a folder is open would
//! let any checked-out repository execute code through hooks, filters or
//! fsmonitor settings. This module therefore only reads `.git/HEAD`, operation
//! markers, and `.git/index`; nothing in the working copy is executed and no
//! Git objects are written.
//!
//! The context is intentionally honest about its limits:
//! - conflicts come from unmerged index stages (1/2/3);
//! - changed files are entries whose size or modification time no longer match
//!   the index cache (Git's own "stat dirty" fast path), or intent-to-add
//!   entries; content is not re-hashed;
//! - split indexes (`link` extension) are reported as unreadable instead of
//!   guessed;
//! - an index that is missing (for example a fresh `git init`) reports the
//!   branch and in-progress operation without per-item marks.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

/// Upper bound for any single Git metadata file read into memory.
const MAX_METADATA_BYTES: u64 = 256 * 1024;
/// Upper bound for `.git/index`; larger indexes are reported as unreadable.
const MAX_INDEX_BYTES: u64 = 128 * 1024 * 1024;

/// How an item in the current folder relates to the Git index.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VcsEntryStatus {
    /// Unmerged stages exist at or below this entry (for example a merge or
    /// rebase conflict).
    Conflicted,
    /// The working-tree file differs from the index's cached size or mtime.
    Changed,
}

/// The most specific reason for an entry's status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VcsEntryKind {
    /// Both sides changed the file (stages 2 and 3, or all three stages).
    BothModified,
    /// Ours is present, theirs was deleted.
    DeletedByThem,
    /// Theirs is present, ours was deleted.
    DeletedByUs,
    /// Both sides deleted the file (only the base stage remains).
    BothDeleted,
    /// A direct child file differs from the index cache.
    Modified,
    /// A folder that contains at least one conflicted file.
    ContainsConflicts,
    /// A folder that contains changed files but no conflicts.
    ContainsChanges,
}

/// One top-level item in the inspected folder that Git has something to say
/// about. Items with no mark are omitted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcsEntry {
    /// File or folder name directly inside the inspected folder.
    pub name: String,
    /// Worst status found at or below this name.
    pub status: VcsEntryStatus,
    /// Most specific reason for `status`.
    pub kind: VcsEntryKind,
    /// Conflicted index paths aggregated under this name.
    pub conflicts: u32,
    /// Stat-dirty index paths aggregated under this name.
    pub changes: u32,
}

/// Git context for one local folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcsContext {
    /// Working-copy root (without a Windows `\\?\` verbatim prefix).
    pub root: String,
    /// Display name of the working-copy folder.
    pub name: String,
    /// Current branch, short detached commit id, or the branch being rebased
    /// when `HEAD` is temporarily detached.
    pub branch: String,
    /// True when `HEAD` is detached and no operation supplied a branch name.
    pub detached: bool,
    /// In-progress operation: `merge`, `rebase`, `am`, `cherry-pick`, `revert`
    /// or `bisect`.
    pub operation: Option<String>,
    /// Current step for multi-step operations (`rebase`, `am`).
    pub operation_step: Option<u32>,
    /// Total steps for multi-step operations (`rebase`, `am`).
    pub operation_total: Option<u32>,
    /// Entries directly inside the inspected folder that carry a mark, sorted
    /// by name.
    pub entries: Vec<VcsEntry>,
    /// Number of entries marked `Conflicted`.
    pub conflict_count: u32,
    /// Number of entries marked `Changed`.
    pub changed_count: u32,
    /// False when an index exists but could not be parsed (unsupported format,
    /// split index, truncated file, unreadable bytes). Branch and operation
    /// fields are still reported.
    pub index_readable: bool,
    /// True when the index has no entry, or the inspected folder itself is not
    /// readable.
    pub index_present: bool,
}

#[derive(Debug, Clone)]
struct IndexRecord {
    path: String,
    stage: u8,
    size: u32,
    mtime_sec: u32,
    mode: u32,
    skip_worktree: bool,
    intent_to_add: bool,
    assume_valid: bool,
}

#[derive(Debug, Clone)]
struct ParsedIndex {
    records: Vec<IndexRecord>,
    shared_index: bool,
}

/// Inspects `start`, walking up to the nearest Git working copy.
///
/// Returns `None` when `start` is not on disk or is not inside a Git working
/// copy (a bare repository is not a working copy). I/O problems reading
/// optional metadata are treated as absent marks rather than errors.
pub fn inspect(start: &Path) -> Option<VcsContext> {
    let (root, git_dir) = find_working_copy(start)?;
    let start_canonical = fs::canonicalize(start).ok()?;
    let root_canonical = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
    let relative_dir = start_canonical
        .strip_prefix(&root_canonical)
        .ok()
        .map(normalize_relative_dir)
        .unwrap_or_default();

    let operation = detect_operation(&git_dir);
    let (branch, detached) = detect_branch(&git_dir, operation.as_ref());

    let index_path = git_dir.join("index");
    let (index_present, index_readable, records, shared_index) = read_index(&index_path, &git_dir)
        .map_or(
            (index_path.is_file(), false, Vec::new(), false),
            |(records, shared)| (true, true, records, shared),
        );

    let mut aggregated: BTreeMap<String, VcsEntry> = BTreeMap::new();
    if index_readable && !shared_index {
        let mut conflicted: HashMap<String, u8> = HashMap::new();
        let mut stat_dirty: HashMap<String, ()> = HashMap::new();
        for record in &records {
            let rel = record.path.trim_start_matches("./");
            if rel.is_empty() || rel == ".git" || rel.starts_with(".git/") {
                continue;
            }
            if record.stage == 0 {
                if record.skip_worktree {
                    continue;
                }
                if record.intent_to_add || is_stat_dirty(record, &root) {
                    stat_dirty.insert(rel.to_string(), ());
                }
            } else {
                *conflicted.entry(rel.to_string()).or_insert(0) |= 1 << record.stage;
            }
        }

        // Conflicts win over changes for the same path.
        for (path, stages) in &conflicted {
            accumulate(&mut aggregated, path, &relative_dir, Some(*stages), false);
        }
        for path in stat_dirty.keys() {
            if !conflicted.contains_key(path) {
                accumulate(&mut aggregated, path, &relative_dir, None, true);
            }
        }
    }

    let entries: Vec<VcsEntry> = aggregated.into_values().collect();
    let conflict_count = entries
        .iter()
        .filter(|entry| entry.status == VcsEntryStatus::Conflicted)
        .count() as u32;
    let changed_count = entries
        .iter()
        .filter(|entry| entry.status == VcsEntryStatus::Changed)
        .count() as u32;

    Some(VcsContext {
        root: display_path(&root_canonical),
        name: root_canonical
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| display_path(&root_canonical)),
        branch,
        detached,
        operation: operation.as_ref().map(|op| op.name.to_string()),
        operation_step: operation.as_ref().and_then(|op| op.step),
        operation_total: operation.as_ref().and_then(|op| op.total),
        entries,
        conflict_count,
        changed_count,
        index_readable,
        index_present,
    })
}

/// Adds `path` (repository-relative, `/` separated) to the top-level entry it
/// belongs to inside `relative_dir`.
fn accumulate(
    aggregated: &mut BTreeMap<String, VcsEntry>,
    path: &str,
    relative_dir: &str,
    conflict_stages: Option<u8>,
    changed: bool,
) {
    let inside = if relative_dir.is_empty() {
        Some(path)
    } else {
        path.strip_prefix(relative_dir)
            .and_then(|rest| rest.strip_prefix('/'))
    };
    let Some(inside) = inside else {
        return;
    };
    if inside.is_empty() {
        return;
    }
    let mut parts = inside.splitn(2, '/');
    let Some(name) = parts.next() else {
        return;
    };
    if name.is_empty() {
        return;
    }
    let nested = parts.next().is_some();

    let entry = aggregated
        .entry(name.to_string())
        .or_insert_with(|| VcsEntry {
            name: name.to_string(),
            status: VcsEntryStatus::Changed,
            kind: if nested {
                VcsEntryKind::ContainsChanges
            } else {
                VcsEntryKind::Modified
            },
            conflicts: 0,
            changes: 0,
        });

    if let Some(stages) = conflict_stages {
        entry.conflicts = entry.conflicts.saturating_add(1);
        if !nested {
            entry.status = VcsEntryStatus::Conflicted;
            entry.kind = conflict_kind(stages);
        } else {
            // A conflicted file below a folder always makes the folder a
            // conflict, whatever else is aggregated under it.
            entry.status = VcsEntryStatus::Conflicted;
            entry.kind = VcsEntryKind::ContainsConflicts;
        }
    } else if changed {
        entry.changes = entry.changes.saturating_add(1);
        if entry.status != VcsEntryStatus::Conflicted {
            entry.status = VcsEntryStatus::Changed;
            entry.kind = if nested {
                VcsEntryKind::ContainsChanges
            } else {
                VcsEntryKind::Modified
            };
        }
    }
}

fn conflict_kind(stages: u8) -> VcsEntryKind {
    let ours = stages & (1 << 2) != 0;
    let theirs = stages & (1 << 3) != 0;
    match (ours, theirs) {
        (true, true) => VcsEntryKind::BothModified,
        (true, false) => VcsEntryKind::DeletedByThem,
        (false, true) => VcsEntryKind::DeletedByUs,
        (false, false) => VcsEntryKind::BothDeleted,
    }
}

fn normalize_relative_dir(path: &Path) -> String {
    let parts: Vec<String> = path
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    parts.join("/")
}

fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.into_owned()
    }
}

/// Finds the nearest ancestor of `start` that is a Git working copy.
fn find_working_copy(start: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut current = Some(start);
    while let Some(dir) = current {
        if let Some(git_dir) = git_dir_at(dir) {
            return Some((dir.to_path_buf(), git_dir));
        }
        current = dir.parent();
    }
    None
}

fn git_dir_at(dir: &Path) -> Option<PathBuf> {
    let dot_git = find_dot_git(dir)?;
    let metadata = fs::metadata(&dot_git).ok()?;
    let git_dir = if metadata.is_dir() {
        dot_git
    } else if metadata.is_file() {
        let text = read_small_text(&dot_git, 8 * 1024)?;
        let first = text.lines().next()?.trim();
        let rest = first.strip_prefix("gitdir:")?.trim();
        if rest.is_empty() {
            return None;
        }
        let candidate = Path::new(rest);
        if candidate.is_absolute() {
            candidate.to_path_buf()
        } else {
            dir.join(candidate)
        }
    } else {
        return None;
    };
    if git_dir.join("HEAD").is_file() {
        Some(git_dir)
    } else {
        None
    }
}

fn find_dot_git(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join(".git");
    if fs::symlink_metadata(&direct).is_ok() {
        return Some(direct);
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case(".git")
        {
            return Some(entry.path());
        }
    }
    None
}

#[derive(Debug)]
struct OperationInfo {
    name: &'static str,
    step: Option<u32>,
    total: Option<u32>,
}

fn detect_operation(git_dir: &Path) -> Option<OperationInfo> {
    let rebase_merge = git_dir.join("rebase-merge");
    if rebase_merge.is_dir() {
        return Some(OperationInfo {
            name: "rebase",
            step: read_u32(&rebase_merge.join("msgnum")),
            total: read_u32(&rebase_merge.join("end")),
        });
    }
    let rebase_apply = git_dir.join("rebase-apply");
    if rebase_apply.is_dir() {
        let applying = rebase_apply.join("applying").is_file();
        return Some(OperationInfo {
            name: if applying { "am" } else { "rebase" },
            step: read_u32(&rebase_apply.join("next")),
            total: read_u32(&rebase_apply.join("last")),
        });
    }
    if git_dir.join("MERGE_HEAD").is_file() {
        return Some(OperationInfo {
            name: "merge",
            step: None,
            total: None,
        });
    }
    if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        return Some(OperationInfo {
            name: "cherry-pick",
            step: None,
            total: None,
        });
    }
    if git_dir.join("REVERT_HEAD").is_file() {
        return Some(OperationInfo {
            name: "revert",
            step: None,
            total: None,
        });
    }
    if git_dir.join("BISECT_LOG").is_file() {
        return Some(OperationInfo {
            name: "bisect",
            step: None,
            total: None,
        });
    }
    None
}

fn read_u32(path: &Path) -> Option<u32> {
    read_small_text(path, 64)?.trim().parse::<u32>().ok()
}

fn detect_branch(git_dir: &Path, operation: Option<&OperationInfo>) -> (String, bool) {
    let operation_branch = operation.and_then(|op| match op.name {
        "rebase" => read_rebase_head(git_dir, op.name),
        _ => None,
    });
    let head = read_small_text(&git_dir.join("HEAD"), 1024)
        .map(|text| text.trim().to_string())
        .unwrap_or_default();
    if let Some(reference) = head.strip_prefix("ref:") {
        let reference = reference.trim();
        if let Some(branch) = reference.strip_prefix("refs/heads/") {
            return (branch.to_string(), false);
        }
        if let Some(branch) = operation_branch {
            return (branch, true);
        }
        return (reference.to_string(), false);
    }
    if !head.is_empty() && head.chars().all(|ch| ch.is_ascii_hexdigit()) {
        if let Some(branch) = operation_branch {
            return (branch, false);
        }
        return (head.chars().take(8).collect(), true);
    }
    if let Some(branch) = operation_branch {
        return (branch, false);
    }
    ("HEAD".to_string(), false)
}

/// Reads the branch being rebased from `rebase-merge/head-name` or
/// `rebase-apply/head-name`.
fn read_rebase_head(git_dir: &Path, operation: &str) -> Option<String> {
    let dir = if operation == "rebase" {
        let merge = git_dir.join("rebase-merge");
        if merge.is_dir() {
            merge
        } else {
            git_dir.join("rebase-apply")
        }
    } else {
        return None;
    };
    let text = read_small_text(&dir.join("head-name"), 1024)?;
    let value = text.trim();
    let short = value
        .strip_prefix("refs/heads/")
        .or_else(|| value.strip_prefix("refs/"))
        .unwrap_or(value);
    (!short.is_empty()).then(|| short.to_string())
}

fn read_small_text(path: &Path, limit: u64) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    let mut buffer = Vec::new();
    file.take(limit.min(MAX_METADATA_BYTES))
        .read_to_end(&mut buffer)
        .ok()?;
    Some(String::from_utf8_lossy(&buffer).trim().to_string())
}

/// Result of reading `.git/index`.
type IndexRead = (Vec<IndexRecord>, bool);

fn read_index(index_path: &Path, git_dir: &Path) -> Result<IndexRead, ()> {
    if !index_path.is_file() {
        return Err(());
    }
    if looks_like_sha256_repo(git_dir) {
        return Err(());
    }
    let file = fs::File::open(index_path).map_err(|_| ())?;
    let metadata = file.metadata().map_err(|_| ())?;
    if metadata.len() > MAX_INDEX_BYTES {
        return Err(());
    }
    let mut data = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_INDEX_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|_| ())?;
    if data.len() as u64 > MAX_INDEX_BYTES {
        return Err(());
    }
    let parsed = parse_index(&data)?;
    if parsed.shared_index {
        return Err(());
    }
    Ok((parsed.records, false))
}

/// SHA-256 repositories use 32-byte object ids in the index; this parser only
/// understands the SHA-1 index layout, so refuse rather than misread it.
fn looks_like_sha256_repo(git_dir: &Path) -> bool {
    let config = git_dir.join("config");
    let Ok(text) = fs::read_to_string(config) else {
        return false;
    };
    let mut in_extensions = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_extensions = trimmed.eq_ignore_ascii_case("[extensions]");
            continue;
        }
        if in_extensions {
            if let Some((key, value)) = trimmed.split_once('=') {
                if key.trim().eq_ignore_ascii_case("objectformat")
                    && value.trim().eq_ignore_ascii_case("sha256")
                {
                    return true;
                }
            }
        }
    }
    false
}

fn parse_index(data: &[u8]) -> Result<ParsedIndex, ()> {
    if data.len() < 12 || &data[0..4] != b"DIRC" {
        return Err(());
    }
    let version = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
    if !(2..=4).contains(&version) {
        return Err(());
    }
    let count = u32::from_be_bytes([data[8], data[9], data[10], data[11]]) as usize;
    // Each entry needs at least 63 bytes in v2/v3; guard against absurd counts
    // before allocating.
    let minimum = count.checked_mul(64).ok_or(())?;
    if version < 4 && minimum > data.len().saturating_add(64) {
        return Err(());
    }
    let mut records = Vec::with_capacity(count.min(1_000_000));
    let mut pos = 12usize;
    let mut previous_path = String::new();

    for _ in 0..count {
        let start = pos;
        if data.len().saturating_sub(pos) < 62 {
            return Err(());
        }
        let header = &data[pos..pos + 62];
        let mtime_sec = u32::from_be_bytes([header[8], header[9], header[10], header[11]]);
        let mode = u32::from_be_bytes([header[24], header[25], header[26], header[27]]);
        let size = u32::from_be_bytes([header[36], header[37], header[38], header[39]]);
        let flags = u16::from_be_bytes([header[60], header[61]]);
        let extended = flags & 0x4000 != 0;
        let assume_valid = flags & 0x8000 != 0;
        let stage = ((flags >> 12) & 0x3) as u8;
        let name_len = (flags & 0x0fff) as usize;
        pos += 62;

        let mut skip_worktree = false;
        let mut intent_to_add = false;
        if extended {
            if version < 3 || data.len().saturating_sub(pos) < 2 {
                return Err(());
            }
            let ext_flags = u16::from_be_bytes([data[pos], data[pos + 1]]);
            pos += 2;
            skip_worktree = ext_flags & 0x4000 != 0;
            intent_to_add = ext_flags & 0x2000 != 0;
        }

        let (path, next_pos) = if version == 4 {
            let (strip, after_varint) = decode_varint(data, pos).ok_or(())?;
            let end = find_nul(data, after_varint).ok_or(())?;
            if strip > previous_path.len() {
                return Err(());
            }
            let keep = previous_path.len() - strip;
            let mut joined = String::with_capacity(keep + end - after_varint);
            joined.push_str(&previous_path[..keep]);
            joined.push_str(&String::from_utf8_lossy(&data[after_varint..end]));
            (joined, end + 1)
        } else {
            let name_end = if name_len == 0x0fff {
                find_nul(data, pos).ok_or(())?
            } else {
                let end = pos.checked_add(name_len).ok_or(())?;
                if end >= data.len() || data[end] != 0 {
                    return Err(());
                }
                end
            };
            let path = String::from_utf8_lossy(&data[pos..name_end]).into_owned();
            let used = name_end + 1 - start;
            let padded_start = start.checked_add((used + 7) & !7).ok_or(())?;
            (path, padded_start)
        };

        if next_pos > data.len() || (version == 4 && path.is_empty()) {
            return Err(());
        }
        if version == 4 {
            previous_path.clone_from(&path);
        }
        pos = next_pos;
        records.push(IndexRecord {
            path,
            stage,
            size,
            mtime_sec,
            mode,
            skip_worktree,
            intent_to_add,
            assume_valid,
        });
    }

    // Inspect extensions after the entries. A split index (`link`) keeps most
    // entries in a shared file we do not merge here, so report it explicitly.
    let mut shared_index = false;
    let mut cursor = pos;
    while data.len().saturating_sub(cursor) >= 8 {
        let signature = &data[cursor..cursor + 4];
        let size = u32::from_be_bytes([
            data[cursor + 4],
            data[cursor + 5],
            data[cursor + 6],
            data[cursor + 7],
        ]) as usize;
        cursor += 8;
        if signature == b"link" {
            shared_index = true;
        }
        let Some(next) = cursor.checked_add(size) else {
            break;
        };
        if next > data.len() {
            break;
        }
        cursor = next;
    }

    Ok(ParsedIndex {
        records,
        shared_index,
    })
}

fn find_nul(data: &[u8], from: usize) -> Option<usize> {
    data.get(from..)?
        .iter()
        .position(|byte| *byte == 0)
        .map(|offset| from + offset)
}

/// Git's offset-encoded variable-width integer used by index v4 path prefix
/// compression.
fn decode_varint(data: &[u8], mut pos: usize) -> Option<(usize, usize)> {
    let mut byte = *data.get(pos)?;
    pos += 1;
    let mut value = u64::from(byte & 0x7f);
    while byte & 0x80 != 0 {
        value = value.checked_add(1)?;
        byte = *data.get(pos)?;
        pos += 1;
        value = value.checked_shl(7)?.checked_add(u64::from(byte & 0x7f))?;
    }
    usize::try_from(value).ok().map(|value| (value, pos))
}

/// True when a stage-0 regular file's cached size or mtime no longer matches
/// the working tree. Directories (sparse index), symlinks and submodules are
/// left unmarked: comparing them needs Git's own object rules.
fn is_stat_dirty(record: &IndexRecord, root: &Path) -> bool {
    if record.assume_valid {
        return false;
    }
    let file_type = record.mode & 0o170000;
    if file_type != 0o100000 {
        return false;
    }
    if record.mtime_sec == 0 {
        return false;
    }
    let path = root.join(&record.path);
    let Ok(metadata) = fs::metadata(&path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    let length = metadata.len();
    if length <= u64::from(u32::MAX) && length != u64::from(record.size) {
        return true;
    }
    let Ok(modified) = metadata.modified() else {
        return false;
    };
    let Ok(since_epoch) = modified.duration_since(UNIX_EPOCH) else {
        return false;
    };
    let mtime_sec = since_epoch.as_secs();
    // A zero cached mtime on odd filesystems means "unknown"; do not guess.
    mtime_sec != u64::from(record.mtime_sec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    type TestEntry<'a> = (&'a str, u8, u32, u32, u32, &'a [u8]);

    fn write_index(version: u32, entries: &[TestEntry<'_>]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"DIRC");
        out.extend_from_slice(&version.to_be_bytes());
        out.extend_from_slice(&(entries.len() as u32).to_be_bytes());
        let mut previous = String::new();
        for (path, stage, size, mtime, mode, oid) in entries {
            let start = out.len();
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&mtime.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&mode.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&size.to_be_bytes());
            let mut hash = [0u8; 20];
            hash[..oid.len().min(20)].copy_from_slice(&oid[..oid.len().min(20)]);
            out.extend_from_slice(&hash);
            let name = path.as_bytes();
            let flags = ((*stage as u16 & 0x3) << 12) | (name.len().min(0x0fff) as u16);
            out.extend_from_slice(&flags.to_be_bytes());
            if version == 4 {
                let common = previous
                    .bytes()
                    .zip(name.iter().copied())
                    .take_while(|(left, right)| *left == *right)
                    .count()
                    .min(previous.len());
                let strip = previous.len() - common;
                let mut value = strip as u64;
                let mut encoded = Vec::new();
                encoded.push((value & 0x7f) as u8);
                value >>= 7;
                while value > 0 {
                    value -= 1;
                    encoded.push(0x80 | (value & 0x7f) as u8);
                    value >>= 7;
                }
                encoded.reverse();
                out.extend_from_slice(&encoded);
                out.extend_from_slice(&name[common..]);
                out.push(0);
                previous = path.to_string();
            } else {
                out.extend_from_slice(name);
                out.push(0);
                let used = out.len() - start;
                let padded = (used + 7) & !7;
                out.resize(start + padded, 0);
            }
        }
        out
    }

    #[test]
    fn parses_v2_entries_with_padding_and_stages() {
        let index = write_index(
            2,
            &[
                ("a.txt", 0, 3, 1_700_000_000, 0o100644, b"one"),
                ("dir/b.txt", 2, 10, 1_700_000_000, 0o100644, b"two"),
                ("dir/c.txt", 3, 12, 1_700_000_000, 0o100644, b"three"),
            ],
        );
        let parsed = parse_index(&index).unwrap();
        assert_eq!(parsed.records.len(), 3);
        assert_eq!(parsed.records[0].path, "a.txt");
        assert_eq!(parsed.records[1].stage, 2);
        assert_eq!(parsed.records[2].stage, 3);
        assert!(!parsed.shared_index);
    }

    #[test]
    fn parses_v2_long_names_using_terminator() {
        let long = format!("{}.txt", "a".repeat(5000));
        let index = write_index(2, &[(&long, 0, 1, 1, 0o100644, b"x")]);
        let parsed = parse_index(&index).unwrap();
        assert_eq!(parsed.records[0].path, long);
    }

    #[test]
    fn parses_v4_prefix_compression() {
        let index = write_index(
            4,
            &[
                ("a.txt", 0, 1, 1, 0o100644, b"1"),
                ("b.txt", 0, 1, 1, 0o100644, b"2"),
                ("crates/kestrel-core/src/lib.rs", 0, 1, 1, 0o100644, b"3"),
                ("crates/kestrel-core/src/vcs.rs", 0, 1, 1, 0o100644, b"4"),
            ],
        );
        let parsed = parse_index(&index).unwrap();
        let paths: Vec<&str> = parsed
            .records
            .iter()
            .map(|entry| entry.path.as_str())
            .collect();
        assert_eq!(
            paths,
            [
                "a.txt",
                "b.txt",
                "crates/kestrel-core/src/lib.rs",
                "crates/kestrel-core/src/vcs.rs"
            ]
        );
    }

    #[test]
    fn rejects_corrupt_and_split_indexes() {
        assert!(parse_index(b"not-an-index").is_err());
        assert!(parse_index(b"DIRC\x00\x00\x00\x09\x00\x00\x00\x00").is_err());
        let mut index = write_index(2, &[("a.txt", 0, 1, 1, 0o100644, b"1")]);
        index.extend_from_slice(b"link");
        index.extend_from_slice(&20u32.to_be_bytes());
        index.extend_from_slice(&[0u8; 20]);
        let parsed = parse_index(&index).unwrap();
        assert!(parsed.shared_index);
    }

    #[test]
    fn varint_round_trips_offset_encoding() {
        // Values encoded the way Git's index v4 writes them.
        for (bytes, expected) in [
            (&[0x00][..], 0usize),
            (&[0x7f][..], 127),
            (&[0x80, 0x00][..], 128),
            (&[0x80, 0x01][..], 129),
            (&[0xff, 0x7f][..], 16511),
            (&[0x80, 0x80, 0x00][..], 16512),
        ] {
            let (value, pos) = decode_varint(bytes, 0).unwrap();
            assert_eq!(value, expected, "{bytes:02x?}");
            assert_eq!(pos, bytes.len());
        }
    }

    #[test]
    fn accumulates_entries_for_the_inspected_folder() {
        let mut aggregated = BTreeMap::new();
        accumulate(
            &mut aggregated,
            "crates/kestrel-core/src/a.rs",
            "crates",
            Some(0b1100),
            false,
        );
        accumulate(
            &mut aggregated,
            "crates/kestrel-core/src/b.rs",
            "crates",
            None,
            true,
        );
        accumulate(&mut aggregated, "README.md", "crates", None, true);
        let entry = aggregated.get("kestrel-core").unwrap();
        assert_eq!(entry.status, VcsEntryStatus::Conflicted);
        assert_eq!(entry.kind, VcsEntryKind::ContainsConflicts);
        assert_eq!(entry.conflicts, 1);
        assert_eq!(entry.changes, 1);
        assert_eq!(aggregated.len(), 1);
    }

    #[test]
    fn conflict_kinds_follow_stage_presence() {
        assert_eq!(conflict_kind(0b1110), VcsEntryKind::BothModified);
        assert_eq!(conflict_kind(0b1100), VcsEntryKind::BothModified);
        assert_eq!(conflict_kind(0b0100), VcsEntryKind::DeletedByThem);
        assert_eq!(conflict_kind(0b1000), VcsEntryKind::DeletedByUs);
        assert_eq!(conflict_kind(0b0010), VcsEntryKind::BothDeleted);
    }

    fn git(dir: &Path, args: &[&str]) -> bool {
        Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .is_ok_and(|output| output.status.success())
    }

    fn git_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
    }

    fn init_repo(dir: &Path) -> bool {
        if !git_available() {
            return false;
        }
        git(dir, &["init", "-q", "-b", "main"])
            && git(dir, &["config", "user.name", "Kestrel Test"])
            && git(dir, &["config", "user.email", "test@example.invalid"])
            && git(dir, &["config", "commit.gpgsign", "false"])
            && git(dir, &["config", "core.autocrlf", "false"])
    }

    #[test]
    fn synthetic_merge_conflict_and_changed_entry_are_reported() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let git_dir = root.join(".git");
        fs::create_dir_all(git_dir.join("refs/heads")).unwrap();
        fs::write(git_dir.join("HEAD"), "ref: refs/heads/feature/conflicts\n").unwrap();
        fs::write(
            git_dir.join("MERGE_HEAD"),
            "0123456789012345678901234567890123456789\n",
        )
        .unwrap();
        fs::write(root.join("a.txt"), "changed content").unwrap();
        fs::write(root.join("b.txt"), "same").unwrap();
        fs::create_dir_all(root.join("dir/sub")).unwrap();
        fs::write(root.join("dir/conflict.txt"), "conflict").unwrap();
        let mtime = fs::metadata(root.join("a.txt"))
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as u32;
        let index = write_index(
            2,
            &[
                ("a.txt", 0, 3, mtime.wrapping_sub(500), 0o100644, b"old"),
                ("b.txt", 0, 4, mtime, 0o100644, b"same"),
                ("dir/conflict.txt", 2, 1, mtime, 0o100644, b"one"),
                ("dir/conflict.txt", 3, 1, mtime, 0o100644, b"two"),
                ("dir/sub/deep.txt", 3, 1, mtime, 0o100644, b"three"),
            ],
        );
        fs::write(git_dir.join("index"), &index).unwrap();

        let context = inspect(root).unwrap();
        assert_eq!(context.branch, "feature/conflicts");
        assert_eq!(context.operation.as_deref(), Some("merge"));
        assert!(context.index_readable);
        assert_eq!(context.conflict_count, 1);
        assert_eq!(context.changed_count, 1);
        let a = context
            .entries
            .iter()
            .find(|entry| entry.name == "a.txt")
            .unwrap();
        assert_eq!(a.status, VcsEntryStatus::Changed);
        assert_eq!(a.kind, VcsEntryKind::Modified);
        let dir = context
            .entries
            .iter()
            .find(|entry| entry.name == "dir")
            .unwrap();
        assert_eq!(dir.status, VcsEntryStatus::Conflicted);
        assert_eq!(dir.kind, VcsEntryKind::ContainsConflicts);
        assert_eq!(dir.conflicts, 2);
        assert!(context.entries.iter().all(|entry| entry.name != "b.txt"));
        assert!(context
            .entries
            .iter()
            .all(|entry| entry.name != "dir/conflict.txt"));

        // Inside `dir`, the unmerged file is reported directly and the deeper
        // conflict aggregates onto `sub`.
        let inner = inspect(&root.join("dir")).unwrap();
        let file = inner
            .entries
            .iter()
            .find(|entry| entry.name == "conflict.txt")
            .unwrap();
        assert_eq!(file.kind, VcsEntryKind::BothModified);
        let sub = inner
            .entries
            .iter()
            .find(|entry| entry.name == "sub")
            .unwrap();
        assert_eq!(sub.kind, VcsEntryKind::ContainsConflicts);
        assert_eq!(sub.conflicts, 1);
    }

    #[test]
    fn rebase_state_reads_branch_steps_and_unborn_head() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let git_dir = root.join(".git");
        fs::create_dir_all(git_dir.join("rebase-merge")).unwrap();
        fs::write(
            git_dir.join("HEAD"),
            "0123456789abcdef0123456789abcdef01234567\n",
        )
        .unwrap();
        fs::write(
            git_dir.join("rebase-merge/head-name"),
            "refs/heads/feature/rebase\n",
        )
        .unwrap();
        fs::write(git_dir.join("rebase-merge/msgnum"), "2\n").unwrap();
        fs::write(git_dir.join("rebase-merge/end"), "5\n").unwrap();
        fs::write(git_dir.join("index"), write_index(2, &[])).unwrap();

        let context = inspect(root).unwrap();
        assert_eq!(context.branch, "feature/rebase");
        assert!(!context.detached);
        assert_eq!(context.operation.as_deref(), Some("rebase"));
        assert_eq!(context.operation_step, Some(2));
        assert_eq!(context.operation_total, Some(5));
        assert!(context.index_readable);
        assert!(context.entries.is_empty());

        // A fresh `git init` (unborn branch, no index).
        let fresh = tempfile::tempdir().unwrap();
        fs::create_dir_all(fresh.path().join(".git")).unwrap();
        fs::write(fresh.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let context = inspect(fresh.path()).unwrap();
        assert_eq!(context.branch, "main");
        assert!(!context.index_present);
        assert!(!context.index_readable);
        assert_eq!(context.operation, None);
    }

    #[test]
    fn git_file_worktree_and_plain_folder_are_handled() {
        let temp = tempfile::tempdir().unwrap();
        let main = temp.path().join("main");
        let worktree = temp.path().join("worktree");
        let actual_git_dir = main.join("git-data/worktrees/feature");
        fs::create_dir_all(actual_git_dir.join("rebase-merge")).unwrap();
        fs::create_dir_all(&worktree).unwrap();
        fs::write(
            actual_git_dir.join("HEAD"),
            "ref: refs/heads/feature/worktree\n",
        )
        .unwrap();
        fs::write(
            actual_git_dir.join("rebase-merge/head-name"),
            "refs/heads/feature/worktree\n",
        )
        .unwrap();
        fs::write(actual_git_dir.join("rebase-merge/msgnum"), "1\n").unwrap();
        fs::write(actual_git_dir.join("rebase-merge/end"), "3\n").unwrap();
        fs::write(actual_git_dir.join("MERGE_HEAD"), "deadbeef\n").unwrap();
        fs::write(
            worktree.join(".git"),
            "gitdir: ../main/git-data/worktrees/feature\n",
        )
        .unwrap();

        let context = inspect(&worktree).unwrap();
        assert_eq!(context.branch, "feature/worktree");
        assert_eq!(context.operation.as_deref(), Some("rebase"));
        assert_eq!(context.operation_step, Some(1));
        assert_eq!(context.operation_total, Some(3));

        let plain = temp.path().join("plain");
        fs::create_dir_all(&plain).unwrap();
        assert!(inspect(&plain).is_none());
        assert!(inspect(&temp.path().join("missing")).is_none());
    }

    #[test]
    fn real_git_conflict_end_to_end_when_git_is_available() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("repo");
        fs::create_dir_all(&root).unwrap();
        if !init_repo(&root) {
            return;
        }
        fs::write(root.join("app.txt"), "base\n").unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/lib.txt"), "base lib\n").unwrap();
        assert!(git(&root, &["add", "."]));
        assert!(git(&root, &["commit", "-q", "-m", "base"]));
        assert!(git(&root, &["checkout", "-q", "-b", "feature"]));
        fs::write(root.join("app.txt"), "feature\n").unwrap();
        fs::write(root.join("src/lib.txt"), "feature lib\n").unwrap();
        assert!(git(&root, &["commit", "-q", "-am", "feature"]));
        assert!(git(&root, &["checkout", "-q", "main"]));
        fs::write(root.join("app.txt"), "main\n").unwrap();
        fs::write(root.join("src/lib.txt"), "main lib\n").unwrap();
        assert!(git(&root, &["commit", "-q", "-am", "main"]));
        // The merge is expected to fail with conflicts in both files.
        assert!(!git(&root, &["merge", "--no-edit", "feature"]));
        fs::write(root.join("src/untracked-change.txt"), "x").unwrap();

        let context = inspect(&root).unwrap();
        assert_eq!(context.branch, "main");
        assert_eq!(context.operation.as_deref(), Some("merge"));
        assert!(context.index_readable);
        assert_eq!(context.conflict_count, 2);
        let app = context
            .entries
            .iter()
            .find(|entry| entry.name == "app.txt")
            .unwrap();
        assert_eq!(app.status, VcsEntryStatus::Conflicted);
        assert_eq!(app.kind, VcsEntryKind::BothModified);
        let src = context
            .entries
            .iter()
            .find(|entry| entry.name == "src")
            .unwrap();
        assert_eq!(src.kind, VcsEntryKind::ContainsConflicts);

        // Real index v4 remains parseable.
        assert!(git(&root, &["update-index", "--index-version", "4"]));
        let v4 = inspect(&root).unwrap();
        assert!(v4.index_readable);
        let app_v4 = v4
            .entries
            .iter()
            .find(|entry| entry.name == "app.txt")
            .unwrap();
        assert_eq!(app_v4.status, VcsEntryStatus::Conflicted);
    }

    #[test]
    fn real_git_rebase_in_progress_is_reported() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("repo");
        fs::create_dir_all(&root).unwrap();
        if !init_repo(&root) {
            return;
        }
        fs::write(root.join("a.txt"), "base\n").unwrap();
        assert!(git(&root, &["add", "a.txt"]));
        assert!(git(&root, &["commit", "-q", "-m", "base"]));
        assert!(git(&root, &["checkout", "-q", "-b", "topic"]));
        fs::write(root.join("a.txt"), "topic\n").unwrap();
        assert!(git(&root, &["commit", "-q", "-am", "topic"]));
        assert!(git(&root, &["checkout", "-q", "main"]));
        fs::write(root.join("a.txt"), "main\n").unwrap();
        assert!(git(&root, &["commit", "-q", "-am", "main"]));
        assert!(git(&root, &["checkout", "-q", "topic"]));
        // Rebase stops on the conflicting commit.
        assert!(!git(&root, &["rebase", "main"]));

        let context = inspect(&root).unwrap();
        assert_eq!(context.operation.as_deref(), Some("rebase"));
        assert_eq!(context.branch, "topic");
        assert_eq!(context.operation_step, Some(1));
        assert_eq!(context.operation_total, Some(1));
        let app = context
            .entries
            .iter()
            .find(|entry| entry.name == "a.txt")
            .unwrap();
        assert_eq!(app.kind, VcsEntryKind::BothModified);
    }
}
