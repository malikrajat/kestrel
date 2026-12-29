//! PDF and MP4/MOV header metadata parsers (bounded, no external crates).

use crate::{read_file_limited, ExtractedMetadata};
use std::path::Path;

/// Parses a PDF buffer for page count and Info-dictionary title/author.
pub fn parse_pdf(bytes: &[u8]) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata::default();
    if !bytes.starts_with(b"%PDF-") {
        return meta;
    }
    meta.mime = Some("application/pdf".to_string());
    meta.kind_label = Some("PDF Document".to_string());
    let text = String::from_utf8_lossy(bytes);
    let page_markers = count_pdf_pages(&text);
    meta.page_count = (page_markers > 0).then_some(page_markers);
    if let Some(title) = pdf_info_string(&text, "Title") {
        meta.title = Some(title);
    }
    if let Some(author) = pdf_info_string(&text, "Author") {
        meta.author = Some(author);
    }
    if let Some(subject) = pdf_info_string(&text, "Subject") {
        meta.push_detail("Subject", subject);
    }
    for key in ["Producer", "Creator"] {
        if let Some(value) = pdf_info_string(&text, key) {
            meta.push_detail(key, value);
        }
    }
    meta
}

pub fn extract_pdf(path: &Path) -> ExtractedMetadata {
    let bytes = read_file_limited(path, 4 * 1024 * 1024).unwrap_or_default();
    parse_pdf(&bytes)
}

fn count_pdf_pages(text: &str) -> u32 {
    let mut count = 0u32;
    let bytes = text.as_bytes();
    let mut index = 0usize;
    while let Some(found) = text[index..].find("/Type") {
        let start = index + found + 5;
        let rest = &text[start..];
        let trimmed = rest.trim_start();
        if let Some(after) = trimmed.strip_prefix("/Page") {
            let next = after.as_bytes().first().copied().unwrap_or(b' ');
            // Exclude "/Pages".
            if !next.is_ascii_alphabetic() {
                count += 1;
            }
        }
        index = start.min(bytes.len());
    }
    if count == 0 {
        // Fall back to the page tree /Count entry.
        if let Some(pos) = text.find("/Count") {
            let rest = text[pos + 6..].trim_start();
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(value) = digits.parse::<u32>() {
                return value;
            }
        }
    }
    count
}

fn pdf_info_string(text: &str, key: &str) -> Option<String> {
    let pattern = format!("/{key}");
    let start = text.find(&pattern)? + pattern.len();
    let rest = text[start..].trim_start();
    if let Some(hex) = rest.strip_prefix('<') {
        let end = hex.find('>')?;
        let hex_digits: String = hex[..end]
            .chars()
            .filter(|c| c.is_ascii_hexdigit())
            .collect();
        let bytes = decode_hex_string(&hex_digits);
        if bytes.starts_with(&[0xfe, 0xff]) {
            let words: Vec<u16> = bytes[2..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_be_bytes(*c))
                .collect();
            let value = String::from_utf16_lossy(&words);
            return (!value.trim().is_empty()).then_some(value.trim().to_string());
        }
        let value = String::from_utf8_lossy(&bytes).trim().to_string();
        return (!value.is_empty()).then_some(value);
    }
    let literal = rest.strip_prefix('(')?;
    let mut output = String::new();
    let mut depth = 1usize;
    let mut chars = literal.chars();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => {
                if let Some(next) = chars.next() {
                    match next {
                        'n' => output.push('\n'),
                        'r' => output.push('\r'),
                        't' => output.push('\t'),
                        '(' | ')' | '\\' => output.push(next),
                        '0'..='7' => {
                            let mut octal = String::from(next);
                            for _ in 0..2 {
                                if let Some(peek) = chars.clone().next() {
                                    if ('0'..='7').contains(&peek) {
                                        octal.push(peek);
                                        let _ = chars.next();
                                    } else {
                                        break;
                                    }
                                }
                            }
                            if let Ok(value) = u8::from_str_radix(&octal, 8) {
                                output.push(value as char);
                            }
                        }
                        other => output.push(other),
                    }
                }
            }
            '(' => {
                depth += 1;
                output.push(ch);
            }
            ')' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
                output.push(ch);
            }
            other => output.push(other),
        }
    }
    let value = output.trim().to_string();
    (!value.is_empty()).then_some(value)
}

