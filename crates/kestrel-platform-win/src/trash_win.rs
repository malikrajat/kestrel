// Included from `win_impl.rs` on `cfg(windows)`. Windows Recycle Bin adapter
// (Phase 5, items 5.04/5.05/5.10/5.08).

use windows::Win32::Foundation::{CloseHandle, HLOCAL, LocalFree};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{
    GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows::Win32::Storage::FileSystem::GetLongPathNameW;
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::UI::Shell::{
    FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
    FileOperation, IFileOperation, IShellItem, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOCLOSEPROCESS,
    SHELLEXECUTEINFOW, SHELLEXECUTEINFOW_0, ShellExecuteExW,
};
use windows::core::PWSTR;

const RECYCLE_BIN_DIR: &str = "$Recycle.Bin";

/// Expands 8.3 short path components (e.g. `RAJATM~1`) to the long path stored
/// by the shell in Recycle Bin metadata, so path comparisons match.
fn long_path_text(path: &Path) -> String {
    let wide_path = wide(path);
    let fallback = path.to_string_lossy().to_string();
    // SAFETY: NUL-terminated UTF-16 path; buffers are sized from the API result.
    unsafe {
        let needed = GetLongPathNameW(PCWSTR(wide_path.as_ptr()), None);
        if needed == 0 {
            return fallback;
        }
        let mut buffer = vec![0u16; needed as usize + 1];
        let written = GetLongPathNameW(PCWSTR(wide_path.as_ptr()), Some(&mut buffer));
        if written == 0 {
            return fallback;
        }
        String::from_utf16_lossy(&buffer[..written as usize])
    }
}

fn filetime_to_unix_ms(ft: u64) -> i64 {
    // FILETIME counts 100 ns intervals since 1601-01-01 UTC.
    const EPOCH_DIFF_MS: i64 = 11_644_473_600_000;
    (ft / 10_000) as i64 - EPOCH_DIFF_MS
}

/// Returns the string SID of the current user (`S-1-5-21-...`).
fn current_user_sid() -> Option<String> {
    // SAFETY: token handle is closed before returning; buffers are sized using
    // the length returned by the first GetTokenInformation call.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
        let mut needed = 0u32;
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut needed);
        if needed == 0 {
            let _ = CloseHandle(token);
            return None;
        }
        let mut buffer = vec![0u8; needed as usize];
        let result = GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr() as *mut std::ffi::c_void),
            needed,
            &mut needed,
        );
        let _ = CloseHandle(token);
        result.ok()?;
        let user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let mut raw = PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut raw).ok()?;
        let text = raw.to_string().ok();
        if !raw.is_null() {
            let _ = LocalFree(Some(HLOCAL(raw.0 as *mut std::ffi::c_void)));
        }
        text
    }
}

fn drive_roots() -> Vec<String> {
    let mut roots = Vec::new();
    // SAFETY: no pointers; returns a bitmask of available drive letters.
    let mask = unsafe { GetLogicalDrives() };
    for index in 0..26u32 {
        if mask & (1 << index) == 0 {
            continue;
        }
        let letter = (b'A' + index as u8) as char;
        let root = format!("{letter}:\\");
        let wide_root = wide_str(&root);
        // SAFETY: NUL-terminated root path.
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) };
        // Fixed (3) and removable (2) drives plus RAM disks (6) have a Recycle Bin.
        if matches!(drive_type, 2 | 3 | 6) {
            roots.push(root);
        }
    }
    roots
}

fn recycle_bin_dirs() -> Vec<PathBuf> {
    let Some(sid) = current_user_sid() else {
        return Vec::new();
    };
    let mut dirs = Vec::new();
    for root in drive_roots() {
        let dir = Path::new(&root).join(RECYCLE_BIN_DIR).join(&sid);
        if dir.is_dir() {
            dirs.push(dir);
        }
    }
    dirs
}

