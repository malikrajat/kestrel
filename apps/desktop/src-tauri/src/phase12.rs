//! Phase 12 Tauri commands: Nearby Transfer, consolidated share helpers,
//! custom actions / Services equivalent, Quick Actions v2 and settings
//! export/import.

use crate::commands::{apply_settings_side_effects, map_preview_error, AppState};
use crate::platform_bridge;
use kestrel_core::phase12::{
    builtin_actions, plan_custom_action, ActionResult, CustomActionCatalog, CustomActionDefinition,
    FileHashResult, PlannedInvocation, SettingsTransferResult, BUILTIN_OPEN_TERMINAL,
    BUILTIN_OPEN_VSCODE, BUILTIN_SHA256,
};
use kestrel_core::{KestrelError, Settings};
use kestrel_preview::{
    ConvertImageRequest, ConvertImageResult, CreatePdfRequest, CreatePdfResult, QuickUndoResult,
};
use kestrel_transfer::{
    DiscoveredDevice, IncomingDecision, NearbyStatus, SenderSession, TransferJob,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::State;

// ---------------------------------------------------------------------------
// Nearby Transfer commands (items 12.01/12.02)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartNearbySendRequest {
    pub target: DiscoveredDevice,
    pub paths: Vec<String>,
}

#[tauri::command]
pub fn get_nearby_status(state: State<'_, AppState>) -> NearbyStatus {
    state.nearby.node().status()
}

#[tauri::command]
pub async fn discover_nearby_devices(
    state: State<'_, AppState>,
    request_id: Option<String>,
) -> Result<Vec<DiscoveredDevice>, KestrelError> {
    let _ = request_id;
    state.nearby.node().discover(1600).await
}

#[tauri::command]
pub async fn start_nearby_send(
    state: State<'_, AppState>,
    request: StartNearbySendRequest,
) -> Result<SenderSession, KestrelError> {
    state
        .nearby
        .node()
        .begin_send(request.target, request.paths)
        .await
}

#[tauri::command]
pub fn confirm_nearby_pairing(
    state: State<'_, AppState>,
    session_id: String,
    code: String,
) -> Result<(), KestrelError> {
    state.nearby.node().confirm_sender_code(&session_id, &code)
}

