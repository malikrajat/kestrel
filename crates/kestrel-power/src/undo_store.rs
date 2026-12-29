//! Persistent undo store for Phase 14 power actions (exact-byte file restore,
//! rename reversal and removal of created files).

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RECORDS: usize = 30;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePair {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoRecord {
    pub id: String,
    /// `replaceFile` | `rename` | `removeCreated` | `restoreFiles`
    pub kind: String,
    pub label: String,
    pub created_ms: i64,
    pub target: Option<String>,
    pub backup: Option<String>,
    #[serde(default)]
    pub renames: Vec<RenamePair>,
    #[serde(default)]
    pub paths: Vec<String>,
    /// For `restoreFiles`: original locations paired with backup files.
    #[serde(default)]
    pub backups: Vec<RenamePair>,
    /// Directories created by a folder-sync action, removed on undo when empty.
    #[serde(default)]
    pub created_dirs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoResult {
    pub id: String,
    pub kind: String,
    pub restored: usize,
    pub message: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UndoIndex {
    records: Vec<UndoRecord>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("p{}-{}", std::process::id(), nanos)
}

/// A small persistent undo store rooted in the app cache directory.
pub struct UndoStore {
    dir: PathBuf,
}

impl UndoStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join("index.json")
    }

    fn load_index(&self) -> UndoIndex {
        fs::read_to_string(self.index_path())
            .ok()
            .and_then(|text| serde_json::from_str::<UndoIndex>(&text).ok())
            .unwrap_or_default()
    }

    fn save_index(&self, records: &[UndoRecord]) -> Result<(), KestrelError> {
        fs::create_dir_all(&self.dir)
            .map_err(|error| KestrelError::from_io(&error, Some(&self.dir)))?;
        let json = serde_json::to_string_pretty(&UndoIndex {
            records: records.to_vec(),
        })
        .map_err(|error| {
            KestrelError::internal("Could not serialize undo index.").with_detail(error.to_string())
        })?;
        let target = self.index_path();
        let temp = self.dir.join("index.json.tmp");
        fs::write(&temp, json).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        fs::rename(&temp, &target).map_err(|error| KestrelError::from_io(&error, Some(&target)))
    }

    fn push(&self, record: UndoRecord) -> Result<(), KestrelError> {
        let mut index = self.load_index();
        index.records.retain(|item| item.id != record.id);
        index.records.push(record);
        while index.records.len() > MAX_RECORDS {
            let removed = index.records.remove(0);
            if let Some(backup) = removed.backup {
                let _ = fs::remove_file(backup);
            }
            for pair in removed.backups {
                let _ = fs::remove_file(pair.to);
            }
        }
        self.save_index(&index.records)
    }

    /// Backs up `target` (if it exists) and atomically replaces it with
    /// `bytes`. Returns an undo id when a backup was created.
    pub fn replace_file(
        &self,
        target: &Path,
        bytes: &[u8],
        label: &str,
    ) -> Result<Option<String>, KestrelError> {
        fs::create_dir_all(&self.dir)
            .map_err(|error| KestrelError::from_io(&error, Some(&self.dir)))?;
        let id = new_id();
        let had_original = target.exists();
        let mut backup_path: Option<PathBuf> = None;
        if had_original {
            let backup = self.dir.join(format!("{id}.bak"));
            fs::copy(target, &backup)
                .map_err(|error| KestrelError::from_io(&error, Some(target)))?;
            backup_path = Some(backup);
        }
        write_atomic(target, bytes)?;
        if had_original {
            let record = UndoRecord {
                id: id.clone(),
                kind: "replaceFile".into(),
                label: label.to_string(),
                created_ms: now_ms(),
                target: Some(target.to_string_lossy().to_string()),
                backup: backup_path.map(|path| path.to_string_lossy().to_string()),
                renames: Vec::new(),
                paths: Vec::new(),
                backups: Vec::new(),
                created_dirs: Vec::new(),
            };
            self.push(record)?;
            Ok(Some(id))
        } else {
            Ok(None)
        }
    }

    /// Writes `bytes` to `target` and records a join action. Undo removes (or
    /// restores, if it existed) the joined file and moves any part backups
    /// (`pairs[*].to` -> `pairs[*].from`) back into place.
    pub fn record_join(
        &self,
        target: &Path,
        bytes: &[u8],
        pairs: Vec<RenamePair>,
        label: &str,
    ) -> Result<String, KestrelError> {
        fs::create_dir_all(&self.dir)
            .map_err(|error| KestrelError::from_io(&error, Some(&self.dir)))?;
        let id = new_id();
        let had_original = target.exists();
        let mut backup_path: Option<PathBuf> = None;
        if had_original {
            let backup = self.dir.join(format!("{id}.bak"));
            fs::copy(target, &backup)
                .map_err(|error| KestrelError::from_io(&error, Some(target)))?;
            backup_path = Some(backup);
        }
        write_atomic(target, bytes)?;
        let record = UndoRecord {
            id: id.clone(),
            kind: "join".into(),
            label: label.to_string(),
            created_ms: now_ms(),
            target: Some(target.to_string_lossy().to_string()),
            backup: backup_path.map(|path| path.to_string_lossy().to_string()),
            renames: pairs,
            paths: Vec::new(),
            backups: Vec::new(),
            created_dirs: Vec::new(),
        };
        self.push(record)?;
        Ok(id)
    }

    /// Records a batch of completed renames (`from` was renamed onto `to`).
    pub fn record_rename(
        &self,
        pairs: Vec<RenamePair>,
        label: &str,
    ) -> Result<String, KestrelError> {
        let id = new_id();
        let record = UndoRecord {
            id: id.clone(),
            kind: "rename".into(),
            label: label.to_string(),
            created_ms: now_ms(),
            target: None,
            backup: None,
            renames: pairs,
            paths: Vec::new(),
            backups: Vec::new(),
            created_dirs: Vec::new(),
        };
        self.push(record)?;
        Ok(id)
    }

    /// Records files/directories created by an action so undo can remove them.
    pub fn record_created(&self, paths: Vec<String>, label: &str) -> Result<String, KestrelError> {
        let id = new_id();
        let record = UndoRecord {
            id: id.clone(),
            kind: "removeCreated".into(),
            label: label.to_string(),
            created_ms: now_ms(),
            target: None,
            backup: None,
            renames: Vec::new(),
            paths,
            backups: Vec::new(),
            created_dirs: Vec::new(),
        };
        self.push(record)?;
        Ok(id)
    }

    /// Copies `source` into the undo directory and returns the backup pair
    /// `(original_path, backup_path)`. Callers must record the returned pairs
    /// with [`Self::record_folder_sync`] so undo/prune can restore or clean
    /// them; unrecorded backups are pruned as orphans after one hour.
    pub fn stage_backup(&self, source: &Path) -> Result<RenamePair, KestrelError> {
        fs::create_dir_all(&self.dir)
            .map_err(|error| KestrelError::from_io(&error, Some(&self.dir)))?;
        let backup = self.dir.join(format!("{}.bak", new_id()));
        fs::copy(source, &backup).map_err(|error| KestrelError::from_io(&error, Some(source)))?;
        Ok(RenamePair {
            from: source.to_string_lossy().to_string(),
            to: backup.to_string_lossy().to_string(),
        })
    }

    /// Records a folder-sync apply. Undo deletes newly created files, removes
    /// created directories when empty, and restores overwritten files from
    /// their backup copies.
    pub fn record_folder_sync(
        &self,
        created_files: Vec<String>,
        created_dirs: Vec<String>,
        backups: Vec<RenamePair>,
        label: &str,
    ) -> Result<String, KestrelError> {
        let id = new_id();
        let record = UndoRecord {
            id: id.clone(),
            kind: "folderSync".into(),
            label: label.to_string(),
            created_ms: now_ms(),
            target: None,
            backup: None,
            renames: Vec::new(),
            paths: created_files,
            backups,
            created_dirs,
        };
        self.push(record)?;
        Ok(id)
    }

    pub fn list(&self) -> Vec<UndoRecord> {
        self.load_index().records
    }

    /// Removes undo records older than `max_age_ms` (and their backup files).
    /// Also deletes orphaned backup files not referenced by the index.
    /// Returns the number of expired records removed.
    pub fn prune_expired(&self, max_age_ms: i64) -> usize {
        let index = self.load_index();
        let cutoff = now_ms().saturating_sub(max_age_ms.max(0));
        let before = index.records.len();
        let mut kept = Vec::with_capacity(index.records.len());
        for record in index.records {
            if record.created_ms >= cutoff {
                kept.push(record);
                continue;
            }
            if let Some(backup) = &record.backup {
                let _ = fs::remove_file(backup);
            }
            for pair in &record.backups {
                let _ = fs::remove_file(&pair.to);
            }
        }
        let removed = before.saturating_sub(kept.len());
        if removed > 0 {
            let _ = self.save_index(&kept);
        }
        // Clean orphaned backup files left by a crash between writing a copy
        // and updating the index (only files older than one hour).
        let referenced: std::collections::HashSet<String> = kept
            .iter()
            .flat_map(|record| {
                record
                    .backup
                    .iter()
                    .cloned()
                    .chain(record.backups.iter().map(|pair| pair.to.clone()))
            })
            .collect();
        if let Ok(entries) = fs::read_dir(&self.dir) {
            let now = now_ms();
            for entry in entries.flatten() {
                let path = entry.path();
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                let is_backup = path.extension().and_then(|e| e.to_str()) == Some("bak")
                    || name == "index.json.tmp";
                if !is_backup || referenced.contains(&path.to_string_lossy().to_string()) {
                    continue;
                }
                let old = entry
                    .metadata()
                    .ok()
                    .and_then(|meta| meta.modified().ok())
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|age| now.saturating_sub(age.as_millis() as i64) > 3_600_000)
                    .unwrap_or(false);
                if old {
                    let _ = fs::remove_file(&path);
                }
            }
        }
        removed
    }

    pub fn undo(&self, id: &str) -> Result<UndoResult, KestrelError> {
        let mut index = self.load_index();
        let Some(position) = index.records.iter().position(|record| record.id == id) else {
            return Err(KestrelError::not_found(
                "That power action is no longer available to undo.",
            ));
        };
        let record = index.records[position].clone();
        let restored = match record.kind.as_str() {
            "replaceFile" => {
                let Some(target) = record.target.as_deref() else {
                    return Err(KestrelError::internal("Undo record has no target."));
                };
                let Some(backup) = record.backup.as_deref() else {
                    return Err(KestrelError::internal("Undo record has no backup."));
                };
                let bytes = fs::read(backup)
                    .map_err(|error| KestrelError::from_io(&error, Some(Path::new(backup))))?;
                write_atomic(Path::new(target), &bytes)?;
                let _ = fs::remove_file(backup);
                1
            }
            "join" => {
                let mut restored = 0usize;
                if let Some(target) = record.target.as_deref() {
                    if let Some(backup) = record.backup.as_deref() {
                        let bytes = fs::read(backup).map_err(|error| {
                            KestrelError::from_io(&error, Some(Path::new(backup)))
                        })?;
                        write_atomic(Path::new(target), &bytes)?;
                        let _ = fs::remove_file(backup);
                    } else {
                        match fs::remove_file(target) {
                            Ok(()) => {}
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                            Err(error) => {
                                return Err(KestrelError::from_io(&error, Some(Path::new(target))))
                            }
                        }
                    }
                    restored += 1;
                }
                for pair in record.renames.iter().rev() {
                    fs::rename(&pair.to, &pair.from).map_err(|error| {
                        KestrelError::from_io(&error, Some(Path::new(&pair.from)))
                    })?;
                    restored += 1;
                }
                restored
            }
            "rename" => {
                // Move in reverse order; use a temporary stage to support swaps.
                let mut staged: Vec<(String, String)> = Vec::new();
                for (index, pair) in record.renames.iter().enumerate().rev() {
                    let temp = format!("{}.kestrel-undo-{index}.tmp", pair.to);
                    fs::rename(&pair.to, &temp).map_err(|error| {
                        KestrelError::from_io(&error, Some(Path::new(&pair.to)))
                    })?;
                    staged.push((temp, pair.from.clone()));
                }
                for (temp, from) in staged.into_iter().rev() {
                    fs::rename(&temp, &from)
                        .map_err(|error| KestrelError::from_io(&error, Some(Path::new(&from))))?;
                }
                record.renames.len()
            }
            "removeCreated" => {
                let mut removed = 0usize;
                for path in record.paths.iter().rev() {
                    let p = Path::new(path);
                    let meta = fs::symlink_metadata(p);
                    let result = match meta {
                        Ok(meta) if meta.is_dir() => fs::remove_dir_all(p),
                        Ok(_) => fs::remove_file(p),
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                        Err(error) => Err(error),
                    };
                    result.map_err(|error| KestrelError::from_io(&error, Some(p)))?;
                    removed += 1;
                }
                removed
            }
            "folderSync" => {
                let mut restored = 0usize;
                for path in record.paths.iter().rev() {
                    let p = Path::new(path);
                    match fs::remove_file(p) {
                        Ok(()) => restored += 1,
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => {
                            return Err(KestrelError::from_io(&error, Some(p)));
                        }
                    }
                }
                for pair in &record.backups {
                    let backup = Path::new(&pair.to);
                    let original = Path::new(&pair.from);
                    if backup.is_file() {
                        let bytes = fs::read(backup)
                            .map_err(|error| KestrelError::from_io(&error, Some(backup)))?;
                        write_atomic(original, &bytes)?;
                        let _ = fs::remove_file(backup);
                        restored += 1;
                    }
                }
                for dir in record.created_dirs.iter().rev() {
                    // Non-empty or already removed directories are kept.
                    if fs::remove_dir(dir).is_ok() {
                        restored += 1;
                    }
                }
                restored
            }
            other => {
                return Err(KestrelError::unsupported(format!(
                    "Undo kind '{other}' is not supported."
                )))
            }
        };
        index.records.remove(position);
        self.save_index(&index.records)?;
        Ok(UndoResult {
            id: id.to_string(),
            kind: record.kind.clone(),
            restored,
            message: format!("Undid {}", record.label),
        })
    }
}

