//! Nearby Transfer node: listener lifecycle, discovery, pairing, sender and
//! receiver tasks, job tracking, pause/cancel and `.part` cleanup.

use crate::protocol::{
    build_manifest, map_relative_path, plan_top_level_names, proof_for, random_token, read_frame,
    read_json_message, sanitize_relative_path, sha256_hex, tls_server_name, write_data_frame,
    write_json_frame, BuiltManifest, DiscoveryRequest, DiscoveryResponse, ManifestEntry,
    OfferManifest, TlsIdentity, WireMessage, FRAME_DATA, FRAME_JSON, MAX_MANIFEST_ENTRIES,
};
use crate::{
    internal_error, network_error, now_ms, DeviceIdentity, DiscoveredDevice, EventSink,
    IncomingDecision, IncomingOffer, NearbyConfig, NearbyEvent, NearbyStatus, NearbyTlsIdentity,
    OfferEntry, SenderSession, TransferJob, DISCOVERY_MAGIC, PROTOCOL_VERSION,
};
use kestrel_core::{ErrorCode, KestrelError};
use parking_lot::{Mutex, RwLock};
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tokio::fs::File as TokioFile;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::timeout;

const CHUNK_SIZE: usize = 64 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const PROOF_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_PENDING_INCOMING_OFFERS: usize = 32;
const MAX_CONCURRENT_INCOMING_CONNECTIONS: usize = 64;
const ACK_TIMEOUT: Duration = Duration::from_secs(30);
const CANCEL_POLL_MS: u64 = 40;
const MAX_RETAINED_JOBS: usize = 200;

type ServerStream = tokio_rustls::server::TlsStream<TcpStream>;
type ClientStream = tokio_rustls::client::TlsStream<TcpStream>;

pub struct NearbyNode {
    inner: Arc<NodeInner>,
}

struct NodeInner {
    identity: TlsIdentity,
    events: EventSink,
    config: RwLock<NearbyConfig>,
    listener: Mutex<Option<ListenerState>>,
    jobs: Mutex<HashMap<String, TransferJob>>,
    controls: Mutex<HashMap<String, Arc<TransferControl>>>,
    senders: Mutex<HashMap<String, SenderEntry>>,
    incoming: Mutex<HashMap<String, oneshot::Sender<IncomingDecision>>>,
    /// TLS certificate fingerprint (SHA-256 hex) of each waiting incoming offer,
    /// used to pin "Always allow" to the authenticated peer certificate.
    incoming_fingerprints: Mutex<HashMap<String, String>>,
    /// Bounds unauthenticated incoming connection tasks.
    incoming_permits: Arc<tokio::sync::Semaphore>,
}

struct ListenerState {
    key: (String, u16, u16),
    discovery_port: u16,
    transfer_port: u16,
    tasks: Vec<JoinHandle<()>>,
}

struct SenderEntry {
    derived_code: String,
    confirm_tx: Option<oneshot::Sender<Result<(), String>>>,
}

#[derive(Default)]
struct TransferControl {
    cancel: AtomicBool,
    pause: AtomicBool,
}

impl TransferControl {
    fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn is_paused(&self) -> bool {
        self.pause.load(Ordering::SeqCst)
    }

    fn cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    fn set_paused(&self, paused: bool) {
        self.pause.store(paused, Ordering::SeqCst);
    }
}

async fn wait_cancelled(control: &TransferControl) {
    loop {
        if control.is_cancelled() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(CANCEL_POLL_MS)).await;
    }
}

/// Waits while paused; returns `true` when the transfer should abort because
/// it was cancelled.
async fn wait_if_paused(control: &TransferControl) -> bool {
    while control.is_paused() && !control.is_cancelled() {
        tokio::time::sleep(Duration::from_millis(CANCEL_POLL_MS)).await;
    }
    control.is_cancelled()
}

async fn read_frame_cancellable<R: AsyncRead + Unpin>(
    reader: &mut R,
    control: &TransferControl,
) -> Result<(u8, Vec<u8>), KestrelError> {
    tokio::select! {
        result = read_frame(reader) => result,
        _ = wait_cancelled(control) => Err(KestrelError::cancelled()),
    }
}

async fn read_message_cancellable<R: AsyncRead + Unpin>(
    reader: &mut R,
    control: &TransferControl,
) -> Result<WireMessage, KestrelError> {
    tokio::select! {
        result = read_json_message::<_, WireMessage>(reader) => result,
        _ = wait_cancelled(control) => Err(KestrelError::cancelled()),
    }
}

fn abort_listener(listener: ListenerState) {
    for task in listener.tasks {
        task.abort();
    }
}

fn is_terminal_job_status(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "cancelled" | "declined")
}

fn prune_retained_jobs(jobs: &mut HashMap<String, TransferJob>) {
    if jobs.len() <= MAX_RETAINED_JOBS {
        return;
    }
    let mut excess = jobs.len() - MAX_RETAINED_JOBS;
    let mut finished: Vec<(String, i64)> = jobs
        .iter()
        .filter(|(_, job)| is_terminal_job_status(&job.status))
        .map(|(id, job)| (id.clone(), job.updated_ms))
        .collect();
    finished.sort_by_key(|(id, updated)| (*updated, id.clone()));
    for (id, _) in finished {
        if excess == 0 {
            break;
        }
        jobs.remove(&id);
        excess -= 1;
    }
}

fn insert_job(inner: &NodeInner, job: &TransferJob) {
    {
        let mut jobs = inner.jobs.lock();
        jobs.insert(job.id.clone(), job.clone());
        prune_retained_jobs(&mut jobs);
    }
    (inner.events)(NearbyEvent::JobUpdated { job: job.clone() });
}

fn update_job<F: FnOnce(&mut TransferJob)>(
    inner: &NodeInner,
    job_id: &str,
    mutate: F,
) -> Option<TransferJob> {
    let snapshot = {
        let mut jobs = inner.jobs.lock();
        let job = jobs.get_mut(job_id)?;
        mutate(job);
        job.updated_ms = now_ms();
        job.clone()
    };
    (inner.events)(NearbyEvent::JobUpdated {
        job: snapshot.clone(),
    });
    Some(snapshot)
}

fn finish_job(
    inner: &NodeInner,
    job_id: &str,
    status: &str,
    phase: &str,
    error: Option<String>,
    error_code: Option<String>,
) -> Option<TransferJob> {
    inner.controls.lock().remove(job_id);
    let snapshot = {
        let mut jobs = inner.jobs.lock();
        let job = jobs.get_mut(job_id)?;
        if status == "completed" {
            job.transferred_bytes = job.total_bytes;
            job.completed_items = job.total_items;
            job.current_item = None;
        }
        job.finish(status, phase, error, error_code);
        job.clone()
    };
    (inner.events)(NearbyEvent::JobUpdated {
        job: snapshot.clone(),
    });
    Some(snapshot)
}

fn finish_with_error(inner: &NodeInner, job_id: &str, error: &KestrelError) -> Option<TransferJob> {
    if error.code == ErrorCode::Cancelled {
        finish_job(
            inner,
            job_id,
            "cancelled",
            "cancelled",
            Some("The transfer was cancelled.".to_string()),
            Some("CANCELLED".to_string()),
        )
    } else {
        finish_job(
            inner,
            job_id,
            "failed",
            "failed",
            Some(error.message.clone()),
            Some(error.code.as_str().to_string()),
        )
    }
}

fn invalid_transfer(message: impl Into<String>) -> KestrelError {
    KestrelError::invalid_input(message)
}

async fn send_transfer_error<S: AsyncWrite + Unpin>(stream: &mut S, code: &str, message: &str) {
    let _ = write_json_frame(
        stream,
        &WireMessage::TransferError {
            code: code.to_string(),
            message: message.to_string(),
        },
    )
    .await;
}

fn validate_offer(offer: &OfferManifest) -> Result<HashMap<String, ManifestEntry>, KestrelError> {
    if offer.entries.is_empty() || offer.entries.len() > MAX_MANIFEST_ENTRIES {
        return Err(invalid_transfer(
            "The transfer offer does not contain any valid items.",
        ));
    }
    let mut map = HashMap::new();
    let mut total = 0u64;
    for entry in &offer.entries {
        sanitize_relative_path(&entry.relative_path)?;
        if entry.is_dir && entry.size != 0 {
            return Err(invalid_transfer(
                "The transfer offer contains an invalid folder entry.",
            ));
        }
        if map
            .insert(entry.relative_path.clone(), entry.clone())
            .is_some()
        {
            return Err(invalid_transfer(
                "The transfer offer contains duplicate paths.",
            ));
        }
        total = total.saturating_add(entry.size);
    }
    if total != offer.total_bytes || offer.item_count != offer.entries.len() {
        return Err(invalid_transfer(
            "The transfer offer sizes do not match its manifest.",
        ));
    }
    Ok(map)
}

struct PartialGuard {
    files: Vec<PathBuf>,
    dirs: Vec<PathBuf>,
    armed: bool,
}

impl PartialGuard {
    fn new() -> Self {
        Self {
            files: Vec::new(),
            dirs: Vec::new(),
            armed: true,
        }
    }
}

