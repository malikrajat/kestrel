//! Minimal TIFF/EXIF (and JPEG APP1 bridge) subset parser.
//!
//! Extracts date taken, camera make/model, orientation and GPS coordinates.
//! Only local metadata is read; nothing is transmitted or stored externally.

use crate::ExtractedMetadata;
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone)]
struct ExifValue {
    ascii: Option<String>,
    ints: Vec<u32>,
    rationals: Vec<(u32, u32)>,
}

fn type_size(kind: u16) -> usize {
    match kind {
        1 | 2 | 6 | 7 => 1,
        3 | 8 => 2,
        4 | 9 | 11 => 4,
        5 | 10 | 12 => 8,
        _ => 1,
    }
}

fn read_u16(data: &[u8], offset: usize, little: bool) -> Option<u16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(if little {
        u16::from_le_bytes([bytes[0], bytes[1]])
    } else {
        u16::from_be_bytes([bytes[0], bytes[1]])
    })
}

fn read_u32(data: &[u8], offset: usize, little: bool) -> Option<u32> {
    let bytes = data.get(offset..offset + 4)?;
    Some(if little {
        u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
    } else {
        u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
    })
}

fn parse_ifd(data: &[u8], offset: usize, little: bool, depth: usize) -> HashMap<u16, ExifValue> {
    let mut map = HashMap::new();
    if depth > 3 || offset + 2 > data.len() {
        return map;
    }
    let Some(count) = read_u16(data, offset, little) else {
        return map;
    };
    let count = count as usize;
    for index in 0..count.min(512) {
        let entry = offset + 2 + index * 12;
        if entry + 12 > data.len() {
            break;
        }
        let tag = read_u16(data, entry, little).unwrap_or(0);
        let kind = read_u16(data, entry + 2, little).unwrap_or(0);
        let value_count = read_u32(data, entry + 4, little).unwrap_or(0) as usize;
        let size = type_size(kind).saturating_mul(value_count);
        let value_offset = if size <= 4 {
            entry + 8
        } else {
            read_u32(data, entry + 8, little).unwrap_or(0) as usize
        };
        if size == 0 || value_offset.saturating_add(size) > data.len() {
            continue;
        }
        let raw = &data[value_offset..value_offset + size];
        let mut value = ExifValue {
            ascii: None,
            ints: Vec::new(),
            rationals: Vec::new(),
        };
        if kind == 2 {
            let text = String::from_utf8_lossy(raw)
                .trim_matches('\0')
                .trim()
                .to_string();
            if !text.is_empty() {
                value.ascii = Some(text);
            }
        } else if kind == 3 {
            for chunk in raw.as_chunks::<2>().0 {
                value.ints.push(if little {
                    u16::from_le_bytes(*chunk) as u32
                } else {
                    u16::from_be_bytes(*chunk) as u32
                });
            }
        } else if kind == 4 {
            for chunk in raw.as_chunks::<4>().0 {
                value.ints.push(if little {
                    u32::from_le_bytes(*chunk)
                } else {
                    u32::from_be_bytes(*chunk)
                });
            }
        } else if kind == 5 {
            for chunk in raw.as_chunks::<8>().0 {
                let num_bytes: [u8; 4] = [chunk[0], chunk[1], chunk[2], chunk[3]];
                let den_bytes: [u8; 4] = [chunk[4], chunk[5], chunk[6], chunk[7]];
                let (num, den) = if little {
                    (u32::from_le_bytes(num_bytes), u32::from_le_bytes(den_bytes))
                } else {
                    (u32::from_be_bytes(num_bytes), u32::from_be_bytes(den_bytes))
                };
                value.rationals.push((num, den));
            }
        }
        map.insert(tag, value);
    }
    map
}

fn ascii(map: &HashMap<u16, ExifValue>, tag: u16) -> Option<String> {
    map.get(&tag).and_then(|v| v.ascii.clone())
}

