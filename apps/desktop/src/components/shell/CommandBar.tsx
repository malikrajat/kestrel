import type { ReactNode } from "react";
import { AddressBar } from "@/components/browser/AddressBar";
import { runCloudAction, useCloudActions } from "@/components/browser/CloudActions";
import { DeveloperMenus } from "@/components/browser/DeveloperMenus";
import { VolumeTabControls } from "@/components/browser/VolumeTabControls";
import {
  BatchRenameIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  CloudIcon,
  CommandIcon,
  CompassIcon,
  CompressIcon,
  CopyIcon,
  CopyPathIcon,
  DetailsPaneIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  GaugeIcon,
  HardDriveIcon,
  HeartIcon,
  HistoryIcon,
  HomeIcon,
  ImageIcon,
  InfoIcon,
  LayoutGridIcon,
  LinkIcon,
  MoreHorizontalIcon,
  NetworkIcon,
  PasteIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  PreviewPaneIcon,
  RefreshIcon,
  ScissorsIcon,
  SearchIcon,
  SettingsIcon,
  ShareIcon,
  SidebarIcon,
  SlidersIcon,
  SortIcon,
  SplitPanesIcon,
  StopIcon,
  TrashIcon,
  ViewMenuIcon,
  ZapIcon,
} from "@/components/icons";
import { SearchBox } from "@/components/search/SearchBox";
import {
  IconButton,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  Tooltip,
} from "@/components/ui";
import { type MessageKey, t } from "@/i18n";
import { getActionState } from "@/lib/actions";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { configuredShortcutLabel } from "@/lib/keymap";
import { galleryLocation, smartFolderLocation } from "@/lib/search/searchTab";
import { cloudShareActions, sendViaNearby, shareWithOs } from "@/lib/share";
import { openSponsorPage } from "@/lib/sponsor";
import { resolveToolbarItems, type ToolbarItemId } from "@/lib/toolbar";
import { splitTooltipText } from "@/lib/tooltip";
import { GROUP_KEYS, SORT_KEYS, VIEW_DEFINITIONS, viewDefinition } from "@/lib/views";
import { useActionsStore } from "@/stores/actions";
import { useArchivesStore } from "@/stores/archives";
import {
  computerLocation,
  homeLocation,
  localLocation,
  networkLocation,
  pathBaseName,
  recentsLocation,
  resolveTabSelectionEntries,
  type SortKey,
  titleForLocation,
  useBrowserStore,
} from "@/stores/browser";
import { copySelection, cutSelection, useClipboardStore } from "@/stores/clipboard";
import { requestTrashForPaths } from "@/stores/drag";
import { useLinksStore } from "@/stores/links";
import { cloudRootForPath, useNetworkStore } from "@/stores/network";
import { historyDescriptorLabel, useOperationsStore } from "@/stores/operations";
import { usePreviewStore } from "@/stores/preview";
import { requestRenameForSelection, useRenameStore } from "@/stores/rename";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const SORT_LABELS: Record<SortKey, MessageKey> = {
  name: "browser.sort.name",
  modified: "browser.sort.modified",
  created: "browser.sort.created",
  added: "browser.sort.added",
  kind: "browser.sort.kind",
  size: "browser.sort.size",
  dimensions: "browser.sort.dimensions",
  duration: "browser.sort.duration",
  tags: "browser.sort.tags",
  extension: "browser.sort.extension",
  path: "browser.sort.path",
  compressedSize: "browser.sort.compressedSize",
  ratio: "browser.sort.ratio",
};

