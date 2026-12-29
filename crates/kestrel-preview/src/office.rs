//! Built-in OOXML/ODF document previews and the optional LibreOffice adapter
//! (item 7.03, D-08). Parsing is bounded, never executes macros/scripts and
//! never makes network requests.

use crate::handlers::MAX_PDF_BYTES;
use crate::types::{OfficeSection, PreviewContent, PreviewDocument, PreviewStatus};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_ZIP_ENTRY_BYTES: u64 = 4 * 1024 * 1024;
const MAX_SECTIONS: usize = 60;
const MAX_CHARS: usize = 24_000;
const MAX_SHEET_ROWS: usize = 200;
const MAX_CELLS_PER_ROW: usize = 40;

fn decode_entities(input: &str) -> String {
    let mut out = input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    // Numeric character references (bounded, avoids panics on malformed data).
    if out.contains("&#") {
        let mut decoded = String::with_capacity(out.len());
        let mut rest = out.as_str();
        while let Some(index) = rest.find("&#") {
            decoded.push_str(&rest[..index]);
            let after = &rest[index + 2..];
            let Some(end) = after.find(';') else {
                decoded.push_str(&rest[index..]);
                rest = "";
                break;
            };
            let code_text = &after[..end];
            let parsed = if let Some(hex) = code_text
                .strip_prefix('x')
                .or_else(|| code_text.strip_prefix('X'))
            {
                u32::from_str_radix(hex, 16).ok()
            } else {
                code_text.parse::<u32>().ok()
            };
            if let Some(code) = parsed.and_then(char::from_u32) {
                decoded.push(code);
            } else {
                decoded.push_str(&rest[index..index + 2 + end + 1]);
            }
            rest = &after[end + 1..];
        }
        decoded.push_str(rest);
        out = decoded;
    }
    out
}

fn strip_tags(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut in_tag = false;
    for ch in xml.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    decode_entities(&out)
}

fn read_zip_entry(archive: &mut zip::ZipArchive<File>, name: &str) -> Option<String> {
    let mut file = archive.by_name(name).ok()?;
    let mut buffer = Vec::new();
    file.by_ref()
        .take(MAX_ZIP_ENTRY_BYTES)
        .read_to_end(&mut buffer)
        .ok()?;
    Some(String::from_utf8_lossy(&buffer).to_string())
}

/// Collects text inside every `<tag ...>...</tag>` element, bounded by
/// `max_chars`, with optional newline inserted for `break_tag` elements.
fn collect_text(
    xml: &str,
    open_prefix: &str,
    close_tag: &str,
    break_tag: Option<&str>,
    max_chars: usize,
) -> (String, bool) {
    let mut out = String::new();
    let mut truncated = false;
    let bytes = xml.as_bytes();
    let mut index = 0usize;
    let open = format!("<{open_prefix}");
    let close = format!("</{close_tag}");
    while index < bytes.len() {
        let next_open = xml[index..].find(&open).map(|p| index + p);
        let next_break =
            break_tag.and_then(|tag| xml[index..].find(&format!("</{tag}")).map(|p| index + p));
        let target = match (next_open, next_break) {
            (Some(a), Some(b)) => Some((a.min(b), a <= b)),
            (Some(a), None) => Some((a, true)),
            (None, Some(b)) => Some((b, false)),
            (None, None) => None,
        };
        let Some((pos, is_open)) = target else {
            break;
        };
        if is_open {
            let Some(gt_rel) = xml[pos..].find('>') else {
                break;
            };
            let gt = pos + gt_rel;
            if xml[pos..=gt].ends_with("/>") {
                index = gt + 1;
                continue;
            }
            let content_start = gt + 1;
            let Some(content_end_rel) = xml[content_start..].find(&close) else {
                break;
            };
            let content_end = content_start + content_end_rel;
            let text = strip_tags(&xml[content_start..content_end]);
            if !text.is_empty() {
                if out.len() + text.len() > max_chars {
                    let remaining = max_chars.saturating_sub(out.len());
                    out.extend(text.chars().take(remaining));
                    truncated = true;
                    break;
                }
                out.push_str(&text);
            }
            index = content_end + close.len();
        } else {
            let break_tag = break_tag.unwrap_or_default();
            let end = pos + break_tag.len() + 3;
            if out.len() < max_chars {
                out.push('\n');
            }
            index = end;
        }
    }
    (out, truncated)
}

