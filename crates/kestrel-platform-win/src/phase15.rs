//! Phase 15.1 Windows volume discovery: enumerate physical disks read-only,
//! parse their partition tables/filesystems with `kestrel-volume`, attach OS
//! mount points, and gracefully fall back to mounted drives when raw disk
//! access is unavailable (standard user without elevation).

use crate::imp::{wide, ComGuard};
use kestrel_core::KestrelError;
use kestrel_volume::{
    mounted_volume, support_for, BlockDevice, FsDetection, FsKind, PartitionScheme, ScannedVolume,
    VolumeDevice, VolumeDeviceList, VolumeError,
};
use std::ffi::c_void;
use std::fs::File;
use std::mem::size_of;
use std::os::windows::io::{FromRawHandle, RawHandle};
use std::path::Path;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Threading::WaitForSingleObject;
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::UI::Shell::{
    ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    SHELLEXECUTEINFOW_0,
};

const GENERIC_READ_ACCESS: u32 = 0x8000_0000;
const GENERIC_WRITE_ACCESS: u32 = 0x4000_0000;
const IOCTL_DISK_GET_LENGTH_INFO: u32 = 0x0007_405C;
const IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: u32 = 0x0007_00A0;
const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
const IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: u32 = 0x0056_0000;
const STORAGE_DEVICE_PROPERTY: u32 = 0;
const PROPERTY_STANDARD_QUERY: u32 = 0;
const MAX_PHYSICAL_DISKS: u32 = 32;
const FILE_READ_ONLY_VOLUME: u32 = 0x0008_0000;

fn wide_str(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn trimmed_wide(buffer: &[u16]) -> String {
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..len]).trim().to_string()
}

fn c_string_from(buffer: &[u8], offset: usize) -> Option<String> {
    if offset == 0 || offset >= buffer.len() {
        return None;
    }
    let slice = &buffer[offset..];
    let end = slice
        .iter()
        .position(|&byte| byte == 0)
        .unwrap_or(slice.len());
    let text = String::from_utf8_lossy(&slice[..end]).trim().to_string();
    (!text.is_empty()).then_some(text)
}

fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    bytes
        .get(offset..offset + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .unwrap_or(0)
}

