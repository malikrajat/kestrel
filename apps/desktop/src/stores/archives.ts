// Phase 11 archive extract/compress dialog + job orchestration.

import { create } from "zustand";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  CompressScanResult,
  ErrorEnvelope,
  OperationJob,
  OperationRequest,
} from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";
import { useOperationsStore, waitForJobTerminal } from "@/stores/operations";
import { useToastStore } from "@/stores/toast";

export interface ExtractDialogInput {
  archivePath: string;
  archiveName: string;
  /** Inner entry paths relative to the archive root; empty = all/current folder. */
  entries: string[];
  parentFolder: string;
  tabId?: string | null;
  password?: string | null;
  currentInner?: string;
}

export interface ExtractDialogState extends ExtractDialogInput {
  error?: string | null;
  busy?: boolean;
}

export interface CompressDialogInput {
  tabId: string;
  directory: string;
  sources: string[];
}

export interface CompressDialogState extends CompressDialogInput {
  scan: CompressScanResult | null;
  scanError: string | null;
  loading: boolean;
  error?: string | null;
  busy?: boolean;
}

export interface StartExtractInput {
  archivePath: string;
  entries: string[];
  destination: string;
  password?: string | null;
  allowSymlinks?: boolean;
  showWhenDone?: boolean;
  tabId?: string | null;
  /** If true, navigate into destination/folderName rather than destination itself. */
  destinationIsFinal?: boolean;
}

export interface StartCompressInput {
  sources: string[];
  directory: string;
  name?: string | null;
  format: "zip" | "7z" | "tar.gz" | "tar";
  level?: "store" | "fast" | "normal" | "maximum";
  password?: string | null;
}

interface ArchivesState {
  extractDialog: ExtractDialogState | null;
  compressDialog: CompressDialogState | null;
  openExtractDialog: (input: ExtractDialogInput) => void;
  closeExtractDialog: () => void;
  setExtractDialogError: (message: string | null, busy?: boolean) => void;
  startExtract: (
    input: StartExtractInput,
  ) => Promise<{ job: OperationJob | null; error: ErrorEnvelope | null }>;
  extractHere: (input: Omit<StartExtractInput, "showWhenDone">) => Promise<OperationJob | null>;
  extractToFolder: (input: Omit<StartExtractInput, "showWhenDone">) => Promise<OperationJob | null>;
  openCompressDialog: (input: CompressDialogInput) => Promise<void>;
  closeCompressDialog: () => void;
  setCompressDialogError: (message: string | null, busy?: boolean) => void;
  startCompressFromDialog: (input: StartCompressInput) => Promise<OperationJob | null>;
  compressQuick: (
    input: Omit<StartCompressInput, "name" | "level" | "password">,
  ) => Promise<OperationJob | null>;
  compressWithOptions: (
    input: StartCompressInput,
  ) => Promise<{ job: OperationJob | null; error: ErrorEnvelope | null }>;
}

function isTerminalStatus(status: OperationJob["status"]): boolean {
  return (
    status === "completed" ||
    status === "completedWithErrors" ||
    status === "cancelled" ||
    status === "failed"
  );
}

function joinFolder(folder: string, name: string, platform: string): string {
  const sep = platform === "windows" ? "\\" : "/";
  if (folder.endsWith("\\") || folder.endsWith("/")) return `${folder}${name}`;
  return `${folder}${sep}${name}`;
}

function buildExtractRequest(input: StartExtractInput): OperationRequest {
  return {
    kind: "extract",
    sources: [],
    archive: input.archivePath,
    entries: input.entries,
    destination: input.destination,
    password: input.password?.trim() ? input.password.trim() : null,
    allowSymlinks: input.allowSymlinks === true,
  };
}

function validateExtractInput(input: StartExtractInput): string | null {
  if (!input.archivePath) return t("archive.extract.noSelection");
  if (!input.destination.trim()) return t("archive.extract.invalidDestination");
  return null;
}

function validateCompressInput(input: StartCompressInput): string | null {
  if (input.sources.length === 0) return t("archive.compress.emptySelection");
  if (!input.directory.trim()) return t("archive.compress.invalidDestination");
  if (input.name !== undefined && input.name !== null) {
    const name = input.name.trim();
    if (!name || name.includes("/") || name.includes("\\") || name === "." || name === "..") {
      return t("archive.compress.invalidName");
    }
  }
  return null;
}

