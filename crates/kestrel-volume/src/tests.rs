//! Phase 15.1 engine tests built on synthetic disk images (no privileges,
//! no physical media): partition tables, filesystem detection, bounds and
//! truncation robustness, capability matrix and image scanning.

use crate::block::MemoryDevice;
use crate::detect_filesystem;
use crate::partition::crc32;
use crate::scan::{scan, scan_image};
use crate::types::{support_for, FsKind, PartitionScheme};
use std::io::Write;

// ---------------------------------------------------------------------------
// Image builder helpers
// ---------------------------------------------------------------------------

fn put(buf: &mut [u8], offset: usize, data: &[u8]) {
    buf[offset..offset + data.len()].copy_from_slice(data);
}

fn put_u16le(buf: &mut [u8], offset: usize, value: u16) {
    put(buf, offset, &value.to_le_bytes());
}

fn put_u32le(buf: &mut [u8], offset: usize, value: u32) {
    put(buf, offset, &value.to_le_bytes());
}

fn put_u64le(buf: &mut [u8], offset: usize, value: u64) {
    put(buf, offset, &value.to_le_bytes());
}

fn put_u16be(buf: &mut [u8], offset: usize, value: u16) {
    put(buf, offset, &value.to_be_bytes());
}

fn put_u32be(buf: &mut [u8], offset: usize, value: u32) {
    put(buf, offset, &value.to_be_bytes());
}

fn fat32_vbr() -> Vec<u8> {
    let mut v = vec![0u8; 512];
    v[0] = 0xEB;
    v[1] = 0x58;
    v[2] = 0x90;
    put(&mut v, 3, b"MSWIN4.1");
    put_u16le(&mut v, 11, 512);
    v[13] = 1;
    put_u16le(&mut v, 14, 1);
    v[16] = 2;
    put_u16le(&mut v, 17, 0);
    put_u16le(&mut v, 19, 0);
    v[21] = 0xF8;
    put_u16le(&mut v, 22, 0);
    put_u32le(&mut v, 32, 70_000);
    put_u32le(&mut v, 36, 1);
    put_u32le(&mut v, 67, 0x1234_ABCD);
    put(&mut v, 71, b"KESTREL    ");
    put_u16le(&mut v, 510, 0xAA55);
    v
}

fn fat32_vbr_with_clean_fat() -> Vec<u8> {
    let mut v = fat32_vbr();
    v.resize(1024, 0);
    // FAT starts at sector 1 (offset 512); entry 1 carries the clean bits.
    put_u32le(&mut v, 512 + 4, 0x0FFF_FFFF);
    v
}

fn fat16_vbr() -> Vec<u8> {
    let mut v = vec![0u8; 1024];
    v[0] = 0xEB;
    v[1] = 0x3C;
    v[2] = 0x90;
    put(&mut v, 3, b"MSWIN4.1");
    put_u16le(&mut v, 11, 512);
    v[13] = 1;
    put_u16le(&mut v, 14, 1);
    v[16] = 2;
    put_u16le(&mut v, 17, 512);
    put_u16le(&mut v, 19, 20_000);
    v[21] = 0xF8;
    put_u16le(&mut v, 22, 20);
    put_u32le(&mut v, 39, 0x0102_0304);
    put(&mut v, 43, b"FAT16VOL   ");
    put_u16le(&mut v, 510, 0xAA55);
    put_u16le(&mut v, 512 + 2, 0xFFFF);
    v
}

fn fat12_vbr() -> Vec<u8> {
    let mut v = vec![0u8; 512];
    v[0] = 0xEB;
    v[1] = 0x3C;
    v[2] = 0x90;
    put(&mut v, 3, b"MSWIN4.1");
    put_u16le(&mut v, 11, 512);
    v[13] = 1;
    put_u16le(&mut v, 14, 1);
    v[16] = 2;
    put_u16le(&mut v, 17, 224);
    put_u16le(&mut v, 19, 2000);
    v[21] = 0xF0;
    put_u16le(&mut v, 22, 2);
    put_u32le(&mut v, 39, 0x0000_1111);
    put(&mut v, 43, b"FAT12VOL   ");
    put_u16le(&mut v, 510, 0xAA55);
    v
}

fn exfat_vbr() -> Vec<u8> {
    let mut v = vec![0u8; 512];
    v[0] = 0xEB;
    v[1] = 0x76;
    v[2] = 0x90;
    put(&mut v, 3, b"EXFAT   ");
    put_u64le(&mut v, 72, 4096);
    put_u32le(&mut v, 80, 1);
    put_u32le(&mut v, 84, 1);
    put_u32le(&mut v, 88, 2);
    put_u32le(&mut v, 92, 100);
    put_u32le(&mut v, 96, 0);
    put_u32le(&mut v, 100, 0xCAFE_BABE);
    put_u16le(&mut v, 106, 0);
    put_u16le(&mut v, 510, 0xAA55);
    v
}

