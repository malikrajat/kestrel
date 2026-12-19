//! Quick Actions v1 (item 7.07): lossless-format-aware image rotation with EXIF
//! orientation normalization, atomic replace/save-a-copy and lossless undo from
//! an app-cache backup.

use crate::error::PreviewError;
use crate::types::{RotateDirection, RotateImageResult, RotateMode, RotateUndoResult};
use image::{DynamicImage, ImageFormat, ImageReader};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ROTATE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_ROTATE_PIXELS: u64 = 200_000_000;
const MAX_UNDO_ENTRIES: usize = 30;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn format_name(format: ImageFormat) -> Option<&'static str> {
    match format {
        ImageFormat::Png => Some("png"),
        ImageFormat::Jpeg => Some("jpeg"),
        ImageFormat::WebP => Some("webp"),
        ImageFormat::Bmp => Some("bmp"),
        ImageFormat::Tiff => Some("tiff"),
        _ => None,
    }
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

fn encode_for_format(image: &DynamicImage, format: ImageFormat) -> Result<Vec<u8>, PreviewError> {
    let mut out = Vec::new();
    match format {
        ImageFormat::Png | ImageFormat::Bmp | ImageFormat::Tiff => {
            image
                .write_to(&mut Cursor::new(&mut out), format)
                .map_err(|error| {
                    PreviewError::internal("The rotated image could not be encoded.")
                        .with_detail(error.to_string())
                })?;
        }
        ImageFormat::Jpeg => {
            let rgb = DynamicImage::ImageRgb8(image.to_rgb8());
            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90);
            encoder.encode_image(&rgb).map_err(|error| {
                PreviewError::internal("The rotated JPEG could not be encoded.")
                    .with_detail(error.to_string())
            })?;
        }
        ImageFormat::WebP => {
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
                    PreviewError::internal("The rotated WebP could not be encoded.")
                        .with_detail(error.to_string())
                })?;
        }
        _ => {
            return Err(PreviewError::unsupported(
                "Only PNG, JPEG, WebP, BMP and TIFF images can be rotated.",
            ));
        }
    }
    Ok(out)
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
    let temp = temp_sibling(target, "rotate");
    fs::write(&temp, bytes).map_err(|error| {
        let _ = fs::remove_file(&temp);
        PreviewError::from(error).with_detail(format!("writing {}", temp.display()))
    })?;
    if let Err(error) = fs::rename(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(
            PreviewError::from(error).with_detail(format!("replacing {}", target.display()))
        );
    }
    Ok(())
}

