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
        let (mime, metadata_json) = if is_dir {
            (None, "{}".to_string())
        } else {
            let meta = kestrel_metadata::extract_file(path);
            (
                meta.mime.clone(),
                serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into()),
            )
        };
        CrawlEnrichment {
            identity_key: format!("id:{identity}"),
            tags: tags.get(&path_key(&key)).cloned().unwrap_or_default(),
            comment: comments.get(&path_key(&key)).cloned().unwrap_or_default(),
            metadata_json,
            mime,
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
        "kind:media",
        "kind:file",
        "kind:image OR kind:audio",
        "ext:png,mp3",
        "size:<10KB",
        "size:1B..100KB",
        "modified:today",
        "-modified:today",
        "modified:today OR kind:image",
        "tag:work",
        "comment:milestone",
        "folder:Documents",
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
fn indexed_search_column_scoped_fts_and_deferred_fields() {
    let index = SearchIndex::open_in_memory();
    let file = |name: &str, content: &str, tags: Vec<String>, metadata_json: &str| {
        kestrel_search::IndexedFile {
            location_key: "/root".into(),
            identity_key: format!("id-{name}"),
            path: format!("/root/{name}"),
            name: name.into(),
            folder: "/root".into(),
            kind: "document".into(),
            extension: name
                .rsplit_once('.')
                .map(|(_, ext)| ext)
                .unwrap_or("")
                .into(),
            size: 12,
            created_ms: Some(1_700_000_000_000),
            modified_ms: Some(1_700_000_000_000),
            metadata_json: metadata_json.into(),
            tags,
            comment: String::new(),
            hidden: false,
            system: false,
            content: Some(content.into()),
            content_truncated: false,
        }
    };
    index
        .upsert_files(&[
            file(
                "notes.txt",
                "quarterly invoice number seven",
                vec![],
                "{}",
            ),
            file(
                "invoice-2026.pdf",
                "unrelated body",
                vec![],
                r#"{"mime":"application/pdf","kindLabel":"PDF","dateTaken":"2026-01-02T03:04:05Z"}"#,
            ),
            file(
                "other.txt",
                "nothing here",
                vec!["Finance".into()],
                "{}",
            ),
        ])
        .unwrap();
    let ctx = EvalContext::now();
    let run = |query: &str, sort_key: &str, sort_dir: &str| {
        let expr = parse_query(query, DefaultOp::And).unwrap();
        index
            .search(
                expr.as_ref(),
                &[],
                true,
                false,
                false,
                sort_key,
                sort_dir,
                100,
                0,
                &ctx,
            )
            .unwrap()
    };

    // `name:invoice` must not return `notes.txt` just because its content
    // mentions "invoice"; metadata/tags are still populated for the final page.
    let (items, total) = run("name:invoice", "name", "asc");
    assert_eq!(total, 1);
    assert_eq!(items[0].name, "invoice-2026.pdf");
    assert_eq!(items[0].mime.as_deref(), Some("application/pdf"));
    assert_eq!(items[0].kind_label.as_deref(), Some("PDF"));
    assert_eq!(items[0].taken_ms, Some(1_767_323_045_000));

    // Content search returns the deferred snippet from content_text.
    let (items, total) = run("content:quarterly", "name", "asc");
    assert_eq!(total, 1);
    assert_eq!(items[0].name, "notes.txt");
    assert!(items[0]
        .snippet
        .as_deref()
        .is_some_and(|snippet| snippet.contains("quarterly")));

    // Tag FTS is scoped to the tags column and tags are populated.
    let (items, total) = run("tag:finance", "name", "asc");
    assert_eq!(total, 1);
    assert_eq!(items[0].name, "other.txt");
    assert_eq!(items[0].tags, vec!["Finance".to_string()]);

    // Descending numeric sort still works with precomputed sort keys.
    let (items, total) = run("kind:document", "modified", "desc");
    assert_eq!(total, 3);
    assert_eq!(items.len(), 3);
    // Short (<3 chars) terms bypass the trigram FTS prefilter and use the Rust matcher.
    let (items, total) = run("qu", "name", "asc");
    assert_eq!(total, 1);
    assert_eq!(items[0].name, "notes.txt");
}

#[test]
fn schema_v1_database_migrates_folded_sort_columns() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("index.db");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta (key, value) VALUES ('schema_version', '1');
             CREATE TABLE files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                location_key TEXT NOT NULL DEFAULT '',
                identity_key TEXT NOT NULL,
                path TEXT NOT NULL,
                path_key TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                folder TEXT NOT NULL,
                folder_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                extension TEXT NOT NULL DEFAULT '',
                size INTEGER NOT NULL DEFAULT 0,
                created_ms INTEGER,
                modified_ms INTEGER,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                tags_json TEXT NOT NULL DEFAULT '[]',
                comment TEXT NOT NULL DEFAULT '',
                hidden INTEGER NOT NULL DEFAULT 0,
                system INTEGER NOT NULL DEFAULT 0,
                indexed_at INTEGER NOT NULL,
                content_indexed INTEGER NOT NULL DEFAULT 0,
                content_truncated INTEGER NOT NULL DEFAULT 0,
                content_text TEXT
             );
             INSERT INTO files (identity_key, path, path_key, name, folder, folder_key, kind, extension, size, indexed_at)
             VALUES ('id-1', '/tmp/Zeta.txt', '/tmp/zeta.txt', 'Zeta.txt', '/tmp', '/tmp', 'text', 'txt', 1, 1),
                    ('id-2', '/tmp/Éclair.txt', '/tmp/éclair.txt', 'Éclair.txt', '/tmp', '/tmp', 'text', 'txt', 1, 1),
                    ('id-3', '/tmp/apple.txt', '/tmp/apple.txt', 'apple.txt', '/tmp', '/tmp', 'text', 'txt', 1, 1);",
        )
        .unwrap();
    }
    let index = SearchIndex::open(&db_path);
    assert_eq!(index.get_meta("schema_version").as_deref(), Some("2"));
    let ctx = EvalContext::now();
    let expr = parse_query("kind:file", DefaultOp::And).unwrap();
    let (items, total) = index
        .search(
            expr.as_ref(),
            &[],
            true,
            false,
            false,
            "name",
            "asc",
            10,
            0,
            &ctx,
        )
        .unwrap();
    assert_eq!(total, 3);
    let names: Vec<&str> = items.iter().map(|item| item.name.as_str()).collect();
    assert_eq!(names, vec!["apple.txt", "Éclair.txt", "Zeta.txt"]);
    drop(index);
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let (name_fold, path_fold): (String, String) = conn
        .query_row(
            "SELECT name_fold, path_fold FROM files WHERE name = 'Éclair.txt'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(name_fold, "eclair.txt");
    assert!(path_fold.ends_with("eclair.txt"));
}

