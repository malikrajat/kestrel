//! Desktop-side platform bridge (Phase 9 item 9.01/9.06).
//!
//! All shared desktop code talks to the normalized [`PlatformIntegration`]
//! trait from `kestrel-core` through this module. OS-specific isolation
//! (helper process for Windows shell menus, timeouts, caching, diagnostics)
//! lives here so commands and the webview stay platform-agnostic.

use kestrel_core::{KestrelError, PlatformIntegration, ShellMenuResponse, ShellVerb};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Command;
use std::time::{Duration, Instant};
use tauri::WebviewWindow;

#[cfg_attr(not(windows), allow(dead_code))]
pub const SHELL_MENU_TIMEOUT_MS: u64 = 4000;
const SHELL_MENU_CACHE_TTL: Duration = Duration::from_secs(20);
const SHELL_MENU_CACHE_CAP: usize = 32;
#[cfg_attr(not(windows), allow(dead_code))]
const INVOKE_DETACH_WAIT_MS: u64 = 1200;

/// Returns the normalized platform implementation for the current host.
pub fn platform() -> &'static dyn PlatformIntegration {
    #[cfg(windows)]
    {
        kestrel_platform_win::platform()
    }
    #[cfg(target_os = "linux")]
    {
        kestrel_platform_linux::platform()
    }
    #[cfg(target_os = "macos")]
    {
        kestrel_platform_macos::platform()
    }
}

/// Stable executable path for shell integration installs (AppImage-aware).
pub fn stable_exe_path() -> PathBuf {
    if let Some(appimage) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) {
        return PathBuf::from(appimage);
    }
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("kestrel"))
}

/// Extracts the native window handle (HWND on Windows, 0 elsewhere).
pub fn window_hwnd(window: &WebviewWindow) -> usize {
    #[cfg(windows)]
    {
        window.hwnd().map(|hwnd| hwnd.0 as usize).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        0
    }
}

