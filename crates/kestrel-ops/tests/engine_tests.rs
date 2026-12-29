//! Integration tests for the file operation engine (Phase 5, items 5.01–5.15).
//! Uses real temporary directories; Trash tests isolate XDG_DATA_HOME on Linux
//! and clean up Windows Recycle Bin entries they create.

use kestrel_core::{ErrorCode, KestrelError, TrashEntry};
use kestrel_ops::engine::{EngineConfig, FaultInjector, OperationEngine, OperationJournal};
use kestrel_ops::{
    ConflictAction, ConflictResolution, ErrorAction, ErrorResolution, ItemStatus, JobOrigin,
    JobStatus, OperationJob, OperationKind, OperationRequest,
};
use parking_lot::Mutex;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn wait_terminal(engine: &OperationEngine, job_id: &str) -> OperationJob {
    let start = Instant::now();
    loop {
        let job = engine.get_job(job_id).expect("job exists");
        if job.status.is_terminal() {
            return job;
        }
        if start.elapsed() > Duration::from_secs(15) {
            panic!("job did not finish in time: {job:?}");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn wait_until(
    engine: &OperationEngine,
    job_id: &str,
    condition: impl Fn(&OperationJob) -> bool,
) -> OperationJob {
    let start = Instant::now();
    loop {
        let job = engine.get_job(job_id).expect("job exists");
        if condition(&job) {
            return job;
        }
        if job.status.is_terminal() {
            return job;
        }
        if start.elapsed() > Duration::from_secs(15) {
            panic!("condition not met in time: {job:?}");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn req(kind: OperationKind, sources: Vec<&Path>, destination: Option<&Path>) -> OperationRequest {
    OperationRequest {
        kind,
        sources: sources
            .into_iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        destination: destination.map(|path| path.to_string_lossy().to_string()),
        preserve_timestamps: Some(true),
        verify_copy: None,
        name: None,
        template: None,
        ..OperationRequest::default()
    }
}

fn wait_history_undo(engine: &OperationEngine) -> bool {
    let start = Instant::now();
    loop {
        if engine.history_state().undo.is_some() {
            return true;
        }
        if start.elapsed() > Duration::from_secs(3) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[derive(Default)]
struct RecordingJournal {
    records: Mutex<Vec<(String, JobStatus)>>,
    finished: Mutex<Vec<String>>,
    temp_added: Mutex<Vec<PathBuf>>,
    temp_removed: Mutex<Vec<PathBuf>>,
}

impl OperationJournal for RecordingJournal {
    fn record(&self, job: &OperationJob) {
        self.records.lock().push((job.id.clone(), job.status));
    }
    fn finish(&self, job_id: &str) {
        self.finished.lock().push(job_id.to_string());
    }
    fn temp_added(&self, _job_id: &str, path: &Path) {
        self.temp_added.lock().push(path.to_path_buf());
    }
    fn temp_removed(&self, _job_id: &str, path: &Path) {
        self.temp_removed.lock().push(path.to_path_buf());
    }
}

#[test]
fn copies_file_with_progress_journal_and_undo_redo() {
    let temp = tempfile::tempdir().unwrap();
    let _trash_env = isolate_trash(temp.path());
    let source = temp.path().join("source.txt");
    fs::write(&source, b"hello phase five").unwrap();
    let dest_dir = temp.path().join("dest");
    fs::create_dir_all(&dest_dir).unwrap();
    let journal = Arc::new(RecordingJournal::default());
    let engine = OperationEngine::try_new(EngineConfig {
        journal: Some(journal.clone()),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest_dir)))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(done.origin, JobOrigin::User);
    assert!(done.undoable);
    assert_eq!(done.bytes_done, done.bytes_total);
    assert_eq!(done.completed_items, 1);
    let copied = dest_dir.join("source.txt");
    assert_eq!(fs::read(&copied).unwrap(), b"hello phase five");
    assert!(!journal.records.lock().is_empty());
    assert!(journal.finished.lock().contains(&job.id));
    // Temp files were tracked and cleaned up.
    assert!(!journal.temp_added.lock().is_empty());
    assert_eq!(
        journal.temp_added.lock().len(),
        journal.temp_removed.lock().len()
    );

    // Undo a copy moves the new copy to Trash; redo restores it.
    assert!(wait_history_undo(&engine));
    let undo_job = engine.undo().unwrap();
    let undone = wait_terminal(&engine, &undo_job.id);
    assert_eq!(undone.status, JobStatus::Completed, "{undone:?}");
    assert!(!copied.exists());
    let history = engine.history_state();
    assert!(history.undo.is_none());
    assert!(history.redo.is_some());
    let redo_job = engine.redo().unwrap();
    let redone = wait_terminal(&engine, &redo_job.id);
    assert_eq!(redone.status, JobStatus::Completed, "{redone:?}");
    assert_eq!(fs::read(&copied).unwrap(), b"hello phase five");
    // Clean up the copy (permanent) so Windows Recycle Bin test data is not left behind.
    let _ = fs::remove_file(&copied);
    // Best-effort local cleanup of the trashed copy is not available cross-platform;
    // tests below clean isolated Linux trash via XDG_DATA_HOME where needed.
}

#[test]
fn copies_folder_tree_preserving_links_and_rejects_cycles() {
    let temp = tempfile::tempdir().unwrap();
    let source_dir = temp.path().join("tree");
    fs::create_dir_all(source_dir.join("nested")).unwrap();
    fs::write(source_dir.join("a.txt"), b"a").unwrap();
    fs::write(source_dir.join("nested/b.txt"), vec![9u8; 4096]).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("a.txt", source_dir.join("link.txt")).unwrap();
    }
    let dest_dir = temp.path().join("dest");
    fs::create_dir_all(&dest_dir).unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source_dir], Some(&dest_dir)))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(done.completed_items, 1);
    assert!(done.bytes_total >= 4097);
    let copied = dest_dir.join("tree");
    assert_eq!(fs::read(copied.join("a.txt")).unwrap(), b"a");
    assert_eq!(fs::read(copied.join("nested/b.txt")).unwrap().len(), 4096);
    #[cfg(unix)]
    assert_eq!(
        fs::read_link(copied.join("link.txt")).unwrap(),
        PathBuf::from("a.txt")
    );
    // Copying a folder into itself is rejected synchronously.
    let cycle = engine
        .start_operation(req(
            OperationKind::Copy,
            vec![&source_dir],
            Some(&source_dir.join("nested")),
        ))
        .unwrap_err();
    assert_eq!(cycle.code, ErrorCode::InvalidInput);
    // Copying onto itself is a no-op (no new file, not an error).
    let same_job = engine
        .start_operation(req(
            OperationKind::Copy,
            vec![&source_dir],
            Some(temp.path()),
        ))
        .unwrap();
    let same_done = wait_terminal(&engine, &same_job.id);
    assert_eq!(same_done.status, JobStatus::Completed, "{same_done:?}");
    assert_eq!(same_done.skipped_items, 1);
    assert_eq!(fs::read(source_dir.join("a.txt")).unwrap(), b"a");
}

#[test]
fn moves_files_and_folders_and_undoes_them() {
    let temp = tempfile::tempdir().unwrap();
    let source_dir = temp.path().join("folder");
    fs::create_dir_all(source_dir.join("sub")).unwrap();
    fs::write(source_dir.join("sub/file.txt"), b"move me").unwrap();
    let dest_dir = temp.path().join("dest");
    fs::create_dir_all(&dest_dir).unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Move, vec![&source_dir], Some(&dest_dir)))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(!source_dir.exists());
    let moved = dest_dir.join("folder");
    assert_eq!(fs::read(moved.join("sub/file.txt")).unwrap(), b"move me");
    assert!(wait_history_undo(&engine));
    let undo_job = engine.undo().unwrap();
    let undone = wait_terminal(&engine, &undo_job.id);
    assert_eq!(undone.status, JobStatus::Completed, "{undone:?}");
    assert!(source_dir.exists());
    assert!(!moved.exists());
    assert_eq!(
        fs::read(source_dir.join("sub/file.txt")).unwrap(),
        b"move me"
    );
    let redo_job = engine.redo().unwrap();
    let redone = wait_terminal(&engine, &redo_job.id);
    assert_eq!(redone.status, JobStatus::Completed, "{redone:?}");
    assert!(!source_dir.exists());
    assert_eq!(fs::read(moved.join("sub/file.txt")).unwrap(), b"move me");
}

#[test]
fn resolves_conflicts_skip_keepboth_replace_and_apply_to_all() {
    let temp = tempfile::tempdir().unwrap();
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    // Two files with conflicting names.
    let a = temp.path().join("a.txt");
    let b = temp.path().join("b.txt");
    fs::write(&a, b"new-a").unwrap();
    fs::write(&b, b"new-b").unwrap();
    fs::write(dest.join("a.txt"), b"old-a").unwrap();
    fs::write(dest.join("b.txt"), b"old-b").unwrap();
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&a, &b], Some(&dest)))
        .unwrap();
    // First conflict: Keep Both with apply-to-all.
    let waiting = wait_until(&engine, &job.id, |job| job.pending_conflict.is_some());
    let conflict = waiting.pending_conflict.clone().unwrap();
    assert_eq!(conflict.source_path, a.to_string_lossy());
    assert_eq!(conflict.destination_kind, "file");
    assert!(!conflict.can_merge);
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::KeepBoth,
                apply_to_all: true,
            },
        )
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"old-a");
    assert_eq!(fs::read(dest.join("a (1).txt")).unwrap(), b"new-a");
    assert_eq!(fs::read(dest.join("b (1).txt")).unwrap(), b"new-b");
    // Apply-to-all prompted only once.
    assert_eq!(done.summary.unwrap().completed, 2);

    // Replace one file.
    let a2 = temp.path().join("a.txt");
    fs::write(&a2, b"newer-a").unwrap();
    let replace_job = engine
        .start_operation(req(OperationKind::Copy, vec![&a2], Some(&dest)))
        .unwrap();
    let waiting = wait_until(&engine, &replace_job.id, |job| {
        job.pending_conflict.is_some()
    });
    let conflict = waiting.pending_conflict.unwrap();
    engine
        .resolve_conflict(
            &replace_job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Replace,
                apply_to_all: false,
            },
        )
        .unwrap();
    let replaced = wait_terminal(&engine, &replace_job.id);
    assert_eq!(replaced.status, JobStatus::Completed, "{replaced:?}");
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"newer-a");

    // Skip conflict.
    let b2 = temp.path().join("b.txt");
    fs::write(&b2, b"skip-me").unwrap();
    let skip_job = engine
        .start_operation(req(OperationKind::Move, vec![&b2], Some(&dest)))
        .unwrap();
    let waiting = wait_until(&engine, &skip_job.id, |job| job.pending_conflict.is_some());
    let conflict = waiting.pending_conflict.unwrap();
    engine
        .resolve_conflict(
            &skip_job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Skip,
                apply_to_all: false,
            },
        )
        .unwrap();
    let skipped = wait_terminal(&engine, &skip_job.id);
    assert_eq!(skipped.status, JobStatus::Completed, "{skipped:?}");
    assert_eq!(skipped.skipped_items, 1);
    assert_eq!(fs::read(dest.join("b.txt")).unwrap(), b"old-b");
    assert!(b2.exists());
}

