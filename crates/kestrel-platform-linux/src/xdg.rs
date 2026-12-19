//! Linux XDG desktop services (Phase 9 item 9.14):
//! XDG base dirs, `user-dirs.dirs`, executable lookup, MIME/icon lookups,
//! robust `.desktop` parsing and safe Exec field-code launching, `gio`/portal
//! fallbacks, recent-files XBEL parsing, theme/font/accent detection and
//! Secret Service (`secret-tool`) keyring access.

use kestrel_core::{KestrelError, RecentDocument};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XdgDirs {
    pub home: PathBuf,
    pub data_home: PathBuf,
    pub config_home: PathBuf,
    pub cache_home: PathBuf,
    pub state_home: PathBuf,
    pub data_dirs: Vec<PathBuf>,
    pub config_dirs: Vec<PathBuf>,
}

fn split_path_list(value: &str) -> Vec<PathBuf> {
    value
        .split(':')
        .filter(|part| !part.is_empty())
        .map(PathBuf::from)
        .collect()
}

/// Resolves XDG dirs from an explicit environment map (pure/testable).
pub fn resolve_xdg_dirs_from(home: PathBuf, vars: &BTreeMap<String, String>) -> XdgDirs {
    let get = |key: &str| vars.get(key).map(String::as_str).filter(|v| !v.is_empty());
    let data_home = get("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local/share"));
    let config_home = get("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"));
    let cache_home = get("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".cache"));
    let state_home = get("XDG_STATE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local/state"));
    let data_dirs = get("XDG_DATA_DIRS")
        .map(split_path_list)
        .filter(|dirs| !dirs.is_empty())
        .unwrap_or_else(|| {
            vec![
                PathBuf::from("/usr/local/share"),
                PathBuf::from("/usr/share"),
            ]
        });
    let config_dirs = get("XDG_CONFIG_DIRS")
        .map(split_path_list)
        .filter(|dirs| !dirs.is_empty())
        .unwrap_or_else(|| vec![PathBuf::from("/etc/xdg")]);
    XdgDirs {
        home,
        data_home,
        config_home,
        cache_home,
        state_home,
        data_dirs,
        config_dirs,
    }
}

/// Resolves XDG dirs from the current process environment.
pub fn xdg_dirs() -> XdgDirs {
    let home = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"));
    let mut vars = BTreeMap::new();
    for key in [
        "XDG_DATA_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_STATE_HOME",
        "XDG_DATA_DIRS",
        "XDG_CONFIG_DIRS",
    ] {
        if let Ok(value) = std::env::var(key) {
            vars.insert(key.to_string(), value);
        }
    }
    resolve_xdg_dirs_from(home, &vars)
}

/// Parses `~/.config/user-dirs.dirs` overriding the XDG user directories.
#[allow(dead_code)]
pub fn parse_user_dirs(text: &str, home: &Path) -> HashMap<String, PathBuf> {
    let home_text = home.to_string_lossy();
    let mut map = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if !key.starts_with("XDG_") || !key.ends_with("_DIR") {
            continue;
        }
        let mut value = value.trim().trim_matches('"').to_string();
        if let Some(rest) = value.strip_prefix("$HOME") {
            value = format!("{home_text}{rest}");
        } else if let Some(rest) = value.strip_prefix("${HOME}") {
            value = format!("{home_text}{rest}");
        }
        if !value.is_empty() {
            map.insert(key.to_string(), PathBuf::from(value));
        }
    }
    map
}

/// Returns the user directory (e.g. `XDG_DOCUMENTS_DIR`) honoring user-dirs.dirs.
#[allow(dead_code)]
pub fn user_dir(key: &str, dirs: &XdgDirs) -> Option<PathBuf> {
    let text = fs::read_to_string(dirs.config_home.join("user-dirs.dirs")).ok();
    if let Some(text) = text {
        if let Some(path) = parse_user_dirs(&text, &dirs.home).remove(key) {
            return Some(path);
        }
    }
    let fallback = match key {
        "XDG_DESKTOP_DIR" => "Desktop",
        "XDG_DOWNLOAD_DIR" => "Downloads",
        "XDG_DOCUMENTS_DIR" => "Documents",
        "XDG_MUSIC_DIR" => "Music",
        "XDG_PICTURES_DIR" => "Pictures",
        "XDG_VIDEOS_DIR" => "Videos",
        "XDG_TEMPLATES_DIR" => "Templates",
        "XDG_PUBLICSHARE_DIR" => "Public",
        _ => return None,
    };
    Some(dirs.home.join(fallback))
}

/// Finds an executable on an explicit list of directories.
pub fn which_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    if name.contains('/') {
        let path = PathBuf::from(name);
        return is_executable_file(&path).then_some(path);
    }
    for dir in dirs {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    match fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111 != 0),
        Err(_) => false,
    }
}

/// Finds an executable on PATH.
pub fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    which_in(name, &dirs)
}

pub fn path_env_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default()
}

fn mime_from_extension(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "txt" | "log" | "md" | "rst" => "text/plain",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "tar" => "application/x-tar",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "avif" => "image/avif",
        "mp3" => "audio/mpeg",
        "wav" => "audio/x-wav",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "epub" => "application/epub+zip",
        "iso" => "application/x-cd-image",
        "sh" => "application/x-shellscript",
        "py" => "text/x-python",
        "rs" => "text/x-rust",
        "js" | "ts" | "tsx" | "jsx" => "text/plain",
        "exe" => "application/x-ms-dos-executable",
        "desktop" => "application/x-desktop",
        _ => "application/octet-stream",
    }
}

/// Determines MIME type using `xdg-mime` when available, falling back to a
/// built-in extension map (directory → `inode/directory`).
pub fn mime_type_for_path(path: &Path) -> String {
    if path.is_dir() {
        return "inode/directory".to_string();
    }
    if let Some(xdg_mime) = which("xdg-mime") {
        if let Ok(output) = Command::new(xdg_mime)
            .arg("query")
            .arg("filetype")
            .arg(path)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            if output.status.success() {
                let mime = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !mime.is_empty() && mime.contains('/') {
                    return mime;
                }
            }
        }
    }
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default();
    if ext.is_empty() {
        // Best-effort magic sniff for common text files.
        if let Ok(bytes) = fs::read(path).map(|b| b.into_iter().take(512).collect::<Vec<u8>>()) {
            if !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok() {
                return "text/plain".to_string();
            }
        }
        return "application/octet-stream".to_string();
    }
    mime_from_extension(ext).to_string()
}

