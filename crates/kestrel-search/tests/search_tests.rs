use kestrel_search::crawler::{
    crawl_and_index, search_live, CrawlCallbacks, CrawlEnrichment, CrawlOptions, LiveEnrichment,
    LiveSearchCallbacks, LiveSearchOptions,
};
use kestrel_search::index::{
    path_key, SavedSearchInput, ScopeRoot, SearchIndex, SEARCH_LIMIT_DEFAULT,
};
use kestrel_search::query::{parse_query, DefaultOp, EvalContext, Expr};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Instant;

fn write(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn enrich_for<'a>(
    tags: &'a HashMap<String, Vec<String>>,
    comments: &'a HashMap<String, String>,
) -> impl Fn(&Path, &fs::Metadata, bool) -> CrawlEnrichment + 'a {
    move |path, _meta, is_dir| {
        let key = path.to_string_lossy().to_string();
        let identity = path_key(&key);
        let metadata_json = if is_dir {
            "{}".to_string()
        } else {
            let meta = kestrel_metadata::extract_file(path);
            serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into())
        };
        CrawlEnrichment {
            identity_key: format!("id:{identity}"),
            tags: tags.get(&path_key(&key)).cloned().unwrap_or_default(),
            comment: comments.get(&path_key(&key)).cloned().unwrap_or_default(),
            metadata_json,
            hidden: path
                .file_name()
                .map(|n| n.to_string_lossy().starts_with('.'))
                .unwrap_or(false),
            system: false,
            hidden_known: true,
        }
    }
}

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    tags: HashMap<String, Vec<String>>,
    comments: HashMap<String, String>,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("home");
    write(
        &root.join("Documents/report.txt"),
        "Quarterly report content about budget planning",
    );
    write(
        &root.join("Documents/notes.md"),
        "# Notes\nCafé résumé planning",
    );
    write(
        &root.join("Documents/Projects/plan.md"),
        "Project plan with milestones",
    );
    write(&root.join("Pictures/photo.png"), "not really a png");
    write(&root.join("Music/song.mp3"), "fake mp3");
    write(&root.join("node_modules/ignored.js"), "should be excluded");
    write(&root.join(".git/config"), "excluded");
    write(&root.join(".hidden/secret.txt"), "hidden folder");
    fs::create_dir_all(root.join("Empty")).unwrap();
    fs::create_dir_all(root.join("Documents/folder-target")).unwrap();
    let mut tags = HashMap::new();
    tags.insert(
        path_key(&root.join("Documents/report.txt").to_string_lossy()),
        vec!["Work".into()],
    );
    tags.insert(
        path_key(&root.join("Documents/notes.md").to_string_lossy()),
        vec!["Personal".into(), "Ideas".into()],
    );
    let mut comments = HashMap::new();
    comments.insert(
        path_key(&root.join("Documents/Projects/plan.md").to_string_lossy()),
        "Milestone comment".into(),
    );
    Fixture {
        _dir: dir,
        root,
        tags,
        comments,
    }
}

fn ctx() -> EvalContext {
    EvalContext::now()
}

fn index_fixture(fixture: &Fixture, index: &SearchIndex, content_indexing: bool) {
    let root = fixture.root.to_string_lossy().to_string();
    index.ensure_location(&root).unwrap();
    let enrich = enrich_for(&fixture.tags, &fixture.comments);
    let progress_calls = Mutex::new(0usize);
    let on_progress = |_p: kestrel_search::CrawlProgress| {
        *progress_calls.lock().unwrap() += 1;
    };
    let no_cancel = || false;
    let callbacks = CrawlCallbacks {
        enrich: &enrich,
        on_progress: &on_progress,
        should_cancel: &no_cancel,
    };
    let options = CrawlOptions {
        root: fixture.root.clone(),
        location_key: path_key(&root),
        exclusions: vec!["$RECYCLE.BIN".into(), "node_modules".into(), ".git".into()],
        app_dirs: vec![],
        content_indexing,
        include_hidden: false,
        include_system: false,
        power_saving: false,
        batch_size: 4,
    };
    let outcome = crawl_and_index(index, &options, &callbacks);
    assert!(!outcome.cancelled);
    assert!(outcome.indexed >= 8, "indexed {}", outcome.indexed);
    index
        .prune_location(&options.location_key, &outcome.seen_keys)
        .unwrap();
    index.mark_location_indexed(&root, 1_700_000_000_000);
}

