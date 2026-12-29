import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CloudProviderIcon } from "@/components/browser/CloudActions";
import { DeveloperMenus } from "@/components/browser/DeveloperMenus";
import { DriveGlyph, driveUsedPercent } from "@/components/browser/driveShared";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloudIcon,
  FileIcon,
  FolderIcon,
  HardDriveIcon,
  HomeIcon,
  ImageIcon,
  MonitorIcon,
  NetworkIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
} from "@/components/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  IconButton,
  Spinner,
} from "@/components/ui";
import { formatBytes, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { ChildFolder, DriveInfo, FavoriteItem, SmartFolder } from "@/lib/ipc/types";
import { isPathInside, splitPathSegments } from "@/lib/pathDisplay";
import { galleryLocation, smartFolderLocation } from "@/lib/search/searchTab";
import { resolveSidebarOrder, type SidebarSectionId } from "@/lib/toolbar";
import {
  computerLocation,
  homeLocation,
  localLocation,
  networkLocation,
  recentsLocation,
  samePath,
  tagLocation,
  trashLocation,
  useBrowserStore,
} from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { usePlatformStore } from "@/stores/platform";
import { useNativeIconUrl } from "@/stores/resources";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const COLLAPSED_KEY = "kestrel.sidebar.collapsed.v1";

async function copyPathText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Clipboard API can be unavailable in jsdom/headless contexts.
  }
}

function sidebarDriveKey(drive: DriveInfo): string {
  return (
    drive.mountLabel.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") ||
    drive.id.replace(/[^A-Za-z0-9]+/g, "-")
  );
}

type CollapsedMap = Record<string, boolean>;

function loadCollapsed(): CollapsedMap {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(COLLAPSED_KEY);
    return raw ? (JSON.parse(raw) as CollapsedMap) : {};
  } catch {
    return {};
  }
}