fn parse_i_file(bytes: &[u8]) -> Result<(u64, i64, String), String> {
    if bytes.len() < 28 {
        return Err("Recycle Bin metadata is too short.".to_string());
    }
    let version = u64::from_le_bytes(bytes[0..8].try_into().unwrap_or([0; 8]));
    if version != 1 && version != 2 {
        return Err(format!("Unsupported Recycle Bin metadata version {version}."));
    }
    let original_size = u64::from_le_bytes(bytes[8..16].try_into().unwrap_or([0; 8]));
    let filetime = u64::from_le_bytes(bytes[16..24].try_into().unwrap_or([0; 8]));
    // Version 2 stores a u32 path length (in UTF-16 code units) at offset 24
    // followed by the original path; version 1 starts the UTF-16 path at 24.
    let (path_start, declared_units) = if version >= 2 {
        let length = u32::from_le_bytes(bytes[24..28].try_into().unwrap_or([0; 4])) as usize;
        (28usize, if length == 0 { None } else { Some(length) })
    } else {
        (24usize, None)
    };
    if bytes.len() < path_start {
        return Err("Recycle Bin metadata is missing its original path.".to_string());
    }
    let path_bytes = &bytes[path_start..];
    let available_units = path_bytes.len() / 2;
    let take_units = declared_units
        .map(|units| units.min(available_units))
        .unwrap_or(available_units);
    let mut units: Vec<u16> = path_bytes[..take_units * 2]
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    if let Some(end) = units.iter().position(|unit| *unit == 0) {
        units.truncate(end);
    }
    // Windows allows \\?\ prefixes in original paths; strip it for display and restore.
    let raw = String::from_utf16_lossy(&units);
    let path = raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string();
    if path.is_empty() {
        return Err("Recycle Bin metadata has no original path.".to_string());
    }
    Ok((original_size, filetime_to_unix_ms(filetime), path))
}

fn directory_size_limited(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![(root.to_path_buf(), 0u32)];
    while let Some((path, depth)) = stack.pop() {
        if depth > 48 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&path) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
                    total = total.saturating_add(meta.len());
                }
            } else if file_type.is_dir() {
                stack.push((entry.path(), depth + 1));
            } else if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn parse_entry(meta_path: &Path, data_path: &Path) -> TrashEntry {
    let id = meta_path.to_string_lossy().to_string();
    let fallback_name = data_path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".to_string());
    let bytes = match std::fs::read(meta_path) {
        Ok(bytes) => bytes,
        Err(error) => {
            let mut entry =
                TrashEntry::corrupt(id, fallback_name, format!("Metadata is unreadable: {error}"));
            entry.meta_path = Some(meta_path.to_path_buf());
            if std::fs::symlink_metadata(data_path).is_ok() {
                entry.data_path = Some(data_path.to_path_buf());
            }
            return entry;
        }
    };
    let (size, deleted_ms, original_path) = match parse_i_file(&bytes) {
        Ok(parsed) => parsed,
        Err(message) => {
            let mut entry = TrashEntry::corrupt(id, fallback_name, message);
            entry.meta_path = Some(meta_path.to_path_buf());
            if std::fs::symlink_metadata(data_path).is_ok() {
                entry.data_path = Some(data_path.to_path_buf());
            }
            return entry;
        }
    };
    let name = Path::new(&original_path)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| fallback_name.clone());
    match std::fs::symlink_metadata(data_path) {
        Ok(meta) => {
            let is_dir = meta.is_dir() && !meta.file_type().is_symlink();
            let final_size = if is_dir && size == 0 {
                directory_size_limited(data_path)
            } else {
                size
            };
            TrashEntry {
                id,
                name,
                kind: if is_dir { "folder" } else { "file" }.to_string(),
                original_path,
                deleted_ms,
                size: final_size,
                error: None,
                data_path: Some(data_path.to_path_buf()),
                meta_path: Some(meta_path.to_path_buf()),
            }
        }
        Err(error) => TrashEntry {
            id,
            name,
            kind: "file".to_string(),
            original_path,
            deleted_ms,
            size,
            error: Some(format!("Recycle Bin data is unavailable: {error}")),
            data_path: Some(data_path.to_path_buf()),
            meta_path: Some(meta_path.to_path_buf()),
        },
    }
}

