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
        // The query is passed through an environment variable, never spliced
        // into the script text.
        let script = r#"
$ErrorActionPreference = 'Stop'
$q = $env:KESTREL_SEARCH_QUERY
$limit = [int]$env:KESTREL_SEARCH_LIMIT
$safe = $q.Replace('"', ' ')
$conn = New-Object -ComObject ADODB.Connection
$conn.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
$sql = "SELECT TOP $limit System.ItemPathDisplay FROM SYSTEMINDEX WHERE CONTAINS('`"$safe`"')"
$rs = $conn.Execute($sql)
while (-not $rs.EOF) {
  $value = $rs.Fields.Item(0).Value
  if ($value) { Write-Output $value }
  $rs.MoveNext()
}
"#;
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("KESTREL_SEARCH_QUERY", trimmed)
            .env("KESTREL_SEARCH_LIMIT", limit.to_string())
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
}
