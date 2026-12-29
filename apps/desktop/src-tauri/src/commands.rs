//! Tauri commands — the typed IPC surface (plan item 1.06).
//!
//! Contract conventions:
//! * Every command returns `Result<T, KestrelError>`; errors serialize as the
//!   plan's stable envelope (`code`, `message`, `detail`, `retryable`, `location`).
//! * Long-running/streaming work accepts a request id and can be cancelled.
//! * Frontend bindings live in `apps/desktop/src/lib/ipc/` and are kept in
//!   lockstep with this file (see docs/adr/ADR-001-stack.md for the fallback
//!   decision on tauri-specta).

use crate::browser_data::{
    BrowserDataStore, FavoriteItem, HistoryEntrySession, RecentItem, TabSession, WindowSession,
};
use crate::content_store::{
    identity_for_path, ContentStore, FolderCustomization, TagMutationResult, TagRecord,
    TagTransferResult, TaggedItemInfo,
};
use crate::logging::{
    append_frontend_error, export_diagnostics, DiagnosticsResult, FrontendErrorReport,
};
use crate::media_cache::{IconService, ThumbnailRequest, ThumbnailService};
use crate::operation_elevation::DesktopElevationRunner;
use crate::operation_journal::OperationJournalStore;
use crate::phase10_store::Phase10Store;
use crate::platform_bridge::{self, ShellMenuCache};
use crate::search_service::{
    GalleryRequest, GalleryResponse, IndexStatusResponse, SavedSearchTransferResult, SearchRequest,
    SearchResponse, SearchService,
};
use crate::settings_store::{RecoveryNote, SettingsStore};
use crate::updates::{UpdateCheckResult, UpdateDownloadResult, UpdateService};
use crate::view_memory::ViewMemoryStore;
use kestrel_core::phase10::{
    cloud_root_for_path, cloud_root_id, fallback_cloud_actions, is_cloud_verb_label,
    merge_cloud_roots, CloudFileStatus, CloudProviderAction, CloudRoot, ComputerOverview,
    CustomCloudRoot, DriveInfo, DriveToolInfo, NetworkConnection, NetworkConnectionRequest,
    NetworkDiscovery, PortableDevicesInfo, RecentServer,
};
use kestrel_core::{
    path_rules, standard_locations, AppPaths, ClipboardPayload, DefaultFileManagerStatus,
    DesktopEntryStatus, Entry, EntryKind, ErrorCode, FileIdentity, IconImage, IconOverlay,
    KestrelError, LocationRef, MountInfo, NewTemplate, OpenTerminalResult, OpenWithApp,
    PlatformCapabilities, ProviderKind, RecentDocument, RootInfo, Settings, ShareResult,
    ShellExtensionStatus, ShellMenuResponse, ShellVerb, StandardLocation, SystemAppearance,
    TerminalInfo, TrashEntry, WatchHandle, WslDiscovery, WslPath, APP_VERSION, BUNDLE_ID,
    DEVELOPER_NAME, GLOBAL_OPEN_SHORTCUT, LICENSE_NAME, PORTFOLIO_URL, WEBSITE_URL,
};
use kestrel_fs_local::{
    list_child_folders as list_child_folders_impl, stream_directory, streamed_to_entry,
    watch_directory, watch_directory_polling, ChildFolder, StreamOptions, StreamSummary,
    StreamedEntry,
};
use kestrel_metadata::ExtractedMetadata;
use kestrel_ops::engine::{EngineConfig, OperationEngine, OperationJournal};
use kestrel_ops::{
    purge_expired_trash, ConflictResolution, ErrorResolution, HistoryState, OperationJob,
    OperationRecoveryInfo, OperationRequest, TransferFlags,
};
use kestrel_preview::{
    PreviewDocument, PreviewOptions, PreviewService, RotateDirection, RotateImageResult,
    RotateMode, RotateUndoResult,
};
use kestrel_search::{
    GallerySource, RecentSearch, SavedSearchInput, SmartFolder, SmartFolderImportResult,
};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use std::time::UNIX_EPOCH;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

static WINDOW_COUNTER: AtomicU64 = AtomicU64::new(1);

pub struct AppState {
    pub store: Arc<SettingsStore>,
    pub paths: AppPaths,
    pub recovery: RwLock<Option<RecoveryNote>>,
    pub cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub browser: Arc<BrowserDataStore>,
    /// SQLite-backed per-folder view preferences (Phase 3).
    pub view_memory: ViewMemoryStore,
    /// Native icon and thumbnail caches (Phase 3).
    pub icons: Arc<IconService>,
    pub thumbnails: Arc<ThumbnailService>,
    /// Active filesystem watchers per window label (replaced whenever the
    /// window's tab locations change).
    pub watchers: Mutex<HashMap<String, Vec<Box<dyn WatchHandle>>>>,
    /// Command-line open request from the first launch (consumed by the main window).
    pub pending_cli: Mutex<Option<CliOpenRequest>>,
    /// File operation engine (Phase 5).
    pub operations: Arc<OperationEngine>,
    pub operation_journal: Arc<OperationJournalStore>,
    pub operation_recovery: Mutex<Option<OperationRecoveryInfo>>,
    /// Phase 6 SQLite content store: tags, comments, folder customization,
    /// metadata cache and tag change log.
    pub content: Arc<ContentStore>,
    /// Detected GitHub release and downloaded update metadata.
    pub updates: Arc<UpdateService>,
    /// Phase 7 preview framework: handlers, cache, quick image actions.
    pub previews: Arc<PreviewService>,
    /// Phase 8 search index, background crawler and saved searches.
    pub search: Arc<SearchService>,
    /// Phase 9 cached shell context-menu metadata (TTL + explicit invalidation).
    pub shell_menu_cache: Arc<ShellMenuCache>,
    /// Phase 10 persistent recent network servers and cloud preferences.
    pub phase10: Arc<Phase10Store>,
    /// Phase 11 archive index/password/nested temp service.
    pub archive: Arc<kestrel_archive::ArchiveService>,
    /// Phase 12 Nearby Transfer discovery/pairing/transfer service.
    pub nearby: Arc<crate::nearby_service::NearbyService>,
    /// Phase 15 universal volume browser/session manager.
    pub volume: Arc<kestrel_volume::VolumeManager>,
}

impl AppState {
    pub fn new(
        store: SettingsStore,
        paths: AppPaths,
        recovery: Option<RecoveryNote>,
    ) -> Result<Self, KestrelError> {
        let store = Arc::new(store);
        let initial_settings = store.get();
        let nearby = Arc::new(crate::nearby_service::NearbyService::new(
            &paths,
            &initial_settings,
        )?);
        let browser = Arc::new(BrowserDataStore::load(&paths));
        let view_memory = ViewMemoryStore::open(&paths);
        let content = Arc::new(ContentStore::open(&paths));
        let search = SearchService::new(paths.clone(), Arc::clone(&store), Arc::clone(&content));
        let icons = Arc::new(IconService::new());
        let thumbnails = Arc::new(ThumbnailService::new(paths.cache_dir.join("thumbnails")));
        let previews = Arc::new(PreviewService::new(
            paths.cache_dir.join("previews"),
            paths.cache_dir.join("rotate-undo"),
        ));
        let operation_journal = Arc::new(OperationJournalStore::open(&paths));
        let journal_trait: Arc<dyn OperationJournal> = operation_journal.clone();
        let settings = store.get();
        let archive = crate::phase11::new_archive_service(&paths.cache_dir);
        let volume = crate::phase15::build_volume_manager(&paths);
        crate::phase15::clear_volume_staging_dir(&paths);
        let operations = Arc::new(OperationEngine::try_new(EngineConfig {
            event_sink: None,
            journal: Some(journal_trait),
            elevation: Some(Arc::new(DesktopElevationRunner)),
            fault_injector: None,
            archive: Some(Arc::clone(&archive)),
            volume: Some(Arc::clone(&volume)),
        })?);
        operations.set_default_transfer_flags(TransferFlags {
            preserve_timestamps: settings.operations.preserve_timestamps,
            verify_copy: settings.operations.verify_copy,
        });
        let recovery_info = operation_journal.recover();
        let recovery_info = if recovery_info.incomplete_jobs.is_empty() {
            None
        } else {
            Some(recovery_info)
        };
        let phase10 = Arc::new(Phase10Store::load(&paths));
        Ok(Self {
            store,
            paths,
            recovery: RwLock::new(recovery),
            cancel_flags: Mutex::new(HashMap::new()),
            browser,
            view_memory,
            content,
            icons,
            thumbnails,
            watchers: Mutex::new(HashMap::new()),
            pending_cli: Mutex::new(None),
            operations,
            operation_journal,
            operation_recovery: Mutex::new(recovery_info),
            updates: Arc::new(UpdateService::new()),
            previews,
            search,
            shell_menu_cache: Arc::new(ShellMenuCache::new()),
            phase10,
            archive,
            nearby,
            volume,
        })
    }

    /// Releases background work on application shutdown: cancels activity
    /// flags, drops directory watchers, stops the search indexer/reconcile
    /// thread, clears in-memory shell/icon caches and stops Nearby listeners.
    pub fn shutdown(&self) {
        for flag in self.cancel_flags.lock().values() {
            flag.store(true, Ordering::SeqCst);
        }
        self.cancel_flags.lock().clear();
        self.watchers.lock().clear();
        self.search.shutdown();
        self.volume.close_all();
        crate::maintenance::run_shutdown_maintenance(self);
        // Start listener teardown on the async runtime and wait briefly so the
        // process exits with sockets/tasks already aborted.
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let nearby = Arc::clone(&self.nearby);
        let settings = self.store.get();
        tauri::async_runtime::spawn(async move {
            nearby.shutdown(&settings).await;
            let _ = done_tx.send(());
        });
        let _ = done_rx.recv_timeout(Duration::from_millis(500));
    }
}

impl Drop for AppState {
    fn drop(&mut self) {
        let root = self.archive.temp_root().to_path_buf();
        let _ = std::fs::remove_dir_all(root);
        crate::phase15::clear_volume_staging_dir(&self.paths);
    }
}

/// A request from the command line (first launch or a second-instance activation).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOpenRequest {
    pub path: Option<String>,
    /// `tab` (default) or `window`.
    pub mode: String,
    pub select: Option<String>,
    /// Explicit launch action from taskbar jump lists (`new-tab`, `new-window`, `settings`).
    #[serde(default)]
    pub action: Option<String>,
}

/// Parses CLI arguments: `[path] [--new-tab] [--new-window] [--select <path>] [--settings]`.
/// Unknown flags are ignored; `--select` implies its parent folder when no
/// explicit path is given.
pub fn parse_cli_args(args: &[String]) -> CliOpenRequest {
    let mut mode = "tab".to_string();
    let mut select: Option<String> = None;
    let mut path: Option<String> = None;
    let mut action: Option<String> = None;
    let mut index = 0usize;
    while index < args.len() {
        let arg = &args[index];
        match arg.as_str() {
            "--new-window" => {
                mode = "window".to_string();
                action = Some("new-window".to_string());
            }
            "--new-tab" => {
                mode = "tab".to_string();
                action = Some("new-tab".to_string());
            }
            "--settings" => action = Some("settings".to_string()),
            "--select" => {
                if let Some(value) = args.get(index + 1) {
                    if !value.starts_with("--") {
                        select = Some(value.clone());
                        index += 1;
                    }
                }
            }
            other if other.starts_with("--") => {}
            other if !other.is_empty() && path.is_none() => path = Some(other.to_string()),
            _ => {}
        }
        index += 1;
    }
    if path.is_none() {
        if let Some(selected) = &select {
            path = path_rules::local_parent(selected);
        }
    }
    if path.is_some() && action.as_deref() == Some("settings") {
        action = None;
    }
    CliOpenRequest {
        path,
        mode,
        select,
        action,
    }
}

#[tauri::command]
pub fn take_cli_request(state: State<'_, AppState>) -> Option<CliOpenRequest> {
    state.pending_cli.lock().take()
}

// ---------------------------------------------------------------------------
// Phase 3 — icons, thumbnails, view memory and folder sizes
// ---------------------------------------------------------------------------

/// Extracts native icons for a batch of paths, returning `path -> PNG data URL`.
/// Runs off the main thread so slow shell/icon extraction never blocks the UI.
#[tauri::command]
pub async fn get_native_icons(
    state: State<'_, AppState>,
    paths: Vec<String>,
    size: u32,
) -> Result<HashMap<String, String>, KestrelError> {
    let icons = Arc::clone(&state.icons);
    let unique: Vec<String> = paths.into_iter().take(600).collect();
    tokio::task::spawn_blocking(move || icons.fetch(&unique, size))
        .await
        .map_err(|error| {
            KestrelError::internal("Native icon task failed.").with_detail(error.to_string())
        })
}

/// Generates/fetches thumbnails for a batch of requests off the main thread.
#[tauri::command]
pub async fn get_thumbnails(
    state: State<'_, AppState>,
    requests: Vec<ThumbnailRequest>,
) -> Result<HashMap<String, String>, KestrelError> {
    let service = Arc::clone(&state.thumbnails);
    let limit_mb = state.store.get().preview.thumbnail_cache_limit_mb;
    let limited: Vec<ThumbnailRequest> = requests.into_iter().take(300).collect();
    tokio::task::spawn_blocking(move || service.fetch(&limited, limit_mb))
        .await
        .map_err(|error| {
            KestrelError::internal("Thumbnail task failed.").with_detail(error.to_string())
        })
}

#[tauri::command]
pub fn get_view_memory(
    state: State<'_, AppState>,
    provider: String,
    path: String,
) -> Result<Option<serde_json::Value>, KestrelError> {
    state.view_memory.get(&provider, &path)
}

#[tauri::command]
pub fn save_view_memory(
    state: State<'_, AppState>,
    provider: String,
    path: String,
    prefs: serde_json::Value,
) -> Result<(), KestrelError> {
    state.view_memory.save(&provider, &path, &prefs)
}

#[tauri::command]
pub fn remove_view_memory(
    state: State<'_, AppState>,
    provider: String,
    path: String,
) -> Result<(), KestrelError> {
    state.view_memory.remove(&provider, &path)
}

#[tauri::command]
pub fn reset_all_view_memory(state: State<'_, AppState>) -> Result<(), KestrelError> {
    state.view_memory.reset_all()
}

#[tauri::command]
pub fn rename_view_memory(
    state: State<'_, AppState>,
    provider: String,
    old_path: String,
    new_path: String,
) -> Result<bool, KestrelError> {
    state.view_memory.rename(&provider, &old_path, &new_path)
}

#[tauri::command]
pub fn prune_view_memory(state: State<'_, AppState>) -> Result<u32, KestrelError> {
    state.view_memory.prune_missing()
}

/// Recursively computes folder sizes for a batch of paths (used by Details
/// "Calculate all sizes" and the status bar folder-size action).
#[tauri::command]
pub async fn calculate_folder_sizes(
    state: State<'_, AppState>,
    request_id: String,
    paths: Vec<String>,
) -> Result<HashMap<String, Option<u64>>, KestrelError> {
    if request_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("Request id is empty."));
    }
    let flag = Arc::new(AtomicBool::new(false));
    state
        .cancel_flags
        .lock()
        .insert(request_id.clone(), Arc::clone(&flag));
    let limited: Vec<String> = paths.into_iter().take(200).collect();
    let joined = tokio::task::spawn_blocking(move || {
        let mut sizes = HashMap::new();
        for path in limited {
            if flag.load(Ordering::SeqCst) {
                break;
            }
            let size = directory_size(Path::new(&path), &flag);
            sizes.insert(path, size);
        }
        sizes
    })
    .await;
    state.cancel_flags.lock().remove(&request_id);
    joined.map_err(|error| {
        KestrelError::internal("Folder size task failed.").with_detail(error.to_string())
    })
}

