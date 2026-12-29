use kestrel_archive::ArchivePath;
use kestrel_core::ErrorCode;
use kestrel_ops::{
    ConflictAction, ConflictResolution, EngineConfig, JobStatus, OperationEngine, OperationKind,
    OperationRequest,
};
use std::fs;
use std::io::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn engine() -> (tempfile::TempDir, OperationEngine) {
    let dir = tempfile::tempdir().unwrap();
    let service = Arc::new(kestrel_archive::ArchiveService::new(
        dir.path().join("archive-temp"),
    ));
    let engine = OperationEngine::try_new(EngineConfig {
        archive: Some(service),
        ..EngineConfig::default()
    })
    .expect("operation engine");
    (dir, engine)
}

fn wait_terminal(engine: &OperationEngine, job_id: &str) -> kestrel_ops::OperationJob {
    let start = Instant::now();
    loop {
        let job = engine.get_job(job_id).expect("job exists");
        if job.status.is_terminal() {
            return job;
        }
        if start.elapsed() > Duration::from_secs(20) {
            panic!("job did not finish in time: {job:?}");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn wait_conflict(engine: &OperationEngine, job_id: &str) -> kestrel_ops::OperationJob {
    let start = Instant::now();
    loop {
        let job = engine.get_job(job_id).expect("job exists");
        if job.pending_conflict.is_some() || job.status.is_terminal() {
            return job;
        }
        if start.elapsed() > Duration::from_secs(10) {
            panic!("conflict did not appear: {job:?}");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn compress_req(
    sources: Vec<String>,
    destination: &std::path::Path,
    name: Option<&str>,
    password: Option<&str>,
) -> OperationRequest {
    OperationRequest {
        kind: OperationKind::Compress,
        sources,
        destination: Some(destination.to_string_lossy().to_string()),
        name: name.map(str::to_string),
        format: Some("zip".to_string()),
        level: Some("normal".to_string()),
        password: password.map(str::to_string),
        ..OperationRequest::default()
    }
}

fn extract_req(
    archive: &std::path::Path,
    entries: Vec<String>,
    destination: &std::path::Path,
    password: Option<&str>,
) -> OperationRequest {
    OperationRequest {
        kind: OperationKind::Extract,
        archive: Some(ArchivePath::root(archive.to_string_lossy().to_string()).to_path()),
        entries,
        destination: Some(destination.to_string_lossy().to_string()),
        password: password.map(str::to_string),
        ..OperationRequest::default()
    }
}

#[test]
fn compress_named_conflict_safe_and_extract_all_with_metadata() {
    let (dir, engine) = engine();
    let source_root = dir.path().join("project");
    fs::create_dir_all(source_root.join("sub")).unwrap();
    fs::write(source_root.join("a.txt"), b"alpha content").unwrap();
    fs::write(source_root.join("sub/b.txt"), b"beta content").unwrap();

    let archive_dir = dir.path().join("out");
    fs::create_dir_all(&archive_dir).unwrap();
    let job = engine
        .start_operation(compress_req(
            vec![source_root.to_string_lossy().to_string()],
            &archive_dir,
            Some("Bundle.zip"),
            None,
        ))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    let first = archive_dir.join("Bundle.zip");
    assert!(first.is_file());
    assert_eq!(
        done.destination.as_deref(),
        Some(first.to_string_lossy().as_ref())
    );
    assert!(done
        .created_paths
        .contains(&first.to_string_lossy().to_string()));
    assert_eq!(done.summary.as_ref().unwrap().completed, 1);

    // Compressing again with the same name uses "Bundle (2).zip".
    let job2 = engine
        .start_operation(compress_req(
            vec![source_root.to_string_lossy().to_string()],
            &archive_dir,
            Some("Bundle.zip"),
            None,
        ))
        .unwrap();
    let done2 = wait_terminal(&engine, &job2.id);
    assert_eq!(done2.status, JobStatus::Completed, "{done2:?}");
    assert!(archive_dir.join("Bundle (2).zip").is_file());

    // Extract all to a fresh folder.
    let extracted = dir.path().join("extracted");
    let extract = engine
        .start_operation(extract_req(&first, vec![], &extracted, None))
        .unwrap();
    let extracted_job = wait_terminal(&engine, &extract.id);
    assert_eq!(
        extracted_job.status,
        JobStatus::Completed,
        "{extracted_job:?}"
    );
    assert_eq!(
        fs::read(extracted.join("project/a.txt")).unwrap(),
        b"alpha content"
    );
    assert_eq!(
        fs::read(extracted.join("project/sub/b.txt")).unwrap(),
        b"beta content"
    );
    let a_meta = fs::metadata(extracted.join("project/a.txt")).unwrap();
    let src_meta = fs::metadata(source_root.join("a.txt")).unwrap();
    let src_ms = src_meta
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let dst_ms = a_meta
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    // ZIP timestamps have 2-second DOS resolution.
    assert!((src_ms as i64 - dst_ms as i64).abs() <= 2);

    // Re-extracting into the same folder triggers conflict handling: Skip keeps
    // the existing file untouched.
    fs::write(extracted.join("project/a.txt"), b"modified locally").unwrap();
    let conflict_job = engine
        .start_operation(extract_req(
            &first,
            vec!["project/a.txt".to_string()],
            &extracted,
            None,
        ))
        .unwrap();
    let waiting = wait_conflict(&engine, &conflict_job.id);
    let conflict = waiting.pending_conflict.expect("conflict prompt");
    engine
        .resolve_conflict(
            &conflict_job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::Skip,
                apply_to_all: false,
            },
        )
        .unwrap();
    let skipped = wait_terminal(&engine, &conflict_job.id);
    assert_eq!(skipped.status, JobStatus::Completed, "{skipped:?}");
    assert_eq!(
        fs::read(extracted.join("project/a.txt")).unwrap(),
        b"modified locally"
    );

    // Keep Both extracts alongside as "a (2).txt".
    let conflict_job = engine
        .start_operation(extract_req(
            &first,
            vec!["project/a.txt".to_string()],
            &extracted,
            None,
        ))
        .unwrap();
    let waiting = wait_conflict(&engine, &conflict_job.id);
    let conflict = waiting.pending_conflict.expect("conflict prompt");
    assert_eq!(conflict.source_kind, "file");
    engine
        .resolve_conflict(
            &conflict_job.id,
            ConflictResolution {
                conflict_id: conflict.id,
                action: ConflictAction::KeepBoth,
                apply_to_all: false,
            },
        )
        .unwrap();
    let kept = wait_terminal(&engine, &conflict_job.id);
    assert_eq!(kept.status, JobStatus::Completed, "{kept:?}");
    assert_eq!(
        fs::read(extracted.join("project/a (1).txt")).unwrap(),
        b"alpha content"
    );
}

#[test]
fn empty_folder_compression_is_rejected() {
    let (dir, engine) = engine();
    let empty = dir.path().join("empty");
    fs::create_dir_all(&empty).unwrap();
    let result = engine.start_operation(compress_req(
        vec![empty.to_string_lossy().to_string()],
        dir.path(),
        Some("Empty.zip"),
        None,
    ));
    let error = result.expect_err("empty folder must be rejected");
    assert_eq!(error.code, ErrorCode::InvalidInput);
}

#[test]
fn encrypted_zip_requires_password_and_wrong_password_reports_typed_error() {
    let (dir, engine) = engine();
    let source = dir.path().join("secret.txt");
    fs::write(&source, b"top secret").unwrap();
    let job = engine
        .start_operation(compress_req(
            vec![source.to_string_lossy().to_string()],
            dir.path(),
            Some("secret.zip"),
            Some("pw"),
        ))
        .unwrap();
    assert_eq!(wait_terminal(&engine, &job.id).status, JobStatus::Completed);
    let archive = dir.path().join("secret.zip");

    let out = dir.path().join("out-nopw");
    let error = engine
        .start_operation(extract_req(&archive, vec![], &out, None))
        .expect_err("missing password must fail at planning");
    assert_eq!(error.code, ErrorCode::ArchiveEncrypted);

    let out_wrong = dir.path().join("out-wrong");
    let wrong_job = engine
        .start_operation(extract_req(&archive, vec![], &out_wrong, Some("bad")))
        .unwrap();
    let wrong_done = wait_terminal(&engine, &wrong_job.id);
    assert_eq!(
        wrong_done.status,
        JobStatus::CompletedWithErrors,
        "{wrong_done:?}"
    );
    assert_eq!(wrong_done.failed_items, 1);
    assert!(wrong_done
        .summary
        .as_ref()
        .unwrap()
        .errors
        .iter()
        .any(|record| record.code == "ARCHIVE_ENCRYPTED"));
    assert!(!out_wrong.join("secret.txt").exists());

    let out_right = dir.path().join("out-right");
    let right_job = engine
        .start_operation(extract_req(&archive, vec![], &out_right, Some("pw")))
        .unwrap();
    let right_done = wait_terminal(&engine, &right_job.id);
    assert_eq!(right_done.status, JobStatus::Completed, "{right_done:?}");
    assert_eq!(
        fs::read(out_right.join("secret.txt")).unwrap(),
        b"top secret"
    );
}

#[test]
fn zip_slip_entries_never_escape_destination() {
    let (dir, engine) = engine();
    let archive = dir.path().join("evil.zip");
    {
        let file = fs::File::create(&archive).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for name in ["../../evil.txt", "/absolute.txt", "safe/../../escape.txt"] {
            writer
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"payload").unwrap();
        }
        writer.finish().unwrap();
    }
    let sandbox = dir.path().join("sandbox");
    let destination = sandbox.join("nested/dest");
    fs::create_dir_all(&sandbox).unwrap();
    let job = engine
        .start_operation(extract_req(&archive, vec![], &destination, None))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(fs::read(destination.join("evil.txt")).unwrap(), b"payload");
    assert_eq!(
        fs::read(destination.join("absolute.txt")).unwrap(),
        b"payload"
    );
    assert_eq!(
        fs::read(destination.join("escape.txt")).unwrap(),
        b"payload"
    );
    assert!(!sandbox.join("nested/evil.txt").exists());
    assert!(!sandbox.join("nested/escape.txt").exists());
    assert!(!sandbox.join("evil.txt").exists());
    assert!(!directory_has_partial_files(&destination));
}

fn directory_has_partial_files(root: &std::path::Path) -> bool {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.contains(".kestrel-part-") {
                return true;
            }
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                stack.push(entry.path());
            }
        }
    }
    false
}

#[test]
fn extract_cancel_cleans_up_partial_files() {
    let (dir, engine) = engine();
    let archive = dir.path().join("large.zip");
    {
        let file = fs::File::create(&archive).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        writer.start_file("big.bin", options).unwrap();
        // Pseudo-random data compresses poorly (ratio ~1) so the bomb guard
        // does not trigger while extraction still takes long enough to cancel.
        let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut chunk = vec![0u8; 1024 * 1024];
        for _ in 0..48 {
            for byte in chunk.iter_mut() {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                *byte = (state & 0xff) as u8;
            }
            writer.write_all(&chunk).unwrap();
        }
        writer.finish().unwrap();
    }
    let destination = dir.path().join("cancel-out");
    let job = engine
        .start_operation(extract_req(&archive, vec![], &destination, None))
        .unwrap();
    let start = Instant::now();
    loop {
        let snapshot = engine.get_job(&job.id).unwrap();
        if snapshot.status.is_terminal() {
            break;
        }
        if snapshot.status == JobStatus::Running && snapshot.bytes_done > 0 {
            engine.cancel_job(&job.id).unwrap();
            break;
        }
        if start.elapsed() > Duration::from_secs(5) {
            panic!("job did not start extracting");
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    let finished = wait_terminal(&engine, &job.id);
    assert_eq!(finished.status, JobStatus::Cancelled, "{finished:?}");
    assert!(!directory_has_partial_files(&destination));
    assert!(!destination.join("big.bin").exists());
}

#[cfg(unix)]
#[test]
fn extract_refuses_to_follow_preexisting_symlink_inside_destination() {
    let (dir, engine) = engine();
    let archive = dir.path().join("zip-slip.zip");
    {
        let file = fs::File::create(&archive).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file("out/evil.txt", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"escaped").unwrap();
        writer.finish().unwrap();
    }
    let destination = dir.path().join("dest");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&destination).unwrap();
    fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, destination.join("out")).unwrap();
    let job = engine
        .start_operation(extract_req(&archive, vec![], &destination, None))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_ne!(done.status, JobStatus::Completed, "{done:?}");
    assert!(
        !outside.join("evil.txt").exists(),
        "extraction escaped through a pre-existing symlink"
    );
    assert!(fs::symlink_metadata(destination.join("out")).is_ok());
}

#[cfg(unix)]
#[test]
fn tar_symlink_policy_skips_by_default_and_blocks_escaping_targets() {
    let (dir, engine) = engine();
    let archive = dir.path().join("links.tar");
    {
        let file = fs::File::create(&archive).unwrap();
        let mut builder = tar::Builder::new(file);
        let data = b"inside";
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Regular);
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "inside.txt", &data[..])
            .unwrap();
        for (name, target) in [
            ("internal-link", "inside.txt"),
            ("escape-link", "../outside.txt"),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            header.set_mode(0o777);
            header.set_link_name(target).unwrap();
            header.set_cksum();
            builder
                .append_data(&mut header, name, std::io::empty())
                .unwrap();
        }
        builder.finish().unwrap();
    }
    let default_out = dir.path().join("default-out");
    let job = engine
        .start_operation(extract_req(&archive, vec![], &default_out, None))
        .unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    assert_eq!(fs::read(default_out.join("inside.txt")).unwrap(), b"inside");
    assert!(fs::symlink_metadata(default_out.join("internal-link")).is_err());
    assert!(fs::symlink_metadata(default_out.join("escape-link")).is_err());
    assert!(done
        .warnings
        .iter()
        .any(|warning| warning.contains("Skipped symbolic link")));

    let mut request = extract_req(&archive, vec![], &dir.path().join("optin-out"), None);
    request.allow_symlinks = Some(true);
    let job = engine.start_operation(request).unwrap();
    let done = wait_terminal(&engine, &job.id);
    assert_eq!(done.status, JobStatus::Completed, "{done:?}");
    let link = fs::symlink_metadata(dir.path().join("optin-out/internal-link")).unwrap();
    assert!(link.file_type().is_symlink());
    assert!(fs::symlink_metadata(dir.path().join("optin-out/escape-link")).is_err());
    assert!(done
        .warnings
        .iter()
        .any(|warning| warning.contains("Blocked symbolic link")));
}

