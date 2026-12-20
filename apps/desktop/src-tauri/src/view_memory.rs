//! SQLite-backed per-folder view memory (Phase 3 item 3.16).
//!
//! Stores opaque, validated JSON view preferences keyed by `(provider, path)`.
//! The database lives in the app config directory (never inside user folders).

use kestrel_core::{AppPaths, KestrelError};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_PREFS_BYTES: usize = 64 * 1024;
const MAX_ROWS: i64 = 20_000;

pub struct ViewMemoryStore {
    conn: Mutex<Connection>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn validate_key(provider: &str, path: &str) -> Result<(), KestrelError> {
    if provider.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "View memory provider is empty.",
        ));
    }
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("View memory path is empty."));
    }
    Ok(())
}

impl ViewMemoryStore {
    pub fn open(paths: &AppPaths) -> Self {
        let db_path = paths.config_dir.join("view_memory.sqlite3");
        match Self::open_at(db_path.clone()) {
            Ok(store) => store,
            Err(error) => {
                tracing::warn!(%error, "view memory database unavailable; using in-memory fallback");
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
            fs::create_dir_all(parent).map_err(|e| {
                KestrelError::internal("Unable to create the view memory directory.")
                    .with_detail(e.to_string())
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
             CREATE TABLE IF NOT EXISTS folder_views (
                 provider TEXT NOT NULL,
                 path TEXT NOT NULL,
                 prefs TEXT NOT NULL,
                 updated_at INTEGER NOT NULL,
                 PRIMARY KEY (provider, path)
             );
             CREATE TABLE IF NOT EXISTS meta (
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );",
        )
        .map_err(db_error)?;
        conn.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')",
            [],
        )
        .map_err(db_error)?;
        Ok(())
    }

    pub fn get(
        &self,
        provider: &str,
        path: &str,
    ) -> Result<Option<serde_json::Value>, KestrelError> {
        validate_key(provider, path)?;
        let conn = self.conn.lock();
        let raw: Option<String> = conn
            .query_row(
                "SELECT prefs FROM folder_views WHERE provider = ?1 AND path = ?2",
                params![provider, path],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(raw) = raw else { return Ok(None) };
        match serde_json::from_str::<serde_json::Value>(&raw) {
            Ok(value) if value.is_object() => Ok(Some(value)),
            // Corrupt row: drop it and fall back to defaults.
            _ => {
                let _ = conn.execute(
                    "DELETE FROM folder_views WHERE provider = ?1 AND path = ?2",
                    params![provider, path],
                );
                Ok(None)
            }
        }
    }

    pub fn save(
        &self,
        provider: &str,
        path: &str,
        prefs: &serde_json::Value,
    ) -> Result<(), KestrelError> {
        validate_key(provider, path)?;
        if !prefs.is_object() {
            return Err(KestrelError::invalid_input(
                "View preferences must be a JSON object.",
            ));
        }
        let encoded = serde_json::to_string(prefs)
            .map_err(|e| KestrelError::invalid_input(format!("Invalid view preferences: {e}")))?;
        if encoded.len() > MAX_PREFS_BYTES {
            return Err(KestrelError::invalid_input(
                "View preferences are too large.",
            ));
        }
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        tx.execute(
            "INSERT INTO folder_views (provider, path, prefs, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(provider, path) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at",
            params![provider, path, encoded, now_ms()],
        )
        .map_err(db_error)?;
        // Cap unbounded growth: keep the most recently updated rows.
        tx.execute(
            "DELETE FROM folder_views WHERE rowid IN (
                SELECT rowid FROM folder_views ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ?1
             )",
            params![MAX_ROWS],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(())
    }

    pub fn remove(&self, provider: &str, path: &str) -> Result<(), KestrelError> {
        validate_key(provider, path)?;
        let conn = self.conn.lock();
        conn.execute(
            "DELETE FROM folder_views WHERE provider = ?1 AND path = ?2",
            params![provider, path],
        )
        .map_err(db_error)?;
        Ok(())
    }

    pub fn reset_all(&self) -> Result<(), KestrelError> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM folder_views", [])
            .map_err(db_error)?;
        Ok(())
    }

    #[cfg(test)]
    fn count_rows(&self) -> Result<u32, KestrelError> {
        let conn = self.conn.lock();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM folder_views", [], |row| row.get(0))
            .map_err(db_error)?;
        Ok(count.max(0) as u32)
    }

    /// Best-effort migration when a folder is renamed: moves the preference row
    /// to the new path, replacing any existing row at the destination.
    pub fn rename(
        &self,
        provider: &str,
        old_path: &str,
        new_path: &str,
    ) -> Result<bool, KestrelError> {
        validate_key(provider, old_path)?;
        validate_key(provider, new_path)?;
        if old_path == new_path {
            return Ok(false);
        }
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        tx.execute(
            "DELETE FROM folder_views WHERE provider = ?1 AND path = ?2",
            params![provider, new_path],
        )
        .map_err(db_error)?;
        let changed = tx
            .execute(
                "UPDATE folder_views SET path = ?1, updated_at = ?2 WHERE provider = ?3 AND path = ?4",
                params![new_path, now_ms(), provider, old_path],
            )
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Reclaims free pages and truncates the WAL after maintenance.
    pub fn checkpoint(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);");
    }

    /// Removes rows whose local folder no longer exists (safe cleanup).
    pub fn prune_missing(&self) -> Result<u32, KestrelError> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare("SELECT provider, path FROM folder_views WHERE provider = 'local'")
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(db_error)?;
        let mut missing: Vec<(String, String)> = Vec::new();
        for row in rows.flatten() {
            if !std::path::Path::new(&row.1).is_dir() {
                missing.push(row);
            }
        }
        drop(stmt);
        let mut removed = 0u32;
        for (provider, path) in missing {
            removed += conn
                .execute(
                    "DELETE FROM folder_views WHERE provider = ?1 AND path = ?2",
                    params![provider, path],
                )
                .map_err(db_error)? as u32;
        }
        Ok(removed)
    }
}

fn db_error(error: rusqlite::Error) -> KestrelError {
    KestrelError::internal("View memory database error.").with_detail(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store() -> (tempfile::TempDir, ViewMemoryStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = ViewMemoryStore::open_at(dir.path().join("view_memory.sqlite3")).unwrap();
        (dir, store)
    }

    #[test]
    fn saves_gets_updates_and_removes_folder_preferences() {
        let (_dir, store) = store();
        assert_eq!(store.get("local", "/home/rajat/Documents").unwrap(), None);
        let prefs = json!({"viewMode": "icons", "iconSize": "large", "sortKey": "name"});
        store
            .save("local", "/home/rajat/Documents", &prefs)
            .unwrap();
        assert_eq!(
            store.get("local", "/home/rajat/Documents").unwrap(),
            Some(prefs.clone())
        );
        assert_eq!(store.count_rows().unwrap(), 1);

        // Upsert replaces the stored JSON.
        let updated = json!({"viewMode": "columns", "groupBy": "modified"});
        store
            .save("local", "/home/rajat/Documents", &updated)
            .unwrap();
        assert_eq!(
            store.get("local", "/home/rajat/Documents").unwrap(),
            Some(updated)
        );
        assert_eq!(store.count_rows().unwrap(), 1);

        // Same path under different provider is independent.
        store
            .save("archive", "/home/rajat/Documents", &prefs)
            .unwrap();
        assert_eq!(store.count_rows().unwrap(), 2);

        store.remove("local", "/home/rajat/Documents").unwrap();
        assert_eq!(store.get("local", "/home/rajat/Documents").unwrap(), None);
        assert!(store
            .get("archive", "/home/rajat/Documents")
            .unwrap()
            .is_some());
    }

    #[test]
    fn validates_inputs_and_handles_corrupt_rows() {
        let (_dir, store) = store();
        assert!(store.get("", "/tmp").is_err());
        assert!(store.get("local", "").is_err());
        assert!(store.save("local", "/tmp", &json!([1, 2, 3])).is_err());

        // Corrupt JSON stored out-of-band is dropped and reported as None.
        {
            let conn = store.conn.lock();
            conn.execute(
                "INSERT INTO folder_views (provider, path, prefs, updated_at) VALUES ('local', '/corrupt', '{not json', 1)",
                [],
            )
            .unwrap();
        }
        assert_eq!(store.get("local", "/corrupt").unwrap(), None);
        assert_eq!(store.count_rows().unwrap(), 0);
    }

    #[test]
    fn renames_migrate_preferences_best_effort() {
        let (_dir, store) = store();
        let prefs = json!({"viewMode": "gallery"});
        store.save("local", "/old", &prefs).unwrap();
        store
            .save("local", "/existing", &json!({"viewMode": "details"}))
            .unwrap();

        assert!(store.rename("local", "/old", "/new").unwrap());
        assert_eq!(store.get("local", "/old").unwrap(), None);
        assert_eq!(store.get("local", "/new").unwrap(), Some(prefs.clone()));
        assert!(!store.rename("local", "/missing", "/newer").unwrap());

        // Renaming over an existing record replaces it.
        assert!(store.rename("local", "/new", "/existing").unwrap());
        assert_eq!(store.get("local", "/existing").unwrap(), Some(prefs));
        assert_eq!(store.get("local", "/new").unwrap(), None);
    }

    #[test]
    fn reset_all_and_prune_missing_clean_up_safely() {
        let (dir, store) = store();
        let existing = dir.path().join("existing");
        fs::create_dir(&existing).unwrap();
        store
            .save(
                "local",
                &existing.to_string_lossy(),
                &json!({"viewMode": "icons"}),
            )
            .unwrap();
        store
            .save(
                "local",
                "/definitely/missing/folder",
                &json!({"viewMode": "list"}),
            )
            .unwrap();
        store
            .save(
                "archive",
                "/definitely/missing/folder",
                &json!({"viewMode": "details"}),
            )
            .unwrap();
        assert_eq!(store.prune_missing().unwrap(), 1);
        assert_eq!(store.count_rows().unwrap(), 2);
        assert!(store
            .get("local", "/definitely/missing/folder")
            .unwrap()
            .is_none());
        assert!(store
            .get("archive", "/definitely/missing/folder")
            .unwrap()
            .is_some());

        store.reset_all().unwrap();
        assert_eq!(store.count_rows().unwrap(), 0);
    }

    #[test]
    fn database_is_persistent_across_reopen() {
        let (dir, store) = store();
        let path = dir.path().join("view_memory.sqlite3");
        let prefs = json!({"viewMode": "tiles", "stacks": true, "groupBy": "kind"});
        store.save("local", "/persisted", &prefs).unwrap();
        drop(store);
        let reopened = ViewMemoryStore::open_at(path).unwrap();
        assert_eq!(reopened.get("local", "/persisted").unwrap(), Some(prefs));
        assert_eq!(reopened.count_rows().unwrap(), 1);
    }
}
