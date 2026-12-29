//! Audio metadata: ID3v2/ID3v1 tags, MP3 frame info, WAV chunks and FLAC
//! STREAMINFO/Vorbis comments (dependency-free, bounded parsing).

use crate::{
    decode_text_with_encoding, file_len, find_metadata_case_insensitive, read_file_limited,
    ExtractedMetadata, MAX_HEADER_READ,
};
use std::collections::HashMap;
use std::path::Path;

pub fn extract_audio(path: &Path, mime: &str, header: &[u8]) -> ExtractedMetadata {
    if mime == "audio/wav" || header.starts_with(b"RIFF") {
        let bytes = read_file_limited(path, MAX_HEADER_READ).unwrap_or_default();
        return parse_wav(&bytes);
    }
    if mime == "audio/flac" || header.starts_with(b"fLaC") {
        let bytes = read_file_limited(path, MAX_HEADER_READ).unwrap_or_default();
        let mut meta = parse_flac(&bytes);
        if let Some(total_ms) = meta.duration_ms {
            if total_ms > 0 {
                if let Some(len) = file_len(path) {
                    let bits_per_sec = len.saturating_mul(8) / total_ms.max(1);
                    meta.bitrate_kbps = Some(u32::try_from(bits_per_sec).unwrap_or(u32::MAX));
                }
            }
        }
        return meta;
    }
    if mime == "audio/mp4" {
        let bytes = read_file_limited(path, MAX_HEADER_READ).unwrap_or_default();
        let mut meta = crate::media::parse_mp4(&bytes);
        meta.kind_label = Some("M4A Audio".to_string());
        return meta;
    }
    if mime == "audio/mpeg"
        || header.starts_with(b"ID3")
        || (header.len() >= 2 && header[0] == 0xff)
    {
        let bytes = read_file_limited(path, MAX_HEADER_READ).unwrap_or_default();
        let mut meta = parse_mp3(&bytes, file_len(path).unwrap_or(bytes.len() as u64));
        if meta.title.is_none() && meta.artist.is_none() {
            // ID3v1 trailer (last 128 bytes) is only visible when the whole file fits in the read.
            if let Some(len) = file_len(path) {
                if len <= MAX_HEADER_READ {
                    apply_id3v1(&bytes, &mut meta);
                }
            }
        }
        return meta;
    }
    ExtractedMetadata::default()
}

fn synchsafe(bytes: &[u8]) -> usize {
    if bytes.len() < 4 {
        return 0;
    }
    ((bytes[0] as usize & 0x7f) << 21)
        | ((bytes[1] as usize & 0x7f) << 14)
        | ((bytes[2] as usize & 0x7f) << 7)
        | (bytes[3] as usize & 0x7f)
}

