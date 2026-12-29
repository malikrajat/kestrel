//! Folder, font and shortcut summary previews (item 7.03).

use crate::handlers::{
    decode_text_bytes, exceeds_size_limit, extension_of, modified_ms, MAX_FONT_BYTES,
};
use crate::types::{FolderChild, PreviewContent, PreviewDocument, PreviewStatus};
use base64::Engine;
use kestrel_metadata::ExtractedMetadata;
use std::fs;
use std::path::Path;

const MAX_FOLDER_CHILDREN: usize = 8;
const MAX_FOLDER_SCAN: usize = 100_000;

fn is_image_extension(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "tif" | "tiff" | "avif"
    )
}

pub fn folder_preview(
    path: &Path,
    path_text: &str,
    name: &str,
    meta: &fs::Metadata,
    cancel: &dyn Fn() -> bool,
) -> PreviewDocument {
    let mut doc = PreviewDocument::new(PreviewStatus::Ready, "folder", path_text, name);
    doc.size = None;
    doc.modified_ms = modified_ms(meta);
    doc.mime = Some("inode/directory".into());
    let mut metadata = ExtractedMetadata {
        kind_label: Some("File folder".into()),
        ..ExtractedMetadata::default()
    };
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(error) => {
            doc.status = PreviewStatus::Error;
            doc.message = Some("This folder could not be read.".into());
            doc.detail = Some(error.to_string());
            doc.metadata = metadata;
            return doc;
        }
    };
    let mut item_count = 0u64;
    let mut file_count = 0u64;
    let mut folder_count = 0u64;
    let mut children: Vec<FolderChild> = Vec::new();
    for entry in entries.flatten() {
        if cancel() {
            return PreviewDocument {
                status: PreviewStatus::Cancelled,
                ..doc
            }
            .message("Preview was cancelled.");
        }
        if item_count as usize >= MAX_FOLDER_SCAN {
            break;
        }
        item_count += 1;
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let is_dir = file_type.is_dir();
        if is_dir {
            folder_count += 1;
        } else {
            file_count += 1;
        }
        if children.len() < MAX_FOLDER_CHILDREN {
            let child_path = entry.path();
            let child_name = entry.file_name().to_string_lossy().to_string();
            let ext = extension_of(&child_path);
            children.push(FolderChild {
                name: child_name,
                path: child_path.to_string_lossy().to_string(),
                kind: if is_dir { "folder" } else { "file" }.into(),
                is_image: !is_dir && is_image_extension(&ext),
            });
        }
    }
    metadata.push_detail("Kind", "File folder");
    metadata.push_detail("Items", item_count.to_string());
    metadata.dimensions = None;
    doc.metadata = metadata;
    doc.content = Some(PreviewContent::Folder {
        item_count,
        file_count,
        folder_count,
        children,
    });
    doc
}

fn be_u16(data: &[u8], offset: usize) -> Option<u16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

fn be_u32(data: &[u8], offset: usize) -> Option<u32> {
    let bytes = data.get(offset..offset + 4)?;
    Some(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn decode_sfnt_name(platform: u16, raw: &[u8]) -> String {
    if platform == 3 || platform == 0 {
        let mut words: Vec<u16> = raw
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_be_bytes(*pair))
            .collect();
        while words.last() == Some(&0) {
            words.pop();
        }
        String::from_utf16_lossy(&words).trim().to_string()
    } else {
        String::from_utf8_lossy(raw)
            .trim_matches('\0')
            .trim()
            .to_string()
    }
}

/// Parses the sfnt `name` table for family/subfamily (TTF/OTF).
pub fn parse_font_names(data: &[u8]) -> (Option<String>, Option<String>) {
    if data.len() < 12 {
        return (None, None);
    }
    let num_tables = be_u16(data, 4).unwrap_or(0) as usize;
    let mut name_offset = None;
    let mut name_length = 0usize;
    for index in 0..num_tables.min(64) {
        let record = 12 + index * 16;
        if record + 16 > data.len() {
            break;
        }
        if &data[record..record + 4] == b"name" {
            name_offset = be_u32(data, record + 8).map(|v| v as usize);
            name_length = be_u32(data, record + 12).unwrap_or(0) as usize;
            break;
        }
    }
    let Some(table) = name_offset else {
        return (None, None);
    };
    if table + 6 > data.len() || name_length < 6 {
        return (None, None);
    }
    let end = table.saturating_add(name_length).min(data.len());
    let table_data = &data[..end];
    let count = be_u16(table_data, table + 2).unwrap_or(0) as usize;
    let string_offset = be_u16(table_data, table + 4).unwrap_or(0) as usize;
    let storage = table + string_offset;
    let mut family: Option<(u8, String)> = None;
    let mut subfamily: Option<(u8, String)> = None;
    for index in 0..count.min(256) {
        let record = table + 6 + index * 12;
        let Some(platform) = be_u16(table_data, record) else {
            break;
        };
        let Some(language) = be_u16(table_data, record + 4) else {
            break;
        };
        let Some(name_id) = be_u16(table_data, record + 6) else {
            break;
        };
        let Some(length) = be_u16(table_data, record + 8) else {
            break;
        };
        let Some(offset) = be_u16(table_data, record + 10) else {
            break;
        };
        if !matches!(name_id, 1 | 2) {
            continue;
        }
        let start = storage.saturating_add(offset as usize);
        let stop = start.saturating_add(length as usize);
        let Some(raw) = table_data.get(start..stop) else {
            continue;
        };
        let value = decode_sfnt_name(platform, raw);
        if value.is_empty() {
            continue;
        }
        // Prefer Windows English (3/0x0409), then other Unicode, then legacy.
        let priority = if platform == 3 && language == 0x0409 {
            3
        } else if platform == 3 {
            2
        } else if platform == 0 {
            1
        } else {
            0
        };
        if name_id == 1 {
            if family.as_ref().is_none_or(|(best, _)| priority > *best) {
                family = Some((priority, value));
            }
        } else if subfamily.as_ref().is_none_or(|(best, _)| priority > *best) {
            subfamily = Some((priority, value));
        }
    }
    (
        family.map(|(_, value)| value),
        subfamily.map(|(_, value)| value),
    )
}

pub fn font_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    if exceeds_size_limit(path, doc, MAX_FONT_BYTES) {
        return PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This font file is too large to preview safely.".into()),
            ..doc.clone()
        };
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The font file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    if bytes.is_empty() {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The font file is empty or damaged.".into()),
            ..doc.clone()
        };
    }
    let ext = extension_of(path);
    let (family, subfamily) = parse_font_names(&bytes);
    let fallback_family = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_string())
        .unwrap_or_else(|| doc.name.clone());
    let family = family.unwrap_or(fallback_family);
    let subfamily = subfamily.unwrap_or_else(|| "Regular".into());
    let format = match ext.as_str() {
        "otf" => "otf",
        "woff" => "woff",
        "woff2" => "woff2",
        _ => "ttf",
    };
    let mime = match format {
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "font/ttf",
    };
    let data_url = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    let mut out = doc.clone();
    out.metadata.title = Some(family.clone());
    out.content = Some(PreviewContent::Font {
        family,
        subfamily,
        data_url,
        format: format.into(),
    });
    out
}

