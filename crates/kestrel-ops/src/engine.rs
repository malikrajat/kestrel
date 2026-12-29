//! Custom file-operation job engine (Phase 5, items 5.01–5.14).
//!
//! * FIFO queue with one active job at a time; jobs can be queued, paused,
//!   resumed and cancelled without blocking the UI thread.
//! * Copy/move/delete/trash/restore with conflict and error prompts resolved
//!   from the frontend through `resolve_conflict` / `resolve_error`.
//! * A session-wide undo/redo stack built from inverse operation outcomes.
//! * Optional journal/event hooks keep the Tauri layer decoupled.

use crate::elevation::{ElevatedOp, ElevationRunner};
use crate::fs_ops::{self, CopyHooks, TransferControl, TransferFlags};
use crate::model::{
    metadata_modified_ms, now_ms, ConflictAction, ConflictInfo, ConflictResolution, ErrorAction,
    ErrorPrompt, ErrorResolution, HistoryDescriptor, HistoryState, ItemStatus, JobErrorRecord,
    JobId, JobItem, JobOrigin, JobStatus, OperationJob, OperationKind, OperationRequest,
    OperationSummary,
};
use crate::path_safety::{
    duplicate_path, free_space_available, fs_path, incremental_child_path, is_case_only_rename,
    is_cross_device_error, keep_both_path, lexical_normalize, same_file, scan_tree_size,
    validate_name_for, would_create_cycle,
};
use kestrel_archive::{
    compress_to_archive, extract_entry_stream, symlink_target, ArchivePath, ArchiveService,
    CompressOptions, CompressionFormat, CompressionLevel,
};
use kestrel_core::{ErrorCode, KestrelError, LocationRef, ProviderKind, TrashEntry};
use kestrel_volume::fs::path::{
    file_name_of, is_case_insensitive, join_inner_path, names_conflict, normalize_inner_path,
    temp_write_name, validate_new_name,
};
use kestrel_volume::{VolumeManager, VolumeSession};
use parking_lot::{Condvar, Mutex};
use std::collections::HashMap;
use std::fs;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tracing::{debug, info};

// ---------------------------------------------------------------------------
// Platform Trash dispatch
// ---------------------------------------------------------------------------

mod platform {
    use super::*;

    pub fn trash_single_path(path: &Path) -> Result<TrashEntry, KestrelError> {
        #[cfg(windows)]
        {
            kestrel_platform_win::trash_single_path(path)
        }
        #[cfg(target_os = "linux")]
        {
            kestrel_platform_linux::trash_single_path(path)
        }
        #[cfg(target_os = "macos")]
        {
            kestrel_platform_macos::trash_single_path(path)
        }
    }

    pub fn list_trash() -> Result<Vec<TrashEntry>, KestrelError> {
        #[cfg(windows)]
        {
            kestrel_platform_win::list_trash()
        }
        #[cfg(target_os = "linux")]
        {
            kestrel_platform_linux::list_trash()
        }
        #[cfg(target_os = "macos")]
        {
            kestrel_platform_macos::list_trash()
        }
    }

    pub fn trash_remove_metadata(entry: &TrashEntry) -> Result<(), KestrelError> {
        #[cfg(windows)]
        {
            kestrel_platform_win::trash_remove_metadata(entry)
        }
        #[cfg(target_os = "linux")]
        {
            kestrel_platform_linux::trash_remove_metadata(entry)
        }
        #[cfg(target_os = "macos")]
        {
            kestrel_platform_macos::trash_remove_metadata(entry)
        }
    }
}

/// Lists the OS Trash / Recycle Bin entries (used by the trash view command).
pub fn list_trash_entries() -> Result<Vec<TrashEntry>, KestrelError> {
    platform::list_trash()
}

/// Removes Trash/Recycle Bin entries older than `days` days. A value of 0
/// disables auto-purge. Returns the number of entries purged.
pub fn purge_expired_trash(days: u32) -> Result<u32, KestrelError> {
    if days == 0 {
        return Ok(0);
    }
    let cutoff = now_ms() - (days as i64) * 86_400_000;
    let entries = platform::list_trash()?;
    let control = TransferControl::new();
    let mut purged = 0u32;
    for entry in entries {
        if entry.deleted_ms <= 0 || entry.deleted_ms > cutoff {
            continue;
        }
        let mut failed = false;
        if let Some(data_path) = &entry.data_path {
            if fs::symlink_metadata(fs_path(data_path)).is_ok()
                && fs_ops::remove_path_permanent(data_path, &control).is_err()
            {
                failed = true;
            }
        }
        if !failed && platform::trash_remove_metadata(&entry).is_ok() {
            purged += 1;
        }
    }
    Ok(purged)
}

// ---------------------------------------------------------------------------
// Journal / event / configuration hooks
// ---------------------------------------------------------------------------

pub type EventSink = Arc<dyn Fn(OperationJob) + Send + Sync>;

/// Test hook for fault injection (ENOSPC/EACCES/sharing violations, slow I/O).
/// The default engine has no injector; tests provide an implementation.
pub trait FaultInjector: Send + Sync {
    fn before_copy(&self, _source: &Path, _destination: &Path) -> Result<(), KestrelError> {
        Ok(())
    }
}

pub trait OperationJournal: Send + Sync {
    fn record(&self, job: &OperationJob);
    fn finish(&self, job_id: &str);
    fn temp_added(&self, job_id: &str, path: &Path);
    fn temp_removed(&self, job_id: &str, path: &Path);
}

pub struct NoopJournal;

impl OperationJournal for NoopJournal {
    fn record(&self, _job: &OperationJob) {}
    fn finish(&self, _job_id: &str) {}
    fn temp_added(&self, _job_id: &str, _path: &Path) {}
    fn temp_removed(&self, _job_id: &str, _path: &Path) {}
}

#[derive(Default)]
pub struct EngineConfig {
    pub event_sink: Option<EventSink>,
    pub journal: Option<Arc<dyn OperationJournal>>,
    pub elevation: Option<Arc<dyn ElevationRunner>>,
    pub fault_injector: Option<Arc<dyn FaultInjector>>,
    pub archive: Option<Arc<ArchiveService>>,
    /// Phase 15: volume manager used for copy-out/copy-in and volume writes.
    pub volume: Option<Arc<VolumeManager>>,
}

// ---------------------------------------------------------------------------
// Internal job planning types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum HistoryOp {
    MoveExact {
        src: PathBuf,
        dst: PathBuf,
    },
    TrashPath {
        src: PathBuf,
    },
    RestoreTrash {
        trash_id: String,
        dst: PathBuf,
    },
    /// Permanently delete a folder entry on a volume (relative to `volume`).
    VolumeDelete {
        volume: String,
        entry: String,
    },
    /// Rename a folder entry on a volume (relative names inside `volume`).
    VolumeRename {
        volume: String,
        from: String,
        to: String,
    },
}

impl HistoryOp {
    fn primary_source(&self) -> &Path {
        match self {
            Self::MoveExact { src, .. } | Self::TrashPath { src } => src,
            Self::RestoreTrash { dst, .. } => dst,
            Self::VolumeDelete { volume, .. } | Self::VolumeRename { volume, .. } => {
                Path::new(volume)
            }
        }
    }

    fn primary_destination(&self) -> Option<&Path> {
        match self {
            Self::MoveExact { dst, .. } => Some(dst),
            Self::RestoreTrash { dst, .. } => Some(dst),
            Self::TrashPath { .. } | Self::VolumeDelete { .. } | Self::VolumeRename { .. } => None,
        }
    }
}

#[derive(Clone)]
struct HistoryEntry {
    descriptor: HistoryDescriptor,
    action: Vec<HistoryOp>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum HistoryStack {
    Undo,
    Redo,
}

#[derive(Clone)]
struct HistoryContext {
    descriptor: HistoryDescriptor,
    from_stack: HistoryStack,
    original: HistoryEntry,
}

#[derive(Clone)]
enum TaskSpec {
    Request {
        kind: OperationKind,
        sources: Vec<PathBuf>,
        destination: Option<PathBuf>,
        name: Option<String>,
        template: Option<String>,
    },
    History {
        ops: Vec<HistoryOp>,
    },
    Elevated {
        ops: Vec<(ElevatedOp, PathBuf)>,
    },
    Extract {
        archive_path: String,
        entries: Vec<String>,
        destination: PathBuf,
        allow_symlinks: bool,
        password: Option<String>,
    },
    Compress {
        sources: Vec<PathBuf>,
        output: PathBuf,
        format: String,
        level: String,
        password: Option<String>,
    },
    VolumeCopyOut {
        volume: String,
        entries: Vec<String>,
        destination: PathBuf,
    },
    VolumeCopyIn {
        volume: String,
        sources: Vec<PathBuf>,
        move_source: bool,
    },
    VolumeCreate {
        volume: String,
        name: String,
        template: Option<String>,
    },
    VolumeRename {
        volume: String,
        old_rel: String,
        new_name: String,
    },
    VolumeDelete {
        volume: String,
        entries: Vec<String>,
    },
}

type PlannedRequest = (Vec<String>, Option<String>, Vec<JobItem>, TaskSpec);

#[derive(Clone)]
struct JobSpecInternal {
    task: TaskSpec,
    origin: JobOrigin,
    kind: OperationKind,
    flags: TransferFlags,
    history: Option<HistoryContext>,
}

#[derive(Default, Debug, Clone)]
struct OutcomeRecorder {
    /// (source, destination) pairs that were fully moved.
    moved: Vec<(PathBuf, PathBuf)>,
    /// Destination paths created/overwritten by copy operations (top-level).
    copied_created: Vec<PathBuf>,
    /// (original path, trash entry id) pairs.
    trashed: Vec<(PathBuf, String)>,
    /// (trash entry id, restored path) pairs.
    restored: Vec<(String, PathBuf)>,
    /// Volume folder location path and relative entry created on the volume.
    volume_created: Vec<(String, String)>,
    /// Volume folder location path, old relative entry, new relative entry.
    volume_renamed: Vec<(String, String, String)>,
}

impl OutcomeRecorder {
    fn inverse_ops(&self) -> Vec<HistoryOp> {
        let mut ops = Vec::new();
        // Remove created volume entries first so a moved-in local source can be
        // restored from Trash afterwards.
        for (volume, entry) in &self.volume_created {
            ops.push(HistoryOp::VolumeDelete {
                volume: volume.clone(),
                entry: entry.clone(),
            });
        }
        // Restore trashed containers before moving children back into them
        // (e.g. redo of New Folder With Items: folder first, then its items).
        for (original, trash_id) in &self.trashed {
            ops.push(HistoryOp::RestoreTrash {
                trash_id: trash_id.clone(),
                dst: original.clone(),
            });
        }
        for (from, to) in &self.moved {
            ops.push(HistoryOp::MoveExact {
                src: to.clone(),
                dst: from.clone(),
            });
        }
        for (volume, old, new) in &self.volume_renamed {
            ops.push(HistoryOp::VolumeRename {
                volume: volume.clone(),
                from: new.clone(),
                to: old.clone(),
            });
        }
        // Created containers/items are trashed after moved children leave them
        // (e.g. undo of New Folder With Items).
        for created in &self.copied_created {
            ops.push(HistoryOp::TrashPath {
                src: created.clone(),
            });
        }
        for (_trash_id, restored_path) in &self.restored {
            ops.push(HistoryOp::TrashPath {
                src: restored_path.clone(),
            });
        }
        ops
    }
}

// ---------------------------------------------------------------------------
// Engine shared state
// ---------------------------------------------------------------------------

struct ProgressRuntime {
    last_emit: Instant,
    sample_time: Instant,
    sample_bytes: u64,
    smoothed_speed: f64,
}

struct EngineState {
    jobs: Vec<OperationJob>,
    specs: HashMap<JobId, JobSpecInternal>,
    controls: HashMap<JobId, TransferControl>,
    progress: HashMap<JobId, ProgressRuntime>,
    conflict_resolutions: HashMap<String, ConflictResolution>,
    error_resolutions: HashMap<String, ErrorResolution>,
    undo_stack: Vec<HistoryEntry>,
    redo_stack: Vec<HistoryEntry>,
    active_job_id: Option<JobId>,
}

/// Bounds retained Job Center history in memory (terminal jobs only; active
/// jobs are never dropped). Mirrors the automatic runtime cleanup policy.
const MAX_RETAINED_JOBS: usize = 200;
const MAX_HISTORY_ENTRIES: usize = 50;

fn prune_terminal_jobs(state: &mut EngineState) {
    if state.jobs.len() <= MAX_RETAINED_JOBS {
        return;
    }
    let mut excess = state.jobs.len() - MAX_RETAINED_JOBS;
    state.jobs.retain(|job| {
        if excess > 0 && job.status.is_terminal() {
            excess -= 1;
            false
        } else {
            true
        }
    });
}

fn push_history_entry(stack: &mut Vec<HistoryEntry>, entry: HistoryEntry) {
    stack.push(entry);
    if stack.len() > MAX_HISTORY_ENTRIES {
        let overflow = stack.len() - MAX_HISTORY_ENTRIES;
        stack.drain(0..overflow);
    }
}

struct EngineInner {
    state: Mutex<EngineState>,
    cv: Condvar,
    event_sink: Mutex<Option<EventSink>>,
    journal: Mutex<Option<Arc<dyn OperationJournal>>>,
    elevation: Mutex<Option<Arc<dyn ElevationRunner>>>,
    fault_injector: Option<Arc<dyn FaultInjector>>,
    archive: Arc<ArchiveService>,
    volume: Option<Arc<VolumeManager>>,
    default_flags: Mutex<TransferFlags>,
    shutdown: AtomicBool,
}

impl EngineInner {
    fn call_sink(&self, job: OperationJob) {
        let sink = self.event_sink.lock().clone();
        if let Some(sink) = sink {
            sink(job);
        }
    }

    fn persist_job(&self, job: &OperationJob) {
        let journal = self.journal.lock().clone();
        if let Some(journal) = journal {
            if job.status.is_terminal() {
                journal.finish(&job.id);
            } else {
                journal.record(job);
            }
        }
    }

    fn update_job<F: FnOnce(&mut OperationJob)>(
        &self,
        id: &str,
        force_emit: bool,
        persist: bool,
        f: F,
    ) -> Option<OperationJob> {
        let (snapshot, emit) = {
            let mut state = self.state.lock();
            let EngineState { jobs, progress, .. } = &mut *state;
            let job = jobs.iter_mut().find(|job| job.id == id)?;
            f(job);
            let now = Instant::now();
            let should_emit = force_emit
                || progress
                    .get(id)
                    .map(|runtime| {
                        now.duration_since(runtime.last_emit) >= Duration::from_millis(50)
                    })
                    .unwrap_or(true);
            if should_emit {
                if let Some(runtime) = progress.get_mut(id) {
                    runtime.last_emit = now;
                }
            }
            let snapshot = if should_emit || persist {
                Some(job.clone())
            } else {
                None
            };
            (snapshot, should_emit)
        };
        let mut result = None;
        if let Some(job) = snapshot {
            if persist {
                self.persist_job(&job);
            }
            if emit {
                self.call_sink(job.clone());
            }
            result = Some(job);
        }
        result
    }

