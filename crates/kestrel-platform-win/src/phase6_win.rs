// Included from win_impl.rs on cfg(windows). Phase 6 platform features:
// file identity, Open With registry bridge, native property dialogs, template
// discovery, file attributes and NTFS alternate-data-stream metadata sync.

use kestrel_core::{FileIdentity, NewTemplate, OpenWithApp};
use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use windows::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, GetFileInformationByHandle,
    OPEN_EXISTING,
};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE, RegCloseKey,
    RegEnumValueW, RegOpenKeyExW, RegQueryValueExW,
};
use windows::Win32::UI::Shell::{
    SEE_MASK_INVOKEIDLIST, SHObjectProperties, SHOP_FILEPATH,
};

/// Returns the NTFS file identity (volume serial + 64-bit file index) for
/// `path`. Directories are opened with backup semantics.
pub fn file_identity(path: &Path) -> Result<FileIdentity, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let wide_path = wide(path);
    // SAFETY: UTF-16 NUL-terminated path; the handle is closed before return.
    let (volume, file_id) = unsafe {
        let handle = CreateFileW(
            PCWSTR(wide_path.as_ptr()),
            FILE_READ_ATTRIBUTES.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
        .map_err(|error| {
            KestrelError::internal(format!("Could not open the item for identity: {error}"))
                .with_location(path.display().to_string())
        })?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        let result = GetFileInformationByHandle(handle, &mut info);
        let _ = CloseHandle(handle);
        result.map_err(|error| {
            KestrelError::internal(format!("Could not read the file identity: {error}"))
                .with_location(path.display().to_string())
        })?;
        (
            info.dwVolumeSerialNumber,
            ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64,
        )
    };
    let volume_id = format!("{volume:08x}");
    let file_id_text = format!("{file_id:016x}");
    Ok(FileIdentity {
        key: format!("ntfs:{volume_id}:{file_id_text}"),
        volume_id,
        file_id: file_id_text,
    })
}

fn reg_query_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
    let wide_subkey = wide_str(subkey);
    let wide_value = value_name.map(wide_str);
    let mut key = HKEY::default();
    // SAFETY: UTF-16 buffers are NUL-terminated and outlive the calls; key is
    // closed on every path where it was opened successfully.
    unsafe {
        let opened = RegOpenKeyExW(
            root,
            PCWSTR(wide_subkey.as_ptr()),
            None,
            KEY_READ,
            &mut key,
        );
        if opened.is_err() {
            return None;
        }
        let value_ptr = match &wide_value {
            Some(buffer) => PCWSTR(buffer.as_ptr()),
            None => PCWSTR::null(),
        };
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        let status = RegQueryValueExW(
            key,
            value_ptr,
            None,
            Some(&mut kind),
            None,
            Some(&mut size),
        );
        if status.is_err() || size == 0 {
            let _ = RegCloseKey(key);
            return None;
        }
        let mut buffer = vec![0u8; size as usize];
        let status = RegQueryValueExW(
            key,
            value_ptr,
            None,
            Some(&mut kind),
            Some(buffer.as_mut_ptr()),
            Some(&mut size),
        );
        let _ = RegCloseKey(key);
        if status.is_err() {
            return None;
        }
        let units: Vec<u16> = buffer
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .take_while(|unit| *unit != 0)
            .collect();
        let text = String::from_utf16_lossy(&units);
        (!text.trim().is_empty()).then(|| text.trim().to_string())
    }
}

