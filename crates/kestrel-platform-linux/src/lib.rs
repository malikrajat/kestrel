//! Linux desktop integration adapters for Kestrel.
//!
//! Phase 1 spike scope:
//! * Native icon extraction through the freedesktop icon theme (PNG/SVG via
//!   gdk-pixbuf, with XDG data dir / theme search).
//! * A viable custom context menu (no universal Linux shell context-menu
//!   protocol exists) with "Open" and "Open With…", backed by `.desktop`
//!   association parsing (`mimeapps.list` + `MimeType=` entries).
//! * Native GTK drag-out with `text/uri-list` + GNOME copied-files data.
//!
//! Full XDG/portal/udisks2/terminal/keyring integration continues in Phase 9.

#[cfg(not(target_os = "linux"))]
use kestrel_core::ClipboardPayload;
use kestrel_core::KestrelError;
#[cfg(not(target_os = "linux"))]
use kestrel_core::{IconImage, RootInfo, ShellVerb};

/// Stub of the Linux desktop-entry DTO so cross-platform builds stay typed.
#[cfg(not(target_os = "linux"))]
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopApp {
    pub desktop_id: String,
    pub name: String,
    pub exec: String,
}
use std::path::Path;
#[cfg(not(target_os = "linux"))]
use std::path::PathBuf;

#[cfg(target_os = "linux")]
mod linux_impl;
#[cfg(target_os = "linux")]
mod mounts;
pub mod phase14;
#[cfg(target_os = "linux")]
pub mod phase15;

#[cfg(target_os = "linux")]
mod phase10;
#[cfg(target_os = "linux")]
mod phase11;
#[cfg(target_os = "linux")]
mod phase6;
#[cfg(target_os = "linux")]
mod phase9;
#[cfg(target_os = "linux")]
mod trash;
#[cfg(target_os = "linux")]
mod xdg;

#[cfg(target_os = "linux")]
pub use phase9::platform;

#[cfg(not(target_os = "linux"))]
mod stub_platform {
    use kestrel_core::{
        IconImage, KestrelError, OpenTerminalResult, OpenWithApp, PlatformCapabilities,
        PlatformIntegration, RootInfo, SystemAppearance, TerminalInfo,
    };
    use std::path::Path;

    pub struct UnsupportedPlatform;

    impl PlatformIntegration for UnsupportedPlatform {
        fn platform_id(&self) -> &'static str {
            "linux"
        }
        fn capabilities(&self) -> PlatformCapabilities {
            PlatformCapabilities {
                platform: "linux".into(),
                family: "linux".into(),
                supports_shell_menu: false,
                supports_shell_extension: false,
                supports_default_file_manager: false,
                supports_wsl: false,
                supports_share: false,
                supports_mounts: false,
                supports_udisks: false,
                supports_desktop_launcher: false,
                supports_keyring: false,
                supports_portal: false,
                supports_os_notifications: false,
                supports_taskbar_overlay: false,
                supports_jump_list: false,
                supports_high_contrast: false,
                supports_accent_color: false,
                supports_long_paths: false,
                default_file_manager_label: String::new(),
                supports_drive_tools: false,
                supports_mount_images: false,
                supports_map_network_drive: false,
                supports_connect_to_server: false,
                supports_network_discovery: false,
                supports_cloud_provider_actions: false,
                supports_portable_devices: false,
            }
        }
        fn extract_icon(&self, _path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
            Err(KestrelError::unsupported(
                "Linux icon extraction is only available on Linux.",
            ))
        }
        fn extract_thumbnail(&self, _path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
            Err(KestrelError::unsupported(
                "Linux thumbnails are only available on Linux.",
            ))
        }
        fn open_with_default(&self, _path: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Linux desktop integration is only available on Linux.",
            ))
        }
        fn open_url(&self, _url: &str) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Linux desktop integration is only available on Linux.",
            ))
        }
        fn open_with_apps(&self, _path: &Path) -> Vec<OpenWithApp> {
            Vec::new()
        }
        fn open_with_app(&self, _path: &Path, _app_id: &str) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Linux desktop integration is only available on Linux.",
            ))
        }
        fn open_with_chooser(&self, _path: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Linux desktop integration is only available on Linux.",
            ))
        }
        fn open_with_program(&self, _program: &Path, _path: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Linux desktop integration is only available on Linux.",
            ))
        }
        fn list_roots(&self) -> Vec<RootInfo> {
            Vec::new()
        }
        fn list_terminals(&self) -> Vec<TerminalInfo> {
            Vec::new()
        }
        fn open_terminal(
            &self,
            _path: &Path,
            _override_id: Option<&str>,
        ) -> Result<OpenTerminalResult, KestrelError> {
            Err(KestrelError::unsupported(
                "Linux desktop integration is only available on Linux.",
            ))
        }
        fn system_appearance(&self) -> SystemAppearance {
            SystemAppearance::default()
        }
        fn notify(&self, _title: &str, _body: &str) -> bool {
            false
        }
    }

    pub fn platform() -> &'static dyn PlatformIntegration {
        &UnsupportedPlatform
    }
}

