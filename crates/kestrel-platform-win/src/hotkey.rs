//! Windows global hotkey daemon.
//!
//! A tiny background mode of `kestrel.exe --hotkey-daemon` owns the global
//! `Win+Shift+E` registration and launches the normal UI when pressed. It keeps
//! working after the user closes the Kestrel window, so the shortcut behaves
//! like Win+E instead of stopping when the window exits. The daemon is also
//! registered under the current user's Windows sign-in `Run` key so the
//! shortcut keeps working immediately after a PC restart, before Kestrel has
//! been opened manually.

use kestrel_core::KestrelError;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
    REG_OPTION_NON_VOLATILE, REG_SZ,
};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN,
};
use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

const OPEN_HOTKEY_ID: i32 = 0x4B53; // "KS"
const VK_E: u32 = 0x45;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DAEMON_MUTEX_NAME: &str = "Local\\KestrelHotkeyDaemon";
const DAEMON_ARG: &str = "--hotkey-daemon";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
// Matches the product name so Tauri's NSIS uninstaller removes this value
// automatically while preserving it across `/UPDATE` upgrades.
const RUN_VALUE_NAME: &str = "Kestrel";
const DISABLE_AUTOSTART_ENV: &str = "KESTREL_NO_HOTKEY_AUTOSTART";
const DEBUG_AUTOSTART_ENV: &str = "KESTREL_ENABLE_HOTKEY_AUTOSTART";

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Builds the quoted sign-in command line for the background helper. Returns
/// `None` for relative paths, paths containing quotes/control characters, or
/// executables running from a temporary directory so the Run key never points
/// at a transient or unquoted command line.
fn daemon_command_line(exe: &Path) -> Option<String> {
    if !exe.is_absolute() {
        return None;
    }
    let text = exe.to_string_lossy();
    if text.is_empty() || text.chars().any(|ch| ch.is_control() || ch == '"') {
        return None;
    }
    let raw_temp = std::env::temp_dir();
    if is_under_directory(exe, &raw_temp) {
        return None;
    }
    if let Ok(temp) = std::fs::canonicalize(&raw_temp) {
        if is_under_directory(exe, &temp) {
            return None;
        }
        if let Ok(canonical) = std::fs::canonicalize(exe) {
            if is_under_directory(&canonical, &temp) {
                return None;
            }
        }
    }
    Some(format!("\"{text}\" {DAEMON_ARG}"))
}

fn normalize_path_text(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('/', "\\");
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    };
    stripped.trim_end_matches('\\').to_lowercase()
}

fn is_under_directory(path: &Path, dir: &Path) -> bool {
    let path_text = normalize_path_text(path);
    let dir_text = normalize_path_text(dir);
    if dir_text.is_empty() {
        return false;
    }
    path_text == dir_text
        || path_text
            .strip_prefix(&dir_text)
            .is_some_and(|rest| rest.starts_with('\\'))
}

/// Sign-in auto-start is strictly opt-in via `KESTREL_ENABLE_HOTKEY_AUTOSTART=1`
/// (and can be disabled with `KESTREL_NO_HOTKEY_AUTOSTART`). Kestrel never
/// silently writes the current user's Run key just because release builds run.
fn should_register_autostart() -> bool {
    std::env::var_os(DEBUG_AUTOSTART_ENV).is_some()
        && std::env::var_os(DISABLE_AUTOSTART_ENV).is_none()
}

fn reg_set_string(
    root: HKEY,
    subkey: &str,
    value_name: &str,
    value: &str,
) -> Result<(), KestrelError> {
    let wide_key = wide(subkey);
    let mut key = HKEY::default();
    // SAFETY: subkey is NUL-terminated; the returned key is closed below.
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
            "Could not open the Windows sign-in registry key (error {}).",
            status.0
        )));
    }
    let wide_name = wide(value_name);
    let wide_data = wide(value);
    let bytes: Vec<u8> = wide_data
        .iter()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    // SAFETY: key is valid and bytes cover a NUL-terminated UTF-16 string.
    let set_status =
        unsafe { RegSetValueExW(key, PCWSTR(wide_name.as_ptr()), None, REG_SZ, Some(&bytes)) };
    // SAFETY: closes the key opened above.
    let _ = unsafe { RegCloseKey(key) };
    if set_status.is_err() {
        return Err(KestrelError::internal(format!(
            "Could not register the Kestrel shortcut helper for sign-in (error {}).",
            set_status.0
        )));
    }
    Ok(())
}

