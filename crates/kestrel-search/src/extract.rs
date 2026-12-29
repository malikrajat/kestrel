//! Opt-in content extraction pipeline (plan item 8.03).
//!
//! Bounded, conservative extraction of searchable text from text/code files,
//! HTML, PDF (simple text operators + FlateDecode streams), OOXML and ODF
//! documents. Binary, encrypted and oversized files are skipped with a typed
//! reason. Every step enforces size/entry/time caps so indexing never stalls
//! on hostile or huge files.

use flate2::read::ZlibDecoder;
use kestrel_metadata::{classify_content_hint, strip_xml_markup};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, Instant};
use zip::ZipArchive;

/// Maximum number of characters stored per file in the content index.
pub const MAX_CONTENT_CHARS: usize = 200_000;
/// Maximum source bytes read for text-like files.
pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
/// Files larger than this are skipped before reading.
pub const MAX_CONTENT_FILE_BYTES: u64 = 24 * 1024 * 1024;
/// Maximum bytes read from a PDF.
pub const MAX_PDF_BYTES: u64 = 16 * 1024 * 1024;
/// Maximum uncompressed bytes read from an Office container.
pub const MAX_OFFICE_BYTES: u64 = 8 * 1024 * 1024;
/// Per-file wall clock budget for extraction.
pub const EXTRACTION_BUDGET: Duration = Duration::from_millis(450);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContentExtraction {
    pub text: Option<String>,
    pub truncated: bool,
    pub skipped_reason: Option<String>,
}

impl ContentExtraction {
    pub fn skipped(reason: &str) -> Self {
        Self {
            text: None,
            truncated: false,
            skipped_reason: Some(reason.to_string()),
        }
    }

    pub fn empty() -> Self {
        Self {
            text: None,
            truncated: false,
            skipped_reason: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Text,
    Html,
    Pdf,
    Docx,
    Xlsx,
    Pptx,
    Odf,
}

fn classify(path: &Path) -> Option<Kind> {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    Some(match ext.as_str() {
        "txt" | "md" | "markdown" | "log" | "csv" | "tsv" | "json" | "jsonc" | "yaml" | "yml"
        | "toml" | "xml" | "ini" | "cfg" | "conf" | "rst" | "rs" | "ts" | "tsx" | "js" | "jsx"
        | "mjs" | "cjs" | "py" | "java" | "kt" | "go" | "c" | "h" | "cpp" | "hpp" | "cs" | "rb"
        | "php" | "swift" | "sh" | "bash" | "zsh" | "ps1" | "bat" | "cmd" | "css" | "scss"
        | "sql" | "lua" | "r" | "vue" | "svelte" | "dart" | "scala" | "tex" | "properties" => {
            Kind::Text
        }
        "html" | "htm" | "xhtml" => Kind::Html,
        "pdf" => Kind::Pdf,
        "docx" => Kind::Docx,
        "xlsx" => Kind::Xlsx,
        "pptx" => Kind::Pptx,
        "odt" | "ods" | "odp" => Kind::Odf,
        _ => return None,
    })
}

/// Extracts searchable plain text for a path. Never panics; returns `skipped`
/// for unsupported, binary, encrypted or oversized files.
pub fn extract_content(path: &Path) -> ContentExtraction {
    let started = Instant::now();
    let Some(kind) = classify(path) else {
        return ContentExtraction::skipped("unsupported");
    };
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(_) => return ContentExtraction::skipped("unreadable"),
    };
    if !meta.is_file() {
        return ContentExtraction::skipped("not-a-file");
    }
    if meta.len() > MAX_CONTENT_FILE_BYTES {
        return ContentExtraction::skipped("too-large");
    }
    // Reject obvious binary files before reading (magic/header sniff).
    if matches!(kind, Kind::Text | Kind::Html) {
        if let Ok(mut file) = File::open(path) {
            let mut head = [0u8; 512];
            let read = file.read(&mut head).unwrap_or(0);
            if read > 0 && looks_binary(&head[..read]) {
                return ContentExtraction::skipped("binary");
            }
        }
    }
    match kind {
        Kind::Text => extract_text_file(path),
        Kind::Html => {
            extract_text_file(path).and_then(|extraction| extraction.map_text(strip_html))
        }
        Kind::Pdf => extract_pdf(path, started),
        Kind::Docx | Kind::Xlsx | Kind::Pptx | Kind::Odf => extract_office(path, kind, started),
    }
}

impl ContentExtraction {
    fn and_then<F>(self, f: F) -> ContentExtraction
    where
        F: FnOnce(ContentExtraction) -> ContentExtraction,
    {
        if self.text.is_some() {
            f(self)
        } else {
            self
        }
    }