// ---------------------------------------------------------------------------
// Helper-process protocol (Windows shell menu isolation)
// ---------------------------------------------------------------------------

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellHelperRequest {
    /// `enumerate` | `invoke`
    pub operation: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub background_dir: Option<String>,
    #[serde(default)]
    pub owner_hwnd: usize,
    #[serde(default)]
    pub command_id: u32,
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellHelperResponse {
    pub ok: bool,
    #[serde(default)]
    pub verbs: Option<Vec<ShellVerb>>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub error_detail: Option<String>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl ShellHelperResponse {
    pub fn from_error(error: &KestrelError) -> Self {
        Self {
            ok: false,
            verbs: None,
            error_code: Some(error.code.as_str().to_string()),
            error_message: Some(error.message.clone()),
            error_detail: error.detail.clone(),
        }
    }

    pub fn into_result(self) -> Result<Option<Vec<ShellVerb>>, KestrelError> {
        if self.ok {
            return Ok(self.verbs);
        }
        let message = self
            .error_message
            .unwrap_or_else(|| "Shell helper failed.".to_string());
        let code = match self.error_code.as_deref() {
            Some("NOT_FOUND") => kestrel_core::ErrorCode::NotFound,
            Some("ACCESS_DENIED") => kestrel_core::ErrorCode::AccessDenied,
            Some("ALREADY_EXISTS") => kestrel_core::ErrorCode::AlreadyExists,
            Some("NOT_A_DIRECTORY") => kestrel_core::ErrorCode::NotADirectory,
            Some("FILE_IN_USE") => kestrel_core::ErrorCode::FileInUse,
            Some("DISK_FULL") => kestrel_core::ErrorCode::DiskFull,
            Some("NAME_INVALID") => kestrel_core::ErrorCode::NameInvalid,
            Some("NAME_TOO_LONG") => kestrel_core::ErrorCode::NameTooLong,
            Some("NETWORK_UNAVAILABLE") => kestrel_core::ErrorCode::NetworkUnavailable,
            Some("PROVIDER_UNSUPPORTED") => kestrel_core::ErrorCode::ProviderUnsupported,
            Some("CANCELLED") => kestrel_core::ErrorCode::Cancelled,
            Some("INVALID_INPUT") => kestrel_core::ErrorCode::InvalidInput,
            _ => kestrel_core::ErrorCode::Internal,
        };
        let detail = self.error_detail.or(self.error_code);
        let mut error = KestrelError::new(code, message);
        if let Some(detail) = detail.filter(|value| !value.is_empty()) {
            error = error.with_detail(detail);
        }
        Err(error)
    }
}

/// Entry point for `kestrel --shell-helper <request.json> <response.json>`.
/// Runs without the Tauri runtime so a bad shell extension can only crash or
/// hang this disposable process.
pub fn run_shell_helper(request_path: &str, response_path: &str) -> i32 {
    let response = (|| -> ShellHelperResponse {
        let text = match fs::read_to_string(request_path) {
            Ok(text) => text,
            Err(error) => {
                return ShellHelperResponse {
                    ok: false,
                    verbs: None,
                    error_code: Some("INVALID_INPUT".to_string()),
                    error_message: Some("Could not read shell helper request.".to_string()),
                    error_detail: Some(error.to_string()),
                };
            }
        };
        let request: ShellHelperRequest = match serde_json::from_str(&text) {
            Ok(request) => request,
            Err(error) => {
                return ShellHelperResponse {
                    ok: false,
                    verbs: None,
                    error_code: Some("INVALID_INPUT".to_string()),
                    error_message: Some("Invalid shell helper request.".to_string()),
                    error_detail: Some(error.to_string()),
                };
            }
        };
        let paths: Vec<PathBuf> = request.paths.iter().map(PathBuf::from).collect();
        let background = request.background_dir.as_deref().map(Path::new);
        match request.operation.as_str() {
            "enumerate" => {
                match platform().enumerate_context_menu(&paths, background, request.owner_hwnd) {
                    Ok(verbs) => ShellHelperResponse {
                        ok: true,
                        verbs: Some(verbs),
                        error_code: None,
                        error_message: None,
                        error_detail: None,
                    },
                    Err(error) => ShellHelperResponse::from_error(&error),
                }
            }
            "invoke" => match platform().invoke_context_menu_verb(
                &paths,
                background,
                request.command_id,
                request.owner_hwnd,
            ) {
                Ok(()) => ShellHelperResponse {
                    ok: true,
                    verbs: None,
                    error_code: None,
                    error_message: None,
                    error_detail: None,
                },
                Err(error) => ShellHelperResponse::from_error(&error),
            },
            other => ShellHelperResponse {
                ok: false,
                verbs: None,
                error_code: Some("INVALID_INPUT".to_string()),
                error_message: Some(format!("Unknown shell helper operation: {other}")),
                error_detail: None,
            },
        }
    })();
    let json = serde_json::to_string(&response).unwrap_or_else(|_| {
        r#"{"ok":false,"errorMessage":"Could not serialize shell helper response."}"#.to_string()
    });
    let _ = fs::write(response_path, json);
    if response.ok {
        0
    } else {
        1
    }
}

// ---------------------------------------------------------------------------
// Shell menu cache
// ---------------------------------------------------------------------------

pub struct ShellMenuCache {
    entries: Mutex<HashMap<String, (Instant, Vec<ShellVerb>)>>,
}

impl Default for ShellMenuCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellMenuCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn key(paths: &[String], background: Option<&str>) -> String {
        let mut sorted = paths.to_vec();
        sorted.sort();
        format!("{}|{}", background.unwrap_or(""), sorted.join("\u{1f}"))
    }

    fn get(&self, key: &str) -> Option<Vec<ShellVerb>> {
        let mut guard = self.entries.lock();
        let (time, verbs) = guard.get(key)?;
        if time.elapsed() > SHELL_MENU_CACHE_TTL {
            guard.remove(key);
            return None;
        }
        Some(verbs.clone())
    }

    fn insert(&self, key: String, verbs: Vec<ShellVerb>) {
        let mut guard = self.entries.lock();
        if guard.len() >= SHELL_MENU_CACHE_CAP && !guard.contains_key(&key) {
            if let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, (time, _))| *time)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest);
            }
        }
        guard.insert(key, (Instant::now(), verbs));
    }

    pub fn invalidate_path(&self, path: &str) {
        self.entries.lock().retain(|key, _| !key.contains(path));
    }

    pub fn clear(&self) {
        self.entries.lock().clear();
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn helper_paths() -> (PathBuf, PathBuf) {
    let id = uuid::Uuid::new_v4();
    let dir = std::env::temp_dir().join("kestrel-shell-helper");
    let _ = fs::create_dir_all(&dir);
    (
        dir.join(format!("req-{id}.json")),
        dir.join(format!("resp-{id}.json")),
    )
}

#[cfg_attr(not(windows), allow(dead_code))]
fn cleanup_helper_files(request: &Path, response: &Path) {
    let _ = fs::remove_file(request);
    let _ = fs::remove_file(response);
}

#[cfg(windows)]
fn run_helper_process(
    request: &ShellHelperRequest,
    wait_ms: u64,
    detach_on_timeout: bool,
) -> Result<Option<ShellHelperResponse>, KestrelError> {
    let (request_path, response_path) = helper_paths();
    let json = serde_json::to_string(request)
        .map_err(|error| KestrelError::internal(error.to_string()))?;
    fs::write(&request_path, json)
        .map_err(|error| KestrelError::from_io(&error, Some(&request_path)))?;
    let exe = std::env::current_exe()
        .map_err(|error| KestrelError::internal(format!("current_exe failed: {error}")))?;
    let mut child = Command::new(&exe)
        .arg("--shell-helper")
        .arg(&request_path)
        .arg(&response_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| KestrelError::from_io(&error, Some(&exe)))?;
    let started = Instant::now();
    loop {
        if response_path.is_file() {
            if let Ok(text) = fs::read_to_string(&response_path) {
                if let Ok(parsed) = serde_json::from_str::<ShellHelperResponse>(&text) {
                    let _ = child.wait();
                    cleanup_helper_files(&request_path, &response_path);
                    return Ok(Some(parsed));
                }
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                // Give the response file a brief chance to appear.
                if let Ok(text) = fs::read_to_string(&response_path) {
                    if let Ok(parsed) = serde_json::from_str::<ShellHelperResponse>(&text) {
                        cleanup_helper_files(&request_path, &response_path);
                        return Ok(Some(parsed));
                    }
                }
                cleanup_helper_files(&request_path, &response_path);
                return Err(KestrelError::internal(format!(
                    "Shell helper exited with {status} without a response."
                )));
            }
            Ok(None) => {}
            Err(error) => {
                let _ = child.kill();
                cleanup_helper_files(&request_path, &response_path);
                return Err(KestrelError::internal(format!(
                    "Could not poll shell helper: {error}"
                )));
            }
        }
        if started.elapsed() >= Duration::from_millis(wait_ms) {
            if detach_on_timeout {
                // Verb likely opened a modal dialog/launcher and remains alive.
                cleanup_helper_files(&request_path, &response_path);
                return Ok(None);
            }
            let _ = child.kill();
            let _ = child.wait();
            cleanup_helper_files(&request_path, &response_path);
            return Ok(Some(ShellHelperResponse {
                ok: false,
                verbs: None,
                error_code: Some("TIMEOUT".to_string()),
                error_message: Some(format!(
                    "The Windows shell context menu did not respond within {wait_ms} ms."
                )),
                error_detail: Some(
                    "A third-party shell extension may be hung. Try disabling shell verbs in Settings, or retry."
                        .to_string(),
                ),
            }));
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(not(windows))]
#[allow(dead_code)]
fn run_helper_process(
    _request: &ShellHelperRequest,
    _wait_ms: u64,
    _detach_on_timeout: bool,
) -> Result<Option<ShellHelperResponse>, KestrelError> {
    Err(KestrelError::internal(
        "Shell helper process is only used on Windows.",
    ))
}

/// Enumerates the shell context menu with caching, isolation and timeout.
pub fn enumerate_shell_menu(
    cache: &ShellMenuCache,
    paths: Vec<String>,
    background: Option<String>,
    owner_hwnd: usize,
    force_refresh: bool,
) -> Result<ShellMenuResponse, KestrelError> {
    let key = ShellMenuCache::key(&paths, background.as_deref());
    if !force_refresh {
        if let Some(verbs) = cache.get(&key) {
            return Ok(ShellMenuResponse {
                verbs,
                cached: true,
                elapsed_ms: 0,
                warning: None,
                isolation: "cache".to_string(),
            });
        }
    }
    let started = Instant::now();
    #[cfg(windows)]
    {
        let request = ShellHelperRequest {
            operation: "enumerate".to_string(),
            paths: paths.clone(),
            background_dir: background.clone(),
            owner_hwnd,
            command_id: 0,
        };
        let response = run_helper_process(&request, SHELL_MENU_TIMEOUT_MS, false)?;
        let elapsed = started.elapsed().as_millis() as u64;
        let response = response.unwrap_or(ShellHelperResponse {
            ok: false,
            verbs: None,
            error_code: Some("TIMEOUT".to_string()),
            error_message: Some("The Windows shell context menu timed out.".to_string()),
            error_detail: None,
        });
        match response.into_result() {
            Ok(verbs) => {
                let verbs = verbs.unwrap_or_default();
                cache.insert(key, verbs.clone());
                Ok(ShellMenuResponse {
                    verbs,
                    cached: false,
                    elapsed_ms: elapsed,
                    warning: None,
                    isolation: "process-helper".to_string(),
                })
            }
            Err(error) => {
                let handlers = platform().context_menu_diagnostic_handlers(
                    &paths.iter().map(PathBuf::from).collect::<Vec<_>>(),
                    background.as_deref().map(Path::new),
                );
                tracing::warn!(
                    elapsed_ms = elapsed,
                    paths = ?paths,
                    background = ?background,
                    error = %error,
                    handlers = ?handlers,
                    "shell context menu enumeration failed"
                );
                if error.code == kestrel_core::ErrorCode::InvalidInput
                    || error.code == kestrel_core::ErrorCode::NotFound
                {
                    return Err(error);
                }
                let warning = match &error.detail {
                    Some(detail) if !detail.is_empty() => format!("{} ({detail})", error.message),
                    _ => error.message.clone(),
                };
                Ok(ShellMenuResponse {
                    verbs: Vec::new(),
                    cached: false,
                    elapsed_ms: elapsed,
                    warning: Some(warning),
                    isolation: "process-helper".to_string(),
                })
            }
        }
    }
    #[cfg(not(windows))]
    {
        let path_bufs: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        let verbs = platform().enumerate_context_menu(
            &path_bufs,
            background.as_deref().map(Path::new),
            owner_hwnd,
        )?;
        let elapsed = started.elapsed().as_millis() as u64;
        cache.insert(key, verbs.clone());
        Ok(ShellMenuResponse {
            verbs,
            cached: false,
            elapsed_ms: elapsed,
            warning: None,
            isolation: "in-process".to_string(),
        })
    }
}

/// Invokes a shell verb with isolation/timeout (Windows) or directly (Linux).
pub fn invoke_shell_menu(
    cache: &ShellMenuCache,
    paths: Vec<String>,
    background: Option<String>,
    command_id: u32,
    owner_hwnd: usize,
) -> Result<(), KestrelError> {
    let key = ShellMenuCache::key(&paths, background.as_deref());
    #[cfg(windows)]
    {
        let request = ShellHelperRequest {
            operation: "invoke".to_string(),
            paths: paths.clone(),
            background_dir: background.clone(),
            owner_hwnd,
            command_id,
        };
        let started = Instant::now();
        let response = run_helper_process(&request, INVOKE_DETACH_WAIT_MS, true)?;
        match response {
            Some(response) => match response.into_result() {
                Ok(_) => {
                    cache.invalidate_path(&key);
                    Ok(())
                }
                Err(error) => {
                    let handlers = platform().context_menu_diagnostic_handlers(
                        &paths.iter().map(PathBuf::from).collect::<Vec<_>>(),
                        background.as_deref().map(Path::new),
                    );
                    tracing::warn!(
                        elapsed_ms = started.elapsed().as_millis() as u64,
                        command_id,
                        paths = ?paths,
                        error = %error,
                        handlers = ?handlers,
                        "shell context menu verb failed"
                    );
                    Err(error)
                }
            },
            None => {
                // Verb stayed alive (modal dialog/launcher); treat as invoked.
                cache.invalidate_path(&key);
                Ok(())
            }
        }
    }
    #[cfg(not(windows))]
    {
        let path_bufs: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        platform().invoke_context_menu_verb(
            &path_bufs,
            background.as_deref().map(Path::new),
            command_id,
            owner_hwnd,
        )?;
        cache.invalidate_path(&key);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Operation/taskbar integration helpers
// ---------------------------------------------------------------------------

pub fn set_taskbar_overlay(hwnd: usize, state: &str) -> bool {
    platform().set_taskbar_overlay(hwnd, state)
}

pub fn flash_window(hwnd: usize) -> bool {
    platform().flash_window(hwnd)
}

pub fn sync_window_theme(hwnd: usize, dark: bool, high_contrast: bool) -> Result<(), KestrelError> {
    platform().set_window_theme(hwnd, dark, high_contrast)
}

/// One task or recent-place entry in the Windows taskbar Jump List.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListTask {
    pub title: String,
    pub description: String,
    pub arguments: String,
}

/// Associates the process with the installer shortcut's Windows AppUserModelID.
pub fn set_app_user_model_id(app_id: &str) -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        kestrel_platform_win::set_app_user_model_id(app_id)
    }
    #[cfg(not(windows))]
    {
        let _ = app_id;
        Ok(())
    }
}

/// Starts the lightweight Windows background helper that owns Win+Shift+E.
pub fn ensure_hotkey_daemon() -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        kestrel_platform_win::ensure_hotkey_daemon()
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

/// Runs the Windows background hotkey helper message loop.
pub fn run_hotkey_daemon() -> i32 {
    #[cfg(windows)]
    {
        kestrel_platform_win::run_hotkey_daemon()
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// Replaces taskbar Jump List quick tasks and recent places (Windows only).
pub fn update_jump_list(
    app_id: &str,
    exe: &Path,
    tasks: &[JumpListTask],
    recent: &[JumpListTask],
) -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        let convert = |items: &[JumpListTask]| -> Vec<kestrel_platform_win::JumpListLink> {
            items
                .iter()
                .map(|item| kestrel_platform_win::JumpListLink {
                    title: item.title.clone(),
                    description: item.description.clone(),
                    arguments: item.arguments.clone(),
                })
                .collect()
        };
        let tasks = convert(tasks);
        let recent = convert(recent);
        kestrel_platform_win::update_jump_list(app_id, exe, &tasks, &recent)
    }
    #[cfg(not(windows))]
    {
        let _ = (app_id, exe, tasks, recent);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_menu_cache_keys_sort_paths_and_invalidate() {
        let cache = ShellMenuCache::new();
        let key = ShellMenuCache::key(&["b".into(), "a".into()], None);
        assert_eq!(key, ShellMenuCache::key(&["a".into(), "b".into()], None));
        assert_ne!(key, ShellMenuCache::key(&["a".into()], Some("/tmp")));
        cache.insert(key.clone(), vec![ShellVerb::leaf(1, "Open")]);
        assert_eq!(cache.get(&key).unwrap().len(), 1);
        cache.invalidate_path("background-miss");
        assert!(cache.get(&key).is_some());
        cache.clear();
        assert!(cache.get(&key).is_none());
    }

    #[test]
    fn shell_menu_cache_evicts_oldest_when_full() {
        let cache = ShellMenuCache::new();
        for index in 0..SHELL_MENU_CACHE_CAP + 4 {
            cache.insert(
                format!("k{index}"),
                vec![ShellVerb::leaf(index as u32, "Verb")],
            );
        }
        assert!(cache.get("k0").is_none());
        assert!(cache.get("k3").is_none());
        assert!(cache.get("k4").is_some());
    }

    #[test]
    fn helper_response_roundtrips_errors_and_verbs() {
        let error = KestrelError::invalid_input("bad").with_detail("detail");
        let response = ShellHelperResponse::from_error(&error);
        let json = serde_json::to_string(&response).unwrap();
        let parsed: ShellHelperResponse = serde_json::from_str(&json).unwrap();
        let err = parsed.into_result().unwrap_err();
        assert_eq!(err.code, kestrel_core::ErrorCode::InvalidInput);
        assert!(err.message.contains("bad"));
        assert_eq!(err.detail.as_deref(), Some("detail"));
        let ok = ShellHelperResponse {
            ok: true,
            verbs: Some(vec![ShellVerb::separator(), ShellVerb::leaf(7, "Open")]),
            error_code: None,
            error_message: None,
            error_detail: None,
        };
        assert_eq!(ok.into_result().unwrap().unwrap().len(), 2);
    }

    #[test]
    fn platform_bridge_reports_capabilities_without_os_branching_in_callers() {
        let caps = platform().capabilities();
        assert!(!caps.platform.is_empty());
        assert!(caps.supports_default_file_manager || cfg!(target_os = "macos"));
    }

    #[test]
    fn system_appearance_font_and_sources_are_present() {
        let appearance = platform().system_appearance();
        assert!(!appearance.theme_source.is_empty());
        if let Some(color) = appearance.accent_color {
            assert!(color.starts_with('#'));
        }
    }
}
