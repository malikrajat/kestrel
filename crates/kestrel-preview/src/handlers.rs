//! Preview handler registry and built-in handlers (Phase 7 items 7.01–7.03).
//!
//! Handlers are selected by MIME type + extension with a capability probe and
//! always produce a [`PreviewDocument`]: unsupported/oversized/corrupt files
//! return a typed fallback status plus the extracted metadata card, never a
//! panic.

use crate::archive::archive_preview;
use crate::misc::{folder_preview, font_preview, shortcut_preview};
use crate::office::{office_builtin_preview, office_libreoffice_preview};
use crate::sanitize::{sanitize_svg, svg_dimensions};
use crate::types::{PreviewContent, PreviewDocument, PreviewOptions, PreviewStatus};
use base64::Engine;
use kestrel_metadata::ExtractedMetadata;
use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::time::UNIX_EPOCH;

pub const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_PDF_BYTES: u64 = 100 * 1024 * 1024;
pub const MAX_MEDIA_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_SVG_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_ARCHIVE_BYTES: u64 = 200 * 1024 * 1024;
pub const MAX_FONT_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_STRUCTURED_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_IMAGE_PIXELS: u64 = 120_000_000;
const VALIDATE_DECODE_PIXELS: u64 = 25_000_000;
pub const MAX_ARCHIVE_ENTRIES: usize = 500;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

