//! OOXML/ODF core properties and structural counts extracted from ZIP
//! containers using the workspace `zip` crate. Bounded reads avoid zip bombs.

use crate::ExtractedMetadata;
use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;

const MAX_ENTRY_BYTES: u64 = 512 * 1024;

fn read_zip_entry(archive: &mut zip::ZipArchive<File>, name: &str) -> Option<String> {
    let mut file = archive.by_name(name).ok()?;
    let mut buffer = Vec::new();
    file.by_ref()
        .take(MAX_ENTRY_BYTES)
        .read_to_end(&mut buffer)
        .ok()?;
    Some(String::from_utf8_lossy(&buffer).to_string())
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn xml_tag_value(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let start_tag = xml.find(&open)?;
    let after_open = &xml[start_tag..];
    let gt = after_open.find('>')?;
    let content_start = start_tag + gt + 1;
    let close = format!("</{tag}>");
    let close_start = xml[content_start..].find(&close)? + content_start;
    let value = decode_xml_entities(xml[content_start..close_start].trim());
    (!value.is_empty()).then_some(value)
}

fn count_occurrences(haystack: &str, needle: &str) -> u32 {
    haystack.matches(needle).count() as u32
}

pub fn extract_zip_document(path: &Path) -> ExtractedMetadata {
    let Ok(file) = File::open(path) else {
        return ExtractedMetadata::default();
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return ExtractedMetadata::default();
    };
    let extension = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let mut meta = ExtractedMetadata::default();

    let content_types = read_zip_entry(&mut archive, "[Content_Types].xml");
    let mimetype_entry = read_zip_entry(&mut archive, "mimetype");

    let document_kind = if let Some(types) = &content_types {
        if types.contains("wordprocessingml.document.main") {
            Some((
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "Word Document",
            ))
        } else if types.contains("spreadsheetml.sheet.main") {
            Some((
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Excel Spreadsheet",
            ))
        } else if types.contains("presentationml.presentation.main") {
            Some((
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                "PowerPoint Presentation",
            ))
        } else {
            None
        }
    } else if let Some(mime) = &mimetype_entry {
        let trimmed = mime.trim();
        match trimmed {
            "application/vnd.oasis.opendocument.text" => Some((
                "application/vnd.oasis.opendocument.text",
                "ODF Text Document",
            )),
            "application/vnd.oasis.opendocument.spreadsheet" => Some((
                "application/vnd.oasis.opendocument.spreadsheet",
                "ODF Spreadsheet",
            )),
            "application/vnd.oasis.opendocument.presentation" => Some((
                "application/vnd.oasis.opendocument.presentation",
                "ODF Presentation",
            )),
            _ => None,
        }
    } else {
        match extension.as_str() {
            "docx" => Some((
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "Word Document",
            )),
            "xlsx" => Some((
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Excel Spreadsheet",
            )),
            "pptx" => Some((
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                "PowerPoint Presentation",
            )),
            "odt" => Some((
                "application/vnd.oasis.opendocument.text",
                "ODF Text Document",
            )),
            "ods" => Some((
                "application/vnd.oasis.opendocument.spreadsheet",
                "ODF Spreadsheet",
            )),
            "odp" => Some((
                "application/vnd.oasis.opendocument.presentation",
                "ODF Presentation",
            )),
            _ => None,
        }
    };
    if let Some((mime, label)) = document_kind {
        meta.mime = Some(mime.to_string());
        meta.kind_label = Some(label.to_string());
    } else {
        return ExtractedMetadata::default();
    }

    if let Some(core) = read_zip_entry(&mut archive, "docProps/core.xml") {
        meta.title = xml_tag_value(&core, "dc:title");
        meta.author = xml_tag_value(&core, "dc:creator")
            .or_else(|| xml_tag_value(&core, "cp:lastModifiedBy"));
        if let Some(created) = xml_tag_value(&core, "dcterms:created")
            .or_else(|| xml_tag_value(&core, "dcterms:modified"))
        {
            meta.push_detail("Document date", created);
        }
        if let Some(subject) = xml_tag_value(&core, "dc:subject") {
            meta.push_detail("Subject", subject);
        }
        if let Some(keywords) = xml_tag_value(&core, "cp:keywords") {
            meta.push_detail("Keywords", keywords);
        }
    }
    if let Some(app) = read_zip_entry(&mut archive, "docProps/app.xml") {
        if let Some(pages) = xml_tag_value(&app, "Pages").and_then(|v| v.parse::<u32>().ok()) {
            meta.page_count = Some(pages);
        }
        if let Some(words) = xml_tag_value(&app, "Words") {
            meta.push_detail("Words", words);
        }
        if let Some(application) = xml_tag_value(&app, "Application") {
            meta.push_detail("Application", application);
        }
    }
    if let Some(workbook) = read_zip_entry(&mut archive, "xl/workbook.xml") {
        let sheets = count_occurrences(&workbook, "<sheet ");
        if sheets > 0 {
            meta.sheet_count = Some(sheets);
        }
    }
    if let Some(presentation) = read_zip_entry(&mut archive, "ppt/presentation.xml") {
        let slides = count_occurrences(&presentation, "<p:sldId ");
        if slides > 0 {
            meta.slide_count = Some(slides);
        }
    }
    if let Some(meta_xml) = read_zip_entry(&mut archive, "meta.xml") {
        if meta.title.is_none() {
            meta.title = xml_tag_value(&meta_xml, "dc:title");
        }
        if meta.author.is_none() {
            meta.author = xml_tag_value(&meta_xml, "dc:creator")
                .or_else(|| xml_tag_value(&meta_xml, "meta:initial-creator"));
        }
        if let Some(created) = xml_tag_value(&meta_xml, "meta:creation-date") {
            meta.push_detail("Document date", created);
        }
        if let Some(generator) = xml_tag_value(&meta_xml, "meta:generator") {
            meta.push_detail("Application", generator);
        }
    }
    if let Some(content) = read_zip_entry(&mut archive, "content.xml") {
        let tables = count_occurrences(&content, "<table:table ");
        if tables > 0 && meta.sheet_count.is_none() {
            meta.sheet_count = Some(tables);
        }
        let pages = count_occurrences(&content, "<draw:page ");
        if pages > 0 && meta.slide_count.is_none() {
            meta.slide_count = Some(pages);
        }
    }
    let _ = archive.into_inner().seek(std::io::SeekFrom::Start(0));
    meta
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xml_helpers_decode_entities_and_tags() {
        let xml = "<dc:title>Fish &amp; Chips</dc:title><dc:creator>Raj</dc:creator>";
        assert_eq!(
            xml_tag_value(xml, "dc:title").as_deref(),
            Some("Fish & Chips")
        );
        assert_eq!(xml_tag_value(xml, "dc:creator").as_deref(), Some("Raj"));
        assert_eq!(xml_tag_value(xml, "missing"), None);
    }
}