impl Drop for PartialGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        for file in self.files.drain(..) {
            let _ = std::fs::remove_file(file);
        }
        for dir in self.dirs.drain(..).rev() {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

pub(crate) struct ReceivingFile {
    final_path: PathBuf,
    part_path: PathBuf,
    file: TokioFile,
    remaining: u64,
    modified_ms: Option<i64>,
}

impl NearbyNode {
    pub fn new(identity: DeviceIdentity, events: EventSink) -> Result<Self, KestrelError> {
        Self::from_tls(TlsIdentity::generate()?, identity, events)
    }

    /// Creates a node with a persisted TLS identity so its certificate
    /// fingerprint stays stable across launches (required for trusted-device
    /// pinning). Invalid or mismatched certificate/key pairs are rejected.
    pub fn new_with_tls(
        identity: DeviceIdentity,
        tls: NearbyTlsIdentity,
        events: EventSink,
    ) -> Result<Self, KestrelError> {
        let tls = TlsIdentity::from_parts(tls.cert_der, tls.key_der)?;
        tls.server_config()?;
        tls.client_config()?;
        Self::from_tls(tls, identity, events)
    }

    fn from_tls(
        tls: TlsIdentity,
        identity: DeviceIdentity,
        events: EventSink,
    ) -> Result<Self, KestrelError> {
        let config = NearbyConfig::new(identity, PathBuf::new());
        Ok(Self {
            inner: Arc::new(NodeInner {
                identity: tls,
                events,
                config: RwLock::new(config),
                listener: Mutex::new(None),
                jobs: Mutex::new(HashMap::new()),
                controls: Mutex::new(HashMap::new()),
                senders: Mutex::new(HashMap::new()),
                incoming: Mutex::new(HashMap::new()),
                incoming_fingerprints: Mutex::new(HashMap::new()),
                incoming_permits: Arc::new(tokio::sync::Semaphore::new(
                    MAX_CONCURRENT_INCOMING_CONNECTIONS,
                )),
            }),
        })
    }

    pub fn pairing_code(&self) -> String {
        self.inner.identity.code.clone()
    }

    pub fn fingerprint(&self) -> String {
        self.inner.identity.fingerprint.clone()
    }

    pub fn status(&self) -> NearbyStatus {
        let config = self.inner.config.read().clone();
        let (discovery_port, transfer_port) = {
            let listener = self.inner.listener.lock();
            match listener.as_ref() {
                Some(state) => (state.discovery_port, state.transfer_port),
                None => (config.discovery_port, config.transfer_port),
            }
        };
        NearbyStatus {
            device_id: config.device.device_id.clone(),
            device_name: config.device.name.clone(),
            discoverable: config.discoverable,
            pairing_code: self.inner.identity.code.clone(),
            discovery_port,
            transfer_port,
            default_destination: config.default_destination.display().to_string(),
            allowed_device_ids: config.allowed_device_ids.clone(),
        }
    }

    /// Applies settings: updates identity/allowed devices; starts or stops the
    /// UDP discovery + TLS TCP listeners only when the bind configuration
    /// changed (active transfers are not interrupted by unrelated setting
    /// changes).
    pub async fn configure(&self, config: NearbyConfig) -> Result<(), KestrelError> {
        let desired_key = (
            config.bind_host.clone(),
            config.discovery_port,
            config.transfer_port,
        );
        let mut restart_tasks: Vec<JoinHandle<()>> = Vec::new();
        let need_bind = {
            let mut listener = self.inner.listener.lock();
            if !config.discoverable {
                if let Some(state) = listener.take() {
                    restart_tasks = state.tasks;
                }
                *self.inner.config.write() = config.clone();
                abort_listener(ListenerState {
                    key: desired_key,
                    discovery_port: 0,
                    transfer_port: 0,
                    tasks: restart_tasks,
                });
                return Ok(());
            }
            match listener.as_ref() {
                Some(state) if state.key == desired_key => {
                    *self.inner.config.write() = config.clone();
                    return Ok(());
                }
                Some(_) => {
                    if let Some(state) = listener.take() {
                        restart_tasks = state.tasks;
                    }
                    true
                }
                None => true,
            }
        };
        abort_listener(ListenerState {
            key: desired_key.clone(),
            discovery_port: 0,
            transfer_port: 0,
            tasks: restart_tasks,
        });
        *self.inner.config.write() = config.clone();
        if !need_bind {
            return Ok(());
        }
        let bind_host = if config.bind_host.trim().is_empty() {
            "0.0.0.0".to_string()
        } else {
            config.bind_host.trim().to_string()
        };
        let udp = UdpSocket::bind((bind_host.as_str(), config.discovery_port))
            .await
            .map_err(|error| {
                network_error(
                    "Nearby Transfer could not listen for nearby devices.",
                    format!("UDP {}: {}", bind_host, error),
                )
            })?;
        let tcp = TcpListener::bind((bind_host.as_str(), config.transfer_port))
            .await
            .map_err(|error| {
                network_error(
                    "Nearby Transfer could not start the encrypted transfer listener.",
                    format!("TCP {}: {}", bind_host, error),
                )
            })?;
        let discovery_port = udp
            .local_addr()
            .map_err(|error| internal_error("Could not read UDP port.", error.to_string()))?
            .port();
        let transfer_port = tcp
            .local_addr()
            .map_err(|error| internal_error("Could not read TCP port.", error.to_string()))?
            .port();
        let acceptor = self.inner.identity.acceptor()?;
        let udp_task = {
            let inner = Arc::clone(&self.inner);
            tokio::spawn(udp_response_loop(inner, udp))
        };
        let tcp_task = {
            let inner = Arc::clone(&self.inner);
            tokio::spawn(tcp_accept_loop(inner, tcp, acceptor))
        };
        let mut listener = self.inner.listener.lock();
        if let Some(old) = listener.take() {
            abort_listener(old);
        }
        *listener = Some(ListenerState {
            key: desired_key,
            discovery_port,
            transfer_port,
            tasks: vec![udp_task, tcp_task],
        });
        Ok(())
    }

    /// Updates the always-allow list without rebinding listeners.
    pub fn update_allowed_devices(&self, allowed_device_ids: Vec<String>) {
        self.inner.config.write().allowed_device_ids = allowed_device_ids;
    }

    pub async fn discover(&self, timeout_ms: u64) -> Result<Vec<DiscoveredDevice>, KestrelError> {
        let config = self.inner.config.read().clone();
        let bind_host = if config.bind_host.trim().is_empty() {
            "0.0.0.0".to_string()
        } else {
            config.bind_host.trim().to_string()
        };
        let socket = UdpSocket::bind((bind_host.as_str(), 0))
            .await
            .map_err(|error| {
                network_error(
                    "Could not start nearby device discovery.",
                    error.to_string(),
                )
            })?;
        socket
            .set_broadcast(true)
            .map_err(|error| network_error("Could not enable LAN discovery.", error.to_string()))?;
        let target: SocketAddr = if let Some(target) = config.discovery_target.as_deref() {
            target.parse::<SocketAddr>().map_err(|error| {
                KestrelError::invalid_input("Invalid discovery target.")
                    .with_detail(error.to_string())
            })?
        } else {
            SocketAddr::from(([255, 255, 255, 255], config.discovery_port))
        };
        let nonce = random_token();
        let request = DiscoveryRequest {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "discover".to_string(),
            protocol: PROTOCOL_VERSION,
            nonce: nonce.clone(),
        };
        let request_bytes = serde_json::to_vec(&request).map_err(|error| {
            internal_error("Could not encode discovery request.", error.to_string())
        })?;
        socket
            .send_to(&request_bytes, target)
            .await
            .map_err(|error| {
                network_error(
                    "Could not broadcast a Nearby Transfer discovery request.",
                    error.to_string(),
                )
            })?;
        let deadline = Duration::from_millis(timeout_ms.clamp(50, 10_000));
        let started = Instant::now();
        let mut buffer = vec![0u8; 4096];
        let mut found: Vec<DiscoveredDevice> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        loop {
            let remaining = match deadline.checked_sub(started.elapsed()) {
                Some(remaining) if !remaining.is_zero() => remaining,
                _ => break,
            };
            match timeout(remaining, socket.recv_from(&mut buffer)).await {
                Ok(Ok((length, source))) => {
                    let Ok(response) =
                        serde_json::from_slice::<DiscoveryResponse>(&buffer[..length])
                    else {
                        continue;
                    };
                    if response.magic != DISCOVERY_MAGIC || response.kind != "announce" {
                        continue;
                    }
                    if response.nonce != nonce || response.device_id == config.device.device_id {
                        continue;
                    }
                    if !seen.insert(response.device_id.clone()) {
                        continue;
                    }
                    found.push(DiscoveredDevice {
                        device_id: response.device_id,
                        name: response.name,
                        platform: response.platform,
                        address: source.ip().to_string(),
                        port: response.transfer_port,
                        protocol_version: response.protocol,
                    });
                }
                Ok(Err(_)) => break,
                Err(_) => break,
            }
        }
        found.sort_by_key(|device| device.name.to_lowercase());
        Ok(found)
    }

    pub async fn begin_send(
        &self,
        target: DiscoveredDevice,
        paths: Vec<String>,
    ) -> Result<SenderSession, KestrelError> {
        let config = self.inner.config.read().clone();
        if target.device_id == config.device.device_id {
            return Err(KestrelError::invalid_input(
                "You cannot send files to this device.",
            ));
        }
        if target.protocol_version != PROTOCOL_VERSION {
            return Err(KestrelError::new(
                ErrorCode::ProtocolMismatch,
                "The other device uses an incompatible Nearby Transfer version.",
            )
            .with_detail(format!(
                "remote protocol {}, local protocol {}",
                target.protocol_version, PROTOCOL_VERSION
            )));
        }
        let manifest = tokio::task::spawn_blocking(move || build_manifest(&paths))
            .await
            .map_err(|error| internal_error("Nearby Transfer scan failed.", error.to_string()))??;
        let item_count = manifest.entries.len();
        let total_bytes = manifest.total_bytes;

        let tcp = timeout(
            CONNECT_TIMEOUT,
            TcpStream::connect((target.address.as_str(), target.port)),
        )
        .await
        .map_err(|_| network_error("The device did not respond.", "connection timed out"))?
        .map_err(|error| {
            network_error("Could not connect to the nearby device.", error.to_string())
        })?;
        let _ = tcp.set_nodelay(true);
        let connector = self.inner.identity.connector()?;
        let mut stream = timeout(CONNECT_TIMEOUT, connector.connect(tls_server_name()?, tcp))
            .await
            .map_err(|_| network_error("The encrypted connection timed out.", "TLS handshake"))?
            .map_err(|error| {
                network_error(
                    "The encrypted connection could not be established.",
                    error.to_string(),
                )
            })?;

        let receiver_code = {
            let (_, connection) = stream.get_ref();
            let Some(cert) = connection
                .peer_certificates()
                .and_then(|certs| certs.first())
            else {
                return Err(network_error(
                    "The device did not present a certificate.",
                    "missing peer certificate",
                ));
            };
            crate::pairing_code(&sha256_hex(cert.as_ref()))
        };

        let hello: WireMessage = timeout(HANDSHAKE_TIMEOUT, read_json_message(&mut stream))
            .await
            .map_err(|_| network_error("The device did not respond during pairing.", "timed out"))?
            .map_err(|error| {
                network_error(
                    "The device sent an invalid pairing response.",
                    error.message,
                )
            })?;
        let (protocol, peer_identity, server_nonce) = match hello {
            WireMessage::ServerHello {
                protocol,
                identity,
                nonce,
            } => (protocol, identity, nonce),
            _ => {
                return Err(network_error(
                    "The device sent an unexpected pairing response.",
                    "expected ServerHello",
                ))
            }
        };
        if protocol != PROTOCOL_VERSION {
            return Err(KestrelError::new(
                ErrorCode::ProtocolMismatch,
                "The other device uses an incompatible Nearby Transfer version.",
            )
            .with_detail(format!(
                "remote protocol {protocol}, local protocol {PROTOCOL_VERSION}"
            )));
        }
        write_json_frame(
            &mut stream,
            &WireMessage::ClientHello {
                protocol: PROTOCOL_VERSION,
                identity: config.device.clone(),
                nonce: random_token(),
            },
        )
        .await?;

        let session_id = uuid::Uuid::new_v4().to_string();
        let created_ms = now_ms();
        let job = TransferJob {
            id: session_id.clone(),
            direction: "send".to_string(),
            peer_device_id: peer_identity.device_id.clone(),
            peer_name: peer_identity.name.clone(),
            status: "waiting".to_string(),
            phase: "pairing".to_string(),
            total_bytes,
            transferred_bytes: 0,
            total_items: item_count,
            completed_items: 0,
            current_item: None,
            destination: None,
            error: None,
            error_code: None,
            paused: false,
            created_ms,
            updated_ms: created_ms,
        };
        let control = Arc::new(TransferControl::default());
        let (confirm_tx, confirm_rx) = oneshot::channel::<Result<(), String>>();
        {
            self.inner
                .controls
                .lock()
                .insert(session_id.clone(), control.clone());
            self.inner.senders.lock().insert(
                session_id.clone(),
                SenderEntry {
                    derived_code: receiver_code.clone(),
                    confirm_tx: Some(confirm_tx),
                },
            );
            insert_job(&self.inner, &job);
        }
        let inner = Arc::clone(&self.inner);
        let sender_code = self.inner.identity.code.clone();
        let task_session = session_id.clone();
        tokio::spawn(async move {
            sender_task(
                inner,
                stream,
                task_session,
                manifest,
                receiver_code,
                server_nonce,
                control,
                sender_code,
                confirm_rx,
            )
            .await;
        });
        Ok(SenderSession {
            id: session_id,
            receiver_device_id: peer_identity.device_id,
            receiver_name: peer_identity.name,
            receiver_platform: peer_identity.platform,
            item_count,
            total_bytes,
            created_ms,
        })
    }

    pub fn confirm_sender_code(&self, session_id: &str, code: &str) -> Result<(), KestrelError> {
        let entry = self.inner.senders.lock().remove(session_id);
        let Some(entry) = entry else {
            return Err(KestrelError::not_found(
                "That Nearby Transfer pairing session is no longer active.",
            ));
        };
        let Some(normalized) = crate::normalize_pairing_code(code) else {
            if let Some(tx) = entry.confirm_tx {
                let _ = tx.send(Err(
                    "Enter the 6-digit code displayed on the receiving device.".to_string(),
                ));
            }
            return Err(KestrelError::new(
                ErrorCode::PairingFailed,
                "Enter the 6-digit code displayed on the receiving device.",
            ));
        };
        if normalized != entry.derived_code {
            if let Some(tx) = entry.confirm_tx {
                let _ = tx.send(Err(
                    "The pairing code did not match the code shown on the receiver.".to_string(),
                ));
            }
            return Err(KestrelError::new(
                ErrorCode::PairingFailed,
                "The pairing code did not match the code shown on the receiver.",
            ));
        }
        if let Some(tx) = entry.confirm_tx {
            let _ = tx.send(Ok(()));
        }
        Ok(())
    }

    /// Returns the TLS certificate fingerprint of a waiting incoming offer.
    pub fn incoming_fingerprint(&self, pairing_id: &str) -> Option<String> {
        self.inner
            .incoming_fingerprints
            .lock()
            .get(pairing_id)
            .cloned()
    }

    pub fn respond_incoming(
        &self,
        pairing_id: &str,
        decision: IncomingDecision,
    ) -> Result<(), KestrelError> {
        let responder = self.inner.incoming.lock().remove(pairing_id);
        self.inner.incoming_fingerprints.lock().remove(pairing_id);
        let Some(responder) = responder else {
            return Err(KestrelError::not_found(
                "That incoming Nearby Transfer request is no longer waiting.",
            ));
        };
        responder.send(decision).map_err(|_| {
            KestrelError::invalid_input(
                "The incoming Nearby Transfer request could not be answered.",
            )
        })
    }

    pub fn cancel_job(&self, job_id: &str) -> Result<(), KestrelError> {
        let status = {
            let jobs = self.inner.jobs.lock();
            let Some(job) = jobs.get(job_id) else {
                return Err(KestrelError::not_found(
                    "That Nearby Transfer job could not be found.",
                ));
            };
            if matches!(
                job.status.as_str(),
                "completed" | "failed" | "cancelled" | "declined"
            ) {
                return Err(KestrelError::invalid_input(
                    "The Nearby Transfer job has already finished.",
                ));
            }
            job.status.clone()
        };
        if let Some(entry) = self.inner.senders.lock().remove(job_id) {
            if let Some(tx) = entry.confirm_tx {
                let _ = tx.send(Err("cancelled".to_string()));
            }
        }
        if let Some(control) = self.inner.controls.lock().get(job_id).cloned() {
            control.cancel();
        } else {
            // No running task (e.g. waiting for a response that never started).
            finish_job(
                &self.inner,
                job_id,
                "cancelled",
                "cancelled",
                Some("The transfer was cancelled.".to_string()),
                Some("CANCELLED".to_string()),
            );
        }
        let _ = status;
        Ok(())
    }

    pub fn set_job_paused(&self, job_id: &str, paused: bool) -> Result<(), KestrelError> {
        let control = {
            let jobs = self.inner.jobs.lock();
            let Some(job) = jobs.get(job_id) else {
                return Err(KestrelError::not_found(
                    "That Nearby Transfer job could not be found.",
                ));
            };
            if !matches!(job.status.as_str(), "transferring" | "paused") {
                return Err(KestrelError::invalid_input(
                    "Only an active transfer can be paused or resumed.",
                ));
            }
            self.inner.controls.lock().get(job_id).cloned()
        };
        let Some(control) = control else {
            return Err(KestrelError::invalid_input(
                "The transfer is no longer active.",
            ));
        };
        control.set_paused(paused);
        update_job(&self.inner, job_id, |job| {
            job.paused = paused;
            if paused {
                if job.status == "transferring" {
                    job.status = "paused".to_string();
                }
            } else if job.status == "paused" {
                job.status = "transferring".to_string();
            }
            if !paused {
                job.phase = "transferring".to_string();
            }
        });
        Ok(())
    }

    pub fn list_jobs(&self) -> Vec<TransferJob> {
        let mut jobs: Vec<TransferJob> = self.inner.jobs.lock().values().cloned().collect();
        jobs.sort_by(|a, b| {
            b.created_ms
                .cmp(&a.created_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        jobs
    }

    pub fn list_incoming_offers(&self) -> Vec<String> {
        self.inner.incoming.lock().keys().cloned().collect()
    }
}

async fn udp_response_loop(inner: Arc<NodeInner>, socket: UdpSocket) {
    let mut buffer = vec![0u8; 4096];
    loop {
        let Ok((length, source)) = socket.recv_from(&mut buffer).await else {
            break;
        };
        let Ok(request) = serde_json::from_slice::<DiscoveryRequest>(&buffer[..length]) else {
            continue;
        };
        if request.magic != DISCOVERY_MAGIC || request.kind != "discover" {
            continue;
        }
        let (config, transfer_port) = {
            let config = inner.config.read().clone();
            let port = {
                let listener = inner.listener.lock();
                listener
                    .as_ref()
                    .map(|state| state.transfer_port)
                    .unwrap_or(config.transfer_port)
            };
            (config, port)
        };
        if !config.discoverable {
            continue;
        }
        let response = DiscoveryResponse {
            magic: DISCOVERY_MAGIC.to_string(),
            kind: "announce".to_string(),
            protocol: PROTOCOL_VERSION,
            nonce: request.nonce,
            device_id: config.device.device_id,
            name: config.device.name,
            platform: config.device.platform,
            transfer_port,
        };
        if let Ok(bytes) = serde_json::to_vec(&response) {
            let _ = socket.send_to(&bytes, source).await;
        }
    }
}

async fn tcp_accept_loop(
    inner: Arc<NodeInner>,
    listener: TcpListener,
    acceptor: tokio_rustls::TlsAcceptor,
) {
    loop {
        match listener.accept().await {
            Ok((socket, address)) => {
                let Ok(permit) = Arc::clone(&inner.incoming_permits).try_acquire_owned() else {
                    // Too many concurrent connection tasks; drop the socket.
                    drop(socket);
                    continue;
                };
                let inner_clone = Arc::clone(&inner);
                let acceptor_clone = acceptor.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let _ = handle_incoming(inner_clone, socket, address, acceptor_clone).await;
                });
            }
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(120)).await;
            }
        }
    }
}

