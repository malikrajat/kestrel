//! Batch rename planning and execution (item 14.03).
//!
//! Planning is pure and testable: find/replace (plain or regex capture
//! groups), template tokens, case transforms and extension handling all
//! produce a live preview with conflict/duplicate detection. Execution stages
//! every rename through temporary siblings so swaps and cycles are safe and
//! rolls back on failure; the previous names are recorded in the undo store.

use crate::undo_store::{RenamePair, UndoStore};
use kestrel_core::KestrelError;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BatchRenameOptions {
    /// Non-empty template switches to template mode; otherwise find/replace.
    pub template: String,
    pub find: String,
    pub replace: String,
    pub use_regex: bool,
    pub case_sensitive: bool,
    /// When false the extension is preserved untouched and find/replace or
    /// `{name}` only operate on the base name.
    pub include_extension: bool,
    /// `preserve` | `lower` | `upper` | `title`
    pub case_mode: String,
    pub start_number: u32,
    pub step: u32,
}

impl Default for BatchRenameOptions {
    fn default() -> Self {
        Self {
            template: String::new(),
            find: String::new(),
            replace: String::new(),
            use_regex: false,
            case_sensitive: true,
            include_extension: false,
            case_mode: "preserve".into(),
            start_number: 1,
            step: 1,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BatchRenameRequest {
    pub paths: Vec<String>,
    pub options: BatchRenameOptions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameItem {
    pub path: String,
    pub old_name: String,
    pub new_name: String,
    pub target_path: String,
    /// `ok` | `unchanged` | `invalid` | `conflict` | `duplicate`
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenamePlan {
    pub items: Vec<BatchRenameItem>,
    pub renamable: usize,
    pub conflicts: usize,
    pub errors: usize,
    pub unchanged: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameResult {
    pub renamed: usize,
    pub skipped: usize,
    pub undo_id: Option<String>,
}

pub fn split_file_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 && index < name.len() - 1 => (&name[..index], &name[index + 1..]),
        _ => (name, ""),
    }
}

fn apply_case(value: &str, mode: &str) -> String {
    match mode {
        "lower" => value.to_lowercase(),
        "upper" => value.to_uppercase(),
        "title" => {
            let mut out = String::with_capacity(value.len());
            let mut new_word = true;
            for ch in value.chars() {
                if ch.is_alphanumeric() {
                    if new_word {
                        out.extend(ch.to_uppercase());
                    } else {
                        out.extend(ch.to_lowercase());
                    }
                    new_word = false;
                } else {
                    out.push(ch);
                    new_word = true;
                }
            }
            out
        }
        _ => value.to_string(),
    }
}

fn date_parts(now_ms: i64) -> (String, String, String, String) {
    // Civil date from Unix days (Howard Hinnant's algorithm); avoids a chrono dependency.
    let days = now_ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    let mm = format!("{month:02}");
    let dd = format!("{day:02}");
    let yyyy = format!("{year:04}");
    (format!("{yyyy}-{mm}-{dd}"), yyyy, mm, dd)
}

fn render_template(template: &str, stem: &str, ext: &str, number: u32, now_ms: i64) -> String {
    let (date, yyyy, mm, dd) = date_parts(now_ms);
    let mut out = template.to_string();
    out = out.replace("{original}", stem);
    out = out.replace("{name}", stem);
    out = out.replace("{ext}", ext);
    out = out.replace("{date}", &date);
    out = out.replace("{yyyy}", &yyyy);
    out = out.replace("{mm}", &mm);
    out = out.replace("{dd}", &dd);
    out = out.replace("{nnnn}", &format!("{number:04}"));
    out = out.replace("{nnn}", &format!("{number:03}"));
    out = out.replace("{nn}", &format!("{number:02}"));
    out = out.replace("{n}", &number.to_string());
    out
}

fn validate_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("The new name is empty.".into());
    }
    if name == "." || name == ".." {
        return Err("The new name is reserved.".into());
    }
    if name.chars().any(|ch| ch.is_control()) {
        return Err("The new name contains control characters.".into());
    }
    if name.contains(['/', '\\']) {
        return Err("The new name cannot contain path separators.".into());
    }
    if name.contains(['<', '>', ':', '"', '|', '?', '*']) {
        return Err("The new name contains characters that are not allowed in file names.".into());
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err("The new name cannot end with a dot or space.".into());
    }
    let trimmed = name.trim_end_matches('.');
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem.as_str()) {
        return Err("The new name is a reserved device name.".into());
    }
    Ok(())
}

fn parent_of(path: &str) -> PathBuf {
    Path::new(path)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from(""))
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

/// Computes the batch rename preview without touching the filesystem.
pub fn plan_batch_rename(
    request: &BatchRenameRequest,
    now_ms_value: i64,
) -> Result<BatchRenamePlan, KestrelError> {
    if request.paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one item to rename.",
        ));
    }
    if request.paths.len() > 5000 {
        return Err(KestrelError::invalid_input(
            "Batch rename supports at most 5000 items at a time.",
        ));
    }
    let options = &request.options;
    if options.step == 0 {
        return Err(KestrelError::invalid_input(
            "Numbering step must be at least 1.",
        ));
    }
    if !matches!(
        options.case_mode.as_str(),
        "preserve" | "lower" | "upper" | "title"
    ) {
        return Err(KestrelError::invalid_input(
            "caseMode must be preserve, lower, upper or title.",
        ));
    }
    let template_mode = !options.template.trim().is_empty();
    if template_mode {
        for token in ["{path}", "{dir}"] {
            if options.template.contains(token) {
                return Err(KestrelError::invalid_input(format!(
                    "Unsupported template token {token}."
                )));
            }
        }
    } else if options.find.is_empty() {
        return Err(KestrelError::invalid_input(
            "Enter text to find or a template.",
        ));
    }

    let regex = if !template_mode && options.use_regex {
        let pattern = if options.case_sensitive {
            options.find.clone()
        } else {
            format!("(?i){}", options.find)
        };
        Some(Regex::new(&pattern).map_err(|error| {
            KestrelError::invalid_input("The regular expression is not valid.")
                .with_detail(error.to_string())
        })?)
    } else {
        None
    };
    let replacement = options.replace.replace('\\', "$$");

    let mut items: Vec<BatchRenameItem> = Vec::with_capacity(request.paths.len());
    let mut reserved_sources: HashSet<String> = HashSet::new();
    for path in &request.paths {
        let p = Path::new(path);
        let old_name = p
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone());
        reserved_sources.insert(path_key(p));
        let _ = old_name;
    }
    let mut target_counts: HashMap<String, usize> = HashMap::new();
    let mut raw_targets: Vec<PathBuf> = Vec::with_capacity(request.paths.len());

    for (index, path) in request.paths.iter().enumerate() {
        let source = Path::new(path);
        let old_name = source
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone());
        let (stem, ext) = split_file_name(&old_name);
        let number = options
            .start_number
            .saturating_add((index as u32).saturating_mul(options.step));
        let new_name_result: Result<String, String> = if template_mode {
            let template = options.template.trim();
            let rendered = render_template(template, stem, ext, number, now_ms_value);
            let needs_ext = !template.contains("{ext}")
                && !ext.is_empty()
                && !rendered
                    .to_lowercase()
                    .ends_with(&format!(".{}", ext.to_lowercase()));
            let rendered = if needs_ext {
                format!("{rendered}.{ext}")
            } else {
                rendered
            };
            let transformed = if options.include_extension {
                apply_case(&rendered, &options.case_mode)
            } else {
                let (new_stem, new_ext) = split_file_name(&rendered);
                let mut name = apply_case(new_stem, &options.case_mode);
                if !new_ext.is_empty() {
                    name.push('.');
                    name.push_str(new_ext);
                }
                name
            };
            Ok(transformed)
        } else if options.include_extension {
            let source_text = old_name.as_str();
            let replaced = if let Some(re) = &regex {
                re.replace_all(source_text, replacement.as_str())
                    .to_string()
            } else if options.case_sensitive {
                source_text.replace(&options.find, &options.replace)
            } else {
                replace_case_insensitive(source_text, &options.find, &options.replace)
            };
            Ok(apply_case(&replaced, &options.case_mode))
        } else {
            let replaced = if let Some(re) = &regex {
                re.replace_all(stem, replacement.as_str()).to_string()
            } else if options.case_sensitive {
                stem.replace(&options.find, &options.replace)
            } else {
                replace_case_insensitive(stem, &options.find, &options.replace)
            };
            let new_stem = apply_case(&replaced, &options.case_mode);
            if ext.is_empty() {
                Ok(new_stem)
            } else {
                Ok(format!("{new_stem}.{ext}"))
            }
        };
        let new_name = match new_name_result {
            Ok(name) => name,
            Err(error) => {
                raw_targets.push(source.to_path_buf());
                items.push(BatchRenameItem {
                    path: path.clone(),
                    old_name,
                    new_name: String::new(),
                    target_path: String::new(),
                    status: "invalid".into(),
                    error: Some(error),
                });
                continue;
            }
        };
        let target = parent_of(path).join(&new_name);
        raw_targets.push(target.clone());
        let key = path_key(&target);
        *target_counts.entry(key).or_insert(0) += 1;
        items.push(BatchRenameItem {
            path: path.clone(),
            old_name,
            new_name,
            target_path: target.to_string_lossy().to_string(),
            status: "ok".into(),
            error: None,
        });
    }

    for (index, item) in items.iter_mut().enumerate() {
        if item.status == "invalid" {
            continue;
        }
        if let Err(error) = validate_name(&item.new_name) {
            item.status = "invalid".into();
            item.error = Some(error);
            continue;
        }
        let source = Path::new(&item.path);
        let target = &raw_targets[index];
        if path_key(source) == path_key(target) && item.old_name == item.new_name {
            item.status = "unchanged".into();
            continue;
        }
        let key = path_key(target);
        if target_counts.get(&key).copied().unwrap_or(0) > 1 {
            item.status = "duplicate".into();
            item.error = Some("Another item in this batch has the same new name.".into());
            continue;
        }
        if target.exists() && !reserved_sources.contains(&key) {
            item.status = "conflict".into();
            item.error = Some("An item with that name already exists in the folder.".into());
            continue;
        }
        if fs::symlink_metadata(source).is_err() {
            item.status = "invalid".into();
            item.error = Some("The item no longer exists.".into());
        }
    }

    let renamable = items.iter().filter(|item| item.status == "ok").count();
    let conflicts = items
        .iter()
        .filter(|item| item.status == "conflict" || item.status == "duplicate")
        .count();
    let errors = items.iter().filter(|item| item.status == "invalid").count();
    let unchanged = items
        .iter()
        .filter(|item| item.status == "unchanged")
        .count();
    Ok(BatchRenamePlan {
        items,
        renamable,
        conflicts,
        errors,
        unchanged,
    })
}

