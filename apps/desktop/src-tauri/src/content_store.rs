//! Phase 6 content store: SQLite-backed tags, comments, folder customization,
//! metadata cache and tag change log. Kept in the desktop layer because it is
//! application persistence, while all extraction/domain logic lives in the
//! Tauri-free crates.

use crate::AppPaths;
use kestrel_core::{ErrorCode, FileIdentity, KestrelError};
use kestrel_metadata::ExtractedMetadata;
use kestrel_ops::{JobOrigin, JobStatus, OperationJob, OperationKind};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub fn path_key(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = if normalized.len() > 1 {
        normalized.trim_end_matches('/').to_string()
    } else {
        normalized
    };
    #[cfg(windows)]
    {
        trimmed.replace('/', "\\").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed
    }
}

fn platform_file_identity(path: &Path) -> Option<FileIdentity> {
    #[cfg(windows)]
    {
        return kestrel_platform_win::file_identity(path).ok();
    }
    #[cfg(target_os = "linux")]
    {
        return kestrel_platform_linux::file_identity(path).ok();
    }
    #[cfg(target_os = "macos")]
    {
        return kestrel_platform_macos::file_identity(path).ok();
    }
    #[allow(unreachable_code)]
    {
        let _ = path;
        None
    }
}

pub(crate) fn platform_read_portable_metadata(
    path: &Path,
    name: &str,
) -> Result<Option<String>, KestrelError> {
    #[cfg(windows)]
    {
        return kestrel_platform_win::read_portable_metadata(path, name);
    }
    #[cfg(target_os = "linux")]
    {
        return kestrel_platform_linux::read_portable_metadata(path, name);
    }
    #[cfg(target_os = "macos")]
    {
        return kestrel_platform_macos::read_portable_metadata(path, name);
    }
    #[allow(unreachable_code)]
    {
        let _ = (path, name);
        Ok(None)
    }
}

pub(crate) fn platform_write_portable_metadata(
    path: &Path,
    name: &str,
    value: &str,
) -> Result<bool, KestrelError> {
    #[cfg(windows)]
    {
        return kestrel_platform_win::write_portable_metadata(path, name, value);
    }
    #[cfg(target_os = "linux")]
    {
        return kestrel_platform_linux::write_portable_metadata(path, name, value);
    }
    #[cfg(target_os = "macos")]
    {
        return kestrel_platform_macos::write_portable_metadata(path, name, value);
    }
    #[allow(unreachable_code)]
    {
        let _ = (path, name, value);
        Ok(false)
    }
}

/// Stable file identity with a path fallback when the OS identity API fails.
/// One pending metadata-cache row for batched persistence during indexing.
pub struct MetadataCacheEntry {
    pub path: String,
    pub identity_key: String,
    pub modified_ms: Option<i64>,
    pub size: Option<u64>,
    pub metadata: ExtractedMetadata,
}

type MetadataCacheRow = (String, String, Option<i64>, Option<i64>, String, i64);

pub fn identity_for_path(path: &str) -> FileIdentity {
    if let Some(identity) = platform_file_identity(Path::new(path)) {
        return identity;
    }
    FileIdentity::path_fallback(path)
}

fn db_error(error: rusqlite::Error) -> KestrelError {
    KestrelError::internal("The content database operation failed.").with_detail(error.to_string())
}

