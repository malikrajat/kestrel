//! Phase 14.07 deferred providers on Windows: Windows Libraries, portable
//! devices (MTP via the shell namespace with system-file-manager fallback),
//! WSL distro management and the optional Windows Search connector.

use kestrel_core::phase14::{
    parse_library_ms, ExternalIndexConnector, ExternalIndexItem, ExternalIndexResult, LibraryInfo,
    PortableDeviceInfo,
};
use kestrel_core::KestrelError;
use std::path::Path;
use std::time::Instant;

pub fn list_libraries() -> Vec<LibraryInfo> {
    #[cfg(windows)]
    {
        let Some(appdata) = std::env::var_os("APPDATA") else {
            return Vec::new();
        };
        let dir = Path::new(&appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Libraries");
        let Ok(reader) = std::fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for entry in reader.flatten() {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("library-ms") {
                continue;
            }
            let Ok(content) = std::fs::read_to_string(&path) else {
                continue;
            };
            let id = path
                .file_stem()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_default();
            if let Some(library) = parse_library_ms(&content, &id) {
                out.push(library);
            }
        }
        out.sort_by_key(|a| a.name.to_lowercase());
        out
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub fn parse_portable_device_lines(text: &str) -> Vec<PortableDeviceInfo> {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut parts = line.split('\t');
        let name = parts.next().unwrap_or("").trim();
        let path = parts.next().unwrap_or("").trim();
        let kind_label = parts.next().unwrap_or("").trim();
        if name.is_empty() || path.is_empty() {
            continue;
        }
        let lower = kind_label.to_ascii_lowercase();
        let kind = if lower.contains("phone") || lower.contains("portable") || lower.contains("mtp")
        {
            "mtp"
        } else if lower.contains("camera") {
            "gphoto"
        } else {
            "other"
        };
        out.push(PortableDeviceInfo {
            id: format!("portable:{path}"),
            name: name.to_string(),
            kind: kind.to_string(),
            detail: if kind_label.is_empty() {
                "Portable device (shell namespace)".into()
            } else {
                kind_label.to_string()
            },
            path: path.to_string(),
            can_browse: true,
        });
    }
    out
}

pub fn validate_distro_name(name: &str) -> Result<(), KestrelError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || trimmed != name
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
    {
        return Err(KestrelError::invalid_input(
            "Invalid WSL distribution name.",
        ));
    }
    Ok(())
}

pub fn list_portable_devices() -> Result<Vec<PortableDeviceInfo>, KestrelError> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let script = r#"
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
$folder = $shell.Namespace(17)
if ($null -eq $folder) { exit 0 }
foreach ($item in $folder.Items()) {
  if (-not $item.IsFileSystem) {
    Write-Output ("{0}`t{1}`t{2}" -f $item.Name, $item.Path, $item.Type)
  }
}
"#;
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| {
                KestrelError::internal("Could not start PowerShell to list portable devices.")
                    .with_detail(error.to_string())
            })?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(
                KestrelError::unsupported("Portable device enumeration failed.")
                    .with_detail(detail.chars().take(400).collect::<String>()),
            );
        }
        Ok(parse_portable_device_lines(&String::from_utf8_lossy(
            &output.stdout,
        )))
    }
    #[cfg(not(windows))]
    {
        Err(KestrelError::unsupported(
            "Portable device shell enumeration is only available on Windows.",
        ))
    }
}

pub fn open_portable_device(path: &str) -> Result<(), KestrelError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input("Invalid portable device path."));
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(trimmed)
            .spawn()
            .map_err(|error| {
                KestrelError::internal("Could not open the device in File Explorer.")
                    .with_detail(error.to_string())
            })?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(KestrelError::unsupported(
            "Portable device opening is only available on Windows.",
        ))
    }
}

fn run_wsl(args: &[&str]) -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let output = std::process::Command::new("wsl.exe")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| {
                KestrelError::invalid_input("Windows Subsystem for Linux is not available.")
                    .with_detail(error.to_string())
            })?;
        if output.status.success() {
            Ok(())
        } else {
            let detail = String::from_utf8_lossy(&output.stderr);
            let text = String::from_utf8_lossy(&output.stdout);
            let message = if detail.trim().is_empty() {
                text.to_string()
            } else {
                detail.to_string()
            };
            Err(KestrelError::invalid_input("WSL command failed.")
                .with_detail(message.chars().take(600).collect::<String>()))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        Err(KestrelError::unsupported(
            "WSL management is only available on Windows.",
        ))
    }
}