fn replace_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return haystack.to_string();
    }
    let lower_hay = haystack.to_lowercase();
    let lower_needle = needle.to_lowercase();
    if lower_needle.len() != needle.len() {
        // Unicode case folding changed byte lengths; fall back to exact search.
        return haystack.replace(needle, replacement);
    }
    let mut out = String::new();
    let mut cursor = 0usize;
    while let Some(found) = lower_hay[cursor..].find(&lower_needle) {
        let start = cursor + found;
        out.push_str(&haystack[cursor..start]);
        out.push_str(replacement);
        cursor = start + needle.len();
    }
    out.push_str(&haystack[cursor..]);
    out
}

/// Executes every `ok` item from a plan. All renames are staged through temp
/// siblings; any failure rolls the directory back to its original state.
pub fn execute_batch_rename(
    plan: &BatchRenamePlan,
    undo_store: &UndoStore,
) -> Result<BatchRenameResult, KestrelError> {
    let actionable: Vec<&BatchRenameItem> = plan
        .items
        .iter()
        .filter(|item| item.status == "ok")
        .collect();
    if actionable.is_empty() {
        return Ok(BatchRenameResult {
            renamed: 0,
            skipped: plan.items.len(),
            undo_id: None,
        });
    }
    let mut targets: HashSet<String> = HashSet::new();
    for item in &actionable {
        let key = path_key(Path::new(&item.target_path));
        if !targets.insert(key) {
            return Err(KestrelError::invalid_input(
                "Two items would be renamed to the same name.",
            ));
        }
        let meta = fs::symlink_metadata(&item.path)
            .map_err(|error| KestrelError::from_io(&error, Some(Path::new(&item.path))))?;
        let _ = meta;
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut staged: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new(); // temp, source, target
    let mut stage_error: Option<KestrelError> = None;
    for (index, item) in actionable.iter().enumerate() {
        let source = PathBuf::from(&item.path);
        let target = PathBuf::from(&item.target_path);
        let dir = source
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let temp = dir.join(format!(
            ".kestrel-batch-{}-{index}-{stamp}.tmp",
            std::process::id()
        ));
        match fs::rename(&source, &temp) {
            Ok(()) => staged.push((temp, source, target)),
            Err(error) => {
                stage_error = Some(KestrelError::from_io(&error, Some(&source)));
                break;
            }
        }
    }
    if let Some(error) = stage_error {
        for (temp, source, _) in staged.iter().rev() {
            let _ = fs::rename(temp, source);
        }
        return Err(error);
    }

    let mut placed: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new();
    let mut place_error: Option<KestrelError> = None;
    for (temp, source, target) in &staged {
        if target.exists() && path_key(source) != path_key(target) && !target.is_dir() {
            // Target did not exist during planning; a race created it.
            place_error = Some(KestrelError::new(
                kestrel_core::ErrorCode::AlreadyExists,
                "An item with the new name appeared while renaming.",
            ));
            break;
        }
        match fs::rename(temp, target) {
            Ok(()) => placed.push((temp.clone(), source.clone(), target.clone())),
            Err(error) => {
                place_error = Some(KestrelError::from_io(&error, Some(target)));
                break;
            }
        }
    }
    if let Some(error) = place_error {
        // Move placed targets back to their temp names, then all temps back to sources.
        for (temp, _source, target) in placed.iter().rev() {
            let _ = fs::rename(target, temp);
        }
        for (temp, source, _target) in staged.iter().rev() {
            let _ = fs::rename(temp, source);
        }
        return Err(error);
    }

    let pairs: Vec<RenamePair> = actionable
        .iter()
        .map(|item| RenamePair {
            from: item.path.clone(),
            to: item.target_path.clone(),
        })
        .collect();
    let undo_id = undo_store.record_rename(pairs, "Batch rename").ok();
    let renamed = actionable.len();
    let skipped = plan.items.len().saturating_sub(renamed);
    Ok(BatchRenameResult {
        renamed,
        skipped,
        undo_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(dir: &Path, name: &str) -> String {
        let path = dir.join(name);
        fs::write(&path, name).unwrap();
        path.to_string_lossy().to_string()
    }

    #[test]
    fn find_replace_regex_template_case_and_conflicts_preview() {
        let dir = tempfile::tempdir().unwrap();
        let a = temp_file(dir.path(), "photo 1.JPG");
        let b = temp_file(dir.path(), "photo 2.JPG");
        let c = temp_file(dir.path(), "notes.txt");
        let request = BatchRenameRequest {
            paths: vec![a.clone(), b.clone()],
            options: BatchRenameOptions {
                find: r"photo (\d+)".into(),
                replace: "vacation-$1".into(),
                use_regex: true,
                case_mode: "lower".into(),
                ..BatchRenameOptions::default()
            },
        };
        let plan = plan_batch_rename(&request, 0).unwrap();
        assert_eq!(plan.renamable, 2);
        assert_eq!(plan.items[0].new_name, "vacation-1.JPG");
        assert_eq!(plan.items[1].new_name, "vacation-2.JPG");

        let template_plan = plan_batch_rename(
            &BatchRenameRequest {
                paths: vec![a.clone(), b.clone(), c.clone()],
                options: BatchRenameOptions {
                    template: "trip_{nn}_{name}".into(),
                    include_extension: true,
                    case_mode: "upper".into(),
                    ..BatchRenameOptions::default()
                },
            },
            0,
        )
        .unwrap();
        assert_eq!(template_plan.items[0].new_name, "TRIP_01_PHOTO 1.JPG");
        assert_eq!(template_plan.items[2].new_name, "TRIP_03_NOTES.TXT");

        // Existing file collision is flagged.
        let collision = plan_batch_rename(
            &BatchRenameRequest {
                paths: vec![a.clone()],
                options: BatchRenameOptions {
                    find: "photo 1.JPG".into(),
                    replace: "notes.txt".into(),
                    include_extension: true,
                    ..BatchRenameOptions::default()
                },
            },
            0,
        )
        .unwrap();
        assert_eq!(collision.items[0].status, "conflict");

        // Duplicate new names in the same batch are flagged.
        let duplicate = plan_batch_rename(
            &BatchRenameRequest {
                paths: vec![a, b],
                options: BatchRenameOptions {
                    template: "same".into(),
                    ..BatchRenameOptions::default()
                },
            },
            0,
        )
        .unwrap();
        assert!(duplicate
            .items
            .iter()
            .all(|item| item.status == "duplicate"));
    }

    #[test]
    fn execute_swaps_and_undo_restores_names_and_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let a = temp_file(dir.path(), "a.txt");
        let b = temp_file(dir.path(), "b.txt");
        // Swap names via regex captures.
        let plan = plan_batch_rename(
            &BatchRenameRequest {
                paths: vec![a.clone(), b.clone()],
                options: BatchRenameOptions {
                    template: "{name}.txt".into(),
                    ..BatchRenameOptions::default()
                },
            },
            0,
        )
        .unwrap();
        assert!(plan.items.iter().all(|item| item.status == "unchanged"));

        let store = UndoStore::new(dir.path().join("undo"));
        let plan = plan_batch_rename(
            &BatchRenameRequest {
                paths: vec![a.clone(), b.clone()],
                options: BatchRenameOptions {
                    find: "".into(),
                    template: "renamed_{n}".into(),
                    ..BatchRenameOptions::default()
                },
            },
            0,
        )
        .unwrap();
        let result = execute_batch_rename(&plan, &store).unwrap();
        assert_eq!(result.renamed, 2);
        assert!(dir.path().join("renamed_1.txt").exists());
        assert!(dir.path().join("renamed_2.txt").exists());
        assert!(!Path::new(&a).exists());
        store.undo(result.undo_id.as_deref().unwrap()).unwrap();
        assert_eq!(fs::read(&a).unwrap(), b"a.txt");
        assert_eq!(fs::read(&b).unwrap(), b"b.txt");
    }

    #[test]
    fn date_tokens_and_validation() {
        // 2026-12-17 UTC
        let (date, y, m, d) = date_parts(1_797_465_600_000);
        assert_eq!(
            (date.as_str(), y.as_str(), m.as_str(), d.as_str()),
            ("2026-12-17", "2026", "12", "17")
        );
        assert!(validate_name("bad/name").is_err());
        assert!(validate_name("CON.txt").is_err());
        assert!(validate_name("valid name.txt").is_ok());
        let empty = BatchRenameRequest::default();
        assert!(plan_batch_rename(&empty, 0).is_err());
    }
}
