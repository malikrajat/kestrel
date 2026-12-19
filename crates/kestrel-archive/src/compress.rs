//! Compression primitives for ZIP (store/deflate + AES-256), 7z (LZMA2/COPY +
//! AES-256) and TAR/TAR.GZ (Phase 11, item 11.04).

use kestrel_core::{ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CompressionFormat {
    Zip,
    SevenZip,
    TarGz,
    Tar,
}

impl CompressionFormat {
    pub fn parse(value: &str) -> Option<Self> {
        match value.to_ascii_lowercase().as_str() {
            "zip" => Some(Self::Zip),
            "7z" | "sevenzip" | "seven-zip" => Some(Self::SevenZip),
            "tar.gz" | "targz" | "tgz" => Some(Self::TarGz),
            "tar" => Some(Self::Tar),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::SevenZip => "7z",
            Self::TarGz => "tar.gz",
            Self::Tar => "tar",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::SevenZip => "7z",
            Self::TarGz => "tar.gz",
            Self::Tar => "tar",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Zip => "ZIP archive",
            Self::SevenZip => "7z archive",
            Self::TarGz => "TAR.GZ archive",
            Self::Tar => "TAR archive",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CompressionLevel {
    Store,
    Fast,
    Normal,
    Maximum,
}

impl CompressionLevel {
    pub fn parse(value: &str) -> Option<Self> {
        match value.to_ascii_lowercase().as_str() {
            "store" | "none" => Some(Self::Store),
            "fast" | "low" => Some(Self::Fast),
            "normal" | "default" => Some(Self::Normal),
            "maximum" | "max" | "best" => Some(Self::Maximum),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Store => "store",
            Self::Fast => "fast",
            Self::Normal => "normal",
            Self::Maximum => "maximum",
        }
    }

    pub fn zip_level(self) -> Option<i64> {
        match self {
            Self::Store => None,
            Self::Fast => Some(1),
            Self::Normal => Some(6),
            Self::Maximum => Some(9),
        }
    }

    pub fn sevenz_preset(self) -> u32 {
        match self {
            Self::Store => 0,
            Self::Fast => 1,
            Self::Normal => 6,
            Self::Maximum => 9,
        }
    }

    pub fn gzip_level(self) -> u32 {
        match self {
            Self::Store => 0,
            Self::Fast => 1,
            Self::Normal => 6,
            Self::Maximum => 9,
        }
    }
}

#[derive(Clone)]
pub struct CompressOptions {
    pub format: CompressionFormat,
    pub level: CompressionLevel,
    pub password: Option<String>,
}

impl std::fmt::Debug for CompressOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CompressOptions")
            .field("format", &self.format)
            .field("level", &self.level)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressOutcome {
    pub files: u64,
    pub folders: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub archive_path: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct CompressItem {
    source: PathBuf,
    archive_path: String,
    is_dir: bool,
    is_symlink: bool,
    link_target: Option<String>,
    size: u64,
    modified_ms: Option<i64>,
    unix_mode: Option<u32>,
}

/// True for recycle-bin/trash/system and our own partial temp files that must
/// never be packed into an archive (item 11.04).
pub fn should_exclude_from_archive(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower == "$recycle.bin"
        || lower == "system volume information"
        || lower == ".trash"
        || lower == "thumbs.db"
        || lower == "desktop.ini"
    {
        return true;
    }
    lower.starts_with(".trash-")
        || lower.starts_with(".kestrel-part-")
        || lower.starts_with(".kestrel-old-")
        || lower.ends_with(".kestrel-part")
}

fn system_time_ms(time: SystemTime) -> Option<i64> {
    time.duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as i64)
}

fn unix_mode(meta: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode() & 0o7777)
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        Some(0o644)
    }
}

fn collect_tree(
    source: &Path,
    archive_path: &str,
    items: &mut Vec<CompressItem>,
    warnings: &mut Vec<String>,
    depth: u32,
) -> Result<(), KestrelError> {
    if depth > 64 {
        warnings.push(format!(
            "Skipped deeply nested folder (depth limit): {}",
            source.display()
        ));
        return Ok(());
    }
    let meta = fs::symlink_metadata(source).map_err(|e| KestrelError::from_io(&e, Some(source)))?;
    let file_type = meta.file_type();
    if file_type.is_symlink() {
        let target = fs::read_link(source)
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default();
        items.push(CompressItem {
            source: source.to_path_buf(),
            archive_path: archive_path.to_string(),
            is_dir: false,
            is_symlink: true,
            link_target: Some(target),
            size: 0,
            modified_ms: meta.modified().ok().and_then(system_time_ms),
            unix_mode: unix_mode(&meta),
        });
        return Ok(());
    }
    if file_type.is_dir() {
        items.push(CompressItem {
            source: source.to_path_buf(),
            archive_path: archive_path.to_string(),
            is_dir: true,
            is_symlink: false,
            link_target: None,
            size: 0,
            modified_ms: meta.modified().ok().and_then(system_time_ms),
            unix_mode: unix_mode(&meta),
        });
        let read_dir = fs::read_dir(source).map_err(|e| KestrelError::from_io(&e, Some(source)))?;
        let mut children: Vec<PathBuf> = Vec::new();
        for child in read_dir {
            let Ok(child) = child else { continue };
            let name = child.file_name().to_string_lossy().to_string();
            if should_exclude_from_archive(&name) {
                continue;
            }
            children.push(child.path());
        }
        children.sort_by(|a, b| {
            a.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase()
                .cmp(
                    &b.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_lowercase(),
                )
        });
        for child in children {
            let Some(name) = child
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
            else {
                continue;
            };
            let child_archive_path = format!("{}/{}", archive_path.trim_end_matches('/'), name);
            collect_tree(&child, &child_archive_path, items, warnings, depth + 1)?;
        }
        return Ok(());
    }
    if !file_type.is_file() {
        warnings.push(format!("Skipped unsupported item: {}", source.display()));
        return Ok(());
    }
    items.push(CompressItem {
        source: source.to_path_buf(),
        archive_path: archive_path.to_string(),
        is_dir: false,
        is_symlink: false,
        link_target: None,
        size: meta.len(),
        modified_ms: meta.modified().ok().and_then(system_time_ms),
        unix_mode: unix_mode(&meta),
    });
    Ok(())
}

fn collect_items(sources: &[PathBuf]) -> Result<(Vec<CompressItem>, Vec<String>), KestrelError> {
    if sources.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one file or folder to compress.",
        ));
    }
    let mut items = Vec::new();
    let mut warnings = Vec::new();
    let mut seen_names = std::collections::HashSet::new();
    for source in sources {
        let name = source
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .filter(|name| !name.is_empty() && name != "." && name != "..")
            .ok_or_else(|| {
                KestrelError::invalid_input("A selected item has no usable name.")
                    .with_location(source.display().to_string())
            })?;
        if should_exclude_from_archive(&name) {
            warnings.push(format!("Skipped system/trash item: {name}"));
            continue;
        }
        let unique_name = if seen_names.insert(name.clone()) {
            name.clone()
        } else {
            let mut counter = 2;
            loop {
                let candidate = format!("{name} ({counter})");
                if seen_names.insert(candidate.clone()) {
                    break candidate;
                }
                counter += 1;
            }
        };
        let metadata =
            fs::symlink_metadata(source).map_err(|e| KestrelError::from_io(&e, Some(source)))?;
        if metadata.file_type().is_dir() {
            // An explicitly selected empty folder is fine as a single item, but
            // compressing a selection that yields no files is rejected below.
        }
        collect_tree(source, &unique_name, &mut items, &mut warnings, 0)?;
    }
    if items.is_empty() {
        return Err(KestrelError::invalid_input(
            "There is nothing to compress in the selection.",
        ));
    }
    if !items.iter().any(|item| !item.is_dir) {
        return Err(KestrelError::invalid_input(
            "Folders without files cannot be compressed; select at least one file.",
        ));
    }
    Ok((items, warnings))
}

