//! Read-only ext2/ext3/ext4 driver using `ext4-view` (MIT/Apache-2.0).
//!
//! `ext4-view` uses `Rc`/`RefCell` internally and is not `Send`, so the
//! filesystem is loaded per operation from the shared bounded block device;
//! open file handles keep their own loaded filesystem for the duration of a
//! read/copy operation on one worker thread.

use super::path::{join_inner_path, normalize_inner_path};
use super::{
    absolute_inner_path, FsCapabilities, VolumeEntry, VolumeFs, VolumeFsError, VolumeInfo,
    VolumeItemKind, VolumeMetadata, VolumeReadAt,
};
use crate::block::BlockDevice;
use crate::types::FsKind;
use ext4_view::{Ext4, Ext4Error, Ext4Read, File as Ext4File, Metadata as Ext4Metadata};
use std::cell::RefCell;
use std::sync::Arc;

struct Ext4Source {
    device: Arc<dyn BlockDevice>,
}

impl Ext4Read for Ext4Source {
    fn read(
        &mut self,
        start_byte: u64,
        dst: &mut [u8],
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.device.read_at(start_byte, dst).map_err(|error| {
            Box::new(std::io::Error::other(error.0)) as Box<dyn std::error::Error + Send + Sync>
        })
    }
}

fn map_ext4_error(error: Ext4Error) -> VolumeFsError {
    match error {
        Ext4Error::NotFound => {
            VolumeFsError::NotFound("The file or folder could not be found.".into())
        }
        Ext4Error::NotADirectory => {
            VolumeFsError::NotADirectory("The location is not a folder.".into())
        }
        Ext4Error::IsADirectory => {
            VolumeFsError::Unsupported("The selected item is a folder, not a file.".into())
        }
        Ext4Error::IsASpecialFile => VolumeFsError::Unsupported(
            "Special files (devices, sockets, pipes) cannot be read.".into(),
        ),
        Ext4Error::FileTooLarge => VolumeFsError::TooLarge("The file is too large to read.".into()),
        Ext4Error::Encrypted => {
            VolumeFsError::Unsupported("ext4 encrypted files are not supported.".into())
        }
        Ext4Error::TooManySymlinks => VolumeFsError::Unsupported(
            "The symbolic link loop could not be resolved inside the volume.".into(),
        ),
        Ext4Error::PathTooLong => VolumeFsError::InvalidName("The path is too long.".into()),
        Ext4Error::MalformedPath | Ext4Error::NotUtf8 => {
            VolumeFsError::InvalidName("The path is not valid for this volume.".into())
        }
        Ext4Error::Corrupt(corrupt) => {
            VolumeFsError::Corrupt(format!("The ext4 volume appears to be damaged: {corrupt}"))
        }
        Ext4Error::Incompatible(features) => VolumeFsError::Unsupported(format!(
            "This ext4 filesystem uses features the read-only driver does not support: {features}"
        )),
        Ext4Error::Io(io_error) => VolumeFsError::Io(format!("ext4 read failed: {io_error}")),
        Ext4Error::NotAbsolute => VolumeFsError::InvalidName("The path is not absolute.".into()),
        Ext4Error::NotASymlink => {
            VolumeFsError::InvalidName("The item is not a symbolic link.".into())
        }
        _ => VolumeFsError::Io(format!("The ext4 volume could not be read: {error}")),
    }
}

fn timestamp_ms(seconds: i64, nanoseconds: u32) -> i64 {
    seconds
        .saturating_mul(1000)
        .saturating_add(i64::from(nanoseconds / 1_000_000))
}

fn metadata_from_ext4(meta: &Ext4Metadata, name_hidden: bool) -> VolumeMetadata {
    let kind = if meta.is_dir() {
        VolumeItemKind::Folder
    } else {
        VolumeItemKind::File
    };
    let is_symlink = meta.is_symlink();
    VolumeMetadata {
        kind,
        size: if kind.is_folder() { 0 } else { meta.len() },
        modified_ms: Some(timestamp_ms(
            meta.modified().seconds(),
            meta.modified().nanoseconds(),
        )),
        created_ms: meta
            .created()
            .map(|created| timestamp_ms(created.seconds(), created.nanoseconds())),
        hidden: name_hidden,
        read_only: meta.mode() & 0o222 == 0,
        is_symlink,
    }
}

struct Ext4ReadAt {
    _fs: Ext4,
    file: RefCell<Ext4File>,
    len: u64,
}

