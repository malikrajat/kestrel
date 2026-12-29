//! Extension / plugin API v1 (item 14.06).
//!
//! Plugins are declarative folders under `<config>/plugins/<id>/plugin.json`.
//! They declare capabilities/permissions and out-of-process action, preview,
//! column and archive providers. Execution always passes an argv array to a
//! known runtime (never a shell string), enforces a timeout and confines
//! entry paths to the plugin folder. The declared permission list is shown to
//! the user and exported to the child via `KESTREL_PLUGIN_PERMISSIONS`.

use crate::undo_store::write_atomic;
use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const PLUGIN_API_VERSION: u32 = 1;
pub const PLUGIN_PERMISSIONS: &[&str] = &[
    "filesystem:read",
    "filesystem:write",
    "process:spawn",
    "network",
    "clipboard",
];
const RUNTIMES: &[&str] = &["node", "python", "pwsh", "sh", "executable"];
const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 15_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PluginAction {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// `node` | `python` | `pwsh` | `sh` | `executable`
    pub runtime: String,
    /// Script or executable path relative to the plugin folder.
    pub entry: String,
    pub args: Vec<String>,
    #[serde(default = "default_true")]
    pub confirm: bool,
    #[serde(default)]
    pub read_only: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PluginPreviewProvider {
    pub id: String,
    pub name: String,
    pub extensions: Vec<String>,
    pub runtime: String,
    pub entry: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PluginColumnProvider {
    pub id: String,
    pub name: String,
    pub runtime: String,
    pub entry: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PluginArchiveProvider {
    pub id: String,
    pub name: String,
    pub extensions: Vec<String>,
    pub runtime: String,
    pub entry: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PluginManifest {
    pub api_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub author: String,
    pub permissions: Vec<String>,
    pub enabled: bool,
    pub actions: Vec<PluginAction>,
    pub preview_providers: Vec<PluginPreviewProvider>,
    pub column_providers: Vec<PluginColumnProvider>,
    pub archive_providers: Vec<PluginArchiveProvider>,
}

impl Default for PluginManifest {
    fn default() -> Self {
        Self {
            api_version: PLUGIN_API_VERSION,
            id: String::new(),
            name: String::new(),
            version: "1.0.0".into(),
            description: String::new(),
            author: String::new(),
            permissions: Vec::new(),
            enabled: true,
            actions: Vec::new(),
            preview_providers: Vec::new(),
            column_providers: Vec::new(),
            archive_providers: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub plugin_dir: String,
    pub manifest: PluginManifest,
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginCatalog {
    pub api_version: u32,
    pub plugins_dir: String,
    pub plugins: Vec<PluginInfo>,
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInvocationResult {
    pub path: String,
    pub success: bool,
    pub timed_out: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginActionResult {
    pub plugin_id: String,
    pub action_id: String,
    pub action_name: String,
    pub launched: usize,
    pub results: Vec<PluginInvocationResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginProviderResult {
    pub plugin_id: String,
    /// `preview` | `column` | `archive`
    pub kind: String,
    pub provider_id: String,
    pub output: String,
    pub invocation: PluginInvocationResult,
}

fn is_valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
}

fn relative_entry_ok(entry: &str) -> bool {
    if entry.trim().is_empty() || entry.len() > 512 || entry.contains('\0') {
        return false;
    }
    let path = Path::new(entry);
    !path.is_absolute()
        && !path.components().any(|component| {
            matches!(
                component,
                std::path::Component::ParentDir | std::path::Component::Prefix(_)
            )
        })
}

fn validate_runtime(runtime: &str) -> Result<(), String> {
    if RUNTIMES.contains(&runtime) {
        Ok(())
    } else {
        Err(format!(
            "runtime '{runtime}' is not supported (use node, python, pwsh, sh or executable)"
        ))
    }
}

fn validate_args(args: &[String]) -> Result<(), String> {
    if args.len() > 64 {
        return Err("at most 64 argument templates are allowed".into());
    }
    for arg in args {
        if arg.len() > 4096 || arg.contains('\0') {
            return Err("argument template is too long or contains NUL".into());
        }
    }
    Ok(())
}

fn validate_entry_list(
    kind: &str,
    id: &str,
    runtime: &str,
    entry: &str,
    args: &[String],
) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err(format!("{kind} id '{id}' is invalid"));
    }
    validate_runtime(runtime)?;
    if !relative_entry_ok(entry) {
        return Err(format!(
            "{kind} '{id}' entry must be a relative path inside the plugin folder"
        ));
    }
    validate_args(args)
}

impl PluginManifest {
    pub fn validate(&self) -> Result<(), String> {
        if self.api_version == 0 || self.api_version > PLUGIN_API_VERSION {
            return Err(format!(
                "plugin apiVersion {} is not supported (this build supports up to {})",
                self.api_version, PLUGIN_API_VERSION
            ));
        }
        if !is_valid_id(&self.id) {
            return Err("plugin id must be 1..=80 letters, digits, '.', '_' or '-'".into());
        }
        if self.name.trim().is_empty() || self.name.len() > 120 {
            return Err("plugin name must be 1..=120 characters".into());
        }
        if self.version.trim().is_empty() || self.version.len() > 40 {
            return Err("plugin version is required".into());
        }
        for permission in &self.permissions {
            if !PLUGIN_PERMISSIONS.contains(&permission.as_str()) {
                return Err(format!("unknown permission '{permission}'"));
            }
        }
        let mut ids = std::collections::BTreeSet::new();
        for action in &self.actions {
            validate_entry_list(
                "action",
                &action.id,
                &action.runtime,
                &action.entry,
                &action.args,
            )?;
            if !ids.insert(format!("action:{}", action.id)) {
                return Err(format!("duplicate action id '{}'", action.id));
            }
            if action.name.trim().is_empty() {
                return Err(format!("action '{}' needs a name", action.id));
            }
        }
        for preview in &self.preview_providers {
            validate_entry_list(
                "preview provider",
                &preview.id,
                &preview.runtime,
                &preview.entry,
                &preview.args,
            )?;
            if preview.extensions.is_empty()
                || preview.extensions.iter().any(|ext| {
                    !ext.starts_with('.')
                        || ext.len() < 2
                        || ext.contains('/')
                        || ext.contains('\\')
                })
            {
                return Err(format!(
                    "preview provider '{}' needs extensions like \".txt\"",
                    preview.id
                ));
            }
        }
        for column in &self.column_providers {
            validate_entry_list(
                "column provider",
                &column.id,
                &column.runtime,
                &column.entry,
                &column.args,
            )?;
        }
        for archive in &self.archive_providers {
            validate_entry_list(
                "archive provider",
                &archive.id,
                &archive.runtime,
                &archive.entry,
                &archive.args,
            )?;
            if archive.extensions.is_empty() {
                return Err(format!(
                    "archive provider '{}' needs at least one extension",
                    archive.id
                ));
            }
        }
        Ok(())
    }
}

pub fn read_plugin_manifest(plugin_dir: &Path) -> Result<PluginManifest, String> {
    let manifest_path = plugin_dir.join("plugin.json");
    let text = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("could not read {}: {error}", manifest_path.display()))?;
    let manifest: PluginManifest =
        serde_json::from_str(&text).map_err(|error| format!("invalid plugin.json: {error}"))?;
    manifest.validate()?;
    Ok(manifest)
}

/// Returns the canonical entry path, rejecting missing files or escapes from
/// the plugin folder.
pub fn resolve_entry(plugin_dir: &Path, entry: &str) -> Result<PathBuf, KestrelError> {
    if !relative_entry_ok(entry) {
        return Err(KestrelError::invalid_input(
            "Plugin entry must stay inside the plugin folder.",
        ));
    }
    let canonical_dir = fs::canonicalize(plugin_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(plugin_dir)))?;
    let candidate = plugin_dir.join(entry);
    let canonical = fs::canonicalize(&candidate)
        .map_err(|error| KestrelError::from_io(&error, Some(&candidate)))?;
    if !canonical.starts_with(&canonical_dir) {
        return Err(KestrelError::invalid_input(
            "Plugin entry escapes the plugin folder.",
        ));
    }
    if !canonical.is_file() {
        return Err(KestrelError::invalid_input("Plugin entry is not a file."));
    }
    Ok(strip_verbatim_prefix(canonical))
}

#[cfg(windows)]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().to_string();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

#[cfg(not(windows))]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    path
}

pub fn list_plugins(plugins_dir: &Path) -> PluginCatalog {
    let mut plugins = Vec::new();
    if let Ok(reader) = fs::read_dir(plugins_dir) {
        for entry in reader.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let manifest_path = dir.join("plugin.json");
            if !manifest_path.is_file() {
                continue;
            }
            match read_plugin_manifest(&dir) {
                Ok(manifest) => {
                    let mut error: Option<String> = None;
                    for action in &manifest.actions {
                        if let Err(reason) = resolve_entry(&dir, &action.entry) {
                            error = Some(format!("action '{}': {}", action.id, reason.message));
                            break;
                        }
                    }
                    plugins.push(PluginInfo {
                        plugin_dir: dir.to_string_lossy().to_string(),
                        manifest,
                        valid: error.is_none(),
                        error,
                    });
                }
                Err(error) => {
                    let fallback = PluginManifest {
                        id: entry.file_name().to_string_lossy().to_string(),
                        ..PluginManifest::default()
                    };
                    plugins.push(PluginInfo {
                        plugin_dir: dir.to_string_lossy().to_string(),
                        manifest: fallback,
                        valid: false,
                        error: Some(error),
                    });
                }
            }
        }
    }
    plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    PluginCatalog {
        api_version: PLUGIN_API_VERSION,
        plugins_dir: plugins_dir.to_string_lossy().to_string(),
        plugins,
        permissions: PLUGIN_PERMISSIONS
            .iter()
            .map(|value| (*value).to_string())
            .collect(),
    }
}

pub fn set_plugin_enabled(
    plugins_dir: &Path,
    plugin_id: &str,
    enabled: bool,
) -> Result<PluginInfo, KestrelError> {
    if !is_valid_id(plugin_id) {
        return Err(KestrelError::invalid_input("Invalid plugin id."));
    }
    let dir = plugins_dir.join(plugin_id);
    let manifest_path = dir.join("plugin.json");
    let text = fs::read_to_string(&manifest_path)
        .map_err(|error| KestrelError::from_io(&error, Some(&manifest_path)))?;
    let mut value: serde_json::Value = serde_json::from_str(&text).map_err(|error| {
        KestrelError::invalid_input("plugin.json is not valid JSON.").with_detail(error.to_string())
    })?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| KestrelError::invalid_input("plugin.json must be an object."))?;
    object.insert("enabled".into(), serde_json::Value::Bool(enabled));
    let json = serde_json::to_string_pretty(&value).map_err(|error| {
        KestrelError::internal("Could not serialize plugin.json.").with_detail(error.to_string())
    })?;
    write_atomic(&manifest_path, json.as_bytes())?;
    let manifest = read_plugin_manifest(&dir).map_err(KestrelError::invalid_input)?;
    Ok(PluginInfo {
        plugin_dir: dir.to_string_lossy().to_string(),
        manifest,
        valid: true,
        error: None,
    })
}

fn find_program(candidates: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let extensions: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".into())
            .split(';')
            .filter(|value| !value.is_empty())
            .map(|value| value.to_ascii_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    for candidate in candidates {
        if candidate.contains(['/', '\\']) && Path::new(candidate).is_file() {
            return Some(PathBuf::from(candidate));
        }
        for dir in std::env::split_paths(&path_var) {
            for ext in &extensions {
                let full = dir.join(format!("{candidate}{ext}"));
                if full.is_file() {
                    return Some(full);
                }
            }
        }
    }
    None
}

fn resolve_command(runtime: &str, entry: &Path) -> Result<(PathBuf, Vec<String>), KestrelError> {
    match runtime {
        "node" => {
            let program = find_program(&["node"]).ok_or_else(|| {
                KestrelError::unsupported("Node.js was not found on PATH for this plugin.")
            })?;
            Ok((program, vec![entry.to_string_lossy().to_string()]))
        }
        "python" => {
            let program = find_program(&["python3", "python"]).ok_or_else(|| {
                KestrelError::unsupported("Python was not found on PATH for this plugin.")
            })?;
            Ok((program, vec![entry.to_string_lossy().to_string()]))
        }
        "pwsh" => {
            let program = find_program(&["pwsh", "powershell", "pwsh.exe"]).ok_or_else(|| {
                KestrelError::unsupported("PowerShell was not found for this plugin.")
            })?;
            let mut args = Vec::new();
            if program.file_name().is_some_and(|name| {
                name.to_string_lossy().to_lowercase().contains("powershell")
                    && !name.to_string_lossy().to_lowercase().starts_with("pwsh")
            }) {
                args.push("-NoProfile".to_string());
                args.push("-ExecutionPolicy".to_string());
                args.push("Bypass".to_string());
            }
            args.push("-File".to_string());
            args.push(entry.to_string_lossy().to_string());
            Ok((program, args))
        }
        "sh" => {
            let program = find_program(&["sh"])
                .ok_or_else(|| KestrelError::unsupported("sh was not found on this system."))?;
            Ok((program, vec![entry.to_string_lossy().to_string()]))
        }
        "executable" => Ok((entry.to_path_buf(), Vec::new())),
        other => Err(KestrelError::unsupported(format!(
            "Unsupported plugin runtime '{other}'."
        ))),
    }
}

fn base_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

fn parent_dir(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn expand_args(args: &[String], path: &str, plugin_dir: &str) -> Vec<String> {
    let name = base_name(path);
    let dir = parent_dir(path);
    args.iter()
        .map(|arg| {
            arg.replace("{path}", path)
                .replace("{name}", &name)
                .replace("{dir}", &dir)
                .replace("{pluginDir}", plugin_dir)
        })
        .collect()
}

/// Reads at most [`MAX_OUTPUT_BYTES`] from a process output file without
/// loading an attacker-sized file into memory first.
fn read_limited_file(path: &Path) -> String {
    let mut bytes = Vec::new();
    if let Ok(file) = fs::File::open(path) {
        let _ = file.take(MAX_OUTPUT_BYTES as u64).read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn run_with_timeout(
    program: &Path,
    args: &[String],
    cwd: &Path,
    envs: &[(&str, &str)],
    timeout_ms: u64,
) -> (Option<i32>, bool, String, String, u64) {
    let started = Instant::now();
    let stdout_file = match tempfile::NamedTempFile::new() {
        Ok(file) => file,
        Err(_) => {
            return (
                None,
                false,
                String::new(),
                "Could not create temp file.".into(),
                0,
            )
        }
    };
    let stderr_file = match tempfile::NamedTempFile::new() {
        Ok(file) => file,
        Err(_) => {
            return (
                None,
                false,
                String::new(),
                "Could not create temp file.".into(),
                0,
            )
        }
    };
    let stdout_handle = match stdout_file.reopen() {
        Ok(file) => file,
        Err(_) => {
            return (
                None,
                false,
                String::new(),
                "Could not open temp file.".into(),
                0,
            )
        }
    };
    let stderr_handle = match stderr_file.reopen() {
        Ok(file) => file,
        Err(_) => {
            return (
                None,
                false,
                String::new(),
                "Could not open temp file.".into(),
                0,
            )
        }
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_handle))
        .stderr(Stdio::from(stderr_handle));
    for (key, value) in envs {
        command.env(key, value);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let message = format!("Could not start plugin process: {error}");
            return (
                None,
                false,
                String::new(),
                message,
                started.elapsed().as_millis() as u64,
            );
        }
    };
    let deadline = Duration::from_millis(timeout_ms.max(100));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if started.elapsed() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                break None;
            }
        }
    };
    let stdout = read_limited_file(stdout_file.path());
    let stderr = read_limited_file(stderr_file.path());
    let exit_code = status.and_then(|value| value.code());
    (
        exit_code,
        timed_out,
        stdout,
        stderr,
        started.elapsed().as_millis() as u64,
    )
}

struct PreparedInvocation {
    program: PathBuf,
    args: Vec<String>,
    cwd: PathBuf,
    envs: Vec<(String, String)>,
    show_path: String,
}

fn prepare_invocations(
    plugin_dir: &Path,
    manifest: &PluginManifest,
    runtime: &str,
    entry: &str,
    templates: &[String],
    paths: &[String],
) -> Result<Vec<PreparedInvocation>, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one item before running a plugin.",
        ));
    }
    if paths.len() > 256 {
        return Err(KestrelError::invalid_input(
            "Plugins can run on at most 256 items at a time.",
        ));
    }
    let canonical_entry = resolve_entry(plugin_dir, entry)?;
    let (program, prefix_args) = resolve_command(runtime, &canonical_entry)?;
    let plugin_dir_string = plugin_dir.to_string_lossy().to_string();
    let permissions = manifest.permissions.join(",");
    let envs = vec![
        ("KESTREL_PLUGIN_ID".to_string(), manifest.id.clone()),
        ("KESTREL_PLUGIN_DIR".to_string(), plugin_dir_string.clone()),
        ("KESTREL_PLUGIN_PERMISSIONS".to_string(), permissions),
    ];
    let uses_path = templates.iter().any(|arg| arg.contains("{path}"));
    let mut out = Vec::new();
    if uses_path {
        for path in paths {
            let expanded = expand_args(templates, path, &plugin_dir_string);
            let mut args = prefix_args.clone();
            args.extend(expanded);
            out.push(PreparedInvocation {
                program: program.clone(),
                args,
                cwd: plugin_dir.to_path_buf(),
                envs: envs.clone(),
                show_path: path.clone(),
            });
        }
    } else {
        let first = &paths[0];
        let mut expanded = Vec::new();
        for template in templates {
            if template.trim() == "{paths}" {
                expanded.extend(paths.iter().cloned());
            } else {
                expanded.push(
                    expand_args(std::slice::from_ref(template), first, &plugin_dir_string)[0]
                        .clone(),
                );
            }
        }
        let mut args = prefix_args;
        args.extend(expanded);
        out.push(PreparedInvocation {
            program,
            args,
            cwd: plugin_dir.to_path_buf(),
            envs,
            show_path: first.clone(),
        });
    }
    Ok(out)
}

