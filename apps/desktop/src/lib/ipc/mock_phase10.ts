// Deterministic Phase 10 mock backend: drives, This PC, cloud roots/status/
// actions, network discovery, connections and recent servers.

import { mockBootstrap, mockNetworkResolve, mockPathExists } from "./mock_fs";
import type {
  CloudFileStatus,
  CloudProviderAction,
  CloudRoot,
  ComputerOverview,
  DriveInfo,
  DriveToolInfo,
  NetworkConnection,
  NetworkConnectionRequest,
  NetworkDiscovery,
  NetworkResource,
  RecentServer,
} from "./types";

let mockPlatformResolver: () => boolean = () => false;

export function configurePhase10Platform(resolver: () => boolean): void {
  mockPlatformResolver = resolver;
}

function mockIsWindows(): boolean {
  return mockPlatformResolver();
}

const removedDriveIds = new Set<string>();
const mountedDeviceIds = new Set<string>();
const mappedDrives = new Map<string, DriveInfo>();
const cloudHiddenIds = new Set<string>();
const customCloudRoots: { id: string; label: string; path: string }[] = [];
let recentServers: RecentServer[] = [];
const pinnedCloudPaths = new Set<string>();
const freedCloudPaths = new Set<string>();
let discoveryDelayMs = 0;

export function mockSetNetworkDiscoveryDelay(ms: number): void {
  discoveryDelayMs = Math.max(0, ms);
}

export function resetMockPhase10State(): void {
  removedDriveIds.clear();
  mountedDeviceIds.clear();
  mappedDrives.clear();
  cloudHiddenIds.clear();
  customCloudRoots.length = 0;
  recentServers = [];
  pinnedCloudPaths.clear();
  freedCloudPaths.clear();
  discoveryDelayMs = 0;
}

function errorEnvelope(code: string, message: string, detail?: string) {
  return { code, message, detail, retryable: code === "NETWORK_UNAVAILABLE" };
}