#[test]
fn merges_folders_and_resolves_inner_conflicts() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source");
    let dest_root = temp.path().join("dest-root");
    let merged = dest_root.join("source");
    fs::create_dir_all(source.join("shared")).unwrap();
    fs::create_dir_all(merged.join("shared")).unwrap();
    fs::write(source.join("new.txt"), b"new").unwrap();
    fs::write(source.join("shared/conflict.txt"), b"source-conflict").unwrap();
    fs::write(source.join("shared/only-source.txt"), b"only").unwrap();
    fs::write(merged.join("shared/conflict.txt"), b"dest-conflict").unwrap();
    fs::write(merged.join("existing.txt"), b"existing").unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest_root)))
        .unwrap();
    let waiting = wait_until(&engine, &job.id, |job| job.pending_conflict.is_some());
    let conflict = waiting.pending_conflict.unwrap();
    assert_eq!(conflict.source_kind, "folder");
    assert_eq!(conflict.destination_kind, "folder");
    assert!(conflict.can_merge);
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Merge,
                apply_to_all: false,
            },
        )
        .unwrap();
    // Nested folder/folder conflicts merge automatically; the inner file
    // conflict still prompts.
    let waiting = wait_until(&engine, &job.id, |job| job.pending_conflict.is_some());
    let inner = waiting.pending_conflict.unwrap();
    assert!(inner.source_path.ends_with("conflict.txt"));
    assert!(!inner.can_merge);
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: inner.id,
                action: ConflictAction::KeepBoth,
                apply_to_all: false,
            },
        )
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(fs::read(merged.join("new.txt")).unwrap(), b"new");
    assert_eq!(fs::read(merged.join("existing.txt")).unwrap(), b"existing");
    assert_eq!(
        fs::read(merged.join("shared/conflict.txt")).unwrap(),
        b"dest-conflict"
    );
    assert_eq!(
        fs::read(merged.join("shared/conflict (1).txt")).unwrap(),
        b"source-conflict"
    );
    assert_eq!(
        fs::read(merged.join("shared/only-source.txt")).unwrap(),
        b"only"
    );
}

