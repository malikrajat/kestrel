//! Typed error envelope shared by every backend command (plan Section 4.9).

use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::Path;

/// Stable machine-readable error codes. Strings never change; new variants may
/// be added in later phases.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    NotFound,
    AccessDenied,
    AlreadyExists,
    NotADirectory,
    FileInUse,
    DiskFull,
    NameInvalid,
    NameTooLong,
    NetworkUnavailable,
    ProviderUnsupported,
    Cancelled,
    InvalidInput,
    ArchiveCorrupt,
    ArchiveEncrypted,
    ArchiveUnsafe,
    LinkBroken,
    LinkLoop,
    ProtocolMismatch,
    PairingFailed,
    Internal,
}

impl ErrorCode {
    /// Stable string representation used in IPC payloads and logs.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotFound => "NOT_FOUND",
            Self::AccessDenied => "ACCESS_DENIED",
            Self::AlreadyExists => "ALREADY_EXISTS",
            Self::NotADirectory => "NOT_A_DIRECTORY",
            Self::FileInUse => "FILE_IN_USE",
            Self::DiskFull => "DISK_FULL",
            Self::NameInvalid => "NAME_INVALID",
            Self::NameTooLong => "NAME_TOO_LONG",
            Self::NetworkUnavailable => "NETWORK_UNAVAILABLE",
            Self::ProviderUnsupported => "PROVIDER_UNSUPPORTED",
            Self::Cancelled => "CANCELLED",
            Self::InvalidInput => "INVALID_INPUT",
            Self::ArchiveCorrupt => "ARCHIVE_CORRUPT",
            Self::ArchiveEncrypted => "ARCHIVE_ENCRYPTED",
            Self::ArchiveUnsafe => "ARCHIVE_UNSAFE",
            Self::LinkBroken => "LINK_BROKEN",
            Self::LinkLoop => "LINK_LOOP",
            Self::ProtocolMismatch => "PROTOCOL_MISMATCH",
            Self::PairingFailed => "PAIRING_FAILED",
            Self::Internal => "INTERNAL",
        }
    }

    /// Default retryability for a code when no more specific hint is known.
    pub fn default_retryable(self) -> bool {
        matches!(
            self,
            Self::FileInUse | Self::NetworkUnavailable | Self::DiskFull
        )
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Serializable error envelope returned by every Tauri command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorEnvelope {
    /// Stable machine string, e.g. `NOT_FOUND`.
    pub code: String,
    /// Human-readable message suitable for display.
    pub message: String,
    /// Technical detail that is safe to show in a copyable details panel.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Whether retrying the same operation may succeed.
    pub retryable: bool,
    /// Optional serialized location associated with the failure.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
}

/// The backend error type. On the IPC boundary it is serialized directly as an
/// [`ErrorEnvelope`] (all fields are present, serialization is identical).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KestrelError {
    pub code: ErrorCode,
    pub message: String,
    pub detail: Option<String>,
    pub retryable: bool,
    pub location: Option<String>,
}

