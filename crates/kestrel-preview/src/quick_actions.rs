//! Quick Actions v2 (Phase 12.05): create a PDF from selected images, convert
//! images between PNG/JPEG/WebP with Save a Copy vs atomic Replace (lossless
//! undo backup), and related atomic file helpers. All operations never modify
//! originals unless Replace is explicitly requested.

use crate::error::PreviewError;
use image::{DynamicImage, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_INPUT_BYTES: u64 = 256 * 1024 * 1024;
const MAX_PIXELS: u64 = 200_000_000;
const MAX_PDF_PAGES: usize = 500;
const MAX_PDF_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const MAX_QUICK_UNDO: usize = 30;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertImageRequest {
    pub input_path: String,
    /// `png` | `jpeg` | `webp`
    pub format: String,
    /// 1..=100 for JPEG/WebP (ignored for PNG).
    pub quality: Option<u8>,
    /// `copy` (default) writes a new sibling file; `replace` atomically
    /// replaces the original and returns an undo id.
    pub mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertImageResult {
    pub path: String,
    pub original_path: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bytes_written: u64,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePdfRequest {
    pub image_paths: Vec<String>,
    pub output_dir: String,
    pub name: Option<String>,
    /// `fit` (page matches image), `a4`, or `letter` (default `fit`).
    pub page_size: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePdfResult {
    pub path: String,
    pub pages: usize,
    pub bytes_written: u64,
    pub page_size: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickUndoResult {
    pub path: String,
    pub bytes_written: u64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn temp_sibling(target: &Path, label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let name = format!(".kestrel-{label}-{}-{nanos}.tmp", std::process::id());
    target
        .parent()
        .map(|parent| parent.join(&name))
        .unwrap_or_else(|| PathBuf::from(name))
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), PreviewError> {
    let temp = temp_sibling(target, "quick");
    if let Err(error) = fs::write(&temp, bytes) {
        let _ = fs::remove_file(&temp);
        return Err(PreviewError::from(error).with_detail(format!("writing {}", temp.display())));
    }
    if let Err(error) = fs::rename(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(
            PreviewError::from(error).with_detail(format!("replacing {}", target.display()))
        );
    }
    Ok(())
}

fn validate_image_file(path: &Path) -> Result<fs::Metadata, PreviewError> {
    let meta = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            PreviewError::not_found("The image could not be found.")
        } else {
            PreviewError::from(error)
        }
    })?;
    if meta.file_type().is_symlink() {
        return Err(PreviewError::unsupported(
            "Quick Actions do not modify symbolic links.",
        ));
    }
    if !meta.is_file() {
        return Err(PreviewError::unsupported("Only image files are supported."));
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err(PreviewError::new(
            "TOO_LARGE",
            "This image is too large to process safely.",
        ));
    }
    Ok(meta)
}

fn load_oriented_image(path: &Path) -> Result<(DynamicImage, Vec<u8>), PreviewError> {
    let meta = validate_image_file(path)?;
    let _ = meta;
    let bytes = fs::read(path).map_err(PreviewError::from)?;
    let guessed = image::guess_format(&bytes).map_err(|error| {
        PreviewError::corrupt("The image appears to be damaged.").with_detail(error.to_string())
    })?;
    let reader = ImageReader::new(Cursor::new(&bytes))
        .with_guessed_format()
        .map_err(|error| {
            PreviewError::corrupt("The image appears to be damaged.").with_detail(error.to_string())
        })?;
    let (width, height) = reader.into_dimensions().map_err(|error| {
        PreviewError::corrupt("The image appears to be damaged.").with_detail(error.to_string())
    })?;
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(PreviewError::new(
            "TOO_LARGE",
            "This image is too large to process safely.",
        ));
    }
    let decoded = image::load_from_memory_with_format(&bytes, guessed).map_err(|error| {
        PreviewError::corrupt("The image could not be decoded.").with_detail(error.to_string())
    })?;
    let orientation = if guessed == ImageFormat::Jpeg {
        kestrel_metadata::extract_file(path)
            .orientation
            .unwrap_or(1)
    } else {
        1
    };
    let oriented = apply_exif_orientation(decoded, orientation);
    Ok((oriented, bytes))
}

fn apply_exif_orientation(image: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate270().fliph(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn encode_image(image: &DynamicImage, format: &str, quality: u8) -> Result<Vec<u8>, PreviewError> {
    let mut out = Vec::new();
    match format {
        "png" => {
            image
                .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
                .map_err(|error| {
                    PreviewError::internal("The PNG image could not be encoded.")
                        .with_detail(error.to_string())
                })?;
        }
        "jpeg" | "jpg" => {
            let rgb = DynamicImage::ImageRgb8(image.to_rgb8());
            let mut encoder =
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality.clamp(1, 100));
            encoder.encode_image(&rgb).map_err(|error| {
                PreviewError::internal("The JPEG image could not be encoded.")
                    .with_detail(error.to_string())
            })?;
        }
        "webp" => {
            let rgba = image.to_rgba8();
            let encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut out);
            encoder
                .encode(
                    &rgba,
                    rgba.width(),
                    rgba.height(),
                    image::ExtendedColorType::Rgba8,
                )
                .map_err(|error| {
                    PreviewError::internal("The WebP image could not be encoded.")
                        .with_detail(error.to_string())
                })?;
        }
        _ => {
            return Err(PreviewError::unsupported(
                "Images can be converted to PNG, JPEG or WebP.",
            ));
        }
    }
    Ok(out)
}

fn extension_for_format(format: &str) -> Option<&'static str> {
    match format {
        "png" => Some("png"),
        "jpeg" | "jpg" => Some("jpg"),
        "webp" => Some("webp"),
        _ => None,
    }
}

fn unique_converted_path(original: &Path, extension: &str) -> PathBuf {
    let parent = original.parent().unwrap_or_else(|| Path::new("."));
    let stem = original
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "image".to_string());
    let make = |suffix: &str| -> PathBuf {
        parent.join(format!("{stem} - Converted{suffix}.{extension}"))
    };
    let first = make("");
    if !first.exists() {
        return first;
    }
    for index in 2..1000 {
        let candidate = make(&format!(" ({index})"));
        if !candidate.exists() {
            return candidate;
        }
    }
    make(" (copy)")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuickUndoRecord {
    id: String,
    path: String,
    created_ms: i64,
}

fn prune_quick_undo(undo_dir: &Path) {
    let Ok(entries) = fs::read_dir(undo_dir) else {
        return;
    };
    let mut records: Vec<(PathBuf, SystemTime)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("bin") {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .unwrap_or(UNIX_EPOCH);
            Some((path, modified))
        })
        .collect();
    if records.len() <= MAX_QUICK_UNDO {
        return;
    }
    records.sort_by_key(|(_, modified)| *modified);
    let remove_count = records.len() - MAX_QUICK_UNDO;
    for (bin_path, _) in records.into_iter().take(remove_count) {
        let _ = fs::remove_file(&bin_path);
        let _ = fs::remove_file(bin_path.with_extension("json"));
    }
}