fn ntfs_vbr() -> Vec<u8> {
    let mut v = vec![0u8; 512];
    v[0] = 0xEB;
    v[1] = 0x52;
    v[2] = 0x90;
    put(&mut v, 3, b"NTFS    ");
    put_u16le(&mut v, 11, 512);
    v[13] = 8;
    put_u64le(&mut v, 40, 20_000);
    put_u64le(&mut v, 72, 0x1122_3344_5566_7788);
    put_u16le(&mut v, 510, 0xAA55);
    v
}

fn apfs_superblock() -> Vec<u8> {
    let mut v = vec![0u8; 4096];
    put(&mut v, 32, b"NXSB");
    put_u32le(&mut v, 36, 4096);
    put_u64le(&mut v, 40, 100);
    for (index, byte) in v[72..88].iter_mut().enumerate() {
        *byte = index as u8;
    }
    v
}

fn hfs_plus_header(journaled_and_clean: bool) -> Vec<u8> {
    let mut v = vec![0u8; 2048];
    put(&mut v, 1024, b"H+");
    put_u16be(&mut v, 1026, 4);
    let attributes: u32 = if journaled_and_clean {
        (1 << 8) | (1 << 13)
    } else {
        0
    };
    put_u32be(&mut v, 1028, attributes);
    v
}

fn ext_superblock(journal: bool, extents: bool, recover: bool) -> Vec<u8> {
    let mut v = vec![0u8; 4096];
    put_u32le(&mut v, 1024, 1024); // inode count
    put_u32le(&mut v, 1024 + 4, 16_384); // block count
    put_u16le(&mut v, 1024 + 56, 0xEF53);
    put_u16le(&mut v, 1024 + 58, 1); // clean state
    put_u32le(&mut v, 1024 + 76, 1); // dynamic revision
    put_u16le(&mut v, 1024 + 88, 256); // inode size
    let compat = if journal { 0x4 } else { 0 };
    put_u32le(&mut v, 1024 + 92, compat);
    let mut incompat = 0u32;
    if extents {
        incompat |= 0x40 | 0x80 | 0x200;
    }
    if recover {
        incompat |= 0x4;
    }
    put_u32le(&mut v, 1024 + 96, incompat);
    put_u32le(&mut v, 1024 + 100, 0x2);
    for (index, byte) in v[1024 + 104..1024 + 120].iter_mut().enumerate() {
        *byte = 0xA0 + index as u8;
    }
    let label = b"KESTREL";
    put(&mut v, 1024 + 120, label);
    v
}

fn iso_pvd() -> Vec<u8> {
    let mut v = vec![0u8; 0x8000 + 2048];
    v[0x8000] = 1;
    put(&mut v, 0x8001, b"CD001");
    put(&mut v, 0x8000 + 40, b"KESTREL_ISO");
    v
}

fn gpt_type_guid(idx: usize) -> [u8; 16] {
    const EFI_SYSTEM: &str = "c12a7328-f81f-11d2-ba4b-00a0c93ec93b";
    const APPLE_APFS: &str = "7c3457ef-0000-11aa-aa11-00306543ecac";
    let text = match idx {
        0 => EFI_SYSTEM,
        _ => APPLE_APFS,
    };
    let hex: String = text.chars().filter(|c| *c != '-').collect();
    let mut raw = [0u8; 16];
    for (i, chunk) in hex.as_bytes().chunks(2).enumerate() {
        raw[i] = u8::from_str_radix(std::str::from_utf8(chunk).unwrap(), 16).unwrap();
    }
    // Back to on-disk mixed-endian layout.
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&raw[0..4].iter().rev().copied().collect::<Vec<_>>());
    out[4..6].copy_from_slice(&raw[4..6].iter().rev().copied().collect::<Vec<_>>());
    out[6..8].copy_from_slice(&raw[6..8].iter().rev().copied().collect::<Vec<_>>());
    out[8..16].copy_from_slice(&raw[8..16]);
    out
}

fn write_gpt_entry(
    entries: &mut [u8],
    slot: usize,
    type_guid: &[u8; 16],
    first: u64,
    last: u64,
    name: &str,
) {
    let entry = &mut entries[slot * 128..(slot + 1) * 128];
    put(entry, 0, type_guid);
    for (i, byte) in entry[16..32].iter_mut().enumerate() {
        *byte = (slot as u8).wrapping_mul(17).wrapping_add(i as u8);
    }
    put_u64le(entry, 32, first);
    put_u64le(entry, 40, last);
    put_u64le(entry, 48, 0);
    let mut name_units = Vec::new();
    for unit in name.encode_utf16() {
        name_units.extend_from_slice(&unit.to_le_bytes());
    }
    entry[56..56 + name_units.len()].copy_from_slice(&name_units);
}