fn directory_size(path: &Path, cancel: &AtomicBool) -> Option<u64> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() {
        return None;
    }
    if meta.is_file() {
        return Some(meta.len());
    }
    if !meta.is_dir() {
        return None;
    }
    let mut total: u64 = 0;
    let mut stack: Vec<(PathBuf, u8)> = vec![(path.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if cancel.load(Ordering::SeqCst) {
            return None;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if cancel.load(Ordering::SeqCst) {
                return None;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if depth < 64 {
                    stack.push((entry.path(), depth + 1));
                }
            } else if file_type.is_file() {
                if let Ok(metadata) = entry.metadata() {
                    total = total.saturating_add(metadata.len());
                }
            }
        }
    }
    Some(total)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub bundle_id: String,
    pub os: String,
    pub arch: String,
    pub portable: bool,
    pub schema_version: u32,
    pub paths: AppPaths,
    pub settings_recovery: Option<RecoveryNote>,
    /// Feature flag: gates automatic/manual update checks.
    pub update_checks_enabled: bool,
    pub developer: String,
    pub portfolio_url: String,
    pub website_url: String,
    pub global_shortcut: String,
    pub license: String,
    pub github_repo: String,
    pub repository_url: Option<String>,
    pub releases_url: Option<String>,
    pub issues_url: Option<String>,
    pub packaged: bool,
    pub build_sha: Option<String>,
    /// True when this launch created fresh settings (first-run onboarding).
    pub first_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirBatchEvent {
    pub request_id: String,
    pub items: Vec<StreamedEntry>,
    pub is_final: bool,
}

fn platform_extract_icon(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    crate::platform_bridge::platform().extract_icon(path, size)
}

fn platform_enumerate_menu(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
) -> Result<Vec<ShellVerb>, KestrelError> {
    crate::platform_bridge::platform().enumerate_context_menu(paths, background_dir, 0)
}

fn platform_invoke_menu(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
    command_id: u32,
) -> Result<(), KestrelError> {
    crate::platform_bridge::platform().invoke_context_menu_verb(
        paths,
        background_dir,
        command_id,
        0,
    )
}

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> AppInfo {
    let settings = state.store.get();
    let github_repo = settings.updates.repository.trim().to_string();
    let repository_url =
        (!github_repo.is_empty()).then(|| format!("https://github.com/{github_repo}"));
    let releases_url = repository_url.as_ref().map(|url| format!("{url}/releases"));
    let issues_url = repository_url
        .as_ref()
        .map(|url| format!("{url}/issues/new/choose"));
    AppInfo {
        name: kestrel_core::APP_NAME.to_string(),
        version: APP_VERSION.to_string(),
        bundle_id: BUNDLE_ID.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        portable: state.paths.portable,
        schema_version: settings.schema_version,
        paths: state.paths.clone(),
        settings_recovery: state.recovery.read().clone(),
        update_checks_enabled: settings.updates.update_checks_enabled,
        developer: DEVELOPER_NAME.to_string(),
        portfolio_url: PORTFOLIO_URL.to_string(),
        website_url: WEBSITE_URL.to_string(),
        global_shortcut: if cfg!(windows) {
            GLOBAL_OPEN_SHORTCUT.to_string()
        } else {
            String::new()
        },
        license: LICENSE_NAME.to_string(),
        github_repo,
        repository_url,
        releases_url,
        issues_url,
        packaged: crate::updates::is_packaged_install(),
        build_sha: option_env!("KESTREL_BUILD_SHA").map(str::to_string),
        first_run: state.store.first_run(),
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.store.get()
}

// ---------------------------------------------------------------------------
// Phase 5 — file operation engine, Trash and undo
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn start_operation(
    state: State<'_, AppState>,
    request: OperationRequest,
) -> Result<OperationJob, KestrelError> {
    state.operations.start_operation(request)
}

#[tauri::command]
pub fn list_operations(state: State<'_, AppState>) -> Vec<OperationJob> {
    state.operations.list_jobs()
}

#[tauri::command]
pub fn pause_operation(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<OperationJob, KestrelError> {
    state.operations.pause_job(&job_id)
}

#[tauri::command]
pub fn resume_operation(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<OperationJob, KestrelError> {
    state.operations.resume_job(&job_id)
}

#[tauri::command]
pub fn cancel_operation(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<OperationJob, KestrelError> {
    state.operations.cancel_job(&job_id)
}

#[tauri::command]
pub fn resolve_operation_conflict(
    state: State<'_, AppState>,
    job_id: String,
    resolution: ConflictResolution,
) -> Result<OperationJob, KestrelError> {
    state.operations.resolve_conflict(&job_id, resolution)
}

#[tauri::command]
pub fn resolve_operation_error(
    state: State<'_, AppState>,
    job_id: String,
    resolution: ErrorResolution,
) -> Result<OperationJob, KestrelError> {
    state.operations.resolve_error(&job_id, resolution)
}

#[tauri::command]
pub fn get_operation_history(state: State<'_, AppState>) -> HistoryState {
    state.operations.history_state()
}

#[tauri::command]
pub fn undo_operation(state: State<'_, AppState>) -> Result<OperationJob, KestrelError> {
    state.operations.undo()
}

#[tauri::command]
pub fn redo_operation(state: State<'_, AppState>) -> Result<OperationJob, KestrelError> {
    state.operations.redo()
}

#[tauri::command]
pub fn retry_failed_operation(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<OperationJob, KestrelError> {
    state.operations.retry_failed(&job_id)
}

#[tauri::command]
pub fn retry_operation_elevated(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<OperationJob, KestrelError> {
    state.operations.retry_failed_elevated(&job_id)
}

#[tauri::command]
pub fn remove_operation(state: State<'_, AppState>, job_id: String) -> Result<(), KestrelError> {
    state.operations.remove_job(&job_id)
}

#[tauri::command]
pub async fn list_trash() -> Result<Vec<TrashEntry>, KestrelError> {
    tokio::task::spawn_blocking(kestrel_ops::list_trash_entries)
        .await
        .map_err(|error| {
            KestrelError::internal("Trash listing task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn run_trash_auto_purge(
    state: State<'_, AppState>,
    days: Option<u32>,
) -> Result<u32, KestrelError> {
    let days = days.unwrap_or_else(|| state.store.get().general.trash_auto_purge_days);
    if days == 0 {
        return Ok(0);
    }
    tokio::task::spawn_blocking(move || purge_expired_trash(days))
        .await
        .map_err(|error| {
            KestrelError::internal("Trash cleanup task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub fn send_operation_notification(title: String, body: String) -> bool {
    if title.trim().is_empty() {
        return false;
    }
    crate::platform_bridge::platform().notify(&title, &body)
}

#[tauri::command]
pub fn get_operation_recovery(state: State<'_, AppState>) -> Option<OperationRecoveryInfo> {
    state.operation_recovery.lock().clone()
}

#[tauri::command]
pub fn acknowledge_operation_recovery(state: State<'_, AppState>) {
    state.operation_journal.acknowledge();
    *state.operation_recovery.lock() = None;
}

// ---------------------------------------------------------------------------
// Phase 6 — create/rename/duplicate helpers, tags, properties and metadata
// ---------------------------------------------------------------------------

fn system_time_ms(time: std::time::SystemTime) -> Option<i64> {
    time.duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as i64)
}

fn apply_metadata_to_entry(entry: &mut Entry, meta: &ExtractedMetadata) {
    if let Some(mime) = &meta.mime {
        entry.mime = Some(mime.clone());
    }
    if let Some(label) = &meta.kind_label {
        entry.kind_label = Some(label.clone());
    }
    if let Some(dimensions) = &meta.dimensions {
        entry.dimensions = Some(dimensions.clone());
    }
    if let Some(duration) = meta.duration_ms {
        entry.duration_ms = Some(duration);
    }
    if let Some(title) = &meta.title {
        entry.title = Some(title.clone());
    }
    if let Some(author) = &meta.author {
        entry.author = Some(author.clone());
    }
    if let Some(artist) = &meta.artist {
        entry.artist = Some(artist.clone());
    }
    if let Some(album) = &meta.album {
        entry.album = Some(album.clone());
    }
}

fn extract_metadata_cached(
    content: &ContentStore,
    path: &str,
    force_refresh: bool,
) -> Option<ExtractedMetadata> {
    let path_obj = Path::new(path);
    let meta = std::fs::metadata(path_obj).ok();
    if let Some(meta) = &meta {
        if meta.is_dir() {
            return None;
        }
    }
    let len = meta.as_ref().map(|meta| meta.len());
    let modified = meta
        .as_ref()
        .and_then(|meta| meta.modified().ok())
        .and_then(system_time_ms);
    if !force_refresh {
        if let Some(cached) = content.cached_metadata(path, modified, len) {
            return Some(cached);
        }
    }
    let extracted = kestrel_metadata::extract_file(path_obj);
    content.store_metadata(path, modified, len, &extracted);
    Some(extracted)
}

#[tauri::command]
pub async fn extract_metadata(
    state: State<'_, AppState>,
    paths: Vec<String>,
    force_refresh: Option<bool>,
) -> Result<HashMap<String, ExtractedMetadata>, KestrelError> {
    let content = Arc::clone(&state.content);
    let force = force_refresh.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        let mut result = HashMap::new();
        for path in paths.into_iter().take(1000) {
            if let Some(metadata) = extract_metadata_cached(&content, &path, force) {
                result.insert(path, metadata);
            }
        }
        result
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Metadata extraction task failed.").with_detail(error.to_string())
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAttributesInfo {
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
    pub executable: bool,
    pub mode: Option<u32>,
    pub owner: Option<String>,
    pub group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePropertiesInfo {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub kind_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    pub location: String,
    pub size: u64,
    pub size_on_disk: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accessed_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_count: Option<u64>,
    pub attributes: FileAttributesInfo,
    pub identity: FileIdentity,
    pub tags: Vec<TagRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comments: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<ExtractedMetadata>,
    pub portable_sync_enabled: bool,
    pub portable_metadata_present: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_customization: Option<FolderCustomization>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<kestrel_core::LinkItem>,
}

fn metadata_modified(meta: &std::fs::Metadata) -> Option<i64> {
    meta.modified().ok().and_then(system_time_ms)
}

fn size_on_disk(meta: &std::fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.blocks().saturating_mul(512)
    }
    #[cfg(windows)]
    {
        let len = meta.len();
        if len == 0 {
            0
        } else {
            len.div_ceil(4096) * 4096
        }
    }
}

fn directory_totals(root: &Path) -> (u64, u64, u64) {
    let mut bytes = 0u64;
    let mut on_disk = 0u64;
    let mut items = 0u64;
    let mut stack = vec![root.to_path_buf()];
    let mut visited = 0usize;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > 50_000 {
                return (bytes, on_disk, items);
            }
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(path);
            } else {
                items += 1;
                bytes = bytes.saturating_add(meta.len());
                on_disk = on_disk.saturating_add(size_on_disk(&meta));
            }
        }
    }
    (bytes, on_disk, items)
}

#[cfg(not(windows))]
fn owner_group_names(uid: u32, gid: u32) -> (Option<String>, Option<String>) {
    let owner = std::fs::read_to_string("/etc/passwd")
        .ok()
        .and_then(|text| {
            text.lines().find_map(|line| {
                let parts: Vec<&str> = line.split(':').collect();
                if parts.len() >= 3 && parts[2].parse::<u32>().ok() == Some(uid) {
                    Some(parts[0].to_string())
                } else {
                    None
                }
            })
        })
        .or_else(|| Some(uid.to_string()));
    let group = std::fs::read_to_string("/etc/group")
        .ok()
        .and_then(|text| {
            text.lines().find_map(|line| {
                let parts: Vec<&str> = line.split(':').collect();
                if parts.len() >= 3 && parts[2].parse::<u32>().ok() == Some(gid) {
                    Some(parts[0].to_string())
                } else {
                    None
                }
            })
        })
        .or_else(|| Some(gid.to_string()));
    (owner, group)
}

fn file_attributes_info(path: &Path, meta: &std::fs::Metadata) -> FileAttributesInfo {
    #[cfg(windows)]
    {
        let _ = meta;
        let flags = kestrel_platform_win::get_windows_attributes(path).unwrap_or(0);
        let owner = std::env::var("USERNAME")
            .ok()
            .filter(|value| !value.is_empty());
        FileAttributesInfo {
            read_only: flags & 0x1 != 0,
            hidden: flags & 0x2 != 0,
            system: flags & 0x4 != 0,
            archive: flags & 0x20 != 0,
            executable: false,
            mode: None,
            owner,
            group: None,
        }
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        let mode = meta.mode() & 0o7777;
        let (owner, group) = owner_group_names(meta.uid(), meta.gid());
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().starts_with('.'))
            .unwrap_or(false);
        FileAttributesInfo {
            read_only: mode & 0o222 == 0,
            hidden: name,
            system: false,
            archive: false,
            executable: mode & 0o111 != 0,
            mode: Some(mode),
            owner,
            group,
        }
    }
}

fn build_file_properties(
    path_text: &str,
    content: &ContentStore,
    portable_sync: bool,
) -> Result<FilePropertiesInfo, KestrelError> {
    let path = Path::new(path_text);
    let meta = std::fs::symlink_metadata(path)
        .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    let is_dir = meta.is_dir();
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path_text.to_string());
    let location = path
        .parent()
        .map(|parent| parent.to_string_lossy().to_string())
        .unwrap_or_default();
    let metadata = if is_dir {
        None
    } else {
        extract_metadata_cached(content, path_text, false)
    };
    let mime = metadata.as_ref().and_then(|meta| meta.mime.clone());
    let kind_label = if is_dir {
        "File folder".to_string()
    } else {
        metadata
            .as_ref()
            .and_then(|meta| meta.kind_label.clone())
            .unwrap_or_else(|| "File".to_string())
    };
    let (size, on_disk) = if is_dir {
        let (bytes, disk, _) = directory_totals(path);
        (bytes, disk)
    } else {
        (meta.len(), size_on_disk(&meta))
    };
    let item_count = if is_dir {
        std::fs::read_dir(path)
            .ok()
            .map(|iterator| iterator.count() as u64)
    } else {
        None
    };
    let attributes = file_attributes_info(path, &meta);
    let identity = identity_for_path(path_text);
    let mut tags = content
        .tags_for_paths(std::slice::from_ref(&path_text.to_string()), portable_sync)
        .remove(path_text)
        .unwrap_or_default();
    for tag in &mut tags {
        tag.count = 0;
    }
    let mut comments = content
        .comments_for_paths(std::slice::from_ref(&path_text.to_string()))
        .remove(path_text);
    let mut portable_present = false;
    if portable_sync {
        let portable_value =
            crate::content_store::platform_read_portable_metadata(path, "kestrel.tags")
                .ok()
                .flatten();
        portable_present = portable_value.is_some();
        if comments.is_none() {
            let portable_comments =
                crate::content_store::platform_read_portable_metadata(path, "kestrel.comments")
                    .ok()
                    .flatten();
            comments = portable_comments.filter(|value| !value.trim().is_empty());
        }
    }
    let folder_customization = if is_dir {
        content
            .folder_customizations_for_paths(std::slice::from_ref(&path_text.to_string()))
            .remove(path_text)
    } else {
        None
    };
    Ok(FilePropertiesInfo {
        path: path_text.to_string(),
        name,
        kind: if is_dir {
            "folder".to_string()
        } else if meta.file_type().is_symlink() {
            "symlink".to_string()
        } else {
            "file".to_string()
        },
        kind_label,
        mime,
        location,
        size,
        size_on_disk: on_disk,
        created_ms: meta.created().ok().and_then(system_time_ms),
        modified_ms: metadata_modified(&meta),
        accessed_ms: meta.accessed().ok().and_then(system_time_ms),
        item_count,
        attributes,
        identity,
        tags,
        comments,
        metadata,
        portable_sync_enabled: portable_sync,
        portable_metadata_present: portable_present,
        folder_customization,
        link: crate::links_bridge::inspect_link(path),
    })
}

#[tauri::command]
pub async fn get_file_info(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<FilePropertiesInfo>, KestrelError> {
    let content = Arc::clone(&state.content);
    let portable_sync = state.store.get().tags.portable_sync;
    tokio::task::spawn_blocking(move || {
        let mut result = Vec::new();
        for path in paths.into_iter().take(200) {
            result.push(build_file_properties(&path, &content, portable_sync)?);
        }
        Ok(result)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Get Info task failed.").with_detail(error.to_string())
    })?
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FileAttributesPatch {
    pub read_only: Option<bool>,
    pub hidden: Option<bool>,
    pub executable: Option<bool>,
    pub mode: Option<u32>,
    pub system: Option<bool>,
    pub archive: Option<bool>,
}

#[tauri::command]
pub async fn update_file_attributes(
    path: String,
    patch: FileAttributesPatch,
) -> Result<FileAttributesInfo, KestrelError> {
    tokio::task::spawn_blocking(move || update_file_attributes_blocking(path, patch))
        .await
        .map_err(|error| {
            KestrelError::internal("File attributes task failed.").with_detail(error.to_string())
        })?
}

fn update_file_attributes_blocking(
    path: String,
    patch: FileAttributesPatch,
) -> Result<FileAttributesInfo, KestrelError> {
    let path_obj = Path::new(&path);
    let meta = std::fs::symlink_metadata(path_obj)
        .map_err(|error| KestrelError::from_io(&error, Some(path_obj)))?;
    if patch.read_only.is_none()
        && patch.hidden.is_none()
        && patch.executable.is_none()
        && patch.mode.is_none()
        && patch.system.is_none()
        && patch.archive.is_none()
    {
        return Ok(file_attributes_info(path_obj, &meta));
    }
    #[cfg(windows)]
    {
        let mut flags = kestrel_platform_win::get_windows_attributes(path_obj)?;
        let set_bit = |flags: &mut u32, mask: u32, value: Option<bool>| {
            if let Some(value) = value {
                if value {
                    *flags |= mask;
                } else {
                    *flags &= !mask;
                }
            }
        };
        set_bit(&mut flags, 0x1, patch.read_only);
        set_bit(&mut flags, 0x2, patch.hidden);
        set_bit(&mut flags, 0x4, patch.system);
        set_bit(&mut flags, 0x20, patch.archive);
        kestrel_platform_win::set_windows_attributes(path_obj, flags)?;
        let updated = std::fs::symlink_metadata(path_obj)
            .map_err(|error| KestrelError::from_io(&error, Some(path_obj)))?;
        Ok(file_attributes_info(path_obj, &updated))
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if patch.hidden.is_some() {
            return Err(KestrelError::unsupported(
                "The hidden flag cannot be changed through Kestrel on macOS/Linux; names starting with a dot are hidden.",
            ));
        }
        if patch.system.is_some() || patch.archive.is_some() {
            return Err(KestrelError::unsupported(
                "System and archive attributes are Windows-only.",
            ));
        }
        let mut mode = patch.mode.unwrap_or_else(|| meta.mode() & 0o7777);
        if mode > 0o7777 {
            return Err(KestrelError::invalid_input(
                "Permission mode must be within 0000..=7777.",
            ));
        }
        if let Some(read_only) = patch.read_only {
            if read_only {
                mode &= !0o222;
            } else if mode & 0o200 == 0 {
                mode |= 0o200;
            }
        }
        if let Some(executable) = patch.executable {
            if executable {
                mode |= 0o111;
            } else {
                mode &= !0o111;
            }
        }
        std::fs::set_permissions(path_obj, std::fs::Permissions::from_mode(mode))
            .map_err(|error| KestrelError::from_io(&error, Some(path_obj)))?;
        let updated = std::fs::symlink_metadata(path_obj)
            .map_err(|error| KestrelError::from_io(&error, Some(path_obj)))?;
        Ok(file_attributes_info(path_obj, &updated))
    }
}

#[tauri::command]
pub fn set_comments(
    state: State<'_, AppState>,
    paths: Vec<String>,
    comments: String,
) -> Result<usize, KestrelError> {
    let portable = state.store.get().tags.portable_sync;
    let updated = state.content.set_comments(&paths, &comments, portable)?;
    state.search.sync_path_annotations(&paths);
    Ok(updated)
}

#[tauri::command]
pub fn list_tags(state: State<'_, AppState>) -> Vec<TagRecord> {
    state.content.list_tags()
}

#[tauri::command]
pub fn create_tag(
    state: State<'_, AppState>,
    name: String,
    color: String,
) -> Result<TagRecord, KestrelError> {
    state.content.create_tag(&name, &color)
}

#[tauri::command]
pub fn update_tag(
    state: State<'_, AppState>,
    id: String,
    name: Option<String>,
    color: Option<String>,
) -> Result<TagRecord, KestrelError> {
    let old_name = state
        .content
        .list_tags()
        .into_iter()
        .find(|tag| tag.id == id)
        .map(|tag| tag.name);
    let updated = state
        .content
        .update_tag(&id, name.as_deref(), color.as_deref())?;
    if let Some(old) = old_name {
        if old != updated.name {
            state.search.rename_tag_snapshots(&old, &updated.name);
        }
    }
    Ok(updated)
}

#[tauri::command]
pub fn delete_tag(state: State<'_, AppState>, id: String) -> Result<(), KestrelError> {
    state.content.delete_tag(&id)?;
    state.search.resync_all_annotations();
    Ok(())
}

#[tauri::command]
pub fn set_tags(
    state: State<'_, AppState>,
    paths: Vec<String>,
    add_tag_ids: Vec<String>,
    remove_tag_ids: Vec<String>,
) -> Result<TagMutationResult, KestrelError> {
    let portable = state.store.get().tags.portable_sync;
    let result = state
        .content
        .set_tags(&paths, &add_tag_ids, &remove_tag_ids, portable)?;
    state.search.sync_path_annotations(&paths);
    Ok(result)
}

#[tauri::command]
pub fn undo_tag_change(state: State<'_, AppState>) -> Result<bool, KestrelError> {
    let changed = state.content.undo_last_tag_change()?;
    if changed {
        state.search.resync_all_annotations();
    }
    Ok(changed)
}

#[tauri::command]
pub fn get_tags_for_paths(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> HashMap<String, Vec<TagRecord>> {
    let portable = state.store.get().tags.portable_sync;
    state.content.tags_for_paths(&paths, portable)
}

#[tauri::command]
pub fn list_tagged_items(state: State<'_, AppState>, tag_id: String) -> Vec<TaggedItemInfo> {
    state.content.list_tagged_items(&tag_id)
}

#[tauri::command]
pub fn export_tags(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<TagTransferResult, KestrelError> {
    let default = state.paths.config_dir.join("tags-export.json");
    state.content.export_tags(path.as_deref(), &default)
}

#[tauri::command]
pub fn import_tags(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<TagTransferResult, KestrelError> {
    let default = state.paths.config_dir.join("tags-export.json");
    let result = state.content.import_tags(path.as_deref(), &default)?;
    state.search.resync_all_annotations();
    Ok(result)
}

#[tauri::command]
pub fn set_folder_customization(
    state: State<'_, AppState>,
    path: String,
    color: Option<String>,
    label: Option<String>,
    icon: Option<String>,
) -> Result<FolderCustomization, KestrelError> {
    state
        .content
        .set_folder_customization(&path, color, label, icon)
}

#[tauri::command]
pub fn open_with_apps(path: String) -> Vec<OpenWithApp> {
    crate::platform_bridge::platform().open_with_apps(Path::new(&path))
}

#[tauri::command]
pub fn open_with_app(path: String, app_id: String) -> Result<(), KestrelError> {
    crate::platform_bridge::platform().open_with_app(Path::new(&path), &app_id)
}

#[tauri::command]
pub fn open_with_chooser(path: String) -> Result<(), KestrelError> {
    crate::platform_bridge::platform().open_with_chooser(Path::new(&path))
}

/// Validates the explicit "Other…" program chosen for Open With. Only an
/// absolute, existing executable file is accepted (never a bare command or
/// shell template).
fn validate_program_path(program: &str, path: &str) -> Result<(), KestrelError> {
    let trimmed = program.trim();
    if trimmed.is_empty()
        || trimmed != program
        || trimmed.len() > 4096
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err(KestrelError::invalid_input(
            "Choose a valid program executable.",
        ));
    }
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("A path is required."));
    }
    let program_path = Path::new(trimmed);
    if !program_path.is_absolute() || !program_path.is_file() {
        return Err(KestrelError::not_found(
            "The selected program was not found. Choose an executable file.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let executable = program_path
            .metadata()
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false);
        if !executable {
            return Err(KestrelError::invalid_input(
                "The selected file is not an executable program.",
            ));
        }
    }
    #[cfg(windows)]
    {
        let extension = program_path
            .extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if !matches!(extension.as_str(), "exe" | "com" | "bat" | "cmd") {
            return Err(KestrelError::invalid_input(
                "Choose an executable program (.exe, .com, .bat or .cmd).",
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn open_with_program(program: String, path: String) -> Result<(), KestrelError> {
    validate_program_path(&program, &path)?;
    crate::platform_bridge::platform().open_with_program(Path::new(&program), Path::new(&path))
}

#[tauri::command]
pub async fn list_new_templates() -> Vec<NewTemplate> {
    tokio::task::spawn_blocking(|| {
        #[cfg(windows)]
        {
            kestrel_platform_win::list_new_templates()
        }
        #[cfg(target_os = "linux")]
        {
            kestrel_platform_linux::list_new_templates()
        }
        #[cfg(target_os = "macos")]
        {
            kestrel_platform_macos::list_new_templates()
        }
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        {
            Vec::new()
        }
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub fn open_native_properties(
    window: WebviewWindow,
    path: String,
    page: Option<String>,
) -> Result<(), KestrelError> {
    let owner = crate::platform_bridge::window_hwnd(&window);
    crate::platform_bridge::platform().open_native_properties(
        Path::new(&path),
        page.as_deref(),
        owner,
    )
}

/// Line-based safe update of a folder's `desktop.ini` IconResource entry.
/// Preserves unrelated sections and keys; never used implicitly.
#[tauri::command]
pub async fn apply_desktop_ini_icon(folder: String, icon_path: String) -> Result<(), KestrelError> {
    tokio::task::spawn_blocking(move || apply_desktop_ini_icon_blocking(folder, icon_path))
        .await
        .map_err(|error| {
            KestrelError::internal("Desktop.ini update task failed.").with_detail(error.to_string())
        })?
}

fn apply_desktop_ini_icon_blocking(folder: String, icon_path: String) -> Result<(), KestrelError> {
    if icon_path.contains(['\r', '\n', '\0']) {
        return Err(KestrelError::invalid_input(
            "The icon path contains invalid characters.",
        ));
    }
    let folder_path = Path::new(&folder);
    if !folder_path.is_dir() {
        return Err(KestrelError::not_found("The folder could not be found.").with_location(folder));
    }
    let icon = Path::new(&icon_path);
    if !icon.is_file() {
        return Err(
            KestrelError::not_found("The icon file could not be found.").with_location(icon_path)
        );
    }
    let ini_path = folder_path.join("desktop.ini");
    let existing = std::fs::read_to_string(&ini_path).unwrap_or_default();
    let mut lines: Vec<String> = existing.lines().map(str::to_string).collect();
    let entry = format!("IconResource={},0", icon_path);
    let mut in_shell_class = false;
    let mut section_found = false;
    let mut replaced = false;
    for line in &mut lines {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_shell_class = trimmed.eq_ignore_ascii_case("[.ShellClassInfo]");
            if in_shell_class {
                section_found = true;
            }
            continue;
        }
        if in_shell_class && trimmed.to_ascii_lowercase().starts_with("iconresource=") {
            *line = entry.clone();
            replaced = true;
        }
    }
    if !replaced {
        if !section_found {
            if !lines.is_empty()
                && lines
                    .last()
                    .map(|line| !line.trim().is_empty())
                    .unwrap_or(false)
            {
                lines.push(String::new());
            }
            lines.push("[.ShellClassInfo]".to_string());
        }
        let mut insert_at = lines
            .iter()
            .position(|line| line.trim().eq_ignore_ascii_case("[.ShellClassInfo]"))
            .map(|index| index + 1)
            .unwrap_or(lines.len());
        while insert_at < lines.len()
            && !lines[insert_at].trim().is_empty()
            && !lines[insert_at].trim().starts_with('[')
        {
            insert_at += 1;
        }
        lines.insert(insert_at, entry);
    }
    let mut content = lines.join("\r\n");
    content.push_str("\r\n");
    std::fs::write(&ini_path, content)
        .map_err(|error| KestrelError::from_io(&error, Some(&ini_path)))?;
    #[cfg(windows)]
    {
        kestrel_platform_win::set_windows_attributes(&ini_path, 0x2 | 0x4)?;
        let folder_attrs = kestrel_platform_win::get_windows_attributes(folder_path).unwrap_or(0);
        let _ = kestrel_platform_win::set_windows_attributes(folder_path, folder_attrs | 0x1);
    }
    Ok(())
}

#[tauri::command]
pub fn remove_desktop_ini_icon(folder: String) -> Result<(), KestrelError> {
    let folder_path = Path::new(&folder);
    let ini_path = folder_path.join("desktop.ini");
    let Ok(existing) = std::fs::read_to_string(&ini_path) else {
        return Ok(());
    };
    let mut in_shell_class = false;
    let mut lines = Vec::new();
    for line in existing.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_shell_class = trimmed.eq_ignore_ascii_case("[.ShellClassInfo]");
            lines.push(line.to_string());
            continue;
        }
        if in_shell_class && trimmed.to_ascii_lowercase().starts_with("iconresource=") {
            continue;
        }
        lines.push(line.to_string());
    }
    let mut content = lines.join("\r\n");
    content.push_str("\r\n");
    std::fs::write(&ini_path, content)
        .map_err(|error| KestrelError::from_io(&error, Some(&ini_path)))?;
    Ok(())
}

pub(crate) fn apply_settings_side_effects(state: &AppState, updated: &Settings) {
    state.operations.set_default_transfer_flags(TransferFlags {
        preserve_timestamps: updated.operations.preserve_timestamps,
        verify_copy: updated.operations.verify_copy,
    });
    state.search.handle_settings_changed();
    state.shell_menu_cache.clear();
}

#[tauri::command]
pub async fn update_settings(
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, KestrelError> {
    let updated = state.store.update(settings)?;
    apply_settings_side_effects(&state, &updated);
    let nearby = Arc::clone(&state.nearby);
    let config_settings = updated.clone();
    if let Err(error) = nearby.apply_settings(&config_settings).await {
        tracing::warn!(%error, "could not apply Nearby Transfer settings");
    }
    Ok(updated)
}

#[tauri::command]
pub async fn reset_settings(
    state: State<'_, AppState>,
    section: Option<String>,
) -> Result<Settings, KestrelError> {
    let updated = state.store.reset(section)?;
    apply_settings_side_effects(&state, &updated);
    let nearby = Arc::clone(&state.nearby);
    let config_settings = updated.clone();
    if let Err(error) = nearby.apply_settings(&config_settings).await {
        tracing::warn!(%error, "could not apply Nearby Transfer settings");
    }
    Ok(updated)
}

#[tauri::command]
pub fn export_diagnostics_command(
    state: State<'_, AppState>,
) -> Result<DiagnosticsResult, KestrelError> {
    let settings = state.store.get();
    export_diagnostics(&state.paths, &settings)
}

#[tauri::command]
pub fn spike_extract_icon(path: String, size: u32) -> Result<IconImage, KestrelError> {
    platform_extract_icon(Path::new(&path), size)
}

#[tauri::command]
pub fn spike_list_context_menu(
    paths: Vec<String>,
    background_dir: Option<String>,
) -> Result<Vec<ShellVerb>, KestrelError> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let background = background_dir.map(PathBuf::from);
    platform_enumerate_menu(&paths, background.as_deref())
}

#[tauri::command]
pub fn spike_invoke_context_menu(
    paths: Vec<String>,
    background_dir: Option<String>,
    command_id: u32,
) -> Result<(), KestrelError> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let background = background_dir.map(PathBuf::from);
    platform_invoke_menu(&paths, background.as_deref(), command_id)
}

/// Streams a directory in batches over a Tauri IPC channel.
///
/// Cancellation is cooperative: `spike_cancel_stream(request_id)` flips the
/// shared flag polled between entries. The final batch carries `isFinal=true`.
#[tauri::command]
pub async fn spike_stream_directory(
    state: State<'_, AppState>,
    path: String,
    request_id: String,
    batch_size: usize,
    on_batch: Channel<DirBatchEvent>,
) -> Result<StreamSummary, KestrelError> {
    if request_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("requestId must not be empty."));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancel_flags
        .lock()
        .insert(request_id.clone(), Arc::clone(&cancel));

    let directory = PathBuf::from(path);
    let options = StreamOptions {
        batch_size: batch_size.clamp(1, 5000),
        max_items: None,
    };
    let request_for_task = request_id.clone();
    let cancel_for_task = Arc::clone(&cancel);
    let channel = on_batch.clone();

    let result = tokio::task::spawn_blocking(move || {
        stream_directory(
            &directory,
            &options,
            &|| cancel_for_task.load(Ordering::SeqCst),
            |batch, is_final| {
                channel
                    .send(DirBatchEvent {
                        request_id: request_for_task.clone(),
                        items: batch,
                        is_final,
                    })
                    .is_ok()
            },
        )
    })
    .await
    .map_err(|e| {
        KestrelError::internal("Directory stream task failed.").with_detail(e.to_string())
    })?;

    state.cancel_flags.lock().remove(&request_id);
    result
}

fn platform_start_drag_out(
    window: &tauri::WebviewWindow,
    paths: &[PathBuf],
    allow_move: bool,
) -> Result<String, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one local path to drag.",
        ));
    }
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| {
            KestrelError::internal("Unable to resolve the window handle.")
                .with_detail(e.to_string())
        })?;
        let effect =
            kestrel_platform_win::start_drag_out_with_effects(paths, hwnd.0 as usize, allow_move)?;
        Ok(match effect {
            1 => "copy".to_string(),
            2 => "move".to_string(),
            0 => "cancelled".to_string(),
            other => format!("effect:{other}"),
        })
    }
    #[cfg(target_os = "linux")]
    {
        let gtk_window = window.gtk_window().map_err(|e| {
            KestrelError::internal("Unable to resolve the GTK window.").with_detail(e.to_string())
        })?;
        // Tauri runs synchronous commands on the main thread, which GTK requires.
        kestrel_platform_linux::start_drag_out_with_effects(&gtk_window, paths, allow_move)?;
        Ok("started".to_string())
    }
    #[cfg(target_os = "macos")]
    {
        for path in paths {
            if !path.exists() {
                return Err(
                    KestrelError::not_found("The selected item no longer exists.")
                        .with_location(path.display().to_string()),
                );
            }
        }
        let options = drag::Options {
            mode: if allow_move {
                drag::DragMode::Move
            } else {
                drag::DragMode::Copy
            },
            ..drag::Options::default()
        };
        drag::start_drag(
            window,
            drag::DragItem::Files(paths.to_vec()),
            drag::Image::Raw(include_bytes!("../icons/32x32.png").to_vec()),
            |_result, _position| {},
            options,
        )
        .map_err(|error| {
            KestrelError::internal("Could not start the native macOS drag.")
                .with_detail(error.to_string())
        })?;
        Ok("started".to_string())
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = (window, paths, allow_move);
        Err(KestrelError::unsupported(
            "Drag-out is supported on Windows, Linux and macOS only.",
        ))
    }
}

/// Runs a native OS drag-out for local paths. On Windows this blocks in the OLE
/// drag loop and returns the drop effect (`copy`, `move`, `cancelled`); on Linux
/// GTK starts the drag and returns `started` immediately.
#[tauri::command]
pub fn spike_start_drag_out(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<String, KestrelError> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    platform_start_drag_out(&window, &paths, false)
}

/// Phase 4 typed drag-out bridge. `allow_move` advertises copy+move to the OS
/// drag session (source cleanup is wired to the Phase 5 operation engine).
#[tauri::command]
pub fn start_drag_out(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
    allow_move: Option<bool>,
) -> Result<String, KestrelError> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    platform_start_drag_out(&window, &paths, allow_move.unwrap_or(false))
}

/// Reads files + cut/copy state from the OS clipboard (Phase 4, 4.05).
#[tauri::command]
pub async fn get_clipboard_files() -> Result<ClipboardPayload, KestrelError> {
    tokio::task::spawn_blocking(|| {
        #[cfg(windows)]
        {
            kestrel_platform_win::get_clipboard_payload()
        }
        #[cfg(target_os = "linux")]
        {
            kestrel_platform_linux::get_clipboard_payload()
        }
        #[cfg(target_os = "macos")]
        {
            kestrel_platform_macos::get_clipboard_payload()
        }
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        {
            Err(KestrelError::unsupported(
                "Clipboard interop is supported on Windows, Linux and macOS only.",
            ))
        }
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Clipboard read task failed.").with_detail(error.to_string())
    })?
}

/// Writes files + cut/copy state to the OS clipboard (Phase 4, 4.05).
#[tauri::command]
pub async fn set_clipboard_files(payload: ClipboardPayload) -> Result<(), KestrelError> {
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        {
            kestrel_platform_win::set_clipboard_payload(&payload)
        }
        #[cfg(target_os = "linux")]
        {
            kestrel_platform_linux::set_clipboard_payload(&payload)
        }
        #[cfg(target_os = "macos")]
        {
            kestrel_platform_macos::set_clipboard_payload(&payload)
        }
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        {
            let _ = payload;
            Err(KestrelError::unsupported(
                "Clipboard interop is supported on Windows, Linux and macOS only.",
            ))
        }
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Clipboard write task failed.").with_detail(error.to_string())
    })?
}

/// Returns a stable volume identifier for a path (Phase 4 drag modifiers).
#[tauri::command]
pub fn get_volume_key(path: String) -> Result<String, KestrelError> {
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("A path is required."));
    }
    #[cfg(windows)]
    {
        Ok(kestrel_platform_win::volume_key(Path::new(&path)))
    }
    #[cfg(target_os = "linux")]
    {
        Ok(kestrel_platform_linux::volume_key(Path::new(&path)))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(kestrel_platform_macos::volume_key(Path::new(&path)))
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = path;
        Err(KestrelError::unsupported(
            "Volume detection is supported on Windows, Linux and macOS only.",
        ))
    }
}

#[tauri::command]
pub fn spike_cancel_stream(state: State<'_, AppState>, request_id: String) -> bool {
    if let Some(flag) = state.cancel_flags.lock().get(&request_id) {
        flag.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

// ---------------------------------------------------------------------------
// Phase 2 browser commands: local browsing, navigation, tabs/windows, session
// ---------------------------------------------------------------------------

fn platform_open_with_default_app(path: &Path) -> Result<(), KestrelError> {
    crate::platform_bridge::platform().open_with_default(path)
}

fn platform_list_roots() -> Vec<RootInfo> {
    crate::platform_bridge::platform().list_roots()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryBatchEvent {
    pub request_id: String,
    pub entries: Vec<Entry>,
    pub is_final: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserBootstrap {
    pub platform: String,
    pub home: String,
    pub standard_locations: Vec<StandardLocation>,
    pub roots: Vec<RootInfo>,
    pub favorites: Vec<FavoriteItem>,
    pub recents: Vec<RecentItem>,
    pub session: Option<WindowSession>,
}

/// Probes a recent item's existence without letting network/removable paths
/// block a UI-adjacent call. Returns `None` when the path is on a share or
/// non-fixed volume (the UI treats unknown as present rather than missing).
fn recent_path_exists(path: &str) -> Option<bool> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Some(false);
    }
    let path = Path::new(trimmed);
    #[cfg(windows)]
    if !kestrel_platform_win::is_fixed_local_path(path) {
        return None;
    }
    #[cfg(not(windows))]
    {
        if trimmed.starts_with("//")
            || trimmed.contains("/gvfs/")
            || trimmed.starts_with("/run/user/")
            || trimmed.starts_with("/net/")
        {
            return None;
        }
    }
    Some(path.exists())
}

fn recents_with_existence(items: Vec<RecentItem>) -> Vec<RecentItem> {
    items
        .into_iter()
        .map(|mut item| {
            item.exists = recent_path_exists(&item.path);
            item
        })
        .collect()
}

#[tauri::command]
pub fn get_browser_bootstrap(state: State<'_, AppState>, window_label: String) -> BrowserBootstrap {
    // This command runs on the UI thread: keep it strictly to in-memory state
    // and cheap environment lookups. Recent existence checks and drive/root
    // enumeration are hydrated asynchronously via `get_recents` and
    // `get_browser_roots` so an unreachable share/WSL path or slow drive can
    // never hold the startup loader.
    // "Restore previous session" gates the main window's startup restore; secondary
    // windows created during this run always receive their freshly seeded session.
    let restore_enabled = state.store.get().general.restore_session;
    let session = if window_label == "main" && !restore_enabled {
        None
    } else {
        state.browser.session_for(&window_label)
    };
    BrowserBootstrap {
        platform: std::env::consts::OS.to_string(),
        home: path_rules::home_dir().unwrap_or_default(),
        standard_locations: standard_locations(),
        roots: Vec::new(),
        favorites: state.browser.favorites(),
        recents: state.browser.recents(),
        session,
    }
}

/// Enumerates drive/mount roots off the UI thread; the browser store hydrates
/// them after first paint so slow or disconnected drives never delay startup.
#[tauri::command]
pub async fn get_browser_roots() -> Vec<RootInfo> {
    tokio::task::spawn_blocking(platform_list_roots)
        .await
        .unwrap_or_default()
}

/// Normalizes user-entered path text (including `~`, `file://`, Windows
/// separators, archive URIs and archive files) and validates that it points to
/// an existing folder or archive.
#[tauri::command]
pub fn resolve_path_input(
    state: State<'_, AppState>,
    input: String,
) -> Result<LocationRef, KestrelError> {
    let mut effective = input.trim().to_string();
    let raw_lower = effective.to_ascii_lowercase();
    if raw_lower.starts_with("shell:") {
        let Some(alias) = kestrel_core::phase14::resolve_shell_alias(&effective) else {
            return Err(KestrelError::invalid_input(
                "Unknown shell: location. Try shell:Downloads, shell:Documents, shell:Desktop, shell:Home, shell:ThisPC or shell:Network.",
            ));
        };
        effective = alias;
    } else if let Some(expanded) =
        kestrel_core::phase14::expand_env_vars(&effective, |name| std::env::var(name).ok())
    {
        effective = expanded;
    }
    let trimmed = effective.trim();
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.is_empty() || lower == "home" {
        return Ok(LocationRef::home());
    }
    if matches!(lower.as_str(), "desktop" | "documents" | "downloads") {
        let location = path_rules::standard_location(&lower)
            .ok_or_else(|| KestrelError::not_found("That standard folder could not be located."))?;
        let path = Path::new(&location.path);
        let meta = std::fs::metadata(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
        if meta.is_dir() {
            return Ok(LocationRef::local(location.path));
        }
        return Err(
            KestrelError::not_found("That standard folder does not exist.")
                .with_location(path.display().to_string()),
        );
    }
    if trimmed
        .to_ascii_lowercase()
        .starts_with("kestrel://volume/")
    {
        let location = LocationRef::parse_uri(trimmed)
            .ok_or_else(|| KestrelError::invalid_input("The volume location URI is not valid."))?;
        if location.provider != ProviderKind::Volume {
            return Err(KestrelError::invalid_input(
                "The location URI is not a volume path.",
            ));
        }
        let (session, inner) = state
            .volume
            .session_for_location(&location)
            .map_err(|error| error.to_kestrel())?;
        return Ok(session.location(&inner));
    }
    if trimmed.starts_with("kestrel://archive/") {
        let location = LocationRef::parse_uri(trimmed)
            .ok_or_else(|| KestrelError::invalid_input("The archive location URI is not valid."))?;
        if location.provider != ProviderKind::Archive {
            return Err(KestrelError::invalid_input(
                "The location URI is not an archive path.",
            ));
        }
        let archive_path = kestrel_archive::ArchivePath::parse(&location.path)?;
        let outer = Path::new(&archive_path.archives[0]);
        if !outer.is_file() {
            return Err(
                KestrelError::not_found("The archive file could not be found.")
                    .with_location(outer.display().to_string()),
            );
        }
        return Ok(kestrel_archive::archive_location(&archive_path));
    }
    if matches!(lower.as_str(), "computer" | "this pc" | "thispc" | "pc") {
        let title = if platform_bridge::platform().capabilities().platform == "windows" {
            "This PC"
        } else {
            "Computer"
        };
        return Ok(LocationRef::new(ProviderKind::Computer, "", title));
    }
    if lower == "network" {
        return Ok(LocationRef::new(ProviderKind::Network, "", "Network"));
    }
    // Network input (UNC path or GVFS URI) resolves to a local path that can be
    // browsed/operated on; Linux mounts GVFS shares on demand.
    if kestrel_core::phase10::is_network_uri(trimmed) || kestrel_core::phase10::is_unc_path(trimmed)
    {
        let connection = platform_bridge::platform().resolve_network_input(trimmed)?;
        return Ok(LocationRef::new(
            ProviderKind::Local,
            connection.local_path,
            connection.display,
        ));
    }
    let normalized = path_rules::normalize_local_path(trimmed)?;
    let path = Path::new(&normalized);
    let meta = std::fs::metadata(path).map_err(|e| KestrelError::from_io(&e, Some(path)))?;
    if !meta.is_dir() {
        let file_name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if meta.is_file()
            && (kestrel_archive::is_archive_name(&file_name)
                || kestrel_archive::detect_format(path).is_supported())
        {
            let archive_path = kestrel_archive::ArchivePath::root(normalized);
            return Ok(kestrel_archive::archive_location(&archive_path));
        }
        return Err(
            KestrelError::new(ErrorCode::NotADirectory, "The location is not a folder.")
                .with_location(normalized),
        );
    }
    Ok(LocationRef::local(normalized))
}

#[tauri::command]
pub fn local_parent_location(location: LocationRef) -> Option<LocationRef> {
    if location.provider != ProviderKind::Local {
        return None;
    }
    path_rules::local_parent(&location.path).map(LocationRef::local)
}

/// Streams a local folder as `Entry` batches over a Tauri IPC channel.
#[tauri::command]
pub async fn list_directory_stream(
    state: State<'_, AppState>,
    request_id: String,
    path: String,
    batch_size: usize,
    on_batch: Channel<DirEntryBatchEvent>,
) -> Result<StreamSummary, KestrelError> {
    if request_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("requestId must not be empty."));
    }
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("The path is empty."));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancel_flags
        .lock()
        .insert(request_id.clone(), Arc::clone(&cancel));
    let directory = PathBuf::from(path);
    let options = StreamOptions {
        batch_size: batch_size.clamp(1, 5000),
        max_items: None,
    };
    let request_for_task = request_id.clone();
    let cancel_for_task = Arc::clone(&cancel);
    let channel = on_batch.clone();
    let content = Arc::clone(&state.content);
    let portable_sync = state.store.get().tags.portable_sync;
    let result = tokio::task::spawn_blocking(move || {
        let dir_for_convert = directory.clone();
        stream_directory(
            &directory,
            &options,
            &|| cancel_for_task.load(Ordering::SeqCst),
            |batch, is_final| {
                let paths: Vec<String> = batch.iter().map(|entry| entry.path.clone()).collect();
                let tag_map = content.tags_for_paths(&paths, portable_sync);
                let comment_map = content.comments_for_paths(&paths);
                let folder_paths: Vec<String> = batch
                    .iter()
                    .filter(|entry| entry.kind == kestrel_fs_local::StreamEntryKind::Folder)
                    .map(|entry| entry.path.clone())
                    .collect();
                let custom_map = content.folder_customizations_for_paths(&folder_paths);
                let entries = batch
                    .into_iter()
                    .map(|entry| {
                        let mut converted = streamed_to_entry(&dir_for_convert, entry);
                        let id = converted.id.as_str().to_string();
                        if let Some(tags) = tag_map.get(&id) {
                            if !tags.is_empty() {
                                converted.tags =
                                    Some(tags.iter().map(|tag| tag.name.clone()).collect());
                            }
                        }
                        if let Some(comment) = comment_map.get(&id) {
                            converted.comments = Some(comment.clone());
                        }
                        if let Some(custom) = custom_map.get(&id) {
                            converted.folder_color = custom.color.clone();
                            converted.folder_label = custom.label.clone();
                        }
                        // Phase 11: annotate shortcuts/aliases in local listings.
                        let maybe_link = converted.kind == EntryKind::Symlink
                            || matches!(
                                converted.extension.as_deref(),
                                Some("lnk" | "desktop" | "url")
                            );
                        if maybe_link {
                            if let Some(link) =
                                crate::links_bridge::inspect_link(Path::new(converted.id.as_str()))
                            {
                                if link.kind != kestrel_core::LinkKind::Symlink {
                                    converted.kind = EntryKind::Alias;
                                    converted.kind_label = Some(link.kind.label().to_string());
                                    converted.is_symlink = true;
                                }
                                converted.link = Some(link);
                            }
                        }
                        if converted.kind == EntryKind::File {
                            if let Some(meta) =
                                content.cached_metadata(&id, converted.modified_ms, converted.size)
                            {
                                apply_metadata_to_entry(&mut converted, &meta);
                            }
                        }
                        converted
                    })
                    .collect();
                channel
                    .send(DirEntryBatchEvent {
                        request_id: request_for_task.clone(),
                        entries,
                        is_final,
                    })
                    .is_ok()
            },
        )
    })
    .await
    .map_err(|e| {
        KestrelError::internal("Directory stream task failed.").with_detail(e.to_string())
    })?;
    state.cancel_flags.lock().remove(&request_id);
    result
}

#[tauri::command]
pub fn cancel_stream(state: State<'_, AppState>, request_id: String) -> bool {
    if let Some(flag) = state.cancel_flags.lock().get(&request_id) {
        flag.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

#[tauri::command]
pub async fn list_child_folders(
    path: String,
    show_hidden: bool,
) -> Result<Vec<ChildFolder>, KestrelError> {
    tokio::task::spawn_blocking(move || list_child_folders_impl(Path::new(&path), show_hidden, 500))
        .await
        .map_err(|e| {
            KestrelError::internal("Folder listing task failed.").with_detail(e.to_string())
        })?
}

/// Opens a local item with the default OS application and records it in recents.
#[tauri::command]
pub async fn open_item(state: State<'_, AppState>, path: String) -> Result<(), KestrelError> {
    let path_buf = PathBuf::from(&path);
    tokio::task::spawn_blocking(move || platform_open_with_default_app(&path_buf))
        .await
        .map_err(|error| {
            KestrelError::internal("Open item task failed.").with_detail(error.to_string())
        })??;
    let settings = state.store.get();
    if settings.recents.track_recent_files {
        let name = path_rules::display_name_for_path(&path);
        let browser = Arc::clone(&state.browser);
        let recent_path = path.clone();
        let _ = tokio::task::spawn_blocking(move || {
            if let Err(error) = browser.add_recent("file", &recent_path, &name) {
                tracing::warn!(%error, "could not record recent file");
            }
        })
        .await;
    }
    Ok(())
}

#[tauri::command]
pub fn get_favorites(state: State<'_, AppState>) -> Vec<FavoriteItem> {
    state.browser.favorites()
}

#[tauri::command]
pub fn set_favorites(
    state: State<'_, AppState>,
    items: Vec<FavoriteItem>,
) -> Result<Vec<FavoriteItem>, KestrelError> {
    state.browser.set_favorites(items)
}

#[tauri::command]
pub async fn get_recents(state: State<'_, AppState>) -> Result<Vec<RecentItem>, KestrelError> {
    let browser = Arc::clone(&state.browser);
    tokio::task::spawn_blocking(move || recents_with_existence(browser.recents()))
        .await
        .map_err(|error| {
            KestrelError::internal("Recent items task failed.").with_detail(error.to_string())
        })
}

#[tauri::command]
pub async fn record_recent(
    state: State<'_, AppState>,
    kind: String,
    path: String,
    name: String,
) -> Result<Vec<RecentItem>, KestrelError> {
    let track = state.store.get().recents.track_recent_files;
    let browser = Arc::clone(&state.browser);
    tokio::task::spawn_blocking(move || {
        if !track {
            return Ok(recents_with_existence(browser.recents()));
        }
        let items = browser.add_recent(&kind, &path, &name)?;
        Ok(recents_with_existence(items))
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Recent items task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn remove_recent(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<RecentItem>, KestrelError> {
    let browser = Arc::clone(&state.browser);
    tokio::task::spawn_blocking(move || {
        let items = browser.remove_recent(&path)?;
        Ok(recents_with_existence(items))
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Recent items task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn clear_recents(state: State<'_, AppState>) -> Result<Vec<RecentItem>, KestrelError> {
    let browser = Arc::clone(&state.browser);
    tokio::task::spawn_blocking(move || {
        browser.clear_recents()?;
        Ok(Vec::new())
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Recent items task failed.").with_detail(error.to_string())
    })?
}

/// Replaces the set of watched folders for a window (each local tab folder).
#[tauri::command]
pub async fn set_watched_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    window_label: String,
    paths: Vec<String>,
) -> Result<(), KestrelError> {
    let label_for_task = window_label.clone();
    let handles = tokio::task::spawn_blocking(move || {
        let mut handles: Vec<Box<dyn WatchHandle>> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for path in paths.into_iter().take(24) {
            if path.is_empty() || !seen.insert(path.clone()) {
                continue;
            }
            if !Path::new(&path).is_dir() {
                continue;
            }
            let emit_label = label_for_task.clone();
            let app_for_cb = app.clone();
            let network_path = if cfg!(windows) {
                path.starts_with(r"\\")
            } else {
                path.contains("/gvfs/")
            };
            let watched = if network_path {
                // Network/UNC/GVFS FUSE folders use the bounded polling fallback.
                watch_directory_polling(
                    LocationRef::local(&path),
                    Duration::from_secs(2),
                    move |event| {
                        let _ = app_for_cb.emit_to(&emit_label, "directory-changed", &event);
                    },
                )
            } else {
                watch_directory(
                    LocationRef::local(&path),
                    Duration::from_millis(150),
                    move |event| {
                        let _ = app_for_cb.emit_to(&emit_label, "directory-changed", &event);
                    },
                )
            };
            match watched {
                Ok(handle) => handles.push(handle),
                Err(error) => tracing::warn!(%error, path = %path, "could not watch folder"),
            }
        }
        handles
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Folder watcher task failed.").with_detail(error.to_string())
    })?;
    let mut registry = state.watchers.lock();
    let old = registry.remove(&window_label);
    drop(old);
    registry.insert(window_label, handles);
    Ok(())
}

fn build_kestrel_window(app: &AppHandle, label: &str) -> Result<(), KestrelError> {
    // Match `--bg-app` until the shell paints; windows stay hidden until the
    // frontend calls `show_window_ready` so WebView2 never flashes as a white
    // box at the default position before saved window state is restored.
    let background = tauri::window::Color(0xe7, 0xe9, 0xed, 0xff);
    #[cfg(target_os = "macos")]
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Kestrel")
        .inner_size(1280.0, 800.0)
        .min_inner_size(720.0, 520.0)
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .visible(false)
        .focused(false)
        .background_color(background)
        .center();
    #[cfg(not(target_os = "macos"))]
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Kestrel")
        .inner_size(1280.0, 800.0)
        .min_inner_size(720.0, 520.0)
        .decorations(false)
        .visible(false)
        .focused(false)
        .background_color(background)
        .center();
    let window = builder.build().map_err(|e| {
        KestrelError::internal("Unable to create a new window.").with_detail(e.to_string())
    })?;
    crate::schedule_window_reveal_fallback(window);
    Ok(())
}

/// Opens a new browser window, optionally seeded with an initial location.
/// Async so the native window is built off the main thread (a synchronous
/// command blocks the event loop that WebView2 window creation needs).
#[tauri::command]
pub async fn create_kestrel_window(
    app: AppHandle,
    state: State<'_, AppState>,
    location: Option<LocationRef>,
) -> Result<String, KestrelError> {
    let now = crate::browser_data::now_ms();
    let seq = WINDOW_COUNTER.fetch_add(1, Ordering::SeqCst);
    let label = format!("win-{now}-{seq}");
    let location = location.unwrap_or_else(|| {
        let requested = state.store.get().general.new_window_location;
        if requested == "home" {
            return LocationRef::home();
        }
        standard_locations()
            .into_iter()
            .find(|item| item.id == requested)
            .map(|item| LocationRef::local(item.path))
            .unwrap_or_else(LocationRef::home)
    });
    let title = if location.provider == ProviderKind::Home {
        "Home".to_string()
    } else if location.provider == ProviderKind::Recents {
        "Recents".to_string()
    } else {
        path_rules::display_name_for_path(&location.path)
    };
    let session = WindowSession {
        tabs: vec![TabSession {
            location: location.clone(),
            title,
            history: vec![HistoryEntrySession {
                location,
                selection: Vec::new(),
                anchor_id: None,
            }],
            history_index: 0,
            active_view: None,
            pane: None,
            pinned: false,
        }],
        active_tab_index: 0,
        split: None,
    };
    state.browser.save_session(&label, session)?;
    build_kestrel_window(&app, &label)?;
    Ok(label)
}

/// Restores extra saved windows at startup (main window restores itself).
pub fn restore_saved_windows(app: &AppHandle) {
    let state = app.state::<AppState>();
    if !state.store.get().general.restore_session {
        return;
    }
    let labels = state.browser.session_labels();
    for label in labels.into_iter().filter(|label| label != "main").take(8) {
        if let Err(error) = build_kestrel_window(app, &label) {
            tracing::warn!(%error, %label, "could not restore saved window");
        }
    }
}

#[tauri::command]
pub fn save_window_session(
    state: State<'_, AppState>,
    window_label: String,
    session: WindowSession,
) -> Result<(), KestrelError> {
    if window_label.trim().is_empty() {
        return Err(KestrelError::invalid_input("Window label is empty."));
    }
    state.browser.save_session(&window_label, session)
}

/// Closes a window after clearing its watchers. Secondary windows are removed
/// from the saved session; closing the main window keeps its saved tabs so the
/// next launch restores the session ("Restore previous session", item 2.16).
#[tauri::command]
pub fn close_window_session(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), KestrelError> {
    let label = window.label().to_string();
    if label != "main" {
        state.browser.remove_session(&label);
    }
    state.watchers.lock().remove(&label);
    let _ = window.destroy();
    Ok(())
}

/// Merges all other windows' tabs into `keep_label`, closes them and returns
/// the merged session.
#[tauri::command]
pub fn merge_all_windows(
    app: AppHandle,
    state: State<'_, AppState>,
    keep_label: String,
) -> Result<WindowSession, KestrelError> {
    let merged = state.browser.merge_all_windows(&keep_label);
    {
        let mut registry = state.watchers.lock();
        let others: Vec<String> = registry
            .keys()
            .filter(|label| label.as_str() != keep_label.as_str())
            .cloned()
            .collect();
        for label in others {
            registry.remove(&label);
        }
    }
    for (label, window) in app.webview_windows() {
        if label != keep_label {
            let _ = window.destroy();
        }
    }
    Ok(merged)
}

const ALLOWED_EXTERNAL_HOSTS: &[&str] = &[
    "kestrel.rajatmalik.dev",
    "www.kestrel.rajatmalik.dev",
    "rajatmalik.dev",
    "www.rajatmalik.dev",
    "github.com",
    "www.github.com",
    "linkedin.com",
    "www.linkedin.com",
    "twitter.com",
    "www.twitter.com",
    "x.com",
    "www.x.com",
    "medium.com",
    "www.medium.com",
    "codewithrajat.substack.com",
    "dev.to",
    "www.npmjs.com",
    "marketplace.visualstudio.com",
    "plugins.jetbrains.com",
    "apps.microsoft.com",
    "learn.microsoft.com",
    "7-zip.org",
    "www.7-zip.org",
];

const ALLOWED_MAILTO: &str = "mailto:contact@rajatmalik.dev";

/// Restricts `open_external_url` to trusted HTTPS hosts (developer portfolio,
/// profile links, GitHub, Microsoft Store/docs) and the developer email.
/// Prevents the webview from opening arbitrary URLs or schemes.
fn validate_external_url(raw: &str) -> Result<(), KestrelError> {
    if raw.len() > 2048
        || raw.trim() != raw
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(KestrelError::invalid_input("The link is not valid."));
    }
    if raw == ALLOWED_MAILTO {
        return Ok(());
    }
    let rest = raw
        .strip_prefix("https://")
        .ok_or_else(|| KestrelError::invalid_input("Only HTTPS links can be opened."))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(KestrelError::invalid_input("The link is not valid."));
    }
    let (host_part, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    if port.is_some_and(|value| value != "443") {
        return Err(KestrelError::invalid_input(
            "External links must use the standard HTTPS port.",
        ));
    }
    let host = host_part.to_ascii_lowercase();
    if !ALLOWED_EXTERNAL_HOSTS.contains(&host.as_str()) {
        return Err(
            KestrelError::invalid_input("This link host is not on the allowed list.")
                .with_detail(format!("host={host}")),
        );
    }
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), KestrelError> {
    validate_external_url(&url)?;
    crate::platform_open_url(&url).inspect_err(|error| {
        tracing::warn!(%error, %url, "could not open external link");
    })
}

#[tauri::command]
pub fn open_logs_folder(state: State<'_, AppState>) -> Result<(), KestrelError> {
    state
        .paths
        .ensure_dirs()
        .map_err(|error| KestrelError::from_io(&error, Some(&state.paths.log_dir)))?;
    crate::platform_open_default(&state.paths.log_dir)
}

/// Captures a frontend/UI error into the rotating logs and `ui-errors.log`.
#[tauri::command]
pub fn log_frontend_error(
    state: State<'_, AppState>,
    report: FrontendErrorReport,
) -> Result<(), KestrelError> {
    tracing::error!(
        source = %report.source,
        message = %report.message,
        detail = ?report.detail,
        context = ?report.context,
        "frontend error reported"
    );
    append_frontend_error(&state.paths.log_dir, &report).map(|_| ())
}

#[tauri::command]
pub async fn check_for_update(
    state: State<'_, AppState>,
) -> Result<UpdateCheckResult, KestrelError> {
    let update_settings = state.store.get().updates;
    let result =
        tokio::task::spawn_blocking(move || crate::updates::check_for_update(&update_settings))
            .await
            .map_err(|error| {
                KestrelError::internal("The update check task failed.")
                    .with_detail(error.to_string())
            })??;
    if result.status == "update_available" {
        let version = result
            .update
            .as_ref()
            .map(|update| update.version.clone())
            .unwrap_or_default();
        state
            .updates
            .set_pending(&result.repository, result.update.clone());
        tracing::info!(
            current = %result.current_version,
            available = %version,
            repository = %result.repository,
            channel = %result.channel,
            "update available on GitHub"
        );
    } else {
        state.updates.set_pending(&result.repository, None);
        tracing::info!(
            status = %result.status,
            repository = %result.repository,
            channel = %result.channel,
            "update check finished"
        );
    }
    if let Err(error) = state.store.modify(|next| {
        next.updates.last_checked_ms = Some(result.checked_at_ms);
    }) {
        tracing::warn!(%error, "could not persist the last update check time");
    }
    Ok(result)
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateDownloadResult, KestrelError> {
    let update_settings = state.store.get().updates;
    let service = Arc::clone(&state.updates);
    service.clear_download();
    let download_service = Arc::clone(&service);
    let paths = state.paths.clone();
    let app_handle = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        crate::updates::download_update(
            &update_settings,
            &download_service,
            &paths,
            &mut |progress| {
                let _ = app_handle.emit(crate::updates::progress_event_name(), &progress);
            },
        )
    })
    .await
    .map_err(|error| {
        KestrelError::internal("The update download task failed.").with_detail(error.to_string())
    })?;
    match &result {
        Ok(download) => {
            service.record_download(Path::new(&download.path), download.bytes, &download.sha256);
            tracing::info!(
                version = %download.version,
                path = %download.path,
                bytes = download.bytes,
                digest_verified = download.digest_verified,
                signature_verified = download.signature_verified,
                "update downloaded"
            );
        }
        Err(error) => tracing::warn!(%error, "update download failed"),
    }
    result
}

#[tauri::command]
pub fn install_update(state: State<'_, AppState>, path: String) -> Result<(), KestrelError> {
    let updates_dir = state.paths.updates_dir();
    let resolved = state
        .updates
        .resolve_verified_download(&updates_dir, Path::new(&path))?;
    if let Err(error) = crate::updates::launch_installer(&resolved) {
        tracing::error!(%error, path = %resolved.display(), "failed to launch update installer");
        return Err(error);
    }
    state.updates.clear_download();
    tracing::info!(path = %resolved.display(), "update installer launched");
    Ok(())
}

#[tauri::command]
pub fn open_store_updates() -> Result<(), KestrelError> {
    crate::updates::open_store_updates().inspect_err(|error| {
        tracing::warn!(%error, "could not open Microsoft Store updates");
    })
}

// ---------------------------------------------------------------------------
// Phase 7 — preview framework, cache management and Quick Actions v1
// ---------------------------------------------------------------------------

/// Serializable cache summary shown in Settings → Preview.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCacheStatus {
    pub thumbnail_bytes: u64,
    pub thumbnail_files: u64,
    pub preview_bytes: u64,
    pub preview_entries: u64,
    pub memory_entries: u64,
    pub memory_bytes: u64,
    pub memory_cap_bytes: u64,
    pub total_bytes: u64,
    pub limit_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCacheClearSummary {
    pub removed_bytes: u64,
    pub removed_files: u64,
}

fn preview_options_from_settings(settings: &Settings) -> PreviewOptions {
    let libreoffice_path = if settings.preview.office_libreoffice_adapter {
        let trimmed = settings.preview.libreoffice_path.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    } else {
        None
    };
    PreviewOptions {
        max_text_bytes: 2 * 1024 * 1024,
        office_builtin_extraction: settings.preview.office_builtin_extraction,
        libreoffice_path,
    }
}

fn preview_cache_limit_bytes(settings: &Settings) -> u64 {
    u64::from(settings.preview.thumbnail_cache_limit_mb).saturating_mul(1024 * 1024)
}

pub(crate) fn map_preview_error(error: kestrel_preview::PreviewError) -> KestrelError {
    let detail = error.detail.clone();
    let mapped = match error.code {
        "NOT_FOUND" => KestrelError::not_found(error.message),
        "ACCESS_DENIED" => KestrelError::access_denied(error.message),
        "INVALID_INPUT" => KestrelError::invalid_input(error.message),
        "UNSUPPORTED" | "TOO_LARGE" | "ENCRYPTED" | "CANCELLED" => {
            KestrelError::unsupported(error.message)
        }
        "CORRUPT" => KestrelError::invalid_input(error.message),
        _ => KestrelError::internal(error.message),
    };
    match detail {
        Some(detail) => mapped.with_detail(detail),
        None => mapped,
    }
}

/// Builds/fetches a preview for a local path. Errors are returned as typed
/// fallback documents (`unsupported`, `tooLarge`, `corrupt`, ...), not IPC errors.
#[tauri::command]
pub async fn get_preview(
    state: State<'_, AppState>,
    request_id: String,
    path: String,
) -> Result<PreviewDocument, KestrelError> {
    if request_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("Request id is empty."));
    }
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Preview path is empty."));
    }
    let flag = Arc::new(AtomicBool::new(false));
    state
        .cancel_flags
        .lock()
        .insert(request_id.clone(), Arc::clone(&flag));
    let service = Arc::clone(&state.previews);
    let archive = Arc::clone(&state.archive);
    let settings = state.store.get();
    let options = preview_options_from_settings(&settings);
    let limit = preview_cache_limit_bytes(&settings);
    let archive_entry = kestrel_archive::parse_archive_entry_id(&path);
    let volume_entry = path.starts_with("volume-entry:");
    let volume = Arc::clone(&state.volume);
    let staging_root = state.paths.cache_dir.join("volume-staging");
    let result = tokio::task::spawn_blocking(move || -> Result<PreviewDocument, KestrelError> {
        let cancel = || flag.load(Ordering::SeqCst);
        if volume_entry {
            return Ok(crate::phase15::preview_volume_entry(
                &volume,
                &path,
                &service,
                &options,
                limit,
                &cancel,
                &staging_root,
            ));
        }
        let target_path = if let Some((location_path, inner)) = archive_entry {
            let archive_path = kestrel_archive::ArchivePath::parse(&location_path)?;
            archive
                .extract_entry_to_temp(&archive_path, &inner, None)?
                .to_string_lossy()
                .to_string()
        } else {
            path.clone()
        };
        Ok(service.preview(&target_path, &options, &cancel, limit))
    })
    .await;
    state.cancel_flags.lock().remove(&request_id);
    result.map_err(|error| {
        KestrelError::internal("Preview task failed.").with_detail(error.to_string())
    })?
}

/// Requests cancellation for an in-flight preview request.
#[tauri::command]
pub fn cancel_preview(state: State<'_, AppState>, request_id: String) -> bool {
    if let Some(flag) = state.cancel_flags.lock().get(&request_id) {
        flag.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

#[tauri::command]
pub fn get_preview_cache_info(state: State<'_, AppState>) -> PreviewCacheStatus {
    let settings = state.store.get();
    let limit = preview_cache_limit_bytes(&settings);
    let preview = state.previews.cache_info(limit);
    let thumbnail_bytes = state.thumbnails.disk_bytes();
    let thumbnail_files = state.thumbnails.disk_entries();
    PreviewCacheStatus {
        thumbnail_bytes,
        thumbnail_files,
        preview_bytes: preview.preview_bytes,
        preview_entries: preview.preview_entries,
        memory_entries: preview.memory_entries,
        memory_bytes: preview.memory_bytes,
        memory_cap_bytes: preview.memory_cap_bytes,
        total_bytes: thumbnail_bytes.saturating_add(preview.preview_bytes),
        limit_bytes: limit,
    }
}

#[tauri::command]
pub fn clear_preview_cache(state: State<'_, AppState>) -> PreviewCacheClearSummary {
    let preview = state.previews.clear_cache();
    let (thumb_bytes, thumb_files) = state.thumbnails.clear();
    state.icons.clear();
    PreviewCacheClearSummary {
        removed_bytes: preview.removed_bytes.saturating_add(thumb_bytes),
        removed_files: preview.removed_files.saturating_add(thumb_files),
    }
}

#[tauri::command]
pub async fn rotate_image(
    state: State<'_, AppState>,
    path: String,
    direction: RotateDirection,
    mode: RotateMode,
) -> Result<RotateImageResult, KestrelError> {
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Image path is empty."));
    }
    let service = Arc::clone(&state.previews);
    tokio::task::spawn_blocking(move || service.rotate_image(&path, direction, mode))
        .await
        .map_err(|error| {
            KestrelError::internal("Image rotate task failed.").with_detail(error.to_string())
        })?
        .map_err(map_preview_error)
}

#[tauri::command]
pub async fn undo_rotate_image(
    state: State<'_, AppState>,
    undo_id: String,
) -> Result<RotateUndoResult, KestrelError> {
    let service = Arc::clone(&state.previews);
    tokio::task::spawn_blocking(move || service.undo_rotate(&undo_id))
        .await
        .map_err(|error| {
            KestrelError::internal("Image undo task failed.").with_detail(error.to_string())
        })?
        .map_err(map_preview_error)
}

// ---------------------------------------------------------------------------
// Phase 8 — search, index, Smart Folders, recents and Gallery hub
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn search_items(
    state: State<'_, AppState>,
    request: SearchRequest,
) -> Result<SearchResponse, KestrelError> {
    let service = Arc::clone(&state.search);
    tokio::task::spawn_blocking(move || service.search(&request))
        .await
        .map_err(|error| {
            KestrelError::internal("Search task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub fn cancel_search(state: State<'_, AppState>, request_id: String) -> bool {
    state.search.cancel_search(&request_id)
}

#[tauri::command]
pub async fn get_index_status(
    state: State<'_, AppState>,
) -> Result<IndexStatusResponse, KestrelError> {
    let search = Arc::clone(&state.search);
    tokio::task::spawn_blocking(move || search.status())
        .await
        .map_err(|error| {
            KestrelError::internal("Search status task failed.").with_detail(error.to_string())
        })
}

#[tauri::command]
pub fn add_index_location(
    state: State<'_, AppState>,
    path: String,
) -> Result<IndexStatusResponse, KestrelError> {
    state.search.add_location(&path)
}

#[tauri::command]
pub fn remove_index_location(
    state: State<'_, AppState>,
    path: String,
) -> Result<IndexStatusResponse, KestrelError> {
    state.search.remove_location(&path)
}

#[tauri::command]
pub fn set_index_location_enabled(
    state: State<'_, AppState>,
    path: String,
    enabled: bool,
) -> Result<IndexStatusResponse, KestrelError> {
    state.search.set_location_enabled(&path, enabled)
}

#[tauri::command]
pub fn set_index_paused(state: State<'_, AppState>, paused: bool) -> IndexStatusResponse {
    state.search.set_paused(paused);
    state.search.status()
}

#[tauri::command]
pub fn rebuild_index(state: State<'_, AppState>) -> IndexStatusResponse {
    state.search.rebuild()
}

#[tauri::command]
pub fn clear_index(state: State<'_, AppState>) -> Result<IndexStatusResponse, KestrelError> {
    state.search.clear()
}

#[tauri::command]
pub async fn list_smart_folders(
    state: State<'_, AppState>,
) -> Result<Vec<SmartFolder>, KestrelError> {
    let search = Arc::clone(&state.search);
    tokio::task::spawn_blocking(move || search.list_smart_folders())
        .await
        .map_err(|error| {
            KestrelError::internal("Smart folders task failed.").with_detail(error.to_string())
        })
}

#[tauri::command]
pub fn save_smart_folder(
    state: State<'_, AppState>,
    input: SavedSearchInput,
) -> Result<SmartFolder, KestrelError> {
    state.search.save_smart_folder(&input)
}

#[tauri::command]
pub fn delete_smart_folder(state: State<'_, AppState>, id: String) -> Result<bool, KestrelError> {
    state.search.delete_smart_folder(&id)
}

#[tauri::command]
pub fn duplicate_smart_folder(
    state: State<'_, AppState>,
    id: String,
) -> Result<SmartFolder, KestrelError> {
    state.search.duplicate_smart_folder(&id)
}

#[tauri::command]
pub fn reorder_smart_folders(
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> Result<Vec<SmartFolder>, KestrelError> {
    state.search.reorder_smart_folders(&ordered_ids)
}

#[tauri::command]
pub fn export_smart_folders(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<SavedSearchTransferResult, KestrelError> {
    state.search.export_smart_folders(path.as_deref())
}

#[tauri::command]
pub fn import_smart_folders(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<SmartFolderImportResult, KestrelError> {
    state.search.import_smart_folders(path.as_deref())
}

#[tauri::command]
pub async fn list_recent_searches(
    state: State<'_, AppState>,
) -> Result<Vec<RecentSearch>, KestrelError> {
    let search = Arc::clone(&state.search);
    tokio::task::spawn_blocking(move || search.list_recent_searches())
        .await
        .map_err(|error| {
            KestrelError::internal("Recent searches task failed.").with_detail(error.to_string())
        })
}

#[tauri::command]
pub fn record_recent_search(state: State<'_, AppState>, query: String) -> Vec<RecentSearch> {
    state.search.record_recent_search(&query);
    state.search.list_recent_searches()
}

#[tauri::command]
pub fn remove_recent_search(state: State<'_, AppState>, query: String) -> Vec<RecentSearch> {
    state.search.remove_recent_search(&query);
    state.search.list_recent_searches()
}

#[tauri::command]
pub fn clear_recent_searches(state: State<'_, AppState>) -> Vec<RecentSearch> {
    state.search.clear_recent_searches();
    state.search.list_recent_searches()
}

#[tauri::command]
pub async fn get_gallery_sources(
    state: State<'_, AppState>,
) -> Result<Vec<GallerySource>, KestrelError> {
    let search = Arc::clone(&state.search);
    tokio::task::spawn_blocking(move || search.gallery_sources())
        .await
        .map_err(|error| {
            KestrelError::internal("Gallery sources task failed.").with_detail(error.to_string())
        })
}

#[tauri::command]
pub fn add_gallery_source(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<GallerySource>, KestrelError> {
    state.search.add_gallery_source(&path)
}

#[tauri::command]
pub fn remove_gallery_source(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<GallerySource>, KestrelError> {
    state.search.remove_gallery_source(&path)
}

#[tauri::command]
pub async fn get_gallery_items(
    state: State<'_, AppState>,
    request: GalleryRequest,
) -> Result<GalleryResponse, KestrelError> {
    let service = Arc::clone(&state.search);
    tokio::task::spawn_blocking(move || service.gallery_items(&request))
        .await
        .map_err(|error| {
            KestrelError::internal("Gallery task failed.").with_detail(error.to_string())
        })?
}

// ---------------------------------------------------------------------------
// Phase 9 — Windows shell and Linux desktop integration
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_platform_capabilities() -> PlatformCapabilities {
    platform_bridge::platform().capabilities()
}

#[tauri::command]
pub async fn get_system_appearance() -> SystemAppearance {
    tokio::task::spawn_blocking(|| platform_bridge::platform().system_appearance())
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn get_icon_overlays(
    paths: Vec<String>,
) -> Result<HashMap<String, Vec<IconOverlay>>, KestrelError> {
    let unique: Vec<String> = paths.into_iter().take(1000).collect();
    tokio::task::spawn_blocking(move || {
        let mut result = HashMap::new();
        for path in unique {
            let overlays = platform_bridge::platform().icon_overlays(Path::new(&path));
            if !overlays.is_empty() {
                result.insert(path, overlays);
            }
        }
        result
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Icon overlay task failed.").with_detail(error.to_string())
    })
}

#[tauri::command]
pub async fn get_shell_context_menu(
    window: WebviewWindow,
    state: State<'_, AppState>,
    paths: Vec<String>,
    background_dir: Option<String>,
    force_refresh: Option<bool>,
) -> Result<ShellMenuResponse, KestrelError> {
    if !state.store.get().integrations.shell_verbs_enabled {
        return Ok(ShellMenuResponse {
            verbs: Vec::new(),
            cached: false,
            elapsed_ms: 0,
            warning: Some(
                "Shell context-menu verbs are disabled in Settings → Integrations.".to_string(),
            ),
            isolation: "disabled".to_string(),
        });
    }
    let owner = platform_bridge::window_hwnd(&window);
    let cache = Arc::clone(&state.shell_menu_cache);
    tokio::task::spawn_blocking(move || {
        platform_bridge::enumerate_shell_menu(
            &cache,
            paths,
            background_dir,
            owner,
            force_refresh.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shell context menu task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn invoke_shell_context_menu(
    window: WebviewWindow,
    state: State<'_, AppState>,
    paths: Vec<String>,
    background_dir: Option<String>,
    command_id: u32,
) -> Result<(), KestrelError> {
    let owner = platform_bridge::window_hwnd(&window);
    let cache = Arc::clone(&state.shell_menu_cache);
    tokio::task::spawn_blocking(move || {
        platform_bridge::invoke_shell_menu(&cache, paths, background_dir, command_id, owner)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shell context menu invoke task failed.")
            .with_detail(error.to_string())
    })?
}

#[tauri::command]
pub fn invalidate_shell_menu_cache(state: State<'_, AppState>) {
    state.shell_menu_cache.clear();
}

#[tauri::command]
pub async fn list_terminals() -> Vec<TerminalInfo> {
    tokio::task::spawn_blocking(|| platform_bridge::platform().list_terminals())
        .await
        .unwrap_or_default()
}

/// Resolves the terminal to launch. A webview-supplied override must match one
/// of the currently detected terminals (id, kind or name); arbitrary executable
/// paths from IPC are rejected. The user-configured settings override is still
/// honored when no IPC override is supplied.
fn resolve_terminal_override(
    override_id: Option<String>,
    setting_override: &str,
    terminals: &[TerminalInfo],
) -> Result<Option<String>, KestrelError> {
    if let Some(requested) = override_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        let lower = requested.to_ascii_lowercase();
        let known = terminals.iter().any(|terminal| {
            terminal.available
                && (terminal.id.eq_ignore_ascii_case(&requested)
                    || terminal.kind.eq_ignore_ascii_case(&lower)
                    || terminal.name.eq_ignore_ascii_case(&requested))
        });
        if !known {
            return Err(KestrelError::invalid_input(
                "That terminal is not available on this computer.",
            ));
        }
        return Ok(Some(requested));
    }
    let setting = setting_override.trim();
    Ok((!setting.is_empty()).then(|| setting.to_string()))
}

#[tauri::command]
pub async fn open_in_terminal(
    state: State<'_, AppState>,
    path: String,
    override_id: Option<String>,
) -> Result<OpenTerminalResult, KestrelError> {
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("A path is required."));
    }
    let setting_override = state.store.get().integrations.terminal_override;
    tokio::task::spawn_blocking(move || {
        let terminals = platform_bridge::platform().list_terminals();
        let override_value = resolve_terminal_override(override_id, &setting_override, &terminals)?;
        platform_bridge::platform().open_terminal(Path::new(&path), override_value.as_deref())
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Terminal launch task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn share_items(
    window: WebviewWindow,
    paths: Vec<String>,
) -> Result<ShareResult, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one item to share.",
        ));
    }
    let owner = platform_bridge::window_hwnd(&window);
    let path_bufs: Vec<PathBuf> = paths.into_iter().take(64).map(PathBuf::from).collect();
    tokio::task::spawn_blocking(move || platform_bridge::platform().share_items(&path_bufs, owner))
        .await
        .map_err(|error| {
            KestrelError::internal("Share task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn open_windows_shell_verb(
    window: WebviewWindow,
    path: String,
    verb: String,
) -> Result<(), KestrelError> {
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("A path is required."));
    }
    let verb = verb.trim().to_string();
    if verb.is_empty()
        || verb.len() > 64
        || !verb
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Err(KestrelError::invalid_input("Invalid shell verb."));
    }
    let normalized = verb.to_ascii_lowercase();
    const ALLOWED_SHELL_VERBS: &[&str] = &[
        "open",
        "openas",
        "opennewtab",
        "edit",
        "print",
        "printto",
        "play",
        "preview",
        "explore",
        "find",
        "properties",
        "copy",
        "cut",
        "paste",
        "share",
        "pintohome",
        "pintostart",
        "pintotaskbar",
        "pintoquickaccess",
        "addtoplaylist",
    ];
    if !ALLOWED_SHELL_VERBS.contains(&normalized.as_str()) {
        return Err(KestrelError::invalid_input(
            "This shell verb is not allowed. Use the shell context menu for other actions.",
        ));
    }
    let owner = platform_bridge::window_hwnd(&window);
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().execute_shell_verb(Path::new(&path), &verb, owner)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shell verb task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn open_default_apps_settings(window: WebviewWindow) -> Result<(), KestrelError> {
    let owner = platform_bridge::window_hwnd(&window);
    tokio::task::spawn_blocking(move || platform_bridge::platform().open_default_apps_ui(owner))
        .await
        .map_err(|error| {
            KestrelError::internal("Default-apps task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn open_shortcut_location(path: String) -> Result<(), KestrelError> {
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("A path is required."));
    }
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().open_shortcut_location(Path::new(&path))
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shortcut location task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn get_shell_extension_status(
    state: State<'_, AppState>,
) -> Result<ShellExtensionStatus, KestrelError> {
    let backup_dir = state.paths.config_dir.clone();
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().shell_extension_status(&backup_dir)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shell extension status task failed.").with_detail(error.to_string())
    })
}

#[tauri::command]
pub async fn install_shell_extension(
    state: State<'_, AppState>,
) -> Result<ShellExtensionStatus, KestrelError> {
    let backup_dir = state.paths.config_dir.clone();
    tokio::task::spawn_blocking(move || {
        let exe = platform_bridge::stable_exe_path();
        platform_bridge::platform().install_shell_extension(&exe, &backup_dir)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shell extension install task failed.")
            .with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn uninstall_shell_extension(
    state: State<'_, AppState>,
) -> Result<ShellExtensionStatus, KestrelError> {
    let backup_dir = state.paths.config_dir.clone();
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().uninstall_shell_extension(&backup_dir)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Shell extension uninstall task failed.")
            .with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn get_default_file_manager_status(
    state: State<'_, AppState>,
) -> Result<DefaultFileManagerStatus, KestrelError> {
    let backup_dir = state.paths.config_dir.clone();
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().default_file_manager_status(&backup_dir)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Default file manager status task failed.")
            .with_detail(error.to_string())
    })
}

#[tauri::command]
pub async fn set_default_file_manager(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<DefaultFileManagerStatus, KestrelError> {
    let backup_dir = state.paths.config_dir.clone();
    let status = tokio::task::spawn_blocking(move || {
        let exe = platform_bridge::stable_exe_path();
        platform_bridge::platform().set_default_file_manager(enabled, &exe, &backup_dir)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Default file manager task failed.").with_detail(error.to_string())
    })??;
    let mut settings = state.store.get();
    settings.integrations.default_file_manager = status.active;
    state.store.update(settings)?;
    Ok(status)
}

#[tauri::command]
pub async fn get_wsl_distros() -> Result<WslDiscovery, KestrelError> {
    tokio::task::spawn_blocking(move || platform_bridge::platform().list_wsl_distros())
        .await
        .map_err(|error| {
            KestrelError::internal("WSL discovery task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn get_wsl_path(distro: String) -> Option<String> {
    tokio::task::spawn_blocking(move || platform_bridge::platform().wsl_path_for(&distro))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn resolve_wsl_path(path: String) -> Option<WslPath> {
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().wsl_linux_path(Path::new(&path))
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn open_wsl_terminal(distro: String, linux_path: String) -> Result<(), KestrelError> {
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().open_wsl_terminal(&distro, &linux_path)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("WSL terminal task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub fn sync_window_theme(
    window: WebviewWindow,
    dark: bool,
    high_contrast: bool,
) -> Result<(), KestrelError> {
    // Keep the native pre-paint surface in step with the theme so revealing a
    // hidden window never flashes the default light background in dark mode.
    let background = if dark {
        tauri::window::Color(0x1b, 0x1c, 0x20, 0xff)
    } else {
        tauri::window::Color(0xe7, 0xe9, 0xed, 0xff)
    };
    let _ = window.set_background_color(Some(background));
    let owner = platform_bridge::window_hwnd(&window);
    platform_bridge::sync_window_theme(owner, dark, high_contrast)
}

/// Reveals and focuses a startup window once the frontend shell has painted.
/// Startup windows are created hidden so the restored position/size/maximized
/// state is applied before the window is ever visible.
#[tauri::command]
pub fn show_window_ready(window: WebviewWindow) -> Result<(), KestrelError> {
    window.show().map_err(|error| {
        KestrelError::internal("Unable to show the window.").with_detail(error.to_string())
    })?;
    let _ = window.set_focus();
    Ok(())
}

#[tauri::command]
pub fn flash_taskbar(window: WebviewWindow) -> bool {
    let owner = platform_bridge::window_hwnd(&window);
    platform_bridge::flash_window(owner)
}

#[tauri::command]
pub async fn list_recent_documents() -> Vec<RecentDocument> {
    tokio::task::spawn_blocking(|| platform_bridge::platform().recent_documents())
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub fn get_desktop_entry_status() -> DesktopEntryStatus {
    platform_bridge::platform().desktop_entry_status()
}

#[tauri::command]
pub async fn install_desktop_entry() -> Result<DesktopEntryStatus, KestrelError> {
    tokio::task::spawn_blocking(|| {
        let exe = platform_bridge::stable_exe_path();
        platform_bridge::platform().install_desktop_entry(&exe, None)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Desktop entry task failed.").with_detail(error.to_string())
    })?
}

#[tauri::command]
pub async fn uninstall_desktop_entry() -> Result<DesktopEntryStatus, KestrelError> {
    tokio::task::spawn_blocking(|| platform_bridge::platform().uninstall_desktop_entry())
        .await
        .map_err(|error| {
            KestrelError::internal("Desktop entry task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn list_mounts() -> Vec<MountInfo> {
    tokio::task::spawn_blocking(|| platform_bridge::platform().list_mounts())
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn mount_volume(id: String) -> Result<(), KestrelError> {
    tokio::task::spawn_blocking(move || platform_bridge::platform().mount_volume(&id))
        .await
        .map_err(|error| {
            KestrelError::internal("Mount task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn unmount_volume(id: String) -> Result<(), KestrelError> {
    tokio::task::spawn_blocking(move || platform_bridge::platform().unmount_volume(&id))
        .await
        .map_err(|error| {
            KestrelError::internal("Unmount task failed.").with_detail(error.to_string())
        })?
}

#[tauri::command]
pub async fn eject_volume(id: String) -> Result<(), KestrelError> {
    tokio::task::spawn_blocking(move || platform_bridge::platform().eject_volume(&id))
        .await
        .map_err(|error| {
            KestrelError::internal("Eject task failed.").with_detail(error.to_string())
        })?
}

// ---------------------------------------------------------------------------
// Phase 10: drives, This PC, network, cloud roots/status and devices
// ---------------------------------------------------------------------------

fn phase10_join_error(label: &str) -> impl Fn(tokio::task::JoinError) -> KestrelError + '_ {
    move |error| {
        KestrelError::internal(format!("{label} task failed.")).with_detail(error.to_string())
    }
}

fn merged_cloud_roots(phase10: &Phase10Store) -> Vec<CloudRoot> {
    let prefs = phase10.cloud_preferences();
    let detected = platform_bridge::platform().detect_cloud_roots();
    merge_cloud_roots(detected, &prefs)
}

#[tauri::command]
pub async fn get_computer_overview(
    state: State<'_, AppState>,
) -> Result<ComputerOverview, KestrelError> {
    let phase10 = Arc::clone(&state.phase10);
    tokio::task::spawn_blocking(move || {
        let platform = platform_bridge::platform();
        let caps = platform.capabilities();
        let title = if caps.platform == "windows" {
            "This PC"
        } else {
            "Computer"
        };
        let folders = standard_locations();
        let drives = platform.list_drives();
        let cloud_roots: Vec<CloudRoot> = merged_cloud_roots(&phase10)
            .into_iter()
            .filter(|root| !root.hidden)
            .collect();
        let portable_devices = PortableDevicesInfo {
            deferred: true,
            note: "Portable devices (MTP) are opened in the system file manager in this release; full device browsing is deferred to Phase 14.07."
                .to_string(),
            fallback_label: "Open in system file manager".to_string(),
            items: Vec::new(),
        };
        ComputerOverview {
            title: title.to_string(),
            platform: caps.platform,
            folders,
            drives,
            cloud_roots,
            portable_devices,
        }
    })
    .await
    .map_err(phase10_join_error("Computer overview"))
}

#[tauri::command]
pub async fn list_drives() -> Vec<DriveInfo> {
    tokio::task::spawn_blocking(|| platform_bridge::platform().list_drives())
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn get_drive_info(id: String) -> Result<DriveInfo, KestrelError> {
    if id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A drive id is required."));
    }
    let location = id.clone();
    tokio::task::spawn_blocking(move || platform_bridge::platform().get_drive(&id))
        .await
        .map_err(phase10_join_error("Drive info"))?
        .ok_or_else(|| {
            KestrelError::not_found("The drive could not be found.").with_location(location)
        })
}

#[tauri::command]
pub async fn mount_drive(id: String) -> Result<(), KestrelError> {
    if id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A volume id is required."));
    }
    tokio::task::spawn_blocking(move || platform_bridge::platform().mount_drive(&id))
        .await
        .map_err(phase10_join_error("Mount"))?
}

#[tauri::command]
pub async fn unmount_drive(id: String) -> Result<(), KestrelError> {
    if id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A volume id is required."));
    }
    tokio::task::spawn_blocking(move || platform_bridge::platform().unmount_drive(&id))
        .await
        .map_err(phase10_join_error("Unmount"))?
}

#[tauri::command]
pub async fn eject_drive(id: String) -> Result<(), KestrelError> {
    if id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A volume id is required."));
    }
    tokio::task::spawn_blocking(move || platform_bridge::platform().eject_drive(&id))
        .await
        .map_err(phase10_join_error("Eject"))?
}

#[tauri::command]
pub async fn get_drive_tools(id: String) -> Vec<DriveToolInfo> {
    tokio::task::spawn_blocking(move || platform_bridge::platform().drive_tools(&id))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn run_drive_tool(
    window: WebviewWindow,
    id: String,
    tool: String,
) -> Result<(), KestrelError> {
    let owner = platform_bridge::window_hwnd(&window);
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().run_drive_tool(&id, &tool, owner)
    })
    .await
    .map_err(phase10_join_error("Drive tool"))?
}

#[tauri::command]
pub async fn mount_disk_image(path: String) -> Result<(), KestrelError> {
    if path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose an ISO or VHD image."));
    }
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().mount_disk_image(Path::new(path.trim()))
    })
    .await
    .map_err(phase10_join_error("Mount image"))?
}

#[tauri::command]
pub async fn discover_network(
    request_id: Option<String>,
    server: Option<String>,
) -> NetworkDiscovery {
    let _ = request_id;
    let platform = platform_bridge::platform();
    if !platform.capabilities().supports_network_discovery {
        return NetworkDiscovery::unavailable(
            "Network discovery is not supported on this platform.",
            "unavailable",
        );
    }
    let server = server.filter(|value| !value.trim().is_empty());
    let task = tokio::task::spawn_blocking(move || platform.discover_network(server.as_deref()));
    match tokio::time::timeout(Duration::from_millis(6000), task).await {
        Ok(Ok(discovery)) => discovery,
        Ok(Err(error)) => {
            let mut discovery =
                NetworkDiscovery::unavailable("Network discovery failed.", "unavailable");
            if let Some(message) = discovery.message.as_mut() {
                message.push_str(&format!(" ({error})"));
            }
            discovery
        }
        Err(_) => NetworkDiscovery::unavailable(
            "Network discovery timed out. Retry, or connect directly to a server.",
            "timeout",
        ),
    }
}

fn network_service_label(uri: &str) -> String {
    let trimmed = uri.trim().trim_end_matches('/');
    let rest = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let without_user = rest.rsplit_once('@').map(|(_, rest)| rest).unwrap_or(rest);
    if without_user.is_empty() {
        uri.to_string()
    } else {
        without_user.to_string()
    }
}

#[tauri::command]
pub async fn connect_network(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: NetworkConnectionRequest,
) -> Result<NetworkConnection, KestrelError> {
    if request.uri.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Enter a network path or server address.",
        ));
    }
    let owner = platform_bridge::window_hwnd(&window);
    let phase10 = Arc::clone(&state.phase10);
    let request_for_task = request.clone();
    let mut connection = tokio::task::spawn_blocking(move || {
        platform_bridge::platform().connect_network(&request_for_task, owner)
    })
    .await
    .map_err(phase10_join_error("Network connection"))??;

    // Linux/GVFS: optionally persist the supplied password in the OS keyring
    // (Secret Service) when supported; never write it to app config or logs.
    let caps = platform_bridge::platform().capabilities();
    if request.remember && caps.supports_keyring {
        if let Some(password) = request
            .password
            .as_deref()
            .filter(|value| !value.is_empty())
            .map(str::to_string)
        {
            let key = format!("network:{}", connection.uri.to_lowercase());
            let stored = tokio::task::spawn_blocking(move || {
                platform_bridge::platform().secret_store(&key, &password)
            })
            .await;
            if let Ok(Err(error)) = stored {
                let note = format!(
                    "The credential could not be saved in the system keyring ({}). This connection is active for this session only.",
                    error.message
                );
                connection.detail = Some(match connection.detail.take() {
                    Some(existing) if !existing.is_empty() => format!("{existing} {note}"),
                    _ => note,
                });
            }
        }
    }
    // Defense in depth: never persist, return or display an embedded password
    // even if a platform URI normalizer leaves one in userinfo.
    let raw_uri = connection.uri.clone();
    let clean_uri = kestrel_core::phase10::strip_uri_password(&raw_uri);
    if clean_uri != raw_uri {
        connection.uri = clean_uri.clone();
        if connection.id == raw_uri {
            connection.id = clean_uri.clone();
        }
        if connection.display == raw_uri {
            connection.display = clean_uri.clone();
        }
    }
    let label = network_service_label(&connection.uri);
    if let Err(error) = phase10.record_recent_server(&connection.uri, &label) {
        tracing::warn!(%error, "could not persist recent network server");
    }
    Ok(connection)
}

#[tauri::command]
pub async fn disconnect_network(id: String) -> Result<(), KestrelError> {
    if id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A connection id is required."));
    }
    tokio::task::spawn_blocking(move || platform_bridge::platform().disconnect_network(&id))
        .await
        .map_err(phase10_join_error("Disconnect network"))?
}

#[tauri::command]
pub fn get_recent_servers(state: State<'_, AppState>) -> Vec<RecentServer> {
    state.phase10.recent_servers()
}

#[tauri::command]
pub fn remove_recent_server(
    state: State<'_, AppState>,
    uri: String,
) -> Result<Vec<RecentServer>, KestrelError> {
    state.phase10.remove_recent_server(&uri)
}

#[tauri::command]
pub fn clear_recent_servers(state: State<'_, AppState>) -> Result<(), KestrelError> {
    state.phase10.clear_recent_servers()
}

#[tauri::command]
pub async fn get_cloud_roots(state: State<'_, AppState>) -> Result<Vec<CloudRoot>, KestrelError> {
    let phase10 = Arc::clone(&state.phase10);
    tokio::task::spawn_blocking(move || merged_cloud_roots(&phase10))
        .await
        .map_err(phase10_join_error("Cloud roots"))
}

#[tauri::command]
pub async fn hide_cloud_root(
    state: State<'_, AppState>,
    id: String,
    hidden: bool,
) -> Result<Vec<CloudRoot>, KestrelError> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(KestrelError::invalid_input("A cloud root id is required."));
    }
    let phase10 = Arc::clone(&state.phase10);
    tokio::task::spawn_blocking(move || {
        let mut prefs = phase10.cloud_preferences();
        if hidden {
            if !prefs.hidden_ids.contains(&id) {
                prefs.hidden_ids.push(id);
            }
        } else {
            prefs.hidden_ids.retain(|item| item != &id);
        }
        let saved = phase10.set_cloud_preferences(prefs)?;
        Ok(merge_cloud_roots(
            platform_bridge::platform().detect_cloud_roots(),
            &saved,
        ))
    })
    .await
    .map_err(phase10_join_error("Cloud root preference"))?
}

#[tauri::command]
pub async fn add_custom_cloud_root(
    state: State<'_, AppState>,
    path: String,
    label: Option<String>,
) -> Result<Vec<CloudRoot>, KestrelError> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input(
            "Enter the path of an existing sync folder.",
        ));
    }
    let phase10 = Arc::clone(&state.phase10);
    tokio::task::spawn_blocking(move || {
        let normalized = path_rules::normalize_local_path(&trimmed)?;
        let meta = std::fs::metadata(&normalized)
            .map_err(|error| KestrelError::from_io(&error, Some(Path::new(&normalized))))?;
        if !meta.is_dir() {
            return Err(KestrelError::new(
                ErrorCode::NotADirectory,
                "The cloud folder path is not a folder.",
            )
            .with_location(normalized));
        }
        let id = cloud_root_id("generic", &normalized);
        let mut prefs = phase10.cloud_preferences();
        let already = prefs
            .custom_roots
            .iter()
            .any(|root| root.id == id || root.path == normalized);
        if !already {
            prefs.custom_roots.push(CustomCloudRoot {
                id,
                label: label.unwrap_or_default().trim().to_string(),
                path: normalized,
            });
        }
        let saved = phase10.set_cloud_preferences(prefs)?;
        Ok(merge_cloud_roots(
            platform_bridge::platform().detect_cloud_roots(),
            &saved,
        ))
    })
    .await
    .map_err(phase10_join_error("Cloud folder"))?
}

#[tauri::command]
pub async fn remove_custom_cloud_root(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<CloudRoot>, KestrelError> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(KestrelError::invalid_input("A cloud root id is required."));
    }
    let phase10 = Arc::clone(&state.phase10);
    tokio::task::spawn_blocking(move || {
        let mut prefs = phase10.cloud_preferences();
        prefs.custom_roots.retain(|root| root.id != id);
        prefs.hidden_ids.retain(|item| item != &id);
        let saved = phase10.set_cloud_preferences(prefs)?;
        Ok(merge_cloud_roots(
            platform_bridge::platform().detect_cloud_roots(),
            &saved,
        ))
    })
    .await
    .map_err(phase10_join_error("Cloud folder"))?
}

#[tauri::command]
pub async fn get_cloud_file_status(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<HashMap<String, CloudFileStatus>, KestrelError> {
    let phase10 = Arc::clone(&state.phase10);
    tokio::task::spawn_blocking(move || {
        let roots = merged_cloud_roots(&phase10);
        let platform = platform_bridge::platform();
        let mut result = HashMap::new();
        for path in paths.into_iter().take(4000) {
            if path.trim().is_empty() {
                continue;
            }
            let status = platform.cloud_file_status(&roots, Path::new(&path));
            result.insert(path, status);
        }
        result
    })
    .await
    .map_err(phase10_join_error("Cloud file status"))
}

fn collect_cloud_shell_actions(
    verbs: &[ShellVerb],
    result: &mut Vec<CloudProviderAction>,
    seen: &mut std::collections::HashSet<u32>,
) {
    for verb in verbs {
        if verb.disabled || seen.contains(&verb.id) {
            continue;
        }
        if verb.is_submenu {
            let before = result.len();
            collect_cloud_shell_actions(&verb.children, result, seen);
            if result.len() > before {
                continue;
            }
        }
        if verb.is_separator {
            continue;
        }
        if is_cloud_verb_label(&verb.label, verb.canonical.as_deref()) {
            seen.insert(verb.id);
            result.push(CloudProviderAction {
                id: format!("shell:{}", verb.id),
                label: verb.label.clone(),
                kind: "shell".to_string(),
                command_id: Some(verb.id),
                target: None,
                detail: verb.canonical.clone(),
            });
        }
    }
}

#[tauri::command]
pub async fn get_cloud_actions(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<CloudProviderAction>, KestrelError> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let phase10 = Arc::clone(&state.phase10);
    let cache = Arc::clone(&state.shell_menu_cache);
    let shell_verbs_enabled = state.store.get().integrations.shell_verbs_enabled;
    tokio::task::spawn_blocking(move || {
        let platform = platform_bridge::platform();
        let mut actions: Vec<CloudProviderAction> = Vec::new();
        if shell_verbs_enabled && platform.capabilities().supports_cloud_provider_actions {
            if let Ok(response) =
                platform_bridge::enumerate_shell_menu(&cache, paths.clone(), None, 0, false)
            {
                let mut seen = std::collections::HashSet::new();
                collect_cloud_shell_actions(&response.verbs, &mut actions, &mut seen);
            }
        }
        if actions.is_empty() {
            let roots = merged_cloud_roots(&phase10);
            if let Some(root) = paths
                .iter()
                .find_map(|path| cloud_root_for_path(&roots, path).cloned())
            {
                actions = fallback_cloud_actions(&root);
            }
        }
        actions.truncate(12);
        Ok(actions)
    })
    .await
    .map_err(phase10_join_error("Cloud actions"))?
}

#[tauri::command]
pub async fn open_system_file_manager(path: Option<String>) -> Result<(), KestrelError> {
    let target = path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    tokio::task::spawn_blocking(move || {
        platform_bridge::platform().open_system_file_manager(target.as_deref())
    })
    .await
    .map_err(phase10_join_error("System file manager"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings_store::SettingsStore;

    fn test_paths(root: &Path) -> AppPaths {
        AppPaths {
            config_dir: root.join("config"),
            data_dir: root.join("data"),
            cache_dir: root.join("cache"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    #[test]
    fn preview_settings_map_to_handler_options_and_errors() {
        let mut settings = Settings::default();
        let options = preview_options_from_settings(&settings);
        assert!(options.office_builtin_extraction);
        assert_eq!(options.libreoffice_path, None);
        assert_eq!(preview_cache_limit_bytes(&settings), 512 * 1024 * 1024);

        settings.preview.office_builtin_extraction = false;
        settings.preview.office_libreoffice_adapter = false;
        settings.preview.libreoffice_path = "C:\\Program Files\\LibreOffice\\soffice.exe".into();
        let options = preview_options_from_settings(&settings);
        assert!(!options.office_builtin_extraction);
        assert_eq!(options.libreoffice_path, None);

        settings.preview.office_libreoffice_adapter = true;
        let options = preview_options_from_settings(&settings);
        assert_eq!(
            options.libreoffice_path.as_deref(),
            Some("C:\\Program Files\\LibreOffice\\soffice.exe")
        );

        let error = map_preview_error(kestrel_preview::PreviewError::unsupported("no preview"));
        assert_eq!(error.code, ErrorCode::ProviderUnsupported);
        let error = map_preview_error(kestrel_preview::PreviewError::not_found("missing"));
        assert_eq!(error.code, ErrorCode::NotFound);
        let error = map_preview_error(
            kestrel_preview::PreviewError::corrupt("damaged").with_detail("truncated"),
        );
        assert_eq!(error.code, ErrorCode::InvalidInput);
        assert_eq!(error.detail.as_deref(), Some("truncated"));
    }

    #[test]
    fn app_state_constructs_with_recovery_note() {
        let dir = tempfile::tempdir().unwrap();
        let paths = test_paths(dir.path());
        let (store, note) = SettingsStore::load(paths.clone());
        let state = AppState::new(store, paths, note).unwrap();
        assert!(state.recovery.read().is_none());
        assert_eq!(state.store.get(), Settings::default());
        assert!(state.cancel_flags.lock().is_empty());
    }

    #[test]
    fn parses_cli_args_for_tabs_windows_and_select() {
        let empty = parse_cli_args(&[]);
        assert_eq!(empty.path, None);
        assert_eq!(empty.mode, "tab");

        let args = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let tab = parse_cli_args(&args(&[r"C:\Users\Rajat\Documents", "--new-tab"]));
        assert_eq!(tab.path.as_deref(), Some(r"C:\Users\Rajat\Documents"));
        assert_eq!(tab.mode, "tab");

        let window = parse_cli_args(&args(&["--portable", r"C:\Temp", "--new-window"]));
        assert_eq!(window.path.as_deref(), Some(r"C:\Temp"));
        assert_eq!(window.mode, "window");

        // --select implies its parent folder when no path is supplied.
        let select_path = if cfg!(windows) {
            r"C:\Users\Rajat\Documents\notes.txt"
        } else {
            "/home/rajat/Documents/notes.txt"
        };
        let selected = parse_cli_args(&args(&["--select", select_path]));
        let expected_parent = if cfg!(windows) {
            r"C:\Users\Rajat\Documents"
        } else {
            "/home/rajat/Documents"
        };
        assert_eq!(selected.path.as_deref(), Some(expected_parent));
        assert_eq!(selected.select.as_deref(), Some(select_path));

        let new_window = parse_cli_args(&args(&["--new-window"]));
        assert_eq!(new_window.path, None);
        assert_eq!(new_window.mode, "window");
        assert_eq!(new_window.action.as_deref(), Some("new-window"));

        let new_tab = parse_cli_args(&args(&["--new-tab"]));
        assert_eq!(new_tab.action.as_deref(), Some("new-tab"));

        let settings = parse_cli_args(&args(&["--settings"]));
        assert_eq!(settings.path, None);
        assert_eq!(settings.action.as_deref(), Some("settings"));
    }

    #[test]
    fn directory_size_sums_nested_files_and_stops_on_cancel() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.bin"), vec![0u8; 10]).unwrap();
        std::fs::create_dir_all(dir.path().join("sub/deep")).unwrap();
        std::fs::write(dir.path().join("sub/b.bin"), vec![0u8; 25]).unwrap();
        std::fs::write(dir.path().join("sub/deep/c.bin"), vec![0u8; 7]).unwrap();
        let flag = AtomicBool::new(false);
        assert_eq!(directory_size(dir.path(), &flag), Some(42));
        assert_eq!(
            directory_size(&dir.path().join("sub/b.bin"), &flag),
            Some(25)
        );
        flag.store(true, Ordering::SeqCst);
        assert_eq!(directory_size(dir.path(), &flag), None);
    }

    #[test]
    fn validates_external_url_allowlist() {
        for ok in [
            "https://kestrel.rajatmalik.dev",
            "https://kestrel.rajatmalik.dev/privacy",
            "https://www.kestrel.rajatmalik.dev/",
            "https://rajatmalik.dev",
            "https://www.rajatmalik.dev/",
            "https://github.com/malikrajat/kestrel/releases",
            "https://github.com/malikrajat/kestrel/issues/new/choose",
            "https://github.com/sponsors/malikrajat",
            "https://www.linkedin.com/in/errajatmalik/",
            "https://twitter.com/er_rajatmalik",
            "https://medium.com/@codewithrajat",
            "https://codewithrajat.substack.com/",
            "https://apps.microsoft.com/detail/9NKESTREL",
            "mailto:contact@rajatmalik.dev",
        ] {
            assert!(validate_external_url(ok).is_ok(), "{ok} should be allowed");
        }
        for bad in [
            "http://rajatmalik.dev",
            "javascript:alert(1)",
            "mailto:someone@example.com",
            "https://evil.example/",
            "https://github.com@evil.example/",
            "https://user@github.com/x",
            "https://rajatmalik.dev/with space",
            " https://rajatmalik.dev",
            "",
            "ms-windows-store://downloadsandupdates",
            "file:///C:/Windows/System32/calc.exe",
            "https://RajAtMalik.dev:8443/",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "{bad} should be rejected"
            );
        }
    }

    #[test]
    fn validates_open_with_program_paths_and_terminal_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.txt");
        std::fs::write(&target, b"x").unwrap();
        let target_text = target.to_string_lossy().to_string();
        let executable = if cfg!(windows) { "tool.exe" } else { "tool" };
        let program = dir.path().join(executable);
        std::fs::write(&program, b"binary").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let program_text = program.to_string_lossy().to_string();
        assert!(validate_program_path(&program_text, &target_text).is_ok());

        // Reject bare command names, non-executable files and missing paths.
        assert!(validate_program_path("notepad.exe", &target_text).is_err());
        let plain = dir.path().join("notes.txt");
        std::fs::write(&plain, b"text").unwrap();
        assert!(validate_program_path(&plain.to_string_lossy(), &target_text).is_err());
        assert!(validate_program_path(&program_text, "").is_err());
        assert!(validate_program_path(&format!("{program_text}\n"), &target_text).is_err());

        let terminals = vec![TerminalInfo {
            id: "windows-terminal".into(),
            name: "Windows Terminal".into(),
            kind: "windows-terminal".into(),
            available: true,
            preferred: true,
            path: None,
        }];
        assert_eq!(
            resolve_terminal_override(Some("WINDOWS-TERMINAL".into()), "", &terminals)
                .unwrap()
                .as_deref(),
            Some("WINDOWS-TERMINAL")
        );
        assert_eq!(
            resolve_terminal_override(Some("Windows Terminal".into()), "", &terminals).unwrap(),
            Some("Windows Terminal".into())
        );
        // Arbitrary executable paths from IPC are rejected.
        assert!(resolve_terminal_override(Some("/tmp/evil".into()), "", &terminals).is_err());
        assert!(resolve_terminal_override(Some("cmd.exe /c calc".into()), "", &terminals).is_err());
        // User-configured settings override is honored when no IPC override is given.
        assert_eq!(
            resolve_terminal_override(None, " /usr/bin/kitty ", &terminals).unwrap(),
            Some("/usr/bin/kitty".into())
        );
        assert_eq!(
            resolve_terminal_override(None, "   ", &terminals).unwrap(),
            None
        );
    }

    #[test]
    fn platform_dispatch_is_available_on_this_os() {
        // Native icon extraction is implemented on both supported platforms:
        // Windows shell APIs and the Linux freedesktop theme provider.
        let comspec = std::env::var_os("ComSpec");
        let target = if let Some(c) = comspec {
            PathBuf::from(c)
        } else {
            PathBuf::from("/bin/sh")
        };
        let result = platform_extract_icon(&target, 32);
        if cfg!(any(windows, target_os = "linux")) {
            assert!(
                result.is_ok(),
                "native icon extraction should work on Windows and Linux: {result:?}"
            );
            let image = result.unwrap();
            assert!(image.width >= 16 && image.height >= 16);
            assert!(!image.rgba.is_empty());
        } else {
            assert_eq!(
                result.unwrap_err().code,
                kestrel_core::ErrorCode::ProviderUnsupported
            );
        }
    }
    #[test]
    fn recent_existence_skips_remote_and_non_fixed_paths() {
        let temp = tempfile::tempdir().unwrap();
        let existing = temp.path().join("present.txt");
        std::fs::write(&existing, b"x").unwrap();
        assert_eq!(recent_path_exists(&existing.to_string_lossy()), Some(true));
        assert_eq!(
            recent_path_exists(&temp.path().join("missing").to_string_lossy()),
            Some(false)
        );
        #[cfg(windows)]
        {
            assert_eq!(
                recent_path_exists(r"\\wsl.localhost\Ubuntu-24.04\home\user\proj"),
                None
            );
            assert_eq!(recent_path_exists(r"\\server\share\file"), None);
        }
        #[cfg(unix)]
        {
            assert_eq!(recent_path_exists("//server/share/file"), None);
            assert_eq!(recent_path_exists("/run/user/1000/gvfs/smb-share/x"), None);
        }
    }
}
