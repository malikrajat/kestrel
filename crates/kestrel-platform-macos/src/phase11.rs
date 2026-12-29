//! macOS shortcut/alias engine (Phase 11, item 11.05/11.06).
//!
//! Uses native symbolic links (shown as aliases by Finder, with broken/loop
//! detection) for file/folder aliases and Finder-compatible `.webloc` property
//! lists for HTTP(S) links. Existing `.url`, `.desktop` (`Type=Link`) and `.lnk`
//! files are recognized for cross-platform compatibility.

use crate::pure::{format_webloc, parse_webloc};
use kestrel_core::links::{
    file_url_to_path, format_desktop_link, format_url_shortcut, is_allowed_link_url,
    next_available_path, parse_desktop_link, parse_url_shortcut, path_to_file_url,
    sanitize_link_name, split_name_extension, CreateLinkRequest, LinkItem, LinkKind,
};
use kestrel_core::{ErrorCode, KestrelError};
use std::collections::HashSet;
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

fn not_found(path: &Path) -> KestrelError {
    KestrelError::not_found("The link or its target could not be found.")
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

fn target_from_url(url: &str) -> Option<RawTarget> {
    if url.starts_with("file://") {
        file_url_to_path(url).map(RawTarget::Path)
    } else if is_allowed_link_url(url) {
        Some(RawTarget::Url(url.to_string()))
    } else {
        None
    }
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
    if lower.ends_with(".webloc") {
        let target = fs::read_to_string(path)
            .ok()
            .and_then(|text| parse_webloc(&text))
            .and_then(|url| target_from_url(&url));
        return Ok(Some(RawLink {
            kind: LinkKind::InternetShortcut,
            detail: target
                .is_none()
                .then(|| "The web location has no readable URL.".to_string()),
            target,
        }));
    }
    if lower.ends_with(".url") {
        let target = fs::read_to_string(path)
            .ok()
            .and_then(|text| parse_url_shortcut(&text))
            .and_then(|entry| target_from_url(&entry.url));
        return Ok(Some(RawLink {
            kind: LinkKind::InternetShortcut,
            detail: target
                .is_none()
                .then(|| "The internet shortcut has no readable URL.".to_string()),
            target,
        }));
    }
    if lower.ends_with(".desktop") {
        let text = fs::read_to_string(path).unwrap_or_default();
        let Some(entry) = parse_desktop_link(&text) else {
            return Ok(None);
        };
        let target = target_from_url(&entry.url);
        return Ok(Some(RawLink {
            kind: LinkKind::DesktopLink,
            detail: target
                .is_none()
                .then(|| "The desktop link points to an unsupported URL.".to_string()),
            target,
        }));
    }
    if lower.ends_with(".lnk") {
        return Ok(Some(RawLink {
            kind: LinkKind::Lnk,
            target: None,
            detail: Some("Windows .lnk shortcuts require Windows to resolve.".to_string()),
        }));
    }
    Ok(None)
}

fn absolute_from(parent: Option<&Path>, target: PathBuf) -> PathBuf {
    if target.is_absolute() {
        target
    } else if let Some(parent) = parent {
        parent.join(target)
    } else {
        target
    }
}

fn is_link_path(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    if !meta.is_file() {
        return false;
    }
    let lower = name_for(path).to_ascii_lowercase();
    if lower.ends_with(".webloc") || lower.ends_with(".url") || lower.ends_with(".lnk") {
        return true;
    }
    if lower.ends_with(".desktop") {
        return fs::read_to_string(path)
            .ok()
            .and_then(|text| parse_desktop_link(&text))
            .is_some();
    }
    false
}

fn resolve_chain(path: &Path, depth: u32, visited: &mut HashSet<PathBuf>) -> LinkItem {
    let name = name_for(path);
    let mut item = LinkItem {
        path: path.to_string_lossy().to_string(),
        name,
        kind: LinkKind::Symlink,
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
        item.detail = Some("The link points to itself or forms a loop.".to_string());
        return item;
    }
    let raw = match read_raw_link(path) {
        Ok(Some(raw)) => raw,
        Ok(None) => {
            item.broken = false;
            item.target_kind = "unknown".to_string();
            item.target_display = "Not a link".to_string();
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
            let absolute = absolute_from(path.parent(), target_path);
            if is_link_path(&absolute) {
                let mut resolved = resolve_chain(&absolute, depth + 1, visited);
                resolved.path = item.path.clone();
                resolved.name = item.name.clone();
                resolved.kind = item.kind;
                if item.detail.is_some() && resolved.detail.is_none() {
                    resolved.detail = item.detail.clone();
                }
                return resolved;
            }
            match fs::metadata(&absolute) {
                Ok(meta) => {
                    item.target = Some(absolute.to_string_lossy().to_string());
                    item.target_display = absolute.to_string_lossy().to_string();
                    item.target_kind = if meta.is_dir() {
                        "folder".to_string()
                    } else {
                        "file".to_string()
                    };
                    item.broken = false;
                }
                Err(_) => {
                    item.target = Some(absolute.to_string_lossy().to_string());
                    item.target_display = absolute.to_string_lossy().to_string();
                    item.target_kind = "missing".to_string();
                    item.broken = true;
                }
            }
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
    let absolute = fs::canonicalize(&path).unwrap_or(path);
    Ok((Some(absolute), None))
}

#[cfg(unix)]
fn create_symlink(target: &Path, link_path: &Path) -> std::io::Result<()> {
    symlink(target, link_path)
}

#[cfg(not(unix))]
fn create_symlink(_target: &Path, _link_path: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other(
        "symbolic links are not supported on this host",
    ))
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
    let explicit = request.name.as_deref().and_then(sanitize_link_name);
    let (target_path, target_url) = validate_target(&request.target)?;

    if let Some(url) = target_url {
        let host_name = url
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .split(['/', ':', '?', '#'])
            .next()
            .unwrap_or("Link")
            .to_string();
        let display_name = explicit.clone().unwrap_or_else(|| host_name.clone());
        let file_name = match explicit {
            Some(name)
                if name.to_ascii_lowercase().ends_with(".webloc")
                    || name.to_ascii_lowercase().ends_with(".url") =>
            {
                name
            }
            Some(name) => format!("{name}.webloc"),
            None => format!("{host_name}.webloc"),
        };
        let link_path = next_available_path(directory, &file_name);
        let text = if file_name.to_ascii_lowercase().ends_with(".url") {
            format_url_shortcut(&url)
        } else {
            format_webloc(&url, &display_name)
        };
        fs::write(&link_path, text)
            .map_err(|error| KestrelError::from_io(&error, Some(&link_path)))?;
        return resolve_link(&link_path);
    }

    let target = target_path.expect("file target");
    let source_name = name_for(&target);
    let file_name = match explicit {
        Some(name) => name,
        None => format!("{source_name} alias"),
    };
    let link_path = next_available_path(directory, &file_name);
    create_symlink(&target, &link_path).map_err(|error| {
        KestrelError::from_io(&error, Some(&link_path)).with_detail(
            "Could not create the symbolic link alias. Some filesystems do not support symlinks.",
        )
    })?;
    resolve_link(&link_path)
}

pub fn update_link_target(link_path: &Path, target: &str) -> Result<LinkItem, KestrelError> {
    let info = resolve_link(link_path)?;
    let (target_path, target_url) = validate_target(target)?;
    let temp = link_path.with_file_name(format!(".{}.kestrel-link-tmp", name_for(link_path)));
    match info.kind {
        LinkKind::Symlink => {
            let Some(path) = target_path else {
                return Err(KestrelError::invalid_input(
                    "Symbolic links must target a file or folder, not a URL.",
                ));
            };
            create_symlink(&path, &temp)
                .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
            fs::rename(&temp, link_path).map_err(|error| {
                let _ = fs::remove_file(&temp);
                KestrelError::from_io(&error, Some(link_path))
            })?;
        }
        LinkKind::InternetShortcut | LinkKind::DesktopLink => {
            let existing_text = fs::read_to_string(link_path).ok();
            let display_name = existing_text
                .as_deref()
                .and_then(parse_webloc)
                .unwrap_or_else(|| split_name_extension(&name_for(link_path)).0.to_string());
            let url = target_url
                .or_else(|| target_path.map(|path| path_to_file_url(&path)))
                .ok_or_else(|| KestrelError::invalid_input("The shortcut target is empty."))?;
            let text = if info.kind == LinkKind::DesktopLink {
                format_desktop_link(&display_name, &url, None)
            } else if name_for(link_path).to_ascii_lowercase().ends_with(".url") {
                format_url_shortcut(&url)
            } else {
                format_webloc(&url, &display_name)
            };
            fs::write(&temp, text).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
            fs::rename(&temp, link_path).map_err(|error| {
                let _ = fs::remove_file(&temp);
                KestrelError::from_io(&error, Some(link_path))
            })?;
        }
        LinkKind::Lnk => {
            return Err(KestrelError::unsupported(
                "Windows .lnk shortcuts cannot be edited on macOS.",
            ));
        }
    }
    resolve_link(link_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webloc_links_round_trip_without_touching_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let request = CreateLinkRequest {
            directory: dir.path().to_string_lossy().to_string(),
            target: "https://example.com/docs".to_string(),
            mode: None,
            name: None,
        };
        let link = create_link(&request).expect("create webloc");
        assert_eq!(link.kind, LinkKind::InternetShortcut);
        assert!(link.path.ends_with("example.com.webloc"));
        assert_eq!(link.target_kind, "url");
        assert!(!link.broken);
        let updated = update_link_target(Path::new(&link.path), "https://example.org/").unwrap();
        assert_eq!(updated.target.as_deref(), Some("https://example.org/"));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_alias_create_resolve_broken_and_update() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("note.txt");
        fs::write(&target, "hello").unwrap();
        let request = CreateLinkRequest {
            directory: dir.path().to_string_lossy().to_string(),
            target: target.to_string_lossy().to_string(),
            mode: None,
            name: Some("Note Alias".to_string()),
        };
        let link = create_link(&request).expect("create symlink alias");
        assert_eq!(link.kind, LinkKind::Symlink);
        assert_eq!(link.target_kind, "file");
        assert!(!link.broken);
        fs::remove_file(&target).unwrap();
        let broken = resolve_link(Path::new(&link.path)).unwrap();
        assert!(broken.broken);
        assert_eq!(broken.target_kind, "missing");
        let folder = dir.path().join("docs");
        fs::create_dir_all(&folder).unwrap();
        let repaired =
            update_link_target(Path::new(&link.path), &folder.to_string_lossy()).unwrap();
        assert_eq!(repaired.target_kind, "folder");
        assert!(!repaired.broken);
    }
}
