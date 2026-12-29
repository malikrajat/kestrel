//! Windows shell adapters (Phase 1 spike; expanded in Phases 9–10).
//!
//! This crate is compiled on every platform (so the workspace builds in CI on
//! Linux too) but the real implementation is `#[cfg(windows)]`. On non-Windows
//! hosts every entry point returns `PROVIDER_UNSUPPORTED`.

#[cfg(not(windows))]
mod imp {
    use kestrel_core::{ClipboardPayload, IconImage, KestrelError, RootInfo, ShellVerb};
    use std::path::{Path, PathBuf};

    pub fn open_with_default_app(_path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn open_url(_url: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows link opening is only available on Windows.",
        ))
    }

    pub fn list_roots() -> Vec<RootInfo> {
        Vec::new()
    }

    pub fn is_fixed_local_path(_path: &Path) -> bool {
        false
    }

    pub fn extract_shell_image(_path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn extract_shell_thumbnail(_path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn enumerate_context_menu(
        _paths: &[PathBuf],
        _background_dir: Option<&Path>,
    ) -> Result<Vec<ShellVerb>, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn invoke_context_menu_verb(
        _paths: &[PathBuf],
        _background_dir: Option<&Path>,
        _command_id: u32,
    ) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn start_drag_out(_paths: &[PathBuf], _owner_hwnd: usize) -> Result<u32, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn start_drag_out_with_effects(
        _paths: &[PathBuf],
        _owner_hwnd: usize,
        _allow_move: bool,
    ) -> Result<u32, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows shell integration is only available on Windows.",
        ))
    }

    pub fn get_clipboard_payload() -> Result<ClipboardPayload, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows clipboard integration is only available on Windows.",
        ))
    }

    pub fn set_clipboard_payload(_payload: &ClipboardPayload) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows clipboard integration is only available on Windows.",
        ))
    }

    pub fn volume_key(_path: &Path) -> String {
        String::new()
    }

    pub fn trash_paths(_paths: &[PathBuf]) -> Result<Vec<kestrel_core::TrashEntry>, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows Recycle Bin integration is only available on Windows.",
        ))
    }

    pub fn list_trash() -> Result<Vec<kestrel_core::TrashEntry>, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows Recycle Bin integration is only available on Windows.",
        ))
    }

    pub fn trash_single_path(_path: &Path) -> Result<kestrel_core::TrashEntry, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows Recycle Bin integration is only available on Windows.",
        ))
    }

    pub fn trash_remove_metadata(_entry: &kestrel_core::TrashEntry) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows Recycle Bin integration is only available on Windows.",
        ))
    }

    pub fn launch_elevated_helper(_exe: &Path, _spec_path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows elevation is only available on Windows.",
        ))
    }

    pub fn send_os_notification(_title: &str, _body: &str) -> bool {
        false
    }

    pub fn file_identity(_path: &Path) -> Result<kestrel_core::FileIdentity, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows file identity is only available on Windows.",
        ))
    }

    pub fn open_with_apps(_path: &Path) -> Vec<kestrel_core::OpenWithApp> {
        Vec::new()
    }

    pub fn open_with_app(_path: &Path, _app_id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows Open With is only available on Windows.",
        ))
    }

    pub fn open_with_chooser(_path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows Open With chooser is only available on Windows.",
        ))
    }

    pub fn open_with_program(_program: &Path, _path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows program launching is only available on Windows.",
        ))
    }

    pub fn open_native_properties(
        _path: &Path,
        _page: Option<&str>,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows native property dialogs are only available on Windows.",
        ))
    }

    pub fn get_windows_attributes(_path: &Path) -> Result<u32, KestrelError> {
        Err(KestrelError::unsupported(
            "Windows file attributes are only available on Windows.",
        ))
    }

    pub fn set_windows_attributes(_path: &Path, _flags: u32) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Windows file attributes are only available on Windows.",
        ))
    }

    pub fn write_portable_metadata(
        _path: &Path,
        _name: &str,
        _value: &str,
    ) -> Result<bool, KestrelError> {
        Ok(false)
    }

    pub fn read_portable_metadata(
        _path: &Path,
        _name: &str,
    ) -> Result<Option<String>, KestrelError> {
        Ok(None)
    }

    pub fn list_new_templates() -> Vec<kestrel_core::NewTemplate> {
        Vec::new()
    }
}

#[cfg(not(windows))]
mod stub_platform {
    use kestrel_core::{
        IconImage, KestrelError, OpenTerminalResult, OpenWithApp, PlatformCapabilities,
        PlatformIntegration, RootInfo, SystemAppearance, TerminalInfo,
    };
    use std::path::Path;

    pub struct UnsupportedPlatform;

