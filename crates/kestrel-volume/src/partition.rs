//! Partition-table parsers (GPT, MBR + EBR chain, Apple Partition Map) with
//! strict bounds checking and CRC validation. All functions take a read-only
//! [`BlockDevice`] so synthetic images and real block devices use one parser.

use crate::block::{read_exact_at, read_prefix, BlockDevice};
use crate::types::PartitionScheme;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawPartition {
    pub index: u32,
    pub scheme: PartitionScheme,
    pub name: String,
    pub type_label: String,
    pub offset: u64,
    pub size: u64,
    pub bootable: bool,
    /// Stable partition identity from the table (GPT unique GUID, or
    /// MBR signature + start LBA). Never a drive letter.
    pub unique_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DetectedTable {
    pub scheme: PartitionScheme,
    pub table_name: String,
    /// Disk-level identity (GPT disk GUID or MBR disk signature) used for
    /// stable volume ids and hotplug identity re-checks.
    pub disk_id: Option<String>,
    pub partitions: Vec<RawPartition>,
    pub warnings: Vec<String>,
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

fn le_u32(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn le_u64(b: &[u8], o: usize) -> Option<u64> {
    b.get(o..o + 8)
        .map(|s| u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}

fn be_u16(b: &[u8], o: usize) -> Option<u16> {
    b.get(o..o + 2).map(|s| u16::from_be_bytes([s[0], s[1]]))
}

fn be_u32(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4)
        .map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

/// Standard IEEE CRC-32 (reflected polynomial 0xEDB88320), used by GPT.
pub(crate) fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in bytes {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Formats a GPT on-disk GUID (first three fields little-endian).
fn gpt_guid(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 16 {
        return None;
    }
    let d1 = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let d2 = u16::from_le_bytes([bytes[4], bytes[5]]);
    let d3 = u16::from_le_bytes([bytes[6], bytes[7]]);
    Some(format!(
        "{d1:08x}-{d2:04x}-{d3:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    ))
}

fn clamp_range(
    offset: u64,
    size: u64,
    device_len: u64,
    label: &str,
    warnings: &mut Vec<String>,
) -> Option<(u64, u64)> {
    if size == 0 {
        warnings.push(format!("{label} has zero length and was skipped."));
        return None;
    }
    if offset >= device_len {
        warnings.push(format!(
            "{label} starts past the end of the device and was skipped."
        ));
        return None;
    }
    let end = offset.saturating_add(size);
    if end > device_len {
        let clamped = device_len - offset;
        warnings.push(format!(
            "{label} extends past the end of the device; clamped to {clamped} bytes."
        ));
        return Some((offset, clamped));
    }
    Some((offset, size))
}

// ---------------------------------------------------------------------------
// GPT
// ---------------------------------------------------------------------------

struct GptHeader {
    entries_lba: u64,
    entry_count: u32,
    entry_size: u32,
    entries_crc: u32,
    disk_guid: Option<String>,
}

fn parse_gpt_header(buf: &[u8], capacity: u64, sector_size: u64) -> Result<GptHeader, String> {
    if buf.len() < 92 || &buf[0..8] != b"EFI PART" {
        return Err("missing EFI PART signature".into());
    }
    let header_size = le_u32(buf, 12).ok_or("truncated GPT header")? as usize;
    if !(92..=1024).contains(&header_size) || header_size > buf.len() {
        return Err("invalid GPT header size".into());
    }
    let stored_crc = le_u32(buf, 16).ok_or("truncated GPT header")?;
    let mut header = buf[..header_size].to_vec();
    header[16..20].fill(0);
    if crc32(&header) != stored_crc {
        return Err("GPT header checksum mismatch".into());
    }
    let entries_lba = le_u64(buf, 72).ok_or("truncated GPT header")?;
    let entry_count = le_u32(buf, 80).ok_or("truncated GPT header")?;
    let entry_size = le_u32(buf, 84).ok_or("truncated GPT header")?;
    let entries_crc = le_u32(buf, 88).ok_or("truncated GPT header")?;
    if entry_count == 0 || entry_count > 1024 {
        return Err("unsupported GPT partition entry count".into());
    }
    if !(128..=2048).contains(&entry_size) || entry_size % 8 != 0 {
        return Err("unsupported GPT partition entry size".into());
    }
    let entries_bytes = entry_count as u64 * entry_size as u64;
    let start = entries_lba
        .checked_mul(sector_size)
        .ok_or("GPT entry array offset overflow")?;
    if entries_lba == 0 || start.saturating_add(entries_bytes) > capacity {
        return Err("GPT partition entry array is outside the device".into());
    }
    let disk_guid = gpt_guid(&buf[56..72.min(buf.len())]);
    Ok(GptHeader {
        entries_lba,
        entry_count,
        entry_size,
        entries_crc,
        disk_guid,
    })
}

fn gpt_type_label(type_guid: &str) -> &'static str {
    match type_guid {
        "c12a7328-f81f-11d2-ba4b-00a0c93ec93b" => "EFI System",
        "ebd0a0a2-b9e5-4433-87c0-68b6b72699c7" => "Microsoft basic data",
        "e3c9e316-0b5c-4db8-817d-f92df00215ae" => "Microsoft reserved",
        "de94bba4-06d1-4d40-a16a-bfd50179d6ac" => "Windows recovery",
        "21686148-6449-6e6f-744e-656564454649" => "BIOS boot",
        "48465300-0000-11aa-aa11-00306543ecac" => "Apple HFS+",
        "7c3457ef-0000-11aa-aa11-00306543ecac" => "Apple APFS",
        "426f6f74-0000-11aa-aa11-00306543ecac" => "Apple boot",
        "0fc63daf-8483-4772-8e79-3d69d8477de4" => "Linux filesystem",
        "0657fd6d-a4ab-43c4-84e5-0933c84b4f4f" => "Linux swap",
        "e6d6d379-f507-44c2-a23c-238f2a3df928" => "Linux LVM",
        "a19d880f-05fc-4d3b-a006-743f0f84911e" => "Linux RAID",
        _ => "GPT partition",
    }
}

fn utf16le_name(bytes: &[u8]) -> Option<String> {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|chunk| u16::from_le_bytes(*chunk))
        .take_while(|&unit| unit != 0)
        .collect();
    if units.is_empty() {
        return None;
    }
    let text: String = char::decode_utf16(units)
        .map(|item| item.unwrap_or('\u{FFFD}'))
        .collect();
    let trimmed = text.trim().trim_end_matches('\u{FFFD}').to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

const SECTOR_512: usize = 512;

pub(crate) fn parse_gpt(
    device: &dyn BlockDevice,
    sector_size: u32,
) -> Result<DetectedTable, String> {
    let sector = sector_size as u64;
    let len = device.len();
    let total_lbas = len / sector.max(1);
    if total_lbas < 3 {
        return Err("device is too small for GPT".into());
    }
    let header_buf = (sector as usize).min(1024);
    let primary_buf = read_exact_at(device, sector, header_buf).map_err(|error| error.0)?;
    let header = match parse_gpt_header(&primary_buf, len, sector) {
        Ok(header) => header,
        Err(primary_error) => {
            let backup_offset = (total_lbas - 1)
                .checked_mul(sector)
                .ok_or("GPT backup header offset overflow")?;
            let backup_buf = read_exact_at(device, backup_offset, header_buf)
                .map_err(|_| format!("{primary_error}; backup GPT header is unreadable"))?;
            parse_gpt_header(&backup_buf, len, sector)
                .map_err(|backup_error| format!("{primary_error}; backup: {backup_error}"))?
        }
    };
    let entries_bytes = header.entry_count as u64 * header.entry_size as u64;
    let entries_offset = header
        .entries_lba
        .checked_mul(sector)
        .ok_or("GPT entry array offset overflow")?;
    let entries_len = usize::try_from(entries_bytes).map_err(|_| "GPT entry array too large")?;
    let entries = read_exact_at(device, entries_offset, entries_len)
        .map_err(|_| "GPT partition entry array is unreadable".to_string())?;
    if crc32(&entries) != header.entries_crc {
        return Err("GPT partition entry array checksum mismatch".into());
    }
    let mut warnings = Vec::new();
    let mut partitions = Vec::new();
    let entry_size = header.entry_size as usize;
    for slot in 0..header.entry_count as usize {
        let entry = &entries[slot * entry_size..slot * entry_size + entry_size];
        let type_guid = gpt_guid(&entry[0..16]).unwrap_or_default();
        if entry[0..16].iter().all(|&byte| byte == 0) {
            continue;
        }
        let Some(first_lba) = le_u64(entry, 32) else {
            continue;
        };
        let Some(last_lba) = le_u64(entry, 40) else {
            continue;
        };
        if last_lba < first_lba {
            warnings.push(format!(
                "GPT partition {} has an inverted sector range.",
                slot + 1
            ));
            continue;
        }
        let Some(offset) = first_lba.checked_mul(sector) else {
            warnings.push(format!("GPT partition {} offset overflowed.", slot + 1));
            continue;
        };
        let size = (last_lba - first_lba + 1).saturating_mul(sector);
        let label = format!("GPT partition {}", slot + 1);
        let Some((offset, size)) = clamp_range(offset, size, len, &label, &mut warnings) else {
            continue;
        };
        let attributes = le_u64(entry, 48).unwrap_or(0);
        let name = utf16le_name(&entry[56..entry.len().min(128)])
            .unwrap_or_else(|| format!("Partition {}", slot + 1));
        let unique_id = gpt_guid(&entry[16..32]).map(|guid| format!("gpt-{guid}"));
        partitions.push(RawPartition {
            index: (slot + 1) as u32,
            scheme: PartitionScheme::Gpt,
            name,
            type_label: gpt_type_label(&type_guid).to_string(),
            offset,
            size,
            bootable: attributes & 0x4 != 0,
            unique_id,
        });
    }
    Ok(DetectedTable {
        scheme: PartitionScheme::Gpt,
        table_name: "GPT".into(),
        disk_id: header.disk_guid.map(|guid| format!("gpt-disk-{guid}")),
        partitions,
        warnings,
    })
}

// ---------------------------------------------------------------------------
// MBR (+ EBR chain)
// ---------------------------------------------------------------------------

fn mbr_type_label(kind: u8) -> &'static str {
    match kind {
        0x01 => "FAT12",
        0x04 | 0x06 | 0x0E => "FAT16",
        0x0B | 0x0C => "FAT32",
        0x07 => "NTFS / exFAT",
        0x17 | 0x1B | 0x1C => "Hidden FAT/NTFS (ISO hybrid)",
        0x27 => "Windows recovery",
        0x82 => "Linux swap",
        0x83 => "Linux filesystem",
        0x8E => "Linux LVM",
        0xFD => "Linux RAID",
        0xEF => "EFI System",
        0xAF => "Apple HFS/HFS+",
        0xAB => "Apple boot",
        0xA5 => "FreeBSD",
        0xA6 => "OpenBSD",
        0xA8 => "macOS UFS",
        _ => "Partition",
    }
}

fn is_extended_type(kind: u8) -> bool {
    matches!(kind, 0x05 | 0x0F | 0x85)
}

fn read_mbr_entries(buf: &[u8]) -> Option<&[u8]> {
    if buf.len() < 512 || buf[510] != 0x55 || buf[511] != 0xAA {
        return None;
    }
    buf.get(446..510)
}

fn entry_is_valid(status: u8, kind: u8, lba: u32, sectors: u32) -> bool {
    (status == 0x00 || status == 0x80) && kind != 0 && kind != 0xEE && lba != 0 && sectors != 0
}

pub(crate) fn parse_mbr(
    device: &dyn BlockDevice,
    sector_size: u32,
) -> Result<DetectedTable, String> {
    let sector = sector_size as u64;
    let len = device.len();
    let mbr = read_exact_at(device, 0, SECTOR_512).map_err(|error| error.0)?;
    let Some(table) = read_mbr_entries(&mbr) else {
        return Err("no MBR boot signature".into());
    };
    let disk_signature = mbr
        .get(440..444)
        .map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
    let disk_id = disk_signature
        .filter(|value| *value != 0)
        .map(|value| format!("mbr-signature-{value:08x}"));
    let mut warnings = Vec::new();
    let mut partitions = Vec::new();
    let mut extended: Option<(u32, u8)> = None;
    for (slot, entry) in table.as_chunks::<16>().0.iter().enumerate() {
        let status = entry[0];
        let kind = entry[4];
        let lba = le_u32(entry, 8).unwrap_or(0);
        let sectors = le_u32(entry, 12).unwrap_or(0);
        if kind == 0xEE {
            continue;
        }
        if !entry_is_valid(status, kind, lba, sectors) {
            continue;
        }
        if is_extended_type(kind) {
            extended = Some((lba, kind));
            continue;
        }
        let Some(offset) = (lba as u64).checked_mul(sector) else {
            continue;
        };
        let size = sectors as u64 * sector;
        let label = format!("MBR partition {}", slot + 1);
        let Some((offset, size)) = clamp_range(offset, size, len, &label, &mut warnings) else {
            continue;
        };
        let unique_id = Some(match disk_signature {
            Some(signature) if signature != 0 => format!("mbr-{signature:08x}-{lba}"),
            _ => format!("mbr-{lba}-{sectors}"),
        });
        partitions.push(RawPartition {
            index: (slot + 1) as u32,
            scheme: PartitionScheme::Mbr,
            name: format!("Partition {}", slot + 1),
            type_label: mbr_type_label(kind).to_string(),
            offset,
            size,
            bootable: status == 0x80,
            unique_id,
        });
    }
    if let Some((base_lba, _kind)) = extended {
        let base = base_lba as u64;
        let mut current = base;
        let mut visited: Vec<u64> = Vec::new();
        let mut logical_number: u32 = 5;
        loop {
            if visited.contains(&current) || visited.len() >= 64 {
                warnings.push("Extended partition chain loops or is too long; stopped.".into());
                break;
            }
            visited.push(current);
            let Some(offset) = current.checked_mul(sector) else {
                break;
            };
            let Ok(ebr) = read_exact_at(device, offset, SECTOR_512) else {
                warnings.push("An extended partition boot record is unreadable.".into());
                break;
            };
            let Some(entries) = read_mbr_entries(&ebr) else {
                warnings.push("An extended partition boot record is malformed.".into());
                break;
            };
            let first = &entries[0..16];
            let status = first[0];
            let kind = first[4];
            let rel_lba = le_u32(first, 8).unwrap_or(0);
            let sectors = le_u32(first, 12).unwrap_or(0);
            if !is_extended_type(kind) && entry_is_valid(status, kind, rel_lba, sectors) {
                let logical_offset = current
                    .checked_add(rel_lba as u64)
                    .and_then(|lba| lba.checked_mul(sector));
                let size = sectors as u64 * sector;
                if let Some(offset) = logical_offset {
                    let label = format!("Logical partition {logical_number}");
                    if let Some((offset, size)) =
                        clamp_range(offset, size, len, &label, &mut warnings)
                    {
                        let absolute_lba = current.saturating_add(rel_lba as u64);
                        let unique_id = Some(match disk_signature {
                            Some(signature) if signature != 0 => {
                                format!("mbr-{signature:08x}-{absolute_lba}")
                            }
                            _ => format!("mbr-{absolute_lba}-{sectors}"),
                        });
                        partitions.push(RawPartition {
                            index: logical_number,
                            scheme: PartitionScheme::Mbr,
                            name: format!("Partition {logical_number}"),
                            type_label: mbr_type_label(kind).to_string(),
                            offset,
                            size,
                            bootable: status == 0x80,
                            unique_id,
                        });
                    }
                }
                logical_number = logical_number.saturating_add(1);
            }
            let next = &entries[16..32];
            let next_kind = next[4];
            let next_rel = le_u32(next, 8).unwrap_or(0);
            if is_extended_type(next_kind) && next_rel != 0 {
                let Some(next_abs) = base.checked_add(next_rel as u64) else {
                    break;
                };
                current = next_abs;
            } else {
                break;
            }
        }
    }
    Ok(DetectedTable {
        scheme: PartitionScheme::Mbr,
        table_name: "MBR".into(),
        disk_id,
        partitions,
        warnings,
    })
}

// ---------------------------------------------------------------------------
// Apple Partition Map (APM)
// ---------------------------------------------------------------------------

fn apm_type_label(kind: &str) -> String {
    match kind {
        "Apple_HFS" => "Apple HFS+".into(),
        "Apple_APFS" => "Apple APFS".into(),
        "Apple_Boot" => "Apple boot".into(),
        "Apple_Recovery" => "Apple Recovery".into(),
        "Apple_Boot_Recovery_Partition" => "Apple Recovery".into(),
        "DOS_FAT_32" => "FAT32".into(),
        "DOS_FAT_16" | "MS-DOS" => "FAT16".into(),
        "Microsoft Basic Data" => "Microsoft basic data".into(),
        "Linux" => "Linux filesystem".into(),
        "" => "APM partition".into(),
        other => other.to_string(),
    }
}

fn pascal_text(bytes: &[u8]) -> Option<String> {
    let len = (*bytes.first()? as usize)
        .min(bytes.len().saturating_sub(1))
        .min(32);
    let text = String::from_utf8_lossy(&bytes[1..1 + len])
        .trim()
        .to_string();
    (!text.is_empty()).then_some(text)
}

fn c_string(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

pub(crate) fn parse_apm(device: &dyn BlockDevice) -> Option<DetectedTable> {
    let head = read_prefix(device, 0, 4096)?;
    if head.len() < 512 || &head[0..2] != b"ER" {
        return None;
    }
    let block_size = be_u16(&head, 2)? as u64;
    if !matches!(block_size, 512 | 1024 | 2048 | 4096) {
        return None;
    }
    let first = read_exact_at(device, block_size, block_size as usize).ok()?;
    if first.len() < 136 || &first[0..2] != b"PM" {
        return None;
    }
    let map_count = be_u32(&first, 4)? as usize;
    if map_count == 0 || map_count > 64 {
        return None;
    }
    let total = block_size as usize * map_count;
    let buffer = read_exact_at(device, block_size, total).ok()?;
    let mut warnings = Vec::new();
    let mut partitions = Vec::new();
    let len = device.len();
    for slot in 0..map_count {
        let entry = &buffer[slot * block_size as usize..slot * block_size as usize + 136];
        if &entry[0..2] != b"PM" {
            continue;
        }
        let start_block = be_u32(entry, 8).unwrap_or(0) as u64;
        let block_count = be_u32(entry, 12).unwrap_or(0) as u64;
        let name = pascal_text(&entry[16..48]);
        let kind = c_string(&entry[48..80]);
        if matches!(
            kind.as_str(),
            "Apple_Free" | "Apple_partition_map" | "Apple_Void" | "Apple_Scratch"
        ) || block_count == 0
        {
            continue;
        }
        let data_start = be_u32(entry, 80).unwrap_or(0) as u64;
        let data_count = be_u32(entry, 84).unwrap_or(0) as u64;
        let (start, count) = if data_count > 0 {
            (data_start, data_count)
        } else {
            (start_block, block_count)
        };
        let Some(offset) = start.checked_mul(block_size) else {
            continue;
        };
        let size = count.saturating_mul(block_size);
        let label = format!("APM partition {}", slot + 1);
        let Some((offset, size)) = clamp_range(offset, size, len, &label, &mut warnings) else {
            continue;
        };
        partitions.push(RawPartition {
            index: (slot + 1) as u32,
            scheme: PartitionScheme::Apm,
            name: name.unwrap_or_else(|| format!("Partition {}", slot + 1)),
            type_label: apm_type_label(&kind),
            offset,
            size,
            bootable: false,
            unique_id: Some(format!("apm-{start_block}-{count}")),
        });
    }
    Some(DetectedTable {
        scheme: PartitionScheme::Apm,
        table_name: "Apple Partition Map".into(),
        disk_id: None,
        partitions,
        warnings,
    })
}

/// Picks the logical sector size used by GPT/MBR LBA arithmetic. A GPT header
/// at byte 4096 means 4K logical sectors; otherwise 512 is used.
pub(crate) fn detect_sector_size(device: &dyn BlockDevice) -> u32 {
    if let Some(sig) = read_prefix(device, 512, 8) {
        if sig == b"EFI PART" {
            return 512;
        }
    }
    if let Some(sig) = read_prefix(device, 4096, 8) {
        if sig == b"EFI PART" {
            return 4096;
        }
    }
    // MBR/GPT protective disks with 4K logical sectors still carry GPT at
    // byte 4096; if no GPT signature exists we stay at the common 512 default
    // and byte-offset parsers (APM/MBR VBR) are unaffected.
    512
}

/// True when the first 1024 bytes contain a GPT header at LBA 1 (512 or 4096).
pub(crate) fn has_gpt_header(device: &dyn BlockDevice, sector_size: u32) -> bool {
    read_prefix(device, sector_size as u64, 8)
        .map(|sig| sig == b"EFI PART")
        .unwrap_or(false)
}