#[test]
fn compress_and_extract_tar_gz_and_sevenz_round_trip() {
    let (dir, engine) = engine();
    let source = dir.path().join("payload");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("data.txt"), b"payload data".repeat(200)).unwrap();
    for (format, level) in [("tar.gz", "fast"), ("7z", "maximum")] {
        let mut request = compress_req(
            vec![source.to_string_lossy().to_string()],
            dir.path(),
            None,
            None,
        );
        request.format = Some(format.to_string());
        request.level = Some(level.to_string());
        let job = engine.start_operation(request).unwrap();
        let done = wait_terminal(&engine, &job.id);
        assert_eq!(done.status, JobStatus::Completed, "{done:?}");
        let output = done.destination.clone().expect("destination");
        assert!(std::path::Path::new(&output).is_file());
        assert!(output.ends_with(&format!(".{format}")));
        let dest = dir.path().join(format!("out-{format}"));
        let extract = engine
            .start_operation(extract_req(
                std::path::Path::new(&output),
                vec![],
                &dest,
                None,
            ))
            .unwrap();
        let extracted = wait_terminal(&engine, &extract.id);
        assert_eq!(extracted.status, JobStatus::Completed, "{extracted:?}");
        assert_eq!(
            fs::read(dest.join("payload/data.txt")).unwrap(),
            b"payload data".repeat(200)
        );
    }
}