fn decode_hex_string(hex: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let mut chars = hex.chars();
    while let (Some(a), Some(b)) = (chars.next(), chars.next()) {
        let pair = format!("{a}{b}");
        if let Ok(byte) = u8::from_str_radix(&pair, 16) {
            out.push(byte);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// MP4 / QuickTime
// ---------------------------------------------------------------------------

/// Parses an MP4/MOV buffer for mvhd duration, tkhd resolution and stsd codec.
pub fn parse_mp4(bytes: &[u8]) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata::default();
    let Some(ftyp) = find_box(bytes, b"ftyp") else {
        return meta;
    };
    let quicktime = ftyp.len() >= 4 && &ftyp[..4] == b"qt  ";
    meta.mime = Some(if quicktime {
        "video/quicktime".to_string()
    } else {
        "video/mp4".to_string()
    });
    meta.kind_label = Some(if quicktime {
        "QuickTime Video".to_string()
    } else {
        "MP4 Video".to_string()
    });
    let mut duration_ms = None;
    let mut width = None;
    let mut height = None;
    let mut codec = None;
    walk_boxes(
        bytes,
        0,
        bytes.len(),
        0,
        &mut |kind, payload_start, payload_end| {
            let payload = &bytes[payload_start..payload_end];
            match kind {
                b"mvhd" => {
                    if let Some((timescale, duration)) = parse_mvhd(payload) {
                        if timescale > 0 {
                            duration_ms = Some(duration.saturating_mul(1000) / timescale as u64);
                        }
                    }
                }
                b"tkhd" => {
                    if let Some((w, h)) = parse_tkhd(payload) {
                        if w > 0 && h > 0 {
                            width = Some(w);
                            height = Some(h);
                        }
                    }
                }
                b"stsd" if codec.is_none() => codec = parse_stsd(payload),
                _ => {}
            }
            true
        },
    );
    meta.duration_ms = duration_ms;
    meta.width = width;
    meta.height = height;
    if let (Some(w), Some(h)) = (width, height) {
        meta.dimensions = Some(format!("{w} × {h}"));
    }
    if let Some(codec) = codec {
        meta.codec = Some(codec);
    }
    meta
}

pub fn extract_video(path: &Path, mime: &str, header: &[u8]) -> ExtractedMetadata {
    if mime == "video/mp4"
        || mime == "video/quicktime"
        || (header.len() >= 12 && &header[4..8] == b"ftyp")
    {
        let bytes = read_file_limited(path, 8 * 1024 * 1024).unwrap_or_default();
        return parse_mp4(&bytes);
    }
    ExtractedMetadata::default()
}

fn find_box<'a>(bytes: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    let mut offset = 0usize;
    while offset + 8 <= bytes.len() {
        let size = u32::from_be_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        if size < 8 || offset + size > bytes.len() {
            break;
        }
        if &bytes[offset + 4..offset + 8] == kind {
            return Some(&bytes[offset + 8..offset + size]);
        }
        offset += size;
    }
    None
}

const CONTAINER_BOXES: [&[u8; 4]; 8] = [
    b"moov", b"trak", b"mdia", b"minf", b"stbl", b"udta", b"meta", b"mvex",
];

fn walk_boxes(
    bytes: &[u8],
    start: usize,
    end: usize,
    depth: usize,
    visit: &mut dyn FnMut(&[u8; 4], usize, usize) -> bool,
) {
    if depth > 12 {
        return;
    }
    let mut offset = start;
    while offset + 8 <= end {
        let size32 = u32::from_be_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]);
        let kind_slice = &bytes[offset + 4..offset + 8];
        let mut header_len = 8usize;
        let size = if size32 == 1 {
            if offset + 16 > end {
                break;
            }
            header_len = 16;
            u64::from_be_bytes([
                bytes[offset + 8],
                bytes[offset + 9],
                bytes[offset + 10],
                bytes[offset + 11],
                bytes[offset + 12],
                bytes[offset + 13],
                bytes[offset + 14],
                bytes[offset + 15],
            ]) as usize
        } else if size32 == 0 {
            end.saturating_sub(offset)
        } else {
            size32 as usize
        };
        if size < header_len || offset.saturating_add(size) > end {
            break;
        }
        let payload_start = offset + header_len;
        let payload_end = offset + size;
        let kind: [u8; 4] = [kind_slice[0], kind_slice[1], kind_slice[2], kind_slice[3]];
        let descend = visit(&kind, payload_start, payload_end);
        if descend && CONTAINER_BOXES.contains(&&kind) {
            let child_start = if &kind == b"meta" && payload_start + 4 <= payload_end {
                // ISO meta is a FullBox; QuickTime sometimes omits the 4-byte version.
                let candidate = &bytes[payload_start..payload_end];
                if candidate.len() >= 8 && &candidate[4..8] == b"hdlr" {
                    payload_start
                } else {
                    payload_start + 4
                }
            } else {
                payload_start
            };
            walk_boxes(bytes, child_start, payload_end, depth + 1, visit);
        }
        offset = payload_end;
    }
}

