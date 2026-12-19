//! Advanced Quick Actions (item 14.04): image crop/resize/rotate + flattened
//! markup save, PDF operations are in `pdf_ops`, and audio/video trim/convert
//! with pure-Rust PCM WAV trimming plus optional `ffmpeg` for other formats.
//! Every write is atomic with Save a Copy / Replace + exact-byte undo.

use crate::undo_store::{write_atomic, UndoStore};
use base64::Engine;
use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, ImageReader};
use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_IMAGE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_PIXELS: u64 = 200_000_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ResizeSpec {
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// `fit` keeps aspect ratio within bounds, `fill` stretches to exact size.
    pub mode: String,
}

impl Default for ResizeSpec {
    fn default() -> Self {
        Self {
            width: None,
            height: None,
            mode: "fit".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CropSpec {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImageTransformRequest {
    pub input_path: String,
    /// Optional explicit target; empty chooses a conflict-safe sibling name.
    pub output_path: String,
    /// `preserve` | `png` | `jpeg` | `webp`
    pub format: String,
    pub quality: Option<u8>,
    /// `copy` (default) or `replace`.
    pub mode: String,
    pub resize: Option<ResizeSpec>,
    pub crop: Option<CropSpec>,
    /// Rotation in degrees: 0, 90, 180, 270 (clockwise).
    pub rotate: i32,
}

impl Default for ImageTransformRequest {
    fn default() -> Self {
        Self {
            input_path: String::new(),
            output_path: String::new(),
            format: "preserve".into(),
            quality: None,
            mode: "copy".into(),
            resize: None,
            crop: None,
            rotate: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SaveImageDataRequest {
    /// Original image path (used for naming and replace format).
    pub source_path: String,
    pub output_path: String,
    /// Data URL (`data:image/png;base64,...`) or raw base64 image bytes.
    pub data_url: String,
    pub format: String,
    pub quality: Option<u8>,
    pub mode: String,
    /// Optional suffix used for auto-generated copy names.
    pub name_suffix: String,
}

impl Default for SaveImageDataRequest {
    fn default() -> Self {
        Self {
            source_path: String::new(),
            output_path: String::new(),
            data_url: String::new(),
            format: "png".into(),
            quality: None,
            mode: "copy".into(),
            name_suffix: "-annotated".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedActionResult {
    pub path: String,
    pub original_path: String,
    /// `image` | `media`
    pub kind: String,
    pub bytes_written: u64,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaToolsStatus {
    pub ffmpeg_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_path: Option<String>,
    pub wav_trim_native: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MediaTrimRequest {
    pub input_path: String,
    pub output_path: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub mode: String,
    /// Re-encode instead of stream copy where ffmpeg is used.
    pub reencode: bool,
    pub quality: Option<u8>,
}

impl Default for MediaTrimRequest {
    fn default() -> Self {
        Self {
            input_path: String::new(),
            output_path: String::new(),
            start_ms: 0,
            end_ms: 0,
            mode: "copy".into(),
            reencode: false,
            quality: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MediaConvertRequest {
    pub input_path: String,
    pub output_path: String,
    /// e.g. `mp3`, `wav`, `ogg`, `flac`, `mp4`, `webm`, `mkv`, `gif`
    pub target_format: String,
    pub quality: Option<u8>,
    pub mode: String,
}

impl Default for MediaConvertRequest {
    fn default() -> Self {
        Self {
            input_path: String::new(),
            output_path: String::new(),
            target_format: String::new(),
            quality: None,
            mode: "copy".into(),
        }
    }
}

fn now_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

pub fn find_ffmpeg() -> Option<PathBuf> {
    if let Some(override_path) = std::env::var_os("KESTREL_FFMPEG") {
        let path = PathBuf::from(override_path);
        if path.is_file() {
            return Some(path);
        }
    }
    let path_var = std::env::var_os("PATH")?;
    let names: &[&str] = if cfg!(windows) {
        &["ffmpeg.exe", "ffmpeg"]
    } else {
        &["ffmpeg"]
    };
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn media_tools_status() -> MediaToolsStatus {
    let ffmpeg = find_ffmpeg();
    MediaToolsStatus {
        ffmpeg_available: ffmpeg.is_some(),
        ffmpeg_path: ffmpeg.map(|path| path.to_string_lossy().to_string()),
        wav_trim_native: true,
    }
}

fn validate_regular(path: &Path) -> Result<fs::Metadata, KestrelError> {
    let meta =
        fs::symlink_metadata(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    if meta.file_type().is_symlink() {
        return Err(KestrelError::unsupported(
            "Quick Actions do not modify symbolic links.",
        ));
    }
    if !meta.is_file() {
        return Err(KestrelError::unsupported(
            "Only regular files are supported.",
        ));
    }
    Ok(meta)
}

fn conflict_path(target: &Path) -> PathBuf {
    if !target.exists() {
        return target.to_path_buf();
    }
    let stem = target
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let ext = target
        .extension()
        .map(|value| value.to_string_lossy().to_string());
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    for index in 2..10_000u32 {
        let candidate = match &ext {
            Some(ext) => parent.join(format!("{stem} ({index}).{ext}")),
            None => parent.join(format!("{stem} ({index})")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    target.to_path_buf()
}

fn format_from_name(name: impl AsRef<Path>) -> Option<ImageFormat> {
    let ext = name
        .as_ref()
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())?;
    match ext.as_str() {
        "png" => Some(ImageFormat::Png),
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "webp" => Some(ImageFormat::WebP),
        "gif" => Some(ImageFormat::Gif),
        "bmp" => Some(ImageFormat::Bmp),
        "tif" | "tiff" => Some(ImageFormat::Tiff),
        _ => None,
    }
}

fn parse_format(requested: &str, fallback: ImageFormat) -> Result<ImageFormat, KestrelError> {
    match requested.trim().to_ascii_lowercase().as_str() {
        "" | "preserve" => Ok(fallback),
        "png" => Ok(ImageFormat::Png),
        "jpeg" | "jpg" => Ok(ImageFormat::Jpeg),
        "webp" => Ok(ImageFormat::WebP),
        other => Err(KestrelError::invalid_input(format!(
            "Unsupported image format '{other}'. Use png, jpeg or webp."
        ))),
    }
}

fn format_extension(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Png => "png",
        ImageFormat::Jpeg => "jpg",
        ImageFormat::WebP => "webp",
        ImageFormat::Gif => "gif",
        ImageFormat::Bmp => "bmp",
        ImageFormat::Tiff => "tiff",
        _ => "png",
    }
}

fn decode_image(path: &Path) -> Result<(DynamicImage, ImageFormat), KestrelError> {
    let meta = validate_regular(path)?;
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(KestrelError::invalid_input(
            "This image is too large to process safely.",
        ));
    }
    let bytes = fs::read(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    let guessed = image::guess_format(&bytes).map_err(|error| {
        KestrelError::invalid_input("The image could not be decoded.")
            .with_detail(error.to_string())
    })?;
    let reader = ImageReader::new(Cursor::new(&bytes))
        .with_guessed_format()
        .map_err(|error| {
            KestrelError::invalid_input("The image could not be decoded.")
                .with_detail(error.to_string())
        })?;
    let (width, height) = reader.into_dimensions().map_err(|error| {
        KestrelError::invalid_input("The image could not be decoded.")
            .with_detail(error.to_string())
    })?;
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(KestrelError::invalid_input(
            "This image is too large to process safely.",
        ));
    }
    let decoded = image::load_from_memory_with_format(&bytes, guessed).map_err(|error| {
        KestrelError::invalid_input("The image could not be decoded.")
            .with_detail(error.to_string())
    })?;
    Ok((decoded, guessed))
}

fn encode_image(
    image: &DynamicImage,
    format: ImageFormat,
    quality: Option<u8>,
) -> Result<Vec<u8>, KestrelError> {
    let mut cursor = Cursor::new(Vec::new());
    let quality = quality.unwrap_or(90).clamp(1, 100);
    match format {
        ImageFormat::Jpeg => {
            let rgb = image.to_rgb8();
            let mut encoder =
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut cursor, quality);
            encoder
                .encode(
                    rgb.as_raw(),
                    rgb.width(),
                    rgb.height(),
                    image::ExtendedColorType::Rgb8,
                )
                .map_err(|error| {
                    KestrelError::internal("Could not encode JPEG.").with_detail(error.to_string())
                })?;
        }
        ImageFormat::WebP => {
            let rgba = image.to_rgba8();
            let encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut cursor);
            encoder
                .encode(
                    rgba.as_raw(),
                    rgba.width(),
                    rgba.height(),
                    image::ExtendedColorType::Rgba8,
                )
                .map_err(|error| {
                    KestrelError::internal("Could not encode WebP.").with_detail(error.to_string())
                })?;
        }
        other => {
            image.write_to(&mut cursor, other).map_err(|error| {
                KestrelError::internal("Could not encode image.").with_detail(error.to_string())
            })?;
        }
    }
    Ok(cursor.into_inner())
}

fn write_result(
    target: &Path,
    original: &Path,
    bytes: &[u8],
    mode: &str,
    undo_store: Option<&UndoStore>,
    label: &str,
) -> Result<Option<String>, KestrelError> {
    match mode {
        "replace" => {
            if let Some(store) = undo_store {
                store.replace_file(target, bytes, label)
            } else {
                write_atomic(target, bytes)?;
                Ok(None)
            }
        }
        "copy" => {
            if target.exists() {
                return Err(KestrelError::new(
                    kestrel_core::ErrorCode::AlreadyExists,
                    "The output file already exists.",
                )
                .with_location(target.to_string_lossy().to_string()));
            }
            write_atomic(target, bytes)?;
            if let Some(store) = undo_store {
                let id = store.record_created(vec![target.to_string_lossy().to_string()], label)?;
                Ok(Some(id))
            } else {
                let _ = original;
                Ok(None)
            }
        }
        other => Err(KestrelError::invalid_input(format!(
            "mode must be copy or replace (got '{other}')"
        ))),
    }
}

fn resolve_target(
    original: &Path,
    explicit_output: &str,
    mode: &str,
    suffix_or_ext: &str,
    auto_suffix: bool,
) -> PathBuf {
    if mode == "replace" {
        return original.to_path_buf();
    }
    let trimmed = explicit_output.trim();
    if !trimmed.is_empty() {
        return PathBuf::from(trimmed);
    }
    let parent = original.parent().unwrap_or_else(|| Path::new("."));
    let stem = original
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let candidate = if auto_suffix {
        format!("{stem}{suffix_or_ext}")
    } else {
        format!("{stem}.{}", suffix_or_ext.trim_start_matches('.'))
    };
    conflict_path(&parent.join(candidate))
}

pub fn transform_image(
    request: &ImageTransformRequest,
    undo_store: Option<&UndoStore>,
) -> Result<AdvancedActionResult, KestrelError> {
    if request.input_path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose an image to edit."));
    }
    let mode = if request.mode.trim().is_empty() {
        "copy"
    } else {
        request.mode.trim()
    };
    if !matches!(mode, "copy" | "replace") {
        return Err(KestrelError::invalid_input("mode must be copy or replace."));
    }
    let input = PathBuf::from(request.input_path.trim());
    let (mut image, original_format) = decode_image(&input)?;
    if let Some(crop) = &request.crop {
        if crop.width == 0 || crop.height == 0 {
            return Err(KestrelError::invalid_input(
                "Crop size must be greater than zero.",
            ));
        }
        let (width, height) = (image.width(), image.height());
        if crop.x >= width || crop.y >= height {
            return Err(KestrelError::invalid_input(
                "The crop area is outside the image bounds.",
            ));
        }
        let crop_width = crop.width.min(width - crop.x);
        let crop_height = crop.height.min(height - crop.y);
        image = image.crop_imm(crop.x, crop.y, crop_width, crop_height);
    }
    let rotation = ((request.rotate % 360) + 360) % 360;
    match rotation {
        0 => {}
        90 => image = image.rotate90(),
        180 => image = image.rotate180(),
        270 => image = image.rotate270(),
        other => {
            return Err(KestrelError::invalid_input(format!(
                "Rotation must be 0, 90, 180 or 270 degrees (got {other})."
            )))
        }
    }
    if let Some(resize) = &request.resize {
        let (width, height) = (image.width(), image.height());
        let target_width = resize.width.unwrap_or(0);
        let target_height = resize.height.unwrap_or(0);
        if target_width == 0 && target_height == 0 {
            // No-op resize spec.
        } else {
            let (new_w, new_h) = if resize.mode == "fill" && target_width > 0 && target_height > 0 {
                (target_width, target_height)
            } else if target_width > 0 && target_height > 0 {
                let scale =
                    (target_width as f64 / width as f64).min(target_height as f64 / height as f64);
                (
                    ((width as f64 * scale).round() as u32).max(1),
                    ((height as f64 * scale).round() as u32).max(1),
                )
            } else if target_width > 0 {
                let scale = target_width as f64 / width as f64;
                (
                    target_width,
                    ((height as f64 * scale).round() as u32).max(1),
                )
            } else {
                let scale = target_height as f64 / height as f64;
                (
                    ((width as f64 * scale).round() as u32).max(1),
                    target_height,
                )
            };
            if new_w > 16_384 || new_h > 16_384 || u64::from(new_w) * u64::from(new_h) > MAX_PIXELS
            {
                return Err(KestrelError::invalid_input(
                    "The requested resize dimensions are too large.",
                ));
            }
            image = image.resize_exact(new_w, new_h, FilterType::Triangle);
        }
    }
    let format = parse_format(&request.format, original_format)?;
    let bytes = encode_image(&image, format, request.quality)?;
    let target = resolve_target(
        &input,
        &request.output_path,
        mode,
        format_extension(format),
        false,
    );
    let undo_id = write_result(
        &target,
        &input,
        &bytes,
        mode,
        undo_store,
        "Image quick action",
    )?;
    Ok(AdvancedActionResult {
        path: target.to_string_lossy().to_string(),
        original_path: input.to_string_lossy().to_string(),
        kind: "image".into(),
        bytes_written: bytes.len() as u64,
        mode: mode.to_string(),
        undo_id,
        width: Some(image.width()),
        height: Some(image.height()),
        detail: None,
    })
}

pub fn save_image_data(
    request: &SaveImageDataRequest,
    undo_store: Option<&UndoStore>,
) -> Result<AdvancedActionResult, KestrelError> {
    if request.data_url.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "No annotated image data was provided.",
        ));
    }
    let mode = if request.mode.trim().is_empty() {
        "copy"
    } else {
        request.mode.trim()
    };
    if !matches!(mode, "copy" | "replace") {
        return Err(KestrelError::invalid_input("mode must be copy or replace."));
    }
    let encoded = request
        .data_url
        .split_once(',')
        .map(|(_, data)| data)
        .unwrap_or(request.data_url.as_str())
        .trim();
    let raw = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| {
            KestrelError::invalid_input("The annotated image data is not valid base64.")
                .with_detail(error.to_string())
        })?;
    // Validate and re-encode to the requested format when needed.
    let decoded = image::load_from_memory(&raw).map_err(|error| {
        KestrelError::invalid_input("The annotated image data is not a valid image.")
            .with_detail(error.to_string())
    })?;
    let source = PathBuf::from(request.source_path.trim());
    let fallback_format = format_from_name(&source)
        .or_else(|| format_from_name(&request.output_path))
        .unwrap_or(ImageFormat::Png);
    let requested_format = if request.format.trim().is_empty() {
        "preserve"
    } else {
        request.format.trim()
    };
    let format = if requested_format == "preserve" {
        fallback_format
    } else {
        parse_format(requested_format, fallback_format)?
    };
    let bytes = if format == ImageFormat::Png && raw.starts_with(b"\x89PNG\r\n\x1a\n") {
        raw
    } else {
        encode_image(&decoded, format, request.quality)?
    };
    let suffix = if request.name_suffix.trim().is_empty() {
        "-annotated"
    } else {
        request.name_suffix.trim()
    };
    let target = if !request.output_path.trim().is_empty() {
        PathBuf::from(request.output_path.trim())
    } else if mode == "replace" {
        if request.source_path.trim().is_empty() {
            return Err(KestrelError::invalid_input(
                "A source path is required for replace mode.",
            ));
        }
        source.clone()
    } else {
        if request.source_path.trim().is_empty() {
            return Err(KestrelError::invalid_input(
                "A source path is required to name the annotated copy.",
            ));
        }
        let parent = source.parent().unwrap_or_else(|| Path::new("."));
        let stem = source
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "image".into());
        conflict_path(&parent.join(format!("{stem}{suffix}.{}", format_extension(format))))
    };
    let undo_id = write_result(&target, &source, &bytes, mode, undo_store, "Image markup")?;
    Ok(AdvancedActionResult {
        path: target.to_string_lossy().to_string(),
        original_path: if request.source_path.trim().is_empty() {
            String::new()
        } else {
            request.source_path.clone()
        },
        kind: "image".into(),
        bytes_written: bytes.len() as u64,
        mode: mode.to_string(),
        undo_id,
        width: Some(decoded.width()),
        height: Some(decoded.height()),
        detail: None,
    })
}

// ---------------------------------------------------------------------------
// Audio / video trim & convert
// ---------------------------------------------------------------------------

struct WavInfo {
    format_chunk: Vec<u8>,
    data_offset: usize,
    data_len: usize,
    byte_rate: u32,
    format_tag: u16,
}

fn parse_wav(bytes: &[u8]) -> Option<WavInfo> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut offset = 12usize;
    let mut format_chunk: Option<Vec<u8>> = None;
    let mut byte_rate = 0u32;
    let mut format_tag = 0u16;
    let mut data_offset = 0usize;
    let mut data_len = 0usize;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        let body = offset + 8;
        let end = (body + size).min(bytes.len());
        if id == b"fmt " {
            let chunk = &bytes[body..end];
            if chunk.len() >= 16 {
                format_tag = u16::from_le_bytes([chunk[0], chunk[1]]);
                byte_rate = u32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]);
                format_chunk = Some(chunk.to_vec());
            }
        } else if id == b"data" {
            data_offset = body;
            data_len = end.saturating_sub(body);
            break;
        }
        offset = body + size + (size % 2);
    }
    Some(WavInfo {
        format_chunk: format_chunk?,
        data_offset,
        data_len,
        byte_rate,
        format_tag,
    })
}

fn write_wav(format_chunk: &[u8], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + 8 + format_chunk.len() + 8 + data.len());
    out.extend_from_slice(b"RIFF");
    let riff_size = 4 + (8 + format_chunk.len() as u32) + (8 + data.len() as u32);
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&(format_chunk.len() as u32).to_le_bytes());
    out.extend_from_slice(format_chunk);
    if format_chunk.len() % 2 == 1 {
        out.push(0);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
    out
}

fn trim_wav_native(input: &Path, start_ms: u64, end_ms: u64) -> Result<Vec<u8>, KestrelError> {
    let bytes = fs::read(input).map_err(|error| KestrelError::from_io(&error, Some(input)))?;
    let info = parse_wav(&bytes).ok_or_else(|| {
        KestrelError::unsupported("The WAV file uses an unsupported chunk layout.")
    })?;
    if info.format_tag != 1 || info.byte_rate == 0 {
        return Err(KestrelError::unsupported(
            "Native WAV trimming supports uncompressed PCM WAV files only.",
        ));
    }
    let start_byte = ((start_ms as u128 * info.byte_rate as u128) / 1000) as usize;
    let end_byte = ((end_ms as u128 * info.byte_rate as u128) / 1000) as usize;
    let start_byte = start_byte.min(info.data_len);
    let end_byte = end_byte.min(info.data_len);
    if end_byte <= start_byte {
        return Err(KestrelError::invalid_input(
            "The trim end must be after the trim start.",
        ));
    }
    let slice = &bytes[info.data_offset + start_byte..info.data_offset + end_byte];
    Ok(write_wav(&info.format_chunk, slice))
}

fn run_ffmpeg(program: &Path, args: &[String]) -> Result<(), KestrelError> {
    let output = Command::new(program).args(args).output().map_err(|error| {
        KestrelError::internal("Could not start ffmpeg.").with_detail(error.to_string())
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let snippet: String = stderr.chars().take(600).collect();
        return Err(
            KestrelError::internal("ffmpeg could not complete the media operation.")
                .with_detail(snippet),
        );
    }
    Ok(())
}

fn temp_media_path(target: &Path) -> PathBuf {
    let ext = target
        .extension()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "tmp".into());
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    parent.join(format!(".kestrel-media-{}.{ext}", now_nanos()))
}

pub fn trim_media(
    request: &MediaTrimRequest,
    undo_store: Option<&UndoStore>,
) -> Result<AdvancedActionResult, KestrelError> {
    if request.input_path.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose an audio or video file.",
        ));
    }
    if request.end_ms <= request.start_ms {
        return Err(KestrelError::invalid_input(
            "The trim end must be after the trim start.",
        ));
    }
    let mode = if request.mode.trim().is_empty() {
        "copy"
    } else {
        request.mode.trim()
    };
    if !matches!(mode, "copy" | "replace") {
        return Err(KestrelError::invalid_input("mode must be copy or replace."));
    }
    let input = PathBuf::from(request.input_path.trim());
    validate_regular(&input)?;
    let extension = input
        .extension()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "bin".into());
    let is_wav = extension.eq_ignore_ascii_case("wav");
    let use_native_wav = is_wav && !request.reencode;
    let target = resolve_target(
        &input,
        &request.output_path,
        mode,
        &format!("-trimmed.{extension}"),
        true,
    );
    let (bytes, detail) = if use_native_wav {
        (
            trim_wav_native(&input, request.start_ms, request.end_ms)?,
            "Native PCM WAV trim".to_string(),
        )
    } else {
        let ffmpeg = find_ffmpeg().ok_or_else(|| {
            KestrelError::unsupported(
                "ffmpeg was not found on PATH. Install ffmpeg (or set KESTREL_FFMPEG) for this media format; uncompressed PCM WAV can be trimmed natively.",
            )
        })?;
        let temp = temp_media_path(&target);
        let duration = (request.end_ms - request.start_ms) as f64 / 1000.0;
        let start = request.start_ms as f64 / 1000.0;
        let mut args = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
            "-nostdin".to_string(),
            "-ss".to_string(),
            format!("{start:.3}"),
            "-i".to_string(),
            input.to_string_lossy().to_string(),
            "-t".to_string(),
            format!("{duration:.3}"),
        ];
        if !request.reencode {
            args.push("-c".into());
            args.push("copy".into());
        }
        args.push(temp.to_string_lossy().to_string());
        let result = run_ffmpeg(&ffmpeg, &args);
        if let Err(error) = result {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
        let data = fs::read(&temp).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        let _ = fs::remove_file(&temp);
        (data, "Trimmed with ffmpeg".to_string())
    };
    let undo_id = write_result(&target, &input, &bytes, mode, undo_store, "Trim media")?;
    Ok(AdvancedActionResult {
        path: target.to_string_lossy().to_string(),
        original_path: input.to_string_lossy().to_string(),
        kind: "media".into(),
        bytes_written: bytes.len() as u64,
        mode: mode.to_string(),
        undo_id,
        width: None,
        height: None,
        detail: Some(detail),
    })
}

