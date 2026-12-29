//! One-time migration of user data from pre-Kestrel ("Explorer 2") installs.
//!
//! Kestrel 0.2.0 and earlier stored state under `Explorer2` (Windows) /
//! `explorer2` (Linux) directories. After the product rename the app reads
//! `Kestrel` / `kestrel`, which made bookmarks, colored tags, favorites,
//! recents, view memory and smart folders appear lost after upgrading.
//!
//! This module runs before `SettingsStore::load` and before any SQLite
//! database is opened. It imports legacy data without overwriting anything the
//! user already changed in the new app:
//!
//! * `settings.json`: legacy bookmarks/workspaces/keybindings/view presets and
//!   preferences are merged only where the current values are still defaults,
//!   and identity collections are unioned by id.
//! * `content.db`: replaced when the new database is pristine; otherwise
//!   legacy tags, tag assignments, comments, folder customizations and
//!   metadata cache rows are merged with `INSERT OR IGNORE`.
//! * `view_memory.sqlite3` and `index.db`: missing rows (folder views, Smart
//!   Folders, recent searches, gallery sources, indexed locations) are merged.
//! * `favorites.json` / `recents.json`: unions; `session.json` is restored
//!   when the new app has no saved tabs yet; other missing files (plugins,
//!   network/cloud preferences, Nearby device id, actions export, ...) are
//!   copied.
//!
//! A marker file in the current config directory makes the migration
//! idempotent. The legacy directories are left untouched as a safety net.

use kestrel_core::{AppPaths, Settings};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MIGRATION_MARKER: &str = ".legacy-explorer2-migrated";
const LEGACY_GITHUB_REPO: &str = "rajatmalik/explorer-2";
const MAX_FAVORITES: usize = 100;
const MAX_RECENTS: usize = 80;

#[derive(Debug, Default, Clone)]
pub struct MigrationReport {
    pub migrated: bool,
    pub sources: Vec<String>,
    pub notes: Vec<String>,
    pub warnings: Vec<String>,
}

