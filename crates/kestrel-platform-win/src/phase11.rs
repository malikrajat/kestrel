//! Windows shortcut/alias engine (Phase 11, item 11.05/11.06).
//!
//! Real `.lnk` files are created and resolved with `IShellLinkW` +
//! `IPersistFile`; URL shortcuts use the standard `.url` format. `.desktop`
//! files are parsed only as `Type=Link` data (never Exec) so Windows users can
//! inspect Linux links extracted from archives.

use crate::imp::{wide, ComGuard};
use kestrel_core::links::{
    default_link_filename, file_url_to_path, format_desktop_link, format_url_shortcut,
    is_allowed_link_url, next_available_path, parse_desktop_link, parse_url_shortcut,
    path_to_file_url, sanitize_link_name, split_name_extension, CreateLinkRequest, LinkItem,
    LinkKind,
};
use kestrel_core::{ErrorCode, KestrelError};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use windows::core::Interface;

fn not_found(path: &Path) -> KestrelError {
    KestrelError::not_found("The shortcut or its target could not be found.")
        .with_location(path.display().to_string())
}

fn name_for(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

enum RawTarget {
    Path(PathBuf),
    Url(String),
}

struct RawLink {
    kind: LinkKind,
    target: Option<RawTarget>,
    detail: Option<String>,
}

fn read_lnk_target(path: &Path) -> Result<Option<PathBuf>, KestrelError> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM};
    use windows::Win32::UI::Shell::IShellLinkW;
    let _com = ComGuard::new()?;
    let clsid = windows::core::GUID::from_u128(0x0002_1401_0000_0000_c000_0000_0000_0046);
    // SAFETY: standard ShellLink COM class; COM initialized by ComGuard.
    unsafe {
        let link: IShellLinkW =
            CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER).map_err(|error| {
                KestrelError::internal("The Windows Shell Link component is unavailable.")
                    .with_detail(error.to_string())
            })?;
        let persist: IPersistFile = link.cast().map_err(|error| {
            KestrelError::internal("Could not access the Windows Shell Link interface.")
                .with_detail(error.to_string())
        })?;
        let wide_path = wide(path);
        persist
            .Load(PCWSTR(wide_path.as_ptr()), STGM(0))
            .map_err(|error| {
                KestrelError::new(
                    ErrorCode::ArchiveCorrupt,
                    "The shortcut file could not be read.",
                )
                .with_detail(error.to_string())
                .with_location(path.display().to_string())
            })?;
        let mut buffer = [0u16; 32768];
        // SLGP_RAWPATH: keep the stored long path instead of an 8.3 short path.
        link.GetPath(&mut buffer, std::ptr::null_mut(), 4).ok();
        let len = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
        if len == 0 {
            // Some URL shortcuts stored as .lnk carry the URL through the
            // arguments or Ms-P2P; treat an empty path as a broken target.
            return Ok(None);
        }
        Ok(Some(PathBuf::from(String::from_utf16_lossy(
            &buffer[..len],
        ))))
    }
}

fn write_lnk(target: &Path, link_path: &Path) -> Result<(), KestrelError> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::IShellLinkW;
    let _com = ComGuard::new()?;
    let clsid = windows::core::GUID::from_u128(0x0002_1401_0000_0000_c000_0000_0000_0046);
    // SAFETY: standard ShellLink COM class; all pointers are valid UTF-16 buffers.
    unsafe {
        let link: IShellLinkW =
            CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER).map_err(|error| {
                KestrelError::internal("The Windows Shell Link component is unavailable.")
                    .with_detail(error.to_string())
            })?;
        let wide_target = wide(target);
        link.SetPath(PCWSTR(wide_target.as_ptr()))
            .map_err(|error| {
                KestrelError::internal("Could not set the shortcut target.")
                    .with_detail(error.to_string())
            })?;
        if let Some(parent) = target.parent() {
            let wide_dir = wide(parent);
            let _ = link.SetWorkingDirectory(PCWSTR(wide_dir.as_ptr()));
        }
        let description: Vec<u16> = "Kestrel shortcut".encode_utf16().chain(Some(0)).collect();
        let _ = link.SetDescription(PCWSTR(description.as_ptr()));
        let persist: IPersistFile = link.cast().map_err(|error| {
            KestrelError::internal("Could not access the Windows Shell Link interface.")
                .with_detail(error.to_string())
        })?;
        let wide_link = wide(link_path);
        persist
            .Save(PCWSTR(wide_link.as_ptr()), true)
            .map_err(|error| {
                KestrelError::internal("Could not save the shortcut file.")
                    .with_detail(error.to_string())
                    .with_location(link_path.display().to_string())
            })?;
    }
    Ok(())
}

