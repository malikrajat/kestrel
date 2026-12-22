// Phase 15.1 mock backend: read-only volume discovery (unprivileged listing,
// simulated Administrator scan) and disk-image inspection. State resets via
// resetMockPhase15State.

import type {
  FsDetection,
  PartitionScheme,
  ScannedVolume,
  VolumeDevice,
  VolumeDeviceList,
  VolumeImageScan,
} from "./types";

function envelope(
  code: string,
  message: string,
  detail?: string,
): { code: string; message: string; detail?: string; retryable: boolean } {
  return { code, message, detail, retryable: false };
}

let platformResolver: () => boolean = () =>
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

export function configurePhase15Platform(resolver: () => boolean): void {
  platformResolver = resolver;
}

function hostPlatform(): "windows" | "linux" {
  return platformResolver() ? "windows" : "linux";
}

let elevatedScanCount = 0;
let imageScanLog: string[] = [];
let customDevices: VolumeDevice[] | null = null;

export function resetMockPhase15State(): void {
  elevatedScanCount = 0;
  imageScanLog = [];
  customDevices = null;
}

export function mockSetVolumeDevices(devices: VolumeDevice[] | null): void {
  customDevices = devices ? structuredClone(devices) : null;
}

export function mockGetElevatedVolumeScanCount(): number {
  return elevatedScanCount;
}

export function mockGetVolumeImageScanLog(): string[] {
  return [...imageScanLog];
}

function fs(kind: FsDetection["kind"], extra: Partial<FsDetection> = {}): FsDetection {
  return { kind, ...extra };
}

interface VolumeInput {
  index: number;
  name: string;
  typeLabel: string;
  offset: number;
  size: number;
  fs: FsDetection;
  readSupported: boolean;
  writeSupported: boolean;
  accessNote: string;
  scheme?: PartitionScheme;
  bootable?: boolean;
  mountPoint?: string | null;
  mounted?: boolean;
  osReadOnly?: boolean;
}

function volume(input: VolumeInput): ScannedVolume {
  return {
    index: input.index,
    scheme: input.scheme ?? "gpt",
    name: input.name,
    typeLabel: input.typeLabel,
    offset: input.offset,
    size: input.size,
    bootable: input.bootable ?? false,
    fs: input.fs,
    readSupported: input.readSupported,
    writeSupported: input.writeSupported,
    accessNote: input.accessNote,
    mountPoint: input.mountPoint ?? null,
    mounted: input.mounted ?? false,
    osReadOnly: input.osReadOnly ?? false,
  };
}

const NTFS_RW = "Opened read-write by Windows.";
const EXT4_RW = "Opened read-write by Linux.";
const FAT_RW = "Opened read-write by Windows.";
const APFS_RO = "Read-only in Kestrel: APFS writing is only safe on macOS.";
const ISO_RO = "Read-only image or optical filesystem.";

function windowsBaseDevices(): VolumeDevice[] {
  return [
    {
      id: "drive:C:",
      name: "Local Disk (C:)",
      kind: "fixed",
      transport: "unknown",
      size: 512_000_000_000,
      scheme: "whole",
      tableName: "Mounted volume",
      volumes: [
        volume({
          index: 0,
          scheme: "whole",
          name: "Windows",
          typeLabel: "NTFS",
          offset: 0,
          size: 512_000_000_000,
          fs: fs("ntfs", { label: "Windows", version: "NTFS" }),
          readSupported: true,
          writeSupported: true,
          accessNote: NTFS_RW,
          mountPoint: "C:\\",
          mounted: true,
        }),
      ],
      warnings: [],
      rawAccess: false,
      elevated: false,
    },
    {
      id: "drive:E:",
      name: "USB STICK (E:)",
      kind: "removable",
      transport: "unknown",
      size: 31_000_000_000,
      scheme: "whole",
      tableName: "Mounted volume",
      volumes: [
        volume({
          index: 0,
          scheme: "whole",
          name: "USB STICK",
          typeLabel: "NTFS",
          offset: 0,
          size: 31_000_000_000,
          fs: fs("ntfs", { label: "USB STICK", version: "NTFS" }),
          readSupported: true,
          writeSupported: true,
          accessNote: NTFS_RW,
          mountPoint: "E:\\",
          mounted: true,
        }),
      ],
      warnings: [],
      rawAccess: false,
      elevated: false,
    },
  ];
}