fn read_i64_le(bytes: &[u8], offset: usize) -> i64 {
    bytes
        .get(offset..offset + 8)
        .map(|s| i64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Raw physical disk as a bounded BlockDevice (read-only unless the privileged
// broker helper explicitly requested a writable session)
// ---------------------------------------------------------------------------

struct RawDiskDevice {
    file: File,
    len: u64,
    writable: bool,
    sector_size: u64,
    model: Option<String>,
    serial: Option<String>,
    bus_type: u32,
    removable: bool,
}

#[repr(C)]
struct StoragePropertyQuery {
    property_id: u32,
    query_type: u32,
    additional: [u8; 1],
}

/// Only raw physical-disk paths produced by Kestrel discovery are accepted;
/// the privileged helper never opens arbitrary files or volumes.
pub fn is_valid_raw_device_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix(r"\\.\PhysicalDrive") else {
        return false;
    };
    !rest.is_empty() && rest.len() <= 4 && rest.chars().all(|ch| ch.is_ascii_digit())
}

impl RawDiskDevice {
    fn open(path: &str) -> Result<Self, KestrelError> {
        Self::open_internal(path, false)
    }

    fn open_internal(path: &str, writable: bool) -> Result<Self, KestrelError> {
        if !is_valid_raw_device_path(path) {
            return Err(KestrelError::invalid_input(
                "The raw device path is not a physical disk.",
            ));
        }
        let wide_path = wide_str(path);
        let access = if writable {
            GENERIC_READ_ACCESS | GENERIC_WRITE_ACCESS
        } else {
            GENERIC_READ_ACCESS
        };
        // SAFETY: NUL-terminated path, valid share/creation flags.
        let handle = unsafe {
            CreateFileW(
                PCWSTR(wide_path.as_ptr()),
                access,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }
        .map_err(|error| {
            KestrelError::access_denied(
                "Administrator permission is required to access a physical disk directly.",
            )
            .with_detail(error.to_string())
        })?;

        let mut length_info = [0u8; 8];
        let mut returned = 0u32;
        // SAFETY: output buffer is an 8-byte LARGE_INTEGER target.
        let length_result = unsafe {
            DeviceIoControl(
                handle,
                IOCTL_DISK_GET_LENGTH_INFO,
                None,
                0,
                Some(length_info.as_mut_ptr() as *mut c_void),
                length_info.len() as u32,
                Some(&mut returned),
                None,
            )
        };
        let len = read_i64_le(&length_info, 0);
        if length_result.is_err() || len <= 0 {
            // SAFETY: handle was opened above and is not wrapped in File yet.
            let _ = unsafe { CloseHandle(handle) };
            return Err(KestrelError::internal(
                "The size of the physical disk could not be read.",
            ));
        }

        // Query the logical sector size so unaligned writes can be expanded to
        // whole sectors (raw disk handles require sector-aligned writes).
        let mut geometry = vec![0u8; 512];
        let mut geometry_returned = 0u32;
        let geometry_ok = unsafe {
            DeviceIoControl(
                handle,
                IOCTL_DISK_GET_DRIVE_GEOMETRY_EX,
                None,
                0,
                Some(geometry.as_mut_ptr() as *mut c_void),
                geometry.len() as u32,
                Some(&mut geometry_returned),
                None,
            )
        }
        .is_ok();
        let queried_sector = if geometry_ok {
            read_u32_le(&geometry, 20)
        } else {
            0
        };
        let sector_size =
            if (512..=65536).contains(&queried_sector) && queried_sector.is_power_of_two() {
                u64::from(queried_sector)
            } else {
                512
            };

        let mut identity = DiskIdentity::default();
        let query = StoragePropertyQuery {
            property_id: STORAGE_DEVICE_PROPERTY,
            query_type: PROPERTY_STANDARD_QUERY,
            additional: [0],
        };
        let mut buffer = vec![0u8; 1024];
        let mut returned = 0u32;
        // SAFETY: fixed-size query struct and a writable 1 KiB descriptor buffer.
        let query_result = unsafe {
            DeviceIoControl(
                handle,
                IOCTL_STORAGE_QUERY_PROPERTY,
                Some(&query as *const _ as *const c_void),
                size_of::<StoragePropertyQuery>() as u32,
                Some(buffer.as_mut_ptr() as *mut c_void),
                buffer.len() as u32,
                Some(&mut returned),
                None,
            )
        };
        if query_result.is_ok() && buffer.len() >= 36 {
            identity.removable = buffer[10] != 0;
            identity.bus_type = read_u32_le(&buffer, 28);
            identity.model = c_string_from(&buffer, read_u32_le(&buffer, 16) as usize);
            identity.serial = c_string_from(&buffer, read_u32_le(&buffer, 24) as usize);
        }

        // SAFETY: `handle` is a valid owned handle; File now owns it and will
        // close it exactly once on drop.
        let file = unsafe { File::from_raw_handle(handle.0 as RawHandle) };
        Ok(Self {
            file,
            len: len as u64,
            writable,
            sector_size,
            model: identity.model,
            serial: identity.serial,
            bus_type: identity.bus_type,
            removable: identity.removable,
        })
    }

    fn read_raw(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        use std::os::windows::fs::FileExt;
        let mut done = 0usize;
        while done < buf.len() {
            let read = self
                .file
                .seek_read(&mut buf[done..], offset + done as u64)
                .map_err(|error| VolumeError::new(error.to_string()))?;
            if read == 0 {
                return Err(VolumeError::new("Unexpected end of disk."));
            }
            done += read;
        }
        Ok(())
    }

    fn write_raw(&self, offset: u64, buf: &[u8]) -> Result<(), VolumeError> {
        use std::os::windows::fs::FileExt;
        let mut done = 0usize;
        while done < buf.len() {
            let written = self
                .file
                .seek_write(&buf[done..], offset + done as u64)
                .map_err(|error| VolumeError::new(error.to_string()))?;
            if written == 0 {
                return Err(VolumeError::new("The disk accepted no write bytes."));
            }
            done += written;
        }
        Ok(())
    }
}

#[derive(Default)]
struct DiskIdentity {
    model: Option<String>,
    serial: Option<String>,
    bus_type: u32,
    removable: bool,
}

impl BlockDevice for RawDiskDevice {
    fn len(&self) -> u64 {
        self.len
    }

    fn writable(&self) -> bool {
        self.writable
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> Result<(), VolumeError> {
        let end = offset
            .checked_add(buf.len() as u64)
            .ok_or_else(|| VolumeError::new("Read range overflow."))?;
        if end > self.len {
            return Err(VolumeError::new("Read past the end of the disk."));
        }
        if buf.is_empty() {
            return Ok(());
        }
        self.read_raw(offset, buf)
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
            return Err(VolumeError::new("Write past the end of the disk."));
        }
        if buf.is_empty() {
            return Ok(());
        }
        let sector = self.sector_size.max(512);
        let aligned_start = offset / sector * sector;
        let aligned_end = end.div_ceil(sector) * sector;
        if aligned_end > self.len {
            return Err(VolumeError::new(
                "Write range extends beyond the last full sector of the disk.",
            ));
        }
        if aligned_start == offset && aligned_end == end {
            return self.write_raw(offset, buf);
        }
        // Read-modify-write the overlapping sectors so the raw handle always
        // receives sector-aligned I/O.
        let mut sector_buf = vec![0u8; (aligned_end - aligned_start) as usize];
        if offset != aligned_start || end != aligned_end {
            let head_len = (offset - aligned_start) as usize;
            let tail_start = (end - aligned_start) as usize;
            if head_len > 0 {
                self.read_raw(aligned_start, &mut sector_buf[..head_len])?;
            }
            if tail_start < sector_buf.len() {
                self.read_raw(
                    aligned_start + tail_start as u64,
                    &mut sector_buf[tail_start..],
                )?;
            }
        }
        let start = (offset - aligned_start) as usize;
        sector_buf[start..start + buf.len()].copy_from_slice(buf);
        self.write_raw(aligned_start, &sector_buf)
    }

    fn flush(&self) -> Result<(), VolumeError> {
        self.file.sync_all().map_err(|error| {
            VolumeError::new(format!("The disk cache could not be flushed: {error}"))
        })
    }
}

/// Opens a raw physical disk for the privileged broker helper. Only
/// `\\.\PhysicalDriveN` paths are accepted.
pub fn open_raw_device(
    device: &str,
    writable: bool,
) -> Result<std::sync::Arc<dyn BlockDevice>, String> {
    let opened =
        RawDiskDevice::open_internal(device, writable).map_err(|error| match error.detail {
            Some(detail) => format!("{}: {detail}", error.message),
            None => error.message,
        })?;
    Ok(std::sync::Arc::new(opened))
}

// ---------------------------------------------------------------------------
// Mounted drives (OS view)
// ---------------------------------------------------------------------------

struct MountedDrive {
    root: String,
    label: String,
    fs_type: String,
    read_only: bool,
    total_bytes: u64,
    drive_type: u32,
    disk: Option<u32>,
    start_offset: Option<u64>,
}

fn volume_information(root: &str) -> (String, String, bool) {
    let wide_root = wide_str(root);
    let mut volume = [0u16; 261];
    let mut filesystem = [0u16; 261];
    let mut flags = 0u32;
    // SAFETY: output buffers outlive the call and sizes match array lengths.
    let ok = unsafe {
        GetVolumeInformationW(
            PCWSTR(wide_root.as_ptr()),
            Some(&mut volume),
            None,
            None,
            Some(&mut flags),
            Some(&mut filesystem),
        )
    }
    .is_ok();
    if !ok {
        return (String::new(), String::new(), false);
    }
    (
        trimmed_wide(&volume),
        trimmed_wide(&filesystem),
        flags & FILE_READ_ONLY_VOLUME != 0,
    )
}

fn volume_total_bytes(root: &str) -> u64 {
    let wide_root = wide_str(root);
    let mut free_available = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    // SAFETY: output pointers reference stack variables.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            PCWSTR(wide_root.as_ptr()),
            Some(&mut free_available),
            Some(&mut total),
            Some(&mut total_free),
        )
    }
    .is_ok();
    if ok {
        total
    } else {
        0
    }
}

/// Queries `IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS` for `\\.\X:` and returns
/// `(disk_number, starting_offset, extent_length)` for the first extent.
fn volume_disk_extent(device: &str) -> Option<(u32, u64, u64)> {
    let wide_device = wide_str(device);
    // SAFETY: query-only handle (desired access 0) with shared read/write.
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wide_device.as_ptr()),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
    }
    .ok()?;
    let mut buffer = [0u8; 512];
    let mut returned = 0u32;
    // SAFETY: fixed output buffer; the IOCTL writes a variable-length array
    // of DISK_EXTENT records that fits in the provided 512 bytes.
    let result = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
            None,
            0,
            Some(buffer.as_mut_ptr() as *mut c_void),
            buffer.len() as u32,
            Some(&mut returned),
            None,
        )
    };
    // SAFETY: handle opened above.
    let _ = unsafe { CloseHandle(handle) };
    if result.is_err() {
        return None;
    }
    let count = read_u32_le(&buffer, 0);
    if count == 0 {
        return None;
    }
    let disk = read_u32_le(&buffer, 8);
    let offset = read_i64_le(&buffer, 16).max(0) as u64;
    let length = read_i64_le(&buffer, 24).max(0) as u64;
    Some((disk, offset, length))
}

