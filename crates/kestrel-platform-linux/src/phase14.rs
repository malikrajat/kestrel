//! Phase 14.07 deferred providers on Linux: GVFS portable-device mounts,
//! optional Tracker/Recoll external index connectors and WSL-management stubs.

use kestrel_core::phase14::{
    ExternalIndexConnector, ExternalIndexResult, LibraryInfo, PortableDeviceInfo,
};
use kestrel_core::KestrelError;
use std::path::{Path, PathBuf};
use std::time::Instant;

pub fn list_libraries() -> Vec<LibraryInfo> {
    Vec::new()
}

fn find_program(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::new();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[index + 1..index + 3]) {
                if let Ok(value) = u8::from_str_radix(hex, 16) {
                    out.push(value);
                    index += 3;
                    continue;
                }
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Converts a GVFS mount directory name (`mtp:host=...`, `gphoto2:...`) into a
/// portable-device descriptor. Pure for tests.
pub fn device_from_gvfs_name(parent: &Path, name: &str) -> Option<PortableDeviceInfo> {
    let (kind, rest) = if let Some(rest) = name.strip_prefix("mtp:") {
        ("mtp", rest)
    } else if let Some(rest) = name.strip_prefix("gphoto2:") {
        ("gphoto", rest)
    } else if name.starts_with("afc:") {
        ("other", name)
    } else {
        return None;
    };
    let mut label = rest.to_string();
    for part in rest.split(',') {
        if let Some((key, value)) = part.split_once('=') {
            if key.eq_ignore_ascii_case("host") || key.eq_ignore_ascii_case("name") {
                label = percent_decode(value);
                break;
            }
        }
    }
    if label.trim().is_empty() {
        label = "Portable device".into();
    }
    let path = parent.join(name);
    Some(PortableDeviceInfo {
        id: format!("portable:{name}"),
        name: label,
        kind: kind.to_string(),
        detail: "Mounted through GVFS (gvfsd-mtp / gvfsd-gphoto2)".into(),
        path: path.to_string_lossy().to_string(),
        can_browse: path.is_dir(),
    })
}

fn gvfs_root() -> Option<PathBuf> {
    if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR") {
        let path = PathBuf::from(runtime).join("gvfs");
        if path.is_dir() {
            return Some(path);
        }
    }
    #[cfg(target_os = "linux")]
    {
        let uid = unsafe { libc::getuid() };
        let path = PathBuf::from(format!("/run/user/{uid}/gvfs"));
        if path.is_dir() {
            return Some(path);
        }
    }
    None
}

pub fn list_portable_devices() -> Result<Vec<PortableDeviceInfo>, KestrelError> {
    let Some(root) = gvfs_root() else {
        return Ok(Vec::new());
    };
    let reader = std::fs::read_dir(&root).map_err(|error| {
        KestrelError::invalid_input("Could not list GVFS mounts.").with_detail(error.to_string())
    })?;
    let mut out = Vec::new();
    for entry in reader.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(device) = device_from_gvfs_name(&root, &name) {
            out.push(device);
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    Ok(out)
}

pub fn open_portable_device(path: &str) -> Result<(), KestrelError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input("Invalid portable device path."));
    }
    #[cfg(target_os = "linux")]
    {
        let xdg_open = find_program("xdg-open").ok_or_else(|| {
            KestrelError::unsupported(
                "xdg-open was not found; open the device from your file manager.",
            )
        })?;
        std::process::Command::new(xdg_open)
            .arg(trimmed)
            .spawn()
            .map_err(|error| {
                KestrelError::internal("Could not open the portable device.")
                    .with_detail(error.to_string())
            })?;
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = trimmed;
        Err(KestrelError::unsupported(
            "GVFS portable devices are only available on Linux.",
        ))
    }
}