function windowsElevatedDevices(): VolumeDevice[] {
  return [
    {
      id: "physical:1",
      name: "SanDisk Ultra USB 3.0",
      kind: "removable",
      transport: "usb",
      size: 64_000_000_000,
      scheme: "gpt",
      tableName: "GPT",
      volumes: [
        volume({
          index: 1,
          name: "EFI System",
          typeLabel: "EFI System",
          offset: 1_048_576,
          size: 536_870_912,
          fs: fs("fat32", { label: "EFI", version: "FAT32" }),
          readSupported: true,
          writeSupported: true,
          accessNote: FAT_RW,
          bootable: true,
        }),
        volume({
          index: 2,
          name: "Mac Data",
          typeLabel: "Apple APFS",
          offset: 538_968_064,
          size: 32_000_000_000,
          fs: fs("apfs", {
            version: "APFS container (4 KiB blocks)",
            note: "APFS container — volume names are resolved by the read driver.",
          }),
          readSupported: true,
          writeSupported: false,
          accessNote: APFS_RO,
        }),
        volume({
          index: 3,
          name: "USB STICK",
          typeLabel: "Microsoft basic data",
          offset: 32_538_968_064,
          size: 31_000_000_000,
          fs: fs("ntfs", { label: "USB STICK", version: "NTFS" }),
          readSupported: true,
          writeSupported: true,
          accessNote: NTFS_RW,
          mountPoint: "E:\\",
          mounted: true,
        }),
      ],
      warnings: [],
      rawAccess: true,
      elevated: true,
    },
    {
      id: "physical:0",
      name: "NVMe Kestrel SSD",
      kind: "fixed",
      transport: "nvme",
      size: 512_000_000_000,
      scheme: "gpt",
      tableName: "GPT",
      volumes: [
        volume({
          index: 1,
          name: "EFI System",
          typeLabel: "EFI System",
          offset: 1_048_576,
          size: 536_870_912,
          fs: fs("fat32", { version: "FAT32" }),
          readSupported: true,
          writeSupported: true,
          accessNote: FAT_RW,
          bootable: true,
        }),
        volume({
          index: 2,
          name: "Windows",
          typeLabel: "Microsoft basic data",
          offset: 538_968_064,
          size: 510_000_000_000,
          fs: fs("ntfs", { label: "Windows", version: "NTFS" }),
          readSupported: true,
          writeSupported: true,
          accessNote: NTFS_RW,
          mountPoint: "C:\\",
          mounted: true,
        }),
        volume({
          index: 3,
          name: "Recovery",
          typeLabel: "Windows recovery",
          offset: 510_538_968_064,
          size: 1_000_000_000,
          fs: fs("ntfs", { version: "NTFS" }),
          readSupported: true,
          writeSupported: true,
          accessNote: NTFS_RW,
        }),
      ],
      warnings: [],
      rawAccess: true,
      elevated: true,
    },
  ];
}

function linuxBaseDevices(): VolumeDevice[] {
  return [
    {
      id: "physical:nvme0n1",
      name: "Kestrel NVMe (/dev/nvme0n1)",
      kind: "fixed",
      transport: "nvme",
      size: 512_000_000_000,
      scheme: "gpt",
      tableName: "GPT",
      volumes: [
        volume({
          index: 1,
          name: "EFI System",
          typeLabel: "EFI System",
          offset: 1_048_576,
          size: 536_870_912,
          fs: fs("fat32", { version: "FAT32" }),
          readSupported: true,
          writeSupported: true,
          accessNote: "Opened read-write by Linux.",
          bootable: true,
        }),
        volume({
          index: 2,
          name: "Linux Root",
          typeLabel: "Linux filesystem",
          offset: 538_968_064,
          size: 511_000_000_000,
          fs: fs("ext4", { label: "kestrel-root", version: "ext4" }),
          readSupported: true,
          writeSupported: true,
          accessNote: EXT4_RW,
          mountPoint: "/",
          mounted: true,
        }),
      ],
      warnings: [],
      rawAccess: true,
      elevated: false,
    },
    {
      id: "physical:sdb",
      name: "USB Disk (/dev/sdb)",
      kind: "removable",
      transport: "usb",
      size: 32_000_000_000,
      scheme: "mbr",
      tableName: "MBR",
      volumes: [
        volume({
          index: 1,
          scheme: "mbr",
          name: "USB DRIVE",
          typeLabel: "exFAT",
          offset: 1_048_576,
          size: 31_999_000_000,
          fs: fs("exfat", { label: "USB DRIVE", version: "exFAT" }),
          readSupported: true,
          writeSupported: true,
          accessNote: EXT4_RW,
          mountPoint: "/media/mock/USB DRIVE",
          mounted: true,
        }),
      ],
      warnings: [],
      rawAccess: false,
      elevated: false,
    },
  ];
}