fn enumerate_mounted_drives() -> Vec<MountedDrive> {
    // SAFETY: no pointers; bitmask of present logical drives.
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for index in 0..26u32 {
        if mask & (1 << index) == 0 {
            continue;
        }
        let letter = (b'A' + index as u8) as char;
        let root = format!("{letter}:\\");
        let wide_root = wide_str(&root);
        // SAFETY: NUL-terminated root path.
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) };
        // 2 removable, 3 fixed, 5 optical, 6 ramdisk. Network/unknown skipped.
        if !matches!(drive_type, 2 | 3 | 5 | 6) {
            continue;
        }
        let (label, fs_type, read_only) = volume_information(&root);
        let extent = volume_disk_extent(&format!(r"\\.\{0}:", letter));
        out.push(MountedDrive {
            root,
            label,
            fs_type,
            read_only,
            total_bytes: volume_total_bytes(&format!("{letter}:\\")),
            drive_type,
            disk: extent.map(|e| e.0),
            start_offset: extent.map(|e| e.1),
        });
    }
    out
}

fn transport_for_bus(bus_type: u32) -> &'static str {
    match bus_type {
        7 => "usb",
        11 | 1 | 3 => "sata",
        12 => "sd",
        17 => "nvme",
        14 | 15 => "virtual",
        _ => "unknown",
    }
}

