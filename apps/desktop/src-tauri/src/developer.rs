//! Developer integration commands: detected code editors / IDEs and launching
//! the selected folder or files with a chosen editor. Detection is read-only
//! (PATH + common install locations) and nothing is configured automatically.

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorInfo {
    pub id: String,
    pub name: String,
    pub command: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenEditorResult {
    pub editor_id: String,
    pub editor_name: String,
    pub paths: Vec<String>,
    pub command: String,
}

#[derive(Debug, Clone, Copy)]
struct EditorSpec {
    id: &'static str,
    name: &'static str,
    command: &'static str,
    win_bins: &'static [&'static str],
    win_paths: &'static [&'static str],
    unix_bins: &'static [&'static str],
    unix_paths: &'static [&'static str],
}

fn editor_specs() -> Vec<EditorSpec> {
    vec![
        EditorSpec {
            id: "vscode",
            name: "Visual Studio Code",
            command: "code",
            win_bins: &["code.cmd", "code.exe", "code.bat"],
            win_paths: &[
                "{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\bin\\code.cmd",
                "{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\Code.exe",
                "{PROGRAMFILES}\\Microsoft VS Code\\bin\\code.cmd",
                "{PROGRAMFILES}\\Microsoft VS Code\\Code.exe",
            ],
            unix_bins: &["code"],
            unix_paths: &[
                "/usr/bin/code",
                "/usr/local/bin/code",
                "/snap/bin/code",
                "~/.local/bin/code",
                "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
                "~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
            ],
        },
        EditorSpec {
            id: "vscode-insiders",
            name: "VS Code Insiders",
            command: "code-insiders",
            win_bins: &["code-insiders.cmd", "code-insiders.exe"],
            win_paths: &[
                "{LOCALAPPDATA}\\Programs\\Microsoft VS Code Insiders\\bin\\code-insiders.cmd",
                "{LOCALAPPDATA}\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe",
            ],
            unix_bins: &["code-insiders"],
            unix_paths: &[
                "/usr/bin/code-insiders",
                "/usr/local/bin/code-insiders",
                "/snap/bin/code-insiders",
                "~/.local/bin/code-insiders",
                "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code",
            ],
        },
        EditorSpec {
            id: "cursor",
            name: "Cursor",
            command: "cursor",
            win_bins: &["cursor.cmd", "cursor.exe", "Cursor.exe"],
            win_paths: &[
                "{LOCALAPPDATA}\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd",
                "{LOCALAPPDATA}\\Programs\\cursor\\Cursor.exe",
                "{LOCALAPPDATA}\\Programs\\Cursor\\Cursor.exe",
            ],
            unix_bins: &["cursor"],
            unix_paths: &[
                "/usr/bin/cursor",
                "/opt/Cursor/cursor",
                "~/.local/bin/cursor",
                "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
            ],
        },
        EditorSpec {
            id: "windsurf",
            name: "Windsurf",
            command: "windsurf",
            win_bins: &["windsurf.cmd", "Windsurf.exe"],
            win_paths: &[
                "{LOCALAPPDATA}\\Programs\\Windsurf\\bin\\windsurf.cmd",
                "{LOCALAPPDATA}\\Programs\\Windsurf\\Windsurf.exe",
            ],
            unix_bins: &["windsurf"],
            unix_paths: &[
                "/usr/bin/windsurf",
                "/opt/Windsurf/windsurf",
                "~/.local/bin/windsurf",
                "/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf",
            ],
        },
        EditorSpec {
            id: "vscodium",
            name: "VSCodium",
            command: "codium",
            win_bins: &["codium.cmd", "codium.exe", "VSCodium.exe"],
            win_paths: &[
                "{LOCALAPPDATA}\\Programs\\VSCodium\\bin\\codium.cmd",
                "{LOCALAPPDATA}\\Programs\\VSCodium\\VSCodium.exe",
            ],
            unix_bins: &["codium"],
            unix_paths: &[
                "/usr/bin/codium",
                "/snap/bin/codium",
                "~/.local/bin/codium",
                "/Applications/VSCodium.app/Contents/Resources/app/bin/codium",
            ],
        },
        EditorSpec {
            id: "sublime",
            name: "Sublime Text",
            command: "subl",
            win_bins: &["subl.exe", "sublime_text.exe"],
            win_paths: &[
                "{PROGRAMFILES}\\Sublime Text\\subl.exe",
                "{PROGRAMFILES}\\Sublime Text 3\\subl.exe",
                "{LOCALAPPDATA}\\Programs\\Sublime Text\\subl.exe",
            ],
            unix_bins: &["subl", "sublime_text"],
            unix_paths: &[
                "/usr/bin/subl",
                "/usr/bin/sublime_text",
                "/snap/bin/subl",
                "/opt/sublime_text/sublime_text",
                "~/.local/bin/subl",
                "/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl",
            ],
        },
        EditorSpec {
            id: "zed",
            name: "Zed",
            command: "zed",
            win_bins: &["zed.exe"],
            win_paths: &[
                "{LOCALAPPDATA}\\Programs\\Zed\\zed.exe",
                "{LOCALAPPDATA}\\Programs\\Zed\\bin\\zed.exe",
            ],
            unix_bins: &["zed"],
            unix_paths: &[
                "/usr/bin/zed",
                "~/.local/bin/zed",
                "/Applications/Zed.app/Contents/MacOS/cli",
            ],
        },
        EditorSpec {
            id: "idea",
            name: "IntelliJ IDEA",
            command: "idea",
            win_bins: &["idea64.exe", "idea.cmd"],
            win_paths: &["{LOCALAPPDATA}\\JetBrains\\Toolbox\\scripts\\idea.cmd"],
            unix_bins: &["idea", "idea.sh"],
            unix_paths: &[
                "~/.local/share/JetBrains/Toolbox/scripts/idea",
                "~/Library/Application Support/JetBrains/Toolbox/scripts/idea",
                "/usr/local/bin/idea",
                "/opt/idea/bin/idea.sh",
            ],
        },
        EditorSpec {
            id: "pycharm",
            name: "PyCharm",
            command: "pycharm",
            win_bins: &["pycharm64.exe", "pycharm.cmd"],
            win_paths: &["{LOCALAPPDATA}\\JetBrains\\Toolbox\\scripts\\pycharm.cmd"],
            unix_bins: &["pycharm", "pycharm.sh"],
            unix_paths: &[
                "~/.local/share/JetBrains/Toolbox/scripts/pycharm",
                "~/Library/Application Support/JetBrains/Toolbox/scripts/pycharm",
                "/usr/local/bin/pycharm",
                "/opt/pycharm/bin/pycharm.sh",
            ],
        },
        EditorSpec {
            id: "webstorm",
            name: "WebStorm",
            command: "webstorm",
            win_bins: &["webstorm64.exe", "webstorm.cmd"],
            win_paths: &["{LOCALAPPDATA}\\JetBrains\\Toolbox\\scripts\\webstorm.cmd"],
            unix_bins: &["webstorm", "webstorm.sh"],
            unix_paths: &[
                "~/.local/share/JetBrains/Toolbox/scripts/webstorm",
                "~/Library/Application Support/JetBrains/Toolbox/scripts/webstorm",
                "/usr/local/bin/webstorm",
                "/opt/webstorm/bin/webstorm.sh",
            ],
        },
        EditorSpec {
            id: "goland",
            name: "GoLand",
            command: "goland",
            win_bins: &["goland64.exe", "goland.cmd"],
            win_paths: &["{LOCALAPPDATA}\\JetBrains\\Toolbox\\scripts\\goland.cmd"],
            unix_bins: &["goland", "goland.sh"],
            unix_paths: &[
                "~/.local/share/JetBrains/Toolbox/scripts/goland",
                "~/Library/Application Support/JetBrains/Toolbox/scripts/goland",
                "/usr/local/bin/goland",
                "/opt/goland/bin/goland.sh",
            ],
        },
        EditorSpec {
            id: "clion",
            name: "CLion",
            command: "clion",
            win_bins: &["clion64.exe", "clion.cmd"],
            win_paths: &["{LOCALAPPDATA}\\JetBrains\\Toolbox\\scripts\\clion.cmd"],
            unix_bins: &["clion", "clion.sh"],
            unix_paths: &[
                "~/.local/share/JetBrains/Toolbox/scripts/clion",
                "~/Library/Application Support/JetBrains/Toolbox/scripts/clion",
                "/usr/local/bin/clion",
                "/opt/clion/bin/clion.sh",
            ],
        },
    ]
}