function ToolbarIconButton({
  label,
  tooltip,
  disabled,
  active,
  showLabel,
  responsiveLabel,
  preserveTitle,
  onClick,
  icon,
  testId,
}: {
  label: string;
  tooltip?: string;
  disabled?: boolean;
  active?: boolean;
  showLabel?: boolean;
  responsiveLabel?: boolean;
  preserveTitle?: boolean;
  onClick: () => void;
  icon: ReactNode;
  testId?: string;
}) {
  if (!showLabel && !responsiveLabel) {
    return (
      <IconButton
        label={label}
        tooltip={tooltip}
        disabled={disabled}
        active={active}
        data-testid={testId}
        onClick={onClick}
      >
        {icon}
      </IconButton>
    );
  }
  const tipText = tooltip ?? label;
  const tip = splitTooltipText(tipText);
  const button = (
    <button
      type="button"
      aria-label={label}
      title={preserveTitle ? tipText : undefined}
      disabled={disabled}
      data-testid={testId}
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-[var(--control-height)] cursor-pointer items-center gap-1 rounded-[var(--radius-md)] text-[length:var(--text-sm)] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
        showLabel ? "px-2" : "px-1.5"
      } ${
        active
          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      }`}
    >
      {icon}
      <span className={showLabel ? undefined : "hidden min-[1800px]:inline"}>{label}</span>
    </button>
  );
  return (
    <Tooltip content={tip.content} shortcut={tip.shortcut}>
      <span className="inline-flex shrink-0" data-disabled-tooltip={disabled ? "true" : undefined}>
        {button}
      </span>
    </Tooltip>
  );
}

/** Phase 2 command bar: real navigation, address bar, Go/New/View/Sort menus, panes. */
export function CommandBar() {
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const resetSection = useSettingsStore((state) => state.resetSection);
  const openSettings = useUiStore((state) => state.openSettings);
  const openViewOptions = useUiStore((state) => state.openViewOptions);
  const openToolbarCustomize = useUiStore((state) => state.openToolbarCustomize);
  const openHelp = useUiStore((state) => state.openHelp);
  const openSmartFolderEditor = useUiStore((state) => state.openSmartFolderEditor);
  const openCommandPalette = useUiStore((state) => state.openCommandPalette);
  const openBatchRename = useUiStore((state) => state.openBatchRename);
  const openPowerTools = useUiStore((state) => state.openPowerTools);
  const smartFolders = useSearchStore((state) => state.smartFolders);
  const exportSmartFolders = useSearchStore((state) => state.exportSmartFolders);
  const importSmartFolders = useSearchStore((state) => state.importSmartFolders);
  const beginAddressEdit = useUiStore((state) => state.beginAddressEdit);
  const setDevView = useUiStore((state) => state.setDevView);
  const devView = useUiStore((state) => state.devView);

  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const activeTab = useBrowserStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId) ?? null,
  );
  const reverseNavigate = useBrowserStore((state) => state.reverseNavigate);
  const jumpToHistory = useBrowserStore((state) => state.jumpToHistory);
  const stopLoading = useBrowserStore((state) => state.stopLoading);
  const goUp = useBrowserStore((state) => state.goUp);
  const refresh = useBrowserStore((state) => state.refresh);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);
  const duplicateTab = useBrowserStore((state) => state.duplicateTab);
  const setSort = useBrowserStore((state) => state.setSort);
  const updateViewPrefs = useBrowserStore((state) => state.updateViewPrefs);
  const setGroupBy = useBrowserStore((state) => state.setGroupBy);
  const setStacks = useBrowserStore((state) => state.setStacks);
  const zoomView = useBrowserStore((state) => state.zoomView);
  const copyPaths = useBrowserStore((state) => state.copyPaths);
  const splitEnabled = useBrowserStore((state) => state.splitEnabled);
  const toggleSplitPane = useBrowserStore((state) => state.toggleSplitPane);
  const linkedNavigation = useBrowserStore((state) => state.linkedNavigation);
  const setLinkedNavigation = useBrowserStore((state) => state.setLinkedNavigation);
  const mergeAllWindows = useBrowserStore((state) => state.mergeAllWindows);
  const moveTabToNewWindow = useBrowserStore((state) => state.moveTabToNewWindow);
  const saveSessionNow = useBrowserStore((state) => state.saveSessionNow);
  const standardLocations = useBrowserStore((state) => state.standardLocations);
  const platform = useBrowserStore((state) => state.platform);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const recents = useBrowserStore((state) => state.recents);
  const clipboardHasFiles = useClipboardStore((state) => state.hasFiles);
  const actionsCatalog = useActionsStore((state) => state.catalog);
  const cloudStatuses = useNetworkStore((state) => state.cloudStatus);
  const undoHistory = useOperationsStore((state) => state.history.undo);
  const redoHistory = useOperationsStore((state) => state.history.redo);
  const undoOperation = useOperationsStore((state) => state.undo);
  const redoOperation = useOperationsStore((state) => state.redo);
  const openJobCenter = useOperationsStore((state) => state.openJobCenter);
  const operationJobCount = useOperationsStore((state) => state.jobs.length);
  const templates = useRenameStore((state) => state.templates);
  const loadTemplates = useRenameStore((state) => state.loadTemplates);
  const recentFolders = recents.filter((item) => item.kind === "folder").slice(0, 6);

  const selectedPaths = activeTab?.selection ?? [];
  const selectionIsRealFiles = Boolean(
    activeTab &&
      ["local", "search", "smart-folder", "gallery"].includes(activeTab.location.provider) &&
      selectedPaths.length > 0,
  );
  const selectionIsCloud = selectedPaths.some(
    (path) => cloudStatuses[path]?.cloud || Boolean(cloudRootForPath(cloudRoots, path, platform)),
  );
  const { actions: cloudSelectionActions } = useCloudActions(
    selectionIsCloud ? selectedPaths : [],
    selectionIsCloud && selectedPaths.length > 0,
  );
  if (!settings) return null;
  const shell = settings.shell;
  const isShell = devView === "shell";
  const toolbarItems = resolveToolbarItems(settings.shell.toolbarItems);
  const toolbarLabels = settings.appearance.toolbarLabels;
  const rightOrder = toolbarItems.filter((id) =>
    ["quickLook", "sidebar", "preview", "details", "settings"].includes(id),
  );
  const orderStyle = (id: ToolbarItemId) => ({ order: toolbarItems.indexOf(id) });
  const itemVisible = (id: ToolbarItemId) => toolbarItems.includes(id);
  const showLabelsForIcon = toolbarLabels === "always";
  const allowLabels = toolbarLabels !== "never";
  const customActions = actionsCatalog?.actions ?? [];
  const builtinActions = actionsCatalog?.builtins ?? [];
  const shareableCloudActions = cloudShareActions(cloudSelectionActions);
  const canBack = Boolean(activeTab && activeTab.historyIndex > 0);
  const canForward = Boolean(activeTab && activeTab.historyIndex < activeTab.history.length - 1);
  const canNavigate = Boolean(activeTab);
  const provider = activeTab?.location.provider ?? "home";
  const volumeWritable =
    provider === "volume" &&
    activeTab?.volumeInfo?.writeEnabled === true &&
    activeTab.volumeInfo.capabilities.write === true;
  const actionCtx = {
    hasSelection: Boolean(activeTab && activeTab.selection.length > 0),
    selectionCount: activeTab?.selection.length ?? 0,
    provider,
    // Search results, Smart Folders and the Gallery map to real local files
    // and support the same edit/clipboard actions as a normal folder.
    readOnly:
      provider !== "volume" && !["local", "search", "smart-folder", "gallery"].includes(provider),
    clipboardHasFiles,
    locationPath: activeTab?.location.path ?? "",
    historyIndex: activeTab?.historyIndex ?? 0,
    historyLength: activeTab?.history.length ?? 0,
    volumeWritable,
  };
  const cutState = getActionState("cut", actionCtx);
  const copyState = getActionState("copy", actionCtx);
  const pasteState = getActionState("paste", actionCtx);
  const renameState = getActionState("rename", actionCtx);
  const deleteState = getActionState(
    provider === "volume" ? "permanentDelete" : "moveToTrash",
    actionCtx,
  );
  const newFolderState = getActionState("newFolder", actionCtx);
  const newFolderWithItemsState = getActionState("newFolderWithItems", actionCtx);
  const requestDeleteSelection = () => {
    if (!activeTab) return;
    if (activeTab.location.provider === "volume") {
      const entries = resolveTabSelectionEntries(activeTab.id, activeTab.selection);
      const selectionSet = new Set(activeTab.selection);
      const fallback = activeTab.entries.filter((entry) => selectionSet.has(entry.id));
      const selected = entries.length > 0 ? entries : fallback;
      void useOperationsStore.getState().requestVolumeDelete({
        volume: activeTab.location.path,
        entries: selected.map((entry) => entry.name),
        totalSize: selected.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
      });
      return;
    }
    requestTrashForPaths(activeTab.selection);
  };
  const keyboardPreset = settings.general.keyboardPreset;
  const keybindings = settings.extras.keybindings;
  const explorerShortcut = (action: "cut" | "copy" | "paste" | "rename" | "delete" | "newFolder") =>
    configuredShortcutLabel(action, keyboardPreset, keybindings);
  const shortcutTooltip = (
    label: string,
    action: "cut" | "copy" | "paste" | "rename" | "delete" | "newFolder",
  ) => {
    const shortcut = explorerShortcut(action);
    return shortcut && shortcut !== label ? `${label} (${shortcut})` : label;
  };
  const fileToolbarActions = [
    {
      id: "cut" as const,
      label: t("shell.cut"),
      tooltip: shortcutTooltip(t("shell.cut"), "cut"),
      disabled: !activeTab || !cutState.enabled,
      icon: <ScissorsIcon size={15} />,
      onClick: () => {
        if (activeTab) void cutSelection(activeTab.id);
      },
    },
    {
      id: "copy" as const,
      label: t("shell.copy"),
      tooltip: shortcutTooltip(t("shell.copy"), "copy"),
      disabled: !activeTab || !copyState.enabled,
      icon: <CopyIcon size={14} />,
      onClick: () => {
        if (activeTab) void copySelection(activeTab.id);
      },
    },
    {
      id: "paste" as const,
      label: t("shell.paste"),
      tooltip: shortcutTooltip(t("shell.paste"), "paste"),
      disabled: !activeTab || !pasteState.enabled,
      icon: <PasteIcon size={15} />,
      onClick: () => {
        if (activeTab) void useClipboardStore.getState().paste(activeTab.id);
      },
    },
    {
      id: "rename" as const,
      label: t("browser.menu.rename"),
      tooltip: shortcutTooltip(t("browser.menu.rename"), "rename"),
      disabled: !activeTab || !renameState.enabled,
      icon: <PencilIcon size={14} />,
      onClick: () => {
        if (activeTab) requestRenameForSelection(activeTab.id);
      },
    },
    {
      id: "delete" as const,
      label: t("shell.delete"),
      tooltip: shortcutTooltip(t("shell.delete"), "delete"),
      disabled: !activeTab || !deleteState.enabled,
      icon: <TrashIcon size={15} />,
      onClick: () => {
        requestDeleteSelection();
      },
    },
  ];

  const toggleSidebar = () =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, sidebarCollapsed: !current.shell.sidebarCollapsed },
    }));
  const togglePreview = () =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, previewPaneOpen: !current.shell.previewPaneOpen },
    }));
  const viewShortcut = (id: string): string | undefined => {
    if (keyboardPreset === "macos-style") {
      return { icons: "Ctrl+1", details: "Ctrl+2", columns: "Ctrl+3", gallery: "Ctrl+4" }[id];
    }
    return {
      icons: "Ctrl+Shift+1…4",
      list: "Ctrl+Shift+5",
      details: "Ctrl+Shift+6",
      tiles: "Ctrl+Shift+7",
      content: "Ctrl+Shift+8",
      columns: "Ctrl+Shift+9",
      gallery: "Ctrl+Shift+0",
    }[id];
  };
  const viewMenuItems = (
    <>
      <MenuLabel>{t("browser.viewMenu.switchView")}</MenuLabel>
      {VIEW_DEFINITIONS.map((view) => (
        <MenuItem
          key={view.id}
          shortcut={viewShortcut(view.id)}
          icon={
            activeTab?.viewMode === view.id ? (
              <CheckIcon size={13} strokeWidth={2} />
            ) : (
              <span className="inline-block h-3 w-3" />
            )
          }
          onSelect={() => activeTab && updateViewPrefs(activeTab.id, { viewMode: view.id })}
        >
          {t(view.labelKey)}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuSub>
        <MenuSubTrigger data-testid="view-sort-submenu">{t("browser.sort.label")}</MenuSubTrigger>
        <MenuSubContent className="max-h-[320px] min-w-[210px] overflow-y-auto">
          {SORT_KEYS.map((item) => (
            <MenuItem
              key={item.key}
              data-testid={`view-sort-${item.key}`}
              icon={
                activeTab?.sortKey === item.key ? (
                  <CheckIcon size={13} strokeWidth={2} />
                ) : (
                  <span className="inline-block h-3 w-3" />
                )
              }
              onSelect={() => activeTab && setSort(activeTab.id, item.key)}
            >
              {t(SORT_LABELS[item.key])}
            </MenuItem>
          ))}
        </MenuSubContent>
      </MenuSub>
      <MenuSub>
        <MenuSubTrigger
          data-testid="view-group-submenu"
          disabled={!activeTab || !viewDefinition(activeTab.viewMode).supportsGrouping}
          title={
            activeTab && !viewDefinition(activeTab.viewMode).supportsGrouping
              ? t("browser.group.unsupported")
              : undefined
          }
        >
          {t("browser.group.label")}
        </MenuSubTrigger>
        <MenuSubContent>
          {GROUP_KEYS.map((item) => (
            <MenuItem
              key={item.key}
              icon={
                activeTab?.groupBy === item.key ? (
                  <CheckIcon size={13} strokeWidth={2} />
                ) : (
                  <span className="inline-block h-3 w-3" />
                )
              }
              onSelect={() => activeTab && setGroupBy(activeTab.id, item.key)}
            >
              {t(item.labelKey)}
            </MenuItem>
          ))}
        </MenuSubContent>
      </MenuSub>
      <MenuCheckboxItem
        checked={activeTab?.stacks ?? false}
        disabled={!activeTab || !viewDefinition(activeTab.viewMode).supportsStacks}
        onCheckedChange={(checked) => activeTab && setStacks(activeTab.id, checked === true)}
      >
        {t("browser.viewMenu.stacks")}
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuItem
        shortcut="Ctrl+="
        disabled={!activeTab}
        onSelect={() => activeTab && zoomView(activeTab.id, "in")}
      >
        {t("browser.viewMenu.zoomIn")}
      </MenuItem>
      <MenuItem
        shortcut="Ctrl+-"
        disabled={!activeTab}
        onSelect={() => activeTab && zoomView(activeTab.id, "out")}
      >
        {t("browser.viewMenu.zoomOut")}
      </MenuItem>
      <MenuItem
        shortcut="Ctrl+0"
        disabled={!activeTab}
        onSelect={() => activeTab && zoomView(activeTab.id, "reset")}
      >
        {t("browser.viewMenu.zoomReset")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={<SlidersIcon size={14} />} onSelect={openViewOptions}>
        {t("browser.viewMenu.viewOptions")}
      </MenuItem>
    </>
  );

  const toggleDetails = () =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, detailsPaneOpen: !current.shell.detailsPaneOpen },
    }));
  const goto = (location: Parameters<typeof navigate>[1]) => {
    if (activeTabId) void navigate(activeTabId, location, { recordRecent: true });
  };
  const standardPath = (id: string) => standardLocations.find((item) => item.id === id)?.path;
  const openStandard = (id: string) => {
    const path = standardPath(id);
    if (path) goto(localLocation(path));
  };
  const newWindow = async () => {
    try {
      await saveSessionNow();
      await api.createKestrelWindow(null);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  };
  const applicationsFolder = platform === "macos" ? "/Applications" : "/usr/share/applications";
  const openApplications = () => goto(localLocation(applicationsFolder));

  return (
    <div
      role="toolbar"
      aria-label={t("shell.commandBar")}
      data-testid="command-bar"
      data-focus-region="toolbar"
      tabIndex={-1}
      className="flex h-[var(--commandbar-height)] shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 focus:outline-none"
    >
      <div className="flex items-center gap-0.5">
        <IconButton
          label={t("shell.back")}
          tooltip={`${t("shell.back")} (Alt+Left)`}
          disabled={!isShell || !canBack}
          onClick={() => activeTab && void reverseNavigate(activeTab.id, "back")}
        >
          <ChevronLeftIcon />
        </IconButton>
        <IconButton
          label={t("shell.forward")}
          tooltip={`${t("shell.forward")} (Alt+Right)`}
          disabled={!isShell || !canForward}
          onClick={() => activeTab && void reverseNavigate(activeTab.id, "forward")}
        >
          <ChevronRightIcon />
        </IconButton>
        <IconButton
          label={t("shell.up")}
          tooltip={`${t("shell.up")} (Alt+Up)`}
          disabled={
            !isShell ||
            !canNavigate ||
            (activeTab?.location.provider !== "local" && activeTab?.location.provider !== "archive")
          }
          onClick={() => activeTab && void goUp(activeTab.id)}
        >
          <ChevronUpIcon />
        </IconButton>
        {isShell && activeTab?.loading ? (
          <IconButton
            label={t("shell.stop")}
            tooltip={t("shell.stop")}
            onClick={() => stopLoading(activeTab.id)}
          >
            <StopIcon size={13} />
          </IconButton>
        ) : (
          <IconButton
            label={t("shell.refresh")}
            tooltip={`${t("shell.refresh")} (F5)`}
            disabled={!isShell || !canNavigate}
            data-testid="command-refresh"
            onClick={() => {
              if (!activeTab) return;
              if (activeTab.location.provider === "computer") {
                void useNetworkStore.getState().loadOverview();
                void useNetworkStore.getState().refreshCloudRoots();
                void useNetworkStore.getState().discoverNetwork(true);
              } else if (activeTab.location.provider === "network") {
                void useNetworkStore.getState().discoverNetwork(true);
              } else {
                void refresh(activeTab.id);
              }
            }}
          >
            <RefreshIcon />
          </IconButton>
        )}
        <Menu>
          <MenuTrigger asChild>
            <IconButton
              label={t("browser.history")}
              tooltip={t("browser.history")}
              disabled={!isShell || !activeTab || activeTab.history.length === 0}
            >
              <HistoryIcon size={15} />
            </IconButton>
          </MenuTrigger>
          <MenuContent className="max-w-[360px] min-w-[240px]">
            <MenuLabel>{t("browser.history")}</MenuLabel>
            {activeTab?.history.map((entry, index) => (
              <MenuItem
                // biome-ignore lint/suspicious/noArrayIndexKey: history can revisit the same path; the index disambiguates entries
                key={`${index}:${entry.location.provider}:${entry.location.path}`}
                icon={
                  index === activeTab.historyIndex ? (
                    <CheckIcon size={13} strokeWidth={2} />
                  ) : entry.location.provider === "home" ? (
                    <HomeIcon size={13} />
                  ) : entry.location.provider === "recents" ? (
                    <ClockIcon size={13} />
                  ) : (
                    <FolderIcon size={13} />
                  )
                }
                onSelect={() => activeTab && void jumpToHistory(activeTab.id, index)}
              >
                <span className="flex min-w-0 flex-1 flex-col items-start">
                  <span className="max-w-[220px] truncate-1">
                    {entry.location.provider === "local"
                      ? pathBaseName(entry.location.path) || entry.location.path
                      : titleForLocation(entry.location)}
                  </span>
                  <span className="max-w-[220px] truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {entry.location.provider === "local"
                      ? entry.location.path
                      : titleForLocation(entry.location)}
                  </span>
                </span>
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </div>

      {isShell ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <AddressBar />
          <VolumeTabControls />
        </div>
      ) : (
        <div className="flex-1" />
      )}

      {isShell ? (
        <>
          <Menu>
            <Tooltip content={t("browser.goMenu")}>
              <MenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t("browser.goMenu")}
                  className="hidden h-[var(--control-height)] cursor-pointer items-center gap-1 rounded-[var(--radius-md)] px-2 text-[length:var(--text-md)] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:inline-flex"
                >
                  {allowLabels ? t("browser.goMenu") : <CompassIcon size={14} />}
                </button>
              </MenuTrigger>
            </Tooltip>
            <MenuContent className="min-w-[230px]">
              <MenuLabel>{t("browser.goMenu")}</MenuLabel>
              <MenuItem
                shortcut="Alt+Left"
                disabled={!canBack}
                onSelect={() => activeTab && void reverseNavigate(activeTab.id, "back")}
              >
                {t("shell.back")}
              </MenuItem>
              <MenuItem
                shortcut="Alt+Right"
                disabled={!canForward}
                onSelect={() => activeTab && void reverseNavigate(activeTab.id, "forward")}
              >
                {t("shell.forward")}
              </MenuItem>
              <MenuItem
                shortcut="Alt+Up"
                disabled={
                  activeTab?.location.provider !== "local" &&
                  activeTab?.location.provider !== "archive"
                }
                onSelect={() => activeTab && void goUp(activeTab.id)}
              >
                {t("browser.go.enclosingFolder")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={<ClockIcon size={14} />}
                shortcut={configuredShortcutLabel("goRecents", keyboardPreset, keybindings)}
                onSelect={() => goto(recentsLocation())}
              >
                {t("sidebar.recents")}
              </MenuItem>
              <MenuItem
                icon={<HomeIcon size={14} />}
                shortcut={configuredShortcutLabel("goHome", keyboardPreset, keybindings)}
                onSelect={() => goto(homeLocation())}
              >
                {t("sidebar.home")}
              </MenuItem>
              <MenuItem
                icon={<ImageIcon size={14} />}
                shortcut={configuredShortcutLabel("goGallery", keyboardPreset, keybindings)}
                onSelect={() => goto(galleryLocation())}
              >
                {t("sidebar.gallery")}
              </MenuItem>
              <MenuItem icon={<FolderIcon size={14} />} onSelect={() => openStandard("desktop")}>
                {t("sidebar.desktop")}
              </MenuItem>
              <MenuItem icon={<FolderIcon size={14} />} onSelect={() => openStandard("documents")}>
                {t("sidebar.documents")}
              </MenuItem>
              <MenuItem icon={<FolderIcon size={14} />} onSelect={() => openStandard("downloads")}>
                {t("sidebar.downloads")}
              </MenuItem>
              <MenuItem icon={<ImageIcon size={14} />} onSelect={() => openStandard("pictures")}>
                {t("sidebar.pictures")}
              </MenuItem>
              <MenuItem icon={<PlayIcon size={13} />} onSelect={() => openStandard("music")}>
                {t("sidebar.music")}
              </MenuItem>
              <MenuItem icon={<PlayIcon size={13} />} onSelect={() => openStandard("videos")}>
                {t("sidebar.videos")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={<HardDriveIcon size={14} />}
                data-testid="go-computer"
                onSelect={() => goto(computerLocation())}
              >
                {t("browser.go.computer")}
              </MenuItem>
              <MenuItem
                icon={<NetworkIcon size={14} />}
                data-testid="go-network"
                onSelect={() => goto(networkLocation())}
              >
                {t("sidebar.network")}
              </MenuItem>
              {cloudRoots
                .filter((root) => !root.hidden && root.exists)
                .slice(0, 6)
                .map((root) => (
                  <MenuItem
                    key={root.id}
                    icon={<CloudIcon size={14} />}
                    onSelect={() => goto(localLocation(root.path))}
                  >
                    {root.label}
                  </MenuItem>
                ))}
              {platform === "linux" || platform === "macos" ? (
                <MenuItem icon={<FolderIcon size={14} />} onSelect={openApplications}>
                  {t("sidebar.applications")}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuLabel>{t("sidebar.smartFolders")}</MenuLabel>
              {smartFolders.map((folder) => (
                <MenuItem
                  key={folder.id}
                  icon={<SearchIcon size={14} />}
                  onSelect={() => goto(smartFolderLocation(folder.id, folder.name))}
                >
                  <span className="truncate-1">{folder.name}</span>
                </MenuItem>
              ))}
              <MenuItem
                icon={<PlusIcon size={14} />}
                data-testid="menu-new-smart-folder"
                onSelect={() => openSmartFolderEditor({})}
              >
                {t("search.smart.new")}
              </MenuItem>
              <MenuItem
                icon={<CopyIcon size={14} />}
                onSelect={() => {
                  void exportSmartFolders().then((result) => {
                    if (!result) return;
                    useToastStore.getState().push({
                      title: t("search.smart.exported", { count: result.count, path: result.path }),
                      tone: "success",
                      durationMs: 3000,
                    });
                  });
                }}
              >
                {t("search.smart.export")}
              </MenuItem>
              <MenuItem
                icon={<FolderIcon size={14} />}
                onSelect={() => {
                  void importSmartFolders().then((result) => {
                    if (!result) return;
                    useToastStore.getState().push({
                      title: t("search.smart.imported", {
                        imported: result.imported,
                        skipped: result.skipped,
                      }),
                      tone: "success",
                      durationMs: 3000,
                    });
                  });
                }}
              >
                {t("search.smart.import")}
              </MenuItem>
              <MenuSeparator />
              <MenuLabel>{t("browser.recentFolders")}</MenuLabel>
              {recentFolders.length === 0 ? (
                <MenuItem disabled>{t("browser.noRecentFolders")}</MenuItem>
              ) : (
                recentFolders.map((recent) => (
                  <MenuItem
                    key={recent.path}
                    icon={<FolderIcon size={14} />}
                    onSelect={() => goto(localLocation(recent.path))}
                  >
                    <span className="truncate-1">{recent.name}</span>
                  </MenuItem>
                ))
              )}
            </MenuContent>
          </Menu>

          <div data-testid="toolbar-left-group" className="flex items-center gap-1">
            {itemVisible("new") ? (
              <div style={orderStyle("new")}>
                <Menu
                  onOpenChange={(open) => {
                    if (open) void loadTemplates();
                  }}
                >
                  <Tooltip content={t("browser.newMenu")}>
                    <MenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={t("browser.newMenu")}
                        data-testid="new-menu-button"
                        className="hidden h-[var(--control-height)] cursor-pointer items-center gap-1 rounded-[var(--radius-md)] bg-[var(--accent)] px-2.5 text-[length:var(--text-sm)] font-medium text-[var(--accent-on)] transition-colors hover:bg-[var(--accent-hover)] md:inline-flex"
                      >
                        <PlusIcon size={13} />
                        {allowLabels ? (
                          <span
                            className={
                              toolbarLabels === "auto" ? "hidden min-[1800px]:inline" : undefined
                            }
                          >
                            {t("shell.newItem")}
                          </span>
                        ) : null}
                      </button>
                    </MenuTrigger>
                  </Tooltip>
                  <MenuContent className="min-w-[230px]">
                    <MenuItem
                      icon={<PlusIcon size={14} />}
                      shortcut="Ctrl+T"
                      onSelect={() => createTab()}
                    >
                      {t("tabs.newTab")}
                    </MenuItem>
                    <MenuItem
                      icon={<PlusIcon size={14} />}
                      shortcut="Ctrl+N"
                      onSelect={() => void newWindow()}
                    >
                      {t("tabs.newWindow")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
                      icon={<FolderIcon size={14} />}
                      shortcut={configuredShortcutLabel("newFolder", keyboardPreset, keybindings)}
                      data-testid="new-menu-folder"
                      disabled={!newFolderState.enabled || !activeTabId}
                      title={
                        !newFolderState.enabled && newFolderState.reason
                          ? t(newFolderState.reason)
                          : undefined
                      }
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "folder")
                      }
                    >
                      {t("newMenu.folder")}
                    </MenuItem>
                    <MenuItem
                      icon={<LinkIcon size={14} />}
                      data-testid="new-menu-shortcut"
                      disabled={!newFolderState.enabled || !activeTabId || !activeTab}
                      title={
                        !newFolderState.enabled && newFolderState.reason
                          ? t(newFolderState.reason)
                          : undefined
                      }
                      onSelect={() => {
                        if (!activeTabId || !activeTab) return;
                        useLinksStore
                          .getState()
                          .openNewShortcut(activeTab.location.path, activeTab.id);
                      }}
                    >
                      {t("newMenu.shortcut")}
                    </MenuItem>
                    <MenuItem
                      icon={<ImageIcon size={14} />}
                      data-testid="new-menu-bitmap-image"
                      disabled={!newFolderState.enabled || !activeTabId}
                      title={
                        !newFolderState.enabled && newFolderState.reason
                          ? t(newFolderState.reason)
                          : undefined
                      }
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "bitmapImage")
                      }
                    >
                      {t("newMenu.bitmapImage")}
                    </MenuItem>
                    <MenuItem
                      icon={<FileIcon size={14} />}
                      data-testid="new-menu-word-document"
                      disabled={!newFolderState.enabled || !activeTabId}
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "wordDocument")
                      }
                    >
                      {t("newMenu.wordDocument")}
                    </MenuItem>
                    <MenuItem
                      icon={<FileIcon size={14} />}
                      data-testid="new-menu-powerpoint"
                      disabled={!newFolderState.enabled || !activeTabId}
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "powerPoint")
                      }
                    >
                      {t("newMenu.powerPoint")}
                    </MenuItem>
                    <MenuItem
                      icon={<FileIcon size={14} />}
                      shortcut={
                        configuredShortcutLabel("newTextDocument", keyboardPreset, keybindings) ===
                        "—"
                          ? undefined
                          : configuredShortcutLabel("newTextDocument", keyboardPreset, keybindings)
                      }
                      data-testid="new-menu-text-document"
                      disabled={!newFolderState.enabled || !activeTabId}
                      title={
                        !newFolderState.enabled && newFolderState.reason
                          ? t(newFolderState.reason)
                          : undefined
                      }
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "textDocument")
                      }
                    >
                      {t("newMenu.textDocument")}
                    </MenuItem>
                    <MenuItem
                      icon={<FileIcon size={14} />}
                      data-testid="new-menu-excel-worksheet"
                      disabled={!newFolderState.enabled || !activeTabId}
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "excelWorksheet")
                      }
                    >
                      {t("newMenu.excelWorksheet")}
                    </MenuItem>
                    <MenuItem
                      icon={<CompressIcon size={14} />}
                      data-testid="new-menu-zip-folder"
                      disabled={!newFolderState.enabled || !activeTabId}
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createNewItem(activeTabId, "zipFolder")
                      }
                    >
                      {t("newMenu.zipFolder")}
                    </MenuItem>
                    {templates.length > 0 ? (
                      <>
                        <MenuSeparator />
                        <MenuLabel>{t("newMenu.templates")}</MenuLabel>
                        {templates.map((template) => (
                          <MenuItem
                            key={template.id}
                            icon={<FileIcon size={14} />}
                            data-testid={`new-menu-template-${template.id}`}
                            disabled={!newFolderState.enabled || !activeTabId}
                            onSelect={() =>
                              activeTabId &&
                              void useRenameStore.getState().createNewItem(activeTabId, template.id)
                            }
                          >
                            {template.label}
                          </MenuItem>
                        ))}
                      </>
                    ) : null}
                    <MenuSeparator />
                    <MenuItem
                      icon={<FolderIcon size={14} />}
                      data-testid="new-menu-folder-with-items"
                      disabled={!newFolderWithItemsState.enabled || !activeTabId}
                      title={
                        !newFolderWithItemsState.enabled && newFolderWithItemsState.reason
                          ? t(newFolderWithItemsState.reason)
                          : undefined
                      }
                      onSelect={() =>
                        activeTabId &&
                        void useRenameStore.getState().createFolderWithSelection(activeTabId)
                      }
                    >
                      {t("browser.menuExtra.newFolderWithItems")}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            ) : null}

            {fileToolbarActions.map((action) =>
              itemVisible(action.id) ? (
                <div key={action.id} style={orderStyle(action.id)} className="hidden xl:block">
                  <ToolbarIconButton
                    testId={`toolbar-command-${action.id}`}
                    label={action.label}
                    tooltip={action.tooltip}
                    disabled={action.disabled}
                    preserveTitle
                    showLabel={showLabelsForIcon}
                    responsiveLabel={toolbarLabels === "auto"}
                    onClick={action.onClick}
                    icon={action.icon}
                  />
                </div>
              ) : null,
            )}

            {itemVisible("copyPath") ? (
              <div style={orderStyle("copyPath")} className="hidden xl:block">
                <ToolbarIconButton
                  testId="toolbar-command-copy-path"
                  label={t("browser.copyPathButton")}
                  tooltip={`${t("browser.copyPathButton")} (Ctrl+Shift+C)`}
                  disabled={!activeTab}
                  showLabel={showLabelsForIcon}
                  onClick={() => activeTab && void copyPaths(activeTab.id)}
                  icon={<CopyPathIcon size={15} />}
                />
              </div>
            ) : null}

            {itemVisible("splitPane") ? (
              <div style={orderStyle("splitPane")} className="hidden 2xl:block">
                <ToolbarIconButton
                  testId="toolbar-command-split"
                  label={t("phase14.panes.toggle")}
                  tooltip={`${t("phase14.panes.toggle")} (Ctrl+Shift+D)`}
                  active={splitEnabled}
                  showLabel={showLabelsForIcon}
                  onClick={() => toggleSplitPane()}
                  icon={<SplitPanesIcon size={15} />}
                />
              </div>
            ) : null}

            {itemVisible("commandPalette") ? (
              <div style={orderStyle("commandPalette")} className="hidden 2xl:block">
                <ToolbarIconButton
                  testId="toolbar-command-palette"
                  label={t("phase14.palette.open")}
                  tooltip={`${t("phase14.palette.open")} (Ctrl+Shift+P)`}
                  showLabel={showLabelsForIcon}
                  onClick={() => openCommandPalette()}
                  icon={<CommandIcon size={15} />}
                />
              </div>
            ) : null}

            {itemVisible("batchRename") ? (
              <div style={orderStyle("batchRename")} className="hidden 2xl:block">
                <ToolbarIconButton
                  testId="toolbar-command-batch-rename"
                  label={t("phase14.batch.open")}
                  tooltip={`${t("phase14.batch.open")} (Ctrl+Shift+F2)`}
                  disabled={!activeTab || activeTab.selection.length === 0}
                  showLabel={showLabelsForIcon}
                  onClick={() => activeTab && openBatchRename(activeTab.selection)}
                  icon={<BatchRenameIcon size={15} />}
                />
              </div>
            ) : null}

            {itemVisible("powerTools") ? (
              <div style={orderStyle("powerTools")} className="hidden 2xl:block">
                <ToolbarIconButton
                  testId="toolbar-command-power-tools"
                  label={t("phase14.tools.open")}
                  tooltip={`${t("phase14.tools.open")} (Ctrl+Alt+T)`}
                  showLabel={showLabelsForIcon}
                  onClick={() => openPowerTools()}
                  icon={<ZapIcon size={15} />}
                />
              </div>
            ) : null}

            {itemVisible("viewMenu") ? (
              <div style={orderStyle("viewMenu")}>
                <Menu>
                  <Tooltip content={t("shell.viewMenu")}>
                    <MenuTrigger asChild>
                      <button
                        type="button"
                        data-testid="toolbar-view-menu"
                        aria-label={t("shell.viewMenu")}
                        className={`hidden h-[var(--control-height)] cursor-pointer items-center gap-1 rounded-[var(--radius-md)] px-2 text-[length:var(--text-md)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:inline-flex ${
                          allowLabels ? "" : "md:px-1.5"
                        }`}
                      >
                        {allowLabels ? (
                          <>
                            {toolbarLabels === "auto" ? (
                              <ViewMenuIcon size={15} className="min-[1800px]:hidden" />
                            ) : null}
                            <span
                              className={
                                toolbarLabels === "auto" ? "hidden min-[1800px]:inline" : undefined
                              }
                            >
                              {t("shell.viewMenu")}
                            </span>
                          </>
                        ) : (
                          <ViewMenuIcon size={15} />
                        )}
                      </button>
                    </MenuTrigger>
                  </Tooltip>
                  <MenuContent className="max-h-[min(560px,calc(100vh-96px))] min-w-[250px] overflow-y-auto">
                    <MenuLabel>{t("shell.viewMenu")}</MenuLabel>
                    {viewMenuItems}
                    <MenuSeparator />
                    <MenuCheckboxItem
                      checked={!shell.sidebarCollapsed}
                      shortcut={configuredShortcutLabel(
                        "toggleSidebar",
                        keyboardPreset,
                        keybindings,
                      )}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          shell: { ...current.shell, sidebarCollapsed: checked !== true },
                        }))
                      }
                    >
                      {t("sidebar.showSidebar")}
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      checked={shell.previewPaneOpen}
                      shortcut={configuredShortcutLabel(
                        "togglePreviewPane",
                        keyboardPreset,
                        keybindings,
                      )}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          shell: { ...current.shell, previewPaneOpen: checked === true },
                        }))
                      }
                    >
                      {t("browser.viewMenu.previewPane")}
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      checked={shell.detailsPaneOpen}
                      shortcut={configuredShortcutLabel(
                        "toggleDetailsPane",
                        keyboardPreset,
                        keybindings,
                      )}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          shell: { ...current.shell, detailsPaneOpen: checked === true },
                        }))
                      }
                    >
                      {t("browser.viewMenu.detailsPane")}
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      checked={settings.sidebar.pathBarEnabled}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          sidebar: { ...current.sidebar, pathBarEnabled: checked === true },
                        }))
                      }
                    >
                      {t("settings.views.showPathBar")}
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      checked={settings.sidebar.navigationTree}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          sidebar: { ...current.sidebar, navigationTree: checked === true },
                        }))
                      }
                    >
                      {t("settings.views.navigationTree")}
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      checked={settings.views.showHidden}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          views: {
                            ...current.views,
                            showHidden: checked === true,
                            showProtectedOsFiles:
                              checked === true ? current.views.showProtectedOsFiles : false,
                          },
                        }))
                      }
                    >
                      {t("settings.views.showHidden")}
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      checked={settings.views.showExtensions}
                      onCheckedChange={(checked) =>
                        void mutate((current) => ({
                          ...current,
                          views: { ...current.views, showExtensions: checked === true },
                        }))
                      }
                    >
                      {t("settings.views.showExtensions")}
                    </MenuCheckboxItem>
                    <MenuSeparator />
                    <MenuItem
                      icon={<RefreshIcon size={14} />}
                      shortcut="F5"
                      onSelect={() => activeTab && void refresh(activeTab.id)}
                    >
                      {t("browser.menu.refresh")}
                    </MenuItem>
                    <MenuItem
                      icon={<PencilIcon size={14} />}
                      shortcut="Ctrl+L"
                      onSelect={beginAddressEdit}
                    >
                      {t("browser.editPath")}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            ) : null}

            {itemVisible("sortMenu") ? (
              <div style={orderStyle("sortMenu")} className="hidden xl:block">
                <Menu>
                  <Tooltip content={t("shell.sortBy")}>
                    <MenuTrigger asChild>
                      <button
                        type="button"
                        data-testid="toolbar-sort-menu"
                        aria-label={t("shell.sortBy")}
                        className="hidden h-[var(--control-height)] cursor-pointer items-center rounded-[var(--radius-md)] px-2 text-[length:var(--text-md)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:inline-flex"
                      >
                        {allowLabels ? (
                          <>
                            {toolbarLabels === "auto" ? (
                              <SortIcon size={15} className="min-[1800px]:hidden" />
                            ) : null}
                            <span
                              className={
                                toolbarLabels === "auto" ? "hidden min-[1800px]:inline" : undefined
                              }
                            >
                              {t("shell.sortBy")}
                              {activeTab ? (activeTab.sortDir === "asc" ? " ↑" : " ↓") : ""}
                            </span>
                          </>
                        ) : (
                          <SortIcon size={15} />
                        )}
                      </button>
                    </MenuTrigger>
                  </Tooltip>
                  <MenuContent className="min-w-[240px]" data-testid="sort-menu-content">
                    <MenuLabel>
                      {t("browser.sort.label")}:{" "}
                      {activeTab
                        ? `${t(SORT_LABELS[activeTab.sortKey])} (${
                            activeTab.sortKey === "modified" ||
                            activeTab.sortKey === "created" ||
                            activeTab.sortKey === "added"
                              ? activeTab.sortDir === "asc"
                                ? t("browser.sort.oldestFirst")
                                : t("browser.sort.newestFirst")
                              : activeTab.sortDir === "asc"
                                ? "A→Z"
                                : "Z→A"
                          })`
                        : "—"}
                    </MenuLabel>
                    {SORT_KEYS.filter((item) =>
                      ["name", "modified", "kind"].includes(item.key),
                    ).map((item) => (
                      <MenuItem
                        key={item.key}
                        data-testid={`sort-option-${item.key}`}
                        icon={
                          activeTab?.sortKey === item.key ? (
                            <CheckIcon size={13} strokeWidth={2} />
                          ) : (
                            <span className="inline-block h-3 w-3" />
                          )
                        }
                        onSelect={() => activeTab && setSort(activeTab.id, item.key)}
                      >
                        {t(SORT_LABELS[item.key])}
                      </MenuItem>
                    ))}
                    <MenuSub>
                      <MenuSubTrigger data-testid="sort-more">
                        {t("browser.sort.more")}
                      </MenuSubTrigger>
                      <MenuSubContent className="min-w-[210px]">
                        {SORT_KEYS.filter(
                          (item) => !["name", "modified", "kind"].includes(item.key),
                        ).map((item) => (
                          <MenuItem
                            key={item.key}
                            data-testid={`sort-option-${item.key}`}
                            icon={
                              activeTab?.sortKey === item.key ? (
                                <CheckIcon size={13} strokeWidth={2} />
                              ) : (
                                <span className="inline-block h-3 w-3" />
                              )
                            }
                            onSelect={() => activeTab && setSort(activeTab.id, item.key)}
                          >
                            {t(SORT_LABELS[item.key])}
                          </MenuItem>
                        ))}
                      </MenuSubContent>
                    </MenuSub>
                    <MenuSeparator />
                    <MenuItem
                      data-testid="sort-direction-asc"
                      icon={
                        activeTab?.sortDir === "asc" ? (
                          <CheckIcon size={13} strokeWidth={2} />
                        ) : (
                          <span className="inline-block h-3 w-3" />
                        )
                      }
                      shortcut={configuredShortcutLabel(
                        "sortAscending",
                        keyboardPreset,
                        keybindings,
                      )}
                      onSelect={() =>
                        activeTab && updateViewPrefs(activeTab.id, { sortDir: "asc" })
                      }
                    >
                      {t("browser.sort.ascending")}
                    </MenuItem>
                    <MenuItem
                      data-testid="sort-direction-desc"
                      icon={
                        activeTab?.sortDir === "desc" ? (
                          <CheckIcon size={13} strokeWidth={2} />
                        ) : (
                          <span className="inline-block h-3 w-3" />
                        )
                      }
                      shortcut={configuredShortcutLabel(
                        "sortDescending",
                        keyboardPreset,
                        keybindings,
                      )}
                      onSelect={() =>
                        activeTab && updateViewPrefs(activeTab.id, { sortDir: "desc" })
                      }
                    >
                      {t("browser.sort.descending")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuSub>
                      <MenuSubTrigger
                        data-testid="sort-group-by"
                        disabled={
                          !activeTab || !viewDefinition(activeTab.viewMode).supportsGrouping
                        }
                        title={
                          activeTab && !viewDefinition(activeTab.viewMode).supportsGrouping
                            ? t("browser.group.unsupported")
                            : undefined
                        }
                      >
                        {t("browser.group.label")}
                      </MenuSubTrigger>
                      <MenuSubContent className="min-w-[200px]">
                        {GROUP_KEYS.map((item) => (
                          <MenuItem
                            key={item.key}
                            data-testid={`group-option-${item.key}`}
                            icon={
                              activeTab?.groupBy === item.key ? (
                                <CheckIcon size={13} strokeWidth={2} />
                              ) : (
                                <span className="inline-block h-3 w-3" />
                              )
                            }
                            onSelect={() => activeTab && setGroupBy(activeTab.id, item.key)}
                          >
                            {t(item.labelKey)}
                          </MenuItem>
                        ))}
                      </MenuSubContent>
                    </MenuSub>
                  </MenuContent>
                </Menu>
              </div>
            ) : null}

            {itemVisible("viewSwitcher") ? (
              <div style={orderStyle("viewSwitcher")}>
                <Menu>
                  <MenuTrigger asChild>
                    <IconButton
                      label={t("browser.viewMenu.label")}
                      tooltip={`${t("browser.viewMenu.label")}: ${
                        activeTab ? t(viewDefinition(activeTab.viewMode).labelKey) : ""
                      }`}
                      data-testid="view-switcher"
                    >
                      <LayoutGridIcon size={15} />
                    </IconButton>
                  </MenuTrigger>
                  <MenuContent className="min-w-[250px]">{viewMenuItems}</MenuContent>
                </Menu>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      <div className={isShell ? "flex min-w-0 flex-[1.5] xl:max-w-[560px]" : "flex min-w-0 flex-1"}>
        <SearchBox />
      </div>

      <div data-testid="toolbar-right-group" className="flex items-center gap-0.5">
        {rightOrder.map((id) => {
          if (id === "quickLook") {
            return (
              <ToolbarIconButton
                key={id}
                label={t("preview.quickLook.open")}
                tooltip={`${t("preview.quickLook.open")} (Space)`}
                testId="commandbar-quicklook"
                showLabel={showLabelsForIcon}
                disabled={
                  !isShell ||
                  !activeTab ||
                  activeTab.selection.length === 0 ||
                  settings.preview.quickLookEnabled === false ||
                  activeTab.location.provider === "trash"
                }
                onClick={() => activeTab && usePreviewStore.getState().openQuickLook(activeTab.id)}
                icon={<EyeIcon size={15} />}
              />
            );
          }
          if (id === "sidebar") {
            return (
              <ToolbarIconButton
                key={id}
                testId="toolbar-command-sidebar"
                label={t("shell.toggleSidebar")}
                tooltip={t("shell.toggleSidebar")}
                showLabel={showLabelsForIcon}
                active={!shell.sidebarCollapsed}
                onClick={toggleSidebar}
                icon={<SidebarIcon size={15} />}
              />
            );
          }
          if (id === "preview") {
            return (
              <ToolbarIconButton
                key={id}
                testId="toolbar-command-preview"
                label={t("shell.togglePreview")}
                tooltip={t("shell.togglePreview")}
                showLabel={showLabelsForIcon}
                active={shell.previewPaneOpen}
                onClick={togglePreview}
                icon={<PreviewPaneIcon size={15} />}
              />
            );
          }
          if (id === "details") {
            return (
              <ToolbarIconButton
                key={id}
                testId="toolbar-command-details"
                label={t("shell.toggleDetails")}
                tooltip={t("shell.toggleDetails")}
                showLabel={showLabelsForIcon}
                active={shell.detailsPaneOpen}
                onClick={toggleDetails}
                icon={<DetailsPaneIcon size={15} />}
              />
            );
          }
          return (
            <ToolbarIconButton
              key={id}
              testId="toolbar-command-settings"
              label={t("shell.openSettings")}
              tooltip={t("shell.openSettings")}
              showLabel={showLabelsForIcon}
              onClick={() => openSettings()}
              icon={<SettingsIcon size={15} />}
            />
          );
        })}
      </div>

      <Menu>
        <MenuTrigger asChild>
          <IconButton label={t("shell.moreActions")} tooltip={t("shell.moreActions")}>
            <MoreHorizontalIcon />
          </IconButton>
        </MenuTrigger>
        <MenuContent
          align="end"
          className="max-h-[min(560px,calc(100vh-96px))] min-w-[230px] overflow-y-auto"
        >
          {isShell ? (
            <>
              <MenuItem
                icon={<RefreshIcon size={14} />}
                shortcut="Ctrl+Z"
                disabled={!undoHistory}
                data-testid="menu-undo"
                onSelect={() => void undoOperation()}
              >
                {undoHistory
                  ? t("operations.undoNamed", { action: historyDescriptorLabel(undoHistory) })
                  : t("operations.undo")}
              </MenuItem>
              <MenuItem
                icon={<RefreshIcon size={14} />}
                shortcut={
                  settings.general.keyboardPreset === "macos-style" ? "Ctrl+Shift+Z" : "Ctrl+Y"
                }
                disabled={!redoHistory}
                data-testid="menu-redo"
                onSelect={() => void redoOperation()}
              >
                {redoHistory
                  ? t("operations.redoNamed", { action: historyDescriptorLabel(redoHistory) })
                  : t("operations.redo")}
              </MenuItem>
              <MenuItem
                icon={<GaugeIcon size={14} />}
                onSelect={openJobCenter}
                data-testid="menu-job-center"
              >
                {t("operations.jobCenter.open")}
                {operationJobCount > 0 ? ` (${operationJobCount})` : ""}
              </MenuItem>
              <MenuItem
                icon={<CommandIcon size={14} />}
                shortcut="Ctrl+Shift+P"
                data-testid="menu-command-palette"
                onSelect={() => openCommandPalette()}
              >
                {t("phase14.palette.open")}
              </MenuItem>
              <MenuItem
                icon={<BatchRenameIcon size={14} />}
                shortcut="Ctrl+Shift+F2"
                disabled={!activeTab || activeTab.selection.length === 0}
                data-testid="menu-batch-rename"
                onSelect={() => activeTab && openBatchRename(activeTab.selection)}
              >
                {t("phase14.batch.open")}
              </MenuItem>
              <MenuItem
                icon={<ZapIcon size={14} />}
                shortcut="Ctrl+Alt+T"
                data-testid="menu-power-tools"
                onSelect={() => openPowerTools()}
              >
                {t("phase14.tools.open")}
              </MenuItem>
              <MenuItem
                icon={<SplitPanesIcon size={14} />}
                shortcut="Ctrl+Shift+D"
                data-testid="menu-toggle-split"
                onSelect={() => toggleSplitPane()}
              >
                {splitEnabled ? t("phase14.panes.closeSplit") : t("phase14.panes.toggle")}
              </MenuItem>
              {splitEnabled ? (
                <MenuItem
                  data-testid="menu-toggle-linked-navigation"
                  onSelect={() => setLinkedNavigation(!linkedNavigation)}
                >
                  {linkedNavigation
                    ? t("phase14.panes.unlinkNavigation")
                    : t("phase14.panes.linkNavigation")}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem
                icon={<ScissorsIcon size={14} />}
                shortcut={explorerShortcut("cut")}
                disabled={!activeTab || !cutState.enabled}
                title={!cutState.enabled && cutState.reason ? t(cutState.reason) : undefined}
                onSelect={() => activeTab && void cutSelection(activeTab.id)}
              >
                {t("browser.menu.cut")}
              </MenuItem>
              <MenuItem
                icon={<CopyIcon size={14} />}
                shortcut={explorerShortcut("copy")}
                disabled={!activeTab || !copyState.enabled}
                onSelect={() => activeTab && void copySelection(activeTab.id)}
              >
                {t("browser.menu.copy")}
              </MenuItem>
              <MenuItem
                icon={<PasteIcon size={14} />}
                shortcut={explorerShortcut("paste")}
                disabled={!activeTab || !pasteState.enabled}
                title={!pasteState.enabled && pasteState.reason ? t(pasteState.reason) : undefined}
                onSelect={() => activeTab && void useClipboardStore.getState().paste(activeTab.id)}
              >
                {t("browser.menu.paste")}
              </MenuItem>
              <MenuItem
                icon={<LinkIcon size={14} />}
                shortcut="Ctrl+Shift+V"
                data-testid="command-paste-shortcut"
                disabled={activeTab?.location.provider !== "local" || !clipboardHasFiles}
                onSelect={() => {
                  if (!activeTab) return;
                  void useLinksStore.getState().pasteShortcut(activeTab.id);
                }}
              >
                {t("browser.menu.pasteShortcut")}
              </MenuItem>
              <MenuItem
                icon={<PencilIcon size={14} />}
                shortcut={explorerShortcut("rename")}
                data-testid="command-rename"
                disabled={!activeTab || !renameState.enabled}
                title={
                  !renameState.enabled && renameState.reason ? t(renameState.reason) : undefined
                }
                onSelect={() => activeTab && requestRenameForSelection(activeTab.id)}
              >
                {t("browser.menu.rename")}
              </MenuItem>
              <MenuItem
                icon={<TrashIcon size={14} />}
                shortcut={explorerShortcut("delete")}
                data-testid="command-delete"
                disabled={!activeTab || !deleteState.enabled}
                title={
                  !deleteState.enabled && deleteState.reason ? t(deleteState.reason) : undefined
                }
                onSelect={() => requestDeleteSelection()}
              >
                {t("shell.delete")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={<LinkIcon size={14} />}
                data-testid="command-make-alias"
                disabled={
                  activeTab?.location.provider !== "local" || activeTab.selection.length === 0
                }
                onSelect={() => {
                  if (!activeTab) return;
                  void useLinksStore
                    .getState()
                    .makeAlias(activeTab.id, activeTab.selection, "default");
                }}
              >
                {platform === "windows"
                  ? t("browser.menu.makeAlias")
                  : t("browser.menu.makeAliasLinux")}
              </MenuItem>
              <MenuItem
                icon={<CompressIcon size={14} />}
                data-testid="command-compress"
                disabled={
                  !activeTab ||
                  activeTab.selection.length === 0 ||
                  !["local", "search", "smart-folder", "gallery"].includes(
                    activeTab.location.provider,
                  )
                }
                onSelect={() => {
                  if (!activeTab || activeTab.selection.length === 0) return;
                  const browser = useBrowserStore.getState();
                  const directory =
                    activeTab.location.provider === "local"
                      ? activeTab.location.path
                      : (parentPath(activeTab.selection[0] ?? "", platform) ??
                        activeTab.location.path);
                  void useArchivesStore.getState().openCompressDialog({
                    tabId: activeTab.id,
                    directory,
                    sources: [...activeTab.selection],
                  });
                  void browser;
                }}
              >
                {t("browser.menu.compressDialog")}
              </MenuItem>
              <MenuSeparator />
              <DeveloperMenus
                variant="dropdown"
                path={
                  activeTab?.location.provider === "local"
                    ? selectedPaths.length === 1
                      ? selectedPaths[0]
                      : activeTab.location.path
                    : null
                }
                paths={
                  activeTab?.location.provider === "local"
                    ? selectedPaths.length > 0
                      ? selectedPaths
                      : [activeTab.location.path]
                    : []
                }
                terminalTriggerTestId="command-open-terminal"
                editorTriggerTestId="command-open-editor"
                terminalItemPrefix="command-terminal"
                editorItemPrefix="command-editor"
                terminalDisabled={activeTab?.location.provider !== "local"}
              />
              <MenuSub
                onOpenChange={(open) => {
                  if (open) void useActionsStore.getState().loadCatalog();
                }}
              >
                <MenuSubTrigger
                  icon={<SlidersIcon size={14} />}
                  data-testid="command-actions-submenu"
                >
                  {t("actions.menu")}
                </MenuSubTrigger>
                <MenuSubContent className="min-w-[240px]">
                  <MenuLabel>{t("actions.builtinHeading")}</MenuLabel>
                  {builtinActions.map((builtin) => (
                    <MenuItem
                      key={builtin.id}
                      data-testid={`command-action-${builtin.id}`}
                      disabled={!builtin.available || !selectionIsRealFiles}
                      title={
                        !builtin.available ? (builtin.unavailableReason ?? undefined) : undefined
                      }
                      onSelect={() =>
                        void useActionsStore.getState().requestRunAction(builtin.id, selectedPaths)
                      }
                    >
                      {builtin.name}
                    </MenuItem>
                  ))}
                  <MenuSeparator />
                  <MenuLabel>{t("actions.userHeading")}</MenuLabel>
                  {customActions.length === 0 ? (
                    <MenuItem disabled>{t("actions.empty")}</MenuItem>
                  ) : (
                    customActions.map((action) => (
                      <MenuItem
                        key={action.id}
                        data-testid={`command-action-${action.id}`}
                        disabled={!selectionIsRealFiles}
                        onSelect={() =>
                          void useActionsStore.getState().requestRunAction(action.id, selectedPaths)
                        }
                      >
                        {action.name}
                      </MenuItem>
                    ))
                  )}
                </MenuSubContent>
              </MenuSub>
              <MenuSub>
                <MenuSubTrigger
                  icon={<ShareIcon size={14} />}
                  data-testid="command-share"
                  disabled={!selectionIsRealFiles}
                >
                  {t("browser.menuExtra.share")}
                </MenuSubTrigger>
                <MenuSubContent className="min-w-[240px]">
                  <MenuItem
                    data-testid="command-share-nearby"
                    disabled={!selectionIsRealFiles}
                    onSelect={() => sendViaNearby(selectedPaths)}
                  >
                    {t("share.sendNearby")}
                  </MenuItem>
                  <MenuItem
                    data-testid="command-share-os"
                    disabled={!selectionIsRealFiles}
                    onSelect={() => void shareWithOs(selectedPaths)}
                  >
                    {t("share.shareWithOs")}
                  </MenuItem>
                  <MenuItem
                    data-testid="command-share-copy-path"
                    disabled={!activeTab}
                    onSelect={() => activeTab && void copyPaths(activeTab.id)}
                  >
                    {t("share.copyPath")}
                  </MenuItem>
                  {selectionIsCloud ? (
                    <>
                      <MenuSeparator />
                      <MenuLabel>{t("share.cloudHeading")}</MenuLabel>
                      {shareableCloudActions.length === 0 ? (
                        <MenuItem disabled data-testid="command-share-cloud-none">
                          {t("share.cloudUnavailable")}
                        </MenuItem>
                      ) : (
                        shareableCloudActions.map((action) => (
                          <MenuItem
                            key={action.id}
                            data-testid={`command-share-cloud-${action.id}`}
                            disabled={!action.detail && !action.target && action.commandId == null}
                            onSelect={() => void runCloudAction(selectedPaths, action)}
                          >
                            {action.label}
                          </MenuItem>
                        ))
                      )}
                    </>
                  ) : null}
                </MenuSubContent>
              </MenuSub>
              <MenuSeparator />
              <MenuItem
                icon={<PlusIcon size={14} />}
                disabled={!activeTab}
                onSelect={() => activeTab && duplicateTab(activeTab.id)}
              >
                {t("tabs.duplicate")}
              </MenuItem>
              <MenuItem
                icon={<PlusIcon size={14} />}
                disabled={!activeTab}
                onSelect={() => activeTab && void moveTabToNewWindow(activeTab.id)}
              >
                {t("tabs.moveToNewWindow")}
              </MenuItem>
              <MenuItem icon={<PlusIcon size={14} />} onSelect={() => void mergeAllWindows()}>
                {t("tabs.mergeAllWindows")}
              </MenuItem>
              <MenuSeparator />
            </>
          ) : null}
          <MenuItem
            icon={<SlidersIcon size={14} />}
            data-testid="menu-customize-toolbar"
            onSelect={openToolbarCustomize}
          >
            {t("toolbar.menuItem")}
          </MenuItem>
          <MenuItem
            icon={<InfoIcon size={14} />}
            shortcut="F1"
            data-testid="menu-keyboard-shortcuts"
            onSelect={() => openHelp("shortcuts")}
          >
            {t("help.shortcutsMenu")}
          </MenuItem>
          <MenuItem
            icon={<InfoIcon size={14} />}
            data-testid="menu-help"
            onSelect={() => openHelp("guide")}
          >
            {t("help.menuItem")}
          </MenuItem>
          <MenuItem
            icon={<HeartIcon size={14} />}
            data-testid="menu-sponsor"
            onSelect={() => void openSponsorPage()}
          >
            {t("settings.about.sponsorButton")}
          </MenuItem>
          <MenuItem icon={<SlidersIcon size={14} />} onSelect={() => void resetSection("shell")}>
            {t("shell.resetLayout")}
          </MenuItem>
          {import.meta.env.DEV ? (
            <>
              <MenuSeparator />
              <MenuLabel>{t("shell.devViews")}</MenuLabel>
              <MenuItem icon={<GaugeIcon size={14} />} onSelect={() => setDevView("harness")}>
                {t("shell.viewHarness")}
              </MenuItem>
              <MenuItem icon={<InfoIcon size={14} />} onSelect={() => setDevView("spike")}>
                {t("shell.viewSpike")}
              </MenuItem>
            </>
          ) : null}
          <MenuSeparator />
          <MenuItem icon={<SettingsIcon size={14} />} onSelect={() => openSettings()}>
            {t("shell.openSettings")}
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
