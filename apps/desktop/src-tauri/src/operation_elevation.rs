//! Desktop implementation of the elevated-helper runner (Phase 5, item 5.10).
//!
//! Launches the same executable with `--elevated-helper <spec.json>` through
//! UAC (`runas`) on Windows or `pkexec` on Linux, polls the helper's JSON-lines
//! log for progress and returns the final result.

use kestrel_core::KestrelError;
use kestrel_ops::elevation::{
    build_helper_spec, helper_error, parse_helper_log, ElevatedOp, ElevationRunner,
};
use kestrel_ops::TransferFlags;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub struct DesktopElevationRunner;

fn launch_platform(exe: &Path, spec_path: &Path) -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        kestrel_platform_win::launch_elevated_helper(exe, spec_path)
    }
    #[cfg(target_os = "linux")]
    {
        kestrel_platform_linux::launch_elevated_helper(exe, spec_path)
    }
    #[cfg(target_os = "macos")]
    {
        kestrel_platform_macos::launch_elevated_helper(exe, spec_path)
    }
}

fn cleanup_files(spec_path: &Path, log_path: &Path) {
    let _ = fs::remove_file(spec_path);
    let _ = fs::remove_file(log_path);
}

/// A fresh, random, owner-only directory under the system temp directory.
/// Created with `create_dir` (no pre-existing directory is reused) so another
/// local user cannot pre-create or race the handover directory, and removed
/// automatically when dropped.
pub(crate) struct PrivateTempDir {
    path: PathBuf,
}

impl PrivateTempDir {
    pub(crate) fn create(prefix: &str) -> Result<Self, KestrelError> {
        let base = std::env::temp_dir();
        for _ in 0..8 {
            let path = base.join(format!("{prefix}-{}", uuid::Uuid::new_v4().simple()));
            #[allow(unused_mut)]
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&path) {
                Ok(()) => {
                    let valid = match fs::symlink_metadata(&path) {
                        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                            #[cfg(unix)]
                            {
                                use std::os::unix::fs::PermissionsExt;
                                meta.permissions().mode() & 0o077 == 0
                            }
                            #[cfg(not(unix))]
                            {
                                true
                            }
                        }
                        _ => false,
                    };
                    if valid {
                        return Ok(Self { path });
                    }
                    let _ = fs::remove_dir_all(&path);
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(KestrelError::internal(
                        "Unable to create the elevation helper directory.",
                    )
                    .with_detail(error.to_string()))
                }
            }
        }
        Err(KestrelError::internal(
            "Unable to create a private elevation helper directory.",
        ))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PrivateTempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

impl ElevationRunner for DesktopElevationRunner {
    fn run(
        &self,
        op: &ElevatedOp,
        on_progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<(), KestrelError> {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let dir = PrivateTempDir::create("kestrel-elevated")?;
        let spec_path = dir.path().join(format!("spec-{token}.json"));
        let log_path = dir.path().join(format!("log-{token}.jsonl"));
        let spec = build_helper_spec(
            &token,
            op,
            &log_path,
            TransferFlags {
                preserve_timestamps: true,
                verify_copy: false,
            },
        )?;
        let spec_json = serde_json::to_string(&spec).map_err(|error| {
            KestrelError::internal("Unable to serialize the elevation helper spec.")
                .with_detail(error.to_string())
        })?;
        {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&spec_path).map_err(|error| {
                KestrelError::internal("Unable to write the elevation helper spec.")
                    .with_detail(error.to_string())
            })?;
            let _ = kestrel_core::restrict_file_permissions(&spec_path);
            file.write_all(spec_json.as_bytes()).map_err(|error| {
                KestrelError::internal("Unable to write the elevation helper spec.")
                    .with_detail(error.to_string())
            })?;
            file.sync_all().map_err(|error| {
                KestrelError::internal("Unable to persist the elevation helper spec.")
                    .with_detail(error.to_string())
            })?;
        }
        let exe = std::env::current_exe().map_err(|error| {
            KestrelError::internal("Unable to locate the application executable.")
                .with_detail(error.to_string())
        })?;
        let (tx, rx) = mpsc::channel::<Result<(), KestrelError>>();
        let spec_for_launch = spec_path.clone();
        std::thread::spawn(move || {
            let result = launch_platform(&exe, &spec_for_launch);
            let _ = tx.send(result);
        });
        let started = Instant::now();
        let mut last_done = 0u64;
        let mut launch_result: Option<Result<(), KestrelError>> = None;
        loop {
            match rx.try_recv() {
                Ok(result) => launch_result = Some(result),
                Err(mpsc::TryRecvError::Empty) | Err(mpsc::TryRecvError::Disconnected) => {}
            }
            if let Ok(content) = fs::read_to_string(&log_path) {
                let (done, terminal) = parse_helper_log(&content);
                if done > last_done {
                    last_done = done;
                    on_progress(done);
                }
                if let Some(result) = terminal {
                    cleanup_files(&spec_path, &log_path);
                    return match result {
                        Ok(()) => Ok(()),
                        Err((code, message)) => Err(helper_error(&code, &message)),
                    };
                }
            }
            if let Some(Err(error)) = &launch_result {
                cleanup_files(&spec_path, &log_path);
                return Err(error.clone());
            }
            // On Linux/macOS the launcher blocks until the helper exits; if it
            // exited successfully without a terminal log line the helper failed.
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            {
                if matches!(launch_result, Some(Ok(()))) {
                    if let Ok(content) = fs::read_to_string(&log_path) {
                        let (done, terminal) = parse_helper_log(&content);
                        if let Some(result) = terminal {
                            cleanup_files(&spec_path, &log_path);
                            return match result {
                                Ok(()) => Ok(()),
                                Err((code, message)) => Err(helper_error(&code, &message)),
                            };
                        }
                        if done > last_done {
                            on_progress(done);
                        }
                    }
                    cleanup_files(&spec_path, &log_path);
                    return Err(KestrelError::internal(
                        "The elevated helper exited without reporting a result.",
                    ));
                }
            }
            if started.elapsed() > Duration::from_secs(300) {
                cleanup_files(&spec_path, &log_path);
                return Err(KestrelError::internal(
                    "The elevated helper timed out. The operation can be retried or cancelled.",
                ));
            }
            std::thread::sleep(Duration::from_millis(60));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_helper_dirs_are_unique_and_owner_only() {
        let first = PrivateTempDir::create("kestrel-elevated-test").unwrap();
        let second = PrivateTempDir::create("kestrel-elevated-test").unwrap();
        assert_ne!(first.path(), second.path());
        let meta = fs::symlink_metadata(first.path()).unwrap();
        assert!(meta.is_dir() && !meta.file_type().is_symlink());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(meta.permissions().mode() & 0o077, 0);
        }
        let first_path = first.path().to_path_buf();
        drop(first);
        assert!(
            !first_path.exists(),
            "private helper dir is removed on drop"
        );
    }
}
