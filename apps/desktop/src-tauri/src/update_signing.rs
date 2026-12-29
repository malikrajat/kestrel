//! Signed update manifest verification (Phase 13.09).
//!
//! GitHub Releases is the active transport; when Kestrel is built with
//! `KESTREL_UPDATE_PUBLIC_KEY` (base64 raw 32-byte Ed25519 public key, base64
//! SPKI DER, or 64-char hex), update checks require the release's
//! `update-manifest.json` asset to carry a valid Ed25519 `manifestSignature`
//! over the canonical manifest body (all fields except `manifestSignature`,
//! compact JSON with lexicographically sorted object keys). Each platform
//! entry's `signature` is an Ed25519 signature over the raw 32-byte SHA-256
//! digest of the artifact, verified before the installer is recorded as ready.
//!
//! Without a configured public key the existing GitHub asset digest/size
//! verification path stays in force (fail-open only for builds without a key;
//! once a key is built in, a missing or invalid manifest is rejected).

use base64::Engine;
use kestrel_core::KestrelError;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const MANIFEST_ASSET_NAME: &str = "update-manifest.json";
pub const MANIFEST_SCHEMA_VERSION: u32 = 1;
pub const MAX_MANIFEST_BYTES: u64 = 64 * 1024;

const SPKI_ED25519_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignedUpdateManifest {
    pub schema_version: u32,
    pub version: String,
    /// `stable` | `beta`
    pub channel: String,
    pub published_at: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub mandatory: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rollback_from: Vec<String>,
    pub platforms: BTreeMap<String, SignedUpdatePlatform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest_signature: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignedUpdatePlatform {
    pub url: String,
    pub signature: String,
    pub size_bytes: u64,
    pub sha256: String,
}

fn invalid_manifest(detail: impl Into<String>) -> KestrelError {
    KestrelError::internal("The signed update manifest is invalid or was tampered with.")
        .with_detail(detail.into())
}

fn invalid_signature(detail: impl Into<String>) -> KestrelError {
    KestrelError::internal("The downloaded update failed its signature check and was discarded.")
        .with_detail(detail.into())
}

fn decode_base64_or_hex(text: &str) -> Option<Vec<u8>> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len().is_multiple_of(2) && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        if let Ok(bytes) = hex::decode(trimmed) {
            return Some(bytes);
        }
    }
    let engine = base64::engine::general_purpose::STANDARD;
    if let Ok(bytes) = engine.decode(trimmed) {
        return Some(bytes);
    }
    let no_pad = base64::engine::general_purpose::STANDARD_NO_PAD;
    no_pad.decode(trimmed).ok()
}

/// Parses a configured Ed25519 public key: raw 32 bytes (base64/hex) or an
/// SPKI DER structure (base64/hex).
pub fn parse_public_key(text: &str) -> Result<Vec<u8>, KestrelError> {
    let bytes = decode_base64_or_hex(text)
        .ok_or_else(|| invalid_manifest("KESTREL_UPDATE_PUBLIC_KEY is not valid base64 or hex."))?;
    if bytes.len() == 32 {
        return Ok(bytes);
    }
    if bytes.len() == SPKI_ED25519_PREFIX.len() + 32 && bytes.starts_with(&SPKI_ED25519_PREFIX) {
        return Ok(bytes[SPKI_ED25519_PREFIX.len()..].to_vec());
    }
    Err(invalid_manifest(
        "KESTREL_UPDATE_PUBLIC_KEY must be a 32-byte or SPKI Ed25519 public key.",
    ))
}

/// Returns the compile-time configured update signing public key, if any.
///
/// Debug/test builds may omit the key (GitHub digest/size verification still
/// applies). Non-debug builds fail closed and refuse update checks unless the
/// build explicitly opted into unsigned updates with
/// `KESTREL_ALLOW_UNSIGNED_UPDATES=1`.
pub fn configured_public_key() -> Result<Option<Vec<u8>>, KestrelError> {
    match option_env!("KESTREL_UPDATE_PUBLIC_KEY") {
        Some(raw) if !raw.trim().is_empty() => parse_public_key(raw).map(Some),
        _ => {
            if cfg!(not(debug_assertions))
                && option_env!("KESTREL_ALLOW_UNSIGNED_UPDATES") != Some("1")
            {
                Err(KestrelError::internal(
                    "This build does not include the update signing key; updates are disabled.",
                ))
            } else {
                Ok(None)
            }
        }
    }
}

fn decode_signature(signature: &str) -> Result<Vec<u8>, KestrelError> {
    let bytes = decode_base64_or_hex(signature)
        .ok_or_else(|| invalid_manifest("A manifest signature is not valid base64 or hex."))?;
    if bytes.len() != 64 {
        return Err(invalid_manifest(
            "An Ed25519 signature must be exactly 64 bytes.",
        ));
    }
    Ok(bytes)
}

