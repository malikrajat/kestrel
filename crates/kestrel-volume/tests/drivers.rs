//! Image-based driver and provider tests using the tiny checked-in fixtures
//! (see `tests/fixtures/generate-fixtures.sh`).

use flate2::read::GzDecoder;
use kestrel_volume::fs::ext4::Ext4Fs;
use kestrel_volume::fs::hadris::HadrisFs;
use kestrel_volume::fs::{VolumeFs, VolumeFsError, VolumeItemKind, VolumeReadAt};
use kestrel_volume::service::{
    parse_volume_entry_id, OpenedVolume, VolumeLocationPath, VolumeManager, VolumeOpenOutcome,
};
use kestrel_volume::{
    scan_image, BlockDevice, FileDevice, FsDetection, FsKind, PartitionScheme, ScannedVolume,
    VolumeImageScan,
};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;

fn fixture_bytes(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name);
    let file = std::fs::File::open(&path).unwrap_or_else(|error| {
        panic!("missing fixture {}: {error}", path.display());
    });
    let mut decoder = GzDecoder::new(file);
    let mut bytes = Vec::new();
    decoder.read_to_end(&mut bytes).unwrap();
    bytes
}

fn materialize_fixture(name: &str) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(name.trim_end_matches(".gz"));
    std::fs::write(&path, fixture_bytes(name)).unwrap();
    (dir, path)
}

fn open_driver(kind: FsKind, path: &Path, writable: bool, dirty: bool) -> Arc<dyn VolumeFs> {
    let device: Arc<dyn BlockDevice> = if writable {
        Arc::new(FileDevice::open_read_write(path).unwrap())
    } else {
        Arc::new(FileDevice::open(path).unwrap())
    };
    match kind {
        FsKind::Ext2 | FsKind::Ext3 | FsKind::Ext4 => {
            Arc::new(Ext4Fs::open(kind, device, dirty).unwrap())
        }
        _ => Arc::new(HadrisFs::open(kind, device, writable, dirty).unwrap()),
    }
}

fn try_open_and_list(kind: FsKind, device: Arc<dyn BlockDevice>) {
    let result: Result<Arc<dyn VolumeFs>, VolumeFsError> = match kind {
        FsKind::Ext4 => {
            Ext4Fs::open(kind, device, false).map(|fs| Arc::new(fs) as Arc<dyn VolumeFs>)
        }
        _ => HadrisFs::open(kind, device, false, false).map(|fs| Arc::new(fs) as Arc<dyn VolumeFs>),
    };
    if let Ok(fs) = result {
        let _ = fs.read_dir("");
        let _ = fs.read_dir("docs");
    }
}

fn write_session_bytes(
    session: &kestrel_volume::VolumeSession,
    path: &str,
    bytes: &[u8],
) -> Result<(), VolumeFsError> {
    let total = bytes.len() as u64;
    let mut source = |at: u64, buf: &mut [u8]| -> Result<usize, VolumeFsError> {
        let start = at as usize;
        let count = buf.len().min(bytes.len().saturating_sub(start));
        buf[..count].copy_from_slice(&bytes[start..start + count]);
        Ok(count)
    };
    let mut progress = |_done: u64| true;
    session.write_file(path, &mut source, total, &mut progress)
}

fn read_all(reader: &dyn VolumeReadAt) -> Vec<u8> {
    let mut out = vec![0u8; reader.len() as usize];
    let read = reader.read_exact_at(0, &mut out).unwrap();
    out.truncate(read);
    out
}

fn write_from_bytes(fs: &dyn VolumeFs, path: &str, bytes: &[u8]) -> Result<(), VolumeFsError> {
    let mut offset = 0usize;
    let total = bytes.len() as u64;
    let mut source = |at: u64, buf: &mut [u8]| -> Result<usize, VolumeFsError> {
        let start = at as usize;
        let count = buf.len().min(bytes.len().saturating_sub(start));
        buf[..count].copy_from_slice(&bytes[start..start + count]);
        offset = start + count;
        Ok(count)
    };
    let mut progress = |_done: u64| true;
    let result = fs.write_file(path, &mut source, total, &mut progress);
    let _ = offset;
    result
}

