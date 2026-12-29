//! Per-OS application directories (plan Section 4.4).
//!
//! Resolution is implemented with `std` only so the same code runs in the
//! Tauri backend and in cross-platform unit tests. A test/dev override is
//! provided via `KESTREL_HOME` (all four directories under one root) and
//! portable mode (`--portable` / `KESTREL_PORTABLE=1`) places a `data/`
//! directory next to the executable.

use crate::error::KestrelError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Restricts an application directory to the current user (`0700`) on Unix.
///
/// This is a best-effort hardening step: failures (for example a portable
/// install on a filesystem without POSIX permissions) are ignored so Kestrel
/// stays usable. On Windows Kestrel lives under the per-user `%APPDATA%` /
/// `%LOCALAPPDATA%` profile directories whose inherited ACLs already grant
/// access only to the user, SYSTEM and Administrators, so this is a no-op.
#[allow(unused_variables)]
pub fn restrict_dir_permissions(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    {
        Ok(())
    }
}

/// Restricts an application data file to the current user (`0600`) on Unix.
/// Best-effort and a no-op on Windows for the same reasons as
/// [`restrict_dir_permissions`].
#[allow(unused_variables)]
pub fn restrict_file_permissions(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
    }
    #[cfg(not(unix))]
    {
        Ok(())
    }
}

/// Resolved application directories.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub log_dir: PathBuf,
    /// True when `--portable` / `KESTREL_PORTABLE=1` was active.
    pub portable: bool,
}

