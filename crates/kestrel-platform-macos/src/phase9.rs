//! macOS Phase 9 platform integration implementation (`MacPlatform`).

use crate::mac_impl;
use crate::pure::{apple_accent_hex, applescript_escape, parse_default_bool};
use crate::util::{macos_command, open_command, osascript, output_error_text, output_text, which};
use kestrel_core::{
    DefaultFileManagerStatus, DesktopEntryStatus, IconImage, IconOverlay, KestrelError, MountInfo,
    OpenTerminalResult, OpenWithApp, PlatformCapabilities, PlatformIntegration, RecentDocument,
    RootInfo, ShellVerb, SystemAppearance, TerminalInfo,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const KEYCHAIN_SERVICE: &str = "app.kestrel.desktop";
const DEFAULT_FM_EXPLANATION: &str = "macOS keeps Finder as the system file manager; apps cannot replace Finder as the default folder handler. Launch Kestrel from Applications, the Dock or Spotlight instead.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    pub bundle: &'static str,
    pub binary: &'static str,
}

pub const MACOS_TERMINALS: &[TerminalSpec] = &[
    TerminalSpec {
        id: "terminal",
        name: "Terminal",
        kind: "terminal",
        bundle: "/System/Applications/Utilities/Terminal.app",
        binary: "Terminal",
    },
    TerminalSpec {
        id: "iterm2",
        name: "iTerm2",
        kind: "iterm2",
        bundle: "/Applications/iTerm.app",
        binary: "iTerm",
    },
    TerminalSpec {
        id: "warp",
        name: "Warp",
        kind: "warp",
        bundle: "/Applications/Warp.app",
        binary: "warp",
    },
    TerminalSpec {
        id: "kitty",
        name: "kitty",
        kind: "kitty",
        bundle: "/Applications/kitty.app",
        binary: "kitty",
    },
    TerminalSpec {
        id: "alacritty",
        name: "Alacritty",
        kind: "alacritty",
        bundle: "/Applications/Alacritty.app",
        binary: "alacritty",
    },
    TerminalSpec {
        id: "wezterm",
        name: "WezTerm",
        kind: "wezterm",
        bundle: "/Applications/WezTerm.app",
        binary: "wezterm",
    },
];

fn available_terminal_path(spec: &TerminalSpec) -> Option<PathBuf> {
    let bundle = Path::new(spec.bundle);
    if bundle.is_dir() {
        return Some(bundle.to_path_buf());
    }
    which(spec.binary)
}

