//! Persistent browser data for Phase 2: favorites, recents, and session restore
//! (items 2.13, 2.16, 2.17). Stored as versioned JSON files in the config dir
//! with atomic writes; SQLite arrives with per-folder view memory in Phase 3.

use kestrel_core::{AppPaths, KestrelError, LocationRef};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteItem {
    pub id: String,
    pub path: String,
    pub name: String,
    /// `folder` | `file`
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    pub path: String,
    pub name: String,
    /// `file` | `folder`
    pub kind: String,
    pub accessed_at_ms: i64,
    /// Computed when returned to the UI (not persisted): whether the path still exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exists: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntrySession {
    pub location: LocationRef,
    #[serde(default)]
    pub selection: Vec<String>,
    #[serde(default)]
    pub anchor_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabSession {
    pub location: LocationRef,
    pub title: String,
    #[serde(default)]
    pub history: Vec<HistoryEntrySession>,
    #[serde(default)]
    pub history_index: usize,
    #[serde(default)]
    pub active_view: Option<String>,
    /// Phase 14.01: pane assignment (`primary` or `secondary`).
    #[serde(default)]
    pub pane: Option<String>,
    /// Phase 14.08: pinned tabs cannot be closed until unpinned.
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitSession {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub orientation: String,
    #[serde(default)]
    pub ratio: u32,
    #[serde(default)]
    pub linked_navigation: bool,
    #[serde(default)]
    pub active_pane: String,
    #[serde(default)]
    pub secondary_active_index: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSession {
    #[serde(default)]
    pub tabs: Vec<TabSession>,
    #[serde(default)]
    pub active_tab_index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<SplitSession>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedSession {
    #[serde(default)]
    windows: HashMap<String, WindowSession>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedFavorites {
    #[serde(default)]
    items: Vec<FavoriteItem>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedRecents {
    #[serde(default)]
    items: Vec<RecentItem>,
}

const MAX_FAVORITES: usize = 100;
const MAX_RECENTS: usize = 80;
const MAX_WINDOWS: usize = 12;
const MAX_TABS_PER_WINDOW: usize = 100;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), KestrelError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| KestrelError::from_io(&e, Some(parent)))?;
    }
    let json = serde_json::to_string_pretty(value).map_err(|e| {
        KestrelError::internal("Failed to serialize data.").with_detail(e.to_string())
    })?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut file = fs::File::create(&tmp).map_err(|e| KestrelError::from_io(&e, Some(&tmp)))?;
        file.write_all(json.as_bytes())
            .map_err(|e| KestrelError::from_io(&e, Some(&tmp)))?;
        file.sync_all()
            .map_err(|e| KestrelError::from_io(&e, Some(&tmp)))?;
    }
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(KestrelError::from_io(&e, Some(path)));
    }
    Ok(())
}

fn read_json_or_default<T: Default + for<'de> Deserialize<'de>>(path: &Path) -> T {
    match fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<T>(&text) {
            Ok(value) => value,
            Err(error) => {
                tracing::warn!(%error, file = %path.display(), "browser data file is corrupt; using defaults");
                T::default()
            }
        },
        Err(_) => T::default(),
    }
}

pub struct BrowserDataStore {
    favorites_path: PathBuf,
    recents_path: PathBuf,
    session_path: PathBuf,
    favorites: RwLock<Vec<FavoriteItem>>,
    recents: RwLock<Vec<RecentItem>>,
    session: RwLock<HashMap<String, WindowSession>>,
    suppressed: Mutex<HashSet<String>>,
}

impl BrowserDataStore {
    pub fn load(paths: &AppPaths) -> Self {
        let favorites_path = paths.config_dir.join("favorites.json");
        let recents_path = paths.config_dir.join("recents.json");
        let session_path = paths.config_dir.join("session.json");
        let favorites = read_json_or_default::<SavedFavorites>(&favorites_path).items;
        let recents = read_json_or_default::<SavedRecents>(&recents_path).items;
        let session = read_json_or_default::<SavedSession>(&session_path).windows;
        Self {
            favorites_path,
            recents_path,
            session_path,
            favorites: RwLock::new(favorites),
            recents: RwLock::new(recents),
            session: RwLock::new(session),
            suppressed: Mutex::new(HashSet::new()),
        }
    }

    // ---- Favorites -------------------------------------------------------

    pub fn favorites(&self) -> Vec<FavoriteItem> {
        self.favorites.read().clone()
    }

    pub fn set_favorites(
        &self,
        mut items: Vec<FavoriteItem>,
    ) -> Result<Vec<FavoriteItem>, KestrelError> {
        let mut seen = HashSet::new();
        items.retain(|item| {
            !item.path.trim().is_empty() && !item.kind.is_empty() && seen.insert(item.id.clone())
        });
        if items.len() > MAX_FAVORITES {
            items.truncate(MAX_FAVORITES);
        }
        atomic_write_json(
            &self.favorites_path,
            &SavedFavorites {
                items: items.clone(),
            },
        )?;
        *self.favorites.write() = items.clone();
        Ok(items)
    }

    // ---- Recents ---------------------------------------------------------

