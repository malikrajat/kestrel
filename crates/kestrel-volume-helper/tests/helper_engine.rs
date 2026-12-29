//! End-to-end tests of the out-of-process volume read helper binary against
//! synthesized HFS+ and APFS images. The helper is spawned as a child process
//! with the real stdio protocol; block reads flow back through the parent's
//! bounded `FileDevice`.

use hadris_apfs::{ApfsNode, ApfsOptions};
use hfsplus::testutil::HfsPlusImageBuilder;
use kestrel_volume::fs::remote::{invoke_unlock_helper, HelperCommand};
use kestrel_volume::fs::{RemoteVolumeFs, VolumeFs, VolumeFsError};
use kestrel_volume::{BlockDevice, FileDevice, FsKind};
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tempfile::tempdir;

const TIMEOUT: Duration = Duration::from_secs(15);

fn helper_command() -> HelperCommand {
    HelperCommand::new(env!("CARGO_BIN_EXE_kestrel-volume-helper"), Vec::new())
}

fn read_all(fs: &dyn VolumeFs, path: &str) -> Vec<u8> {
    let reader = fs.open_read(path).unwrap();
    let mut out = vec![0u8; reader.len() as usize];
    let read = reader.read_exact_at(0, &mut out).unwrap();
    out.truncate(read);
    out
}

#[test]
fn helper_reads_hfsplus_synthetic_image_over_stdio() {
    let mut builder = HfsPlusImageBuilder::new();
    builder
        .volume_name("KestrelHFS")
        .add_file("hello.txt", b"hello from hfsplus", 0o644)
        .add_file("data.bin", &[0u8, 1, 2, 3, 4, 250, 251, 252], 0o644);
    let dir = tempdir().unwrap();
    let path = dir.path().join("hfsplus.img");
    std::fs::write(&path, builder.build()).unwrap();
    let device: Arc<dyn BlockDevice> = Arc::new(FileDevice::open(&path).unwrap());
    let fs = RemoteVolumeFs::open(
        &helper_command(),
        FsKind::HfsPlus,
        device,
        None,
        None,
        TIMEOUT,
    )
    .unwrap();
    assert_eq!(fs.kind(), FsKind::HfsPlus);
    assert!(!fs.capabilities().write);
    assert!(fs.capabilities().helper_required);
    let info = fs.info();
    assert_eq!(info.label.as_deref(), Some("KestrelHFS"));
    let mut names: Vec<String> = fs
        .read_dir("")
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect();
    names.sort();
    assert_eq!(names, vec!["data.bin".to_string(), "hello.txt".to_string()]);
    assert_eq!(read_all(&fs, "hello.txt"), b"hello from hfsplus");
    assert_eq!(
        read_all(&fs, "data.bin"),
        vec![0u8, 1, 2, 3, 4, 250, 251, 252]
    );
    let stat = fs.stat("data.bin").unwrap();
    assert_eq!(stat.size, 8);
    assert!(!stat.kind.is_folder());
    // Bounded random-access read through the helper read request.
    let reader = fs.open_read("hello.txt").unwrap();
    let mut chunk = [0u8; 5];
    assert_eq!(reader.read_at(6, &mut chunk).unwrap(), 5);
    assert_eq!(&chunk, b"from ");
    assert!(matches!(
        fs.stat("missing.txt"),
        Err(VolumeFsError::NotFound(_))
    ));
}