fn reg_enum_value_names(root: HKEY, subkey: &str) -> Vec<String> {
    let wide_subkey = wide_str(subkey);
    let mut names = Vec::new();
    let mut key = HKEY::default();
    // SAFETY: buffers are sized per RegEnumValueW contract (value name length
    // is passed as character count including NUL); key is closed before return.
    unsafe {
        if RegOpenKeyExW(
            root,
            PCWSTR(wide_subkey.as_ptr()),
            None,
            KEY_READ,
            &mut key,
        )
        .is_err()
        {
            return names;
        }
        let mut index = 0u32;
        loop {
            let mut name_buffer = [0u16; 256];
            let mut name_len = name_buffer.len() as u32;
            let mut data_len = 0u32;
            let status = RegEnumValueW(
                key,
                index,
                Some(PWSTR(name_buffer.as_mut_ptr())),
                &mut name_len,
                None,
                None,
                None,
                Some(&mut data_len),
            );
            if status.is_err() {
                break;
            }
            let name = String::from_utf16_lossy(&name_buffer[..name_len as usize]);
            if !name.is_empty() {
                names.push(name);
            }
            index += 1;
            if index > 256 {
                break;
            }
        }
        let _ = RegCloseKey(key);
    }
    names
}

/// Lists OS-registered Open With candidates for a file path. Always includes
/// the default handler entry; registry access failures degrade gracefully.
pub fn open_with_apps(path: &Path) -> Vec<OpenWithApp> {
    let mut apps = vec![OpenWithApp {
        id: "default".to_string(),
        name: "Default app".to_string(),
        is_default: true,
    }];
    let Some(extension) = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
    else {
        return apps;
    };
    let mut seen = HashSet::new();
    let mut add = |id: String, name: String, apps: &mut Vec<OpenWithApp>| {
        if seen.insert(id.to_ascii_lowercase()) {
            apps.push(OpenWithApp {
                id,
                name,
                is_default: false,
            });
        }
    };
    // OpenWithList in HKCU + HKCR.
    let ext_key = format!(".{extension}");
    for root in [HKEY_CURRENT_USER, HKEY_CLASSES_ROOT] {
        let subkey = if root == HKEY_CURRENT_USER {
            format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{ext_key}\\OpenWithList")
        } else {
            format!("{ext_key}\\OpenWithList")
        };
        for value_name in ["a", "b", "c", "d", "e", "f", "g", "h"] {
            if let Some(exe) = reg_query_string(root, &subkey, Some(value_name)) {
                let friendly = reg_query_string(
                    HKEY_CLASSES_ROOT,
                    &format!("Applications\\{exe}"),
                    Some("FriendlyAppName"),
                )
                .unwrap_or_else(|| exe.trim_end_matches(".exe").to_string());
                add(format!("exe:{exe}"), friendly, &mut apps);
            }
        }
    }
    // OpenWithProgids: value names are ProgIDs; resolve a friendly app name.
    for root in [HKEY_CURRENT_USER, HKEY_CLASSES_ROOT] {
        let subkey = if root == HKEY_CURRENT_USER {
            format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{ext_key}\\OpenWithProgids")
        } else {
            format!("{ext_key}\\OpenWithProgids")
        };
        for prog_id in reg_enum_value_names(root, &subkey) {
            let friendly = reg_query_string(HKEY_CLASSES_ROOT, &format!("{prog_id}\\shell\\open"), Some("FriendlyAppName"))
                .or_else(|| reg_query_string(HKEY_CLASSES_ROOT, &prog_id, None))
                .unwrap_or_else(|| prog_id.clone());
            if !friendly.starts_with("Shell") {
                add(format!("prog:{prog_id}"), friendly, &mut apps);
            }
        }
    }
    apps
}

fn split_command_line(command: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in command.chars() {
        match ch {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    args.push(std::mem::take(&mut current));
                }
            }
            other => current.push(other),
        }
    }
    if !current.is_empty() {
        args.push(current);
    }
    args
}

fn launch_command_template(template: &str, path: &Path) -> Result<(), KestrelError> {
    let path_text = path.to_string_lossy().to_string();
    let tokens = split_command_line(template);
    let Some(program) = tokens.first().cloned() else {
        return Err(KestrelError::internal("The registered Open With command is empty.")
            .with_location(path_text));
    };
    let mut args: Vec<String> = Vec::new();
    for token in tokens.iter().skip(1) {
        let replaced = token
            .replace("%1", &path_text)
            .replace("%L", &path_text)
            .replace("%l", &path_text)
            .replace("%U", &path_text)
            .replace("%u", &path_text)
            .replace("%%", "%");
        if replaced.contains('%') {
            continue;
        }
        if !replaced.is_empty() {
            args.push(replaced);
        }
    }
    std::process::Command::new(&program)
        .args(&args)
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::internal(format!("Could not launch \"{program}\": {error}"))
                .with_location(path_text)
        })
}

