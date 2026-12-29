//! Platform-aware local path rules and standard user folders (Phase 2 items
//! 2.01, 2.02, 2.18).
//!
//! The functions are pure with respect to the filesystem (no I/O beyond reading
//! environment variables or XDG config text) so they can be unit tested on both
//! Windows and Linux.

use crate::error::{ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};
use std::path::Path;
#[cfg(target_os = "linux")]
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardLocation {
    /// Stable id: home, desktop, documents, downloads, pictures, music, videos.
    pub id: String,
    pub label: String,
    pub path: String,
}

/// Environment abstraction so standard-location resolution is testable.
pub trait EnvLookup {
    fn var(&self, name: &str) -> Option<String>;
    fn read_text(&self, path: &Path) -> Option<String>;
}

pub struct RealEnv;

impl EnvLookup for RealEnv {
    fn var(&self, name: &str) -> Option<String> {
        std::env::var(name).ok().filter(|value| !value.is_empty())
    }

    fn read_text(&self, path: &Path) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }
}

/// Returns the current user's home directory from the environment.
pub fn home_dir() -> Option<String> {
    home_dir_with(&RealEnv)
}

pub fn home_dir_with(env: &dyn EnvLookup) -> Option<String> {
    #[cfg(windows)]
    {
        env.var("USERPROFILE").or_else(|| {
            let drive = env.var("HOMEDRIVE")?;
            let path = env.var("HOMEPATH")?;
            Some(format!("{drive}{path}"))
        })
    }
    #[cfg(not(windows))]
    {
        env.var("HOME")
    }
}

fn is_windows_style() -> bool {
    cfg!(windows)
}

fn decode_file_uri(uri: &str) -> Result<String, KestrelError> {
    crate::file_uri::file_uri_to_local_path(uri)
        .ok_or_else(|| KestrelError::invalid_input("Not a file URI."))
}

fn expand_tilde(input: &str, env: &dyn EnvLookup) -> Result<String, KestrelError> {
    if input == "~" {
        return home_dir_with(env).ok_or_else(|| {
            KestrelError::new(
                ErrorCode::NotFound,
                "The home folder could not be resolved.",
            )
        });
    }
    if let Some(rest) = input
        .strip_prefix("~/")
        .or_else(|| input.strip_prefix("~\\"))
    {
        let home = home_dir_with(env).ok_or_else(|| {
            KestrelError::new(
                ErrorCode::NotFound,
                "The home folder could not be resolved.",
            )
        })?;
        let sep = if is_windows_style() { "\\" } else { "/" };
        return Ok(format!(
            "{}{}{}",
            home.trim_end_matches(['/', '\\']),
            sep,
            rest
        ));
    }
    Ok(input.to_string())
}

#[cfg(windows)]
fn expand_env_vars(input: &str, env: &dyn EnvLookup) -> String {
    if !input.contains('%') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        if let Some(end) = after.find('%') {
            let name = &after[..end];
            if let Some(value) = env.var(name) {
                out.push_str(&value);
                rest = &after[end + 1..];
                continue;
            }
        }
        out.push('%');
        rest = after;
    }
    out.push_str(rest);
    out
}

#[cfg(not(windows))]
fn expand_env_vars(input: &str, _env: &dyn EnvLookup) -> String {
    input.to_string()
}

fn normalize_windows(input: &str) -> String {
    let mut path = input.replace('/', "\\");
    // Strip extended-length prefixes when the short form is equivalent.
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        path = format!(r"\\{rest}");
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
            path = rest.to_string();
        }
    }
    // Uppercase drive letter.
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let upper = bytes[0].to_ascii_uppercase();
        let mut rebuilt = String::with_capacity(path.len());
        rebuilt.push(upper as char);
        rebuilt.push_str(&path[1..]);
        path = rebuilt;
    }
    // Collapse duplicate separators, except a leading UNC prefix.
    let is_unc = path.starts_with(r"\\");
    let prefix = if is_unc { r"\\" } else { "" };
    let body = if is_unc { &path[2..] } else { path.as_str() };
    let mut collapsed = String::with_capacity(path.len());
    let mut last_sep = false;
    for ch in body.chars() {
        if ch == '\\' {
            if !last_sep && !collapsed.is_empty() {
                collapsed.push(ch);
            } else if !last_sep && collapsed.is_empty() && is_unc {
                // handled by prefix
            }
            last_sep = true;
        } else {
            collapsed.push(ch);
            last_sep = false;
        }
    }
    let mut out = format!("{prefix}{collapsed}");
    // Strip a trailing slash unless it is a drive root (C:\) or UNC share root.
    let trailing_ok = out.len() == 3 && out.as_bytes()[1] == b':' && out.as_bytes()[2] == b'\\';
    if !trailing_ok && out.ends_with('\\') {
        out.pop();
    }
    // UNC share root \\server\share\ -> \\server\share
    if out.starts_with(r"\\") && out.ends_with('\\') {
        while out.ends_with('\\') && out.matches('\\').count() > 2 {
            out.pop();
        }
    }
    out
}

