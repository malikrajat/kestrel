use super::*;
use kestrel_core::{ErrorCode, ProviderKind};
use std::fs;
use std::io::Write;
use std::path::Path;

fn make_zip(path: &Path, entries: &[(&str, &[u8], bool)]) {
    let file = fs::File::create(path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    for (name, data, large) in entries {
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .large_file(*large);
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

fn archive_location_for(path: &Path, inner: &str) -> kestrel_core::LocationRef {
    let mut archive_path = ArchivePath::root(path.to_string_lossy().to_string());
    if !inner.is_empty() {
        archive_path = archive_path.join_inner(inner);
    }
    archive_location(&archive_path)
}

fn test_service() -> (tempfile::TempDir, ArchiveService) {
    let dir = tempfile::tempdir().unwrap();
    let service = ArchiveService::new(dir.path().join("archive-temp"));
    (dir, service)
}

#[test]
fn zip_list_store_and_deflate_and_zip64() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let zip_path = dir.path().join("sample.zip");
    make_zip(
        &zip_path,
        &[
            ("hello.txt", b"hello world hello world", false),
            ("folder/inner.txt", b"inner data", false),
            ("folder/😀 emoji.txt", "unicode".as_bytes(), false),
            ("big64.bin", b"zip64 forced", true),
        ],
    );
    let location = archive_location_for(&zip_path, "");
    let listing = service.list_location(&location, None).unwrap();
    assert_eq!(listing.format, "zip");
    assert_eq!(listing.total_entries, 4);
    let names: Vec<String> = listing.entries.iter().map(|e| e.name.clone()).collect();
    assert!(names.contains(&"hello.txt".to_string()));
    assert!(names.contains(&"folder".to_string()));
    assert!(names.contains(&"big64.bin".to_string()));
    // Folders sort before files and implicit folder has EntryKind::Folder.
    let folder = listing.entries.iter().find(|e| e.name == "folder").unwrap();
    assert_eq!(folder.kind, kestrel_core::EntryKind::Folder);
    assert!(folder.read_only);
    let hello = listing
        .entries
        .iter()
        .find(|e| e.name == "hello.txt")
        .unwrap();
    assert_eq!(hello.kind, kestrel_core::EntryKind::File);
    assert_eq!(hello.size, Some(23));
    assert!(hello.compressed_size.is_some());
    assert!(hello.compression_ratio.is_some());

    let folder_location = archive_location_for(&zip_path, "folder");
    let folder_listing = service.list_location(&folder_location, None).unwrap();
    let inner_names: Vec<String> = folder_listing
        .entries
        .iter()
        .map(|e| e.name.clone())
        .collect();
    assert!(inner_names.contains(&"inner.txt".to_string()));
    assert!(inner_names.contains(&"😀 emoji.txt".to_string()));

    let (index, _) = service
        .index_for_location(&ArchivePath::parse(&folder_location.path).unwrap(), None)
        .unwrap();
    let bytes = read_entry_bytes(&index, "hello.txt", None, 1024).unwrap();
    assert_eq!(bytes, b"hello world hello world");
    let emoji = read_entry_bytes(&index, "folder/😀 emoji.txt", None, 1024).unwrap();
    assert_eq!(emoji, b"unicode");
}

#[test]
fn zip_legacy_cp437_name_is_decoded() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.zip");
    // Minimal single-entry stored ZIP with a CP437 (non-UTF-8) file name.
    let raw_name: &[u8] = b"caf\x82.txt"; // café.txt in CP437
    let data = b"legacy";
    let mut out: Vec<u8> = Vec::new();
    let crc = crc32(data);
    // Local file header
    out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
    out.extend_from_slice(&20u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // stored
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&(raw_name.len() as u16).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(raw_name);
    out.extend_from_slice(data);
    let central_offset = out.len() as u32;
    // Central directory header
    out.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
    out.extend_from_slice(&20u16.to_le_bytes());
    out.extend_from_slice(&20u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&(raw_name.len() as u16).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(raw_name);
    let central_size = out.len() as u32 - central_offset;
    // End of central directory
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    fs::write(&path, out).unwrap();
    let service = ArchiveService::new(dir.path().join("tmp"));
    let index = service.open_index(&path, None).unwrap();
    assert_eq!(index.entries.len(), 1);
    assert_eq!(index.entries[0].name, "café.txt");
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = if crc & 1 != 0 { 0xedb8_8320 } else { 0 };
            crc = (crc >> 1) ^ mask;
        }
    }
    !crc
}

#[test]
fn zip_aes_encrypted_requires_correct_password() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("secret.zip");
    {
        let file = fs::File::create(&path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .with_aes_encryption(zip::AesMode::Aes256, "hunter2");
        writer.start_file("secret.txt", options).unwrap();
        writer.write_all(b"classified").unwrap();
        writer.finish().unwrap();
    }
    let index = service.open_index(&path, None).unwrap();
    assert!(index.encrypted_any);
    assert!(index.entries[0].encrypted);
    let err = read_entry_bytes(&index, "secret.txt", None, 1024).unwrap_err();
    assert_eq!(err.code, ErrorCode::ArchiveEncrypted);
    let err = read_entry_bytes(&index, "secret.txt", Some("wrong"), 1024).unwrap_err();
    assert_eq!(err.code, ErrorCode::ArchiveEncrypted);
    let bytes = read_entry_bytes(&index, "secret.txt", Some("hunter2"), 1024).unwrap();
    assert_eq!(bytes, b"classified");
}

#[test]
fn zip_slip_paths_are_sanitized_with_warnings() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("evil.zip");
    make_zip(
        &path,
        &[
            ("../../etc/passwd", b"evil", false),
            ("/absolute.txt", b"abs", false),
            (r"..\..\windows\system32\evil.dll", b"dll", false),
            ("safe/../ok.txt", b"ok", false),
        ],
    );
    let index = service.open_index(&path, None).unwrap();
    let paths: Vec<&str> = index.entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(
        paths,
        vec![
            "etc/passwd",
            "absolute.txt",
            "windows/system32/evil.dll",
            "ok.txt"
        ]
    );
    assert!(index.entries[0].sanitized);
    assert!(index.entries[1].sanitized);
    assert!(!index.entries[3].sanitized);
    assert!(!index.warnings.is_empty());
}

