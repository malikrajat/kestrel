//! Phase 12 domain types and pure helpers: custom actions/Services equivalent,
//! toolbar/sidebar preference validation, settings transfer summaries and
//! built-in action catalog metadata.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const BUILTIN_OPEN_TERMINAL: &str = "builtin:open-terminal";
pub const BUILTIN_OPEN_VSCODE: &str = "builtin:open-vscode";
pub const BUILTIN_SHA256: &str = "builtin:sha256";

/// All command-bar items that may be toggled/reordered (item 12.07).
pub const TOOLBAR_ITEM_IDS: &[&str] = &[
    "new",
    "cut",
    "copy",
    "paste",
    "rename",
    "delete",
    "copyPath",
    "viewMenu",
    "sortMenu",
    "viewSwitcher",
    "quickLook",
    "sidebar",
    "preview",
    "details",
    "settings",
    "splitPane",
    "commandPalette",
    "batchRename",
    "powerTools",
];

/// Sidebar sections that may be shown/hidden/reordered (item 12.06).
pub const SIDEBAR_SECTION_IDS: &[&str] = &[
    "favorites",
    "quick",
    "locations",
    "tags",
    "smartFolders",
    "trash",
    "bookmarks",
];

/// Toolbar layout shipped before the explorer file actions were added.
pub const LEGACY_TOOLBAR_ITEM_IDS: &[&str] = &[
    "new",
    "copyPath",
    "viewMenu",
    "sortMenu",
    "viewSwitcher",
    "quickLook",
    "sidebar",
    "preview",
    "details",
    "settings",
    "splitPane",
    "commandPalette",
    "batchRename",
    "powerTools",
];

pub fn migrate_legacy_toolbar_items(items: &[String]) -> Vec<String> {
    if items.len() == LEGACY_TOOLBAR_ITEM_IDS.len()
        && items
            .iter()
            .zip(LEGACY_TOOLBAR_ITEM_IDS.iter())
            .all(|(item, legacy)| item == legacy)
    {
        default_toolbar_items()
    } else {
        items.to_vec()
    }
}

pub fn default_toolbar_items() -> Vec<String> {
    TOOLBAR_ITEM_IDS
        .iter()
        .map(|id| (*id).to_string())
        .collect()
}

pub fn default_sidebar_sections() -> Vec<String> {
    SIDEBAR_SECTION_IDS
        .iter()
        .map(|id| (*id).to_string())
        .collect()
}

/// User-defined custom action / Finder Services equivalent (item 12.04).
/// Arguments are passed as an argv array; paths are never interpolated into a
/// shell unless the user explicitly opts into `shell_mode` (which carries a
/// visible warning in the UI).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CustomActionDefinition {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub icon: String,
    /// Executable path or command name resolved via PATH (arg-array mode).
    pub command: String,
    /// Argument templates. Supported placeholders: `{path}` (per item),
    /// `{paths}` (standalone argument expanding to all paths), `{name}`,
    /// `{dir}`.
    pub args: Vec<String>,
    /// Optional working directory template; empty uses the first item's folder.
    pub working_directory: String,
    /// Open in a terminal/console window (visible window).
    pub open_terminal: bool,
    /// Run hidden / without a console window where supported.
    pub run_hidden: bool,
    /// Ask for confirmation before running this action.
    pub confirm_before_run: bool,
    /// Explicit opt-in to invoke through the OS shell (`cmd.exe` / `/bin/sh`).
    pub shell_mode: bool,
}

impl CustomActionDefinition {
    pub fn validate(&self) -> Result<(), String> {
        let id = self.id.trim();
        if id.is_empty() || id.len() > 80 {
            return Err("Action id must be 1..=80 characters.".into());
        }
        if !id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
        {
            return Err("Action id may only contain letters, digits, '.', '_' and '-'.".into());
        }
        let name = self.name.trim();
        if name.is_empty() || name.len() > 120 {
            return Err("Action name must be 1..=120 characters.".into());
        }
        if name.chars().any(|ch| ch.is_control()) {
            return Err("Action name may not contain control characters.".into());
        }
        if self.icon.chars().count() > 8 {
            return Err("Action icon must be at most 8 characters.".into());
        }
        if self.command.trim().is_empty() || self.command.len() > 2048 {
            return Err("Action command must be 1..=2048 characters.".into());
        }
        if self.command.contains('\0')
            || self.command.chars().any(|ch| ch.is_control() && ch != ' ')
        {
            return Err("Action command may not contain control characters.".into());
        }
        if self.args.len() > 64 {
            return Err("An action may define at most 64 argument templates.".into());
        }
        for (index, arg) in self.args.iter().enumerate() {
            if arg.len() > 4096 {
                return Err(format!("Argument {} is too long.", index + 1));
            }
            if arg.contains('\0') {
                return Err(format!("Argument {} contains a NUL character.", index + 1));
            }
            validate_placeholders(arg, "argument")?;
        }
        if self.working_directory.len() > 2048 || self.working_directory.contains('\0') {
            return Err("Working directory is invalid or too long.".into());
        }
        validate_placeholders(&self.working_directory, "working directory")?;
        if self.shell_mode && self.command.contains(['\r', '\n']) {
            return Err("Shell-mode command must be a single line.".into());
        }
        Ok(())
    }
}