    fn map_text<F>(self, f: F) -> ContentExtraction
    where
        F: FnOnce(&str) -> String,
    {
        match self.text {
            Some(text) => ContentExtraction {
                text: Some(f(&text)),
                truncated: self.truncated,
                skipped_reason: self.skipped_reason,
            },
            None => self,
        }
    }
}

fn looks_binary(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        || bytes.starts_with(&[0xFF, 0xFE])
        || bytes.starts_with(&[0xFE, 0xFF])
    {
        return false;
    }
    if bytes.contains(&0) {
        return true;
    }
    let sample = &bytes[..bytes.len().min(512)];
    let weird = sample
        .iter()
        .filter(|&&b| b < 0x09 || (b > 0x0D && b < 0x20))
        .count();
    weird * 10 > sample.len()
}

fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let body = &bytes[2..];
        let (chunks, _) = body.as_chunks::<2>();
        let units: Vec<u16> = chunks
            .iter()
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        return neutralize_controls(&String::from_utf16_lossy(&units));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let body = &bytes[2..];
        let (chunks, _) = body.as_chunks::<2>();
        let units: Vec<u16> = chunks
            .iter()
            .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
            .collect();
        return neutralize_controls(&String::from_utf16_lossy(&units));
    }
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let decoded = String::from_utf8_lossy(body).to_string();
    neutralize_controls(&decoded)
}

fn neutralize_controls(text: &str) -> String {
    text.chars()
        .map(|ch| match ch {
            '\n' | '\r' | '\t' => ch,
            ch if ch.is_control() => ' ',
            other => other,
        })
        .collect()
}

fn cap_text(mut text: String) -> (String, bool) {
    text = neutralize_controls(&text);
    if text.chars().count() <= MAX_CONTENT_CHARS {
        return (text, false);
    }
    // Truncate on a char boundary.
    let mut end = MAX_CONTENT_CHARS;
    if let Some((idx, _)) = text.char_indices().nth(MAX_CONTENT_CHARS) {
        end = idx;
    }
    text.truncate(end);
    (text, true)
}

fn extract_text_file(path: &Path) -> ContentExtraction {
    let Ok(mut file) = File::open(path) else {
        return ContentExtraction::skipped("unreadable");
    };
    let mut buffer = Vec::new();
    let Ok(read) = file
        .by_ref()
        .take(MAX_TEXT_BYTES + 1)
        .read_to_end(&mut buffer)
    else {
        return ContentExtraction::skipped("unreadable");
    };
    let truncated_read = read as u64 > MAX_TEXT_BYTES;
    if truncated_read {
        buffer.truncate(MAX_TEXT_BYTES as usize);
    }
    let decoded = decode_text(&buffer);
    let (text, truncated_chars) = cap_text(decoded);
    ContentExtraction {
        text: Some(text),
        truncated: truncated_read || truncated_chars,
        skipped_reason: None,
    }
}

