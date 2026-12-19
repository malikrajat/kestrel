//! Shared DTOs for Phase 6 features: file identity, Open With candidates and
//! OS template discovery.

use serde::{Deserialize, Serialize};

/// Stable file identity used by tags/comments (volume + file id, with a path
/// fallback handled by callers when the OS identity is unavailable).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIdentity {
    pub key: String,
    pub volume_id: String,
    pub file_id: String,
}

impl FileIdentity {
    pub fn path_fallback(path: &str) -> Self {
        let normalized = path.replace('\\', "/");
        let normalized = if normalized.len() > 1 {
            normalized.trim_end_matches('/').to_string()
        } else {
            normalized
        };
        let key = format!("path:{}", normalized.to_ascii_lowercase());
        Self {
            key,
            volume_id: String::new(),
            file_id: String::new(),
        }
    }
}

/// One OS-registered application for the Open With submenu.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWithApp {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub is_default: bool,
}

/// One OS-provided new-file template (Windows ShellNew/Templates or Linux XDG
/// Templates). Built-in Folder/Text Document entries are supplied by the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTemplate {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
    /// `template` (copy an existing file) — future kinds may extend this.
    pub kind: String,
    /// Source label shown in diagnostics (`windows`, `xdg`).
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template_path: Option<String>,
}
