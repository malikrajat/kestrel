// Lazy native icon/thumbnail resource cache with batching (Phase 3 items 3.02/3.03).
// Only components that actually render (virtualized rows/cells) request resources,
// keeping slow icon/thumbnail extraction off the listing critical path.

import { useEffect } from "react";
import { create } from "zustand";
import { isAppVisible, subscribeVisibility } from "@/lib/activity";
import { api } from "@/lib/ipc/client";
import type { Entry, IconOverlay } from "@/lib/ipc/types";

// Bounded in-memory caches: icons are tiny PNG data URLs, thumbnails are larger
// PNG data URLs (and decoded bitmaps on the webview side), so the thumbnail
// cache mirrors the Rust side's LRU cap instead of letting big folders grow the
// JS heap unchecked.
const MAX_ICON_ENTRIES = 2000;
const MAX_OVERLAY_ENTRIES = 2000;
const MAX_THUMB_ENTRIES = 600;
const BATCH_DELAY_MS = 12;

interface ResourceState {
  icons: Record<string, string | null>;
  thumbnails: Record<string, string | null>;
  overlays: Record<string, IconOverlay[] | null>;
}

export const useResourceStore = create<ResourceState>(() => ({
  icons: {},
  thumbnails: {},
  overlays: {},
}));

const pendingIconKeys = new Map<string, { path: string; size: number }>();
const pendingOverlayKeys = new Set<string>();
const pendingThumbRequests = new Map<string, { requestId: string; path: string; size: number }>();
let iconTimer: ReturnType<typeof setTimeout> | null = null;
let overlayTimer: ReturnType<typeof setTimeout> | null = null;
let thumbTimer: ReturnType<typeof setTimeout> | null = null;
let iconFlushScheduled = false;
let overlayFlushScheduled = false;
let thumbFlushScheduled = false;

function trimRecord<T>(record: Record<string, T>, maxEntries: number): Record<string, T> {
  const keys = Object.keys(record);
  if (keys.length <= maxEntries) return record;
  const removeCount = keys.length - maxEntries;
  const next = { ...record };
  for (let i = 0; i < removeCount; i += 1) {
    const key = keys[i];
    if (key !== undefined) delete next[key];
  }
  return next;
}

async function flushIcons(): Promise<void> {
  iconTimer = null;
  if (!isAppVisible()) return;
  if (iconFlushScheduled || pendingIconKeys.size === 0) return;
  iconFlushScheduled = true;
  const batch = [...pendingIconKeys.entries()];
  pendingIconKeys.clear();
  const bySize = new Map<number, { key: string; path: string }[]>();
  for (const [key, item] of batch) {
    const list = bySize.get(item.size);
    if (list) list.push({ key, path: item.path });
    else bySize.set(item.size, [{ key, path: item.path }]);
  }
  try {
    await Promise.all(
      [...bySize.entries()].map(async ([size, items]) => {
        let result: Record<string, string> = {};
        try {
          result = await api.getNativeIcons(
            items.map((item) => item.path),
            size,
          );
        } catch {
          result = {};
        }
        useResourceStore.setState((state) => {
          const icons = { ...state.icons };
          for (const item of items) {
            icons[item.key] = result[item.path] ?? null;
          }
          return { icons: trimRecord(icons, MAX_ICON_ENTRIES) };
        });
      }),
    );
  } finally {
    iconFlushScheduled = false;
    if (pendingIconKeys.size > 0) scheduleIconFlush();
  }
}

function scheduleIconFlush(): void {
  if (!isAppVisible() || iconFlushScheduled || iconTimer !== null) return;
  iconTimer = setTimeout(() => {
    void flushIcons();
  }, BATCH_DELAY_MS);
}

