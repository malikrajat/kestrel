// File clipboard store (Phase 4, items 4.05/4.06/4.15).
// Coordinates app-internal cut/copy state with the OS clipboard so files copied
// in Explorer/Nautilus/Dolphin paste here and vice versa.

import { useMemo } from "react";
import { create } from "zustand";
import { announceGlobal } from "@/components/a11y/LiveRegion";
import { t } from "@/i18n";
import { parseArchiveEntryId } from "@/lib/archivePath";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { ClipboardPayload, Entry } from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { startOperation } from "@/stores/operations";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

export type ClipboardMode = "copy" | "cut";

interface ClipboardState {
  mode: ClipboardMode | null;
  paths: string[];
  internal: string | null;
  hasFiles: boolean;
  lastWrittenSignature: string;
  copy: (tabId: string, entries: Entry[]) => Promise<boolean>;
  cut: (tabId: string, entries: Entry[]) => Promise<boolean>;
  paste: (
    tabId: string,
    targetFolder?: string | null,
    options?: { move?: boolean },
  ) => Promise<boolean>;
  copyNames: (entries: Entry[]) => Promise<void>;
  refreshFromOs: (options?: { force?: boolean }) => Promise<void>;
  clearCut: () => void;
  clear: () => void;
}

function signature(payload: ClipboardPayload): string {
  return `${payload.cut ? "cut" : "copy"}:${payload.paths.join("\n")}`;
}

interface ArchiveClipboardInternal {
  mode: "archive";
  archive: string;
  entries: string[];
}

function parseInternal(internal: string | null): ArchiveClipboardInternal | null {
  if (!internal) return null;
  try {
    const parsed = JSON.parse(internal) as Partial<ArchiveClipboardInternal>;
    if (
      parsed.mode === "archive" &&
      typeof parsed.archive === "string" &&
      Array.isArray(parsed.entries)
    ) {
      return {
        mode: "archive",
        archive: parsed.archive,
        entries: parsed.entries.filter((item): item is string => typeof item === "string"),
      };
    }
  } catch {
    // non-JSON internal payloads belong to local clipboard entries
  }
  return null;
}