fn which_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    if name.trim().is_empty() {
        return None;
    }
    for dir in dirs {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn path_env_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default()
}

fn expand_known_path(template: &str) -> Option<PathBuf> {
    let mut expanded = template.to_string();
    if let Some(rest) = expanded.strip_prefix("~") {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)?;
        expanded = format!("{}{}", home.display(), rest);
    }
    for (token, variable) in [
        ("{LOCALAPPDATA}", "LOCALAPPDATA"),
        ("{PROGRAMFILES}", "ProgramFiles"),
        ("{PROGRAMFILES(X86)}", "ProgramFiles(x86)"),
    ] {
        if expanded.contains(token) {
            let value = std::env::var_os(variable)?;
            expanded = expanded.replace(token, &value.to_string_lossy());
        }
    }
    if expanded.contains('{') {
        return None;
    }
    Some(PathBuf::from(expanded))
}

fn known_editor_paths(spec: &EditorSpec) -> Vec<PathBuf> {
    let templates: &[&str] = if cfg!(windows) {
        spec.win_paths
    } else {
        spec.unix_paths
    };
    templates
        .iter()
        .filter_map(|template| expand_known_path(template))
        .filter(|path| path.is_file())
        .collect()
}

fn detect_editor_in(
    spec: &EditorSpec,
    path_dirs: &[PathBuf],
    known_paths: &[PathBuf],
) -> Option<PathBuf> {
    let bins: &[&str] = if cfg!(windows) {
        spec.win_bins
    } else {
        spec.unix_bins
    };
    for bin in bins {
        if let Some(found) = which_in(bin, path_dirs) {
            return Some(found);
        }
    }
    known_paths.iter().find(|path| path.is_file()).cloned()
}