fn normalize_unix(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_slash = false;
    for ch in input.chars() {
        if ch == '/' {
            if !last_slash {
                out.push(ch);
            }
            last_slash = true;
        } else {
            out.push(ch);
            last_slash = false;
        }
    }
    if out.len() > 1 && out.ends_with('/') {
        out.pop();
    }
    if out.is_empty() {
        "/".to_string()
    } else {
        out
    }
}

/// Normalizes user-entered path text into a canonical local path string.
///
/// * Accepts `~`, `file://` URIs, forward slashes on Windows, `%VAR%` on Windows.
/// * Rejects empty input, NUL bytes, and whitespace-only text.
pub fn normalize_local_path(input: &str) -> Result<String, KestrelError> {
    normalize_local_path_with(input, &RealEnv)
}

pub fn normalize_local_path_with(input: &str, env: &dyn EnvLookup) -> Result<String, KestrelError> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(KestrelError::invalid_input("Enter a folder path."));
    }
    if trimmed.contains('\0') {
        return Err(KestrelError::invalid_input(
            "A path cannot contain NUL characters.",
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    let expanded = if lower.starts_with("file://") {
        decode_file_uri(trimmed)?
    } else {
        trimmed.to_string()
    };
    let expanded = expand_env_vars(&expanded, env);
    let expanded = expand_tilde(&expanded, env)?;
    let normalized = if cfg!(windows) {
        normalize_windows(&expanded)
    } else {
        normalize_unix(&expanded)
    };
    if normalized.is_empty() {
        return Err(KestrelError::invalid_input("Enter a folder path."));
    }
    Ok(normalized)
}

/// Returns the parent folder of a local path, or `None` at a filesystem root.
pub fn local_parent(path: &str) -> Option<String> {
    let normalized = if cfg!(windows) {
        normalize_windows(path)
    } else {
        normalize_unix(path)
    };
    let parent = Path::new(&normalized).parent()?;
    let parent_str = parent.to_string_lossy().to_string();
    if parent_str.is_empty() || parent_str == normalized {
        return None;
    }
    // Windows: parent of "C:\" is None; parent of "C:\foo" is "C:\".
    if cfg!(windows) && parent_str == r"\\" {
        return None;
    }
    Some(parent_str)
}

/// Human-readable display name for a local path (root labels for roots).
pub fn display_name_for_path(path: &str) -> String {
    let normalized = if cfg!(windows) {
        normalize_windows(path)
    } else {
        normalize_unix(path)
    };
    let path_ref = Path::new(&normalized);
    if let Some(name) = path_ref.file_name() {
        let text = name.to_string_lossy().to_string();
        if !text.is_empty() {
            return text;
        }
    }
    #[cfg(windows)]
    {
        let bytes = normalized.as_bytes();
        if bytes.len() == 3 && bytes[1] == b':' && bytes[2] == b'\\' {
            return normalized.clone();
        }
        if normalized.starts_with(r"\\") {
            return normalized.trim_end_matches('\\').to_string();
        }
    }
    normalized
}

/// Validates that a single path component is safe to join under a directory.
/// Validates a single file/folder name against platform rules. `is_windows`
/// is parameterized so Windows rules are unit-tested on Unix hosts too.
pub fn validate_name_for(name: &str, is_windows: bool) -> Result<(), KestrelError> {
    if name.is_empty() {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name cannot be empty.",
        ));
    }
    if name == "." || name == ".." {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name is reserved.",
        ));
    }
    if name.contains('\0') || name.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name contains an invalid character.",
        ));
    }
    if name.contains(['/', '\\']) {
        return Err(KestrelError::new(
            ErrorCode::NameInvalid,
            "The name contains a path separator.",
        ));
    }
    if is_windows {
        if name
            .chars()
            .any(|ch| ch < '\u{20}' || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "The name contains characters that are not allowed on Windows.",
            ));
        }
        if name.ends_with(' ') || name.ends_with('.') {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "Windows names cannot end with a space or a period.",
            ));
        }
        let stem = name.split('.').next().unwrap_or(name).to_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.len() == 4
                && stem.as_bytes()[3].is_ascii_digit()
                && stem.as_bytes()[3] != b'0');
        if reserved {
            return Err(KestrelError::new(
                ErrorCode::NameInvalid,
                "The name is reserved on Windows.",
            ));
        }
        if name.encode_utf16().count() > 255 {
            return Err(KestrelError::new(
                ErrorCode::NameTooLong,
                "The name is too long.",
            ));
        }
    } else if name.len() > 255 {
        return Err(KestrelError::new(
            ErrorCode::NameTooLong,
            "The name is too long.",
        ));
    }
    Ok(())
}