impl KestrelError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            detail: None,
            retryable: code.default_retryable(),
            location: None,
        }
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    pub fn with_location(mut self, location: impl Into<String>) -> Self {
        self.location = Some(location.into());
        self
    }

    pub fn retryable(mut self, retryable: bool) -> Self {
        self.retryable = retryable;
        self
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotFound, message).retryable(false)
    }

    pub fn access_denied(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::AccessDenied, message).retryable(false)
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ProviderUnsupported, message).retryable(false)
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidInput, message).retryable(false)
    }

    pub fn cancelled() -> Self {
        Self::new(ErrorCode::Cancelled, "The operation was cancelled.").retryable(false)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Internal, message).retryable(false)
    }

    /// Converts an OS I/O error into the typed envelope, attaching the path or
    /// location when available.
    pub fn from_io(error: &std::io::Error, location: Option<&Path>) -> Self {
        use std::io::ErrorKind;
        let code = match error.kind() {
            ErrorKind::NotFound => ErrorCode::NotFound,
            ErrorKind::PermissionDenied => ErrorCode::AccessDenied,
            ErrorKind::AlreadyExists => ErrorCode::AlreadyExists,
            ErrorKind::InvalidInput | ErrorKind::InvalidData => ErrorCode::InvalidInput,
            ErrorKind::StorageFull => ErrorCode::DiskFull,
            ErrorKind::TimedOut
            | ErrorKind::ConnectionRefused
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::NotConnected
            | ErrorKind::HostUnreachable
            | ErrorKind::NetworkUnreachable
            | ErrorKind::NetworkDown => ErrorCode::NetworkUnavailable,
            _ => map_raw_os_error(error.raw_os_error()),
        };
        let mut out = Self::new(code, friendly_io_message(code));
        out.detail = Some(error.to_string());
        if let Some(path) = location {
            out.location = Some(path.display().to_string());
        }
        out
    }

    /// Converts to the wire envelope.
    pub fn to_envelope(&self) -> ErrorEnvelope {
        ErrorEnvelope {
            code: self.code.as_str().to_string(),
            message: self.message.clone(),
            detail: self.detail.clone(),
            retryable: self.retryable,
            location: self.location.clone(),
        }
    }
}

#[cfg(windows)]
fn map_raw_os_error(raw: Option<i32>) -> ErrorCode {
    // Windows raw error codes (e.g. sharing violation 32, disk full 112,
    // network path/logon failures 53/67/86/1326, unreachable 1231/1232).
    match raw {
        Some(32) | Some(33) => ErrorCode::FileInUse,
        Some(39) | Some(112) => ErrorCode::DiskFull,
        Some(3) | Some(2) | Some(67) => ErrorCode::NotFound,
        Some(5) | Some(86) | Some(1208) | Some(1219) | Some(1326) => ErrorCode::AccessDenied,
        Some(51) | Some(53) | Some(59) | Some(64) | Some(1203) | Some(1231) | Some(1232) => {
            ErrorCode::NetworkUnavailable
        }
        Some(80) | Some(183) => ErrorCode::AlreadyExists,
        Some(123) | Some(206) => ErrorCode::NameInvalid,
        Some(267) => ErrorCode::NotADirectory,
        Some(145) => ErrorCode::NameTooLong,
        _ => ErrorCode::Internal,
    }
}

#[cfg(unix)]
fn map_raw_os_error(raw: Option<i32>) -> ErrorCode {
    // POSIX errno values (Linux/macOS): busy/text-busy, disk quota/full,
    // permission/read-only, missing, exists, not-a-dir, too-long name, loops
    // and unreachable network.
    match raw {
        Some(16) | Some(26) => ErrorCode::FileInUse, // EBUSY, ETXTBSY
        Some(28) | Some(122) => ErrorCode::DiskFull, // ENOSPC, EDQUOT
        Some(1) | Some(13) | Some(30) => ErrorCode::AccessDenied, // EPERM, EACCES, EROFS
        Some(2) | Some(6) => ErrorCode::NotFound,    // ENOENT, ENXIO
        Some(17) => ErrorCode::AlreadyExists,        // EEXIST
        Some(20) => ErrorCode::NotADirectory,        // ENOTDIR
        Some(21) => ErrorCode::InvalidInput,         // EISDIR
        Some(18) => ErrorCode::InvalidInput,         // EXDEV (cross-device)
        Some(36) => ErrorCode::NameTooLong,          // ENAMETOOLONG
        Some(40) => ErrorCode::LinkLoop,             // ELOOP
        Some(101) | Some(113) => ErrorCode::NetworkUnavailable, // ENETUNREACH, EHOSTUNREACH
        _ => ErrorCode::Internal,
    }
}

#[cfg(not(any(windows, unix)))]
fn map_raw_os_error(_raw: Option<i32>) -> ErrorCode {
    ErrorCode::Internal
}