fn docx_sections(mut archive: zip::ZipArchive<File>) -> Result<(Vec<OfficeSection>, bool), String> {
    let Some(xml) = read_zip_entry(&mut archive, "word/document.xml") else {
        return Err("The Word document has no readable document.xml.".into());
    };
    let (text, truncated) = collect_text(&xml, "w:t", "w:t", Some("w:p"), MAX_CHARS);
    Ok((
        vec![OfficeSection {
            name: "Document".into(),
            text: text.trim().to_string(),
        }],
        truncated,
    ))
}

fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    let pattern = format!("{attr}=\"");
    let start = tag.find(&pattern)? + pattern.len();
    let rest = &tag[start..];
    let end = rest.find('"')?;
    Some(decode_entities(&rest[..end]))
}

fn xlsx_sections(mut archive: zip::ZipArchive<File>) -> Result<(Vec<OfficeSection>, bool), String> {
    let workbook = read_zip_entry(&mut archive, "xl/workbook.xml")
        .ok_or_else(|| "The Excel workbook has no readable workbook.xml.".to_string())?;
    let mut sheet_names: Vec<String> = Vec::new();
    {
        let mut rest = workbook.as_str();
        while let Some(index) = rest.find("<sheet") {
            let after = &rest[index..];
            let Some(end) = after.find('>') else { break };
            let tag = &after[..=end];
            if let Some(name) = extract_attr(tag, "name") {
                sheet_names.push(name);
            }
            rest = &after[end + 1..];
        }
    }
    let shared_strings: Vec<String> = {
        let mut values = Vec::new();
        if let Some(xml) = read_zip_entry(&mut archive, "xl/sharedStrings.xml") {
            let mut rest = xml.as_str();
            while let Some(index) = rest.find("<si") {
                let after = &rest[index..];
                let Some(end_rel) = after.find("</si>") else {
                    break;
                };
                let inner = &after[..end_rel + 5];
                let (text, _) = collect_text(inner, "t", "t", None, 4096);
                values.push(text);
                rest = &after[end_rel + 5..];
            }
        }
        values
    };
    let mut sections = Vec::new();
    let mut truncated = false;
    let mut budget = MAX_CHARS;
    for sheet_index in 1..=sheet_names.len().min(MAX_SECTIONS.saturating_sub(1)).max(1) {
        if budget == 0 {
            truncated = true;
            break;
        }
        let Some(xml) = read_zip_entry(
            &mut archive,
            &format!("xl/worksheets/sheet{sheet_index}.xml"),
        ) else {
            continue;
        };
        let mut lines: Vec<String> = Vec::new();
        let mut rest = xml.as_str();
        let mut rows = 0usize;
        while let Some(index) = rest.find("<row") {
            if rows >= MAX_SHEET_ROWS || lines.iter().map(String::len).sum::<usize>() > budget {
                truncated = true;
                break;
            }
            let after = &rest[index..];
            let Some(end_rel) = after.find("</row>") else {
                break;
            };
            let row_xml = &after[..end_rel + 6];
            let mut cells: Vec<String> = Vec::new();
            let mut cell_rest = row_xml;
            while let Some(cell_index) = cell_rest.find("<c") {
                if cells.len() >= MAX_CELLS_PER_ROW {
                    truncated = true;
                    break;
                }
                let after_cell = &cell_rest[cell_index..];
                let Some(cell_end) = after_cell.find("</c>") else {
                    // Self-closing `<c .../>` cell.
                    let Some(gt) = after_cell.find('>') else {
                        break;
                    };
                    if after_cell[..=gt].ends_with("/>") {
                        cells.push(String::new());
                        cell_rest = &after_cell[gt + 1..];
                        continue;
                    }
                    break;
                };
                let cell_xml = &after_cell[..cell_end + 4];
                let open_tag = cell_xml.split('>').next().unwrap_or("");
                let cell_type = extract_attr(open_tag, "t").unwrap_or_default();
                let (value, _) = if cell_type == "inlineStr" {
                    collect_text(cell_xml, "t", "t", None, 4096)
                } else {
                    collect_text(cell_xml, "v", "v", None, 4096)
                };
                let value = if cell_type == "s" {
                    value
                        .trim()
                        .parse::<usize>()
                        .ok()
                        .and_then(|idx| shared_strings.get(idx).cloned())
                        .unwrap_or(value)
                } else if cell_type == "b" {
                    if value.trim() == "1" {
                        "TRUE".to_string()
                    } else {
                        "FALSE".to_string()
                    }
                } else {
                    value
                };
                cells.push(value.trim().to_string());
                cell_rest = &after_cell[cell_end + 4..];
            }
            rows += 1;
            let line = cells.join("\t").trim_end().to_string();
            if !line.is_empty() {
                budget = budget.saturating_sub(line.len() + 1);
                lines.push(line);
            }
            rest = &after[end_rel + 6..];
        }
        let name = sheet_names
            .get(sheet_index - 1)
            .cloned()
            .unwrap_or_else(|| format!("Sheet {sheet_index}"));
        sections.push(OfficeSection {
            name,
            text: lines.join("\n"),
        });
    }
    if sections.is_empty() {
        return Err("The Excel workbook has no readable sheets.".into());
    }
    Ok((sections, truncated))
}