impl MigrationReport {
    pub fn summary(&self) -> String {
        if self.sources.is_empty() {
            return "no legacy Explorer2 data found".to_string();
        }
        let mut parts = Vec::new();
        if self.migrated {
            parts.push(format!(
                "migrated legacy data from {}",
                self.sources.join(", ")
            ));
            if !self.notes.is_empty() {
                parts.push(self.notes.join("; "));
            }
        } else {
            parts.push("legacy data was already up to date".to_string());
        }
        if !self.warnings.is_empty() {
            parts.push(format!("warnings: {}", self.warnings.join("; ")));
        }
        parts.join(" · ")
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Runs the production migration against the legacy Explorer 2 directories
/// resolved from the process environment.
pub fn migrate_legacy_data(paths: &AppPaths) -> MigrationReport {
    if paths.portable || std::env::var_os("KESTREL_HOME").is_some() {
        return MigrationReport::default();
    }
    let legacy_roots = kestrel_core::paths::legacy_explorer2_paths();
    migrate_legacy_from_roots(paths, &legacy_roots)
}

/// Pure migration entry point used by startup and unit tests.
pub fn migrate_legacy_from_roots(paths: &AppPaths, legacy_roots: &[AppPaths]) -> MigrationReport {
    let mut report = MigrationReport::default();
    let marker = paths.config_dir.join(MIGRATION_MARKER);
    if marker.exists() {
        return report;
    }
    let existing: Vec<&AppPaths> = legacy_roots
        .iter()
        .filter(|root| root.config_dir.is_dir() || root.data_dir.is_dir())
        .collect();
    if existing.is_empty() {
        return report;
    }
    if let Err(error) = paths.ensure_dirs() {
        report
            .warnings
            .push(format!("could not create current app directories: {error}"));
        return report;
    }

    for legacy in existing {
        report.sources.push(legacy.config_dir.display().to_string());
        collect_step(&mut report, migrate_settings(paths, legacy), "settings");
        collect_step(
            &mut report,
            migrate_content_db(paths, legacy),
            "content database",
        );
        collect_step(
            &mut report,
            migrate_view_memory(paths, legacy),
            "view memory",
        );
        collect_step(&mut report, migrate_favorites(paths, legacy), "favorites");
        collect_step(&mut report, migrate_recents(paths, legacy), "recents");
        collect_step(&mut report, migrate_session(paths, legacy), "session");
        collect_step(&mut report, migrate_index(paths, legacy), "search index");
        collect_step(
            &mut report,
            copy_missing_config_entries(paths, legacy),
            "config files",
        );
    }

    if report.migrated || report.warnings.is_empty() {
        let payload = serde_json::json!({
            "migratedAtMs": now_ms(),
            "sources": report.sources,
            "notes": report.notes,
        });
        if let Err(error) = write_json_atomic(&marker, &payload) {
            report
                .warnings
                .push(format!("could not write migration marker: {error}"));
        }
    }
    report
}

fn collect_step(report: &mut MigrationReport, result: Result<Option<String>, String>, label: &str) {
    match result {
        Ok(Some(note)) => {
            report.migrated = true;
            report.notes.push(note);
        }
        Ok(None) => {}
        Err(error) => {
            report.warnings.push(format!("{label}: {error}"));
        }
    }
}

// ---------------------------------------------------------------------------
// Settings merge (bookmarks, preferences, ...)
// ---------------------------------------------------------------------------

fn migrate_settings(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let main = legacy.config_dir.join("settings.json");
    let backup = legacy.settings_backup_file();
    let legacy_path = if main.is_file() {
        main
    } else if backup.is_file() {
        backup
    } else {
        return Ok(None);
    };
    let legacy_text = fs::read_to_string(&legacy_path)
        .map_err(|e| format!("cannot read {}: {e}", legacy_path.display()))?;
    let mut legacy_settings = Settings::from_json_str(&legacy_text)
        .map_err(|e| format!("{} is invalid: {e}", legacy_path.display()))?;
    if legacy_settings.updates.repository == LEGACY_GITHUB_REPO {
        legacy_settings.updates.repository = kestrel_core::DEFAULT_GITHUB_REPO.to_string();
    }
    legacy_settings.updates.last_checked_ms = None;

    let current_path = paths.settings_file();
    if !current_path.exists() {
        legacy_settings
            .validate()
            .map_err(|e| format!("legacy settings failed validation: {e}"))?;
        write_settings_atomic(&current_path, &legacy_settings)?;
        return Ok(Some(format!(
            "settings.json restored ({} bookmarks)",
            legacy_settings.extras.bookmarks.len()
        )));
    }

    let current_text = fs::read_to_string(&current_path)
        .map_err(|e| format!("cannot read current settings: {e}"))?;
    let current = match Settings::from_json_str(&current_text) {
        Ok(settings) => settings,
        Err(_) => {
            // Leave corrupt current settings to SettingsStore's recovery flow.
            return Ok(None);
        }
    };
    let merged = merge_legacy_settings(&current, &legacy_settings)?;
    if merged != current {
        write_settings_atomic(&current_path, &merged)?;
        return Ok(Some(format!(
            "settings merged (bookmarks: {}, workspaces: {}, view presets: {})",
            merged.extras.bookmarks.len(),
            merged.extras.workspaces.len(),
            merged.extras.view_presets.len()
        )));
    }
    Ok(None)
}

fn write_settings_atomic(path: &Path, settings: &Settings) -> Result<(), String> {
    let json = settings
        .to_json_pretty()
        .map_err(|e| format!("serialize settings: {e}"))?;
    write_bytes_atomic(path, json.as_bytes())
}

/// Merges legacy preferences into the current document without discarding
/// anything the user already changed in the renamed app.
pub fn merge_legacy_settings(current: &Settings, legacy: &Settings) -> Result<Settings, String> {
    let current_value = serde_json::to_value(current).map_err(|e| e.to_string())?;
    let legacy_value = serde_json::to_value(legacy).map_err(|e| e.to_string())?;
    let default_value = serde_json::to_value(Settings::default()).map_err(|e| e.to_string())?;
    let merged_value = merge_setting_value("", &current_value, &legacy_value, &default_value);
    let mut merged: Settings =
        serde_json::from_value(merged_value).map_err(|e| format!("merged settings: {e}"))?;
    if merged
        .updates
        .repository
        .eq_ignore_ascii_case(LEGACY_GITHUB_REPO)
        || merged
            .updates
            .repository
            .eq_ignore_ascii_case("rajatmalik/kestrel")
    {
        merged.updates.repository = kestrel_core::DEFAULT_GITHUB_REPO.to_string();
    }
    merged
        .validate()
        .map_err(|e| format!("merged settings failed validation: {e}"))?;
    Ok(merged)
}

fn merge_setting_value(path: &str, current: &Value, legacy: &Value, default: &Value) -> Value {
    match (current, legacy) {
        (Value::Object(current_obj), Value::Object(legacy_obj)) => {
            let default_obj = default.as_object();
            let mut out = current_obj.clone();
            for (key, legacy_child) in legacy_obj {
                if path.is_empty() && key == "schemaVersion" {
                    continue;
                }
                let child_path = if path.is_empty() {
                    key.clone()
                } else {
                    format!("{path}.{key}")
                };
                if child_path == "updates.lastCheckedMs" {
                    continue;
                }
                if child_path == "updates.repository"
                    && legacy_child.as_str().is_some_and(|repo| {
                        repo.eq_ignore_ascii_case(LEGACY_GITHUB_REPO)
                            || repo.eq_ignore_ascii_case("rajatmalik/kestrel")
                    })
                {
                    continue;
                }
                let Some(current_child) = current_obj.get(key) else {
                    continue;
                };
                let Some(default_child) = default_obj.and_then(|obj| obj.get(key)) else {
                    continue;
                };
                if let Some(merged_array) =
                    merge_identity_array(&child_path, current_child, legacy_child)
                {
                    out.insert(key.clone(), merged_array);
                } else {
                    out.insert(
                        key.clone(),
                        merge_setting_value(
                            &child_path,
                            current_child,
                            legacy_child,
                            default_child,
                        ),
                    );
                }
            }
            Value::Object(out)
        }
        _ => {
            if current == default && legacy != default {
                legacy.clone()
            } else {
                current.clone()
            }
        }
    }
}

fn merge_identity_array(path: &str, current: &Value, legacy: &Value) -> Option<Value> {
    let (key_field, max_len) = match path {
        "extras.bookmarks" => (Some("id"), MAX_FAVORITES),
        "extras.workspaces" => (Some("id"), 20),
        "extras.keybindings" => (Some("action"), 100),
        "extras.viewPresets" => (Some("id"), 30),
        "extras.pinnedDestinations" => (Some("id"), 30),
        "extras.recentDestinations" => (None, 12),
        "actions.customActions" => (Some("id"), 1000),
        "nearbyTransfer.allowedDevices" => (None, 100),
        "search.indexedLocations" => (None, 100),
        _ => return None,
    };
    let current_items = current.as_array()?;
    let legacy_items = legacy.as_array()?;
    let mut merged = current_items.clone();
    let mut seen: HashSet<String> = merged
        .iter()
        .filter_map(|item| array_key(item, key_field))
        .collect();
    for item in legacy_items {
        let key = array_key(item, key_field);
        let is_new = match &key {
            Some(key) => seen.insert(key.clone()),
            None => !merged.contains(item),
        };
        if is_new {
            merged.push(item.clone());
            if merged.len() >= max_len {
                break;
            }
        }
    }
    merged.truncate(max_len);
    Some(Value::Array(merged))
}

fn array_key(item: &Value, key_field: Option<&str>) -> Option<String> {
    match key_field {
        Some(field) => item
            .get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        None => item
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
    }
}

// ---------------------------------------------------------------------------
// Content database (tags, tag assignments, comments, folder customization)
// ---------------------------------------------------------------------------

fn migrate_content_db(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let src = legacy.config_dir.join("content.db");
    if !src.is_file() {
        return Ok(None);
    }
    let dest = paths.config_dir.join("content.db");
    if !dest.exists() {
        copy_db_with_sidecars(&src, &dest)?;
        return Ok(Some(
            "content.db copied (tags, comments and folder metadata restored)".into(),
        ));
    }
    if content_db_is_pristine(&dest)? {
        copy_db_with_sidecars(&src, &dest)?;
        return Ok(Some(
            "content.db replaced with legacy data (tags and tag assignments restored)".into(),
        ));
    }
    let tables = [
        (
            "tags",
            "INSERT OR IGNORE INTO main.tags (id, name, color, builtin, sort_order, created_at) \
             SELECT id, name, color, builtin, sort_order, created_at FROM legacy.tags",
        ),
        (
            "file_tags",
            "INSERT OR IGNORE INTO main.file_tags (identity_key, path_key, path, tag_id, updated_at) \
             SELECT identity_key, path_key, path, tag_id, updated_at FROM legacy.file_tags",
        ),
        (
            "file_properties",
            "INSERT OR IGNORE INTO main.file_properties (identity_key, path_key, path, comments, updated_at) \
             SELECT identity_key, path_key, path, comments, updated_at FROM legacy.file_properties",
        ),
        (
            "folder_customizations",
            "INSERT OR IGNORE INTO main.folder_customizations (path_key, path, color, label, icon, updated_at) \
             SELECT path_key, path, color, label, icon, updated_at FROM legacy.folder_customizations",
        ),
        (
            "metadata_cache",
            "INSERT OR IGNORE INTO main.metadata_cache (path_key, identity_key, modified_ms, size, metadata_json, extracted_at) \
             SELECT path_key, identity_key, modified_ms, size, metadata_json, extracted_at FROM legacy.metadata_cache",
        ),
    ];
    let merged = merge_sqlite_tables(&dest, &src, &paths.config_dir, "content", &[], &tables)?;
    if merged > 0 {
        return Ok(Some(format!(
            "content.db merged ({merged} legacy tag/comment/customization rows added)"
        )));
    }
    Ok(None)
}

fn content_db_is_pristine(path: &Path) -> Result<bool, String> {
    let conn =
        Connection::open(path).map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    for table in [
        "file_tags",
        "file_properties",
        "folder_customizations",
        "tag_change_log",
    ] {
        if table_exists(&conn, "main", table)? {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM main.{table}"), [], |row| {
                    row.get(0)
                })
                .map_err(|e| format!("count {table}: {e}"))?;
            if count > 0 {
                return Ok(false);
            }
        }
    }
    if table_exists(&conn, "main", "tags")? {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM main.tags WHERE builtin = 0",
                [],
                |row| row.get(0),
            )
            .map_err(|e| format!("count custom tags: {e}"))?;
        if count > 0 {
            return Ok(false);
        }
    }
    Ok(true)
}