#[test]
fn expansion_bomb_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bomb.zip");
    // Crafted ZIP: declares 100 MiB uncompressed from 100 bytes compressed
    // (ratio 1,000,000:1).
    let raw_name = b"bomb.bin";
    let uncompressed: u32 = 100 * 1024 * 1024;
    let compressed: u32 = 100;
    let data = vec![0u8; compressed as usize];
    let mut out: Vec<u8> = Vec::new();
    out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
    out.extend_from_slice(&20u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&8u16.to_le_bytes()); // deflate
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&compressed.to_le_bytes());
    out.extend_from_slice(&uncompressed.to_le_bytes());
    out.extend_from_slice(&(raw_name.len() as u16).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(raw_name);
    out.extend_from_slice(&data);
    let central_offset = out.len() as u32;
    out.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
    out.extend_from_slice(&20u16.to_le_bytes());
    out.extend_from_slice(&20u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&8u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&compressed.to_le_bytes());
    out.extend_from_slice(&uncompressed.to_le_bytes());
    out.extend_from_slice(&(raw_name.len() as u16).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(raw_name);
    let central_size = out.len() as u32 - central_offset;
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    fs::write(&path, out).unwrap();
    let service = ArchiveService::new(dir.path().join("tmp"));
    let err = service.open_index(&path, None).unwrap_err();
    assert_eq!(err.code, ErrorCode::ArchiveUnsafe);
}

#[test]
fn corrupt_and_truncated_archives_fail_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let service = ArchiveService::new(dir.path().join("tmp"));
    let bad_zip = dir.path().join("bad.zip");
    fs::write(&bad_zip, b"PK\x03\x04truncated").unwrap();
    let err = service.open_index(&bad_zip, None).unwrap_err();
    assert_eq!(err.code, ErrorCode::ArchiveCorrupt);
    let empty_tar = dir.path().join("empty.tar");
    fs::write(&empty_tar, b"not a tar").unwrap();
    let err = service.open_index(&empty_tar, None).unwrap_err();
    assert!(matches!(
        err.code,
        ErrorCode::ArchiveCorrupt | ErrorCode::InvalidInput
    ));
    let fake_rar = dir.path().join("fake.rar");
    fs::write(&fake_rar, b"Rar!\x1a\x07\x00junk").unwrap();
    if find_7zip().is_none() {
        let err = service.open_index(&fake_rar, None).unwrap_err();
        assert_eq!(err.code, ErrorCode::ProviderUnsupported);
    }
}

