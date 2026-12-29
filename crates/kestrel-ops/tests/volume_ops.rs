//! Phase 15: volume copy-out/copy-in/move-in/create/rename/delete through the
//! operation engine using the checked-in FAT16 fixture image.

use flate2::read::GzDecoder;
use kestrel_core::{LocationRef, ProviderKind};
use kestrel_ops::{
    ConflictAction, ConflictResolution, EngineConfig, JobStatus, OperationEngine, OperationJob,
    OperationKind, OperationRequest,
};
use kestrel_volume::{scan_image, VolumeManager, VolumeOpenOutcome};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn fixture_bytes(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../kestrel-volume/tests/fixtures")
        .join(name);
    let file = std::fs::File::open(&path)
        .unwrap_or_else(|error| panic!("missing fixture {}: {error}", path.display()));
    let mut decoder = GzDecoder::new(file);
    let mut bytes = Vec::new();
    decoder.read_to_end(&mut bytes).unwrap();
    bytes
}

fn host() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

fn setup() -> (tempfile::TempDir, PathBuf, Arc<VolumeManager>, String) {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("fat16.img");
    std::fs::write(&image, fixture_bytes("fat16.img.gz")).unwrap();
    let manager = Arc::new(VolumeManager::new(host()));
    let scan = scan_image(&image, host()).unwrap();
    let volume = &scan.volumes[0];
    let stable_id = volume.stable_id.clone();
    let index = volume.index;
    manager.register_image_scan(&scan);
    let opened = match manager.open(&stable_id, None, None).unwrap() {
        VolumeOpenOutcome::Opened(opened) => opened,
        VolumeOpenOutcome::Choose { .. } => panic!("unexpected APFS choose"),
    };
    assert!(!opened.write_enabled);
    let root = format!("{stable_id}/{index}/");
    (dir, image, manager, root)
}

fn wait_terminal(engine: &OperationEngine, job_id: &str) -> OperationJob {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let job = engine.get_job(job_id).unwrap();
        if job.status.is_terminal() {
            return job;
        }
        assert!(Instant::now() < deadline, "job timed out: {job:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn wait_conflict(engine: &OperationEngine, job_id: &str) -> OperationJob {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let job = engine.get_job(job_id).unwrap();
        if job.status == JobStatus::WaitingConflict || job.status.is_terminal() {
            return job;
        }
        assert!(
            Instant::now() < deadline,
            "job timed out waiting for conflict: {job:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn volume_root_location(root: &str) -> LocationRef {
    LocationRef::new(ProviderKind::Volume, root.to_string(), "Test Volume")
}

fn engine_for(manager: &Arc<VolumeManager>) -> OperationEngine {
    OperationEngine::try_new(EngineConfig {
        volume: Some(Arc::clone(manager)),
        ..EngineConfig::default()
    })
    .expect("operation engine")
}

fn read_volume_file(manager: &Arc<VolumeManager>, root: &str, inner: &str) -> Vec<u8> {
    let location = LocationRef::new(ProviderKind::Volume, root.to_string(), "Test Volume");
    let (session, _) = manager.session_for_location(&location).unwrap();
    let reader = session.open_read(inner).unwrap();
    let mut bytes = vec![0u8; reader.len() as usize];
    let read = reader.read_exact_at(0, &mut bytes).unwrap();
    bytes.truncate(read);
    bytes
}

fn volume_stat(manager: &Arc<VolumeManager>, root: &str, inner: &str) -> bool {
    let location = LocationRef::new(ProviderKind::Volume, root.to_string(), "Test Volume");
    let Ok((session, _)) = manager.session_for_location(&location) else {
        return false;
    };
    session.stat(inner).is_ok()
}

#[test]
fn copies_out_of_a_volume_with_conflict_merge_and_undoable_creates() {
    let (_dir, _image, manager, root) = setup();
    let engine = engine_for(&manager);
    let local_dest = tempfile::tempdir().unwrap();
    let request = OperationRequest {
        kind: OperationKind::Copy,
        volume: Some(root.clone()),
        entries: vec!["hello.txt".into(), "docs".into()],
        destination: Some(local_dest.path().to_string_lossy().to_string()),
        ..OperationRequest::default()
    };
    let job = engine.start_operation(request).unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(done.completed_items, 2);
    assert_eq!(
        std::fs::read(local_dest.path().join("hello.txt")).unwrap(),
        b"Hello from Kestrel fixtures!\n"
    );
    assert_eq!(
        std::fs::read(local_dest.path().join("docs/readme.md")).unwrap(),
        b"Read me in a folder.\n"
    );
    assert_eq!(
        std::fs::read(local_dest.path().join("docs/sub/deep.txt")).unwrap(),
        b"line1\nline2\n"
    );
    assert!(done.undoable);
    assert!(done
        .created_paths
        .iter()
        .any(|path| path.ends_with("hello.txt")));

    // Copying the same entries again prompts for conflicts; Skip skips both.
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            entries: vec!["hello.txt".into()],
            destination: Some(local_dest.path().to_string_lossy().to_string()),
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_conflict(&engine, &job.id);
    assert_eq!(waiting.status, JobStatus::WaitingConflict, "{waiting:?}");
    let conflict = waiting.pending_conflict.clone().unwrap();
    assert_eq!(conflict.source_kind, "file");
    assert_eq!(conflict.destination_kind, "file");
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Skip,
                apply_to_all: false,
            },
        )
        .unwrap();
    let skipped = wait_terminal(&engine, &job.id);
    assert_eq!(skipped.status, JobStatus::Completed, "{skipped:?}");
    assert_eq!(skipped.skipped_items, 1);
}

