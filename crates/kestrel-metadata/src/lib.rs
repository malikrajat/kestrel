//! Local metadata extraction service (Phase 5/6, item 6.08).
//!
//! Tauri-free, best-effort metadata extraction keyed by file bytes/headers:
//! MIME/kind detection (extension + magic bytes), image dimensions + EXIF
//! subset, audio tags/duration (ID3v2/MP3, WAV, FLAC), video basics (MP4/MOV),
//! PDF info, OOXML/ODF core properties and text encoding detection. Extraction
//! is bounded, never follows scripts or network references and failures fall
//! back to extension-only kind labels with no error surfaced to the UI.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

mod audio;
mod documents;
mod exif;
mod images;
mod media;
mod text;

pub use audio::{
    extract_flac_picture, extract_id3_apic, parse_flac, parse_id3v2, parse_mp3, parse_wav,
};
pub use exif::parse_exif_tiff;
pub use media::{parse_mp4, parse_pdf};

/// One human-readable detail row for Get Info / Details metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataField {
    pub label: String,
    pub value: String,
}

/// Best-effort extracted metadata. All fields are optional and fall back to
/// `None` when unavailable or unsupported.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate_hz: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slide_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date_taken: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orientation: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gps: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub details: Vec<MetadataField>,
}

impl ExtractedMetadata {
    pub fn push_detail(&mut self, label: impl Into<String>, value: impl Into<String>) {
        let label = label.into();
        let value = value.into();
        if value.trim().is_empty() {
            return;
        }
        if self.details.iter().any(|f| f.label == label) {
            return;
        }
        self.details.push(MetadataField { label, value });
    }

    fn merge_missing(&mut self, other: ExtractedMetadata) {
        macro_rules! fill {
            ($field:ident) => {
                if self.$field.is_none() {
                    self.$field = other.$field;
                }
            };
        }
        fill!(mime);
        fill!(kind_label);
        fill!(dimensions);
        fill!(duration_ms);
        fill!(title);
        fill!(author);
        fill!(artist);
        fill!(album);
        fill!(width);
        fill!(height);
        fill!(bitrate_kbps);
        fill!(sample_rate_hz);
        fill!(page_count);
        fill!(sheet_count);
        fill!(slide_count);
        fill!(codec);
        fill!(encoding);
        fill!(date_taken);
        fill!(camera);
        fill!(orientation);
        fill!(gps);
        for detail in other.details {
            self.push_detail(detail.label, detail.value);
        }
    }
}

/// Maximum bytes loaded for in-memory header/document parsing.
pub(crate) const MAX_HEADER_READ: u64 = 4 * 1024 * 1024;

/// Extracts metadata for a local path. Never fails: unsupported or unreadable
/// files still get an extension-based kind label when known.
pub fn extract_file(path: &Path) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata::default();
    let extension = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase());
    if let Some(ext) = &extension {
        apply_extension_fallback(&mut meta, ext);
    }
    let header = match read_prefix(path, 512) {
        Ok(bytes) => bytes,
        Err(_) => {
            if meta.kind_label.is_some() {
                meta.push_detail("Kind", meta.kind_label.clone().unwrap_or_default());
            }
            return meta;
        }
    };
    // Magic-byte detection may override an incorrect/missing extension.
    let magic = detect_magic(&header, extension.as_deref());
    if let Some(kind) = magic {
        if meta.mime.is_none() || meta.mime.as_deref() != Some(kind.mime) {
            meta.mime = Some(kind.mime.to_string());
            if meta.kind_label.is_none() || extension.as_deref() != Some(kind.extension_hint) {
                meta.kind_label = Some(kind.label.to_string());
            }
        }
    }

    let specific = match meta.mime.as_deref().unwrap_or("") {
        mime if mime.starts_with("image/") => images::extract_image(path, mime, &header),
        mime if mime.starts_with("audio/") => audio::extract_audio(path, mime, &header),
        mime if mime.starts_with("video/") => media::extract_video(path, mime, &header),
        "application/pdf" => media::extract_pdf(path),
        "application/zip"
        | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        | "application/vnd.oasis.opendocument.text"
        | "application/vnd.oasis.opendocument.spreadsheet"
        | "application/vnd.oasis.opendocument.presentation" => {
            documents::extract_zip_document(path)
        }
        mime if mime.starts_with("text/") => text::extract_text(path, mime),
        _ => ExtractedMetadata::default(),
    };
    meta.merge_missing(specific);
    populate_detail_rows(&mut meta);
    meta
}

