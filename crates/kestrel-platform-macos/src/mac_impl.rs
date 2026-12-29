//! macOS Finder/shell-style integration implementation (icons, thumbnails,
//! Open With, custom context menu, OS clipboard, volume identity).

use crate::pure::shorten_detail;
use crate::util::{macos_command, open_command, open_url_command, osascript, output_text};
use crate::DesktopApp;
use kestrel_core::clipboard::ClipboardPayload;
use kestrel_core::{IconImage, KestrelError, RootInfo, ShellVerb};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

// ---------------------------------------------------------------------------
// Roots and filesystem statvfs
// ---------------------------------------------------------------------------

#[cfg(unix)]
pub(crate) fn statvfs_bytes(path: &Path) -> Option<(u64, u64)> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `statvfs` fills the supplied struct and only reads the C string.
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c_path` is a valid NUL-terminated string and `stats` is writable.
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stats) };
    if rc != 0 {
        return None;
    }
    let block = if stats.f_frsize > 0 {
        stats.f_frsize as u64
    } else {
        stats.f_bsize as u64
    };
    let total = (stats.f_blocks as u64).saturating_mul(block);
    let free = (stats.f_bavail as u64).saturating_mul(block);
    Some((total, free))
}

#[cfg(not(unix))]
pub(crate) fn statvfs_bytes(_path: &Path) -> Option<(u64, u64)> {
    None
}

/// Lists the boot volume and mounted volumes under `/Volumes`.
pub fn list_roots() -> Vec<RootInfo> {
    let (total, free) = statvfs_bytes(Path::new("/")).unwrap_or((0, 0));
    let mut roots = vec![RootInfo {
        path: "/".to_string(),
        label: "Macintosh HD".to_string(),
        kind: "root".to_string(),
        detail: Some("Startup disk".to_string()),
        free_bytes: (total > 0).then_some(free),
        total_bytes: (total > 0).then_some(total),
    }];
    let mut external: Vec<RootInfo> = Vec::new();
    let Ok(entries) = fs::read_dir("/Volumes") else {
        return roots;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || !path.is_dir() {
            continue;
        }
        if fs::canonicalize(&path)
            .map(|canonical| canonical == Path::new("/"))
            .unwrap_or(false)
        {
            continue;
        }
        let text = path.to_string_lossy().to_string();
        if external.iter().any(|root| root.path == text) {
            continue;
        }
        let (total, free) = statvfs_bytes(&path).unwrap_or((0, 0));
        external.push(RootInfo {
            path: text,
            label: name,
            kind: "removable".to_string(),
            detail: Some("Mounted volume".to_string()),
            free_bytes: (total > 0).then_some(free),
            total_bytes: (total > 0).then_some(total),
        });
    }
    external.sort_by(|a, b| a.label.cmp(&b.label));
    roots.extend(external);
    roots
}

// ---------------------------------------------------------------------------
// Icons and thumbnails (Quick Look + sips decode, image crate scaling)
// ---------------------------------------------------------------------------

fn scratch_dir(tag: &str) -> Result<PathBuf, KestrelError> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let dir =
        std::env::temp_dir().join(format!("kestrel-mac-{tag}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|error| KestrelError::from_io(&error, Some(&dir)))?;
    Ok(dir)
}

fn rgba_from_bytes(bytes: &[u8], requested: u32) -> Result<(u32, u32, Vec<u8>), KestrelError> {
    let image = image::load_from_memory(bytes).map_err(|error| {
        KestrelError::internal("The macOS thumbnail could not be decoded.")
            .with_detail(error.to_string())
    })?;
    let image = if image.width() > requested || image.height() > requested {
        image.resize(requested, requested, image::imageops::FilterType::Lanczos3)
    } else {
        image
    };
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    Ok((width, height, rgba.into_raw()))
}

fn quicklook_thumbnail(path: &Path, size: u32, source_prefix: &str) -> Option<IconImage> {
    let dir = scratch_dir("ql").ok()?;
    let qlmanage = macos_command("qlmanage", "/usr/bin/qlmanage");
    let _ = Command::new(&qlmanage)
        .args(["-t", "-s", &size.to_string(), "-o"])
        .arg(&dir)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let result = fs::read_dir(&dir).ok().and_then(|entries| {
        let mut pngs: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|candidate| {
                candidate
                    .extension()
                    .map(|ext| ext.eq_ignore_ascii_case("png"))
                    .unwrap_or(false)
            })
            .collect();
        pngs.sort();
        pngs.into_iter().next()
    });
    let image = result.and_then(|png| {
        let bytes = fs::read(&png).ok()?;
        let bytes_for_decode = bytes;
        let (width, height, rgba) = rgba_from_bytes(&bytes_for_decode, size).ok()?;
        Some(IconImage {
            width,
            height,
            rgba,
            source: format!("{source_prefix}:quicklook"),
        })
    });
    let _ = fs::remove_dir_all(&dir);
    image
}

fn system_icon_path(path: &Path) -> PathBuf {
    let resources =
        PathBuf::from("/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources");
    let icon_name = if path.is_dir() {
        let is_app = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("app"))
            .unwrap_or(false);
        if is_app {
            "GenericApplicationIcon.icns"
        } else {
            "GenericFolderIcon.icns"
        }
    } else {
        "GenericDocumentIcon.icns"
    };
    let preferred = resources.join(icon_name);
    if preferred.is_file() {
        preferred
    } else {
        resources.join("GenericDocumentIcon.icns")
    }
}

fn sips_icns_to_icon(icns: &Path, size: u32) -> Option<IconImage> {
    let dir = scratch_dir("sips").ok()?;
    let out = dir.join("icon.png");
    let sips = macos_command("sips", "/usr/bin/sips");
    let status = Command::new(&sips)
        .args(["-s", "format", "png", "-z"])
        .arg(size.to_string())
        .arg(size.to_string())
        .arg(icns)
        .arg("--out")
        .arg(&out)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let image = if status.map(|s| s.success()).unwrap_or(false) && out.is_file() {
        let bytes = fs::read(&out).ok()?;
        let (width, height, rgba) = rgba_from_bytes(&bytes, size).ok()?;
        Some(IconImage {
            width,
            height,
            rgba,
            source: format!("macos-system-icon:{}", icns.display()),
        })
    } else {
        None
    };
    let _ = fs::remove_dir_all(&dir);
    image
}

/// Extracts an icon for `path` using Quick Look thumbnails with the macOS
/// system icon bundle as fallback.
pub fn extract_shell_image(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let requested = size.clamp(16, 512);
    if let Some(image) = quicklook_thumbnail(path, requested.max(128), "macos-icon") {
        return Ok(image);
    }
    let icns = system_icon_path(path);
    if let Some(image) = sips_icns_to_icon(&icns, requested) {
        return Ok(image);
    }
    Err(
        KestrelError::not_found("A native macOS icon could not be generated.")
            .with_detail(format!("Quick Look and sips failed for {}", path.display()))
            .with_location(path.display().to_string()),
    )
}

/// Generates a thumbnail using Quick Look (images, PDFs, videos, Office docs,
/// text) and falls back to the item icon.
pub fn extract_thumbnail(path: &Path, size: u32) -> Result<IconImage, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let requested = size.clamp(32, 512);
    if path.is_file() {
        if let Some(image) = quicklook_thumbnail(path, requested, "macos-thumbnail") {
            return Ok(image);
        }
    }
    extract_shell_image(path, requested)
}

// ---------------------------------------------------------------------------
// Open With (scan .app bundles in the standard application folders)
// ---------------------------------------------------------------------------

fn app_name_from_plist(plist_path: &Path, fallback: &str) -> (String, Option<String>) {
    let Ok(value) = plist::Value::from_file(plist_path) else {
        return (fallback.to_string(), None);
    };
    let Some(dict) = value.as_dictionary() else {
        return (fallback.to_string(), None);
    };
    let string = |key: &str| {
        dict.get(key)
            .and_then(plist::Value::as_string)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let name = string("CFBundleDisplayName")
        .or_else(|| string("CFBundleName"))
        .unwrap_or_else(|| fallback.to_string());
    let bundle_id = string("CFBundleIdentifier");
    (name, bundle_id)
}

fn scan_app_directory(
    dir: &Path,
    depth: usize,
    out: &mut Vec<DesktopApp>,
    seen: &mut HashSet<String>,
) {
    if out.len() >= 400 || depth > 2 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    paths.sort();
    for path in paths {
        if out.len() >= 400 {
            break;
        }
        let is_app = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("app"))
            .unwrap_or(false);
        if is_app {
            let text = path.to_string_lossy().to_string();
            if !seen.insert(text) {
                continue;
            }
            let fallback = path
                .file_stem()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "Application".to_string());
            let (name, bundle_id) =
                app_name_from_plist(&path.join("Contents").join("Info.plist"), &fallback);
            let desktop_id = bundle_id.unwrap_or_else(|| path.to_string_lossy().to_string());
            out.push(DesktopApp {
                desktop_id,
                name,
                exec: path.to_string_lossy().to_string(),
            });
        } else {
            let hidden = path
                .file_name()
                .map(|name| name.to_string_lossy().starts_with('.'))
                .unwrap_or(true);
            if !hidden {
                scan_app_directory(&path, depth + 1, out, seen);
            }
        }
    }
}

fn installed_apps() -> Vec<DesktopApp> {
    let mut roots: Vec<(PathBuf, usize)> = vec![
        (PathBuf::from("/Applications"), 0),
        (PathBuf::from("/System/Applications"), 0),
        (PathBuf::from("/System/Applications/Utilities"), 0),
    ];
    if let Some(home) = crate::pure::home_dir() {
        roots.push((home.join("Applications"), 0));
    }
    let mut apps: Vec<DesktopApp> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (root, depth) in roots {
        if root.is_dir() {
            scan_app_directory(&root, depth, &mut apps, &mut seen);
        }
    }
    apps.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.exec.cmp(&b.exec))
    });
    apps
}

/// Lists installed applications for the Open With chooser.
pub fn open_with_apps(path: &Path) -> Result<Vec<DesktopApp>, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    Ok(installed_apps())
}

pub fn launch_app_with_path(app: &DesktopApp, path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let open = macos_command("open", "/usr/bin/open");
    let app_path = Path::new(&app.exec);
    let mut command = Command::new(&open);
    if app_path.exists() {
        command.arg("-a").arg(app_path);
    } else {
        command.arg("-b").arg(&app.desktop_id);
    }
    command
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(app_path)))
}

pub fn open_with_app_id(path: &Path, app_id: &str) -> Result<(), KestrelError> {
    let trimmed = app_id.trim();
    if trimmed.is_empty() || trimmed == "default" {
        return open_with_default_app(path);
    }
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let apps = installed_apps();
    if let Some(app) = apps.iter().find(|app| {
        app.desktop_id.eq_ignore_ascii_case(trimmed)
            || app.name.eq_ignore_ascii_case(trimmed)
            || app.exec.eq_ignore_ascii_case(trimmed)
            || Path::new(&app.exec)
                .file_name()
                .map(|name| name.to_string_lossy().eq_ignore_ascii_case(trimmed))
                .unwrap_or(false)
    }) {
        return launch_app_with_path(app, path);
    }
    if Path::new(trimmed).is_dir() && trimmed.to_ascii_lowercase().ends_with(".app") {
        let app = DesktopApp {
            desktop_id: trimmed.to_string(),
            name: Path::new(trimmed)
                .file_stem()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "Application".to_string()),
            exec: trimmed.to_string(),
        };
        return launch_app_with_path(&app, path);
    }
    let open = macos_command("open", "/usr/bin/open");
    Command::new(&open)
        .args(["-b", trimmed])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, Some(path)).with_detail(
                "The selected application could not be opened. Pick another app from Open With.",
            )
        })
}

/// macOS has no command-line Open With chooser; use the in-app chooser.
pub fn open_with_chooser(_path: &Path) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Use the in-app Open With chooser on macOS.",
    ))
}

// ---------------------------------------------------------------------------
// Custom context menu (same normalized verbs as the Linux adapter)
// ---------------------------------------------------------------------------

const VERB_OPEN: u32 = 1;
const VERB_OPEN_WITH: u32 = 2;
const VERB_SHOW_IN_FINDER: u32 = 3;
const VERB_GET_INFO: u32 = 4;

fn verb(id: u32, label: &str, canonical: Option<&str>) -> ShellVerb {
    ShellVerb {
        id,
        label: label.to_string(),
        is_separator: false,
        is_submenu: false,
        children: Vec::new(),
        disabled: false,
        checked: false,
        canonical: canonical.map(str::to_string),
        icon_data_url: None,
    }
}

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
        verb(VERB_OPEN, "Open", Some("open")),
        verb(VERB_OPEN_WITH, "Open With…", None),
        verb(VERB_SHOW_IN_FINDER, "Show in Finder", None),
        verb(VERB_GET_INFO, "Get Info", Some("properties")),
    ])
}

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
                    "No applications are available for this file type.",
                ))
            } else {
                Ok(())
            }
        }
        VERB_SHOW_IN_FINDER => {
            let open = macos_command("open", "/usr/bin/open");
            Command::new(&open)
                .arg("-R")
                .arg(target)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|error| KestrelError::from_io(&error, Some(target)))
        }
        VERB_GET_INFO => {
            let script = format!(
                "tell application \"Finder\" to open information window of (POSIX file \"{}\")",
                crate::pure::applescript_escape(&target.to_string_lossy())
            );
            let output = osascript(&script)?;
            if output.status.success() {
                Ok(())
            } else {
                Err(
                    KestrelError::from_io(&std::io::Error::other("osascript failed"), Some(target))
                        .with_detail(shorten_detail(&output_text(&output), 300)),
                )
            }
        }
        other => Err(KestrelError::invalid_input(format!(
            "Unknown macOS menu command id: {other}"
        ))),
    }
}

// ---------------------------------------------------------------------------
// Default open / URLs / OS clipboard / volume identity
// ---------------------------------------------------------------------------

pub fn open_with_default_app(path: &Path) -> Result<(), KestrelError> {
    open_command(path)
}

pub fn open_url(url: &str) -> Result<(), KestrelError> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(KestrelError::invalid_input(
            "Only http(s) and mailto links can be opened.",
        ));
    }
    open_url_command(trimmed)
}

/// Stable volume identifier for `path`: the `st_dev` of the nearest existing
/// ancestor (same convention as the Linux adapter).
pub fn volume_key(path: &Path) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mut current = Some(path);
        while let Some(candidate) = current {
            if let Ok(meta) = fs::metadata(candidate) {
                return format!("dev:{}", meta.dev());
            }
            current = candidate.parent();
        }
    }
    format!("path:{}", path.to_string_lossy())
}

#[cfg(target_os = "macos")]
mod mac_clipboard {
    use super::*;
    use kestrel_core::clipboard::file_uri_to_path;
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypeString, NSPasteboardWriting,
    };
    use objc2_foundation::{NSArray, NSString, NSURL};
    use std::sync::Mutex;

    static LAST_WRITE: Mutex<Option<(isize, ClipboardPayload)>> = Mutex::new(None);

    pub fn get() -> Result<ClipboardPayload, KestrelError> {
        let pasteboard = NSPasteboard::generalPasteboard();
        let change_count = pasteboard.changeCount();
        if let Ok(guard) = LAST_WRITE.lock() {
            if let Some((stored_count, payload)) = guard.as_ref() {
                if *stored_count == change_count {
                    return Ok(payload.clone());
                }
            }
        }
        // SAFETY: these are AppKit's constant pasteboard type strings.
        let file_url_type = unsafe { NSPasteboardTypeFileURL };
        // SAFETY: AppKit constant pasteboard type string.
        let string_type = unsafe { NSPasteboardTypeString };
        let mut paths: Vec<String> = Vec::new();
        if let Some(items) = pasteboard.pasteboardItems() {
            for item in items.iter() {
                if let Some(text) = item.stringForType(file_url_type) {
                    let raw = text.to_string();
                    if let Some(path) = file_uri_to_path(&raw) {
                        if !paths.contains(&path) {
                            paths.push(path);
                        }
                    }
                }
            }
        }
        if paths.is_empty() {
            if let Some(text) = pasteboard.stringForType(string_type) {
                for line in text.to_string().lines() {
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
            cut: false,
            internal: None,
        })
    }

    pub fn set(payload: &ClipboardPayload) -> Result<(), KestrelError> {
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();
        let items: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = payload
            .paths
            .iter()
            .map(|path| {
                let absolute = fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
                let text = absolute.to_string_lossy().to_string();
                let url = NSURL::fileURLWithPath(&NSString::from_str(&text));
                // NSURL conforms to NSPasteboardWriting.
                ProtocolObject::from_retained(url)
            })
            .collect();
        if !items.is_empty() {
            let array = NSArray::from_retained_slice(&items);
            let _ = pasteboard.writeObjects(&array);
        } else if let Some(internal) = payload.internal.as_deref() {
            // SAFETY: AppKit constant pasteboard type string.
            let string_type = unsafe { NSPasteboardTypeString };
            let _ = pasteboard.setString_forType(&NSString::from_str(internal), string_type);
        }
        let change_count = pasteboard.changeCount();
        if let Ok(mut guard) = LAST_WRITE.lock() {
            *guard = Some((change_count, payload.clone()));
        }
        Ok(())
    }
}

pub fn get_clipboard_payload() -> Result<ClipboardPayload, KestrelError> {
    #[cfg(target_os = "macos")]
    {
        mac_clipboard::get()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(KestrelError::unsupported(
            "macOS clipboard integration is only available on macOS.",
        ))
    }
}

pub fn set_clipboard_payload(payload: &ClipboardPayload) -> Result<(), KestrelError> {
    #[cfg(target_os = "macos")]
    {
        mac_clipboard::set(payload)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = payload;
        Err(KestrelError::unsupported(
            "macOS clipboard integration is only available on macOS.",
        ))
    }
}

// ---------------------------------------------------------------------------
// Helpers used by Phase 9/10
// ---------------------------------------------------------------------------