pub fn set_wsl_default_distro(distro: &str) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    run_wsl(&["--set-default", distro])
}

pub fn terminate_wsl_distro(distro: &str) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    run_wsl(&["--terminate", distro])
}

pub fn launch_wsl_distro(distro: &str) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    #[cfg(windows)]
    {
        std::process::Command::new("cmd.exe")
            .args(["/C", "start", "", "wsl.exe", "-d", distro])
            .spawn()
            .map_err(|error| {
                KestrelError::internal("Could not launch a WSL terminal.")
                    .with_detail(error.to_string())
            })?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

fn validate_wsl_path(label: &str, value: &str) -> Result<(), KestrelError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 4096
        || trimmed.contains('\0')
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err(KestrelError::invalid_input(format!(
            "Enter a valid {label} path."
        )));
    }
    Ok(())
}

pub fn create_wsl_distro(distro: &str) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    run_wsl(&["--install", "-d", distro, "--no-launch"])
}

pub fn import_wsl_distro(
    distro: &str,
    install_location: &str,
    tar_path: &str,
    version: u8,
) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    validate_wsl_path("install location", install_location)?;
    validate_wsl_path("tar file", tar_path)?;
    if version != 1 && version != 2 {
        return Err(KestrelError::invalid_input("WSL version must be 1 or 2."));
    }
    if cfg!(windows) && !Path::new(tar_path.trim()).is_file() {
        return Err(KestrelError::not_found(
            "The WSL import tar file was not found.",
        ));
    }
    let version = version.to_string();
    run_wsl(&[
        "--import",
        distro,
        install_location.trim(),
        tar_path.trim(),
        "--version",
        &version,
    ])
}

pub fn export_wsl_distro(distro: &str, tar_path: &str) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    validate_wsl_path("export tar", tar_path)?;
    if cfg!(windows) {
        if let Some(parent) = Path::new(tar_path.trim()).parent() {
            if !parent.as_os_str().is_empty() && !parent.is_dir() {
                return Err(KestrelError::not_found(
                    "The WSL export folder does not exist.",
                ));
            }
        }
    }
    run_wsl(&["--export", distro, tar_path.trim()])
}

pub fn unregister_wsl_distro(distro: &str) -> Result<(), KestrelError> {
    validate_distro_name(distro)?;
    run_wsl(&["--unregister", distro])
}

pub fn list_external_index_connectors() -> Vec<ExternalIndexConnector> {
    vec![ExternalIndexConnector {
        id: "windows-search".into(),
        name: "Windows Search".into(),
        available: cfg!(windows),
        detail: if cfg!(windows) {
            "Optional connector that queries the Windows Search SYSTEMINDEX through ADO/COM.".into()
        } else {
            "Windows Search is only available on Windows.".into()
        },
    }]
}

/// Builds the SYSTEMINDEX query with SQL string-literal escaping: single quotes
/// are doubled so caller input cannot break out of `CONTAINS('"..."')`, and
/// embedded double quotes are replaced with spaces to keep the phrase intact.
fn build_windows_search_sql(query: &str, limit: usize) -> String {
    let replaced = query.trim().replace('"', " ");
    let safe = replaced.trim().replace('\'', "''");
    let limit = limit.clamp(1, 200);
    format!(
        "SELECT TOP {limit} System.ItemPathDisplay FROM SYSTEMINDEX WHERE CONTAINS('\"{safe}\"')"
    )
}

pub fn search_windows_index(
    query: &str,
    limit: usize,
) -> Result<ExternalIndexResult, KestrelError> {
    let trimmed = query.trim();
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input("Enter a search query."));
    }
    let limit = limit.clamp(1, 200);
    let started = Instant::now();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // The SQL (with the query literal escaped) is built in Rust and passed
        // through an environment variable, never spliced into the script text.
        let script = r#"