function linuxElevatedDevices(): VolumeDevice[] {
  return [
    ...linuxBaseDevices(),
    {
      id: "physical:sdc",
      name: "Mac USB Stick (/dev/sdc)",
      kind: "removable",
      transport: "usb",
      size: 64_000_000_000,
      scheme: "gpt",
      tableName: "GPT",
      volumes: [
        volume({
          index: 1,
          name: "EFI System",
          typeLabel: "EFI System",
          offset: 1_048_576,
          size: 536_870_912,
          fs: fs("fat32", { label: "EFI", version: "FAT32" }),
          readSupported: true,
          writeSupported: true,
          accessNote: "Opened read-write by Linux.",
          bootable: true,
        }),
        volume({
          index: 2,
          name: "Macintosh HD",
          typeLabel: "Apple APFS",
          offset: 538_968_064,
          size: 32_000_000_000,
          fs: fs("apfs", {
            version: "APFS container (4 KiB blocks)",
            note: "APFS container — volume names are resolved by the read driver.",
          }),
          readSupported: true,
          writeSupported: false,
          accessNote: APFS_RO,
        }),
        volume({
          index: 3,
          name: "Linux Data",
          typeLabel: "Linux filesystem",
          offset: 32_538_968_064,
          size: 31_000_000_000,
          fs: fs("ext4", { label: "LINUXDATA", version: "ext4" }),
          readSupported: true,
          writeSupported: true,
          accessNote: EXT4_RW,
        }),
      ],
      warnings: [],
      rawAccess: true,
      elevated: true,
    },
  ];
}

function baseList(): VolumeDeviceList {
  const platform = hostPlatform();
  const devices = customDevices
    ? structuredClone(customDevices)
    : platform === "windows"
      ? windowsBaseDevices()
      : linuxBaseDevices();
  return {
    devices,
    warnings: [],
    elevated: false,
    canScanElevated: true,
    elevatedHint:
      platform === "windows"
        ? "Scan hidden partitions (read-only, asks for Administrator permission) to see every partition, including Mac and Linux drives Windows cannot mount."
        : "Run the read-only administrator scan (pkexec) to read hidden partitions and Mac/Linux filesystems the desktop has not mounted.",
    hostPlatform: platform,
  };
}

function elevatedList(): VolumeDeviceList {
  const platform = hostPlatform();
  return {
    devices: customDevices
      ? structuredClone(customDevices)
      : platform === "windows"
        ? windowsElevatedDevices()
        : linuxElevatedDevices(),
    warnings: [],
    elevated: true,
    canScanElevated: true,
    elevatedHint:
      platform === "windows"
        ? "Scanned read-only with Administrator permission."
        : "Scanned read-only with administrator permission.",
    hostPlatform: platform,
  };
}

export function mockListVolumeDevices(): VolumeDeviceList {
  return baseList();
}

export function mockScanVolumeDevicesElevated(): VolumeDeviceList {
  elevatedScanCount += 1;
  return elevatedList();
}

function fileNameOf(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function mockScanVolumeImage(rawPath: string): VolumeImageScan {
  const path = rawPath.trim().replace(/^"|"$/g, "").trim();
  if (!path) {
    throw envelope("INVALID_INPUT", "Enter a disk image path (.img, .iso, .bin).");
  }
  const fileName = fileNameOf(path);
  const extension = fileName.includes(".") ? fileName.split(".").pop()?.toLowerCase() : "";
  if (!extension || !["img", "iso", "bin", "raw", "dd"].includes(extension)) {
    throw envelope("NOT_FOUND", "The disk image could not be opened.");
  }
  imageScanLog.push(path);
  const platform = hostPlatform();
  if (extension === "iso") {
    return {
      path,
      fileName,
      size: 1_073_741_824,
      scheme: "whole",
      tableName: "Whole device",
      sectorSize: 2048,
      volumes: [
        volume({
          index: 0,
          scheme: "whole",
          name: "KESTREL_ISO",
          typeLabel: "Whole-disk filesystem",
          offset: 0,
          size: 1_073_741_824,
          fs: fs("iso9660", { label: "KESTREL_ISO", version: "ISO 9660" }),
          readSupported: true,
          writeSupported: false,
          accessNote: ISO_RO,
        }),
      ],
      warnings: [],
    };
  }
  const rwNote = platform === "windows" ? FAT_RW : "Opened read-write by Linux.";
  return {
    path,
    fileName,
    size: 53_687_091_200,
    scheme: "gpt",
    tableName: "GPT",
    sectorSize: 512,
    volumes: [
      volume({
        index: 1,
        name: "EFI System",
        typeLabel: "EFI System",
        offset: 1_048_576,
        size: 536_870_912,
        fs: fs("fat32", { label: "EFI", version: "FAT32" }),
        readSupported: true,
        writeSupported: true,
        accessNote: rwNote,
        bootable: true,
      }),
      volume({
        index: 2,
        name: "Macintosh HD",
        typeLabel: "Apple APFS",
        offset: 538_968_064,
        size: 21_000_000_000,
        fs: fs("apfs", {
          version: "APFS container (4 KiB blocks)",
          note: "APFS container — volume names are resolved by the read driver.",
        }),
        readSupported: true,
        writeSupported: false,
        accessNote: APFS_RO,
      }),
      volume({
        index: 3,
        name: "Mac Data",
        typeLabel: "Apple APFS",
        offset: 21_538_968_064,
        size: 32_000_000_000,
        fs: fs("apfs", { version: "APFS container (4 KiB blocks)" }),
        readSupported: true,
        writeSupported: false,
        accessNote: APFS_RO,
      }),
    ],
    warnings: [],
  };
}