fn build_gpt_image() -> Vec<u8> {
    const SECTOR: usize = 512;
    const SECTORS: usize = 16_384; // 8 MiB
    let mut img = vec![0u8; SECTOR * SECTORS];
    // Protective MBR.
    let mbr = &mut img[..512];
    mbr[446] = 0x00;
    mbr[446 + 4] = 0xEE;
    put_u32le(mbr, 446 + 8, 1);
    put_u32le(mbr, 446 + 12, (SECTORS - 1) as u32);
    put_u16le(mbr, 510, 0xAA55);
    // Entries.
    let mut entries = vec![0u8; 128 * 128];
    write_gpt_entry(&mut entries, 0, &gpt_type_guid(0), 2048, 4095, "EFI System");
    write_gpt_entry(&mut entries, 1, &gpt_type_guid(1), 4096, 8191, "Mac Data");
    put(&mut img, 2 * SECTOR, &entries);
    // Header.
    let header = build_gpt_header(1, (SECTORS - 1) as u64, 2, 128, 128, entries_crc(&entries));
    put(&mut img, SECTOR, &header);
    // Backup header at the last LBA (same entries array).
    let backup = build_gpt_header((SECTORS - 1) as u64, 1, 2, 128, 128, entries_crc(&entries));
    put(&mut img, (SECTORS - 1) * SECTOR, &backup);
    // Partition contents.
    put(&mut img, 2048 * SECTOR, &fat32_vbr_with_clean_fat());
    put(&mut img, 4096 * SECTOR, &apfs_superblock());
    img
}

fn entries_crc(entries: &[u8]) -> u32 {
    crc32(entries)
}

fn build_gpt_header(
    current: u64,
    backup: u64,
    entries_lba: u64,
    count: u32,
    size: u32,
    entries_crc: u32,
) -> [u8; 512] {
    let mut header = [0u8; 512];
    put(&mut header, 0, b"EFI PART");
    put_u32le(&mut header, 8, 0x0001_0000);
    put_u32le(&mut header, 12, 92);
    put_u64le(&mut header, 24, current);
    put_u64le(&mut header, 32, backup);
    put_u64le(&mut header, 40, 34);
    put_u64le(&mut header, 48, backup.saturating_sub(1).max(34));
    for (i, byte) in header[56..72].iter_mut().enumerate() {
        *byte = 0x30 + i as u8;
    }
    put_u64le(&mut header, 72, entries_lba);
    put_u32le(&mut header, 80, count);
    put_u32le(&mut header, 84, size);
    put_u32le(&mut header, 88, entries_crc);
    let header_crc = crc32(&header[..92]);
    put_u32le(&mut header, 16, header_crc);
    header
}

fn build_mbr_ebr_image() -> Vec<u8> {
    const SECTOR: usize = 512;
    const SECTORS: usize = 8192; // 4 MiB
    let mut img = vec![0u8; SECTOR * SECTORS];
    let mbr = &mut img[..512];
    // Primary 1: NTFS at LBA 2048, 1024 sectors.
    mbr[446 + 4] = 0x07;
    put_u32le(mbr, 446 + 8, 2048);
    put_u32le(mbr, 446 + 12, 1024);
    // Primary 2: extended at LBA 3072, 3072 sectors.
    mbr[446 + 16 + 4] = 0x0F;
    put_u32le(mbr, 446 + 16 + 8, 3072);
    put_u32le(mbr, 446 + 16 + 12, 3072);
    put_u16le(mbr, 510, 0xAA55);

    // First EBR at 3072: logical ext4 at 3072 + 1024 = 4096 (1024 sectors),
    // next EBR at 3072 + 2048 = 5120.
    let ebr1_offset = 3072 * SECTOR;
    let ebr1 = &mut img[ebr1_offset..ebr1_offset + 512];
    ebr1[446 + 4] = 0x83;
    put_u32le(ebr1, 446 + 8, 1024);
    put_u32le(ebr1, 446 + 12, 1024);
    ebr1[446 + 16 + 4] = 0x0F;
    put_u32le(ebr1, 446 + 16 + 8, 2048);
    put_u32le(ebr1, 446 + 16 + 12, 1024);
    put_u16le(ebr1, 510, 0xAA55);

    // Second EBR at 5120: logical FAT32 at 5120 + 256 = 5376 (512 sectors).
    let ebr2_offset = 5120 * SECTOR;
    let ebr2 = &mut img[ebr2_offset..ebr2_offset + 512];
    ebr2[446 + 4] = 0x0C;
    put_u32le(ebr2, 446 + 8, 256);
    put_u32le(ebr2, 446 + 12, 512);
    put_u16le(ebr2, 510, 0xAA55);

    put(&mut img, 2048 * SECTOR, &ntfs_vbr());
    put(&mut img, 4096 * SECTOR, &ext_superblock(true, true, false));
    put(&mut img, 5376 * SECTOR, &fat32_vbr_with_clean_fat());
    img
}

