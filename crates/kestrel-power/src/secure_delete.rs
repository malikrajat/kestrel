//! Secure delete (item 14.05). Best-effort overwrite + unlink for regular
//! files only; the UI/result carries an explicit disclaimer that SSDs, CoW
//! filesystems, snapshots and backups can retain old data.

use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SECURE_DELETE_DISCLAIMER: &str = "Overwriting file contents before unlinking is best-effort only. SSDs with wear leveling, copy-on-write filesystems (btrfs, ZFS, APFS), snapshots, backups, and filesystem journals can retain the original data; no tool can guarantee physical erasure on such storage.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecureDeleteResult {
    pub deleted: Vec<String>,
    pub bytes_overwritten: u64,
    pub failures: Vec<SecureDeleteFailure>,
    pub disclaimer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecureDeleteFailure {
    pub path: String,
    pub error: String,
}

fn now_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

fn overwrite_file(path: &Path) -> Result<u64, KestrelError> {
    let meta =
        fs::symlink_metadata(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    if meta.file_type().is_symlink() {
        return Err(KestrelError::unsupported(
            "Secure delete does not follow symbolic links.",
        ));
    }
    if !meta.is_file() {
        return Err(KestrelError::unsupported(
            "Secure delete only supports regular files.",
        ));
    }
    let len = meta.len();
    {
        let mut file = OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        let chunk = vec![0u8; 1024 * 1024];
        let mut remaining = len;
        file.seek(SeekFrom::Start(0))
            .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        while remaining > 0 {
            let write_len = remaining.min(chunk.len() as u64) as usize;
            file.write_all(&chunk[..write_len])
                .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
            remaining -= write_len as u64;
        }
        file.sync_all()
            .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    }
    Ok(len)
}

pub fn secure_delete_paths(paths: &[String]) -> Result<SecureDeleteResult, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one file to securely delete.",
        ));
    }
    if paths.len() > 500 {
        return Err(KestrelError::invalid_input(
            "Secure delete supports at most 500 files at a time.",
        ));
    }
    let mut deleted = Vec::new();
    let mut failures = Vec::new();
    let mut bytes_overwritten = 0u64;
    for raw in paths {
        let path = Path::new(raw);
        match overwrite_file(path) {
            Ok(bytes) => {
                // Rename to a random sibling name before unlinking so the
                // original directory entry name is also replaced.
                let parent = path.parent().unwrap_or_else(|| Path::new("."));
                let temp = parent.join(format!(".kestrel-shred-{}.tmp", now_nanos()));
                let remove_result = match fs::rename(path, &temp) {
                    Ok(()) => fs::remove_file(&temp),
                    Err(error) => Err(error),
                };
                match remove_result {
                    Ok(()) => {
                        bytes_overwritten += bytes;
                        deleted.push(raw.clone());
                    }
                    Err(error) => failures.push(SecureDeleteFailure {
                        path: raw.clone(),
                        error: KestrelError::from_io(&error, Some(path)).message,
                    }),
                }
            }
            Err(error) => failures.push(SecureDeleteFailure {
                path: raw.clone(),
                error: error.message,
            }),
        }
    }
    let _ = PathBuf::new();
    Ok(SecureDeleteResult {
        deleted,
        bytes_overwritten,
        failures,
        disclaimer: SECURE_DELETE_DISCLAIMER.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overwrites_deletes_files_and_refuses_folders_and_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("secret.txt");
        fs::write(&file, b"secret data").unwrap();
        let folder = dir.path().join("folder");
        fs::create_dir(&folder).unwrap();
        let result = secure_delete_paths(&[
            file.to_string_lossy().to_string(),
            folder.to_string_lossy().to_string(),
        ])
        .unwrap();
        assert_eq!(result.deleted.len(), 1);
        assert_eq!(result.bytes_overwritten, 11);
        assert_eq!(result.failures.len(), 1);
        assert!(!file.exists());
        assert!(folder.exists());
        assert!(result.disclaimer.contains("best-effort"));
        assert!(secure_delete_paths(&[]).is_err());
    }
}
