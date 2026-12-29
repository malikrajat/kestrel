//! FAT12/16/32 and exFAT (read/write) plus ISO 9660 / UDF (read-only)
//! drivers built on the permissive `hadris-*` Rust filesystem crates.

use super::path::{join_inner_path, normalize_inner_path, MAX_INNER_PATH_BYTES};
use super::{
    absolute_inner_path, FsCapabilities, VolumeChunkSource, VolumeEntry, VolumeFs, VolumeFsError,
    VolumeInfo, VolumeItemKind, VolumeMetadata, VolumeProgress, VolumeReadAt,
};
use crate::block::BlockDevice;
use crate::types::FsKind;
use hadris_fat::exfat::sync::ExFatFs;
use hadris_fat::sync::FatFs;
use hadris_fs::sync::{File as HadrisFile, FileSystem as _, Volume};
use hadris_fs::{Attributes, FileType, MountOptions, OpenOptions, Resolve};
use hadris_io::{Error as HadrisError, ErrorKind, ErrorType};
use hadris_iso::sync::IsoFs;
use hadris_ntfs::sync::NtfsFs as HadrisNtfsFs;
use hadris_storage::sync::BlockDevice as HadrisBlockDevice;
use hadris_storage::{BlockIndex, BlockSize};
use hadris_udf::sync::UdfFs;
use std::sync::Arc;

const DEVICE_BLOCK_SIZE: u32 = 512;
const WRITE_CHUNK: usize = 256 * 1024;

static SYSTEM_CLOCK: hadris_fs::SystemClock = hadris_fs::SystemClock;

struct HadrisDevice {
    inner: Arc<dyn BlockDevice>,
    block_size: BlockSize,
    writable: bool,
}

impl std::fmt::Debug for HadrisDevice {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HadrisDevice")
            .field("len", &self.inner.len())
            .field("block_size", &self.block_size.get())
            .field("writable", &self.writable)
            .finish()
    }
}

impl HadrisDevice {
    fn new(inner: Arc<dyn BlockDevice>, writable: bool) -> Result<Self, VolumeFsError> {
        let block_size = BlockSize::new(DEVICE_BLOCK_SIZE)
            .ok_or_else(|| VolumeFsError::Io("Invalid device block size.".to_string()))?;
        let writable = writable && inner.writable();
        Ok(Self {
            inner,
            block_size,
            writable,
        })
    }

    fn byte_offset(&self, first: BlockIndex) -> Result<u64, HadrisError<VolumeFsError>> {
        first
            .get()
            .checked_mul(u64::from(self.block_size.get()))
            .ok_or_else(|| HadrisError::new(ErrorKind::InvalidInput, "block offset overflow"))
    }

    fn check_range(
        &self,
        first: BlockIndex,
        len: usize,
    ) -> Result<u64, HadrisError<VolumeFsError>> {
        if !len.is_multiple_of(self.block_size.get() as usize) {
            return Err(HadrisError::new(
                ErrorKind::InvalidInput,
                "buffer is not a whole number of blocks",
            ));
        }
        let offset = self.byte_offset(first)?;
        let end = offset
            .checked_add(len as u64)
            .ok_or_else(|| HadrisError::new(ErrorKind::InvalidInput, "block range overflow"))?;
        if end > self.inner.len() {
            return Err(HadrisError::new(
                ErrorKind::InvalidInput,
                "block range past the end of the volume",
            ));
        }
        Ok(offset)
    }
}

impl ErrorType for HadrisDevice {
    type Error = VolumeFsError;
}

impl HadrisBlockDevice for HadrisDevice {
    fn block_size(&self) -> BlockSize {
        self.block_size
    }

    fn block_count(&self) -> u64 {
        self.inner.len() / u64::from(DEVICE_BLOCK_SIZE)
    }

    fn writable(&self) -> bool {
        self.writable
    }

    fn read_blocks(
        &mut self,
        first: BlockIndex,
        buf: &mut [u8],
    ) -> Result<(), HadrisError<VolumeFsError>> {
        let offset = self.check_range(first, buf.len())?;
        self.inner
            .read_at(offset, buf)
            .map_err(|error| HadrisError::device(VolumeFsError::Io(error.0), "block read failed"))
    }