fn execute_prepared(prepared: PreparedInvocation, timeout_ms: u64) -> PluginInvocationResult {
    let env_refs: Vec<(&str, &str)> = prepared
        .envs
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    let (exit_code, timed_out, stdout, stderr, duration_ms) = run_with_timeout(
        &prepared.program,
        &prepared.args,
        &prepared.cwd,
        &env_refs,
        timeout_ms,
    );
    PluginInvocationResult {
        path: prepared.show_path,
        success: !timed_out && exit_code == Some(0),
        timed_out,
        exit_code,
        stdout,
        stderr,
        duration_ms,
    }
}

pub fn run_plugin_action(
    plugins_dir: &Path,
    plugin_id: &str,
    action_id: &str,
    paths: &[String],
    timeout_ms: Option<u64>,
) -> Result<PluginActionResult, KestrelError> {
    if !is_valid_id(plugin_id) {
        return Err(KestrelError::invalid_input("Invalid plugin id."));
    }
    let plugin_dir = plugins_dir.join(plugin_id);
    let manifest = read_plugin_manifest(&plugin_dir).map_err(KestrelError::invalid_input)?;
    if !manifest.enabled {
        return Err(KestrelError::invalid_input("This plugin is disabled."));
    }
    let action = manifest
        .actions
        .iter()
        .find(|action| action.id == action_id)
        .ok_or_else(|| KestrelError::not_found("That plugin action could not be found."))?;
    let prepared = prepare_invocations(
        &plugin_dir,
        &manifest,
        &action.runtime,
        &action.entry,
        &action.args,
        paths,
    )?;
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, 120_000);
    let launched = prepared.len();
    let results: Vec<PluginInvocationResult> = prepared
        .into_iter()
        .map(|item| execute_prepared(item, timeout))
        .collect();
    Ok(PluginActionResult {
        plugin_id: manifest.id,
        action_id: action.id.clone(),
        action_name: action.name.clone(),
        launched,
        results,
    })
}