fn command_available(name: &str) -> bool {
    std::process::Command::new(name)
        .arg("--help")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|status| status.success() || status.code() == Some(1))
        .unwrap_or(false)
}

fn assert_fsck_clean(tool: &str, args: &[&str], image: &Path) {
    if !command_available(tool) {
        return;
    }
    let output = std::process::Command::new(tool)
        .args(args)
        .arg(image)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{tool} failed: {}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn fat16_fixture_reads_and_writes_round_trip() {
    let (_dir, path) = materialize_fixture("fat16.img.gz");
    let fs = open_driver(FsKind::Fat16, &path, false, false);
    assert_eq!(fs.kind(), FsKind::Fat16);
    assert!(fs.info().label.as_deref().unwrap_or("").contains("KESTREL"));
    let root = fs.read_dir("").unwrap();
    let names: Vec<&str> = root.iter().map(|entry| entry.name.as_str()).collect();
    assert!(
        names
            .iter()
            .any(|name| name.eq_ignore_ascii_case("HELLO.TXT")),
        "{names:?}"
    );
    assert!(names.contains(&"docs"), "{names:?}");
    assert!(
        names.contains(&"a long file name.txt"),
        "LFN missing: {names:?}"
    );
    let hello = fs.open_read("hello.txt").unwrap();
    assert_eq!(read_all(hello.as_ref()), b"Hello from Kestrel fixtures!\n");
    let docs = fs.read_dir("docs").unwrap();
    assert!(docs.iter().any(|entry| entry.name == "readme.md"));
    let readme = fs.open_read("docs/readme.md").unwrap();
    assert_eq!(read_all(readme.as_ref()), b"Read me in a folder.\n");
    let deep = fs.open_read("docs/sub/deep.txt").unwrap();
    assert_eq!(read_all(deep.as_ref()), b"line1\nline2\n");

    // Read-only driver refuses writes.
    let mut source = |_at: u64, buf: &mut [u8]| {
        buf.fill(b'x');
        Ok(buf.len())
    };
    let mut progress = |_done: u64| true;
    assert!(matches!(
        fs.write_file("denied.txt", &mut source, 4, &mut progress),
        Err(VolumeFsError::ReadOnly(_))
    ));

    // Writable round-trip + external fsck oracle in WSL/Linux.
    let fs = open_driver(FsKind::Fat16, &path, true, false);
    assert!(fs.capabilities().write);
    fs.mkdir("newdir").unwrap();
    fs.mkdir("newdir/nested").unwrap();
    write_from_bytes(
        fs.as_ref(),
        "newdir/nested/round trip.txt",
        b"written by kestrel",
    )
    .unwrap();
    {
        let written = fs.open_read("newdir/nested/round trip.txt").unwrap();
        assert_eq!(read_all(written.as_ref()), b"written by kestrel");
    }
    let entries = fs.read_dir("newdir/nested").unwrap();
    assert_eq!(entries[0].kind, VolumeItemKind::File);
    assert_eq!(entries[0].size, b"written by kestrel".len() as u64);
    fs.rename("newdir/nested/round trip.txt", "newdir/renamed.txt")
        .unwrap();
    assert!(fs.open_read("newdir/nested/round trip.txt").is_err());
    {
        let renamed = fs.open_read("newdir/renamed.txt").unwrap();
        assert_eq!(read_all(renamed.as_ref()), b"written by kestrel");
    }
    fs.remove_file("newdir/renamed.txt").unwrap();
    fs.remove_dir("newdir/nested").unwrap();
    fs.remove_dir("newdir").unwrap();
    write_from_bytes(fs.as_ref(), "VALID.TXT", b"fsck me").unwrap();
    fs.flush().unwrap();
    drop(fs);
    // Re-open read-only and verify bytes persisted.
    let fs = open_driver(FsKind::Fat16, &path, false, false);
    assert_eq!(
        read_all(fs.open_read("valid.txt").unwrap().as_ref()),
        b"fsck me"
    );
    drop(fs);
    assert_fsck_clean("fsck.vfat", &["-n"], &path);

    // 4 GB limit is surfaced per-file.
    let fs = open_driver(FsKind::Fat16, &path, true, false);
    let mut source = |_at: u64, _buf: &mut [u8]| Ok(0usize);
    let mut progress = |_done: u64| true;
    let error = fs
        .write_file("huge.bin", &mut source, 4_294_967_296, &mut progress)
        .unwrap_err();
    assert!(matches!(error, VolumeFsError::TooLarge(_)));
    assert!(error.message().contains("4 GB"));
}

#[test]
fn exfat_fixture_reads_and_writes_round_trip() {
    let (_dir, path) = materialize_fixture("exfat.img.gz");
    let fs = open_driver(FsKind::Exfat, &path, false, false);
    let root = fs.read_dir("").unwrap();
    assert!(root.is_empty());
    let info = fs.info();
    assert!(info.label.as_deref().unwrap_or("").contains("KESTREL"));

    let fs = open_driver(FsKind::Exfat, &path, true, false);
    fs.mkdir("Photos").unwrap();
    write_from_bytes(
        fs.as_ref(),
        "Photos/é 写真 long exfat name.txt",
        b"exfat contents",
    )
    .unwrap();
    let entries = fs.read_dir("Photos").unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].name, "é 写真 long exfat name.txt");
    assert_eq!(
        read_all(
            fs.open_read("Photos/é 写真 long exfat name.txt")
                .unwrap()
                .as_ref()
        ),
        b"exfat contents"
    );
    fs.flush().unwrap();
    drop(fs);
    let fs = open_driver(FsKind::Exfat, &path, false, false);
    let entries = fs.read_dir("photos").unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(
        read_all(
            fs.open_read("photos/é 写真 long exfat name.txt")
                .unwrap()
                .as_ref()
        ),
        b"exfat contents"
    );
    drop(fs);
    assert_fsck_clean("fsck.exfat", &["-n"], &path);
}

