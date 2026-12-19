//! Kestrel preview crate (Phase 7).
//!
//! Tauri-free preview framework: handler registry by MIME/extension, bounded
//! built-in handlers for media/documents/containers/office/unknown files,
//! SVG/HTML sanitization support, bounded disk+memory cache keyed by identity +
//! mtime + length, typed fallback statuses (`UNSUPPORTED`, `TOO_LARGE`,
//! `CORRUPT`, `ENCRYPTED`) and Quick Actions v1 image rotation with atomic
//! replace/save-a-copy and lossless undo.

mod archive;
mod error;
mod handlers;
mod misc;
mod office;
mod quick_actions;
mod rotate;
mod sanitize;
mod service;
mod types;

pub use archive::archive_preview;
pub use error::PreviewError;
pub use handlers::{
    build_document, decode_text_bytes, detect_kind, extension_mime, extension_of, file_name_for,
    parse_csv_rows, pretty_xml, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES, MAX_IMAGE_BYTES,
    MAX_MEDIA_BYTES, MAX_PDF_BYTES, MAX_STRUCTURED_BYTES, MAX_SVG_BYTES,
};
pub use misc::{folder_preview, parse_font_names};
pub use office::{office_builtin_preview, office_libreoffice_preview};
pub use quick_actions::{
    convert_image_file, create_pdf_from_images, undo_quick_action, ConvertImageRequest,
    ConvertImageResult, CreatePdfRequest, CreatePdfResult, QuickUndoResult,
};
pub use rotate::{rotate_image_file, undo_rotate};
pub use sanitize::{sanitize_svg, svg_dimensions};
pub use service::PreviewService;
pub use types::{
    ArchiveEntry, FolderChild, OfficeSection, PreviewCacheClearResult, PreviewCacheInfo,
    PreviewContent, PreviewDocument, PreviewOptions, PreviewStatus, RotateDirection,
    RotateImageResult, RotateMode, RotateUndoResult,
};

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::fs;
    use std::io::Write;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn write_png(path: &Path, width: u32, height: u32, color: Rgba<u8>) {
        let mut bytes = Vec::new();
        RgbaImage::from_pixel(width, height, color)
            .write_to(&mut std::io::Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn registry_selects_handlers_by_magic_and_extension() {
        assert_eq!(detect_kind(Path::new("a.PNG"), Some("image/png")), "image");
        assert_eq!(
            detect_kind(Path::new("a.svg"), Some("image/svg+xml")),
            "svg"
        );
        assert_eq!(
            detect_kind(Path::new("a.pdf"), Some("application/pdf")),
            "pdf"
        );
        assert_eq!(
            detect_kind(Path::new("a.md"), Some("text/markdown")),
            "markdown"
        );
        assert_eq!(detect_kind(Path::new("a.html"), None), "html");
        assert_eq!(detect_kind(Path::new("a.csv"), None), "csv");
        assert_eq!(detect_kind(Path::new("a.json"), None), "json");
        assert_eq!(detect_kind(Path::new("a.xml"), None), "xml");
        assert_eq!(detect_kind(Path::new("a.woff2"), None), "font");
        assert_eq!(
            detect_kind(Path::new("a.zip"), Some("application/zip")),
            "archive"
        );
        assert_eq!(detect_kind(Path::new("a.tar"), None), "archive");
        assert_eq!(detect_kind(Path::new("a.7z"), None), "archive");
        assert_eq!(detect_kind(Path::new("a.docx"), None), "office");
        assert_eq!(detect_kind(Path::new("a.lnk"), None), "shortcut");
        assert_eq!(detect_kind(Path::new("a.exe"), None), "executable");
        assert_eq!(detect_kind(Path::new("a.rs"), Some("text/x-rust")), "text");
        assert_eq!(detect_kind(Path::new("a.bin"), None), "unknown");
    }

    #[test]
    fn image_preview_returns_data_url_and_detects_corrupt_and_oversized() {
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("pixel.png");
        write_png(&good, 12, 8, Rgba([10, 20, 30, 255]));
        let doc = build_document(&good, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        assert_eq!(doc.kind, "image");
        assert_eq!(doc.metadata.width, Some(12));
        assert_eq!(doc.metadata.height, Some(8));
        match doc.content.unwrap() {
            PreviewContent::Image {
                data_url,
                mime,
                width,
                height,
                animated,
            } => {
                assert!(data_url.starts_with("data:image/png;base64,"));
                assert_eq!(mime, "image/png");
                assert_eq!(width, Some(12));
                assert_eq!(height, Some(8));
                assert!(!animated);
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let corrupt = dir.path().join("broken.png");
        let mut bytes = fs::read(&good).unwrap();
        bytes.truncate(bytes.len() / 2);
        fs::write(&corrupt, bytes).unwrap();
        let corrupt_doc = build_document(&corrupt, &PreviewOptions::default(), &|| false);
        assert_eq!(corrupt_doc.status, PreviewStatus::Corrupt);

        let svg = dir.path().join("vec.svg");
        fs::write(
            &svg,
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><script>alert(1)</script><rect onclick="x()" width="20" height="10" fill="red"/></svg>"#,
        )
        .unwrap();
        let svg_doc = build_document(&svg, &PreviewOptions::default(), &|| false);
        assert_eq!(svg_doc.kind, "svg");
        let PreviewContent::Svg {
            svg: cleaned,
            width,
            height,
        } = svg_doc.content.unwrap()
        else {
            panic!("expected svg content");
        };
        assert_eq!((width, height), (Some(20), Some(10)));
        assert!(!cleaned.to_lowercase().contains("script"));
        assert!(!cleaned.contains("onclick"));
    }

    #[test]
    fn text_preview_handles_encodings_truncation_and_binary() {
        let dir = tempfile::tempdir().unwrap();
        let utf16 = dir.path().join("wide.txt");
        let mut bytes = vec![0xff, 0xfe];
        for unit in "line one\nline two".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&utf16, bytes).unwrap();
        let doc = build_document(&utf16, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Text {
                text,
                encoding,
                line_count,
                ..
            } => {
                assert_eq!(encoding, "UTF-16 LE");
                assert_eq!(line_count, 2);
                assert!(text.contains("line one"));
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let big = dir.path().join("big.log");
        fs::write(&big, "a".repeat(5000)).unwrap();
        let options = PreviewOptions {
            max_text_bytes: 1024,
            ..Default::default()
        };
        let truncated = build_document(&big, &options, &|| false);
        assert!(truncated.truncated);
        assert!(truncated.message.unwrap().contains("1024"));

        let binary = dir.path().join("fake.txt");
        let binary_bytes: Vec<u8> = (0..512).map(|index| (index % 8) as u8).collect();
        fs::write(&binary, binary_bytes).unwrap();
        let binary_doc = build_document(&binary, &PreviewOptions::default(), &|| false);
        assert_eq!(binary_doc.status, PreviewStatus::Unsupported);
    }

    #[test]
    fn structured_previews_parse_csv_json_and_xml() {
        let dir = tempfile::tempdir().unwrap();
        let csv = dir.path().join("data.csv");
        fs::write(
            &csv,
            "name,note\n\"a,b\",\"quoted \"\"value\"\"\"\nsecond,row\n",
        )
        .unwrap();
        let csv_doc = build_document(&csv, &PreviewOptions::default(), &|| false);
        match csv_doc.content.unwrap() {
            PreviewContent::Csv {
                rows,
                total_rows,
                truncated,
            } => {
                assert_eq!(rows.len(), 3);
                assert_eq!(total_rows, 3);
                assert!(!truncated);
                assert_eq!(rows[1][0], "a,b");
                assert_eq!(rows[1][1], "quoted \"value\"");
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let json = dir.path().join("data.json");
        fs::write(&json, r#"{"a":[1,2],"b":"x"}"#).unwrap();
        let json_doc = build_document(&json, &PreviewOptions::default(), &|| false);
        match json_doc.content.unwrap() {
            PreviewContent::Structured { format, text, .. } => {
                assert_eq!(format, "json");
                assert!(text.contains("\n"));
                assert!(text.contains("\"b\": \"x\""));
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let xml = dir.path().join("data.xml");
        fs::write(&xml, "<root><item>one</item><item>two</item></root>").unwrap();
        let xml_doc = build_document(&xml, &PreviewOptions::default(), &|| false);
        match xml_doc.content.unwrap() {
            PreviewContent::Structured { format, text, .. } => {
                assert_eq!(format, "xml");
                assert!(text.lines().count() >= 3);
                assert!(text.contains("  <item>one</item>"));
            }
            other => panic!("unexpected content: {other:?}"),
        }
    }

    #[test]
    fn pdf_preview_detects_valid_encrypted_and_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("doc.pdf");
        fs::write(
            &pdf,
            "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF",
        )
        .unwrap();
        let doc = build_document(&pdf, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Pdf {
                byte_length,
                encrypted,
                ..
            } => {
                assert!(byte_length > 10);
                assert!(!encrypted);
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let encrypted_pdf = dir.path().join("secret.pdf");
        fs::write(
            &encrypted_pdf,
            "%PDF-1.7\ntrailer << /Encrypt 5 0 R /Root 1 0 R >>\n%%EOF",
        )
        .unwrap();
        let encrypted_doc = build_document(&encrypted_pdf, &PreviewOptions::default(), &|| false);
        match encrypted_doc.content.unwrap() {
            PreviewContent::Pdf { encrypted, .. } => assert!(encrypted),
            other => panic!("unexpected content: {other:?}"),
        }

        let corrupt = dir.path().join("broken.pdf");
        fs::write(&corrupt, "not a pdf").unwrap();
        let corrupt_doc = build_document(&corrupt, &PreviewOptions::default(), &|| false);
        assert_eq!(corrupt_doc.status, PreviewStatus::Corrupt);
    }

    #[test]
    fn audio_preview_returns_playable_payload_and_rejects_unsupported_video() {
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("tone.wav");
        let mut bytes = b"RIFF".to_vec();
        bytes.extend_from_slice(&36u32.to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&44_100u32.to_le_bytes());
        bytes.extend_from_slice(&88_200u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&0u32.to_le_bytes());
        fs::write(&wav, bytes).unwrap();
        let doc = build_document(&wav, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.kind, "audio");
        match doc.content.unwrap() {
            PreviewContent::Audio { data_url, mime, .. } => {
                assert!(data_url.starts_with("data:audio/wav;base64,"));
                assert_eq!(mime, "audio/wav");
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let mkv = dir.path().join("clip.mkv");
        fs::write(&mkv, b"\x1a\x45\xdf\xa3rest").unwrap();
        let mkv_doc = build_document(&mkv, &PreviewOptions::default(), &|| false);
        assert_eq!(mkv_doc.status, PreviewStatus::Unsupported);
    }

    #[test]
    fn archive_preview_lists_valid_7z_created_by_writer() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("inside.txt");
        fs::write(&source, b"seven zip contents").unwrap();
        let archive_path = dir.path().join("bundle.7z");
        sevenz_rust2::compress_to_path(&source, &archive_path).unwrap();
        let doc = build_document(&archive_path, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Archive {
                format,
                entries,
                total_entries,
                ..
            } => {
                assert_eq!(format, "7z");
                assert_eq!(total_entries, 1);
                assert_eq!(entries[0].name, "inside.txt");
                assert_eq!(entries[0].size, 18);
            }
            other => panic!("unexpected content: {other:?}"),
        }
    }

    #[test]
    fn archive_preview_lists_zip_tar_and_corrupt_7z() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("bundle.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("readme.txt", options).unwrap();
            zip.write_all(b"hello").unwrap();
            zip.add_directory("folder/", options).unwrap();
            zip.finish().unwrap();
        }
        let doc = build_document(&zip_path, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Archive {
                format,
                entries,
                total_entries,
                truncated,
            } => {
                assert_eq!(format, "zip");
                assert_eq!(total_entries, 2);
                assert!(!truncated);
                assert_eq!(entries[0].name, "readme.txt");
                assert_eq!(entries[0].size, 5);
                assert!(entries[1].is_dir);
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let tar_path = dir.path().join("bundle.tar");
        let mut tar = Vec::new();
        let mut header = [0u8; 512];
        header[..8].copy_from_slice(b"file.txt");
        header[100..108].copy_from_slice(b"0000644\0");
        header[108..116].copy_from_slice(b"0000000\0");
        header[116..124].copy_from_slice(b"0000000\0");
        header[124..136].copy_from_slice(b"00000000005\0");
        header[136..148].copy_from_slice(b"00000000000\0");
        header[148..156].copy_from_slice(b"        ");
        header[156] = b'0';
        header[257..263].copy_from_slice(b"ustar\0");
        let checksum: u32 = header.iter().map(|byte| *byte as u32).sum();
        header[148..156].copy_from_slice(format!("{checksum:06o}\0 ").as_bytes());
        tar.extend_from_slice(&header);
        let mut data = [0u8; 512];
        data[..5].copy_from_slice(b"hello");
        tar.extend_from_slice(&data);
        tar.extend_from_slice(&[0u8; 1024]);
        fs::write(&tar_path, tar).unwrap();
        let tar_doc = build_document(&tar_path, &PreviewOptions::default(), &|| false);
        match tar_doc.content.unwrap() {
            PreviewContent::Archive {
                format, entries, ..
            } => {
                assert_eq!(format, "tar");
                assert_eq!(entries.len(), 1);
                assert_eq!(entries[0].name, "file.txt");
                assert_eq!(entries[0].size, 5);
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let bad7z = dir.path().join("bad.7z");
        fs::write(&bad7z, b"not a seven zip").unwrap();
        let bad_doc = build_document(&bad7z, &PreviewOptions::default(), &|| false);
        assert_eq!(bad_doc.status, PreviewStatus::Corrupt);
    }

    #[test]
    fn office_preview_extracts_docx_ooxml_text_and_handles_encrypted_ole() {
        let dir = tempfile::tempdir().unwrap();
        let docx = dir.path().join("letter.docx");
        {
            let file = fs::File::create(&docx).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("[Content_Types].xml", options).unwrap();
            zip.write_all(br#"<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#).unwrap();
            zip.start_file("word/document.xml", options).unwrap();
            zip.write_all(br#"<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> World &amp; Co</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
            zip.start_file("docProps/core.xml", options).unwrap();
            zip.write_all(br#"<cp:coreProperties><dc:title>Letter</dc:title></cp:coreProperties>"#)
                .unwrap();
            zip.finish().unwrap();
        }
        let doc = build_document(&docx, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Office {
                format, sections, ..
            } => {
                assert_eq!(format, "docx");
                assert_eq!(sections.len(), 1);
                assert!(sections[0].text.contains("Hello World & Co"));
                assert!(sections[0].text.contains("Second paragraph"));
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let encrypted = dir.path().join("legacy.docx");
        fs::write(
            &encrypted,
            [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0],
        )
        .unwrap();
        let enc_doc = build_document(&encrypted, &PreviewOptions::default(), &|| false);
        assert_eq!(enc_doc.status, PreviewStatus::Encrypted);

        let disabled = PreviewOptions {
            office_builtin_extraction: false,
            libreoffice_path: Some("Z:\\definitely-missing\\soffice.exe".into()),
            ..Default::default()
        };
        let off_doc = build_document(&docx, &disabled, &|| false);
        assert_eq!(off_doc.status, PreviewStatus::Unsupported);
    }

    #[test]
    fn office_preview_extracts_xlsx_shared_strings_and_pptx_slides() {
        let dir = tempfile::tempdir().unwrap();
        let xlsx = dir.path().join("budget.xlsx");
        {
            let file = fs::File::create(&xlsx).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("[Content_Types].xml", options).unwrap();
            zip.write_all(br#"<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#).unwrap();
            zip.start_file("xl/workbook.xml", options).unwrap();
            zip.write_all(
                br#"<workbook><sheets><sheet name="Summary" sheetId="1"/></sheets></workbook>"#,
            )
            .unwrap();
            zip.start_file("xl/sharedStrings.xml", options).unwrap();
            zip.write_all(
                br#"<sst><si><t>Item</t></si><si><t>Amount</t></si><si><t>Coffee</t></si></sst>"#,
            )
            .unwrap();
            zip.start_file("xl/worksheets/sheet1.xml", options).unwrap();
            zip.write_all(br#"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>"#).unwrap();
            zip.finish().unwrap();
        }
        let doc = build_document(&xlsx, &PreviewOptions::default(), &|| false);
        match doc.content.unwrap() {
            PreviewContent::Office {
                format, sections, ..
            } => {
                assert_eq!(format, "xlsx");
                assert_eq!(sections[0].name, "Summary");
                assert!(sections[0].text.contains("Item\tAmount"));
                assert!(sections[0].text.contains("Coffee\t42"));
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let pptx = dir.path().join("deck.pptx");
        {
            let file = fs::File::create(&pptx).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("[Content_Types].xml", options).unwrap();
            zip.write_all(br#"<Types><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>"#).unwrap();
            zip.start_file("ppt/presentation.xml", options).unwrap();
            zip.write_all(br#"<p:presentation><p:sldIdLst><p:sldId id="256"/><p:sldId id="257"/></p:sldIdLst></p:presentation>"#).unwrap();
            zip.start_file("ppt/slides/slide1.xml", options).unwrap();
            zip.write_all(br#"<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>First slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#).unwrap();
            zip.start_file("ppt/slides/slide2.xml", options).unwrap();
            zip.write_all(br#"<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Second slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#).unwrap();
            zip.finish().unwrap();
        }
        let pptx_doc = build_document(&pptx, &PreviewOptions::default(), &|| false);
        match pptx_doc.content.unwrap() {
            PreviewContent::Office {
                format, sections, ..
            } => {
                assert_eq!(format, "pptx");
                assert_eq!(sections.len(), 2);
                assert_eq!(sections[1].name, "Slide 2");
                assert!(sections[1].text.contains("Second slide"));
            }
            other => panic!("unexpected content: {other:?}"),
        }
    }

    #[test]
    fn folder_font_shortcut_and_unknown_previews_provide_metadata_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("album");
        fs::create_dir(&folder).unwrap();
        write_png(&folder.join("a.png"), 4, 4, Rgba([1, 2, 3, 255]));
        let folder_doc = build_document(&folder, &PreviewOptions::default(), &|| false);
        assert_eq!(folder_doc.kind, "folder");
        assert!(matches!(
            folder_doc.content,
            Some(PreviewContent::Folder { .. })
        ));

        let desktop = dir.path().join("app.desktop");
        fs::write(
            &desktop,
            "[Desktop Entry]\nType=Application\nName=Demo App\nExec=/usr/bin/demo %U\n",
        )
        .unwrap();
        let desktop_doc = build_document(&desktop, &PreviewOptions::default(), &|| false);
        match desktop_doc.content.unwrap() {
            PreviewContent::Shortcut { target, .. } => {
                assert_eq!(target.as_deref(), Some("/usr/bin/demo %U"))
            }
            other => panic!("unexpected content: {other:?}"),
        }

        let unknown = dir.path().join("mystery.bin");
        fs::write(&unknown, [1, 2, 3, 4]).unwrap();
        let unknown_doc = build_document(&unknown, &PreviewOptions::default(), &|| false);
        assert_eq!(unknown_doc.status, PreviewStatus::Unsupported);
        assert_eq!(unknown_doc.kind, "unknown");
        assert_eq!(unknown_doc.size, Some(4));

        let missing = dir.path().join("missing.txt");
        let missing_doc = build_document(&missing, &PreviewOptions::default(), &|| false);
        assert_eq!(missing_doc.status, PreviewStatus::NotFound);
    }

    #[test]
    fn malformed_fuzz_like_files_never_panic_and_return_typed_statuses() {
        let dir = tempfile::tempdir().unwrap();
        let samples: [(&str, &[u8]); 12] = [
            ("bad.png", b"\x89PNG\r\n\x1a\ngarbage"),
            ("bad.svg", b"<svg><rect onclick=\"x\""),
            ("bad.pdf", b"%PDF-1.4\nnot really a pdf"),
            ("bad.zip", b"PK\x03\x04broken"),
            ("bad.docx", b"PK\x03\x04broken"),
            ("bad.tar", b"short"),
            ("bad.ttf", b"not a font"),
            ("bad.csv", &[0xff, 0xfe, 0x00, 0xd8, 0x00]),
            ("bad.json", b"{\"broken\": "),
            ("bad.xml", b"<root><unclosed>"),
            ("bad.mp3", b"ID3\x03\x00\x00\x00\x00\x00\x08garbage"),
            (
                "bad.mp4",
                b"\x00\x00\x00\x10ftypisom\x00\x00\x00\x00garbage",
            ),
        ];
        for (name, bytes) in samples {
            let path = dir.path().join(name);
            fs::write(&path, bytes).unwrap();
            let doc = build_document(&path, &PreviewOptions::default(), &|| false);
            assert!(
                matches!(
                    doc.status,
                    PreviewStatus::Ready
                        | PreviewStatus::Unsupported
                        | PreviewStatus::Corrupt
                        | PreviewStatus::Encrypted
                        | PreviewStatus::TooLarge
                ),
                "{name} produced unexpected status {:?}",
                doc.status
            );
            if doc.status != PreviewStatus::Ready {
                assert!(
                    doc.message.is_some(),
                    "{name} fallback should explain itself"
                );
            }
        }
    }

    #[test]
    fn text_preview_neutralizes_control_and_escape_sequences() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("escape.log");
        fs::write(&path, b"hello\0world\x1b[31mred\x07").unwrap();
        let doc = build_document(&path, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Text { text, .. } => {
                assert!(!text.contains('\0'));
                assert!(!text.contains('\x1b'));
                assert!(!text.contains('\x07'));
                assert!(text.contains("hello"));
                assert!(text.contains('\u{fffd}'));
            }
            other => panic!("unexpected content: {other:?}"),
        }
    }

    #[test]
    fn font_preview_reads_family_and_returns_data_url() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("DemoFont.ttf");
        let mut strings = Vec::new();
        let mut records: Vec<[u8; 12]> = Vec::new();
        for (id, text) in [(1u16, "Demo Sans"), (2u16, "Bold")] {
            let encoded: Vec<u8> = text.encode_utf16().flat_map(|w| w.to_be_bytes()).collect();
            let offset = strings.len() as u16;
            strings.extend_from_slice(&encoded);
            let mut record = [0u8; 12];
            record[0..2].copy_from_slice(&3u16.to_be_bytes());
            record[2..4].copy_from_slice(&1u16.to_be_bytes());
            record[4..6].copy_from_slice(&0x0409u16.to_be_bytes());
            record[6..8].copy_from_slice(&id.to_be_bytes());
            record[8..10].copy_from_slice(&(encoded.len() as u16).to_be_bytes());
            record[10..12].copy_from_slice(&offset.to_be_bytes());
            records.push(record);
        }
        let mut name_table = Vec::new();
        name_table.extend_from_slice(&0u16.to_be_bytes());
        name_table.extend_from_slice(&(records.len() as u16).to_be_bytes());
        name_table.extend_from_slice(&((6 + records.len() * 12) as u16).to_be_bytes());
        for record in &records {
            name_table.extend_from_slice(record);
        }
        name_table.extend_from_slice(&strings);
        let mut font = Vec::new();
        font.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        font.extend_from_slice(&1u16.to_be_bytes());
        font.extend_from_slice(&16u16.to_be_bytes());
        font.extend_from_slice(&0u16.to_be_bytes());
        font.extend_from_slice(&0u16.to_be_bytes());
        font.extend_from_slice(b"name");
        font.extend_from_slice(&0u32.to_be_bytes());
        font.extend_from_slice(&28u32.to_be_bytes());
        font.extend_from_slice(&(name_table.len() as u32).to_be_bytes());
        font.extend_from_slice(&name_table);
        fs::write(&path, font).unwrap();
        let doc = build_document(&path, &PreviewOptions::default(), &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        match doc.content.unwrap() {
            PreviewContent::Font {
                family,
                subfamily,
                data_url,
                format,
            } => {
                assert_eq!(family, "Demo Sans");
                assert_eq!(subfamily, "Bold");
                assert_eq!(format, "ttf");
                assert!(data_url.starts_with("data:font/ttf;base64,"));
            }
            other => panic!("unexpected content: {other:?}"),
        }
    }

    #[test]
    fn service_cache_hits_disk_invalidates_and_prunes() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("previews");
        let undo = dir.path().join("undo");
        let note = dir.path().join("note.txt");
        fs::write(&note, "hello preview cache").unwrap();
        let service = PreviewService::new(cache.clone(), undo.clone());
        let options = PreviewOptions::default();
        let first = service.preview(&note.to_string_lossy(), &options, &|| false, 1024 * 1024);
        assert!(!first.cache_hit);
        assert_eq!(first.status, PreviewStatus::Ready);
        let second = service.preview(&note.to_string_lossy(), &options, &|| false, 1024 * 1024);
        assert!(second.cache_hit);
        assert_eq!(service.disk_entries(), 1);
        assert!(service.disk_bytes() > 0);
        assert!(service.cache_info(1024 * 1024).memory_entries >= 1);

        // Cold memory, warm disk cache.
        let warm = PreviewService::new(cache.clone(), undo.clone());
        let third = warm.preview(&note.to_string_lossy(), &options, &|| false, 1024 * 1024);
        assert!(third.cache_hit);
        assert_eq!(third.content, second.content);

        // Modifying the file changes the key -> new entry.
        fs::write(&note, "changed content now").unwrap();
        let fourth = warm.preview(&note.to_string_lossy(), &options, &|| false, 1024 * 1024);
        assert!(!fourth.cache_hit);
        match fourth.content.unwrap() {
            PreviewContent::Text { text, .. } => assert!(text.contains("changed")),
            other => panic!("unexpected content: {other:?}"),
        }
        assert_eq!(warm.disk_entries(), 2);

        // Prune keeps newest files under limit.
        let removed = warm.prune_to_limit(1);
        assert!(removed > 0);
        assert!(warm.disk_bytes() <= 1);

        // Re-populate and clear everything.
        let fresh = PreviewService::new(cache.clone(), undo.clone());
        fresh.preview(&note.to_string_lossy(), &options, &|| false, 1024 * 1024);
        assert!(fresh.disk_entries() >= 1);
        let cleared = fresh.clear_cache();
        assert!(cleared.removed_files >= 1);
        assert_eq!(fresh.disk_bytes(), 0);
        assert_eq!(fresh.cache_info(1024 * 1024).memory_entries, 0);
    }

    #[test]
    fn corrupt_thumbnail_preview_cache_entry_is_rebuilt_not_fatal() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("previews");
        let undo = dir.path().join("undo");
        let note = dir.path().join("corrupt-cache.txt");
        fs::write(&note, "cache resilience").unwrap();
        let options = PreviewOptions::default();
        let first = PreviewService::new(cache.clone(), undo.clone()).preview(
            &note.to_string_lossy(),
            &options,
            &|| false,
            1024 * 1024,
        );
        assert_eq!(first.status, PreviewStatus::Ready);

        // Corrupt the persisted cache entry (simulating a torn write / crash).
        let entry = fs::read_dir(&cache)
            .unwrap()
            .filter_map(|item| item.ok())
            .map(|item| item.path())
            .find(|path| path.is_file())
            .expect("disk cache entry exists");
        fs::write(&entry, b"{not valid json").unwrap();

        let recovered = PreviewService::new(cache.clone(), undo).preview(
            &note.to_string_lossy(),
            &options,
            &|| false,
            1024 * 1024,
        );
        assert_eq!(recovered.status, PreviewStatus::Ready);
        assert!(!recovered.cache_hit, "corrupt entry must not be served");
        assert!(recovered.content.is_some());
        // The rebuilt entry is valid JSON again and serves subsequent requests.
        let rebuilt = fs::read_to_string(&entry).unwrap();
        assert!(rebuilt.contains("\"status\""));
        let second = PreviewService::new(cache, dir.path().join("undo2")).preview(
            &note.to_string_lossy(),
            &options,
            &|| false,
            1024 * 1024,
        );
        assert!(second.cache_hit);
    }

    #[test]
    fn service_memory_cap_evicts_lru_and_cancel_is_not_cached() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("previews");
        let undo = dir.path().join("undo");
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        fs::write(&a, "alpha ".repeat(100)).unwrap();
        fs::write(&b, "beta ".repeat(100)).unwrap();
        let service = PreviewService::with_memory_cap(cache, undo, 2000);
        let options = PreviewOptions::default();
        service.preview(&a.to_string_lossy(), &options, &|| false, 0);
        service.preview(&b.to_string_lossy(), &options, &|| false, 0);
        let info = service.cache_info(0);
        assert!(info.memory_bytes <= info.memory_cap_bytes);
        assert_eq!(info.memory_entries, 1);

        let cancelled = AtomicBool::new(true);
        let doc = service.preview(
            &a.to_string_lossy(),
            &options,
            &|| cancelled.load(Ordering::SeqCst),
            0,
        );
        assert_eq!(doc.status, PreviewStatus::Cancelled);
        assert!(cancelled.load(Ordering::SeqCst));
    }

    #[test]
    fn rotate_image_overwrites_atomically_supports_copy_and_undo_restores_original() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("previews");
        let undo = dir.path().join("undo");
        let image_dir = dir.path().join("pics");
        fs::create_dir(&image_dir).unwrap();
        let image_path = image_dir.join("photo.png");
        write_png(&image_path, 4, 2, Rgba([255, 0, 0, 255]));
        let original_bytes = fs::read(&image_path).unwrap();
        let service = PreviewService::new(cache, undo);

        let rotated = service
            .rotate_image(
                &image_path.to_string_lossy(),
                RotateDirection::Right,
                RotateMode::Overwrite,
            )
            .unwrap();
        assert_eq!(rotated.width, 2);
        assert_eq!(rotated.height, 4);
        assert_eq!(rotated.format, "png");
        let undo_id = rotated.undo_id.clone().expect("overwrite records undo");
        let after = fs::read(&image_path).unwrap();
        assert_ne!(after, original_bytes);
        let decoded = image::load_from_memory(&after).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (2, 4));

        // Copy mode leaves the original untouched and uses Finder-like naming.
        let copy = service
            .rotate_image(
                &image_path.to_string_lossy(),
                RotateDirection::Left,
                RotateMode::Copy,
            )
            .unwrap();
        assert!(copy.undo_id.is_none());
        assert_ne!(Path::new(&copy.path), image_path.as_path());
        assert!(Path::new(&copy.path).exists());
        assert!(copy.path.contains(" - Rotated"));
        assert_eq!(fs::read(&image_path).unwrap(), after);
        let copy_again = service
            .rotate_image(
                &image_path.to_string_lossy(),
                RotateDirection::Left,
                RotateMode::Copy,
            )
            .unwrap();
        assert!(copy_again.path.contains(" - Rotated (2)"));

        // Undo restores the exact original bytes.
        let undone = service.undo_rotate(&undo_id).unwrap();
        assert_eq!(undone.path, image_path.to_string_lossy());
        assert_eq!(fs::read(&image_path).unwrap(), original_bytes);
        assert_eq!(undone.bytes_written, original_bytes.len() as u64);
        assert!(service.undo_rotate(&undo_id).is_err());
    }

    #[test]
    fn rotate_normalizes_exif_orientation_and_rejects_non_images() {
        let dir = tempfile::tempdir().unwrap();
        // 6x3 image with EXIF orientation=6 (rotate 90 CW) encoded as JPEG.
        let source_dir = dir.path().join("src");
        fs::create_dir(&source_dir).unwrap();
        let jpeg_path = source_dir.join("oriented.jpg");
        // Build a minimal JPEG with APP1 EXIF orientation tag.
        let rgb = RgbaImage::from_pixel(6, 3, Rgba([10, 120, 220, 255]));
        let mut base = Vec::new();
        image::DynamicImage::ImageRgba8(rgb)
            .to_rgb8()
            .write_to(&mut std::io::Cursor::new(&mut base), ImageFormat::Jpeg)
            .unwrap();
        let mut exif = Vec::new();
        exif.extend_from_slice(b"Exif\0\0");
        exif.extend_from_slice(b"II");
        exif.extend_from_slice(&42u16.to_le_bytes());
        exif.extend_from_slice(&8u32.to_le_bytes());
        exif.extend_from_slice(&1u16.to_le_bytes());
        exif.extend_from_slice(&0x0112u16.to_le_bytes());
        exif.extend_from_slice(&3u16.to_le_bytes());
        exif.extend_from_slice(&1u32.to_le_bytes());
        exif.extend_from_slice(&6u16.to_le_bytes());
        exif.extend_from_slice(&[0, 0]);
        exif.extend_from_slice(&0u32.to_le_bytes());
        let mut app1 = Vec::new();
        app1.extend_from_slice(&[0xff, 0xe1]);
        app1.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        app1.extend_from_slice(&exif);
        let mut with_exif = Vec::new();
        with_exif.extend_from_slice(&base[..2]);
        with_exif.extend_from_slice(&app1);
        with_exif.extend_from_slice(&base[2..]);
        fs::write(&jpeg_path, with_exif).unwrap();
        let meta = kestrel_metadata::extract_file(&jpeg_path);
        assert_eq!(meta.orientation, Some(6));

        let undo = dir.path().join("undo");
        let result = rotate_image_file(
            &jpeg_path,
            RotateDirection::Right,
            RotateMode::Overwrite,
            &undo,
        )
        .unwrap();
        // Original 6x3 rotated 90 (orientation 6) -> 3x6, then rotated right -> 6x3.
        assert_eq!((result.width, result.height), (6, 3));
        let decoded = image::load_from_memory(&fs::read(&jpeg_path).unwrap()).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (6, 3));

        let not_image = dir.path().join("note.txt");
        fs::write(&not_image, "hello").unwrap();
        let error = rotate_image_file(
            &not_image,
            RotateDirection::Right,
            RotateMode::Overwrite,
            &undo,
        )
        .unwrap_err();
        assert_eq!(error.code, "UNSUPPORTED");
    }
}
