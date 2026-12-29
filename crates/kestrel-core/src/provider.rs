//! Entry model, provider capabilities and the provider trait sketch.

use crate::entry::Entry;
use crate::error::KestrelError;
use crate::ids::RequestId;
use crate::location::{LocationRef, ProviderKind};
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// What the current provider/location allows. Views and menus ask the provider
/// for capabilities instead of scattering ad-hoc checks, which keeps read-only
/// archives, Trash, search results, network mounts and cloud placeholders safe.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Capabilities {
    pub can_read: bool,
    pub can_write: bool,
    pub can_create: bool,
    pub can_rename: bool,
    pub can_delete: bool,
    pub can_trash: bool,
    pub can_restore: bool,
    pub can_watch: bool,
    pub can_copy_in: bool,
    pub can_copy_out: bool,
    pub can_move_in: bool,
    pub can_move_out: bool,
    pub can_drop_in: bool,
    pub can_drop_out: bool,
    pub can_tag: bool,
    pub can_preview: bool,
}

impl Capabilities {
    /// Nothing is allowed (invalid/offline locations).
    pub fn none() -> Self {
        Self::default()
    }

    /// Read-only virtual locations (archives, search results, Trash listing).
    pub fn read_only() -> Self {
        Self {
            can_read: true,
            can_copy_out: true,
            can_drop_out: true,
            can_preview: true,
            ..Self::default()
        }
    }

    /// A writable raw/filesystem volume exposed through the in-app volume
    /// provider: same actions as a local folder except there is no OS Trash
    /// (permanent delete requires a separate confirmation), no OS watcher and
    /// no host-only tagging.
    pub fn volume_writable() -> Self {
        Self {
            can_read: true,
            can_write: true,
            can_create: true,
            can_rename: true,
            can_delete: true,
            can_trash: false,
            can_restore: false,
            can_watch: false,
            can_copy_in: true,
            can_copy_out: true,
            can_move_in: true,
            can_move_out: true,
            can_drop_in: true,
            can_drop_out: true,
            can_tag: false,
            can_preview: true,
        }
    }

    /// A normal, fully writable local folder in Phase 2+.
    pub fn local_full() -> Self {
        Self {
            can_read: true,
            can_write: true,
            can_create: true,
            can_rename: true,
            can_delete: true,
            can_trash: true,
            can_watch: true,
            can_copy_in: true,
            can_copy_out: true,
            can_move_in: true,
            can_move_out: true,
            can_drop_in: true,
            can_drop_out: true,
            can_tag: true,
            can_preview: true,
            ..Self::default()
        }
    }
}

/// Parameters for a batched directory listing request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRequest {
    pub request_id: RequestId,
    /// Number of items per streamed batch. The backend clamps this to a sane range.
    pub batch_size: usize,
    /// Optional cap for tests/spikes (0 or `None` = unlimited).
    pub max_items: Option<u64>,
}

impl ListRequest {
    pub fn new(batch_size: usize) -> Self {
        Self {
            request_id: RequestId::new(),
            batch_size: batch_size.clamp(1, 5000),
            max_items: None,
        }
    }
}

/// A coalesced filesystem change notification delivered to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchEvent {
    pub location: LocationRef,
    pub kind: WatchEventKind,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WatchEventKind {
    Created,
    Modified,
    Removed,
    Renamed,
    Overflow,
}

/// Handle returned by [`Provider::watch`]; dropping it stops watching.
pub trait WatchHandle: Send + Sync {
    fn stop(&self);
}

/// Provider contract sketch for Phase 1 (plan Section 4.3).
///
/// Write operations will be executed by `kestrel-ops` through provider
/// primitives in later phases; providers never own progress UI. Blocking
/// implementations are expected to be driven from a bounded blocking pool.
pub trait Provider: Send + Sync {
    /// Which location scheme this provider serves.
    fn kind(&self) -> ProviderKind;

    /// Capabilities for a specific location.
    fn capabilities(&self, location: &LocationRef) -> Capabilities;

    /// Cheap metadata for a single entry.
    fn stat(&self, location: &LocationRef) -> Result<Entry, KestrelError>;

    /// Streams a directory listing in batches. Returning `false` from
    /// `on_batch` requests cancellation.
    fn list_batched(
        &self,
        location: &LocationRef,
        request: &ListRequest,
        on_batch: &mut dyn FnMut(Vec<Entry>, bool) -> bool,
    ) -> Result<(), KestrelError>;

    /// Starts watching a location. Default: unsupported.
    fn watch(
        &self,
        _location: &LocationRef,
        _debounce: Duration,
    ) -> Result<Box<dyn WatchHandle>, KestrelError> {
        Err(KestrelError::unsupported(
            "Watching is not supported by this provider yet.",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capability_presets_are_sensible() {
        let read_only = Capabilities::read_only();
        assert!(read_only.can_read && read_only.can_copy_out);
        assert!(!read_only.can_write && !read_only.can_paste());
        let full = Capabilities::local_full();
        assert!(full.can_write && full.can_trash && full.can_watch);
        let volume = Capabilities::volume_writable();
        assert!(volume.can_read && volume.can_write && volume.can_copy_in);
        assert!(!volume.can_trash && !volume.can_watch && !volume.can_tag);
        assert!(!Capabilities::none().can_read);
    }

    impl Capabilities {
        fn can_paste(&self) -> bool {
            self.can_copy_in || self.can_move_in
        }
    }

    #[test]
    fn list_request_clamps_batch_size() {
        assert_eq!(ListRequest::new(0).batch_size, 1);
        assert_eq!(ListRequest::new(500).batch_size, 500);
        assert_eq!(ListRequest::new(999_999).batch_size, 5000);
    }
}