fn validate_placeholders(template: &str, what: &str) -> Result<(), String> {
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        let after = &rest[start + 1..];
        let Some(end) = after.find('}') else {
            break;
        };
        let token = &after[..end];
        if token.chars().all(|ch| ch.is_ascii_alphabetic())
            && !matches!(token, "path" | "paths" | "name" | "dir")
        {
            return Err(format!(
                "Unknown placeholder {{{token}}} in {what}. Use {{path}}, {{paths}}, {{name}} or {{dir}}."
            ));
        }
        rest = &after[end + 1..];
    }
    Ok(())
}

/// One concrete process invocation produced from an action template.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedInvocation {
    pub command: String,
    pub args: Vec<String>,
    pub working_directory: Option<String>,
    pub paths: Vec<String>,
    pub shell_mode: bool,
}

fn base_name(path: &str, windows: bool) -> String {
    let separators: &[char] = if windows { &['/', '\\'] } else { &['/'] };
    let trimmed = path.trim_end_matches(separators);
    let segment = trimmed
        .rsplit(|ch| separators.contains(&ch))
        .next()
        .unwrap_or("");
    if segment.is_empty() {
        if trimmed.is_empty() {
            path.to_string()
        } else {
            trimmed.to_string()
        }
    } else {
        segment.to_string()
    }
}

fn parent_dir(path: &str, windows: bool) -> String {
    let separators: &[char] = if windows { &['/', '\\'] } else { &['/'] };
    let trimmed = path.trim_end_matches(separators);
    if trimmed.is_empty() {
        return path.to_string();
    }
    let Some(index) = trimmed.rfind(|ch| separators.contains(&ch)) else {
        return String::new();
    };
    if index == 0 {
        return if windows {
            trimmed[..1].to_string()
        } else {
            "/".to_string()
        };
    }
    if windows && index == 2 && trimmed.as_bytes().get(1) == Some(&b':') {
        return format!("{}\\", &trimmed[..2]);
    }
    trimmed[..index].to_string()
}

/// Single-pass placeholder substitution so placeholder-like text inside an
/// inserted path or file name is never re-expanded.
fn render_template(template: &str, path: &str, dir: &str, name: &str) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(index) = rest.find('{') {
        out.push_str(&rest[..index]);
        let from_brace = &rest[index..];
        if let Some(after) = from_brace.strip_prefix("{path}") {
            out.push_str(path);
            rest = after;
        } else if let Some(after) = from_brace.strip_prefix("{name}") {
            out.push_str(name);
            rest = after;
        } else if let Some(after) = from_brace.strip_prefix("{dir}") {
            out.push_str(dir);
            rest = after;
        } else {
            out.push('{');
            rest = &from_brace[1..];
        }
    }
    out.push_str(rest);
    out
}

fn shell_quote(arg: &str, windows: bool) -> Result<String, String> {
    if windows {
        if arg.contains(['\r', '\n', '\0']) {
            return Err(
                "Shell mode on Windows cannot safely quote arguments containing newlines."
                    .to_string(),
            );
        }
        if arg.contains('"') || arg.contains('%') {
            return Err(
                "Shell mode on Windows cannot safely quote arguments containing quotes or percent signs. Use argument-array mode instead."
                    .to_string(),
            );
        }
        Ok(format!("\"{arg}\""))
    } else {
        if arg.contains('\0') {
            return Err("Arguments may not contain NUL characters.".to_string());
        }
        Ok(format!("'{}'", arg.replace('\'', "'\\''")))
    }
}