#[test]
fn ext4_fixture_reads_directories_and_files() {
    let (_dir, path) = materialize_fixture("ext4.img.gz");
    let fs = open_driver(FsKind::Ext4, &path, false, false);
    assert!(fs.info().label.as_deref().unwrap_or("").contains("KESTREL"));
    assert!(fs.info().uuid.is_some());
    assert!(!fs.capabilities().write);
    let root = fs.read_dir("").unwrap();
    let names: Vec<&str> = root.iter().map(|entry| entry.name.as_str()).collect();
    assert!(names.contains(&"hello.txt"), "{names:?}");
    assert!(names.contains(&"docs"), "{names:?}");
    assert!(names.contains(&"long-file-name.txt"), "{names:?}");
    assert_eq!(
        read_all(fs.open_read("hello.txt").unwrap().as_ref()),
        b"Hello from Kestrel fixtures!\n"
    );
    assert_eq!(
        read_all(fs.open_read("docs/readme.md").unwrap().as_ref()),
        b"Read me in a folder.\n"
    );
    assert_eq!(
        read_all(fs.open_read("long-file-name.txt").unwrap().as_ref()),
        b"Hello from Kestrel fixtures!\n"
    );
    let stat = fs.stat("hello.txt").unwrap();
    assert_eq!(stat.size, b"Hello from Kestrel fixtures!\n".len() as u64);
    assert_eq!(stat.kind, VolumeItemKind::File);
    assert!(fs.stat("docs").unwrap().kind.is_folder());
    assert!(matches!(
        fs.read_dir("hello.txt"),
        Err(VolumeFsError::NotADirectory(_))
    ));
    assert!(matches!(
        fs.open_read("missing.txt"),
        Err(VolumeFsError::NotFound(_)) | Err(VolumeFsError::Corrupt(_))
    ));
    // Streaming chunks and bounds.
    let reader = fs.open_read("hello.txt").unwrap();
    let mut buf = [0u8; 5];
    assert_eq!(reader.read_at(0, &mut buf).unwrap(), 5);
    assert_eq!(&buf, b"Hello");
    assert_eq!(reader.read_at(30, &mut buf).unwrap(), 0);
}

