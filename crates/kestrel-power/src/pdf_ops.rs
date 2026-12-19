//! Pure-Rust PDF page operations for Phase 14.04: merge, split, extract pages
//! and text watermark/page numbers. Works with unencrypted classic PDFs whose
//! pages/resources are standard indirect objects (including all PDFs produced
//! by Kestrel's own image-to-PDF writer). Encrypted PDFs and PDFs using
//! compressed object streams return a clear typed unsupported error.

use crate::undo_store::{write_atomic, UndoStore};
use kestrel_core::KestrelError;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_PDF_BYTES: u64 = 512 * 1024 * 1024;
const MAX_PAGES: usize = 5000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPageRange {
    /// 1-based inclusive.
    pub start: u32,
    /// 1-based inclusive.
    pub end: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePdfRequest {
    pub input_paths: Vec<String>,
    pub output_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitPdfRequest {
    pub input_path: String,
    pub output_dir: String,
    pub name_prefix: Option<String>,
    #[serde(default)]
    pub ranges: Vec<PdfPageRange>,
    /// When true existing output files are replaced with an undo backup;
    /// otherwise a numbered conflict-safe name is chosen.
    pub replace: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractPdfPagesRequest {
    pub input_path: String,
    pub output_path: String,
    /// 1-based page numbers in desired order.
    pub pages: Vec<u32>,
    #[serde(default)]
    pub replace: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkPdfRequest {
    pub input_path: String,
    #[serde(default)]
    pub output_path: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub page_numbers: bool,
    /// `copy` (default) or `replace`.
    #[serde(default)]
    pub mode: String,
    /// Rotation in degrees (0 or 45 diagonal watermark).
    #[serde(default)]
    pub diagonal: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOpResult {
    pub paths: Vec<String>,
    pub pages: u32,
    pub bytes_written: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub undo_ids: Vec<String>,
}

#[derive(Debug, Clone)]
struct PdfObject {
    dict: Vec<u8>,
    stream: Option<Vec<u8>>,
}

impl PdfObject {
    fn dict_str(&self) -> String {
        String::from_utf8_lossy(&self.dict).to_string()
    }
}

struct ParsedPdf {
    objects: BTreeMap<u32, PdfObject>,
    pages: Vec<u32>,
}

fn ref_regex() -> Regex {
    Regex::new(r"(\d+)\s+(\d+)\s+R\b").expect("valid ref regex")
}

fn finalize_stream_object(
    number: u32,
    dict_bytes: &[u8],
    stream_data: Vec<u8>,
) -> Result<PdfObject, KestrelError> {
    let mut dict = String::from_utf8_lossy(dict_bytes).trim().to_string();
    // Force a direct /Length matching the actual stream bytes so copied
    // objects never depend on an indirect length object.
    let length_re = Regex::new(r"/Length\s+(?:\d+\s+\d+\s+R|\d+)").expect("valid length regex");
    if length_re.is_match(&dict) {
        dict = length_re
            .replace(&dict, format!("/Length {}", stream_data.len()))
            .to_string();
    } else if let Some(pos) = dict.rfind(">>") {
        dict.insert_str(pos, &format!("/Length {} ", stream_data.len()));
    }
    let _ = number;
    Ok(PdfObject {
        dict: dict.into_bytes(),
        stream: Some(stream_data),
    })
}

fn parse_pdf_bytes(bytes: &[u8]) -> Result<ParsedPdf, KestrelError> {
    if !bytes.starts_with(b"%PDF-") {
        return Err(KestrelError::invalid_input(
            "This file is not a PDF document.",
        ));
    }
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(KestrelError::invalid_input(
            "PDF files larger than 512 MiB are not supported by PDF actions.",
        ));
    }
    if find_bytes(bytes, b"/Encrypt").is_some() {
        return Err(KestrelError::unsupported(
            "Encrypted PDFs are not supported by PDF actions.",
        ));
    }
    let obj_re = regex::bytes::Regex::new(r"(?m)(\d+)\s+(\d+)\s+obj\b").expect("valid obj regex");
    let len_re = Regex::new(r"/Length\s+(\d+)(?:\s+(\d+)\s+R)?").expect("valid length");
    let mut objects: BTreeMap<u32, PdfObject> = BTreeMap::new();
    let mut indirect_lengths: Vec<(u32, u32)> = Vec::new();
    for capture in obj_re.captures_iter(bytes) {
        let full = capture.get(0).expect("match");
        let number: u32 = std::str::from_utf8(&capture[1])
            .ok()
            .and_then(|text| text.parse().ok())
            .unwrap_or(0);
        if number == 0 {
            continue;
        }
        let body_start = full.end();
        let rest = &bytes[body_start..];
        // Limit object slice to the next endobj marker.
        let Some(end_rel) = find_bytes(rest, b"endobj") else {
            continue;
        };
        let body = &rest[..end_rel];
        if let Some(stream_pos) = find_bytes(body, b"stream") {
            // Ensure this is the stream keyword after a dictionary.
            let dict_end_guess = stream_pos;
            let mut dict = &body[..dict_end_guess];
            // Trim a trailing newline/CR from the dict slice.
            while dict
                .last()
                .is_some_and(|byte| *byte == b'\n' || *byte == b'\r' || *byte == b' ')
            {
                dict = &dict[..dict.len() - 1];
            }
            let mut data_start = body_start + stream_pos + b"stream".len();
            if bytes.get(data_start) == Some(&b'\r') && bytes.get(data_start + 1) == Some(&b'\n') {
                data_start += 2;
            } else if matches!(bytes.get(data_start), Some(b'\n' | b'\r')) {
                data_start += 1;
            }
            let dict_text = String::from_utf8_lossy(dict);
            let length = len_re.captures(&dict_text).and_then(|cap| {
                let value: u32 = cap[1].parse().ok()?;
                if cap.get(2).is_some() {
                    indirect_lengths.push((number, value));
                    None
                } else {
                    Some(value as usize)
                }
            });
            let (stream_data, ok_len) = match length {
                Some(len) if data_start + len <= bytes.len() => {
                    let candidate = &bytes[data_start..data_start + len];
                    let after_ok = bytes
                        .get(data_start + len..data_start + len + 16)
                        .is_some_and(|tail| find_bytes(tail, b"endstream").is_some());
                    if after_ok {
                        (candidate.to_vec(), true)
                    } else {
                        (Vec::new(), false)
                    }
                }
                _ => (Vec::new(), false),
            };
            if ok_len {
                objects.insert(number, finalize_stream_object(number, dict, stream_data)?);
            } else {
                // Fallback: locate the matching endstream marker.
                let endstream = find_bytes(&bytes[data_start..], b"endstream")
                    .map(|offset| data_start + offset);
                let Some(endstream_pos) = endstream else {
                    continue;
                };
                let mut data_end = endstream_pos;
                if data_end > data_start && bytes[data_end - 1] == b'\n' {
                    data_end -= 1;
                }
                if data_end > data_start && bytes[data_end - 1] == b'\r' {
                    data_end -= 1;
                }
                objects.insert(
                    number,
                    finalize_stream_object(number, dict, bytes[data_start..data_end].to_vec())?,
                );
            }
        } else {
            let dict = body
                .iter()
                .copied()
                .skip_while(|byte| byte.is_ascii_whitespace())
                .collect::<Vec<u8>>();
            objects.insert(number, PdfObject { dict, stream: None });
        }
    }
    if objects.is_empty() {
        return Err(KestrelError::unsupported(
            "This PDF uses features (such as compressed object streams) that are not supported by PDF actions.",
        ));
    }
    // Resolve indirect /Length values when the fallback parse missed the data.
    for (obj_num, len_obj_num) in indirect_lengths {
        if let Some(len_obj) = objects.get(&len_obj_num) {
            if let Ok(len) = len_obj.dict_str().trim().parse::<usize>() {
                if let Some(obj) = objects.get_mut(&obj_num) {
                    if obj.stream.as_ref().map(|data| data.len()).unwrap_or(0) == 0 && len > 0 {
                        // Stream data could not be sliced reliably; leave as-is.
                        let _ = len;
                    }
                }
            }
        }
    }
    let pages = collect_pages(&objects)?;
    if pages.is_empty() {
        return Err(KestrelError::unsupported(
            "No pages were found in this PDF document.",
        ));
    }
    if pages.len() > MAX_PAGES {
        return Err(KestrelError::invalid_input(
            "PDF documents with more than 5000 pages are not supported.",
        ));
    }
    Ok(ParsedPdf { objects, pages })
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn collect_pages(objects: &BTreeMap<u32, PdfObject>) -> Result<Vec<u32>, KestrelError> {
    let catalog = objects
        .iter()
        .find(|(_, obj)| {
            let text = obj.dict_str();
            text.contains("/Type") && text.contains("/Catalog")
        })
        .map(|(id, _)| *id);
    let pages_root = catalog.and_then(|id| {
        objects.get(&id).and_then(|obj| {
            let text = obj.dict_str();
            parse_ref_after_key(&text, "/Pages").map(|(number, _)| number)
        })
    });
    let mut out = Vec::new();
    if let Some(root) = pages_root {
        let mut visited = BTreeSet::new();
        walk_page_tree(objects, root, &mut visited, &mut out, 0);
    }
    if out.is_empty() {
        // Fallback: page objects in object-number order.
        for (id, obj) in objects {
            let text = obj.dict_str();
            if text.contains("/Type") && text.contains("/Page") && !text.contains("/Pages") {
                out.push(*id);
            }
        }
    }
    Ok(out)
}

fn parse_ref_after_key(text: &str, key: &str) -> Option<(u32, u32)> {
    let pattern = format!(r"{}\s+(\d+)\s+(\d+)\s+R", regex::escape(key));
    let re = Regex::new(&pattern).ok()?;
    let capture = re.captures(text)?;
    Some((capture[1].parse().ok()?, capture[2].parse().ok()?))
}

fn walk_page_tree(
    objects: &BTreeMap<u32, PdfObject>,
    node: u32,
    visited: &mut BTreeSet<u32>,
    out: &mut Vec<u32>,
    depth: usize,
) {
    if depth > 64 || !visited.insert(node) {
        return;
    }
    let Some(obj) = objects.get(&node) else {
        return;
    };
    let text = obj.dict_str();
    let is_pages = Regex::new(r"/Type\s*/Pages\b")
        .map(|re| re.is_match(&text))
        .unwrap_or(false);
    if is_pages {
        if let Some(kids_start) = text.find("/Kids") {
            if let Some(open) = text[kids_start..].find('[') {
                let start = kids_start + open + 1;
                if let Some(close_rel) = text[start..].find(']') {
                    let array = &text[start..start + close_rel];
                    let ref_re = ref_regex();
                    for capture in ref_re.captures_iter(array) {
                        if let Ok(id) = capture[1].parse::<u32>() {
                            walk_page_tree(objects, id, visited, out, depth + 1);
                        }
                    }
                }
            }
        }
    } else if Regex::new(r"/Type\s*/Page\b")
        .map(|re| re.is_match(&text))
        .unwrap_or(false)
    {
        out.push(node);
    }
}

/// Returns the number of pages in a PDF.
pub fn pdf_page_count(path: &str) -> Result<u32, KestrelError> {
    let bytes =
        fs::read(path).map_err(|error| KestrelError::from_io(&error, Some(Path::new(path))))?;
    let parsed = parse_pdf_bytes(&bytes)?;
    Ok(parsed.pages.len() as u32)
}

struct PageSelection {
    /// (source index, page object id) in output order.
    pages: Vec<(usize, u32)>,
    sources: Vec<ParsedPdf>,
}

fn collect_closure(parsed: &ParsedPdf, page_id: u32, set: &mut BTreeSet<u32>) {
    if !set.insert(page_id) {
        return;
    }
    let Some(obj) = parsed.objects.get(&page_id) else {
        return;
    };
    let dict_text = obj.dict_str();
    let parent_re = Regex::new(r"/Parent\s+\d+\s+\d+\s+R").expect("valid parent");
    let without_parent = parent_re.replace_all(&dict_text, "");
    let ref_re = ref_regex();
    for capture in ref_re.captures_iter(&without_parent) {
        if let Ok(id) = capture[1].parse::<u32>() {
            if parsed.objects.contains_key(&id) {
                collect_closure(parsed, id, set);
            }
        }
    }
}

fn write_combined(
    selection: &PageSelection,
    targets: &[String],
    undo_store: Option<&UndoStore>,
    replace_flag: bool,
    label: &str,
) -> Result<(Vec<String>, u64, Vec<String>), KestrelError> {
    if selection.pages.is_empty() {
        return Err(KestrelError::invalid_input("Select at least one PDF page."));
    }
    // Assign new object ids for every referenced old object per source.
    let mut next_id: u32 = 3;
    let mut maps: Vec<BTreeMap<u32, u32>> = Vec::new();
    let mut ordered: Vec<(usize, u32, u32)> = Vec::new(); // source index, old id, new id
    for _ in 0..selection.sources.len() {
        maps.push(BTreeMap::new());
    }
    // Page ids first so pages get stable ids, then their dependencies.
    let mut page_new_ids: Vec<(usize, u32, u32)> = Vec::new();
    for (source_index, page_id) in &selection.pages {
        let map = &mut maps[*source_index];
        let new_id = *map.entry(*page_id).or_insert_with(|| {
            let id = next_id;
            next_id += 1;
            id
        });
        page_new_ids.push((*source_index, *page_id, new_id));
    }
    for (source_index, _) in selection.sources.iter().enumerate() {
        let mut closure = BTreeSet::new();
        let page_ids: Vec<u32> = selection
            .pages
            .iter()
            .filter(|(index, _)| *index == source_index)
            .map(|(_, id)| *id)
            .collect();
        for page_id in page_ids {
            collect_closure(&selection.sources[source_index], page_id, &mut closure);
        }
        for old_id in closure {
            let map = &mut maps[source_index];
            if let std::collections::btree_map::Entry::Vacant(entry) = map.entry(old_id) {
                let id = next_id;
                next_id += 1;
                entry.insert(id);
            }
        }
    }
    for (source_index, map) in maps.iter().enumerate() {
        for (old_id, new_id) in map {
            ordered.push((source_index, *old_id, *new_id));
        }
    }
    ordered.sort_by_key(|(_, _, new_id)| *new_id);

    let page_ids_output: Vec<u32> = page_new_ids.iter().map(|(_, _, id)| *id).collect();
    let mut pdf: Vec<u8> = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let object_count = next_id.saturating_sub(1) as usize;
    let mut offsets = vec![0usize; object_count + 1];
    let mut start_object = |pdf: &mut Vec<u8>, number: usize| {
        offsets[number] = pdf.len();
        pdf.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
    };
    start_object(&mut pdf, 1);
    pdf.extend_from_slice(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    start_object(&mut pdf, 2);
    let kids: Vec<String> = page_ids_output
        .iter()
        .map(|id| format!("{id} 0 R"))
        .collect();
    pdf.extend_from_slice(
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>\nendobj\n",
            kids.join(" "),
            page_ids_output.len()
        )
        .as_bytes(),
    );

    let ref_re = ref_regex();
    let parent_re = Regex::new(r"/Parent\s+\d+\s+\d+\s+R").expect("valid parent");
    let length_re = Regex::new(r"/Length\s+\d+").expect("valid length");
    let page_id_set: BTreeSet<u32> = page_new_ids.iter().map(|(_, _, id)| *id).collect();
    for (source_index, old_id, new_id) in &ordered {
        let source = &selection.sources[*source_index];
        let obj = source.objects.get(old_id).ok_or_else(|| {
            KestrelError::internal("A referenced PDF object is missing from the source file.")
        })?;
        let map = &maps[*source_index];
        let mut dict_text = obj.dict_str();
        if page_id_set.contains(new_id) {
            dict_text = parent_re
                .replace_all(&dict_text, "/Parent 2 0 R")
                .to_string();
        } else {
            dict_text = parent_re.replace_all(&dict_text, "").to_string();
        }
        if let Some(stream) = &obj.stream {
            dict_text = length_re
                .replace_all(&dict_text, format!("/Length {}", stream.len()).as_str())
                .to_string();
        }
        let rewritten = ref_re
            .replace_all(&dict_text, |capture: &regex::Captures| {
                let old: u32 = capture[1].parse().unwrap_or(0);
                match map.get(&old) {
                    Some(new_id) => format!("{new_id} 0 R"),
                    None => capture[0].to_string(),
                }
            })
            .to_string();
        start_object(&mut pdf, *new_id as usize);
        pdf.extend_from_slice(rewritten.trim().as_bytes());
        if let Some(stream) = &obj.stream {
            pdf.extend_from_slice(b"\nstream\n");
            pdf.extend_from_slice(stream);
            pdf.extend_from_slice(b"\nendstream\n");
        }
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref_offset = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n", object_count + 1).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets.iter().skip(1) {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            object_count + 1
        )
        .as_bytes(),
    );

    let mut written = Vec::new();
    let mut undo_ids = Vec::new();
    for target in targets {
        let path = Path::new(target);
        if path.exists() && !replace_flag {
            return Err(KestrelError::new(
                kestrel_core::ErrorCode::AlreadyExists,
                "The output PDF already exists.",
            )
            .with_location(target.clone()));
        }
        if let Some(store) = undo_store {
            if let Some(id) = store.replace_file(path, &pdf, label)? {
                undo_ids.push(id);
            } else {
                let id = store.record_created(vec![target.clone()], label)?;
                undo_ids.push(id);
            }
        } else {
            write_atomic(path, &pdf)?;
        }
        written.push(target.clone());
    }
    Ok((written, pdf.len() as u64, undo_ids))
}

fn load_source(path: &str) -> Result<ParsedPdf, KestrelError> {
    let p = Path::new(path);
    let bytes = fs::read(p).map_err(|error| KestrelError::from_io(&error, Some(p)))?;
    parse_pdf_bytes(&bytes)
}

pub fn merge_pdfs(request: &MergePdfRequest) -> Result<PdfOpResult, KestrelError> {
    if request.input_paths.len() < 2 {
        return Err(KestrelError::invalid_input(
            "Choose at least two PDF files to merge.",
        ));
    }
    if request.input_paths.len() > 200 {
        return Err(KestrelError::invalid_input(
            "At most 200 PDFs can be merged at once.",
        ));
    }
    if request.output_path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose an output PDF path."));
    }
    let mut sources = Vec::new();
    let mut pages = Vec::new();
    for (index, raw) in request.input_paths.iter().enumerate() {
        let parsed = load_source(raw)?;
        for page_id in &parsed.pages {
            pages.push((index, *page_id));
        }
        sources.push(parsed);
    }
    if pages.len() > MAX_PAGES {
        return Err(KestrelError::invalid_input(
            "The merged PDF would exceed 5000 pages.",
        ));
    }
    let selection = PageSelection { pages, sources };
    let output_path = resolve_conflict_path(Path::new(&request.output_path));
    let targets = vec![output_path.to_string_lossy().to_string()];
    let (paths, bytes_written, _) = write_combined(&selection, &targets, None, true, "Merge PDFs")?;
    Ok(PdfOpResult {
        paths,
        pages: selection.pages.len() as u32,
        bytes_written,
        undo_ids: Vec::new(),
    })
}

fn resolve_conflict_path(target: &Path) -> PathBuf {
    if !target.exists() {
        return target.to_path_buf();
    }
    let stem = target
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "document".into());
    let ext = target
        .extension()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "pdf".into());
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    for index in 2..10_000u32 {
        let candidate = parent.join(format!("{stem} ({index}).{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    target.to_path_buf()
}

pub fn split_pdf(
    request: &SplitPdfRequest,
    undo_store: Option<&UndoStore>,
) -> Result<PdfOpResult, KestrelError> {
    let source = load_source(&request.input_path)?;
    let page_count = source.pages.len() as u32;
    let ranges: Vec<PdfPageRange> = if request.ranges.is_empty() {
        (1..=page_count)
            .map(|number| PdfPageRange {
                start: number,
                end: number,
            })
            .collect()
    } else {
        for range in &request.ranges {
            if range.start == 0 || range.end < range.start || range.end > page_count {
                return Err(KestrelError::invalid_input(format!(
                    "Page range {}-{} is outside 1..={page_count}.",
                    range.start, range.end
                )));
            }
        }
        request.ranges.clone()
    };
    let output_dir = if request.output_dir.trim().is_empty() {
        Path::new(&request.input_path)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    } else {
        PathBuf::from(request.output_dir.trim())
    };
    fs::create_dir_all(&output_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(&output_dir)))?;
    let prefix = request
        .name_prefix
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            Path::new(&request.input_path)
                .file_stem()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| "document".into())
        });
    let mut all_paths = Vec::new();
    let mut all_undo = Vec::new();
    let mut total_bytes = 0u64;
    for range in &ranges {
        let mut pages = Vec::new();
        for number in range.start..=range.end {
            pages.push((0usize, source.pages[(number - 1) as usize]));
        }
        let selection = PageSelection {
            pages,
            sources: vec![load_source(&request.input_path)?],
        };
        let label = if range.start == range.end {
            format!("{prefix}-page-{:03}.pdf", range.start)
        } else {
            format!("{prefix}-pages-{}-{}.pdf", range.start, range.end)
        };
        let target = if request.replace {
            output_dir.join(&label)
        } else {
            resolve_conflict_path(&output_dir.join(&label))
        };
        let targets = vec![target.to_string_lossy().to_string()];
        let (paths, bytes, mut undo) = write_combined(
            &selection,
            &targets,
            undo_store,
            request.replace,
            "Split PDF",
        )?;
        all_paths.extend(paths);
        all_undo.append(&mut undo);
        total_bytes += bytes;
    }
    Ok(PdfOpResult {
        paths: all_paths,
        pages: ranges.iter().map(|range| range.end - range.start + 1).sum(),
        bytes_written: total_bytes,
        undo_ids: all_undo,
    })
}