#[cfg(not(target_os = "linux"))]
pub use stub_platform::platform;

#[cfg(target_os = "linux")]
pub use linux_impl::{
    enumerate_context_menu, extract_shell_image, extract_thumbnail, get_clipboard_payload,
    invoke_context_menu_verb, list_roots, open_with_apps, set_clipboard_payload, start_drag_out,
    start_drag_out_with_effects, volume_key, DesktopApp,
};
#[cfg(target_os = "linux")]
pub use trash::{
    list_trash, parse_trashinfo, percent_decode_path, percent_encode_path, trash_dir_for_path,
    trash_paths, trash_remove_metadata, trash_single_path, TrashInfo,
};

#[cfg(target_os = "linux")]
pub use phase11::{create_link, inspect_link, resolve_link, update_link_target};

#[cfg(not(target_os = "linux"))]
pub fn create_link(
    _request: &kestrel_core::CreateLinkRequest,
) -> Result<kestrel_core::LinkItem, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux shortcut creation is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn inspect_link(_path: &Path) -> Option<kestrel_core::LinkItem> {
    None
}

#[cfg(not(target_os = "linux"))]
pub fn resolve_link(_path: &Path) -> Result<kestrel_core::LinkItem, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux shortcut resolution is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn update_link_target(
    _link_path: &Path,
    _target: &str,
) -> Result<kestrel_core::LinkItem, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux shortcut editing is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn trash_paths(_paths: &[PathBuf]) -> Result<Vec<kestrel_core::TrashEntry>, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux Trash is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn list_trash() -> Result<Vec<kestrel_core::TrashEntry>, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux Trash is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn trash_remove_metadata(_entry: &kestrel_core::TrashEntry) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux Trash is only available on Linux.",
    ))
}

/// Launches the privileged helper through `pkexec` (Phase 5, item 5.10).
/// Returns an error when `pkexec` is unavailable or the user dismisses the
/// authentication prompt (the caller keeps the original error as fallback).
#[cfg(target_os = "linux")]
pub fn launch_elevated_helper(exe: &Path, spec_path: &Path) -> Result<(), KestrelError> {
    std::process::Command::new("pkexec")
        .arg(exe)
        .arg("--elevated-helper")
        .arg(spec_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, Some(exe)).with_detail(
                "Could not start pkexec. Install polkit/pkexec or run Kestrel with the required permissions.",
            )
        })
}

#[cfg(not(target_os = "linux"))]
pub fn launch_elevated_helper(_exe: &Path, _spec_path: &Path) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux elevation is only available on Linux.",
    ))
}

/// Best-effort desktop notification through `notify-send` (item 5.08).
pub fn send_os_notification(title: &str, body: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("notify-send")
            .arg("--app-name=Kestrel")
            .arg(title)
            .arg(body)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .is_ok()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (title, body);
        false
    }
}

#[cfg(not(target_os = "linux"))]
pub fn start_drag_out_with_effects(
    _window: &(),
    _paths: &[PathBuf],
    _allow_move: bool,
) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux drag-out is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn list_roots() -> Vec<RootInfo> {
    Vec::new()
}

