//! Phase 15.1 Tauri commands: read-only volume discovery, the elevated
//! read-only scan helper and disk-image inspection.
//!
//! Security: the webview only receives typed DTOs and opaque ids. The helper
//! accepts a single output path restricted to `<temp>/kestrel-elevated` with a
//! `volume-scan-*.json` filename and writes the normalized discovery JSON.

use kestrel_core::KestrelError;
use kestrel_volume::{scan_image, VolumeDeviceList, VolumeImageScan};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[cfg(not(windows))]
use kestrel_platform_linux::phase15 as platform_phase15;
#[cfg(windows)]
use kestrel_platform_win::phase15 as platform_phase15;

const HELPER_PREFIX: &str = "volume-scan-";
const HELPER_TIMEOUT: Duration = Duration::from_secs(180);

fn helper_dir() -> PathBuf {
    std::env::temp_dir().join("kestrel-elevated")
}

fn prepare_helper_dir() -> Result<PathBuf, KestrelError> {
    let dir = helper_dir();
    fs::create_dir_all(&dir).map_err(|error| {
        KestrelError::internal("Unable to create the volume helper directory.")
            .with_detail(error.to_string())
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    Ok(dir)
}

/// The helper may only write a `volume-scan-*.json` file inside the app's
/// dedicated temporary directory (no arbitrary write target from a crafted
/// shortcut or command line).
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
    let (Ok(parent), Ok(expected)) = (fs::canonicalize(parent), fs::canonicalize(helper_dir()))
    else {
        return false;
    };
    parent == expected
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
        let _ = fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o600));
    }
    if fs::rename(&temp_path, path).is_err() {
        let _ = fs::remove_file(&temp_path);
        return 5;
    }
    0
}

fn run_elevated_scan() -> Result<VolumeDeviceList, KestrelError> {
    let dir = prepare_helper_dir()?;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let out_path = dir.join(format!("{HELPER_PREFIX}{token}.json"));
    if out_path.exists() {
        let _ = fs::remove_file(&out_path);
    }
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

/// Lists physical disks/partitions using the platform discovery layer. Never
/// opens raw devices for writing and never modifies any drive.
#[tauri::command]
pub async fn list_volume_devices() -> VolumeDeviceList {
    tokio::task::spawn_blocking(platform_phase15::discover_volumes)
        .await
        .unwrap_or_else(|error| VolumeDeviceList {
            warnings: vec![format!("Volume discovery failed: {error}")],
            ..VolumeDeviceList::default()
        })
}

/// Runs the read-only discovery helper with Administrator/root permission so
/// OS-unmounted partitions (Mac APFS/HFS+, Linux ext4, hidden boot sticks)
/// become visible in the Volume Hub.
#[tauri::command]
pub async fn scan_volume_devices_elevated() -> Result<VolumeDeviceList, KestrelError> {
    tokio::task::spawn_blocking(run_elevated_scan)
        .await
        .map_err(|error| {
            KestrelError::internal("The volume scan task failed.").with_detail(error.to_string())
        })?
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
    let host = if cfg!(windows) { "windows" } else { "linux" };
    scan_image(path, host).map_err(|error| {
        KestrelError::new(
            kestrel_core::ErrorCode::InvalidInput,
            "The image could not be read as a disk image.",
        )
        .with_location(trimmed)
        .with_detail(error.to_string())
    })
}

#[tauri::command]
pub async fn scan_volume_image(path: String) -> Result<VolumeImageScan, KestrelError> {
    tokio::task::spawn_blocking(move || scan_volume_image_impl(&path))
        .await
        .map_err(|error| {
            KestrelError::internal("The image scan task failed.").with_detail(error.to_string())
        })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_output_path_is_confined_to_the_app_temp_directory() {
        let _dir = prepare_helper_dir().unwrap();
        let good = helper_dir().join("volume-scan-abc123.json");
        assert!(is_valid_helper_output(&good));
        let outside = std::env::temp_dir().join("volume-scan-outside.json");
        assert!(!is_valid_helper_output(&outside));
        let wrong_name = helper_dir().join("other.json");
        assert!(!is_valid_helper_output(&wrong_name));
        let traversal = helper_dir().join("..").join("volume-scan-x.json");
        assert!(!is_valid_helper_output(&traversal));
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
}
