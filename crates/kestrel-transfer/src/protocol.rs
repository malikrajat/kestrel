//! Wire protocol, TLS identity, framing, manifests and path safety helpers.

use crate::{internal_error, network_error, DeviceIdentity};
use kestrel_core::KestrelError;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, Error as TlsError, SignatureScheme};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Once};
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_rustls::{TlsAcceptor, TlsConnector};

pub(crate) const FRAME_JSON: u8 = 1;
pub(crate) const FRAME_DATA: u8 = 2;
pub(crate) const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const MAX_MANIFEST_ENTRIES: usize = 50_000;
pub(crate) const MAX_MANIFEST_DEPTH: usize = 64;

static CRYPTO_INIT: Once = Once::new();

fn install_crypto_provider() {
    CRYPTO_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex::encode(digest)
}

pub(crate) fn proof_for(code: &str, nonce: &str) -> String {
    sha256_hex(format!("{code}:{nonce}").as_bytes())
}

pub(crate) fn random_token() -> String {
    format!("{}-{}", uuid::Uuid::new_v4(), crate::now_ms())
}

pub(crate) struct TlsIdentity {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub fingerprint: String,
    pub code: String,
}

impl TlsIdentity {
    pub(crate) fn generate() -> Result<Self, KestrelError> {
        let certified = rcgen::generate_simple_self_signed(vec![
            "kestrel.local".to_string(),
            "localhost".to_string(),
        ])
        .map_err(|error| {
            internal_error(
                "Could not create Nearby Transfer certificate.",
                error.to_string(),
            )
        })?;
        let cert_der = certified.cert.der().to_vec();
        let key_der = certified.signing_key.serialize_der();
        Self::from_parts(cert_der, key_der)
    }

    /// Rebuilds a TLS identity from persisted certificate/key DER bytes so the
    /// device's certificate fingerprint (used to pin trusted devices) survives
    /// app restarts.
    pub(crate) fn from_parts(cert_der: Vec<u8>, key_der: Vec<u8>) -> Result<Self, KestrelError> {
        const MAX_PART_BYTES: usize = 64 * 1024;
        if cert_der.is_empty() || key_der.is_empty() {
            return Err(internal_error(
                "Nearby Transfer TLS identity is incomplete.",
                "empty certificate or private key",
            ));
        }
        if cert_der.len() > MAX_PART_BYTES || key_der.len() > MAX_PART_BYTES {
            return Err(internal_error(
                "Nearby Transfer TLS identity is too large.",
                "certificate or private key exceeds size limit",
            ));
        }
        let fingerprint = sha256_hex(&cert_der);
        let code = crate::pairing_code(&fingerprint);
        Ok(Self {
            cert_der,
            key_der,
            fingerprint,
            code,
        })
    }

    pub(crate) fn server_config(&self) -> Result<Arc<rustls::ServerConfig>, KestrelError> {
        install_crypto_provider();
        let certs = vec![CertificateDer::from(self.cert_der.clone())];
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.key_der.clone()));
        let config = rustls::ServerConfig::builder()
            .with_client_cert_verifier(Arc::new(AcceptAnyClientCert))
            .with_single_cert(certs, key)
            .map_err(|error| {
                internal_error(
                    "Nearby Transfer TLS server setup failed.",
                    error.to_string(),
                )
            })?;
        Ok(Arc::new(config))
    }

    pub(crate) fn client_config(&self) -> Result<Arc<rustls::ClientConfig>, KestrelError> {
        install_crypto_provider();
        let certs = vec![CertificateDer::from(self.cert_der.clone())];
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.key_der.clone()));
        let config = rustls::ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AcceptAnyServerCert))
            .with_client_auth_cert(certs, key)
            .map_err(|error| {
                internal_error(
                    "Nearby Transfer TLS client setup failed.",
                    error.to_string(),
                )
            })?;
        Ok(Arc::new(config))
    }

    pub(crate) fn acceptor(&self) -> Result<TlsAcceptor, KestrelError> {
        Ok(TlsAcceptor::from(self.server_config()?))
    }

    pub(crate) fn connector(&self) -> Result<TlsConnector, KestrelError> {
        Ok(TlsConnector::from(self.client_config()?))
    }
}

