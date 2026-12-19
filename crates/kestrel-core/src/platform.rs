//! Platform-neutral data transfer objects and service abstraction for shell
//! integration (Phase 9 item 9.01).
//!
//! The desktop shell consumes only these normalized results. Concrete
//! implementations live in `kestrel-platform-win` and
//! `kestrel-platform-linux`; shared UI code must not branch on the host OS
//! beyond declared feature flags/capabilities returned here.

use crate::features::OpenWithApp;
use crate::phase10::{
    CloudFileStatus, CloudRoot, DriveInfo, DriveToolInfo, NetworkConnection,
    NetworkConnectionRequest, NetworkDiscovery,
};
use crate::KestrelError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Decoded icon or thumbnail bitmap (RGBA8, top-down rows).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconImage {
    pub width: u32,
    pub height: u32,
    /// Raw bytes length = width * height * 4. Serialized as a JSON number array
    /// for the Phase 1 spike; production IPC sends it as PNG data URLs.
    pub rgba: Vec<u8>,
    /// Which backend produced the image (`shell-image-factory`, `shell-icon`, `theme`, ...).
    pub source: String,
}

/// A filesystem root or drive shown in the sidebar / This PC tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    /// Root path (`C:\`, `/`, mount point, ...).
    pub path: String,
    /// Human-readable label (`Local Disk (C:)`, `File System`, ...).
    pub label: String,
    /// `fixed` | `removable` | `network` | `optical` | `ramdisk` | `root`.
    pub kind: String,
    /// Optional short status detail (free space summary, "No media", ...).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
}

/// One command in a native shell context menu (item 9.04/9.05).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellVerb {
    /// Shell command id used with `InvokeCommand` (0 for separators/submenus).
    pub id: u32,
    pub label: String,
    pub is_separator: bool,
    pub is_submenu: bool,
    /// Submenu children (empty for leaf commands).
    #[serde(default)]
    pub children: Vec<ShellVerb>,
    /// Greyed-out/disabled shell command.
    #[serde(default)]
    pub disabled: bool,
    /// Checked/toggled shell command.
    #[serde(default)]
    pub checked: bool,
    /// Canonical shell verb string when known (`open`, `copy`, `properties`, ...).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical: Option<String>,
    /// Optional 16x16-ish PNG data URL for the shell item icon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
}

impl ShellVerb {
    pub fn leaf(id: u32, label: impl Into<String>) -> Self {
        Self {
            id,
            label: label.into(),
            is_separator: false,
            is_submenu: false,
            children: Vec::new(),
            disabled: false,
            checked: false,
            canonical: None,
            icon_data_url: None,
        }
    }

    pub fn separator() -> Self {
        Self {
            id: 0,
            label: String::new(),
            is_separator: true,
            is_submenu: false,
            children: Vec::new(),
            disabled: false,
            checked: false,
            canonical: None,
            icon_data_url: None,
        }
    }
}

/// Result of enumerating a native shell context menu.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuResponse {
    pub verbs: Vec<ShellVerb>,
    #[serde(default)]
    pub cached: bool,
    #[serde(default)]
    pub elapsed_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    /// `process-helper` when enumeration ran isolated, `in-process` otherwise.
    #[serde(default)]
    pub isolation: String,
}

/// Overlay badge reported by the shell for an item (shortcut, sync, shared, ...).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconOverlay {
    /// Stable kind: `shortcut` | `sync` | `shared` | `offline` | `cloud` | `readonly` | `other:<n>`.
    pub kind: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay_index: Option<u32>,
}

/// One mounted volume / removable medium (Linux mountinfo + udisks2, Windows drives).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountInfo {
    /// Stable backend id (device path or drive letter/UNC id).
    pub id: String,
    pub label: String,
    pub mount_point: String,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub fs_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_bytes: Option<u64>,
    #[serde(default)]
    pub removable: bool,
    #[serde(default)]
    pub optical: bool,
    #[serde(default)]
    pub transport: String,
    /// `mountinfo` | `udisks2` | `lsblk` | `win32`.
    #[serde(default)]
    pub source: String,
}