impl AppPaths {
    /// Resolves directories from the real process environment, refusing to
    /// start when no per-user base directory can be determined.
    pub fn try_resolve() -> Result<Self, KestrelError> {
        let args: Vec<String> = std::env::args().collect();
        let portable = args.iter().any(|a| a == "--portable") || env_flag("KESTREL_PORTABLE");
        Self::try_resolve_with(
            portable,
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(Path::to_path_buf)),
            |k| std::env::var_os(k),
        )
    }

    /// Resolves directories from the real process environment. Prefer
    /// [`AppPaths::try_resolve`] at startup so a missing HOME/APPDATA refuses to
    /// launch instead of writing into a shared fallback directory.
    pub fn resolve() -> Self {
        let args: Vec<String> = std::env::args().collect();
        let portable = args.iter().any(|a| a == "--portable") || env_flag("KESTREL_PORTABLE");
        Self::resolve_with(
            portable,
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(Path::to_path_buf)),
            |k| std::env::var_os(k),
        )
    }

    /// Pure, fallible resolver. Missing `APPDATA` (Windows) or `HOME`
    /// (macOS/Linux) returns an error rather than falling back to a
    /// world-writable/shared directory.
    pub fn try_resolve_with(
        portable: bool,
        exe_dir: Option<PathBuf>,
        env: impl Fn(&str) -> Option<std::ffi::OsString>,
    ) -> Result<Self, KestrelError> {
        // Explicit dev/test override takes precedence over everything.
        if let Some(home) = env("KESTREL_HOME") {
            let root = PathBuf::from(home);
            return Ok(Self {
                config_dir: root.join("config"),
                data_dir: root.join("data"),
                cache_dir: root.join("cache"),
                log_dir: root.join("logs"),
                portable,
            });
        }
        if portable {
            let base = exe_dir.unwrap_or_else(|| PathBuf::from(".")).join("data");
            return Ok(Self {
                config_dir: base.join("config"),
                data_dir: base.clone(),
                cache_dir: base.join("cache"),
                log_dir: base.join("logs"),
                portable: true,
            });
        }

        #[cfg(windows)]
        {
            let Some(roaming) = env("APPDATA").map(PathBuf::from) else {
                return Err(KestrelError::invalid_input(
                    "APPDATA is not set; refusing to use a shared application data directory.",
                ));
            };
            let local = env("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| roaming.clone());
            let config_dir = roaming.join("Kestrel");
            let data_dir = local.join("Kestrel");
            let cache_dir = data_dir.join("cache");
            let log_dir = data_dir.join("logs");
            return Ok(Self {
                config_dir,
                data_dir,
                cache_dir,
                log_dir,
                portable: false,
            });
        }

        #[cfg(target_os = "macos")]
        {
            let Some(home) = env("HOME").map(PathBuf::from) else {
                return Err(KestrelError::invalid_input(
                    "HOME is not set; refusing to use a shared application data directory.",
                ));
            };
            let app_support = home.join("Library").join("Application Support");
            return Ok(Self {
                config_dir: app_support.join("Kestrel"),
                data_dir: app_support.join("Kestrel"),
                cache_dir: home.join("Library").join("Caches").join("Kestrel"),
                log_dir: home.join("Library").join("Logs").join("Kestrel"),
                portable: false,
            });
        }

        #[cfg(all(not(windows), not(target_os = "macos")))]
        {
            let Some(home) = env("HOME").map(PathBuf::from) else {
                return Err(KestrelError::invalid_input(
                    "HOME is not set; refusing to use a shared application data directory.",
                ));
            };
            let config_home = env("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".config"));
            let data_home = env("XDG_DATA_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".local").join("share"));
            let cache_home = env("XDG_CACHE_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".cache"));
            let state_home = env("XDG_STATE_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".local").join("state"));
            let config_dir = config_home.join("kestrel");
            let data_dir = data_home.join("kestrel");
            let cache_dir = cache_home.join("kestrel");
            let log_dir = state_home.join("kestrel").join("logs");
            return Ok(Self {
                config_dir,
                data_dir,
                cache_dir,
                log_dir,
                portable: false,
            });
        }

        #[allow(unreachable_code)]
        Err(KestrelError::invalid_input(
            "No per-user application directory is available on this platform.",
        ))
    }

    /// Pure, testable resolver kept for callers/tests that need a total
    /// function. When required environment variables are missing it uses a
    /// process-specific private directory under the OS temp root (tightened to
    /// 0700 on Unix by [`ensure_dirs`]) instead of a shared public directory.
    pub fn resolve_with(
        portable: bool,
        exe_dir: Option<PathBuf>,
        env: impl Fn(&str) -> Option<std::ffi::OsString>,
    ) -> Self {
        match Self::try_resolve_with(portable, exe_dir, env) {
            Ok(paths) => paths,
            Err(_) => {
                let root = std::env::temp_dir().join(format!("kestrel-{}", std::process::id()));
                Self {
                    config_dir: root.join("config"),
                    data_dir: root.join("data"),
                    cache_dir: root.join("cache"),
                    log_dir: root.join("logs"),
                    portable,
                }
            }
        }
    }

    /// Creates all directories, returning the first I/O error with context.
    pub fn ensure_dirs(&self) -> Result<(), std::io::Error> {
        for (label, dir) in [
            ("config", &self.config_dir),
            ("data", &self.data_dir),
            ("cache", &self.cache_dir),
            ("log", &self.log_dir),
        ] {
            std::fs::create_dir_all(dir).map_err(|e| {
                std::io::Error::new(
                    e.kind(),
                    format!("create {label} dir {}: {e}", dir.display()),
                )
            })?;
            let _ = restrict_dir_permissions(dir);
        }
        // Tighten pre-existing sensitive files created by earlier builds (the
        // directory permissions above already block other local users from
        // reaching anything inside on Unix).
        for file in self.sensitive_existing_files() {
            if file.is_file() {
                let _ = restrict_file_permissions(&file);
            }
        }
        Ok(())
    }

    /// Known files under the Kestrel config/data directories that hold user
    /// state (settings, databases, history, device id). Missing files are
    /// skipped. SQLite sidecar files are included so WAL/SHM copies of an
    /// existing database are tightened as well.
    pub fn sensitive_existing_files(&self) -> Vec<PathBuf> {
        let names = [
            "settings.json",
            "settings.backup.json",
            "favorites.json",
            "recents.json",
            "session.json",
            "network.json",
            "cloud.json",
            "nearby-device-id",
            "kestrel-actions.json",
            "content.db",
            "view_memory.sqlite3",
            "app.db",
            "index.db",
        ];
        let mut files = Vec::new();
        for base in [&self.config_dir, &self.data_dir] {
            for name in names {
                for suffix in ["", "-wal", "-shm", "-journal"] {
                    let candidate = base.join(format!("{name}{suffix}"));
                    if candidate.is_file() {
                        files.push(candidate);
                    }
                }
            }
        }
        files
    }

    pub fn settings_file(&self) -> PathBuf {
        self.config_dir.join("settings.json")
    }

    pub fn settings_backup_file(&self) -> PathBuf {
        self.config_dir.join("settings.backup.json")
    }

    pub fn app_db_file(&self) -> PathBuf {
        self.data_dir.join("app.db")
    }

    pub fn index_db_file(&self) -> PathBuf {
        self.data_dir.join("index.db")
    }

    pub fn thumbnails_dir(&self) -> PathBuf {
        self.cache_dir.join("thumbnails")
    }

    pub fn diagnostics_dir(&self) -> PathBuf {
        self.data_dir.join("diagnostics")
    }

    pub fn updates_dir(&self) -> PathBuf {
        self.data_dir.join("updates")
    }
}

/// Returns a Windows extended-length path prefix (\\?\ or \\?\UNC\) for
/// absolute paths so filesystem calls work beyond MAX_PATH; other platforms
/// return the path unchanged.
pub fn extended_length_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if text.starts_with(r"\\?\") || text.starts_with(r"\\.\") {
            return path.to_path_buf();
        }
        if let Some(rest) = text.strip_prefix(r"\\") {
            return PathBuf::from(format!(r"\\?\UNC\{rest}"));
        }
        if text.len() >= 2 && text.as_bytes()[1] == b':' {
            let normalized = text.replace('/', "\\");
            return PathBuf::from(format!(r"\\?\{normalized}"));
        }
        path.to_path_buf()
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn env_flag(name: &str) -> bool {
    std::env::var(name)
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE" | "yes"))
        .unwrap_or(false)
}

/// Legacy pre-Kestrel ("Explorer 2") directories on this machine.
///
/// The app was renamed from `Explorer 2` (directories `Explorer2` on Windows,
/// `explorer2` on Linux) to `Kestrel` after 0.2.0. Startup migration reads
/// these locations once so bookmarks, tags, favorites, recents and folder
/// view memory survive the rename and future upgrades.
pub fn legacy_explorer2_paths() -> Vec<AppPaths> {
    legacy_explorer2_paths_with(|key| std::env::var_os(key))
}

/// Pure, testable resolver for the legacy `Explorer 2` directories.
pub fn legacy_explorer2_paths_with(
    env: impl Fn(&str) -> Option<std::ffi::OsString>,
) -> Vec<AppPaths> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        let Some(roaming) = env("APPDATA").map(PathBuf::from) else {
            return out;
        };
        let local = env("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| roaming.clone());
        for name in ["Explorer2", "Explorer 2"] {
            let config_dir = roaming.join(name);
            let data_dir = local.join(name);
            out.push(AppPaths {
                config_dir,
                data_dir: data_dir.clone(),
                cache_dir: data_dir.join("cache"),
                log_dir: data_dir.join("logs"),
                portable: false,
            });
        }
    }
    #[cfg(target_os = "macos")]
    {
        let Some(home) = env("HOME").map(PathBuf::from) else {
            return out;
        };
        let app_support = home.join("Library").join("Application Support");
        let caches = home.join("Library").join("Caches");
        let logs = home.join("Library").join("Logs");
        for name in ["Explorer2", "Explorer 2"] {
            out.push(AppPaths {
                config_dir: app_support.join(name),
                data_dir: app_support.join(name),
                cache_dir: caches.join(name),
                log_dir: logs.join(name),
                portable: false,
            });
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let Some(home) = env("HOME").map(PathBuf::from) else {
            return out;
        };
        let config_home = env("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));
        let data_home = env("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("share"));
        let cache_home = env("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".cache"));
        let state_home = env("XDG_STATE_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("state"));
        for name in ["explorer2", "Explorer2"] {
            out.push(AppPaths {
                config_dir: config_home.join(name),
                data_dir: data_home.join(name),
                cache_dir: cache_home.join(name),
                log_dir: state_home.join(name).join("logs"),
                portable: false,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::ffi::OsString;

    fn env_from(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), OsString::from(v)))
            .collect();
        move |key| map.get(key).cloned()
    }

    #[test]
    fn kestrel_home_override_wins() {
        let paths = AppPaths::resolve_with(
            false,
            Some(PathBuf::from("/exe")),
            env_from(&[("KESTREL_HOME", "/tmp/kestrel"), ("APPDATA", "/ignored")]),
        );
        assert_eq!(paths.config_dir, PathBuf::from("/tmp/kestrel/config"));
        assert_eq!(paths.data_dir, PathBuf::from("/tmp/kestrel/data"));
        assert_eq!(paths.cache_dir, PathBuf::from("/tmp/kestrel/cache"));
        assert_eq!(paths.log_dir, PathBuf::from("/tmp/kestrel/logs"));
    }

    #[test]
    fn portable_mode_uses_data_next_to_executable() {
        let paths =
            AppPaths::resolve_with(true, Some(PathBuf::from("/opt/kestrel")), env_from(&[]));
        assert!(paths.portable);
        assert_eq!(paths.config_dir, PathBuf::from("/opt/kestrel/data/config"));
        assert_eq!(paths.data_dir, PathBuf::from("/opt/kestrel/data"));
        assert_eq!(paths.log_dir, PathBuf::from("/opt/kestrel/data/logs"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_layout_matches_plan() {
        let paths = AppPaths::resolve_with(
            false,
            None,
            env_from(&[
                ("APPDATA", r"C:\Users\Rajat\AppData\Roaming"),
                ("LOCALAPPDATA", r"C:\Users\Rajat\AppData\Local"),
            ]),
        );
        assert_eq!(
            paths.config_dir,
            PathBuf::from(r"C:\Users\Rajat\AppData\Roaming\Kestrel")
        );
        assert_eq!(
            paths.data_dir,
            PathBuf::from(r"C:\Users\Rajat\AppData\Local\Kestrel")
        );
        assert_eq!(paths.cache_dir, paths.data_dir.join("cache"));
        assert_eq!(paths.log_dir, paths.data_dir.join("logs"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_library_layout_matches_plan() {
        let paths = AppPaths::resolve_with(false, None, env_from(&[("HOME", "/Users/rajat")]));
        assert_eq!(
            paths.config_dir,
            PathBuf::from("/Users/rajat/Library/Application Support/Kestrel")
        );
        assert_eq!(
            paths.data_dir,
            PathBuf::from("/Users/rajat/Library/Application Support/Kestrel")
        );
        assert_eq!(
            paths.cache_dir,
            PathBuf::from("/Users/rajat/Library/Caches/Kestrel")
        );
        assert_eq!(
            paths.log_dir,
            PathBuf::from("/Users/rajat/Library/Logs/Kestrel")
        );
    }

    #[test]
    fn missing_user_environment_is_refused() {
        let err = AppPaths::try_resolve_with(false, None, env_from(&[])).unwrap_err();
        assert_eq!(err.code, crate::error::ErrorCode::InvalidInput);
        // The total wrapper still returns a process-private directory (never a
        // shared public path) so legacy callers cannot target /tmp directly.
        let fallback = AppPaths::resolve_with(false, None, env_from(&[]));
        assert!(fallback.config_dir.starts_with(std::env::temp_dir()));
        assert!(fallback.config_dir.to_string_lossy().contains("kestrel-"));
        // KESTREL_HOME remains available for measured scripts and tests.
        let custom = AppPaths::try_resolve_with(
            false,
            None,
            env_from(&[("KESTREL_HOME", "/custom/kestrel")]),
        )
        .unwrap();
        assert_eq!(custom.config_dir, PathBuf::from("/custom/kestrel/config"));
    }

    #[test]
    fn extended_length_path_only_prefixes_windows_absolute_paths() {
        let absolute = if cfg!(windows) {
            Path::new(r"C:\Users\Rajat\long.txt")
        } else {
            Path::new("/home/rajat/long.txt")
        };
        let extended = extended_length_path(absolute);
        #[cfg(windows)]
        assert_eq!(extended, PathBuf::from(r"\\?\C:\Users\Rajat\long.txt"));
        #[cfg(not(windows))]
        assert_eq!(extended, absolute.to_path_buf());
        // Applying the helper twice must be idempotent.
        assert_eq!(extended_length_path(&extended), extended);
        // Relative paths are left untouched on every platform.
        assert_eq!(
            extended_length_path(Path::new("relative/file.txt")),
            PathBuf::from("relative/file.txt")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_xdg_layout_matches_plan() {
        let paths = AppPaths::resolve_with(false, None, env_from(&[("HOME", "/home/rajat")]));
        assert_eq!(
            paths.config_dir,
            PathBuf::from("/home/rajat/.config/kestrel")
        );
        assert_eq!(
            paths.data_dir,
            PathBuf::from("/home/rajat/.local/share/kestrel")
        );
        assert_eq!(paths.cache_dir, PathBuf::from("/home/rajat/.cache/kestrel"));
        assert_eq!(
            paths.log_dir,
            PathBuf::from("/home/rajat/.local/state/kestrel/logs")
        );

        let custom = AppPaths::resolve_with(
            false,
            None,
            env_from(&[
                ("HOME", "/home/rajat"),
                ("XDG_CONFIG_HOME", "/x/cfg"),
                ("XDG_DATA_HOME", "/x/data"),
                ("XDG_CACHE_HOME", "/x/cache"),
                ("XDG_STATE_HOME", "/x/state"),
            ]),
        );
        assert_eq!(custom.config_dir, PathBuf::from("/x/cfg/kestrel"));
        assert_eq!(custom.data_dir, PathBuf::from("/x/data/kestrel"));
        assert_eq!(custom.cache_dir, PathBuf::from("/x/cache/kestrel"));
        assert_eq!(custom.log_dir, PathBuf::from("/x/state/kestrel/logs"));
    }

    #[cfg(windows)]
    #[test]
    fn legacy_explorer2_paths_match_old_windows_layout() {
        let legacy = legacy_explorer2_paths_with(env_from(&[
            ("APPDATA", r"C:\Users\Rajat\AppData\Roaming"),
            ("LOCALAPPDATA", r"C:\Users\Rajat\AppData\Local"),
        ]));
        assert_eq!(legacy.len(), 2);
        assert_eq!(
            legacy[0].config_dir,
            PathBuf::from(r"C:\Users\Rajat\AppData\Roaming\Explorer2")
        );
        assert_eq!(
            legacy[0].data_dir,
            PathBuf::from(r"C:\Users\Rajat\AppData\Local\Explorer2")
        );
        assert_eq!(legacy[0].cache_dir, legacy[0].data_dir.join("cache"));
        assert_eq!(legacy[0].log_dir, legacy[0].data_dir.join("logs"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn legacy_explorer2_paths_match_old_linux_layout() {
        let legacy = legacy_explorer2_paths_with(env_from(&[("HOME", "/home/rajat")]));
        assert_eq!(legacy.len(), 2);
        assert_eq!(
            legacy[0].config_dir,
            PathBuf::from("/home/rajat/.config/explorer2")
        );
        assert_eq!(
            legacy[0].data_dir,
            PathBuf::from("/home/rajat/.local/share/explorer2")
        );
        assert_eq!(
            legacy[0].cache_dir,
            PathBuf::from("/home/rajat/.cache/explorer2")
        );
        assert_eq!(
            legacy[0].log_dir,
            PathBuf::from("/home/rajat/.local/state/explorer2/logs")
        );
    }

    #[test]
    fn ensure_dirs_creates_all_directories() {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::resolve_with(
            false,
            None,
            env_from(&[("KESTREL_HOME", root.path().to_str().unwrap())]),
        );
        paths.ensure_dirs().unwrap();
        for dir in [
            &paths.config_dir,
            &paths.data_dir,
            &paths.cache_dir,
            &paths.log_dir,
        ] {
            assert!(dir.is_dir());
        }
        assert_eq!(
            paths.settings_file(),
            paths.config_dir.join("settings.json")
        );
        assert_eq!(paths.thumbnails_dir(), paths.cache_dir.join("thumbnails"));
    }

    #[cfg(unix)]
    #[test]
    fn ensure_dirs_and_sensitive_files_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        fn mode(path: &Path) -> u32 {
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777
        }
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::resolve_with(
            false,
            None,
            env_from(&[("KESTREL_HOME", root.path().to_str().unwrap())]),
        );
        paths.ensure_dirs().unwrap();
        for dir in [
            &paths.config_dir,
            &paths.data_dir,
            &paths.cache_dir,
            &paths.log_dir,
        ] {
            assert_eq!(mode(dir), 0o700, "{}", dir.display());
        }

        // Pre-existing files written with broader permissions (older builds or
        // restore/import) are tightened on the next ensure_dirs call.
        let settings = paths.settings_file();
        let content_db = paths.config_dir.join("content.db-wal");
        for file in [&settings, &content_db] {
            std::fs::write(file, "{}").unwrap();
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert_eq!(mode(file), 0o644);
        }
        paths.ensure_dirs().unwrap();
        assert_eq!(mode(&settings), 0o600);
        assert_eq!(mode(&content_db), 0o600);

        let probe = root.path().join("probe.bin");
        std::fs::write(&probe, b"x").unwrap();
        restrict_file_permissions(&probe).unwrap();
        assert_eq!(mode(&probe), 0o600);
        restrict_dir_permissions(paths.log_dir.as_path()).unwrap();
        assert_eq!(mode(&paths.log_dir), 0o700);
    }
}
