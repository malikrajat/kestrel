//! Serializable domain model for the file operation engine (plan item 5.01).
//!
//! All types cross the IPC boundary as camelCase JSON and are kept in lockstep
//! with `apps/desktop/src/lib/ipc/types.ts`.

use kestrel_core::{KestrelError, TrashEntry};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub type JobId = String;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OperationKind {
    Copy,
    Move,
    Trash,
    /// Permanently delete local filesystem paths (Shift+Delete).
    Delete,
    /// Restore Trash/Recycle Bin entries (sources are TrashEntry ids).
    Restore,
    /// Permanently delete Trash/Recycle Bin entries (sources are TrashEntry ids).
    DeleteFromTrash,
    EmptyTrash,
    /// Create a folder or empty/template file (Phase 6, item 6.01).
    Create,
    /// Rename a single item in place (Phase 6, item 6.03).
    Rename,
    /// Duplicate items with Finder-style "name - Copy" naming (item 6.05).
    Duplicate,
    /// Create a new folder and move the selected items into it as one
    /// undoable operation (Phase 6, item 6.02).
    NewFolderWithItems,
    /// Extract archive entries into a destination folder (Phase 11, item 11.03).
    Extract,
    /// Compress local files/folders into an archive (Phase 11, item 11.04).
    Compress,
}

impl OperationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Copy => "copy",
            Self::Move => "move",
            Self::Trash => "trash",
            Self::Delete => "delete",
            Self::Restore => "restore",
            Self::DeleteFromTrash => "deleteFromTrash",
            Self::EmptyTrash => "emptyTrash",
            Self::Create => "create",
            Self::Rename => "rename",
            Self::Duplicate => "duplicate",
            Self::NewFolderWithItems => "newFolderWithItems",
            Self::Extract => "extract",
            Self::Compress => "compress",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "copy" => Some(Self::Copy),
            "move" => Some(Self::Move),
            "trash" => Some(Self::Trash),
            "delete" => Some(Self::Delete),
            "restore" => Some(Self::Restore),
            "deleteFromTrash" => Some(Self::DeleteFromTrash),
            "emptyTrash" => Some(Self::EmptyTrash),
            "create" => Some(Self::Create),
            "rename" => Some(Self::Rename),
            "duplicate" => Some(Self::Duplicate),
            "newFolderWithItems" => Some(Self::NewFolderWithItems),
            "extract" => Some(Self::Extract),
            "compress" => Some(Self::Compress),
            _ => None,
        }
    }

    pub fn is_undoable(self) -> bool {
        matches!(
            self,
            Self::Copy
                | Self::Move
                | Self::Trash
                | Self::Restore
                | Self::Create
                | Self::Rename
                | Self::Duplicate
                | Self::NewFolderWithItems
        )
    }
}

/// Request accepted by `start_operation`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationRequest {
    pub kind: OperationKind,
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub destination: Option<String>,
    /// Optional per-request overrides of the global operation settings.
    #[serde(default)]
    pub preserve_timestamps: Option<bool>,
    #[serde(default)]
    pub verify_copy: Option<bool>,
    /// Phase 6: new name for Create/Rename, or base folder name for
    /// NewFolderWithItems.
    #[serde(default)]
    pub name: Option<String>,
    /// Phase 6 Create template: `folder`, `textDocument`, or an absolute path
    /// to an OS-provided template file to copy.
    #[serde(default)]
    pub template: Option<String>,
    /// Phase 11: extract source archive path chain (`ArchivePath::to_path`).
    #[serde(default)]
    pub archive: Option<String>,
    /// Phase 11: selected archive entry paths (root-relative; empty = all/current).
    #[serde(default)]
    pub entries: Vec<String>,
    /// Phase 11 compress: `zip` | `7z` | `tar.gz` | `tar`.
    #[serde(default)]
    pub format: Option<String>,
    /// Phase 11 compress: `store` | `fast` | `normal` | `maximum`.
    #[serde(default)]
    pub level: Option<String>,
    /// Phase 11: optional archive password. Never persisted or logged.
    #[serde(default)]
    pub password: Option<String>,
    /// Phase 11 extract: allow internal symlinks (default false = safe skip).
    #[serde(default)]
    pub allow_symlinks: Option<bool>,
    /// Phase 15: volume folder location path (`<stable-id>/<partition>/<inner>`)
    /// for copy-out, copy-in/move-in, create, rename and delete operations.
    /// For copy-out `entries` are relative names inside this folder; for
    /// copy-in/move-in `sources` are local paths and `volume` is the target folder.
    #[serde(default)]
    pub volume: Option<String>,
}