    fn progress_delta(&self, id: &str, delta: i64) {
        let emit = {
            let mut state = self.state.lock();
            let EngineState { jobs, progress, .. } = &mut *state;
            let Some(job) = jobs.iter_mut().find(|job| job.id == id) else {
                return;
            };
            let new_done = ((job.bytes_done as i64) + delta).max(0) as u64;
            job.bytes_done = new_done;
            let total = job.bytes_total;
            let now = Instant::now();
            let runtime = progress
                .entry(id.to_string())
                .or_insert_with(|| ProgressRuntime {
                    last_emit: now,
                    sample_time: now,
                    sample_bytes: new_done,
                    smoothed_speed: 0.0,
                });
            let elapsed = now.duration_since(runtime.sample_time).as_secs_f64();
            if elapsed >= 0.25 {
                let bytes_delta = new_done.saturating_sub(runtime.sample_bytes);
                let instant = bytes_delta as f64 / elapsed;
                runtime.smoothed_speed = if runtime.smoothed_speed <= 0.0 {
                    instant
                } else {
                    runtime.smoothed_speed * 0.7 + instant * 0.3
                };
                runtime.sample_time = now;
                runtime.sample_bytes = new_done;
                job.bytes_per_sec = runtime.smoothed_speed.max(0.0) as u64;
                if total > new_done && runtime.smoothed_speed > 1.0 {
                    job.eta_ms =
                        Some(((total - new_done) as f64 / runtime.smoothed_speed * 1000.0) as u64);
                } else if total > 0 && new_done >= total {
                    job.eta_ms = Some(0);
                } else {
                    job.eta_ms = None;
                }
            }
            let should_emit = now.duration_since(runtime.last_emit) >= Duration::from_millis(50);
            if should_emit {
                runtime.last_emit = now;
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(job) = emit {
            self.call_sink(job);
        }
    }

    fn set_bytes_done_absolute(&self, id: &str, done: u64) {
        let current = {
            let state = self.state.lock();
            state
                .jobs
                .iter()
                .find(|job| job.id == id)
                .map(|job| job.bytes_done)
                .unwrap_or(0)
        };
        if done > current {
            self.progress_delta(id, (done - current) as i64);
        }
    }

    fn set_current_path(&self, id: &str, source: &Path, destination: Option<&Path>) {
        let _ = destination;
        let emit = {
            let mut state = self.state.lock();
            let EngineState { jobs, progress, .. } = &mut *state;
            let Some(job) = jobs.iter_mut().find(|job| job.id == id) else {
                return;
            };
            job.current_path = Some(source.to_string_lossy().to_string());
            let done = job.bytes_done;
            let now = Instant::now();
            let runtime = progress
                .entry(id.to_string())
                .or_insert_with(|| ProgressRuntime {
                    last_emit: now - Duration::from_millis(60),
                    sample_time: now,
                    sample_bytes: done,
                    smoothed_speed: 0.0,
                });
            if now.duration_since(runtime.last_emit) >= Duration::from_millis(60) {
                runtime.last_emit = now;
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(job) = emit {
            self.call_sink(job);
        }
    }

    fn temp_added(&self, job_id: &str, path: &Path) {
        if let Some(journal) = self.journal.lock().clone() {
            journal.temp_added(job_id, path);
        }
    }

    fn temp_removed(&self, job_id: &str, path: &Path) {
        if let Some(journal) = self.journal.lock().clone() {
            journal.temp_removed(job_id, path);
        }
    }
}

// ---------------------------------------------------------------------------
// Public engine handle
// ---------------------------------------------------------------------------

/// Built-in New menu templates created without any external office suite or
/// OS template files. Keep in sync with the frontend New menu ids.
fn is_builtin_create_template(template: &str) -> bool {
    matches!(
        template,
        "folder"
            | "textDocument"
            | "bitmapImage"
            | "wordDocument"
            | "powerPoint"
            | "excelWorksheet"
            | "zipFolder"
    )
}

fn write_builtin_template(target: &Path, template: &str) -> Result<(), KestrelError> {
    match template {
        "bitmapImage" => {
            let bytes = minimal_bmp_bytes();
            fs::write(fs_path(target), bytes)
                .map_err(|error| KestrelError::from_io(&error, Some(target)))
        }
        "wordDocument" => write_zip_package(
            target,
            &[
                ("[Content_Types].xml", DOCX_CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", DOCX_RELS.as_bytes()),
                ("word/document.xml", DOCX_DOCUMENT.as_bytes()),
            ],
        ),
        "excelWorksheet" => write_zip_package(
            target,
            &[
                ("[Content_Types].xml", XLSX_CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", XLSX_RELS.as_bytes()),
                ("xl/workbook.xml", XLSX_WORKBOOK.as_bytes()),
                ("xl/_rels/workbook.xml.rels", XLSX_WORKBOOK_RELS.as_bytes()),
                ("xl/worksheets/sheet1.xml", XLSX_SHEET.as_bytes()),
                ("xl/styles.xml", XLSX_STYLES.as_bytes()),
            ],
        ),
        "powerPoint" => write_zip_package(
            target,
            &[
                ("[Content_Types].xml", PPTX_CONTENT_TYPES.as_bytes()),
                ("_rels/.rels", PPTX_RELS.as_bytes()),
                ("ppt/presentation.xml", PPTX_PRESENTATION.as_bytes()),
                (
                    "ppt/_rels/presentation.xml.rels",
                    PPTX_PRESENTATION_RELS.as_bytes(),
                ),
                ("ppt/slides/slide1.xml", PPTX_SLIDE.as_bytes()),
                (
                    "ppt/slides/_rels/slide1.xml.rels",
                    PPTX_SLIDE_RELS.as_bytes(),
                ),
                ("ppt/slideMasters/slideMaster1.xml", PPTX_MASTER.as_bytes()),
                (
                    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
                    PPTX_MASTER_RELS.as_bytes(),
                ),
                ("ppt/slideLayouts/slideLayout1.xml", PPTX_LAYOUT.as_bytes()),
                (
                    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
                    PPTX_LAYOUT_RELS.as_bytes(),
                ),
                ("ppt/theme/theme1.xml", PPTX_THEME.as_bytes()),
            ],
        ),
        "zipFolder" => write_zip_package(target, &[]),
        _ => fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(fs_path(target))
            .map(|_| ())
            .map_err(|error| KestrelError::from_io(&error, Some(target))),
    }
}

fn write_zip_package(target: &Path, entries: &[(&str, &[u8])]) -> Result<(), KestrelError> {
    let file = fs::File::create(fs_path(target))
        .map_err(|error| KestrelError::from_io(&error, Some(target)))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default();
    for (name, bytes) in entries {
        zip.start_file(*name, options).map_err(|error| {
            KestrelError::internal("Could not create the built-in document template.")
                .with_detail(error.to_string())
        })?;
        zip.write_all(bytes)
            .map_err(|error| KestrelError::from_io(&error, Some(target)))?;
    }
    zip.finish().map_err(|error| {
        KestrelError::internal("Could not finish the built-in document template.")
            .with_detail(error.to_string())
    })?;
    Ok(())
}

fn minimal_bmp_bytes() -> Vec<u8> {
    let width: u32 = 16;
    let height: u32 = 16;
    let row_bytes = width * 3;
    let pixel_bytes = row_bytes * height;
    let file_size = 54 + pixel_bytes;
    let mut out = Vec::with_capacity(file_size as usize);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&file_size.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&24u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&pixel_bytes.to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    // 16x16 24-bit BGR pixels (bottom-up), soft blue-grey fill.
    for _ in 0..(width * height) {
        out.extend_from_slice(&[230, 220, 205]);
    }
    out
}

const DOCX_CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
const DOCX_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
const DOCX_DOCUMENT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/><w:sectPr/></w:body></w:document>"#;

const XLSX_CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#;
const XLSX_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
const XLSX_WORKBOOK: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
const XLSX_WORKBOOK_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
const XLSX_SHEET: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#;
const XLSX_STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs></styleSheet>"#;

const PPTX_CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>"#;
const PPTX_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#;
const PPTX_PRESENTATION: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#;
const PPTX_PRESENTATION_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#;
const PPTX_SLIDE: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="10058400" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Click to add title</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#;
const PPTX_SLIDE_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#;
const PPTX_MASTER: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>"#;
const PPTX_MASTER_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>"#;
const PPTX_LAYOUT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#;
const PPTX_LAYOUT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#;
const PPTX_THEME: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>"#;

pub struct OperationEngine {
    inner: Arc<EngineInner>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl OperationEngine {
    /// Constructs the engine and starts its worker thread. Fails with a typed
    /// error instead of panicking when the OS cannot spawn the worker.
    pub fn try_new(config: EngineConfig) -> Result<Self, KestrelError> {
        let inner = Arc::new(EngineInner {
            state: Mutex::new(EngineState {
                jobs: Vec::new(),
                specs: HashMap::new(),
                controls: HashMap::new(),
                progress: HashMap::new(),
                conflict_resolutions: HashMap::new(),
                error_resolutions: HashMap::new(),
                undo_stack: Vec::new(),
                redo_stack: Vec::new(),
                active_job_id: None,
            }),
            cv: Condvar::new(),
            event_sink: Mutex::new(config.event_sink),
            journal: Mutex::new(config.journal),
            elevation: Mutex::new(config.elevation),
            fault_injector: config.fault_injector,
            archive: config.archive.unwrap_or_else(|| {
                Arc::new(ArchiveService::new(
                    std::env::temp_dir()
                        .join(format!("kestrel-archive-ops-{}", std::process::id())),
                ))
            }),
            volume: config.volume,
            default_flags: Mutex::new(TransferFlags {
                preserve_timestamps: true,
                verify_copy: false,
            }),
            shutdown: AtomicBool::new(false),
        });
        let worker_inner = Arc::clone(&inner);
        let handle = std::thread::Builder::new()
            .name("kestrel-ops".to_string())
            .spawn(move || worker_loop(worker_inner))
            .map_err(|error| {
                KestrelError::internal("Unable to start the operation engine worker.")
                    .with_detail(error.to_string())
            })?;
        Ok(Self {
            inner,
            worker: Mutex::new(Some(handle)),
        })
    }

    pub fn set_default_transfer_flags(&self, flags: TransferFlags) {
        *self.inner.default_flags.lock() = flags;
    }

    pub fn set_event_sink(&self, sink: Option<EventSink>) {
        *self.inner.event_sink.lock() = sink;
    }

    pub fn set_elevation_runner(&self, runner: Option<Arc<dyn ElevationRunner>>) {
        *self.inner.elevation.lock() = runner;
    }

    pub fn list_jobs(&self) -> Vec<OperationJob> {
        self.inner.state.lock().jobs.clone()
    }

    pub fn get_job(&self, id: &str) -> Option<OperationJob> {
        self.inner
            .state
            .lock()
            .jobs
            .iter()
            .find(|job| job.id == id)
            .cloned()
    }

    pub fn start_operation(&self, request: OperationRequest) -> Result<OperationJob, KestrelError> {
        let kind = request.kind;
        let destination_name = request
            .destination
            .as_deref()
            .and_then(|dest| Path::new(dest).file_name())
            .map(|name| name.to_string_lossy().to_string());
        let default_flags = *self.inner.default_flags.lock();
        let flags = TransferFlags {
            preserve_timestamps: request
                .preserve_timestamps
                .unwrap_or(default_flags.preserve_timestamps),
            verify_copy: request.verify_copy.unwrap_or(default_flags.verify_copy),
        };
        let job_id = uuid::Uuid::new_v4().to_string();
        let (sources_display, destination_display, items, task) =
            self.plan_request(&job_id, &request)?;
        let total_items = items.len() as u64;
        let planned_bytes_total: u64 = items.iter().map(|item| item.bytes_total).sum();
        let job = OperationJob {
            id: job_id.clone(),
            kind,
            origin: JobOrigin::User,
            status: JobStatus::Queued,
            sources: sources_display,
            destination: destination_display,
            created_at: now_ms(),
            started_at: None,
            finished_at: None,
            items,
            total_items,
            completed_items: 0,
            skipped_items: 0,
            failed_items: 0,
            bytes_total: planned_bytes_total,
            bytes_done: 0,
            current_path: None,
            bytes_per_sec: 0,
            eta_ms: None,
            pending_conflict: None,
            pending_error: None,
            summary: None,
            created_paths: Vec::new(),
            undoable: kind.is_undoable(),
            can_retry_failed: false,
            cancel_requested: false,
            warnings: Vec::new(),
            elevated: false,
        };
        let descriptor = HistoryDescriptor {
            kind,
            item_count: job.sources.len() as u64,
            destination_name,
        };
        let spec = JobSpecInternal {
            task,
            origin: JobOrigin::User,
            kind,
            flags,
            history: None,
        };
        let _ = descriptor;
        {
            let mut state = self.inner.state.lock();
            state.jobs.push(job.clone());
            prune_terminal_jobs(&mut state);
            state.specs.insert(job_id.clone(), spec);
            state
                .controls
                .insert(job_id.clone(), TransferControl::new());
            state.redo_stack.clear();
        }
        self.inner.persist_job(&job);
        self.inner.call_sink(job.clone());
        self.inner.cv.notify_all();
        Ok(job)
    }

    fn plan_volume_request(
        &self,
        job_id: &str,
        request: &OperationRequest,
        volume: &str,
    ) -> Result<PlannedRequest, KestrelError> {
        let manager = self.inner.volume.clone().ok_or_else(|| {
            KestrelError::unsupported("Volume operations are not available in this build.")
        })?;
        let location = LocationRef::new(ProviderKind::Volume, volume.to_string(), "Volume");
        let (session, folder_inner) = manager
            .session_for_location(&location)
            .map_err(|error| error.to_kestrel())?;
        let fs_kind = session.registration.fs_kind;
        let item_id = |index: usize| format!("item-{}-{index}", &job_id[..8.min(job_id.len())]);
        let writable = session.capabilities().write;
        let require_writable = || -> Result<(), KestrelError> {
            if writable {
                Ok(())
            } else {
                Err(kestrel_volume::fs::VolumeFsError::ReadOnly(
                    "This volume is read-only. Enable editing for this volume first.".into(),
                )
                .to_kestrel())
            }
        };
        match request.kind {
            OperationKind::Copy if request.sources.is_empty() => {
                // Copy-out: volume folder + relative entries -> local folder.
                let destination = request
                    .destination
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A destination folder is required.")
                    })?;
                let dest_meta = fs::symlink_metadata(fs_path(&destination))
                    .map_err(|error| KestrelError::from_io(&error, Some(&destination)))?;
                if !dest_meta.is_dir() {
                    return Err(KestrelError::new(
                        ErrorCode::NotADirectory,
                        "The destination is not a folder.",
                    )
                    .with_location(destination.display().to_string()));
                }
                if request.entries.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item to copy out of the volume.",
                    ));
                }
                let mut entries = Vec::new();
                let mut items = Vec::new();
                let mut sources_display = Vec::new();
                for (index, raw) in request.entries.iter().enumerate() {
                    let rel = normalize_inner_path(raw.trim()).map_err(|e| e.to_kestrel())?;
                    if rel.is_empty() {
                        return Err(KestrelError::invalid_input("A volume entry path is empty."));
                    }
                    let inner = join_inner_path(&folder_inner, &rel);
                    let meta = session.stat(&inner).map_err(|error| error.to_kestrel())?;
                    if meta.is_symlink || meta.kind == kestrel_volume::fs::VolumeItemKind::Symlink {
                        return Err(KestrelError::unsupported(
                            "Symbolic links on volumes are not copied in Kestrel v1.",
                        ));
                    }
                    let bytes = volume_tree_size(&session, &inner, 0)?;
                    let name = file_name_of(&rel).to_string();
                    let entry_location = volume_entry_location(volume, &inner);
                    let dest = destination.join(&name);
                    items.push(JobItem {
                        id: item_id(index),
                        source: entry_location.clone(),
                        destination: Some(dest.to_string_lossy().to_string()),
                        name,
                        kind: if meta.kind.is_folder() {
                            "folder"
                        } else {
                            "file"
                        }
                        .to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: bytes,
                        bytes_done: 0,
                        error: None,
                    });
                    sources_display.push(entry_location);
                    entries.push(rel);
                }
                Ok((
                    sources_display,
                    Some(destination.to_string_lossy().to_string()),
                    items,
                    TaskSpec::VolumeCopyOut {
                        volume: volume.to_string(),
                        entries,
                        destination,
                    },
                ))
            }
            OperationKind::Copy | OperationKind::Move if !request.sources.is_empty() => {
                // Copy-in / move-in: local sources -> writable volume folder.
                require_writable()?;
                if !folder_inner.is_empty() {
                    let meta = session
                        .stat(&folder_inner)
                        .map_err(|error| error.to_kestrel())?;
                    if !meta.kind.is_folder() {
                        return Err(KestrelError::new(
                            ErrorCode::NotADirectory,
                            "The destination is not a folder.",
                        )
                        .with_location(volume.to_string()));
                    }
                }
                let move_source = request.kind == OperationKind::Move;
                let mut sources = Vec::new();
                let mut items = Vec::new();
                for (index, raw) in request.sources.iter().enumerate() {
                    if raw.trim().is_empty() {
                        return Err(KestrelError::invalid_input("A source path is empty."));
                    }
                    let source = absolute_path(Path::new(raw))?;
                    let meta = fs::symlink_metadata(fs_path(&source))
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    if is_link_meta(&meta) {
                        return Err(KestrelError::unsupported(
                            "Symbolic links cannot be copied to a volume in Kestrel v1.",
                        )
                        .with_location(source.display().to_string()));
                    }
                    let name = source
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .ok_or_else(|| {
                            KestrelError::invalid_input(
                                "A drive or filesystem root cannot be copied to a volume.",
                            )
                            .with_location(source.display().to_string())
                        })?;
                    validate_new_name(fs_kind, &name).map_err(|error| error.to_kestrel())?;
                    let is_dir = meta.is_dir();
                    let stats = scan_tree_size(&source, &|| false)?;
                    if stats.links > 0 {
                        return Err(KestrelError::unsupported(
                            "Folders containing symbolic links cannot be copied to a volume in Kestrel v1.",
                        )
                        .with_location(source.display().to_string()));
                    }
                    let target_inner = join_inner_path(&folder_inner, &name);
                    let target_location = volume_entry_location(volume, &target_inner);
                    items.push(JobItem {
                        id: item_id(index),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(target_location.clone()),
                        name,
                        kind: if is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: stats.bytes,
                        bytes_done: 0,
                        error: None,
                    });
                    sources.push(source);
                }
                let display: Vec<String> = request.sources.clone();
                Ok((
                    display,
                    Some(volume.to_string()),
                    items,
                    TaskSpec::VolumeCopyIn {
                        volume: volume.to_string(),
                        sources,
                        move_source,
                    },
                ))
            }
            OperationKind::Create => {
                require_writable()?;
                if !folder_inner.is_empty() {
                    let meta = session
                        .stat(&folder_inner)
                        .map_err(|error| error.to_kestrel())?;
                    if !meta.kind.is_folder() {
                        return Err(KestrelError::new(
                            ErrorCode::NotADirectory,
                            "The destination is not a folder.",
                        )
                        .with_location(volume.to_string()));
                    }
                }
                let name = request
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| KestrelError::invalid_input("A name is required."))?
                    .to_string();
                validate_new_name(fs_kind, &name).map_err(|error| error.to_kestrel())?;
                let target_inner = join_inner_path(&folder_inner, &name);
                if session.stat(&target_inner).is_ok() {
                    return Err(KestrelError::new(
                        ErrorCode::AlreadyExists,
                        "An item with that name already exists.",
                    )
                    .with_location(volume_entry_location(volume, &target_inner)));
                }
                let template = request.template.clone();
                let is_folder = template.as_deref() == Some("folder");
                if let Some(template_value) = template.as_deref() {
                    if is_builtin_create_template(template_value) {
                        if !matches!(template_value, "folder" | "textDocument") {
                            return Err(KestrelError::unsupported(
                                "This template cannot be created directly on a volume in Kestrel v1; create it locally and copy it in.",
                            ));
                        }
                    } else {
                        let path = PathBuf::from(template_value);
                        let meta = fs::symlink_metadata(fs_path(&path))
                            .map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
                        if !meta.is_file() {
                            return Err(KestrelError::invalid_input(
                                "The selected template is not a file.",
                            )
                            .with_location(path.display().to_string()));
                        }
                    }
                }
                let target_text = volume_entry_location(volume, &target_inner);
                let items = vec![JobItem {
                    id: item_id(0),
                    source: target_text.clone(),
                    destination: Some(target_text.clone()),
                    name: name.clone(),
                    kind: if is_folder { "folder" } else { "file" }.to_string(),
                    status: ItemStatus::Pending,
                    bytes_total: 0,
                    bytes_done: 0,
                    error: None,
                }];
                Ok((
                    vec![target_text],
                    Some(volume.to_string()),
                    items,
                    TaskSpec::VolumeCreate {
                        volume: volume.to_string(),
                        name,
                        template,
                    },
                ))
            }
            OperationKind::Rename => {
                require_writable()?;
                if request.entries.len() != 1 {
                    return Err(KestrelError::invalid_input(
                        "Rename accepts exactly one item.",
                    ));
                }
                let old_rel = normalize_inner_path(request.entries[0].trim())
                    .map_err(|error| error.to_kestrel())?;
                if old_rel.is_empty() {
                    return Err(KestrelError::invalid_input("A source path is empty."));
                }
                let old_inner = join_inner_path(&folder_inner, &old_rel);
                let meta = session
                    .stat(&old_inner)
                    .map_err(|error| error.to_kestrel())?;
                let new_name = request
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| KestrelError::invalid_input("A name is required."))?
                    .to_string();
                validate_new_name(fs_kind, &new_name).map_err(|error| error.to_kestrel())?;
                let old_name = file_name_of(&old_rel);
                if old_name == new_name {
                    return Err(KestrelError::invalid_input("The name is unchanged."));
                }
                let new_rel = match old_rel.rsplit_once('/') {
                    Some((parent, _)) => format!("{parent}/{new_name}"),
                    None => new_name.clone(),
                };
                let new_inner = join_inner_path(&folder_inner, &new_rel);
                if session.stat(&new_inner).is_ok()
                    && !(is_case_insensitive(fs_kind)
                        && names_conflict(fs_kind, old_name, &new_name))
                {
                    return Err(KestrelError::new(
                        ErrorCode::AlreadyExists,
                        "An item with that name already exists.",
                    )
                    .with_location(volume_entry_location(volume, &new_inner)));
                }
                let old_location = volume_entry_location(volume, &old_inner);
                let new_location = volume_entry_location(volume, &new_inner);
                let items = vec![JobItem {
                    id: item_id(0),
                    source: old_location.clone(),
                    destination: Some(new_location),
                    name: new_name.clone(),
                    kind: if meta.kind.is_folder() {
                        "folder"
                    } else {
                        "file"
                    }
                    .to_string(),
                    status: ItemStatus::Pending,
                    bytes_total: if meta.kind.is_folder() { 0 } else { meta.size },
                    bytes_done: 0,
                    error: None,
                }];
                Ok((
                    vec![old_location],
                    Some(volume.to_string()),
                    items,
                    TaskSpec::VolumeRename {
                        volume: volume.to_string(),
                        old_rel,
                        new_name,
                    },
                ))
            }
            OperationKind::Delete => {
                require_writable()?;
                if request.entries.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item to delete.",
                    ));
                }
                let mut entries = Vec::new();
                let mut items = Vec::new();
                let mut sources_display = Vec::new();
                for (index, raw) in request.entries.iter().enumerate() {
                    let rel = normalize_inner_path(raw.trim()).map_err(|e| e.to_kestrel())?;
                    if rel.is_empty() {
                        return Err(KestrelError::invalid_input("An entry path is empty."));
                    }
                    let inner = join_inner_path(&folder_inner, &rel);
                    let meta = session.stat(&inner).map_err(|error| error.to_kestrel())?;
                    let location_text = volume_entry_location(volume, &inner);
                    items.push(JobItem {
                        id: item_id(index),
                        source: location_text.clone(),
                        destination: None,
                        name: file_name_of(&rel).to_string(),
                        kind: if meta.kind.is_folder() {
                            "folder"
                        } else {
                            "file"
                        }
                        .to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: if meta.kind.is_folder() { 0 } else { meta.size },
                        bytes_done: 0,
                        error: None,
                    });
                    sources_display.push(location_text);
                    entries.push(rel);
                }
                Ok((
                    sources_display,
                    Some(volume.to_string()),
                    items,
                    TaskSpec::VolumeDelete {
                        volume: volume.to_string(),
                        entries,
                    },
                ))
            }
            _ => Err(KestrelError::invalid_input(
                "This operation is not supported on volumes.",
            )),
        }
    }

    fn plan_request(
        &self,
        job_id: &str,
        request: &OperationRequest,
    ) -> Result<PlannedRequest, KestrelError> {
        if let Some(volume) = request
            .volume
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            return self.plan_volume_request(job_id, request, volume);
        }
        let kind = request.kind;
        match kind {
            OperationKind::Copy | OperationKind::Move => {
                let destination = request
                    .destination
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A destination folder is required.")
                    })?;
                let dest_meta = fs::symlink_metadata(fs_path(&destination))
                    .map_err(|error| KestrelError::from_io(&error, Some(&destination)))?;
                if !dest_meta.is_dir() {
                    return Err(KestrelError::new(
                        ErrorCode::NotADirectory,
                        "The destination is not a folder.",
                    )
                    .with_location(destination.display().to_string()));
                }
                if request.sources.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item to copy or move.",
                    ));
                }
                let mut sources = Vec::new();
                let mut items = Vec::new();
                for (index, raw) in request.sources.iter().enumerate() {
                    if raw.trim().is_empty() {
                        return Err(KestrelError::invalid_input("A source path is empty."));
                    }
                    let source = PathBuf::from(raw);
                    let meta = fs::symlink_metadata(fs_path(&source))
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    let name = source
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .ok_or_else(|| {
                            KestrelError::invalid_input(
                                "A drive or filesystem root cannot be copied or moved.",
                            )
                            .with_location(source.display().to_string())
                        })?;
                    if meta.is_dir() && would_create_cycle(&source, &destination) {
                        return Err(KestrelError::invalid_input(
                            "A folder cannot be copied or moved into itself.",
                        )
                        .with_location(source.display().to_string()));
                    }
                    let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: raw.clone(),
                        destination: Some(destination.join(&name).to_string_lossy().to_string()),
                        name,
                        kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: 0,
                        bytes_done: 0,
                        error: None,
                    });
                    sources.push(source);
                }
                Ok((
                    request.sources.clone(),
                    Some(destination.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Request {
                        kind,
                        sources,
                        destination: Some(destination),
                        name: None,
                        template: None,
                    },
                ))
            }
            OperationKind::Trash | OperationKind::Delete => {
                if request.sources.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item to delete.",
                    ));
                }
                let mut sources = Vec::new();
                let mut items = Vec::new();
                for (index, raw) in request.sources.iter().enumerate() {
                    if raw.trim().is_empty() {
                        return Err(KestrelError::invalid_input("A source path is empty."));
                    }
                    let source = absolute_path(Path::new(raw))?;
                    let meta = fs::symlink_metadata(fs_path(&source))
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    let name = source
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .ok_or_else(|| {
                            KestrelError::invalid_input(
                                "A drive or filesystem root cannot be deleted.",
                            )
                            .with_location(source.display().to_string())
                        })?;
                    let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: source.to_string_lossy().to_string(),
                        destination: None,
                        name,
                        kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: 0,
                        bytes_done: 0,
                        error: None,
                    });
                    sources.push(source);
                }
                Ok((
                    sources
                        .iter()
                        .map(|path| path.to_string_lossy().to_string())
                        .collect(),
                    None,
                    items,
                    TaskSpec::Request {
                        kind,
                        sources,
                        destination: None,
                        name: None,
                        template: None,
                    },
                ))
            }
            OperationKind::Restore | OperationKind::DeleteFromTrash => {
                if request.sources.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one Trash item.",
                    ));
                }
                let listed = platform::list_trash()?;
                let mut items = Vec::new();
                let mut ids = Vec::new();
                for (index, id) in request.sources.iter().enumerate() {
                    let entry = listed.iter().find(|entry| entry.id == *id).ok_or_else(|| {
                        KestrelError::not_found("The Trash item no longer exists.")
                    })?;
                    let source_is_dir = entry.kind == "folder";
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: entry.id.clone(),
                        destination: if kind == OperationKind::Restore {
                            Some(entry.original_path.clone())
                        } else {
                            None
                        },
                        name: entry.name.clone(),
                        kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: entry.size,
                        bytes_done: 0,
                        error: None,
                    });
                    ids.push(entry.id.clone());
                }
                Ok((
                    ids,
                    None,
                    items,
                    TaskSpec::Request {
                        kind,
                        sources: request.sources.iter().map(PathBuf::from).collect(),
                        destination: None,
                        name: None,
                        template: None,
                    },
                ))
            }
            OperationKind::EmptyTrash => {
                let listed = platform::list_trash()?;
                let mut items = Vec::new();
                for (index, entry) in listed.iter().enumerate() {
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: entry.id.clone(),
                        destination: None,
                        name: entry.name.clone(),
                        kind: if entry.kind == "folder" {
                            "folder".to_string()
                        } else {
                            "file".to_string()
                        },
                        status: ItemStatus::Pending,
                        bytes_total: entry.size,
                        bytes_done: 0,
                        error: None,
                    });
                }
                Ok((
                    Vec::new(),
                    None,
                    items,
                    TaskSpec::Request {
                        kind,
                        sources: Vec::new(),
                        destination: None,
                        name: None,
                        template: None,
                    },
                ))
            }
            OperationKind::Create => {
                let dest_dir = request
                    .destination
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A destination folder is required.")
                    })?;
                let dest_meta = fs::symlink_metadata(fs_path(&dest_dir))
                    .map_err(|error| KestrelError::from_io(&error, Some(&dest_dir)))?;
                if !dest_meta.is_dir() {
                    return Err(KestrelError::new(
                        ErrorCode::NotADirectory,
                        "The destination is not a folder.",
                    )
                    .with_location(dest_dir.display().to_string()));
                }
                let name = request
                    .name
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| KestrelError::invalid_input("A name is required."))?;
                validate_name_for(name, cfg!(windows))?;
                let target = dest_dir.join(name);
                if fs::symlink_metadata(fs_path(&target)).is_ok() {
                    return Err(KestrelError::new(
                        ErrorCode::AlreadyExists,
                        "An item with that name already exists.",
                    )
                    .with_location(target.display().to_string()));
                }
                let template = request.template.clone();
                let is_folder = template.as_deref() == Some("folder");
                if let Some(template_path) = template.as_deref() {
                    if !is_builtin_create_template(template_path) {
                        let path = PathBuf::from(template_path);
                        let meta = fs::symlink_metadata(fs_path(&path))
                            .map_err(|error| KestrelError::from_io(&error, Some(&path)))?;
                        if !meta.is_file() {
                            return Err(KestrelError::invalid_input(
                                "The selected template is not a file.",
                            )
                            .with_location(path.display().to_string()));
                        }
                    }
                }
                let target_text = target.to_string_lossy().to_string();
                let items = vec![JobItem {
                    id: format!("item-{}-0", &job_id[..8.min(job_id.len())]),
                    source: target_text.clone(),
                    destination: Some(target_text.clone()),
                    name: name.to_string(),
                    kind: if is_folder { "folder" } else { "file" }.to_string(),
                    status: ItemStatus::Pending,
                    bytes_total: 0,
                    bytes_done: 0,
                    error: None,
                }];
                Ok((
                    vec![target_text],
                    Some(dest_dir.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Request {
                        kind,
                        sources: vec![target],
                        destination: Some(dest_dir),
                        name: Some(name.to_string()),
                        template,
                    },
                ))
            }
            OperationKind::Rename => {
                if request.sources.len() != 1 {
                    return Err(KestrelError::invalid_input(
                        "Rename accepts exactly one item.",
                    ));
                }
                let raw = request.sources[0].trim();
                if raw.is_empty() {
                    return Err(KestrelError::invalid_input("A source path is empty."));
                }
                let source = absolute_path(Path::new(raw))?;
                let meta = fs::symlink_metadata(fs_path(&source))
                    .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                let new_name = request
                    .name
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| KestrelError::invalid_input("A name is required."))?;
                validate_name_for(new_name, cfg!(windows))?;
                let old_name = source
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A drive or filesystem root cannot be renamed.")
                    })?;
                if old_name == new_name {
                    return Err(KestrelError::invalid_input("The name is unchanged."));
                }
                let parent = source.parent().ok_or_else(|| {
                    KestrelError::invalid_input("A drive or filesystem root cannot be renamed.")
                })?;
                let destination = parent.join(new_name);
                if fs::symlink_metadata(fs_path(&destination)).is_ok()
                    && !is_case_only_rename(&source, &destination)
                    && !(cfg!(windows) && same_file(&source, &destination))
                {
                    return Err(KestrelError::new(
                        ErrorCode::AlreadyExists,
                        "An item with that name already exists.",
                    )
                    .with_location(destination.display().to_string()));
                }
                let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
                let items = vec![JobItem {
                    id: format!("item-{}-0", &job_id[..8.min(job_id.len())]),
                    source: source.to_string_lossy().to_string(),
                    destination: Some(destination.to_string_lossy().to_string()),
                    name: new_name.to_string(),
                    kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                    status: ItemStatus::Pending,
                    bytes_total: if meta.is_file() { meta.len() } else { 0 },
                    bytes_done: 0,
                    error: None,
                }];
                Ok((
                    vec![source.to_string_lossy().to_string()],
                    Some(parent.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Request {
                        kind,
                        sources: vec![source],
                        destination: Some(destination),
                        name: Some(new_name.to_string()),
                        template: None,
                    },
                ))
            }
            OperationKind::Duplicate => {
                if request.sources.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item to duplicate.",
                    ));
                }
                let mut sources = Vec::new();
                let mut items = Vec::new();
                let mut first_parent: Option<PathBuf> = None;
                for (index, raw) in request.sources.iter().enumerate() {
                    if raw.trim().is_empty() {
                        return Err(KestrelError::invalid_input("A source path is empty."));
                    }
                    let source = absolute_path(Path::new(raw))?;
                    let meta = fs::symlink_metadata(fs_path(&source))
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
                    let target = duplicate_path(&source, source_is_dir);
                    let parent = target
                        .parent()
                        .map(Path::to_path_buf)
                        .unwrap_or_else(|| PathBuf::from("."));
                    if first_parent.is_none() {
                        first_parent = Some(parent);
                    }
                    let name = target
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .unwrap_or_default();
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(target.to_string_lossy().to_string()),
                        name,
                        kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: if meta.is_file() { meta.len() } else { 0 },
                        bytes_done: 0,
                        error: None,
                    });
                    sources.push(source);
                }
                let sources_display = sources
                    .iter()
                    .map(|path| path.to_string_lossy().to_string())
                    .collect();
                Ok((
                    sources_display,
                    first_parent.map(|path| path.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Request {
                        kind,
                        sources,
                        destination: None,
                        name: None,
                        template: None,
                    },
                ))
            }
            OperationKind::NewFolderWithItems => {
                let dest_dir = request
                    .destination
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A destination folder is required.")
                    })?;
                let dest_meta = fs::symlink_metadata(fs_path(&dest_dir))
                    .map_err(|error| KestrelError::from_io(&error, Some(&dest_dir)))?;
                if !dest_meta.is_dir() {
                    return Err(KestrelError::new(
                        ErrorCode::NotADirectory,
                        "The destination is not a folder.",
                    )
                    .with_location(dest_dir.display().to_string()));
                }
                if request.sources.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item for the new folder.",
                    ));
                }
                let base = request
                    .name
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or("New Folder With Items");
                validate_name_for(base, cfg!(windows))?;
                let folder_path = incremental_child_path(&dest_dir, base, true);
                let folder_name = folder_path
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| base.to_string());
                let folder_text = folder_path.to_string_lossy().to_string();
                let mut items = vec![JobItem {
                    id: format!("item-{}-0", &job_id[..8.min(job_id.len())]),
                    source: folder_text.clone(),
                    destination: Some(folder_text.clone()),
                    name: folder_name.clone(),
                    kind: "folder".to_string(),
                    status: ItemStatus::Pending,
                    bytes_total: 0,
                    bytes_done: 0,
                    error: None,
                }];
                let mut sources = Vec::new();
                for (index, raw) in request.sources.iter().enumerate() {
                    if raw.trim().is_empty() {
                        return Err(KestrelError::invalid_input("A source path is empty."));
                    }
                    let source = absolute_path(Path::new(raw))?;
                    let meta = fs::symlink_metadata(fs_path(&source))
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    if meta.is_dir() && would_create_cycle(&source, &folder_path) {
                        return Err(KestrelError::invalid_input(
                            "A folder cannot be moved into itself.",
                        )
                        .with_location(source.display().to_string()));
                    }
                    let name = source
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .ok_or_else(|| {
                            KestrelError::invalid_input(
                                "A drive or filesystem root cannot be moved.",
                            )
                            .with_location(source.display().to_string())
                        })?;
                    let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
                    items.push(JobItem {
                        id: format!("item-{}-{}", &job_id[..8.min(job_id.len())], index + 1),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(folder_path.join(&name).to_string_lossy().to_string()),
                        name,
                        kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: 0,
                        bytes_done: 0,
                        error: None,
                    });
                    sources.push(source);
                }
                let sources_display = sources
                    .iter()
                    .map(|path| path.to_string_lossy().to_string())
                    .collect();
                Ok((
                    sources_display,
                    Some(dest_dir.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Request {
                        kind,
                        sources,
                        destination: Some(dest_dir),
                        name: Some(folder_name),
                        template: None,
                    },
                ))
            }
            OperationKind::Extract => {
                let dest_dir = request
                    .destination
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A destination folder is required.")
                    })?;
                let archive_path = request
                    .archive
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| KestrelError::invalid_input("An archive is required."))?;
                let archive_path = ArchivePath::parse(archive_path)?;
                let (index, archive_file) = self
                    .inner
                    .archive
                    .index_for_location(&archive_path, request.password.as_deref())?;
                let effective_password = request
                    .password
                    .clone()
                    .filter(|value| !value.is_empty())
                    .or_else(|| self.inner.archive.password_for(&archive_file, None));
                let inner = archive_path.inner.clone();
                let selected = if request.entries.is_empty() {
                    index.list_children(&inner)
                } else {
                    let mut selected = Vec::new();
                    for raw in &request.entries {
                        let normalized = kestrel_archive::normalize_inner_dir(raw);
                        let entry = index.entry(&normalized).cloned().ok_or_else(|| {
                            KestrelError::not_found(format!(
                                "The archive entry '{raw}' could not be found."
                            ))
                        })?;
                        selected.push(entry);
                    }
                    selected
                };
                // Reject selections that are fully nested under another selected
                // folder so each path is extracted once.
                let mut filtered: Vec<kestrel_archive::ArchiveEntryInfo> = Vec::new();
                for entry in selected {
                    if filtered.iter().any(|existing| {
                        existing.is_dir && entry.path.starts_with(&format!("{}/", existing.path))
                    }) {
                        continue;
                    }
                    filtered.push(entry);
                }
                if filtered.is_empty() && !index.entries.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one item to extract.",
                    ));
                }
                let needs_password = filtered.iter().any(|entry| {
                    entry.encrypted
                        || index
                            .entries_under(&entry.path)
                            .iter()
                            .any(|child| child.encrypted)
                });
                if needs_password && effective_password.is_none() {
                    return Err(KestrelError::new(
                        ErrorCode::ArchiveEncrypted,
                        "Enter the archive password to extract encrypted items.",
                    )
                    .with_detail("password-required")
                    .with_location(archive_file));
                }
                let strip_prefix = if inner.is_empty() {
                    String::new()
                } else {
                    format!("{inner}/")
                };
                let mut items = Vec::new();
                let mut entries = Vec::new();
                let mut sources_display = Vec::new();
                for (position, entry) in filtered.iter().enumerate() {
                    let relative = entry
                        .path
                        .strip_prefix(&strip_prefix)
                        .unwrap_or(&entry.path)
                        .to_string();
                    if relative.is_empty() {
                        continue;
                    }
                    let destination = dest_dir.join(&relative);
                    let bytes_total = if entry.is_dir {
                        index.size_under(&entry.path)
                    } else if entry.is_symlink {
                        0
                    } else {
                        entry.size
                    };
                    items.push(JobItem {
                        id: format!("item-{}-{}", &job_id[..8.min(job_id.len())], position + 1),
                        source: entry.path.clone(),
                        destination: Some(destination.to_string_lossy().to_string()),
                        name: entry.name.clone(),
                        kind: if entry.is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total,
                        bytes_done: 0,
                        error: None,
                    });
                    entries.push(entry.path.clone());
                    sources_display.push(format!(
                        "{}::{}",
                        archive_path.archive_name(),
                        entry.path
                    ));
                }
                Ok((
                    sources_display,
                    Some(dest_dir.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Extract {
                        archive_path: archive_path.to_path(),
                        entries,
                        destination: dest_dir,
                        allow_symlinks: request.allow_symlinks.unwrap_or(false),
                        password: effective_password,
                    },
                ))
            }
            OperationKind::Compress => {
                let format =
                    CompressionFormat::parse(request.format.as_deref().unwrap_or("zip"))
                        .ok_or_else(|| KestrelError::invalid_input("Unknown archive format."))?;
                let level =
                    CompressionLevel::parse(request.level.as_deref().unwrap_or("normal"))
                        .ok_or_else(|| KestrelError::invalid_input("Unknown compression level."))?;
                if request.sources.is_empty() {
                    return Err(KestrelError::invalid_input(
                        "Select at least one file or folder to compress.",
                    ));
                }
                let destination = request
                    .destination
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .ok_or_else(|| {
                        KestrelError::invalid_input("A destination folder is required.")
                    })?;
                let dest_meta = fs::symlink_metadata(fs_path(&destination))
                    .map_err(|error| KestrelError::from_io(&error, Some(&destination)))?;
                if !dest_meta.is_dir() {
                    return Err(KestrelError::new(
                        ErrorCode::NotADirectory,
                        "The destination is not a folder.",
                    )
                    .with_location(destination.display().to_string()));
                }
                let mut sources = Vec::new();
                for raw in &request.sources {
                    if raw.trim().is_empty() {
                        return Err(KestrelError::invalid_input("A source path is empty."));
                    }
                    let source = absolute_path(Path::new(raw))?;
                    fs::symlink_metadata(fs_path(&source))
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    sources.push(source);
                }
                kestrel_archive::scan_compress_sources(&sources)?;
                let default_base = if sources.len() == 1 {
                    let source = &sources[0];
                    let name = source
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .unwrap_or_else(|| "Archive".to_string());
                    let meta = fs::symlink_metadata(fs_path(source)).ok();
                    if meta.map(|meta| meta.is_dir()).unwrap_or(false) {
                        name
                    } else {
                        kestrel_core::links::split_name_extension(&name)
                            .0
                            .to_string()
                    }
                } else {
                    "Archive".to_string()
                };
                let requested_name = request
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| value.to_string())
                    .unwrap_or(default_base);
                let file_name = normalize_archive_name(&requested_name, format);
                let output = unique_archive_path(&destination, &file_name);
                let mut items = Vec::new();
                let mut sources_display = Vec::new();
                for (position, source) in sources.iter().enumerate() {
                    let meta = fs::symlink_metadata(fs_path(source))
                        .map_err(|error| KestrelError::from_io(&error, Some(source)))?;
                    let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
                    let name = source
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .unwrap_or_else(|| source.to_string_lossy().to_string());
                    let bytes_total = if source_is_dir {
                        scan_tree_size(source, &|| false)
                            .map(|stats| stats.bytes)
                            .unwrap_or(0)
                    } else if meta.file_type().is_symlink() {
                        0
                    } else {
                        meta.len()
                    };
                    items.push(JobItem {
                        id: format!("item-{}-{}", &job_id[..8.min(job_id.len())], position + 1),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(output.to_string_lossy().to_string()),
                        name,
                        kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                        status: ItemStatus::Pending,
                        bytes_total,
                        bytes_done: 0,
                        error: None,
                    });
                    sources_display.push(source.to_string_lossy().to_string());
                }
                Ok((
                    sources_display,
                    Some(output.to_string_lossy().to_string()),
                    items,
                    TaskSpec::Compress {
                        sources,
                        output,
                        format: format.as_str().to_string(),
                        level: level.as_str().to_string(),
                        password: request.password.clone().filter(|value| !value.is_empty()),
                    },
                ))
            }
        }
    }

    pub fn pause_job(&self, job_id: &str) -> Result<OperationJob, KestrelError> {
        let control = {
            let mut state = self.inner.state.lock();
            let EngineState { jobs, controls, .. } = &mut *state;
            let Some(job) = jobs.iter_mut().find(|job| job.id == job_id) else {
                return Err(KestrelError::not_found("The operation no longer exists."));
            };
            if job.status != JobStatus::Running {
                return Ok(job.clone());
            }
            let control = controls
                .get(job_id)
                .cloned()
                .ok_or_else(|| KestrelError::invalid_input("The operation is not running."))?;
            control.pause();
            job.status = JobStatus::Paused;
            job.clone()
        };
        self.inner.persist_job(&control);
        self.inner.call_sink(control.clone());
        self.inner.cv.notify_all();
        Ok(control)
    }

    pub fn resume_job(&self, job_id: &str) -> Result<OperationJob, KestrelError> {
        let snapshot = {
            let mut state = self.inner.state.lock();
            let EngineState { jobs, controls, .. } = &mut *state;
            let Some(job) = jobs.iter_mut().find(|job| job.id == job_id) else {
                return Err(KestrelError::not_found("The operation no longer exists."));
            };
            if job.status != JobStatus::Paused {
                return Ok(job.clone());
            }
            if let Some(control) = controls.get(job_id) {
                control.resume();
            }
            job.status = JobStatus::Running;
            job.clone()
        };
        self.inner.persist_job(&snapshot);
        self.inner.call_sink(snapshot.clone());
        self.inner.cv.notify_all();
        Ok(snapshot)
    }

    pub fn cancel_job(&self, job_id: &str) -> Result<OperationJob, KestrelError> {
        let (snapshot, notify) = {
            let mut state = self.inner.state.lock();
            let EngineState {
                jobs,
                specs,
                controls,
                ..
            } = &mut *state;
            let Some(index) = jobs.iter().position(|job| job.id == job_id) else {
                return Err(KestrelError::not_found("The operation no longer exists."));
            };
            if jobs[index].status.is_terminal() {
                return Ok(jobs[index].clone());
            }
            if jobs[index].status == JobStatus::Queued {
                let snapshot = {
                    let job = &mut jobs[index];
                    job.status = JobStatus::Cancelled;
                    job.finished_at = Some(now_ms());
                    job.summary = Some(OperationSummary {
                        cancelled: true,
                        ..OperationSummary::default()
                    });
                    job.cancel_requested = false;
                    for item in &mut job.items {
                        if item.status == ItemStatus::Pending {
                            item.status = ItemStatus::Cancelled;
                        }
                    }
                    job.clone()
                };
                specs.remove(job_id);
                controls.remove(job_id);
                (snapshot, false)
            } else {
                if let Some(control) = controls.get(job_id) {
                    control.cancel();
                }
                let job = &mut jobs[index];
                job.cancel_requested = true;
                (job.clone(), true)
            }
        };
        if snapshot.status.is_terminal() {
            self.inner.persist_job(&snapshot);
        }
        self.inner.call_sink(snapshot.clone());
        if notify {
            self.inner.cv.notify_all();
        }
        Ok(snapshot)
    }

    pub fn resolve_conflict(
        &self,
        job_id: &str,
        resolution: ConflictResolution,
    ) -> Result<OperationJob, KestrelError> {
        let snapshot = {
            let mut state = self.inner.state.lock();
            let EngineState {
                jobs,
                conflict_resolutions,
                ..
            } = &mut *state;
            let job = jobs
                .iter_mut()
                .find(|job| job.id == job_id)
                .ok_or_else(|| KestrelError::not_found("The operation no longer exists."))?;
            let Some(pending) = &job.pending_conflict else {
                return Err(KestrelError::invalid_input("There is no pending conflict."));
            };
            if pending.id != resolution.conflict_id {
                return Err(KestrelError::invalid_input(
                    "The conflict prompt is no longer current.",
                ));
            }
            conflict_resolutions.insert(resolution.conflict_id.clone(), resolution);
            job.pending_conflict = None;
            if job.status == JobStatus::WaitingConflict {
                job.status = JobStatus::Running;
            }
            job.clone()
        };
        self.inner.persist_job(&snapshot);
        self.inner.call_sink(snapshot.clone());
        self.inner.cv.notify_all();
        Ok(snapshot)
    }

    pub fn resolve_error(
        &self,
        job_id: &str,
        resolution: ErrorResolution,
    ) -> Result<OperationJob, KestrelError> {
        let snapshot = {
            let mut state = self.inner.state.lock();
            let EngineState {
                jobs,
                error_resolutions,
                ..
            } = &mut *state;
            let job = jobs
                .iter_mut()
                .find(|job| job.id == job_id)
                .ok_or_else(|| KestrelError::not_found("The operation no longer exists."))?;
            let Some(pending) = &job.pending_error else {
                return Err(KestrelError::invalid_input(
                    "There is no pending error prompt.",
                ));
            };
            if pending.id != resolution.error_id {
                return Err(KestrelError::invalid_input(
                    "The error prompt is no longer current.",
                ));
            }
            error_resolutions.insert(resolution.error_id.clone(), resolution);
            job.pending_error = None;
            if job.status == JobStatus::WaitingError {
                job.status = JobStatus::Running;
            }
            job.clone()
        };
        self.inner.persist_job(&snapshot);
        self.inner.call_sink(snapshot.clone());
        self.inner.cv.notify_all();
        Ok(snapshot)
    }

    pub fn history_state(&self) -> HistoryState {
        let state = self.inner.state.lock();
        HistoryState {
            undo: state
                .undo_stack
                .last()
                .map(|entry| entry.descriptor.clone()),
            redo: state
                .redo_stack
                .last()
                .map(|entry| entry.descriptor.clone()),
        }
    }

    pub fn undo(&self) -> Result<OperationJob, KestrelError> {
        self.start_history_job(HistoryStack::Undo)
    }

    pub fn redo(&self) -> Result<OperationJob, KestrelError> {
        self.start_history_job(HistoryStack::Redo)
    }

    fn start_history_job(&self, stack: HistoryStack) -> Result<OperationJob, KestrelError> {
        // Pop the entry under a short lock, then build the job items outside
        // the state lock: item planning may stat files or enumerate the trash.
        let entry = {
            let mut state = self.inner.state.lock();
            match stack {
                HistoryStack::Undo => state.undo_stack.pop(),
                HistoryStack::Redo => state.redo_stack.pop(),
            }
            .ok_or_else(|| {
                KestrelError::invalid_input(match stack {
                    HistoryStack::Undo => "There is nothing to undo.",
                    HistoryStack::Redo => "There is nothing to redo.",
                })
            })?
        };
        let job_id = uuid::Uuid::new_v4().to_string();
        let flags = *self.inner.default_flags.lock();
        let items = match self.build_history_items(&job_id, &entry.action) {
            Ok(items) => items,
            Err(error) => {
                // Planning failed before any job was queued: put the history
                // entry back so the user can retry once the cause is fixed.
                let mut state = self.inner.state.lock();
                match stack {
                    HistoryStack::Undo => state.undo_stack.push(entry),
                    HistoryStack::Redo => state.redo_stack.push(entry),
                }
                return Err(error);
            }
        };
        let total_items = items.len() as u64;
        let first_source = entry
            .action
            .first()
            .map(|op| op.primary_source())
            .unwrap_or_else(|| Path::new(""));
        let destination = entry
            .action
            .iter()
            .find_map(|op| op.primary_destination().map(Path::to_path_buf));
        let (kind, origin) = match stack {
            HistoryStack::Undo => (entry.descriptor.kind, JobOrigin::Undo),
            HistoryStack::Redo => (entry.descriptor.kind, JobOrigin::Redo),
        };
        let job = OperationJob {
            id: job_id.clone(),
            kind,
            origin,
            status: JobStatus::Queued,
            sources: vec![first_source.to_string_lossy().to_string()],
            destination: destination.map(|path| path.to_string_lossy().to_string()),
            created_at: now_ms(),
            started_at: None,
            finished_at: None,
            items,
            total_items,
            completed_items: 0,
            skipped_items: 0,
            failed_items: 0,
            bytes_total: 0,
            bytes_done: 0,
            current_path: None,
            bytes_per_sec: 0,
            eta_ms: None,
            pending_conflict: None,
            pending_error: None,
            summary: None,
            created_paths: Vec::new(),
            undoable: true,
            can_retry_failed: false,
            cancel_requested: false,
            warnings: Vec::new(),
            elevated: false,
        };
        let spec = JobSpecInternal {
            task: TaskSpec::History {
                ops: entry.action.clone(),
            },
            origin,
            kind,
            flags,
            history: Some(HistoryContext {
                descriptor: entry.descriptor.clone(),
                from_stack: stack,
                original: entry.clone(),
            }),
        };
        {
            let mut state = self.inner.state.lock();
            state.jobs.push(job.clone());
            state.specs.insert(job_id.clone(), spec);
            state.controls.insert(job_id, TransferControl::new());
        }
        self.inner.persist_job(&job);
        self.inner.call_sink(job.clone());
        self.inner.cv.notify_all();
        Ok(job)
    }

    fn build_history_items(
        &self,
        job_id: &str,
        ops: &[HistoryOp],
    ) -> Result<Vec<JobItem>, KestrelError> {
        let mut items = Vec::new();
        for (index, op) in ops.iter().enumerate() {
            let source = match op {
                HistoryOp::MoveExact { src, .. } => src.to_path_buf(),
                HistoryOp::TrashPath { src } => src.clone(),
                HistoryOp::RestoreTrash { trash_id, .. } => {
                    // Resolve display info from the trash entry; the id stays the source id.
                    let listed = platform::list_trash().unwrap_or_default();
                    if let Some(entry) = listed.into_iter().find(|entry| entry.id == *trash_id) {
                        let name = entry.name.clone();
                        let kind = entry.kind.clone();
                        let bytes = entry.size;
                        items.push(JobItem {
                            id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                            source: trash_id.clone(),
                            destination: Some(
                                match op {
                                    HistoryOp::RestoreTrash { dst, .. } => dst,
                                    _ => unreachable!(),
                                }
                                .to_string_lossy()
                                .to_string(),
                            ),
                            name,
                            kind,
                            status: ItemStatus::Pending,
                            bytes_total: bytes,
                            bytes_done: 0,
                            error: None,
                        });
                    } else {
                        items.push(JobItem {
                            id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                            source: trash_id.clone(),
                            destination: Some(
                                match op {
                                    HistoryOp::RestoreTrash { dst, .. } => dst,
                                    _ => unreachable!(),
                                }
                                .to_string_lossy()
                                .to_string(),
                            ),
                            name: trash_id.clone(),
                            kind: "file".to_string(),
                            status: ItemStatus::Pending,
                            bytes_total: 0,
                            bytes_done: 0,
                            error: None,
                        });
                    }
                    continue;
                }
                HistoryOp::VolumeDelete { volume, entry } => {
                    let name = file_name_of(entry).to_string();
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: volume_entry_location(
                            volume,
                            &join_inner_path(
                                &kestrel_volume::VolumeLocationPath::parse(volume)
                                    .map(|parsed| parsed.inner)
                                    .unwrap_or_default(),
                                entry,
                            ),
                        ),
                        destination: None,
                        name,
                        kind: "file".to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: 0,
                        bytes_done: 0,
                        error: None,
                    });
                    continue;
                }
                HistoryOp::VolumeRename { volume, from, to } => {
                    let folder = kestrel_volume::VolumeLocationPath::parse(volume)
                        .map(|parsed| parsed.inner)
                        .unwrap_or_default();
                    let name = to.clone();
                    items.push(JobItem {
                        id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                        source: volume_entry_location(volume, &join_inner_path(&folder, from)),
                        destination: Some(volume_entry_location(
                            volume,
                            &join_inner_path(&folder, to),
                        )),
                        name,
                        kind: "file".to_string(),
                        status: ItemStatus::Pending,
                        bytes_total: 0,
                        bytes_done: 0,
                        error: None,
                    });
                    continue;
                }
            };
            let meta = fs::symlink_metadata(fs_path(&source)).ok();
            let name = source
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| source.to_string_lossy().to_string());
            let kind = meta
                .as_ref()
                .map(|meta| {
                    if meta.is_dir() && !is_link_meta(meta) {
                        "folder"
                    } else {
                        "file"
                    }
                })
                .unwrap_or("file");
            items.push(JobItem {
                id: format!("item-{}-{index}", &job_id[..8.min(job_id.len())]),
                source: source.to_string_lossy().to_string(),
                destination: op
                    .primary_destination()
                    .map(|dest| dest.to_string_lossy().to_string()),
                name,
                kind: kind.to_string(),
                status: ItemStatus::Pending,
                bytes_total: 0,
                bytes_done: 0,
                error: None,
            });
        }
        Ok(items)
    }

    pub fn retry_failed(&self, job_id: &str) -> Result<OperationJob, KestrelError> {
        let job = self
            .get_job(job_id)
            .ok_or_else(|| KestrelError::not_found("The operation no longer exists."))?;
        if !job.status.is_terminal() {
            return Err(KestrelError::invalid_input(
                "Wait for the operation to finish before retrying failed items.",
            ));
        }
        let failed_sources: Vec<String> = job
            .items
            .iter()
            .filter(|item| item.status == ItemStatus::Failed)
            .map(|item| item.source.clone())
            .collect();
        if failed_sources.is_empty() {
            return Err(KestrelError::invalid_input(
                "There are no failed items to retry.",
            ));
        }
        let request = OperationRequest {
            kind: job.kind,
            sources: failed_sources,
            destination: job.destination.clone(),
            ..OperationRequest::default()
        };
        self.start_operation(request)
    }

    pub fn retry_failed_elevated(&self, job_id: &str) -> Result<OperationJob, KestrelError> {
        let job = self
            .get_job(job_id)
            .ok_or_else(|| KestrelError::not_found("The operation no longer exists."))?;
        if self.inner.elevation.lock().is_none() {
            return Err(KestrelError::unsupported(
                "Administrator retry is not available on this build.",
            ));
        }
        if !matches!(
            job.kind,
            OperationKind::Copy | OperationKind::Move | OperationKind::Delete
        ) {
            return Err(KestrelError::invalid_input(
                "Administrator retry is only available for copy, move and delete operations.",
            ));
        }
        let errors: Vec<JobErrorRecord> = job
            .summary
            .as_ref()
            .map(|summary| {
                summary
                    .errors
                    .iter()
                    .filter(|error| error.code == "ACCESS_DENIED")
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if errors.is_empty() {
            return Err(KestrelError::invalid_input(
                "There are no access-denied failures to retry with administrator privileges.",
            ));
        }
        let flags = *self.inner.default_flags.lock();
        let job_id_new = uuid::Uuid::new_v4().to_string();
        let mut ops = Vec::new();
        let mut items = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (index, record) in errors.iter().enumerate() {
            let destination = match job.kind {
                OperationKind::Delete => None,
                _ => record.destination.clone(),
            };
            let kind_str = match job.kind {
                OperationKind::Copy => "copy",
                OperationKind::Move => "move",
                OperationKind::Delete => "delete",
                _ => unreachable!(),
            };
            let key = format!("{kind_str}:{}:{:?}", record.path, destination);
            if !seen.insert(key) {
                continue;
            }
            let Some(dest_path) = (match job.kind {
                OperationKind::Delete => Some(PathBuf::new()),
                _ => destination.as_ref().map(PathBuf::from),
            }) else {
                continue;
            };
            let op = ElevatedOp {
                kind: kind_str.to_string(),
                source: record.path.clone(),
                destination: destination.clone(),
            };
            let source_path = Path::new(&record.path);
            let meta = fs::symlink_metadata(fs_path(source_path)).ok();
            let source_is_dir = meta
                .as_ref()
                .map(|meta| meta.is_dir() && !is_link_meta(meta))
                .unwrap_or(false);
            let bytes = meta.as_ref().map(|meta| meta.len()).unwrap_or(0);
            items.push(JobItem {
                id: format!("item-{}-{index}", &job_id_new[..8.min(job_id_new.len())]),
                source: record.path.clone(),
                destination: destination.clone(),
                name: source_path
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| record.path.clone()),
                kind: if source_is_dir { "folder" } else { "file" }.to_string(),
                status: ItemStatus::Pending,
                bytes_total: bytes,
                bytes_done: 0,
                error: None,
            });
            ops.push((op, dest_path));
        }
        if items.is_empty() {
            return Err(KestrelError::invalid_input(
                "There are no access-denied failures that support administrator retry.",
            ));
        }
        let total_items = items.len() as u64;
        let job_snapshot = OperationJob {
            id: job_id_new.clone(),
            kind: job.kind,
            origin: JobOrigin::User,
            status: JobStatus::Queued,
            sources: items.iter().map(|item| item.source.clone()).collect(),
            destination: job.destination.clone(),
            created_at: now_ms(),
            started_at: None,
            finished_at: None,
            items,
            total_items,
            completed_items: 0,
            skipped_items: 0,
            failed_items: 0,
            bytes_total: 0,
            bytes_done: 0,
            current_path: None,
            bytes_per_sec: 0,
            eta_ms: None,
            pending_conflict: None,
            pending_error: None,
            summary: None,
            created_paths: Vec::new(),
            undoable: job.kind.is_undoable(),
            can_retry_failed: false,
            cancel_requested: false,
            warnings: vec![],
            elevated: true,
        };
        let spec = JobSpecInternal {
            task: TaskSpec::Elevated { ops },
            origin: JobOrigin::User,
            kind: job.kind,
            flags,
            history: None,
        };
        {
            let mut state = self.inner.state.lock();
            state.jobs.push(job_snapshot.clone());
            prune_terminal_jobs(&mut state);
            state.specs.insert(job_id_new.clone(), spec);
            state
                .controls
                .insert(job_id_new.clone(), TransferControl::new());
            state.redo_stack.clear();
        }
        self.inner.persist_job(&job_snapshot);
        self.inner.call_sink(job_snapshot.clone());
        self.inner.cv.notify_all();
        Ok(job_snapshot)
    }

    pub fn remove_job(&self, job_id: &str) -> Result<(), KestrelError> {
        let mut state = self.inner.state.lock();
        let Some(index) = state.jobs.iter().position(|job| job.id == job_id) else {
            return Ok(());
        };
        if !state.jobs[index].status.is_terminal() {
            return Err(KestrelError::invalid_input(
                "Cancel the operation before dismissing it.",
            ));
        }
        state.jobs.remove(index);
        state.progress.remove(job_id);
        Ok(())
    }
}