    fn write_blocks(
        &mut self,
        first: BlockIndex,
        buf: &[u8],
    ) -> Result<(), HadrisError<VolumeFsError>> {
        if !self.writable || !self.inner.writable() {
            return Err(HadrisError::new(ErrorKind::ReadOnly, "device is read-only"));
        }
        let offset = self.check_range(first, buf.len())?;
        self.inner
            .write_at(offset, buf)
            .map_err(|error| HadrisError::device(VolumeFsError::Io(error.0), "block write failed"))
    }

    fn flush(&mut self) -> Result<(), HadrisError<VolumeFsError>> {
        self.inner
            .flush()
            .map_err(|error| HadrisError::device(VolumeFsError::Io(error.0), "block flush failed"))
    }
}

fn map_hadris_error(error: HadrisError<VolumeFsError>) -> VolumeFsError {
    let kind = error.kind();
    let message = error.to_string();
    if let Some(device) = error.into_device_error() {
        return device;
    }
    match kind {
        ErrorKind::NotFound => {
            VolumeFsError::NotFound("The file or folder could not be found.".into())
        }
        ErrorKind::AlreadyExists => {
            VolumeFsError::AlreadyExists("An item with that name already exists.".into())
        }
        ErrorKind::NotADirectory => {
            VolumeFsError::NotADirectory("The location is not a folder.".into())
        }
        ErrorKind::IsADirectory => {
            VolumeFsError::Unsupported("The selected item is a folder, not a file.".into())
        }
        ErrorKind::DirectoryNotEmpty => {
            VolumeFsError::DirectoryNotEmpty("The folder is not empty.".into())
        }
        ErrorKind::NoSpace => {
            VolumeFsError::DiskFull("There is not enough free space on the volume.".into())
        }
        ErrorKind::ReadOnly => {
            VolumeFsError::ReadOnly("This volume is opened read-only. Enable editing first.".into())
        }
        ErrorKind::NameTooLong => VolumeFsError::NameTooLong(message),
        ErrorKind::FileTooLarge => VolumeFsError::TooLarge(message),
        ErrorKind::InvalidInput => VolumeFsError::InvalidName(message),
        ErrorKind::Unsupported => VolumeFsError::Unsupported(message),
        ErrorKind::Corrupt | ErrorKind::NotRecognized => {
            VolumeFsError::Corrupt(format!("The volume appears to be damaged: {message}"))
        }
        ErrorKind::LimitExceeded => VolumeFsError::TooLarge(message),
        ErrorKind::Symlink => VolumeFsError::Unsupported(
            "The symbolic link could not be resolved inside this volume.".into(),
        ),
        ErrorKind::Busy => VolumeFsError::Busy("The item is in use.".into()),
        _ => VolumeFsError::Io(format!("The volume could not be read: {message}")),
    }
}

fn map_mount_error(error: hadris_fs::MountError<HadrisDevice, VolumeFsError>) -> VolumeFsError {
    map_hadris_error(error.into_error())
}

fn timestamp_ms(value: Option<hadris_fs::DateTime>) -> Option<i64> {
    value.map(|datetime| {
        datetime
            .unix_seconds()
            .saturating_mul(1000)
            .saturating_add(i64::from(datetime.nanoseconds() / 1_000_000))
    })
}

fn file_type(kind: FileType) -> (VolumeItemKind, bool) {
    if kind.is_dir() {
        (VolumeItemKind::Folder, false)
    } else if kind.is_symlink() {
        (VolumeItemKind::File, true)
    } else {
        (VolumeItemKind::File, false)
    }
}

fn metadata_to_volume(meta: &hadris_fs::Metadata) -> VolumeMetadata {
    let (kind, is_symlink) = file_type(meta.file_type());
    let attributes = meta.attributes();
    VolumeMetadata {
        kind,
        size: if kind.is_folder() { 0 } else { meta.len() },
        modified_ms: timestamp_ms(meta.modified()),
        created_ms: timestamp_ms(meta.created()),
        hidden: attributes.contains(Attributes::HIDDEN),
        read_only: attributes.contains(Attributes::READ_ONLY),
        is_symlink,
    }
}

