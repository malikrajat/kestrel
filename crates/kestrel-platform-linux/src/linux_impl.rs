//! Linux implementation (compiled only on `cfg(target_os = "linux")`).

use super::open_with_default_app;
use gtk::gdk_pixbuf::Pixbuf;
use gtk::prelude::*;
use kestrel_core::clipboard::{
    file_uri_to_path, format_gnome_copied_files, format_uri_list, parse_gnome_copied_files,
    parse_uri_list, ClipboardPayload,
};
use kestrel_core::{IconImage, KestrelError, RootInfo, ShellVerb};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

// ---------------------------------------------------------------------------
// XDG directories
// ---------------------------------------------------------------------------

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn home_dir() -> Option<PathBuf> {
    env_dir("HOME")
}

fn xdg_data_home() -> Option<PathBuf> {
    env_dir("XDG_DATA_HOME").or_else(|| home_dir().map(|home| home.join(".local/share")))
}

fn xdg_config_home() -> Option<PathBuf> {
    env_dir("XDG_CONFIG_HOME").or_else(|| home_dir().map(|home| home.join(".config")))
}

fn xdg_data_dirs() -> Vec<PathBuf> {
    match env_dir("XDG_DATA_DIRS") {
        Some(value) => {
            let dirs: Vec<PathBuf> = value
                .to_string_lossy()
                .split(':')
                .filter(|part| !part.is_empty())
                .map(PathBuf::from)
                .collect();
            if dirs.is_empty() {
                default_data_dirs()
            } else {
                dirs
            }
        }
        None => default_data_dirs(),
    }
}

fn default_data_dirs() -> Vec<PathBuf> {
    vec![
        PathBuf::from("/usr/local/share"),
        PathBuf::from("/usr/share"),
    ]
}

fn xdg_config_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = xdg_config_home() {
        dirs.push(home);
    }
    match env_dir("XDG_CONFIG_DIRS") {
        Some(value) => {
            dirs.extend(
                value
                    .to_string_lossy()
                    .split(':')
                    .filter(|part| !part.is_empty())
                    .map(PathBuf::from),
            );
        }
        None => dirs.push(PathBuf::from("/etc/xdg")),
    }
    dirs
}

/// Lists the filesystem root and directly mounted volumes under common mount
/// directories (full udisks2 discovery arrives in Phase 9/10).
pub fn list_roots() -> Vec<RootInfo> {
    let mut roots = vec![RootInfo {
        path: "/".to_string(),
        label: "File System".to_string(),
        kind: "root".to_string(),
        detail: None,
        free_bytes: None,
        total_bytes: None,
    }];
    let user = std::env::var("USER").unwrap_or_default();
    let mut mount_dirs: Vec<PathBuf> = vec![PathBuf::from("/mnt")];
    if !user.is_empty() {
        mount_dirs.push(PathBuf::from(format!("/media/{user}")));
        mount_dirs.push(PathBuf::from(format!("/run/media/{user}")));
    }
    let mut external: Vec<RootInfo> = Vec::new();
    for dir in mount_dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let text = path.to_string_lossy().to_string();
            if external.iter().any(|r| r.path == text) {
                continue;
            }
            external.push(RootInfo {
                path: text,
                label: name,
                kind: "removable".to_string(),
                detail: Some("Mounted volume".to_string()),
                free_bytes: None,
                total_bytes: None,
            });
        }
    }
    external.sort_by(|a, b| a.label.cmp(&b.label));
    roots.extend(external);
    roots
}

// ---------------------------------------------------------------------------
// Icon extraction (freedesktop icon theme + gdk-pixbuf PNG/SVG decoding)
// ---------------------------------------------------------------------------

fn mime_from_extension(ext: &str) -> &'static str {
    match ext {
        "txt" | "md" | "markdown" | "log" | "ini" | "cfg" | "conf" | "csv" | "json" | "xml"
        | "yaml" | "yml" | "toml" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "c" | "h"
        | "cpp" | "hpp" | "java" | "go" | "rb" | "php" | "sh" | "css" | "scss" | "html" => {
            "text/plain"
        }
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "mp3" => "audio/mpeg",
        "wav" => "audio/x-wav",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/x-rar",
        "tar" => "application/x-tar",
        "gz" => "application/gzip",
        "bz2" => "application/x-bzip2",
        "xz" => "application/x-xz",
        "desktop" => "application/x-desktop",
        "exe" | "bin" | "run" | "appimage" => "application/x-executable",
        _ => "application/octet-stream",
    }
}

/// Resolves the MIME type via `xdg-mime`, falling back to extension mapping.
/// The directory itself is always `inode/directory`.
pub(crate) fn mime_type_for(path: &Path) -> Option<String> {
    if path.is_dir() {
        return Some("inode/directory".to_string());
    }
    if let Ok(output) = std::process::Command::new("xdg-mime")
        .args(["query", "filetype"])
        .arg(path)
        .output()
    {
        if output.status.success() {
            let mime = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !mime.is_empty() && mime.contains('/') {
                return Some(mime);
            }
        }
    }
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    Some(mime_from_extension(&ext).to_string())
}

