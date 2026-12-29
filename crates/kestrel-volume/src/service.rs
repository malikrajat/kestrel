//! Volume provider service: registrations from discovery/image scans,
//! stable `volume://` locations, session cache, explicit write sessions and
//! helper/broker orchestration (Phase 15.02+).

use crate::block::{BlockDevice, FileDevice, SliceDeviceOwned, VolumeError};
use crate::broker::{self, BrokerOpenRequest};
use crate::fs::ext4::Ext4Fs;
use crate::fs::hadris::HadrisFs;
use crate::fs::helper_proto::{
    HelperCapabilities, HelperResponse, HelperVolumeInfo, HelperVolumeSelector,
};
use crate::fs::path::{
    join_inner_path, normalize_inner_path, parent_inner_path, validate_file_size, validate_new_name,
};
use crate::fs::remote::{HelperCommand, RemoteVolumeFs, DEFAULT_HELPER_TIMEOUT};
use crate::fs::{
    FsCapabilities, VolumeChunkSource, VolumeEntry, VolumeFs, VolumeFsError, VolumeInfo,
    VolumeMetadata, VolumeProgress, VolumeReadAt,
};
use crate::scan::scan_with_identity;
use crate::types::{FsKind, VolumeDeviceList, VolumeImageScan};
use kestrel_core::{Entry, EntryKind, LocationRef, ProviderKind};
use parking_lot::{Mutex, RwLock};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const BROKER_TIMEOUT: Duration = Duration::from_secs(180);

/// Launches the elevated broker helper for an endpoint/token pair. Platform
/// crates provide the UAC/pkexec implementation; tests can supply a fake or
/// connect a server thread directly.
pub trait BrokerLauncher: Send + Sync {
    fn launch(&self, endpoint: &str, token: &str) -> Result<(), String>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VolumeSource {
    Image { path: PathBuf },
    RawDevice { device: String },
}

#[derive(Debug, Clone)]
pub struct VolumeRegistration {
    pub stable_id: String,
    /// Stable id of the scanned partition (same as `stable_id` except for
    /// APFS child volumes, which share the parent container partition).
    pub source_volume_id: String,
    pub source: VolumeSource,
    pub partition_index: u32,
    pub offset: u64,
    pub size: u64,
    pub fs_kind: FsKind,
    pub label: String,
    pub name: String,
    pub device_serial: Option<String>,
    pub dirty: bool,
    pub helper_format: Option<String>,
    pub helper_selector: Option<HelperVolumeSelector>,
    pub helper_encrypted: bool,
    pub container_stable_id: Option<String>,
    pub os_mounted: bool,
    pub mount_point: Option<String>,
}

/// Stable location path: `<stable-id>/<partition-index>/<inner-path>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeLocationPath {
    pub device_id: String,
    pub partition_index: u32,
    pub inner: String,
}

impl VolumeLocationPath {
    pub fn parse(path: &str) -> Result<Self, VolumeFsError> {
        let mut parts = path.splitn(3, '/');
        let device_id = parts.next().unwrap_or("");
        let partition = parts.next().unwrap_or("");
        let inner = parts.next().unwrap_or("");
        let valid_device_id = !device_id.is_empty()
            && device_id
                .chars()
                .next()
                .is_some_and(|ch| ch.is_ascii_alphanumeric())
            && device_id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'));
        if !valid_device_id {
            return Err(VolumeFsError::InvalidName(
                "The volume location id is not valid.".into(),
            ));
        }
        let partition_index = partition
            .parse::<u32>()
            .map_err(|_| VolumeFsError::InvalidName("The partition index is not valid.".into()))?;
        let inner = normalize_inner_path(inner)?;
        Ok(Self {
            device_id: device_id.to_string(),
            partition_index,
            inner,
        })
    }

    pub fn to_path(&self) -> String {
        format!(
            "{}/{}/{}",
            self.device_id,
            self.partition_index,
            self.inner.trim_matches('/')
        )
    }
}

/// Encodes a full volume location path as an opaque entry id for previews,
/// clipboard and operations (`volume-entry:<hex>`).
pub fn volume_entry_id(full_location_path: &str) -> String {
    let mut hex = String::with_capacity(full_location_path.len() * 2);
    for byte in full_location_path.as_bytes() {
        hex.push_str(&format!("{byte:02x}"));
    }
    format!("volume-entry:{hex}")
}

pub fn parse_volume_entry_id(id: &str) -> Option<VolumeLocationPath> {
    let hex = id.strip_prefix("volume-entry:")?;
    if hex.len() % 2 != 0 {
        return None;
    }
    let mut bytes = Vec::with_capacity(hex.len() / 2);
    let chars: Vec<char> = hex.chars().collect();
    let mut index = 0usize;
    while index < chars.len() {
        let hi = chars[index].to_digit(16)?;
        let lo = chars[index + 1].to_digit(16)?;
        bytes.push((hi * 16 + lo) as u8);
        index += 2;
    }
    let path = String::from_utf8(bytes).ok()?;
    VolumeLocationPath::parse(&path).ok()
}

pub fn stable_child_volume_id(
    parent_stable_id: &str,
    format: &str,
    uuid: Option<&str>,
    index: u32,
) -> String {
    let mut identity = String::new();
    identity.push_str(parent_stable_id);
    identity.push('\u{1f}');
    identity.push_str(format);
    identity.push('\u{1f}');
    identity.push_str(uuid.unwrap_or(""));
    identity.push('\u{1f}');
    identity.push_str(&index.to_string());
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in identity.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("vol-{hash:016x}")
}

/// Whether the in-app driver layer can write this filesystem safely without
/// an optional helper. Only FAT12/16/32 and exFAT qualify in this release.
pub fn in_app_write_supported(kind: FsKind) -> bool {
    matches!(
        kind,
        FsKind::Fat12 | FsKind::Fat16 | FsKind::Fat32 | FsKind::Exfat
    )
}

#[derive(Debug, Clone)]
pub struct VolumeChoice {
    pub stable_id: String,
    pub name: String,
    pub uuid: Option<String>,
    pub index: u32,
    pub encrypted: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OpenedVolume {
    pub location: LocationRef,
    pub info: VolumeInfo,
    pub capabilities: FsCapabilities,
    pub write_enabled: bool,
    pub write_available: bool,
    pub dirty: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone)]
pub enum VolumeOpenOutcome {
    Opened(OpenedVolume),
    Choose {
        container_label: String,
        container_uuid: Option<String>,
        volumes: Vec<VolumeChoice>,
    },
}

pub struct VolumeSession {
    pub registration: VolumeRegistration,
    pub fs: Arc<dyn VolumeFs>,
    pub writable: bool,
    device: Arc<dyn BlockDevice>,
}