/// Counterpart to `AcceptAnyServerCert`: requires the peer's ephemeral client
/// certificate and authenticates it through the numeric pairing code / device
/// allow list instead of a CA chain.
#[derive(Debug)]
struct AcceptAnyClientCert;

impl ClientCertVerifier for AcceptAnyClientCert {
    fn client_auth_mandatory(&self) -> bool {
        true
    }

    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, TlsError> {
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        let provider = rustls::crypto::ring::default_provider();
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        let provider = rustls::crypto::ring::default_provider();
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// Accepts the ephemeral self-signed certificate during TLS; authentication is
/// performed by the pairing code derived from the presented certificate
/// fingerprint (confirmed by the sender) rather than a CA chain.
#[derive(Debug)]
struct AcceptAnyServerCert;

impl ServerCertVerifier for AcceptAnyServerCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        let provider = rustls::crypto::ring::default_provider();
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        let provider = rustls::crypto::ring::default_provider();
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub(crate) fn tls_server_name() -> Result<ServerName<'static>, KestrelError> {
    ServerName::try_from("kestrel.local".to_string())
        .map_err(|error| internal_error("Invalid TLS server name.", error.to_string()))
}

// ---------------------------------------------------------------------------
// Framing
// ---------------------------------------------------------------------------

pub(crate) async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    kind: u8,
    payload: &[u8],
) -> Result<(), KestrelError> {
    if payload.len() > MAX_FRAME_BYTES {
        return Err(internal_error(
            "Nearby Transfer frame is too large.",
            format!("{} bytes", payload.len()),
        ));
    }
    let mut header = [0u8; 5];
    header[..4].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    header[4] = kind;
    writer
        .write_all(&header)
        .await
        .map_err(|error| network_error("The connection was interrupted.", error.to_string()))?;
    writer
        .write_all(payload)
        .await
        .map_err(|error| network_error("The connection was interrupted.", error.to_string()))?;
    writer
        .flush()
        .await
        .map_err(|error| network_error("The connection was interrupted.", error.to_string()))?;
    Ok(())
}

pub(crate) async fn write_json_frame<W: AsyncWrite + Unpin, T: Serialize>(
    writer: &mut W,
    value: &T,
) -> Result<(), KestrelError> {
    let payload = serde_json::to_vec(value)
        .map_err(|error| internal_error("Could not encode protocol message.", error.to_string()))?;
    write_frame(writer, FRAME_JSON, &payload).await
}

pub(crate) async fn write_data_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    payload: &[u8],
) -> Result<(), KestrelError> {
    write_frame(writer, FRAME_DATA, payload).await
}

pub(crate) async fn read_frame<R: AsyncRead + Unpin>(
    reader: &mut R,
) -> Result<(u8, Vec<u8>), KestrelError> {
    let mut header = [0u8; 5];
    reader
        .read_exact(&mut header)
        .await
        .map_err(|error| network_error("The connection was interrupted.", error.to_string()))?;
    let length = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
    if length > MAX_FRAME_BYTES {
        return Err(network_error(
            "The connection sent an oversized message.",
            format!("{length} bytes"),
        ));
    }
    let kind = header[4];
    let mut payload = vec![0u8; length];
    if length > 0 {
        reader
            .read_exact(&mut payload)
            .await
            .map_err(|error| network_error("The connection was interrupted.", error.to_string()))?;
    }
    Ok((kind, payload))
}

pub(crate) async fn read_json_message<R: AsyncRead + Unpin, T: DeserializeOwned>(
    reader: &mut R,
) -> Result<T, KestrelError> {
    let (kind, payload) = read_frame(reader).await?;
    if kind != FRAME_JSON {
        return Err(network_error(
            "The connection sent an unexpected message.",
            format!("frame kind {kind}"),
        ));
    }
    serde_json::from_slice(&payload).map_err(|error| {
        network_error("The connection sent an invalid message.", error.to_string())
    })
}