#[test]
fn ntfs_fixture_opens_and_lists() {
    let (_dir, path) = materialize_fixture("ntfs.img.gz");
    let fs = open_driver(FsKind::Ntfs, &path, false, false);
    assert_eq!(fs.kind(), FsKind::Ntfs);
    assert!(!fs.capabilities().write);
    assert!(fs.info().uuid.is_some());
    assert!(!fs.info().dirty);
    let info = fs.info();
    assert!(
        info.label
            .as_deref()
            .map(|label| label.contains("KESTRELNTFS"))
            .unwrap_or(true),
        "label={:?}",
        info.label
    );
    let root = fs.read_dir("").unwrap();
    // ntfscp may or may not have populated hello.txt depending on winternl
    // path support; the empty-root listing must still be structurally valid.
    for entry in &root {
        assert!(!entry.name.is_empty());
    }
    if root
        .iter()
        .any(|entry| entry.name.eq_ignore_ascii_case("hello.txt"))
    {
        let content = read_all(fs.open_read("hello.txt").unwrap().as_ref());
        assert_eq!(content, b"Hello from Kestrel fixtures!\n");
    }
    let root_stat = fs.stat("").unwrap();
    assert!(root_stat.kind.is_folder());
    assert!(fs.read_dir("missing-dir").is_err());
}

#[test]
fn iso_fixture_reads_joliet_and_rock_ridge_names() {
    let (_dir, path) = materialize_fixture("iso.iso.gz");
    let fs = open_driver(FsKind::Iso9660, &path, false, false);
    assert_eq!(fs.info().label.as_deref(), Some("KESTREL_ISO"));
    let root = fs.read_dir("").unwrap();
    let names: Vec<&str> = root.iter().map(|entry| entry.name.as_str()).collect();
    assert!(names.contains(&"hello.txt"), "{names:?}");
    assert!(names.contains(&"docs"), "{names:?}");
    assert_eq!(
        read_all(fs.open_read("hello.txt").unwrap().as_ref()),
        b"Hello from Kestrel fixtures!\n"
    );
    assert_eq!(
        read_all(fs.open_read("docs/sub/deep.txt").unwrap().as_ref()),
        b"line1\nline2\n"
    );
}

#[test]
fn udf_writer_round_trips_through_the_udf_driver() {
    use hadris_fs::sync::Volume;
    use hadris_fs::{Content, MountOptions, Node, OpenOptions, Tree};
    use hadris_storage::{BlockSize, MemDevice};

    let mut tree = Tree::new();
    tree.insert("hello.txt", Node::file(Content::bytes("hello from udf")))
        .unwrap();
    tree.insert("dir/nested.txt", Node::file(Content::bytes("nested udf")))
        .unwrap();
    let options = hadris_udf::UdfOptions::new().with_id(hadris_udf::UdfId::Volume, "KESTREL_UDF");
    let size = hadris_udf::plan(&tree, &options).unwrap().size();
    let mut device = MemDevice::new(vec![0u8; size as usize], BlockSize::new(2048).unwrap());
    hadris_udf::sync::write(&mut device, &tree, &options).unwrap();
    let bytes = device.into_inner();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("udf.img");
    std::fs::write(&path, &bytes).unwrap();
    let scan = scan_image(&path, "linux").unwrap();
    assert!(scan
        .volumes
        .iter()
        .any(|volume| volume.fs.kind == FsKind::Udf));
    let fs = open_driver(FsKind::Udf, &path, false, false);
    let root = fs.read_dir("").unwrap();
    let names: Vec<&str> = root.iter().map(|entry| entry.name.as_str()).collect();
    assert!(names.contains(&"hello.txt"), "{names:?}");
    assert!(names.contains(&"dir"), "{names:?}");
    assert_eq!(
        read_all(fs.open_read("hello.txt").unwrap().as_ref()),
        b"hello from udf"
    );
    assert_eq!(
        read_all(fs.open_read("dir/nested.txt").unwrap().as_ref()),
        b"nested udf"
    );
    // Confirm the generated bytes are readable directly by hadris-fs too.
    let generated = std::fs::read(&path).unwrap();
    let backend = hadris_udf::sync::UdfFs::mount(
        MemDevice::new(generated, BlockSize::new(2048).unwrap()),
        MountOptions::new().read_only(),
    )
    .unwrap();
    let volume = Volume::new(backend);
    let mut content = Vec::new();
    use std::io::Read as _;
    volume
        .open("/hello.txt", OpenOptions::new().read())
        .unwrap()
        .read_to_end(&mut content)
        .unwrap();
    assert_eq!(content, b"hello from udf");
}

