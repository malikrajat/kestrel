//! Phase 14 Tauri commands: power tools, batch rename, advanced Quick
//! Actions, extension/plugin API and deferred provider bridges.

use crate::commands::AppState;
use kestrel_core::phase14::{
    ExternalIndexConnector, ExternalIndexResult, LibraryInfo, PortableDeviceInfo,
};
use kestrel_core::KestrelError;
use kestrel_power::{
    AdvancedActionResult, BatchRenamePlan, BatchRenameRequest, BatchRenameResult, ChecksumEntry,
    ChecksumManifestResult, ChecksumVerifyResult, DiskUsageReport, DiskUsageRequest,
    DuplicateReport, DuplicateRequest, ExtractPdfPagesRequest, FolderCompareRequest,
    FolderComparison, FolderSyncRequest, FolderSyncResult, ImageTransformRequest, JoinFilesRequest,
    JoinResult, MarkPdfRequest, MediaConvertRequest, MediaToolsStatus, MediaTrimRequest,
    MergePdfRequest, PdfOpResult, PluginActionResult, PluginCatalog, PluginInfo,
    PluginProviderResult, SaveImageDataRequest, SecureDeleteResult, SplitFileRequest,
    SplitPdfRequest, SplitResult, UndoRecord, UndoResult, UndoStore,
};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

#[cfg(target_os = "linux")]
use kestrel_platform_linux::phase14 as platform_phase14;
#[cfg(target_os = "macos")]
use kestrel_platform_macos::phase14 as platform_phase14;
#[cfg(windows)]
use kestrel_platform_win::phase14 as platform_phase14;

fn undo_store(state: &AppState) -> UndoStore {
    UndoStore::new(state.paths.cache_dir.join("power-undo"))
}

fn plugins_dir(state: &AppState) -> std::path::PathBuf {
    state.paths.config_dir.join("plugins")
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

async fn blocking<T, F>(label: &str, work: F) -> Result<T, KestrelError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, KestrelError> + Send + 'static,
{
    tokio::task::spawn_blocking(work).await.map_err(|error| {
        KestrelError::internal(format!("{label} task failed.")).with_detail(error.to_string())
    })?
}

// ---------------------------------------------------------------------------
// 14.03 Batch rename
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn plan_batch_rename(
    request: BatchRenameRequest,
) -> Result<BatchRenamePlan, KestrelError> {
    blocking("Batch rename planning", move || {
        kestrel_power::plan_batch_rename(&request, now_ms())
    })
    .await
}

#[tauri::command]
pub fn execute_batch_rename(
    state: State<'_, AppState>,
    plan: BatchRenamePlan,
) -> Result<BatchRenameResult, KestrelError> {
    let store = undo_store(&state);
    kestrel_power::execute_batch_rename(&plan, &store)
}

#[tauri::command]
pub fn undo_power_action(
    state: State<'_, AppState>,
    undo_id: String,
) -> Result<UndoResult, KestrelError> {
    undo_store(&state).undo(&undo_id)
}

#[tauri::command]
pub fn list_power_undo(state: State<'_, AppState>) -> Vec<UndoRecord> {
    undo_store(&state).list()
}

// ---------------------------------------------------------------------------
// 14.05 Power tools
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn compute_checksums(paths: Vec<String>) -> Vec<ChecksumEntry> {
    kestrel_power::compute_checksums(&paths)
}

#[tauri::command]
pub fn verify_checksum(
    path: String,
    expected: String,
) -> Result<ChecksumVerifyResult, KestrelError> {
    kestrel_power::verify_checksum(&path, &expected)
}

#[tauri::command]
pub fn verify_checksum_manifest(
    manifest_path: String,
) -> Result<ChecksumManifestResult, KestrelError> {
    kestrel_power::verify_checksum_manifest(&manifest_path)
}

#[tauri::command]
pub fn write_checksum_manifest(
    entries: Vec<ChecksumEntry>,
    manifest_path: String,
) -> Result<String, KestrelError> {
    kestrel_power::write_checksum_manifest(&entries, &manifest_path)
}

#[tauri::command]
pub async fn find_duplicates(request: DuplicateRequest) -> Result<DuplicateReport, KestrelError> {
    blocking("Duplicate search", move || {
        kestrel_power::find_duplicates(&request)
    })
    .await
}

#[tauri::command]
pub async fn compare_folders(
    request: FolderCompareRequest,
) -> Result<FolderComparison, KestrelError> {
    blocking("Folder compare", move || {
        kestrel_power::compare_folders(&request)
    })
    .await
}

#[tauri::command]
pub async fn apply_folder_sync(
    state: State<'_, AppState>,
    request: FolderSyncRequest,
) -> Result<FolderSyncResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Folder sync", move || {
        kestrel_power::apply_folder_sync(&request, &store)
    })
    .await
}