    pub fn recents(&self) -> Vec<RecentItem> {
        self.recents.read().clone()
    }

    pub fn add_recent(
        &self,
        kind: &str,
        path: &str,
        name: &str,
    ) -> Result<Vec<RecentItem>, KestrelError> {
        let kind = match kind {
            "folder" => "folder",
            _ => "file",
        };
        if path.trim().is_empty() {
            return Err(KestrelError::invalid_input("Recent path is empty."));
        }
        let mut items = self.recents.write();
        items.retain(|item| item.path != path);
        items.insert(
            0,
            RecentItem {
                path: path.to_string(),
                name: name.to_string(),
                kind: kind.to_string(),
                accessed_at_ms: now_ms(),
                exists: None,
            },
        );
        if items.len() > MAX_RECENTS {
            items.truncate(MAX_RECENTS);
        }
        let snapshot = items.clone();
        drop(items);
        atomic_write_json(
            &self.recents_path,
            &SavedRecents {
                items: snapshot.clone(),
            },
        )?;
        Ok(snapshot)
    }

    pub fn remove_recent(&self, path: &str) -> Result<Vec<RecentItem>, KestrelError> {
        let mut items = self.recents.write();
        items.retain(|item| item.path != path);
        let snapshot = items.clone();
        drop(items);
        atomic_write_json(
            &self.recents_path,
            &SavedRecents {
                items: snapshot.clone(),
            },
        )?;
        Ok(snapshot)
    }

    pub fn clear_recents(&self) -> Result<(), KestrelError> {
        self.recents.write().clear();
        atomic_write_json(&self.recents_path, &SavedRecents { items: Vec::new() })
    }

    // ---- Session ---------------------------------------------------------

    pub fn session_for(&self, label: &str) -> Option<WindowSession> {
        self.session.read().get(label).cloned()
    }

    pub fn session_labels(&self) -> Vec<String> {
        let mut labels: Vec<String> = self.session.read().keys().cloned().collect();
        labels.sort();
        labels
    }

    pub fn save_session(&self, label: &str, session: WindowSession) -> Result<(), KestrelError> {
        if self.suppressed.lock().contains(label) {
            return Ok(());
        }
        if session.tabs.len() > MAX_TABS_PER_WINDOW {
            return Err(KestrelError::invalid_input(
                "Too many tabs in window session.",
            ));
        }
        let mut map = self.session.write();
        if !map.contains_key(label) && map.len() >= MAX_WINDOWS {
            return Err(KestrelError::invalid_input("Too many windows in session."));
        }
        map.insert(label.to_string(), session);
        let snapshot = SavedSession {
            windows: map.clone(),
        };
        drop(map);
        atomic_write_json(&self.session_path, &snapshot)
    }

    pub fn remove_session(&self, label: &str) {
        self.suppressed.lock().remove(label);
        let mut map = self.session.write();
        if map.remove(label).is_some() {
            let snapshot = SavedSession {
                windows: map.clone(),
            };
            drop(map);
            if let Err(error) = atomic_write_json(&self.session_path, &snapshot) {
                tracing::warn!(%error, "failed to persist session after window removal");
            }
        }
    }