/// Validates a child name using the rules of the host platform.
pub fn validate_child_name(name: &str) -> Result<(), KestrelError> {
    validate_name_for(name, cfg!(windows))
}

#[cfg(target_os = "linux")]
fn default_xdg_user_dirs(env: &dyn EnvLookup) -> Vec<StandardLocation> {
    let home = home_dir_with(env).unwrap_or_else(|| "/".to_string());
    let home = home.trim_end_matches('/').to_string();
    let join = |name: &str| format!("{home}/{name}");
    vec![
        StandardLocation {
            id: "desktop".into(),
            label: "Desktop".into(),
            path: join("Desktop"),
        },
        StandardLocation {
            id: "documents".into(),
            label: "Documents".into(),
            path: join("Documents"),
        },
        StandardLocation {
            id: "downloads".into(),
            label: "Downloads".into(),
            path: join("Downloads"),
        },
        StandardLocation {
            id: "pictures".into(),
            label: "Pictures".into(),
            path: join("Pictures"),
        },
        StandardLocation {
            id: "music".into(),
            label: "Music".into(),
            path: join("Music"),
        },
        StandardLocation {
            id: "videos".into(),
            label: "Videos".into(),
            path: join("Videos"),
        },
    ]
}

#[cfg(target_os = "linux")]
fn parse_xdg_user_dirs(text: &str, home: &str) -> Vec<(String, String)> {
    let mut result: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some(rest) = line.strip_prefix("XDG_") else {
            continue;
        };
        let Some((key, value)) = rest.split_once('=') else {
            continue;
        };
        let id = match key {
            "DESKTOP_DIR" => "desktop",
            "DOCUMENTS_DIR" => "documents",
            "DOWNLOAD_DIR" => "downloads",
            "PICTURES_DIR" => "pictures",
            "MUSIC_DIR" => "music",
            "VIDEOS_DIR" => "videos",
            _ => continue,
        };
        let value = value.trim().trim_matches('"');
        let value = if let Some(rel) = value.strip_prefix("$HOME/") {
            format!("{home}/{rel}")
        } else if value == "$HOME" {
            home.to_string()
        } else {
            value.to_string()
        };
        if !value.is_empty() {
            result.push((id.to_string(), value));
        }
    }
    result
}

/// Standard user locations in sidebar/home order.
#[cfg(windows)]
pub fn standard_locations() -> Vec<StandardLocation> {
    standard_locations_with(&RealEnv)
}

#[cfg(not(windows))]
pub fn standard_locations() -> Vec<StandardLocation> {
    standard_locations_with(&RealEnv)
}