#[tauri::command]
pub async fn scan_disk_usage(request: DiskUsageRequest) -> Result<DiskUsageReport, KestrelError> {
    blocking("Disk usage scan", move || {
        kestrel_power::scan_disk_usage(&request)
    })
    .await
}

#[tauri::command]
pub async fn split_file(
    state: State<'_, AppState>,
    request: SplitFileRequest,
) -> Result<SplitResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Split file", move || {
        kestrel_power::split_file(&request, &store)
    })
    .await
}

#[tauri::command]
pub async fn join_files(
    state: State<'_, AppState>,
    request: JoinFilesRequest,
) -> Result<JoinResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Join files", move || {
        kestrel_power::join_files(&request, &store)
    })
    .await
}

#[tauri::command]
pub async fn secure_delete_paths(paths: Vec<String>) -> Result<SecureDeleteResult, KestrelError> {
    blocking("Secure delete", move || {
        kestrel_power::secure_delete_paths(&paths)
    })
    .await
}

// ---------------------------------------------------------------------------
// 14.04 Advanced Quick Actions
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn transform_image(
    state: State<'_, AppState>,
    request: ImageTransformRequest,
) -> Result<AdvancedActionResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Image action", move || {
        kestrel_power::transform_image(&request, Some(&store))
    })
    .await
}

#[tauri::command]
pub async fn save_image_data(
    state: State<'_, AppState>,
    request: SaveImageDataRequest,
) -> Result<AdvancedActionResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Image markup save", move || {
        kestrel_power::save_image_data(&request, Some(&store))
    })
    .await
}

#[tauri::command]
pub fn media_tools_status() -> MediaToolsStatus {
    kestrel_power::media_tools_status()
}

#[tauri::command]
pub async fn trim_media(
    state: State<'_, AppState>,
    request: MediaTrimRequest,
) -> Result<AdvancedActionResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Media trim", move || {
        kestrel_power::trim_media(&request, Some(&store))
    })
    .await
}

#[tauri::command]
pub async fn convert_media(
    state: State<'_, AppState>,
    request: MediaConvertRequest,
) -> Result<AdvancedActionResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Media convert", move || {
        kestrel_power::convert_media(&request, Some(&store))
    })
    .await
}

#[tauri::command]
pub fn pdf_page_count(path: String) -> Result<u32, KestrelError> {
    kestrel_power::pdf_page_count(&path)
}

#[tauri::command]
pub async fn merge_pdfs(request: MergePdfRequest) -> Result<PdfOpResult, KestrelError> {
    blocking("Merge PDFs", move || kestrel_power::merge_pdfs(&request)).await
}

#[tauri::command]
pub async fn split_pdf(
    state: State<'_, AppState>,
    request: SplitPdfRequest,
) -> Result<PdfOpResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Split PDF", move || {
        kestrel_power::split_pdf(&request, Some(&store))
    })
    .await
}

#[tauri::command]
pub async fn extract_pdf_pages(
    state: State<'_, AppState>,
    request: ExtractPdfPagesRequest,
) -> Result<PdfOpResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Extract PDF pages", move || {
        kestrel_power::extract_pdf_pages(&request, Some(&store))
    })
    .await
}

#[tauri::command]
pub async fn mark_pdf(
    state: State<'_, AppState>,
    request: MarkPdfRequest,
) -> Result<PdfOpResult, KestrelError> {
    let store = undo_store(&state);
    blocking("Mark PDF", move || {
        kestrel_power::mark_pdf(&request, Some(&store))
    })
    .await
}

// ---------------------------------------------------------------------------
// 14.06 Extension / plugin API
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_plugins(state: State<'_, AppState>) -> Result<PluginCatalog, KestrelError> {
    let dir = plugins_dir(&state);
    blocking("List plugins", move || {
        Ok(kestrel_power::list_plugins(&dir))
    })
    .await
}