#[test]
fn index_crawl_search_filters_and_reconcile() {
    let fixture = fixture();
    let index = SearchIndex::open_in_memory();
    assert!(
        index.fts_available(),
        "bundled SQLite should support FTS5 trigram"
    );
    index_fixture(&fixture, &index, true);
    let ctx = ctx();
    let root = fixture.root.to_string_lossy().to_string();
    let roots = vec![ScopeRoot {
        path: root.clone(),
        recursive: true,
    }];

    let search = |query: &str| {
        let expr = parse_query(query, DefaultOp::And).unwrap();
        index
            .search(
                expr.as_ref(),
                &roots,
                false,
                false,
                false,
                "name",
                "asc",
                SEARCH_LIMIT_DEFAULT,
                0,
                &ctx,
            )
            .unwrap()
    };

    let (items, total) = search("report");
    assert_eq!(total, 1);
    assert_eq!(items[0].name, "report.txt");
    assert!(items[0].content_indexed);
    assert!(items[0].snippet.is_some());

    let (items, _) = search("content:budget");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "report.txt");

    let (items, _) = search("cafe resume");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "notes.md");

    let (items, _) = search("kind:image");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "photo.png");

    let (items, _) = search("tag:work");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "report.txt");

    let (items, _) = search("comment:milestone");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "plan.md");

    let (items, _) = search("kind:folder name:target");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].kind, "folder");

    // Exclusions and hidden files are not indexed.
    let (_, total) = search("node_modules");
    assert_eq!(total, 0);
    let (_, total) = search("ignored.js");
    assert_eq!(total, 0);
    let (_, total) = search("secret.txt");
    assert_eq!(total, 0);

    // Works without the FTS prefilter (negation / OR / short terms).
    let (items, _) = search("-kind:folder text");
    assert!(!items.iter().any(|item| item.kind == "folder"));
    let (items, _) = search("photo OR song");
    assert_eq!(items.len(), 2);
    let (items, _) = search("notes");
    assert_eq!(items.len(), 1);

    // Scope filtering: non-recursive should only see direct children of Documents.
    let docs_roots = vec![ScopeRoot {
        path: fixture.root.join("Documents").to_string_lossy().to_string(),
        recursive: false,
    }];
    let expr = parse_query("name:plan", DefaultOp::And).unwrap();
    let (_, total) = index
        .search(
            expr.as_ref(),
            &docs_roots,
            false,
            false,
            false,
            "name",
            "asc",
            100,
            0,
            &ctx,
        )
        .unwrap();
    assert_eq!(total, 0, "Projects/plan.md is nested and recursive=false");
    let recursive_roots = vec![ScopeRoot {
        path: fixture.root.join("Documents").to_string_lossy().to_string(),
        recursive: true,
    }];
    let (_, total) = index
        .search(
            expr.as_ref(),
            &recursive_roots,
            false,
            false,
            false,
            "name",
            "asc",
            100,
            0,
            &ctx,
        )
        .unwrap();
    assert_eq!(total, 1);

    // Rename/move keeps identity and updates query results.
    let old = fixture.root.join("Documents/report.txt");
    let new = fixture.root.join("Documents/Reports/report-2026.txt");
    fs::create_dir_all(new.parent().unwrap()).unwrap();
    fs::rename(&old, &new).unwrap();
    index
        .rename_path(&old.to_string_lossy(), &new.to_string_lossy())
        .unwrap();
    let (items, _) = search("name:report-2026");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].path, new.to_string_lossy());
    assert_eq!(items[0].tags, vec!["Work".to_string()]);

    // Delete a file and prune stale rows by reconcile.
    fs::remove_file(&new).unwrap();
    let (items, _) = search("content:budget");
    assert_eq!(items.len(), 1);
    let mut seen = std::collections::HashSet::new();
    for entry in walk_files(&fixture.root) {
        seen.insert(path_key(&entry.to_string_lossy()));
    }
    let removed = index.prune_location(&path_key(&root), &seen).unwrap();
    assert_eq!(removed, 1);
    let (_, total) = search("name:report-2026");
    assert_eq!(total, 0);

    // Tag snapshot updates keep filters in sync.
    let notes_key = fixture
        .root
        .join("Documents/notes.md")
        .to_string_lossy()
        .to_string();
    assert!(index.set_tags_comment(&notes_key, &["Archive".into()], "new comment"));
    let (items, _) = search("tag:archive comment:new");
    assert_eq!(items.len(), 1);

    // Offline location status and clear.
    fs::remove_dir_all(&fixture.root).unwrap();
    let info = index.location_info(&root).unwrap().unwrap();
    assert_eq!(info.status, "offline");
    assert!(!info.exists);
    index.clear_index().unwrap();
    let (files, _, _) = index.stats();
    assert_eq!(files, 0);
    // Saved searches survive clear_index.
    let saved = index
        .save_smart_folder(&SavedSearchInput {
            id: None,
            name: "Recent reports".into(),
            icon: None,
            color: None,
            query: "kind:document".into(),
            scopes: vec![root.clone()],
            match_mode: Some("all".into()),
            view_mode: None,
            sort_key: None,
            sort_dir: None,
            group_by: None,
            pinned: Some(true),
        })
        .unwrap();
    index.clear_index().unwrap();
    assert!(index.get_smart_folder(&saved.id).is_some());
}