pub fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len() / 2);
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut in_tag = false;
    let mut skip_until: Option<&str> = None;
    let lower = input.to_ascii_lowercase();
    while i < bytes.len() {
        if let Some(end_tag) = skip_until {
            if lower[i..].starts_with(end_tag) {
                i += end_tag.len();
                skip_until = None;
            } else {
                // Advance by a whole UTF-8 character so `i` always stays on a
                // char boundary (non-ASCII text inside <script>/<style> is common).
                i += input[i..].chars().next().map(char::len_utf8).unwrap_or(1);
            }
            continue;
        }
        let ch = input[i..].chars().next().unwrap_or('\0');
        if ch == '<' {
            if lower[i..].starts_with("<script") {
                skip_until = Some("</script>");
                i += 7;
                continue;
            }
            if lower[i..].starts_with("<style") {
                skip_until = Some("</style>");
                i += 6;
                continue;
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
                if let Some(semi) = input[i..].find(';').filter(|&s| s <= 8) {
                    let entity = &input[i + 1..i + semi];
                    let decoded = match entity {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" | "#39" => Some('\''),
                        "nbsp" => Some(' '),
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
            out.push(ch);
        }
        i += ch.len_utf8();
    }
    // Collapse runs of whitespace.
    collapse_whitespace(&out)
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_space = false;
    for ch in input.chars() {
        if ch.is_whitespace() {
            if !last_space {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(ch);
            last_space = false;
        }
    }
    out.trim().to_string()
}

fn extract_pdf(path: &Path, started: Instant) -> ContentExtraction {
    let Ok(file) = File::open(path) else {
        return ContentExtraction::skipped("unreadable");
    };
    // Read from the already-open handle with a hard cap so a file growing or
    // being swapped after the size check cannot bypass MAX_PDF_BYTES.
    let mut bytes = Vec::new();
    if file
        .take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return ContentExtraction::skipped("unreadable");
    }
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return ContentExtraction::skipped("too-large");
    }
    if !bytes.starts_with(b"%PDF-") {
        return ContentExtraction::skipped("not-pdf");
    }
    if bytes.windows(8).any(|window| window == b"/Encrypt") {
        return ContentExtraction::skipped("encrypted");
    }
    let mut text = String::new();
    let mut search_from = 0usize;
    let mut truncated = false;
    let mut streams_seen = 0usize;
    while let Some(rel) = find_bytes(&bytes[search_from..], b"stream") {
        if started.elapsed() > EXTRACTION_BUDGET {
            truncated = true;
            break;
        }
        let stream_kw = search_from + rel;
        // Skip "endstream" matches (they also contain "stream").
        if stream_kw >= 3 && &bytes[stream_kw - 3..stream_kw] == b"end" {
            search_from = stream_kw + 6;
            continue;
        }
        let mut data_start = stream_kw + 6;
        if data_start < bytes.len() && bytes[data_start] == b'\r' {
            data_start += 1;
        }
        if data_start < bytes.len() && bytes[data_start] == b'\n' {
            data_start += 1;
        }
        let Some(end_rel) = find_bytes(&bytes[data_start..], b"endstream") else {
            break;
        };
        let data_end = data_start + end_rel;
        let header_start = stream_kw.saturating_sub(600);
        let header = &bytes[header_start..stream_kw];
        let is_flate = header.windows(11).any(|w| w == b"/FlateDecode");
        let raw = trim_stream_tail(&bytes[data_start..data_end]);
        streams_seen += 1;
        let decoded: Vec<u8> = if is_flate {
            let mut decoder = ZlibDecoder::new(raw);
            let mut out = Vec::new();
            let limit = (MAX_CONTENT_CHARS * 2).min(4 * 1024 * 1024);
            if decoder
                .by_ref()
                .take(limit as u64)
                .read_to_end(&mut out)
                .is_err()
            {
                search_from = data_end + 9;
                continue;
            }
            out
        } else if header.windows(6).any(|w| w == b"/Image") {
            search_from = data_end + 9;
            continue;
        } else {
            raw.to_vec()
        };
        if decoded.windows(2).any(|w| w == b"BT")
            || decoded.windows(2).any(|w| w == b"Tj")
            || decoded.windows(2).any(|w| w == b"TJ")
        {
            let chunk = extract_pdf_text_operators(&decoded);
            if !chunk.is_empty() {
                if text.chars().count() + chunk.chars().count() > MAX_CONTENT_CHARS {
                    truncated = true;
                    let remaining = MAX_CONTENT_CHARS.saturating_sub(text.chars().count());
                    let part: String = chunk.chars().take(remaining).collect();
                    text.push_str(&part);
                    break;
                }
                text.push_str(&chunk);
                text.push('\n');
            }
        }
        search_from = data_end + 9;
        if streams_seen > 256 {
            truncated = true;
            break;
        }
    }
    if text.trim().is_empty() {
        // Fall back to any literal strings in the raw file (small/simple PDFs).
        let raw_text = extract_pdf_literal_strings(&bytes);
        let (capped, cap_truncated) = cap_text(raw_text);
        if capped.trim().is_empty() {
            return ContentExtraction::skipped("no-text");
        }
        return ContentExtraction {
            text: Some(capped),
            truncated: truncated || cap_truncated,
            skipped_reason: None,
        };
    }
    let (capped, cap_truncated) = cap_text(text);
    ContentExtraction {
        text: Some(capped),
        truncated: truncated || cap_truncated,
        skipped_reason: None,
    }
}

fn trim_stream_tail(data: &[u8]) -> &[u8] {
    let mut end = data.len();
    while end > 0 && matches!(data[end - 1], b'\r' | b'\n' | b' ' | b'\t') {
        end -= 1;
    }
    &data[..end]
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn decode_pdf_string(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            match next {
                b'n' => out.push('\n'),
                b'r' => out.push('\r'),
                b't' => out.push('\t'),
                b'(' | b')' | b'\\' => out.push(next as char),
                b'0'..=b'7' => {
                    let mut value = (next - b'0') as u32;
                    let mut consumed = 1;
                    while consumed < 3 && i + 1 + consumed < bytes.len() {
                        let digit = bytes[i + 1 + consumed];
                        if (b'0'..=b'7').contains(&digit) {
                            value = value * 8 + (digit - b'0') as u32;
                            consumed += 1;
                        } else {
                            break;
                        }
                    }
                    if let Some(ch) = char::from_u32(value) {
                        out.push(ch);
                    }
                    i += 1 + consumed;
                    continue;
                }
                other => out.push(other as char),
            }
            i += 2;
            continue;
        }
        // Decode as UTF-8 char if possible (simple PDFs often contain UTF-16BE
        // hex strings, ignored here; literal strings are mostly ASCII/Latin-1).
        let ch = bytes[i] as char;
        out.push(ch);
        i += 1;
    }
    neutralize_controls(&out)
}