impl Drop for OperationEngine {
    fn drop(&mut self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
        {
            let state = self.inner.state.lock();
            for control in state.controls.values() {
                control.cancel();
            }
        }
        self.inner.cv.notify_all();
        if let Some(handle) = self.worker.lock().take() {
            let _ = handle.join();
        }
    }
}

fn volume_entry_location(volume: &str, inner: &str) -> String {
    match kestrel_volume::VolumeLocationPath::parse(volume) {
        Ok(mut parsed) => {
            parsed.inner = inner.trim_matches('/').to_string();
            parsed.to_path()
        }
        Err(_) => format!(
            "{}/{}",
            volume.trim_end_matches('/'),
            inner.trim_matches('/')
        ),
    }
}

fn volume_tree_size(
    session: &Arc<VolumeSession>,
    inner: &str,
    depth: usize,
) -> Result<u64, KestrelError> {
    if depth > 256 {
        return Err(KestrelError::invalid_input(
            "The volume folder is nested too deeply.",
        ));
    }
    let meta = session.stat(inner).map_err(|error| error.to_kestrel())?;
    if meta.is_symlink || meta.kind == kestrel_volume::fs::VolumeItemKind::Symlink {
        return Ok(0);
    }
    if meta.kind.is_folder() {
        let mut total = 0u64;
        for entry in session
            .read_dir(inner)
            .map_err(|error| error.to_kestrel())?
        {
            if entry.is_symlink || entry.kind == kestrel_volume::fs::VolumeItemKind::Symlink {
                continue;
            }
            let child = join_inner_path(inner, &entry.name);
            total = total.saturating_add(volume_tree_size(session, &child, depth + 1)?);
        }
        Ok(total)
    } else {
        Ok(meta.size)
    }
}

fn volume_remove_recursive(
    session: &Arc<VolumeSession>,
    inner: &str,
    depth: usize,
) -> Result<(), KestrelError> {
    let normalized = normalize_inner_path(inner).map_err(|error| error.to_kestrel())?;
    if normalized.is_empty() {
        return Err(KestrelError::invalid_input(
            "The volume root cannot be deleted.",
        ));
    }
    if depth > 256 {
        return Err(KestrelError::invalid_input(
            "The volume folder is nested too deeply.",
        ));
    }
    let meta = session
        .stat(&normalized)
        .map_err(|error| error.to_kestrel())?;
    if meta.kind.is_folder() && !meta.is_symlink {
        let entries = session
            .read_dir(&normalized)
            .map_err(|error| error.to_kestrel())?;
        for entry in entries {
            let child = join_inner_path(&normalized, &entry.name);
            volume_remove_recursive(session, &child, depth + 1)?;
        }
        session
            .remove_dir(&normalized)
            .map_err(|error| error.to_kestrel())?;
    } else {
        session
            .remove_file(&normalized)
            .map_err(|error| error.to_kestrel())?;
    }
    Ok(())
}

