//! Privileged helper protocol (Phase 5, item 5.10).
//!
//! The elevated helper is the same executable launched with
//! `--elevated-helper <spec.json>`: on Windows through UAC (`runas`), on Linux
//! through `pkexec`. The helper receives only a validated single-operation
//! spec and communicates progress/result through a JSON-lines log file. No
//! credentials are stored or passed.

use crate::fs_ops::{
    copy_node_tree, move_node_to_new_destination, remove_path_permanent, CopyHooks,
    TransferControl, TransferFlags,
};
use kestrel_core::{ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElevatedOp {
    /// `copy`, `move` or `delete`.
    pub kind: String,
    pub source: String,
    #[serde(default)]
    pub destination: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElevatedHelperSpec {
    pub token: String,
    pub kind: String,
    pub source: String,
    pub destination: Option<String>,
    pub log_path: String,
    #[serde(default)]
    pub preserve_timestamps: bool,
    #[serde(default)]
    pub verify_copy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ElevatedLogLine {
    Progress {
        bytes_done: u64,
        #[serde(default)]
        bytes_total: u64,
    },
    Done,
    Error {
        code: String,
        message: String,
        detail: Option<String>,
    },
}

/// Platform/desktop implementation that launches the elevated helper and
/// streams progress back. Tests inject a mock implementation.
pub trait ElevationRunner: Send + Sync {
    fn run(
        &self,
        op: &ElevatedOp,
        on_progress: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<(), KestrelError>;
}

/// Runs a helper spec (called from `main` before the Tauri app starts).
pub fn run_helper_spec(spec: &ElevatedHelperSpec) -> Result<(), KestrelError> {
    if spec.kind != "copy" && spec.kind != "move" && spec.kind != "delete" {
        return Err(KestrelError::invalid_input(
            "Unsupported elevated helper operation.",
        ));
    }
    if spec.source.trim().is_empty() || spec.log_path.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Elevated helper spec is incomplete.",
        ));
    }
    let source = PathBuf::from(&spec.source);
    let destination = spec.destination.as_ref().map(PathBuf::from);
    if spec.kind == "delete" {
        if destination.is_some() {
            return Err(KestrelError::invalid_input(
                "Delete helper operation must not include a destination.",
            ));
        }
    } else {
        let Some(dest) = &destination else {
            return Err(KestrelError::invalid_input(
                "Copy/move helper operation requires a destination.",
            ));
        };
        if dest.as_os_str().is_empty() {
            return Err(KestrelError::invalid_input("The destination is empty."));
        }
        // The helper only performs a conflict-free single operation; refusing
        // an existing destination prevents accidental overwrites.
        if fs::symlink_metadata(dest).is_ok() {
            return Err(KestrelError::new(
                ErrorCode::AlreadyExists,
                "The destination already exists.",
            )
            .with_location(dest.display().to_string()));
        }
    }
    let log_path = PathBuf::from(&spec.log_path);
    let write_log = |line: &ElevatedLogLine| {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
            if let Ok(json) = serde_json::to_string(line) {
                let _ = writeln!(file, "{json}");
                let _ = file.flush();
            }
        }
    };
    let start = Instant::now();
    let control = TransferControl::new();
    let flags = TransferFlags {
        preserve_timestamps: spec.preserve_timestamps,
        verify_copy: spec.verify_copy,
    };
    let job_id = format!("elevated-{}", spec.token);
    let last_emit = Mutex::new(Instant::now() - Duration::from_secs(1));
    let bytes_done = Mutex::new(0u64);
    let bytes_total = Mutex::new(0u64);
    let on_bytes = |delta: i64| {
        let mut done = bytes_done.lock().unwrap_or_else(|e| e.into_inner());
        *done = ((*done as i64) + delta).max(0) as u64;
        let total = *bytes_total.lock().unwrap_or_else(|e| e.into_inner());
        let mut last = last_emit.lock().unwrap_or_else(|e| e.into_inner());
        if last.elapsed() >= Duration::from_millis(60) {
            *last = Instant::now();
            write_log(&ElevatedLogLine::Progress {
                bytes_done: *done,
                bytes_total: total,
            });
        }
    };
    let hooks = CopyHooks {
        control: &control,
        flags,
        job_id: &job_id,
        on_bytes: &on_bytes,
        on_current: &|_, _| {},
        on_temp_added: &|_| {},
        on_temp_removed: &|_| {},
    };
    let result = match spec.kind.as_str() {
        "copy" => {
            let dest = destination.expect("validated destination");
            copy_node_tree(&source, &dest, &hooks)
        }
        "move" => {
            let dest = destination.expect("validated destination");
            move_node_to_new_destination(&source, &dest, &hooks)
        }
        "delete" => remove_path_permanent(&source, &control),
        _ => unreachable!(),
    };
    match result {
        Ok(()) => {
            write_log(&ElevatedLogLine::Done);
            let _ = start;
            Ok(())
        }
        Err(error) => {
            write_log(&ElevatedLogLine::Error {
                code: error.code.as_str().to_string(),
                message: error.message.clone(),
                detail: error.detail.clone(),
            });
            Err(error)
        }
    }
}

