// Phase 11 shortcut/alias state: broken-link recovery, external URL
// confirmation, New Shortcut dialog, Make Alias / Paste Shortcut / drag-create.

import { create } from "zustand";
import { announceGlobal } from "@/components/a11y/LiveRegion";
import { t } from "@/i18n";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { CreateLinkRequest, Entry, LinkItem } from "@/lib/ipc/types";
import { samePath, useBrowserStore } from "@/stores/browser";
import { useClipboardStore } from "@/stores/clipboard";
import { useOperationsStore } from "@/stores/operations";
import { useRenameStore } from "@/stores/rename";
import { useToastStore } from "@/stores/toast";

export interface BrokenLinkState {
  path: string;
  name: string;
  loop: boolean;
  item?: LinkItem | null;
  error?: string | null;
  busy?: boolean;
}

export interface ExternalLinkState {
  path: string;
  name: string;
  url: string;
  busy?: boolean;
  error?: string | null;
}

export interface NewShortcutState {
  tabId: string | null;
  directory: string;
  error?: string | null;
  busy?: boolean;
}

export interface AliasInArchiveState {
  tabId: string;
  archivePath: string;
  entryInner: string;
  entryName: string;
}

export interface NewShortcutInput {
  tabId: string | null;
  directory: string;
  target: string;
  name?: string | null;
  mode?: "default" | "link" | "symlink";
}

interface LinksState {
  brokenLink: BrokenLinkState | null;
  externalLink: ExternalLinkState | null;
  newShortcut: NewShortcutState | null;
  aliasInArchive: AliasInArchiveState | null;
  openBrokenLink: (state: BrokenLinkState) => void;
  closeBrokenLink: () => void;
  updateBrokenTarget: (target: string) => Promise<boolean>;
  deleteBrokenLink: () => Promise<void>;
  openExternalLink: (state: ExternalLinkState) => void;
  closeExternalLink: () => void;
  confirmExternalLink: () => Promise<void>;
  openNewShortcut: (directory: string, tabId?: string | null) => void;
  closeNewShortcut: () => void;
  setNewShortcutError: (message: string | null, busy?: boolean) => void;
  createNewShortcut: (input: NewShortcutInput) => Promise<LinkItem | null>;
  openAliasInArchive: (state: AliasInArchiveState) => void;
  closeAliasInArchive: () => void;
  makeAlias: (
    tabId: string | null,
    paths: string[],
    mode?: "default" | "link" | "symlink",
  ) => Promise<string[]>;
  pasteShortcut: (tabId: string, targetFolder?: string | null) => Promise<boolean>;
  showOriginal: (tabId: string | null, entry: Entry) => Promise<void>;
  openLinkEntry: (tabId: string, entry: Entry) => Promise<void>;
}

async function refreshLocalTabs(tabId?: string | null): Promise<void> {
  const browser = useBrowserStore.getState();
  const targets = browser.tabs.filter(
    (tab) => tab.location.provider === "local" && (tabId ? tab.id === tabId : true),
  );
  if (targets.length > 0) {
    await Promise.all(
      targets.map((tab) =>
        useBrowserStore
          .getState()
          .refresh(tab.id)
          .catch(() => {}),
      ),
    );
  }
}

async function waitForLocalEntries(tabId: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const hasAll = () => {
    const browser = useBrowserStore.getState();
    const tab = browser.tabs.find((item) => item.id === tabId);
    return Boolean(
      tab &&
        paths.every((path) =>
          tab.entries.some((entry) => samePath(entry.id, path, browser.platform)),
        ),
    );
  };
  if (hasAll()) return;
  // A watcher-driven refresh can supersede the refresh started right after a
  // link is created; wait briefly for the entries to appear (and retry) so
  // selection and inline rename target the newly created file.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 75));
    if (hasAll()) return;
    await refreshLocalTabs(tabId);
    if (hasAll()) return;
  }
}

function selectCreated(tabId: string | null | undefined, created: string[]): void {
  if (!tabId || created.length === 0) return;
  const browser = useBrowserStore.getState();
  const tab = browser.tabs.find((item) => item.id === tabId);
  if (tab?.location.provider !== "local") return;
  const platform = browser.platform;
  const matches = tab.entries
    .filter((entry) => created.some((path) => samePath(entry.id, path, platform)))
    .map((entry) => entry.id);
  if (matches.length === created.length && matches.length > 0) {
    browser.setSelection(tabId, matches);
  }
}