impl VolumeReadAt for Ext4ReadAt {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<usize, VolumeFsError> {
        if offset >= self.len || buf.is_empty() {
            return Ok(0);
        }
        let mut file = self.file.borrow_mut();
        file.seek_to(offset).map_err(map_ext4_error)?;
        let mut done = 0usize;
        let max = ((self.len - offset).min(buf.len() as u64)) as usize;
        while done < max {
            let read = file
                .read_bytes(&mut buf[done..max])
                .map_err(map_ext4_error)?;
            if read == 0 {
                break;
            }
            done += read;
        }
        Ok(done)
    }
}

pub struct Ext4Fs {
    device: Arc<dyn BlockDevice>,
    info: VolumeInfo,
}

impl Ext4Fs {
    pub fn open(
        kind: FsKind,
        device: Arc<dyn BlockDevice>,
        dirty: bool,
    ) -> Result<Self, VolumeFsError> {
        let capacity = device.len();
        let source = Ext4Source {
            device: Arc::clone(&device),
        };
        let fs = Ext4::load(Box::new(source)).map_err(map_ext4_error)?;
        let label = fs
            .label()
            .to_str()
            .ok()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let uuid = Some(format!("{}", fs.uuid()));
        let mut info = VolumeInfo::new(kind, capacity);
        info.label = label;
        info.uuid = uuid;
        info.dirty = dirty;
        info.journaled = !matches!(kind, FsKind::Ext2);
        info.read_only_reason = Some(if dirty {
            "The ext filesystem needs journal recovery — opened read-only.".into()
        } else if info.journaled {
            "Journaled ext2/3/4 is read-only in the Kestrel driver (journal is never replayed)."
                .into()
        } else {
            "ext2/3/4 is read-only in the Kestrel driver.".into()
        });
        Ok(Self { device, info })
    }

    fn load(&self) -> Result<Ext4, VolumeFsError> {
        Ext4::load(Box::new(Ext4Source {
            device: Arc::clone(&self.device),
        }))
        .map_err(map_ext4_error)
    }
}

impl VolumeFs for Ext4Fs {
    fn kind(&self) -> FsKind {
        self.info.kind
    }

    fn info(&self) -> VolumeInfo {
        self.info.clone()
    }

    fn capabilities(&self) -> FsCapabilities {
        FsCapabilities::read_only(false, 255)
    }

    fn read_dir(&self, path: &str) -> Result<Vec<VolumeEntry>, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        let fs = self.load()?;
        let abs = absolute_inner_path(&normalized);
        let dir = fs.read_dir(abs.as_str()).map_err(map_ext4_error)?;
        let mut out = Vec::new();
        for entry in dir {
            let entry = entry.map_err(map_ext4_error)?;
            let name = entry.file_name().display().to_string();
            if name.is_empty() || name == "." || name == ".." {
                continue;
            }
            let meta = entry.metadata().map_err(map_ext4_error)?;
            let hidden = name.starts_with('.');
            let metadata = metadata_from_ext4(&meta, hidden);
            out.push(VolumeEntry {
                path: join_inner_path(&normalized, &name),
                name,
                kind: metadata.kind,
                size: metadata.size,
                modified_ms: metadata.modified_ms,
                created_ms: metadata.created_ms,
                hidden: metadata.hidden,
                read_only: metadata.read_only,
                is_symlink: metadata.is_symlink,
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

    fn stat(&self, path: &str) -> Result<VolumeMetadata, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        let fs = self.load()?;
        let abs = absolute_inner_path(&normalized);
        let name_hidden = super::path::file_name_of(&normalized).starts_with('.');
        let meta = if normalized.is_empty() {
            fs.metadata(abs.as_str()).map_err(map_ext4_error)?
        } else {
            fs.symlink_metadata(abs.as_str()).map_err(map_ext4_error)?
        };
        let mut result = metadata_from_ext4(&meta, name_hidden);
        if result.is_symlink {
            // Follow in-volume links for the target metadata/size while
            // keeping the symlink flag visible.
            if let Ok(target) = fs.metadata(abs.as_str()) {
                let target_meta = metadata_from_ext4(&target, name_hidden);
                result.size = target_meta.size;
                result.kind = target_meta.kind;
                result.modified_ms = target_meta.modified_ms;
            }
        }
        Ok(result)
    }

    fn open_read(&self, path: &str) -> Result<Box<dyn VolumeReadAt>, VolumeFsError> {
        let normalized = normalize_inner_path(path)?;
        let fs = self.load()?;
        let abs = absolute_inner_path(&normalized);
        let meta = fs.metadata(abs.as_str()).map_err(map_ext4_error)?;
        if meta.is_dir() {
            return Err(VolumeFsError::Unsupported(
                "The selected item is a folder, not a file.".into(),
            ));
        }
        let file = fs.open(abs.as_str()).map_err(map_ext4_error)?;
        let len = meta.len();
        Ok(Box::new(Ext4ReadAt {
            _fs: fs,
            file: RefCell::new(file),
            len,
        }))
    }
}