async fn handle_incoming(
    inner: Arc<NodeInner>,
    tcp: TcpStream,
    _address: SocketAddr,
    acceptor: tokio_rustls::TlsAcceptor,
) -> Result<(), KestrelError> {
    let config = inner.config.read().clone();
    let mut stream = match timeout(HANDSHAKE_TIMEOUT, acceptor.accept(tcp)).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(error)) => {
            return Err(network_error(
                "Incoming Nearby Transfer handshake failed.",
                error.to_string(),
            ))
        }
        Err(_) => return Ok(()),
    };
    let (sender_code, sender_fingerprint) = {
        let (_, connection) = stream.get_ref();
        let Some(cert) = connection
            .peer_certificates()
            .and_then(|certs| certs.first())
        else {
            return Ok(());
        };
        let fingerprint = sha256_hex(cert.as_ref());
        (crate::pairing_code(&fingerprint), fingerprint)
    };
    let server_nonce = random_token();
    write_json_frame(
        &mut stream,
        &WireMessage::ServerHello {
            protocol: PROTOCOL_VERSION,
            identity: config.device.clone(),
            nonce: server_nonce.clone(),
        },
    )
    .await?;
    let client_hello: WireMessage =
        match timeout(HANDSHAKE_TIMEOUT, read_json_message(&mut stream)).await {
            Ok(Ok(message)) => message,
            Ok(Err(error)) => {
                send_transfer_error(&mut stream, error.code.as_str(), &error.message).await;
                return Ok(());
            }
            Err(_) => return Ok(()),
        };
    let (protocol, sender_identity) = match client_hello {
        WireMessage::ClientHello {
            protocol, identity, ..
        } => (protocol, identity),
        _ => {
            send_transfer_error(
                &mut stream,
                "INVALID_INPUT",
                "Unexpected pairing greeting from the sender.",
            )
            .await;
            return Ok(());
        }
    };
    if protocol != PROTOCOL_VERSION {
        send_transfer_error(
            &mut stream,
            "PROTOCOL_MISMATCH",
            "The sender uses an incompatible Nearby Transfer version.",
        )
        .await;
        return Ok(());
    }
    let proof_message: WireMessage =
        match timeout(PROOF_TIMEOUT, read_json_message(&mut stream)).await {
            Ok(Ok(message)) => message,
            Ok(Err(_)) => return Ok(()),
            Err(_) => {
                send_transfer_error(&mut stream, "PAIRING_FAILED", "Pairing timed out.").await;
                return Ok(());
            }
        };
    let (proof, offer) = match proof_message {
        WireMessage::ClientProof { proof, offer } => (proof, offer),
        _ => {
            send_transfer_error(&mut stream, "INVALID_INPUT", "Expected a pairing proof.").await;
            return Ok(());
        }
    };
    if proof != proof_for(&inner.identity.code, &server_nonce) {
        send_transfer_error(
            &mut stream,
            "PAIRING_FAILED",
            "The pairing code did not match the receiver's code.",
        )
        .await;
        return Ok(());
    }
    if offer.sender_code != sender_code {
        send_transfer_error(
            &mut stream,
            "PAIRING_FAILED",
            "The sender certificate did not match the declared identity.",
        )
        .await;
        return Ok(());
    }
    if let Err(error) = validate_offer(&offer) {
        send_transfer_error(&mut stream, error.code.as_str(), &error.message).await;
        return Ok(());
    }
    // "Always allow" is pinned to the authenticated TLS certificate
    // fingerprint; the self-declared device id in ClientHello is not trusted.
    let sender_allowed = config
        .allowed_device_ids
        .iter()
        .any(|pinned| pinned.eq_ignore_ascii_case(&sender_fingerprint));
    let pairing_id = uuid::Uuid::new_v4().to_string();
    let created_ms = now_ms();
    let default_destination = config.default_destination.display().to_string();
    let job = TransferJob {
        id: pairing_id.clone(),
        direction: "receive".to_string(),
        peer_device_id: sender_identity.device_id.clone(),
        peer_name: sender_identity.name.clone(),
        status: "waiting".to_string(),
        phase: "offer".to_string(),
        total_bytes: offer.total_bytes,
        transferred_bytes: 0,
        total_items: offer.entries.len(),
        completed_items: 0,
        current_item: None,
        destination: Some(default_destination.clone()),
        error: None,
        error_code: None,
        paused: false,
        created_ms,
        updated_ms: created_ms,
    };
    let control = Arc::new(TransferControl::default());
    inner
        .controls
        .lock()
        .insert(pairing_id.clone(), control.clone());
    insert_job(&inner, &job);

    let decision = if sender_allowed {
        Some(IncomingDecision {
            accept: true,
            destination: None,
        })
    } else {
        let at_capacity = {
            let incoming = inner.incoming.lock();
            incoming.len() >= MAX_PENDING_INCOMING_OFFERS
        };
        if at_capacity {
            send_transfer_error(
                &mut stream,
                "PAIRING_FAILED",
                "Too many pending Nearby Transfer requests.",
            )
            .await;
            finish_job(
                &inner,
                &pairing_id,
                "declined",
                "declined",
                Some("Too many pending Nearby Transfer requests.".to_string()),
                Some("PAIRING_FAILED".to_string()),
            );
            return Ok(());
        }
        let (tx, mut rx) = oneshot::channel::<IncomingDecision>();
        inner.incoming.lock().insert(pairing_id.clone(), tx);
        inner
            .incoming_fingerprints
            .lock()
            .insert(pairing_id.clone(), sender_fingerprint.clone());
        (inner.events)(NearbyEvent::IncomingOffer {
            offer: IncomingOffer {
                pairing_id: pairing_id.clone(),
                sender_device_id: sender_identity.device_id.clone(),
                sender_name: sender_identity.name.clone(),
                sender_platform: sender_identity.platform.clone(),
                sender_code: sender_code.clone(),
                sender_fingerprint: sender_fingerprint.clone(),
                item_count: offer.entries.len(),
                total_bytes: offer.total_bytes,
                entries: offer
                    .entries
                    .iter()
                    .map(|entry| OfferEntry {
                        relative_path: entry.relative_path.clone(),
                        is_dir: entry.is_dir,
                        size: entry.size,
                    })
                    .collect(),
                default_destination: default_destination.clone(),
                created_ms: now_ms(),
            },
        });
        tokio::select! {
            result = &mut rx => result.ok(),
            _ = wait_cancelled(&control) => None,
        }
    };
    let Some(decision) = decision else {
        inner.incoming.lock().remove(&pairing_id);
        inner.incoming_fingerprints.lock().remove(&pairing_id);
        let _ = stream.shutdown().await;
        finish_job(
            &inner,
            &pairing_id,
            "cancelled",
            "cancelled",
            Some("The incoming request was cancelled.".to_string()),
            Some("CANCELLED".to_string()),
        );
        return Ok(());
    };
    if !decision.accept {
        let _ = write_json_frame(&mut stream, &WireMessage::OfferDecision { accept: false }).await;
        (inner.events)(NearbyEvent::IncomingResolved {
            pairing_id: pairing_id.clone(),
        });
        finish_job(
            &inner,
            &pairing_id,
            "declined",
            "declined",
            Some("The incoming transfer was declined.".to_string()),
            Some("DECLINED".to_string()),
        );
        return Ok(());
    }
    let destination_string = decision
        .destination
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| config.default_destination.display().to_string());
    if destination_string.is_empty() {
        send_transfer_error(
            &mut stream,
            "INVALID_INPUT",
            "No destination folder is configured for received files.",
        )
        .await;
        finish_job(
            &inner,
            &pairing_id,
            "failed",
            "failed",
            Some("No destination folder is configured for received files.".to_string()),
            Some("INVALID_INPUT".to_string()),
        );
        return Ok(());
    }
    let destination = PathBuf::from(&destination_string);
    if let Err(error) =
        write_json_frame(&mut stream, &WireMessage::OfferDecision { accept: true }).await
    {
        finish_with_error(&inner, &pairing_id, &error);
        return Ok(());
    }
    update_job(&inner, &pairing_id, |job| {
        job.status = "transferring".to_string();
        job.phase = "receiving".to_string();
        job.destination = Some(destination_string);
    });
    receive_files(inner, stream, pairing_id, destination, control, offer).await;
    Ok(())
}