/// Lists Recycle Bin entries belonging to the current user across all fixed
/// and removable drives. Corrupt/inaccessible entries are reported, not hidden.
pub fn list_trash() -> Result<Vec<TrashEntry>, KestrelError> {
    let mut entries = Vec::new();
    for bin_dir in recycle_bin_dirs() {
        let Ok(read_dir) = std::fs::read_dir(&bin_dir) else {
            continue;
        };
        for item in read_dir.flatten() {
            let meta_path = item.path();
            let file_name = item.file_name().to_string_lossy().to_string();
            let Some(rest) = file_name.strip_prefix("$I") else {
                continue;
            };
            let data_path = bin_dir.join(format!("$R{rest}"));
            entries.push(parse_entry(&meta_path, &data_path));
        }
    }
    entries.sort_by(|a, b| b.deleted_ms.cmp(&a.deleted_ms).then_with(|| a.id.cmp(&b.id)));
    Ok(entries)
}

/// Moves a batch of local paths to the Recycle Bin through `IFileOperation`
/// with undo enabled. The shell's own progress/confirmation UI is suppressed;
/// Kestrel shows its own UI. `FOFX_RECYCLEONDELETE` guarantees items are not
/// silently permanently deleted when they cannot be recycled.
pub fn trash_paths(paths: &[PathBuf]) -> Result<Vec<TrashEntry>, KestrelError> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let _com = ComGuard::new()?;
    for path in paths {
        if std::fs::symlink_metadata(path).is_err() {
            return Err(KestrelError::not_found("The item could not be found.")
                .with_location(path.display().to_string()));
        }
    }
    // Resolve 8.3 short path components before the items disappear from their
    // original location; Recycle Bin metadata stores the long path.
    let wanted: std::collections::HashSet<String> = paths
        .iter()
        .map(|path| long_path_text(path).to_lowercase())
        .collect();
    // SAFETY: COM is initialized on this thread via ComGuard; the operation
    // object and shell items are valid COM interfaces for the duration.
    unsafe {
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(|error| {
                KestrelError::internal("Could not create the Windows file operation.")
                    .with_detail(error.to_string())
            })?;
        let flags = FOF_ALLOWUNDO
            | FOF_NOCONFIRMATION
            | FOF_NOERRORUI
            | FOF_SILENT
            | FOFX_RECYCLEONDELETE;
        operation.SetOperationFlags(flags).map_err(|error| {
            KestrelError::internal("Could not configure the Recycle Bin operation.")
                .with_detail(error.to_string())
        })?;
        for path in paths {
            let wide_path = wide(path);
            let item: IShellItem =
                SHCreateItemFromParsingName(PCWSTR(wide_path.as_ptr()), None).map_err(
                    |error| {
                        KestrelError::from_io(
                            &std::io::Error::from_raw_os_error(error.code().0),
                            Some(path),
                        )
                    },
                )?;
            operation
                .DeleteItem(&item, None::<&windows::Win32::UI::Shell::IFileOperationProgressSink>)
                .map_err(|error| {
                    KestrelError::internal("Could not queue the item for deletion.")
                        .with_detail(error.to_string())
                        .with_location(path.display().to_string())
                })?;
        }
        operation.PerformOperations().map_err(|error| {
            KestrelError::access_denied(
                "Windows could not move the item to the Recycle Bin. It may be too large, on a network or removable drive, or protected.",
            )
            .with_detail(error.to_string())
        })?;
        let aborted = operation
            .GetAnyOperationsAborted()
            .map(|flag| flag.as_bool())
            .unwrap_or(false);
        if aborted {
            return Err(KestrelError::cancelled());
        }
    }
    // Return the freshly listed entries whose original path matches the
    // requested paths (most recent first). Some paths may not appear if the
    // shell recycled them under a different drive/SID; that is not an error.
    let listed = list_trash().unwrap_or_default();
    let matched: Vec<TrashEntry> = listed
        .into_iter()
        .filter(|entry| wanted.contains(&entry.original_path.to_lowercase()))
        .collect();
    Ok(matched)
}