impl VolumeSession {
    fn location_path(&self, inner: &str) -> String {
        VolumeLocationPath {
            device_id: self.registration.stable_id.clone(),
            partition_index: self.registration.partition_index,
            inner: inner.trim_matches('/').to_string(),
        }
        .to_path()
    }

    pub fn location(&self, inner: &str) -> LocationRef {
        let inner = inner.trim_matches('/');
        let root = if self.registration.name.trim().is_empty() {
            self.registration.label.clone()
        } else {
            self.registration.name.clone()
        };
        let root = if root.trim().is_empty() {
            format!("Vol {}", self.registration.stable_id)
        } else {
            root
        };
        let display = if inner.is_empty() {
            root
        } else {
            format!("{root}/{inner}")
        };
        LocationRef::new(ProviderKind::Volume, self.location_path(inner), display)
    }

    pub fn info(&self) -> VolumeInfo {
        let mut info = self.fs.info();
        if info.label.as_deref().unwrap_or("").trim().is_empty() {
            let fallback = if self.registration.label.trim().is_empty() {
                self.registration.name.clone()
            } else {
                self.registration.label.clone()
            };
            if !fallback.trim().is_empty() {
                info.label = Some(fallback);
            }
        }
        if info.uuid.is_none() {
            info.uuid = self
                .registration
                .helper_selector
                .as_ref()
                .and_then(|selector| match selector {
                    HelperVolumeSelector::Uuid { uuid } => Some(uuid.clone()),
                    _ => None,
                });
        }
        info.capacity = if self.registration.size > 0 {
            self.registration.size
        } else {
            info.capacity
        };
        if self.registration.dirty {
            info.dirty = true;
            if info.read_only_reason.is_none() {
                info.read_only_reason =
                    Some("The volume is marked dirty — opened read-only.".into());
            }
        }
        if !self.writable && info.read_only_reason.is_none() {
            info.read_only_reason = Some(self.read_only_reason());
        }
        info
    }

    fn read_only_reason(&self) -> String {
        if self.registration.dirty {
            "The volume is marked dirty — opened read-only.".to_string()
        } else if self.registration.os_mounted {
            "The volume is mounted by the OS; use its normal drive path to edit it.".to_string()
        } else if in_app_write_supported(self.registration.fs_kind) {
            "Opened read-only. Enable editing for this session to make changes.".to_string()
        } else if let Some(kind) = self.registration.fs_kind_as_str_for_note() {
            kind
        } else {
            "This volume is read-only in Kestrel.".to_string()
        }
    }

    pub fn capabilities(&self) -> FsCapabilities {
        let mut caps = self.fs.capabilities();
        if !self.writable
            || self.registration.dirty
            || !in_app_write_supported(self.registration.fs_kind)
        {
            caps.write = false;
            caps.create = false;
            caps.rename = false;
            caps.delete = false;
        }
        caps
    }

    fn ensure_writable(&self) -> Result<(), VolumeFsError> {
        if !self.writable {
            return Err(VolumeFsError::ReadOnly(self.read_only_reason()));
        }
        if self.registration.dirty {
            return Err(VolumeFsError::Dirty(
                "The volume is marked dirty — open it read-only until it is repaired.".into(),
            ));
        }
        Ok(())
    }

    pub fn read_dir(&self, inner: &str) -> Result<Vec<VolumeEntry>, VolumeFsError> {
        let normalized = normalize_inner_path(inner)?;
        self.fs.read_dir(&normalized)
    }

    pub fn stat(&self, inner: &str) -> Result<VolumeMetadata, VolumeFsError> {
        let normalized = normalize_inner_path(inner)?;
        self.fs.stat(&normalized)
    }

    pub fn read_dir_entries(&self, inner: &str) -> Result<Vec<Entry>, VolumeFsError> {
        let normalized = normalize_inner_path(inner)?;
        let entries = self.fs.read_dir(&normalized)?;
        let location = self.location(&normalized);
        let writable = self.capabilities().write;
        Ok(entries
            .into_iter()
            .map(|entry| {
                let full_path = self.location_path(&entry.path);
                let kind = if entry.kind.is_folder() {
                    EntryKind::Folder
                } else if entry.is_symlink {
                    EntryKind::Symlink
                } else {
                    EntryKind::File
                };
                let extension = if entry.kind.is_folder() {
                    None
                } else {
                    entry
                        .name
                        .rsplit_once('.')
                        .and_then(|(_, ext)| (!ext.is_empty()).then(|| ext.to_ascii_lowercase()))
                };
                let mut core = if entry.kind.is_folder() {
                    Entry::folder(
                        volume_entry_id(&full_path),
                        location.clone(),
                        entry.name.clone(),
                    )
                } else {
                    Entry::file(
                        volume_entry_id(&full_path),
                        location.clone(),
                        entry.name.clone(),
                        entry.size,
                    )
                };
                core.kind = kind;
                core.modified_ms = entry.modified_ms;
                core.created_ms = entry.created_ms;
                core.hidden = entry.hidden;
                core.read_only = entry.read_only || !writable;
                core.is_symlink = entry.is_symlink;
                core.extension = extension;
                core.kind_label = Some(if entry.kind.is_folder() {
                    "Folder".to_string()
                } else if entry.is_symlink {
                    "Link".to_string()
                } else {
                    "File".to_string()
                });
                core
            })
            .collect())
    }

    pub fn open_read(&self, inner: &str) -> Result<Box<dyn VolumeReadAt>, VolumeFsError> {
        let normalized = normalize_inner_path(inner)?;
        self.fs.open_read(&normalized)
    }