fn friendly_io_message(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::NotFound => "The item or folder could not be found.",
        ErrorCode::AccessDenied => "You do not have permission to access this item.",
        ErrorCode::AlreadyExists => "An item with that name already exists.",
        ErrorCode::NotADirectory => "The location is not a folder.",
        ErrorCode::FileInUse => "The file is open in another program.",
        ErrorCode::DiskFull => "There is not enough space on the destination drive.",
        ErrorCode::NameInvalid => "The name is not valid.",
        ErrorCode::NameTooLong => "The name or path is too long.",
        ErrorCode::NetworkUnavailable => "The network location is unavailable.",
        ErrorCode::ProviderUnsupported => "This action is not supported for this location.",
        ErrorCode::Cancelled => "The operation was cancelled.",
        ErrorCode::InvalidInput => "The input is not valid.",
        ErrorCode::ArchiveCorrupt => "The archive appears to be damaged.",
        ErrorCode::ArchiveEncrypted => "This archive is password-protected.",
        ErrorCode::ArchiveUnsafe => "The archive contains unsafe paths or sizes.",
        ErrorCode::LinkBroken => "The shortcut target no longer exists.",
        ErrorCode::LinkLoop => "The shortcut points to itself.",
        ErrorCode::ProtocolMismatch => {
            "The other device uses an incompatible Nearby Transfer version."
        }
        ErrorCode::PairingFailed => "Nearby Transfer pairing failed.",
        ErrorCode::Internal => "An unexpected error occurred.",
    }
}

impl fmt::Display for KestrelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)?;
        if let Some(detail) = &self.detail {
            write!(f, " ({detail})")?;
        }
        Ok(())
    }
}

impl std::error::Error for KestrelError {}