/// Returns whether native Linux integration is active on this host.
pub fn is_native_shell_available() -> bool {
    cfg!(target_os = "linux")
}

#[cfg(not(target_os = "linux"))]
pub fn extract_shell_image(_path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux icon extraction is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn extract_thumbnail(_path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux thumbnails are only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn enumerate_context_menu(
    _paths: &[PathBuf],
    _background_dir: Option<&Path>,
) -> Result<Vec<ShellVerb>, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux context menu is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn invoke_context_menu_verb(
    _paths: &[PathBuf],
    _background_dir: Option<&Path>,
    _command_id: u32,
) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux context menu is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn get_clipboard_payload() -> Result<ClipboardPayload, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux clipboard integration is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn set_clipboard_payload(_payload: &ClipboardPayload) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux clipboard integration is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn volume_key(_path: &Path) -> String {
    String::new()
}

/// Opens a path with the OS default handler (`xdg-open`; the desktop portal
/// replaces this in Phase 9).
#[cfg(target_os = "linux")]
pub fn open_with_default_app(path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    // Spawn asynchronously so slow apps never block the UI thread. xdg-open
    // reports no-association failures through the desktop, not the exit code;
    // spawn errors (missing xdg-open, permission) are mapped to typed errors.
    std::process::Command::new("xdg-open")
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| {
            KestrelError::from_io(&e, Some(path)).with_detail(
                "Could not launch xdg-open. Is a default application configured? Use Open with… or set a default app in desktop settings.",
            )
        })
}

#[cfg(not(target_os = "linux"))]
pub fn open_with_default_app(path: &Path) -> Result<(), KestrelError> {
    let _ = path;
    Err(KestrelError::unsupported(
        "open_with_default_app (Linux) called on a non-Linux host.",
    ))
}

/// Opens an HTTPS URL with the desktop's default browser via `xdg-open`.
#[cfg(target_os = "linux")]
pub fn open_url(url: &str) -> Result<(), KestrelError> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, None).with_detail(
                "Could not launch xdg-open. Install xdg-utils or open the link manually.",
            )
        })
}

#[cfg(not(target_os = "linux"))]
pub fn open_url(_url: &str) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux link opening is only available on Linux.",
    ))
}

#[cfg(target_os = "linux")]
pub use phase6::{
    file_identity, launch_desktop_app, list_new_templates, open_with_program,
    read_portable_metadata, write_portable_metadata,
};

#[cfg(not(target_os = "linux"))]
pub fn file_identity(_path: &Path) -> Result<kestrel_core::FileIdentity, KestrelError> {
    Err(KestrelError::unsupported(
        "Linux file identity is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn launch_desktop_app(_app: &DesktopApp, _path: &Path) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux desktop launching is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn list_new_templates() -> Vec<kestrel_core::NewTemplate> {
    Vec::new()
}

#[cfg(not(target_os = "linux"))]
pub fn open_with_program(_program: &Path, _path: &Path) -> Result<(), KestrelError> {
    Err(KestrelError::unsupported(
        "Linux program launching is only available on Linux.",
    ))
}

#[cfg(not(target_os = "linux"))]
pub fn write_portable_metadata(
    _path: &Path,
    _name: &str,
    _value: &str,
) -> Result<bool, KestrelError> {
    Ok(false)
}

#[cfg(not(target_os = "linux"))]
pub fn read_portable_metadata(_path: &Path, _name: &str) -> Result<Option<String>, KestrelError> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stubs_return_typed_unsupported_errors_on_non_linux() {
        if cfg!(target_os = "linux") {
            // On Linux the real implementation is covered in `linux_impl::tests`.
            assert!(is_native_shell_available());
            return;
        }
        let img = extract_shell_image(Path::new("/tmp"), 48).unwrap_err();
        assert_eq!(img.code.as_str(), "PROVIDER_UNSUPPORTED");
        let verbs = enumerate_context_menu(&[], None).unwrap_err();
        assert_eq!(verbs.code.as_str(), "PROVIDER_UNSUPPORTED");
        assert!(!is_native_shell_available());
    }
}
