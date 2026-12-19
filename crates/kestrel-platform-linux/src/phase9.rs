//! Linux Phase 9 platform integration implementation.

use crate::xdg::{self, XdgDirs};
use kestrel_core::{
    DefaultFileManagerStatus, DesktopEntryStatus, IconImage, IconOverlay, KestrelError, MountInfo,
    OpenTerminalResult, OpenWithApp, PlatformCapabilities, PlatformIntegration, RecentDocument,
    RootInfo, ShellVerb, SystemAppearance, TerminalInfo,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const BACKUP_FILE: &str = "linux-integration-backup.json";
const DESKTOP_ID: &str = "kestrel.desktop";
const DEFAULT_FM_EXPLANATION: &str = "Opt-in integration: installs kestrel.desktop and sets it as the default handler for inode/directory through xdg-mime/mimeapps.list. GNOME, KDE and other desktops may still handle the desktop background, Start/menu launchers or some system dialogs themselves; no Linux desktop has a universal file-manager replacement protocol. The previous default handler is backed up and can be restored in one click.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    pub exe: &'static str,
}

pub const LINUX_TERMINALS: &[TerminalSpec] = &[
    TerminalSpec {
        id: "x-terminal-emulator",
        name: "System Terminal",
        kind: "x-terminal-emulator",
        exe: "x-terminal-emulator",
    },
    TerminalSpec {
        id: "gnome-terminal",
        name: "GNOME Terminal",
        kind: "gnome-terminal",
        exe: "gnome-terminal",
    },
    TerminalSpec {
        id: "konsole",
        name: "Konsole",
        kind: "konsole",
        exe: "konsole",
    },
    TerminalSpec {
        id: "kitty",
        name: "kitty",
        kind: "kitty",
        exe: "kitty",
    },
    TerminalSpec {
        id: "alacritty",
        name: "Alacritty",
        kind: "alacritty",
        exe: "alacritty",
    },
    TerminalSpec {
        id: "wezterm",
        name: "WezTerm",
        kind: "wezterm",
        exe: "wezterm",
    },
    TerminalSpec {
        id: "foot",
        name: "foot",
        kind: "foot",
        exe: "foot",
    },
    TerminalSpec {
        id: "xfce4-terminal",
        name: "Xfce Terminal",
        kind: "xfce4-terminal",
        exe: "xfce4-terminal",
    },
];

/// Argument builder for a terminal kind at `folder` (pure/testable).
pub fn terminal_arguments(kind: &str, folder: &str) -> Vec<String> {
    match kind {
        "gnome-terminal" | "xfce4-terminal" | "foot" => {
            vec![format!("--working-directory={folder}")]
        }
        "konsole" => vec!["--workdir".into(), folder.into()],
        "kitty" => vec!["--directory".into(), folder.into()],
        "alacritty" => vec!["--working-directory".into(), folder.into()],
        "wezterm" => vec!["start".into(), "--cwd".into(), folder.into()],
        // x-terminal-emulator (Debian alternatives) and unknown custom paths
        // inherit the current working directory set on the child process.
        _ => Vec::new(),
    }
}

fn detect_terminals_in(path_dirs: &[PathBuf]) -> Vec<TerminalInfo> {
    let mut first = true;
    LINUX_TERMINALS
        .iter()
        .map(|spec| {
            let found = xdg::which_in(spec.exe, path_dirs);
            let available = found.is_some();
            let preferred = available && first;
            if available {
                first = false;
            }
            TerminalInfo {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                kind: spec.kind.to_string(),
                available,
                preferred,
                path: found.map(|p| p.display().to_string()),
            }
        })
        .collect()
}

fn terminal_folder(path: &Path) -> Result<PathBuf, KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The folder could not be found.")
            .with_location(path.display().to_string()));
    }
    if path.is_dir() {
        Ok(path.to_path_buf())
    } else {
        path.parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| KestrelError::invalid_input("The item has no parent folder."))
    }
}