const MAX_SPEC_BYTES: u64 = 64 * 1024;

/// Reads the elevated helper spec defensively: it must be a regular,
/// non-group/world-writable file inside a private directory, opened without
/// following symlinks and bounded in size.
fn read_verified_spec(spec_path: &Path) -> Result<ElevatedHelperSpec, KestrelError> {
    let meta = fs::symlink_metadata(spec_path)
        .map_err(|_| KestrelError::invalid_input("The elevated helper spec could not be read."))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(KestrelError::invalid_input(
            "The elevated helper spec must be a regular file.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o022 != 0 {
            return Err(KestrelError::invalid_input(
                "The elevated helper spec must not be group- or world-writable.",
            ));
        }
        if let Some(parent) = spec_path.parent() {
            let parent_meta = fs::symlink_metadata(parent).map_err(|_| {
                KestrelError::invalid_input("The elevated helper directory is unavailable.")
            })?;
            if !parent_meta.is_dir()
                || parent_meta.file_type().is_symlink()
                || parent_meta.mode() & 0o022 != 0
            {
                return Err(KestrelError::invalid_input(
                    "The elevated helper directory must be a private directory.",
                ));
            }
        }
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(spec_path).map_err(|_| {
        KestrelError::invalid_input("The elevated helper spec could not be opened.")
    })?;
    if file
        .metadata()
        .map(|m| m.len() > MAX_SPEC_BYTES)
        .unwrap_or(true)
    {
        return Err(KestrelError::invalid_input(
            "The elevated helper spec is too large.",
        ));
    }
    let mut content = String::new();
    file.take(MAX_SPEC_BYTES + 1)
        .read_to_string(&mut content)
        .map_err(|_| KestrelError::invalid_input("The elevated helper spec could not be read."))?;
    serde_json::from_str(&content)
        .map_err(|_| KestrelError::invalid_input("The elevated helper spec is not valid JSON."))
}

/// CLI entry point used by `main`: returns the process exit code.
pub fn run_helper_cli(spec_path: Option<&str>) -> i32 {
    let Some(spec_path) = spec_path else {
        return 2;
    };
    let spec = match read_verified_spec(Path::new(spec_path)) {
        Ok(spec) => spec,
        Err(_) => return 2,
    };
    // Remove the spec file so it is not left behind in the temp directory.
    let _ = fs::remove_file(spec_path);
    match run_helper_spec(&spec) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

/// Terminal result reported by the helper: `Ok(())` or `(code, message)`.
pub type HelperTerminal = Option<Result<(), (String, String)>>;

/// Parses a helper log file into progress bytes done plus a terminal result.
pub fn parse_helper_log(content: &str) -> (u64, HelperTerminal) {
    let mut bytes_done = 0u64;
    let mut terminal: Option<Result<(), (String, String)>> = None;
    for line in content.lines() {
        let Ok(parsed) = serde_json::from_str::<ElevatedLogLine>(line) else {
            continue;
        };
        match parsed {
            ElevatedLogLine::Progress {
                bytes_done: done, ..
            } => bytes_done = done,
            ElevatedLogLine::Done => terminal = Some(Ok(())),
            ElevatedLogLine::Error { code, message, .. } => terminal = Some(Err((code, message))),
        }
    }
    (bytes_done, terminal)
}

/// Builds the validated helper spec for a single elevated operation.
pub fn build_helper_spec(
    token: &str,
    op: &ElevatedOp,
    log_path: &Path,
    flags: TransferFlags,
) -> Result<ElevatedHelperSpec, KestrelError> {
    if !matches!(op.kind.as_str(), "copy" | "move" | "delete") {
        return Err(KestrelError::invalid_input(
            "Unsupported elevated operation kind.",
        ));
    }
    if op.source.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Elevated operation source is empty.",
        ));
    }
    let source = Path::new(&op.source);
    if !source.exists() && fs::symlink_metadata(source).is_err() {
        return Err(KestrelError::not_found("The item could not be found.")
            .with_location(op.source.clone()));
    }
    if op.kind != "delete" {
        let Some(dest) = &op.destination else {
            return Err(KestrelError::invalid_input(
                "Elevated copy/move requires a destination.",
            ));
        };
        if dest.trim().is_empty() {
            return Err(KestrelError::invalid_input("The destination is empty."));
        }
    }
    Ok(ElevatedHelperSpec {
        token: token.to_string(),
        kind: op.kind.clone(),
        source: op.source.clone(),
        destination: op.destination.clone(),
        log_path: log_path.to_string_lossy().to_string(),
        preserve_timestamps: flags.preserve_timestamps,
        verify_copy: flags.verify_copy,
    })
}

