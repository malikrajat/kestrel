//! SQLite index database for Phase 8 (plan items 8.01, 8.02, 8.08).
//!
//! A separate `index.db` (WAL + FTS5 trigram over folded text) stores indexed
//! locations, file identities/paths, metadata/tag/comment snapshots, derived
//! content, Smart Folders, recent searches and gallery sources. Clearing the
//! index removes all derived file/content rows while keeping saved searches.

use crate::query::{
    classify_kind, collect_highlight_terms, fold, matches_row, parse_query, resolve_date_range,
    DateRange, DefaultOp, EvalContext, Expr, Filter, MatchRow, SizeComparison, SizeOp,
};
use kestrel_core::KestrelError;
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SCHEMA_VERSION: u32 = 2;
pub const SEARCH_LIMIT_DEFAULT: usize = 2000;
pub const SEARCH_LIMIT_MAX: usize = 20_000;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Normalizes path separators for the host platform: on Unix a backslash is a
/// valid filename character and must never be treated as a separator.
fn normalize_separators(path: &str) -> String {
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.to_string()
    }
}

fn is_path_separator(ch: char) -> bool {
    ch == '/' || (cfg!(windows) && ch == '\\')
}

/// Case folding is applied only on platforms whose default filesystems are
/// case-insensitive (Windows and macOS).
fn folds_case() -> bool {
    cfg!(any(windows, target_os = "macos"))
}