fn valid_color(color: &str) -> bool {
    let bytes = color.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_tag_name(name: &str) -> Result<String, KestrelError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "A tag name is required.",
        ));
    }
    if trimmed.chars().count() > 64 {
        return Err(KestrelError::new(
            ErrorCode::NameTooLong,
            "Tag names cannot be longer than 64 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_tag_color(color: &str) -> Result<String, KestrelError> {
    let trimmed = color.trim();
    if !valid_color(trimmed) {
        return Err(KestrelError::invalid_input(
            "Tag colors must be #rrggbb hex values.",
        ));
    }
    Ok(trimmed.to_ascii_lowercase())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagRecord {
    pub id: String,
    pub name: String,
    pub color: String,
    pub builtin: bool,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagMutationResult {
    pub updated: usize,
    pub portable_written: usize,
    pub portable_skipped: usize,
    pub can_undo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagTransferResult {
    pub path: String,
    pub tags: usize,
    pub assignments: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCustomization {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

impl FolderCustomization {
    pub fn is_empty(&self) -> bool {
        self.color.is_none() && self.label.is_none() && self.icon.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaggedItemInfo {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    pub tags: Vec<String>,
    pub missing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagDefinitionExport {
    id: String,
    name: String,
    color: String,
    #[serde(default)]
    builtin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagAssignmentExport {
    identity_key: String,
    path: String,
    tag_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentExport {
    path: String,
    comments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagExportBundle {
    version: u32,
    exported_at_ms: i64,
    tags: Vec<TagDefinitionExport>,
    assignments: Vec<TagAssignmentExport>,
    #[serde(default)]
    comments: Vec<CommentExport>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagChangeRecord {
    changes: Vec<TagChangeItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagChangeItem {
    op: String,
    identity_key: String,
    path_key: String,
    path: String,
    tag_id: String,
}

#[derive(Debug, Clone)]
struct PortableTagEntry {
    id: String,
    name: String,
    color: String,
}

pub struct ContentStore {
    conn: Mutex<Connection>,
}

const BUILTIN_TAGS: [(&str, &str, &str); 7] = [
    ("red", "Red", "#ff3b30"),
    ("orange", "Orange", "#ff9500"),
    ("yellow", "Yellow", "#ffcc00"),
    ("green", "Green", "#34c759"),
    ("blue", "Blue", "#007aff"),
    ("purple", "Purple", "#af52de"),
    ("gray", "Gray", "#8e8e93"),
];

impl ContentStore {
    pub fn open(paths: &AppPaths) -> Self {
        let _ = paths.ensure_dirs();
        let db_path = paths.config_dir.join("content.db");
        let conn = Connection::open(&db_path).unwrap_or_else(|_| {
            Connection::open_in_memory().expect("in-memory content database must open")
        });
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.initialize();
        store
    }

    #[cfg(test)]
    pub fn open_at(path: &Path) -> Self {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let conn = Connection::open(path).expect("open test content db");
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.initialize();
        store
    }

    fn initialize(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
        let _ = conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tags (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                color TEXT NOT NULL,
                builtin INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS file_tags (
                identity_key TEXT NOT NULL,
                path_key TEXT NOT NULL,
                path TEXT NOT NULL,
                tag_id TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (identity_key, tag_id),
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_file_tags_path ON file_tags(path_key);
            CREATE TABLE IF NOT EXISTS file_properties (
                identity_key TEXT PRIMARY KEY,
                path_key TEXT NOT NULL,
                path TEXT NOT NULL,
                comments TEXT,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_file_props_path ON file_properties(path_key);
            CREATE TABLE IF NOT EXISTS folder_customizations (
                path_key TEXT PRIMARY KEY,
                path TEXT NOT NULL,
                color TEXT,
                label TEXT,
                icon TEXT,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS metadata_cache (
                path_key TEXT PRIMARY KEY,
                identity_key TEXT,
                modified_ms INTEGER,
                size INTEGER,
                metadata_json TEXT NOT NULL,
                extracted_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tag_change_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at INTEGER NOT NULL,
                payload_json TEXT NOT NULL
            );",
        );
        let seeded: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'builtin_tags_seeded'",
                [],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if seeded.is_none() {
            let now = now_ms();
            for (index, (id, name, color)) in BUILTIN_TAGS.iter().enumerate() {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO tags (id, name, color, builtin, sort_order, created_at)
                     VALUES (?1, ?2, ?3, 1, ?4, ?5)",
                    params![id, name, color, index as i64, now],
                );
            }
            let _ = conn.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES ('builtin_tags_seeded', '1')",
                [],
            );
        }
    }

    // ---- Tags -------------------------------------------------------------

    pub fn list_tags(&self) -> Vec<TagRecord> {
        let conn = self.conn.lock();
        let mut statement = match conn.prepare(
            "SELECT t.id, t.name, t.color, t.builtin,
                    (SELECT COUNT(*) FROM file_tags ft WHERE ft.tag_id = t.id)
             FROM tags t ORDER BY t.sort_order ASC, t.name COLLATE NOCASE ASC",
        ) {
            Ok(statement) => statement,
            Err(_) => return Vec::new(),
        };
        let rows = statement.query_map([], |row| {
            let builtin: i64 = row.get(3)?;
            let count: i64 = row.get(4)?;
            Ok(TagRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                builtin: builtin != 0,
                count: count.max(0) as u32,
            })
        });
        match rows {
            Ok(mapped) => mapped.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn create_tag(&self, name: &str, color: &str) -> Result<TagRecord, KestrelError> {
        let name = validate_tag_name(name)?;
        let color = validate_tag_color(color)?;
        let conn = self.conn.lock();
        let duplicate: Option<String> = conn
            .query_row(
                "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if duplicate.is_some() {
            return Err(KestrelError::new(
                ErrorCode::AlreadyExists,
                "A tag with that name already exists.",
            ));
        }
        let sort_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tags",
                [],
                |row| row.get(0),
            )
            .unwrap_or(1);
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO tags (id, name, color, builtin, sort_order, created_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![id, name, color, sort_order, now_ms()],
        )
        .map_err(db_error)?;
        Ok(TagRecord {
            id,
            name,
            color,
            builtin: false,
            count: 0,
        })
    }

    pub fn update_tag(
        &self,
        id: &str,
        name: Option<&str>,
        color: Option<&str>,
    ) -> Result<TagRecord, KestrelError> {
        let conn = self.conn.lock();
        let existing: Option<(String, String, i64)> = conn
            .query_row(
                "SELECT name, color, builtin FROM tags WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((old_name, old_color, builtin)) = existing else {
            return Err(KestrelError::not_found("The tag no longer exists."));
        };
        let new_name = match name {
            Some(value) => validate_tag_name(value)?,
            None => old_name,
        };
        let new_color = match color {
            Some(value) => validate_tag_color(value)?,
            None => old_color,
        };
        let duplicate: Option<String> = conn
            .query_row(
                "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE AND id <> ?2",
                params![new_name, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if duplicate.is_some() {
            return Err(KestrelError::new(
                ErrorCode::AlreadyExists,
                "A tag with that name already exists.",
            ));
        }
        conn.execute(
            "UPDATE tags SET name = ?1, color = ?2 WHERE id = ?3",
            params![new_name, new_color, id],
        )
        .map_err(db_error)?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM file_tags WHERE tag_id = ?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        Ok(TagRecord {
            id: id.to_string(),
            name: new_name,
            color: new_color,
            builtin: builtin != 0,
            count: count.max(0) as u32,
        })
    }

    pub fn delete_tag(&self, id: &str) -> Result<(), KestrelError> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM file_tags WHERE tag_id = ?1", params![id])
            .map_err(db_error)?;
        let affected = conn
            .execute("DELETE FROM tags WHERE id = ?1", params![id])
            .map_err(db_error)?;
        if affected == 0 {
            return Err(KestrelError::not_found("The tag no longer exists."));
        }
        Ok(())
    }

    fn tag_definitions(conn: &Connection) -> HashMap<String, TagRecord> {
        let mut out = HashMap::new();
        let Ok(mut statement) = conn.prepare("SELECT id, name, color, builtin FROM tags") else {
            return out;
        };
        let rows = statement.query_map([], |row| {
            let builtin: i64 = row.get(3)?;
            Ok(TagRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                builtin: builtin != 0,
                count: 0,
            })
        });
        if let Ok(mapped) = rows {
            for row in mapped.flatten() {
                out.insert(row.id.clone(), row);
            }
        }
        out
    }

    fn parse_portable_tags(value: &str) -> Vec<PortableTagEntry> {
        let Ok(json) = serde_json::from_str::<serde_json::Value>(value) else {
            return Vec::new();
        };
        let Some(array) = json.get("tags").and_then(|tags| tags.as_array()) else {
            return Vec::new();
        };
        array
            .iter()
            .filter_map(|item| {
                let id = item.get("id")?.as_str()?.to_string();
                let name = item.get("name")?.as_str()?.to_string();
                let color = item
                    .get("color")
                    .and_then(|color| color.as_str())
                    .filter(|color| valid_color(color))
                    .unwrap_or("#8e8e93")
                    .to_string();
                Some(PortableTagEntry { id, name, color })
            })
            .take(64)
            .collect()
    }

    fn ensure_portable_tag_definition(
        conn: &Connection,
        entry: &PortableTagEntry,
        now: i64,
    ) -> Option<String> {
        if let Some(id) = conn
            .query_row(
                "SELECT id FROM tags WHERE id = ?1 OR name = ?2 COLLATE NOCASE LIMIT 1",
                params![entry.id, entry.name],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
        {
            return Some(id);
        }
        let name = validate_tag_name(&entry.name).ok()?;
        let color = validate_tag_color(&entry.color).unwrap_or_else(|_| "#8e8e93".to_string());
        let sort_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tags",
                [],
                |row| row.get(0),
            )
            .unwrap_or(1);
        if conn
            .execute(
                "INSERT OR IGNORE INTO tags (id, name, color, builtin, sort_order, created_at)
                 VALUES (?1, ?2, ?3, 0, ?4, ?5)",
                params![entry.id, name, color, sort_order, now],
            )
            .is_err()
        {
            return None;
        }
        Some(entry.id.clone())
    }

    fn merge_portable_tags_locked(conn: &mut Connection, path: &str) {
        let portable = platform_read_portable_metadata(Path::new(path), "kestrel.tags");
        let Ok(Some(value)) = portable else {
            return;
        };
        let entries = Self::parse_portable_tags(&value);
        if entries.is_empty() {
            return;
        }
        let identity = identity_for_path(path);
        let key = path_key(path);
        let now = now_ms();
        for entry in entries {
            let Some(tag_id) = Self::ensure_portable_tag_definition(conn, &entry, now) else {
                continue;
            };
            let _ = conn.execute(
                "INSERT OR IGNORE INTO file_tags (identity_key, path_key, path, tag_id, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![identity.key, key, path, tag_id, now],
            );
        }
    }

    /// Snapshot of tag names and comments keyed by normalized `path_key` for
    /// the Phase 8 indexer/live search enrichment (one query per table instead
    /// of per-file lookups).
    pub fn search_snapshot(&self) -> HashMap<String, (Vec<String>, String)> {
        let conn = self.conn.lock();
        let definitions = Self::tag_definitions(&conn);
        let mut out: HashMap<String, (Vec<String>, String)> = HashMap::new();
        if let Ok(mut statement) =
            conn.prepare("SELECT ft.path_key, ft.tag_id FROM file_tags ft ORDER BY ft.path_key")
        {
            if let Ok(rows) = statement.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }) {
                for (key, tag_id) in rows.flatten() {
                    let Some(definition) = definitions.get(&tag_id) else {
                        continue;
                    };
                    let entry = out.entry(key).or_default();
                    if !entry.0.iter().any(|name| name == &definition.name) {
                        entry.0.push(definition.name.clone());
                    }
                }
            }
        }
        if let Ok(mut statement) = conn.prepare(
            "SELECT path_key, comments FROM file_properties WHERE comments IS NOT NULL AND comments <> ''",
        ) {
            if let Ok(rows) = statement.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }) {
                for (key, comment) in rows.flatten() {
                    out.entry(key).or_default().1 = comment;
                }
            }
        }
        for (tags, _) in out.values_mut() {
            tags.sort_by_key(|name| name.to_lowercase());
        }
        out
    }

    pub fn tags_for_paths(
        &self,
        paths: &[String],
        portable_sync: bool,
    ) -> HashMap<String, Vec<TagRecord>> {
        if paths.is_empty() {
            return HashMap::new();
        }
        let mut conn = self.conn.lock();
        if portable_sync {
            for path in paths {
                Self::merge_portable_tags_locked(&mut conn, path);
            }
        }
        let definitions = Self::tag_definitions(&conn);
        let key_to_paths: HashMap<String, Vec<String>> = {
            let mut map: HashMap<String, Vec<String>> = HashMap::new();
            for path in paths {
                map.entry(path_key(path)).or_default().push(path.clone());
            }
            map
        };
        let mut result: HashMap<String, Vec<TagRecord>> = HashMap::new();
        let keys: Vec<String> = key_to_paths.keys().cloned().collect();
        for chunk in keys.chunks(400) {
            let placeholders = std::iter::repeat_n("?", chunk.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT path_key, tag_id FROM file_tags WHERE path_key IN ({placeholders})"
            );
            let Ok(mut statement) = conn.prepare(&sql) else {
                continue;
            };
            let params_iter: Vec<&dyn rusqlite::ToSql> = chunk
                .iter()
                .map(|key| key as &dyn rusqlite::ToSql)
                .collect();
            let rows = statement.query_map(params_iter.as_slice(), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            });
            let Ok(mapped) = rows else {
                continue;
            };
            for (key, tag_id) in mapped.flatten() {
                let Some(definition) = definitions.get(&tag_id) else {
                    continue;
                };
                let Some(paths_for_key) = key_to_paths.get(&key) else {
                    continue;
                };
                for original in paths_for_key {
                    let entry = result.entry(original.clone()).or_default();
                    if !entry.iter().any(|tag| tag.id == tag_id) {
                        entry.push(definition.clone());
                    }
                }
            }
        }
        for tags in result.values_mut() {
            tags.sort_by_key(|tag| tag.name.to_lowercase());
        }
        result
    }

    /// Lists files/folders carrying `tag_id` for the Tags view. Missing/offline
    /// items are reported with `missing = true` rather than hidden.
    pub fn list_tagged_items(&self, tag_id: &str) -> Vec<TaggedItemInfo> {
        let conn = self.conn.lock();
        let definitions = Self::tag_definitions(&conn);
        let mut paths = Vec::new();
        let select_sql = if tag_id == "*" {
            "SELECT path, path_key FROM file_tags ORDER BY path COLLATE NOCASE"
        } else {
            "SELECT path, path_key FROM file_tags WHERE tag_id = ?1 ORDER BY path COLLATE NOCASE"
        };
        if let Ok(mut statement) = conn.prepare(select_sql) {
            let row_iter: Result<Vec<(String, String)>, rusqlite::Error> = if tag_id == "*" {
                statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                    .map(|rows| rows.flatten().collect())
            } else {
                statement
                    .query_map(params![tag_id], |row| Ok((row.get(0)?, row.get(1)?)))
                    .map(|rows| rows.flatten().collect())
            };
            if let Ok(found) = row_iter {
                for (path, key) in found {
                    if !paths
                        .iter()
                        .any(|(existing, _): &(String, String)| *existing == path)
                    {
                        paths.push((path, key));
                    }
                }
            }
        }
        let mut items = Vec::new();
        for (path, key) in paths {
            let mut tag_names = Vec::new();
            if let Ok(mut statement) = conn.prepare(
                "SELECT t.id FROM file_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.path_key = ?1",
            ) {
                if let Ok(rows) = statement.query_map(params![key], |row| row.get::<_, String>(0)) {
                    for id in rows.flatten() {
                        if let Some(def) = definitions.get(&id) {
                            if !tag_names.contains(&def.name) {
                                tag_names.push(def.name.clone());
                            }
                        }
                    }
                }
            }
            let name = Path::new(&path)
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            match fs::symlink_metadata(&path) {
                Ok(meta) => {
                    let is_dir = meta.is_dir();
                    items.push(TaggedItemInfo {
                        path: path.clone(),
                        name,
                        kind: if is_dir {
                            "folder".to_string()
                        } else {
                            "file".to_string()
                        },
                        size: if is_dir { 0 } else { meta.len() },
                        modified_ms: meta
                            .modified()
                            .ok()
                            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                            .map(|duration| duration.as_millis() as i64),
                        tags: tag_names,
                        missing: false,
                        error: None,
                    });
                }
                Err(error) => {
                    items.push(TaggedItemInfo {
                        path: path.clone(),
                        name,
                        kind: "file".to_string(),
                        size: 0,
                        modified_ms: None,
                        tags: tag_names,
                        missing: true,
                        error: Some(error.to_string()),
                    });
                }
            }
        }
        items.sort_by_key(|item| item.name.to_lowercase());
        items
    }

    pub fn set_tags(
        &self,
        paths: &[String],
        add_tag_ids: &[String],
        remove_tag_ids: &[String],
        portable_sync: bool,
    ) -> Result<TagMutationResult, KestrelError> {
        if paths.is_empty() {
            return Ok(TagMutationResult {
                updated: 0,
                portable_written: 0,
                portable_skipped: 0,
                can_undo: self.can_undo_tag_change(),
            });
        }
        let mut conn = self.conn.lock();
        let definitions = Self::tag_definitions(&conn);
        for tag_id in add_tag_ids {
            if !definitions.contains_key(tag_id) {
                return Err(KestrelError::not_found("The tag no longer exists."));
            }
        }
        for tag_id in remove_tag_ids {
            if !definitions.contains_key(tag_id) {
                return Err(KestrelError::not_found("The tag no longer exists."));
            }
        }
        let now = now_ms();
        let mut changes: Vec<TagChangeItem> = Vec::new();
        let mut updated = 0usize;
        let tx = conn.transaction().map_err(db_error)?;
        for path in paths {
            let identity = identity_for_path(path);
            let key = path_key(path);
            for tag_id in remove_tag_ids {
                let existed: Option<String> = tx
                    .query_row(
                        "SELECT identity_key FROM file_tags
                         WHERE tag_id = ?1 AND (path_key = ?2 OR identity_key = ?3) LIMIT 1",
                        params![tag_id, key, identity.key],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(db_error)?;
                if existed.is_some() {
                    tx.execute(
                        "DELETE FROM file_tags
                         WHERE tag_id = ?1 AND (path_key = ?2 OR identity_key = ?3)",
                        params![tag_id, key, identity.key],
                    )
                    .map_err(db_error)?;
                    changes.push(TagChangeItem {
                        op: "remove".to_string(),
                        identity_key: identity.key.clone(),
                        path_key: key.clone(),
                        path: path.clone(),
                        tag_id: tag_id.clone(),
                    });
                    updated += 1;
                }
            }
            for tag_id in add_tag_ids {
                if remove_tag_ids.contains(tag_id) {
                    continue;
                }
                let existed: Option<String> = tx
                    .query_row(
                        "SELECT identity_key FROM file_tags
                         WHERE tag_id = ?1 AND (path_key = ?2 OR identity_key = ?3) LIMIT 1",
                        params![tag_id, key, identity.key],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(db_error)?;
                if existed.is_some() {
                    // Refresh path display/key (e.g. after a rename) without duplicating.
                    tx.execute(
                        "UPDATE file_tags SET path_key = ?1, path = ?2
                         WHERE tag_id = ?3 AND (path_key = ?1 OR identity_key = ?4)",
                        params![key, path, tag_id, identity.key],
                    )
                    .map_err(db_error)?;
                    continue;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO file_tags
                     (identity_key, path_key, path, tag_id, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![identity.key, key, path, tag_id, now],
                )
                .map_err(db_error)?;
                changes.push(TagChangeItem {
                    op: "add".to_string(),
                    identity_key: identity.key.clone(),
                    path_key: key.clone(),
                    path: path.clone(),
                    tag_id: tag_id.clone(),
                });
                updated += 1;
            }
        }
        if !changes.is_empty() {
            let record = TagChangeRecord { changes };
            let payload = serde_json::to_string(&record).unwrap_or_else(|_| "{}".to_string());
            tx.execute(
                "INSERT INTO tag_change_log (created_at, payload_json) VALUES (?1, ?2)",
                params![now, payload],
            )
            .map_err(db_error)?;
            tx.execute(
                "DELETE FROM tag_change_log WHERE id NOT IN
                 (SELECT id FROM tag_change_log ORDER BY id DESC LIMIT 50)",
                [],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        let can_undo = self.can_undo_tag_change_locked(&conn);
        drop(conn);

        let mut portable_written = 0usize;
        let mut portable_skipped = 0usize;
        if portable_sync {
            for path in paths {
                let tags = self.tags_for_paths(std::slice::from_ref(path), false);
                let Some(list) = tags.get(path) else {
                    portable_skipped += 1;
                    continue;
                };
                let payload = serde_json::json!({
                    "version": 1,
                    "tags": list.iter().map(|tag| serde_json::json!({
                        "id": tag.id,
                        "name": tag.name,
                        "color": tag.color,
                    })).collect::<Vec<_>>()
                });
                let text = payload.to_string();
                let written =
                    platform_write_portable_metadata(Path::new(path), "kestrel.tags", &text)
                        .unwrap_or(false);
                if written {
                    portable_written += 1;
                } else {
                    portable_skipped += 1;
                }
            }
        }
        Ok(TagMutationResult {
            updated,
            portable_written,
            portable_skipped,
            can_undo,
        })
    }

    fn can_undo_tag_change_locked(&self, conn: &Connection) -> bool {
        conn.query_row("SELECT COUNT(*) FROM tag_change_log", [], |row| {
            row.get::<_, i64>(0)
        })
        .map(|count| count > 0)
        .unwrap_or(false)
    }

    pub fn can_undo_tag_change(&self) -> bool {
        let conn = self.conn.lock();
        self.can_undo_tag_change_locked(&conn)
    }

    /// Undoes the most recent tag batch change using the persisted change log.
    pub fn undo_last_tag_change(&self) -> Result<bool, KestrelError> {
        let mut conn = self.conn.lock();
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT id, payload_json FROM tag_change_log ORDER BY id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((log_id, payload)) = row else {
            return Ok(false);
        };
        let record: TagChangeRecord = serde_json::from_str(&payload).map_err(|error| {
            KestrelError::internal("The tag change log entry is corrupt.")
                .with_detail(error.to_string())
        })?;
        let tx = conn.transaction().map_err(db_error)?;
        for change in record.changes.iter().rev() {
            if change.op == "add" {
                tx.execute(
                    "DELETE FROM file_tags
                     WHERE tag_id = ?1 AND (identity_key = ?2 OR path_key = ?3)",
                    params![change.tag_id, change.identity_key, change.path_key],
                )
                .map_err(db_error)?;
            } else {
                let exists: bool = tx
                    .query_row(
                        "SELECT 1 FROM tags WHERE id = ?1",
                        params![change.tag_id],
                        |_| Ok(()),
                    )
                    .optional()
                    .map_err(db_error)?
                    .is_some();
                if exists {
                    tx.execute(
                        "INSERT OR REPLACE INTO file_tags
                         (identity_key, path_key, path, tag_id, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![
                            change.identity_key,
                            change.path_key,
                            change.path,
                            change.tag_id,
                            now_ms()
                        ],
                    )
                    .map_err(db_error)?;
                }
            }
        }
        tx.execute("DELETE FROM tag_change_log WHERE id = ?1", params![log_id])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }

    pub fn export_tags(
        &self,
        path: Option<&str>,
        default_path: &Path,
    ) -> Result<TagTransferResult, KestrelError> {
        let conn = self.conn.lock();
        let definitions = Self::tag_definitions(&conn);
        let mut tags: Vec<TagDefinitionExport> = definitions
            .values()
            .map(|tag| TagDefinitionExport {
                id: tag.id.clone(),
                name: tag.name.clone(),
                color: tag.color.clone(),
                builtin: tag.builtin,
            })
            .collect();
        tags.sort_by(|a, b| a.id.cmp(&b.id));
        let mut assignments = Vec::new();
        if let Ok(mut statement) = conn.prepare(
            "SELECT identity_key, path, tag_id FROM file_tags ORDER BY path COLLATE NOCASE",
        ) {
            if let Ok(rows) = statement.query_map([], |row| {
                Ok(TagAssignmentExport {
                    identity_key: row.get(0)?,
                    path: row.get(1)?,
                    tag_id: row.get(2)?,
                })
            }) {
                assignments.extend(rows.flatten());
            }
        }
        let mut comments = Vec::new();
        if let Ok(mut statement) = conn.prepare(
            "SELECT path, comments FROM file_properties WHERE comments IS NOT NULL AND comments <> '' ORDER BY path",
        ) {
            if let Ok(rows) = statement.query_map([], |row| {
                Ok(CommentExport {
                    path: row.get(0)?,
                    comments: row.get(1)?,
                })
            }) {
                comments.extend(rows.flatten());
            }
        }
        let bundle = TagExportBundle {
            version: 1,
            exported_at_ms: now_ms(),
            tags: tags.clone(),
            assignments: assignments.clone(),
            comments: comments.clone(),
        };
        let target = path
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_path.to_path_buf());
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = fs::create_dir_all(parent);
            }
        }
        let text = serde_json::to_string_pretty(&bundle).map_err(|error| {
            KestrelError::internal("Could not serialize the tag export.")
                .with_detail(error.to_string())
        })?;
        fs::write(&target, text).map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
        Ok(TagTransferResult {
            path: target.to_string_lossy().to_string(),
            tags: tags.len(),
            assignments: assignments.len(),
        })
    }

    pub fn import_tags(
        &self,
        path: Option<&str>,
        default_path: &Path,
    ) -> Result<TagTransferResult, KestrelError> {
        let source = path
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_path.to_path_buf());
        let text = fs::read_to_string(&source)
            .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
        let bundle: TagExportBundle = serde_json::from_str(&text).map_err(|error| {
            KestrelError::invalid_input("The tag export file is not valid JSON.")
                .with_detail(error.to_string())
        })?;
        let mut conn = self.conn.lock();
        let now = now_ms();
        let tx = conn.transaction().map_err(db_error)?;
        for tag in &bundle.tags {
            let name = validate_tag_name(&tag.name)?;
            let color = validate_tag_color(&tag.color).unwrap_or_else(|_| "#8e8e93".to_string());
            let existing_id: Option<String> = tx
                .query_row(
                    "SELECT id FROM tags WHERE id = ?1 OR name = ?2 COLLATE NOCASE LIMIT 1",
                    params![tag.id, name],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?;
            match existing_id {
                Some(id) => {
                    let _ = tx.execute(
                        "UPDATE tags SET color = ?1 WHERE id = ?2",
                        params![color, id],
                    );
                }
                None => {
                    let sort_order: i64 = tx
                        .query_row(
                            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tags",
                            [],
                            |row| row.get(0),
                        )
                        .unwrap_or(1);
                    let _ = tx.execute(
                        "INSERT OR IGNORE INTO tags (id, name, color, builtin, sort_order, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![tag.id, name, color, tag.builtin as i64, sort_order, now],
                    );
                }
            }
        }
        let mut assignments = 0usize;
        for assignment in &bundle.assignments {
            let tag_exists: bool = tx
                .query_row(
                    "SELECT 1 FROM tags WHERE id = ?1",
                    params![assignment.tag_id],
                    |_| Ok(()),
                )
                .optional()
                .map_err(db_error)?
                .is_some();
            if !tag_exists {
                continue;
            }
            let current_identity = if Path::new(&assignment.path).exists() {
                identity_for_path(&assignment.path)
            } else {
                FileIdentity {
                    key: assignment.identity_key.clone(),
                    volume_id: String::new(),
                    file_id: String::new(),
                }
            };
            let key = path_key(&assignment.path);
            tx.execute(
                "INSERT OR REPLACE INTO file_tags
                 (identity_key, path_key, path, tag_id, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    current_identity.key,
                    key,
                    assignment.path,
                    assignment.tag_id,
                    now
                ],
            )
            .map_err(db_error)?;
            assignments += 1;
        }
        for comment in &bundle.comments {
            let identity = identity_for_path(&comment.path);
            let key = path_key(&comment.path);
            tx.execute(
                "INSERT OR REPLACE INTO file_properties
                 (identity_key, path_key, path, comments, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![identity.key, key, comment.path, comment.comments, now],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(TagTransferResult {
            path: source.to_string_lossy().to_string(),
            tags: bundle.tags.len(),
            assignments,
        })
    }

    // ---- Comments / folder customization ----------------------------------

    pub fn set_comments(
        &self,
        paths: &[String],
        comments: &str,
        portable_sync: bool,
    ) -> Result<usize, KestrelError> {
        let trimmed = comments.trim();
        let mut conn = self.conn.lock();
        let now = now_ms();
        let tx = conn.transaction().map_err(db_error)?;
        let mut updated = 0usize;
        for path in paths {
            let identity = identity_for_path(path);
            let key = path_key(path);
            if trimmed.is_empty() {
                tx.execute(
                    "DELETE FROM file_properties WHERE path_key = ?1 OR identity_key = ?2",
                    params![key, identity.key],
                )
                .map_err(db_error)?;
            } else {
                tx.execute(
                    "DELETE FROM file_properties WHERE path_key = ?1 AND identity_key <> ?2",
                    params![key, identity.key],
                )
                .map_err(db_error)?;
                tx.execute(
                    "INSERT INTO file_properties (identity_key, path_key, path, comments, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(identity_key) DO UPDATE SET
                       path_key = excluded.path_key,
                       path = excluded.path,
                       comments = excluded.comments,
                       updated_at = excluded.updated_at",
                    params![identity.key, key, path, trimmed, now],
                )
                .map_err(db_error)?;
            }
            updated += 1;
        }
        tx.commit().map_err(db_error)?;
        drop(conn);
        if portable_sync {
            for path in paths {
                let value = if trimmed.is_empty() { "" } else { trimmed };
                let _ =
                    platform_write_portable_metadata(Path::new(path), "kestrel.comments", value);
            }
        }
        Ok(updated)
    }

    pub fn comments_for_paths(&self, paths: &[String]) -> HashMap<String, String> {
        let definitions: HashMap<String, String> = {
            let mut map = HashMap::new();
            for path in paths {
                map.insert(path_key(path), path.clone());
            }
            map
        };
        let mut result = HashMap::new();
        if paths.is_empty() {
            return result;
        }
        let conn = self.conn.lock();
        let keys: Vec<String> = definitions.keys().cloned().collect();
        for chunk in keys.chunks(400) {
            let placeholders = std::iter::repeat_n("?", chunk.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT path_key, comments FROM file_properties
                 WHERE path_key IN ({placeholders}) AND comments IS NOT NULL AND comments <> ''"
            );
            let Ok(mut statement) = conn.prepare(&sql) else {
                continue;
            };
            let params_iter: Vec<&dyn rusqlite::ToSql> = chunk
                .iter()
                .map(|key| key as &dyn rusqlite::ToSql)
                .collect();
            let mut found: Vec<(String, String)> = Vec::new();
            if let Ok(rows) = statement.query_map(params_iter.as_slice(), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            }) {
                found.extend(rows.flatten());
            }
            drop(statement);
            for (key, comments) in found {
                if let Some(path) = definitions.get(&key) {
                    result.insert(path.clone(), comments);
                }
            }
        }
        result
    }

    pub fn set_folder_customization(
        &self,
        path: &str,
        color: Option<String>,
        label: Option<String>,
        icon: Option<String>,
    ) -> Result<FolderCustomization, KestrelError> {
        let clean = |value: Option<String>| -> Option<String> {
            value
                .map(|text| text.trim().to_string())
                .filter(|text| !text.is_empty())
        };
        let customization = FolderCustomization {
            color: clean(color),
            label: clean(label),
            icon: clean(icon),
        };
        let conn = self.conn.lock();
        let key = path_key(path);
        if customization.is_empty() {
            conn.execute(
                "DELETE FROM folder_customizations WHERE path_key = ?1",
                params![key],
            )
            .map_err(db_error)?;
        } else {
            if let Some(color) = &customization.color {
                if !valid_color(color) {
                    return Err(KestrelError::invalid_input(
                        "Folder colors must be #rrggbb hex values.",
                    ));
                }
            }
            if customization
                .label
                .as_ref()
                .map(|label| label.chars().count() > 64)
                .unwrap_or(false)
            {
                return Err(KestrelError::new(
                    ErrorCode::NameTooLong,
                    "Folder labels cannot be longer than 64 characters.",
                ));
            }
            conn.execute(
                "INSERT INTO folder_customizations (path_key, path, color, label, icon, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(path_key) DO UPDATE SET
                   path = excluded.path,
                   color = excluded.color,
                   label = excluded.label,
                   icon = excluded.icon,
                   updated_at = excluded.updated_at",
                params![
                    key,
                    path,
                    customization.color,
                    customization.label,
                    customization.icon,
                    now_ms()
                ],
            )
            .map_err(db_error)?;
        }
        Ok(customization)
    }

    pub fn folder_customizations_for_paths(
        &self,
        paths: &[String],
    ) -> HashMap<String, FolderCustomization> {
        let mut result = HashMap::new();
        if paths.is_empty() {
            return result;
        }
        let key_to_paths: HashMap<String, Vec<String>> = {
            let mut map: HashMap<String, Vec<String>> = HashMap::new();
            for path in paths {
                map.entry(path_key(path)).or_default().push(path.clone());
            }
            map
        };
        let conn = self.conn.lock();
        let keys: Vec<String> = key_to_paths.keys().cloned().collect();
        for chunk in keys.chunks(400) {
            let placeholders = std::iter::repeat_n("?", chunk.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT path_key, color, label, icon FROM folder_customizations WHERE path_key IN ({placeholders})"
            );
            let Ok(mut statement) = conn.prepare(&sql) else {
                continue;
            };
            let params_iter: Vec<&dyn rusqlite::ToSql> = chunk
                .iter()
                .map(|key| key as &dyn rusqlite::ToSql)
                .collect();
            let mut found: Vec<(String, FolderCustomization)> = Vec::new();
            if let Ok(rows) = statement.query_map(params_iter.as_slice(), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    FolderCustomization {
                        color: row.get(1)?,
                        label: row.get(2)?,
                        icon: row.get(3)?,
                    },
                ))
            }) {
                found.extend(rows.flatten());
            }
            drop(statement);
            for (key, customization) in found {
                if let Some(paths) = key_to_paths.get(&key) {
                    for path in paths {
                        result.insert(path.clone(), customization.clone());
                    }
                }
            }
        }
        result
    }

    // ---- Metadata cache ---------------------------------------------------

    pub fn cached_metadata(
        &self,
        path: &str,
        modified_ms: Option<i64>,
        size: Option<u64>,
    ) -> Option<ExtractedMetadata> {
        let conn = self.conn.lock();
        let key = path_key(path);
        let row: Option<(Option<i64>, Option<i64>, String)> = conn
            .query_row(
                "SELECT modified_ms, size, metadata_json FROM metadata_cache WHERE path_key = ?1",
                params![key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .ok()
            .flatten();
        let (cached_modified, cached_size, json) = row?;
        if cached_modified != modified_ms {
            return None;
        }
        if let (Some(cached), Some(current)) = (cached_size, size.map(|value| value as i64)) {
            if cached != current {
                return None;
            }
        }
        serde_json::from_str(&json).ok()
    }

    /// Prunes stale metadata rows (older than `cutoff_ms`) and caps the table
    /// to the newest `max_rows` entries. Returns the number of removed rows.
    pub fn prune_metadata_cache(&self, cutoff_ms: i64, max_rows: i64) -> usize {
        let conn = self.conn.lock();
        let mut removed = conn
            .execute(
                "DELETE FROM metadata_cache WHERE extracted_at < ?1",
                params![cutoff_ms],
            )
            .unwrap_or(0);
        removed += conn
            .execute(
                "DELETE FROM metadata_cache WHERE path_key IN (
                     SELECT path_key FROM metadata_cache
                     ORDER BY extracted_at DESC, path_key ASC
                     LIMIT -1 OFFSET ?1
                 )",
                params![max_rows.max(0)],
            )
            .unwrap_or(0);
        removed
    }

    /// Reclaims free pages and truncates the WAL after bulk maintenance.
    pub fn checkpoint(&self) {
        let conn = self.conn.lock();
        let _ = conn.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);");
    }

    pub fn store_metadata(
        &self,
        path: &str,
        modified_ms: Option<i64>,
        size: Option<u64>,
        metadata: &ExtractedMetadata,
    ) {
        let identity = identity_for_path(path);
        self.store_metadata_batch(&[MetadataCacheEntry {
            path: path.to_string(),
            identity_key: identity.key,
            modified_ms,
            size,
            metadata: metadata.clone(),
        }]);
    }

    /// Stores many metadata cache rows in one transaction (used by the index
    /// crawler). Per-file autocommit writes dominated the 100k crawl time.
    pub fn store_metadata_batch(&self, entries: &[MetadataCacheEntry]) {
        if entries.is_empty() {
            return;
        }
        let now = now_ms();
        let mut rows: Vec<MetadataCacheRow> = Vec::with_capacity(entries.len());
        for entry in entries {
            let Ok(json) = serde_json::to_string(&entry.metadata) else {
                continue;
            };
            rows.push((
                path_key(&entry.path),
                entry.identity_key.clone(),
                entry.modified_ms,
                entry.size.map(|value| value as i64),
                json,
                now,
            ));
        }
        if rows.is_empty() {
            return;
        }
        let mut conn = self.conn.lock();
        let Ok(tx) = conn.transaction() else {
            return;
        };
        {
            let Ok(mut statement) = tx.prepare(
                "INSERT INTO metadata_cache
                 (path_key, identity_key, modified_ms, size, metadata_json, extracted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(path_key) DO UPDATE SET
                   identity_key = excluded.identity_key,
                   modified_ms = excluded.modified_ms,
                   size = excluded.size,
                   metadata_json = excluded.metadata_json,
                   extracted_at = excluded.extracted_at",
            ) else {
                return;
            };
            for row in &rows {
                if statement
                    .execute(params![row.0, row.1, row.2, row.3, row.4, row.5])
                    .is_err()
                {
                    break;
                }
            }
        }
        let _ = tx.commit();
    }

    // ---- Operation reconciliation -----------------------------------------

    fn inherit_metadata_recursive(&self, source: &str, destination: &str, depth: u32) {
        if depth > 64 || path_key(source) == path_key(destination) {
            return;
        }
        let conn = self.conn.lock();
        let source_key = path_key(source);
        let dest_key = path_key(destination);
        let dest_identity = identity_for_path(destination);
        let now = now_ms();
        let tags: Vec<String> = conn
            .prepare("SELECT tag_id FROM file_tags WHERE path_key = ?1")
            .ok()
            .map(|mut statement| {
                statement
                    .query_map(params![source_key], |row| row.get::<_, String>(0))
                    .map(|rows| rows.flatten().collect::<Vec<_>>())
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        for tag_id in tags {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO file_tags
                 (identity_key, path_key, path, tag_id, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![dest_identity.key, dest_key, destination, tag_id, now],
            );
        }
        let comments: Option<String> = conn
            .query_row(
                "SELECT comments FROM file_properties WHERE path_key = ?1",
                params![source_key],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if let Some(comments) = comments.filter(|value| !value.trim().is_empty()) {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO file_properties
                 (identity_key, path_key, path, comments, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![dest_identity.key, dest_key, destination, comments, now],
            );
        }
        drop(conn);
        let source_path = Path::new(source);
        let dest_path = Path::new(destination);
        if source_path.is_dir() && dest_path.is_dir() {
            if let Ok(entries) = fs::read_dir(source_path) {
                for entry in entries.flatten() {
                    if entry.path().is_symlink() {
                        continue;
                    }
                    let child_name = entry.file_name();
                    let child_source = entry.path();
                    let child_dest = dest_path.join(&child_name);
                    if child_dest.exists() {
                        let source_text = child_source.to_string_lossy().to_string();
                        let dest_text = child_dest.to_string_lossy().to_string();
                        self.inherit_metadata_recursive(&source_text, &dest_text, depth + 1);
                    }
                }
            }
        }
    }

    fn reconcile_path_rows(&self, old_path: &str, new_path: &str) {
        if path_key(old_path) == path_key(new_path) && old_path == new_path {
            return;
        }
        let old_key = path_key(old_path);
        let new_key = path_key(new_path);
        let sep = if cfg!(windows) { "\\" } else { "/" };
        let conn = self.conn.lock();
        // Update exact + descendant rows for tags, properties and customization.
        let update_table = |conn: &Connection, table: &str, columns: &[&str]| {
            let select_cols = columns.join(", ");
            let sql = format!("SELECT rowid, path_key, path, {select_cols} FROM {table}");
            let Ok(mut statement) = conn.prepare(&sql) else {
                return;
            };
            let mut updates: Vec<(i64, String, String)> = Vec::new();
            let prefix = if old_key.ends_with(['\\', '/']) {
                old_key.clone()
            } else {
                format!("{old_key}{sep}")
            };
            let mut existing: Vec<(i64, String, String)> = Vec::new();
            if let Ok(rows) = statement.query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            }) {
                existing.extend(rows.flatten());
            }
            drop(statement);
            for (rowid, key, path) in existing {
                let suffix_key = if key == old_key {
                    String::new()
                } else if key.starts_with(&prefix) {
                    key[old_key.len()..].to_string()
                } else {
                    continue;
                };
                let row_new_path = if let Some(stripped) = path.strip_prefix(old_path) {
                    format!("{new_path}{stripped}")
                } else {
                    format!("{}{}", new_path.trim_end_matches(['\\', '/']), suffix_key)
                };
                let row_new_key = format!("{new_key}{suffix_key}");
                updates.push((rowid, row_new_key, row_new_path));
            }
            for (rowid, row_new_key, row_new_path) in updates {
                let _ = conn.execute(
                    &format!("UPDATE {table} SET path_key = ?1, path = ?2 WHERE rowid = ?3"),
                    params![row_new_key, row_new_path, rowid],
                );
            }
        };
        update_table(&conn, "file_tags", &["tag_id"]);
        update_table(&conn, "file_properties", &["comments"]);
        update_table(&conn, "folder_customizations", &["color", "label", "icon"]);
    }

    /// Applies tag/comment inheritance and rename/move path reconciliation when
    /// an engine job reaches a terminal state (Phase 6 items 6.09/6.11).
    pub fn handle_operation_completed(&self, job: &OperationJob) {
        if !matches!(
            job.status,
            JobStatus::Completed | JobStatus::CompletedWithErrors
        ) {
            return;
        }
        match job.kind {
            OperationKind::Copy | OperationKind::Duplicate => {
                if job.origin != JobOrigin::User {
                    return;
                }
                for item in &job.items {
                    let Some(destination) = item.destination.as_deref() else {
                        continue;
                    };
                    if destination.trim().is_empty() || item.source.trim().is_empty() {
                        continue;
                    }
                    if item.source == destination {
                        continue;
                    }
                    self.inherit_metadata_recursive(&item.source, destination, 0);
                }
            }
            OperationKind::Move | OperationKind::Rename | OperationKind::NewFolderWithItems => {
                for item in &job.items {
                    let Some(destination) = item.destination.as_deref() else {
                        continue;
                    };
                    if destination.trim().is_empty()
                        || item.source.trim().is_empty()
                        || item.source == destination
                    {
                        continue;
                    }
                    // Ignore display-only created folder item where source is already the target.
                    if item.kind == "folder" && item.source == destination {
                        continue;
                    }
                    self.reconcile_path_rows(&item.source, destination);
                }
            }
            _ => {}
        }
    }

    #[cfg(test)]
    pub fn tag_assignment_count(&self) -> i64 {
        let conn = self.conn.lock();
        conn.query_row("SELECT COUNT(*) FROM file_tags", [], |row| row.get(0))
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_store() -> (tempfile::TempDir, ContentStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = ContentStore::open_at(&dir.path().join("content.db"));
        (dir, store)
    }

    #[test]
    fn builtin_tags_seed_once_and_crud_works() {
        let (dir, store) = temp_store();
        let tags = store.list_tags();
        assert_eq!(tags.len(), 7);
        assert!(tags.iter().any(|tag| tag.name == "Red" && tag.builtin));
        let created = store.create_tag("Project X", "#112233").unwrap();
        assert!(!created.builtin);
        let duplicate = store.create_tag("project x", "#ffffff").unwrap_err();
        assert_eq!(duplicate.code, ErrorCode::AlreadyExists);
        let invalid_color = store.create_tag("Bad", "red").unwrap_err();
        assert_eq!(invalid_color.code, ErrorCode::InvalidInput);
        let updated = store
            .update_tag(&created.id, Some("Renamed"), Some("#445566"))
            .unwrap();
        assert_eq!(updated.name, "Renamed");
        assert_eq!(updated.color, "#445566");
        store.delete_tag(&created.id).unwrap();
        assert!(store.list_tags().iter().all(|tag| tag.id != created.id));
        // Deleting a built-in persists across reopen (no re-seeding).
        store.delete_tag("gray").unwrap();
        drop(store);
        let reopened = ContentStore::open_at(&dir.path().join("content.db"));
        assert_eq!(reopened.list_tags().len(), 6);
        assert!(reopened.list_tags().iter().all(|tag| tag.id != "gray"));
    }

    #[test]
    fn tags_assign_remove_batch_and_undo_log_round_trip() {
        let (dir, store) = temp_store();
        let file_a = dir.path().join("a.txt");
        let file_b = dir.path().join("b.txt");
        std::fs::write(&file_a, "a").unwrap();
        std::fs::write(&file_b, "b").unwrap();
        let a = file_a.to_string_lossy().to_string();
        let b = file_b.to_string_lossy().to_string();
        let result = store
            .set_tags(
                &[a.clone(), b.clone()],
                &["red".to_string(), "blue".to_string()],
                &[],
                false,
            )
            .unwrap();
        assert_eq!(result.updated, 4);
        assert!(result.can_undo);
        let map = store.tags_for_paths(&[a.clone(), b.clone()], false);
        assert_eq!(map.get(&a).map(|tags| tags.len()), Some(2));
        assert_eq!(map.get(&b).map(|tags| tags.len()), Some(2));
        assert_eq!(store.tag_assignment_count(), 4);
        assert_eq!(
            store
                .list_tags()
                .iter()
                .find(|t| t.id == "red")
                .unwrap()
                .count,
            2
        );

        // Remove one tag from one file; then undo restores both batch steps.
        store
            .set_tags(std::slice::from_ref(&a), &[], &["red".to_string()], false)
            .unwrap();
        assert_eq!(
            store
                .tags_for_paths(std::slice::from_ref(&a), false)
                .get(&a)
                .map(|tags| tags.len()),
            Some(1)
        );
        assert!(store.undo_last_tag_change().unwrap());
        assert_eq!(
            store
                .tags_for_paths(std::slice::from_ref(&a), false)
                .get(&a)
                .map(|tags| tags.len()),
            Some(2)
        );
        assert!(store.undo_last_tag_change().unwrap());
        assert_eq!(store.tag_assignment_count(), 0);
        assert!(!store.undo_last_tag_change().unwrap());

        // Deleting a tag removes assignments but never touches files.
        store
            .set_tags(std::slice::from_ref(&a), &["red".to_string()], &[], false)
            .unwrap();
        store.delete_tag("red").unwrap();
        assert!(file_a.exists());
        assert_eq!(store.tag_assignment_count(), 0);
    }

    #[test]
    fn tags_comments_and_folder_customization_persist_and_reconcile() {
        let (dir, store) = temp_store();
        let folder = dir.path().join("folder");
        let child = folder.join("child.txt");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(&child, "child").unwrap();
        let folder_s = folder.to_string_lossy().to_string();
        let child_s = child.to_string_lossy().to_string();
        store
            .set_tags(
                std::slice::from_ref(&folder_s),
                &["green".to_string()],
                &[],
                false,
            )
            .unwrap();
        store
            .set_tags(
                std::slice::from_ref(&child_s),
                &["yellow".to_string()],
                &[],
                false,
            )
            .unwrap();
        store
            .set_comments(std::slice::from_ref(&child_s), "remember this", false)
            .unwrap();
        store
            .set_folder_customization(
                &folder_s,
                Some("#ff3b30".to_string()),
                Some("Important".to_string()),
                None,
            )
            .unwrap();

        // Simulate an in-app move/rename of the folder and child.
        let renamed_folder = dir.path().join("renamed");
        let renamed_child = renamed_folder.join("child.txt");
        std::fs::rename(&folder, &renamed_folder).unwrap();
        let job_json = serde_json::json!({
            "id": "job-rename",
            "kind": "move",
            "origin": "user",
            "status": "completed",
            "sources": [folder_s],
            "destination": dir.path().to_string_lossy().to_string(),
            "createdAt": 0,
            "items": [{
                "id": "item-0",
                "source": folder_s,
                "destination": renamed_folder.to_string_lossy().to_string(),
                "name": "renamed",
                "kind": "folder",
                "status": "done",
                "bytesTotal": 0,
                "bytesDone": 0
            }],
            "totalItems": 1,
            "completedItems": 1,
            "skippedItems": 0,
            "failedItems": 0,
            "bytesTotal": 0,
            "bytesDone": 0,
            "bytesPerSec": 0,
            "createdPaths": [],
            "undoable": true,
            "canRetryFailed": false
        });
        let job: OperationJob = serde_json::from_value(job_json).unwrap();
        store.handle_operation_completed(&job);
        drop(store);
        let reopened = ContentStore::open_at(&dir.path().join("content.db"));
        let new_folder = renamed_folder.to_string_lossy().to_string();
        let new_child = renamed_child.to_string_lossy().to_string();
        let folder_tags = reopened.tags_for_paths(std::slice::from_ref(&new_folder), false);
        assert_eq!(folder_tags.get(&new_folder).map(|tags| tags.len()), Some(1));
        let child_tags = reopened.tags_for_paths(std::slice::from_ref(&new_child), false);
        assert_eq!(child_tags.get(&new_child).map(|tags| tags.len()), Some(1));
        assert_eq!(
            reopened
                .comments_for_paths(std::slice::from_ref(&new_child))
                .get(&new_child)
                .map(String::as_str),
            Some("remember this")
        );
        let custom = reopened.folder_customizations_for_paths(std::slice::from_ref(&new_folder));
        assert_eq!(
            custom.get(&new_folder).and_then(|c| c.label.as_deref()),
            Some("Important")
        );

        // Copy inheritance: duplicate the child and verify tags/comments carry over.
        let copy = renamed_folder.join("child - Copy.txt");
        std::fs::write(&copy, "child").unwrap();
        let copy_s = copy.to_string_lossy().to_string();
        let copy_job: OperationJob = serde_json::from_value(serde_json::json!({
            "id": "job-copy",
            "kind": "copy",
            "origin": "user",
            "status": "completed",
            "sources": [new_child],
            "destination": renamed_folder.to_string_lossy().to_string(),
            "createdAt": 0,
            "items": [{
                "id": "item-0",
                "source": new_child,
                "destination": copy_s,
                "name": "child - Copy.txt",
                "kind": "file",
                "status": "done",
                "bytesTotal": 4,
                "bytesDone": 4
            }],
            "totalItems": 1,
            "completedItems": 1,
            "skippedItems": 0,
            "failedItems": 0,
            "bytesTotal": 4,
            "bytesDone": 4,
            "bytesPerSec": 0,
            "createdPaths": [],
            "undoable": true,
            "canRetryFailed": false
        }))
        .unwrap();
        reopened.handle_operation_completed(&copy_job);
        let copy_tags = reopened.tags_for_paths(std::slice::from_ref(&copy_s), false);
        assert_eq!(copy_tags.get(&copy_s).map(|tags| tags.len()), Some(1));
        assert_eq!(
            reopened
                .comments_for_paths(std::slice::from_ref(&copy_s))
                .get(&copy_s)
                .map(String::as_str),
            Some("remember this")
        );
    }

    #[test]
    fn export_import_round_trips_into_fresh_store() {
        let (dir, store) = temp_store();
        let target = dir.path().join("tags-export.json");
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let path = file.to_string_lossy().to_string();
        store
            .set_tags(
                std::slice::from_ref(&path),
                &["purple".to_string()],
                &[],
                false,
            )
            .unwrap();
        store
            .set_comments(std::slice::from_ref(&path), "exported comment", false)
            .unwrap();
        let exported = store
            .export_tags(
                Some(&target.to_string_lossy()),
                &dir.path().join("unused.json"),
            )
            .unwrap();
        assert_eq!(exported.tags, 7);
        assert_eq!(exported.assignments, 1);
        let fresh = ContentStore::open_at(&dir.path().join("fresh.db"));
        let imported = fresh
            .import_tags(
                Some(&target.to_string_lossy()),
                &dir.path().join("unused.json"),
            )
            .unwrap();
        assert_eq!(imported.assignments, 1);
        let tags = fresh.tags_for_paths(std::slice::from_ref(&path), false);
        assert!(tags
            .get(&path)
            .unwrap()
            .iter()
            .any(|tag| tag.id == "purple"));
        assert_eq!(
            fresh
                .comments_for_paths(std::slice::from_ref(&path))
                .get(&path)
                .map(String::as_str),
            Some("exported comment")
        );
        let missing = fresh
            .import_tags(
                Some(&dir.path().join("missing.json").to_string_lossy()),
                &target,
            )
            .unwrap_err();
        assert_eq!(missing.code, ErrorCode::NotFound);
    }

    #[test]
    fn metadata_cache_hits_only_for_same_mtime_and_size() {
        let (_dir, store) = temp_store();
        let meta = ExtractedMetadata {
            mime: Some("image/png".to_string()),
            kind_label: Some("PNG Image".to_string()),
            dimensions: Some("10 Ã— 20".to_string()),
            ..ExtractedMetadata::default()
        };
        let path = "C:\\temp\\image.png";
        store.store_metadata(path, Some(1000), Some(512), &meta);
        let hit = store.cached_metadata(path, Some(1000), Some(512)).unwrap();
        assert_eq!(hit.dimensions.as_deref(), Some("10 Ã— 20"));
        assert!(store.cached_metadata(path, Some(2000), Some(512)).is_none());
        assert!(store.cached_metadata(path, Some(1000), Some(513)).is_none());
    }

    #[test]
    fn metadata_cache_batch_store_upserts_and_reads_back() {
        let (_dir, store) = temp_store();
        let entries: Vec<MetadataCacheEntry> = (0..600)
            .map(|index| MetadataCacheEntry {
                path: format!("/tmp/batch-{index}.txt"),
                identity_key: format!("id-batch-{index}"),
                modified_ms: Some(1000 + index as i64),
                size: Some(index as u64),
                metadata: ExtractedMetadata {
                    mime: Some("text/plain".to_string()),
                    encoding: Some(format!("enc-{index}")),
                    ..ExtractedMetadata::default()
                },
            })
            .collect();
        store.store_metadata_batch(&entries);
        for index in [0usize, 255, 599] {
            let hit = store
                .cached_metadata(
                    &format!("/tmp/batch-{index}.txt"),
                    Some(1000 + index as i64),
                    Some(index as u64),
                )
                .unwrap();
            assert_eq!(
                hit.encoding.as_deref(),
                Some(format!("enc-{index}").as_str())
            );
        }
        // Re-storing the same path updates in place rather than duplicating.
        store.store_metadata_batch(&[MetadataCacheEntry {
            path: "/tmp/batch-0.txt".into(),
            identity_key: "id-batch-0".into(),
            modified_ms: Some(2000),
            size: Some(1),
            metadata: ExtractedMetadata {
                mime: Some("text/plain".to_string()),
                encoding: Some("updated".into()),
                ..ExtractedMetadata::default()
            },
        }]);
        assert!(store
            .cached_metadata("/tmp/batch-0.txt", Some(1000), Some(0))
            .is_none());
        let updated = store
            .cached_metadata("/tmp/batch-0.txt", Some(2000), Some(1))
            .unwrap();
        assert_eq!(updated.encoding.as_deref(), Some("updated"));
    }

    #[test]
    fn metadata_cache_prunes_expired_and_over_cap_rows() {
        let (_dir, store) = temp_store();
        let meta = ExtractedMetadata {
            mime: Some("text/plain".to_string()),
            ..ExtractedMetadata::default()
        };
        for index in 0..4 {
            store.store_metadata(&format!("/tmp/file-{index}.txt"), Some(1), Some(1), &meta);
        }
        {
            let conn = store.conn.lock();
            conn.execute(
                "UPDATE metadata_cache SET extracted_at = 1 WHERE path_key LIKE '%file-0%' OR path_key LIKE '%file-1%'",
                [],
            )
            .unwrap();
        }
        // Cutoff 2 removes the two old rows; cap 1 then keeps only the newest
        // remaining row.
        let removed = store.prune_metadata_cache(2, 1);
        assert_eq!(removed, 3);
        let remaining: i64 = store
            .conn
            .lock()
            .query_row("SELECT COUNT(*) FROM metadata_cache", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 1);
        store.checkpoint();
    }

    #[test]
    fn portable_tags_are_merged_when_enabled_on_windows_ntfs_or_linux_ext4() {
        let (dir, store) = temp_store();
        let file = dir.path().join("portable.txt");
        {
            let mut handle = std::fs::File::create(&file).unwrap();
            handle.write_all(b"x").unwrap();
        }
        let path = file.to_string_lossy().to_string();
        let written = store
            .set_tags(
                std::slice::from_ref(&path),
                &["green".to_string()],
                &[],
                true,
            )
            .unwrap();
        // Supported on NTFS (Windows) and ext4/tmpfs xattrs (Linux); if the test
        // temp filesystem lacks support the write is reported skipped cleanly.
        if written.portable_written > 0 {
            // Wipe local DB assignments and verify they are re-read from file metadata.
            let fresh = ContentStore::open_at(&dir.path().join("fresh-portable.db"));
            let merged = fresh.tags_for_paths(std::slice::from_ref(&path), true);
            assert!(merged
                .get(&path)
                .map(|tags| tags.iter().any(|tag| tag.name == "Green"))
                .unwrap_or(false));
        } else {
            assert_eq!(written.portable_skipped, 1);
        }
    }
}
