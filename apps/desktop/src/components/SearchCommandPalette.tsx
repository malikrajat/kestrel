// Phase 14.02 command palette: fuzzy search over commands, settings, recent
// folders, smart folders, tags, bookmarks, workspaces, custom actions and
// "Go to path". Fully keyboard-driven with an accessible listbox.

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent } from "@/components/ui";
import { t } from "@/i18n";
import { DEVELOPER_PROFILE } from "@/lib/developerProfile";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import {
  filterPaletteCommands,
  getRegisteredPaletteCommands,
  loadRecentCommandIds,
  type PaletteCommand,
  saveRecentCommandId,
} from "@/lib/palette";
import { smartFolderLocation } from "@/lib/search/searchTab";
import { openSponsorPage } from "@/lib/sponsor";
import { useActionsStore } from "@/stores/actions";
import {
  computerLocation,
  galleryLocation,
  homeLocation,
  localLocation,
  recentsLocation,
  tagLocation,
  trashLocation,
  useBrowserStore,
} from "@/stores/browser";
import { copySelection, cutSelection, useClipboardStore } from "@/stores/clipboard";
import { requestTrashForPaths } from "@/stores/drag";
import { requestRenameForSelection, useRenameStore } from "@/stores/rename";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const SETTINGS_SECTIONS = [
  "appearance",
  "general",
  "views",
  "sidebar",
  "tags",
  "preview",
  "search",
  "integrations",
  "cloud",
  "actions",
  "nearby",
  "toolbar",
  "extras",
  "keybindings",
  "plugins",
  "providers",
  "advanced",
  "about",
] as const;

function looksLikePath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    /[\\/]/.test(trimmed) ||
    trimmed.startsWith("~") ||
    trimmed.startsWith("shell:") ||
    trimmed.startsWith("%") ||
    trimmed.startsWith("$") ||
    trimmed.startsWith("kestrel://") ||
    /^[A-Za-z]:/.test(trimmed) ||
    trimmed.toLowerCase() === "home"
  );
}