// ---------------------------------------------------------------------------
// .desktop entries
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopEntry {
    pub desktop_id: String,
    pub path: Option<PathBuf>,
    pub name: String,
    pub generic_name: Option<String>,
    pub exec: String,
    pub icon: Option<String>,
    pub try_exec: Option<String>,
    pub entry_type: String,
    pub terminal: bool,
    pub no_display: bool,
    pub hidden: bool,
    pub only_show_in: Vec<String>,
    pub not_show_in: Vec<String>,
    pub mime_types: Vec<String>,
    pub categories: Vec<String>,
    pub working_dir: Option<String>,
}

fn unescape_desktop_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('s') => out.push(' '),
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn locale_candidates(locale: Option<&str>) -> Vec<String> {
    let Some(locale) = locale.filter(|l| !l.is_empty() && *l != "C" && *l != "POSIX") else {
        return Vec::new();
    };
    let base = locale.split('.').next().unwrap_or(locale);
    let mut out = Vec::new();
    if base.contains('@') {
        out.push(locale.to_string());
        out.push(base.to_string());
        let lang = base.split('_').next().unwrap_or(base).to_string();
        if !out.contains(&lang) {
            out.push(lang);
        }
    } else if base.contains('_') {
        let lang = base.split('_').next().unwrap_or(base);
        out.push(format!("{base}@modifier"));
        out.push(base.to_string());
        out.push(lang.to_string());
    } else {
        out.push(locale.to_string());
    }
    out
}

