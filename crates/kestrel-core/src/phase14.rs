//! Phase 14 shared DTOs and pure helpers: deferred providers (portable
//! devices, Windows Libraries, external index connectors) and path alias
//! expansion for the address bar.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableDeviceInfo {
    pub id: String,
    pub name: String,
    /// `mtp` | `gphoto` | `portable` | `other`
    pub kind: String,
    pub detail: String,
    /// Shell namespace / GVFS path usable with the system file manager.
    pub path: String,
    pub can_browse: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryInfo {
    pub id: String,
    pub name: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIndexConnector {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIndexItem {
    pub path: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIndexResult {
    pub connector: String,
    pub query: String,
    pub items: Vec<ExternalIndexItem>,
    pub took_ms: u64,
    pub warnings: Vec<String>,
}

/// Environment variables that may be expanded inside address-bar input.
/// Sensitive variables (tokens, secrets) are deliberately excluded.
pub const PATH_ENV_ALLOWLIST: &[&str] = &[
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "USER",
    "USERNAME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
];

/// Resolves a `shell:` alias into a canonical location key: `home`,
/// `desktop`, `documents`, `downloads`, `computer` or `network`.
pub fn resolve_shell_alias(input: &str) -> Option<String> {
    let trimmed = input.trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("shell:")?
        .trim_end_matches('\\')
        .trim_end_matches('/');
    let mapped = match rest {
        "" | "profile" | "usersfilesfolder" | "home" => "home",
        "desktop" | "desktopdirectory" => "desktop",
        "personal" | "documents" | "mydocuments" => "documents",
        "downloads" | "{374de290-123f-4565-9164-39c4925e467b}" => "downloads",
        "thispc" | "mycomputerfolder" | "computer" => "computer",
        "network" | "networkplaces" | "networkneighborhood" => "network",
        _ => return None,
    };
    Some(mapped.to_string())
}

/// Expands `%VAR%`, `$VAR` and `${VAR}` segments for allowlisted environment
/// variables. Returns `None` when nothing was expanded.
pub fn expand_env_vars<F>(input: &str, get_env: F) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    if !input.contains('%') && !input.contains('$') {
        return None;
    }
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut index = 0usize;
    let mut expanded = false;
    while index < chars.len() {
        let ch = chars[index];
        if ch == '%' {
            if let Some(close) = chars[index + 1..].iter().position(|c| *c == '%') {
                let name: String = chars[index + 1..index + 1 + close].iter().collect();
                if is_allowed_env(&name) {
                    if let Some(value) = get_env(&name).filter(|value| !value.is_empty()) {
                        out.push_str(&value);
                        index += close + 2;
                        expanded = true;
                        continue;
                    }
                }
            }
        } else if ch == '$' {
            if chars.get(index + 1) == Some(&'{') {
                if let Some(close) = chars[index + 2..].iter().position(|c| *c == '}') {
                    let name: String = chars[index + 2..index + 2 + close].iter().collect();
                    if is_allowed_env(&name) {
                        if let Some(value) = get_env(&name).filter(|value| !value.is_empty()) {
                            out.push_str(&value);
                            index += close + 3;
                            expanded = true;
                            continue;
                        }
                    }
                }
            } else {
                let mut end = index + 1;
                while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_')
                {
                    end += 1;
                }
                if end > index + 1 {
                    let name: String = chars[index + 1..end].iter().collect();
                    if is_allowed_env(&name) {
                        if let Some(value) = get_env(&name).filter(|value| !value.is_empty()) {
                            out.push_str(&value);
                            index = end;
                            expanded = true;
                            continue;
                        }
                    }
                }
            }
        }
        out.push(ch);
        index += 1;
    }
    expanded.then_some(out)
}

fn is_allowed_env(name: &str) -> bool {
    PATH_ENV_ALLOWLIST
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(name))
        || name.eq_ignore_ascii_case("SystemDrive")
}

fn xml_unescape(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn first_tag(content: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = content.find(&open)? + open.len();
    let end = content[start..].find(&close)? + start;
    Some(xml_unescape(content[start..end].trim()))
}

fn all_tags(content: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(found) = content[cursor..].find(&open) {
        let start = cursor + found + open.len();
        let Some(end_found) = content[start..].find(&close) else {
            break;
        };
        let end = start + end_found;
        out.push(xml_unescape(content[start..end].trim()));
        cursor = end + close.len();
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[index + 1..index + 3]) {
                if let Ok(value) = u8::from_str_radix(hex, 16) {
                    out.push(value);
                    index += 3;
                    continue;
                }
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn file_url_to_path(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("file://") {
        return None;
    }
    let rest = &url["file://".len()..];
    // file:///C:/Users -> strip leading slash before drive letter.
    let decoded = percent_decode(rest);
    let bytes = decoded.as_bytes();
    if bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        return Some(decoded[1..].replace('/', "\\"));
    }
    if decoded.starts_with('/') {
        return Some(decoded);
    }
    None
}

/// Parses a Windows `.library-ms` XML document into a [`LibraryInfo`]. Pure so
/// both platforms and unit tests can exercise it.
pub fn parse_library_ms(content: &str, id: &str) -> Option<LibraryInfo> {
    let name = first_tag(content, "name").unwrap_or_else(|| id.to_string());
    let mut paths: Vec<String> = all_tags(content, "url")
        .iter()
        .filter_map(|url| file_url_to_path(url))
        .collect();
    paths.sort();
    paths.dedup();
    Some(LibraryInfo {
        id: id.to_string(),
        name,
        paths,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_aliases_and_env_expansion() {
        assert_eq!(
            resolve_shell_alias("shell:Downloads").as_deref(),
            Some("downloads")
        );
        assert_eq!(
            resolve_shell_alias("SHELL:ThisPC").as_deref(),
            Some("computer")
        );
        assert_eq!(
            resolve_shell_alias("shell:Personal").as_deref(),
            Some("documents")
        );
        assert_eq!(resolve_shell_alias("shell:Unknown").as_deref(), None);
        let get = |name: &str| match name {
            "HOME" => Some("/home/alice".to_string()),
            "USERPROFILE" => Some("C:\\Users\\alice".to_string()),
            "SECRET_TOKEN" => Some("nope".to_string()),
            _ => None,
        };
        assert_eq!(
            expand_env_vars("$HOME/Documents", get).as_deref(),
            Some("/home/alice/Documents")
        );
        assert_eq!(
            expand_env_vars("${HOME}/x", get).as_deref(),
            Some("/home/alice/x")
        );
        assert_eq!(
            expand_env_vars("%USERPROFILE%\\Desktop", get).as_deref(),
            Some("C:\\Users\\alice\\Desktop")
        );
        assert_eq!(expand_env_vars("%SECRET_TOKEN%", get), None);
        assert_eq!(expand_env_vars("/plain/path", get), None);
    }

    #[test]
    fn parses_library_ms_file_urls_and_entities() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <libraryDescription xmlns="http://schemas.microsoft.com/windows/2009/library">
          <name>Work &amp; Docs</name>
          <searchConnectorDescriptionList>
            <searchConnectorDescription>
              <url>file:///C:/Users/alice/Documents/Work%20Stuff</url>
            </searchConnectorDescription>
            <searchConnectorDescription>
              <url>file:///C:/Users/alice/Documents/Work%20Stuff</url>
            </searchConnectorDescription>
            <searchConnectorDescription>
              <url>file:///D:/Shared</url>
            </searchConnectorDescription>
          </searchConnectorDescriptionList>
        </libraryDescription>"#;
        let library = parse_library_ms(xml, "Work").unwrap();
        assert_eq!(library.name, "Work & Docs");
        assert_eq!(
            library.paths,
            vec![
                r"C:\Users\alice\Documents\Work Stuff".to_string(),
                r"D:\Shared".to_string()
            ]
        );
    }
}