fn build_apm_image() -> Vec<u8> {
    const BLOCK: usize = 512;
    let mut img = vec![0u8; BLOCK * 2048];
    put(&mut img, 0, b"ER");
    put_u16be(&mut img, 2, BLOCK as u16);
    let entry_size = BLOCK;
    for slot in 0..3usize {
        let base = BLOCK + slot * entry_size;
        put(&mut img, base, b"PM");
        put_u32be(&mut img, base + 4, 3);
        match slot {
            0 => {
                put_u32be(&mut img, base + 8, 1);
                put_u32be(&mut img, base + 12, 2);
                put(&mut img, base + 48, b"Apple_partition_map");
            }
            1 => {
                put_u32be(&mut img, base + 8, 4);
                put_u32be(&mut img, base + 12, 100);
                let name = b"Macintosh HD";
                img[base + 16] = name.len() as u8;
                put(&mut img, base + 17, name);
                put(&mut img, base + 48, b"Apple_HFS");
                put_u32be(&mut img, base + 80, 4);
                put_u32be(&mut img, base + 84, 100);
            }
            _ => {
                put_u32be(&mut img, base + 8, 104);
                put_u32be(&mut img, base + 12, 1900);
                put(&mut img, base + 48, b"Apple_Free");
            }
        }
    }
    put(&mut img, 4 * BLOCK, &hfs_plus_header(true));
    img
}

// ---------------------------------------------------------------------------
// CRC + filesystem detectors
// ---------------------------------------------------------------------------

#[test]
fn crc32_matches_standard_vector() {
    assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    assert_eq!(crc32(b""), 0);
}

#[test]
fn detects_fat_family_and_clean_bits() {
    let fat32 = MemoryDevice::from_vec(fat32_vbr_with_clean_fat());
    let info = detect_filesystem(&fat32);
    assert_eq!(info.kind, FsKind::Fat32);
    assert_eq!(info.label.as_deref(), Some("KESTREL"));
    assert_eq!(info.uuid.as_deref(), Some("1234ABCD"));
    assert_eq!(info.dirty, Some(false));

    // Same VBR without the clean-shutdown bit in FAT[1].
    let dirty_fat32 = MemoryDevice::from_vec({
        let mut v = fat32_vbr();
        v.resize(1024, 0);
        v
    });
    assert_eq!(detect_filesystem(&dirty_fat32).dirty, Some(true));

    let fat16 = MemoryDevice::from_vec(fat16_vbr());
    let info16 = detect_filesystem(&fat16);
    assert_eq!(info16.kind, FsKind::Fat16);
    assert_eq!(info16.label.as_deref(), Some("FAT16VOL"));
    assert_eq!(info16.dirty, Some(false));

    let fat12 = MemoryDevice::from_vec(fat12_vbr());
    let info12 = detect_filesystem(&fat12);
    assert_eq!(info12.kind, FsKind::Fat12);
    assert_eq!(info12.label.as_deref(), Some("FAT12VOL"));
    assert_eq!(info12.dirty, None);
}

#[test]
fn detects_exfat_ntfs_and_encrypted_containers() {
    let exfat = MemoryDevice::from_vec(exfat_vbr());
    let info = detect_filesystem(&exfat);
    assert_eq!(info.kind, FsKind::Exfat);
    assert_eq!(info.uuid.as_deref(), Some("CAFEBABE"));
    assert_eq!(info.dirty, Some(false));

    let mut exfat_dirty = exfat_vbr();
    put_u16le(&mut exfat_dirty, 106, 0x3);
    let info_dirty = detect_filesystem(&MemoryDevice::from_vec(exfat_dirty));
    assert_eq!(info_dirty.dirty, Some(true));
    assert!(info_dirty
        .note
        .unwrap_or_default()
        .contains("media failure"));

    let ntfs = MemoryDevice::from_vec(ntfs_vbr());
    let info = detect_filesystem(&ntfs);
    assert_eq!(info.kind, FsKind::Ntfs);
    assert_eq!(info.uuid.as_deref(), Some("1122334455667788"));

    let mut bitlocker = vec![0u8; 512];
    bitlocker[0] = 0xEB;
    put(&mut bitlocker, 3, b"-FVE-FS-");
    assert_eq!(
        detect_filesystem(&MemoryDevice::from_vec(bitlocker)).kind,
        FsKind::Bitlocker
    );

    let mut luks = vec![0u8; 512];
    put(&mut luks, 0, b"LUKS\xBA\xBE");
    put_u16be(&mut luks, 6, 2);
    let info = detect_filesystem(&MemoryDevice::from_vec(luks));
    assert_eq!(info.kind, FsKind::Luks);
    assert_eq!(info.version.as_deref(), Some("LUKS2"));

    let mut refs = vec![0u8; 512];
    refs[0] = 0xEB;
    put(&mut refs, 3, b"ReFS");
    assert_eq!(
        detect_filesystem(&MemoryDevice::from_vec(refs)).kind,
        FsKind::Refs
    );
}

