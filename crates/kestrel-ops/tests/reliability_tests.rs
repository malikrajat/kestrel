//! Phase 13.03 data-safety and reliability audit tests.
//! Complements engine_tests.rs with concurrency, network-drop retry and
//! long-path coverage using the engine's FaultInjector test hook.

use kestrel_core::{ErrorCode, KestrelError};
use kestrel_ops::engine::{EngineConfig, FaultInjector, OperationEngine};
use kestrel_ops::{
    ConflictAction, ConflictResolution, ErrorAction, ErrorResolution, JobStatus, OperationJob,
    OperationKind, OperationRequest,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn wait_until(
    engine: &OperationEngine,
    job_id: &str,
    condition: impl Fn(&OperationJob) -> bool,
) -> OperationJob {
    let start = Instant::now();
    loop {
        let job = engine.get_job(job_id).expect("job exists");
        if condition(&job) || job.status.is_terminal() {
            return job;
        }
        if start.elapsed() > Duration::from_secs(20) {
            panic!("condition not met in time: {job:?}");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn wait_terminal(engine: &OperationEngine, job_id: &str) -> OperationJob {
    wait_until(engine, job_id, |job| job.status.is_terminal())
}

fn copy_req(source: &Path, destination: &Path) -> OperationRequest {
    OperationRequest {
        kind: OperationKind::Copy,
        sources: vec![source.to_string_lossy().to_string()],
        destination: Some(destination.to_string_lossy().to_string()),
        preserve_timestamps: Some(true),
        ..OperationRequest::default()
    }
}

fn walk_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(path) = stack.pop() {
        let Ok(entries) = fs::read_dir(&path) else {
            continue;
        };
        for entry in entries.flatten() {
            let child = entry.path();
            if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
                stack.push(child);
            } else {
                out.push(child);
            }
        }
    }
    out
}

#[test]
fn concurrent_copies_to_same_destination_never_leave_temp_or_torn_files() {
    struct SlowInjector;
    impl FaultInjector for SlowInjector {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            std::thread::sleep(Duration::from_millis(20));
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let payload_a = vec![b'A'; 96 * 1024];
    let payload_b = vec![b'B'; 96 * 1024];
    let source_a_dir = temp.path().join("source-a");
    let source_b_dir = temp.path().join("source-b");
    fs::create_dir_all(&source_a_dir).unwrap();
    fs::create_dir_all(&source_b_dir).unwrap();
    let source_a = source_a_dir.join("shared.bin");
    let source_b = source_b_dir.join("shared.bin");
    fs::write(&source_a, &payload_a).unwrap();
    fs::write(&source_b, &payload_b).unwrap();
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();

    let engine = OperationEngine::try_new(EngineConfig {
        fault_injector: Some(Arc::new(SlowInjector)),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job_a = engine.start_operation(copy_req(&source_a, &dest)).unwrap();
    let job_b = engine.start_operation(copy_req(&source_b, &dest)).unwrap();

    // Resolve any conflict prompt with Keep Both while both jobs run.
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let a = engine.get_job(&job_a.id).unwrap();
        let b = engine.get_job(&job_b.id).unwrap();
        for job in [&a, &b] {
            if let Some(conflict) = &job.pending_conflict {
                engine
                    .resolve_conflict(
                        &job.id,
                        ConflictResolution {
                            conflict_id: conflict.id.clone(),
                            action: ConflictAction::KeepBoth,
                            apply_to_all: false,
                        },
                    )
                    .unwrap();
            }
        }
        if a.status.is_terminal() && b.status.is_terminal() {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "concurrent copies hung: {a:?} / {b:?}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }

    let final_a = wait_terminal(&engine, &job_a.id);
    let final_b = wait_terminal(&engine, &job_b.id);
    assert!(
        matches!(
            final_a.status,
            JobStatus::Completed | JobStatus::CompletedWithErrors
        ),
        "{final_a:?}"
    );
    assert!(
        matches!(
            final_b.status,
            JobStatus::Completed | JobStatus::CompletedWithErrors
        ),
        "{final_b:?}"
    );

    let files = walk_files(&dest);
    let leftovers: Vec<_> = files
        .iter()
        .filter(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().starts_with(".kestrel-part-"))
                .unwrap_or(false)
        })
        .collect();
    assert!(leftovers.is_empty(), "temp files leaked: {leftovers:?}");

    // Whatever the race outcome, copied files must never be torn/truncated:
    // every final file equals one complete source payload.
    let contents: Vec<Vec<u8>> = files
        .iter()
        .filter(|path| path.extension().map(|ext| ext == "bin").unwrap_or(false))
        .map(|path| fs::read(path).unwrap())
        .collect();
    assert!(!contents.is_empty(), "no copied file exists");
    for content in &contents {
        assert!(
            *content == payload_a || *content == payload_b,
            "torn or corrupted destination file (len={})",
            content.len()
        );
    }
    // Both jobs must preserve their payloads (no silent last-writer-wins loss).
    assert!(contents.contains(&payload_a), "payload A missing");
    assert!(
        contents.contains(&payload_b),
        "payload B missing (silent overwrite race?)"
    );
}

#[test]
fn network_drop_error_prompts_retry_and_recovers_without_partials() {
    struct FlakyNetwork {
        calls: AtomicUsize,
    }
    impl FaultInjector for FlakyNetwork {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            if call == 1 {
                return Err(KestrelError::new(
                    ErrorCode::NetworkUnavailable,
                    "Simulated network drop",
                ));
            }
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let first = temp.path().join("first.txt");
    let second = temp.path().join("second.txt");
    fs::write(&first, b"first payload").unwrap();
    fs::write(&second, b"second payload").unwrap();
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();
    let injector = Arc::new(FlakyNetwork {
        calls: AtomicUsize::new(0),
    });
    let engine = OperationEngine::try_new(EngineConfig {
        fault_injector: Some(injector.clone()),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            sources: vec![
                first.to_string_lossy().to_string(),
                second.to_string_lossy().to_string(),
            ],
            destination: Some(dest.to_string_lossy().to_string()),
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_until(&engine, &job.id, |job| job.pending_error.is_some());
    let prompt = waiting.pending_error.expect("network error prompt");
    assert_eq!(prompt.error.code, "NETWORK_UNAVAILABLE");
    assert!(prompt.error.retryable);
    engine
        .resolve_error(
            &job.id,
            ErrorResolution {
                error_id: prompt.id,
                action: ErrorAction::Retry,
            },
        )
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert!(
        matches!(
            done.status,
            JobStatus::Completed | JobStatus::CompletedWithErrors
        ),
        "{done:?}"
    );
    assert_eq!(fs::read(dest.join("first.txt")).unwrap(), b"first payload");
    assert_eq!(
        fs::read(dest.join("second.txt")).unwrap(),
        b"second payload"
    );
    let leftovers: Vec<_> = walk_files(&dest)
        .into_iter()
        .filter(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().starts_with(".kestrel-part-"))
                .unwrap_or(false)
        })
        .collect();
    assert!(leftovers.is_empty(), "temp files leaked: {leftovers:?}");
}

#[test]
fn copies_paths_longer_than_260_characters() {
    let temp = tempfile::tempdir().unwrap();
    let mut deep = temp.path().join("long-tree");
    for index in 0..8 {
        deep = deep.join(format!(
            "segment-{index:02}-0123456789abcdef0123456789abcdef"
        ));
    }
    assert!(
        deep.as_os_str().len() > 260,
        "fixture path must exceed 260 chars"
    );
    #[cfg(windows)]
    let create_target = {
        let raw = deep.as_os_str().to_string_lossy();
        let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
        PathBuf::from(format!(r"\\?\{stripped}"))
    };
    #[cfg(not(windows))]
    let create_target = deep.clone();
    fs::create_dir_all(&create_target).unwrap();
    fs::write(create_target.join("deep.txt"), b"long path payload").unwrap();

    let source_root = temp.path().join("long-tree");
    let dest = temp.path().join("dest-long");
    fs::create_dir_all(&dest).unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(copy_req(&source_root, &dest))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");

    let mut copied = dest.join("long-tree");
    for index in 0..8 {
        copied = copied.join(format!(
            "segment-{index:02}-0123456789abcdef0123456789abcdef"
        ));
    }
    copied.push("deep.txt");
    #[cfg(windows)]
    let read_target = {
        let raw = copied.as_os_str().to_string_lossy();
        let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
        PathBuf::from(format!(r"\\?\{stripped}"))
    };
    #[cfg(not(windows))]
    let read_target = copied;
    assert_eq!(fs::read(read_target).unwrap(), b"long path payload");
}