fn icon_names_for_mime(mime: &str) -> Vec<String> {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or(mime)
        .trim()
        .to_ascii_lowercase();
    let normalized = mime.replace('/', "-");
    let mut names: Vec<String> = Vec::new();
    let mut push = |name: &str| {
        if !name.is_empty() && !names.iter().any(|existing| existing == name) {
            names.push(name.to_string());
        }
    };
    match mime.as_str() {
        "inode/directory" => {
            push("folder");
            push("inode-directory");
            push("folder-blue");
        }
        "text/plain" => {
            push("text-plain");
            push("text-x-generic");
        }
        "application/pdf" => {
            push("application-pdf");
            push("x-office-document");
            push("text-x-generic");
        }
        "application/x-desktop" => {
            push("application-x-desktop");
            push("text-x-generic");
        }
        "application/x-executable" | "application/x-sharedlib" | "application/x-shellscript" => {
            push("application-x-executable");
            push("application-x-executable-script");
        }
        "application/octet-stream" => {
            push("text-x-generic");
            push("unknown");
        }
        _ if mime.starts_with("image/") => {
            push(&normalized);
            push("image-x-generic");
        }
        _ if mime.starts_with("audio/") => {
            push(&normalized);
            push("audio-x-generic");
        }
        _ if mime.starts_with("video/") => {
            push(&normalized);
            push("video-x-generic");
        }
        _ if mime.starts_with("font/") => {
            push(&normalized);
            push("font-x-generic");
        }
        _ if mime.starts_with("text/") => {
            push(&normalized);
            push("text-x-generic");
        }
        _ if mime == "application/zip"
            || mime.contains("tar")
            || mime.contains("compressed")
            || mime.contains("7z")
            || mime.contains("rar")
            || mime.contains("gzip")
            || mime.contains("bzip")
            || mime.contains("xz") =>
        {
            push(&normalized);
            push("package-x-generic");
        }
        _ => {
            push(&normalized);
            push("text-x-generic");
        }
    }
    push("text-x-generic");
    push("unknown");
    names
}

fn size_dir_px(path: &Path) -> Option<u32> {
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    let (a, b) = name.split_once('x')?;
    if a != b {
        return None;
    }
    a.parse::<u32>()
        .ok()
        .filter(|value| (8..=1024).contains(value))
}

fn theme_rank(path: &Path) -> usize {
    const PREFERRED: &[&str] = &[
        "Adwaita",
        "Yaru",
        "Humanity",
        "Humanity-Dark",
        "hicolor",
        "gnome",
    ];
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    PREFERRED
        .iter()
        .position(|theme| *theme == name)
        .unwrap_or(PREFERRED.len() + 1)
}