pub fn parse_desktop_entry_text(
    text: &str,
    desktop_id: &str,
    locale: Option<&str>,
) -> Option<DesktopEntry> {
    let mut in_entry = false;
    let mut raw: HashMap<String, String> = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_entry {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        raw.insert(key.trim().to_string(), value.trim().to_string());
    }
    let get = |key: &str| raw.get(key).map(|v| unescape_desktop_string(v));
    let entry_type = get("Type").unwrap_or_default();
    if entry_type != "Application" {
        return None;
    }
    let exec = get("Exec")?;
    if exec.trim().is_empty() {
        return None;
    }
    let mut name = None;
    for candidate in locale_candidates(locale) {
        if let Some(value) = raw
            .get(&format!("Name[{candidate}]"))
            .map(|v| unescape_desktop_string(v))
            .filter(|v| !v.is_empty())
        {
            name = Some(value);
            break;
        }
    }
    let name = name.or_else(|| get("Name"))?;
    if name.trim().is_empty() {
        return None;
    }
    let split_list = |key: &str| -> Vec<String> {
        raw.get(key)
            .map(|value| {
                value
                    .split(';')
                    .map(str::trim)
                    .filter(|part| !part.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    };
    Some(DesktopEntry {
        desktop_id: desktop_id.to_string(),
        path: None,
        name,
        generic_name: get("GenericName"),
        exec,
        icon: get("Icon"),
        try_exec: get("TryExec"),
        entry_type,
        terminal: get("Terminal")
            .map(|v| v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        no_display: get("NoDisplay")
            .map(|v| v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        hidden: get("Hidden")
            .map(|v| v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        only_show_in: split_list("OnlyShowIn"),
        not_show_in: split_list("NotShowIn"),
        mime_types: split_list("MimeType")
            .into_iter()
            .map(|m| m.to_ascii_lowercase())
            .collect(),
        categories: split_list("Categories"),
        working_dir: get("Path"),
    })
}

/// Loads a `.desktop` file from disk.
pub fn load_desktop_entry(path: &Path, locale: Option<&str>) -> Option<DesktopEntry> {
    let text = fs::read_to_string(path).ok()?;
    let id = path.file_name()?.to_string_lossy().to_string();
    let mut entry = parse_desktop_entry_text(&text, &id, locale)?;
    entry.path = Some(path.to_path_buf());
    Some(entry)
}

/// Checks OnlyShowIn/NotShowIn against `XDG_CURRENT_DESKTOP`.
pub fn desktop_entry_visible(entry: &DesktopEntry, current_desktop: Option<&str>) -> bool {
    if entry.hidden || entry.no_display {
        return false;
    }
    let desktops: Vec<String> = current_desktop
        .unwrap_or_default()
        .split(':')
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect();
    let contains = |list: &[String]| {
        list.iter()
            .any(|item| desktops.iter().any(|d| d.eq_ignore_ascii_case(item)))
    };
    if !entry.only_show_in.is_empty() && !contains(&entry.only_show_in) {
        return false;
    }
    if contains(&entry.not_show_in) {
        return false;
    }
    true
}

fn entry_is_launchable(entry: &DesktopEntry, path_dirs: &[PathBuf]) -> bool {
    if let Some(try_exec) = &entry.try_exec {
        if !try_exec.trim().is_empty() && which_in(try_exec.trim(), path_dirs).is_none() {
            return false;
        }
    }
    let program = first_exec_token(&entry.exec).unwrap_or_default();
    !program.is_empty() && which_in(&program, path_dirs).is_some()
}

fn first_exec_token(exec: &str) -> Option<String> {
    tokenize_exec(exec).ok()?.into_iter().next()
}

/// Enumerates user applications from XDG application dirs (deduped by id,
/// respecting NoDisplay/Hidden/OnlyShowIn/TryExec).
pub fn list_applications(
    dirs: &XdgDirs,
    locale: Option<&str>,
    current_desktop: Option<&str>,
) -> Vec<DesktopEntry> {
    let path_dirs = path_env_dirs();
    let mut seen = HashMap::<String, bool>::new();
    let mut apps = Vec::new();
    let mut app_dirs = vec![dirs.data_home.join("applications")];
    app_dirs.extend(dirs.data_dirs.iter().map(|dir| dir.join("applications")));
    for dir in app_dirs {
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        let mut files: Vec<PathBuf> = read_dir
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("desktop"))
            .collect();
        files.sort();
        for file in files {
            let id = file
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if seen.contains_key(&id) {
                continue;
            }
            let Some(entry) = load_desktop_entry(&file, locale) else {
                continue;
            };
            seen.insert(id, true);
            if desktop_entry_visible(&entry, current_desktop)
                && entry_is_launchable(&entry, &path_dirs)
            {
                apps.push(entry);
            }
        }
    }
    apps
}

/// Applications registered for a MIME type (MimeType= declarations), optionally
/// ordered by mimeapps.list defaults/added associations.
pub fn applications_for_mime(
    dirs: &XdgDirs,
    mime: &str,
    locale: Option<&str>,
    current_desktop: Option<&str>,
) -> Vec<DesktopEntry> {
    let mime = mime.trim().to_ascii_lowercase();
    let apps = list_applications(dirs, locale, current_desktop);
    let mut ordered_ids: Vec<String> = Vec::new();
    let mut add = |id: String| {
        if !id.is_empty() && !ordered_ids.contains(&id) {
            ordered_ids.push(id);
        }
    };
    // Explicit defaults/added associations from user then system dirs.
    let mut config_paths = vec![dirs.config_home.join("mimeapps.list")];
    config_paths.extend(dirs.config_dirs.iter().map(|d| d.join("mimeapps.list")));
    config_paths.extend(
        dirs.data_dirs
            .iter()
            .map(|d| d.join("applications/mimeapps.list")),
    );
    for file in &config_paths {
        if let Ok(text) = fs::read_to_string(file) {
            if let Some(ids) = mimeapps_list_ids(&text, "Default Applications", &mime) {
                for id in ids {
                    add(id);
                }
            }
        }
    }
    for file in &config_paths {
        if let Ok(text) = fs::read_to_string(file) {
            if let Some(ids) = mimeapps_list_ids(&text, "Added Associations", &mime) {
                for id in ids {
                    add(id);
                }
            }
        }
    }
    let mut out = Vec::new();
    let mut used = Vec::new();
    for id in ordered_ids {
        if let Some(app) = apps.iter().find(|app| app.desktop_id == id) {
            if !used.contains(&id) {
                used.push(id);
                out.push(app.clone());
            }
        }
    }
    for app in apps {
        if !used.contains(&app.desktop_id) && app.mime_types.iter().any(|m| m == &mime) {
            used.push(app.desktop_id.clone());
            out.push(app);
        }
    }
    out
}

/// Reads a `[section]` association list for a MIME key from a mimeapps.list.
pub fn mimeapps_list_ids(text: &str, section: &str, mime: &str) -> Option<Vec<String>> {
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
                return Some(
                    value
                        .split(';')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect(),
                );
            }
        }
    }
    None
}

/// Returns the first default handler for `mime` from XDG mimeapps files.
pub fn default_handler_for_mime(dirs: &XdgDirs, mime: &str) -> Option<String> {
    for file in [
        dirs.config_home.join("mimeapps.list"),
        dirs.data_home.join("applications/mimeapps.list"),
    ] {
        if let Ok(text) = fs::read_to_string(&file) {
            if let Some(ids) = mimeapps_list_ids(&text, "Default Applications", mime) {
                if let Some(first) = ids.into_iter().next() {
                    return Some(first);
                }
            }
        }
    }
    for dir in dirs.config_dirs.iter().chain(dirs.data_dirs.iter()) {
        for rel in [
            "mimeapps.list",
            "applications/mimeapps.list",
            "applications/defaults.list",
        ] {
            let file = dir.join(rel);
            if let Ok(text) = fs::read_to_string(&file) {
                if rel.ends_with("defaults.list") {
                    for line in text.lines() {
                        if let Some((key, value)) = line.split_once('=') {
                            if key.trim().eq_ignore_ascii_case(mime) {
                                if let Some(first) =
                                    value.split(';').map(str::trim).find(|s| !s.is_empty())
                                {
                                    return Some(first.to_string());
                                }
                            }
                        }
                    }
                } else if let Some(ids) = mimeapps_list_ids(&text, "Default Applications", mime) {
                    if let Some(first) = ids.into_iter().next() {
                        return Some(first);
                    }
                }
            }
        }
    }
    None
}

/// Rewrites `[Default Applications]` in a mimeapps.list text so `mime` maps to
/// `desktop_id` (or removes the entry when `None`). Pure/testable default-fm helper.
pub fn set_mimeapps_default(text: &str, mime: &str, desktop_id: Option<&str>) -> String {
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let mut section_start: Option<usize> = None;
    let mut section_end = lines.len();
    let mut found_line: Option<usize> = None;
    let mut index = 0;
    while index < lines.len() {
        let trimmed = lines[index].trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if trimmed == "[Default Applications]" {
                section_start = Some(index);
                section_end = lines.len();
            } else if section_start.is_some() && section_end == lines.len() {
                section_end = index;
            }
        }
        index += 1;
    }
    if let Some(start) = section_start {
        for (offset, line) in lines[start + 1..section_end].iter().enumerate() {
            let trimmed = line.trim();
            if let Some((key, value)) = trimmed.split_once('=') {
                if key.trim().eq_ignore_ascii_case(mime) {
                    found_line = Some(start + 1 + offset);
                    let first = value.split(';').map(str::trim).find(|s| !s.is_empty());
                    let _ = first;
                    break;
                }
            }
        }
    }
    match (found_line, desktop_id) {
        (Some(line_index), Some(id)) => {
            lines[line_index] = format!("{mime}={id};");
        }
        (Some(line_index), None) => {
            lines.remove(line_index);
        }
        (None, Some(id)) => {
            let new_line = format!("{mime}={id};");
            if let Some(start) = section_start {
                // Insert after existing keys within the section (or right after header).
                let mut insert_at = start + 1;
                while insert_at < section_end && !lines[insert_at].trim().is_empty() {
                    insert_at += 1;
                }
                lines.insert(insert_at, new_line);
            } else {
                if !lines.is_empty() && !lines.last().map(|l| l.trim().is_empty()).unwrap_or(false)
                {
                    lines.push(String::new());
                }
                lines.push("[Default Applications]".to_string());
                lines.push(new_line);
            }
        }
        (None, None) => {}
    }
    let mut out = lines.join("\n");
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

// ---------------------------------------------------------------------------
// Exec tokenization / field codes / launching
// ---------------------------------------------------------------------------

/// Splits an Exec value honoring double/single quotes and backslash escapes.
pub fn tokenize_exec(exec: &str) -> Result<Vec<String>, KestrelError> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut has_token = false;
    let mut chars = exec.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(active) => {
                if ch == active {
                    quote = None;
                } else if ch == '\\' && active == '"' {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                } else {
                    current.push(ch);
                }
            }
            None => match ch {
                '"' | '\'' => {
                    quote = Some(ch);
                    has_token = true;
                }
                '\\' => {
                    if let Some(next) = chars.next() {
                        current.push(next);
                        has_token = true;
                    }
                }
                c if c.is_whitespace() => {
                    if has_token {
                        tokens.push(std::mem::take(&mut current));
                        has_token = false;
                    }
                }
                other => {
                    current.push(other);
                    has_token = true;
                }
            },
        }
    }
    if quote.is_some() {
        return Err(KestrelError::invalid_input(
            "Desktop entry Exec has an unterminated quote.",
        ));
    }
    if has_token {
        tokens.push(current);
    }
    Ok(tokens)
}