pub fn extract_pdf_pages(
    request: &ExtractPdfPagesRequest,
    undo_store: Option<&UndoStore>,
) -> Result<PdfOpResult, KestrelError> {
    if request.pages.is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose at least one page to extract.",
        ));
    }
    let source = load_source(&request.input_path)?;
    let page_count = source.pages.len();
    let mut pages = Vec::new();
    for number in &request.pages {
        if *number == 0 || *number as usize > page_count {
            return Err(KestrelError::invalid_input(format!(
                "Page {number} is outside 1..={page_count}."
            )));
        }
        pages.push((0usize, source.pages[(*number - 1) as usize]));
    }
    let selection = PageSelection {
        sources: vec![source],
        pages,
    };
    let output_path = if request.output_path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose an output PDF path."));
    } else {
        request.output_path.clone()
    };
    let target = if request.replace {
        output_path
    } else {
        resolve_conflict_path(Path::new(&output_path))
            .to_string_lossy()
            .to_string()
    };
    let (paths, bytes_written, undo_ids) = write_combined(
        &selection,
        &[target],
        undo_store,
        request.replace,
        "Extract PDF pages",
    )?;
    Ok(PdfOpResult {
        paths,
        pages: selection.pages.len() as u32,
        bytes_written,
        undo_ids,
    })
}