fn register_hotkey_autostart_for(
    exe: &Path,
    subkey: &str,
    value_name: &str,
) -> Result<(), KestrelError> {
    let Some(command) = daemon_command_line(exe) else {
        return Err(KestrelError::invalid_input(
            "The running executable path is not safe for sign-in auto-start.",
        ));
    };
    reg_set_string(HKEY_CURRENT_USER, subkey, value_name, &command)
}

/// Registers the lightweight shortcut helper to start when the user signs in,
/// so Win+Shift+E works after a restart even when Kestrel is not open.
fn register_hotkey_autostart(exe: &Path) -> Result<(), KestrelError> {
    register_hotkey_autostart_for(exe, RUN_KEY, RUN_VALUE_NAME)
}

/// Starts the background hotkey daemon if it is not already present.
pub fn ensure_hotkey_daemon() -> Result<(), KestrelError> {
    let exe = std::env::current_exe().map_err(|error| {
        KestrelError::internal("Could not locate the Kestrel executable.")
            .with_detail(error.to_string())
    })?;
    Command::new(&exe)
        .arg(DAEMON_ARG)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| {
            KestrelError::internal("Could not start the Kestrel global shortcut helper.")
                .with_detail(error.to_string())
        })?;
    if should_register_autostart() {
        // Keep the sign-in entry pointed at the current executable even if the
        // helper process is transiently unavailable.
        let _ = register_hotkey_autostart(&exe);
    }
    Ok(())
}