pub fn modified_ms(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

pub fn file_name_for(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

pub fn extension_of(path: &Path) -> String {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// Extension MIME fallbacks for types not covered by `kestrel-metadata`.
pub fn extension_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "avif" => Some("image/avif"),
        "heic" | "heif" => Some("image/heic"),
        "raw" | "cr2" | "nef" | "arw" | "dng" => Some("image/x-raw"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "tar" => Some("application/x-tar"),
        "7z" => Some("application/x-7z-compressed"),
        "zip" => Some("application/zip"),
        "doc" => Some("application/msword"),
        "xls" => Some("application/vnd.ms-excel"),
        "ppt" => Some("application/vnd.ms-powerpoint"),
        "rtf" => Some("application/rtf"),
        "lnk" => Some("application/x-ms-shortcut"),
        "desktop" => Some("application/x-desktop"),
        "url" => Some("application/x-desktop-entry"),
        "exe" => Some("application/vnd.microsoft.portable-executable"),
        "msi" => Some("application/x-msi"),
        "appimage" => Some("application/x-executable"),
        "dll" => Some("application/vnd.microsoft.portable-executable"),
        "bat" | "cmd" => Some("text/plain"),
        _ => None,
    }
}

fn mime_for(path: &Path, metadata: &ExtractedMetadata) -> Option<String> {
    let ext = extension_of(path);
    metadata
        .mime
        .clone()
        .or_else(|| extension_mime(&ext).map(str::to_string))
}

pub fn detect_kind(path: &Path, mime: Option<&str>) -> &'static str {
    let ext = extension_of(path);
    let mime = mime.unwrap_or("").to_ascii_lowercase();
    if mime == "image/svg+xml" || ext == "svg" {
        return "svg";
    }
    if matches!(
        ext.as_str(),
        "heic" | "heif" | "raw" | "cr2" | "nef" | "arw" | "dng"
    ) || mime == "image/heic"
        || mime == "image/x-raw"
    {
        return "image";
    }
    if mime.starts_with("image/") {
        return "image";
    }
    if mime == "application/pdf" || ext == "pdf" {
        return "pdf";
    }
    if mime.starts_with("audio/") {
        return "audio";
    }
    if mime.starts_with("video/") {
        return "video";
    }
    if mime == "text/markdown" || matches!(ext.as_str(), "md" | "markdown") {
        return "markdown";
    }
    if mime == "text/html" || matches!(ext.as_str(), "html" | "htm") {
        return "html";
    }
    if mime == "text/csv" || ext == "csv" {
        return "csv";
    }
    if mime == "application/json" || ext == "json" {
        return "json";
    }
    if matches!(mime.as_str(), "text/xml" | "application/xml") || ext == "xml" {
        return "xml";
    }
    if matches!(ext.as_str(), "ttf" | "otf" | "woff" | "woff2") || mime.starts_with("font/") {
        return "font";
    }
    if matches!(
        mime.as_str(),
        "application/zip" | "application/x-7z-compressed" | "application/x-tar"
    ) || matches!(ext.as_str(), "zip" | "7z" | "tar")
    {
        return "archive";
    }
    if matches!(
        ext.as_str(),
        "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "doc" | "xls" | "ppt" | "rtf"
    ) || mime.contains("officedocument")
        || mime.starts_with("application/vnd.oasis.opendocument")
        || matches!(
            mime.as_str(),
            "application/msword"
                | "application/vnd.ms-excel"
                | "application/vnd.ms-powerpoint"
                | "application/rtf"
        )
    {
        return "office";
    }
    if matches!(ext.as_str(), "lnk" | "desktop" | "url") {
        return "shortcut";
    }
    if matches!(
        ext.as_str(),
        "exe" | "msi" | "dll" | "bat" | "cmd" | "ps1" | "appimage"
    ) || mime.contains("portable-executable")
    {
        return "executable";
    }
    if mime.starts_with("text/")
        || matches!(
            ext.as_str(),
            "txt"
                | "log"
                | "ini"
                | "cfg"
                | "conf"
                | "css"
                | "scss"
                | "js"
                | "jsx"
                | "mjs"
                | "cjs"
                | "ts"
                | "tsx"
                | "py"
                | "rs"
                | "toml"
                | "yaml"
                | "yml"
                | "sh"
                | "c"
                | "h"
                | "cpp"
                | "hpp"
                | "java"
                | "go"
                | "rb"
                | "php"
                | "sql"
        )
    {
        return "text";
    }
    "unknown"
}

fn describe_language(ext: &str, kind: &str) -> String {
    if kind == "markdown" {
        return "markdown".to_string();
    }
    if kind == "html" {
        return "html".to_string();
    }
    match ext {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" => "python",
        "css" | "scss" => "css",
        "sh" => "shell",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        "xml" => "xml",
        "json" => "json",
        "c" | "h" => "c",
        "cpp" | "hpp" => "cpp",
        "java" => "java",
        "go" => "go",
        "rb" => "ruby",
        "php" => "php",
        "sql" => "sql",
        _ => "plaintext",
    }
    .to_string()
}

fn base64_data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", B64.encode(bytes))
}

pub fn decode_text_bytes(
    bytes: &[u8],
    encoding_hint: Option<&str>,
    truncated: bool,
) -> (String, String) {
    // UTF-16 BOMs
    if bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xfe {
        return (
            decode_utf16(&bytes[2..], true, truncated),
            "UTF-16 LE".to_string(),
        );
    }
    if bytes.len() >= 2 && bytes[0] == 0xfe && bytes[1] == 0xff {
        return (
            decode_utf16(&bytes[2..], false, truncated),
            "UTF-16 BE".to_string(),
        );
    }
    if bytes.len() >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf {
        return (
            String::from_utf8_lossy(&bytes[3..]).to_string(),
            "UTF-8".to_string(),
        );
    }
    let hint = encoding_hint.unwrap_or("UTF-8");
    if hint.to_ascii_uppercase().contains("UTF-16") {
        let little = !hint.to_ascii_uppercase().contains("BE");
        return (decode_utf16(bytes, little, truncated), hint.to_string());
    }
    (
        String::from_utf8_lossy(bytes).to_string(),
        "UTF-8".to_string(),
    )
}

