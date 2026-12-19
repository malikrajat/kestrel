// Windows Phase 9 integration: platform service implementation, terminals,
// WSL discovery, per-user shell verbs/default file manager, share, appearance,
// taskbar overlay/flash and shell dialog bridges.

use crate::shell_menu;
use kestrel_core::{
    DefaultFileManagerStatus, IconImage, KestrelError, OpenTerminalResult, OpenWithApp,
    PlatformCapabilities, PlatformIntegration, RootInfo, ShareResult, ShellExtensionStatus,
    ShellVerb, SystemAppearance, TerminalInfo, WslDiscovery, WslDistro, WslPath,
};
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::fs;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegEnumKeyExW, RegOpenKeyExW,
    RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE,
    REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::UI::Shell::{
    ITaskbarList3, ShellExecuteExW, ShellExecuteW, SEE_MASK_INVOKEIDLIST, SHELLEXECUTEINFOW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FlashWindowEx, LoadIconW, FLASHWINFO, FLASHW_ALL, FLASHW_TIMERNOFG, HICON, SW_SHOWNORMAL,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const OUR_VERB_OPEN: &str = "Kestrel.Open";
const OUR_VERB_TAB: &str = "Kestrel.OpenNewTab";
const OUR_VERB_WINDOW: &str = "Kestrel.OpenNewWindow";
const OUR_VERB_BACKGROUND: &str = "Kestrel.OpenHere";
const BACKUP_FILE: &str = "win-integration-backup.json";

fn wide_str(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn hwnd(owner_hwnd: usize) -> HWND {
    HWND(owner_hwnd as *mut c_void)
}

// ---------------------------------------------------------------------------
// Registry helpers
// ---------------------------------------------------------------------------

fn reg_open(
    root: HKEY,
    subkey: &str,
    access: windows::Win32::System::Registry::REG_SAM_FLAGS,
) -> Option<HKEY> {
    let wide_key = wide_str(subkey);
    let mut key = HKEY::default();
    // SAFETY: NUL-terminated subkey; closed by caller.
    let status = unsafe { RegOpenKeyExW(root, PCWSTR(wide_key.as_ptr()), None, access, &mut key) };
    status.is_ok().then_some(key)
}

fn reg_query_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
    let key = reg_open(root, subkey, KEY_READ)?;
    let value = reg_query_string_raw(key, value_name);
    // SAFETY: key was opened above.
    let _ = unsafe { RegCloseKey(key) };
    value
}

fn reg_query_string_raw(key: HKEY, value_name: Option<&str>) -> Option<String> {
    let wide_value = value_name.map(wide_str);
    let name_ptr = match &wide_value {
        Some(buffer) => PCWSTR(buffer.as_ptr()),
        None => PCWSTR::null(),
    };
    let mut kind = REG_VALUE_TYPE::default();
    let mut size = 0u32;
    // SAFETY: key valid; sizing query with null buffer.
    let status =
        unsafe { RegQueryValueExW(key, name_ptr, None, Some(&mut kind), None, Some(&mut size)) };
    if status.is_err() || size == 0 {
        return None;
    }
    let mut buffer = vec![0u8; size as usize];
    // SAFETY: buffer sized from the query above; key valid.
    let status = unsafe {
        RegQueryValueExW(
            key,
            name_ptr,
            None,
            Some(&mut kind),
            Some(buffer.as_mut_ptr()),
            Some(&mut size),
        )
    };
    if status.is_err() {
        return None;
    }
    let units: Vec<u16> = buffer
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .take_while(|unit| *unit != 0)
        .collect();
    Some(String::from_utf16_lossy(&units))
}

fn reg_query_dword(root: HKEY, subkey: &str, value_name: &str) -> Option<u32> {
    let key = reg_open(root, subkey, KEY_READ)?;
    let wide_value = wide_str(value_name);
    let mut kind = REG_VALUE_TYPE::default();
    let mut data = [0u8; 4];
    let mut size = data.len() as u32;
    // SAFETY: key/value buffers valid for call.
    let status = unsafe {
        RegQueryValueExW(
            key,
            PCWSTR(wide_value.as_ptr()),
            None,
            Some(&mut kind),
            Some(data.as_mut_ptr()),
            Some(&mut size),
        )
    };
    // SAFETY: closes key opened above.
    let _ = unsafe { RegCloseKey(key) };
    if status.is_err() || size < 4 {
        return None;
    }
    Some(u32::from_le_bytes([data[0], data[1], data[2], data[3]]))
}

fn reg_set_string(
    root: HKEY,
    subkey: &str,
    value_name: Option<&str>,
    value: &str,
) -> Result<(), KestrelError> {
    let wide_key = wide_str(subkey);
    let mut key = HKEY::default();
    // SAFETY: valid NUL-terminated subkey; key closed below.
    let status = unsafe {
        RegCreateKeyExW(
            root,
            PCWSTR(wide_key.as_ptr()),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut key,
            None,
        )
    };
    if status.is_err() {
        return Err(KestrelError::internal(format!(
            "Could not create registry key {subkey} (error {}).",
            status.0
        )));
    }
    let wide_value = value_name.map(wide_str);
    let name_ptr = match &wide_value {
        Some(buffer) => PCWSTR(buffer.as_ptr()),
        None => PCWSTR::null(),
    };
    let wide_data = wide_str(value);
    let bytes: Vec<u8> = wide_data
        .iter()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    // SAFETY: key valid; bytes cover NUL-terminated UTF-16 string.
    let set_status = unsafe { RegSetValueExW(key, name_ptr, None, REG_SZ, Some(&bytes)) };
    // SAFETY: close key opened above.
    let _ = unsafe { RegCloseKey(key) };
    if set_status.is_err() {
        return Err(KestrelError::internal(format!(
            "Could not write registry value under {subkey} (error {}).",
            set_status.0
        )));
    }
    Ok(())
}

fn reg_delete_value_if_present(root: HKEY, subkey: &str, value_name: Option<&str>) {
    let Some(key) = reg_open(root, subkey, KEY_WRITE) else {
        return;
    };
    let wide_value = value_name.map(wide_str);
    let name_ptr = match &wide_value {
        Some(buffer) => PCWSTR(buffer.as_ptr()),
        None => PCWSTR::null(),
    };
    // SAFETY: key valid.
    let _ = unsafe { RegDeleteValueW(key, name_ptr) };
    // SAFETY: close key opened above.
    let _ = unsafe { RegCloseKey(key) };
}

fn reg_delete_tree(root: HKEY, subkey: &str) {
    let wide_key = wide_str(subkey);
    // SAFETY: NUL-terminated subkey; missing keys are ignored.
    let _ = unsafe { RegDeleteTreeW(root, PCWSTR(wide_key.as_ptr())) };
}

fn reg_key_exists(root: HKEY, subkey: &str) -> bool {
    reg_open(root, subkey, KEY_READ).is_some_and(|key| {
        // SAFETY: key opened above.
        let _ = unsafe { RegCloseKey(key) };
        true
    })
}

fn reg_enum_subkeys(root: HKEY, subkey: &str) -> Vec<String> {
    let Some(key) = reg_open(root, subkey, KEY_READ) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    let mut index = 0u32;
    loop {
        let mut buffer = [0u16; 512];
        let mut len = buffer.len() as u32;
        // SAFETY: key valid; buffer sized per RegEnumKeyExW contract.
        let status = unsafe {
            RegEnumKeyExW(
                key,
                index,
                Some(windows::core::PWSTR(buffer.as_mut_ptr())),
                &mut len,
                None,
                None,
                None,
                None,
            )
        };
        if status.is_err() {
            break;
        }
        names.push(String::from_utf16_lossy(&buffer[..len as usize]));
        index += 1;
        if index > 1024 {
            break;
        }
    }
    // SAFETY: close key opened above.
    let _ = unsafe { RegCloseKey(key) };
    names
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct WinIntegrationBackup {
    directory_shell_default: Option<String>,
    drive_shell_default: Option<String>,
    shell_extension_installed: bool,
}

fn backup_path(backup_dir: &Path) -> PathBuf {
    backup_dir.join(BACKUP_FILE)
}

fn read_backup(backup_dir: &Path) -> Option<WinIntegrationBackup> {
    let text = fs::read_to_string(backup_path(backup_dir)).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_backup(backup_dir: &Path, backup: &WinIntegrationBackup) -> Result<(), KestrelError> {
    fs::create_dir_all(backup_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(backup_dir)))?;
    let text = serde_json::to_string_pretty(backup)
        .map_err(|error| KestrelError::internal(error.to_string()))?;
    fs::write(backup_path(backup_dir), text)
        .map_err(|error| KestrelError::from_io(&error, Some(&backup_path(backup_dir))))
}

fn verb_command(exe: &Path, arg: &str) -> String {
    format!("\"{}\" \"{arg}\"", exe.display())
}

fn install_verbs(exe: &Path) -> Result<(), KestrelError> {
    // Per-user registry verbs (HKCU\Software\Classes) require no admin rights,
    // survive Explorer restarts and are cleanly removable. This is the safe
    // documented fallback for a signed sparse-MSIX IExplorerCommand package.
    let exe_text = exe.display().to_string();
    let directories = [("Directory", "%1"), ("Drive", "%1")];
    for (class, arg) in directories {
        let shell_root = format!("Software\\Classes\\{class}\\shell");
        for (key, label, suffix) in [
            (OUR_VERB_OPEN, "Open in Kestrel", ""),
            (OUR_VERB_TAB, "Open in new tab", " --new-tab"),
            (OUR_VERB_WINDOW, "Open in new window", " --new-window"),
        ] {
            let base = format!("{shell_root}\\{key}");
            reg_set_string(HKEY_CURRENT_USER, &base, None, label)?;
            reg_set_string(
                HKEY_CURRENT_USER,
                &base,
                Some("Icon"),
                &format!("{exe_text},0"),
            )?;
            let command = if suffix.is_empty() {
                format!("\"{exe_text}\" \"{arg}\"")
            } else {
                format!("\"{exe_text}\" \"{arg}\"{suffix}")
            };
            reg_set_string(
                HKEY_CURRENT_USER,
                &format!("{base}\\command"),
                None,
                &command,
            )?;
        }
    }
    let background =
        format!("Software\\Classes\\Directory\\Background\\shell\\{OUR_VERB_BACKGROUND}");
    reg_set_string(HKEY_CURRENT_USER, &background, None, "Open in Kestrel")?;
    reg_set_string(
        HKEY_CURRENT_USER,
        &background,
        Some("Icon"),
        &format!("{exe_text},0"),
    )?;
    reg_set_string(
        HKEY_CURRENT_USER,
        &format!("{background}\\command"),
        None,
        &verb_command(exe, "%V"),
    )?;
    let background_tab = "Software\\Classes\\Directory\\Background\\shell\\Kestrel.OpenHereNewTab";
    reg_set_string(HKEY_CURRENT_USER, background_tab, None, "Open in new tab")?;
    reg_set_string(
        HKEY_CURRENT_USER,
        background_tab,
        Some("Icon"),
        &format!("{exe_text},0"),
    )?;
    reg_set_string(
        HKEY_CURRENT_USER,
        &format!("{background_tab}\\command"),
        None,
        &format!("\"{exe_text}\" \"%V\" --new-tab"),
    )?;
    Ok(())
}

fn uninstall_verbs() {
    for class in ["Directory", "Drive"] {
        for key in [OUR_VERB_OPEN, OUR_VERB_TAB, OUR_VERB_WINDOW] {
            reg_delete_tree(
                HKEY_CURRENT_USER,
                &format!("Software\\Classes\\{class}\\shell\\{key}"),
            );
        }
    }
    reg_delete_tree(
        HKEY_CURRENT_USER,
        &format!("Software\\Classes\\Directory\\Background\\shell\\{OUR_VERB_BACKGROUND}"),
    );
    reg_delete_tree(
        HKEY_CURRENT_USER,
        "Software\\Classes\\Directory\\Background\\shell\\Kestrel.OpenHereNewTab",
    );
}

fn shell_extension_status_impl(backup_dir: &Path) -> ShellExtensionStatus {
    let installed = reg_key_exists(
        HKEY_CURRENT_USER,
        &format!("Software\\Classes\\Directory\\shell\\{OUR_VERB_OPEN}\\command"),
    ) && reg_key_exists(
        HKEY_CURRENT_USER,
        &format!("Software\\Classes\\Directory\\Background\\shell\\{OUR_VERB_BACKGROUND}\\command"),
    );
    ShellExtensionStatus {
        installed,
        supported: true,
        kind: "registry-verbs".to_string(),
        verbs: vec![
            "Open in Kestrel".to_string(),
            "Open in new tab".to_string(),
            "Open in new window".to_string(),
            "Open in Kestrel (folder background)".to_string(),
        ],
        backup_available: backup_path(backup_dir).is_file(),
        detail: Some(
            "Per-user verbs for folders, drives and folder backgrounds. Registered under HKCU\\Software\\Classes (no admin rights); does not require COM package signing. A signed sparse-MSIX IExplorerCommand package remains an optional upgrade."
                .to_string(),
        ),
    }
}

fn install_shell_extension_impl(
    exe: &Path,
    backup_dir: &Path,
) -> Result<ShellExtensionStatus, KestrelError> {
    if !exe.is_file() {
        return Err(
            KestrelError::not_found("The Kestrel executable could not be found.")
                .with_location(exe.display().to_string()),
        );
    }
    let mut backup = read_backup(backup_dir).unwrap_or_else(|| WinIntegrationBackup {
        directory_shell_default: reg_query_string(
            HKEY_CURRENT_USER,
            "Software\\Classes\\Directory\\shell",
            None,
        ),
        drive_shell_default: reg_query_string(
            HKEY_CURRENT_USER,
            "Software\\Classes\\Drive\\shell",
            None,
        ),
        shell_extension_installed: false,
    });
    backup.shell_extension_installed = true;
    write_backup(backup_dir, &backup)?;
    install_verbs(exe)?;
    Ok(shell_extension_status_impl(backup_dir))
}

fn uninstall_shell_extension_impl(backup_dir: &Path) -> Result<ShellExtensionStatus, KestrelError> {
    let backup = read_backup(backup_dir);
    // Restore previous shell defaults if our verbs were set as defaults.
    if let Some(backup) = &backup {
        restore_shell_default(
            "Software\\Classes\\Directory\\shell",
            backup.directory_shell_default.as_deref(),
        )?;
        restore_shell_default(
            "Software\\Classes\\Drive\\shell",
            backup.drive_shell_default.as_deref(),
        )?;
    }
    uninstall_verbs();
    if let Some(mut backup) = backup {
        backup.shell_extension_installed = false;
        let _ = write_backup(backup_dir, &backup);
    }
    Ok(shell_extension_status_impl(backup_dir))
}

fn restore_shell_default(subkey: &str, previous: Option<&str>) -> Result<(), KestrelError> {
    let current = reg_query_string(HKEY_CURRENT_USER, subkey, None);
    if current.as_deref() == Some(OUR_VERB_OPEN) {
        match previous {
            Some(value) => reg_set_string(HKEY_CURRENT_USER, subkey, None, value)?,
            None => reg_delete_value_if_present(HKEY_CURRENT_USER, subkey, None),
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Default file manager (item 9.09)
// ---------------------------------------------------------------------------

const DEFAULT_FM_EXPLANATION: &str = "Opt-in per-user integration. When Windows asks the shell to open a folder (ShellExecute, some apps and dialogs), Kestrel handles it. It does not replace the taskbar, Start menu or every Windows Explorer flow, and Windows may still open File Explorer in some places. A backup of the previous shell defaults is kept; Restore reverts it with one click.";

fn default_fm_status_impl(backup_dir: &Path) -> DefaultFileManagerStatus {
    let directory_default = reg_query_string(
        HKEY_CURRENT_USER,
        "Software\\Classes\\Directory\\shell",
        None,
    );
    let active = directory_default.as_deref() == Some(OUR_VERB_OPEN)
        && reg_key_exists(
            HKEY_CURRENT_USER,
            &format!("Software\\Classes\\Directory\\shell\\{OUR_VERB_OPEN}\\command"),
        );
    DefaultFileManagerStatus {
        supported: true,
        active,
        current_handler: directory_default,
        backup_available: backup_path(backup_dir).is_file(),
        explanation: DEFAULT_FM_EXPLANATION.to_string(),
        method: "registry".to_string(),
    }
}

fn set_default_fm_impl(
    enabled: bool,
    exe: &Path,
    backup_dir: &Path,
) -> Result<DefaultFileManagerStatus, KestrelError> {
    if enabled {
        if !exe.is_file() {
            return Err(
                KestrelError::not_found("The Kestrel executable could not be found.")
                    .with_location(exe.display().to_string()),
            );
        }
        if read_backup(backup_dir).is_none() {
            let backup = WinIntegrationBackup {
                directory_shell_default: reg_query_string(
                    HKEY_CURRENT_USER,
                    "Software\\Classes\\Directory\\shell",
                    None,
                ),
                drive_shell_default: reg_query_string(
                    HKEY_CURRENT_USER,
                    "Software\\Classes\\Drive\\shell",
                    None,
                ),
                shell_extension_installed: false,
            };
            write_backup(backup_dir, &backup)?;
        }
        install_verbs(exe)?;
        reg_set_string(
            HKEY_CURRENT_USER,
            "Software\\Classes\\Directory\\shell",
            None,
            OUR_VERB_OPEN,
        )?;
        reg_set_string(
            HKEY_CURRENT_USER,
            "Software\\Classes\\Drive\\shell",
            None,
            OUR_VERB_OPEN,
        )?;
    } else {
        if let Some(backup) = read_backup(backup_dir) {
            restore_shell_default(
                "Software\\Classes\\Directory\\shell",
                backup.directory_shell_default.as_deref(),
            )?;
            restore_shell_default(
                "Software\\Classes\\Drive\\shell",
                backup.drive_shell_default.as_deref(),
            )?;
            if !backup.shell_extension_installed {
                uninstall_verbs();
            }
        } else {
            restore_shell_default("Software\\Classes\\Directory\\shell", None)?;
            restore_shell_default("Software\\Classes\\Drive\\shell", None)?;
        }
    }
    Ok(default_fm_status_impl(backup_dir))
}

// ---------------------------------------------------------------------------
// Terminal (item 9.10)
// ---------------------------------------------------------------------------

fn which(exe: &str) -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let candidate = dir.join(exe);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let candidate = PathBuf::from(local)
            .join("Microsoft")
            .join("WindowsApps")
            .join(exe);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn detect_terminals_impl() -> Vec<TerminalInfo> {
    let mut list = Vec::new();
    let wt = which("wt.exe")
        .or_else(|| which("wt.com"))
        .or_else(|| Some(PathBuf::from("wt.exe")));
    if let Some(path) = wt {
        let exists = path.is_file() || which("wt.exe").is_some();
        list.push(TerminalInfo {
            id: "windows-terminal".to_string(),
            name: "Windows Terminal".to_string(),
            kind: "windows-terminal".to_string(),
            available: exists,
            preferred: exists,
            path: Some(path.display().to_string()),
        });
    }
    for (id, name, kind, exe) in [
        ("pwsh", "PowerShell 7", "pwsh", "pwsh.exe"),
        (
            "powershell",
            "Windows PowerShell",
            "powershell",
            "powershell.exe",
        ),
        ("cmd", "Command Prompt", "cmd", "cmd.exe"),
    ] {
        let found = which(exe);
        list.push(TerminalInfo {
            id: id.to_string(),
            name: name.to_string(),
            kind: kind.to_string(),
            available: found.is_some(),
            preferred: false,
            path: found.map(|p| p.display().to_string()),
        });
    }
    list
}

fn terminal_target(path: &Path) -> Result<PathBuf, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The folder could not be found.")
            .with_location(path.display().to_string()));
    }
    let folder = if path.is_dir() {
        path.to_path_buf()
    } else {
        path.parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| KestrelError::invalid_input("The item has no parent folder."))?
    };
    Ok(folder)
}

fn quote_win_path(path: &str) -> String {
    format!("\"{}\"", path.replace('"', ""))
}

/// Builds the ShellExecute parameter string and argument preview for a
/// console terminal. ShellExecute creates a real console with valid stdio
/// handles (direct spawning with NUL stdio makes cmd.exe exit immediately).
fn terminal_launch(kind: &str, folder: &str) -> (&'static str, String, Vec<String>) {
    match kind {
        "windows-terminal" => (
            "wt.exe",
            format!("-d {}", quote_win_path(folder)),
            vec!["-d".to_string(), folder.to_string()],
        ),
        "pwsh" => (
            "pwsh.exe",
            format!("-NoExit -WorkingDirectory {}", quote_win_path(folder)),
            vec![
                "-NoExit".to_string(),
                "-WorkingDirectory".to_string(),
                folder.to_string(),
            ],
        ),
        "powershell" => {
            let escaped = folder.replace('\'', "''");
            (
                "powershell.exe",
                format!("-NoExit -Command \"Set-Location -LiteralPath '{escaped}'\""),
                vec![
                    "-NoExit".to_string(),
                    "-Command".to_string(),
                    format!("Set-Location -LiteralPath '{escaped}'"),
                ],
            )
        }
        "cmd" => {
            let escaped = folder.replace('%', "%%");
            (
                "cmd.exe",
                format!("/K cd /d {}", quote_win_path(&escaped)),
                vec!["/K".to_string(), format!("cd /d \"{escaped}\"")],
            )
        }
        _ => ("cmd.exe", quote_win_path(folder), vec![folder.to_string()]),
    }
}

fn shell_execute_program(program: &str, parameters: &str) -> Result<(), KestrelError> {
    let verb = wide_str("open");
    let file = wide_str(program);
    let params = (!parameters.is_empty()).then(|| wide_str(parameters));
    // SAFETY: all UTF-16 buffers are NUL-terminated and outlive the call.
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        hwnd: HWND::default(),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: params
            .as_ref()
            .map(|buffer| PCWSTR(buffer.as_ptr()))
            .unwrap_or(PCWSTR::null()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: valid SHELLEXECUTEINFOW with NUL-terminated strings.
    unsafe { ShellExecuteExW(&mut info) }
        .map(|_| ())
        .map_err(|error| {
            KestrelError::internal(format!("Could not launch terminal '{program}': {error}"))
        })
}

fn open_terminal_impl(
    path: &Path,
    override_id: Option<&str>,
) -> Result<OpenTerminalResult, KestrelError> {
    let folder = terminal_target(path)?;
    // WSL UNC paths open inside the distribution with wsl.exe --cd.
    if let Some(wsl) = windows_wsl_path(&folder) {
        open_wsl_terminal_ctx(&wsl.distro, &wsl.linux_path)?;
        return Ok(OpenTerminalResult {
            terminal_id: "wsl".to_string(),
            terminal_name: format!("WSL ({})", wsl.distro),
            path: folder.display().to_string(),
            arguments: wsl_terminal_args(&wsl.distro, &wsl.linux_path),
        });
    }
    let requested = override_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("");
    let terminals = detect_terminals_impl();
    let selected = if requested.is_empty() {
        terminals
            .iter()
            .find(|item| item.available && item.preferred)
            .or_else(|| terminals.iter().find(|item| item.available))
            .cloned()
    } else {
        let lower = requested.to_ascii_lowercase();
        terminals
            .iter()
            .find(|item| {
                item.id.eq_ignore_ascii_case(requested)
                    || item.kind.eq_ignore_ascii_case(&lower)
                    || item.name.eq_ignore_ascii_case(requested)
            })
            .filter(|item| item.available)
            .cloned()
    };
    let Some(terminal) = selected else {
        if !requested.is_empty() {
            let candidate = PathBuf::from(requested);
            if candidate.is_file() {
                let folder_text = folder.display().to_string();
                shell_execute_program(
                    &candidate.display().to_string(),
                    &quote_win_path(&folder_text),
                )?;
                return Ok(OpenTerminalResult {
                    terminal_id: "custom".to_string(),
                    terminal_name: candidate
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| requested.to_string()),
                    path: folder_text.clone(),
                    arguments: vec![folder_text],
                });
            }
        }
        return Err(KestrelError::not_found(
            "No supported terminal was found. Install Windows Terminal or PowerShell, or set a terminal override in Settings.",
        ));
    };
    let folder_text = folder.display().to_string();
    let (program, parameters, args) = terminal_launch(&terminal.kind, &folder_text);
    shell_execute_program(program, &parameters)?;
    Ok(OpenTerminalResult {
        terminal_id: terminal.id,
        terminal_name: terminal.name,
        path: folder_text,
        arguments: args,
    })
}

// ---------------------------------------------------------------------------
// WSL (item 9.13)
// ---------------------------------------------------------------------------

fn decode_command_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let zero_ratio = bytes.iter().filter(|b| **b == 0).count() as f64 / bytes.len() as f64;
    if zero_ratio > 0.2 || bytes.starts_with(&[0xFF, 0xFE]) {
        let mut units: Vec<u16> = Vec::with_capacity(bytes.len() / 2);
        let mut chunks = bytes.chunks_exact(2);
        for chunk in &mut chunks {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        if units.first() == Some(&0xFEFF) {
            units.remove(0);
        }
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).to_string()
    }
}