fn os_mount_for(mounts: &[MountedDrive], disk: u32, offset: u64) -> Option<&MountedDrive> {
    mounts
        .iter()
        .find(|mount| mount.disk == Some(disk) && mount.start_offset == Some(offset))
}

fn attach_os_mount(volume: &mut ScannedVolume, mount: &MountedDrive) {
    volume.mounted = true;
    volume.mount_point = Some(mount.root.clone());
    volume.os_read_only = mount.read_only;
    if volume.fs.kind == FsKind::Unknown {
        let kind = FsKind::from_name(&mount.fs_type);
        if kind != FsKind::Unknown {
            volume.fs.kind = kind;
            if volume.fs.label.is_none() {
                volume.fs.label = (!mount.label.is_empty()).then(|| mount.label.clone());
            }
            volume.fs.version = Some(kind.display_name().to_string());
        }
    }
    let support = support_for(volume.fs.kind, "windows");
    volume.read_supported = support.read && volume.fs.kind != FsKind::Unknown;
    volume.write_supported = support.write && !mount.read_only && volume.fs.dirty != Some(true);
    if mount.read_only {
        volume.access_note = format!("{} The OS mounted this volume read-only.", support.note);
    }
}

fn scan_physical_disk(disk: u32, mounts: &[MountedDrive]) -> Option<VolumeDevice> {
    let path = format!(r"\\.\PhysicalDrive{disk}");
    let raw = RawDiskDevice::open(&path).ok()?;
    let len = raw.len();
    let model = raw.model.clone();
    let serial = raw.serial.clone();
    let bus_type = raw.bus_type;
    let removable = raw.removable;
    let mut result = kestrel_volume::scan_with_identity(&raw, "windows", serial.as_deref());
    for volume in &mut result.volumes {
        if let Some(mount) = os_mount_for(mounts, disk, volume.offset) {
            attach_os_mount(volume, mount);
        }
    }
    let mut warnings = result.warnings;
    if result.volumes.is_empty() && len == 0 {
        warnings.push("The disk reports zero length.".into());
    }
    let kind = if removable || bus_type == 7 {
        "removable"
    } else {
        "fixed"
    };
    let name = match (&model, &serial) {
        (Some(model), Some(serial)) => format!("{model} [{serial}]"),
        (Some(model), None) => model.clone(),
        (None, _) => format!("Disk {disk}"),
    };
    Some(VolumeDevice {
        id: format!("physical:{disk}"),
        name,
        kind: kind.to_string(),
        transport: transport_for_bus(bus_type).to_string(),
        size: len,
        scheme: result.scheme,
        table_name: result.table_name,
        volumes: result.volumes,
        warnings,
        raw_access: true,
        elevated: false,
        serial,
    })
}

