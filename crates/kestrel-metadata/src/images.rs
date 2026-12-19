//! Image metadata: dimensions via the `image` crate header reader, SVG
//! dimension attributes and JPEG EXIF subset.

use crate::{exif, ExtractedMetadata};
use std::path::Path;

pub fn extract_image(path: &Path, mime: &str, header: &[u8]) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata {
        mime: Some(mime.to_string()),
        ..ExtractedMetadata::default()
    };
    if mime == "image/svg+xml" {
        if let Ok(text) = std::str::from_utf8(header) {
            if let (Some(width), Some(height)) = (svg_attr(text, "width"), svg_attr(text, "height"))
            {
                if let (Some(w), Some(h)) = (parse_svg_number(width), parse_svg_number(height)) {
                    meta.width = Some(w);
                    meta.height = Some(h);
                    meta.dimensions = Some(format!("{w} × {h}"));
                }
            }
        }
        return meta;
    }
    if let Ok(reader) = image::ImageReader::open(path) {
        if let Ok(reader) = reader.with_guessed_format() {
            if let Ok((width, height)) = reader.into_dimensions() {
                meta.width = Some(width);
                meta.height = Some(height);
                meta.dimensions = Some(format!("{width} × {height}"));
            }
        }
    }
    if mime == "image/jpeg" {
        let exif_meta = exif::extract_jpeg_exif(path);
        meta.date_taken = exif_meta.date_taken;
        meta.camera = exif_meta.camera;
        meta.orientation = exif_meta.orientation;
        meta.gps = exif_meta.gps;
    }
    meta
}

fn svg_attr<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let pattern = format!("{name}=\"");
    let start = text.find(&pattern)? + pattern.len();
    let rest = &text[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn parse_svg_number(value: &str) -> Option<u32> {
    let trimmed = value
        .trim()
        .trim_end_matches("px")
        .trim_end_matches("pt")
        .trim_end_matches('%');
    trimmed.parse::<f64>().ok().and_then(|number| {
        if number > 0.0 {
            Some(number.round() as u32)
        } else {
            None
        }
    })
}