/// Parses `wsl.exe --list --verbose` output (UTF-16 decoded already).
pub(crate) fn parse_wsl_verbose(text: &str) -> Vec<WslDistro> {
    let mut distros = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim_matches(|c: char| c == '\0' || c.is_whitespace());
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("name") && lower.contains("state") {
            continue;
        }
        let is_default = trimmed.starts_with('*');
        let cleaned = trimmed.trim_start_matches('*').trim();
        let mut parts = cleaned.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let state = parts.next().unwrap_or("unknown").to_ascii_lowercase();
        let version = parts.next().and_then(|v| v.parse::<u32>().ok());
        distros.push(WslDistro {
            name: name.to_string(),
            is_default,
            state,
            version,
            windows_path: format!(r"\\wsl.localhost\{name}\"),
            linux_path: "/".to_string(),
        });
    }
    distros
}

fn wsl_registry_distros() -> Vec<WslDistro> {
    let root = "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
    let lxss = reg_open(
        HKEY_CURRENT_USER,
        root,
        windows::Win32::System::Registry::KEY_READ,
    );
    let mut distros = Vec::new();
    if let Some(lxss_key) = lxss {
        // SAFETY: close key after reading subkey list.
        let _ = unsafe { RegCloseKey(lxss_key) };
    }
    for sub in reg_enum_subkeys(HKEY_CURRENT_USER, root) {
        let path = format!("{root}\\{sub}");
        let Some(name) = reg_query_string(HKEY_CURRENT_USER, &path, Some("DistributionName"))
        else {
            continue;
        };
        if name.trim().is_empty() {
            continue;
        }
        let version = reg_query_dword(HKEY_CURRENT_USER, &path, "Version");
        let state = reg_query_dword(HKEY_CURRENT_USER, &path, "Flags")
            .map(|flags| {
                if flags & 0x1 != 0 {
                    "running".to_string()
                } else {
                    "stopped".to_string()
                }
            })
            .unwrap_or_else(|| "unknown".to_string());
        distros.push(WslDistro {
            windows_path: format!(r"\\wsl.localhost\{name}\"),
            linux_path: "/".to_string(),
            name,
            is_default: false,
            state,
            version,
        });
    }
    distros
}

fn list_wsl_impl() -> WslDiscovery {
    let mut command = Command::new("wsl.exe");
    command
        .args(["--list", "--verbose"])
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    match command.output() {
        Ok(output) if output.status.success() => {
            let text = decode_command_output(&output.stdout);
            let mut distros = parse_wsl_verbose(&text);
            if distros.is_empty() {
                // Try the quiet list (UTF-16) and enrich from the registry.
                let mut quiet = Command::new("wsl.exe");
                quiet
                    .args(["--list", "--quiet"])
                    .stdin(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW);
                if let Ok(out) = quiet.output() {
                    let names = decode_command_output(&out.stdout);
                    let registry = wsl_registry_distros();
                    for line in names.lines() {
                        let name = line.trim_matches(|c: char| c == '\0' || c.is_whitespace());
                        if name.is_empty() {
                            continue;
                        }
                        let mut entry = registry
                            .iter()
                            .find(|d| d.name.eq_ignore_ascii_case(name))
                            .cloned()
                            .unwrap_or(WslDistro {
                                name: name.to_string(),
                                is_default: false,
                                state: "unknown".to_string(),
                                version: None,
                                windows_path: format!(r"\\wsl.localhost\{name}\"),
                                linux_path: "/".to_string(),
                            });
                        entry.windows_path = format!(r"\\wsl.localhost\{name}\");
                        distros.push(entry);
                    }
                }
            }
            if distros.is_empty() {
                if let Some(default_name) = reg_query_string(
                    HKEY_CURRENT_USER,
                    "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss",
                    Some("DefaultDistribution"),
                ) {
                    let _ = default_name;
                }
                return WslDiscovery {
                    available: true,
                    distros,
                    message: Some("No WSL distributions are installed.".to_string()),
                    source: "wsl-cli".to_string(),
                };
            }
            // If no row was flagged default, fall back to registry default GUID
            // names via `wsl --list --quiet` is ambiguous; keep first as default
            // only when wsl did not mark one.
            if !distros.iter().any(|d| d.is_default) {
                if let Some(first) = distros.first_mut() {
                    first.is_default = true;
                }
            }
            WslDiscovery {
                available: true,
                distros,
                message: None,
                source: "wsl-cli".to_string(),
            }
        }
        _ => {
            let mut distros = wsl_registry_distros();
            if !distros.is_empty() {
                distros[0].is_default = true;
                WslDiscovery {
                    available: true,
                    distros,
                    message: Some(
                        "WSL CLI unavailable; showing distributions from the registry.".to_string(),
                    ),
                    source: "registry".to_string(),
                }
            } else {
                WslDiscovery::unavailable(
                    "WSL is not installed or no WSL distributions are registered.",
                    "unavailable",
                )
            }
        }
    }
}

fn windows_wsl_path(path: &Path) -> Option<WslPath> {
    let text = path.to_string_lossy().replace('/', "\\");
    let lower = text.to_ascii_lowercase();
    let normalized = if lower.starts_with(r"\\?\unc\") {
        &text[8..]
    } else {
        text.trim_start_matches('\\')
    };
    let normalized_lower = normalized.to_ascii_lowercase();
    let (host, rest) = if normalized_lower.starts_with(r"wsl.localhost\") {
        ("wsl.localhost", &normalized[14..])
    } else if normalized_lower.starts_with(r"wsl$\") {
        ("wsl$", &normalized[5..])
    } else {
        return None;
    };
    let trimmed = rest.trim_start_matches('\\');
    let mut parts = trimmed.splitn(2, '\\');
    let distro = parts.next()?.to_string();
    if distro.is_empty() {
        return None;
    }
    let tail = parts.next().unwrap_or("");
    let mut linux = format!("/{}", tail.replace('\\', "/"));
    while linux.contains("//") {
        linux = linux.replace("//", "/");
    }
    if linux.len() > 1 && linux.ends_with('/') {
        linux.pop();
    }
    Some(WslPath {
        distro,
        linux_path: if linux.is_empty() {
            "/".to_string()
        } else {
            linux
        },
        windows_path: text,
        host: host.to_string(),
    })
}

fn wsl_terminal_args(distro: &str, linux_path: &str) -> Vec<String> {
    let path = if linux_path.starts_with('/') {
        linux_path.to_string()
    } else {
        format!("/{linux_path}")
    };
    vec![
        "-d".to_string(),
        distro.to_string(),
        "--cd".to_string(),
        path,
    ]
}

fn open_wsl_terminal_ctx(distro: &str, linux_path: &str) -> Result<(), KestrelError> {
    if distro.trim().is_empty() || distro.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(KestrelError::invalid_input(
            "Invalid WSL distribution name.",
        ));
    }
    let args = wsl_terminal_args(distro, linux_path);
    let mut parameters = String::new();
    for (index, arg) in args.iter().enumerate() {
        if index > 0 {
            parameters.push(' ');
        }
        if arg.starts_with('/') {
            parameters.push_str(&quote_win_path(arg));
        } else {
            parameters.push_str(arg);
        }
    }
    shell_execute_program("wsl.exe", &parameters)
}

// ---------------------------------------------------------------------------
// Appearance, share, theme, taskbar and dialogs
// ---------------------------------------------------------------------------

fn accent_color() -> Option<(String, String)> {
    let accent = reg_query_dword(
        HKEY_CURRENT_USER,
        "Software\\Microsoft\\Windows\\DWM",
        "AccentColor",
    )
    .or_else(|| {
        reg_query_dword(
            HKEY_CURRENT_USER,
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent",
            "AccentColorMenu",
        )
    })?;
    // AccentColor is 0xAABBGGRR.
    let r = accent & 0xFF;
    let g = (accent >> 8) & 0xFF;
    let b = (accent >> 16) & 0xFF;
    if r == 0 && g == 0 && b == 0 {
        return None;
    }
    Some((
        format!("#{r:02x}{g:02x}{b:02x}"),
        "windows-registry".to_string(),
    ))
}

fn system_appearance_impl() -> SystemAppearance {
    let apps_use_light = reg_query_dword(
        HKEY_CURRENT_USER,
        "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        "AppsUseLightTheme",
    )
    .unwrap_or(1);
    let high_contrast = reg_query_string(
        HKEY_CURRENT_USER,
        "Control Panel\\Accessibility\\HighContrast",
        Some("Flags"),
    )
    .and_then(|value| value.trim().parse::<u32>().ok())
    .map(|flags| flags & 1 != 0)
    .unwrap_or(false);
    let accent = accent_color();
    SystemAppearance {
        dark: apps_use_light == 0,
        high_contrast,
        accent_color: accent.as_ref().map(|(color, _)| color.clone()),
        font_family: Some("Segoe UI Variable".to_string()),
        theme_source: "windows-personalize".to_string(),
        accent_source: accent.map(|(_, source)| source).unwrap_or_default(),
    }
}

fn share_items_impl(paths: &[PathBuf], owner_hwnd: usize) -> Result<ShareResult, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one item to share.",
        ));
    }
    for path in paths {
        if !path.exists() {
            return Err(
                KestrelError::not_found("The selected item no longer exists.")
                    .with_location(path.display().to_string()),
            );
        }
    }
    let owner = hwnd(owner_hwnd);
    // Prefer the shell's own Share verb (opens the Windows Share UI for the
    // selection, including multiple items). Fall back to ShellExecuteExW.
    if let Ok(verbs) = shell_menu::enumerate_rich(paths, None, owner_hwnd) {
        if let Some(verb) = find_canonical(&verbs, "share") {
            if shell_menu::invoke_rich(paths, None, verb.id, owner_hwnd).is_ok() {
                return Ok(ShareResult {
                    shared: true,
                    method: "shell-share-verb".to_string(),
                    detail: Some(
                        "Opened the Windows shell Share UI for the selection. If the system Share UI is unavailable for this item type, use the Share verb from Show more options or Nearby Transfer (Phase 12)."
                            .to_string(),
                    ),
                });
            }
        }
    }
    let verb = wide_str("share");
    let file = wide(paths[0].as_path());
    // SAFETY: buffers are NUL-terminated and outlive the call.
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST,
        hwnd: owner,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: valid SHELLEXECUTEINFOW.
    match unsafe { ShellExecuteExW(&mut info) } {
        Ok(()) => Ok(ShareResult {
            shared: true,
            method: "shell-share-verb".to_string(),
            detail: Some("Opened the Windows Share UI via the shell share verb.".to_string()),
        }),
        Err(error) => Err(KestrelError::internal(format!(
            "Windows Share UI could not be opened ({error}). Use Show more options → Share, or Nearby Transfer (Phase 12) for local device sharing."
        ))
        .with_location(paths[0].display().to_string())),
    }
}