/// Normalized comparison key: forward slashes, no trailing slash, case-folded
/// on case-insensitive platforms.
pub fn path_key(path: &str) -> String {
    let normalized = normalize_separators(path);
    let trimmed = if normalized.len() > 1 {
        normalized.trim_end_matches('/').to_string()
    } else {
        normalized
    };
    if folds_case() {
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
    let normalized = normalize_separators(path);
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
    let normalized = normalize_separators(path);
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

/// Byte offset in `path` of the separator just before the child portion of a
/// subtree rooted at `old_key` (the normalized form of the renamed path).
/// Walks real character boundaries instead of trusting `old_path.len()`, so
/// trailing separators, casing and Unicode folding cannot slice mid-codepoint.
fn subtree_suffix_offset(path: &str, old_key: &str) -> Option<usize> {
    if old_key == "/" {
        return (!path.is_empty()).then_some(0);
    }
    for (index, ch) in path.char_indices() {
        if index == 0 {
            continue;
        }
        if is_path_separator(ch) && path_key(&path[..index]) == old_key {
            return Some(index);
        }
    }
    None
}

/// Escapes SQLite GLOB metacharacters so a path is matched literally.
fn glob_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '*' | '?' | '[' | ']' => {
                out.push('[');
                out.push(ch);
                out.push(']');
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Case-sensitive GLOB pattern matching every row strictly below `key`.
/// Unlike `LIKE`, GLOB treats `/`, `_` and `%` literally (when escaped) and
/// does not fold ASCII case, so Linux paths and wildcard characters stay exact.
fn subtree_glob(key: &str) -> String {
    format!("{}/*", glob_escape(key))
}

fn db_error(error: rusqlite::Error) -> KestrelError {
    if let rusqlite::Error::SqliteFailure(code, _) = &error {
        match code.code {
            rusqlite::ErrorCode::DiskFull => {
                return KestrelError::new(
                    kestrel_core::ErrorCode::DiskFull,
                    "The search index could not be written because the disk is full.",
                )
                .with_detail(error.to_string());
            }
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                return KestrelError::new(
                    kestrel_core::ErrorCode::FileInUse,
                    "The search index is busy. Try again in a moment.",
                )
                .with_detail(error.to_string());
            }
            _ => {}
        }
    }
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

/// Query fields actually consulted by `matches_row`, used to avoid reading
/// large `content_text`/`metadata_json` columns for rows that never need them.
#[derive(Debug, Default)]
struct NeededFields {
    name: bool,
    path: bool,
    folder: bool,
    kind: bool,
    extension: bool,
    size: bool,
    created: bool,
    modified: bool,
    tags: bool,
    comment: bool,
    content: bool,
    hidden: bool,
    system: bool,
}

fn collect_needed_fields(expr: &Expr, needs: &mut NeededFields) {
    match expr {
        Expr::And(parts) | Expr::Or(parts) => {
            for part in parts {
                collect_needed_fields(part, needs);
            }
        }
        Expr::Not(inner) => collect_needed_fields(inner, needs),
        Expr::Filter(filter) => match filter {
            crate::query::Filter::Text(_) => {
                needs.name = true;
                needs.path = true;
                needs.comment = true;
                needs.tags = true;
                needs.content = true;
            }
            crate::query::Filter::Phrase(_) => {
                needs.name = true;
                needs.path = true;
                needs.comment = true;
                needs.tags = true;
                needs.content = true;
            }
            crate::query::Filter::Name(_) => needs.name = true,
            crate::query::Filter::Tag(_) => needs.tags = true,
            crate::query::Filter::Kind(_) => needs.kind = true,
            crate::query::Filter::Ext(_) => needs.extension = true,
            crate::query::Filter::Size(_) => needs.size = true,
            crate::query::Filter::Modified(_) => needs.modified = true,
            crate::query::Filter::Created(_) => needs.created = true,
            crate::query::Filter::Folder(_) => needs.folder = true,
            crate::query::Filter::Path(_) => needs.path = true,
            crate::query::Filter::Content(_) => needs.content = true,
            crate::query::Filter::Comment(_) => needs.comment = true,
            crate::query::Filter::Hidden(_) => needs.hidden = true,
            crate::query::Filter::System(_) => needs.system = true,
        },
    }
}

/// Translates indexable filters into necessary SQL predicates so SQLite can
/// use its indexes and skip rows before Rust evaluation. The Rust matcher
/// still runs afterwards, so approximations must never exclude a match.
fn collect_guaranteed_sql_predicates(
    expr: &Expr,
    ctx: &EvalContext,
    params: &mut Vec<rusqlite::types::Value>,
    clauses: &mut Vec<String>,
) {
    match expr {
        Expr::And(parts) => {
            for part in parts {
                collect_guaranteed_sql_predicates(part, ctx, params, clauses);
            }
        }
        Expr::Filter(_) | Expr::Or(_) => {
            let checkpoint = params.len();
            if let Some(sql) = compile_sql_exact(expr, ctx, params) {
                clauses.push(sql);
            } else {
                params.truncate(checkpoint);
            }
        }
        Expr::Not(_) => {}
    }
}

fn compile_sql_exact(
    expr: &Expr,
    ctx: &EvalContext,
    params: &mut Vec<rusqlite::types::Value>,
) -> Option<String> {
    match expr {
        Expr::And(parts) => {
            let checkpoint = params.len();
            let mut compiled = Vec::with_capacity(parts.len());
            for part in parts {
                match compile_sql_exact(part, ctx, params) {
                    Some(sql) => compiled.push(format!("({sql})")),
                    None => {
                        params.truncate(checkpoint);
                        return None;
                    }
                }
            }
            Some(if compiled.is_empty() {
                "1=1".into()
            } else {
                compiled.join(" AND ")
            })
        }
        Expr::Or(parts) => {
            let checkpoint = params.len();
            let mut compiled = Vec::with_capacity(parts.len());
            for part in parts {
                match compile_sql_exact(part, ctx, params) {
                    Some(sql) => compiled.push(format!("({sql})")),
                    None => {
                        params.truncate(checkpoint);
                        return None;
                    }
                }
            }
            Some(if compiled.is_empty() {
                "1=1".into()
            } else {
                compiled.join(" OR ")
            })
        }
        Expr::Not(_) => None,
        Expr::Filter(filter) => compile_filter_sql(filter, ctx, params),
    }
}

fn bind_sql_param(
    params: &mut Vec<rusqlite::types::Value>,
    value: rusqlite::types::Value,
) -> String {
    params.push(value);
    format!("?{}", params.len())
}

fn compile_filter_sql(
    filter: &Filter,
    ctx: &EvalContext,
    params: &mut Vec<rusqlite::types::Value>,
) -> Option<String> {
    match filter {
        Filter::Kind(kinds) => {
            if kinds.is_empty() {
                return None;
            }
            let mut parts = Vec::with_capacity(kinds.len());
            for kind in kinds {
                match kind.as_str() {
                    "file" => parts.push("f.kind <> 'folder'".to_string()),
                    "media" => parts.push("f.kind IN ('image', 'audio', 'video')".to_string()),
                    other => {
                        let placeholder =
                            bind_sql_param(params, rusqlite::types::Value::Text(other.to_string()));
                        parts.push(format!("f.kind = {placeholder}"));
                    }
                }
            }
            Some(if parts.len() == 1 {
                parts.remove(0)
            } else {
                format!("({})", parts.join(" OR "))
            })
        }
        Filter::Ext(exts) => {
            if exts.is_empty() {
                return None;
            }
            let placeholders: Vec<String> = exts
                .iter()
                .map(|ext| {
                    bind_sql_param(
                        params,
                        rusqlite::types::Value::Text(ext.to_ascii_lowercase()),
                    )
                })
                .collect();
            Some(if placeholders.len() == 1 {
                format!("f.extension = {}", placeholders[0])
            } else {
                format!("f.extension IN ({})", placeholders.join(", "))
            })
        }
        Filter::Size(comparison) => match comparison {
            SizeComparison::Simple { op, bytes } => {
                if *bytes > i64::MAX as u64 {
                    return Some(
                        match op {
                            SizeOp::Lt | SizeOp::Le => "1=1",
                            SizeOp::Eq | SizeOp::Ge | SizeOp::Gt => "0",
                        }
                        .to_string(),
                    );
                }
                let placeholder =
                    bind_sql_param(params, rusqlite::types::Value::Integer(*bytes as i64));
                let op_sql = match op {
                    SizeOp::Lt => "<",
                    SizeOp::Le => "<=",
                    SizeOp::Eq => "=",
                    SizeOp::Ge => ">=",
                    SizeOp::Gt => ">",
                };
                Some(format!("f.size {op_sql} {placeholder}"))
            }
            SizeComparison::Range { min, max } => {
                if *min > i64::MAX as u64 {
                    return Some("0".into());
                }
                let mut parts = Vec::new();
                if *min > 0 {
                    parts.push(format!(
                        "f.size >= {}",
                        bind_sql_param(params, rusqlite::types::Value::Integer(*min as i64))
                    ));
                }
                if *max < i64::MAX as u64 {
                    parts.push(format!(
                        "f.size <= {}",
                        bind_sql_param(params, rusqlite::types::Value::Integer(*max as i64))
                    ));
                }
                Some(if parts.is_empty() {
                    "1=1".into()
                } else {
                    parts.join(" AND ")
                })
            }
        },
        Filter::Modified(range) => compile_date_sql("f.modified_ms", range, ctx, params),
        Filter::Created(range) => compile_date_sql("f.created_ms", range, ctx, params),
        Filter::Hidden(flag) => Some(format!("f.hidden = {}", if *flag { 1 } else { 0 })),
        Filter::System(flag) => Some(format!("f.system = {}", if *flag { 1 } else { 0 })),
        Filter::Text(_)
        | Filter::Phrase(_)
        | Filter::Name(_)
        | Filter::Tag(_)
        | Filter::Folder(_)
        | Filter::Path(_)
        | Filter::Content(_)
        | Filter::Comment(_) => None,
    }
}

fn compile_date_sql(
    column: &str,
    range: &DateRange,
    ctx: &EvalContext,
    params: &mut Vec<rusqlite::types::Value>,
) -> Option<String> {
    let (start, end) = resolve_date_range(range, ctx);
    let mut parts = Vec::new();
    if let Some(start) = start {
        parts.push(format!(
            "{column} >= {}",
            bind_sql_param(params, rusqlite::types::Value::Integer(start))
        ));
    }
    if let Some(end) = end {
        parts.push(format!(
            "{column} < {}",
            bind_sql_param(params, rusqlite::types::Value::Integer(end))
        ));
    }
    Some(if parts.is_empty() {
        "1=1".into()
    } else {
        parts.join(" AND ")
    })
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum SortValue {
    Text(String),
    I64(i64),
    U64(u64),
}

#[derive(Debug)]
struct Candidate {
    id: i64,
    primary: SortValue,
    path: String,
    /// Folded path, computed lazily only when the primary sort key ties.
    secondary: OnceCell<String>,
}

impl Candidate {
    fn secondary(&self) -> &str {
        self.secondary.get_or_init(|| fold(&self.path))
    }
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
        if let Err(error) = index.initialize() {
            eprintln!("Kestrel search index schema initialization failed: {error}");
        }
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
        if let Err(error) = index.initialize() {
            eprintln!("Kestrel search index schema initialization failed: {error}");
        }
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

    fn initialize(&self) -> rusqlite::Result<()> {
        let mut conn = self.conn.lock();
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")?;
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
            // A brand-new database (no tables) starts at the current version.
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
        conn.execute_batch(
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
                name_fold TEXT NOT NULL DEFAULT '',
                folder TEXT NOT NULL,
                folder_key TEXT NOT NULL,
                path_fold TEXT NOT NULL DEFAULT '',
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
        )?;
        if !self.fts_available {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS files_fts_fallback (
                    file_id INTEGER PRIMARY KEY
                );",
            )?;
        }
        // Each migration and the schema-version bump commit atomically; a
        // failed migration rolls back and leaves the previous version intact.
        let tx = conn.transaction()?;
        let mut current = version;
        while current < SCHEMA_VERSION {
            match current {
                0 => {
                    // Migration 0 -> 1: initial schema (created above with IF NOT EXISTS).
                }
                1 => {
                    // Migration 1 -> 2: add folded sort columns and backfill.
                    migrate_v1_to_v2(&tx)?;
                }
                other => {
                    let _ = other;
                }
            }
            current += 1;
        }
        // Indexes are created after migrations so columns added by a migration
        // (name_fold/path_fold) exist before idx_files_name_fold is built.
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_files_location ON files(location_key);
             CREATE INDEX IF NOT EXISTS idx_files_folder_key ON files(folder_key);
             CREATE INDEX IF NOT EXISTS idx_files_identity ON files(identity_key);
             CREATE INDEX IF NOT EXISTS idx_files_kind ON files(kind);
             CREATE INDEX IF NOT EXISTS idx_files_name_fold ON files(name_fold, path_fold, id);",
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)",
            params![SCHEMA_VERSION.to_string()],
        )?;
        tx.commit()?;
        Ok(())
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
        self.location_info(trimmed)?
            .ok_or_else(|| KestrelError::not_found("The indexed location was not found."))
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

    /// Location metadata without per-location file counts (the count subquery
    /// scans the files index and is unnecessary on the search hot path).
    pub fn locations_lite(&self) -> Vec<LocationInfo> {
        let conn = self.conn.lock();
        let Ok(mut statement) = conn.prepare(
            "SELECT path, label, enabled, last_indexed_at, last_error, added_at
             FROM locations ORDER BY added_at ASC",
        ) else {
            return Vec::new();
        };
        let rows = statement.query_map([], |row| {
            let path: String = row.get(0)?;
            let label: String = row.get(1)?;
            let enabled: i64 = row.get(2)?;
            let last_indexed_ms: Option<i64> = row.get(3)?;
            let last_error: Option<String> = row.get(4)?;
            Ok((path, label, enabled, last_indexed_ms, last_error))
        });
        match rows {
            Ok(rows) => rows
                .filter_map(Result::ok)
                .map(|(path, label, enabled, last_indexed_ms, last_error)| {
                    let exists = Path::new(&path).is_dir();
                    let status = if !exists {
                        "offline"
                    } else if enabled == 0 {
                        "disabled"
                    } else if last_indexed_ms.is_some() {
                        "indexed"
                    } else {
                        "never"
                    };
                    LocationInfo {
                        path,
                        label,
                        enabled: enabled != 0,
                        status: status.to_string(),
                        file_count: 0,
                        last_indexed_ms,
                        last_error,
                        exists,
                    }
                })
                .collect(),
            Err(_) => Vec::new(),
        }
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
        let prefix = subtree_glob(&key);
        let mut conn = self.conn.lock();
        let tx = conn.transaction().map_err(db_error)?;
        let ids: Vec<i64> = {
            let mut statement = tx
                .prepare("SELECT id FROM files WHERE path_key = ?1 OR path_key GLOB ?2 OR folder_key = ?1 OR folder_key GLOB ?2")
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
            "DELETE FROM files WHERE path_key = ?1 OR path_key GLOB ?2 OR folder_key = ?1 OR folder_key GLOB ?2",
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
        // Direct match or subtree move (case-sensitive GLOB with literal metacharacters).
        let prefix = subtree_glob(&old_key);
        let rows: Vec<(i64, String, String, String)> = {
            let mut statement = tx
                .prepare("SELECT id, path, path_key, name FROM files WHERE path_key = ?1 OR path_key GLOB ?2 OR folder_key = ?1 OR folder_key GLOB ?2")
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
                match subtree_suffix_offset(&path, &old_key) {
                    Some(offset) => path[offset..].to_string(),
                    // The stored path does not literally sit under old_key;
                    // leave it for re-indexing instead of corrupting its path.
                    None => continue,
                }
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
            let name_fold = fold(&updated_name);
            let path_fold = fold(&updated_path);
            tx.execute(
                "UPDATE files SET path = ?1, path_key = ?2, name = ?3, name_fold = ?4, folder = ?5, folder_key = ?6, path_fold = ?7, kind = ?8, extension = ?9 WHERE id = ?10",
                params![
                    updated_path,
                    updated_key,
                    updated_name,
                    name_fold,
                    folder,
                    folder_key,
                    path_fold,
                    kind,
                    extension,
                    id
                ],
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

    /// Lightweight row count for search response metadata (avoids the extra
    /// content/folder aggregates computed by `stats`).
    pub fn file_count(&self) -> u64 {
        let conn = self.conn.lock();
        conn.query_row("SELECT COUNT(*) FROM files", [], |row| row.get::<_, i64>(0))
            .map(|value| value.max(0) as u64)
            .unwrap_or(0)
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
        let sort_key = match sort_key {
            "modified" | "created" | "size" | "kind" | "path" | "tags" => sort_key,
            _ => "name",
        };
        let needs = expr
            .map(|expression| {
                let mut needs = NeededFields::default();
                collect_needed_fields(expression, &mut needs);
                needs
            })
            .unwrap_or_default();
        let mut joins: Vec<String> = Vec::new();
        let mut clauses: Vec<String> = Vec::new();
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::new();
        let mut bind_index = 1usize;

        // FTS prefilter: guaranteed positives from an AND chain (terms >= 3 chars).
        if let Some(expr) = expr {
            let mut terms = Vec::new();
            collect_guaranteed_fts_terms(expr, &mut terms);
            let long_terms: Vec<FtsTerm> = terms
                .into_iter()
                .map(|term| FtsTerm {
                    term: fold(&term.term),
                    column: term.column,
                })
                .filter(|term| term.term.chars().count() >= 3)
                .collect();
            if !long_terms.is_empty() {
                let Some(fts_query) = build_fts_query(&long_terms) else {
                    // fall through to full scan when the FTS query is not valid
                    return self.search_full_scan_locked(
                        &conn,
                        expr,
                        &needs,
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
                        "(f.folder_key = ?{bind_index} OR f.folder_key GLOB ?{} OR f.path_key GLOB ?{})",
                        bind_index + 1,
                        bind_index + 1
                    ));
                    params_vec.push(rusqlite::types::Value::Text(key.clone()));
                    params_vec.push(rusqlite::types::Value::Text(subtree_glob(&key)));
                    bind_index += 2;
                } else {
                    root_clauses.push(format!("f.folder_key = ?{bind_index}"));
                    params_vec.push(rusqlite::types::Value::Text(key));
                    bind_index += 1;
                }
            }
            clauses.push(format!("({})", root_clauses.join(" OR ")));
        }
        let mut exact_filter = expr.is_none();
        if let Some(expr) = expr {
            let checkpoint = params_vec.len();
            if let Some(sql) = compile_sql_exact(expr, ctx, &mut params_vec) {
                clauses.push(sql);
                exact_filter = true;
            } else {
                params_vec.truncate(checkpoint);
                collect_guaranteed_sql_predicates(expr, ctx, &mut params_vec, &mut clauses);
            }
        }
        let nullable = |needed: bool, expr: &'static str| if needed { expr } else { "NULL" };
        let select_sql = format!(
            "SELECT f.id, f.path, {} AS name, {} AS folder, {} AS kind, {} AS extension,
                    {} AS size, {} AS created_ms, {} AS modified_ms, {} AS tags_json,
                    {} AS comment, {} AS content_text, {} AS hidden, {} AS system",
            nullable(needs.name || sort_key == "name", "f.name"),
            nullable(needs.folder || sort_key == "path", "f.folder"),
            nullable(needs.kind || sort_key == "kind", "f.kind"),
            nullable(needs.extension, "f.extension"),
            if needs.size || sort_key == "size" {
                "f.size"
            } else {
                "0"
            },
            if needs.created || sort_key == "created" {
                "f.created_ms"
            } else {
                "NULL"
            },
            if needs.modified || sort_key == "modified" {
                "f.modified_ms"
            } else {
                "NULL"
            },
            nullable(needs.tags || sort_key == "tags", "f.tags_json"),
            nullable(needs.comment, "f.comment"),
            if needs.content {
                "f.content_text"
            } else {
                "NULL"
            },
            if include_hidden || needs.hidden {
                "f.hidden"
            } else {
                "0"
            },
            if include_system || needs.system {
                "f.system"
            } else {
                "0"
            },
        );
        let join_sql = if joins.is_empty() {
            String::new()
        } else {
            format!(" {}", joins.join(" "))
        };
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", clauses.join(" AND "))
        };

        // Exact SQL filters + SQL-supported sort keys skip materializing and
        // folding every matched row in Rust (e.g. modified:today over 100k).
        if exact_filter {
            if let Some(order_sql) = sql_order_by(sort_key, sort_dir) {
                let total_sql = format!("SELECT COUNT(*) FROM files f{join_sql}{where_sql}");
                let total_count: i64 = conn
                    .query_row(
                        &total_sql,
                        rusqlite::params_from_iter(params_vec.iter()),
                        |row| row.get(0),
                    )
                    .map_err(db_error)?;
                let total = (total_count.max(0) as usize).min(200_000);
                let mut rows_out: Vec<SearchResultItem> = Vec::new();
                if total > 0 && offset < total && limit > 0 {
                    let mut page_params = params_vec.clone();
                    let limit_placeholder = bind_sql_param(
                        &mut page_params,
                        rusqlite::types::Value::Integer(limit as i64),
                    );
                    let offset_placeholder = bind_sql_param(
                        &mut page_params,
                        rusqlite::types::Value::Integer(offset as i64),
                    );
                    let page_sql = format!(
                        "SELECT f.path, f.name, f.folder, f.kind, f.extension, f.size, f.created_ms, f.modified_ms,
                                f.metadata_json, f.tags_json, f.comment, f.hidden, f.system, f.content_indexed
                         FROM files f{join_sql}{where_sql}
                         ORDER BY {order_sql}
                         LIMIT {limit_placeholder} OFFSET {offset_placeholder}"
                    );
                    let mut statement = conn.prepare(&page_sql).map_err(db_error)?;
                    let mut query = statement
                        .query(rusqlite::params_from_iter(page_params.iter()))
                        .map_err(db_error)?;
                    while let Some(row) = query.next().map_err(db_error)? {
                        rows_out.push(result_item_from_row(row, None, &[]).map_err(db_error)?);
                    }
                }
                return Ok((rows_out, total));
            }
        }

        let query_sql = format!("{select_sql} FROM files f{join_sql}{where_sql} ORDER BY f.id ASC");

        let mut candidates: Vec<Candidate> = Vec::new();
        {
            let mut statement = conn.prepare(&query_sql).map_err(db_error)?;
            let mut query = statement
                .query(rusqlite::params_from_iter(params_vec.iter()))
                .map_err(db_error)?;
            while let Some(row) = query.next().map_err(db_error)? {
                let id: i64 = row.get(0).map_err(db_error)?;
                let path: String = row.get(1).map_err(db_error)?;
                let name: Option<String> = row.get(2).map_err(db_error)?;
                let folder: Option<String> = row.get(3).map_err(db_error)?;
                let kind: Option<String> = row.get(4).map_err(db_error)?;
                let extension: Option<String> = row.get(5).map_err(db_error)?;
                let size: i64 = row.get(6).map_err(db_error)?;
                let created_ms: Option<i64> = row.get(7).map_err(db_error)?;
                let modified_ms: Option<i64> = row.get(8).map_err(db_error)?;
                let tags_json: Option<String> = row.get(9).map_err(db_error)?;
                let comment: Option<String> = row.get(10).map_err(db_error)?;
                let content_text: Option<String> = row.get(11).map_err(db_error)?;
                let hidden: i64 = row.get(12).map_err(db_error)?;
                let system: i64 = row.get(13).map_err(db_error)?;

                let parsed_tags: Vec<String> = if needs.tags || sort_key == "tags" {
                    tags_json
                        .as_deref()
                        .map(|json| serde_json::from_str(json).unwrap_or_default())
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                let match_path = if needs.path {
                    path.clone()
                } else {
                    String::new()
                };
                let match_row = MatchRow {
                    name: name.unwrap_or_default(),
                    path: match_path,
                    folder: folder.unwrap_or_default(),
                    kind: kind.unwrap_or_default(),
                    extension: extension.unwrap_or_default(),
                    size: size.max(0) as u64,
                    modified_ms,
                    created_ms,
                    tags: parsed_tags,
                    comment: comment.unwrap_or_default(),
                    content: content_text,
                    hidden: hidden != 0,
                    system: system != 0,
                };
                if let Some(expression) = expr {
                    if !matches_row(&match_row, expression, ctx) {
                        continue;
                    }
                }
                // Precompute the primary sort key once per matched row; the
                // folded path tie-breaker is computed lazily only on ties.
                let primary = match sort_key {
                    "modified" => SortValue::I64(match_row.modified_ms.unwrap_or(0)),
                    "created" => SortValue::I64(match_row.created_ms.unwrap_or(0)),
                    "size" => SortValue::U64(match_row.size),
                    "kind" => SortValue::Text(match_row.kind.clone()),
                    "path" => SortValue::Text(fold(&match_row.folder)),
                    "tags" => SortValue::Text(match_row.tags.join(",")),
                    _ => SortValue::Text(fold(&match_row.name)),
                };
                candidates.push(Candidate {
                    id,
                    primary,
                    path,
                    secondary: OnceCell::new(),
                });
                if candidates.len() >= 200_000 {
                    break;
                }
            }
        }
        let total = candidates.len();
        let descending = sort_dir.eq_ignore_ascii_case("desc");
        let mut compare = |a: &Candidate, b: &Candidate| {
            let ordering = a
                .primary
                .cmp(&b.primary)
                .then_with(|| a.secondary().cmp(b.secondary()));
            let ordering = if descending {
                ordering.reverse()
            } else {
                ordering
            };
            ordering.then_with(|| a.id.cmp(&b.id))
        };
        let take = offset.saturating_add(limit).min(total);
        let page_ids: Vec<i64> = if take == 0 {
            Vec::new()
        } else if take < total {
            // Only the requested page needs a full order; avoid sorting every
            // match when a query returns tens of thousands of rows.
            candidates.select_nth_unstable_by(take - 1, &mut compare);
            candidates.truncate(take);
            candidates.sort_by(&mut compare);
            candidates
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|candidate| candidate.id)
                .collect()
        } else {
            candidates.sort_by(&mut compare);
            candidates
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|candidate| candidate.id)
                .collect()
        };
        let highlight_terms = expr.map(collect_highlight_terms).unwrap_or_default();
        let mut rows_out: Vec<SearchResultItem> = Vec::new();
        if !page_ids.is_empty() {
            let content_column = if highlight_terms.is_empty() {
                "NULL"
            } else {
                "content_text"
            };
            let final_sql = format!(
                "SELECT path, name, folder, kind, extension, size, created_ms, modified_ms,
                        metadata_json, tags_json, comment, hidden, system, content_indexed, {content_column}
                 FROM files WHERE id = ?1"
            );
            let mut statement = conn.prepare(&final_sql).map_err(db_error)?;
            for id in page_ids {
                let row = statement
                    .query_row(params![id], |row| {
                        let content_text: Option<String> = row.get(14)?;
                        result_item_from_row(row, content_text, &highlight_terms)
                    })
                    .optional()
                    .map_err(db_error)?;
                if let Some(item) = row {
                    rows_out.push(item);
                }
            }
        }
        Ok((rows_out, total))
    }

    #[allow(clippy::too_many_arguments)]
    fn search_full_scan_locked(
        &self,
        conn: &Connection,
        expr: &Expr,
        needs: &NeededFields,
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
        let nullable = |needed: bool, column: &'static str| if needed { column } else { "NULL" };
        let mut sql = format!(
            "SELECT path, {} AS name, {} AS folder, {} AS kind, {} AS extension,
                    {} AS size, {} AS created_ms, {} AS modified_ms, {} AS tags_json,
                    {} AS comment, {} AS content_text, {} AS hidden, {} AS system, id
             FROM files WHERE 1=1",
            nullable(needs.name || sort_key == "name", "name"),
            nullable(needs.folder || sort_key == "path", "folder"),
            nullable(needs.kind || sort_key == "kind", "kind"),
            nullable(needs.extension, "extension"),
            if needs.size || sort_key == "size" {
                "size"
            } else {
                "0"
            },
            if needs.created || sort_key == "created" {
                "created_ms"
            } else {
                "NULL"
            },
            if needs.modified || sort_key == "modified" {
                "modified_ms"
            } else {
                "NULL"
            },
            nullable(needs.tags || sort_key == "tags", "tags_json"),
            nullable(needs.comment, "comment"),
            nullable(needs.content, "content_text"),
            if include_hidden || needs.hidden {
                "hidden"
            } else {
                "0"
            },
            if include_system || needs.system {
                "system"
            } else {
                "0"
            },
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
                        "(folder_key = ?{bind_index} OR folder_key GLOB ?{} OR path_key GLOB ?{})",
                        bind_index + 1,
                        bind_index + 1
                    ));
                    params_vec.push(rusqlite::types::Value::Text(key.clone()));
                    params_vec.push(rusqlite::types::Value::Text(subtree_glob(&key)));
                    bind_index += 2;
                } else {
                    root_clauses.push(format!("folder_key = ?{bind_index}"));
                    params_vec.push(rusqlite::types::Value::Text(key));
                    bind_index += 1;
                }
            }
            sql.push_str(&format!(" AND ({})", root_clauses.join(" OR ")));
        }
        // Candidate-only storage bounds memory on large indexes: only id, sort
        // key and path are retained per match (and columns stay NULL unless the
        // query/sort needs them); full items are fetched for the page only.
        let mut candidates: Vec<Candidate> = Vec::new();
        let mut statement = conn.prepare(&sql).map_err(db_error)?;
        let mut query = statement
            .query(rusqlite::params_from_iter(params_vec.iter()))
            .map_err(db_error)?;
        while let Some(row) = query.next().map_err(db_error)? {
            let path: String = row.get(0).map_err(db_error)?;
            let name: Option<String> = row.get(1).map_err(db_error)?;
            let folder: Option<String> = row.get(2).map_err(db_error)?;
            let kind: Option<String> = row.get(3).map_err(db_error)?;
            let extension: Option<String> = row.get(4).map_err(db_error)?;
            let size: i64 = row.get(5).map_err(db_error)?;
            let created_ms: Option<i64> = row.get(6).map_err(db_error)?;
            let modified_ms: Option<i64> = row.get(7).map_err(db_error)?;
            let tags_json: Option<String> = row.get(8).map_err(db_error)?;
            let comment: Option<String> = row.get(9).map_err(db_error)?;
            let content_text: Option<String> = row.get(10).map_err(db_error)?;
            let hidden: i64 = row.get(11).map_err(db_error)?;
            let system: i64 = row.get(12).map_err(db_error)?;
            let id: i64 = row.get(13).map_err(db_error)?;
            let tags: Vec<String> = tags_json
                .as_deref()
                .map(|json| serde_json::from_str(json).unwrap_or_default())
                .unwrap_or_default();
            let match_row = MatchRow {
                name: name.unwrap_or_default(),
                path: if needs.path {
                    path.clone()
                } else {
                    String::new()
                },
                folder: folder.unwrap_or_default(),
                kind: kind.unwrap_or_default(),
                extension: extension.unwrap_or_default(),
                size: size.max(0) as u64,
                modified_ms,
                created_ms,
                tags,
                comment: comment.unwrap_or_default(),
                content: content_text,
                hidden: hidden != 0,
                system: system != 0,
            };
            if !matches_row(&match_row, expr, ctx) {
                continue;
            }
            let primary = match sort_key {
                "modified" => SortValue::I64(match_row.modified_ms.unwrap_or(0)),
                "created" => SortValue::I64(match_row.created_ms.unwrap_or(0)),
                "size" => SortValue::U64(match_row.size),
                "kind" => SortValue::Text(match_row.kind.clone()),
                "path" => SortValue::Text(fold(&match_row.folder)),
                "tags" => SortValue::Text(match_row.tags.join(",")),
                _ => SortValue::Text(fold(&match_row.name)),
            };
            candidates.push(Candidate {
                id,
                primary,
                path,
                secondary: OnceCell::new(),
            });
            if candidates.len() >= 200_000 {
                break;
            }
        }
        let total = candidates.len();
        let descending = sort_dir.eq_ignore_ascii_case("desc");
        let mut compare = |a: &Candidate, b: &Candidate| {
            let ordering = a
                .primary
                .cmp(&b.primary)
                .then_with(|| a.secondary().cmp(b.secondary()));
            let ordering = if descending {
                ordering.reverse()
            } else {
                ordering
            };
            ordering.then_with(|| a.id.cmp(&b.id))
        };
        let take = offset.saturating_add(limit).min(total);
        let page_ids: Vec<i64> = if take == 0 {
            Vec::new()
        } else if take < total {
            candidates.select_nth_unstable_by(take - 1, &mut compare);
            candidates.truncate(take);
            candidates.sort_by(&mut compare);
            candidates
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|candidate| candidate.id)
                .collect()
        } else {
            candidates.sort_by(&mut compare);
            candidates
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|candidate| candidate.id)
                .collect()
        };
        let highlight_terms = collect_highlight_terms(expr);
        let mut rows_out: Vec<SearchResultItem> = Vec::new();
        if !page_ids.is_empty() {
            let content_column = if highlight_terms.is_empty() {
                "NULL"
            } else {
                "content_text"
            };
            let final_sql = format!(
                "SELECT path, name, folder, kind, extension, size, created_ms, modified_ms,
                        metadata_json, tags_json, comment, hidden, system, content_indexed, {content_column}
                 FROM files WHERE id = ?1"
            );
            let mut statement = conn.prepare(&final_sql).map_err(db_error)?;
            for id in page_ids {
                let row = statement
                    .query_row(params![id], |row| {
                        let content_text: Option<String> = row.get(14)?;
                        result_item_from_row(row, content_text, &highlight_terms)
                    })
                    .optional()
                    .map_err(db_error)?;
                if let Some(item) = row {
                    rows_out.push(item);
                }
            }
        }
        Ok((rows_out, total))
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