fn volume_keep_both_inner(
    session: &Arc<VolumeSession>,
    parent_inner: &str,
    name: &str,
    is_folder: bool,
) -> Result<String, KestrelError> {
    let (stem, extension) = if is_folder {
        (name.to_string(), None)
    } else {
        match name.rfind('.') {
            Some(index) if index > 0 => {
                (name[..index].to_string(), Some(name[index..].to_string()))
            }
            _ => (name.to_string(), None),
        }
    };
    for counter in 1u32..=100_000 {
        let candidate_name = match &extension {
            Some(ext) => format!("{stem} ({counter}){ext}"),
            None => format!("{stem} ({counter})"),
        };
        validate_new_name(session.registration.fs_kind, &candidate_name)
            .map_err(|error| error.to_kestrel())?;
        let candidate_inner = join_inner_path(parent_inner, &candidate_name);
        if session.stat(&candidate_inner).is_err() {
            return Ok(candidate_inner);
        }
    }
    Err(KestrelError::invalid_input(
        "Could not find an available name for the kept item.",
    ))
}

fn is_link_meta(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || (meta.file_attributes() & 0x400 != 0)
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn absolute_path(path: &Path) -> Result<PathBuf, KestrelError> {
    if path.is_absolute() {
        Ok(path.to_path_buf())
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .map_err(|error| KestrelError::from_io(&error, Some(path)))
    }
}

fn normalize_archive_name(name: &str, format: CompressionFormat) -> String {
    let trimmed = name.trim();
    let lower = trimmed.to_ascii_lowercase();
    let suffix = format!(".{}", format.extension());
    if lower.ends_with(&suffix) || (format == CompressionFormat::TarGz && lower.ends_with(".tgz")) {
        return trimmed.to_string();
    }
    let mut base = trimmed.to_string();
    for known in [".tar.gz", ".tgz", ".zip", ".7z", ".tar", ".gz"] {
        if lower.ends_with(known) {
            base = trimmed[..trimmed.len() - known.len()].to_string();
            break;
        }
    }
    if base.trim().is_empty() {
        base = "Archive".to_string();
    }
    format!("{base}{suffix}")
}

fn unique_archive_path(directory: &Path, file_name: &str) -> PathBuf {
    let candidate = directory.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let lower = file_name.to_ascii_lowercase();
    let (stem, extension) = if lower.ends_with(".tar.gz") {
        (&file_name[..file_name.len() - ".tar.gz".len()], ".tar.gz")
    } else {
        match file_name.rfind('.') {
            Some(index) if index > 0 => (&file_name[..index], &file_name[index..]),
            _ => (file_name, ""),
        }
    };
    for counter in 2..100_000u32 {
        let next = directory.join(format!("{stem} ({counter}){extension}"));
        if !next.exists() {
            return next;
        }
    }
    directory.join(format!("{stem} ({}){extension}", std::process::id()))
}

/// Ensures every existing component between `root` and `target` is a real
/// directory (never a symlink). Archive extraction must not follow symlinks
/// that already exist inside the destination folder.
fn ensure_extract_ancestors_are_real_dirs(root: &Path, target: &Path) -> Result<(), KestrelError> {
    let relative = target.strip_prefix(root).map_err(|_| {
        KestrelError::invalid_input("The archive entry escapes the destination folder.")
            .with_location(target.display().to_string())
    })?;
    let components: Vec<_> = relative.components().collect();
    let mut current = root.to_path_buf();
    for (index, component) in components.iter().enumerate() {
        current.push(component.as_os_str());
        let is_last = index + 1 == components.len();
        match fs::symlink_metadata(fs_path(&current)) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(KestrelError::invalid_input(
                    "Refusing to extract through a symbolic link inside the destination folder.",
                )
                .with_location(current.display().to_string()));
            }
            Ok(meta) if !is_last && !meta.is_dir() => {
                return Err(KestrelError::new(
                    ErrorCode::NotADirectory,
                    "A file exists where an archive folder is required.",
                )
                .with_location(current.display().to_string()));
            }
            _ => {}
        }
    }
    Ok(())
}

static OLD_BACKUP_COUNTER: AtomicUsize = AtomicUsize::new(1);

/// Backup sibling for a destination being replaced:
/// `.kestrel-old-<job>-<seq>~<original file name>`. Encoding the original name
/// after `~` lets crash recovery restore the backup to its real path.
fn old_part_path(destination: &Path, job_id: &str) -> PathBuf {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    let seq = OLD_BACKUP_COUNTER.fetch_add(1, Ordering::SeqCst);
    let safe_job: String = job_id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-')
        .take(40)
        .collect();
    let original: String = destination
        .file_name()
        .map(|name| {
            name.to_string_lossy()
                .chars()
                .filter(|ch| !ch.is_control())
                .take(120)
                .collect()
        })
        .unwrap_or_default();
    parent.join(format!(".kestrel-old-{safe_job}-{seq}~{original}"))
}

// ---------------------------------------------------------------------------
// Worker loop
// ---------------------------------------------------------------------------

fn worker_loop(inner: Arc<EngineInner>) {
    loop {
        let job_id = {
            let mut state = inner.state.lock();
            loop {
                if inner.shutdown.load(Ordering::SeqCst) {
                    return;
                }
                let EngineState {
                    jobs,
                    progress,
                    active_job_id,
                    ..
                } = &mut *state;
                if active_job_id.is_none() {
                    if let Some(job) = jobs.iter_mut().find(|job| job.status == JobStatus::Queued) {
                        job.status = JobStatus::Running;
                        job.started_at = Some(now_ms());
                        job.can_retry_failed = false;
                        if job.origin == JobOrigin::User && job.kind.is_undoable() {
                            job.undoable = true;
                        }
                        let id = job.id.clone();
                        *active_job_id = Some(id.clone());
                        let now = Instant::now();
                        progress.insert(
                            id.clone(),
                            ProgressRuntime {
                                last_emit: now,
                                sample_time: now,
                                sample_bytes: 0,
                                smoothed_speed: 0.0,
                            },
                        );
                        let snapshot = job.clone();
                        drop(state);
                        inner.persist_job(&snapshot);
                        inner.call_sink(snapshot);
                        break id;
                    }
                }
                inner.cv.wait(&mut state);
            }
        };
        let outcome = run_job(&inner, &job_id);
        finish_job(&inner, &job_id, outcome);
        {
            let mut state = inner.state.lock();
            state.active_job_id = None;
            state.controls.remove(&job_id);
            state.specs.remove(&job_id);
        }
        inner.cv.notify_all();
    }
}

#[derive(Default)]
struct RunOutcome {
    cancelled: bool,
    fatal_error: Option<KestrelError>,
    errors: Vec<JobErrorRecord>,
    outcomes: OutcomeRecorder,
    selection_paths: Vec<String>,
    warnings: Vec<String>,
    elapsed: Duration,
    completed_items: u64,
    skipped_items: u64,
    failed_items: u64,
}

fn run_job(inner: &Arc<EngineInner>, job_id: &str) -> RunOutcome {
    let started = Instant::now();
    let (spec, control, flags) = {
        let state = inner.state.lock();
        let Some(spec) = state.specs.get(job_id).cloned() else {
            return RunOutcome {
                fatal_error: Some(KestrelError::internal("The operation plan disappeared.")),
                elapsed: started.elapsed(),
                ..RunOutcome::default()
            };
        };
        let control = state
            .controls
            .get(job_id)
            .cloned()
            .unwrap_or_else(TransferControl::new);
        (spec.clone(), control, spec.flags)
    };
    let elevated_runner = inner.elevation.lock().clone();
    let errors_for_job = Arc::new(Mutex::new(Vec::<JobErrorRecord>::new()));
    let mut runtime = JobRuntime {
        engine: Arc::clone(inner),
        job_id: job_id.to_string(),
        control,
        flags,
        kind: spec.kind,
        default_conflict: None,
        skip_all_errors: false,
        errors: Vec::new(),
        item_error: None,
        current_item: None,
        elevated_runner,
        outcomes: OutcomeRecorder::default(),
        selection_paths: Vec::new(),
        warnings: Vec::new(),
        item_had_error: false,
        history_non_invertible: false,
    };
    let result = match &spec.task {
        TaskSpec::Request { .. } => runtime.execute_request(&spec),
        TaskSpec::History { ops } => runtime.execute_history(ops),
        TaskSpec::Elevated { ops } => runtime.execute_elevated(ops),
        TaskSpec::Extract {
            archive_path,
            entries,
            destination,
            allow_symlinks,
            password,
        } => runtime.execute_extract(
            archive_path,
            entries,
            destination,
            *allow_symlinks,
            password.clone(),
        ),
        TaskSpec::Compress {
            sources,
            output,
            format,
            level,
            password,
        } => runtime.execute_compress(sources, output, format, level, password.clone()),
        TaskSpec::VolumeCopyOut {
            volume,
            entries,
            destination,
        } => runtime.execute_volume_copy_out(volume, entries, destination),
        TaskSpec::VolumeCopyIn {
            volume,
            sources,
            move_source,
        } => runtime.execute_volume_copy_in(volume, sources, *move_source),
        TaskSpec::VolumeCreate {
            volume,
            name,
            template,
        } => runtime.execute_volume_create(volume, name, template.as_deref()),
        TaskSpec::VolumeRename {
            volume,
            old_rel,
            new_name,
        } => runtime.execute_volume_rename(volume, old_rel, new_name),
        TaskSpec::VolumeDelete { volume, entries } => {
            runtime.execute_volume_delete(volume, entries)
        }
    };
    if runtime.history_non_invertible {
        runtime.outcomes = OutcomeRecorder::default();
    }
    let mut outcome = RunOutcome {
        errors: runtime.errors,
        outcomes: runtime.outcomes,
        selection_paths: runtime.selection_paths,
        warnings: runtime.warnings,
        elapsed: started.elapsed(),
        ..RunOutcome::default()
    };
    let _ = errors_for_job;
    match result {
        Ok(()) => {
            let state = inner.state.lock();
            if let Some(job) = state.jobs.iter().find(|job| job.id == job_id) {
                outcome.completed_items = job.completed_items;
                outcome.skipped_items = job.skipped_items;
                outcome.failed_items = job.failed_items;
            }
        }
        Err(error) if error.code == ErrorCode::Cancelled => {
            outcome.cancelled = true;
            let state = inner.state.lock();
            if let Some(job) = state.jobs.iter().find(|job| job.id == job_id) {
                outcome.completed_items = job.completed_items;
                outcome.skipped_items = job.skipped_items;
                outcome.failed_items = job.failed_items;
            }
        }
        Err(error) => {
            outcome.fatal_error = Some(error);
            let state = inner.state.lock();
            if let Some(job) = state.jobs.iter().find(|job| job.id == job_id) {
                outcome.completed_items = job.completed_items;
                outcome.skipped_items = job.skipped_items;
                outcome.failed_items = job.failed_items;
            }
        }
    }
    outcome
}

fn finish_job(inner: &Arc<EngineInner>, job_id: &str, outcome: RunOutcome) {
    let job_after = {
        let mut state = inner.state.lock();
        let spec = state.specs.get(job_id).cloned();
        let EngineState {
            jobs,
            progress,
            undo_stack,
            redo_stack,
            ..
        } = &mut *state;
        let Some(job) = jobs.iter_mut().find(|job| job.id == job_id) else {
            return;
        };
        job.finished_at = Some(now_ms());
        job.pending_conflict = None;
        job.pending_error = None;
        job.cancel_requested = false;
        job.current_path = None;
        job.created_paths = outcome.selection_paths.clone();
        job.warnings.extend(outcome.warnings.clone());
        job.bytes_per_sec = 0;
        job.eta_ms = Some(0);
        let had_errors = !outcome.errors.is_empty() || outcome.failed_items > 0;
        let inverse = outcome.outcomes.inverse_ops();
        if let Some(error) = &outcome.fatal_error {
            let mut summary_errors = outcome.errors.clone();
            summary_errors.push(JobErrorRecord::from_error(error, Path::new(""), None));
            job.summary = Some(OperationSummary {
                completed: outcome.completed_items,
                skipped: outcome.skipped_items,
                failed: outcome.failed_items + 1,
                cancelled: false,
                errors: summary_errors,
            });
            job.status = JobStatus::Failed;
            job.can_retry_failed = outcome.failed_items > 0 && !job.elevated;
            // A history job that failed fatally must not consume its undo/redo
            // entry. With no completed step, put the original entry back on its
            // source stack; if some inversions already ran, keep those redoable
            // on the opposite stack instead.
            if let Some(ctx) = spec.as_ref().and_then(|spec| spec.history.as_ref()) {
                if inverse.is_empty() {
                    match ctx.from_stack {
                        HistoryStack::Undo => push_history_entry(undo_stack, ctx.original.clone()),
                        HistoryStack::Redo => push_history_entry(redo_stack, ctx.original.clone()),
                    }
                } else {
                    let entry = HistoryEntry {
                        descriptor: ctx.descriptor.clone(),
                        action: inverse.clone(),
                    };
                    match ctx.from_stack {
                        HistoryStack::Undo => push_history_entry(redo_stack, entry),
                        HistoryStack::Redo => push_history_entry(undo_stack, entry),
                    }
                }
            }
            let snapshot = job.clone();
            progress.remove(job_id);
            drop(state);
            inner.persist_job(&snapshot);
            inner.call_sink(snapshot.clone());
            return;
        }
        let status = if outcome.cancelled {
            JobStatus::Cancelled
        } else if had_errors {
            JobStatus::CompletedWithErrors
        } else {
            JobStatus::Completed
        };
        job.status = status;
        if matches!(
            status,
            JobStatus::Completed | JobStatus::CompletedWithErrors
        ) {
            job.bytes_done = job.bytes_total;
            job.eta_ms = Some(0);
        }
        job.summary = Some(OperationSummary {
            completed: outcome.completed_items,
            skipped: outcome.skipped_items,
            failed: outcome.failed_items,
            cancelled: outcome.cancelled,
            errors: outcome.errors.clone(),
        });
        job.undoable = job.kind.is_undoable() && !inverse.is_empty();
        job.can_retry_failed =
            outcome.failed_items > 0 && job.origin == JobOrigin::User && !job.elevated;
        let snapshot = job.clone();
        if let Some(spec) = &spec {
            if let Some(ctx) = &spec.history {
                match ctx.from_stack {
                    HistoryStack::Undo => {
                        if inverse.is_empty() {
                            // A completed undo that cannot be inverted (for
                            // example deleting a created volume entry) consumes
                            // the history entry instead of offering it again.
                            if snapshot.completed_items == 0 {
                                push_history_entry(undo_stack, ctx.original.clone());
                            }
                        } else {
                            push_history_entry(
                                redo_stack,
                                HistoryEntry {
                                    descriptor: ctx.descriptor.clone(),
                                    action: inverse.clone(),
                                },
                            );
                        }
                    }
                    HistoryStack::Redo => {
                        if inverse.is_empty() {
                            if snapshot.completed_items == 0 {
                                push_history_entry(redo_stack, ctx.original.clone());
                            }
                        } else {
                            push_history_entry(
                                undo_stack,
                                HistoryEntry {
                                    descriptor: ctx.descriptor.clone(),
                                    action: inverse.clone(),
                                },
                            );
                        }
                    }
                }
            } else if spec.origin == JobOrigin::User
                && spec.kind.is_undoable()
                && !inverse.is_empty()
            {
                let descriptor = HistoryDescriptor {
                    kind: spec.kind,
                    item_count: snapshot.sources.len().max(1) as u64,
                    destination_name: snapshot
                        .destination
                        .as_deref()
                        .and_then(|dest| Path::new(dest).file_name())
                        .map(|name| name.to_string_lossy().to_string()),
                };
                push_history_entry(
                    undo_stack,
                    HistoryEntry {
                        descriptor,
                        action: inverse,
                    },
                );
            }
        }
        progress.remove(job_id);
        snapshot
    };
    info!(
        job_id = %job_id,
        kind = job_after.kind.as_str(),
        status = ?job_after.status,
        completed = job_after.summary.as_ref().map(|s| s.completed).unwrap_or(0),
        skipped = job_after.summary.as_ref().map(|s| s.skipped).unwrap_or(0),
        failed = job_after.summary.as_ref().map(|s| s.failed).unwrap_or(0),
        bytes = job_after.bytes_done,
        elapsed_ms = outcome.elapsed.as_millis() as u64,
        "operation finished"
    );
    inner.persist_job(&job_after);
    inner.call_sink(job_after);
}

// ---------------------------------------------------------------------------
// Job runtime (single worker thread)
// ---------------------------------------------------------------------------

enum Recovery {
    Retry,
    Skip,
    ElevatedSuccess,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ExtractOutcome {
    Done,
    Skipped,
    Failed,
}

fn remove_dest_path(path: &Path, control: &TransferControl) -> Result<(), KestrelError> {
    control.checkpoint()?;
    match fs::symlink_metadata(fs_path(path)) {
        Ok(meta) => {
            if meta.is_dir() && !is_link_meta(&meta) {
                fs::remove_dir_all(fs_path(path))
                    .map_err(|error| KestrelError::from_io(&error, Some(path)))
            } else {
                fs::remove_file(fs_path(path))
                    .map_err(|error| KestrelError::from_io(&error, Some(path)))
            }
        }
        Err(_) => Ok(()),
    }
}

enum IoOutcome<T> {
    Done(T),
    Skipped,
    ElevatedDone,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TransferMode {
    Copy,
    Move,
}

enum NodeStatus {
    Done,
    Skipped,
    Failed,
}

struct NodeResult {
    status: NodeStatus,
    final_dest: Option<PathBuf>,
    had_error: bool,
}

struct MoveResult {
    had_error: bool,
    moved: bool,
}

enum VolumeCopyOutResult {
    Done { dest: PathBuf, created: bool },
    Skipped,
}

enum VolumeTransferResult {
    Done,
    Skipped,
}

struct JobRuntime {
    engine: Arc<EngineInner>,
    job_id: String,
    control: TransferControl,
    flags: TransferFlags,
    kind: OperationKind,
    default_conflict: Option<ConflictAction>,
    skip_all_errors: bool,
    errors: Vec<JobErrorRecord>,
    item_error: Option<JobErrorRecord>,
    current_item: Option<usize>,
    elevated_runner: Option<Arc<dyn ElevationRunner>>,
    outcomes: OutcomeRecorder,
    selection_paths: Vec<String>,
    warnings: Vec<String>,
    item_had_error: bool,
    /// Set when a history step permanently deletes volume entries and cannot
    /// be inverted (no redo entry is recorded).
    history_non_invertible: bool,
}

impl JobRuntime {
    fn execute_request(&mut self, spec: &JobSpecInternal) -> Result<(), KestrelError> {
        let TaskSpec::Request {
            kind,
            sources,
            destination,
            name,
            template,
        } = &spec.task
        else {
            return Ok(());
        };
        match kind {
            OperationKind::Copy | OperationKind::Move | OperationKind::Duplicate => {
                if *kind == OperationKind::Duplicate {
                    return self.run_duplicate(sources);
                }
                let Some(dest_dir) = destination.clone() else {
                    return Err(KestrelError::invalid_input(
                        "A destination folder is required.",
                    ));
                };
                self.preflight_local_sources(sources, Some(&dest_dir))?;
                self.warn_if_low_space(&dest_dir);
                self.run_local_transfer(*kind, sources, &dest_dir)
            }
            OperationKind::Trash | OperationKind::Delete => {
                self.preflight_local_sources(sources, None)?;
                match kind {
                    OperationKind::Trash => self.run_trash(sources),
                    OperationKind::Delete => self.run_permanent_delete(sources),
                    _ => unreachable!(),
                }
            }
            OperationKind::Restore => self.run_restore(sources),
            OperationKind::DeleteFromTrash => self.run_delete_from_trash(sources),
            OperationKind::EmptyTrash => self.run_empty_trash(),
            OperationKind::Create => self.run_create(destination, name, template.as_deref()),
            OperationKind::Rename => self.run_rename(sources, destination),
            OperationKind::NewFolderWithItems => {
                self.run_new_folder_with_items(sources, destination, name)
            }
            OperationKind::Extract | OperationKind::Compress => {
                Err(KestrelError::internal("Archive task plan mismatch."))
            }
        }
    }

    // ---- Phase 11 archive extract / compress --------------------------------

    fn resolve_archive_conflict(
        &mut self,
        source_label: &Path,
        destination: &Path,
        source_size: u64,
        source_is_dir: bool,
        can_merge: bool,
    ) -> Result<Option<ConflictAction>, KestrelError> {
        if let Some(action) = self.default_conflict {
            if action != ConflictAction::Merge || can_merge {
                return Ok(Some(action));
            }
        }
        let dst_meta = fs::symlink_metadata(fs_path(destination)).ok();
        let dst_is_dir = dst_meta
            .as_ref()
            .map(|meta| meta.is_dir() && !is_link_meta(meta))
            .unwrap_or(false);
        let id = uuid::Uuid::new_v4().to_string();
        let info = ConflictInfo {
            id: id.clone(),
            source_path: source_label.to_string_lossy().to_string(),
            destination_path: destination.to_string_lossy().to_string(),
            source_kind: if source_is_dir { "folder" } else { "file" }.to_string(),
            destination_kind: if dst_is_dir { "folder" } else { "file" }.to_string(),
            source_size,
            destination_size: dst_meta.as_ref().map(|meta| meta.len()).unwrap_or(0),
            source_modified_ms: None,
            destination_modified_ms: dst_meta.as_ref().and_then(metadata_modified_ms),
            can_merge: source_is_dir && dst_is_dir && can_merge,
        };
        let info_for_job = info.clone();
        self.engine.update_job(&self.job_id, true, true, |job| {
            job.status = JobStatus::WaitingConflict;
            job.pending_conflict = Some(info_for_job);
        });
        let resolution = loop {
            let mut state = self.engine.state.lock();
            if let Some(resolution) = state.conflict_resolutions.remove(&id) {
                break resolution;
            }
            if self.control.is_cancelled() || self.engine.shutdown.load(Ordering::SeqCst) {
                drop(state);
                self.engine.update_job(&self.job_id, true, true, |job| {
                    job.pending_conflict = None;
                    job.status = JobStatus::Running;
                });
                return Err(KestrelError::cancelled());
            }
            self.engine.cv.wait(&mut state);
        };
        self.engine.update_job(&self.job_id, true, true, |job| {
            job.pending_conflict = None;
            job.status = JobStatus::Running;
        });
        if resolution.action == ConflictAction::Merge && !info.can_merge {
            return Err(KestrelError::invalid_input(
                "Merge is only available for folder-to-folder conflicts.",
            ));
        }
        if resolution.apply_to_all {
            self.default_conflict = Some(resolution.action);
        }
        Ok(Some(resolution.action))
    }

    fn execute_extract(
        &mut self,
        archive_path_str: &str,
        entries: &[String],
        destination: &Path,
        allow_symlinks: bool,
        password: Option<String>,
    ) -> Result<(), KestrelError> {
        let archive_path = ArchivePath::parse(archive_path_str)?;
        let service = Arc::clone(&self.engine.archive);
        let (index, _) = service.index_for_location(&archive_path, password.as_deref())?;
        let dest_root = absolute_path(destination)?;
        let created_dest = !dest_root.exists();
        let selection_dest = dest_root.to_string_lossy().to_string();
        fs::create_dir_all(fs_path(&dest_root))
            .map_err(|error| KestrelError::from_io(&error, Some(&dest_root)))?;
        // Resolve symlinks in the destination root itself once; every entry
        // below is checked against real directories so a symlink inside the
        // destination can never redirect extracted files outside the root.
        let dest_root = fs::canonicalize(fs_path(&dest_root)).unwrap_or(dest_root);
        if created_dest && !self.selection_paths.contains(&selection_dest) {
            self.selection_paths.push(selection_dest);
        }
        let inner = archive_path.inner.clone();
        let strip_prefix = if inner.is_empty() {
            String::new()
        } else {
            format!("{inner}/")
        };
        let archive_name = archive_path.archive_name();
        for (item_index, top_path) in entries.iter().enumerate() {
            self.set_current_item(item_index)?;
            if self.control.is_cancelled() {
                return Err(KestrelError::cancelled());
            }
            let Some(top) = index.entry(top_path).cloned() else {
                let error = KestrelError::not_found("The archive entry could not be found.");
                let record = JobErrorRecord::from_error(&error, Path::new(top_path), None);
                self.record_error(record);
                self.finish_item(item_index, ItemStatus::Failed, None);
                continue;
            };
            let relative = top
                .path
                .strip_prefix(&strip_prefix)
                .unwrap_or(&top.path)
                .to_string();
            if relative.is_empty() {
                self.finish_item(item_index, ItemStatus::Skipped, None);
                continue;
            }
            let mut dest_top = dest_root.join(&relative);
            if !dest_top.starts_with(&dest_root) {
                self.warnings.push(format!(
                    "Skipped archive entry with an unsafe destination path: {}",
                    top.path
                ));
                self.finish_item(item_index, ItemStatus::Skipped, None);
                continue;
            }
            ensure_extract_ancestors_are_real_dirs(&dest_root, &dest_top)?;
            let mut item_failed = false;
            let mut item_skipped = false;
            if top.is_dir {
                if fs::symlink_metadata(fs_path(&dest_top)).is_ok() {
                    let dst_is_dir = fs::metadata(fs_path(&dest_top))
                        .map(|meta| meta.is_dir())
                        .unwrap_or(false);
                    let label = PathBuf::from(format!("{archive_name}::{}", top.path));
                    match self.resolve_archive_conflict(
                        &label,
                        &dest_top,
                        index.size_under(&top.path),
                        true,
                        dst_is_dir,
                    )? {
                        Some(ConflictAction::Skip) => {
                            self.finish_item(item_index, ItemStatus::Skipped, None);
                            continue;
                        }
                        Some(ConflictAction::Replace) => {
                            remove_dest_path(&dest_top, &self.control)?;
                        }
                        Some(ConflictAction::KeepBoth) => {
                            dest_top = keep_both_path(&dest_top, true);
                        }
                        Some(ConflictAction::Merge) | None => {}
                    }
                }
                fs::create_dir_all(fs_path(&dest_top))
                    .map_err(|error| KestrelError::from_io(&error, Some(&dest_top)))?;
                let descendants: Vec<kestrel_archive::ArchiveEntryInfo> = index
                    .entries_under(&top.path)
                    .into_iter()
                    .filter(|entry| entry.path != top.path)
                    .cloned()
                    .collect();
                for entry in descendants {
                    if self.control.is_cancelled() {
                        return Err(KestrelError::cancelled());
                    }
                    let Some(rel_child) = entry
                        .path
                        .strip_prefix(&format!("{}/", top.path))
                        .map(str::to_string)
                    else {
                        continue;
                    };
                    let mut dest_child = dest_top.join(&rel_child);
                    if !dest_child.starts_with(&dest_root) {
                        self.warnings
                            .push(format!("Skipped unsafe archive entry path: {}", entry.path));
                        continue;
                    }
                    // Reject extraction through any pre-existing symlink inside
                    // the destination (zip-slip via existing links).
                    ensure_extract_ancestors_are_real_dirs(&dest_root, &dest_child)?;
                    if entry.is_dir {
                        match fs::symlink_metadata(fs_path(&dest_child)) {
                            Ok(meta) if meta.is_dir() => {}
                            Ok(_) => {
                                let error = KestrelError::new(
                                    ErrorCode::AlreadyExists,
                                    format!(
                                        "A file with the same name exists where the archive contains the folder '{rel_child}'."
                                    ),
                                )
                                .with_location(dest_child.to_string_lossy().to_string());
                                let record = JobErrorRecord::from_error(
                                    &error,
                                    Path::new(&entry.path),
                                    Some(&dest_child),
                                );
                                self.record_error(record);
                                item_failed = true;
                                continue;
                            }
                            Err(_) => {
                                if let Err(error) = fs::create_dir_all(fs_path(&dest_child)) {
                                    let error = KestrelError::from_io(&error, Some(&dest_child));
                                    let record = JobErrorRecord::from_error(
                                        &error,
                                        Path::new(&entry.path),
                                        Some(&dest_child),
                                    );
                                    self.record_error(record);
                                    item_failed = true;
                                    continue;
                                }
                            }
                        }
                        continue;
                    }
                    if entry.is_symlink || entry.is_hardlink {
                        self.handle_archive_symlink(
                            &index,
                            &entry,
                            &dest_child,
                            &dest_root,
                            allow_symlinks,
                            password.as_deref(),
                            &archive_name,
                        )?;
                        continue;
                    }
                    match self.extract_archive_file(
                        &index,
                        &entry,
                        &mut dest_child,
                        password.as_deref(),
                        &archive_name,
                    )? {
                        ExtractOutcome::Done => {}
                        ExtractOutcome::Skipped => {}
                        ExtractOutcome::Failed => item_failed = true,
                    }
                }
            } else if top.is_symlink || top.is_hardlink {
                self.handle_archive_symlink(
                    &index,
                    &top,
                    &dest_top,
                    &dest_root,
                    allow_symlinks,
                    password.as_deref(),
                    &archive_name,
                )?;
            } else {
                match self.extract_archive_file(
                    &index,
                    &top,
                    &mut dest_top,
                    password.as_deref(),
                    &archive_name,
                )? {
                    ExtractOutcome::Done => {}
                    ExtractOutcome::Skipped => item_skipped = true,
                    ExtractOutcome::Failed => item_failed = true,
                }
            }
            let status = if item_failed {
                ItemStatus::Failed
            } else if item_skipped {
                ItemStatus::Skipped
            } else {
                ItemStatus::Done
            };
            self.finish_item(item_index, status, Some(&dest_top));
        }
        Ok(())
    }

