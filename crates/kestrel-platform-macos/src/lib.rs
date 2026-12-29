//! macOS desktop integration adapters for Kestrel.
//!
//! Mirrors the normalized API surface of `kestrel-platform-linux` for the
//! macOS host: Finder/Quick Look icons, Open With application bundles, native
//! AppKit clipboard file URLs, Trash, `diskutil`/`hdiutil` volumes, network
//! mounts through Finder + Keychain, Keychain secrets, notifications and
//! `.webloc`/symbolic-link aliases. The Tauri shell only consumes the typed
//! exports below; shared code never branches on the host OS.

#![deny(clippy::undocumented_unsafe_blocks)]

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub mod phase10;
pub mod phase11;
pub mod phase14;
pub mod phase15;
pub mod phase6;
pub mod phase9;
pub mod trash;

mod disk_arb;
mod mac_impl;
mod pure;
mod util;

pub use mac_impl::{
    enumerate_context_menu, extract_shell_image, extract_thumbnail, get_clipboard_payload,
    invoke_context_menu_verb, list_roots, open_url, open_with_apps, open_with_default_app,
    set_clipboard_payload, volume_key,
};
pub use phase10::{mount_ntfs_write, ntfs_write_support, NtfsWriteSupport};
pub use phase11::{create_link, inspect_link, resolve_link, update_link_target};
pub use phase6::{
    file_identity, launch_desktop_app, list_new_templates, open_with_program,
    read_portable_metadata, write_portable_metadata,
};
pub use phase9::platform;
pub use trash::{
    home_trash_dir, list_trash, trash_dir_for_path, trash_paths, trash_remove_metadata,
    trash_single_path,
};

/// One macOS application bundle entry relevant to Open With.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopApp {
    pub desktop_id: String,
    pub name: String,
    pub exec: String,
}

/// Launches the privileged helper through `osascript`'s administrator
/// authorization prompt (the macOS equivalent of UAC/`pkexec`). The desktop
/// layer calls this on a worker thread while polling the helper log.
pub fn launch_elevated_helper(exe: &Path, spec_path: &Path) -> Result<(), KestrelError> {
    util::run_elevated_helper(
        exe,
        &[
            "--elevated-helper".to_string(),
            spec_path.to_string_lossy().to_string(),
        ],
    )
}

/// Best-effort desktop notification through `osascript`.
pub fn send_os_notification(title: &str, body: &str) -> bool {
    let script = format!(
        "display notification \"{}\" with title \"{}\"",
        pure::applescript_escape(body),
        pure::applescript_escape(title)
    );
    util::osascript(&script)
        .map(|output| output.status.success())
        .unwrap_or(false)
}

/// Returns whether native macOS integration is active on this host.
pub fn is_native_shell_available() -> bool {
    cfg!(target_os = "macos")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_reports_macos() {
        use kestrel_core::PlatformIntegration;
        assert_eq!(platform().platform_id(), "macos");
        assert_eq!(is_native_shell_available(), cfg!(target_os = "macos"));
    }
}