fn detect_editor(spec: &EditorSpec) -> Option<PathBuf> {
    let dirs = path_env_dirs();
    let known = known_editor_paths(spec);
    detect_editor_in(spec, &dirs, &known)
}

#[tauri::command]
pub async fn list_editors() -> Vec<EditorInfo> {
    tokio::task::spawn_blocking(list_editors_blocking)
        .await
        .unwrap_or_default()
}

fn list_editors_blocking() -> Vec<EditorInfo> {
    editor_specs()
        .into_iter()
        .map(|spec| {
            let found = detect_editor(&spec);
            let available = found.is_some();
            EditorInfo {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                command: spec.command.to_string(),
                available,
                path: found.map(|path| path.to_string_lossy().to_string()),
            }
        })
        .collect()
}

fn spawn_editor(editor_path: &Path, paths: &[String]) -> Result<(), KestrelError> {
    let command_string = editor_path.to_string_lossy().to_string();
    // Invoke the detected editor directly. On Windows, Rust's standard library
    // applies its safe batch-file escaping for `.cmd`/`.bat` arguments
    // (CVE-2024-24576 mitigation). Wrapping the script in `cmd.exe /C`
    // ourselves would re-enable shell metacharacter injection through file
    // names, so never do that here.
    let mut command = Command::new(editor_path);
    command
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command.spawn().map(|_| ()).map_err(|error| {
        let missing = error.kind() == std::io::ErrorKind::NotFound;
        if missing {
            KestrelError::not_found(format!(
                "The editor program could not be found: {command_string}"
            ))
            .with_detail(error.to_string())
        } else {
            KestrelError::from_io(&error, Some(editor_path))
        }
    })
}

