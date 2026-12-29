//! Direct macOS DiskArbitration + IOKit volume discovery (Phase 15.06).
//!
//! `diskutil` remains the fallback (and powers the `diskutil info` detail
//! lookup), but normal discovery enumerates `IOMedia` services through IOKit
//! and reads each disk's description through DiskArbitration's
//! `DADiskCopyDescription` instead of shelling out. Both frameworks are
//! private to the app process; raw block access still goes through the
//! privileged helper/broker.

use crate::pure::{DiskutilDisk, DiskutilInfo, DiskutilPartition};

/// Normalized subset of DiskArbitration/IOKit metadata for one BSD device
/// (whole disk or partition). Pure data so grouping can be unit-tested on any
/// host even though the FFI collection below only compiles on macOS.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct DaEntry {
    pub bsd_name: String,
    pub whole: bool,
    pub leaf: bool,
    pub size: u64,
    pub content: String,
    pub volume_kind: Option<String>,
    pub media_name: Option<String>,
    pub volume_name: Option<String>,
    pub mount_point: Option<String>,
    pub uuid: Option<String>,
    pub read_only: bool,
    pub ejectable: bool,
    pub removable: bool,
    pub internal: Option<bool>,
    pub bus_protocol: Option<String>,
    pub serial: Option<String>,
}

fn disk_id_for(bsd_name: &str) -> Option<&str> {
    let name = bsd_name.trim();
    let rest = name.strip_prefix("disk")?;
    let digits = rest.chars().take_while(|ch| ch.is_ascii_digit()).count();
    if digits == 0 {
        return None;
    }
    Some(&name[..4 + digits])
}

fn disk_number(disk_id: &str) -> u32 {
    disk_id
        .strip_prefix("disk")
        .and_then(|digits| digits.parse::<u32>().ok())
        .unwrap_or(u32::MAX)
}

fn partition_content(entry: &DaEntry) -> String {
    let content = entry.content.trim();
    if !content.is_empty() {
        return content.to_string();
    }
    entry.volume_kind.clone().unwrap_or_default()
}