fn finish_invocation(
    definition: &CustomActionDefinition,
    args: Vec<String>,
    working_directory: String,
    paths: Vec<String>,
    windows: bool,
    shell_mode: bool,
) -> Result<PlannedInvocation, String> {
    if shell_mode {
        let mut line = definition.command.trim().to_string();
        for arg in &args {
            line.push(' ');
            line.push_str(&shell_quote(arg, windows)?);
        }
        let (program, shell_args) = if windows {
            (
                "cmd.exe".to_string(),
                vec!["/D".to_string(), "/S".to_string(), "/C".to_string(), line],
            )
        } else {
            ("/bin/sh".to_string(), vec!["-c".to_string(), line])
        };
        return Ok(PlannedInvocation {
            command: program,
            args: shell_args,
            working_directory: (!working_directory.is_empty()).then_some(working_directory),
            paths,
            shell_mode: true,
        });
    }
    Ok(PlannedInvocation {
        command: definition.command.trim().to_string(),
        args,
        working_directory: (!working_directory.is_empty()).then_some(working_directory),
        paths,
        shell_mode: false,
    })
}

/// Expands an action definition into one or more argv-safe process invocations.
///
/// * `{path}` selects per-item mode: one invocation per selected path.
/// * `{paths}` (standalone argument) expands to every path as its own argv.
/// * `{name}` / `{dir}` are substituted per item.
/// * Non-shell mode never invokes a shell; argument strings are passed verbatim.
pub fn plan_custom_action(
    definition: &CustomActionDefinition,
    paths: &[String],
    windows: bool,
) -> Result<Vec<PlannedInvocation>, String> {
    definition.validate()?;
    if paths.is_empty() {
        return Err("Select at least one item before running an action.".into());
    }
    if paths.len() > 256 {
        return Err("Actions can run on at most 256 items at a time.".into());
    }
    for path in paths {
        if path.is_empty() || path.contains('\0') {
            return Err("A selected path is invalid.".into());
        }
    }
    // Any `{path}` placeholder triggers per-item invocation; `{paths}` is the
    // all-items form and cannot be mixed with `{path}`.
    let uses_path = definition.args.iter().any(|arg| arg.contains("{path}"))
        || definition.working_directory.contains("{path}");
    let uses_paths = definition.args.iter().any(|arg| arg.contains("{paths}"));

    if uses_path && uses_paths {
        return Err("Use either {path} (per item) or {paths} (all items), not both.".into());
    }

    if uses_path {
        let mut out = Vec::with_capacity(paths.len());
        for path in paths {
            let name = base_name(path, windows);
            let dir = parent_dir(path, windows);
            let mut args = Vec::with_capacity(definition.args.len());
            for template in &definition.args {
                args.push(render_template(template, path, &dir, &name));
            }
            let work = if definition.working_directory.is_empty() {
                dir.clone()
            } else {
                render_template(&definition.working_directory, path, &dir, &name)
            };
            out.push(finish_invocation(
                definition,
                args,
                work,
                vec![path.clone()],
                windows,
                definition.shell_mode,
            )?);
        }
        return Ok(out);
    }

    let first = &paths[0];
    let first_name = base_name(first, windows);
    let default_dir = parent_dir(first, windows);
    let dir = if definition.working_directory.is_empty() {
        default_dir.clone()
    } else {
        render_template(
            &definition.working_directory,
            first,
            &default_dir,
            &first_name,
        )
    };
    let mut args = Vec::new();
    for template in &definition.args {
        if template.contains("{paths}") {
            if template.trim() != "{paths}" {
                return Err(
                    "{paths} must be a standalone argument (do not embed it in other text).".into(),
                );
            }
            args.extend(paths.iter().cloned());
        } else {
            args.push(render_template(template, first, &default_dir, &first_name));
        }
    }
    Ok(vec![finish_invocation(
        definition,
        args,
        dir,
        paths.to_vec(),
        windows,
        definition.shell_mode,
    )?])
}

/// Built-in starter action shown alongside user actions (context menu and
/// Settings). Availability is resolved by the backend (e.g. VS Code detected
/// only when the CLI is installed).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinActionInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
}