pub fn shortcut_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    let mut target: Option<String> = None;
    let mut note =
        "Shortcut target inspection is best-effort; full alias editing arrives in Phase 11."
            .to_string();
    let ext = extension_of(path);
    if matches!(ext.as_str(), "desktop" | "url") {
        if let Ok(bytes) = fs::read(path) {
            let (text, _) = decode_text_bytes(
                &bytes[..bytes.len().min(64 * 1024)],
                None,
                bytes.len() > 64 * 1024,
            );
            let mut name = String::new();
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(value) = trimmed.strip_prefix("Name=") {
                    name = value.trim().to_string();
                } else if let Some(value) = trimmed.strip_prefix("URL=") {
                    target = Some(value.trim().to_string());
                } else if let Some(value) = trimmed.strip_prefix("Exec=") {
                    if target.is_none() {
                        target = Some(value.trim().to_string());
                    }
                }
            }
            if !name.is_empty() {
                doc.metadata.title = Some(name);
            }
            note =
                "Desktop launcher summary. Alias execution and editing arrive in Phase 11.".into();
        }
    } else if ext == "lnk" {
        note = "Windows shortcut summary. Target editing arrives in Phase 11.".into();
    }
    let mut out = doc.clone();
    out.content = Some(PreviewContent::Shortcut { target, note });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_sfnt_family(family: &str, subfamily: &str) -> Vec<u8> {
        let mut strings = Vec::new();
        let mut records: Vec<[u8; 12]> = Vec::new();
        for (name_id, text) in [(1u16, family), (2u16, subfamily)] {
            let encoded: Vec<u8> = text
                .encode_utf16()
                .flat_map(|word| word.to_be_bytes())
                .collect();
            let offset = strings.len() as u16;
            strings.extend_from_slice(&encoded);
            let mut record = Vec::new();
            record.extend_from_slice(&3u16.to_be_bytes()); // platform Windows
            record.extend_from_slice(&1u16.to_be_bytes()); // encoding Unicode BMP
            record.extend_from_slice(&0x0409u16.to_be_bytes()); // en-US
            record.extend_from_slice(&name_id.to_be_bytes());
            record.extend_from_slice(&(encoded.len() as u16).to_be_bytes());
            record.extend_from_slice(&offset.to_be_bytes());
            let mut arr = [0u8; 12];
            arr.copy_from_slice(&record);
            records.push(arr);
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
        font.extend_from_slice(&1u16.to_be_bytes()); // numTables
        font.extend_from_slice(&16u16.to_be_bytes());
        font.extend_from_slice(&0u16.to_be_bytes());
        font.extend_from_slice(&0u16.to_be_bytes());
        font.extend_from_slice(b"name");
        font.extend_from_slice(&0u32.to_be_bytes());
        font.extend_from_slice(&28u32.to_be_bytes()); // offset
        font.extend_from_slice(&(name_table.len() as u32).to_be_bytes());
        font.extend_from_slice(&name_table);
        font
    }

    #[test]
    fn parses_font_family_from_sfnt_name_table() {
        let data = build_sfnt_family("Inter Display", "SemiBold");
        assert_eq!(
            parse_font_names(&data),
            (Some("Inter Display".into()), Some("SemiBold".into()))
        );
        assert_eq!(parse_font_names(&[0, 1, 2]), (None, None));
    }

    #[test]
    fn folder_preview_summarizes_children_and_counts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("a.png"), b"x").unwrap();
        fs::write(root.join("b.txt"), b"hello").unwrap();
        let meta = fs::metadata(root).unwrap();
        let doc = folder_preview(root, &root.to_string_lossy(), "root", &meta, &|| false);
        assert_eq!(doc.status, PreviewStatus::Ready);
        assert_eq!(doc.kind, "folder");
        match doc.content.unwrap() {
            PreviewContent::Folder {
                item_count,
                file_count,
                folder_count,
                children,
            } => {
                assert_eq!(item_count, 3);
                assert_eq!(file_count, 2);
                assert_eq!(folder_count, 1);
                assert_eq!(children.len(), 3);
                assert!(children.iter().any(|c| c.name == "a.png" && c.is_image));
            }
            other => panic!("unexpected content: {other:?}"),
        }
    }
}