fn pptx_sections(mut archive: zip::ZipArchive<File>) -> Result<(Vec<OfficeSection>, bool), String> {
    let mut slide_names: Vec<(u32, String)> = Vec::new();
    for index in 0..archive.len() {
        let Ok(entry) = archive.by_index(index) else {
            continue;
        };
        let Ok(entry_name) = entry.name() else {
            continue;
        };
        let name = entry_name.to_string();
        if let Some(rest) = name.strip_prefix("ppt/slides/slide") {
            if let Some(number) = rest.strip_suffix(".xml") {
                if let Ok(value) = number.parse::<u32>() {
                    slide_names.push((value, name));
                }
            }
        }
    }
    slide_names.sort_by_key(|(number, _)| *number);
    if slide_names.is_empty() {
        return Err("The presentation has no readable slides.".into());
    }
    let mut sections = Vec::new();
    let mut truncated = false;
    let mut budget = MAX_CHARS;
    for (number, name) in slide_names.into_iter().take(MAX_SECTIONS) {
        if budget == 0 {
            truncated = true;
            break;
        }
        let Some(xml) = read_zip_entry(&mut archive, &name) else {
            continue;
        };
        let (text, slide_truncated) =
            collect_text(&xml, "a:t", "a:t", Some("a:p"), budget.min(4000));
        truncated |= slide_truncated;
        let text = text.trim().to_string();
        budget = budget.saturating_sub(text.len() + 1);
        sections.push(OfficeSection {
            name: format!("Slide {number}"),
            text,
        });
    }
    Ok((sections, truncated))
}

fn strip_all_tags_bounded(xml: &str, max_chars: usize) -> (String, bool) {
    let text = strip_tags(xml);
    if text.chars().count() > max_chars {
        (text.chars().take(max_chars).collect(), true)
    } else {
        (text, false)
    }
}

fn odt_sections(mut archive: zip::ZipArchive<File>) -> Result<(Vec<OfficeSection>, bool), String> {
    let xml = read_zip_entry(&mut archive, "content.xml")
        .ok_or_else(|| "The ODF document has no readable content.xml.".to_string())?;
    let mut sections = Vec::new();
    let mut truncated = false;
    let budget = MAX_CHARS;
    let mut rest = xml.as_str();
    let mut paragraph_count = 0usize;
    let mut current = String::new();
    while let Some(index) = rest.find("<text:p") {
        if paragraph_count >= 600 || budget == 0 {
            truncated = true;
            break;
        }
        let after = &rest[index..];
        let Some(gt) = after.find('>') else { break };
        let Some(end_rel) = after.find("</text:p>") else {
            break;
        };
        let inner = &after[gt + 1..end_rel];
        let text = strip_tags(inner);
        if !text.trim().is_empty() {
            let remaining = budget.saturating_sub(current.len());
            let clipped: String = text.chars().take(remaining).collect();
            truncated |= clipped.len() < text.len();
            current.push_str(&clipped);
            current.push('\n');
        }
        paragraph_count += 1;
        rest = &after[end_rel + 9..];
    }
    if current.trim().is_empty() {
        let (text, was_truncated) = strip_all_tags_bounded(&xml, budget);
        truncated |= was_truncated;
        current = text;
    }
    sections.push(OfficeSection {
        name: "Document".into(),
        text: current.trim().to_string(),
    });
    Ok((sections, truncated))
}