fn find_canonical<'a>(verbs: &'a [ShellVerb], canonical: &str) -> Option<&'a ShellVerb> {
    for verb in verbs {
        if verb.canonical.as_deref() == Some(canonical) && !verb.disabled {
            return Some(verb);
        }
        if let Some(found) = find_canonical(&verb.children, canonical) {
            return Some(found);
        }
    }
    None
}

fn set_window_theme_impl(
    hwnd_value: usize,
    dark: bool,
    _high_contrast: bool,
) -> Result<(), KestrelError> {
    if hwnd_value == 0 {
        return Ok(());
    }
    let value: i32 = i32::from(dark);
    // SAFETY: value is a valid pointer for the attribute size; HWND may be null
    // which DwmSetWindowAttribute rejects cleanly.
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd(hwnd_value),
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &value as *const i32 as *const c_void,
            size_of::<i32>() as u32,
        )
    };
    result.map_err(|error| KestrelError::internal(format!("DWM theme sync failed: {error}")))
}

fn flash_window_impl(hwnd_value: usize) -> bool {
    if hwnd_value == 0 {
        return false;
    }
    let info = FLASHWINFO {
        cbSize: size_of::<FLASHWINFO>() as u32,
        hwnd: hwnd(hwnd_value),
        dwFlags: FLASHW_ALL | FLASHW_TIMERNOFG,
        uCount: 3,
        dwTimeout: 0,
    };
    // SAFETY: valid FLASHWINFO for the call.
    unsafe { FlashWindowEx(&info).as_bool() }
}