/// Moves a single path to the Recycle Bin and returns its entry.
pub fn trash_single_path(path: &Path) -> Result<TrashEntry, KestrelError> {
    let lowered = long_path_text(path).to_lowercase();
    let entries = trash_paths(std::slice::from_ref(&path.to_path_buf()))?;
    if let Some(entry) = entries.into_iter().next() {
        return Ok(entry);
    }
    if let Some(entry) = list_trash()?
        .into_iter()
        .find(|entry| entry.original_path.to_lowercase() == lowered)
    {
        return Ok(entry);
    }
    Err(KestrelError::internal(
        "The item was recycled, but its Recycle Bin entry could not be read.",
    ))
}

/// Removes the `$I` metadata file after an item was restored or permanently
/// deleted. Clears the read-only attribute first when necessary.
pub fn trash_remove_metadata(entry: &TrashEntry) -> Result<(), KestrelError> {
    let Some(meta_path) = &entry.meta_path else {
        return Ok(());
    };
    match std::fs::remove_file(meta_path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            clear_readonly(meta_path);
            match std::fs::remove_file(meta_path) {
                Ok(()) => Ok(()),
                Err(retry) if retry.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(retry) => Err(KestrelError::from_io(&retry, Some(meta_path))),
            }
        }
        Err(error) => Err(KestrelError::from_io(&error, Some(meta_path))),
    }
}

fn clear_readonly(path: &Path) {
    let wide_path = wide(path);
    // SAFETY: NUL-terminated UTF-16 path; Get/SetFileAttributesW are thread-safe.
    unsafe {
        let attrs = GetFileAttributesW(PCWSTR(wide_path.as_ptr()));
        if attrs == INVALID_FILE_ATTRIBUTES {
            return;
        }
        if attrs & FILE_ATTRIBUTE_READONLY.0 != 0 {
            let _ = SetFileAttributesW(
                PCWSTR(wide_path.as_ptr()),
                FILE_FLAGS_AND_ATTRIBUTES(attrs & !FILE_ATTRIBUTE_READONLY.0),
            );
        }
    }
}

/// Launches the helper executable with a validated job spec through UAC
/// (`runas`). Returns immediately; progress/results are exchanged via files
/// owned exclusively by the helper job.
pub fn launch_elevated_helper(exe: &Path, spec_path: &Path) -> Result<(), KestrelError> {
    let _com = ComGuard::new()?;
    let wide_exe = wide(exe);
    let verb = wide_str("runas");
    let params = format!("--elevated-helper \"{}\"", spec_path.display());
    let wide_params: Vec<u16> = params.encode_utf16().chain(std::iter::once(0)).collect();
    let info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI,
        hwnd: HWND::default(),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wide_exe.as_ptr()),
        lpParameters: PCWSTR(wide_params.as_ptr()),
        lpDirectory: PCWSTR::null(),
        nShow: 0,
        hInstApp: windows::Win32::Foundation::HINSTANCE::default(),
        lpIDList: std::ptr::null_mut(),
        lpClass: PCWSTR::null(),
        hkeyClass: windows::Win32::System::Registry::HKEY::default(),
        dwHotKey: 0,
        Anonymous: SHELLEXECUTEINFOW_0 {
            hIcon: HANDLE::default(),
        },
        hProcess: HANDLE::default(),
    };
    let mut info = info;
    // SAFETY: `info` is fully initialized with valid NUL-terminated strings.
    unsafe {
        ShellExecuteExW(&mut info).map_err(|error| {
            KestrelError::access_denied("Administrator privileges were not granted.")
                .with_detail(error.to_string())
        })?;
        if !info.hProcess.is_invalid() {
            let _ = CloseHandle(info.hProcess);
        }
    }
    Ok(())
}