async fn receive_files(
    inner: Arc<NodeInner>,
    mut stream: ServerStream,
    job_id: String,
    destination: PathBuf,
    control: Arc<TransferControl>,
    offer: OfferManifest,
) {
    if let Err(error) = tokio::fs::create_dir_all(&destination).await {
        let err = KestrelError::from_io(&error, Some(&destination));
        finish_with_error(&inner, &job_id, &err);
        return;
    }
    let entries_by_path = match validate_offer(&offer) {
        Ok(map) => map,
        Err(error) => {
            finish_with_error(&inner, &job_id, &error);
            return;
        }
    };
    let top_names = match plan_top_level_names(&destination, &offer.entries) {
        Ok(map) => map,
        Err(error) => {
            finish_with_error(&inner, &job_id, &error);
            return;
        }
    };
    let mut guard = PartialGuard::new();
    for entry in offer.entries.iter().filter(|entry| entry.is_dir) {
        let Ok(dir) = map_relative_path(&destination, &entry.relative_path, &top_names) else {
            finish_job(
                &inner,
                &job_id,
                "failed",
                "failed",
                Some("The transfer contains an unsafe path.".to_string()),
                Some("INVALID_INPUT".to_string()),
            );
            return;
        };
        if !dir.exists() {
            if let Err(error) = tokio::fs::create_dir_all(&dir).await {
                let err = KestrelError::from_io(&error, Some(&dir));
                finish_with_error(&inner, &job_id, &err);
                return;
            }
            guard.dirs.push(dir);
        }
    }
    let mut transferred = 0u64;
    let mut completed = 0usize;
    let mut current: Option<ReceivingFile> = None;
    let mut current_relative = String::new();
    let mut last_emit = Instant::now();
    loop {
        if control.is_paused() && !control.is_cancelled() && wait_if_paused(&control).await {
            finish_job(
                &inner,
                &job_id,
                "cancelled",
                "cancelled",
                Some("The transfer was cancelled.".to_string()),
                Some("CANCELLED".to_string()),
            );
            return;
        }
        let frame = match read_frame_cancellable(&mut stream, &control).await {
            Ok(frame) => frame,
            Err(error) => {
                finish_with_error(&inner, &job_id, &error);
                return;
            }
        };
        let (kind, payload) = frame;
        let current_remaining = current.as_ref().map(|state| state.remaining);
        if let Some(remaining) = current_remaining {
            if remaining > 0 {
                if kind != FRAME_DATA {
                    finish_job(
                        &inner,
                        &job_id,
                        "failed",
                        "failed",
                        Some("The incoming transfer sent an unexpected frame.".to_string()),
                        Some("INVALID_INPUT".to_string()),
                    );
                    return;
                }
                let state = current.as_mut().expect("checked");
                if payload.len() as u64 > remaining {
                    finish_job(
                        &inner,
                        &job_id,
                        "failed",
                        "failed",
                        Some("The incoming file exceeded its declared size.".to_string()),
                        Some("INVALID_INPUT".to_string()),
                    );
                    return;
                }
                if let Err(error) = state.file.write_all(&payload).await {
                    let err = KestrelError::from_io(&error, Some(&state.part_path));
                    finish_with_error(&inner, &job_id, &err);
                    return;
                }
                state.remaining -= payload.len() as u64;
                transferred += payload.len() as u64;
                if last_emit.elapsed() >= Duration::from_millis(80) {
                    last_emit = Instant::now();
                    update_job(&inner, &job_id, |job| {
                        job.set_progress(transferred, completed, Some(current_relative.clone()));
                    });
                }
                continue;
            }
            if kind != FRAME_JSON {
                finish_job(
                    &inner,
                    &job_id,
                    "failed",
                    "failed",
                    Some("The incoming transfer sent an unexpected frame.".to_string()),
                    Some("INVALID_INPUT".to_string()),
                );
                return;
            }
            let message: WireMessage = match serde_json::from_slice(&payload) {
                Ok(message) => message,
                Err(error) => {
                    finish_with_error(
                        &inner,
                        &job_id,
                        &network_error(
                            "The incoming transfer sent an invalid message.",
                            error.to_string(),
                        ),
                    );
                    return;
                }
            };
            if !matches!(message, WireMessage::FileEnd) {
                finish_job(
                    &inner,
                    &job_id,
                    "failed",
                    "failed",
                    Some("Expected the end of the incoming file.".to_string()),
                    Some("INVALID_INPUT".to_string()),
                );
                return;
            }
            let state = current.take().expect("checked");
            let ReceivingFile {
                final_path,
                part_path,
                mut file,
                modified_ms,
                ..
            } = state;
            if let Err(error) = file.flush().await {
                let err = KestrelError::from_io(&error, Some(&part_path));
                finish_with_error(&inner, &job_id, &err);
                return;
            }
            if let Some(ms) = modified_ms {
                let time = UNIX_EPOCH + Duration::from_millis(ms.max(0) as u64);
                let _ = file.set_modified(time).await;
            }
            drop(file);
            if let Err(error) = tokio::fs::rename(&part_path, &final_path).await {
                let err = KestrelError::from_io(&error, Some(&final_path));
                finish_with_error(&inner, &job_id, &err);
                return;
            }
            guard.files.retain(|path| path != &part_path);
            guard.files.push(final_path);
            completed += 1;
            last_emit = Instant::now();
            update_job(&inner, &job_id, |job| {
                job.set_progress(transferred, completed, Some(current_relative.clone()));
            });
            continue;
        }

        if kind != FRAME_JSON {
            finish_job(
                &inner,
                &job_id,
                "failed",
                "failed",
                Some("The incoming transfer sent an unexpected data frame.".to_string()),
                Some("INVALID_INPUT".to_string()),
            );
            return;
        }
        let message: WireMessage = match serde_json::from_slice(&payload) {
            Ok(message) => message,
            Err(error) => {
                finish_with_error(
                    &inner,
                    &job_id,
                    &network_error(
                        "The incoming transfer sent an invalid message.",
                        error.to_string(),
                    ),
                );
                return;
            }
        };
        match message {
            WireMessage::FileStart {
                relative_path,
                size,
                modified_ms,
            } => {
                let Some(entry) = entries_by_path.get(&relative_path) else {
                    finish_job(
                        &inner,
                        &job_id,
                        "failed",
                        "failed",
                        Some("The incoming transfer referenced an unknown file.".to_string()),
                        Some("INVALID_INPUT".to_string()),
                    );
                    return;
                };
                if entry.is_dir || entry.size != size {
                    finish_job(
                        &inner,
                        &job_id,
                        "failed",
                        "failed",
                        Some("The incoming file did not match the manifest.".to_string()),
                        Some("INVALID_INPUT".to_string()),
                    );
                    return;
                }
                let final_path = match map_relative_path(&destination, &relative_path, &top_names) {
                    Ok(path) => path,
                    Err(error) => {
                        finish_with_error(&inner, &job_id, &error);
                        return;
                    }
                };
                if let Some(parent) = final_path.parent() {
                    if !parent.exists() {
                        if let Err(error) = tokio::fs::create_dir_all(parent).await {
                            let err = KestrelError::from_io(&error, Some(parent));
                            finish_with_error(&inner, &job_id, &err);
                            return;
                        }
                        guard.dirs.push(parent.to_path_buf());
                    }
                }
                let Some(file_name) = final_path.file_name().and_then(|name| name.to_str()) else {
                    finish_job(
                        &inner,
                        &job_id,
                        "failed",
                        "failed",
                        Some("The incoming file name is invalid.".to_string()),
                        Some("INVALID_INPUT".to_string()),
                    );
                    return;
                };
                let part_path = final_path.with_file_name(format!("{file_name}.part"));
                let file = match TokioFile::create(&part_path).await {
                    Ok(file) => file,
                    Err(error) => {
                        let err = KestrelError::from_io(&error, Some(&part_path));
                        finish_with_error(&inner, &job_id, &err);
                        return;
                    }
                };
                guard.files.push(part_path.clone());
                current = Some(ReceivingFile {
                    final_path,
                    part_path,
                    file,
                    remaining: size,
                    modified_ms,
                });
                current_relative = relative_path;
                last_emit = Instant::now();
                update_job(&inner, &job_id, |job| {
                    job.set_progress(transferred, completed, Some(current_relative.clone()));
                });
            }
            WireMessage::TransferComplete => {
                let _ = write_json_frame(&mut stream, &WireMessage::TransferCompleteAck).await;
                guard.armed = false;
                finish_job(&inner, &job_id, "completed", "done", None, None);
                return;
            }
            WireMessage::TransferError { code, message } => {
                finish_job(
                    &inner,
                    &job_id,
                    "failed",
                    "failed",
                    Some(message),
                    Some(code),
                );
                return;
            }
            _ => {
                finish_job(
                    &inner,
                    &job_id,
                    "failed",
                    "failed",
                    Some("The incoming transfer sent an unexpected command.".to_string()),
                    Some("INVALID_INPUT".to_string()),
                );
                return;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn sender_task(
    inner: Arc<NodeInner>,
    mut stream: ClientStream,
    session_id: String,
    manifest: BuiltManifest,
    receiver_code: String,
    server_nonce: String,
    control: Arc<TransferControl>,
    sender_code: String,
    mut confirm_rx: oneshot::Receiver<Result<(), String>>,
) {
    let confirmation: Option<Result<(), String>> = tokio::select! {
        result = &mut confirm_rx => result.ok(),
        _ = wait_cancelled(&control) => None,
    };
    if control.is_cancelled() {
        finish_job(
            &inner,
            &session_id,
            "cancelled",
            "cancelled",
            Some("The transfer was cancelled.".to_string()),
            Some("CANCELLED".to_string()),
        );
        return;
    }
    match confirmation {
        Some(Ok(())) => {}
        Some(Err(message)) if message == "cancelled" => {
            finish_job(
                &inner,
                &session_id,
                "cancelled",
                "cancelled",
                Some("The transfer was cancelled.".to_string()),
                Some("CANCELLED".to_string()),
            );
            return;
        }
        Some(Err(message)) => {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some(message),
                Some("PAIRING_FAILED".to_string()),
            );
            return;
        }
        None => {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some("Pairing was cancelled.".to_string()),
                Some("PAIRING_FAILED".to_string()),
            );
            return;
        }
    }
    let offer = OfferManifest {
        entries: manifest.entries.clone(),
        total_bytes: manifest.total_bytes,
        item_count: manifest.entries.len(),
        sender_code,
    };
    if let Err(error) = write_json_frame(
        &mut stream,
        &WireMessage::ClientProof {
            proof: proof_for(&receiver_code, &server_nonce),
            offer,
        },
    )
    .await
    {
        finish_with_error(&inner, &session_id, &error);
        return;
    }
    let decision = match read_message_cancellable(&mut stream, &control).await {
        Ok(message) => message,
        Err(error) => {
            finish_with_error(&inner, &session_id, &error);
            return;
        }
    };
    match decision {
        WireMessage::OfferDecision { accept: true } => {}
        WireMessage::OfferDecision { accept: false } => {
            finish_job(
                &inner,
                &session_id,
                "declined",
                "declined",
                Some("The receiver declined the transfer.".to_string()),
                Some("DECLINED".to_string()),
            );
            return;
        }
        WireMessage::TransferError { code, message } => {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some(message),
                Some(code),
            );
            return;
        }
        _ => {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some("The receiver sent an unexpected response.".to_string()),
                Some("INVALID_INPUT".to_string()),
            );
            return;
        }
    }
    update_job(&inner, &session_id, |job| {
        job.status = "transferring".to_string();
        job.phase = "sending".to_string();
    });
    let mut sent_bytes = 0u64;
    let mut last_emit = Instant::now();
    for (completed, entry) in manifest
        .entries
        .iter()
        .filter(|entry| !entry.is_dir)
        .enumerate()
    {
        if wait_if_paused(&control).await {
            finish_job(
                &inner,
                &session_id,
                "cancelled",
                "cancelled",
                Some("The transfer was cancelled.".to_string()),
                Some("CANCELLED".to_string()),
            );
            return;
        }
        let Some(source) = manifest.sources.get(&entry.relative_path) else {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some("A source file is missing for the transfer.".to_string()),
                Some("NOT_FOUND".to_string()),
            );
            return;
        };
        let mut file = match TokioFile::open(source).await {
            Ok(file) => file,
            Err(error) => {
                let err = KestrelError::from_io(&error, Some(source));
                finish_with_error(&inner, &session_id, &err);
                return;
            }
        };
        if let Err(error) = write_json_frame(
            &mut stream,
            &WireMessage::FileStart {
                relative_path: entry.relative_path.clone(),
                size: entry.size,
                modified_ms: entry.modified_ms,
            },
        )
        .await
        {
            finish_with_error(&inner, &session_id, &error);
            return;
        }
        update_job(&inner, &session_id, |job| {
            job.set_progress(sent_bytes, completed, Some(entry.relative_path.clone()));
        });
        let mut remaining = entry.size;
        let mut buffer = vec![0u8; CHUNK_SIZE];
        while remaining > 0 {
            if wait_if_paused(&control).await {
                finish_job(
                    &inner,
                    &session_id,
                    "cancelled",
                    "cancelled",
                    Some("The transfer was cancelled.".to_string()),
                    Some("CANCELLED".to_string()),
                );
                return;
            }
            let want = (remaining.min(CHUNK_SIZE as u64)) as usize;
            let read = match file.read(&mut buffer[..want]).await {
                Ok(read) => read,
                Err(error) => {
                    let err = KestrelError::from_io(&error, Some(source));
                    finish_with_error(&inner, &session_id, &err);
                    return;
                }
            };
            if read == 0 {
                finish_job(
                    &inner,
                    &session_id,
                    "failed",
                    "failed",
                    Some("The source file changed while it was being sent.".to_string()),
                    Some("INVALID_INPUT".to_string()),
                );
                return;
            }
            let write_result: Result<(), KestrelError> = tokio::select! {
                result = write_data_frame(&mut stream, &buffer[..read]) => result,
                _ = wait_cancelled(&control) => Err(KestrelError::cancelled()),
            };
            if let Err(error) = write_result {
                finish_with_error(&inner, &session_id, &error);
                return;
            }
            remaining -= read as u64;
            sent_bytes += read as u64;
            if last_emit.elapsed() >= Duration::from_millis(80) {
                last_emit = Instant::now();
                update_job(&inner, &session_id, |job| {
                    job.set_progress(sent_bytes, completed, Some(entry.relative_path.clone()));
                });
            }
        }
        if let Err(error) = write_json_frame(&mut stream, &WireMessage::FileEnd).await {
            finish_with_error(&inner, &session_id, &error);
            return;
        }
        last_emit = Instant::now();
        update_job(&inner, &session_id, |job| {
            job.set_progress(sent_bytes, completed + 1, Some(entry.relative_path.clone()));
        });
    }
    let complete_result: Result<(), KestrelError> = tokio::select! {
        result = write_json_frame(&mut stream, &WireMessage::TransferComplete) => result,
        _ = wait_cancelled(&control) => Err(KestrelError::cancelled()),
    };
    if let Err(error) = complete_result {
        finish_with_error(&inner, &session_id, &error);
        return;
    }
    let ack: Result<WireMessage, KestrelError> = tokio::select! {
        result = timeout(ACK_TIMEOUT, read_json_message::<_, WireMessage>(&mut stream)) => match result {
            Ok(message) => message,
            Err(_) => Err(network_error("The receiver did not acknowledge the transfer.", "timed out")),
        },
        _ = wait_cancelled(&control) => Err(KestrelError::cancelled()),
    };
    match ack {
        Ok(WireMessage::TransferCompleteAck) => {
            finish_job(&inner, &session_id, "completed", "done", None, None);
        }
        Ok(WireMessage::TransferError { code, message }) => {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some(message),
                Some(code),
            );
        }
        Ok(_) => {
            finish_job(
                &inner,
                &session_id,
                "failed",
                "failed",
                Some("The receiver sent an unexpected acknowledgement.".to_string()),
                Some("INVALID_INPUT".to_string()),
            );
        }
        Err(error) => {
            finish_with_error(&inner, &session_id, &error);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::write_json_frame as test_write_json;
    use crate::{format_pairing_code, IncomingDecision};
    use std::fs;
    use std::path::Path;
    use std::time::SystemTime;
    use tempfile::TempDir;

    fn collector() -> (EventSink, Arc<Mutex<Vec<NearbyEvent>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink_events = Arc::clone(&events);
        let sink: EventSink = Arc::new(move |event| {
            sink_events.lock().push(event);
        });
        (sink, events)
    }

    fn free_udp_port() -> u16 {
        let socket = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind udp");
        socket.local_addr().expect("addr").port()
    }

    fn identity(id: &str, name: &str, platform: &str) -> DeviceIdentity {
        DeviceIdentity {
            device_id: id.to_string(),
            name: name.to_string(),
            platform: platform.to_string(),
        }
    }

    async fn make_nodes(
        dest: &std::path::Path,
    ) -> (NearbyNode, NearbyNode, Arc<Mutex<Vec<NearbyEvent>>>, u16) {
        let (sender_events, _) = collector();
        let (receiver_events, receiver_log) = collector();
        let sender = NearbyNode::new(
            identity("device-a", "Sender Laptop", "linux"),
            sender_events,
        )
        .unwrap();
        let receiver = NearbyNode::new(
            identity("device-b", "Receiver PC", "windows"),
            receiver_events,
        )
        .unwrap();
        let discovery_port = free_udp_port();
        receiver
            .configure(NearbyConfig {
                device: identity("device-b", "Receiver PC", "windows"),
                discoverable: true,
                discovery_port,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: None,
                default_destination: dest.to_path_buf(),
                allowed_device_ids: Vec::new(),
            })
            .await
            .unwrap();
        sender
            .configure(NearbyConfig {
                device: identity("device-a", "Sender Laptop", "linux"),
                discoverable: false,
                discovery_port,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: Some(format!("127.0.0.1:{discovery_port}")),
                default_destination: dest.to_path_buf(),
                allowed_device_ids: Vec::new(),
            })
            .await
            .unwrap();
        (sender, receiver, receiver_log, discovery_port)
    }

    async fn wait_job<F: Fn(&TransferJob) -> bool>(
        node: &NearbyNode,
        job_id: &str,
        predicate: F,
        label: &str,
    ) -> TransferJob {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(job) = node.list_jobs().into_iter().find(|job| job.id == job_id) {
                assert!(
                    job.status != "failed" || predicate(&job),
                    "{label}: job failed unexpectedly: {job:?}"
                );
                if predicate(&job) {
                    return job;
                }
            }
            assert!(
                Instant::now() < deadline,
                "{label}: timed out waiting for job {job_id}"
            );
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    }

    async fn wait_offer(
        log: &Arc<Mutex<Vec<NearbyEvent>>>,
        receiver: &NearbyNode,
    ) -> IncomingOffer {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let offers: Vec<IncomingOffer> = log
                .lock()
                .iter()
                .filter_map(|event| match event {
                    NearbyEvent::IncomingOffer { offer } => Some(offer.clone()),
                    _ => None,
                })
                .collect();
            let newest = offers.last().cloned();
            if let Some(offer) = newest {
                if receiver.list_incoming_offers().contains(&offer.pairing_id) {
                    return offer;
                }
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for incoming offer"
            );
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    }

    fn collect_files(root: &Path) -> Vec<String> {
        let mut out = Vec::new();
        fn walk(dir: &Path, root: &Path, out: &mut Vec<String>) {
            let Ok(entries) = fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, root, out);
                } else {
                    out.push(
                        path.strip_prefix(root)
                            .unwrap_or(&path)
                            .to_string_lossy()
                            .replace('\\', "/"),
                    );
                }
            }
        }
        if root.exists() {
            walk(root, root, &mut out);
        }
        out.sort();
        out
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn discovery_folder_transfer_and_metadata() {
        let source_dir = TempDir::new().unwrap();
        let dest_dir = TempDir::new().unwrap();
        let album = source_dir.path().join("Album");
        fs::create_dir_all(album.join("Nested")).unwrap();
        fs::write(album.join("one.txt"), b"hello nearby").unwrap();
        let nested = album.join("Nested/two.bin");
        fs::write(&nested, vec![7u8; 128 * 1024]).unwrap();
        let old_time = SystemTime::now() - Duration::from_secs(86_400);
        fs::File::options()
            .write(true)
            .open(&nested)
            .unwrap()
            .set_modified(old_time)
            .unwrap();

        let (sender, receiver, receiver_log, _) = make_nodes(dest_dir.path()).await;
        let status = receiver.status();
        assert!(status.discoverable);
        assert_eq!(status.pairing_code.len(), 6);

        let devices = sender.discover(500).await.unwrap();
        assert_eq!(devices.len(), 1);
        let device = &devices[0];
        assert_eq!(device.device_id, "device-b");
        assert_eq!(device.name, "Receiver PC");
        assert_eq!(device.protocol_version, PROTOCOL_VERSION);
        assert!(device.port > 0);

        let session = sender
            .begin_send(device.clone(), vec![album.to_string_lossy().to_string()])
            .await
            .unwrap();
        assert_eq!(session.receiver_name, "Receiver PC");
        assert_eq!(session.item_count, 4);
        assert_eq!(session.total_bytes, 12 + 128 * 1024);
        let receiver_code = format_pairing_code(&status.pairing_code);
        sender
            .confirm_sender_code(&session.id, &receiver_code)
            .unwrap();

        let offer = wait_offer(&receiver_log, &receiver).await;
        assert_eq!(offer.sender_name, "Sender Laptop");
        assert_eq!(offer.sender_device_id, "device-a");
        assert_eq!(offer.item_count, 4);
        assert_eq!(offer.total_bytes, 12 + 128 * 1024);
        assert_eq!(offer.sender_code.len(), 6);
        assert_eq!(
            request_pairing_code(&receiver.fingerprint()),
            status.pairing_code
        );

        receiver
            .respond_incoming(
                &offer.pairing_id,
                IncomingDecision {
                    accept: true,
                    destination: Some(dest_dir.path().to_string_lossy().to_string()),
                },
            )
            .unwrap();
        let sender_job = wait_job(
            &sender,
            &session.id,
            |job| job.status == "completed",
            "sender",
        )
        .await;
        let receiver_job = wait_job(
            &receiver,
            &offer.pairing_id,
            |job| job.status == "completed",
            "receiver",
        )
        .await;
        assert_eq!(sender_job.transferred_bytes, 12 + 128 * 1024);
        assert_eq!(receiver_job.completed_items, receiver_job.total_items);

        let copied = dest_dir.path().join("Album/Nested/two.bin");
        assert_eq!(fs::read(&copied).unwrap(), vec![7u8; 128 * 1024]);
        assert_eq!(
            fs::read(dest_dir.path().join("Album/one.txt")).unwrap(),
            b"hello nearby"
        );
        let modified = fs::metadata(&copied).unwrap().modified().unwrap();
        let delta = modified
            .duration_since(old_time)
            .or_else(|_| old_time.duration_since(modified))
            .unwrap();
        assert!(delta < Duration::from_secs(2), "mtime should be preserved");
        let files = collect_files(dest_dir.path());
        assert!(files.iter().all(|path| !path.ends_with(".part")));
        assert_eq!(files.len(), 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn wrong_pairing_code_and_decline_fail_cleanly() {
        let source_dir = TempDir::new().unwrap();
        let dest_dir = TempDir::new().unwrap();
        let file = source_dir.path().join("report.txt");
        fs::write(&file, b"secret").unwrap();
        let (sender, receiver, receiver_log, _) = make_nodes(dest_dir.path()).await;
        let device = sender.discover(400).await.unwrap().remove(0);
        let code = receiver.status().pairing_code;
        let wrong = if code == "000000" { "111111" } else { "000000" };
        let session = sender
            .begin_send(device.clone(), vec![file.to_string_lossy().to_string()])
            .await
            .unwrap();
        let error = sender.confirm_sender_code(&session.id, wrong).unwrap_err();
        assert_eq!(error.code, ErrorCode::PairingFailed);
        let failed = wait_job(
            &sender,
            &session.id,
            |job| job.status == "failed",
            "wrong-code",
        )
        .await;
        assert_eq!(failed.error_code.as_deref(), Some("PAIRING_FAILED"));
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(!receiver_log
            .lock()
            .iter()
            .any(|event| matches!(event, NearbyEvent::IncomingOffer { .. })));

        let session = sender
            .begin_send(device, vec![file.to_string_lossy().to_string()])
            .await
            .unwrap();
        sender
            .confirm_sender_code(&session.id, &format_pairing_code(&code))
            .unwrap();
        let offer = wait_offer(&receiver_log, &receiver).await;
        receiver
            .respond_incoming(
                &offer.pairing_id,
                IncomingDecision {
                    accept: false,
                    destination: None,
                },
            )
            .unwrap();
        let declined = wait_job(
            &sender,
            &session.id,
            |job| job.status == "declined",
            "decline",
        )
        .await;
        assert_eq!(declined.error_code.as_deref(), Some("DECLINED"));
        assert!(collect_files(dest_dir.path()).is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn pause_resume_and_cancel_cleanup_partial_files() {
        let source_dir = TempDir::new().unwrap();
        let dest_dir = TempDir::new().unwrap();
        let big = source_dir.path().join("big.bin");
        fs::write(&big, vec![3u8; 16 * 1024 * 1024]).unwrap();
        let extra = source_dir.path().join("extra.txt");
        fs::write(&extra, b"extra").unwrap();
        let (sender, receiver, receiver_log, _) = make_nodes(dest_dir.path()).await;
        let device = sender.discover(400).await.unwrap().remove(0);
        let code = receiver.status().pairing_code;
        let session = sender
            .begin_send(
                device.clone(),
                vec![
                    big.to_string_lossy().to_string(),
                    extra.to_string_lossy().to_string(),
                ],
            )
            .await
            .unwrap();
        sender
            .confirm_sender_code(&session.id, &format_pairing_code(&code))
            .unwrap();
        let offer = wait_offer(&receiver_log, &receiver).await;

        // First run: accept, pause, resume and complete.
        receiver
            .respond_incoming(
                &offer.pairing_id,
                IncomingDecision {
                    accept: true,
                    destination: Some(dest_dir.path().to_string_lossy().to_string()),
                },
            )
            .unwrap();
        wait_job(
            &sender,
            &session.id,
            |job| job.status == "transferring",
            "transferring",
        )
        .await;
        sender.set_job_paused(&session.id, true).unwrap();
        let paused = wait_job(&sender, &session.id, |job| job.paused, "paused").await;
        assert_eq!(paused.status, "paused");
        let bytes_at_pause = paused.transferred_bytes;
        tokio::time::sleep(Duration::from_millis(120)).await;
        let still_paused = sender
            .list_jobs()
            .into_iter()
            .find(|job| job.id == session.id)
            .unwrap();
        assert_eq!(still_paused.transferred_bytes, bytes_at_pause);
        sender.set_job_paused(&session.id, false).unwrap();
        wait_job(
            &sender,
            &session.id,
            |job| job.status == "completed",
            "resumed sender",
        )
        .await;
        wait_job(
            &receiver,
            &offer.pairing_id,
            |job| job.status == "completed",
            "resumed receiver",
        )
        .await;
        assert_eq!(
            fs::read(dest_dir.path().join("big.bin")).unwrap().len(),
            16 * 1024 * 1024
        );
        assert_eq!(
            fs::read(dest_dir.path().join("extra.txt")).unwrap(),
            b"extra"
        );

        // Second run into a fresh destination: cancel mid-transfer and verify
        // the receiver deletes `.part` and already-written files.
        let dest2 = TempDir::new().unwrap();
        let session2 = sender
            .begin_send(device, vec![big.to_string_lossy().to_string()])
            .await
            .unwrap();
        sender
            .confirm_sender_code(&session2.id, &format_pairing_code(&code))
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        let latest_offer = wait_offer(&receiver_log, &receiver).await;
        assert_ne!(latest_offer.pairing_id, offer.pairing_id);
        receiver
            .respond_incoming(
                &latest_offer.pairing_id,
                IncomingDecision {
                    accept: true,
                    destination: Some(dest2.path().to_string_lossy().to_string()),
                },
            )
            .unwrap();
        wait_job(
            &receiver,
            &latest_offer.pairing_id,
            |job| job.status == "transferring",
            "receive2",
        )
        .await;
        receiver.cancel_job(&latest_offer.pairing_id).unwrap();
        let cancelled = wait_job(
            &receiver,
            &latest_offer.pairing_id,
            |job| job.status == "cancelled",
            "cancelled receiver",
        )
        .await;
        assert_eq!(cancelled.error_code.as_deref(), Some("CANCELLED"));
        let _ = wait_job(
            &sender,
            &session2.id,
            |job| matches!(job.status.as_str(), "failed" | "cancelled" | "completed"),
            "sender after cancel",
        )
        .await;
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(
            collect_files(dest2.path()).is_empty(),
            "cancelled receive must not leave files or .part leftovers: {:?}",
            collect_files(dest2.path())
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn protocol_mismatch_is_rejected_and_always_allow_skips_prompt() {
        // Raw server replying with an incompatible protocol version.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let tls = TlsIdentity::generate().unwrap();
        let acceptor = tls.acceptor().unwrap();
        tokio::spawn(async move {
            if let Ok((socket, _)) = listener.accept().await {
                if let Ok(mut stream) = acceptor.accept(socket).await {
                    let _ = test_write_json(
                        &mut stream,
                        &WireMessage::ServerHello {
                            protocol: 99,
                            identity: DeviceIdentity {
                                device_id: "future".into(),
                                name: "Future Device".into(),
                                platform: "linux".into(),
                            },
                            nonce: "nonce".into(),
                        },
                    )
                    .await;
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
        });
        let (events, _) = collector();
        let sender = NearbyNode::new(identity("device-a", "Sender", "linux"), events).unwrap();
        sender
            .configure(NearbyConfig {
                device: identity("device-a", "Sender", "linux"),
                discoverable: false,
                discovery_port: 0,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: None,
                default_destination: PathBuf::new(),
                allowed_device_ids: Vec::new(),
            })
            .await
            .unwrap();
        let mismatch_dir = TempDir::new().unwrap();
        let mismatch_file = mismatch_dir.path().join("probe.txt");
        fs::write(&mismatch_file, b"probe").unwrap();
        let error = sender
            .begin_send(
                DiscoveredDevice {
                    device_id: "future".into(),
                    name: "Future Device".into(),
                    platform: "linux".into(),
                    address: "127.0.0.1".into(),
                    port,
                    protocol_version: PROTOCOL_VERSION,
                },
                vec![mismatch_file.to_string_lossy().to_string()],
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::ProtocolMismatch);

        // Always-allow auto-accepts without an incoming offer prompt.
        let source_dir = TempDir::new().unwrap();
        let dest_dir = TempDir::new().unwrap();
        let file = source_dir.path().join("auto.txt");
        fs::write(&file, b"auto accepted").unwrap();
        let (sender_events, _) = collector();
        let (receiver_events, receiver_log) = collector();
        let sender =
            NearbyNode::new(identity("device-a", "Sender", "linux"), sender_events).unwrap();
        let receiver =
            NearbyNode::new(identity("device-b", "Receiver", "windows"), receiver_events).unwrap();
        let discovery_port = free_udp_port();
        receiver
            .configure(NearbyConfig {
                device: identity("device-b", "Receiver", "windows"),
                discoverable: true,
                discovery_port,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: None,
                default_destination: dest_dir.path().to_path_buf(),
                // Trusted-device pinning uses the TLS certificate fingerprint,
                // never the self-declared device id.
                allowed_device_ids: vec![sender.fingerprint()],
            })
            .await
            .unwrap();
        sender
            .configure(NearbyConfig {
                device: identity("device-a", "Sender", "linux"),
                discoverable: false,
                discovery_port,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: Some(format!("127.0.0.1:{discovery_port}")),
                default_destination: PathBuf::new(),
                allowed_device_ids: Vec::new(),
            })
            .await
            .unwrap();
        let device = sender.discover(400).await.unwrap().remove(0);
        let session = sender
            .begin_send(device, vec![file.to_string_lossy().to_string()])
            .await
            .unwrap();
        sender
            .confirm_sender_code(
                &session.id,
                &format_pairing_code(&receiver.status().pairing_code),
            )
            .unwrap();
        wait_job(
            &sender,
            &session.id,
            |job| job.status == "completed",
            "auto sender",
        )
        .await;
        let job = receiver
            .list_jobs()
            .into_iter()
            .find(|job| job.status == "completed")
            .expect("auto receiver completed");
        assert_eq!(
            fs::read(dest_dir.path().join("auto.txt")).unwrap(),
            b"auto accepted"
        );
        assert!(job.id != session.id);
        assert!(!receiver_log
            .lock()
            .iter()
            .any(|event| matches!(event, NearbyEvent::IncomingOffer { .. })));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn always_allow_requires_matching_tls_certificate_not_device_id() {
        let source_dir = TempDir::new().unwrap();
        let dest_dir = TempDir::new().unwrap();
        let file = source_dir.path().join("spoof.txt");
        fs::write(&file, b"spoofed payload").unwrap();

        let (legit_events, _) = collector();
        let legit_sender =
            NearbyNode::new(identity("device-a", "Legit Sender", "linux"), legit_events).unwrap();
        let (receiver_events, receiver_log) = collector();
        let receiver =
            NearbyNode::new(identity("device-b", "Receiver", "windows"), receiver_events).unwrap();
        let discovery_port = free_udp_port();
        receiver
            .configure(NearbyConfig {
                device: identity("device-b", "Receiver", "windows"),
                discoverable: true,
                discovery_port,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: None,
                default_destination: dest_dir.path().to_path_buf(),
                allowed_device_ids: vec![legit_sender.fingerprint()],
            })
            .await
            .unwrap();

        // An attacker claims the already-allowlisted device id ("device-a")
        // but presents a different TLS certificate.
        let (attacker_events, _) = collector();
        let attacker = NearbyNode::new(
            identity("device-a", "Legit Sender", "linux"),
            attacker_events,
        )
        .unwrap();
        assert_ne!(attacker.fingerprint(), legit_sender.fingerprint());
        attacker
            .configure(NearbyConfig {
                device: identity("device-a", "Legit Sender", "linux"),
                discoverable: false,
                discovery_port,
                transfer_port: 0,
                bind_host: "127.0.0.1".to_string(),
                discovery_target: Some(format!("127.0.0.1:{discovery_port}")),
                default_destination: PathBuf::new(),
                allowed_device_ids: Vec::new(),
            })
            .await
            .unwrap();
        let device = attacker.discover(400).await.unwrap().remove(0);
        let session = attacker
            .begin_send(device, vec![file.to_string_lossy().to_string()])
            .await
            .unwrap();
        attacker
            .confirm_sender_code(
                &session.id,
                &format_pairing_code(&receiver.status().pairing_code),
            )
            .unwrap();

        // The receiver must prompt instead of auto-accepting the spoofed sender.
        let offer = wait_offer(&receiver_log, &receiver).await;
        assert_eq!(offer.sender_device_id, "device-a");
        assert_eq!(offer.sender_fingerprint, attacker.fingerprint());
        assert_eq!(
            receiver.incoming_fingerprint(&offer.pairing_id),
            Some(attacker.fingerprint())
        );
        receiver
            .respond_incoming(
                &offer.pairing_id,
                IncomingDecision {
                    accept: false,
                    destination: None,
                },
            )
            .unwrap();
        assert!(receiver.incoming_fingerprint(&offer.pairing_id).is_none());
        let _ = wait_job(
            &attacker,
            &session.id,
            |job| {
                matches!(
                    job.status.as_str(),
                    "declined" | "failed" | "cancelled" | "completed"
                )
            },
            "spoof sender",
        )
        .await;
        assert!(
            collect_files(dest_dir.path()).is_empty(),
            "spoofed offer must not write files: {:?}",
            collect_files(dest_dir.path())
        );
    }

    #[test]
    fn persisted_tls_identity_round_trips_with_stable_fingerprint() {
        let tls = crate::generate_tls_identity().unwrap();
        let (events_a, _) = collector();
        let first = NearbyNode::new_with_tls(
            identity("device-persist", "Persist", "linux"),
            tls.clone(),
            events_a,
        )
        .unwrap();
        let (events_b, _) = collector();
        let second = NearbyNode::new_with_tls(
            identity("device-persist", "Persist", "linux"),
            tls,
            events_b,
        )
        .unwrap();
        assert_eq!(first.fingerprint(), second.fingerprint());
        assert_eq!(first.pairing_code(), second.pairing_code());
        // Invalid persisted identities are rejected instead of panicking.
        let (events_c, _) = collector();
        assert!(NearbyNode::new_with_tls(
            identity("device-bad", "Bad", "linux"),
            NearbyTlsIdentity {
                cert_der: Vec::new(),
                key_der: Vec::new(),
            },
            events_c,
        )
        .is_err());
    }

    fn request_pairing_code(fingerprint: &str) -> String {
        crate::pairing_code(fingerprint)
    }

    #[tokio::test]
    async fn discoverable_off_holds_no_listeners_and_turning_off_releases_them() {
        let dir = TempDir::new().unwrap();
        let (events, _) = collector();
        let node = NearbyNode::new(identity("device-off", "Off PC", "windows"), events).unwrap();
        let base = NearbyConfig {
            device: identity("device-off", "Off PC", "windows"),
            discoverable: false,
            discovery_port: 0,
            transfer_port: 0,
            bind_host: "127.0.0.1".to_string(),
            discovery_target: None,
            default_destination: dir.path().to_path_buf(),
            allowed_device_ids: Vec::new(),
        };

        // Default/off configuration binds nothing: no UDP/TCP listener exists.
        node.configure(base.clone()).await.unwrap();
        assert!(node.inner.listener.lock().is_none());
        assert!(!node.status().discoverable);

        // Turning Discoverable on starts both listeners.
        let mut enabled = base.clone();
        enabled.discoverable = true;
        node.configure(enabled).await.unwrap();
        let listener_ports = {
            let guard = node.inner.listener.lock();
            let state = guard
                .as_ref()
                .expect("discoverable node must bind listeners");
            assert_ne!(state.discovery_port, 0);
            assert_ne!(state.transfer_port, 0);
            (state.discovery_port, state.transfer_port)
        };
        assert!(node.status().discoverable);
        assert_eq!(node.status().discovery_port, listener_ports.0);
        assert_eq!(node.status().transfer_port, listener_ports.1);

        // Turning Discoverable back off aborts tasks and drops the listeners so
        // both ports can be bound again immediately.
        node.configure(base).await.unwrap();
        assert!(node.inner.listener.lock().is_none());
        tokio::time::sleep(Duration::from_millis(80)).await;
        let udp = std::net::UdpSocket::bind(("127.0.0.1", listener_ports.0));
        let tcp = std::net::TcpListener::bind(("127.0.0.1", listener_ports.1));
        assert!(
            udp.is_ok(),
            "UDP discovery port stayed bound after disabling: {udp:?}"
        );
        assert!(
            tcp.is_ok(),
            "TCP transfer port stayed bound after disabling: {tcp:?}"
        );
    }

    #[test]
    fn retained_jobs_are_capped_without_dropping_active_transfers() {
        let mut jobs = HashMap::new();
        let make_job = |id: &str, status: &str, updated_ms: i64| TransferJob {
            id: id.to_string(),
            direction: "send".to_string(),
            peer_device_id: "peer".to_string(),
            peer_name: "Peer".to_string(),
            status: status.to_string(),
            phase: status.to_string(),
            total_bytes: 0,
            transferred_bytes: 0,
            total_items: 0,
            completed_items: 0,
            current_item: None,
            destination: None,
            error: None,
            error_code: None,
            paused: false,
            created_ms: updated_ms,
            updated_ms,
        };
        jobs.insert("active".to_string(), make_job("active", "transferring", 1));
        for index in 0..(MAX_RETAINED_JOBS + 10) {
            let id = format!("done-{index}");
            jobs.insert(id.clone(), make_job(&id, "completed", index as i64));
        }
        prune_retained_jobs(&mut jobs);
        assert_eq!(jobs.len(), MAX_RETAINED_JOBS);
        assert!(jobs.contains_key("active"));
        assert!(!jobs.contains_key("done-0"));
        assert!(jobs.contains_key(&format!("done-{}", MAX_RETAINED_JOBS + 9)));
    }

    #[test]
    fn partial_guard_removes_files_and_dirs_on_drop() {
        let dir = TempDir::new().unwrap();
        let created_dir = dir.path().join("Created");
        fs::create_dir_all(&created_dir).unwrap();
        let part = created_dir.join("file.bin.part");
        let completed = created_dir.join("done.txt");
        fs::write(&part, b"partial").unwrap();
        fs::write(&completed, b"done").unwrap();
        {
            let _guard = PartialGuard {
                files: vec![part.clone(), completed.clone()],
                dirs: vec![created_dir.clone()],
                armed: true,
            };
        }
        assert!(!part.exists());
        assert!(!completed.exists());
        assert!(!created_dir.exists());
    }
}