#[test]
fn detects_mac_linux_and_other_filesystems() {
    let apfs = detect_filesystem(&MemoryDevice::from_vec(apfs_superblock()));
    assert_eq!(apfs.kind, FsKind::Apfs);
    assert_eq!(
        apfs.uuid.as_deref(),
        Some("00010203-0405-0607-0809-0a0b0c0d0e0f")
    );
    assert!(apfs.version.unwrap_or_default().contains("4 KiB blocks"));

    let hfs_clean = detect_filesystem(&MemoryDevice::from_vec(hfs_plus_header(true)));
    assert_eq!(hfs_clean.kind, FsKind::HfsPlus);
    assert_eq!(hfs_clean.dirty, Some(false));
    assert!(hfs_clean.note.unwrap_or_default().contains("Journaled"));
    let hfs_dirty = detect_filesystem(&MemoryDevice::from_vec(hfs_plus_header(false)));
    assert_eq!(hfs_dirty.dirty, Some(true));

    let ext4 = detect_filesystem(&MemoryDevice::from_vec(ext_superblock(true, true, false)));
    assert_eq!(ext4.kind, FsKind::Ext4);
    assert_eq!(ext4.label.as_deref(), Some("KESTREL"));
    assert_eq!(
        ext4.uuid.as_deref(),
        Some("a0a1a2a3-a4a5-a6a7-a8a9-aaabacadaeaf")
    );
    assert_eq!(ext4.dirty, Some(false));
    let ext3 = detect_filesystem(&MemoryDevice::from_vec(ext_superblock(true, false, false)));
    assert_eq!(ext3.kind, FsKind::Ext3);
    let ext2 = detect_filesystem(&MemoryDevice::from_vec(ext_superblock(false, false, false)));
    assert_eq!(ext2.kind, FsKind::Ext2);
    let ext_recover = detect_filesystem(&MemoryDevice::from_vec(ext_superblock(true, true, true)));
    assert_eq!(ext_recover.dirty, Some(true));
    assert!(ext_recover.note.unwrap_or_default().contains("recovery"));

    let mut xfs = vec![0u8; 4096];
    put(&mut xfs, 0, b"XFSB");
    for (i, byte) in xfs[32..48].iter_mut().enumerate() {
        *byte = i as u8;
    }
    put(&mut xfs, 108, b"XFSVOL");
    let info = detect_filesystem(&MemoryDevice::from_vec(xfs));
    assert_eq!(info.kind, FsKind::Xfs);
    assert_eq!(info.label.as_deref(), Some("XFSVOL"));
    assert_eq!(
        info.uuid.as_deref(),
        Some("00010203-0405-0607-0809-0a0b0c0d0e0f")
    );

    let mut btrfs = vec![0u8; 0x1_0000 + 1024];
    put(&mut btrfs, 0x1_0040, b"_BHRfS_M");
    for (i, byte) in btrfs[0x1_0020..0x1_0030].iter_mut().enumerate() {
        *byte = 0x10 + i as u8;
    }
    let info = detect_filesystem(&MemoryDevice::from_vec(btrfs));
    assert_eq!(info.kind, FsKind::Btrfs);
    assert_eq!(
        info.uuid.as_deref(),
        Some("10111213-1415-1617-1819-1a1b1c1d1e1f")
    );

    let iso = detect_filesystem(&MemoryDevice::from_vec(iso_pvd()));
    assert_eq!(iso.kind, FsKind::Iso9660);
    assert_eq!(iso.label.as_deref(), Some("KESTREL_ISO"));

    let mut udf = vec![0u8; 0x8000 + 4096];
    put(&mut udf, 0x8001, b"BEA01");
    put(&mut udf, 0x8801, b"NSR02");
    assert_eq!(
        detect_filesystem(&MemoryDevice::from_vec(udf)).kind,
        FsKind::Udf
    );

    let mut swap = vec![0u8; 4096];
    put(&mut swap, 4086, b"SWAPSPACE2");
    assert_eq!(
        detect_filesystem(&MemoryDevice::from_vec(swap)).kind,
        FsKind::Swap
    );

    let mut lvm = vec![0u8; 1024];
    put(&mut lvm, 512, b"LABELONE");
    put(&mut lvm, 536, b"LVM2 001");
    assert_eq!(
        detect_filesystem(&MemoryDevice::from_vec(lvm)).kind,
        FsKind::Lvm2
    );

    let unknown = detect_filesystem(&MemoryDevice::from_vec(vec![0x5A; 4096]));
    assert_eq!(unknown.kind, FsKind::Unknown);
}