/// Returns `(files, folders, bytes)` for a prospective compression selection.
pub fn scan_compress_sources(sources: &[PathBuf]) -> Result<(u64, u64, u64), KestrelError> {
    let (items, _) = collect_items(sources)?;
    let files = items
        .iter()
        .filter(|item| !item.is_dir && !item.is_symlink)
        .count() as u64;
    let folders = items.iter().filter(|item| item.is_dir).count() as u64;
    let bytes = items
        .iter()
        .filter(|item| !item.is_dir && !item.is_symlink)
        .map(|item| item.size)
        .sum();
    Ok((files, folders, bytes))
}

struct ProgressReader<'a, R: Read> {
    inner: R,
    progress: &'a mut dyn FnMut(u64),
    checkpoint: &'a dyn Fn() -> Result<(), KestrelError>,
}

impl<R: Read> Read for ProgressReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (self.checkpoint)().map_err(|error| io::Error::other(error.message))?;
        let read = self.inner.read(buf)?;
        if read > 0 {
            (self.progress)(read as u64);
        }
        Ok(read)
    }
}

struct CheckpointWriter<'a, W: Write> {
    inner: W,
    checkpoint: &'a dyn Fn() -> Result<(), KestrelError>,
}

impl<W: Write> Write for CheckpointWriter<'_, W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (self.checkpoint)().map_err(|error| io::Error::other(error.message))?;
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn map_io(error: io::Error, path: &Path) -> KestrelError {
    if let Some(inner) = error.get_ref() {
        if let Some(explorer) = inner.downcast_ref::<KestrelError>() {
            return explorer.clone();
        }
    }
    let code = error.to_string();
    if code.contains("The operation was cancelled.") {
        return KestrelError::cancelled();
    }
    KestrelError::from_io(&error, Some(path))
}