fn read_raw_link(path: &Path) -> Result<Option<RawLink>, KestrelError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(_) => return Ok(None),
    };
    if meta.file_type().is_symlink() {
        return Ok(Some(RawLink {
            kind: LinkKind::Symlink,
            target: fs::read_link(path).ok().map(RawTarget::Path),
            detail: None,
        }));
    }
    if !meta.is_file() {
        return Ok(None);
    }
    let lower = name_for(path).to_ascii_lowercase();
    if lower.ends_with(".lnk") {
        match read_lnk_target(path) {
            Ok(target) => {
                let detail = if target.is_none() {
                    Some("The shortcut has no readable target.".to_string())
                } else {
                    None
                };
                Ok(Some(RawLink {
                    kind: LinkKind::Lnk,
                    target: target.map(RawTarget::Path),
                    detail,
                }))
            }
            Err(error) => Ok(Some(RawLink {
                kind: LinkKind::Lnk,
                target: None,
                detail: Some(error.message),
            })),
        }
    } else if lower.ends_with(".url") {
        let target = fs::read_to_string(path)
            .ok()
            .and_then(|text| parse_url_shortcut(&text))
            .and_then(|entry| {
                if entry.url.starts_with("file://") {
                    file_url_to_path(&entry.url).map(RawTarget::Path)
                } else {
                    Some(RawTarget::Url(entry.url))
                }
            });
        Ok(Some(RawLink {
            kind: LinkKind::InternetShortcut,
            detail: if target.is_none() {
                Some("The internet shortcut has no readable URL.".to_string())
            } else {
                None
            },
            target,
        }))
    } else if lower.ends_with(".desktop") {
        let text = fs::read_to_string(path).unwrap_or_default();
        if let Some(entry) = parse_desktop_link(&text) {
            let target = if entry.url.starts_with("file://") {
                file_url_to_path(&entry.url).map(RawTarget::Path)
            } else if is_allowed_link_url(&entry.url) {
                Some(RawTarget::Url(entry.url))
            } else {
                None
            };
            Ok(Some(RawLink {
                kind: LinkKind::DesktopLink,
                detail: if target.is_none() {
                    Some("The desktop link points to an unsupported URL.".to_string())
                } else {
                    None
                },
                target,
            }))
        } else {
            Ok(None)
        }
    } else {
        Ok(None)
    }
}

