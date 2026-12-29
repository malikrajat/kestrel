//! Cross-platform Trash / Recycle Bin entry model (Phase 5, items 5.04/5.05).
//!
//! Platform crates implement the native Trash/Recycle Bin adapters and return
//! these entries; `kestrel-ops` uses the non-serialized data/metadata paths to
//! restore or permanently delete entries. The UI only ever sees the opaque
//! `id` and display fields.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// A single item in the OS Trash (Linux) or Recycle Bin (Windows).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    /// Opaque stable identifier for the entry (sent back by the UI).
    pub id: String,
    /// Original display name of the deleted item.
    pub name: String,
    /// `file` or `folder`.
    pub kind: String,
    /// Absolute original location before the item was deleted.
    pub original_path: String,
    /// Deletion timestamp in Unix milliseconds (0 when unknown/corrupt).
    pub deleted_ms: i64,
    /// Size in bytes (0 when unknown/corrupt).
    pub size: u64,
    /// Non-empty when the entry is corrupt or its data file is inaccessible.
    /// Such entries are reported in the Trash view rather than hidden.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Backing data file/directory path (never exposed over IPC).
    #[serde(skip)]
    pub data_path: Option<PathBuf>,
    /// Trash metadata file path (`.trashinfo` / `$I*`), never exposed over IPC.
    #[serde(skip)]
    pub meta_path: Option<PathBuf>,
}

impl TrashEntry {
    /// Creates a corrupt/unreadable entry that is still visible in the Trash view.
    pub fn corrupt(
        id: impl Into<String>,
        name: impl Into<String>,
        error: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            kind: "file".to_string(),
            original_path: String::new(),
            deleted_ms: 0,
            size: 0,
            error: Some(error.into()),
            data_path: None,
            meta_path: None,
        }
    }
}

/// Formats a Unix timestamp in milliseconds as a local ISO-8601
/// `YYYY-MM-DDTHH:MM:SS` string (used by the freedesktop Trash spec).
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn local_iso_from_unix_ms(ms: i64) -> String {
    use std::mem::MaybeUninit;
    let secs = ms.div_euclid(1000) as libc::time_t;
    // SAFETY: `tm` is a plain C struct; `localtime_r` fills it and is thread-safe.
    let mut tm = MaybeUninit::<libc::tm>::uninit();
    let ok = unsafe { libc::localtime_r(&secs as *const libc::time_t, tm.as_mut_ptr()).is_null() };
    if ok {
        return "1970-01-01T00:00:00".to_string();
    }
    // SAFETY: `localtime_r` returned non-null and initialized `tm`.
    let tm = unsafe { tm.assume_init() };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec
    )
}

/// Parses a local ISO-8601 `YYYY-MM-DDTHH:MM:SS` timestamp into Unix ms.
/// Returns 0 when parsing fails.
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn unix_ms_from_local_iso(value: &str) -> i64 {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() < 19 {
        return 0;
    }
    let parse = |start: usize, len: usize| -> Option<i32> {
        trimmed.get(start..start + len)?.parse::<i32>().ok()
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(min), Some(sec)) = (
        parse(0, 4),
        parse(5, 2),
        parse(8, 2),
        parse(11, 2),
        parse(14, 2),
        parse(17, 2),
    ) else {
        return 0;
    };
    // SAFETY: zeroed `tm` is a valid starting point; mktime normalizes it using
    // the process local timezone.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = year - 1900;
    tm.tm_mon = month - 1;
    tm.tm_mday = day;
    tm.tm_hour = hour;
    tm.tm_min = min;
    tm.tm_sec = sec;
    tm.tm_isdst = -1;
    // SAFETY: `mktime` only reads/writes the provided struct.
    let secs = unsafe { libc::mktime(&mut tm) };
    if secs == -1 {
        0
    } else {
        secs as i64 * 1000
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trash_entry_round_trips_without_exposing_paths() {
        let entry = TrashEntry {
            id: "linux:/home/u/.local/share/Trash/info/a.txt.trashinfo".into(),
            name: "a.txt".into(),
            kind: "file".into(),
            original_path: "/home/u/Documents/a.txt".into(),
            deleted_ms: 1_765_400_000_000,
            size: 42,
            error: None,
            data_path: Some(PathBuf::from("/home/u/.local/share/Trash/files/a.txt")),
            meta_path: Some(PathBuf::from(
                "/home/u/.local/share/Trash/info/a.txt.trashinfo",
            )),
        };
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(json["name"], "a.txt");
        assert_eq!(json["originalPath"], "/home/u/Documents/a.txt");
        assert_eq!(json["deletedMs"], 1_765_400_000_000u64);
        assert!(json.get("dataPath").is_none());
        assert!(json.get("metaPath").is_none());
    }

    #[test]
    fn corrupt_entries_are_marked_not_hidden() {
        let entry = TrashEntry::corrupt("id", "broken", "metadata unreadable");
        assert_eq!(entry.error.as_deref(), Some("metadata unreadable"));
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(json["error"], "metadata unreadable");
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn iso_local_round_trips() {
        let now = 1_765_400_000_000i64;
        let iso = local_iso_from_unix_ms(now);
        assert_eq!(iso.len(), 19);
        let parsed = unix_ms_from_local_iso(&iso);
        assert_eq!(parsed, now / 1000 * 1000);
        assert_eq!(unix_ms_from_local_iso("not a date"), 0);
    }
}