    pub fn mkdir(&self, inner: &str) -> Result<(), VolumeFsError> {
        self.ensure_writable()?;
        let normalized = normalize_inner_path(inner)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "A folder name is required.".into(),
            ));
        }
        let name = normalized.rsplit('/').next().unwrap_or("");
        validate_new_name(self.registration.fs_kind, name)?;
        self.fs.mkdir(&normalized)
    }

    pub fn create_file(&self, inner: &str) -> Result<(), VolumeFsError> {
        self.ensure_writable()?;
        let normalized = normalize_inner_path(inner)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "A file name is required.".into(),
            ));
        }
        let name = normalized.rsplit('/').next().unwrap_or("");
        validate_new_name(self.registration.fs_kind, name)?;
        self.fs.create_file(&normalized)
    }

    pub fn write_file(
        &self,
        inner: &str,
        source: VolumeChunkSource<'_>,
        total_size: u64,
        progress: VolumeProgress<'_>,
    ) -> Result<(), VolumeFsError> {
        self.ensure_writable()?;
        let normalized = normalize_inner_path(inner)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "A file name is required.".into(),
            ));
        }
        let name = normalized.rsplit('/').next().unwrap_or("");
        validate_new_name(self.registration.fs_kind, name)?;
        validate_file_size(self.registration.fs_kind, total_size)?;
        self.fs
            .write_file(&normalized, source, total_size, progress)
    }

    pub fn rename(&self, from: &str, to: &str) -> Result<(), VolumeFsError> {
        self.ensure_writable()?;
        let from = normalize_inner_path(from)?;
        let to = normalize_inner_path(to)?;
        if from.is_empty() || to.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "The volume root cannot be renamed.".into(),
            ));
        }
        let new_name = to.rsplit('/').next().unwrap_or("");
        validate_new_name(self.registration.fs_kind, new_name)?;
        self.fs.rename(&from, &to)
    }

    pub fn remove_file(&self, inner: &str) -> Result<(), VolumeFsError> {
        self.ensure_writable()?;
        let normalized = normalize_inner_path(inner)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "The volume root cannot be deleted.".into(),
            ));
        }
        self.fs.remove_file(&normalized)
    }

    pub fn remove_dir(&self, inner: &str) -> Result<(), VolumeFsError> {
        self.ensure_writable()?;
        let normalized = normalize_inner_path(inner)?;
        if normalized.is_empty() {
            return Err(VolumeFsError::InvalidName(
                "The volume root cannot be deleted.".into(),
            ));
        }
        self.fs.remove_dir(&normalized)
    }

    pub fn flush(&self) -> Result<(), VolumeFsError> {
        if self.writable {
            self.fs.flush()?;
            self.device
                .flush()
                .map_err(|error| VolumeFsError::Io(error.0))?;
        }
        Ok(())
    }

    pub fn join(&self, parent: &str, name: &str) -> String {
        join_inner_path(parent, name)
    }
}

impl Drop for VolumeSession {
    fn drop(&mut self) {
        if self.writable {
            let _ = self.fs.flush();
            let _ = self.device.flush();
        }
    }
}

trait FsKindNote {
    fn fs_kind_as_str_for_note(&self) -> Option<String>;
}

impl FsKindNote for VolumeRegistration {
    fn fs_kind_as_str_for_note(&self) -> Option<String> {
        match self.fs_kind {
            FsKind::Ntfs => Some("NTFS is read-only in the in-app volume driver.".to_string()),
            FsKind::Ext2 | FsKind::Ext3 | FsKind::Ext4 => Some(
                "ext2/3/4 is read-only here; the optional ext write helper is not installed."
                    .to_string(),
            ),
            FsKind::Apfs => {
                Some("APFS is read-only outside macOS (never writable on Windows/Linux).".into())
            }
            FsKind::HfsPlus | FsKind::Hfs => Some(
                "HFS+/HFSX is read-only in Kestrel on this platform.".to_string(),
            ),
            FsKind::Iso9660 | FsKind::Udf => {
                Some("Optical/image filesystems are read-only.".to_string())
            }
            FsKind::Bitlocker | FsKind::Luks => {
                Some("Encrypted volume — unlock is required before browsing.".to_string())
            }
            FsKind::Btrfs | FsKind::Xfs | FsKind::Refs | FsKind::Swap | FsKind::Lvm2 => Some(
                format!(
                    "{} is detected on this volume, but no safe in-app reader is available on this host.",
                    self.fs_kind.display_name()
                ),
            ),
            _ => None,
        }
    }
}

struct EmptyDevice;

impl BlockDevice for EmptyDevice {
    fn len(&self) -> u64 {
        0
    }

    fn read_at(&self, _offset: u64, _buf: &mut [u8]) -> Result<(), VolumeError> {
        Err(VolumeError::new("No device."))
    }
}

pub struct VolumeManager {
    host: String,
    registrations: RwLock<HashMap<String, VolumeRegistration>>,
    sessions: Mutex<HashMap<String, Arc<VolumeSession>>>,
    write_enabled: Mutex<HashSet<String>>,
    remembered: Mutex<HashSet<String>>,
    consent_path: Mutex<Option<PathBuf>>,
    helper_command: Mutex<Option<HelperCommand>>,
    helper_caps: Mutex<Option<Option<HelperCapabilities>>>,
    broker_launcher: Mutex<Option<Arc<dyn BrokerLauncher>>>,
    helper_timeout: Duration,
}

impl VolumeManager {
    pub fn new(host: impl Into<String>) -> Self {
        let helper_command = crate::fs::default_helper_command();
        Self {
            host: host.into(),
            registrations: RwLock::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            write_enabled: Mutex::new(HashSet::new()),
            remembered: Mutex::new(HashSet::new()),
            consent_path: Mutex::new(None),
            helper_command: Mutex::new(helper_command),
            helper_caps: Mutex::new(None),
            broker_launcher: Mutex::new(None),
            helper_timeout: DEFAULT_HELPER_TIMEOUT,
        }
    }

    pub fn configure_helper_command(&self, command: Option<HelperCommand>) {
        *self.helper_command.lock() = command;
        *self.helper_caps.lock() = None;
    }

    pub fn configure_broker_launcher(&self, launcher: Option<Arc<dyn BrokerLauncher>>) {
        *self.broker_launcher.lock() = launcher;
    }

    pub fn configure_consent_path(&self, path: Option<PathBuf>) {
        *self.consent_path.lock() = path;
        self.load_consents();
    }