/// Returns true when the extension is a candidate for bounded content
/// extraction (text/code, HTML, PDF, OOXML/ODF). Used by the Phase 8 content
/// indexing pipeline to avoid opening binary files.
pub fn classify_content_hint(path: &Path) -> bool {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "txt"
            | "md"
            | "markdown"
            | "log"
            | "csv"
            | "tsv"
            | "json"
            | "jsonc"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "ini"
            | "cfg"
            | "conf"
            | "rst"
            | "rs"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "py"
            | "java"
            | "kt"
            | "go"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "cs"
            | "rb"
            | "php"
            | "swift"
            | "sh"
            | "bash"
            | "zsh"
            | "ps1"
            | "bat"
            | "cmd"
            | "css"
            | "scss"
            | "sql"
            | "lua"
            | "r"
            | "vue"
            | "svelte"
            | "dart"
            | "scala"
            | "tex"
            | "properties"
            | "html"
            | "htm"
            | "xhtml"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "odt"
            | "ods"
            | "odp"
    )
}

/// Bounded XML markup stripper for OOXML/ODF text extraction: removes tags,
/// drops the XML declaration/comments, and decodes the common XML entities.
/// Never interprets scripts or external references.
pub fn strip_xml_markup(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len() / 2);
    let mut in_tag = false;
    let mut i = 0usize;
    let bytes = xml.as_bytes();
    while i < bytes.len() {
        if !in_tag {
            if xml[i..].starts_with("<!--") {
                if let Some(end) = xml[i + 4..].find("-->") {
                    i += 4 + end + 3;
                    continue;
                }
                break;
            }
            if xml[i..].starts_with("<![CDATA[") {
                if let Some(end) = xml[i + 9..].find("]]>") {
                    out.push_str(&xml[i + 9..i + 9 + end]);
                    i += 9 + end + 3;
                    continue;
                }
                break;
            }
        }
        let ch = xml[i..].chars().next().unwrap_or('\0');
        if ch == '<' {
            if xml[i..].starts_with("<?") || xml[i..].starts_with("<!") {
                if let Some(end) = xml[i..].find('>') {
                    i += end + 1;
                    continue;
                }
                break;
            }
            in_tag = true;
            out.push(' ');
            i += 1;
            continue;
        }
        if ch == '>' && in_tag {
            in_tag = false;
            out.push(' ');
            i += 1;
            continue;
        }
        if !in_tag {
            if ch == '&' {
                if let Some(semi) = xml[i..].find(';').filter(|&s| s <= 10) {
                    let entity = &xml[i + 1..i + semi];
                    let decoded = match entity {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" => Some('\''),
                        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                            u32::from_str_radix(&entity[2..], 16)
                                .ok()
                                .and_then(char::from_u32)
                        }
                        _ if entity.starts_with('#') => {
                            entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                        }
                        _ => None,
                    };
                    if let Some(c) = decoded {
                        out.push(c);
                        i += semi + 1;
                        continue;
                    }
                }
            }
            if ch == '\r' || ch == '\n' || ch == '\t' || !ch.is_control() {
                out.push(ch);
            }
        }
        i += ch.len_utf8();
    }
    // Collapse whitespace runs.
    let mut collapsed = String::with_capacity(out.len());
    let mut last_space = false;
    for ch in out.chars() {
        if ch.is_whitespace() {
            if !last_space {
                collapsed.push(' ');
            }
            last_space = true;
        } else {
            collapsed.push(ch);
            last_space = false;
        }
    }
    collapsed.trim().to_string()
}