fn detect_terminals() -> Vec<TerminalInfo> {
    let mut first = true;
    MACOS_TERMINALS
        .iter()
        .map(|spec| {
            let found = available_terminal_path(spec);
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
                path: found.map(|path| path.display().to_string()),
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
    let folder_text = folder.to_string_lossy().to_string();
    let requested = override_id.map(str::trim).filter(|value| !value.is_empty());
    let (terminal_id, terminal_name, app_or_bin, args): (String, String, PathBuf, Vec<String>) =
        if let Some(requested) = requested {
            if let Some(spec) = MACOS_TERMINALS.iter().find(|spec| {
                spec.id.eq_ignore_ascii_case(requested)
                    || spec.kind.eq_ignore_ascii_case(requested)
                    || spec.name.eq_ignore_ascii_case(requested)
            }) {
                let found = available_terminal_path(spec).ok_or_else(|| {
                    KestrelError::not_found(format!(
                        "{} was not found. Install it or pick another terminal in Settings.",
                        spec.name
                    ))
                })?;
                let is_bundle = found.extension().map(|ext| ext == "app").unwrap_or(false);
                if is_bundle {
                    (
                        spec.id.to_string(),
                        spec.name.to_string(),
                        found,
                        vec!["-a".to_string(), "PLACEHOLDER".to_string()],
                    )
                } else {
                    (
                        spec.id.to_string(),
                        spec.name.to_string(),
                        found,
                        vec!["--working-directory".to_string(), folder_text.clone()],
                    )
                }
            } else {
                let candidate = PathBuf::from(requested);
                if candidate.exists() {
                    let name = candidate
                        .file_name()
                        .map(|value| value.to_string_lossy().to_string())
                        .unwrap_or_else(|| requested.to_string());
                    (
                        "custom".to_string(),
                        name,
                        candidate,
                        vec![folder_text.clone()],
                    )
                } else {
                    return Err(KestrelError::not_found(
                        "The selected terminal override was not found. Pick an installed terminal or fix the path in Settings.",
                    ));
                }
            }
        } else {
            let spec = MACOS_TERMINALS
                .iter()
                .find(|spec| available_terminal_path(spec).is_some())
                .ok_or_else(|| {
                    KestrelError::not_found(
                        "No supported terminal was found. Install Terminal, iTerm2, Warp, kitty, Alacritty or WezTerm.",
                    )
                })?;
            let found = available_terminal_path(spec).expect("checked available");
            let is_bundle = found.extension().map(|ext| ext == "app").unwrap_or(false);
            if is_bundle {
                (
                    spec.id.to_string(),
                    spec.name.to_string(),
                    found,
                    vec!["-a".to_string(), "PLACEHOLDER".to_string()],
                )
            } else {
                (
                    spec.id.to_string(),
                    spec.name.to_string(),
                    found,
                    vec!["--working-directory".to_string(), folder_text.clone()],
                )
            }
        };
    let mut recorded_args = args.clone();
    let is_bundle = app_or_bin
        .extension()
        .map(|ext| ext == "app")
        .unwrap_or(false);
    if is_bundle && terminal_id != "custom" {
        let open = macos_command("open", "/usr/bin/open");
        Command::new(&open)
            .arg("-a")
            .arg(&app_or_bin)
            .arg(&folder)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| KestrelError::from_io(&error, Some(&open)))?;
        recorded_args = vec![
            "-a".to_string(),
            app_or_bin.to_string_lossy().to_string(),
            folder_text.clone(),
        ];
    } else if is_bundle {
        let open = macos_command("open", "/usr/bin/open");
        Command::new(&open)
            .arg("-a")
            .arg(&app_or_bin)
            .arg(&folder)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| KestrelError::from_io(&error, Some(&open)))?;
        recorded_args = vec![
            "-a".to_string(),
            app_or_bin.to_string_lossy().to_string(),
            folder_text.clone(),
        ];
    } else {
        Command::new(&app_or_bin)
            .args(&args)
            .current_dir(&folder)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| KestrelError::from_io(&error, Some(&app_or_bin)))?;
    }
    Ok(OpenTerminalResult {
        terminal_id,
        terminal_name,
        path: folder_text,
        arguments: recorded_args,
    })
}

// ---------------------------------------------------------------------------
// Desktop bundle (Applications symlink) integration
// ---------------------------------------------------------------------------

fn current_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let mut current = Some(exe.as_path());
    while let Some(path) = current {
        if path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
            && path.is_dir()
        {
            return Some(path.to_path_buf());
        }
        current = path.parent();
    }
    None
}

fn applications_link() -> Option<PathBuf> {
    crate::pure::home_dir().map(|home| home.join("Applications").join("Kestrel.app"))
}

fn desktop_entry_status_impl() -> DesktopEntryStatus {
    let Some(link) = applications_link() else {
        return DesktopEntryStatus::default();
    };
    let installed = link.symlink_metadata().is_ok();
    DesktopEntryStatus {
        installed,
        path: installed.then(|| link.to_string_lossy().to_string()),
        name: installed.then(|| "Kestrel".to_string()),
        icon_path: None,
    }
}

fn install_desktop_entry_impl() -> Result<DesktopEntryStatus, KestrelError> {
    let Some(link) = applications_link() else {
        return Err(KestrelError::internal(
            "Unable to resolve your home Applications folder.",
        ));
    };
    let Some(bundle) = current_app_bundle() else {
        return Err(KestrelError::unsupported(
            "Run the installed Kestrel.app bundle to add Kestrel to your Applications folder.",
        ));
    };
    if let Some(parent) = link.parent() {
        fs::create_dir_all(parent).map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
    }
    if link.symlink_metadata().is_ok() {
        if link.is_dir()
            && !link
                .symlink_metadata()
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
        {
            return Err(KestrelError::invalid_input(
                "A real Kestrel.app folder already exists in ~/Applications.",
            )
            .with_location(link.display().to_string()));
        }
        let _ = fs::remove_file(&link);
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&bundle, &link)
            .map_err(|error| KestrelError::from_io(&error, Some(&link)))?;
        Ok(desktop_entry_status_impl())
    }
    #[cfg(not(unix))]
    {
        let _ = bundle;
        let _ = link;
        Err(KestrelError::unsupported(
            "macOS application links are only available on macOS.",
        ))
    }
}