/// Parses ID3v2.2/2.3/2.4 text frames into a tag map keyed by canonical names
/// (`TITLE`, `ARTIST`, `ALBUM`, ...) as well as the raw frame id.
pub fn parse_id3v2(bytes: &[u8]) -> HashMap<String, String> {
    let mut tags = HashMap::new();
    if bytes.len() < 10 || &bytes[0..3] != b"ID3" {
        return tags;
    }
    let version = bytes[3];
    let flags = bytes[5];
    let tag_size = synchsafe(&bytes[6..10]);
    let mut offset = 10usize;
    if flags & 0x40 != 0 && version >= 4 {
        // Extended header: 4-byte synchsafe size including itself.
        if offset + 4 <= bytes.len() {
            offset += synchsafe(&bytes[offset..offset + 4]);
        }
    }
    let end = (10 + tag_size).min(bytes.len());
    if version == 2 {
        while offset + 6 <= end {
            let id = &bytes[offset..offset + 3];
            if id[0] == 0 {
                break;
            }
            let size = ((bytes[offset + 3] as usize) << 16)
                | ((bytes[offset + 4] as usize) << 8)
                | bytes[offset + 5] as usize;
            let data_start = offset + 6;
            let data_end = data_start.saturating_add(size).min(end);
            if data_end <= data_start {
                break;
            }
            let payload = &bytes[data_start..data_end];
            let data = if let Some(encoding) = payload.first() {
                decode_text_with_encoding(&payload[1..], *encoding)
            } else {
                String::new()
            };
            let canonical = match id {
                b"TT2" => Some("TITLE"),
                b"TP1" => Some("ARTIST"),
                b"TAL" => Some("ALBUM"),
                b"TYE" => Some("YEAR"),
                b"TCO" => Some("GENRE"),
                b"TRK" => Some("TRACK"),
                b"COM" => Some("COMMENT"),
                b"TP2" => Some("ALBUMARTIST"),
                _ => None,
            };
            if let Some(key) = canonical {
                insert_first(&mut tags, key, data);
            }
            offset = data_end;
        }
        return tags;
    }
    while offset + 10 <= end {
        let id = &bytes[offset..offset + 4];
        if id[0] == 0 {
            break;
        }
        let raw_size = if version >= 4 {
            synchsafe(&bytes[offset + 4..offset + 8])
        } else {
            u32::from_be_bytes([
                bytes[offset + 4],
                bytes[offset + 5],
                bytes[offset + 6],
                bytes[offset + 7],
            ]) as usize
        };
        let data_start = offset + 10;
        let data_end = data_start.saturating_add(raw_size).min(end);
        if data_end <= data_start {
            break;
        }
        let id_str = std::str::from_utf8(id).unwrap_or("");
        if id_str.starts_with('T') {
            let payload = &bytes[data_start..data_end];
            if let Some(encoding) = payload.first() {
                let data = decode_text_with_encoding(&payload[1..], *encoding);
                let canonical = match id_str {
                    "TIT2" => Some("TITLE"),
                    "TPE1" => Some("ARTIST"),
                    "TPE2" => Some("ALBUMARTIST"),
                    "TALB" => Some("ALBUM"),
                    "TDRC" | "TYER" => Some("YEAR"),
                    "TCON" => Some("GENRE"),
                    "TRCK" => Some("TRACK"),
                    "TCOM" => Some("COMPOSER"),
                    _ => None,
                };
                if let Some(key) = canonical {
                    insert_first(&mut tags, key, data);
                }
            }
        } else if id_str == "COMM" && data_end > data_start + 4 {
            let payload = &bytes[data_start..data_end];
            let encoding = payload[0];
            let mut cursor = 4usize;
            // Skip language + short description (terminated by 0 or 0,0).
            if encoding == 0 || encoding == 3 {
                if let Some(pos) = payload[cursor..].iter().position(|b| *b == 0) {
                    cursor += pos + 1;
                }
            } else {
                let mut idx = cursor;
                let mut found = None;
                while idx + 1 < payload.len() {
                    if payload[idx] == 0 && payload[idx + 1] == 0 {
                        found = Some(idx + 2);
                        break;
                    }
                    idx += 2;
                }
                if let Some(pos) = found {
                    cursor = pos;
                }
            }
            if cursor < payload.len() {
                let data = decode_text_with_encoding(&payload[cursor..], encoding);
                insert_first(&mut tags, "COMMENT", data);
            }
        }
        offset = data_end;
    }
    tags
}

