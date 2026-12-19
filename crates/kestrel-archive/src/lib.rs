//! Kestrel archive provider (Phase 11).
//!
//! Tauri-free core: archive location paths, lazy central-directory/tar
//! indexing, traversal/size/ratio safety guards, encrypted entry streaming,
//! optional external 7-Zip RAR read adapter and ZIP/7z/TAR.GZ compression
//! primitives.

pub mod compress;
pub mod index;
pub mod path;

pub use compress::{
    compress_to_archive, scan_compress_sources, should_exclude_from_archive, CompressOptions,
    CompressOutcome, CompressionFormat, CompressionLevel,
};
pub use index::{
    archive_location, extract_entry_stream, find_7zip, read_entry_bytes, symlink_target,
    ArchiveEntryInfo, ArchiveIndex, ArchiveListResult, ArchiveService, MAX_ARCHIVE_ENTRIES,
    MAX_COMPRESSION_RATIO, MAX_ENTRY_UNCOMPRESSED, MAX_TOTAL_UNCOMPRESSED,
};
pub use path::{
    archive_entry_id, default_extract_folder_name, detect_format, is_archive_name,
    normalize_inner_dir, parse_archive_entry_id, sanitize_relative_path, ArchiveFormat,
    ArchiveParent, ArchivePath, CHAIN_SEP, ENTRY_ID_PREFIX, INNER_SEP,
};

#[cfg(test)]
mod tests;