fn populate_detail_rows(meta: &mut ExtractedMetadata) {
    if let Some(kind) = &meta.kind_label {
        let kind = kind.clone();
        meta.push_detail("Kind", kind);
    }
    if let Some(mime) = &meta.mime {
        let mime = mime.clone();
        meta.push_detail("MIME type", mime);
    }
    if let Some(dimensions) = &meta.dimensions {
        let dimensions = dimensions.clone();
        meta.push_detail("Dimensions", dimensions);
    }
    if let Some(duration) = meta.duration_ms {
        meta.push_detail("Duration", format_duration(duration));
    }
    if let Some(title) = &meta.title {
        let title = title.clone();
        meta.push_detail("Title", title);
    }
    if let Some(author) = meta.author.clone() {
        meta.push_detail("Author", author);
    }
    if let Some(artist) = meta.artist.clone() {
        meta.push_detail("Artist", artist);
    }
    if let Some(album) = meta.album.clone() {
        meta.push_detail("Album", album);
    }
    if let Some(pages) = meta.page_count {
        meta.push_detail("Pages", pages.to_string());
    }
    if let Some(sheets) = meta.sheet_count {
        meta.push_detail("Sheets", sheets.to_string());
    }
    if let Some(slides) = meta.slide_count {
        meta.push_detail("Slides", slides.to_string());
    }
    if let Some(codec) = meta.codec.clone() {
        meta.push_detail("Codec", codec);
    }
    if let Some(bitrate) = meta.bitrate_kbps {
        meta.push_detail("Bitrate", format!("{bitrate} kbps"));
    }
    if let Some(rate) = meta.sample_rate_hz {
        meta.push_detail("Sample rate", format!("{rate} Hz"));
    }
    if let Some(encoding) = meta.encoding.clone() {
        meta.push_detail("Encoding", encoding);
    }
    if let Some(date) = meta.date_taken.clone() {
        meta.push_detail("Date taken", date);
    }
    if let Some(camera) = meta.camera.clone() {
        meta.push_detail("Camera", camera);
    }
    if let Some(orientation) = meta.orientation {
        meta.push_detail("Orientation", orientation.to_string());
    }
    if let Some(gps) = meta.gps.clone() {
        meta.push_detail("GPS", gps);
    }
}

/// Extracts embedded album art (MP3 ID3 APIC/PIC or FLAC PICTURE) bounded to
/// an 8 MiB prefix. Used by the thumbnail pipeline for audio cover thumbnails.
pub fn extract_embedded_cover(path: &Path) -> Option<(String, Vec<u8>)> {
    let bytes = read_file_limited(path, 8 * 1024 * 1024).ok()?;
    if bytes.starts_with(b"ID3") {
        return extract_id3_apic(&bytes);
    }
    if bytes.starts_with(b"fLaC") {
        return extract_flac_picture(&bytes);
    }
    None
}

