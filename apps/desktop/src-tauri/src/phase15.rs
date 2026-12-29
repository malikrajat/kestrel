//! Phase 15 Tauri commands: read-only volume discovery, the elevated
//! read-only scan helper, disk-image inspection and the universal volume
//! browser/operations provider (15.02–15.05).
//!
//! Security: the webview only receives typed DTOs and opaque ids. The scan
//! helper accepts a single output path inside a fresh private per-run
//! `kestrel-elevated-*` directory under the temp directory with a
//! `volume-scan-*.json` filename. Raw device access always goes through
//! the on-demand privileged broker helper over a token-authenticated private
//! endpoint; the volume read helper is a pure decoder over stdio callbacks.

use crate::commands::{AppState, DirEntryBatchEvent};
use crate::operation_elevation::PrivateTempDir;
use crate::platform_bridge;
use kestrel_core::{AppPaths, ErrorCode, KestrelError, LocationRef, ProviderKind};
use kestrel_fs_local::StreamSummary;
use kestrel_preview::{PreviewDocument, PreviewOptions, PreviewService, PreviewStatus};
use kestrel_volume::broker::{BrokerConnection, BrokerOpener};
use kestrel_volume::fs::helper_proto::{HelperCapabilities, HelperResponse, HelperVolumeSelector};
use kestrel_volume::fs::path::file_name_of;
use kestrel_volume::fs::{FsCapabilities, VolumeFsError, VolumeInfo, VolumeItemKind, VolumeReadAt};
use kestrel_volume::service::BrokerLauncher;
use kestrel_volume::{
    parse_volume_entry_id, scan_image, OpenedVolume, VolumeChoice, VolumeDeviceList,
    VolumeImageScan, VolumeManager, VolumeOpenOutcome,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::State;

#[cfg(target_os = "linux")]
use kestrel_platform_linux::phase15 as platform_phase15;
#[cfg(target_os = "macos")]
use kestrel_platform_macos::phase15 as platform_phase15;
#[cfg(windows)]
use kestrel_platform_win::phase15 as platform_phase15;

const HELPER_PREFIX: &str = "volume-scan-";
const HELPER_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_VOLUME_PREVIEW_STAGE_BYTES: u64 = 64 * 1024 * 1024;
const VOLUME_STAGING_DIR: &str = "volume-staging";

/// The helper may only write a `volume-scan-*.json` file inside a fresh,
/// private per-run `kestrel-elevated-*` directory directly under the system
/// temp directory (no arbitrary write target from a crafted shortcut or
/// command line, and no shared pre-creatable directory).
pub fn is_valid_helper_output(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    if !name.starts_with(HELPER_PREFIX) || !name.ends_with(".json") {
        return false;
    }
    let Some(parent) = path.parent() else {
        return false;
    };
    let Ok(parent_meta) = fs::symlink_metadata(parent) else {
        return false;
    };
    if !parent_meta.is_dir() || parent_meta.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if parent_meta.permissions().mode() & 0o077 != 0 {
            return false;
        }
    }
    let Some(dir_name) = parent.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    if !dir_name.starts_with("kestrel-elevated-") {
        return false;
    }
    let (Ok(parent), Ok(expected_base)) = (
        fs::canonicalize(parent),
        fs::canonicalize(std::env::temp_dir()),
    ) else {
        return false;
    };
    parent.parent() == Some(expected_base.as_path())
        && parent.file_name() == Some(std::ffi::OsStr::new(dir_name))
}

/// Entry point for `kestrel --volume-scan-helper <out.json>` (runs elevated
/// without starting Tauri). Returns a process exit code.
pub fn run_volume_scan_helper(out_path: &str) -> i32 {
    let path = Path::new(out_path);
    if !is_valid_helper_output(path) {
        return 2;
    }
    let list = platform_phase15::elevated_scan();
    let Ok(bytes) = serde_json::to_vec(&list) else {
        return 3;
    };
    let temp_path = path.with_extension("json.tmp");
    if fs::write(&temp_path, &bytes).is_err() {
        return 4;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The elevated helper runs as root; the requesting (owner) user must be
        // able to read the result through the private 0700 directory.
        let _ = fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o644));
    }
    if fs::rename(&temp_path, path).is_err() {
        let _ = fs::remove_file(&temp_path);
        return 5;
    }
    0
}

