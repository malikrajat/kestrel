// Phase 14.06 plugin catalog + execution store shared by Settings, context
// menus, Quick Look/Preview, Details column providers and archive browsing.

import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ErrorEnvelope,
  PluginActionResult,
  PluginCatalog,
  PluginProviderResult,
} from "@/lib/ipc/types";
import { useToastStore } from "@/stores/toast";

export interface PendingPluginAction {
  pluginId: string;
  pluginName: string;
  actionId: string;
  actionName: string;
  paths: string[];
  permissions: string[];
}

export interface PluginProviderCacheEntry {
  status: "loading" | "ready" | "error";
  result: PluginProviderResult | null;
  error: string | null;
}

export interface PluginArchiveBrowserTarget {
  pluginId: string;
  providerId: string;
  providerName: string;
  pluginName: string;
  path: string;
}

interface PluginsState {
  catalog: PluginCatalog | null;
  loaded: boolean;
  loading: boolean;
  error: ErrorEnvelope | null;
  pendingConfirm: PendingPluginAction | null;
  providerCache: Record<string, PluginProviderCacheEntry>;
  archiveBrowser: PluginArchiveBrowserTarget | null;
  loadCatalog: (force?: boolean) => Promise<void>;
  requestRunAction: (
    pluginId: string,
    actionId: string,
    paths: string[],
  ) => Promise<PluginActionResult | null>;
  runAction: (
    pluginId: string,
    actionId: string,
    paths: string[],
  ) => Promise<PluginActionResult | null>;
  confirmPending: () => Promise<PluginActionResult | null>;
  cancelPending: () => void;
  ensureProvider: (
    pluginId: string,
    kind: "preview" | "column" | "archive",
    providerId: string,
    path: string,
    options?: { force?: boolean },
  ) => Promise<PluginProviderResult | null>;
  openArchiveBrowser: (target: PluginArchiveBrowserTarget) => void;
  closeArchiveBrowser: () => void;
}

const inflight = new Map<string, Promise<PluginProviderResult | null>>();
const MAX_PROVIDER_CACHE_ENTRIES = 64;

function withProviderCacheEntry(
  cache: Record<string, PluginProviderCacheEntry>,
  key: string,
  entry: PluginProviderCacheEntry,
): Record<string, PluginProviderCacheEntry> {
  const next = { ...cache, [key]: entry };
  const keys = Object.keys(next);
  if (keys.length > MAX_PROVIDER_CACHE_ENTRIES) {
    for (const expired of keys.slice(0, keys.length - MAX_PROVIDER_CACHE_ENTRIES)) {
      delete next[expired];
    }
  }
  return next;
}

export function pluginProviderKey(
  pluginId: string,
  kind: string,
  providerId: string,
  path: string,
): string {
  return `${pluginId}|${kind}|${providerId}|${path}`;
}

function truncateOutput(text: string): string {
  const compact = text.trim().replace(/\s+/g, " ");
  return compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;
}

const initialPluginsState = {
  catalog: null as PluginCatalog | null,
  loaded: false,
  loading: false,
  error: null as ErrorEnvelope | null,
  pendingConfirm: null as PendingPluginAction | null,
  providerCache: {} as Record<string, PluginProviderCacheEntry>,
  archiveBrowser: null as PluginArchiveBrowserTarget | null,
};