    pub fn set_helper_timeout(&mut self, timeout: Duration) {
        self.helper_timeout = timeout;
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    fn load_consents(&self) {
        let Some(path) = self.consent_path.lock().clone() else {
            return;
        };
        let Ok(bytes) = std::fs::read(&path) else {
            return;
        };
        let Ok(list) = serde_json::from_slice::<Vec<String>>(&bytes) else {
            return;
        };
        let mut remembered = self.remembered.lock();
        remembered.extend(list);
    }

    fn save_consents(&self) {
        let Some(path) = self.consent_path.lock().clone() else {
            return;
        };
        let list: Vec<String> = self.remembered.lock().iter().cloned().collect();
        let Ok(bytes) = serde_json::to_vec(&list) else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let temp = path.with_extension("json.tmp");
        if std::fs::write(&temp, &bytes).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600));
            }
            let _ = std::fs::rename(&temp, &path);
        }
    }

    pub fn is_write_remembered(&self, stable_id: &str) -> bool {
        self.remembered.lock().contains(stable_id)
    }

    fn helper_command(&self) -> Option<HelperCommand> {
        self.helper_command.lock().clone()
    }

    pub fn helper_capabilities(&self) -> Option<HelperCapabilities> {
        if let Some(cached) = self.helper_caps.lock().clone() {
            return cached;
        }
        let result = self.helper_command().and_then(|command| {
            RemoteVolumeFs::probe(
                &command,
                Arc::new(EmptyDevice) as Arc<dyn BlockDevice>,
                self.helper_timeout,
            )
            .ok()
        });
        *self.helper_caps.lock() = Some(result.clone());
        result
    }

    fn helper_format_for(kind: FsKind) -> Option<&'static str> {
        match kind {
            FsKind::Apfs => Some("apfs"),
            FsKind::HfsPlus => Some("hfsplus"),
            _ => None,
        }
    }

    fn fs_kind_from_name(name: &str) -> FsKind {
        match name.trim().to_ascii_lowercase().as_str() {
            "apfs" => FsKind::Apfs,
            "hfsplus" | "hfs+" | "hfsx" => FsKind::HfsPlus,
            _ => FsKind::Unknown,
        }
    }

    pub fn register_device_list(&self, list: &VolumeDeviceList) -> usize {
        let mut registrations = self.registrations.write();
        let mut registered = 0usize;
        for device in &list.devices {
            if device.id.starts_with("drive:") {
                continue;
            }
            let Some(device_path) = raw_device_path(&device.id) else {
                continue;
            };
            let serial = device.serial.clone();
            for volume in &device.volumes {
                if volume.stable_id.is_empty() {
                    continue;
                }
                let helper_format = Self::helper_format_for(volume.fs.kind).map(str::to_string);
                let registration = VolumeRegistration {
                    stable_id: volume.stable_id.clone(),
                    source_volume_id: volume.stable_id.clone(),
                    source: VolumeSource::RawDevice {
                        device: device_path.clone(),
                    },
                    partition_index: volume.index,
                    offset: volume.offset,
                    size: volume.size,
                    fs_kind: volume.fs.kind,
                    label: volume
                        .fs
                        .label
                        .clone()
                        .unwrap_or_else(|| volume.name.clone()),
                    name: volume.name.clone(),
                    device_serial: serial.clone(),
                    dirty: volume.fs.dirty == Some(true),
                    helper_format,
                    helper_selector: None,
                    helper_encrypted: false,
                    container_stable_id: None,
                    os_mounted: volume.mounted,
                    mount_point: volume.mount_point.clone(),
                };
                registrations.insert(registration.stable_id.clone(), registration);
                registered += 1;
            }
        }
        registered
    }

    pub fn register_image_scan(&self, scan: &VolumeImageScan) -> usize {
        let mut registrations = self.registrations.write();
        let mut registered = 0usize;
        let path = PathBuf::from(&scan.path);
        for volume in &scan.volumes {
            if volume.stable_id.is_empty() {
                continue;
            }
            let helper_format = Self::helper_format_for(volume.fs.kind).map(str::to_string);
            let registration = VolumeRegistration {
                stable_id: volume.stable_id.clone(),
                source_volume_id: volume.stable_id.clone(),
                source: VolumeSource::Image { path: path.clone() },
                partition_index: volume.index,
                offset: volume.offset,
                size: volume.size,
                fs_kind: volume.fs.kind,
                label: volume
                    .fs
                    .label
                    .clone()
                    .unwrap_or_else(|| volume.name.clone()),
                name: volume.name.clone(),
                device_serial: None,
                dirty: volume.fs.dirty == Some(true),
                helper_format,
                helper_selector: None,
                helper_encrypted: false,
                container_stable_id: None,
                os_mounted: false,
                mount_point: None,
            };
            registrations.insert(registration.stable_id.clone(), registration);
            registered += 1;
        }
        registered
    }

    pub fn registration(&self, stable_id: &str) -> Option<VolumeRegistration> {
        self.registrations.read().get(stable_id).cloned()
    }

    pub fn registrations(&self) -> Vec<VolumeRegistration> {
        self.registrations.read().values().cloned().collect()
    }

    pub fn write_available(&self, registration: &VolumeRegistration) -> bool {
        if registration.dirty || registration.os_mounted {
            return false;
        }
        if in_app_write_supported(registration.fs_kind) {
            return true;
        }
        match registration.fs_kind {
            FsKind::Ext2 | FsKind::Ext3 | FsKind::Ext4 => self
                .helper_capabilities()
                .map(|caps| caps.ext4_write)
                .unwrap_or(false),
            FsKind::HfsPlus => self
                .helper_capabilities()
                .map(|caps| caps.hfsplus_write)
                .unwrap_or(false),
            _ => false,
        }
    }

    fn verify_image_identity(
        &self,
        path: &Path,
        device: &dyn BlockDevice,
        registration: &VolumeRegistration,
    ) -> Result<(), VolumeFsError> {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let salt = format!("image|{}|{}", canonical.display(), device.len());
        let scan = scan_with_identity(device, &self.host, Some(&salt));
        let matched = scan.volumes.iter().any(|volume| {
            volume.stable_id == registration.source_volume_id
                && volume.offset == registration.offset
                && volume.size == registration.size
        });
        if matched {
            Ok(())
        } else {
            Err(VolumeFsError::IdentityMismatch(
                "The disk image no longer matches the volume that was inspected (it may have changed or been replaced). Inspect it again.".into(),
            ))
        }
    }

    fn open_source_device(
        &self,
        registration: &VolumeRegistration,
        writable: bool,
    ) -> Result<Arc<dyn BlockDevice>, VolumeFsError> {
        match &registration.source {
            VolumeSource::Image { path } => {
                let device: Arc<dyn BlockDevice> = if writable {
                    Arc::new(FileDevice::open_read_write(path).map_err(|error| {
                        if error.0.contains("No such file")
                            || error.0.contains("cannot find")
                            || error.0.contains("os error 2")
                        {
                            VolumeFsError::NotFound(
                                "The disk image file could not be found.".into(),
                            )
                        } else {
                            VolumeFsError::Io(format!(
                                "The disk image could not be opened for writing: {error}"
                            ))
                        }
                    })?)
                } else {
                    Arc::new(FileDevice::open(path).map_err(|error| {
                        VolumeFsError::NotFound(format!(
                            "The disk image file could not be opened: {error}"
                        ))
                    })?)
                };
                self.verify_image_identity(path, device.as_ref(), registration)?;
                let slice = SliceDeviceOwned::new(device, registration.offset, registration.size)
                    .map_err(|error| VolumeFsError::Corrupt(error.0))?;
                Ok(Arc::new(slice))
            }
            VolumeSource::RawDevice { device } => {
                if writable && registration.os_mounted {
                    return Err(VolumeFsError::ReadOnly(
                        "This volume is mounted by the OS. Eject it or use its normal drive path to edit it."
                            .into(),
                    ));
                }
                if writable && !in_app_write_supported(registration.fs_kind) {
                    return Err(VolumeFsError::ReadOnly(
                        "This filesystem cannot be written safely in-app without an optional write helper."
                            .into(),
                    ));
                }
                let launcher = self.broker_launcher.lock().clone().ok_or_else(|| {
                    VolumeFsError::HelperMissing {
                        helper: "volume-broker".to_string(),
                        message: "Opening a physical drive directly needs the privileged volume broker helper (Administrator/root).".to_string(),
                    }
                })?;
                let request = BrokerOpenRequest {
                    device: device.clone(),
                    offset: registration.offset,
                    size: registration.size,
                    stable_id: registration.source_volume_id.clone(),
                    partition_index: registration.partition_index,
                    device_serial: registration.device_serial.clone(),
                    writable,
                };
                let launch = |endpoint: &str, token: &str| launcher.launch(endpoint, token);
                broker::open_broker_session(&launch, request, BROKER_TIMEOUT)
                    .map(|device| device as Arc<dyn BlockDevice>)
                    .map_err(map_broker_error)
            }
        }
    }

    fn open_in_process_session(
        &self,
        registration: &VolumeRegistration,
        forced_write: Option<bool>,
    ) -> Result<Arc<VolumeSession>, VolumeFsError> {
        let write_available = self.write_available(registration);
        let writable = match forced_write {
            Some(true) => {
                if !write_available {
                    return Err(VolumeFsError::ReadOnly(
                        registration
                            .fs_kind_as_str_for_note()
                            .unwrap_or_else(|| "This volume is read-only.".into()),
                    ));
                }
                true
            }
            Some(false) => false,
            None => write_available && self.is_write_remembered(&registration.stable_id),
        };
        match registration.fs_kind {
            FsKind::Fat12
            | FsKind::Fat16
            | FsKind::Fat32
            | FsKind::Exfat
            | FsKind::Ntfs
            | FsKind::Iso9660
            | FsKind::Udf
            | FsKind::Ext2
            | FsKind::Ext3
            | FsKind::Ext4 => {}
            FsKind::Hfs => {
                return Err(VolumeFsError::Unsupported(
                    "Classic HFS (non-plus) volumes are detected but not readable in Kestrel; only HFS+/HFSX are supported by the read helper.".into(),
                ))
            }
            FsKind::Bitlocker | FsKind::Luks => {
                return Err(self.encrypted_volume_error(registration.fs_kind));
            }
            FsKind::Btrfs | FsKind::Xfs | FsKind::Refs | FsKind::Swap | FsKind::Lvm2
            | FsKind::Unknown => {
                return Err(VolumeFsError::Unsupported(
                    registration
                        .fs_kind_as_str_for_note()
                        .unwrap_or_else(|| {
                            "This filesystem is detected but not readable on this host.".into()
                        }),
                ))
            }
            FsKind::Apfs | FsKind::HfsPlus => {
                return Err(VolumeFsError::Unsupported(
                    "This volume requires the read helper.".into(),
                ))
            }
        }
        let device = self.open_source_device(registration, writable)?;
        let fs: Arc<dyn VolumeFs> = match registration.fs_kind {
            FsKind::Fat12
            | FsKind::Fat16
            | FsKind::Fat32
            | FsKind::Exfat
            | FsKind::Ntfs
            | FsKind::Iso9660
            | FsKind::Udf => Arc::new(HadrisFs::open(
                registration.fs_kind,
                Arc::clone(&device),
                writable,
                registration.dirty,
            )?),
            FsKind::Ext2 | FsKind::Ext3 | FsKind::Ext4 => Arc::new(Ext4Fs::open(
                registration.fs_kind,
                Arc::clone(&device),
                registration.dirty,
            )?),
            _ => {
                return Err(VolumeFsError::Unsupported(
                    "This volume requires the read helper.".into(),
                ))
            }
        };
        if writable && !fs.capabilities().write {
            return Err(VolumeFsError::ReadOnly(
                "The filesystem driver did not confirm write support for this volume.".into(),
            ));
        }
        let session = Arc::new(VolumeSession {
            registration: registration.clone(),
            fs,
            writable,
            device,
        });
        Ok(session)
    }

    fn encrypted_volume_error(&self, kind: FsKind) -> VolumeFsError {
        let caps = self.helper_capabilities();
        let available = match kind {
            FsKind::Bitlocker => caps.map(|caps| caps.bitlocker).unwrap_or(false),
            FsKind::Luks => caps.map(|caps| caps.luks).unwrap_or(false),
            _ => false,
        };
        if available {
            return VolumeFsError::Locked {
                kind: match kind {
                    FsKind::Bitlocker => "bitlocker".into(),
                    _ => "luks".into(),
                },
                message: format!(
                    "This {} volume is locked. Enter the password or recovery key to unlock it read-only.",
                    kind.display_name()
                ),
            };
        }
        VolumeFsError::HelperMissing {
            helper: match kind {
                FsKind::Bitlocker => "bitlocker",
                _ => "luks",
            }
            .to_string(),
            message: format!(
                "The optional {} read-only unlock helper is not installed in this build. The volume is detected but cannot be opened.",
                kind.display_name()
            ),
        }
    }

    fn helper_required_error(&self, kind: FsKind) -> VolumeFsError {
        let format = match kind {
            FsKind::Apfs => "APFS",
            FsKind::HfsPlus => "HFS+",
            _ => "filesystem",
        };
        VolumeFsError::HelperMissing {
            helper: format!("{} read", format.to_ascii_lowercase()),
            message: format!(
                "The optional {format} read helper is not installed or could not be started. The volume is detected but cannot be browsed."
            ),
        }
    }

    fn register_helper_child(
        &self,
        parent: &VolumeRegistration,
        format: &str,
        info: &HelperVolumeInfo,
        selector: HelperVolumeSelector,
    ) -> VolumeRegistration {
        let stable_id =
            stable_child_volume_id(&parent.stable_id, format, info.uuid.as_deref(), info.index);
        let kind = Self::fs_kind_from_name(&info.kind).if_unknown(parent.fs_kind);
        let registration = VolumeRegistration {
            stable_id,
            source_volume_id: parent.source_volume_id.clone(),
            source: parent.source.clone(),
            partition_index: parent.partition_index,
            offset: parent.offset,
            size: parent.size,
            fs_kind: kind,
            label: info.name.clone(),
            name: info.name.clone(),
            device_serial: parent.device_serial.clone(),
            dirty: parent.dirty,
            helper_format: Some(format.to_string()),
            helper_selector: Some(selector),
            helper_encrypted: info.encrypted,
            container_stable_id: Some(parent.stable_id.clone()),
            os_mounted: parent.os_mounted,
            mount_point: parent.mount_point.clone(),
        };
        self.registrations
            .write()
            .insert(registration.stable_id.clone(), registration.clone());
        registration
    }

    fn open_helper_session(
        &self,
        registration: &VolumeRegistration,
        password: Option<&str>,
    ) -> Result<Arc<VolumeSession>, VolumeFsError> {
        if registration
            .helper_format
            .as_deref()
            .or_else(|| Self::helper_format_for(registration.fs_kind))
            .is_none()
        {
            return Err(VolumeFsError::Unsupported(
                "No read helper handles this filesystem.".into(),
            ));
        }
        if registration.helper_encrypted && password.is_none() {
            return Err(VolumeFsError::Locked {
                kind: "filevault".into(),
                message: "This APFS volume is software-encrypted (FileVault). Enter the password or recovery key to unlock it read-only.".into(),
            });
        }
        let command = self
            .helper_command()
            .ok_or_else(|| self.helper_required_error(registration.fs_kind))?;
        let device = self.open_source_device(registration, false)?;
        let pointer_device = Arc::clone(&device);
        let fs = RemoteVolumeFs::open(
            &command,
            registration.fs_kind,
            pointer_device,
            registration.helper_selector.clone(),
            password.map(str::to_string),
            self.helper_timeout,
        )?;
        let session = Arc::new(VolumeSession {
            registration: registration.clone(),
            fs: Arc::new(fs),
            writable: false,
            device,
        });
        Ok(session)
    }

    fn cache_session(&self, session: Arc<VolumeSession>) {
        let stable_id = session.registration.stable_id.clone();
        if session.writable {
            self.write_enabled.lock().insert(stable_id.clone());
        }
        self.sessions.lock().insert(stable_id, session);
    }

    pub fn open(
        &self,
        stable_id: &str,
        password: Option<&str>,
        selector: Option<HelperVolumeSelector>,
    ) -> Result<VolumeOpenOutcome, VolumeFsError> {
        let registration = self.registration(stable_id).ok_or_else(|| {
            VolumeFsError::NotFound(
                "This volume is no longer available. Refresh Volumes on this PC and try again."
                    .into(),
            )
        })?;
        if let Some(session) = self.sessions.lock().get(stable_id).cloned() {
            if selector.is_none() && password.is_none() {
                return Ok(VolumeOpenOutcome::Opened(
                    self.opened_from_session(&session),
                ));
            }
        }
        if let Some(format) = registration.helper_format.clone() {
            return self.open_helper_flow(&registration, &format, password, selector);
        }
        // Non-helper volume.
        let session = self.open_in_process_session(&registration, None)?;
        self.cache_session(Arc::clone(&session));
        Ok(VolumeOpenOutcome::Opened(
            self.opened_from_session(&session),
        ))
    }

    fn open_helper_flow(
        &self,
        registration: &VolumeRegistration,
        format: &str,
        password: Option<&str>,
        selector: Option<HelperVolumeSelector>,
    ) -> Result<VolumeOpenOutcome, VolumeFsError> {
        let effective_selector = selector.or_else(|| registration.helper_selector.clone());
        if registration.helper_selector.is_none() && effective_selector.is_none() {
            let command = self
                .helper_command()
                .ok_or_else(|| self.helper_required_error(registration.fs_kind))?;
            let device = self.open_source_device(registration, false)?;
            let volumes = RemoteVolumeFs::list_volumes(
                &command,
                registration.fs_kind,
                device,
                None,
                self.helper_timeout,
            )?;
            if volumes.is_empty() {
                return Err(VolumeFsError::NotFound(
                    "No APFS volumes were found in this container.".into(),
                ));
            }
            if volumes.len() > 1 {
                let mut choices = Vec::new();
                for info in &volumes {
                    let child_selector = if let Some(uuid) = info.uuid.clone() {
                        HelperVolumeSelector::Uuid { uuid }
                    } else {
                        HelperVolumeSelector::Index { index: info.index }
                    };
                    let child =
                        self.register_helper_child(registration, format, info, child_selector);
                    choices.push(VolumeChoice {
                        stable_id: child.stable_id,
                        name: info.name.clone(),
                        uuid: info.uuid.clone(),
                        index: info.index,
                        encrypted: info.encrypted,
                        note: info.note.clone(),
                    });
                }
                choices.sort_by_key(|choice| choice.index);
                return Ok(VolumeOpenOutcome::Choose {
                    container_label: if registration.label.trim().is_empty() {
                        registration.name.clone()
                    } else {
                        registration.label.clone()
                    },
                    container_uuid: None,
                    volumes: choices,
                });
            }
            let info = &volumes[0];
            let child_selector = if let Some(uuid) = info.uuid.clone() {
                HelperVolumeSelector::Uuid { uuid }
            } else {
                HelperVolumeSelector::Index { index: info.index }
            };
            let child = self.register_helper_child(registration, format, info, child_selector);
            let session = self.open_helper_session(&child, password)?;
            self.cache_session(Arc::clone(&session));
            return Ok(VolumeOpenOutcome::Opened(
                self.opened_from_session(&session),
            ));
        }
        let mut effective = registration.clone();
        if let Some(selector) = effective_selector {
            effective.helper_selector = Some(selector);
        }
        let session = self.open_helper_session(&effective, password)?;
        self.cache_session(Arc::clone(&session));
        Ok(VolumeOpenOutcome::Opened(
            self.opened_from_session(&session),
        ))
    }

    pub fn opened_from_session(&self, session: &Arc<VolumeSession>) -> OpenedVolume {
        let info = session.info();
        let capabilities = session.capabilities();
        let write_enabled = session.writable && capabilities.write;
        let write_available = self.write_available(&session.registration);
        let note = Some(match &info.read_only_reason {
            Some(reason) if capabilities.write => reason.clone(),
            Some(reason) => reason.clone(),
            None if capabilities.write => "Writable session is enabled for this volume.".into(),
            None => "Read-only.".into(),
        });
        OpenedVolume {
            location: session.location(""),
            info,
            capabilities,
            write_enabled,
            write_available,
            dirty: session.registration.dirty,
            note,
        }
    }

    pub fn enable_write(
        &self,
        location: &LocationRef,
        remember: bool,
    ) -> Result<OpenedVolume, VolumeFsError> {
        if location.provider != ProviderKind::Volume {
            return Err(VolumeFsError::InvalidName(
                "The location is not a volume location.".into(),
            ));
        }
        let parsed = VolumeLocationPath::parse(&location.path)?;
        let registration = self
            .registration(&parsed.device_id)
            .ok_or_else(|| VolumeFsError::NotFound("This volume is no longer available.".into()))?;
        if registration.dirty {
            return Err(VolumeFsError::Dirty(
                "Dirty/unclean volumes are always opened read-only. Repair the filesystem first."
                    .into(),
            ));
        }
        if registration.os_mounted {
            return Err(VolumeFsError::ReadOnly(
                "This volume is mounted by the OS. Use its normal drive path to edit it.".into(),
            ));
        }
        if !self.write_available(&registration) {
            return Err(VolumeFsError::ReadOnly(
                registration.fs_kind_as_str_for_note().unwrap_or_else(|| {
                    "Writing is not safely supported for this filesystem.".into()
                }),
            ));
        }
        if registration.helper_format.is_some() {
            return Err(VolumeFsError::ReadOnly(
                "This volume is read-only in Kestrel on this host; no safe write driver is available."
                    .into(),
            ));
        }
        self.sessions.lock().remove(&registration.stable_id);
        let session = self.open_in_process_session(&registration, Some(true))?;
        if !session.writable {
            return Err(VolumeFsError::ReadOnly(
                "The filesystem driver did not prove write support for this volume.".into(),
            ));
        }
        if remember {
            self.remembered
                .lock()
                .insert(registration.stable_id.clone());
            self.save_consents();
        }
        self.cache_session(Arc::clone(&session));
        Ok(self.opened_from_session(&session))
    }

    pub fn session(&self, stable_id: &str) -> Option<Arc<VolumeSession>> {
        self.sessions.lock().get(stable_id).cloned()
    }

    pub fn session_for_location(
        &self,
        location: &LocationRef,
    ) -> Result<(Arc<VolumeSession>, String), VolumeFsError> {
        if location.provider != ProviderKind::Volume {
            return Err(VolumeFsError::Unsupported(
                "The location is not a volume location.".into(),
            ));
        }
        let parsed = VolumeLocationPath::parse(&location.path)?;
        if let Some(session) = self.session(&parsed.device_id) {
            return Ok((session, parsed.inner));
        }
        if self.registration(&parsed.device_id).is_none() {
            return Err(VolumeFsError::NotFound(
                "This volume is no longer available. Reopen it from Volumes on this PC.".into(),
            ));
        }
        match self.open(&parsed.device_id, None, None)? {
            VolumeOpenOutcome::Opened(_) => {
                let session = self.session(&parsed.device_id).ok_or_else(|| {
                    VolumeFsError::NotFound("The volume session ended unexpectedly.".into())
                })?;
                Ok((session, parsed.inner))
            }
            VolumeOpenOutcome::Choose { .. } => Err(VolumeFsError::Unsupported(
                "This APFS container has multiple volumes; choose one in Volumes on this PC."
                    .into(),
            )),
        }
    }

    pub fn session_for_entry_id(
        &self,
        entry_id: &str,
    ) -> Result<(Arc<VolumeSession>, String), VolumeFsError> {
        let parsed = parse_volume_entry_id(entry_id).ok_or_else(|| {
            VolumeFsError::InvalidName("The volume entry id is not valid.".into())
        })?;
        let location =
            LocationRef::new(ProviderKind::Volume, parsed.to_path(), parsed.inner.clone());
        self.session_for_location(&location)
    }

    pub fn parent_location(
        &self,
        location: &LocationRef,
    ) -> Result<Option<LocationRef>, VolumeFsError> {
        if location.provider != ProviderKind::Volume {
            return Ok(None);
        }
        let parsed = VolumeLocationPath::parse(&location.path)?;
        let Some(parent) = parent_inner_path(&parsed.inner) else {
            return Ok(None);
        };
        let Some(session) = self.session(&parsed.device_id) else {
            return Ok(None);
        };
        Ok(Some(session.location(&parent)))
    }

    pub fn flush_and_close(&self, stable_id: &str) -> Result<(), VolumeFsError> {
        let session = self.sessions.lock().remove(stable_id);
        if let Some(session) = session {
            let result = session.flush();
            self.write_enabled.lock().remove(stable_id);
            return result;
        }
        Ok(())
    }

    pub fn close_all(&self) {
        let sessions: Vec<Arc<VolumeSession>> = self
            .sessions
            .lock()
            .drain()
            .map(|(_, session)| session)
            .collect();
        for session in sessions {
            let _ = session.flush();
        }
        self.write_enabled.lock().clear();
    }

    pub fn active_write_sessions(&self) -> Vec<String> {
        let sessions = self.sessions.lock();
        sessions
            .values()
            .filter(|session| session.writable)
            .map(|session| session.registration.stable_id.clone())
            .collect()
    }

    pub fn unlock_encrypted(
        &self,
        stable_id: &str,
        password: &str,
    ) -> Result<HelperResponse, VolumeFsError> {
        let registration = self
            .registration(stable_id)
            .ok_or_else(|| VolumeFsError::NotFound("This volume is no longer available.".into()))?;
        let format = match registration.fs_kind {
            FsKind::Bitlocker => "bitlocker",
            FsKind::Luks => "luks",
            _ => {
                return Err(VolumeFsError::Unsupported(
                    "This volume is not a BitLocker or LUKS volume.".into(),
                ))
            }
        };
        let caps = self.helper_capabilities();
        let available = caps
            .map(|caps| match format {
                "bitlocker" => caps.bitlocker,
                "luks" => caps.luks,
                _ => false,
            })
            .unwrap_or(false);
        if !available {
            return Err(VolumeFsError::HelperMissing {
                helper: format.to_string(),
                message: format!(
                    "The optional {} read-only unlock helper is not installed in this build.",
                    registration.fs_kind.display_name()
                ),
            });
        }
        let command = self
            .helper_command()
            .ok_or_else(|| self.helper_required_error(registration.fs_kind))?;
        crate::fs::remote::invoke_unlock_helper(&command, format, password, self.helper_timeout)
    }

    pub fn validate_new_name(&self, stable_id: &str, name: &str) -> Result<(), VolumeFsError> {
        let registration = self
            .registration(stable_id)
            .ok_or_else(|| VolumeFsError::NotFound("This volume is no longer available.".into()))?;
        validate_new_name(registration.fs_kind, name)
    }

    pub fn read_dir_for_location(
        &self,
        location: &LocationRef,
    ) -> Result<Vec<Entry>, VolumeFsError> {
        let (session, inner) = self.session_for_location(location)?;
        session.read_dir_entries(&inner)
    }

    pub fn info_for_location(&self, location: &LocationRef) -> Result<VolumeInfo, VolumeFsError> {
        let (session, _) = self.session_for_location(location)?;
        Ok(session.info())
    }

    pub fn capabilities_for_location(
        &self,
        location: &LocationRef,
    ) -> Result<FsCapabilities, VolumeFsError> {
        let (session, _) = self.session_for_location(location)?;
        Ok(session.capabilities())
    }

    /// Describes the open session for a volume location (used by the browser
    /// status bar and read-only/enable-editing controls).
    pub fn opened_for_location(
        &self,
        location: &LocationRef,
    ) -> Result<OpenedVolume, VolumeFsError> {
        let (session, _) = self.session_for_location(location)?;
        Ok(self.opened_from_session(&session))
    }

    pub fn stat_location(&self, location: &LocationRef) -> Result<VolumeMetadata, VolumeFsError> {
        let (session, inner) = self.session_for_location(location)?;
        session.stat(&inner)
    }

    pub fn read_file_bounded(
        &self,
        location: &LocationRef,
        inner: &str,
        max_bytes: u64,
    ) -> Result<(Vec<u8>, bool), VolumeFsError> {
        let (session, _) = self.session_for_location(location)?;
        let metadata = session.stat(inner)?;
        if metadata.kind.is_folder() {
            return Err(VolumeFsError::Unsupported(
                "The selected item is a folder, not a file.".into(),
            ));
        }
        let reader = session.open_read(inner)?;
        let total = reader.len();
        let limit = total.min(max_bytes);
        let mut bytes = vec![0u8; limit as usize];
        let read = reader.read_exact_at(0, &mut bytes)?;
        bytes.truncate(read);
        Ok((bytes, total > max_bytes))
    }

    pub fn copy_file_to_local(
        &self,
        session: &Arc<VolumeSession>,
        inner: &str,
        destination: &Path,
        verify: bool,
        progress: &mut dyn FnMut(u64) -> bool,
        cancel: &dyn Fn() -> bool,
    ) -> Result<u64, VolumeFsError> {
        let metadata = session.stat(inner)?;
        if metadata.kind.is_folder() {
            return Err(VolumeFsError::Unsupported(
                "Cannot stream a folder to a single file.".into(),
            ));
        }
        let reader = session.open_read(inner)?;
        let total = reader.len();
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent).map_err(|error| {
                VolumeFsError::Io(format!("Could not create the destination folder: {error}"))
            })?;
        }
        let mut file = std::fs::File::create(destination).map_err(|error| {
            VolumeFsError::Io(format!("Could not create the local file: {error}"))
        })?;
        let mut buffer = vec![0u8; 1024 * 1024];
        let mut offset = 0u64;
        while offset < total {
            if cancel() {
                drop(file);
                let _ = std::fs::remove_file(destination);
                return Err(VolumeFsError::Cancelled);
            }
            let len = (total - offset).min(buffer.len() as u64) as usize;
            let read = reader.read_at(offset, &mut buffer[..len])?;
            if read == 0 {
                break;
            }
            use std::io::Write;
            file.write_all(&buffer[..read]).map_err(|error| {
                VolumeFsError::Io(format!("Could not write the local file: {error}"))
            })?;
            offset += read as u64;
            if !progress(offset) {
                drop(file);
                let _ = std::fs::remove_file(destination);
                return Err(VolumeFsError::Cancelled);
            }
        }
        file.sync_all()
            .map_err(|error| VolumeFsError::Io(error.to_string()))?;
        if offset != total {
            drop(file);
            let _ = std::fs::remove_file(destination);
            return Err(VolumeFsError::Io(
                "The volume returned fewer bytes than the file size.".into(),
            ));
        }
        if verify {
            use std::io::Read;
            let mut local = std::fs::File::open(destination)
                .map_err(|error| VolumeFsError::Io(error.to_string()))?;
            let mut check = vec![0u8; 1024 * 1024];
            let mut check_offset = 0u64;
            loop {
                let read = local
                    .read(&mut check)
                    .map_err(|error| VolumeFsError::Io(error.to_string()))?;
                if read == 0 {
                    break;
                }
                let mut expected = vec![0u8; read];
                let got = reader.read_exact_at(check_offset, &mut expected)?;
                if got != read || expected != check[..read] {
                    drop(local);
                    let _ = std::fs::remove_file(destination);
                    return Err(VolumeFsError::Io(
                        "Copy verification failed: the written file does not match the volume data."
                            .into(),
                    ));
                }
                check_offset += read as u64;
            }
        }
        if let Some(modified_ms) = metadata.modified_ms {
            if modified_ms >= 0 {
                if let Some(time) =
                    std::time::UNIX_EPOCH.checked_add(Duration::from_millis(modified_ms as u64))
                {
                    let _ = file.set_modified(time);
                }
            }
        }
        Ok(total)
    }
}