fn load_overlay_icon(state: &str) -> HICON {
    let resource = if state == "error" {
        PCWSTR(32513u32 as _)
    } else if state == "paused" || state == "waiting" {
        PCWSTR(32515u32 as _)
    } else {
        PCWSTR(32512u32 as _)
    };
    // SAFETY: loading a shared system stock icon.
    unsafe { LoadIconW(None, resource).unwrap_or_default() }
}

fn set_taskbar_overlay_impl(hwnd_value: usize, state: &str) -> bool {
    if hwnd_value == 0 {
        return false;
    }
    let clsid = GUID::from_u128(0x56fdf344_fd6d_11d0_958a_006097c9a090);
    // SAFETY: CoCreateInstance with valid CLSID and in-proc server.
    let Ok(taskbar) =
        (unsafe { CoCreateInstance::<_, ITaskbarList3>(&clsid, None, CLSCTX_INPROC_SERVER) })
    else {
        return false;
    };
    // SAFETY: COM object valid; HrInit is required before use.
    if unsafe { taskbar.HrInit() }.is_err() {
        return false;
    }
    let (icon, description) = if state == "none" || state.is_empty() {
        (HICON::default(), "Kestrel")
    } else if state == "error" {
        (
            load_overlay_icon("error"),
            "Kestrel: operation needs attention",
        )
    } else if state == "paused" || state == "waiting" {
        (load_overlay_icon("paused"), "Kestrel: operation paused")
    } else {
        (
            load_overlay_icon("active"),
            "Kestrel: operation in progress",
        )
    };
    let wide_description = wide_str(description);
    // SAFETY: taskbar COM interface valid; description is NUL-terminated.
    unsafe {
        taskbar
            .SetOverlayIcon(hwnd(hwnd_value), icon, PCWSTR(wide_description.as_ptr()))
            .is_ok()
    }
}

