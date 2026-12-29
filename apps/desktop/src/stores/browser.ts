// Phase 2 browser store: tabs, history, local directory streaming, selection,
// sorting, favorites, recents and multi-window session coordination.

import { create } from "zustand";
import { t } from "@/i18n";
import {
  archiveLocationFor,
  archiveNameOf,
  archiveRootLocation,
  isArchiveFileName,
  isNestedArchiveEntryName,
  parseArchiveEntryId,
  parseArchivePath,
} from "@/lib/archivePath";
import { parentPath } from "@/lib/dragRules";
import { api, isTauriRuntime, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ColumnConfig,
  DirectoryChangedEvent,
  Entry,
  ErrorEnvelope,
  FavoriteItem,
  FolderViewPrefs,
  GridSpacingKey,
  GroupKey,
  IconSizeKey,
  LabelPosition,
  OpenedVolume,
  OperationJob,
  RecentItem,
  RootInfo,
  SearchRequest,
  StandardLocation,
  TabLocation,
  TabSession,
  TagRecord,
  TextSizeKey,
  ViewMode,
  WindowSession,
  WorkspaceDefinition,
} from "@/lib/ipc/types";
import {
  parseGallerySpec,
  parseSearchSpec,
  type SearchTabSpec,
  searchItemToEntry,
  searchLocation,
} from "@/lib/search/searchTab";
import {
  invertSelection as invertSelectionIds,
  moveSelectionTo,
  rangeSelection as rangeSelectionIds,
  toggleSelection as toggleSelectionIds,
  unionOrderedSelection,
} from "@/lib/selection";
import { sortEntries } from "@/lib/sorting";
import { browserEntryVisible } from "@/lib/viewFormat";
import {
  applyFolderPrefs,
  archiveDefaultColumns,
  defaultTabViewPrefs,
  normalizeColumns,
  prefsToFolderMemory,
  type SortDir,
  type SortKey,
  type TabViewPrefs,
  viewPresetFields,
} from "@/lib/views";
import {
  decodeVolumeEntryId,
  formatVolumeLocationFromParts,
  volumeStableIdOfPath,
} from "@/lib/volumePath";
import { useNetworkStore } from "@/stores/network";
import { setOperationCompletedHandler, startOperation } from "@/stores/operations";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

export { naturalCompare, sortEntries } from "@/lib/sorting";
export type { SortDir, SortKey };

export interface HistoryEntry {
  location: TabLocation;
  selection: string[];
  anchorId: string | null;
}

export type PaneId = "primary" | "secondary";

export interface TabState {
  id: string;
  title: string;
  /** Phase 14.01: which split-view pane owns this tab. */
  pane: PaneId;
  /** Phase 14.08: pinned tabs cannot be closed until unpinned. */
  pinned: boolean;
  location: TabLocation;
  history: HistoryEntry[];
  historyIndex: number;
  entries: Entry[];
  loading: boolean;
  streaming: boolean;
  loadingStartedAt: number;
  error: ErrorEnvelope | null;
  selection: string[];
  anchorId: string | null;
  activeId: string | null;
  sortKey: SortKey;
  sortDir: SortDir;
  viewMode: ViewMode;
  groupBy: GroupKey;
  stacks: boolean;
  iconSize: IconSizeKey;
  textSize: TextSizeKey;
  gridSpacing: GridSpacingKey;
  labelPosition: LabelPosition;
  showItemInfo: boolean;
  showIconPreview: boolean;
  relativeDates: boolean;
  calculateAllSizes: boolean;
  columns: ColumnConfig[];
  columnWidth: number;
  columnWidths: Record<string, number>;
  galleryZoom: number;
  /** Phase 14.08: bound per-folder default view preset id. */
  presetId: string | null;
  folderSizes: Record<string, number>;
  collapsedGroups: string[];
  requestId: string | null;
  selectAfterLoad: string | null;
  lastLoadedAt: number;
  /** Phase 8 search/Smart Folder/Gallery metadata. */
  searchMeta: SearchTabMeta | null;
  searchHighlight: string[];
  searchError: string | null;
  /** Phase 11 in-memory archive password (never persisted) + listing metadata. */
  archivePassword: string | null;
  archiveFormat: string | null;
  archiveEncrypted: boolean;
  archiveWarnings: string[];
  archiveRarAdapter: boolean;
  /** Phase 15 volume session info (filesystem, capabilities, write state). */
  volumeInfo: OpenedVolume | null;
}

export interface SearchTabMeta {
  total: number;
  scanned: number;
  tookMs: number;
  source: "indexed" | "live" | "mixed";
  cancelled: boolean;
  truncated: boolean;
  warnings: string[];
}

function loadableProvider(provider: string): boolean {
  return (
    provider === "local" ||
    provider === "trash" ||
    provider === "tag" ||
    provider === "search" ||
    provider === "smart-folder" ||
    provider === "gallery" ||
    provider === "archive" ||
    provider === "volume"
  );
}

function cancelRequestFor(provider: string, requestId: string): void {
  if (provider === "search" || provider === "smart-folder") {
    void api.cancelSearch(requestId).catch(() => {});
  } else if (provider !== "gallery" && provider !== "archive") {
    void api.cancelStream(requestId).catch(() => {});
  }
}

function sameArchiveRoot(a: string, b: string): boolean {
  const left = parseArchivePath(a).archives[0] ?? "";
  const right = parseArchivePath(b).archives[0] ?? "";
  if (!left || !right) return false;
  const platform = useBrowserStore.getState().platform;
  return samePath(left, right, platform);
}

interface ClosedTab {
  title: string;
  location: TabLocation;
  history: HistoryEntry[];
  historyIndex: number;
  sortKey: SortKey;
  sortDir: SortDir;
  viewPrefs: TabViewPrefs;
  pane?: PaneId;
}

interface BrowserState {
  windowLabel: string;
  platform: string;
  home: string;
  standardLocations: StandardLocation[];
  roots: RootInfo[];
  favorites: FavoriteItem[];
  recents: RecentItem[];
  tabs: TabState[];
  activeTabId: string | null;
  closedTabs: ClosedTab[];
  initialized: boolean;
  initError: ErrorEnvelope | null;
  /** Phase 14.01 dual pane state. */
  splitEnabled: boolean;
  splitOrientation: "horizontal" | "vertical";
  /** Primary pane share of the available width/height (0.2..0.8). */
  splitRatio: number;
  activePane: PaneId;
  paneActiveTabIds: Record<PaneId, string | null>;
  linkedNavigation: boolean;

  init: (windowLabel: string, initialLocation?: TabLocation | null) => Promise<void>;
  navigate: (
    tabId: string,
    location: TabLocation,
    options?: {
      replace?: boolean;
      selectAfterLoad?: string;
      recordRecent?: boolean;
      recordSearch?: boolean;
      skipLinked?: boolean;
    },
  ) => Promise<void>;
  reverseNavigate: (tabId: string, direction: "back" | "forward") => Promise<void>;
  jumpToHistory: (tabId: string, index: number) => Promise<void>;
  stopLoading: (tabId: string) => void;
  goUp: (tabId: string) => Promise<void>;
  refresh: (tabId: string) => Promise<void>;
  retry: (tabId: string) => Promise<void>;
  handleDirectoryChanged: (event: DirectoryChangedEvent) => void;
  handleOperationCompleted: (job: OperationJob) => void;
  refreshAllTabs: () => Promise<void>;
  refreshTagAnnotations: () => Promise<void>;
  refreshVirtualTabs: () => Promise<void>;
  updateSearchTab: (
    tabId: string,
    spec: SearchTabSpec,
    options?: { recordSearch?: boolean },
  ) => Promise<void>;
  reportScroll: (tabId: string, scrollTop: number) => void;
  getHistoryScroll: (tabId: string, index: number) => number;
  reportViewScroll: (tabId: string, view: ViewMode, scrollTop: number) => void;
  getViewScroll: (tabId: string, view: ViewMode, historyIndex: number) => number;

  setSort: (tabId: string, key: SortKey) => void;
  resortTabs: () => void;
  updateViewPrefs: (
    tabId: string,
    patch: Partial<TabViewPrefs>,
    options?: { saveMemory?: boolean },
  ) => void;
  setViewMode: (tabId: string, mode: ViewMode) => void;
  setGroupBy: (tabId: string, groupBy: GroupKey) => void;
  setStacks: (tabId: string, stacks: boolean) => void;
  zoomView: (tabId: string, direction: "in" | "out" | "reset") => void;
  toggleGroupCollapsed: (tabId: string, groupId: string) => void;
  setColumns: (tabId: string, columns: ColumnConfig[]) => void;
  calculateFolderSizes: (tabId: string, paths?: string[]) => Promise<void>;
  applyViewDefaults: (tabId: string) => Promise<void>;
  applyViewToAllFolders: (tabId: string) => Promise<void>;
  resetFolderView: (tabId: string) => Promise<void>;
  resetAllFolderViews: () => Promise<void>;

  selectOnly: (tabId: string, id: string) => void;
  toggleSelect: (tabId: string, id: string) => void;
  selectRange: (tabId: string, id: string, additive?: boolean) => void;
  selectAll: (tabId: string) => void;
  clearSelection: (tabId: string) => void;
  invertSelection: (tabId: string) => void;
  setSelection: (tabId: string, ids: string[]) => void;
  moveActive: (
    tabId: string,
    move: "up" | "down" | "home" | "end" | "pageup" | "pagedown",
    extend: boolean,
  ) => string | null;
  moveActiveTo: (tabId: string, id: string, extend: boolean, focusOnly?: boolean) => void;
  openEntry: (tabId: string, entry: Entry) => Promise<void>;
  openSelected: (tabId: string) => Promise<void>;
  copyPaths: (tabId: string, ids?: string[]) => Promise<void>;

  toggleFavorite: (item: { path: string; name: string; kind: "folder" | "file" }) => Promise<void>;
  reorderFavorites: (items: FavoriteItem[]) => Promise<void>;
  refreshRecents: () => Promise<void>;
  removeRecent: (path: string) => Promise<void>;
  clearRecents: () => Promise<void>;
  revealInFolder: (filePath: string, newTab?: boolean) => Promise<void>;

  createTab: (
    location?: TabLocation,
    options?: {
      activate?: boolean;
      index?: number;
      selectAfterLoad?: string;
      pane?: PaneId;
    },
  ) => string;
  setActiveTab: (tabId: string) => void;
  closeTab: (tabId: string, options?: { force?: boolean }) => void;
  closeOtherTabs: (tabId: string) => void;
  closeTabsToRight: (tabId: string) => void;
  duplicateTab: (tabId: string) => string | null;
  newTabToRight: (tabId: string) => string;
  reopenClosedTab: () => void;
  reorderTabs: (fromIndex: number, toIndex: number) => void;
  adoptDroppedTab: (payload: DroppedTabPayload, index?: number) => string;
  moveTabToNewWindow: (tabId: string) => Promise<void>;
  openLocationInNewWindow: (location: TabLocation) => Promise<void>;
  mergeAllWindows: () => Promise<void>;
  saveSessionNow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  unlockArchive: (tabId: string, password: string) => Promise<void>;
  /** Phase 14.01 dual pane + Phase 14.08 pinned tabs. */
  setActivePane: (pane: PaneId) => void;
  toggleSplitPane: () => void;
  closeSplitPane: () => void;
  setSplitOrientation: (orientation: "horizontal" | "vertical") => void;
  setSplitRatio: (ratio: number) => void;
  setLinkedNavigation: (linked: boolean) => void;
  togglePinTab: (tabId: string) => void;
  copyMoveToOtherPane: (tabId: string, move: boolean) => Promise<boolean>;
  openWorkspace: (workspace: WorkspaceDefinition) => void;
}

/** In-memory payload used when a tab is dragged onto another window's tab strip. */
export interface DroppedTabPayload {
  location: TabLocation;
  title?: string;
  history?: { location: TabLocation; selection: string[]; anchorId: string | null }[];
  historyIndex?: number;
  viewPrefs?: Partial<TabViewPrefs>;
}

const scrollStore = new Map<string, number>();
const historyScrollStore = new Map<string, number>();
const viewScrollStore = new Map<string, number>();
interface PendingViewSave {
  timer: ReturnType<typeof setTimeout>;
  provider: string;
  path: string;
  prefs: TabViewPrefs;
}
const pendingViewSaves = new Map<string, PendingViewSave>();
const sizePendingPaths = new Set<string>();
let tabCounter = 0;
let requestCounter = 0;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function newTabId(): string {
  tabCounter += 1;
  return `tab-${Date.now()}-${tabCounter}`;
}

export function homeLocation(): TabLocation {
  return { provider: "home", path: "", display: t("sidebar.home") };
}

export function recentsLocation(): TabLocation {
  return { provider: "recents", path: "", display: t("sidebar.recents") };
}

export function trashLocation(): TabLocation {
  return { provider: "trash", path: "", display: t("sidebar.trash") };
}

export function computerLocation(): TabLocation {
  const windows = useBrowserStore.getState().platform === "windows";
  return {
    provider: "computer",
    path: "",
    display: t(windows ? "computer.thisPc" : "computer.computer"),
  };
}

export function networkLocation(): TabLocation {
  return { provider: "network", path: "", display: t("network.title") };
}

export function tagLocation(tagId: string, name: string): TabLocation {
  return { provider: "tag", path: tagId, display: name };
}

export function localLocation(path: string): TabLocation {
  return { provider: "local", path, display: path };
}

export function galleryLocation(spec: TabLocation | { path?: string } = {}): TabLocation {
  return { provider: "gallery", path: spec.path ?? "", display: t("sidebar.gallery") };
}

export function pathBaseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return path;
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function titleForLocation(location: TabLocation): string {
  if (location.provider === "home") return t("sidebar.home");
  if (location.provider === "recents") return t("sidebar.recents");
  if (location.provider === "trash") return t("sidebar.trash");
  if (location.provider === "tag") return location.display || t("sidebar.tags");
  if (location.provider === "gallery") return t("sidebar.gallery");
  if (location.provider === "computer") return location.display || t("computer.thisPc");
  if (location.provider === "network") return location.display || t("network.title");
  if (location.provider === "smart-folder") return location.display || t("sidebar.smartFolders");
  if (location.provider === "local" && /^(smb|sftp|davs?):\/\//i.test(location.display || "")) {
    const trimmed = location.display.replace(/\/+$/, "");
    return trimmed.slice(trimmed.lastIndexOf("/") + 1) || location.display;
  }
  if (location.provider === "search") {
    const spec = parseSearchSpec(location);
    const query = spec?.q.trim();
    return query ? `${t("search.title")}: ${query}` : t("search.title");
  }
  if (location.provider === "archive") {
    if (location.display) return location.display;
    const parsed = parseArchivePath(location.path);
    const root = archiveNameOf(parsed);
    return parsed.inner ? `${root}/${parsed.inner}` : root;
  }
  if (location.provider === "volume") {
    if (location.display) return location.display;
    const segments = location.path.split("/").filter(Boolean);
    return segments[segments.length - 1] ?? t("phase15.volumes.heading");
  }
  return pathBaseName(location.path) || location.display;
}

