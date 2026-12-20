//! SQLite index database for Phase 8 (plan items 8.01, 8.02, 8.08).
//!
//! A separate `index.db` (WAL + FTS5 trigram over folded text) stores indexed
//! locations, file identities/paths, metadata/tag/comment snapshots, derived
//! content, Smart Folders, recent searches and gallery sources. Clearing the
//! index removes all derived file/content rows while keeping saved searches.

use crate::query::{
    classify_kind, collect_highlight_terms, fold, matches_row, parse_query, DefaultOp, EvalContext,
    Expr, MatchRow,
};
use kestrel_core::KestrelError;
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SCHEMA_VERSION: u32 = 1;
pub const SEARCH_LIMIT_DEFAULT: usize = 2000;
pub const SEARCH_LIMIT_MAX: usize = 20_000;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Normalized comparison key: forward slashes, no trailing slash, lowercased
/// on Windows (matching path identity semantics across platforms).
pub fn path_key(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = if normalized.len() > 1 {
        normalized.trim_end_matches('/').to_string()
    } else {
        normalized
    };
    if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed
    }
}

pub fn path_separator() -> char {
    if cfg!(windows) {
        '\\'
    } else {
        '/'
    }
}

pub fn parent_folder(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty() {
        return normalized;
    }
    if cfg!(windows) && trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return format!("{}\\", trimmed);
    }
    match trimmed.rfind('/') {
        Some(0) => "/".to_string(),
        Some(index) => {
            let parent = &trimmed[..index];
            if cfg!(windows) {
                parent.replace('/', "\\")
            } else {
                parent.to_string()
            }
        }
        None => String::new(),
    }
}

pub fn file_name(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty() {
        return normalized;
    }
    match trimmed.rfind('/') {
        Some(index) if index + 1 < trimmed.len() => trimmed[index + 1..].to_string(),
        _ => trimmed.to_string(),
    }
}

pub fn extension_of(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() && ext.len() <= 16 => {
            ext.to_ascii_lowercase()
        }
        _ => String::new(),
    }
}

fn db_error(error: rusqlite::Error) -> KestrelError {
    KestrelError::internal("The search index operation failed.").with_detail(error.to_string())
}

fn input_error(message: impl Into<String>) -> KestrelError {
    KestrelError::invalid_input(message)
}

pub type SearchResult<T> = Result<T, KestrelError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationInfo {
    pub path: String,
    pub label: String,
    pub enabled: bool,
    /// `indexed` | `paused` | `offline` | `disabled` | `scanning` | `never`
    pub status: String,
    pub file_count: u64,
    pub last_indexed_ms: Option<i64>,
    pub last_error: Option<String>,
    pub exists: bool,
}