function normalizeForCompare(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function cloudId(provider: string, path: string): string {
  return `${provider}:${normalizeForCompare(path).replace(/[^a-z0-9]+/g, "-")}`;
}

function baseCloudRoots(): CloudRoot[] {
  if (mockIsWindows()) {
    const home = mockBootstrap("main").home;
    const path = `${home}\\OneDrive`;
    return [
      {
        id: cloudId("onedrive", path),
        provider: "onedrive",
        label: "OneDrive",
        path,
        kind: "personal",
        icon: "onedrive",
        exists: true,
        hidden: false,
        webUrl: "https://onedrive.live.com/",
        detail: "Managed by the OneDrive sync client.",
        source: "mock",
      },
    ];
  }
  const home = mockBootstrap("main").home;
  const path = `${home}/Nextcloud`;
  return [
    {
      id: cloudId("nextcloud", path),
      provider: "nextcloud",
      label: "Nextcloud",
      path,
      kind: "personal",
      icon: "nextcloud",
      exists: true,
      hidden: false,
      webUrl: null,
      detail: "Sync folder configured in the desktop client.",
      source: "mock",
    },
  ];
}

export function mockCloudRoots(): CloudRoot[] {
  const roots: CloudRoot[] = baseCloudRoots().map((root) => ({
    ...root,
    hidden: cloudHiddenIds.has(root.id),
  }));
  for (const custom of customCloudRoots) {
    const exists = mockPathExists(custom.path);
    roots.push({
      id: custom.id,
      provider: "generic",
      label: custom.label || custom.path.split(/[\\/]/).filter(Boolean).pop() || custom.path,
      path: custom.path,
      kind: "custom",
      icon: "cloud",
      exists,
      hidden: cloudHiddenIds.has(custom.id),
      webUrl: null,
      detail: exists ? "Custom sync folder" : "Folder not found",
      source: "custom",
    });
  }
  return roots;
}

function visibleCloudRoots(): CloudRoot[] {
  return mockCloudRoots().filter((root) => !root.hidden);
}

export function mockGetCloudRoots(): CloudRoot[] {
  return mockCloudRoots();
}

export function mockHideCloudRoot(id: string, hidden: boolean): CloudRoot[] {
  if (hidden) cloudHiddenIds.add(id);
  else cloudHiddenIds.delete(id);
  return mockCloudRoots();
}

export function mockAddCustomCloudRoot(path: string, label?: string | null): CloudRoot[] {
  const trimmed = path.trim();
  if (!trimmed) throw errorEnvelope("INVALID_INPUT", "Enter the path of an existing sync folder.");
  let normalized = trimmed.replace(/\\/g, "/");
  if (normalized.endsWith("/") && normalized.length > 1) normalized = normalized.slice(0, -1);
  if (!mockPathExists(normalized.replace(/\//g, mockIsWindows() ? "\\" : "/"))) {
    throw errorEnvelope("NOT_FOUND", "The cloud folder could not be found.", normalized);
  }
  const candidate = mockIsWindows() ? normalized.replace(/\//g, "\\") : normalized;
  const id = cloudId("generic", candidate);
  if (!customCloudRoots.some((root) => root.id === id || root.path === candidate)) {
    customCloudRoots.push({
      id,
      label: label?.trim() ?? "",
      path: candidate,
    });
  }
  return mockCloudRoots();
}

export function mockRemoveCustomCloudRoot(id: string): CloudRoot[] {
  const index = customCloudRoots.findIndex((root) => root.id === id);
  if (index >= 0) customCloudRoots.splice(index, 1);
  cloudHiddenIds.delete(id);
  return mockCloudRoots();
}

function cloudRootFor(path: string): CloudRoot | null {
  const normalized = normalizeForCompare(path);
  let best: CloudRoot | null = null;
  for (const root of mockCloudRoots()) {
    const rootPath = normalizeForCompare(root.path);
    if (!rootPath) continue;
    if (normalized === rootPath || normalized.startsWith(`${rootPath}/`)) {
      if (!best || rootPath.length > normalizeForCompare(best.path).length) best = root;
    }
  }
  return best;
}

function mockCloudStatus(path: string): CloudFileStatus {
  const root = cloudRootFor(path);
  if (!root) {
    return {
      path,
      cloud: false,
      onlineOnly: false,
      alwaysKeep: false,
      availability: "available",
      attributes: [],
      label: null,
      detail: null,
    };
  }
  const lower = path.toLowerCase();
  if (mockIsWindows()) {
    if (pinnedCloudPaths.has(path)) {
      return {
        path,
        cloud: true,
        provider: root.provider,
        rootId: root.id,
        onlineOnly: false,
        alwaysKeep: true,
        availability: "always-available",
        attributes: ["pinned"],
        label: "Always available",
        detail: `Kept on this device by ${root.label}.`,
      };
    }
    const online =
      freedCloudPaths.has(path) || lower.includes("online") || lower.endsWith(".cloud");
    if (online) {
      return {
        path,
        cloud: true,
        provider: root.provider,
        rootId: root.id,
        onlineOnly: true,
        alwaysKeep: false,
        availability: "online-only",
        attributes: ["recall-on-data-access", "unpinned"],
        label: "Online only",
        detail: `Stored online by ${root.label}. Opening the file downloads it to this device.`,
      };
    }
    return {
      path,
      cloud: true,
      provider: root.provider,
      rootId: root.id,
      onlineOnly: false,
      alwaysKeep: false,
      availability: "available",
      attributes: [],
      label: "Available on this device",
      detail: `Synced with ${root.label}.`,
    };
  }
  if (pinnedCloudPaths.has(path)) {
    return {
      path,
      cloud: true,
      provider: root.provider,
      rootId: root.id,
      onlineOnly: false,
      alwaysKeep: true,
      availability: "always-available",
      attributes: ["pinned"],
      label: "Always available",
      detail: `Synced with ${root.label}.`,
    };
  }
  const placeholder =
    freedCloudPaths.has(path) || lower.endsWith(".nextcloud") || lower.endsWith(".owncloud");
  if (placeholder) {
    return {
      path,
      cloud: true,
      provider: root.provider,
      rootId: root.id,
      onlineOnly: true,
      alwaysKeep: false,
      availability: "online-only",
      attributes: ["placeholder"],
      label: "Online only",
      detail: `Placeholder managed by ${root.label}. Opening the synced file materializes it locally.`,
    };
  }
  return {
    path,
    cloud: true,
    provider: root.provider,
    rootId: root.id,
    onlineOnly: false,
    alwaysKeep: false,
    availability: "available",
    attributes: [],
    label: `Synced with ${root.label}`,
    detail: "Sync state icons are managed by the desktop client.",
  };
}

export function mockGetCloudFileStatus(paths: string[]): Record<string, CloudFileStatus> {
  const result: Record<string, CloudFileStatus> = {};
  for (const path of paths) result[path] = mockCloudStatus(path);
  return result;
}

/** Called by invoke_shell_context_menu log to let mock provider verbs update status. */
export function mockPhase10HandleShellInvoke(paths: string[], commandId: number): void {
  if (!mockIsWindows()) return;
  for (const path of paths) {
    if (commandId === 70) {
      pinnedCloudPaths.add(path);
      freedCloudPaths.delete(path);
    } else if (commandId === 71) {
      pinnedCloudPaths.delete(path);
      const root = cloudRootFor(path);
      if (root?.provider === "onedrive") freedCloudPaths.add(path);
    }
  }
}

export function mockGetCloudActions(paths: string[]): CloudProviderAction[] {
  if (paths.length === 0) return [];
  const first = paths[0] ?? "";
  const root = cloudRootFor(first);
  if (!root) return [];
  if (mockIsWindows()) {
    const status = mockCloudStatus(first);
    const actions: CloudProviderAction[] = [];
    if (status.onlineOnly) {
      actions.push({
        id: "shell:70",
        label: "Always keep on this device",
        kind: "shell",
        commandId: 70,
      });
    }
    actions.push(
      { id: "shell:72", label: "Copy link", kind: "shell", commandId: 72 },
      { id: "shell:73", label: "Version history", kind: "shell", commandId: 73 },
    );
    if (!status.onlineOnly) {
      actions.push({
        id: "shell:71",
        label: "Free up space",
        kind: "shell",
        commandId: 71,
      });
    }
    return actions;
  }
  return [
    {
      id: "open-folder",
      label: "Open provider folder",
      kind: "open-folder",
      commandId: null,
      target: root.path,
      detail: `Open the local ${root.label} sync folder.`,
    },
  ];
}

function baseDrives(): DriveInfo[] {
  if (mockIsWindows()) {
    return [
      {
        id: "C:\\",
        label: "Local Disk (C:)",
        name: "Local Disk",
        mountPoint: "C:\\",
        mountLabel: "C:",
        fsType: "NTFS",
        kind: "fixed",
        mediaType: "ssd",
        device: "\\\\.\\C:",
        totalBytes: 274_877_906_944,
        freeBytes: 128_849_018_880,
        readOnly: false,
        removable: false,
        optical: false,
        network: false,
        ejectable: false,
        canUnmount: false,
        canMount: false,
        mountState: "mounted",
        source: "mock",
        detail: "120 GB free of 256 GB",
      },
      {
        id: "D:\\",
        label: "Data (D:)",
        name: "Data",
        mountPoint: "D:\\",
        mountLabel: "D:",
        fsType: "NTFS",
        kind: "fixed",
        mediaType: "hdd",
        device: "\\\\.\\D:",
        totalBytes: 1_099_511_627_776,
        freeBytes: 659_706_976_666,
        readOnly: false,
        removable: false,
        optical: false,
        network: false,
        ejectable: false,
        canUnmount: false,
        canMount: false,
        mountState: "mounted",
        source: "mock",
        detail: "614 GB free of 1.0 TB",
      },
      {
        id: "E:\\",
        label: "USB Drive (E:)",
        name: "USB Drive",
        mountPoint: "E:\\",
        mountLabel: "E:",
        fsType: "exFAT",
        kind: "removable",
        mediaType: "removable",
        device: "\\\\.\\E:",
        totalBytes: 32_000_000_000,
        freeBytes: 20_000_000_000,
        readOnly: false,
        removable: true,
        optical: false,
        network: false,
        ejectable: true,
        canUnmount: true,
        canMount: false,
        mountState: "mounted",
        source: "mock",
        detail: "18.6 GB free of 29.8 GB",
      },
      {
        id: "Z:\\",
        label: "Team Share (Z:)",
        name: "Team Share",
        mountPoint: "\\\\NAS\\Team",
        mountLabel: "Z:",
        fsType: "SMB",
        kind: "network",
        mediaType: "network",
        device: "\\\\NAS\\Team",
        totalBytes: 500_000_000_000,
        freeBytes: 250_000_000_000,
        readOnly: false,
        removable: false,
        optical: false,
        network: true,
        ejectable: false,
        canUnmount: true,
        canMount: false,
        mountState: "mounted",
        source: "mock",
        detail: "\\\\NAS\\Team",
      },
    ];
  }
  return [
    {
      id: "/dev/nvme0n1p2",
      label: "File System",
      name: "File System",
      mountPoint: "/",
      mountLabel: "/",
      fsType: "ext4",
      kind: "root",
      mediaType: "ssd",
      device: "/dev/nvme0n1p2",
      totalBytes: 512_000_000_000,
      freeBytes: 210_000_000_000,
      readOnly: false,
      removable: false,
      optical: false,
      network: false,
      ejectable: false,
      canUnmount: false,
      canMount: false,
      mountState: "mounted",
      source: "mock",
      detail: "195 GB free of 477 GB",
    },
    {
      id: "/dev/sdb1",
      label: "USB Drive",
      name: "USB Drive",
      mountPoint: "/media/mock/USB Drive",
      mountLabel: "/media/mock/USB Drive",
      fsType: "exfat",
      kind: "removable",
      mediaType: "removable",
      device: "/dev/sdb1",
      totalBytes: 32_000_000_000,
      freeBytes: 20_000_000_000,
      readOnly: false,
      removable: true,
      optical: false,
      network: false,
      ejectable: true,
      canUnmount: true,
      canMount: false,
      mountState: "mounted",
      source: "mock",
      detail: "18.6 GB free of 29.8 GB",
    },
    {
      id: "/dev/sdc1",
      label: "SD Card",
      name: "SD Card",
      mountPoint: "",
      mountLabel: "/dev/sdc1",
      fsType: "exfat",
      kind: "removable",
      mediaType: "removable",
      device: "/dev/sdc1",
      totalBytes: null,
      freeBytes: null,
      readOnly: false,
      removable: true,
      optical: false,
      network: false,
      ejectable: false,
      canUnmount: false,
      canMount: true,
      mountState: "unmounted",
      source: "mock",
      detail: "Not mounted",
    },
  ];
}

export function mockDrives(): DriveInfo[] {
  const drives: DriveInfo[] = [];
  for (const base of baseDrives()) {
    if (removedDriveIds.has(base.id)) continue;
    let drive = { ...base };
    if (drive.canMount && mountedDeviceIds.has(drive.id)) {
      drive = {
        ...drive,
        mountPoint: mockIsWindows() ? "F:\\" : "/media/mock/SD Card",
        mountLabel: mockIsWindows() ? "F:" : "/media/mock/SD Card",
        totalBytes: 64_000_000_000,
        freeBytes: 60_000_000_000,
        canMount: false,
        canUnmount: true,
        ejectable: true,
        mountState: "mounted",
        detail: "55.9 GB free of 59.6 GB",
      };
    }
    drives.push(drive);
  }
  for (const mapped of mappedDrives.values()) {
    if (!removedDriveIds.has(mapped.id)) drives.push({ ...mapped });
  }
  return drives;
}

export function mockListDrives(): DriveInfo[] {
  return mockDrives();
}

export function mockGetDriveInfo(id: string): DriveInfo {
  const drive = mockDrives().find(
    (item) =>
      item.id === id ||
      item.mountPoint === id ||
      item.mountLabel === id ||
      item.mountLabel === id.replace(/\\$/, ""),
  );
  if (!drive) throw errorEnvelope("NOT_FOUND", "The drive could not be found.", id);
  return drive;
}

export function mockMountDrive(id: string): null {
  const drive = baseDrives().find((item) => item.id === id);
  if (!drive) throw errorEnvelope("NOT_FOUND", "The volume could not be found.", id);
  if (!drive.canMount) {
    throw errorEnvelope(
      "PROVIDER_UNSUPPORTED",
      "This volume cannot be mounted by the mock backend.",
      id,
    );
  }
  mountedDeviceIds.add(id);
  return null;
}

export function mockUnmountDrive(id: string): null {
  const drive = mockGetDriveInfo(id);
  if (drive.network) {
    removedDriveIds.add(drive.id);
    mappedDrives.delete(drive.id);
    return null;
  }
  if (!drive.canUnmount && !drive.ejectable) {
    throw errorEnvelope(
      "PROVIDER_UNSUPPORTED",
      "This volume cannot be unmounted safely (it is a fixed system mount).",
      drive.mountPoint,
    );
  }
  removedDriveIds.add(drive.id);
  mountedDeviceIds.delete(drive.id);
  return null;
}

export function mockEjectDrive(id: string): null {
  const drive = mockGetDriveInfo(id);
  if (drive.network) {
    removedDriveIds.add(drive.id);
    mappedDrives.delete(drive.id);
    return null;
  }
  if (!drive.ejectable) {
    throw errorEnvelope(
      "PROVIDER_UNSUPPORTED",
      "Only removable or optical media can be ejected.",
      drive.mountPoint,
    );
  }
  removedDriveIds.add(drive.id);
  mountedDeviceIds.delete(drive.id);
  return null;
}

export function mockGetDriveTools(id: string): DriveToolInfo[] {
  const drive = mockGetDriveInfo(id);
  if (mockIsWindows()) {
    const local = !drive.network;
    const notOptical = !drive.optical;
    return [
      {
        id: "format",
        label: "Format…",
        description:
          "Opens Windows' native Format dialog with its own confirmation. Kestrel never formats a volume directly.",
        destructive: true,
        available: local && notOptical,
        unavailableReason: !local
          ? "Network drives cannot be formatted by Windows."
          : !notOptical
            ? "Optical media is read-only."
            : null,
      },
      {
        id: "optimize",
        label: "Optimize / TRIM…",
        description: "Opens the native Optimize Drives window (defrag/TRIM).",
        destructive: false,
        available: local && notOptical,
        unavailableReason:
          local && notOptical ? null : "Optimize Drives only supports local volumes.",
      },
      {
        id: "bitlocker",
        label: "BitLocker…",
        description: "Opens the native BitLocker Drive Encryption control panel.",
        destructive: false,
        available: local && notOptical,
        unavailableReason:
          local && notOptical ? null : "BitLocker is only available for local volumes.",
      },
      {
        id: "share",
        label: "Share / Sharing properties…",
        description: "Opens the native drive Properties dialog (Sharing).",
        destructive: false,
        available: notOptical,
        unavailableReason: notOptical ? null : "Optical media cannot be shared.",
      },
      {
        id: "defender",
        label: "Scan with Microsoft Defender…",
        description:
          "Runs Microsoft Defender's scan on the drive using the installed native scanner.",
        destructive: false,
        available: local,
        unavailableReason: local ? null : "Microsoft Defender does not scan network drives.",
      },
      {
        id: "checkdisk",
        label: "Check disk…",
        description: "Opens a console running the read-only chkdsk scan for this volume.",
        destructive: false,
        available: local && notOptical,
        unavailableReason:
          local && notOptical ? null : "Check disk is only available for local volumes.",
      },
    ];
  }
  const available = drive.device.startsWith("/dev/");
  return [
    {
      id: "format",
      label: "Open in Disks (Format…)…",
      description:
        "Opens GNOME Disks for this device. Formatting and partitioning are confirmed by the OS/polkit dialog there; Kestrel never runs mkfs itself.",
      destructive: true,
      available,
      unavailableReason: available ? null : "This volume has no block device entry.",
    },
  ];
}

function pushLog(key: string, value: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(key);
    const list = raw ? (JSON.parse(raw) as unknown[]) : [];
    list.push(value);
    localStorage.setItem(key, JSON.stringify(list.slice(-50)));
  } catch {
    // ignore
  }
}

export function mockRunDriveTool(id: string, tool: string): null {
  const drive = mockGetDriveInfo(id);
  const info = mockGetDriveTools(id).find((item) => item.id === tool);
  if (!info) throw errorEnvelope("INVALID_INPUT", "Unknown drive tool.");
  if (!info.available) {
    throw errorEnvelope(
      "PROVIDER_UNSUPPORTED",
      info.unavailableReason ?? "This drive tool is not available.",
    );
  }
  pushLog("kestrel.mock.driveToolCalls", { id: drive.id, tool });
  return null;
}

export function mockMountDiskImage(path: string): null {
  const trimmed = path.trim();
  if (!trimmed) throw errorEnvelope("INVALID_INPUT", "Choose an ISO or VHD image.");
  if (!mockIsWindows()) {
    throw errorEnvelope(
      "PROVIDER_UNSUPPORTED",
      "Mounting ISO/VHD images through Kestrel is only available on Windows.",
    );
  }
  if (!/\.(iso|vhd|vhdx|img)$/i.test(trimmed)) {
    throw errorEnvelope("INVALID_INPUT", "Choose an ISO, VHD, VHDX or IMG disc image.");
  }
  pushLog("kestrel.mock.mountImageCalls", { path: trimmed });
  const id = "F:\\";
  if (!mockDrives().some((drive) => drive.id === id)) {
    mappedDrives.set(id, {
      id,
      label: "Mounted ISO (F:)",
      name: "Mounted ISO",
      mountPoint: "F:\\",
      mountLabel: "F:",
      fsType: "UDF",
      kind: "optical",
      mediaType: "optical",
      device: trimmed,
      totalBytes: 4_700_000_000,
      freeBytes: 0,
      readOnly: true,
      removable: false,
      optical: true,
      network: false,
      ejectable: true,
      canUnmount: true,
      canMount: false,
      mountState: "mounted",
      source: "mock",
      detail: trimmed,
    });
  }
  return null;
}

function discoveryResources(server?: string | null): NetworkDiscovery {
  if (!mockIsWindows()) {
    const base: NetworkDiscovery = {
      available: true,
      resources: [
        {
          id: "smb://nas.local",
          name: "nas.local",
          path: "smb://nas.local/",
          kind: "server",
          comment: "192.168.1.10",
          isContainer: true,
        },
        {
          id: "smb://files.local",
          name: "files.local",
          path: "smb://files.local/",
          kind: "server",
          comment: "192.168.1.11",
          isContainer: true,
        },
      ],
      message: null,
      source: "gvfs",
    };
    if (!server) return base;
    const lower = server.toLowerCase();
    if (lower.includes("nas.local")) {
      return {
        available: true,
        resources: [
          {
            id: "smb://nas.local/team",
            name: "Team",
            path: "smb://nas.local/Team",
            kind: "share",
            comment: null,
            isContainer: false,
          },
          {
            id: "smb://nas.local/photos",
            name: "Photos",
            path: "smb://nas.local/Photos",
            kind: "share",
            comment: null,
            isContainer: false,
          },
        ],
        message: null,
        source: "gvfs",
      };
    }
    if (lower.includes("files.local")) {
      return {
        available: true,
        resources: [
          {
            id: "smb://files.local/public",
            name: "Public",
            path: "smb://files.local/Public",
            kind: "share",
            comment: null,
            isContainer: false,
          },
        ],
        message: null,
        source: "gvfs",
      };
    }
    return {
      available: false,
      resources: [],
      message: "The network location is unreachable or offline.",
      source: "gvfs",
    };
  }
  const top: NetworkResource[] = [
    {
      id: "\\\\nas",
      name: "NAS",
      path: "\\\\NAS",
      kind: "server",
      comment: "192.168.1.10",
      isContainer: true,
    },
    {
      id: "\\\\files",
      name: "FILES",
      path: "\\\\FILES",
      kind: "server",
      comment: "192.168.1.11",
      isContainer: true,
    },
  ];
  if (!server) {
    return { available: true, resources: top, message: null, source: "wnet" };
  }
  const lower = server.toLowerCase();
  if (lower.includes("nas")) {
    return {
      available: true,
      resources: [
        {
          id: "\\\\nas\\team",
          name: "Team",
          path: "\\\\NAS\\Team",
          kind: "share",
          comment: null,
          isContainer: false,
        },
        {
          id: "\\\\nas\\photos",
          name: "Photos",
          path: "\\\\NAS\\Photos",
          kind: "share",
          comment: null,
          isContainer: false,
        },
      ],
      message: null,
      source: "wnet",
    };
  }
  if (lower.includes("files")) {
    return {
      available: true,
      resources: [
        {
          id: "\\\\files\\public",
          name: "Public",
          path: "\\\\FILES\\Public",
          kind: "share",
          comment: null,
          isContainer: false,
        },
      ],
      message: null,
      source: "wnet",
    };
  }
  return {
    available: false,
    resources: [],
    message: "The network location is unreachable or offline.",
    source: "wnet",
  };
}

export async function mockDiscoverNetwork(server?: string | null): Promise<NetworkDiscovery> {
  if (discoveryDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, discoveryDelayMs));
  }
  return discoveryResources(server);
}

function networkServiceLabel(uri: string): string {
  const trimmed = uri.trim().replace(/\/+$/, "");
  const rest = trimmed.includes("://") ? trimmed.slice(trimmed.indexOf("://") + 3) : trimmed;
  return rest.replace(/^.*@/, "");
}

export function mockConnectNetwork(request: NetworkConnectionRequest): NetworkConnection {
  const uri = (request.uri ?? "").trim();
  if (!uri) throw errorEnvelope("INVALID_INPUT", "Enter a network path or server address.");
  if ((request.password ?? "").toLowerCase() === "wrong") {
    throw errorEnvelope(
      "ACCESS_DENIED",
      "Authentication failed or access to the network location was denied.",
    );
  }
  if (uri.toLowerCase().includes("unreachable") || uri.toLowerCase().includes("offline")) {
    const error = errorEnvelope(
      "NETWORK_UNAVAILABLE",
      "The network location is unreachable or offline.",
    );
    error.retryable = true;
    throw error;
  }
  const resolved = mockNetworkResolve(uri);
  if (request.username) {
    // include username in display only for connection id; mock resolution already succeeded
  }
  let mappedDrive = false;
  let id = resolved.uri;
  let localPath = resolved.localPath;
  if (mockIsWindows() && request.driveLetter) {
    const letter = request.driveLetter.trim().replace(/:.*$/, "").toUpperCase().slice(0, 1);
    if (!/^[A-Z]$/.test(letter))
      throw errorEnvelope("INVALID_INPUT", "Choose a drive letter from A to Z.");
    id = `${letter}:\\`;
    mappedDrive = true;
    removedDriveIds.delete(id);
    mappedDrives.set(id, {
      id,
      label: `${resolved.uri.split("\\").filter(Boolean).pop() ?? "Share"} (${letter}:)`,
      name: resolved.uri.split("\\").filter(Boolean).pop() ?? "Share",
      mountPoint: resolved.localPath,
      mountLabel: `${letter}:`,
      fsType: "SMB",
      kind: "network",
      mediaType: "network",
      device: resolved.uri,
      totalBytes: 500_000_000_000,
      freeBytes: 250_000_000_000,
      readOnly: false,
      removable: false,
      optical: false,
      network: true,
      ejectable: false,
      canUnmount: true,
      canMount: false,
      mountState: "mounted",
      source: "mock",
      detail: resolved.uri,
    });
    localPath = resolved.localPath;
  }
  recentServers = [
    {
      uri: resolved.uri,
      label: networkServiceLabel(resolved.uri),
      lastUsedMs: Date.now(),
    },
    ...recentServers.filter((server) => server.uri.toLowerCase() !== resolved.uri.toLowerCase()),
  ].slice(0, 30);
  return {
    id,
    uri: resolved.uri,
    localPath,
    display: resolved.display,
    mappedDrive,
    remembered: request.remember === true,
    detail: mappedDrive ? `Mapped network drive ${id.replace(/\\$/, "")}` : null,
  };
}

export function mockDisconnectNetwork(id: string): null {
  const trimmed = id.trim();
  if (!trimmed) throw errorEnvelope("INVALID_INPUT", "A connection id is required.");
  const driveLetter = /^([A-Za-z]):\\?$/.exec(trimmed);
  if (driveLetter) {
    const key = `${driveLetter[1]?.toUpperCase()}:\\`;
    if (mappedDrives.has(key)) {
      mappedDrives.delete(key);
      return null;
    }
    if (mockDrives().some((drive) => drive.id === key && drive.network)) {
      removedDriveIds.add(key);
      return null;
    }
    throw errorEnvelope("NOT_FOUND", "The network connection is no longer connected.");
  }
  if (trimmed.toLowerCase().includes("missing")) {
    throw errorEnvelope("NOT_FOUND", "The network connection is no longer connected.");
  }
  return null;
}

export function mockGetRecentServers(): RecentServer[] {
  return recentServers.map((server) => ({ ...server }));
}

export function mockRemoveRecentServer(uri: string): RecentServer[] {
  recentServers = recentServers.filter((server) => server.uri !== uri);
  return mockGetRecentServers();
}

export function mockClearRecentServers(): null {
  recentServers = [];
  return null;
}

export function mockGetComputerOverview(): ComputerOverview {
  const folders = mockBootstrap("main").standardLocations;
  return {
    title: mockIsWindows() ? "This PC" : "Computer",
    platform: mockIsWindows() ? "windows" : "linux",
    folders,
    drives: mockDrives(),
    cloudRoots: visibleCloudRoots(),
    portableDevices: {
      deferred: true,
      note: "Portable devices (MTP) are opened in the system file manager in this release; full device browsing is planned for a later update.",
      fallbackLabel: "Open in system file manager",
      items: [],
    },
  };
}

export function mockOpenSystemFileManager(path?: string | null): null {
  pushLog("kestrel.mock.systemFileManagerCalls", { path: path ?? null });
  return null;
}
