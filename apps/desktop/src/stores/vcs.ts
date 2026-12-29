// Read-only Git working-copy context cache keyed by local folder path.
// The backend scans `.git/HEAD`, operation markers and `.git/index` directly;
// nothing here executes `git` or writes to the repository.

import { create } from "zustand";
import { api } from "@/lib/ipc/client";
import type { VcsContext } from "@/lib/ipc/types";

const FRESH_MS = 4_000;
const requestIds = new Map<string, number>();
const loadedAt = new Map<string, number>();

function looksLikeWindows(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

/** Cache key for a local folder path (case-insensitive on Windows). */
export function vcsCacheKey(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return looksLikeWindows() ? trimmed.toLowerCase() : trimmed;
}

interface VcsState {
  contexts: Record<string, VcsContext | null>;
  loading: Record<string, boolean>;
  /** Refreshes the context for `path`; returns the latest cached value. */
  refresh: (path: string, force?: boolean) => Promise<VcsContext | null>;
  /** Drops cached contexts (one path or all when omitted). */
  invalidate: (path?: string) => void;
  reset: () => void;
}

export const useVcsStore = create<VcsState>((set, get) => ({
  contexts: {},
  loading: {},

  refresh: async (path, force = false) => {
    const key = vcsCacheKey(path);
    const current = get().contexts[key];
    if (!force && key in get().contexts && Date.now() - (loadedAt.get(key) ?? 0) < FRESH_MS) {
      return current ?? null;
    }
    const requestId = (requestIds.get(key) ?? 0) + 1;
    requestIds.set(key, requestId);
    set((state) => ({ loading: { ...state.loading, [key]: true } }));
    try {
      const context = await api.getVcsContext(path);
      if (requestIds.get(key) !== requestId) {
        return get().contexts[key] ?? null;
      }
      loadedAt.set(key, Date.now());
      set((state) => ({
        contexts: { ...state.contexts, [key]: context },
        loading: { ...state.loading, [key]: false },
      }));
      return context;
    } catch {
      // Working-copy context is optional; plain folders and unsupported
      // repositories simply show no bar. Never interrupt browsing with a toast.
      if (requestIds.get(key) === requestId) {
        loadedAt.set(key, Date.now());
        set((state) => ({
          contexts: { ...state.contexts, [key]: null },
          loading: { ...state.loading, [key]: false },
        }));
      }
      return null;
    }
  },

  invalidate: (path) => {
    if (path === undefined) {
      loadedAt.clear();
      set({ contexts: {}, loading: {} });
      return;
    }
    const key = vcsCacheKey(path);
    loadedAt.delete(key);
    set((state) => {
      const contexts = { ...state.contexts };
      delete contexts[key];
      return { contexts };
    });
  },

  reset: () => {
    loadedAt.clear();
    requestIds.clear();
    set({ contexts: {}, loading: {} });
  },
}));