/// Groups DiskArbitration/IOKit entries into whole disks with their
/// partitions, in the same shape `parse_diskutil_list_plist` produces.
pub(crate) fn entries_from_da(mut raws: Vec<DaEntry>) -> Vec<(DiskutilDisk, Option<DiskutilInfo>)> {
    raws.retain(|entry| !entry.bsd_name.trim().is_empty());
    let mut disk_ids: Vec<String> = Vec::new();
    for entry in &raws {
        if let Some(id) = disk_id_for(&entry.bsd_name) {
            if !disk_ids.iter().any(|existing| existing == id) {
                disk_ids.push(id.to_string());
            }
        }
    }
    disk_ids.sort_by_key(|id| disk_number(id));

    let mut result = Vec::new();
    for disk_id in disk_ids {
        let mut whole: Option<&DaEntry> = None;
        let mut parts: Vec<&DaEntry> = Vec::new();
        for entry in &raws {
            if disk_id_for(&entry.bsd_name) != Some(disk_id.as_str()) {
                continue;
            }
            if entry.bsd_name == disk_id || (entry.whole && whole.is_none()) {
                whole = Some(entry);
            } else {
                parts.push(entry);
            }
        }
        parts.sort_by(|a, b| a.bsd_name.cmp(&b.bsd_name));
        let total_size = whole
            .map(|entry| entry.size)
            .filter(|size| *size > 0)
            .unwrap_or_else(|| parts.iter().map(|entry| entry.size).sum());
        let first_part = parts.first().copied();
        let media_name = whole
            .and_then(|entry| {
                entry
                    .media_name
                    .clone()
                    .or_else(|| entry.volume_name.clone())
            })
            .or_else(|| {
                first_part.and_then(|entry| {
                    entry
                        .media_name
                        .clone()
                        .or_else(|| entry.volume_name.clone())
                })
            });
        let bus_protocol = whole
            .and_then(|entry| entry.bus_protocol.clone())
            .or_else(|| parts.iter().find_map(|entry| entry.bus_protocol.clone()));
        let internal = whole
            .and_then(|entry| entry.internal)
            .or_else(|| parts.iter().find_map(|entry| entry.internal));
        let content = whole
            .map(|entry| {
                if entry.content.trim().is_empty() {
                    entry.volume_kind.clone().unwrap_or_default()
                } else {
                    entry.content.clone()
                }
            })
            .unwrap_or_default();
        let disk = DiskutilDisk {
            identifier: disk_id.clone(),
            size: total_size,
            content,
            media_name: media_name.clone(),
            internal,
            ejectable: whole.map(|entry| entry.ejectable),
            partitions: parts
                .iter()
                .map(|entry| DiskutilPartition {
                    identifier: entry.bsd_name.clone(),
                    size: entry.size,
                    content: partition_content(entry),
                    name: entry
                        .volume_name
                        .clone()
                        .filter(|name| !name.trim().is_empty())
                        .or_else(|| entry.media_name.clone())
                        .unwrap_or_default(),
                    mount_point: entry
                        .mount_point
                        .clone()
                        .filter(|point| !point.trim().is_empty()),
                    uuid: entry.uuid.clone(),
                    read_only: entry.read_only,
                })
                .collect(),
        };
        let info = DiskutilInfo {
            media_name: media_name.clone(),
            volume_name: whole
                .and_then(|entry| entry.volume_name.clone())
                .or_else(|| {
                    (parts.len() == 1)
                        .then(|| parts[0].volume_name.clone())
                        .flatten()
                }),
            bus_protocol: bus_protocol.clone(),
            ejectable: whole.map(|entry| entry.ejectable),
            internal,
            removable_media: whole.map(|entry| entry.removable),
            total_size: (total_size > 0).then_some(total_size),
            filesystem: None,
            volume_uuid: whole
                .and_then(|entry| entry.uuid.clone())
                .or_else(|| (parts.len() == 1).then(|| parts[0].uuid.clone()).flatten()),
            serial: whole
                .and_then(|entry| entry.serial.clone())
                .or_else(|| parts.iter().find_map(|entry| entry.serial.clone())),
            mount_point: whole
                .and_then(|entry| entry.mount_point.clone())
                .or_else(|| {
                    (parts.len() == 1)
                        .then(|| parts[0].mount_point.clone())
                        .flatten()
                }),
            read_only: whole.map(|entry| entry.read_only),
        };
        result.push((disk, Some(info)));
    }
    result
}