/// One terminal emulator discoverable on this host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub name: String,
    /// `windows-terminal` | `pwsh` | `powershell` | `cmd` | `gnome-terminal` | ...
    pub kind: String,
    pub available: bool,
    #[serde(default)]
    pub preferred: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// Result of launching a terminal at a folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTerminalResult {
    pub terminal_id: String,
    pub terminal_name: String,
    /// Folder the terminal was opened at.
    pub path: String,
    /// Argument preview for diagnostics (never includes shell metacharacters).
    pub arguments: Vec<String>,
}

/// Result of invoking the OS Share UI/verb (item 9.11).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareResult {
    pub shared: bool,
    /// `shell-share-verb` | `portal` | `unsupported`.
    pub method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Feature flags/capabilities consumed by the UI (item 9.01).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilities {
    /// `windows` | `linux`
    pub platform: String,
    pub family: String,
    pub supports_shell_menu: bool,
    pub supports_shell_extension: bool,
    pub supports_default_file_manager: bool,
    pub supports_wsl: bool,
    pub supports_share: bool,
    pub supports_mounts: bool,
    pub supports_udisks: bool,
    pub supports_desktop_launcher: bool,
    pub supports_keyring: bool,
    pub supports_portal: bool,
    pub supports_os_notifications: bool,
    pub supports_taskbar_overlay: bool,
    pub supports_jump_list: bool,
    pub supports_high_contrast: bool,
    pub supports_accent_color: bool,
    pub supports_long_paths: bool,
    pub default_file_manager_label: String,
    // ---- Phase 10: drives, network, cloud and devices --------------------
    #[serde(default)]
    pub supports_drive_tools: bool,
    #[serde(default)]
    pub supports_mount_images: bool,
    #[serde(default)]
    pub supports_map_network_drive: bool,
    #[serde(default)]
    pub supports_connect_to_server: bool,
    #[serde(default)]
    pub supports_network_discovery: bool,
    #[serde(default)]
    pub supports_cloud_provider_actions: bool,
    #[serde(default)]
    pub supports_portable_devices: bool,
}

/// Normalized OS appearance/theme information (item 9.12/9.14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SystemAppearance {
    pub dark: bool,
    pub high_contrast: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(default)]
    pub theme_source: String,
    #[serde(default)]
    pub accent_source: String,
}

/// One discovered WSL distribution (item 9.13).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslDistro {
    pub name: String,
    #[serde(default)]
    pub is_default: bool,
    /// `running` | `stopped` | `installing` | `unknown`
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
    pub windows_path: String,
    /// Linux-side root path exposed under [`Self::windows_path`] (usually `/`).
    #[serde(default = "default_linux_root")]
    pub linux_path: String,
}

fn default_linux_root() -> String {
    "/".to_string()
}

/// WSL discovery result including unavailability reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslDiscovery {
    pub available: bool,
    pub distros: Vec<WslDistro>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// `wsl-cli` | `registry` | `mock` | `unavailable`
    pub source: String,
}

impl WslDiscovery {
    pub fn unavailable(message: impl Into<String>, source: impl Into<String>) -> Self {
        Self {
            available: false,
            distros: Vec::new(),
            message: Some(message.into()),
            source: source.into(),
        }
    }
}

/// Windows path <-> WSL Linux path mapping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslPath {
    pub distro: String,
    pub linux_path: String,
    pub windows_path: String,
    /// `wsl.localhost` or `wsl$` fallback.
    pub host: String,
}

