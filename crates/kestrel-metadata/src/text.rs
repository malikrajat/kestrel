//! Plain-text metadata: bounded encoding detection (BOM, UTF-8 validation,
//! Windows-1252/Latin-1 fallback).

use crate::{read_prefix, ExtractedMetadata};
use std::path::Path;

pub fn extract_text(path: &Path, mime: &str) -> ExtractedMetadata {
    let bytes = read_prefix(path, 16 * 1024).unwrap_or_default();
    let encoding = detect_encoding(&bytes);
    ExtractedMetadata {
        mime: Some(mime.to_string()),
        encoding: Some(encoding.to_string()),
        ..ExtractedMetadata::default()
    }
}

pub fn detect_encoding(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return "UTF-8 BOM";
    }
    if bytes.starts_with(&[0xff, 0xfe, 0x00, 0x00]) {
        return "UTF-32 LE";
    }
    if bytes.starts_with(&[0x00, 0x00, 0xfe, 0xff]) {
        return "UTF-32 BE";
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        return "UTF-16 LE";
    }
    if bytes.starts_with(&[0xfe, 0xff]) {
        return "UTF-16 BE";
    }
    if std::str::from_utf8(bytes).is_ok() {
        return "UTF-8";
    }
    // Heuristic: NUL bytes at odd/even positions suggest UTF-16 without BOM.
    let sample = &bytes[..bytes.len().min(512)];
    let even_nuls = sample.iter().step_by(2).filter(|b| **b == 0).count();
    let odd_nuls = sample
        .iter()
        .skip(1)
        .step_by(2)
        .filter(|b| **b == 0)
        .count();
    let half = sample.len() / 2;
    if half > 8 && odd_nuls > half / 2 && even_nuls < half / 8 {
        return "UTF-16 LE";
    }
    if half > 8 && even_nuls > half / 2 && odd_nuls < half / 8 {
        return "UTF-16 BE";
    }
    if bytes.iter().any(|b| *b >= 0x80) {
        "Windows-1252"
    } else {
        "ASCII"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_common_encodings() {
        assert_eq!(detect_encoding(b"plain ascii"), "UTF-8");
        assert_eq!(detect_encoding(b"\xef\xbb\xbfhello"), "UTF-8 BOM");
        assert_eq!(detect_encoding(b"\xff\xfeh\0i\0"), "UTF-16 LE");
        assert_eq!(detect_encoding(&[0xff, 0x80, 0x81]), "Windows-1252");
    }
}