fn decode_utf16(bytes: &[u8], little: bool, truncated: bool) -> String {
    let mut words: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            if little {
                u16::from_le_bytes(*pair)
            } else {
                u16::from_be_bytes(*pair)
            }
        })
        .collect();
    if truncated && words.last().is_some_and(|word| (*word & 0xd800) == 0xd800) {
        words.pop();
    }
    String::from_utf16_lossy(&words)
}

/// Neutralizes control characters that could confuse the UI while preserving
/// whitespace and printable Unicode.
fn sanitize_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        let code = ch as u32;
        if ch == '\n' || ch == '\r' || ch == '\t' || (code >= 0x20 && code != 0x7f) {
            out.push(ch);
        } else if ch == '\u{feff}' {
            // strip BOM in the middle of text
        } else {
            out.push('\u{fffd}');
        }
    }
    out
}

fn looks_binary(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let sample = &bytes[..bytes.len().min(2048)];
    let control = sample
        .iter()
        .filter(|b| **b < 0x09 || (0x0e..0x20).contains(*b) || **b == 0x7f)
        .count();
    control * 100 > sample.len() * 20
}

fn read_limited(path: &Path, limit: u64) -> Result<(Vec<u8>, bool, u64), std::io::Error> {
    let meta = fs::metadata(path)?;
    let total = meta.len();
    let file = fs::File::open(path)?;
    let mut buffer = Vec::new();
    use std::io::Read;
    file.take(limit.saturating_add(1))
        .read_to_end(&mut buffer)?;
    let truncated = buffer.len() as u64 > limit || total > limit;
    if buffer.len() as u64 > limit {
        buffer.truncate(limit as usize);
    }
    Ok((buffer, truncated, total))
}

pub fn build_document(
    path: &Path,
    options: &PreviewOptions,
    cancel: &dyn Fn() -> bool,
) -> PreviewDocument {
    let path_text = path.to_string_lossy().to_string();
    let name = file_name_for(path);
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) => {
            let status = if error.kind() == std::io::ErrorKind::NotFound {
                PreviewStatus::NotFound
            } else {
                PreviewStatus::Error
            };
            return PreviewDocument::new(status, "unknown", &path_text, &name)
                .message("The item could not be opened for preview.")
                .detail(error.to_string());
        }
    };
    if meta.file_type().is_symlink() && !path.exists() {
        return PreviewDocument::new(PreviewStatus::NotFound, "unknown", &path_text, &name)
            .message("The linked item could not be found.");
    }
    if meta.is_dir() {
        return folder_preview(path, &path_text, &name, &meta, cancel);
    }
    let mut metadata = kestrel_metadata::extract_file(path);
    let mime = mime_for(path, &metadata);
    if metadata.mime.is_none() {
        metadata.mime = mime.clone();
    }
    let kind = detect_kind(path, mime.as_deref());
    let mut doc = PreviewDocument::new(PreviewStatus::Ready, kind, &path_text, &name);
    doc.size = Some(meta.len());
    doc.modified_ms = modified_ms(&meta);
    doc.mime = mime.clone();
    doc.metadata = metadata;

    if cancel() {
        return PreviewDocument::new(PreviewStatus::Cancelled, kind, &path_text, &name)
            .message("Preview was cancelled.");
    }

    match kind {
        "image" => image_preview(path, &mut doc),
        "svg" => svg_preview(path, &mut doc),
        "pdf" => pdf_preview(path, &mut doc),
        "audio" => audio_preview(path, &mut doc),
        "video" => video_preview(path, &mut doc),
        "markdown" | "html" | "text" => text_preview(path, &mut doc, kind, options),
        "csv" => csv_preview(path, &mut doc, options),
        "json" => json_preview(path, &mut doc, options),
        "xml" => xml_preview(path, &mut doc, options),
        "font" => font_preview(path, &mut doc),
        "archive" => archive_preview(path, &mut doc, cancel),
        "office" => office_preview(path, &mut doc, options, cancel),
        "shortcut" => shortcut_preview(path, &mut doc),
        _ => {
            doc.status = PreviewStatus::Unsupported;
            doc.message = Some("No built-in preview is available for this file type.".into());
            doc
        }
    }
}