/// Installed-app shell integration status (item 9.08).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellExtensionStatus {
    pub installed: bool,
    pub supported: bool,
    /// `registry-verbs` (safe per-user fallback) | `sparse-msix-com` | `unsupported`
    pub kind: String,
    pub verbs: Vec<String>,
    pub backup_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Default file manager integration status (items 9.09/9.16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultFileManagerStatus {
    pub supported: bool,
    pub active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_handler: Option<String>,
    pub backup_available: bool,
    pub explanation: String,
    /// `registry` | `xdg-mime` | `unsupported`
    pub method: String,
}

/// Recent document entry read from the OS recent list (Linux XBEL / Windows Recent).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentDocument {
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub mime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
}

/// Linux `.desktop` launcher installation status (item 9.16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesktopEntryStatus {
    pub installed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_path: Option<String>,
}

/// Spec used by shell-extension/default-file-manager registry helpers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationBackup {
    #[serde(default)]
    pub default_file_manager_previous: Option<String>,
    #[serde(default)]
    pub shell_extension_installed: bool,
    #[serde(default)]
    pub linux_default_handler_previous: Option<String>,
    #[serde(default)]
    pub desktop_entry_installed: bool,
}

/// The normalized platform service abstraction (item 9.01). Every concrete
/// platform crate implements this; the desktop shell talks only to the trait.
pub trait PlatformIntegration: Send + Sync {
    fn platform_id(&self) -> &'static str;
    fn capabilities(&self) -> PlatformCapabilities;