#[test]
fn sql_pushdown_preserves_date_null_hidden_and_or_semantics() {
    let index = SearchIndex::open_in_memory();
    let now_ms = EvalContext::now().now_ms;
    let file = |name: &str, kind: &str, modified_ms: Option<i64>, hidden: bool| {
        kestrel_search::IndexedFile {
            location_key: "/root".into(),
            identity_key: format!("id-{name}"),
            path: format!("/root/{name}"),
            name: name.into(),
            folder: "/root".into(),
            kind: kind.into(),
            extension: name
                .rsplit_once('.')
                .map(|(_, ext)| ext)
                .unwrap_or("")
                .into(),
            size: 100,
            created_ms: modified_ms,
            modified_ms,
            metadata_json: "{}".into(),
            tags: vec![],
            comment: String::new(),
            hidden,
            system: false,
            content: None,
            content_truncated: false,
        }
    };
    index
        .upsert_files(&[
            file("today.txt", "text", Some(now_ms), false),
            file("old.txt", "text", Some(now_ms - 10 * 86_400_000), false),
            file("unknown.txt", "other", None, false),
            file("secret.txt", "text", Some(now_ms), true),
            file("photo.png", "image", Some(now_ms), false),
        ])
        .unwrap();
    let ctx = EvalContext::now();
    let run = |query: &str, include_hidden: bool| {
        let expr = parse_query(query, DefaultOp::And).unwrap();
        let (items, total) = index
            .search(
                expr.as_ref(),
                &[],
                true,
                include_hidden,
                false,
                "name",
                "asc",
                100,
                0,
                &ctx,
            )
            .unwrap();
        let mut names: Vec<String> = items.into_iter().map(|item| item.name).collect();
        names.sort();
        assert_eq!(
            names.len(),
            total,
            "total should match returned rows for query {query}"
        );
        names
    };

    assert_eq!(run("modified:today", false), vec!["photo.png", "today.txt"]);
    // NOT on a nullable date keeps rows whose modified time is unknown
    // (Rust matcher semantics; negation is intentionally not pushed to SQL).
    assert_eq!(
        run("-modified:today", false),
        vec!["old.txt", "unknown.txt"]
    );
    assert_eq!(
        run("modified:today OR kind:image", false),
        vec!["photo.png", "today.txt"]
    );
}