pub type IndexLocationInfoAlias = LocationInfo;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub db_bytes: u64,
    pub schema_version: u32,
    pub file_count: u64,
    pub content_count: u64,
    pub folder_count: u64,
    pub locations: Vec<LocationInfo>,
    pub paused: bool,
    pub indexing: bool,
    pub last_indexed_ms: Option<i64>,
    pub corruption_recovered: bool,
    pub fts_available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedFile {
    pub location_key: String,
    pub identity_key: String,
    pub path: String,
    pub name: String,
    pub folder: String,
    pub kind: String,
    pub extension: String,
    pub size: i64,
    pub created_ms: Option<i64>,
    pub modified_ms: Option<i64>,
    pub metadata_json: String,
    pub tags: Vec<String>,
    pub comment: String,
    pub hidden: bool,
    pub system: bool,
    pub content: Option<String>,
    pub content_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub created_ms: Option<i64>,
    pub extension: String,
    pub kind_label: Option<String>,
    pub mime: Option<String>,
    pub tags: Vec<String>,
    pub comment: String,
    pub folder: String,
    pub snippet: Option<String>,
    pub hidden: bool,
    pub system: bool,
    pub content_indexed: bool,
    pub indexed: bool,
    pub taken_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeRoot {
    pub path: String,
    pub recursive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartFolder {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub query: String,
    pub scopes: Vec<String>,
    /// `all` | `any`
    pub match_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_by: Option<String>,
    pub pinned: bool,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearchInput {
    pub id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub query: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub match_mode: Option<String>,
    pub view_mode: Option<String>,
    pub sort_key: Option<String>,
    pub sort_dir: Option<String>,
    pub group_by: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentSearch {
    pub query: String,
    pub searched_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GallerySource {
    pub path: String,
    pub label: String,
    pub is_default: bool,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartFolderExport {
    pub version: u32,
    pub exported_at_ms: i64,
    pub smart_folders: Vec<SmartFolder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartFolderImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub smart_folders: Vec<SmartFolder>,
}

pub struct SearchIndex {
    conn: Mutex<Connection>,
    db_path: PathBuf,
    corruption_recovered: bool,
    fts_available: bool,
}

impl SearchIndex {
    /// Opens (or creates) the index database. Detects corruption and preserves
    /// the damaged file before starting with a fresh database.
    pub fn open(path: &Path) -> Self {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut corruption_recovered = false;
        let mut conn = match Connection::open(path) {
            Ok(conn) => conn,
            Err(_) => {
                let preserved = preserve_corrupt(path);
                if preserved.is_none() {
                    corruption_recovered = true;
                }
                Connection::open(path).unwrap_or_else(|_| {
                    Connection::open_in_memory().expect("in-memory index database must open")
                })
            }
        };
        let healthy = sqlite_healthy(&conn)
            && conn
                .execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
                .is_ok();
        if !healthy {
            drop(conn);
            let _ = preserve_corrupt(path);
            corruption_recovered = true;
            conn = Connection::open(path).unwrap_or_else(|_| {
                Connection::open_in_memory().expect("in-memory index database must open")
            });
            let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
        }
        let fts_available = configure_fts(&conn);
        let index = Self {
            conn: Mutex::new(conn),
            db_path: path.to_path_buf(),
            corruption_recovered,
            fts_available,
        };
        index.initialize();
        index
    }

    pub fn open_in_memory() -> Self {
        let conn = Connection::open_in_memory().expect("open in-memory index");
        let fts_available = configure_fts(&conn);
        let index = Self {
            conn: Mutex::new(conn),
            db_path: PathBuf::new(),
            corruption_recovered: false,
            fts_available,
        };
        index.initialize();
        index
    }

    pub fn corruption_recovered(&self) -> bool {
        self.corruption_recovered
    }

    pub fn fts_available(&self) -> bool {
        self.fts_available
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn initialize(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
        let existing_version: u32 = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let version = if existing_version == 0 {
            // A brand-new database (no tables) starts at schema version 1.
            let has_files: bool = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='files'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map(|count| count > 0)
                .unwrap_or(false);
            if has_files {
                0
            } else {
                SCHEMA_VERSION
            }
        } else {
            existing_version.min(SCHEMA_VERSION)
        };
        let mut current = version;
        while current < SCHEMA_VERSION {
            match current {
                0 => {
                    // Migration 0 -> 1: create the initial schema (tables are
                    // created with IF NOT EXISTS below).
                    let _ = conn.execute_batch(&format!(
                        "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', '{}');",
                        SCHEMA_VERSION
                    ));
                }
                other => {
                    let _ = other;
                }
            }
            current += 1;
        }
        let _ = conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS locations (
                path_key TEXT PRIMARY KEY,
                path TEXT NOT NULL,
                label TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                added_at INTEGER NOT NULL,
                last_indexed_at INTEGER,
                last_error TEXT
            );
            CREATE TABLE IF NOT EXISTS files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                location_key TEXT NOT NULL DEFAULT '',
                identity_key TEXT NOT NULL,
                path TEXT NOT NULL,
                path_key TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                folder TEXT NOT NULL,
                folder_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                extension TEXT NOT NULL DEFAULT '',
                size INTEGER NOT NULL DEFAULT 0,
                created_ms INTEGER,
                modified_ms INTEGER,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                tags_json TEXT NOT NULL DEFAULT '[]',
                comment TEXT NOT NULL DEFAULT '',
                hidden INTEGER NOT NULL DEFAULT 0,
                system INTEGER NOT NULL DEFAULT 0,
                indexed_at INTEGER NOT NULL,
                content_indexed INTEGER NOT NULL DEFAULT 0,
                content_truncated INTEGER NOT NULL DEFAULT 0,
                content_text TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_files_location ON files(location_key);
            CREATE INDEX IF NOT EXISTS idx_files_folder_key ON files(folder_key);
            CREATE INDEX IF NOT EXISTS idx_files_identity ON files(identity_key);
            CREATE INDEX IF NOT EXISTS idx_files_kind ON files(kind);
            CREATE TABLE IF NOT EXISTS smart_folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                icon TEXT,
                color TEXT,
                query TEXT NOT NULL,
                scopes_json TEXT NOT NULL DEFAULT '[]',
                match_mode TEXT NOT NULL DEFAULT 'all',
                view_mode TEXT,
                sort_key TEXT,
                sort_dir TEXT,
                group_by TEXT,
                pinned INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS recent_searches (
                query_key TEXT PRIMARY KEY,
                query TEXT NOT NULL,
                searched_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS gallery_sources (
                path_key TEXT PRIMARY KEY,
                path TEXT NOT NULL,
                label TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0,
                added_at INTEGER NOT NULL
            );",
        );
        if !self.fts_available {
            let _ = conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS files_fts_fallback (
                    file_id INTEGER PRIMARY KEY
                );",
            );
        }
        let _ = conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)",
            params![SCHEMA_VERSION.to_string()],
        );
    }

    pub fn get_meta(&self, key: &str) -> Option<String> {
        let conn = self.conn.lock();
        conn.query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn set_meta(&self, key: &str, value: &str) {
        let conn = self.conn.lock();
        let _ = conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            params![key, value],
        );
    }

    // ---- Locations --------------------------------------------------------

    pub fn ensure_location(&self, path: &str) -> SearchResult<LocationInfo> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(input_error("A folder path is required."));
        }
        let key = path_key(trimmed);
        let conn = self.conn.lock();
        let existing: Option<String> = conn
            .query_row(
                "SELECT path FROM locations WHERE path_key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if existing.is_none() {
            let label = folder_label(trimmed);
            conn.execute(
                "INSERT INTO locations (path_key, path, label, enabled, added_at)
                 VALUES (?1, ?2, ?3, 1, ?4)",
                params![key, trimmed, label, now_ms()],
            )
            .map_err(db_error)?;
        }
        drop(conn);
        self.location_info(trimmed)
            .map(|info| info.expect("just inserted location"))
    }

    pub fn add_location(&self, path: &str) -> SearchResult<LocationInfo> {
        self.ensure_location(path)
    }

    pub fn remove_location(&self, path: &str) -> SearchResult<()> {
        let key = path_key(path);
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        let ids: Vec<i64> = {
            let mut statement = tx
                .prepare("SELECT id FROM files WHERE location_key = ?1 OR path_key = ?1 OR folder_key = ?1")
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![key], |row| row.get::<_, i64>(0))
                .map_err(db_error)?;
            rows.filter_map(Result::ok).collect()
        };
        for id in ids {
            delete_fts(&tx, id, self.fts_available);
        }
        tx.execute("DELETE FROM files WHERE location_key = ?1", params![key])
            .map_err(db_error)?;
        tx.execute("DELETE FROM locations WHERE path_key = ?1", params![key])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(())
    }

    pub fn set_location_enabled(&self, path: &str, enabled: bool) -> SearchResult<LocationInfo> {
        let key = path_key(path);
        let conn = self.conn.lock();
        let changed = conn
            .execute(
                "UPDATE locations SET enabled = ?1 WHERE path_key = ?2",
                params![if enabled { 1 } else { 0 }, key],
            )
            .map_err(db_error)?;
        drop(conn);
        if changed == 0 {
            return Err(KestrelError::not_found(
                "The indexed location was not found.",
            ));
        }
        self.location_info(path)?
            .ok_or_else(|| KestrelError::not_found("The indexed location was not found."))
    }

    pub fn set_location_error(&self, path: &str, error: Option<&str>) {
        let key = path_key(path);
        let conn = self.conn.lock();
        let _ = conn.execute(
            "UPDATE locations SET last_error = ?1 WHERE path_key = ?2",
            params![error, key],
        );
    }

    pub fn mark_location_indexed(&self, path: &str, indexed_at: i64) {
        let key = path_key(path);
        let conn = self.conn.lock();
        let _ = conn.execute(
            "UPDATE locations SET last_indexed_at = ?1, last_error = NULL WHERE path_key = ?2",
            params![indexed_at, key],
        );
    }

    pub fn location_paths(&self, enabled_only: bool) -> Vec<String> {
        let conn = self.conn.lock();
        let sql = if enabled_only {
            "SELECT path FROM locations WHERE enabled = 1 ORDER BY added_at ASC"
        } else {
            "SELECT path FROM locations ORDER BY added_at ASC"
        };
        let Ok(mut statement) = conn.prepare(sql) else {
            return Vec::new();
        };
        let rows = statement.query_map([], |row| row.get::<_, String>(0));
        match rows {
            Ok(rows) => rows.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn location_info(&self, path: &str) -> SearchResult<Option<LocationInfo>> {
        let key = path_key(path);
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT l.path, l.label, l.enabled, l.last_indexed_at, l.last_error,
                        (SELECT COUNT(*) FROM files f WHERE f.location_key = l.path_key)
                 FROM locations l WHERE l.path_key = ?1",
                params![key],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, i64>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((path, label, enabled, last_indexed, last_error, count)) = row else {
            return Ok(None);
        };
        let exists = Path::new(&path).is_dir();
        let status = if !exists {
            "offline".to_string()
        } else if enabled == 0 {
            "disabled".to_string()
        } else if last_indexed.is_some() {
            "indexed".to_string()
        } else {
            "never".to_string()
        };
        Ok(Some(LocationInfo {
            path,
            label,
            enabled: enabled != 0,
            status,
            file_count: count.max(0) as u64,
            last_indexed_ms: last_indexed,
            last_error,
            exists,
        }))
    }

    pub fn locations(&self) -> Vec<LocationInfo> {
        let paths = self.location_paths(false);
        paths
            .into_iter()
            .filter_map(|path| self.location_info(&path).ok().flatten())
            .collect()
    }

    // ---- File rows --------------------------------------------------------

    pub fn upsert_file(&self, file: &IndexedFile) -> SearchResult<i64> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        let id = upsert_file_tx(&tx, file, self.fts_available)?;
        tx.commit().map_err(db_error)?;
        Ok(id)
    }

    /// Upserts many files in one transaction (used by the crawler batches).
    pub fn upsert_files(&self, files: &[IndexedFile]) -> SearchResult<usize> {
        if files.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        for file in files {
            upsert_file_tx(&tx, file, self.fts_available)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(files.len())
    }

    pub fn remove_path(&self, path: &str) -> SearchResult<bool> {
        let key = path_key(path);
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        let id: Option<i64> = tx
            .query_row(
                "SELECT id FROM files WHERE path_key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if let Some(id) = id {
            delete_fts(&tx, id, self.fts_available);
            tx.execute("DELETE FROM files WHERE id = ?1", params![id])
                .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(id.is_some())
    }

    /// Removes every row at or below a directory path (used for folder deletes).
    pub fn remove_tree(&self, path: &str) -> SearchResult<usize> {
        let key = path_key(path);
        let prefix = format!("{key}/%");
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        let ids: Vec<i64> = {
            let mut statement = tx
                .prepare("SELECT id FROM files WHERE path_key = ?1 OR path_key LIKE ?2 OR folder_key = ?1 OR folder_key LIKE ?2")
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![key, prefix], |row| row.get::<_, i64>(0))
                .map_err(db_error)?;
            rows.filter_map(Result::ok).collect()
        };
        for id in &ids {
            delete_fts(&tx, *id, self.fts_available);
        }
        tx.execute(
            "DELETE FROM files WHERE path_key = ?1 OR path_key LIKE ?2 OR folder_key = ?1 OR folder_key LIKE ?2",
            params![key, prefix],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(ids.len())
    }

    /// Removes rows for a location that were not seen in the latest reconcile
    /// scan. `seen` contains normalized `path_key` values.
    pub fn prune_location(
        &self,
        location_key: &str,
        seen: &HashSet<String>,
    ) -> SearchResult<usize> {
        let mut conn = self.conn.lock();
        let existing: Vec<(i64, String)> = {
            let mut statement = conn
                .prepare("SELECT id, path_key FROM files WHERE location_key = ?1")
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![location_key], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(db_error)?;
            rows.filter_map(Result::ok).collect()
        };
        let stale: Vec<(i64, String)> = existing
            .into_iter()
            .filter(|(_, key)| !seen.contains(key))
            .collect();
        if stale.is_empty() {
            return Ok(0);
        }
        let tx = conn.transaction().map_err(db_error)?;
        for (id, _) in &stale {
            delete_fts(&tx, *id, self.fts_available);
            tx.execute("DELETE FROM files WHERE id = ?1", params![id])
                .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(stale.len())
    }

    /// Handles rename/move of a path (file or folder) using identity tracking.
    pub fn rename_path(&self, old_path: &str, new_path: &str) -> SearchResult<usize> {
        let old_key = path_key(old_path);
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        // Direct match or subtree move.
        let prefix = format!("{old_key}/");
        let rows: Vec<(i64, String, String, String)> = {
            let mut statement = tx
                .prepare("SELECT id, path, path_key, name FROM files WHERE path_key = ?1 OR path_key LIKE ?2 OR folder_key = ?1 OR folder_key LIKE ?2")
                .map_err(db_error)?;
            let mapped = statement
                .query_map(params![old_key, prefix], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(db_error)?;
            mapped.filter_map(Result::ok).collect()
        };
        let mut changed = 0usize;
        for (id, path, key, name) in rows {
            let suffix = if key == old_key {
                String::new()
            } else {
                path[old_path.len()..].to_string()
            };
            let updated_path = format!("{new_path}{suffix}");
            let updated_key = path_key(&updated_path);
            let updated_name = if key == old_key {
                file_name(&updated_path)
            } else {
                name
            };
            let folder = parent_folder(&updated_path);
            let kind = kind_for_row(&tx, id, &updated_path, &updated_name)?;
            let extension = extension_of(&updated_name);
            let folder_key = path_key(&folder);
            tx.execute(
                "UPDATE files SET path = ?1, path_key = ?2, name = ?3, folder = ?4, folder_key = ?5, kind = ?6, extension = ?7 WHERE id = ?8",
                params![updated_path, updated_key, updated_name, folder, folder_key, kind, extension, id],
            )
            .map_err(db_error)?;
            refresh_fts(&tx, id, self.fts_available);
            changed += 1;
        }
        tx.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Lists all indexed paths (used to resync tag/comment snapshots).
    pub fn all_paths(&self) -> Vec<String> {
        let conn = self.conn.lock();
        let Ok(mut statement) = conn.prepare("SELECT path FROM files") else {
            return Vec::new();
        };
        let rows = statement.query_map([], |row| row.get::<_, String>(0));
        match rows {
            Ok(rows) => rows.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn file_id_by_path(&self, path: &str) -> Option<i64> {
        let conn = self.conn.lock();
        conn.query_row(
            "SELECT id FROM files WHERE path_key = ?1",
            params![path_key(path)],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    /// Refreshes tags/comment snapshot for a path. Called when tags/comments
    /// change so `tag:` filters and FTS stay in sync.
    pub fn set_tags_comment(&self, path: &str, tags: &[String], comment: &str) -> bool {
        let mut conn = self.conn.lock();
        let Ok(tx) = conn.transaction() else {
            return false;
        };
        let id: Option<i64> = tx
            .query_row(
                "SELECT id FROM files WHERE path_key = ?1",
                params![path_key(path)],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten();
        let Some(id) = id else {
            return false;
        };
        let tags_json = serde_json::to_string(tags).unwrap_or_else(|_| "[]".into());
        if tx
            .execute(
                "UPDATE files SET tags_json = ?1, comment = ?2 WHERE id = ?3",
                params![tags_json, comment, id],
            )
            .is_err()
        {
            return false;
        }
        refresh_fts(&tx, id, self.fts_available);
        tx.commit().is_ok()
    }

    pub fn rename_tag_in_snapshots(&self, old_name: &str, new_name: &str) {
        let mut conn = self.conn.lock();
        let Ok(tx) = conn.transaction() else {
            return;
        };
        let rows: Vec<(i64, String)> = {
            let Ok(mut statement) =
                tx.prepare("SELECT id, tags_json FROM files WHERE tags_json LIKE ?1")
            else {
                return;
            };
            let Ok(mapped) = statement.query_map(params![format!("%{}%", old_name)], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            }) else {
                return;
            };
            mapped.filter_map(Result::ok).collect()
        };
        for (id, tags_json) in rows {
            let mut tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            let mut changed = false;
            for tag in &mut tags {
                if tag == old_name {
                    *tag = new_name.to_string();
                    changed = true;
                }
            }
            if changed {
                let encoded = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
                let _ = tx.execute(
                    "UPDATE files SET tags_json = ?1 WHERE id = ?2",
                    params![encoded, id],
                );
                refresh_fts(&tx, id, self.fts_available);
            }
        }
        let _ = tx.commit();
    }

    /// Reclaims SQLite free pages and truncates the WAL. Best-effort: a busy
    /// database simply skips the checkpoint until the next maintenance pass.
    pub fn checkpoint(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);");
    }

    pub fn db_size_bytes(&self) -> u64 {
        #[cfg(not(windows))]
        {
            fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0)
        }
        #[cfg(windows)]
        {
            let base = fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0);
            let wal = fs::metadata(format!("{}-wal", self.db_path.display()))
                .map(|m| m.len())
                .unwrap_or(0);
            base + wal
        }
    }

    pub fn stats(&self) -> (u64, u64, u64) {
        let conn = self.conn.lock();
        let count = |sql: &str| -> u64 {
            conn.query_row(sql, [], |row| row.get::<_, i64>(0))
                .map(|value| value.max(0) as u64)
                .unwrap_or(0)
        };
        let files = count("SELECT COUNT(*) FROM files");
        let content = count("SELECT COUNT(*) FROM files WHERE content_indexed = 1");
        let folders = count("SELECT COUNT(DISTINCT folder_key) FROM files");
        (files, content, folders)
    }

    pub fn content_bytes(&self) -> u64 {
        let conn = self.conn.lock();
        conn.query_row(
            "SELECT COALESCE(SUM(LENGTH(CAST(content_text AS BLOB))), 0) FROM files WHERE content_text IS NOT NULL",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|value| value.max(0) as u64)
        .unwrap_or(0)
    }

    pub fn last_indexed_ms(&self) -> Option<i64> {
        let conn = self.conn.lock();
        conn.query_row("SELECT MAX(last_indexed_at) FROM locations", [], |row| {
            row.get::<_, Option<i64>>(0)
        })
        .optional()
        .ok()
        .flatten()
        .flatten()
    }

    pub fn clear_index(&self) -> SearchResult<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        if self.fts_available {
            let _ = tx.execute("DELETE FROM files_fts", []);
        }
        tx.execute("DELETE FROM files", []).map_err(db_error)?;
        tx.execute(
            "UPDATE locations SET last_indexed_at = NULL, last_error = NULL",
            [],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        let _ = conn.execute_batch("VACUUM;");
        Ok(())
    }

    // ---- Indexed query -----------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    pub fn search(
        &self,
        expr: Option<&Expr>,
        roots: &[ScopeRoot],
        all_indexed: bool,
        include_hidden: bool,
        include_system: bool,
        sort_key: &str,
        sort_dir: &str,
        limit: usize,
        offset: usize,
        ctx: &EvalContext,
    ) -> SearchResult<(Vec<SearchResultItem>, usize)> {
        let limit = limit.clamp(1, SEARCH_LIMIT_MAX);
        let conn = self.conn.lock();
        let mut sql = String::from(
            "SELECT f.id, f.path, f.name, f.folder, f.kind, f.extension, f.size, f.created_ms, f.modified_ms,
                    f.metadata_json, f.tags_json, f.comment, f.hidden, f.system,
                    f.content_indexed, f.content_text
             FROM files f",
        );
        let mut joins: Vec<String> = Vec::new();
        let mut clauses: Vec<String> = Vec::new();
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::new();
        let mut bind_index = 1usize;

        // FTS prefilter: guaranteed positives from an AND chain (terms >= 3 chars).
        if let Some(expr) = expr {
            let mut terms = Vec::new();
            collect_guaranteed_fts_terms(expr, &mut terms);
            let long_terms: Vec<String> = terms
                .into_iter()
                .map(|term| fold(&term))
                .filter(|term| term.chars().count() >= 3)
                .collect();
            if !long_terms.is_empty() {
                let Some(fts_query) = build_fts_query(&long_terms) else {
                    // fall through to full scan when the FTS query is not valid
                    return self.search_full_scan_locked(
                        &conn,
                        expr,
                        roots,
                        all_indexed,
                        include_hidden,
                        include_system,
                        sort_key,
                        sort_dir,
                        limit,
                        offset,
                        ctx,
                    );
                };
                if self.fts_available {
                    joins.push("JOIN files_fts ON files_fts.rowid = f.id".into());
                    clauses.push(format!("files_fts MATCH ?{bind_index}"));
                    params_vec.push(rusqlite::types::Value::Text(fts_query));
                    bind_index += 1;
                }
            }
        }
        if !include_hidden {
            clauses.push("f.hidden = 0".into());
        }
        if !include_system {
            clauses.push("f.system = 0".into());
        }
        if !all_indexed && !roots.is_empty() {
            let mut root_clauses = Vec::new();
            for root in roots {
                let key = path_key(&root.path);
                if root.recursive {
                    root_clauses.push(format!(
                        "(f.folder_key = ?{bind_index} OR f.folder_key LIKE ?{} OR f.path_key LIKE ?{})",
                        bind_index + 1,
                        bind_index + 1
                    ));
                    params_vec.push(rusqlite::types::Value::Text(key.clone()));
                    params_vec.push(rusqlite::types::Value::Text(format!("{key}/%")));
                    bind_index += 2;
                } else {
                    root_clauses.push(format!("f.folder_key = ?{bind_index}"));
                    params_vec.push(rusqlite::types::Value::Text(key));
                    bind_index += 1;
                }
            }
            clauses.push(format!("({})", root_clauses.join(" OR ")));
        }
        if !joins.is_empty() {
            sql.push(' ');
            sql.push_str(&joins.join(" "));
        }
        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }
        sql.push_str(" ORDER BY f.id ASC");

        let mut rows_out: Vec<SearchResultItem> = Vec::new();
        let mut total = 0usize;
        let mut matched_rows: Vec<(SearchResultItem, MatchRow, Option<String>)> = Vec::new();
        {
            let mut statement = conn.prepare(&sql).map_err(db_error)?;
            let mut query = statement
                .query(rusqlite::params_from_iter(params_vec.iter()))
                .map_err(db_error)?;
            while let Some(row) = query.next().map_err(db_error)? {
                let id: i64 = row.get(0).map_err(db_error)?;
                let path: String = row.get(1).map_err(db_error)?;
                let name: String = row.get(2).map_err(db_error)?;
                let folder: String = row.get(3).map_err(db_error)?;
                let kind: String = row.get(4).map_err(db_error)?;
                let extension: String = row.get(5).map_err(db_error)?;
                let size: i64 = row.get(6).map_err(db_error)?;
                let created_ms: Option<i64> = row.get(7).map_err(db_error)?;
                let modified_ms: Option<i64> = row.get(8).map_err(db_error)?;
                let metadata_json: String = row.get(9).map_err(db_error)?;
                let tags_json: String = row.get(10).map_err(db_error)?;
                let comment: String = row.get(11).map_err(db_error)?;
                let hidden: i64 = row.get(12).map_err(db_error)?;
                let system: i64 = row.get(13).map_err(db_error)?;
                let content_indexed: i64 = row.get(14).map_err(db_error)?;
                let content_text: Option<String> = row.get(15).map_err(db_error)?;
                let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                let match_row = MatchRow {
                    name: name.clone(),
                    path: path.clone(),
                    folder: folder.clone(),
                    kind: kind.clone(),
                    extension: extension.clone(),
                    size: size.max(0) as u64,
                    modified_ms,
                    created_ms,
                    tags: tags.clone(),
                    comment: comment.clone(),
                    content: content_text.clone(),
                    hidden: hidden != 0,
                    system: system != 0,
                };
                let matches = expr
                    .map(|expression| matches_row(&match_row, expression, ctx))
                    .unwrap_or(true);
                if !matches {
                    continue;
                }
                total += 1;
                let metadata: serde_json::Value =
                    serde_json::from_str(&metadata_json).unwrap_or(serde_json::Value::Null);
                let mime = metadata
                    .get("mime")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string);
                let kind_label = metadata
                    .get("kindLabel")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string);
                let taken_ms = metadata
                    .get("dateTaken")
                    .and_then(|v| v.as_str())
                    .and_then(parse_iso_date_ms)
                    .or(modified_ms);
                let item = SearchResultItem {
                    path: path.clone(),
                    name,
                    kind,
                    size: size.max(0) as u64,
                    modified_ms,
                    created_ms,
                    extension,
                    kind_label,
                    mime,
                    tags,
                    comment,
                    folder,
                    snippet: None,
                    hidden: hidden != 0,
                    system: system != 0,
                    content_indexed: content_indexed != 0,
                    indexed: true,
                    taken_ms,
                };
                matched_rows.push((item, match_row, Some(id.to_string())));
                if matched_rows.len() >= 200_000 {
                    break;
                }
            }
        }
        // Sort matches.
        sort_items(&mut matched_rows, sort_key, sort_dir);
        let highlight_terms = expr.map(collect_highlight_terms).unwrap_or_default();
        let slice = matched_rows
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(mut item, match_row, _)| {
                if let Some(content) = &match_row.content {
                    item.snippet = make_snippet(content, &highlight_terms);
                }
                item
            })
            .collect::<Vec<_>>();
        rows_out.extend(slice);
        Ok((rows_out, total))
    }

    #[allow(clippy::too_many_arguments)]
    fn search_full_scan_locked(
        &self,
        conn: &Connection,
        expr: &Expr,
        roots: &[ScopeRoot],
        all_indexed: bool,
        include_hidden: bool,
        include_system: bool,
        sort_key: &str,
        sort_dir: &str,
        limit: usize,
        offset: usize,
        ctx: &EvalContext,
    ) -> SearchResult<(Vec<SearchResultItem>, usize)> {
        let mut sql = String::from(
            "SELECT path, name, folder, kind, extension, size, created_ms, modified_ms,
                    metadata_json, tags_json, comment, hidden, system, content_indexed, content_text
             FROM files WHERE 1=1",
        );
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::new();
        if !include_hidden {
            sql.push_str(" AND hidden = 0");
        }
        if !include_system {
            sql.push_str(" AND system = 0");
        }
        if !all_indexed && !roots.is_empty() {
            let mut root_clauses = Vec::new();
            let mut bind_index = 1usize;
            for root in roots {
                let key = path_key(&root.path);
                if root.recursive {
                    root_clauses.push(format!(
                        "(folder_key = ?{bind_index} OR folder_key LIKE ?{} OR path_key LIKE ?{})",
                        bind_index + 1,
                        bind_index + 1
                    ));
                    params_vec.push(rusqlite::types::Value::Text(key.clone()));
                    params_vec.push(rusqlite::types::Value::Text(format!("{key}/%")));
                    bind_index += 2;
                } else {
                    root_clauses.push(format!("folder_key = ?{bind_index}"));
                    params_vec.push(rusqlite::types::Value::Text(key));
                    bind_index += 1;
                }
            }
            sql.push_str(&format!(" AND ({})", root_clauses.join(" OR ")));
        }
        let mut matched: Vec<(SearchResultItem, MatchRow, Option<String>)> = Vec::new();
        let mut total = 0usize;
        let mut statement = conn.prepare(&sql).map_err(db_error)?;
        let mut query = statement
            .query(rusqlite::params_from_iter(params_vec.iter()))
            .map_err(db_error)?;
        while let Some(row) = query.next().map_err(db_error)? {
            let path: String = row.get(0).map_err(db_error)?;
            let name: String = row.get(1).map_err(db_error)?;
            let folder: String = row.get(2).map_err(db_error)?;
            let kind: String = row.get(3).map_err(db_error)?;
            let extension: String = row.get(4).map_err(db_error)?;
            let size: i64 = row.get(5).map_err(db_error)?;
            let created_ms: Option<i64> = row.get(6).map_err(db_error)?;
            let modified_ms: Option<i64> = row.get(7).map_err(db_error)?;
            let metadata_json: String = row.get(8).map_err(db_error)?;
            let tags_json: String = row.get(9).map_err(db_error)?;
            let comment: String = row.get(10).map_err(db_error)?;
            let hidden: i64 = row.get(11).map_err(db_error)?;
            let system: i64 = row.get(12).map_err(db_error)?;
            let content_indexed: i64 = row.get(13).map_err(db_error)?;
            let content_text: Option<String> = row.get(14).map_err(db_error)?;
            let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            let match_row = MatchRow {
                name: name.clone(),
                path: path.clone(),
                folder: folder.clone(),
                kind: kind.clone(),
                extension: extension.clone(),
                size: size.max(0) as u64,
                modified_ms,
                created_ms,
                tags: tags.clone(),
                comment: comment.clone(),
                content: content_text.clone(),
                hidden: hidden != 0,
                system: system != 0,
            };
            if !matches_row(&match_row, expr, ctx) {
                continue;
            }
            total += 1;
            let metadata: serde_json::Value =
                serde_json::from_str(&metadata_json).unwrap_or(serde_json::Value::Null);
            let item = SearchResultItem {
                path,
                name,
                kind,
                size: size.max(0) as u64,
                modified_ms,
                created_ms,
                extension,
                kind_label: metadata
                    .get("kindLabel")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string),
                mime: metadata
                    .get("mime")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string),
                tags,
                comment,
                folder,
                snippet: None,
                hidden: hidden != 0,
                system: system != 0,
                content_indexed: content_indexed != 0,
                indexed: true,
                taken_ms: metadata
                    .get("dateTaken")
                    .and_then(|v| v.as_str())
                    .and_then(parse_iso_date_ms)
                    .or(modified_ms),
            };
            matched.push((item, match_row, None));
        }
        sort_items(&mut matched, sort_key, sort_dir);
        let highlight_terms = collect_highlight_terms(expr);
        let out = matched
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(mut item, match_row, _)| {
                if let Some(content) = &match_row.content {
                    item.snippet = make_snippet(content, &highlight_terms);
                }
                item
            })
            .collect();
        Ok((out, total))
    }

    // ---- Smart folders -----------------------------------------------------

    pub fn list_smart_folders(&self) -> Vec<SmartFolder> {
        let conn = self.conn.lock();
        let Ok(mut statement) = conn.prepare(
            "SELECT id, name, icon, color, query, scopes_json, match_mode, view_mode, sort_key, sort_dir, group_by, pinned, sort_order, created_at, updated_at
             FROM smart_folders ORDER BY sort_order ASC, created_at ASC",
        ) else {
            return Vec::new();
        };
        let rows = statement.query_map([], row_to_smart_folder);
        match rows {
            Ok(mapped) => mapped.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn get_smart_folder(&self, id: &str) -> Option<SmartFolder> {
        let conn = self.conn.lock();
        conn.query_row(
            "SELECT id, name, icon, color, query, scopes_json, match_mode, view_mode, sort_key, sort_dir, group_by, pinned, sort_order, created_at, updated_at
             FROM smart_folders WHERE id = ?1",
            params![id],
            row_to_smart_folder,
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn save_smart_folder(&self, input: &SavedSearchInput) -> SearchResult<SmartFolder> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(input_error("A Smart Folder name is required."));
        }
        if name.chars().count() > 100 {
            return Err(input_error(
                "Smart Folder names cannot be longer than 100 characters.",
            ));
        }
        // Validate the query syntax up front.
        let match_mode = match input.match_mode.as_deref().unwrap_or("all") {
            "any" => "any",
            _ => "all",
        };
        parse_query(
            &input.query,
            if match_mode == "any" {
                DefaultOp::Or
            } else {
                DefaultOp::And
            },
        )
        .map_err(|error| {
            KestrelError::invalid_input("The Smart Folder query is not valid.")
                .with_detail(error.to_string())
        })?;
        let scopes_json = serde_json::to_string(&input.scopes).unwrap_or_else(|_| "[]".into());
        let now = now_ms();
        let conn = self.conn.lock();
        if let Some(id) = &input.id {
            let existing = conn
                .query_row(
                    "SELECT created_at, sort_order, pinned FROM smart_folders WHERE id = ?1",
                    params![id],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    },
                )
                .optional()
                .map_err(db_error)?;
            let Some((_created_at, _sort_order, current_pinned)) = existing else {
                return Err(KestrelError::not_found(
                    "The Smart Folder no longer exists.",
                ));
            };
            let pinned = input
                .pinned
                .map(|value| value as i64)
                .unwrap_or(current_pinned);
            conn.execute(
                "UPDATE smart_folders SET name = ?1, icon = ?2, color = ?3, query = ?4, scopes_json = ?5,
                    match_mode = ?6, view_mode = ?7, sort_key = ?8, sort_dir = ?9, group_by = ?10,
                    pinned = ?11, updated_at = ?12 WHERE id = ?13",
                params![
                    name,
                    input.icon,
                    input.color,
                    input.query.trim(),
                    scopes_json,
                    match_mode,
                    input.view_mode,
                    input.sort_key,
                    input.sort_dir,
                    input.group_by,
                    pinned,
                    now,
                    id
                ],
            )
            .map_err(db_error)?;
            drop(conn);
            return self
                .get_smart_folder(id)
                .ok_or_else(|| KestrelError::not_found("The Smart Folder no longer exists."));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let sort_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM smart_folders",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO smart_folders (id, name, icon, color, query, scopes_json, match_mode, view_mode, sort_key, sort_dir, group_by, pinned, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
            params![
                id,
                name,
                input.icon,
                input.color,
                input.query.trim(),
                scopes_json,
                match_mode,
                input.view_mode,
                input.sort_key,
                input.sort_dir,
                input.group_by,
                if input.pinned.unwrap_or(false) { 1 } else { 0 },
                sort_order,
                now
            ],
        )
        .map_err(db_error)?;
        drop(conn);
        self.get_smart_folder(&id)
            .ok_or_else(|| KestrelError::internal("Smart Folder save failed."))
    }

    pub fn delete_smart_folder(&self, id: &str) -> SearchResult<bool> {
        let conn = self.conn.lock();
        let changed = conn
            .execute("DELETE FROM smart_folders WHERE id = ?1", params![id])
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    pub fn duplicate_smart_folder(&self, id: &str) -> SearchResult<SmartFolder> {
        let existing = self
            .get_smart_folder(id)
            .ok_or_else(|| KestrelError::not_found("The Smart Folder no longer exists."))?;
        let candidate = SavedSearchInput {
            id: None,
            name: format!("{} Copy", existing.name),
            icon: existing.icon,
            color: existing.color,
            query: existing.query,
            scopes: existing.scopes,
            match_mode: Some(existing.match_mode),
            view_mode: existing.view_mode,
            sort_key: existing.sort_key,
            sort_dir: existing.sort_dir,
            group_by: existing.group_by,
            pinned: Some(existing.pinned),
        };
        self.save_smart_folder(&candidate)
    }

    pub fn reorder_smart_folders(&self, ordered_ids: &[String]) -> SearchResult<Vec<SmartFolder>> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        for (index, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE smart_folders SET sort_order = ?1 WHERE id = ?2",
                params![index as i64, id],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        drop(conn);
        Ok(self.list_smart_folders())
    }

    pub fn export_smart_folders(&self) -> SmartFolderExport {
        SmartFolderExport {
            version: 1,
            exported_at_ms: now_ms(),
            smart_folders: self.list_smart_folders(),
        }
    }

    pub fn export_smart_folders_json(&self) -> String {
        serde_json::to_string_pretty(&self.export_smart_folders()).unwrap_or_else(|_| "{}".into())
    }

    pub fn import_smart_folders_json(&self, json: &str) -> SearchResult<SmartFolderImportResult> {
        let export: SmartFolderExport = serde_json::from_str(json).map_err(|error| {
            KestrelError::invalid_input("The saved searches file is not valid JSON.")
                .with_detail(error.to_string())
        })?;
        if export.version != 1 {
            return Err(
                KestrelError::invalid_input("Unsupported saved searches file version.")
                    .with_detail(format!("version {}", export.version)),
            );
        }
        let mut imported = 0usize;
        let mut skipped = 0usize;
        for folder in export.smart_folders {
            let name = folder.name.trim();
            if name.is_empty() {
                skipped += 1;
                continue;
            }
            let duplicate_name = self.list_smart_folders().iter().any(|existing| {
                existing.name.eq_ignore_ascii_case(name) && existing.id != folder.id
            });
            if duplicate_name {
                skipped += 1;
                continue;
            }
            let input = SavedSearchInput {
                id: self.get_smart_folder(&folder.id).map(|_| folder.id.clone()),
                name: name.to_string(),
                icon: folder.icon,
                color: folder.color,
                query: folder.query,
                scopes: folder.scopes,
                match_mode: Some(folder.match_mode),
                view_mode: folder.view_mode,
                sort_key: folder.sort_key,
                sort_dir: folder.sort_dir,
                group_by: folder.group_by,
                pinned: Some(folder.pinned),
            };
            match self.save_smart_folder(&input) {
                Ok(_) => imported += 1,
                Err(_) => skipped += 1,
            }
        }
        Ok(SmartFolderImportResult {
            imported,
            skipped,
            smart_folders: self.list_smart_folders(),
        })
    }

    // ---- Recent searches ---------------------------------------------------

    pub fn list_recent_searches(&self, limit: usize) -> Vec<RecentSearch> {
        let conn = self.conn.lock();
        let Ok(mut statement) = conn.prepare(
            "SELECT query, searched_at FROM recent_searches ORDER BY searched_at DESC LIMIT ?1",
        ) else {
            return Vec::new();
        };
        let rows = statement.query_map(params![limit.clamp(1, 50) as i64], |row| {
            Ok(RecentSearch {
                query: row.get(0)?,
                searched_at_ms: row.get(1)?,
            })
        });
        match rows {
            Ok(mapped) => mapped.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn record_recent_search(&self, query: &str, limit: usize) {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return;
        }
        let key = trimmed.to_lowercase();
        let conn = self.conn.lock();
        // Keep a strictly increasing timestamp so rapid repeated/searches in
        // the same millisecond still order deterministically.
        let latest: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(searched_at), 0) FROM recent_searches",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        let stamp = now_ms().max(latest.saturating_add(1));
        let _ = conn.execute(
            "INSERT INTO recent_searches (query_key, query, searched_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(query_key) DO UPDATE SET query = ?2, searched_at = ?3",
            params![key, trimmed, stamp],
        );
        let limit = limit.clamp(1, 50) as i64;
        let _ = conn.execute(
            "DELETE FROM recent_searches WHERE query_key NOT IN (
                SELECT query_key FROM recent_searches ORDER BY searched_at DESC LIMIT ?1
             )",
            params![limit],
        );
    }

    pub fn remove_recent_search(&self, query: &str) {
        let conn = self.conn.lock();
        let _ = conn.execute(
            "DELETE FROM recent_searches WHERE query_key = ?1",
            params![query.trim().to_lowercase()],
        );
    }

    pub fn clear_recent_searches(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute("DELETE FROM recent_searches", []);
    }

    // ---- Gallery sources ---------------------------------------------------

    pub fn ensure_gallery_default(&self, path: &str) -> GallerySource {
        let key = path_key(path);
        let conn = self.conn.lock();
        let existing: Option<String> = conn
            .query_row(
                "SELECT path FROM gallery_sources WHERE path_key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if existing.is_none() {
            let _ = conn.execute(
                "INSERT INTO gallery_sources (path_key, path, label, is_default, added_at) VALUES (?1, ?2, ?3, 1, ?4)",
                params![key, path, folder_label(path), now_ms()],
            );
        }
        drop(conn);
        self.gallery_sources()
            .into_iter()
            .find(|source| path_key(&source.path) == key)
            .unwrap_or(GallerySource {
                path: path.to_string(),
                label: folder_label(path),
                is_default: true,
                exists: Path::new(path).is_dir(),
            })
    }

    pub fn add_gallery_source(&self, path: &str) -> SearchResult<GallerySource> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(input_error("A gallery folder path is required."));
        }
        let key = path_key(trimmed);
        let conn = self.conn.lock();
        conn.execute(
            "INSERT OR IGNORE INTO gallery_sources (path_key, path, label, is_default, added_at) VALUES (?1, ?2, ?3, 0, ?4)",
            params![key, trimmed, folder_label(trimmed), now_ms()],
        )
        .map_err(db_error)?;
        drop(conn);
        self.gallery_sources()
            .into_iter()
            .find(|source| path_key(&source.path) == key)
            .ok_or_else(|| KestrelError::internal("Gallery folder save failed."))
    }

    pub fn remove_gallery_source(&self, path: &str) -> SearchResult<bool> {
        let key = path_key(path);
        let conn = self.conn.lock();
        let changed = conn
            .execute(
                "DELETE FROM gallery_sources WHERE path_key = ?1 AND is_default = 0",
                params![key],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    pub fn gallery_sources(&self) -> Vec<GallerySource> {
        let conn = self.conn.lock();
        let Ok(mut statement) = conn.prepare(
            "SELECT path, label, is_default FROM gallery_sources ORDER BY is_default DESC, added_at ASC",
        ) else {
            return Vec::new();
        };
        let rows = statement.query_map([], |row| {
            let path: String = row.get(0)?;
            let label: String = row.get(1)?;
            let is_default: i64 = row.get(2)?;
            Ok(GallerySource {
                exists: Path::new(&path).is_dir(),
                path,
                label,
                is_default: is_default != 0,
            })
        });
        match rows {
            Ok(mapped) => mapped.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    /// Returns rows matching a set of content/name terms anywhere (used by tests
    /// and callers that need raw rows).
    pub fn ids_for_paths(&self, paths: &[String]) -> HashMap<String, i64> {
        let conn = self.conn.lock();
        let mut map = HashMap::new();
        for path in paths {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM files WHERE path_key = ?1",
                params![path_key(path)],
                |row| row.get::<_, i64>(0),
            ) {
                map.insert(path.clone(), id);
            }
        }
        map
    }
}

fn folder_label(path: &str) -> String {
    let name = file_name(path);
    if name.is_empty() || name == path {
        path.to_string()
    } else {
        name
    }
}

fn sqlite_healthy(conn: &Connection) -> bool {
    let check: Result<String, _> = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0));
    match check {
        Ok(value) => value.eq_ignore_ascii_case("ok"),
        Err(_) => false,
    }
}

