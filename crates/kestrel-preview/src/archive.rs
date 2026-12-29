//! Archive listing preview for ZIP/7z/TAR (item 7.03). Listing only — nothing
//! is extracted, and archive reading is bounded by entry count and file size.

use crate::handlers::{exceeds_size_limit, extension_of, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES};
use crate::types::{ArchiveEntry, PreviewContent, PreviewDocument, PreviewStatus};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

fn zip_preview(path: &Path, doc: &PreviewDocument) -> PreviewDocument {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The archive could not be opened.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    let mut archive = match zip::ZipArchive::new(file) {
        Ok(archive) => archive,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The ZIP archive appears to be damaged.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    let total = archive.len();
    let mut entries = Vec::new();
    for index in 0..total.min(MAX_ARCHIVE_ENTRIES) {
        if let Ok(entry) = archive.by_index(index) {
            let Ok(name) = entry.name() else {
                continue;
            };
            entries.push(ArchiveEntry {
                name: name.to_string(),
                size: entry.size(),
                compressed_size: Some(entry.compressed_size()),
                is_dir: entry.is_dir(),
                modified_ms: None,
            });
        }
    }
    let truncated = total > entries.len();
    let mut out = doc.clone();
    out.truncated = truncated;
    out.content = Some(PreviewContent::Archive {
        format: "zip".into(),
        entries,
        total_entries: total,
        truncated,
    });
    out
}

fn parse_octal(bytes: &[u8]) -> u64 {
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace());
    u64::from_str_radix(trimmed, 8).unwrap_or(0)
}

fn tar_preview(path: &Path, doc: &PreviewDocument) -> PreviewDocument {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The archive could not be opened.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    let total_size = doc.size.unwrap_or(0);
    if total_size < 512 {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The TAR archive appears to be damaged.".into()),
            ..doc.clone()
        };
    }
    let mut offset: u64 = 0;
    let mut entries: Vec<ArchiveEntry> = Vec::new();
    let mut total_entries = 0usize;
    let mut truncated = false;
    let mut header = [0u8; 512];
    while offset + 512 <= total_size {
        if file.seek(SeekFrom::Start(offset)).is_err() || file.read_exact(&mut header).is_err() {
            break;
        }
        if header.iter().all(|byte| *byte == 0) {
            break;
        }
        // Verify basic ustar header checksum when present.
        let checksum_field = parse_octal(&header[148..156]);
        if checksum_field != 0 {
            let mut sum: u64 = 0;
            for (index, byte) in header.iter().enumerate() {
                sum += if (148..156).contains(&index) {
                    b' ' as u64
                } else {
                    *byte as u64
                };
            }
            if sum != checksum_field {
                return PreviewDocument {
                    status: PreviewStatus::Corrupt,
                    message: Some("The TAR archive header checksum is invalid.".into()),
                    ..doc.clone()
                };
            }
        }
        let raw_name = &header[0..100];
        let name_len = raw_name
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(raw_name.len());
        let mut name = String::from_utf8_lossy(&raw_name[..name_len]).to_string();
        // ustar prefix field (155..265) when present.
        if &header[257..262] == b"ustar" {
            let prefix_raw = &header[345..500];
            let prefix_len = prefix_raw
                .iter()
                .position(|byte| *byte == 0)
                .unwrap_or(prefix_raw.len());
            if prefix_len > 0 {
                let prefix = String::from_utf8_lossy(&prefix_raw[..prefix_len]).to_string();
                name = format!("{prefix}/{name}");
            }
        }
        let size = parse_octal(&header[124..136]);
        let typeflag = header[156];
        let is_dir = typeflag == b'5' || name.ends_with('/');
        total_entries += 1;
        if entries.len() < MAX_ARCHIVE_ENTRIES && !matches!(typeflag, b'L' | b'K' | b'x' | b'g') {
            entries.push(ArchiveEntry {
                name,
                size,
                compressed_size: None,
                is_dir,
                modified_ms: None,
            });
        } else if entries.len() >= MAX_ARCHIVE_ENTRIES {
            truncated = true;
        }
        let data_blocks = size.div_ceil(512);
        offset = offset
            .saturating_add(512)
            .saturating_add(data_blocks.saturating_mul(512));
    }
    if total_entries == 0 {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The TAR archive has no readable entries.".into()),
            ..doc.clone()
        };
    }
    let truncated = truncated || total_entries > entries.len();
    let mut out = doc.clone();
    out.truncated = truncated;
    out.content = Some(PreviewContent::Archive {
        format: "tar".into(),
        entries,
        total_entries,
        truncated,
    });
    out
}

fn sevenz_preview(path: &Path, doc: &PreviewDocument) -> PreviewDocument {
    let archive = match sevenz_rust2::Archive::open(path) {
        Ok(archive) => archive,
        Err(sevenz_rust2::Error::PasswordRequired) => {
            return PreviewDocument {
                status: PreviewStatus::Encrypted,
                message: Some("This 7z archive is password-protected.".into()),
                ..doc.clone()
            };
        }
        Err(sevenz_rust2::Error::UnsupportedCompressionMethod(method)) => {
            return PreviewDocument {
                status: PreviewStatus::Unsupported,
                message: Some(format!(
                    "The 7z archive uses an unsupported compression method ({method})."
                )),
                ..doc.clone()
            };
        }
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The 7z archive appears to be damaged.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    let total = archive.files.len();
    let mut entries = Vec::new();
    for (index, entry) in archive.files.iter().take(MAX_ARCHIVE_ENTRIES).enumerate() {
        if archive.is_file_encrypted(index) && entries.is_empty() {
            return PreviewDocument {
                status: PreviewStatus::Encrypted,
                message: Some("This 7z archive contains encrypted entries.".into()),
                ..doc.clone()
            };
        }
        entries.push(ArchiveEntry {
            name: entry.name.clone(),
            size: entry.size,
            compressed_size: Some(entry.compressed_size),
            is_dir: entry.is_directory,
            modified_ms: None,
        });
    }
    let truncated = total > entries.len();
    let mut out = doc.clone();
    out.truncated = truncated;
    out.content = Some(PreviewContent::Archive {
        format: "7z".into(),
        entries,
        total_entries: total,
        truncated,
    });
    out
}

pub fn archive_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    cancel: &dyn Fn() -> bool,
) -> PreviewDocument {
    if exceeds_size_limit(path, doc, MAX_ARCHIVE_BYTES) {
        return PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This archive is too large to list in the preview.".into()),
            ..doc.clone()
        };
    }
    if cancel() {
        return PreviewDocument {
            status: PreviewStatus::Cancelled,
            ..doc.clone()
        }
        .message("Preview was cancelled.");
    }
    let ext = extension_of(path);
    let mime = doc.mime.as_deref().unwrap_or("");
    if ext == "zip" || mime == "application/zip" {
        zip_preview(path, doc)
    } else if ext == "tar" || mime == "application/x-tar" {
        tar_preview(path, doc)
    } else if ext == "7z" || mime == "application/x-7z-compressed" {
        sevenz_preview(path, doc)
    } else {
        PreviewDocument {
            status: PreviewStatus::Unsupported,
            message: Some("This archive format is not supported in the preview.".into()),
            ..doc.clone()
        }
    }
}