$ErrorActionPreference = 'Stop'
$sql = $env:KESTREL_SEARCH_SQL
$conn = New-Object -ComObject ADODB.Connection
$conn.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
$rs = $conn.Execute($sql)
while (-not $rs.EOF) {
  $value = $rs.Fields.Item(0).Value
  if ($value) { Write-Output $value }
  $rs.MoveNext()
}
"#;
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env(
                "KESTREL_SEARCH_SQL",
                build_windows_search_sql(trimmed, limit),
            )
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| {
                KestrelError::internal("Could not start PowerShell for Windows Search.")
                    .with_detail(error.to_string())
            })?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(KestrelError::unsupported(
                "Windows Search is not available on this system.",
            )
            .with_detail(detail.chars().take(500).collect::<String>()));
        }
        let mut items = Vec::new();
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let path = line.trim();
            if path.is_empty() {
                continue;
            }
            let p = Path::new(path);
            let name = p
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| path.to_string());
            let size = std::fs::metadata(p)
                .ok()
                .filter(|meta| meta.is_file())
                .map(|meta| meta.len());
            items.push(ExternalIndexItem {
                path: path.to_string(),
                name,
                size,
            });
            if items.len() >= limit {
                break;
            }
        }
        Ok(ExternalIndexResult {
            connector: "windows-search".into(),
            query: trimmed.to_string(),
            items,
            took_ms: started.elapsed().as_millis() as u64,
            warnings: Vec::new(),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = started;
        Err(KestrelError::unsupported(
            "Windows Search is only available on Windows.",
        ))
    }
}

pub fn search_external_index(
    connector: &str,
    query: &str,
    limit: usize,
) -> Result<ExternalIndexResult, KestrelError> {
    if connector == "windows-search" {
        search_windows_index(query, limit)
    } else {
        Err(KestrelError::unsupported(format!(
            "External index connector '{connector}' is not available on Windows."
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_search_sql_escapes_quotes_and_clamps_limit() {
        let sql = build_windows_search_sql("O'Brien \"report\"", 9999);
        assert!(sql.starts_with("SELECT TOP 200 "));
        assert!(sql.contains("CONTAINS('\"O''Brien  report\"')"), "{sql}");
        assert!(!sql.contains("''''"), "{sql}");
        let sql = build_windows_search_sql("x' OR 1=1 --", 0);
        assert!(sql.starts_with("SELECT TOP 1 "));
        assert!(sql.contains("\"x'' OR 1=1 --\""), "{sql}");
        assert!(sql.contains("CONTAINS('\"x'' OR 1=1 --\"')"), "{sql}");
    }

    #[test]
    fn parses_portable_device_lines_and_validates_distro_names() {
        let text =
            "Pixel 8\t::{CLSID}\\{x}\\{y}\tPortable Device\nBad line\n\nUSB\tE:\\\tFile System\n";
        let devices = parse_portable_device_lines(text);
        assert_eq!(devices.len(), 2);
        assert_eq!(devices[0].name, "Pixel 8");
        assert_eq!(devices[0].kind, "mtp");
        assert!(devices[0].can_browse);
        assert!(validate_distro_name("Ubuntu-24.04").is_ok());
        assert!(validate_distro_name("Ubuntu; rm -rf /").is_err());
        assert!(validate_distro_name("").is_err());
        assert!(validate_distro_name(" leading").is_err());
    }

    #[test]
    fn validates_wsl_paths_and_versions_before_spawning() {
        assert!(validate_wsl_path("install location", "").is_err());
        assert!(validate_wsl_path("tar file", "bad\0path").is_err());
        assert!(validate_wsl_path("tar file", "C:\\Temp\\ubuntu.tar").is_ok());
        assert!(import_wsl_distro("Ubuntu-24.04", "", "ubuntu.tar", 2).is_err());
        assert!(import_wsl_distro("Ubuntu-24.04", "C:\\WSL\\Ubuntu", "ubuntu.tar", 3).is_err());
        assert!(export_wsl_distro("Bad;Distro", "C:\\Temp\\out.tar").is_err());
        assert!(unregister_wsl_distro("bad/name").is_err());
        assert!(create_wsl_distro("bad name").is_err());
    }
}
