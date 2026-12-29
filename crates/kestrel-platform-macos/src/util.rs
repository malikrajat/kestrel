//! Small macOS process/command helpers shared by the platform adapters.
//!
//! All commands are invoked with argument arrays (never through a shell) unless
//! the code explicitly builds an `osascript` script for a privileged helper.

use crate::pure::{applescript_escape, home_dir, shell_single_quote};
use kestrel_core::KestrelError;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

pub fn standard_path_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    // Apps launched from Finder get a minimal PATH; always search the system
    // locations and common Homebrew prefixes too.
    for extra in [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ] {
        let path = PathBuf::from(extra);
        if !dirs.contains(&path) {
            dirs.push(path);
        }
    }
    dirs
}

pub fn which(name: &str) -> Option<PathBuf> {
    if name.contains('/') {
        let path = PathBuf::from(name);
        return path.is_file().then_some(path);
    }
    for dir in standard_path_dirs() {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn macos_command(name: &str, fallback: &str) -> PathBuf {
    which(name).unwrap_or_else(|| PathBuf::from(fallback))
}

pub fn output_text(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).to_string()
}

pub fn output_error_text(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !stderr.is_empty() {
        stderr
    } else {
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }
}

pub fn open_command(path: &Path) -> Result<(), KestrelError> {
    if !path.exists() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(path.display().to_string()));
    }
    let open = macos_command("open", "/usr/bin/open");
    Command::new(&open)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, Some(path)))
}

pub fn open_url_command(url: &str) -> Result<(), KestrelError> {
    let open = macos_command("open", "/usr/bin/open");
    Command::new(&open)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| KestrelError::from_io(&error, None))
}

pub fn osascript(script: &str) -> Result<Output, KestrelError> {
    let osascript = macos_command("osascript", "/usr/bin/osascript");
    Command::new(&osascript)
        .arg("-e")
        .arg(script)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| KestrelError::from_io(&error, Some(&osascript)))
}

pub fn osascript_stdin(script: &str) -> Result<Output, KestrelError> {
    use std::io::Write;
    let osascript = macos_command("osascript", "/usr/bin/osascript");
    let mut child = Command::new(&osascript)
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| KestrelError::from_io(&error, Some(&osascript)))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(script.as_bytes());
    }
    child
        .wait_with_output()
        .map_err(|error| KestrelError::from_io(&error, Some(&osascript)))
}

pub fn shell_command_line(program: &Path, args: &[String]) -> String {
    let mut parts = vec![shell_single_quote(&program.to_string_lossy())];
    for arg in args {
        parts.push(shell_single_quote(arg));
    }
    parts.join(" ")
}

/// Builds an AppleScript that runs `command` with administrator privileges.
pub fn admin_shell_script(command: &str) -> String {
    format!(
        "do shell script \"{}\" with administrator privileges",
        applescript_escape(command)
    )
}

/// Spawns the privileged helper through `osascript` (non-blocking). The
/// authorization prompt is shown by macOS itself.
pub fn spawn_elevated_helper(exe: &Path, args: &[String]) -> Result<(), KestrelError> {
    let osascript = macos_command("osascript", "/usr/bin/osascript");
    let line = shell_command_line(exe, args);
    let script = admin_shell_script(&line);
    Command::new(&osascript)
        .arg("-e")
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            KestrelError::from_io(&error, Some(&osascript)).with_detail(
                "Could not start osascript for the administrator helper. Enter an administrator password when macOS asks.",
            )
        })
}

/// Runs an arbitrary `/bin/sh` command line with macOS administrator
/// authorization through `osascript` (`do shell script ... with administrator
/// privileges`). Callers must build the command with quoted arguments.
pub fn run_admin_shell(command: &str) -> Result<(), KestrelError> {
    let osascript = macos_command("osascript", "/usr/bin/osascript");
    let script = admin_shell_script(command);
    let output = Command::new(&osascript)
        .arg("-e")
        .arg(script)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| {
            KestrelError::from_io(&error, Some(&osascript)).with_detail(
                "Could not start osascript for the administrator helper. Enter an administrator password when macOS asks.",
            )
        })?;
    if output.status.success() {
        return Ok(());
    }
    let detail = output_error_text(&output);
    let lower = detail.to_ascii_lowercase();
    if lower.contains("user canceled") || lower.contains("user cancelled") {
        Err(
            KestrelError::access_denied("Administrator authorization was cancelled.")
                .with_detail(crate::pure::shorten_detail(&detail, 400)),
        )
    } else {
        Err(
            KestrelError::internal("The administrator helper command failed.")
                .with_detail(crate::pure::shorten_detail(&detail, 400)),
        )
    }
}

/// Runs the privileged helper through `osascript` and waits for it to exit.
pub fn run_elevated_helper(exe: &Path, args: &[String]) -> Result<(), KestrelError> {
    let osascript = macos_command("osascript", "/usr/bin/osascript");
    let line = shell_command_line(exe, args);
    let script = admin_shell_script(&line);
    let output = Command::new(&osascript)
        .arg("-e")
        .arg(script)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| {
            KestrelError::from_io(&error, Some(&osascript)).with_detail(
                "Could not start osascript for the administrator helper. Enter an administrator password when macOS asks.",
            )
        })?;
    if output.status.success() {
        Ok(())
    } else {
        let detail = output_error_text(&output);
        Err(
            KestrelError::access_denied("Administrator permission was not granted.")
                .with_detail(crate::pure::shorten_detail(&detail, 400)),
        )
    }
}

pub fn home_dir_or_current() -> PathBuf {
    home_dir().unwrap_or_else(|| PathBuf::from("/"))
}
