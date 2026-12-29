//! Provider-agnostic location model (`LocationRef`).
//!
//! The UI never receives raw OS paths for virtual items. It passes
//! `LocationRef`s (or opaque item ids) back to Rust, which validates the
//! provider kind and path before doing any work.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Every location scheme Kestrel understands. `Local` is implemented in
/// Phase 2; the remaining schemes are reserved here so that persisted
/// sessions and IPC payloads stay forward-compatible.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderKind {
    Local,
    Network,
    Trash,
    Search,
    SmartFolder,
    Archive,
    Shell,
    Wsl,
    Gallery,
    Home,
    Recents,
    Computer,
    Volume,
}

impl ProviderKind {
    /// URI scheme segment, e.g. `local` or `smart-folder`.
    pub fn scheme(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Network => "network",
            Self::Trash => "trash",
            Self::Search => "search",
            Self::SmartFolder => "smart-folder",
            Self::Archive => "archive",
            Self::Shell => "shell",
            Self::Wsl => "wsl",
            Self::Gallery => "gallery",
            Self::Home => "home",
            Self::Recents => "recents",
            Self::Computer => "computer",
            Self::Volume => "volume",
        }
    }

    /// Parses a scheme segment produced by [`ProviderKind::scheme`].
    pub fn from_scheme(scheme: &str) -> Option<Self> {
        Some(match scheme {
            "local" => Self::Local,
            "network" => Self::Network,
            "trash" => Self::Trash,
            "search" => Self::Search,
            "smart-folder" => Self::SmartFolder,
            "archive" => Self::Archive,
            "shell" => Self::Shell,
            "wsl" => Self::Wsl,
            "gallery" => Self::Gallery,
            "home" => Self::Home,
            "recents" => Self::Recents,
            "computer" => Self::Computer,
            "volume" => Self::Volume,
            _ => return None,
        })
    }
}

/// A location understood by the backend. `path` is provider-specific (an OS
/// path for `local`, a query for `search`, an archive inner path for
/// `archive`, etc.). `display` is the human-readable label for title bars,
/// breadcrumbs and error messages.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct LocationRef {
    pub provider: ProviderKind,
    pub path: String,
    pub display: String,
}

impl LocationRef {
    /// Creates a location, deriving a display label when none is supplied.
    pub fn new(
        provider: ProviderKind,
        path: impl Into<String>,
        display: impl Into<String>,
    ) -> Self {
        Self {
            provider,
            path: path.into(),
            display: display.into(),
        }
    }

    /// Creates a local-filesystem location with a best-effort display label.
    pub fn local(path: impl Into<String>) -> Self {
        let path = path.into();
        let display = default_display(ProviderKind::Local, &path);
        Self {
            provider: ProviderKind::Local,
            path,
            display,
        }
    }

    /// Creates a home location. `path` is empty; the provider resolves the
    /// actual home directory on the backend.
    pub fn home() -> Self {
        Self {
            provider: ProviderKind::Home,
            path: String::new(),
            display: "Home".to_string(),
        }
    }

    /// Creates a virtual location with the given label.
    pub fn virtual_location(
        provider: ProviderKind,
        path: impl Into<String>,
        display: impl Into<String>,
    ) -> Self {
        Self::new(provider, path, display)
    }

    /// Stable identity string used for view-memory keys and dedupe.
    pub fn id(&self) -> String {
        format!(
            "{}:{}",
            self.provider.scheme(),
            normalize_for_id(&self.path)
        )
    }

    /// Opaque serialized URI, e.g. `kestrel://local/C%3A%5CUsers%5CRajat`.
    pub fn to_uri(&self) -> String {
        format!(
            "kestrel://{}/{}",
            self.provider.scheme(),
            percent_encode(self.path.as_bytes())
        )
    }

    /// Parses a URI produced by [`LocationRef::to_uri`].
    pub fn parse_uri(uri: &str) -> Option<Self> {
        let rest = uri.strip_prefix("kestrel://")?;
        let (scheme, encoded) = rest.split_once('/')?;
        let provider = ProviderKind::from_scheme(scheme)?;
        let bytes = percent_decode(encoded)?;
        let path = String::from_utf8(bytes).ok()?;
        let display = default_display(provider, &path);
        Some(Self {
            provider,
            path,
            display,
        })
    }
}