#[test]
fn tar_and_targz_and_gz_single_file() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("src");
    fs::create_dir_all(source.join("sub")).unwrap();
    fs::write(source.join("a.txt"), b"alpha").unwrap();
    fs::write(source.join("sub/b.txt"), b"beta beta").unwrap();

    for format in [CompressionFormat::TarGz, CompressionFormat::Tar] {
        let output = dir.path().join(format!("out.{}", format.extension()));
        let options = CompressOptions {
            format,
            level: CompressionLevel::Normal,
            password: None,
        };
        let outcome = compress_to_archive(
            std::slice::from_ref(&source),
            &output,
            &options,
            &mut |_| {},
            &|| Ok(()),
        )
        .unwrap();
        assert_eq!(outcome.files, 2);
        let index = service.open_index(&output, None).unwrap();
        let expected = match format {
            CompressionFormat::Tar => ArchiveFormat::Tar,
            CompressionFormat::TarGz => ArchiveFormat::TarGz,
            _ => unreachable!(),
        };
        assert_eq!(index.format, expected);
        let bytes = read_entry_bytes(&index, "src/sub/b.txt", None, 1024).unwrap();
        assert_eq!(bytes, b"beta beta");
    }

    // Single-file .gz
    let gz_path = dir.path().join("note.txt.gz");
    {
        let file = fs::File::create(&gz_path).unwrap();
        let mut encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        encoder.write_all(b"gzipped content").unwrap();
        encoder.finish().unwrap();
    }
    let index = service.open_index(&gz_path, None).unwrap();
    assert_eq!(index.entries.len(), 1);
    assert_eq!(index.entries[0].name, "note.txt");
    let bytes = read_entry_bytes(&index, "note.txt", None, 1024).unwrap();
    assert_eq!(bytes, b"gzipped content");
}

#[test]
fn sevenz_lzma2_and_encrypted_round_trip() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("data");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("one.txt"), b"sevenzip content ".repeat(100)).unwrap();
    fs::write(source.join("two.bin"), vec![7u8; 2048]).unwrap();

    let plain = dir.path().join("plain.7z");
    let options = CompressOptions {
        format: CompressionFormat::SevenZip,
        level: CompressionLevel::Normal,
        password: None,
    };
    compress_to_archive(
        std::slice::from_ref(&source),
        &plain,
        &options,
        &mut |_| {},
        &|| Ok(()),
    )
    .unwrap();
    let index = service.open_index(&plain, None).unwrap();
    assert_eq!(index.format, ArchiveFormat::SevenZip);
    let bytes = read_entry_bytes(&index, "data/one.txt", None, 4096).unwrap();
    assert_eq!(bytes, b"sevenzip content ".repeat(100));

    let secret = dir.path().join("secret.7z");
    let secret_options = CompressOptions {
        format: CompressionFormat::SevenZip,
        level: CompressionLevel::Fast,
        password: Some("s3cret".to_string()),
    };
    compress_to_archive(
        std::slice::from_ref(&source),
        &secret,
        &secret_options,
        &mut |_| {},
        &|| Ok(()),
    )
    .unwrap();
    let err = service.open_index(&secret, None).unwrap_err();
    assert_eq!(err.code, ErrorCode::ArchiveEncrypted);
    let err = service.open_index(&secret, Some("nope")).unwrap_err();
    assert_eq!(err.code, ErrorCode::ArchiveEncrypted);
    let index = service.open_index(&secret, Some("s3cret")).unwrap();
    let bytes = read_entry_bytes(&index, "data/two.bin", Some("s3cret"), 4096).unwrap();
    assert_eq!(bytes, vec![7u8; 2048]);
    // Debug output never includes the plaintext password.
    let debug = format!("{secret_options:?}");
    assert!(!debug.contains("s3cret"));
}

