//! macOS Phase 6 adapters: file identity (`dev:ino`), template discovery,
//! application launching and `com.kestrel.*` extended attributes for portable
//! tag/comment metadata.

#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::pure::xattr_name;
use crate::util::{home_dir_or_current, macos_command};
use crate::{mac_impl, DesktopApp};
use kestrel_core::{FileIdentity, KestrelError, NewTemplate};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Returns the Unix device + inode identity for `path` (works the same way on
/// macOS APFS/HFS+ volumes as on Linux).
pub fn file_identity(path: &Path) -> Result<FileIdentity, KestrelError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::symlink_metadata(path)
            .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        let dev = meta.dev();
        let ino = meta.ino();
        Ok(FileIdentity {
            key: format!("unix:{dev}:{ino}"),
            volume_id: format!("{dev:08x}"),
            file_id: format!("{ino:016x}"),
        })
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Err(KestrelError::unsupported(
            "macOS file identity is only available on Unix hosts.",
        ))
    }
}

/// Lists template files from `~/Templates` (created by the user) so the New
/// menu can offer custom templates like the Linux XDG Templates folder.
pub fn list_new_templates() -> Vec<NewTemplate> {
    let dir = home_dir_or_current().join("Templates");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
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
    let mut seen = HashSet::new();
    let mut templates = Vec::new();
    for path in files.into_iter().take(32) {
        let label = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if label.is_empty() {
            continue;
        }
        let id = format!("macos:{}", path.display());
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
            source: "macos".to_string(),
            template_path: Some(path.to_string_lossy().to_string()),
        });
    }
    templates
}

/// Launches a parsed macOS application bundle with `path` via `open -a`.
pub fn launch_desktop_app(app: &DesktopApp, path: &Path) -> Result<(), KestrelError> {
    mac_impl::launch_app_with_path(app, path)
}

/// Launches an explicit executable (or `.app` bundle) with `path` as argument.
pub fn open_with_program(program: &Path, path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let meta =
        fs::metadata(program).map_err(|error| KestrelError::from_io(&error, Some(program)))?;
    if meta.is_dir() {
        if program
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
        {
            let open = macos_command("open", "/usr/bin/open");
            return Command::new(&open)
                .arg("-a")
                .arg(program)
                .arg(path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|error| KestrelError::from_io(&error, Some(program)));
        }
        return Err(KestrelError::invalid_input(
            "Choose an executable program or an .app bundle.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return Err(
                KestrelError::access_denied("The selected file is not executable.")
                    .with_location(program.display().to_string()),
            );
        }
    }
    Command::new(program)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(program)))
}

/// Writes a `com.kestrel.*` extended attribute. Returns `Ok(false)` when the
/// filesystem does not support xattrs instead of failing the tag write.
pub fn write_portable_metadata(path: &Path, name: &str, value: &str) -> Result<bool, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let attr = xattr_name(name);
        let c_path = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| KestrelError::invalid_input("The path contains a NUL byte."))?;
        let c_name = CString::new(attr.as_bytes())
            .map_err(|_| KestrelError::invalid_input("The attribute name contains a NUL byte."))?;
        #[cfg(target_os = "macos")]
        // SAFETY: all pointers are valid for the duration of the syscall.
        let result = unsafe {
            libc::setxattr(
                c_path.as_ptr(),
                c_name.as_ptr(),
                value.as_ptr() as *const libc::c_void,
                value.len(),
                0,
                0,
            )
        };
        #[cfg(target_os = "linux")]
        // SAFETY: all pointers are valid for the duration of the syscall.
        let result = unsafe {
            libc::setxattr(
                c_path.as_ptr(),
                c_name.as_ptr(),
                value.as_ptr() as *const libc::c_void,
                value.len(),
                0,
            )
        };
        if result == 0 {
            return Ok(true);
        }
        let error = std::io::Error::last_os_error();
        let raw = error.raw_os_error().unwrap_or(0);
        if raw == libc::ENOTSUP
            || raw == libc::EOPNOTSUPP
            || raw == libc::EPERM
            || raw == libc::EACCES
        {
            return Ok(false);
        }
        Err(KestrelError::from_io(&error, Some(path)))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (path, name, value);
        Ok(false)
    }
}

/// Reads a `com.kestrel.*` extended attribute when present.
pub fn read_portable_metadata(path: &Path, name: &str) -> Result<Option<String>, KestrelError> {
    if !path.exists() {
        return Ok(None);
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let attr = xattr_name(name);
        let c_path = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| KestrelError::invalid_input("The path contains a NUL byte."))?;
        let c_name = CString::new(attr.as_bytes())
            .map_err(|_| KestrelError::invalid_input("The attribute name contains a NUL byte."))?;
        #[cfg(target_os = "macos")]
        // SAFETY: querying size with a null buffer is the documented usage.
        let size = unsafe {
            libc::getxattr(
                c_path.as_ptr(),
                c_name.as_ptr(),
                std::ptr::null_mut(),
                0,
                0,
                0,
            )
        };
        #[cfg(target_os = "linux")]
        // SAFETY: querying size with a null buffer is the documented usage.
        let size =
            unsafe { libc::getxattr(c_path.as_ptr(), c_name.as_ptr(), std::ptr::null_mut(), 0) };
        if size <= 0 {
            return Ok(None);
        }
        let mut buffer = vec![0u8; size as usize];
        #[cfg(target_os = "macos")]
        // SAFETY: buffer is valid for `size` bytes.
        let read = unsafe {
            libc::getxattr(
                c_path.as_ptr(),
                c_name.as_ptr(),
                buffer.as_mut_ptr() as *mut libc::c_void,
                buffer.len(),
                0,
                0,
            )
        };
        #[cfg(target_os = "linux")]
        // SAFETY: buffer is valid for `size` bytes.
        let read = unsafe {
            libc::getxattr(
                c_path.as_ptr(),
                c_name.as_ptr(),
                buffer.as_mut_ptr() as *mut libc::c_void,
                buffer.len(),
            )
        };
        if read <= 0 {
            return Ok(None);
        }
        buffer.truncate(read as usize);
        let value = String::from_utf8_lossy(&buffer).to_string();
        Ok((!value.is_empty()).then_some(value))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (path, name);
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn file_identity_is_stable_for_same_inode() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("item.txt");
        fs::write(&path, "hello").unwrap();
        let first = file_identity(&path).unwrap();
        let second = file_identity(&path).unwrap();
        assert_eq!(first, second);
        assert!(first.key.starts_with("unix:"));
    }

    #[test]
    fn templates_listing_tolerates_missing_folder() {
        let templates = list_new_templates();
        assert!(templates.len() <= 32);
    }
}