#[tauri::command]
pub async fn install_sample_plugins(
    state: State<'_, AppState>,
) -> Result<Vec<PluginInfo>, KestrelError> {
    let dir = plugins_dir(&state);
    blocking("Install sample plugins", move || {
        kestrel_power::install_sample_plugins(&dir)
    })
    .await
}

#[tauri::command]
pub fn set_plugin_enabled(
    state: State<'_, AppState>,
    plugin_id: String,
    enabled: bool,
) -> Result<PluginInfo, KestrelError> {
    kestrel_power::set_plugin_enabled(&plugins_dir(&state), &plugin_id, enabled)
}

#[tauri::command]
pub async fn remove_plugin(
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<(), KestrelError> {
    let dir = plugins_dir(&state);
    blocking("Remove plugin", move || {
        kestrel_power::remove_plugin(&dir, &plugin_id)
    })
    .await
}

#[tauri::command]
pub async fn run_plugin_action(
    state: State<'_, AppState>,
    plugin_id: String,
    action_id: String,
    paths: Vec<String>,
) -> Result<PluginActionResult, KestrelError> {
    let dir = plugins_dir(&state);
    blocking("Plugin action", move || {
        kestrel_power::run_plugin_action(&dir, &plugin_id, &action_id, &paths, None)
    })
    .await
}

#[tauri::command]
pub async fn run_plugin_provider(
    state: State<'_, AppState>,
    plugin_id: String,
    kind: String,
    provider_id: String,
    paths: Vec<String>,
) -> Result<PluginProviderResult, KestrelError> {
    let dir = plugins_dir(&state);
    blocking("Plugin provider", move || {
        kestrel_power::run_plugin_provider(&dir, &plugin_id, &kind, &provider_id, &paths, None)
    })
    .await
}

// ---------------------------------------------------------------------------
// 14.07 Deferred providers and integrations
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_portable_devices() -> Result<Vec<PortableDeviceInfo>, KestrelError> {
    blocking("Portable devices", platform_phase14::list_portable_devices).await
}

#[tauri::command]
pub fn open_portable_device(path: String) -> Result<(), KestrelError> {
    platform_phase14::open_portable_device(&path)
}

#[tauri::command]
pub fn list_libraries() -> Vec<LibraryInfo> {
    platform_phase14::list_libraries()
}

#[tauri::command]
pub fn set_wsl_default_distro(distro: String) -> Result<(), KestrelError> {
    platform_phase14::set_wsl_default_distro(&distro)
}

#[tauri::command]
pub fn terminate_wsl_distro(distro: String) -> Result<(), KestrelError> {
    platform_phase14::terminate_wsl_distro(&distro)
}

#[tauri::command]
pub fn launch_wsl_distro(distro: String) -> Result<(), KestrelError> {
    platform_phase14::launch_wsl_distro(&distro)
}

#[tauri::command]
pub fn create_wsl_distro(distro: String) -> Result<(), KestrelError> {
    platform_phase14::create_wsl_distro(&distro)
}

#[tauri::command]
pub fn import_wsl_distro(
    distro: String,
    install_location: String,
    tar_path: String,
    version: Option<u8>,
) -> Result<(), KestrelError> {
    platform_phase14::import_wsl_distro(&distro, &install_location, &tar_path, version.unwrap_or(2))
}

#[tauri::command]
pub fn export_wsl_distro(distro: String, tar_path: String) -> Result<(), KestrelError> {
    platform_phase14::export_wsl_distro(&distro, &tar_path)
}

#[tauri::command]
pub fn unregister_wsl_distro(distro: String) -> Result<(), KestrelError> {
    platform_phase14::unregister_wsl_distro(&distro)
}

#[tauri::command]
pub fn list_external_index_connectors() -> Vec<ExternalIndexConnector> {
    platform_phase14::list_external_index_connectors()
}

#[tauri::command]
pub async fn search_external_index(
    connector: String,
    query: String,
    limit: Option<u32>,
) -> Result<ExternalIndexResult, KestrelError> {
    let limit = limit.unwrap_or(50) as usize;
    blocking("External index search", move || {
        if connector == "windows-search" {
            platform_phase14::search_windows_index(&query, limit)
        } else {
            platform_phase14::search_external_index(&connector, &query, limit)
        }
    })
    .await
}