#[test]
fn capability_matrix_is_conservative() {
    // Native read-write.
    assert!(support_for(FsKind::Ntfs, "windows").write);
    assert!(support_for(FsKind::Ntfs, "linux").write);
    assert!(support_for(FsKind::Ext4, "linux").write);
    assert!(support_for(FsKind::Apfs, "macos").write);
    assert!(support_for(FsKind::HfsPlus, "macos").write);
    for host in ["windows", "linux", "macos"] {
        assert!(support_for(FsKind::Exfat, host).write);
        assert!(support_for(FsKind::Fat32, host).write);
        assert!(support_for(FsKind::Iso9660, host).read);
        assert!(!support_for(FsKind::Iso9660, host).write);
    }
    // Mac filesystems are read-only outside macOS.
    for host in ["windows", "linux"] {
        let support = support_for(FsKind::Apfs, host);
        assert!(support.read);
        assert!(!support.write);
        let hfs = support_for(FsKind::HfsPlus, host);
        assert!(hfs.read);
        assert!(!hfs.write);
    }
    // NTFS on macOS is read-only without the optional helper.
    let ntfs_mac = support_for(FsKind::Ntfs, "macos");
    assert!(ntfs_mac.read);
    assert!(!ntfs_mac.write);
    // ext outside Linux is read-only for now.
    for host in ["windows", "macos"] {
        let ext = support_for(FsKind::Ext4, host);
        assert!(ext.read);
        assert!(!ext.write);
    }
    // Encrypted / unknown volumes never claim read or write.
    for kind in [FsKind::Bitlocker, FsKind::Luks, FsKind::Unknown] {
        for host in ["windows", "linux", "macos"] {
            let support = support_for(kind, host);
            assert!(!support.read);
            assert!(!support.write);
        }
    }
    // Unsupported host is conservative: read-only where a generic reader exists.
    let unknown_host = support_for(FsKind::Ntfs, "beos");
    assert!(unknown_host.read);
    assert!(!unknown_host.write);
}

// ---------------------------------------------------------------------------
// Partition tables and scanning
// ---------------------------------------------------------------------------

#[test]
fn scans_gpt_with_partition_names_and_capabilities() {
    let img = MemoryDevice::from_vec(build_gpt_image());
    let result = scan(&img, "windows");
    assert_eq!(result.scheme, PartitionScheme::Gpt);
    assert_eq!(result.table_name, "GPT");
    assert_eq!(result.sector_size, 512);
    assert!(
        result.warnings.is_empty(),
        "warnings: {:?}",
        result.warnings
    );
    assert_eq!(result.volumes.len(), 2);

    let efi = &result.volumes[0];
    assert_eq!(efi.index, 1);
    assert_eq!(efi.name, "EFI System");
    assert_eq!(efi.type_label, "EFI System");
    assert_eq!(efi.offset, 2048 * 512);
    assert_eq!(efi.size, 2048 * 512);
    assert_eq!(efi.fs.kind, FsKind::Fat32);
    assert_eq!(efi.fs.dirty, Some(false));
    assert!(efi.read_supported);
    assert!(efi.write_supported);
    assert!(!efi.mounted);

    let mac = &result.volumes[1];
    assert_eq!(mac.index, 2);
    assert_eq!(mac.name, "Mac Data");
    assert_eq!(mac.type_label, "Apple APFS");
    assert_eq!(mac.fs.kind, FsKind::Apfs);
    assert!(mac.read_supported);
    assert!(!mac.write_supported, "APFS cannot be written on Windows");
    assert!(mac.access_note.contains("APFS"));
}