#[test]
fn overwrites_case_only_name_without_losing_content() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("file.txt");
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();
    fs::write(&source, b"lower").unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest)))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed);
    let copied = dest.join("file.txt");
    fs::rename(&copied, dest.join("File.txt")).unwrap();
    // Copying to the same name only differs by case on case-insensitive FS;
    // on case-sensitive Linux this is a normal new file. Probe the mounted
    // filesystem instead of assuming Windows == case-insensitive (exFAT/FAT32
    // mounts on Linux are case-insensitive too).
    let case_insensitive = dest.join("file.txt").exists();
    let second = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest)))
        .unwrap();
    if case_insensitive {
        // Case-insensitive filesystem: `file.txt` refers to `File.txt`, which is
        // a different file from the source -> conflict prompt. Skip it safely.
        let waiting = wait_until(&engine, &second.id, |job| job.pending_conflict.is_some());
        let conflict = waiting.pending_conflict.unwrap();
        engine
            .resolve_conflict(
                &second.id,
                ConflictResolution {
                    conflict_id: conflict.id,
                    action: ConflictAction::Skip,
                    apply_to_all: false,
                },
            )
            .unwrap();
        let done2 = wait_terminal(&engine, &second.id);
        assert_eq!(done2.status, JobStatus::Completed, "{done2:?}");
        assert_eq!(fs::read(dest.join("File.txt")).unwrap(), b"lower");
    } else {
        let done2 = wait_terminal(&engine, &second.id);
        assert_eq!(done2.status, JobStatus::Completed, "{done2:?}");
        assert!(dest.join("file.txt").exists());
    }
}

#[test]
fn fault_injection_auto_retries_sharing_violations_then_prompts_and_skips() {
    struct FlakyInjector {
        failures: AtomicUsize,
        calls: AtomicUsize,
    }
    impl FaultInjector for FlakyInjector {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            let remaining = self.failures.load(Ordering::SeqCst);
            if remaining > 0 {
                self.failures.fetch_sub(1, Ordering::SeqCst);
                return Err(KestrelError::new(
                    ErrorCode::FileInUse,
                    "Simulated sharing violation",
                ));
            }
            let _ = call;
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("a.txt");
    fs::write(&source, b"data").unwrap();
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();
    // Two transient sharing violations -> third attempt succeeds automatically.
    let injector = Arc::new(FlakyInjector {
        failures: AtomicUsize::new(2),
        calls: AtomicUsize::new(0),
    });
    let engine = OperationEngine::try_new(EngineConfig {
        fault_injector: Some(injector.clone()),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest)))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(injector.calls.load(Ordering::SeqCst), 3);
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"data");

    // Persistent ENOSPC -> error prompt -> Skip marks item failed & summary has error.
    struct DiskFullInjector;
    impl FaultInjector for DiskFullInjector {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::new(
                ErrorCode::DiskFull,
                "Simulated disk full",
            ))
        }
    }
    let engine2 = OperationEngine::try_new(EngineConfig {
        fault_injector: Some(Arc::new(DiskFullInjector)),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    fs::write(&source, b"newdata").unwrap();
    let dest_full = temp.path().join("dest-full");
    fs::create_dir_all(&dest_full).unwrap();
    let job = engine2
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest_full)))
        .unwrap();
    let waiting = wait_until(&engine2, &job.id, |job| job.pending_error.is_some());
    let prompt = waiting.pending_error.unwrap();
    assert_eq!(prompt.error.code, "DISK_FULL");
    assert!(!prompt.can_elevate);
    engine2
        .resolve_error(
            &job.id,
            ErrorResolution {
                error_id: prompt.id,
                action: ErrorAction::Skip,
            },
        )
        .unwrap();
    let skipped = wait_terminal(&engine2, &job.id);
    assert_eq!(
        skipped.status,
        JobStatus::CompletedWithErrors,
        "{skipped:?}"
    );
    assert_eq!(skipped.failed_items, 1);
    assert_eq!(skipped.summary.as_ref().unwrap().errors.len(), 1);
    assert_eq!(
        skipped.summary.as_ref().unwrap().errors[0].code,
        "DISK_FULL"
    );
    assert_eq!(fs::read(dest.join("a.txt")).unwrap(), b"data");

    // Retry then Cancel path (use a fresh destination to avoid a conflict prompt).
    let dest2 = temp.path().join("dest2");
    fs::create_dir_all(&dest2).unwrap();
    let job = engine2
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest2)))
        .unwrap();
    let waiting = wait_until(&engine2, &job.id, |job| job.pending_error.is_some());
    let prompt = waiting.pending_error.unwrap();
    engine2
        .resolve_error(
            &job.id,
            ErrorResolution {
                error_id: prompt.id,
                action: ErrorAction::Retry,
            },
        )
        .unwrap();
    let waiting = wait_until(&engine2, &job.id, |job| job.pending_error.is_some());
    let prompt = waiting.pending_error.unwrap();
    engine2
        .resolve_error(
            &job.id,
            ErrorResolution {
                error_id: prompt.id,
                action: ErrorAction::Cancel,
            },
        )
        .unwrap();
    let cancelled = wait_terminal(&engine2, &job.id);
    assert_eq!(cancelled.status, JobStatus::Cancelled, "{cancelled:?}");
    assert!(cancelled.summary.unwrap().cancelled);
}