fn first_int(map: &HashMap<u16, ExifValue>, tag: u16) -> Option<u32> {
    map.get(&tag).and_then(|v| v.ints.first().copied())
}

fn to_degrees(value: &ExifValue, reference: Option<&str>) -> Option<f64> {
    if value.rationals.len() < 3 {
        return None;
    }
    let mut parts = [0f64; 3];
    for (index, (num, den)) in value.rationals.iter().take(3).enumerate() {
        if *den == 0 {
            return None;
        }
        parts[index] = *num as f64 / *den as f64;
    }
    let mut degrees = parts[0] + parts[1] / 60.0 + parts[2] / 3600.0;
    if let Some(reference) = reference {
        if reference.eq_ignore_ascii_case("S") || reference.eq_ignore_ascii_case("W") {
            degrees = -degrees;
        }
    }
    Some(degrees)
}

/// Parses a TIFF/EXIF block (starting with `II*\0` or `MM\0*`).
pub fn parse_exif_tiff(data: &[u8]) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata::default();
    if data.len() < 8 {
        return meta;
    }
    let little = match &data[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return meta,
    };
    if read_u16(data, 2, little) != Some(42) {
        return meta;
    }
    let Some(ifd0_offset) = read_u32(data, 4, little).map(|v| v as usize) else {
        return meta;
    };
    let ifd0 = parse_ifd(data, ifd0_offset, little, 0);
    let make = ascii(&ifd0, 0x010f);
    let model = ascii(&ifd0, 0x0110);
    let camera = match (make, model) {
        (Some(make), Some(model)) => {
            if model.to_lowercase().starts_with(&make.to_lowercase()) {
                Some(model)
            } else {
                Some(format!("{make} {model}"))
            }
        }
        (Some(make), None) => Some(make),
        (None, Some(model)) => Some(model),
        _ => None,
    };
    if camera.is_some() {
        meta.camera = camera;
    }
    if let Some(orientation) = first_int(&ifd0, 0x0112) {
        meta.orientation = Some(orientation);
    }
    let mut date = ascii(&ifd0, 0x0132);

    if let Some(exif_offset) = first_int(&ifd0, 0x8769) {
        let exif_ifd = parse_ifd(data, exif_offset as usize, little, 1);
        if let Some(taken) = ascii(&exif_ifd, 0x9003)
            .or_else(|| ascii(&exif_ifd, 0x9004))
            .or_else(|| ascii(&exif_ifd, 0x9010))
        {
            date = Some(taken);
        }
        if meta.orientation.is_none() {
            meta.orientation = first_int(&exif_ifd, 0x0112);
        }
    }
    if let Some(date) = date {
        if !date.is_empty() {
            meta.date_taken = Some(date);
        }
    }
    if let Some(gps_offset) = first_int(&ifd0, 0x8825) {
        let gps = parse_ifd(data, gps_offset as usize, little, 1);
        let lat_ref = ascii(&gps, 0x0001);
        let lon_ref = ascii(&gps, 0x0003);
        let lat = gps
            .get(&0x0002)
            .and_then(|v| to_degrees(v, lat_ref.as_deref()));
        let lon = gps
            .get(&0x0004)
            .and_then(|v| to_degrees(v, lon_ref.as_deref()));
        if let (Some(lat), Some(lon)) = (lat, lon) {
            meta.gps = Some(format!("{lat:.6}, {lon:.6}"));
        }
    }
    meta
}