    fn extract_archive_file(
        &mut self,
        index: &kestrel_archive::ArchiveIndex,
        entry: &kestrel_archive::ArchiveEntryInfo,
        destination: &mut PathBuf,
        password: Option<&str>,
        archive_name: &str,
    ) -> Result<ExtractOutcome, KestrelError> {
        if fs::symlink_metadata(fs_path(destination)).is_ok() {
            let label = PathBuf::from(format!("{archive_name}::{}", entry.path));
            match self.resolve_archive_conflict(&label, destination, entry.size, false, false)? {
                Some(ConflictAction::Skip) => return Ok(ExtractOutcome::Skipped),
                Some(ConflictAction::Replace) => {
                    remove_dest_path(destination, &self.control)?;
                }
                Some(ConflictAction::KeepBoth) => {
                    *destination = keep_both_path(destination, false);
                }
                Some(ConflictAction::Merge) | None => {}
            }
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(fs_path(parent))
                .map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
        }
        let temp = fs_ops::temp_part_path(destination, &self.job_id);
        self.engine.temp_added(&self.job_id, &temp);
        let engine = Arc::clone(&self.engine);
        let job_id = self.job_id.clone();
        let control = self.control.clone();
        let entry_path = entry.path.clone();
        let result = (|| -> Result<(), KestrelError> {
            let mut file = fs::File::create(fs_path(&temp))
                .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
            let mut progress = |delta: u64| {
                engine.progress_delta(&job_id, delta as i64);
            };
            let checkpoint = || control.checkpoint();
            extract_entry_stream(
                index,
                &entry_path,
                password,
                &mut file,
                &mut progress,
                &checkpoint,
            )?;
            if let Some(ms) = entry.modified_ms {
                if ms >= 0 {
                    let _ = file.set_modified(
                        std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms as u64),
                    );
                }
            }
            #[cfg(unix)]
            if let Some(mode) = entry.unix_mode {
                use std::os::unix::fs::PermissionsExt;
                let _ =
                    fs::set_permissions(fs_path(&temp), fs::Permissions::from_mode(mode & 0o777));
            }
            file.sync_all()
                .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
            drop(file);
            if fs::symlink_metadata(fs_path(destination)).is_ok() {
                remove_dest_path(destination, &control)?;
            }
            fs::rename(fs_path(&temp), fs_path(destination))
                .map_err(|error| KestrelError::from_io(&error, Some(destination)))?;
            Ok(())
        })();
        self.engine.temp_removed(&self.job_id, &temp);
        match result {
            Ok(()) => Ok(ExtractOutcome::Done),
            Err(error) => {
                let _ = fs::remove_file(fs_path(&temp));
                if error.code == ErrorCode::Cancelled {
                    return Err(error);
                }
                let record =
                    JobErrorRecord::from_error(&error, Path::new(&entry.path), Some(destination));
                self.record_error(record);
                Ok(ExtractOutcome::Failed)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn handle_archive_symlink(
        &mut self,
        index: &kestrel_archive::ArchiveIndex,
        entry: &kestrel_archive::ArchiveEntryInfo,
        destination: &Path,
        dest_root: &Path,
        allow_symlinks: bool,
        password: Option<&str>,
        archive_name: &str,
    ) -> Result<(), KestrelError> {
        if !allow_symlinks {
            self.warnings.push(format!(
                "Skipped symbolic link '{}' (safe extraction policy).",
                entry.path
            ));
            return Ok(());
        }
        if entry.is_hardlink || entry.is_dir {
            self.warnings.push(format!(
                "Skipped unsupported link '{}' inside the archive.",
                entry.path
            ));
            return Ok(());
        }
        let target = match symlink_target(index, entry, password) {
            Ok(target) => target,
            Err(error) => {
                let record =
                    JobErrorRecord::from_error(&error, Path::new(&entry.path), Some(destination));
                self.record_error(record);
                return Ok(());
            }
        };
        if target.trim().is_empty() {
            self.warnings.push(format!(
                "Skipped symbolic link '{}' with an empty target.",
                entry.path
            ));
            return Ok(());
        }
        let link_parent = destination.parent().unwrap_or(dest_root);
        let candidate = if Path::new(&target).is_absolute() {
            PathBuf::from(&target)
        } else {
            link_parent.join(&target)
        };
        let normalized = lexical_normalize(&candidate);
        if !normalized.starts_with(dest_root) {
            self.warnings.push(format!(
                "Blocked symbolic link '{}' because its target escapes the destination folder.",
                entry.path
            ));
            return Ok(());
        }
        let mut link_destination = destination.to_path_buf();
        if fs::symlink_metadata(fs_path(&link_destination)).is_ok() {
            let label = PathBuf::from(format!("{archive_name}::{}", entry.path));
            match self.resolve_archive_conflict(&label, &link_destination, 0, false, false)? {
                Some(ConflictAction::Skip) => return Ok(()),
                Some(ConflictAction::Replace) => {
                    remove_dest_path(&link_destination, &self.control)?;
                }
                Some(ConflictAction::KeepBoth) => {
                    link_destination = keep_both_path(&link_destination, false);
                }
                Some(ConflictAction::Merge) | None => {}
            }
        }
        #[cfg(unix)]
        {
            if let Some(parent) = link_destination.parent() {
                fs::create_dir_all(fs_path(parent))
                    .map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
            }
            if let Err(error) = std::os::unix::fs::symlink(&target, fs_path(&link_destination)) {
                let error = KestrelError::from_io(&error, Some(&link_destination));
                let record = JobErrorRecord::from_error(
                    &error,
                    Path::new(&entry.path),
                    Some(&link_destination),
                );
                self.record_error(record);
            }
        }
        #[cfg(not(unix))]
        {
            let _ = &link_destination;
            let _ = &target;
            self.warnings.push(format!(
                "Symbolic link '{}' requires elevated privileges on Windows and was skipped.",
                entry.path
            ));
        }
        Ok(())
    }

    fn execute_compress(
        &mut self,
        sources: &[PathBuf],
        output: &Path,
        format: &str,
        level: &str,
        password: Option<String>,
    ) -> Result<(), KestrelError> {
        let format = CompressionFormat::parse(format)
            .ok_or_else(|| KestrelError::invalid_input("Unknown archive format."))?;
        let level = CompressionLevel::parse(level)
            .ok_or_else(|| KestrelError::invalid_input("Unknown compression level."))?;
        let parent = output.parent().unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(fs_path(parent))
            .map_err(|error| KestrelError::from_io(&error, Some(parent)))?;
        let output = if fs::symlink_metadata(fs_path(output)).is_ok() {
            let name = output
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "Archive.zip".to_string());
            unique_archive_path(parent, &name)
        } else {
            output.to_path_buf()
        };
        let temp = fs_ops::temp_part_path(&output, &self.job_id);
        self.engine.temp_added(&self.job_id, &temp);
        self.engine.update_job(&self.job_id, true, false, |job| {
            job.current_path = Some(output.to_string_lossy().to_string());
        });
        let engine = Arc::clone(&self.engine);
        let job_id = self.job_id.clone();
        let mut progress = |delta: u64| {
            engine.progress_delta(&job_id, delta as i64);
        };
        let control = self.control.clone();
        let checkpoint = || control.checkpoint();
        let options = CompressOptions {
            format,
            level,
            password,
        };
        let result = compress_to_archive(sources, &temp, &options, &mut progress, &checkpoint);
        match result {
            Ok(outcome) => {
                let final_output = if fs::symlink_metadata(fs_path(&output)).is_ok() {
                    let name = output
                        .file_name()
                        .map(|name| name.to_string_lossy().to_string())
                        .unwrap_or_else(|| "Archive.zip".to_string());
                    unique_archive_path(parent, &name)
                } else {
                    output
                };
                if let Err(error) = fs::rename(fs_path(&temp), fs_path(&final_output)) {
                    let _ = fs::remove_file(fs_path(&temp));
                    self.engine.temp_removed(&self.job_id, &temp);
                    return Err(KestrelError::from_io(&error, Some(&final_output)));
                }
                self.engine.temp_removed(&self.job_id, &temp);
                self.warnings.extend(outcome.warnings);
                let final_text = final_output.to_string_lossy().to_string();
                self.selection_paths.push(final_text.clone());
                let snapshot = self.engine.get_job_snapshot(&self.job_id);
                let total_items = snapshot.as_ref().map(|job| job.total_items).unwrap_or(0);
                let total_bytes = snapshot.as_ref().map(|job| job.bytes_total).unwrap_or(0);
                self.engine.update_job(&self.job_id, true, true, |job| {
                    job.destination = Some(final_text.clone());
                    job.current_path = None;
                    for item in &mut job.items {
                        item.status = ItemStatus::Done;
                        item.bytes_done = item.bytes_total;
                        item.destination = Some(final_text.clone());
                    }
                    job.completed_items = total_items;
                    job.bytes_done = total_bytes;
                });
                Ok(())
            }
            Err(error) => {
                let _ = fs::remove_file(fs_path(&temp));
                self.engine.temp_removed(&self.job_id, &temp);
                if error.code != ErrorCode::Cancelled {
                    let record = JobErrorRecord::from_error(
                        &error,
                        sources
                            .first()
                            .map(PathBuf::as_path)
                            .unwrap_or(Path::new("")),
                        Some(output.as_path()),
                    );
                    self.record_error(record);
                }
                Err(error)
            }
        }
    }

    // ---- Phase 6 create / rename / duplicate / new folder with items -------

    fn run_create(
        &mut self,
        destination: &Option<PathBuf>,
        name: &Option<String>,
        template: Option<&str>,
    ) -> Result<(), KestrelError> {
        let parent = destination
            .clone()
            .ok_or_else(|| KestrelError::invalid_input("A destination folder is required."))?;
        let name = name
            .clone()
            .ok_or_else(|| KestrelError::invalid_input("A name is required."))?;
        let target = parent.join(name);
        self.set_current_item(0)?;
        match template.unwrap_or("textDocument") {
            "folder" => {
                fs::create_dir(fs_path(&target))
                    .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
            }
            "textDocument" => {
                fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(fs_path(&target))
                    .map_err(|error| KestrelError::from_io(&error, Some(&target)))?;
            }
            builtin if is_builtin_create_template(builtin) => {
                write_builtin_template(&target, builtin)?;
            }
            template_path => {
                let template_source = PathBuf::from(template_path);
                let had_error = self.copy_tree(&template_source, &target, 0)?;
                if had_error {
                    return Err(KestrelError::internal(
                        "The template could not be copied completely.",
                    )
                    .with_location(target.display().to_string()));
                }
            }
        }
        self.outcomes.copied_created.push(target.clone());
        self.finish_item(0, ItemStatus::Done, Some(&target));
        Ok(())
    }

    fn run_rename(
        &mut self,
        sources: &[PathBuf],
        destination: &Option<PathBuf>,
    ) -> Result<(), KestrelError> {
        let source = sources
            .first()
            .cloned()
            .ok_or_else(|| KestrelError::invalid_input("Rename accepts exactly one item."))?;
        let target = destination
            .clone()
            .ok_or_else(|| KestrelError::invalid_input("The destination path is required."))?;
        self.set_current_item(0)?;
        let node = self.transfer_node(TransferMode::Move, &source, &target, 0)?;
        let status = match node.status {
            NodeStatus::Skipped => ItemStatus::Skipped,
            NodeStatus::Failed => ItemStatus::Failed,
            NodeStatus::Done => {
                if self.item_had_error {
                    ItemStatus::Failed
                } else {
                    ItemStatus::Done
                }
            }
        };
        let final_dest = if status == ItemStatus::Done {
            node.final_dest.as_deref()
        } else {
            None
        };
        self.finish_item(0, status, final_dest);
        Ok(())
    }

    fn run_duplicate(&mut self, sources: &[PathBuf]) -> Result<(), KestrelError> {
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let target = self
                .engine
                .get_job_snapshot(&self.job_id)
                .and_then(|job| {
                    job.items
                        .get(index)
                        .and_then(|item| item.destination.clone())
                })
                .map(PathBuf::from)
                .ok_or_else(|| {
                    KestrelError::invalid_input("The duplicate destination is missing.")
                })?;
            let node = self.transfer_node(TransferMode::Copy, source, &target, 0)?;
            let status = match node.status {
                NodeStatus::Skipped => ItemStatus::Skipped,
                NodeStatus::Failed => ItemStatus::Failed,
                NodeStatus::Done => {
                    if self.item_had_error {
                        ItemStatus::Failed
                    } else {
                        ItemStatus::Done
                    }
                }
            };
            self.finish_item(index, status, node.final_dest.as_deref());
        }
        Ok(())
    }

    fn run_new_folder_with_items(
        &mut self,
        sources: &[PathBuf],
        destination: &Option<PathBuf>,
        name: &Option<String>,
    ) -> Result<(), KestrelError> {
        let parent = destination
            .clone()
            .ok_or_else(|| KestrelError::invalid_input("A destination folder is required."))?;
        let folder_name = name
            .clone()
            .ok_or_else(|| KestrelError::invalid_input("A folder name is required."))?;
        let folder_path = parent.join(&folder_name);
        self.set_current_item(0)?;
        fs::create_dir(fs_path(&folder_path))
            .map_err(|error| KestrelError::from_io(&error, Some(&folder_path)))?;
        self.outcomes.copied_created.push(folder_path.clone());
        self.finish_item(0, ItemStatus::Done, Some(&folder_path));
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            let item_index = index + 1;
            self.set_current_item(item_index)?;
            let Some(file_name) = source.file_name() else {
                self.finish_item(item_index, ItemStatus::Failed, None);
                continue;
            };
            let desired = folder_path.join(file_name);
            let node = self.transfer_node(TransferMode::Move, source, &desired, 0)?;
            let status = match node.status {
                NodeStatus::Skipped => ItemStatus::Skipped,
                NodeStatus::Failed => ItemStatus::Failed,
                NodeStatus::Done => {
                    if self.item_had_error {
                        ItemStatus::Failed
                    } else {
                        ItemStatus::Done
                    }
                }
            };
            // Only the new folder is added to created_paths for selection.
            self.finish_item(item_index, status, None);
        }
        Ok(())
    }

    fn preflight_local_sources(
        &mut self,
        sources: &[PathBuf],
        destination: Option<&Path>,
    ) -> Result<(), KestrelError> {
        let _ = destination;
        let mut total_bytes = 0u64;
        let mut item_updates: Vec<(usize, u64, String)> = Vec::new();
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            let meta = match fs::symlink_metadata(fs_path(source)) {
                Ok(meta) => meta,
                Err(error) => {
                    let err = KestrelError::from_io(&error, Some(source));
                    // Source disappeared between validation and execution: record
                    // a zero-size item; execution will prompt through handle_error.
                    let _ = err;
                    item_updates.push((index, 0, "file".to_string()));
                    continue;
                }
            };
            let is_dir = meta.is_dir() && !is_link_meta(&meta);
            let stats = if is_dir {
                match scan_tree_size(source, &|| self.control.is_cancelled()) {
                    Ok(stats) => stats,
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(_) => Default::default(),
                }
            } else if meta.is_file() {
                fs_ops_stats(meta.len())
            } else {
                Default::default()
            };
            total_bytes = total_bytes.saturating_add(stats.bytes);
            item_updates.push((
                index,
                stats.bytes,
                if is_dir { "folder" } else { "file" }.to_string(),
            ));
        }
        self.engine.update_job(&self.job_id, true, true, |job| {
            for (index, bytes, kind) in &item_updates {
                if let Some(item) = job.items.get_mut(*index) {
                    item.bytes_total = *bytes;
                    item.kind = kind.clone();
                }
            }
            job.bytes_total = total_bytes;
            job.bytes_done = 0;
        });
        Ok(())
    }

    fn warn_if_low_space(&mut self, destination: &Path) {
        let total = self
            .engine
            .get_job_snapshot(&self.job_id)
            .map(|job| job.bytes_total)
            .unwrap_or(0);
        if total == 0 {
            return;
        }
        if let Some(available) = free_space_available(destination) {
            if available < total {
                let warning = format!(
                    "Low disk space: {total} bytes are needed but only {available} bytes are available. The copy may fail part-way."
                );
                self.warnings.push(warning.clone());
                self.engine.update_job(&self.job_id, true, false, |job| {
                    job.warnings.push(warning);
                });
            }
        }
    }

    fn set_current_item(&mut self, index: usize) -> Result<(), KestrelError> {
        self.current_item = Some(index);
        self.item_error = None;
        self.item_had_error = false;
        let source = self
            .engine
            .get_job_snapshot(&self.job_id)
            .and_then(|job| job.items.get(index).map(|item| item.source.clone()))
            .unwrap_or_default();
        self.engine.update_job(&self.job_id, false, false, |job| {
            if let Some(item) = job.items.get_mut(index) {
                item.status = ItemStatus::Active;
            }
            job.current_path = Some(source);
        });
        Ok(())
    }

    fn finish_item(&mut self, index: usize, status: ItemStatus, final_dest: Option<&Path>) {
        let error = match status {
            ItemStatus::Failed => self.item_error.take(),
            _ => None,
        };
        let error_for_record = error.clone();
        self.engine.update_job(&self.job_id, false, false, |job| {
            let total_bytes = job
                .items
                .get(index)
                .map(|item| item.bytes_total)
                .unwrap_or(0);
            if let Some(item) = job.items.get_mut(index) {
                item.status = status;
                item.error = error_for_record.clone();
                if matches!(
                    status,
                    ItemStatus::Done | ItemStatus::Failed | ItemStatus::Skipped
                ) {
                    item.bytes_done = total_bytes;
                }
            }
            match status {
                ItemStatus::Done => job.completed_items += 1,
                ItemStatus::Skipped => job.skipped_items += 1,
                ItemStatus::Failed => job.failed_items += 1,
                _ => {}
            }
            if let Some(dest) = final_dest {
                let destination = dest.to_string_lossy().to_string();
                if matches!(status, ItemStatus::Done | ItemStatus::Failed)
                    && !self.selection_paths.contains(&destination)
                {
                    // selection paths are collected on runtime and copied at finish.
                }
            }
        });
        if matches!(status, ItemStatus::Done | ItemStatus::Failed) {
            if let Some(dest) = final_dest {
                let text = dest.to_string_lossy().to_string();
                if !self.selection_paths.contains(&text) {
                    self.selection_paths.push(text);
                }
            }
        }
        let _ = error_for_record;
        self.current_item = None;
    }

    fn record_error(&mut self, record: JobErrorRecord) {
        self.item_had_error = true;
        if self.item_error.is_none() {
            self.item_error = Some(record.clone());
            if let Some(index) = self.current_item {
                let record_for_item = record.clone();
                self.engine.update_job(&self.job_id, false, false, |job| {
                    if let Some(item) = job.items.get_mut(index) {
                        if item.error.is_none() {
                            item.error = Some(record_for_item);
                        }
                    }
                });
            }
        }
        self.errors.push(record);
    }

    fn handle_error(
        &mut self,
        path: &Path,
        destination: Option<&Path>,
        initial_error: &KestrelError,
        elevated: Option<ElevatedOp>,
    ) -> Result<Recovery, KestrelError> {
        let mut error = initial_error.clone();
        let mut elevation_attempts = 0u32;
        loop {
            if self.control.is_cancelled() {
                return Err(KestrelError::cancelled());
            }
            let record = JobErrorRecord::from_error(&error, path, destination);
            if self.skip_all_errors {
                self.record_error(record);
                return Ok(Recovery::Skip);
            }
            let prompt_id = uuid::Uuid::new_v4().to_string();
            let can_elevate = self.elevated_runner.is_some()
                && error.code == ErrorCode::AccessDenied
                && elevated.is_some();
            let prompt = ErrorPrompt {
                id: prompt_id.clone(),
                path: path.to_string_lossy().to_string(),
                destination: destination.map(|dest| dest.to_string_lossy().to_string()),
                error: record.clone(),
                can_elevate,
            };
            self.engine.update_job(&self.job_id, true, true, |job| {
                job.status = JobStatus::WaitingError;
                job.pending_error = Some(prompt);
            });
            let resolution = loop {
                let mut state = self.engine.state.lock();
                if let Some(resolution) = state.error_resolutions.remove(&prompt_id) {
                    break resolution;
                }
                if self.control.is_cancelled() || self.engine.shutdown.load(Ordering::SeqCst) {
                    drop(state);
                    self.engine.update_job(&self.job_id, true, true, |job| {
                        job.pending_error = None;
                        job.status = JobStatus::Running;
                    });
                    return Err(KestrelError::cancelled());
                }
                self.engine.cv.wait(&mut state);
            };
            self.engine.update_job(&self.job_id, true, true, |job| {
                job.pending_error = None;
                job.status = JobStatus::Running;
            });
            match resolution.action {
                ErrorAction::Retry => return Ok(Recovery::Retry),
                ErrorAction::Skip => {
                    self.record_error(record);
                    return Ok(Recovery::Skip);
                }
                ErrorAction::SkipAll => {
                    self.skip_all_errors = true;
                    self.record_error(record);
                    return Ok(Recovery::Skip);
                }
                ErrorAction::Cancel => {
                    self.record_error(record);
                    return Err(KestrelError::cancelled());
                }
                ErrorAction::RetryElevated => {
                    if elevation_attempts >= 1 {
                        // Avoid an endless elevation loop; re-prompt with the
                        // resulting error and let the user choose another action.
                    }
                    let (Some(op), Some(runner)) =
                        (elevated.as_ref(), self.elevated_runner.clone())
                    else {
                        continue;
                    };
                    if !can_elevate && elevation_attempts >= 1 {
                        continue;
                    }
                    elevation_attempts += 1;
                    let engine = Arc::clone(&self.engine);
                    let job_id = self.job_id.clone();
                    let progress = move |done: u64| {
                        engine.set_bytes_done_absolute(&job_id, done);
                    };
                    match runner.run(op, &progress) {
                        Ok(()) => return Ok(Recovery::ElevatedSuccess),
                        Err(elevation_error) => {
                            error = elevation_error;
                            continue;
                        }
                    }
                }
            }
        }
    }

    fn resolve_conflict(
        &mut self,
        source: &Path,
        destination: &Path,
        can_merge: bool,
    ) -> Result<Option<ConflictAction>, KestrelError> {
        if let Some(action) = self.default_conflict {
            if action != ConflictAction::Merge || can_merge {
                return Ok(Some(action));
            }
        }
        let src_meta = fs::symlink_metadata(fs_path(source)).ok();
        let dst_meta = fs::symlink_metadata(fs_path(destination)).ok();
        let id = uuid::Uuid::new_v4().to_string();
        let src_is_dir = src_meta
            .as_ref()
            .map(|meta| meta.is_dir() && !is_link_meta(meta))
            .unwrap_or(false);
        let dst_is_dir = dst_meta
            .as_ref()
            .map(|meta| meta.is_dir() && !is_link_meta(meta))
            .unwrap_or(false);
        let info = ConflictInfo {
            id: id.clone(),
            source_path: source.to_string_lossy().to_string(),
            destination_path: destination.to_string_lossy().to_string(),
            source_kind: if src_is_dir { "folder" } else { "file" }.to_string(),
            destination_kind: if dst_is_dir { "folder" } else { "file" }.to_string(),
            source_size: src_meta.as_ref().map(|meta| meta.len()).unwrap_or(0),
            destination_size: dst_meta.as_ref().map(|meta| meta.len()).unwrap_or(0),
            source_modified_ms: src_meta.as_ref().and_then(metadata_modified_ms),
            destination_modified_ms: dst_meta.as_ref().and_then(metadata_modified_ms),
            can_merge: src_is_dir && dst_is_dir && can_merge,
        };
        let info_for_job = info.clone();
        self.engine.update_job(&self.job_id, true, true, |job| {
            job.status = JobStatus::WaitingConflict;
            job.pending_conflict = Some(info_for_job);
        });
        let resolution = loop {
            let mut state = self.engine.state.lock();
            if let Some(resolution) = state.conflict_resolutions.remove(&id) {
                break resolution;
            }
            if self.control.is_cancelled() || self.engine.shutdown.load(Ordering::SeqCst) {
                drop(state);
                self.engine.update_job(&self.job_id, true, true, |job| {
                    job.pending_conflict = None;
                    job.status = JobStatus::Running;
                });
                return Err(KestrelError::cancelled());
            }
            self.engine.cv.wait(&mut state);
        };
        self.engine.update_job(&self.job_id, true, true, |job| {
            job.pending_conflict = None;
            job.status = JobStatus::Running;
        });
        if resolution.action == ConflictAction::Merge && !info.can_merge {
            return Err(KestrelError::invalid_input(
                "Merge is only available for folder-to-folder conflicts.",
            ));
        }
        if resolution.apply_to_all {
            self.default_conflict = Some(resolution.action);
        }
        Ok(Some(resolution.action))
    }