enum Backend {
    Fat(Volume<FatFs<HadrisDevice>>),
    Exfat(Volume<ExFatFs<HadrisDevice>>),
    Ntfs(Volume<HadrisNtfsFs<HadrisDevice>>),
    Iso(Volume<IsoFs<HadrisDevice>>),
    Udf(Volume<UdfFs<HadrisDevice>>),
}

macro_rules! with_backend {
    ($backend:expr, $volume:ident => $body:expr) => {
        match $backend {
            Backend::Fat($volume) => $body,
            Backend::Exfat($volume) => $body,
            Backend::Ntfs($volume) => $body,
            Backend::Iso($volume) => $body,
            Backend::Udf($volume) => $body,
        }
    };
}

pub struct HadrisFs {
    backend: Backend,
    info: VolumeInfo,
    capabilities: FsCapabilities,
}

impl HadrisFs {
    /// Mounts a FAT/exFAT/ISO/UDF volume. FAT/exFAT are writable only when
    /// `writable` is true and the volume is clean.
    pub fn open(
        kind: FsKind,
        device: Arc<dyn BlockDevice>,
        writable: bool,
        dirty: bool,
    ) -> Result<Self, VolumeFsError> {
        let capacity = device.len();
        let read_only = match kind {
            FsKind::Iso9660 | FsKind::Udf | FsKind::Ntfs => true,
            FsKind::Fat12 | FsKind::Fat16 | FsKind::Fat32 | FsKind::Exfat => {
                !writable || dirty || !device.writable()
            }
            other => {
                return Err(VolumeFsError::Unsupported(format!(
                    "{} is not handled by the FAT/exFAT/NTFS/ISO/UDF driver.",
                    other.display_name()
                )))
            }
        };
        let mut options = MountOptions::new();
        options = if read_only {
            options.read_only()
        } else {
            options.with_clock(&SYSTEM_CLOCK)
        };
        let mut ntfs_dirty = dirty;
        let mut ntfs_hibernated = false;
        let mut ntfs_uuid: Option<String> = None;
        let backend = match kind {
            FsKind::Fat12 | FsKind::Fat16 | FsKind::Fat32 => {
                let dev = HadrisDevice::new(device, !read_only)?;
                let mounted = FatFs::mount(dev, options).map_err(map_mount_error)?;
                Backend::Fat(Volume::with_resolve(mounted, Resolve::Follow))
            }
            FsKind::Exfat => {
                let dev = HadrisDevice::new(device, !read_only)?;
                let mounted = ExFatFs::mount(dev, options).map_err(map_mount_error)?;
                Backend::Exfat(Volume::with_resolve(mounted, Resolve::Follow))
            }
            FsKind::Ntfs => {
                let dev = HadrisDevice::new(device, false)?;
                let mounted = HadrisNtfsFs::mount(dev, options).map_err(map_mount_error)?;
                let diagnostics = mounted.info();
                ntfs_dirty = ntfs_dirty
                    || diagnostics.was_dirty() == Some(true)
                    || diagnostics.used_mft_mirror();
                ntfs_hibernated = diagnostics.was_hibernated() == Some(true);
                let serial = diagnostics.volume_serial();
                if serial != 0 {
                    ntfs_uuid = Some(format!("{serial:016X}"));
                }
                Backend::Ntfs(Volume::with_resolve(mounted, Resolve::Follow))
            }
            FsKind::Iso9660 => {
                let dev = HadrisDevice::new(device, false)?;
                let mounted = IsoFs::mount(dev, options).map_err(map_mount_error)?;
                Backend::Iso(Volume::with_resolve(mounted, Resolve::Follow))
            }
            FsKind::Udf => {
                let dev = HadrisDevice::new(device, false)?;
                let mounted = UdfFs::mount(dev, options).map_err(map_mount_error)?;
                Backend::Udf(Volume::with_resolve(mounted, Resolve::Follow))
            }
            _ => unreachable!("kind checked above"),
        };
        let mut info = VolumeInfo::new(kind, capacity);
        info.uuid = ntfs_uuid;
        info.dirty = ntfs_dirty;
        info.read_only_reason = if read_only {
            Some(match kind {
                FsKind::Iso9660 | FsKind::Udf => "Optical/image filesystem — read-only.".into(),
                FsKind::Ntfs if ntfs_hibernated => {
                    "Windows hibernation/Fast Startup was detected — opened read-only.".into()
                }
                FsKind::Ntfs if ntfs_dirty => {
                    "The NTFS volume is marked dirty — opened read-only.".into()
                }
                FsKind::Ntfs if dirty => {
                    "The NTFS volume is marked dirty — opened read-only.".into()
                }
                _ if dirty => "The volume is marked dirty — opened read-only.".into(),
                _ => "Opened read-only.".into(),
            })
        } else {
            None
        };
        let capabilities = if read_only {
            FsCapabilities::read_only(true, 255)
        } else {
            let max_size = super::path::max_file_size(kind);
            FsCapabilities::writable(true, 255, max_size)
        };
        let mut fs = Self {
            backend,
            info,
            capabilities,
        };
        with_backend!(&fs.backend, volume => {
            if let Ok(mut guard) = volume.lock() {
                let mut buf = [0u8; 384];
                if let Ok(Some(label)) = guard.label(&mut buf) {
                    let label = label.to_string();
                    if !label.trim().is_empty() {
                        fs.info.label = Some(label);
                    }
                }
                if let Ok(stats) = guard.statfs() {
                    let block = u64::from(stats.block_size());
                    if stats.total_blocks() > 0 {
                        fs.info.capacity = stats.total_blocks().saturating_mul(block);
                    }
                    fs.info.free_bytes = Some(stats.free_blocks().saturating_mul(block));
                    if stats.block_size() > 0 {
                        fs.info.block_size = stats.block_size();
                    }
                }
            }
        });
        Ok(fs)
    }