#[test]
fn sql_pushdown_or_and_hidden_filters_match_expected_rows() {
    let index = SearchIndex::open_in_memory();
    let now_ms = EvalContext::now().now_ms;
    let file = |name: &str, kind: &str, hidden: bool| kestrel_search::IndexedFile {
        location_key: "/root".into(),
        identity_key: format!("id-{name}"),
        path: format!("/root/{name}"),
        name: name.into(),
        folder: "/root".into(),
        kind: kind.into(),
        extension: name
            .rsplit_once('.')
            .map(|(_, ext)| ext)
            .unwrap_or("")
            .into(),
        size: 100,
        created_ms: Some(now_ms),
        modified_ms: Some(now_ms),
        metadata_json: "{}".into(),
        tags: vec![],
        comment: String::new(),
        hidden,
        system: false,
        content: None,
        content_truncated: false,
    };
    index
        .upsert_files(&[
            file("today.txt", "text", false),
            file("photo.png", "image", false),
            file("secret.png", "image", true),
            file("song.mp3", "audio", false),
        ])
        .unwrap();
    let ctx = EvalContext::now();
    let run = |query: &str, include_hidden: bool| {
        let expr = parse_query(query, DefaultOp::And).unwrap();
        let (items, total) = index
            .search(
                expr.as_ref(),
                &[],
                true,
                include_hidden,
                false,
                "name",
                "asc",
                100,
                0,
                &ctx,
            )
            .unwrap();
        let mut names: Vec<String> = items.into_iter().map(|item| item.name).collect();
        names.sort();
        assert_eq!(names.len(), total);
        names
    };
    assert_eq!(
        run("kind:image OR kind:audio", false),
        vec!["photo.png", "song.mp3"]
    );
    assert_eq!(
        run("kind:media", true),
        vec!["photo.png", "secret.png", "song.mp3"]
    );
    assert_eq!(run("hidden:true", true), vec!["secret.png"]);
    assert_eq!(run("hidden:true", false), Vec::<String>::new());
    assert_eq!(run("ext:png,mp3", false), vec!["photo.png", "song.mp3"]);
}