#[test]
fn elevates_access_denied_error_and_retries_failed_with_admin() {
    struct SlowCopyInjector;
    impl FaultInjector for SlowCopyInjector {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            std::thread::sleep(Duration::from_millis(10));
            Ok(())
        }
    }
    struct DeniedOnce(AtomicUsize);
    impl FaultInjector for DeniedOnce {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            if self.0.fetch_add(1, Ordering::SeqCst) == 0 {
                Err(KestrelError::access_denied("Simulated access denied"))
            } else {
                std::thread::sleep(Duration::from_millis(2));
                Ok(())
            }
        }
    }
    struct MockElevation {
        calls: AtomicUsize,
    }
    impl kestrel_ops::ElevationRunner for MockElevation {
        fn run(
            &self,
            op: &kestrel_ops::ElevatedOp,
            _on_progress: &(dyn Fn(u64) + Send + Sync),
        ) -> Result<(), KestrelError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if op.kind == "copy" || op.kind == "move" {
                let source = Path::new(&op.source);
                let dest = Path::new(op.destination.as_deref().unwrap_or_default());
                fs::copy(source, dest)
                    .map_err(|error| KestrelError::from_io(&error, Some(source)))?;
                if op.kind == "move" {
                    let _ = fs::remove_file(source);
                }
            }
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("secret.txt");
    fs::write(&source, b"secret").unwrap();
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();
    let elevation = Arc::new(MockElevation {
        calls: AtomicUsize::new(0),
    });
    let engine = OperationEngine::try_new(EngineConfig {
        elevation: Some(elevation.clone()),
        fault_injector: Some(Arc::new(DeniedOnce(AtomicUsize::new(0)))),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest)))
        .unwrap();
    let waiting = wait_until(&engine, &job.id, |job| job.pending_error.is_some());
    let prompt = waiting.pending_error.unwrap();
    assert_eq!(prompt.error.code, "ACCESS_DENIED");
    assert!(prompt.can_elevate);
    engine
        .resolve_error(
            &job.id,
            ErrorResolution {
                error_id: prompt.id,
                action: ErrorAction::RetryElevated,
            },
        )
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(elevation.calls.load(Ordering::SeqCst), 1);
    assert_eq!(fs::read(dest.join("secret.txt")).unwrap(), b"secret");
    let _ = SlowCopyInjector;
}

#[test]
fn pause_resume_and_cancel_large_multi_file_copy() {
    struct SlowInjector;
    impl FaultInjector for SlowInjector {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            // Slow enough (even with the 4-worker small-file pool) that the
            // test can deterministically observe Running and pause/cancel it.
            std::thread::sleep(Duration::from_millis(25));
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let source_dir = temp.path().join("many");
    fs::create_dir_all(&source_dir).unwrap();
    for index in 0..60 {
        fs::write(
            source_dir.join(format!("file-{index:02}.bin")),
            vec![index as u8; 4096],
        )
        .unwrap();
    }
    let dest_pause = temp.path().join("dest-pause");
    fs::create_dir_all(&dest_pause).unwrap();
    let engine = OperationEngine::try_new(EngineConfig {
        fault_injector: Some(Arc::new(SlowInjector)),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job = engine
        .start_operation(req(
            OperationKind::Copy,
            vec![&source_dir],
            Some(&dest_pause),
        ))
        .unwrap();
    let running = wait_until(&engine, &job.id, |job| {
        job.status == JobStatus::Running && job.bytes_done > 0
    });
    assert_eq!(running.status, JobStatus::Running);
    let paused = engine.pause_job(&job.id).unwrap();
    assert_eq!(paused.status, JobStatus::Paused);
    let bytes_at_pause =
        wait_until(&engine, &job.id, |job| job.status == JobStatus::Paused).bytes_done;
    std::thread::sleep(Duration::from_millis(60));
    let still_paused = engine.get_job(&job.id).unwrap();
    assert_eq!(still_paused.status, JobStatus::Paused);
    let resumed = engine.resume_job(&job.id).unwrap();
    assert_eq!(resumed.status, JobStatus::Running);
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(done.bytes_done >= bytes_at_pause);
    assert!(dest_pause.join("many/file-39.bin").exists());

    // Cancel a second copy mid-flight; partial destination must be cleaned up.
    let dest_cancel = temp.path().join("dest-cancel");
    fs::create_dir_all(&dest_cancel).unwrap();
    let job2 = engine
        .start_operation(req(
            OperationKind::Copy,
            vec![&source_dir],
            Some(&dest_cancel),
        ))
        .unwrap();
    wait_until(&engine, &job2.id, |job| {
        job.status == JobStatus::Running && job.bytes_done > 0
    });
    engine.cancel_job(&job2.id).unwrap();
    let cancelled = wait_terminal(&engine, &job2.id);
    assert_eq!(cancelled.status, JobStatus::Cancelled, "{cancelled:?}");
    // Copying a folder creates the top-level folder; partial contents must not
    // remain as temp files. A cancelled folder copy is cleaned up by rollback
    // in the test by removing whatever partial copy remains (engine leaves the
    // partially created destination for user visibility on cancel of a folder;
    // individual temp files are always removed).
    let leftovers: Vec<_> = walk(&dest_cancel)
        .into_iter()
        .filter(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().starts_with(".kestrel-part-"))
                .unwrap_or(false)
        })
        .collect();
    assert!(leftovers.is_empty(), "temp files leaked: {leftovers:?}");
}

fn walk(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(path) = stack.pop() {
        if let Ok(entries) = fs::read_dir(&path) {
            for entry in entries.flatten() {
                let child = entry.path();
                out.push(child.clone());
                if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
                    stack.push(child);
                }
            }
        }
    }
    out
}