#[test]
fn corrupted_truncated_images_never_panic() {
    let fixtures = [
        ("fat16.img.gz", FsKind::Fat16),
        ("ext4.img.gz", FsKind::Ext4),
        ("ntfs.img.gz", FsKind::Ntfs),
        ("iso.iso.gz", FsKind::Iso9660),
    ];
    for (name, kind) in fixtures {
        let bytes = fixture_bytes(name);
        for length in [0usize, 1, 512, 1024, 4096, 65_536, bytes.len() / 3] {
            let truncated = bytes[..bytes.len().min(length)].to_vec();
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("truncated.img");
            std::fs::write(&path, &truncated).unwrap();
            let device: Arc<dyn BlockDevice> = Arc::new(FileDevice::open(&path).unwrap());
            try_open_and_list(kind, device);
        }
        // Corrupt a few metadata regions and ensure open/list do not panic.
        for seed in 1u8..=8 {
            let mut corrupted = bytes.clone();
            let stride = (corrupted.len() / 9).max(1);
            let offset = (usize::from(seed) * stride) % corrupted.len();
            for byte in corrupted.iter_mut().skip(offset).take(64) {
                *byte ^= seed.wrapping_mul(17);
            }
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("corrupt.img");
            std::fs::write(&path, &corrupted).unwrap();
            let device: Arc<dyn BlockDevice> = Arc::new(FileDevice::open(&path).unwrap());
            try_open_and_list(kind, device);
        }
    }
}

fn register_fixture(manager: &VolumeManager, name: &str) -> (tempfile::TempDir, PathBuf, String) {
    let (dir, path) = materialize_fixture(name);
    let scan = scan_image(&path, manager.host()).unwrap();
    assert!(!scan.volumes.is_empty());
    manager.register_image_scan(&scan);
    let stable_id = scan.volumes[0].stable_id.clone();
    (dir, path, stable_id)
}

fn opened(outcome: VolumeOpenOutcome) -> OpenedVolume {
    match outcome {
        VolumeOpenOutcome::Opened(opened) => opened,
        VolumeOpenOutcome::Choose { volumes, .. } => panic!(
            "expected opened, got volume choice of {} volumes",
            volumes.len()
        ),
    }
}