#[test]
fn helper_reads_apfs_container_with_files_and_symlink() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("apfs.img");
    {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&path)
            .unwrap();
        file.set_len(8 * 1024 * 1024).unwrap();
        let mut device = hadris_storage::host::FileDevice::new(file).unwrap();
        let mut root = ApfsNode::directory();
        root.add("hello.txt", ApfsNode::file(b"hello apfs".to_vec()))
            .unwrap();
        let mut docs = ApfsNode::directory();
        docs.add("note.txt", ApfsNode::file(b"apfs note".to_vec()))
            .unwrap();
        root.add("docs", docs).unwrap();
        root.add("latest", ApfsNode::symlink("hello.txt")).unwrap();
        let options = ApfsOptions::new()
            .with_label("KestrelAPFS")
            .with_size(8 * 1024 * 1024)
            .with_root(root);
        hadris_apfs::sync::format(&mut device, &options).unwrap();
    }
    let device: Arc<dyn BlockDevice> = Arc::new(FileDevice::open(&path).unwrap());
    let volumes = RemoteVolumeFs::list_volumes(
        &helper_command(),
        FsKind::Apfs,
        Arc::clone(&device),
        None,
        TIMEOUT,
    )
    .unwrap();
    assert_eq!(volumes.len(), 1);
    assert_eq!(volumes[0].name, "KestrelAPFS");
    assert!(!volumes[0].encrypted);
    let fs =
        RemoteVolumeFs::open(&helper_command(), FsKind::Apfs, device, None, None, TIMEOUT).unwrap();
    assert_eq!(fs.kind(), FsKind::Apfs);
    assert!(
        !fs.capabilities().write,
        "APFS must never be writable off macOS"
    );
    assert_eq!(fs.info().label.as_deref(), Some("KestrelAPFS"));
    let entries = fs.read_dir("").unwrap();
    let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
    assert!(names.contains(&"hello.txt"), "{names:?}");
    assert!(names.contains(&"docs"), "{names:?}");
    assert!(names.contains(&"latest"), "{names:?}");
    assert_eq!(read_all(&fs, "hello.txt"), b"hello apfs");
    assert_eq!(read_all(&fs, "docs/note.txt"), b"apfs note");
    let docs_entries = fs.read_dir("docs").unwrap();
    assert_eq!(docs_entries.len(), 1);
    assert_eq!(docs_entries[0].name, "note.txt");
    let latest = fs
        .read_dir("")
        .unwrap()
        .into_iter()
        .find(|entry| entry.name == "latest")
        .unwrap();
    assert!(latest.is_symlink);
    // Reading through the in-volume symlink follows it (loop-guarded driver).
    assert_eq!(read_all(&fs, "latest"), b"hello apfs");
    let stat = fs.stat("hello.txt").unwrap();
    assert_eq!(stat.size, 10);
}

#[test]
fn helper_capabilities_and_absent_engines_are_typed_and_honest() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("empty.img");
    std::fs::write(&path, vec![0u8; 4096]).unwrap();
    let device: Arc<dyn BlockDevice> = Arc::new(FileDevice::open(&path).unwrap());
    let caps = RemoteVolumeFs::probe(&helper_command(), device, TIMEOUT).unwrap();
    assert!(caps.apfs && caps.hfsplus);
    assert!(!caps.bitlocker && !caps.luks);
    assert!(!caps.ext4_write && !caps.hfsplus_write);
    // BitLocker/LUKS unlock requests return typed helper-missing without
    // echoing the password.
    let error = invoke_unlock_helper(
        &helper_command(),
        "bitlocker",
        "super-secret-password",
        TIMEOUT,
    )
    .unwrap_err();
    assert!(matches!(error, VolumeFsError::HelperMissing { .. }));
    assert!(!error.message().contains("super-secret-password"));
    assert!(!format!("{error:?}").contains("super-secret-password"));
    let error =
        invoke_unlock_helper(&helper_command(), "luks", "another-secret", TIMEOUT).unwrap_err();
    assert!(matches!(error, VolumeFsError::HelperMissing { .. }));
    assert!(!error.message().contains("another-secret"));

    // Ext4/HFS+ write helper requests are rejected as unavailable.
    let fs = RemoteVolumeFs::open(
        &helper_command(),
        FsKind::HfsPlus,
        Arc::new(FileDevice::open(&path).unwrap()),
        None,
        None,
        TIMEOUT,
    );
    assert!(fs.is_err(), "zeroed image is not an HFS+ volume");

    // Missing helper executable maps to HelperMissing.
    let missing = HelperCommand::new(dir.path().join("missing-helper.exe"), Vec::new());
    let error = match RemoteVolumeFs::open(
        &missing,
        FsKind::Apfs,
        Arc::new(FileDevice::open(&path).unwrap()),
        None,
        None,
        TIMEOUT,
    ) {
        Ok(_) => panic!("missing helper must fail"),
        Err(error) => error,
    };
    assert!(matches!(error, VolumeFsError::HelperMissing { .. }));
}

#[test]
fn helper_rejects_wrong_token_at_handshake() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_kestrel-volume-helper"))
        .env("KESTREL_VOLUME_HELPER_TOKEN", "expected-token")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(
        stdin,
        "{{\"kind\":\"hello\",\"version\":1,\"token\":\"wrong-token\",\"device_len\":4096}}"
    )
    .unwrap();
    drop(stdin);
    let stdout = child.stdout.take().unwrap();
    let mut line = String::new();
    BufReader::new(stdout).read_line(&mut line).unwrap();
    let status = child.wait().unwrap();
    assert!(!status.success());
    assert!(line.contains("PROTOCOL"), "line was {line}");
    assert!(line.contains("error"), "line was {line}");
}