    fn elevated_copy(&self, source: &Path, destination: &Path) -> Option<ElevatedOp> {
        Some(ElevatedOp {
            kind: if self.kind == OperationKind::Move {
                "move".to_string()
            } else {
                "copy".to_string()
            },
            source: source.to_string_lossy().to_string(),
            destination: Some(destination.to_string_lossy().to_string()),
        })
    }

    fn elevated_delete(&self, source: &Path) -> Option<ElevatedOp> {
        Some(ElevatedOp {
            kind: "delete".to_string(),
            source: source.to_string_lossy().to_string(),
            destination: None,
        })
    }

    fn retry_io<T>(
        &mut self,
        path: &Path,
        destination: Option<&Path>,
        elevated: Option<ElevatedOp>,
        mut attempt: impl FnMut() -> Result<T, KestrelError>,
    ) -> Result<IoOutcome<T>, KestrelError> {
        let mut auto_retries = 0u32;
        loop {
            self.control.checkpoint()?;
            match attempt() {
                Ok(value) => return Ok(IoOutcome::Done(value)),
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(error) => {
                    if auto_retry(&self.control, &error, &mut auto_retries)? {
                        continue;
                    }
                    match self.handle_error(path, destination, &error, elevated.clone())? {
                        Recovery::Retry => {
                            auto_retries = 0;
                            continue;
                        }
                        Recovery::Skip => return Ok(IoOutcome::Skipped),
                        Recovery::ElevatedSuccess => return Ok(IoOutcome::ElevatedDone),
                    }
                }
            }
        }
    }

    // ---- Local copy / move -------------------------------------------------

