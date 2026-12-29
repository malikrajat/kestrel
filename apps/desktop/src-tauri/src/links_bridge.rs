//! Platform-neutral shortcut/alias bridge (Phase 11).
//!
//! Keeps `commands.rs` free of `cfg(windows)` branches by dispatching to the
//! compiled platform crate.

use kestrel_core::{CreateLinkRequest, KestrelError, LinkItem};
use std::path::Path;

#[cfg(target_os = "linux")]
use kestrel_platform_linux as platform_links;
#[cfg(target_os = "macos")]
use kestrel_platform_macos as platform_links;
#[cfg(windows)]
use kestrel_platform_win as platform_links;

pub fn inspect_link(path: &Path) -> Option<LinkItem> {
    platform_links::inspect_link(path)
}

pub fn resolve_link(path: &Path) -> Result<LinkItem, KestrelError> {
    platform_links::resolve_link(path)
}

pub fn create_link(request: &CreateLinkRequest) -> Result<LinkItem, KestrelError> {
    platform_links::create_link(request)
}

pub fn update_link_target(link_path: &Path, target: &str) -> Result<LinkItem, KestrelError> {
    platform_links::update_link_target(link_path, target)
}