fn ods_sections(mut archive: zip::ZipArchive<File>) -> Result<(Vec<OfficeSection>, bool), String> {
    let xml = read_zip_entry(&mut archive, "content.xml")
        .ok_or_else(|| "The ODF spreadsheet has no readable content.xml.".to_string())?;
    let mut sections = Vec::new();
    let mut truncated = false;
    let mut budget = MAX_CHARS;
    let mut rest = xml.as_str();
    let mut table_index = 0usize;
    while let Some(index) = rest.find("<table:table") {
        if table_index >= MAX_SECTIONS || budget == 0 {
            truncated = true;
            break;
        }
        let after = &rest[index..];
        let Some(gt) = after.find('>') else { break };
        let open_tag = &after[..=gt];
        let name = extract_attr(open_tag, "table:name")
            .unwrap_or_else(|| format!("Sheet {}", table_index + 1));
        let Some(end_rel) = after.find("</table:table>") else {
            break;
        };
        let inner = &after[gt + 1..end_rel];
        let mut lines = Vec::new();
        let mut row_rest = inner;
        let mut rows = 0usize;
        while let Some(row_index) = row_rest.find("<table:table-row") {
            if rows >= MAX_SHEET_ROWS {
                truncated = true;
                break;
            }
            let row_after = &row_rest[row_index..];
            let Some(row_end) = row_after.find("</table:table-row>") else {
                break;
            };
            let row_xml = &row_after[..row_end];
            let mut cells = Vec::new();
            let mut cell_rest = row_xml;
            let mut repeats = 0usize;
            while let Some(cell_index) = cell_rest.find("<table:table-cell") {
                if cells.len() >= MAX_CELLS_PER_ROW {
                    truncated = true;
                    break;
                }
                let cell_after = &cell_rest[cell_index..];
                let Some(gt2) = cell_after.find('>') else {
                    break;
                };
                let self_closing = cell_after[..=gt2].ends_with("/>");
                let (inner_cell, consumed) = if self_closing {
                    ("", gt2 + 1)
                } else if let Some(end) = cell_after.find("</table:table-cell>") {
                    (&cell_after[gt2 + 1..end], end + "</table:table-cell>".len())
                } else {
                    break;
                };
                let value = strip_tags(inner_cell).trim().to_string();
                let repeat = extract_attr(&cell_after[..=gt2], "table:number-columns-repeated")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(1)
                    .clamp(1, MAX_CELLS_PER_ROW);
                for _ in 0..repeat {
                    if cells.len() >= MAX_CELLS_PER_ROW {
                        truncated = true;
                        break;
                    }
                    cells.push(value.clone());
                }
                cell_rest = &cell_after[consumed..];
                repeats += 1;
                if repeats > 500 {
                    break;
                }
            }
            rows += 1;
            let line = cells.join("\t").trim_end().to_string();
            if !line.is_empty() {
                budget = budget.saturating_sub(line.len() + 1);
                lines.push(line);
            }
            row_rest = &row_after[row_end + "</table:table-row>".len()..];
        }
        sections.push(OfficeSection {
            name,
            text: lines.join("\n"),
        });
        table_index += 1;
        rest = &after[end_rel + "</table:table>".len()..];
    }
    if sections.is_empty() {
        let (text, was_truncated) = strip_all_tags_bounded(&xml, MAX_CHARS);
        truncated |= was_truncated;
        sections.push(OfficeSection {
            name: "Sheet 1".into(),
            text,
        });
    }
    Ok((sections, truncated))
}

fn odp_sections(mut archive: zip::ZipArchive<File>) -> Result<(Vec<OfficeSection>, bool), String> {
    let xml = read_zip_entry(&mut archive, "content.xml")
        .ok_or_else(|| "The ODF presentation has no readable content.xml.".to_string())?;
    let mut sections = Vec::new();
    let mut truncated = false;
    let mut budget = MAX_CHARS;
    let mut rest = xml.as_str();
    let mut slide = 0usize;
    while let Some(index) = rest.find("<draw:page") {
        if slide >= MAX_SECTIONS || budget == 0 {
            truncated = true;
            break;
        }
        let after = &rest[index..];
        let Some(end_rel) = after.find("</draw:page>") else {
            break;
        };
        let page_xml = &after[..end_rel];
        let (text, was_truncated) = collect_text(
            page_xml,
            "text:p",
            "text:p",
            Some("text:p"),
            budget.min(4000),
        );
        truncated |= was_truncated;
        let text = text.trim().to_string();
        budget = budget.saturating_sub(text.len() + 1);
        slide += 1;
        sections.push(OfficeSection {
            name: format!("Slide {slide}"),
            text,
        });
        rest = &after[end_rel + "</draw:page>".len()..];
    }
    if sections.is_empty() {
        let (text, was_truncated) = strip_all_tags_bounded(&xml, MAX_CHARS);
        truncated |= was_truncated;
        sections.push(OfficeSection {
            name: "Slide 1".into(),
            text,
        });
    }
    Ok((sections, truncated))
}