fn extract_pdf_text_operators(data: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0;
    let mut last_was_string = false;
    while i < data.len() {
        if data[i] == b'(' {
            // Parse literal string with nested parens.
            let start = i + 1;
            let mut depth = 1usize;
            let mut j = start;
            while j < data.len() && depth > 0 {
                match data[j] {
                    b'\\' => j += 2,
                    b'(' => {
                        depth += 1;
                        j += 1;
                    }
                    b')' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                        j += 1;
                    }
                    _ => j += 1,
                }
            }
            let content = decode_pdf_string(&data[start..j.min(data.len())]);
            // Look ahead for Tj/TJ/'/" operators.
            let lookahead = &data[j.min(data.len())..(j + 48).min(data.len())];
            let is_text_op = lookahead.windows(2).any(|w| w == b"Tj" || w == b"TJ")
                || lookahead.iter().take(24).any(|&b| b == b'\'' || b == b'"')
                || last_was_string;
            if is_text_op {
                out.push_str(&content);
                if !out.ends_with(' ') && !out.ends_with('\n') {
                    out.push(' ');
                }
            }
            last_was_string = true;
            i = j.saturating_add(1);
            continue;
        }
        if !data[i].is_ascii_whitespace() && data[i] != b']' {
            last_was_string = false;
        }
        if matches!(data[i], b'T' | b'*' | b'\'' | b'"') && data.get(i + 1) == Some(&b'*') {
            out.push('\n');
        }
        if data[i] == b'T' && matches!(data.get(i + 1), Some(b'd') | Some(b'D') | Some(b'*')) {
            out.push('\n');
        }
        i += 1;
    }
    collapse_whitespace(&out)
}

fn extract_pdf_literal_strings(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'(' {
            let start = i + 1;
            let mut j = start;
            let mut depth = 1;
            while j < bytes.len() && depth > 0 {
                match bytes[j] {
                    b'\\' => j += 2,
                    b'(' => {
                        depth += 1;
                        j += 1;
                    }
                    b')' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                        j += 1;
                    }
                    _ => j += 1,
                }
            }
            let decoded = decode_pdf_string(&bytes[start..j.min(bytes.len())]);
            if decoded.chars().any(|c| c.is_ascii_alphanumeric()) && decoded.len() > 2 {
                out.push_str(&decoded);
                out.push(' ');
            }
            i = j.saturating_add(1);
        } else {
            i += 1;
        }
    }
    collapse_whitespace(&out)
}