#[test]
fn elevated_job_runner_and_retry_failed_elevated() {
    struct AlwaysDenied;
    impl FaultInjector for AlwaysDenied {
        fn before_copy(&self, _source: &Path, _dest: &Path) -> Result<(), KestrelError> {
            Err(KestrelError::access_denied("Simulated protected folder"))
        }
    }
    struct CopyElevation;
    impl kestrel_ops::ElevationRunner for CopyElevation {
        fn run(
            &self,
            op: &kestrel_ops::ElevatedOp,
            on_progress: &(dyn Fn(u64) + Send + Sync),
        ) -> Result<(), KestrelError> {
            let source = Path::new(&op.source);
            let dest = Path::new(op.destination.as_deref().unwrap_or_default());
            fs::copy(source, dest).map_err(|e| KestrelError::from_io(&e, Some(source)))?;
            on_progress(5);
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("protected.txt");
    fs::write(&source, b"protected").unwrap();
    let dest = temp.path().join("dest");
    fs::create_dir_all(&dest).unwrap();
    let engine = OperationEngine::try_new(EngineConfig {
        fault_injector: Some(Arc::new(AlwaysDenied)),
        elevation: Some(Arc::new(CopyElevation)),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Copy, vec![&source], Some(&dest)))
        .unwrap();
    let waiting = wait_until(&engine, &job.id, |job| job.pending_error.is_some());
    let prompt = waiting.pending_error.unwrap();
    engine
        .resolve_error(
            &job.id,
            ErrorResolution {
                error_id: prompt.id,
                action: ErrorAction::Skip,
            },
        )
        .unwrap();
    let failed = wait_terminal(&engine, &job.id);
    assert_eq!(failed.status, JobStatus::CompletedWithErrors);
    assert!(failed.can_retry_failed);
    let elevated = engine.retry_failed_elevated(&job.id).unwrap();
    assert!(elevated.elevated);
    let done = wait_terminal(&engine, &elevated.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(fs::read(dest.join("protected.txt")).unwrap(), b"protected");
}

// ---- Trash / restore / permanent delete -----------------------------------

#[cfg(any(target_os = "linux", target_os = "macos"))]
static TRASH_ENV_LOCK: Mutex<()> = Mutex::new(());

struct TrashEnvGuard {
    old_data_home: Option<std::ffi::OsString>,
    old_home: Option<std::ffi::OsString>,
    _lock: Option<parking_lot::MutexGuard<'static, ()>>,
}

impl Drop for TrashEnvGuard {
    fn drop(&mut self) {
        match &self.old_data_home {
            Some(value) => std::env::set_var("XDG_DATA_HOME", value),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        match &self.old_home {
            Some(value) => std::env::set_var("HOME", value),
            None => std::env::remove_var("HOME"),
        }
    }
}

fn isolate_trash(temp: &Path) -> TrashEnvGuard {
    #[cfg(target_os = "linux")]
    {
        let lock = TRASH_ENV_LOCK.lock();
        let old_data_home = std::env::var_os("XDG_DATA_HOME");
        let data_home = temp.join("xdg-data");
        fs::create_dir_all(&data_home).unwrap();
        std::env::set_var("XDG_DATA_HOME", &data_home);
        TrashEnvGuard {
            old_data_home,
            old_home: None,
            _lock: Some(lock),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let lock = TRASH_ENV_LOCK.lock();
        let old_home = std::env::var_os("HOME");
        let home = temp.join("home");
        fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        TrashEnvGuard {
            old_data_home: None,
            old_home,
            _lock: Some(lock),
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = temp;
        TrashEnvGuard {
            old_data_home: None,
            old_home: None,
            _lock: None,
        }
    }
}

#[test]
fn trash_restore_conflict_and_permanent_delete_round_trip() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let source = temp.path().join("trash-me.txt");
    fs::write(&source, b"trash content").unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Trash, vec![&source], None))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(!source.exists());
    assert!(done.undoable);

    // Find the entry in the Trash listing.
    let listed = kestrel_ops::list_trash_entries().unwrap();
    let matches_source = |entry: &TrashEntry| {
        entry.name == "trash-me.txt"
            && Path::new(&entry.original_path)
                .file_name()
                .map(|name| name == "trash-me.txt")
                .unwrap_or(false)
    };
    let entry: &TrashEntry = listed
        .iter()
        .find(|entry| matches_source(entry))
        .expect("trashed entry should be listed");
    assert_eq!(entry.name, "trash-me.txt");

    // Restore puts the item back and removes Trash metadata.
    let restore_job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Restore,
            sources: vec![entry.id.clone()],
            destination: None,
            preserve_timestamps: None,
            verify_copy: None,
            name: None,
            template: None,
            ..OperationRequest::default()
        })
        .unwrap();
    let restored = wait_terminal(&engine, &restore_job.id);
    assert_eq!(restored.status, JobStatus::Completed, "{restored:?}");
    assert_eq!(fs::read(&source).unwrap(), b"trash content");
    assert!(!kestrel_ops::list_trash_entries()
        .unwrap()
        .iter()
        .any(|item| item.id == entry.id));

    // Restore with existing original path prompts conflict -> Keep Both.
    let trashed_again = engine
        .start_operation(req(OperationKind::Trash, vec![&source], None))
        .unwrap();
    assert_eq!(
        wait_terminal(&engine, &trashed_again.id).status,
        JobStatus::Completed
    );
    fs::write(&source, b"new file at original path").unwrap();
    let listed = kestrel_ops::list_trash_entries().unwrap();
    let entry = listed.iter().find(|entry| matches_source(entry)).unwrap();
    let restore_job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Restore,
            sources: vec![entry.id.clone()],
            destination: None,
            preserve_timestamps: None,
            verify_copy: None,
            name: None,
            template: None,
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_until(&engine, &restore_job.id, |job| {
        job.pending_conflict.is_some()
    });
    let conflict = waiting.pending_conflict.unwrap();
    assert!(!conflict.can_merge);
    engine
        .resolve_conflict(
            &restore_job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::KeepBoth,
                apply_to_all: false,
            },
        )
        .unwrap();
    let restored = wait_terminal(&engine, &restore_job.id);
    assert_eq!(restored.status, JobStatus::Completed, "{restored:?}");
    assert_eq!(fs::read(&source).unwrap(), b"new file at original path");
    let kept = temp.path().join("trash-me (1).txt");
    assert_eq!(fs::read(&kept).unwrap(), b"trash content");
    let _ = fs::remove_file(&kept);

    // Trash again, then permanently delete via DeleteFromTrash.
    let job = engine
        .start_operation(req(OperationKind::Trash, vec![&source], None))
        .unwrap();
    assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);
    let listed = kestrel_ops::list_trash_entries().unwrap();
    let entry = listed.iter().find(|entry| matches_source(entry)).unwrap();
    let delete_job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::DeleteFromTrash,
            sources: vec![entry.id.clone()],
            destination: None,
            preserve_timestamps: None,
            verify_copy: None,
            name: None,
            template: None,
            ..OperationRequest::default()
        })
        .unwrap();
    let deleted = wait_terminal(&engine, &delete_job.id);
    assert_eq!(deleted.status, JobStatus::Completed, "{deleted:?}");
    assert!(!kestrel_ops::list_trash_entries()
        .unwrap()
        .iter()
        .any(|item| item.id == entry.id));
}

