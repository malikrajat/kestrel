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
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub struct DesktopElevationRunner;

fn launch_platform(exe: &Path, spec_path: &Path) -> Result<(), KestrelError> {
    #[cfg(windows)]
    {
        kestrel_platform_win::launch_elevated_helper(exe, spec_path)
    }
    #[cfg(not(windows))]
    {
        kestrel_platform_linux::launch_elevated_helper(exe, spec_path)
    }
}

fn cleanup_files(spec_path: &Path, log_path: &Path) {
    let _ = fs::remove_file(spec_path);
    let _ = fs::remove_file(log_path);
}

impl ElevationRunner for DesktopElevationRunner {
    fn run(
        &self,
        op: &ElevatedOp,
        on_progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<(), KestrelError> {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let dir = std::env::temp_dir().join("kestrel-elevated");
        fs::create_dir_all(&dir).map_err(|error| {
            KestrelError::internal("Unable to create the elevation helper directory.")
                .with_detail(error.to_string())
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }
        let spec_path = dir.join(format!("spec-{token}.json"));
        let log_path = dir.join(format!("log-{token}.jsonl"));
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
        fs::write(&spec_path, spec_json).map_err(|error| {
            KestrelError::internal("Unable to write the elevation helper spec.")
                .with_detail(error.to_string())
        })?;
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
            // On Linux `pkexec` blocks until the helper exits; if it exited
            // successfully without a terminal log line the helper failed.
            #[cfg(target_os = "linux")]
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

/// Temporary helper path used for diagnostics; kept public for tests.
#[allow(dead_code)]
pub fn helper_dir() -> PathBuf {
    std::env::temp_dir().join("kestrel-elevated")
}