fn resolve_chain(path: &Path, depth: u32, visited: &mut HashSet<PathBuf>) -> LinkItem {
    let name = name_for(path);
    let mut item = LinkItem {
        path: path.to_string_lossy().to_string(),
        name,
        kind: LinkKind::Lnk,
        target: None,
        target_kind: "missing".to_string(),
        target_display: "Missing target".to_string(),
        broken: true,
        loop_detected: false,
        editable: true,
        detail: None,
    };
    if depth > 16 || !visited.insert(path.to_path_buf()) {
        item.loop_detected = true;
        item.detail = Some("The shortcut points to itself or forms a loop.".to_string());
        return item;
    }
    let raw = match read_raw_link(path) {
        Ok(Some(raw)) => raw,
        Ok(None) => {
            item.broken = false;
            item.target_kind = "unknown".to_string();
            item.target_display = "Not a shortcut".to_string();
            item.editable = false;
            return item;
        }
        Err(error) => {
            item.detail = Some(error.message);
            return item;
        }
    };
    item.kind = raw.kind;
    if let Some(detail) = raw.detail {
        item.detail = Some(detail);
    }
    let Some(target) = raw.target else {
        return item;
    };
    match target {
        RawTarget::Url(url) => {
            item.target_display = url.clone();
            item.target = Some(url);
            item.target_kind = "url".to_string();
            item.broken = false;
        }
        RawTarget::Path(target_path) => {
            let absolute = if target_path.is_absolute() {
                target_path.clone()
            } else {
                path.parent()
                    .map(|parent| parent.join(&target_path))
                    .unwrap_or(target_path.clone())
            };
            let absolute_display = absolute.to_string_lossy().to_string();
            let resolved_path = match fs::symlink_metadata(&absolute) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    let mut resolved = resolve_chain(&absolute, depth + 1, visited);
                    resolved.path = item.path.clone();
                    resolved.name = item.name.clone();
                    resolved.kind = item.kind;
                    return resolved;
                }
                Ok(_) => {
                    let lower = name_for(&absolute).to_ascii_lowercase();
                    let is_link_file = lower.ends_with(".lnk")
                        || lower.ends_with(".url")
                        || (lower.ends_with(".desktop")
                            && fs::read_to_string(&absolute)
                                .ok()
                                .and_then(|text| parse_desktop_link(&text))
                                .is_some());
                    if is_link_file {
                        let mut resolved = resolve_chain(&absolute, depth + 1, visited);
                        resolved.path = item.path.clone();
                        resolved.name = item.name.clone();
                        resolved.kind = item.kind;
                        return resolved;
                    }
                    absolute.clone()
                }
                Err(_) => {
                    item.target = Some(absolute_display.clone());
                    item.target_display = absolute_display;
                    item.target_kind = "missing".to_string();
                    item.broken = true;
                    return item;
                }
            };
            let target_kind = match fs::metadata(&resolved_path) {
                Ok(meta) if meta.is_dir() => "folder",
                Ok(_) => "file",
                Err(_) => "missing",
            };
            if target_kind == "missing" {
                item.target = Some(absolute_display.clone());
                item.target_display = absolute_display;
                item.target_kind = "missing".to_string();
                item.broken = true;
                return item;
            }
            item.target = Some(absolute_display.clone());
            item.target_display = absolute_display;
            item.target_kind = target_kind.to_string();
            item.broken = false;
        }
    }
    item
}

pub fn resolve_link(path: &Path) -> Result<LinkItem, KestrelError> {
    if !path.exists() && fs::symlink_metadata(path).is_err() {
        return Err(not_found(path));
    }
    let mut visited = HashSet::new();
    Ok(resolve_chain(path, 0, &mut visited))
}

pub fn inspect_link(path: &Path) -> Option<LinkItem> {
    read_raw_link(path).ok()??;
    let mut visited = HashSet::new();
    Some(resolve_chain(path, 0, &mut visited))
}

fn validate_target(target: &str) -> Result<(Option<PathBuf>, Option<String>), KestrelError> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input("Choose a shortcut target."));
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        if !is_allowed_link_url(trimmed) {
            return Err(KestrelError::invalid_input(
                "The URL is not a valid http(s) address.",
            ));
        }
        return Ok((None, Some(trimmed.to_string())));
    }
    if trimmed.contains("://") {
        return Err(KestrelError::invalid_input(
            "Only file paths and http(s) URLs are supported as shortcut targets.",
        ));
    }
    let path = PathBuf::from(trimmed);
    let meta = fs::metadata(&path).map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
    if !meta.is_dir() && !meta.is_file() {
        return Err(KestrelError::invalid_input(
            "The shortcut target must be a file or folder.",
        ));
    }
    Ok((Some(path), None))
}

