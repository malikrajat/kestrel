// Phase 10 Network hub: discovery (expandable servers/shares), recent servers,
// mapped drives and Connect to Server / Map Network Drive entry points.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderIcon,
  NetworkIcon,
  PlusIcon,
  RefreshIcon,
  XIcon,
} from "@/components/icons";
import { Button, EmptyState, IconButton, ScrollArea, Spinner } from "@/components/ui";
import { formatRelativeTime, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { NetworkResource } from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { usePlatformStore } from "@/stores/platform";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resourceKey(resource: NetworkResource): string {
  return resource.name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
}

export function NetworkHub() {
  const discovery = useNetworkStore((state) => state.networkDiscovery);
  const loading = useNetworkStore((state) => state.networkLoading);
  const discoverNetwork = useNetworkStore((state) => state.discoverNetwork);
  const cancelNetworkDiscovery = useNetworkStore((state) => state.cancelNetworkDiscovery);
  const serverDiscoveries = useNetworkStore((state) => state.serverDiscoveries);
  const serverLoading = useNetworkStore((state) => state.serverLoading);
  const discoverServer = useNetworkStore((state) => state.discoverServer);
  const recentServers = useNetworkStore((state) => state.recentServers);
  const drives = useNetworkStore((state) => state.drives);
  const capabilities = usePlatformStore((state) => state.capabilities);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);
  const openNetworkDialog = useUiStore((state) => state.openNetworkDialog);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [connectingPath, setConnectingPath] = useState<string | null>(null);

  useEffect(() => {
    const store = useNetworkStore.getState();
    if (!store.initialized) void store.initialize();
    void store.loadRecentServers();
    if (capabilities?.supportsNetworkDiscovery !== false) {
      void store.discoverNetwork(false);
    }
  }, [capabilities?.supportsNetworkDiscovery]);

  const mappedDrives = useMemo(() => drives.filter((drive) => drive.network), [drives]);

  const goLocation = useCallback(
    (location: ReturnType<typeof localLocation>) => {
      if (activeTabId) void navigate(activeTabId, location, { recordRecent: true });
      else createTab(location, { activate: true });
    },
    [activeTabId, navigate, createTab],
  );

  const connectPath = useCallback(
    async (path: string, fallbackMode: "connect" | "map" = "connect") => {
      setConnectingPath(path);
      try {
        const location = await api.resolvePathInput(path);
        goLocation(location);
      } catch (reason) {
        const envelope = toErrorEnvelope(reason);
        if (
          envelope.code === "ACCESS_DENIED" ||
          envelope.code === "NETWORK_UNAVAILABLE" ||
          envelope.code === "NOT_FOUND"
        ) {
          openNetworkDialog(capabilities?.supportsMapNetworkDrive ? "map" : fallbackMode, path);
        } else {
          useToastStore.getState().pushError(envelope);
        }
      } finally {
        setConnectingPath(null);
      }
    },
    [capabilities?.supportsMapNetworkDrive, goLocation, openNetworkDialog],
  );

  const toggleServer = (resource: NetworkResource) => {
    const open = Boolean(expanded[resource.id]);
    setExpanded((current) => ({ ...current, [resource.id]: !open }));
    if (!open) void discoverServer(resource.path);
  };

  const resources = discovery?.resources ?? [];

  return (
    <ScrollArea
      data-testid="network-hub"
      tabIndex={-1}
      className="h-full bg-[var(--bg-content)] focus:outline-none"
    >
      <div className="mx-auto flex max-w-[1080px] flex-col gap-6 px-6 py-7 sm:px-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-[var(--text-secondary)]">
              <NetworkIcon size={18} className="text-[var(--accent)]" />
              <span className="text-[length:var(--text-sm)] font-medium">
                {t("network.eyebrow")}
              </span>
            </div>
            <h1 className="text-[length:var(--text-2xl)] font-semibold tracking-tight text-[var(--text-primary)]">
              {t("network.title")}
            </h1>
            <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("network.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {capabilities?.supportsConnectToServer ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="network-connect"
                onClick={() => openNetworkDialog("connect")}
              >
                <PlusIcon size={13} />
                {t("network.connectToServer")}
              </Button>
            ) : null}
            {capabilities?.supportsMapNetworkDrive ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="network-map"
                onClick={() => openNetworkDialog("map")}
              >
                <PlusIcon size={13} />
                {t("network.mapDrive")}
              </Button>
            ) : null}
            {loading ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="network-cancel"
                onClick={cancelNetworkDiscovery}
              >
                {t("common.cancel")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                data-testid="network-refresh"
                onClick={() => void discoverNetwork(true)}
              >
                <RefreshIcon size={13} />
                {t("driveProps.refresh")}
              </Button>
            )}
          </div>
        </header>

        <section aria-labelledby="network-discovered">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2
              id="network-discovered"
              className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
            >
              {t("network.locationsHeading")}
            </h2>
            <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {discovery?.source ? t("network.source", { source: discovery.source }) : ""}
            </span>
          </div>
          <div
            data-testid="network-resources"
            className="flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
          >
            {loading && !discovery ? (
              <div
                role="status"
                data-testid="network-loading"
                className="flex items-center gap-2 py-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
              >
                <Spinner size={14} /> {t("network.discovering")}
              </div>
            ) : discovery?.source === "cancelled" ? (
              <div
                data-testid="network-cancelled"
                className="flex flex-wrap items-center gap-2 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
              >
                <span>{t("network.cancelled")}</span>
                <Button size="sm" variant="secondary" onClick={() => void discoverNetwork(true)}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : discovery && !discovery.available ? (
              <div
                data-testid="network-unavailable"
                className="flex flex-col gap-2 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
              >
                <p className="flex items-start gap-2 text-[var(--warning)]">
                  <AlertTriangleIcon size={14} className="mt-0.5 shrink-0" />
                  <span>{discovery.message ?? t("network.unavailable")}</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => void discoverNetwork(true)}>
                    {t("common.retry")}
                  </Button>
                  {capabilities?.supportsConnectToServer ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => openNetworkDialog("connect")}
                    >
                      {t("network.connectToServer")}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : resources.length === 0 ? (
              <div data-testid="network-empty-discovery" className="flex flex-col gap-2">
                <EmptyState
                  icon={<NetworkIcon size={18} />}
                  title={t("network.noHostsTitle")}
                  description={discovery?.message ?? t("network.emptyDiscovery")}
                  action={
                    <div className="flex flex-wrap justify-center gap-1.5">
                      {capabilities?.supportsConnectToServer ? (
                        <Button
                          size="sm"
                          variant="primary"
                          data-testid="network-empty-connect"
                          onClick={() => openNetworkDialog("connect")}
                        >
                          {t("network.connectToServer")}
                        </Button>
                      ) : null}
                      {capabilities?.supportsMapNetworkDrive ? (
                        <Button
                          size="sm"
                          variant="primary"
                          data-testid="network-empty-map"
                          onClick={() => openNetworkDialog("map")}
                        >
                          {t("network.mapDrive")}
                        </Button>
                      ) : null}
                    </div>
                  }
                />
              </div>
            ) : (
              // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
              <div
                role="list"
                aria-label={t("network.locationsHeading")}
                className="flex flex-col gap-1"
              >
                {resources.map((resource) => {
                  const key = resourceKey(resource);
                  const isOpen = Boolean(expanded[resource.id]);
                  const childDiscovery = serverDiscoveries[resource.path];
                  const childLoading = Boolean(serverLoading[resource.path]);
                  const busy = connectingPath === resource.path;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
                    <div key={resource.id} role="listitem" data-testid={`network-resource-${key}`}>
                      <div className="flex items-center gap-1 rounded-[var(--radius-md)] border border-transparent px-1.5 py-1 transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]">
                        {resource.isContainer ? (
                          <IconButton
                            size="sm"
                            label={
                              isOpen
                                ? t("network.collapseServer", { name: resource.name })
                                : t("network.expandServer", { name: resource.name })
                            }
                            data-testid={`network-toggle-${key}`}
                            onClick={() => toggleServer(resource)}
                          >
                            {isOpen ? (
                              <ChevronDownIcon size={12} />
                            ) : (
                              <ChevronRightIcon size={12} />
                            )}
                          </IconButton>
                        ) : (
                          <span className="inline-block h-6 w-6" />
                        )}
                        <button
                          type="button"
                          data-testid={`network-item-${key}`}
                          onClick={() => {
                            if (resource.isContainer) toggleServer(resource);
                            else void connectPath(resource.path);
                          }}
                          onDoubleClick={() => {
                            if (!resource.isContainer) void connectPath(resource.path);
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
                            {resource.isContainer ? (
                              <NetworkIcon size={14} />
                            ) : (
                              <FolderIcon size={14} />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
                              {resource.name}
                            </span>
                            <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                              {resource.path}
                              {resource.comment ? ` · ${resource.comment}` : ""}
                            </span>
                          </span>
                          {busy ? <Spinner size={12} /> : null}
                        </button>
                        {resource.isContainer ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid={`network-open-server-${key}`}
                            onClick={() => toggleServer(resource)}
                          >
                            {isOpen ? t("network.collapse") : t("network.expand")}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid={`network-connect-share-${key}`}
                            disabled={busy}
                            onClick={() => void connectPath(resource.path)}
                          >
                            {t("network.connect")}
                          </Button>
                        )}
                      </div>
                      {resource.isContainer && isOpen ? (
                        // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
                        <div
                          role="group"
                          aria-label={t("network.sharesOf", { name: resource.name })}
                          data-testid={`network-children-${key}`}
                          className="ml-8 mt-1 flex flex-col gap-1 border-l border-[var(--border-subtle)] pl-3"
                        >
                          {childLoading ? (
                            <span className="flex items-center gap-2 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                              <Spinner size={11} /> {t("network.discovering")}
                            </span>
                          ) : childDiscovery && !childDiscovery.available ? (
                            <span className="py-1 text-[length:var(--text-xs)] text-[var(--warning)]">
                              {childDiscovery.message ?? t("network.unavailable")}
                            </span>
                          ) : childDiscovery && childDiscovery.resources.length === 0 ? (
                            <span className="py-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                              {t("network.noShares", { name: resource.name })}
                            </span>
                          ) : childDiscovery ? (
                            childDiscovery.resources.map((share) => {
                              const shareKey = `${key}-${resourceKey(share)}`;
                              const shareBusy = connectingPath === share.path;
                              return (
                                <div
                                  key={share.id}
                                  data-testid={`network-share-${shareKey}`}
                                  className="flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-1 hover:bg-[var(--bg-hover)]"
                                >
                                  <button
                                    type="button"
                                    data-testid={`network-share-item-${shareKey}`}
                                    onClick={() => void connectPath(share.path)}
                                    onDoubleClick={() => void connectPath(share.path)}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                  >
                                    <FolderIcon
                                      size={14}
                                      className="shrink-0 text-[var(--accent)]"
                                    />
                                    <span className="min-w-0 flex-1">
                                      <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                                        {share.name}
                                      </span>
                                      <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                                        {share.path}
                                      </span>
                                    </span>
                                    {shareBusy ? <Spinner size={11} /> : null}
                                  </button>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    data-testid={`network-share-connect-${shareKey}`}
                                    disabled={shareBusy}
                                    onClick={() => void connectPath(share.path)}
                                  >
                                    {t("network.connect")}
                                  </Button>
                                </div>
                              );
                            })
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {mappedDrives.length > 0 ? (
          <section aria-labelledby="network-mapped">
            <h2
              id="network-mapped"
              className="mb-2 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
            >
              {t("network.mappedDrives")}
            </h2>
            <div
              data-testid="network-mapped-list"
              className="flex flex-col gap-1.5 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
            >
              {mappedDrives.map((drive) => {
                const key = drive.mountLabel.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
                return (
                  <div
                    key={drive.id}
                    data-testid={`network-mapped-${key}`}
                    className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-2"
                  >
                    <NetworkIcon size={14} className="shrink-0 text-[var(--accent)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                        {drive.label}
                      </span>
                      <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {drive.device || drive.mountPoint}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!drive.mountPoint}
                      onClick={() => goLocation(localLocation(drive.mountPoint))}
                    >
                      {t("browser.menu.open")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`network-mapped-disconnect-${key}`}
                      onClick={() => void useNetworkStore.getState().driveAction(drive, "unmount")}
                    >
                      {t("driveProps.disconnect")}
                    </Button>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <section aria-labelledby="network-recent">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2
              id="network-recent"
              className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
            >
              <ClockIcon size={14} className="text-[var(--accent)]" />
              {t("network.recentServers")}
            </h2>
            {recentServers.length > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                data-testid="network-recent-clear"
                onClick={() => {
                  void api
                    .clearRecentServers()
                    .then(() => useNetworkStore.getState().loadRecentServers())
                    .catch((reason) => {
                      useToastStore.getState().pushError(toErrorEnvelope(reason));
                    });
                }}
              >
                {t("browser.clearAll")}
              </Button>
            ) : null}
          </div>
          <div
            data-testid="network-recent-list"
            className="flex flex-col gap-1.5 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
          >
            {recentServers.length === 0 ? (
              <p
                data-testid="network-recent-empty"
                className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
              >
                {t("network.noRecentServers")}
              </p>
            ) : (
              recentServers.map((server) => (
                <div
                  key={server.uri}
                  data-testid="network-recent-row"
                  className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2.5 py-1.5"
                >
                  <NetworkIcon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                      {server.label || server.uri}
                    </span>
                    <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {server.uri}
                    </span>
                  </span>
                  <span className="hidden text-[length:var(--text-xs)] text-[var(--text-tertiary)] sm:inline">
                    {formatRelativeTime(server.lastUsedMs)}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="network-recent-open"
                    disabled={connectingPath === server.uri}
                    onClick={() => void connectPath(server.uri)}
                  >
                    {t("browser.menu.open")}
                  </Button>
                  <IconButton
                    size="sm"
                    label={t("network.removeRecent", { name: server.label || server.uri })}
                    data-testid="network-recent-remove"
                    onClick={() => {
                      void api
                        .removeRecentServer(server.uri)
                        .then((servers) => useNetworkStore.setState({ recentServers: servers }))
                        .catch((reason) => {
                          useToastStore.getState().pushError(toErrorEnvelope(reason));
                        });
                    }}
                  >
                    <XIcon size={12} />
                  </IconButton>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </ScrollArea>
  );
}