    fn run_local_transfer(
        &mut self,
        kind: OperationKind,
        sources: &[PathBuf],
        destination_dir: &Path,
    ) -> Result<(), KestrelError> {
        let mode = if kind == OperationKind::Move {
            TransferMode::Move
        } else {
            TransferMode::Copy
        };
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let job = self.engine.get_job_snapshot(&self.job_id);
            let desired = match job
                .as_ref()
                .and_then(|job| job.items.get(index))
                .map(|item| item.name.clone())
            {
                Some(name) => destination_dir.join(name),
                None => destination_dir.join(
                    source
                        .file_name()
                        .map(|name| name.to_os_string())
                        .unwrap_or_default(),
                ),
            };
            let node = self.transfer_node(mode, source, &desired, 0)?;
            let status = match node.status {
                NodeStatus::Skipped => ItemStatus::Skipped,
                NodeStatus::Failed => ItemStatus::Failed,
                NodeStatus::Done => {
                    if self.item_had_error {
                        ItemStatus::Failed
                    } else {
                        ItemStatus::Done
                    }
                }
            };
            self.finish_item(index, status, node.final_dest.as_deref());
        }
        Ok(())
    }

    fn transfer_node(
        &mut self,
        mode: TransferMode,
        source: &Path,
        desired_dest: &Path,
        depth: u32,
    ) -> Result<NodeResult, KestrelError> {
        self.control.checkpoint()?;
        if depth > 512 {
            let error = KestrelError::invalid_input("The folder tree is too deep to copy safely.")
                .with_location(source.display().to_string());
            match self.handle_error(source, Some(desired_dest), &error, None)? {
                Recovery::Skip => {
                    return Ok(NodeResult {
                        status: NodeStatus::Failed,
                        final_dest: None,
                        had_error: true,
                    })
                }
                _ => {
                    return Ok(NodeResult {
                        status: NodeStatus::Failed,
                        final_dest: None,
                        had_error: true,
                    })
                }
            }
        }
        self.engine
            .set_current_path(&self.job_id, source, Some(desired_dest));
        let meta = match self.retry_io(source, Some(desired_dest), None, || {
            fs::symlink_metadata(fs_path(source))
                .map_err(|error| KestrelError::from_io(&error, Some(source)))
        })? {
            IoOutcome::Done(meta) => meta,
            IoOutcome::Skipped | IoOutcome::ElevatedDone => {
                return Ok(NodeResult {
                    status: NodeStatus::Failed,
                    final_dest: None,
                    had_error: true,
                })
            }
        };
        let source_is_dir = meta.is_dir() && !is_link_meta(&meta);
        let source_is_link = is_link_meta(&meta);

        let same_file_rename_variant = is_case_only_rename(source, desired_dest)
            || (cfg!(windows)
                && fs::symlink_metadata(fs_path(desired_dest)).is_ok()
                && same_file(source, desired_dest)
                && source.file_name() != desired_dest.file_name());
        if mode == TransferMode::Move && same_file_rename_variant {
            let elevated = Some(ElevatedOp {
                kind: "move".to_string(),
                source: source.to_string_lossy().to_string(),
                destination: Some(desired_dest.to_string_lossy().to_string()),
            });
            match self.retry_io(source, Some(desired_dest), elevated, || {
                fs_ops::rename_case_only(source, desired_dest)
            })? {
                IoOutcome::Done(()) | IoOutcome::ElevatedDone => {
                    self.outcomes
                        .moved
                        .push((source.to_path_buf(), desired_dest.to_path_buf()));
                    return Ok(NodeResult {
                        status: NodeStatus::Done,
                        final_dest: Some(desired_dest.to_path_buf()),
                        had_error: false,
                    });
                }
                IoOutcome::Skipped => {
                    return Ok(NodeResult {
                        status: NodeStatus::Failed,
                        final_dest: None,
                        had_error: true,
                    })
                }
            }
        }

        if fs::symlink_metadata(fs_path(desired_dest)).is_ok() {
            if same_file(source, desired_dest) {
                return Ok(NodeResult {
                    status: NodeStatus::Skipped,
                    final_dest: None,
                    had_error: false,
                });
            }
            let dest_meta = fs::symlink_metadata(fs_path(desired_dest)).ok();
            let dest_is_dir = dest_meta
                .as_ref()
                .map(|meta| meta.is_dir() && !is_link_meta(meta))
                .unwrap_or(false);
            let can_merge = source_is_dir && dest_is_dir && !source_is_link;
            let Some(action) = self.resolve_conflict(source, desired_dest, can_merge)? else {
                return Ok(NodeResult {
                    status: NodeStatus::Skipped,
                    final_dest: None,
                    had_error: false,
                });
            };
            match action {
                ConflictAction::Skip => {
                    return Ok(NodeResult {
                        status: NodeStatus::Skipped,
                        final_dest: None,
                        had_error: false,
                    })
                }
                ConflictAction::KeepBoth => {
                    let new_dest = keep_both_path(desired_dest, source_is_dir);
                    return self.transfer_node(mode, source, &new_dest, depth + 1);
                }
                ConflictAction::Merge => {
                    let had_error = self.merge_children(mode, source, desired_dest, depth)?;
                    return Ok(NodeResult {
                        status: if had_error {
                            NodeStatus::Failed
                        } else {
                            NodeStatus::Done
                        },
                        final_dest: Some(desired_dest.to_path_buf()),
                        had_error,
                    });
                }
                ConflictAction::Replace => {
                    let backup = old_part_path(desired_dest, &self.job_id);
                    match self.retry_io(desired_dest, Some(&backup), None, || {
                        fs::rename(fs_path(desired_dest), fs_path(&backup))
                            .map_err(|error| KestrelError::from_io(&error, Some(desired_dest)))
                    })? {
                        IoOutcome::Done(()) | IoOutcome::ElevatedDone => {}
                        IoOutcome::Skipped => {
                            return Ok(NodeResult {
                                status: NodeStatus::Failed,
                                final_dest: None,
                                had_error: true,
                            })
                        }
                    }
                    // Register the backup so crash recovery can restore it if
                    // the app exits before the replacement finishes.
                    self.engine.temp_added(&self.job_id, &backup);
                    let result =
                        self.perform_new_transfer(mode, source, desired_dest, source_is_dir, depth);
                    match result {
                        Ok((had_error, dest_exists)) => {
                            if had_error {
                                // Roll back so the old destination is never lost
                                // when the replacement failed or was skipped.
                                self.rollback_replaced_backup(desired_dest, &backup);
                                return Ok(NodeResult {
                                    status: NodeStatus::Failed,
                                    final_dest: None,
                                    had_error: true,
                                });
                            }
                            match fs_ops::remove_path_permanent(&backup, &self.control) {
                                Ok(()) => self.engine.temp_removed(&self.job_id, &backup),
                                Err(error) => {
                                    // Keep the backup journaled for recovery and
                                    // surface the cleanup failure instead of hiding it.
                                    self.push_warning(format!(
                                        "The replaced item was kept as a backup at {} because it could not be removed: {}",
                                        backup.display(),
                                        error.message
                                    ));
                                }
                            }
                            if dest_exists {
                                self.record_node_outcome(mode, source, desired_dest);
                            }
                            return Ok(NodeResult {
                                status: NodeStatus::Done,
                                final_dest: Some(desired_dest.to_path_buf()),
                                had_error: false,
                            });
                        }
                        Err(error) => {
                            self.rollback_replaced_backup(desired_dest, &backup);
                            return Err(error);
                        }
                    }
                }
            }
        }

        let result = self.perform_new_transfer(mode, source, desired_dest, source_is_dir, depth);
        match result {
            Ok((had_error, dest_exists)) => {
                if dest_exists {
                    self.record_node_outcome(mode, source, desired_dest);
                }
                Ok(NodeResult {
                    status: if had_error || !dest_exists {
                        NodeStatus::Failed
                    } else {
                        NodeStatus::Done
                    },
                    final_dest: dest_exists.then(|| desired_dest.to_path_buf()),
                    had_error: had_error || !dest_exists,
                })
            }
            Err(error) => Err(error),
        }
    }

    fn push_warning(&mut self, warning: String) {
        self.warnings.push(warning.clone());
        self.engine.update_job(&self.job_id, false, false, |job| {
            job.warnings.push(warning);
        });
    }

    /// Restores the original destination from its `.kestrel-old-*` backup after
    /// a failed replacement. A failed restore keeps the backup registered with
    /// the journal (and surfaces a warning) so restart recovery can restore it.
    fn rollback_replaced_backup(&mut self, target: &Path, backup: &Path) {
        match fs_ops::remove_path_permanent(target, &self.control) {
            Ok(()) => {}
            Err(error) if error.code == ErrorCode::Cancelled => {
                self.push_warning(format!(
                    "Replacement rollback was cancelled; the original item remains at {}",
                    backup.display()
                ));
                return;
            }
            Err(error) => {
                self.push_warning(format!(
                    "Could not remove the partial replacement at {}: {}",
                    target.display(),
                    error.message
                ));
            }
        }
        match fs::rename(fs_path(backup), fs_path(target)) {
            Ok(()) => self.engine.temp_removed(&self.job_id, backup),
            Err(error) => self.push_warning(format!(
                "Could not restore the original item from {}. The backup was kept for recovery: {error}",
                backup.display()
            )),
        }
    }

    fn record_node_outcome(&mut self, mode: TransferMode, source: &Path, destination: &Path) {
        match mode {
            TransferMode::Copy => {
                if !self
                    .outcomes
                    .copied_created
                    .iter()
                    .any(|p| p == destination)
                {
                    self.outcomes.copied_created.push(destination.to_path_buf());
                }
            }
            TransferMode::Move => {
                if fs::symlink_metadata(fs_path(source)).is_err() {
                    self.outcomes
                        .moved
                        .push((source.to_path_buf(), destination.to_path_buf()));
                } else if !self
                    .outcomes
                    .copied_created
                    .iter()
                    .any(|p| p == destination)
                {
                    // Source remains (partial cross-volume move): treat the new
                    // copy as a copy so undo trashes it instead of overwriting source.
                    self.outcomes.copied_created.push(destination.to_path_buf());
                }
            }
        }
    }

    fn perform_new_transfer(
        &mut self,
        mode: TransferMode,
        source: &Path,
        destination: &Path,
        source_is_dir: bool,
        depth: u32,
    ) -> Result<(bool, bool), KestrelError> {
        let _ = source_is_dir;
        match mode {
            TransferMode::Copy => {
                let had_error = self.copy_tree(source, destination, depth)?;
                let dest_exists = fs::symlink_metadata(fs_path(destination)).is_ok();
                Ok((had_error, dest_exists))
            }
            TransferMode::Move => {
                let result = self.move_tree(source, destination, depth)?;
                let dest_exists = fs::symlink_metadata(fs_path(destination)).is_ok();
                Ok((result.had_error, dest_exists))
            }
        }
    }

    fn merge_children(
        &mut self,
        mode: TransferMode,
        source_dir: &Path,
        dest_dir: &Path,
        depth: u32,
    ) -> Result<bool, KestrelError> {
        if depth > 512 {
            return Err(
                KestrelError::invalid_input("The folder tree is too deep to copy safely.")
                    .with_location(source_dir.display().to_string()),
            );
        }
        let mut had_error = false;
        let children = match self.read_dir_paths(source_dir)? {
            Some(children) => children,
            None => return Ok(true),
        };
        let mut all_children_clean = true;
        for child in children {
            self.control.checkpoint()?;
            let Some(name) = child.file_name() else {
                continue;
            };
            let destination = dest_dir.join(name);
            // Inside a folder merge, nested folder/folder conflicts merge
            // automatically (Finder/Explorer behavior); only non-folder
            // conflicts prompt again.
            let child_is_dir = fs::symlink_metadata(fs_path(&child))
                .map(|meta| meta.is_dir() && !is_link_meta(&meta))
                .unwrap_or(false);
            let dest_is_dir = fs::symlink_metadata(fs_path(&destination))
                .map(|meta| meta.is_dir() && !is_link_meta(&meta))
                .unwrap_or(false);
            if child_is_dir && dest_is_dir {
                let child_had_error = self.merge_children(mode, &child, &destination, depth + 1)?;
                if child_had_error {
                    had_error = true;
                    all_children_clean = false;
                }
                continue;
            }
            let result = self.transfer_node(mode, &child, &destination, depth + 1)?;
            match result.status {
                NodeStatus::Done if !result.had_error && !self.item_had_error => {}
                NodeStatus::Done => {
                    all_children_clean = false;
                }
                NodeStatus::Skipped => {
                    all_children_clean = false;
                }
                NodeStatus::Failed => {
                    had_error = true;
                    all_children_clean = false;
                }
            }
            if result.had_error {
                had_error = true;
            }
        }
        if mode == TransferMode::Move && all_children_clean && !had_error {
            match self.retry_io(source_dir, None, self.elevated_delete(source_dir), || {
                fs_ops::remove_dir_raw(source_dir)
            })? {
                IoOutcome::Done(()) | IoOutcome::ElevatedDone => {}
                IoOutcome::Skipped => had_error = true,
            }
        }
        Ok(had_error)
    }

    fn read_dir_paths(&mut self, dir: &Path) -> Result<Option<Vec<PathBuf>>, KestrelError> {
        let read_dir = match self.retry_io(dir, None, self.elevated_delete(dir), || {
            fs::read_dir(fs_path(dir)).map_err(|error| KestrelError::from_io(&error, Some(dir)))
        })? {
            IoOutcome::Done(read_dir) => read_dir,
            IoOutcome::ElevatedDone | IoOutcome::Skipped => return Ok(None),
        };
        let mut paths = Vec::new();
        let mut had_error = false;
        for entry in read_dir {
            match entry {
                Ok(entry) => paths.push(entry.path()),
                Err(error) => {
                    let err = KestrelError::from_io(&error, Some(dir));
                    match self.handle_error(dir, None, &err, None)? {
                        Recovery::Retry => {
                            // Re-read remaining entries on retry.
                            return self.read_dir_paths(dir);
                        }
                        Recovery::Skip => {
                            had_error = true;
                        }
                        Recovery::ElevatedSuccess => {}
                    }
                }
            }
        }
        paths.sort();
        if had_error {
            // Still return collected paths; the caller marks the item failed via
            // item_had_error set in record_error.
        }
        Ok(Some(paths))
    }

    fn copy_tree(
        &mut self,
        source: &Path,
        destination: &Path,
        depth: u32,
    ) -> Result<bool, KestrelError> {
        self.control.checkpoint()?;
        if depth > 512 {
            return Err(
                KestrelError::invalid_input("The folder tree is too deep to copy safely.")
                    .with_location(source.display().to_string()),
            );
        }
        self.engine
            .set_current_path(&self.job_id, source, Some(destination));
        let meta = match self.retry_io(
            source,
            Some(destination),
            self.elevated_copy(source, destination),
            || {
                fs::symlink_metadata(fs_path(source))
                    .map_err(|error| KestrelError::from_io(&error, Some(source)))
            },
        )? {
            IoOutcome::Done(meta) => meta,
            IoOutcome::Skipped => return Ok(true),
            IoOutcome::ElevatedDone => return Ok(false),
        };
        if is_link_meta(&meta) {
            let elevated = Some(ElevatedOp {
                kind: "copy".to_string(),
                source: source.to_string_lossy().to_string(),
                destination: Some(destination.to_string_lossy().to_string()),
            });
            return match self.retry_io(source, Some(destination), elevated, || {
                fs_ops::copy_symlink(source, destination)
            })? {
                IoOutcome::Done(()) | IoOutcome::ElevatedDone => Ok(false),
                IoOutcome::Skipped => Ok(true),
            };
        }
        if meta.is_file() {
            return self.copy_file(source, destination);
        }
        if !meta.is_dir() {
            let error = KestrelError::unsupported(
                "Special files (devices, sockets, pipes) cannot be copied.",
            )
            .with_location(source.display().to_string());
            let _ = self.handle_error(source, Some(destination), &error, None)?;
            return Ok(true);
        }
        // Directory: create destination, recurse children, apply metadata.
        match self.retry_io(
            source,
            Some(destination),
            self.elevated_copy(source, destination),
            || {
                fs::create_dir(fs_path(destination))
                    .map_err(|error| KestrelError::from_io(&error, Some(destination)))
            },
        )? {
            IoOutcome::Done(()) | IoOutcome::ElevatedDone => {}
            IoOutcome::Skipped => return Ok(true),
        }
        let mut had_error = false;
        let children = match self.read_dir_paths(source)? {
            Some(children) => children,
            None => {
                had_error = true;
                Vec::new()
            }
        };
        // Bounded concurrency for small files: sibling regular files up to
        // 4 MiB are copied by a small worker pool (max 4) while folders/large
        // files continue recursively in order.
        const SMALL_FILE_LIMIT: u64 = 4 * 1024 * 1024;
        let mut small_files: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut other_children: Vec<PathBuf> = Vec::new();
        for child in children {
            let is_small_file = fs::symlink_metadata(fs_path(&child))
                .map(|child_meta| {
                    child_meta.is_file()
                        && !is_link_meta(&child_meta)
                        && child_meta.len() <= SMALL_FILE_LIMIT
                })
                .unwrap_or(false);
            if is_small_file {
                if let Some(name) = child.file_name() {
                    let child_dest = destination.join(name);
                    small_files.push((child, child_dest));
                    continue;
                }
            }
            other_children.push(child);
        }
        if small_files.len() >= 2 {
            if self.copy_small_files_batch(&small_files)? {
                had_error = true;
            }
        } else if let Some((source_file, dest_file)) = small_files.pop() {
            match self.copy_tree(&source_file, &dest_file, depth + 1) {
                Ok(child_had_error) => {
                    if child_had_error {
                        had_error = true;
                    }
                }
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(_) => had_error = true,
            }
        }
        for child in other_children {
            self.control.checkpoint()?;
            let Some(name) = child.file_name() else {
                continue;
            };
            let child_dest = destination.join(name);
            match self.copy_tree(&child, &child_dest, depth + 1) {
                Ok(child_had_error) => {
                    if child_had_error {
                        had_error = true;
                    }
                }
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(_) => {
                    had_error = true;
                }
            }
        }
        fs_ops::apply_directory_metadata(source, destination, &meta, self.flags);
        Ok(had_error)
    }

    fn copy_small_files_batch(
        &mut self,
        files: &[(PathBuf, PathBuf)],
    ) -> Result<bool, KestrelError> {
        let (done_tx, done_rx) = std::sync::mpsc::channel::<(usize, Result<(), KestrelError>)>();
        for (index, (source, destination)) in files.iter().enumerate() {
            let source = source.clone();
            let destination = destination.clone();
            let engine = Arc::clone(&self.engine);
            let job_id = self.job_id.clone();
            let control = self.control.clone();
            let flags = self.flags;
            let done_tx = done_tx.clone();
            let job = Box::new(move || {
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    if control.is_cancelled() {
                        return Err(KestrelError::cancelled());
                    }
                    let e_bytes = Arc::clone(&engine);
                    let j_bytes = job_id.clone();
                    let e_cur = Arc::clone(&engine);
                    let j_cur = job_id.clone();
                    let e_ta = Arc::clone(&engine);
                    let j_ta = job_id.clone();
                    let e_tr = Arc::clone(&engine);
                    let j_tr = job_id.clone();
                    let hooks = CopyHooks {
                        control: &control,
                        flags,
                        job_id: &job_id,
                        on_bytes: &|delta| e_bytes.progress_delta(&j_bytes, delta),
                        on_current: &move |src, dst| {
                            e_cur.set_current_path(&j_cur, src, Some(dst));
                        },
                        on_temp_added: &move |path| e_ta.temp_added(&j_ta, path),
                        on_temp_removed: &move |path| e_tr.temp_removed(&j_tr, path),
                    };
                    match engine.fault_injector.as_ref() {
                        Some(injector) => match injector.before_copy(&source, &destination) {
                            Ok(()) => fs_ops::copy_single_file(&source, &destination, &hooks),
                            Err(error) => Err(error),
                        },
                        None => fs_ops::copy_single_file(&source, &destination, &hooks),
                    }
                }))
                .unwrap_or_else(|_| {
                    Err(KestrelError::internal(
                        "The file copy worker stopped unexpectedly.",
                    ))
                });
                let _ = done_tx.send((index, outcome));
            });
            if let Err(job) = crate::worker_pool::execute(job) {
                job();
            }
        }
        drop(done_tx);
        let mut outcomes: Vec<Option<Result<(), KestrelError>>> =
            (0..files.len()).map(|_| None).collect();
        for _ in 0..files.len() {
            match done_rx.recv() {
                Ok((index, outcome)) => outcomes[index] = Some(outcome),
                Err(_) => break,
            }
        }
        if self.control.is_cancelled() {
            return Err(KestrelError::cancelled());
        }
        let mut had_error = false;
        for (index, (source, destination)) in files.iter().enumerate() {
            let outcome = outcomes[index].take();
            match outcome {
                Some(Ok(())) => {}
                Some(Err(error)) if error.code == ErrorCode::Cancelled => return Err(error),
                Some(Err(error)) => {
                    let elevated = Some(ElevatedOp {
                        kind: "copy".to_string(),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(destination.to_string_lossy().to_string()),
                    });
                    match self.handle_error(source, Some(destination), &error, elevated)? {
                        Recovery::Retry => {
                            if self.copy_file(source, destination)? {
                                had_error = true;
                            }
                        }
                        Recovery::ElevatedSuccess => {}
                        Recovery::Skip => had_error = true,
                    }
                }
                None => return Err(KestrelError::cancelled()),
            }
        }
        Ok(had_error)
    }

    fn copy_file(&mut self, source: &Path, destination: &Path) -> Result<bool, KestrelError> {
        let mut auto_retries = 0u32;
        loop {
            self.control.checkpoint()?;
            if let Some(injector) = &self.engine.fault_injector {
                if let Err(error) = injector.before_copy(source, destination) {
                    if error.code == ErrorCode::Cancelled {
                        return Err(error);
                    }
                    if auto_retry(&self.control, &error, &mut auto_retries)? {
                        continue;
                    }
                    let elevated = Some(ElevatedOp {
                        kind: "copy".to_string(),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(destination.to_string_lossy().to_string()),
                    });
                    match self.handle_error(source, Some(destination), &error, elevated)? {
                        Recovery::Retry => {
                            auto_retries = 0;
                            continue;
                        }
                        Recovery::ElevatedSuccess => {
                            // The elevated runner performs the whole operation
                            // (the injector's simulated failure is resolved by it).
                            if fs::symlink_metadata(fs_path(destination)).is_err()
                                && fs::symlink_metadata(fs_path(source)).is_ok()
                            {
                                // Injector fired before any bytes were copied and
                                // the runner returned success without doing work
                                // (mock case): perform the copy now.
                                let control = self.control.clone();
                                let job_id = self.job_id.clone();
                                let hooks = CopyHooks {
                                    control: &control,
                                    flags: self.flags,
                                    job_id: &job_id,
                                    on_bytes: &|_| {},
                                    on_current: &|_, _| {},
                                    on_temp_added: &|_| {},
                                    on_temp_removed: &|_| {},
                                };
                                let _ = fs_ops::copy_single_file(source, destination, &hooks);
                            }
                            return Ok(false);
                        }
                        Recovery::Skip => return Ok(true),
                    }
                }
            }
            let engine = Arc::clone(&self.engine);
            let job_id = self.job_id.clone();
            let control = self.control.clone();
            let e_bytes = Arc::clone(&engine);
            let j_bytes = job_id.clone();
            let e_cur = Arc::clone(&engine);
            let j_cur = job_id.clone();
            let e_ta = Arc::clone(&engine);
            let j_ta = job_id.clone();
            let e_tr = Arc::clone(&engine);
            let j_tr = job_id.clone();
            let hooks = CopyHooks {
                control: &control,
                flags: self.flags,
                job_id: &job_id,
                on_bytes: &|delta| e_bytes.progress_delta(&j_bytes, delta),
                on_current: &move |src, dst| e_cur.set_current_path(&j_cur, src, Some(dst)),
                on_temp_added: &move |path| e_ta.temp_added(&j_ta, path),
                on_temp_removed: &move |path| e_tr.temp_removed(&j_tr, path),
            };
            match fs_ops::copy_single_file(source, destination, &hooks) {
                Ok(()) => return Ok(false),
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(error) => {
                    if auto_retry(&self.control, &error, &mut auto_retries)? {
                        continue;
                    }
                    let elevated = Some(ElevatedOp {
                        kind: "copy".to_string(),
                        source: source.to_string_lossy().to_string(),
                        destination: Some(destination.to_string_lossy().to_string()),
                    });
                    match self.handle_error(source, Some(destination), &error, elevated)? {
                        Recovery::Retry => {
                            auto_retries = 0;
                            continue;
                        }
                        Recovery::ElevatedSuccess => return Ok(false),
                        Recovery::Skip => return Ok(true),
                    }
                }
            }
        }
    }

    fn delete_tree(&mut self, path: &Path, depth: u32) -> Result<bool, KestrelError> {
        self.control.checkpoint()?;
        if depth > 512 {
            let error =
                KestrelError::invalid_input("The folder tree is too deep to delete safely.")
                    .with_location(path.display().to_string());
            let _ = self.handle_error(path, None, &error, None)?;
            return Ok(true);
        }
        self.engine.set_current_path(&self.job_id, path, None);
        let meta = match self.retry_io(path, None, self.elevated_delete(path), || {
            fs::symlink_metadata(fs_path(path))
                .map_err(|error| KestrelError::from_io(&error, Some(path)))
        })? {
            IoOutcome::Done(meta) => meta,
            IoOutcome::Skipped => return Ok(true),
            IoOutcome::ElevatedDone => return Ok(false),
        };
        if is_link_meta(&meta) {
            return match self.retry_io(path, None, self.elevated_delete(path), || {
                fs_ops::remove_link_path(path, &meta)
            })? {
                IoOutcome::Done(()) | IoOutcome::ElevatedDone => Ok(false),
                IoOutcome::Skipped => Ok(true),
            };
        }
        if meta.is_dir() {
            let children = match self.read_dir_paths(path)? {
                Some(children) => children,
                None => return Ok(true),
            };
            let mut had_error = false;
            for child in children {
                self.control.checkpoint()?;
                if self.delete_tree(&child, depth + 1)? {
                    had_error = true;
                }
            }
            if had_error {
                // Leave the folder in place because skipped children remain.
                return Ok(true);
            }
            return match self.retry_io(path, None, self.elevated_delete(path), || {
                fs_ops::remove_dir_raw(path)
            })? {
                IoOutcome::Done(()) | IoOutcome::ElevatedDone => Ok(false),
                IoOutcome::Skipped => Ok(true),
            };
        }
        match self.retry_io(path, None, self.elevated_delete(path), || {
            fs_ops::remove_file_raw(path)
        })? {
            IoOutcome::Done(()) | IoOutcome::ElevatedDone => Ok(false),
            IoOutcome::Skipped => Ok(true),
        }
    }

    fn move_tree(
        &mut self,
        source: &Path,
        destination: &Path,
        depth: u32,
    ) -> Result<MoveResult, KestrelError> {
        self.control.checkpoint()?;
        if depth > 512 {
            let error = KestrelError::invalid_input("The folder tree is too deep to move safely.")
                .with_location(source.display().to_string());
            let _ = self.handle_error(source, Some(destination), &error, None)?;
            return Ok(MoveResult {
                had_error: true,
                moved: false,
            });
        }
        self.engine
            .set_current_path(&self.job_id, source, Some(destination));
        // Fast path: atomic rename on the same volume.
        match fs::rename(fs_path(source), fs_path(destination)) {
            Ok(()) => {
                return Ok(MoveResult {
                    had_error: false,
                    moved: true,
                })
            }
            Err(error) if is_cross_device_error(&error) => {
                // Fall through to copy -> delete-source.
            }
            Err(error) => {
                let typed = KestrelError::from_io(&error, Some(destination));
                let mut auto_retries = 0u32;
                let mut current_error = typed;
                let elevated = Some(ElevatedOp {
                    kind: "move".to_string(),
                    source: source.to_string_lossy().to_string(),
                    destination: Some(destination.to_string_lossy().to_string()),
                });
                loop {
                    if auto_retry(&self.control, &current_error, &mut auto_retries)? {
                        match fs::rename(fs_path(source), fs_path(destination)) {
                            Ok(()) => {
                                return Ok(MoveResult {
                                    had_error: false,
                                    moved: true,
                                })
                            }
                            Err(retry_error) if is_cross_device_error(&retry_error) => break,
                            Err(retry_error) => {
                                current_error =
                                    KestrelError::from_io(&retry_error, Some(destination));
                                continue;
                            }
                        }
                    }
                    match self.handle_error(
                        source,
                        Some(destination),
                        &current_error,
                        elevated.clone(),
                    )? {
                        Recovery::Retry => {
                            auto_retries = 0;
                            match fs::rename(fs_path(source), fs_path(destination)) {
                                Ok(()) => {
                                    return Ok(MoveResult {
                                        had_error: false,
                                        moved: true,
                                    })
                                }
                                Err(retry_error) if is_cross_device_error(&retry_error) => break,
                                Err(retry_error) => {
                                    current_error =
                                        KestrelError::from_io(&retry_error, Some(destination));
                                    continue;
                                }
                            }
                        }
                        Recovery::ElevatedSuccess => {
                            let source_gone = fs::symlink_metadata(fs_path(source)).is_err();
                            return Ok(MoveResult {
                                had_error: !source_gone,
                                moved: source_gone,
                            });
                        }
                        Recovery::Skip => {
                            return Ok(MoveResult {
                                had_error: true,
                                moved: false,
                            })
                        }
                    }
                }
            }
        }
        // Cross-volume fallback: copy -> verify (optionally) -> delete source.
        let copy_had_error = self.copy_tree(source, destination, depth)?;
        if copy_had_error {
            return Ok(MoveResult {
                had_error: true,
                moved: false,
            });
        }
        let delete_had_error = self.delete_tree(source, depth)?;
        let source_gone = fs::symlink_metadata(fs_path(source)).is_err();
        Ok(MoveResult {
            had_error: delete_had_error || !source_gone,
            moved: !delete_had_error && source_gone,
        })
    }

    // ---- Trash / delete / restore -----------------------------------------

    fn run_trash(&mut self, sources: &[PathBuf]) -> Result<(), KestrelError> {
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let mut auto_retries = 0u32;
            loop {
                let result = platform::trash_single_path(source);
                match result {
                    Ok(entry) => {
                        self.outcomes
                            .trashed
                            .push((source.clone(), entry.id.clone()));
                        let bytes = self
                            .engine
                            .get_job_snapshot(&self.job_id)
                            .and_then(|job| job.items.get(index).map(|item| item.bytes_total))
                            .unwrap_or(0);
                        self.engine.progress_delta(&self.job_id, bytes as i64);
                        self.finish_item(index, ItemStatus::Done, None);
                        break;
                    }
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(error) => {
                        if auto_retry(&self.control, &error, &mut auto_retries)? {
                            continue;
                        }
                        match self.handle_error(source, None, &error, None)? {
                            Recovery::Retry => {
                                auto_retries = 0;
                                continue;
                            }
                            Recovery::Skip | Recovery::ElevatedSuccess => {
                                self.finish_item(index, ItemStatus::Failed, None);
                                break;
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn run_permanent_delete(&mut self, sources: &[PathBuf]) -> Result<(), KestrelError> {
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let had_error = self.delete_tree(source, 0)?;
            let bytes = self
                .engine
                .get_job_snapshot(&self.job_id)
                .and_then(|job| job.items.get(index).map(|item| item.bytes_total))
                .unwrap_or(0);
            if !had_error {
                self.engine.progress_delta(&self.job_id, bytes as i64);
            }
            self.finish_item(
                index,
                if had_error {
                    ItemStatus::Failed
                } else {
                    ItemStatus::Done
                },
                None,
            );
        }
        Ok(())
    }

    fn find_trash_entry(&self, id: &str) -> Result<Option<TrashEntry>, KestrelError> {
        Ok(platform::list_trash()?
            .into_iter()
            .find(|entry| entry.id == id))
    }

    fn run_restore(&mut self, sources: &[PathBuf]) -> Result<(), KestrelError> {
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let id = source.to_string_lossy().to_string();
            let entry = match self.find_trash_entry(&id) {
                Ok(Some(entry)) => entry,
                Ok(None) => {
                    let error = KestrelError::not_found("The Trash item no longer exists.");
                    match self.handle_error(Path::new(&id), None, &error, None)? {
                        Recovery::Retry => {
                            // Retry once through the loop by continuing outer item.
                            self.finish_item(index, ItemStatus::Failed, None);
                            continue;
                        }
                        _ => {
                            self.finish_item(index, ItemStatus::Failed, None);
                            continue;
                        }
                    }
                }
                Err(error) => {
                    self.handle_error(Path::new(&id), None, &error, None)?;
                    self.finish_item(index, ItemStatus::Failed, None);
                    continue;
                }
            };
            let data_path = entry.data_path.clone();
            let Some(data_path) =
                data_path.filter(|path| fs::symlink_metadata(fs_path(path)).is_ok())
            else {
                let detail = entry
                    .error
                    .clone()
                    .unwrap_or_else(|| "The Trash item data is missing.".to_string());
                let error = KestrelError::not_found("The Trash item data is unavailable.")
                    .with_detail(detail);
                let restore =
                    self.handle_error(Path::new(&entry.original_path), None, &error, None)?;
                if matches!(restore, Recovery::Retry) {
                    // one direct retry by recursing item loop is complex; mark failed
                }
                self.finish_item(index, ItemStatus::Failed, None);
                continue;
            };
            if entry.original_path.trim().is_empty() {
                let error = KestrelError::invalid_input(
                    "The Trash item has no original location to restore to.",
                );
                self.handle_error(Path::new(&entry.id), None, &error, None)?;
                self.finish_item(index, ItemStatus::Failed, None);
                continue;
            }
            let original = PathBuf::from(&entry.original_path);
            let source_is_dir = entry.kind == "folder";
            // Ensure parent exists; if not, recreate it.
            if let Some(parent) = original.parent() {
                if fs::symlink_metadata(fs_path(parent)).is_err() {
                    if let Ok(()) = fs::create_dir_all(fs_path(parent)) {
                        // parent recreated
                    }
                }
            }
            let mut desired = original.clone();
            if fs::symlink_metadata(fs_path(&desired)).is_ok() {
                let can_merge = false;
                let Some(action) = self.resolve_conflict(&data_path, &desired, can_merge)? else {
                    self.finish_item(index, ItemStatus::Skipped, None);
                    continue;
                };
                match action {
                    ConflictAction::Skip => {
                        self.finish_item(index, ItemStatus::Skipped, None);
                        continue;
                    }
                    ConflictAction::KeepBoth => {
                        desired = keep_both_path(&desired, source_is_dir);
                    }
                    ConflictAction::Replace => {
                        let backup = old_part_path(&desired, &self.job_id);
                        match self.retry_io(&desired, Some(&backup), None, || {
                            fs::rename(fs_path(&desired), fs_path(&backup))
                                .map_err(|error| KestrelError::from_io(&error, Some(&desired)))
                        })? {
                            IoOutcome::Done(()) | IoOutcome::ElevatedDone => {}
                            IoOutcome::Skipped => {
                                self.finish_item(index, ItemStatus::Failed, None);
                                continue;
                            }
                        }
                        let result = self.move_tree(&data_path, &desired, 0);
                        match result {
                            Ok(outcome) if !outcome.had_error && outcome.moved => {
                                let _ = fs_ops::remove_path_permanent(&backup, &self.control);
                                self.finish_restore_success(index, &entry, &desired);
                            }
                            Ok(_) => {
                                let _ = fs_ops::remove_path_permanent(&desired, &self.control);
                                let _ = fs::rename(fs_path(&backup), fs_path(&desired));
                                self.finish_item(index, ItemStatus::Failed, None);
                            }
                            Err(error) => {
                                let _ = fs_ops::remove_path_permanent(&desired, &self.control);
                                let _ = fs::rename(fs_path(&backup), fs_path(&desired));
                                return Err(error);
                            }
                        }
                        continue;
                    }
                    ConflictAction::Merge => unreachable!(),
                }
            }
            let outcome = self.move_tree(&data_path, &desired, 0)?;
            if outcome.moved && !outcome.had_error {
                self.finish_restore_success(index, &entry, &desired);
            } else {
                // Partial/failed: if destination was partially created, keep it?
                // Data still in Trash when moved == false; clean any partial copy
                // to keep Trash restore atomic.
                if !outcome.moved && fs::symlink_metadata(fs_path(&desired)).is_ok() {
                    let _ = fs_ops::remove_path_permanent(&desired, &self.control);
                }
                self.finish_item(index, ItemStatus::Failed, None);
            }
        }
        Ok(())
    }

    fn finish_restore_success(&mut self, index: usize, entry: &TrashEntry, destination: &Path) {
        if let Err(error) = platform::trash_remove_metadata(entry) {
            let warning = format!(
                "The item was restored, but its Trash metadata could not be removed: {}",
                error.message
            );
            self.warnings.push(warning.clone());
            self.engine.update_job(&self.job_id, false, false, |job| {
                job.warnings.push(warning);
            });
        }
        self.outcomes
            .restored
            .push((entry.id.clone(), destination.to_path_buf()));
        let bytes = self
            .engine
            .get_job_snapshot(&self.job_id)
            .and_then(|job| job.items.get(index).map(|item| item.bytes_total))
            .unwrap_or(0);
        self.engine.progress_delta(&self.job_id, bytes as i64);
        self.finish_item(index, ItemStatus::Done, Some(destination));
    }

    fn delete_trash_entry(&mut self, index: usize, id: &str) -> Result<(), KestrelError> {
        let entry = match self.find_trash_entry(id)? {
            Some(entry) => entry,
            None => {
                let error = KestrelError::not_found("The Trash item no longer exists.");
                self.handle_error(Path::new(id), None, &error, None)?;
                self.finish_item(index, ItemStatus::Failed, None);
                return Ok(());
            }
        };
        let mut had_error = false;
        if let Some(data_path) = &entry.data_path {
            if fs::symlink_metadata(fs_path(data_path)).is_ok() {
                had_error = self.delete_tree(data_path, 0)?;
            }
        }
        if !had_error {
            if let Err(error) = platform::trash_remove_metadata(&entry) {
                let record = JobErrorRecord::from_trash_error(&error, &entry);
                self.record_error(record);
                had_error = true;
            }
        }
        if !had_error {
            let bytes = self
                .engine
                .get_job_snapshot(&self.job_id)
                .and_then(|job| job.items.get(index).map(|item| item.bytes_total))
                .unwrap_or(0);
            self.engine.progress_delta(&self.job_id, bytes as i64);
        }
        self.finish_item(
            index,
            if had_error {
                ItemStatus::Failed
            } else {
                ItemStatus::Done
            },
            None,
        );
        Ok(())
    }

    fn run_delete_from_trash(&mut self, sources: &[PathBuf]) -> Result<(), KestrelError> {
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let id = source.to_string_lossy().to_string();
            self.delete_trash_entry(index, &id)?;
        }
        Ok(())
    }

    fn run_empty_trash(&mut self) -> Result<(), KestrelError> {
        let job = self.engine.get_job_snapshot(&self.job_id);
        let ids: Vec<String> = job
            .map(|job| job.items.iter().map(|item| item.source.clone()).collect())
            .unwrap_or_default();
        for (index, id) in ids.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            self.delete_trash_entry(index, id)?;
        }
        Ok(())
    }

    // ---- Phase 15 volume operations ---------------------------------------

    fn volume_manager(&self) -> Result<Arc<VolumeManager>, KestrelError> {
        self.engine.volume.clone().ok_or_else(|| {
            KestrelError::unsupported("Volume operations are not available in this build.")
        })
    }

    fn open_volume_folder(
        &self,
        manager: &Arc<VolumeManager>,
        volume: &str,
    ) -> Result<(Arc<VolumeSession>, String), KestrelError> {
        let location = LocationRef::new(ProviderKind::Volume, volume.to_string(), "Volume");
        manager
            .session_for_location(&location)
            .map_err(|error| error.to_kestrel())
    }

    fn require_volume_writable(&self, session: &VolumeSession) -> Result<(), KestrelError> {
        if session.capabilities().write {
            Ok(())
        } else {
            Err(kestrel_volume::fs::VolumeFsError::ReadOnly(
                "This volume is read-only. Enable editing for this volume first.".into(),
            )
            .to_kestrel())
        }
    }

    fn note_volume_warning(&mut self, message: String) {
        if !self.warnings.contains(&message) {
            self.warnings.push(message.clone());
            self.engine.update_job(&self.job_id, true, false, |job| {
                if !job.warnings.contains(&message) {
                    job.warnings.push(message);
                }
            });
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_volume_conflict(
        &mut self,
        source_path: String,
        destination_path: String,
        source_kind: &str,
        destination_kind: &str,
        source_size: u64,
        destination_size: u64,
        source_modified_ms: Option<i64>,
        destination_modified_ms: Option<i64>,
        can_merge: bool,
    ) -> Result<ConflictAction, KestrelError> {
        if let Some(action) = self.default_conflict {
            if action != ConflictAction::Merge || can_merge {
                return Ok(action);
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        let info = ConflictInfo {
            id: id.clone(),
            source_path,
            destination_path,
            source_kind: source_kind.to_string(),
            destination_kind: destination_kind.to_string(),
            source_size,
            destination_size,
            source_modified_ms,
            destination_modified_ms,
            can_merge,
        };
        let info_for_job = info.clone();
        self.engine.update_job(&self.job_id, true, true, |job| {
            job.status = JobStatus::WaitingConflict;
            job.pending_conflict = Some(info_for_job);
        });
        let resolution = loop {
            let mut state = self.engine.state.lock();
            if let Some(resolution) = state.conflict_resolutions.remove(&id) {
                break resolution;
            }
            if self.control.is_cancelled() || self.engine.shutdown.load(Ordering::SeqCst) {
                drop(state);
                self.engine.update_job(&self.job_id, true, true, |job| {
                    job.pending_conflict = None;
                    job.status = JobStatus::Running;
                });
                return Err(KestrelError::cancelled());
            }
            self.engine.cv.wait(&mut state);
        };
        self.engine.update_job(&self.job_id, true, true, |job| {
            job.pending_conflict = None;
            job.status = JobStatus::Running;
        });
        if resolution.action == ConflictAction::Merge && !info.can_merge {
            return Err(KestrelError::invalid_input(
                "Merge is only available for folder-to-folder conflicts.",
            ));
        }
        if resolution.apply_to_all {
            self.default_conflict = Some(resolution.action);
        }
        Ok(resolution.action)
    }

    fn verify_volume_reader_matches_local(
        reader: &dyn kestrel_volume::fs::VolumeReadAt,
        local: &Path,
        control: &TransferControl,
    ) -> Result<bool, KestrelError> {
        use std::io::Read;
        let meta = fs::metadata(fs_path(local))
            .map_err(|error| KestrelError::from_io(&error, Some(local)))?;
        if meta.len() != reader.len() {
            return Ok(false);
        }
        let mut file = File::open(fs_path(local))
            .map_err(|error| KestrelError::from_io(&error, Some(local)))?;
        let mut local_buf = vec![0u8; 1024 * 1024];
        let mut volume_buf = vec![0u8; 1024 * 1024];
        let mut offset = 0u64;
        loop {
            control.checkpoint()?;
            let read = file
                .read(&mut local_buf)
                .map_err(|error| KestrelError::from_io(&error, Some(local)))?;
            if read == 0 {
                break;
            }
            let got = reader
                .read_exact_at(offset, &mut volume_buf[..read])
                .map_err(|error| error.to_kestrel())?;
            if got != read || volume_buf[..read] != local_buf[..read] {
                return Ok(false);
            }
            offset += read as u64;
        }
        Ok(offset == reader.len())
    }

    fn copy_volume_file_to_local(
        &mut self,
        session: &Arc<VolumeSession>,
        source_inner: &str,
        destination: &Path,
        modified_ms: Option<i64>,
    ) -> Result<(), KestrelError> {
        use std::io::Write;
        let reader = session
            .open_read(source_inner)
            .map_err(|error| error.to_kestrel())?;
        let total = reader.len();
        let temp = fs_ops::temp_part_path(destination, &self.job_id);
        self.engine.temp_added(&self.job_id, &temp);
        let result = (|| -> Result<(), KestrelError> {
            let mut file = File::create(fs_path(&temp))
                .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
            let mut buffer = vec![0u8; 1024 * 1024];
            let mut offset = 0u64;
            while offset < total {
                self.control.checkpoint()?;
                let len = (total - offset).min(buffer.len() as u64) as usize;
                let read = reader
                    .read_at(offset, &mut buffer[..len])
                    .map_err(|error| error.to_kestrel())?;
                if read == 0 {
                    return Err(KestrelError::internal(
                        "The volume returned fewer bytes than the file size.",
                    ));
                }
                file.write_all(&buffer[..read])
                    .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
                offset += read as u64;
                self.engine.progress_delta(&self.job_id, read as i64);
            }
            file.sync_all()
                .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
            drop(file);
            if self.flags.verify_copy
                && !Self::verify_volume_reader_matches_local(reader.as_ref(), &temp, &self.control)?
            {
                return Err(KestrelError::internal(
                    "Copy verification failed: the written file does not match the volume data.",
                ));
            }
            if let Some(modified_ms) = modified_ms {
                if modified_ms >= 0 {
                    if let Some(time) =
                        std::time::UNIX_EPOCH.checked_add(Duration::from_millis(modified_ms as u64))
                    {
                        if let Ok(handle) = fs::OpenOptions::new().write(true).open(fs_path(&temp))
                        {
                            let _ = handle.set_modified(time);
                        }
                    }
                }
            }
            if fs::symlink_metadata(fs_path(destination)).is_ok() {
                remove_dest_path(destination, &self.control)?;
            }
            fs::rename(fs_path(&temp), fs_path(destination))
                .map_err(|error| KestrelError::from_io(&error, Some(destination)))?;
            Ok(())
        })();
        match result {
            Ok(()) => {
                self.engine.temp_removed(&self.job_id, &temp);
                Ok(())
            }
            Err(error) => {
                let _ = fs::remove_file(fs_path(&temp));
                self.engine.temp_removed(&self.job_id, &temp);
                Err(error)
            }
        }
    }

    fn copy_volume_entry_to_local(
        &mut self,
        session: &Arc<VolumeSession>,
        volume: &str,
        source_inner: &str,
        destination: &Path,
    ) -> Result<VolumeCopyOutResult, KestrelError> {
        let source_meta = session
            .stat(source_inner)
            .map_err(|error| error.to_kestrel())?;
        if source_meta.is_symlink || source_meta.kind == kestrel_volume::fs::VolumeItemKind::Symlink
        {
            self.note_volume_warning(format!(
                "Skipped symbolic link '{}' (symbolic links are not copied from volumes in Kestrel v1).",
                volume_entry_location(volume, source_inner)
            ));
            return Ok(VolumeCopyOutResult::Skipped);
        }
        let source_is_dir = source_meta.kind.is_folder();
        let mut effective_dest = destination.to_path_buf();
        let mut created = true;
        let mut merge_existing = false;
        if let Ok(dst_meta) = fs::symlink_metadata(fs_path(destination)) {
            let dst_is_dir = dst_meta.is_dir() && !is_link_meta(&dst_meta);
            let action = self.resolve_volume_conflict(
                volume_entry_location(volume, source_inner),
                destination.to_string_lossy().to_string(),
                if source_is_dir { "folder" } else { "file" },
                if dst_is_dir { "folder" } else { "file" },
                if source_is_dir { 0 } else { source_meta.size },
                if dst_is_dir { 0 } else { dst_meta.len() },
                source_meta.modified_ms,
                metadata_modified_ms(&dst_meta),
                source_is_dir && dst_is_dir,
            )?;
            match action {
                ConflictAction::Skip => return Ok(VolumeCopyOutResult::Skipped),
                ConflictAction::KeepBoth => {
                    effective_dest = keep_both_path(destination, source_is_dir);
                    created = true;
                }
                ConflictAction::Replace => {
                    remove_dest_path(destination, &self.control)?;
                    created = true;
                }
                ConflictAction::Merge => {
                    if !(source_is_dir && dst_is_dir) {
                        return Err(KestrelError::invalid_input(
                            "Merge is only available for folder-to-folder conflicts.",
                        ));
                    }
                    merge_existing = true;
                    created = false;
                }
            }
        }
        if source_is_dir {
            if !merge_existing {
                fs::create_dir(fs_path(&effective_dest))
                    .map_err(|error| KestrelError::from_io(&error, Some(&effective_dest)))?;
            }
            let entries = session
                .read_dir(source_inner)
                .map_err(|error| error.to_kestrel())?;
            for entry in entries {
                self.control.checkpoint()?;
                if entry.is_symlink || entry.kind == kestrel_volume::fs::VolumeItemKind::Symlink {
                    self.note_volume_warning(format!(
                        "Skipped symbolic link '{}' inside the folder (not copied in v1).",
                        volume_entry_location(volume, &entry.path)
                    ));
                    continue;
                }
                let child_inner = join_inner_path(source_inner, &entry.name);
                let child_dest = effective_dest.join(&entry.name);
                match self.copy_volume_entry_to_local(session, volume, &child_inner, &child_dest)? {
                    VolumeCopyOutResult::Done { dest, created } => {
                        if merge_existing && created {
                            self.outcomes.copied_created.push(dest);
                        }
                    }
                    VolumeCopyOutResult::Skipped => {}
                }
            }
            Ok(VolumeCopyOutResult::Done {
                dest: effective_dest,
                created,
            })
        } else {
            self.copy_volume_file_to_local(
                session,
                source_inner,
                &effective_dest,
                source_meta.modified_ms,
            )?;
            Ok(VolumeCopyOutResult::Done {
                dest: effective_dest,
                created,
            })
        }
    }

    fn execute_volume_copy_out(
        &mut self,
        volume: &str,
        entries: &[String],
        destination: &Path,
    ) -> Result<(), KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        for (index, rel) in entries.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let source_inner = join_inner_path(&folder_inner, rel);
            let name = file_name_of(rel).to_string();
            let wanted = destination.join(&name);
            loop {
                self.control.checkpoint()?;
                let result =
                    self.copy_volume_entry_to_local(&session, volume, &source_inner, &wanted);
                match result {
                    Ok(VolumeCopyOutResult::Done { dest, created }) => {
                        if created {
                            self.outcomes.copied_created.push(dest.clone());
                        }
                        self.finish_item(index, ItemStatus::Done, Some(&dest));
                        break;
                    }
                    Ok(VolumeCopyOutResult::Skipped) => {
                        self.finish_item(index, ItemStatus::Skipped, None);
                        break;
                    }
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(error) => {
                        let label = volume_entry_location(volume, &source_inner);
                        match self.handle_error(Path::new(&label), Some(&wanted), &error, None)? {
                            Recovery::Retry => continue,
                            Recovery::Skip => {
                                self.finish_item(index, ItemStatus::Skipped, None);
                                break;
                            }
                            Recovery::ElevatedSuccess => {
                                self.finish_item(index, ItemStatus::Done, None);
                                break;
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn copy_local_file_to_volume(
        &mut self,
        session: &Arc<VolumeSession>,
        source: &Path,
        dest_inner: &str,
        total: u64,
        verify: bool,
    ) -> Result<(), KestrelError> {
        use std::io::Read;
        let fs_kind = session.registration.fs_kind;
        let parent_inner =
            kestrel_volume::fs::path::parent_inner_path(dest_inner).unwrap_or_default();
        let temp_name = temp_write_name(&uuid::Uuid::new_v4().simple().to_string());
        validate_new_name(fs_kind, &temp_name).map_err(|error| error.to_kestrel())?;
        let temp_inner = join_inner_path(&parent_inner, &temp_name);
        let control = self.control.clone();
        let engine = Arc::clone(&self.engine);
        let job_id = self.job_id.clone();
        let mut file = File::open(fs_path(source))
            .map_err(|error| KestrelError::from_io(&error, Some(source)))?;
        let mut last = 0u64;
        let mut fill =
            |offset: u64, buf: &mut [u8]| -> Result<usize, kestrel_volume::fs::VolumeFsError> {
                if control.checkpoint().is_err() {
                    return Err(kestrel_volume::fs::VolumeFsError::Cancelled);
                }
                use std::io::{Seek, SeekFrom};
                file.seek(SeekFrom::Start(offset))
                    .map_err(|error| kestrel_volume::fs::VolumeFsError::Io(error.to_string()))?;
                let mut done = 0usize;
                while done < buf.len() {
                    match file.read(&mut buf[done..]) {
                        Ok(0) => break,
                        Ok(read) => done += read,
                        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(error) => {
                            return Err(kestrel_volume::fs::VolumeFsError::Io(error.to_string()))
                        }
                    }
                }
                Ok(done)
            };
        let mut progress = |done: u64| -> bool {
            if done > last {
                engine.progress_delta(&job_id, (done - last) as i64);
                last = done;
            }
            !control.is_cancelled()
        };
        let written = session.write_file(&temp_inner, &mut fill, total, &mut progress);
        if let Err(error) = written {
            let _ = session.remove_file(&temp_inner);
            let _ = session.flush();
            return Err(error.to_kestrel());
        }
        if let Err(error) = session.flush() {
            let _ = session.remove_file(&temp_inner);
            let _ = session.flush();
            return Err(error.to_kestrel());
        }
        let needs_verify = verify || self.flags.verify_copy;
        if needs_verify {
            let verified = match session.open_read(&temp_inner) {
                Ok(reader) => {
                    Self::verify_volume_reader_matches_local(reader.as_ref(), source, &self.control)
                }
                Err(error) => Err(error.to_kestrel()),
            };
            let verified = match verified {
                Ok(value) => value,
                Err(error) => {
                    let _ = session.remove_file(&temp_inner);
                    let _ = session.flush();
                    return Err(error);
                }
            };
            if !verified {
                let _ = session.remove_file(&temp_inner);
                let _ = session.flush();
                return Err(KestrelError::internal(
                    "Copy verification failed: the written volume file does not match the local source.",
                ));
            }
        }
        if let Err(error) = session.rename(&temp_inner, dest_inner) {
            let _ = session.remove_file(&temp_inner);
            let _ = session.flush();
            return Err(error.to_kestrel());
        }
        if let Err(error) = session.flush() {
            return Err(error.to_kestrel());
        }
        Ok(())
    }

    fn require_writable_session(&self, session: &VolumeSession) -> Result<(), KestrelError> {
        self.require_volume_writable(session)
    }

    #[allow(clippy::too_many_arguments)]
    fn copy_local_node_to_volume(
        &mut self,
        session: &Arc<VolumeSession>,
        volume_folder: &str,
        source: &Path,
        dest_inner: &str,
        dest_rel: &str,
        record_created: bool,
        verify: bool,
    ) -> Result<VolumeTransferResult, KestrelError> {
        let fs_kind = session.registration.fs_kind;
        let source_meta = fs::symlink_metadata(fs_path(source))
            .map_err(|error| KestrelError::from_io(&error, Some(source)))?;
        if is_link_meta(&source_meta) {
            self.note_volume_warning(format!(
                "Skipped symbolic link '{}' (symbolic links cannot be copied to volumes in v1).",
                source.display()
            ));
            return Ok(VolumeTransferResult::Skipped);
        }
        let is_dir = source_meta.is_dir();
        let mut dest_inner = dest_inner.to_string();
        let mut dest_rel = dest_rel.to_string();
        let mut freshly_created = true;
        let mut merge_existing = false;
        if let Ok(dst_meta) = session.stat(&dest_inner) {
            let dst_is_dir = dst_meta.kind.is_folder() && !dst_meta.is_symlink;
            let action = self.resolve_volume_conflict(
                source.to_string_lossy().to_string(),
                volume_entry_location(volume_folder, &dest_inner),
                if is_dir { "folder" } else { "file" },
                if dst_is_dir { "folder" } else { "file" },
                if is_dir { 0 } else { source_meta.len() },
                if dst_is_dir { 0 } else { dst_meta.size },
                metadata_modified_ms(&source_meta),
                dst_meta.modified_ms,
                is_dir && dst_is_dir,
            )?;
            match action {
                ConflictAction::Skip => return Ok(VolumeTransferResult::Skipped),
                ConflictAction::KeepBoth => {
                    let parent_inner = kestrel_volume::fs::path::parent_inner_path(&dest_inner)
                        .unwrap_or_default();
                    let old_name = file_name_of(&dest_inner).to_string();
                    let new_inner =
                        volume_keep_both_inner(session, &parent_inner, &old_name, is_dir)?;
                    let new_name = file_name_of(&new_inner).to_string();
                    dest_rel = match dest_rel.rsplit_once('/') {
                        Some((parent, _)) => format!("{parent}/{new_name}"),
                        None => new_name,
                    };
                    dest_inner = new_inner;
                    freshly_created = true;
                }
                ConflictAction::Replace => {
                    volume_remove_recursive(session, &dest_inner, 0)?;
                    session.flush().map_err(|error| error.to_kestrel())?;
                    freshly_created = true;
                }
                ConflictAction::Merge => {
                    if !(is_dir && dst_is_dir) {
                        return Err(KestrelError::invalid_input(
                            "Merge is only available for folder-to-folder conflicts.",
                        ));
                    }
                    merge_existing = true;
                    freshly_created = false;
                }
            }
        }
        if is_dir {
            if !merge_existing {
                session
                    .mkdir(&dest_inner)
                    .map_err(|error| error.to_kestrel())?;
                session.flush().map_err(|error| error.to_kestrel())?;
            }
            if freshly_created && record_created {
                self.outcomes
                    .volume_created
                    .push((volume_folder.to_string(), dest_rel.clone()));
            }
            let child_record = if freshly_created {
                false
            } else {
                record_created
            };
            let mut children: Vec<(String, PathBuf)> = Vec::new();
            for entry in fs::read_dir(fs_path(source))
                .map_err(|error| KestrelError::from_io(&error, Some(source)))?
            {
                let entry = entry.map_err(|error| KestrelError::from_io(&error, Some(source)))?;
                let name = entry.file_name().to_string_lossy().to_string();
                children.push((name, entry.path()));
            }
            children.sort_by(|left, right| left.0.cmp(&right.0));
            for (name, child_source) in children {
                self.control.checkpoint()?;
                validate_new_name(fs_kind, &name).map_err(|error| error.to_kestrel())?;
                let child_meta = fs::symlink_metadata(fs_path(&child_source))
                    .map_err(|error| KestrelError::from_io(&error, Some(&child_source)))?;
                if is_link_meta(&child_meta) {
                    self.note_volume_warning(format!(
                        "Skipped symbolic link '{}' (symbolic links cannot be copied to volumes in v1).",
                        child_source.display()
                    ));
                    continue;
                }
                let child_inner = join_inner_path(&dest_inner, &name);
                let child_rel = if dest_rel.is_empty() {
                    name.clone()
                } else {
                    format!("{dest_rel}/{name}")
                };
                self.copy_local_node_to_volume(
                    session,
                    volume_folder,
                    &child_source,
                    &child_inner,
                    &child_rel,
                    child_record,
                    verify,
                )?;
            }
            Ok(VolumeTransferResult::Done)
        } else {
            self.copy_local_file_to_volume(
                session,
                source,
                &dest_inner,
                source_meta.len(),
                verify,
            )?;
            if freshly_created && record_created {
                self.outcomes
                    .volume_created
                    .push((volume_folder.to_string(), dest_rel));
            }
            Ok(VolumeTransferResult::Done)
        }
    }

    fn execute_volume_copy_in(
        &mut self,
        volume: &str,
        sources: &[PathBuf],
        move_source: bool,
    ) -> Result<(), KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        self.require_writable_session(&session)?;
        for (index, source) in sources.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let name = source
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .ok_or_else(|| KestrelError::invalid_input("A source item has no name."))?;
            let target_inner = join_inner_path(&folder_inner, &name);
            let verify = move_source || self.flags.verify_copy;
            loop {
                self.control.checkpoint()?;
                let result = self.copy_local_node_to_volume(
                    &session,
                    volume,
                    source,
                    &target_inner,
                    &name,
                    true,
                    verify,
                );
                match result {
                    Ok(VolumeTransferResult::Done) => {
                        let mut status = ItemStatus::Done;
                        if move_source {
                            match platform::trash_single_path(source) {
                                Ok(entry) => {
                                    self.outcomes.trashed.push((source.clone(), entry.id));
                                }
                                Err(error) => {
                                    self.record_error(JobErrorRecord::from_error(
                                        &error,
                                        source,
                                        Some(Path::new(volume)),
                                    ));
                                    status = ItemStatus::Failed;
                                }
                            }
                        }
                        self.finish_item(index, status, None);
                        break;
                    }
                    Ok(VolumeTransferResult::Skipped) => {
                        self.finish_item(index, ItemStatus::Skipped, None);
                        break;
                    }
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(error) => match self.handle_error(source, None, &error, None)? {
                        Recovery::Retry => continue,
                        Recovery::Skip => {
                            self.finish_item(index, ItemStatus::Skipped, None);
                            break;
                        }
                        Recovery::ElevatedSuccess => {
                            self.finish_item(index, ItemStatus::Done, None);
                            break;
                        }
                    },
                }
            }
        }
        Ok(())
    }

    fn execute_volume_create(
        &mut self,
        volume: &str,
        name: &str,
        template: Option<&str>,
    ) -> Result<(), KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        self.require_writable_session(&session)?;
        self.control.checkpoint()?;
        self.set_current_item(0)?;
        let target_inner = join_inner_path(&folder_inner, name);
        loop {
            self.control.checkpoint()?;
            let is_folder = template == Some("folder");
            let result: Result<(), KestrelError> = match template {
                Some("folder") => session
                    .mkdir(&target_inner)
                    .and_then(|_| session.flush())
                    .map_err(|error| error.to_kestrel()),
                None | Some("textDocument") => session
                    .create_file(&target_inner)
                    .and_then(|_| session.flush())
                    .map_err(|error| error.to_kestrel()),
                Some(template_path) if !is_builtin_create_template(template_path) => {
                    let source = PathBuf::from(template_path);
                    let size = fs::symlink_metadata(fs_path(&source))
                        .map(|meta| meta.len())
                        .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
                    self.copy_local_file_to_volume(
                        &session,
                        &source,
                        &target_inner,
                        size,
                        self.flags.verify_copy,
                    )
                }
                Some(_) => Err(KestrelError::unsupported(
                    "This template cannot be created directly on a volume in Kestrel v1.",
                )),
            };
            match result {
                Ok(()) => {
                    let _ = is_folder;
                    self.outcomes
                        .volume_created
                        .push((volume.to_string(), name.to_string()));
                    self.finish_item(0, ItemStatus::Done, None);
                    break;
                }
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(error) => {
                    let label = volume_entry_location(volume, &target_inner);
                    match self.handle_error(Path::new(&label), None, &error, None)? {
                        Recovery::Retry => continue,
                        Recovery::Skip => {
                            self.finish_item(0, ItemStatus::Skipped, None);
                            break;
                        }
                        Recovery::ElevatedSuccess => {
                            self.finish_item(0, ItemStatus::Done, None);
                            break;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn execute_volume_rename(
        &mut self,
        volume: &str,
        old_rel: &str,
        new_name: &str,
    ) -> Result<(), KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        self.require_writable_session(&session)?;
        self.control.checkpoint()?;
        self.set_current_item(0)?;
        let new_rel = match old_rel.rsplit_once('/') {
            Some((parent, _)) => format!("{parent}/{new_name}"),
            None => new_name.to_string(),
        };
        let old_inner = join_inner_path(&folder_inner, old_rel);
        let new_inner = join_inner_path(&folder_inner, &new_rel);
        let label = volume_entry_location(volume, &old_inner);
        loop {
            self.control.checkpoint()?;
            let result = session
                .rename(&old_inner, &new_inner)
                .and_then(|_| session.flush());
            match result {
                Ok(()) => {
                    self.outcomes.volume_renamed.push((
                        volume.to_string(),
                        old_rel.to_string(),
                        new_rel.clone(),
                    ));
                    self.finish_item(0, ItemStatus::Done, None);
                    break;
                }
                Err(kestrel_volume::fs::VolumeFsError::Cancelled) => {
                    return Err(KestrelError::cancelled())
                }
                Err(error) => {
                    let error = error.to_kestrel();
                    if error.code == ErrorCode::Cancelled {
                        return Err(error);
                    }
                    match self.handle_error(Path::new(&label), None, &error, None)? {
                        Recovery::Retry => continue,
                        Recovery::Skip => {
                            self.finish_item(0, ItemStatus::Skipped, None);
                            break;
                        }
                        Recovery::ElevatedSuccess => {
                            self.finish_item(0, ItemStatus::Done, None);
                            break;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn execute_volume_delete(
        &mut self,
        volume: &str,
        entries: &[String],
    ) -> Result<(), KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        self.require_writable_session(&session)?;
        for (index, rel) in entries.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let inner = join_inner_path(&folder_inner, rel);
            let label = volume_entry_location(volume, &inner);
            loop {
                self.control.checkpoint()?;
                let result = volume_remove_recursive(&session, &inner, 0)
                    .and_then(|()| session.flush().map_err(|error| error.to_kestrel()));
                match result {
                    Ok(()) => {
                        self.finish_item(index, ItemStatus::Done, None);
                        break;
                    }
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(error) => match self.handle_error(Path::new(&label), None, &error, None)? {
                        Recovery::Retry => continue,
                        Recovery::Skip => {
                            self.finish_item(index, ItemStatus::Skipped, None);
                            break;
                        }
                        Recovery::ElevatedSuccess => {
                            self.finish_item(index, ItemStatus::Done, None);
                            break;
                        }
                    },
                }
            }
        }
        Ok(())
    }

    fn history_volume_delete(
        &mut self,
        volume: &str,
        entry: &str,
    ) -> Result<NodeResult, KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        self.require_writable_session(&session)?;
        let inner = join_inner_path(&folder_inner, entry);
        let result = volume_remove_recursive(&session, &inner, 0)
            .and_then(|()| session.flush().map_err(|error| error.to_kestrel()));
        match result {
            Ok(()) => {
                self.history_non_invertible = true;
                Ok(NodeResult {
                    status: NodeStatus::Done,
                    final_dest: None,
                    had_error: false,
                })
            }
            Err(error) if error.code == ErrorCode::Cancelled => Err(error),
            Err(error) => {
                self.record_error(JobErrorRecord::from_error(
                    &error,
                    Path::new(&volume_entry_location(volume, &inner)),
                    None,
                ));
                Ok(NodeResult {
                    status: NodeStatus::Failed,
                    final_dest: None,
                    had_error: true,
                })
            }
        }
    }

    fn history_volume_rename(
        &mut self,
        volume: &str,
        from: &str,
        to: &str,
    ) -> Result<NodeResult, KestrelError> {
        let manager = self.volume_manager()?;
        let (session, folder_inner) = self.open_volume_folder(&manager, volume)?;
        self.require_writable_session(&session)?;
        let from_inner = join_inner_path(&folder_inner, from);
        let to_inner = join_inner_path(&folder_inner, to);
        let result = session
            .rename(&from_inner, &to_inner)
            .and_then(|_| session.flush());
        match result {
            Ok(()) => {
                self.outcomes.volume_renamed.push((
                    volume.to_string(),
                    from.to_string(),
                    to.to_string(),
                ));
                Ok(NodeResult {
                    status: NodeStatus::Done,
                    final_dest: None,
                    had_error: false,
                })
            }
            Err(kestrel_volume::fs::VolumeFsError::Cancelled) => Err(KestrelError::cancelled()),
            Err(error) => {
                let error = error.to_kestrel();
                if error.code == ErrorCode::Cancelled {
                    return Err(error);
                }
                self.record_error(JobErrorRecord::from_error(
                    &error,
                    Path::new(&volume_entry_location(volume, &from_inner)),
                    None,
                ));
                Ok(NodeResult {
                    status: NodeStatus::Failed,
                    final_dest: None,
                    had_error: true,
                })
            }
        }
    }

    // ---- History jobs ------------------------------------------------------

    fn execute_history(&mut self, ops: &[HistoryOp]) -> Result<(), KestrelError> {
        for (index, op) in ops.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let node = match op {
                HistoryOp::MoveExact { src, dst } => {
                    self.transfer_node(TransferMode::Move, src, dst, 0)?
                }
                HistoryOp::TrashPath { src } => self.history_trash_path(src)?,
                HistoryOp::RestoreTrash { trash_id, dst } => {
                    self.history_restore_trash(index, trash_id, dst)?
                }
                HistoryOp::VolumeDelete { volume, entry } => {
                    self.history_volume_delete(volume, entry)?
                }
                HistoryOp::VolumeRename { volume, from, to } => {
                    self.history_volume_rename(volume, from, to)?
                }
            };
            let status = match node.status {
                NodeStatus::Skipped => ItemStatus::Skipped,
                NodeStatus::Failed => ItemStatus::Failed,
                NodeStatus::Done => {
                    if self.item_had_error {
                        ItemStatus::Failed
                    } else {
                        ItemStatus::Done
                    }
                }
            };
            self.finish_item(index, status, node.final_dest.as_deref());
        }
        Ok(())
    }

    fn history_trash_path(&mut self, src: &Path) -> Result<NodeResult, KestrelError> {
        let mut auto_retries = 0u32;
        loop {
            match platform::trash_single_path(src) {
                Ok(entry) => {
                    self.outcomes.trashed.push((src.to_path_buf(), entry.id));
                    return Ok(NodeResult {
                        status: NodeStatus::Done,
                        final_dest: None,
                        had_error: false,
                    });
                }
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(error) => {
                    if auto_retry(&self.control, &error, &mut auto_retries)? {
                        continue;
                    }
                    match self.handle_error(src, None, &error, None)? {
                        Recovery::Retry => {
                            auto_retries = 0;
                            continue;
                        }
                        Recovery::Skip | Recovery::ElevatedSuccess => {
                            return Ok(NodeResult {
                                status: NodeStatus::Failed,
                                final_dest: None,
                                had_error: true,
                            })
                        }
                    }
                }
            }
        }
    }

    fn history_restore_trash(
        &mut self,
        index: usize,
        trash_id: &str,
        destination: &Path,
    ) -> Result<NodeResult, KestrelError> {
        let _ = index;
        let Some(entry) = self.find_trash_entry(trash_id)? else {
            let error = KestrelError::not_found("The Trash item is no longer available.");
            match self.handle_error(destination, None, &error, None)? {
                Recovery::Retry => {
                    // Retry once by re-checking; if still missing mark failed.
                    if self.find_trash_entry(trash_id)?.is_none() {
                        return Ok(NodeResult {
                            status: NodeStatus::Failed,
                            final_dest: None,
                            had_error: true,
                        });
                    }
                    return self.history_restore_trash(index, trash_id, destination);
                }
                _ => {
                    return Ok(NodeResult {
                        status: NodeStatus::Failed,
                        final_dest: None,
                        had_error: true,
                    })
                }
            }
        };
        let data_path = entry.data_path.clone();
        let Some(data_path) = data_path.filter(|path| fs::symlink_metadata(fs_path(path)).is_ok())
        else {
            let error = KestrelError::not_found("The Trash item data is unavailable.");
            self.handle_error(destination, None, &error, None)?;
            return Ok(NodeResult {
                status: NodeStatus::Failed,
                final_dest: None,
                had_error: true,
            });
        };
        let final_dest = if fs::symlink_metadata(fs_path(destination)).is_ok() {
            let Some(action) = self.resolve_conflict(&data_path, destination, false)? else {
                return Ok(NodeResult {
                    status: NodeStatus::Skipped,
                    final_dest: None,
                    had_error: false,
                });
            };
            match action {
                ConflictAction::Skip => {
                    return Ok(NodeResult {
                        status: NodeStatus::Skipped,
                        final_dest: None,
                        had_error: false,
                    })
                }
                ConflictAction::KeepBoth => keep_both_path(destination, entry.kind == "folder"),
                ConflictAction::Replace => {
                    let backup = old_part_path(destination, &self.job_id);
                    match self.retry_io(destination, Some(&backup), None, || {
                        fs::rename(fs_path(destination), fs_path(&backup))
                            .map_err(|error| KestrelError::from_io(&error, Some(destination)))
                    })? {
                        IoOutcome::Done(()) | IoOutcome::ElevatedDone => {}
                        IoOutcome::Skipped => {
                            return Ok(NodeResult {
                                status: NodeStatus::Skipped,
                                final_dest: None,
                                had_error: false,
                            })
                        }
                    }
                    self.engine.temp_added(&self.job_id, &backup);
                    let outcome = self.move_tree(&data_path, destination, 0)?;
                    if outcome.moved && !outcome.had_error {
                        match fs_ops::remove_path_permanent(&backup, &self.control) {
                            Ok(()) => self.engine.temp_removed(&self.job_id, &backup),
                            Err(error) => self.push_warning(format!(
                                "The replaced item was kept as a backup at {} because it could not be removed: {}",
                                backup.display(),
                                error.message
                            )),
                        }
                        if let Err(error) = platform::trash_remove_metadata(&entry) {
                            self.warnings.push(format!(
                                "The item was restored, but its Trash metadata could not be removed: {}",
                                error.message
                            ));
                        }
                        self.outcomes
                            .restored
                            .push((entry.id.clone(), destination.to_path_buf()));
                        return Ok(NodeResult {
                            status: NodeStatus::Done,
                            final_dest: Some(destination.to_path_buf()),
                            had_error: false,
                        });
                    }
                    self.rollback_replaced_backup(destination, &backup);
                    return Ok(NodeResult {
                        status: NodeStatus::Failed,
                        final_dest: None,
                        had_error: true,
                    });
                }
                ConflictAction::Merge => unreachable!(),
            }
        } else {
            destination.to_path_buf()
        };
        let outcome = self.move_tree(&data_path, &final_dest, 0)?;
        if outcome.moved && !outcome.had_error {
            if let Err(error) = platform::trash_remove_metadata(&entry) {
                self.warnings.push(format!(
                    "The item was restored, but its Trash metadata could not be removed: {}",
                    error.message
                ));
            }
            self.outcomes
                .restored
                .push((entry.id.clone(), final_dest.clone()));
            Ok(NodeResult {
                status: NodeStatus::Done,
                final_dest: Some(final_dest),
                had_error: false,
            })
        } else {
            if fs::symlink_metadata(fs_path(&final_dest)).is_ok() {
                let _ = fs_ops::remove_path_permanent(&final_dest, &self.control);
            }
            Ok(NodeResult {
                status: NodeStatus::Failed,
                final_dest: None,
                had_error: true,
            })
        }
    }

    // ---- Elevated retry job ------------------------------------------------

    fn execute_elevated(&mut self, ops: &[(ElevatedOp, PathBuf)]) -> Result<(), KestrelError> {
        // Preflight sizes for progress.
        let mut total_bytes = 0u64;
        let mut updates = Vec::new();
        for (index, (op, _)) in ops.iter().enumerate() {
            let source = Path::new(&op.source);
            let meta = fs::symlink_metadata(fs_path(source)).ok();
            let bytes = meta.as_ref().map(|meta| meta.len()).unwrap_or(0);
            let is_dir = meta
                .as_ref()
                .map(|meta| meta.is_dir() && !is_link_meta(meta))
                .unwrap_or(false);
            total_bytes = total_bytes.saturating_add(bytes);
            updates.push((
                index,
                bytes,
                if is_dir { "folder" } else { "file" }.to_string(),
            ));
        }
        self.engine.update_job(&self.job_id, true, true, |job| {
            for (index, bytes, kind) in &updates {
                if let Some(item) = job.items.get_mut(*index) {
                    item.bytes_total = *bytes;
                    item.kind = kind.clone();
                }
            }
            job.bytes_total = total_bytes;
        });
        for (index, (op, dest_for_selection)) in ops.iter().enumerate() {
            self.control.checkpoint()?;
            self.set_current_item(index)?;
            let Some(runner) = self.elevated_runner.clone() else {
                let error = KestrelError::unsupported(
                    "Administrator helper is not available on this build.",
                );
                self.handle_error(
                    Path::new(&op.source),
                    op.destination.as_deref().map(Path::new),
                    &error,
                    None,
                )?;
                self.finish_item(index, ItemStatus::Failed, None);
                continue;
            };
            let mut auto_retries = 0u32;
            loop {
                let engine = Arc::clone(&self.engine);
                let job_id = self.job_id.clone();
                let source_for_path = op.source.clone();
                let progress = move |done: u64| {
                    engine.set_bytes_done_absolute(&job_id, done);
                    let _ = &source_for_path;
                };
                match runner.run(op, &progress) {
                    Ok(()) => {
                        let source_gone =
                            fs::symlink_metadata(fs_path(Path::new(&op.source))).is_err();
                        let dest_exists = fs::symlink_metadata(fs_path(dest_for_selection)).is_ok();
                        match self.kind {
                            OperationKind::Copy if dest_exists => {
                                self.outcomes
                                    .copied_created
                                    .push(dest_for_selection.clone());
                            }
                            OperationKind::Copy => {}
                            OperationKind::Move => {
                                if source_gone {
                                    self.outcomes.moved.push((
                                        PathBuf::from(&op.source),
                                        dest_for_selection.clone(),
                                    ));
                                } else if dest_exists {
                                    self.outcomes
                                        .copied_created
                                        .push(dest_for_selection.clone());
                                }
                            }
                            _ => {}
                        }
                        self.finish_item(
                            index,
                            ItemStatus::Done,
                            Some(dest_for_selection.as_path()),
                        );
                        break;
                    }
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(error) => {
                        if auto_retry(&self.control, &error, &mut auto_retries)? {
                            continue;
                        }
                        let dest = op.destination.as_deref().map(Path::new);
                        match self.handle_error(Path::new(&op.source), dest, &error, None)? {
                            Recovery::Retry => {
                                auto_retries = 0;
                                continue;
                            }
                            Recovery::Skip | Recovery::ElevatedSuccess => {
                                self.finish_item(index, ItemStatus::Failed, None);
                                break;
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

fn fs_ops_stats(bytes: u64) -> crate::path_safety::TreeStats {
    crate::path_safety::TreeStats {
        bytes,
        files: 1,
        ..Default::default()
    }
}

fn auto_retry(
    control: &TransferControl,
    error: &KestrelError,
    attempts: &mut u32,
) -> Result<bool, KestrelError> {
    if *attempts >= 3 || error.code != ErrorCode::FileInUse {
        return Ok(false);
    }
    let delay = match *attempts {
        0 => 50,
        1 => 150,
        _ => 300,
    };
    *attempts += 1;
    debug!(
        code = error.code.as_str(),
        delay_ms = delay,
        "auto-retrying transient file error"
    );
    let mut waited = 0u64;
    while waited < delay {
        control.checkpoint()?;
        std::thread::sleep(Duration::from_millis(10));
        waited += 10;
    }
    control.checkpoint()?;
    Ok(true)
}

impl EngineInner {
    fn get_job_snapshot(&self, id: &str) -> Option<OperationJob> {
        self.state
            .lock()
            .jobs
            .iter()
            .find(|job| job.id == id)
            .cloned()
    }
}
