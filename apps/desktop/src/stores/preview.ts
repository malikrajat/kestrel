// Phase 7 preview store: debounced/cancellable preview slots, memory cache,
// Quick Look overlay state, rotation undo stack and cache invalidation.

import { create } from "zustand";
import { t } from "@/i18n";
import { isAppVisible } from "@/lib/activity";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  Entry,
  PreviewDocument,
  RotateDirection,
  RotateImageResult,
  RotateMode,
} from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

export interface PreviewTarget {
  path: string;
  modifiedMs?: number;
  size?: number;
}

export interface PreviewSlotState {
  key: string;
  target: PreviewTarget;
  status: "loading" | "ready" | "error";
  document: PreviewDocument | null;
  error: string | null;
  requestId: string | null;
}

export interface RotateUndoEntry {
  undoId: string;
  path: string;
  direction: RotateDirection;
}

interface PreviewState {
  cache: Record<string, PreviewDocument>;
  slots: Record<string, PreviewSlotState>;
  quickLookOpen: boolean;
  quickLookFullscreen: boolean;
  quickLookSlideshow: boolean;
  quickLookMode: "single" | "index";
  quickLookTabId: string | null;
  quickLookVirtualEntries: Entry[] | null;
  quickLookVirtualActiveId: string | null;
  quickLookReturnFocus: HTMLElement | null;
  rotateUndoStack: RotateUndoEntry[];
  rotatingPaths: string[];
  requestPreview: (
    slot: string,
    target: PreviewTarget,
    options?: { debounceMs?: number; force?: boolean; enabled?: boolean },
  ) => void;
  clearSlot: (slot: string) => void;
  loadPreview: (target: PreviewTarget) => Promise<PreviewDocument | null>;
  prefetchPreview: (target: PreviewTarget) => void;
  /** Cancels queued/in-flight neighbor prefetch work (used when hidden). */
  suspendBackgroundWork: () => void;
  invalidatePath: (path: string) => void;
  clearCache: () => void;
  openQuickLook: (tabId?: string) => void;
  openQuickLookVirtual: (entries: Entry[], activeId?: string | null) => void;
  setQuickLookVirtualActive: (id: string) => void;
  closeQuickLook: () => void;
  toggleQuickLook: (tabId?: string) => void;
  setQuickLookFullscreen: (fullscreen: boolean) => void;
  toggleQuickLookFullscreen: () => void;
  setQuickLookSlideshow: (enabled: boolean) => void;
  showQuickLookDetail: () => void;
  rotateImage: (
    path: string,
    direction: RotateDirection,
    mode?: RotateMode,
  ) => Promise<RotateImageResult | null>;
  undoLastRotate: () => Promise<boolean>;
}

const MAX_PREVIEW_CACHE_ENTRIES = 96;
/** Byte budget for retained preview payloads (base64 images/PDFs dominate). */
const MAX_PREVIEW_CACHE_BYTES = 32 * 1024 * 1024;
/** Single documents above this size are shown but never retained. */
const MAX_SINGLE_PREVIEW_CACHE_BYTES = 12 * 1024 * 1024;
const MAX_PREFETCH_ENTRIES = 6;

let requestCounter = 0;
const slotTokens = new Map<string, number>();
const slotTimers = new Map<string, ReturnType<typeof setTimeout>>();
const prefetchInflight = new Map<string, string>();
const prefetchOrder: string[] = [];
const cacheOrder: string[] = [];
const cacheEntryBytes = new Map<string, number>();

export function previewKey(target: PreviewTarget): string {
  return `${target.path}|${target.modifiedMs ?? 0}|${target.size ?? 0}`;
}

/** Estimates retained heap bytes of a preview document (strings count 2x). */
function estimatePreviewBytes(value: unknown): number {
  let total = 0;
  let steps = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0 && steps < 50000) {
    steps += 1;
    const current = stack.pop();
    if (typeof current === "string") {
      total += current.length * 2 + 16;
      continue;
    }
    if (typeof current !== "object" || current === null) continue;
    total += 32;
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    for (const item of Object.values(current as Record<string, unknown>)) stack.push(item);
  }
  return total;
}

function pruneCacheOrder(cache: Record<string, PreviewDocument>): void {
  for (let index = cacheOrder.length - 1; index >= 0; index -= 1) {
    const key = cacheOrder[index];
    if (key === undefined) continue;
    if (!(key in cache)) {
      cacheOrder.splice(index, 1);
      cacheEntryBytes.delete(key);
    }
  }
}

/**
 * Inserts a document into the LRU preview cache with both entry-count and byte
 * limits. Oversized documents are returned to the active slot without being
 * retained, and the oldest entries are evicted first.
 */