fn mounted_fallback_device(mount: &MountedDrive) -> VolumeDevice {
    let fs_kind = FsKind::from_name(&mount.fs_type);
    let fs = FsDetection {
        kind: fs_kind,
        label: (!mount.label.is_empty()).then(|| mount.label.clone()),
        version: (!mount.fs_type.is_empty()).then(|| mount.fs_type.clone()),
        ..FsDetection::unknown()
    };
    let notice = if !mount.fs_type.is_empty() && fs_kind == FsKind::Unknown {
        format!("The OS reports filesystem '{}'.", mount.fs_type)
    } else {
        String::new()
    };
    let mut volume = mounted_volume(
        if mount.label.is_empty() {
            "Mounted volume"
        } else {
            &mount.label
        },
        if mount.fs_type.is_empty() {
            "Mounted volume"
        } else {
            &mount.fs_type
        },
        &mount.root,
        mount.total_bytes,
        fs,
        mount.read_only,
        "windows",
    );
    if !notice.is_empty() {
        volume.access_note = notice;
    }
    let letter = mount.root.chars().next().unwrap_or('?');
    VolumeDevice {
        id: format!("drive:{letter}:"),
        name: if mount.label.is_empty() {
            format!("Drive ({letter}:)")
        } else {
            mount.label.clone()
        },
        kind: if mount.drive_type == 2 {
            "removable"
        } else if mount.drive_type == 5 {
            "optical"
        } else {
            "fixed"
        }
        .to_string(),
        transport: "unknown".to_string(),
        size: mount.total_bytes,
        scheme: PartitionScheme::Whole,
        table_name: "Mounted volume".to_string(),
        volumes: vec![volume],
        warnings: Vec::new(),
        raw_access: false,
        elevated: false,
        serial: None,
    }
}

