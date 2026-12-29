//! On-demand privileged volume broker (Phase 15.02, design §3.2).
//!
//! The app binds a private local endpoint (0600 Unix socket in a 0700 temp
//! directory, or an ACL-restricted Windows named pipe), launches the same
//! executable elevated with `--volume-broker-helper <endpoint> <token>`, and
//! exchanges a narrow versioned JSON protocol: one bounded block-device range
//! per session, identity re-checked by re-scanning the device before the
//! range is served, both sides enforcing range and message bounds. The helper
//! exits when the session closes or the pipe drops — there is no resident
//! daemon.

use crate::block::{BlockDevice, VolumeError};
use crate::scan::scan_with_identity;
use base64::Engine;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::sync::Arc;
use std::time::Duration;

pub const BROKER_PROTOCOL_VERSION: u32 = 1;
pub const MAX_BROKER_MESSAGE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_BROKER_IO_BYTES: u32 = 1024 * 1024;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BrokerRequest {
    Hello {
        version: u32,
        token: String,
    },
    Open {
        device: String,
        offset: u64,
        size: u64,
        stable_id: String,
        #[serde(default)]
        partition_index: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_serial: Option<String>,
        writable: bool,
    },
    Read {
        offset: u64,
        len: u32,
    },
    Write {
        offset: u64,
        data_base64: String,
    },
    Flush,
    Close,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BrokerResponse {
    Hello { version: u32 },
    Opened { size: u64, writable: bool },
    Data { data_base64: String, eof: bool },
    Written { bytes_written: u64 },
    Flushed,
    Closed,
    Error { code: String, message: String },
}

impl BrokerResponse {
    fn error(code: &str, message: impl Into<String>) -> Self {
        Self::Error {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

/// Opens a raw device path inside the elevated helper. Implementations must
/// accept only platform raw-disk paths (never arbitrary files) and open
/// read-only handles for read sessions.
pub trait BrokerOpener: Send + Sync {
    fn open(&self, device: &str, writable: bool) -> Result<Arc<dyn BlockDevice>, String>;
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::time::Instant;

    pub type Stream = UnixStream;

    pub struct Listener {
        listener: UnixListener,
        dir: PathBuf,
        socket: PathBuf,
    }

    impl Listener {
        pub fn bind(token: &str) -> Result<(Self, String), String> {
            let dir = std::env::temp_dir().join(format!("kestrel-volume-broker-{token}"));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
            let socket = dir.join("broker.sock");
            let listener = UnixListener::bind(&socket).map_err(|error| error.to_string())?;
            let _ = fs::set_permissions(&socket, fs::Permissions::from_mode(0o600));
            listener
                .set_nonblocking(true)
                .map_err(|error| error.to_string())?;
            let endpoint = socket.to_string_lossy().to_string();
            Ok((
                Self {
                    listener,
                    dir,
                    socket,
                },
                endpoint,
            ))
        }

        pub fn accept(self, timeout: Duration) -> Result<Stream, String> {
            let started = Instant::now();
            loop {
                match self.listener.accept() {
                    Ok((stream, _)) => {
                        stream
                            .set_nonblocking(false)
                            .map_err(|error| error.to_string())?;
                        let _ = fs::remove_file(&self.socket);
                        let _ = fs::remove_dir(&self.dir);
                        return Ok(stream);
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if started.elapsed() > timeout {
                            let _ = fs::remove_file(&self.socket);
                            let _ = fs::remove_dir(&self.dir);
                            return Err("The volume helper did not connect in time.".into());
                        }
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    Err(error) => {
                        let _ = fs::remove_file(&self.socket);
                        let _ = fs::remove_dir(&self.dir);
                        return Err(error.to_string());
                    }
                }
            }
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.socket);
            let _ = fs::remove_dir(&self.dir);
        }
    }

    pub fn connect(endpoint: &str) -> Result<Stream, String> {
        let path = Path::new(endpoint);
        let mut last_error = String::new();
        for _ in 0..200 {
            match UnixStream::connect(path) {
                Ok(stream) => return Ok(stream),
                Err(error) => {
                    last_error = error.to_string();
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        }
        Err(format!(
            "Could not connect to the volume broker endpoint: {last_error}"
        ))
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::fs::File;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows::Win32::Security::Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW;
    use windows::Win32::Security::PSECURITY_DESCRIPTOR;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    pub type Stream = File;

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct PipeHandle(HANDLE);
    unsafe impl Send for PipeHandle {}
    unsafe impl Sync for PipeHandle {}

    pub struct Listener {
        handle: Option<PipeHandle>,
    }

    impl Listener {
        pub fn bind(token: &str) -> Result<(Self, String), String> {
            let pipe_name = format!(r"\\.\pipe\kestrel-volume-{token}");
            let wide_name = wide(&pipe_name);
            // Owner + SYSTEM full control only (OW is the creating user).
            let sddl = wide("D:P(A;;GA;;;SY)(A;;GA;;;OW)");
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    PCWSTR(sddl.as_ptr()),
                    1,
                    &mut descriptor,
                    None,
                )
                .map_err(|error| error.to_string())?;
            }
            let security = windows::Win32::Security::SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<windows::Win32::Security::SECURITY_ATTRIBUTES>()
                    as u32,
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            };
            let raw = unsafe {
                CreateNamedPipeW(
                    PCWSTR(wide_name.as_ptr()),
                    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                    1,
                    64 * 1024,
                    64 * 1024,
                    0,
                    Some(&security),
                )
            };
            let _ = descriptor; // freed with process; small one-shot allocation
            if raw == INVALID_HANDLE_VALUE || raw.0.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok((
                Self {
                    handle: Some(PipeHandle(raw)),
                },
                pipe_name,
            ))
        }

        pub fn accept(mut self, timeout: Duration) -> Result<Stream, String> {
            let handle = self
                .handle
                .take()
                .ok_or_else(|| "Pipe already consumed.".to_string())?
                .0;
            let event = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
                .map_err(|error| error.to_string())?;
            let mut overlapped = OVERLAPPED {
                hEvent: event,
                ..Default::default()
            };
            let connect = unsafe { ConnectNamedPipe(handle, Some(&mut overlapped)) };
            let connected = match connect {
                Ok(()) => true,
                Err(error) => {
                    let code = error.code().0 as u32;
                    if code == 535 {
                        // ERROR_IO_PENDING
                        let wait =
                            unsafe { WaitForSingleObject(event, timeout.as_millis() as u32) };
                        if wait == WAIT_OBJECT_0 {
                            let mut transferred = 0u32;
                            unsafe {
                                let _ = GetOverlappedResult(
                                    handle,
                                    &overlapped,
                                    &mut transferred,
                                    false,
                                );
                            }
                            true
                        } else {
                            unsafe {
                                let _ = CancelIoEx(handle, Some(&overlapped));
                                let _ = CloseHandle(event);
                                let _ = CloseHandle(handle);
                            }
                            return Err("The volume helper did not connect in time.".into());
                        }
                    } else {
                        unsafe {
                            let _ = CloseHandle(event);
                            let _ = CloseHandle(handle);
                        }
                        return Err(error.to_string());
                    }
                }
            };
            unsafe {
                let _ = CloseHandle(event);
            }
            if !connected {
                unsafe {
                    let _ = CloseHandle(handle);
                }
                return Err("The volume helper did not connect.".into());
            }
            let file = unsafe { File::from_raw_handle(handle.0 as RawHandle) };
            Ok(file)
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            if let Some(handle) = self.handle.take() {
                unsafe {
                    let _ = CloseHandle(handle.0);
                }
            }
        }
    }

    pub fn connect(endpoint: &str) -> Result<Stream, String> {
        let wide_name = wide(endpoint);
        let mut last_error = String::new();
        for _ in 0..200 {
            let handle = unsafe {
                CreateFileW(
                    PCWSTR(wide_name.as_ptr()),
                    GENERIC_READ.0 | GENERIC_WRITE.0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    None,
                    OPEN_EXISTING,
                    FILE_FLAGS_AND_ATTRIBUTES(0),
                    None,
                )
            };
            match handle {
                Ok(handle) => {
                    let file = unsafe { File::from_raw_handle(handle.0 as RawHandle) };
                    return Ok(file);
                }
                Err(error) => {
                    last_error = error.to_string();
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        }
        Err(format!(
            "Could not connect to the volume broker endpoint: {last_error}"
        ))
    }
}

type Stream = platform::Stream;

pub struct BrokerConnection {
    reader: BufReader<Stream>,
    writer: Stream,
}

impl BrokerConnection {
    fn from_stream(stream: Stream) -> Result<Self, String> {
        let writer = stream.try_clone().map_err(|error| error.to_string())?;
        Ok(Self {
            reader: BufReader::new(stream),
            writer,
        })
    }

    pub fn connect(endpoint: &str) -> Result<Self, String> {
        let stream = platform::connect(endpoint)?;
        Self::from_stream(stream)
    }

    fn write_message<T: Serialize>(&mut self, message: &T) -> Result<(), String> {
        let mut line = serde_json::to_string(message).map_err(|error| error.to_string())?;
        line.push('\n');
        if line.len() > MAX_BROKER_MESSAGE_BYTES {
            return Err("Broker message exceeds the size limit.".into());
        }
        self.writer
            .write_all(line.as_bytes())
            .and_then(|_| self.writer.flush())
            .map_err(|error| error.to_string())
    }

    fn read_message<T: for<'de> Deserialize<'de>>(&mut self) -> Result<T, String> {
        let mut line: Vec<u8> = Vec::new();
        loop {
            let (done, used) = {
                let available = self.reader.fill_buf().map_err(|error| error.to_string())?;
                if available.is_empty() {
                    if line.is_empty() {
                        return Err("The broker connection closed.".into());
                    }
                    (true, 0)
                } else if let Some(pos) = available.iter().position(|byte| *byte == b'\n') {
                    if line.len() + pos + 1 > MAX_BROKER_MESSAGE_BYTES {
                        return Err("Broker message exceeds the size limit.".into());
                    }
                    line.extend_from_slice(&available[..=pos]);
                    (true, pos + 1)
                } else {
                    if line.len() + available.len() > MAX_BROKER_MESSAGE_BYTES {
                        return Err("Broker message exceeds the size limit.".into());
                    }
                    line.extend_from_slice(available);
                    (false, available.len())
                }
            };
            self.reader.consume(used);
            if done {
                break;
            }
        }
        let text = String::from_utf8(line).map_err(|error| error.to_string())?;
        serde_json::from_str(text.trim()).map_err(|error| error.to_string())
    }
}

/// Server loop run inside the elevated helper process. Returns when the
/// session closes, the pipe drops, or an error occurs.
pub fn run_broker_server(
    mut connection: BrokerConnection,
    expected_token: &str,
    host: &str,
    opener: &dyn BrokerOpener,
) -> i32 {
    match server_loop(&mut connection, expected_token, host, opener) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

struct ServerSession {
    device: Arc<dyn BlockDevice>,
    offset: u64,
    size: u64,
    writable: bool,
}

fn server_loop(
    connection: &mut BrokerConnection,
    expected_token: &str,
    host: &str,
    opener: &dyn BrokerOpener,
) -> Result<(), String> {
    let hello: BrokerRequest = connection.read_message()?;
    let BrokerRequest::Hello { version, token } = hello else {
        let _ = connection.write_message(&BrokerResponse::error(
            "PROTOCOL",
            "Expected a broker hello.",
        ));
        return Err("Expected hello".into());
    };
    if version != BROKER_PROTOCOL_VERSION {
        let _ = connection.write_message(&BrokerResponse::error(
            "PROTOCOL",
            format!("Unsupported broker protocol version {version}."),
        ));
        return Err("Protocol version mismatch".into());
    }
    if !constant_time_eq(token.as_bytes(), expected_token.as_bytes()) {
        let _ = connection.write_message(&BrokerResponse::error("TOKEN", "Invalid broker token."));
        return Err("Token mismatch".into());
    }
    connection.write_message(&BrokerResponse::Hello {
        version: BROKER_PROTOCOL_VERSION,
    })?;

    let mut session: Option<ServerSession> = None;
    loop {
        let request: BrokerRequest = match connection.read_message() {
            Ok(request) => request,
            Err(_) => return Ok(()),
        };
        let response = match request {
            BrokerRequest::Hello { .. } => {
                BrokerResponse::error("PROTOCOL", "Unexpected duplicate hello.")
            }
            BrokerRequest::Open {
                device,
                offset,
                size,
                stable_id,
                partition_index,
                device_serial,
                writable,
            } => {
                if session.is_some() {
                    BrokerResponse::error("PROTOCOL", "A broker session is already open.")
                } else {
                    match open_session(
                        opener,
                        host,
                        &device,
                        offset,
                        size,
                        &stable_id,
                        partition_index,
                        device_serial.as_deref(),
                        writable,
                    ) {
                        Ok(opened) => {
                            let response = BrokerResponse::Opened {
                                size: opened.size,
                                writable: opened.writable,
                            };
                            session = Some(opened);
                            response
                        }
                        Err((code, message)) => BrokerResponse::error(code, message),
                    }
                }
            }
            BrokerRequest::Read { offset, len } => match &session {
                Some(current) => read_session(current, offset, len),
                None => BrokerResponse::error("PROTOCOL", "No broker session is open."),
            },
            BrokerRequest::Write {
                offset,
                data_base64,
            } => match &session {
                Some(current) => write_session(current, offset, &data_base64),
                None => BrokerResponse::error("PROTOCOL", "No broker session is open."),
            },
            BrokerRequest::Flush => match &session {
                Some(current) if current.writable => match current.device.flush() {
                    Ok(()) => BrokerResponse::Flushed,
                    Err(error) => BrokerResponse::error("IO", error.to_string()),
                },
                Some(_) => BrokerResponse::error("READ_ONLY", "The session is read-only."),
                None => BrokerResponse::error("PROTOCOL", "No broker session is open."),
            },
            BrokerRequest::Close => {
                let _ = connection.write_message(&BrokerResponse::Closed);
                return Ok(());
            }
        };
        connection.write_message(&response)?;
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (l, r) in left.iter().zip(right.iter()) {
        diff |= l ^ r;
    }
    diff == 0
}

#[allow(clippy::too_many_arguments)]
fn open_session(
    opener: &dyn BrokerOpener,
    host: &str,
    device: &str,
    offset: u64,
    size: u64,
    stable_id: &str,
    partition_index: u32,
    device_serial: Option<&str>,
    writable: bool,
) -> Result<ServerSession, (&'static str, String)> {
    if size == 0 || offset.checked_add(size).is_none() {
        return Err(("RANGE", "The requested volume range is invalid.".into()));
    }
    let handle = opener
        .open(device, writable)
        .map_err(|message| ("OPEN", message))?;
    if handle.len() < offset.saturating_add(size) {
        return Err((
            "RANGE",
            "The requested volume range exceeds the device size.".into(),
        ));
    }
    if writable && !handle.writable() {
        return Err((
            "READ_ONLY",
            "The device could not be opened read-write for this session.".into(),
        ));
    }
    let scan = scan_with_identity(handle.as_ref(), host, device_serial);
    let matched = scan.volumes.iter().any(|volume| {
        volume.stable_id == stable_id
            && volume.offset == offset
            && volume.size == size
            && (partition_index == 0 || volume.index == partition_index)
    });
    if !matched {
        return Err((
            "IDENTITY_MISMATCH",
            "The volume identity no longer matches the device (the media may have been replaced or removed)."
                .into(),
        ));
    }
    Ok(ServerSession {
        device: handle,
        offset,
        size,
        writable,
    })
}

fn read_session(session: &ServerSession, offset: u64, len: u32) -> BrokerResponse {
    if len == 0 || len > MAX_BROKER_IO_BYTES {
        return BrokerResponse::error("RANGE", "Read length is outside the broker bounds.");
    }
    let Some(end) = offset.checked_add(u64::from(len)) else {
        return BrokerResponse::error("RANGE", "Read range overflowed.");
    };
    if end > session.size {
        return BrokerResponse::error("RANGE", "Read range is past the volume end.");
    }
    let Some(absolute) = session.offset.checked_add(offset) else {
        return BrokerResponse::error("RANGE", "Read offset overflowed.");
    };
    let mut buffer = vec![0u8; len as usize];
    match session.device.read_at(absolute, &mut buffer) {
        Ok(()) => BrokerResponse::Data {
            data_base64: B64.encode(buffer),
            eof: end >= session.size,
        },
        Err(error) => BrokerResponse::error("IO", error.to_string()),
    }
}

fn write_session(session: &ServerSession, offset: u64, data_base64: &str) -> BrokerResponse {
    if !session.writable {
        return BrokerResponse::error("READ_ONLY", "The session is read-only.");
    }
    let Ok(bytes) = B64.decode(data_base64.as_bytes()) else {
        return BrokerResponse::error("PROTOCOL", "Write data is not valid base64.");
    };
    if bytes.is_empty() || bytes.len() > MAX_BROKER_IO_BYTES as usize {
        return BrokerResponse::error("RANGE", "Write length is outside the broker bounds.");
    }
    let Some(end) = offset.checked_add(bytes.len() as u64) else {
        return BrokerResponse::error("RANGE", "Write range overflowed.");
    };
    if end > session.size {
        return BrokerResponse::error("RANGE", "Write range is past the volume end.");
    }
    let Some(absolute) = session.offset.checked_add(offset) else {
        return BrokerResponse::error("RANGE", "Write offset overflowed.");
    };
    match session.device.write_at(absolute, &bytes) {
        Ok(()) => BrokerResponse::Written {
            bytes_written: bytes.len() as u64,
        },
        Err(error) => BrokerResponse::error("IO", error.to_string()),
    }
}

/// Client-side block device backed by one broker session. Enforces the same
/// bounds as the server.
pub struct BrokerBlockDevice {
    connection: Mutex<BrokerConnection>,
    size: u64,
    writable: bool,
    closed: Mutex<bool>,
}

impl BrokerBlockDevice {
    fn request(&self, request: BrokerRequest) -> Result<BrokerResponse, VolumeError> {
        let mut connection = self.connection.lock();
        connection
            .write_message(&request)
            .map_err(VolumeError::new)?;
        let response: BrokerResponse = connection.read_message().map_err(VolumeError::new)?;
        match response {
            BrokerResponse::Error { code, message } => {
                Err(VolumeError::new(format!("{code}: {message}")))
            }
            other => Ok(other),
        }
    }
}

impl BlockDevice for BrokerBlockDevice {
    fn len(&self) -> u64 {
        self.size
    }

    fn writable(&self) -> bool {
        self.writable
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        if end > self.size {
            return Err(VolumeError::new("Read past the end of the volume."));
        }
        let mut done = 0usize;
        while done < buf.len() {
            let remaining = buf.len() - done;
            let len = remaining.min(MAX_BROKER_IO_BYTES as usize) as u32;
            let response = self.request(BrokerRequest::Read {
                offset: offset + done as u64,
                len,
            })?;
            let BrokerResponse::Data { data_base64, .. } = response else {
                return Err(VolumeError::new("Unexpected broker read response."));
            };
            let bytes = B64
                .decode(data_base64.as_bytes())
                .map_err(|error| VolumeError::new(error.to_string()))?;
            let count = bytes.len().min(remaining);
            if count == 0 {
                return Err(VolumeError::new(
                    "The volume broker returned an empty read.",
                ));
            }
            buf[done..done + count].copy_from_slice(&bytes[..count]);
            done += count;
        }
        Ok(())
    }

    fn write_at(&self, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
        if !self.writable {
            return Err(VolumeError::new(
                "This volume is opened read-only; enable editing first.",
            ));
        }
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Write range overflow."))?;
        if end > self.size {
            return Err(VolumeError::new("Write past the end of the volume."));
        }
        let mut done = 0usize;
        while done < buf.len() {
            let remaining = buf.len() - done;
            let len = remaining.min(MAX_BROKER_IO_BYTES as usize);
            let response = self.request(BrokerRequest::Write {
                offset: offset + done as u64,
                data_base64: B64.encode(&buf[done..done + len]),
            })?;
            match response {
                BrokerResponse::Written { bytes_written } => {
                    if bytes_written == 0 {
                        return Err(VolumeError::new("The volume broker wrote no bytes."));
                    }
                    done += (bytes_written as usize).min(len);
                }
                _ => return Err(VolumeError::new("Unexpected broker write response.")),
            }
        }
        Ok(())
    }

    fn flush(&self) -> Result<(), VolumeError> {
        if !self.writable {
            return Ok(());
        }
        match self.request(BrokerRequest::Flush)? {
            BrokerResponse::Flushed => Ok(()),
            _ => Err(VolumeError::new("Unexpected broker flush response.")),
        }
    }
}

impl std::fmt::Debug for BrokerBlockDevice {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BrokerBlockDevice")
            .field("size", &self.size)
            .field("writable", &self.writable)
            .finish()
    }
}

impl Drop for BrokerBlockDevice {
    fn drop(&mut self) {
        let mut closed = self.closed.lock();
        if !*closed {
            *closed = true;
            let _ = self.request(BrokerRequest::Close);
        }
    }
}

/// A bound local broker endpoint waiting for the elevated helper process.
pub struct BrokerListener {
    token: String,
    endpoint: String,
    inner: Option<platform::Listener>,
}

impl BrokerListener {
    pub fn bind() -> Result<Self, String> {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let (inner, endpoint) = platform::Listener::bind(&token)?;
        Ok(Self {
            token,
            endpoint,
            inner: Some(inner),
        })
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    /// Accepts the helper connection, performs the token handshake and opens
    /// the bounded session. Closes/exits the helper when the returned device
    /// is dropped.
    pub fn accept_and_open(
        mut self,
        request: BrokerOpenRequest,
        timeout: Duration,
    ) -> Result<Arc<BrokerBlockDevice>, String> {
        let inner = self
            .inner
            .take()
            .ok_or_else(|| "The broker listener was already consumed.".to_string())?;
        let stream = inner.accept(timeout)?;
        let mut connection = BrokerConnection::from_stream(stream)?;
        connection.write_message(&BrokerRequest::Hello {
            version: BROKER_PROTOCOL_VERSION,
            token: self.token.clone(),
        })?;
        let hello: BrokerResponse = connection.read_message()?;
        match hello {
            BrokerResponse::Hello { version } if version == BROKER_PROTOCOL_VERSION => {}
            BrokerResponse::Error { code, message } => {
                return Err(format!("Broker handshake failed ({code}): {message}"));
            }
            _ => return Err("The volume broker returned an invalid handshake.".into()),
        }
        connection.write_message(&BrokerRequest::Open {
            device: request.device,
            offset: request.offset,
            size: request.size,
            stable_id: request.stable_id,
            partition_index: request.partition_index,
            device_serial: request.device_serial,
            writable: request.writable,
        })?;
        let opened: BrokerResponse = connection.read_message()?;
        match opened {
            BrokerResponse::Opened { size, writable } => Ok(Arc::new(BrokerBlockDevice {
                connection: Mutex::new(connection),
                size,
                writable,
                closed: Mutex::new(false),
            })),
            BrokerResponse::Error { code, message } => Err(format!("{code}: {message}")),
            _ => Err("The volume broker returned an unexpected open response.".into()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct BrokerOpenRequest {
    pub device: String,
    pub offset: u64,
    pub size: u64,
    pub stable_id: String,
    pub partition_index: u32,
    pub device_serial: Option<String>,
    pub writable: bool,
}

/// Full launch helper for the app: bind, launch elevated via `launch`, connect.
pub fn open_broker_session(
    launch: &dyn Fn(&str, &str) -> Result<(), String>,
    request: BrokerOpenRequest,
    timeout: Duration,
) -> Result<Arc<BrokerBlockDevice>, String> {
    let listener = BrokerListener::bind()?;
    launch(listener.endpoint(), listener.token())?;
    listener.accept_and_open(request, timeout)
}

/// Runs the helper side of a connection accepted/connected by tests or the
/// elevated CLI.
pub fn run_connected_helper(
    connection: BrokerConnection,
    token: &str,
    host: &str,
    opener: &dyn BrokerOpener,
) -> i32 {
    run_broker_server(connection, token, host, opener)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::block::FileDevice;
    use std::fs;

    struct TestOpener {
        path: std::path::PathBuf,
    }

    impl BrokerOpener for TestOpener {
        fn open(&self, _device: &str, writable: bool) -> Result<Arc<dyn BlockDevice>, String> {
            let device = if writable {
                FileDevice::open_read_write(&self.path)
            } else {
                FileDevice::open(&self.path)
            }
            .map_err(|error| error.to_string())?;
            Ok(Arc::new(device))
        }
    }

    fn tiny_gpt_image(path: &std::path::Path) -> (String, u64, u64, u32) {
        // Build a 1 MiB GPT image with one FAT32-like partition whose bytes
        // are a valid FAT16 BPB so detection assigns a stable id.
        let mut image = vec![0u8; 1024 * 1024];
        // Protective MBR.
        image[510] = 0x55;
        image[511] = 0xAA;
        image[446 + 4] = 0xEE;
        // Partition entry array first so its CRC can go into the header.
        {
            let entry = &mut image[1024..1024 + 128];
            entry[0..16].copy_from_slice(&[0x22; 16]);
            entry[16..32].copy_from_slice(&[0x33; 16]);
            entry[32..40].copy_from_slice(&34u64.to_le_bytes());
            entry[40..48].copy_from_slice(&1000u64.to_le_bytes());
        }
        let entries_crc = crate::partition::crc32(&image[1024..1024 + 128 * 128]);
        // GPT header at LBA 1.
        {
            let hdr = &mut image[512..512 + 92];
            hdr[0..8].copy_from_slice(b"EFI PART");
            hdr[8..12].copy_from_slice(&0x0001_0000u32.to_le_bytes());
            hdr[12..16].copy_from_slice(&92u32.to_le_bytes());
            hdr[24..32].copy_from_slice(&1u64.to_le_bytes());
            hdr[32..40].copy_from_slice(&((1024 * 1024 / 512 - 1) as u64).to_le_bytes());
            hdr[40..48].copy_from_slice(&34u64.to_le_bytes());
            hdr[48..56].copy_from_slice(&((1024 * 1024 / 512 - 34) as u64).to_le_bytes());
            hdr[56..72].copy_from_slice(&[0x11; 16]);
            hdr[72..80].copy_from_slice(&2u64.to_le_bytes());
            hdr[80..84].copy_from_slice(&128u32.to_le_bytes());
            hdr[84..88].copy_from_slice(&128u32.to_le_bytes());
            hdr[88..92].copy_from_slice(&entries_crc.to_le_bytes());
        }
        let mut header_for_crc = image[512..512 + 92].to_vec();
        header_for_crc[16..20].fill(0);
        let header_crc = crate::partition::crc32(&header_for_crc);
        image[512 + 16..512 + 20].copy_from_slice(&header_crc.to_le_bytes());
        // FAT16 boot sector at LBA 34 (offset 17408).
        let part = 34 * 512;
        image[part] = 0xEB;
        image[part + 1] = 0x3C;
        image[part + 2] = 0x90;
        image[part + 3..part + 11].copy_from_slice(b"MSDOS5.0");
        image[part + 11..part + 13].copy_from_slice(&512u16.to_le_bytes());
        image[part + 13] = 1;
        image[part + 14..part + 16].copy_from_slice(&1u16.to_le_bytes());
        image[part + 16] = 2;
        image[part + 17..part + 19].copy_from_slice(&224u16.to_le_bytes());
        image[part + 19..part + 21].copy_from_slice(&2880u16.to_le_bytes());
        image[part + 21] = 0xF8;
        image[part + 22..part + 24].copy_from_slice(&9u16.to_le_bytes());
        image[part + 24..part + 26].copy_from_slice(&18u16.to_le_bytes());
        image[part + 26..part + 28].copy_from_slice(&2u16.to_le_bytes());
        image[part + 38] = 0x29;
        image[part + 39..part + 43].copy_from_slice(&0x1234_5678u32.to_le_bytes());
        image[part + 43..part + 54].copy_from_slice(b"TESTVOL    ");
        image[part + 54..part + 62].copy_from_slice(b"FAT16   ");
        image[part + 510] = 0x55;
        image[part + 511] = 0xAA;
        fs::write(path, image).unwrap();
        let device = FileDevice::open(path).unwrap();
        let scan = crate::scan_with_identity(&device, "linux", Some("serial-test"));
        let volume = &scan.volumes[0];
        (
            volume.stable_id.clone(),
            volume.offset,
            volume.size,
            volume.index,
        )
    }

    #[test]
    fn broker_session_reads_and_enforces_bounds_token_and_identity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("disk.img");
        let (stable_id, offset, size, index) = tiny_gpt_image(&path);
        let request = BrokerOpenRequest {
            device: "test-device".into(),
            offset,
            size,
            stable_id: stable_id.clone(),
            partition_index: index,
            device_serial: Some("serial-test".into()),
            writable: false,
        };
        let listener = BrokerListener::bind().unwrap();
        let endpoint = listener.endpoint().to_string();
        let token = listener.token().to_string();
        let opener = Arc::new(TestOpener { path: path.clone() });
        let opener_thread = Arc::clone(&opener);
        let server_token = token.clone();
        let handle = std::thread::spawn(move || {
            let connection = BrokerConnection::connect(&endpoint).unwrap();
            run_broker_server(connection, &server_token, "linux", opener_thread.as_ref())
        });
        let device = listener
            .accept_and_open(request.clone(), Duration::from_secs(5))
            .unwrap();
        let mut buf = [0u8; 512];
        device.read_at(0, &mut buf).unwrap();
        assert_eq!(buf[0], 0xEB);
        // Response bounds: reading past the session end fails client-side.
        let mut past = [0u8; 16];
        assert!(device.read_at(size - 8, &mut past).is_err());
        // Writes on a read-only session fail.
        assert!(device.write_at(0, &[0u8; 4]).is_err());
        drop(device);
        let _ = handle.join();

        // Wrong token is rejected by the server handshake.
        let listener = BrokerListener::bind().unwrap();
        let endpoint = listener.endpoint().to_string();
        let opener_thread = Arc::clone(&opener);
        let handle = std::thread::spawn(move || {
            let connection = BrokerConnection::connect(&endpoint).unwrap();
            run_broker_server(
                connection,
                "expected-token",
                "linux",
                opener_thread.as_ref(),
            )
        });
        let result = listener.accept_and_open(request.clone(), Duration::from_secs(5));
        assert!(result.is_err());
        let _ = handle.join();

        // Stale/wrong identity is rejected.
        let listener = BrokerListener::bind().unwrap();
        let endpoint = listener.endpoint().to_string();
        let token = listener.token().to_string();
        let opener_thread = Arc::clone(&opener);
        let handle = std::thread::spawn(move || {
            let connection = BrokerConnection::connect(&endpoint).unwrap();
            run_broker_server(connection, &token, "linux", opener_thread.as_ref())
        });
        let mut wrong = request.clone();
        wrong.stable_id = "vol-stale".into();
        let error = listener
            .accept_and_open(wrong, Duration::from_secs(5))
            .unwrap_err();
        assert!(error.contains("IDENTITY_MISMATCH"));
        let _ = handle.join();
    }

    #[test]
    fn broker_write_session_writes_and_flushes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("disk.img");
        let (stable_id, offset, size, index) = tiny_gpt_image(&path);
        let request = BrokerOpenRequest {
            device: "test-device".into(),
            offset,
            size,
            stable_id,
            partition_index: index,
            device_serial: Some("serial-test".into()),
            writable: true,
        };
        let listener = BrokerListener::bind().unwrap();
        let endpoint = listener.endpoint().to_string();
        let token = listener.token().to_string();
        let opener = Arc::new(TestOpener { path: path.clone() });
        let handle = std::thread::spawn(move || {
            let connection = BrokerConnection::connect(&endpoint).unwrap();
            run_broker_server(connection, &token, "linux", opener.as_ref())
        });
        let device = listener
            .accept_and_open(request, Duration::from_secs(5))
            .unwrap();
        device.write_at(510, &[0x12, 0x34]).unwrap();
        device.flush().unwrap();
        drop(device);
        let _ = handle.join();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(
            &bytes[offset as usize + 510..offset as usize + 512],
            &[0x12, 0x34]
        );
    }
}