fn store_quick_undo(
    undo_dir: &Path,
    original_path: &Path,
    original_bytes: &[u8],
) -> Result<String, PreviewError> {
    fs::create_dir_all(undo_dir)?;
    let id = uuid::Uuid::new_v4().to_string();
    let record = QuickUndoRecord {
        id: id.clone(),
        path: original_path.to_string_lossy().to_string(),
        created_ms: now_ms(),
    };
    fs::write(undo_dir.join(format!("{id}.bin")), original_bytes)?;
    fs::write(
        undo_dir.join(format!("{id}.json")),
        serde_json::to_vec(&record).map_err(|error| {
            PreviewError::internal("Could not save quick action undo metadata.")
                .with_detail(error.to_string())
        })?,
    )?;
    prune_quick_undo(undo_dir);
    Ok(id)
}

/// Converts one image to PNG/JPEG/WebP. Copy mode leaves the original
/// untouched and writes `<name> - Converted.<ext>`; Replace mode writes
/// atomically and stores a lossless undo backup under `undo_dir`.
pub fn convert_image_file(
    request: &ConvertImageRequest,
    undo_dir: &Path,
) -> Result<ConvertImageResult, PreviewError> {
    let input = Path::new(&request.input_path);
    let format = request.format.to_ascii_lowercase();
    let Some(extension) = extension_for_format(&format) else {
        return Err(PreviewError::invalid_input(
            "Target format must be png, jpeg or webp.",
        ));
    };
    let normalized_format = if format == "jpg" {
        "jpeg"
    } else {
        format.as_str()
    };
    let quality = request.quality.unwrap_or(90).clamp(1, 100);
    let mode = request
        .mode
        .as_deref()
        .unwrap_or("copy")
        .to_ascii_lowercase();
    if mode != "copy" && mode != "replace" {
        return Err(PreviewError::invalid_input("Mode must be copy or replace."));
    }
    let (image, original_bytes) = load_oriented_image(input)?;
    let width = image.width();
    let height = image.height();
    let encoded = encode_image(&image, normalized_format, quality)?;
    let bytes_written = encoded.len() as u64;
    let original_path = input.to_string_lossy().to_string();
    if mode == "replace" {
        let undo_id = store_quick_undo(undo_dir, input, &original_bytes)?;
        if let Err(error) = write_atomic(input, &encoded) {
            let _ = fs::remove_file(undo_dir.join(format!("{undo_id}.bin")));
            let _ = fs::remove_file(undo_dir.join(format!("{undo_id}.json")));
            return Err(error);
        }
        Ok(ConvertImageResult {
            path: original_path.clone(),
            original_path,
            format: normalized_format.to_string(),
            width,
            height,
            bytes_written,
            mode,
            undo_id: Some(undo_id),
        })
    } else {
        let destination = unique_converted_path(input, extension);
        if let Some(parent) = destination.parent() {
            if !parent.exists() {
                return Err(PreviewError::not_found(
                    "The folder for the converted copy no longer exists.",
                ));
            }
        }
        write_atomic(&destination, &encoded)?;
        Ok(ConvertImageResult {
            path: destination.to_string_lossy().to_string(),
            original_path,
            format: normalized_format.to_string(),
            width,
            height,
            bytes_written,
            mode,
            undo_id: None,
        })
    }
}