fn run_elevated_scan() -> Result<VolumeDeviceList, KestrelError> {
    let dir = PrivateTempDir::create("kestrel-elevated")?;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let out_path = dir.path().join(format!("{HELPER_PREFIX}{token}.json"));
    let exe = std::env::current_exe().map_err(|error| {
        KestrelError::internal("Unable to locate the application executable.")
            .with_detail(error.to_string())
    })?;
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), KestrelError>>();
    let out_for_launch = out_path.clone();
    std::thread::spawn(move || {
        let result = platform_phase15::launch_volume_scan_helper(&exe, &out_for_launch);
        let _ = tx.send(result);
    });
    let started = Instant::now();
    let mut launch_result: Option<Result<(), KestrelError>> = None;
    loop {
        match rx.try_recv() {
            Ok(result) => launch_result = Some(result),
            Err(std::sync::mpsc::TryRecvError::Empty)
            | Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
        }
        if let Some(Err(error)) = &launch_result {
            let _ = fs::remove_file(&out_path);
            return Err(error.clone());
        }
        if launch_result.is_some() {
            // The helper process has exited (success, cancel or failure).
            let result = if out_path.is_file() {
                let bytes = fs::read(&out_path).map_err(|error| {
                    KestrelError::internal("The volume scan result could not be read.")
                        .with_detail(error.to_string())
                });
                let _ = fs::remove_file(&out_path);
                bytes.and_then(|bytes| {
                    let mut list: VolumeDeviceList =
                        serde_json::from_slice(&bytes).map_err(|error| {
                            KestrelError::internal(
                                "The volume scan helper returned an invalid result.",
                            )
                            .with_detail(error.to_string())
                        })?;
                    list.elevated = true;
                    Ok(list)
                })
            } else {
                Err(KestrelError::access_denied(
                    "Administrator permission was not granted or the read-only volume scan failed.",
                ))
            };
            return result;
        }
        if started.elapsed() > HELPER_TIMEOUT {
            let _ = fs::remove_file(&out_path);
            return Err(KestrelError::internal(
                "The read-only volume scan timed out. You can cancel or try again.",
            ));
        }
        std::thread::sleep(Duration::from_millis(70));
    }
}

// ---------------------------------------------------------------------------
// Privileged broker helper (elevated process side) and launcher
// ---------------------------------------------------------------------------

struct PlatformBrokerOpener;

impl BrokerOpener for PlatformBrokerOpener {
    fn open(
        &self,
        device: &str,
        writable: bool,
    ) -> Result<Arc<dyn kestrel_volume::BlockDevice>, String> {
        platform_phase15::open_raw_device(device, writable)
    }
}

/// Entry point for `kestrel --volume-broker-helper <endpoint> <token>` (the
/// on-demand elevated helper). Connects to the app's private endpoint, serves
/// one bounded volume session and exits when it closes.
pub fn run_volume_broker_helper(endpoint: &str, token: &str) -> i32 {
    if endpoint.is_empty() || token.is_empty() {
        return 2;
    }
    let connection = match BrokerConnection::connect(endpoint) {
        Ok(connection) => connection,
        Err(_) => return 3,
    };
    let host = host_platform();
    kestrel_volume::broker::run_broker_server(connection, token, host, &PlatformBrokerOpener)
}

/// Launches the same executable elevated for one broker session via the
/// platform UAC/pkexec adapter.
pub struct PlatformBrokerLauncher {
    exe: PathBuf,
}

impl BrokerLauncher for PlatformBrokerLauncher {
    fn launch(&self, endpoint: &str, token: &str) -> Result<(), String> {
        platform_phase15::launch_volume_broker_helper(&self.exe, endpoint, token).map_err(|error| {
            match error.detail {
                Some(detail) => format!("{}: {detail}", error.message),
                None => error.message,
            }
        })
    }
}

/// Builds the app-wide volume manager with the helper, broker launcher and
/// consent path configured. Called once by `AppState::new`.
fn host_platform() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn build_volume_manager(paths: &AppPaths) -> Arc<VolumeManager> {
    let host = host_platform();
    let manager = Arc::new(VolumeManager::new(host));
    manager.configure_consent_path(Some(paths.config_dir.join("volume-write-consent.json")));
    if let Ok(exe) = std::env::current_exe() {
        manager.configure_helper_command(Some(kestrel_volume::fs::HelperCommand::same_executable(
            exe.clone(),
            "--volume-read-helper",
        )));
        manager.configure_broker_launcher(Some(Arc::new(PlatformBrokerLauncher { exe })));
    }
    manager
}