// ---------------------------------------------------------------------------
// View memory + search index databases
// ---------------------------------------------------------------------------

fn migrate_view_memory(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let src = legacy.config_dir.join("view_memory.sqlite3");
    if !src.is_file() {
        return Ok(None);
    }
    let dest = paths.config_dir.join("view_memory.sqlite3");
    if !dest.exists() {
        copy_db_with_sidecars(&src, &dest)?;
        return Ok(Some("view_memory.sqlite3 copied".into()));
    }
    let tables = [(
        "folder_views",
        "INSERT OR IGNORE INTO main.folder_views (provider, path, prefs, updated_at) \
         SELECT provider, path, prefs, updated_at FROM legacy.folder_views",
    )];
    let pre_sql = ["CREATE TABLE IF NOT EXISTS main.folder_views (
        provider TEXT NOT NULL,
        path TEXT NOT NULL,
        prefs TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (provider, path)
    )"];
    let merged = merge_sqlite_tables(
        &dest,
        &src,
        &paths.config_dir,
        "view-memory",
        &pre_sql,
        &tables,
    )?;
    if merged > 0 {
        return Ok(Some(format!(
            "view memory merged ({merged} folder view preferences added)"
        )));
    }
    Ok(None)
}

fn migrate_index(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let src = legacy.data_dir.join("index.db");
    if !src.is_file() {
        return Ok(None);
    }
    let dest = paths.data_dir.join("index.db");
    if !dest.exists() {
        copy_db_with_sidecars(&src, &dest)?;
        return Ok(Some("search index copied".into()));
    }
    let tables = [
        (
            "smart_folders",
            "INSERT OR IGNORE INTO main.smart_folders \
             (id, name, icon, color, query, scopes_json, match_mode, view_mode, sort_key, sort_dir, group_by, pinned, sort_order, created_at, updated_at) \
             SELECT id, name, icon, color, query, scopes_json, match_mode, view_mode, sort_key, sort_dir, group_by, pinned, sort_order, created_at, updated_at FROM legacy.smart_folders",
        ),
        (
            "recent_searches",
            "INSERT OR IGNORE INTO main.recent_searches (query_key, query, searched_at) \
             SELECT query_key, query, searched_at FROM legacy.recent_searches",
        ),
        (
            "gallery_sources",
            "INSERT OR IGNORE INTO main.gallery_sources (path_key, path, label, is_default, added_at) \
             SELECT path_key, path, label, is_default, added_at FROM legacy.gallery_sources",
        ),
        (
            "locations",
            "INSERT OR IGNORE INTO main.locations (path_key, path, label, enabled, added_at, last_indexed_at, last_error) \
             SELECT path_key, path, label, enabled, added_at, last_indexed_at, last_error FROM legacy.locations",
        ),
    ];
    let merged = merge_sqlite_tables(&dest, &src, &paths.data_dir, "index", &[], &tables)?;
    if merged > 0 {
        return Ok(Some(format!(
            "search metadata merged ({merged} Smart Folder/search/gallery/location rows added)"
        )));
    }
    Ok(None)
}