#[tauri::command]
pub fn respond_nearby_offer(
    state: State<'_, AppState>,
    pairing_id: String,
    accept: bool,
    destination: Option<String>,
    always_allow: Option<bool>,
    sender_device_id: Option<String>,
) -> Result<(), KestrelError> {
    // The sender-supplied device id is self-declared and not trusted for
    // auto-accept; "Always allow" pins the authenticated TLS certificate
    // fingerprint recorded by the node for this pending offer.
    let _ = sender_device_id;
    let remember = accept && always_allow.unwrap_or(false);
    let pinned = if remember {
        Some(
            state
                .nearby
                .node()
                .incoming_fingerprint(&pairing_id)
                .ok_or_else(|| {
                    KestrelError::not_found(
                        "That incoming Nearby Transfer request is no longer waiting.",
                    )
                })?,
        )
    } else {
        None
    };
    state.nearby.node().respond_incoming(
        &pairing_id,
        IncomingDecision {
            accept,
            destination,
        },
    )?;
    if let Some(fingerprint) = pinned {
        let saved = state.store.modify(|settings| {
            let allowed = &mut settings.nearby_transfer.allowed_devices;
            if !allowed
                .iter()
                .any(|pinned| pinned.eq_ignore_ascii_case(&fingerprint))
            {
                allowed.push(fingerprint.clone());
            }
        })?;
        state
            .nearby
            .node()
            .update_allowed_devices(saved.nearby_transfer.allowed_devices);
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_nearby_transfer(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), KestrelError> {
    state.nearby.node().cancel_job(&job_id)
}

#[tauri::command]
pub fn pause_nearby_transfer(
    state: State<'_, AppState>,
    job_id: String,
    paused: bool,
) -> Result<(), KestrelError> {
    state.nearby.node().set_job_paused(&job_id, paused)
}

#[tauri::command]
pub fn list_nearby_transfers(state: State<'_, AppState>) -> Vec<TransferJob> {
    state.nearby.node().list_jobs()
}

// ---------------------------------------------------------------------------
// Custom Actions / Services equivalent (item 12.04)
// ---------------------------------------------------------------------------

fn find_in_path(name: &str) -> Option<PathBuf> {
    if name.trim().is_empty() {
        return None;
    }
    let direct = Path::new(name);
    if direct.components().count() > 1 && direct.is_file() {
        return Some(direct.to_path_buf());
    }
    let path_var = std::env::var_os("PATH")?;
    let candidates: Vec<String> = if cfg!(windows) {
        let mut list = vec![name.to_string()];
        if !name.to_ascii_lowercase().ends_with(".exe") {
            for ext in [".exe", ".cmd", ".bat"] {
                list.insert(0, format!("{name}{ext}"));
            }
        }
        list
    } else {
        vec![name.to_string()]
    };
    for dir in std::env::split_paths(&path_var) {
        for candidate in &candidates {
            let full = dir.join(candidate);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

fn detect_vscode_command() -> Option<PathBuf> {
    if let Some(override_path) = std::env::var_os("KESTREL_VSCODE") {
        let path = PathBuf::from(override_path);
        if path.is_file() {
            return Some(path);
        }
    }
    find_in_path("code")
}

#[tauri::command]
pub async fn list_custom_actions(
    state: State<'_, AppState>,
) -> Result<CustomActionCatalog, KestrelError> {
    let store = Arc::clone(&state.store);
    tokio::task::spawn_blocking(move || CustomActionCatalog {
        actions: store.get().actions.custom_actions,
        builtins: builtin_actions(detect_vscode_command().is_some()),
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Custom actions task failed.").with_detail(error.to_string())
    })
}

pub(crate) fn hash_files(paths: &[String]) -> Result<Vec<FileHashResult>, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one file to calculate checksums.",
        ));
    }
    let mut results = Vec::new();
    let mut buffer = vec![0u8; 64 * 1024];
    for raw in paths {
        let path = Path::new(raw);
        let meta = fs::metadata(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        if meta.is_dir() {
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let mut file =
            fs::File::open(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        let mut hasher = Sha256::new();
        let mut total = 0u64;
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            total += read as u64;
        }
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| raw.clone());
        results.push(FileHashResult {
            path: raw.clone(),
            name,
            sha256: hex::encode(hasher.finalize()),
            size: total,
        });
    }
    if results.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one file to calculate checksums.",
        ));
    }
    Ok(results)
}

fn terminal_target(paths: &[String]) -> String {
    let Some(first) = paths.first() else {
        return String::new();
    };
    let path = Path::new(first);
    if paths.len() == 1 && path.is_dir() {
        return first.clone();
    }
    path.parent()
        .map(|parent| parent.to_string_lossy().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| first.clone())
}

fn spawn_error(program: &str, error: std::io::Error) -> KestrelError {
    let bare_command = !program.contains('/') && !program.contains('\\');
    let missing = error.kind() == std::io::ErrorKind::NotFound
        || (bare_command && error.kind() == std::io::ErrorKind::PermissionDenied);
    if missing {
        KestrelError::not_found(format!("The action program could not be found: {program}"))
            .with_detail(error.to_string())
    } else {
        KestrelError::from_io(&error, Some(Path::new(program)))
    }
}

#[cfg(windows)]
fn apply_console_flags(command: &mut Command, action: &CustomActionDefinition) {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if action.open_terminal {
        command.creation_flags(CREATE_NEW_CONSOLE);
    } else if action.run_hidden {
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

#[cfg(not(windows))]
fn apply_console_flags(_command: &mut Command, _action: &CustomActionDefinition) {}

#[cfg(target_os = "macos")]
fn pox_shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(target_os = "macos")]
fn pox_applescript_escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
}