fn pdf_escape_text(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('(', "\\(")
        .replace(')', "\\)")
        .replace(['\r', '\n'], " ")
}

fn find_balanced_dict(text: &str, start: usize) -> Option<usize> {
    // `start` points at the opening `<<`.
    let bytes = text.as_bytes();
    let mut depth = 0i32;
    let mut index = start;
    while index + 1 < bytes.len() {
        if bytes[index] == b'<' && bytes[index + 1] == b'<' {
            depth += 1;
            index += 2;
            continue;
        }
        if bytes[index] == b'>' && bytes[index + 1] == b'>' {
            depth -= 1;
            index += 2;
            if depth == 0 {
                return Some(index);
            }
            continue;
        }
        index += 1;
    }
    None
}

/// Adds a text watermark and/or page numbers to an unencrypted PDF.
pub fn mark_pdf(
    request: &MarkPdfRequest,
    undo_store: Option<&UndoStore>,
) -> Result<PdfOpResult, KestrelError> {
    let text = request.text.trim();
    if text.is_empty() && !request.page_numbers {
        return Err(KestrelError::invalid_input(
            "Enter watermark text or enable page numbers.",
        ));
    }
    let mode = if request.mode.is_empty() {
        "copy"
    } else {
        request.mode.as_str()
    };
    if !matches!(mode, "copy" | "replace") {
        return Err(KestrelError::invalid_input("mode must be copy or replace."));
    }
    let source_path = PathBuf::from(&request.input_path);
    let source = load_source(&request.input_path)?;
    let page_count = source.pages.len();
    let output_path = if mode == "replace" {
        source_path.clone()
    } else if request.output_path.trim().is_empty() {
        let stem = source_path
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "document".into());
        let parent = source_path.parent().unwrap_or_else(|| Path::new("."));
        resolve_conflict_path(&parent.join(format!("{stem}-marked.pdf")))
    } else {
        resolve_conflict_path(Path::new(request.output_path.trim()))
    };

    // Start from all objects; add a font object and per-page content streams.
    let mut objects: BTreeMap<u32, PdfObject> = BTreeMap::new();
    let mut max_id = 0u32;
    for (id, obj) in &source.objects {
        max_id = max_id.max(*id);
        objects.insert(*id, obj.clone());
    }
    let font_id = max_id + 1;
    max_id = font_id;
    objects.insert(
        font_id,
        PdfObject {
            dict: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
            stream: None,
        },
    );
    let contents_re = Regex::new(r"/Contents\s+(\d+\s+\d+\s+R|\[\s*[^\]]*\])").expect("contents");
    for (page_index, page_id) in source.pages.iter().enumerate() {
        let page_obj = objects
            .get(page_id)
            .ok_or_else(|| KestrelError::internal("Page object missing."))?
            .clone();
        let _ = &page_obj;
        let original_page = page_obj.dict_str();
        let (width, height) = parse_media_box(&original_page).unwrap_or((612.0, 792.0));
        let mut content = String::new();
        if !text.is_empty() {
            let escaped = pdf_escape_text(text);
            if request.diagonal {
                let font_size = (width.min(height) / 10.0).clamp(18.0, 72.0);
                let x = width * 0.12;
                let y = height * 0.3;
                content.push_str(&format!(
                    "q 0.72 0.72 0.72 rg BT /KESTRELF {font_size:.1} Tf 0.7071 0.7071 -0.7071 0.7071 {x:.1} {y:.1} Tm ({escaped}) Tj ET Q\n"
                ));
            } else {
                let font_size = 36.0;
                let approx_width = escaped.len() as f32 * font_size * 0.5;
                let x = ((width - approx_width) / 2.0).max(12.0);
                let y = (height - 72.0).max(12.0);
                content.push_str(&format!(
                    "q 0.72 0.72 0.72 rg BT /KESTRELF {font_size:.1} Tf {x:.1} {y:.1} Td ({escaped}) Tj ET Q\n"
                ));
            }
        }
        if request.page_numbers {
            let label = format!("Page {} of {}", page_index + 1, page_count);
            let approx_width = label.len() as f32 * 10.0 * 0.5;
            let x = ((width - approx_width) / 2.0).max(12.0);
            content.push_str(&format!(
                "q 0.25 0.25 0.25 rg BT /KESTRELF 10 Tf {x:.1} 24 Td ({}) Tj ET Q\n",
                pdf_escape_text(&label)
            ));
        }
        let content_id = max_id + 1;
        max_id = content_id;
        objects.insert(
            content_id,
            PdfObject {
                dict: format!("<< /Length {} >>", content.len()).into_bytes(),
                stream: Some(content.into_bytes()),
            },
        );
        let Some(cap) = contents_re.captures(&original_page) else {
            return Err(KestrelError::unsupported(
                "This PDF page has no direct /Contents entry; PDF markup is not supported for it.",
            ));
        };
        let old_contents = cap[1].to_string();
        let mut rebuilt = contents_re
            .replace(
                &original_page,
                format!("/Contents [{old_contents} {content_id} 0 R]").as_str(),
            )
            .to_string();
        rebuilt = inject_pdf_font_resource(&rebuilt, font_id)?;
        objects.insert(
            *page_id,
            PdfObject {
                dict: rebuilt.into_bytes(),
                stream: None,
            },
        );
    }
    let updated = ParsedPdf {
        objects,
        pages: source.pages.clone(),
    };
    let bytes = serialize_parsed(&updated, &source.pages)?;
    let target = output_path.to_string_lossy().to_string();
    let mut undo_ids = Vec::new();
    if mode == "replace" {
        if let Some(store) = undo_store {
            if let Some(id) = store.replace_file(&output_path, &bytes, "PDF markup")? {
                undo_ids.push(id);
            }
        } else {
            write_atomic(&output_path, &bytes)?;
        }
    } else if let Some(store) = undo_store {
        if let Some(id) = store.replace_file(&output_path, &bytes, "PDF markup")? {
            undo_ids.push(id);
        } else {
            let id = store.record_created(vec![target.clone()], "PDF markup")?;
            undo_ids.push(id);
        }
    } else {
        write_atomic(&output_path, &bytes)?;
    }
    Ok(PdfOpResult {
        paths: vec![target],
        pages: page_count as u32,
        bytes_written: bytes.len() as u64,
        undo_ids,
    })
}

