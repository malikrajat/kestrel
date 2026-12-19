import { useEffect } from "react";
import type { Entry, PreviewDocument } from "@/lib/ipc/types";
import { type PreviewTarget, previewKey, usePreviewStore } from "@/stores/preview";

export interface PreviewViewState {
  status: "idle" | "loading" | "ready" | "error";
  document: PreviewDocument | null;
  error: string | null;
  key: string | null;
}

export function previewTargetForEntry(entry: Entry): PreviewTarget {
  return { path: entry.id, modifiedMs: entry.modifiedMs, size: entry.size };
}

/**
 * Debounced/cancellable preview request bound to a named slot. Rapid target
 * changes cancel the previous request (backend + stale-response drop).
 */
export function usePreviewDocument(
  slot: string,
  target: PreviewTarget | null,
  options: { debounceMs?: number; enabled?: boolean } = {},
): PreviewViewState {
  const enabled = options.enabled !== false;
  const debounceMs = options.debounceMs ?? 0;
  const key = target ? previewKey(target) : null;
  const slotState = usePreviewStore((state) => state.slots[slot]);
  const cached = usePreviewStore((state) => (key ? state.cache[key] : undefined));

  const path = target?.path ?? null;
  const modifiedMs = target?.modifiedMs ?? 0;
  const size = target?.size ?? 0;

  useEffect(() => {
    if (!path || !enabled) {
      usePreviewStore.getState().clearSlot(slot);
      return;
    }
    const effectTarget: PreviewTarget = { path, modifiedMs, size };
    usePreviewStore.getState().requestPreview(slot, effectTarget, { debounceMs, enabled: true });
    return () => {
      usePreviewStore.getState().clearSlot(slot);
    };
  }, [slot, path, modifiedMs, size, debounceMs, enabled]);

  if (!target || !enabled) {
    return { status: "idle", document: null, error: null, key: null };
  }
  const current = slotState && slotState.key === key ? slotState : null;
  if (current) {
    return {
      status: current.status,
      document: current.document ?? (key ? (cached ?? null) : null),
      error: current.error,
      key,
    };
  }
  if (cached) {
    return { status: "ready", document: cached, error: null, key };
  }
  return { status: "loading", document: null, error: null, key };
}