#[cfg(target_os = "macos")]
fn macos_terminal_wrapper(invocation: &PlannedInvocation, args: &[String]) -> Option<Command> {
    let mut line = String::new();
    if let Some(dir) = invocation
        .working_directory
        .as_deref()
        .filter(|dir| !dir.is_empty())
    {
        line.push_str("cd ");
        line.push_str(&pox_shell_quote(dir));
        line.push_str(" && ");
    }
    let path_value = invocation.paths.first().cloned().unwrap_or_default();
    let paths_value = invocation.paths.join("\n");
    let name_value = invocation
        .paths
        .first()
        .and_then(|path| Path::new(path).file_name())
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let dir_value = invocation.working_directory.as_deref().unwrap_or("");
    for (key, value) in [
        ("KESTREL_PATH", path_value.as_str()),
        ("KESTREL_PATHS", paths_value.as_str()),
        ("KESTREL_NAME", name_value.as_str()),
        ("KESTREL_DIR", dir_value),
    ] {
        line.push_str("export ");
        line.push_str(key);
        line.push('=');
        line.push_str(&pox_shell_quote(value));
        line.push_str("; ");
    }
    line.push_str(&pox_shell_quote(&invocation.command));
    for arg in args {
        line.push(' ');
        line.push_str(&pox_shell_quote(arg));
    }
    let script = format!(
        "tell application \"Terminal\" to do script \"{}\"",
        pox_applescript_escape(&line)
    );
    let osascript = if Path::new("/usr/bin/osascript").is_file() {
        PathBuf::from("/usr/bin/osascript")
    } else {
        find_in_path("osascript")?
    };
    let mut command = Command::new(osascript);
    command.arg("-e").arg(script);
    Some(command)
}

fn terminal_wrapper(invocation: &PlannedInvocation, args: &[String]) -> Option<Command> {
    #[cfg(target_os = "macos")]
    {
        return macos_terminal_wrapper(invocation, args);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let program = &invocation.command;
        let override_term = std::env::var("KESTREL_TERMINAL").ok();
        let mut candidates: Vec<(String, PathBuf)> = Vec::new();
        if let Some(term) = override_term.filter(|value| !value.trim().is_empty()) {
            if let Some(path) = find_in_path(&term) {
                candidates.push((term, path));
            }
        }
        for name in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
            if let Some(path) = find_in_path(name) {
                candidates.push((name.to_string(), path));
            }
        }
        let (name, path) = candidates.into_iter().next()?;
        let mut command = Command::new(path);
        if name.contains("gnome-terminal") {
            command.arg("--").arg(program).args(args);
        } else {
            command.arg("-e").arg(program).args(args);
        }
        Some(command)
    }
}

