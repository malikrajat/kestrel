//! Phase 8 search/index service for the desktop shell: background crawler,
//! watcher-driven incremental updates, indexed + live search execution,
//! Smart Folders, recent searches and the Gallery hub data model.

use crate::content_store::{
    identity_for_path, path_key as content_path_key, ContentStore, MetadataCacheEntry,
};
use crate::settings_store::SettingsStore;
use kestrel_core::{standard_locations, AppPaths, KestrelError, Settings};
use kestrel_metadata::{extract_file, ExtractedMetadata};
use kestrel_search::{
    crawl_and_index, extract_content, parse_query, path_key, search_live, sort_result_items,
    CrawlCallbacks, CrawlEnrichment, CrawlOptions, DefaultOp, EvalContext, GallerySource,
    IndexedFile, LiveEnrichment, LiveSearchCallbacks, LiveSearchOptions, QueryError,
    SavedSearchInput, ScopeRoot, SearchIndex, SearchResultItem, SmartFolder,
    SmartFolderImportResult, SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX,
};
use parking_lot::{Condvar, Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexProgressEvent {
    pub location: String,
    pub phase: String,
    pub scanned: u64,
    pub indexed: u64,
    pub current_path: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchProgressEvent {
    pub request_id: String,
    pub scanned: u64,
    pub matched: u64,
    pub current_path: String,
    pub phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatusResponse {
    pub db_bytes: u64,
    pub schema_version: u32,
    pub file_count: u64,
    pub content_count: u64,
    pub folder_count: u64,
    pub locations: Vec<kestrel_search::LocationInfo>,
    pub paused: bool,
    pub indexing: bool,
    pub last_indexed_ms: Option<i64>,
    pub corruption_recovered: bool,
    pub fts_available: bool,
    pub progress: Option<IndexProgressEvent>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub request_id: String,
    pub query: String,
    #[serde(default)]
    pub scope_roots: Vec<ScopeRoot>,
    #[serde(default)]
    pub all_indexed: bool,
    #[serde(default)]
    pub match_mode: Option<String>,
    #[serde(default)]
    pub include_hidden: Option<bool>,
    #[serde(default)]
    pub include_system: Option<bool>,
    #[serde(default)]
    pub sort_key: Option<String>,
    #[serde(default)]
    pub sort_dir: Option<String>,
    #[serde(default)]
    pub expand_subfolders: Option<bool>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub items: Vec<SearchResultItem>,
    pub total: usize,
    pub scanned: u64,
    pub took_ms: f64,
    /// `indexed` | `live` | `mixed`
    pub source: String,
    pub cancelled: bool,
    pub truncated: bool,
    pub highlight_terms: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryRequest {
    #[serde(default)]
    pub sources: Option<Vec<String>>,
    #[serde(default)]
    pub recent_only: Option<bool>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryResponse {
    pub sources: Vec<GallerySource>,
    pub items: Vec<SearchResultItem>,
    pub total: usize,
    pub took_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearchTransferResult {
    pub path: String,
    pub count: usize,
}

#[derive(Debug, Clone)]
struct WorkerCommand {
    roots: Option<Vec<String>>,
    rebuild: bool,
}

fn merge_command(a: &mut WorkerCommand, b: WorkerCommand) {
    if b.rebuild {
        a.rebuild = true;
        a.roots = None;
    } else if b.roots.is_none() {
        a.roots = None;
    } else if let Some(existing) = &mut a.roots {
        for root in b.roots.unwrap_or_default() {
            if !existing
                .iter()
                .any(|item| path_key(item) == path_key(&root))
            {
                existing.push(root);
            }
        }
    }
}

struct IndexWatcher {
    stop: Arc<AtomicBool>,
    _watcher: notify::RecommendedWatcher,
    join: Option<std::thread::JoinHandle<()>>,
}

impl Drop for IndexWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

pub struct SearchService {
    pub index: Arc<SearchIndex>,
    store: Arc<SettingsStore>,
    content: Arc<ContentStore>,
    paths: AppPaths,
    app: RwLock<Option<AppHandle>>,
    /// Runtime pause (item 8.11 "pause/resume indexing").
    paused: AtomicBool,
    indexing: AtomicBool,
    progress: Mutex<Option<IndexProgressEvent>>,
    cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    crawl_cancel: Mutex<Option<Arc<AtomicBool>>>,
    worker_tx: Mutex<Option<Sender<WorkerCommand>>>,
    worker_started: AtomicBool,
    watchers: Mutex<Option<IndexWatcher>>,
    last_settings: Mutex<Option<SearchSettingsSnapshot>>,
    periodic_started: AtomicBool,
    shutdown: AtomicBool,
    reconcile_lock: Mutex<()>,
    reconcile_cv: Condvar,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SearchSettingsSnapshot {
    indexed_locations: Vec<String>,
    content_indexing: bool,
    exclusion_patterns: Vec<String>,
    index_locations_enabled: bool,
    battery_aware: bool,
}

impl SearchSettingsSnapshot {
    fn from_settings(settings: &Settings) -> Self {
        Self {
            indexed_locations: settings.search.indexed_locations.clone(),
            content_indexing: settings.search.content_indexing,
            exclusion_patterns: settings.search.exclusion_patterns.clone(),
            index_locations_enabled: settings.search.index_locations_enabled,
            battery_aware: settings.search.battery_aware,
        }
    }
}

impl SearchService {
    pub fn new(
        paths: AppPaths,
        store: Arc<SettingsStore>,
        content: Arc<ContentStore>,
    ) -> Arc<Self> {
        let _ = paths.ensure_dirs();
        let index_path = paths.data_dir.join("index.db");
        let index = Arc::new(SearchIndex::open(&index_path));
        let service = Arc::new(Self {
            index,
            store,
            content,
            paths,
            app: RwLock::new(None),
            paused: AtomicBool::new(false),
            indexing: AtomicBool::new(false),
            progress: Mutex::new(None),
            cancel_flags: Mutex::new(HashMap::new()),
            crawl_cancel: Mutex::new(None),
            worker_tx: Mutex::new(None),
            worker_started: AtomicBool::new(false),
            watchers: Mutex::new(None),
            last_settings: Mutex::new(None),
            periodic_started: AtomicBool::new(false),
            shutdown: AtomicBool::new(false),
            reconcile_lock: Mutex::new(()),
            reconcile_cv: Condvar::new(),
        });
        if service.index.corruption_recovered() {
            tracing::warn!("search index database was corrupt and has been rebuilt");
        }
        let settings = service.store.get();
        // Initialize indexed locations once per index database. Indexing is
        // strictly opt-in: when the user has not added any location we do NOT
        // seed Home implicitly (doing so crawled the entire user profile in the
        // background even though onboarding's "Index my Home folder" is off
        // by default — found by the Phase 13.02 idle-CPU audit).
        if service.index.get_meta("locations_initialized").as_deref() != Some("1") {
            let configured: Vec<String> = settings
                .search
                .indexed_locations
                .iter()
                .map(|item| service.resolve_location_token(item))
                .filter(|item| !item.is_empty())
                .collect();
            for path in configured {
                if Path::new(&path).is_dir() {
                    let _ = service.index.ensure_location(&path);
                }
            }
            service.index.set_meta("locations_initialized", "1");
        } else if !settings.search.indexed_locations.is_empty() {
            service.sync_locations_to_index(&settings.search.indexed_locations);
        }
        // Default Gallery source: Pictures (only when no sources are configured).
        if service.index.gallery_sources().is_empty() {
            let pictures = standard_locations()
                .into_iter()
                .find(|location| location.id == "pictures")
                .map(|location| location.path)
                .or_else(|| home_dir().map(|home| join_path(&home, "Pictures")));
            if let Some(pictures) = pictures {
                service.index.ensure_gallery_default(&pictures);
            }
        }
        *service.last_settings.lock() = Some(SearchSettingsSnapshot::from_settings(&settings));
        service
    }

    fn resolve_location_token(&self, token: &str) -> String {
        if token.eq_ignore_ascii_case("home") {
            home_dir().unwrap_or_default()
        } else {
            token.to_string()
        }
    }

    fn sync_locations_to_index(&self, tokens: &[String]) {
        let desired: Vec<String> = tokens
            .iter()
            .map(|token| self.resolve_location_token(token))
            .filter(|path| !path.is_empty() && Path::new(path).is_dir())
            .collect();
        let desired_keys: HashSet<String> = desired.iter().map(|path| path_key(path)).collect();
        let current = self.index.locations();
        for location in &current {
            let key = path_key(&location.path);
            if !desired_keys.contains(&key) {
                let _ = self.index.remove_location(&location.path);
            }
        }
        for path in desired {
            if current
                .iter()
                .all(|location| path_key(&location.path) != path_key(&path))
            {
                let _ = self.index.ensure_location(&path);
            }
        }
    }

    fn mirror_locations_to_settings(&self) {
        let locations = self.index.location_paths(false);
        let mut settings = self.store.get();
        if settings.search.indexed_locations != locations {
            settings.search.indexed_locations = locations;
            if let Err(error) = self.store.update(settings) {
                tracing::warn!(%error, "could not mirror indexed locations to settings");
            }
        }
    }

    /// Starts the background worker, watchers and periodic reconcile scan.
    pub fn start(self: &Arc<Self>, app: AppHandle) {
        *self.app.write() = Some(app);
        self.handle_settings_changed();
        let settings = self.store.get();
        // A fresh install with no indexed locations must stay completely idle:
        // no worker, watcher or reconcile thread until a location is added.
        let has_enabled_locations = self
            .index
            .locations()
            .iter()
            .any(|location| location.enabled);
        if settings.search.index_locations_enabled && has_enabled_locations {
            self.install_watchers();
            self.request_reindex(None, false);
            // Only keep the periodic reconcile thread alive when indexing is
            // actually enabled (indexing is opt-in), so fresh installs stay
            // completely idle with no background thread wakeups.
            self.start_periodic_reconcile();
        }
    }

    /// Periodic storage maintenance for the search index (WAL truncation and
    /// SQLite query-planner statistics).
    pub fn run_maintenance(&self) {
        self.index.checkpoint();
    }

    /// Stops background indexing workers/watchers and signals the periodic
    /// reconcile thread to exit on application shutdown.
    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
        self.paused.store(true, Ordering::SeqCst);
        if let Some(flag) = self.crawl_cancel.lock().as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
        for flag in self.cancel_flags.lock().values() {
            flag.store(true, Ordering::SeqCst);
        }
        self.cancel_flags.lock().clear();
        self.stop_watchers();
        self.worker_tx.lock().take();
        self.reconcile_cv.notify_all();
    }

    fn ensure_worker(self: &Arc<Self>) {
        if self.worker_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let (tx, rx) = channel::<WorkerCommand>();
        *self.worker_tx.lock() = Some(tx);
        let service = Arc::clone(self);
        let spawn_result = std::thread::Builder::new()
            .name("kestrel-index".into())
            .spawn(move || worker_loop(service, rx));
        if let Err(error) = spawn_result {
            tracing::error!(%error, "could not spawn index worker thread");
            self.worker_started.store(false, Ordering::SeqCst);
        }
    }

    pub fn request_reindex(self: &Arc<Self>, roots: Option<Vec<String>>, rebuild: bool) {
        self.ensure_worker();
        let command = WorkerCommand { roots, rebuild };
        let tx = self.worker_tx.lock().clone();
        if let Some(tx) = tx {
            if tx.send(command).is_err() {
                tracing::warn!("index worker channel closed");
            }
        }
    }

    fn start_periodic_reconcile(self: &Arc<Self>) {
        if self.periodic_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let service = Arc::clone(self);
        let _ = std::thread::Builder::new()
            .name("kestrel-index-reconcile".into())
            .spawn(move || loop {
                let mut guard = service.reconcile_lock.lock();
                let _ = service
                    .reconcile_cv
                    .wait_for(&mut guard, Duration::from_secs(900));
                let stopped = service.shutdown.load(Ordering::SeqCst);
                drop(guard);
                if stopped {
                    break;
                }
                let settings = service.store.get();
                if settings.search.index_locations_enabled
                    && !service.paused.load(Ordering::SeqCst)
                    && !service.shutdown.load(Ordering::SeqCst)
                {
                    service.request_reindex(None, false);
                }
            });
    }

    fn emit(&self, event: &str, payload: &impl Serialize) {
        let app = self.app.read().clone();
        if let Some(app) = app {
            let _ = app.emit(event, payload);
        }
    }

    // ---- Settings / pause --------------------------------------------------

    pub fn set_paused(&self, paused: bool) {
        let was = self.paused.swap(paused, Ordering::SeqCst);
        if paused && !was {
            if let Some(flag) = self.crawl_cancel.lock().as_ref() {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if !paused && was {
            let worker_tx = self.worker_tx.lock().clone();
            if let Some(tx) = worker_tx {
                let _ = tx.send(WorkerCommand {
                    roots: None,
                    rebuild: false,
                });
            }
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn handle_settings_changed(self: &Arc<Self>) {
        let settings = self.store.get();
        let next = SearchSettingsSnapshot::from_settings(&settings);
        let previous = self.last_settings.lock().replace(next.clone());
        let Some(previous) = previous else {
            return;
        };
        if previous == next {
            return;
        }
        let locations_changed = previous.indexed_locations != next.indexed_locations;
        if locations_changed {
            self.sync_locations_to_index(&next.indexed_locations);
        }
        let content_changed = previous.content_indexing != next.content_indexing
            || previous.exclusion_patterns != next.exclusion_patterns;
        let enabled_changed = previous.index_locations_enabled != next.index_locations_enabled;
        if !next.index_locations_enabled {
            if let Some(flag) = self.crawl_cancel.lock().as_ref() {
                flag.store(true, Ordering::SeqCst);
            }
            self.stop_watchers();
            return;
        }
        if enabled_changed {
            self.install_watchers();
            if next.index_locations_enabled {
                self.start_periodic_reconcile();
            }
        }
        if enabled_changed || locations_changed || content_changed {
            if content_changed {
                self.request_reindex(None, true);
            } else {
                self.request_reindex(None, false);
            }
        }
    }

    // ---- Status / locations ------------------------------------------------

    pub fn status(&self) -> IndexStatusResponse {
        let settings = self.store.get();
        let paused = self.paused.load(Ordering::SeqCst) || !settings.search.index_locations_enabled;
        let (files, content, folders) = self.index.stats();
        let mut locations = self.index.locations();
        if paused {
            for location in &mut locations {
                if location.status == "indexed" || location.status == "never" {
                    location.status = "paused".to_string();
                }
            }
        } else if self.indexing.load(Ordering::SeqCst) {
            for location in &mut locations {
                if location.status == "indexed" || location.status == "never" {
                    location.status = "scanning".to_string();
                }
            }
        }
        IndexStatusResponse {
            db_bytes: self.index.db_size_bytes(),
            schema_version: kestrel_search::SCHEMA_VERSION,
            file_count: files,
            content_count: content,
            folder_count: folders,
            locations,
            paused,
            indexing: self.indexing.load(Ordering::SeqCst),
            last_indexed_ms: self.index.last_indexed_ms(),
            corruption_recovered: self.index.corruption_recovered(),
            fts_available: self.index.fts_available(),
            progress: self.progress.lock().clone(),
        }
    }

    pub fn add_location(self: &Arc<Self>, path: &str) -> Result<IndexStatusResponse, KestrelError> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(KestrelError::invalid_input("A folder path is required."));
        }
        let path_obj = Path::new(trimmed);
        if !path_obj.is_dir() {
            return Err(
                KestrelError::not_found("The folder does not exist.").with_location(trimmed)
            );
        }
        // Avoid duplicate entries via normalized key comparison.
        let key = path_key(trimmed);
        if self
            .index
            .locations()
            .iter()
            .any(|location| path_key(&location.path) == key)
        {
            return Err(KestrelError::invalid_input(
                "That folder is already indexed.",
            ));
        }
        self.index.ensure_location(trimmed)?;
        self.mirror_locations_to_settings();
        if self.store.get().search.index_locations_enabled && !self.is_paused() {
            self.install_watchers();
            self.request_reindex(Some(vec![trimmed.to_string()]), false);
        }
        Ok(self.status())
    }

    pub fn remove_location(
        self: &Arc<Self>,
        path: &str,
    ) -> Result<IndexStatusResponse, KestrelError> {
        self.index.remove_location(path)?;
        self.mirror_locations_to_settings();
        self.install_watchers();
        self.emit(
            "index-updated",
            &serde_json::json!({ "kind": "removed", "at": now_ms() }),
        );
        Ok(self.status())
    }

    pub fn set_location_enabled(
        self: &Arc<Self>,
        path: &str,
        enabled: bool,
    ) -> Result<IndexStatusResponse, KestrelError> {
        self.index.set_location_enabled(path, enabled)?;
        if enabled && self.store.get().search.index_locations_enabled && !self.is_paused() {
            self.request_reindex(Some(vec![path.to_string()]), false);
        }
        Ok(self.status())
    }

    pub fn rebuild(self: &Arc<Self>) -> IndexStatusResponse {
        self.request_reindex(None, true);
        self.status()
    }

    pub fn clear(self: &Arc<Self>) -> Result<IndexStatusResponse, KestrelError> {
        if let Some(flag) = self.crawl_cancel.lock().as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
        self.index.clear_index()?;
        self.progress.lock().take();
        self.emit(
            "index-updated",
            &serde_json::json!({ "kind": "cleared", "at": now_ms() }),
        );
        Ok(self.status())
    }

    // ---- Watchers ----------------------------------------------------------

    fn stop_watchers(&self) {
        let old = self.watchers.lock().take();
        drop(old);
    }

    fn install_watchers(self: &Arc<Self>) {
        self.stop_watchers();
        let settings = self.store.get();
        if !settings.search.index_locations_enabled {
            return;
        }
        let roots: Vec<PathBuf> = self
            .index
            .locations()
            .into_iter()
            .filter(|location| location.enabled && location.exists)
            .map(|location| PathBuf::from(location.path))
            .collect();
        if roots.is_empty() {
            return;
        }
        let (tx, rx) = channel::<notify::Result<notify::Event>>();
        let mut watcher = match notify::recommended_watcher(move |event| {
            let _ = tx.send(event);
        }) {
            Ok(watcher) => watcher,
            Err(error) => {
                tracing::warn!(%error, "could not create index watcher");
                return;
            }
        };
        use notify::Watcher;
        let mut watched_any = false;
        for root in &roots {
            match watcher.watch(root, notify::RecursiveMode::Recursive) {
                Ok(()) => watched_any = true,
                Err(error) => {
                    tracing::warn!(%error, path = %root.display(), "could not watch indexed root")
                }
            }
        }
        if !watched_any {
            return;
        }
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let service = Arc::clone(self);
        let join = std::thread::Builder::new()
            .name("kestrel-index-events".into())
            .spawn(move || {
                while !stop_thread.load(Ordering::SeqCst) {
                    let first = match rx.recv_timeout(Duration::from_millis(120)) {
                        Ok(Ok(event)) => event,
                        Ok(Err(_)) => {
                            // Watcher overflow/error: schedule a reconcile scan.
                            if !service.is_paused() {
                                service.request_reindex(None, false);
                            }
                            continue;
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    };
                    let mut paths: HashSet<String> = first
                        .paths
                        .iter()
                        .map(|path| path.to_string_lossy().to_string())
                        .collect();
                    let deadline = std::time::Instant::now() + Duration::from_millis(350);
                    while let Some(remaining) =
                        deadline.checked_duration_since(std::time::Instant::now())
                    {
                        if remaining.is_zero() {
                            break;
                        }
                        match rx.recv_timeout(remaining) {
                            Ok(Ok(event)) => {
                                for path in event.paths {
                                    paths.insert(path.to_string_lossy().to_string());
                                }
                            }
                            Ok(Err(_)) => {
                                if !service.is_paused() {
                                    service.request_reindex(None, false);
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    if stop_thread.load(Ordering::SeqCst) {
                        break;
                    }
                    service.apply_fs_events(&paths);
                }
            });
        let join = match join {
            Ok(join) => join,
            Err(error) => {
                tracing::warn!(%error, "could not spawn index event thread");
                return;
            }
        };
        *self.watchers.lock() = Some(IndexWatcher {
            stop,
            _watcher: watcher,
            join: Some(join),
        });
    }

    fn apply_fs_events(self: &Arc<Self>, paths: &HashSet<String>) {
        if paths.is_empty() || self.is_paused() || !self.store.get().search.index_locations_enabled
        {
            return;
        }
        if self.indexing.load(Ordering::SeqCst) {
            self.request_reindex(None, false);
            return;
        }
        let settings = self.store.get();
        let locations = self.index.locations();
        let snapshot = Arc::new(self.content.search_snapshot());
        let mut changed_paths: Vec<String> = Vec::new();
        for raw in paths {
            let path = Path::new(raw);
            let Some(location) = location_for_path(&locations, raw) else {
                continue;
            };
            if path.exists() {
                if path.is_dir() {
                    let pending_metadata = Arc::new(Mutex::new(Vec::new()));
                    let enrich = make_crawl_enrich(
                        Arc::clone(&self.content),
                        Arc::clone(&snapshot),
                        Some(Arc::clone(&pending_metadata)),
                    );
                    let no_progress = |_progress: kestrel_search::CrawlProgress| {};
                    let no_cancel = || false;
                    let callbacks = CrawlCallbacks {
                        enrich: &enrich,
                        on_progress: &no_progress,
                        should_cancel: &no_cancel,
                    };
                    let options = crawl_options(
                        path.to_path_buf(),
                        location.path.clone(),
                        &settings,
                        Some(&self.paths),
                    );
                    let outcome = crawl_and_index(&self.index, &options, &callbacks);
                    flush_pending_metadata(&self.content, &pending_metadata);
                    if outcome.indexed > 0 {
                        changed_paths.push(raw.clone());
                    }
                } else if path.is_file() {
                    if let Some(indexed) = index_single_file(
                        path,
                        &location.path,
                        &settings,
                        &self.content,
                        snapshot.as_ref(),
                        false,
                    ) {
                        if self.index.upsert_file(&indexed).is_ok() {
                            changed_paths.push(raw.clone());
                        }
                    }
                }
            } else {
                // Deleted/renamed-away path: remove rows at or below it.
                if !changed_paths
                    .iter()
                    .any(|item| path_key(item) == path_key(raw))
                {
                    changed_paths.push(raw.clone());
                }
                let _ = self.index.remove_tree(raw);
            }
        }
        if !changed_paths.is_empty() {
            self.emit(
                "index-updated",
                &serde_json::json!({ "kind": "changed", "paths": changed_paths, "at": now_ms() }),
            );
        }
    }

    // ---- Search ------------------------------------------------------------

    pub fn cancel_search(&self, request_id: &str) -> bool {
        let flags = self.cancel_flags.lock();
        if let Some(flag) = flags.get(request_id) {
            flag.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub fn search(&self, request: &SearchRequest) -> Result<SearchResponse, KestrelError> {
        let request_id = request.request_id.trim().to_string();
        if request_id.is_empty() {
            return Err(KestrelError::invalid_input("Request id is empty."));
        }
        let started = std::time::Instant::now();
        let match_mode = request.match_mode.as_deref().unwrap_or("all");
        let default_op = if match_mode == "any" {
            DefaultOp::Or
        } else {
            DefaultOp::And
        };
        let expr = parse_query(&request.query, default_op).map_err(query_error)?;
        let settings = self.store.get();
        let include_hidden = request.include_hidden.unwrap_or(false);
        let include_system = request.include_system.unwrap_or(false);
        let sort_key = request.sort_key.as_deref().unwrap_or("name");
        let sort_dir = request.sort_dir.as_deref().unwrap_or("asc");
        let limit = request
            .limit
            .unwrap_or(SEARCH_LIMIT_DEFAULT)
            .clamp(1, SEARCH_LIMIT_MAX);
        let offset = request.offset.unwrap_or(0);
        let highlight_terms = expr
            .as_ref()
            .map(kestrel_search::collect_highlight_terms)
            .unwrap_or_default();
        if expr.is_none() {
            return Ok(SearchResponse {
                items: Vec::new(),
                total: 0,
                scanned: 0,
                took_ms: started.elapsed().as_secs_f64() * 1000.0,
                source: "indexed".into(),
                cancelled: false,
                truncated: false,
                highlight_terms,
                warnings: Vec::new(),
            });
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.cancel_flags
            .lock()
            .insert(request_id.clone(), Arc::clone(&cancel));
        let result = self.execute_search(
            request,
            &request_id,
            expr.as_ref(),
            &settings,
            include_hidden,
            include_system,
            sort_key,
            sort_dir,
            limit,
            offset,
            &cancel,
            &highlight_terms,
        );
        self.cancel_flags.lock().remove(&request_id);
        let mut response = result?;
        response.took_ms = started.elapsed().as_secs_f64() * 1000.0;
        Ok(response)
    }

    #[allow(clippy::too_many_arguments)]
    fn execute_search(
        &self,
        request: &SearchRequest,
        request_id: &str,
        expr: Option<&kestrel_search::Expr>,
        settings: &Settings,
        include_hidden: bool,
        include_system: bool,
        sort_key: &str,
        sort_dir: &str,
        limit: usize,
        offset: usize,
        cancel: &Arc<AtomicBool>,
        highlight_terms: &[String],
    ) -> Result<SearchResponse, KestrelError> {
        let ctx = EvalContext::now();
        let locations = self.index.locations_lite();
        let mut indexed_roots: Vec<ScopeRoot> = Vec::new();
        let mut live_roots: Vec<ScopeRoot> = Vec::new();
        let mut all_indexed = request.all_indexed;
        if !all_indexed {
            let expand = request.expand_subfolders.unwrap_or(true);
            for root in &request.scope_roots {
                let mut root = root.clone();
                if !expand {
                    root.recursive = false;
                }
                if is_covered_by_index(&locations, &root.path) {
                    indexed_roots.push(root);
                } else {
                    live_roots.push(root);
                }
            }
            if request.scope_roots.is_empty() {
                all_indexed = true;
            }
        }
        let mut warnings: Vec<String> = Vec::new();
        let mut items: Vec<SearchResultItem> = Vec::new();
        let mut total = 0usize;
        let mut indexed_scanned = 0u64;
        let mut scanned = 0u64;
        let mut cancelled = false;
        let mut source_parts: Vec<&str> = Vec::new();
        let mut truncated = false;

        if all_indexed
            && locations
                .iter()
                .all(|location| !location.enabled || !location.exists)
        {
            warnings.push(
                "No indexed locations are available; add a folder in Settings → Search.".into(),
            );
        }
        if all_indexed || !indexed_roots.is_empty() {
            source_parts.push("indexed");
            let indexed_limit = if live_roots.is_empty() {
                limit
            } else {
                limit.max(5000)
            };
            let indexed_offset = if live_roots.is_empty() { offset } else { 0 };
            match self.index.search(
                expr,
                &indexed_roots,
                all_indexed,
                include_hidden,
                include_system,
                sort_key,
                sort_dir,
                indexed_limit,
                indexed_offset,
                &ctx,
            ) {
                Ok((found, found_total)) => {
                    // Offline/disabled roots keep their metadata in the index but
                    // are hidden from active search results until they reconnect.
                    let online_roots: Vec<(String, String)> = locations
                        .iter()
                        .filter(|location| location.enabled && location.exists)
                        .map(|location| {
                            let key = path_key(&location.path);
                            let prefix = if key.ends_with('/') {
                                key.clone()
                            } else {
                                format!("{key}/")
                            };
                            (key, prefix)
                        })
                        .collect();
                    let belongs_to_online = |path: &str| {
                        if locations.is_empty() {
                            return true;
                        }
                        let key = path_key(path);
                        online_roots
                            .iter()
                            .any(|(root, prefix)| key == *root || key.starts_with(prefix.as_str()))
                    };
                    let before = found.len();
                    let visible: Vec<SearchResultItem> = found
                        .into_iter()
                        .filter(|item| belongs_to_online(&item.path))
                        .collect();
                    let hidden_count = before.saturating_sub(visible.len());
                    indexed_scanned += found_total as u64;
                    total += found_total.saturating_sub(hidden_count);
                    truncated = truncated || (found_total > visible.len() && live_roots.is_empty());
                    items.extend(visible);
                }
                Err(error) => warnings.push(error.to_string()),
            }
        }
        if !live_roots.is_empty() {
            source_parts.push("live");
            let snapshot = Arc::new(self.content.search_snapshot());
            let app = self.app.read().clone();
            let request_id_owned = request_id.to_string();
            let cancel_flag = Arc::clone(cancel);
            let paused =
                self.paused.load(Ordering::SeqCst) || !settings.search.index_locations_enabled;
            let should_cancel = move || cancel_flag.load(Ordering::SeqCst) || paused;
            let enrich_snapshot = Arc::clone(&snapshot);
            let enrich = move |path: &Path| -> LiveEnrichment {
                let key = content_path_key(&path.to_string_lossy());
                let (tags, comment) = enrich_snapshot
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| (Vec::new(), String::new()));
                LiveEnrichment {
                    identity_key: String::new(),
                    tags,
                    comment,
                    mime: None,
                    kind_label: None,
                    metadata_json: "{}".into(),
                    hidden: None,
                    system: false,
                    taken_ms: None,
                }
            };
            let app_for_progress = app.clone();
            let request_id_for_progress = request_id_owned.clone();
            let on_progress = move |progress: kestrel_search::LiveSearchProgress| {
                if let Some(app) = &app_for_progress {
                    let _ = app.emit(
                        "search-progress",
                        &SearchProgressEvent {
                            request_id: request_id_for_progress.clone(),
                            scanned: progress.scanned,
                            matched: progress.matched,
                            current_path: progress.current_path,
                            phase: "scanning".into(),
                        },
                    );
                }
            };
            let no_batch = |_batch: &[SearchResultItem]| {};
            let callbacks = LiveSearchCallbacks {
                enrich: &enrich,
                on_progress: &on_progress,
                should_cancel: &should_cancel,
                on_batch: &no_batch,
            };
            let mut exclusions = settings.search.exclusion_patterns.clone();
            for dir in [
                &self.paths.config_dir,
                &self.paths.data_dir,
                &self.paths.cache_dir,
                &self.paths.log_dir,
            ] {
                exclusions.push(dir.to_string_lossy().to_string());
            }
            let live_options = LiveSearchOptions {
                roots: live_roots.clone(),
                exclusions,
                include_hidden,
                include_system,
                limit: if indexed_roots.is_empty() && !all_indexed {
                    limit + offset
                } else {
                    5000
                },
                sort_key: sort_key.to_string(),
                sort_dir: sort_dir.to_string(),
                content_enabled: settings.search.content_indexing,
            };
            let outcome = search_live(expr, &live_options, &ctx, &callbacks);
            scanned += outcome.scanned;
            cancelled = outcome.cancelled;
            total += outcome.matched as usize;
            if outcome.matched as usize > outcome.items.len() {
                truncated = true;
            }
            items.extend(outcome.items);
        }
        if all_indexed || !indexed_roots.is_empty() {
            // Scanned approximation: report matched indexed rows instead of
            // running an extra full-index COUNT(*) on every search.
            scanned += indexed_scanned;
        }
        if !live_roots.is_empty() && !indexed_roots.is_empty() {
            // Mixed: dedupe and sort the combined set.
            let mut seen: HashSet<String> = HashSet::new();
            items.retain(|item| seen.insert(path_key(&item.path)));
            sort_result_items(&mut items, sort_key, sort_dir);
            total = items.len();
            items = items.into_iter().skip(offset).take(limit).collect();
        }
        let source = match source_parts.as_slice() {
            ["indexed", "live"] | ["live", "indexed"] => "mixed",
            ["live"] => "live",
            _ => "indexed",
        };
        Ok(SearchResponse {
            items,
            total,
            scanned,
            took_ms: 0.0,
            source: source.to_string(),
            cancelled,
            truncated,
            highlight_terms: highlight_terms.to_vec(),
            warnings,
        })
    }

    // ---- Smart Folders / recent searches -----------------------------------

    pub fn list_smart_folders(&self) -> Vec<SmartFolder> {
        self.index.list_smart_folders()
    }

    pub fn save_smart_folder(&self, input: &SavedSearchInput) -> Result<SmartFolder, KestrelError> {
        self.index.save_smart_folder(input)
    }

    pub fn delete_smart_folder(&self, id: &str) -> Result<bool, KestrelError> {
        self.index.delete_smart_folder(id)
    }

    pub fn duplicate_smart_folder(&self, id: &str) -> Result<SmartFolder, KestrelError> {
        self.index.duplicate_smart_folder(id)
    }

    pub fn reorder_smart_folders(&self, ids: &[String]) -> Result<Vec<SmartFolder>, KestrelError> {
        self.index.reorder_smart_folders(ids)
    }

    pub fn export_smart_folders(
        &self,
        path: Option<&str>,
    ) -> Result<SavedSearchTransferResult, KestrelError> {
        let target = path
            .map(PathBuf::from)
            .unwrap_or_else(|| self.paths.config_dir.join("saved-searches.json"));
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = self.index.export_smart_folders_json();
        std::fs::write(&target, json)
            .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
        Ok(SavedSearchTransferResult {
            path: target.to_string_lossy().to_string(),
            count: self.index.list_smart_folders().len(),
        })
    }

    pub fn import_smart_folders(
        &self,
        path: Option<&str>,
    ) -> Result<SmartFolderImportResult, KestrelError> {
        let target = path
            .map(PathBuf::from)
            .unwrap_or_else(|| self.paths.config_dir.join("saved-searches.json"));
        let json = std::fs::read_to_string(&target)
            .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
        self.index.import_smart_folders_json(&json)
    }

    pub fn list_recent_searches(&self) -> Vec<kestrel_search::RecentSearch> {
        self.index.list_recent_searches(20)
    }

    pub fn record_recent_search(&self, query: &str) {
        if !self.store.get().search.keep_recent_searches {
            return;
        }
        self.index.record_recent_search(query, 20);
    }

    pub fn remove_recent_search(&self, query: &str) {
        self.index.remove_recent_search(query);
    }

    pub fn clear_recent_searches(&self) {
        self.index.clear_recent_searches();
    }

    // ---- Sync content annotations ------------------------------------------

    /// Refreshes index tag/comment snapshots after Phase 6 tag/comment edits.
    pub fn sync_path_annotations(&self, paths: &[String]) {
        if paths.is_empty() {
            return;
        }
        let tags_map = self.content.tags_for_paths(paths, false);
        let comments_map = self.content.comments_for_paths(paths);
        let mut changed = false;
        for path in paths {
            let tags = tags_map
                .get(path)
                .map(|records| {
                    records
                        .iter()
                        .map(|tag| tag.name.clone())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let comment = comments_map.get(path).cloned().unwrap_or_default();
            if self.index.set_tags_comment(path, &tags, &comment) {
                changed = true;
            }
        }
        if changed {
            self.emit(
                "index-updated",
                &serde_json::json!({ "kind": "tags", "at": now_ms() }),
            );
        }
    }

    pub fn rename_tag_snapshots(&self, old_name: &str, new_name: &str) {
        self.index.rename_tag_in_snapshots(old_name, new_name);
        self.emit(
            "index-updated",
            &serde_json::json!({ "kind": "tags", "at": now_ms() }),
        );
    }

    pub fn resync_all_annotations(&self) {
        let paths = self.index.all_paths();
        let tags_map = self.content.tags_for_paths(&paths, false);
        let comments_map = self.content.comments_for_paths(&paths);
        let mut changed = false;
        for path in &paths {
            let tags = tags_map
                .get(path)
                .map(|records| {
                    records
                        .iter()
                        .map(|tag| tag.name.clone())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let comment = comments_map.get(path).cloned().unwrap_or_default();
            if self.index.set_tags_comment(path, &tags, &comment) {
                changed = true;
            }
        }
        if changed {
            self.emit(
                "index-updated",
                &serde_json::json!({ "kind": "tags", "at": now_ms() }),
            );
        }
    }

    // ---- Gallery -----------------------------------------------------------

    pub fn gallery_sources(&self) -> Vec<GallerySource> {
        let sources = self.index.gallery_sources();
        if sources.is_empty() {
            if let Some(pictures) = standard_locations()
                .into_iter()
                .find(|location| location.id == "pictures")
                .map(|location| location.path)
            {
                return vec![self.index.ensure_gallery_default(&pictures)];
            }
        }
        sources
    }

    pub fn add_gallery_source(&self, path: &str) -> Result<Vec<GallerySource>, KestrelError> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(KestrelError::invalid_input(
                "A gallery folder path is required.",
            ));
        }
        if !Path::new(trimmed).is_dir() {
            return Err(
                KestrelError::not_found("The folder does not exist.").with_location(trimmed)
            );
        }
        self.index.add_gallery_source(trimmed)?;
        Ok(self.gallery_sources())
    }

    pub fn remove_gallery_source(&self, path: &str) -> Result<Vec<GallerySource>, KestrelError> {
        let removed = self.index.remove_gallery_source(path)?;
        if !removed {
            return Err(KestrelError::invalid_input(
                "The default Pictures folder cannot be removed.",
            ));
        }
        Ok(self.gallery_sources())
    }

    pub fn gallery_items(&self, request: &GalleryRequest) -> Result<GalleryResponse, KestrelError> {
        let started = std::time::Instant::now();
        let sources = self.gallery_sources();
        let requested: Option<HashSet<String>> = request.sources.as_ref().and_then(|list| {
            if list.is_empty() {
                None
            } else {
                Some(list.iter().map(|path| path_key(path)).collect())
            }
        });
        let selected: Vec<GallerySource> = sources
            .iter()
            .filter(|source| {
                requested
                    .as_ref()
                    .map(|keys| keys.contains(&path_key(&source.path)))
                    .unwrap_or(true)
            })
            .cloned()
            .collect();
        let settings = self.store.get();
        let locations = self.index.locations();
        let ctx = EvalContext::now();
        let expr = parse_query("kind:image,video", DefaultOp::And).map_err(query_error)?;
        let snapshot = Arc::new(self.content.search_snapshot());
        let mut collected: HashMap<String, SearchResultItem> = HashMap::new();
        for source in &selected {
            if !source.exists {
                continue;
            }
            if is_covered_by_index(&locations, &source.path) {
                let roots = vec![ScopeRoot {
                    path: source.path.clone(),
                    recursive: true,
                }];
                if let Ok((items, _)) = self.index.search(
                    expr.as_ref(),
                    &roots,
                    false,
                    false,
                    false,
                    "modified",
                    "desc",
                    5000,
                    0,
                    &ctx,
                ) {
                    for item in items {
                        collected.entry(path_key(&item.path)).or_insert(item);
                    }
                }
            } else {
                let snapshot_for_enrich = Arc::clone(&snapshot);
                let enrich = move |path: &Path| -> LiveEnrichment {
                    let key = content_path_key(&path.to_string_lossy());
                    let (tags, comment) = snapshot_for_enrich
                        .get(&key)
                        .cloned()
                        .unwrap_or_else(|| (Vec::new(), String::new()));
                    LiveEnrichment {
                        tags,
                        comment,
                        metadata_json: "{}".into(),
                        ..LiveEnrichment::default()
                    }
                };
                let no_progress = |_progress: kestrel_search::LiveSearchProgress| {};
                let no_cancel = || false;
                let no_batch = |_batch: &[SearchResultItem]| {};
                let callbacks = LiveSearchCallbacks {
                    enrich: &enrich,
                    on_progress: &no_progress,
                    should_cancel: &no_cancel,
                    on_batch: &no_batch,
                };
                let mut exclusions = settings.search.exclusion_patterns.clone();
                for dir in [
                    &self.paths.config_dir,
                    &self.paths.data_dir,
                    &self.paths.cache_dir,
                ] {
                    exclusions.push(dir.to_string_lossy().to_string());
                }
                let options = LiveSearchOptions {
                    roots: vec![ScopeRoot {
                        path: source.path.clone(),
                        recursive: true,
                    }],
                    exclusions,
                    include_hidden: false,
                    include_system: false,
                    limit: 5000,
                    sort_key: "modified".into(),
                    sort_dir: "desc".into(),
                    content_enabled: false,
                };
                let outcome = search_live(expr.as_ref(), &options, &ctx, &callbacks);
                for item in outcome.items {
                    collected.entry(path_key(&item.path)).or_insert(item);
                }
            }
        }
        let now = now_ms();
        let recent_cutoff = now - 30 * 86_400_000;
        let recent_only = request.recent_only.unwrap_or(false);
        let mut items: Vec<SearchResultItem> = collected
            .into_values()
            .filter(|item| {
                if recent_only {
                    item.taken_ms.or(item.modified_ms).unwrap_or(0) >= recent_cutoff
                } else {
                    true
                }
            })
            .collect();
        items.sort_by(|a, b| {
            b.taken_ms
                .or(b.modified_ms)
                .unwrap_or(0)
                .cmp(&a.taken_ms.or(a.modified_ms).unwrap_or(0))
                .then_with(|| a.name.cmp(&b.name))
        });
        let total = items.len();
        let limit = request.limit.unwrap_or(5000).clamp(1, 10_000);
        items.truncate(limit);
        // Hydrate metadata (dimensions/date taken/kind label) on demand.
        for item in &mut items {
            if item.kind_label.is_none() || item.mime.is_none() || !item.indexed {
                hydrate_metadata(&self.content, item);
            }
        }
        Ok(GalleryResponse {
            sources,
            items,
            total,
            took_ms: started.elapsed().as_secs_f64() * 1000.0,
        })
    }
}

fn query_error(error: QueryError) -> KestrelError {
    KestrelError::invalid_input("Search query is not valid.").with_detail(error.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn home_dir() -> Option<String> {
    kestrel_core::path_rules::home_dir()
}

fn join_path(base: &str, name: &str) -> String {
    let sep = if cfg!(windows) { '\\' } else { '/' };
    format!("{}{}{}", base.trim_end_matches(['/', '\\']), sep, name)
}

fn location_for_path(
    locations: &[kestrel_search::LocationInfo],
    path: &str,
) -> Option<kestrel_search::LocationInfo> {
    let key = path_key(path);
    locations
        .iter()
        .filter(|location| location.enabled && location.exists)
        .find(|location| {
            let loc_key = path_key(&location.path);
            key == loc_key || key.starts_with(&format!("{loc_key}/"))
        })
        .cloned()
}

fn is_covered_by_index(locations: &[kestrel_search::LocationInfo], root: &str) -> bool {
    let key = path_key(root);
    locations.iter().any(|location| {
        if !location.enabled || location.last_indexed_ms.is_none() {
            return false;
        }
        let loc_key = path_key(&location.path);
        key == loc_key || key.starts_with(&format!("{loc_key}/"))
    })
}

fn crawl_options(
    root: PathBuf,
    location_path: String,
    settings: &Settings,
    paths: Option<&AppPaths>,
) -> CrawlOptions {
    let mut app_dirs = Vec::new();
    if let Some(paths) = paths {
        app_dirs.extend([
            paths.config_dir.clone(),
            paths.data_dir.clone(),
            paths.cache_dir.clone(),
            paths.log_dir.clone(),
        ]);
    }
    CrawlOptions {
        root,
        location_key: path_key(&location_path),
        exclusions: settings.search.exclusion_patterns.clone(),
        app_dirs,
        content_indexing: settings.search.content_indexing,
        include_hidden: false,
        include_system: false,
        power_saving: settings.search.battery_aware,
        batch_size: 512,
    }
}

const METADATA_CACHE_BATCH: usize = 512;

fn attachment_flags(path: &Path, is_dir: bool) -> (bool, bool) {
    #[cfg(windows)]
    {
        if let Ok(attributes) = kestrel_platform_win::get_windows_attributes(path) {
            let hidden = attributes & 0x2 != 0;
            let system = attributes & 0x4 != 0;
            let name_hidden = path
                .file_name()
                .map(|name| name.to_string_lossy().starts_with('.'))
                .unwrap_or(false);
            return (hidden || name_hidden, system);
        }
    }
    let _ = is_dir;
    let hidden = path
        .file_name()
        .map(|name| name.to_string_lossy().starts_with('.'))
        .unwrap_or(false);
    (hidden, false)
}

fn metadata_for_path_with(
    content: &ContentStore,
    path: &Path,
    meta: &std::fs::Metadata,
    identity_key: Option<&str>,
    pending: Option<&Mutex<Vec<MetadataCacheEntry>>>,
) -> ExtractedMetadata {
    let path_str = path.to_string_lossy().to_string();
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64);
    let size = Some(meta.len());
    if let Some(cached) = content.cached_metadata(&path_str, modified_ms, size) {
        return cached;
    }
    let extracted = extract_file(path);
    let identity = identity_key
        .map(ToString::to_string)
        .unwrap_or_else(|| identity_for_path(&path_str).key);
    let entry = MetadataCacheEntry {
        path: path_str,
        identity_key: identity,
        modified_ms,
        size,
        metadata: extracted.clone(),
    };
    match pending {
        Some(pending) => {
            let batch = {
                let mut buffer = pending.lock();
                buffer.push(entry);
                if buffer.len() >= METADATA_CACHE_BATCH {
                    Some(std::mem::take(&mut *buffer))
                } else {
                    None
                }
            };
            if let Some(batch) = batch {
                content.store_metadata_batch(&batch);
            }
        }
        None => content.store_metadata_batch(std::slice::from_ref(&entry)),
    }
    extracted
}

fn metadata_for_path(
    content: &ContentStore,
    path: &Path,
    meta: &std::fs::Metadata,
) -> ExtractedMetadata {
    metadata_for_path_with(content, path, meta, None, None)
}

fn flush_pending_metadata(content: &ContentStore, pending: &Mutex<Vec<MetadataCacheEntry>>) {
    let batch = std::mem::take(&mut *pending.lock());
    if !batch.is_empty() {
        content.store_metadata_batch(&batch);
    }
}

fn make_crawl_enrich(
    content: Arc<ContentStore>,
    snapshot: Arc<HashMap<String, (Vec<String>, String)>>,
    pending: Option<Arc<Mutex<Vec<MetadataCacheEntry>>>>,
) -> impl Fn(&Path, &std::fs::Metadata, bool) -> CrawlEnrichment {
    move |path, meta, is_dir| {
        let key_string = path.to_string_lossy().to_string();
        let identity = identity_for_path(&key_string);
        let lookup_key = content_path_key(&key_string);
        let (tags, comment) = snapshot
            .get(&lookup_key)
            .cloned()
            .unwrap_or_else(|| (Vec::new(), String::new()));
        let metadata = if is_dir {
            ExtractedMetadata::default()
        } else {
            metadata_for_path_with(
                &content,
                path,
                meta,
                Some(&identity.key),
                pending.as_deref(),
            )
        };
        let mime = metadata.mime.clone();
        let metadata_json = serde_json::to_string(&metadata).unwrap_or_else(|_| "{}".into());
        let (hidden, system) = attachment_flags(path, is_dir);
        CrawlEnrichment {
            identity_key: identity.key,
            tags,
            comment,
            metadata_json,
            mime,
            hidden,
            system,
            hidden_known: true,
        }
    }
}

fn index_single_file(
    path: &Path,
    location_path: &str,
    settings: &Settings,
    content: &ContentStore,
    snapshot: &HashMap<String, (Vec<String>, String)>,
    force_content: bool,
) -> Option<IndexedFile> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let path_string = path.to_string_lossy().to_string();
    let name = kestrel_search::file_name(&path_string);
    let folder = kestrel_search::parent_folder(&path_string);
    let key_string = content_path_key(&path_string);
    let (tags, comment) = snapshot
        .get(&key_string)
        .cloned()
        .unwrap_or_else(|| (Vec::new(), String::new()));
    let identity_key = identity_for_path(&path_string).key;
    let metadata = metadata_for_path_with(content, path, &meta, Some(&identity_key), None);
    let metadata_json = serde_json::to_string(&metadata).unwrap_or_else(|_| "{}".into());
    let mime = metadata.mime.clone();
    let kind = kestrel_search::classify_kind(&name, mime.as_deref(), false).to_string();
    let extension = kestrel_search::extension_of(&name);
    let (hidden, system) = attachment_flags(path, false);
    let (content_text, content_truncated) = if (settings.search.content_indexing || force_content)
        && kestrel_search::extract::content_kind_hint(path)
    {
        let extraction = extract_content(path);
        (extraction.text, extraction.truncated)
    } else {
        (None, false)
    };
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64);
    let created_ms = meta
        .created()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64);
    Some(IndexedFile {
        location_key: path_key(location_path),
        identity_key,
        path: path_string,
        name,
        folder,
        kind,
        extension,
        size: meta.len() as i64,
        created_ms,
        modified_ms,
        metadata_json,
        tags,
        comment,
        hidden,
        system,
        content: content_text,
        content_truncated,
    })
}

fn hydrate_metadata(content: &ContentStore, item: &mut SearchResultItem) {
    let path = Path::new(&item.path);
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    let metadata = metadata_for_path(content, path, &meta);
    if item.mime.is_none() {
        item.mime = metadata.mime.clone();
    }
    if item.kind_label.is_none() {
        item.kind_label = metadata.kind_label.clone();
    }
    if item.taken_ms.is_none() {
        item.taken_ms = metadata
            .date_taken
            .as_deref()
            .and_then(kestrel_search::index::parse_iso_date_ms)
            .or(item.modified_ms);
    }
}

fn worker_loop(service: Arc<SearchService>, rx: Receiver<WorkerCommand>) {
    while !service.shutdown.load(Ordering::SeqCst) {
        let Ok(mut command) = rx.recv() else {
            break;
        };
        while let Ok(next) = rx.try_recv() {
            merge_command(&mut command, next);
        }
        if service.shutdown.load(Ordering::SeqCst) {
            break;
        }
        service.indexing.store(true, Ordering::SeqCst);
        run_index_job(&service, &command);
        service.indexing.store(false, Ordering::SeqCst);
        emit_progress(
            &service,
            IndexProgressEvent {
                location: String::new(),
                phase: "idle".into(),
                scanned: 0,
                indexed: 0,
                current_path: String::new(),
                done: true,
            },
        );
    }
}

fn emit_progress(service: &SearchService, progress: IndexProgressEvent) {
    *service.progress.lock() = Some(progress.clone());
    service.emit("index-progress", &progress);
}

fn run_index_job(service: &Arc<SearchService>, command: &WorkerCommand) {
    let settings = service.store.get();
    if !settings.search.index_locations_enabled || service.shutdown.load(Ordering::SeqCst) {
        return;
    }
    if command.rebuild {
        if let Err(error) = service.index.clear_index() {
            tracing::warn!(%error, "could not clear index for rebuild");
        }
    }
    let locations = service.index.locations();
    let targets: Vec<kestrel_search::LocationInfo> = match &command.roots {
        Some(roots) => {
            let wanted: HashSet<String> = roots.iter().map(|root| path_key(root)).collect();
            locations
                .into_iter()
                .filter(|location| wanted.contains(&path_key(&location.path)))
                .collect()
        }
        None => locations,
    };
    let cancel_flag = Arc::new(AtomicBool::new(false));
    *service.crawl_cancel.lock() = Some(Arc::clone(&cancel_flag));
    let mut any_indexed = false;
    for location in targets {
        if !location.enabled {
            continue;
        }
        if service.paused.load(Ordering::SeqCst)
            || cancel_flag.load(Ordering::SeqCst)
            || service.shutdown.load(Ordering::SeqCst)
        {
            break;
        }
        let root_path = PathBuf::from(&location.path);
        if !root_path.is_dir() {
            service
                .index
                .set_location_error(&location.path, Some("Folder is not available."));
            continue;
        }
        let snapshot = Arc::new(service.content.search_snapshot());
        let pending_metadata = Arc::new(Mutex::new(Vec::new()));
        let enrich = make_crawl_enrich(
            Arc::clone(&service.content),
            snapshot,
            Some(Arc::clone(&pending_metadata)),
        );
        let service_for_progress = Arc::clone(service);
        let location_label = location.path.clone();
        let on_progress = move |progress: kestrel_search::CrawlProgress| {
            emit_progress(
                &service_for_progress,
                IndexProgressEvent {
                    location: location_label.clone(),
                    phase: progress.phase.clone(),
                    scanned: progress.scanned,
                    indexed: progress.indexed,
                    current_path: progress.current_path,
                    done: progress.phase == "done" || progress.phase == "cancelled",
                },
            );
        };
        let cancel_ref = Arc::clone(&cancel_flag);
        let service_cancel = Arc::clone(service);
        let should_cancel = move || {
            cancel_ref.load(Ordering::SeqCst)
                || service_cancel.paused.load(Ordering::SeqCst)
                || service_cancel.shutdown.load(Ordering::SeqCst)
        };
        let callbacks = CrawlCallbacks {
            enrich: &enrich,
            on_progress: &on_progress,
            should_cancel: &should_cancel,
        };
        let options = crawl_options(
            root_path,
            location.path.clone(),
            &settings,
            Some(&service.paths),
        );
        let outcome = crawl_and_index(&service.index, &options, &callbacks);
        flush_pending_metadata(&service.content, &pending_metadata);
        any_indexed = any_indexed || outcome.indexed > 0;
        if outcome.cancelled {
            break;
        }
        let _ = service
            .index
            .prune_location(&options.location_key, &outcome.seen_keys);
        service
            .index
            .mark_location_indexed(&location.path, now_ms());
        service.index.set_location_error(&location.path, None);
    }
    *service.crawl_cancel.lock() = None;
    let _ = any_indexed;
    service.emit(
        "index-updated",
        &serde_json::json!({ "kind": "reindex", "at": now_ms() }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::AppPaths;

    fn test_paths(root: &Path) -> AppPaths {
        AppPaths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            cache_dir: root.join("cache"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    fn setup_service(
        root: &Path,
    ) -> (
        Arc<SearchService>,
        Arc<SettingsStore>,
        Arc<ContentStore>,
        AppPaths,
    ) {
        let paths = test_paths(root);
        let _ = paths.ensure_dirs();
        let (store, _) = SettingsStore::load(paths.clone());
        let store = Arc::new(store);
        let content = Arc::new(ContentStore::open(&paths));
        let mut settings = store.get();
        settings.search.indexed_locations =
            vec![root.join("indexed").to_string_lossy().to_string()];
        store.update(settings).expect("update settings");
        std::fs::create_dir_all(root.join("indexed")).unwrap();
        let service = SearchService::new(paths.clone(), Arc::clone(&store), Arc::clone(&content));
        (service, store, content, paths)
    }

    fn index_sync(service: &Arc<SearchService>) {
        service.request_reindex(None, false);
        std::thread::sleep(Duration::from_millis(30));
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while service.indexing.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(80));
        while service.indexing.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn fresh_service_does_not_implicitly_index_home() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let _ = paths.ensure_dirs();
        let (store, _) = SettingsStore::load(paths.clone());
        let store = Arc::new(store);
        assert!(store.get().search.indexed_locations.is_empty());
        let content = Arc::new(ContentStore::open(&paths));
        let service = SearchService::new(paths, store, content);
        let status = service.status();
        assert!(
            status.locations.is_empty(),
            "default install must not seed an indexed location: {:?}",
            status.locations
        );
        assert_eq!(status.file_count, 0);
        assert!(service.index.location_paths(false).is_empty());
    }

    #[test]
    fn service_indexes_searches_smart_folders_and_gallery() {
        let dir = tempfile::tempdir().unwrap();
        let (service, store, content, _paths) = setup_service(dir.path());
        let indexed = dir.path().join("indexed");
        std::fs::create_dir_all(indexed.join("Sub")).unwrap();
        std::fs::write(indexed.join("report.txt"), "Quarterly budget numbers").unwrap();
        std::fs::write(indexed.join("Sub").join("photo.png"), "png-bytes").unwrap();
        std::fs::write(indexed.join("Sub").join("clip.mp4"), "mp4-bytes").unwrap();
        content
            .set_comments(
                &[indexed.join("report.txt").to_string_lossy().to_string()],
                "Finance note",
                false,
            )
            .unwrap();

        let mut settings = store.get();
        settings.search.content_indexing = true;
        store.update(settings).unwrap();
        service.handle_settings_changed();
        index_sync(&service);

        let status = service.status();
        assert!(status.file_count >= 4, "files {}", status.file_count);
        assert!(status.content_count >= 1);
        let root = indexed.to_string_lossy().to_string();
        let request = SearchRequest {
            request_id: "req-1".into(),
            query: "content:budget".into(),
            scope_roots: vec![ScopeRoot {
                path: root.clone(),
                recursive: true,
            }],
            all_indexed: false,
            match_mode: None,
            include_hidden: None,
            include_system: None,
            sort_key: None,
            sort_dir: None,
            expand_subfolders: None,
            limit: None,
            offset: None,
        };
        let response = service.search(&request).unwrap();
        assert_eq!(response.source, "indexed");
        assert_eq!(response.items.len(), 1);
        assert_eq!(response.items[0].name, "report.txt");
        assert!(response.highlight_terms.contains(&"budget".to_string()));

        // Unindexed folder falls back to live search.
        let other = dir.path().join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("live-notes.txt"), "live").unwrap();
        let live_request = SearchRequest {
            request_id: "req-2".into(),
            query: "live-notes".into(),
            scope_roots: vec![ScopeRoot {
                path: other.to_string_lossy().to_string(),
                recursive: true,
            }],
            all_indexed: false,
            match_mode: None,
            include_hidden: None,
            include_system: None,
            sort_key: None,
            sort_dir: None,
            expand_subfolders: None,
            limit: None,
            offset: None,
        };
        let live = service.search(&live_request).unwrap();
        assert_eq!(live.source, "live");
        assert_eq!(live.items.len(), 1);
        assert_eq!(live.items[0].name, "live-notes.txt");

        // Invalid query returns typed INVALID_INPUT.
        let bad_request = SearchRequest {
            request_id: "req-3".into(),
            query: "kind:nope".into(),
            scope_roots: vec![ScopeRoot {
                path: root.clone(),
                recursive: true,
            }],
            all_indexed: false,
            match_mode: None,
            include_hidden: None,
            include_system: None,
            sort_key: None,
            sort_dir: None,
            expand_subfolders: None,
            limit: None,
            offset: None,
        };
        let error = service.search(&bad_request).unwrap_err();
        assert_eq!(error.code, kestrel_core::ErrorCode::InvalidInput);
        assert!(error.detail.unwrap_or_default().contains("kind"));

        // Smart folders CRUD + recent searches.
        let saved = service
            .save_smart_folder(&SavedSearchInput {
                id: None,
                name: "Docs".into(),
                icon: None,
                color: None,
                query: "kind:document".into(),
                scopes: vec![root.clone()],
                match_mode: Some("all".into()),
                view_mode: None,
                sort_key: None,
                sort_dir: None,
                group_by: None,
                pinned: Some(true),
            })
            .unwrap();
        assert_eq!(service.list_smart_folders().len(), 1);
        service.record_recent_search("budget");
        assert_eq!(service.list_recent_searches().len(), 1);
        service.record_recent_search("kind:image");
        assert_eq!(service.list_recent_searches().len(), 2);
        let exported = service.export_smart_folders(None).unwrap();
        assert!(Path::new(&exported.path).exists());
        service.delete_smart_folder(&saved.id).unwrap();
        assert!(service.list_smart_folders().is_empty());
        let imported = service.import_smart_folders(None).unwrap();
        assert_eq!(imported.imported, 1);

        // Gallery sources + items: add indexed folder as source.
        let sources = service.add_gallery_source(&root).unwrap();
        assert!(sources
            .iter()
            .any(|source| path_key(&source.path) == path_key(&root)));
        let gallery = service
            .gallery_items(&GalleryRequest {
                sources: Some(vec![root.clone()]),
                recent_only: Some(false),
                limit: None,
            })
            .unwrap();
        let names: Vec<String> = gallery.items.iter().map(|item| item.name.clone()).collect();
        assert!(names.contains(&"photo.png".to_string()));
        assert!(names.contains(&"clip.mp4".to_string()));
        assert!(!names.contains(&"report.txt".to_string()));

        // Clear index removes derived content but keeps smart folders/sources.
        service.clear().unwrap();
        let status = service.status();
        assert_eq!(status.file_count, 0);
        assert_eq!(status.content_count, 0);
        assert_eq!(service.list_smart_folders().len(), 1);
        assert!(!service.status().corruption_recovered);
    }

    #[test]
    fn offline_and_disabled_locations_hide_results_without_deleting_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let (service, _store, _content, _paths) = setup_service(dir.path());
        let indexed = dir.path().join("indexed");
        std::fs::create_dir_all(indexed.join("Sub")).unwrap();
        std::fs::write(indexed.join("report.txt"), "queryable content").unwrap();
        std::fs::write(indexed.join("Sub").join("photo.png"), "png").unwrap();
        index_sync(&service);
        let root = indexed.to_string_lossy().to_string();

        let search = |query: &str| {
            let request = SearchRequest {
                request_id: format!("req-{query}"),
                query: query.into(),
                scope_roots: vec![ScopeRoot {
                    path: root.clone(),
                    recursive: true,
                }],
                all_indexed: false,
                match_mode: None,
                include_hidden: None,
                include_system: None,
                sort_key: None,
                sort_dir: None,
                expand_subfolders: None,
                limit: None,
                offset: None,
            };
            service.search(&request).unwrap()
        };
        assert_eq!(search("report").items.len(), 1);
        let files_before = service.status().file_count;
        assert!(files_before >= 3);

        // Disabled location rows are hidden from indexed searches but kept in the DB.
        service.set_location_enabled(&root, false).unwrap();
        let all_request = SearchRequest {
            request_id: "all-disabled".into(),
            query: "report".into(),
            scope_roots: Vec::new(),
            all_indexed: true,
            match_mode: None,
            include_hidden: None,
            include_system: None,
            sort_key: None,
            sort_dir: None,
            expand_subfolders: None,
            limit: None,
            offset: None,
        };
        assert_eq!(service.search(&all_request).unwrap().items.len(), 0);
        assert_eq!(service.status().file_count, files_before);
        service.set_location_enabled(&root, true).unwrap();
        // No watcher in this unit test: force reconcile/rescan quickly.
        index_sync(&service);
        assert_eq!(search("report").items.len(), 1);

        // Offline location: results temporarily hidden while metadata stays.
        let offline = dir.path().join("indexed-offline");
        std::fs::rename(&indexed, &offline).unwrap();
        assert_eq!(search("report").items.len(), 0);
        assert_eq!(service.status().file_count, files_before);
        std::fs::rename(&offline, &indexed).unwrap();
        assert_eq!(search("report").items.len(), 1);
    }

    #[test]
    fn gallery_overlapping_sources_dedupe_and_sort_by_date() {
        let dir = tempfile::tempdir().unwrap();
        let (service, _store, _content, _paths) = setup_service(dir.path());
        let indexed = dir.path().join("indexed");
        std::fs::create_dir_all(indexed.join("Sub")).unwrap();
        std::fs::write(indexed.join("a.png"), "a").unwrap();
        std::fs::write(indexed.join("Sub").join("b.png"), "b").unwrap();
        std::fs::write(indexed.join("Sub").join("c.mp4"), "c").unwrap();
        std::fs::write(indexed.join("doc.txt"), "x").unwrap();
        index_sync(&service);
        let root = indexed.to_string_lossy().to_string();
        let sub = indexed.join("Sub").to_string_lossy().to_string();
        service.add_gallery_source(&root).unwrap();
        service.add_gallery_source(&sub).unwrap();
        let gallery = service
            .gallery_items(&GalleryRequest {
                sources: Some(vec![root.clone(), sub.clone()]),
                recent_only: Some(false),
                limit: None,
            })
            .unwrap();
        let names: Vec<String> = gallery.items.iter().map(|item| item.name.clone()).collect();
        let unique: HashSet<String> = names.iter().cloned().collect();
        assert_eq!(
            names.len(),
            unique.len(),
            "overlapping sources must not duplicate entries"
        );
        assert!(names.contains(&"a.png".to_string()));
        assert!(names.contains(&"b.png".to_string()));
        assert!(names.contains(&"c.mp4".to_string()));
        assert!(!names.contains(&"doc.txt".to_string()));
        // Sorted newest first by modified/taken time.
        let dates: Vec<i64> = gallery
            .items
            .iter()
            .map(|item| item.taken_ms.or(item.modified_ms).unwrap_or(0))
            .collect();
        let mut sorted = dates.clone();
        sorted.sort_by(|a, b| b.cmp(a));
        assert_eq!(dates, sorted);
    }

    #[test]
    fn service_pause_resume_and_cancel_search_flags() {
        let dir = tempfile::tempdir().unwrap();
        let (service, _store, _content, _paths) = setup_service(dir.path());
        service.set_paused(true);
        assert!(service.is_paused());
        assert!(service.status().paused);
        service.set_paused(false);
        assert!(!service.is_paused());
        assert!(!service.cancel_search("unknown"));
        let flag = Arc::new(AtomicBool::new(false));
        service
            .cancel_flags
            .lock()
            .insert("req-x".into(), Arc::clone(&flag));
        assert!(service.cancel_search("req-x"));
        assert!(flag.load(Ordering::SeqCst));
    }

    #[test]
    fn shutdown_marks_service_stopped_and_paused() {
        let dir = tempfile::tempdir().unwrap();
        let (service, _store, _content, _paths) = setup_service(dir.path());
        // Register an in-flight cancellation flag to confirm shutdown trips it.
        let flag = Arc::new(AtomicBool::new(false));
        service
            .cancel_flags
            .lock()
            .insert("inflight".into(), Arc::clone(&flag));
        service.shutdown();
        assert!(service.shutdown.load(Ordering::SeqCst));
        assert!(service.is_paused());
        assert!(service.status().paused);
        assert!(flag.load(Ordering::SeqCst));
        // Idempotent second call (both ExitRequested and Exit may fire).
        service.shutdown();
        assert!(service.shutdown.load(Ordering::SeqCst));
    }
}
