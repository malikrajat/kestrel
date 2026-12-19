//! File split / join tools (item 14.05) with atomic output and verification.

use crate::undo_store::{write_atomic, UndoStore};
use kestrel_core::KestrelError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_CHUNK_SIZE: u64 = 64 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SplitFileRequest {
    pub path: String,
    pub chunk_size: u64,
    /// Optional output folder; defaults to the source folder.
    pub output_dir: String,
    /// When true existing part files are replaced (backed up for undo).
    pub overwrite: bool,
}

impl Default for SplitFileRequest {
    fn default() -> Self {
        Self {
            path: String::new(),
            chunk_size: 10 * 1024 * 1024,
            output_dir: String::new(),
            overwrite: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitPart {
    pub index: u32,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitResult {
    pub original_path: String,
    pub parts: Vec<SplitPart>,
    pub total_size: u64,
    pub sha256: String,
    pub undo_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct JoinFilesRequest {
    pub parts: Vec<String>,
    pub output_path: String,
    pub overwrite: bool,
    pub expected_sha256: Option<String>,
    /// When true the input part files are deleted after a verified join
    /// (recorded for undo via backups in the undo store).
    pub delete_parts: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinResult {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    pub parts_joined: usize,
    pub undo_id: Option<String>,
}

fn validate_regular_file(path: &Path, label: &str) -> Result<fs::Metadata, KestrelError> {
    let meta =
        fs::symlink_metadata(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    if meta.file_type().is_symlink() {
        return Err(KestrelError::unsupported(format!(
            "{label} cannot be a symbolic link."
        )));
    }
    if !meta.is_file() {
        return Err(KestrelError::unsupported(format!(
            "{label} must be a regular file."
        )));
    }
    Ok(meta)
}

fn part_name(file_name: &str, index: u32) -> String {
    format!("{file_name}.part{index:03}")
}

pub fn split_file(
    request: &SplitFileRequest,
    undo_store: &UndoStore,
) -> Result<SplitResult, KestrelError> {
    let source = PathBuf::from(request.path.trim());
    if request.path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose a file to split."));
    }
    if request.chunk_size == 0 || request.chunk_size > MAX_CHUNK_SIZE {
        return Err(KestrelError::invalid_input(
            "Chunk size must be between 1 byte and 64 GiB.",
        ));
    }
    let meta = validate_regular_file(&source, "The file to split")?;
    let output_dir = if request.output_dir.trim().is_empty() {
        source
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    } else {
        PathBuf::from(request.output_dir.trim())
    };
    fs::create_dir_all(&output_dir)
        .map_err(|error| KestrelError::from_io(&error, Some(&output_dir)))?;
    let file_name = source
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let part_count = meta.len().div_ceil(request.chunk_size).max(1);
    if part_count > 9999 {
        return Err(KestrelError::invalid_input(
            "That chunk size would create more than 9999 parts.",
        ));
    }

    let mut targets = Vec::new();
    for index in 1..=part_count as u32 {
        let target = output_dir.join(part_name(&file_name, index));
        if target.exists() && !request.overwrite {
            return Err(KestrelError::new(
                kestrel_core::ErrorCode::AlreadyExists,
                format!("Part file {} already exists.", target.display()),
            ));
        }
        targets.push(target);
    }

    let mut input =
        File::open(&source).map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    let mut parts = Vec::new();
    let mut written_ids: Vec<String> = Vec::new();
    let mut total = 0u64;
    let mut index = 0u32;
    'parts: loop {
        index += 1;
        let target = &targets[(index - 1) as usize];
        let mut remaining = request.chunk_size;
        let mut part_bytes: Vec<u8> = Vec::new();
        while remaining > 0 {
            let want = remaining.min(buffer.len() as u64) as usize;
            let read = input
                .read(&mut buffer[..want])
                .map_err(|error| KestrelError::from_io(&error, Some(&source)))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            part_bytes.extend_from_slice(&buffer[..read]);
            remaining -= read as u64;
            total += read as u64;
            if part_bytes.len() as u64 >= request.chunk_size {
                break;
            }
        }
        if part_bytes.is_empty() && index > 1 {
            break;
        }
        let size = part_bytes.len() as u64;
        match undo_store.replace_file(target, &part_bytes, "Split file") {
            Ok(Some(id)) => written_ids.push(id),
            Ok(None) => {}
            Err(error) => return Err(error),
        }
        parts.push(SplitPart {
            index,
            path: target.to_string_lossy().to_string(),
            size,
        });
        let eof = remaining > 0;
        if eof || total >= meta.len() {
            // Peek: if we hit EOF early or consumed everything, stop.
            if eof || total >= meta.len() {
                let mut probe = [0u8; 1];
                if input.read(&mut probe).unwrap_or(0) == 0 {
                    break 'parts;
                }
                // There is still data (should only happen if chunk boundary
                // missed due to short reads); continue.
            }
        }
        if parts.len() >= part_count as usize {
            break;
        }
    }

    // Record created files only for parts with no backup; backups are already
    // independently undoable via replaceFile records.
    let created: Vec<String> = parts.iter().map(|part| part.path.clone()).collect();
    let undo_id = if written_ids.is_empty() {
        undo_store.record_created(created, "Split file").ok()
    } else {
        Some(written_ids.remove(0))
    };
    Ok(SplitResult {
        original_path: source.to_string_lossy().to_string(),
        parts,
        total_size: total,
        sha256: hex::encode(hasher.finalize()),
        undo_id,
    })
}

fn natural_part_sort(parts: &mut [String]) {
    fn key(path: &str) -> (String, u64, String) {
        let name = Path::new(path)
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string());
        if let Some(position) = name.rfind(".part") {
            let prefix = name[..position].to_string();
            let suffix = &name[position + 5..];
            if let Ok(number) = suffix.parse::<u64>() {
                return (prefix.to_lowercase(), number, name.to_lowercase());
            }
        }
        (String::new(), u64::MAX, name.to_lowercase())
    }
    parts.sort_by_key(|path| key(path));
}

pub fn join_files(
    request: &JoinFilesRequest,
    undo_store: &UndoStore,
) -> Result<JoinResult, KestrelError> {
    if request.parts.is_empty() {
        return Err(KestrelError::invalid_input(
            "Choose at least one part file to join.",
        ));
    }
    if request.output_path.trim().is_empty() {
        return Err(KestrelError::invalid_input("Choose an output file path."));
    }
    if request.parts.len() > 10_000 {
        return Err(KestrelError::invalid_input("Too many parts."));
    }
    let mut parts = request.parts.clone();
    natural_part_sort(&mut parts);
    let output = PathBuf::from(request.output_path.trim());
    if output.exists() && !request.overwrite {
        return Err(KestrelError::new(
            kestrel_core::ErrorCode::AlreadyExists,
            "The output file already exists. Enable overwrite to replace it.",
        ));
    }
    let mut total_size = 0u64;
    for part in &parts {
        let meta = validate_regular_file(Path::new(part), "Each part")?;
        total_size = total_size.saturating_add(meta.len());
    }

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = output
        .parent()
        .map(|parent| parent.join(format!(".kestrel-join-{nanos}.tmp")))
        .unwrap_or_else(|| PathBuf::from(format!(".kestrel-join-{nanos}.tmp")));
    {
        let mut out =
            File::create(&temp).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 256 * 1024];
        let mut written = 0u64;
        for part in &parts {
            let mut file = File::open(part)
                .map_err(|error| KestrelError::from_io(&error, Some(Path::new(part))))?;
            loop {
                let read = file
                    .read(&mut buffer)
                    .map_err(|error| KestrelError::from_io(&error, Some(Path::new(part))))?;
                if read == 0 {
                    break;
                }
                hasher.update(&buffer[..read]);
                out.write_all(&buffer[..read])
                    .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
                written += read as u64;
            }
        }
        out.sync_all()
            .map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        if written != total_size {
            let _ = fs::remove_file(&temp);
            return Err(KestrelError::internal(
                "Joined size did not match the sum of the parts.",
            ));
        }
        let digest = hex::encode(hasher.finalize());
        if let Some(expected) = request
            .expected_sha256
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            if !digest.eq_ignore_ascii_case(expected) {
                let _ = fs::remove_file(&temp);
                return Err(KestrelError::invalid_input(
                    "The joined file's SHA-256 did not match the expected checksum.",
                )
                .with_detail(format!("expected {expected}, got {digest}")));
            }
        }
        drop(out);
        let bytes = fs::read(&temp).map_err(|error| KestrelError::from_io(&error, Some(&temp)))?;
        let _ = fs::remove_file(&temp);
        // Back up and delete the source parts before recording the join so a
        // single undo restores both the output file and the removed parts.
        let mut pairs = Vec::new();
        if request.delete_parts {
            let _ = fs::create_dir_all(undo_store.dir());
            for part in &parts {
                let backup = undo_store
                    .dir()
                    .join(format!("{}.partbak", part.replace(['/', '\\', ':'], "_")));
                if fs::copy(part, &backup).is_ok() {
                    let _ = fs::remove_file(part);
                    pairs.push(crate::undo_store::RenamePair {
                        from: part.clone(),
                        to: backup.to_string_lossy().to_string(),
                    });
                }
            }
        }
        let undo_id = Some(undo_store.record_join(&output, &bytes, pairs, "Join files")?);
        Ok(JoinResult {
            path: output.to_string_lossy().to_string(),
            size: total_size,
            sha256: digest,
            parts_joined: parts.len(),
            undo_id,
        })
    }
}

/// Writes bytes directly (used by tests / validation path).
pub fn write_output(path: &str, bytes: &[u8]) -> Result<(), KestrelError> {
    write_atomic(Path::new(path), bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_and_join_round_trip_with_checksum_and_undo() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let source = dir.path().join("big.bin");
        let data: Vec<u8> = (0..10_000u32).map(|value| (value % 251) as u8).collect();
        fs::write(&source, &data).unwrap();
        let result = split_file(
            &SplitFileRequest {
                path: source.to_string_lossy().to_string(),
                chunk_size: 3000,
                output_dir: dir.path().join("parts").to_string_lossy().to_string(),
                overwrite: false,
            },
            &store,
        )
        .unwrap();
        assert_eq!(result.parts.len(), 4);
        assert_eq!(result.parts[0].size, 3000);
        assert_eq!(result.parts[3].size, 1000);
        assert_eq!(result.total_size, 10_000);
        let joined_path = dir.path().join("joined.bin");
        // Parts deliberately passed out of order.
        let mut part_paths: Vec<String> = result.parts.iter().map(|p| p.path.clone()).collect();
        part_paths.reverse();
        let joined = join_files(
            &JoinFilesRequest {
                parts: part_paths,
                output_path: joined_path.to_string_lossy().to_string(),
                overwrite: false,
                expected_sha256: Some(result.sha256.clone()),
                delete_parts: false,
            },
            &store,
        )
        .unwrap();
        assert_eq!(fs::read(&joined_path).unwrap(), data);
        assert_eq!(joined.sha256, result.sha256);
        assert!(joined.undo_id.is_some());
        store.undo(joined.undo_id.as_deref().unwrap()).unwrap();
        assert!(!joined_path.exists());

        // Existing output requires overwrite; overwrite creates an undo record.
        fs::write(&joined_path, b"old").unwrap();
        let joined = join_files(
            &JoinFilesRequest {
                parts: result.parts.iter().map(|p| p.path.clone()).collect(),
                output_path: joined_path.to_string_lossy().to_string(),
                overwrite: true,
                expected_sha256: None,
                delete_parts: false,
            },
            &store,
        )
        .unwrap();
        assert!(joined.undo_id.is_some());
        store.undo(joined.undo_id.as_deref().unwrap()).unwrap();
        assert_eq!(fs::read(&joined_path).unwrap(), b"old");

        // Wrong expected checksum leaves existing output untouched.
        fs::write(&joined_path, b"keep").unwrap();
        let error = join_files(
            &JoinFilesRequest {
                parts: result.parts.iter().map(|p| p.path.clone()).collect(),
                output_path: joined_path.to_string_lossy().to_string(),
                overwrite: true,
                expected_sha256: Some("0".repeat(64)),
                delete_parts: false,
            },
            &store,
        )
        .unwrap_err();
        assert!(error.message.contains("SHA-256"));
        assert_eq!(fs::read(&joined_path).unwrap(), b"keep");

        // Deleting parts after a join is undone by restoring both output and parts.
        let joined_delete = dir.path().join("joined-delete.bin");
        let joined = join_files(
            &JoinFilesRequest {
                parts: result.parts.iter().map(|p| p.path.clone()).collect(),
                output_path: joined_delete.to_string_lossy().to_string(),
                overwrite: false,
                expected_sha256: None,
                delete_parts: true,
            },
            &store,
        )
        .unwrap();
        assert!(joined.undo_id.is_some());
        assert!(!Path::new(&result.parts[0].path).exists());
        assert_eq!(fs::read(&joined_delete).unwrap(), data);
        store.undo(joined.undo_id.as_deref().unwrap()).unwrap();
        assert!(!joined_delete.exists());
        assert_eq!(fs::read(&result.parts[0].path).unwrap(), data[..3000]);
    }

    #[test]
    fn split_rejects_missing_chunk_size_and_existing_parts() {
        let dir = tempfile::tempdir().unwrap();
        let store = UndoStore::new(dir.path().join("undo"));
        let source = dir.path().join("file.txt");
        fs::write(&source, b"hello").unwrap();
        assert!(split_file(
            &SplitFileRequest {
                path: source.to_string_lossy().to_string(),
                chunk_size: 0,
                ..SplitFileRequest::default()
            },
            &store
        )
        .is_err());
        let existing = dir.path().join("file.txt.part001");
        fs::write(&existing, b"exists").unwrap();
        let error = split_file(
            &SplitFileRequest {
                path: source.to_string_lossy().to_string(),
                chunk_size: 3,
                ..SplitFileRequest::default()
            },
            &store,
        )
        .unwrap_err();
        assert!(error.message.contains("already exists"));
        let result = split_file(
            &SplitFileRequest {
                path: source.to_string_lossy().to_string(),
                chunk_size: 3,
                overwrite: true,
                ..SplitFileRequest::default()
            },
            &store,
        )
        .unwrap();
        assert_eq!(result.parts.len(), 2);
    }
}