    fn extract_icon(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError>;
    fn extract_thumbnail(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError>;
    fn icon_overlays(&self, _path: &Path) -> Vec<IconOverlay> {
        Vec::new()
    }

    fn open_with_default(&self, path: &Path) -> Result<(), KestrelError>;
    fn open_url(&self, url: &str) -> Result<(), KestrelError>;
    fn open_with_apps(&self, path: &Path) -> Vec<OpenWithApp>;
    fn open_with_app(&self, path: &Path, app_id: &str) -> Result<(), KestrelError>;
    fn open_with_chooser(&self, path: &Path) -> Result<(), KestrelError>;
    fn open_with_program(&self, program: &Path, path: &Path) -> Result<(), KestrelError>;
    fn list_roots(&self) -> Vec<RootInfo>;

    fn list_mounts(&self) -> Vec<MountInfo> {
        Vec::new()
    }
    fn mount_volume(&self, _id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Mounting volumes is not supported on this platform.",
        ))
    }
    fn unmount_volume(&self, _id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Unmounting volumes is not supported on this platform.",
        ))
    }
    fn eject_volume(&self, _id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Ejecting volumes is not supported on this platform.",
        ))
    }

    fn enumerate_context_menu(
        &self,
        _paths: &[PathBuf],
        _background_dir: Option<&Path>,
        _owner_hwnd: usize,
    ) -> Result<Vec<ShellVerb>, KestrelError> {
        Err(KestrelError::unsupported(
            "Shell context menus are not supported on this platform.",
        ))
    }

    fn invoke_context_menu_verb(
        &self,
        _paths: &[PathBuf],
        _background_dir: Option<&Path>,
        _command_id: u32,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Shell context menus are not supported on this platform.",
        ))
    }

    /// Best-effort diagnostic list of registered shell context-menu handlers
    /// (name + CLSID) used when enumeration fails or times out (item 9.06).
    fn context_menu_diagnostic_handlers(
        &self,
        _paths: &[PathBuf],
        _background_dir: Option<&Path>,
    ) -> Vec<String> {
        Vec::new()
    }

    fn open_native_properties(
        &self,
        _path: &Path,
        _page: Option<&str>,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Native property dialogs are not supported on this platform.",
        ))
    }

    /// Runs a special shell verb (e.g. drive Format/BitLocker/Optimize) or a
    /// shell dialog bridge on a path (item 9.07).
    fn execute_shell_verb(
        &self,
        _path: &Path,
        _verb: &str,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Shell verb execution is not supported on this platform.",
        ))
    }

    /// Opens the system default-apps/association settings UI (item 9.07).
    fn open_default_apps_ui(&self, _owner_hwnd: usize) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Default-app settings are not available on this platform.",
        ))
    }

    /// Reveals a shortcut/alias target in the system file manager or app (9.07).
    fn open_shortcut_location(&self, _path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Opening a shortcut location is not supported on this platform.",
        ))
    }

    fn list_terminals(&self) -> Vec<TerminalInfo>;
    fn open_terminal(
        &self,
        path: &Path,
        override_id: Option<&str>,
    ) -> Result<OpenTerminalResult, KestrelError>;

    fn share_items(
        &self,
        _paths: &[PathBuf],
        _owner_hwnd: usize,
    ) -> Result<ShareResult, KestrelError> {
        Ok(ShareResult {
            shared: false,
            method: "unsupported".to_string(),
            detail: Some("Sharing is not supported on this platform.".to_string()),
        })
    }

    fn system_appearance(&self) -> SystemAppearance;
    fn set_window_theme(
        &self,
        _hwnd: usize,
        _dark: bool,
        _high_contrast: bool,
    ) -> Result<(), KestrelError> {
        Ok(())
    }
    fn flash_window(&self, _hwnd: usize) -> bool {
        false
    }
    fn set_taskbar_overlay(&self, _hwnd: usize, _state: &str) -> bool {
        false
    }

    fn list_wsl_distros(&self) -> Result<WslDiscovery, KestrelError> {
        Ok(WslDiscovery::unavailable(
            "WSL integration is only available on Windows.",
            "unavailable",
        ))
    }
    fn open_wsl_terminal(&self, _distro: &str, _linux_path: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "WSL integration is only available on Windows.",
        ))
    }
    fn wsl_path_for(&self, _distro: &str) -> Option<String> {
        None
    }
    fn wsl_linux_path(&self, _windows_path: &Path) -> Option<WslPath> {
        None
    }

    fn shell_extension_status(&self, _backup_dir: &Path) -> ShellExtensionStatus {
        ShellExtensionStatus {
            installed: false,
            supported: false,
            kind: "unsupported".to_string(),
            verbs: Vec::new(),
            backup_available: false,
            detail: Some("Shell integration is not supported on this platform.".to_string()),
        }
    }
    fn install_shell_extension(
        &self,
        _exe: &Path,
        _backup_dir: &Path,
    ) -> Result<ShellExtensionStatus, KestrelError> {
        Err(KestrelError::unsupported(
            "Shell integration is not supported on this platform.",
        ))
    }
    fn uninstall_shell_extension(
        &self,
        _backup_dir: &Path,
    ) -> Result<ShellExtensionStatus, KestrelError> {
        Err(KestrelError::unsupported(
            "Shell integration is not supported on this platform.",
        ))
    }

    fn default_file_manager_status(&self, _backup_dir: &Path) -> DefaultFileManagerStatus {
        DefaultFileManagerStatus {
            supported: false,
            active: false,
            current_handler: None,
            backup_available: false,
            explanation: "Default file manager integration is not supported on this platform."
                .to_string(),
            method: "unsupported".to_string(),
        }
    }
    fn set_default_file_manager(
        &self,
        _enabled: bool,
        _exe: &Path,
        _backup_dir: &Path,
    ) -> Result<DefaultFileManagerStatus, KestrelError> {
        Err(KestrelError::unsupported(
            "Default file manager integration is not supported on this platform.",
        ))
    }

    fn recent_documents(&self) -> Vec<RecentDocument> {
        Vec::new()
    }
    fn desktop_entry_status(&self) -> DesktopEntryStatus {
        DesktopEntryStatus::default()
    }
    fn install_desktop_entry(
        &self,
        _exe: &Path,
        _icon: Option<&Path>,
    ) -> Result<DesktopEntryStatus, KestrelError> {
        Err(KestrelError::unsupported(
            "Desktop launcher installation is not supported on this platform.",
        ))
    }
    fn uninstall_desktop_entry(&self) -> Result<DesktopEntryStatus, KestrelError> {
        Err(KestrelError::unsupported(
            "Desktop launcher installation is not supported on this platform.",
        ))
    }

    fn secret_store(&self, _key: &str, _value: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Secret Service keyring is not supported on this platform.",
        ))
    }
    fn secret_lookup(&self, _key: &str) -> Result<Option<String>, KestrelError> {
        Ok(None)
    }
    fn secret_delete(&self, _key: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Secret Service keyring is not supported on this platform.",
        ))
    }

    fn notify(&self, title: &str, body: &str) -> bool;
    fn open_uri_portal(&self, uri: &str) -> Result<(), KestrelError> {
        self.open_url(uri)
    }

    // -----------------------------------------------------------------------
    // Phase 10: drives, network, cloud roots/status, shell namespace fallback
    // -----------------------------------------------------------------------

    fn list_drives(&self) -> Vec<DriveInfo> {
        Vec::new()
    }

    fn get_drive(&self, id: &str) -> Option<DriveInfo> {
        self.list_drives().into_iter().find(|drive| drive.id == id)
    }

    fn mount_drive(&self, _id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Mounting volumes is not supported on this platform.",
        ))
    }

    fn unmount_drive(&self, _id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Unmounting volumes is not supported on this platform.",
        ))
    }

    fn eject_drive(&self, _id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Ejecting volumes is not supported on this platform.",
        ))
    }

    fn drive_tools(&self, _id: &str) -> Vec<DriveToolInfo> {
        Vec::new()
    }

    fn run_drive_tool(
        &self,
        _id: &str,
        _tool_id: &str,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Drive tools are not supported on this platform.",
        ))
    }

    fn mount_disk_image(&self, _path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Mounting ISO/VHD images is only supported on Windows.",
        ))
    }

    /// Enumerates network hosts (server=None) or shares/containers of one
    /// server path. Implementations may block; the desktop command applies a
    /// timeout and cancellation at the IPC boundary.
    fn discover_network(&self, _server: Option<&str>) -> NetworkDiscovery {
        NetworkDiscovery::unavailable(
            "Network discovery is not supported on this platform.",
            "unavailable",
        )
    }

    /// Resolves typed network input (`\\server\share` or `smb://...`) into a
    /// browsable local path, mounting GVFS shares on Linux when needed.
    fn resolve_network_input(&self, _input: &str) -> Result<NetworkConnection, KestrelError> {
        Err(KestrelError::unsupported(
            "Network locations are not supported on this platform.",
        ))
    }

    fn connect_network(
        &self,
        _request: &NetworkConnectionRequest,
        _owner_hwnd: usize,
    ) -> Result<NetworkConnection, KestrelError> {
        Err(KestrelError::unsupported(
            "Network connections are not supported on this platform.",
        ))
    }

    fn disconnect_network(&self, _connection_id: &str) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Disconnecting network locations is not supported on this platform.",
        ))
    }

    fn detect_cloud_roots(&self) -> Vec<CloudRoot> {
        Vec::new()
    }

    fn cloud_file_status(&self, roots: &[CloudRoot], path: &Path) -> CloudFileStatus {
        let text = path.to_string_lossy().to_string();
        let root = crate::phase10::cloud_root_for_path(roots, &text);
        let mut status = CloudFileStatus::none(text);
        if let Some(root) = root {
            status.cloud = true;
            status.provider = Some(root.provider.clone());
            status.root_id = Some(root.id.clone());
            status.availability = "unknown".to_string();
            status.label = Some("Cloud folder".to_string());
            status.detail = Some(format!("Synced with {}.", root.label));
        }
        status
    }

    fn open_system_file_manager(&self, _path: Option<&Path>) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Opening the system file manager is not supported on this platform.",
        ))
    }
}