/// Size guard that cannot be bypassed by missing file metadata: falls back to
/// stat'ing the file when `doc.size` is unknown.
pub(crate) fn exceeds_size_limit(path: &Path, doc: &PreviewDocument, limit: u64) -> bool {
    let total = doc
        .size
        .or_else(|| fs::metadata(path).ok().map(|meta| meta.len()))
        .unwrap_or(0);
    total > limit
}

fn image_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    let ext = extension_of(path);
    let mime = doc
        .mime
        .clone()
        .unwrap_or_else(|| "application/octet-stream".into());
    if matches!(
        ext.as_str(),
        "heic" | "heif" | "raw" | "cr2" | "nef" | "arw" | "dng"
    ) || mime == "image/heic"
        || mime == "image/x-raw"
    {
        return PreviewDocument {
            status: PreviewStatus::Unsupported,
            message: Some("This image format needs the default app or an installed codec.".into()),
            ..doc.clone()
        };
    }
    if exceeds_size_limit(path, doc, MAX_IMAGE_BYTES) {
        return PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This image is too large to preview safely.".into()),
            ..doc.clone()
        };
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The image could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let is_avif = mime == "image/avif" || ext == "avif";
    if is_avif {
        if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The AVIF image appears to be damaged.".into()),
                ..doc.clone()
            };
        }
        let content = PreviewContent::Image {
            data_url: base64_data_url("image/avif", &bytes),
            mime: "image/avif".into(),
            width: doc.metadata.width,
            height: doc.metadata.height,
            animated: false,
        };
        return PreviewDocument {
            content: Some(content),
            ..doc.clone()
        };
    }
    let is_tiff = mime == "image/tiff" || matches!(ext.as_str(), "tif" | "tiff");
    if is_tiff {
        let reader = match image::ImageReader::new(Cursor::new(&bytes)).with_guessed_format() {
            Ok(reader) => reader,
            Err(error) => {
                return PreviewDocument {
                    status: PreviewStatus::Corrupt,
                    message: Some("The TIFF image appears to be damaged.".into()),
                    detail: Some(error.to_string()),
                    ..doc.clone()
                }
            }
        };
        let (width, height) = match reader.into_dimensions() {
            Ok(dims) => dims,
            Err(error) => {
                return PreviewDocument {
                    status: PreviewStatus::Corrupt,
                    message: Some("The TIFF image appears to be damaged.".into()),
                    detail: Some(error.to_string()),
                    ..doc.clone()
                }
            }
        };
        if u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
            return PreviewDocument {
                status: PreviewStatus::TooLarge,
                message: Some("This image is too large to preview safely.".into()),
                ..doc.clone()
            };
        }
        let decoded = match image::load_from_memory_with_format(&bytes, image::ImageFormat::Tiff) {
            Ok(image) => image,
            Err(error) => {
                return PreviewDocument {
                    status: PreviewStatus::Corrupt,
                    message: Some("The TIFF image could not be decoded.".into()),
                    detail: Some(error.to_string()),
                    ..doc.clone()
                }
            }
        };
        let mut png = Vec::new();
        if let Err(error) = decoded.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png) {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The TIFF image could not be converted.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
        let content = PreviewContent::Image {
            data_url: base64_data_url("image/png", &png),
            mime: "image/png".into(),
            width: Some(width),
            height: Some(height),
            animated: false,
        };
        let mut out = doc.clone();
        out.metadata.width = Some(width);
        out.metadata.height = Some(height);
        out.metadata.dimensions = Some(format!("{width} × {height}"));
        out.content = Some(content);
        return out;
    }
    // Validate raster formats through `image` (bounded pixel count).
    let reader = match image::ImageReader::new(Cursor::new(&bytes)).with_guessed_format() {
        Ok(reader) => reader,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The image appears to be damaged.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let (width, height) = match reader.into_dimensions() {
        Ok(dims) => dims,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The image appears to be damaged.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The image has invalid dimensions.".into()),
            ..doc.clone()
        };
    }
    if pixels > MAX_IMAGE_PIXELS {
        return PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This image is too large to preview safely.".into()),
            ..doc.clone()
        };
    }
    if pixels <= VALIDATE_DECODE_PIXELS && image::load_from_memory(&bytes).is_err() {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The image appears to be damaged.".into()),
            ..doc.clone()
        };
    }
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => doc.mime.as_deref().unwrap_or("image/png"),
    };
    let safe_mime = if mime.starts_with("image/") {
        mime
    } else {
        "image/png"
    };
    let animated = ext == "gif" || safe_mime == "image/gif";
    let content = PreviewContent::Image {
        data_url: base64_data_url(safe_mime, &bytes),
        mime: safe_mime.into(),
        width: Some(width),
        height: Some(height),
        animated,
    };
    let mut out = doc.clone();
    out.metadata.width = Some(width);
    out.metadata.height = Some(height);
    out.metadata.dimensions = Some(format!("{width} × {height}"));
    out.content = Some(content);
    out
}