fn icon_candidates(names: &[String], requested: u32) -> Vec<PathBuf> {
    const CONTEXTS: &[&str] = &["mimetypes", "places", "apps", "devices", "status"];
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(dir) = xdg_data_home() {
        roots.push(dir.join("icons"));
    }
    if let Some(home) = home_dir() {
        roots.push(home.join(".icons"));
        roots.push(home.join(".local/share/icons"));
    }
    roots.push(PathBuf::from("/usr/local/share/icons"));
    roots.push(PathBuf::from("/usr/share/icons"));

    let mut theme_dirs: Vec<(usize, PathBuf)> = Vec::new();
    for root in &roots {
        if !root.is_dir() {
            continue;
        }
        if root.join("index.theme").exists() {
            theme_dirs.push((theme_rank(root), root.clone()));
            continue;
        }
        if let Ok(entries) = fs::read_dir(root) {
            let mut dirs: Vec<PathBuf> = entries
                .filter_map(|entry| entry.ok().map(|e| e.path()))
                .filter(|path| path.is_dir())
                .collect();
            dirs.sort();
            for dir in dirs {
                let has_theme = dir.join("index.theme").exists()
                    || fs::read_dir(&dir)
                        .map(|mut it| {
                            it.any(|e| {
                                e.ok()
                                    .map(|e| size_dir_px(&e.path()).is_some())
                                    .unwrap_or(false)
                            })
                        })
                        .unwrap_or(false);
                if has_theme {
                    theme_dirs.push((theme_rank(&dir), dir));
                }
            }
        }
    }
    theme_dirs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    let mut found: Vec<(i64, PathBuf)> = Vec::new();
    for (rank, theme_dir) in &theme_dirs {
        for (name_idx, name) in names.iter().enumerate() {
            let name_penalty = (name_idx as i64) * 250;
            for (ctx_idx, ctx) in CONTEXTS.iter().enumerate() {
                let ctx_penalty = (ctx_idx as i64) * 60;
                // Scalable SVG icons render at the requested size via gdk-pixbuf.
                let svg = theme_dir
                    .join("scalable")
                    .join(ctx)
                    .join(format!("{name}.svg"));
                if svg.is_file() {
                    found.push(((*rank as i64) * 20_000 + name_penalty + ctx_penalty, svg));
                }
                // Fixed-size PNG icons.
                if let Ok(entries) = fs::read_dir(theme_dir) {
                    for entry in entries.filter_map(|e| e.ok()) {
                        let dir = entry.path();
                        let Some(px) = size_dir_px(&dir) else {
                            continue;
                        };
                        let png = dir.join(ctx).join(format!("{name}.png"));
                        if png.is_file() {
                            let size_penalty = (px as i64 - requested as i64).abs() * 15;
                            found.push((
                                (*rank as i64) * 20_000
                                    + name_penalty
                                    + ctx_penalty
                                    + 30
                                    + size_penalty,
                                png,
                            ));
                        }
                    }
                }
            }
        }
    }
    for (name_idx, name) in names.iter().enumerate() {
        let pixmap = PathBuf::from("/usr/share/pixmaps").join(format!("{name}.png"));
        if pixmap.is_file() {
            found.push((90_000 + (name_idx as i64) * 100, pixmap));
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut seen = HashSet::new();
    found
        .into_iter()
        .filter_map(|(_, path)| seen.insert(path.clone()).then_some(path))
        .collect()
}

fn pixbuf_to_rgba(pixbuf: &Pixbuf) -> Result<(u32, u32, Vec<u8>), KestrelError> {
    let width = pixbuf.width();
    let height = pixbuf.height();
    let channels = pixbuf.n_channels();
    let stride = pixbuf.rowstride();
    let has_alpha = pixbuf.has_alpha();
    if width <= 0 || height <= 0 || channels < 3 || stride <= 0 {
        return Err(KestrelError::internal("Unsupported icon pixel format."));
    }
    let bytes = pixbuf
        .pixel_bytes()
        .ok_or_else(|| KestrelError::internal("Icon pixel buffer is unavailable."))?;
    let data: &[u8] = bytes.as_ref();
    let width_u = width as u32;
    let height_u = height as u32;
    let mut rgba = vec![0u8; (width_u as usize) * (height_u as usize) * 4];
    let channels_u = channels as usize;
    let stride_u = stride as usize;
    for y in 0..height_u as usize {
        for x in 0..width_u as usize {
            let src = y * stride_u + x * channels_u;
            let dst = (y * (width_u as usize) + x) * 4;
            if src + 2 >= data.len() {
                continue;
            }
            rgba[dst] = data[src];
            rgba[dst + 1] = data[src + 1];
            rgba[dst + 2] = data[src + 2];
            rgba[dst + 3] = if has_alpha && channels_u >= 4 && src + 3 < data.len() {
                data[src + 3]
            } else {
                255
            };
        }
    }
    Ok((width_u, height_u, rgba))
}

/// Extracts a native desktop icon from the freedesktop icon theme as RGBA8.
///
/// Directories resolve to `folder`/`inode-directory`; files use the MIME type
/// (via `xdg-mime`, with an extension fallback) mapped to icon names. Scalable
/// SVG and fixed-size PNG icons are loaded and scaled through gdk-pixbuf.
pub fn extract_shell_image(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let requested = size.clamp(16, 512);
    let names = if path.is_dir() {
        icon_names_for_mime("inode/directory")
    } else {
        match mime_type_for(path) {
            Some(mime) => icon_names_for_mime(&mime),
            None => icon_names_for_mime("application/octet-stream"),
        }
    };
    let candidates = icon_candidates(&names, requested);
    let mut last_error: Option<String> = None;
    for candidate in &candidates {
        match Pixbuf::from_file_at_size(candidate, requested as i32, requested as i32) {
            Ok(pixbuf) => match pixbuf_to_rgba(&pixbuf) {
                Ok((width, height, rgba)) => {
                    return Ok(IconImage {
                        width,
                        height,
                        rgba,
                        source: format!("freedesktop-icon:{}", candidate.display()),
                    });
                }
                Err(error) => last_error = Some(error.message),
            },
            Err(error) => last_error = Some(error.to_string()),
        }
    }
    Err(
        KestrelError::not_found("No matching icon was found in the desktop icon theme.")
            .with_detail(format!(
                "icon names tried: {}; {}",
                names.join(", "),
                last_error.unwrap_or_else(|| "no candidate files".to_string())
            ))
            .with_location(path.display().to_string()),
    )
}

/// Produces a thumbnail for images through gdk-pixbuf, with best-effort
/// external generators for PDF first pages (`pdftoppm`) and video frames
/// (`ffmpegthumbnailer`/`ffmpeg`) when installed; falls back to the desktop icon.
pub fn extract_thumbnail(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let requested = size.clamp(32, 512);
    if path.is_file() {
        let ext = path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        let is_image = matches!(
            ext.as_str(),
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "tif" | "tiff"
        );
        if is_image {
            if let Ok(pixbuf) =
                Pixbuf::from_file_at_scale(path, requested as i32, requested as i32, true)
            {
                if let Ok((width, height, rgba)) = pixbuf_to_rgba(&pixbuf) {
                    return Ok(IconImage {
                        width,
                        height,
                        rgba,
                        source: "gdk-pixbuf-thumbnail".to_string(),
                    });
                }
            }
        } else if matches!(ext.as_str(), "pdf") {
            if let Some(image) = external_pdf_thumbnail(path, requested) {
                return Ok(image);
            }
        } else if matches!(
            ext.as_str(),
            "mp4" | "mkv" | "avi" | "mov" | "webm" | "m4v" | "wmv" | "mpg" | "mpeg"
        ) {
            if let Some(image) = external_video_thumbnail(path, requested) {
                return Ok(image);
            }
        }
    }
    extract_shell_image(path, requested)
}

fn load_thumbnail_png(output: &Path, source: &str) -> Option<IconImage> {
    let pixbuf = Pixbuf::from_file(output).ok()?;
    let (width, height, rgba) = pixbuf_to_rgba(&pixbuf).ok()?;
    Some(IconImage {
        width,
        height,
        rgba,
        source: source.to_string(),
    })
}

fn external_pdf_thumbnail(path: &Path, size: u32) -> Option<IconImage> {
    let prefix = std::env::temp_dir().join(format!(
        "kestrel-pdf-thumb-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos()
    ));
    let status = std::process::Command::new("pdftoppm")
        .args(["-f", "1", "-l", "1", "-singlefile", "-png", "-scale-to"])
        .arg(size.to_string())
        .arg(path)
        .arg(&prefix)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .ok()?;
    let output = prefix.with_extension("png");
    let image = if status.success() && output.exists() {
        load_thumbnail_png(&output, "pdftoppm")
    } else {
        None
    };
    let _ = fs::remove_file(&output);
    image
}

fn external_video_thumbnail(path: &Path, size: u32) -> Option<IconImage> {
    let output = std::env::temp_dir().join(format!(
        "kestrel-video-thumb-{}-{}.png",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos()
    ));
    let mut produced = false;
    if let Ok(status) = std::process::Command::new("ffmpegthumbnailer")
        .args(["-i"])
        .arg(path)
        .arg("-o")
        .arg(&output)
        .arg("-s")
        .arg(size.to_string())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
    {
        produced = status.success() && output.exists();
    }
    if !produced {
        let scale = format!("scale={size}:-1");
        // Better video frame selection: seek one second in first (avoids black
        // lead-in frames), then fall back to the first frame if that fails.
        for seek in [Some("1"), None] {
            let mut command = std::process::Command::new("ffmpeg");
            command.args(["-y"]);
            if let Some(seconds) = seek {
                command.args(["-ss", seconds]);
            }
            command
                .arg("-i")
                .arg(path)
                .args(["-frames:v", "1", "-vf", &scale])
                .arg(&output)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            if let Ok(status) = command.status() {
                if status.success() && output.exists() {
                    produced = true;
                    break;
                }
            }
        }
    }
    let image = if produced {
        load_thumbnail_png(&output, "external-video-thumbnail")
    } else {
        None
    };
    let _ = fs::remove_file(&output);
    image
}

// ---------------------------------------------------------------------------
// Custom context menu + Open With (no universal Linux shell menu protocol)
// ---------------------------------------------------------------------------

const VERB_OPEN: u32 = 1;
const VERB_OPEN_WITH: u32 = 2;

/// Linux has no universal shell context-menu extension protocol; Kestrel
/// provides its own menu. Phase 1 exposes the two core verbs plus Open With
/// resolution backed by `.desktop` MIME associations.
pub fn enumerate_context_menu(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
) -> Result<Vec<ShellVerb>, KestrelError> {
    if paths.is_empty() && background_dir.is_none() {
        return Err(KestrelError::invalid_input(
            "At least one path or a background folder is required.",
        ));
    }
    let target = paths
        .first()
        .map(PathBuf::as_path)
        .or(background_dir)
        .expect("checked non-empty");
    if !target.exists() {
        return Err(
            KestrelError::not_found("The selected item no longer exists.")
                .with_location(target.display().to_string()),
        );
    }
    Ok(vec![
        ShellVerb {
            id: VERB_OPEN,
            label: "Open".to_string(),
            is_separator: false,
            is_submenu: false,
            children: Vec::new(),
            disabled: false,
            checked: false,
            canonical: Some("open".to_string()),
            icon_data_url: None,
        },
        ShellVerb {
            id: VERB_OPEN_WITH,
            label: "Open With…".to_string(),
            is_separator: false,
            is_submenu: false,
            children: Vec::new(),
            disabled: false,
            checked: false,
            canonical: None,
            icon_data_url: None,
        },
    ])
}

/// Invokes a verb from [`enumerate_context_menu`].
///
/// `Open` launches the default handler. `Open With…` resolves registered
/// `.desktop` applications for the item's MIME type (the chooser UI consumes
/// the same resolution in Phase 9).
pub fn invoke_context_menu_verb(
    paths: &[PathBuf],
    background_dir: Option<&Path>,
    command_id: u32,
) -> Result<(), KestrelError> {
    let target = paths
        .first()
        .map(PathBuf::as_path)
        .or(background_dir)
        .ok_or_else(|| KestrelError::invalid_input("No path supplied."))?;
    if !target.exists() {
        return Err(
            KestrelError::not_found("The selected item no longer exists.")
                .with_location(target.display().to_string()),
        );
    }
    match command_id {
        VERB_OPEN => open_with_default_app(target),
        VERB_OPEN_WITH => {
            let apps = open_with_apps(target)?;
            if apps.is_empty() {
                Err(KestrelError::not_found(
                    "No applications are registered for this file type.",
                ))
            } else {
                Ok(())
            }
        }
        other => Err(KestrelError::invalid_input(format!(
            "Unknown Linux menu command id: {other}"
        ))),
    }
}

/// One desktop application entry relevant to Open With.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopApp {
    pub desktop_id: String,
    pub name: String,
    pub exec: String,
}

fn parse_desktop_entry(path: &Path) -> Option<DesktopApp> {
    let text = fs::read_to_string(path).ok()?;
    let desktop_id = path.file_name()?.to_str()?.to_string();
    let mut in_desktop_entry = false;
    let mut name: Option<String> = None;
    let mut exec: Option<String> = None;
    let mut mime_types: Vec<String> = Vec::new();
    let mut hidden = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_desktop_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_desktop_entry {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim();
        match key {
            "Name" if name.is_none() => name = Some(value.to_string()),
            "Exec" => exec = Some(value.to_string()),
            "NoDisplay" if value.eq_ignore_ascii_case("true") => hidden = true,
            "Hidden" if value.eq_ignore_ascii_case("true") => hidden = true,
            "MimeType" => {
                mime_types = value
                    .split(';')
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            _ => {}
        }
    }
    if hidden {
        return None;
    }
    let name = name?;
    let exec = exec.unwrap_or_default();
    if exec.is_empty() {
        return None;
    }
    let _ = mime_types;
    Some(DesktopApp {
        desktop_id,
        name,
        exec,
    })
}

fn read_mimeapps_associations(path: &Path, mime: &str, section: &str) -> Vec<String> {
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut in_section = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_section = line == format!("[{section}]");
            continue;
        }
        if !in_section || line.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            if key.trim().eq_ignore_ascii_case(mime) {
                return value
                    .split(';')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }
    }
    Vec::new()
}