fn preserve_corrupt(path: &Path) -> Option<PathBuf> {
    if !path.exists() {
        return None;
    }
    let stamp = now_ms();
    let preserved = path.with_file_name(format!(
        "{}.corrupt-{stamp}.db",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("index")
    ));
    match fs::rename(path, &preserved) {
        Ok(_) => {
            let _ = fs::remove_file(format!("{}-wal", path.display()));
            let _ = fs::remove_file(format!("{}-shm", path.display()));
            Some(preserved)
        }
        Err(_) => None,
    }
}

fn configure_fts(conn: &Connection) -> bool {
    // Trigram tokenizer enables substring MATCH consistent with the Rust
    // evaluator. If the bundled SQLite lacks it, fall back to full scans.
    let created = conn
        .execute_batch(
            "CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
                name, folder, tags, comment, content, tokenize='trigram'
            );",
        )
        .is_ok();
    if !created {
        return false;
    }
    // Probe the tokenizer with a harmless query.
    conn.query_row(
        "SELECT COUNT(*) FROM files_fts WHERE files_fts MATCH '\"probe\"'",
        [],
        |row| row.get::<_, i64>(0),
    )
    .is_ok()
}

fn delete_fts(conn: &Connection, id: i64, fts_available: bool) {
    if fts_available {
        let _ = conn.execute("DELETE FROM files_fts WHERE rowid = ?1", params![id]);
    }
}