impl fmt::Display for LocationRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.display)
    }
}

fn default_display(provider: ProviderKind, path: &str) -> String {
    match provider {
        ProviderKind::Local => {
            if path.is_empty() {
                "Computer".to_string()
            } else {
                path.to_string()
            }
        }
        ProviderKind::Home => "Home".to_string(),
        ProviderKind::Recents => "Recents".to_string(),
        ProviderKind::Gallery => "Gallery".to_string(),
        ProviderKind::Trash => "Trash".to_string(),
        ProviderKind::Computer => "This PC".to_string(),
        ProviderKind::Network => "Network".to_string(),
        ProviderKind::Search => "Search".to_string(),
        ProviderKind::SmartFolder => "Smart Folder".to_string(),
        ProviderKind::Archive => "Archive".to_string(),
        ProviderKind::Shell => "Shell".to_string(),
        ProviderKind::Wsl => "Linux".to_string(),
        ProviderKind::Volume => "Volume".to_string(),
    }
}

fn normalize_for_id(path: &str) -> String {
    // Windows paths are case-insensitive for identity purposes. Keeping the
    // original string for non-Windows preserves POSIX case sensitivity.
    if cfg!(windows) {
        path.replace('/', "\\").to_lowercase()
    } else {
        path.to_string()
    }
}

fn percent_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(bytes.len() * 3);
    for &b in bytes {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn percent_decode(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[i + 1])?;
            let lo = hex_val(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    Some(out)
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_location_derives_display() {
        let loc = LocationRef::local(r"C:\Users\Rajat\Documents");
        assert_eq!(loc.provider, ProviderKind::Local);
        assert_eq!(loc.display, r"C:\Users\Rajat\Documents");
        assert!(loc.id().starts_with("local:"));
    }

    #[test]
    fn uri_round_trips_windows_and_unicode_paths() {
        for path in [
            r"C:\Users\Rajat\My Documents",
            "/home/rajat/Documents",
            r"\\server\share\folder name",
            "C:/tmp/café/日本語/😀.txt",
        ] {
            let loc = LocationRef::local(path);
            let uri = loc.to_uri();
            let parsed = LocationRef::parse_uri(&uri).expect("uri should parse");
            assert_eq!(parsed.provider, loc.provider);
            assert_eq!(parsed.path, path);
            assert_eq!(parsed.display, loc.display);
        }
    }

    #[test]
    fn rejects_bad_uris() {
        assert!(LocationRef::parse_uri("http://example.com").is_none());
        assert!(LocationRef::parse_uri("kestrel://nope/x").is_none());
        assert!(LocationRef::parse_uri("kestrel://local/%ZZ").is_none());
        assert!(LocationRef::parse_uri("kestrel://local/%E0").is_none());
        assert!(LocationRef::parse_uri("kestrel://local/a%").is_none());
    }

    #[test]
    fn provider_schemes_round_trip() {
        let all = [
            ProviderKind::Local,
            ProviderKind::Network,
            ProviderKind::Trash,
            ProviderKind::Search,
            ProviderKind::SmartFolder,
            ProviderKind::Archive,
            ProviderKind::Shell,
            ProviderKind::Wsl,
            ProviderKind::Gallery,
            ProviderKind::Home,
            ProviderKind::Recents,
            ProviderKind::Computer,
            ProviderKind::Volume,
        ];
        for p in all {
            assert_eq!(ProviderKind::from_scheme(p.scheme()), Some(p));
        }
        assert_eq!(ProviderKind::from_scheme("unknown"), None);
    }

    #[test]
    fn home_location_is_stable() {
        let home = LocationRef::home();
        assert_eq!(home.provider, ProviderKind::Home);
        assert_eq!(home.display, "Home");
        assert_eq!(home.id(), "home:");
    }
}