/// Resolves Open With candidates for `mime` using explicit directory lists
/// (pure, testable core of [`open_with_apps`]).
fn open_with_apps_for_mime(
    mime: &str,
    data_dirs: &[PathBuf],
    config_dirs: &[PathBuf],
) -> Vec<DesktopApp> {
    let mime = mime.trim().to_ascii_lowercase();
    let mut default_ids: Vec<String> = Vec::new();
    for dir in config_dirs {
        let ids =
            read_mimeapps_associations(&dir.join("mimeapps.list"), &mime, "Default Applications");
        if !ids.is_empty() {
            default_ids = ids;
            break;
        }
    }
    let mut added_ids: Vec<String> = Vec::new();
    for dir in config_dirs.iter().chain(data_dirs.iter()) {
        for file in ["applications/mimeapps.list", "applications/defaults.list"] {
            let path = dir.join(file);
            if let Ok(text) = fs::read_to_string(&path) {
                // defaults.list has no section headers; handle it as Default Applications.
                let ids = if file.ends_with("defaults.list") {
                    text.lines()
                        .filter_map(|line| line.trim().split_once('='))
                        .find(|(key, _)| key.trim().eq_ignore_ascii_case(&mime))
                        .map(|(_, value)| {
                            value
                                .split(';')
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty())
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                } else {
                    read_mimeapps_associations(&path, &mime, "Added Associations")
                };
                for id in ids {
                    if !added_ids.contains(&id) {
                        added_ids.push(id);
                    }
                }
            }
        }
    }

    // Index all installed desktop entries across data dirs (first match wins).
    let mut entries: Vec<DesktopApp> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    for dir in data_dirs {
        let apps_dir = dir.join("applications");
        let Ok(read_dir) = fs::read_dir(&apps_dir) else {
            continue;
        };
        let mut files: Vec<PathBuf> = read_dir
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|path| path.extension().and_then(|e| e.to_str()) == Some("desktop"))
            .collect();
        files.sort();
        for file in files {
            if let Some(app) = parse_desktop_entry(&file) {
                if seen_ids.insert(app.desktop_id.clone()) {
                    entries.push(app);
                }
            }
        }
    }

    let mut ordered: Vec<DesktopApp> = Vec::new();
    let mut used: HashSet<String> = HashSet::new();
    for id in default_ids.into_iter().chain(added_ids) {
        if let Some(app) = entries.iter().find(|app| app.desktop_id == id) {
            if used.insert(id) {
                ordered.push(app.clone());
            }
        }
    }
    for app in &entries {
        if !used.contains(&app.desktop_id) {
            let file = data_dirs
                .iter()
                .map(|dir| dir.join("applications").join(&app.desktop_id))
                .find(|candidate| candidate.is_file());
            let matches = file
                .and_then(|candidate| fs::read_to_string(candidate).ok())
                .map(|text| {
                    text.lines().any(|line| {
                        line.trim()
                            .strip_prefix("MimeType=")
                            .map(|value| {
                                value
                                    .split(';')
                                    .map(|s| s.trim().to_ascii_lowercase())
                                    .any(|item| item == mime)
                            })
                            .unwrap_or(false)
                    })
                })
                .unwrap_or(false);
            if matches && used.insert(app.desktop_id.clone()) {
                ordered.push(app.clone());
            }
        }
    }
    ordered
}