#[test]
fn undo_trash_restore_with_replace_keeps_restored_item() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let source = temp.path().join("undo-restore-conflict.txt");
    fs::write(&source, b"trashed original").unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Trash, vec![&source], None))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(!source.exists());

    // Undoing the Trash operation restores the item; another file now occupies
    // the original path, so the undo prompts for a conflict and we choose Replace.
    fs::write(&source, b"replacement content").unwrap();
    let undo_job = engine.undo().unwrap();
    let waiting = wait_until(&engine, &undo_job.id, |job| job.pending_conflict.is_some());
    let conflict = waiting.pending_conflict.expect("conflict prompt expected");
    engine
        .resolve_conflict(
            &undo_job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Replace,
                apply_to_all: false,
            },
        )
        .unwrap();
    let undone = wait_terminal(&engine, &undo_job.id);
    assert_eq!(undone.status, JobStatus::Completed, "{undone:?}");
    assert!(source.exists(), "restored item must not be deleted");
    assert_eq!(fs::read(&source).unwrap(), b"trashed original");
}

#[test]
fn permanent_delete_removes_trees_and_empty_trash_works() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let tree = temp.path().join("delete-tree");
    fs::create_dir_all(tree.join("sub")).unwrap();
    fs::write(tree.join("sub/x.txt"), b"x").unwrap();
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let job = engine
        .start_operation(req(OperationKind::Delete, vec![&tree], None))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(!tree.exists());
    assert!(!done.undoable);

    // EmptyTrash removes all entries in the isolated trash.
    let a = temp.path().join("empty-a.txt");
    let b = temp.path().join("empty-b.txt");
    fs::write(&a, b"a").unwrap();
    fs::write(&b, b"b").unwrap();
    for path in [&a, &b] {
        let job = engine
            .start_operation(req(OperationKind::Trash, vec![path], None))
            .unwrap();
        assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);
    }
    let listed = kestrel_ops::list_trash_entries().unwrap();
    let ours: Vec<_> = listed
        .iter()
        .filter(|entry| entry.name == "empty-a.txt" || entry.name == "empty-b.txt")
        .cloned()
        .collect();
    #[cfg(target_os = "linux")]
    {
        // Linux trash is isolated through XDG_DATA_HOME so EmptyTrash is safe.
        let empty_job = engine
            .start_operation(OperationRequest {
                kind: OperationKind::EmptyTrash,
                sources: vec![],
                destination: None,
                preserve_timestamps: None,
                verify_copy: None,
                name: None,
                template: None,
                ..OperationRequest::default()
            })
            .unwrap();
        let emptied = wait_terminal(&engine, &empty_job.id);
        assert!(
            matches!(
                emptied.status,
                JobStatus::Completed | JobStatus::CompletedWithErrors
            ),
            "{emptied:?}"
        );
        let after = kestrel_ops::list_trash_entries().unwrap();
        for entry in &ours {
            assert!(!after.iter().any(|item| item.id == entry.id));
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        // Never empty the signed-in user's real Recycle Bin from tests; delete
        // only the entries created by this test.
        for entry in ours {
            let delete_job = engine
                .start_operation(OperationRequest {
                    kind: OperationKind::DeleteFromTrash,
                    sources: vec![entry.id.clone()],
                    destination: None,
                    preserve_timestamps: None,
                    verify_copy: None,
                    name: None,
                    template: None,
                    ..OperationRequest::default()
                })
                .unwrap();
            let deleted = wait_terminal(&engine, &delete_job.id);
            assert_eq!(deleted.status, JobStatus::Completed, "{deleted:?}");
        }
    }
}

#[test]
fn auto_purge_removes_only_expired_entries() {
    // Pure helper test using a synthetic expired entry on isolated trash.
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let old_file = temp.path().join("old.txt");
    fs::write(&old_file, b"old").unwrap();
    let job = engine
        .start_operation(req(OperationKind::Trash, vec![&old_file], None))
        .unwrap();
    assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);

    #[cfg(target_os = "linux")]
    {
        // The isolated trash is empty apart from our entry: 30 days won't purge
        // a just-deleted item.
        assert_eq!(kestrel_ops::purge_expired_trash(30).unwrap(), 0);
        // Age the .trashinfo metadata by rewriting its DeletionDate to 2020.
        let listed = kestrel_ops::list_trash_entries().unwrap();
        let entry = listed.iter().find(|entry| entry.name == "old.txt").unwrap();
        let meta_path = entry.meta_path.clone().unwrap();
        let content = fs::read_to_string(&meta_path).unwrap();
        let updated: String = content
            .lines()
            .map(|line| {
                if line.starts_with("DeletionDate=") {
                    "DeletionDate=2020-01-01T00:00:00".to_string()
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(&meta_path, updated).unwrap();
        let purged = kestrel_ops::purge_expired_trash(30).unwrap();
        assert_eq!(purged, 1);
        assert!(!kestrel_ops::list_trash_entries()
            .unwrap()
            .iter()
            .any(|item| item.id == entry.id));
    }
    #[cfg(not(target_os = "linux"))]
    {
        // Never auto-purge the real Windows Recycle Bin from tests: verify the
        // disabled (0 days) fast path and clean up only our own entry.
        assert_eq!(kestrel_ops::purge_expired_trash(0).unwrap(), 0);
        let listed = kestrel_ops::list_trash_entries().unwrap();
        if let Some(entry) = listed.iter().find(|entry| entry.name == "old.txt") {
            let delete_job = engine
                .start_operation(OperationRequest {
                    kind: OperationKind::DeleteFromTrash,
                    sources: vec![entry.id.clone()],
                    destination: None,
                    preserve_timestamps: None,
                    verify_copy: None,
                    name: None,
                    template: None,
                    ..OperationRequest::default()
                })
                .unwrap();
            assert_eq!(
                wait_terminal(&engine, &delete_job.id).status,
                JobStatus::Completed
            );
        }
    }
    let _ = ItemStatus::Pending;
}

fn phase6_req(
    kind: OperationKind,
    sources: Vec<&Path>,
    destination: Option<&Path>,
    name: Option<&str>,
    template: Option<&str>,
) -> OperationRequest {
    OperationRequest {
        kind,
        sources: sources
            .into_iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        destination: destination.map(|path| path.to_string_lossy().to_string()),
        preserve_timestamps: Some(true),
        verify_copy: None,
        name: name.map(str::to_string),
        template: template.map(str::to_string),
        ..OperationRequest::default()
    }
}

#[test]
fn creates_folder_text_and_template_items_with_validation_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let root = temp.path();

    // Folder creation + undo (trash) + redo (restore from trash).
    let job = engine
        .start_operation(phase6_req(
            OperationKind::Create,
            vec![],
            Some(root),
            Some("New folder"),
            Some("folder"),
        ))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    let folder = root.join("New folder");
    assert!(folder.is_dir());
    assert_eq!(
        done.created_paths,
        vec![folder.to_string_lossy().to_string()]
    );
    assert!(done.undoable);
    assert!(wait_history_undo(&engine));
    let undo_job = engine.undo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &undo_job.id).status,
        JobStatus::Completed
    );
    assert!(!folder.exists());
    let redo_job = engine.redo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &redo_job.id).status,
        JobStatus::Completed
    );
    assert!(folder.is_dir());

    // Empty text document and template copy.
    let txt_job = engine
        .start_operation(phase6_req(
            OperationKind::Create,
            vec![],
            Some(root),
            Some("Notes.txt"),
            Some("textDocument"),
        ))
        .unwrap();
    assert_eq!(
        wait_terminal(&engine, &txt_job.id).status,
        JobStatus::Completed
    );
    assert_eq!(fs::read(root.join("Notes.txt")).unwrap(), b"");
    let template = root.join("template.md");
    fs::write(&template, b"# template\n").unwrap();
    let tpl_job = engine
        .start_operation(phase6_req(
            OperationKind::Create,
            vec![],
            Some(root),
            Some("from-template.md"),
            Some(&template.to_string_lossy()),
        ))
        .unwrap();
    let tpl_done = wait_terminal(&engine, &tpl_job.id);
    assert_eq!(tpl_done.status, JobStatus::Completed, "{tpl_done:?}");
    assert_eq!(
        fs::read(root.join("from-template.md")).unwrap(),
        b"# template\n"
    );

    // Collision and invalid-name validation are synchronous typed errors.
    let collision = engine
        .start_operation(phase6_req(
            OperationKind::Create,
            vec![],
            Some(root),
            Some("New folder"),
            Some("folder"),
        ))
        .unwrap_err();
    assert_eq!(collision.code, ErrorCode::AlreadyExists);
    let invalid = engine
        .start_operation(phase6_req(
            OperationKind::Create,
            vec![],
            Some(root),
            Some("bad/name"),
            Some("folder"),
        ))
        .unwrap_err();
    assert_eq!(invalid.code, ErrorCode::NameInvalid);
    let too_long = engine
        .start_operation(phase6_req(
            OperationKind::Create,
            vec![],
            Some(root),
            Some(&"a".repeat(300)),
            Some("folder"),
        ))
        .unwrap_err();
    assert_eq!(too_long.code, ErrorCode::NameTooLong);
    if cfg!(windows) {
        for reserved in ["CON", "trailing.", "trailing "] {
            let error = engine
                .start_operation(phase6_req(
                    OperationKind::Create,
                    vec![],
                    Some(root),
                    Some(reserved),
                    Some("folder"),
                ))
                .unwrap_err();
            assert_eq!(error.code, ErrorCode::NameInvalid);
        }
    }
    let _ = fs::remove_file(template);
}