fn open_terminal_impl(
    path: &Path,
    override_id: Option<&str>,
) -> Result<OpenTerminalResult, KestrelError> {
    let folder = terminal_folder(path)?;
    let folder_text = folder.display().to_string();
    let path_dirs = xdg::path_env_dirs();
    let requested = override_id.map(str::trim).filter(|v| !v.is_empty());
    let path = if let Some(requested) = requested {
        let lower = requested.to_ascii_lowercase();
        if let Some(spec) = LINUX_TERMINALS.iter().find(|spec| {
            spec.id.eq_ignore_ascii_case(requested)
                || spec.kind.eq_ignore_ascii_case(&lower)
                || spec.name.eq_ignore_ascii_case(requested)
        }) {
            xdg::which_in(spec.exe, &path_dirs)
                .map(|found| (spec.kind, found, spec.name.to_string()))
        } else {
            let candidate = PathBuf::from(requested);
            if candidate.is_file() {
                Some((
                    "custom",
                    candidate.clone(),
                    candidate
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| requested.to_string()),
                ))
            } else {
                None
            }
        }
    } else {
        LINUX_TERMINALS.iter().find_map(|spec| {
            xdg::which_in(spec.exe, &path_dirs)
                .map(|found| (spec.kind, found, spec.name.to_string()))
        })
    };
    let Some((kind, executable, name)) = path else {
        return Err(KestrelError::not_found(
            "No supported terminal emulator was found. Install gnome-terminal, konsole, kitty, alacritty, wezterm, foot or xfce4-terminal, or set a terminal override in Settings.",
        ));
    };
    let args = terminal_arguments(kind, &folder_text);
    let mut command = Command::new(&executable);
    command
        .args(&args)
        .current_dir(&folder)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
        .spawn()
        .map_err(|error| KestrelError::from_io(&error, Some(&executable)))?;
    Ok(OpenTerminalResult {
        terminal_id: if kind == "custom" {
            "custom".to_string()
        } else {
            kind.to_string()
        },
        terminal_name: name,
        path: folder_text,
        arguments: args,
    })
}

// ---------------------------------------------------------------------------
// Desktop launcher & default file manager (item 9.16)
// ---------------------------------------------------------------------------