fn spawn_custom_invocation(
    invocation: &PlannedInvocation,
    action: &CustomActionDefinition,
    windows: bool,
) -> Result<(), KestrelError> {
    let mut command = if action.open_terminal && !windows {
        match terminal_wrapper(invocation, &invocation.args) {
            Some(command) => command,
            None => {
                let mut direct = Command::new(&invocation.command);
                direct.args(&invocation.args);
                direct
            }
        }
    } else {
        let mut direct = Command::new(&invocation.command);
        direct.args(&invocation.args);
        direct
    };
    if let Some(working_directory) = invocation.working_directory.as_deref() {
        let dir = Path::new(working_directory);
        if !dir.is_dir() {
            return Err(
                KestrelError::not_found("The action working directory does not exist.")
                    .with_location(working_directory),
            );
        }
        command.current_dir(dir);
    }
    command.env(
        "KESTREL_PATH",
        invocation.paths.first().cloned().unwrap_or_default(),
    );
    command.env("KESTREL_PATHS", invocation.paths.join("\n"));
    command.env(
        "KESTREL_NAME",
        invocation
            .paths
            .first()
            .and_then(|path| Path::new(path).file_name())
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    command.env(
        "KESTREL_DIR",
        invocation.working_directory.clone().unwrap_or_default(),
    );
    if action.run_hidden && !action.open_terminal {
        command.stdin(Stdio::null());
        command.stdout(Stdio::null());
        command.stderr(Stdio::null());
    }
    apply_console_flags(&mut command, action);
    command
        .spawn()
        .map_err(|error| spawn_error(&invocation.command, error))?;
    Ok(())
}

async fn run_builtin_action(
    state: State<'_, AppState>,
    action_id: String,
    paths: Vec<String>,
) -> Result<ActionResult, KestrelError> {
    let builtins = builtin_actions(detect_vscode_command().is_some());
    let Some(info) = builtins.into_iter().find(|item| item.id == action_id) else {
        return Err(KestrelError::not_found(
            "That built-in action could not be found.",
        ));
    };
    if !info.available {
        return Err(KestrelError::unsupported(
            info.unavailable_reason
                .unwrap_or_else(|| "This built-in action is not available.".to_string()),
        ));
    }
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one item before running an action.",
        ));
    }
    match action_id.as_str() {
        BUILTIN_OPEN_TERMINAL => {
            let target = terminal_target(&paths);
            if target.is_empty() {
                return Err(KestrelError::invalid_input("No folder was selected."));
            }
            let terminal_override = state.store.get().integrations.terminal_override;
            let override_value = (!terminal_override.trim().is_empty())
                .then_some(terminal_override)
                .filter(|value| !value.trim().is_empty());
            let target_clone = target.clone();
            let result = tokio::task::spawn_blocking(move || {
                platform_bridge::platform()
                    .open_terminal(Path::new(&target_clone), override_value.as_deref())
            })
            .await
            .map_err(|error| {
                KestrelError::internal("Terminal launch task failed.")
                    .with_detail(error.to_string())
            })??;
            Ok(ActionResult {
                action_id,
                action_name: info.name,
                kind: "terminal".to_string(),
                launched: 1,
                message: Some(format!("Opened in {}.", result.terminal_name)),
                hashes: Vec::new(),
            })
        }
        BUILTIN_OPEN_VSCODE => {
            let Some(code_path) = detect_vscode_command() else {
                return Err(KestrelError::unsupported(
                    "Visual Studio Code (code command) was not detected on this computer.",
                ));
            };
            let code_path_string = code_path.to_string_lossy().to_string();
            let spawn_paths = paths.clone();
            tokio::task::spawn_blocking(move || -> Result<(), KestrelError> {
                // Invoke the shim directly so Rust's Windows batch-file
                // escaping protects file names passed as arguments. A manual
                // `cmd.exe /C` wrapper would allow command injection through
                // crafted file names.
                let mut command = Command::new(&code_path);
                command.args(&spawn_paths);
                command
                    .spawn()
                    .map_err(|error| spawn_error(&code_path_string, error))?;
                Ok(())
            })
            .await
            .map_err(|error| {
                KestrelError::internal("VS Code launch task failed.").with_detail(error.to_string())
            })??;
            Ok(ActionResult {
                action_id,
                action_name: info.name,
                kind: "vscode".to_string(),
                launched: 1,
                message: Some("Opened in Visual Studio Code.".to_string()),
                hashes: Vec::new(),
            })
        }
        BUILTIN_SHA256 => {
            let path_count = paths.len();
            let hashes = tokio::task::spawn_blocking(move || hash_files(&paths))
                .await
                .map_err(|error| {
                    KestrelError::internal("Checksum task failed.").with_detail(error.to_string())
                })??;
            let count = hashes.len();
            Ok(ActionResult {
                action_id,
                action_name: info.name,
                kind: "hashes".to_string(),
                launched: 0,
                message: Some(if count == path_count {
                    format!("Calculated SHA-256 for {count} file(s).")
                } else {
                    format!("Calculated SHA-256 for {count} file(s); folders were skipped.")
                }),
                hashes,
            })
        }
        _ => Err(KestrelError::not_found(
            "That built-in action could not be found.",
        )),
    }
}