fn svg_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    if exceeds_size_limit(path, doc, MAX_SVG_BYTES) {
        return PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This SVG file is too large to preview safely.".into()),
            ..doc.clone()
        };
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The SVG file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let raw = String::from_utf8_lossy(&bytes);
    let cleaned = sanitize_svg(&raw);
    if cleaned.is_empty() {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The SVG file is empty or could not be sanitized.".into()),
            ..doc.clone()
        };
    }
    let (width, height) = svg_dimensions(&raw);
    let mut out = doc.clone();
    if width.is_some() || height.is_some() {
        out.metadata.width = width;
        out.metadata.height = height;
        if let (Some(w), Some(h)) = (width, height) {
            out.metadata.dimensions = Some(format!("{w} × {h}"));
        }
    }
    out.content = Some(PreviewContent::Svg {
        svg: cleaned,
        width,
        height,
    });
    out
}

fn pdf_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    if exceeds_size_limit(path, doc, MAX_PDF_BYTES) {
        return PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This PDF is too large to preview safely.".into()),
            ..doc.clone()
        };
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The PDF could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let header = bytes
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .map(|start| &bytes[start..bytes.len().min(start + 8)])
        .unwrap_or(&[]);
    if !header.starts_with(b"%PDF-") {
        return PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some("The PDF file appears to be damaged or incomplete.".into()),
            ..doc.clone()
        };
    }
    // `/Encrypt` marks password-protected PDFs; PDF.js handles the password
    // prompt. Keep it in the payload so the UI can prompt proactively.
    let encrypted = bytes
        .windows(b"/Encrypt".len())
        .any(|window| window == b"/Encrypt");
    let content = PreviewContent::Pdf {
        data_base64: B64.encode(&bytes),
        byte_length: bytes.len() as u64,
        encrypted,
        page_count: doc.metadata.page_count,
    };
    let mut out = doc.clone();
    out.content = Some(content);
    out
}

fn media_limit_check(path: &Path, doc: &PreviewDocument) -> Option<PreviewDocument> {
    if exceeds_size_limit(path, doc, MAX_MEDIA_BYTES) {
        return Some(PreviewDocument {
            status: PreviewStatus::TooLarge,
            message: Some("This media file is too large for the built-in preview. Open it in the default app instead.".into()),
            ..doc.clone()
        });
    }
    None
}

fn audio_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    if let Some(card) = media_limit_check(path, doc) {
        return card;
    }
    let ext = extension_of(path);
    let mime = match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" | "oga" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        _ => doc.mime.as_deref().unwrap_or("audio/mpeg"),
    };
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The audio file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let mut out = doc.clone();
    out.mime = Some(mime.to_string());
    out.content = Some(PreviewContent::Audio {
        data_url: base64_data_url(mime, &bytes),
        mime: mime.to_string(),
        duration_ms: out.metadata.duration_ms,
    });
    out
}