#[cfg(target_os = "macos")]
mod ffi {
    use super::DaEntry;
    use core_foundation::base::{CFRelease, CFType, CFTypeRef, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::{CFDictionaryGetValue, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use core_foundation::uuid::{CFUUIDGetUUIDBytes, CFUUID};
    use std::ffi::{c_char, c_void};

    type IOService = u32;
    type IOIterator = u32;
    type DASessionRef = *const c_void;
    type DADiskRef = *const c_void;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOServiceMatching(name: *const c_char) -> *mut c_void;
        fn IOServiceGetMatchingServices(
            main_port: u32,
            matching: *const c_void,
            existing: *mut IOIterator,
        ) -> i32;
        fn IOIteratorNext(iterator: IOIterator) -> IOService;
        fn IOObjectRelease(object: u32) -> i32;
        fn IORegistryEntryCreateCFProperty(
            entry: IOService,
            key: CFStringRef,
            allocator: *const c_void,
            options: u32,
        ) -> CFTypeRef;
    }

    #[link(name = "DiskArbitration", kind = "framework")]
    extern "C" {
        fn DASessionCreate(allocator: *const c_void) -> DASessionRef;
        fn DADiskCreateFromBSDName(
            allocator: *const c_void,
            session: DASessionRef,
            name: CFStringRef,
        ) -> DADiskRef;
        fn DADiskCopyDescription(disk: DADiskRef) -> CFDictionaryRef;
    }

    /// # Safety
    /// `entry` must be a valid `IOService` object from the current IOKit
    /// iterator and `key` must name a valid CF property.
    unsafe fn prop(entry: IOService, key: &'static str) -> Option<CFType> {
        let cf_key = CFString::from_static_string(key);
        let value = IORegistryEntryCreateCFProperty(
            entry,
            cf_key.as_concrete_TypeRef(),
            std::ptr::null(),
            0,
        );
        if value.is_null() {
            None
        } else {
            Some(CFType::wrap_under_create_rule(value))
        }
    }

    /// # Safety
    /// `dict` must be a live CFDictionary reference.
    unsafe fn dict_value(dict: CFDictionaryRef, key: &'static str) -> Option<CFType> {
        if dict.is_null() {
            return None;
        }
        let cf_key = CFString::from_static_string(key);
        let value = CFDictionaryGetValue(dict, cf_key.as_CFTypeRef());
        if value.is_null() {
            None
        } else {
            Some(CFType::wrap_under_get_rule(value))
        }
    }

    fn value_string(value: &CFType) -> Option<String> {
        let text = value.downcast::<CFString>()?.to_string();
        let trimmed = text.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }

    fn value_bool(value: &CFType) -> Option<bool> {
        let boolean = value.downcast::<CFBoolean>()?;
        Some(bool::from(boolean))
    }

    fn value_u64(value: &CFType) -> Option<u64> {
        let number = value.downcast::<CFNumber>()?;
        let raw = number.to_i64()?;
        (raw > 0).then_some(raw as u64)
    }

    fn value_uuid(value: &CFType) -> Option<String> {
        if let Some(text) = value_string(value) {
            return Some(text);
        }
        let uuid = value.downcast::<CFUUID>()?;
        // SAFETY: `uuid` is a live CFUUID reference; CFUUIDGetUUIDBytes only
        // reads it and returns a plain value struct.
        let bytes = unsafe { CFUUIDGetUUIDBytes(uuid.as_concrete_TypeRef()) };
        Some(format!(
            "{:02X}{:02X}{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
            bytes.byte0, bytes.byte1, bytes.byte2, bytes.byte3,
            bytes.byte4, bytes.byte5, bytes.byte6, bytes.byte7,
            bytes.byte8, bytes.byte9, bytes.byte10, bytes.byte11,
            bytes.byte12, bytes.byte13, bytes.byte14, bytes.byte15
        ))
    }

    /// Enumerates IOMedia services via IOKit and enriches them through
    /// DiskArbitration. Returns `None` when the frameworks return no disks so
    /// the caller can fall back to `diskutil`.
    pub(crate) fn enumerate() -> Option<Vec<DaEntry>> {
        // SAFETY: creates and releases its own DiskArbitration/IOKit resources;
        // all FFI arguments are validated before use.
        unsafe { enumerate_unsafe() }
    }

    /// # Safety
    /// Uses CoreFoundation/IOKit/DiskArbitration FFI; must only be called on a
    /// macOS target and all returned objects are released within this function.
    unsafe fn enumerate_unsafe() -> Option<Vec<DaEntry>> {
        let session = DASessionCreate(std::ptr::null());
        if session.is_null() {
            return None;
        }
        let matching = IOServiceMatching(c"IOMedia".as_ptr());
        if matching.is_null() {
            CFRelease(session as CFTypeRef);
            return None;
        }
        let mut iterator: IOIterator = 0;
        let status = IOServiceGetMatchingServices(0, matching as *const c_void, &mut iterator);
        if status != 0 || iterator == 0 {
            if iterator != 0 {
                IOObjectRelease(iterator);
            }
            CFRelease(session as CFTypeRef);
            return None;
        }

        let mut entries = Vec::new();
        loop {
            let service = IOIteratorNext(iterator);
            if service == 0 {
                break;
            }
            let bsd_name = prop(service, "BSD Name").as_ref().and_then(value_string);
            let Some(bsd_name) = bsd_name else {
                IOObjectRelease(service);
                continue;
            };
            let mut entry = DaEntry {
                bsd_name: bsd_name.clone(),
                whole: prop(service, "Whole")
                    .as_ref()
                    .and_then(value_bool)
                    .unwrap_or(false),
                leaf: prop(service, "Leaf")
                    .as_ref()
                    .and_then(value_bool)
                    .unwrap_or(false),
                size: prop(service, "Size")
                    .as_ref()
                    .and_then(value_u64)
                    .unwrap_or(0),
                content: prop(service, "Content")
                    .as_ref()
                    .and_then(value_string)
                    .unwrap_or_default(),
                volume_kind: None,
                media_name: None,
                volume_name: None,
                mount_point: None,
                uuid: None,
                read_only: prop(service, "Writable")
                    .as_ref()
                    .and_then(value_bool)
                    .map(|writable| !writable)
                    .unwrap_or(false),
                ejectable: prop(service, "Ejectable")
                    .as_ref()
                    .and_then(value_bool)
                    .unwrap_or(false),
                removable: prop(service, "Removable")
                    .as_ref()
                    .and_then(value_bool)
                    .unwrap_or(false),
                internal: None,
                bus_protocol: None,
                serial: None,
            };

            {
                // SAFETY: `session` is a live DASessionRef created above and
                // `cf_name` is a valid CFString kept alive across the call.
                let cf_name = CFString::new(bsd_name.as_str());
                let disk = DADiskCreateFromBSDName(
                    std::ptr::null(),
                    session,
                    cf_name.as_concrete_TypeRef(),
                );
                if !disk.is_null() {
                    let desc = DADiskCopyDescription(disk);
                    if !desc.is_null() {
                        if let Some(text) = dict_value(desc, "Media Name")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.media_name = Some(text);
                        }
                        if let Some(text) = dict_value(desc, "Media Content")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.content = text;
                        }
                        if let Some(text) = dict_value(desc, "Volume Kind")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.volume_kind = Some(text);
                        }
                        if let Some(text) = dict_value(desc, "Volume Name")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.volume_name = Some(text);
                        }
                        if let Some(text) = dict_value(desc, "Volume Path")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.mount_point = Some(text);
                        }
                        if let Some(text) = dict_value(desc, "Device Protocol")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.bus_protocol = Some(text);
                        }
                        if let Some(size) =
                            dict_value(desc, "Media Size").as_ref().and_then(value_u64)
                        {
                            entry.size = size;
                        }
                        if let Some(whole) = dict_value(desc, "Media Whole")
                            .as_ref()
                            .and_then(value_bool)
                        {
                            entry.whole = whole;
                        }
                        if let Some(leaf) =
                            dict_value(desc, "Media Leaf").as_ref().and_then(value_bool)
                        {
                            entry.leaf = leaf;
                        }
                        if let Some(removable) = dict_value(desc, "Media Removable")
                            .as_ref()
                            .and_then(value_bool)
                        {
                            entry.removable = removable;
                        }
                        if let Some(ejectable) = dict_value(desc, "Media Ejectable")
                            .as_ref()
                            .and_then(value_bool)
                        {
                            entry.ejectable = ejectable;
                        }
                        if let Some(writable) = dict_value(desc, "Media Writable")
                            .as_ref()
                            .and_then(value_bool)
                        {
                            entry.read_only = !writable;
                        }
                        if let Some(internal) = dict_value(desc, "Device Internal")
                            .as_ref()
                            .and_then(value_bool)
                        {
                            entry.internal = Some(internal);
                        }
                        if let Some(uuid) = dict_value(desc, "Volume UUID")
                            .as_ref()
                            .and_then(value_uuid)
                        {
                            entry.uuid = Some(uuid);
                        }
                        if entry.uuid.is_none() {
                            if let Some(uuid) =
                                dict_value(desc, "Media UUID").as_ref().and_then(value_uuid)
                            {
                                entry.uuid = Some(uuid);
                            }
                        }
                        if let Some(serial) = dict_value(desc, "Media Serial")
                            .as_ref()
                            .and_then(value_string)
                        {
                            entry.serial = Some(serial);
                        }
                        CFRelease(desc as CFTypeRef);
                    }
                    CFRelease(disk as CFTypeRef);
                }
            }
            entries.push(entry);
            IOObjectRelease(service);
        }
        IOObjectRelease(iterator);
        CFRelease(session as CFTypeRef);
        if entries.is_empty() {
            None
        } else {
            Some(entries)
        }
    }
}

