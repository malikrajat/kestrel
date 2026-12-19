//! Entry model shared by all providers and views.

use crate::ids::ItemId;
use crate::location::LocationRef;
use serde::{Deserialize, Serialize};

/// High-level kind of an entry. Providers refine this with a human-readable
/// `kind_label` (e.g. "PDF Document", "JPEG Image").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EntryKind {
    File,
    Folder,
    Symlink,
    Junction,
    Alias,
    Archive,
    Drive,
    Share,
    CloudPlaceholder,
    Other,
}

impl EntryKind {
    pub fn is_container(self) -> bool {
        matches!(
            self,
            Self::Folder | Self::Archive | Self::Drive | Self::Share
        )
    }
}

/// One item shown in a view. Expensive fields (folder size, media metadata,
/// tags, thumbnails) are optional and hydrate asynchronously in later phases.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Opaque provider-specific item id (never parsed by the UI).
    pub id: ItemId,
    /// Location that contains this entry.
    pub location: LocationRef,
    /// Display name (single path component, or virtual label).
    pub name: String,
    pub kind: EntryKind,
    /// Logical size in bytes for files; `None` for folders/unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// Last-modified timestamp (Unix epoch milliseconds, UTC).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    /// Creation timestamp (Unix epoch milliseconds, UTC) where available.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_ms: Option<i64>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub is_system: bool,
    #[serde(default)]
    pub is_symlink: bool,
    /// MIME type when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    /// Human-readable kind/type label shown in Details/Tiles/Content views.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind_label: Option<String>,
    /// Optional extension (without dot, lowercase) for sorting/filtering.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
    /// Phase 6 hydrated metadata/tag columns (populated by the desktop layer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comments: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_label: Option<String>,
    /// Phase 11 archive entries: compressed size and compression ratio.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compressed_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compression_ratio: Option<u32>,
    /// Phase 11 shortcut/alias resolution status for link items.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<crate::links::LinkItem>,
}

impl Entry {
    /// Minimal folder entry used by tests and placeholders.
    pub fn folder(id: impl Into<String>, location: LocationRef, name: impl Into<String>) -> Self {
        Self {
            id: ItemId::new(id),
            location,
            name: name.into(),
            kind: EntryKind::Folder,
            size: None,
            modified_ms: None,
            created_ms: None,
            hidden: false,
            read_only: false,
            is_system: false,
            is_symlink: false,
            mime: None,
            kind_label: Some("Folder".to_string()),
            extension: None,
            added_ms: None,
            tags: None,
            dimensions: None,
            duration_ms: None,
            title: None,
            author: None,
            artist: None,
            album: None,
            comments: None,
            folder_color: None,
            folder_label: None,
            compressed_size: None,
            compression_ratio: None,
            link: None,
        }
    }

    /// Minimal file entry used by tests and placeholders.
    pub fn file(
        id: impl Into<String>,
        location: LocationRef,
        name: impl Into<String>,
        size: u64,
    ) -> Self {
        let name = name.into();
        let extension = name
            .rsplit_once('.')
            .and_then(|(_, ext)| (!ext.is_empty()).then(|| ext.to_ascii_lowercase()));
        Self {
            id: ItemId::new(id),
            location,
            name,
            kind: EntryKind::File,
            size: Some(size),
            modified_ms: None,
            created_ms: None,
            hidden: false,
            read_only: false,
            is_system: false,
            is_symlink: false,
            mime: None,
            kind_label: None,
            extension,
            added_ms: None,
            tags: None,
            dimensions: None,
            duration_ms: None,
            title: None,
            author: None,
            artist: None,
            album: None,
            comments: None,
            folder_color: None,
            folder_label: None,
            compressed_size: None,
            compression_ratio: None,
            link: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_entry_extracts_extension() {
        let loc = LocationRef::local(r"C:\tmp");
        let entry = Entry::file("local:1", loc, "Photo.JPG", 123);
        assert_eq!(entry.extension.as_deref(), Some("jpg"));
        assert_eq!(entry.size, Some(123));
        assert!(!entry.kind.is_container());
    }

    #[test]
    fn folder_entry_has_no_extension() {
        let loc = LocationRef::local(r"C:\tmp");
        let entry = Entry::folder("local:2", loc, "folder.name");
        assert!(entry.kind.is_container());
        assert_eq!(entry.extension, None);
        assert_eq!(entry.size, None);
    }

    #[test]
    fn entry_json_uses_camel_case_and_skips_empty_fields() {
        let loc = LocationRef::local("/tmp");
        let entry = Entry::folder("/tmp/sub", loc, "sub");
        let value = serde_json::to_value(&entry).unwrap();
        assert_eq!(value["kind"], "folder");
        assert!(value.get("size").is_none());
        assert!(value.get("modifiedMs").is_none());
        let back: Entry = serde_json::from_value(value).unwrap();
        assert_eq!(back, entry);
    }
}