#[test]
fn gpt_uses_backup_header_when_primary_is_corrupted() {
    let mut bytes = build_gpt_image();
    // Corrupt the primary GPT signature; the backup at the last LBA survives.
    bytes[512] = b'X';
    let img = MemoryDevice::from_vec(bytes);
    let result = scan(&img, "linux");
    assert_eq!(result.scheme, PartitionScheme::Gpt);
    assert_eq!(result.volumes.len(), 2);
    assert_eq!(result.volumes[0].fs.kind, FsKind::Fat32);
    assert_eq!(result.volumes[1].fs.kind, FsKind::Apfs);
    // Linux sees APFS read-only too.
    assert!(result.volumes[1].read_supported);
    assert!(!result.volumes[1].write_supported);
}

#[test]
fn gpt_with_bad_entry_crc_is_rejected_with_warning() {
    let mut bytes = build_gpt_image();
    // Flip one byte in the entries array (LBA 2 = offset 1024).
    bytes[1024 + 56] ^= 0xFF;
    let result = scan(&MemoryDevice::from_vec(bytes), "windows");
    assert!(result.volumes.is_empty());
    assert!(result
        .warnings
        .iter()
        .any(|warning| warning.contains("GPT partition table is invalid")));
    assert!(result
        .warnings
        .iter()
        .any(|warning| warning.contains("No partition table or known filesystem")));
}

#[test]
fn scans_mbr_with_extended_ebr_chain() {
    let img = MemoryDevice::from_vec(build_mbr_ebr_image());
    let result = scan(&img, "windows");
    assert_eq!(result.scheme, PartitionScheme::Mbr);
    assert_eq!(result.table_name, "MBR");
    assert!(
        result.warnings.is_empty(),
        "warnings: {:?}",
        result.warnings
    );
    assert_eq!(result.volumes.len(), 3);

    let ntfs = &result.volumes[0];
    assert_eq!((ntfs.index, ntfs.name.as_str()), (1, "Partition 1"));
    assert_eq!(ntfs.type_label, "NTFS / exFAT");
    assert_eq!(ntfs.fs.kind, FsKind::Ntfs);
    assert_eq!(ntfs.offset, 2048 * 512);
    assert_eq!(ntfs.size, 1024 * 512);
    assert!(ntfs.write_supported);

    let ext = &result.volumes[1];
    assert_eq!(ext.index, 5);
    assert_eq!(ext.type_label, "Linux filesystem");
    assert_eq!(ext.fs.kind, FsKind::Ext4);
    assert_eq!(ext.offset, 4096 * 512);
    assert_eq!(ext.size, 1024 * 512);
    assert!(ext.read_supported);
    assert!(
        !ext.write_supported,
        "ext writing on Windows is not enabled yet"
    );

    let fat = &result.volumes[2];
    assert_eq!(fat.index, 6);
    assert_eq!(fat.type_label, "FAT32");
    assert_eq!(fat.fs.kind, FsKind::Fat32);
    assert_eq!(fat.offset, 5376 * 512);
    assert_eq!(fat.size, 512 * 512);
    assert!(fat.write_supported);
}

#[test]
fn scans_apple_partition_map_and_skips_metadata_partitions() {
    let img = MemoryDevice::from_vec(build_apm_image());
    let result = scan(&img, "windows");
    assert_eq!(result.scheme, PartitionScheme::Apm);
    assert_eq!(result.table_name, "Apple Partition Map");
    assert_eq!(result.volumes.len(), 1, "warnings: {:?}", result.warnings);
    let volume = &result.volumes[0];
    assert_eq!(volume.index, 2);
    assert_eq!(volume.name, "Macintosh HD");
    assert_eq!(volume.type_label, "Apple HFS+");
    assert_eq!(volume.offset, 4 * 512);
    assert_eq!(volume.size, 100 * 512);
    assert_eq!(volume.fs.kind, FsKind::HfsPlus);
    assert!(volume.read_supported);
    assert!(!volume.write_supported);
}

#[test]
fn scans_superfloppy_iso_and_whole_disk_fat() {
    let iso = MemoryDevice::from_vec(iso_pvd());
    let result = scan(&iso, "linux");
    assert_eq!(result.scheme, PartitionScheme::Whole);
    assert_eq!(result.table_name, "Whole device");
    assert_eq!(result.volumes.len(), 1);
    let volume = &result.volumes[0];
    assert_eq!(volume.index, 0);
    assert_eq!(volume.scheme, PartitionScheme::Whole);
    assert_eq!(volume.name, "KESTREL_ISO");
    assert_eq!(volume.fs.kind, FsKind::Iso9660);
    assert!(volume.read_supported);
    assert!(!volume.write_supported);

    let fat32 = MemoryDevice::from_vec(fat32_vbr_with_clean_fat());
    let result = scan(&fat32, "windows");
    assert_eq!(result.scheme, PartitionScheme::Whole);
    assert_eq!(result.volumes.len(), 1);
    assert_eq!(result.volumes[0].fs.kind, FsKind::Fat32);
    assert!(result.volumes[0].write_supported);
}