fn table_has_column(conn: &Connection, table: &str, column: &str) -> bool {
    let Ok(mut statement) = conn.prepare(&format!("PRAGMA table_info({table})")) else {
        return false;
    };
    let Ok(rows) = statement.query_map([], |row| row.get::<_, String>(1)) else {
        return false;
    };
    let mut found = false;
    for name in rows.flatten() {
        if name == column {
            found = true;
            break;
        }
    }
    found
}

/// Schema 1 -> 2: stored folded sort keys used for SQL-side ordering. Runs
/// inside the caller's transaction so ALTER TABLE + backfill + version bump are
/// atomic.
fn migrate_v1_to_v2(conn: &Connection) -> rusqlite::Result<()> {
    if !table_has_column(conn, "files", "name_fold") {
        conn.execute(
            "ALTER TABLE files ADD COLUMN name_fold TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    if !table_has_column(conn, "files", "path_fold") {
        conn.execute(
            "ALTER TABLE files ADD COLUMN path_fold TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    let rows: Vec<(i64, String, String)> = {
        let mut statement = conn
            .prepare("SELECT id, name, path FROM files WHERE name_fold = '' OR path_fold = ''")?;
        let mapped = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        mapped.collect::<rusqlite::Result<Vec<_>>>()?
    };
    if !rows.is_empty() {
        let mut update =
            conn.prepare("UPDATE files SET name_fold = ?1, path_fold = ?2 WHERE id = ?3")?;
        for (id, name, path) in rows {
            update.execute(params![fold(&name), fold(&path), id])?;
        }
    }
    Ok(())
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

#[allow(clippy::too_many_arguments)]
fn write_fts_row(
    conn: &Connection,
    id: i64,
    name: &str,
    folder: &str,
    tags: &[String],
    comment: &str,
    content: Option<&str>,
    fts_available: bool,
) {
    if !fts_available {
        return;
    }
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
            fold(name),
            fold(folder),
            folded_tags,
            fold(comment),
            content.map(fold).unwrap_or_default()
        ],
    );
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
    write_fts_row(
        conn,
        id,
        &name,
        &folder,
        &tags,
        &comment,
        content.as_deref(),
        fts_available,
    );
}

fn upsert_file_tx(conn: &Connection, file: &IndexedFile, fts_available: bool) -> SearchResult<i64> {
    let key = path_key(&file.path);
    let folder_key = path_key(&file.folder);
    let name_fold = fold(&file.name);
    let path_fold = fold(&file.path);
    let tags_json = serde_json::to_string(&file.tags).unwrap_or_else(|_| "[]".into());
    let now = now_ms();
    let id: i64 = conn
        .query_row(
            "INSERT INTO files (location_key, identity_key, path, path_key, name, name_fold, folder, folder_key, path_fold, kind,
                extension, size, created_ms, modified_ms, metadata_json, tags_json, comment, hidden, system,
                indexed_at, content_indexed, content_truncated, content_text)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)
             ON CONFLICT(path_key) DO UPDATE SET
                location_key = excluded.location_key,
                identity_key = excluded.identity_key,
                path = excluded.path,
                name = excluded.name,
                name_fold = excluded.name_fold,
                folder = excluded.folder,
                folder_key = excluded.folder_key,
                path_fold = excluded.path_fold,
                kind = excluded.kind,
                extension = excluded.extension,
                size = excluded.size,
                created_ms = excluded.created_ms,
                modified_ms = excluded.modified_ms,
                metadata_json = excluded.metadata_json,
                tags_json = excluded.tags_json,
                comment = excluded.comment,
                hidden = excluded.hidden,
                system = excluded.system,
                indexed_at = excluded.indexed_at,
                content_indexed = excluded.content_indexed,
                content_truncated = excluded.content_truncated,
                content_text = excluded.content_text
             RETURNING id",
            params![
                file.location_key,
                file.identity_key,
                file.path,
                key,
                file.name,
                name_fold,
                file.folder,
                folder_key,
                path_fold,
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
            |row| row.get(0),
        )
        .map_err(db_error)?;
    write_fts_row(
        conn,
        id,
        &file.name,
        &file.folder,
        &file.tags,
        &file.comment,
        file.content.as_deref(),
        fts_available,
    );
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

/// FTS term with an optional indexed column scope (single-column filters can
/// avoid matching unrelated columns, e.g. `name:invoice` must not match
/// `content` text).
struct FtsTerm {
    term: String,
    column: Option<&'static str>,
}

/// Collects terms that must match for any row to satisfy `expr` (positive
/// terms reachable from AND chains; OR branches cannot be guaranteed).
fn collect_guaranteed_fts_terms(expr: &Expr, out: &mut Vec<FtsTerm>) {
    let push = |out: &mut Vec<FtsTerm>, term: &str, column: Option<&'static str>| {
        out.push(FtsTerm {
            term: term.to_string(),
            column,
        });
    };
    match expr {
        Expr::And(parts) => {
            for part in parts {
                collect_guaranteed_fts_terms(part, out);
            }
        }
        Expr::Or(_) | Expr::Not(_) => {}
        Expr::Filter(filter) => match filter {
            crate::query::Filter::Text(term) | crate::query::Filter::Phrase(term) => {
                push(out, term, None);
            }
            crate::query::Filter::Name(term) => push(out, term, Some("name")),
            crate::query::Filter::Tag(term) => push(out, term, Some("tags")),
            crate::query::Filter::Content(term) => push(out, term, Some("content")),
            crate::query::Filter::Comment(term) => push(out, term, Some("comment")),
            _ => {}
        },
    }
}