impl FsKind {
    fn if_unknown(self, fallback: FsKind) -> FsKind {
        if self == FsKind::Unknown {
            fallback
        } else {
            self
        }
    }
}

fn raw_device_path(device_id: &str) -> Option<String> {
    let name = device_id.strip_prefix("physical:")?;
    if name.is_empty() {
        return None;
    }
    #[cfg(windows)]
    {
        if name.chars().all(|ch| ch.is_ascii_digit()) {
            return Some(format!(r"\\.\PhysicalDrive{name}"));
        }
        None
    }
    #[cfg(not(windows))]
    {
        if name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
            && !name.contains("..")
        {
            return Some(format!("/dev/{name}"));
        }
        None
    }
}

fn map_broker_error(message: String) -> VolumeFsError {
    if message.contains("IDENTITY_MISMATCH") {
        return VolumeFsError::IdentityMismatch(
            "The volume identity no longer matches the physical device (the media may have been removed or replaced). Refresh and try again."
                .into(),
        );
    }
    if message.contains("READ_ONLY") {
        return VolumeFsError::ReadOnly(message);
    }
    if message.contains("RANGE") {
        return VolumeFsError::Corrupt(message);
    }
    if message.to_ascii_lowercase().contains("permission")
        || message.to_ascii_lowercase().contains("access is denied")
        || message.to_ascii_lowercase().contains("not granted")
        || message.to_ascii_lowercase().contains("canceled")
        || message.to_ascii_lowercase().contains("cancelled")
    {
        return VolumeFsError::PermissionDenied(message);
    }
    VolumeFsError::HelperFailed(message)
}

/// Helper used by tests to build a fake helper command for a binary path.
pub fn helper_command_for(program: impl Into<PathBuf>) -> HelperCommand {
    HelperCommand::new(program, Vec::new())
}

/// Exposed conversion used by the Tauri command layer.
pub fn location_from_registration(registration: &VolumeRegistration) -> LocationRef {
    VolumeLocationPath {
        device_id: registration.stable_id.clone(),
        partition_index: registration.partition_index,
        inner: String::new(),
    }
    .to_path()
    .pipe_location(registration)
}

trait PipeLocation {
    fn pipe_location(self, registration: &VolumeRegistration) -> LocationRef;
}

impl PipeLocation for String {
    fn pipe_location(self, registration: &VolumeRegistration) -> LocationRef {
        let name = if registration.name.trim().is_empty() {
            registration.label.clone()
        } else {
            registration.name.clone()
        };
        LocationRef::new(ProviderKind::Volume, self, name)
    }
}