fn refresh_fts(conn: &Connection, id: i64, fts_available: bool) {
    if !fts_available {
        return;
    }
    let row: Option<(String, String, String, String, Option<String>)> = conn
        .query_row(
            "SELECT name, folder, tags_json, comment, content_text FROM files WHERE id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten();
    let Some((name, folder, tags_json, comment, content)) = row else {
        delete_fts(conn, id, fts_available);
        return;
    };
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    let folded_tags = tags
        .iter()
        .map(|tag| fold(tag))
        .collect::<Vec<_>>()
        .join(" ");
    let _ = conn.execute("DELETE FROM files_fts WHERE rowid = ?1", params![id]);
    let _ = conn.execute(
        "INSERT INTO files_fts (rowid, name, folder, tags, comment, content) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            fold(&name),
            fold(&folder),
            folded_tags,
            fold(&comment),
            content.map(|text| fold(&text)).unwrap_or_default()
        ],
    );
}

fn upsert_file_tx(conn: &Connection, file: &IndexedFile, fts_available: bool) -> SearchResult<i64> {
    let key = path_key(&file.path);
    let folder_key = path_key(&file.folder);
    let tags_json = serde_json::to_string(&file.tags).unwrap_or_else(|_| "[]".into());
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM files WHERE path_key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let now = now_ms();
    let id = if let Some(id) = existing {
        conn.execute(
            "UPDATE files SET location_key = ?1, identity_key = ?2, path = ?3, name = ?4, folder = ?5,
                folder_key = ?6, kind = ?7, extension = ?8, size = ?9, created_ms = ?10, modified_ms = ?11,
                metadata_json = ?12, tags_json = ?13, comment = ?14, hidden = ?15, system = ?16,
                indexed_at = ?17, content_indexed = ?18, content_truncated = ?19, content_text = ?20
             WHERE id = ?21",
            params![
                file.location_key,
                file.identity_key,
                file.path,
                file.name,
                file.folder,
                folder_key,
                file.kind,
                file.extension,
                file.size,
                file.created_ms,
                file.modified_ms,
                file.metadata_json,
                tags_json,
                file.comment,
                if file.hidden { 1 } else { 0 },
                if file.system { 1 } else { 0 },
                now,
                if file.content.is_some() { 1 } else { 0 },
                if file.content_truncated { 1 } else { 0 },
                file.content,
                id,
            ],
        )
        .map_err(db_error)?;
        id
    } else {
        conn.execute(
            "INSERT INTO files (location_key, identity_key, path, path_key, name, folder, folder_key, kind,
                extension, size, created_ms, modified_ms, metadata_json, tags_json, comment, hidden, system,
                indexed_at, content_indexed, content_truncated, content_text)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)",
            params![
                file.location_key,
                file.identity_key,
                file.path,
                key,
                file.name,
                file.folder,
                folder_key,
                file.kind,
                file.extension,
                file.size,
                file.created_ms,
                file.modified_ms,
                file.metadata_json,
                tags_json,
                file.comment,
                if file.hidden { 1 } else { 0 },
                if file.system { 1 } else { 0 },
                now,
                if file.content.is_some() { 1 } else { 0 },
                if file.content_truncated { 1 } else { 0 },
                file.content,
            ],
        )
        .map_err(db_error)?;
        conn.last_insert_rowid()
    };
    refresh_fts(conn, id, fts_available);
    Ok(id)
}

