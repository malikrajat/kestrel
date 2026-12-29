// Phase 10 This PC / Computer hub: folders, drives with capacity, network
// locations, cloud roots, WSL (Windows) and the portable-device fallback.

import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { DeveloperMenus } from "@/components/browser/DeveloperMenus";
import {
  DriveCapacityBar,
  DriveGlyph,
  driveKindLabelKey,
  driveMediaLabelKey,
} from "@/components/browser/driveShared";
import { VolumeHubSection } from "@/components/browser/VolumeHubSection";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  CloudIcon,
  FolderIcon,
  HardDriveIcon,
  ImageIcon,
  MonitorIcon,
  NetworkIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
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
  Spinner,
} from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  CloudRoot,
  DriveInfo,
  LibraryInfo,
  NetworkResource,
  PortableDeviceInfo,
} from "@/lib/ipc/types";
import { localLocation, networkLocation, useBrowserStore } from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { usePlatformStore } from "@/stores/platform";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

const FOLDER_ICONS: Record<string, ReactNode> = {
  home: <FolderIcon size={18} />,
  desktop: <MonitorIcon size={18} />,
  documents: <FolderIcon size={18} />,
  downloads: <FolderIcon size={18} />,
  pictures: <ImageIcon size={18} />,
  music: <PlayIcon size={18} />,
  videos: <PlayIcon size={18} />,
};

function driveKey(drive: DriveInfo): string {
  return (
    drive.mountLabel.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") ||
    drive.id.replace(/[^A-Za-z0-9]+/g, "-")
  );
}

function handleCardGridKeys(event: KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const container = event.currentTarget;
  const cards = Array.from(
    container.querySelectorAll<HTMLButtonElement>("[data-computer-card]:not([disabled])"),
  );
  if (cards.length === 0) return;
  const currentIndex = cards.indexOf(document.activeElement as HTMLButtonElement);
  let nextIndex = Math.max(currentIndex, 0);
  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    nextIndex = Math.min(cards.length - 1, currentIndex + 1);
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    nextIndex = Math.max(0, currentIndex - 1);
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = cards.length - 1;
  }
  event.preventDefault();
  cards[nextIndex]?.focus();
}

