//! Checksum generator/verifier (item 14.05): CRC32 and SHA-256 streaming.

use kestrel_core::KestrelError;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::Path;

const BUFFER_SIZE: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksumEntry {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// `file` | `folder` | `error`
    pub kind: String,
    pub crc32: String,
    pub sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksumVerifyResult {
    pub path: String,
    pub expected: String,
    /// `crc32` | `sha256`
    pub algorithm: String,
    pub actual: String,
    pub matches: bool,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksumManifestLine {
    pub path: String,
    pub expected: String,
    pub algorithm: String,
    pub actual: String,
    pub matches: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksumManifestResult {
    pub manifest_path: String,
    pub directory: String,
    pub entries: Vec<ChecksumManifestLine>,
    pub matched: usize,
    pub failed: usize,
    pub missing: usize,
}

fn stream_hashes(path: &Path) -> Result<(u64, u32, String), KestrelError> {
    let mut file = File::open(path).map_err(|error| KestrelError::from_io(&error, Some(path)))?;
    let mut hasher = Sha256::new();
    let mut crc = crc32fast::Hasher::new();
    let mut buffer = vec![0u8; BUFFER_SIZE];
    let mut size = 0u64;
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| KestrelError::from_io(&error, Some(path)))?;
        if read == 0 {
            break;
        }
        size += read as u64;
        hasher.update(&buffer[..read]);
        crc.update(&buffer[..read]);
    }
    let digest = hex::encode(hasher.finalize());
    Ok((size, crc.finalize(), digest))
}

pub fn compute_checksums(paths: &[String]) -> Vec<ChecksumEntry> {
    let mut out = Vec::new();
    for raw in paths {
        let path = Path::new(raw);
        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| raw.clone());
        match std::fs::symlink_metadata(path) {
            Ok(meta) if meta.is_dir() => out.push(ChecksumEntry {
                path: raw.clone(),
                name,
                size: 0,
                kind: "folder".into(),
                crc32: String::new(),
                sha256: String::new(),
                error: Some("Folders do not have checksums.".into()),
            }),
            Ok(meta) if meta.file_type().is_symlink() => out.push(ChecksumEntry {
                path: raw.clone(),
                name,
                size: 0,
                kind: "error".into(),
                crc32: String::new(),
                sha256: String::new(),
                error: Some("Symbolic links are not hashed.".into()),
            }),
            Ok(meta) => match stream_hashes(path) {
                Ok((size, crc, sha)) => out.push(ChecksumEntry {
                    path: raw.clone(),
                    name,
                    size,
                    kind: "file".into(),
                    crc32: format!("{crc:08x}"),
                    sha256: sha,
                    error: None,
                }),
                Err(error) => out.push(ChecksumEntry {
                    path: raw.clone(),
                    name,
                    size: meta.len(),
                    kind: "error".into(),
                    crc32: String::new(),
                    sha256: String::new(),
                    error: Some(error.message),
                }),
            },
            Err(error) => out.push(ChecksumEntry {
                path: raw.clone(),
                name,
                size: 0,
                kind: "error".into(),
                crc32: String::new(),
                sha256: String::new(),
                error: Some(KestrelError::from_io(&error, Some(path)).message),
            }),
        }
    }
    out
}

pub fn checksum_algorithm(expected: &str) -> Result<String, KestrelError> {
    let trimmed = expected.trim().to_ascii_lowercase();
    if trimmed.len() == 8 && trimmed.chars().all(|ch| ch.is_ascii_hexdigit()) {
        Ok("crc32".into())
    } else if trimmed.len() == 64 && trimmed.chars().all(|ch| ch.is_ascii_hexdigit()) {
        Ok("sha256".into())
    } else {
        Err(KestrelError::invalid_input(
            "Expected a CRC32 (8 hex digits) or SHA-256 (64 hex digits) checksum.",
        ))
    }
}

pub fn verify_checksum(path: &str, expected: &str) -> Result<ChecksumVerifyResult, KestrelError> {
    let algorithm = checksum_algorithm(expected)?;
    let p = Path::new(path);
    let meta =
        std::fs::symlink_metadata(p).map_err(|error| KestrelError::from_io(&error, Some(p)))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(KestrelError::unsupported(
            "Checksums can only be verified for regular files.",
        ));
    }
    let (size, crc, sha) = stream_hashes(p)?;
    let actual = if algorithm == "crc32" {
        format!("{crc:08x}")
    } else {
        sha
    };
    Ok(ChecksumVerifyResult {
        path: path.to_string(),
        expected: expected.trim().to_ascii_lowercase(),
        algorithm,
        actual: actual.clone(),
        matches: actual.eq_ignore_ascii_case(expected.trim()),
        size,
    })
}