fn video_preview(path: &Path, doc: &mut PreviewDocument) -> PreviewDocument {
    let ext = extension_of(path);
    if !matches!(ext.as_str(), "mp4" | "m4v" | "webm" | "mov") {
        return PreviewDocument {
            status: PreviewStatus::Unsupported,
            message: Some(
                "This video container/codec is not supported by the built-in preview. Open it in the default app instead."
                    .into(),
            ),
            ..doc.clone()
        };
    }
    if let Some(card) = media_limit_check(path, doc) {
        return card;
    }
    let mime = match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => doc.mime.as_deref().unwrap_or("video/mp4"),
    };
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The video file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let mut out = doc.clone();
    out.mime = Some(mime.to_string());
    out.content = Some(PreviewContent::Video {
        data_url: base64_data_url(mime, &bytes),
        mime: mime.to_string(),
        width: out.metadata.width,
        height: out.metadata.height,
        duration_ms: out.metadata.duration_ms,
        codec: out.metadata.codec.clone(),
    });
    out
}

fn text_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    kind: &str,
    options: &PreviewOptions,
) -> PreviewDocument {
    let limit = options.max_text_bytes.max(1024);
    let (bytes, truncated, total) = match read_limited(path, limit) {
        Ok(result) => result,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The text file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let encoding_hint = doc.metadata.encoding.as_deref();
    let is_utf16 = encoding_hint
        .map(|hint| hint.to_ascii_uppercase().contains("UTF-16"))
        .unwrap_or(false)
        || (bytes.len() >= 2 && matches!((bytes[0], bytes[1]), (0xff, 0xfe) | (0xfe, 0xff)));
    if !is_utf16 && looks_binary(&bytes) {
        return PreviewDocument {
            status: PreviewStatus::Unsupported,
            message: Some(
                "This file does not look like text and cannot be shown as plain text.".into(),
            ),
            ..doc.clone()
        };
    }
    let (decoded, encoding) = decode_text_bytes(&bytes, encoding_hint, truncated);
    let text = sanitize_text(&decoded);
    let line_count = text.lines().count().max(1);
    let language = describe_language(&extension_of(path), kind);
    let mut out = doc.clone();
    out.truncated = truncated;
    out.metadata.encoding = Some(encoding.clone());
    if truncated {
        out.message = Some(format!(
            "Showing the first {} of {} bytes.",
            bytes.len(),
            total
        ));
    }
    out.content = Some(PreviewContent::Text {
        text,
        encoding,
        language,
        line_count,
        total_bytes: total,
    });
    out
}

pub fn parse_csv_rows(
    text: &str,
    max_rows: usize,
    max_cols: usize,
) -> (Vec<Vec<String>>, usize, bool) {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut total_rows = 0usize;
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    let mut truncated = false;
    let push_row = |rows: &mut Vec<Vec<String>>,
                    row: &mut Vec<String>,
                    field: &mut String,
                    total_rows: &mut usize,
                    truncated: &mut bool| {
        row.push(std::mem::take(field));
        *total_rows += 1;
        if rows.len() < max_rows {
            if row.len() > max_cols {
                row.truncate(max_cols);
                *truncated = true;
            }
            rows.push(std::mem::take(row));
        } else {
            *truncated = true;
            row.clear();
        }
    };
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
            continue;
        }
        match ch {
            '"' if field.is_empty() => in_quotes = true,
            ',' => {
                if row.len() < max_cols {
                    row.push(std::mem::take(&mut field));
                } else {
                    truncated = true;
                    field.clear();
                }
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                push_row(
                    &mut rows,
                    &mut row,
                    &mut field,
                    &mut total_rows,
                    &mut truncated,
                );
            }
            '\n' => {
                push_row(
                    &mut rows,
                    &mut row,
                    &mut field,
                    &mut total_rows,
                    &mut truncated,
                );
            }
            other => field.push(other),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        push_row(
            &mut rows,
            &mut row,
            &mut field,
            &mut total_rows,
            &mut truncated,
        );
    }
    // Trim trailing empty lines produced by a final newline.
    while rows
        .last()
        .is_some_and(|row| row.len() == 1 && row[0].is_empty())
    {
        rows.pop();
        total_rows = total_rows.saturating_sub(1);
    }
    (rows, total_rows, truncated)
}

