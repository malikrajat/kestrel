//! Parent-side client for the out-of-process read helper. Serves bounded
//! block callbacks from the caller's [`BlockDevice`](crate::block::BlockDevice)
//! and exposes the helper's filesystem operations through [`VolumeFs`].

use super::helper_proto::{
    enforce_line_limit, HelperMetadata, HelperRequest, HelperResponse, HelperToParent,
    HelperVolumeInfo, HelperVolumeSelector, ParentToHelper, HELPER_PROTOCOL_VERSION,
    MAX_HELPER_BLOCK_READ, MAX_HELPER_FILE_READ, MAX_HELPER_LINE_BYTES,
};
use super::{
    FsCapabilities, VolumeEntry, VolumeFs, VolumeFsError, VolumeInfo, VolumeItemKind,
    VolumeMetadata, VolumeReadAt,
};
use crate::block::{BlockDevice, VolumeError};
use crate::types::FsKind;
use base64::Engine;
use parking_lot::Mutex;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

pub const DEFAULT_HELPER_TIMEOUT: Duration = Duration::from_secs(30);

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// Launch description for a helper executable. The helper reads protocol
/// messages over stdin/stdout; no device/image paths are passed on argv.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelperCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl HelperCommand {
    pub fn same_executable(program: PathBuf, flag: &str) -> Self {
        Self {
            program,
            args: vec![flag.to_string()],
        }
    }

    pub fn new(program: impl Into<PathBuf>, args: Vec<String>) -> Self {
        Self {
            program: program.into(),
            args,
        }
    }
}

/// Resolves the helper from `KESTREL_VOLUME_HELPER` or a sibling executable.
pub fn default_helper_command() -> Option<HelperCommand> {
    if let Some(raw) = std::env::var_os("KESTREL_VOLUME_HELPER") {
        if !raw.is_empty() {
            return Some(HelperCommand::new(PathBuf::from(raw), Vec::new()));
        }
    }
    let exe = std::env::current_exe().ok()?;
    let name = if cfg!(windows) {
        "kestrel-volume-helper.exe"
    } else {
        "kestrel-volume-helper"
    };
    let candidate = exe.parent()?.join(name);
    candidate
        .is_file()
        .then(|| HelperCommand::new(candidate, Vec::new()))
}

pub fn helper_available(command: Option<&HelperCommand>) -> bool {
    match command {
        Some(command) => command.program.is_file(),
        None => default_helper_command().is_some(),
    }
}

struct StdoutReader {
    receiver: Receiver<Result<String, String>>,
    thread: Option<JoinHandle<()>>,
}

impl StdoutReader {
    fn spawn(stdout: ChildStdout) -> Self {
        let (tx, receiver) = mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("kestrel-volume-helper-reader".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) => {
                            let _ = tx.send(Err("The volume helper exited.".to_string()));
                            break;
                        }
                        Ok(_) => {
                            if line.len() > MAX_HELPER_LINE_BYTES {
                                let _ = tx
                                    .send(Err("The volume helper returned an oversized response."
                                        .to_string()));
                                break;
                            }
                            if tx.send(Ok(line.clone())).is_err() {
                                break;
                            }
                        }
                        Err(error) => {
                            let _ = tx.send(Err(format!("Helper output read failed: {error}")));
                            break;
                        }
                    }
                }
            })
            .ok();
        Self { receiver, thread }
    }
}