#[test]
fn corrupt_or_tiny_devices_never_panic_and_stay_bounded() {
    let tiny = MemoryDevice::from_vec(vec![0u8; 100]);
    let result = scan(&tiny, "windows");
    assert!(result.volumes.is_empty());
    assert!(result.warnings[0].contains("too small"));

    let garbage = MemoryDevice::from_vec(vec![0xAB; 1 << 20]);
    let result = scan(&garbage, "windows");
    assert!(result.volumes.is_empty());
    assert!(!result.warnings.is_empty());

    // Truncate a valid GPT image at many boundaries: never panic and never
    // claim a partition that extends past the truncated device.
    let image = build_gpt_image();
    for length in [
        0usize,
        1,
        511,
        512,
        1024,
        1536,
        4096,
        65_536,
        1_048_576,
        1_048_576 + 300,
        2_097_152,
        2_097_152 + 64,
        3_000_000,
    ] {
        let truncated = MemoryDevice::from_vec(image[..length.min(image.len())].to_vec());
        let result = scan(&truncated, "windows");
        for volume in &result.volumes {
            assert!(
                volume.offset.saturating_add(volume.size) <= length as u64,
                "volume exceeds truncated device ({length} bytes)"
            );
        }
    }

    // GPT headers claiming an entry array outside the device are rejected
    // (both primary and backup are corrupted so no valid header remains).
    let mut bad = build_gpt_image();
    for header_offset in [512usize, 16_383 * 512] {
        put_u64le(&mut bad, header_offset + 72, 0x0000_FFFF_0000_0000);
        let mut header = bad[header_offset..header_offset + 92].to_vec();
        header[16..20].fill(0);
        let recomputed_crc = crc32(&header);
        put_u32le(&mut bad, header_offset + 16, recomputed_crc);
    }
    let result = scan(&MemoryDevice::from_vec(bad), "windows");
    assert!(result.volumes.is_empty());
    assert!(result
        .warnings
        .iter()
        .any(|warning| warning.contains("GPT partition table is invalid")));
}

#[test]
fn dirty_volume_is_forced_read_only() {
    let mut bytes = build_gpt_image();
    // Partition 1 is FAT32; clear the clean-shutdown bits in its FAT[1].
    put_u32le(&mut bytes, 2048 * 512 + 512 + 4, 0);
    let result = scan(&MemoryDevice::from_vec(bytes), "windows");
    let efi = &result.volumes[0];
    assert_eq!(efi.fs.dirty, Some(true));
    assert!(efi.read_supported);
    assert!(!efi.write_supported);
    assert!(efi.access_note.contains("dirty"));
}

#[test]
fn scans_disk_image_files_via_file_backend() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("mac-backup.img");
    let mut file = std::fs::File::create(&path).unwrap();
    file.write_all(&build_gpt_image()).unwrap();
    file.flush().unwrap();
    let result = scan_image(&path, "windows").unwrap();
    assert_eq!(result.file_name, "mac-backup.img");
    assert_eq!(result.scheme, PartitionScheme::Gpt);
    assert_eq!(result.volumes.len(), 2);
    assert_eq!(result.volumes[0].fs.kind, FsKind::Fat32);
    assert_eq!(result.volumes[1].fs.kind, FsKind::Apfs);
    assert!(result.size >= 8 * 1024 * 1024);

    let iso_path = directory.path().join("installer.iso");
    std::fs::write(&iso_path, iso_pvd()).unwrap();
    let iso = scan_image(&iso_path, "linux").unwrap();
    assert_eq!(iso.volumes.len(), 1);
    assert_eq!(iso.volumes[0].fs.kind, FsKind::Iso9660);

    let missing = scan_image(&directory.path().join("missing.img"), "linux");
    assert!(missing.is_err());
}

#[test]
fn volume_json_shape_is_camel_case_and_stable() {
    let img = MemoryDevice::from_vec(build_gpt_image());
    let result = scan(&img, "windows");
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(json["scheme"], "gpt");
    assert_eq!(json["tableName"], "GPT");
    assert_eq!(json["volumes"][0]["fs"]["kind"], "fat32");
    assert_eq!(json["volumes"][0]["readSupported"], true);
    assert_eq!(json["volumes"][0]["writeSupported"], true);
    assert_eq!(json["volumes"][1]["fs"]["kind"], "apfs");
    assert_eq!(json["volumes"][1]["writeSupported"], false);
    assert!(json["volumes"][1]["accessNote"]
        .as_str()
        .unwrap()
        .contains("APFS"));
}