    /// Merges every other saved window's tabs into `keep_label`, removes the
    /// other windows from the session and suppresses their late saves.
    pub fn merge_all_windows(&self, keep_label: &str) -> WindowSession {
        let mut map = self.session.write();
        let keep = map.get(keep_label).cloned().unwrap_or_default();
        let keep_tab_count = keep.tabs.len();
        let active_tab_index = keep.active_tab_index.min(keep_tab_count.saturating_sub(1));
        let mut merged = keep;
        let mut other_labels: Vec<String> = map
            .keys()
            .filter(|label| label.as_str() != keep_label)
            .cloned()
            .collect();
        other_labels.sort();
        for label in &other_labels {
            if let Some(other) = map.remove(label) {
                merged.tabs.extend(other.tabs);
            }
        }
        merged.active_tab_index = active_tab_index;
        if merged.tabs.len() > MAX_TABS_PER_WINDOW {
            merged.tabs.truncate(MAX_TABS_PER_WINDOW);
        }
        for label in &other_labels {
            self.suppressed.lock().insert(label.clone());
        }
        map.insert(keep_label.to_string(), merged.clone());
        let snapshot = SavedSession {
            windows: map.clone(),
        };
        drop(map);
        if let Err(error) = atomic_write_json(&self.session_path, &snapshot) {
            tracing::warn!(%error, "failed to persist merged session");
        }
        merged
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::ProviderKind;

    fn test_paths(root: &Path) -> AppPaths {
        AppPaths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            cache_dir: root.join("cache"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    fn favorite(id: &str, path: &str) -> FavoriteItem {
        FavoriteItem {
            id: id.into(),
            path: path.into(),
            name: id.into(),
            kind: "folder".into(),
        }
    }

    fn session_with_tabs(locations: &[&str], active: usize) -> WindowSession {
        WindowSession {
            tabs: locations
                .iter()
                .map(|path| TabSession {
                    location: LocationRef::local(*path),
                    title: (*path).to_string(),
                    history: vec![HistoryEntrySession {
                        location: LocationRef::local(*path),
                        selection: Vec::new(),
                        anchor_id: None,
                    }],
                    history_index: 0,
                    active_view: Some("details".into()),
                    pane: None,
                    pinned: false,
                })
                .collect(),
            active_tab_index: active,
            split: None,
        }
    }

    #[test]
    fn favorites_round_trip_dedupe_and_reload() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = BrowserDataStore::load(&paths);
        assert!(store.favorites().is_empty());
        let saved = store
            .set_favorites(vec![
                favorite("docs", "/home/rajat/Documents"),
                favorite("docs", "/home/rajat/Documents"),
                favorite("desk", "/home/rajat/Desktop"),
            ])
            .unwrap();
        assert_eq!(saved.len(), 2);
        let reloaded = BrowserDataStore::load(&paths);
        assert_eq!(reloaded.favorites(), saved);
    }

    #[test]
    fn recents_move_to_front_dedupe_remove_and_clear() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = BrowserDataStore::load(&paths);
        store.add_recent("folder", "/a", "a").unwrap();
        store.add_recent("file", "/b.txt", "b.txt").unwrap();
        let after = store.add_recent("folder", "/a", "a").unwrap();
        assert_eq!(after.len(), 2);
        assert_eq!(after[0].path, "/a");
        assert_eq!(after[1].path, "/b.txt");
        let removed = store.remove_recent("/a").unwrap();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].path, "/b.txt");
        store.clear_recents().unwrap();
        assert!(store.recents().is_empty());
        let reloaded = BrowserDataStore::load(&paths);
        assert!(reloaded.recents().is_empty());
    }

    #[test]
    fn recents_are_capped() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = BrowserDataStore::load(&paths);
        for i in 0..(MAX_RECENTS + 15) {
            store
                .add_recent("file", &format!("/file-{i}.txt"), &format!("file-{i}.txt"))
                .unwrap();
        }
        assert_eq!(store.recents().len(), MAX_RECENTS);
        assert_eq!(
            store.recents()[0].path,
            format!("/file-{}.txt", MAX_RECENTS + 14)
        );
    }

    #[test]
    fn session_save_load_remove_and_reload() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = BrowserDataStore::load(&paths);
        let session = session_with_tabs(&["/home/rajat", "/home/rajat/Documents"], 1);
        store.save_session("main", session.clone()).unwrap();
        assert_eq!(store.session_for("main"), Some(session.clone()));
        assert_eq!(store.session_labels(), vec!["main".to_string()]);

        let reloaded = BrowserDataStore::load(&paths);
        assert_eq!(reloaded.session_for("main"), Some(session));
        reloaded.remove_session("main");
        assert!(reloaded.session_for("main").is_none());
        let again = BrowserDataStore::load(&paths);
        assert!(again.session_for("main").is_none());
    }

    #[test]
    fn merge_all_windows_combines_tabs_and_suppresses_late_saves() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let store = BrowserDataStore::load(&paths);
        store
            .save_session("main", session_with_tabs(&["/home/rajat"], 0))
            .unwrap();
        store
            .save_session("win-2", session_with_tabs(&["/tmp", "/etc"], 1))
            .unwrap();
        let merged = store.merge_all_windows("main");
        let locations: Vec<&str> = merged
            .tabs
            .iter()
            .map(|tab| tab.location.path.as_str())
            .collect();
        assert_eq!(locations, vec!["/home/rajat", "/tmp", "/etc"]);
        assert_eq!(merged.active_tab_index, 0);
        assert!(store.session_for("win-2").is_none());
        assert_eq!(store.session_for("main"), Some(merged));
        // A late save from a merged-away window is ignored.
        store
            .save_session("win-2", session_with_tabs(&["/stale"], 0))
            .unwrap();
        assert!(store.session_for("win-2").is_none());
        // And the suppression does not leak to a future window reused label.
        store.remove_session("win-2");
        store
            .save_session("win-2", session_with_tabs(&["/fresh"], 0))
            .unwrap();
        assert!(store.session_for("win-2").is_some());
    }

    #[test]
    fn corrupt_data_files_fall_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        fs::create_dir_all(&paths.config_dir).unwrap();
        fs::write(paths.config_dir.join("favorites.json"), "{not json").unwrap();
        fs::write(paths.config_dir.join("session.json"), "[]").unwrap();
        let store = BrowserDataStore::load(&paths);
        assert!(store.favorites().is_empty());
        assert!(store.session_labels().is_empty());
        // New writes recover cleanly.
        store.set_favorites(vec![favorite("x", "/x")]).unwrap();
        assert_eq!(store.favorites().len(), 1);
    }

    #[test]
    fn history_entry_selection_survives_json_round_trip() {
        let entry = HistoryEntrySession {
            location: LocationRef::new(ProviderKind::Local, "/a", "/a"),
            selection: vec!["/a/file1.txt".into()],
            anchor_id: Some("/a/file1.txt".into()),
        };
        let json = serde_json::to_string(&entry).unwrap();
        let back: HistoryEntrySession = serde_json::from_str(&json).unwrap();
        assert_eq!(entry, back);
    }
}
