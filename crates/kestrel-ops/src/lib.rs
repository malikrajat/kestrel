//! Kestrel file operation engine (Phase 5).
//!
//! Core crate (no Tauri dependency): job queue, copy/move/trash/restore engine,
//! conflict resolution, undo/redo history, path safety, journal hooks and the
//! elevated-helper protocol.

pub mod elevation;
pub mod engine;
pub mod fs_ops;
pub mod model;
pub mod path_safety;
mod worker_pool;

pub use elevation::{
    build_helper_spec, parse_helper_log, run_helper_cli, run_helper_spec, ElevatedHelperSpec,
    ElevatedLogLine, ElevatedOp, ElevationRunner,
};
pub use engine::{
    list_trash_entries, purge_expired_trash, EngineConfig, EventSink, FaultInjector, NoopJournal,
    OperationEngine, OperationJournal,
};
pub use fs_ops::{TransferControl, TransferFlags};
pub use model::{
    ConflictAction, ConflictInfo, ConflictResolution, ErrorAction, ErrorPrompt, ErrorResolution,
    HistoryDescriptor, HistoryState, ItemStatus, JobErrorRecord, JobItem, JobOrigin, JobStatus,
    OperationJob, OperationKind, OperationRecoveryInfo, OperationRequest, OperationSummary,
};