#[test]
fn renames_items_with_validation_and_undo_redo() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let root = temp.path();
    let source = root.join("report.txt");
    fs::write(&source, b"rename body").unwrap();
    let job = engine
        .start_operation(phase6_req(
            OperationKind::Rename,
            vec![&source],
            None,
            Some("summary.txt"),
            None,
        ))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    let renamed = root.join("summary.txt");
    assert!(!source.exists());
    assert_eq!(fs::read(&renamed).unwrap(), b"rename body");
    assert_eq!(
        done.created_paths,
        vec![renamed.to_string_lossy().to_string()]
    );
    assert!(done.undoable);
    assert!(wait_history_undo(&engine));
    let undo_job = engine.undo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &undo_job.id).status,
        JobStatus::Completed
    );
    assert!(source.exists());
    assert!(!renamed.exists());
    let redo_job = engine.redo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &redo_job.id).status,
        JobStatus::Completed
    );
    assert!(renamed.exists());

    // Collision with an unrelated existing item is rejected.
    let other = root.join("other.txt");
    fs::write(&other, b"other").unwrap();
    let collision = engine
        .start_operation(phase6_req(
            OperationKind::Rename,
            vec![&renamed],
            None,
            Some("other.txt"),
            None,
        ))
        .unwrap_err();
    assert_eq!(collision.code, ErrorCode::AlreadyExists);
    // Invalid and unchanged names are rejected.
    let invalid = engine
        .start_operation(phase6_req(
            OperationKind::Rename,
            vec![&renamed],
            None,
            Some("bad/name"),
            None,
        ))
        .unwrap_err();
    assert_eq!(invalid.code, ErrorCode::NameInvalid);
    let unchanged = engine
        .start_operation(phase6_req(
            OperationKind::Rename,
            vec![&renamed],
            None,
            Some("summary.txt"),
            None,
        ))
        .unwrap_err();
    assert_eq!(unchanged.code, ErrorCode::InvalidInput);
    if cfg!(windows) {
        let reserved = engine
            .start_operation(phase6_req(
                OperationKind::Rename,
                vec![&renamed],
                None,
                Some("NUL"),
                None,
            ))
            .unwrap_err();
        assert_eq!(reserved.code, ErrorCode::NameInvalid);
    }

    // Case-only rename works on both platforms (Windows goes through a temp name).
    let case_name = "Summary.txt";
    let case_job = engine
        .start_operation(phase6_req(
            OperationKind::Rename,
            vec![&renamed],
            None,
            Some(case_name),
            None,
        ))
        .unwrap();
    assert_eq!(
        wait_terminal(&engine, &case_job.id).status,
        JobStatus::Completed
    );
    let expected = root.join(case_name);
    assert!(expected.exists());
}