fn insert_first(tags: &mut HashMap<String, String>, key: &str, value: String) {
    let value = value
        .split('\0')
        .find(|part| !part.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string();
    if !value.is_empty() {
        tags.entry(key.to_string()).or_insert(value);
    }
}

fn id3v2_size(bytes: &[u8]) -> usize {
    if bytes.len() >= 10 && &bytes[0..3] == b"ID3" {
        10 + synchsafe(&bytes[6..10])
    } else {
        0
    }
}

/// Parses an MP3 file buffer (ID3v2 + MPEG audio frames) into metadata.
pub fn parse_mp3(bytes: &[u8], file_size: u64) -> ExtractedMetadata {
    let tags = parse_id3v2(bytes);
    let mut meta = ExtractedMetadata {
        mime: Some("audio/mpeg".to_string()),
        kind_label: Some("MP3 Audio".to_string()),
        title: find_metadata_case_insensitive(&tags, "TITLE").cloned(),
        artist: find_metadata_case_insensitive(&tags, "ARTIST").cloned(),
        album: find_metadata_case_insensitive(&tags, "ALBUM").cloned(),
        ..ExtractedMetadata::default()
    };
    let audio_start = id3v2_size(bytes);
    if let Some((bitrate, sample_rate, codec)) = find_mp3_frame(bytes, audio_start) {
        meta.bitrate_kbps = Some(bitrate);
        meta.sample_rate_hz = Some(sample_rate);
        meta.codec = Some(codec);
        let audio_bytes = file_size.saturating_sub(audio_start as u64);
        if bitrate > 0 {
            // Duration = audio bytes * 8 / bitrate (bits per second). Assumes CBR.
            // Saturating multiply keeps hostile/huge sizes from overflowing.
            let duration_ms = audio_bytes.saturating_mul(8 * 1000) / (u64::from(bitrate) * 1000);
            if duration_ms > 0 {
                meta.duration_ms = Some(duration_ms);
            }
        }
    }
    meta
}

fn find_mp3_frame(bytes: &[u8], start: usize) -> Option<(u32, u32, String)> {
    const BITRATES_V1_L3: [u32; 16] = [
        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
    ];
    const BITRATES_V2_L3: [u32; 16] = [
        0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
    ];
    const SAMPLE_V1: [u32; 4] = [44_100, 48_000, 32_000, 0];
    const SAMPLE_V2: [u32; 4] = [22_050, 24_000, 16_000, 0];
    let limit = bytes.len().saturating_sub(4);
    let mut index = start;
    while index < limit {
        if bytes[index] == 0xff && (bytes[index + 1] & 0xe0) == 0xe0 {
            let b1 = bytes[index + 1];
            let b2 = bytes[index + 2];
            let version_bits = (b1 >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
            let layer_bits = (b1 >> 1) & 0x03; // 1 = Layer III
            let bitrate_index = ((b2 >> 4) & 0x0f) as usize;
            let sample_index = ((b2 >> 2) & 0x03) as usize;
            if layer_bits == 1 && version_bits != 1 && bitrate_index > 0 && sample_index != 3 {
                let is_v1 = version_bits == 3;
                let bitrate = if is_v1 {
                    BITRATES_V1_L3[bitrate_index]
                } else {
                    BITRATES_V2_L3[bitrate_index]
                };
                let sample = if is_v1 {
                    SAMPLE_V1[sample_index]
                } else {
                    SAMPLE_V2[sample_index]
                };
                if bitrate > 0 && sample > 0 {
                    let codec = if is_v1 {
                        "MP3 (MPEG-1 Layer III)"
                    } else {
                        "MP3 (MPEG-2 Layer III)"
                    };
                    return Some((bitrate, sample, codec.to_string()));
                }
            }
        }
        index += 1;
    }
    None
}

fn apply_id3v1(bytes: &[u8], meta: &mut ExtractedMetadata) {
    if bytes.len() < 128 {
        return;
    }
    let tag = &bytes[bytes.len() - 128..];
    if &tag[0..3] != b"TAG" {
        return;
    }
    let field = |start: usize, end: usize| -> Option<String> {
        let text = String::from_utf8_lossy(&tag[start..end])
            .trim_matches(|c: char| c == '\0' || c == ' ')
            .to_string();
        (!text.is_empty()).then_some(text)
    };
    if meta.title.is_none() {
        meta.title = field(3, 33);
    }
    if meta.artist.is_none() {
        meta.artist = field(33, 63);
    }
    if meta.album.is_none() {
        meta.album = field(63, 93);
    }
}

/// Parses a WAV file buffer (RIFF/WAVE fmt + data + optional LIST INFO).
pub fn parse_wav(bytes: &[u8]) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata::default();
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return meta;
    }
    meta.mime = Some("audio/wav".to_string());
    meta.kind_label = Some("WAV Audio".to_string());
    let mut byte_rate = 0u32;
    let mut data_size = 0u32;
    let mut offset = 12usize;
    let mut tags: HashMap<String, String> = HashMap::new();
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        let payload_start = offset + 8;
        let payload_end = payload_start.saturating_add(size).min(bytes.len());
        match id {
            b"fmt " if payload_end >= payload_start + 16 => {
                let payload = &bytes[payload_start..payload_end];
                let format = u16::from_le_bytes([payload[0], payload[1]]);
                let channels = u16::from_le_bytes([payload[2], payload[3]]);
                let sample_rate =
                    u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
                byte_rate = u32::from_le_bytes([payload[8], payload[9], payload[10], payload[11]]);
                meta.sample_rate_hz = Some(sample_rate);
                meta.codec = Some(match format {
                    1 => "PCM".to_string(),
                    3 => "IEEE Float".to_string(),
                    other => format!("WAV format {other}"),
                });
                if channels > 0 && meta.width.is_none() {
                    meta.push_detail("Channels", channels.to_string());
                }
            }
            b"data" => {
                data_size = size.min(u32::MAX as usize) as u32;
            }
            b"LIST"
                if payload_end >= payload_start + 4
                    && &bytes[payload_start..payload_start + 4] == b"INFO" =>
            {
                let mut cursor = payload_start + 4;
                while cursor + 8 <= payload_end {
                    let sub_id = String::from_utf8_lossy(&bytes[cursor..cursor + 4]).to_string();
                    let sub_size = u32::from_le_bytes([
                        bytes[cursor + 4],
                        bytes[cursor + 5],
                        bytes[cursor + 6],
                        bytes[cursor + 7],
                    ]) as usize;
                    let text_start = cursor + 8;
                    let text_end = text_start.saturating_add(sub_size).min(payload_end);
                    if text_end > text_start {
                        let value = String::from_utf8_lossy(&bytes[text_start..text_end])
                            .trim_matches('\0')
                            .trim()
                            .to_string();
                        if !value.is_empty() {
                            tags.insert(sub_id, value);
                        }
                    }
                    cursor = text_end + (sub_size & 1);
                }
            }
            _ => {}
        }
        offset = payload_start.saturating_add(size).saturating_add(size & 1);
    }
    if byte_rate > 0 && data_size > 0 {
        meta.duration_ms = Some(((data_size as u64) * 1000) / byte_rate as u64);
    }
    meta.title = find_metadata_case_insensitive(&tags, "INAM").cloned();
    meta.artist = find_metadata_case_insensitive(&tags, "IART").cloned();
    meta.album = find_metadata_case_insensitive(&tags, "IPRD").cloned();
    meta
}