fn inject_pdf_font_resource(page_dict: &str, font_id: u32) -> Result<String, KestrelError> {
    let resources_key = "/Resources";
    let Some(res_pos) = page_dict.find(resources_key) else {
        return Err(KestrelError::unsupported(
            "This PDF stores page resources indirectly; PDF markup is not supported for it.",
        ));
    };
    let after_key = res_pos + resources_key.len();
    let Some(offset) = page_dict[after_key..].find("<<") else {
        return Err(KestrelError::unsupported(
            "This PDF uses inherited page resources; PDF markup is not supported for it.",
        ));
    };
    let dict_start = after_key + offset;
    let Some(dict_end) = find_balanced_dict(page_dict, dict_start) else {
        return Err(KestrelError::unsupported(
            "This PDF has an unsupported resource dictionary layout.",
        ));
    };
    let resources_slice = &page_dict[dict_start..dict_end];
    let mut out = page_dict.to_string();
    if let Some(font_pos) = resources_slice.find("/Font") {
        let abs_font = dict_start + font_pos;
        let after_font_key = abs_font + "/Font".len();
        let Some(font_offset) = out[after_font_key..dict_end].find("<<") else {
            return Err(KestrelError::unsupported(
                "This PDF references its font dictionary indirectly; PDF markup is not supported for it.",
            ));
        };
        let font_start = after_font_key + font_offset;
        let Some(font_end) = find_balanced_dict(&out, font_start) else {
            return Err(KestrelError::unsupported(
                "This PDF has an invalid font dictionary.",
            ));
        };
        out.insert_str(font_end - 2, &format!("/KESTRELF {font_id} 0 R "));
    } else {
        out.insert_str(
            dict_end - 2,
            &format!("/Font << /KESTRELF {font_id} 0 R >> "),
        );
    }
    Ok(out)
}

