//! Serializable preview contract shared across the Rust backend and the React
//! frontend (kept in lockstep with `apps/desktop/src/lib/ipc/types.ts`).

use kestrel_metadata::ExtractedMetadata;
use serde::{Deserialize, Serialize};

/// Result status for a preview request. Unsupported/oversized/corrupt/encrypted
/// results are normal documents with a fallback card, not IPC errors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviewStatus {
    Ready,
    Unsupported,
    TooLarge,
    Corrupt,
    Encrypted,
    NotFound,
    Cancelled,
    Error,
}

impl PreviewStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Unsupported => "unsupported",
            Self::TooLarge => "tooLarge",
            Self::Corrupt => "corrupt",
            Self::Encrypted => "encrypted",
            Self::NotFound => "notFound",
            Self::Cancelled => "cancelled",
            Self::Error => "error",
        }
    }
}

/// Options parsed from app settings before a preview is built.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PreviewOptions {
    /// Maximum bytes read for text-like previews (default 2 MiB).
    pub max_text_bytes: u64,
    /// Built-in OOXML/ODF text extraction toggle (Settings → Preview).
    pub office_builtin_extraction: bool,
    /// Optional explicit path to a LibreOffice/soffice executable.
    pub libreoffice_path: Option<String>,
}

impl Default for PreviewOptions {
    fn default() -> Self {
        Self {
            max_text_bytes: 2 * 1024 * 1024,
            office_builtin_extraction: true,
            libreoffice_path: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compressed_size: Option<u64>,
    pub is_dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeSection {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderChild {
    pub name: String,
    pub path: String,
    /// `file` or `folder`.
    pub kind: String,
    pub is_image: bool,
}

/// Handler-specific rendered preview payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PreviewContent {
    Image {
        data_url: String,
        mime: String,
        width: Option<u32>,
        height: Option<u32>,
        animated: bool,
    },
    Svg {
        svg: String,
        width: Option<u32>,
        height: Option<u32>,
    },
    Pdf {
        data_base64: String,
        byte_length: u64,
        encrypted: bool,
        page_count: Option<u32>,
    },
    Audio {
        data_url: String,
        mime: String,
        duration_ms: Option<u64>,
    },
    Video {
        data_url: String,
        mime: String,
        width: Option<u32>,
        height: Option<u32>,
        duration_ms: Option<u64>,
        codec: Option<String>,
    },
    Text {
        text: String,
        encoding: String,
        language: String,
        line_count: usize,
        total_bytes: u64,
    },
    Csv {
        rows: Vec<Vec<String>>,
        total_rows: usize,
        truncated: bool,
    },
    Structured {
        /// `json` or `xml`
        format: String,
        text: String,
        truncated: bool,
    },
    Font {
        family: String,
        subfamily: String,
        data_url: String,
        format: String,
    },
    Archive {
        format: String,
        entries: Vec<ArchiveEntry>,
        total_entries: usize,
        truncated: bool,
    },
    Office {
        format: String,
        sections: Vec<OfficeSection>,
        truncated: bool,
    },
    Folder {
        item_count: u64,
        file_count: u64,
        folder_count: u64,
        children: Vec<FolderChild>,
    },
    Shortcut {
        #[serde(skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        note: String,
    },
}

/// Complete preview result: status + fallback metadata + optional content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDocument {
    pub status: PreviewStatus,
    /// Handler kind: `image`, `svg`, `pdf`, `audio`, `video`, `text`,
    /// `markdown`, `html`, `csv`, `json`, `xml`, `font`, `archive`, `office`,
    /// `folder`, `shortcut`, `executable`, `unknown`, ...
    pub kind: String,
    pub path: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(default)]
    pub metadata: ExtractedMetadata,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<PreviewContent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub cache_hit: bool,
}

impl PreviewDocument {
    pub fn new(status: PreviewStatus, kind: impl Into<String>, path: &str, name: &str) -> Self {
        Self {
            status,
            kind: kind.into(),
            path: path.to_string(),
            name: name.to_string(),
            mime: None,
            size: None,
            modified_ms: None,
            metadata: ExtractedMetadata::default(),
            content: None,
            message: None,
            detail: None,
            truncated: false,
            cache_hit: false,
        }
    }

    pub fn message(mut self, message: impl Into<String>) -> Self {
        self.message = Some(message.into());
        self
    }

    pub fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    pub fn content(mut self, content: PreviewContent) -> Self {
        self.content = Some(content);
        self
    }
}

/// Image rotation direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RotateDirection {
    Left,
    Right,
}

/// `overwrite` replaces the file atomically (with undo backup); `copy` leaves
/// the original untouched and writes a new sibling file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RotateMode {
    Overwrite,
    Copy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateImageResult {
    /// Path written (same as `original_path` for overwrite, new path for copy).
    pub path: String,
    pub original_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_id: Option<String>,
    pub width: u32,
    pub height: u32,
    /// `png` | `jpeg` | `webp` | `bmp` | `tiff`
    pub format: String,
    pub bytes_written: u64,
    pub mode: RotateMode,
    pub direction: RotateDirection,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateUndoResult {
    pub path: String,
    pub bytes_written: u64,
}

/// Cache management info for Settings → Preview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCacheInfo {
    pub preview_bytes: u64,
    pub preview_entries: u64,
    pub memory_entries: u64,
    pub memory_bytes: u64,
    pub memory_cap_bytes: u64,
    pub disk_limit_bytes: u64,
}

/// Summary returned after clearing preview caches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCacheClearResult {
    pub removed_bytes: u64,
    pub removed_files: u64,
}