export function CommandPalette() {
  const open = useUiStore((state) => state.commandPaletteOpen);
  const close = useUiStore((state) => state.closeCommandPalette);
  const settings = useSettingsStore((state) => state.settings);
  const recents = useBrowserStore((state) => state.recents);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const smartFolders = useSearchStore((state) => state.smartFolders);
  const tags = useTagsStore((state) => state.tags);
  const actionCatalog = useActionsStore((state) => state.catalog);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    setRecentIds(loadRecentCommandIds());
    void useActionsStore.getState().loadCatalog();
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    if (!settings) return [];
    const browser = useBrowserStore.getState();
    const ui = useUiStore.getState();
    const selectionPaths = activeTab?.selection.length
      ? [...activeTab.selection]
      : activeTab?.activeId
        ? [activeTab.activeId]
        : [];
    const navigateTo = (location: Parameters<typeof browser.navigate>[1]) => {
      const state = useBrowserStore.getState();
      if (state.activeTabId)
        void state.navigate(state.activeTabId, location, { recordRecent: true });
      else state.createTab(location, { activate: true });
    };
    const list: PaletteCommand[] = [
      {
        id: "tab.new",
        title: t("tabs.newTab"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+T",
        keywords: ["create tab", "open tab"],
        run: () => browser.createTab(),
      },
      {
        id: "tab.newWindow",
        title: t("tabs.newWindow"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+N",
        keywords: ["window", "new"],
        run: () =>
          void (async () => {
            try {
              await useBrowserStore.getState().saveSessionNow();
              await api.createKestrelWindow(null);
            } catch (error) {
              useToastStore.getState().pushError(toErrorEnvelope(error));
            }
          })(),
      },
      {
        id: "explorer.newFolder",
        title: t("newMenu.folder"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+Shift+N",
        keywords: ["create folder", "new folder", "mkdir"],
        run: () => {
          if (activeTab?.location.provider === "local" && !useRenameStore.getState().session) {
            void useRenameStore.getState().createNewItem(activeTab.id, "folder");
          }
        },
      },
      {
        id: "explorer.cut",
        title: t("browser.menu.cut"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+X",
        keywords: ["cut", "move", "clipboard"],
        run: () => {
          if (activeTab && selectionPaths.length > 0) void cutSelection(activeTab.id);
        },
      },
      {
        id: "explorer.copy",
        title: t("browser.menu.copy"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+C",
        keywords: ["copy", "duplicate", "clipboard"],
        run: () => {
          if (activeTab && selectionPaths.length > 0) void copySelection(activeTab.id);
        },
      },
      {
        id: "explorer.paste",
        title: t("browser.menu.paste"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+V",
        keywords: ["paste", "clipboard"],
        run: () => {
          if (activeTab) void useClipboardStore.getState().paste(activeTab.id);
        },
      },
      {
        id: "explorer.rename",
        title: t("browser.menu.rename"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "F2",
        keywords: ["rename", "edit name"],
        run: () => {
          if (activeTab && selectionPaths.length === 1) requestRenameForSelection(activeTab.id);
        },
      },
      {
        id: "explorer.delete",
        title: t("shell.delete"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Delete",
        keywords: ["delete", "trash", "recycle bin", "remove"],
        run: () => {
          if (activeTab && selectionPaths.length > 0) requestTrashForPaths(selectionPaths);
        },
      },
      {
        id: "explorer.selectAll",
        title: t("browser.menu.selectAll"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+A",
        keywords: ["select all", "selection"],
        run: () => {
          if (activeTab) useBrowserStore.getState().selectAll(activeTab.id);
        },
      },
      {
        id: "explorer.invertSelection",
        title: t("browser.menu.invertSelection"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+Shift+I",
        keywords: ["invert selection", "selection"],
        run: () => {
          if (activeTab) useBrowserStore.getState().invertSelection(activeTab.id);
        },
      },
      {
        id: "explorer.refresh",
        title: t("browser.menu.refresh"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "F5",
        keywords: ["refresh", "reload"],
        run: () => {
          if (activeTab) void useBrowserStore.getState().refresh(activeTab.id);
        },
      },
      {
        id: "pane.split",
        title: browser.splitEnabled ? t("phase14.panes.closeSplit") : t("phase14.panes.toggle"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+Shift+D",
        keywords: ["dual pane", "split view"],
        run: () => useBrowserStore.getState().toggleSplitPane(),
      },
      {
        id: "pane.orientation",
        title: t("phase14.panes.toggleOrientation"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["split horizontal vertical"],
        run: () => {
          const state = useBrowserStore.getState();
          state.setSplitOrientation(
            state.splitOrientation === "horizontal" ? "vertical" : "horizontal",
          );
        },
      },
      {
        id: "pane.link",
        title: browser.linkedNavigation
          ? t("phase14.panes.unlinkNavigation")
          : t("phase14.panes.linkNavigation"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["linked navigation", "sync panes"],
        run: () => useBrowserStore.getState().setLinkedNavigation(!browser.linkedNavigation),
      },
      {
        id: "tool.batchRename",
        title: t("phase14.batch.open"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+Shift+F2",
        keywords: ["rename", "batch", "regex"],
        run: () => {
          if (selectionPaths.length > 0) ui.openBatchRename(selectionPaths);
        },
      },
      {
        id: "tool.powerTools",
        title: t("phase14.tools.open"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+Alt+T",
        keywords: ["duplicates", "checksums", "disk usage", "compare", "split", "secure delete"],
        run: () => ui.openPowerTools(),
      },
      {
        id: "tool.image",
        title: t("phase14.advanced.imageTitle"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["resize", "crop", "rotate", "markup", "annotate"],
        run: () => {
          if (selectionPaths.length > 0) ui.openAdvancedAction("image", selectionPaths);
        },
      },
      {
        id: "tool.pdf",
        title: t("phase14.advanced.pdfTitle"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["merge", "split", "extract", "watermark", "pages"],
        run: () => {
          if (selectionPaths.length > 0) ui.openAdvancedAction("pdf", selectionPaths);
        },
      },
      {
        id: "tool.media",
        title: t("phase14.advanced.mediaTitle"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["trim", "convert", "audio", "video", "wav"],
        run: () => {
          if (selectionPaths.length > 0) ui.openAdvancedAction("media", selectionPaths);
        },
      },
      {
        id: "tool.folderAppearance",
        title: t("phase14.appearance.title"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["folder color", "icon", "label", "palette"],
        run: () => {
          if (selectionPaths.length > 0) ui.openFolderAppearance(selectionPaths);
        },
      },
      {
        id: "tool.copyTo",
        title: t("phase14.copyMove.copyTo"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["destination picker"],
        run: () => {
          if (selectionPaths.length > 0) ui.openCopyMoveTo(selectionPaths, "copy");
        },
      },
      {
        id: "tool.moveTo",
        title: t("phase14.copyMove.moveTo"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["destination picker"],
        run: () => {
          if (selectionPaths.length > 0) ui.openCopyMoveTo(selectionPaths, "move");
        },
      },
      {
        id: "bookmark.add",
        title: t("phase14.bookmarks.addCurrent"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["bookmark", "reading list", "favorite"],
        run: () => {
          const state = useBrowserStore.getState();
          const tab = state.tabs.find((item) => item.id === state.activeTabId);
          if (!tab) return;
          const name = tab.title || tab.location.display || tab.location.path;
          const id = `bm-${Date.now()}`;
          void useSettingsStore.getState().mutate((current) => ({
            ...current,
            extras: {
              ...current.extras,
              bookmarks: [...current.extras.bookmarks, { id, name, location: { ...tab.location } }],
            },
          }));
        },
      },
      {
        id: "workspace.save",
        title: t("phase14.workspaces.saveCurrent"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["workspace", "tab group", "save tabs"],
        run: () => {
          const state = useBrowserStore.getState();
          const tabs = state.tabs
            .filter((tab) => tab.pane === "primary")
            .map((tab) => ({
              location: tab.location,
              title: tab.title,
              viewMode: tab.viewMode,
            }));
          if (tabs.length === 0) return;
          const activeIndex = Math.max(
            0,
            tabs.findIndex(
              (tab, index) => tab.location.path === activeTab?.location.path && index >= 0,
            ),
          );
          void useSettingsStore.getState().mutate((current) => ({
            ...current,
            extras: {
              ...current.extras,
              workspaces: [
                ...current.extras.workspaces,
                {
                  id: `ws-${Date.now()}`,
                  name: t("phase14.workspaces.defaultName", {
                    number: current.extras.workspaces.length + 1,
                  }),
                  tabs,
                  activeIndex: Math.min(activeIndex, tabs.length - 1),
                },
              ],
            },
          }));
        },
      },
      {
        id: "nav.home",
        title: t("sidebar.home"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["home"],
        run: () => navigateTo(homeLocation()),
      },
      {
        id: "nav.recents",
        title: t("sidebar.recents"),
        category: t("phase14.palette.categories.commands"),
        run: () => navigateTo(recentsLocation()),
      },
      {
        id: "nav.gallery",
        title: t("sidebar.gallery"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["photos", "timeline"],
        run: () => navigateTo(galleryLocation()),
      },
      {
        id: "nav.trash",
        title: t("sidebar.trash"),
        category: t("phase14.palette.categories.commands"),
        run: () => navigateTo(trashLocation()),
      },
      {
        id: "nav.computer",
        title: activeTab ? t("computer.thisPc") : t("computer.computer"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["drives", "this pc"],
        run: () => navigateTo(computerLocation()),
      },
      {
        id: "view.toggleHidden",
        title: t("browser.menuExtra.toggleHidden"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "Ctrl+Shift+.",
        keywords: ["dotfiles", "hidden"],
        run: () => {
          void useSettingsStore.getState().mutate((current) => ({
            ...current,
            views: {
              ...current.views,
              showHidden: !current.views.showHidden,
              showProtectedOsFiles: current.views.showHidden
                ? false
                : current.views.showProtectedOsFiles,
            },
          }));
        },
      },
      {
        id: "view.help",
        title: t("help.menuItem"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "F1",
        run: () => ui.openHelp("guide"),
      },
      {
        id: "view.keyboardShortcuts",
        title: t("help.shortcutsMenu"),
        subtitle: t("help.systemShortcutsTitle"),
        category: t("phase14.palette.categories.commands"),
        shortcut: "F1",
        keywords: ["keyboard", "shortcuts", "hotkeys", "keys", "help", "windows"],
        run: () => useUiStore.getState().openHelp("shortcuts"),
      },
      {
        id: "view.aboutDeveloper",
        title: `${t("settings.about.developer.heading")} — ${DEVELOPER_PROFILE.name}`,
        subtitle: `${DEVELOPER_PROFILE.role} · rajatmalik.dev`,
        category: t("phase14.palette.categories.commands"),
        keywords: ["developer", "about", "contact", "rajat", "malik", "portfolio", "email"],
        run: () => useUiStore.getState().openSettings("about"),
      },
      {
        id: "view.sponsor",
        title: t("settings.about.sponsorButton"),
        subtitle: t("settings.about.sponsorSubtitle"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["sponsor", "support", "donate", "fund", "github sponsors", "heart"],
        run: () => void openSponsorPage(),
      },
      {
        id: "view.pinTab",
        title: activeTab?.pinned ? t("phase14.tabs.unpin") : t("phase14.tabs.pin"),
        category: t("phase14.palette.categories.commands"),
        keywords: ["pin tab"],
        run: () => {
          const state = useBrowserStore.getState();
          if (state.activeTabId) state.togglePinTab(state.activeTabId);
        },
      },
    ];

    for (const section of SETTINGS_SECTIONS) {
      list.push({
        id: `settings.${section}`,
        title: t(`settings.sections.${section}`),
        category: t("phase14.palette.categories.settings"),
        keywords: ["settings", "preferences", section],
        run: () => useUiStore.getState().openSettings(section),
      });
    }

    for (const folder of smartFolders) {
      list.push({
        id: `smart:${folder.id}`,
        title: folder.name,
        subtitle: folder.query,
        category: t("phase14.palette.categories.smartFolders"),
        keywords: ["smart folder", "search", "saved search"],
        run: () => navigateTo(smartFolderLocation(folder.id, folder.name)),
      });
    }

    for (const tag of tags) {
      list.push({
        id: `tag:${tag.id}`,
        title: tag.name,
        subtitle: t("phase14.palette.taggedItems", { count: tag.count }),
        category: t("phase14.palette.categories.tags"),
        keywords: ["tag", "label"],
        run: () => navigateTo(tagLocation(tag.id, tag.name)),
      });
    }

    for (const folder of recents.filter((item) => item.kind === "folder").slice(0, 15)) {
      list.push({
        id: `recent:${folder.path}`,
        title: folder.name,
        subtitle: folder.path,
        category: t("phase14.palette.categories.folders"),
        keywords: ["recent", "folder"],
        run: () => navigateTo(localLocation(folder.path)),
      });
    }

    for (const bookmark of settings.extras.bookmarks) {
      list.push({
        id: `bookmark:${bookmark.id}`,
        title: bookmark.name,
        subtitle: bookmark.location.path || bookmark.location.display,
        category: t("phase14.palette.categories.bookmarks"),
        keywords: ["bookmark", "reading list"],
        run: () => {
          const state = useBrowserStore.getState();
          if (state.activeTabId) {
            void state.navigate(state.activeTabId, bookmark.location, { recordRecent: false });
          } else {
            state.createTab(bookmark.location, { activate: true });
          }
        },
      });
    }

    for (const workspace of settings.extras.workspaces) {
      list.push({
        id: `workspace:${workspace.id}`,
        title: workspace.name,
        subtitle: t("phase14.workspaces.tabCount", { count: workspace.tabs.length }),
        category: t("phase14.palette.categories.workspaces"),
        keywords: ["workspace", "tab group"],
        run: () => useBrowserStore.getState().openWorkspace(workspace),
      });
    }

    for (const action of actionCatalog?.actions ?? []) {
      // Custom actions operate on the active selection (rust backend enforces argv safety).
      if (selectionPaths.length === 0) continue;
      list.push({
        id: `action:${action.id}`,
        title: action.name,
        category: t("phase14.palette.categories.actions"),
        keywords: ["custom action", action.command],
        run: () => void useActionsStore.getState().requestRunAction(action.id, selectionPaths),
      });
    }
    for (const builtin of actionCatalog?.builtins ?? []) {
      if (!builtin.available || selectionPaths.length === 0) continue;
      list.push({
        id: `builtin:${builtin.id}`,
        title: builtin.name,
        subtitle: builtin.description,
        category: t("phase14.palette.categories.actions"),
        keywords: ["action", "builtin"],
        run: () => void useActionsStore.getState().requestRunAction(builtin.id, selectionPaths),
      });
    }

    for (const custom of getRegisteredPaletteCommands()) {
      list.push(custom);
    }

    return list;
  }, [settings, activeTab, recents, smartFolders, tags, actionCatalog]);

  const pathCommand = useMemo<PaletteCommand | null>(() => {
    const trimmed = query.trim();
    if (!looksLikePath(trimmed)) return null;
    return {
      id: "goto:path",
      title: t("phase14.palette.goToPath", { path: trimmed }),
      subtitle: t("phase14.palette.goToPathHint"),
      category: t("phase14.palette.categories.goTo"),
      keywords: ["path", "go to folder", "shell:", "env"],
      run: () => {
        void (async () => {
          try {
            const location = await api.resolvePathInput(trimmed);
            const state = useBrowserStore.getState();
            if (state.activeTabId) {
              await state.navigate(state.activeTabId, location, { recordRecent: true });
            } else {
              state.createTab(location, { activate: true });
            }
          } catch (error) {
            useToastStore.getState().pushError(toErrorEnvelope(error));
          }
        })();
      },
    };
  }, [query]);

  const recentCommands = useMemo(() => {
    if (query.trim()) return [];
    const byId = new Map(commands.map((command) => [command.id, command]));
    return recentIds
      .map((id) => byId.get(id))
      .filter((command): command is PaletteCommand => Boolean(command));
  }, [commands, query, recentIds]);

  const allCommands = useMemo(() => {
    const recentSet = new Set(recentCommands.map((command) => command.id));
    const ordered = [
      ...recentCommands.map((command) => ({
        ...command,
        category: t("phase14.palette.categories.recent"),
      })),
      ...commands.filter((command) => !recentSet.has(command.id)),
      ...(pathCommand ? [pathCommand] : []),
    ];
    return ordered;
  }, [commands, pathCommand, recentCommands]);

  const filtered = useMemo(
    () => (query.trim() ? filterPaletteCommands(allCommands, query) : allCommands.slice(0, 80)),
    [allCommands, query],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: query changes intentionally reset the active option
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: activeIndex/open changes scroll the highlighted option into view
  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  if (!open) return null;

  const runCommand = (command: PaletteCommand) => {
    const nextRecent = saveRecentCommandId(command.id);
    setRecentIds(nextRecent);
    close();
    void Promise.resolve(command.run()).catch((error) => {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    });
  };

  const activeCommand = filtered[activeIndex] ?? filtered[0] ?? null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        title={t("phase14.palette.title")}
        description={t("phase14.palette.description")}
        size="lg"
        showClose={false}
        data-testid="command-palette"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById("command-palette-input")?.focus();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-[var(--border-subtle)] px-4 py-3">
            <input
              id="command-palette-input"
              data-testid="command-palette-input"
              role="combobox"
              aria-expanded="true"
              aria-controls="command-palette-listbox"
              aria-activedescendant={
                activeCommand ? `command-palette-option-${activeCommand.id}` : undefined
              }
              aria-label={t("phase14.palette.inputLabel")}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex((index) =>
                    filtered.length === 0 ? 0 : (index + 1) % filtered.length,
                  );
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex((index) =>
                    filtered.length === 0 ? 0 : (index - 1 + filtered.length) % filtered.length,
                  );
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  if (activeCommand) runCommand(activeCommand);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  setActiveIndex(0);
                } else if (event.key === "End") {
                  event.preventDefault();
                  setActiveIndex(Math.max(0, filtered.length - 1));
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  close();
                }
              }}
              placeholder={t("phase14.palette.placeholder")}
              className="h-10 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[length:var(--text-md)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <div
            ref={listRef}
            id="command-palette-listbox"
            role="listbox"
            aria-label={t("phase14.palette.resultsLabel")}
            className="scroll-area min-h-0 flex-1 overflow-auto px-2 py-2"
          >
            {filtered.length === 0 ? (
              <div
                data-testid="command-palette-empty"
                className="px-3 py-8 text-center text-[length:var(--text-sm)] text-[var(--text-tertiary)]"
              >
                {t("phase14.palette.empty")}
              </div>
            ) : (
              filtered.map((command, index) => {
                const active = index === activeIndex;
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: focusable container owns keyboard navigation; keyboard navigation lives on the container
                  <div
                    key={command.id}
                    id={`command-palette-option-${command.id}`}
                    role="option"
                    aria-selected={active}
                    data-active={active ? "true" : "false"}
                    data-testid={`command-palette-item-${command.id}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => runCommand(command)}
                    className={`flex cursor-pointer items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 ${
                      active
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate-1 text-[length:var(--text-sm)] font-medium">
                          {command.title}
                        </span>
                        <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 text-[length:10px] uppercase tracking-wide text-[var(--text-tertiary)]">
                          {command.category}
                        </span>
                      </div>
                      {command.subtitle ? (
                        <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                          {command.subtitle}
                        </p>
                      ) : null}
                    </div>
                    {command.shortcut ? (
                      <kbd className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-[var(--font-mono)] text-[length:10px)] text-[var(--text-tertiary)]">
                        {command.shortcut}
                      </kbd>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            <span>{t("phase14.palette.footerNavigate")}</span>
            <span>{t("phase14.palette.footerRun")}</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
