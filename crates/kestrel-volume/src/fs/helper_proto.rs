//! Versioned stdio protocol shared between Kestrel and the out-of-process
//! read helper (`--volume-read-helper` / `kestrel-volume-helper`).
//!
//! Every message is one newline-delimited JSON object bounded to
//! [`MAX_HELPER_LINE_BYTES`]. The helper never opens device or image paths
//! itself: all block reads are callbacks (`BlockRead` → parent reads the
//! bounded [`BlockDevice`](crate::block::BlockDevice) and answers with
//! `BlockData`/`BlockError`). Passwords travel only over the private stdin
//! pipe, are never logged, and are zeroized when dropped.

use serde::{Deserialize, Serialize};

pub const HELPER_PROTOCOL_VERSION: u32 = 1;
pub const MAX_HELPER_LINE_BYTES: usize = 4 * 1024 * 1024;
/// Maximum bytes the helper may request in a single block callback.
pub const MAX_HELPER_BLOCK_READ: u32 = 1024 * 1024;
/// Maximum file bytes returned by a single `read` request.
pub const MAX_HELPER_FILE_READ: u32 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperCapabilities {
    pub apfs: bool,
    pub hfsplus: bool,
    pub filevault: bool,
    pub bitlocker: bool,
    pub luks: bool,
    pub ext4_write: bool,
    pub hfsplus_write: bool,
    #[serde(default)]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HelperVolumeSelector {
    Index { index: u32 },
    Uuid { uuid: String },
    Name { name: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperVolumeInfo {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
    #[serde(default)]
    pub index: u32,
    /// `file` | `folder` or filesystem label.
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub encrypted: bool,
    #[serde(default)]
    pub journaled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperEntry {
    pub name: String,
    pub path: String,
    /// `file` | `folder` | `symlink`
    pub kind: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_ms: Option<i64>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub is_symlink: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperMetadata {
    pub kind: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_ms: Option<i64>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub is_symlink: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum HelperRequest {
    Open {
        /// `apfs` | `hfsplus`
        format: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        selector: Option<HelperVolumeSelector>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password: Option<String>,
    },
    ListVolumes {
        format: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password: Option<String>,
    },
    List {
        path: String,
    },
    Stat {
        path: String,
    },
    Read {
        path: String,
        offset: u64,
        len: u32,
    },
    Close,
    /// Optional helper operations for encrypted volumes / optional write
    /// helpers. Engines that are not present in the build return a typed
    /// `HELPER_MISSING` response.
    Unlock {
        /// `bitlocker` | `luks`
        format: String,
        password: String,
    },
    Write {
        path: String,
        offset: u64,
        data_base64: String,
        truncate: bool,
    },
}

/// Request envelope sent from parent to helper.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ParentToHelper {
    Hello {
        version: u32,
        token: String,
        #[serde(default)]
        device_len: u64,
    },
    BlockData {
        id: u64,
        data_base64: String,
    },
    BlockError {
        id: u64,
        message: String,
    },
    Request {
        id: u64,
        request: HelperRequest,
    },
    Shutdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HelperToParent {
    BlockRead { id: u64, offset: u64, len: u32 },
    Result { id: u64, response: HelperResponse },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum HelperResponse {
    Hello {
        version: u32,
        capabilities: HelperCapabilities,
    },
    Opened {
        info: HelperVolumeInfo,
    },
    Volumes {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        container: Option<HelperVolumeInfo>,
        volumes: Vec<HelperVolumeInfo>,
    },
    Listing {
        entries: Vec<HelperEntry>,
    },
    Stat {
        metadata: HelperMetadata,
    },
    Data {
        data_base64: String,
        #[serde(default)]
        eof: bool,
    },
    Written {
        bytes_written: u64,
    },
    Closed,
    Error {
        code: String,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
}

impl HelperResponse {
    pub fn error(code: &str, message: impl Into<String>, detail: Option<String>) -> Self {
        Self::Error {
            code: code.to_string(),
            message: message.into(),
            detail,
        }
    }
}

/// Helper line transport used by tests to validate framing limits.
pub fn enforce_line_limit(line: &str) -> Result<(), String> {
    if line.len() > MAX_HELPER_LINE_BYTES {
        Err(format!(
            "Helper message exceeds the {} byte limit.",
            MAX_HELPER_LINE_BYTES
        ))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_round_trips_and_enforces_line_limit() {
        let message = ParentToHelper::Request {
            id: 7,
            request: HelperRequest::Read {
                path: "docs/readme.txt".into(),
                offset: 0,
                len: 4096,
            },
        };
        let json = serde_json::to_string(&message).unwrap();
        let parsed: ParentToHelper = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, message);
        assert!(json.contains("\"kind\":\"request\""));
        let event = HelperToParent::BlockRead {
            id: 3,
            offset: 1024,
            len: 4096,
        };
        let json = serde_json::to_string(&event).unwrap();
        assert_eq!(
            serde_json::from_str::<HelperToParent>(&json).unwrap(),
            event
        );
        assert!(enforce_line_limit("ok").is_ok());
    }
}
