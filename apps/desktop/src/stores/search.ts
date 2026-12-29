// Phase 8 search store: index status/progress, Smart Folders, recent searches,
// Gallery sources and live index-change notifications.

import { create } from "zustand";
import { type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { subscribeIpcEvent } from "@/lib/ipc/events";
import type {
  GallerySource,
  IndexProgressEvent,
  IndexStatus,
  RecentSearch,
  SavedSearchInput,
  SavedSearchTransferResult,
  SearchProgressEvent,
  SmartFolder,
  SmartFolderImportResult,
} from "@/lib/ipc/types";
import { useToastStore } from "@/stores/toast";

interface SearchState {
  initialized: boolean;
  indexStatus: IndexStatus | null;
  indexProgress: IndexProgressEvent | null;
  recentSearches: RecentSearch[];
  smartFolders: SmartFolder[];
  gallerySources: GallerySource[];
  indexVersion: number;
  searchProgress: Record<string, SearchProgressEvent>;
  init: () => Promise<void>;
  loadIndexStatus: () => Promise<void>;
  loadSmartFolders: () => Promise<void>;
  loadRecentSearches: () => Promise<void>;
  loadGallerySources: () => Promise<void>;
  bumpIndexVersion: () => void;
  applyIndexProgress: (progress: IndexProgressEvent) => void;
  applySearchProgress: (event: SearchProgressEvent) => void;
  clearSearchProgress: (requestId: string) => void;
  saveSmartFolder: (input: SavedSearchInput) => Promise<SmartFolder | null>;
  deleteSmartFolder: (id: string) => Promise<boolean>;
  duplicateSmartFolder: (id: string) => Promise<SmartFolder | null>;
  reorderSmartFolders: (orderedIds: string[]) => Promise<void>;
  exportSmartFolders: () => Promise<SavedSearchTransferResult | null>;
  importSmartFolders: () => Promise<SmartFolderImportResult | null>;
  recordRecentSearch: (query: string) => Promise<void>;
  removeRecentSearch: (query: string) => Promise<void>;
  clearRecentSearches: () => Promise<void>;
  addIndexLocation: (path: string) => Promise<boolean>;
  removeIndexLocation: (path: string) => Promise<boolean>;
  setIndexLocationEnabled: (path: string, enabled: boolean) => Promise<void>;
  setIndexPaused: (paused: boolean) => Promise<void>;
  rebuildIndex: () => Promise<void>;
  clearIndex: () => Promise<void>;
  addGallerySource: (path: string) => Promise<boolean>;
  removeGallerySource: (path: string) => Promise<boolean>;
  reset: () => void;
}

let listenersBound = false;
const eventUnsubscribes: Array<() => void> = [];

function reportError(error: unknown, fallbackKey: MessageKey = "search.errors.generic"): void {
  const envelope = toErrorEnvelope(error);
  useToastStore.getState().pushError(envelope, t(fallbackKey));
}

export const useSearchStore = create<SearchState>((set, get) => ({
  initialized: false,
  indexStatus: null,
  indexProgress: null,
  recentSearches: [],
  smartFolders: [],
  gallerySources: [],
  indexVersion: 0,
  searchProgress: {},

  init: async () => {
    if (!get().initialized) set({ initialized: true });
    await Promise.all([
      get().loadIndexStatus(),
      get().loadSmartFolders(),
      get().loadRecentSearches(),
      get().loadGallerySources(),
    ]);
    if (listenersBound) return;
    listenersBound = true;
    eventUnsubscribes.push(
      subscribeIpcEvent<IndexProgressEvent>({
        tauriEvent: "index-progress",
        onPayload: (progress) => get().applyIndexProgress(progress),
      }),
    );
    eventUnsubscribes.push(
      subscribeIpcEvent<{ kind?: string }>({
        tauriEvent: "index-updated",
        mockEvent: "kestrel-mock-index-updated",
        onPayload: () => {
          get().bumpIndexVersion();
          void get().loadIndexStatus();
        },
      }),
    );
    eventUnsubscribes.push(
      subscribeIpcEvent<SearchProgressEvent>({
        tauriEvent: "search-progress",
        mockEvent: "kestrel-mock-search-progress",
        onPayload: (detail) => {
          if (detail) get().applySearchProgress(detail);
        },
      }),
    );
  },

  loadIndexStatus: async () => {
    try {
      const status = await api.getIndexStatus();
      set({ indexStatus: status, indexProgress: status.progress ?? get().indexProgress });
    } catch {
      // Keep previous status; the UI shows a retry affordance.
    }
  },

  loadSmartFolders: async () => {
    try {
      set({ smartFolders: await api.listSmartFolders() });
    } catch {
      // ignore
    }
  },

  loadRecentSearches: async () => {
    try {
      set({ recentSearches: await api.listRecentSearches() });
    } catch {
      // ignore
    }
  },

  loadGallerySources: async () => {
    try {
      set({ gallerySources: await api.getGallerySources() });
    } catch {
      // ignore
    }
  },

  bumpIndexVersion: () => set((state) => ({ indexVersion: state.indexVersion + 1 })),

  applyIndexProgress: (progress) => {
    set((state) => {
      const status = state.indexStatus;
      const indexing = !progress.done || progress.phase === "scanning";
      return {
        indexProgress: progress,
        indexStatus: status
          ? {
              ...status,
              indexing,
              progress,
              lastIndexedMs:
                progress.done && progress.phase === "done" ? Date.now() : status.lastIndexedMs,
            }
          : status,
      };
    });
    if (progress.done) {
      void get().loadIndexStatus();
      get().bumpIndexVersion();
    }
  },

  applySearchProgress: (event) => {
    set((state) => ({
      searchProgress: {
        ...state.searchProgress,
        [event.requestId]: event,
      },
    }));
  },

  clearSearchProgress: (requestId) => {
    set((state) => {
      if (!(requestId in state.searchProgress)) return state;
      const next = { ...state.searchProgress };
      delete next[requestId];
      return { searchProgress: next };
    });
  },

  saveSmartFolder: async (input) => {
    try {
      const folder = await api.saveSmartFolder(input);
      set({ smartFolders: await api.listSmartFolders() });
      return folder;
    } catch (error) {
      reportError(error, "search.errors.saveSmartFolder");
      return null;
    }
  },

  deleteSmartFolder: async (id) => {
    try {
      await api.deleteSmartFolder(id);
      set({ smartFolders: await api.listSmartFolders() });
      return true;
    } catch (error) {
      reportError(error, "search.errors.deleteSmartFolder");
      return false;
    }
  },

  duplicateSmartFolder: async (id) => {
    try {
      const folder = await api.duplicateSmartFolder(id);
      set({ smartFolders: await api.listSmartFolders() });
      return folder;
    } catch (error) {
      reportError(error, "search.errors.saveSmartFolder");
      return null;
    }
  },

  reorderSmartFolders: async (orderedIds) => {
    try {
      set({ smartFolders: await api.reorderSmartFolders(orderedIds) });
    } catch (error) {
      reportError(error, "search.errors.saveSmartFolder");
    }
  },

  exportSmartFolders: async () => {
    try {
      return await api.exportSmartFolders();
    } catch (error) {
      reportError(error, "search.errors.exportSmartFolders");
      return null;
    }
  },

  importSmartFolders: async () => {
    try {
      const result = await api.importSmartFolders();
      set({ smartFolders: result.smartFolders });
      return result;
    } catch (error) {
      reportError(error, "search.errors.importSmartFolders");
      return null;
    }
  },

  recordRecentSearch: async (query) => {
    try {
      set({ recentSearches: await api.recordRecentSearch(query) });
    } catch {
      // recent searches are best-effort
    }
  },

  removeRecentSearch: async (query) => {
    try {
      set({ recentSearches: await api.removeRecentSearch(query) });
    } catch (error) {
      reportError(error);
    }
  },

  clearRecentSearches: async () => {
    try {
      set({ recentSearches: await api.clearRecentSearches() });
    } catch (error) {
      reportError(error);
    }
  },

  addIndexLocation: async (path) => {
    try {
      const status = await api.addIndexLocation(path);
      set({ indexStatus: status });
      get().bumpIndexVersion();
      return true;
    } catch (error) {
      reportError(error, "search.errors.addLocation");
      return false;
    }
  },

  removeIndexLocation: async (path) => {
    try {
      const status = await api.removeIndexLocation(path);
      set({ indexStatus: status });
      get().bumpIndexVersion();
      return true;
    } catch (error) {
      reportError(error, "search.errors.removeLocation");
      return false;
    }
  },

  setIndexLocationEnabled: async (path, enabled) => {
    try {
      const status = await api.setIndexLocationEnabled(path, enabled);
      set({ indexStatus: status });
      get().bumpIndexVersion();
    } catch (error) {
      reportError(error, "search.errors.generic");
    }
  },

  setIndexPaused: async (paused) => {
    try {
      set({ indexStatus: await api.setIndexPaused(paused) });
    } catch (error) {
      reportError(error);
    }
  },

  rebuildIndex: async () => {
    try {
      const status = await api.rebuildIndex();
      set({ indexStatus: status });
      get().bumpIndexVersion();
    } catch (error) {
      reportError(error, "search.errors.rebuild");
    }
  },

  clearIndex: async () => {
    try {
      const status = await api.clearIndex();
      set({ indexStatus: status, indexProgress: null });
      get().bumpIndexVersion();
    } catch (error) {
      reportError(error, "search.errors.clear");
    }
  },

  addGallerySource: async (path) => {
    try {
      const sources = await api.addGallerySource(path);
      set({ gallerySources: sources });
      get().bumpIndexVersion();
      return true;
    } catch (error) {
      reportError(error, "search.errors.addGalleryFolder");
      return false;
    }
  },

  removeGallerySource: async (path) => {
    try {
      const sources = await api.removeGallerySource(path);
      set({ gallerySources: sources });
      get().bumpIndexVersion();
      return true;
    } catch (error) {
      reportError(error, "search.errors.removeGalleryFolder");
      return false;
    }
  },

  reset: () => {
    for (const unsubscribe of eventUnsubscribes.splice(0)) unsubscribe();
    listenersBound = false;
    set({
      initialized: false,
      indexStatus: null,
      indexProgress: null,
      recentSearches: [],
      smartFolders: [],
      gallerySources: [],
      indexVersion: 0,
      searchProgress: {},
    });
  },
}));