fn verify_ed25519(public_key: &[u8], message: &[u8], signature: &[u8]) -> bool {
    if public_key.len() != 32 || signature.len() != 64 {
        return false;
    }
    UnparsedPublicKey::new(&ED25519, public_key)
        .verify(message, signature)
        .is_ok()
}

/// Canonical JSON: compact, no whitespace, object keys sorted lexicographically.
pub fn canonical_json(value: &serde_json::Value) -> String {
    fn write(value: &serde_json::Value, out: &mut String) {
        match value {
            serde_json::Value::Null => out.push_str("null"),
            serde_json::Value::Bool(true) => out.push_str("true"),
            serde_json::Value::Bool(false) => out.push_str("false"),
            serde_json::Value::Number(number) => out.push_str(&number.to_string()),
            serde_json::Value::String(text) => {
                out.push_str(&serde_json::to_string(text).unwrap_or_default())
            }
            serde_json::Value::Array(items) => {
                out.push('[');
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    write(item, out);
                }
                out.push(']');
            }
            serde_json::Value::Object(map) => {
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                out.push('{');
                for (index, key) in keys.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    out.push_str(&serde_json::to_string(key).unwrap_or_default());
                    out.push(':');
                    write(&map[*key], out);
                }
                out.push('}');
            }
        }
    }
    let mut out = String::new();
    write(value, &mut out);
    out
}

/// Canonical manifest body in bytes (the data covered by `manifestSignature`).
#[cfg(test)]
pub fn canonical_manifest_body(manifest: &SignedUpdateManifest) -> Result<Vec<u8>, KestrelError> {
    let mut value = serde_json::to_value(manifest).map_err(|error| {
        KestrelError::internal("The update manifest could not be serialized.")
            .with_detail(error.to_string())
    })?;
    if let Some(object) = value.as_object_mut() {
        object.remove("manifestSignature");
    }
    Ok(canonical_json(&value).into_bytes())
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate_manifest_fields(manifest: &SignedUpdateManifest) -> Result<(), KestrelError> {
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
        return Err(invalid_manifest(format!(
            "unsupported schemaVersion {}",
            manifest.schema_version
        )));
    }
    if semver::Version::parse(manifest.version.trim()).is_err() {
        return Err(invalid_manifest("version is not valid SemVer"));
    }
    if !matches!(manifest.channel.as_str(), "stable" | "beta") {
        return Err(invalid_manifest(format!(
            "unsupported channel {}",
            manifest.channel
        )));
    }
    if manifest.published_at.trim().is_empty() {
        return Err(invalid_manifest("publishedAt is empty"));
    }
    if manifest.platforms.is_empty() {
        return Err(invalid_manifest("platforms is empty"));
    }
    for (platform, entry) in &manifest.platforms {
        if entry.url.trim().is_empty() || !entry.url.starts_with("https://") {
            return Err(invalid_manifest(format!(
                "platform {platform} has a non-HTTPS URL"
            )));
        }
        if entry.size_bytes == 0 {
            return Err(invalid_manifest(format!(
                "platform {platform} has a zero sizeBytes"
            )));
        }
        if !is_sha256_hex(&entry.sha256) {
            return Err(invalid_manifest(format!(
                "platform {platform} has an invalid sha256"
            )));
        }
        decode_signature(&entry.signature)?;
    }
    Ok(())
}

/// Parses and verifies an `update-manifest.json` payload against the Ed25519
/// public key. The signature covers the canonical body without
/// `manifestSignature`.
pub fn parse_and_verify_manifest(
    bytes: &[u8],
    public_key: &[u8],
) -> Result<SignedUpdateManifest, KestrelError> {
    let value: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|error| invalid_manifest(format!("manifest is not JSON: {error}")))?;
    let object = value
        .as_object()
        .ok_or_else(|| invalid_manifest("manifest root is not an object"))?;
    let signature_text = object
        .get("manifestSignature")
        .and_then(|value| value.as_str())
        .ok_or_else(|| invalid_manifest("manifestSignature is missing"))?;
    let signature = decode_signature(signature_text)?;
    let mut body = value.clone();
    if let Some(body_object) = body.as_object_mut() {
        body_object.remove("manifestSignature");
    }
    let canonical = canonical_json(&body);
    if !verify_ed25519(public_key, canonical.as_bytes(), &signature) {
        return Err(KestrelError::internal(
            "The update manifest signature is invalid; this release was not trusted.",
        )
        .with_detail("Ed25519 manifestSignature verification failed"));
    }
    let manifest: SignedUpdateManifest = serde_json::from_value(body)
        .map_err(|error| invalid_manifest(format!("manifest fields: {error}")))?;
    validate_manifest_fields(&manifest)?;
    Ok(SignedUpdateManifest {
        manifest_signature: Some(signature_text.to_string()),
        ..manifest
    })
}