/// Parses a FLAC buffer (STREAMINFO + VORBIS_COMMENT metadata blocks).
pub fn parse_flac(bytes: &[u8]) -> ExtractedMetadata {
    let mut meta = ExtractedMetadata::default();
    if bytes.len() < 4 || &bytes[0..4] != b"fLaC" {
        return meta;
    }
    meta.mime = Some("audio/flac".to_string());
    meta.kind_label = Some("FLAC Audio".to_string());
    meta.codec = Some("FLAC".to_string());
    let mut tags: HashMap<String, String> = HashMap::new();
    let mut offset = 4usize;
    while offset + 4 <= bytes.len() {
        let header = bytes[offset];
        let is_last = header & 0x80 != 0;
        let block_type = header & 0x7f;
        let length = ((bytes[offset + 1] as usize) << 16)
            | ((bytes[offset + 2] as usize) << 8)
            | bytes[offset + 3] as usize;
        let start = offset + 4;
        let end = start.saturating_add(length).min(bytes.len());
        if block_type == 0 && end >= start + 34 {
            let s = &bytes[start..end];
            let sample_rate =
                ((s[10] as u32) << 12) | ((s[11] as u32) << 4) | ((s[12] as u32) >> 4);
            let channels = (((s[12] >> 1) & 0x07) + 1) as u32;
            let bits = ((((s[12] & 0x01) as u32) << 4) | ((s[13] as u32) >> 4)) + 1;
            let total_samples = (((s[13] & 0x0f) as u64) << 32)
                | ((s[14] as u64) << 24)
                | ((s[15] as u64) << 16)
                | ((s[16] as u64) << 8)
                | (s[17] as u64);
            meta.sample_rate_hz = Some(sample_rate);
            if sample_rate > 0 && total_samples > 0 {
                meta.duration_ms = Some((total_samples * 1000) / sample_rate as u64);
            }
            meta.push_detail("Channels", channels.to_string());
            meta.push_detail("Bit depth", format!("{bits}-bit"));
        } else if block_type == 4 && end > start {
            let s = &bytes[start..end];
            let mut cursor = 0usize;
            let read_u32 = |buf: &[u8], pos: usize| -> Option<u32> {
                if pos + 4 <= buf.len() {
                    Some(u32::from_le_bytes([
                        buf[pos],
                        buf[pos + 1],
                        buf[pos + 2],
                        buf[pos + 3],
                    ]))
                } else {
                    None
                }
            };
            if let Some(vendor_len) = read_u32(s, cursor) {
                cursor += 4 + vendor_len as usize;
                if let Some(count) = read_u32(s, cursor) {
                    cursor += 4;
                    for _ in 0..count.min(4096) {
                        let Some(len) = read_u32(s, cursor) else {
                            break;
                        };
                        cursor += 4;
                        let end_str = cursor.saturating_add(len as usize).min(s.len());
                        if end_str <= cursor {
                            break;
                        }
                        if let Ok(text) = std::str::from_utf8(&s[cursor..end_str]) {
                            if let Some((key, value)) = text.split_once('=') {
                                tags.insert(key.to_ascii_uppercase(), value.to_string());
                            }
                        }
                        cursor = end_str;
                    }
                }
            }
        }
        offset = end;
        if is_last {
            break;
        }
    }
    meta.title = find_metadata_case_insensitive(&tags, "TITLE").cloned();
    meta.artist = find_metadata_case_insensitive(&tags, "ARTIST").cloned();
    meta.album = find_metadata_case_insensitive(&tags, "ALBUM").cloned();
    meta
}