/// Launches a specific Open With candidate returned by [`open_with_apps`].
///
/// `app_id` must exactly match one of the candidates currently enumerated for
/// this file (or the `"default"` / `"openas"` sentinels). Never treat the IPC
/// value as an arbitrary command template: that would turn a renderer bug into
/// an arbitrary-program launch primitive.
pub fn open_with_app(path: &Path, app_id: &str) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let requested = app_id.trim();
    if requested == "default" || requested.is_empty() {
        return open_with_default_app(path);
    }
    if requested == "openas" {
        return open_with_chooser(path);
    }
    let Some(selected) = open_with_apps(path)
        .into_iter()
        .find(|app| app.id.eq_ignore_ascii_case(requested))
    else {
        return Err(KestrelError::invalid_input(
            "The selected app is not registered for this file type.",
        )
        .with_location(path.display().to_string()));
    };
    if let Some(exe) = selected.id.strip_prefix("exe:") {
        let wide_exe = wide_str(exe);
        let wide_params = wide_str(&format!("\"{}\"", path.to_string_lossy()));
        // SAFETY: all UTF-16 buffers are NUL-terminated for the duration of the call.
        let result = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(wide_str("open").as_ptr()),
                PCWSTR(wide_exe.as_ptr()),
                PCWSTR(wide_params.as_ptr()),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize > 32 {
            return Ok(());
        }
        return Err(KestrelError::internal(format!(
            "Windows could not launch the selected app (ShellExecuteW code {}).",
            result.0 as isize
        ))
        .with_location(path.display().to_string()));
    }
    if let Some(prog_id) = selected.id.strip_prefix("prog:") {
        let command_key = format!("{prog_id}\\shell\\open\\command");
        let Some(command) = reg_query_string(HKEY_CLASSES_ROOT, &command_key, None) else {
            return Err(KestrelError::internal(
                "The selected application has no registered launch command.",
            )
            .with_location(path.display().to_string()));
        };
        return launch_command_template(&command, path);
    }
    Err(KestrelError::invalid_input(
        "The selected app cannot be launched for this file type.",
    )
    .with_location(path.display().to_string()))
}

/// Opens the Windows "Open with" chooser dialog for the path.
pub fn open_with_chooser(path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let wide_path = wide(path);
    let wide_verb = wide_str("openas");
    // SAFETY: buffers are NUL-terminated and outlive the call.
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(wide_verb.as_ptr()),
            PCWSTR(wide_path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize > 32 {
        Ok(())
    } else {
        Err(KestrelError::internal(format!(
            "Windows could not open the app chooser (ShellExecuteW code {}).",
            result.0 as isize
        ))
        .with_location(path.display().to_string()))
    }
}

/// Launches an explicit executable/program with the selected file path as its
/// single argument (Linux/Windows "Other..." chooser).
pub fn open_with_program(program: &Path, path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    if !program.is_file() {
        return Err(KestrelError::not_found("The selected program was not found.")
            .with_location(program.display().to_string()));
    }
    std::process::Command::new(program)
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, Some(program)).with_detail(
                "Could not start the selected program. Choose an executable file.",
            )
        })
}