// ---------------------------------------------------------------------------
// JSON state files
// ---------------------------------------------------------------------------

fn migrate_favorites(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let src = legacy.config_dir.join("favorites.json");
    if !src.is_file() {
        return Ok(None);
    }
    let legacy_value: Value = serde_json::from_str(
        &fs::read_to_string(&src).map_err(|e| format!("read favorites: {e}"))?,
    )
    .map_err(|e| format!("legacy favorites.json is invalid: {e}"))?;
    let legacy_items = legacy_value
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if legacy_items.is_empty() {
        return Ok(None);
    }
    let dest = paths.config_dir.join("favorites.json");
    let mut items: Vec<Value> = if dest.is_file() {
        match fs::read_to_string(&dest)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        {
            Some(value) => value
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            None => Vec::new(),
        }
    } else {
        Vec::new()
    };
    let before = items.len();
    let mut seen: HashSet<String> = items
        .iter()
        .filter_map(|item| {
            item.get("id")
                .and_then(Value::as_str)
                .or_else(|| item.get("path").and_then(Value::as_str))
                .map(str::to_string)
        })
        .collect();
    for item in legacy_items {
        let key = item
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| item.get("path").and_then(Value::as_str))
            .map(str::to_string);
        let Some(key) = key else { continue };
        if seen.insert(key) {
            items.push(item);
        }
    }
    if items.len() == before {
        return Ok(None);
    }
    items.truncate(MAX_FAVORITES);
    write_json_atomic(&dest, &serde_json::json!({ "items": items }))?;
    Ok(Some(format!(
        "favorites merged ({} pinned items)",
        items.len()
    )))
}