/// Extracts embedded cover art from an ID3v2 `APIC` (or v2.2 `PIC`) frame.
/// Returns `(mime, bytes)` when a supported image payload is present.
pub fn extract_id3_apic(bytes: &[u8]) -> Option<(String, Vec<u8>)> {
    const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;
    if bytes.len() < 10 || &bytes[0..3] != b"ID3" {
        return None;
    }
    let version = bytes[3];
    let flags = bytes[5];
    let tag_size = synchsafe(&bytes[6..10]);
    let mut offset = 10usize;
    if flags & 0x40 != 0 && version >= 4 && offset + 4 <= bytes.len() {
        offset += synchsafe(&bytes[offset..offset + 4]);
    }
    let end = (10 + tag_size).min(bytes.len());
    if version == 2 {
        while offset + 6 <= end {
            let id = &bytes[offset..offset + 3];
            if id[0] == 0 {
                break;
            }
            let size = ((bytes[offset + 3] as usize) << 16)
                | ((bytes[offset + 4] as usize) << 8)
                | bytes[offset + 5] as usize;
            let data_start = offset + 6;
            let data_end = data_start.saturating_add(size).min(end);
            if data_end <= data_start {
                break;
            }
            if id == b"PIC" {
                let payload = &bytes[data_start..data_end];
                if payload.len() > 5 {
                    let encoding = payload[0];
                    let format = match &payload[1..4] {
                        b"PNG" | b"png" => "image/png",
                        b"JPG" | b"jpg" => "image/jpeg",
                        _ => "image/jpeg",
                    };
                    let mut cursor = 5usize;
                    if encoding == 0 || encoding == 3 {
                        if let Some(pos) = payload[cursor..].iter().position(|b| *b == 0) {
                            cursor += pos + 1;
                        } else {
                            cursor = payload.len();
                        }
                    } else {
                        let mut idx = cursor;
                        let mut found = None;
                        while idx + 1 < payload.len() {
                            if payload[idx] == 0 && payload[idx + 1] == 0 {
                                found = Some(idx + 2);
                                break;
                            }
                            idx += 2;
                        }
                        if let Some(pos) = found {
                            cursor = pos;
                        }
                    }
                    if payload.len().saturating_sub(cursor) > 0
                        && payload.len().saturating_sub(cursor) <= MAX_COVER_BYTES
                    {
                        return Some((format.to_string(), payload[cursor..].to_vec()));
                    }
                }
            }
            offset = data_end;
        }
        return None;
    }
    while offset + 10 <= end {
        let id = &bytes[offset..offset + 4];
        if id[0] == 0 {
            break;
        }
        let raw_size = if version >= 4 {
            synchsafe(&bytes[offset + 4..offset + 8])
        } else {
            u32::from_be_bytes([
                bytes[offset + 4],
                bytes[offset + 5],
                bytes[offset + 6],
                bytes[offset + 7],
            ]) as usize
        };
        let data_start = offset + 10;
        let data_end = data_start.saturating_add(raw_size).min(end);
        if data_end <= data_start {
            break;
        }
        if id == b"APIC" {
            let payload = &bytes[data_start..data_end];
            if payload.len() > 4 {
                let encoding = payload[0];
                let mut cursor = 1usize;
                // MIME type: ISO-8859-1, NUL-terminated.
                let mime_end = payload[cursor..].iter().position(|b| *b == 0);
                let mime = match mime_end {
                    Some(pos) => {
                        let text = String::from_utf8_lossy(&payload[cursor..cursor + pos])
                            .trim()
                            .to_string();
                        cursor += pos + 1;
                        text
                    }
                    None => {
                        offset = data_end;
                        continue;
                    }
                };
                // Picture type byte.
                cursor += 1;
                if cursor >= payload.len() {
                    offset = data_end;
                    continue;
                }
                // Description: terminator depends on text encoding.
                if encoding == 0 || encoding == 3 {
                    if let Some(pos) = payload[cursor..].iter().position(|b| *b == 0) {
                        cursor += pos + 1;
                    } else {
                        offset = data_end;
                        continue;
                    }
                } else {
                    let mut idx = cursor;
                    let mut found = None;
                    while idx + 1 < payload.len() {
                        if payload[idx] == 0 && payload[idx + 1] == 0 {
                            found = Some(idx + 2);
                            break;
                        }
                        idx += 2;
                    }
                    if let Some(pos) = found {
                        cursor = pos;
                    } else {
                        offset = data_end;
                        continue;
                    }
                }
                if cursor < payload.len() && payload.len() - cursor <= MAX_COVER_BYTES {
                    let mime = match mime.to_ascii_lowercase().as_str() {
                        "image/png" => "image/png".to_string(),
                        "image/jpeg" | "image/jpg" | "jpg" | "" => "image/jpeg".to_string(),
                        "image/webp" => "image/webp".to_string(),
                        "image/gif" => "image/gif".to_string(),
                        _ => "image/jpeg".to_string(),
                    };
                    return Some((mime, payload[cursor..].to_vec()));
                }
            }
        }
        offset = data_end;
    }
    None
}