impl Default for OperationRequest {
    fn default() -> Self {
        Self {
            kind: OperationKind::Copy,
            sources: Vec::new(),
            destination: None,
            preserve_timestamps: None,
            verify_copy: None,
            name: None,
            template: None,
            archive: None,
            entries: Vec::new(),
            format: None,
            level: None,
            password: None,
            allow_symlinks: None,
            volume: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JobStatus {
    Queued,
    Running,
    Paused,
    WaitingConflict,
    WaitingError,
    Completed,
    CompletedWithErrors,
    Cancelled,
    Failed,
}

impl JobStatus {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::CompletedWithErrors | Self::Cancelled | Self::Failed
        )
    }

    pub fn is_active(self) -> bool {
        !self.is_terminal()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JobOrigin {
    User,
    Undo,
    Redo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ItemStatus {
    Pending,
    Active,
    Done,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobErrorRecord {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub retryable: bool,
}

impl JobErrorRecord {
    pub fn from_error(error: &KestrelError, path: &Path, destination: Option<&Path>) -> Self {
        Self {
            path: path.to_string_lossy().to_string(),
            destination: destination.map(|p| p.to_string_lossy().to_string()),
            code: error.code.as_str().to_string(),
            message: error.message.clone(),
            detail: error.detail.clone(),
            retryable: error.retryable,
        }
    }

    pub fn from_trash_error(error: &KestrelError, entry: &TrashEntry) -> Self {
        Self {
            path: if entry.original_path.is_empty() {
                entry.name.clone()
            } else {
                entry.original_path.clone()
            },
            destination: None,
            code: error.code.as_str().to_string(),
            message: error.message.clone(),
            detail: error.detail.clone(),
            retryable: error.retryable,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobItem {
    pub id: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    pub name: String,
    /// `file` or `folder`.
    pub kind: String,
    pub status: ItemStatus,
    pub bytes_total: u64,
    pub bytes_done: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JobErrorRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictInfo {
    pub id: String,
    pub source_path: String,
    pub destination_path: String,
    pub source_kind: String,
    pub destination_kind: String,
    pub source_size: u64,
    pub destination_size: u64,
    pub source_modified_ms: Option<i64>,
    pub destination_modified_ms: Option<i64>,
    /// True for folder-vs-folder conflicts where "Merge" is offered.
    pub can_merge: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictAction {
    Replace,
    Skip,
    KeepBoth,
    Merge,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictResolution {
    pub conflict_id: String,
    pub action: ConflictAction,
    #[serde(default)]
    pub apply_to_all: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorPrompt {
    pub id: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    pub error: JobErrorRecord,
    /// True when the error is ACCESS_DENIED and an elevation runner is available.
    #[serde(default)]
    pub can_elevate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorAction {
    Retry,
    Skip,
    SkipAll,
    Cancel,
    RetryElevated,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorResolution {
    pub error_id: String,
    pub action: ErrorAction,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationSummary {
    pub completed: u64,
    pub skipped: u64,
    pub failed: u64,
    pub cancelled: bool,
    pub errors: Vec<JobErrorRecord>,
}

/// Progress/state snapshot of a job; emitted as `operation-updated` events.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationJob {
    pub id: String,
    pub kind: OperationKind,
    pub origin: JobOrigin,
    pub status: JobStatus,
    pub sources: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    pub items: Vec<JobItem>,
    pub total_items: u64,
    pub completed_items: u64,
    pub skipped_items: u64,
    pub failed_items: u64,
    pub bytes_total: u64,
    pub bytes_done: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_path: Option<String>,
    pub bytes_per_sec: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_conflict: Option<ConflictInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_error: Option<ErrorPrompt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<OperationSummary>,
    #[serde(default)]
    pub created_paths: Vec<String>,
    pub undoable: bool,
    pub can_retry_failed: bool,
    #[serde(default)]
    pub cancel_requested: bool,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default)]
    pub elevated: bool,
}

impl OperationJob {
    pub fn percent(&self) -> u64 {
        if self.bytes_total == 0 {
            if self.total_items == 0 {
                0
            } else {
                (self.completed_items + self.skipped_items + self.failed_items)
                    .saturating_mul(100)
                    .checked_div(self.total_items)
                    .unwrap_or(0)
                    .min(100)
            }
        } else {
            self.bytes_done
                .min(self.bytes_total)
                .saturating_mul(100)
                .checked_div(self.bytes_total)
                .unwrap_or(0)
                .min(100)
        }
    }
}

/// Structured description of an undo/redo entry (localized by the frontend).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryDescriptor {
    pub kind: OperationKind,
    pub item_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryState {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo: Option<HistoryDescriptor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub redo: Option<HistoryDescriptor>,
}

/// Persisted recovery summary returned after an unclean shutdown.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationRecoveryInfo {
    pub incomplete_jobs: Vec<OperationJob>,
    pub cleaned_temp_files: Vec<String>,
    pub message: String,
}

/// Progress update emitted by the elevated helper.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElevatedProgress {
    pub bytes_done: u64,
    #[serde(default)]
    pub bytes_total: u64,
}

fn modified_ms(meta: &std::fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

pub fn metadata_modified_ms(meta: &std::fs::Metadata) -> Option<i64> {
    modified_ms(meta)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operation_kind_round_trips() {
        for kind in [
            OperationKind::Copy,
            OperationKind::Move,
            OperationKind::Trash,
            OperationKind::Delete,
            OperationKind::Restore,
            OperationKind::DeleteFromTrash,
            OperationKind::EmptyTrash,
            OperationKind::Create,
            OperationKind::Rename,
            OperationKind::Duplicate,
            OperationKind::NewFolderWithItems,
            OperationKind::Extract,
            OperationKind::Compress,
        ] {
            assert_eq!(OperationKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(OperationKind::parse("unknown"), None);
    }

    #[test]
    fn snapshot_serializes_in_camel_case_and_computes_progress() {
        let job = OperationJob {
            id: "job-1".into(),
            kind: OperationKind::Copy,
            origin: JobOrigin::User,
            status: JobStatus::Running,
            sources: vec!["C:\\a.txt".into()],
            destination: Some("C:\\dest".into()),
            created_at: 1,
            started_at: Some(2),
            finished_at: None,
            items: vec![],
            total_items: 1,
            completed_items: 0,
            skipped_items: 0,
            failed_items: 0,
            bytes_total: 200,
            bytes_done: 50,
            current_path: None,
            bytes_per_sec: 10,
            eta_ms: Some(15_000),
            pending_conflict: None,
            pending_error: None,
            summary: None,
            created_paths: vec![],
            undoable: true,
            can_retry_failed: false,
            cancel_requested: false,
            warnings: vec![],
            elevated: false,
        };
        assert_eq!(job.percent(), 25);
        let json = serde_json::to_value(&job).unwrap();
        assert_eq!(json["bytesDone"], 50);
        assert_eq!(json["origin"], "user");
        assert_eq!(json["status"], "running");
    }

    #[test]
    fn terabyte_and_larger_transfers_keep_exact_u64_progress() {
        const ONE_TIB: u64 = 1024 * 1024 * 1024 * 1024;
        let mut job = OperationJob {
            id: "job-tb".into(),
            kind: OperationKind::Copy,
            origin: JobOrigin::User,
            status: JobStatus::Running,
            sources: vec!["D:\\huge.iso".into()],
            destination: Some("E:\\backup".into()),
            created_at: 1,
            started_at: Some(2),
            finished_at: None,
            items: vec![],
            total_items: 1,
            completed_items: 1,
            skipped_items: 0,
            failed_items: 0,
            bytes_total: ONE_TIB,
            bytes_done: ONE_TIB / 2,
            current_path: None,
            bytes_per_sec: 250 * 1024 * 1024,
            eta_ms: Some(2_000),
            pending_conflict: None,
            pending_error: None,
            summary: None,
            created_paths: vec![],
            undoable: false,
            can_retry_failed: false,
            cancel_requested: false,
            warnings: vec![],
            elevated: false,
        };
        assert_eq!(job.percent(), 50);
        job.bytes_done = ONE_TIB - 1;
        assert_eq!(job.percent(), 99);
        job.bytes_done = ONE_TIB;
        assert_eq!(job.percent(), 100);
        // Over-reported progress is clamped, never overflows or wraps.
        job.bytes_done = u64::MAX;
        assert_eq!(job.percent(), 100);
        // Values survive JSON round-trips exactly for a 1 TiB file (and >4 GiB,
        // the classic 32-bit boundary).
        job.bytes_done = 5 * 1024 * 1024 * 1024;
        job.bytes_total = ONE_TIB;
        let encoded = serde_json::to_string(&job).unwrap();
        let decoded: OperationJob = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.bytes_total, ONE_TIB);
        assert_eq!(decoded.bytes_done, 5 * 1024 * 1024 * 1024);
        assert_eq!(decoded.bytes_per_sec, 250 * 1024 * 1024);
    }
}