// ---------------------------------------------------------------------------
// Typed DTOs for the volume browser / write consent / encrypted unlock flow
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedVolumeDto {
    pub location: LocationRef,
    pub info: VolumeInfo,
    pub capabilities: FsCapabilities,
    pub write_enabled: bool,
    pub write_available: bool,
    pub dirty: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl From<OpenedVolume> for OpenedVolumeDto {
    fn from(opened: OpenedVolume) -> Self {
        Self {
            location: opened.location,
            info: opened.info,
            capabilities: opened.capabilities,
            write_enabled: opened.write_enabled,
            write_available: opened.write_available,
            dirty: opened.dirty,
            note: opened.note,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeChoiceDto {
    pub stable_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
    pub index: u32,
    pub encrypted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl From<VolumeChoice> for VolumeChoiceDto {
    fn from(choice: VolumeChoice) -> Self {
        Self {
            stable_id: choice.stable_id,
            name: choice.name,
            uuid: choice.uuid,
            index: choice.index,
            encrypted: choice.encrypted,
            note: choice.note,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OpenVolumeResponse {
    Opened {
        volume: OpenedVolumeDto,
    },
    Choose {
        container_label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        container_uuid: Option<String>,
        volumes: Vec<VolumeChoiceDto>,
    },
}

impl From<VolumeOpenOutcome> for OpenVolumeResponse {
    fn from(outcome: VolumeOpenOutcome) -> Self {
        match outcome {
            VolumeOpenOutcome::Opened(opened) => Self::Opened {
                volume: opened.into(),
            },
            VolumeOpenOutcome::Choose {
                container_label,
                container_uuid,
                volumes,
            } => Self::Choose {
                container_label,
                container_uuid,
                volumes: volumes.into_iter().map(Into::into).collect(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeHelperStatus {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<HelperCapabilities>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedVolumeEntry {
    pub path: String,
    pub name: String,
    pub is_folder: bool,
    pub size: u64,
}

// ---------------------------------------------------------------------------
// Discovery / image commands (register results with the volume manager)
// ---------------------------------------------------------------------------

/// Lists physical disks/partitions using the platform discovery layer. Never
/// opens raw devices for writing and never modifies any drive.
#[tauri::command]
pub async fn list_volume_devices(
    state: State<'_, AppState>,
) -> Result<VolumeDeviceList, KestrelError> {
    let list = tokio::task::spawn_blocking(platform_phase15::discover_volumes)
        .await
        .unwrap_or_else(|error| VolumeDeviceList {
            warnings: vec![format!("Volume discovery failed: {error}")],
            ..VolumeDeviceList::default()
        });
    state.volume.register_device_list(&list);
    Ok(list)
}

/// Runs the read-only discovery helper with Administrator/root permission so
/// OS-unmounted partitions (Mac APFS/HFS+, Linux ext4, hidden boot sticks)
/// become visible in the Volume Hub.
#[tauri::command]
pub async fn scan_volume_devices_elevated(
    state: State<'_, AppState>,
) -> Result<VolumeDeviceList, KestrelError> {
    let list = tokio::task::spawn_blocking(run_elevated_scan)
        .await
        .map_err(|error| {
            KestrelError::internal("The volume scan task failed.").with_detail(error.to_string())
        })??;
    state.volume.register_device_list(&list);
    Ok(list)
}

/// Validates and scans a disk image file (`.img`, `.iso`, raw dump) read-only.
pub fn scan_volume_image_impl(raw_path: &str) -> Result<VolumeImageScan, KestrelError> {
    let trimmed = raw_path.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input(
            "Enter a disk image path (.img, .iso, .bin).",
        ));
    }
    let path = Path::new(trimmed);
    let metadata = fs::metadata(path).map_err(|error| {
        KestrelError::not_found("The disk image could not be opened.")
            .with_location(trimmed)
            .with_detail(error.to_string())
    })?;
    if !metadata.is_file() {
        return Err(
            KestrelError::invalid_input("The image path is not a file.").with_location(trimmed)
        );
    }
    let host = host_platform();
    scan_image(path, host).map_err(|error| {
        KestrelError::new(
            ErrorCode::InvalidInput,
            "The image could not be read as a disk image.",
        )
        .with_location(trimmed)
        .with_detail(error.to_string())
    })
}

#[tauri::command]
pub async fn scan_volume_image(
    state: State<'_, AppState>,
    path: String,
) -> Result<VolumeImageScan, KestrelError> {
    let scan = tokio::task::spawn_blocking(move || scan_volume_image_impl(&path))
        .await
        .map_err(|error| {
            KestrelError::internal("The image scan task failed.").with_detail(error.to_string())
        })??;
    state.volume.register_image_scan(&scan);
    Ok(scan)
}

// ---------------------------------------------------------------------------
// Open / browse / write consent / encrypted unlock / eject commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_volume_helper_status(
    state: State<'_, AppState>,
) -> Result<VolumeHelperStatus, KestrelError> {
    let manager = Arc::clone(&state.volume);
    let capabilities = tokio::task::spawn_blocking(move || manager.helper_capabilities())
        .await
        .map_err(|error| {
            KestrelError::internal("Volume helper status task failed.")
                .with_detail(error.to_string())
        })?;
    Ok(VolumeHelperStatus {
        available: capabilities.is_some(),
        capabilities,
    })
}

/// Opens a discovered volume read-only (or with a previously remembered write
/// consent). APFS containers with multiple volumes return `Choose`.
#[tauri::command]
pub async fn open_volume(
    state: State<'_, AppState>,
    stable_id: String,
    password: Option<String>,
    selector: Option<HelperVolumeSelector>,
) -> Result<OpenVolumeResponse, KestrelError> {
    if stable_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A volume id is required."));
    }
    let manager = Arc::clone(&state.volume);
    let password = password.map(zeroize::Zeroizing::new);
    let outcome = tokio::task::spawn_blocking(move || {
        manager.open(
            &stable_id,
            password.as_deref().map(String::as_str),
            selector,
        )
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Volume open task failed.").with_detail(error.to_string())
    })?
    .map_err(|error| error.to_kestrel())?;
    Ok(outcome.into())
}

/// Explicit, per-session confirmation to edit a safely writable volume.
#[tauri::command]
pub async fn enable_volume_write(
    state: State<'_, AppState>,
    location: LocationRef,
    remember: bool,
) -> Result<OpenedVolumeDto, KestrelError> {
    let manager = Arc::clone(&state.volume);
    let opened = tokio::task::spawn_blocking(move || manager.enable_write(&location, remember))
        .await
        .map_err(|error| {
            KestrelError::internal("Enable volume editing task failed.")
                .with_detail(error.to_string())
        })?
        .map_err(|error| error.to_kestrel())?;
    Ok(opened.into())
}

/// Returns filesystem info, capabilities and write state for a volume location.
#[tauri::command]
pub async fn volume_location_info(
    state: State<'_, AppState>,
    location: LocationRef,
) -> Result<OpenedVolumeDto, KestrelError> {
    let manager = Arc::clone(&state.volume);
    let opened = tokio::task::spawn_blocking(move || manager.opened_for_location(&location))
        .await
        .map_err(|error| {
            KestrelError::internal("Volume info task failed.").with_detail(error.to_string())
        })?
        .map_err(|error| error.to_kestrel())?;
    Ok(opened.into())
}

#[tauri::command]
pub fn volume_parent_location(
    state: State<'_, AppState>,
    location: LocationRef,
) -> Result<Option<LocationRef>, KestrelError> {
    state
        .volume
        .parent_location(&location)
        .map_err(|error| error.to_kestrel())
}

/// Streams a volume folder listing as `Entry` batches over a Tauri channel,
/// off the UI thread and cancellable through `cancel_stream`.
#[tauri::command]
pub async fn list_volume_directory_stream(
    state: State<'_, AppState>,
    request_id: String,
    location: LocationRef,
    batch_size: usize,
    on_batch: Channel<DirEntryBatchEvent>,
) -> Result<StreamSummary, KestrelError> {
    if request_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("requestId must not be empty."));
    }
    if location.provider != ProviderKind::Volume {
        return Err(KestrelError::invalid_input(
            "The location is not a volume location.",
        ));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancel_flags
        .lock()
        .insert(request_id.clone(), Arc::clone(&cancel));
    let manager = Arc::clone(&state.volume);
    let request_for_task = request_id.clone();
    let batch_size = batch_size.clamp(1, 5000);
    let result = tokio::task::spawn_blocking(move || -> Result<StreamSummary, KestrelError> {
        let started = Instant::now();
        if cancel.load(Ordering::SeqCst) {
            return Ok(StreamSummary {
                items: 0,
                batches: 0,
                cancelled: true,
                skipped_errors: 0,
                elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
                first_batch_ms: None,
            });
        }
        let entries = manager
            .read_dir_for_location(&location)
            .map_err(|error| error.to_kestrel())?;
        let total = entries.len();
        let mut items = 0u64;
        let mut batches = 0u32;
        let mut first_batch_ms: Option<f64> = None;
        let mut cancelled = false;
        if total == 0 {
            if cancel.load(Ordering::SeqCst) {
                cancelled = true;
            } else {
                first_batch_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
                batches = 1;
                if on_batch
                    .send(DirEntryBatchEvent {
                        request_id: request_for_task.clone(),
                        entries: Vec::new(),
                        is_final: true,
                    })
                    .is_err()
                {
                    cancelled = true;
                }
            }
        } else {
            for (chunk_index, chunk) in entries.chunks(batch_size).enumerate() {
                if cancel.load(Ordering::SeqCst) {
                    cancelled = true;
                    break;
                }
                if first_batch_ms.is_none() {
                    first_batch_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
                }
                let is_final = (chunk_index + 1) * batch_size >= total;
                let chunk_entries = chunk.to_vec();
                items += chunk_entries.len() as u64;
                batches += 1;
                if on_batch
                    .send(DirEntryBatchEvent {
                        request_id: request_for_task.clone(),
                        entries: chunk_entries,
                        is_final,
                    })
                    .is_err()
                {
                    cancelled = true;
                    break;
                }
                if is_final {
                    break;
                }
            }
        }
        Ok(StreamSummary {
            items,
            batches,
            cancelled,
            skipped_errors: 0,
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            first_batch_ms,
        })
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Volume directory stream task failed.")
            .with_detail(error.to_string())
    })?;
    state.cancel_flags.lock().remove(&request_id);
    result
}

/// Explicit unlock attempt for BitLocker/LUKS volumes. The password is
/// zeroized after the helper call and is never persisted or logged.
#[tauri::command]
pub async fn unlock_volume(
    state: State<'_, AppState>,
    stable_id: String,
    password: String,
) -> Result<HelperResponse, KestrelError> {
    if stable_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A volume id is required."));
    }
    let manager = Arc::clone(&state.volume);
    let password = zeroize::Zeroizing::new(password);
    tokio::task::spawn_blocking(move || manager.unlock_encrypted(&stable_id, &password))
        .await
        .map_err(|error| {
            KestrelError::internal("Volume unlock task failed.").with_detail(error.to_string())
        })?
        .map_err(|error| error.to_kestrel())
}

fn operation_uses_volume(job: &kestrel_ops::OperationJob, stable_id: &str) -> bool {
    job.status.is_active()
        && (job.sources.iter().any(|value| value.contains(stable_id))
            || job
                .destination
                .as_deref()
                .is_some_and(|value| value.contains(stable_id))
            || job.items.iter().any(|item| {
                item.source.contains(stable_id)
                    || item
                        .destination
                        .as_deref()
                        .is_some_and(|value| value.contains(stable_id))
            }))
}

/// Safely eject: refuses while a volume operation is active, flushes and
/// closes Kestrel's session and, for OS-mounted removable volumes, asks the
/// platform to eject/unmount the drive.
#[tauri::command]
pub async fn safely_eject_volume(
    state: State<'_, AppState>,
    stable_id: String,
) -> Result<(), KestrelError> {
    if stable_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("A volume id is required."));
    }
    let registration = state.volume.registration(&stable_id).ok_or_else(|| {
        KestrelError::not_found("This volume is no longer available.")
            .with_location(stable_id.clone())
    })?;
    let active = state
        .operations
        .list_jobs()
        .iter()
        .any(|job| operation_uses_volume(job, &stable_id));
    if active {
        return Err(KestrelError::new(
            ErrorCode::FileInUse,
            "An operation is still using this volume. Wait for it to finish or cancel it before ejecting.",
        ));
    }
    let manager = Arc::clone(&state.volume);
    let volume_id = stable_id.clone();
    tokio::task::spawn_blocking(move || -> Result<(), KestrelError> {
        manager
            .flush_and_close(&volume_id)
            .map_err(|error| error.to_kestrel())?;
        if registration.os_mounted {
            if let Some(mount) = registration.mount_point.as_deref() {
                platform_bridge::platform().eject_drive(mount)?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Volume eject task failed.").with_detail(error.to_string())
    })?
}

// ---------------------------------------------------------------------------
// Read-only staging for Open With, drag-out and previews (bounded, cleaned up)
// ---------------------------------------------------------------------------

fn staging_root(paths: &AppPaths) -> PathBuf {
    paths.cache_dir.join(VOLUME_STAGING_DIR)
}

pub fn clear_volume_staging_dir(paths: &AppPaths) {
    let root = staging_root(paths);
    let _ = fs::remove_dir_all(root);
}

fn sanitize_staged_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = cleaned.trim_end_matches(['.', ' ']).to_string();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "item".to_string();
    }
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'));
    if reserved {
        format!("_{trimmed}")
    } else {
        trimmed
    }
}

/// Per-request staging limits so a hostile/huge volume tree cannot fill the
/// cache directory or stage unbounded bytes.
const VOLUME_STAGE_MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
const VOLUME_STAGE_MAX_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
const VOLUME_STAGE_MAX_ENTRIES: usize = 4096;

struct StageBudget {
    remaining_bytes: u64,
    remaining_entries: usize,
}

impl StageBudget {
    fn new() -> Self {
        Self {
            remaining_bytes: VOLUME_STAGE_MAX_TOTAL_BYTES,
            remaining_entries: VOLUME_STAGE_MAX_ENTRIES,
        }
    }

    fn take_entry(&mut self) -> Result<(), KestrelError> {
        if self.remaining_entries == 0 {
            return Err(KestrelError::invalid_input(
                "The volume folder has too many items to stage.",
            ));
        }
        self.remaining_entries -= 1;
        Ok(())
    }

    fn take_bytes(&mut self, bytes: u64) -> Result<(), KestrelError> {
        if bytes > self.remaining_bytes {
            return Err(KestrelError::invalid_input(
                "The volume staging area limit would be exceeded.",
            ));
        }
        self.remaining_bytes -= bytes;
        Ok(())
    }
}

/// Returns a unique staged file name for one directory. Sanitization can map
/// distinct volume names to the same local name, so collisions get a numeric
/// suffix instead of overwriting or merging entries.
fn unique_staged_name(name: &str, used: &mut HashSet<String>) -> String {
    let base = sanitize_staged_name(name);
    if used.insert(base.to_lowercase()) {
        return base;
    }
    let (stem, extension) = match base.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => {
            (stem.to_string(), format!(".{ext}"))
        }
        _ => (base.clone(), String::new()),
    };
    for counter in 2..=10_000u32 {
        let candidate = format!("{stem} ({counter}){extension}");
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    let fallback = format!("{stem} ({}){extension}", uuid::Uuid::new_v4().simple());
    used.insert(fallback.to_lowercase());
    fallback
}

fn copy_volume_file_stream(
    reader: &dyn VolumeReadAt,
    destination: &Path,
    limit_bytes: u64,
    cancel: &dyn Fn() -> bool,
) -> Result<u64, KestrelError> {
    use std::io::Write;
    let total = reader.len();
    if total > limit_bytes {
        return Err(KestrelError::invalid_input(
            "The volume file is larger than the preview staging limit.",
        ));
    }
    let mut file = fs::File::create(destination).map_err(|error| {
        KestrelError::internal("Unable to create the staged preview file.")
            .with_detail(error.to_string())
    })?;
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut offset = 0u64;
    while offset < total {
        if cancel() {
            return Err(KestrelError::cancelled());
        }
        let len = (total - offset).min(buffer.len() as u64) as usize;
        let read = reader
            .read_at(offset, &mut buffer[..len])
            .map_err(|error| error.to_kestrel())?;
        if read == 0 {
            return Err(KestrelError::internal(
                "The volume returned fewer bytes than the file size.",
            ));
        }
        file.write_all(&buffer[..read]).map_err(|error| {
            KestrelError::internal("Unable to write the staged volume file.")
                .with_detail(error.to_string())
        })?;
        offset += read as u64;
    }
    file.sync_all().map_err(|error| {
        KestrelError::internal("Unable to flush the staged volume file.")
            .with_detail(error.to_string())
    })?;
    Ok(total)
}

fn stage_volume_node(
    session: &Arc<kestrel_volume::VolumeSession>,
    inner: &str,
    local: &Path,
    depth: usize,
    budget: &mut StageBudget,
) -> Result<u64, KestrelError> {
    if depth > 128 {
        return Err(KestrelError::invalid_input(
            "The volume folder is nested too deeply to stage.",
        ));
    }
    budget.take_entry()?;
    let meta = session.stat(inner).map_err(|error| error.to_kestrel())?;
    if meta.is_symlink || meta.kind == VolumeItemKind::Symlink {
        return Err(KestrelError::unsupported(
            "Symbolic links cannot be opened or dragged from a volume in Kestrel v1.",
        ));
    }
    if meta.kind.is_folder() {
        fs::create_dir_all(local).map_err(|error| {
            KestrelError::internal("Unable to create the staging folder.")
                .with_detail(error.to_string())
        })?;
        let mut total = 0u64;
        let mut used_names = HashSet::new();
        for entry in session
            .read_dir(inner)
            .map_err(|error| error.to_kestrel())?
        {
            if entry.is_symlink || entry.kind == VolumeItemKind::Symlink {
                continue;
            }
            let child_inner = kestrel_volume::fs::path::join_inner_path(inner, &entry.name);
            let child_local = local.join(unique_staged_name(&entry.name, &mut used_names));
            let child_size =
                stage_volume_node(session, &child_inner, &child_local, depth + 1, budget)?;
            total = total.saturating_add(child_size);
        }
        Ok(total)
    } else {
        let reader = session
            .open_read(inner)
            .map_err(|error| error.to_kestrel())?;
        let size = reader.len();
        if size > VOLUME_STAGE_MAX_FILE_BYTES {
            return Err(KestrelError::invalid_input(
                "The volume file is larger than the preview staging limit.",
            ));
        }
        budget.take_bytes(size)?;
        copy_volume_file_stream(reader.as_ref(), local, VOLUME_STAGE_MAX_FILE_BYTES, &|| {
            false
        })
    }
}

/// Stages a read-only copy of a volume entry in the app's temp cache for Open
/// With and native drag-out. Staging is cleared on app shutdown/next start.
#[tauri::command]
pub async fn stage_volume_entry(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<StagedVolumeEntry, KestrelError> {
    let manager = Arc::clone(&state.volume);
    let root = staging_root(&state.paths);
    tokio::task::spawn_blocking(move || -> Result<StagedVolumeEntry, KestrelError> {
        let (session, inner) = manager
            .session_for_entry_id(&entry_id)
            .map_err(|error| error.to_kestrel())?;
        let meta = session.stat(&inner).map_err(|error| error.to_kestrel())?;
        let name = {
            let base = file_name_of(&inner);
            if base.is_empty() {
                "volume-item".to_string()
            } else {
                base.to_string()
            }
        };
        let job_dir = root.join(uuid::Uuid::new_v4().simple().to_string());
        fs::create_dir_all(&job_dir).map_err(|error| {
            KestrelError::internal("Unable to create the volume staging folder.")
                .with_detail(error.to_string())
        })?;
        let local = job_dir.join(sanitize_staged_name(&name));
        let mut budget = StageBudget::new();
        let result = stage_volume_node(&session, &inner, &local, 0, &mut budget);
        match result {
            Ok(size) => Ok(StagedVolumeEntry {
                path: local.to_string_lossy().to_string(),
                name,
                is_folder: meta.kind.is_folder(),
                size,
            }),
            Err(error) => {
                let _ = fs::remove_dir_all(&job_dir);
                Err(error)
            }
        }
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Volume staging task failed.").with_detail(error.to_string())
    })?
}

fn preview_fallback(
    status: PreviewStatus,
    kind: &str,
    entry_id: &str,
    name: &str,
    message: impl Into<String>,
) -> PreviewDocument {
    PreviewDocument::new(status, kind, entry_id, name).message(message)
}

fn preview_status_for_volume_error(error: &VolumeFsError) -> PreviewStatus {
    match error {
        VolumeFsError::NotFound(_) => PreviewStatus::NotFound,
        VolumeFsError::Locked { .. } | VolumeFsError::WrongPassword(_) => PreviewStatus::Encrypted,
        VolumeFsError::Cancelled => PreviewStatus::Cancelled,
        VolumeFsError::Corrupt(_) => PreviewStatus::Corrupt,
        VolumeFsError::HelperMissing { .. }
        | VolumeFsError::Unsupported(_)
        | VolumeFsError::ReadOnly(_) => PreviewStatus::Unsupported,
        VolumeFsError::TooLarge(_) => PreviewStatus::TooLarge,
        _ => PreviewStatus::Error,
    }
}

/// Builds a preview for a `volume-entry:<hex>` id by streaming the file into a
/// bounded temporary staging file (cleaned up immediately after previewing),
/// then reusing the regular preview handlers.
#[allow(clippy::too_many_arguments)]
pub fn preview_volume_entry(
    manager: &Arc<VolumeManager>,
    entry_id: &str,
    previews: &PreviewService,
    options: &PreviewOptions,
    cache_limit: u64,
    cancel: &dyn Fn() -> bool,
    root: &Path,
) -> PreviewDocument {
    let name_fallback = parse_volume_entry_id(entry_id)
        .map(|parsed| {
            let base = file_name_of(&parsed.inner);
            if base.is_empty() {
                "volume-item".to_string()
            } else {
                base.to_string()
            }
        })
        .unwrap_or_else(|| "volume-item".to_string());
    let (session, inner) = match manager.session_for_entry_id(entry_id) {
        Ok(value) => value,
        Err(error) => {
            let message = error.message();
            return preview_fallback(
                preview_status_for_volume_error(&error),
                "unknown",
                entry_id,
                &name_fallback,
                message,
            );
        }
    };
    let meta = match session.stat(&inner) {
        Ok(meta) => meta,
        Err(error) => {
            let message = error.message();
            return preview_fallback(
                preview_status_for_volume_error(&error),
                "unknown",
                entry_id,
                &name_fallback,
                message,
            );
        }
    };
    let name = {
        let base = file_name_of(&inner);
        if base.is_empty() {
            name_fallback
        } else {
            base.to_string()
        }
    };
    if meta.kind.is_folder() {
        return preview_fallback(
            PreviewStatus::Unsupported,
            "folder",
            entry_id,
            &name,
            "Folder previews are not available for volume entries. Open the folder to browse it.",
        );
    }
    if meta.is_symlink || meta.kind == VolumeItemKind::Symlink {
        return preview_fallback(
            PreviewStatus::Unsupported,
            "shortcut",
            entry_id,
            &name,
            "Symbolic links on volumes are not followed for previews in Kestrel v1.",
        );
    }
    if meta.size > MAX_VOLUME_PREVIEW_STAGE_BYTES {
        return preview_fallback(
            PreviewStatus::TooLarge,
            "unknown",
            entry_id,
            &name,
            format!(
                "This file is {} MB, larger than the {} MB volume preview staging limit.",
                meta.size / (1024 * 1024),
                MAX_VOLUME_PREVIEW_STAGE_BYTES / (1024 * 1024)
            ),
        );
    }
    if cancel() {
        return preview_fallback(
            PreviewStatus::Cancelled,
            "unknown",
            entry_id,
            &name,
            "Preview was cancelled.",
        );
    }
    let temp_dir = root.join(uuid::Uuid::new_v4().simple().to_string());
    if let Err(error) = fs::create_dir_all(&temp_dir) {
        return preview_fallback(
            PreviewStatus::Error,
            "unknown",
            entry_id,
            &name,
            format!("Unable to create the preview staging folder: {error}"),
        );
    }
    let staged = temp_dir.join(sanitize_staged_name(&name));
    let streamed = (|| -> Result<(), KestrelError> {
        let reader = session
            .open_read(&inner)
            .map_err(|error| error.to_kestrel())?;
        copy_volume_file_stream(
            reader.as_ref(),
            &staged,
            MAX_VOLUME_PREVIEW_STAGE_BYTES,
            cancel,
        )?;
        Ok(())
    })();
    if let Err(error) = streamed {
        let _ = fs::remove_dir_all(&temp_dir);
        let status = if error.code == ErrorCode::Cancelled {
            PreviewStatus::Cancelled
        } else {
            PreviewStatus::Error
        };
        return preview_fallback(status, "unknown", entry_id, &name, error.message);
    }
    let mut document = previews.preview(&staged.to_string_lossy(), options, cancel, cache_limit);
    let _ = fs::remove_dir_all(&temp_dir);
    document.path = entry_id.to_string();
    document.name = name;
    if document.size.is_none() {
        document.size = Some(meta.size);
    }
    if document.modified_ms.is_none() {
        document.modified_ms = meta.modified_ms;
    }
    document
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_output_path_is_confined_to_a_private_per_run_temp_directory() {
        let dir = PrivateTempDir::create("kestrel-elevated").unwrap();
        let good = dir.path().join("volume-scan-abc123.json");
        assert!(is_valid_helper_output(&good));
        let outside = std::env::temp_dir().join("volume-scan-outside.json");
        assert!(!is_valid_helper_output(&outside));
        let wrong_name = dir.path().join("other.json");
        assert!(!is_valid_helper_output(&wrong_name));
        let traversal = dir.path().join("..").join("volume-scan-x.json");
        assert!(!is_valid_helper_output(&traversal));
        // The old shared, pre-creatable directory name is rejected.
        let shared = std::env::temp_dir().join("kestrel-elevated");
        let _ = fs::create_dir_all(&shared);
        assert!(!is_valid_helper_output(
            &shared.join("volume-scan-abc123.json")
        ));
        let _ = fs::remove_dir(&shared);
    }

    #[test]
    fn scan_volume_image_impl_validates_input_and_detects_iso() {
        assert!(scan_volume_image_impl("   ").is_err());
        let directory = tempfile::tempdir().unwrap();
        let dir_path = directory.path().to_string_lossy().to_string();
        let error = scan_volume_image_impl(&dir_path).unwrap_err();
        assert_eq!(error.code, kestrel_core::ErrorCode::InvalidInput);

        let image_path = directory.path().join("tiny.iso");
        let mut bytes = vec![0u8; 0x8000 + 2048];
        bytes[0x8000] = 1;
        bytes[0x8001..0x8006].copy_from_slice(b"CD001");
        bytes[0x8000 + 40..0x8000 + 46].copy_from_slice(b"LINUXI");
        fs::write(&image_path, bytes).unwrap();
        let result = scan_volume_image_impl(&image_path.to_string_lossy()).unwrap();
        assert_eq!(result.file_name, "tiny.iso");
        assert_eq!(result.volumes.len(), 1);
        assert_eq!(result.volumes[0].fs.kind, kestrel_volume::FsKind::Iso9660);

        let missing =
            scan_volume_image_impl(&directory.path().join("missing.img").to_string_lossy())
                .unwrap_err();
        assert_eq!(missing.code, kestrel_core::ErrorCode::NotFound);
    }

    #[test]
    fn staged_names_are_sanitized_for_windows_hosts() {
        assert_eq!(sanitize_staged_name("normal.txt"), "normal.txt");
        assert_eq!(sanitize_staged_name("bad:name?.txt"), "bad_name_.txt");
        assert_eq!(sanitize_staged_name("trailing. . "), "trailing");
        assert_eq!(sanitize_staged_name("CON"), "_CON");
        assert_eq!(sanitize_staged_name(".."), "item");
        assert_eq!(sanitize_staged_name(""), "item");
    }

    #[test]
    fn open_volume_response_serializes_camel_case_tagged_payloads() {
        let response = OpenVolumeResponse::Opened {
            volume: OpenedVolumeDto {
                location: LocationRef::new(ProviderKind::Volume, "vol-1/1/", "Test"),
                info: VolumeInfo::new(kestrel_volume::FsKind::Exfat, 1024),
                capabilities: FsCapabilities::read_only(true, 255),
                write_enabled: false,
                write_available: true,
                dirty: false,
                note: Some("Read-only.".into()),
            },
        };
        let json = serde_json::to_value(&response).unwrap();
        assert_eq!(json["kind"], "opened");
        assert_eq!(json["volume"]["writeAvailable"], true);
        assert_eq!(json["volume"]["location"]["provider"], "volume");
        let choose = OpenVolumeResponse::Choose {
            container_label: "APFS".into(),
            container_uuid: None,
            volumes: vec![VolumeChoiceDto {
                stable_id: "vol-child".into(),
                name: "Macintosh HD".into(),
                uuid: Some("uuid-1".into()),
                index: 1,
                encrypted: false,
                note: None,
            }],
        };
        let json = serde_json::to_value(&choose).unwrap();
        assert_eq!(json["kind"], "choose");
        assert_eq!(json["containerLabel"], "APFS");
        assert_eq!(json["volumes"][0]["stableId"], "vol-child");
    }
}

#[cfg(test)]
mod staging_tests {
    use super::*;

    #[test]
    fn sanitized_staging_names_do_not_collide() {
        let mut used = HashSet::new();
        let first = unique_staged_name("a:b.txt", &mut used);
        let second = unique_staged_name("a?b.txt", &mut used);
        assert_eq!(first, "a_b.txt");
        assert_eq!(second, "a_b (2).txt");
        assert_ne!(first.to_lowercase(), second.to_lowercase());
        assert_eq!(unique_staged_name("CON", &mut used), "_CON");
    }

    #[test]
    fn staging_budget_enforces_size_and_entry_caps() {
        let mut budget = StageBudget::new();
        assert!(budget.take_bytes(VOLUME_STAGE_MAX_TOTAL_BYTES).is_ok());
        assert!(budget.take_bytes(1).is_err());
        let mut entries = StageBudget::new();
        for _ in 0..VOLUME_STAGE_MAX_ENTRIES {
            assert!(entries.take_entry().is_ok());
        }
        assert!(entries.take_entry().is_err());
    }
}