impl Serialize for KestrelError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_envelope().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for KestrelError {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let env = ErrorEnvelope::deserialize(deserializer)?;
        let code = match env.code.as_str() {
            "NOT_FOUND" => ErrorCode::NotFound,
            "ACCESS_DENIED" => ErrorCode::AccessDenied,
            "ALREADY_EXISTS" => ErrorCode::AlreadyExists,
            "NOT_A_DIRECTORY" => ErrorCode::NotADirectory,
            "FILE_IN_USE" => ErrorCode::FileInUse,
            "DISK_FULL" => ErrorCode::DiskFull,
            "NAME_INVALID" => ErrorCode::NameInvalid,
            "NAME_TOO_LONG" => ErrorCode::NameTooLong,
            "NETWORK_UNAVAILABLE" => ErrorCode::NetworkUnavailable,
            "PROVIDER_UNSUPPORTED" => ErrorCode::ProviderUnsupported,
            "CANCELLED" => ErrorCode::Cancelled,
            "INVALID_INPUT" => ErrorCode::InvalidInput,
            "ARCHIVE_CORRUPT" => ErrorCode::ArchiveCorrupt,
            "ARCHIVE_ENCRYPTED" => ErrorCode::ArchiveEncrypted,
            "ARCHIVE_UNSAFE" => ErrorCode::ArchiveUnsafe,
            "LINK_BROKEN" => ErrorCode::LinkBroken,
            "LINK_LOOP" => ErrorCode::LinkLoop,
            "PROTOCOL_MISMATCH" => ErrorCode::ProtocolMismatch,
            "PAIRING_FAILED" => ErrorCode::PairingFailed,
            _ => ErrorCode::Internal,
        };
        Ok(Self {
            code,
            message: env.message,
            detail: env.detail,
            retryable: env.retryable,
            location: env.location,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_plan_envelope() {
        let err = KestrelError::not_found("Missing folder")
            .with_detail("os error 2")
            .with_location("kestrel://local/C%3A%5CMissing");
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["code"], "NOT_FOUND");
        assert_eq!(value["message"], "Missing folder");
        assert_eq!(value["detail"], "os error 2");
        assert_eq!(value["retryable"], false);
        assert_eq!(value["location"], "kestrel://local/C%3A%5CMissing");
    }

    #[test]
    fn round_trips_through_envelope() {
        let err = KestrelError::new(ErrorCode::FileInUse, "Busy").with_detail("sharing violation");
        let json = serde_json::to_string(&err).unwrap();
        let back: KestrelError = serde_json::from_str(&json).unwrap();
        assert_eq!(err, back);
        assert!(back.retryable);
    }

    #[test]
    fn maps_io_error_kinds() {
        let io = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied");
        let mapped = KestrelError::from_io(&io, Some(Path::new("C:/secret")));
        assert_eq!(mapped.code, ErrorCode::AccessDenied);
        assert_eq!(mapped.location.as_deref(), Some("C:/secret"));
        assert!(!mapped.retryable);
    }

    #[test]
    fn maps_fault_injection_io_errors_and_raw_os_codes() {
        use std::io::{Error, ErrorKind};

        let disk = KestrelError::from_io(
            &Error::new(ErrorKind::StorageFull, "no space left"),
            Some(Path::new("/dest")),
        );
        assert_eq!(disk.code, ErrorCode::DiskFull);
        assert!(disk.retryable);

        let network = KestrelError::from_io(
            &Error::new(ErrorKind::ConnectionReset, "connection reset"),
            Some(Path::new("/net/share")),
        );
        assert_eq!(network.code, ErrorCode::NetworkUnavailable);
        assert!(network.retryable);

        let cancelled = KestrelError::cancelled();
        assert_eq!(cancelled.code, ErrorCode::Cancelled);
        assert!(!cancelled.retryable);

        #[cfg(windows)]
        {
            // Windows raw OS code mapping (disk full, sharing violation, logon failure).
            let raw_disk = KestrelError::from_io(&Error::from_raw_os_error(112), None);
            assert_eq!(raw_disk.code, ErrorCode::DiskFull);
            let raw_busy = KestrelError::from_io(&Error::from_raw_os_error(32), None);
            assert_eq!(raw_busy.code, ErrorCode::FileInUse);
            assert!(raw_busy.retryable);
            let raw_denied = KestrelError::from_io(&Error::from_raw_os_error(1326), None);
            assert_eq!(raw_denied.code, ErrorCode::AccessDenied);
            let raw_net = KestrelError::from_io(&Error::from_raw_os_error(64), None);
            assert_eq!(raw_net.code, ErrorCode::NetworkUnavailable);
            let raw_not_dir = KestrelError::from_io(&Error::from_raw_os_error(267), None);
            assert_eq!(raw_not_dir.code, ErrorCode::NotADirectory);
        }
        #[cfg(unix)]
        {
            // Linux/macOS errno mapping (disk full, quota, busy, read-only, name too long).
            let raw_disk = KestrelError::from_io(&Error::from_raw_os_error(28), None);
            assert_eq!(raw_disk.code, ErrorCode::DiskFull);
            let raw_quota = KestrelError::from_io(&Error::from_raw_os_error(122), None);
            assert_eq!(raw_quota.code, ErrorCode::DiskFull);
            let raw_busy = KestrelError::from_io(&Error::from_raw_os_error(16), None);
            assert_eq!(raw_busy.code, ErrorCode::FileInUse);
            assert!(raw_busy.retryable);
            let raw_txt_busy = KestrelError::from_io(&Error::from_raw_os_error(26), None);
            assert_eq!(raw_txt_busy.code, ErrorCode::FileInUse);
            let raw_ro = KestrelError::from_io(&Error::from_raw_os_error(30), None);
            assert_eq!(raw_ro.code, ErrorCode::AccessDenied);
            let raw_long = KestrelError::from_io(&Error::from_raw_os_error(36), None);
            assert_eq!(raw_long.code, ErrorCode::NameTooLong);
        }
    }
}
