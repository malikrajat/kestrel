// Phase 10 store: This PC overview, drives, cloud roots/status, network
// discovery/connections and recent servers. Platform access stays in the typed
// IPC client; the UI consumes normalized DTOs only.

import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  CloudFileStatus,
  CloudProviderAction,
  CloudRoot,
  ComputerOverview,
  DriveInfo,
  NetworkConnection,
  NetworkConnectionRequest,
  NetworkDiscovery,
  RecentServer,
} from "@/lib/ipc/types";
import { isPathInside } from "@/lib/pathDisplay";
import { useToastStore } from "@/stores/toast";

let discoveryCounter = 0;
const MAX_CLOUD_STATUS_ENTRIES = 256;

function mergeCloudStatus(
  current: Record<string, CloudFileStatus>,
  incoming: Record<string, CloudFileStatus>,
): Record<string, CloudFileStatus> {
  const next = { ...current, ...incoming };
  const keys = Object.keys(next);
  if (keys.length > MAX_CLOUD_STATUS_ENTRIES) {
    for (const expired of keys.slice(0, keys.length - MAX_CLOUD_STATUS_ENTRIES)) {
      delete next[expired];
    }
  }
  return next;
}

interface NetworkState {
  initialized: boolean;
  overview: ComputerOverview | null;
  drives: DriveInfo[];
  cloudRoots: CloudRoot[];
  recentServers: RecentServer[];
  overviewLoading: boolean;
  overviewError: string | null;
  networkDiscovery: NetworkDiscovery | null;
  networkLoading: boolean;
  networkCancelled: boolean;
  serverDiscoveries: Record<string, NetworkDiscovery>;
  serverLoading: Record<string, boolean>;
  cloudStatus: Record<string, CloudFileStatus>;
  hydratingPaths: string[];

  initialize: () => Promise<void>;
  loadOverview: (options?: { silent?: boolean }) => Promise<void>;
  refreshDrives: () => Promise<void>;
  refreshCloudRoots: () => Promise<void>;
  loadRecentServers: () => Promise<void>;
  discoverNetwork: (force?: boolean) => Promise<void>;
  cancelNetworkDiscovery: () => void;
  discoverServer: (serverPath: string, force?: boolean) => Promise<void>;
  connectNetwork: (request: NetworkConnectionRequest) => Promise<NetworkConnection>;
  disconnectNetwork: (id: string) => Promise<boolean>;
  driveAction: (drive: DriveInfo, action: "mount" | "unmount" | "eject") => Promise<boolean>;
  mountDiskImage: (path: string) => Promise<void>;
  runDriveTool: (id: string, tool: string) => Promise<void>;
  hideCloudRoot: (id: string, hidden: boolean) => Promise<void>;
  addCustomCloudRoot: (path: string, label?: string | null) => Promise<boolean>;
  removeCustomCloudRoot: (id: string) => Promise<void>;
  loadCloudStatuses: (paths: string[]) => Promise<void>;
  loadCloudActions: (paths: string[]) => Promise<CloudProviderAction[]>;
  markHydrating: (path: string, on: boolean) => void;
  reset: () => void;
}

function visibleCloudRoots(roots: CloudRoot[]): CloudRoot[] {
  return roots.filter((root) => !root.hidden);
}

function errorMessage(error: unknown): string {
  return toErrorEnvelope(error).message;
}

function pushActionError(error: unknown): void {
  const envelope = toErrorEnvelope(error);
  useToastStore.getState().pushError(envelope);
}