export const useClipboardStore = create<ClipboardState>((set, get) => {
  const write = async (mode: ClipboardMode, entries: Entry[]): Promise<boolean> => {
    const archiveEntries = entries.filter(
      (entry) => entry.location.provider === "archive" && entry.id,
    );
    if (archiveEntries.length > 0) {
      const parsedEntries = archiveEntries
        .map((entry) => parseArchiveEntryId(entry.id))
        .filter((parsed): parsed is { locationPath: string; inner: string } => parsed !== null);
      const first = parsedEntries[0];
      if (!first) return false;
      const internal: ArchiveClipboardInternal = {
        mode: "archive",
        archive: first.locationPath,
        entries: parsedEntries.map((item) => item.inner),
      };
      const payload: ClipboardPayload = {
        paths: archiveEntries.map((entry) => entry.id),
        cut: false,
        internal: JSON.stringify(internal),
      };
      set({
        mode: "copy",
        paths: payload.paths,
        internal: payload.internal ?? null,
        hasFiles: true,
        lastWrittenSignature: signature(payload),
      });
      announceGlobal(t("browser.clipboard.copyCount", { count: archiveEntries.length }));
      return true;
    }
    const local = entries.filter((entry) => entry.location.provider === "local" && entry.id);
    if (local.length === 0) return false;
    const payload: ClipboardPayload = {
      paths: local.map((entry) => entry.id),
      cut: mode === "cut",
      internal: JSON.stringify({
        mode,
        paths: local.map((entry) => ({ path: entry.id, kind: entry.kind })),
      }),
    };
    const sig = signature(payload);
    set({
      mode,
      paths: payload.paths,
      internal: payload.internal ?? null,
      hasFiles: payload.paths.length > 0,
      lastWrittenSignature: sig,
    });
    try {
      await api.setClipboardFiles(payload);
    } catch (error) {
      useToastStore
        .getState()
        .pushError(toErrorEnvelope(error), t("browser.clipboard.writeFailed"));
      return false;
    }
    const message =
      mode === "cut"
        ? t("browser.clipboard.cutCount", { count: payload.paths.length })
        : t("browser.clipboard.copyCount", { count: payload.paths.length });
    announceGlobal(message);
    return true;
  };

  return {
    mode: null,
    paths: [],
    internal: null,
    hasFiles: false,
    lastWrittenSignature: "",

    copy: async (_tabId, entries) => write("copy", entries),
    cut: async (_tabId, entries) => write("cut", entries),

    refreshFromOs: async (options) => {
      try {
        if (parseInternal(get().internal)) {
          // Archive entries live only in our in-memory clipboard; do not let an
          // unrelated OS clipboard overwrite the virtual copy operation.
          return;
        }
        const payload = await api.getClipboardFiles();
        const sig = signature(payload);
        const current = get();
        if (!options?.force && sig === current.lastWrittenSignature) return;
        const hasFiles = payload.paths.length > 0 || Boolean(payload.internal);
        set({
          mode: hasFiles ? (payload.cut ? "cut" : "copy") : null,
          paths: payload.paths,
          internal: payload.internal ?? null,
          hasFiles,
          lastWrittenSignature: sig,
        });
      } catch {
        // Clipboard may be temporarily unavailable; keep existing state.
      }
    },

    paste: async (tabId, targetFolder, options) => {
      const state = useBrowserStore.getState();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (tab?.location.provider !== "local") return false;
      // Adopt external clipboard changes before pasting (archive virtual clips
      // are kept in memory and are not affected by OS clipboard contents).
      const before = get();
      const archiveClip = parseInternal(before.internal);
      if (!archiveClip) await get().refreshFromOs();
      const current = get();
      if (!current.hasFiles || current.paths.length === 0) return false;
      const destination = targetFolder ?? tab.location.path;
      if (archiveClip) {
        if (archiveClip.entries.length === 0) return false;
        const settings = useSettingsStore.getState().settings;
        const job = await startOperation({
          kind: "extract",
          sources: [],
          archive: archiveClip.archive,
          entries: archiveClip.entries,
          destination,
          preserveTimestamps: settings?.operations.preserveTimestamps ?? true,
        });
        return Boolean(job);
      }
      const moveMode = current.mode === "cut" || options?.move === true;
      const kind = moveMode ? "move" : "copy";
      const settings = useSettingsStore.getState().settings;
      const job = await startOperation({
        kind,
        sources: current.paths,
        destination,
        preserveTimestamps: settings?.operations.preserveTimestamps ?? true,
        verifyCopy: settings?.operations.verifyCopy ?? false,
      });
      if (!job) return false;
      if (moveMode) {
        // Cut items are consumed once the move is accepted by the engine;
        // keep copy clips reusable for repeated pastes.
        const empty: ClipboardPayload = { paths: [], cut: false, internal: null };
        set({
          mode: null,
          paths: [],
          internal: null,
          hasFiles: false,
          lastWrittenSignature: signature(empty),
        });
        void api.setClipboardFiles(empty).catch(() => {});
      }
      return true;
    },

    copyNames: async (entries) => {
      if (entries.length === 0) return;
      const text = entries.map((entry) => entry.name).join("\n");
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Clipboard API can be unavailable in jsdom/headless contexts.
      }
      const title =
        entries.length > 1
          ? t("browser.clipboard.copiedNames", { count: entries.length })
          : t("browser.clipboard.copiedName");
      useToastStore.getState().push({ title, tone: "success", durationMs: 2500 });
      announceGlobal(title);
    },

    clearCut: () => {
      if (get().mode !== "cut") return;
      set({ mode: null, paths: [], internal: null, hasFiles: false, lastWrittenSignature: "" });
    },

    clear: () =>
      set({
        mode: null,
        paths: [],
        internal: null,
        hasFiles: false,
        lastWrittenSignature: "",
      }),
  };
});

const EMPTY_CUT_SET = new Set<string>();

/** Returns the set of paths currently marked as cut (for dimming). */
export function useCutPaths(): Set<string> {
  const mode = useClipboardStore((state) => state.mode);
  const paths = useClipboardStore((state) => state.paths);
  return useMemo(() => (mode === "cut" ? new Set(paths) : EMPTY_CUT_SET), [mode, paths]);
}

/** Convenience action used by context menus/shortcuts. */
export async function copySelection(tabId: string): Promise<boolean> {
  const state = useBrowserStore.getState();
  const tab = state.tabs.find((item) => item.id === tabId);
  if (!tab) return false;
  const entries = entriesForSelection(tab);
  return useClipboardStore.getState().copy(tabId, entries);
}

export async function cutSelection(tabId: string): Promise<boolean> {
  const state = useBrowserStore.getState();
  const tab = state.tabs.find((item) => item.id === tabId);
  if (!tab) return false;
  const entries = entriesForSelection(tab);
  return useClipboardStore.getState().cut(tabId, entries);
}

function entriesForSelection(tab: {
  entries: Entry[];
  selection: string[];
  activeId: string | null;
}): Entry[] {
  const selected = tab.entries.filter((entry) => tab.selection.includes(entry.id));
  if (selected.length > 0) return selected;
  const active = tab.activeId ? tab.entries.find((entry) => entry.id === tab.activeId) : null;
  return active ? [active] : [];
}

export function resetClipboardState(): void {
  useClipboardStore.setState({
    mode: null,
    paths: [],
    internal: null,
    hasFiles: false,
    lastWrittenSignature: "",
  });
}

/** True when the in-memory clipboard holds archive entries copied out. */
export function clipboardHasArchiveEntries(): boolean {
  return parseInternal(useClipboardStore.getState().internal) !== null;
}