function SectionHeading({
  id,
  icon,
  title,
  actions,
}: {
  id?: string;
  icon?: ReactNode;
  title: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h2
        id={id}
        className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
      >
        {icon}
        {title}
      </h2>
      {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

function DriveCard({ drive }: { drive: DriveInfo }) {
  const navigate = useBrowserStore((state) => state.navigate);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const createTab = useBrowserStore((state) => state.createTab);
  const openProperties = useUiStore((state) => state.openDriveProperties);
  const mounted = drive.mountState !== "unmounted";
  const key = driveKey(drive);

  const openDrive = (newTab = false) => {
    if (!mounted || !drive.mountPoint) return;
    if (newTab) {
      createTab(localLocation(drive.mountPoint), { activate: true });
    } else if (activeTabId) {
      void navigate(activeTabId, localLocation(drive.mountPoint), { recordRecent: true });
    } else {
      createTab(localLocation(drive.mountPoint), { activate: true });
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          data-testid={`drive-card-${key}`}
          data-drive-id={drive.id}
          role="group"
          aria-label={drive.label}
          className="relative flex min-h-[112px] flex-col rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--accent)]"
        >
          <button
            type="button"
            data-computer-card="drive"
            data-testid={`drive-open-${key}`}
            disabled={!mounted || !drive.mountPoint}
            onClick={() => openDrive(false)}
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-2 text-left disabled:cursor-default disabled:opacity-60"
            title={drive.detail ?? drive.mountPoint}
          >
            <span className="flex items-start gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
                <DriveGlyph drive={drive} size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
                  {drive.label}
                </span>
                <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {drive.mountPoint || drive.mountLabel}
                </span>
                <span className="mt-1 flex flex-wrap gap-1">
                  <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] text-[var(--text-secondary)]">
                    {t(driveMediaLabelKey(drive))}
                  </span>
                  {drive.fsType ? (
                    <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] text-[var(--text-secondary)]">
                      {drive.fsType}
                    </span>
                  ) : null}
                  {drive.network ? (
                    <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[length:10px] text-[var(--accent)]">
                      {t("drive.kind.network")}
                    </span>
                  ) : null}
                  {!mounted ? (
                    <span className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] text-[var(--warning)]">
                      {t("driveProps.notMounted")}
                    </span>
                  ) : null}
                </span>
              </span>
            </span>
            <span className="mt-auto block">
              <DriveCapacityBar drive={drive} compact testId={`drive-capacity-${key}`} />
              {drive.totalBytes && drive.totalBytes > 0 ? (
                <span className="mt-1 block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t("drive.freeOf", {
                    free: formatBytes(drive.freeBytes ?? 0),
                    total: formatBytes(drive.totalBytes),
                  })}
                </span>
              ) : (
                <span className="mt-1 block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {drive.detail ?? t(driveKindLabelKey(drive))}
                </span>
              )}
            </span>
          </button>
          <div className="absolute right-1.5 top-1.5">
            <IconButton
              size="sm"
              label={t("driveProps.openProperties", { label: drive.label })}
              tooltip={t("browser.menu.properties")}
              data-testid={`drive-properties-${key}`}
              onClick={(event) => {
                event.stopPropagation();
                openProperties(drive.id);
              }}
            >
              <HardDriveIcon size={12} />
            </IconButton>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-[230px]">
        <ContextMenuItem disabled={!mounted || !drive.mountPoint} onSelect={() => openDrive(false)}>
          {t("browser.menu.open")}
        </ContextMenuItem>
        <ContextMenuItem disabled={!mounted || !drive.mountPoint} onSelect={() => openDrive(true)}>
          {t("browser.menu.openInNewTab")}
        </ContextMenuItem>
        <DeveloperMenus
          variant="context"
          path={drive.mountPoint}
          paths={mounted && drive.mountPoint ? [drive.mountPoint] : []}
          terminalTriggerTestId="drive-open-terminal"
          editorTriggerTestId="drive-open-editor"
          terminalItemPrefix="drive-terminal"
          editorItemPrefix="drive-editor"
          terminalDisabled={!mounted || !drive.mountPoint}
          editorDisabled={!mounted || !drive.mountPoint}
        />
        <ContextMenuItem onSelect={() => openProperties(drive.id)}>
          {t("browser.menu.properties")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={drive.canMount ? false : !drive.ejectable || !drive.canUnmount}
          onSelect={() => {
            if (drive.canMount) {
              void useNetworkStore.getState().driveAction(drive, "mount");
            } else if (drive.ejectable) {
              void useNetworkStore.getState().driveAction(drive, "eject");
            } else {
              void useNetworkStore.getState().driveAction(drive, "unmount");
            }
          }}
        >
          {drive.canMount
            ? t("driveProps.mount")
            : drive.ejectable
              ? t("driveProps.eject")
              : drive.network
                ? t("driveProps.disconnect")
                : t("driveProps.unmount")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void useNetworkStore.getState().refreshDrives()}>
          {t("driveProps.refresh")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function CloudRootCard({ root }: { root: CloudRoot }) {
  const navigate = useBrowserStore((state) => state.navigate);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const createTab = useBrowserStore((state) => state.createTab);
  const hideCloudRoot = useNetworkStore((state) => state.hideCloudRoot);
  const openCloud = (newTab = false) => {
    if (!root.exists) return;
    const location = localLocation(root.path);
    if (newTab) createTab(location, { activate: true });
    else if (activeTabId) void navigate(activeTabId, location, { recordRecent: true });
    else createTab(location, { activate: true });
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid={`cloud-root-${root.provider}`}
          data-cloud-root-id={root.id}
          className="flex items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-sm)]"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)]">
            <CloudIcon size={18} className="text-[var(--accent)]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
              {root.label}
            </span>
            <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {root.path}
            </span>
            {!root.exists ? (
              <span
                data-testid="cloud-root-missing"
                className="mt-1 inline-flex items-center gap-1 rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] text-[var(--warning)]"
              >
                <AlertTriangleIcon size={10} /> {t("cloud.missingFolder")}
              </span>
            ) : null}
          </span>
          <Button
            size="sm"
            variant="secondary"
            data-testid={`cloud-root-open-${root.provider}`}
            disabled={!root.exists}
            onClick={() => openCloud(false)}
          >
            {t("browser.menu.open")}
          </Button>
          <IconButton
            size="sm"
            label={t("cloud.hideRoot", { label: root.label })}
            tooltip={t("cloud.hide")}
            data-testid={`cloud-root-hide-${root.provider}`}
            onClick={() => void hideCloudRoot(root.id, true)}
          >
            <ChevronDownIcon size={12} />
          </IconButton>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-[220px]">
        <ContextMenuItem disabled={!root.exists} onSelect={() => openCloud(false)}>
          {t("browser.menu.open")}
        </ContextMenuItem>
        <ContextMenuItem disabled={!root.exists} onSelect={() => openCloud(true)}>
          {t("browser.menu.openInNewTab")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void hideCloudRoot(root.id, true)}>
          {t("cloud.hide")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => useUiStore.getState().openSettings("cloud")}>
          {t("cloud.settings")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function ComputerHub() {
  const [libraries, setLibraries] = useState<LibraryInfo[]>([]);
  const [portableDevices, setPortableDevices] = useState<PortableDeviceInfo[]>([]);
  const overview = useNetworkStore((state) => state.overview);
  const drives = useNetworkStore((state) => state.drives);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const overviewLoading = useNetworkStore((state) => state.overviewLoading);
  const overviewError = useNetworkStore((state) => state.overviewError);
  const networkDiscovery = useNetworkStore((state) => state.networkDiscovery);
  const networkLoading = useNetworkStore((state) => state.networkLoading);
  const cancelNetworkDiscovery = useNetworkStore((state) => state.cancelNetworkDiscovery);
  const initialize = useNetworkStore((state) => state.initialize);
  const loadOverview = useNetworkStore((state) => state.loadOverview);
  const refreshCloudRoots = useNetworkStore((state) => state.refreshCloudRoots);
  const discoverNetwork = useNetworkStore((state) => state.discoverNetwork);
  const capabilities = usePlatformStore((state) => state.capabilities);
  const wsl = usePlatformStore((state) => state.wsl);
  const wslLoading = usePlatformStore((state) => state.wslLoading);
  const refreshWsl = usePlatformStore((state) => state.refreshWsl);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);
  const openNetworkDialog = useUiStore((state) => state.openNetworkDialog);

  useEffect(() => {
    const store = useNetworkStore.getState();
    if (!store.initialized) void initialize();
    else if (!store.overview && !store.overviewLoading) void loadOverview();
    // Opening This PC must not scan the LAN on its own. Network discovery only
    // runs when the user clicks Refresh, opens the Network view, or explicitly
    // requests it from this section.
    void api
      .listLibraries()
      .then(setLibraries)
      .catch(() => {});
    void api
      .listPortableDevices()
      .then(setPortableDevices)
      .catch(() => {});
  }, [initialize, loadOverview]);

  const visibleCloudRoots = useMemo(() => cloudRoots.filter((root) => !root.hidden), [cloudRoots]);
  const mappedNetworkDrives = useMemo(() => drives.filter((drive) => drive.network), [drives]);

  const refreshAll = () => {
    void Promise.allSettled([
      loadOverview(),
      refreshCloudRoots(),
      useNetworkStore.getState().refreshDrives(),
      capabilities?.supportsNetworkDiscovery !== false ? discoverNetwork(true) : Promise.resolve(),
      capabilities?.supportsWsl ? refreshWsl() : Promise.resolve(),
      api.listLibraries().then(setLibraries),
      api.listPortableDevices().then(setPortableDevices),
    ]);
  };

  const goFolder = (path: string) => {
    if (activeTabId) void navigate(activeTabId, localLocation(path), { recordRecent: true });
    else createTab(localLocation(path), { activate: true });
  };

  const connectToResource = async (resource: NetworkResource) => {
    if (resource.isContainer) {
      if (activeTabId) {
        void navigate(activeTabId, networkLocation(), { recordRecent: false });
      } else {
        createTab(networkLocation(), { activate: true });
      }
      return;
    }
    try {
      const location = await api.resolvePathInput(resource.path);
      if (activeTabId) void navigate(activeTabId, location, { recordRecent: true });
      else createTab(location, { activate: true });
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      if (envelope.code === "ACCESS_DENIED" || envelope.code === "NETWORK_UNAVAILABLE") {
        openNetworkDialog(capabilities?.supportsMapNetworkDrive ? "map" : "connect", resource.path);
      } else {
        useToastStore.getState().pushError(envelope);
      }
    }
  };

  if (!overview && (overviewLoading || !overviewError)) {
    return (
      <div
        data-testid="computer-hub"
        role="status"
        aria-live="polite"
        className="flex flex-1 items-center justify-center gap-2 bg-[var(--bg-content)] text-[length:var(--text-sm)] text-[var(--text-secondary)]"
      >
        <Spinner size={15} /> {t("common.loading")}
      </div>
    );
  }

  if (!overview) {
    return (
      <div
        data-testid="computer-hub"
        className="flex flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg-content)] p-8 text-center"
      >
        <AlertTriangleIcon size={22} className="text-[var(--danger)]" />
        <p className="text-[length:var(--text-sm)] text-[var(--text-primary)]">
          {t("computer.loadFailed")}
        </p>
        <p className="max-w-[460px] text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {overviewError}
        </p>
        <Button size="sm" variant="primary" onClick={() => void loadOverview()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  return (
    <ScrollArea
      data-testid="computer-hub"
      tabIndex={-1}
      className="h-full bg-[var(--bg-content)] focus:outline-none"
    >
      <div className="mx-auto flex max-w-[1120px] flex-col gap-6 px-6 py-7 sm:px-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-[var(--text-secondary)]">
              <MonitorIcon size={18} className="text-[var(--accent)]" />
              <span className="text-[length:var(--text-sm)] font-medium">
                {t("computer.eyebrow")}
              </span>
            </div>
            <h1 className="text-[length:var(--text-2xl)] font-semibold tracking-tight text-[var(--text-primary)]">
              {overview.title}
            </h1>
            <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("computer.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {capabilities?.supportsMapNetworkDrive ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="computer-map-network-drive"
                onClick={() => openNetworkDialog("map")}
              >
                <NetworkIcon size={13} />
                {t("network.mapDrive")}
              </Button>
            ) : null}
            {capabilities?.supportsConnectToServer ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="computer-connect-network"
                onClick={() => openNetworkDialog("connect")}
              >
                <PlusIcon size={13} />
                {t("network.connectToServer")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              data-testid="computer-open-network"
              onClick={() => {
                if (activeTabId)
                  void navigate(activeTabId, networkLocation(), { recordRecent: false });
                else createTab(networkLocation(), { activate: true });
              }}
            >
              <NetworkIcon size={13} />
              {t("network.openHub")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-testid="computer-refresh"
              disabled={overviewLoading}
              onClick={refreshAll}
            >
              {overviewLoading ? <Spinner size={12} /> : <RefreshIcon size={13} />}
              {t("driveProps.refresh")}
            </Button>
          </div>
        </header>

        {overviewError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--danger)]"
          >
            {overviewError}
            <Button size="sm" variant="secondary" onClick={() => void loadOverview()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : null}

        <section aria-labelledby="computer-folders">
          <SectionHeading
            id="computer-folders"
            icon={<FolderIcon size={14} className="text-[var(--accent)]" />}
            title={t("computer.folders")}
          />
          {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere */}
          <div
            data-testid="computer-folders"
            onKeyDown={handleCardGridKeys}
            className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7"
          >
            {overview.folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                data-computer-card="folder"
                data-testid={`computer-folder-${folder.id}`}
                onClick={() => goFolder(folder.path)}
                className="flex cursor-pointer flex-col items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-4 text-center shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]"
                title={folder.path}
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
                  {FOLDER_ICONS[folder.id] ?? <FolderIcon size={18} />}
                </span>
                <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                  {folder.label}
                </span>
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="computer-drives">
          <SectionHeading
            id="computer-drives"
            icon={<HardDriveIcon size={14} className="text-[var(--accent)]" />}
            title={t("computer.drives")}
            actions={
              <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("computer.driveCount", { count: drives.length })}
              </span>
            }
          />
          {drives.length === 0 ? (
            <div data-testid="computer-drives-empty">
              <EmptyState
                icon={<HardDriveIcon size={18} />}
                title={t("computer.noDrivesTitle")}
                description={t("computer.noDrivesHint")}
              />
            </div>
          ) : (
            // biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere
            <div
              data-testid="computer-drives"
              onKeyDown={handleCardGridKeys}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
            >
              {drives.map((drive) => (
                <DriveCard key={drive.id} drive={drive} />
              ))}
            </div>
          )}
        </section>

        <VolumeHubSection />

        <section aria-labelledby="computer-network">
          <SectionHeading
            id="computer-network"
            icon={<NetworkIcon size={14} className="text-[var(--accent)]" />}
            title={t("computer.network")}
            actions={
              networkLoading ? (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="computer-network-cancel"
                  onClick={cancelNetworkDiscovery}
                >
                  {t("common.cancel")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="computer-network-refresh"
                  onClick={() => void discoverNetwork(true)}
                >
                  <RefreshIcon size={12} /> {t("driveProps.refresh")}
                </Button>
              )
            }
          />
          <div
            data-testid="computer-network-section"
            className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
          >
            {networkLoading ? (
              <div
                role="status"
                data-testid="computer-network-loading"
                className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
              >
                <Spinner size={13} /> {t("network.discovering")}
              </div>
            ) : networkDiscovery?.source === "cancelled" ? (
              <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                <span>{t("network.cancelled")}</span>
                <Button size="sm" variant="secondary" onClick={() => void discoverNetwork(true)}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : networkDiscovery && networkDiscovery.resources.length > 0 ? (
              <div className="flex flex-wrap gap-1.5" data-testid="computer-network-resources">
                {networkDiscovery.resources.slice(0, 8).map((resource) => (
                  <Button
                    key={resource.id}
                    size="sm"
                    variant="secondary"
                    data-testid="computer-network-resource"
                    title={resource.comment ?? resource.path}
                    onClick={() => void connectToResource(resource)}
                  >
                    {resource.isContainer ? <NetworkIcon size={12} /> : <FolderIcon size={12} />}
                    {resource.name}
                  </Button>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {networkDiscovery?.message ?? t("network.emptyDiscovery")}
                </p>
                {capabilities?.supportsConnectToServer ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => openNetworkDialog("connect")}
                  >
                    <PlusIcon size={12} /> {t("network.connectToServer")}
                  </Button>
                ) : null}
              </div>
            )}
            {mappedNetworkDrives.length > 0 ? (
              <div
                data-testid="computer-mapped-drives"
                className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2"
              >
                <h3 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                  {t("network.mappedDrives")}
                </h3>
                {mappedNetworkDrives.map((drive) => (
                  <div
                    key={drive.id}
                    data-testid={`mapped-drive-${driveKey(drive)}`}
                    className="flex flex-wrap items-center gap-2 text-[length:var(--text-xs)]"
                  >
                    <NetworkIcon size={13} className="shrink-0 text-[var(--accent)]" />
                    <span className="min-w-0 flex-1 truncate-1 font-medium text-[var(--text-primary)]">
                      {drive.label}
                    </span>
                    <span className="truncate-1 text-[var(--text-tertiary)]">
                      {drive.device || drive.mountPoint}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => goFolder(drive.mountPoint)}>
                      {t("browser.menu.open")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void useNetworkStore.getState().driveAction(drive, "unmount")}
                    >
                      {t("driveProps.disconnect")}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        <section aria-labelledby="computer-cloud">
          <SectionHeading
            id="computer-cloud"
            icon={<CloudIcon size={14} className="text-[var(--accent)]" />}
            title={t("computer.cloud")}
            actions={
              <Button
                size="sm"
                variant="ghost"
                data-testid="computer-cloud-settings"
                onClick={() => useUiStore.getState().openSettings("cloud")}
              >
                {t("cloud.settings")}
              </Button>
            }
          />
          {visibleCloudRoots.length === 0 ? (
            <p
              data-testid="computer-cloud-empty"
              className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-3 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
            >
              {t("computer.noCloudRoots")}
            </p>
          ) : (
            <div
              data-testid="computer-cloud-roots"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              {visibleCloudRoots.map((root) => (
                <CloudRootCard key={root.id} root={root} />
              ))}
            </div>
          )}
        </section>

        {capabilities?.supportsWsl ? (
          <section aria-labelledby="computer-wsl">
            <SectionHeading
              id="computer-wsl"
              icon={<HardDriveIcon size={14} className="text-[var(--accent)]" />}
              title={t("sidebar.wsl")}
              actions={
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="computer-wsl-refresh"
                  disabled={wslLoading}
                  onClick={() => void refreshWsl()}
                >
                  {wslLoading ? <Spinner size={11} /> : <RefreshIcon size={12} />}
                  {t("driveProps.refresh")}
                </Button>
              }
            />
            <div
              data-testid="computer-wsl-section"
              className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
            >
              {wslLoading && !wsl ? (
                <span className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  <Spinner size={12} /> {t("sidebar.wslLoading")}
                </span>
              ) : wsl?.available && wsl.distros.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {wsl.distros.map((distro) => (
                    <Button
                      key={distro.name}
                      size="sm"
                      variant="secondary"
                      data-testid={`computer-wsl-${distro.name}`}
                      title={`${distro.name} — ${distro.state} — ${distro.windowsPath}`}
                      onClick={() => goFolder(distro.windowsPath)}
                    >
                      <HardDriveIcon size={12} />
                      {distro.name}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {wsl?.message ?? t("sidebar.wslUnavailable")}
                </p>
              )}
            </div>
          </section>
        ) : null}

        {libraries.length > 0 ? (
          <section aria-labelledby="computer-libraries">
            <SectionHeading
              id="computer-libraries"
              icon={<FolderIcon size={14} className="text-[var(--accent)]" />}
              title={t("phase14.providers.librariesHeading")}
            />
            <div
              data-testid="computer-libraries-section"
              className="flex flex-col gap-1.5 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
            >
              {libraries.map((library) => (
                <div
                  key={library.id}
                  data-testid={`computer-library-${library.id}`}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                    {library.name}
                  </span>
                  {library.paths.map((path) => (
                    <Button
                      key={path}
                      size="sm"
                      variant="secondary"
                      title={path}
                      onClick={() => goFolder(path)}
                    >
                      {path}
                    </Button>
                  ))}
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section aria-labelledby="computer-portable">
          <SectionHeading
            id="computer-portable"
            icon={<PlusIcon size={14} className="text-[var(--accent)]" />}
            title={t("computer.portableDevices")}
          />
          <div
            data-testid="computer-portable-section"
            className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
          >
            {portableDevices.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {portableDevices.map((device) => (
                  <div
                    key={device.id}
                    data-testid={`computer-portable-device-${device.id}`}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate-1 text-[length:var(--text-sm)] text-[var(--text-primary)]">
                        {device.name}
                      </div>
                      <div className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {device.detail}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`computer-portable-open-${device.id}`}
                      onClick={() => {
                        void api
                          .openPortableDevice(device.path ?? "")
                          .then(() =>
                            useToastStore.getState().push({
                              title: t("phase14.providers.deviceOpened", { name: device.name }),
                              tone: "success",
                              durationMs: 2200,
                            }),
                          )
                          .catch((reason) => {
                            useToastStore.getState().pushError(toErrorEnvelope(reason));
                          });
                      }}
                    >
                      {t("phase14.providers.openInSystem")}
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <p className="text-[length:var(--text-sm)] text-[var(--text-primary)]">
                  {t("computer.portableNote")}
                </p>
                <p className="mt-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t("computer.portableDeferred")}
                </p>
              </div>
            )}
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="secondary"
                data-testid="computer-open-system-files"
                onClick={() => {
                  void api.openSystemFileManager(null).catch((reason) => {
                    useToastStore.getState().pushError(toErrorEnvelope(reason));
                  });
                }}
              >
                <FolderIcon size={13} />
                {t("computer.openSystemFiles")}
              </Button>
            </div>
          </div>
        </section>
      </div>
    </ScrollArea>
  );
}