#[test]
fn zip_round_trip_encryption_levels_and_symlink_alias_items() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("bundle");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("doc.txt"), b"hello zip".repeat(500)).unwrap();
    // Alias file stores the link item itself, not the target contents.
    let target = dir.path().join("target.txt");
    fs::write(&target, b"TARGET CONTENTS").unwrap();
    let desktop = kestrel_core::links::format_desktop_link(
        "Target",
        &kestrel_core::links::path_to_file_url(&target),
        None,
    );
    fs::write(source.join("Target.desktop"), desktop.as_bytes()).unwrap();
    // Trash/temp partial entries are excluded.
    fs::write(source.join(".kestrel-part-123-1"), b"partial").unwrap();

    for (level, password) in [
        (CompressionLevel::Store, None),
        (CompressionLevel::Fast, None),
        (CompressionLevel::Maximum, None),
        (CompressionLevel::Normal, Some("pw")),
    ] {
        let output = dir.path().join(format!(
            "out-{}-{}.zip",
            level.as_str(),
            if password.is_some() { "enc" } else { "plain" }
        ));
        let options = CompressOptions {
            format: CompressionFormat::Zip,
            level,
            password: password.map(|p| p.to_string()),
        };
        let outcome = compress_to_archive(
            std::slice::from_ref(&source),
            &output,
            &options,
            &mut |_| {},
            &|| Ok(()),
        )
        .unwrap();
        assert_eq!(outcome.files, 2);
        assert!(outcome.folders >= 1);
        let index = service.open_index(&output, None).unwrap();
        assert!(!index
            .entries
            .iter()
            .any(|e| e.path.contains(".kestrel-part")));
        let alias_index = index.entry("bundle/Target.desktop").unwrap();
        assert_eq!(alias_index.kind_label, "Link");
        let bytes = read_entry_bytes(&index, "bundle/Target.desktop", password, 4096).unwrap();
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.contains("Type=Link"));
        assert!(text.contains("Target.desktop") || text.contains("target.txt"));
        assert!(!text.contains("TARGET CONTENTS"));
        let doc = read_entry_bytes(&index, "bundle/doc.txt", password, 100_000).unwrap();
        assert_eq!(doc, b"hello zip".repeat(500));
    }
}

#[cfg(unix)]
#[test]
fn tar_symlinks_are_stored_as_links_not_followed() {
    use std::os::unix::fs::symlink;
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("links");
    fs::create_dir_all(&source).unwrap();
    let target = dir.path().join("outside.txt");
    fs::write(&target, b"outside").unwrap();
    symlink(&target, source.join("escape-link")).unwrap();
    let output = dir.path().join("links.tar");
    let options = CompressOptions {
        format: CompressionFormat::Tar,
        level: CompressionLevel::Store,
        password: None,
    };
    compress_to_archive(
        std::slice::from_ref(&source),
        &output,
        &options,
        &mut |_| {},
        &|| Ok(()),
    )
    .unwrap();
    let index = service.open_index(&output, None).unwrap();
    let link = index.entry("links/escape-link").unwrap();
    assert!(link.is_symlink);
    assert_eq!(
        link.link_target.as_deref(),
        Some(target.to_string_lossy().as_ref())
    );
    assert_eq!(
        symlink_target(&index, link, None).unwrap(),
        target.to_string_lossy()
    );
}