fn open_with_apps_in(
    path: &Path,
    data_dirs: &[PathBuf],
    config_dirs: &[PathBuf],
    mime_override: Option<&str>,
) -> Result<Vec<DesktopApp>, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let mime = match mime_override {
        Some(mime) => mime.to_string(),
        None => mime_type_for(path).unwrap_or_else(|| "application/octet-stream".to_string()),
    };
    Ok(open_with_apps_for_mime(&mime, data_dirs, config_dirs))
}

/// Lists applications registered for the file type of `path` (Open With).
pub fn open_with_apps(path: &Path) -> Result<Vec<DesktopApp>, KestrelError> {
    let data_dirs = xdg_data_dirs();
    let config_dirs = xdg_config_dirs();
    open_with_apps_in(path, &data_dirs, &config_dirs, None)
}

// ---------------------------------------------------------------------------
// Native GTK drag-out (text/uri-list + GNOME copied-files)
// ---------------------------------------------------------------------------

/// Starts a native GTK drag-out for local files/folders. Must be called on the
/// GTK main thread. Returns as soon as the drag context is created; the drop
/// target (file manager, editor, desktop) receives `text/uri-list` and
/// `x-special/gnome-copied-files` (copy).
pub fn start_drag_out(
    window: &gtk::ApplicationWindow,
    paths: &[PathBuf],
) -> Result<(), KestrelError> {
    start_drag_out_with_effects(window, paths, false)
}