fn build_discovery(elevated: bool) -> VolumeDeviceList {
    let mounts = enumerate_mounted_drives();
    let mut devices: Vec<VolumeDevice> = Vec::new();
    let mut attached_roots: Vec<String> = Vec::new();
    let mut raw_denied = false;
    if !cfg!(test) {
        for disk in 0..MAX_PHYSICAL_DISKS {
            if let Some(device) = scan_physical_disk(disk, &mounts) {
                for volume in &device.volumes {
                    if let Some(root) = &volume.mount_point {
                        attached_roots.push(root.clone());
                    }
                }
                devices.push(device);
            } else {
                // PhysicalDrive0 failing to open usually means no elevation.
                // Only flag denial when at least one disk exists (probe 0/1).
                if disk == 0 {
                    raw_denied = true;
                }
                if disk >= 8 {
                    break;
                }
            }
        }
    }
    // Add mounted-only fallback entries for drives not covered by raw scans
    // (standard-user runs, network-like virtual drives, card readers).
    for mount in &mounts {
        if attached_roots
            .iter()
            .any(|root| root.eq_ignore_ascii_case(&mount.root))
        {
            continue;
        }
        devices.push(mounted_fallback_device(mount));
        raw_denied = true;
    }
    // Sort: raw-scanned removable/fixed disks first, then fallback mounted.
    devices.sort_by(|a, b| {
        b.raw_access
            .cmp(&a.raw_access)
            .then_with(|| a.id.cmp(&b.id))
    });
    let any_raw = devices.iter().any(|device| device.raw_access);
    let mut warnings = Vec::new();
    if raw_denied && !any_raw {
        warnings.push(
            "Administrator permission is needed to inspect unmounted partitions and hidden drives. Run the read-only Administrator scan to see every partition (no changes are made)."
                .to_string(),
        );
    }
    let elevated_hint = if elevated {
        "Scanned read-only with Administrator permission.".to_string()
    } else if any_raw {
        "Some hidden partitions may still need the read-only Administrator scan.".to_string()
    } else {
        "Scan hidden partitions (read-only, asks for Administrator permission) to see every partition, including Mac and Linux drives Windows cannot mount."
            .to_string()
    };
    VolumeDeviceList {
        devices,
        warnings,
        elevated,
        can_scan_elevated: true,
        elevated_hint,
        host_platform: "windows".to_string(),
    }
}

/// Normal (unprivileged) discovery used by the Volume Hub.
pub fn discover_volumes() -> VolumeDeviceList {
    build_discovery(false)
}

/// Read-only elevated scan executed inside the helper process.
pub fn elevated_scan() -> VolumeDeviceList {
    build_discovery(true)
}

/// Launches the read-only scan helper through UAC (`runas`). Returns
/// immediately; the helper writes its JSON result to `out_path`.
pub fn launch_volume_scan_helper(exe: &Path, out_path: &Path) -> Result<(), KestrelError> {
    let _com = ComGuard::new()?;
    let params = format!("--volume-scan-helper \"{}\"", out_path.display());
    let wide_exe = wide(exe);
    let verb = wide_str("runas");
    let wide_params = wide_str(&params);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI,
        hwnd: windows::Win32::Foundation::HWND::default(),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wide_exe.as_ptr()),
        lpParameters: PCWSTR(wide_params.as_ptr()),
        lpDirectory: PCWSTR::null(),
        nShow: 0,
        hInstApp: windows::Win32::Foundation::HINSTANCE::default(),
        lpIDList: std::ptr::null_mut(),
        lpClass: PCWSTR::null(),
        hkeyClass: windows::Win32::System::Registry::HKEY::default(),
        dwHotKey: 0,
        Anonymous: SHELLEXECUTEINFOW_0 {
            hIcon: HANDLE::default(),
        },
        hProcess: HANDLE::default(),
    };
    // SAFETY: `info` is fully initialized with valid NUL-terminated strings.
    unsafe {
        ShellExecuteExW(&mut info).map_err(|error| {
            KestrelError::access_denied("Administrator privileges were not granted.")
                .with_detail(error.to_string())
        })?;
        if !info.hProcess.is_invalid() {
            // Wait (at most 120 s) so the caller sees a completed helper, then
            // release the process handle. The helper itself is read-only.
            let _ = WaitForSingleObject(info.hProcess, 120_000);
            let _ = CloseHandle(info.hProcess);
        }
    }
    Ok(())
}