fn walk_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name == "node_modules" || name == ".git" || name.starts_with('.') {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                out.push(path.clone());
                stack.push(path);
            } else if meta.is_file() {
                out.push(path);
            }
        }
    }
    out
}

#[test]
fn indexed_and_unindexed_search_agree_for_name_size_kind_live() {
    let fixture = fixture();
    let index = SearchIndex::open_in_memory();
    index_fixture(&fixture, &index, false);
    let ctx = ctx();
    let root = fixture.root.to_string_lossy().to_string();
    let roots = vec![ScopeRoot {
        path: root.clone(),
        recursive: true,
    }];
    let enrich = |path: &Path| {
        let key = path.to_string_lossy().to_string();
        LiveEnrichment {
            identity_key: format!("id:{}", path_key(&key)),
            tags: fixture
                .tags
                .get(&path_key(&key))
                .cloned()
                .unwrap_or_default(),
            comment: fixture
                .comments
                .get(&path_key(&key))
                .cloned()
                .unwrap_or_default(),
            mime: None,
            kind_label: None,
            metadata_json: "{}".into(),
            hidden: Some(
                path.file_name()
                    .map(|n| n.to_string_lossy().starts_with('.'))
                    .unwrap_or(false),
            ),
            system: false,
            taken_ms: None,
        }
    };
    let no_progress = |_p: kestrel_search::LiveSearchProgress| {};
    let no_cancel = || false;
    let no_batch = |_items: &[kestrel_search::SearchResultItem]| {};
    let live_callbacks = LiveSearchCallbacks {
        enrich: &enrich,
        on_progress: &no_progress,
        should_cancel: &no_cancel,
        on_batch: &no_batch,
    };
    let live_options = LiveSearchOptions {
        roots: roots.clone(),
        exclusions: vec!["node_modules".into(), ".git".into()],
        include_hidden: false,
        include_system: false,
        limit: 100,
        sort_key: "name".into(),
        sort_dir: "asc".into(),
        content_enabled: false,
    };
    for query in [
        "name:plan",
        "kind:image",
        "size:<10KB",
        "modified:today",
        "tag:work",
        "comment:milestone",
        "plan OR report",
        "-kind:folder",
        "photo",
    ] {
        let expr = parse_query(query, DefaultOp::And).unwrap();
        let (indexed, _) = index
            .search(
                expr.as_ref(),
                &roots,
                false,
                false,
                false,
                "name",
                "asc",
                100,
                0,
                &ctx,
            )
            .unwrap();
        let mut indexed_paths: Vec<String> = indexed
            .into_iter()
            .map(|item| path_key(&item.path))
            .collect();
        indexed_paths.sort();
        let live = search_live(expr.as_ref(), &live_options, &ctx, &live_callbacks);
        let mut live_paths: Vec<String> = live
            .items
            .into_iter()
            .filter(|item| !item.path.contains("node_modules") && !item.path.contains("/.git"))
            .map(|item| path_key(&item.path))
            .collect();
        live_paths.sort();
        assert_eq!(indexed_paths, live_paths, "query: {query}");
    }
    // Content filters only match indexed content (documented difference).
    let expr: Option<Expr> = parse_query("content:budget", DefaultOp::And).unwrap();
    let live = search_live(expr.as_ref(), &live_options, &ctx, &live_callbacks);
    assert!(live.items.is_empty());
}

