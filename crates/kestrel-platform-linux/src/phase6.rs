//! Linux Phase 6 platform adapters: file identity (dev+ino), XDG template
//! discovery, safe desktop-entry launching, executable launching and
//! `user.kestrel.*` extended attributes for portable metadata.

use crate::DesktopApp;
use kestrel_core::{FileIdentity, KestrelError, NewTemplate};
use std::collections::HashSet;
use std::ffi::CString;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// Returns the Unix device + inode identity for `path`.
pub fn file_identity(path: &Path) -> Result<FileIdentity, KestrelError> {
    let meta =
        fs::symlink_metadata(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    let dev = meta.dev();
    let ino = meta.ino();
    Ok(FileIdentity {
        key: format!("unix:{dev}:{ino}"),
        volume_id: format!("{dev:08x}"),
        file_id: format!("{ino:016x}"),
    })
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn xdg_templates_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("XDG_TEMPLATES_DIR").filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".config")));
    if let (Some(config_home), Some(home)) = (config_home, home_dir()) {
        if let Ok(text) = fs::read_to_string(config_home.join("user-dirs.dirs")) {
            for line in text.lines() {
                let trimmed = line.trim();
                let Some(rest) = trimmed.strip_prefix("XDG_TEMPLATES_DIR=") else {
                    continue;
                };
                let value = rest.trim().trim_matches('"');
                let expanded = if let Some(stripped) = value.strip_prefix("$HOME") {
                    format!("{}{}", home.display(), stripped)
                } else {
                    value.to_string()
                };
                if !expanded.is_empty() {
                    return Some(PathBuf::from(expanded));
                }
            }
        }
    }
    home_dir().map(|home| home.join("Templates"))
}

/// Lists template files from the XDG Templates directory.
pub fn list_new_templates() -> Vec<NewTemplate> {
    let Some(dir) = xdg_templates_dir() else {
        return Vec::new();
    };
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
        let id = format!("xdg:{}", path.display());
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
            source: "xdg".to_string(),
            template_path: Some(path.to_string_lossy().to_string()),
        });
    }
    templates
}

fn split_exec(exec: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in exec.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && quote != Some('\'') {
            escaped = true;
            continue;
        }
        if let Some(active) = quote {
            if ch == active {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

/// Launches a parsed desktop application entry with `path` safely: the Exec
/// line is tokenized directly (never via a shell), field codes are expanded
/// and shell/interpreter trampolines are rejected.
pub fn launch_desktop_app(app: &DesktopApp, path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let tokens = split_exec(&app.exec);
    let Some((program, rest)) = tokens.split_first() else {
        return Err(KestrelError::invalid_input(
            "The desktop entry has no executable command.",
        ));
    };
    let program_name = Path::new(program)
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(
        program_name.as_str(),
        "sh" | "bash" | "dash" | "zsh" | "fish" | "ksh" | "csh" | "tcsh"
    ) {
        return Err(KestrelError::unsupported(
            "Shell-based desktop entry commands are not launched for safety.",
        ));
    }
    let path_text = path.to_string_lossy().to_string();
    let mut args: Vec<String> = Vec::new();
    let mut inserted_path = false;
    let mut skip_next = false;
    for token in rest {
        if skip_next {
            skip_next = false;
            continue;
        }
        if token.starts_with('%') && token.len() == 2 {
            match token.as_str() {
                "%f" | "%u" | "%F" | "%U" => {
                    if !path_text.is_empty() {
                        args.push(path_text.clone());
                    }
                    inserted_path = true;
                }
                "%i" | "%c" | "%k" | "%d" | "%D" | "%n" | "%N" | "%v" | "%m" => {}
                _ => {}
            }
            continue;
        }
        if token.contains("%f")
            || token.contains("%u")
            || token.contains("%F")
            || token.contains("%U")
        {
            let replaced = token
                .replace("%f", &path_text)
                .replace("%u", &path_text)
                .replace("%F", &path_text)
                .replace("%U", &path_text);
            args.push(replaced);
            inserted_path = true;
        } else if token.contains("%i") || token.contains("%c") || token.contains("%k") {
            let replaced = token.replace("%i", "").replace("%c", "").replace("%k", "");
            if !replaced.is_empty() {
                args.push(replaced);
            }
        } else {
            args.push(token.clone());
        }
    }
    if !inserted_path {
        args.push(path_text);
    }
    std::process::Command::new(program)
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, Some(Path::new(program))).with_detail(
                "Could not launch the selected application. Check that it is installed.",
            )
        })
}