// ---------------------------------------------------------------------------
// Wire messages
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestEntry {
    pub relative_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OfferManifest {
    pub entries: Vec<ManifestEntry>,
    pub total_bytes: u64,
    pub item_count: usize,
    pub sender_code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum WireMessage {
    ServerHello {
        protocol: u32,
        identity: DeviceIdentity,
        nonce: String,
    },
    ClientHello {
        protocol: u32,
        identity: DeviceIdentity,
        nonce: String,
    },
    ClientProof {
        proof: String,
        offer: OfferManifest,
    },
    OfferDecision {
        accept: bool,
    },
    FileStart {
        relative_path: String,
        size: u64,
        modified_ms: Option<i64>,
    },
    FileEnd,
    TransferComplete,
    TransferCompleteAck,
    TransferError {
        code: String,
        message: String,
    },
}

// ---------------------------------------------------------------------------
// Discovery messages
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveryRequest {
    pub magic: String,
    pub kind: String,
    pub protocol: u32,
    pub nonce: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveryResponse {
    pub magic: String,
    pub kind: String,
    pub protocol: u32,
    pub nonce: String,
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub transfer_port: u16,
}

// ---------------------------------------------------------------------------
// Manifest building and path safety
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub(crate) struct BuiltManifest {
    pub entries: Vec<ManifestEntry>,
    pub total_bytes: u64,
    /// Local source path per non-directory `relative_path`.
    pub sources: std::collections::HashMap<String, PathBuf>,
}

fn modified_ms(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

fn unique_top_name(original: &str, used: &mut HashSet<String>) -> String {
    let key = original.to_lowercase();
    if used.insert(key) {
        return original.to_string();
    }
    let (stem, extension) = match original.rfind('.') {
        Some(index) if index > 0 => (&original[..index], &original[index..]),
        _ => (original, ""),
    };
    for counter in 2..10_000 {
        let candidate = format!("{stem} ({counter}){extension}");
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    let fallback = format!("{original} (copy)");
    used.insert(fallback.to_lowercase());
    fallback
}

pub(crate) fn build_manifest(paths: &[String]) -> Result<BuiltManifest, KestrelError> {
    if paths.is_empty() {
        return Err(KestrelError::invalid_input(
            "Select at least one file or folder to send.",
        ));
    }
    struct Walker {
        entries: Vec<ManifestEntry>,
        total_bytes: u64,
        visited: HashSet<PathBuf>,
        sources: std::collections::HashMap<String, PathBuf>,
    }

    impl Walker {
        fn add_entry(
            &mut self,
            relative: String,
            is_dir: bool,
            size: u64,
            modified: Option<i64>,
            source: Option<PathBuf>,
        ) -> Result<(), KestrelError> {
            if self.entries.len() >= MAX_MANIFEST_ENTRIES {
                return Err(KestrelError::invalid_input(
                    "The selection contains too many items to transfer at once.",
                ));
            }
            if let Some(source) = source {
                self.sources.insert(relative.clone(), source);
            }
            self.entries.push(ManifestEntry {
                relative_path: relative,
                is_dir,
                size,
                modified_ms: modified,
            });
            Ok(())
        }

        fn walk_dir(
            &mut self,
            dir: &Path,
            relative_prefix: &str,
            depth: usize,
        ) -> Result<(), KestrelError> {
            if depth > MAX_MANIFEST_DEPTH {
                return Ok(());
            }
            let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
            if !self.visited.insert(canonical) {
                return Ok(());
            }
            let mut children: Vec<PathBuf> = fs::read_dir(dir)
                .map_err(|error| KestrelError::from_io(&error, Some(dir)))?
                .flatten()
                .map(|entry| entry.path())
                .collect();
            children.sort_by(|a, b| {
                a.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase()
                    .cmp(
                        &b.file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_lowercase(),
                    )
            });
            for child in children {
                let Ok(meta) = fs::symlink_metadata(&child) else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    continue;
                }
                let Some(name) = child
                    .file_name()
                    .map(|value| value.to_string_lossy().to_string())
                else {
                    continue;
                };
                let relative = format!("{relative_prefix}/{name}");
                if meta.is_dir() {
                    self.add_entry(relative.clone(), true, 0, modified_ms(&meta), None)?;
                    self.walk_dir(&child, &relative, depth + 1)?;
                } else if meta.is_file() {
                    self.total_bytes = self.total_bytes.saturating_add(meta.len());
                    self.add_entry(
                        relative,
                        false,
                        meta.len(),
                        modified_ms(&meta),
                        Some(child.clone()),
                    )?;
                }
            }
            Ok(())
        }
    }

    let mut used = HashSet::new();
    let mut walker = Walker {
        entries: Vec::new(),
        total_bytes: 0,
        visited: HashSet::new(),
        sources: std::collections::HashMap::new(),
    };
    for raw in paths {
        let path = Path::new(raw);
        let meta = fs::symlink_metadata(path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                KestrelError::not_found("One of the selected items no longer exists.")
                    .with_location(raw.clone())
            } else {
                KestrelError::from_io(&error, Some(path))
            }
        })?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let Some(name) = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let top = unique_top_name(&name, &mut used);
        if meta.is_dir() {
            walker.add_entry(top.clone(), true, 0, modified_ms(&meta), None)?;
            walker.walk_dir(path, &top, 0)?;
        } else if meta.is_file() {
            walker.total_bytes = walker.total_bytes.saturating_add(meta.len());
            walker.add_entry(
                top,
                false,
                meta.len(),
                modified_ms(&meta),
                Some(path.to_path_buf()),
            )?;
        }
    }
    if walker.entries.is_empty() {
        return Err(KestrelError::invalid_input(
            "No files or folders were found to send.",
        ));
    }
    Ok(BuiltManifest {
        entries: walker.entries,
        total_bytes: walker.total_bytes,
        sources: walker.sources,
    })
}

/// Validates a relative manifest path and returns its safe components. Rejects
/// absolute paths, drive/ADS prefixes, `..`, control characters and reserved
/// Windows separators.
pub(crate) fn sanitize_relative_path(relative: &str) -> Result<Vec<String>, KestrelError> {
    if relative.is_empty() || relative.len() > 4096 || relative.contains('\0') {
        return Err(KestrelError::invalid_input(
            "The transfer contains an invalid path.",
        ));
    }
    let normalized = relative.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(KestrelError::invalid_input(
            "The transfer contains an absolute path.",
        ));
    }
    let mut components = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return Err(KestrelError::invalid_input(
                "The transfer contains an unsafe path.",
            ));
        }
        if part.len() > 255
            || part.chars().any(|ch| ch.is_control())
            || part.contains(':')
            || part
                .chars()
                .any(|ch| matches!(ch, '<' | '>' | '"' | '|' | '?' | '*'))
        {
            return Err(KestrelError::invalid_input(
                "The transfer contains an unsafe file name.",
            ));
        }
        components.push(part.to_string());
    }
    if components.is_empty() || components.len() > MAX_MANIFEST_DEPTH {
        return Err(KestrelError::invalid_input(
            "The transfer path is too deep.",
        ));
    }
    Ok(components)
}