/// Starts a native GTK drag-out. When `allow_move` is true the drag action and
/// GNOME copied-files marker advertise cut/move semantics.
pub fn start_drag_out_with_effects(
    window: &gtk::ApplicationWindow,
    paths: &[PathBuf],
    allow_move: bool,
) -> Result<(), KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "At least one path is required for drag-out.",
        ));
    }
    let mut uris: Vec<String> = Vec::with_capacity(paths.len());
    for path in paths {
        if !path.exists() {
            return Err(
                KestrelError::not_found("The selected item no longer exists.")
                    .with_location(path.display().to_string()),
            );
        }
        uris.push(gtk::gio::File::for_path(path).uri().to_string());
    }
    let targets = gtk::TargetList::new(&[
        gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 0),
        gtk::TargetEntry::new("x-special/gnome-copied-files", gtk::TargetFlags::empty(), 1),
    ]);

    let widget: gtk::Widget = window.clone().upcast();
    let uris_for_handler = uris.clone();
    let handler_holder: Rc<RefCell<Option<gtk::glib::SignalHandlerId>>> =
        Rc::new(RefCell::new(None));
    let holder_for_end = Rc::clone(&handler_holder);
    let widget_for_end = widget.clone();
    let data_handler = widget.connect_drag_data_get(move |_widget, _ctx, data, info, _time| {
        if info == 1 {
            let mut payload = String::from(if allow_move { "cut\n" } else { "copy\n" });
            for uri in &uris_for_handler {
                payload.push_str(uri);
                payload.push('\n');
            }
            let atom = gtk::gdk::Atom::intern("x-special/gnome-copied-files");
            data.set(&atom, 8, payload.as_bytes());
        } else {
            let refs: Vec<&str> = uris_for_handler.iter().map(String::as_str).collect();
            data.set_uris(&refs);
        }
    });
    *handler_holder.borrow_mut() = Some(data_handler);
    widget.connect_drag_end(move |_widget, _ctx| {
        if let Some(id) = holder_for_end.borrow_mut().take() {
            widget_for_end.disconnect(id);
        }
    });

    let action = if allow_move {
        gtk::gdk::DragAction::COPY | gtk::gdk::DragAction::MOVE
    } else {
        gtk::gdk::DragAction::COPY
    };
    let _context = widget.drag_begin_with_coordinates(&targets, action, 1, None, -1, -1);
    Ok(())
}

// ---------------------------------------------------------------------------
// Phase 4: OS clipboard interop + volume identity
// ---------------------------------------------------------------------------

/// Stable volume identifier for `path` on Linux: the `st_dev` of the nearest
/// existing ancestor (mount/device boundaries).
pub fn volume_key(path: &Path) -> String {
    use std::os::unix::fs::MetadataExt;
    let mut current = Some(path);
    while let Some(candidate) = current {
        if let Ok(meta) = fs::metadata(candidate) {
            return format!("dev:{}", meta.dev());
        }
        current = candidate.parent();
    }
    format!("path:{}", path.to_string_lossy())
}