#[tauri::command]
pub async fn run_custom_action(
    state: State<'_, AppState>,
    action_id: String,
    paths: Vec<String>,
) -> Result<ActionResult, KestrelError> {
    if action_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("An action id is required."));
    }
    if action_id.starts_with("builtin:") {
        return run_builtin_action(state, action_id, paths).await;
    }
    let action = state
        .store
        .get()
        .actions
        .custom_actions
        .into_iter()
        .find(|item| item.id == action_id)
        .ok_or_else(|| KestrelError::not_found("That custom action no longer exists."))?;
    let planned =
        plan_custom_action(&action, &paths, cfg!(windows)).map_err(KestrelError::invalid_input)?;
    let action_for_spawn = action.clone();
    let launched = tokio::task::spawn_blocking(move || -> Result<usize, KestrelError> {
        let mut launched = 0usize;
        for invocation in &planned {
            spawn_custom_invocation(invocation, &action_for_spawn, cfg!(windows))?;
            launched += 1;
        }
        Ok(launched)
    })
    .await
    .map_err(|error| {
        KestrelError::internal("Action launch task failed.").with_detail(error.to_string())
    })??;
    Ok(ActionResult {
        action_id: action.id,
        action_name: action.name,
        kind: "launched".to_string(),
        launched,
        message: None,
        hashes: Vec::new(),
    })
}