pub fn run_plugin_provider(
    plugins_dir: &Path,
    plugin_id: &str,
    kind: &str,
    provider_id: &str,
    paths: &[String],
    timeout_ms: Option<u64>,
) -> Result<PluginProviderResult, KestrelError> {
    if !is_valid_id(plugin_id) {
        return Err(KestrelError::invalid_input("Invalid plugin id."));
    }
    let plugin_dir = plugins_dir.join(plugin_id);
    let manifest = read_plugin_manifest(&plugin_dir).map_err(KestrelError::invalid_input)?;
    if !manifest.enabled {
        return Err(KestrelError::invalid_input("This plugin is disabled."));
    }
    let (label, runtime, entry, args) = match kind {
        "preview" => manifest
            .preview_providers
            .iter()
            .find(|item| item.id == provider_id)
            .map(|item| {
                (
                    "preview",
                    item.runtime.clone(),
                    item.entry.clone(),
                    item.args.clone(),
                )
            })
            .ok_or_else(|| KestrelError::not_found("That preview provider was not found."))?,
        "column" => manifest
            .column_providers
            .iter()
            .find(|item| item.id == provider_id)
            .map(|item| {
                (
                    "column",
                    item.runtime.clone(),
                    item.entry.clone(),
                    item.args.clone(),
                )
            })
            .ok_or_else(|| KestrelError::not_found("That column provider was not found."))?,
        "archive" => manifest
            .archive_providers
            .iter()
            .find(|item| item.id == provider_id)
            .map(|item| {
                (
                    "archive",
                    item.runtime.clone(),
                    item.entry.clone(),
                    item.args.clone(),
                )
            })
            .ok_or_else(|| KestrelError::not_found("That archive provider was not found."))?,
        _ => {
            return Err(KestrelError::invalid_input(
                "Provider kind must be preview, column or archive.",
            ))
        }
    };
    let prepared = prepare_invocations(&plugin_dir, &manifest, &runtime, &entry, &args, paths)?;
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, 120_000);
    let mut outputs = Vec::new();
    let mut last: Option<PluginInvocationResult> = None;
    for item in prepared {
        let result = execute_prepared(item, timeout);
        if !result.stdout.is_empty() {
            outputs.push(result.stdout.trim_end().to_string());
        }
        last = Some(result);
    }
    let invocation = last.unwrap_or(PluginInvocationResult {
        path: String::new(),
        success: false,
        timed_out: false,
        exit_code: None,
        stdout: String::new(),
        stderr: "No invocation was produced.".into(),
        duration_ms: 0,
    });
    Ok(PluginProviderResult {
        plugin_id: manifest.id,
        kind: label.to_string(),
        provider_id: provider_id.to_string(),
        output: outputs.join("\n"),
        invocation,
    })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SamplePluginFile {
    path: String,
    content: String,
}