/// Runs the lightweight hotkey message loop. Returns 0 if another daemon
/// already owns the shortcut or when the loop exits normally.
pub fn run_hotkey_daemon() -> i32 {
    let mutex_name = wide(DAEMON_MUTEX_NAME);
    // SAFETY: null attributes/name pointer is NUL-terminated; handle is closed
    // before returning.
    let Ok(mutex) = (unsafe { CreateMutexW(None, false, PCWSTR(mutex_name.as_ptr())) }) else {
        return 1;
    };
    // SAFETY: GetLastError reflects the immediately preceding CreateMutexW.
    let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    if already_exists {
        // SAFETY: mutex is a valid owned handle.
        let _ = unsafe { CloseHandle(mutex) };
        return 0;
    }
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(_) => {
            // SAFETY: mutex is a valid owned handle.
            let _ = unsafe { CloseHandle(mutex) };
            return 1;
        }
    };
    if should_register_autostart() {
        let _ = register_hotkey_autostart(&exe);
    }
    let modifiers = MOD_WIN | MOD_SHIFT | MOD_NOREPEAT;
    // SAFETY: null HWND associates the hotkey with this thread's message queue.
    if unsafe { RegisterHotKey(None, OPEN_HOTKEY_ID, modifiers, VK_E) }.is_err() {
        // SAFETY: mutex is a valid owned handle.
        let _ = unsafe { CloseHandle(mutex) };
        return 1;
    }
    let mut message = MSG::default();
    loop {
        // SAFETY: message is valid writable memory; null HWND receives thread messages.
        let result = unsafe { GetMessageW(&mut message, None, 0, 0) };
        if result.0 <= 0 {
            break;
        }
        if message.message == WM_HOTKEY && message.wParam.0 == OPEN_HOTKEY_ID as usize {
            // Launching the app while it is already open routes through the
            // single-instance plugin, which restores and focuses the main window.
            let _ = Command::new(&exe)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
    }
    // SAFETY: balances RegisterHotKey and releases the named mutex handle.
    let _ = unsafe { UnregisterHotKey(None, OPEN_HOTKEY_ID) };
    let _ = unsafe { CloseHandle(mutex) };
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Registry::{
        RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, KEY_READ, REG_VALUE_TYPE,
    };

    fn unique_test_key() -> String {
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        format!(r"Software\Kestrel\HotkeyAutostartTest-{pid}-{nanos}")
    }

    fn query_string(root: HKEY, subkey: &str, value_name: &str) -> Option<String> {
        let wide_key = wide(subkey);
        let mut key = HKEY::default();
        // SAFETY: subkey is NUL-terminated; the returned key is closed below.
        let status =
            unsafe { RegOpenKeyExW(root, PCWSTR(wide_key.as_ptr()), None, KEY_READ, &mut key) };
        if status.is_err() {
            return None;
        }
        let wide_name = wide(value_name);
        let name_ptr = PCWSTR(wide_name.as_ptr());
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        // SAFETY: key is valid; first query sizes the value buffer.
        let status = unsafe {
            RegQueryValueExW(key, name_ptr, None, Some(&mut kind), None, Some(&mut size))
        };
        if status.is_err() || size == 0 {
            // SAFETY: closes the key opened above.
            let _ = unsafe { RegCloseKey(key) };
            return None;
        }
        let mut buffer = vec![0u8; size as usize];
        // SAFETY: buffer was sized by the query above; key is valid.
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
        // SAFETY: closes the key opened above.
        let _ = unsafe { RegCloseKey(key) };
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

    fn delete_value(root: HKEY, subkey: &str, value_name: &str) {
        let wide_key = wide(subkey);
        let mut key = HKEY::default();
        // SAFETY: subkey is NUL-terminated; the returned key is closed below.
        let status =
            unsafe { RegOpenKeyExW(root, PCWSTR(wide_key.as_ptr()), None, KEY_WRITE, &mut key) };
        if status.is_err() {
            return;
        }
        let wide_name = wide(value_name);
        // SAFETY: key is valid and the value name is NUL-terminated.
        let _ = unsafe { RegDeleteValueW(key, PCWSTR(wide_name.as_ptr())) };
        // SAFETY: closes the key opened above.
        let _ = unsafe { RegCloseKey(key) };
    }

    #[test]
    fn daemon_command_line_quotes_executable_path() {
        let spaced = Path::new(r"C:\Users\Alex\AppData\Local\Kestrel\kestrel.exe");
        assert_eq!(
            daemon_command_line(spaced).as_deref(),
            Some(r#""C:\Users\Alex\AppData\Local\Kestrel\kestrel.exe" --hotkey-daemon"#)
        );
        let plain = Path::new(r"C:\Kestrel\kestrel.exe");
        assert_eq!(
            daemon_command_line(plain).as_deref(),
            Some(r#""C:\Kestrel\kestrel.exe" --hotkey-daemon"#)
        );
    }

    #[test]
    fn autostart_entry_updates_and_removes() {
        let subkey = unique_test_key();
        let exe = Path::new(r"C:\Users\Alex\AppData\Local\Kestrel\kestrel.exe");
        register_hotkey_autostart_for(exe, &subkey, RUN_VALUE_NAME).unwrap();
        assert_eq!(
            query_string(HKEY_CURRENT_USER, &subkey, RUN_VALUE_NAME).as_deref(),
            Some(r#""C:\Users\Alex\AppData\Local\Kestrel\kestrel.exe" --hotkey-daemon"#)
        );
        // Moving/reinstalling updates the existing entry instead of duplicating it.
        register_hotkey_autostart_for(Path::new(r"D:\Moved\kestrel.exe"), &subkey, RUN_VALUE_NAME)
            .unwrap();
        assert_eq!(
            query_string(HKEY_CURRENT_USER, &subkey, RUN_VALUE_NAME).as_deref(),
            Some(r#""D:\Moved\kestrel.exe" --hotkey-daemon"#)
        );
        delete_value(HKEY_CURRENT_USER, &subkey, RUN_VALUE_NAME);
        assert_eq!(
            query_string(HKEY_CURRENT_USER, &subkey, RUN_VALUE_NAME),
            None
        );
        let wide_key = wide(&subkey);
        let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(wide_key.as_ptr())) };
    }
}

#[cfg(test)]
mod hotkey_tests {
    use super::*;

    #[test]
    fn sign_in_command_line_rejects_unsafe_paths() {
        assert!(daemon_command_line(Path::new("relative\\kestrel.exe")).is_none());
        assert!(daemon_command_line(Path::new(r"C:\Program Files\Kestrel\kestrel.exe")).is_some());
        let temp = std::env::temp_dir().join("kestrel-hotkey-test.exe");
        assert!(daemon_command_line(&temp).is_none());
    }
}
