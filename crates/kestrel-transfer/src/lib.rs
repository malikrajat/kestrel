//! Kestrel Nearby Transfer (Phase 12.01/12.02) — Tauri-free LAN transfer
//! engine: opt-in UDP-broadcast discovery, TLS 1.3/1.2 (rustls) with ephemeral
//! self-signed certificates, numeric pairing code derived from the receiver's
//! certificate fingerprint (blocks MITM), per-transfer accept/decline,
//! optional always-allow device list, folder manifests with streaming files,
//! pause/cancel and `.part` cleanup. No cloud, accounts or Apple protocols.

use kestrel_core::{ErrorCode, KestrelError};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;

mod node;
mod protocol;

pub use node::NearbyNode;

pub const PROTOCOL_VERSION: u32 = 1;
pub const DEFAULT_DISCOVERY_PORT: u16 = 47823;
pub const DEFAULT_TRANSFER_PORT: u16 = 47824;
pub const DISCOVERY_MAGIC: &str = "KESTRELNT";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub device_id: String,
    pub name: String,
    pub platform: String,
}

/// Persistable TLS identity (self-signed certificate + private key DER).
/// Keeping it stable across launches gives the device a stable certificate
/// fingerprint that trusted peers can pin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NearbyTlsIdentity {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
}

/// Generates a fresh self-signed TLS identity and returns its DER parts.
pub fn generate_tls_identity() -> Result<NearbyTlsIdentity, KestrelError> {
    let tls = protocol::TlsIdentity::generate()?;
    Ok(NearbyTlsIdentity {
        cert_der: tls.cert_der,
        key_der: tls.key_der,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredDevice {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub address: String,
    pub port: u16,
    pub protocol_version: u32,
}

#[derive(Debug, Clone)]
pub struct NearbyConfig {
    pub device: DeviceIdentity,
    pub discoverable: bool,
    pub discovery_port: u16,
    pub transfer_port: u16,
    /// Bind address (`0.0.0.0` by default; `127.0.0.1` in loopback tests).
    pub bind_host: String,
    /// Optional explicit discovery target (`127.0.0.1:47823`); when unset the
    /// engine broadcasts to `255.255.255.255:<discovery_port>`.
    pub discovery_target: Option<String>,
    pub default_destination: PathBuf,
    pub allowed_device_ids: Vec<String>,
}

impl NearbyConfig {
    pub fn new(device: DeviceIdentity, default_destination: PathBuf) -> Self {
        Self {
            device,
            discoverable: false,
            discovery_port: DEFAULT_DISCOVERY_PORT,
            transfer_port: DEFAULT_TRANSFER_PORT,
            bind_host: "0.0.0.0".to_string(),
            discovery_target: None,
            default_destination,
            allowed_device_ids: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SenderSession {
    pub id: String,
    pub receiver_device_id: String,
    pub receiver_name: String,
    pub receiver_platform: String,
    pub item_count: usize,
    pub total_bytes: u64,
    pub created_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferEntry {
    pub relative_path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingOffer {
    pub pairing_id: String,
    pub sender_device_id: String,
    pub sender_name: String,
    pub sender_platform: String,
    /// Short numeric code derived from the sender's TLS certificate (shown
    /// next to the receiver's own code for mutual verification).
    pub sender_code: String,
    /// SHA-256 hex fingerprint of the sender's TLS certificate. This is the
    /// authenticated value stored when the user chooses "Always allow".
    pub sender_fingerprint: String,
    pub item_count: usize,
    pub total_bytes: u64,
    pub entries: Vec<OfferEntry>,
    pub default_destination: String,
    pub created_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingDecision {
    pub accept: bool,
    #[serde(default)]
    pub destination: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferJob {
    pub id: String,
    /// `send` | `receive`
    pub direction: String,
    pub peer_device_id: String,
    pub peer_name: String,
    /// `waiting` | `transferring` | `paused` | `completed` | `failed` |
    /// `cancelled` | `declined`
    pub status: String,
    pub phase: String,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub total_items: usize,
    pub completed_items: usize,
    pub current_item: Option<String>,
    pub destination: Option<String>,
    pub error: Option<String>,
    pub error_code: Option<String>,
    pub paused: bool,
    pub created_ms: i64,
    pub updated_ms: i64,
}

impl TransferJob {
    pub fn set_progress(
        &mut self,
        transferred_bytes: u64,
        completed_items: usize,
        current_item: Option<String>,
    ) {
        self.transferred_bytes = transferred_bytes;
        self.completed_items = completed_items;
        self.current_item = current_item;
        self.updated_ms = now_ms();
    }

    pub fn finish(
        &mut self,
        status: &str,
        phase: &str,
        error: Option<String>,
        code: Option<String>,
    ) {
        self.status = status.to_string();
        self.phase = phase.to_string();
        self.error = error;
        self.error_code = code;
        self.paused = false;
        self.updated_ms = now_ms();
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum NearbyEvent {
    IncomingOffer {
        offer: IncomingOffer,
    },
    IncomingResolved {
        pairing_id: String,
    },
    AlwaysAllow {
        device_id: String,
        device_name: String,
    },
    JobUpdated {
        job: TransferJob,
    },
}

pub type EventSink = Arc<dyn Fn(NearbyEvent) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyStatus {
    pub device_id: String,
    pub device_name: String,
    pub discoverable: bool,
    pub pairing_code: String,
    pub discovery_port: u16,
    pub transfer_port: u16,
    pub default_destination: String,
    pub allowed_device_ids: Vec<String>,
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn network_error(message: impl Into<String>, detail: impl Into<String>) -> KestrelError {
    KestrelError::new(ErrorCode::NetworkUnavailable, message).with_detail(detail)
}

pub(crate) fn internal_error(
    message: impl Into<String>,
    detail: impl Into<String>,
) -> KestrelError {
    KestrelError::internal(message).with_detail(detail)
}

/// Derives the 6-digit pairing code from a certificate fingerprint (hex
/// SHA-256). Displayed on the receiver and entered/confirmed by the sender so
/// a man-in-the-middle certificate cannot match both sides.
pub fn pairing_code(fingerprint_hex: &str) -> String {
    let hex = fingerprint_hex.trim();
    let prefix = hex.get(..8).unwrap_or(hex);
    let value = u32::from_str_radix(prefix, 16).unwrap_or(0) % 1_000_000;
    format!("{value:06}")
}

pub(crate) fn normalize_pairing_code(input: &str) -> Option<String> {
    let digits: String = input.chars().filter(|ch| ch.is_ascii_digit()).collect();
    if digits.len() == 6 {
        Some(digits)
    } else {
        None
    }
}

/// Pure helper used by tests and UI docs: formats the pairing code as
/// `123 456` for readability.
pub fn format_pairing_code(code: &str) -> String {
    if code.len() == 6 {
        format!("{} {}", &code[..3], &code[3..])
    } else {
        code.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_code_is_deterministic_six_digits() {
        let fp = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert_eq!(pairing_code(fp), "088743");
        assert_eq!(format_pairing_code("123456"), "123 456");
        assert_eq!(pairing_code("ffffffff"), "967295");
        assert_eq!(normalize_pairing_code("123 456").as_deref(), Some("123456"));
        assert_eq!(normalize_pairing_code("12345"), None);
    }
}