export const useNetworkStore = create<NetworkState>((set, get) => ({
  initialized: false,
  overview: null,
  drives: [],
  cloudRoots: [],
  recentServers: [],
  overviewLoading: false,
  overviewError: null,
  networkDiscovery: null,
  networkLoading: false,
  networkCancelled: false,
  serverDiscoveries: {},
  serverLoading: {},
  cloudStatus: {},
  hydratingPaths: [],

  initialize: async () => {
    if (get().initialized) return;
    set({ initialized: true, overviewLoading: true, overviewError: null });
    const [overviewResult, rootsResult, serversResult] = await Promise.allSettled([
      api.getComputerOverview(),
      api.getCloudRoots(),
      api.getRecentServers(),
    ]);
    const patch: Partial<NetworkState> = { overviewLoading: false };
    if (overviewResult.status === "fulfilled") {
      patch.overview = overviewResult.value;
      patch.drives = overviewResult.value.drives;
      patch.overviewError = null;
    } else {
      patch.overviewError = errorMessage(overviewResult.reason);
    }
    if (rootsResult.status === "fulfilled") patch.cloudRoots = rootsResult.value;
    if (serversResult.status === "fulfilled") patch.recentServers = serversResult.value;
    set(patch);
  },

  loadOverview: async (options) => {
    if (!options?.silent) set({ overviewLoading: true, overviewError: null });
    try {
      const overview = await api.getComputerOverview();
      set((state) => ({
        overview,
        drives: overview.drives,
        overviewLoading: false,
        overviewError: null,
        cloudRoots:
          state.cloudRoots.length > 0 ? state.cloudRoots : visibleCloudRoots(overview.cloudRoots),
      }));
    } catch (error) {
      const message = errorMessage(error);
      set({ overviewLoading: false, overviewError: message });
    }
  },

  refreshDrives: async () => {
    try {
      const drives = await api.listDrives();
      set((state) => ({
        drives,
        overview: state.overview ? { ...state.overview, drives } : state.overview,
      }));
    } catch {
      // keep previous drive list; page exposes Refresh
    }
  },

  refreshCloudRoots: async () => {
    try {
      const cloudRoots = await api.getCloudRoots();
      set((state) => ({
        cloudRoots,
        overview: state.overview
          ? { ...state.overview, cloudRoots: visibleCloudRoots(cloudRoots) }
          : state.overview,
      }));
    } catch {
      // keep previous roots
    }
  },

  loadRecentServers: async () => {
    try {
      set({ recentServers: await api.getRecentServers() });
    } catch {
      // best effort
    }
  },

  discoverNetwork: async (force = false) => {
    if (get().networkLoading) return;
    const existing = get().networkDiscovery;
    if (!force && existing && existing.source !== "cancelled") return;
    const token = ++discoveryCounter;
    set({ networkLoading: true, networkCancelled: false });
    try {
      const discovery = await api.discoverNetwork(`net-${token}`, null);
      if (discoveryCounter !== token) return;
      set({ networkDiscovery: discovery, networkLoading: false });
    } catch (error) {
      if (discoveryCounter !== token) return;
      set({
        networkDiscovery: {
          available: false,
          resources: [],
          message: errorMessage(error),
          source: "unavailable",
        },
        networkLoading: false,
      });
    }
  },

  cancelNetworkDiscovery: () => {
    discoveryCounter += 1;
    set({
      networkLoading: false,
      networkCancelled: true,
      networkDiscovery: {
        available: false,
        resources: [],
        message: null,
        source: "cancelled",
      },
    });
  },

  discoverServer: async (serverPath, force = false) => {
    if (!force && get().serverLoading[serverPath]) return;
    if (!force && get().serverDiscoveries[serverPath]?.available) return;
    set((state) => ({
      serverLoading: { ...state.serverLoading, [serverPath]: true },
    }));
    try {
      const discovery = await api.discoverNetwork(null, serverPath);
      set((state) => ({
        serverDiscoveries: { ...state.serverDiscoveries, [serverPath]: discovery },
        serverLoading: { ...state.serverLoading, [serverPath]: false },
      }));
    } catch (error) {
      set((state) => ({
        serverDiscoveries: {
          ...state.serverDiscoveries,
          [serverPath]: {
            available: false,
            resources: [],
            message: errorMessage(error),
            source: "unavailable",
          },
        },
        serverLoading: { ...state.serverLoading, [serverPath]: false },
      }));
    }
  },

  connectNetwork: async (request) => {
    const connection = await api.connectNetwork(request);
    await Promise.allSettled([get().loadOverview({ silent: true }), get().loadRecentServers()]);
    return connection;
  },

  disconnectNetwork: async (id) => {
    try {
      await api.disconnectNetwork(id);
      await get().loadOverview({ silent: true });
      return true;
    } catch (error) {
      pushActionError(error);
      return false;
    }
  },

  driveAction: async (drive, action) => {
    try {
      if (action === "mount") await api.mountDrive(drive.id);
      else if (action === "eject") await api.ejectDrive(drive.id);
      else await api.unmountDrive(drive.id);
      await get().loadOverview({ silent: true });
      return true;
    } catch (error) {
      pushActionError(error);
      return false;
    }
  },

  mountDiskImage: async (path) => {
    await api.mountDiskImage(path);
    await get().loadOverview({ silent: true });
  },

  runDriveTool: async (id, tool) => {
    await api.runDriveTool(id, tool);
    await get().loadOverview({ silent: true });
  },

  hideCloudRoot: async (id, hidden) => {
    try {
      const cloudRoots = await api.hideCloudRoot(id, hidden);
      set((state) => ({
        cloudRoots,
        overview: state.overview
          ? { ...state.overview, cloudRoots: visibleCloudRoots(cloudRoots) }
          : state.overview,
      }));
    } catch (error) {
      pushActionError(error);
    }
  },

  addCustomCloudRoot: async (path, label) => {
    try {
      const cloudRoots = await api.addCustomCloudRoot(path, label ?? null);
      set((state) => ({
        cloudRoots,
        overview: state.overview
          ? { ...state.overview, cloudRoots: visibleCloudRoots(cloudRoots) }
          : state.overview,
      }));
      return true;
    } catch (error) {
      pushActionError(error);
      return false;
    }
  },

  removeCustomCloudRoot: async (id) => {
    try {
      const cloudRoots = await api.removeCustomCloudRoot(id);
      set((state) => ({
        cloudRoots,
        overview: state.overview
          ? { ...state.overview, cloudRoots: visibleCloudRoots(cloudRoots) }
          : state.overview,
      }));
    } catch (error) {
      pushActionError(error);
    }
  },

  loadCloudStatuses: async (paths) => {
    const unique = Array.from(new Set(paths.filter((path) => path.trim().length > 0))).slice(
      0,
      3000,
    );
    if (unique.length === 0) return;
    try {
      const result = await api.getCloudFileStatus(unique);
      set((state) => ({ cloudStatus: mergeCloudStatus(state.cloudStatus, result) }));
    } catch {
      // Cloud status is an enhancement; listing stays usable.
    }
  },

  loadCloudActions: async (paths) => {
    if (paths.length === 0) return [];
    try {
      return await api.getCloudActions(paths);
    } catch {
      return [];
    }
  },

  markHydrating: (path, on) => {
    if (!path) return;
    set((state) => {
      const has = state.hydratingPaths.includes(path);
      if (on && !has) return { hydratingPaths: [...state.hydratingPaths, path] };
      if (!on && has) {
        return { hydratingPaths: state.hydratingPaths.filter((item) => item !== path) };
      }
      return {};
    });
  },

  reset: () => {
    discoveryCounter = 0;
    set({
      initialized: false,
      overview: null,
      drives: [],
      cloudRoots: [],
      recentServers: [],
      overviewLoading: false,
      overviewError: null,
      networkDiscovery: null,
      networkLoading: false,
      networkCancelled: false,
      serverDiscoveries: {},
      serverLoading: {},
      cloudStatus: {},
      hydratingPaths: [],
    });
  },
}));

/** Returns the longest matching cloud root for a path, if any. */
export function cloudRootForPath(
  roots: CloudRoot[],
  path: string,
  platform: string,
): CloudRoot | null {
  let match: CloudRoot | null = null;
  for (const root of roots) {
    if (!root.path) continue;
    if (root.path === path || isPathInside(path, root.path, platform)) {
      if (!match || root.path.length > match.path.length) match = root;
    }
  }
  return match;
}

/** True when any visible cloud root contains the path. */
export function pathUnderCloudRoot(roots: CloudRoot[], path: string, platform: string): boolean {
  return cloudRootForPath(roots, path, platform) !== null;
}

/** Formats a localized state label for a cloud status badge. */
export function cloudStatusLabel(status: CloudFileStatus): string {
  if (status.onlineOnly) return t("cloud.status.onlineOnly");
  if (status.alwaysKeep) return t("cloud.status.alwaysAvailable");
  if (status.availability === "available") return t("cloud.status.available");
  return status.label ?? t("cloud.status.available");
}