/// Extracts EXIF metadata from a JPEG file (bounded prefix + APP1 scan).
pub fn extract_jpeg_exif(path: &Path) -> ExtractedMetadata {
    // Read at most the 1 MiB inspection prefix; never load a whole large JPEG.
    let Ok(bytes) = crate::read_file_limited(path, 1024 * 1024) else {
        return ExtractedMetadata::default();
    };
    let data = &bytes[..];
    if data.len() < 4 || data[0] != 0xff || data[1] != 0xd8 {
        return ExtractedMetadata::default();
    }
    let mut offset = 2usize;
    while offset + 4 <= data.len() {
        if data[offset] != 0xff {
            break;
        }
        let marker = data[offset + 1];
        if marker == 0xda || marker == 0xd9 {
            break;
        }
        let length = u16::from_be_bytes([data[offset + 2], data[offset + 3]]) as usize;
        let payload_start = offset + 4;
        let payload_end = payload_start
            .saturating_add(length.saturating_sub(2))
            .min(data.len());
        if marker == 0xe1
            && payload_end > payload_start + 6
            && &data[payload_start..payload_start + 6] == b"Exif\0\0"
        {
            return parse_exif_tiff(&data[payload_start + 6..payload_end]);
        }
        offset = payload_start.saturating_add(length.saturating_sub(2));
    }
    ExtractedMetadata::default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_u16(out: &mut Vec<u8>, value: u16, little: bool) {
        out.extend_from_slice(&if little {
            value.to_le_bytes()
        } else {
            value.to_be_bytes()
        });
    }

    fn push_u32(out: &mut Vec<u8>, value: u32, little: bool) {
        out.extend_from_slice(&if little {
            value.to_le_bytes()
        } else {
            value.to_be_bytes()
        });
    }

    fn build_ascii_entry(out: &mut Vec<u8>, tag: u16, text: &str, little: bool) {
        let bytes = text.as_bytes();
        let count = (bytes.len() + 1) as u32;
        push_u16(out, tag, little);
        push_u16(out, 2, little);
        push_u32(out, count, little);
        if bytes.len() < 4 {
            let mut inline = [0u8; 4];
            inline[..bytes.len()].copy_from_slice(bytes);
            out.extend_from_slice(&inline);
        } else {
            // Caller fixes offset later; tests use strings <= 3 bytes only.
            out.extend_from_slice(&[0; 4]);
        }
    }

    #[test]
    fn parses_little_endian_exif_subset() {
        let mut data = Vec::new();
        data.extend_from_slice(b"II");
        push_u16(&mut data, 42, true);
        push_u32(&mut data, 8, true); // IFD0 offset
        let entries: Vec<(u16, u16, u32, [u8; 4])> = vec![
            // Make "AC" inline
            (0x010f, 2, 3, [b'A', b'C', 0, 0]),
            // Model "M1"
            (0x0110, 2, 3, [b'M', b'1', 0, 0]),
            // Orientation short = 6
            (0x0112, 3, 1, [6, 0, 0, 0]),
            // Exif IFD pointer -> offset 8 + 2 + 4*12 + 4 = 62
            (0x8769, 4, 1, 0u32.to_le_bytes()),
        ];
        push_u16(&mut data, entries.len() as u16, true);
        for (tag, kind, count, raw) in &entries {
            push_u16(&mut data, *tag, true);
            push_u16(&mut data, *kind, true);
            push_u32(&mut data, *count, true);
            if *tag == 0x8769 {
                push_u32(&mut data, 62, true);
            } else {
                data.extend_from_slice(raw);
            }
        }
        push_u32(&mut data, 0, true); // next IFD
        assert_eq!(data.len(), 62);
        // Exif sub-IFD with DateTimeOriginal ascii stored out-of-line at offset 62 + 2 + 12 + 4 = 80.
        let date = b"2026:01:02 03:04:05\0";
        let date_offset = 80u32;
        push_u16(&mut data, 1, true);
        push_u16(&mut data, 0x9003, true);
        push_u16(&mut data, 2, true);
        push_u32(&mut data, date.len() as u32, true);
        push_u32(&mut data, date_offset, true);
        push_u32(&mut data, 0, true);
        assert_eq!(data.len(), 80);
        data.extend_from_slice(date);
        let meta = parse_exif_tiff(&data);
        assert_eq!(meta.camera.as_deref(), Some("AC M1"));
        assert_eq!(meta.orientation, Some(6));
        assert_eq!(meta.date_taken.as_deref(), Some("2026:01:02 03:04:05"));
        let _ = build_ascii_entry;
    }
}