export function samePath(a: string, b: string, platform: string): boolean {
  if (platform === "windows") return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

/** Extracts the serializable view preferences of a tab. */
export function tabViewPrefs(tab: TabState): TabViewPrefs {
  return {
    viewMode: tab.viewMode,
    sortKey: tab.sortKey,
    sortDir: tab.sortDir,
    groupBy: tab.groupBy,
    stacks: tab.stacks,
    iconSize: tab.iconSize,
    textSize: tab.textSize,
    gridSpacing: tab.gridSpacing,
    labelPosition: tab.labelPosition,
    showItemInfo: tab.showItemInfo,
    showIconPreview: tab.showIconPreview,
    relativeDates: tab.relativeDates,
    calculateAllSizes: tab.calculateAllSizes,
    columns: tab.columns,
    columnWidth: tab.columnWidth,
    columnWidths: tab.columnWidths,
    galleryZoom: tab.galleryZoom,
    presetId: tab.presetId,
  };
}

/** Converts TabViewPrefs into the partial TabState fields. */
function prefsFields(prefs: TabViewPrefs): Partial<TabState> {
  return {
    viewMode: prefs.viewMode,
    sortKey: prefs.sortKey,
    sortDir: prefs.sortDir,
    groupBy: prefs.groupBy,
    stacks: prefs.stacks,
    iconSize: prefs.iconSize,
    textSize: prefs.textSize,
    gridSpacing: prefs.gridSpacing,
    labelPosition: prefs.labelPosition,
    showItemInfo: prefs.showItemInfo,
    showIconPreview: prefs.showIconPreview,
    relativeDates: prefs.relativeDates,
    calculateAllSizes: prefs.calculateAllSizes,
    columns: prefs.columns,
    columnWidth: prefs.columnWidth,
    columnWidths: prefs.columnWidths,
    galleryZoom: prefs.galleryZoom,
    presetId: prefs.presetId,
  };
}

function visibleEntriesFor(
  entries: Entry[],
  showHidden: boolean,
  showProtectedOsFiles = false,
  platform = "",
): Entry[] {
  return entries.filter((entry) =>
    browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
  );
}

interface TabEntryViewRegistration {
  resolve: (id: string) => Entry | null;
  entries: () => Entry[];
}

const tabEntryViewRegistrations = new Map<string, TabEntryViewRegistration>();

/**
 * Lets a hierarchical view (Rows) expose nested entries to shared selection,
 * context-menu and preview helpers without adding them to the tab's root list.
 */
export function registerTabEntryView(
  tabId: string,
  registration: TabEntryViewRegistration,
): () => void {
  tabEntryViewRegistrations.set(tabId, registration);
  return () => {
    if (tabEntryViewRegistrations.get(tabId) === registration) {
      tabEntryViewRegistrations.delete(tabId);
    }
  };
}

export function resolveTabEntry(
  tabId: string | null | undefined,
  id: string | null | undefined,
): Entry | null {
  if (!tabId || !id) return null;
  const tab = useBrowserStore.getState().tabs.find((item) => item.id === tabId);
  const direct = tab?.entries.find((entry) => entry.id === id);
  if (direct) return direct;
  return tabEntryViewRegistrations.get(tabId)?.resolve(id) ?? null;
}

export function resolveTabSelectionEntries(tabId: string, selection: string[]): Entry[] {
  const entries: Entry[] = [];
  for (const id of selection) {
    const entry = resolveTabEntry(tabId, id);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** Visible entries in display order, including nested rows when the Tree view is registered. */
export function tabVisibleEntriesForView(tab: TabState, platform: string): Entry[] {
  const registered = tabEntryViewRegistrations.get(tab.id);
  if (registered) return registered.entries();
  const settings = useSettingsStore.getState().settings;
  return visibleEntriesFor(
    tab.entries,
    settings?.views.showHidden ?? false,
    settings?.views.showProtectedOsFiles ?? false,
    platform,
  );
}

function visibleEntriesForTab(tab: TabState, platform: string): Entry[] {
  const registered = tabEntryViewRegistrations.get(tab.id);
  if (registered) return registered.entries();
  const settings = useSettingsStore.getState().settings;
  return visibleEntriesFor(
    tab.entries,
    settings?.views.showHidden ?? false,
    settings?.views.showProtectedOsFiles ?? false,
    platform,
  );
}

function patchTab(
  set: (partial: Partial<BrowserState> | ((state: BrowserState) => Partial<BrowserState>)) => void,
  get: () => BrowserState,
  tabId: string,
  updater: (tab: TabState) => Partial<TabState>,
): void {
  set((state) => ({
    tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, ...updater(tab) } : tab)),
  }));
  void get;
}

function makeTab(
  location: TabLocation,
  options?: {
    title?: string;
    history?: HistoryEntry[];
    historyIndex?: number;
    sortKey?: SortKey;
    sortDir?: SortDir;
    selectAfterLoad?: string;
    viewPrefs?: Partial<TabViewPrefs>;
    pane?: PaneId;
    pinned?: boolean;
  },
): TabState {
  const history = options?.history?.length
    ? options.history
    : [{ location, selection: [], anchorId: null }];
  const historyIndex = Math.min(options?.historyIndex ?? history.length - 1, history.length - 1);
  const base = defaultTabViewPrefs(useSettingsStore.getState().settings);
  const prefs = applyFolderPrefs(base, {
    ...(options?.viewPrefs ?? {}),
    ...(options?.sortKey ? { sortKey: options.sortKey } : {}),
    ...(options?.sortDir ? { sortDir: options.sortDir } : {}),
  });
  const clampedHistoryIndex = Math.max(0, historyIndex);
  const currentHistory = history[clampedHistoryIndex];
  const seededSelection = [...(currentHistory?.selection ?? [])];
  const seededAnchor =
    currentHistory?.anchorId ?? seededSelection[seededSelection.length - 1] ?? null;
  return {
    id: newTabId(),
    title: options?.title ?? titleForLocation(location),
    pane: options?.pane ?? "primary",
    pinned: options?.pinned ?? false,
    location,
    history,
    historyIndex: clampedHistoryIndex,
    entries: [],
    loading: false,
    streaming: false,
    loadingStartedAt: 0,
    error: null,
    selection: seededSelection,
    anchorId: seededAnchor,
    activeId: seededAnchor,
    viewMode: prefs.viewMode,
    sortKey: prefs.sortKey,
    sortDir: prefs.sortDir,
    groupBy: prefs.groupBy,
    stacks: prefs.stacks,
    iconSize: prefs.iconSize,
    textSize: prefs.textSize,
    gridSpacing: prefs.gridSpacing,
    labelPosition: prefs.labelPosition,
    showItemInfo: prefs.showItemInfo,
    showIconPreview: prefs.showIconPreview,
    relativeDates: prefs.relativeDates,
    calculateAllSizes: prefs.calculateAllSizes,
    columns: prefs.columns,
    columnWidth: prefs.columnWidth,
    columnWidths: prefs.columnWidths,
    galleryZoom: prefs.galleryZoom,
    presetId: prefs.presetId,
    folderSizes: {},
    collapsedGroups: [],
    requestId: null,
    selectAfterLoad: options?.selectAfterLoad ?? null,
    lastLoadedAt: 0,
    searchMeta: null,
    searchHighlight: [],
    searchError: null,
    archivePassword: null,
    archiveFormat: null,
    archiveEncrypted: false,
    archiveWarnings: [],
    archiveRarAdapter: false,
    volumeInfo: null,
  };
}

function paneTabsOf(tabs: TabState[], pane: PaneId): TabState[] {
  return tabs.filter((tab) => tab.pane === pane);
}

function resolvePaneActiveTab(
  tabs: TabState[],
  paneActiveTabIds: Record<PaneId, string | null>,
  pane: PaneId,
): TabState | null {
  const paneTabs = paneTabsOf(tabs, pane);
  if (paneTabs.length === 0) return null;
  const preferred = paneActiveTabIds[pane];
  return paneTabs.find((tab) => tab.id === preferred) ?? paneTabs[paneTabs.length - 1] ?? null;
}

function serializeSession(state: BrowserState): WindowSession {
  const { activeTabId, paneActiveTabIds } = state;
  // Phase 15: volume sessions are volatile (media may be removed or replaced);
  // never persist volume provider tabs in window sessions or recents.
  const tabs = state.tabs.filter((tab) => tab.location.provider !== "volume");
  const tabSessions: TabSession[] = tabs.map((tab) => {
    const kept = tab.history
      .map((entry, index) => ({ entry, index }))
      .filter((item) => item.entry.location.provider !== "volume");
    let historyIndex = 0;
    kept.forEach((item, index) => {
      if (item.index <= tab.historyIndex) historyIndex = index;
    });
    return {
      location: tab.location,
      title: tab.title,
      history: kept.map(({ entry, index }) => ({
        location: entry.location,
        selection: index === tab.historyIndex ? tab.selection : entry.selection,
        anchorId: index === tab.historyIndex ? tab.anchorId : entry.anchorId,
      })),
      historyIndex,
      activeView: tab.viewMode,
      pane: tab.pane,
      pinned: tab.pinned,
    };
  });
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeTabId),
  );
  const secondaryTabs = paneTabsOf(tabs, "secondary");
  const secondaryActiveId = resolvePaneActiveTab(tabs, paneActiveTabIds, "secondary")?.id;
  const secondaryActiveIndex = Math.max(
    0,
    secondaryTabs.findIndex((tab) => tab.id === secondaryActiveId),
  );
  return {
    tabs: tabSessions,
    activeTabIndex: activeIndex,
    split: {
      enabled: state.splitEnabled,
      orientation: state.splitOrientation,
      ratio: Math.round(state.splitRatio * 100),
      linkedNavigation: state.linkedNavigation,
      activePane: state.activePane,
      secondaryActiveIndex,
    },
  };
}

/** Drops module-level scroll/view caches belonging to a closed tab. */
function clearTabTransientState(tabId: string): void {
  scrollStore.delete(tabId);
  const prefix = `${tabId}:`;
  for (const key of [...historyScrollStore.keys()]) {
    if (key.startsWith(prefix)) historyScrollStore.delete(key);
  }
  for (const key of [...viewScrollStore.keys()]) {
    if (key.startsWith(prefix)) viewScrollStore.delete(key);
  }
  tabEntryViewRegistrations.delete(tabId);
}

function scheduleViewMemorySave(tabId: string, location: TabLocation, prefs: TabViewPrefs): void {
  if (location.provider !== "local" || !location.path) return;
  const key = `${tabId}:${location.path}`;
  const existing = pendingViewSaves.get(key);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    const pending = pendingViewSaves.get(key);
    pendingViewSaves.delete(key);
    if (!pending) return;
    void api
      .saveViewMemory("local", pending.path, prefsToFolderMemory(pending.prefs))
      .catch(() => {});
  }, 120);
  pendingViewSaves.set(key, {
    timer,
    provider: "local",
    path: location.path,
    prefs,
  });
}

async function flushPendingViewSaves(): Promise<void> {
  const pending = [...pendingViewSaves.entries()];
  pendingViewSaves.clear();
  await Promise.all(
    pending.map(async ([, entry]) => {
      clearTimeout(entry.timer);
      try {
        await api.saveViewMemory(entry.provider, entry.path, prefsToFolderMemory(entry.prefs));
      } catch {
        // best-effort persistence
      }
    }),
  );
}

function requestPersist(get: () => BrowserState): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const state = get();
    if (!state.initialized || state.tabs.length === 0) return;
    void api.saveWindowSession(state.windowLabel, serializeSession(state)).catch(() => {});
  }, 300);
}

