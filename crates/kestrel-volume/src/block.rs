//! Bounded block-device abstraction used by partition and filesystem parsers.
//!
//! Everything here is read-only: Phase 15.1 never writes to a device. The
//! `SliceDevice` enforces partition bounds on every read before the request
//! reaches the underlying device.

use std::fs::File;
use std::io;
use std::path::Path;

/// Error returned by volume scanners (mostly malformed or unreadable media).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeError(pub String);

impl VolumeError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

impl std::fmt::Display for VolumeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for VolumeError {}

impl From<io::Error> for VolumeError {
    fn from(error: io::Error) -> Self {
        Self(error.to_string())
    }
}

/// Random-access block source. Returns exactly `buf.len()` bytes on success;
/// implementations must be thread-safe because scans and reads can be
/// parallel. Read-only devices keep the default `write_at`/`flush`/`writable`
/// implementations, which refuse writes.
pub trait BlockDevice: Send + Sync {
    fn len(&self) -> u64;
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError>;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Whether this device/handle accepts writes. Defaults to `false`.
    fn writable(&self) -> bool {
        false
    }

    /// Writes `buf` at `offset`. Fails with a read-only error by default.
    fn write_at(&self, _offset: u64, _buf: &[u8]) -> Result<(), VolumeError> {
        Err(VolumeError::new(
            "This volume is opened read-only; enable editing first.",
        ))
    }

    /// Flushes buffered writes to stable storage. No-op for read-only
    /// devices; writable implementations override it.
    fn flush(&self) -> Result<(), VolumeError> {
        Ok(())
    }
}

/// Reads `len` bytes at `offset`, failing cleanly when the range is outside
/// the device instead of panicking or short-reading.
pub fn read_exact_at(
    device: &dyn BlockDevice,
    offset: u64,
    len: usize,
) -> Result<Vec<u8>, VolumeError> {
    let end = offset
        .checked_add(len as u64)
        .ok_or_else(|| VolumeError::new("Read range overflow."))?;
    if end > device.len() {
        return Err(VolumeError::new("Read past the end of the device."));
    }
    let mut buf = vec![0u8; len];
    device.read_at(offset, &mut buf)?;
    Ok(buf)
}

/// Reads as many bytes as are available at `offset` up to `len`. Returns
/// `None` when the offset is outside the device or the read fails.
pub fn read_prefix(device: &dyn BlockDevice, offset: u64, len: usize) -> Option<Vec<u8>> {
    let total = device.len();
    if offset >= total {
        return None;
    }
    let available = (total - offset).min(len as u64) as usize;
    let mut buf = vec![0u8; available];
    if device.read_at(offset, &mut buf).is_err() {
        return None;
    }
    Some(buf)
}

/// File-backed block device (disk images, ISO files). `open` is read-only;
/// `open_read_write` is used only by explicit write sessions for disk images.
pub struct FileDevice {
    file: File,
    len: u64,
    writable: bool,
}

impl FileDevice {
    pub fn open(path: &Path) -> Result<Self, VolumeError> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        Ok(Self {
            file,
            len,
            writable: false,
        })
    }

    /// Opens an existing disk image read-write for an explicit write session.
    pub fn open_read_write(path: &Path) -> Result<Self, VolumeError> {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)?;
        let len = file.metadata()?.len();
        Ok(Self {
            file,
            len,
            writable: true,
        })
    }
}

impl BlockDevice for FileDevice {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        if end > self.len {
            return Err(VolumeError::new("Read past the end of the file."));
        }
        read_file_exact(&self.file, offset, buf)
    }

    fn writable(&self) -> bool {
        self.writable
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
        if end > self.len {
            return Err(VolumeError::new("Write past the end of the file."));
        }
        write_file_exact(&self.file, offset, buf)
    }

    fn flush(&self) -> Result<(), VolumeError> {
        if self.writable {
            self.file.sync_data()?;
        }
        Ok(())
    }
}

#[cfg(unix)]
fn write_file_exact(file: &File, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
    use std::os::unix::fs::FileExt;
    let mut done = 0usize;
    while done < buf.len() {
        let written = file
            .write_at(&buf[done..], offset + done as u64)
            .map_err(VolumeError::from)?;
        if written == 0 {
            return Err(VolumeError::new("Unexpected write of zero bytes."));
        }
        done += written;
    }
    Ok(())
}

#[cfg(windows)]
fn write_file_exact(file: &File, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
    use std::os::windows::fs::FileExt;
    let mut done = 0usize;
    while done < buf.len() {
        let written = file
            .seek_write(&buf[done..], offset + done as u64)
            .map_err(VolumeError::from)?;
        if written == 0 {
            return Err(VolumeError::new("Unexpected write of zero bytes."));
        }
        done += written;
    }
    Ok(())
}

