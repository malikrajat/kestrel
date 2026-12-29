// Phase 6 create/rename/duplicate/New Folder With Items flows and inline rename
// session state. Validation is inline (editor stays open on errors); rename
// extension changes ask for confirmation (setting `views.warnExtensionChange`).

import { create } from "zustand";
import { type MessageKey, t } from "@/i18n";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  Entry,
  ErrorEnvelope,
  JobErrorRecord,
  NewTemplate,
  OperationJob,
  OperationRequest,
} from "@/lib/ipc/types";
import {
  browserEntryVisible,
  resolveTabEntry,
  resolveTabSelectionEntries,
  samePath,
  tabVisibleEntriesForView,
  useBrowserStore,
} from "@/stores/browser";
import { useOperationsStore, waitForJobTerminal } from "@/stores/operations";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

export interface RenameSession {
  tabId: string;
  entryId: string;
  sourcePath: string;
  initialName: string;
  isNew: boolean;
  isFolder: boolean;
  error: string | null;
  busy: boolean;
  /** Phase 15 volume rename/create context. */
  provider: "local" | "volume";
  volumeFolder?: string | null;
  volumeEntry?: string | null;
}

export interface PendingExtensionConfirm {
  rawName: string;
  direction: "next" | "prev" | null;
}

interface RenameState {
  session: RenameSession | null;
  pendingExtension: PendingExtensionConfirm | null;
  templates: NewTemplate[];
  templatesLoaded: boolean;
  loadTemplates: () => Promise<void>;
  startRename: (tabId: string, entryId: string, options?: { isNew?: boolean }) => void;
  setSessionError: (message: string | null) => void;
  setBusy: (busy: boolean) => void;
  commitRename: (
    rawName: string,
    options?: { direction?: "next" | "prev" | null; confirmExtension?: boolean },
  ) => Promise<boolean>;
  confirmExtensionChange: () => Promise<boolean>;
  dismissExtensionConfirm: () => void;
  cancelRename: () => Promise<void>;
  createNewItem: (tabId: string, templateId: string) => Promise<void>;
  createFolderWithSelection: (tabId: string) => Promise<void>;
  duplicateSelection: (tabId: string) => Promise<void>;
}

function terminal(status: OperationJob["status"]): boolean {
  return (
    status === "completed" ||
    status === "completedWithErrors" ||
    status === "cancelled" ||
    status === "failed"
  );
}

function joinPath(folder: string, name: string, platform: string): string {
  const sep = platform === "windows" ? "\\" : "/";
  if (folder.endsWith(sep)) return `${folder}${name}`;
  return `${folder}${sep}${name}`;
}

function errorMessageFromRecord(record: JobErrorRecord | ErrorEnvelope | undefined): string {
  if (!record) return t("rename.errors.failed");
  if (record.code === "ALREADY_EXISTS") return t("rename.errors.exists");
  if (record.code === "NAME_INVALID") return t("rename.errors.invalid");
  if (record.code === "NAME_TOO_LONG") return t("rename.errors.tooLong");
  if (record.code === "ACCESS_DENIED") return t("rename.errors.accessDenied");
  return record.message || t("rename.errors.failed");
}

function extensionOf(name: string): string | null {
  const lastDot = name.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === name.length - 1) return null;
  const rest = name.slice(lastDot + 1);
  if (rest.includes(" ") || rest.length > 16) return null;
  return rest;
}

export function extensionChanged(original: string, next: string): boolean {
  const oldExt = extensionOf(original);
  const newExt = extensionOf(next);
  return (oldExt ?? "").toLowerCase() !== (newExt ?? "").toLowerCase();
}