fn unique_copy_path(original: &Path) -> PathBuf {
    let parent = original.parent().unwrap_or_else(|| Path::new("."));
    let stem = original
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "image".to_string());
    let extension = original
        .extension()
        .map(|value| value.to_string_lossy().to_string());
    let make = |suffix: &str| -> PathBuf {
        let file_name = match &extension {
            Some(ext) if !ext.is_empty() => format!("{stem} - Rotated{suffix}.{ext}"),
            _ => format!("{stem} - Rotated{suffix}"),
        };
        parent.join(file_name)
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

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UndoRecord {
    id: String,
    path: String,
    format: String,
    width: u32,
    height: u32,
    created_ms: i64,
}

fn cleanup_old_undo(undo_dir: &Path) {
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
    if records.len() <= MAX_UNDO_ENTRIES {
        return;
    }
    records.sort_by_key(|(_, modified)| *modified);
    let remove_count = records.len() - MAX_UNDO_ENTRIES;
    for (bin_path, _) in records.into_iter().take(remove_count) {
        let _ = fs::remove_file(&bin_path);
        let _ = fs::remove_file(bin_path.with_extension("json"));
    }
}

fn store_undo_backup(
    undo_dir: &Path,
    original_path: &Path,
    original_bytes: &[u8],
    format: &str,
    width: u32,
    height: u32,
) -> Result<String, PreviewError> {
    fs::create_dir_all(undo_dir)?;
    let id = uuid::Uuid::new_v4().to_string();
    let record = UndoRecord {
        id: id.clone(),
        path: original_path.to_string_lossy().to_string(),
        format: format.to_string(),
        width,
        height,
        created_ms: now_ms(),
    };
    fs::write(undo_dir.join(format!("{id}.bin")), original_bytes)?;
    fs::write(
        undo_dir.join(format!("{id}.json")),
        serde_json::to_vec(&record).map_err(|error| {
            PreviewError::internal("Could not save undo metadata.").with_detail(error.to_string())
        })?,
    )?;
    cleanup_old_undo(undo_dir);
    Ok(id)
}

pub fn rotate_image_file(
    path: &Path,
    direction: RotateDirection,
    mode: RotateMode,
    undo_dir: &Path,
) -> Result<RotateImageResult, PreviewError> {
    let meta = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            PreviewError::not_found("The image could not be found.")
        } else {
            PreviewError::from(error)
        }
    })?;
    if meta.file_type().is_symlink() {
        return Err(PreviewError::unsupported(
            "Rotating symbolic links is not supported.",
        ));
    }
    if !meta.is_file() {
        return Err(PreviewError::unsupported(
            "Only image files can be rotated.",
        ));
    }
    if meta.len() > MAX_ROTATE_BYTES {
        return Err(PreviewError::new(
            "TOO_LARGE",
            "This image is too large to rotate safely.",
        ));
    }
    let ext = path
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "tif" | "tiff"
    ) {
        return Err(PreviewError::unsupported(
            "Only PNG, JPEG, WebP, BMP and TIFF images can be rotated.",
        ));
    }
    let original_bytes = fs::read(path)?;
    let guessed = image::guess_format(&original_bytes).map_err(|error| {
        PreviewError::corrupt("The image appears to be damaged.").with_detail(error.to_string())
    })?;
    let Some(format_str) = format_name(guessed) else {
        return Err(PreviewError::unsupported(
            "Only PNG, JPEG, WebP, BMP and TIFF images can be rotated.",
        ));
    };
    let reader = ImageReader::new(Cursor::new(&original_bytes))
        .with_guessed_format()
        .map_err(|error| {
            PreviewError::corrupt("The image appears to be damaged.").with_detail(error.to_string())
        })?;
    let (source_width, source_height) = reader.into_dimensions().map_err(|error| {
        PreviewError::corrupt("The image appears to be damaged.").with_detail(error.to_string())
    })?;
    if u64::from(source_width) * u64::from(source_height) > MAX_ROTATE_PIXELS {
        return Err(PreviewError::new(
            "TOO_LARGE",
            "This image is too large to rotate safely.",
        ));
    }
    let decoded =
        image::load_from_memory_with_format(&original_bytes, guessed).map_err(|error| {
            PreviewError::corrupt("The image could not be decoded.").with_detail(error.to_string())
        })?;
    // Normalize EXIF orientation before rotating so metadata orientation is
    // applied exactly once (and not duplicated on repeated rotations).
    let orientation = if guessed == ImageFormat::Jpeg {
        kestrel_metadata::extract_file(path)
            .orientation
            .unwrap_or(1)
    } else {
        1
    };
    let oriented = apply_exif_orientation(decoded, orientation);
    let rotated = match direction {
        RotateDirection::Left => oriented.rotate270(),
        RotateDirection::Right => oriented.rotate90(),
    };
    // Keep dimensions reasonable; also shrink? No — preserve full resolution.
    let encoded = encode_for_format(&rotated, guessed)?;
    let width = rotated.width();
    let height = rotated.height();
    let bytes_written = encoded.len() as u64;
    let original_path = path.to_string_lossy().to_string();
    match mode {
        RotateMode::Overwrite => {
            let undo_id = store_undo_backup(
                undo_dir,
                path,
                &original_bytes,
                format_str,
                source_width,
                source_height,
            )?;
            if let Err(error) = write_atomic(path, &encoded) {
                let _ = fs::remove_file(undo_dir.join(format!("{undo_id}.bin")));
                let _ = fs::remove_file(undo_dir.join(format!("{undo_id}.json")));
                return Err(error);
            }
            Ok(RotateImageResult {
                path: original_path.clone(),
                original_path,
                undo_id: Some(undo_id),
                width,
                height,
                format: format_str.to_string(),
                bytes_written,
                mode,
                direction,
            })
        }
        RotateMode::Copy => {
            let destination = unique_copy_path(path);
            write_atomic(&destination, &encoded)?;
            Ok(RotateImageResult {
                path: destination.to_string_lossy().to_string(),
                original_path,
                undo_id: None,
                width,
                height,
                format: format_str.to_string(),
                bytes_written,
                mode,
                direction,
            })
        }
    }
}

pub fn undo_rotate(undo_dir: &Path, undo_id: &str) -> Result<RotateUndoResult, PreviewError> {
    if undo_id.is_empty()
        || undo_id.len() > 80
        || !undo_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
    {
        return Err(PreviewError::invalid_input("Invalid rotate undo id."));
    }
    let record_path = undo_dir.join(format!("{undo_id}.json"));
    let backup_path = undo_dir.join(format!("{undo_id}.bin"));
    let record: UndoRecord = serde_json::from_slice(
        &fs::read(&record_path)
            .map_err(|_| PreviewError::not_found("That rotation can no longer be undone."))?,
    )
    .map_err(|error| {
        PreviewError::corrupt("The rotate undo record is damaged.").with_detail(error.to_string())
    })?;
    let original = fs::read(&backup_path)
        .map_err(|_| PreviewError::not_found("The rotate undo backup is missing."))?;
    let target = Path::new(&record.path);
    let parent = target
        .parent()
        .ok_or_else(|| PreviewError::invalid_input("The original image path is not valid."))?;
    if !parent.exists() {
        return Err(PreviewError::not_found(
            "The original folder no longer exists; the rotation cannot be undone.",
        ));
    }
    write_atomic(target, &original)?;
    let _ = fs::remove_file(&backup_path);
    let _ = fs::remove_file(&record_path);
    Ok(RotateUndoResult {
        path: record.path,
        bytes_written: original.len() as u64,
    })
}
