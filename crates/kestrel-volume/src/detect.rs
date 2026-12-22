//! Filesystem fingerprinting by on-disk magic/superblock signatures.
//!
//! Every reader is strictly bounded and returns `FsDetection::unknown()` on
//! malformed or unsupported data — never panics. Detectors here are pure
//! (host-independent); capability classification happens in `support_for`.

use crate::block::{read_exact_at, read_prefix, BlockDevice};
use crate::types::{FsDetection, FsKind};

fn u16le(b: &[u8], o: usize) -> Option<u16> {
    b.get(o..o + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}

fn u32le(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn u64le(b: &[u8], o: usize) -> Option<u64> {
    b.get(o..o + 8)
        .map(|s| u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}

fn u16be(b: &[u8], o: usize) -> Option<u16> {
    b.get(o..o + 2).map(|s| u16::from_be_bytes([s[0], s[1]]))
}

fn u32be(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4)
        .map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn uuid_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 16 {
        return None;
    }
    let hex: Vec<String> = bytes[..16].iter().map(|b| format!("{b:02x}")).collect();
    Some(format!(
        "{}-{}-{}-{}-{}",
        hex[0..4].concat(),
        hex[4..6].concat(),
        hex[6..8].concat(),
        hex[8..10].concat(),
        hex[10..16].concat()
    ))
}

fn trim_label(bytes: &[u8]) -> Option<String> {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    let text = String::from_utf8_lossy(&bytes[..end]).trim().to_string();
    if text.is_empty() || text.eq_ignore_ascii_case("no name") {
        None
    } else {
        Some(text)
    }
}

fn unknown() -> FsDetection {
    FsDetection::unknown()
}

/// Detects the filesystem at offset 0 of `device` (a partition slice or a
/// whole-disk device/image). Never reads outside `device`.
pub fn detect_filesystem(device: &dyn BlockDevice) -> FsDetection {
    let len = device.len();
    if len < 512 {
        return unknown();
    }
    let head = read_prefix(device, 0, 65_536).unwrap_or_default();
    if head.len() < 512 {
        return unknown();
    }

    // --- Volume boot records / OEM identifiers --------------------------------
    if &head[3..11] == b"EXFAT   " && is_boot_jump(head[0]) {
        return exfat(&head);
    }
    if &head[3..11] == b"NTFS    " && is_boot_jump(head[0]) {
        return ntfs(&head, len);
    }
    if &head[3..7] == b"ReFS" {
        return FsDetection {
            kind: FsKind::Refs,
            version: Some("ReFS".into()),
            ..FsDetection::unknown()
        };
    }
    if &head[3..11] == b"-FVE-FS-" {
        return FsDetection {
            kind: FsKind::Bitlocker,
            version: Some("BitLocker".into()),
            note: Some("Encrypted volume (BitLocker).".into()),
            ..FsDetection::unknown()
        };
    }
    if head.starts_with(b"LUKS\xba\xbe") {
        let version = u16be(&head, 6).unwrap_or(1);
        return FsDetection {
            kind: FsKind::Luks,
            version: Some(format!("LUKS{version}")),
            note: Some("Encrypted volume (LUKS).".into()),
            ..FsDetection::unknown()
        };
    }

    // --- APFS container superblock (NXSB at block 0 offset 32) ----------------
    if head.len() >= 96 && &head[32..36] == b"NXSB" {
        return apfs(&head);
    }

    // --- HFS+/HFSX and ext superblocks at offset 1024 --------------------------
    if head.len() >= 1100 {
        let signature = &head[1024..1026];
        if signature == b"H+" || signature == b"HX" {
            return hfs(&head);
        }
    }
    if head.len() >= 2048 && u16le(&head, 1024 + 56) == Some(0xEF53) {
        let Some(detection) = ext(&head) else {
            return unknown();
        };
        return detection;
    }

    // --- XFS superblock at 0 ---------------------------------------------------
    if &head[0..4] == b"XFSB" {
        return xfs(&head);
    }

    // --- LVM2 physical volume label at sector 1 --------------------------------
    if head.len() >= 544 && &head[512..520] == b"LABELONE" && &head[536..544] == b"LVM2 001" {
        return FsDetection {
            kind: FsKind::Lvm2,
            version: Some("LVM2".into()),
            note: Some("LVM2 physical volume (needs Linux activation).".into()),
            ..FsDetection::unknown()
        };
    }

    // --- btrfs superblock at 64 KiB --------------------------------------------
    if len >= 0x1_0000 + 72 {
        if let Some(superblock) = read_prefix(device, 0x1_0000, 128) {
            if superblock.get(64..72) == Some(b"_BHRfS_M".as_slice()) {
                return btrfs(&superblock);
            }
        }
    }

    // --- ISO 9660 / UDF volume descriptors at sector 16 (32 KiB) ---------------
    if head.len() >= 0x8000 + 0x800 {
        let pvd = &head[0x8000..];
        if pvd[0] == 1 && &pvd[1..6] == b"CD001" {
            return FsDetection {
                kind: FsKind::Iso9660,
                label: trim_label(&pvd[40..72]),
                version: Some("ISO 9660".into()),
                ..FsDetection::unknown()
            };
        }
        let mut offset = 0usize;
        while offset + 6 <= head.len() - 0x8000 {
            let ident = &head[0x8000 + offset + 1..0x8000 + offset + 6];
            if ident == b"NSR02" || ident == b"NSR03" {
                return FsDetection {
                    kind: FsKind::Udf,
                    version: Some("UDF".into()),
                    note: Some("UDF volume or image.".into()),
                    ..FsDetection::unknown()
                };
            }
            offset += 2048;
        }
    }

    // --- Linux swap signature at the end of the first page ---------------------
    if head.len() >= 4096 && &head[4086..4096] == b"SWAPSPACE2" {
        return FsDetection {
            kind: FsKind::Swap,
            version: Some("swap".into()),
            note: Some("Linux swap space — not a file volume.".into()),
            ..FsDetection::unknown()
        };
    }
    if len >= 65536 {
        if let Some(page) = read_prefix(device, 0, 65_536) {
            if page.len() >= 65_536 && &page[65_526..65_536] == b"SWAPSPACE2" {
                return FsDetection {
                    kind: FsKind::Swap,
                    version: Some("swap".into()),
                    note: Some("Linux swap space — not a file volume.".into()),
                    ..FsDetection::unknown()
                };
            }
        }
    }

    // --- FAT12/16/32 (after the stricter OEM checks above) ---------------------
    if let Some(detection) = fat(device, &head) {
        return detection;
    }

    unknown()
}

fn is_boot_jump(byte: u8) -> bool {
    byte == 0xEB || byte == 0xE9
}

fn exfat(head: &[u8]) -> FsDetection {
    let serial = u32le(head, 100).unwrap_or(0);
    let flags = u16le(head, 106).unwrap_or(0);
    let dirty = flags & 0x1 != 0;
    let media_failure = flags & 0x2 != 0;
    FsDetection {
        kind: FsKind::Exfat,
        uuid: (serial != 0).then(|| format!("{serial:08X}")),
        version: Some("exFAT".into()),
        dirty: Some(dirty),
        note: media_failure.then(|| "exFAT reports a media failure flag.".to_string()),
        ..FsDetection::unknown()
    }
}

fn ntfs(head: &[u8], device_len: u64) -> FsDetection {
    let bytes_per_sector = u16le(head, 11).unwrap_or(512);
    let sectors_per_cluster = head[13];
    let serial = u64le(head, 72).unwrap_or(0);
    let mut notes = Vec::new();
    if bytes_per_sector == 0 || sectors_per_cluster == 0 || sectors_per_cluster > 128 {
        notes.push("NTFS boot sector has unusual geometry.".to_string());
    }
    let total_sectors = u64le(head, 40).unwrap_or(0);
    let declared = total_sectors.saturating_mul(bytes_per_sector as u64);
    if declared > 0 && declared > device_len.saturating_add(1024 * 1024) {
        notes.push("NTFS size fields exceed the partition size.".to_string());
    }
    FsDetection {
        kind: FsKind::Ntfs,
        uuid: (serial != 0).then(|| format!("{serial:016X}")),
        version: Some("NTFS".into()),
        note: (!notes.is_empty()).then(|| notes.join(" ")),
        ..FsDetection::unknown()
    }
}

fn apfs(head: &[u8]) -> FsDetection {
    let block_size = u32le(head, 36).unwrap_or(0);
    let block_count = u64le(head, 40).unwrap_or(0);
    let uuid = head.get(72..88).and_then(uuid_text);
    let version = if block_size > 0 {
        format!("APFS container ({} KiB blocks)", block_size / 1024)
    } else {
        "APFS container".to_string()
    };
    let note = if block_count == 0 {
        Some("APFS container superblock has no block count.".to_string())
    } else {
        Some("APFS container — volume names are resolved by the read driver.".to_string())
    };
    FsDetection {
        kind: FsKind::Apfs,
        uuid,
        version: Some(version),
        note,
        ..FsDetection::unknown()
    }
}

fn hfs(head: &[u8]) -> FsDetection {
    let is_hfsx = &head[1024..1026] == b"HX";
    let attributes = u32be(head, 1028).unwrap_or(0);
    let journaled = attributes & (1 << 13) != 0;
    let unmounted = attributes & (1 << 8) != 0;
    let inconsistent = attributes & (1 << 11) != 0;
    let dirty = !unmounted || inconsistent;
    let mut notes = Vec::new();
    if journaled {
        notes.push("Journaled".to_string());
    }
    if inconsistent {
        notes.push("Volume is marked inconsistent".to_string());
    }
    if !unmounted && !inconsistent {
        notes.push("Volume was not cleanly unmounted".to_string());
    }
    FsDetection {
        kind: FsKind::HfsPlus,
        version: Some(if is_hfsx {
            "HFSX".into()
        } else {
            "HFS+".into()
        }),
        dirty: Some(dirty),
        note: (!notes.is_empty()).then(|| notes.join("; ")),
        ..FsDetection::unknown()
    }
}

fn ext(head: &[u8]) -> Option<FsDetection> {
    let sb = &head[1024..];
    let compat = u32le(sb, 92).unwrap_or(0);
    let incompat = u32le(sb, 96).unwrap_or(0);
    let state = u16le(sb, 58).unwrap_or(0);
    let has_journal = compat & 0x4 != 0;
    let ext4_flags =
        0x40 | 0x80 | 0x200 | 0x400 | 0x1000 | 0x2000 | 0x4000 | 0x8000 | 0x1_0000 | 0x2_0000;
    let kind = if incompat & ext4_flags != 0 {
        FsKind::Ext4
    } else if has_journal {
        FsKind::Ext3
    } else {
        FsKind::Ext2
    };
    let needs_recovery = incompat & 0x4 != 0;
    let invalid_state = state & 0x1 == 0 || state & 0x2 != 0;
    let dirty = needs_recovery || invalid_state;
    let mut notes = Vec::new();
    if has_journal {
        notes.push("Journaled".to_string());
    }
    if needs_recovery {
        notes.push("Journal needs recovery".to_string());
    }
    if state & 0x2 != 0 {
        notes.push("Filesystem reports errors".to_string());
    }
    // Guard against a false positive on a damaged/other superblock: the ext
    // revision level and inode size sanity checks are cheap and conservative.
    let rev_level = u32le(sb, 76).unwrap_or(0);
    let inode_size = u16le(sb, 88).unwrap_or(0);
    if rev_level > 1 || (rev_level >= 1 && inode_size < 128) {
        return None;
    }
    Some(FsDetection {
        kind,
        label: sb.get(120..136).and_then(trim_label),
        uuid: sb.get(104..120).and_then(uuid_text),
        version: Some(kind.display_name().to_string()),
        dirty: Some(dirty),
        note: (!notes.is_empty()).then(|| notes.join("; ")),
    })
}

fn xfs(head: &[u8]) -> FsDetection {
    FsDetection {
        kind: FsKind::Xfs,
        label: head.get(108..120).and_then(trim_label),
        uuid: head.get(32..48).and_then(uuid_text),
        version: Some("XFS".into()),
        ..FsDetection::unknown()
    }
}

fn btrfs(superblock: &[u8]) -> FsDetection {
    let fsid = superblock.get(32..48).and_then(uuid_text);
    FsDetection {
        kind: FsKind::Btrfs,
        uuid: fsid,
        version: Some("btrfs".into()),
        ..FsDetection::unknown()
    }
}

fn fat(device: &dyn BlockDevice, head: &[u8]) -> Option<FsDetection> {
    if !is_boot_jump(head[0]) {
        return None;
    }
    let bytes_per_sector = u16le(head, 11)? as usize;
    if !matches!(bytes_per_sector, 512 | 1024 | 2048 | 4096) {
        return None;
    }
    let sectors_per_cluster = head[13];
    if sectors_per_cluster == 0 || !sectors_per_cluster.is_power_of_two() {
        return None;
    }
    let reserved = u16le(head, 14)? as usize;
    if reserved == 0 {
        return None;
    }
    let fats = head[16];
    if fats == 0 || fats > 4 {
        return None;
    }
    let root_entries = u16le(head, 17)? as usize;
    let total16 = u16le(head, 19)? as u64;
    let media = head[21];
    if !(0xF0..=0xFF).contains(&media) {
        return None;
    }
    let fat_size16 = u16le(head, 22)? as u64;
    let total32 = u32le(head, 32)? as u64;
    let total = if total16 != 0 { total16 } else { total32 };
    if total == 0 {
        return None;
    }
    let fat_size = if fat_size16 != 0 {
        fat_size16
    } else {
        u32le(head, 36)? as u64
    };
    if fat_size == 0 {
        return None;
    }
    if u16le(head, 510)? != 0xAA55 {
        return None;
    }
    let bps = bytes_per_sector as u64;
    let root_dir_sectors = (root_entries as u64 * 32).div_ceil(bps);
    let data_sectors =
        total.checked_sub(reserved as u64 + fats as u64 * fat_size + root_dir_sectors)?;
    let clusters = data_sectors / sectors_per_cluster as u64;
    let (kind, label_offset, serial_offset) = if clusters < 4085 {
        (FsKind::Fat12, 43usize, 39usize)
    } else if clusters < 65_525 {
        (FsKind::Fat16, 43usize, 39usize)
    } else {
        (FsKind::Fat32, 71usize, 67usize)
    };
    if kind == FsKind::Fat32 && root_entries != 0 {
        return None;
    }
    if kind != FsKind::Fat32 && root_entries == 0 {
        return None;
    }
    let label = head
        .get(label_offset..label_offset + 11)
        .and_then(trim_label);
    let serial = u32le(head, serial_offset).unwrap_or(0);
    let fat_offset = reserved as u64 * bps;
    let dirty = if kind == FsKind::Fat12 {
        None
    } else if let Ok(entries) = read_exact_at(device, fat_offset, 8) {
        match kind {
            FsKind::Fat16 => {
                let entry = u16::from_le_bytes([entries[2], entries[3]]);
                Some(entry & 0x8000 == 0 || entry & 0x4000 == 0)
            }
            FsKind::Fat32 => {
                let entry = u32::from_le_bytes([entries[4], entries[5], entries[6], entries[7]]);
                Some(entry & 0x0800_0000 == 0 || entry & 0x0400_0000 == 0)
            }
            _ => None,
        }
    } else {
        None
    };
    Some(FsDetection {
        kind,
        label,
        uuid: (serial != 0).then(|| format!("{serial:08X}")),
        version: Some(kind.display_name().to_string()),
        dirty,
        ..FsDetection::unknown()
    })
}