/// Writes bytes to a temporary sibling and renames it over `target`.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), KestrelError> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
        }
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp_name = format!(
        ".kestrel-{}-{nanos}.tmp",
        target
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".into())
    );
    let temp = target
        .parent()
        .map(|parent| parent.join(&temp_name))
        .unwrap_or_else(|| PathBuf::from(&temp_name));
    {
        let mut file =
            fs::File::create(&temp).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        file.write_all(bytes)
            .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        file.sync_all()
            .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
    }
    if let Err(error) = fs::rename(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(KestrelError::from_io(&error, Some(target)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replace_file_backs_up_and_undo_restores_exact_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let target = dir.path().join("doc.txt");
        fs::write(&target, b"original").unwrap();
        let id = store
            .replace_file(&target, b"updated", "Edit doc")
            .unwrap()
            .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"updated");
        let result = store.undo(&id).unwrap();
        assert_eq!(result.restored, 1);
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert!(store.undo(&id).is_err());
    }

    #[test]
    fn prune_expired_removes_old_records_and_backups_only() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let old_target = dir.path().join("old.txt");
        let fresh_target = dir.path().join("fresh.txt");
        fs::write(&old_target, b"old").unwrap();
        fs::write(&fresh_target, b"fresh").unwrap();
        let old_id = store
            .replace_file(&old_target, b"changed-old", "Old")
            .unwrap()
            .unwrap();
        let fresh_id = store
            .replace_file(&fresh_target, b"changed-fresh", "Fresh")
            .unwrap()
            .unwrap();
        {
            let mut index = store.load_index();
            for record in &mut index.records {
                if record.id == old_id {
                    record.created_ms = 1;
                }
            }
            store.save_index(&index.records).unwrap();
        }
        let removed = store.prune_expired(1_000);
        assert_eq!(removed, 1);
        let ids: Vec<String> = store.list().into_iter().map(|record| record.id).collect();
        assert!(!ids.contains(&old_id));
        assert!(ids.contains(&fresh_id));
        assert!(!store.dir().join(format!("{old_id}.bak")).exists());
        assert!(store.dir().join(format!("{fresh_id}.bak")).exists());
    }

    #[test]
    fn rename_undo_handles_swaps_and_remove_created() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        fs::write(&a, b"a").unwrap();
        fs::write(&b, b"b").unwrap();
        let temp = dir.path().join("swap.tmp");
        fs::rename(&a, &temp).unwrap();
        fs::rename(&b, &a).unwrap();
        fs::rename(&temp, &b).unwrap();
        let id = store
            .record_rename(
                vec![
                    RenamePair {
                        from: a.to_string_lossy().to_string(),
                        to: b.to_string_lossy().to_string(),
                    },
                    RenamePair {
                        from: b.to_string_lossy().to_string(),
                        to: a.to_string_lossy().to_string(),
                    },
                ],
                "Swap",
            )
            .unwrap();
        store.undo(&id).unwrap();
        assert_eq!(fs::read(&a).unwrap(), b"a");
        assert_eq!(fs::read(&b).unwrap(), b"b");

        let created = dir.path().join("created.txt");
        fs::write(&created, b"new").unwrap();
        let id = store
            .record_created(vec![created.to_string_lossy().to_string()], "Create")
            .unwrap();
        store.undo(&id).unwrap();
        assert!(!created.exists());
    }
}