fn csv_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    options: &PreviewOptions,
) -> PreviewDocument {
    let limit = options.max_text_bytes.clamp(1024, MAX_STRUCTURED_BYTES);
    let (bytes, truncated_bytes, total) = match read_limited(path, limit) {
        Ok(result) => result,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The CSV file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let (decoded, encoding) =
        decode_text_bytes(&bytes, doc.metadata.encoding.as_deref(), truncated_bytes);
    let text = sanitize_text(&decoded);
    let (rows, total_rows, mut truncated) = parse_csv_rows(&text, 200, 50);
    truncated = truncated || truncated_bytes;
    let mut out = doc.clone();
    out.truncated = truncated;
    out.metadata.encoding = Some(encoding);
    if truncated_bytes {
        out.message = Some(format!(
            "Showing the first {} of {} bytes.",
            bytes.len(),
            total
        ));
    }
    out.content = Some(PreviewContent::Csv {
        rows,
        total_rows,
        truncated,
    });
    out
}

fn json_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    options: &PreviewOptions,
) -> PreviewDocument {
    let limit = options.max_text_bytes.clamp(1024, MAX_STRUCTURED_BYTES);
    let (bytes, truncated_bytes, total) = match read_limited(path, limit) {
        Ok(result) => result,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The JSON file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let (decoded, encoding) =
        decode_text_bytes(&bytes, doc.metadata.encoding.as_deref(), truncated_bytes);
    let text = sanitize_text(&decoded);
    let mut out = doc.clone();
    out.truncated = truncated_bytes;
    out.metadata.encoding = Some(encoding);
    if truncated_bytes {
        if let Some(message) = out.message.as_mut() {
            *message = format!("Showing the first {} of {} bytes.", bytes.len(), total);
        } else {
            out.message = Some(format!(
                "Showing the first {} of {} bytes.",
                bytes.len(),
                total
            ));
        }
        out.content = Some(PreviewContent::Structured {
            format: "json".into(),
            text,
            truncated: true,
        });
        return out;
    }
    match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(value) => {
            let pretty = serde_json::to_string_pretty(&value).unwrap_or(text);
            out.content = Some(PreviewContent::Structured {
                format: "json".into(),
                text: pretty,
                truncated: false,
            });
        }
        Err(_) => {
            // Not valid JSON: fall back to a plain text view (never crash).
            out.content = Some(PreviewContent::Text {
                line_count: text.lines().count().max(1),
                text,
                encoding: "UTF-8".into(),
                language: "json".into(),
                total_bytes: bytes.len() as u64,
            });
            out.message = Some("This file is not valid JSON; showing it as text.".into());
        }
    }
    out
}