export const useArchivesStore = create<ArchivesState>((set, get) => {
  const runExtract = async (input: StartExtractInput) => {
    const request = buildExtractRequest(input);
    const result = await useOperationsStore.getState().startOperationResult(request);
    if (!result.job || result.error) {
      return { job: result.job, error: result.error };
    }
    const firstJob = result.job;
    const navigateToDestination = () => {
      const browser = useBrowserStore.getState();
      const tabId = input.tabId ?? browser.activeTabId;
      const destinationTab = browser.tabs.find((tab) => tab.id === tabId);
      const targetLocation = localLocation(input.destination);
      if (tabId && destinationTab) {
        void browser.navigate(tabId, targetLocation, { recordRecent: true });
      } else {
        browser.createTab(targetLocation, { activate: true });
      }
    };
    if (input.showWhenDone) {
      if (isTerminalStatus(firstJob.status)) {
        if (firstJob.status === "completed" || firstJob.status === "completedWithErrors") {
          navigateToDestination();
        }
      } else {
        // Navigate to the extracted folder as soon as the job finishes without
        // blocking the dialog from closing.
        void waitForJobTerminal(firstJob.id).then((waited) => {
          if (!waited) return;
          if (waited.status !== "completed" && waited.status !== "completedWithErrors") return;
          navigateToDestination();
        });
      }
    }
    return { job: firstJob, error: null };
  };

  return {
    extractDialog: null,
    compressDialog: null,

    openExtractDialog: (input) => set({ extractDialog: { ...input, error: null, busy: false } }),
    closeExtractDialog: () => set({ extractDialog: null }),
    setExtractDialogError: (message, busy) =>
      set((state) =>
        state.extractDialog
          ? {
              extractDialog: {
                ...state.extractDialog,
                error: message,
                busy: busy ?? state.extractDialog.busy,
              },
            }
          : {},
      ),

    startExtract: runExtract,

    extractHere: async (input) => {
      const { job, error } = await runExtract({ ...input, showWhenDone: false });
      if (error) {
        useToastStore.getState().pushError(error, t("archive.extract.failed"));
        return null;
      }
      if (
        job &&
        (job.status === "completedWithErrors" || job.status === "failed") &&
        job.summary?.errors.length
      ) {
        const first = job.summary.errors[0];
        if (first) {
          useToastStore.getState().pushError(
            {
              code: first.code,
              message: first.message,
              detail: first.detail,
              retryable: first.retryable,
            },
            t("archive.extract.errorSummary"),
          );
        }
      }
      return job;
    },

    extractToFolder: async (input) => {
      const { job, error } = await runExtract({ ...input, showWhenDone: false });
      if (error) {
        useToastStore.getState().pushError(error, t("archive.extract.failed"));
        return null;
      }
      return job;
    },

    openCompressDialog: async (input) => {
      set({
        compressDialog: {
          ...input,
          scan: null,
          scanError: null,
          loading: true,
          error: null,
          busy: false,
        },
      });
      try {
        const scan = await api.scanCompressPaths(input.sources);
        const current = get().compressDialog;
        if (!current) return;
        // Ignore stale scan responses for a different selection.
        if (
          current.sources.length !== input.sources.length ||
          current.sources.some((source, index) => source !== input.sources[index])
        ) {
          return;
        }
        set({
          compressDialog: {
            ...current,
            scan,
            scanError: scan.files === 0 ? t("archive.compress.emptyFolder") : null,
            loading: false,
          },
        });
      } catch (error) {
        const current = get().compressDialog;
        if (!current) return;
        set({
          compressDialog: {
            ...current,
            scan: null,
            scanError: toErrorEnvelope(error).message,
            loading: false,
          },
        });
      }
    },
    closeCompressDialog: () => set({ compressDialog: null }),
    setCompressDialogError: (message, busy) =>
      set((state) =>
        state.compressDialog
          ? {
              compressDialog: {
                ...state.compressDialog,
                error: message,
                busy: busy ?? state.compressDialog.busy,
              },
            }
          : {},
      ),

    compressWithOptions: async (input) => {
      const problem = validateCompressInput(input);
      if (problem) {
        return {
          job: null,
          error: { code: "INVALID_INPUT", message: problem, retryable: false },
        };
      }
      const request: OperationRequest = {
        kind: "compress",
        sources: input.sources,
        destination: input.directory,
        name: input.name?.trim() ? input.name.trim() : null,
        format: input.format,
        level: input.level ?? "normal",
        password: input.password?.trim() ? input.password.trim() : null,
      };
      return useOperationsStore.getState().startOperationResult(request);
    },

    startCompressFromDialog: async (input) => {
      set((state) =>
        state.compressDialog
          ? { compressDialog: { ...state.compressDialog, busy: true, error: null } }
          : {},
      );
      const { job, error } = await get().compressWithOptions(input);
      if (error || !job) {
        set((state) =>
          state.compressDialog
            ? {
                compressDialog: {
                  ...state.compressDialog,
                  busy: false,
                  error: error?.message ?? t("archive.compress.failed"),
                },
              }
            : {},
        );
        return null;
      }
      set({ compressDialog: null });
      return job;
    },

    compressQuick: async (input) => {
      const { job, error } = await get().compressWithOptions({
        ...input,
        level: "normal",
      });
      if (error) {
        useToastStore.getState().pushError(error, t("archive.compress.failed"));
        return null;
      }
      return job;
    },
  };
});

export function resetArchivesState(): void {
  useArchivesStore.setState({ extractDialog: null, compressDialog: null });
}

/** Compute destination folder for an archive file path. */
export function extractionParentForArchive(archiveFile: string, platform: string): string {
  const sep = platform === "windows" ? "\\" : "/";
  const trimmed = archiveFile.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (index > 0) return trimmed.slice(0, index);
  if (index === 0) return sep;
  return archiveFile;
}

export { joinFolder, validateCompressInput, validateExtractInput };