pub fn create_link(request: &CreateLinkRequest) -> Result<LinkItem, KestrelError> {
    let directory = Path::new(request.directory.trim());
    let dir_meta =
        fs::metadata(directory).map_err(|error| KestrelError::from_io(&error, Some(directory)))?;
    if !dir_meta.is_dir() {
        return Err(KestrelError::new(
            ErrorCode::NotADirectory,
            "The destination is not a folder.",
        )
        .with_location(directory.display().to_string()));
    }
    let mode = request.mode.as_deref().unwrap_or("default");
    if mode == "symlink" {
        return Err(KestrelError::unsupported(
            "Symbolic link creation is only offered on Linux; use the Windows shortcut option.",
        ));
    }
    let (target_path, target_url) = validate_target(&request.target)?;
    if let Some(url) = target_url {
        if mode == "desktop" {
            let name_source = request
                .name
                .clone()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| {
                    url.trim_start_matches("https://")
                        .trim_start_matches("http://")
                        .split(['/', ':', '?', '#'])
                        .next()
                        .unwrap_or("Link")
                        .to_string()
                });
            let explicit = sanitize_link_name(&name_source)
                .ok_or_else(|| KestrelError::invalid_input("The shortcut name is not valid."))?;
            let file_name = if explicit.to_ascii_lowercase().ends_with(".desktop") {
                explicit
            } else {
                format!("{explicit}.desktop")
            };
            let path = next_available_path(directory, &file_name);
            let text = format_desktop_link(&name_source, &url, None);
            fs::write(&path, text).map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
            return resolve_link(&path);
        }
        let explicit = request
            .name
            .as_deref()
            .and_then(sanitize_link_name)
            .map(|name| {
                if name.to_ascii_lowercase().ends_with(".url") {
                    name
                } else {
                    format!("{name}.url")
                }
            });
        let file_name = explicit.unwrap_or_else(|| {
            let host = url
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .split(['/', ':', '?', '#'])
                .next()
                .unwrap_or("Link");
            format!("{host}.url")
        });
        let path = next_available_path(directory, &file_name);
        let text = format_url_shortcut(&url);
        fs::write(&path, text).map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
        return resolve_link(&path);
    }
    let target = target_path.expect("file target");
    let absolute_target = if target.is_absolute() {
        target.clone()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(&target))
            .unwrap_or(target.clone())
    };
    let source_name = name_for(&target);
    let explicit = request.name.as_deref().and_then(sanitize_link_name);
    let file_name = if let Some(name) = explicit {
        if name.to_ascii_lowercase().ends_with(".lnk") {
            name
        } else {
            format!("{name}.lnk")
        }
    } else {
        default_link_filename(&source_name, true, "default")
    };
    let link_path = next_available_path(directory, &file_name);
    write_lnk(&absolute_target, &link_path)?;
    resolve_link(&link_path)
}

pub fn update_link_target(link_path: &Path, target: &str) -> Result<LinkItem, KestrelError> {
    let info = resolve_link(link_path)?;
    let (target_path, target_url) = validate_target(target)?;
    match info.kind {
        LinkKind::Lnk => {
            let Some(path) = target_path else {
                return Err(KestrelError::invalid_input(
                    "Windows .lnk shortcuts must target a file or folder.",
                ));
            };
            let absolute = if path.is_absolute() {
                path
            } else {
                std::env::current_dir()
                    .map(|cwd| cwd.join(&path))
                    .unwrap_or(path)
            };
            write_lnk(&absolute, link_path)?;
        }
        LinkKind::InternetShortcut => {
            let url = target_url
                .or_else(|| target_path.map(|path| path_to_file_url(&path)))
                .ok_or_else(|| KestrelError::invalid_input("The shortcut target is empty."))?;
            let text = format_url_shortcut(&url);
            rewrite_file(link_path, text.as_bytes())?;
        }
        LinkKind::DesktopLink => {
            let existing_name = fs::read_to_string(link_path)
                .ok()
                .and_then(|text| parse_desktop_link(&text))
                .and_then(|entry| entry.name)
                .unwrap_or_else(|| split_name_extension(&name_for(link_path)).0.to_string());
            let url = target_url
                .or_else(|| target_path.map(|path| path_to_file_url(&path)))
                .ok_or_else(|| KestrelError::invalid_input("The shortcut target is empty."))?;
            let text = format_desktop_link(&existing_name, &url, None);
            rewrite_file(link_path, text.as_bytes())?;
        }
        LinkKind::Symlink => {
            return Err(KestrelError::unsupported(
                "Symbolic links cannot be edited as Windows shortcuts.",
            ));
        }
    }
    resolve_link(link_path)
}

fn rewrite_file(path: &Path, bytes: &[u8]) -> Result<(), KestrelError> {
    let temp = path.with_extension("kestrel-link-tmp");
    fs::write(&temp, bytes).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
    if fs::remove_file(path).is_err() {
        let _ = fs::remove_file(&temp);
    }
    fs::rename(&temp, path).map_err(|error| {
        let _ = fs::remove_file(&temp);
        KestrelError::from_io(&error, Some(path))
    })
}