fn allowed_target_formats() -> &'static [&'static str] {
    &[
        "mp3", "wav", "ogg", "flac", "m4a", "aac", "mp4", "webm", "mkv", "mov", "gif", "avi",
    ]
}

pub fn convert_media(
    request: &MediaConvertRequest,
    undo_store: Option<&UndoStore>,
) -> Result<AdvancedActionResult, KestrelError> {
    if request.input_path.trim().is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose an audio or video file.",
        ));
    }
    let target_format = request.target_format.trim().to_ascii_lowercase();
    if !allowed_target_formats().contains(&target_format.as_str()) {
        return Err(KestrelError::invalid_input(format!(
            "Unsupported target format '{target_format}'."
        )));
    }
    let mode = if request.mode.trim().is_empty() {
        "copy"
    } else {
        request.mode.trim()
    };
    if !matches!(mode, "copy" | "replace") {
        return Err(KestrelError::invalid_input("mode must be copy or replace."));
    }
    let input = PathBuf::from(request.input_path.trim());
    validate_regular(&input)?;
    let ffmpeg = find_ffmpeg().ok_or_else(|| {
        KestrelError::unsupported(
            "ffmpeg was not found on PATH. Install ffmpeg (or set KESTREL_FFMPEG) to convert audio and video files.",
        )
    })?;
    let target = if mode == "replace" {
        input.with_extension(&target_format)
    } else {
        resolve_target(&input, &request.output_path, mode, &target_format, false)
    };
    let temp = temp_media_path(&target);
    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-nostdin".to_string(),
        "-i".to_string(),
        input.to_string_lossy().to_string(),
    ];
    if let Some(quality) = request.quality {
        // 0 = best .. 9 = worst for audio VBR where applicable.
        let mapped = (9u8.saturating_sub(quality.min(100) / 11)).min(9);
        args.push("-q:a".into());
        args.push(mapped.to_string());
    }
    args.push(temp.to_string_lossy().to_string());
    if let Err(error) = run_ffmpeg(&ffmpeg, &args) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    let bytes = fs::read(&temp).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
    let _ = fs::remove_file(&temp);
    let undo_id = write_result(&target, &input, &bytes, mode, undo_store, "Convert media")?;
    Ok(AdvancedActionResult {
        path: target.to_string_lossy().to_string(),
        original_path: input.to_string_lossy().to_string(),
        kind: "media".into(),
        bytes_written: bytes.len() as u64,
        mode: mode.to_string(),
        undo_id,
        width: None,
        height: None,
        detail: Some(format!("Converted to {target_format}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use std::io::Write;

    fn write_png(path: &Path, width: u32, height: u32) {
        let image = RgbaImage::from_pixel(width, height, Rgba([200, 40, 40, 255]));
        image.save(path).unwrap();
    }

    #[test]
    fn transforms_crop_resize_rotate_and_saves_annotated_copy() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let source = dir.path().join("photo.png");
        write_png(&source, 40, 20);
        let result = transform_image(
            &ImageTransformRequest {
                input_path: source.to_string_lossy().to_string(),
                format: "png".into(),
                mode: "copy".into(),
                crop: Some(CropSpec {
                    x: 4,
                    y: 2,
                    width: 16,
                    height: 10,
                }),
                resize: Some(ResizeSpec {
                    width: Some(30),
                    height: None,
                    mode: "fit".into(),
                }),
                rotate: 90,
                ..ImageTransformRequest::default()
            },
            Some(&store),
        )
        .unwrap();
        assert_eq!(result.width, Some(30));
        assert_eq!(result.height, Some(48));
        assert_ne!(result.path, source.to_string_lossy());
        assert!(Path::new(&result.path).exists());
        assert!(source.exists());

        // Replace mode backs up and undo restores exact bytes.
        let original = fs::read(&source).unwrap();
        let replaced = transform_image(
            &ImageTransformRequest {
                input_path: source.to_string_lossy().to_string(),
                format: "jpeg".into(),
                quality: Some(80),
                mode: "replace".into(),
                rotate: 180,
                ..ImageTransformRequest::default()
            },
            Some(&store),
        )
        .unwrap();
        assert_eq!(replaced.path, source.to_string_lossy());
        let undo_id = replaced.undo_id.unwrap();
        store.undo(&undo_id).unwrap();
        assert_eq!(fs::read(&source).unwrap(), original);

        // Annotated data URL save.
        let data = base64::engine::general_purpose::STANDARD.encode(&original);
        let annotated = save_image_data(
            &SaveImageDataRequest {
                source_path: source.to_string_lossy().to_string(),
                data_url: format!("data:image/png;base64,{data}"),
                format: "preserve".into(),
                mode: "copy".into(),
                ..SaveImageDataRequest::default()
            },
            Some(&store),
        )
        .unwrap();
        assert!(annotated.path.contains("-annotated"));
        assert!(Path::new(&annotated.path).exists());
        assert!(dir.path().join("photo-annotated.png").exists());
    }

    fn write_test_wav(path: &Path, samples: &[i16], sample_rate: u32) {
        let mut data = Vec::new();
        for sample in samples {
            data.extend_from_slice(&sample.to_le_bytes());
        }
        let byte_rate = sample_rate * 2;
        let fmt_len = 16u32;
        let riff_size = 4 + (8 + fmt_len) + (8 + data.len() as u32);
        let mut file = fs::File::create(path).unwrap();
        file.write_all(b"RIFF").unwrap();
        file.write_all(&riff_size.to_le_bytes()).unwrap();
        file.write_all(b"WAVE").unwrap();
        file.write_all(b"fmt ").unwrap();
        file.write_all(&fmt_len.to_le_bytes()).unwrap();
        file.write_all(&1u16.to_le_bytes()).unwrap();
        file.write_all(&1u16.to_le_bytes()).unwrap();
        file.write_all(&sample_rate.to_le_bytes()).unwrap();
        file.write_all(&byte_rate.to_le_bytes()).unwrap();
        file.write_all(&2u16.to_le_bytes()).unwrap();
        file.write_all(&16u16.to_le_bytes()).unwrap();
        file.write_all(b"data").unwrap();
        file.write_all(&(data.len() as u32).to_le_bytes()).unwrap();
        file.write_all(&data).unwrap();
    }

    #[test]
    fn native_wav_trim_slices_pcm_samples_and_replaces_with_undo() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let wav = dir.path().join("tone.wav");
        // 1000 samples at 1000 Hz = 1 byte rate 2000 B/s -> 2 bytes per ms.
        let samples: Vec<i16> = (0..1000).map(|value| value as i16).collect();
        write_test_wav(&wav, &samples, 1000);
        let result = trim_media(
            &MediaTrimRequest {
                input_path: wav.to_string_lossy().to_string(),
                start_ms: 100,
                end_ms: 300,
                mode: "copy".into(),
                ..MediaTrimRequest::default()
            },
            Some(&store),
        )
        .unwrap();
        assert!(result.path.ends_with("tone-trimmed.wav"));
        let bytes = fs::read(&result.path).unwrap();
        let info = parse_wav(&bytes).unwrap();
        assert_eq!(info.format_tag, 1);
        // 200ms at 2000 B/s = 400 bytes = 200 samples.
        assert_eq!(info.data_len, 400);
        let expected = 100i16.to_le_bytes();
        assert_eq!(&bytes[info.data_offset..info.data_offset + 2], &expected);

        let original = fs::read(&wav).unwrap();
        let replaced = trim_media(
            &MediaTrimRequest {
                input_path: wav.to_string_lossy().to_string(),
                start_ms: 0,
                end_ms: 50,
                mode: "replace".into(),
                ..MediaTrimRequest::default()
            },
            Some(&store),
        )
        .unwrap();
        assert_eq!(replaced.path, wav.to_string_lossy());
        store.undo(replaced.undo_id.as_deref().unwrap()).unwrap();
        assert_eq!(fs::read(&wav).unwrap(), original);

        let error = trim_media(
            &MediaTrimRequest {
                input_path: wav.to_string_lossy().to_string(),
                start_ms: 300,
                end_ms: 100,
                ..MediaTrimRequest::default()
            },
            Some(&store),
        )
        .unwrap_err();
        assert!(error.message.contains("end"));
    }

    #[test]
    fn convert_media_requires_ffmpeg_and_valid_format() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("clip.mp4");
        fs::write(&file, b"not really a video").unwrap();
        assert!(convert_media(
            &MediaConvertRequest {
                input_path: file.to_string_lossy().to_string(),
                target_format: "exe".into(),
                ..MediaConvertRequest::default()
            },
            None
        )
        .is_err());
        if find_ffmpeg().is_none() {
            let error = convert_media(
                &MediaConvertRequest {
                    input_path: file.to_string_lossy().to_string(),
                    target_format: "mp3".into(),
                    ..MediaConvertRequest::default()
                },
                None,
            )
            .unwrap_err();
            assert!(error.message.contains("ffmpeg"));
        }
    }
}