#[test]
fn copies_in_enables_explicit_write_handles_conflicts_and_undoes() {
    let (dir, _image, manager, root) = setup();
    let location = volume_root_location(&root);
    let root_volume = manager
        .registration(root.split('/').next().unwrap())
        .unwrap();
    // Write is available but not enabled until the explicit confirmation call.
    assert!(manager.write_available(&root_volume));
    let enabled = manager.enable_write(&location, false).unwrap();
    assert!(enabled.write_enabled);
    assert!(enabled.capabilities.write);

    let source_dir = dir.path().join("local-src");
    std::fs::create_dir_all(source_dir.join("folder/sub")).unwrap();
    std::fs::write(source_dir.join("single.txt"), b"single from local").unwrap();
    std::fs::write(source_dir.join("folder/note.txt"), b"nested note").unwrap();
    std::fs::write(source_dir.join("folder/sub/deep.bin"), [0u8, 1, 2, 250]).unwrap();

    let engine = engine_for(&manager);
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            sources: vec![
                source_dir.join("single.txt").to_string_lossy().to_string(),
                source_dir.join("folder").to_string_lossy().to_string(),
            ],
            ..OperationRequest::default()
        })
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(done.completed_items, 2);
    assert_eq!(
        read_volume_file(&manager, &root, "single.txt"),
        b"single from local"
    );
    assert_eq!(
        read_volume_file(&manager, &root, "folder/note.txt"),
        b"nested note"
    );
    assert_eq!(
        read_volume_file(&manager, &root, "folder/sub/deep.bin"),
        vec![0u8, 1, 2, 250]
    );
    assert!(done.undoable);

    // Undo removes the created entries from the volume.
    assert!(engine.history_state().undo.is_some());
    let undo_job = engine.undo().unwrap();
    let undone = wait_terminal(&engine, &undo_job.id);
    assert_eq!(undone.status, JobStatus::Completed, "{undone:?}");
    assert!(!volume_stat(&manager, &root, "single.txt"));
    assert!(!volume_stat(&manager, &root, "folder"));
    assert!(!volume_stat(&manager, &root, "folder/note.txt"));

    // Copy-in again and exercise Keep Both conflict resolution.
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            sources: vec![source_dir.join("single.txt").to_string_lossy().to_string()],
            ..OperationRequest::default()
        })
        .unwrap();
    assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);
    std::fs::write(source_dir.join("single.txt"), b"single v2").unwrap();
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            sources: vec![source_dir.join("single.txt").to_string_lossy().to_string()],
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_conflict(&engine, &job.id);
    assert_eq!(waiting.status, JobStatus::WaitingConflict, "{waiting:?}");
    let conflict = waiting.pending_conflict.clone().unwrap();
    assert_eq!(conflict.source_kind, "file");
    assert_eq!(conflict.destination_kind, "file");
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::KeepBoth,
                apply_to_all: false,
            },
        )
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(
        read_volume_file(&manager, &root, "single.txt"),
        b"single from local"
    );
    assert_eq!(
        read_volume_file(&manager, &root, "single (1).txt"),
        b"single v2"
    );

    // Rename, undo and redo on the volume.
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Rename,
            volume: Some(root.clone()),
            entries: vec!["single (1).txt".into()],
            name: Some("renamed.txt".into()),
            ..OperationRequest::default()
        })
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(volume_stat(&manager, &root, "renamed.txt"));
    assert!(!volume_stat(&manager, &root, "single (1).txt"));
    let undo_job = engine.undo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &undo_job.id).status,
        JobStatus::Completed
    );
    assert!(volume_stat(&manager, &root, "single (1).txt"));
    assert!(!volume_stat(&manager, &root, "renamed.txt"));
    let redo_job = engine.redo().unwrap();
    assert_eq!(
        wait_terminal(&engine, &redo_job.id).status,
        JobStatus::Completed
    );
    assert!(volume_stat(&manager, &root, "renamed.txt"));

    // Create folder and file on the volume.
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Create,
            volume: Some(root.clone()),
            name: Some("created-folder".into()),
            template: Some("folder".into()),
            ..OperationRequest::default()
        })
        .unwrap();
    assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);
    assert!(volume_stat(&manager, &root, "created-folder"));
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Create,
            volume: Some(root.clone()),
            name: Some("notes.txt".into()),
            template: Some("textDocument".into()),
            ..OperationRequest::default()
        })
        .unwrap();
    assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);
    assert_eq!(
        read_volume_file(&manager, &root, "notes.txt"),
        Vec::<u8>::new()
    );

    // Permanent delete on the volume is not undoable.
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Delete,
            volume: Some(root.clone()),
            entries: vec!["renamed.txt".into()],
            ..OperationRequest::default()
        })
        .unwrap();
    let deleted = wait_terminal(&engine, &job.id);
    assert_eq!(deleted.status, JobStatus::Completed, "{deleted:?}");
    assert!(!deleted.undoable);
    assert!(!volume_stat(&manager, &root, "renamed.txt"));
}