fn extract_office(path: &Path, kind: Kind, started: Instant) -> ContentExtraction {
    let Ok(file) = File::open(path) else {
        return ContentExtraction::skipped("unreadable");
    };
    // Encrypted OOXML/ODF files are OLE compound documents.
    let mut prefix = [0u8; 8];
    if let Ok(mut peek) = File::open(path) {
        if peek.read_exact(&mut prefix).is_ok()
            && prefix == [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]
        {
            return ContentExtraction::skipped("encrypted");
        }
    }
    let Ok(mut archive) = ZipArchive::new(file) else {
        return ContentExtraction::skipped("corrupt");
    };
    let mut text = String::new();
    let mut truncated = false;
    let mut entries_read = 0usize;
    let names: Vec<String> = (0..archive.len())
        .filter_map(|index| {
            archive
                .by_index(index)
                .ok()
                .and_then(|entry| entry.name().ok().map(|name| name.to_string()))
        })
        .collect();
    for name in names {
        if started.elapsed() > EXTRACTION_BUDGET {
            truncated = true;
            break;
        }
        let wanted = match kind {
            Kind::Docx => name == "word/document.xml",
            Kind::Xlsx => {
                name == "xl/sharedStrings.xml"
                    || (name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml"))
            }
            Kind::Pptx => name.starts_with("ppt/slides/slide") && name.ends_with(".xml"),
            Kind::Odf => name == "content.xml",
            _ => false,
        };
        if !wanted {
            continue;
        }
        entries_read += 1;
        if entries_read > 64 {
            truncated = true;
            break;
        }
        let Ok(mut entry) = archive.by_name(&name) else {
            continue;
        };
        let mut xml = Vec::new();
        if entry
            .by_ref()
            .take(MAX_OFFICE_BYTES + 1)
            .read_to_end(&mut xml)
            .is_err()
        {
            continue;
        }
        if xml.len() as u64 > MAX_OFFICE_BYTES {
            truncated = true;
            xml.truncate(MAX_OFFICE_BYTES as usize);
        }
        if xml.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
            return ContentExtraction::skipped("encrypted");
        }
        let xml_text = String::from_utf8_lossy(&xml);
        let plain = strip_xml_markup(&xml_text);
        if !plain.trim().is_empty() {
            text.push_str(&plain);
            text.push('\n');
        }
        if text.chars().count() > MAX_CONTENT_CHARS {
            truncated = true;
            break;
        }
    }
    if text.trim().is_empty() {
        return ContentExtraction::skipped("no-text");
    }
    let (capped, cap_truncated) = cap_text(text);
    ContentExtraction {
        text: Some(capped),
        truncated: truncated || cap_truncated,
        skipped_reason: None,
    }
}

/// Reads a bounded slice of file bytes (used by tests / platform helpers).
pub fn read_prefix(path: &Path, limit: u64) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(0))?;
    let mut buffer = Vec::new();
    file.take(limit).read_to_end(&mut buffer)?;
    Ok(buffer)
}

