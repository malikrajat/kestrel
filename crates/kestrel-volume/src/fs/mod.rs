//! Userspace filesystem drivers for raw volumes (Phase 15.02+).
//!
//! All decoding lives here (Tauri-free), behind one [`VolumeFs`] trait so the
//! provider, preview and operations layers do not care which engine is used.
//! Every driver treats on-disk metadata as hostile input: reads are bounded by
//! the partition slice, path traversal is rejected, and errors map to typed
//! user-facing messages instead of panics.

use crate::types::FsKind;
use kestrel_core::{ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};

pub mod ext4;
pub mod hadris;
pub mod helper_proto;
pub mod path;
pub mod remote;

pub use helper_proto::{
    HelperCapabilities, HelperEntry, HelperMetadata, HelperRequest, HelperResponse,
    HelperVolumeInfo, HelperVolumeSelector,
};
pub use remote::{
    default_helper_command, helper_available, HelperCommand, RemoteVolumeFs, DEFAULT_HELPER_TIMEOUT,
};

/// Typed filesystem error mapped to a stable user-facing message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VolumeFsError {
    Corrupt(String),
    Unsupported(String),
    Dirty(String),
    PermissionDenied(String),
    NotFound(String),
    TooLarge(String),
    InvalidName(String),
    NameTooLong(String),
    AlreadyExists(String),
    NotADirectory(String),
    DirectoryNotEmpty(String),
    ReadOnly(String),
    DiskFull(String),
    Busy(String),
    HelperMissing { helper: String, message: String },
    HelperFailed(String),
    Locked { kind: String, message: String },
    WrongPassword(String),
    IdentityMismatch(String),
    Cancelled,
    Io(String),
}

impl VolumeFsError {
    /// Stable machine code matching `kestrel_core::ErrorCode`.
    pub fn code(&self) -> ErrorCode {
        match self {
            Self::NotFound(_) => ErrorCode::NotFound,
            Self::PermissionDenied(_) => ErrorCode::AccessDenied,
            Self::AlreadyExists(_) => ErrorCode::AlreadyExists,
            Self::NotADirectory(_) => ErrorCode::NotADirectory,
            Self::DiskFull(_) => ErrorCode::DiskFull,
            Self::InvalidName(_) => ErrorCode::NameInvalid,
            Self::NameTooLong(_) => ErrorCode::NameTooLong,
            Self::Busy(_) => ErrorCode::FileInUse,
            Self::Cancelled => ErrorCode::Cancelled,
            Self::Unsupported(_)
            | Self::HelperMissing { .. }
            | Self::HelperFailed(_)
            | Self::Locked { .. }
            | Self::WrongPassword(_) => ErrorCode::ProviderUnsupported,
            Self::Corrupt(_)
            | Self::Dirty(_)
            | Self::TooLarge(_)
            | Self::ReadOnly(_)
            | Self::IdentityMismatch(_) => ErrorCode::InvalidInput,
            Self::DirectoryNotEmpty(_) | Self::Io(_) => ErrorCode::Internal,
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Corrupt(message) => {
                if message.is_empty() {
                    "The volume appears to be damaged.".to_string()
                } else {
                    message.clone()
                }
            }
            Self::Unsupported(message)
            | Self::Dirty(message)
            | Self::PermissionDenied(message)
            | Self::NotFound(message)
            | Self::TooLarge(message)
            | Self::InvalidName(message)
            | Self::NameTooLong(message)
            | Self::AlreadyExists(message)
            | Self::NotADirectory(message)
            | Self::DirectoryNotEmpty(message)
            | Self::ReadOnly(message)
            | Self::DiskFull(message)
            | Self::Busy(message)
            | Self::HelperFailed(message)
            | Self::WrongPassword(message)
            | Self::IdentityMismatch(message)
            | Self::Io(message) => message.clone(),
            Self::HelperMissing { message, .. } => message.clone(),
            Self::Locked { message, .. } => message.clone(),
            Self::Cancelled => "The operation was cancelled.".to_string(),
        }
    }

    pub fn detail(&self) -> Option<String> {
        match self {
            Self::HelperMissing { helper, .. } => Some(format!("helper:{helper}")),
            Self::WrongPassword(_) => Some("wrong-password".to_string()),
            Self::Locked { kind, .. } => Some(format!("locked:{kind}")),
            _ => None,
        }
    }

    pub fn to_kestrel(&self) -> KestrelError {
        let code = self.code();
        let error = match self {
            Self::Cancelled => KestrelError::cancelled(),
            _ => KestrelError::new(code, self.message()),
        };
        match self.detail() {
            Some(detail) => error.with_detail(detail),
            None => error,
        }
    }
}

impl std::fmt::Display for VolumeFsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.detail() {
            Some(detail) => write!(f, "{} ({detail})", self.message()),
            None => f.write_str(&self.message()),
        }
    }
}

impl std::error::Error for VolumeFsError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VolumeItemKind {
    File,
    Folder,
    Symlink,
}