fn map_zip_error(error: zip::result::ZipError, path: &Path) -> KestrelError {
    match error {
        zip::result::ZipError::Io(io) => map_io(io, path),
        other => KestrelError::internal("Could not create the ZIP archive.")
            .with_detail(other.to_string()),
    }
}

fn map_7z_error(error: sevenz_rust2::Error, path: &Path) -> KestrelError {
    match error {
        sevenz_rust2::Error::Io(io, _) => map_io(io, path),
        other => KestrelError::internal("Could not create the 7z archive.")
            .with_detail(other.to_string()),
    }
}

fn days_to_civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

fn unix_ms_to_parts(ms: i64) -> (i64, u32, u32, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (year, month, day) = days_to_civil(days);
    (
        year,
        month,
        day,
        (rem / 3600) as u32,
        ((rem % 3600) / 60) as u32,
        (rem % 60) as u32,
    )
}

fn zip_datetime(modified_ms: Option<i64>) -> zip::DateTime {
    let Some(ms) = modified_ms else {
        return zip::DateTime::default_for_write();
    };
    let (year, month, day, hour, minute, second) = unix_ms_to_parts(ms);
    let year = year.clamp(1980, 2107) as u16;
    zip::DateTime::from_date_and_time(
        year,
        month.clamp(1, 12) as u8,
        day.clamp(1, 31) as u8,
        hour.min(23) as u8,
        minute.min(59) as u8,
        second.min(59) as u8,
    )
    .unwrap_or_else(|_| zip::DateTime::default_for_write())
}

fn nt_time(modified_ms: Option<i64>) -> Option<sevenz_rust2::NtTime> {
    let ms = modified_ms?;
    if ms < 0 {
        return None;
    }
    let time = UNIX_EPOCH + std::time::Duration::from_millis(ms as u64);
    sevenz_rust2::NtTime::try_from(time).ok()
}