#[test]
fn volume_conflicts_support_merge_replace_and_copy_out_skip() {
    let (dir, _image, manager, root) = setup();
    let location = volume_root_location(&root);
    manager.enable_write(&location, false).unwrap();
    let engine = engine_for(&manager);

    // Folder-to-folder copy-in conflict offers Merge.
    let local_docs = dir.path().join("docs");
    std::fs::create_dir_all(&local_docs).unwrap();
    std::fs::write(local_docs.join("extra.txt"), b"merged extra").unwrap();
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            sources: vec![local_docs.to_string_lossy().to_string()],
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_conflict(&engine, &job.id);
    assert_eq!(waiting.status, JobStatus::WaitingConflict, "{waiting:?}");
    let conflict = waiting.pending_conflict.clone().unwrap();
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
    let merged = wait_terminal(&engine, &job.id);
    assert_eq!(merged.status, JobStatus::Completed, "{merged:?}");
    assert_eq!(
        read_volume_file(&manager, &root, "docs/readme.md"),
        b"Read me in a folder.\n"
    );
    assert_eq!(
        read_volume_file(&manager, &root, "docs/extra.txt"),
        b"merged extra"
    );

    // File-to-file copy-in Replace overwrites the existing volume file.
    std::fs::write(dir.path().join("hello.txt"), b"replacement from local").unwrap();
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            sources: vec![dir.path().join("hello.txt").to_string_lossy().to_string()],
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_conflict(&engine, &job.id);
    assert_eq!(waiting.status, JobStatus::WaitingConflict, "{waiting:?}");
    let conflict = waiting.pending_conflict.clone().unwrap();
    assert!(!conflict.can_merge);
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Replace,
                apply_to_all: false,
            },
        )
        .unwrap();
    let replaced = wait_terminal(&engine, &job.id);
    assert_eq!(replaced.status, JobStatus::Completed, "{replaced:?}");
    assert_eq!(
        read_volume_file(&manager, &root, "hello.txt"),
        b"replacement from local"
    );

    // Copy-out Replace replaces a local destination file.
    let local_dest = dir.path().join("copy-out");
    std::fs::create_dir_all(&local_dest).unwrap();
    std::fs::write(local_dest.join("hello.txt"), b"old local").unwrap();
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Copy,
            volume: Some(root.clone()),
            entries: vec!["hello.txt".into()],
            destination: Some(local_dest.to_string_lossy().to_string()),
            ..OperationRequest::default()
        })
        .unwrap();
    let waiting = wait_conflict(&engine, &job.id);
    assert_eq!(waiting.status, JobStatus::WaitingConflict, "{waiting:?}");
    let conflict = waiting.pending_conflict.clone().unwrap();
    engine
        .resolve_conflict(
            &job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Replace,
                apply_to_all: false,
            },
        )
        .unwrap();
    let copied = wait_terminal(&engine, &job.id);
    assert_eq!(copied.status, JobStatus::Completed, "{copied:?}");
    assert_eq!(
        std::fs::read(local_dest.join("hello.txt")).unwrap(),
        b"replacement from local"
    );
}

#[test]
fn move_in_verifies_then_trashes_the_local_source_and_undo_restores_it() {
    let (dir, _image, manager, root) = setup();
    let location = volume_root_location(&root);
    manager.enable_write(&location, false).unwrap();
    let source = dir.path().join("move-me.txt");
    std::fs::write(&source, b"move me into the volume").unwrap();
    let engine = engine_for(&manager);
    let job = engine
        .start_operation(OperationRequest {
            kind: OperationKind::Move,
            volume: Some(root.clone()),
            sources: vec![source.to_string_lossy().to_string()],
            ..OperationRequest::default()
        })
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert!(
        !source.exists(),
        "local source should be trashed after verify"
    );
    assert_eq!(
        read_volume_file(&manager, &root, "move-me.txt"),
        b"move me into the volume"
    );

    let undo_job = engine.undo().unwrap();
    let undone = wait_terminal(&engine, &undo_job.id);
    assert_eq!(undone.status, JobStatus::Completed, "{undone:?}");
    assert!(!volume_stat(&manager, &root, "move-me.txt"));
    assert_eq!(std::fs::read(&source).unwrap(), b"move me into the volume");
}