fn uninstall_desktop_entry_impl() -> Result<DesktopEntryStatus, KestrelError> {
    let Some(link) = applications_link() else {
        return Ok(DesktopEntryStatus::default());
    };
    if let Ok(meta) = link.symlink_metadata() {
        if meta.file_type().is_symlink() {
            match fs::remove_file(&link) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(KestrelError::from_io(&error, Some(&link))),
            }
        } else {
            return Err(KestrelError::invalid_input(
                "Refusing to remove a real Kestrel.app folder; remove it manually if intended.",
            )
            .with_location(link.display().to_string()));
        }
    }
    Ok(desktop_entry_status_impl())
}

// ---------------------------------------------------------------------------
// Keychain (security CLI), appearance, notifications
// ---------------------------------------------------------------------------

fn secret_store_impl(key: &str, value: &str) -> Result<(), KestrelError> {
    let key = key.trim();
    if key.is_empty() || key.chars().any(|ch| ch.is_control()) {
        return Err(KestrelError::invalid_input(
            "Choose a valid credential name.",
        ));
    }
    let security = macos_command("security", "/usr/bin/security");
    let output = Command::new(&security)
        .args([
            "add-generic-password",
            "-U",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            key,
            "-w",
            value,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&security)))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(
            KestrelError::access_denied("The credential could not be saved in the macOS Keychain.")
                .with_detail(crate::pure::shorten_detail(
                    &output_error_text(&output),
                    300,
                )),
        )
    }
}

fn secret_lookup_impl(key: &str) -> Result<Option<String>, KestrelError> {
    let key = key.trim();
    if key.is_empty() {
        return Ok(None);
    }
    let security = macos_command("security", "/usr/bin/security");
    let output = Command::new(&security)
        .args([
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            key,
            "-w",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&security)))?;
    if !output.status.success() {
        return Ok(None);
    }
    let value = output_text(&output)
        .trim_end_matches(['\r', '\n'])
        .to_string();
    Ok((!value.is_empty()).then_some(value))
}

