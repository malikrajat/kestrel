//! Explorer Search (Phase 8): Tauri-free search index, query parser, content
//! extraction pipeline, live (unindexed) search fallback and saved searches.
//!
//! The crate is deliberately independent of Tauri and OS-specific platform
//! crates so it can be unit/integration tested quickly on both platforms.

pub mod crawler;
pub mod extract;
pub mod index;
pub mod query;

pub use crawler::{
    crawl_and_index, is_excluded, search_live, wildcard_match, CrawlCallbacks, CrawlEnrichment,
    CrawlOptions, CrawlOutcome, CrawlProgress, LiveEnrichment, LiveSearchCallbacks,
    LiveSearchOptions, LiveSearchOutcome, LiveSearchProgress,
};
pub use extract::{extract_content, ContentExtraction};
pub use index::{
    extension_of, file_name, parent_folder, path_key, snippet_for, sort_result_items,
    GallerySource, IndexLocationInfoAlias, IndexStatus, IndexedFile, LocationInfo, RecentSearch,
    SavedSearchInput, ScopeRoot, SearchIndex, SearchResultItem, SmartFolder, SmartFolderExport,
    SmartFolderImportResult, SCHEMA_VERSION, SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX,
};
pub use query::{
    classify_kind, collect_highlight_terms, fold, matches_row, parse_query, DefaultOp, EvalContext,
    Expr, Filter, MatchRow, QueryError,
};