fn execute_shell_verb_impl(path: &Path, verb: &str, owner_hwnd: usize) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let wide_verb = wide_str(verb);
    let wide_file = wide(path);
    // SAFETY: UTF-16 buffers NUL-terminated and live through the call.
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST,
        hwnd: hwnd(owner_hwnd),
        lpVerb: PCWSTR(wide_verb.as_ptr()),
        lpFile: PCWSTR(wide_file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: valid SHELLEXECUTEINFOW.
    unsafe { ShellExecuteExW(&mut info) }.map_err(|error| {
        KestrelError::internal(format!("Windows shell verb '{verb}' failed: {error}"))
            .with_location(path.display().to_string())
    })
}

fn open_default_apps_ui_impl(owner_hwnd: usize) -> Result<(), KestrelError> {
    let verb = wide_str("open");
    let target = wide_str("ms-settings:defaultapps");
    // SAFETY: UTF-16 buffers NUL-terminated.
    let result = unsafe {
        ShellExecuteW(
            Some(hwnd(owner_hwnd)),
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize > 32 {
        Ok(())
    } else {
        Err(KestrelError::internal(format!(
            "Could not open Windows default-app settings (ShellExecuteW code {}).",
            result.0 as isize
        )))
    }
}

fn resolve_shortcut_target(path: &Path) -> Option<PathBuf> {
    use windows::Win32::System::Com::{IPersistFile, STGM};
    use windows::Win32::UI::Shell::IShellLinkW;
    let clsid = GUID::from_u128(0x0002_1401_0000_0000_c000_0000_0000_0046);
    // SAFETY: standard ShellLink COM class; initialized for call lifetime.
    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = init.is_ok();
        let link: Result<IShellLinkW, _> = CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER);
        let resolved = link.ok().and_then(|link| {
            let persist: IPersistFile = link.cast().ok()?;
            let wide_path = wide(path);
            persist.Load(PCWSTR(wide_path.as_ptr()), STGM(0)).ok()?;
            let mut buffer = [0u16; 32768];
            link.GetPath(&mut buffer, std::ptr::null_mut(), 0).ok()?;
            let len = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
            if len == 0 {
                None
            } else {
                Some(PathBuf::from(String::from_utf16_lossy(&buffer[..len])))
            }
        });
        if should_uninit {
            CoUninitialize();
        }
        resolved
    }
}