fn clipboard_get() -> Result<gtk::Clipboard, KestrelError> {
    if !gtk::is_initialized_main_thread() {
        return Err(KestrelError::unsupported(
            "The GTK clipboard is not available on this thread.",
        ));
    }
    let atom = gtk::gdk::Atom::intern("CLIPBOARD");
    Ok(gtk::Clipboard::get(&atom))
}

/// Reads files + cut/copy state from the GTK clipboard (our private format,
/// GNOME copied-files, `text/uri-list` and plain absolute paths fallback).
pub fn get_clipboard_payload() -> Result<ClipboardPayload, KestrelError> {
    let Ok(clipboard) = clipboard_get() else {
        return Ok(ClipboardPayload::empty());
    };
    let targets = clipboard.wait_for_targets().unwrap_or_default();
    let has_target = |name: &str| targets.contains(&gtk::gdk::Atom::intern(name));

    if has_target("x-kestrel-files") {
        let atom = gtk::gdk::Atom::intern("x-kestrel-files");
        if let Some(data) = clipboard.wait_for_contents(&atom) {
            if let Ok(payload) = serde_json::from_slice::<ClipboardPayload>(&data.data()) {
                return Ok(payload);
            }
        }
    }

    let mut cut = false;
    let mut paths: Vec<String> = Vec::new();
    if has_target("x-special/gnome-copied-files") {
        let atom = gtk::gdk::Atom::intern("x-special/gnome-copied-files");
        if let Some(data) = clipboard.wait_for_contents(&atom) {
            if let Ok(text) = String::from_utf8(data.data()) {
                let (is_cut, parsed) = parse_gnome_copied_files(&text);
                cut = is_cut;
                paths = parsed;
            }
        }
    }
    if paths.is_empty() {
        let uris = clipboard.wait_for_uris();
        if !uris.is_empty() {
            paths = parse_uri_list(&uris.join("\r\n"));
        }
    }
    if paths.is_empty() {
        if let Some(text) = clipboard.wait_for_text() {
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Some(path) = file_uri_to_path(trimmed) {
                    if Path::new(&path).is_absolute() && !paths.contains(&path) {
                        paths.push(path);
                    }
                }
            }
        }
    }
    Ok(ClipboardPayload {
        paths,
        cut,
        internal: None,
    })
}