/// Best-effort Windows toast notification (item 5.08).
pub fn send_os_notification(title: &str, body: &str) -> bool {
    // Try the registered app id first, then fall back to the PowerShell app id
    // so unpackaged/dev builds still show a toast.
    if tauri_winrt_notification::Toast::new("app.kestrel.desktop")
        .title(title)
        .text1(body)
        .show()
        .is_ok()
    {
        return true;
    }
    tauri_winrt_notification::Toast::new(tauri_winrt_notification::Toast::POWERSHELL_APP_ID)
        .title(title)
        .text1(body)
        .show()
        .is_ok()
}

#[cfg(test)]
mod trash_tests {
    use super::*;

    #[test]
    fn parses_version_1_and_2_recycle_metadata() {
        let original = r"C:\Users\Rajat\Documents\café.txt";
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&2u64.to_le_bytes());
        bytes.extend_from_slice(&1234u64.to_le_bytes());
        bytes.extend_from_slice(
            &((1_765_400_000_000i64 + 11_644_473_600_000) as u64 * 10_000).to_le_bytes(),
        );
        let units: Vec<u16> = original.encode_utf16().collect();
        bytes.extend_from_slice(&((units.len() + 1) as u32).to_le_bytes());
        for unit in &units {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes.extend_from_slice(&0u16.to_le_bytes());
        let (size, deleted_ms, path) = parse_i_file(&bytes).unwrap();
        assert_eq!(size, 1234);
        assert_eq!(deleted_ms, 1_765_400_000_000);
        assert_eq!(path, original);

        // Version 1: path starts immediately at offset 24.
        let mut v1 = Vec::new();
        v1.extend_from_slice(&1u64.to_le_bytes());
        v1.extend_from_slice(&10u64.to_le_bytes());
        v1.extend_from_slice(&0u64.to_le_bytes());
        for unit in r"C:\Temp\old.txt".encode_utf16() {
            v1.extend_from_slice(&unit.to_le_bytes());
        }
        v1.extend_from_slice(&0u16.to_le_bytes());
        let (size, _, path) = parse_i_file(&v1).unwrap();
        assert_eq!(size, 10);
        assert_eq!(path, r"C:\Temp\old.txt");

        // A \\?\ prefix is stripped for display/restore.
        let mut prefixed = Vec::new();
        prefixed.extend_from_slice(&1u64.to_le_bytes());
        prefixed.extend_from_slice(&0u64.to_le_bytes());
        prefixed.extend_from_slice(&0u64.to_le_bytes());
        for unit in r"\\?\C:\very\long\file.bin".encode_utf16() {
            prefixed.extend_from_slice(&unit.to_le_bytes());
        }
        prefixed.extend_from_slice(&0u16.to_le_bytes());
        let (_, _, path) = parse_i_file(&prefixed).unwrap();
        assert_eq!(path, r"C:\very\long\file.bin");

        assert!(parse_i_file(&[0u8; 10]).is_err());

        let mut bytes = Vec::new();
        bytes.extend_from_slice(&1u64.to_le_bytes());
        bytes.extend_from_slice(&0u64.to_le_bytes());
        bytes.extend_from_slice(&0u64.to_le_bytes());
        for unit in r"C:\Temp\a.txt".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let (_, deleted_ms, path) = parse_i_file(&bytes).unwrap();
        assert_eq!(path, r"C:\Temp\a.txt");
        assert_eq!(deleted_ms, -11_644_473_600_000);
    }

    #[test]
    fn current_user_sid_is_available_on_windows() {
        let sid = current_user_sid();
        assert!(sid.is_some(), "current user SID should resolve on Windows");
        assert!(sid.unwrap().starts_with("S-1-"));
    }
}