function cacheDocument(
  cache: Record<string, PreviewDocument>,
  key: string,
  document: PreviewDocument,
): Record<string, PreviewDocument> {
  const bytes = estimatePreviewBytes(document);
  if (bytes > MAX_SINGLE_PREVIEW_CACHE_BYTES) return cache;
  const next = { ...cache, [key]: document };
  const existingIndex = cacheOrder.indexOf(key);
  if (existingIndex >= 0) cacheOrder.splice(existingIndex, 1);
  cacheOrder.push(key);
  cacheEntryBytes.set(key, bytes);
  let totalBytes = 0;
  for (const item of cacheOrder) totalBytes += cacheEntryBytes.get(item) ?? 0;
  while (
    cacheOrder.length > 1 &&
    (cacheOrder.length > MAX_PREVIEW_CACHE_ENTRIES || totalBytes > MAX_PREVIEW_CACHE_BYTES)
  ) {
    const oldest = cacheOrder.shift();
    if (oldest === undefined) break;
    totalBytes -= cacheEntryBytes.get(oldest) ?? 0;
    cacheEntryBytes.delete(oldest);
    delete next[oldest];
  }
  return next;
}

function clearCacheTracking(): void {
  cacheOrder.length = 0;
  cacheEntryBytes.clear();
}

const initialPreviewState = {
  cache: {} as Record<string, PreviewDocument>,
  slots: {} as Record<string, PreviewSlotState>,
  quickLookOpen: false,
  quickLookFullscreen: false,
  quickLookSlideshow: false,
  quickLookMode: "single" as const,
  quickLookTabId: null as string | null,
  quickLookVirtualEntries: null as Entry[] | null,
  quickLookVirtualActiveId: null as string | null,
  quickLookReturnFocus: null as HTMLElement | null,
  rotateUndoStack: [] as RotateUndoEntry[],
  rotatingPaths: [] as string[],
};