/// Verifies a standard `sha256sum`/`certutil`-style manifest (`<hex>  <file>`
/// or `<hex> *<file>`), resolving relative entries against the manifest folder.
pub fn verify_checksum_manifest(
    manifest_path: &str,
) -> Result<ChecksumManifestResult, KestrelError> {
    let manifest = Path::new(manifest_path);
    let text = std::fs::read_to_string(manifest)
        .map_err(|error| KestrelError::from_io(&error, Some(manifest)))?;
    let directory = manifest
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| Path::new(".").to_path_buf());
    let mut entries = Vec::new();
    let mut matched = 0usize;
    let mut failed = 0usize;
    let mut missing = 0usize;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((hash, rest)) = trimmed.split_once(char::is_whitespace) else {
            entries.push(ChecksumManifestLine {
                path: String::new(),
                expected: String::new(),
                algorithm: "unknown".into(),
                actual: String::new(),
                matches: false,
                error: Some("Malformed manifest line.".into()),
            });
            failed += 1;
            continue;
        };
        let expected = hash.trim().to_ascii_lowercase();
        let file_part = rest.trim().trim_start_matches('*').trim();
        let algorithm = match checksum_algorithm(&expected) {
            Ok(value) => value,
            Err(error) => {
                entries.push(ChecksumManifestLine {
                    path: file_part.to_string(),
                    expected,
                    algorithm: "unknown".into(),
                    actual: String::new(),
                    matches: false,
                    error: Some(error.message),
                });
                failed += 1;
                continue;
            }
        };
        let target = if Path::new(file_part).is_absolute() {
            Path::new(file_part).to_path_buf()
        } else {
            directory.join(file_part)
        };
        if !target.is_file() {
            entries.push(ChecksumManifestLine {
                path: target.to_string_lossy().to_string(),
                expected,
                algorithm,
                actual: String::new(),
                matches: false,
                error: Some("File not found.".into()),
            });
            missing += 1;
            continue;
        }
        match stream_hashes(&target) {
            Ok((_, crc, sha)) => {
                let actual = if algorithm == "crc32" {
                    format!("{crc:08x}")
                } else {
                    sha
                };
                let is_match = actual.eq_ignore_ascii_case(&expected);
                if is_match {
                    matched += 1;
                } else {
                    failed += 1;
                }
                entries.push(ChecksumManifestLine {
                    path: target.to_string_lossy().to_string(),
                    expected,
                    algorithm,
                    actual,
                    matches: is_match,
                    error: None,
                });
            }
            Err(error) => {
                failed += 1;
                entries.push(ChecksumManifestLine {
                    path: target.to_string_lossy().to_string(),
                    expected,
                    algorithm,
                    actual: String::new(),
                    matches: false,
                    error: Some(error.message),
                });
            }
        }
    }
    Ok(ChecksumManifestResult {
        manifest_path: manifest.to_string_lossy().to_string(),
        directory: directory.to_string_lossy().to_string(),
        entries,
        matched,
        failed,
        missing,
    })
}

/// Writes a `sha256sum`-compatible manifest for the hashed files.
pub fn write_checksum_manifest(
    entries: &[ChecksumEntry],
    manifest_path: &str,
) -> Result<String, KestrelError> {
    let files: Vec<&ChecksumEntry> = entries
        .iter()
        .filter(|entry| entry.kind == "file" && !entry.sha256.is_empty())
        .collect();
    if files.is_empty() {
        return Err(KestrelError::invalid_input(
            "No hashed files are available to write a manifest.",
        ));
    }
    let mut text = String::new();
    for entry in files {
        let name = Path::new(&entry.path)
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| entry.name.clone());
        text.push_str(&entry.sha256);
        text.push_str("  ");
        text.push_str(&name);
        text.push('\n');
    }
    crate::undo_store::write_atomic(Path::new(manifest_path), text.as_bytes())?;
    Ok(manifest_path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_crc32_and_sha256_and_verifies() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("abc.txt");
        std::fs::write(&file, b"abc").unwrap();
        let entries = compute_checksums(&[file.to_string_lossy().to_string()]);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].crc32, "352441c2");
        assert_eq!(
            entries[0].sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let sha_verify = verify_checksum(&entries[0].path, &entries[0].sha256).unwrap();
        assert!(sha_verify.matches);
        assert_eq!(sha_verify.algorithm, "sha256");
        let crc_verify = verify_checksum(&entries[0].path, "352441C2").unwrap();
        assert!(crc_verify.matches);
        assert_eq!(crc_verify.algorithm, "crc32");
        let bad = verify_checksum(&entries[0].path, "00000000").unwrap();
        assert!(!bad.matches);
        assert!(checksum_algorithm("xyz").is_err());
    }

    #[test]
    fn manifest_write_and_verify_detects_mismatch_and_missing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("one.txt");
        std::fs::write(&file, b"hello").unwrap();
        let entries = compute_checksums(&[file.to_string_lossy().to_string()]);
        let manifest = dir.path().join("checksums.sha256");
        write_checksum_manifest(&entries, &manifest.to_string_lossy()).unwrap();
        let verified = verify_checksum_manifest(&manifest.to_string_lossy()).unwrap();
        assert_eq!(verified.matched, 1);
        assert_eq!(verified.failed, 0);
        std::fs::write(dir.path().join("two.txt"), b"x").unwrap();
        let mut text = std::fs::read_to_string(&manifest).unwrap();
        text.push_str(
            "0000000000000000000000000000000000000000000000000000000000000000  two.txt\n",
        );
        text.push_str(
            "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff  missing.txt\n",
        );
        std::fs::write(&manifest, text).unwrap();
        let verified = verify_checksum_manifest(&manifest.to_string_lossy()).unwrap();
        assert_eq!(verified.matched, 1);
        assert_eq!(verified.failed, 1);
        assert_eq!(verified.missing, 1);
    }
}