/// Creates an archive at `output_path` from local `sources`. The caller is
/// responsible for writing to a temporary path and renaming atomically on
/// success; this function still removes partial output when it fails.
pub fn compress_to_archive(
    sources: &[PathBuf],
    output_path: &Path,
    options: &CompressOptions,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<CompressOutcome, KestrelError> {
    let (items, mut warnings) = collect_items(sources)?;
    let bytes_in: u64 = items
        .iter()
        .filter(|item| !item.is_dir && !item.is_symlink)
        .map(|item| item.size)
        .sum();
    let result = match options.format {
        CompressionFormat::Zip => write_zip(&items, output_path, options, progress, checkpoint),
        CompressionFormat::SevenZip => {
            write_sevenz(&items, output_path, options, progress, checkpoint)
        }
        CompressionFormat::TarGz => {
            write_tar(&items, output_path, true, options, progress, checkpoint)
        }
        CompressionFormat::Tar => {
            write_tar(&items, output_path, false, options, progress, checkpoint)
        }
    };
    match result {
        Ok(()) => {
            let bytes_out = fs::metadata(output_path)
                .map(|meta| meta.len())
                .unwrap_or(0);
            Ok(CompressOutcome {
                files: items.iter().filter(|item| !item.is_dir).count() as u64,
                folders: items.iter().filter(|item| item.is_dir).count() as u64,
                bytes_in,
                bytes_out,
                archive_path: output_path.to_string_lossy().to_string(),
                warnings,
            })
        }
        Err(error) => {
            let _ = fs::remove_file(output_path);
            if error.code == ErrorCode::Cancelled {
                return Err(error);
            }
            warnings.push(error.message.clone());
            Err(error)
        }
    }
}

fn zip_file_options<'a>(
    item: &CompressItem,
    level: CompressionLevel,
    password: Option<&'a str>,
) -> zip::write::FileOptions<'a, 'static, ()> {
    let mut options = zip::write::SimpleFileOptions::default()
        .compression_method(if level == CompressionLevel::Store {
            zip::CompressionMethod::Stored
        } else {
            zip::CompressionMethod::Deflated
        })
        .last_modified_time(zip_datetime(item.modified_ms));
    if level != CompressionLevel::Store {
        options = options.compression_level(level.zip_level());
    }
    if let Some(mode) = item.unix_mode {
        options = options.unix_permissions(mode);
    }
    if let Some(password) = password.filter(|value| !value.is_empty()) {
        options = options.with_aes_encryption(zip::AesMode::Aes256, password);
    }
    options
}