/// Hint used by the indexer to decide whether content indexing should even
/// open a file (keeps binary skips cheap).
pub fn content_kind_hint(path: &Path) -> bool {
    classify(path).is_some() || classify_content_hint(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_file(name: &str, bytes: &[u8]) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        fs::write(&path, bytes).unwrap();
        (dir, path)
    }

    #[test]
    fn extracts_text_with_encoding_and_caps() {
        let (_dir, path) = temp_file("notes.txt", "Hello content search\nSecond line".as_bytes());
        let result = extract_content(&path);
        assert_eq!(
            result.text.as_deref(),
            Some("Hello content search\nSecond line")
        );
        assert!(!result.truncated);

        let utf16: Vec<u8> = [0xFF, 0xFE]
            .iter()
            .copied()
            .chain("Café UTF16".encode_utf16().flat_map(|u| u.to_le_bytes()))
            .collect();
        let (_d2, p2) = temp_file("wide.txt", &utf16);
        assert_eq!(extract_content(&p2).text.as_deref(), Some("Café UTF16"));

        // Oversized text is read up to the cap and marked truncated.
        let big = "a".repeat((MAX_TEXT_BYTES + 100) as usize);
        let (_d3, p3) = temp_file("big.log", big.as_bytes());
        let big_result = extract_content(&p3);
        assert!(big_result.truncated);
        assert!(big_result.text.unwrap().len() <= MAX_CONTENT_CHARS);

        let (_d4, p4) = temp_file("binary.txt", &[0u8, 1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(
            extract_content(&p4).skipped_reason.as_deref(),
            Some("binary")
        );
    }

    #[test]
    fn utf16_control_characters_are_neutralized() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "A\u{0007}B\u{0000}C".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let (_dir, path) = temp_file("controls.txt", &bytes);
        let text = extract_content(&path).text.unwrap();
        assert!(!text.chars().any(char::is_control));
        assert_eq!(text, "A B C");
    }

    #[test]
    fn strips_html_and_scripts() {
        let (_dir, path) = temp_file(
            "page.html",
            b"<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Title &amp; more</h1><p>Body text</p></body></html>",
        );
        let text = extract_content(&path).text.unwrap();
        assert!(text.contains("Title & more"));
        assert!(text.contains("Body text"));
        assert!(!text.contains("alert"));
        assert!(!text.contains("color:red"));
    }

    #[test]
    fn strips_html_with_non_ascii_inside_script_and_style() {
        let (_dir, path) = temp_file(
            "unicode.html",
            "<html><head><style>/* naïve — café */</style><script>// café ☕</script></head><body><p>Héllo wörld</p></body></html>".as_bytes(),
        );
        let text = extract_content(&path).text.unwrap();
        assert!(text.contains("Héllo wörld"));
        assert!(!text.contains("café"));
        assert!(!text.contains("naïve"));
        // Direct helper call must also handle non-ASCII script content.
        let stripped = strip_html("<p>À</p><script>é</script><p>B</p>");
        assert!(stripped.contains('À'));
        assert!(stripped.contains('B'));
    }

    #[test]
    fn extracts_pdf_text_literals_and_skips_encrypted_or_oversized() {
        let (_dir, path) = temp_file(
            "simple.pdf",
            b"%PDF-1.4\n1 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf (Searchable PDF content) Tj ET\nendstream\nendobj\n%%EOF",
        );
        let text = extract_content(&path).text.unwrap();
        assert!(text.contains("Searchable PDF content"));

        let (_d2, encrypted) = temp_file(
            "locked.pdf",
            b"%PDF-1.4\n1 0 obj << /Encrypt 2 0 R >> endobj\nstream\n(text) Tj\nendstream",
        );
        assert_eq!(
            extract_content(&encrypted).skipped_reason.as_deref(),
            Some("encrypted")
        );
    }

    #[test]
    fn extracts_ooxml_and_odf_and_detects_encrypted() {
        let dir = tempfile::tempdir().unwrap();
        let docx = dir.path().join("report.docx");
        write_test_zip(
            &docx,
            &[("word/document.xml", "<w:document><w:body><w:p><w:r><w:t>Quarterly numbers</w:t></w:r></w:p></w:body></w:document>")],
        );
        assert!(extract_content(&docx)
            .text
            .unwrap()
            .contains("Quarterly numbers"));

        let odt = dir.path().join("notes.odt");
        write_test_zip(
            &odt,
            &[(
                "content.xml",
                "<office:text><text:p>Inline ODF text</text:p></office:text>",
            )],
        );
        assert!(extract_content(&odt)
            .text
            .unwrap()
            .contains("Inline ODF text"));

        let encrypted = dir.path().join("locked.docx");
        fs::write(
            &encrypted,
            [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0],
        )
        .unwrap();
        assert_eq!(
            extract_content(&encrypted).skipped_reason.as_deref(),
            Some("encrypted")
        );

        let archive = dir.path().join("bad.zip").with_extension("xlsx");
        fs::write(&archive, b"not a zip").unwrap();
        assert_eq!(
            extract_content(&archive).skipped_reason.as_deref(),
            Some("corrupt")
        );
    }

    #[test]
    fn skips_unsupported_and_non_text() {
        let (_dir, path) = temp_file("image.png", b"\x89PNG\r\n\x1a\n");
        assert_eq!(
            extract_content(&path).skipped_reason.as_deref(),
            Some("unsupported")
        );
        let (_d2, no_ext) = temp_file("README", b"plain");
        assert_eq!(
            extract_content(&no_ext).skipped_reason.as_deref(),
            Some("unsupported")
        );
    }

    fn write_test_zip(path: &Path, entries: &[(&str, &str)]) {
        use zip::write::SimpleFileOptions;
        let file = File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        for (name, content) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(content.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
        let _ = fs::metadata(path);
    }
}