fn migrate_recents(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let src = legacy.config_dir.join("recents.json");
    if !src.is_file() {
        return Ok(None);
    }
    let legacy_value: Value =
        serde_json::from_str(&fs::read_to_string(&src).map_err(|e| format!("read recents: {e}"))?)
            .map_err(|e| format!("legacy recents.json is invalid: {e}"))?;
    let legacy_items = legacy_value
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if legacy_items.is_empty() {
        return Ok(None);
    }
    let dest = paths.config_dir.join("recents.json");
    let current_items: Vec<Value> = if dest.is_file() {
        fs::read_to_string(&dest)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.get("items").and_then(Value::as_array).cloned())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let mut by_path: HashMap<String, Value> = HashMap::new();
    for item in current_items
        .into_iter()
        .chain(legacy_items.iter().cloned())
    {
        let Some(path) = item.get("path").and_then(Value::as_str) else {
            continue;
        };
        let accessed = item
            .get("accessedAtMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        match by_path.get(path) {
            Some(existing)
                if existing
                    .get("accessedAtMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    >= accessed => {}
            _ => {
                by_path.insert(path.to_string(), item);
            }
        }
    }
    let mut merged: Vec<Value> = by_path.into_values().collect();
    merged.sort_by(|a, b| {
        let a_ms = a.get("accessedAtMs").and_then(Value::as_i64).unwrap_or(0);
        let b_ms = b.get("accessedAtMs").and_then(Value::as_i64).unwrap_or(0);
        b_ms.cmp(&a_ms)
    });
    merged.truncate(MAX_RECENTS);
    if merged.is_empty() {
        return Ok(None);
    }
    let serialized = serde_json::json!({ "items": merged });
    if dest.is_file() {
        if let Ok(text) = fs::read_to_string(&dest) {
            if let Ok(existing) = serde_json::from_str::<Value>(&text) {
                if existing.get("items").and_then(Value::as_array)
                    == serialized.get("items").and_then(Value::as_array)
                {
                    return Ok(None);
                }
            }
        }
    }
    write_json_atomic(&dest, &serialized)?;
    Ok(Some("recents merged".into()))
}

fn migrate_session(paths: &AppPaths, legacy: &AppPaths) -> Result<Option<String>, String> {
    let src = legacy.config_dir.join("session.json");
    if !src.is_file() {
        return Ok(None);
    }
    let legacy_text = fs::read_to_string(&src).map_err(|e| format!("read session: {e}"))?;
    let legacy_value: Value = serde_json::from_str(&legacy_text)
        .map_err(|e| format!("legacy session.json is invalid: {e}"))?;
    if !session_has_tabs(&legacy_value) {
        return Ok(None);
    }
    let dest = paths.config_dir.join("session.json");
    let current_value = if dest.is_file() {
        fs::read_to_string(&dest)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
    } else {
        None
    };
    let Some(mut current) =
        current_value.filter(|value| value.get("windows").and_then(Value::as_object).is_some())
    else {
        write_bytes_atomic(&dest, legacy_text.as_bytes())?;
        return Ok(Some("tab session restored".into()));
    };
    let Some(legacy_windows) = legacy_value.get("windows").and_then(Value::as_object) else {
        return Ok(None);
    };
    let Some(current_windows) = current.get_mut("windows").and_then(Value::as_object_mut) else {
        return Ok(None);
    };
    let mut changed = false;
    for (label, legacy_window) in legacy_windows {
        let legacy_tabs = legacy_window
            .get("tabs")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if !current_windows.contains_key(label) {
            if !legacy_tabs.is_empty() {
                current_windows.insert(label.clone(), legacy_window.clone());
                changed = true;
            }
            continue;
        }
        let Some(current_window) = current_windows
            .get_mut(label)
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        if !current_window.contains_key("tabs") {
            current_window.insert("tabs".to_string(), Value::Array(Vec::new()));
        }
        let Some(tabs) = current_window.get_mut("tabs").and_then(Value::as_array_mut) else {
            continue;
        };
        let mut seen: HashSet<String> = tabs.iter().filter_map(session_tab_key).collect();
        for legacy_tab in legacy_tabs {
            let is_new = match session_tab_key(&legacy_tab) {
                Some(key) => seen.insert(key),
                None => !tabs.contains(&legacy_tab),
            };
            if is_new {
                tabs.push(legacy_tab);
                changed = true;
            }
        }
        if tabs.len() > 100 {
            tabs.truncate(100);
            changed = true;
        }
    }
    if !changed {
        return Ok(None);
    }
    write_json_atomic(&dest, &current)?;
    Ok(Some("tab session merged".into()))
}

fn session_tab_key(tab: &Value) -> Option<String> {
    let location = tab.get("location")?;
    let provider = location.get("provider").and_then(Value::as_str)?;
    let path = location.get("path").and_then(Value::as_str).unwrap_or("");
    let display = location
        .get("display")
        .and_then(Value::as_str)
        .unwrap_or("");
    Some(format!("{provider}\u{1f}{path}\u{1f}{display}"))
}

fn session_has_tabs(value: &Value) -> bool {
    value
        .get("windows")
        .and_then(Value::as_object)
        .is_some_and(|windows| {
            windows.values().any(|window| {
                window
                    .get("tabs")
                    .and_then(Value::as_array)
                    .is_some_and(|tabs| !tabs.is_empty())
            })
        })
}

fn copy_missing_config_entries(
    paths: &AppPaths,
    legacy: &AppPaths,
) -> Result<Option<String>, String> {
    let skip: HashSet<&str> = [
        "settings.json",
        "settings.backup.json",
        "content.db",
        "content.db-wal",
        "content.db-shm",
        "view_memory.sqlite3",
        "view_memory.sqlite3-wal",
        "view_memory.sqlite3-shm",
        "favorites.json",
        "recents.json",
        "session.json",
        MIGRATION_MARKER,
    ]
    .into_iter()
    .collect();
    let entries = match fs::read_dir(&legacy.config_dir) {
        Ok(entries) => entries,
        Err(_) => return Ok(None),
    };
    let mut copied = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if skip.contains(name.as_str()) || name.ends_with(".tmp") {
            continue;
        }
        let src_path = entry.path();
        let dest_path = paths.config_dir.join(&name);
        if src_path.is_dir() {
            copied += copy_dir_missing(&src_path, &dest_path)?;
        } else if src_path.is_file() && !dest_path.exists() {
            copy_file(&src_path, &dest_path)?;
            copied += 1;
        }
    }
    if copied > 0 {
        Ok(Some(format!("{copied} additional config files copied")))
    } else {
        Ok(None)
    }
}