fn write_zip(
    items: &[CompressItem],
    output_path: &Path,
    options: &CompressOptions,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<(), KestrelError> {
    let file = File::create(output_path).map_err(|e| map_io(e, output_path))?;
    let mut writer = zip::ZipWriter::new(file);
    let password = options.password.as_deref();
    for item in items {
        checkpoint()?;
        if item.is_dir {
            let dir_name = format!("{}/", item.archive_path.trim_end_matches('/'));
            let mut opts: zip::write::SimpleFileOptions =
                zip_file_options(item, CompressionLevel::Store, None)
                    .compression_method(zip::CompressionMethod::Stored);
            if let Some(mode) = item.unix_mode {
                opts = opts.unix_permissions((mode & 0o777) | 0o755);
            }
            writer
                .add_directory(dir_name, opts)
                .map_err(|e| map_zip_error(e, output_path))?;
            continue;
        }
        if item.is_symlink {
            let target = item.link_target.clone().unwrap_or_default();
            let opts = zip::write::SimpleFileOptions::default()
                .last_modified_time(zip_datetime(item.modified_ms));
            writer
                .add_symlink(&item.archive_path, target, opts)
                .map_err(|e| map_zip_error(e, output_path))?;
            continue;
        }
        let opts = zip_file_options(item, options.level, password);
        writer
            .start_file(&item.archive_path, opts)
            .map_err(|e| map_zip_error(e, output_path))?;
        let file = File::open(&item.source).map_err(|e| map_io(e, &item.source))?;
        let mut reader = ProgressReader {
            inner: file,
            progress,
            checkpoint,
        };
        let mut buffer = [0u8; 128 * 1024];
        loop {
            checkpoint()?;
            let read = reader
                .read(&mut buffer)
                .map_err(|e| map_io(e, &item.source))?;
            if read == 0 {
                break;
            }
            writer
                .write_all(&buffer[..read])
                .map_err(|e| map_io(e, output_path))?;
        }
    }
    writer.finish().map_err(|e| map_zip_error(e, output_path))?;
    Ok(())
}

fn write_sevenz(
    items: &[CompressItem],
    output_path: &Path,
    options: &CompressOptions,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<(), KestrelError> {
    use sevenz_rust2::encoder_options::{AesEncoderOptions, EncoderOptions, Lzma2Options};
    let mut writer = sevenz_rust2::ArchiveWriter::create(output_path)
        .map_err(|error| map_7z_error(error, output_path))?;
    let mut methods = if options.level == CompressionLevel::Store {
        vec![sevenz_rust2::EncoderConfiguration::new(
            sevenz_rust2::EncoderMethod::COPY,
        )]
    } else {
        vec![
            sevenz_rust2::EncoderConfiguration::new(sevenz_rust2::EncoderMethod::LZMA2)
                .with_options(EncoderOptions::Lzma2(Lzma2Options::from_level(
                    options.level.sevenz_preset(),
                ))),
        ]
    };
    if let Some(password) = options
        .password
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        methods.push(
            sevenz_rust2::EncoderConfiguration::new(sevenz_rust2::EncoderMethod::AES256_SHA256)
                .with_options(EncoderOptions::Aes(AesEncoderOptions::new(
                    sevenz_rust2::Password::new(password),
                ))),
        );
    }
    writer.set_content_methods(methods);
    for item in items {
        checkpoint()?;
        if item.is_dir {
            let mut entry =
                sevenz_rust2::ArchiveEntry::new_directory(item.archive_path.trim_end_matches('/'));
            if let Some(time) = nt_time(item.modified_ms) {
                entry.has_last_modified_date = true;
                entry.last_modified_date = time;
            }
            writer
                .push_archive_entry::<io::Empty>(entry, None)
                .map_err(|error| map_7z_error(error, output_path))?;
            continue;
        }
        if item.is_symlink {
            // 7z stores the link text as a regular file entry (standard 7-Zip
            // behavior stores Unix symlink metadata in attributes; keeping the
            // target text as a file ensures the link item is not followed).
            let target = item.link_target.clone().unwrap_or_default();
            let mut entry = sevenz_rust2::ArchiveEntry::new_file(&item.archive_path);
            entry.has_stream = true;
            entry.size = target.len() as u64;
            if let Some(time) = nt_time(item.modified_ms) {
                entry.has_last_modified_date = true;
                entry.last_modified_date = time;
            }
            writer
                .push_archive_entry(entry, Some(io::Cursor::new(target.into_bytes())))
                .map_err(|error| map_7z_error(error, output_path))?;
            continue;
        }
        let file = File::open(&item.source).map_err(|e| map_io(e, &item.source))?;
        let mut entry = sevenz_rust2::ArchiveEntry::new_file(&item.archive_path);
        entry.has_stream = true;
        entry.size = item.size;
        if let Some(time) = nt_time(item.modified_ms) {
            entry.has_last_modified_date = true;
            entry.last_modified_date = time;
        }
        if let Some(mode) = item.unix_mode {
            entry.has_windows_attributes = true;
            entry.windows_attributes = if mode & 0o200 == 0 { 0x01 } else { 0x20 };
        }
        let mut reader = ProgressReader {
            inner: file,
            progress,
            checkpoint,
        };
        writer
            .push_archive_entry(entry, Some(&mut reader))
            .map_err(|error| map_7z_error(error, output_path))?;
    }
    writer
        .finish()
        .map(|_| ())
        .map_err(|error| map_io(error, output_path))?;
    Ok(())
}

fn write_tar(
    items: &[CompressItem],
    output_path: &Path,
    gzip: bool,
    options: &CompressOptions,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<(), KestrelError> {
    let file = File::create(output_path).map_err(|e| map_io(e, output_path))?;
    let checkpoint_writer = CheckpointWriter {
        inner: file,
        checkpoint,
    };
    if gzip {
        let encoder = flate2::GzBuilder::new().write(
            checkpoint_writer,
            flate2::Compression::new(options.level.gzip_level()),
        );
        write_tar_entries(items, encoder, progress, checkpoint)?;
    } else {
        write_tar_entries(items, checkpoint_writer, progress, checkpoint)?;
    }
    Ok(())
}

fn write_tar_entries<W: Write>(
    items: &[CompressItem],
    writer: W,
    progress: &mut dyn FnMut(u64),
    checkpoint: &dyn Fn() -> Result<(), KestrelError>,
) -> Result<(), KestrelError> {
    let mut builder = tar::Builder::new(writer);
    for item in items {
        checkpoint()?;
        let mtime = item
            .modified_ms
            .map(|ms| (ms / 1000).max(0) as u64)
            .unwrap_or(0);
        let mode = item
            .unix_mode
            .unwrap_or(if item.is_dir { 0o755 } else { 0o644 });
        if item.is_dir {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Directory);
            header.set_size(0);
            header.set_mode(mode);
            header.set_mtime(mtime);
            header.set_cksum();
            builder
                .append_data(
                    &mut header,
                    format!("{}/", item.archive_path.trim_end_matches('/')),
                    io::empty(),
                )
                .map_err(|e| map_io(e, Path::new(&item.archive_path)))?;
            continue;
        }
        if item.is_symlink {
            let target = item.link_target.clone().unwrap_or_default();
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            header.set_mode(0o777);
            header.set_mtime(mtime);
            header
                .set_link_name(Path::new(&target))
                .map_err(|e| map_io(e, Path::new(&target)))?;
            header.set_cksum();
            builder
                .append_data(&mut header, &item.archive_path, io::empty())
                .map_err(|e| map_io(e, Path::new(&item.archive_path)))?;
            continue;
        }
        let file = File::open(&item.source).map_err(|e| map_io(e, &item.source))?;
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Regular);
        header.set_size(item.size);
        header.set_mode(mode);
        header.set_mtime(mtime);
        header.set_cksum();
        let mut reader = ProgressReader {
            inner: file,
            progress,
            checkpoint,
        };
        builder
            .append_data(&mut header, &item.archive_path, &mut reader)
            .map_err(|e| map_io(e, Path::new(&item.archive_path)))?;
    }
    builder
        .into_inner()
        .map_err(|e| map_io(e, Path::new("archive")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_trash_and_partial_temp_files() {
        assert!(should_exclude_from_archive("$RECYCLE.BIN"));
        assert!(should_exclude_from_archive(".Trash-1000"));
        assert!(should_exclude_from_archive(".kestrel-part-abc-1"));
        assert!(!should_exclude_from_archive("normal.txt"));
    }

    #[test]
    fn levels_map_to_expected_values() {
        assert_eq!(CompressionLevel::Store.zip_level(), None);
        assert_eq!(CompressionLevel::Fast.zip_level(), Some(1));
        assert_eq!(CompressionLevel::Normal.zip_level(), Some(6));
        assert_eq!(CompressionLevel::Maximum.zip_level(), Some(9));
        assert_eq!(CompressionLevel::Maximum.gzip_level(), 9);
        assert_eq!(
            CompressionFormat::parse("tar.gz"),
            Some(CompressionFormat::TarGz)
        );
    }
}
