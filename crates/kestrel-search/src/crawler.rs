//! Background crawler and cancellable live (unindexed) search (items 8.01,
//! 8.06). Keeps the filesystem walking logic Tauri-free and testable.

use crate::extract::{content_kind_hint, extract_content};
use crate::index::{
    extension_of, file_name, parent_folder, path_key, snippet_for, sort_result_items, IndexedFile,
    ScopeRoot, SearchIndex, SearchResultItem,
};
use crate::query::{
    classify_kind, collect_highlight_terms, fold, matches_row, EvalContext, Expr, MatchRow,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const MAX_WALK_DEPTH: usize = 64;

#[derive(Debug, Clone, Default)]
pub struct CrawlEnrichment {
    pub identity_key: String,
    pub tags: Vec<String>,
    pub comment: String,
    pub metadata_json: String,
    /// MIME type from metadata extraction (avoids re-parsing metadata_json).
    pub mime: Option<String>,
    pub hidden: bool,
    pub system: bool,
    pub hidden_known: bool,
}

#[derive(Debug, Clone, Default)]
pub struct LiveEnrichment {
    pub identity_key: String,
    pub tags: Vec<String>,
    pub comment: String,
    pub mime: Option<String>,
    pub kind_label: Option<String>,
    pub metadata_json: String,
    pub hidden: Option<bool>,
    pub system: bool,
    pub taken_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CrawlProgress {
    pub scanned: u64,
    pub indexed: u64,
    pub current_path: String,
    pub phase: String,
}

#[derive(Debug, Clone)]
pub struct CrawlOptions {
    pub root: PathBuf,
    pub location_key: String,
    pub exclusions: Vec<String>,
    /// Additional absolute directories to always skip (app config/data/cache).
    pub app_dirs: Vec<PathBuf>,
    pub content_indexing: bool,
    pub include_hidden: bool,
    pub include_system: bool,
    pub power_saving: bool,
    pub batch_size: usize,
}

pub struct CrawlCallbacks<'a> {
    pub enrich: &'a dyn Fn(&Path, &fs::Metadata, bool) -> CrawlEnrichment,
    pub on_progress: &'a dyn Fn(CrawlProgress),
    pub should_cancel: &'a dyn Fn() -> bool,
}

#[derive(Debug, Clone, Default)]
pub struct CrawlOutcome {
    pub scanned: u64,
    pub indexed: usize,
    pub skipped_errors: u64,
    /// Index write batches that failed (e.g. disk full / busy); those files
    /// were not silently marked as indexed.
    pub index_errors: u64,
    pub last_error: Option<String>,
    pub cancelled: bool,
    pub seen_keys: HashSet<String>,
}

/// Case-insensitive glob match supporting `*` and `?`.
pub fn wildcard_match(pattern: &str, value: &str) -> bool {
    // Common case: plain names like `.git` or `node_modules` have no wildcards.
    if !pattern.contains(['*', '?']) {
        if pattern.is_ascii() && value.is_ascii() {
            return pattern.eq_ignore_ascii_case(value);
        }
        return pattern.to_lowercase() == value.to_lowercase();
    }
    let pattern: Vec<char> = pattern.chars().flat_map(|c| c.to_lowercase()).collect();
    let value: Vec<char> = value.chars().flat_map(|c| c.to_lowercase()).collect();
    let (mut p, mut v) = (0usize, 0usize);
    let (mut star, mut mark) = (usize::MAX, 0usize);
    while v < value.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == value[v]) {
            p += 1;
            v += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = p;
            mark = v;
            p += 1;
        } else if star != usize::MAX {
            p = star + 1;
            mark += 1;
            v = mark;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

/// Checks whether an entry name/path matches an exclusion pattern. Patterns
/// without path separators match any path component; patterns with separators
/// match the normalized path (prefix for directories with wildcard support).
pub fn is_excluded(path: &Path, name: &str, patterns: &[String]) -> bool {
    let mut normalized_path: Option<String> = None;
    for raw in patterns {
        let pattern = raw.trim();
        if pattern.is_empty() {
            continue;
        }
        let pattern_norm = pattern.replace('\\', "/");
        if pattern_norm.contains('/') {
            let normalized =
                normalized_path.get_or_insert_with(|| path.to_string_lossy().replace('\\', "/"));
            if wildcard_match(&pattern_norm, normalized) {
                return true;
            }
            // Treat plain directory patterns as prefixes too.
            let trimmed = pattern_norm.trim_end_matches('/');
            if !trimmed.contains('*') && !trimmed.contains('?') {
                let trimmed_lower = trimmed.to_ascii_lowercase();
                let normalized_lower = normalized.to_ascii_lowercase();
                if normalized_lower == trimmed_lower
                    || normalized_lower.starts_with(&format!("{trimmed_lower}/"))
                {
                    return true;
                }
            }
        } else if wildcard_match(pattern, name) {
            return true;
        }
    }
    false
}

fn app_dir_keys(app_dirs: &[PathBuf]) -> Vec<(String, String)> {
    app_dirs
        .iter()
        .map(|dir| {
            let key = path_key(&dir.to_string_lossy());
            let prefix = if key.ends_with('/') {
                key.clone()
            } else {
                format!("{key}/")
            };
            (key, prefix)
        })
        .collect()
}

fn is_app_dir_key(candidate: &str, app_dir_keys: &[(String, String)]) -> bool {
    app_dir_keys
        .iter()
        .any(|(key, prefix)| candidate == key || candidate.starts_with(prefix))
}

#[derive(Debug, Clone, Default)]
struct RawFlags {
    hidden: bool,
    system: bool,
}

/// Walks a root and upserts enriched entries into the index in batches.
/// Returns the set of path keys seen so the caller can reconcile stale rows.
pub fn crawl_and_index(
    index: &SearchIndex,
    options: &CrawlOptions,
    callbacks: &CrawlCallbacks<'_>,
) -> CrawlOutcome {
    let mut outcome = CrawlOutcome::default();
    let root = &options.root;
    if !root.is_dir() {
        return outcome;
    }
    let batch_size = options.batch_size.clamp(1, 2000);
    let app_dir_keys = app_dir_keys(&options.app_dirs);
    let mut batch: Vec<IndexedFile> = Vec::with_capacity(batch_size);
    let mut canonical_seen: HashSet<PathBuf> = HashSet::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
    let started = Instant::now();
    let mut last_progress = Instant::now() - Duration::from_secs(1);
    let power_sleep = if options.power_saving {
        Duration::from_millis(4)
    } else {
        Duration::from_millis(0)
    };

    let flush = |batch: &mut Vec<IndexedFile>, outcome: &mut CrawlOutcome| {
        if batch.is_empty() {
            return;
        }
        match index.upsert_files(batch) {
            Ok(count) => outcome.indexed += count,
            Err(error) => {
                // Do not silently drop a failed batch: count it and keep the
                // error so callers can surface it / retry the location.
                outcome.index_errors += 1;
                outcome.last_error = Some(error.message);
            }
        }
        batch.clear();
    };

    while let Some((dir, depth)) = stack.pop() {
        if (callbacks.should_cancel)() {
            outcome.cancelled = true;
            break;
        }
        if !power_sleep.is_zero() {
            std::thread::sleep(power_sleep);
        }
        let canonical = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
        if !canonical_seen.insert(canonical.clone()) {
            continue;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => {
                outcome.skipped_errors += 1;
                continue;
            }
        };
        let dir_label = dir.to_string_lossy().to_string();
        for entry in entries {
            if (callbacks.should_cancel)() {
                outcome.cancelled = true;
                break;
            }
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    outcome.skipped_errors += 1;
                    continue;
                }
            };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            // Never follow symlinks/junctions (loop protection).
            let link_meta = match fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(_) => {
                    outcome.skipped_errors += 1;
                    continue;
                }
            };
            if link_meta.file_type().is_symlink() {
                continue;
            }
            let is_dir = link_meta.is_dir();
            if !link_meta.is_file() && !is_dir {
                continue;
            }
            if is_excluded(&path, &name, &options.exclusions) {
                continue;
            }
            let path_string = path.to_string_lossy().to_string();
            let key = path_key(&path_string);
            if is_app_dir_key(&key, &app_dir_keys) {
                continue;
            }
            let enrichment = (callbacks.enrich)(&path, &link_meta, is_dir);
            // Platform-specific hidden/system attribute checks are supplied by the
            // desktop enrichment callback; dot-prefixed names are always hidden.
            let base_flags = RawFlags::default();
            let dot_hidden = name.starts_with('.');
            let hidden = if enrichment.hidden_known {
                enrichment.hidden
            } else {
                base_flags.hidden || dot_hidden
            };
            let system = enrichment.system || base_flags.system;
            if !options.include_hidden && hidden {
                if is_dir {
                    // Do not traverse hidden directories when hidden items are off.
                    continue;
                }
                continue;
            }
            if is_dir && !options.include_system && system {
                continue;
            }
            outcome.seen_keys.insert(key.clone());
            outcome.scanned += 1;
            let extension = if is_dir {
                String::new()
            } else {
                extension_of(&name)
            };
            let kind = classify_kind(&name, enrichment.mime.as_deref(), is_dir).to_string();
            let (content, content_truncated) =
                if options.content_indexing && !is_dir && content_kind_hint(&path) {
                    let extraction = extract_content(&path);
                    (extraction.text, extraction.truncated)
                } else {
                    (None, false)
                };
            let created_ms = link_meta.created().ok().and_then(system_time_ms);
            let modified_ms = link_meta.modified().ok().and_then(system_time_ms);
            let folder = parent_folder(&path_string);
            let identity_key = if enrichment.identity_key.is_empty() {
                key.clone()
            } else {
                enrichment.identity_key.clone()
            };
            batch.push(IndexedFile {
                location_key: options.location_key.clone(),
                identity_key,
                path: path_string.clone(),
                name: name.clone(),
                folder,
                kind,
                extension,
                size: if is_dir {
                    0
                } else {
                    i64::try_from(link_meta.len()).unwrap_or(i64::MAX)
                },
                created_ms,
                modified_ms,
                metadata_json: if enrichment.metadata_json.is_empty() {
                    "{}".to_string()
                } else {
                    enrichment.metadata_json
                },
                tags: enrichment.tags,
                comment: enrichment.comment,
                hidden,
                system,
                content,
                content_truncated,
            });
            if is_dir && depth < MAX_WALK_DEPTH {
                stack.push((path, depth + 1));
            }
            if batch.len() >= batch_size {
                flush(&mut batch, &mut outcome);
                if last_progress.elapsed() >= Duration::from_millis(120) {
                    last_progress = Instant::now();
                    (callbacks.on_progress)(CrawlProgress {
                        scanned: outcome.scanned,
                        indexed: outcome.indexed as u64,
                        current_path: dir_label.clone(),
                        phase: "scanning".into(),
                    });
                }
                if started.elapsed() > Duration::from_secs(0) {
                    // Yield periodically so indexing stays near idle on battery
                    // saving and the UI thread can interrupt.
                    if options.power_saving {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
            }
        }
        if outcome.cancelled {
            break;
        }
        if last_progress.elapsed() >= Duration::from_millis(120) {
            last_progress = Instant::now();
            (callbacks.on_progress)(CrawlProgress {
                scanned: outcome.scanned,
                indexed: outcome.indexed as u64,
                current_path: dir_label,
                phase: "scanning".into(),
            });
        }
    }
    flush(&mut batch, &mut outcome);
    (callbacks.on_progress)(CrawlProgress {
        scanned: outcome.scanned,
        indexed: outcome.indexed as u64,
        current_path: String::new(),
        phase: if outcome.cancelled {
            "cancelled"
        } else {
            "done"
        }
        .into(),
    });
    outcome
}

fn system_time_ms(time: std::time::SystemTime) -> Option<i64> {
    time.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as i64)
}