export const usePluginsStore = create<PluginsState>((set, get) => {
  const runAction = async (
    pluginId: string,
    actionId: string,
    paths: string[],
  ): Promise<PluginActionResult | null> => {
    try {
      const result = await api.runPluginAction(pluginId, actionId, paths);
      const failed = result.results.filter((item) => !item.success).length;
      const firstOutput = result.results.find((item) => item.stdout.trim())?.stdout ?? "";
      if (failed > 0) {
        useToastStore.getState().push({
          title: t("phase14.plugins.actionFailedSummary", {
            name: result.actionName,
            failed,
            launched: result.launched,
          }),
          description: truncateOutput(firstOutput) || undefined,
          tone: "danger",
          durationMs: 5000,
        });
      } else {
        useToastStore.getState().push({
          title: result.actionName,
          description:
            truncateOutput(firstOutput) ||
            t("phase14.plugins.actionProcessedSummary", { count: result.launched }),
          tone: "success",
          durationMs: 3200,
          force: true,
        });
      }
      return result;
    } catch (reason) {
      useToastStore.getState().pushError(toErrorEnvelope(reason), t("phase14.plugins.runFailed"));
      return null;
    }
  };

  return {
    ...initialPluginsState,

    loadCatalog: async (force = false) => {
      if (get().loading) return;
      if (get().loaded && !force) return;
      set({ loading: true, error: null });
      try {
        const catalog = await api.listPlugins();
        set((state) => ({
          catalog,
          loaded: true,
          loading: false,
          error: null,
          providerCache: force ? {} : state.providerCache,
        }));
      } catch (reason) {
        set({ loading: false, loaded: true, error: toErrorEnvelope(reason) });
      }
    },

    requestRunAction: async (pluginId, actionId, paths) => {
      if (paths.length === 0) {
        useToastStore.getState().push({
          title: t("phase14.plugins.selectItems"),
          tone: "info",
          durationMs: 2200,
        });
        return null;
      }
      if (!get().catalog) await get().loadCatalog(true);
      const plugin = get().catalog?.plugins.find((item) => item.manifest.id === pluginId);
      const action = plugin?.manifest.actions.find((item) => item.id === actionId);
      if (!plugin || !action) {
        useToastStore.getState().push({
          title: t("phase14.plugins.actionUnavailable"),
          tone: "danger",
          durationMs: 3000,
        });
        return null;
      }
      if (!plugin.valid || !plugin.manifest.enabled) {
        useToastStore.getState().push({
          title: t("phase14.plugins.pluginDisabled"),
          tone: "danger",
          durationMs: 3000,
        });
        return null;
      }
      if (action.confirm !== false) {
        set({
          pendingConfirm: {
            pluginId,
            pluginName: plugin.manifest.name,
            actionId,
            actionName: action.name,
            paths: [...paths],
            permissions: [...plugin.manifest.permissions],
          },
        });
        return null;
      }
      return runAction(pluginId, actionId, paths);
    },

    runAction,

    confirmPending: async () => {
      const pending = get().pendingConfirm;
      if (!pending) return null;
      set({ pendingConfirm: null });
      return runAction(pending.pluginId, pending.actionId, pending.paths);
    },

    cancelPending: () => set({ pendingConfirm: null }),

    ensureProvider: async (pluginId, kind, providerId, path, options = {}) => {
      const key = pluginProviderKey(pluginId, kind, providerId, path);
      const cached = get().providerCache[key];
      if (!options.force && cached && cached.status !== "error") {
        return cached.result;
      }
      const running = inflight.get(key);
      if (running && !options.force) return running;
      set((state) => ({
        providerCache: withProviderCacheEntry(state.providerCache, key, {
          status: "loading",
          result: cached?.result ?? null,
          error: null,
        }),
      }));
      const promise = api
        .runPluginProvider(pluginId, kind, providerId, [path])
        .then((result) => {
          set((state) => ({
            providerCache: withProviderCacheEntry(state.providerCache, key, {
              status: "ready",
              result,
              error: null,
            }),
          }));
          return result;
        })
        .catch((reason) => {
          const envelope = toErrorEnvelope(reason);
          set((state) => ({
            providerCache: withProviderCacheEntry(state.providerCache, key, {
              status: "error",
              result: null,
              error: envelope.message,
            }),
          }));
          return null;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, promise);
      return promise;
    },

    openArchiveBrowser: (archiveBrowser) => set({ archiveBrowser }),
    closeArchiveBrowser: () => set({ archiveBrowser: null }),
  };
});

export function resetPluginsState(): void {
  inflight.clear();
  usePluginsStore.setState({ ...initialPluginsState });
}