pub struct ExecContext<'a> {
    pub name: &'a str,
    pub icon: Option<&'a str>,
    pub desktop_path: Option<&'a Path>,
    pub files: &'a [PathBuf],
    pub uris: &'a [String],
}

/// Expands desktop Exec field codes safely without involving a shell.
pub fn expand_exec(exec: &str, ctx: &ExecContext<'_>) -> Result<Vec<String>, KestrelError> {
    let tokens = tokenize_exec(exec)?;
    let mut out: Vec<String> = Vec::new();
    let file_strings: Vec<String> = ctx.files.iter().map(|p| p.display().to_string()).collect();
    let push_with_fields = |target: &mut Vec<String>, token: &str| {
        // Deprecated field codes expand to empty.
        if token == "%d"
            || token == "%D"
            || token == "%n"
            || token == "%N"
            || token == "%v"
            || token == "%m"
        {
            return;
        }
        if token == "%i" {
            if let Some(icon) = ctx.icon.filter(|i| !i.is_empty()) {
                target.push("--icon".to_string());
                target.push(icon.to_string());
            }
            return;
        }
        let mut expanded = String::new();
        let mut chars = token.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch != '%' {
                expanded.push(ch);
                continue;
            }
            match chars.next() {
                Some('%') => expanded.push('%'),
                Some('f') | Some('u') => {
                    if let Some(first) = file_strings.first().or_else(|| ctx.uris.first()) {
                        expanded.push_str(first);
                    }
                }
                Some('F') | Some('U') => {
                    let list: Vec<&String> = if !file_strings.is_empty() {
                        file_strings.iter().collect()
                    } else {
                        ctx.uris.iter().collect()
                    };
                    for (i, value) in list.iter().enumerate() {
                        if i > 0 {
                            target.push(value.to_string());
                        }
                    }
                    expanded.push_str(list.first().map(|s| s.as_str()).unwrap_or(""));
                }
                Some('c') => expanded.push_str(ctx.name),
                Some('k') => {
                    if let Some(path) = ctx.desktop_path {
                        expanded.push_str(&path.display().to_string());
                    }
                }
                Some(other) => {
                    // Unknown field code: drop it.
                    let _ = other;
                }
                None => expanded.push('%'),
            }
        }
        if !expanded.is_empty() {
            target.push(expanded);
        }
    };
    for token in tokens {
        if token == "%i" {
            push_with_fields(&mut out, &token);
            continue;
        }
        // If a token contains %F/%U alongside other text, keep the text on the
        // first expansion and append remaining list entries as extra args.
        if token.contains("%F") || token.contains("%U") {
            let list: Vec<String> = if !file_strings.is_empty() {
                file_strings.clone()
            } else {
                ctx.uris.to_vec()
            };
            let mut first = token.clone();
            let code = if token.contains("%F") { "%F" } else { "%U" };
            first = first.replace(code, list.first().cloned().unwrap_or_default().as_str());
            let mut temp = Vec::new();
            push_with_fields(&mut temp, &first);
            out.extend(temp);
            for extra in list.iter().skip(1) {
                out.push(extra.clone());
            }
            continue;
        }
        let before = out.len();
        push_with_fields(&mut out, &token);
        let _ = before;
    }
    Ok(out)
}

/// Launches a parsed `.desktop` entry with one or more paths using safe arg arrays.
pub fn launch_desktop_entry(entry: &DesktopEntry, paths: &[PathBuf]) -> Result<(), KestrelError> {
    let path_dirs = path_env_dirs();
    if let Some(try_exec) = &entry.try_exec {
        if !try_exec.trim().is_empty() && which_in(try_exec.trim(), &path_dirs).is_none() {
            return Err(KestrelError::not_found(format!(
                "Required executable '{}' is not installed.",
                try_exec
            )));
        }
    }
    let uris: Vec<String> = paths
        .iter()
        .map(|p| format!("file://{}", p.display()))
        .collect();
    let ctx = ExecContext {
        name: &entry.name,
        icon: entry.icon.as_deref(),
        desktop_path: entry.path.as_deref(),
        files: paths,
        uris: &uris,
    };
    let args = expand_exec(&entry.exec, &ctx)?;
    let Some((program, rest)) = args.split_first() else {
        return Err(KestrelError::invalid_input(
            "The desktop entry has an empty Exec command.",
        ));
    };
    let resolved = which_in(program, &path_dirs)
        .or_else(|| {
            let path = PathBuf::from(program);
            is_executable_file(&path).then_some(path)
        })
        .ok_or_else(|| {
            KestrelError::not_found(format!("Application '{program}' is not available."))
        })?;
    let mut command = Command::new(&resolved);
    command
        .args(rest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(workdir) = entry.working_dir.as_deref().filter(|w| !w.is_empty()) {
        if Path::new(workdir).is_dir() {
            command.current_dir(workdir);
        }
    } else if let Some(parent) = paths.first().and_then(|p| p.parent()) {
        if parent.is_dir() {
            command.current_dir(parent);
        }
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(&resolved)))
}

/// Launches a desktop application id (e.g. `org.gnome.Nautilus.desktop`).
pub fn launch_desktop_id(desktop_id: &str, paths: &[PathBuf]) -> Result<(), KestrelError> {
    let dirs = xdg_dirs();
    let locale = std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LC_MESSAGES"))
        .or_else(|_| std::env::var("LANG"))
        .ok();
    for dir in std::iter::once(&dirs.data_home).chain(dirs.data_dirs.iter()) {
        let candidate = dir.join("applications").join(desktop_id);
        if candidate.is_file() {
            if let Some(entry) = load_desktop_entry(&candidate, locale.as_deref()) {
                return launch_desktop_entry(&entry, paths);
            }
        }
    }
    Err(KestrelError::not_found(format!(
        "The application '{desktop_id}' is not installed."
    )))
}

// ---------------------------------------------------------------------------
// Default handler lookup & launches (gio / portal fallback)
// ---------------------------------------------------------------------------

