//! SQLite operation journal and crash recovery (Phase 5, item 5.14).
//!
//! In-flight jobs and their temporary file paths are recorded in `app.db`.
//! On restart, unfinished jobs are reported and only our own
//! `.kestrel-part-*` temporary files are cleaned up; no user files are
//! touched.

use kestrel_core::{AppPaths, KestrelError};
use kestrel_ops::engine::OperationJournal;
use kestrel_ops::{OperationJob, OperationRecoveryInfo};
use parking_lot::Mutex;
use rusqlite::{params, Connection};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn db_error(error: rusqlite::Error) -> KestrelError {
    KestrelError::internal("Operation journal database error.").with_detail(error.to_string())
}

pub struct OperationJournalStore {
    conn: Mutex<Connection>,
}

impl OperationJournalStore {
    pub fn open(paths: &AppPaths) -> Self {
        let db_path = paths.config_dir.join("app.db");
        match Self::open_at(db_path.clone()) {
            Ok(store) => store,
            Err(error) => {
                tracing::warn!(%error, "operation journal database unavailable; using in-memory fallback");
                Self::open_in_memory().unwrap_or_else(|_| Self {
                    conn: Mutex::new(Connection::open_in_memory().expect("in-memory sqlite")),
                })
            }
        }
    }

    fn open_in_memory() -> Result<Self, KestrelError> {
        let conn = Connection::open_in_memory().map_err(db_error)?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_at(db_path: PathBuf) -> Result<Self, KestrelError> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                KestrelError::internal("Unable to create the application data directory.")
                    .with_detail(error.to_string())
            })?;
        }
        let conn = Connection::open(&db_path).map_err(db_error)?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<(), KestrelError> {
        let conn = self.conn.lock();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS operation_jobs (
                 job_id TEXT PRIMARY KEY,
                 payload TEXT NOT NULL,
                 status TEXT NOT NULL,
                 updated_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS operation_temp_files (
                 job_id TEXT NOT NULL,
                 path TEXT NOT NULL,
                 PRIMARY KEY (job_id, path)
             );
             CREATE TABLE IF NOT EXISTS meta (
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );",
        )
        .map_err(db_error)?;
        conn.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('operation_journal_schema', '1')",
            [],
        )
        .map_err(db_error)?;
        Ok(())
    }

    /// Scans unfinished jobs, cleans up only Kestrel temporary part files
    /// recorded for those jobs and returns the recovery summary.
    pub fn recover(&self) -> OperationRecoveryInfo {
        let rows: Vec<(String, String)> = {
            let conn = self.conn.lock();
            let mut stmt = match conn.prepare("SELECT payload, status FROM operation_jobs") {
                Ok(stmt) => stmt,
                Err(_) => {
                    return OperationRecoveryInfo {
                        incomplete_jobs: Vec::new(),
                        cleaned_temp_files: Vec::new(),
                        message: String::new(),
                    }
                }
            };
            let mapped = stmt.query_map([], |row| {
                let payload: String = row.get(0)?;
                let _status: String = row.get(1)?;
                Ok(payload)
            });
            match mapped {
                Ok(iter) => iter
                    .flatten()
                    .enumerate()
                    .map(|(index, payload)| (format!("row-{index}"), payload))
                    .collect(),
                Err(_) => Vec::new(),
            }
        };
        let incomplete_jobs: Vec<OperationJob> = rows
            .iter()
            .filter_map(|(_, payload)| serde_json::from_str::<OperationJob>(payload).ok())
            .filter(|job| !job.status.is_terminal())
            .collect();

        let temp_paths: Vec<String> = {
            let conn = self.conn.lock();
            let mut stmt = match conn.prepare("SELECT path FROM operation_temp_files") {
                Ok(stmt) => stmt,
                Err(_) => {
                    return OperationRecoveryInfo {
                        incomplete_jobs,
                        cleaned_temp_files: Vec::new(),
                        message: "Kestrel found unfinished operations from a previous session."
                            .to_string(),
                    }
                }
            };
            stmt.query_map([], |row| row.get::<_, String>(0))
                .map(|iter| iter.flatten().collect())
                .unwrap_or_default()
        };
        let mut cleaned = Vec::new();
        let mut restored_backups = 0usize;
        for raw in temp_paths {
            let path = PathBuf::from(&raw);
            let Some(name) = path
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
            else {
                continue;
            };
            if name.starts_with(".kestrel-old-") {
                if restore_old_backup(&path, &name) {
                    restored_backups += 1;
                }
                continue;
            }
            if !name.starts_with(".kestrel-part-") {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.is_dir() {
                continue;
            }
            if fs::remove_file(&path).is_ok() {
                cleaned.push(raw);
            }
        }
        {
            let conn = self.conn.lock();
            let _ = conn.execute("DELETE FROM operation_temp_files", []);
        }
        for job in &incomplete_jobs {
            tracing::warn!(
                job_id = %job.id,
                kind = job.kind.as_str(),
                status = ?job.status,
                "incomplete operation detected after restart"
            );
        }
        let message = if incomplete_jobs.is_empty() && restored_backups == 0 {
            String::new()
        } else {
            let mut text = if incomplete_jobs.is_empty() {
                String::new()
            } else {
                format!(
                    "Kestrel found {} unfinished operation(s) from a previous session. No files were permanently deleted.",
                    incomplete_jobs.len()
                )
            };
            if !cleaned.is_empty() {
                text.push_str(&format!(
                    " {} temporary partial file(s) were cleaned up.",
                    cleaned.len()
                ));
            }
            if restored_backups > 0 {
                text.push_str(&format!(
                    " {} replaced item backup(s) were restored automatically.",
                    restored_backups
                ));
            }
            text
        };
        OperationRecoveryInfo {
            incomplete_jobs,
            cleaned_temp_files: cleaned,
            message,
        }
    }

    pub fn acknowledge(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute("DELETE FROM operation_jobs", []);
        let _ = conn.execute("DELETE FROM operation_temp_files", []);
    }

    /// Reclaims free pages and truncates the WAL after maintenance.
    pub fn checkpoint(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);");
    }
}