/// Writes the bundled sample plugins (`hello-plugin`, `notes-preview`) into
/// the plugins directory without overriding user-modified installs.
pub fn install_sample_plugins(plugins_dir: &Path) -> Result<Vec<PluginInfo>, KestrelError> {
    fs::create_dir_all(plugins_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(plugins_dir)))?;
    let files: Vec<SamplePluginFile> = serde_json::from_str(include_str!("../samples.json"))
        .map_err(|error| {
            KestrelError::internal("Bundled sample manifest is invalid.")
                .with_detail(error.to_string())
        })?;
    for file in files {
        if !relative_entry_ok(&file.path) {
            continue;
        }
        let target = plugins_dir.join(&file.path);
        if target.exists() {
            continue;
        }
        write_atomic(&target, file.content.as_bytes())?;
    }
    Ok(list_plugins(plugins_dir).plugins)
}

pub fn remove_plugin(plugins_dir: &Path, plugin_id: &str) -> Result<(), KestrelError> {
    if !is_valid_id(plugin_id) {
        return Err(KestrelError::invalid_input("Invalid plugin id."));
    }
    let dir = plugins_dir.join(plugin_id);
    if !dir.exists() {
        return Err(KestrelError::not_found("That plugin is not installed."));
    }
    let canonical_root = fs::canonicalize(plugins_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(plugins_dir)))?;
    let canonical_dir =
        fs::canonicalize(&dir).map_err(|error| KestrelError::from_io(&error, Some(&dir)))?;
    if !canonical_dir.starts_with(&canonical_root) || canonical_dir == canonical_root {
        return Err(KestrelError::invalid_input("Invalid plugin folder."));
    }
    fs::remove_dir_all(&canonical_dir).map_err(|error| KestrelError::from_io(&error, Some(&dir)))
}