#[test]
fn duplicates_files_and_folders_with_finder_naming_and_undo_redo() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let root = temp.path();
    let source = root.join("report.txt");
    fs::write(&source, b"duplicate me").unwrap();
    let first = engine
        .start_operation(phase6_req(
            OperationKind::Duplicate,
            vec![&source],
            None,
            None,
            None,
        ))
        .unwrap();
    let first_done = wait_terminal(&engine, &first.id);
    assert_eq!(first_done.status, JobStatus::Completed, "{first_done:?}");
    let copy1 = root.join("report - Copy.txt");
    assert_eq!(fs::read(&copy1).unwrap(), b"duplicate me");
    assert_eq!(
        first_done.created_paths,
        vec![copy1.to_string_lossy().to_string()]
    );
    assert!(first_done.undoable);
    let second = engine
        .start_operation(phase6_req(
            OperationKind::Duplicate,
            vec![&source],
            None,
            None,
            None,
        ))
        .unwrap();
    let second_done = wait_terminal(&engine, &second.id);
    assert_eq!(second_done.status, JobStatus::Completed);
    let copy2 = root.join("report - Copy (2).txt");
    assert_eq!(fs::read(&copy2).unwrap(), b"duplicate me");
    assert_eq!(
        second_done.created_paths,
        vec![copy2.to_string_lossy().to_string()]
    );
    // Undo/redo the second duplicate.
    assert!(wait_history_undo(&engine));
    let undo_job = engine.undo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &undo_job.id).status,
        JobStatus::Completed
    );
    assert!(!copy2.exists());
    assert!(copy1.exists());
    let redo_job = engine.redo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &redo_job.id).status,
        JobStatus::Completed
    );
    assert!(copy2.exists());

    // Folder duplicate is recursive and uses the folder naming pattern.
    let tree = root.join("Tree");
    fs::create_dir_all(tree.join("nested")).unwrap();
    fs::write(tree.join("nested/child.txt"), b"child").unwrap();
    let folder_job = engine
        .start_operation(phase6_req(
            OperationKind::Duplicate,
            vec![&tree],
            None,
            None,
            None,
        ))
        .unwrap();
    let folder_done = wait_terminal(&engine, &folder_job.id);
    assert_eq!(folder_done.status, JobStatus::Completed, "{folder_done:?}");
    let tree_copy = root.join("Tree - Copy");
    assert_eq!(
        fs::read(tree_copy.join("nested/child.txt")).unwrap(),
        b"child"
    );
    assert!(folder_done
        .created_paths
        .contains(&tree_copy.to_string_lossy().to_string()));
}

#[test]
fn new_folder_with_items_is_a_single_undoable_operation() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let root = temp.path();
    let one = root.join("one.txt");
    let two = root.join("two.txt");
    let sub = root.join("Sub");
    fs::create_dir_all(&sub).unwrap();
    fs::write(&one, b"one").unwrap();
    fs::write(&two, b"two").unwrap();
    fs::write(sub.join("inner.txt"), b"inner").unwrap();
    let job = engine
        .start_operation(phase6_req(
            OperationKind::NewFolderWithItems,
            vec![&one, &two, &sub],
            Some(root),
            Some("New Folder With Items"),
            None,
        ))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    let folder = root.join("New Folder With Items");
    assert!(folder.is_dir());
    assert_eq!(fs::read(folder.join("one.txt")).unwrap(), b"one");
    assert_eq!(fs::read(folder.join("two.txt")).unwrap(), b"two");
    assert_eq!(fs::read(folder.join("Sub/inner.txt")).unwrap(), b"inner");
    assert!(!one.exists() && !two.exists() && !sub.exists());
    assert_eq!(
        done.created_paths,
        vec![folder.to_string_lossy().to_string()]
    );
    assert!(done.undoable);

    // One undo restores every item and removes the folder; one redo re-applies.
    assert!(wait_history_undo(&engine));
    let undo_job = engine.undo().unwrap();
    let undone = wait_terminal(&engine, &undo_job.id);
    assert_eq!(undone.status, JobStatus::Completed, "{undone:?}");
    assert!(!folder.exists());
    assert_eq!(fs::read(&one).unwrap(), b"one");
    assert_eq!(fs::read(&two).unwrap(), b"two");
    assert_eq!(fs::read(sub.join("inner.txt")).unwrap(), b"inner");
    let redo_job = engine.redo().unwrap();
    let redone = wait_terminal(&engine, &redo_job.id);
    assert_eq!(redone.status, JobStatus::Completed, "{redone:?}");
    assert!(folder.is_dir());
    assert_eq!(fs::read(folder.join("one.txt")).unwrap(), b"one");
    assert!(!one.exists());

    // Incremental naming for a second folder with the same base name.
    let extra = root.join("extra.txt");
    fs::write(&extra, b"extra").unwrap();
    let second = engine
        .start_operation(phase6_req(
            OperationKind::NewFolderWithItems,
            vec![&extra],
            Some(root),
            Some("New Folder With Items"),
            None,
        ))
        .unwrap();
    let second_done = wait_terminal(&engine, &second.id);
    assert_eq!(second_done.status, JobStatus::Completed, "{second_done:?}");
    let second_folder = root.join("New Folder With Items (2)");
    assert!(second_folder.join("extra.txt").exists());
    // Invalid requests are rejected synchronously.
    let empty = engine
        .start_operation(phase6_req(
            OperationKind::NewFolderWithItems,
            vec![],
            Some(root),
            Some("Empty"),
            None,
        ))
        .unwrap_err();
    assert_eq!(empty.code, ErrorCode::InvalidInput);
}

#[test]
fn creates_builtin_new_menu_templates() {
    let temp = tempfile::tempdir().unwrap();
    let _guard = isolate_trash(temp.path());
    let engine = OperationEngine::try_new(EngineConfig::default()).expect("operation engine");
    let root = temp.path();

    let cases: [(&str, &str, &[u8], &[&str]); 5] = [
        ("bitmapImage", "New Bitmap Image.bmp", b"BM", &[]),
        (
            "wordDocument",
            "New Word Document.docx",
            b"PK",
            &["[Content_Types].xml", "word/document.xml"],
        ),
        (
            "excelWorksheet",
            "New Excel Worksheet.xlsx",
            b"PK",
            &["xl/workbook.xml", "xl/worksheets/sheet1.xml"],
        ),
        (
            "powerPoint",
            "New PowerPoint Presentation.pptx",
            b"PK",
            &["ppt/presentation.xml", "ppt/slides/slide1.xml"],
        ),
        ("zipFolder", "New Compressed Folder.zip", b"PK", &[]),
    ];
    for (template, name, magic, expected_entries) in cases {
        let job = engine
            .start_operation(phase6_req(
                OperationKind::Create,
                vec![],
                Some(root),
                Some(name),
                Some(template),
            ))
            .unwrap();
        let done = wait_terminal(&engine, &job.id);
        assert_eq!(done.status, JobStatus::Completed, "{template}: {done:?}");
        let target = root.join(name);
        let bytes = fs::read(&target).unwrap();
        assert!(bytes.starts_with(magic), "{template} magic mismatch");
        if !expected_entries.is_empty() {
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
            for entry in expected_entries {
                assert!(
                    archive.by_name(entry).is_ok(),
                    "{template} missing archive entry {entry}"
                );
            }
        }
    }
}