pub fn standard_locations_with(env: &dyn EnvLookup) -> Vec<StandardLocation> {
    let home = home_dir_with(env).unwrap_or_default();
    let mut locations = vec![StandardLocation {
        id: "home".into(),
        label: "Home".into(),
        path: home.clone(),
    }];
    #[cfg(windows)]
    {
        let join = |name: &str| {
            if home.is_empty() {
                name.to_string()
            } else {
                format!(r"{}\{}", home.trim_end_matches('\\'), name)
            }
        };
        locations.extend([
            StandardLocation {
                id: "desktop".into(),
                label: "Desktop".into(),
                path: join("Desktop"),
            },
            StandardLocation {
                id: "documents".into(),
                label: "Documents".into(),
                path: join("Documents"),
            },
            StandardLocation {
                id: "downloads".into(),
                label: "Downloads".into(),
                path: join("Downloads"),
            },
            StandardLocation {
                id: "pictures".into(),
                label: "Pictures".into(),
                path: join("Pictures"),
            },
            StandardLocation {
                id: "music".into(),
                label: "Music".into(),
                path: join("Music"),
            },
            StandardLocation {
                id: "videos".into(),
                label: "Videos".into(),
                path: join("Videos"),
            },
        ]);
    }
    #[cfg(target_os = "macos")]
    {
        let home = home.trim_end_matches('/').to_string();
        let join = |name: &str| format!("{home}/{name}");
        locations.extend([
            StandardLocation {
                id: "desktop".into(),
                label: "Desktop".into(),
                path: join("Desktop"),
            },
            StandardLocation {
                id: "documents".into(),
                label: "Documents".into(),
                path: join("Documents"),
            },
            StandardLocation {
                id: "downloads".into(),
                label: "Downloads".into(),
                path: join("Downloads"),
            },
            StandardLocation {
                id: "pictures".into(),
                label: "Pictures".into(),
                path: join("Pictures"),
            },
            StandardLocation {
                id: "music".into(),
                label: "Music".into(),
                path: join("Music"),
            },
            StandardLocation {
                id: "videos".into(),
                label: "Movies".into(),
                path: join("Movies"),
            },
        ]);
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let mut dirs = default_xdg_user_dirs(env);
        let config_home = env
            .var("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(format!("{}/.config", home.trim_end_matches('/'))));
        if let Some(text) = env.read_text(&config_home.join("user-dirs.dirs")) {
            let overrides = parse_xdg_user_dirs(&text, &home);
            for (id, path) in overrides {
                if let Some(existing) = dirs.iter_mut().find(|item| item.id == id) {
                    existing.path = path;
                }
            }
        }
        locations.extend(dirs);
    }
    locations
}

/// Finds a standard location by id (home, desktop, documents, downloads, pictures, music, videos).
pub fn standard_location(id: &str) -> Option<StandardLocation> {
    let id = id.to_ascii_lowercase();
    standard_locations()
        .into_iter()
        .find(|location| location.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;

    struct FakeEnv {
        vars: HashMap<String, String>,
        files: HashMap<PathBuf, String>,
    }

    impl FakeEnv {
        fn new(vars: &[(&str, &str)]) -> Self {
            Self {
                vars: vars
                    .iter()
                    .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
                    .collect(),
                files: HashMap::new(),
            }
        }
        #[cfg(target_os = "linux")]
        fn with_file(mut self, path: &str, text: &str) -> Self {
            self.files.insert(PathBuf::from(path), text.to_string());
            self
        }
    }

    impl EnvLookup for FakeEnv {
        fn var(&self, name: &str) -> Option<String> {
            self.vars.get(name).cloned()
        }
        fn read_text(&self, path: &Path) -> Option<String> {
            self.files.get(path).cloned()
        }
    }

    #[test]
    fn rejects_empty_and_nul_inputs() {
        assert_eq!(
            normalize_local_path("   ").unwrap_err().code,
            ErrorCode::InvalidInput
        );
        assert_eq!(
            normalize_local_path("C:\\bad\0name").unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn expands_tilde_and_file_uris() {
        let env = FakeEnv::new(&[("HOME", "/home/rajat"), ("USERPROFILE", r"C:\Users\Rajat")]);
        #[cfg(not(windows))]
        {
            assert_eq!(normalize_local_path_with("~", &env).unwrap(), "/home/rajat");
            assert_eq!(
                normalize_local_path_with("~/Documents/notes", &env).unwrap(),
                "/home/rajat/Documents/notes"
            );
            assert_eq!(
                normalize_local_path_with("file:///home/rajat/My%20Docs", &env).unwrap(),
                "/home/rajat/My Docs"
            );
        }
        #[cfg(windows)]
        {
            assert_eq!(
                normalize_local_path_with("~", &env).unwrap(),
                r"C:\Users\Rajat"
            );
            assert_eq!(
                normalize_local_path_with(r"~/Documents\notes", &env).unwrap(),
                r"C:\Users\Rajat\Documents\notes"
            );
            assert_eq!(
                normalize_local_path_with("file:///C:/Users/Rajat/My%20Docs", &env).unwrap(),
                r"C:\Users\Rajat\My Docs"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn normalizes_windows_paths() {
        assert_eq!(
            normalize_local_path("c:/users/rajat/").unwrap(),
            r"C:\users\rajat"
        );
        assert_eq!(normalize_local_path(r"C:\").unwrap(), r"C:\");
        assert_eq!(
            normalize_local_path(r"C:\Users\\Rajat\\Docs").unwrap(),
            r"C:\Users\Rajat\Docs"
        );
        assert_eq!(
            normalize_local_path(r"\\?\C:\long\path").unwrap(),
            r"C:\long\path"
        );
        assert_eq!(
            normalize_local_path(r"\\?\UNC\server\share\file").unwrap(),
            r"\\server\share\file"
        );
        assert_eq!(
            normalize_local_path(r"\\server\share\").unwrap(),
            r"\\server\share"
        );
        let env = FakeEnv::new(&[("USERPROFILE", r"C:\Users\Rajat")]);
        assert_eq!(
            normalize_local_path_with(r"%USERPROFILE%\Documents", &env).unwrap(),
            r"C:\Users\Rajat\Documents"
        );
        assert_eq!(
            normalize_local_path_with(r"%UNKNOWN_VAR%\x", &env).unwrap(),
            r"%UNKNOWN_VAR%\x"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn normalizes_unix_paths() {
        assert_eq!(
            normalize_local_path("/home//rajat///docs/").unwrap(),
            "/home/rajat/docs"
        );
        assert_eq!(normalize_local_path("/").unwrap(), "/");
        assert_eq!(
            normalize_local_path("/home/rajat/./docs").unwrap(),
            "/home/rajat/./docs"
        );
    }

    #[test]
    fn parent_and_display_name_rules() {
        #[cfg(windows)]
        {
            assert_eq!(
                local_parent(r"C:\Users\Rajat"),
                Some(r"C:\Users".to_string())
            );
            assert_eq!(local_parent(r"C:\Users"), Some(r"C:\".to_string()));
            assert_eq!(local_parent(r"C:\"), None);
            assert_eq!(display_name_for_path(r"C:\Users\Rajat"), "Rajat");
            assert_eq!(display_name_for_path(r"C:\"), r"C:\");
        }
        #[cfg(not(windows))]
        {
            assert_eq!(local_parent("/home/rajat"), Some("/home".to_string()));
            assert_eq!(local_parent("/home"), Some("/".to_string()));
            assert_eq!(local_parent("/"), None);
            assert_eq!(display_name_for_path("/home/rajat"), "rajat");
            assert_eq!(display_name_for_path("/"), "/");
        }
    }

    #[test]
    fn child_name_validation_rejects_traversal_and_invalid_names() {
        assert!(validate_child_name("notes.txt").is_ok());
        for bad in ["", ".", "..", "a/b", r"a\b", "a\0b", "bad\nname"] {
            assert!(
                validate_child_name(bad).is_err(),
                "{bad:?} should be rejected"
            );
        }
        // Colon and reserved device names follow the target platform rules.
        assert!(validate_name_for("a:b", false).is_ok());
        assert!(validate_name_for("a:b", true).is_err());
        for reserved in ["CON", "con.txt", "COM1", "LPT9.log"] {
            assert!(validate_name_for(reserved, false).is_ok());
            assert!(validate_name_for(reserved, true).is_err());
        }
        assert!(validate_name_for("COM0.log", true).is_ok());
        assert!(validate_name_for("trailing.", true).is_err());
        assert!(validate_name_for("trailing ", true).is_err());
        assert!(validate_name_for(&"x".repeat(256), false).is_err());
    }

    #[test]
    fn standard_locations_include_expected_ids() {
        let locations = standard_locations();
        let ids: Vec<&str> = locations.iter().map(|l| l.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "home",
                "desktop",
                "documents",
                "downloads",
                "pictures",
                "music",
                "videos"
            ]
        );
        assert!(locations.iter().all(|l| !l.path.is_empty()));
        assert!(standard_location("Documents").is_some());
        assert!(standard_location("nope").is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_standard_locations_use_finder_folders() {
        let env = FakeEnv::new(&[("HOME", "/Users/rajat")]);
        let locations = standard_locations_with(&env);
        let by_id = |id: &str| {
            locations
                .iter()
                .find(|l| l.id == id)
                .map(|l| l.path.as_str())
                .unwrap()
        };
        assert_eq!(by_id("home"), "/Users/rajat");
        assert_eq!(by_id("documents"), "/Users/rajat/Documents");
        assert_eq!(by_id("videos"), "/Users/rajat/Movies");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_xdg_user_dirs_override_defaults() {
        let env = FakeEnv::new(&[("HOME", "/home/rajat")]).with_file(
            "/home/rajat/.config/user-dirs.dirs",
            "# comment\nXDG_DESKTOP_DIR=\"$HOME/Bureau\"\nXDG_DOWNLOAD_DIR=\"/data/dl\"\n",
        );
        let locations = standard_locations_with(&env);
        let desktop = locations.iter().find(|l| l.id == "desktop").unwrap();
        assert_eq!(desktop.path, "/home/rajat/Bureau");
        let downloads = locations.iter().find(|l| l.id == "downloads").unwrap();
        assert_eq!(downloads.path, "/data/dl");
        let documents = locations.iter().find(|l| l.id == "documents").unwrap();
        assert_eq!(documents.path, "/home/rajat/Documents");
    }
}
