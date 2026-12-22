// Phase 6 tags, comments and folder customization store. All changes persist
// through typed IPC and refresh open browser/tag tabs; no toast notifications
// are emitted (owner request) — dialogs surface errors inline.

import { create } from "zustand";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ErrorEnvelope,
  FolderCustomization,
  TagRecord,
  TagTransferResult,
} from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";

interface TagsState {
  loaded: boolean;
  tags: TagRecord[];
  canUndo: boolean;
  error: ErrorEnvelope | null;
  setError: (error: ErrorEnvelope | null) => void;
  loadTags: () => Promise<void>;
  createTag: (name: string, color: string) => Promise<TagRecord | null>;
  updateTag: (id: string, name?: string | null, color?: string | null) => Promise<TagRecord | null>;
  deleteTag: (id: string) => Promise<boolean>;
  setTagsForPaths: (
    paths: string[],
    addTagIds: string[],
    removeTagIds: string[],
  ) => Promise<boolean>;
  undoLastTagChange: () => Promise<boolean>;
  exportTags: (path?: string | null) => Promise<TagTransferResult | null>;
  importTags: (path?: string | null) => Promise<TagTransferResult | null>;
  setComments: (paths: string[], comments: string) => Promise<boolean>;
  setFolderCustomization: (
    path: string,
    color?: string | null,
    label?: string | null,
    icon?: string | null,
  ) => Promise<FolderCustomization | null>;
}

export const useTagsStore = create<TagsState>((set, get) => ({
  loaded: false,
  tags: [],
  canUndo: false,
  error: null,

  setError: (error) => set({ error }),

  loadTags: async () => {
    try {
      const tags = await api.listTags();
      set({ tags, loaded: true, error: null });
    } catch (error) {
      set({ error: toErrorEnvelope(error), loaded: true });
    }
  },

  createTag: async (name, color) => {
    try {
      const created = await api.createTag(name, color);
      await get().loadTags();
      return created;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return null;
    }
  },

  updateTag: async (id, name, color) => {
    try {
      const updated = await api.updateTag(id, name ?? null, color ?? null);
      await get().loadTags();
      await useBrowserStore.getState().refreshTagAnnotations();
      return updated;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return null;
    }
  },

  deleteTag: async (id) => {
    try {
      await api.deleteTag(id);
      await get().loadTags();
      await useBrowserStore.getState().refreshTagAnnotations();
      return true;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return false;
    }
  },

  setTagsForPaths: async (paths, addTagIds, removeTagIds) => {
    if (paths.length === 0) return true;
    try {
      const result = await api.setTags(paths, addTagIds, removeTagIds);
      set({ canUndo: result.canUndo, error: null });
      await get().loadTags();
      await useBrowserStore.getState().refreshTagAnnotations();
      return true;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return false;
    }
  },

  undoLastTagChange: async () => {
    try {
      const undone = await api.undoTagChange();
      if (undone) {
        await get().loadTags();
        await useBrowserStore.getState().refreshTagAnnotations();
      }
      set({ canUndo: false });
      return undone;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return false;
    }
  },

  exportTags: async (path) => {
    try {
      const result = await api.exportTags(path ?? null);
      set({ error: null });
      return result;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return null;
    }
  },

  importTags: async (path) => {
    try {
      const result = await api.importTags(path ?? null);
      await get().loadTags();
      await useBrowserStore.getState().refreshTagAnnotations();
      set({ error: null });
      return result;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return null;
    }
  },

  setComments: async (paths, comments) => {
    try {
      await api.setComments(paths, comments);
      await useBrowserStore.getState().refreshAllTabs();
      set({ error: null });
      return true;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return false;
    }
  },

  setFolderCustomization: async (path, color, label, icon) => {
    try {
      const result = await api.setFolderCustomization(
        path,
        color ?? null,
        label ?? null,
        icon ?? null,
      );
      await useBrowserStore.getState().refreshAllTabs();
      set({ error: null });
      return result;
    } catch (error) {
      set({ error: toErrorEnvelope(error) });
      return null;
    }
  },
}));

export function resetTagsState(): void {
  useTagsStore.setState({ loaded: false, tags: [], canUndo: false, error: null });
}
