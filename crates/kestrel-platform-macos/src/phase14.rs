//! Phase 14.07 deferred providers on macOS: Spotlight connector and typed
//! stubs for libraries, portable devices and WSL management.

use crate::util::{macos_command, output_text, which};
use kestrel_core::phase14::{
    ExternalIndexConnector, ExternalIndexItem, ExternalIndexResult, LibraryInfo, PortableDeviceInfo,
};
use kestrel_core::KestrelError;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Instant;

pub fn list_libraries() -> Vec<LibraryInfo> {
    Vec::new()
}

pub fn list_portable_devices() -> Result<Vec<PortableDeviceInfo>, KestrelError> {
    Ok(Vec::new())
}

pub fn open_portable_device(path: &str) -> Result<(), KestrelError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input("Invalid portable device path."));
    }
    crate::mac_impl::open_with_default_app(Path::new(trimmed))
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
    let spotlight = which("mdfind").is_some();
    vec![
        ExternalIndexConnector {
            id: "spotlight".into(),
            name: "Spotlight".into(),
            available: spotlight,
            detail: if spotlight {
                "Runs the built-in `mdfind` metadata search for optional indexed lookups.".into()
            } else {
                "Spotlight's mdfind command was not found.".into()
            },
        },
        ExternalIndexConnector {
            id: "recoll".into(),
            name: "Recoll".into(),
            available: which("recoll").is_some(),
            detail: if which("recoll").is_some() {
                "Runs `recoll -t -q` when Recoll is installed.".into()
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

fn validate_query(query: &str) -> Result<&str, KestrelError> {
    let trimmed = query.trim();
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input("Enter a search query."));
    }
    Ok(trimmed)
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

pub fn search_external_index(
    connector: &str,
    query: &str,
    limit: usize,
) -> Result<ExternalIndexResult, KestrelError> {
    let trimmed = validate_query(query)?;
    let limit = limit.clamp(1, 200);
    let started = Instant::now();
    let (program, args, connector_id) = match connector {
        "spotlight" => {
            if trimmed.starts_with('-') {
                return Err(KestrelError::invalid_input(
                    "The Spotlight query cannot start with a dash.",
                ));
            }
            let program = macos_command("mdfind", "/usr/bin/mdfind");
            (program, vec![trimmed.to_string()], "spotlight")
        }
        "recoll" => {
            let program = which("recoll")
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
                "recoll",
            )
        }
        other => {
            return Err(KestrelError::unsupported(format!(
                "External index connector '{other}' is not supported on this system."
            )))
        }
    };
    let output = Command::new(&program)
        .args(&args)
        .stdin(Stdio::null())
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
    let mut items: Vec<ExternalIndexItem> = Vec::new();
    for line in output_text(&output).lines() {
        if items.len() >= limit {
            break;
        }
        let raw = line.trim();
        if raw.is_empty() {
            continue;
        }
        let path = match raw.strip_prefix("file://") {
            Some(rest) => percent_decode(rest),
            None => raw.to_string(),
        };
        let candidate = Path::new(&path);
        if !candidate.exists() {
            continue;
        }
        if items.iter().any(|item| item.path == path) {
            continue;
        }
        let name = candidate
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone());
        let size = std::fs::metadata(candidate)
            .ok()
            .filter(|meta| meta.is_file())
            .map(|meta| meta.len());
        items.push(ExternalIndexItem { path, name, size });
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
    fn rejects_empty_external_index_queries() {
        assert!(search_external_index("spotlight", " ", 10).is_err());
        assert!(search_external_index("spotlight", "-onlyin /tmp x", 10).is_err());
        assert!(search_windows_index("x", 10).is_err());
        assert!(set_wsl_default_distro("Ubuntu").is_err());
        assert!(list_libraries().is_empty());
    }
}