/// Opens a native Windows property sheet (or a specific page such as
/// "Security", "Details" or "Previous Versions") owned by `owner_hwnd`.
pub fn open_native_properties(
    path: &Path,
    page: Option<&str>,
    owner_hwnd: usize,
) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let wide_path = wide(path);
    let hwnd = windows::Win32::Foundation::HWND(owner_hwnd as *mut std::ffi::c_void);
    if let Some(page) = page.map(str::trim).filter(|value| !value.is_empty()) {
        let wide_page = wide_str(page);
        // SAFETY: UTF-16 buffers are NUL-terminated; SHObjectProperties is thread-safe.
        let opened = unsafe {
            SHObjectProperties(
                Some(hwnd),
                SHOP_FILEPATH,
                PCWSTR(wide_path.as_ptr()),
                PCWSTR(wide_page.as_ptr()),
            )
        };
        if opened.as_bool() {
            return Ok(());
        }
    }
    // Fallback: standard shell Properties dialog via ShellExecuteExW.
    let verb = wide_str("properties");
    // SAFETY: SHELLEXECUTEINFOW is zero-initialized with cbSize set; strings
    // outlive the synchronous call.
    unsafe {
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_INVOKEIDLIST,
            hwnd,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(wide_path.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        ShellExecuteExW(&mut info).map(|_| ()).map_err(|error| {
            KestrelError::internal(format!("Windows could not open Properties: {error}"))
                .with_location(path.display().to_string())
        })
    }
}

/// Reads Windows file attribute bit flags (1 readonly, 2 hidden, 4 system,
/// 0x20 archive).
pub fn get_windows_attributes(path: &Path) -> Result<u32, KestrelError> {
    let wide_path = wide(path);
    // SAFETY: NUL-terminated UTF-16 path; GetFileAttributesW is thread-safe.
    let attrs = unsafe { GetFileAttributesW(PCWSTR(wide_path.as_ptr())) };
    if attrs == INVALID_FILE_ATTRIBUTES {
        return Err(KestrelError::from_io(
            &std::io::Error::last_os_error(),
            Some(path),
        ));
    }
    Ok(attrs)
}

/// Sets Windows file attribute bit flags preserving the value supplied.
pub fn set_windows_attributes(path: &Path, flags: u32) -> Result<(), KestrelError> {
    let wide_path = wide(path);
    let value = if flags == 0 { 0x80 } else { flags };
    // SAFETY: NUL-terminated UTF-16 path; SetFileAttributesW is thread-safe.
    let result = unsafe {
        SetFileAttributesW(PCWSTR(wide_path.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(value))
    };
    if result.is_ok() {
        Ok(())
    } else {
        Err(KestrelError::from_io(
            &std::io::Error::last_os_error(),
            Some(path),
        ))
    }
}

/// Writes portable metadata into an NTFS alternate data stream. Returns
/// `Ok(false)` when the filesystem does not support ADS (exFAT/FAT/SMB).
pub fn write_portable_metadata(path: &Path, name: &str, value: &str) -> Result<bool, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let absolute = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = absolute.to_string_lossy();
    let stream_path = if let Some(rest) = text.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{rest}:{name}")
    } else {
        format!(r"\\?\{text}:{name}")
    };
    match OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&stream_path)
        .and_then(|mut file| file.write_all(value.as_bytes()))
    {
        Ok(()) => Ok(true),
        Err(_) => Ok(false),
    }
}

/// Reads portable metadata from an NTFS alternate data stream.
pub fn read_portable_metadata(path: &Path, name: &str) -> Result<Option<String>, KestrelError> {
    if !path.exists() {
        return Ok(None);
    }
    let absolute = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = absolute.to_string_lossy();
    let stream_path = if let Some(rest) = text.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{rest}:{name}")
    } else {
        format!(r"\\?\{text}:{name}")
    };
    let Ok(mut file) = OpenOptions::new().read(true).open(&stream_path) else {
        return Ok(None);
    };
    let mut value = String::new();
    match file.read_to_string(&mut value) {
        Ok(_) if !value.is_empty() => Ok(Some(value)),
        _ => Ok(None),
    }
}