function validateName(
  rawName: string,
  entry: Entry,
  tab: { entries: Entry[]; location: { provider: string } },
  platform: string,
): string | null {
  if (rawName.trim().length === 0) return t("rename.errors.empty");
  if (rawName === "." || rawName === "..") return t("rename.errors.invalid");
  if (rawName.includes("\0") || rawName.includes("/")) return t("rename.errors.invalid");
  if (platform === "windows") {
    const hasControl = [...rawName].some((char) => char.charCodeAt(0) < 0x20);
    if (hasControl || /[<>:"\\|?*]/.test(rawName)) return t("rename.errors.invalidWindows");
    if (rawName.endsWith(" ") || rawName.endsWith(".")) return t("rename.errors.trailing");
    const stem = (rawName.split(".")[0] ?? rawName).toUpperCase();
    const reserved = ["CON", "PRN", "AUX", "NUL"].includes(stem) || /^(COM|LPT)[1-9]$/.test(stem);
    if (reserved) return t("rename.errors.reserved");
    if (rawName.length > 255) return t("rename.errors.tooLong");
  } else if (new TextEncoder().encode(rawName).length > 255) {
    return t("rename.errors.tooLong");
  }
  const caseInsensitive = platform === "windows";
  const normalize = (value: string) => {
    const composed = value.normalize("NFC");
    return caseInsensitive ? composed.toLowerCase() : composed;
  };
  const target = normalize(rawName);
  for (const other of tab.entries) {
    if (other.id === entry.id) continue;
    if (normalize(other.name) === target) return t("rename.errors.exists");
  }
  // Local writes and explicit writable volume sessions only.
  if (tab.location.provider !== "local" && tab.location.provider !== "volume") {
    return t("browser.reason.readOnlyProvider");
  }
  return null;
}

/** Shared inline validation for Get Info's Name field. */
export function validateEntryName(
  rawName: string,
  entry: Entry,
  entries: Entry[],
  provider: string,
  platform: string,
): string | null {
  return validateName(rawName, entry, { entries, location: { provider } }, platform);
}

function incrementalName(
  baseName: string,
  existingNames: string[],
  isFolder: boolean,
  platform: string,
): string {
  const caseInsensitive = platform === "windows";
  const taken = new Set(
    existingNames.map((name) =>
      caseInsensitive ? name.normalize("NFC").toLowerCase() : name.normalize("NFC"),
    ),
  );
  const matches = (candidate: string) =>
    taken.has(
      caseInsensitive ? candidate.normalize("NFC").toLowerCase() : candidate.normalize("NFC"),
    );
  if (!matches(baseName)) return baseName;
  let stem = baseName;
  let ext = "";
  if (!isFolder) {
    const dot = baseName.lastIndexOf(".");
    if (dot > 0) {
      stem = baseName.slice(0, dot);
      ext = baseName.slice(dot);
    }
  }
  for (let counter = 2; counter < 100_000; counter += 1) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!matches(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

const BUILTIN_CREATE_TEMPLATES: Record<string, MessageKey> = {
  folder: "newMenu.newFolderName",
  textDocument: "newMenu.newTextDocumentName",
  bitmapImage: "newMenu.newBitmapImageName",
  wordDocument: "newMenu.newWordDocumentName",
  powerPoint: "newMenu.newPowerPointName",
  excelWorksheet: "newMenu.newExcelWorksheetName",
  zipFolder: "newMenu.newZipFolderName",
};

function visibleTabEntries(tabId: string): {
  tab: ReturnType<typeof useBrowserStore.getState>["tabs"][number] | null;
  entries: Entry[];
} {
  const state = useBrowserStore.getState();
  const tab = state.tabs.find((item) => item.id === tabId) ?? null;
  if (!tab) return { tab: null, entries: [] };
  const entries = tabVisibleEntriesForView(tab, state.platform).filter((entry) =>
    browserEntryVisible(
      entry,
      useSettingsStore.getState().settings?.views.showHidden ?? false,
      useSettingsStore.getState().settings?.views.showProtectedOsFiles ?? false,
      state.platform,
    ),
  );
  return { tab, entries };
}

async function runQuietOperation(request: OperationRequest): Promise<{
  job: OperationJob | null;
  error: ErrorEnvelope | null;
}> {
  const result = await useOperationsStore.getState().startOperationResult(request);
  if (!result.job) return result;
  if (terminal(result.job.status)) return result;
  const job = await waitForJobTerminal(result.job.id);
  return { job, error: null };
}

export const useRenameStore = create<RenameState>((set, get) => {
  const advanceToNeighbor = (tabId: string, entryId: string, direction: "next" | "prev") => {
    const { entries } = visibleTabEntries(tabId);
    const index = entries.findIndex((entry) => entry.id === entryId);
    if (index < 0) return;
    const neighbor = direction === "next" ? entries[index + 1] : entries[index - 1];
    if (!neighbor) return;
    get().startRename(tabId, neighbor.id);
  };

  const performRename = async (
    session: RenameSession,
    rawName: string,
    direction: "next" | "prev" | null,
  ): Promise<boolean> => {
    set({ session: { ...session, busy: true, error: null }, pendingExtension: null });
    const request: OperationRequest =
      session.provider === "volume" && session.volumeFolder && session.volumeEntry
        ? {
            kind: "rename",
            sources: [],
            volume: session.volumeFolder,
            entries: [session.volumeEntry],
            name: rawName,
          }
        : {
            kind: "rename",
            sources: [session.sourcePath],
            name: rawName,
          };
    const { job, error } = await runQuietOperation(request);
    if (error || !job) {
      set({
        session: {
          ...session,
          busy: false,
          error: errorMessageFromRecord(error ?? undefined),
        },
      });
      return false;
    }
    if (job.status === "completedWithErrors" || job.status === "failed") {
      set({
        session: {
          ...session,
          busy: false,
          error: errorMessageFromRecord(job.summary?.errors[0]),
        },
      });
      return false;
    }
    set({ session: null, pendingExtension: null });
    if (direction) advanceToNeighbor(session.tabId, session.entryId, direction);
    return true;
  };

  return {
    session: null,
    pendingExtension: null,
    templates: [],
    templatesLoaded: false,

    loadTemplates: async () => {
      if (get().templatesLoaded) return;
      try {
        const templates = await api.listNewTemplates();
        set({ templates, templatesLoaded: true });
      } catch {
        set({ templates: [], templatesLoaded: true });
      }
    },

    startRename: (tabId, entryId, options) => {
      const { tab, entries } = visibleTabEntries(tabId);
      if (!tab) return;
      const volumeWritable =
        tab.location.provider === "volume" &&
        tab.volumeInfo?.writeEnabled === true &&
        tab.volumeInfo.capabilities.write === true;
      if (tab.location.provider !== "local" && !volumeWritable) return;
      const entry =
        tab.entries.find((item) => item.id === entryId) ??
        entries.find((item) => item.id === entryId) ??
        resolveTabEntry(tabId, entryId);
      if (!entry) return;
      if (entry.readOnly && !options?.isNew) return;
      const isVolume = tab.location.provider === "volume";
      set({
        session: {
          tabId,
          entryId: entry.id,
          sourcePath: entry.id,
          initialName: entry.name,
          isNew: options?.isNew === true,
          isFolder: entry.kind === "folder",
          error: null,
          busy: false,
          provider: isVolume ? "volume" : "local",
          volumeFolder: isVolume
            ? entry.location.provider === "volume"
              ? entry.location.path
              : tab.location.path
            : null,
          volumeEntry: isVolume ? entry.name : null,
        },
        pendingExtension: null,
      });
    },

    setSessionError: (message) =>
      set((state) => (state.session ? { session: { ...state.session, error: message } } : {})),

    setBusy: (busy) =>
      set((state) => (state.session ? { session: { ...state.session, busy } } : {})),

    commitRename: async (rawName, options) => {
      const session = get().session;
      if (!session || session.busy) return false;
      const { tab } = visibleTabEntries(session.tabId);
      if (!tab) {
        set({ session: null, pendingExtension: null });
        return false;
      }
      const entry =
        tab.entries.find((item) => item.id === session.entryId) ??
        resolveTabEntry(session.tabId, session.entryId);
      if (!entry) {
        set({ session: null, pendingExtension: null });
        return false;
      }
      const direction = options?.direction ?? null;
      if (rawName === session.initialName) {
        set({ session: null, pendingExtension: null });
        if (direction) advanceToNeighbor(session.tabId, session.entryId, direction);
        return true;
      }
      const problem = validateName(rawName, entry, tab, useBrowserStore.getState().platform);
      if (problem) {
        set({ session: { ...session, error: problem } });
        return false;
      }
      const settings = useSettingsStore.getState().settings;
      const shouldWarn =
        settings?.views.warnExtensionChange !== false &&
        entry.kind === "file" &&
        extensionChanged(entry.name, rawName);
      if (shouldWarn && options?.confirmExtension !== true) {
        set({ pendingExtension: { rawName, direction } });
        return false;
      }
      return performRename(session, rawName, direction);
    },

    confirmExtensionChange: async () => {
      const pending = get().pendingExtension;
      const session = get().session;
      if (!pending || !session) return false;
      set({ pendingExtension: null });
      return performRename(session, pending.rawName, pending.direction);
    },

    dismissExtensionConfirm: () => set({ pendingExtension: null }),

    cancelRename: async () => {
      const session = get().session;
      if (!session) return;
      set({ session: null, pendingExtension: null });
      if (session.isNew) {
        // Esc during inline creation removes the empty placeholder.
        const request: OperationRequest =
          session.provider === "volume" && session.volumeFolder && session.volumeEntry
            ? {
                kind: "delete",
                sources: [],
                volume: session.volumeFolder,
                entries: [session.volumeEntry],
              }
            : { kind: "delete", sources: [session.sourcePath] };
        const result = await runQuietOperation(request);
        if (result.error || !result.job) {
          // Best-effort cleanup only.
        }
        await useBrowserStore
          .getState()
          .refresh(session.tabId)
          .catch(() => {});
      }
    },

    createNewItem: async (tabId, templateId) => {
      const { tab, entries } = visibleTabEntries(tabId);
      if (!tab) return;
      const isVolume = tab.location.provider === "volume";
      const volumeWritable =
        isVolume &&
        tab.volumeInfo?.writeEnabled === true &&
        tab.volumeInfo.capabilities.write === true;
      if (tab.location.provider !== "local" && !volumeWritable) return;
      const platform = useBrowserStore.getState().platform;
      let template: string | null = null;
      let baseName = "";
      let isFolder = false;
      const builtinNameKey = BUILTIN_CREATE_TEMPLATES[templateId];
      if (builtinNameKey) {
        template = templateId;
        baseName = t(builtinNameKey);
        isFolder = templateId === "folder";
        if (isVolume && templateId !== "folder" && templateId !== "textDocument") {
          useToastStore.getState().pushError({
            code: "PROVIDER_UNSUPPORTED",
            message: t("phase15.volumeBrowser.templateUnsupported"),
            retryable: false,
          });
          return;
        }
      } else {
        const selected = get().templates.find((item) => item.id === templateId);
        if (!selected) return;
        template = selected.templatePath ?? selected.id;
        baseName = selected.label;
        isFolder = false;
      }
      const defaultName = incrementalName(
        baseName,
        entries.map((entry) => entry.name),
        isFolder,
        platform,
      );
      const folder = tab.location.path;
      const target = joinPath(folder, defaultName, platform);
      const { job, error } = await runQuietOperation(
        isVolume
          ? {
              kind: "create",
              sources: [],
              volume: folder,
              name: defaultName,
              template,
            }
          : {
              kind: "create",
              sources: [],
              destination: folder,
              name: defaultName,
              template,
            },
      );
      if (error || !job || job.status === "failed" || job.status === "completedWithErrors") {
        useToastStore.getState().pushError(error ?? toErrorEnvelope(job?.summary?.errors[0] ?? {}));
        return;
      }
      const created = job.createdPaths?.[0] ?? target;
      await useBrowserStore.getState().refresh(tabId);
      const latest = useBrowserStore.getState().tabs.find((item) => item.id === tabId);
      if (!latest) return;
      const createdEntry = latest.entries.find((entry) =>
        isVolume
          ? entry.name.toLowerCase() === defaultName.toLowerCase()
          : samePath(entry.id, created, platform),
      );
      if (createdEntry) {
        useBrowserStore.getState().selectOnly(tabId, createdEntry.id);
        get().startRename(tabId, createdEntry.id, { isNew: true });
      }
    },

    createFolderWithSelection: async (tabId) => {
      const state = useBrowserStore.getState();
      const { tab } = visibleTabEntries(tabId);
      if (tab?.location.provider !== "local") return;
      const selected = resolveTabSelectionEntries(tab.id, tab.selection);
      if (selected.length === 0) return;
      const platform = state.platform;
      const allInCurrentFolder = selected.every((entry) => {
        const parent = parentPath(entry.id, platform);
        return parent !== null && samePath(parent, tab.location.path, platform);
      });
      const onlySelected = selected.length === 1 ? selected[0] : undefined;
      const outsideParent =
        !allInCurrentFolder && onlySelected
          ? (parentPath(onlySelected.id, platform) ?? tab.location.path)
          : null;
      const { job, error } = await runQuietOperation({
        kind: "newFolderWithItems",
        sources: selected.map((entry) => entry.id),
        destination: outsideParent ?? tab.location.path,
        name: t("newMenu.newFolderWithName"),
      });
      if (error || !job || job.status === "failed" || job.status === "completedWithErrors") {
        useToastStore.getState().pushError(error ?? toErrorEnvelope(job?.summary?.errors[0] ?? {}));
        return;
      }
      const created = job.createdPaths?.[0];
      await useBrowserStore.getState().refresh(tabId);
      const latest = useBrowserStore.getState().tabs.find((item) => item.id === tabId);
      if (!latest || !created) return;
      const folderEntry = latest.entries.find((entry) => samePath(entry.id, created, platform));
      if (folderEntry) {
        useBrowserStore.getState().selectOnly(tabId, folderEntry.id);
        get().startRename(tabId, folderEntry.id);
      }
    },

    duplicateSelection: async (tabId) => {
      const { tab } = visibleTabEntries(tabId);
      if (tab?.location.provider !== "local") return;
      let selected = resolveTabSelectionEntries(tab.id, tab.selection);
      if (selected.length === 0 && tab.activeId) {
        const active = resolveTabEntry(tab.id, tab.activeId);
        if (active) selected = [active];
      }
      if (selected.length === 0) return;
      const { job, error } = await runQuietOperation({
        kind: "duplicate",
        sources: selected.map((entry) => entry.id),
      });
      if (error || !job || job.status === "failed" || job.status === "completedWithErrors") {
        useToastStore.getState().pushError(error ?? toErrorEnvelope(job?.summary?.errors[0] ?? {}));
        return;
      }
      // The browser store refreshes/selects created copies on the completion event.
      const created = job.createdPaths ?? [];
      const platform = useBrowserStore.getState().platform;
      const latest = useBrowserStore.getState().tabs.find((item) => item.id === tabId);
      if (
        latest &&
        created.length > 0 &&
        created.every((path) => latest.entries.some((entry) => samePath(entry.id, path, platform)))
      ) {
        useBrowserStore.getState().setSelection(tabId, created);
      }
    },
  };
});

export function resetRenameState(): void {
  useRenameStore.setState({
    session: null,
    pendingExtension: null,
    templates: [],
    templatesLoaded: false,
  });
}

/** Convenience helper used by menus/context actions. */
export function requestRenameForSelection(tabId?: string): void {
  const state = useBrowserStore.getState();
  const id = tabId ?? state.activeTabId;
  if (!id) return;
  const tab = state.tabs.find((item) => item.id === id);
  if (!tab) return;
  const targetId = tab.activeId ?? tab.selection[0];
  if (!targetId) return;
  useRenameStore.getState().startRename(id, targetId);
}

/** Opens Get Info for the current selection (or active item). */
export function requestGetInfoForSelection(tabId?: string): void {
  const state = useBrowserStore.getState();
  const id = tabId ?? state.activeTabId;
  if (!id) return;
  const tab = state.tabs.find((item) => item.id === id);
  if (!tab) return;
  const selected = resolveTabSelectionEntries(tab.id, tab.selection).map((entry) => entry.id);
  const paths = selected.length > 0 ? selected : tab.activeId ? [tab.activeId] : [];
  if (paths.length === 0 && tab.location.provider === "local" && tab.location.path) {
    useUiStore.getState().openGetInfo([tab.location.path]);
    return;
  }
  if (paths.length > 0) useUiStore.getState().openGetInfo(paths);
}

/** Opens the Tags editor for the selected items (or active item). */
export function requestTagEditorForSelection(tabId?: string): void {
  const state = useBrowserStore.getState();
  const id = tabId ?? state.activeTabId;
  if (!id) return;
  const tab = state.tabs.find((item) => item.id === id);
  if (!tab) return;
  const selected = resolveTabSelectionEntries(tab.id, tab.selection).map((entry) => entry.id);
  const paths = selected.length > 0 ? selected : tab.activeId ? [tab.activeId] : [];
  if (paths.length > 0) useUiStore.getState().openTagEditor(paths);
}