#[cfg(unix)]
fn read_file_exact(file: &File, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
    use std::os::unix::fs::FileExt;
    let mut done = 0usize;
    while done < buf.len() {
        let read = file
            .read_at(&mut buf[done..], offset + done as u64)
            .map_err(VolumeError::from)?;
        if read == 0 {
            return Err(VolumeError::new("Unexpected end of file."));
        }
        done += read;
    }
    Ok(())
}

#[cfg(windows)]
fn read_file_exact(file: &File, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
    use std::os::windows::fs::FileExt;
    let mut done = 0usize;
    while done < buf.len() {
        let read = file
            .seek_read(&mut buf[done..], offset + done as u64)
            .map_err(VolumeError::from)?;
        if read == 0 {
            return Err(VolumeError::new("Unexpected end of file."));
        }
        done += read;
    }
    Ok(())
}

/// A strict sub-range view over another block device. Every read is checked
/// against the slice bounds before it reaches the parent device.
pub struct SliceDevice<'a> {
    inner: &'a dyn BlockDevice,
    offset: u64,
    len: u64,
}

impl<'a> SliceDevice<'a> {
    pub fn new(inner: &'a dyn BlockDevice, offset: u64, len: u64) -> Result<Self, VolumeError> {
        let end = offset
            .checked_add(len)
            .ok_or_else(|| VolumeError::new("Partition range overflow."))?;
        if end > inner.len() {
            return Err(VolumeError::new(
                "Partition extends past the end of the device.",
            ));
        }
        Ok(Self { inner, offset, len })
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }
}

impl BlockDevice for SliceDevice<'_> {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        if end > self.len {
            return Err(VolumeError::new("Read past the end of the partition."));
        }
        let absolute = self
            .offset
            .checked_add(offset)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        self.inner.read_at(absolute, buf)
    }

    fn writable(&self) -> bool {
        self.inner.writable()
    }

    fn write_at(&self, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Write range overflow."))?;
        if end > self.len {
            return Err(VolumeError::new("Write past the end of the partition."));
        }
        let absolute = self
            .offset
            .checked_add(offset)
            .ok_or_else(|| VolumeError::new("Write range overflow."))?;
        self.inner.write_at(absolute, buf)
    }

    fn flush(&self) -> Result<(), VolumeError> {
        self.inner.flush()
    }
}

/// Owned strict sub-range view over an `Arc` block device. Used by the
/// volume provider for partition sessions so the device can outlive the
/// registry entry that created it.
pub struct SliceDeviceOwned {
    inner: std::sync::Arc<dyn BlockDevice>,
    offset: u64,
    len: u64,
}

impl SliceDeviceOwned {
    pub fn new(
        inner: std::sync::Arc<dyn BlockDevice>,
        offset: u64,
        len: u64,
    ) -> Result<Self, VolumeError> {
        let end = offset
            .checked_add(len)
            .ok_or_else(|| VolumeError::new("Partition range overflow."))?;
        if end > inner.len() {
            return Err(VolumeError::new(
                "Partition extends past the end of the device.",
            ));
        }
        Ok(Self { inner, offset, len })
    }
}

impl BlockDevice for SliceDeviceOwned {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        if end > self.len {
            return Err(VolumeError::new("Read past the end of the partition."));
        }
        let absolute = self
            .offset
            .checked_add(offset)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        self.inner.read_at(absolute, buf)
    }

    fn writable(&self) -> bool {
        self.inner.writable()
    }

    fn write_at(&self, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Write range overflow."))?;
        if end > self.len {
            return Err(VolumeError::new("Write past the end of the partition."));
        }
        let absolute = self
            .offset
            .checked_add(offset)
            .ok_or_else(|| VolumeError::new("Write range overflow."))?;
        self.inner.write_at(absolute, buf)
    }

    fn flush(&self) -> Result<(), VolumeError> {
        self.inner.flush()
    }
}

/// In-memory device used by unit tests and synthetic fixtures.
#[cfg(test)]
pub(crate) struct MemoryDevice {
    data: Vec<u8>,
}

#[cfg(test)]
impl MemoryDevice {
    pub(crate) fn from_vec(data: Vec<u8>) -> Self {
        Self { data }
    }
}

#[cfg(test)]
impl BlockDevice for MemoryDevice {
    fn len(&self) -> u64 {
        self.data.len() as u64
    }

    fn writable(&self) -> bool {
        false
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        let start =
            usize::try_from(offset).map_err(|_| VolumeError::new("Read range overflow."))?;
        let end = start
            .checked_add(buf.len())
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        if end > self.data.len() {
            return Err(VolumeError::new("Read past the end of the device."));
        }
        buf.copy_from_slice(&self.data[start..end]);
        Ok(())
    }
}