/// Extracts the first `PICTURE` metadata block from a FLAC buffer.
pub fn extract_flac_picture(bytes: &[u8]) -> Option<(String, Vec<u8>)> {
    const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;
    if bytes.len() < 4 || &bytes[0..4] != b"fLaC" {
        return None;
    }
    let mut offset = 4usize;
    while offset + 4 <= bytes.len() {
        let header = bytes[offset];
        let is_last = header & 0x80 != 0;
        let block_type = header & 0x7f;
        let length = ((bytes[offset + 1] as usize) << 16)
            | ((bytes[offset + 2] as usize) << 8)
            | bytes[offset + 3] as usize;
        let start = offset + 4;
        let end = start.saturating_add(length).min(bytes.len());
        if block_type == 6 && end > start + 8 {
            let s = &bytes[start..end];
            let read_u32 = |pos: usize| -> Option<usize> {
                let chunk = s.get(pos..pos + 4)?;
                Some(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as usize)
            };
            let mime_len = read_u32(4)?;
            let mime_start = 8usize;
            let mime_end = mime_start.saturating_add(mime_len);
            if mime_end > s.len() {
                return None;
            }
            let mime = String::from_utf8_lossy(&s[mime_start..mime_end])
                .trim()
                .to_ascii_lowercase();
            let desc_len_pos = mime_end;
            let desc_len = read_u32(desc_len_pos)?;
            let desc_start = desc_len_pos + 4;
            let desc_end = desc_start.saturating_add(desc_len);
            let data_len_pos = desc_end.saturating_add(16);
            let data_len = read_u32(data_len_pos)?;
            let data_start = data_len_pos + 4;
            let data_end = data_start.saturating_add(data_len).min(s.len());
            if data_end > data_start && data_end - data_start <= MAX_COVER_BYTES {
                let mime = match mime.as_str() {
                    "image/png" => "image/png",
                    "image/jpeg" | "image/jpg" | "" => "image/jpeg",
                    "image/webp" => "image/webp",
                    "image/gif" => "image/gif",
                    _ => "image/jpeg",
                };
                return Some((mime.to_string(), s[data_start..data_end].to_vec()));
            }
        }
        offset = end;
        if is_last {
            break;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id3v2_2_reads_basic_frames() {
        let mut bytes = b"ID3\x02\x00\x00\x00\x00\x00\x20".to_vec();
        bytes.extend_from_slice(b"TT2\x00\x00\x06\x00Hello");
        bytes.extend_from_slice(b"TP1\x00\x00\x05\x00Band");
        // Tag size mismatch is tolerated by parser clipping to buffer end.
        let tags = parse_id3v2(&bytes);
        assert_eq!(tags.get("TITLE").map(String::as_str), Some("Hello"));
        assert_eq!(tags.get("ARTIST").map(String::as_str), Some("Band"));
    }

    #[test]
    fn id3_apic_truncated_mime_terminator_does_not_panic() {
        let payload = [3u8, b'a', b'b', b'c', 0];
        let mut frame = b"APIC".to_vec();
        frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        frame.extend_from_slice(&[0u8, 0u8]);
        frame.extend_from_slice(&payload);
        let tag_size = frame.len();
        let mut bytes = b"ID3\x03\x00\x00\x00\x00\x00".to_vec();
        bytes.push(tag_size as u8);
        bytes.extend_from_slice(&frame);
        assert_eq!(extract_id3_apic(&bytes), None);
    }

    #[test]
    fn flac_streaminfo_computes_duration_and_comments() {
        let mut bytes = b"fLaC".to_vec();
        // STREAMINFO block (type 0), length 34, not last.
        bytes.push(0x00);
        bytes.extend_from_slice(&[0, 0, 34]);
        let mut info = vec![0u8; 34];
        // sample rate 44100 = 0xAC44; channels 2; bits 16; total samples 88200
        // bytes 10..13: sample_rate(20) channels-1(3) bps-1(5)
        // 44100 << 12 = 0xAC44000; channels-1=1 -> bit 12? Layout:
        // byte10 = sr[19:12] = 0x0A? Let's compute with bit packing helper.
        let sample_rate: u32 = 44_100;
        let channels: u32 = 2;
        let bps: u32 = 16;
        let total: u64 = 88_200;
        let packed: u64 = ((sample_rate as u64) << 44)
            | (((channels - 1) as u64) << 41)
            | (((bps - 1) as u64) << 36)
            | total;
        info[10..18].copy_from_slice(&packed.to_be_bytes());
        bytes.extend_from_slice(&info);
        // VORBIS_COMMENT block (type 4), last.
        let mut vc = Vec::new();
        let vendor = b"test";
        vc.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
        vc.extend_from_slice(vendor);
        let comments = ["TITLE=Night Drive", "ARTIST=Demo"];
        vc.extend_from_slice(&(comments.len() as u32).to_le_bytes());
        for comment in comments {
            vc.extend_from_slice(&(comment.len() as u32).to_le_bytes());
            vc.extend_from_slice(comment.as_bytes());
        }
        bytes.push(0x84);
        bytes.extend_from_slice(&(vc.len() as u32).to_be_bytes()[1..4]);
        bytes.extend_from_slice(&vc);
        let meta = parse_flac(&bytes);
        assert_eq!(meta.sample_rate_hz, Some(44_100));
        assert_eq!(meta.duration_ms, Some(2000));
        assert_eq!(meta.title.as_deref(), Some("Night Drive"));
        assert_eq!(meta.artist.as_deref(), Some("Demo"));
    }

    #[test]
    fn wav_list_info_reads_tags() {
        let mut bytes = b"RIFF".to_vec();
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        let mut info_payload = b"INFO".to_vec();
        info_payload.extend_from_slice(b"INAM");
        info_payload.extend_from_slice(&5u32.to_le_bytes());
        info_payload.extend_from_slice(b"Tone\0\0");
        bytes.extend_from_slice(b"LIST");
        bytes.extend_from_slice(&(info_payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&info_payload);
        let meta = parse_wav(&bytes);
        assert_eq!(meta.title.as_deref(), Some("Tone"));
    }
}