#[test]
fn manager_provider_lists_reads_copies_and_enables_writes() {
    let manager = VolumeManager::new("windows");
    let (_dir, path, stable_id) = register_fixture(&manager, "fat16.img.gz");
    let opened_volume = opened(manager.open(&stable_id, None, None).unwrap());
    assert_eq!(
        opened_volume.location.provider,
        kestrel_core::ProviderKind::Volume
    );
    assert!(!opened_volume.write_enabled, "first open must be read-only");
    assert!(opened_volume.write_available);
    assert!(opened_volume.capabilities.read && !opened_volume.capabilities.write);
    let location = opened_volume.location.clone();
    let parsed = VolumeLocationPath::parse(&location.path).unwrap();
    assert_eq!(parsed.device_id, stable_id);
    assert_eq!(parsed.partition_index, 0);
    let entries = manager.read_dir_for_location(&location).unwrap();
    assert!(entries
        .iter()
        .any(|entry| entry.name.eq_ignore_ascii_case("HELLO.TXT")));
    let hello = entries
        .iter()
        .find(|entry| entry.name.eq_ignore_ascii_case("HELLO.TXT"))
        .unwrap();
    let parsed_entry = parse_volume_entry_id(hello.id.as_str()).unwrap();
    assert_eq!(parsed_entry.inner.to_lowercase(), "hello.txt");
    // Read through provider session.
    let (session, _) = manager.session_for_location(&location).unwrap();
    let content = read_all(session.open_read("hello.txt").unwrap().as_ref());
    assert_eq!(content, b"Hello from Kestrel fixtures!\n");
    // Copy-out streams to a local file with verification.
    let copy_dir = tempfile::tempdir().unwrap();
    let dest = copy_dir.path().join("hello-copy.txt");
    let mut progress_calls = 0u64;
    let mut progress = |_done: u64| {
        progress_calls += 1;
        true
    };
    let copied = manager
        .copy_file_to_local(&session, "hello.txt", &dest, true, &mut progress, &|| false)
        .unwrap();
    assert_eq!(copied, content.len() as u64);
    assert!(progress_calls >= 1);
    assert_eq!(std::fs::read(&dest).unwrap(), content);

    // Read-only session refuses writes with a typed error.
    assert!(matches!(
        session.mkdir("blocked"),
        Err(VolumeFsError::ReadOnly(_))
    ));
    // Explicit write session requires confirmation + reopens the image rw.
    let consent = copy_dir.path().join("consent.json");
    manager.configure_consent_path(Some(consent.clone()));
    let written = manager.enable_write(&location, true).unwrap();
    assert!(written.write_enabled);
    assert!(written.capabilities.write);
    assert!(manager.is_write_remembered(&stable_id));
    assert!(consent.is_file());
    let (write_session, _) = manager.session_for_location(&location).unwrap();
    write_session.mkdir("from-kestrel").unwrap();
    write_session_bytes(&write_session, "from-kestrel/note.txt", b"provider write").unwrap();
    write_session.flush().unwrap();
    manager.flush_and_close(&stable_id).unwrap();
    // The path fix: copy_file_to_local needs session & manager method.
    let (session, _) = manager.session_for_location(&location).unwrap();
    assert_eq!(
        read_all(session.open_read("from-kestrel/note.txt").unwrap().as_ref()),
        b"provider write"
    );
    drop(session);
    // A fresh manager with the same consent file auto-enables write on open.
    let manager2 = VolumeManager::new("windows");
    manager2.configure_consent_path(Some(consent));
    let scan = scan_image(&path, "windows").unwrap();
    manager2.register_image_scan(&scan);
    let reopened = opened(manager2.open(&stable_id, None, None).unwrap());
    assert!(reopened.write_enabled);

    // Dirty volumes open read-only and refuse write enable.
    let dirty_path = copy_dir.path().join("dirty-fat.img");
    std::fs::copy(&path, &dirty_path).unwrap();
    let scan = scan_image(&dirty_path, "linux").unwrap();
    let mut dirty_volume = scan.volumes[0].clone();
    let dirty_stable_id = dirty_volume.stable_id.clone();
    dirty_volume.fs.dirty = Some(true);
    let dirty_scan = VolumeImageScan {
        path: dirty_path.to_string_lossy().to_string(),
        file_name: "dirty-fat.img".into(),
        size: scan.size,
        scheme: scan.scheme,
        table_name: scan.table_name.clone(),
        sector_size: scan.sector_size,
        volumes: vec![dirty_volume],
        warnings: vec![],
    };
    manager.register_image_scan(&dirty_scan);
    let dirty_open = opened(manager.open(&dirty_stable_id, None, None).unwrap());
    assert!(!dirty_open.write_enabled);
    assert!(!dirty_open.write_available);
    assert!(dirty_open.dirty);
    assert!(matches!(
        manager.enable_write(&dirty_open.location, false),
        Err(VolumeFsError::Dirty(_))
    ));
}