#[tauri::command]
pub fn export_custom_actions(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<SettingsTransferResult, KestrelError> {
    let target = match path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        Some(value) => PathBuf::from(value),
        None => state.paths.config_dir.join("kestrel-actions.json"),
    };
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
        }
    }
    let actions = state.store.get().actions.custom_actions;
    let mut json = serde_json::to_string_pretty(&actions).map_err(|error| {
        KestrelError::internal("Could not serialize actions.").with_detail(error.to_string())
    })?;
    json.push('\n');
    write_atomic_file(&target, json.as_bytes())?;
    Ok(SettingsTransferResult {
        path: target.to_string_lossy().to_string(),
        bytes: json.len() as u64,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomActionImportResult {
    pub path: String,
    pub imported: usize,
    pub skipped: usize,
    pub total: usize,
}

pub(crate) fn merge_action_definitions(
    existing: Vec<CustomActionDefinition>,
    incoming: Vec<CustomActionDefinition>,
) -> (Vec<CustomActionDefinition>, usize, usize) {
    let mut result = existing;
    let mut seen: std::collections::HashSet<String> =
        result.iter().map(|item| item.id.clone()).collect();
    let mut imported = 0usize;
    let mut skipped = 0usize;
    for mut action in incoming {
        // Imported actions always require explicit confirmation, regardless of
        // the imported definition's confirm flag.
        action.confirm_before_run = true;
        if action.validate().is_err() || !seen.insert(action.id.clone()) {
            skipped += 1;
            continue;
        }
        result.push(action);
        imported += 1;
    }
    (result, imported, skipped)
}

#[tauri::command]
pub fn import_custom_actions(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<CustomActionImportResult, KestrelError> {
    let target = match path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        Some(value) => PathBuf::from(value),
        None => state.paths.config_dir.join("kestrel-actions.json"),
    };
    let content = fs::read_to_string(&target)
        .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
    let value: serde_json::Value = serde_json::from_str(&content).map_err(|error| {
        KestrelError::invalid_input("The actions file is not valid JSON.")
            .with_detail(error.to_string())
            .with_location(target.to_string_lossy().to_string())
    })?;
    let array_value = if value.is_array() {
        value
    } else if let Some(actions) = value.get("actions") {
        actions.clone()
    } else {
        return Err(KestrelError::invalid_input(
            "The actions file must contain a JSON array of actions.",
        )
        .with_location(target.to_string_lossy().to_string()));
    };
    let incoming: Vec<CustomActionDefinition> =
        serde_json::from_value(array_value).map_err(|error| {
            KestrelError::invalid_input("The actions file contains an invalid action definition.")
                .with_detail(error.to_string())
                .with_location(target.to_string_lossy().to_string())
        })?;
    let mut settings = state.store.get();
    let (merged, imported, skipped) =
        merge_action_definitions(settings.actions.custom_actions.clone(), incoming);
    let total = if imported > 0 {
        settings.actions.custom_actions = merged;
        let saved = state.store.update(settings)?;
        apply_settings_side_effects(&state, &saved);
        saved.actions.custom_actions.len()
    } else {
        settings.actions.custom_actions.len()
    };
    Ok(CustomActionImportResult {
        path: target.to_string_lossy().to_string(),
        imported,
        skipped,
        total,
    })
}

// ---------------------------------------------------------------------------
// Quick Actions v2 (item 12.05)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn create_pdf_from_images(
    request: CreatePdfRequest,
) -> Result<CreatePdfResult, KestrelError> {
    tokio::task::spawn_blocking(move || kestrel_preview::create_pdf_from_images(&request))
        .await
        .map_err(|error| {
            KestrelError::internal("PDF creation task failed.").with_detail(error.to_string())
        })?
        .map_err(map_preview_error)
}

#[tauri::command]
pub async fn convert_image(
    state: State<'_, AppState>,
    request: ConvertImageRequest,
) -> Result<ConvertImageResult, KestrelError> {
    let undo_dir = state.paths.cache_dir.join("quick-undo");
    tokio::task::spawn_blocking(move || kestrel_preview::convert_image_file(&request, &undo_dir))
        .await
        .map_err(|error| {
            KestrelError::internal("Image conversion task failed.").with_detail(error.to_string())
        })?
        .map_err(map_preview_error)
}

#[tauri::command]
pub async fn undo_quick_action(
    state: State<'_, AppState>,
    undo_id: String,
) -> Result<QuickUndoResult, KestrelError> {
    let undo_dir = state.paths.cache_dir.join("quick-undo");
    tokio::task::spawn_blocking(move || kestrel_preview::undo_quick_action(&undo_dir, &undo_id))
        .await
        .map_err(|error| {
            KestrelError::internal("Quick action undo task failed.").with_detail(error.to_string())
        })?
        .map_err(map_preview_error)
}

// ---------------------------------------------------------------------------
// Settings export / import and atomic write helper
// ---------------------------------------------------------------------------

fn write_atomic_file(target: &Path, bytes: &[u8]) -> Result<(), KestrelError> {
    let mut temp_name = target
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_default();
    temp_name.push(".tmp");
    let temp = target.with_file_name(temp_name);
    if let Err(error) = fs::write(&temp, bytes) {
        let _ = fs::remove_file(&temp);
        return Err(KestrelError::from_io(&error, Some(&temp)));
    }
    if let Err(error) = fs::rename(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(KestrelError::from_io(&error, Some(target)));
    }
    Ok(())
}

#[tauri::command]
pub fn export_settings(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<SettingsTransferResult, KestrelError> {
    let target = match path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        Some(value) => PathBuf::from(value),
        None => state.paths.config_dir.join("kestrel-settings-export.json"),
    };
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
        }
    }
    let json = state.store.get().to_json_pretty().map_err(|detail| {
        KestrelError::internal("Could not serialize settings.").with_detail(detail)
    })?;
    write_atomic_file(&target, json.as_bytes())?;
    Ok(SettingsTransferResult {
        path: target.to_string_lossy().to_string(),
        bytes: json.len() as u64,
    })
}