#[test]
fn nested_archive_listing_and_temporary_entry_extraction() {
    let (tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let inner_zip = dir.path().join("inner.zip");
    make_zip(&inner_zip, &[("secret.txt", b"nested text", false)]);
    let outer_zip = dir.path().join("outer.zip");
    let inner_bytes = fs::read(&inner_zip).unwrap();
    {
        let file = fs::File::create(&outer_zip).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file("sub/inner.zip", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(&inner_bytes).unwrap();
        writer.finish().unwrap();
    }
    let outer_root = ArchivePath::root(outer_zip.to_string_lossy().to_string());
    let _outer_index = service.index_for_location(&outer_root, None).unwrap().0;
    let nested = outer_root.join_inner("sub").enter_nested("inner.zip");
    let location = archive_location(&nested);
    let listing = service.list_location(&location, None).unwrap();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.entries[0].name, "secret.txt");
    let nested_index = service.index_for_location(&nested, None).unwrap().0;
    assert_eq!(
        read_entry_bytes(&nested_index, "secret.txt", None, 100).unwrap(),
        b"nested text"
    );
    // Temp extraction reuses the session folder and is cleaned on demand.
    let temp = service
        .extract_entry_to_temp(&nested, "secret.txt", None)
        .unwrap();
    assert!(temp.starts_with(service.temp_root()));
    assert_eq!(fs::read(&temp).unwrap(), b"nested text");
    assert!(tmp.path().exists());
    service.cleanup_temp(None);
    let remaining = fs::read_dir(service.temp_root()).unwrap().count();
    assert_eq!(remaining, 0);
    assert!(service.temp_root().exists());
}

#[test]
fn large_archive_lists_lazily_from_central_directory() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("many.zip");
    {
        let file = fs::File::create(&path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        for i in 0..2500 {
            writer
                .start_file(format!("dir-{}/file-{i}.txt", i % 25), options)
                .unwrap();
        }
        writer.finish().unwrap();
    }
    let started = std::time::Instant::now();
    let index = service.open_index(&path, None).unwrap();
    assert_eq!(index.entries.len(), 2500);
    let root_children = index.list_children("");
    assert_eq!(root_children.len(), 25);
    assert!(root_children.iter().all(|entry| entry.is_dir));
    let dir0 = index.list_children("dir-0");
    assert_eq!(dir0.len(), 100);
    // Central-directory indexing of a small-entry archive is fast and does not
    // decompress entry data.
    assert!(started.elapsed().as_millis() < 5000);
}

#[test]
fn parent_navigation_returns_local_or_nested_locations() {
    let (_tmp, service) = test_service();
    let dir = tempfile::tempdir().unwrap();
    let zip_path = dir.path().join("a.zip");
    make_zip(&zip_path, &[("sub/file.txt", b"x", false)]);
    let root = archive_location_for(&zip_path, "");
    let (parent, select) = service.parent_location(&root).unwrap();
    assert_eq!(parent.provider, ProviderKind::Local);
    assert_eq!(parent.path, dir.path().to_string_lossy().to_string());
    assert_eq!(select.as_deref(), Some(zip_path.to_string_lossy().as_ref()));
    let sub = archive_location_for(&zip_path, "sub");
    let (parent, select) = service.parent_location(&sub).unwrap();
    assert_eq!(parent.provider, ProviderKind::Archive);
    assert_eq!(parse_archive_path_inner(&parent.path), "");
    assert!(select.is_none());
    let nested_path = ArchivePath::root(zip_path.to_string_lossy().to_string())
        .join_inner("sub")
        .enter_nested("file.txt");
    let nested_location = archive_location(&nested_path);
    if let Some((parent, select)) = service.parent_location(&nested_location) {
        assert_eq!(parent.provider, ProviderKind::Archive);
        assert!(select.unwrap().starts_with(ENTRY_ID_PREFIX));
    }
}

fn parse_archive_path_inner(path: &str) -> String {
    ArchivePath::parse(path)
        .map(|p| p.inner)
        .unwrap_or_default()
}

#[test]
fn stale_archive_temp_entries_are_pruned_while_fresh_ones_survive() {
    let (_tmp, service) = test_service();
    let old_dir = service.temp_root().join("entry-old");
    let fresh_dir = service.temp_root().join("entry-fresh");
    fs::create_dir_all(&old_dir).unwrap();
    fs::create_dir_all(&fresh_dir).unwrap();
    let old_file = old_dir.join("old.bin");
    let fresh_file = fresh_dir.join("fresh.bin");
    fs::write(&old_file, b"old").unwrap();
    fs::write(&fresh_file, b"fresh").unwrap();
    let old_time = std::time::SystemTime::now() - std::time::Duration::from_secs(48 * 3600);
    fs::OpenOptions::new()
        .write(true)
        .open(&old_file)
        .unwrap()
        .set_modified(old_time)
        .unwrap();
    let removed = service.prune_stale_temp(std::time::Duration::from_secs(24 * 3600));
    assert_eq!(removed, 1);
    assert!(!old_dir.exists());
    assert!(fresh_dir.exists());
    assert!(fresh_file.exists());
    service.trim_memory();
}