/// Encodes a directory into the sample JSON used at build time (test helper).
pub fn encode_sample_files(files: &[(&str, &str)]) -> String {
    let entries: Vec<SamplePluginFile> = files
        .iter()
        .map(|(path, content)| SamplePluginFile {
            path: (*path).to_string(),
            content: (*content).to_string(),
        })
        .collect();
    serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_plugin(root: &Path, id: &str, manifest: serde_json::Value, files: &[(&str, &str)]) {
        let dir = root.join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("plugin.json"),
            serde_json::to_string_pretty(&manifest).unwrap(),
        )
        .unwrap();
        for (name, content) in files {
            fs::write(dir.join(name), content).unwrap();
        }
    }

    #[test]
    fn validates_manifest_and_rejects_escapes_and_unknown_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = serde_json::json!({
            "apiVersion": 1,
            "id": "test.plugin",
            "name": "Test Plugin",
            "version": "1.0.0",
            "permissions": ["filesystem:read"],
            "enabled": true,
            "actions": [{ "id": "action-one", "name": "One", "runtime": "node", "entry": "action.mjs", "args": ["{path}"] }]
        });
        write_plugin(
            dir.path(),
            "test.plugin",
            manifest,
            &[("action.mjs", "console.log('ok')")],
        );
        let catalog = list_plugins(dir.path());
        assert_eq!(catalog.plugins.len(), 1);
        assert!(catalog.plugins[0].valid, "{:?}", catalog.plugins[0].error);

        let mut bad = serde_json::from_str::<PluginManifest>(
            &fs::read_to_string(dir.path().join("test.plugin/plugin.json")).unwrap(),
        )
        .unwrap();
        bad.permissions = vec!["root:everything".into()];
        assert!(bad.validate().unwrap_err().contains("unknown permission"));
        bad.permissions = vec![];
        bad.actions[0].entry = "../escape.mjs".into();
        assert!(bad.validate().unwrap_err().contains("relative path"));
        bad.actions[0].entry = "action.mjs".into();
        bad.api_version = 99;
        assert!(bad.validate().unwrap_err().contains("apiVersion"));
    }

    #[test]
    fn installs_samples_and_runs_action_and_provider() {
        let dir = tempfile::tempdir().unwrap();
        let plugins_dir = dir.path().join("plugins");
        let installed = install_sample_plugins(&plugins_dir).unwrap();
        assert!(installed.len() >= 2);
        assert!(
            installed.iter().all(|plugin| plugin.valid),
            "{:?}",
            installed
        );
        let sample = dir.path().join("sample.txt");
        fs::write(&sample, b"hello").unwrap();
        let hello = installed
            .iter()
            .find(|plugin| plugin.manifest.id == "sample.hello")
            .unwrap();
        let action = hello.manifest.actions.first().unwrap();
        // Only exercise the process when node is available (it is in dev/CI).
        if find_program(&["node"]).is_some() {
            let result = run_plugin_action(
                &plugins_dir,
                "sample.hello",
                &action.id,
                &[sample.to_string_lossy().to_string()],
                Some(5000),
            )
            .unwrap();
            assert_eq!(result.launched, 1);
            assert!(result.results[0].success, "{:?}", result.results[0]);
            assert!(result.results[0].stdout.contains("hello"));
        }
        // Disabled plugin refuses to run.
        set_plugin_enabled(&plugins_dir, "sample.hello", false).unwrap();
        let error = run_plugin_action(
            &plugins_dir,
            "sample.hello",
            &action.id,
            &[sample.to_string_lossy().to_string()],
            None,
        )
        .unwrap_err();
        assert!(error.message.contains("disabled"));
        // Preview provider output.
        if find_program(&["node"]).is_some() {
            set_plugin_enabled(&plugins_dir, "sample.hello", true).unwrap();
            let note = dir.path().join("note.kestrelnote");
            fs::write(&note, b"line one\nline two").unwrap();
            let preview = run_plugin_provider(
                &plugins_dir,
                "sample.notes-preview",
                "preview",
                "notes",
                &[note.to_string_lossy().to_string()],
                Some(5000),
            )
            .unwrap();
            assert!(preview.output.contains("kestrelnote"));
            let column = run_plugin_provider(
                &plugins_dir,
                "sample.hello",
                "column",
                "summary",
                &[sample.to_string_lossy().to_string()],
                Some(5000),
            )
            .unwrap();
            assert!(column.output.contains("TXT") || column.output.contains("5 B"));
            let bundle = dir.path().join("bundle.knote");
            fs::write(&bundle, b"== readme.txt ==\nhello\n").unwrap();
            let archive = run_plugin_provider(
                &plugins_dir,
                "sample.hello",
                "archive",
                "knote-archive",
                &[bundle.to_string_lossy().to_string()],
                Some(5000),
            )
            .unwrap();
            assert!(archive.output.contains("readme.txt"));
        }
    }

    #[test]
    fn set_plugin_enabled_rejects_path_traversal_ids() {
        let dir = tempfile::tempdir().unwrap();
        let plugins_dir = dir.path().join("plugins");
        fs::create_dir_all(&plugins_dir).unwrap();
        let error = set_plugin_enabled(&plugins_dir, "../outside", false).unwrap_err();
        assert!(error.message.contains("Invalid plugin id"));
    }

    #[test]
    fn plugin_output_reader_is_bounded_before_loading() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("stdout.txt");
        fs::write(&file, "a".repeat(MAX_OUTPUT_BYTES + 50_000)).unwrap();
        let text = read_limited_file(&file);
        assert_eq!(text.len(), MAX_OUTPUT_BYTES);
    }

    #[test]
    fn plugin_action_timeout_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let plugins_dir = dir.path().join("plugins");
        let manifest = serde_json::json!({
            "apiVersion": 1,
            "id": "slow.plugin",
            "name": "Slow",
            "version": "1.0.0",
            "enabled": true,
            "actions": [{ "id": "wait", "name": "Wait", "runtime": "node", "entry": "wait.mjs", "args": [] }]
        });
        write_plugin(
            &plugins_dir,
            "slow.plugin",
            manifest,
            &[("wait.mjs", "setTimeout(() => console.log('late'), 5000);")],
        );
        if find_program(&["node"]).is_none() {
            return;
        }
        let result = run_plugin_action(
            &plugins_dir,
            "slow.plugin",
            "wait",
            &["/tmp/x".to_string()],
            Some(150),
        )
        .unwrap();
        assert!(result.results[0].timed_out);
        assert!(!result.results[0].success);
    }
    #[test]
    fn plugin_entry_symlink_escape_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside.sh");
        fs::write(&outside, b"#!/bin/sh\necho escaped\n").unwrap();
        let plugin_dir = dir.path().join("escape.plugin");
        fs::create_dir_all(&plugin_dir).unwrap();
        let link = plugin_dir.join("action.sh");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&outside, &link).is_ok();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&outside, &link).is_ok();
        #[cfg(not(any(unix, windows)))]
        let linked = false;
        if !linked {
            return;
        }
        let error = resolve_entry(&plugin_dir, "action.sh").unwrap_err();
        assert!(error.message.contains("escapes the plugin folder"));
    }
}