#[test]
fn manager_reports_unsupported_helper_missing_and_stale_images() {
    let manager = VolumeManager::new("windows");
    let (_dir, path, stable_id) = register_fixture(&manager, "ext4.img.gz");
    // ext4 is readable read-only.
    let opened_volume = opened(manager.open(&stable_id, None, None).unwrap());
    assert!(opened_volume.capabilities.read);
    assert!(!opened_volume.capabilities.write);
    assert!(!opened_volume.write_available);
    assert!(matches!(
        manager.enable_write(&opened_volume.location, false),
        Err(VolumeFsError::ReadOnly(_))
    ));
    // Replacing the image contents invalidates the identity check.
    let (_other_dir, other_path) = materialize_fixture("iso.iso.gz");
    std::fs::copy(&other_path, &path).unwrap();
    manager.flush_and_close(&stable_id).unwrap();
    let error = manager.open(&stable_id, None, None).unwrap_err();
    assert!(matches!(error, VolumeFsError::IdentityMismatch(_)));

    // An APFS image without a helper produces a typed helper-missing error.
    let apfs_scan = VolumeImageScan {
        path: path.to_string_lossy().to_string(),
        file_name: "fake-apfs.img".into(),
        size: 1024 * 1024,
        scheme: PartitionScheme::Whole,
        table_name: "Whole device".into(),
        sector_size: 512,
        volumes: vec![ScannedVolume {
            index: 0,
            scheme: PartitionScheme::Whole,
            name: "Macintosh HD".into(),
            type_label: "Apple APFS".into(),
            offset: 0,
            size: 1024 * 1024,
            bootable: false,
            fs: FsDetection {
                kind: FsKind::Apfs,
                label: Some("Macintosh HD".into()),
                version: Some("APFS".into()),
                ..Default::default()
            },
            read_supported: true,
            write_supported: false,
            access_note: "Read-only".into(),
            mount_point: None,
            mounted: false,
            os_read_only: false,
            stable_id: "vol-apfs-test".into(),
        }],
        warnings: vec![],
    };
    manager.register_image_scan(&apfs_scan);
    let error = manager.open("vol-apfs-test", None, None).unwrap_err();
    assert!(matches!(error, VolumeFsError::HelperMissing { .. }));
    assert!(!error.message().is_empty());

    // Encrypted volumes without the helper are helper-missing, not opened.
    let encrypted_scan = VolumeImageScan {
        path: path.to_string_lossy().to_string(),
        file_name: "bitlocker.img".into(),
        size: 1024 * 1024,
        scheme: PartitionScheme::Whole,
        table_name: "Whole device".into(),
        sector_size: 512,
        volumes: vec![ScannedVolume {
            index: 0,
            scheme: PartitionScheme::Whole,
            name: "BitLocker".into(),
            type_label: "BitLocker".into(),
            offset: 0,
            size: 1024 * 1024,
            bootable: false,
            fs: FsDetection {
                kind: FsKind::Bitlocker,
                ..Default::default()
            },
            read_supported: false,
            write_supported: false,
            access_note: String::new(),
            mount_point: None,
            mounted: false,
            os_read_only: false,
            stable_id: "vol-bitlocker-test".into(),
        }],
        warnings: vec![],
    };
    manager.register_image_scan(&encrypted_scan);
    let error = manager.open("vol-bitlocker-test", None, None).unwrap_err();
    assert!(
        matches!(error, VolumeFsError::HelperMissing { .. }),
        "unexpected error: {error:?}"
    );
    let unlock = manager
        .unlock_encrypted("vol-bitlocker-test", "irrelevant-password")
        .unwrap_err();
    assert!(
        matches!(unlock, VolumeFsError::HelperMissing { .. }),
        "unexpected unlock error: {unlock:?}"
    );
}

#[test]
fn location_path_parsing_rejects_traversal_and_bad_ids() {
    let parsed = VolumeLocationPath::parse("vol-abc123/2/docs/readme.md").unwrap();
    assert_eq!(parsed.device_id, "vol-abc123");
    assert_eq!(parsed.partition_index, 2);
    assert_eq!(parsed.inner, "docs/readme.md");
    assert_eq!(parsed.to_path(), "vol-abc123/2/docs/readme.md");
    assert!(VolumeLocationPath::parse("../2/etc").is_err());
    assert!(VolumeLocationPath::parse("vol-abc/notanumber/x").is_err());
    assert!(VolumeLocationPath::parse("vol-abc/1/../../secret").is_err());
    assert!(VolumeLocationPath::parse("vol abc/1/x").is_err());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fat.img");
    std::fs::write(&path, fixture_bytes("fat16.img.gz")).unwrap();
    let manager = VolumeManager::new("linux");
    let scan = scan_image(&path, "linux").unwrap();
    manager.register_image_scan(&scan);
}