fn copy_dir_missing(src: &Path, dest: &Path) -> Result<usize, String> {
    fs::create_dir_all(dest).map_err(|e| format!("create {}: {e}", dest.display()))?;
    let mut copied = 0usize;
    let entries = fs::read_dir(src).map_err(|e| format!("read {}: {e}", src.display()))?;
    for entry in entries.flatten() {
        let src_child = entry.path();
        let dest_child = dest.join(entry.file_name());
        if src_child.is_dir() {
            copied += copy_dir_missing(&src_child, &dest_child)?;
        } else if src_child.is_file() && !dest_child.exists() {
            copy_file(&src_child, &dest_child)?;
            copied += 1;
        }
    }
    Ok(copied)
}

fn copy_file(src: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    fs::copy(src, dest)
        .map(|_| ())
        .map_err(|e| format!("copy {} -> {}: {e}", src.display(), dest.display()))
}

// ---------------------------------------------------------------------------
// SQLite helpers
// ---------------------------------------------------------------------------

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut text = path.as_os_str().to_os_string();
    text.push(suffix);
    PathBuf::from(text)
}

fn remove_db_with_sidecars(path: &Path) -> Result<(), String> {
    for candidate in [
        path.to_path_buf(),
        append_suffix(path, "-wal"),
        append_suffix(path, "-shm"),
    ] {
        match fs::remove_file(&candidate) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!("remove {}: {error}", candidate.display()));
            }
        }
    }
    Ok(())
}

fn copy_db_with_sidecars(src: &Path, dest: &Path) -> Result<(), String> {
    remove_db_with_sidecars(dest)?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    fs::copy(src, dest)
        .map_err(|e| format!("copy {} -> {}: {e}", src.display(), dest.display()))?;
    for suffix in ["-wal", "-shm"] {
        let src_sidecar = append_suffix(src, suffix);
        if src_sidecar.is_file() {
            let dest_sidecar = append_suffix(dest, suffix);
            fs::copy(&src_sidecar, &dest_sidecar).map_err(|e| {
                format!(
                    "copy {} -> {}: {e}",
                    src_sidecar.display(),
                    dest_sidecar.display()
                )
            })?;
        }
    }
    Ok(())
}

fn table_exists(conn: &Connection, schema: &str, table: &str) -> Result<bool, String> {
    let count: i64 = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM {schema}.sqlite_master WHERE type = 'table' AND name = ?1"
            ),
            [table],
            |row| row.get(0),
        )
        .map_err(|e| format!("inspect {schema} schema: {e}"))?;
    Ok(count > 0)
}

