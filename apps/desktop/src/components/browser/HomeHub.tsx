import { useEffect, useMemo, useState } from "react";
import { CloudProviderIcon } from "@/components/browser/CloudActions";
import { DriveCapacityBar, DriveGlyph } from "@/components/browser/driveShared";
import {
  ClockIcon,
  CloudIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  HardDriveIcon,
  HeartIcon,
  HomeIcon,
  ImageIcon,
  MonitorIcon,
  PlayIcon,
  SearchIcon,
  StarIcon,
  TagIcon,
  XIcon,
} from "@/components/icons";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  EmptyState,
  IconButton,
  ScrollArea,
} from "@/components/ui";
import { formatBytes, formatNumber, formatRelativeTime, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { RecentItem, RootInfo, StandardLocation } from "@/lib/ipc/types";

const STANDARD_LOCATION_LABEL_KEYS: Record<string, MessageKey> = {
  home: "sidebar.home",
  desktop: "sidebar.desktop",
  documents: "sidebar.documents",
  downloads: "sidebar.downloads",
  pictures: "sidebar.pictures",
  music: "sidebar.music",
  videos: "sidebar.videos",
};

function standardLocationLabel(folder: StandardLocation): string {
  const key = STANDARD_LOCATION_LABEL_KEYS[folder.id];
  return key ? t(key) : folder.label;
}

import { openSponsorPage } from "@/lib/sponsor";
import { computerLocation, localLocation, tagLocation, useBrowserStore } from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { usePreviewStore } from "@/stores/preview";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";
import { recentItemToEntry } from "./RecentsView";

const STANDARD_ICON: Record<string, typeof FolderIcon> = {
  desktop: MonitorIcon,
  documents: FolderIcon,
  downloads: FolderIcon,
  pictures: ImageIcon,
  music: PlayIcon,
  videos: PlayIcon,
};

function StorageBar({ root }: { root: RootInfo }) {
  const total = root.totalBytes ?? 0;
  const free = root.freeBytes ?? 0;
  const used = Math.max(0, total - free);
  const percent = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  return (
    <div data-testid={`home-root-${root.label}`} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-[length:var(--text-xs)]">
        <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--text-primary)]">
          <HardDriveIcon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
          <span className="truncate-1">{root.label}</span>
        </span>
        <span className="shrink-0 text-[var(--text-tertiary)]">
          {total > 0
            ? t("browser.home.freeOf", { free: formatBytes(free), total: formatBytes(total) })
            : (root.detail ?? root.path)}
        </span>
      </div>
      {total > 0 ? (
        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
          <div
            className="h-full rounded-full bg-[var(--accent)]"
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Home hub v2 (Phase 8, item 8.09): Quick Access/favorites, Locations,
 * Recent files & folders, Tags quick access, storage summary and index status. */
export function HomeHub() {
  const standardLocations = useBrowserStore((state) => state.standardLocations);
  const roots = useBrowserStore((state) => state.roots);
  const favorites = useBrowserStore((state) => state.favorites);
  const recents = useBrowserStore((state) => state.recents);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const platform = useBrowserStore((state) => state.platform);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);
  const openLocationInNewWindow = useBrowserStore((state) => state.openLocationInNewWindow);
  const refreshRecents = useBrowserStore((state) => state.refreshRecents);
  const revealInFolder = useBrowserStore((state) => state.revealInFolder);
  const removeRecent = useBrowserStore((state) => state.removeRecent);
  const clearRecents = useBrowserStore((state) => state.clearRecents);
  const toggleFavorite = useBrowserStore((state) => state.toggleFavorite);
  const openQuickLookVirtual = usePreviewStore((state) => state.openQuickLookVirtual);
  const tags = useTagsStore((state) => state.tags);
  const indexStatus = useSearchStore((state) => state.indexStatus);
  const indexProgress = useSearchStore((state) => state.indexProgress);
  const recentSearches = useSearchStore((state) => state.recentSearches);
  const tracking = useSettingsStore((state) => state.settings?.recents.trackRecentFiles !== false);
  const openSettings = useUiStore((state) => state.openSettings);
  const openDriveProperties = useUiStore((state) => state.openDriveProperties);
  const drives = useNetworkStore((state) => state.drives);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    void useNetworkStore.getState().initialize();
  }, []);

  const visibleCloudRoots = cloudRoots.filter((root) => !root.hidden);
  const openComputer = () => {
    if (!activeTabId) return;
    void navigate(activeTabId, computerLocation(), { recordRecent: false });
  };

  const openFolder = (path: string) => {
    if (activeTabId) void navigate(activeTabId, localLocation(path), { recordRecent: true });
  };
  const openFile = async (path: string) => {
    try {
      await api.openItem(path);
      await refreshRecents();
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
    }
  };
  const openFavorite = async (path: string, kind: "folder" | "file") => {
    if (kind === "folder") openFolder(path);
    else await openFile(path);
  };
  const pinToStart = async (path: string) => {
    try {
      await api.openWindowsShellVerb(path, "pinToStart");
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("errors.UNKNOWN"));
    }
  };
  const openItemInNewTab = async (path: string, kind: "folder" | "file") => {
    if (kind === "folder") {
      createTab(localLocation(path), { activate: true });
    } else {
      await revealInFolder(path, true);
    }
  };
  const openItemInNewWindow = async (path: string, kind: "folder" | "file") => {
    if (kind === "folder") {
      await openLocationInNewWindow(localLocation(path));
      return;
    }
    try {
      const parent = await api.localParentLocation(localLocation(path));
      if (parent) await api.createKestrelWindow(parent);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  };
  const openTag = (tagId: string, name: string) => {
    if (activeTabId) {
      void navigate(activeTabId, tagLocation(tagId, name), { recordRecent: false });
    }
  };
  const openRecentsView = () => {
    if (activeTabId) {
      void navigate(
        activeTabId,
        { provider: "recents", path: "", display: t("sidebar.recents") },
        { recordRecent: false },
      );
    }
  };

  const folders = standardLocations.filter((item) => item.id !== "home");
  const recentFiles = recents.filter((item) => item.kind === "file").slice(0, 8);
  const recentFolders = recents.filter((item) => item.kind === "folder").slice(0, 5);
  const recentFileEntries = useMemo(() => recentFiles.map(recentItemToEntry), [recentFiles]);
  const hasRecents = recents.length > 0;
  const indexedCount = indexStatus?.fileCount ?? 0;
  const contentCount = indexStatus?.contentCount ?? 0;

  const renderRecent = (item: RecentItem) => {
    const missing = item.exists === false;
    const isFolder = item.kind === "folder";
    const isFavorite = favorites.some((favorite) => favorite.path === item.path);
    return (
      <ContextMenu key={`${item.kind}:${item.path}`}>
        <ContextMenuTrigger asChild>
          <li
            data-testid={isFolder ? "recent-folder-row" : "recent-file-row"}
            className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
          >
            {isFolder ? (
              <FolderIcon size={16} className="shrink-0 text-[var(--accent)]" />
            ) : (
              <FileIcon size={16} className="shrink-0 text-[var(--text-tertiary)]" />
            )}
            <div className="min-w-0 flex-1">
              <button
                type="button"
                disabled={missing}
                onClick={() => (isFolder ? openFolder(item.path) : void openFile(item.path))}
                className="block max-w-full cursor-pointer truncate-1 text-left text-[length:var(--text-md)] font-medium text-[var(--text-primary)] hover:underline disabled:cursor-default disabled:text-[var(--text-tertiary)]"
                title={item.path}
              >
                {item.name}
              </button>
              <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {item.path}
                {missing ? ` — ${t("browser.missing")}` : ""}
              </p>
            </div>
            <span className="hidden shrink-0 text-[length:var(--text-xs)] text-[var(--text-tertiary)] sm:inline">
              {formatRelativeTime(item.accessedAtMs)}
            </span>
            {!isFolder ? (
              <>
                <IconButton
                  size="sm"
                  label={t("recentsHub.quickLook", { name: item.name })}
                  tooltip={t("preview.quickLook.open")}
                  data-testid="home-recent-quicklook"
                  disabled={missing}
                  onClick={() => openQuickLookVirtual(recentFileEntries, item.path)}
                >
                  <EyeIcon size={12} />
                </IconButton>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={missing}
                  onClick={() => void revealInFolder(item.path)}
                >
                  {t("browser.showInFolder")}
                </Button>
              </>
            ) : null}
            <IconButton
              size="sm"
              label={t("browser.removeRecent", { name: item.name })}
              onClick={() => void removeRecent(item.path)}
            >
              <XIcon size={12} />
            </IconButton>
          </li>
        </ContextMenuTrigger>
        <ContextMenuContent data-testid="home-context-menu" className="min-w-[220px]">
          <ContextMenuItem
            data-testid="home-recent-open"
            disabled={missing}
            onSelect={() => (isFolder ? openFolder(item.path) : void openFile(item.path))}
          >
            {t("browser.menu.open")}
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="home-recent-open-tab"
            disabled={missing}
            onSelect={() => void openItemInNewTab(item.path, item.kind)}
          >
            {t("browser.menu.openInNewTab")}
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="home-recent-open-window"
            disabled={missing}
            onSelect={() => void openItemInNewWindow(item.path, item.kind)}
          >
            {t("browser.menu.openInNewWindow")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            data-testid="home-recent-pin-favorite"
            onSelect={() =>
              void toggleFavorite({
                path: item.path,
                name: item.name,
                kind: isFolder ? "folder" : "file",
              })
            }
          >
            {isFavorite ? t("browser.menu.unpinFavorite") : t("browser.menu.pinFavorite")}
          </ContextMenuItem>
          {platform === "windows" ? (
            <ContextMenuItem
              data-testid="home-recent-pin-start"
              disabled={missing}
              onSelect={() => void pinToStart(item.path)}
            >
              {t("browser.menuExtra.pinToStart")}
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem
            data-testid="home-recent-remove"
            onSelect={() => void removeRecent(item.path)}
          >
            {t("browser.removeRecent", { name: item.name })}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <ScrollArea
      data-testid="home-hub"
      tabIndex={-1}
      className="h-full bg-[var(--bg-content)] focus:outline-none"
    >
      <div className="mx-auto flex max-w-[1040px] flex-col gap-6 px-6 py-7 sm:px-8">
        <header className="flex flex-col gap-1">
          <div className="flex items-center gap-2 text-[var(--text-secondary)]">
            <HomeIcon size={18} className="text-[var(--accent)]" />
            <span className="text-[length:var(--text-sm)] font-medium">
              {t("browser.home.eyebrow")}
            </span>
          </div>
          <h1 className="text-[length:var(--text-2xl)] font-semibold tracking-tight text-[var(--text-primary)]">
            {t("sidebar.home")}
          </h1>
          <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {t("browser.home.subtitle")}
          </p>
        </header>

        <section aria-labelledby="home-quick-access">
          <div className="mb-2 flex items-center justify-between">
            <h2
              id="home-quick-access"
              className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
            >
              <StarIcon size={14} className="text-[var(--accent)]" />
              {t("homeHub.quickAccess")}
            </h2>
          </div>
          {favorites.length === 0 ? (
            <p className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-4 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("browser.home.favoritesEmpty")}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {favorites.map((favorite) => (
                <ContextMenu key={favorite.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      data-testid={`home-favorite-${favorite.name}`}
                      className="flex items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 shadow-[var(--shadow-sm)]"
                    >
                      <button
                        type="button"
                        onClick={() => void openFavorite(favorite.path, favorite.kind)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                        title={favorite.path}
                      >
                        {favorite.kind === "folder" ? (
                          <FolderIcon size={16} className="shrink-0 text-[var(--accent)]" />
                        ) : (
                          <FileIcon size={16} className="shrink-0 text-[var(--text-tertiary)]" />
                        )}
                        <span className="min-w-0">
                          <span className="block truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
                            {favorite.name}
                          </span>
                          <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                            {favorite.path}
                          </span>
                        </span>
                      </button>
                      <IconButton
                        size="sm"
                        label={t("sidebar.unpin")}
                        onClick={() =>
                          void toggleFavorite({
                            path: favorite.path,
                            name: favorite.name,
                            kind: favorite.kind,
                          })
                        }
                      >
                        <XIcon size={12} />
                      </IconButton>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent data-testid="home-context-menu" className="min-w-[220px]">
                    <ContextMenuItem
                      data-testid="home-favorite-open"
                      onSelect={() => void openFavorite(favorite.path, favorite.kind)}
                    >
                      {t("browser.menu.open")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      data-testid="home-favorite-open-tab"
                      onSelect={() => void openItemInNewTab(favorite.path, favorite.kind)}
                    >
                      {t("browser.menu.openInNewTab")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      data-testid="home-favorite-open-window"
                      onSelect={() => void openItemInNewWindow(favorite.path, favorite.kind)}
                    >
                      {t("browser.menu.openInNewWindow")}
                    </ContextMenuItem>
                    {platform === "windows" ? (
                      <ContextMenuItem
                        data-testid="home-favorite-pin-start"
                        onSelect={() => void pinToStart(favorite.path)}
                      >
                        {t("browser.menuExtra.pinToStart")}
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      data-testid="home-favorite-unpin"
                      onSelect={() =>
                        void toggleFavorite({
                          path: favorite.path,
                          name: favorite.name,
                          kind: favorite.kind,
                        })
                      }
                    >
                      {t("sidebar.unpin")}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="home-folders">
          <h2
            id="home-folders"
            className="mb-2 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
          >
            {t("homeHub.locations")}
          </h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {folders.map((folder: StandardLocation) => {
              const Icon = STANDARD_ICON[folder.id] ?? FolderIcon;
              const isFavorite = favorites.some((favorite) => favorite.path === folder.path);
              return (
                <ContextMenu key={folder.id}>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      data-testid={`home-folder-${folder.id}`}
                      onClick={() => openFolder(folder.path)}
                      className="flex cursor-pointer flex-col items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-4 text-center shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Icon size={18} />
                      </span>
                      <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                        {standardLocationLabel(folder)}
                      </span>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent data-testid="home-context-menu" className="min-w-[220px]">
                    <ContextMenuItem
                      data-testid={`home-folder-open-tab-${folder.id}`}
                      onSelect={() => createTab(localLocation(folder.path), { activate: true })}
                    >
                      {t("browser.menu.openInNewTab")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      data-testid={`home-folder-open-window-${folder.id}`}
                      onSelect={() => void openLocationInNewWindow(localLocation(folder.path))}
                    >
                      {t("browser.menu.openInNewWindow")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      data-testid={`home-folder-pin-favorite-${folder.id}`}
                      onSelect={() =>
                        void toggleFavorite({
                          path: folder.path,
                          name: standardLocationLabel(folder),
                          kind: "folder",
                        })
                      }
                    >
                      {isFavorite ? t("browser.menu.unpinFavorite") : t("browser.menu.pinFavorite")}
                    </ContextMenuItem>
                    {platform === "windows" ? (
                      <ContextMenuItem
                        data-testid={`home-folder-pin-start-${folder.id}`}
                        onSelect={() => void pinToStart(folder.path)}
                      >
                        {t("browser.menuExtra.pinToStart")}
                      </ContextMenuItem>
                    ) : null}
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section aria-labelledby="home-drives-heading" data-testid="home-drives-summary">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2
                id="home-drives-heading"
                className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                <HardDriveIcon size={14} className="text-[var(--accent)]" />
                {t("homeHub.drives")}
              </h2>
              <Button
                size="sm"
                variant="ghost"
                data-testid="home-open-computer"
                onClick={openComputer}
              >
                {t("homeHub.openComputer")}
              </Button>
            </div>
            <div className="flex flex-col gap-2">
              {drives.slice(0, 4).map((drive) => {
                const mounted = drive.mountState !== "unmounted" && Boolean(drive.mountPoint);
                const key =
                  drive.mountLabel.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") ||
                  "drive";
                return (
                  <button
                    key={drive.id}
                    type="button"
                    data-testid={`home-drive-${key}`}
                    onClick={() => {
                      if (mounted) openFolder(drive.mountPoint);
                      else openDriveProperties(drive.id);
                    }}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
                      <DriveGlyph drive={drive} size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                        {drive.label}
                      </span>
                      <DriveCapacityBar drive={drive} compact />
                    </span>
                    <span className="shrink-0 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {drive.totalBytes
                        ? t("browser.home.freeOf", {
                            free: formatBytes(drive.freeBytes ?? 0),
                            total: formatBytes(drive.totalBytes),
                          })
                        : drive.detail}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="home-cloud-heading" data-testid="home-cloud-summary">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2
                id="home-cloud-heading"
                className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                <CloudIcon size={14} className="text-[var(--accent)]" />
                {t("homeHub.cloud")}
              </h2>
              <Button
                size="sm"
                variant="ghost"
                data-testid="home-cloud-settings"
                onClick={() => openSettings("cloud")}
              >
                {t("cloud.settings")}
              </Button>
            </div>
            {visibleCloudRoots.length === 0 ? (
              <p
                data-testid="home-cloud-empty"
                className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
              >
                {t("homeHub.noCloud")}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {visibleCloudRoots.slice(0, 4).map((root) => (
                  <button
                    key={root.id}
                    type="button"
                    data-testid={`home-cloud-${root.provider}`}
                    disabled={!root.exists}
                    onClick={() => openFolder(root.path)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-60"
                    title={root.detail ?? root.path}
                  >
                    <CloudProviderIcon provider={root.provider} icon={root.icon} size={16} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                        {root.label}
                      </span>
                      <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {root.exists ? root.path : t("cloud.missingFolder")}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_270px]">
          <section aria-labelledby="home-recent-files">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2
                id="home-recent-files"
                className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                <ClockIcon size={14} className="text-[var(--accent)]" />
                {t("homeHub.recent")}
              </h2>
              <div className="flex items-center gap-1">
                {hasRecents ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={openRecentsView}>
                      {t("homeHub.viewAllRecents")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="home-clear-recents"
                      onClick={() => setConfirmClear(true)}
                    >
                      {t("browser.clearAll")}
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
            {!tracking ? (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                <span>{t("recentsHub.trackingDisabled")}</span>
                <Button size="sm" variant="secondary" onClick={() => openSettings("search")}>
                  {t("homeHub.settingsLink")}
                </Button>
              </div>
            ) : null}
            {confirmClear ? (
              <div
                role="alertdialog"
                aria-label={t("recentsHub.clearConfirm")}
                data-testid="home-clear-confirm-panel"
                className="mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2"
              >
                <p className="mr-auto text-[length:var(--text-sm)] text-[var(--text-primary)]">
                  {t("recentsHub.clearConfirm")}
                </p>
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="home-clear-confirm"
                  onClick={() => {
                    setConfirmClear(false);
                    void clearRecents();
                  }}
                >
                  {t("recentsHub.clearConfirmAction")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            ) : null}
            {recentFiles.length === 0 && recentFolders.length === 0 ? (
              <EmptyState
                className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] py-6"
                icon={<ClockIcon size={18} />}
                title={t("browser.home.noRecentFiles")}
                description={t("browser.home.noRecentFilesHint")}
              />
            ) : (
              <div className="flex flex-col gap-3">
                {recentFiles.length > 0 ? (
                  <ul className="flex flex-col gap-1.5">{recentFiles.map(renderRecent)}</ul>
                ) : null}
                {recentFolders.length > 0 ? (
                  <ul className="flex flex-col gap-1.5" data-testid="home-recent-folders">
                    {recentFolders.map(renderRecent)}
                  </ul>
                ) : null}
              </div>
            )}
            {recentSearches.length > 0 ? (
              <div
                className="mt-3 flex flex-wrap items-center gap-1.5"
                data-testid="home-recent-searches"
              >
                <span className="flex items-center gap-1 text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
                  <SearchIcon size={12} />
                  {t("search.recent.label")}
                </span>
                {recentSearches.slice(0, 6).map((recent) => (
                  <span
                    key={recent.query}
                    className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                  >
                    {recent.query}
                  </span>
                ))}
              </div>
            ) : null}
          </section>

          <aside className="flex h-fit flex-col gap-4">
            <section
              aria-labelledby="home-tags-heading"
              className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
              data-testid="home-tags"
            >
              <h2
                id="home-tags-heading"
                className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                <TagIcon size={14} className="text-[var(--accent)]" />
                {t("homeHub.tags")}
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    data-testid={`home-tag-${tag.id}`}
                    onClick={() => openTag(tag.id, tag.name)}
                    className="flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: tag.color }}
                      aria-hidden="true"
                    />
                    {tag.name}
                    <span className="text-[var(--text-tertiary)]">{tag.count}</span>
                  </button>
                ))}
              </div>
            </section>

            <section
              aria-labelledby="home-sponsor-heading"
              data-testid="home-sponsor"
              className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--sponsor-border)] bg-[var(--sponsor-soft)] p-4"
            >
              <h2
                id="home-sponsor-heading"
                className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                <HeartIcon size={14} className="text-[var(--sponsor-ink)]" />
                {t("settings.about.sponsorHeading")}
              </h2>
              <p className="text-[length:var(--text-xs)] leading-4 text-[var(--text-secondary)]">
                {t("settings.about.sponsorNote")}
              </p>
              <div>
                <Button
                  size="sm"
                  variant="sponsor"
                  data-testid="home-sponsor-button"
                  onClick={() => void openSponsorPage()}
                >
                  <HeartIcon size={13} />
                  {t("settings.about.sponsorButton")}
                  <ExternalLinkIcon size={11} />
                </Button>
              </div>
            </section>

            <section
              aria-label={t("browser.home.storageSummary")}
              data-testid="home-storage"
              className="flex flex-col gap-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
            >
              <h2 className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                <HardDriveIcon size={14} className="text-[var(--accent)]" />
                {t("homeHub.storage")}
              </h2>
              {roots.map((root) => (
                <StorageBar key={root.path} root={root} />
              ))}
              <div className="border-t border-[var(--border-subtle)] pt-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {indexProgress && !indexProgress.done ? (
                  <span data-testid="home-indexing">
                    {t("homeHub.indexing", { count: formatNumber(indexProgress.scanned) })}
                  </span>
                ) : (
                  <span data-testid="home-index-summary">
                    {t("homeHub.indexed", { count: formatNumber(indexedCount) })}
                    {" · "}
                    {t("homeHub.storageIndex", {
                      size: formatBytes(indexStatus?.dbBytes ?? 0),
                      count: formatNumber(indexedCount),
                    })}
                    {contentCount > 0 ? ` · ${contentCount}` : ""}
                  </span>
                )}
              </div>
            </section>
          </aside>
        </div>
      </div>
    </ScrollArea>
  );
}