/// Converts a helper error tuple into a typed envelope.
pub fn helper_error(code: &str, message: &str) -> KestrelError {
    let mapped = match code {
        "ACCESS_DENIED" => ErrorCode::AccessDenied,
        "NOT_FOUND" => ErrorCode::NotFound,
        "ALREADY_EXISTS" => ErrorCode::AlreadyExists,
        "FILE_IN_USE" => ErrorCode::FileInUse,
        "DISK_FULL" => ErrorCode::DiskFull,
        "INVALID_INPUT" => ErrorCode::InvalidInput,
        "CANCELLED" => ErrorCode::Cancelled,
        _ => ErrorCode::Internal,
    };
    KestrelError::new(mapped, message.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_spec_round_trips_and_validates() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("a.txt");
        fs::write(&source, b"x").unwrap();
        let dest = temp.path().join("b.txt");
        let op = ElevatedOp {
            kind: "copy".into(),
            source: source.to_string_lossy().to_string(),
            destination: Some(dest.to_string_lossy().to_string()),
        };
        let spec = build_helper_spec(
            "token-1",
            &op,
            &temp.path().join("log.jsonl"),
            TransferFlags::default(),
        )
        .unwrap();
        let json = serde_json::to_string(&spec).unwrap();
        let back: ElevatedHelperSpec = serde_json::from_str(&json).unwrap();
        assert_eq!(back.kind, "copy");

        let missing = ElevatedOp {
            kind: "copy".into(),
            source: temp.path().join("missing").to_string_lossy().to_string(),
            destination: Some(dest.to_string_lossy().to_string()),
        };
        assert!(
            build_helper_spec("t", &missing, Path::new("log"), TransferFlags::default()).is_err()
        );
        let bad_kind = ElevatedOp {
            kind: "format-disk".into(),
            source: source.to_string_lossy().to_string(),
            destination: None,
        };
        assert!(
            build_helper_spec("t", &bad_kind, Path::new("log"), TransferFlags::default()).is_err()
        );
    }

    #[test]
    fn helper_spec_reader_rejects_symlinks_unsafe_permissions_and_oversized_files() {
        let temp = tempfile::tempdir().unwrap();
        let spec = ElevatedHelperSpec {
            token: "t".into(),
            kind: "delete".into(),
            source: temp.path().join("x").to_string_lossy().to_string(),
            destination: None,
            log_path: temp.path().join("log").to_string_lossy().to_string(),
            preserve_timestamps: false,
            verify_copy: false,
        };
        let path = temp.path().join("spec.json");
        fs::write(&path, serde_json::to_string(&spec).unwrap()).unwrap();
        assert!(read_verified_spec(&path).is_ok());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let link = temp.path().join("link.json");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert!(read_verified_spec(&link).is_err());
            let unsafe_file = temp.path().join("unsafe.json");
            fs::write(&unsafe_file, serde_json::to_string(&spec).unwrap()).unwrap();
            fs::set_permissions(&unsafe_file, fs::Permissions::from_mode(0o666)).unwrap();
            assert!(read_verified_spec(&unsafe_file).is_err());
        }
        let big = temp.path().join("big.json");
        fs::write(&big, "x".repeat((MAX_SPEC_BYTES as usize) + 16)).unwrap();
        assert!(read_verified_spec(&big).is_err());
        let bad = temp.path().join("bad.json");
        fs::write(&bad, "not json").unwrap();
        assert!(read_verified_spec(&bad).is_err());
    }

    #[test]
    fn helper_copies_moves_and_deletes_and_writes_log() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("src.txt");
        fs::write(&source, b"hello").unwrap();
        let dest = temp.path().join("dst.txt");
        let log = temp.path().join("log.jsonl");
        let spec = ElevatedHelperSpec {
            token: "t1".into(),
            kind: "copy".into(),
            source: source.to_string_lossy().to_string(),
            destination: Some(dest.to_string_lossy().to_string()),
            log_path: log.to_string_lossy().to_string(),
            preserve_timestamps: true,
            verify_copy: true,
        };
        run_helper_spec(&spec).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"hello");
        let content = fs::read_to_string(&log).unwrap();
        let (_, terminal) = parse_helper_log(&content);
        assert!(matches!(terminal, Some(Ok(()))));

        let log2 = temp.path().join("log2.jsonl");
        let moved_dest = source.to_string_lossy().to_string() + ".moved";
        let move_spec = ElevatedHelperSpec {
            token: "t2".into(),
            kind: "move".into(),
            source: dest.to_string_lossy().to_string(),
            destination: Some(moved_dest.clone()),
            log_path: log2.to_string_lossy().to_string(),
            preserve_timestamps: true,
            verify_copy: false,
        };
        run_helper_spec(&move_spec).unwrap();
        assert!(!dest.exists());
        assert_eq!(fs::read(&moved_dest).unwrap(), b"hello");
        let (_, terminal) = parse_helper_log(&fs::read_to_string(&log2).unwrap());
        assert!(matches!(terminal, Some(Ok(()))));

        // An existing destination is refused and logged as an error.
        let log_existing = temp.path().join("log-existing.jsonl");
        let overwrite_spec = ElevatedHelperSpec {
            token: "t2b".into(),
            kind: "move".into(),
            source: moved_dest.clone(),
            destination: Some(source.to_string_lossy().to_string()),
            log_path: log_existing.to_string_lossy().to_string(),
            preserve_timestamps: true,
            verify_copy: false,
        };
        let err = run_helper_spec(&overwrite_spec).unwrap_err();
        assert_eq!(err.code, ErrorCode::AlreadyExists);
        let _ = log_existing;

        let log3 = temp.path().join("log3.jsonl");
        let delete_spec = ElevatedHelperSpec {
            token: "t3".into(),
            kind: "delete".into(),
            source: moved_dest.clone(),
            destination: None,
            log_path: log3.to_string_lossy().to_string(),
            preserve_timestamps: false,
            verify_copy: false,
        };
        run_helper_spec(&delete_spec).unwrap();
        assert!(!Path::new(&moved_dest).exists());
    }
}