fn merge_sqlite_tables(
    dest: &Path,
    src: &Path,
    temp_dir: &Path,
    label: &str,
    pre_sql: &[&str],
    statements: &[(&str, &str)],
) -> Result<usize, String> {
    let temp = temp_dir.join(format!(
        ".migration-{label}-{}-{}.db",
        std::process::id(),
        now_ms()
    ));
    copy_db_with_sidecars(src, &temp)?;
    // Flush any legacy WAL frames into the temp copy before attaching it.
    if let Ok(temp_conn) = Connection::open(&temp) {
        let _ = temp_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }

    let result = (|| -> Result<usize, String> {
        let conn = Connection::open(dest).map_err(|e| format!("open {}: {e}", dest.display()))?;
        for sql in pre_sql {
            conn.execute_batch(sql)
                .map_err(|e| format!("prepare {}: {e}", dest.display()))?;
        }
        let escaped = temp.to_string_lossy().replace('\'', "''");
        conn.execute_batch(&format!("ATTACH DATABASE '{escaped}' AS legacy"))
            .map_err(|e| format!("attach legacy database: {e}"))?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("begin migration transaction: {e}"))?;
        let mut changes = 0usize;
        for (table, statement) in statements {
            if !table_exists(&tx, "legacy", table)? || !table_exists(&tx, "main", table)? {
                continue;
            }
            changes += tx
                .execute(statement, [])
                .map_err(|e| format!("merge {table}: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("commit migration transaction: {e}"))?;
        let _ = conn.execute_batch("DETACH DATABASE legacy");
        Ok(changes)
    })();

    let _ = remove_db_with_sidecars(&temp);
    result
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let mut json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    json.push('\n');
    write_bytes_atomic(path, json.as_bytes())
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let mut temp_name = path
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_default();
    temp_name.push(".tmp");
    let temp = path.with_file_name(temp_name);
    {
        let mut file =
            fs::File::create(&temp).map_err(|e| format!("create {}: {e}", temp.display()))?;
        file.write_all(bytes)
            .map_err(|e| format!("write {}: {e}", temp.display()))?;
        file.sync_all()
            .map_err(|e| format!("sync {}: {e}", temp.display()))?;
    }
    if let Err(error) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("replace {}: {error}", path.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store::ContentStore;
    use crate::view_memory::ViewMemoryStore;
    use kestrel_core::settings::BookmarkDefinition;
    use kestrel_core::LocationRef;

    fn paths(root: &Path, name: &str) -> AppPaths {
        AppPaths {
            config_dir: root.join(name).join("config"),
            data_dir: root.join(name).join("data"),
            cache_dir: root.join(name).join("cache"),
            log_dir: root.join(name).join("logs"),
            portable: false,
        }
    }

    fn bookmark(id: &str, name: &str, path: &str) -> BookmarkDefinition {
        BookmarkDefinition {
            id: id.into(),
            name: name.into(),
            location: LocationRef::local(path),
        }
    }

    fn seed_legacy(root: &Path) -> AppPaths {
        let legacy = paths(root, "Explorer2");
        fs::create_dir_all(&legacy.config_dir).unwrap();
        fs::create_dir_all(&legacy.data_dir).unwrap();

        let mut settings = Settings::default();
        settings.appearance.theme = "dark".into();
        settings.extras.bookmarks = vec![
            bookmark("bm-1", "project", r"C:\fixtures\legacy"),
            bookmark("bm-2", "libs", r"C:\fixtures\legacy\libs"),
        ];
        settings.updates.repository = LEGACY_GITHUB_REPO.into();
        fs::write(legacy.settings_file(), settings.to_json_pretty().unwrap()).unwrap();

        let content = ContentStore::open_at(&legacy.config_dir.join("content.db"));
        content
            .set_tags(
                &[r"C:\fixtures\legacy\explorer-2\pnpm-lock.yaml".to_string()],
                &["blue".to_string()],
                &[],
                false,
            )
            .unwrap();
        drop(content);

        fs::write(
            legacy.config_dir.join("favorites.json"),
            serde_json::json!({"items": [{"id": "fav-1", "path": r"C:\fixtures\legacy", "name": "project", "kind": "folder"}]}).to_string(),
        )
        .unwrap();
        fs::write(
            legacy.config_dir.join("recents.json"),
            serde_json::json!({"items": [{"path": r"C:\fixtures\legacy", "name": "project", "kind": "folder", "accessedAtMs": 100}]}).to_string(),
        )
        .unwrap();
        fs::write(
            legacy.config_dir.join("session.json"),
            serde_json::json!({"windows": {"main": {"tabs": [{"location": {"provider": "local", "path": r"C:\fixtures\legacy", "display": r"C:\fixtures\legacy"}, "title": "project"}], "activeTabIndex": 0}}}).to_string(),
        )
        .unwrap();
        legacy
    }

    #[test]
    fn imports_bookmarks_tags_favorites_recents_and_session_from_explorer2() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = seed_legacy(dir.path());
        let current = paths(dir.path(), "Kestrel");
        fs::create_dir_all(&current.config_dir).unwrap();
        // Simulate the broken 1.1.0 install that created fresh default state.
        let mut fresh = Settings::default();
        fresh.general.onboarding_completed = true;
        fs::write(current.settings_file(), fresh.to_json_pretty().unwrap()).unwrap();
        let fresh_content = ContentStore::open_at(&current.config_dir.join("content.db"));
        drop(fresh_content);
        fs::write(
            current.config_dir.join("session.json"),
            serde_json::json!({"windows": {"main": {"tabs": [{"location": {"provider": "local", "path": r"D:\new", "display": r"D:\new"}, "title": "new"}], "activeTabIndex": 0}}}).to_string(),
        )
        .unwrap();

        let report = migrate_legacy_from_roots(&current, std::slice::from_ref(&legacy));
        assert!(report.migrated, "report: {report:?}");
        assert!(report.warnings.is_empty(), "warnings: {report:?}");
        assert!(current.config_dir.join(MIGRATION_MARKER).exists());

        let merged =
            Settings::from_json_str(&fs::read_to_string(current.settings_file()).unwrap()).unwrap();
        assert_eq!(merged.extras.bookmarks.len(), 2);
        assert_eq!(merged.extras.bookmarks[0].name, "project");
        assert_eq!(merged.appearance.theme, "dark");
        assert!(merged.general.onboarding_completed);
        assert_eq!(merged.updates.repository, kestrel_core::DEFAULT_GITHUB_REPO);

        let migrated_content = ContentStore::open_at(&current.config_dir.join("content.db"));
        let map = migrated_content.tags_for_paths(
            &[r"C:\fixtures\legacy\explorer-2\pnpm-lock.yaml".to_string()],
            false,
        );
        let tags = map
            .get(r"C:\fixtures\legacy\explorer-2\pnpm-lock.yaml")
            .expect("tag assignment migrated");
        assert!(tags.iter().any(|tag| tag.id == "blue"));
        drop(migrated_content);

        let favorites: Value = serde_json::from_str(
            &fs::read_to_string(current.config_dir.join("favorites.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(favorites["items"].as_array().unwrap().len(), 1);
        let session: Value = serde_json::from_str(
            &fs::read_to_string(current.config_dir.join("session.json")).unwrap(),
        )
        .unwrap();
        assert!(session_has_tabs(&session));
        assert_eq!(
            session["windows"]["main"]["tabs"].as_array().unwrap().len(),
            2
        );
        let recents: Value = serde_json::from_str(
            &fs::read_to_string(current.config_dir.join("recents.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(recents["items"][0]["path"], r"C:\fixtures\legacy");
    }

    #[test]
    fn migration_is_idempotent_and_keeps_legacy_directories_intact() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = seed_legacy(dir.path());
        let current = paths(dir.path(), "Kestrel");

        let first = migrate_legacy_from_roots(&current, std::slice::from_ref(&legacy));
        assert!(first.migrated);
        let bookmarks_after_first =
            Settings::from_json_str(&fs::read_to_string(current.settings_file()).unwrap())
                .unwrap()
                .extras
                .bookmarks
                .len();

        // A second launch must not duplicate bookmarks or tags.
        let second = migrate_legacy_from_roots(&current, std::slice::from_ref(&legacy));
        assert!(!second.migrated);
        let bookmarks_after_second =
            Settings::from_json_str(&fs::read_to_string(current.settings_file()).unwrap())
                .unwrap()
                .extras
                .bookmarks
                .len();
        assert_eq!(bookmarks_after_first, bookmarks_after_second);
        assert!(legacy.settings_file().is_file());
        assert!(legacy.config_dir.join("content.db").is_file());
    }

    #[test]
    fn merges_tags_and_view_memory_into_non_empty_new_databases() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = paths(dir.path(), "Explorer2");
        let current = paths(dir.path(), "Kestrel");
        fs::create_dir_all(&current.config_dir).unwrap();

        let legacy_content = ContentStore::open_at(&legacy.config_dir.join("content.db"));
        legacy_content
            .set_tags(
                &[r"D:\legacy.txt".to_string()],
                &["blue".to_string()],
                &[],
                false,
            )
            .unwrap();
        drop(legacy_content);
        let legacy_views =
            ViewMemoryStore::open_at(legacy.config_dir.join("view_memory.sqlite3")).unwrap();
        legacy_views
            .save(
                "local",
                r"D:\legacy",
                &serde_json::json!({"viewMode": "columns"}),
            )
            .unwrap();
        drop(legacy_views);

        let current_content = ContentStore::open_at(&current.config_dir.join("content.db"));
        current_content
            .set_tags(
                &[r"D:\current.txt".to_string()],
                &["red".to_string()],
                &[],
                false,
            )
            .unwrap();
        drop(current_content);
        let current_views =
            ViewMemoryStore::open_at(current.config_dir.join("view_memory.sqlite3")).unwrap();
        current_views
            .save(
                "local",
                r"D:\current",
                &serde_json::json!({"viewMode": "list"}),
            )
            .unwrap();
        drop(current_views);

        let report = migrate_legacy_from_roots(&current, std::slice::from_ref(&legacy));
        assert!(report.migrated, "report: {report:?}");
        assert!(report.warnings.is_empty(), "warnings: {report:?}");

        let migrated_content = ContentStore::open_at(&current.config_dir.join("content.db"));
        assert!(migrated_content
            .tags_for_paths(&[r"D:\legacy.txt".to_string()], false)
            [r"D:\legacy.txt"]
            .iter()
            .any(|tag| tag.id == "blue"));
        assert!(migrated_content
            .tags_for_paths(&[r"D:\current.txt".to_string()], false)
            [r"D:\current.txt"]
            .iter()
            .any(|tag| tag.id == "red"));
        drop(migrated_content);

        let merged_views = ViewMemoryStore::open(&current);
        assert!(merged_views.get("local", r"D:\legacy").unwrap().is_some());
        assert!(merged_views.get("local", r"D:\current").unwrap().is_some());
    }

    #[test]
    fn merge_union_bookmarks_with_changes_made_after_upgrade() {
        let mut current = Settings::default();
        current.extras.bookmarks = vec![bookmark("bm-new", "new", r"D:\new")];
        let mut legacy = Settings::default();
        legacy.extras.bookmarks = vec![
            bookmark("bm-1", "project", r"C:\fixtures\legacy"),
            bookmark("bm-new", "duplicate", r"D:\dup"),
        ];
        legacy.updates.repository = LEGACY_GITHUB_REPO.into();
        let merged = merge_legacy_settings(&current, &legacy).unwrap();
        let names: Vec<&str> = merged
            .extras
            .bookmarks
            .iter()
            .map(|item| item.name.as_str())
            .collect();
        assert_eq!(names, vec!["new", "project"]);
        assert_eq!(merged.updates.repository, kestrel_core::DEFAULT_GITHUB_REPO);
    }
}