pub fn open_path_with_gio(dirs: &XdgDirs, path: &Path) -> Result<(), KestrelError> {
    let mime = mime_type_for_path(path);
    let uris = vec![format!("file://{}", path.display())];
    let files = vec![path.to_path_buf()];
    if let Some(handler) = default_handler_for_mime(dirs, &mime) {
        let locale = std::env::var("LC_ALL")
            .or_else(|_| std::env::var("LC_MESSAGES"))
            .or_else(|_| std::env::var("LANG"))
            .ok();
        for dir in std::iter::once(&dirs.data_home).chain(dirs.data_dirs.iter()) {
            let candidate = dir.join("applications").join(&handler);
            if candidate.is_file() {
                if let Some(entry) = load_desktop_entry(&candidate, locale.as_deref()) {
                    if entry.mime_types.iter().any(|m| m == &mime) || entry.mime_types.is_empty() {
                        let ctx = ExecContext {
                            name: &entry.name,
                            icon: entry.icon.as_deref(),
                            desktop_path: entry.path.as_deref(),
                            files: &files,
                            uris: &uris,
                        };
                        if let Ok(args) = expand_exec(&entry.exec, &ctx) {
                            if let Some((program, rest)) = args.split_first() {
                                if let Some(resolved) = which(program) {
                                    let mut command = Command::new(resolved);
                                    command
                                        .args(rest)
                                        .stdin(Stdio::null())
                                        .stdout(Stdio::null())
                                        .stderr(Stdio::null());
                                    if let Some(parent) = path.parent() {
                                        command.current_dir(parent);
                                    }
                                    if command.spawn().is_ok() {
                                        return Ok(());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(gio) = which("gio") {
        let status = Command::new(gio)
            .arg("open")
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if let Ok(status) = status {
            if status.success() {
                return Ok(());
            }
        }
    }
    // Portal OpenURI then xdg-open fallback.
    if open_uri_portal(&format!("file://{}", path.display())).is_ok() {
        return Ok(());
    }
    crate::open_with_default_app(path)
}

pub fn gdbus_args_open_uri(uri: &str) -> Vec<String> {
    vec![
        "call".into(),
        "--session".into(),
        "--dest".into(),
        "org.freedesktop.portal.Desktop".into(),
        "--object-path".into(),
        "/org/freedesktop/portal/desktop".into(),
        "--method".into(),
        "org.freedesktop.portal.OpenURI.OpenURI".into(),
        "".into(),
        uri.into(),
        "{}".into(),
    ]
}

/// Opens a URI through xdg-desktop-portal best-effort, falling back to `xdg-open`.
pub fn open_uri_portal(uri: &str) -> Result<(), KestrelError> {
    if let Some(gdbus) = which("gdbus") {
        let status = Command::new(gdbus)
            .args(gdbus_args_open_uri(uri))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if let Ok(status) = status {
            if status.success() {
                return Ok(());
            }
        }
    }
    crate::open_url(uri)
}

pub fn escape_gvariant_text(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace('\n', " ")
}

pub fn gdbus_args_notification(title: &str, body: &str) -> Vec<String> {
    let payload = format!(
        "{{'title': <'{}'>, 'body': <'{}'>, 'markup': <false>}}",
        escape_gvariant_text(title),
        escape_gvariant_text(body)
    );
    vec![
        "call".into(),
        "--session".into(),
        "--dest".into(),
        "org.freedesktop.portal.Desktop".into(),
        "--object-path".into(),
        "/org/freedesktop/portal/desktop".into(),
        "--method".into(),
        "org.freedesktop.portal.Notification.AddNotification".into(),
        "kestrel".into(),
        payload,
    ]
}

// ---------------------------------------------------------------------------
// Recent files (XBEL)
// ---------------------------------------------------------------------------

fn xml_unescape(value: &str) -> String {
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(byte) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn attr_value(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let rest = &tag[start..];
    let end = rest.find('"')?;
    Some(xml_unescape(&rest[..end]))
}

fn parse_iso_ms(value: &str) -> Option<i64> {
    // Parses YYYY-MM-DDTHH:MM:SS(.fff)?Z (UTC).
    let trimmed = value.trim();
    if trimmed.len() < 19 {
        return None;
    }
    let year: i64 = trimmed.get(0..4)?.parse().ok()?;
    let month: i64 = trimmed.get(5..7)?.parse().ok()?;
    let day: i64 = trimmed.get(8..10)?.parse().ok()?;
    let hour: i64 = trimmed.get(11..13)?.parse().ok()?;
    let minute: i64 = trimmed.get(14..16)?.parse().ok()?;
    let second: i64 = trimmed.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days since 1970-01-01 (civil-from-days algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let millis = days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000;
    let frac = trimmed
        .get(19..)
        .and_then(|rest| rest.strip_prefix('.'))
        .map(|rest| {
            rest.chars()
                .take_while(|c| c.is_ascii_digit())
                .take(3)
                .collect::<String>()
        })
        .and_then(|digits| {
            if digits.is_empty() {
                Some(0)
            } else {
                let padded = format!("{digits:0<3}");
                padded.parse::<i64>().ok()
            }
        })
        .unwrap_or(0);
    Some(millis + frac)
}

/// Parses freedesktop recent-files XBEL content into normalized entries.
pub fn parse_recent_xbel(text: &str) -> Vec<RecentDocument> {
    let mut docs = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("<bookmark ") {
        rest = &rest[start..];
        let Some(gt) = rest.find('>') else {
            break;
        };
        let open_tag = &rest[..=gt];
        let after = &rest[gt + 1..];
        let close = after.find("</bookmark>").unwrap_or(after.len());
        let body = &after[..close];
        rest = &after[close..];
        let Some(href) = attr_value(open_tag, "href") else {
            continue;
        };
        if !href.starts_with("file://") {
            continue;
        }
        let raw_path = percent_decode(href.trim_start_matches("file://"));
        if raw_path.is_empty() {
            continue;
        }
        let path = PathBuf::from(&raw_path);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| raw_path.clone());
        let title = body
            .find("<title>")
            .and_then(|s| {
                let inner = &body[s + 7..];
                inner
                    .find("</title>")
                    .map(|e| xml_unescape(inner[..e].trim()))
            })
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| name.clone());
        let mime = attr_value(body, "type")
            .or_else(|| {
                body.find("mime:mime-type")
                    .and_then(|s| attr_value(&body[s..], "type"))
            })
            .unwrap_or_default();
        let modified = attr_value(open_tag, "modified")
            .or_else(|| attr_value(open_tag, "visited"))
            .and_then(|v| parse_iso_ms(&v));
        let app_name = body
            .find("<bookmark:application")
            .and_then(|s| attr_value(&body[s..], "name"));
        docs.push(RecentDocument {
            path: raw_path,
            name: title,
            mime,
            modified_ms: modified,
            app_name,
        });
    }
    docs
}

pub fn read_recent_documents(dirs: &XdgDirs) -> Vec<RecentDocument> {
    let path = dirs.data_home.join("recently-used.xbel");
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut docs = parse_recent_xbel(&text);
    docs.retain(|doc| Path::new(&doc.path).exists());
    docs.sort_by_key(|doc| std::cmp::Reverse(doc.modified_ms));
    docs.truncate(100);
    docs
}

// ---------------------------------------------------------------------------
// GTK settings / theme / accent / fonts
// ---------------------------------------------------------------------------

pub fn parse_gsettings_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let value = trimmed
        .strip_prefix('\'')
        .and_then(|v| v.strip_suffix('\''))?;
    Some(value.to_string())
}

pub fn parse_gsettings_color_scheme(raw: &str) -> Option<bool> {
    let value = parse_gsettings_value(raw)?;
    Some(value == "prefer-dark")
}

pub fn accent_hex_from_name(name: &str) -> Option<&'static str> {
    Some(match name.trim().to_ascii_lowercase().as_str() {
        "blue" => "#3584e4",
        "teal" => "#2190a4",
        "green" => "#3a944a",
        "yellow" => "#c88800",
        "orange" => "#ed5b00",
        "red" => "#e62d42",
        "pink" => "#d56199",
        "purple" => "#9141ac",
        "slate" => "#6f8396",
        _ => return None,
    })
}

fn gsettings_get(schema: &str, key: &str) -> Option<String> {
    let gsettings = which("gsettings")?;
    let output = Command::new(gsettings)
        .args(["get", schema, key])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

pub fn parse_kde_kdeglobals(text: &str) -> (Option<String>, Option<String>) {
    let mut in_general = false;
    let mut in_colors = false;
    let mut scheme = None;
    let mut accent = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_general = line == "[General]";
            in_colors = line.starts_with("[Colors:Selection]");
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if in_general && key.trim() == "ColorScheme" {
            scheme = Some(value.trim().to_string());
        }
        if in_colors && key.trim() == "BackgroundNormal" {
            let parts: Vec<u8> = value
                .split(',')
                .filter_map(|p| p.trim().parse::<u8>().ok())
                .collect();
            if parts.len() >= 3 {
                accent = Some(format!("#{:02x}{:02x}{:02x}", parts[0], parts[1], parts[2]));
            }
        }
    }
    (scheme, accent)
}

pub fn gtk_theme_dark(theme: &str) -> bool {
    let lower = theme.to_ascii_lowercase();
    lower.contains("dark") || lower.contains("black")
}

/// Detects Linux system appearance from gsettings/KDE config/GTK env.
pub fn detect_system_appearance() -> kestrel_core::SystemAppearance {
    let dirs = xdg_dirs();
    let color_scheme = gsettings_get("org.gnome.desktop.interface", "color-scheme");
    let gtk_theme = gsettings_get("org.gnome.desktop.interface", "gtk-theme");
    let accent_name = gsettings_get("org.gnome.desktop.interface", "accent-color");
    let font_name = gsettings_get("org.gnome.desktop.interface", "font-name");
    let contrast = gsettings_get("org.gnome.desktop.interface", "contrast");
    let kde_text = fs::read_to_string(dirs.config_home.join("kdeglobals")).unwrap_or_default();
    let (kde_scheme, kde_accent) = parse_kde_kdeglobals(&kde_text);
    let gtk_env = std::env::var("GTK_THEME").ok();
    let mut dark = color_scheme
        .as_deref()
        .and_then(parse_gsettings_color_scheme)
        .unwrap_or(false);
    let mut theme_source = "gsettings";
    if color_scheme.is_none() {
        theme_source = if !kde_text.is_empty() {
            "kde"
        } else {
            "environment"
        };
        dark = kde_scheme
            .as_deref()
            .map(gtk_theme_dark_or_scheme)
            .unwrap_or(false)
            || gtk_theme
                .as_deref()
                .and_then(parse_gsettings_value)
                .map(|t| gtk_theme_dark(&t))
                .unwrap_or(false)
            || gtk_env.as_deref().map(gtk_theme_dark).unwrap_or(false);
    }
    let high_contrast = contrast
        .as_deref()
        .and_then(parse_gsettings_value)
        .map(|v| v == "high")
        .unwrap_or(false)
        || gtk_theme
            .as_deref()
            .and_then(parse_gsettings_value)
            .map(|t| t.to_ascii_lowercase().contains("highcontrast"))
            .unwrap_or(false)
        || gtk_env
            .as_deref()
            .map(|t| t.to_ascii_lowercase().contains("highcontrast"))
            .unwrap_or(false);
    let accent = accent_name
        .as_deref()
        .and_then(parse_gsettings_value)
        .and_then(|name| accent_hex_from_name(&name).map(str::to_string))
        .or_else(|| kde_accent.clone());
    let accent_source = if accent.is_some() {
        "gsettings-or-kde"
    } else {
        ""
    };
    let font_family = font_name
        .as_deref()
        .and_then(parse_gsettings_value)
        .map(|v| v.split_whitespace().next().unwrap_or("").to_string())
        .filter(|v| !v.is_empty())
        .or_else(|| {
            let gtk3 = fs::read_to_string(dirs.config_home.join("gtk-3.0/settings.ini")).ok()?;
            gtk3.lines()
                .find_map(|line| line.trim().strip_prefix("gtk-font-name="))
                .and_then(|v| v.split_whitespace().next().map(str::to_string))
        });
    kestrel_core::SystemAppearance {
        dark,
        high_contrast,
        accent_color: accent,
        font_family,
        theme_source: theme_source.to_string(),
        accent_source: accent_source.to_string(),
    }
}

fn gtk_theme_dark_or_scheme(value: &str) -> bool {
    gtk_theme_dark(value)
}

// ---------------------------------------------------------------------------
// Secret Service keyring via secret-tool
// ---------------------------------------------------------------------------

pub fn secret_tool_args_store(label: &str, key: &str) -> Vec<String> {
    vec![
        "store".into(),
        format!("--label={label}"),
        "service".into(),
        "kestrel".into(),
        "key".into(),
        key.into(),
    ]
}

pub fn secret_tool_args_lookup(key: &str) -> Vec<String> {
    vec![
        "lookup".into(),
        "service".into(),
        "kestrel".into(),
        "key".into(),
        key.into(),
    ]
}

pub fn secret_tool_args_delete(key: &str) -> Vec<String> {
    vec![
        "clear".into(),
        "service".into(),
        "kestrel".into(),
        "key".into(),
        key.into(),
    ]
}

fn secret_tool() -> Option<PathBuf> {
    which("secret-tool")
}

pub fn secret_store(key: &str, value: &str) -> Result<(), KestrelError> {
    let Some(tool) = secret_tool() else {
        return Err(KestrelError::unsupported(
            "Secret Service keyring is unavailable: install libsecret (secret-tool).",
        ));
    };
    let label = format!("Kestrel: {key}");
    let mut child = Command::new(&tool)
        .args(secret_tool_args_store(&label, key))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| KestrelError::from_io(&error, Some(&tool)))?;
    use std::io::Write;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(value.as_bytes());
    }
    let status = child
        .wait()
        .map_err(|error| KestrelError::from_io(&error, Some(&tool)))?;
    if status.success() {
        Ok(())
    } else {
        Err(KestrelError::internal(
            "Secret Service keyring refused to store the secret.",
        ))
    }
}

pub fn secret_lookup(key: &str) -> Result<Option<String>, KestrelError> {
    let Some(tool) = secret_tool() else {
        return Ok(None);
    };
    let output = Command::new(&tool)
        .args(secret_tool_args_lookup(key))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&tool)))?;
    if !output.status.success() {
        return Ok(None);
    }
    let mut text = String::from_utf8_lossy(&output.stdout).to_string();
    if text.ends_with('\n') {
        text.pop();
    }
    Ok((!text.is_empty()).then_some(text))
}

pub fn secret_delete(key: &str) -> Result<(), KestrelError> {
    let Some(tool) = secret_tool() else {
        return Err(KestrelError::unsupported(
            "Secret Service keyring is unavailable: install libsecret (secret-tool).",
        ));
    };
    let status = Command::new(&tool)
        .args(secret_tool_args_delete(key))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|error| KestrelError::from_io(&error, Some(&tool)))?;
    if status.success() || status.code() == Some(1) {
        Ok(())
    } else {
        Err(KestrelError::internal(
            "Secret Service keyring refused to delete the secret.",
        ))
    }
}

// ---------------------------------------------------------------------------
// Lua-free helpers for tests
// ---------------------------------------------------------------------------

#[allow(dead_code)]
pub fn sample_recent_for_tests() -> Vec<RecentDocument> {
    parse_recent_xbel(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<xbel version="1.0">
  <bookmark href="file:///home/user/My%20Notes.txt" added="2026-01-01T10:00:00Z" modified="2026-01-02T11:30:00.250Z" visited="2026-01-02T11:30:00Z">
    <title>My Notes</title>
    <info><metadata owner="http://freedesktop.org">
      <mime:mime-type type="text/plain"/>
      <bookmark:applications><bookmark:application name="Text Editor" exec="&apos;gedit %u&apos;"/></bookmark:applications>
    </metadata></info>
  </bookmark>
</xbel>"#,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn resolves_xdg_base_dirs_and_overrides() {
        let home = PathBuf::from("/home/test");
        let mut vars = BTreeMap::new();
        vars.insert(
            "XDG_DATA_DIRS".to_string(),
            "/opt/share:/usr/share".to_string(),
        );
        let dirs = resolve_xdg_dirs_from(home.clone(), &vars);
        assert_eq!(dirs.data_home, home.join(".local/share"));
        assert_eq!(dirs.config_home, home.join(".config"));
        assert_eq!(dirs.cache_home, home.join(".cache"));
        assert_eq!(dirs.state_home, home.join(".local/state"));
        assert_eq!(
            dirs.data_dirs,
            vec![PathBuf::from("/opt/share"), PathBuf::from("/usr/share")]
        );
        assert_eq!(dirs.config_dirs, vec![PathBuf::from("/etc/xdg")]);
        vars.insert("XDG_DATA_HOME".into(), "/data".into());
        vars.insert("XDG_CONFIG_DIRS".into(), "/sys1:/sys2".into());
        let dirs = resolve_xdg_dirs_from(home, &vars);
        assert_eq!(dirs.data_home, PathBuf::from("/data"));
        assert_eq!(
            dirs.config_dirs,
            vec![PathBuf::from("/sys1"), PathBuf::from("/sys2")]
        );
    }

    #[test]
    fn parses_user_dirs_with_home_expansion() {
        let map = parse_user_dirs(
            "# comment\nXDG_DESKTOP_DIR=\"$HOME/Desktop\"\nXDG_DOCUMENTS_DIR=\"$HOME/Docs\"\nXDG_MUSIC_DIR=\"${HOME}/My Music\"\nBOGUS=x\n",
            Path::new("/home/u"),
        );
        assert_eq!(
            map.get("XDG_DESKTOP_DIR"),
            Some(&PathBuf::from("/home/u/Desktop"))
        );
        assert_eq!(
            map.get("XDG_DOCUMENTS_DIR"),
            Some(&PathBuf::from("/home/u/Docs"))
        );
        assert_eq!(
            map.get("XDG_MUSIC_DIR"),
            Some(&PathBuf::from("/home/u/My Music"))
        );
        assert!(!map.contains_key("BOGUS"));
    }

    #[test]
    fn parses_localized_desktop_entries_and_visibility() {
        let text = r#"[Desktop Entry]
Type=Application
Name=Editor
Name[de]=Editor DE
Name[de_DE]=Editor DE DE
Name[fr]=Éditeur
GenericName=Text Editor
Exec=editor --new-window %U
Icon=editor-icon
TryExec=editor
Terminal=false
NoDisplay=false
OnlyShowIn=GNOME;KDE;
Categories=Utility;TextEditor;
MimeType=text/plain;text/markdown;
"#;
        let entry = parse_desktop_entry_text(text, "editor.desktop", Some("de_DE.UTF-8")).unwrap();
        assert_eq!(entry.name, "Editor DE DE");
        assert_eq!(entry.exec, "editor --new-window %U");
        assert_eq!(entry.mime_types, vec!["text/plain", "text/markdown"]);
        assert_eq!(entry.categories, vec!["Utility", "TextEditor"]);
        assert!(desktop_entry_visible(&entry, Some("ubuntu:GNOME")));
        assert!(!desktop_entry_visible(&entry, Some("XFCE")));
        let fallback = parse_desktop_entry_text(text, "editor.desktop", Some("ja_JP")).unwrap();
        assert_eq!(fallback.name, "Editor");
        let hidden = parse_desktop_entry_text(
            "[Desktop Entry]\nType=Application\nName=Hidden\nExec=hidden\nNoDisplay=true\n",
            "hidden.desktop",
            None,
        )
        .unwrap();
        assert!(!desktop_entry_visible(&hidden, Some("GNOME")));
        let link = parse_desktop_entry_text(
            "[Desktop Entry]\nType=Link\nName=Link\nURL=file:///tmp\n",
            "link.desktop",
            None,
        );
        assert!(link.is_none());
    }

    #[test]
    fn tokenizes_and_expands_exec_field_codes_safely() {
        assert_eq!(
            tokenize_exec("\"My App\" --flag 'two words'").unwrap(),
            vec!["My App", "--flag", "two words"]
        );
        assert!(tokenize_exec("\"unterminated").is_err());
        let files = vec![PathBuf::from("/tmp/a b.txt"), PathBuf::from("/tmp/c.txt")];
        let ctx = ExecContext {
            name: "My App",
            icon: Some("app-icon"),
            desktop_path: Some(Path::new("/usr/share/applications/app.desktop")),
            files: &files,
            uris: &[],
        };
        let expanded = expand_exec(
            "app --open %f --all %F --name %c --icon %i --file %k 100%%",
            &ctx,
        )
        .unwrap();
        assert_eq!(expanded[0], "app");
        assert!(expanded.contains(&"/tmp/a b.txt".to_string()));
        assert!(expanded.contains(&"/tmp/c.txt".to_string()));
        assert!(expanded.contains(&"My App".to_string()));
        assert!(expanded.contains(&"--icon".to_string()));
        assert!(expanded.contains(&"app-icon".to_string()));
        assert!(expanded.contains(&"100%".to_string()));
        // %i with no icon emits nothing; deprecated codes drop.
        let ctx_no_icon = ExecContext {
            name: "App",
            icon: None,
            desktop_path: None,
            files: &files,
            uris: &[],
        };
        assert_eq!(
            expand_exec("app %i %d %n", &ctx_no_icon).unwrap(),
            vec!["app"]
        );
    }

    #[test]
    fn updates_mimeapps_default_associations() {
        let text = "[Default Applications]\ntext/plain=gedit.desktop;\n\n[Added Associations]\ntext/plain=gedit.desktop;code.desktop;\n";
        let updated = set_mimeapps_default(text, "inode/directory", Some("kestrel.desktop"));
        assert!(updated.contains("inode/directory=kestrel.desktop;"));
        assert!(updated.contains("[Added Associations]"));
        let replaced = set_mimeapps_default(&updated, "inode/directory", Some("nautilus.desktop"));
        assert!(replaced.contains("inode/directory=nautilus.desktop;"));
        assert!(!replaced.contains("kestrel.desktop"));
        let removed = set_mimeapps_default(&replaced, "inode/directory", None);
        assert!(!removed.contains("inode/directory="));
        let empty = set_mimeapps_default("", "inode/directory", Some("kestrel.desktop"));
        assert_eq!(
            empty,
            "[Default Applications]\ninode/directory=kestrel.desktop;\n"
        );
    }

    #[test]
    fn parses_recent_xbel_documents() {
        let docs = parse_recent_xbel(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<xbel version="1.0">
  <bookmark href="file:///home/user/My%20Notes.txt" added="2026-01-01T10:00:00Z" modified="2026-01-02T11:30:00.250Z" visited="2026-01-02T11:30:00Z">
    <title>My &amp; Notes</title>
    <info><metadata owner="http://freedesktop.org">
      <mime:mime-type type="text/plain"/>
      <bookmark:applications><bookmark:application name="Text Editor" exec="x"/></bookmark:applications>
    </metadata></info>
  </bookmark>
  <bookmark href="https://example.com/not-a-file" added="2026-01-01T10:00:00Z"><title>Web</title></bookmark>
</xbel>"#,
        );
        assert_eq!(docs.len(), 1);
        let doc = &docs[0];
        assert_eq!(doc.path, "/home/user/My Notes.txt");
        assert_eq!(doc.name, "My & Notes");
        assert_eq!(doc.mime, "text/plain");
        assert_eq!(doc.app_name.as_deref(), Some("Text Editor"));
        assert!(doc.modified_ms.unwrap() > 1_767_000_000_000);
    }

    #[test]
    fn parses_theme_accent_and_font_settings() {
        assert_eq!(
            parse_gsettings_value("'prefer-dark'\n"),
            Some("prefer-dark".into())
        );
        assert_eq!(parse_gsettings_value("uint32 1"), None);
        assert_eq!(parse_gsettings_color_scheme("'prefer-dark'"), Some(true));
        assert_eq!(parse_gsettings_color_scheme("'default'"), Some(false));
        assert_eq!(accent_hex_from_name("purple"), Some("#9141ac"));
        assert_eq!(accent_hex_from_name("nonsense"), None);
        assert!(gtk_theme_dark("Adwaita-dark"));
        assert!(!gtk_theme_dark("Adwaita"));
        let (scheme, accent) = parse_kde_kdeglobals(
            "[General]\nColorScheme=BreezeDark\n[Colors:Selection]\nBackgroundNormal=12,34,56\n",
        );
        assert_eq!(scheme.as_deref(), Some("BreezeDark"));
        assert_eq!(accent.as_deref(), Some("#0c2238"));
    }

    #[test]
    fn builds_secret_tool_and_gdbus_arguments_without_shell() {
        assert_eq!(
            secret_tool_args_store("Kestrel: key", "key"),
            vec![
                "store",
                "--label=Kestrel: key",
                "service",
                "kestrel",
                "key",
                "key"
            ]
        );
        assert_eq!(
            secret_tool_args_lookup("k"),
            vec!["lookup", "service", "kestrel", "key", "k"]
        );
        assert_eq!(
            secret_tool_args_delete("k"),
            vec!["clear", "service", "kestrel", "key", "k"]
        );
        let args = gdbus_args_notification("Title's", "line1\nline2\\");
        assert_eq!(args[0], "call");
        assert!(args
            .iter()
            .any(|a| a == "org.freedesktop.portal.Notification.AddNotification"));
        let payload = args.last().unwrap();
        assert!(payload.contains("Title\\'s"));
        assert!(!payload.contains('\n'));
        let open = gdbus_args_open_uri("file:///tmp/a%20b");
        assert!(open
            .iter()
            .any(|a| a == "org.freedesktop.portal.OpenURI.OpenURI"));
    }

    #[test]
    fn finds_executables_on_explicit_path() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("fake-terminal");
        fs::write(&exe, "#!/bin/sh\n").unwrap();
        let mut perms = fs::metadata(&exe).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&exe, perms).unwrap();
        let dirs = vec![dir.path().to_path_buf(), PathBuf::from("/nonexistent")];
        assert_eq!(which_in("fake-terminal", &dirs), Some(exe));
        assert!(which_in("missing-terminal", &dirs).is_none());
    }
}