async function flushOverlays(): Promise<void> {
  overlayTimer = null;
  if (!isAppVisible()) return;
  if (overlayFlushScheduled || pendingOverlayKeys.size === 0) return;
  overlayFlushScheduled = true;
  const batch = [...pendingOverlayKeys].slice(0, 500);
  for (const path of batch) pendingOverlayKeys.delete(path);
  try {
    let result: Record<string, IconOverlay[]> = {};
    try {
      result = await api.getIconOverlays(batch);
    } catch {
      result = {};
    }
    useResourceStore.setState((state) => {
      const overlays = { ...state.overlays };
      for (const path of batch) {
        overlays[path] = result[path] ?? [];
      }
      return { overlays: trimRecord(overlays, MAX_OVERLAY_ENTRIES) };
    });
  } finally {
    overlayFlushScheduled = false;
    if (pendingOverlayKeys.size > 0) scheduleOverlayFlush();
  }
}

function scheduleOverlayFlush(): void {
  if (!isAppVisible() || overlayFlushScheduled || overlayTimer !== null) return;
  overlayTimer = setTimeout(() => {
    void flushOverlays();
  }, BATCH_DELAY_MS);
}

function requestOverlay(path: string): void {
  if (!path) return;
  const state = useResourceStore.getState();
  if (Object.hasOwn(state.overlays, path)) return;
  if (!pendingOverlayKeys.has(path)) {
    pendingOverlayKeys.add(path);
    scheduleOverlayFlush();
  }
}

function cancelPendingOverlay(path: string): void {
  if (!path) return;
  pendingOverlayKeys.delete(path);
}

async function flushThumbnails(): Promise<void> {
  thumbTimer = null;
  if (!isAppVisible()) return;
  if (thumbFlushScheduled || pendingThumbRequests.size === 0) return;
  thumbFlushScheduled = true;
  const batch = [...pendingThumbRequests.values()].slice(0, 80);
  for (const item of batch) pendingThumbRequests.delete(item.requestId);
  try {
    let result: Record<string, string> = {};
    try {
      result = await api.getThumbnails(batch);
    } catch {
      result = {};
    }
    useResourceStore.setState((state) => {
      const thumbnails = { ...state.thumbnails };
      for (const item of batch) {
        thumbnails[item.requestId] = result[item.requestId] ?? null;
      }
      return { thumbnails: trimRecord(thumbnails, MAX_THUMB_ENTRIES) };
    });
  } finally {
    thumbFlushScheduled = false;
    if (pendingThumbRequests.size > 0) scheduleThumbFlush();
  }
}

function scheduleThumbFlush(): void {
  if (!isAppVisible() || thumbFlushScheduled || thumbTimer !== null) return;
  thumbTimer = setTimeout(() => {
    void flushThumbnails();
  }, BATCH_DELAY_MS);
}

// Resume queued icon/thumbnail/overlay requests only when the window becomes
// visible again; while hidden the flush timers are never scheduled.
subscribeVisibility((visible) => {
  if (!visible) return;
  if (pendingIconKeys.size > 0) scheduleIconFlush();
  if (pendingOverlayKeys.size > 0) scheduleOverlayFlush();
  if (pendingThumbRequests.size > 0) scheduleThumbFlush();
});

export function iconCacheKey(path: string, size: number): string {
  return `${size}|${path}`;
}

export function iconRequestSize(px: number, dpr = 1): number {
  const scaled = Math.round(px * Math.max(1, Math.min(2, dpr)));
  return Math.max(16, Math.min(256, scaled));
}

export function requestIcon(path: string, size: number): void {
  if (!path) return;
  const key = iconCacheKey(path, size);
  const state = useResourceStore.getState();
  if (Object.hasOwn(state.icons, key)) return;
  if (!pendingIconKeys.has(key)) {
    pendingIconKeys.set(key, { path, size });
    scheduleIconFlush();
  }
}

/** Cancels a queued icon request that has not been flushed yet (scroll/unmount). */
export function cancelPendingIcon(path: string, size: number): void {
  if (!path) return;
  pendingIconKeys.delete(iconCacheKey(path, size));
}