fn parse_mvhd(payload: &[u8]) -> Option<(u32, u64)> {
    if payload.len() < 20 {
        return None;
    }
    let version = payload[0];
    if version == 1 {
        if payload.len() < 32 {
            return None;
        }
        let timescale = u32::from_be_bytes([payload[20], payload[21], payload[22], payload[23]]);
        let mut duration_bytes = [0u8; 8];
        duration_bytes.copy_from_slice(&payload[24..32]);
        Some((timescale, u64::from_be_bytes(duration_bytes)))
    } else {
        let timescale = u32::from_be_bytes([payload[12], payload[13], payload[14], payload[15]]);
        let duration = u32::from_be_bytes([payload[16], payload[17], payload[18], payload[19]]);
        Some((timescale, duration as u64))
    }
}

fn parse_tkhd(payload: &[u8]) -> Option<(u32, u32)> {
    if payload.len() < 8 {
        return None;
    }
    let version = payload[0];
    let offset = if version == 1 { 88 } else { 76 };
    if payload.len() < offset + 8 {
        return None;
    }
    let width_fixed = u32::from_be_bytes([
        payload[offset],
        payload[offset + 1],
        payload[offset + 2],
        payload[offset + 3],
    ]);
    let height_fixed = u32::from_be_bytes([
        payload[offset + 4],
        payload[offset + 5],
        payload[offset + 6],
        payload[offset + 7],
    ]);
    Some((width_fixed >> 16, height_fixed >> 16))
}

fn parse_stsd(payload: &[u8]) -> Option<String> {
    if payload.len() < 16 {
        return None;
    }
    // version/flags (4) + entry count (4) + entry size (4) + format (4)
    let format = &payload[12..16];
    let fourcc = String::from_utf8_lossy(format).to_string();
    let label = match &format[..4] {
        b"avc1" | b"avc3" => "H.264 (avc1)",
        b"hvc1" | b"hev1" => "HEVC",
        b"mp4v" => "MPEG-4 Visual",
        b"vp09" => "VP9",
        b"av01" => "AV1",
        b"mp4a" => "AAC",
        _ => return Some(fourcc),
    };
    Some(label.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdf_hex_title_and_escaped_author() {
        let pdf = b"%PDF-1.7\n<< /Type /Catalog >>\n<< /Type /Pages /Count 3 >>\n<< /Title <48656c6c6f> /Author (Rajat \\(Malik\\)) >>\n%%EOF";
        let meta = parse_pdf(pdf);
        assert_eq!(meta.title.as_deref(), Some("Hello"));
        assert_eq!(meta.author.as_deref(), Some("Rajat (Malik)"));
        assert_eq!(meta.page_count, Some(3));
    }
}
