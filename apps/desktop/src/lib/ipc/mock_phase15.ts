// Phase 15 mock backend: volume discovery (unprivileged listing, simulated
// administrator scan, disk-image inspection), the in-app universal volume
// browser provider (read-only + explicit FAT/exFAT write consent), helper
// status and encrypted-unlock flows, staged entries, previews and volume
// copy-in/copy-out/create/rename/delete operations.

import {
  decodeVolumeEntryId,
  encodeVolumeEntryId,
  formatVolumeLocationFromParts,
  formatVolumeLocationPath,
  parseVolumeLocationPath,
  parseVolumeUri,
} from "@/lib/volumePath";
import {
  mockCreatePath,
  mockGetNodeContent,
  mockKeepBothPath,
  mockPathChildren,
  mockPathExists,
  mockPathInfo,
  mockPathSize,
  mockSetNodeContent,
  mockTrashPath,
} from "./mock_fs";
import type {
  ConflictAction,
  ConflictInfo,
  ConflictResolution,
  DirEntryBatchEvent,
  Entry,
  FsCapabilities,
  FsDetection,
  FsKind,
  HelperCapabilities,
  HelperResponse,
  HelperVolumeSelector,
  JobItem,
  OpenedVolume,
  OpenVolumeResponse,
  OperationJob,
  OperationRequest,
  PartitionScheme,
  PreviewDocument,
  ScannedVolume,
  StagedVolumeEntry,
  StreamSummary,
  TabLocation,
  VolumeChoice,
  VolumeDevice,
  VolumeDeviceList,
  VolumeHelperStatus,
  VolumeImageScan,
  VolumeInfo,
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

// ---------------------------------------------------------------------------
// Stable ids + registries
// ---------------------------------------------------------------------------

function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(input);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

function stableIdFor(scope: string, index: number, volume: ScannedVolume): string {
  const identity = `${scope}|${index}|${volume.fs.kind}|${volume.fs.uuid ?? ""}|${volume.fs.label ?? ""}|${volume.offset}|${volume.size}|${volume.name}`;
  return `vol-${fnv1a64(identity)}`;
}

interface RegisteredVolume {
  stableId: string;
  deviceId: string;
  partitionIndex: number;
  name: string;
  label?: string | null;
  uuid?: string | null;
  fs: FsDetection;
  size: number;
  offset: number;
  mounted: boolean;
  mountPoint?: string | null;
  dirty: boolean;
  osReadOnly: boolean;
  parentStableId?: string;
  childIndex?: number;
  childOf?: string;
  encrypted?: "filevault" | null;
}

interface VolumeNode {
  name: string;
  kind: "file" | "folder";
  content?: string;
  modifiedMs: number;
  createdMs: number;
  hidden?: boolean;
  children?: Map<string, VolumeNode>;
}

interface VolumeSessionState {
  stableId: string;
  writable: boolean;
  opened: OpenedVolume;
  registration: RegisteredVolume;
}

let elevatedScanCount = 0;
let imageScanLog: string[] = [];
let customDevices: VolumeDevice[] | null = null;
const volumeRegistry = new Map<string, RegisteredVolume>();
const volumeTrees = new Map<string, VolumeNode>();
const volumeSessions = new Map<string, VolumeSessionState>();
const rememberedConsent = new Set<string>();
const encryptedOverrides = new Map<string, "filevault">();
let helperAvailable = true;
let helperCapabilities: HelperCapabilities = defaultHelperCapabilities();
let volumeJobCounter = 1;
let volumeJobs: OperationJob[] = [];
const volumeConflictResolvers = new Map<string, (resolution: ConflictResolution) => void>();
const volumeCancelled = new Set<string>();

function defaultHelperCapabilities(): HelperCapabilities {
  return {
    apfs: true,
    hfsplus: true,
    filevault: true,
    bitlocker: false,
    luks: false,
    ext4Write: false,
    hfsplusWrite: false,
    notes: [
      "APFS/HFS+ reading uses permissive pure-Rust engines (mock fixture).",
      "APFS software FileVault unlock has not been validated against a macOS-created FileVault volume yet (manual QA pending).",
      "BitLocker/LUKS unlock and ext4/HFS+ write helpers are not installed in this environment (typed helper-unavailable errors).",
    ],
  };
}

export function resetMockPhase15State(): void {
  elevatedScanCount = 0;
  imageScanLog = [];
  customDevices = null;
  volumeRegistry.clear();
  volumeTrees.clear();
  volumeSessions.clear();
  rememberedConsent.clear();
  encryptedOverrides.clear();
  helperAvailable = true;
  helperCapabilities = defaultHelperCapabilities();
  volumeJobs = [];
  volumeConflictResolvers.clear();
  volumeCancelled.clear();
}

export function mockSetVolumeDevices(devices: VolumeDevice[] | null): void {
  customDevices = devices ? structuredClone(devices) : null;
}

/** Test hook: overrides helper capabilities (e.g. enables BitLocker/LUKS unlock). */
export function mockSetVolumeHelperCapabilities(patch: Partial<HelperCapabilities> | null): void {
  helperCapabilities = patch
    ? { ...defaultHelperCapabilities(), ...patch }
    : defaultHelperCapabilities();
}

export function mockSetVolumeHelperAvailable(available: boolean): void {
  helperAvailable = available;
}

/** Test hook: marks a volume as FileVault-encrypted (requires the mock password). */
export function mockMarkVolumeEncrypted(
  stableId: string,
  kind: "filevault" | null = "filevault",
): void {
  if (kind) encryptedOverrides.set(stableId, kind);
  else encryptedOverrides.delete(stableId);
}

export function mockGetElevatedVolumeScanCount(): number {
  return elevatedScanCount;
}

export function mockGetVolumeImageScanLog(): string[] {
  return [...imageScanLog];
}

// ---------------------------------------------------------------------------
// Discovery fixtures (same device inventory as Phase 15.1)
// ---------------------------------------------------------------------------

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

function normalizeDevices(list: VolumeDeviceList, scopePrefix = "dev"): VolumeDeviceList {
  const devices = list.devices.map((device) => {
    const volumes = device.volumes.map((volume) => {
      const stableId =
        volume.stableId ?? stableIdFor(`${scopePrefix}:${device.id}`, volume.index, volume);
      const normalized = { ...volume, stableId };
      registerVolume(device.id, stableId, normalized, null);
      return normalized;
    });
    return { ...device, volumes };
  });
  return { ...list, devices };
}

function registerVolume(
  deviceId: string,
  stableId: string,
  volume: ScannedVolume,
  parent: { stableId: string; index: number; encrypted?: "filevault" | null } | null,
): RegisteredVolume {
  const existing = volumeRegistry.get(stableId);
  const encrypted =
    encryptedOverrides.get(stableId) ?? parent?.encrypted ?? existing?.encrypted ?? null;
  const registration: RegisteredVolume = {
    stableId,
    deviceId: parent ? `apfs:${parent.stableId}` : deviceId,
    partitionIndex: parent ? parent.index : volume.index,
    name: volume.name,
    label: volume.fs.label ?? volume.name,
    uuid: volume.fs.uuid ?? null,
    fs: volume.fs,
    size: volume.size,
    offset: volume.offset,
    mounted: volume.mounted,
    mountPoint: volume.mountPoint ?? null,
    dirty: volume.fs.dirty === true,
    osReadOnly: volume.osReadOnly,
    parentStableId: parent?.stableId,
    childIndex: parent ? volume.index : undefined,
    childOf: parent?.stableId,
    encrypted,
  };
  volumeRegistry.set(stableId, registration);
  if (!volumeTrees.has(stableId)) {
    volumeTrees.set(stableId, createVolumeTree(volume.fs.label ?? volume.name));
  }
  return registration;
}

export function mockListVolumeDevices(): VolumeDeviceList {
  return normalizeDevices(baseList(), "base");
}

export function mockScanVolumeDevicesElevated(): VolumeDeviceList {
  elevatedScanCount += 1;
  return normalizeDevices(elevatedList(), "elevated");
}

function fileNameOf(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function imageStableId(path: string, index: number, volume: ScannedVolume): string {
  return `vol-${fnv1a64(`image|${path}|${index}|${volume.fs.kind}|${volume.offset}|${volume.size}|${volume.name}`)}`;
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
  let scan: VolumeImageScan;
  if (extension === "iso") {
    scan = {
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
  } else {
    const rwNote = platform === "windows" ? FAT_RW : "Opened read-write by Linux.";
    scan = {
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
  scan.volumes = scan.volumes.map((item) => {
    const stableId = imageStableId(path, item.index, item);
    const normalized = { ...item, stableId };
    registerVolume(`image:${path}`, stableId, normalized, null);
    return normalized;
  });
  return scan;
}

// ---------------------------------------------------------------------------
// Volume trees and sessions
// ---------------------------------------------------------------------------

const MOCK_BASE_TIME = 1_735_689_600_000;

function fileNode(name: string, content: string, modifiedMs: number): VolumeNode {
  return {
    name,
    kind: "file",
    content,
    modifiedMs,
    createdMs: modifiedMs - 86_400_000,
  };
}

function makeFolderNode(name: string, children: VolumeNode[], modifiedMs: number): VolumeNode {
  const map = new Map<string, VolumeNode>();
  for (const child of children) map.set(child.name.toLowerCase(), child);
  return {
    name,
    kind: "folder",
    modifiedMs,
    createdMs: modifiedMs - 2 * 86_400_000,
    children: map,
  };
}

function createVolumeTree(label: string): VolumeNode {
  return makeFolderNode(
    "",
    [
      makeFolderNode(
        "docs",
        [
          fileNode(
            "readme.txt",
            `Kestrel universal volume browser\nVolume: ${label}\nThis is a mock file inside the volume.\n`,
            MOCK_BASE_TIME - 30_000,
          ),
          makeFolderNode(
            "sub",
            [fileNode("deep.txt", "line1\nline2\n", MOCK_BASE_TIME - 50_000)],
            MOCK_BASE_TIME - 50_000,
          ),
        ],
        MOCK_BASE_TIME - 30_000,
      ),
      makeFolderNode(
        "Photos",
        [fileNode("notes.txt", "Photo notes for the mock volume.\n", MOCK_BASE_TIME - 70_000)],
        MOCK_BASE_TIME - 70_000,
      ),
      fileNode("hello.txt", `Hello from ${label}!\n`, MOCK_BASE_TIME - 20_000),
      fileNode(
        "notes.md",
        `# ${label}\n\nMock volume notes for Kestrel testing.\n`,
        MOCK_BASE_TIME - 10_000,
      ),
    ],
    MOCK_BASE_TIME,
  );
}

function nodeSize(node: VolumeNode): number {
  if (node.kind === "folder") return 0;
  return new TextEncoder().encode(node.content ?? "").length;
}

function splitInner(inner: string): string[] {
  return inner.split("/").filter(Boolean);
}

function findNode(
  root: VolumeNode,
  inner: string,
): { node: VolumeNode; parent: VolumeNode; name: string } | null {
  const segments = splitInner(inner);
  if (segments.length === 0) return { node: root, parent: root, name: "" };
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    if (current.kind !== "folder" || !current.children) return null;
    const segment = segments[index];
    if (!segment) return null;
    const key = current.children.has(segment.toLowerCase()) ? segment.toLowerCase() : segment;
    const next = current.children.get(key);
    if (!next) return null;
    if (index === segments.length - 1) {
      return { node: next, parent: current, name: next.name };
    }
    current = next;
  }
  return null;
}

function uniqueChildName(parent: VolumeNode, desired: string, isFolder: boolean): string {
  const taken = (candidate: string) => Boolean(parent.children?.has(candidate.toLowerCase()));
  if (!taken(desired)) return desired;
  let stem = desired;
  let ext = "";
  if (!isFolder) {
    const dot = desired.lastIndexOf(".");
    if (dot > 0) {
      stem = desired.slice(0, dot);
      ext = desired.slice(dot);
    }
  }
  for (let counter = 1; counter < 100_000; counter += 1) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!taken(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

function cloneNodeWithName(node: VolumeNode, name: string): VolumeNode {
  const cloned: VolumeNode = {
    ...node,
    name,
    children: node.children
      ? new Map(
          [...node.children.entries()].map(([key, child]) => [
            key,
            cloneNodeWithName(child, child.name),
          ]),
        )
      : undefined,
  };
  return cloned;
}

function localMockNode(sourcePath: string): VolumeNode | null {
  const info = mockPathInfo(sourcePath);
  if (!info) return null;
  if (info.kind === "folder") {
    const children = mockPathChildren(sourcePath).map((child) => {
      const childNode = localMockNode(child.path);
      return childNode ? cloneNodeWithName(childNode, child.name) : null;
    });
    return makeFolderNode(
      info.name,
      children.filter((child): child is VolumeNode => child !== null),
      info.modifiedMs ?? MOCK_BASE_TIME,
    );
  }
  const content = mockGetNodeContent(sourcePath) ?? "";
  const node = fileNode(info.name, content, info.modifiedMs ?? MOCK_BASE_TIME);
  if ((info.size ?? 0) !== nodeSize(node)) {
    return { ...node, content: content.padEnd(info.size ?? 0, " ") };
  }
  return node;
}

// ---------------------------------------------------------------------------
// Open / info / write consent / helpers / unlock / eject
// ---------------------------------------------------------------------------

function isFatFamily(kind: FsKind): boolean {
  return kind === "fat12" || kind === "fat16" || kind === "fat32" || kind === "exfat";
}

function isHelperReadKind(kind: FsKind): boolean {
  return kind === "apfs" || kind === "hfsplus";
}

function isEncryptedKind(kind: FsKind): boolean {
  return kind === "bitlocker" || kind === "luks";
}

function readOnlyCapsFor(registration: RegisteredVolume): FsCapabilities {
  const caseInsensitive = !["ext2", "ext3", "ext4"].includes(registration.fs.kind);
  return {
    read: true,
    write: false,
    create: false,
    rename: false,
    delete: false,
    caseInsensitive,
    maxNameUtf16: 255,
    maxFileSize: ["fat12", "fat16", "fat32"].includes(registration.fs.kind) ? 4_294_967_295 : null,
    helperRequired: isHelperReadKind(registration.fs.kind),
  };
}

function writableCapsFor(registration: RegisteredVolume): FsCapabilities {
  return {
    ...readOnlyCapsFor(registration),
    write: true,
    create: true,
    rename: true,
    delete: true,
  };
}

function writeAvailableFor(registration: RegisteredVolume): boolean {
  if (registration.mounted || registration.dirty || registration.osReadOnly) return false;
  if (isFatFamily(registration.fs.kind)) return true;
  if (
    registration.fs.kind === "ext4" ||
    registration.fs.kind === "ext3" ||
    registration.fs.kind === "ext2"
  ) {
    return helperCapabilities.ext4Write;
  }
  if (registration.fs.kind === "hfsplus") return helperCapabilities.hfsplusWrite;
  return false;
}

function readOnlyReasonFor(registration: RegisteredVolume, writeAvailable: boolean): string {
  if (registration.dirty) return "The volume is marked dirty — opened read-only.";
  if (registration.mounted) {
    return "The volume is mounted by the OS; use its normal drive path to edit it.";
  }
  if (registration.osReadOnly) return "The partition is marked read-only by the OS.";
  switch (registration.fs.kind) {
    case "ntfs":
      return "NTFS is read-only in the in-app volume driver.";
    case "ext2":
    case "ext3":
    case "ext4":
      return "ext2/3/4 is read-only here; the optional ext write helper is not installed.";
    case "hfsplus":
    case "hfs":
      return "HFS+/HFSX is read-only in Kestrel on this platform.";
    case "apfs":
      return "APFS is read-only outside macOS (never writable on Windows/Linux).";
    case "iso9660":
    case "udf":
      return "Optical/image filesystems are read-only.";
    default:
      if (isFatFamily(registration.fs.kind) && writeAvailable) {
        return "Opened read-only. Enable editing for this session to make changes.";
      }
      return "This volume is read-only in Kestrel.";
  }
}

function buildOpenedVolume(
  registration: RegisteredVolume,
  stableId: string,
  writable: boolean,
): OpenedVolume {
  const writeAvailable = writeAvailableFor(registration);
  const caps =
    writable && writeAvailable ? writableCapsFor(registration) : readOnlyCapsFor(registration);
  const reason = writable ? null : readOnlyReasonFor(registration, writeAvailable);
  const locationPath = formatVolumeLocationPath(stableId, registration.partitionIndex, "");
  const display = registration.name || registration.label || "Volume";
  const info: VolumeInfo = {
    kind: registration.fs.kind,
    label: registration.label ?? registration.name,
    uuid: registration.uuid,
    capacity: registration.size,
    freeBytes: isFatFamily(registration.fs.kind) ? Math.floor(registration.size / 2) : null,
    dirty: registration.dirty,
    journaled: false,
    blockSize: registration.fs.kind === "iso9660" ? 2048 : 512,
    readOnlyReason: reason,
  };
  return {
    location: {
      provider: "volume",
      path: locationPath,
      display,
    },
    info,
    capabilities: caps,
    writeEnabled: writable,
    writeAvailable,
    dirty: registration.dirty,
    note: reason ?? "Writable session is enabled for this volume.",
  };
}

function ensureRegisteredVolume(stableId: string): RegisteredVolume {
  const existing = volumeRegistry.get(stableId);
  if (existing) return existing;
  // Try registering from current discovery lists (custom devices may omit ids).
  mockListVolumeDevices();
  const fromBase = volumeRegistry.get(stableId);
  if (fromBase) return fromBase;
  throw envelope(
    "NOT_FOUND",
    "This volume is no longer available. Refresh Volumes on this PC and try again.",
  );
}

function ensureSession(stableId: string): VolumeSessionState {
  const existing = volumeSessions.get(stableId);
  if (existing) {
    const registration = ensureRegisteredVolume(stableId);
    existing.registration = registration;
    return existing;
  }
  const registration = ensureRegisteredVolume(stableId);
  const opened = openRegisteredVolume(registration, stableId, undefined, null);
  const writable = opened.writeEnabled;
  const session: VolumeSessionState = {
    stableId,
    writable,
    opened,
    registration,
  };
  volumeSessions.set(stableId, session);
  return session;
}

function helperMissingError(kind: FsKind): ReturnType<typeof envelope> {
  if (kind === "bitlocker" || kind === "luks") {
    const label = kind === "bitlocker" ? "BitLocker" : "LUKS";
    return envelope(
      "PROVIDER_UNSUPPORTED",
      `The optional ${label} read-only unlock helper is not installed in this build. The volume is detected but cannot be opened.`,
      `helper:${kind}`,
    );
  }
  const label = kind === "apfs" ? "APFS" : "HFS+";
  return envelope(
    "PROVIDER_UNSUPPORTED",
    `The optional ${label} read helper is not installed or could not be started. The volume is detected but cannot be browsed.`,
    `helper:${label.toLowerCase()} read`,
  );
}

function lockedError(format: "bitlocker" | "luks" | "filevault"): ReturnType<typeof envelope> {
  if (format === "filevault") {
    return envelope(
      "PROVIDER_UNSUPPORTED",
      "This APFS volume is software-encrypted (FileVault). Enter the password or recovery key to unlock it read-only.",
      "locked:filevault",
    );
  }
  const label = format === "bitlocker" ? "BitLocker" : "LUKS";
  return envelope(
    "PROVIDER_UNSUPPORTED",
    `This ${label} volume is locked. Enter the password or recovery key to unlock it read-only.`,
    `locked:${format}`,
  );
}

function wrongPasswordError(): ReturnType<typeof envelope> {
  return envelope(
    "PROVIDER_UNSUPPORTED",
    "The password or recovery key is not correct.",
    "wrong-password",
  );
}

const MOCK_PASSWORD = "kestrel";

function openRegisteredVolume(
  registration: RegisteredVolume,
  stableId: string,
  password: string | undefined,
  selector: HelperVolumeSelector | null,
): OpenedVolume {
  const kind = registration.fs.kind;
  if (isEncryptedKind(kind)) {
    const available = kind === "bitlocker" ? helperCapabilities.bitlocker : helperCapabilities.luks;
    if (!available || !helperAvailable) {
      throw helperMissingError(kind);
    }
    if (!password) throw lockedError(kind as "bitlocker" | "luks");
    if (password !== MOCK_PASSWORD) throw wrongPasswordError();
    // Unlocked read-only volume through the same provider.
    const tree = volumeTrees.get(stableId);
    if (!tree) volumeTrees.set(stableId, createVolumeTree(registration.name));
    const opened = buildOpenedVolume(registration, stableId, false);
    opened.note = `Unlocked read-only (${kind === "bitlocker" ? "BitLocker" : "LUKS"}).`;
    opened.info.readOnlyReason = opened.note;
    return opened;
  }
  if (isHelperReadKind(kind)) {
    if (
      !helperAvailable ||
      (kind === "apfs" && !helperCapabilities.apfs) ||
      (kind === "hfsplus" && !helperCapabilities.hfsplus)
    ) {
      throw helperMissingError(kind);
    }
    if (kind === "apfs" && registration.encrypted === "filevault") {
      if (!helperCapabilities.filevault) throw helperMissingError(kind);
      if (!password) throw lockedError("filevault");
      if (password !== MOCK_PASSWORD) throw wrongPasswordError();
    }
    if (kind === "apfs" && !selector && !registration.childOf) {
      // A container exposes its child volumes via Choose.
      const children: VolumeChoice[] = [1, 2].map((index) => {
        const childName = index === 1 ? registration.name : `${registration.name} — Data`;
        const childStableId = `vol-${fnv1a64(`${stableId}|child|apfs|${index}|${childName}`)}`;
        const childVolume: ScannedVolume = {
          index: registration.partitionIndex,
          scheme: "gpt",
          name: childName,
          typeLabel: "Apple APFS",
          offset: registration.offset,
          size: registration.size,
          bootable: false,
          fs: {
            ...registration.fs,
            label: childName,
            uuid: registration.uuid ? `${registration.uuid}-${index}` : undefined,
            note: registration.encrypted === "filevault" ? "FileVault encrypted" : undefined,
          },
          readSupported: true,
          writeSupported: false,
          accessNote: APFS_RO,
          mounted: false,
          osReadOnly: false,
          stableId: childStableId,
        };
        const registeredChild = registerVolume(`apfs:${stableId}`, childStableId, childVolume, {
          stableId,
          index: registration.partitionIndex,
          encrypted: registration.encrypted ?? null,
        });
        registeredChild.parentStableId = stableId;
        registeredChild.childIndex = index;
        return {
          stableId: childStableId,
          name: childName,
          uuid: registeredChild.uuid ?? null,
          index,
          encrypted: registration.encrypted === "filevault",
          note:
            registration.encrypted === "filevault"
              ? "Software-encrypted APFS volume (FileVault); password required."
              : null,
        };
      });
      throw {
        __choose: true,
        containerLabel: registration.name,
        containerUuid: registration.uuid,
        volumes: children,
      };
    }
  }
  if (["btrfs", "xfs", "refs", "swap", "lvm2", "unknown", "hfs"].includes(kind)) {
    throw envelope(
      "PROVIDER_UNSUPPORTED",
      kind === "hfs"
        ? "Classic HFS (non-plus) volumes are detected but not readable in Kestrel; only HFS+/HFSX are supported by the read helper."
        : `${kind.toUpperCase()} is detected on this volume, but no safe in-app reader is available on this host.`,
    );
  }
  const writeAvailable = writeAvailableFor(registration);
  const writable = writeAvailable && rememberedConsent.has(stableId);
  return buildOpenedVolume(registration, stableId, writable);
}

export function mockOpenVolume(
  stableId: string,
  password?: string | null,
  selector?: HelperVolumeSelector | null,
): OpenVolumeResponse {
  const registration = ensureRegisteredVolume(stableId);
  try {
    const opened = openRegisteredVolume(
      registration,
      stableId,
      password ?? undefined,
      selector ?? null,
    );
    if (opened.location.path.endsWith("/") && registration.childOf) {
      // Child APFS volumes share the container's partition index/location.
    }
    const session: VolumeSessionState = {
      stableId,
      writable: opened.writeEnabled,
      opened,
      registration,
    };
    volumeSessions.set(stableId, session);
    return { kind: "opened", volume: opened };
  } catch (error) {
    if (isVolumeChooseSignal(error)) {
      return {
        kind: "choose",
        containerLabel: error.containerLabel,
        containerUuid: error.containerUuid ?? null,
        volumes: error.volumes,
      };
    }
    throw error;
  }
}

function isVolumeChooseSignal(
  value: unknown,
): value is { containerLabel: string; containerUuid?: string | null; volumes: VolumeChoice[] } {
  if (!value || typeof value !== "object" || !("__choose" in value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.__choose === true &&
    typeof record.containerLabel === "string" &&
    Array.isArray(record.volumes)
  );
}

export function mockEnableVolumeWrite(location: TabLocation, remember: boolean): OpenedVolume {
  const parts = parseVolumeLocationPath(location.path);
  if (!parts) throw envelope("INVALID_INPUT", "The location is not a volume location.");
  const session = ensureSession(parts.deviceId);
  const registration = session.registration;
  if (registration.dirty) {
    throw envelope(
      "INVALID_INPUT",
      "Dirty/unclean volumes are always opened read-only. Repair the filesystem first.",
    );
  }
  if (registration.mounted) {
    throw envelope(
      "INVALID_INPUT",
      "This volume is mounted by the OS. Use its normal drive path to edit it.",
    );
  }
  if (!writeAvailableFor(registration) || !isFatFamily(registration.fs.kind)) {
    throw envelope(
      "INVALID_INPUT",
      isHelperReadKind(registration.fs.kind)
        ? "This volume is read-only in Kestrel on this host; no safe write driver is available."
        : "Writing is not safely supported for this filesystem.",
    );
  }
  const opened = buildOpenedVolume(registration, parts.deviceId, true);
  session.writable = true;
  session.opened = opened;
  if (remember) rememberedConsent.add(parts.deviceId);
  return opened;
}

export function mockVolumeLocationInfo(location: TabLocation): OpenedVolume {
  const parts = parseVolumeLocationPath(location.path);
  if (!parts) throw envelope("INVALID_INPUT", "The location is not a volume location.");
  const session = ensureSession(parts.deviceId);
  return session.opened;
}

export function mockResolveVolumeUri(input: string): TabLocation | null {
  const parts = parseVolumeUri(input);
  if (!parts) return null;
  const session = ensureSession(parts.deviceId);
  return {
    provider: "volume",
    path: formatVolumeLocationFromParts(parts),
    display: displayForSessionLocation(session, parts.inner),
  };
}

export function mockVolumeParentLocation(location: TabLocation): TabLocation | null {
  const parts = parseVolumeLocationPath(location.path);
  if (!parts?.inner) return null;
  const segments = parts.inner.split("/");
  segments.pop();
  const parentInner = segments.join("/");
  const session = volumeSessions.get(parts.deviceId);
  const rootLabel = session?.opened.location.display ?? parts.deviceId;
  const path = formatVolumeLocationPath(parts.deviceId, parts.partition, parentInner);
  return {
    provider: "volume",
    path,
    display: parentInner ? `${rootLabel}/${parentInner}` : rootLabel,
  };
}

export function mockGetVolumeHelperStatus(): VolumeHelperStatus {
  return {
    available: helperAvailable,
    capabilities: helperAvailable ? { ...helperCapabilities } : null,
  };
}

export function mockUnlockVolume(stableId: string, password: string): HelperResponse {
  const registration = ensureRegisteredVolume(stableId);
  const kind = registration.fs.kind;
  if (!isEncryptedKind(kind)) {
    throw envelope("INVALID_INPUT", "This volume is not a BitLocker or LUKS volume.");
  }
  const available = kind === "bitlocker" ? helperCapabilities.bitlocker : helperCapabilities.luks;
  if (!available || !helperAvailable) throw helperMissingError(kind);
  if (password !== MOCK_PASSWORD) throw wrongPasswordError();
  return { status: "unlocked", kind };
}

export function mockSafelyEjectVolume(stableId: string): null {
  const active = volumeJobs.some(
    (job) =>
      !["completed", "completedWithErrors", "cancelled", "failed"].includes(job.status) &&
      (job.sources.some((source) => source.includes(stableId)) ||
        Boolean(job.destination?.includes(stableId)) ||
        job.items.some(
          (item) => item.source.includes(stableId) || Boolean(item.destination?.includes(stableId)),
        )),
  );
  if (active) {
    throw envelope(
      "FILE_IN_USE",
      "An operation is still using this volume. Wait for it to finish or cancel it before ejecting.",
    );
  }
  volumeSessions.delete(stableId);
  return null;
}

export function mockVolumeRuntimeState(): {
  remembered: string[];
  sessions: string[];
} {
  return {
    remembered: [...rememberedConsent],
    sessions: [...volumeSessions.keys()],
  };
}

// ---------------------------------------------------------------------------
// Listing + staging + preview
// ---------------------------------------------------------------------------

function displayForSessionLocation(session: VolumeSessionState, inner: string): string {
  const root = session.opened.location.display;
  return inner ? `${root}/${inner}` : root;
}

export async function mockStreamVolumeEntries(options: {
  location: TabLocation;
  requestId: string;
  batchSize: number;
  onBatch: (event: DirEntryBatchEvent) => void;
}): Promise<StreamSummary> {
  const started = performance.now();
  const tabLocation = options.location;
  const parts = parseVolumeLocationPath(tabLocation.path);
  if (!parts) throw envelope("INVALID_INPUT", "The location is not a volume location.");
  const session = ensureSession(parts.deviceId);
  const root = volumeTrees.get(parts.deviceId) ?? createVolumeTree(session.registration.name);
  const target = findNode(root, parts.inner);
  if (!target) {
    throw envelope("NOT_FOUND", "The folder could not be found.");
  }
  if (target.node.kind !== "folder" || !target.node.children) {
    throw envelope("NOT_A_DIRECTORY", "The location is not a folder.");
  }
  const parentPath = formatVolumeLocationPath(parts.deviceId, parts.partition, parts.inner);
  const entries: Entry[] = [...target.node.children.values()]
    .map((node) => {
      const fullPath = formatVolumeLocationPath(
        parts.deviceId,
        parts.partition,
        parts.inner ? `${parts.inner}/${node.name}` : node.name,
      );
      const ext =
        node.kind === "file" && node.name.lastIndexOf(".") > 0
          ? node.name.slice(node.name.lastIndexOf(".") + 1).toLowerCase()
          : undefined;
      return {
        id: encodeVolumeEntryId(fullPath),
        location: {
          provider: "volume",
          path: parentPath,
          display: displayForSessionLocation(session, parts.inner),
        },
        name: node.name,
        kind: node.kind,
        size: node.kind === "file" ? nodeSize(node) : undefined,
        modifiedMs: node.modifiedMs,
        createdMs: node.createdMs,
        hidden: node.hidden === true,
        readOnly: !session.writable,
        isSystem: false,
        isSymlink: false,
        extension: ext,
        kindLabel: node.kind === "folder" ? "Folder" : "File",
      } satisfies Entry;
    })
    .sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
      return left.name.toLowerCase().localeCompare(right.name.toLowerCase());
    });
  const safeBatch = Math.max(1, Math.min(options.batchSize, 5000));
  let items = 0;
  let batches = 0;
  let firstBatchMs: number | null = null;
  const cancelled = false;
  await new Promise((resolve) => setTimeout(resolve, 4));
  if (entries.length === 0) {
    firstBatchMs = performance.now() - started;
    options.onBatch({ requestId: options.requestId, entries: [], isFinal: true });
    batches = 1;
  } else {
    for (let index = 0; index < entries.length; index += safeBatch) {
      if (firstBatchMs === null) firstBatchMs = performance.now() - started;
      const slice = entries.slice(index, index + safeBatch);
      items += slice.length;
      batches += 1;
      options.onBatch({
        requestId: options.requestId,
        entries: slice,
        isFinal: index + safeBatch >= entries.length,
      });
    }
  }
  return {
    items,
    batches,
    cancelled,
    skippedErrors: 0,
    elapsedMs: performance.now() - started,
    firstBatchMs,
  };
}

function sanitizeStageName(name: string): string {
  const invalid = '<>:"/\\|?*';
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 0x20 || invalid.includes(ch) ? "_" : ch))
    .join("")
    .replace(/[. ]+$/g, "");
  return cleaned || "item";
}

export function mockStageVolumeEntry(entryId: string): StagedVolumeEntry {
  const decoded = decodeVolumeEntryId(entryId);
  if (!decoded) throw envelope("INVALID_INPUT", "The volume entry id is not valid.");
  const session = ensureSession(decoded.parts.deviceId);
  const root =
    volumeTrees.get(decoded.parts.deviceId) ?? createVolumeTree(session.registration.name);
  const target = findNode(root, decoded.inner);
  if (!target) throw envelope("NOT_FOUND", "The item could not be found.");
  const baseName = target.node.name || "volume-item";
  const tempRoot =
    hostPlatform() === "windows"
      ? `C:\\Users\\mock\\AppData\\Local\\Temp\\kestrel-volume-staging\\${fnv1a64(entryId).slice(0, 12)}`
      : `/tmp/kestrel-volume-staging/${fnv1a64(entryId).slice(0, 12)}`;
  const staged = `${tempRoot}${hostPlatform() === "windows" ? "\\" : "/"}${sanitizeStageName(baseName)}`;
  const recursiveSize = (node: VolumeNode): number => {
    if (node.kind === "file") return nodeSize(node);
    let total = 0;
    for (const child of node.children?.values() ?? []) total += recursiveSize(child);
    return total;
  };
  return {
    path: staged,
    name: baseName,
    isFolder: target.node.kind === "folder",
    size: recursiveSize(target.node),
  };
}

export function mockGetVolumePreview(entryId: string): PreviewDocument | null {
  const decoded = decodeVolumeEntryId(entryId);
  if (!decoded) return null;
  const session = ensureSession(decoded.parts.deviceId);
  const root =
    volumeTrees.get(decoded.parts.deviceId) ?? createVolumeTree(session.registration.name);
  const target = findNode(root, decoded.inner);
  if (!target) {
    return {
      status: "notFound",
      kind: "unknown",
      path: entryId,
      name: fileNameOf(decoded.inner) || "volume-item",
      metadata: {},
      message: "The item could not be found.",
      truncated: false,
      cacheHit: false,
    };
  }
  const node = target.node;
  const name = node.name || fileNameOf(decoded.inner) || "volume-item";
  if (node.kind === "folder") {
    return {
      status: "unsupported",
      kind: "folder",
      path: entryId,
      name,
      metadata: {},
      message:
        "Folder previews are not available for volume entries. Open the folder to browse it.",
      truncated: false,
      cacheHit: false,
    };
  }
  const text = node.content ?? "";
  return {
    status: "ready",
    kind: "text",
    path: entryId,
    name,
    mime: "text/plain",
    size: nodeSize(node),
    modifiedMs: node.modifiedMs,
    metadata: {},
    truncated: false,
    cacheHit: false,
    content: {
      type: "text",
      text,
      encoding: "UTF-8",
      language: "text",
      lineCount: text.split("\n").length,
      totalBytes: nodeSize(node),
    },
  };
}

// ---------------------------------------------------------------------------
// Volume operations (copy-out / copy-in / move-in / create / rename / delete)
// ---------------------------------------------------------------------------

function joinLocal(parent: string, name: string): string {
  const sep = hostPlatform() === "windows" ? "\\" : "/";
  return parent.endsWith(sep) ? `${parent}${name}` : `${parent}${sep}${name}`;
}

function sessionForRequest(volumePath: string): {
  session: VolumeSessionState;
  folderInner: string;
  parts: NonNullable<ReturnType<typeof parseVolumeLocationPath>>;
} {
  const parts = parseVolumeLocationPath(volumePath);
  if (!parts) {
    throw envelope("INVALID_INPUT", "The location is not a volume location.");
  }
  const session = ensureSession(parts.deviceId);
  return { session, folderInner: parts.inner, parts };
}

function requireWritableSession(session: VolumeSessionState): void {
  if (!session.writable) {
    throw envelope(
      "INVALID_INPUT",
      "This volume is read-only. Enable editing for this volume first.",
    );
  }
}

function volumeItemFor(
  id: string,
  source: string,
  destination: string | undefined,
  name: string,
  kind: "file" | "folder",
  bytesTotal: number,
): JobItem {
  return {
    id,
    source,
    destination,
    name,
    kind,
    status: "pending",
    bytesTotal,
    bytesDone: 0,
  };
}

function dispatchVolumeJob(job: OperationJob): void {
  const index = volumeJobs.findIndex((item) => item.id === job.id);
  const snapshot = structuredClone(job);
  if (index >= 0) volumeJobs[index] = snapshot;
  else volumeJobs.push(snapshot);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("kestrel-operation-updated", { detail: structuredClone(snapshot) }),
    );
  }
}

function waitVolumeConflict(job: OperationJob, info: ConflictInfo): Promise<ConflictAction> {
  job.status = "waitingConflict";
  job.pendingConflict = info;
  dispatchVolumeJob(job);
  return new Promise((resolve) => {
    volumeConflictResolvers.set(info.id, (resolution) => {
      volumeConflictResolvers.delete(info.id);
      job.pendingConflict = undefined;
      job.status = "running";
      resolve(resolution.action);
    });
  });
}

export function mockResolveVolumeOperationConflict(
  jobId: string,
  resolution: ConflictResolution,
): OperationJob | null {
  const job = volumeJobs.find((item) => item.id === jobId);
  if (!job) return null;
  const resolver = volumeConflictResolvers.get(resolution.conflictId);
  if (resolver) resolver(resolution);
  return structuredClone(volumeJobs.find((item) => item.id === jobId) ?? job);
}

function planVolumeJob(
  request: OperationRequest,
  jobId: string,
): { items: JobItem[]; sources: string[]; destination?: string } {
  const volumePath = request.volume?.trim();
  if (!volumePath) throw envelope("INVALID_INPUT", "A volume location is required.");
  const { session, folderInner, parts } = sessionForRequest(volumePath);
  const root = volumeTrees.get(parts.deviceId) ?? createVolumeTree(session.registration.name);
  const folderNode = findNode(root, folderInner);
  if (folderNode?.node.kind !== "folder") {
    throw envelope("NOT_A_DIRECTORY", "The destination is not a folder.");
  }
  const itemId = (index: number) => `mock-vol-item-${jobId}-${index}`;
  const entryLocation = (inner: string) =>
    encodeVolumeEntryId(formatVolumeLocationPath(parts.deviceId, parts.partition, inner));
  if (request.kind === "copy" && request.sources.length === 0) {
    // Copy-out.
    const destination = request.destination?.trim();
    if (!destination) throw envelope("INVALID_INPUT", "A destination folder is required.");
    if (!request.entries || request.entries.length === 0) {
      throw envelope("INVALID_INPUT", "Select at least one item to copy out of the volume.");
    }
    const items: JobItem[] = [];
    request.entries.forEach((entry, index) => {
      const rel = entry.replace(/^\/+|\/+$/g, "");
      const inner = folderInner ? `${folderInner}/${rel}` : rel;
      const found = findNode(root, inner);
      if (!found) throw envelope("NOT_FOUND", "The file or folder could not be found.");
      if (found.node.kind === "file") {
        items.push(
          volumeItemFor(
            itemId(index),
            entryLocation(inner),
            joinLocal(destination, found.node.name),
            found.node.name,
            "file",
            nodeSize(found.node),
          ),
        );
      } else {
        const size = [...(found.node.children?.values() ?? [])].reduce(
          (total, child) => total + (child.kind === "file" ? nodeSize(child) : 0),
          0,
        );
        items.push(
          volumeItemFor(
            itemId(index),
            entryLocation(inner),
            joinLocal(destination, found.node.name),
            found.node.name,
            "folder",
            size,
          ),
        );
      }
    });
    return {
      items,
      sources: request.entries.map((entry) => `${volumePath}/${entry}`),
      destination,
    };
  }
  if ((request.kind === "copy" || request.kind === "move") && request.sources.length > 0) {
    requireWritableSession(session);
    const items: JobItem[] = [];
    request.sources.forEach((source, index) => {
      const info = mockPathInfo(source);
      if (!info) throw envelope("NOT_FOUND", "The item could not be found.", source);
      items.push(
        volumeItemFor(
          itemId(index),
          source,
          formatVolumeLocationPath(
            parts.deviceId,
            parts.partition,
            folderInner ? `${folderInner}/${info.name}` : info.name,
          ),
          info.name,
          info.kind,
          mockPathSize(source),
        ),
      );
    });
    return { items, sources: [...request.sources], destination: volumePath };
  }
  if (request.kind === "create") {
    requireWritableSession(session);
    const name = request.name?.trim();
    if (!name) throw envelope("INVALID_INPUT", "A name is required.");
    const inner = folderInner ? `${folderInner}/${name}` : name;
    if (findNode(root, inner)) {
      throw envelope("ALREADY_EXISTS", "An item with that name already exists.");
    }
    const isFolder = request.template === "folder";
    return {
      items: [
        volumeItemFor(
          itemId(0),
          entryLocation(inner),
          entryLocation(inner),
          name,
          isFolder ? "folder" : "file",
          0,
        ),
      ],
      sources: [entryLocation(inner)],
      destination: volumePath,
    };
  }
  if (request.kind === "rename") {
    requireWritableSession(session);
    const entry = request.entries?.[0]?.trim();
    const name = request.name?.trim();
    if (!entry || !name)
      throw envelope("INVALID_INPUT", "A source name and new name are required.");
    const oldInner = folderInner ? `${folderInner}/${entry}` : entry;
    const found = findNode(root, oldInner);
    if (!found) throw envelope("NOT_FOUND", "The item could not be found.");
    const parentInner = oldInner.includes("/") ? oldInner.slice(0, oldInner.lastIndexOf("/")) : "";
    const newInner = parentInner ? `${parentInner}/${name}` : name;
    if (findNode(root, newInner)) {
      throw envelope("ALREADY_EXISTS", "An item with that name already exists.");
    }
    return {
      items: [
        volumeItemFor(
          itemId(0),
          entryLocation(oldInner),
          entryLocation(newInner),
          name,
          found.node.kind,
          nodeSize(found.node),
        ),
      ],
      sources: [entryLocation(oldInner)],
      destination: volumePath,
    };
  }
  if (request.kind === "delete") {
    requireWritableSession(session);
    if (!request.entries || request.entries.length === 0) {
      throw envelope("INVALID_INPUT", "Select at least one item to delete.");
    }
    const items: JobItem[] = [];
    request.entries.forEach((entry, index) => {
      const rel = entry.replace(/^\/+|\/+$/g, "");
      const inner = folderInner ? `${folderInner}/${rel}` : rel;
      const found = findNode(root, inner);
      if (!found) throw envelope("NOT_FOUND", "The item could not be found.");
      items.push(
        volumeItemFor(
          itemId(index),
          entryLocation(inner),
          undefined,
          found.node.name,
          found.node.kind,
          found.node.kind === "file" ? nodeSize(found.node) : 0,
        ),
      );
    });
    return { items, sources: request.entries.map((entry) => `${volumePath}/${entry}`) };
  }
  throw envelope("INVALID_INPUT", "This operation is not supported on volumes.");
}

function copyVolumeNodeToLocal(node: VolumeNode, targetPath: string, created: string[]): void {
  if (node.kind === "folder") {
    if (!mockPathExists(targetPath)) {
      mockCreatePath(targetPath, "folder");
      created.push(targetPath);
    }
    for (const child of node.children?.values() ?? []) {
      copyVolumeNodeToLocal(child, joinLocal(targetPath, child.name), created);
    }
    return;
  }
  if (mockPathExists(targetPath)) {
    targetPath = mockKeepBothPath(targetPath, false);
  }
  mockCreatePath(targetPath, "file");
  mockSetNodeContent(targetPath, node.content ?? "");
  created.push(targetPath);
}

export function mockStartVolumeOperation(request: OperationRequest): OperationJob {
  const jobId = `mock-vol-op-${volumeJobCounter++}`;
  const planned = planVolumeJob(request, jobId);
  const runtimes: OperationJob = {
    id: jobId,
    kind: request.kind,
    origin: "user",
    status: "queued",
    sources: planned.sources,
    destination: planned.destination,
    createdAt: Date.now(),
    items: planned.items,
    totalItems: planned.items.length,
    completedItems: 0,
    skippedItems: 0,
    failedItems: 0,
    bytesTotal: planned.items.reduce((total, item) => total + item.bytesTotal, 0),
    bytesDone: 0,
    bytesPerSec: 0,
    createdPaths: [],
    undoable: false,
    canRetryFailed: false,
    cancelRequested: false,
    warnings: [],
    elevated: false,
  };
  volumeJobs.push(structuredClone(runtimes));
  dispatchVolumeJob(runtimes);
  const job = runtimes;
  setTimeout(() => {
    void (async () => {
      if (job.status === "cancelled" || volumeCancelled.has(job.id)) return;
      job.status = "running";
      job.startedAt = Date.now();
      dispatchVolumeJob(job);
      await new Promise((resolve) => setTimeout(resolve, 6));
      const volumePath = request.volume?.trim() ?? "";
      if (!volumePath) return;
      const { session, folderInner, parts } = sessionForRequest(volumePath);
      const root = volumeTrees.get(parts.deviceId) ?? createVolumeTree(session.registration.name);
      const folderNode = findNode(root, folderInner);
      if (folderNode?.node.kind !== "folder") {
        job.status = "failed";
        job.finishedAt = Date.now();
        job.summary = {
          completed: 0,
          skipped: 0,
          failed: 1,
          cancelled: false,
          errors: [
            {
              path: volumePath,
              code: "NOT_A_DIRECTORY",
              message: "The destination is not a folder.",
              retryable: false,
            },
          ],
        };
        dispatchVolumeJob(job);
        return;
      }
      const folder = folderNode.node;
      if (!folder.children) folder.children = new Map();
      const createdPaths: string[] = [];
      for (let index = 0; index < job.items.length; index += 1) {
        if (volumeCancelled.has(job.id)) break;
        const item = job.items[index];
        if (!item) break;
        item.status = "active";
        job.currentPath = item.source;
        dispatchVolumeJob(job);
        await new Promise((resolve) => setTimeout(resolve, 4));
        try {
          if (request.kind === "copy" && request.sources.length === 0) {
            // Copy-out.
            const entry = request.entries?.[index] ?? "";
            const rel = entry.replace(/^\/+|\/+$/g, "");
            const inner = folderInner ? `${folderInner}/${rel}` : rel;
            const found = findNode(root, inner);
            if (!found) throw envelope("NOT_FOUND", "The item could not be found.");
            const destination = request.destination?.trim() ?? "";
            let targetPath = joinLocal(destination, found.node.name);
            if (mockPathExists(targetPath)) {
              const conflict: ConflictInfo = {
                id: `mock-vol-conflict-${volumeJobCounter++}`,
                sourcePath: item.source,
                destinationPath: targetPath,
                sourceKind: found.node.kind,
                destinationKind: mockPathInfo(targetPath)?.kind ?? "file",
                sourceSize: nodeSize(found.node),
                destinationSize: mockPathSize(targetPath),
                canMerge:
                  found.node.kind === "folder" && mockPathInfo(targetPath)?.kind === "folder",
              };
              const action = await waitVolumeConflict(job, conflict);
              if (action === "skip") {
                item.status = "skipped";
                job.skippedItems += 1;
                continue;
              }
              if (action === "keepBoth") {
                targetPath = mockKeepBothPath(targetPath, found.node.kind === "folder");
              } else if (action === "merge") {
                if (found.node.kind === "folder") {
                  for (const child of found.node.children?.values() ?? []) {
                    copyVolumeNodeToLocal(child, joinLocal(targetPath, child.name), createdPaths);
                  }
                }
                item.status = "done";
                job.completedItems += 1;
                item.bytesDone = item.bytesTotal;
                job.bytesDone += item.bytesTotal;
                continue;
              }
            }
            copyVolumeNodeToLocal(found.node, targetPath, createdPaths);
            item.status = "done";
            item.bytesDone = item.bytesTotal;
            job.bytesDone += item.bytesTotal;
            job.completedItems += 1;
          } else if (request.kind === "copy" || request.kind === "move") {
            // Copy-in / move-in.
            requireWritableSession(session);
            const sourceInfo = mockPathInfo(item.source);
            if (!sourceInfo)
              throw envelope("NOT_FOUND", "The item could not be found.", item.source);
            let targetName = sourceInfo.name;
            const existing = folder.children.get(targetName.toLowerCase());
            if (existing) {
              const conflict: ConflictInfo = {
                id: `mock-vol-conflict-${volumeJobCounter++}`,
                sourcePath: item.source,
                destinationPath: formatVolumeLocationPath(
                  parts.deviceId,
                  parts.partition,
                  folderInner ? `${folderInner}/${targetName}` : targetName,
                ),
                sourceKind: sourceInfo.kind,
                destinationKind: existing.kind,
                sourceSize: mockPathSize(item.source),
                destinationSize: nodeSize(existing),
                canMerge: sourceInfo.kind === "folder" && existing.kind === "folder",
              };
              const action = await waitVolumeConflict(job, conflict);
              if (action === "skip") {
                item.status = "skipped";
                job.skippedItems += 1;
                continue;
              }
              if (action === "keepBoth") {
                targetName = uniqueChildName(folder, targetName, sourceInfo.kind === "folder");
              } else if (action === "replace") {
                folder.children.delete(targetName.toLowerCase());
              } else if (action === "merge" && existing.kind === "folder") {
                const sourceNode = localMockNode(item.source);
                if (sourceNode?.children) {
                  for (const child of sourceNode.children.values()) {
                    const childName = uniqueChildName(
                      existing,
                      child.name,
                      child.kind === "folder",
                    );
                    const cloned = cloneNodeWithName(child, childName);
                    existing.children?.set(childName.toLowerCase(), cloned);
                  }
                }
                item.status = "done";
                job.completedItems += 1;
                item.bytesDone = item.bytesTotal;
                job.bytesDone += item.bytesTotal;
                if (request.kind === "move") {
                  mockTrashPath(item.source);
                }
                continue;
              }
            }
            const sourceNode = localMockNode(item.source);
            if (!sourceNode)
              throw envelope("NOT_FOUND", "The item could not be found.", item.source);
            const cloned = cloneNodeWithName(sourceNode, targetName);
            folder.children.set(targetName.toLowerCase(), cloned);
            if (request.kind === "move") {
              mockTrashPath(item.source);
            }
            item.status = "done";
            item.bytesDone = item.bytesTotal;
            job.bytesDone += item.bytesTotal;
            job.completedItems += 1;
          } else if (request.kind === "create") {
            requireWritableSession(session);
            const name = request.name?.trim();
            if (!name) throw envelope("INVALID_INPUT", "A name is required.");
            const isFolder = request.template === "folder";
            let content = "";
            if (
              !isFolder &&
              request.template &&
              !["textDocument", "folder"].includes(request.template)
            ) {
              if (request.template.startsWith("folder")) {
                throw envelope("INVALID_INPUT", "Unsupported template.");
              }
              const templateContent = mockGetNodeContent(request.template);
              if (templateContent === undefined) {
                throw envelope(
                  "NOT_FOUND",
                  "The selected template is not a file.",
                  request.template,
                );
              }
              content = templateContent;
            }
            const node: VolumeNode = isFolder
              ? makeFolderNode(name, [], Date.now())
              : fileNode(name, content, Date.now());
            folder.children.set(name.toLowerCase(), node);
            item.status = "done";
            job.completedItems += 1;
          } else if (request.kind === "rename") {
            requireWritableSession(session);
            const entry = request.entries?.[0]?.trim();
            const newName = request.name?.trim();
            if (!entry || !newName) {
              throw envelope("INVALID_INPUT", "A source name and new name are required.");
            }
            const oldInner = folderInner ? `${folderInner}/${entry}` : entry;
            const found = findNode(root, oldInner);
            if (!found) throw envelope("NOT_FOUND", "The item could not be found.");
            const parentInner = oldInner.includes("/")
              ? oldInner.slice(0, oldInner.lastIndexOf("/"))
              : "";
            const newInner = parentInner ? `${parentInner}/${newName}` : newName;
            if (findNode(root, newInner)) {
              throw envelope("ALREADY_EXISTS", "An item with that name already exists.");
            }
            found.parent.children?.delete(found.name.toLowerCase());
            const renamed = cloneNodeWithName(found.node, newName);
            found.parent.children?.set(newName.toLowerCase(), renamed);
            item.status = "done";
            job.completedItems += 1;
          } else if (request.kind === "delete") {
            requireWritableSession(session);
            const entry = request.entries?.[index] ?? "";
            const rel = entry.replace(/^\/+|\/+$/g, "");
            const inner = folderInner ? `${folderInner}/${rel}` : rel;
            const found = findNode(root, inner);
            if (!found) throw envelope("NOT_FOUND", "The item could not be found.");
            found.parent.children?.delete(found.name.toLowerCase());
            item.status = "done";
            job.completedItems += 1;
          }
        } catch (error) {
          const env = error as { code?: string; message?: string };
          item.status = "failed";
          item.error = {
            path: item.source,
            code: env.code ?? "INTERNAL",
            message: env.message ?? "The operation failed.",
            retryable: false,
          };
          job.failedItems += 1;
          job.warnings = [...(job.warnings ?? []), env.message ?? "The operation failed."];
        }
        dispatchVolumeJob(job);
      }
      for (const item of job.items) {
        if (item.status === "pending")
          item.status = volumeCancelled.has(job.id) ? "cancelled" : "skipped";
      }
      job.createdPaths = createdPaths;
      job.destination =
        request.kind === "copy" && request.sources.length === 0
          ? (request.destination ?? undefined)
          : (request.volume ?? undefined);
      job.finishedAt = Date.now();
      const cancelled = volumeCancelled.has(job.id);
      job.status = cancelled
        ? "cancelled"
        : job.failedItems > 0
          ? "completedWithErrors"
          : "completed";
      if (!cancelled && job.failedItems === 0) job.bytesDone = job.bytesTotal;
      job.summary = {
        completed: job.completedItems,
        skipped: job.skippedItems,
        failed: job.failedItems,
        cancelled,
        errors: job.items.flatMap((item) => (item.error ? [item.error] : [])),
      };
      dispatchVolumeJob(job);
    })();
  }, 8);
  return structuredClone(job);
}

export function mockCancelVolumeOperation(jobId: string): OperationJob | null {
  const job = volumeJobs.find((item) => item.id === jobId);
  if (!job) return null;
  volumeCancelled.add(jobId);
  job.cancelRequested = true;
  if (["queued", "running", "waitingConflict"].includes(job.status)) {
    job.status = "cancelled";
    job.finishedAt = Date.now();
    job.summary = {
      completed: job.completedItems,
      skipped: job.skippedItems,
      failed: job.failedItems,
      cancelled: true,
      errors: [],
    };
  }
  for (const resolver of volumeConflictResolvers.values()) {
    resolver({ conflictId: job.pendingConflict?.id ?? "", action: "skip" });
  }
  dispatchVolumeJob(job);
  return structuredClone(job);
}

export function mockListVolumeOperations(): OperationJob[] {
  return volumeJobs.map((job) => structuredClone(job));
}