pub fn format_duration(ms: u64) -> String {
    let total_seconds = ms / 1000;
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let seconds = total_seconds % 60;
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

struct MagicKind {
    mime: &'static str,
    label: &'static str,
    extension_hint: &'static str,
}

fn detect_magic(header: &[u8], extension: Option<&str>) -> Option<MagicKind> {
    if header.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some(MagicKind {
            mime: "image/png",
            label: "PNG Image",
            extension_hint: "png",
        });
    }
    if header.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(MagicKind {
            mime: "image/jpeg",
            label: "JPEG Image",
            extension_hint: "jpg",
        });
    }
    if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        return Some(MagicKind {
            mime: "image/gif",
            label: "GIF Image",
            extension_hint: "gif",
        });
    }
    if header.len() >= 12 && &header[0..4] == b"RIFF" && &header[8..12] == b"WEBP" {
        return Some(MagicKind {
            mime: "image/webp",
            label: "WebP Image",
            extension_hint: "webp",
        });
    }
    if header.len() >= 12 && &header[0..4] == b"RIFF" && &header[8..12] == b"WAVE" {
        return Some(MagicKind {
            mime: "audio/wav",
            label: "WAV Audio",
            extension_hint: "wav",
        });
    }
    if header.starts_with(b"BM") && extension == Some("bmp") {
        return Some(MagicKind {
            mime: "image/bmp",
            label: "BMP Image",
            extension_hint: "bmp",
        });
    }
    if header.starts_with(b"%PDF-") {
        return Some(MagicKind {
            mime: "application/pdf",
            label: "PDF Document",
            extension_hint: "pdf",
        });
    }
    if header.starts_with(b"fLaC") {
        return Some(MagicKind {
            mime: "audio/flac",
            label: "FLAC Audio",
            extension_hint: "flac",
        });
    }
    if header.starts_with(b"OggS") {
        return Some(MagicKind {
            mime: "audio/ogg",
            label: "Ogg Audio",
            extension_hint: "ogg",
        });
    }
    if header.starts_with(b"ID3") {
        return Some(MagicKind {
            mime: "audio/mpeg",
            label: "MP3 Audio",
            extension_hint: "mp3",
        });
    }
    if header.len() >= 3
        && header[0] == 0xff
        && (header[1] & 0xe0) == 0xe0
        && (header[1] & 0x06) == 0x02
        && (header[2] & 0xf0) != 0
    {
        return Some(MagicKind {
            mime: "audio/mpeg",
            label: "MP3 Audio",
            extension_hint: "mp3",
        });
    }
    if header.len() >= 12 && &header[4..8] == b"ftyp" {
        let brand = &header[8..12];
        let quicktime = brand == b"qt  ";
        if matches!(extension, Some("mp4" | "m4v" | "mov" | "3gp" | "m4a")) || !quicktime {
            if extension == Some("m4a") {
                return Some(MagicKind {
                    mime: "audio/mp4",
                    label: "M4A Audio",
                    extension_hint: "m4a",
                });
            }
            return Some(MagicKind {
                mime: if quicktime {
                    "video/quicktime"
                } else {
                    "video/mp4"
                },
                label: "MP4 Video",
                extension_hint: "mp4",
            });
        }
    }
    if header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Some(MagicKind {
            mime: "video/x-matroska",
            label: "Matroska Video",
            extension_hint: "mkv",
        });
    }
    if header.starts_with(&[0x50, 0x4b, 0x03, 0x04])
        && !matches!(
            extension,
            Some("docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp")
        )
    {
        return Some(MagicKind {
            mime: "application/zip",
            label: "ZIP Archive",
            extension_hint: "zip",
        });
    }
    if let Ok(head) = std::str::from_utf8(&header[..header.len().min(256)]) {
        let trimmed = head.trim_start();
        if trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && head.contains("<svg")) {
            return Some(MagicKind {
                mime: "image/svg+xml",
                label: "SVG Image",
                extension_hint: "svg",
            });
        }
        if trimmed.starts_with("<!DOCTYPE html") || trimmed.starts_with("<html") {
            return Some(MagicKind {
                mime: "text/html",
                label: "HTML Document",
                extension_hint: "html",
            });
        }
    }
    None
}