    fn path_bytes(path: &str) -> Result<String, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        if normalized.len() > MAX_INNER_PATH_BYTES {
            return Err(VolumeFsError::InvalidName("The path is too long.".into()));
        }
        Ok(absolute_inner_path(&normalized))
    }
}

fn read_dir_from<F>(volume: &Volume<F>, inner: &str) -> Result<Vec<VolumeEntry>, VolumeFsError>
where
    F: hadris_fs::sync::FileSystem<DeviceError = VolumeFsError> + Send,
{
    let abs = HadrisFs::path_bytes(inner)?;
    let entries = volume.read_dir(&abs).map_err(map_hadris_error)?;
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(map_hadris_error)?;
        let name = String::from_utf8_lossy(entry.name().as_bytes()).to_string();
        if name.is_empty() || name == "." || name == ".." {
            continue;
        }
        let meta = entry.metadata();
        let (kind, is_symlink) = file_type(meta.file_type());
        let attributes = meta.attributes();
        out.push(VolumeEntry {
            path: join_inner_path(inner, &name),
            name,
            kind,
            size: if kind.is_folder() { 0 } else { meta.len() },
            modified_ms: timestamp_ms(meta.modified()),
            created_ms: timestamp_ms(meta.created()),
            hidden: attributes.contains(Attributes::HIDDEN),
            read_only: attributes.contains(Attributes::READ_ONLY),
            is_symlink,
            link_target: None,
        });
    }
    out.sort_by(|left, right| {
        right
            .kind
            .is_folder()
            .cmp(&left.kind.is_folder())
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(out)
}

fn stat_from<F>(volume: &Volume<F>, inner: &str) -> Result<VolumeMetadata, VolumeFsError>
where
    F: hadris_fs::sync::FileSystem<DeviceError = VolumeFsError> + Send,
{
    let abs = HadrisFs::path_bytes(inner)?;
    let meta = volume.metadata(&abs).map_err(map_hadris_error)?;
    Ok(metadata_to_volume(&meta))
}

enum VolumeReadHandle {
    Fat(HadrisFile<FatFs<HadrisDevice>>),
    Exfat(HadrisFile<ExFatFs<HadrisDevice>>),
    Ntfs(HadrisFile<HadrisNtfsFs<HadrisDevice>>),
    Iso(HadrisFile<IsoFs<HadrisDevice>>),
    Udf(HadrisFile<UdfFs<HadrisDevice>>),
}

impl VolumeReadAt for VolumeReadHandle {
    fn len(&self) -> u64 {
        match self {
            Self::Fat(file) => file.metadata().map(|meta| meta.len()).unwrap_or(0),
            Self::Exfat(file) => file.metadata().map(|meta| meta.len()).unwrap_or(0),
            Self::Ntfs(file) => file.metadata().map(|meta| meta.len()).unwrap_or(0),
            Self::Iso(file) => file.metadata().map(|meta| meta.len()).unwrap_or(0),
            Self::Udf(file) => file.metadata().map(|meta| meta.len()).unwrap_or(0),
        }
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<usize, VolumeFsError> {
        let result = match self {
            Self::Fat(file) => file.read_at(offset, buf),
            Self::Exfat(file) => file.read_at(offset, buf),
            Self::Ntfs(file) => file.read_at(offset, buf),
            Self::Iso(file) => file.read_at(offset, buf),
            Self::Udf(file) => file.read_at(offset, buf),
        };
        result.map_err(map_hadris_error)
    }
}

fn open_read_from<F>(
    volume: &Volume<F>,
    inner: &str,
    wrap: fn(HadrisFile<F>) -> VolumeReadHandle,
) -> Result<Box<dyn VolumeReadAt>, VolumeFsError>
where
    F: hadris_fs::sync::FileSystem<DeviceError = VolumeFsError> + Send + 'static,
{
    let abs = HadrisFs::path_bytes(inner)?;
    let file = volume
        .open(&abs, OpenOptions::new().read())
        .map_err(map_hadris_error)?;
    Ok(Box::new(wrap(file)))
}

fn write_file_into<F>(
    volume: &Volume<F>,
    inner: &str,
    source: VolumeChunkSource<'_>,
    total_size: u64,
    progress: VolumeProgress<'_>,
) -> Result<(), VolumeFsError>
where
    F: hadris_fs::sync::FileSystem<DeviceError = VolumeFsError> + Send,
{
    let abs = HadrisFs::path_bytes(inner)?;
    let file = volume
        .open(&abs, OpenOptions::new().write().create().truncate())
        .map_err(map_hadris_error)?;
    let mut buffer = vec![0u8; WRITE_CHUNK.min(total_size.max(1) as usize)];
    let mut offset = 0u64;
    while offset < total_size {
        let remaining = (total_size - offset).min(buffer.len() as u64) as usize;
        let filled = source(offset, &mut buffer[..remaining])?;
        if filled == 0 {
            break;
        }
        let mut written = 0usize;
        while written < filled {
            let count = file
                .write_at(offset + written as u64, &buffer[written..filled])
                .map_err(map_hadris_error)?;
            if count == 0 {
                return Err(VolumeFsError::Io(
                    "The volume accepted no bytes while writing.".into(),
                ));
            }
            written += count;
        }
        offset += filled as u64;
        if !progress(offset) {
            return Err(VolumeFsError::Cancelled);
        }
    }
    if offset != total_size {
        return Err(VolumeFsError::Io(format!(
            "The source ended after {offset} of {total_size} bytes."
        )));
    }
    file.sync_all().map_err(map_hadris_error)?;
    file.close().map_err(map_hadris_error)?;
    sync_volume(volume)
}

fn sync_volume<F>(volume: &Volume<F>) -> Result<(), VolumeFsError>
where
    F: hadris_fs::sync::FileSystem<DeviceError = VolumeFsError> + Send,
{
    if volume.is_failed() {
        return Err(VolumeFsError::Io(
            "The volume is no longer available.".into(),
        ));
    }
    let mut guard = volume.lock().map_err(map_hadris_error)?;
    guard.sync().map_err(map_hadris_error)
}

impl VolumeFs for HadrisFs {
    fn kind(&self) -> FsKind {
        self.info.kind
    }

    fn info(&self) -> VolumeInfo {
        self.info.clone()
    }

    fn capabilities(&self) -> FsCapabilities {
        self.capabilities
    }

    fn read_dir(&self, path: &str) -> Result<Vec<VolumeEntry>, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        with_backend!(&self.backend, volume => read_dir_from(volume, &normalized))
    }

    fn stat(&self, path: &str) -> Result<VolumeMetadata, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        with_backend!(&self.backend, volume => stat_from(volume, &normalized))
    }

    fn open_read(&self, path: &str) -> Result<Box<dyn VolumeReadAt>, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        match &self.backend {
            Backend::Fat(volume) => open_read_from(volume, &normalized, VolumeReadHandle::Fat),
            Backend::Exfat(volume) => open_read_from(volume, &normalized, VolumeReadHandle::Exfat),
            Backend::Ntfs(volume) => open_read_from(volume, &normalized, VolumeReadHandle::Ntfs),
            Backend::Iso(volume) => open_read_from(volume, &normalized, VolumeReadHandle::Iso),
            Backend::Udf(volume) => open_read_from(volume, &normalized, VolumeReadHandle::Udf),
        }
    }

    fn mkdir(&self, path: &str) -> Result<(), VolumeFsError> {
        if !self.capabilities.write {
            return Err(super::read_only_error());
        }
        let normalized = normalize_inner_path(path)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "A folder name is required.".into(),
            ));
        }
        with_backend!(&self.backend, volume => {
            volume
                .create_dir(absolute_inner_path(&normalized))
                .map_err(map_hadris_error)
        })
    }

    fn create_file(&self, path: &str) -> Result<(), VolumeFsError> {
        if !self.capabilities.write {
            return Err(super::read_only_error());
        }
        let normalized = normalize_inner_path(path)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "A file name is required.".into(),
            ));
        }
        with_backend!(&self.backend, volume => {
            let file = volume
                .open(
                    absolute_inner_path(&normalized),
                    OpenOptions::new().write().create_new(),
                )
                .map_err(map_hadris_error)?;
            file.close().map_err(map_hadris_error)
        })
    }

    fn write_file(
        &self,
        path: &str,
        source: VolumeChunkSource<'_>,
        total_size: u64,
        progress: VolumeProgress<'_>,
    ) -> Result<(), VolumeFsError> {
        if !self.capabilities.write {
            return Err(super::read_only_error());
        }
        super::path::validate_file_size(self.kind(), total_size)?;
        let normalized = normalize_inner_path(path)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "A file name is required.".into(),
            ));
        }
        with_backend!(&self.backend, volume => {
            write_file_into(volume, &normalized, source, total_size, progress)
        })
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), VolumeFsError> {
        if !self.capabilities.write {
            return Err(super::read_only_error());
        }
        let from = normalize_inner_path(from)?;
        let to = normalize_inner_path(to)?;
        if from.is_empty() || to.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "The volume root cannot be renamed.".into(),
            ));
        }
        with_backend!(&self.backend, volume => {
            volume
                .rename(absolute_inner_path(&from), absolute_inner_path(&to))
                .map_err(map_hadris_error)
        })
    }

    fn remove_file(&self, path: &str) -> Result<(), VolumeFsError> {
        if !self.capabilities.write {
            return Err(super::read_only_error());
        }
        let normalized = normalize_inner_path(path)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "The volume root cannot be removed.".into(),
            ));
        }
        with_backend!(&self.backend, volume => {
            volume
                .remove_file(absolute_inner_path(&normalized))
                .map_err(map_hadris_error)
        })
    }

    fn remove_dir(&self, path: &str) -> Result<(), VolumeFsError> {
        if !self.capabilities.write {
            return Err(super::read_only_error());
        }
        let normalized = normalize_inner_path(path)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "The volume root cannot be removed.".into(),
            ));
        }
        with_backend!(&self.backend, volume => {
            volume
                .remove_dir(absolute_inner_path(&normalized))
                .map_err(map_hadris_error)
        })
    }

    fn flush(&self) -> Result<(), VolumeFsError> {
        with_backend!(&self.backend, volume => sync_volume(volume))
    }
}

/// Exposed for tests and diagnostics.
pub fn mount_hadris(
    kind: FsKind,
    device: Arc<dyn BlockDevice>,
    writable: bool,
    dirty: bool,
) -> Result<HadrisFs, VolumeFsError> {
    HadrisFs::open(kind, device, writable, dirty)
}