/// Restores the original bytes saved by a Replace-mode quick action.
pub fn undo_quick_action(undo_dir: &Path, undo_id: &str) -> Result<QuickUndoResult, PreviewError> {
    if undo_id.is_empty()
        || undo_id.len() > 80
        || !undo_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
    {
        return Err(PreviewError::invalid_input("Invalid quick action undo id."));
    }
    let record_path = undo_dir.join(format!("{undo_id}.json"));
    let backup_path = undo_dir.join(format!("{undo_id}.bin"));
    let record: QuickUndoRecord = serde_json::from_slice(
        &fs::read(&record_path)
            .map_err(|_| PreviewError::not_found("That action can no longer be undone."))?,
    )
    .map_err(|error| {
        PreviewError::corrupt("The quick action undo record is damaged.")
            .with_detail(error.to_string())
    })?;
    let original = fs::read(&backup_path)
        .map_err(|_| PreviewError::not_found("The quick action undo backup is missing."))?;
    let target = Path::new(&record.path);
    let parent = target
        .parent()
        .ok_or_else(|| PreviewError::invalid_input("The original path is not valid."))?;
    if !parent.exists() {
        return Err(PreviewError::not_found(
            "The original folder no longer exists; the action cannot be undone.",
        ));
    }
    write_atomic(target, &original)?;
    let _ = fs::remove_file(&backup_path);
    let _ = fs::remove_file(&record_path);
    Ok(QuickUndoResult {
        path: record.path,
        bytes_written: original.len() as u64,
    })
}