function joinFolder(folder: string, name: string, platform: string): string {
  const sep = platform === "windows" ? "\\" : "/";
  if (folder.endsWith("\\") || folder.endsWith("/")) return `${folder}${name}`;
  return `${folder}${sep}${name}`;
}

export const useLinksStore = create<LinksState>((set, get) => ({
  brokenLink: null,
  externalLink: null,
  newShortcut: null,
  aliasInArchive: null,

  openBrokenLink: (state) => set({ brokenLink: { ...state, error: null, busy: false } }),
  closeBrokenLink: () => set({ brokenLink: null }),

  updateBrokenTarget: async (target) => {
    const current = get().brokenLink;
    if (!current) return false;
    set({ brokenLink: { ...current, busy: true, error: null } });
    try {
      await api.updateLinkTarget(current.path, target);
      set({ brokenLink: null });
      await refreshLocalTabs();
      announceGlobal(t("getInfo.shortcutChangeTarget"));
      return true;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({
        brokenLink: {
          ...current,
          busy: false,
          error: envelope.message,
        },
      });
      return false;
    }
  },

  deleteBrokenLink: async () => {
    const current = get().brokenLink;
    if (!current) return;
    set({ brokenLink: null });
    const result = await useOperationsStore.getState().startOperationResult({
      kind: "trash",
      sources: [current.path],
    });
    if (result.error) {
      useToastStore.getState().pushError(result.error, t("links.deleteFailed"));
    }
  },

  openExternalLink: (state) => set({ externalLink: { ...state, error: null, busy: false } }),
  closeExternalLink: () => set({ externalLink: null }),

  confirmExternalLink: async () => {
    const current = get().externalLink;
    if (!current) return;
    set({ externalLink: { ...current, busy: true, error: null } });
    try {
      await api.openLinkTarget(current.path);
      set({ externalLink: null });
      await useBrowserStore.getState().refreshRecents();
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ externalLink: { ...current, busy: false, error: envelope.message } });
    }
  },

  openNewShortcut: (directory, tabId) =>
    set({
      newShortcut: { directory, tabId: tabId ?? null, error: null, busy: false },
    }),
  closeNewShortcut: () => set({ newShortcut: null }),
  setNewShortcutError: (message, busy) =>
    set((state) =>
      state.newShortcut
        ? {
            newShortcut: {
              ...state.newShortcut,
              error: message,
              busy: busy ?? state.newShortcut.busy,
            },
          }
        : {},
    ),

  createNewShortcut: async (input) => {
    const current = get().newShortcut;
    set({
      newShortcut: {
        directory: current?.directory ?? input.directory,
        tabId: current?.tabId ?? input.tabId,
        error: null,
        busy: true,
      },
    });
    try {
      const request: CreateLinkRequest = {
        directory: input.directory,
        target: input.target.trim(),
        mode: input.mode ?? "default",
        name: input.name?.trim() ? input.name.trim() : null,
      };
      const created = await api.createLink(request);
      set({ newShortcut: null });
      await refreshLocalTabs(input.tabId);
      if (input.tabId) await waitForLocalEntries(input.tabId, [created.path]);
      selectCreated(input.tabId, [created.path]);
      if (input.tabId) {
        useRenameStore.getState().startRename(input.tabId, created.path);
      }
      announceGlobal(t("links.created"));
      return created;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set((state) =>
        state.newShortcut
          ? {
              newShortcut: {
                ...state.newShortcut,
                busy: false,
                error: envelope.message,
              },
            }
          : {},
      );
      return null;
    }
  },

  openAliasInArchive: (state) => set({ aliasInArchive: state }),
  closeAliasInArchive: () => set({ aliasInArchive: null }),

  makeAlias: async (tabId, paths, mode = "default") => {
    if (paths.length === 0) return [];
    const browser = useBrowserStore.getState();
    const platform = browser.platform;
    const created: string[] = [];
    let firstError: ReturnType<typeof toErrorEnvelope> | null = null;
    for (const path of paths) {
      const directory = parentPath(path, platform);
      if (!directory) continue;
      try {
        const item = await api.createLink({ directory, target: path, mode });
        created.push(item.path);
      } catch (error) {
        if (!firstError) firstError = toErrorEnvelope(error);
      }
    }
    if (firstError) {
      useToastStore.getState().pushError(firstError, t("links.failed"));
    }
    if (created.length > 0) {
      await refreshLocalTabs();
      selectCreated(
        tabId ??
          browser.tabs.find((tab) => tab.location.provider === "local")?.id ??
          browser.activeTabId,
        created,
      );
      announceGlobal(
        created.length > 1
          ? t("links.createdCount", { count: created.length })
          : t("links.created"),
      );
    }
    return created;
  },

  pasteShortcut: async (tabId, targetFolder) => {
    const browser = useBrowserStore.getState();
    const tab = browser.tabs.find((item) => item.id === tabId);
    if (tab?.location.provider !== "local") return false;
    const clipboard = useClipboardStore.getState();
    if (clipboard.paths.length === 0) return false;
    const directory = targetFolder ?? tab.location.path;
    const created: string[] = [];
    let firstError: ReturnType<typeof toErrorEnvelope> | null = null;
    for (const path of clipboard.paths) {
      if (path.startsWith("archive-entry:")) continue;
      try {
        const item = await api.createLink({ directory, target: path, mode: "default" });
        created.push(item.path);
      } catch (error) {
        if (!firstError) firstError = toErrorEnvelope(error);
      }
    }
    if (firstError) {
      useToastStore.getState().pushError(firstError, t("links.failed"));
    }
    if (created.length === 0) return false;
    await refreshLocalTabs(tabId);
    if (targetFolder === undefined || samePath(directory, tab.location.path, browser.platform)) {
      await waitForLocalEntries(tabId, created);
    }
    selectCreated(tabId, created);
    announceGlobal(
      created.length > 1 ? t("links.createdCount", { count: created.length }) : t("links.created"),
    );
    return true;
  },

  showOriginal: async (tabId, entry) => {
    try {
      const item = await api.resolveLink(entry.id);
      if (item.loopDetected || item.broken) {
        get().openBrokenLink({
          path: item.path,
          name: item.name,
          loop: Boolean(item.loopDetected),
          item,
        });
        return;
      }
      if (item.targetKind !== "file" && item.targetKind !== "folder") {
        if (item.targetKind === "url" && item.target) {
          get().openExternalLink({ path: item.path, name: item.name, url: item.target });
        }
        return;
      }
      const target = item.target;
      if (!target) return;
      const parent = await api.localParentLocation({
        provider: "local",
        path: target,
        display: target,
      });
      if (!parent) return;
      const browser = useBrowserStore.getState();
      const activeId = tabId ?? browser.activeTabId;
      if (!activeId) return;
      await browser.navigate(activeId, parent, {
        selectAfterLoad: target,
        recordRecent: false,
      });
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("links.failed"));
    }
  },

  openLinkEntry: async (tabId, entry) => {
    try {
      const item = await api.resolveLink(entry.id);
      if (item.loopDetected || item.broken) {
        get().openBrokenLink({
          path: item.path,
          name: item.name,
          loop: Boolean(item.loopDetected),
          item,
        });
        return;
      }
      if (item.targetKind === "folder" && item.target) {
        await useBrowserStore.getState().navigate(tabId, {
          provider: "local",
          path: item.target,
          display: item.target,
        });
        return;
      }
      if (item.targetKind === "url" && item.target) {
        get().openExternalLink({ path: item.path, name: item.name, url: item.target });
        return;
      }
      if (item.targetKind === "file") {
        await api.openLinkTarget(entry.id);
        await useBrowserStore.getState().refreshRecents();
      }
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
    }
  },
}));

/** Helper for callers that only have file paths and a destination folder. */
export async function createLinksInFolder(
  paths: string[],
  directory: string,
  mode: "default" | "link" | "symlink" = "default",
): Promise<string[]> {
  const created: string[] = [];
  for (const path of paths) {
    if (path.startsWith("archive-entry:")) continue;
    try {
      const item = await api.createLink({ directory, target: path, mode });
      created.push(item.path);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("links.failed"));
      break;
    }
  }
  if (created.length > 0) {
    await refreshLocalTabs();
    announceGlobal(
      created.length > 1 ? t("links.createdCount", { count: created.length }) : t("links.created"),
    );
  }
  return created;
}

export function resetLinksState(): void {
  useLinksStore.setState({
    brokenLink: null,
    externalLink: null,
    newShortcut: null,
    aliasInArchive: null,
  });
}

export { joinFolder };