export const useBrowserStore = create<BrowserState>((set, get) => {
  const enrichTabMetadata = async (
    tabId: string,
    expectedProvider: string,
    expectedPath: string,
  ): Promise<void> => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || tab.location.provider !== expectedProvider || tab.location.path !== expectedPath) {
      return;
    }
    if (tab.entries.length === 0 || tab.entries.length > 3000) return;
    const paths = tab.entries
      .filter((entry) => entry.kind === "file" && !entry.missing)
      .map((entry) => entry.id)
      .slice(0, 500);
    if (paths.length === 0) return;
    try {
      const metadata = await api.extractMetadata(paths);
      if (Object.keys(metadata).length === 0) return;
      const current = get().tabs.find((item) => item.id === tabId);
      if (
        !current ||
        current.loading ||
        current.location.provider !== expectedProvider ||
        current.location.path !== expectedPath
      ) {
        return;
      }
      let changed = false;
      const entries = current.entries.map((entry) => {
        const meta = metadata[entry.id];
        if (!meta) return entry;
        changed = true;
        return {
          ...entry,
          mime: meta.mime ?? entry.mime,
          kindLabel: meta.kindLabel ?? entry.kindLabel,
          dimensions: meta.dimensions ?? entry.dimensions,
          durationMs: meta.durationMs ?? entry.durationMs,
          title: meta.title ?? entry.title,
          author: meta.author ?? entry.author,
          artist: meta.artist ?? entry.artist,
          album: meta.album ?? entry.album,
        };
      });
      if (!changed) return;
      const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
      patchTab(set, get, tabId, () => ({
        entries: sortEntries(entries, current.sortKey, current.sortDir, foldersOnTop),
      }));
    } catch {
      // Metadata extraction is best-effort; base listing stays usable.
    }
  };

  const runSearchTab = async (
    tabId: string,
    requestId: string,
    request: SearchRequest,
    options: {
      preserveSelection?: boolean;
      recordSearch?: boolean;
      patch?: Partial<TabState>;
    } = {},
  ): Promise<void> => {
    try {
      const response = await api.searchItems(request);
      const latest = get().tabs.find((item) => item.id === tabId);
      if (!latest || latest.requestId !== requestId) return;
      const entries = response.items.map((item) => searchItemToEntry(item, latest.location));
      let selection: string[] = [];
      let anchorId: string | null = null;
      let activeId: string | null = null;
      if (
        options.preserveSelection &&
        latest.selection.length + (latest.selectAfterLoad ? 1 : 0) > 0
      ) {
        const ids = new Set(entries.map((entry) => entry.id));
        selection = latest.selection.filter((id) => ids.has(id));
        anchorId = latest.anchorId && ids.has(latest.anchorId) ? latest.anchorId : null;
        activeId = latest.activeId && ids.has(latest.activeId) ? latest.activeId : null;
        if (latest.selectAfterLoad && ids.has(latest.selectAfterLoad)) {
          selection = [latest.selectAfterLoad];
          anchorId = latest.selectAfterLoad;
          activeId = latest.selectAfterLoad;
        }
      }
      if (selection.length === 0) {
        anchorId = null;
        activeId = null;
      }
      patchTab(set, get, tabId, () => ({
        entries,
        loading: false,
        streaming: false,
        requestId: null,
        error: null,
        selection,
        anchorId,
        activeId,
        selectAfterLoad: null,
        lastLoadedAt: Date.now(),
        searchError: null,
        searchMeta: {
          total: response.total,
          scanned: response.scanned,
          tookMs: response.tookMs,
          source: response.source,
          cancelled: response.cancelled,
          truncated: response.truncated,
          warnings: response.warnings,
        },
        searchHighlight: response.highlightTerms,
        ...(options.patch ?? {}),
      }));
      if (options.recordSearch && request.query.trim()) {
        void useSearchStore.getState().recordRecentSearch(request.query.trim());
      }
    } catch (error) {
      const latest = get().tabs.find((item) => item.id === tabId);
      if (!latest || latest.requestId !== requestId) return;
      const envelope = toErrorEnvelope(error);
      patchTab(set, get, tabId, () => ({
        loading: false,
        streaming: false,
        requestId: null,
        error: null,
        searchError: envelope.detail ? `${envelope.message} ${envelope.detail}` : envelope.message,
        searchMeta: null,
      }));
    } finally {
      useSearchStore.getState().clearSearchProgress(requestId);
    }
  };

  const buildSearchRequest = (
    requestId: string,
    tab: TabState,
    spec: SearchTabSpec,
  ): SearchRequest => {
    const settings = useSettingsStore.getState().settings;
    return {
      requestId,
      query: spec.q,
      scopeRoots: spec.roots,
      allIndexed: spec.allIndexed,
      matchMode: spec.matchMode,
      includeHidden: settings?.views.showHidden ?? false,
      includeSystem: Boolean(settings?.views.showHidden && settings.views.showProtectedOsFiles),
      sortKey:
        tab.sortKey === "added" ? "modified" : tab.sortKey === "duration" ? "size" : tab.sortKey,
      sortDir: tab.sortDir,
      // Match the backend default page size so huge match sets (e.g.
      // modified:today over 100k entries) stay responsive in the WebView;
      // meta.truncated still tells the user more results exist.
      limit: 2000,
    };
  };

  const loadTabInternal = async (
    tabId: string,
    options: {
      preserveSelection?: boolean;
      selectAfterLoad?: string | null;
      selectAfterLoads?: string[];
      recordRecent?: boolean;
      recordSearch?: boolean;
      loadMemory?: boolean;
      /** Background refresh: update state silently instead of showing error toasts. */
      silent?: boolean;
    } = {},
  ): Promise<void> => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    if (tab.requestId) cancelRequestFor(tab.location.provider, tab.requestId);
    const { provider, path } = tab.location;
    if (provider === "tag") {
      const preserve = options.preserveSelection === true;
      const requestId = `tag-${Date.now()}-${++requestCounter}`;
      patchTab(set, get, tabId, (current) => ({
        loading: true,
        streaming: false,
        error: null,
        requestId,
        entries: preserve ? current.entries : [],
        selection: preserve ? current.selection : [],
        anchorId: preserve ? current.anchorId : null,
        activeId: preserve ? current.activeId : null,
        folderSizes: {},
        selectAfterLoad: null,
        title: titleForLocation(current.location),
      }));
      try {
        const listed = await api.listTaggedItems(path);
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId || latest.location.provider !== "tag") {
          return;
        }
        const tagLoc = latest.location;
        const entries: Entry[] = listed.map((item) => ({
          id: item.path,
          location: tagLoc,
          name: item.name,
          kind: item.kind,
          size: item.size,
          modifiedMs: item.modifiedMs,
          hidden: false,
          readOnly: item.missing,
          isSystem: false,
          isSymlink: false,
          kindLabel: item.missing ? t("tags.missingItem") : undefined,
          tags: item.tags,
          missing: item.missing,
        }));
        let selection = latest.selection.filter((id) => entries.some((entry) => entry.id === id));
        let anchorId =
          latest.anchorId && entries.some((entry) => entry.id === latest.anchorId)
            ? latest.anchorId
            : null;
        let activeId =
          latest.activeId && entries.some((entry) => entry.id === latest.activeId)
            ? latest.activeId
            : null;
        if (options.selectAfterLoads && options.selectAfterLoads.length > 0) {
          const matches = entries.filter((entry) => options.selectAfterLoads?.includes(entry.id));
          if (matches.length > 0) {
            selection = matches.map((entry) => entry.id);
            anchorId = selection[selection.length - 1] ?? null;
            activeId = anchorId;
          }
        }
        if (selection.length === 0) {
          selection = [];
          anchorId = null;
          activeId = null;
        }
        patchTab(set, get, tabId, () => ({
          entries,
          loading: false,
          streaming: false,
          requestId: null,
          error: null,
          selection,
          anchorId,
          activeId,
          selectAfterLoad: null,
          lastLoadedAt: Date.now(),
        }));
        void enrichTabMetadata(tabId, "tag", path);
      } catch (error) {
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId) return;
        patchTab(set, get, tabId, () => ({
          loading: false,
          streaming: false,
          requestId: null,
          error: toErrorEnvelope(error),
        }));
      }
      return;
    }
    if (provider === "trash") {
      const preserve = options.preserveSelection === true;
      const requestId = `trash-${Date.now()}-${++requestCounter}`;
      patchTab(set, get, tabId, (current) => ({
        loading: true,
        streaming: false,
        error: null,
        requestId,
        entries: preserve ? current.entries : [],
        selection: preserve ? current.selection : [],
        anchorId: preserve ? current.anchorId : null,
        activeId: preserve ? current.activeId : null,
        folderSizes: {},
        selectAfterLoad: null,
        title: titleForLocation(current.location),
      }));
      try {
        const listed = await api.listTrash();
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId || latest.location.provider !== "trash") {
          return;
        }
        const trashLoc = trashLocation();
        const entries: Entry[] = listed.map((entry) => ({
          id: entry.id,
          trashId: entry.id,
          location: trashLoc,
          name: entry.name,
          kind: entry.kind,
          size: entry.size,
          modifiedMs: entry.deletedMs,
          deletedMs: entry.deletedMs,
          originalPath: entry.originalPath,
          hidden: false,
          readOnly: true,
          isSystem: false,
          isSymlink: false,
          kindLabel: entry.kind === "folder" ? t("trash.kindFolder") : t("trash.kindFile"),
          trashError: entry.error,
        }));
        let selection = latest.selection.filter((id) => entries.some((entry) => entry.id === id));
        let anchorId =
          latest.anchorId && entries.some((entry) => entry.id === latest.anchorId)
            ? latest.anchorId
            : null;
        let activeId =
          latest.activeId && entries.some((entry) => entry.id === latest.activeId)
            ? latest.activeId
            : null;
        if (options.selectAfterLoads && options.selectAfterLoads.length > 0) {
          const matches = entries.filter((entry) => options.selectAfterLoads?.includes(entry.id));
          if (matches.length > 0) {
            selection = matches.map((entry) => entry.id);
            anchorId = selection[selection.length - 1] ?? null;
            activeId = anchorId;
          }
        }
        if (selection.length === 0) {
          selection = [];
          anchorId = null;
          activeId = null;
        }
        patchTab(set, get, tabId, () => ({
          entries,
          loading: false,
          streaming: false,
          requestId: null,
          error: null,
          selection,
          anchorId,
          activeId,
          selectAfterLoad: null,
          lastLoadedAt: Date.now(),
        }));
      } catch (error) {
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId) return;
        const envelope = toErrorEnvelope(error);
        patchTab(set, get, tabId, () => ({
          loading: false,
          streaming: false,
          requestId: null,
          error: envelope,
        }));
      }
      return;
    }
    if (provider === "archive") {
      const preserve = options.preserveSelection === true;
      const requestId = `archive-${Date.now()}-${++requestCounter}`;
      patchTab(set, get, tabId, (current) => ({
        loading: true,
        streaming: false,
        error: null,
        requestId,
        entries: preserve ? current.entries : [],
        selection: preserve ? current.selection : [],
        anchorId: preserve ? current.anchorId : null,
        activeId: preserve ? current.activeId : null,
        folderSizes: {},
        selectAfterLoad: options.selectAfterLoad ?? null,
        title: titleForLocation(current.location),
        archiveFormat: preserve ? current.archiveFormat : null,
        archiveEncrypted: preserve ? current.archiveEncrypted : false,
        archiveWarnings: preserve ? current.archiveWarnings : [],
        archiveRarAdapter: preserve ? current.archiveRarAdapter : false,
      }));
      const password = get().tabs.find((item) => item.id === tabId)?.archivePassword ?? null;
      try {
        const listing = await api.listArchiveDirectory(tab.location, password);
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId || latest.location.provider !== "archive") {
          return;
        }
        const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
        const entries = sortEntries(listing.entries, latest.sortKey, latest.sortDir, foldersOnTop);
        const ids = new Set(entries.map((entry) => entry.id));
        let selection = preserve ? latest.selection.filter((id) => ids.has(id)) : [];
        let anchorId =
          preserve && latest.anchorId && ids.has(latest.anchorId) ? latest.anchorId : null;
        let activeId =
          preserve && latest.activeId && ids.has(latest.activeId) ? latest.activeId : null;
        const selectionCandidates =
          options.selectAfterLoads && options.selectAfterLoads.length > 0
            ? options.selectAfterLoads
            : options.selectAfterLoad
              ? [options.selectAfterLoad]
              : [];
        if (selectionCandidates.length > 0) {
          const platform = get().platform;
          const matches = entries.filter((entry) =>
            selectionCandidates.some(
              (candidate) =>
                samePath(entry.id, candidate, platform) ||
                samePath(entry.name, candidate, platform),
            ),
          );
          if (matches.length > 0) {
            selection = matches.map((entry) => entry.id);
            anchorId = selection[selection.length - 1] ?? null;
            activeId = anchorId;
          } else if (!preserve) {
            selection = [];
            anchorId = null;
            activeId = null;
          }
        }
        if (selection.length === 0) {
          anchorId = null;
          activeId = null;
        }
        patchTab(set, get, tabId, () => ({
          entries,
          loading: false,
          streaming: false,
          requestId: null,
          error: null,
          selection,
          anchorId,
          activeId,
          selectAfterLoad: null,
          lastLoadedAt: Date.now(),
          archiveFormat: listing.formatLabel,
          archiveEncrypted: listing.encrypted,
          archiveWarnings: listing.warnings,
          archiveRarAdapter: listing.rarAdapter,
        }));
        requestPersist(get);
      } catch (error) {
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId) return;
        patchTab(set, get, tabId, () => ({
          loading: false,
          streaming: false,
          requestId: null,
          error: toErrorEnvelope(error),
        }));
      }
      return;
    }
    if (provider === "volume") {
      const preserve = options.preserveSelection === true;
      const requestId = `volume-${Date.now()}-${++requestCounter}`;
      patchTab(set, get, tabId, (current) => ({
        loading: true,
        streaming: true,
        loadingStartedAt: preserve ? current.loadingStartedAt : performance.now(),
        error: null,
        requestId,
        entries: preserve ? current.entries : [],
        selection: preserve ? current.selection : [],
        anchorId: preserve ? current.anchorId : null,
        activeId: preserve ? current.activeId : null,
        folderSizes: {},
        selectAfterLoad: options.selectAfterLoad ?? null,
        title: titleForLocation(current.location),
      }));
      const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
      let receivedBatch = false;
      try {
        const summary = await api.listVolumeDirectoryStream({
          location: tab.location,
          requestId,
          batchSize: 256,
          onBatch: (event) => {
            if (event.requestId !== requestId) return;
            const current = get().tabs.find((item) => item.id === tabId);
            if (!current || current.requestId !== requestId) return;
            const merged = receivedBatch
              ? [...current.entries, ...event.entries]
              : [...event.entries];
            receivedBatch = true;
            const entries =
              event.isFinal || merged.length <= 5000
                ? sortEntries(merged, current.sortKey, current.sortDir, foldersOnTop)
                : merged;
            patchTab(set, get, tabId, () => ({
              entries,
              streaming: !event.isFinal,
              loading: !event.isFinal,
            }));
          },
        });
        const current = get().tabs.find((item) => item.id === tabId);
        if (!current || current.requestId !== requestId) return;
        if (summary.cancelled) {
          patchTab(set, get, tabId, () => ({
            loading: false,
            streaming: false,
            requestId: null,
          }));
          return;
        }
        const entries = sortEntries(
          current.entries,
          current.sortKey,
          current.sortDir,
          foldersOnTop,
        );
        const ids = new Set(entries.map((entry) => entry.id));
        const selection = preserve ? current.selection.filter((id) => ids.has(id)) : [];
        const anchorId =
          preserve && current.anchorId && ids.has(current.anchorId) ? current.anchorId : null;
        const activeId =
          preserve && current.activeId && ids.has(current.activeId) ? current.activeId : null;
        patchTab(set, get, tabId, () => ({
          entries,
          loading: false,
          streaming: false,
          requestId: null,
          error: null,
          selection,
          anchorId,
          activeId,
          selectAfterLoad: null,
          lastLoadedAt: Date.now(),
        }));
        void api
          .volumeLocationInfo(tab.location)
          .then((info) => {
            const latest = get().tabs.find((item) => item.id === tabId);
            if (
              latest?.location.provider !== "volume" ||
              latest.location.path !== tab.location.path
            ) {
              return;
            }
            patchTab(set, get, tabId, () => ({ volumeInfo: info }));
          })
          .catch(() => {});
      } catch (error) {
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId) return;
        patchTab(set, get, tabId, () => ({
          loading: false,
          streaming: false,
          requestId: null,
          error: toErrorEnvelope(error),
        }));
      }
      return;
    }
    if (provider === "search" || provider === "smart-folder" || provider === "gallery") {
      const preserve = options.preserveSelection === true;
      const requestId = `${provider}-${Date.now()}-${++requestCounter}`;
      patchTab(set, get, tabId, (current) => ({
        loading: true,
        streaming: false,
        error: null,
        requestId,
        entries: preserve ? current.entries : [],
        selection: preserve ? current.selection : [],
        anchorId: preserve ? current.anchorId : null,
        activeId: preserve ? current.activeId : null,
        folderSizes: {},
        selectAfterLoad: null,
        title: titleForLocation(current.location),
        searchError: null,
        searchMeta: preserve ? current.searchMeta : null,
        searchHighlight: preserve ? current.searchHighlight : [],
      }));
      if (provider === "search") {
        const spec = parseSearchSpec(tab.location);
        if (!spec) {
          patchTab(set, get, tabId, () => ({
            loading: false,
            requestId: null,
            searchError: t("search.errors.invalidSpec"),
          }));
          return;
        }
        if (!spec.q.trim()) {
          patchTab(set, get, tabId, () => ({
            loading: false,
            requestId: null,
            entries: [],
            searchMeta: null,
            searchHighlight: [],
          }));
          return;
        }
        const request = buildSearchRequest(requestId, tab, spec);
        await runSearchTab(tabId, requestId, request, {
          preserveSelection: preserve,
          recordSearch: options.recordSearch ?? true,
        });
        return;
      }
      if (provider === "smart-folder") {
        try {
          const folders = await api.listSmartFolders();
          const latest = get().tabs.find((item) => item.id === tabId);
          if (
            !latest ||
            latest.requestId !== requestId ||
            latest.location.provider !== "smart-folder"
          ) {
            return;
          }
          const folder = folders.find((item) => item.id === path);
          if (!folder) {
            patchTab(set, get, tabId, () => ({
              loading: false,
              requestId: null,
              entries: [],
              searchError: t("search.errors.smartFolderMissing"),
            }));
            return;
          }
          const scopes = folder.scopes ?? [];
          const allIndexed =
            scopes.length === 0 ||
            scopes.includes("*") ||
            scopes.includes("all-indexed") ||
            scopes.includes("all");
          const spec: SearchTabSpec = {
            q: folder.query,
            scopeKind: allIndexed ? "all-indexed" : "custom",
            roots: allIndexed ? [] : scopes.map((scope) => ({ path: scope, recursive: true })),
            allIndexed,
            matchMode: folder.matchMode === "any" ? "any" : "all",
          };
          const request = buildSearchRequest(requestId, latest, spec);
          const savedPrefs: Partial<TabState> = {};
          if (folder.viewMode) savedPrefs.viewMode = folder.viewMode as ViewMode;
          if (folder.sortKey) savedPrefs.sortKey = folder.sortKey as SortKey;
          if (folder.sortDir === "desc" || folder.sortDir === "asc")
            savedPrefs.sortDir = folder.sortDir;
          if (folder.groupBy) savedPrefs.groupBy = folder.groupBy as GroupKey;
          patchTab(set, get, tabId, () => ({
            title: folder.name,
            location: { ...latest.location, display: folder.name },
            ...savedPrefs,
          }));
          await runSearchTab(tabId, requestId, request, {
            preserveSelection: preserve,
            recordSearch: false,
            patch: savedPrefs,
          });
        } catch (error) {
          const latest = get().tabs.find((item) => item.id === tabId);
          if (!latest || latest.requestId !== requestId) return;
          patchTab(set, get, tabId, () => ({
            loading: false,
            requestId: null,
            searchError: toErrorEnvelope(error).message,
          }));
        }
        return;
      }
      // Gallery hub
      const spec = parseGallerySpec(tab.location);
      try {
        const response = await api.getGalleryItems({
          sources: spec.sources && spec.sources.length > 0 ? spec.sources : null,
          recentOnly: spec.recentOnly === true,
          limit: 5000,
        });
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId || latest.location.provider !== "gallery") {
          return;
        }
        const entries = response.items.map((item) => searchItemToEntry(item, latest.location));
        const ids = new Set(entries.map((entry) => entry.id));
        const selection = preserve ? latest.selection.filter((id) => ids.has(id)) : [];
        useSearchStore.setState({ gallerySources: response.sources });
        patchTab(set, get, tabId, () => ({
          entries,
          loading: false,
          streaming: false,
          requestId: null,
          error: null,
          selection,
          anchorId: selection[selection.length - 1] ?? null,
          activeId: selection[selection.length - 1] ?? null,
          selectAfterLoad: null,
          lastLoadedAt: Date.now(),
          searchError: null,
          searchMeta: {
            total: response.total,
            scanned: response.total,
            tookMs: response.tookMs,
            source: "indexed",
            cancelled: false,
            truncated: response.total > response.items.length,
            warnings: [],
          },
          searchHighlight: [],
        }));
      } catch (error) {
        const latest = get().tabs.find((item) => item.id === tabId);
        if (!latest || latest.requestId !== requestId) return;
        patchTab(set, get, tabId, () => ({
          loading: false,
          streaming: false,
          requestId: null,
          searchError: toErrorEnvelope(error).message,
        }));
      }
      return;
    }
    if (provider !== "local") {
      patchTab(set, get, tabId, () => ({
        entries: [],
        loading: false,
        streaming: false,
        error: null,
        requestId: null,
        selection: [],
        anchorId: null,
        activeId: null,
        selectAfterLoad: null,
        searchMeta: null,
        searchHighlight: [],
        searchError: null,
      }));
      return;
    }
    const preserve = options.preserveSelection === true;
    const loadMemory = options.loadMemory ?? !preserve;
    const requestId = `dir-${Date.now()}-${++requestCounter}`;
    patchTab(set, get, tabId, (current) => ({
      loading: true,
      streaming: true,
      loadingStartedAt:
        current.loadingStartedAt && preserve ? current.loadingStartedAt : performance.now(),
      error: null,
      requestId,
      entries: preserve ? current.entries : [],
      selection: preserve ? current.selection : [],
      anchorId: preserve ? current.anchorId : null,
      activeId: preserve ? current.activeId : null,
      folderSizes: {},
      selectAfterLoad: options.selectAfterLoad ?? null,
      title: titleForLocation(current.location),
    }));

    if (loadMemory) {
      try {
        const memory = await api.getViewMemory("local", path);
        const latest = get().tabs.find((item) => item.id === tabId);
        if (
          !latest ||
          latest.requestId !== requestId ||
          latest.location.provider !== "local" ||
          latest.location.path !== path
        ) {
          return;
        }
        if (memory) {
          let prefs = applyFolderPrefs(
            defaultTabViewPrefs(useSettingsStore.getState().settings),
            memory,
          );
          if (typeof memory.presetId === "string") {
            const preset = useSettingsStore
              .getState()
              .settings?.extras.viewPresets.find((item) => item.id === memory.presetId);
            if (preset) {
              prefs = applyFolderPrefs(prefs, {
                ...viewPresetFields(preset),
                presetId: preset.id,
              });
            }
          }
          patchTab(set, get, tabId, () => ({
            ...prefsFields(prefs),
            folderSizes: {},
            collapsedGroups: [],
          }));
        }
      } catch {
        // Missing/corrupt view memory falls back to current defaults.
      }
    }

    const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
    // A refresh may keep the previous entries visible until the first batch
    // arrives; that first batch replaces them, later batches append.
    let receivedBatch = false;
    try {
      const summary = await api.listDirectoryStream({
        path,
        requestId,
        batchSize: 256,
        onBatch: (event) => {
          if (event.requestId !== requestId) return;
          const current = get().tabs.find((item) => item.id === tabId);
          if (!current || current.requestId !== requestId) return;
          // Every batch (including the final one, which may be empty or
          // partial) appends to the entries streamed so far; the first batch
          // replaces any stale snapshot kept during a preserve-selection refresh.
          const merged = receivedBatch
            ? [...current.entries, ...event.entries]
            : [...event.entries];
          receivedBatch = true;
          const shouldSortNow = event.isFinal || merged.length <= 5000;
          const entries = shouldSortNow
            ? sortEntries(merged, current.sortKey, current.sortDir, foldersOnTop)
            : merged;
          patchTab(set, get, tabId, () => ({
            entries,
            streaming: !event.isFinal,
            loading: !event.isFinal,
          }));
        },
      });
      const current = get().tabs.find((item) => item.id === tabId);
      if (!current || current.requestId !== requestId) return;
      if (summary.cancelled) {
        patchTab(set, get, tabId, () => ({ loading: false, streaming: false, requestId: null }));
        return;
      }
      const entries = sortEntries(current.entries, current.sortKey, current.sortDir, foldersOnTop);
      let selection = current.selection;
      let anchorId = current.anchorId;
      let activeId = current.activeId;
      const selectionCandidates =
        options.selectAfterLoads && options.selectAfterLoads.length > 0
          ? options.selectAfterLoads
          : options.selectAfterLoad
            ? [options.selectAfterLoad]
            : [];
      if (selectionCandidates.length > 0) {
        const platform = get().platform;
        const matches = entries.filter((entry) =>
          selectionCandidates.some(
            (candidate) =>
              samePath(entry.id, candidate, platform) || samePath(entry.name, candidate, platform),
          ),
        );
        if (matches.length > 0) {
          selection = matches.map((entry) => entry.id);
          anchorId = selection[selection.length - 1] ?? null;
          activeId = anchorId;
        } else {
          selection = [];
          anchorId = null;
          activeId = null;
        }
      } else if (preserve) {
        const ids = new Set(entries.map((entry) => entry.id));
        selection = selection.filter((id) => ids.has(id));
        if (anchorId && !ids.has(anchorId)) anchorId = null;
        if (activeId && !ids.has(activeId)) activeId = null;
      }
      patchTab(set, get, tabId, () => ({
        entries,
        loading: false,
        streaming: false,
        requestId: null,
        error: null,
        selection,
        anchorId,
        activeId,
        selectAfterLoad: null,
        lastLoadedAt: Date.now(),
      }));
      void enrichTabMetadata(tabId, "local", path);
      if ((options.recordRecent ?? true) && provider === "local") {
        const settings = useSettingsStore.getState().settings;
        if (settings?.recents.trackRecentFiles !== false) {
          const name = pathBaseName(path) || path;
          void api
            .recordRecent("folder", path, name)
            .then((recents) => set({ recents }))
            .catch(() => {});
        }
      }
      const updated = get().tabs.find((item) => item.id === tabId);
      if (updated?.calculateAllSizes) {
        void get().calculateFolderSizes(tabId);
      }
      requestPersist(get);
    } catch (error) {
      const current = get().tabs.find((item) => item.id === tabId);
      if (!current || current.requestId !== requestId) return;
      const envelope = toErrorEnvelope(error);
      patchTab(set, get, tabId, () => ({
        loading: false,
        streaming: false,
        requestId: null,
        error: envelope,
      }));
      if (!options.silent) {
        useToastStore.getState().pushError(envelope, t("browser.errors.loadFailed"));
      }
    }
  };

  const mergeInSession = async () => {
    const state = get();
    await api.saveWindowSession(state.windowLabel, serializeSession(state));
    const merged = await api.mergeAllWindows(state.windowLabel);
    const tabs = merged.tabs.map((session) =>
      makeTab(session.location, {
        title: session.title,
        history: session.history.map((entry) => ({
          location: entry.location,
          selection: entry.selection ?? [],
          anchorId: entry.anchorId ?? null,
        })),
        historyIndex: session.historyIndex,
        viewPrefs: session.activeView ? { viewMode: session.activeView as ViewMode } : undefined,
        pinned: session.pinned ?? false,
      }),
    );
    const active = tabs[Math.min(merged.activeTabIndex, Math.max(0, tabs.length - 1))] ?? null;
    set({
      tabs,
      activeTabId: active?.id ?? null,
      splitEnabled: false,
      activePane: "primary",
      paneActiveTabIds: { primary: active?.id ?? null, secondary: null },
    });
    if (active) {
      await loadTabInternal(active.id, {
        recordRecent: false,
        preserveSelection: true,
        loadMemory: true,
      });
    }
    requestPersist(get);
  };

  return {
    windowLabel: "main",
    platform: "windows",
    home: "",
    standardLocations: [],
    roots: [],
    favorites: [],
    recents: [],
    tabs: [],
    activeTabId: null,
    closedTabs: [],
    initialized: false,
    initError: null,
    splitEnabled: false,
    splitOrientation: "horizontal",
    splitRatio: 0.5,
    activePane: "primary",
    paneActiveTabIds: { primary: null, secondary: null },
    linkedNavigation: false,

    init: async (windowLabel, initialLocation) => {
      if (get().initialized && get().windowLabel === windowLabel) return;
      try {
        const bootstrap = await api.getBrowserBootstrap(windowLabel);
        const saved = bootstrap.session;
        let tabs: TabState[] = [];
        let activeIndex = 0;
        if (saved && saved.tabs.length > 0) {
          tabs = saved.tabs.map((session) =>
            makeTab(session.location, {
              title: session.title,
              history: session.history.map((entry) => ({
                location: entry.location,
                selection: entry.selection ?? [],
                anchorId: entry.anchorId ?? null,
              })),
              historyIndex: session.historyIndex,
              viewPrefs: session.activeView
                ? { viewMode: session.activeView as ViewMode }
                : undefined,
              pane: session.pane === "secondary" ? "secondary" : "primary",
              pinned: session.pinned ?? false,
            }),
          );
          // Guarantee at least one primary tab.
          if (!tabs.some((tab) => tab.pane === "primary")) {
            for (const tab of tabs) tab.pane = "primary";
          }
          activeIndex = Math.min(Math.max(0, saved.activeTabIndex), tabs.length - 1);
        } else {
          tabs = [makeTab(initialLocation ?? homeLocation())];
        }
        const split = saved?.split ?? null;
        const secondaryTabs = paneTabsOf(tabs, "secondary");
        const splitEnabled = Boolean(split?.enabled) && secondaryTabs.length > 0;
        const primaryTabs = paneTabsOf(tabs, "primary");
        let primaryActive: TabState | null = null;
        let secondaryActive: TabState | null = null;
        if (splitEnabled && split) {
          const primaryByIndex = tabs[activeIndex];
          primaryActive =
            primaryByIndex && primaryByIndex.pane === "primary"
              ? primaryByIndex
              : (resolvePaneActiveTab(tabs, { primary: null, secondary: null }, "primary") ??
                primaryTabs[primaryTabs.length - 1] ??
                null);
          const secondaryIndex = Math.min(
            Math.max(0, split.secondaryActiveIndex ?? 0),
            secondaryTabs.length - 1,
          );
          const secondaryByIndex = secondaryTabs[secondaryIndex] ?? null;
          const primaryPreferred =
            primaryByIndex && primaryByIndex.pane === "primary"
              ? primaryByIndex.id
              : (primaryTabs[0]?.id ?? null);
          const secondaryPreferred = secondaryByIndex?.id ?? secondaryTabs[0]?.id ?? null;
          primaryActive = resolvePaneActiveTab(
            tabs,
            { primary: primaryPreferred, secondary: null },
            "primary",
          );
          secondaryActive = resolvePaneActiveTab(
            tabs,
            { primary: null, secondary: secondaryPreferred },
            "secondary",
          );
          activeIndex = tabs.findIndex((tab) => tab.id === primaryActive?.id);
        } else {
          const candidate = tabs[activeIndex] ?? tabs[0] ?? null;
          primaryActive = candidate?.pane === "primary" ? candidate : (primaryTabs[0] ?? null);
          if (primaryActive && primaryActive.id !== candidate?.id) {
            activeIndex = tabs.findIndex((tab) => tab.id === primaryActive?.id);
          }
        }
        const savedActivePane: PaneId =
          splitEnabled && split?.activePane === "secondary" && secondaryActive
            ? "secondary"
            : "primary";
        const active = savedActivePane === "secondary" ? secondaryActive : primaryActive;
        set({
          windowLabel,
          platform: bootstrap.platform,
          home: bootstrap.home,
          standardLocations: bootstrap.standardLocations,
          roots: bootstrap.roots,
          favorites: bootstrap.favorites,
          recents: bootstrap.recents,
          tabs,
          activeTabId: active?.id ?? null,
          splitEnabled,
          splitOrientation: split?.orientation === "vertical" ? "vertical" : "horizontal",
          splitRatio: Math.min(0.8, Math.max(0.2, (split?.ratio ?? 50) / 100)),
          activePane: savedActivePane,
          paneActiveTabIds: {
            primary: primaryActive?.id ?? null,
            secondary: splitEnabled ? (secondaryActive?.id ?? null) : null,
          },
          linkedNavigation: Boolean(split?.linkedNavigation),
          initialized: true,
          initError: null,
        });
        // Hydrate slow shell metadata without blocking first paint: drive/root
        // enumeration and recent-item existence probes may touch network, WSL
        // or removable paths. Fast bootstrap data (including mock roots) paints
        // immediately; these updates refine it once available.
        void api
          .getBrowserRoots()
          .then((roots) => {
            if (get().windowLabel === windowLabel) set({ roots });
          })
          .catch(() => {});
        if (bootstrap.recents.length > 0) {
          void api
            .getRecents()
            .then((items) => {
              if (get().windowLabel !== windowLabel) return;
              const byPath = new Map(items.map((item) => [item.path, item]));
              set((state) => ({
                recents: state.recents.map((item) => {
                  const fresh = byPath.get(item.path);
                  return fresh && fresh.exists !== undefined
                    ? { ...item, exists: fresh.exists }
                    : item;
                }),
              }));
            })
            .catch(() => {});
        }
        const toLoad = [primaryActive, splitEnabled ? secondaryActive : null].filter(
          (tab): tab is TabState => Boolean(tab),
        );
        for (const tab of toLoad) {
          await loadTabInternal(tab.id, {
            recordRecent:
              tab.id === (savedActivePane === "secondary" ? active?.id : primaryActive?.id),
            preserveSelection: true,
            loadMemory: true,
          });
        }
        requestPersist(get);
      } catch (error) {
        set({ initError: toErrorEnvelope(error), initialized: false });
      }
    },

    navigate: async (tabId, location, options) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const platform = state.platform;
      const sameLocation =
        tab.location.provider === location.provider &&
        (location.provider === "local"
          ? samePath(tab.location.path, location.path, platform)
          : tab.location.path === location.path);
      if (sameLocation && !options?.replace) {
        // Avoid pushing duplicate history entries for the current folder
        // (e.g. clicking the active breadcrumb/column); keep Back meaningful.
        if (options?.selectAfterLoad) {
          const match = tab.entries.find(
            (entry) =>
              samePath(entry.id, options.selectAfterLoad ?? "", platform) ||
              samePath(entry.name, options.selectAfterLoad ?? "", platform),
          );
          if (match) get().selectOnly(tabId, match.id);
        }
        return;
      }
      const history = tab.history.map((entry, index) =>
        index === tab.historyIndex
          ? { ...entry, selection: tab.selection, anchorId: tab.anchorId }
          : entry,
      );
      // Navigating into a child folder remembers the child as the selection
      // of the parent history entry so Back/Forward restores coherent selection
      // (Finder column-view backtracking parity).
      if (
        !options?.replace &&
        tab.location.provider === "local" &&
        location.provider === "local" &&
        parentPath(location.path, platform) &&
        samePath(parentPath(location.path, platform), tab.location.path, platform)
      ) {
        history[tab.historyIndex] = {
          ...(history[tab.historyIndex] ?? {
            location: tab.location,
            selection: [],
            anchorId: null,
          }),
          selection: [location.path],
          anchorId: location.path,
        };
      }
      let historyIndex: number;
      if (options?.replace) {
        history[tab.historyIndex] = { location, selection: [], anchorId: null };
        historyIndex = tab.historyIndex;
      } else {
        const truncated = history.slice(0, tab.historyIndex + 1);
        truncated.push({ location, selection: [], anchorId: null });
        history.length = 0;
        history.push(...truncated);
        historyIndex = history.length - 1;
        // Cap history length; drop oldest entries and keep the index aligned.
        const maxHistory = 50;
        if (history.length > maxHistory) {
          const overflow = history.length - maxHistory;
          history.splice(0, overflow);
          historyIndex -= overflow;
        }
      }
      // The old request id is cleared below, so cancel it explicitly before the
      // new load starts (rapid navigation must stop the previous stream).
      const previousRequestId = tab.requestId;
      const previousProvider = tab.location.provider;
      const passwordToKeep =
        location.provider === "archive" &&
        previousProvider === "archive" &&
        sameArchiveRoot(tab.location.path, location.path)
          ? tab.archivePassword
          : null;
      const nextColumns =
        location.provider === "archive" && previousProvider !== "archive"
          ? archiveDefaultColumns()
          : tab.columns;
      const pendingLocalLoad = location.provider === "local";
      set((current) => ({
        tabs: current.tabs.map((item) =>
          item.id === tabId
            ? {
                ...item,
                location,
                title: titleForLocation(location),
                history,
                historyIndex,
                entries: [],
                loading: pendingLocalLoad,
                streaming: pendingLocalLoad,
                error: null,
                selection: [],
                anchorId: null,
                activeId: null,
                folderSizes: {},
                collapsedGroups: [],
                requestId: null,
                selectAfterLoad: options?.selectAfterLoad ?? null,
                lastLoadedAt: 0,
                searchMeta: null,
                searchHighlight: [],
                searchError: null,
                columns: nextColumns,
                archivePassword: passwordToKeep,
                archiveFormat: null,
                archiveEncrypted: false,
                archiveWarnings: [],
                archiveRarAdapter: false,
                volumeInfo:
                  location.provider === "volume" &&
                  tab.location.provider === "volume" &&
                  volumeStableIdOfPath(tab.location.path) === volumeStableIdOfPath(location.path)
                    ? tab.volumeInfo
                    : null,
              }
            : item,
        ),
      }));
      if (previousRequestId) cancelRequestFor(tab.location.provider, previousRequestId);
      requestPersist(get);
      await loadTabInternal(tabId, {
        preserveSelection: false,
        selectAfterLoad: options?.selectAfterLoad ?? null,
        recordRecent: options?.recordRecent ?? true,
        recordSearch: options?.recordSearch ?? true,
        loadMemory: true,
      });
      // Phase 14.01: linked navigation follows the same location in the other
      // pane when the link toggle is enabled (never recurses).
      const currentState = get();
      if (currentState.splitEnabled && currentState.linkedNavigation && !options?.skipLinked) {
        const otherPane: PaneId = tab.pane === "primary" ? "secondary" : "primary";
        const other = resolvePaneActiveTab(
          currentState.tabs,
          currentState.paneActiveTabIds,
          otherPane,
        );
        if (other && other.id !== tabId) {
          void get().navigate(other.id, location, {
            recordRecent: false,
            recordSearch: false,
            skipLinked: true,
          });
        }
      }
    },

    reverseNavigate: async (tabId, direction) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const targetIndex = direction === "back" ? tab.historyIndex - 1 : tab.historyIndex + 1;
      if (targetIndex < 0 || targetIndex >= tab.history.length) return;
      await get().jumpToHistory(tabId, targetIndex);
    },

    jumpToHistory: async (tabId, index) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const targetIndex = index;
      if (
        targetIndex < 0 ||
        targetIndex >= tab.history.length ||
        targetIndex === tab.historyIndex
      ) {
        return;
      }
      const target = tab.history[targetIndex];
      if (!target) return;
      const history = tab.history.map((entry, entryIndex) =>
        entryIndex === tab.historyIndex
          ? { ...entry, selection: tab.selection, anchorId: tab.anchorId }
          : entry,
      );
      const previousRequestId = tab.requestId;
      const pendingLocalLoad = target.location.provider === "local";
      set((current) => ({
        tabs: current.tabs.map((item) =>
          item.id === tabId
            ? {
                ...item,
                location: target.location,
                title: titleForLocation(target.location),
                history,
                historyIndex: targetIndex,
                entries: [],
                loading: pendingLocalLoad,
                streaming: pendingLocalLoad,
                error: null,
                selection: target.selection,
                anchorId: target.anchorId,
                activeId: target.anchorId ?? target.selection[target.selection.length - 1] ?? null,
                folderSizes: {},
                collapsedGroups: [],
                requestId: null,
                selectAfterLoad: null,
                lastLoadedAt: 0,
              }
            : item,
        ),
      }));
      if (previousRequestId) cancelRequestFor(tab.location.provider, previousRequestId);
      requestPersist(get);
      await loadTabInternal(tabId, {
        preserveSelection: true,
        recordRecent: false,
        recordSearch: false,
        loadMemory: true,
      });
    },

    unlockArchive: async (tabId, password) => {
      patchTab(set, get, tabId, () => ({
        archivePassword: password,
        error: null,
      }));
      await loadTabInternal(tabId, { preserveSelection: false, recordRecent: false });
    },

    stopLoading: (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab?.requestId) return;
      const requestId = tab.requestId;
      cancelRequestFor(tab.location.provider, requestId);
      if (tab.location.provider === "search" || tab.location.provider === "smart-folder") {
        useSearchStore.getState().clearSearchProgress(requestId);
        patchTab(set, get, tabId, (current) => ({
          loading: false,
          streaming: false,
          requestId: null,
          searchMeta: current.searchMeta
            ? { ...current.searchMeta, cancelled: true }
            : current.searchMeta,
        }));
        return;
      }
      const keepEntries = tab.entries.length > 0;
      const cancelError: ErrorEnvelope = {
        code: "CANCELLED",
        message: t("browser.errors.cancelled"),
        retryable: true,
        location: tab.location.path,
      };
      patchTab(set, get, tabId, () => ({
        loading: false,
        streaming: false,
        requestId: null,
        error: keepEntries ? tab.error : cancelError,
      }));
    },

    goUp: async (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      if (tab.location.provider === "volume") {
        try {
          const parent = await api.volumeParentLocation(tab.location);
          if (!parent) {
            useToastStore.getState().push({
              title: t("browser.atRoot"),
              tone: "info",
              durationMs: 2500,
            });
            return;
          }
          await get().navigate(tabId, parent, { recordRecent: false });
        } catch (error) {
          useToastStore.getState().pushError(toErrorEnvelope(error));
        }
        return;
      }
      if (tab.location.provider === "archive") {
        try {
          const parent = await api.archiveParentLocation(tab.location);
          if (!parent) {
            useToastStore.getState().push({
              title: t("browser.atRoot"),
              tone: "info",
              durationMs: 2500,
            });
            return;
          }
          const select = parent.select ?? undefined;
          await get().navigate(tabId, parent.location, {
            selectAfterLoad: select,
            recordRecent: parent.location.provider === "local",
          });
        } catch (error) {
          useToastStore.getState().pushError(toErrorEnvelope(error));
        }
        return;
      }
      if (tab.location.provider !== "local") return;
      try {
        const parent = await api.localParentLocation(tab.location);
        if (!parent) {
          useToastStore.getState().push({
            title: t("browser.atRoot"),
            tone: "info",
            durationMs: 2500,
          });
          return;
        }
        await get().navigate(tabId, parent, { selectAfterLoad: tab.location.path });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    refresh: async (tabId) => {
      await loadTabInternal(tabId, { preserveSelection: true, recordRecent: false });
    },

    retry: async (tabId) => {
      await loadTabInternal(tabId, { preserveSelection: false, recordRecent: true });
    },

    handleDirectoryChanged: (event) => {
      const state = get();
      const matching = state.tabs.filter(
        (tab) =>
          (tab.location.provider === "local" &&
            samePath(tab.location.path, event.location.path, state.platform)) ||
          tab.location.provider === "tag",
      );
      for (const tab of matching) {
        void loadTabInternal(tab.id, {
          preserveSelection: true,
          recordRecent: false,
          silent: true,
        });
      }
    },

    handleOperationCompleted: (job) => {
      const state = get();
      const platform = state.platform;
      const created = job.createdPaths ?? [];
      const destination = job.destination ?? "";
      const parentDirs = new Set<string>();
      for (const path of [...created, ...job.sources]) {
        const parent = parentPath(path, platform);
        if (parent) parentDirs.add(parent);
      }
      if (job.kind === "restore") {
        for (const item of job.items) {
          if (item.destination) {
            const parent = parentPath(item.destination, platform);
            if (parent) parentDirs.add(parent);
          }
        }
      }
      const trashAffected =
        job.kind === "trash" ||
        job.kind === "restore" ||
        job.kind === "deleteFromTrash" ||
        job.kind === "emptyTrash" ||
        job.origin !== "user";
      for (const tab of state.tabs) {
        if (tab.location.provider === "tag") {
          void loadTabInternal(tab.id, {
            preserveSelection: true,
            recordRecent: false,
            selectAfterLoads: created.length > 0 ? created : undefined,
            silent: true,
          });
          continue;
        }
        if (tab.location.provider === "trash") {
          if (trashAffected) {
            void loadTabInternal(tab.id, {
              preserveSelection: true,
              recordRecent: false,
              silent: true,
            });
          }
          continue;
        }
        if (tab.location.provider === "volume") {
          const stableId = volumeStableIdOfPath(tab.location.path);
          const touched =
            job.origin !== "user" ||
            !stableId ||
            [job.destination ?? "", ...job.sources].some((value) => value.includes(stableId)) ||
            job.items.some(
              (item) =>
                item.source.includes(stableId) || Boolean(item.destination?.includes(stableId)),
            );
          if (touched) {
            void loadTabInternal(tab.id, {
              preserveSelection: true,
              recordRecent: false,
              silent: true,
            });
          }
          continue;
        }
        if (tab.location.provider !== "local") continue;
        const matchesDest =
          Boolean(destination) && samePath(tab.location.path, destination, platform);
        const matchesParent = [...parentDirs].some((dir) =>
          samePath(tab.location.path, dir, platform),
        );
        const matchesCreatedParent =
          created.length > 0 &&
          created.some((path) => {
            const parent = parentPath(path, platform);
            return parent ? samePath(tab.location.path, parent, platform) : false;
          });
        if ((matchesDest || matchesCreatedParent) && created.length > 0) {
          void loadTabInternal(tab.id, {
            preserveSelection: true,
            recordRecent: false,
            selectAfterLoads: created,
            silent: true,
          });
        } else if (matchesDest || matchesParent) {
          void loadTabInternal(tab.id, {
            preserveSelection: true,
            recordRecent: false,
            silent: true,
          });
        }
      }
      void get().refreshVirtualTabs();
    },

    refreshAllTabs: async () => {
      const tabs = get().tabs.filter(
        (tab) =>
          tab.location.provider === "local" ||
          tab.location.provider === "tag" ||
          tab.location.provider === "trash" ||
          tab.location.provider === "volume",
      );
      await Promise.all(
        tabs.map((tab) =>
          loadTabInternal(tab.id, {
            preserveSelection: true,
            recordRecent: false,
            silent: true,
          }),
        ),
      );
      await get().refreshVirtualTabs();
    },

    refreshTagAnnotations: async () => {
      const paths = [
        ...new Set(
          get().tabs.flatMap((tab) =>
            tab.location.provider === "local" ? tab.entries.map((entry) => entry.id) : [],
          ),
        ),
      ];
      let tagsByPath: Record<string, TagRecord[]> = {};
      if (paths.length > 0) {
        try {
          tagsByPath = await api.getTagsForPaths(paths);
        } catch {
          return;
        }
      }
      set((state) => ({
        tabs: state.tabs.map((tab) => {
          if (tab.location.provider !== "local") return tab;
          let changed = false;
          const entries = tab.entries.map((entry) => {
            const names = tagsByPath[entry.id]?.map((tag) => tag.name) ?? [];
            const next = names.length > 0 ? names : undefined;
            const previous = entry.tags && entry.tags.length > 0 ? entry.tags : undefined;
            if ((previous ?? []).join("\u0000") === (next ?? []).join("\u0000")) return entry;
            changed = true;
            return { ...entry, tags: next };
          });
          return changed ? { ...tab, entries } : tab;
        }),
      }));
      const tagTabs = get().tabs.filter((tab) => tab.location.provider === "tag");
      await Promise.all(
        tagTabs.map((tab) =>
          loadTabInternal(tab.id, {
            preserveSelection: true,
            recordRecent: false,
            silent: true,
          }),
        ),
      );
    },

    refreshVirtualTabs: async () => {
      const tabs = get().tabs.filter(
        (tab) =>
          tab.location.provider === "search" ||
          tab.location.provider === "smart-folder" ||
          tab.location.provider === "gallery",
      );
      await Promise.all(
        tabs.map((tab) =>
          loadTabInternal(tab.id, {
            preserveSelection: true,
            recordRecent: false,
            recordSearch: false,
            silent: true,
          }),
        ),
      );
    },

    updateSearchTab: async (tabId, spec, options) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const location = searchLocation(spec);
      const replace = tab.location.provider === "search";
      if (replace && tab.location.path === location.path) {
        if ((options?.recordSearch ?? true) && spec.q.trim()) {
          void useSearchStore.getState().recordRecentSearch(spec.q.trim());
        }
        // Re-run the same query (e.g. after content indexing or index changes).
        await loadTabInternal(tabId, {
          preserveSelection: false,
          recordRecent: false,
          recordSearch: false,
        });
        return;
      }
      await get().navigate(tabId, location, {
        replace,
        recordRecent: false,
        recordSearch: options?.recordSearch ?? true,
      });
    },

    reportScroll: (tabId, scrollTop) => {
      scrollStore.set(tabId, scrollTop);
      const tab = get().tabs.find((item) => item.id === tabId);
      if (tab) historyScrollStore.set(`${tabId}:${tab.historyIndex}`, scrollTop);
    },

    getHistoryScroll: (tabId, index) => historyScrollStore.get(`${tabId}:${index}`) ?? 0,

    reportViewScroll: (tabId, view, scrollTop) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      viewScrollStore.set(`${tabId}:${view}`, scrollTop);
      if (tab) viewScrollStore.set(`${tabId}:${tab.historyIndex}:${view}`, scrollTop);
    },

    getViewScroll: (tabId, view, historyIndex) => {
      return (
        viewScrollStore.get(`${tabId}:${historyIndex}:${view}`) ??
        viewScrollStore.get(`${tabId}:${view}`) ??
        0
      );
    },

    setSort: (tabId, key) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const dateKey = key === "modified" || key === "created" || key === "added";
      const sortDir: SortDir =
        tab.sortKey === key ? (tab.sortDir === "asc" ? "desc" : "asc") : dateKey ? "desc" : "asc";
      get().updateViewPrefs(tabId, { sortKey: key, sortDir });
    },

    resortTabs: () => {
      const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
      set((state) => ({
        tabs: state.tabs.map((tab) => {
          if (
            tab.location.provider === "search" ||
            tab.location.provider === "smart-folder" ||
            tab.location.provider === "gallery"
          ) {
            return tab;
          }
          return {
            ...tab,
            entries: sortEntries(tab.entries, tab.sortKey, tab.sortDir, foldersOnTop),
          };
        }),
      }));
    },

    updateViewPrefs: (tabId, patch, options) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const currentPrefs = tabViewPrefs(tab);
      const presetIdProvided = Object.hasOwn(patch, "presetId");
      const presetFieldChanged = [
        "viewMode",
        "iconSize",
        "textSize",
        "gridSpacing",
        "sortKey",
        "sortDir",
        "groupBy",
        "stacks",
      ].some((field) => Object.hasOwn(patch, field));
      const adjustedPatch: Partial<TabViewPrefs> =
        !presetIdProvided && presetFieldChanged && currentPrefs.presetId
          ? { ...patch, presetId: null }
          : patch;
      const next = applyFolderPrefs(currentPrefs, adjustedPatch as FolderViewPrefs);
      const sortChanged =
        next.sortKey !== tab.sortKey ||
        next.sortDir !== tab.sortDir ||
        next.columns !== tab.columns;
      const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
      patchTab(set, get, tabId, (current) => ({
        ...prefsFields(next),
        ...(sortChanged
          ? { entries: sortEntries(current.entries, next.sortKey, next.sortDir, foldersOnTop) }
          : {}),
      }));
      if (options?.saveMemory !== false) {
        scheduleViewMemorySave(tabId, tab.location, next);
      }
      if (
        next.calculateAllSizes &&
        (!tab.calculateAllSizes || Object.keys(tab.folderSizes).length === 0)
      ) {
        void get().calculateFolderSizes(tabId);
      }
      requestPersist(get);
    },

    setViewMode: (tabId, mode) => {
      get().updateViewPrefs(tabId, { viewMode: mode });
    },

    setGroupBy: (tabId, groupBy) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      patchTab(set, get, tabId, () => ({ collapsedGroups: [] }));
      get().updateViewPrefs(tabId, { groupBy });
    },

    setStacks: (tabId, stacks) => {
      get().updateViewPrefs(tabId, { stacks });
    },

    zoomView: (tabId, direction) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      if (tab.viewMode === "gallery") {
        const factor = direction === "in" ? 1.25 : direction === "out" ? 0.8 : 1;
        const next =
          direction === "reset"
            ? 1
            : Math.max(0.5, Math.min(4, Number((tab.galleryZoom * factor).toFixed(2))));
        get().updateViewPrefs(tabId, { galleryZoom: next });
        return;
      }
      const order: IconSizeKey[] = ["small", "medium", "large", "xlarge"];
      if (direction === "reset") {
        get().updateViewPrefs(tabId, { iconSize: "medium" });
        return;
      }
      const index = Math.max(0, order.indexOf(tab.iconSize));
      const nextIndex =
        direction === "in" ? Math.min(order.length - 1, index + 1) : Math.max(0, index - 1);
      get().updateViewPrefs(tabId, { iconSize: order[nextIndex] ?? "medium" });
    },

    toggleGroupCollapsed: (tabId, groupId) => {
      patchTab(set, get, tabId, (tab) => {
        const has = tab.collapsedGroups.includes(groupId);
        return {
          collapsedGroups: has
            ? tab.collapsedGroups.filter((item) => item !== groupId)
            : [...tab.collapsedGroups, groupId],
        };
      });
    },

    setColumns: (tabId, columns) => {
      get().updateViewPrefs(tabId, { columns: normalizeColumns(columns) });
    },

    calculateFolderSizes: async (tabId, requestedPaths) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (tab?.location.provider !== "local") return;
      const candidates = tab.entries
        .filter(
          (entry) =>
            entry.kind === "folder" &&
            (!requestedPaths || requestedPaths.includes(entry.id)) &&
            !sizePendingPaths.has(entry.id) &&
            tab.folderSizes[entry.id] === undefined,
        )
        .map((entry) => entry.id);
      const paths = [...new Set(candidates)].slice(0, 200);
      if (paths.length === 0) return;
      for (const path of paths) sizePendingPaths.add(path);
      const requestId = `sizes-${Date.now()}-${++requestCounter}`;
      const locationPath = tab.location.path;
      try {
        const sizes = await api.calculateFolderSizes(requestId, paths);
        const latest = get().tabs.find((item) => item.id === tabId);
        if (latest && latest.location.path === locationPath) {
          const computed: Record<string, number> = {};
          for (const [path, size] of Object.entries(sizes)) {
            if (typeof size === "number" && Number.isFinite(size)) computed[path] = size;
          }
          if (Object.keys(computed).length > 0) {
            patchTab(set, get, tabId, (current) => ({
              folderSizes: { ...current.folderSizes, ...computed },
            }));
          }
        }
      } catch {
        // Folder sizes are best-effort metadata.
      } finally {
        for (const path of paths) sizePendingPaths.delete(path);
      }
    },

    applyViewDefaults: async (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const prefs = tabViewPrefs(tab);
      const saved = await useSettingsStore.getState().mutate((current) => ({
        ...current,
        views: {
          ...current.views,
          defaultView: prefs.viewMode,
          defaultIconSize: prefs.iconSize,
          defaultTextSize: prefs.textSize,
          defaultGridSpacing: prefs.gridSpacing,
          showItemInfo: prefs.showItemInfo,
          showIconPreviews: prefs.showIconPreview,
          relativeDates: prefs.relativeDates,
          calculateFolderSizes: prefs.calculateAllSizes,
        },
      }));
      if (saved) {
        useToastStore.getState().push({
          title: t("browser.viewOptions.savedDefaults"),
          tone: "success",
          durationMs: 2500,
        });
      }
    },

    applyViewToAllFolders: async (tabId) => {
      await get().applyViewDefaults(tabId);
      try {
        await api.resetAllViewMemory();
        useToastStore.getState().push({
          title: t("browser.viewOptions.appliedAll"),
          tone: "success",
          durationMs: 2500,
        });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    resetFolderView: async (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      if (tab.location.provider === "local" && tab.location.path) {
        try {
          await api.removeViewMemory("local", tab.location.path);
        } catch {
          // best-effort cleanup
        }
      }
      const prefs = defaultTabViewPrefs(useSettingsStore.getState().settings);
      const foldersOnTop = useSettingsStore.getState().settings?.views.keepFoldersOnTop ?? true;
      patchTab(set, get, tabId, (current) => ({
        ...prefsFields(prefs),
        entries: sortEntries(current.entries, prefs.sortKey, prefs.sortDir, foldersOnTop),
        folderSizes: {},
        collapsedGroups: [],
      }));
      requestPersist(get);
      useToastStore.getState().push({
        title: t("browser.viewOptions.resetFolder"),
        tone: "info",
        durationMs: 2500,
      });
    },

    resetAllFolderViews: async () => {
      try {
        await api.resetAllViewMemory();
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
        return;
      }
      const settings = useSettingsStore.getState().settings;
      const prefs = defaultTabViewPrefs(settings);
      const foldersOnTop = settings?.views.keepFoldersOnTop ?? true;
      set((state) => ({
        tabs: state.tabs.map((tab) => ({
          ...tab,
          ...prefsFields(prefs),
          entries: sortEntries(tab.entries, prefs.sortKey, prefs.sortDir, foldersOnTop),
          folderSizes: {},
          collapsedGroups: [],
        })),
      }));
      useToastStore.getState().push({
        title: t("browser.viewOptions.resetAll"),
        tone: "info",
        durationMs: 2500,
      });
    },

    selectOnly: (tabId, id) => {
      patchTab(set, get, tabId, () => ({ selection: [id], anchorId: id, activeId: id }));
    },

    toggleSelect: (tabId, id) => {
      patchTab(set, get, tabId, (tab) => {
        const result = toggleSelectionIds(tab.selection, id);
        return {
          selection: result.selection,
          activeId: id,
          anchorId: tab.anchorId ?? (result.selected ? id : (result.selection[0] ?? null)),
        };
      });
    },

    selectRange: (tabId, id, additive = false) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const visible = visibleEntriesForTab(tab, state.platform);
      const ids = visible.map((entry) => entry.id);
      const result = rangeSelectionIds(ids, tab.anchorId ?? tab.activeId, id);
      patchTab(set, get, tabId, () => ({
        selection: additive
          ? unionOrderedSelection(ids, tab.selection, result.selection)
          : result.selection,
        anchorId: result.anchorId,
        activeId: id,
      }));
    },

    selectAll: (tabId) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const visible = visibleEntriesForTab(tab, state.platform);
      const ids = visible.map((entry) => entry.id);
      patchTab(set, get, tabId, () => ({
        selection: ids,
        anchorId: ids[0] ?? null,
        activeId: ids[ids.length - 1] ?? null,
      }));
    },

    clearSelection: (tabId) => {
      patchTab(set, get, tabId, () => ({ selection: [], anchorId: null, activeId: null }));
    },

    invertSelection: (tabId) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const visible = visibleEntriesForTab(tab, state.platform);
      const ids = invertSelectionIds(
        visible.map((entry) => entry.id),
        tab.selection,
      );
      patchTab(set, get, tabId, () => ({
        selection: ids,
        anchorId: ids[0] ?? null,
        activeId: ids[ids.length - 1] ?? null,
      }));
    },

    setSelection: (tabId, ids) => {
      patchTab(set, get, tabId, () => ({
        selection: [...ids],
        anchorId: ids[0] ?? null,
        activeId: ids[ids.length - 1] ?? null,
      }));
    },

    moveActive: (tabId, move, extend) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return null;
      const visible = visibleEntriesForTab(tab, state.platform);
      if (visible.length === 0) return null;
      const ids = visible.map((entry) => entry.id);
      const currentIndex = tab.activeId ? ids.indexOf(tab.activeId) : -1;
      const page = 15;
      let nextIndex = currentIndex;
      if (currentIndex < 0) {
        nextIndex = move === "end" ? visible.length - 1 : 0;
      } else if (move === "up") nextIndex = Math.max(0, currentIndex - 1);
      else if (move === "down") nextIndex = Math.min(visible.length - 1, currentIndex + 1);
      else if (move === "home") nextIndex = 0;
      else if (move === "end") nextIndex = visible.length - 1;
      else if (move === "pageup") nextIndex = Math.max(0, currentIndex - page);
      else if (move === "pagedown") nextIndex = Math.min(visible.length - 1, currentIndex + page);
      const nextId = ids[nextIndex] ?? null;
      if (!nextId) return null;
      patchTab(set, get, tabId, (current) => {
        if (!extend) {
          return { activeId: nextId, anchorId: nextId, selection: [nextId] };
        }
        const anchor = current.anchorId ?? current.activeId ?? nextId;
        const start = ids.indexOf(anchor);
        const end = nextIndex;
        if (start < 0) {
          return { activeId: nextId, anchorId: nextId, selection: [nextId] };
        }
        const [from, to] = start <= end ? [start, end] : [end, start];
        return { activeId: nextId, anchorId: anchor, selection: ids.slice(from, to + 1) };
      });
      return nextId;
    },

    moveActiveTo: (tabId, id, extend, focusOnly = false) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const visible = visibleEntriesForTab(tab, state.platform);
      const ids = visible.map((entry) => entry.id);
      const targetIndex = ids.indexOf(id);
      if (targetIndex < 0) {
        if (!focusOnly) {
          patchTab(set, get, tabId, () => ({ selection: [id], anchorId: id, activeId: id }));
        }
        return;
      }
      patchTab(set, get, tabId, (current) => {
        const next = moveSelectionTo(current, ids, id, { extend, focusOnly });
        return {
          activeId: next.activeId,
          anchorId: next.anchorId,
          selection: next.selection,
        };
      });
    },

    openEntry: async (tabId, entry) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      const provider = entry.location.provider;
      if (provider === "volume") {
        const decoded = decodeVolumeEntryId(entry.id);
        if (!decoded) return;
        if (entry.kind === "folder") {
          const childDisplay = entry.location.display
            ? `${entry.location.display}/${entry.name}`
            : titleForLocation(entry.location);
          await get().navigate(
            tabId,
            {
              provider: "volume",
              path: formatVolumeLocationFromParts(decoded.parts),
              display: childDisplay,
            },
            { recordRecent: false },
          );
          return;
        }
        try {
          const staged = await api.stageVolumeEntry(entry.id);
          await api.openItem(staged.path);
        } catch (error) {
          useToastStore
            .getState()
            .pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
        }
        return;
      }
      if (provider === "archive") {
        const parsedEntry = parseArchiveEntryId(entry.id);
        if (!parsedEntry) return;
        const parsedLocation = parseArchivePath(parsedEntry.locationPath);
        if (entry.kind === "folder") {
          await get().navigate(
            tabId,
            archiveLocationFor({
              archives: [...parsedLocation.archives],
              inner: parsedEntry.inner,
            }),
            { recordRecent: false },
          );
          return;
        }
        if (entry.kind === "alias" || entry.kind === "symlink") {
          const { useLinksStore } = await import("@/stores/links");
          useLinksStore.getState().openAliasInArchive({
            tabId,
            archivePath: parsedEntry.locationPath,
            entryInner: parsedEntry.inner,
            entryName: entry.name,
          });
          return;
        }
        if (isNestedArchiveEntryName(entry.name)) {
          await get().navigate(
            tabId,
            archiveLocationFor({
              archives: [...parsedLocation.archives, parsedEntry.inner],
              inner: "",
            }),
            { recordRecent: false },
          );
          return;
        }
        try {
          await api.openArchiveEntry(
            parsedEntry.locationPath,
            parsedEntry.inner,
            tab?.archivePassword ?? null,
          );
          await get().refreshRecents();
        } catch (error) {
          useToastStore
            .getState()
            .pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
        }
        return;
      }
      if (entry.kind === "alias" || entry.kind === "symlink") {
        const { useLinksStore } = await import("@/stores/links");
        await useLinksStore.getState().openLinkEntry(tabId, entry);
        return;
      }
      if (entry.kind === "folder") {
        await get().navigate(tabId, localLocation(entry.id), { recordRecent: true });
        return;
      }
      if (isArchiveFileName(entry.name) && (entry.kind === "file" || entry.kind === "archive")) {
        await get().navigate(tabId, archiveRootLocation(entry.id), { recordRecent: false });
        return;
      }
      try {
        const cloudStatus = useNetworkStore.getState().cloudStatus[entry.id];
        const onlineOnly =
          cloudStatus?.onlineOnly === true || entry.cloudStatus?.onlineOnly === true;
        if (onlineOnly) {
          const network = useNetworkStore.getState();
          network.markHydrating(entry.id, true);
          const clear = () => useNetworkStore.getState().markHydrating(entry.id, false);
          setTimeout(clear, 1500);
        }
        await api.openItem(entry.id);
        await get().refreshRecents();
      } catch (error) {
        useNetworkStore.getState().markHydrating(entry.id, false);
        useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
      }
    },

    openSelected: async (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const targetId = tab.activeId ?? (tab.selection.length === 1 ? tab.selection[0] : null);
      if (!targetId) return;
      const entry = resolveTabEntry(tabId, targetId);
      if (entry) await get().openEntry(tabId, entry);
    },

    copyPaths: async (tabId, ids) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      let targetIds = ids ?? tab.selection;
      if (targetIds.length === 0 && tab.activeId) targetIds = [tab.activeId];
      let text: string;
      if (tab.location.provider === "archive" && targetIds.length > 0) {
        const parsedLocation = parseArchivePath(tab.location.path);
        const outer = parsedLocation.archives[0] ?? "";
        const sep = get().platform === "windows" ? "\\" : "/";
        text = targetIds
          .map((id) => {
            const parsed = parseArchiveEntryId(id);
            if (!parsed) return id;
            const outerFile = parseArchivePath(parsed.locationPath).archives[0] ?? outer;
            return `${outerFile}${sep}${parsed.inner.split("/").join(sep)}`;
          })
          .join("\n");
      } else if (targetIds.length > 0) {
        text = targetIds.join("\n");
      } else if (tab.location.provider === "local") {
        text = tab.location.path;
      } else if (tab.location.provider === "archive") {
        text = parseArchivePath(tab.location.path).archives[0] ?? tab.location.path;
      } else {
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Clipboard API can be unavailable in jsdom/headless contexts.
      }
      useToastStore.getState().push({
        title:
          targetIds.length > 1
            ? t("browser.copiedPaths", { count: targetIds.length })
            : t("browser.copiedPath"),
        tone: "success",
        durationMs: 2500,
      });
    },

    toggleFavorite: async (item) => {
      const current = get().favorites;
      const exists = current.some((fav) => fav.path === item.path);
      const next = exists
        ? current.filter((fav) => fav.path !== item.path)
        : [{ id: item.path, path: item.path, name: item.name, kind: item.kind }, ...current];
      try {
        const saved = await api.setFavorites(next);
        set({ favorites: saved });
        useToastStore.getState().push({
          title: exists
            ? t("browser.unpinned", { name: item.name })
            : t("browser.pinned", { name: item.name }),
          tone: "success",
          durationMs: 2500,
        });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    reorderFavorites: async (items) => {
      try {
        const saved = await api.setFavorites(items);
        set({ favorites: saved });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    refreshRecents: async () => {
      try {
        set({ recents: await api.getRecents() });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    removeRecent: async (path) => {
      try {
        set({ recents: await api.removeRecent(path) });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    clearRecents: async () => {
      try {
        set({ recents: await api.clearRecents() });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    revealInFolder: async (filePath, newTab = false) => {
      try {
        const parent = await api.localParentLocation(localLocation(filePath));
        if (!parent) return;
        if (newTab) {
          get().createTab(parent, { activate: true, selectAfterLoad: filePath });
        } else {
          const state = get();
          const active = state.activeTabId ?? state.tabs[0]?.id;
          if (active) await state.navigate(active, parent, { selectAfterLoad: filePath });
        }
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    createTab: (location, options) => {
      const settings = useSettingsStore.getState().settings;
      const defaultLocation =
        location ??
        (() => {
          const id =
            settings?.general.newTabLocation ?? settings?.general.defaultLocation ?? "home";
          if (id === "home") return homeLocation();
          const standard = get().standardLocations.find((item) => item.id === id);
          return standard ? localLocation(standard.path) : homeLocation();
        })();
      const stateBefore = get();
      const pane: PaneId =
        options?.pane === "secondary" && stateBefore.splitEnabled
          ? "secondary"
          : options?.pane === "primary"
            ? "primary"
            : stateBefore.splitEnabled
              ? stateBefore.activePane
              : "primary";
      const tab = makeTab(defaultLocation, {
        selectAfterLoad: options?.selectAfterLoad,
        pane,
      });
      const activate = options?.activate !== false;
      set((state) => {
        const panePositions = state.tabs
          .map((item, index) => (item.pane === pane ? index : -1))
          .filter((index) => index >= 0);
        let at: number;
        const lastPosition = panePositions[panePositions.length - 1];
        if (panePositions.length === 0 || lastPosition === undefined) {
          at = pane === "primary" ? 0 : state.tabs.length;
        } else if (options?.index === undefined) {
          at = lastPosition + 1;
        } else {
          const clamped = Math.max(0, Math.min(options.index, panePositions.length));
          const targetPosition = panePositions[clamped];
          at = targetPosition === undefined ? lastPosition + 1 : targetPosition;
        }
        const tabs = [...state.tabs];
        tabs.splice(at, 0, tab);
        if (!activate) {
          return { tabs };
        }
        return {
          tabs,
          activeTabId: tab.id,
          activePane: pane,
          paneActiveTabIds: { ...state.paneActiveTabIds, [pane]: tab.id },
        };
      });
      requestPersist(get);
      if (activate) {
        void loadTabInternal(tab.id, {
          selectAfterLoad: options?.selectAfterLoad ?? null,
          recordRecent: true,
        });
      }
      return tab.id;
    },

    setActiveTab: (tabId) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      if (state.activeTabId === tabId && state.activePane === tab.pane) return;
      set({
        activeTabId: tabId,
        activePane: tab.pane,
        paneActiveTabIds: { ...state.paneActiveTabIds, [tab.pane]: tabId },
      });
      if (
        loadableProvider(tab.location.provider) &&
        tab.entries.length === 0 &&
        !tab.loading &&
        !tab.error
      ) {
        void loadTabInternal(tabId, {
          recordRecent: tab.location.provider === "local",
          recordSearch: false,
        });
      }
      requestPersist(get);
    },

    closeTab: (tabId, options) => {
      const state = get();
      const index = state.tabs.findIndex((item) => item.id === tabId);
      if (index < 0) return;
      const closing = state.tabs[index];
      if (!closing) return;
      if (closing.pinned && !options?.force) {
        useToastStore.getState().push({
          title: t("phase14.tabs.pinnedCloseBlocked"),
          tone: "info",
          durationMs: 2000,
        });
        return;
      }
      if (closing.requestId) cancelRequestFor(closing.location.provider, closing.requestId);
      clearTabTransientState(tabId);
      const closed: ClosedTab = {
        title: closing.title,
        location: closing.location,
        history: closing.history.map((entry, i) =>
          i === closing.historyIndex
            ? { ...entry, selection: closing.selection, anchorId: closing.anchorId }
            : entry,
        ),
        historyIndex: closing.historyIndex,
        sortKey: closing.sortKey,
        sortDir: closing.sortDir,
        viewPrefs: tabViewPrefs(closing),
        pane: closing.pane,
      };
      const paneTabsBefore = paneTabsOf(state.tabs, closing.pane);
      const paneIndex = paneTabsBefore.findIndex((tab) => tab.id === tabId);
      let remaining = state.tabs.filter((item) => item.id !== tabId);
      const closedTabs = [...state.closedTabs.slice(-19), closed];
      let splitEnabled = state.splitEnabled;
      let activePane = state.activePane;
      const paneActiveTabIds: Record<PaneId, string | null> = {
        ...state.paneActiveTabIds,
      };
      const remainingInPane = remaining.filter((tab) => tab.pane === closing.pane);
      if (remainingInPane.length === 0) {
        paneActiveTabIds[closing.pane] = null;
        if (closing.pane === "secondary") {
          splitEnabled = false;
          if (activePane === "secondary") activePane = "primary";
        }
      } else if (paneActiveTabIds[closing.pane] === tabId) {
        const nextInPane =
          remainingInPane[Math.min(paneIndex, remainingInPane.length - 1)] ??
          remainingInPane[0] ??
          null;
        paneActiveTabIds[closing.pane] = nextInPane?.id ?? null;
      }
      const primaryLeft = remaining.filter((tab) => tab.pane === "primary");
      if (primaryLeft.length === 0) {
        if (remaining.length === 0) {
          const homeTab = makeTab(homeLocation());
          set({
            tabs: [homeTab],
            activeTabId: homeTab.id,
            closedTabs,
            splitEnabled: false,
            activePane: "primary",
            paneActiveTabIds: { primary: homeTab.id, secondary: null },
          });
          void loadTabInternal(homeTab.id, { recordRecent: false });
          requestPersist(get);
          return;
        }
        // Never leave a window with only a secondary pane: promote its tabs.
        remaining = remaining.map((tab) => ({ ...tab, pane: "primary" as PaneId }));
        splitEnabled = false;
        activePane = "primary";
        paneActiveTabIds.primary =
          (closing.pane === "secondary" ? null : paneActiveTabIds.secondary) ??
          remaining[0]?.id ??
          null;
        paneActiveTabIds.secondary = null;
      }
      const nextActive =
        resolvePaneActiveTab(remaining, paneActiveTabIds, activePane) ??
        resolvePaneActiveTab(remaining, paneActiveTabIds, "primary") ??
        remaining[0] ??
        null;
      if (nextActive) {
        paneActiveTabIds[nextActive.pane] = nextActive.id;
        if (
          loadableProvider(nextActive.location.provider) &&
          nextActive.entries.length === 0 &&
          !nextActive.loading &&
          !nextActive.error
        ) {
          void loadTabInternal(nextActive.id, {
            recordRecent: nextActive.location.provider === "local",
            recordSearch: false,
          });
        }
      }
      set({
        tabs: remaining,
        activeTabId: nextActive?.id ?? null,
        closedTabs,
        splitEnabled,
        activePane: nextActive?.pane ?? "primary",
        paneActiveTabIds,
      });
      requestPersist(get);
    },

    closeOtherTabs: (tabId) => {
      const state = get();
      const target = state.tabs.find((tab) => tab.id === tabId);
      if (!target) return;
      const kept = state.tabs.filter(
        (tab) => tab.id === tabId || tab.pane !== target.pane || tab.pinned,
      );
      for (const tab of state.tabs) {
        if (!kept.some((item) => item.id === tab.id)) {
          if (tab.requestId) cancelRequestFor(tab.location.provider, tab.requestId);
          clearTabTransientState(tab.id);
        }
      }
      const paneActiveTabIds = {
        ...state.paneActiveTabIds,
        [target.pane]: tabId,
      };
      set({
        tabs: kept,
        activeTabId: tabId,
        activePane: target.pane,
        paneActiveTabIds,
      });
      requestPersist(get);
    },

    closeTabsToRight: (tabId) => {
      const state = get();
      const target = state.tabs.find((item) => item.id === tabId);
      if (!target) return;
      const paneTabs = paneTabsOf(state.tabs, target.pane);
      const paneIndex = paneTabs.findIndex((tab) => tab.id === tabId);
      if (paneIndex < 0) return;
      const removedIds = new Set(
        paneTabs
          .slice(paneIndex + 1)
          .filter((tab) => !tab.pinned)
          .map((tab) => tab.id),
      );
      for (const tab of state.tabs) {
        if (removedIds.has(tab.id)) {
          if (tab.requestId) cancelRequestFor(tab.location.provider, tab.requestId);
          clearTabTransientState(tab.id);
        }
      }
      const remaining = state.tabs.filter((tab) => !removedIds.has(tab.id));
      const paneActiveTabIds = { ...state.paneActiveTabIds };
      const activeTab = remaining.find((tab) => tab.id === state.activeTabId);
      if (!activeTab) {
        paneActiveTabIds[target.pane] = tabId;
      }
      const nextActive =
        activeTab ??
        resolvePaneActiveTab(remaining, paneActiveTabIds, target.pane) ??
        remaining[0] ??
        null;
      if (nextActive) paneActiveTabIds[nextActive.pane] = nextActive.id;
      set({
        tabs: remaining,
        activeTabId: nextActive?.id ?? null,
        activePane: nextActive?.pane ?? state.activePane,
        paneActiveTabIds,
      });
      requestPersist(get);
    },

    duplicateTab: (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return null;
      const clone = makeTab(tab.location, {
        title: tab.title,
        history: tab.history.map((entry) => ({ ...entry, selection: [...entry.selection] })),
        historyIndex: tab.historyIndex,
        viewPrefs: tabViewPrefs(tab),
        pane: tab.pane,
        pinned: tab.pinned,
      });
      set((state) => {
        const index = state.tabs.findIndex((item) => item.id === tabId);
        const tabs = [...state.tabs];
        tabs.splice(index + 1, 0, clone);
        const paneActiveTabIds = { ...state.paneActiveTabIds, [tab.pane]: clone.id };
        return {
          tabs,
          activeTabId: clone.id,
          activePane: tab.pane,
          paneActiveTabIds,
        };
      });
      void loadTabInternal(clone.id, {
        recordRecent: false,
        preserveSelection: true,
        loadMemory: false,
      });
      requestPersist(get);
      return clone.id;
    },

    newTabToRight: (tabId) => {
      const state = get();
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) {
        return get().createTab(undefined, { activate: true });
      }
      const paneTabs = paneTabsOf(state.tabs, tab.pane);
      const paneIndex = paneTabs.findIndex((item) => item.id === tabId);
      return get().createTab(undefined, {
        activate: true,
        index: paneIndex >= 0 ? paneIndex + 1 : undefined,
        pane: tab.pane,
      });
    },

    reopenClosedTab: () => {
      const state = get();
      const closed = state.closedTabs[state.closedTabs.length - 1];
      if (!closed) return;
      const pane: PaneId =
        closed.pane === "secondary" && state.splitEnabled ? "secondary" : "primary";
      const tab = makeTab(closed.location, {
        title: closed.title,
        history: closed.history,
        historyIndex: closed.historyIndex,
        viewPrefs: closed.viewPrefs,
        pane,
      });
      set({
        tabs: [...state.tabs, tab],
        activeTabId: tab.id,
        activePane: pane,
        paneActiveTabIds: { ...state.paneActiveTabIds, [pane]: tab.id },
        closedTabs: state.closedTabs.slice(0, -1),
      });
      if (loadableProvider(tab.location.provider)) {
        void loadTabInternal(tab.id, {
          recordRecent: false,
          recordSearch: false,
          preserveSelection: true,
          loadMemory: false,
        });
      }
      requestPersist(get);
    },

    reorderTabs: (fromIndex, toIndex) => {
      set((state) => {
        const positions = state.tabs
          .map((tab, index) => (tab.pane === state.activePane ? index : -1))
          .filter((index) => index >= 0);
        if (
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= positions.length ||
          toIndex >= positions.length ||
          fromIndex === toIndex
        ) {
          return {};
        }
        const ordered = positions
          .map((index) => state.tabs[index])
          .filter((tab): tab is TabState => Boolean(tab));
        const [moved] = ordered.splice(fromIndex, 1);
        if (!moved) return {};
        ordered.splice(toIndex, 0, moved);
        const tabs = [...state.tabs];
        positions.forEach((position, index) => {
          const replacement = ordered[index];
          if (replacement) tabs[position] = replacement;
        });
        return { tabs };
      });
      requestPersist(get);
    },

    adoptDroppedTab: (payload, index) => {
      const history =
        payload.history && payload.history.length > 0
          ? payload.history.map((entry) => ({
              location: entry.location,
              selection: [...(entry.selection ?? [])],
              anchorId: entry.anchorId ?? null,
            }))
          : undefined;
      const historyIndex = Math.min(
        Math.max(0, payload.historyIndex ?? 0),
        Math.max(0, (history?.length ?? 1) - 1),
      );
      const stateBefore = get();
      const pane: PaneId = stateBefore.splitEnabled ? stateBefore.activePane : "primary";
      const tab = makeTab(payload.location, {
        title: payload.title,
        history,
        historyIndex,
        viewPrefs: payload.viewPrefs,
        pane,
      });
      set((state) => {
        const panePositions = state.tabs
          .map((item, i) => (item.pane === pane ? i : -1))
          .filter((i) => i >= 0);
        let at: number;
        const lastPosition = panePositions[panePositions.length - 1];
        if (panePositions.length === 0 || lastPosition === undefined) {
          at = pane === "primary" ? 0 : state.tabs.length;
        } else if (index === undefined) {
          at = lastPosition + 1;
        } else {
          const clamped = Math.max(0, Math.min(index, panePositions.length));
          const targetPosition = panePositions[clamped];
          at = targetPosition === undefined ? lastPosition + 1 : targetPosition;
        }
        const tabs = [...state.tabs];
        tabs.splice(at, 0, tab);
        return {
          tabs,
          activeTabId: tab.id,
          activePane: pane,
          paneActiveTabIds: { ...state.paneActiveTabIds, [pane]: tab.id },
        };
      });
      if (loadableProvider(tab.location.provider)) {
        void loadTabInternal(tab.id, {
          recordRecent: tab.location.provider === "local",
          recordSearch: false,
          preserveSelection: true,
          loadMemory: false,
        });
      }
      requestPersist(get);
      return tab.id;
    },

    moveTabToNewWindow: async (tabId) => {
      const tab = get().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      try {
        await get().saveSessionNow();
        await api.createKestrelWindow(tab.location);
        get().closeTab(tabId, { force: true });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    setActivePane: (pane) => {
      const state = get();
      if (pane === "secondary" && !state.splitEnabled) return;
      const target = resolvePaneActiveTab(state.tabs, state.paneActiveTabIds, pane);
      if (!target) return;
      const paneActiveTabIds = { ...state.paneActiveTabIds, [pane]: target.id };
      set({
        activePane: pane,
        activeTabId: target.id,
        paneActiveTabIds,
      });
      if (
        loadableProvider(target.location.provider) &&
        target.entries.length === 0 &&
        !target.loading &&
        !target.error
      ) {
        void loadTabInternal(target.id, {
          recordRecent: false,
          recordSearch: false,
        });
      }
      requestPersist(get);
    },

    toggleSplitPane: () => {
      const state = get();
      if (state.splitEnabled) {
        get().closeSplitPane();
        return;
      }
      const primary = resolvePaneActiveTab(state.tabs, state.paneActiveTabIds, "primary");
      const location = primary?.location ?? homeLocation();
      const tab = makeTab(location, {
        title: titleForLocation(location),
        history: [
          {
            location,
            selection: [],
            anchorId: null,
          },
        ],
        viewPrefs: primary ? tabViewPrefs(primary) : undefined,
        pane: "secondary",
      });
      set((current) => ({
        tabs: [...current.tabs, tab],
        splitEnabled: true,
        activePane: "secondary",
        activeTabId: tab.id,
        paneActiveTabIds: { ...current.paneActiveTabIds, secondary: tab.id },
      }));
      if (loadableProvider(location.provider)) {
        void loadTabInternal(tab.id, {
          recordRecent: false,
          recordSearch: false,
          preserveSelection: false,
          loadMemory: true,
        });
      }
      requestPersist(get);
    },

    closeSplitPane: () => {
      const state = get();
      if (!state.splitEnabled) return;
      for (const tab of state.tabs) {
        if (tab.pane === "secondary" && tab.requestId) {
          cancelRequestFor(tab.location.provider, tab.requestId);
        }
      }
      const remaining = state.tabs.filter((tab) => tab.pane === "primary");
      const paneActiveTabIds: Record<PaneId, string | null> = {
        primary: state.paneActiveTabIds.primary,
        secondary: null,
      };
      const active =
        resolvePaneActiveTab(remaining, paneActiveTabIds, "primary") ?? remaining[0] ?? null;
      if (active) paneActiveTabIds.primary = active.id;
      set({
        tabs: remaining,
        splitEnabled: false,
        activePane: "primary",
        activeTabId: active?.id ?? null,
        paneActiveTabIds,
      });
      requestPersist(get);
    },

    setSplitOrientation: (orientation) => {
      set({ splitOrientation: orientation });
      requestPersist(get);
    },

    setSplitRatio: (ratio) => {
      set({ splitRatio: Math.min(0.8, Math.max(0.2, ratio)) });
      requestPersist(get);
    },

    setLinkedNavigation: (linked) => {
      set({ linkedNavigation: linked });
      requestPersist(get);
    },

    togglePinTab: (tabId) => {
      set((state) => ({
        tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, pinned: !tab.pinned } : tab)),
      }));
      requestPersist(get);
    },

    copyMoveToOtherPane: async (tabId, move) => {
      const state = get();
      const sourceTab = state.tabs.find((tab) => tab.id === tabId);
      if (!sourceTab) return false;
      if (!state.splitEnabled) {
        useToastStore.getState().push({
          title: t("phase14.panes.enableSplitFirst"),
          tone: "info",
          durationMs: 2000,
        });
        return false;
      }
      const otherPane: PaneId = sourceTab.pane === "primary" ? "secondary" : "primary";
      const destinationTab = resolvePaneActiveTab(state.tabs, state.paneActiveTabIds, otherPane);
      if (destinationTab?.location.provider !== "local") {
        useToastStore.getState().push({
          title: t("phase14.panes.otherPaneNotLocal"),
          tone: "info",
          durationMs: 2200,
        });
        return false;
      }
      if (sourceTab.location.provider !== "local") {
        useToastStore.getState().push({
          title: t("phase14.panes.sourceNotLocal"),
          tone: "info",
          durationMs: 2200,
        });
        return false;
      }
      const selected = sourceTab.selection.length
        ? sourceTab.selection
        : sourceTab.activeId
          ? [sourceTab.activeId]
          : [];
      const entryIdSet = new Set(sourceTab.entries.map((entry) => entry.id));
      const sources = selected.filter((id) => entryIdSet.has(id));
      if (sources.length === 0) {
        useToastStore.getState().push({
          title: t("phase14.panes.selectItemsFirst"),
          tone: "info",
          durationMs: 2000,
        });
        return false;
      }
      try {
        const job = await startOperation({
          kind: move ? "move" : "copy",
          sources,
          destination: destinationTab.location.path,
        });
        if (job) {
          useToastStore.getState().push({
            title: t(move ? "phase14.panes.movedToOtherPane" : "phase14.panes.copiedToOtherPane", {
              count: sources.length,
            }),
            tone: "success",
            durationMs: 2400,
          });
          return true;
        }
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
      return false;
    },

    openWorkspace: (workspace) => {
      const state = get();
      if (!workspace.tabs || workspace.tabs.length === 0) return;
      for (const tab of state.tabs) {
        if (tab.requestId) cancelRequestFor(tab.location.provider, tab.requestId);
      }
      const tabs = workspace.tabs.map((item) =>
        makeTab(item.location, {
          title: item.title || titleForLocation(item.location),
          viewPrefs: item.viewMode ? { viewMode: item.viewMode as ViewMode } : undefined,
        }),
      );
      const activeIndex = Math.min(Math.max(0, workspace.activeIndex), tabs.length - 1);
      const active = tabs[activeIndex] ?? tabs[0] ?? null;
      set({
        tabs,
        activeTabId: active?.id ?? null,
        splitEnabled: false,
        activePane: "primary",
        paneActiveTabIds: { primary: active?.id ?? null, secondary: null },
      });
      if (active) {
        const target = active;
        void loadTabInternal(target.id, {
          recordRecent: false,
          preserveSelection: false,
          loadMemory: true,
        });
      }
      requestPersist(get);
    },

    openLocationInNewWindow: async (location) => {
      try {
        await get().saveSessionNow();
        await api.createKestrelWindow(location);
        useToastStore
          .getState()
          .push({ title: t("browser.openedNewWindow"), tone: "success", durationMs: 2500 });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    mergeAllWindows: async () => {
      try {
        await mergeInSession();
        useToastStore
          .getState()
          .push({ title: t("browser.mergedWindows"), tone: "success", durationMs: 2500 });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },

    saveSessionNow: async () => {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      await flushPendingViewSaves();
      const state = get();
      if (!state.initialized) return;
      await api.saveWindowSession(state.windowLabel, serializeSession(state));
    },

    closeWindow: async () => {
      try {
        await get().saveSessionNow();
      } catch {
        // continue closing even if persistence failed
      }
      try {
        await api.closeWindowSession();
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error));
      }
    },
  };
});

/** Clears module-level timers/caches between tests (not used by the app). */
export function resetBrowserRuntimeState(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  for (const pending of pendingViewSaves.values()) clearTimeout(pending.timer);
  pendingViewSaves.clear();
  sizePendingPaths.clear();
  tabEntryViewRegistrations.clear();
  scrollStore.clear();
  historyScrollStore.clear();
  viewScrollStore.clear();
  tabCounter = 0;
  requestCounter = 0;
  useBrowserStore.setState({
    splitEnabled: false,
    splitOrientation: "horizontal",
    splitRatio: 0.5,
    activePane: "primary",
    paneActiveTabIds: { primary: null, secondary: null },
    linkedNavigation: false,
  });
}

export function getWindowLabelInitial(): string {
  if (typeof window === "undefined") return "main";
  if (isTauriRuntime()) {
    // Set by AppShell after reading the Tauri window label; default main.
    return window.__KESTREL_WINDOW_LABEL__ ?? "main";
  }
  return new URLSearchParams(window.location.search).get("window") ?? "main";
}

setOperationCompletedHandler((job) => {
  useBrowserStore.getState().handleOperationCompleted(job);
});

// Keep TabSession in the public type surface for callers/tests.
export type { TabSession };
export { browserEntryVisible };