pub fn office_builtin_preview(
    path: &Path,
    doc: &mut PreviewDocument,
    cancel: &dyn Fn() -> bool,
) -> PreviewDocument {
    if cancel() {
        return PreviewDocument {
            status: PreviewStatus::Cancelled,
            ..doc.clone()
        }
        .message("Preview was cancelled.");
    }
    // Reject encrypted OOXML containers (OLE compound file signature) before
    // attempting to parse the file as a ZIP archive.
    let mut signature = [0u8; 8];
    if let Ok(mut file) = File::open(path) {
        if file.read_exact(&mut signature).is_ok()
            && signature == [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
        {
            return PreviewDocument {
                status: PreviewStatus::Encrypted,
                message: Some("This Office document is encrypted or password-protected.".into()),
                ..doc.clone()
            };
        }
    }
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Error,
                message: Some("The document could not be opened.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    let archive = match zip::ZipArchive::new(file) {
        Ok(archive) => archive,
        Err(error) => {
            return PreviewDocument {
                status: PreviewStatus::Corrupt,
                message: Some("The Office document appears to be damaged.".into()),
                detail: Some(error.to_string()),
                ..doc.clone()
            };
        }
    };
    let ext = crate::handlers::extension_of(path);
    let parsed = match ext.as_str() {
        "docx" => docx_sections(archive),
        "xlsx" => xlsx_sections(archive),
        "pptx" => pptx_sections(archive),
        "odt" => odt_sections(archive),
        "ods" => ods_sections(archive),
        "odp" => odp_sections(archive),
        _ => {
            return PreviewDocument {
                status: PreviewStatus::Unsupported,
                message: Some(
                    "This document format is not supported by built-in extraction.".into(),
                ),
                ..doc.clone()
            };
        }
    };
    match parsed {
        Ok((sections, truncated)) => {
            if cancel() {
                return PreviewDocument {
                    status: PreviewStatus::Cancelled,
                    ..doc.clone()
                }
                .message("Preview was cancelled.");
            }
            let mut out = doc.clone();
            out.truncated = truncated;
            out.content = Some(PreviewContent::Office {
                format: ext,
                sections,
                truncated,
            });
            out
        }
        Err(message) => PreviewDocument {
            status: PreviewStatus::Corrupt,
            message: Some(message),
            ..doc.clone()
        },
    }
}

/// Converts an Office document to PDF using an explicitly configured
/// LibreOffice executable. Creates a private temp directory, bounded timeout,
/// and always cleans up temporary files. Returns `None` on any failure so the
/// caller falls back to built-in extraction or the metadata card.
pub fn office_libreoffice_preview(
    path: &Path,
    soffice: &str,
    cancel: &dyn Fn() -> bool,
) -> Option<Vec<u8>> {
    let executable = Path::new(soffice);
    if !executable.is_file() {
        return None;
    }
    let base = std::env::temp_dir();
    let mut created: Option<std::path::PathBuf> = None;
    for attempt in 0..16u32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos();
        let candidate = base.join(format!(
            "kestrel-preview-lo-{}-{nanos}-{attempt}",
            std::process::id()
        ));
        match fs::create_dir(&candidate) {
            Ok(()) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&candidate, fs::Permissions::from_mode(0o700));
                }
                created = Some(candidate);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return None,
        }
    }
    let temp_dir = created?;
    let mut command = Command::new(executable);
    command
        .arg("--headless")
        .arg("--norestore")
        .arg("--nolockcheck")
        .arg("--convert-to")
        .arg("pdf")
        .arg("--outdir")
        .arg(&temp_dir)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => {
            let _ = fs::remove_dir_all(&temp_dir);
            return None;
        }
    };
    let started = Instant::now();
    let mut completed = false;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                completed = status.success();
                break;
            }
            Ok(None) => {
                if cancel() || started.elapsed() > Duration::from_secs(20) {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(_) => break,
        }
    }
    let mut pdf: Option<Vec<u8>> = None;
    if completed {
        if let Ok(entries) = fs::read_dir(&temp_dir) {
            for entry in entries.flatten() {
                let candidate = entry.path();
                let is_pdf = candidate
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"));
                if is_pdf {
                    if let Ok(meta) = fs::metadata(&candidate) {
                        if meta.len() > MAX_PDF_BYTES {
                            break;
                        }
                    }
                    if let Ok(bytes) = fs::read(&candidate) {
                        pdf = Some(bytes);
                    }
                    break;
                }
            }
        }
    }
    let _ = fs::remove_dir_all(&temp_dir);
    pdf
}