/// Platform key used in the signed manifest for a host OS/arch pair.
pub fn platform_key(os: &str, arch: &str) -> Option<&'static str> {
    let arm64 = matches!(arch, "aarch64" | "arm64");
    match (os, arm64) {
        ("windows", false) => Some("windows-x86_64"),
        ("windows", true) => Some("windows-aarch64"),
        ("linux", false) => Some("linux-x86_64"),
        ("linux", true) => Some("linux-aarch64"),
        ("macos", _) => Some("macos-universal"),
        _ => None,
    }
}

/// Picks the platform entry for the host, preferring the universal macOS DMG
/// and falling back to arch-specific macOS keys if a manifest only has those.
pub fn platform_for<'a>(
    manifest: &'a SignedUpdateManifest,
    os: &str,
    arch: &str,
) -> Option<&'a SignedUpdatePlatform> {
    if let Some(key) = platform_key(os, arch) {
        if let Some(entry) = manifest.platforms.get(key) {
            return Some(entry);
        }
    }
    if os == "macos" {
        let arm64 = matches!(arch, "aarch64" | "arm64");
        let fallback = if arm64 {
            "macos-aarch64"
        } else {
            "macos-x86_64"
        };
        return manifest.platforms.get(fallback);
    }
    None
}

/// Verifies the detached Ed25519 signature over an artifact's raw SHA-256
/// digest (the 32 decoded bytes, not the hex string).
pub fn verify_artifact_signature(
    sha256_hex: &str,
    signature: &str,
    public_key: &[u8],
) -> Result<(), KestrelError> {
    if !is_sha256_hex(sha256_hex) {
        return Err(invalid_manifest(
            "artifact SHA-256 is not 64 hex characters",
        ));
    }
    let digest = hex::decode(sha256_hex)
        .map_err(|error| invalid_manifest(format!("artifact SHA-256: {error}")))?;
    let signature = decode_signature(signature)?;
    if !verify_ed25519(public_key, &digest, &signature) {
        return Err(invalid_signature(
            "Ed25519 artifact signature verification failed",
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_keypair() -> (ring::signature::Ed25519KeyPair, Vec<u8>) {
    use ring::signature::KeyPair;
    let rng = ring::rand::SystemRandom::new();
    let pkcs8 = ring::signature::Ed25519KeyPair::generate_pkcs8(&rng)
        .expect("generate test Ed25519 keypair");
    let keypair = ring::signature::Ed25519KeyPair::from_pkcs8(pkcs8.as_ref())
        .expect("parse generated test Ed25519 keypair");
    let public_key = keypair.public_key().as_ref().to_vec();
    (keypair, public_key)
}

#[cfg(test)]
pub(crate) fn sign_bytes(keypair: &ring::signature::Ed25519KeyPair, bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(keypair.sign(bytes).as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manifest(keypair: &ring::signature::Ed25519KeyPair) -> SignedUpdateManifest {
        let digest = [7u8; 32];
        let sha256 = hex::encode(digest);
        let artifact_signature = sign_bytes(keypair, &digest);
        let mut manifest = SignedUpdateManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            version: "1.8.0".into(),
            channel: "stable".into(),
            published_at: "2026-12-26T12:00:00Z".into(),
            notes: "Signed release".into(),
            mandatory: false,
            rollback_from: vec!["1.7.0".into()],
            platforms: BTreeMap::from([
                (
                    "windows-x86_64".into(),
                    SignedUpdatePlatform {
                        url: "https://github.com/malikrajat/kestrel/releases/download/v1.8.0/Kestrel_1.8.0_x64-setup.exe".into(),
                        signature: artifact_signature,
                        size_bytes: 1234,
                        sha256,
                    },
                ),
                (
                    "linux-x86_64".into(),
                    SignedUpdatePlatform {
                        url: "https://github.com/malikrajat/kestrel/releases/download/v1.8.0/Kestrel_1.8.0_amd64.AppImage".into(),
                        signature: sign_bytes(keypair, &[7u8; 32]),
                        size_bytes: 4321,
                        sha256: hex::encode([7u8; 32]),
                    },
                ),
            ]),
            manifest_signature: None,
        };
        let body = canonical_manifest_body(&manifest).unwrap();
        manifest.manifest_signature = Some(sign_bytes(keypair, &body));
        manifest
    }

    #[test]
    fn verifies_canonical_manifest_and_rejects_tampering() {
        let (keypair, public_key) = test_keypair();
        let manifest = sample_manifest(&keypair);
        let bytes = serde_json::to_vec(&manifest).unwrap();
        let parsed = parse_and_verify_manifest(&bytes, &public_key).unwrap();
        assert_eq!(parsed.version, "1.8.0");
        assert_eq!(parsed.channel, "stable");
        assert_eq!(parsed.platforms.len(), 2);

        // Reordering object keys / whitespace must not break canonical verification.
        let mut value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        value["notes"] = serde_json::json!("Tampered notes");
        let tampered = serde_json::to_vec_pretty(&value).unwrap();
        let error = parse_and_verify_manifest(&tampered, &public_key).unwrap_err();
        assert!(error.message.contains("manifest signature is invalid"));

        let wrong_key = [9u8; 32];
        assert!(parse_and_verify_manifest(&bytes, &wrong_key).is_err());
    }

    #[test]
    fn verifies_artifact_signature_over_digest_and_rejects_bad_digest() {
        let (keypair, public_key) = test_keypair();
        let digest = [7u8; 32];
        let sha256 = hex::encode(digest);
        let signature = sign_bytes(&keypair, &digest);
        verify_artifact_signature(&sha256, &signature, &public_key).unwrap();

        let wrong_digest = hex::encode([8u8; 32]);
        let error = verify_artifact_signature(&wrong_digest, &signature, &public_key).unwrap_err();
        assert!(error.message.contains("signature check"));
        assert!(verify_artifact_signature("not-a-digest", &signature, &public_key).is_err());
        assert!(verify_artifact_signature(&sha256, "short", &public_key).is_err());
    }

    #[test]
    fn verifies_manifest_generated_by_node_pipeline() {
        // Fixture produced by `scripts/update-manifest.mjs` with a deterministic
        // 0x01..=0x20 Ed25519 seed, proving Node and Rust canonicalize identically.
        let manifest = r#"{
  "schemaVersion": 1,
  "version": "1.8.0",
  "channel": "stable",
  "publishedAt": "2026-12-26T12:00:00Z",
  "notes": "",
  "mandatory": false,
  "rollbackFrom": [],
  "platforms": {
    "windows-x86_64": {
      "url": "https://github.com/malikrajat/kestrel/releases/download/v1.8.0/Kestrel_1.8.0_x64-setup.exe",
      "signature": "pX/rVpHtZYdIa8QDD1c4xyCh+KZdc8rph+Ua7zsXESF44YEC1nkkq3LlRsShDRF70WkTuD03cZjelyOdB39kAQ==",
      "sizeBytes": 15,
      "sha256": "9a5df3729917cba86db1a823bdedea240ac08fd1cdacb93ac8d987c09b49bb08"
    }
  },
  "manifestSignature": "SUUpPGXG5mWRwjqdSlU9bMPKhnv4uLJQy/3yiKC1OIFd1XnP/jhHtFZtS5sGXeKVaPoHC0hI+kxyJ3oC8yEhCQ=="
}"#;
        let public_key = parse_public_key("ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=").unwrap();
        let parsed = parse_and_verify_manifest(manifest.as_bytes(), &public_key).unwrap();
        assert_eq!(parsed.version, "1.8.0");
        let platform = platform_for(&parsed, "windows", "x86_64").unwrap();
        verify_artifact_signature(&platform.sha256, &platform.signature, &public_key).unwrap();
    }

    #[test]
    fn parses_public_keys_and_platform_selection() {
        let (_keypair, public_key) = test_keypair();
        let raw_b64 = base64::engine::general_purpose::STANDARD.encode(&public_key);
        assert_eq!(parse_public_key(&raw_b64).unwrap(), public_key);
        assert_eq!(
            parse_public_key(&hex::encode(&public_key)).unwrap(),
            public_key
        );
        let mut spki = SPKI_ED25519_PREFIX.to_vec();
        spki.extend_from_slice(&public_key);
        assert_eq!(
            parse_public_key(&base64::engine::general_purpose::STANDARD.encode(&spki)).unwrap(),
            public_key
        );
        assert!(parse_public_key("not-a-key").is_err());
        assert!(parse_public_key("AAAA").is_err());

        let (keypair, _) = test_keypair();
        let manifest = sample_manifest(&keypair);
        assert!(platform_for(&manifest, "windows", "x86_64").is_some());
        assert!(platform_for(&manifest, "linux", "x86_64").is_some());
        assert!(platform_for(&manifest, "windows", "aarch64").is_none());
        assert_eq!(platform_key("macos", "aarch64"), Some("macos-universal"));
    }
}