#[tauri::command]
pub fn open_in_editor(
    paths: Vec<String>,
    editor_id: String,
) -> Result<OpenEditorResult, KestrelError> {
    if editor_id.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose an editor first."));
    }
    let cleaned: Vec<String> = paths
        .into_iter()
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
        .collect();
    if cleaned.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one file or folder to open.",
        ));
    }
    let specs = editor_specs();
    let requested = editor_id.trim().to_ascii_lowercase();
    let Some(spec) = specs.iter().find(|spec| {
        spec.id.eq_ignore_ascii_case(&requested)
            || spec.command.eq_ignore_ascii_case(&requested)
            || spec.name.eq_ignore_ascii_case(editor_id.trim())
    }) else {
        return Err(KestrelError::not_found(
            "That editor is not in the supported list.",
        ));
    };
    let Some(editor_path) = detect_editor(spec) else {
        return Err(KestrelError::not_found(format!(
            "{} was not detected on this computer.",
            spec.name
        )));
    };
    for path in &cleaned {
        let candidate = Path::new(path);
        if !candidate.exists() {
            return Err(
                KestrelError::not_found("The selected item no longer exists.")
                    .with_location(path.clone()),
            );
        }
    }
    spawn_editor(&editor_path, &cleaned)?;
    Ok(OpenEditorResult {
        editor_id: spec.id.to_string(),
        editor_name: spec.name.to_string(),
        paths: cleaned,
        command: editor_path.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_ids_are_unique_and_cover_common_editors() {
        let specs = editor_specs();
        let mut ids = std::collections::HashSet::new();
        for spec in &specs {
            assert!(ids.insert(spec.id), "duplicate editor id {}", spec.id);
            assert_ne!(spec.name, "");
            assert_ne!(spec.command, "");
        }
        for expected in ["vscode", "cursor", "sublime", "zed", "idea"] {
            assert!(
                specs.iter().any(|spec| spec.id == expected),
                "missing {expected}"
            );
        }
    }

    #[test]
    fn detects_editor_binary_in_path_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let vscode = editor_specs()
            .into_iter()
            .find(|spec| spec.id == "vscode")
            .unwrap();
        let bin_name = if cfg!(windows) { "code.cmd" } else { "code" };
        let bin_path = dir.path().join(bin_name);
        std::fs::write(&bin_path, b"").unwrap();
        let found = detect_editor_in(&vscode, &[dir.path().to_path_buf()], &[]);
        assert_eq!(found, Some(bin_path));
    }

    #[test]
    fn detects_known_install_path_when_not_on_path() {
        let dir = tempfile::tempdir().unwrap();
        let cursor = editor_specs()
            .into_iter()
            .find(|spec| spec.id == "cursor")
            .unwrap();
        let bin_name = if cfg!(windows) {
            "cursor.exe"
        } else {
            "cursor"
        };
        let bin_path = dir.path().join(bin_name);
        std::fs::write(&bin_path, b"").unwrap();
        let found = detect_editor_in(&cursor, &[], std::slice::from_ref(&bin_path));
        assert_eq!(found, Some(bin_path));
    }

    #[test]
    fn open_in_editor_validates_inputs() {
        assert!(open_in_editor(vec![], "vscode".to_string()).is_err());
        assert!(open_in_editor(vec![".".to_string()], "unknown-editor".to_string()).is_err());
        assert!(open_in_editor(vec![".".to_string()], String::new()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn spawn_editor_passes_metacharacter_file_names_literally() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("capture.cmd");
        let marker = dir.path().join("captured.txt");
        std::fs::write(
            &script,
            format!("@echo off\r\n>\"{}\" echo %1\r\n", marker.display()),
        )
        .unwrap();
        let target = dir.path().join("a&b %PATH% (x).txt");
        std::fs::write(&target, b"payload").unwrap();
        spawn_editor(&script, &[target.to_string_lossy().to_string()]).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut last_text = String::new();
        loop {
            // cmd.exe creates the redirection target before `echo` writes it,
            // so a readable file can still be empty; only assert on the final
            // content once it matches or the deadline expires.
            if let Ok(text) = std::fs::read_to_string(&marker) {
                if text.contains("a&b %PATH% (x).txt") {
                    return;
                }
                last_text = text;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "capture script did not produce the expected literal argument; got: {last_text:?}"
            );
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
}