#[derive(Debug, Clone)]
pub struct LiveSearchOptions {
    pub roots: Vec<ScopeRoot>,
    pub exclusions: Vec<String>,
    pub include_hidden: bool,
    pub include_system: bool,
    pub limit: usize,
    pub sort_key: String,
    pub sort_dir: String,
    pub content_enabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSearchProgress {
    pub scanned: u64,
    pub matched: u64,
    pub current_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSearchOutcome {
    pub items: Vec<SearchResultItem>,
    pub scanned: u64,
    pub matched: u64,
    pub errors: u64,
    pub cancelled: bool,
    pub took_ms: f64,
}

pub struct LiveSearchCallbacks<'a> {
    pub enrich: &'a dyn Fn(&Path) -> LiveEnrichment,
    pub on_progress: &'a dyn Fn(LiveSearchProgress),
    pub should_cancel: &'a dyn Fn() -> bool,
    pub on_batch: &'a dyn Fn(&[SearchResultItem]),
}

/// Walks unindexed locations with batching, progress, cancellation and the
/// same query semantics as the indexed path (content is never extracted here;
/// `content:` filters only match indexed content, as documented).
pub fn search_live(
    expr: Option<&Expr>,
    options: &LiveSearchOptions,
    ctx: &EvalContext,
    callbacks: &LiveSearchCallbacks<'_>,
) -> LiveSearchOutcome {
    let started = Instant::now();
    let mut outcome = LiveSearchOutcome {
        items: Vec::new(),
        scanned: 0,
        matched: 0,
        errors: 0,
        cancelled: false,
        took_ms: 0.0,
    };
    let highlight_terms = expr.map(collect_highlight_terms).unwrap_or_default();
    let mut canonical_seen: HashSet<PathBuf> = HashSet::new();
    let mut stacked: HashSet<String> = HashSet::new();
    let mut pending: Vec<(PathBuf, usize, bool)> = Vec::new();
    for root in &options.roots {
        let path = PathBuf::from(&root.path);
        if !path.is_dir() {
            outcome.errors += 1;
            continue;
        }
        if root.recursive {
            pending.push((path, 0, true));
        } else {
            pending.push((path, 0, false));
        }
    }
    let mut last_progress = Instant::now() - Duration::from_secs(1);
    let mut batch: Vec<SearchResultItem> = Vec::new();
    while let Some((dir, depth, descend)) = pending.pop() {
        if (callbacks.should_cancel)() {
            outcome.cancelled = true;
            break;
        }
        if dir.is_dir() {
            let canonical = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            if !canonical_seen.insert(canonical) {
                continue;
            }
        } else {
            // Root was a file: evaluate it directly (each root only once).
            if stacked.insert(path_key(&dir.to_string_lossy())) {
                outcome.scanned += 1;
                if let Some(item) = evaluate_live_path(
                    &dir,
                    expr,
                    options,
                    ctx,
                    &highlight_terms,
                    callbacks,
                    &mut outcome,
                ) {
                    batch.push(item);
                    if batch.len() >= 128 {
                        (callbacks.on_batch)(&batch);
                        outcome.items.append(&mut batch);
                    }
                }
            }
            continue;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => {
                outcome.errors += 1;
                continue;
            }
        };
        let dir_label = dir.to_string_lossy().to_string();
        for entry in entries {
            if (callbacks.should_cancel)() {
                outcome.cancelled = true;
                break;
            }
            let Ok(entry) = entry else {
                outcome.errors += 1;
                continue;
            };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(link_meta) = fs::symlink_metadata(&path) else {
                outcome.errors += 1;
                continue;
            };
            if link_meta.file_type().is_symlink() {
                continue;
            }
            let is_dir = link_meta.is_dir();
            if !is_dir && !link_meta.is_file() {
                continue;
            }
            if is_excluded(&path, &name, &options.exclusions) {
                continue;
            }
            let enrichment = (callbacks.enrich)(&path);
            let hidden = enrichment.hidden.unwrap_or_else(|| name.starts_with('.'));
            let system = enrichment.system;
            if !options.include_hidden && hidden {
                continue;
            }
            if !options.include_system && system {
                continue;
            }
            outcome.scanned += 1;
            if let Some(item) = evaluate_live_entry(
                &path,
                &name,
                &link_meta,
                is_dir,
                &enrichment,
                expr,
                options,
                ctx,
                &highlight_terms,
            ) {
                batch.push(item);
                if batch.len() >= 128 {
                    (callbacks.on_batch)(&batch);
                    outcome.items.append(&mut batch);
                }
            }
            if is_dir && descend && depth < MAX_WALK_DEPTH {
                pending.push((path, depth + 1, true));
            }
        }
        if !dir_label.is_empty() && last_progress.elapsed() >= Duration::from_millis(100) {
            last_progress = Instant::now();
            (callbacks.on_progress)(LiveSearchProgress {
                scanned: outcome.scanned,
                matched: outcome.items.len() as u64 + batch.len() as u64,
                current_path: dir_label,
            });
        }
        if outcome.items.len() + batch.len() >= options.limit.max(1) * 4 && options.limit > 0 {
            // Keep memory bounded while still reporting total matched count for
            // the sampled prefix; UI requests a bounded window.
            if outcome.items.len() > options.limit.saturating_mul(4) {
                break;
            }
        }
    }
    if !batch.is_empty() {
        (callbacks.on_batch)(&batch);
        outcome.items.extend(batch);
    }
    outcome.matched = outcome.items.len() as u64;
    sort_result_items(&mut outcome.items, &options.sort_key, &options.sort_dir);
    if options.limit > 0 && outcome.items.len() > options.limit {
        outcome.items.truncate(options.limit);
    }
    outcome.took_ms = started.elapsed().as_secs_f64() * 1000.0;
    outcome
}

#[allow(clippy::too_many_arguments)]
fn evaluate_live_path(
    path: &Path,
    expr: Option<&Expr>,
    options: &LiveSearchOptions,
    ctx: &EvalContext,
    highlight_terms: &[String],
    callbacks: &LiveSearchCallbacks<'_>,
    outcome: &mut LiveSearchOutcome,
) -> Option<SearchResultItem> {
    let meta = fs::metadata(path).ok()?;
    let name = file_name(&path.to_string_lossy());
    let enrichment = (callbacks.enrich)(path);
    let _ = outcome;
    evaluate_live_entry(
        path,
        &name,
        &meta,
        meta.is_dir(),
        &enrichment,
        expr,
        options,
        ctx,
        highlight_terms,
    )
}

#[allow(clippy::too_many_arguments)]
fn evaluate_live_entry(
    path: &Path,
    name: &str,
    meta: &fs::Metadata,
    is_dir: bool,
    enrichment: &LiveEnrichment,
    expr: Option<&Expr>,
    options: &LiveSearchOptions,
    ctx: &EvalContext,
    highlight_terms: &[String],
) -> Option<SearchResultItem> {
    let path_string = path.to_string_lossy().to_string();
    let folder = parent_folder(&path_string);
    let extension = if is_dir {
        String::new()
    } else {
        extension_of(name)
    };
    let mime = enrichment.mime.clone();
    let kind = classify_kind(name, mime.as_deref(), is_dir).to_string();
    let hidden = enrichment.hidden.unwrap_or_else(|| name.starts_with('.'));
    let modified_ms = meta.modified().ok().and_then(system_time_ms);
    let created_ms = meta.created().ok().and_then(system_time_ms);
    let match_row = MatchRow {
        name: name.to_string(),
        path: path_string.clone(),
        folder: folder.clone(),
        kind: kind.clone(),
        extension: extension.clone(),
        size: if is_dir { 0 } else { meta.len() },
        modified_ms,
        created_ms,
        tags: enrichment.tags.clone(),
        comment: enrichment.comment.clone(),
        content: None,
        hidden,
        system: enrichment.system,
    };
    let expression = expr?;
    if !matches_row(&match_row, expression, ctx) {
        return None;
    }
    let _ = (options, highlight_terms);
    Some(SearchResultItem {
        path: path_string,
        name: name.to_string(),
        kind,
        size: if is_dir { 0 } else { meta.len() },
        modified_ms,
        created_ms,
        extension,
        kind_label: enrichment.kind_label.clone(),
        mime,
        tags: enrichment.tags.clone(),
        comment: enrichment.comment.clone(),
        folder,
        snippet: None,
        hidden,
        system: enrichment.system,
        content_indexed: false,
        indexed: false,
        taken_ms: enrichment.taken_ms.or(modified_ms),
    })
}

/// Extracts a snippet from a content string for a set of highlight terms.
pub fn live_snippet(content: &str, terms: &[String]) -> Option<String> {
    snippet_for(content, terms)
}

/// Folds a string identically to the query matcher (exposed for tests/UI).
pub fn fold_for_match(value: &str) -> String {
    fold(value)
}