    impl PlatformIntegration for UnsupportedPlatform {
        fn platform_id(&self) -> &'static str {
            "windows"
        }
        fn capabilities(&self) -> PlatformCapabilities {
            PlatformCapabilities {
                platform: "windows".into(),
                family: "windows".into(),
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
                "Windows shell integration is only available on Windows.",
            ))
        }
        fn extract_thumbnail(&self, _path: &Path, _size: u32) -> Result<IconImage, KestrelError> {
            Err(KestrelError::unsupported(
                "Windows shell integration is only available on Windows.",
            ))
        }
        fn open_with_default(&self, _path: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Windows shell integration is only available on Windows.",
            ))
        }
        fn open_url(&self, _url: &str) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Windows shell integration is only available on Windows.",
            ))
        }
        fn open_with_apps(&self, _path: &Path) -> Vec<OpenWithApp> {
            Vec::new()
        }
        fn open_with_app(&self, _path: &Path, _app_id: &str) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Windows shell integration is only available on Windows.",
            ))
        }
        fn open_with_chooser(&self, _path: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Windows shell integration is only available on Windows.",
            ))
        }
        fn open_with_program(&self, _program: &Path, _path: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::unsupported(
                "Windows shell integration is only available on Windows.",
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
                "Windows shell integration is only available on Windows.",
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

    pub fn resolve_shortcut(_path: &Path) -> Option<std::path::PathBuf> {
        None
    }
}

#[cfg(windows)]
mod imp {
    include!("win_impl.rs");
}

#[cfg(windows)]
mod hotkey;
#[cfg(windows)]
mod jump_list;
#[cfg(windows)]
mod phase10;
#[cfg(windows)]
mod phase11;
#[cfg(windows)]
pub mod phase14;
#[cfg(windows)]
pub mod phase15;
#[cfg(windows)]
mod phase9;
#[cfg(windows)]
mod shell_menu;

/// One task or recent-place entry in the Windows taskbar Jump List.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListLink {
    pub title: String,
    pub description: String,
    pub arguments: String,
}

#[cfg(windows)]
pub use hotkey::{ensure_hotkey_daemon, run_hotkey_daemon};
#[cfg(windows)]
pub use jump_list::{set_app_user_model_id, update_jump_list};

pub use imp::{
    enumerate_context_menu, extract_shell_image, extract_shell_thumbnail, file_identity,
    get_clipboard_payload, get_windows_attributes, invoke_context_menu_verb, is_fixed_local_path,
    launch_elevated_helper, list_new_templates, list_roots, list_trash, open_native_properties,
    open_url, open_with_app, open_with_apps, open_with_chooser, open_with_default_app,
    open_with_program, read_portable_metadata, send_os_notification, set_clipboard_payload,
    set_windows_attributes, start_drag_out, start_drag_out_with_effects, trash_paths,
    trash_remove_metadata, trash_single_path, volume_key, write_portable_metadata,
};

#[cfg(windows)]
pub use imp::shell_overlays;
#[cfg(windows)]
pub use phase11::{create_link, inspect_link, resolve_link, update_link_target};
#[cfg(windows)]
pub use phase9::{platform, resolve_shortcut};
#[cfg(not(windows))]
pub use stub_platform::{platform, resolve_shortcut};

#[cfg(not(windows))]
pub fn ensure_hotkey_daemon() -> Result<(), KestrelError> {
    Ok(())
}

#[cfg(not(windows))]
pub fn run_hotkey_daemon() -> i32 {
    0
}

#[cfg(not(windows))]
pub fn set_app_user_model_id(_app_id: &str) -> Result<(), KestrelError> {
    Ok(())
}

#[cfg(not(windows))]
pub fn update_jump_list(
    _app_id: &str,
    _exe: &Path,
    _tasks: &[JumpListLink],
    _recent: &[JumpListLink],
) -> Result<(), KestrelError> {
    Ok(())
}

#[cfg(not(windows))]
use kestrel_core::KestrelError;
#[cfg(not(windows))]
use std::path::Path;

#[cfg(not(windows))]
pub fn create_link(
    _request: &kestrel_core::CreateLinkRequest,
) -> Result<kestrel_core::LinkItem, KestrelError> {
    Err(kestrel_core::KestrelError::unsupported(
        "Windows shortcut creation is only available on Windows.",
    ))
}

#[cfg(not(windows))]
pub fn inspect_link(_path: &Path) -> Option<kestrel_core::LinkItem> {
    None
}

#[cfg(not(windows))]
pub fn resolve_link(_path: &Path) -> Result<kestrel_core::LinkItem, KestrelError> {
    Err(KestrelError::unsupported(
        "Windows shortcut resolution is only available on Windows.",
    ))
}

#[cfg(not(windows))]
pub fn update_link_target(
    _link_path: &Path,
    _target: &str,
) -> Result<kestrel_core::LinkItem, KestrelError> {
    Err(KestrelError::unsupported(
        "Windows shortcut editing is only available on Windows.",
    ))
}