fn parse_media_box(dict: &str) -> Option<(f32, f32)> {
    let re =
        Regex::new(r"/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]").ok()?;
    let cap = re.captures(dict)?;
    let x0: f32 = cap[1].parse().ok()?;
    let y0: f32 = cap[2].parse().ok()?;
    let x1: f32 = cap[3].parse().ok()?;
    let y1: f32 = cap[4].parse().ok()?;
    Some(((x1 - x0).abs(), (y1 - y0).abs()))
}

fn serialize_parsed(parsed: &ParsedPdf, pages: &[u32]) -> Result<Vec<u8>, KestrelError> {
    // Strip page-tree objects (catalog + /Pages nodes) and rebuild them with
    // new ids 1 and 2. Referenced page ids in pages keep their numbers, which
    // keeps the watermark path simple; remap any collision with 1/2 by
    // renumbering if needed.
    let pages_type_re = Regex::new(r"/Type\s*/Pages\b").expect("pages type");
    let parent_re = Regex::new(r"/Parent\s+\d+\s+\d+\s+R").expect("parent");
    let mut next_id = parsed
        .objects
        .keys()
        .copied()
        .max()
        .unwrap_or(0)
        .saturating_add(1);
    let mut map: BTreeMap<u32, u32> = BTreeMap::new();
    for (id, obj) in &parsed.objects {
        let text = obj.dict_str();
        let is_catalog = text.contains("/Type") && text.contains("/Catalog");
        let is_pages = pages_type_re.is_match(&text);
        if is_catalog || is_pages || *id == 1 || *id == 2 {
            let new_id = next_id;
            next_id += 1;
            map.insert(*id, new_id);
        } else {
            map.insert(*id, *id);
        }
    }
    let catalog_new = map
        .iter()
        .find(|(old, _)| {
            parsed
                .objects
                .get(old)
                .map(|obj| {
                    let text = obj.dict_str();
                    text.contains("/Type") && text.contains("/Catalog")
                })
                .unwrap_or(false)
        })
        .map(|(_, new)| *new)
        .unwrap_or(next_id);
    let ref_re = ref_regex();
    let rewrite = |text: &str| -> String {
        ref_re
            .replace_all(text, |capture: &regex::Captures| {
                let old: u32 = capture[1].parse().unwrap_or(0);
                match map.get(&old) {
                    Some(new_id) => format!("{new_id} 0 R"),
                    None => capture[0].to_string(),
                }
            })
            .to_string()
    };

    let mut out: Vec<u8> = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let max_new = next_id.saturating_add(1);
    let mut offsets = vec![0usize; max_new as usize + 1];
    let mut start_object = |out: &mut Vec<u8>, number: u32| {
        if (number as usize) < offsets.len() {
            offsets[number as usize] = out.len();
        }
        out.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
    };
    start_object(&mut out, 1);
    out.extend_from_slice(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    let _ = catalog_new;
    start_object(&mut out, 2);
    let kids: Vec<String> = pages.iter().map(|id| format!("{} 0 R", map[id])).collect();
    out.extend_from_slice(
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>\nendobj\n",
            kids.join(" "),
            pages.len()
        )
        .as_bytes(),
    );
    for (old_id, obj) in &parsed.objects {
        let text = obj.dict_str();
        let is_catalog = text.contains("/Type") && text.contains("/Catalog");
        let is_pages = pages_type_re.is_match(&text);
        if is_catalog || is_pages {
            continue;
        }
        // Pages must point at the new pages root 2.
        let mut dict = if pages.contains(old_id) {
            parent_re.replace_all(&text, "/Parent 2 0 R").to_string()
        } else {
            text
        };
        if pages.contains(old_id) && !dict.contains("/Parent") {
            if let Some(pos) = dict.rfind(">>") {
                dict.insert_str(pos, "/Parent 2 0 R ");
            }
        }
        dict = rewrite(&dict);
        let new_id = map[old_id];
        start_object(&mut out, new_id);
        out.extend_from_slice(dict.trim().as_bytes());
        if let Some(stream) = &obj.stream {
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(stream);
            out.extend_from_slice(b"\nendstream\n");
        }
        out.extend_from_slice(b"\nendobj\n");
    }
    // Ensure serialized object map matches expected new ids; if old_catalog or
    // pages id collided (1/2 existed), those were remapped above, so any
    // references to them are updated by rewrite().
    let xref_offset = out.len();
    let max_written = offsets
        .iter()
        .enumerate()
        .skip(1)
        .map(|(index, _)| index as u32)
        .max()
        .unwrap_or(2)
        .max(2);
    out.extend_from_slice(format!("xref\n0 {}\n", max_written + 1).as_bytes());
    out.extend_from_slice(b"0000000000 65535 f \n");
    for number in 1..=max_written {
        let offset = offsets.get(number as usize).copied().unwrap_or(0);
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            max_written + 1
        )
        .as_bytes(),
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a minimal multi-page text PDF compatible with our parser.
    fn make_test_pdf(path: &Path, titles: &[&str]) {
        let mut out: Vec<u8> = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
        let count = titles.len();
        let total_objects = 3 + count * 2; // catalog, pages, font + page/content pairs
        let mut offsets = vec![0usize; total_objects + 1];
        let mut start = |out: &mut Vec<u8>, number: usize| {
            offsets[number] = out.len();
            out.extend_from_slice(format!("{number} 0 obj\n").as_bytes());
        };
        start(&mut out, 1);
        out.extend_from_slice(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        start(&mut out, 2);
        let kids: Vec<String> = (0..count)
            .map(|index| format!("{} 0 R", 4 + index * 2))
            .collect();
        out.extend_from_slice(
            format!(
                "<< /Type /Pages /Kids [{}] /Count {count} >>\nendobj\n",
                kids.join(" ")
            )
            .as_bytes(),
        );
        start(&mut out, 3);
        out.extend_from_slice(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
        for (index, title) in titles.iter().enumerate() {
            let page_id = 4 + index * 2;
            let content_id = page_id + 1;
            start(&mut out, page_id);
            out.extend_from_slice(
                format!(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n"
                )
                .as_bytes(),
            );
            let stream = format!("BT /F1 24 Tf 72 700 Td ({title}) Tj ET");
            start(&mut out, content_id);
            out.extend_from_slice(
                format!(
                    "<< /Length {} >>\nstream\n{}\nendstream\nendobj\n",
                    stream.len(),
                    stream
                )
                .as_bytes(),
            );
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n", total_objects + 1).as_bytes());
        out.extend_from_slice(b"0000000000 65535 f \n");
        for offset in offsets.iter().skip(1) {
            out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                total_objects + 1
            )
            .as_bytes(),
        );
        fs::write(path, out).unwrap();
    }

    #[test]
    fn merge_split_extract_and_page_count() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.pdf");
        let b = dir.path().join("b.pdf");
        make_test_pdf(&a, &["Alpha", "Beta"]);
        make_test_pdf(&b, &["Gamma"]);
        assert_eq!(pdf_page_count(&a.to_string_lossy()).unwrap(), 2);
        assert_eq!(pdf_page_count(&b.to_string_lossy()).unwrap(), 1);

        let merged = dir.path().join("merged.pdf");
        let result = merge_pdfs(&MergePdfRequest {
            input_paths: vec![
                a.to_string_lossy().to_string(),
                b.to_string_lossy().to_string(),
            ],
            output_path: merged.to_string_lossy().to_string(),
        })
        .unwrap();
        assert_eq!(result.pages, 3);
        assert_eq!(pdf_page_count(&merged.to_string_lossy()).unwrap(), 3);
        let merged_bytes = fs::read(&merged).unwrap();
        let text = String::from_utf8_lossy(&merged_bytes);
        assert!(text.contains("Alpha"));
        assert!(text.contains("Gamma"));
        // Reparsed output should be valid.
        let reparsed = parse_pdf_bytes(&fs::read(&merged).unwrap()).unwrap();
        assert_eq!(reparsed.pages.len(), 3);

        let extract = dir.path().join("extract.pdf");
        let result = extract_pdf_pages(
            &ExtractPdfPagesRequest {
                input_path: merged.to_string_lossy().to_string(),
                output_path: extract.to_string_lossy().to_string(),
                pages: vec![3, 1],
                replace: false,
            },
            None,
        )
        .unwrap();
        assert_eq!(result.pages, 2);
        assert_eq!(pdf_page_count(&extract.to_string_lossy()).unwrap(), 2);
        let extract_bytes = fs::read(&extract).unwrap();
        let reparsed_extract = parse_pdf_bytes(&extract_bytes).unwrap();
        let page_contents: Vec<String> = reparsed_extract
            .pages
            .iter()
            .map(|page_id| {
                let page_text = reparsed_extract.objects[page_id].dict_str();
                let contents = parse_ref_after_key(&page_text, "/Contents")
                    .map(|(id, _)| id)
                    .or_else(|| {
                        Regex::new(r"/Contents\s*\[\s*(\d+)\s+\d+\s+R")
                            .ok()
                            .and_then(|re| re.captures(&page_text))
                            .and_then(|cap| cap[1].parse::<u32>().ok())
                    })
                    .unwrap();
                let stream = reparsed_extract.objects[&contents]
                    .stream
                    .as_ref()
                    .cloned()
                    .unwrap_or_default();
                String::from_utf8_lossy(&stream).to_string()
            })
            .collect();
        assert!(page_contents[0].contains("Gamma"), "{page_contents:?}");
        assert!(page_contents[1].contains("Alpha"), "{page_contents:?}");

        let split_dir = dir.path().join("split");
        let result = split_pdf(
            &SplitPdfRequest {
                input_path: merged.to_string_lossy().to_string(),
                output_dir: split_dir.to_string_lossy().to_string(),
                name_prefix: Some("out".into()),
                ranges: vec![
                    PdfPageRange { start: 1, end: 2 },
                    PdfPageRange { start: 3, end: 3 },
                ],
                replace: false,
            },
            None,
        )
        .unwrap();
        assert_eq!(result.paths.len(), 2);
        assert_eq!(result.pages, 3);
        assert!(result.paths[0].ends_with("out-pages-1-2.pdf"));
        assert!(result.paths[1].ends_with("out-page-003.pdf"));
        assert_eq!(pdf_page_count(&result.paths[0]).unwrap(), 2);
    }

    #[test]
    fn mark_pdf_adds_watermark_and_page_numbers_with_undo() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("doc.pdf");
        make_test_pdf(&source, &["One", "Two"]);
        let store = UndoStore::new(dir.path().join("undo"));
        let output = dir.path().join("marked.pdf");
        let result = mark_pdf(
            &MarkPdfRequest {
                input_path: source.to_string_lossy().to_string(),
                output_path: output.to_string_lossy().to_string(),
                text: "CONFIDENTIAL".into(),
                page_numbers: true,
                mode: "copy".into(),
                diagonal: true,
            },
            Some(&store),
        )
        .unwrap();
        assert_eq!(result.pages, 2);
        assert_eq!(result.paths[0], output.to_string_lossy());
        let bytes = fs::read(&output).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("CONFIDENTIAL"));
        assert!(text.contains("Page 1 of 2"));
        assert!(text.contains("Page 2 of 2"));
        assert_eq!(pdf_page_count(&output.to_string_lossy()).unwrap(), 2);
        assert!(source.exists(), "copy mode keeps original");

        // Replace mode creates an undo record that restores exact bytes.
        let original = fs::read(&source).unwrap();
        let replace_result = mark_pdf(
            &MarkPdfRequest {
                input_path: source.to_string_lossy().to_string(),
                output_path: String::new(),
                text: "DRAFT".into(),
                page_numbers: false,
                mode: "replace".into(),
                diagonal: false,
            },
            Some(&store),
        )
        .unwrap();
        assert_ne!(fs::read(&source).unwrap(), original);
        let undo_id = replace_result.undo_ids.first().unwrap();
        store.undo(undo_id).unwrap();
        assert_eq!(fs::read(&source).unwrap(), original);

        assert!(mark_pdf(
            &MarkPdfRequest {
                input_path: source.to_string_lossy().to_string(),
                output_path: String::new(),
                text: "  ".into(),
                page_numbers: false,
                mode: "copy".into(),
                diagonal: false,
            },
            None
        )
        .is_err());
    }
}