pub fn validate_distro_name(_name: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn set_wsl_default_distro(_distro: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn terminate_wsl_distro(_distro: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn launch_wsl_distro(_distro: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn create_wsl_distro(_distro: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn import_wsl_distro(
    _distro: &str,
    _install_location: &str,
    _tar_path: &str,
    _version: u8,
) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn export_wsl_distro(_distro: &str, _tar_path: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn unregister_wsl_distro(_distro: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "WSL management is only available on Windows.",
    ))
}

pub fn list_external_index_connectors() -> Vec<ExternalIndexConnector> {
    let tracker = find_program("tracker3").is_some() || find_program("tracker").is_some();
    let recoll = find_program("recoll").is_some();
    vec![
        ExternalIndexConnector {
            id: "tracker".into(),
            name: "Tracker (GNOME)".into(),
            available: tracker,
            detail: if tracker {
                "Runs `tracker3 search` for optional indexed content lookups.".into()
            } else {
                "Tracker 3 was not found on PATH.".into()
            },
        },
        ExternalIndexConnector {
            id: "recoll".into(),
            name: "Recoll".into(),
            available: recoll,
            detail: if recoll {
                "Runs `recoll -t -q` for optional indexed content lookups.".into()
            } else {
                "Recoll was not found on PATH.".into()
            },
        },
        ExternalIndexConnector {
            id: "windows-search".into(),
            name: "Windows Search".into(),
            available: false,
            detail: "Windows Search is only available on Windows.".into(),
        },
    ]
}

pub fn search_external_index(
    connector: &str,
    query: &str,
    limit: usize,
) -> Result<ExternalIndexResult, KestrelError> {
    let trimmed = query.trim();
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input("Enter a search query."));
    }
    let limit = limit.clamp(1, 200);
    let started = Instant::now();
    #[cfg(target_os = "linux")]
    {
        let (program, args) = match connector {
            "tracker" => {
                let program = find_program("tracker3")
                    .or_else(|| find_program("tracker"))
                    .ok_or_else(|| KestrelError::unsupported("Tracker was not found on PATH."))?;
                (
                    program,
                    vec![
                        "search".to_string(),
                        "--limit".to_string(),
                        limit.to_string(),
                        trimmed.to_string(),
                    ],
                )
            }
            "recoll" => {
                let program = find_program("recoll")
                    .ok_or_else(|| KestrelError::unsupported("Recoll was not found on PATH."))?;
                (
                    program,
                    vec![
                        "-t".to_string(),
                        "-b".to_string(),
                        "-q".to_string(),
                        "-n".to_string(),
                        limit.to_string(),
                        trimmed.to_string(),
                    ],
                )
            }
            other => {
                return Err(KestrelError::unsupported(format!(
                    "External index connector '{other}' is not supported on this system."
                )))
            }
        };
        let output = std::process::Command::new(&program)
            .args(&args)
            .output()
            .map_err(|error| {
                KestrelError::internal("Could not run the external index connector.")
                    .with_detail(error.to_string())
            })?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(
                KestrelError::invalid_input("The external index search failed.")
                    .with_detail(detail.chars().take(500).collect::<String>()),
            );
        }
        let mut warnings = Vec::new();
        let connector_id = if connector == "recoll" {
            "recoll"
        } else {
            "tracker"
        };
        let mut items = Vec::new();
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if items.len() >= limit {
                break;
            }
            let raw = line.trim();
            if raw.is_empty() {
                continue;
            }
            // Tracker prints `file:///...` URIs; Recoll prints absolute paths.
            let path = match raw.strip_prefix("file://") {
                Some(rest) => percent_decode(rest),
                None => raw.to_string(),
            };
            let p = Path::new(&path);
            if !p.exists() {
                continue;
            }
            let name = p
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            let size = std::fs::metadata(p)
                .ok()
                .filter(|meta| meta.is_file())
                .map(|meta| meta.len());
            items.push(kestrel_core::phase14::ExternalIndexItem { path, name, size });
        }
        if items.is_empty() {
            warnings.push("No indexed results were found.".into());
        }
        Ok(ExternalIndexResult {
            connector: connector_id.into(),
            query: trimmed.to_string(),
            items,
            took_ms: started.elapsed().as_millis() as u64,
            warnings,
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (connector, limit, started);
        Err(KestrelError::unsupported(
            "Tracker and Recoll connectors are only available on Linux.",
        ))
    }
}

pub fn search_windows_index(
    query: &str,
    limit: usize,
) -> Result<ExternalIndexResult, KestrelError> {
    let _ = (query, limit);
    Err(KestrelError::unsupported(
        "Windows Search is only available on Windows.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gvfs_device_names() {
        let root = Path::new("/run/user/1000/gvfs");
        let mtp = device_from_gvfs_name(root, "mtp:host=Pixel%208").unwrap();
        assert_eq!(mtp.name, "Pixel 8");
        assert_eq!(mtp.kind, "mtp");
        assert!(mtp.path.ends_with("mtp:host=Pixel%208"));
        let camera = device_from_gvfs_name(root, "gphoto2:host=Canon%20EOS").unwrap();
        assert_eq!(camera.name, "Canon EOS");
        assert_eq!(camera.kind, "gphoto");
        assert!(device_from_gvfs_name(root, "smb-share:server=x").is_none());
    }

    #[test]
    fn rejects_empty_external_index_query() {
        assert!(search_external_index("tracker", " ", 10).is_err());
        assert!(search_windows_index("x", 10).is_err());
        assert!(set_wsl_default_distro("Ubuntu").is_err());
    }
}