fn apply_extension_fallback(meta: &mut ExtractedMetadata, extension: &str) {
    let (mime, label) = match extension {
        "png" => ("image/png", "PNG Image"),
        "jpg" | "jpeg" => ("image/jpeg", "JPEG Image"),
        "gif" => ("image/gif", "GIF Image"),
        "webp" => ("image/webp", "WebP Image"),
        "bmp" => ("image/bmp", "BMP Image"),
        "svg" => ("image/svg+xml", "SVG Image"),
        "tif" | "tiff" => ("image/tiff", "TIFF Image"),
        "mp3" => ("audio/mpeg", "MP3 Audio"),
        "wav" => ("audio/wav", "WAV Audio"),
        "flac" => ("audio/flac", "FLAC Audio"),
        "ogg" | "oga" => ("audio/ogg", "Ogg Audio"),
        "m4a" => ("audio/mp4", "M4A Audio"),
        "mp4" | "m4v" => ("video/mp4", "MP4 Video"),
        "mov" => ("video/quicktime", "QuickTime Video"),
        "mkv" => ("video/x-matroska", "Matroska Video"),
        "webm" => ("video/webm", "WebM Video"),
        "avi" => ("video/x-msvideo", "AVI Video"),
        "pdf" => ("application/pdf", "PDF Document"),
        "docx" => (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "Word Document",
        ),
        "xlsx" => (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Excel Spreadsheet",
        ),
        "pptx" => (
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "PowerPoint Presentation",
        ),
        "odt" => (
            "application/vnd.oasis.opendocument.text",
            "ODF Text Document",
        ),
        "ods" => (
            "application/vnd.oasis.opendocument.spreadsheet",
            "ODF Spreadsheet",
        ),
        "odp" => (
            "application/vnd.oasis.opendocument.presentation",
            "ODF Presentation",
        ),
        "zip" => ("application/zip", "ZIP Archive"),
        "7z" => ("application/x-7z-compressed", "7-Zip Archive"),
        "rar" => ("application/vnd.rar", "RAR Archive"),
        "tar" => ("application/x-tar", "TAR Archive"),
        "gz" | "tgz" => ("application/gzip", "GZip Archive"),
        "txt" => ("text/plain", "Text Document"),
        "md" | "markdown" => ("text/markdown", "Markdown Document"),
        "log" => ("text/plain", "Log File"),
        "csv" => ("text/csv", "CSV Document"),
        "json" => ("application/json", "JSON File"),
        "xml" => ("text/xml", "XML Document"),
        "html" | "htm" => ("text/html", "HTML Document"),
        "css" => ("text/css", "Stylesheet"),
        "js" | "mjs" | "cjs" => ("text/javascript", "JavaScript File"),
        "ts" | "tsx" => ("text/typescript", "TypeScript File"),
        "py" => ("text/x-python", "Python File"),
        "rs" => ("text/x-rust", "Rust Source File"),
        "toml" => ("application/toml", "TOML File"),
        "yaml" | "yml" => ("application/yaml", "YAML File"),
        "ini" | "cfg" | "conf" => ("text/plain", "Configuration File"),
        "sh" => ("text/x-shellscript", "Shell Script"),
        "bat" | "cmd" => ("text/plain", "Batch File"),
        "ps1" => ("text/plain", "PowerShell Script"),
        "exe" | "msi" => (
            "application/vnd.microsoft.portable-executable",
            "Application",
        ),
        "lnk" => ("application/x-ms-shortcut", "Shortcut"),
        _ => return,
    };
    meta.mime = Some(mime.to_string());
    meta.kind_label = Some(label.to_string());
}

pub(crate) fn read_prefix(path: &Path, limit: u64) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut buffer = Vec::new();
    file.take(limit).read_to_end(&mut buffer)?;
    Ok(buffer)
}

pub(crate) fn read_file_limited(path: &Path, limit: u64) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut buffer = Vec::new();
    file.take(limit).read_to_end(&mut buffer)?;
    Ok(buffer)
}

pub(crate) fn file_len(path: &Path) -> Option<u64> {
    fs::metadata(path).ok().map(|m| m.len())
}

pub(crate) fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

pub(crate) fn decode_text_with_encoding(bytes: &[u8], encoding: u8) -> String {
    match encoding {
        1 => {
            if bytes.len() >= 2 {
                let little = bytes[0] == 0xff && bytes[1] == 0xfe;
                let big = bytes[0] == 0xfe && bytes[1] == 0xff;
                let data = if little || big { &bytes[2..] } else { bytes };
                let words: Vec<u16> = data
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|chunk| {
                        if big {
                            u16::from_be_bytes(*chunk)
                        } else {
                            u16::from_le_bytes(*chunk)
                        }
                    })
                    .take_while(|word| *word != 0)
                    .collect();
                String::from_utf16_lossy(&words)
            } else {
                String::new()
            }
        }
        2 => {
            let words: Vec<u16> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|chunk| u16::from_be_bytes(*chunk))
                .take_while(|word| *word != 0)
                .collect();
            String::from_utf16_lossy(&words)
        }
        0 => String::from_utf8_lossy(bytes).to_string(),
        _ => String::from_utf8_lossy(bytes).to_string(),
    }
    .trim_matches('\0')
    .trim()
    .to_string()
}

pub(crate) fn find_metadata_case_insensitive<'a>(
    entries: &'a HashMap<String, String>,
    key: &str,
) -> Option<&'a String> {
    entries
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v)
}