#[test]
fn live_search_reports_progress_and_cancels() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for index in 0..40 {
        write(
            &root.join(format!("dir-{index}/file-{index}.txt")),
            "content",
        );
    }
    let ctx = ctx();
    let cancelled = AtomicBool::new(false);
    let progress_calls = Mutex::new(0usize);
    let enrich = |_path: &Path| LiveEnrichment::default();
    let on_progress = |_p: kestrel_search::LiveSearchProgress| {
        *progress_calls.lock().unwrap() += 1;
        cancelled.store(true, Ordering::SeqCst);
    };
    let should_cancel = || cancelled.load(Ordering::SeqCst);
    let no_batch = |_items: &[kestrel_search::SearchResultItem]| {};
    let callbacks = LiveSearchCallbacks {
        enrich: &enrich,
        on_progress: &on_progress,
        should_cancel: &should_cancel,
        on_batch: &no_batch,
    };
    let expr = parse_query("file", DefaultOp::And).unwrap();
    let options = LiveSearchOptions {
        roots: vec![ScopeRoot {
            path: root.to_string_lossy().to_string(),
            recursive: true,
        }],
        exclusions: vec![],
        include_hidden: false,
        include_system: false,
        limit: 1000,
        sort_key: "name".into(),
        sort_dir: "asc".into(),
        content_enabled: false,
    };
    let outcome = search_live(expr.as_ref(), &options, &ctx, &callbacks);
    assert!(outcome.cancelled || outcome.scanned < 40);
}