impl VolumeItemKind {
    pub fn is_folder(self) -> bool {
        matches!(self, Self::Folder)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Folder => "folder",
            Self::Symlink => "symlink",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeInfo {
    pub kind: FsKind,
    pub label: Option<String>,
    pub uuid: Option<String>,
    pub capacity: u64,
    pub free_bytes: Option<u64>,
    pub dirty: bool,
    pub journaled: bool,
    pub block_size: u32,
    pub read_only_reason: Option<String>,
}

impl VolumeInfo {
    pub fn new(kind: FsKind, capacity: u64) -> Self {
        Self {
            kind,
            label: None,
            uuid: None,
            capacity,
            free_bytes: None,
            dirty: false,
            journaled: false,
            block_size: 512,
            read_only_reason: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsCapabilities {
    pub read: bool,
    pub write: bool,
    pub create: bool,
    pub rename: bool,
    pub delete: bool,
    pub case_insensitive: bool,
    pub max_name_utf16: usize,
    pub max_file_size: Option<u64>,
    pub helper_required: bool,
}

impl FsCapabilities {
    pub fn read_only(case_insensitive: bool, max_name_utf16: usize) -> Self {
        Self {
            read: true,
            write: false,
            create: false,
            rename: false,
            delete: false,
            case_insensitive,
            max_name_utf16,
            max_file_size: None,
            helper_required: false,
        }
    }

    pub fn writable(
        case_insensitive: bool,
        max_name_utf16: usize,
        max_file_size: Option<u64>,
    ) -> Self {
        Self {
            read: true,
            write: true,
            create: true,
            rename: true,
            delete: true,
            case_insensitive,
            max_name_utf16,
            max_file_size,
            helper_required: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeEntry {
    /// Single path component as stored on disk.
    pub name: String,
    /// Normalized inner path from the volume root (`/`-separated, no leading slash).
    pub path: String,
    pub kind: VolumeItemKind,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub created_ms: Option<i64>,
    pub hidden: bool,
    pub read_only: bool,
    pub is_symlink: bool,
    pub link_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeMetadata {
    pub kind: VolumeItemKind,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub created_ms: Option<i64>,
    pub hidden: bool,
    pub read_only: bool,
    pub is_symlink: bool,
}

/// Streaming random-access reader for one file inside a volume. Reads are
/// bounded and never panic on short/hostile metadata.
pub trait VolumeReadAt {
    fn len(&self) -> u64;
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<usize, VolumeFsError>;

    fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Reads `len` bytes at `offset`, filling `buf`; returns bytes read.
    fn read_exact_at(&self, offset: u64, buf: &mut [u8]) -> Result<usize, VolumeFsError> {
        let mut done = 0usize;
        while done < buf.len() {
            let read = self.read_at(offset.saturating_add(done as u64), &mut buf[done..])?;
            if read == 0 {
                break;
            }
            done += read;
        }
        Ok(done)
    }
}

/// Fill callback used by [`VolumeFs::write_file`]: write up to
/// `buf.len()` bytes starting at `offset`. Returns bytes filled.
pub type VolumeChunkSource<'a> = &'a mut dyn FnMut(u64, &mut [u8]) -> Result<usize, VolumeFsError>;

/// Progress callback used by [`VolumeFs::write_file`]: receives cumulative
/// bytes written; returning `false` cancels the write.
pub type VolumeProgress<'a> = &'a mut dyn FnMut(u64) -> bool;

pub trait VolumeFs: Send + Sync {
    fn kind(&self) -> FsKind;
    fn info(&self) -> VolumeInfo;
    fn capabilities(&self) -> FsCapabilities;
    fn read_dir(&self, path: &str) -> Result<Vec<VolumeEntry>, VolumeFsError>;
    fn stat(&self, path: &str) -> Result<VolumeMetadata, VolumeFsError>;
    fn open_read(&self, path: &str) -> Result<Box<dyn VolumeReadAt>, VolumeFsError>;

    fn mkdir(&self, _path: &str) -> Result<(), VolumeFsError> {
        Err(read_only_error())
    }

    fn create_file(&self, _path: &str) -> Result<(), VolumeFsError> {
        Err(read_only_error())
    }

    fn write_file(
        &self,
        _path: &str,
        _source: VolumeChunkSource<'_>,
        _total_size: u64,
        _progress: VolumeProgress<'_>,
    ) -> Result<(), VolumeFsError> {
        Err(read_only_error())
    }

    fn rename(&self, _from: &str, _to: &str) -> Result<(), VolumeFsError> {
        Err(read_only_error())
    }

    fn remove_file(&self, _path: &str) -> Result<(), VolumeFsError> {
        Err(read_only_error())
    }

    fn remove_dir(&self, _path: &str) -> Result<(), VolumeFsError> {
        Err(read_only_error())
    }

    fn flush(&self) -> Result<(), VolumeFsError> {
        Ok(())
    }
}

fn read_only_error() -> VolumeFsError {
    VolumeFsError::ReadOnly("This volume is opened read-only. Enable editing first.".to_string())
}

/// Converts a filesystem path (`""` or `"a/b"`) to an absolute inner path
/// (`/` or `/a/b`) as expected by `ext4-view` / `hfsplus`.
pub fn absolute_inner_path(path: &str) -> String {
    if path.is_empty() {
        "/".to_string()
    } else if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    }
}