#[allow(dead_code)]
pub(crate) fn seek_to(file: &mut File, offset: u64) -> std::io::Result<()> {
    file.seek(SeekFrom::Start(offset)).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn detects_png_dimensions_and_magic_overrides_extension() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("misleading.txt");
        let image = image::RgbaImage::from_pixel(7, 5, image::Rgba([10, 20, 30, 255]));
        image
            .save_with_format(&path, image::ImageFormat::Png)
            .unwrap();
        let meta = extract_file(&path);
        assert_eq!(meta.mime.as_deref(), Some("image/png"));
        assert_eq!(meta.kind_label.as_deref(), Some("PNG Image"));
        assert_eq!(meta.width, Some(7));
        assert_eq!(meta.height, Some(5));
        assert_eq!(meta.dimensions.as_deref(), Some("7 × 5"));
    }

    #[test]
    fn extracts_plain_and_utf16_text_encodings() {
        let dir = tempfile::tempdir().unwrap();
        let utf8 = dir.path().join("note.txt");
        fs::write(&utf8, "hello café").unwrap();
        let meta = extract_file(&utf8);
        assert_eq!(meta.encoding.as_deref(), Some("UTF-8"));
        assert_eq!(meta.mime.as_deref(), Some("text/plain"));

        let utf16 = dir.path().join("wide.txt");
        let mut bytes = vec![0xff, 0xfe];
        for unit in "hello".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let mut file = File::create(&utf16).unwrap();
        file.write_all(&bytes).unwrap();
        let meta = extract_file(&utf16);
        assert_eq!(meta.encoding.as_deref(), Some("UTF-16 LE"));
    }

    #[test]
    fn extracts_id3_mp3_metadata_and_duration() {
        let dir = tempfile::tempdir().unwrap();
        // Minimal MP3: ID3v2.3 with TIT2/TPE1/TALB + one MPEG-1 Layer III 128kbps 44.1kHz frame header.
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"ID3\x03\x00\x00");
        let frames = [
            ("TIT2", "Morning Light"),
            ("TPE1", "Demo Artist"),
            ("TALB", "Demo Album"),
        ];
        let mut frame_bytes = Vec::new();
        for (id, value) in frames {
            frame_bytes.extend_from_slice(id.as_bytes());
            let mut payload = vec![0u8];
            payload.extend_from_slice(value.as_bytes());
            frame_bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            frame_bytes.extend_from_slice(&[0, 0]);
            frame_bytes.extend_from_slice(&payload);
        }
        let size = frame_bytes.len();
        bytes.extend_from_slice(&[
            ((size >> 21) & 0x7f) as u8,
            ((size >> 14) & 0x7f) as u8,
            ((size >> 7) & 0x7f) as u8,
            (size & 0x7f) as u8,
        ]);
        bytes.extend_from_slice(&frame_bytes);
        // MPEG-1 Layer III, 128 kbps, 44.1 kHz, no padding: FF FB 90 00
        bytes.extend_from_slice(&[0xff, 0xfb, 0x90, 0x00]);
        bytes.extend(std::iter::repeat_n(0u8, 413));
        bytes.extend_from_slice(&[0xff, 0xfb, 0x90, 0x00]);
        bytes.extend(std::iter::repeat_n(0u8, 413));
        let path = dir.path().join("song.mp3");
        fs::write(&path, &bytes).unwrap();
        let meta = extract_file(&path);
        assert_eq!(meta.mime.as_deref(), Some("audio/mpeg"));
        assert_eq!(meta.title.as_deref(), Some("Morning Light"));
        assert_eq!(meta.artist.as_deref(), Some("Demo Artist"));
        assert_eq!(meta.album.as_deref(), Some("Demo Album"));
        assert_eq!(meta.bitrate_kbps, Some(128));
        assert_eq!(meta.sample_rate_hz, Some(44_100));
        assert!(meta.duration_ms.unwrap_or(0) > 0);
    }

    #[test]
    fn extracts_pdf_pages_title_and_author() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.pdf");
        let pdf = b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n5 0 obj << /Title (Quarterly Report) /Author (Rajat) >> endobj\ntrailer << /Info 5 0 R >>\n%%EOF";
        fs::write(&path, pdf).unwrap();
        let meta = extract_file(&path);
        assert_eq!(meta.mime.as_deref(), Some("application/pdf"));
        assert_eq!(meta.page_count, Some(2));
        assert_eq!(meta.title.as_deref(), Some("Quarterly Report"));
        assert_eq!(meta.author.as_deref(), Some("Rajat"));
    }

    #[test]
    fn extracts_ooxml_core_properties_sheet_and_slide_counts() {
        use std::io::Write as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("budget.xlsx");
        let file = File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("[Content_Types].xml", options).unwrap();
        zip.write_all(br#"<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#).unwrap();
        zip.start_file("xl/workbook.xml", options).unwrap();
        zip.write_all(br#"<workbook><sheets><sheet name="One"/><sheet name="Two"/><sheet name="Three"/></sheets></workbook>"#).unwrap();
        zip.start_file("docProps/core.xml", options).unwrap();
        zip.write_all(br#"<cp:coreProperties><dc:title>Budget 2026</dc:title><dc:creator>Rajat</dc:creator></cp:coreProperties>"#).unwrap();
        zip.finish().unwrap();
        let meta = extract_file(&path);
        assert_eq!(meta.sheet_count, Some(3));
        assert_eq!(meta.title.as_deref(), Some("Budget 2026"));
        assert_eq!(meta.author.as_deref(), Some("Rajat"));
        assert_eq!(meta.kind_label.as_deref(), Some("Excel Spreadsheet"));
    }

    #[test]
    fn extracts_wav_duration_and_pcm_codec() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tone.wav");
        let data_len: u32 = 88_200;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes()); // PCM
        bytes.extend_from_slice(&2u16.to_le_bytes()); // channels
        bytes.extend_from_slice(&44_100u32.to_le_bytes());
        bytes.extend_from_slice(&176_400u32.to_le_bytes());
        bytes.extend_from_slice(&4u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        bytes.extend(std::iter::repeat_n(0u8, data_len as usize));
        fs::write(&path, bytes).unwrap();
        let meta = extract_file(&path);
        assert_eq!(meta.mime.as_deref(), Some("audio/wav"));
        assert_eq!(meta.codec.as_deref(), Some("PCM"));
        assert_eq!(meta.sample_rate_hz, Some(44_100));
        assert_eq!(meta.duration_ms, Some(500));
        assert_eq!(meta.dimensions, None);
    }

    #[test]
    fn extracts_mp4_duration_resolution_and_codec() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        let mut bytes = Vec::new();
        // ftyp
        bytes.extend_from_slice(&[0, 0, 0, 16]);
        bytes.extend_from_slice(b"ftypisom");
        bytes.extend_from_slice(&[0, 0, 0, 0]);
        // Build moov with mvhd, trak/tkhd, stsd avc1.
        let mut tkhd = Vec::new();
        tkhd.extend_from_slice(&[0u8; 76]);
        tkhd.extend_from_slice(&[0x07, 0x80, 0, 0]); // width 1920.0 (16.16)
        tkhd.extend_from_slice(&[0x04, 0x38, 0, 0]); // height 1080.0
        let tkhd_box = make_box(b"tkhd", &tkhd);

        let mut stsd = Vec::new();
        stsd.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
        stsd.extend_from_slice(&[0, 0, 0, 0]);
        stsd.extend_from_slice(b"avc1");
        let stsd_box = make_box(b"stsd", &stsd);
        let stbl_box = make_box(b"stbl", &stsd_box);
        let minf_box = make_box(b"minf", &stbl_box);
        let mdia_box = make_box(b"mdia", &minf_box);
        let trak_box = make_box(b"trak", &[tkhd_box, mdia_box].concat());
        let mut mvhd = vec![0u8; 20];
        mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes()); // timescale
        mvhd[16..20].copy_from_slice(&5000u32.to_be_bytes()); // duration => 5s
        let mvhd_box = make_box(b"mvhd", &mvhd);
        let moov_box = make_box(b"moov", &[mvhd_box, trak_box].concat());
        bytes.extend_from_slice(&moov_box);
        fs::write(&path, bytes).unwrap();
        let meta = extract_file(&path);
        assert_eq!(meta.mime.as_deref(), Some("video/mp4"));
        assert_eq!(meta.duration_ms, Some(5000));
        assert_eq!(meta.width, Some(1920));
        assert_eq!(meta.height, Some(1080));
        assert_eq!(meta.codec.as_deref(), Some("H.264 (avc1)"));
    }

    fn make_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (8 + payload.len()) as u32;
        let mut out = Vec::new();
        out.extend_from_slice(&size.to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }
}