/// Restores a `.kestrel-old-*~<original name>` replacement backup next to its
/// original destination when that destination is missing. Never overwrites an
/// existing file and rejects crafted names with path separators.
fn restore_old_backup(backup: &Path, name: &str) -> bool {
    let Some((_, original)) = name.split_once('~') else {
        return false;
    };
    if original.is_empty()
        || original == "."
        || original == ".."
        || original.contains(['/', '\\'])
        || original.chars().any(|ch| ch.is_control())
    {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(backup) else {
        return false;
    };
    if meta.is_dir() || meta.file_type().is_symlink() {
        return false;
    }
    let target = backup.with_file_name(original);
    if fs::symlink_metadata(&target).is_ok() {
        return false;
    }
    fs::rename(backup, &target).is_ok()
}

impl OperationJournal for OperationJournalStore {
    fn record(&self, job: &OperationJob) {
        let Ok(payload) = serde_json::to_string(job) else {
            return;
        };
        let status = format!("{:?}", job.status);
        let conn = self.conn.lock();
        if let Err(error) = conn.execute(
            "INSERT INTO operation_jobs (job_id, payload, status, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(job_id) DO UPDATE SET payload = excluded.payload, status = excluded.status, updated_at = excluded.updated_at",
            params![job.id, payload, status, now_ms()],
        ) {
            tracing::warn!(%error, job_id = %job.id, "could not persist operation journal record");
        }
    }

    fn finish(&self, job_id: &str) {
        let conn = self.conn.lock();
        if let Err(error) = conn.execute(
            "DELETE FROM operation_jobs WHERE job_id = ?1",
            params![job_id],
        ) {
            tracing::warn!(%error, job_id = %job_id, "could not clear completed operation journal row");
        }
        if let Err(error) = conn.execute(
            "DELETE FROM operation_temp_files WHERE job_id = ?1",
            params![job_id],
        ) {
            tracing::warn!(%error, job_id = %job_id, "could not clear completed operation temp rows");
        }
    }

    fn temp_added(&self, job_id: &str, path: &Path) {
        let conn = self.conn.lock();
        if let Err(error) = conn.execute(
            "INSERT OR IGNORE INTO operation_temp_files (job_id, path) VALUES (?1, ?2)",
            params![job_id, path.to_string_lossy()],
        ) {
            tracing::warn!(%error, job_id = %job_id, "could not journal temporary operation path");
        }
    }

    fn temp_removed(&self, job_id: &str, path: &Path) {
        let conn = self.conn.lock();
        if let Err(error) = conn.execute(
            "DELETE FROM operation_temp_files WHERE job_id = ?1 AND path = ?2",
            params![job_id, path.to_string_lossy()],
        ) {
            tracing::warn!(%error, job_id = %job_id, "could not remove temporary operation path from journal");
        }
    }
}

/// Test helper: reports whether an unfinished row exists for a job id.
#[cfg(test)]
pub fn has_unfinished_job(store: &OperationJournalStore, job_id: &str) -> bool {
    let conn = store.conn.lock();
    conn.query_row(
        "SELECT COUNT(*) FROM operation_jobs WHERE job_id = ?1",
        params![job_id],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
    .unwrap_or(false)
}

/// Test helper: inspects the stored status string.
#[cfg(test)]
pub fn stored_job_status(store: &OperationJournalStore, job_id: &str) -> Option<String> {
    let conn = store.conn.lock();
    conn.query_row(
        "SELECT status FROM operation_jobs WHERE job_id = ?1",
        params![job_id],
        |row| row.get::<_, String>(0),
    )
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_ops::{JobOrigin, JobStatus, OperationKind};

    fn sample_job(id: &str) -> OperationJob {
        OperationJob {
            id: id.to_string(),
            kind: OperationKind::Copy,
            origin: JobOrigin::User,
            status: JobStatus::Running,
            sources: vec!["C:\\src\\a.txt".into()],
            destination: Some("C:\\dst".into()),
            created_at: 1,
            started_at: Some(2),
            finished_at: None,
            items: vec![],
            total_items: 1,
            completed_items: 0,
            skipped_items: 0,
            failed_items: 0,
            bytes_total: 10,
            bytes_done: 5,
            current_path: None,
            bytes_per_sec: 0,
            eta_ms: None,
            pending_conflict: None,
            pending_error: None,
            summary: None,
            created_paths: vec![],
            undoable: true,
            can_retry_failed: false,
            cancel_requested: false,
            warnings: vec![],
            elevated: false,
        }
    }

    #[test]
    fn journal_persists_in_flight_jobs_and_finishes_cleanly() {
        let temp = tempfile::tempdir().unwrap();
        let store = OperationJournalStore::open_at(temp.path().join("app.db")).unwrap();
        let job = sample_job("job-open");
        store.record(&job);
        assert!(has_unfinished_job(&store, "job-open"));
        assert_eq!(
            stored_job_status(&store, "job-open").as_deref(),
            Some("Running")
        );
        store.finish("job-open");
        assert!(!has_unfinished_job(&store, "job-open"));
    }

    #[test]
    fn recovery_restores_replaced_backups_and_never_overwrites() {
        let temp = tempfile::tempdir().unwrap();
        let store = OperationJournalStore::open_at(temp.path().join("app.db")).unwrap();
        let original = temp.path().join("report.txt");
        let backup = temp.path().join(".kestrel-old-job-old-1~report.txt");
        fs::write(&backup, b"old original").unwrap();
        store.temp_added("job-old", &backup);
        let recovery = store.recover();
        assert_eq!(fs::read(&original).unwrap(), b"old original");
        assert!(!backup.exists());
        assert!(recovery.message.contains("restored automatically"));

        // An existing destination is never overwritten by recovery.
        fs::write(&original, b"new content").unwrap();
        let backup2 = temp.path().join(".kestrel-old-job-old-2~report.txt");
        fs::write(&backup2, b"old").unwrap();
        store.temp_added("job-old-2", &backup2);
        let _ = store.recover();
        assert_eq!(fs::read(&original).unwrap(), b"new content");
        assert!(backup2.exists());

        // Crafted names with traversal or directory targets are rejected.
        assert!(!restore_old_backup(&backup2, ".kestrel-old-x~a/b"));
        assert!(!restore_old_backup(&backup2, ".kestrel-old-x~.."));
        assert!(!restore_old_backup(&backup2, ".kestrel-old-x~"));
        assert!(backup2.exists());
    }

    #[test]
    fn recovery_reports_incomplete_jobs_and_cleans_only_part_files() {
        let temp = tempfile::tempdir().unwrap();
        let store = OperationJournalStore::open_at(temp.path().join("app.db")).unwrap();
        let job = sample_job("job-crashed");
        store.record(&job);
        let user_file = temp.path().join("user-data.txt");
        fs::write(&user_file, b"keep me").unwrap();
        let stale_part = temp.path().join(".kestrel-part-job-crashed-1");
        fs::write(&stale_part, b"partial").unwrap();
        // Even if a non-part path was somehow recorded, recovery ignores it.
        store.temp_added("job-crashed", &user_file);
        store.temp_added("job-crashed", &stale_part);

        let recovery = store.recover();
        assert_eq!(recovery.incomplete_jobs.len(), 1);
        assert_eq!(recovery.incomplete_jobs[0].id, "job-crashed");
        assert_eq!(recovery.cleaned_temp_files.len(), 1);
        assert!(recovery.cleaned_temp_files[0].contains(".kestrel-part-"));
        assert!(!stale_part.exists());
        assert_eq!(fs::read(&user_file).unwrap(), b"keep me");
        assert!(recovery.message.contains("unfinished operation"));
        // Acknowledging clears the recovery rows.
        store.acknowledge();
        assert!(!has_unfinished_job(&store, "job-crashed"));
        assert!(store.recover().incomplete_jobs.is_empty());
    }
}