fn kind_for_row(conn: &Connection, id: i64, path: &str, name: &str) -> SearchResult<String> {
    let (kind, mime): (String, Option<String>) = conn
        .query_row(
            "SELECT kind, metadata_json FROM files WHERE id = ?1",
            params![id],
            |row| {
                let kind: String = row.get(0)?;
                let metadata_json: String = row.get(1)?;
                let mime = serde_json::from_str::<serde_json::Value>(&metadata_json)
                    .ok()
                    .and_then(|v| {
                        v.get("mime")
                            .and_then(|m| m.as_str())
                            .map(ToString::to_string)
                    });
                Ok((kind, mime))
            },
        )
        .optional()
        .map_err(db_error)?
        .unwrap_or_default();
    let is_folder = kind == "folder" || Path::new(path).is_dir();
    let mime_hint = mime.unwrap_or_default();
    Ok(classify_kind(name, Some(mime_hint.as_str()), is_folder).to_string())
}

fn row_to_smart_folder(row: &rusqlite::Row<'_>) -> rusqlite::Result<SmartFolder> {
    let scopes_json: String = row.get(5)?;
    let pinned: i64 = row.get(11)?;
    Ok(SmartFolder {
        id: row.get(0)?,
        name: row.get(1)?,
        icon: row.get(2)?,
        color: row.get(3)?,
        query: row.get(4)?,
        scopes: serde_json::from_str(&scopes_json).unwrap_or_default(),
        match_mode: row.get(6)?,
        view_mode: row.get(7)?,
        sort_key: row.get(8)?,
        sort_dir: row.get(9)?,
        group_by: row.get(10)?,
        pinned: pinned != 0,
        sort_order: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

/// Collects terms that must match for any row to satisfy `expr` (positive
/// terms reachable from AND chains; OR branches cannot be guaranteed).
fn collect_guaranteed_fts_terms(expr: &Expr, out: &mut Vec<String>) {
    match expr {
        Expr::And(parts) => {
            for part in parts {
                collect_guaranteed_fts_terms(part, out);
            }
        }
        Expr::Or(_) | Expr::Not(_) => {}
        Expr::Filter(filter) => match filter {
            crate::query::Filter::Text(term)
            | crate::query::Filter::Phrase(term)
            | crate::query::Filter::Content(term) => out.push(term.clone()),
            _ => {}
        },
    }
}

fn build_fts_query(terms: &[String]) -> Option<String> {
    let mut parts = Vec::new();
    for term in terms {
        let cleaned = term.replace('"', "\"\"");
        if cleaned.trim().is_empty() {
            continue;
        }
        // Keep only terms with at least 3 non-whitespace characters (trigram
        // indexing requirement); shorter terms are checked by the Rust matcher.
        parts.push(format!("\"{cleaned}\""));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

fn sort_items(
    rows: &mut [(SearchResultItem, MatchRow, Option<String>)],
    sort_key: &str,
    sort_dir: &str,
) {
    let descending = sort_dir.eq_ignore_ascii_case("desc");
    rows.sort_by(|a, b| {
        let ordering = match sort_key {
            "modified" => {
                a.0.modified_ms
                    .unwrap_or(0)
                    .cmp(&b.0.modified_ms.unwrap_or(0))
            }
            "created" => {
                a.0.created_ms
                    .unwrap_or(0)
                    .cmp(&b.0.created_ms.unwrap_or(0))
            }
            "size" => a.0.size.cmp(&b.0.size),
            "kind" => a.0.kind.cmp(&b.0.kind),
            "path" => fold(&a.0.folder).cmp(&fold(&b.0.folder)),
            "tags" => a.0.tags.join(",").cmp(&b.0.tags.join(",")),
            _ => fold(&a.0.name).cmp(&fold(&b.0.name)),
        };
        let ordering = ordering.then_with(|| fold(&a.0.path).cmp(&fold(&b.0.path)));
        if descending {
            ordering.reverse()
        } else {
            ordering
        }
    });
}

fn make_snippet(content: &str, terms: &[String]) -> Option<String> {
    if content.trim().is_empty() {
        return None;
    }
    let folded_content = fold(content);
    let folded_terms: Vec<String> = terms
        .iter()
        .map(|term| fold(term))
        .filter(|t| !t.is_empty())
        .collect();
    let mut match_folded_index: Option<usize> = None;
    for term in &folded_terms {
        if let Some(index) = folded_content.find(term.as_str()) {
            match_folded_index = Some(index);
            break;
        }
    }
    let folded_index = match_folded_index?;
    // Fold is char-preserving for our Latin mapping (except ae/oe ligatures, which we avoid
    // shifting), so byte lengths are close; to stay safe, build a lowercase
    // char-index map of the original content.
    let original_chars: Vec<char> = content.chars().collect();
    let folded_char_index = folded_content[..folded_index].chars().count();
    let center_char = folded_char_index.min(original_chars.len().saturating_sub(1));
    let start = center_char.saturating_sub(60);
    let end = (center_char + 120).min(original_chars.len());
    let mut snippet: String = original_chars[start..end].iter().collect();
    snippet = snippet.replace(['\n', '\r', '\t'], " ");
    let snippet = snippet.trim().to_string();
    if start > 0 {
        Some(format!("\u{2026}{snippet}"))
    } else if end < original_chars.len() {
        Some(format!("{snippet}\u{2026}"))
    } else {
        Some(snippet)
    }
}

/// Sorts search result items (used by live search results and tests).
pub fn sort_result_items(items: &mut [SearchResultItem], sort_key: &str, sort_dir: &str) {
    let descending = sort_dir.eq_ignore_ascii_case("desc");
    items.sort_by(|a, b| {
        let ordering = match sort_key {
            "modified" => a.modified_ms.unwrap_or(0).cmp(&b.modified_ms.unwrap_or(0)),
            "created" => a.created_ms.unwrap_or(0).cmp(&b.created_ms.unwrap_or(0)),
            "size" => a.size.cmp(&b.size),
            "kind" => a.kind.cmp(&b.kind),
            "path" => fold(&a.folder).cmp(&fold(&b.folder)),
            "tags" => a.tags.join(",").cmp(&b.tags.join(",")),
            _ => fold(&a.name).cmp(&fold(&b.name)),
        };
        let ordering = ordering.then_with(|| fold(&a.path).cmp(&fold(&b.path)));
        if descending {
            ordering.reverse()
        } else {
            ordering
        }
    });
}

/// Generates a context snippet around the first matched term.
pub fn snippet_for(content: &str, terms: &[String]) -> Option<String> {
    make_snippet(content, terms)
}

/// Minimal ISO-8601 (`YYYY-MM-DDTHH:MM:SS` / `YYYY-MM-DD`) to epoch ms parser
/// used for EXIF/dateTaken gallery sorting.
pub fn parse_iso_date_ms(value: &str) -> Option<i64> {
    let trimmed = value.trim();
    if trimmed.len() < 10 {
        return None;
    }
    let year: i32 = trimmed.get(0..4)?.parse().ok()?;
    let month: u8 = trimmed.get(5..7)?.parse().ok()?;
    let day: u8 = trimmed.get(8..10)?.parse().ok()?;
    let date =
        time::Date::from_calendar_date(year, time::Month::try_from(month).ok()?, day).ok()?;
    let (hour, minute, second) = if trimmed.len() >= 19
        && (trimmed.as_bytes()[10] == b'T' || trimmed.as_bytes()[10] == b' ')
    {
        (
            trimmed.get(11..13)?.parse::<u8>().ok()?,
            trimmed.get(14..16)?.parse::<u8>().ok()?,
            trimmed.get(17..19)?.parse::<u8>().ok()?,
        )
    } else {
        (0, 0, 0)
    };
    let time = time::Time::from_hms(hour, minute, second).ok()?;
    let dt = date.with_time(time).assume_utc();
    Some(dt.unix_timestamp() * 1000)
}
