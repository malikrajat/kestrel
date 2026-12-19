// Phase 12.05 Quick Actions v2 store: Create PDF from images, Convert image
// with Save a Copy vs Replace (lossless undo), dialog state and request calls.

import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { ConvertImageResult, CreatePdfResult } from "@/lib/ipc/types";
import { useBrowserStore } from "@/stores/browser";
import { useToastStore } from "@/stores/toast";

export interface QuickUndoEntry {
  undoId: string;
  path: string;
  label: string;
}

export interface QuickActionDialogState {
  kind: "convert" | "pdf";
  paths: string[];
}

interface QuickActionsState {
  dialog: QuickActionDialogState | null;
  busy: boolean;
  error: string | null;
  quickUndoStack: QuickUndoEntry[];
  openConvert: (paths: string[]) => void;
  openPdf: (paths: string[]) => void;
  closeDialog: () => void;
  setError: (error: string | null) => void;
  convertImages: (
    paths: string[],
    options: { format: string; quality: number; mode: "copy" | "replace" },
  ) => Promise<ConvertImageResult[] | null>;
  createPdf: (options: {
    imagePaths: string[];
    outputDir: string;
    name: string;
    pageSize: "fit" | "a4" | "letter";
  }) => Promise<CreatePdfResult | null>;
  undoLast: () => Promise<boolean>;
}

const initialState = {
  dialog: null as QuickActionDialogState | null,
  busy: false,
  error: null as string | null,
  quickUndoStack: [] as QuickUndoEntry[],
};

export const useQuickActionsStore = create<QuickActionsState>((set, get) => ({
  ...initialState,

  openConvert: (paths) => set({ dialog: { kind: "convert", paths: [...paths] }, error: null }),
  openPdf: (paths) => set({ dialog: { kind: "pdf", paths: [...paths] }, error: null }),
  closeDialog: () => set({ dialog: null, error: null, busy: false }),
  setError: (error) => set({ error }),

  convertImages: async (paths, options) => {
    if (paths.length === 0) {
      set({ error: t("quickActions.errors.noPaths") });
      return null;
    }
    set({ busy: true, error: null });
    const results: ConvertImageResult[] = [];
    try {
      for (const path of paths) {
        const result = await api.convertImage({
          inputPath: path,
          format: options.format,
          quality: options.quality,
          mode: options.mode,
        });
        results.push(result);
        if (result.undoId && result.mode === "replace") {
          set((state) => ({
            quickUndoStack: [
              ...state.quickUndoStack.slice(-29),
              {
                undoId: result.undoId as string,
                path: result.originalPath,
                label: t("quickActions.undoConvert"),
              },
            ],
          }));
        }
      }
      await useBrowserStore.getState().refreshAllTabs();
      const last = results[results.length - 1];
      useToastStore.getState().push({
        title:
          options.mode === "replace"
            ? t("quickActions.convertedReplaceDone", { count: results.length })
            : t("quickActions.convertedCopyDone", {
                count: results.length,
                path: last?.path ?? "",
              }),
        tone: "success",
        durationMs: 3000,
        force: true,
      });
      set({ busy: false, dialog: null, error: null });
      return results;
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      set({ busy: false, error: envelope.message });
      useToastStore.getState().pushError(envelope, t("quickActions.errors.convertFailed"));
      return null;
    }
  },

  createPdf: async (options) => {
    if (options.imagePaths.length === 0) {
      set({ error: t("quickActions.errors.noPaths") });
      return null;
    }
    set({ busy: true, error: null });
    try {
      const result = await api.createPdfFromImages({
        imagePaths: options.imagePaths,
        outputDir: options.outputDir,
        name: options.name.trim() || null,
        pageSize: options.pageSize,
      });
      await useBrowserStore.getState().refreshAllTabs();
      useToastStore.getState().push({
        title: t("quickActions.pdfCreatedDone", { pages: result.pages, path: result.path }),
        tone: "success",
        durationMs: 3000,
        force: true,
      });
      set({ busy: false, dialog: null, error: null });
      return result;
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      set({ busy: false, error: envelope.message });
      useToastStore.getState().pushError(envelope, t("quickActions.errors.pdfFailed"));
      return null;
    }
  },

  undoLast: async () => {
    const entry = get().quickUndoStack[get().quickUndoStack.length - 1];
    if (!entry) return false;
    try {
      await api.undoQuickAction(entry.undoId);
      set((state) => ({
        quickUndoStack: state.quickUndoStack.filter((item) => item.undoId !== entry.undoId),
      }));
      await useBrowserStore.getState().refreshAllTabs();
      useToastStore.getState().push({
        title: t("quickActions.undoDone"),
        tone: "info",
        durationMs: 2500,
        force: true,
      });
      return true;
    } catch (reason) {
      useToastStore
        .getState()
        .pushError(toErrorEnvelope(reason), t("quickActions.errors.undoFailed"));
      return false;
    }
  },
}));

export function resetQuickActionsState(): void {
  useQuickActionsStore.setState({ ...initialState });
}