fn secret_delete_impl(key: &str) -> Result<(), KestrelError> {
    let key = key.trim();
    if key.is_empty() {
        return Ok(());
    }
    let security = macos_command("security", "/usr/bin/security");
    let output = Command::new(&security)
        .args(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", key])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&security)))?;
    if output.status.success() {
        Ok(())
    } else {
        let detail = output_error_text(&output);
        if detail.to_ascii_lowercase().contains("could not be found")
            || detail.to_ascii_lowercase().contains("not found")
        {
            Ok(())
        } else {
            Err(
                KestrelError::internal("The Keychain item could not be removed.")
                    .with_detail(detail),
            )
        }
    }
}

fn defaults_read(domain: &str, key: &str) -> Option<String> {
    let defaults = macos_command("defaults", "/usr/bin/defaults");
    let output = Command::new(&defaults)
        .args(["read", domain, key])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(output_text(&output).trim().to_string())
}

fn detect_system_appearance_impl() -> SystemAppearance {
    let dark = defaults_read("-g", "AppleInterfaceStyle")
        .map(|value| value.eq_ignore_ascii_case("dark"))
        .unwrap_or(false);
    let accent_color = defaults_read("-g", "AppleAccentColor")
        .and_then(|value| value.trim().parse::<i32>().ok())
        .map(apple_accent_hex)
        .map(str::to_string);
    let high_contrast = defaults_read("com.apple.universalaccess", "increaseContrast")
        .as_deref()
        .and_then(parse_default_bool)
        .unwrap_or(false);
    SystemAppearance {
        dark,
        high_contrast,
        accent_color,
        font_family: Some("-apple-system".to_string()),
        theme_source: "defaults".to_string(),
        accent_source: "defaults".to_string(),
    }
}

fn notify_impl(title: &str, body: &str) -> bool {
    let script = format!(
        "display notification \"{}\" with title \"{}\"",
        applescript_escape(body),
        applescript_escape(title)
    );
    osascript(&script)
        .map(|output| output.status.success())
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// PlatformIntegration
// ---------------------------------------------------------------------------

pub struct MacPlatform;

pub fn platform() -> &'static MacPlatform {
    &MacPlatform
}

impl PlatformIntegration for MacPlatform {
    fn platform_id(&self) -> &'static str {
        "macos"
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            platform: "macos".to_string(),
            family: "macos".to_string(),
            supports_shell_menu: false,
            supports_shell_extension: false,
            supports_default_file_manager: false,
            supports_wsl: false,
            supports_share: false,
            supports_mounts: true,
            supports_udisks: false,
            supports_desktop_launcher: true,
            supports_keyring: which("security").is_some(),
            supports_portal: false,
            supports_os_notifications: true,
            supports_taskbar_overlay: false,
            supports_jump_list: false,
            supports_high_contrast: true,
            supports_accent_color: true,
            supports_long_paths: true,
            default_file_manager_label: "Finder cannot be replaced as the default file manager"
                .to_string(),
            supports_drive_tools: true,
            supports_mount_images: true,
            supports_map_network_drive: false,
            supports_connect_to_server: true,
            supports_network_discovery: true,
            supports_cloud_provider_actions: false,
            supports_portable_devices: false,
        }
    }

    fn extract_icon(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError> {
        mac_impl::extract_shell_image(path, size)
    }

    fn extract_thumbnail(&self, path: &Path, size: u32) -> Result<IconImage, KestrelError> {
        mac_impl::extract_thumbnail(path, size)
    }

    fn icon_overlays(&self, path: &Path) -> Vec<IconOverlay> {
        let mut overlays = Vec::new();
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() {
                overlays.push(IconOverlay {
                    kind: "shortcut".to_string(),
                    label: "Alias".to_string(),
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
        let lower = path
            .file_name()
            .map(|name| name.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if lower.ends_with(".webloc") || lower.ends_with(".url") {
            overlays.push(IconOverlay {
                kind: "shortcut".to_string(),
                label: "Web location".to_string(),
                overlay_index: None,
            });
        }
        overlays
    }

    fn open_with_default(&self, path: &Path) -> Result<(), KestrelError> {
        mac_impl::open_with_default_app(path)
    }

    fn open_url(&self, url: &str) -> Result<(), KestrelError> {
        mac_impl::open_url(url)
    }

    fn open_uri_portal(&self, uri: &str) -> Result<(), KestrelError> {
        mac_impl::open_url(uri)
    }

    fn open_with_apps(&self, path: &Path) -> Vec<OpenWithApp> {
        let mut apps = vec![OpenWithApp {
            id: "default".to_string(),
            name: "Default app".to_string(),
            is_default: true,
        }];
        if let Ok(list) = mac_impl::open_with_apps(path) {
            for app in list {
                if apps.iter().any(|existing| existing.id == app.desktop_id) {
                    continue;
                }
                apps.push(OpenWithApp {
                    id: app.desktop_id,
                    name: app.name,
                    is_default: false,
                });
            }
        }
        apps
    }

    fn open_with_app(&self, path: &Path, app_id: &str) -> Result<(), KestrelError> {
        mac_impl::open_with_app_id(path, app_id)
    }

    fn open_with_chooser(&self, path: &Path) -> Result<(), KestrelError> {
        mac_impl::open_with_chooser(path)
    }

    fn open_with_program(&self, program: &Path, path: &Path) -> Result<(), KestrelError> {
        crate::phase6::open_with_program(program, path)
    }

    fn list_roots(&self) -> Vec<RootInfo> {
        mac_impl::list_roots()
    }

    fn list_mounts(&self) -> Vec<MountInfo> {
        crate::phase10::list_drives_impl()
            .into_iter()
            .filter(|drive| drive.is_mounted() && !drive.mount_point.is_empty())
            .map(|drive| MountInfo {
                id: drive.id.clone(),
                label: drive.label.clone(),
                mount_point: drive.mount_point.clone(),
                device: drive.device.clone(),
                fs_type: drive.fs_type.clone(),
                total_bytes: drive.total_bytes,
                free_bytes: drive.free_bytes,
                removable: drive.removable,
                optical: drive.optical,
                transport: if drive.network {
                    "network".to_string()
                } else if drive.removable {
                    "usb".to_string()
                } else {
                    "internal".to_string()
                },
                source: drive.source.clone(),
            })
            .collect()
    }

    fn mount_volume(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::mount_drive_impl(id)
    }

    fn unmount_volume(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::unmount_drive_impl(id)
    }

    fn eject_volume(&self, id: &str) -> Result<(), KestrelError> {
        crate::phase10::eject_drive_impl(id)
    }

    fn enumerate_context_menu(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
        _owner_hwnd: usize,
    ) -> Result<Vec<ShellVerb>, KestrelError> {
        mac_impl::enumerate_context_menu(paths, background_dir)
    }

    fn invoke_context_menu_verb(
        &self,
        paths: &[PathBuf],
        background_dir: Option<&Path>,
        command_id: u32,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        mac_impl::invoke_context_menu_verb(paths, background_dir, command_id)
    }

    fn open_native_properties(
        &self,
        path: &Path,
        _page: Option<&str>,
        _owner_hwnd: usize,
    ) -> Result<(), KestrelError> {
        mac_impl::invoke_context_menu_verb(std::slice::from_ref(&path.to_path_buf()), None, 4)
    }

    fn open_default_apps_ui(&self, _owner_hwnd: usize) -> Result<(), KestrelError> {
        let open = macos_command("open", "/usr/bin/open");
        Command::new(&open)
            .arg("x-apple.systempreferences:com.apple.Desktop-Settings.extension")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| KestrelError::from_io(&error, None))
    }

    fn open_shortcut_location(&self, path: &Path) -> Result<(), KestrelError> {
        let target = crate::phase11::resolve_link(path)
            .ok()
            .and_then(|item| item.target)
            .filter(|target| !target.starts_with("http://") && !target.starts_with("https://"));
        if let Some(target) = target {
            let target_path = PathBuf::from(target);
            if target_path.exists() {
                let open = macos_command("open", "/usr/bin/open");
                return Command::new(&open)
                    .arg("-R")
                    .arg(&target_path)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map(|_| ())
                    .map_err(|error| KestrelError::from_io(&error, Some(&target_path)));
            }
        }
        open_command(path)
    }

    fn list_terminals(&self) -> Vec<TerminalInfo> {
        detect_terminals()
    }

    fn open_terminal(
        &self,
        path: &Path,
        override_id: Option<&str>,
    ) -> Result<OpenTerminalResult, KestrelError> {
        open_terminal_impl(path, override_id)
    }

    fn system_appearance(&self) -> SystemAppearance {
        detect_system_appearance_impl()
    }

    fn recent_documents(&self) -> Vec<RecentDocument> {
        Vec::new()
    }

    fn desktop_entry_status(&self) -> DesktopEntryStatus {
        desktop_entry_status_impl()
    }

    fn install_desktop_entry(
        &self,
        _exe: &Path,
        _icon: Option<&Path>,
    ) -> Result<DesktopEntryStatus, KestrelError> {
        install_desktop_entry_impl()
    }

    fn uninstall_desktop_entry(&self) -> Result<DesktopEntryStatus, KestrelError> {
        uninstall_desktop_entry_impl()
    }

    fn default_file_manager_status(&self, _backup_dir: &Path) -> DefaultFileManagerStatus {
        DefaultFileManagerStatus {
            supported: false,
            active: false,
            current_handler: Some("Finder".to_string()),
            backup_available: false,
            explanation: DEFAULT_FM_EXPLANATION.to_string(),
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
            "macOS does not allow apps to replace Finder as the default file manager.",
        )
        .with_detail(DEFAULT_FM_EXPLANATION))
    }

    fn secret_store(&self, key: &str, value: &str) -> Result<(), KestrelError> {
        secret_store_impl(key, value)
    }

    fn secret_lookup(&self, key: &str) -> Result<Option<String>, KestrelError> {
        secret_lookup_impl(key)
    }

    fn secret_delete(&self, key: &str) -> Result<(), KestrelError> {
        secret_delete_impl(key)
    }

    fn notify(&self, title: &str, body: &str) -> bool {
        notify_impl(title, body)
    }

    // ---- Phase 10 ---------------------------------------------------------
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_platform_capabilities_are_consistent() {
        let caps = platform().capabilities();
        assert_eq!(caps.platform, "macos");
        assert!(caps.supports_mounts);
        assert!(caps.supports_mount_images);
        assert!(caps.supports_os_notifications);
        assert!(!caps.supports_wsl);
        assert!(!caps.supports_default_file_manager);
    }

    #[test]
    fn detects_terminal_preference_order() {
        let terminals = detect_terminals();
        assert_eq!(terminals.len(), MACOS_TERMINALS.len());
        assert!(terminals.iter().filter(|t| t.preferred).count() <= 1);
    }

    #[test]
    fn open_terminal_rejects_missing_folder() {
        assert!(open_terminal_impl(Path::new("/definitely/not/here"), None).is_err());
    }
}