fn build_fts_query(terms: &[FtsTerm]) -> Option<String> {
    let mut parts = Vec::new();
    for term in terms {
        let cleaned = term.term.replace('"', "\"\"");
        if cleaned.trim().is_empty() {
            continue;
        }
        // Keep only terms with at least 3 non-whitespace characters (trigram
        // indexing requirement); shorter terms are checked by the Rust matcher.
        let phrase = format!("\"{cleaned}\"");
        match term.column {
            Some(column) => parts.push(format!("{{{column}}} : {phrase}")),
            None => parts.push(phrase),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

fn sql_order_by(sort_key: &str, sort_dir: &str) -> Option<String> {
    let dir = if sort_dir.eq_ignore_ascii_case("desc") {
        "DESC"
    } else {
        "ASC"
    };
    let order = match sort_key {
        "name" => format!("f.name_fold {dir}, f.path_fold {dir}"),
        "modified" => format!("COALESCE(f.modified_ms, 0) {dir}, f.path_fold {dir}"),
        "created" => format!("COALESCE(f.created_ms, 0) {dir}, f.path_fold {dir}"),
        "size" => format!("f.size {dir}, f.path_fold {dir}"),
        "kind" => format!("f.kind {dir}, f.path_fold {dir}"),
        _ => return None,
    };
    Some(order)
}

fn result_item_from_row(
    row: &rusqlite::Row<'_>,
    content_text: Option<String>,
    highlight_terms: &[String],
) -> rusqlite::Result<SearchResultItem> {
    let path: String = row.get(0)?;
    let name: String = row.get(1)?;
    let folder: String = row.get(2)?;
    let kind: String = row.get(3)?;
    let extension: String = row.get(4)?;
    let size: i64 = row.get(5)?;
    let created_ms: Option<i64> = row.get(6)?;
    let modified_ms: Option<i64> = row.get(7)?;
    let metadata_json: String = row.get(8)?;
    let tags_json: String = row.get(9)?;
    let comment: String = row.get(10)?;
    let hidden: i64 = row.get(11)?;
    let system: i64 = row.get(12)?;
    let content_indexed: i64 = row.get(13)?;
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
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    let snippet = content_text
        .as_deref()
        .and_then(|content| make_snippet(content, highlight_terms));
    Ok(SearchResultItem {
        path,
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
        snippet,
        hidden: hidden != 0,
        system: system != 0,
        content_indexed: content_indexed != 0,
        indexed: true,
        taken_ms,
    })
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

#[cfg(test)]
mod path_key_tests {
    use super::*;

    #[test]
    fn path_key_normalizes_platform_separators_and_trailing_slashes() {
        assert_eq!(path_key("/tmp/folder/"), "/tmp/folder");
        assert_eq!(path_key("/tmp/folder/file.txt"), "/tmp/folder/file.txt");
        #[cfg(windows)]
        {
            assert_eq!(path_key(r"C:\Users\Rajat\Docs\"), "c:/users/rajat/docs");
            assert_eq!(parent_folder(r"C:\Users\Rajat\Docs"), r"C:\Users\Rajat");
            assert_eq!(file_name(r"C:\Users\Rajat\Docs"), "Docs");
        }
        #[cfg(not(windows))]
        {
            // Backslashes are ordinary filename characters on Unix.
            assert_ne!(path_key("/tmp/a\\b"), path_key("/tmp/a/b"));
            assert_eq!(path_key("/tmp/a\\b"), "/tmp/a\\b");
            assert_eq!(parent_folder("/tmp/a\\b"), "/tmp");
            assert_eq!(file_name("/tmp/a\\b"), "a\\b");
        }
    }

    #[test]
    fn ensure_location_returns_inserted_location_without_panicking() {
        let index = SearchIndex::open_in_memory();
        let info = index.ensure_location("/tmp/kestrel-location-test").unwrap();
        assert_eq!(info.path, "/tmp/kestrel-location-test");
        // Re-ensuring the same path updates/returns the same entry.
        let again = index.ensure_location("/tmp/kestrel-location-test").unwrap();
        assert_eq!(again.path, info.path);
    }
}