/// Minimal XML pretty-printer (bounded, no entity expansion).
pub fn pretty_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + input.len() / 4);
    let mut index = 0usize;
    let mut depth: usize = 0;
    let mut can_inline = false;
    let bytes = input.as_bytes();
    while index < bytes.len() {
        if bytes[index] == b'<' {
            let Some(end_rel) = input[index..].find('>') else {
                let tail = input[index..].trim();
                if !tail.is_empty() {
                    out.push_str(tail);
                }
                break;
            };
            let end = index + end_rel;
            let token = input[index..=end].trim();
            if token.is_empty() {
                index = end + 1;
                continue;
            }
            let is_cdata = token.starts_with("<![CDATA[");
            let is_decl = token.starts_with("<?") || token.starts_with("<!");
            let is_closing = token.starts_with("</");
            let is_self = token.ends_with("/>") || is_cdata;
            if is_closing {
                depth = depth.saturating_sub(1);
                if !can_inline {
                    out.push('\n');
                    for _ in 0..depth {
                        out.push_str("  ");
                    }
                }
                out.push_str(token);
                can_inline = false;
            } else {
                out.push('\n');
                for _ in 0..depth {
                    out.push_str("  ");
                }
                out.push_str(token);
                can_inline = true;
                if !is_self && !is_decl && !is_cdata {
                    depth += 1;
                }
            }
            index = end + 1;
        } else {
            let next = input[index..]
                .find('<')
                .map(|offset| index + offset)
                .unwrap_or(input.len());
            let text = input[index..next].trim();
            if !text.is_empty() {
                out.push_str(text);
                can_inline = true;
            }
            index = next;
        }
    }
    out.trim_start().to_string()
}

fn xml_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    options: &PreviewOptions,
) -> PreviewDocument {
    let limit = options.max_text_bytes.clamp(1024, MAX_STRUCTURED_BYTES);
    let (bytes, truncated_bytes, total) = match read_limited(path, limit) {
        Ok(result) => result,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The XML file could not be read.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            }
        }
    };
    let (decoded, encoding) =
        decode_text_bytes(&bytes, doc.metadata.encoding.as_deref(), truncated_bytes);
    let text = sanitize_text(&decoded);
    let mut out = doc.clone();
    out.truncated = truncated_bytes;
    out.metadata.encoding = Some(encoding);
    if truncated_bytes {
        out.message = Some(format!(
            "Showing the first {} of {} bytes.",
            bytes.len(),
            total
        ));
    }
    let formatted = if truncated_bytes {
        text
    } else {
        pretty_xml(&text)
    };
    out.content = Some(PreviewContent::Structured {
        format: "xml".into(),
        text: formatted,
        truncated: truncated_bytes,
    });
    out
}

fn office_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    options: &PreviewOptions,
    cancel: &dyn Fn() -> bool,
) -> PreviewDocument {
    if let Some(soffice) = options
        .libreoffice_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if let Some(pdf_bytes) = office_libreoffice_preview(path, soffice, cancel) {
            if cancel() {
                return PreviewDocument {
                    status: PreviewStatus::Cancelled,
                    ..doc.clone()
                }
                .message("Preview was cancelled.");
            }
            if pdf_bytes.len() as u64 > MAX_PDF_BYTES {
                return PreviewDocument {
                    status: PreviewStatus::TooLarge,
                    message: Some("The converted document is too large to preview safely.".into()),
                    ..doc.clone()
                };
            }
            let encrypted = pdf_bytes
                .windows(b"/Encrypt".len())
                .any(|window| window == b"/Encrypt");
            let mut out = doc.clone();
            out.content = Some(PreviewContent::Pdf {
                data_base64: B64.encode(&pdf_bytes),
                byte_length: pdf_bytes.len() as u64,
                encrypted,
                page_count: out.metadata.page_count,
            });
            return out;
        }
    }
    let ext = extension_of(path);
    if matches!(
        ext.as_str(),
        "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp"
    ) {
        if !options.office_builtin_extraction {
            return PreviewDocument {
                status: PreviewStatus::Unsupported,
                message: Some(
                    "Built-in Office document extraction is turned off in Settings → Preview."
                        .into(),
                ),
                ..doc.clone()
            };
        }
        return office_builtin_preview(path, doc, cancel);
    }
    PreviewDocument {
        status: PreviewStatus::Unsupported,
        message: Some(
            "This legacy or rich document format cannot be previewed in-app. Open it in the default app instead."
                .into(),
        ),
        ..doc.clone()
    }
}