#[test]
fn subtree_scopes_and_renames_treat_wildcard_characters_literally() {
    let index = SearchIndex::open_in_memory();
    let now_ms = EvalContext::now().now_ms;
    let make = |path: &str| {
        let name = path.rsplit('/').next().unwrap_or(path).to_string();
        kestrel_search::IndexedFile {
            location_key: "/root".into(),
            identity_key: format!("id:{path}"),
            path: path.into(),
            name,
            folder: kestrel_search::index::parent_folder(path),
            kind: "text".into(),
            extension: "txt".into(),
            size: 1,
            created_ms: Some(now_ms),
            modified_ms: Some(now_ms),
            metadata_json: "{}".into(),
            tags: vec![],
            comment: String::new(),
            hidden: false,
            system: false,
            content: None,
            content_truncated: false,
        }
    };
    index
        .upsert_files(&[
            make("/root/a_b/file.txt"),
            make("/root/aXb/file.txt"),
            make("/root/100%/x.txt"),
            make("/root/1000/x.txt"),
        ])
        .unwrap();
    let ctx = EvalContext::now();
    // A scoped search under a_b must not match the sibling aXb (LIKE `_` wildcard).
    let roots = vec![ScopeRoot {
        path: "/root/a_b".into(),
        recursive: true,
    }];
    let (items, total) = index
        .search(
            None, &roots, false, false, false, "name", "asc", 100, 0, &ctx,
        )
        .unwrap();
    assert_eq!(total, 1, "{items:?}");
    assert_eq!(items[0].path, "/root/a_b/file.txt");
    // A literal `%` in a scope root must not act as a wildcard either.
    let percent_roots = vec![ScopeRoot {
        path: "/root/100%".into(),
        recursive: true,
    }];
    let (items, total) = index
        .search(
            None,
            &percent_roots,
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
    assert_eq!(total, 1, "{items:?}");
    assert_eq!(items[0].path, "/root/100%/x.txt");

    // remove_tree("a_b") removes only the literal subtree.
    assert_eq!(index.remove_tree("/root/a_b").unwrap(), 1);
    let paths = index.all_paths();
    assert!(
        paths.contains(&"/root/aXb/file.txt".to_string()),
        "{paths:?}"
    );

    // rename_path on the literal `100%` directory updates only that subtree.
    assert_eq!(index.rename_path("/root/100%", "/root/renamed").unwrap(), 1);
    let paths = index.all_paths();
    assert!(
        paths.contains(&"/root/renamed/x.txt".to_string()),
        "{paths:?}"
    );
    assert!(paths.contains(&"/root/1000/x.txt".to_string()), "{paths:?}");
    assert!(!paths.iter().any(|path| path.starts_with("/root/100%/")));
}

#[test]
fn failed_schema_migration_does_not_bump_schema_version() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("index.db");
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO meta (key, value) VALUES ('schema_version', '1');
             CREATE TABLE files (id INTEGER PRIMARY KEY);",
        )
        .unwrap();
    }
    let index = SearchIndex::open(&db);
    assert_eq!(
        index.get_meta("schema_version").as_deref(),
        Some("1"),
        "a failed v1->v2 migration must roll back instead of bumping the version"
    );
}

#[test]
fn rename_path_handles_trailing_slash_and_non_ascii_paths() {
    let index = SearchIndex::open_in_memory();
    let now_ms = EvalContext::now().now_ms;
    let make = |path: String, name: &str| kestrel_search::IndexedFile {
        location_key: "/data".into(),
        identity_key: format!("id:{path}"),
        folder: kestrel_search::index::parent_folder(&path),
        path,
        name: name.into(),
        kind: "text".into(),
        extension: name.rsplit_once('.').map(|(_, e)| e).unwrap_or("").into(),
        size: 10,
        created_ms: Some(now_ms),
        modified_ms: Some(now_ms),
        metadata_json: "{}".into(),
        tags: vec![],
        comment: String::new(),
        hidden: false,
        system: false,
        content: None,
        content_truncated: false,
    };
    let old_dir = "/data/OldRoot";
    let new_dir = "/data/NewRoot";
    let unicode_old = "/data/Données";
    let unicode_new = "/data/Renommé";
    index
        .upsert_files(&[
            make(format!("{old_dir}/note.txt"), "note.txt"),
            make(format!("{old_dir}/sub/plan.md"), "plan.md"),
            make(format!("{unicode_old}/résumé.txt"), "résumé.txt"),
        ])
        .unwrap();

    // Trailing slash on old_path used to shift the suffix by one byte.
    let renamed = index.rename_path(&format!("{old_dir}/"), new_dir).unwrap();
    assert_eq!(renamed, 2, "both entries under the folder must be renamed");
    let renamed_unicode = index.rename_path(unicode_old, unicode_new).unwrap();
    assert_eq!(renamed_unicode, 1);

    let paths = index.all_paths();
    assert!(paths.contains(&format!("{new_dir}/note.txt")), "{paths:?}");
    assert!(
        paths.contains(&format!("{new_dir}/sub/plan.md")),
        "{paths:?}"
    );
    assert!(
        paths.contains(&format!("{unicode_new}/résumé.txt")),
        "{paths:?}"
    );
    assert!(!paths.iter().any(|path| path.starts_with(old_dir)));
    assert!(!paths.iter().any(|path| path.starts_with(unicode_old)));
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
            ("kind:file", "all"),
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