/// Launches an explicit executable file with the selected file path as its
/// argument. Refuses non-executable files and `.desktop` entries.
pub fn open_with_program(program: &Path, path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let meta =
        fs::metadata(program).map_err(|error| KestrelError::from_io(&error, Some(program)))?;
    if !meta.is_file() {
        return Err(
            KestrelError::not_found("The selected program was not found.")
                .with_location(program.display().to_string()),
        );
    }
    if program
        .extension()
        .map(|ext| ext.eq_ignore_ascii_case("desktop"))
        .unwrap_or(false)
    {
        return Err(KestrelError::invalid_input(
            "Choose an executable program, not a .desktop launcher.",
        ));
    }
    if meta.permissions().mode() & 0o111 == 0 {
        return Err(
            KestrelError::access_denied("The selected file is not executable.")
                .with_location(program.display().to_string()),
        );
    }
    std::process::Command::new(program)
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(program)))
}

/// Writes a `user.kestrel.*` extended attribute; returns `Ok(false)` when
/// the filesystem does not support xattrs (returns gracefully).
pub fn write_portable_metadata(path: &Path, name: &str, value: &str) -> Result<bool, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let attr = if name.starts_with("user.") {
        name.to_string()
    } else {
        format!("user.{name}")
    };
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| KestrelError::invalid_input("The path contains a NUL byte."))?;
    let c_name = CString::new(attr.as_bytes())
        .map_err(|_| KestrelError::invalid_input("The attribute name contains a NUL byte."))?;
    // SAFETY: both C strings are NUL-terminated; value pointer is valid for length.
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
    if raw == libc::ENOTSUP || raw == libc::EOPNOTSUPP || raw == libc::EPERM || raw == libc::EACCES
    {
        return Ok(false);
    }
    Err(KestrelError::from_io(&error, Some(path)))
}

/// Reads a `user.kestrel.*` extended attribute when present.
pub fn read_portable_metadata(path: &Path, name: &str) -> Result<Option<String>, KestrelError> {
    if !path.exists() {
        return Ok(None);
    }
    let attr = if name.starts_with("user.") {
        name.to_string()
    } else {
        format!("user.{name}")
    };
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| KestrelError::invalid_input("The path contains a NUL byte."))?;
    let c_name = CString::new(attr.as_bytes())
        .map_err(|_| KestrelError::invalid_input("The attribute name contains a NUL byte."))?;
    // SAFETY: querying size with a null buffer is the documented getxattr usage.
    let size = unsafe { libc::getxattr(c_path.as_ptr(), c_name.as_ptr(), std::ptr::null_mut(), 0) };
    if size <= 0 {
        return Ok(None);
    }
    let mut buffer = vec![0u8; size as usize];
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizes_exec_with_quotes_and_field_codes() {
        let tokens = split_exec("app --flag \"quoted arg\" %U");
        assert_eq!(tokens, vec!["app", "--flag", "quoted arg", "%U"]);
    }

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
    fn rejects_shell_desktop_entries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, "x").unwrap();
        let app = DesktopApp {
            desktop_id: "bad.desktop".to_string(),
            name: "Bad".to_string(),
            exec: "sh -c echo %f".to_string(),
        };
        let error = launch_desktop_app(&app, &file).unwrap_err();
        assert_eq!(error.code.as_str(), "PROVIDER_UNSUPPORTED");
    }
}