export const usePreviewStore = create<PreviewState>((set, get) => {
  const cancelSlotRequest = (slot: string) => {
    const token = (slotTokens.get(slot) ?? 0) + 1;
    slotTokens.set(slot, token);
    const timer = slotTimers.get(slot);
    if (timer) clearTimeout(timer);
    slotTimers.delete(slot);
    const existing = get().slots[slot];
    if (existing?.requestId) {
      void api.cancelPreview(existing.requestId).catch(() => {});
    }
  };

  const refreshSlotsForPath = (path: string) => {
    const entries = Object.entries(get().slots);
    for (const [slot, entry] of entries) {
      if (entry && entry.target.path === path) {
        get().requestPreview(slot, entry.target, { force: true });
      }
    }
  };

  const refreshAfterFileChange = (path: string) => {
    get().invalidatePath(path);
    refreshSlotsForPath(path);
    void useBrowserStore.getState().refreshAllTabs();
  };

  return {
    ...initialPreviewState,

    requestPreview: (slot, target, options) => {
      const enabled = options?.enabled !== false;
      if (!enabled) {
        cancelSlotRequest(slot);
        set((state) => {
          const slots = { ...state.slots };
          delete slots[slot];
          return { slots };
        });
        return;
      }
      const key = previewKey(target);
      const debounceMs = options?.debounceMs ?? 0;
      const force = options?.force === true;
      if (!force) {
        const cached = get().cache[key];
        if (cached) {
          cancelSlotRequest(slot);
          set((state) => ({
            slots: {
              ...state.slots,
              [slot]: {
                key,
                target,
                status: "ready",
                document: cached,
                error: null,
                requestId: null,
              },
            },
          }));
          return;
        }
        const existing = get().slots[slot];
        if (existing && existing.key === key && existing.status !== "error") {
          // Same target: keep the in-flight or ready result.
          return;
        }
      }
      cancelSlotRequest(slot);
      const token = (slotTokens.get(slot) ?? 0) + 1;
      slotTokens.set(slot, token);
      set((state) => ({
        slots: {
          ...state.slots,
          [slot]: {
            key,
            target,
            status: "loading",
            document: null,
            error: null,
            requestId: null,
          },
        },
      }));
      const start = () => {
        slotTimers.delete(slot);
        if (slotTokens.get(slot) !== token) return;
        const requestId = `preview-${slot}-${Date.now()}-${++requestCounter}`;
        set((state) => {
          const current = state.slots[slot];
          if (!current || current.key !== key || slotTokens.get(slot) !== token) return state;
          return {
            slots: {
              ...state.slots,
              [slot]: { ...current, requestId },
            },
          };
        });
        api
          .getPreview(requestId, target.path)
          .then((document) => {
            if (slotTokens.get(slot) !== token) return;
            if (document.status === "cancelled") return;
            set((state) => ({
              cache: cacheDocument(state.cache, key, document),
              slots: {
                ...state.slots,
                [slot]: {
                  key,
                  target,
                  status: "ready",
                  document,
                  error: null,
                  requestId: null,
                },
              },
            }));
          })
          .catch((reason) => {
            if (slotTokens.get(slot) !== token) return;
            const envelope = toErrorEnvelope(reason);
            if (envelope.code === "CANCELLED") return;
            set((state) => ({
              slots: {
                ...state.slots,
                [slot]: {
                  key,
                  target,
                  status: "error",
                  document: null,
                  error: envelope.message,
                  requestId: null,
                },
              },
            }));
          });
      };
      if (debounceMs > 0) {
        const timer = setTimeout(start, debounceMs);
        slotTimers.set(slot, timer);
      } else {
        start();
      }
    },

    clearSlot: (slot) => {
      cancelSlotRequest(slot);
      set((state) => {
        if (!(slot in state.slots)) return state;
        const slots = { ...state.slots };
        delete slots[slot];
        return { slots };
      });
    },

    loadPreview: async (target) => {
      const key = previewKey(target);
      const cached = get().cache[key];
      if (cached) return cached;
      const existing = prefetchInflight.get(key);
      if (existing) {
        try {
          const doc = await api.getPreview(existing, target.path);
          if (doc.status !== "cancelled") {
            set((state) => ({ cache: cacheDocument(state.cache, key, doc) }));
            return doc;
          }
        } catch {
          // fall through to a fresh request
        }
      }
      const requestId = `preview-load-${Date.now()}-${++requestCounter}`;
      try {
        const doc = await api.getPreview(requestId, target.path);
        if (doc.status !== "cancelled") {
          set((state) => ({ cache: cacheDocument(state.cache, key, doc) }));
        }
        return doc;
      } catch {
        return null;
      }
    },

    prefetchPreview: (target) => {
      // Never spend CPU/disk/network prefetching while the window is hidden.
      if (!isAppVisible()) return;
      const key = previewKey(target);
      const state = get();
      if (state.cache[key] || prefetchInflight.has(key)) return;
      if (prefetchInflight.size >= MAX_PREFETCH_ENTRIES) {
        const oldest = prefetchOrder.shift();
        if (oldest) {
          const oldRequest = prefetchInflight.get(oldest);
          prefetchInflight.delete(oldest);
          if (oldRequest) void api.cancelPreview(oldRequest).catch(() => {});
        }
      }
      const requestId = `preview-prefetch-${Date.now()}-${++requestCounter}`;
      prefetchInflight.set(key, requestId);
      prefetchOrder.push(key);
      void api
        .getPreview(requestId, target.path)
        .then((doc) => {
          if (prefetchInflight.get(key) !== requestId) return;
          prefetchInflight.delete(key);
          const index = prefetchOrder.indexOf(key);
          if (index >= 0) prefetchOrder.splice(index, 1);
          if (doc.status === "cancelled") return;
          set((current) => ({
            cache: cacheDocument(current.cache, key, doc),
          }));
        })
        .catch(() => {
          if (prefetchInflight.get(key) === requestId) prefetchInflight.delete(key);
        });
    },

    suspendBackgroundWork: () => {
      for (const requestId of prefetchInflight.values()) {
        void api.cancelPreview(requestId).catch(() => {});
      }
      prefetchInflight.clear();
      prefetchOrder.length = 0;
    },

    invalidatePath: (path) => {
      const prefix = `${path}|`;
      set((state) => {
        const cache: Record<string, PreviewDocument> = {};
        for (const [key, value] of Object.entries(state.cache)) {
          if (!key.startsWith(prefix)) cache[key] = value;
        }
        pruneCacheOrder(cache);
        return { cache };
      });
      for (const requestId of prefetchInflight.values()) {
        void api.cancelPreview(requestId).catch(() => {});
      }
      prefetchInflight.clear();
    },

    clearCache: () => {
      for (const requestId of prefetchInflight.values()) {
        void api.cancelPreview(requestId).catch(() => {});
      }
      prefetchInflight.clear();
      clearCacheTracking();
      set({ cache: {} });
    },

    openQuickLook: (tabId) => {
      const settings = useSettingsStore.getState().settings;
      if (settings && !settings.preview.quickLookEnabled) return;
      const browser = useBrowserStore.getState();
      const targetTabId = tabId ?? browser.activeTabId;
      const tab = browser.tabs.find((item) => item.id === targetTabId);
      if (!tab) return;
      if (tab.selection.length === 0 && !tab.activeId) return;
      if (tab.location.provider === "trash") return;
      const returnFocus =
        typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
      const count = tab.selection.length || (tab.activeId ? 1 : 0);
      set({
        quickLookOpen: true,
        quickLookFullscreen: false,
        quickLookSlideshow: false,
        quickLookMode: count > 1 ? "index" : "single",
        quickLookTabId: tab.id,
        quickLookVirtualEntries: null,
        quickLookVirtualActiveId: null,
        quickLookReturnFocus: returnFocus,
      });
    },

    openQuickLookVirtual: (entries, activeId) => {
      const settings = useSettingsStore.getState().settings;
      if (settings && !settings.preview.quickLookEnabled) return;
      const list = entries.filter((entry) => !entry.missing);
      const first = list[0];
      if (!first) return;
      const active = activeId && list.some((entry) => entry.id === activeId) ? activeId : first.id;
      const returnFocus =
        typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
      set({
        quickLookOpen: true,
        quickLookFullscreen: false,
        quickLookSlideshow: false,
        quickLookMode: "single",
        quickLookTabId: null,
        quickLookVirtualEntries: list,
        quickLookVirtualActiveId: active,
        quickLookReturnFocus: returnFocus,
      });
    },

    setQuickLookVirtualActive: (id) => {
      if (get().quickLookVirtualEntries?.some((entry) => entry.id === id)) {
        set({ quickLookVirtualActiveId: id });
      }
    },

    closeQuickLook: () => {
      const returnFocus = get().quickLookReturnFocus;
      set({
        quickLookOpen: false,
        quickLookFullscreen: false,
        quickLookSlideshow: false,
        quickLookMode: "single",
        quickLookTabId: null,
        quickLookVirtualEntries: null,
        quickLookVirtualActiveId: null,
        quickLookReturnFocus: null,
      });
      if (returnFocus && typeof returnFocus.focus === "function") {
        setTimeout(() => {
          try {
            returnFocus.focus({ preventScroll: true });
          } catch {
            // element may have been removed after navigation
          }
        }, 0);
      }
    },

    toggleQuickLook: (tabId) => {
      if (get().quickLookOpen) {
        get().closeQuickLook();
      } else {
        get().openQuickLook(tabId);
      }
    },

    setQuickLookFullscreen: (fullscreen) => {
      if (!get().quickLookOpen) return;
      set({ quickLookFullscreen: fullscreen });
    },

    toggleQuickLookFullscreen: () => {
      if (!get().quickLookOpen) {
        const settings = useSettingsStore.getState().settings;
        if (settings && !settings.preview.quickLookEnabled) return;
        get().openQuickLook();
        if (get().quickLookOpen) set({ quickLookFullscreen: true });
        return;
      }
      set((state) => ({ quickLookFullscreen: !state.quickLookFullscreen }));
    },

    setQuickLookSlideshow: (enabled) => {
      if (!get().quickLookOpen) return;
      set({
        quickLookSlideshow: enabled,
        ...(enabled ? { quickLookMode: "single" as const } : {}),
      });
    },

    showQuickLookDetail: () => {
      set({ quickLookMode: "single", quickLookSlideshow: false });
    },

    rotateImage: async (path, direction, mode = "overwrite") => {
      if (get().rotatingPaths.includes(path)) return null;
      set((state) => ({ rotatingPaths: [...state.rotatingPaths, path] }));
      try {
        const result = await api.rotateImage(path, direction, mode);
        if (result.undoId && result.mode === "overwrite") {
          set((state) => ({
            rotateUndoStack: [
              ...state.rotateUndoStack.slice(-19),
              { undoId: result.undoId as string, path: result.originalPath, direction },
            ],
          }));
        }
        refreshAfterFileChange(result.originalPath);
        if (result.path !== result.originalPath) {
          get().invalidatePath(result.path);
        }
        return result;
      } catch (reason) {
        useToastStore
          .getState()
          .pushError(toErrorEnvelope(reason), t("preview.errors.rotateFailed"));
        return null;
      } finally {
        set((state) => ({
          rotatingPaths: state.rotatingPaths.filter((item) => item !== path),
        }));
      }
    },

    undoLastRotate: async () => {
      const stack = get().rotateUndoStack;
      const entry = stack[stack.length - 1];
      if (!entry) return false;
      try {
        const result = await api.undoRotateImage(entry.undoId);
        set((state) => ({
          rotateUndoStack: state.rotateUndoStack.filter((item) => item.undoId !== entry.undoId),
        }));
        refreshAfterFileChange(result.path);
        return true;
      } catch (reason) {
        useToastStore
          .getState()
          .pushError(toErrorEnvelope(reason), t("preview.errors.undoRotateFailed"));
        return false;
      }
    },
  };
});

export function resetPreviewState(): void {
  for (const timer of slotTimers.values()) clearTimeout(timer);
  slotTimers.clear();
  slotTokens.clear();
  prefetchInflight.clear();
  prefetchOrder.length = 0;
  clearCacheTracking();
  requestCounter = 0;
  usePreviewStore.setState({ ...initialPreviewState });
}

export function cancelQuickLookSlot(): void {
  usePreviewStore.getState().clearSlot("quicklook");
  usePreviewStore.getState().clearSlot("quicklook-prefetch");
}