export function thumbnailRequestId(entry: Entry, size: number): string {
  return `${entry.id}|${size}|${entry.modifiedMs ?? 0}|${entry.size ?? 0}`;
}

export function requestThumbnail(entry: Entry, size: number): string {
  const requestId = thumbnailRequestId(entry, size);
  const state = useResourceStore.getState();
  if (Object.hasOwn(state.thumbnails, requestId)) return requestId;
  if (!pendingThumbRequests.has(requestId)) {
    pendingThumbRequests.set(requestId, { requestId, path: entry.id, size });
    scheduleThumbFlush();
  }
  return requestId;
}

/** Cancels a queued thumbnail request that has not been flushed yet. */
export function cancelPendingThumbnail(requestId: string): void {
  pendingThumbRequests.delete(requestId);
}

/** Drops cached thumbnails (and overlays) for a path (watcher-driven invalidation). */
export function invalidateThumbnailPath(path: string): void {
  useResourceStore.setState((state) => {
    const thumbnails: Record<string, string | null> = {};
    const prefix = `${path}|`;
    for (const [key, value] of Object.entries(state.thumbnails)) {
      if (!key.startsWith(prefix)) thumbnails[key] = value;
    }
    let overlays = state.overlays;
    if (Object.hasOwn(overlays, path)) {
      overlays = { ...overlays };
      delete overlays[path];
    }
    return { thumbnails, overlays };
  });
}

export function resetResourceState(): void {
  pendingIconKeys.clear();
  pendingOverlayKeys.clear();
  pendingThumbRequests.clear();
  if (iconTimer !== null) clearTimeout(iconTimer);
  if (overlayTimer !== null) clearTimeout(overlayTimer);
  if (thumbTimer !== null) clearTimeout(thumbTimer);
  iconTimer = null;
  overlayTimer = null;
  thumbTimer = null;
  useResourceStore.setState({ icons: {}, thumbnails: {}, overlays: {} });
}

export function useNativeIconUrl(
  path: string | null | undefined,
  size: number,
  enabled = true,
): string | null {
  const key = path ? iconCacheKey(path, size) : "";
  const url = useResourceStore((state) => (key ? state.icons[key] : undefined));
  useEffect(() => {
    if (!enabled || !path) return;
    requestIcon(path, size);
    return () => cancelPendingIcon(path, size);
  }, [enabled, path, size]);
  return url ?? null;
}

export function useThumbnailUrl(
  entry: Entry | null,
  size: number,
  enabled: boolean,
): string | null {
  const requestId = entry && enabled ? thumbnailRequestId(entry, size) : "";
  const url = useResourceStore((state) => (requestId ? state.thumbnails[requestId] : undefined));
  useEffect(() => {
    if (!entry || !enabled) return;
    const id = requestThumbnail(entry, size);
    return () => cancelPendingThumbnail(id);
  }, [entry, enabled, size]);
  return url ?? null;
}

/** True once a request has resolved (success or failure). */
export function useThumbnailResolved(entry: Entry | null, size: number, enabled: boolean): boolean {
  const requestId = entry && enabled ? thumbnailRequestId(entry, size) : "";
  return useResourceStore((state) => {
    if (!requestId) return true;
    return Object.hasOwn(state.thumbnails, requestId);
  });
}

/** Shell overlay badges (shortcut/sync/shared/offline/cloud/read-only) for a path. */
export function useEntryOverlays(path: string | null | undefined, enabled = true): IconOverlay[] {
  const overlays = useResourceStore((state) =>
    path && Object.hasOwn(state.overlays, path) ? state.overlays[path] : null,
  );
  useEffect(() => {
    if (!enabled || !path) return;
    requestOverlay(path);
    return () => cancelPendingOverlay(path);
  }, [enabled, path]);
  return overlays ?? [];
}