/// Chooses conflict-free destination names for each top-level manifest entry.
/// Returns a map of original top-level component -> accepted top-level name.
pub(crate) fn plan_top_level_names(
    destination: &Path,
    entries: &[ManifestEntry],
) -> Result<std::collections::HashMap<String, String>, KestrelError> {
    let mut map = std::collections::HashMap::new();
    let mut reserved = HashSet::new();
    for entry in entries {
        let components = sanitize_relative_path(&entry.relative_path)?;
        let Some(top) = components.first() else {
            continue;
        };
        if map.contains_key(top) {
            continue;
        }
        let original_path = destination.join(top);
        let accepted = if !original_path.exists() && !reserved.contains(&top.to_lowercase()) {
            top.clone()
        } else {
            let (stem, extension) = match top.rfind('.') {
                Some(index) if index > 0 => (&top[..index], &top[index..]),
                _ => (top.as_str(), ""),
            };
            let mut chosen = None;
            for counter in 2..100_000 {
                let candidate = format!("{stem} ({counter}){extension}");
                if !destination.join(&candidate).exists()
                    && !reserved.contains(&candidate.to_lowercase())
                {
                    chosen = Some(candidate);
                    break;
                }
            }
            chosen.ok_or_else(|| {
                KestrelError::invalid_input("Could not choose a free destination name.")
            })?
        };
        reserved.insert(accepted.to_lowercase());
        map.insert(top.clone(), accepted);
    }
    Ok(map)
}