#[test]
fn smart_folders_recent_searches_and_persistence() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("index.db");
    {
        let index = SearchIndex::open(&db_path);
        assert!(!index.corruption_recovered());
        let created = index
            .save_smart_folder(&SavedSearchInput {
                id: None,
                name: "Images this year".into(),
                icon: Some("image".into()),
                color: Some("#ff9500".into()),
                query: "kind:image modified:thisyear".into(),
                scopes: vec!["/home/u/Pictures".into()],
                match_mode: Some("all".into()),
                view_mode: Some("icons".into()),
                sort_key: Some("modified".into()),
                sort_dir: Some("desc".into()),
                group_by: Some("modified".into()),
                pinned: Some(true),
            })
            .unwrap();
        assert!(created.pinned);
        // Invalid query is rejected.
        let bad = index.save_smart_folder(&SavedSearchInput {
            id: None,
            name: "Bad".into(),
            icon: None,
            color: None,
            query: "kind:nope".into(),
            scopes: vec![],
            match_mode: None,
            view_mode: None,
            sort_key: None,
            sort_dir: None,
            group_by: None,
            pinned: None,
        });
        assert!(bad.is_err());
        // Update and duplicate.
        let mut input = SavedSearchInput {
            id: Some(created.id.clone()),
            name: "Images 2026".into(),
            icon: created.icon.clone(),
            color: created.color.clone(),
            query: created.query.clone(),
            scopes: created.scopes.clone(),
            match_mode: Some("any".into()),
            view_mode: created.view_mode.clone(),
            sort_key: created.sort_key.clone(),
            sort_dir: created.sort_dir.clone(),
            group_by: created.group_by.clone(),
            pinned: Some(true),
        };
        let updated = index.save_smart_folder(&input).unwrap();
        assert_eq!(updated.name, "Images 2026");
        assert_eq!(updated.match_mode, "any");
        let copy = index.duplicate_smart_folder(&created.id).unwrap();
        assert_eq!(copy.name, "Images 2026 Copy");
        let reordered = index
            .reorder_smart_folders(&[copy.id.clone(), created.id.clone()])
            .unwrap();
        assert_eq!(reordered[0].id, copy.id);
        // Export / import.
        let json = index.export_smart_folders_json();
        assert!(json.contains("Images 2026 Copy"));
        index.delete_smart_folder(&copy.id).unwrap();
        let imported = index.import_smart_folders_json(&json).unwrap();
        assert_eq!(imported.imported, 2);
        assert_eq!(index.list_smart_folders().len(), 2);
        input.id = None;
        // Recent searches: dedupe, cap, remove, clear.
        for i in 0..60 {
            index.record_recent_search(&format!("query {i}"), 50);
        }
        index.record_recent_search("query 59", 50);
        let recent = index.list_recent_searches(50);
        assert_eq!(recent.len(), 50);
        assert_eq!(recent[0].query, "query 59");
        index.remove_recent_search("query 59");
        assert!(!index
            .list_recent_searches(50)
            .iter()
            .any(|r| r.query == "query 59"));
        index.clear_recent_searches();
        assert!(index.list_recent_searches(50).is_empty());
        // Gallery sources.
        let default = index.ensure_gallery_default("/tmp/pictures");
        assert!(default.is_default);
        let added = index.add_gallery_source("/tmp/trips").unwrap();
        assert!(!added.is_default);
        assert_eq!(index.gallery_sources().len(), 2);
        // Default source cannot be removed; custom can.
        assert!(!index.remove_gallery_source("/tmp/pictures").unwrap());
        assert!(index.remove_gallery_source("/tmp/trips").unwrap());
        assert_eq!(index.gallery_sources().len(), 1);
    }
    // Reopen persists smart folders and recent searches.
    let reopened = SearchIndex::open(&db_path);
    assert_eq!(reopened.list_smart_folders().len(), 2);
    assert_eq!(reopened.list_smart_folders()[0].name, "Images 2026");
    assert!(!reopened.corruption_recovered());
}

#[test]
fn corrupt_database_is_preserved_and_rebuilt() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("index.db");
    fs::write(&db_path, b"this is definitely not a sqlite database").unwrap();
    let index = SearchIndex::open(&db_path);
    assert!(index.corruption_recovered());
    // Functional after rebuild.
    let folder = index.ensure_location("/tmp/whatever").unwrap();
    assert_eq!(folder.path, "/tmp/whatever");
    let preserved: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().contains("corrupt"))
        .collect();
    assert_eq!(preserved.len(), 1);
    // Reopen is healthy.
    drop(index);
    let healthy = SearchIndex::open(&db_path);
    assert!(!healthy.corruption_recovered());
}