/// Launches the on-demand privileged volume broker helper through UAC
/// (`runas`). Returns as soon as the helper is started; the helper exits when
/// its single broker session closes.
pub fn launch_volume_broker_helper(
    exe: &Path,
    endpoint: &str,
    token: &str,
) -> Result<(), KestrelError> {
    let _com = ComGuard::new()?;
    let params = format!("--volume-broker-helper \"{endpoint}\" \"{token}\"");
    let wide_exe = wide(exe);
    let verb = wide_str("runas");
    let wide_params = wide_str(&params);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI,
        hwnd: windows::Win32::Foundation::HWND::default(),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wide_exe.as_ptr()),
        lpParameters: PCWSTR(wide_params.as_ptr()),
        lpDirectory: PCWSTR::null(),
        nShow: 0,
        hInstApp: windows::Win32::Foundation::HINSTANCE::default(),
        lpIDList: std::ptr::null_mut(),
        lpClass: PCWSTR::null(),
        hkeyClass: windows::Win32::System::Registry::HKEY::default(),
        dwHotKey: 0,
        Anonymous: SHELLEXECUTEINFOW_0 {
            hIcon: HANDLE::default(),
        },
        hProcess: HANDLE::default(),
    };
    // SAFETY: `info` is fully initialized with valid NUL-terminated strings.
    unsafe {
        ShellExecuteExW(&mut info).map_err(|error| {
            KestrelError::access_denied(
                "Administrator privileges were not granted for the volume helper.",
            )
            .with_detail(error.to_string())
        })?;
        if !info.hProcess.is_invalid() {
            // Do not wait: the helper lives exactly as long as the broker
            // session. Closing our handle does not terminate it.
            let _ = CloseHandle(info.hProcess);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_raw_device_paths_strictly() {
        assert!(is_valid_raw_device_path(r"\\.\PhysicalDrive0"));
        assert!(is_valid_raw_device_path(r"\\.\PhysicalDrive12"));
        assert!(!is_valid_raw_device_path(r"\\.\PhysicalDrive"));
        assert!(!is_valid_raw_device_path(r"\\.\PhysicalDrive0\..\x"));
        assert!(!is_valid_raw_device_path(
            r"C:\Windows\System32\drivers\etc\hosts"
        ));
        assert!(!is_valid_raw_device_path(r"\\.\C:"));
        let error = match open_raw_device(r"C:\Windows\win.ini", false) {
            Ok(_) => panic!("a non-device path must be rejected"),
            Err(error) => error,
        };
        assert!(error.contains("not a physical disk"));
    }

    #[test]
    fn discovers_mounted_drives_without_crashing() {
        // On Windows CI/host this lists at least the system drive; on any
        // environment the function must return a structurally valid payload.
        let list = discover_volumes();
        assert_eq!(list.host_platform, "windows");
        assert!(list.can_scan_elevated);
        for device in &list.devices {
            assert!(!device.id.is_empty());
            for volume in &device.volumes {
                assert!(
                    volume.offset.saturating_add(volume.size) <= device.size.max(volume.offset),
                    "volume stays within its device"
                );
            }
        }
    }
}