fn open_shortcut_location_impl(path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The shortcut could not be found.")
            .with_location(path.display().to_string()));
    }
    let target = resolve_shortcut_target(path).unwrap_or_else(|| path.to_path_buf());
    let explorer = which("explorer.exe").unwrap_or_else(|| PathBuf::from("explorer.exe"));
    // SAFETY: spawns Explorer selecting the resolved target.
    Command::new(&explorer)
        .arg(format!("/select,{}", target.display()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(&explorer)))
}

// ---------------------------------------------------------------------------
// PlatformIntegration implementation
// ---------------------------------------------------------------------------

pub struct WinPlatform;

pub fn platform() -> &'static WinPlatform {
    &WinPlatform
}

impl PlatformIntegration for WinPlatform {
    fn platform_id(&self) -> &'static str {
        "windows"
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            platform: "windows".to_string(),
            family: "windows".to_string(),
            supports_shell_menu: true,
            supports_shell_extension: true,
            supports_default_file_manager: true,
            supports_wsl: true,
            supports_share: true,
            supports_mounts: true,
            supports_udisks: false,
            supports_desktop_launcher: false,
            supports_keyring: false,
            supports_portal: false,
            supports_os_notifications: true,
            supports_taskbar_overlay: true,
            supports_jump_list: true,
            supports_high_contrast: true,
            supports_accent_color: true,
            supports_long_paths: true,
            default_file_manager_label: "Open folders with Kestrel when Windows asks".to_string(),
            supports_drive_tools: true,
            supports_mount_images: true,
            supports_map_network_drive: true,
            supports_connect_to_server: false,
            supports_network_discovery: true,
            supports_cloud_provider_actions: true,
            supports_portable_devices: false,
        }
    }

    fn extract_icon(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError> {
        crate::extract_shell_image(path, size)
    }

    fn extract_thumbnail(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError> {
        crate::extract_shell_thumbnail(path, size)
    }

    fn icon_overlays(&self, path: &Path) -> Vec<kestrel_core::IconOverlay> {
        crate::shell_overlays(path)
    }

    fn open_with_default(&self, path: &Path) -> Result<(), KestrelError> {
        crate::open_with_default_app(path)
    }

    fn open_url(&self, url: &str) -> Result<(), KestrelError> {
        crate::open_url(url)
    }

    fn open_with_apps(&self, path: &Path) -> Vec<OpenWithApp> {
        crate::open_with_apps(path)
    }

    fn open_with_app(&self, path: &Path, app_id: &str) -> Result<(), KestrelError> {
        crate::open_with_app(path, app_id)
    }

    fn open_with_chooser(&self, path: &Path) -> Result<(), KestrelError> {
        crate::open_with_chooser(path)
    }

    fn open_with_program(&self, program: &Path, path: &Path) -> Result<(), KestrelError> {
        crate::open_with_program(program, path)
    }

    fn list_roots(&self) -> Vec<RootInfo> {
        crate::list_roots()
    }

    fn enumerate_context_menu(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
        owner_hwnd: usize,
    ) -> Result<Vec<ShellVerb>, KestrelError> {
        shell_menu::enumerate_rich(paths, background_dir, owner_hwnd)
    }

    fn invoke_context_menu_verb(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
        command_id: u32,
        owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        shell_menu::invoke_rich(paths, background_dir, command_id, owner_hwnd)
    }

    fn context_menu_diagnostic_handlers(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
    ) -> Vec<String> {
        use windows::Win32::System::Registry::HKEY_CLASSES_ROOT;
        let mut classes: Vec<String> = Vec::new();
        let is_dir = background_dir.is_some() || paths.iter().any(|p| p.is_dir());
        if background_dir.is_some() {
            classes.push("Directory\\Background".to_string());
        } else {
            classes.push("AllFilesystemObjects".to_string());
            classes.push(if is_dir {
                "Directory".to_string()
            } else {
                "*".to_string()
            });
            classes.push("Folder".to_string());
            classes.push("*".to_string());
        }
        let mut out = Vec::new();
        for class in classes {
            let root = format!("{class}\\shellex\\ContextMenuHandlers");
            for name in reg_enum_subkeys(HKEY_CLASSES_ROOT, &root) {
                let clsid = reg_query_string(HKEY_CLASSES_ROOT, &format!("{root}\\{name}"), None)
                    .unwrap_or_default();
                if clsid.is_empty() {
                    out.push(name);
                } else {
                    out.push(format!("{name}={clsid}"));
                }
            }
        }
        out.sort();
        out.dedup();
        out.truncate(64);
        out
    }

    fn open_native_properties(
        &self,
        path: &Path,
        page: Option<&str>,
        owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        crate::open_native_properties(path, page, owner_hwnd)
    }

    fn execute_shell_verb(
        &self,
        path: &Path,
        verb: &str,
        owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        execute_shell_verb_impl(path, verb, owner_hwnd)
    }

    fn open_default_apps_ui(&self, owner_hwnd: usize) -> Result<(), KestrelError> {
        open_default_apps_ui_impl(owner_hwnd)
    }

    fn open_shortcut_location(&self, path: &Path) -> Result<(), KestrelError> {
        open_shortcut_location_impl(path)
    }

    fn list_terminals(&self) -> Vec<TerminalInfo> {
        detect_terminals_impl()
    }

    fn open_terminal(
        &self,
        path: &Path,
        override_id: Option<&str>,
    ) -> Result<OpenTerminalResult, KestrelError> {
        open_terminal_impl(path, override_id)
    }

    fn share_items(
        &self,
        paths: &[PathBuf],
        owner_hwnd: usize,
    ) -> Result<ShareResult, KestrelError> {
        share_items_impl(paths, owner_hwnd)
    }

    fn system_appearance(&self) -> SystemAppearance {
        system_appearance_impl()
    }

    fn set_window_theme(
        &self,
        hwnd_value: usize,
        dark: bool,
        high_contrast: bool,
    ) -> Result<(), KestrelError> {
        set_window_theme_impl(hwnd_value, dark, high_contrast)
    }

    fn flash_window(&self, hwnd_value: usize) -> bool {
        flash_window_impl(hwnd_value)
    }

    fn set_taskbar_overlay(&self, hwnd_value: usize, state: &str) -> bool {
        set_taskbar_overlay_impl(hwnd_value, state)
    }

    fn list_wsl_distros(&self) -> Result<WslDiscovery, KestrelError> {
        Ok(list_wsl_impl())
    }

    fn open_wsl_terminal(&self, distro: &str, linux_path: &str) -> Result<(), KestrelError> {
        open_wsl_terminal_ctx(distro, linux_path)
    }

    fn wsl_path_for(&self, distro: &str) -> Option<String> {
        if distro.trim().is_empty() {
            return None;
        }
        let local = format!(r"\\wsl.localhost\{distro}\");
        if Path::new(&local).exists() {
            return Some(local);
        }
        let legacy = format!(r"\\wsl$\{distro}\");
        if Path::new(&legacy).exists() {
            return Some(legacy);
        }
        Some(local)
    }

    fn wsl_linux_path(&self, windows_path: &Path) -> Option<WslPath> {
        windows_wsl_path(windows_path)
    }

    fn shell_extension_status(&self, backup_dir: &Path) -> ShellExtensionStatus {
        shell_extension_status_impl(backup_dir)
    }

    fn install_shell_extension(
        &self,
        exe: &Path,
        backup_dir: &Path,
    ) -> Result<ShellExtensionStatus, KestrelError> {
        install_shell_extension_impl(exe, backup_dir)
    }

    fn uninstall_shell_extension(
        &self,
        backup_dir: &Path,
    ) -> Result<ShellExtensionStatus, KestrelError> {
        uninstall_shell_extension_impl(backup_dir)
    }

    fn default_file_manager_status(&self, backup_dir: &Path) -> DefaultFileManagerStatus {
        default_fm_status_impl(backup_dir)
    }

    fn set_default_file_manager(
        &self,
        enabled: bool,
        exe: &Path,
        backup_dir: &Path,
    ) -> Result<DefaultFileManagerStatus, KestrelError> {
        set_default_fm_impl(enabled, exe, backup_dir)
    }

    fn notify(&self, title: &str, body: &str) -> bool {
        crate::send_os_notification(title, body)
    }

    // ---- Phase 10: drives, network, cloud and devices ---------------------
    fn list_drives(&self) -> Vec<kestrel_core::DriveInfo> {
        crate::phase10::list_drives_impl()
    }

    fn get_drive(&self, id: &str) -> Option<kestrel_core::DriveInfo> {
        crate::phase10::get_drive_impl(id)
    }

    fn mount_drive(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::mount_drive_impl(id)
    }

    fn unmount_drive(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::unmount_drive_impl(id)
    }

    fn eject_drive(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::eject_drive_impl(id)
    }

    fn drive_tools(&self, id: &str) -> Vec<kestrel_core::DriveToolInfo> {
        crate::phase10::drive_tools_impl(id)
    }

    fn run_drive_tool(
        &self,
        id: &str,
        tool_id: &str,
        owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        crate::phase10::run_drive_tool_impl(id, tool_id, owner_hwnd)
    }

    fn mount_disk_image(&self, path: &Path) -> Result<(), KestrelError> {
        crate::phase10::mount_disk_image_impl(path)
    }

    fn discover_network(&self, server: Option<&str>) -> kestrel_core::NetworkDiscovery {
        crate::phase10::discover_network_impl(server)
    }

    fn resolve_network_input(
        &self,
        input: &str,
    ) -> Result<kestrel_core::NetworkConnection, KestrelError> {
        crate::phase10::resolve_network_input_impl(input)
    }

    fn connect_network(
        &self,
        request: &kestrel_core::NetworkConnectionRequest,
        owner_hwnd: usize,
    ) -> Result<kestrel_core::NetworkConnection, KestrelError> {
        crate::phase10::connect_network_impl(request, owner_hwnd)
    }

    fn disconnect_network(&self, connection_id: &str) -> Result<(), KestrelError> {
        crate::phase10::disconnect_network_impl(connection_id)
    }

    fn detect_cloud_roots(&self) -> Vec<kestrel_core::CloudRoot> {
        crate::phase10::detect_cloud_roots_impl()
    }

    fn cloud_file_status(
        &self,
        roots: &[kestrel_core::CloudRoot],
        path: &Path,
    ) -> kestrel_core::CloudFileStatus {
        crate::phase10::cloud_file_status_impl(roots, path)
    }

    fn open_system_file_manager(&self, path: Option<&Path>) -> Result<(), KestrelError> {
        crate::phase10::open_system_file_manager_impl(path)
    }
}

/// Exposed so the desktop helper mode can resolve shortcut targets.
pub fn resolve_shortcut(path: &Path) -> Option<PathBuf> {
    // SAFETY: COM initialized inside resolve_shortcut_target.
    resolve_shortcut_target(path)
}

// Expose a couple of helpers for tests.
#[allow(dead_code)]
pub(crate) fn decode_wsl_for_tests(bytes: &[u8]) -> String {
    decode_command_output(bytes)
}

#[allow(dead_code)]
pub(crate) fn windows_wsl_path_for_tests(path: &Path) -> Option<WslPath> {
    windows_wsl_path(path)
}

/// Smoke helpers for real Windows verification of per-user registry verbs.
#[allow(dead_code)]
pub(crate) fn _debug_reg_key_exists(subkey: &str) -> bool {
    reg_key_exists(HKEY_CURRENT_USER, subkey)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wsl_verbose_output_and_default_marker() {
        let text = "  NAME            STATE           VERSION\n* Ubuntu-24.04    Running         2\n  docker-desktop  Stopped         2\n  Broken\n";
        let distros = parse_wsl_verbose(text);
        assert_eq!(distros.len(), 3);
        assert_eq!(distros[0].name, "Ubuntu-24.04");
        assert!(distros[0].is_default);
        assert_eq!(distros[0].state, "running");
        assert_eq!(distros[0].version, Some(2));
        assert_eq!(distros[0].windows_path, r"\\wsl.localhost\Ubuntu-24.04\");
        assert_eq!(distros[1].name, "docker-desktop");
        assert!(!distros[1].is_default);
        assert_eq!(distros[1].state, "stopped");
        assert_eq!(distros[2].state, "unknown");
        assert_eq!(distros[2].version, None);
    }

    #[test]
    fn decodes_utf16le_wsl_cli_output() {
        let text = "Ubuntu-24.04\r\ndocker-desktop\r\n";
        let mut bytes = vec![0xFF, 0xFE];
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded = decode_wsl_for_tests(&bytes);
        assert!(decoded.contains("Ubuntu-24.04"));
        assert!(decoded.contains("docker-desktop"));
        let plain = decode_wsl_for_tests(b"Ubuntu\n");
        assert_eq!(plain, "Ubuntu\n");
    }

    #[test]
    fn maps_windows_wsl_unc_paths_to_linux_paths() {
        let path =
            windows_wsl_path_for_tests(Path::new(r"\\wsl.localhost\Ubuntu\home\user\file.txt"))
                .unwrap();
        assert_eq!(path.distro, "Ubuntu");
        assert_eq!(path.linux_path, "/home/user/file.txt");
        assert_eq!(path.host, "wsl.localhost");
        let root = windows_wsl_path_for_tests(Path::new(r"\\wsl$\Debian\")).unwrap();
        assert_eq!(root.distro, "Debian");
        assert_eq!(root.linux_path, "/");
        assert_eq!(root.host, "wsl$");
        let extended =
            windows_wsl_path_for_tests(Path::new(r"\\?\UNC\wsl.localhost\Ubuntu\etc")).unwrap();
        assert_eq!(extended.linux_path, "/etc");
        assert!(windows_wsl_path_for_tests(Path::new(r"C:\Users")).is_none());
    }

    #[test]
    fn detects_available_terminals_and_validates_terminal_targets() {
        let terminals = detect_terminals_impl();
        assert!(!terminals.is_empty());
        assert!(terminals.iter().any(|t| t.kind == "cmd"));
        assert!(terminals
            .iter()
            .find(|t| t.kind == "cmd")
            .map(|t| t.available)
            .unwrap_or(false));
        let missing =
            open_terminal_impl(Path::new(r"C:\definitely-not-here-xyz"), None).unwrap_err();
        assert_eq!(missing.code, kestrel_core::ErrorCode::NotFound);
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("note.txt");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(terminal_target(&file).unwrap(), temp.path());
        assert!(terminal_target(temp.path()).is_ok());
    }

    #[test]
    fn reports_readonly_and_shell_overlays() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("plain.txt");
        std::fs::write(&path, "data").unwrap();
        // A normal local file has no shell overlay; the base icon index must
        // not be mistaken for an overlay index (regression: spurious cloud badge).
        let plain = crate::shell_overlays(&path);
        assert!(plain.is_empty(), "unexpected overlays: {plain:?}");

        let path = temp.path().join("readonly.txt");
        std::fs::write(&path, "data").unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).unwrap();
        let overlays = crate::shell_overlays(&path);
        assert!(overlays.iter().any(|o| o.kind == "readonly"));
        // Cleanup so tempdir removal succeeds on Windows.
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
    }

    #[test]
    fn reports_windows_capabilities_and_appearance() {
        let platform = platform();
        let caps = platform.capabilities();
        assert_eq!(caps.platform, "windows");
        assert!(caps.supports_shell_menu);
        assert!(caps.supports_shell_extension);
        assert!(caps.supports_default_file_manager);
        assert!(caps.supports_wsl);
        assert!(caps.supports_long_paths);
        let appearance = system_appearance_impl();
        assert_eq!(appearance.theme_source, "windows-personalize");
        if let Some(color) = appearance.accent_color {
            assert!(color.starts_with('#'));
            assert_eq!(color.len(), 7);
        }
        assert!(share_items_impl(&[], 0).is_err());
        assert!(platform.wsl_path_for("").is_none());
        assert_eq!(
            wsl_terminal_args("Ubuntu", "/home/user"),
            vec!["-d", "Ubuntu", "--cd", "/home/user"]
        );
        assert_eq!(
            wsl_terminal_args("Ubuntu", "etc"),
            vec!["-d", "Ubuntu", "--cd", "/etc"]
        );
        assert!(open_wsl_terminal_ctx("bad distro", "/").is_err());
    }

    #[test]
    fn canonical_verbs_cover_builtin_shell_commands() {
        assert_eq!(shell_menu::canonical_verb_for_label("Open"), Some("open"));
        assert_eq!(
            shell_menu::canonical_verb_for_label("Copy as path"),
            Some("copyaspath")
        );
        assert_eq!(shell_menu::canonical_verb_for_label("Share"), Some("share"));
        assert_eq!(
            shell_menu::canonical_verb_for_label("Restore previous versions"),
            Some("previousversions")
        );
        assert_eq!(
            shell_menu::canonical_verb_for_label("Some third-party verb"),
            None
        );
    }

    #[test]
    fn long_paths_over_260_characters_round_trip() {
        let temp = tempfile::tempdir().unwrap();
        let mut dir = temp.path().to_path_buf();
        for index in 0..12 {
            dir.push(format!("long-segment-{index:02}-abcdefghijklmnop"));
        }
        assert!(dir.as_os_str().len() > 260);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("deep.txt");
        std::fs::write(&file, "long path ok").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "long path ok");
        assert!(file.is_file());
        // Also exercise directory listing through the platform icon path with a
        // long path (shell accepts \\?\ internally from Rust std).
        assert!(crate::shell_overlays(&file)
            .iter()
            .all(|o| o.kind != "readonly"));
    }
}