impl Drop for StdoutReader {
    fn drop(&mut self) {
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct HelperConnection {
    child: Child,
    stdin: Option<ChildStdin>,
    reader: StdoutReader,
    token: String,
    capabilities: super::helper_proto::HelperCapabilities,
    closed: bool,
}

impl HelperConnection {
    fn spawn(
        command: &HelperCommand,
        device: Arc<dyn BlockDevice>,
        timeout: Duration,
    ) -> Result<Self, VolumeFsError> {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let mut child = Command::new(&command.program)
            .args(&command.args)
            .env("KESTREL_VOLUME_HELPER_TOKEN", &token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| VolumeFsError::HelperMissing {
                helper: "volume-read".to_string(),
                message: format!("The optional volume read helper is not available: {error}"),
            })?;
        let stdin = child.stdin.take().ok_or_else(|| {
            VolumeFsError::HelperFailed("The helper stdin pipe is unavailable.".into())
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            VolumeFsError::HelperFailed("The helper stdout pipe is unavailable.".into())
        })?;
        let mut connection = Self {
            child,
            stdin: Some(stdin),
            reader: StdoutReader::spawn(stdout),
            token,
            capabilities: Default::default(),
            closed: false,
        };
        connection.write(&ParentToHelper::Hello {
            version: HELPER_PROTOCOL_VERSION,
            token: connection.token.clone(),
            device_len: device.len(),
        })?;
        let response = connection.read_result(0, timeout, &device)?;
        match response {
            HelperResponse::Hello {
                version,
                capabilities,
            } => {
                if version != HELPER_PROTOCOL_VERSION {
                    return Err(VolumeFsError::HelperFailed(format!(
                        "The volume helper protocol version {version} does not match Kestrel's version {HELPER_PROTOCOL_VERSION}."
                    )));
                }
                connection.capabilities = capabilities;
                Ok(connection)
            }
            HelperResponse::Error {
                code,
                message,
                detail,
            } => Err(helper_error(&code, message, detail)),
            other => Err(VolumeFsError::HelperFailed(format!(
                "The volume helper returned an unexpected handshake response: {other:?}"
            ))),
        }
    }

    fn write(&mut self, message: &ParentToHelper) -> Result<(), VolumeFsError> {
        let stdin = self.stdin.as_mut().ok_or_else(|| {
            VolumeFsError::HelperFailed("The helper connection is closed.".into())
        })?;
        let mut line = serde_json::to_string(message)
            .map_err(|error| VolumeFsError::HelperFailed(error.to_string()))?;
        line.push('\n');
        enforce_line_limit(&line).map_err(VolumeFsError::HelperFailed)?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|error| {
                VolumeFsError::HelperFailed(format!("The volume helper pipe closed: {error}"))
            })
    }

    fn read_result(
        &mut self,
        expected_id: u64,
        timeout: Duration,
        device: &Arc<dyn BlockDevice>,
    ) -> Result<HelperResponse, VolumeFsError> {
        loop {
            let line = match self.reader.receiver.recv_timeout(timeout) {
                Ok(Ok(line)) => line,
                Ok(Err(message)) => {
                    self.kill();
                    return Err(VolumeFsError::HelperFailed(message));
                }
                Err(RecvTimeoutError::Timeout) => {
                    self.kill();
                    return Err(VolumeFsError::HelperFailed(
                        "The volume helper did not respond in time.".into(),
                    ));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    self.kill();
                    return Err(VolumeFsError::HelperFailed(
                        "The volume helper stopped unexpectedly.".into(),
                    ));
                }
            };
            let message: HelperToParent = serde_json::from_str(line.trim()).map_err(|error| {
                self.kill();
                VolumeFsError::HelperFailed(format!(
                    "The volume helper returned an invalid message: {error}"
                ))
            })?;
            match message {
                HelperToParent::BlockRead { id, offset, len } => {
                    self.serve_block_read(id, offset, len, device);
                }
                HelperToParent::Result { id, response } => {
                    if id != expected_id {
                        self.kill();
                        return Err(VolumeFsError::HelperFailed(
                            "The volume helper returned a mismatched response.".into(),
                        ));
                    }
                    return Ok(response);
                }
            }
        }
    }

    fn serve_block_read(&mut self, id: u64, offset: u64, len: u32, device: &Arc<dyn BlockDevice>) {
        if len == 0 || len > MAX_HELPER_BLOCK_READ {
            let _ = self.write(&ParentToHelper::BlockError {
                id,
                message: format!("Block read length {len} exceeds the helper bound."),
            });
            return;
        }
        let end = offset.checked_add(u64::from(len));
        if end.is_none_or(|end| end > device.len()) {
            let _ = self.write(&ParentToHelper::BlockError {
                id,
                message: "Block read is outside the volume bounds.".into(),
            });
            return;
        }
        let mut buffer = vec![0u8; len as usize];
        match device.read_at(offset, &mut buffer) {
            Ok(()) => {
                let _ = self.write(&ParentToHelper::BlockData {
                    id,
                    data_base64: B64.encode(buffer),
                });
            }
            Err(error) => {
                let _ = self.write(&ParentToHelper::BlockError {
                    id,
                    message: error.to_string(),
                });
            }
        }
    }

    fn raw_request(
        &mut self,
        id: u64,
        request: HelperRequest,
        device: &Arc<dyn BlockDevice>,
        timeout: Duration,
    ) -> Result<HelperResponse, VolumeFsError> {
        self.write(&ParentToHelper::Request { id, request })?;
        self.read_result(id, timeout, device)
    }

    fn kill(&mut self) {
        if !self.closed {
            self.closed = true;
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

impl Drop for HelperConnection {
    fn drop(&mut self) {
        if !self.closed {
            let _ = self.write(&ParentToHelper::Shutdown);
            self.stdin.take();
            self.closed = true;
            // Give the helper a brief moment to exit on EOF, then reap it.
            for _ in 0..20 {
                if let Ok(Some(_)) = self.child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

type SharedConnection = Mutex<HelperConnection>;

struct HelperSession {
    connection: SharedConnection,
    device: Arc<dyn BlockDevice>,
    next_id: AtomicU64,
    timeout: Duration,
}

impl HelperSession {
    fn spawn(
        command: &HelperCommand,
        device: Arc<dyn BlockDevice>,
        timeout: Duration,
    ) -> Result<Arc<Self>, VolumeFsError> {
        let connection = HelperConnection::spawn(command, Arc::clone(&device), timeout)?;
        Ok(Arc::new(Self {
            connection: Mutex::new(connection),
            device,
            next_id: AtomicU64::new(1),
            timeout,
        }))
    }

    fn request(&self, request: HelperRequest) -> Result<HelperResponse, VolumeFsError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let mut connection = self.connection.lock();
        let response = connection.raw_request(id, request, &self.device, self.timeout)?;
        match response {
            HelperResponse::Error {
                code,
                message,
                detail,
            } => Err(helper_error(&code, message, detail)),
            other => Ok(other),
        }
    }

    fn capabilities(&self) -> super::helper_proto::HelperCapabilities {
        self.connection.lock().capabilities.clone()
    }
}

impl Drop for HelperSession {
    fn drop(&mut self) {
        let mut connection = self.connection.lock();
        connection.kill();
    }
}

struct ZeroLengthDevice;

impl BlockDevice for ZeroLengthDevice {
    fn len(&self) -> u64 {
        0
    }

    fn read_at(&self, _offset: u64, _buf: &mut [u8]) -> Result<(), VolumeError> {
        Err(VolumeError::new(
            "No block device is attached to this helper probe.",
        ))
    }
}

/// Sends an encrypted-volume unlock request to the helper. Engines absent
/// from the helper build answer `HELPER_MISSING`, which maps to a typed
/// helper-missing error; no password is logged or persisted.
pub fn invoke_unlock_helper(
    command: &HelperCommand,
    format: &str,
    password: &str,
    timeout: Duration,
) -> Result<HelperResponse, VolumeFsError> {
    let session = HelperSession::spawn(command, Arc::new(ZeroLengthDevice), timeout)?;
    session.request(HelperRequest::Unlock {
        format: format.to_string(),
        password: password.to_string(),
    })
}

fn helper_error(code: &str, message: String, detail: Option<String>) -> VolumeFsError {
    let detail_text = detail.as_deref().unwrap_or("");
    match code {
        "LOCKED" => VolumeFsError::Locked {
            kind: detail_text.to_string(),
            message,
        },
        "WRONG_PASSWORD" => VolumeFsError::WrongPassword(message),
        "HELPER_MISSING" => VolumeFsError::HelperMissing {
            helper: detail.unwrap_or_else(|| "volume".to_string()),
            message,
        },
        "CORRUPT" => VolumeFsError::Corrupt(message),
        "UNSUPPORTED" => VolumeFsError::Unsupported(message),
        "NOT_FOUND" => VolumeFsError::NotFound(message),
        "NOT_A_DIRECTORY" => VolumeFsError::NotADirectory(message),
        "PERMISSION_DENIED" => VolumeFsError::PermissionDenied(message),
        "TOO_LARGE" => VolumeFsError::TooLarge(message),
        "NAME_INVALID" => VolumeFsError::InvalidName(message),
        "READ_ONLY" => VolumeFsError::ReadOnly(message),
        "CANCELLED" => VolumeFsError::Cancelled,
        _ => VolumeFsError::HelperFailed(message),
    }
}

fn format_name(kind: FsKind) -> Result<&'static str, VolumeFsError> {
    match kind {
        FsKind::Apfs => Ok("apfs"),
        FsKind::HfsPlus => Ok("hfsplus"),
        other => Err(VolumeFsError::Unsupported(format!(
            "{} is not handled by the read helper.",
            other.display_name()
        ))),
    }
}

fn map_volume_selector(selector: Option<&HelperVolumeSelector>) -> Option<HelperVolumeSelector> {
    selector.cloned()
}

fn base_info(kind: FsKind, capacity: u64, info: &HelperVolumeInfo) -> VolumeInfo {
    let mut result = VolumeInfo::new(kind, capacity);
    result.label = Some(info.name.clone()).filter(|value| !value.trim().is_empty());
    result.uuid = info.uuid.clone();
    result.journaled = info.journaled;
    result.read_only_reason = info.note.clone().or_else(|| {
        Some(format!(
            "{} is read-only in the Kestrel volume helper.",
            kind.display_name()
        ))
    });
    result
}

pub struct RemoteVolumeFs {
    session: Arc<HelperSession>,
    kind: FsKind,
    info: VolumeInfo,
    caps: FsCapabilities,
}

impl RemoteVolumeFs {
    /// Opens an APFS/HFS+ volume through the helper process.
    pub fn open(
        command: &HelperCommand,
        kind: FsKind,
        device: Arc<dyn BlockDevice>,
        selector: Option<HelperVolumeSelector>,
        password: Option<String>,
        timeout: Duration,
    ) -> Result<Self, VolumeFsError> {
        let format = format_name(kind)?;
        let session = HelperSession::spawn(command, Arc::clone(&device), timeout)?;
        let response = session.request(HelperRequest::Open {
            format: format.to_string(),
            selector: map_volume_selector(selector.as_ref()),
            password,
        })?;
        match response {
            HelperResponse::Opened { info } => {
                let volume_info = base_info(kind, device.len(), &info);
                let mut caps = FsCapabilities::read_only(true, 255);
                caps.helper_required = true;
                Ok(Self {
                    session,
                    kind,
                    info: volume_info,
                    caps,
                })
            }
            other => Err(VolumeFsError::HelperFailed(format!(
                "Unexpected helper open response: {other:?}"
            ))),
        }
    }

    /// Lists APFS container child volumes (or the single HFS+ volume).
    pub fn list_volumes(
        command: &HelperCommand,
        kind: FsKind,
        device: Arc<dyn BlockDevice>,
        password: Option<String>,
        timeout: Duration,
    ) -> Result<Vec<HelperVolumeInfo>, VolumeFsError> {
        let format = format_name(kind)?;
        let session = HelperSession::spawn(command, Arc::clone(&device), timeout)?;
        let response = session.request(HelperRequest::ListVolumes {
            format: format.to_string(),
            password,
        })?;
        match response {
            HelperResponse::Volumes { volumes, .. } => Ok(volumes),
            other => Err(VolumeFsError::HelperFailed(format!(
                "Unexpected helper volume-list response: {other:?}"
            ))),
        }
    }

    /// Probes the helper process and returns its reported capabilities.
    pub fn probe(
        command: &HelperCommand,
        device: Arc<dyn BlockDevice>,
        timeout: Duration,
    ) -> Result<super::helper_proto::HelperCapabilities, VolumeFsError> {
        let session = HelperSession::spawn(command, device, timeout)?;
        Ok(session.capabilities())
    }

    /// Sends an engine-gated helper operation (encrypted unlock or optional
    /// write helper). Engines absent from the build answer `HELPER_MISSING`.
    pub fn invoke_raw(&self, request: HelperRequest) -> Result<HelperResponse, VolumeFsError> {
        self.session.request(request)
    }

    pub fn session_handle(&self) -> Arc<dyn std::any::Any + Send + Sync> {
        Arc::new(Arc::clone(&self.session)) as Arc<dyn std::any::Any + Send + Sync>
    }

    fn entries_from(entries: Vec<super::helper_proto::HelperEntry>) -> Vec<VolumeEntry> {
        entries
            .into_iter()
            .map(|entry| {
                let kind = match entry.kind.as_str() {
                    "folder" => VolumeItemKind::Folder,
                    "symlink" => VolumeItemKind::File,
                    _ => VolumeItemKind::File,
                };
                VolumeEntry {
                    name: entry.name,
                    path: entry.path,
                    kind,
                    size: entry.size,
                    modified_ms: entry.modified_ms,
                    created_ms: entry.created_ms,
                    hidden: entry.hidden,
                    read_only: entry.read_only,
                    is_symlink: entry.is_symlink || entry.kind == "symlink",
                    link_target: entry.link_target,
                }
            })
            .collect()
    }

    fn metadata_from(meta: HelperMetadata) -> VolumeMetadata {
        let kind = match meta.kind.as_str() {
            "folder" => VolumeItemKind::Folder,
            _ => VolumeItemKind::File,
        };
        VolumeMetadata {
            kind,
            size: meta.size,
            modified_ms: meta.modified_ms,
            created_ms: meta.created_ms,
            hidden: meta.hidden,
            read_only: meta.read_only,
            is_symlink: meta.is_symlink || meta.kind == "symlink",
        }
    }
}

struct RemoteReadAt {
    session: Arc<HelperSession>,
    path: String,
    len: u64,
}

impl VolumeReadAt for RemoteReadAt {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<usize, VolumeFsError> {
        if offset >= self.len || buf.is_empty() {
            return Ok(0);
        }
        let max = (self.len - offset)
            .min(buf.len() as u64)
            .min(u64::from(MAX_HELPER_FILE_READ)) as usize;
        let response = self.session.request(HelperRequest::Read {
            path: self.path.clone(),
            offset,
            len: max as u32,
        })?;
        match response {
            HelperResponse::Data { data_base64, .. } => {
                let bytes = B64.decode(data_base64.as_bytes()).map_err(|error| {
                    VolumeFsError::HelperFailed(format!(
                        "The helper returned invalid base64 data: {error}"
                    ))
                })?;
                let count = bytes.len().min(buf.len());
                buf[..count].copy_from_slice(&bytes[..count]);
                Ok(count)
            }
            other => Err(VolumeFsError::HelperFailed(format!(
                "Unexpected helper read response: {other:?}"
            ))),
        }
    }
}

impl VolumeFs for RemoteVolumeFs {
    fn kind(&self) -> FsKind {
        self.kind
    }

    fn info(&self) -> VolumeInfo {
        self.info.clone()
    }

    fn capabilities(&self) -> FsCapabilities {
        self.caps
    }

    fn read_dir(&self, path: &str) -> Result<Vec<VolumeEntry>, VolumeFsError> {
        let normalized = super::path::normalize_inner_path(path)?;
        let response = self
            .session
            .request(HelperRequest::List { path: normalized })?;
        match response {
            HelperResponse::Listing { entries } => Ok(Self::entries_from(entries)),
            other => Err(VolumeFsError::HelperFailed(format!(
                "Unexpected helper listing response: {other:?}"
            ))),
        }
    }

    fn stat(&self, path: &str) -> Result<VolumeMetadata, VolumeFsError> {
        let normalized = super::path::normalize_inner_path(path)?;
        let response = self
            .session
            .request(HelperRequest::Stat { path: normalized })?;
        match response {
            HelperResponse::Stat { metadata } => Ok(Self::metadata_from(metadata)),
            other => Err(VolumeFsError::HelperFailed(format!(
                "Unexpected helper stat response: {other:?}"
            ))),
        }
    }

    fn open_read(&self, path: &str) -> Result<Box<dyn VolumeReadAt>, VolumeFsError> {
        let normalized = super::path::normalize_inner_path(path)?;
        let metadata = self.stat(&normalized)?;
        if metadata.kind.is_folder() {
            return Err(VolumeFsError::Unsupported(
                "The selected item is a folder, not a file.".into(),
            ));
        }
        Ok(Box::new(RemoteReadAt {
            session: Arc::clone(&self.session),
            path: normalized,
            len: metadata.size,
        }))
    }
}