/// Collects raw DiskArbitration/IOKit entries (macOS only; `None` elsewhere).
pub(crate) fn enumerate() -> Option<Vec<DaEntry>> {
    #[cfg(target_os = "macos")]
    {
        ffi::enumerate()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, whole: bool, size: u64, content: &str) -> DaEntry {
        DaEntry {
            bsd_name: name.into(),
            whole,
            size,
            content: content.into(),
            ..DaEntry::default()
        }
    }

    #[test]
    fn parses_disk_ids_and_groups_partitions() {
        assert_eq!(disk_id_for("disk0"), Some("disk0"));
        assert_eq!(disk_id_for("disk12s3"), Some("disk12"));
        assert_eq!(disk_id_for("rdisk0"), None);
        assert_eq!(disk_id_for("disk"), None);

        let mut whole = entry("disk2", true, 500_000, "GUID_partition_scheme");
        whole.media_name = Some("USB DISK".into());
        whole.bus_protocol = Some("USB".into());
        whole.ejectable = true;
        whole.removable = true;
        whole.internal = Some(false);
        let mut efi = entry("disk2s1", false, 200_000, "EFI");
        efi.read_only = false;
        let mut data = entry("disk2s2", false, 300_000, "Microsoft Basic Data");
        data.volume_name = Some("STICK".into());
        data.mount_point = Some("/Volumes/STICK".into());
        data.uuid = Some("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE".into());
        let mut disk0 = entry("disk0", true, 1_000_000, "GUID_partition_scheme");
        disk0.internal = Some(true);
        disk0.bus_protocol = Some("PCI-Express".into());
        let apfs = entry("disk0s2", false, 999_000, "Apple_APFS");

        let disks = entries_from_da(vec![data, disk0, efi, whole, apfs]);
        assert_eq!(disks.len(), 2);
        assert_eq!(disks[0].0.identifier, "disk0");
        assert_eq!(disks[0].0.partitions.len(), 1);
        assert_eq!(disks[0].0.partitions[0].content, "Apple_APFS");
        assert_eq!(
            disks[0].1.as_ref().unwrap().bus_protocol.as_deref(),
            Some("PCI-Express")
        );
        assert_eq!(disks[1].0.identifier, "disk2");
        assert_eq!(disks[1].0.partitions.len(), 2);
        assert_eq!(disks[1].0.partitions[0].identifier, "disk2s1");
        assert_eq!(disks[1].0.partitions[1].name, "STICK");
        assert_eq!(
            disks[1].0.partitions[1].mount_point.as_deref(),
            Some("/Volumes/STICK")
        );
        assert_eq!(
            disks[1].0.partitions[1].uuid.as_deref(),
            Some("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE")
        );
        let info = disks[1].1.as_ref().unwrap();
        assert_eq!(info.bus_protocol.as_deref(), Some("USB"));
        assert_eq!(info.internal, Some(false));
        assert_eq!(info.ejectable, Some(true));
        assert_eq!(disks[1].0.media_name.as_deref(), Some("USB DISK"));
        assert_eq!(info.total_size, Some(500_000));
    }

    #[test]
    fn skips_empty_names_and_uses_volume_kind_fallback() {
        let mut part = entry("disk4s1", false, 100, "");
        part.volume_kind = Some("exfat".into());
        part.volume_name = Some("CARD".into());
        let disks = entries_from_da(vec![entry("", true, 0, ""), part]);
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].0.identifier, "disk4");
        assert_eq!(disks[0].0.size, 100);
        assert_eq!(disks[0].0.partitions[0].content, "exfat");
        assert_eq!(disks[0].0.partitions[0].name, "CARD");
    }
}