fn pdf_number(value: f64) -> String {
    let formatted = format!("{value:.2}");
    let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "-0" {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

struct PdfImage {
    width: u32,
    height: u32,
    jpeg: Vec<u8>,
}

fn load_pdf_image(path: &Path) -> Result<PdfImage, PreviewError> {
    let (image, _) = load_oriented_image(path)?;
    let width = image.width();
    let height = image.height();
    if width == 0 || height == 0 {
        return Err(PreviewError::corrupt("The image has no pixels."));
    }
    let rgb = DynamicImage::ImageRgb8(composite_on_white(&image));
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90);
    encoder.encode_image(&rgb).map_err(|error| {
        PreviewError::internal("The image could not be prepared for PDF export.")
            .with_detail(error.to_string())
    })?;
    Ok(PdfImage {
        width,
        height,
        jpeg,
    })
}

fn composite_on_white(image: &DynamicImage) -> image::RgbImage {
    if !image.color().has_alpha() {
        return image.to_rgb8();
    }
    let rgba = image.to_rgba8();
    let mut rgb = image::RgbImage::new(rgba.width(), rgba.height());
    for (x, y, pixel) in rgba.enumerate_pixels() {
        let alpha = f32::from(pixel[3]) / 255.0;
        let blend = |channel: u8| -> u8 {
            (f32::from(channel) * alpha + 255.0 * (1.0 - alpha)).round() as u8
        };
        rgb.put_pixel(
            x,
            y,
            image::Rgb([blend(pixel[0]), blend(pixel[1]), blend(pixel[2])]),
        );
    }
    rgb
}

fn page_rect(page_size: &str, image: &PdfImage) -> (f64, f64, f64, f64, f64) {
    // Returns (page_w, page_h, draw_w, draw_h, margin) in PDF points.
    match page_size {
        "a4" => {
            let (page_w, page_h, margin) = (595.0, 842.0, 18.0);
            let (draw_w, draw_h) = fit_rect(
                f64::from(image.width),
                f64::from(image.height),
                page_w - margin * 2.0,
                page_h - margin * 2.0,
            );
            (page_w, page_h, draw_w, draw_h, margin)
        }
        "letter" => {
            let (page_w, page_h, margin) = (612.0, 792.0, 18.0);
            let (draw_w, draw_h) = fit_rect(
                f64::from(image.width),
                f64::from(image.height),
                page_w - margin * 2.0,
                page_h - margin * 2.0,
            );
            (page_w, page_h, draw_w, draw_h, margin)
        }
        _ => {
            // Fit page: 1 pixel = 1 point, capped to PDF-friendly dimensions
            // while preserving aspect ratio.
            let max_dim = 14_400.0;
            let img_w = f64::from(image.width);
            let img_h = f64::from(image.height);
            let scale = (max_dim / img_w).min(max_dim / img_h).min(1.0);
            let draw_w = (img_w * scale).max(1.0);
            let draw_h = (img_h * scale).max(1.0);
            (draw_w, draw_h, draw_w, draw_h, 0.0)
        }
    }
}

fn fit_rect(img_w: f64, img_h: f64, box_w: f64, box_h: f64) -> (f64, f64) {
    if img_w <= 0.0 || img_h <= 0.0 {
        return (box_w.max(1.0), box_h.max(1.0));
    }
    let scale = (box_w / img_w).min(box_h / img_h);
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    ((img_w * scale).max(1.0), (img_h * scale).max(1.0))
}

fn pdf_safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|ch| {
            !ch.is_control() && !matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').trim();
    if trimmed.is_empty() {
        "Images".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn unique_pdf_path(output_dir: &Path, stem: &str) -> PathBuf {
    let first = output_dir.join(format!("{stem}.pdf"));
    if !first.exists() {
        return first;
    }
    for index in 2..1000 {
        let candidate = output_dir.join(format!("{stem} ({index}).pdf"));
        if !candidate.exists() {
            return candidate;
        }
    }
    output_dir.join(format!("{stem} (copy).pdf"))
}

/// Writes a local PDF (one image per page, page order follows `image_paths`)
/// atomically. Existing files are never overwritten: conflicts receive
/// numbered names (`Name (2).pdf`).
pub fn create_pdf_from_images(request: &CreatePdfRequest) -> Result<CreatePdfResult, PreviewError> {
    if request.image_paths.is_empty() {
        return Err(PreviewError::invalid_input(
            "Select at least one image to create a PDF.",
        ));
    }
    if request.image_paths.len() > MAX_PDF_PAGES {
        return Err(PreviewError::invalid_input(format!(
            "A PDF can contain at most {MAX_PDF_PAGES} images."
        )));
    }
    let page_size = request
        .page_size
        .as_deref()
        .unwrap_or("fit")
        .to_ascii_lowercase();
    if !matches!(page_size.as_str(), "fit" | "a4" | "letter") {
        return Err(PreviewError::invalid_input(
            "Page size must be fit, a4 or letter.",
        ));
    }
    let output_dir = Path::new(&request.output_dir);
    if output_dir.as_os_str().is_empty() {
        return Err(PreviewError::invalid_input("An output folder is required."));
    }
    fs::create_dir_all(output_dir)?;
    let mut total_input = 0u64;
    let mut images = Vec::with_capacity(request.image_paths.len());
    for path in &request.image_paths {
        let input = Path::new(path);
        let meta = validate_image_file(input)?;
        total_input = total_input.saturating_add(meta.len());
        if total_input > MAX_PDF_TOTAL_BYTES {
            return Err(PreviewError::new(
                "TOO_LARGE",
                "The selected images are too large for PDF export.",
            ));
        }
        images.push(load_pdf_image(input)?);
    }

    let count = images.len();
    let base_name = if let Some(name) = request.name.as_deref() {
        let cleaned = pdf_safe_name(name);
        cleaned
            .strip_suffix(".pdf")
            .map(str::to_string)
            .unwrap_or(cleaned)
    } else if count == 1 {
        Path::new(&request.image_paths[0])
            .file_stem()
            .map(|value| pdf_safe_name(&value.to_string_lossy()))
            .unwrap_or_else(|| "Image".to_string())
    } else {
        "Images".to_string()
    };
    let target = unique_pdf_path(output_dir, &base_name);

    let mut pdf: Vec<u8> = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let mut offsets = vec![0usize; 3 + count * 3 + 1];
    let mut start_object = |pdf: &mut Vec<u8>, number: usize| {
        offsets[number] = pdf.len();
        pdf.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
    };

    start_object(&mut pdf, 1);
    pdf.extend_from_slice(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    start_object(&mut pdf, 2);
    let kids: Vec<String> = (0..count)
        .map(|index| format!("{} 0 R", 3 + index * 3))
        .collect();
    pdf.extend_from_slice(
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>\nendobj\n",
            kids.join(" "),
            count
        )
        .as_bytes(),
    );

    for (index, image) in images.iter().enumerate() {
        let page_obj = 3 + index * 3;
        let content_obj = 4 + index * 3;
        let image_obj = 5 + index * 3;
        let (page_w, page_h, draw_w, draw_h, margin) = page_rect(&page_size, image);
        let x = (page_w - draw_w) / 2.0;
        let y = (page_h - draw_h) / 2.0;
        let _ = margin;
        let content = format!(
            "q {} 0 0 {} {} {} cm /Im{} Do Q\n",
            pdf_number(draw_w),
            pdf_number(draw_h),
            pdf_number(x),
            pdf_number(y),
            index
        );
        start_object(&mut pdf, page_obj);
        pdf.extend_from_slice(
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /XObject << /Im{} {} 0 R >> >> /Contents {} 0 R >>\nendobj\n",
                pdf_number(page_w),
                pdf_number(page_h),
                index,
                image_obj,
                content_obj
            )
            .as_bytes(),
        );
        start_object(&mut pdf, content_obj);
        pdf.extend_from_slice(format!("<< /Length {} >>\nstream\n", content.len()).as_bytes());
        pdf.extend_from_slice(content.as_bytes());
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        start_object(&mut pdf, image_obj);
        pdf.extend_from_slice(
            format!(
                "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                image.width,
                image.height,
                image.jpeg.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&image.jpeg);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
    }

    let xref_offset = pdf.len();
    let object_count = 3 + count * 3;
    pdf.extend_from_slice(format!("xref\n0 {}\n", object_count + 1).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for (number, offset) in offsets.iter().enumerate().skip(1) {
        let _ = number;
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            object_count + 1
        )
        .as_bytes(),
    );

    write_atomic(&target, &pdf)?;
    Ok(CreatePdfResult {
        path: target.to_string_lossy().to_string(),
        pages: count,
        bytes_written: pdf.len() as u64,
        page_size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use std::io::Write;

    fn write_png(path: &Path, width: u32, height: u32, color: Rgba<u8>) {
        let mut bytes = Vec::new();
        RgbaImage::from_pixel(width, height, color)
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn convert_copy_and_replace_with_exact_undo() {
        let dir = tempfile::tempdir().unwrap();
        let undo_dir = dir.path().join("quick-undo");
        let source = dir.path().join("photo.png");
        write_png(&source, 16, 10, Rgba([20, 120, 220, 255]));
        let original = fs::read(&source).unwrap();

        let copy = convert_image_file(
            &ConvertImageRequest {
                input_path: source.to_string_lossy().to_string(),
                format: "jpeg".into(),
                quality: Some(80),
                mode: Some("copy".into()),
            },
            &undo_dir,
        )
        .unwrap();
        assert_eq!(copy.mode, "copy");
        assert!(copy.path.ends_with("photo - Converted.jpg"));
        assert_eq!(fs::read(&source).unwrap(), original);
        assert!(fs::metadata(&copy.path).unwrap().len() > 0);
        let second = convert_image_file(
            &ConvertImageRequest {
                input_path: source.to_string_lossy().to_string(),
                format: "jpeg".into(),
                quality: Some(80),
                mode: Some("copy".into()),
            },
            &undo_dir,
        )
        .unwrap();
        assert!(second.path.ends_with("photo - Converted (2).jpg"));

        let replaced = convert_image_file(
            &ConvertImageRequest {
                input_path: source.to_string_lossy().to_string(),
                format: "webp".into(),
                quality: None,
                mode: Some("replace".into()),
            },
            &undo_dir,
        )
        .unwrap();
        assert_eq!(replaced.mode, "replace");
        assert_eq!(replaced.path, source.to_string_lossy());
        assert_ne!(fs::read(&source).unwrap(), original);
        assert!(replaced.undo_id.is_some());
        let undone = undo_quick_action(&undo_dir, replaced.undo_id.as_deref().unwrap()).unwrap();
        assert_eq!(undone.bytes_written, original.len() as u64);
        assert_eq!(fs::read(&source).unwrap(), original);
    }

    #[test]
    fn create_pdf_pages_order_sizes_and_conflict_names() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("one.png");
        let second = dir.path().join("two.png");
        write_png(&first, 40, 20, Rgba([255, 0, 0, 255]));
        write_png(&second, 20, 40, Rgba([0, 0, 255, 128]));
        let result = create_pdf_from_images(&CreatePdfRequest {
            image_paths: vec![
                first.to_string_lossy().to_string(),
                second.to_string_lossy().to_string(),
            ],
            output_dir: dir.path().to_string_lossy().to_string(),
            name: Some("Photos".into()),
            page_size: Some("a4".into()),
        })
        .unwrap();
        assert_eq!(result.pages, 2);
        assert!(result.path.ends_with("Photos.pdf"));
        let bytes = fs::read(&result.path).unwrap();
        let text = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]);
        assert_eq!(&bytes[..8], b"%PDF-1.4");
        assert!(String::from_utf8_lossy(&bytes).contains("/Count 2"));
        assert!(String::from_utf8_lossy(&bytes).contains("/MediaBox [0 0 595 842]"));
        assert!(String::from_utf8_lossy(&bytes).ends_with("%%EOF\n"));
        assert!(!text.is_empty());
        let second_run = create_pdf_from_images(&CreatePdfRequest {
            image_paths: vec![first.to_string_lossy().to_string()],
            output_dir: dir.path().to_string_lossy().to_string(),
            name: Some("Photos".into()),
            page_size: Some("fit".into()),
        })
        .unwrap();
        assert!(second_run.path.ends_with("Photos (2).pdf"));
        assert_eq!(second_run.pages, 1);
        let fit_bytes = fs::read(&second_run.path).unwrap();
        assert!(String::from_utf8_lossy(&fit_bytes).contains("/MediaBox [0 0 40 20]"));
    }

    #[test]
    fn rejects_bad_inputs_and_unsupported_formats() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        let mut f = fs::File::create(&file).unwrap();
        writeln!(f, "not an image").unwrap();
        let error = convert_image_file(
            &ConvertImageRequest {
                input_path: file.to_string_lossy().to_string(),
                format: "png".into(),
                quality: None,
                mode: None,
            },
            &dir.path().join("undo"),
        )
        .unwrap_err();
        assert_eq!(error.code, "CORRUPT");
        let missing = create_pdf_from_images(&CreatePdfRequest {
            image_paths: vec![],
            output_dir: dir.path().to_string_lossy().to_string(),
            name: None,
            page_size: None,
        })
        .unwrap_err();
        assert_eq!(missing.code, "INVALID_INPUT");
        let bad_size = create_pdf_from_images(&CreatePdfRequest {
            image_paths: vec![file.to_string_lossy().to_string()],
            output_dir: dir.path().to_string_lossy().to_string(),
            name: None,
            page_size: Some("poster".into()),
        })
        .unwrap_err();
        assert_eq!(bad_size.code, "INVALID_INPUT");
    }
}