/// Writes local paths to the GTK clipboard with `text/uri-list`,
/// `x-special/gnome-copied-files` (copy/cut marker), plain paths and our
/// private `x-kestrel-files` JSON payload.
pub fn set_clipboard_payload(payload: &ClipboardPayload) -> Result<(), KestrelError> {
    let clipboard = clipboard_get()?;
    let uri_list = format_uri_list(&payload.paths);
    let uris: Vec<String> = uri_list
        .lines()
        .map(str::to_string)
        .filter(|line| !line.is_empty())
        .collect();
    let gnome = format_gnome_copied_files(&payload.paths, payload.cut);
    let plain = payload.paths.join("\n");
    let internal = serde_json::to_string(payload)
        .map_err(|e| KestrelError::internal(format!("Clipboard payload encode failed: {e}")))?;
    let targets = [
        gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 0),
        gtk::TargetEntry::new("x-special/gnome-copied-files", gtk::TargetFlags::empty(), 1),
        gtk::TargetEntry::new("text/plain;charset=utf-8", gtk::TargetFlags::empty(), 2),
        gtk::TargetEntry::new("UTF8_STRING", gtk::TargetFlags::empty(), 2),
        gtk::TargetEntry::new("x-kestrel-files", gtk::TargetFlags::empty(), 3),
    ];
    let stored = clipboard.set_with_data(&targets, move |_clipboard, data, info| match info {
        0 => {
            let refs: Vec<&str> = uris.iter().map(String::as_str).collect();
            data.set_uris(&refs);
        }
        1 => {
            let atom = gtk::gdk::Atom::intern("x-special/gnome-copied-files");
            data.set(&atom, 8, gnome.as_bytes());
        }
        2 => {
            data.set_text(&plain);
        }
        3 => {
            let atom = gtk::gdk::Atom::intern("x-kestrel-files");
            data.set(&atom, 8, internal.as_bytes());
        }
        _ => {}
    });
    if !stored {
        return Err(KestrelError::internal(
            "Could not take ownership of the system clipboard.",
        ));
    }
    clipboard.store();
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_icon_for_system_file_and_folder() {
        let file = Path::new("/etc/hostname");
        if !file.exists() {
            return;
        }
        let icon = extract_shell_image(file, 48).expect("theme icon for text file");
        assert!(icon.width >= 16 && icon.height >= 16);
        assert_eq!(icon.rgba.len(), (icon.width * icon.height * 4) as usize);
        assert!(icon
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .any(|pixel| pixel[3] != 0));
        assert!(icon.source.starts_with("freedesktop-icon:"));

        let folder = extract_shell_image(Path::new("/tmp"), 48).expect("theme icon for folder");
        assert!(folder.width >= 16);
        assert!(folder.source.contains("folder") || folder.source.contains("inode-directory"));
    }

    #[test]
    fn lists_filesystem_root() {
        let roots = list_roots();
        assert!(!roots.is_empty());
        assert_eq!(roots[0].path, "/");
        assert_eq!(roots[0].kind, "root");
    }

    #[test]
    fn missing_path_returns_not_found() {
        let error = extract_shell_image(Path::new("/definitely/not/here/xyz"), 48).unwrap_err();
        assert_eq!(error.code, kestrel_core::ErrorCode::NotFound);
    }

    #[test]
    fn mime_mapping_produces_expected_icon_names() {
        assert_eq!(icon_names_for_mime("inode/directory")[0], "folder");
        assert!(icon_names_for_mime("image/png").contains(&"image-x-generic".to_string()));
        assert!(icon_names_for_mime("text/plain").contains(&"text-x-generic".to_string()));
        assert_eq!(mime_from_extension("pdf"), "application/pdf");
        assert_eq!(mime_from_extension("png"), "image/png");
    }

    #[test]
    fn enumerates_custom_linux_menu_and_validates_paths() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, "hello").unwrap();
        let verbs = enumerate_context_menu(std::slice::from_ref(&file), None).expect("custom menu");
        assert_eq!(verbs.len(), 2);
        assert_eq!(verbs[0].label, "Open");
        assert_eq!(verbs[1].label, "Open With…");
        assert!(enumerate_context_menu(&[], None).is_err());
        let missing = dir.path().join("missing");
        assert_eq!(
            enumerate_context_menu(&[missing], None).unwrap_err().code,
            kestrel_core::ErrorCode::NotFound
        );
    }

    #[test]
    fn open_with_resolves_default_and_mimetype_registered_apps() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("share");
        let config = root.path().join("config");
        let apps = data.join("applications");
        fs::create_dir_all(&apps).unwrap();
        fs::create_dir_all(&config).unwrap();
        fs::write(
            apps.join("org.example.Editor.desktop"),
            "[Desktop Entry]\nType=Application\nName=Example Editor\nExec=example-editor %U\nMimeType=text/plain;\n",
        )
        .unwrap();
        fs::write(
            apps.join("org.example.Viewer.desktop"),
            "[Desktop Entry]\nType=Application\nName=Example Viewer\nExec=example-viewer %F\nMimeType=text/plain;text/markdown;\n",
        )
        .unwrap();
        fs::write(
            apps.join("org.example.Hidden.desktop"),
            "[Desktop Entry]\nType=Application\nName=Hidden App\nExec=hidden\nNoDisplay=true\nMimeType=text/plain;\n",
        )
        .unwrap();
        fs::write(
            config.join("mimeapps.list"),
            "[Default Applications]\ntext/plain=org.example.Viewer.desktop;\n",
        )
        .unwrap();
        let file = root.path().join("note.txt");
        fs::write(&file, "x").unwrap();

        let apps = open_with_apps_in(
            &file,
            std::slice::from_ref(&data),
            std::slice::from_ref(&config),
            Some("text/plain"),
        )
        .unwrap();
        let ids: Vec<&str> = apps.iter().map(|a| a.desktop_id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["org.example.Viewer.desktop", "org.example.Editor.desktop"]
        );
        assert_eq!(apps[0].name, "Example Viewer");

        let none = open_with_apps_in(
            &file,
            std::slice::from_ref(&data),
            std::slice::from_ref(&config),
            Some("application/pdf"),
        )
        .unwrap();
        assert!(none.is_empty());
    }

    #[test]
    fn volume_key_groups_paths_on_the_same_filesystem() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("sub").join("b");
        fs::create_dir_all(b.parent().unwrap()).unwrap();
        fs::write(&a, "a").unwrap();
        assert_eq!(volume_key(&a), volume_key(&b));
        assert!(volume_key(&a).starts_with("dev:"));
    }

    #[test]
    fn clipboard_payload_round_trips_through_private_encoding_helpers() {
        let payload = ClipboardPayload {
            paths: vec!["/tmp/a b.txt".to_string()],
            cut: true,
            internal: Some("{\"source\":\"linux-test\"}".to_string()),
        };
        let json = serde_json::to_string(&payload).unwrap();
        let back: ClipboardPayload = serde_json::from_str(&json).unwrap();
        assert_eq!(back, payload);
        let uri_list = format_uri_list(&payload.paths);
        assert_eq!(parse_uri_list(&uri_list), payload.paths);
        let gnome = format_gnome_copied_files(&payload.paths, payload.cut);
        let (cut, paths) = parse_gnome_copied_files(&gnome);
        assert!(cut);
        assert_eq!(paths, payload.paths);
    }

    #[test]
    fn drag_out_validates_inputs_before_touching_gtk() {
        // We cannot construct an ApplicationWindow without a display; validate
        // the early error paths through the shared helper logic by checking
        // missing paths via a direct call with a dummy window is impossible, so
        // verify the path-checking contract with enumerate/invoke instead.
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope.txt");
        let err = invoke_context_menu_verb(&[missing], None, VERB_OPEN).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::NotFound);
        let err = invoke_context_menu_verb(&[], None, VERB_OPEN).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::InvalidInput);
    }
}