function saveCollapsed(map: CollapsedMap): void {
  try {
    if (typeof localStorage !== "undefined")
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

const ITEM_BASE =
  "flex h-[var(--row-height)] w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-[length:var(--text-md)] transition-colors";
const ITEM_IDLE =
  "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]";
const ITEM_ACTIVE = "bg-[var(--accent-soft)] font-medium text-[var(--accent)]";

function SidebarSection({
  id,
  title,
  collapsed,
  onToggle,
  children,
  dropProps,
  order,
}: {
  id: string;
  title: string;
  collapsed: boolean;
  onToggle: (id: string) => void;
  children: ReactNode;
  dropProps?: Record<string, string>;
  order?: number;
}) {
  return (
    <section className="mb-2" aria-label={title} style={{ order }} {...dropProps}>
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => onToggle(id)}
        className="flex h-6 w-full cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-1 pr-8 text-left text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
      >
        {collapsed ? <ChevronRightIcon size={11} /> : <ChevronDownIcon size={11} />}
        <span>{title}</span>
      </button>
      {collapsed ? null : <div className="mt-0.5">{children}</div>}
    </section>
  );
}

/** Expandable lazy folder tree for the sidebar Locations section (item 2.14). */
function FolderTree({
  activePath,
  showHidden,
}: {
  activePath: string | null;
  showHidden: boolean;
}) {
  const roots = useBrowserStore((state) => state.roots);
  const drives = useNetworkStore((state) => state.drives);
  const platform = useBrowserStore((state) => state.platform);
  const navigate = useBrowserStore((state) => state.navigate);
  const autoExpand = useSettingsStore((state) => state.settings?.sidebar.autoExpandCurrent ?? true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [children, setChildren] = useState<Record<string, ChildFolder[]>>({});
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const childrenRef = useRef<Record<string, ChildFolder[]>>({});
  const loadingRef = useRef<Set<string>>(new Set());

  const ensureChildren = useCallback(
    async (path: string, force = false) => {
      if (!force && (childrenRef.current[path] !== undefined || loadingRef.current.has(path)))
        return;
      loadingRef.current.add(path);
      setLoading(new Set(loadingRef.current));
      try {
        const list = await api.listChildFolders(path, showHidden);
        childrenRef.current = { ...childrenRef.current, [path]: list };
        setChildren({ ...childrenRef.current });
      } catch {
        childrenRef.current = { ...childrenRef.current, [path]: [] };
        setChildren({ ...childrenRef.current });
      } finally {
        loadingRef.current.delete(path);
        setLoading(new Set(loadingRef.current));
      }
    },
    [showHidden],
  );

  // Reload cached children when the hidden-items setting changes.
  useEffect(() => {
    const openPaths = Object.keys(childrenRef.current);
    childrenRef.current = {};
    setChildren({});
    for (const path of openPaths) void ensureChildren(path, true);
  }, [ensureChildren]);

  // Auto-expand ancestors of the current folder.
  useEffect(() => {
    if (!autoExpand || !activePath) return;
    const segments = splitPathSegments(activePath, platform);
    const ancestors = segments.slice(0, -1).map((segment) => segment.path);
    if (ancestors.length === 0) return;
    setExpanded((previous) => {
      const next = new Set(previous);
      let changed = false;
      for (const path of ancestors) {
        if (!next.has(path)) {
          next.add(path);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
    for (const path of ancestors) void ensureChildren(path);
  }, [activePath, autoExpand, platform, ensureChildren]);

  const toggle = (path: string) => {
    if (expanded.has(path)) {
      const next = new Set(expanded);
      next.delete(path);
      setExpanded(next);
    } else {
      const next = new Set(expanded);
      next.add(path);
      setExpanded(next);
      void ensureChildren(path);
    }
  };

  const openFolder = (path: string) => {
    const tabId = useBrowserStore.getState().activeTabId;
    if (tabId) void navigate(tabId, localLocation(path), { recordRecent: true });
  };

  const renderNode = (
    name: string,
    path: string,
    depth: number,
    keyPrefix: string,
    drive?: DriveInfo,
  ) => {
    const isExpanded = expanded.has(path);
    const kids = children[path];
    const isLoading = loading.has(path);
    const hasChildren = kids === undefined ? true : kids.length > 0;
    const isActive = activePath ? samePath(path, activePath, platform) : false;
    const indent = 6 + depth * 14;
    return (
      // biome-ignore lint/a11y/useFocusableInteractive: focusable container owns keyboard navigation
      <div
        key={`${keyPrefix}:${path}`}
        role="treeitem"
        aria-expanded={kids === undefined ? undefined : isExpanded}
        aria-level={depth + 1}
        aria-selected={isActive}
      >
        <div
          className={`flex h-[var(--row-height)] items-center rounded-[var(--radius-sm)] pr-1 ${
            isActive ? ITEM_ACTIVE : ITEM_IDLE
          }`}
          style={{ paddingLeft: indent }}
        >
          <button
            type="button"
            aria-label={
              isExpanded ? t("sidebar.tree.collapse", { name }) : t("sidebar.tree.expand", { name })
            }
            onClick={(event) => {
              event.stopPropagation();
              toggle(path);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" && !isExpanded) {
                event.preventDefault();
                toggle(path);
              } else if (event.key === "ArrowLeft" && isExpanded) {
                event.preventDefault();
                toggle(path);
              }
            }}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
          >
            {isLoading ? (
              <Spinner size={10} />
            ) : hasChildren ? (
              isExpanded ? (
                <ChevronDownIcon size={11} />
              ) : (
                <ChevronRightIcon size={11} />
              )
            ) : (
              <span className="inline-block h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            data-sidebar-item="true"
            data-drop-kind="sidebar-folder"
            data-drop-path={path}
            data-drop-label={name}
            onClick={() => openFolder(path)}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                useBrowserStore.getState().createTab(localLocation(path), { activate: true });
              }
            }}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[length:var(--text-md)]"
          >
            {drive ? (
              <DriveGlyph drive={drive} size={14} className="shrink-0 text-[var(--accent)]" />
            ) : (
              <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
            )}
            <span className="min-w-0 flex-1 truncate-1">{name}</span>
            {drive?.totalBytes && drive.totalBytes > 0 ? (
              <span
                role="progressbar"
                aria-label={t("drive.capacityAria", {
                  name: drive.label,
                  used: formatBytes(drive.totalBytes - (drive.freeBytes ?? 0)),
                  total: formatBytes(drive.totalBytes),
                  free: formatBytes(drive.freeBytes ?? 0),
                })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={driveUsedPercent(drive)}
                className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-[var(--bg-subtle)]"
              >
                <span
                  className="block h-full rounded-full bg-[var(--accent)]"
                  style={{ width: `${driveUsedPercent(drive)}%` }}
                />
              </span>
            ) : null}
          </button>
        </div>
        {isExpanded && kids && kids.length > 0 ? (
          // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
          <div role="group">
            {kids.map((child) => renderNode(child.name, child.path, depth + 1, keyPrefix))}
          </div>
        ) : isExpanded && kids && kids.length === 0 ? (
          <div
            className="py-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
            style={{ paddingLeft: indent + 26 }}
          >
            {t("browser.noSubfolders")}
          </div>
        ) : null}
      </div>
    );
  };

  const treeRoots =
    drives.length > 0
      ? drives
          .filter((drive) => drive.mountState !== "unmounted" && Boolean(drive.mountPoint))
          .map((drive) => ({
            key: `drive:${drive.id}`,
            label: drive.label,
            path: drive.mountPoint,
            drive,
          }))
      : roots.map((root) => ({
          key: `root:${root.path}`,
          label: root.label,
          path: root.path,
          drive: undefined,
        }));

  return (
    <div role="tree" aria-label={t("sidebar.tree.label")} className="flex flex-col gap-0.5">
      {treeRoots.map((root) => renderNode(root.label, root.path, 0, root.key, root.drive))}
    </div>
  );
}

function SidebarNativeIcon({ path, fallback }: { path: string; fallback: ReactNode }) {
  const url = useNativeIconUrl(path, 16, true);
  if (url) {
    return (
      <img
        src={url}
        alt=""
        data-testid="sidebar-native-icon"
        className="h-4 w-4 shrink-0 object-contain"
      />
    );
  }
  return <>{fallback}</>;
}

function favoriteIcon(kind: FavoriteItem["kind"]) {
  return kind === "file" ? (
    <FileIcon size={14} className="shrink-0 text-[var(--text-tertiary)]" />
  ) : (
    <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
  );
}

/** Real sidebar: favorites, quick locations, tree/list locations, placeholders (2.13/2.14). */
export function Sidebar() {
  const platform = useBrowserStore((state) => state.platform);
  const standardLocations = useBrowserStore((state) => state.standardLocations);
  const roots = useBrowserStore((state) => state.roots);
  const favorites = useBrowserStore((state) => state.favorites);
  const recents = useBrowserStore((state) => state.recents);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);
  const toggleFavorite = useBrowserStore((state) => state.toggleFavorite);
  const reorderFavorites = useBrowserStore((state) => state.reorderFavorites);
  const openLocationInNewWindow = useBrowserStore((state) => state.openLocationInNewWindow);
  const revealInFolder = useBrowserStore((state) => state.revealInFolder);
  const refreshRecents = useBrowserStore((state) => state.refreshRecents);
  const tags = useTagsStore((state) => state.tags);
  const deleteTag = useTagsStore((state) => state.deleteTag);
  const loadTags = useTagsStore((state) => state.loadTags);
  const openTagEditor = useUiStore((state) => state.openTagEditor);
  const openSmartFolderEditor = useUiStore((state) => state.openSmartFolderEditor);
  const smartFolders = useSearchStore((state) => state.smartFolders);
  const deleteSmartFolder = useSearchStore((state) => state.deleteSmartFolder);
  const saveSmartFolder = useSearchStore((state) => state.saveSmartFolder);
  const duplicateSmartFolder = useSearchStore((state) => state.duplicateSmartFolder);
  const reorderSmartFolders = useSearchStore((state) => state.reorderSmartFolders);
  const settings = useSettingsStore((state) => state.settings);
  const mutateSettings = useSettingsStore((state) => state.mutate);
  const capabilities = usePlatformStore((state) => state.capabilities);
  const drives = useNetworkStore((state) => state.drives);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const hideCloudRoot = useNetworkStore((state) => state.hideCloudRoot);
  const openDriveProperties = useUiStore((state) => state.openDriveProperties);
  const openNetworkDialog = useUiStore((state) => state.openNetworkDialog);
  const wsl = usePlatformStore((state) => state.wsl);
  const wslLoading = usePlatformStore((state) => state.wslLoading);
  const refreshWsl = usePlatformStore((state) => state.refreshWsl);
  const [collapsed, setCollapsed] = useState<CollapsedMap>(() => loadCollapsed());
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [draggingSmartId, setDraggingSmartId] = useState<string | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const showHidden = settings?.views.showHidden ?? false;
  const sidebar = settings?.sidebar;

  const activeLocalPath = activeTab?.location.provider === "local" ? activeTab.location.path : null;
  const activeProvider = activeTab?.location.provider;

  const toggleSection = (id: string) => {
    setCollapsed((previous) => {
      const next = { ...previous, [id]: !previous[id] };
      saveCollapsed(next);
      return next;
    });
  };

  const navigateTo = (path: string) => {
    if (!activeTabId) return;
    void navigate(activeTabId, localLocation(path), { recordRecent: true });
  };

  const navigateToTag = (tagId: string, name: string) => {
    const location = tagLocation(tagId, name);
    if (activeTabId) {
      void navigate(activeTabId, location, { recordRecent: false });
    } else {
      createTab(location, { activate: true });
    }
  };

  const openSmartFolder = (folder: SmartFolder, newTab = false) => {
    const location = smartFolderLocation(folder.id, folder.name);
    if (newTab) {
      createTab(location, { activate: true });
    } else if (activeTabId) {
      void navigate(activeTabId, location, { recordRecent: false });
    } else {
      createTab(location, { activate: true });
    }
  };

  const openGallery = () => {
    const location = galleryLocation();
    if (activeTabId) {
      void navigate(activeTabId, location, { recordRecent: false });
    } else {
      createTab(location, { activate: true });
    }
  };

  const handleSmartDrop = (event: DragEvent<HTMLDivElement>, targetIndex: number) => {
    event.preventDefault();
    const fromId = draggingSmartId;
    setDraggingSmartId(null);
    if (!fromId) return;
    const fromIndex = smartFolders.findIndex((folder) => folder.id === fromId);
    if (fromIndex < 0 || fromIndex === targetIndex) return;
    const next = [...smartFolders];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(targetIndex, 0, moved);
    void reorderSmartFolders(next.map((folder) => folder.id));
  };

  useEffect(() => {
    if (tags.length === 0) void loadTags();
  }, [tags.length, loadTags]);

  useEffect(() => {
    void useNetworkStore.getState().initialize();
  }, []);

  const openFavorite = async (favorite: FavoriteItem) => {
    if (favorite.kind === "folder") {
      navigateTo(favorite.path);
      return;
    }
    try {
      await api.openItem(favorite.path);
      await refreshRecents();
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  };

  const standardById = useMemo(() => {
    const map = new Map<string, string>();
    for (const location of standardLocations) map.set(location.id, location.path);
    return map;
  }, [standardLocations]);

  const standardFolderLink = (id: string, labelKey: MessageKey, icon: ReactNode) => {
    const path = standardById.get(id);
    if (!path) return null;
    const active = activeLocalPath !== null && samePath(activeLocalPath, path, platform);
    return (
      <button
        key={id}
        type="button"
        data-sidebar-item="true"
        data-drop-kind="sidebar-folder"
        data-drop-path={path}
        data-drop-label={t(labelKey)}
        aria-current={active ? "page" : undefined}
        onClick={() => navigateTo(path)}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            createTab(localLocation(path), { activate: true });
          }
        }}
        className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
      >
        <span className="shrink-0">
          <SidebarNativeIcon path={path} fallback={icon} />
        </span>
        <span className="truncate-1">{t(labelKey)}</span>
      </button>
    );
  };

  const handleFavoriteDrop = (event: DragEvent<HTMLDivElement>, targetIndex: number) => {
    event.preventDefault();
    const from = draggingIndex;
    setDraggingIndex(null);
    if (from === null || from === targetIndex) return;
    const next = [...favorites];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(targetIndex, 0, moved);
    void reorderFavorites(next);
  };

  const handleNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const target = event.target as HTMLElement;
    if (!target.matches("[data-sidebar-item]")) return;
    const items = Array.from(
      navRef.current?.querySelectorAll<HTMLElement>("[data-sidebar-item]:not([disabled])") ?? [],
    );
    const index = items.indexOf(target);
    if (index < 0) return;
    event.preventDefault();
    const next = items[index + (event.key === "ArrowDown" ? 1 : -1)];
    next?.focus();
  };

  const favoriteCount = favorites.length;
  const recentFileCount = recents.filter((item) => item.kind === "file").length;
  const treeMode = sidebar?.navigationTree ?? false;
  const sectionOrder = resolveSidebarOrder(sidebar?.sectionOrder);
  const orderOf = (id: SidebarSectionId) => sectionOrder.indexOf(id);

  return (
    <nav
      ref={navRef}
      id="sidebar"
      data-testid="sidebar"
      data-focus-region="sidebar"
      tabIndex={-1}
      aria-label={t("sidebar.label")}
      onKeyDown={handleNavKeyDown}
      className="relative flex h-full min-h-0 flex-col bg-[var(--bg-sidebar)] focus:outline-none"
    >
      <div className="absolute right-1.5 top-1.5 z-10 rounded-[var(--radius-sm)] bg-[var(--bg-sidebar)]">
        <SidebarCollapseButton />
      </div>
      <div className="scroll-area flex flex-1 flex-col px-2 py-2">
        {sidebar?.showFavorites !== false ? (
          <SidebarSection
            id="favorites"
            title={t("sidebar.favorites")}
            collapsed={Boolean(collapsed.favorites)}
            order={orderOf("favorites")}
            onToggle={toggleSection}
            dropProps={{
              "data-drop-kind": "favorites",
              "data-drop-label": t("sidebar.favorites"),
            }}
          >
            {favoriteCount === 0 ? (
              <p className="px-2 py-1 text-[length:var(--text-xs)] leading-4 text-[var(--text-tertiary)]">
                {t("sidebar.favoritesEmpty")}
              </p>
            ) : (
              // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
              <div
                role="list"
                aria-label={t("sidebar.favorites")}
                className="flex flex-col gap-0.5"
              >
                {favorites.map((favorite, index) => (
                  <ContextMenu key={favorite.id}>
                    <ContextMenuTrigger asChild>
                      {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
                      <div
                        role="listitem"
                        draggable
                        data-testid={`favorite-${favorite.name}`}
                        onDragStart={(event) => {
                          setDraggingIndex(index);
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", String(index));
                        }}
                        onDragOver={(event) => {
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                        }}
                        onDrop={(event) => handleFavoriteDrop(event, index)}
                        onDragEnd={() => setDraggingIndex(null)}
                        className="flex items-center"
                      >
                        <button
                          type="button"
                          data-sidebar-item="true"
                          {...(favorite.kind === "folder"
                            ? {
                                "data-drop-kind": "sidebar-folder",
                                "data-drop-path": favorite.path,
                                "data-drop-label": favorite.name,
                              }
                            : {})}
                          onClick={() => void openFavorite(favorite)}
                          onAuxClick={(event) => {
                            if (event.button === 1 && favorite.kind === "folder") {
                              event.preventDefault();
                              createTab(localLocation(favorite.path), { activate: true });
                            }
                          }}
                          title={favorite.path}
                          className={`${ITEM_BASE} ${
                            favorite.kind === "folder" &&
                            activeLocalPath &&
                            samePath(activeLocalPath, favorite.path, platform)
                              ? ITEM_ACTIVE
                              : ITEM_IDLE
                          }`}
                        >
                          <SidebarNativeIcon
                            path={favorite.path}
                            fallback={favoriteIcon(favorite.kind)}
                          />
                          <span className="truncate-1">{favorite.name}</span>
                        </button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="min-w-[210px]">
                      <ContextMenuItem onSelect={() => void openFavorite(favorite)}>
                        {t("browser.menu.open")}
                      </ContextMenuItem>
                      {favorite.kind === "folder" ? (
                        <>
                          <ContextMenuItem
                            onSelect={() =>
                              createTab(localLocation(favorite.path), { activate: true })
                            }
                          >
                            {t("browser.menu.openInNewTab")}
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() =>
                              void openLocationInNewWindow(localLocation(favorite.path))
                            }
                          >
                            {t("browser.menu.openInNewWindow")}
                          </ContextMenuItem>
                        </>
                      ) : null}
                      <ContextMenuItem onSelect={() => void revealInFolder(favorite.path)}>
                        {t("browser.menu.reveal")}
                      </ContextMenuItem>
                      <ContextMenuItem
                        data-testid={`favorite-copy-path-${favorite.name}`}
                        onSelect={() => void copyPathText(favorite.path)}
                      >
                        {t("browser.menu.copyPath")}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() => {
                          void toggleFavorite({
                            path: favorite.path,
                            name: favorite.name,
                            kind: favorite.kind,
                          });
                        }}
                      >
                        {t("sidebar.unpin")}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                ))}
              </div>
            )}
          </SidebarSection>
        ) : null}

        <SidebarSection
          id="quick"
          title={t("sidebar.quickAccess")}
          collapsed={Boolean(collapsed.quick)}
          order={orderOf("quick")}
          onToggle={toggleSection}
        >
          {sidebar?.showHome !== false ? (
            <button
              type="button"
              data-sidebar-item="true"
              onClick={() => activeTabId && void navigate(activeTabId, homeLocation())}
              aria-current={activeProvider === "home" ? "page" : undefined}
              className={`${ITEM_BASE} ${activeProvider === "home" ? ITEM_ACTIVE : ITEM_IDLE}`}
            >
              <HomeIcon size={15} className="shrink-0" />
              <span className="truncate-1">{t("sidebar.home")}</span>
            </button>
          ) : null}
          {sidebar?.showRecents !== false ? (
            <button
              type="button"
              data-sidebar-item="true"
              onClick={() => activeTabId && void navigate(activeTabId, recentsLocation())}
              aria-current={activeProvider === "recents" ? "page" : undefined}
              className={`${ITEM_BASE} ${activeProvider === "recents" ? ITEM_ACTIVE : ITEM_IDLE}`}
            >
              <ClockIcon size={15} className="shrink-0" />
              <span className="flex-1 truncate-1">{t("sidebar.recents")}</span>
              {recentFileCount > 0 ? (
                <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {recentFileCount}
                </span>
              ) : null}
            </button>
          ) : null}
          {sidebar?.showGallery !== false ? (
            <button
              type="button"
              data-sidebar-item="true"
              data-testid="sidebar-gallery"
              onClick={openGallery}
              aria-current={activeProvider === "gallery" ? "page" : undefined}
              className={`${ITEM_BASE} ${activeProvider === "gallery" ? ITEM_ACTIVE : ITEM_IDLE}`}
            >
              <ImageIcon size={15} className="shrink-0" />
              <span className="flex-1 truncate-1">{t("sidebar.gallery")}</span>
            </button>
          ) : null}
        </SidebarSection>

        {sidebar?.showLocations !== false ? (
          <SidebarSection
            id="locations"
            title={t("sidebar.locations")}
            collapsed={Boolean(collapsed.locations)}
            order={orderOf("locations")}
            onToggle={toggleSection}
          >
            <div className="flex flex-col gap-0.5">
              {standardFolderLink("desktop", "sidebar.desktop", <MonitorIcon size={15} />)}
              {standardFolderLink("documents", "sidebar.documents", <FolderIcon size={15} />)}
              {standardFolderLink("downloads", "sidebar.downloads", <FolderIcon size={15} />)}
              {standardFolderLink("pictures", "sidebar.pictures", <ImageIcon size={15} />)}
              {standardFolderLink("music", "sidebar.music", <PlayIcon size={14} />)}
              {standardFolderLink("videos", "sidebar.videos", <PlayIcon size={14} />)}
            </div>
            <div className="mt-1 border-t border-[var(--border-subtle)] pt-1">
              <div className="px-2 pb-0.5 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                {platform === "windows" ? t("sidebar.thisPc") : t("sidebar.computer")}
              </div>
              <button
                type="button"
                data-sidebar-item="true"
                data-testid="sidebar-computer"
                aria-current={activeProvider === "computer" ? "page" : undefined}
                onClick={() => {
                  const location = computerLocation();
                  if (activeTabId) void navigate(activeTabId, location, { recordRecent: false });
                  else createTab(location, { activate: true });
                }}
                className={`${ITEM_BASE} ${
                  activeProvider === "computer" ? ITEM_ACTIVE : ITEM_IDLE
                }`}
              >
                <MonitorIcon size={15} className="shrink-0" />
                <span className="flex-1 truncate-1">
                  {platform === "windows" ? t("computer.thisPc") : t("computer.computer")}
                </span>
              </button>
              {treeMode ? (
                <FolderTree activePath={activeLocalPath} showHidden={showHidden} />
              ) : sidebar?.showDrives !== false ? (
                drives.length > 0 ? (
                  drives.map((drive) => {
                    const key = sidebarDriveKey(drive);
                    const mounted = drive.mountState !== "unmounted" && Boolean(drive.mountPoint);
                    const active =
                      mounted &&
                      activeLocalPath !== null &&
                      samePath(activeLocalPath, drive.mountPoint, platform);
                    const percent = driveUsedPercent(drive);
                    const capacityLabel = t("drive.capacityAria", {
                      name: drive.label,
                      used: formatBytes(
                        drive.totalBytes ? drive.totalBytes - (drive.freeBytes ?? 0) : 0,
                      ),
                      total: formatBytes(drive.totalBytes ?? 0),
                      free: formatBytes(drive.freeBytes ?? 0),
                    });
                    return (
                      <ContextMenu key={drive.id}>
                        <ContextMenuTrigger asChild>
                          <button
                            type="button"
                            data-sidebar-item="true"
                            data-testid={`sidebar-drive-${key}`}
                            {...(mounted
                              ? {
                                  "data-drop-kind": "sidebar-folder",
                                  "data-drop-path": drive.mountPoint,
                                  "data-drop-label": drive.label,
                                }
                              : {})}
                            aria-current={active ? "page" : undefined}
                            title={drive.detail ? `${drive.label} — ${drive.detail}` : drive.label}
                            onClick={() => {
                              if (mounted) navigateTo(drive.mountPoint);
                              else openDriveProperties(drive.id);
                            }}
                            onAuxClick={(event) => {
                              if (event.button === 1 && mounted) {
                                event.preventDefault();
                                createTab(localLocation(drive.mountPoint), { activate: true });
                              }
                            }}
                            className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                          >
                            <SidebarNativeIcon
                              path={drive.mountPoint || drive.id}
                              fallback={<DriveGlyph drive={drive} size={15} className="shrink-0" />}
                            />
                            <span className="min-w-0 flex-1 truncate-1">{drive.label}</span>
                            {drive.totalBytes && drive.totalBytes > 0 ? (
                              <span
                                role="progressbar"
                                aria-label={capacityLabel}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={percent}
                                title={capacityLabel}
                                className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                              >
                                <span
                                  className="block h-full rounded-full bg-[var(--accent)]"
                                  style={{ width: `${percent}%` }}
                                />
                              </span>
                            ) : !mounted ? (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]" />
                            ) : null}
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="min-w-[220px]">
                          <ContextMenuItem
                            disabled={!mounted}
                            onSelect={() => navigateTo(drive.mountPoint)}
                          >
                            {t("browser.menu.open")}
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={!mounted}
                            onSelect={() => {
                              createTab(localLocation(drive.mountPoint), { activate: true });
                            }}
                          >
                            {t("browser.menu.openInNewTab")}
                          </ContextMenuItem>
                          <DeveloperMenus
                            variant="context"
                            path={drive.mountPoint}
                            paths={mounted ? [drive.mountPoint] : []}
                            terminalTriggerTestId={`sidebar-drive-terminal-${key}`}
                            editorTriggerTestId={`sidebar-drive-editor-${key}`}
                            terminalItemPrefix={`sidebar-drive-terminal-option-${key}`}
                            editorItemPrefix={`sidebar-drive-editor-option-${key}`}
                            terminalDisabled={!mounted}
                            editorDisabled={!mounted}
                          />
                          <ContextMenuItem onSelect={() => openDriveProperties(drive.id)}>
                            {t("browser.menu.properties")}
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                          {drive.canMount ? (
                            <ContextMenuItem
                              data-testid={`sidebar-drive-mount-${key}`}
                              onSelect={() => {
                                void useNetworkStore.getState().driveAction(drive, "mount");
                              }}
                            >
                              {t("driveProps.mount")}
                            </ContextMenuItem>
                          ) : null}
                          {drive.ejectable ? (
                            <ContextMenuItem
                              data-testid={`sidebar-drive-eject-${key}`}
                              onSelect={() => {
                                void useNetworkStore.getState().driveAction(drive, "eject");
                              }}
                            >
                              {t("driveProps.eject")}
                            </ContextMenuItem>
                          ) : null}
                          {drive.canUnmount ? (
                            <ContextMenuItem
                              data-testid={`sidebar-drive-unmount-${key}`}
                              onSelect={() => {
                                void useNetworkStore.getState().driveAction(drive, "unmount");
                              }}
                            >
                              {drive.network ? t("driveProps.disconnect") : t("driveProps.unmount")}
                            </ContextMenuItem>
                          ) : null}
                          <ContextMenuItem
                            onSelect={() => void useNetworkStore.getState().refreshDrives()}
                          >
                            {t("driveProps.refresh")}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    );
                  })
                ) : (
                  roots.map((root) => {
                    const active =
                      activeLocalPath !== null && samePath(activeLocalPath, root.path, platform);
                    return (
                      <button
                        key={root.path}
                        type="button"
                        data-sidebar-item="true"
                        data-drop-kind="sidebar-folder"
                        data-drop-path={root.path}
                        data-drop-label={root.label}
                        onClick={() => navigateTo(root.path)}
                        title={root.detail ?? root.path}
                        className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                      >
                        <HardDriveIcon size={15} className="shrink-0" />
                        <span className="flex-1 truncate-1">{root.label}</span>
                      </button>
                    );
                  })
                )
              ) : null}
              {sidebar?.showNetwork !== false ? (
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      data-sidebar-item="true"
                      data-testid="sidebar-network"
                      aria-current={activeProvider === "network" ? "page" : undefined}
                      onClick={() => {
                        const location = networkLocation();
                        if (activeTabId)
                          void navigate(activeTabId, location, { recordRecent: false });
                        else createTab(location, { activate: true });
                      }}
                      className={`${ITEM_BASE} ${
                        activeProvider === "network" ? ITEM_ACTIVE : ITEM_IDLE
                      }`}
                    >
                      <NetworkIcon size={15} className="shrink-0" />
                      <span className="flex-1 truncate-1">{t("sidebar.network")}</span>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent className="min-w-[220px]">
                    <ContextMenuItem
                      onSelect={() => {
                        const location = networkLocation();
                        if (activeTabId)
                          void navigate(activeTabId, location, { recordRecent: false });
                        else createTab(location, { activate: true });
                      }}
                    >
                      {t("network.openHub")}
                    </ContextMenuItem>
                    {capabilities?.supportsConnectToServer ? (
                      <ContextMenuItem onSelect={() => openNetworkDialog("connect")}>
                        {t("network.connectToServer")}
                      </ContextMenuItem>
                    ) : null}
                    {capabilities?.supportsMapNetworkDrive ? (
                      <ContextMenuItem onSelect={() => openNetworkDialog("map")}>
                        {t("network.mapDrive")}
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuItem
                      onSelect={() => void useNetworkStore.getState().discoverNetwork(true)}
                    >
                      {t("driveProps.refresh")}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ) : null}
              {sidebar?.showCloud !== false ? (
                // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
                <div
                  role="group"
                  data-testid="sidebar-cloud-section"
                  aria-label={t("sidebar.cloud")}
                >
                  <div className="px-2 pb-0.5 pt-1 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                    {t("sidebar.cloud")}
                  </div>
                  {cloudRoots.filter((root) => !root.hidden).length === 0 ? (
                    <button
                      type="button"
                      data-sidebar-item="true"
                      data-testid="sidebar-cloud-empty"
                      onClick={() => useUiStore.getState().openSettings("cloud")}
                      className={`${ITEM_BASE} ${ITEM_IDLE} text-[length:var(--text-xs)]`}
                    >
                      <CloudIcon size={15} className="shrink-0" />
                      <span className="flex-1 truncate-1">{t("sidebar.noCloudRoots")}</span>
                    </button>
                  ) : (
                    cloudRoots
                      .filter((root) => !root.hidden)
                      .map((root) => {
                        const active =
                          root.exists &&
                          activeLocalPath !== null &&
                          samePath(activeLocalPath, root.path, platform);
                        return (
                          <ContextMenu key={root.id}>
                            <ContextMenuTrigger asChild>
                              <button
                                type="button"
                                data-sidebar-item="true"
                                data-testid={`sidebar-cloud-${root.provider}`}
                                {...(root.exists
                                  ? {
                                      "data-drop-kind": "sidebar-folder",
                                      "data-drop-path": root.path,
                                      "data-drop-label": root.label,
                                    }
                                  : {})}
                                aria-current={active ? "page" : undefined}
                                title={
                                  root.exists
                                    ? root.detail
                                      ? `${root.label} — ${root.detail}`
                                      : root.path
                                    : `${root.label} — ${t("cloud.missingFolder")}`
                                }
                                onClick={() => {
                                  if (root.exists) navigateTo(root.path);
                                  else useUiStore.getState().openSettings("cloud");
                                }}
                                onAuxClick={(event) => {
                                  if (event.button === 1 && root.exists) {
                                    event.preventDefault();
                                    createTab(localLocation(root.path), { activate: true });
                                  }
                                }}
                                className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                              >
                                <CloudProviderIcon
                                  provider={root.provider}
                                  icon={root.icon}
                                  size={14}
                                />
                                <span className="flex-1 truncate-1">{root.label}</span>
                                {!root.exists ? (
                                  <span
                                    data-testid="sidebar-cloud-missing"
                                    className="text-[length:10px] text-[var(--warning)]"
                                  >
                                    {t("cloud.missingShort")}
                                  </span>
                                ) : null}
                              </button>
                            </ContextMenuTrigger>
                            <ContextMenuContent className="min-w-[210px]">
                              <ContextMenuItem
                                disabled={!root.exists}
                                onSelect={() => navigateTo(root.path)}
                              >
                                {t("browser.menu.open")}
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={!root.exists}
                                onSelect={() =>
                                  createTab(localLocation(root.path), { activate: true })
                                }
                              >
                                {t("browser.menu.openInNewTab")}
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={() => void hideCloudRoot(root.id, true)}>
                                {t("cloud.hide")}
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                              <ContextMenuItem
                                onSelect={() => useUiStore.getState().openSettings("cloud")}
                              >
                                {t("cloud.settings")}
                              </ContextMenuItem>
                            </ContextMenuContent>
                          </ContextMenu>
                        );
                      })
                  )}
                </div>
              ) : null}
              {capabilities?.supportsWsl && sidebar?.showWsl !== false ? (
                // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
                <div role="group" data-testid="sidebar-wsl-section" aria-label={t("sidebar.wsl")}>
                  <div className="flex items-center justify-between px-2 pb-0.5 pt-1 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                    <span>{t("sidebar.wsl")}</span>
                    <button
                      type="button"
                      data-testid="sidebar-wsl-refresh"
                      title={t("sidebar.wslRefresh")}
                      aria-label={t("sidebar.wslRefresh")}
                      onClick={(event) => {
                        event.stopPropagation();
                        void refreshWsl();
                      }}
                      className="cursor-pointer rounded px-1 text-[10px] font-medium normal-case tracking-normal text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
                    >
                      {wslLoading ? <Spinner size={11} /> : t("sidebar.wslRefreshShort")}
                    </button>
                  </div>
                  {wslLoading && !wsl ? (
                    <div className={`${ITEM_BASE} ${ITEM_IDLE}`} data-testid="sidebar-wsl-loading">
                      <Spinner size={13} />
                      <span className="flex-1 truncate-1">{t("sidebar.wslLoading")}</span>
                    </div>
                  ) : null}
                  {!wslLoading && wsl && !wsl.available ? (
                    <div
                      data-testid="sidebar-wsl-unavailable"
                      title={wsl.message ?? undefined}
                      className={`${ITEM_BASE} cursor-default opacity-60`}
                    >
                      <HardDriveIcon size={15} className="shrink-0" />
                      <span className="flex-1 truncate-1">{t("sidebar.wslUnavailable")}</span>
                    </div>
                  ) : null}
                  {wsl?.available && wsl.distros.length === 0 ? (
                    <div
                      data-testid="sidebar-wsl-empty"
                      title={wsl.message ?? undefined}
                      className={`${ITEM_BASE} cursor-default opacity-60`}
                    >
                      <HardDriveIcon size={15} className="shrink-0" />
                      <span className="flex-1 truncate-1">{t("sidebar.wslEmpty")}</span>
                    </div>
                  ) : null}
                  {wsl?.distros.map((distro) => {
                    const active = activeLocalPath
                      ?.toLowerCase()
                      .startsWith(distro.windowsPath.toLowerCase());
                    return (
                      <ContextMenu key={distro.name}>
                        <ContextMenuTrigger asChild>
                          <button
                            type="button"
                            data-sidebar-item="true"
                            data-drop-kind="sidebar-folder"
                            data-drop-path={distro.windowsPath}
                            data-drop-label={distro.name}
                            data-testid={`sidebar-wsl-${distro.name}`}
                            title={`${distro.name} · ${distro.state}${
                              distro.version ? ` · WSL ${distro.version}` : ""
                            } · ${distro.windowsPath}`}
                            aria-current={active ? "page" : undefined}
                            onClick={() => navigateTo(distro.windowsPath)}
                            onAuxClick={(event) => {
                              if (event.button === 1) {
                                event.preventDefault();
                                createTab(localLocation(distro.windowsPath), { activate: true });
                              }
                            }}
                            className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                          >
                            <HardDriveIcon size={15} className="shrink-0" />
                            <span className="flex-1 truncate-1">{distro.name}</span>
                            {distro.isDefault ? (
                              <span className="text-[length:10px] text-[var(--text-tertiary)]">
                                {t("sidebar.wslDefault")}
                              </span>
                            ) : null}
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="min-w-[210px]">
                          <ContextMenuItem onSelect={() => navigateTo(distro.windowsPath)}>
                            {t("sidebar.wslOpen")}
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() =>
                              createTab(localLocation(distro.windowsPath), { activate: true })
                            }
                          >
                            {t("sidebar.wslOpenNewTab")}
                          </ContextMenuItem>
                          <DeveloperMenus
                            variant="context"
                            path={distro.windowsPath}
                            paths={[distro.windowsPath]}
                            terminalTriggerTestId={`sidebar-wsl-terminal-${distro.name}`}
                            editorTriggerTestId={`sidebar-wsl-editor-${distro.name}`}
                            terminalItemPrefix={`sidebar-wsl-terminal-option-${distro.name}`}
                            editorItemPrefix={`sidebar-wsl-editor-option-${distro.name}`}
                          />
                          <ContextMenuSeparator />
                          <ContextMenuItem onSelect={() => void refreshWsl()}>
                            {t("sidebar.wslRefresh")}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    );
                  })}
                </div>
              ) : null}
              {capabilities?.supportsDesktopLauncher ? (
                <button
                  type="button"
                  data-sidebar-item="true"
                  data-drop-kind="sidebar-folder"
                  data-drop-path={
                    platform === "macos" ? "/Applications" : "/usr/share/applications"
                  }
                  data-drop-label={t("sidebar.applications")}
                  disabled={
                    !isPathInside(
                      platform === "macos" ? "/Applications" : "/usr/share/applications",
                      "/",
                      platform,
                    )
                  }
                  onClick={() =>
                    navigateTo(platform === "macos" ? "/Applications" : "/usr/share/applications")
                  }
                  className={`${ITEM_BASE} ${ITEM_IDLE}`}
                >
                  <FolderIcon size={15} className="shrink-0" />
                  <span className="flex-1 truncate-1">{t("sidebar.applications")}</span>
                </button>
              ) : null}
            </div>
          </SidebarSection>
        ) : null}

        {sidebar?.showTags !== false ? (
          <SidebarSection
            id="tags"
            title={t("sidebar.tags")}
            collapsed={Boolean(collapsed.tags)}
            order={orderOf("tags")}
            onToggle={toggleSection}
            dropProps={{ "data-drop-kind": "tag", "data-drop-label": t("sidebar.tags") }}
          >
            {tags.length === 0 ? (
              <p className="px-2 py-1 text-[length:var(--text-xs)] leading-4 text-[var(--text-tertiary)]">
                {t("tags.noTags")}
              </p>
            ) : (
              // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
              <div role="list" aria-label={t("sidebar.tags")} className="flex flex-col gap-0.5">
                {tags.map((tag) => {
                  const active = activeProvider === "tag" && activeTab?.location.path === tag.id;
                  return (
                    <ContextMenu key={tag.id}>
                      <ContextMenuTrigger asChild>
                        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
                        <div role="listitem" className="flex items-center">
                          <button
                            type="button"
                            data-sidebar-item="true"
                            data-testid={`sidebar-tag-${tag.id}`}
                            data-drop-kind="tag"
                            data-drop-path={tag.id}
                            data-drop-label={tag.name}
                            aria-current={active ? "page" : undefined}
                            onClick={() => navigateToTag(tag.id, tag.name)}
                            title={tag.name}
                            className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                          >
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: tag.color }}
                              aria-hidden="true"
                            />
                            <span className="flex-1 truncate-1">{tag.name}</span>
                            <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                              {tag.count}
                            </span>
                          </button>
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="min-w-[200px]">
                        <ContextMenuItem onSelect={() => navigateToTag(tag.id, tag.name)}>
                          {t("browser.menu.open")}
                        </ContextMenuItem>
                        <ContextMenuItem
                          data-testid={`sidebar-tag-manage-${tag.id}`}
                          onSelect={() => openTagEditor([])}
                        >
                          {t("tags.editTitle")}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          danger
                          data-testid={`sidebar-tag-delete-${tag.id}`}
                          onSelect={() => void deleteTag(tag.id)}
                        >
                          {t("tags.deleteTag")}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
                {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
                <div role="listitem" className="flex items-center">
                  <button
                    type="button"
                    data-sidebar-item="true"
                    data-testid="sidebar-tags-all"
                    onClick={() => navigateToTag("*", t("tags.allTags"))}
                    className={`${ITEM_BASE} ${
                      activeProvider === "tag" && activeTab?.location.path === "*"
                        ? ITEM_ACTIVE
                        : ITEM_IDLE
                    }`}
                  >
                    <TagIcon size={15} className="shrink-0" />
                    <span className="flex-1 truncate-1">{t("tags.allTags")}</span>
                  </button>
                </div>
              </div>
            )}
            <button
              type="button"
              data-sidebar-item="true"
              data-testid="sidebar-tags-manage"
              onClick={() => openTagEditor([])}
              className={`${ITEM_BASE} ${ITEM_IDLE} mt-0.5`}
            >
              <TagIcon size={15} className="shrink-0" />
              <span className="flex-1 truncate-1">{t("tags.manage")}</span>
            </button>
          </SidebarSection>
        ) : null}

        {sidebar?.showSmartFolders !== false ? (
          <SidebarSection
            id="smartFolders"
            title={t("sidebar.smartFolders")}
            collapsed={Boolean(collapsed.smartFolders)}
            order={orderOf("smartFolders")}
            onToggle={toggleSection}
            dropProps={{
              "data-drop-kind": "smart-folder",
              "data-drop-label": t("sidebar.smartFolders"),
            }}
          >
            {smartFolders.filter((folder) => folder.pinned).length === 0 ? (
              <p className="px-2 py-1 text-[length:var(--text-xs)] leading-4 text-[var(--text-tertiary)]">
                {t("search.smart.pin")}
              </p>
            ) : (
              // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
              <div
                role="list"
                aria-label={t("sidebar.smartFolders")}
                className="flex flex-col gap-0.5"
              >
                {smartFolders
                  .filter((folder) => folder.pinned)
                  .map((folder, index) => {
                    const active =
                      activeProvider === "smart-folder" && activeTab?.location.path === folder.id;
                    return (
                      <ContextMenu key={folder.id}>
                        <ContextMenuTrigger asChild>
                          {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
                          <div
                            role="listitem"
                            draggable
                            data-testid={`smart-folder-row-${folder.id}`}
                            onDragStart={(event) => {
                              setDraggingSmartId(folder.id);
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("text/plain", folder.id);
                            }}
                            onDragOver={(event) => {
                              event.preventDefault();
                              event.dataTransfer.dropEffect = "move";
                            }}
                            onDrop={(event) => handleSmartDrop(event, index)}
                            onDragEnd={() => setDraggingSmartId(null)}
                            className="flex items-center"
                          >
                            <button
                              type="button"
                              data-sidebar-item="true"
                              data-testid={`sidebar-smart-folder-${folder.id}`}
                              data-drop-kind="smart-folder"
                              data-drop-path={folder.id}
                              data-drop-label={folder.name}
                              aria-current={active ? "page" : undefined}
                              title={folder.name}
                              onClick={() => openSmartFolder(folder)}
                              onAuxClick={(event) => {
                                if (event.button === 1) {
                                  event.preventDefault();
                                  openSmartFolder(folder, true);
                                }
                              }}
                              className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                            >
                              <span
                                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                                style={
                                  folder.color
                                    ? { backgroundColor: `${folder.color}25`, color: folder.color }
                                    : { color: "var(--accent)" }
                                }
                              >
                                <SearchIcon size={12} />
                              </span>
                              <span className="flex-1 truncate-1">{folder.name}</span>
                            </button>
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="min-w-[210px]">
                          <ContextMenuItem onSelect={() => openSmartFolder(folder)}>
                            {t("search.smart.open")}
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={() => openSmartFolder(folder, true)}>
                            {t("search.smart.openNewTab")}
                          </ContextMenuItem>
                          <ContextMenuItem
                            data-testid={`smart-folder-edit-${folder.id}`}
                            onSelect={() => openSmartFolderEditor({ id: folder.id })}
                          >
                            {t("search.smart.rename")}
                          </ContextMenuItem>
                          <ContextMenuItem
                            data-testid={`smart-folder-duplicate-${folder.id}`}
                            onSelect={() => void duplicateSmartFolder(folder.id)}
                          >
                            {t("search.smart.duplicate")}
                          </ContextMenuItem>
                          <ContextMenuItem
                            data-testid={`smart-folder-pin-${folder.id}`}
                            onSelect={() =>
                              void saveSmartFolder({
                                id: folder.id,
                                name: folder.name,
                                icon: folder.icon,
                                color: folder.color,
                                query: folder.query,
                                scopes: folder.scopes,
                                matchMode: folder.matchMode,
                                viewMode: folder.viewMode,
                                sortKey: folder.sortKey,
                                sortDir: folder.sortDir,
                                groupBy: folder.groupBy,
                                pinned: !folder.pinned,
                              })
                            }
                          >
                            {t("search.smart.pinToggle")}
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                          <ContextMenuItem
                            danger
                            data-testid={`smart-folder-delete-${folder.id}`}
                            onSelect={() => void deleteSmartFolder(folder.id)}
                          >
                            {t("search.smart.delete")}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    );
                  })}
              </div>
            )}
            <button
              type="button"
              data-sidebar-item="true"
              data-testid="sidebar-smart-new"
              onClick={() => openSmartFolderEditor({})}
              className={`${ITEM_BASE} ${ITEM_IDLE} mt-0.5`}
            >
              <SearchIcon size={15} className="shrink-0" />
              <span className="flex-1 truncate-1">{t("search.smart.new")}</span>
            </button>
          </SidebarSection>
        ) : null}

        {sidebar?.showTrash !== false ? (
          <SidebarSection
            id="trash"
            title={t("sidebar.trash")}
            collapsed={Boolean(collapsed.trash)}
            order={orderOf("trash")}
            onToggle={toggleSection}
            dropProps={{ "data-drop-kind": "trash", "data-drop-label": t("sidebar.trash") }}
          >
            <button
              type="button"
              data-sidebar-item="true"
              data-testid="sidebar-trash"
              data-drop-kind="trash"
              data-drop-label={t("sidebar.trash")}
              aria-current={activeTab?.location.provider === "trash" ? "page" : undefined}
              onClick={() => {
                if (activeTabId)
                  void navigate(activeTabId, trashLocation(), { recordRecent: false });
                else createTab(trashLocation(), { activate: true });
              }}
              className={`${ITEM_BASE} ${
                activeTab?.location.provider === "trash" ? ITEM_ACTIVE : ITEM_IDLE
              }`}
            >
              <TrashIcon size={15} className="shrink-0" />
              <span className="flex-1 truncate-1">{t("sidebar.trash")}</span>
            </button>
          </SidebarSection>
        ) : null}

        <SidebarSection
          id="bookmarks"
          title={t("sidebar.bookmarks")}
          collapsed={Boolean(collapsed.bookmarks)}
          order={orderOf("bookmarks")}
          onToggle={toggleSection}
        >
          {(settings?.extras?.bookmarks ?? []).length === 0 ? (
            <p className="px-2 py-1 text-[length:var(--text-xs)] leading-4 text-[var(--text-tertiary)]">
              {t("phase14.bookmarks.empty")}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {(settings?.extras?.bookmarks ?? []).map((bookmark) => {
                const active =
                  activeTab?.location.provider === bookmark.location.provider &&
                  activeTab.location.path === bookmark.location.path;
                return (
                  <ContextMenu key={bookmark.id}>
                    <ContextMenuTrigger asChild>
                      <button
                        type="button"
                        data-sidebar-item="true"
                        data-testid={`sidebar-bookmark-${bookmark.id}`}
                        aria-current={active ? "page" : undefined}
                        title={`${bookmark.name} — ${bookmark.location.path || bookmark.location.display}`}
                        onClick={() => {
                          if (activeTabId) {
                            void navigate(activeTabId, bookmark.location, { recordRecent: false });
                          } else {
                            createTab(bookmark.location, { activate: true });
                          }
                        }}
                        className={`${ITEM_BASE} ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
                      >
                        <StarIcon size={14} className="shrink-0" />
                        <span className="flex-1 truncate-1">{bookmark.name}</span>
                      </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="min-w-[200px]">
                      <ContextMenuItem
                        onSelect={() => createTab(bookmark.location, { activate: true })}
                      >
                        {t("browser.menu.openInNewTab")}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() =>
                          void mutateSettings((current) => ({
                            ...current,
                            extras: {
                              ...current.extras,
                              bookmarks: current.extras.bookmarks.filter(
                                (item) => item.id !== bookmark.id,
                              ),
                            },
                          }))
                        }
                      >
                        {t("phase14.bookmarks.remove")}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </div>
          )}
          <button
            type="button"
            data-sidebar-item="true"
            data-testid="sidebar-bookmark-add"
            disabled={!activeTab}
            onClick={() => {
              if (!activeTab) return;
              const location = activeTab.location;
              const name = activeTab.title || location.display || location.path;
              const id = `bm-${Date.now()}`;
              void mutateSettings((current) => ({
                ...current,
                extras: {
                  ...current.extras,
                  bookmarks: [...current.extras.bookmarks, { id, name, location: { ...location } }],
                },
              }));
            }}
            className={`${ITEM_BASE} ${ITEM_IDLE} text-[length:var(--text-xs)] disabled:opacity-50`}
          >
            <PlusIcon size={14} className="shrink-0" />
            <span className="flex-1 truncate-1">{t("phase14.bookmarks.addCurrent")}</span>
          </button>
        </SidebarSection>
      </div>
    </nav>
  );
}

/** Collapsed 48px rail shown when the sidebar is hidden. */
export function SidebarRail() {
  const mutate = useSettingsStore((state) => state.mutate);
  const expand = () =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, sidebarCollapsed: false },
    }));
  return (
    <nav
      id="sidebar"
      data-testid="sidebar-rail"
      data-focus-region="sidebar"
      tabIndex={-1}
      aria-label={t("sidebar.label")}
      className="flex h-full w-12 shrink-0 flex-col items-center gap-2 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] py-2 focus:outline-none"
    >
      <IconButton
        label={t("sidebar.expand")}
        tooltip={`${t("sidebar.expand")} (Ctrl+B)`}
        data-testid="sidebar-expand"
        onClick={expand}
      >
        <ChevronRightIcon />
      </IconButton>
      <span className="mt-1 text-[var(--text-tertiary)]" aria-hidden="true">
        <StarIcon size={15} />
      </span>
      <span className="text-[var(--text-tertiary)]" aria-hidden="true">
        <HomeIcon size={15} />
      </span>
    </nav>
  );
}

/** In-sidebar toggle that collapses the navigation pane into its slim rail. */
export function SidebarCollapseButton() {
  const mutate = useSettingsStore((state) => state.mutate);
  return (
    <IconButton
      label={t("sidebar.collapse")}
      tooltip={`${t("sidebar.collapse")} (Ctrl+B)`}
      size="sm"
      data-testid="sidebar-collapse"
      onClick={() =>
        void mutate((current) => ({
          ...current,
          shell: { ...current.shell, sidebarCollapsed: true },
        }))
      }
    >
      <ChevronLeftIcon size={14} />
    </IconButton>
  );
}