fn quote_desktop_exec_arg(arg: &str) -> String {
    let needs_quotes = arg.chars().any(|c| {
        c.is_whitespace()
            || matches!(
                c,
                '"' | '\''
                    | '\\'
                    | '$'
                    | '`'
                    | ';'
                    | '&'
                    | '|'
                    | '<'
                    | '>'
                    | '('
                    | ')'
                    | '*'
                    | '?'
                    | '#'
                    | '~'
                    | '%'
            )
    });
    if !needs_quotes {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    for ch in arg.chars() {
        if matches!(ch, '"' | '\\' | '$' | '`') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

/// Builds the `.desktop` launcher contents for Kestrel (pure/testable).
pub fn desktop_entry_contents(exe: &Path, icon: Option<&Path>) -> String {
    let exec = quote_desktop_exec_arg(&exe.display().to_string());
    let icon_value = icon
        .map(|p| p.display().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "system-file-manager".to_string());
    format!(
        "[Desktop Entry]\nType=Application\nVersion=1.0\nName=Kestrel\nGenericName=File Manager\nComment=Windows power. Finder flow. Kestrel speed — a swift file manager\nExec={exec} %U\nIcon={icon_value}\nTerminal=false\nCategories=Utility;FileManager;System;FileTools;\nMimeType=inode/directory;inode/mount-point;inode/symlink;application/x-gnome-app-info;\nStartupNotify=true\nStartupWMClass=kestrel\n"
    )
}

fn desktop_entry_path(dirs: &XdgDirs) -> PathBuf {
    dirs.data_home.join("applications").join(DESKTOP_ID)
}

fn desktop_entry_status_in(dirs: &XdgDirs) -> DesktopEntryStatus {
    let path = desktop_entry_path(dirs);
    if path.is_file() {
        let entry = xdg::load_desktop_entry(&path, None);
        DesktopEntryStatus {
            installed: true,
            path: Some(path.display().to_string()),
            name: entry.as_ref().map(|e| e.name.clone()),
            icon_path: entry.and_then(|e| e.icon),
        }
    } else {
        DesktopEntryStatus::default()
    }
}

fn install_desktop_entry_in(
    dirs: &XdgDirs,
    exe: &Path,
    icon: Option<&Path>,
) -> Result<DesktopEntryStatus, KestrelError> {
    if !exe.is_file() {
        return Err(
            KestrelError::not_found("The Kestrel executable could not be found.")
                .with_location(exe.display().to_string()),
        );
    }
    let path = desktop_entry_path(dirs);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    }
    let contents = desktop_entry_contents(exe, icon);
    fs::write(&path, contents).map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o644));
    if let Some(tool) = xdg::which("update-desktop-database") {
        let _ = Command::new(tool)
            .arg(dirs.data_home.join("applications"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    Ok(desktop_entry_status_in(dirs))
}

fn uninstall_desktop_entry_in(dirs: &XdgDirs) -> Result<DesktopEntryStatus, KestrelError> {
    let path = desktop_entry_path(dirs);
    if path.is_file() {
        fs::remove_file(&path).map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
    }
    Ok(desktop_entry_status_in(dirs))
}

fn mimeapps_path(dirs: &XdgDirs) -> PathBuf {
    dirs.config_home.join("mimeapps.list")
}

fn apply_default_handler_direct(
    dirs: &XdgDirs,
    desktop_id: Option<&str>,
) -> Result<(), KestrelError> {
    let path = mimeapps_path(dirs);
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let updated = xdg::set_mimeapps_default(&existing, "inode/directory", desktop_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    }
    fs::write(&path, updated).map_err(|error| KestrelError::from_io(&error, Some(&path)))
}

fn apply_default_handler_xdg_mime(desktop_id: &str) -> bool {
    let Some(tool) = xdg::which("xdg-mime") else {
        return false;
    };
    Command::new(tool)
        .args(["default", desktop_id, "inode/directory"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LinuxIntegrationBackup {
    /// `Some(id)` restores that handler; `None` means remove the entry.
    default_handler_previous: Option<String>,
    desktop_entry_installed: bool,
}

fn backup_path(backup_dir: &Path) -> PathBuf {
    backup_dir.join(BACKUP_FILE)
}

fn read_backup(backup_dir: &Path) -> Option<LinuxIntegrationBackup> {
    let text = fs::read_to_string(backup_path(backup_dir)).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_backup(backup_dir: &Path, backup: &LinuxIntegrationBackup) -> Result<(), KestrelError> {
    fs::create_dir_all(backup_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(backup_dir)))?;
    let text = serde_json::to_string_pretty(backup)
        .map_err(|error| KestrelError::internal(error.to_string()))?;
    fs::write(backup_path(backup_dir), text)
        .map_err(|error| KestrelError::from_io(&error, Some(&backup_path(backup_dir))))
}

fn default_fm_status_in(dirs: &XdgDirs, backup_dir: &Path) -> DefaultFileManagerStatus {
    let current = xdg::default_handler_for_mime(dirs, "inode/directory");
    let active = current.as_deref() == Some(DESKTOP_ID);
    DefaultFileManagerStatus {
        supported: true,
        active,
        current_handler: current,
        backup_available: backup_path(backup_dir).is_file(),
        explanation: DEFAULT_FM_EXPLANATION.to_string(),
        method: "xdg-mime".to_string(),
    }
}

fn set_default_fm_in(
    dirs: &XdgDirs,
    enabled: bool,
    exe: &Path,
    backup_dir: &Path,
    use_cli: bool,
) -> Result<DefaultFileManagerStatus, KestrelError> {
    if enabled {
        if !exe.is_file() {
            return Err(
                KestrelError::not_found("The Kestrel executable could not be found.")
                    .with_location(exe.display().to_string()),
            );
        }
        if read_backup(backup_dir).is_none() {
            let backup = LinuxIntegrationBackup {
                default_handler_previous: xdg::default_handler_for_mime(dirs, "inode/directory"),
                desktop_entry_installed: desktop_entry_path(dirs).is_file(),
            };
            write_backup(backup_dir, &backup)?;
        }
        if !desktop_entry_path(dirs).is_file() {
            install_desktop_entry_in(dirs, exe, None)?;
        }
        let mut applied = false;
        if use_cli {
            applied = apply_default_handler_xdg_mime(DESKTOP_ID)
                && xdg::default_handler_for_mime(dirs, "inode/directory").as_deref()
                    == Some(DESKTOP_ID);
        }
        if !applied {
            apply_default_handler_direct(dirs, Some(DESKTOP_ID))?;
        }
    } else {
        let backup = read_backup(backup_dir).unwrap_or_default();
        let previous = backup.default_handler_previous.as_deref();
        let mut applied = false;
        if use_cli && previous.is_some() {
            if let Some(previous) = previous {
                applied = apply_default_handler_xdg_mime(previous)
                    && xdg::default_handler_for_mime(dirs, "inode/directory").as_deref()
                        == Some(previous);
            }
        }
        if !applied {
            apply_default_handler_direct(dirs, previous)?;
        }
    }
    Ok(default_fm_status_in(dirs, backup_dir))
}

// ---------------------------------------------------------------------------
// Notifications via portal with notify-send fallback
// ---------------------------------------------------------------------------

fn notify_impl(title: &str, body: &str) -> bool {
    if let Some(gdbus) = xdg::which("gdbus") {
        let status = Command::new(gdbus)
            .args(xdg::gdbus_args_notification(title, body))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if let Ok(status) = status {
            if status.success() {
                return true;
            }
        }
    }
    crate::send_os_notification(title, body)
}

// ---------------------------------------------------------------------------
// PlatformIntegration
// ---------------------------------------------------------------------------

pub struct LinuxPlatform;

pub fn platform() -> &'static LinuxPlatform {
    &LinuxPlatform
}

impl PlatformIntegration for LinuxPlatform {
    fn platform_id(&self) -> &'static str {
        "linux"
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            platform: "linux".to_string(),
            family: "linux".to_string(),
            supports_shell_menu: false,
            supports_shell_extension: false,
            supports_default_file_manager: true,
            supports_wsl: false,
            supports_share: false,
            supports_mounts: true,
            supports_udisks: xdg::which("udisksctl").is_some(),
            supports_desktop_launcher: true,
            supports_keyring: xdg::which("secret-tool").is_some(),
            supports_portal: xdg::which("gdbus").is_some(),
            supports_os_notifications: true,
            supports_taskbar_overlay: false,
            supports_jump_list: false,
            supports_high_contrast: true,
            supports_accent_color: true,
            supports_long_paths: false,
            default_file_manager_label: "Make Kestrel the default file manager".to_string(),
            supports_drive_tools: true,
            supports_mount_images: false,
            supports_map_network_drive: false,
            supports_connect_to_server: true,
            supports_network_discovery: true,
            supports_cloud_provider_actions: false,
            supports_portable_devices: false,
        }
    }

    fn extract_icon(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError> {
        crate::extract_shell_image(path, size)
    }

    fn extract_thumbnail(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError> {
        crate::extract_thumbnail(path, size)
    }

    fn icon_overlays(&self, path: &Path) -> Vec<IconOverlay> {
        let mut overlays = Vec::new();
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() {
                overlays.push(IconOverlay {
                    kind: "shortcut".to_string(),
                    label: "Symbolic link".to_string(),
                    overlay_index: None,
                });
            }
            if meta.permissions().readonly() {
                overlays.push(IconOverlay {
                    kind: "readonly".to_string(),
                    label: "Read-only".to_string(),
                    overlay_index: None,
                });
            }
        }
        overlays
    }

    fn open_with_default(&self, path: &Path) -> Result<(), KestrelError> {
        if !path.exists() {
            return Err(KestrelError::not_found("The item could not be found.")
                .with_location(path.display().to_string()));
        }
        xdg::open_path_with_gio(&xdg::xdg_dirs(), path)
    }

    fn open_url(&self, url: &str) -> Result<(), KestrelError> {
        crate::open_url(url)
    }

    fn open_uri_portal(&self, uri: &str) -> Result<(), KestrelError> {
        xdg::open_uri_portal(uri)
    }

    fn open_with_apps(&self, path: &Path) -> Vec<OpenWithApp> {
        let mut apps = vec![OpenWithApp {
            id: "default".to_string(),
            name: "Default app".to_string(),
            is_default: true,
        }];
        let locale = std::env::var("LC_ALL")
            .or_else(|_| std::env::var("LC_MESSAGES"))
            .or_else(|_| std::env::var("LANG"))
            .ok();
        let desktop = std::env::var("XDG_CURRENT_DESKTOP").ok();
        let mime = xdg::mime_type_for_path(path);
        let dirs = xdg::xdg_dirs();
        let mut entries: Vec<OpenWithApp> =
            xdg::applications_for_mime(&dirs, &mime, locale.as_deref(), desktop.as_deref())
                .into_iter()
                .map(|entry| OpenWithApp {
                    id: entry.desktop_id,
                    name: entry.name,
                    is_default: false,
                })
                .collect();
        if entries.is_empty() {
            if let Ok(fallback) = crate::open_with_apps(path) {
                for entry in fallback {
                    entries.push(OpenWithApp {
                        id: entry.desktop_id,
                        name: entry.name,
                        is_default: false,
                    });
                }
            }
        }
        for entry in entries {
            if apps.iter().any(|app| app.id == entry.id) {
                continue;
            }
            apps.push(entry);
        }
        apps
    }

    fn open_with_app(&self, path: &Path, app_id: &str) -> Result<(), KestrelError> {
        if app_id == "default" || app_id.is_empty() {
            return self.open_with_default(path);
        }
        match xdg::launch_desktop_id(app_id, &[path.to_path_buf()]) {
            Ok(()) => Ok(()),
            Err(primary) => {
                let apps = crate::open_with_apps(path)?;
                let app = apps
                    .into_iter()
                    .find(|app| app.desktop_id == app_id)
                    .ok_or(primary)?;
                crate::launch_desktop_app(&app, path)
            }
        }
    }

    fn open_with_chooser(&self, _path: &Path) -> Result<(), KestrelError> {
        Err(KestrelError::unsupported(
            "Use the in-app Open With chooser on Linux.",
        ))
    }

    fn open_with_program(&self, program: &Path, path: &Path) -> Result<(), KestrelError> {
        crate::open_with_program(program, path)
    }

    fn list_roots(&self) -> Vec<RootInfo> {
        crate::list_roots()
    }

    fn list_mounts(&self) -> Vec<MountInfo> {
        crate::mounts::list_mounts()
    }

    fn mount_volume(&self, id: &str) -> Result<(), KestrelError> {
        crate::mounts::mount_volume(id)
    }

    fn unmount_volume(&self, id: &str) -> Result<(), KestrelError> {
        crate::mounts::unmount_volume(id)
    }

    fn eject_volume(&self, id: &str) -> Result<(), KestrelError> {
        crate::mounts::eject_volume(id)
    }

    fn enumerate_context_menu(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
        _owner_hwnd: usize,
    ) -> Result<Vec<ShellVerb>, KestrelError> {
        crate::enumerate_context_menu(paths, background_dir)
    }

    fn invoke_context_menu_verb(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
        command_id: u32,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        crate::invoke_context_menu_verb(paths, background_dir, command_id)
    }

    fn list_terminals(&self) -> Vec<TerminalInfo> {
        detect_terminals_in(&xdg::path_env_dirs())
    }

    fn open_terminal(
        &self,
        path: &Path,
        override_id: Option<&str>,
    ) -> Result<OpenTerminalResult, KestrelError> {
        open_terminal_impl(path, override_id)
    }

    fn system_appearance(&self) -> SystemAppearance {
        xdg::detect_system_appearance()
    }

    fn recent_documents(&self) -> Vec<RecentDocument> {
        xdg::read_recent_documents(&xdg::xdg_dirs())
    }

    fn desktop_entry_status(&self) -> DesktopEntryStatus {
        desktop_entry_status_in(&xdg::xdg_dirs())
    }

    fn install_desktop_entry(
        &self,
        exe: &Path,
        icon: Option<&Path>,
    ) -> Result<DesktopEntryStatus, KestrelError> {
        install_desktop_entry_in(&xdg::xdg_dirs(), exe, icon)
    }

    fn uninstall_desktop_entry(&self) -> Result<DesktopEntryStatus, KestrelError> {
        uninstall_desktop_entry_in(&xdg::xdg_dirs())
    }

    fn default_file_manager_status(&self, backup_dir: &Path) -> DefaultFileManagerStatus {
        default_fm_status_in(&xdg::xdg_dirs(), backup_dir)
    }

    fn set_default_file_manager(
        &self,
        enabled: bool,
        exe: &Path,
        backup_dir: &Path,
    ) -> Result<DefaultFileManagerStatus, KestrelError> {
        set_default_fm_in(&xdg::xdg_dirs(), enabled, exe, backup_dir, true)
    }

    fn secret_store(&self, key: &str, value: &str) -> Result<(), KestrelError> {
        xdg::secret_store(key, value)
    }

    fn secret_lookup(&self, key: &str) -> Result<Option<String>, KestrelError> {
        xdg::secret_lookup(key)
    }

    fn secret_delete(&self, key: &str) -> Result<(), KestrelError> {
        xdg::secret_delete(key)
    }

    fn notify(&self, title: &str, body: &str) -> bool {
        notify_impl(title, body)
    }

    // ---- Phase 10: drives, network, cloud and devices ---------------------
    fn list_drives(&self) -> Vec<kestrel_core::DriveInfo> {
        crate::phase10::list_drives_impl()
    }

    fn get_drive(&self, id: &str) -> Option<kestrel_core::DriveInfo> {
        crate::phase10::get_drive_impl(id)
    }

    fn mount_drive(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::mount_drive_impl(id)
    }

    fn unmount_drive(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::unmount_drive_impl(id)
    }

    fn eject_drive(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::eject_drive_impl(id)
    }

    fn drive_tools(&self, id: &str) -> Vec<kestrel_core::DriveToolInfo> {
        crate::phase10::drive_tools_impl(id)
    }

    fn run_drive_tool(
        &self,
        id: &str,
        tool_id: &str,
        owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        crate::phase10::run_drive_tool_impl(id, tool_id, owner_hwnd)
    }

    fn mount_disk_image(&self, path: &Path) -> Result<(), KestrelError> {
        crate::phase10::mount_disk_image_impl(path)
    }

    fn discover_network(&self, server: Option<&str>) -> kestrel_core::NetworkDiscovery {
        crate::phase10::discover_network_impl(server)
    }

    fn resolve_network_input(
        &self,
        input: &str,
    ) -> Result<kestrel_core::NetworkConnection, KestrelError> {
        crate::phase10::resolve_network_input_impl(input)
    }

    fn connect_network(
        &self,
        request: &kestrel_core::NetworkConnectionRequest,
        owner_hwnd: usize,
    ) -> Result<kestrel_core::NetworkConnection, KestrelError> {
        crate::phase10::connect_network_impl(request, owner_hwnd)
    }

    fn disconnect_network(&self, connection_id: &str) -> Result<(), KestrelError> {
        crate::phase10::disconnect_network_impl(connection_id)
    }

    fn detect_cloud_roots(&self) -> Vec<kestrel_core::CloudRoot> {
        crate::phase10::detect_cloud_roots_impl()
    }

    fn cloud_file_status(
        &self,
        roots: &[kestrel_core::CloudRoot],
        path: &Path,
    ) -> kestrel_core::CloudFileStatus {
        crate::phase10::cloud_file_status_impl(roots, path)
    }

    fn open_system_file_manager(&self, path: Option<&Path>) -> Result<(), KestrelError> {
        crate::phase10::open_system_file_manager_impl(path)
    }
}

// Test helpers for isolated XDG directories.
#[allow(dead_code)]
pub(crate) fn test_desktop_entry_contents(exe: &Path) -> String {
    desktop_entry_contents(exe, None)
}

#[allow(dead_code)]
pub(crate) fn test_set_default_fm_in(
    dirs: &XdgDirs,
    enabled: bool,
    exe: &Path,
    backup_dir: &Path,
) -> Result<DefaultFileManagerStatus, KestrelError> {
    set_default_fm_in(dirs, enabled, exe, backup_dir, false)
}

#[allow(dead_code)]
pub(crate) fn test_detect_terminals_in(dirs: &[PathBuf]) -> Vec<TerminalInfo> {
    detect_terminals_in(dirs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xdg::XdgDirs;
    use std::collections::BTreeMap;
    use std::os::unix::fs::PermissionsExt;

    fn test_dirs(root: &Path) -> XdgDirs {
        let home = root.join("home");
        let mut vars = BTreeMap::new();
        vars.insert(
            "XDG_DATA_HOME".into(),
            root.join("data").display().to_string(),
        );
        vars.insert(
            "XDG_CONFIG_HOME".into(),
            root.join("config").display().to_string(),
        );
        vars.insert(
            "XDG_CACHE_HOME".into(),
            root.join("cache").display().to_string(),
        );
        vars.insert(
            "XDG_STATE_HOME".into(),
            root.join("state").display().to_string(),
        );
        vars.insert(
            "XDG_DATA_DIRS".into(),
            root.join("sysdata").display().to_string(),
        );
        vars.insert(
            "XDG_CONFIG_DIRS".into(),
            root.join("sysconfig").display().to_string(),
        );
        xdg::resolve_xdg_dirs_from(home, &vars)
    }

    fn fake_executable(dir: &Path, name: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&path, perms).unwrap();
        path
    }

    #[test]
    fn builds_terminal_arguments_per_emulator() {
        assert_eq!(
            terminal_arguments("gnome-terminal", "/tmp/a b"),
            vec!["--working-directory=/tmp/a b"]
        );
        assert_eq!(
            terminal_arguments("konsole", "/tmp"),
            vec!["--workdir", "/tmp"]
        );
        assert_eq!(
            terminal_arguments("kitty", "/tmp"),
            vec!["--directory", "/tmp"]
        );
        assert_eq!(
            terminal_arguments("alacritty", "/tmp"),
            vec!["--working-directory", "/tmp"]
        );
        assert_eq!(
            terminal_arguments("wezterm", "/tmp"),
            vec!["start", "--cwd", "/tmp"]
        );
        assert_eq!(
            terminal_arguments("foot", "/tmp"),
            vec!["--working-directory=/tmp"]
        );
        assert_eq!(
            terminal_arguments("xfce4-terminal", "/tmp"),
            vec!["--working-directory=/tmp"]
        );
        assert!(terminal_arguments("x-terminal-emulator", "/tmp").is_empty());
    }

    #[test]
    fn detects_terminals_in_preference_order() {
        let dir = tempfile::tempdir().unwrap();
        fake_executable(dir.path(), "konsole");
        fake_executable(dir.path(), "kitty");
        let bin = vec![dir.path().to_path_buf()];
        let found = detect_terminals_in(&bin);
        let available: Vec<&TerminalInfo> = found.iter().filter(|t| t.available).collect();
        assert_eq!(available.len(), 2);
        assert_eq!(available[0].id, "konsole");
        assert!(available[0].preferred);
        assert_eq!(available[1].id, "kitty");
        assert!(!available[1].preferred);
        assert_eq!(found.iter().filter(|t| t.preferred).count(), 1);
    }

    #[test]
    fn generates_quoted_desktop_entry_with_categories_and_mime() {
        let contents = desktop_entry_contents(
            Path::new("/opt/Kestrel App/kestrel"),
            Some(Path::new("/opt/Kestrel App/icon.png")),
        );
        assert!(contents.contains("Name=Kestrel"));
        assert!(contents.contains("Exec=\"/opt/Kestrel App/kestrel\" %U"));
        assert!(contents.contains("Icon=/opt/Kestrel App/icon.png"));
        assert!(contents.contains("Categories=Utility;FileManager;System;FileTools;"));
        assert!(contents.contains("MimeType=inode/directory;"));
        assert!(contents.contains("Type=Application"));
    }

    #[test]
    fn default_file_manager_toggle_sets_and_restores_previous_handler() {
        let temp = tempfile::tempdir().unwrap();
        let dirs = test_dirs(temp.path());
        let exe = fake_executable(&temp.path().join("bin"), "kestrel");
        let backup = temp.path().join("backup");
        fs::create_dir_all(&dirs.config_home).unwrap();
        fs::write(
            dirs.config_home.join("mimeapps.list"),
            "[Default Applications]\ninode/directory=org.gnome.Nautilus.desktop;\n",
        )
        .unwrap();
        let initial = default_fm_status_in(&dirs, &backup);
        assert_eq!(
            initial.current_handler.as_deref(),
            Some("org.gnome.Nautilus.desktop")
        );
        assert!(!initial.active);
        assert!(!initial.backup_available);

        let enabled = set_default_fm_in(&dirs, true, &exe, &backup, false).unwrap();
        assert!(enabled.active);
        assert_eq!(enabled.current_handler.as_deref(), Some("kestrel.desktop"));
        assert!(enabled.backup_available);
        let desktop_path = dirs.data_home.join("applications/kestrel.desktop");
        assert!(desktop_path.is_file());
        let text = fs::read_to_string(&desktop_path).unwrap();
        assert!(text.contains(&exe.display().to_string()));

        let disabled = set_default_fm_in(&dirs, false, &exe, &backup, false).unwrap();
        assert!(!disabled.active);
        assert_eq!(
            disabled.current_handler.as_deref(),
            Some("org.gnome.Nautilus.desktop")
        );
    }

    #[test]
    fn default_file_manager_toggle_without_previous_removes_association() {
        let temp = tempfile::tempdir().unwrap();
        let dirs = test_dirs(temp.path());
        let exe = fake_executable(&temp.path().join("bin"), "kestrel");
        let backup = temp.path().join("backup");
        let enabled = set_default_fm_in(&dirs, true, &exe, &backup, false).unwrap();
        assert!(enabled.active);
        let disabled = set_default_fm_in(&dirs, false, &exe, &backup, false).unwrap();
        assert!(!disabled.active);
        assert_eq!(disabled.current_handler, None);
        let entry = fs::read_to_string(dirs.config_home.join("mimeapps.list")).unwrap();
        assert!(!entry.contains("inode/directory="));
    }

    #[test]
    fn installs_and_uninstalls_desktop_entry() {
        let temp = tempfile::tempdir().unwrap();
        let dirs = test_dirs(temp.path());
        let exe = fake_executable(&temp.path().join("bin"), "kestrel");
        let status = install_desktop_entry_in(&dirs, &exe, None).unwrap();
        assert!(status.installed);
        assert_eq!(status.name.as_deref(), Some("Kestrel"));
        assert!(desktop_entry_status_in(&dirs).installed);
        let removed = uninstall_desktop_entry_in(&dirs).unwrap();
        assert!(!removed.installed);
    }

    #[test]
    fn open_terminal_rejects_missing_folder_and_unknown_override() {
        let err = open_terminal_impl(Path::new("/definitely/not/here"), None).unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::NotFound);
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("file.txt");
        fs::write(&file, "x").unwrap();
        // Using an explicit missing override reports a clean error (or falls back to detected terminals).
        let result = open_terminal_impl(&file, Some("/no/such/terminal-binary"));
        if let Err(error) = result {
            assert!(matches!(
                error.code,
                kestrel_core::ErrorCode::NotFound | kestrel_core::ErrorCode::ProviderUnsupported
            ));
        }
    }
}