pub fn builtin_actions(vscode_available: bool) -> Vec<BuiltinActionInfo> {
    vec![
        BuiltinActionInfo {
            id: BUILTIN_OPEN_TERMINAL.to_string(),
            name: "Open in Terminal".to_string(),
            description: "Open the selected folder (or the folder containing the selected file) in your terminal."
                .to_string(),
            available: true,
            unavailable_reason: None,
        },
        BuiltinActionInfo {
            id: BUILTIN_OPEN_VSCODE.to_string(),
            name: "Open in VS Code".to_string(),
            description: "Open the selection with Visual Studio Code when the code CLI is detected."
                .to_string(),
            available: vscode_available,
            unavailable_reason: (!vscode_available)
                .then(|| "Visual Studio Code (code command) was not detected on this computer.".to_string()),
        },
        BuiltinActionInfo {
            id: BUILTIN_SHA256.to_string(),
            name: "Calculate SHA-256".to_string(),
            description: "Calculate SHA-256 checksums for the selected files without modifying them."
                .to_string(),
            available: true,
            unavailable_reason: None,
        },
    ]
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomActionCatalog {
    pub actions: Vec<CustomActionDefinition>,
    pub builtins: Vec<BuiltinActionInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHashResult {
    pub path: String,
    pub name: String,
    pub sha256: String,
    pub size: u64,
}

/// Result of running a custom or built-in action.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub action_id: String,
    pub action_name: String,
    /// `launched` | `hashes` | `terminal` | `vscode`
    pub kind: String,
    pub launched: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hashes: Vec<FileHashResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsTransferResult {
    pub path: String,
    pub bytes: u64,
}

/// Validates toolbar item ids: unique and each known (an empty list is allowed
/// and hides every customizable item while fixed navigation/search stay).
pub fn validate_toolbar_items(items: &[String]) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    for item in items {
        if !TOOLBAR_ITEM_IDS.contains(&item.as_str()) {
            return Err(format!("Unknown toolbar item: {item}"));
        }
        if !seen.insert(item.as_str()) {
            return Err(format!("Duplicate toolbar item: {item}"));
        }
    }
    Ok(())
}

/// Validates sidebar section ordering: unique and each known.
pub fn validate_sidebar_sections(items: &[String]) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    for item in items {
        if !SIDEBAR_SECTION_IDS.contains(&item.as_str()) {
            return Err(format!("Unknown sidebar section: {item}"));
        }
        if !seen.insert(item.as_str()) {
            return Err(format!("Duplicate sidebar section: {item}"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action(args: &[&str]) -> CustomActionDefinition {
        CustomActionDefinition {
            id: "tool-1".into(),
            name: "Tool One".into(),
            command: "tool.exe".into(),
            args: args.iter().map(|value| (*value).to_string()).collect(),
            ..CustomActionDefinition::default()
        }
    }

    #[test]
    fn template_substitution_is_single_pass() {
        let paths = vec!["/tmp/{name}/{dir}/file-{name}.txt".to_string()];
        let def = action(&["--in", "{path}", "--name", "{name}", "--dir", "{dir}"]);
        let planned = plan_custom_action(&def, &paths, false).unwrap();
        assert_eq!(planned.len(), 1);
        assert_eq!(
            planned[0].args,
            vec![
                "--in".to_string(),
                "/tmp/{name}/{dir}/file-{name}.txt".to_string(),
                "--name".to_string(),
                "file-{name}.txt".to_string(),
                "--dir".to_string(),
                "/tmp/{name}/{dir}".to_string(),
            ]
        );
    }

    #[test]
    fn per_item_action_keeps_tricky_paths_as_single_argv_entries() {
        let paths = vec![
            "C:\\tmp\\a b.txt".to_string(),
            "C:\\tmp\\--flag.txt".to_string(),
            "C:\\tmp\\quote\"name.txt".to_string(),
            "C:\\tmp\\line\nbreak.txt".to_string(),
        ];
        let def = action(&["--open", "{path}", "{name}"]);
        let planned = plan_custom_action(&def, &paths, true).unwrap();
        assert_eq!(planned.len(), 4);
        for (index, invocation) in planned.iter().enumerate() {
            assert!(!invocation.shell_mode);
            assert_eq!(invocation.command, "tool.exe");
            assert_eq!(invocation.args[0], "--open");
            assert_eq!(invocation.args[1], paths[index]);
            assert_eq!(invocation.paths, vec![paths[index].clone()]);
            assert_eq!(invocation.working_directory.as_deref(), Some("C:\\tmp"));
        }
    }

    #[test]
    fn all_paths_action_expands_paths_into_separate_arguments() {
        let paths = vec!["/tmp/a b".to_string(), "/tmp/--evil".to_string()];
        let def = action(&["--files", "{paths}", "--done"]);
        let planned = plan_custom_action(&def, &paths, false).unwrap();
        assert_eq!(planned.len(), 1);
        assert_eq!(
            planned[0].args,
            vec!["--files", "/tmp/a b", "/tmp/--evil", "--done"]
        );
        assert_eq!(planned[0].paths, paths);
    }

    #[test]
    fn embedded_paths_placeholder_is_rejected() {
        let paths = vec!["/tmp/a".to_string()];
        let def = action(&["prefix-{paths}"]);
        let error = plan_custom_action(&def, &paths, false).unwrap_err();
        assert!(error.contains("standalone"));
    }

    #[test]
    fn rejects_mixing_path_and_paths_and_unknown_placeholders() {
        let paths = vec!["/tmp/a".to_string(), "/tmp/b".to_string()];
        let error = plan_custom_action(&action(&["{path}", "{paths}"]), &paths, false).unwrap_err();
        assert!(error.contains("either {path}") || error.contains("not both"));
        let error = plan_custom_action(&action(&["{bogus}"]), &paths, false).unwrap_err();
        assert!(error.contains("Unknown placeholder"));
    }

    #[test]
    fn shell_mode_quotes_args_and_warns_by_wrapping_shell() {
        let paths = vec!["/tmp/a b'quote".to_string()];
        let mut def = action(&["--path", "{path}"]);
        def.shell_mode = true;
        let planned = plan_custom_action(&def, &paths, false).unwrap();
        assert_eq!(planned[0].command, "/bin/sh");
        assert_eq!(planned[0].args[0], "-c");
        let line = &planned[0].args[1];
        assert!(line.contains("'--path'"));
        assert!(line.contains("'\\''"));
        assert!(planned[0].shell_mode);

        let mut windows_def = action(&["{path}"]);
        windows_def.shell_mode = true;
        let planned = plan_custom_action(&windows_def, &paths, true).unwrap();
        assert_eq!(planned[0].command, "cmd.exe");
        assert_eq!(planned[0].args[0], "/D");

        let unsafe_path = vec!["C:\\tmp\\bad\"name.txt".to_string()];
        let error = plan_custom_action(&windows_def, &unsafe_path, true).unwrap_err();
        assert!(error.contains("cannot safely quote"));
    }

    #[test]
    fn workdir_template_renders_dir_and_validation_rejects_bad_ids() {
        let paths = vec!["C:\\Users\\Rajat\\Docs\\report.pdf".to_string()];
        let mut def = action(&["{name}"]);
        def.working_directory = "{dir}".into();
        let planned = plan_custom_action(&def, &paths, true).unwrap();
        assert_eq!(planned[0].args, vec!["report.pdf"]);
        assert_eq!(
            planned[0].working_directory.as_deref(),
            Some("C:\\Users\\Rajat\\Docs")
        );
        let mut bad = action(&[]);
        bad.id = "has space".into();
        assert!(bad.validate().is_err());
        bad.id = "ok".into();
        bad.name = "".into();
        assert!(bad.validate().is_err());
    }

    #[test]
    fn toolbar_and_sidebar_defaults_validate_and_reject_unknown_duplicates() {
        assert!(validate_toolbar_items(&default_toolbar_items()).is_ok());
        assert!(validate_sidebar_sections(&default_sidebar_sections()).is_ok());
        assert!(validate_toolbar_items(&["new".into(), "new".into()]).is_err());
        assert!(validate_toolbar_items(&["unknown".into()]).is_err());
        assert!(validate_sidebar_sections(&["tags".into(), "tags".into()]).is_err());
        assert!(validate_sidebar_sections(&["nope".into()]).is_err());
    }

    #[test]
    fn builtin_catalog_marks_vscode_unavailable_when_missing() {
        let without = builtin_actions(false);
        let vscode = without
            .iter()
            .find(|item| item.id == BUILTIN_OPEN_VSCODE)
            .unwrap();
        assert!(!vscode.available);
        assert!(vscode.unavailable_reason.is_some());
        let with = builtin_actions(true);
        assert!(
            with.iter()
                .find(|item| item.id == BUILTIN_OPEN_VSCODE)
                .unwrap()
                .available
        );
    }
}