#[tauri::command]
pub async fn import_settings(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<Settings, KestrelError> {
    let target = match path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        Some(value) => PathBuf::from(value),
        None => state.paths.config_dir.join("kestrel-settings-export.json"),
    };
    let content = fs::read_to_string(&target)
        .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
    let imported = Settings::from_json_str(&content).map_err(|detail| {
        KestrelError::invalid_input("Settings import failed: the file is not valid.")
            .with_detail(detail)
            .with_location(target.to_string_lossy().to_string())
    })?;
    let updated = state.store.update(imported)?;
    apply_settings_side_effects(&state, &updated);
    let nearby = Arc::clone(&state.nearby);
    let config_settings = updated.clone();
    if let Err(error) = nearby.apply_settings(&config_settings).await {
        tracing::warn!(%error, "could not apply Nearby Transfer settings");
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use kestrel_core::ErrorCode;

    #[test]
    fn hash_files_matches_known_sha256_and_skips_folders() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("abc.txt");
        fs::write(&file, b"abc").unwrap();
        let hashes = hash_files(&[
            file.to_string_lossy().to_string(),
            dir.path().to_string_lossy().to_string(),
        ])
        .unwrap();
        assert_eq!(hashes.len(), 1);
        assert_eq!(hashes[0].name, "abc.txt");
        assert_eq!(hashes[0].size, 3);
        assert_eq!(
            hashes[0].sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let empty_dir = tempfile::tempdir().unwrap();
        let error = hash_files(&[empty_dir.path().to_string_lossy().to_string()]).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn merge_actions_skips_invalid_and_duplicate_ids() {
        let existing = vec![CustomActionDefinition {
            id: "tool-1".into(),
            name: "Existing".into(),
            command: "echo".into(),
            ..CustomActionDefinition::default()
        }];
        let incoming = vec![
            CustomActionDefinition {
                id: "tool-1".into(),
                name: "Duplicate".into(),
                command: "echo".into(),
                ..CustomActionDefinition::default()
            },
            CustomActionDefinition {
                id: "bad id".into(),
                name: "Bad".into(),
                command: "echo".into(),
                ..CustomActionDefinition::default()
            },
            CustomActionDefinition {
                id: "tool-2".into(),
                name: "Second".into(),
                command: "echo".into(),
                args: vec!["{paths}".into()],
                ..CustomActionDefinition::default()
            },
        ];
        let (merged, imported, skipped) = merge_action_definitions(existing, incoming);
        assert_eq!(merged.len(), 2);
        assert_eq!(imported, 1);
        assert_eq!(skipped, 2);
        // Imported actions always require confirmation, even if the file says otherwise.
        assert!(merged[1].confirm_before_run);
        let incoming_unconfirmed = vec![CustomActionDefinition {
            id: "tool-3".into(),
            name: "Unconfirmed".into(),
            command: "echo".into(),
            confirm_before_run: false,
            shell_mode: true,
            ..CustomActionDefinition::default()
        }];
        let (merged, imported, _) = merge_action_definitions(Vec::new(), incoming_unconfirmed);
        assert_eq!(imported, 1);
        assert!(merged[0].confirm_before_run);
    }

    #[test]
    fn custom_invocation_spawns_without_shell_interpolation_and_missing_program_is_typed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a b --flag.txt");
        fs::write(&file, b"hi").unwrap();
        let (program, args) = if cfg!(windows) {
            (
                "cmd.exe".to_string(),
                vec!["/C".to_string(), "exit".to_string(), "0".to_string()],
            )
        } else {
            ("/bin/true".to_string(), Vec::new())
        };
        let action = CustomActionDefinition {
            id: "spawn-test".into(),
            name: "Spawn".into(),
            command: program,
            args,
            run_hidden: true,
            ..CustomActionDefinition::default()
        };
        let planned = plan_custom_action(
            &action,
            &[file.to_string_lossy().to_string()],
            cfg!(windows),
        )
        .unwrap();
        spawn_custom_invocation(&planned[0], &action, cfg!(windows)).unwrap();

        let missing = CustomActionDefinition {
            id: "missing".into(),
            name: "Missing".into(),
            command: "definitely-not-a-real-kestrel-action-binary".into(),
            ..CustomActionDefinition::default()
        };
        let planned = plan_custom_action(
            &missing,
            &[file.to_string_lossy().to_string()],
            cfg!(windows),
        )
        .unwrap();
        let error = spawn_custom_invocation(&planned[0], &missing, cfg!(windows)).unwrap_err();
        assert_eq!(error.code, ErrorCode::NotFound);
    }
}