/// Lists OS-provided new-file templates from the user's Templates folder and
/// the Windows ShellNew folder. Unreadable locations are skipped.
pub fn list_new_templates() -> Vec<NewTemplate> {
    let mut templates = Vec::new();
    let mut seen = HashSet::new();
    let mut dirs: Vec<(PathBuf, &'static str)> = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push((
            PathBuf::from(appdata).join("Microsoft\\Windows\\Templates"),
            "windows",
        ));
    }
    if let Some(windir) = std::env::var_os("WINDIR") {
        dirs.push((PathBuf::from(windir).join("ShellNew"), "windows"));
    }
    for (dir, source) in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut files: Vec<PathBuf> = entries
            .filter_map(|entry| entry.ok().map(|item| item.path()))
            .filter(|path| path.is_file())
            .filter(|path| {
                !path
                    .file_name()
                    .map(|name| name.to_string_lossy().starts_with('.'))
                    .unwrap_or(true)
            })
            .collect();
        files.sort();
        for path in files.into_iter().take(32) {
            let label = path
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default();
            if label.is_empty() || label.eq_ignore_ascii_case("Thumbs.db") || label.eq_ignore_ascii_case("desktop.ini") {
                continue;
            }
            let id = format!("{source}:{}", path.to_string_lossy());
            if !seen.insert(id.clone()) {
                continue;
            }
            let extension = path
                .extension()
                .map(|ext| ext.to_string_lossy().to_ascii_lowercase());
            templates.push(NewTemplate {
                id,
                label,
                extension,
                kind: "template".to_string(),
                source: source.to_string(),
                template_path: Some(path.to_string_lossy().to_string()),
            });
        }
    }
    templates
}

#[cfg(test)]
mod phase6_tests {
    use super::*;

    #[test]
    fn file_identity_is_stable_and_volume_scoped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity.txt");
        std::fs::write(&path, b"identity").unwrap();
        let first = file_identity(&path).unwrap();
        let second = file_identity(&path).unwrap();
        assert_eq!(first, second);
        assert!(first.key.starts_with("ntfs:"));
        assert_eq!(first.volume_id.len(), 8);
        assert_eq!(first.file_id.len(), 16);
    }

    #[test]
    fn windows_attributes_round_trip_readonly_and_hidden() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("attrs.txt");
        std::fs::write(&path, b"attrs").unwrap();
        let original = get_windows_attributes(&path).unwrap();
        set_windows_attributes(&path, original | 0x1 | 0x2).unwrap();
        let updated = get_windows_attributes(&path).unwrap();
        assert!(updated & 0x1 != 0);
        assert!(updated & 0x2 != 0);
        set_windows_attributes(&path, original & !0x1 & !0x2).unwrap();
        let restored = get_windows_attributes(&path).unwrap();
        assert_eq!(restored & 0x3, original & 0x3);
    }

    #[test]
    fn ntfs_alt_data_stream_portable_metadata_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("portable.txt");
        std::fs::write(&path, b"portable").unwrap();
        let written =
            write_portable_metadata(&path, "kestrel.tags", r#"{"tags":["Red"]}"#).unwrap();
        if written {
            let read = read_portable_metadata(&path, "kestrel.tags").unwrap();
            assert_eq!(read.as_deref(), Some(r#"{"tags":["Red"]}"#));
        } else {
            // Non-NTFS temp location (FAT/exFAT): the engine skips gracefully.
            assert!(read_portable_metadata(&path, "kestrel.tags")
                .unwrap()
                .is_none());
        }
    }

    #[test]
    fn open_with_lists_default_and_templates_discovery_is_safe() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        std::fs::write(&path, b"note").unwrap();
        let apps = open_with_apps(&path);
        assert_eq!(apps.first().map(|app| app.id.as_str()), Some("default"));
        assert!(apps.first().unwrap().is_default);
        let _templates = list_new_templates();
    }

    #[test]
    fn open_with_app_rejects_unregistered_command_templates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        std::fs::write(&path, b"note").unwrap();
        let error =
            open_with_app(&path, "cmd.exe /C echo injected").expect_err("must reject arbitrary id");
        assert_eq!(error.code, kestrel_core::ErrorCode::InvalidInput);
    }
}