pub(crate) fn map_relative_path(
    destination: &Path,
    relative: &str,
    top_names: &std::collections::HashMap<String, String>,
) -> Result<PathBuf, KestrelError> {
    let components = sanitize_relative_path(relative)?;
    let mut path = destination.to_path_buf();
    for (index, component) in components.iter().enumerate() {
        if index == 0 {
            let mapped = top_names
                .get(component)
                .cloned()
                .unwrap_or_else(|| component.clone());
            path.push(mapped);
        } else {
            path.push(component);
        }
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_paths_reject_traversal_absolute_and_unsafe_names() {
        for bad in [
            "",
            "../evil.txt",
            "a/../../evil",
            "a\\..\\evil",
            "/etc/passwd",
            "C:/Windows/system.ini",
            "C:evil",
            "folder/name:stream",
            "folder/control\u{0007}.txt",
            "folder//empty",
            "folder/./same",
            "folder/star*name",
        ] {
            assert!(
                sanitize_relative_path(bad).is_err(),
                "{bad:?} should be rejected"
            );
        }
        assert_eq!(
            sanitize_relative_path("Album/Nested/photo 1.jpg").unwrap(),
            vec!["Album", "Nested", "photo 1.jpg"]
        );
        assert!(sanitize_relative_path(&"a/".repeat(70)).is_err());
    }

    #[test]
    fn top_level_conflicts_get_numbered_names_and_map_children() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Album"), b"existing file").unwrap();
        let entries = vec![
            ManifestEntry {
                relative_path: "Album/a.txt".into(),
                is_dir: true,
                size: 0,
                modified_ms: None,
            },
            ManifestEntry {
                relative_path: "Album/a.txt/file.txt".into(),
                is_dir: false,
                size: 1,
                modified_ms: None,
            },
            ManifestEntry {
                relative_path: "single.txt".into(),
                is_dir: false,
                size: 2,
                modified_ms: None,
            },
        ];
        let map = plan_top_level_names(dir.path(), &entries).unwrap();
        assert_eq!(map.get("Album").map(String::as_str), Some("Album (2)"));
        assert_eq!(
            map.get("single.txt").map(String::as_str),
            Some("single.txt")
        );
        let mapped = map_relative_path(dir.path(), "Album/a.txt/file.txt", &map).unwrap();
        assert!(mapped.ends_with(Path::new("Album (2)").join("a.txt").join("file.txt")));
    }

    #[test]
    fn manifest_builder_skips_symlinks_and_numbers_duplicate_top_names() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::write(first.join("same.txt"), b"one").unwrap();
        fs::write(second.join("same.txt"), b"two").unwrap();
        let built = build_manifest(&[
            first.join("same.txt").to_string_lossy().to_string(),
            second.join("same.txt").to_string_lossy().to_string(),
        ])
        .unwrap();
        assert_eq!(built.entries.len(), 2);
        assert_eq!(built.entries[0].relative_path, "same.txt");
        assert_eq!(built.entries[1].relative_path, "same (2).txt");
        assert_eq!(built.total_bytes, 6);
        #[cfg(unix)]
        {
            let link = dir.path().join("link.txt");
            std::os::unix::fs::symlink(first.join("same.txt"), &link).unwrap();
            let built = build_manifest(&[link.to_string_lossy().to_string()]).unwrap_err();
            assert_eq!(built.code, kestrel_core::ErrorCode::InvalidInput);
        }
    }
}