#[test]
fn exclusion_patterns_and_wildcards() {
    assert!(kestrel_search::wildcard_match("*.tmp", "file.TMP"));
    assert!(kestrel_search::wildcard_match("build?", "build1"));
    assert!(!kestrel_search::wildcard_match("build?", "build12"));
    let patterns = vec![
        "node_modules".to_string(),
        "*.tmp".to_string(),
        "/tmp/app-cache".to_string(),
    ];
    assert!(kestrel_search::is_excluded(
        Path::new("/home/u/node_modules"),
        "node_modules",
        &patterns
    ));
    assert!(kestrel_search::is_excluded(
        Path::new("/home/u/a.tmp"),
        "a.tmp",
        &patterns
    ));
    assert!(kestrel_search::is_excluded(
        Path::new("/tmp/app-cache/files"),
        "files",
        &patterns
    ));
    assert!(!kestrel_search::is_excluded(
        Path::new("/home/u/a.txt"),
        "a.txt",
        &patterns
    ));
}

#[test]
#[ignore = "large latency benchmark (run explicitly: cargo test -p kestrel-search --release -- --ignored)"]
fn benchmark_search_latency_100k_and_500k() {
    for count in [100_000usize, 500_000] {
        let index = SearchIndex::open_in_memory();
        let started = Instant::now();
        let mut batch = Vec::with_capacity(1000);
        for i in 0..count {
            let name = if i % 1000 == 0 {
                format!("invoice-{i:06}.pdf")
            } else {
                format!("document-{i:06}.txt")
            };
            let path = format!("/home/u/archive/{}/{}", i / 1000, name);
            let kind = if name.ends_with(".pdf") {
                "document"
            } else {
                "text"
            };
            batch.push(kestrel_search::IndexedFile {
                location_key: "/home/u".into(),
                identity_key: format!("id-{i}"),
                path: path.clone(),
                name: name.clone(),
                folder: format!("/home/u/archive/{}", i / 1000),
                kind: kind.into(),
                extension: if kind == "document" {
                    "pdf".into()
                } else {
                    "txt".into()
                },
                size: 1000 + (i as i64 % 50_000),
                created_ms: Some(1_765_000_000_000 + i as i64),
                modified_ms: Some(1_765_000_000_000 + i as i64),
                metadata_json: "{}".into(),
                tags: if i % 100 == 0 {
                    vec!["Finance".into()]
                } else {
                    vec![]
                },
                comment: String::new(),
                hidden: false,
                system: false,
                content: Some(format!("Quarterly invoice number {i} for planning")),
                content_truncated: false,
            });
            if batch.len() >= 1000 {
                index.upsert_files(&batch).unwrap();
                batch.clear();
            }
        }
        if !batch.is_empty() {
            index.upsert_files(&batch).unwrap();
        }
        let index_ms = started.elapsed().as_secs_f64() * 1000.0;
        let ctx = EvalContext::now();
        let roots = vec![ScopeRoot {
            path: "/home/u".into(),
            recursive: true,
        }];
        let queries = [
            ("name:invoice", "text"),
            ("tag:finance", "filter"),
            ("kind:image", "empty"),
            ("modified:today", "date"),
        ];
        let mut timings = Vec::new();
        for (query, label) in queries {
            let expr = parse_query(query, DefaultOp::And).unwrap();
            let query_started = Instant::now();
            let (items, total) = index
                .search(
                    expr.as_ref(),
                    &roots,
                    false,
                    false,
                    false,
                    "name",
                    "asc",
                    SEARCH_LIMIT_DEFAULT,
                    0,
                    &ctx,
                )
                .unwrap();
            let elapsed = query_started.elapsed().as_secs_f64() * 1000.0;
            timings.push(format!(
                "{label}={elapsed:.1}ms(total={total},returned={})",
                items.len()
            ));
            if label == "text" {
                assert!(total > 0);
            }
        }
        println!(
            "BENCH {count} rows: insert {index_ms:.1} ms; {}",
            timings.join(", ")
        );
        assert!(
            index_ms
                < if count == 100_000 {
                    30_000.0
                } else {
                    120_000.0
                }
        );
    }
}
