import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { useAnnouncer } from "@/components/a11y/LiveRegion";
import { ArchiveErrorState, ArchiveNotice } from "@/components/browser/ArchiveViews";
import { ColumnsView } from "@/components/browser/ColumnsView";
import { ComputerHub } from "@/components/browser/ComputerHub";
import { ContentView } from "@/components/browser/ContentView";
import { DetailsView } from "@/components/browser/DetailsView";
import { GalleryHub } from "@/components/browser/GalleryHub";
import { GalleryView } from "@/components/browser/GalleryView";
import { HomeHub } from "@/components/browser/HomeHub";
import { IconsView } from "@/components/browser/IconsView";
import { ListView } from "@/components/browser/ListView";
import { NetworkHub } from "@/components/browser/NetworkHub";
import { RecentsView } from "@/components/browser/RecentsView";
import { RowsView } from "@/components/browser/RowsView";
import { TilesView } from "@/components/browser/TilesView";
import { TrashView } from "@/components/browser/TrashView";
import { VcsContextBar } from "@/components/browser/VcsContextBar";
import {
  AlertTriangleIcon,
  ChevronUpIcon,
  CopyIcon,
  FolderIcon,
  RefreshIcon,
  TagIcon,
} from "@/components/icons";
import { SearchView } from "@/components/search/SearchView";
import { Button, EmptyState, Skeleton, Spinner } from "@/components/ui";
import { formatNumber, t } from "@/i18n";
import { api, isTauriRuntime, toErrorEnvelope } from "@/lib/ipc/client";
import { subscribeIpcEvent } from "@/lib/ipc/events";
import type { CliOpenRequest, DirectoryChangedEvent, TabLocation } from "@/lib/ipc/types";
import { useWindowPointerDrag } from "@/lib/useWindowPointerDrag";
import { browserEntryVisible, type PaneId, type TabState, useBrowserStore } from "@/stores/browser";
import { pathUnderCloudRoot, useNetworkStore } from "@/stores/network";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function FolderLoadingState({ delayed }: { delayed: boolean }) {
  if (!delayed)
    return <div className="flex-1 bg-[var(--bg-content)]" data-testid="folder-loading" />;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="folder-loading"
      className="flex flex-1 flex-col gap-2 bg-[var(--bg-content)] p-4"
    >
      <span className="sr-only">{t("common.loading")}</span>
      <div className="flex h-7 items-center gap-4 border-b border-[var(--border-subtle)] pb-1">
        <Skeleton width={120} height={12} />
        <Skeleton width={90} height={12} />
        <Skeleton width={80} height={12} />
        <Skeleton width={50} height={12} />
      </div>
      {["42%", "55%", "48%", "61%", "44%", "58%", "50%"].map((width) => (
        <div key={width} className="flex h-7 items-center gap-3">
          <Skeleton width={16} height={16} />
          <Skeleton width={width} height={12} />
        </div>
      ))}
    </div>
  );
}

function errorTitle(code: string): string {
  if (code === "NOT_FOUND") return t("browser.errors.notFoundTitle");
  if (code === "ACCESS_DENIED") return t("browser.errors.accessDeniedTitle");
  if (code === "NOT_A_DIRECTORY") return t("browser.errors.notDirectoryTitle");
  if (code === "NETWORK_UNAVAILABLE") return t("browser.errors.networkTitle");
  return t("browser.errors.loadFailed");
}

function errorHint(code: string): string {
  if (code === "NOT_FOUND") return t("browser.errors.notFoundHint");
  if (code === "ACCESS_DENIED") return t("browser.errors.accessDeniedHint");
  if (code === "NOT_A_DIRECTORY") return t("browser.errors.notDirectoryHint");
  return t("browser.errors.genericHint");
}

function FolderErrorState({ tab }: { tab: TabState }) {
  const retry = useBrowserStore((state) => state.retry);
  const goUp = useBrowserStore((state) => state.goUp);
  const envelope = tab.error;
  if (!envelope) return null;
  const copyDetails = async () => {
    const text = [
      `code: ${envelope.code}`,
      `message: ${envelope.message}`,
      envelope.detail ? `detail: ${envelope.detail}` : "",
      envelope.location ? `location: ${envelope.location}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // clipboard may be unavailable
    }
    useToastStore.getState().push({
      title: t("browser.errors.copiedDetails"),
      description: envelope.code,
      tone: "info",
      durationMs: 2500,
    });
  };
  return (
    <div
      role="alert"
      data-testid="folder-error"
      className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--bg-content)] p-8"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]">
        <AlertTriangleIcon size={22} />
      </span>
      <div className="max-w-[520px] text-center">
        <h1 className="text-[length:var(--text-lg)] font-semibold text-[var(--text-primary)]">
          {errorTitle(envelope.code)}
        </h1>
        <p className="mt-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {errorHint(envelope.code)}
        </p>
        <p className="mt-2 break-words text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {envelope.message} · {tab.location.path}
        </p>
      </div>
      {envelope.detail ? (
        <pre className="text-selectable max-h-32 w-[min(620px,100%)] overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {envelope.detail}
        </pre>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="primary" size="sm" onClick={() => void retry(tab.id)}>
          <RefreshIcon size={14} />
          {t("common.retry")}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void goUp(tab.id)}>
          <ChevronUpIcon size={14} />
          {t("browser.go.enclosingFolder")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void copyDetails()}>
          <CopyIcon size={14} />
          {t("browser.errors.copyDetails")}
        </Button>
      </div>
    </div>
  );
}

function FolderEmptyState({ tab }: { tab: TabState }) {
  const showHidden = useSettingsStore((state) => state.settings?.views.showHidden ?? false);
  const mutate = useSettingsStore((state) => state.mutate);
  const hiddenCount = tab.entries.filter((entry) => entry.hidden).length;
  if (hiddenCount > 0 && !showHidden) {
    return (
      <div
        data-testid="folder-empty"
        className="flex flex-1 items-center justify-center bg-[var(--bg-content)]"
      >
        <EmptyState
          icon={<FolderIcon size={18} />}
          title={t("browser.empty.onlyHiddenTitle")}
          description={t("browser.empty.onlyHiddenHint", { count: hiddenCount })}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void mutate((current) => ({
                  ...current,
                  views: { ...current.views, showHidden: true },
                }))
              }
            >
              {t("settings.views.showHidden")}
            </Button>
          }
        />
      </div>
    );
  }
  const dropProps =
    tab.location.provider === "local"
      ? {
          "data-drop-kind": "current",
          "data-drop-path": tab.location.path,
          "data-drop-label": tab.title,
        }
      : {};
  return (
    <div
      data-testid="folder-empty"
      {...dropProps}
      className="flex flex-1 items-center justify-center bg-[var(--bg-content)]"
    >
      <EmptyState
        icon={<FolderIcon size={18} />}
        title={t("browser.empty.title")}
        description={t("browser.empty.hint")}
      />
    </div>
  );
}

async function handleCliRequest(request: CliOpenRequest | null): Promise<void> {
  if (!request) return;
  if (request.action === "settings") {
    useUiStore.getState().openSettings();
    return;
  }
  if (!request.path) {
    if (request.mode === "window" || request.action === "new-window") {
      await useBrowserStore.getState().saveSessionNow();
      await api.createKestrelWindow(null);
      return;
    }
    if (request.action === "new-tab") {
      useBrowserStore.getState().createTab(undefined, { activate: true });
    }
    return;
  }
  try {
    const location = await api.resolvePathInput(request.path);
    if (request.mode === "window") {
      await useBrowserStore.getState().saveSessionNow();
      await api.createKestrelWindow(location);
    } else {
      useBrowserStore.getState().createTab(location, {
        activate: true,
        selectAfterLoad: request.select ?? undefined,
      });
    }
  } catch (error) {
    useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
  }
}

/** Renders the main content for a single tab (used by split panes). */
function TabBody({ tab }: { tab: TabState | null }) {
  const showHidden = useSettingsStore((state) => state.settings?.views.showHidden ?? false);
  const showProtectedOsFiles = useSettingsStore(
    (state) => state.settings?.views.showProtectedOsFiles ?? false,
  );
  const platform = useBrowserStore((state) => state.platform);
  const [delayedLoading, setDelayedLoading] = useState(false);
  const firstLoad = Boolean(tab?.loading && tab.entries.length === 0);
  const currentRequestId = tab?.requestId ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: currentRequestId restarts the 150 ms delay when navigation starts a new request
  useEffect(() => {
    if (!firstLoad || !tab || tab.location.provider === "home") {
      setDelayedLoading(false);
      return;
    }
    const timer = setTimeout(() => setDelayedLoading(true), 150);
    return () => clearTimeout(timer);
  }, [firstLoad, currentRequestId, tab]);

  if (!tab) {
    return <div className="min-h-0 flex-1 bg-[var(--bg-content)]" />;
  }
  if (tab.location.provider === "home") return <HomeHub />;
  if (tab.location.provider === "recents") return <RecentsView />;
  if (tab.location.provider === "computer") return <ComputerHub />;
  if (tab.location.provider === "network") return <NetworkHub />;
  if (tab.location.provider === "search" || tab.location.provider === "smart-folder") {
    return <SearchView tab={tab} />;
  }
  if (tab.location.provider === "gallery") return <GalleryHub tab={tab} />;
  if (tab.error) {
    return tab.location.provider === "archive" ? (
      <ArchiveErrorState tab={tab} />
    ) : (
      <FolderErrorState tab={tab} />
    );
  }
  // Columns view keeps its column stack mounted while a new folder streams in
  // so clicking a folder never flashes a full-view loading skeleton. Ancestor
  // columns stay visible from cache and the new column shows its own spinner.
  const columnsLocal = tab.viewMode === "columns" && tab.location.provider === "local";
  if (tab.loading && tab.entries.length === 0 && !columnsLocal) {
    const wslPath = /^\\\\wsl(\.localhost|\$)\\/i.test(tab.location.path);
    return wslPath ? (
      <div
        role="status"
        aria-live="polite"
        data-testid="wsl-loading"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-[var(--bg-content)] text-[length:var(--text-sm)] text-[var(--text-secondary)]"
      >
        <span className="flex items-center gap-2">
          <Spinner size={15} />
          {t("browser.wsl.loading")}
        </span>
        <span className="max-w-[420px] text-center text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {t("browser.wsl.loadingHint")}
        </span>
        <Button
          size="sm"
          variant="secondary"
          data-testid="wsl-loading-cancel"
          onClick={() => void useBrowserStore.getState().stopLoading(tab.id)}
        >
          {t("browser.wsl.cancel")}
        </Button>
      </div>
    ) : (
      <FolderLoadingState delayed={delayedLoading} />
    );
  }
  if (tab.location.provider === "trash") return <TrashView tab={tab} />;
  const visible = tab.entries.filter((entry) =>
    browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
  );
  if (visible.length === 0) {
    if (columnsLocal) return <ColumnsView tab={tab} />;
    return tab.location.provider === "tag" ? (
      <div
        data-testid="tag-empty"
        className="flex min-h-0 flex-1 items-center justify-center bg-[var(--bg-content)]"
      >
        <EmptyState
          icon={<TagIcon size={18} />}
          title={t("tags.emptyViewTitle")}
          description={t("tags.emptyViewHint")}
        />
      </div>
    ) : (
      <FolderEmptyState tab={tab} />
    );
  }
  switch (tab.viewMode) {
    case "icons":
      return <IconsView tab={tab} />;
    case "tiles":
      return <TilesView tab={tab} />;
    case "content":
      return <ContentView tab={tab} />;
    case "list":
      return <ListView tab={tab} />;
    case "columns":
      return tab.location.provider === "local" ? (
        <ColumnsView tab={tab} />
      ) : (
        <DetailsView tab={tab} />
      );
    case "rows":
      return tab.location.provider === "local" ? <RowsView tab={tab} /> : <DetailsView tab={tab} />;
    case "gallery":
      return <GalleryView tab={tab} />;
    default:
      return <DetailsView tab={tab} />;
  }
}

function PaneSurface({
  pane,
  tab,
  split,
  active,
  style,
  className = "",
}: {
  pane: PaneId;
  tab: TabState | null;
  split: boolean;
  active: boolean;
  style?: React.CSSProperties;
  className?: string;
}) {
  const setActivePane = useBrowserStore((state) => state.setActivePane);
  const closeSplitPane = useBrowserStore((state) => state.closeSplitPane);
  return (
    <section
      aria-label={t(pane === "primary" ? "phase14.panes.primary" : "phase14.panes.secondary")}
      data-testid={`browser-pane-${pane}`}
      data-active-pane={active ? "true" : "false"}
      data-pane={pane}
      data-drop-kind="pane"
      data-drop-pane={pane}
      data-drop-path={
        tab?.location.provider === "local" ||
        (tab?.location.provider === "volume" && tab.volumeInfo?.writeEnabled === true)
          ? tab.location.path
          : undefined
      }
      data-focus-region={pane === "primary" ? "content" : split ? "content-secondary" : undefined}
      tabIndex={-1}
      style={style}
      onPointerDownCapture={() => {
        if (!active) setActivePane(pane);
      }}
      onFocusCapture={() => {
        if (!active) setActivePane(pane);
      }}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--bg-content)] focus:outline-none ${
        split ? "min-w-[220px]" : "flex-1"
      } ${className} ${
        split && active
          ? "ring-2 ring-inset ring-[var(--accent)]"
          : split
            ? "ring-1 ring-inset ring-[var(--border-subtle)]"
            : ""
      }`}
    >
      {split ? (
        <div
          data-testid={`pane-header-${pane}`}
          className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-xs)]"
        >
          <span className="min-w-0 truncate font-medium text-[var(--text-secondary)]">
            {tab?.title ?? t("phase14.panes.empty")}
          </span>
          {pane === "secondary" ? (
            <button
              type="button"
              data-testid="close-split-pane"
              onClick={(event) => {
                event.stopPropagation();
                closeSplitPane();
              }}
              className="rounded px-1 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label={t("phase14.panes.closeSplit")}
              title={t("phase14.panes.closeSplit")}
            >
              ×
            </button>
          ) : (
            <span className="shrink-0 text-[var(--text-tertiary)]">
              {t("phase14.panes.primary")}
            </span>
          )}
        </div>
      ) : null}
      {tab?.location.provider === "archive" && !tab.error ? <ArchiveNotice tab={tab} /> : null}
      {tab?.location.provider === "local" && !tab.error ? <VcsContextBar tab={tab} /> : null}
      <TabBody tab={tab} />
    </section>
  );
}

/** Main content for browser tabs (Phase 2; split panes Phase 14.01). */
export function BrowserWorkspace({
  windowLabel,
  initialLocation,
}: {
  windowLabel: string;
  initialLocation?: TabLocation | null;
}) {
  const initialized = useBrowserStore((state) => state.initialized);
  const initError = useBrowserStore((state) => state.initError);
  const tabs = useBrowserStore((state) => state.tabs);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const splitEnabled = useBrowserStore((state) => state.splitEnabled);
  const splitOrientation = useBrowserStore((state) => state.splitOrientation);
  const splitRatio = useBrowserStore((state) => state.splitRatio);
  const activePane = useBrowserStore((state) => state.activePane);
  const paneActiveTabIds = useBrowserStore((state) => state.paneActiveTabIds);
  const setSplitRatio = useBrowserStore((state) => state.setSplitRatio);
  const showHidden = useSettingsStore((state) => state.settings?.views.showHidden ?? false);
  const showProtectedOsFiles = useSettingsStore(
    (state) => state.settings?.views.showProtectedOsFiles ?? false,
  );
  const keepFoldersOnTop = useSettingsStore(
    (state) => state.settings?.views.keepFoldersOnTop ?? true,
  );
  const platform = useBrowserStore((state) => state.platform);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const resortTabs = useBrowserStore((state) => state.resortTabs);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const { start: startPointerDrag } = useWindowPointerDrag();
  const previousViewRef = useRef(activeTab?.viewMode);
  const previousTabIdRef = useRef(activeTab?.id);
  const previousPathRef = useRef(activeTab?.location.path);
  const { announce } = useAnnouncer();

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!useBrowserStore.getState().initialized) {
        await useBrowserStore.getState().init(windowLabel, initialLocation ?? null);
      }
      if (cancelled) return;
      try {
        const request = await api.takeCliRequest();
        if (!cancelled) await handleCliRequest(request);
      } catch {
        // CLI request consumption is best-effort.
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [windowLabel, initialLocation]);

  // Watch all local folders open in tabs of this window.
  const watchedSignature = tabs
    .filter((tab) => tab.location.provider === "local" && tab.location.path)
    .map((tab) => tab.location.path)
    .join("\n");
  useEffect(() => {
    if (!initialized) return;
    const paths = Array.from(new Set(watchedSignature ? watchedSignature.split("\n") : []));
    void api.setWatchedPaths(windowLabel, paths);
  }, [watchedSignature, windowLabel, initialized]);

  // Native directory-change events -> silent refresh preserving selection/scroll.
  // Second-instance CLI activations -> open folder in a new tab/window.
  useEffect(() => {
    const unsubscribeDirectory = subscribeIpcEvent<DirectoryChangedEvent>({
      tauriEvent: "directory-changed",
      onPayload: (payload) => useBrowserStore.getState().handleDirectoryChanged(payload),
    });
    const unsubscribeCli = subscribeIpcEvent<CliOpenRequest>({
      tauriEvent: "cli-open",
      onPayload: (payload) => {
        void handleCliRequest(payload);
      },
    });
    return () => {
      unsubscribeDirectory();
      unsubscribeCli();
    };
  }, []);

  // Phase 10: hydrate cloud placeholder status for visible cloud files.
  const activeEntries = activeTab?.entries;
  const activeLoadedAt = activeTab?.lastLoadedAt ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: tab id/load timestamp/entries/roots are intentional refetch triggers
  useEffect(() => {
    if (!activeEntries || activeEntries.length === 0) return;
    const roots = cloudRoots.filter((root) => !root.hidden && root.exists);
    if (roots.length === 0) return;
    const currentPlatform = useBrowserStore.getState().platform;
    const paths: string[] = [];
    for (const entry of activeEntries) {
      if (entry.kind !== "file" || entry.missing) continue;
      if (!pathUnderCloudRoot(roots, entry.id, currentPlatform)) continue;
      paths.push(entry.id);
      if (paths.length >= 2000) break;
    }
    if (paths.length > 0) void useNetworkStore.getState().loadCloudStatuses(paths);
  }, [activeTab?.id, activeLoadedAt, activeEntries, cloudRoots]);

  // Re-sort all tabs when the "keep folders on top" option changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keepFoldersOnTop is intentionally the trigger even though sorting reads the setting
  useEffect(() => {
    resortTabs();
  }, [keepFoldersOnTop, resortTabs]);

  // Preserve keyboard focus when switching between view modes: if focus was
  // inside the content view (or dropped to body after unmount), move it to the
  // new view's focusable grid container.
  useEffect(() => {
    const mode = activeTab?.viewMode ?? "details";
    if (previousViewRef.current === mode) return;
    previousViewRef.current = mode;
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const active = document.activeElement;
    if (active !== document.body && !workspace.contains(active)) return;
    const grid = workspace.querySelector<HTMLElement>(
      '[data-view-root="true"], [role="grid"], [role="listbox"]',
    );
    grid?.focus({ preventScroll: true });
  }, [activeTab?.viewMode]);

  // Restore keyboard focus into the content view after navigation or tab
  // switch when focus was inside the workspace, on a tab, or dropped to body.
  useEffect(() => {
    const tabChanged = previousTabIdRef.current !== activeTab?.id;
    const pathChanged = previousPathRef.current !== activeTab?.location.path;
    if (!tabChanged && !pathChanged) return;
    // Wait until the new folder finishes streaming before restoring focus so
    // the mount/path refs stay aligned with the rendered view.
    if (activeTab?.loading || activeTab?.streaming) return;
    previousTabIdRef.current = activeTab?.id;
    previousPathRef.current = activeTab?.location.path;
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const active = document.activeElement as HTMLElement | null;
    const fromTab = Boolean(active?.closest?.("[role='tab']"));
    const fromWorkspace = Boolean(active && workspace.contains(active));
    const dropped = !active || active === document.body;
    if (!fromWorkspace && !fromTab && !dropped) return;
    const grid = workspace.querySelector<HTMLElement>(
      '[data-view-root="true"], [role="grid"], [role="listbox"]',
    );
    grid?.focus({ preventScroll: true });
  }, [activeTab?.id, activeTab?.location.path, activeTab?.loading, activeTab?.streaming]);

  // Document + native window title follow the active tab and show the global
  // open shortcut in the taskbar hover tooltip (Windows).
  const activeTitle = activeTab?.title ?? "Kestrel";
  const globalShortcut = useSettingsStore((state) => state.appInfo?.globalShortcut ?? "");
  useEffect(() => {
    const suffix = globalShortcut ? `Kestrel (${globalShortcut})` : "Kestrel";
    const title = `${activeTitle} — ${suffix}`;
    document.title = title;
    if (isTauriRuntime()) {
      void getCurrentWindow()
        .setTitle(title)
        .catch(() => {});
    }
  }, [activeTitle, globalShortcut]);

  // Screen-reader announcements for navigation results and selection changes.
  const lastLoadedAt = activeTab?.lastLoadedAt ?? 0;
  const activeErrorCode = activeTab?.error?.code ?? null;
  useEffect(() => {
    const current = useBrowserStore.getState();
    const tab = current.tabs.find((item) => item.id === current.activeTabId);
    if (!tab || tab.loading) return;
    if (activeErrorCode) {
      announce(`${t("browser.errors.loadFailed")}: ${errorTitle(activeErrorCode)}`, "assertive");
      return;
    }
    if (
      lastLoadedAt > 0 &&
      (tab.location.provider === "local" || tab.location.provider === "archive")
    ) {
      const visibleCount = tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ).length;
      announce(
        t("browser.announce.loaded", { name: tab.title, count: formatNumber(visibleCount) }),
      );
    }
  }, [lastLoadedAt, activeErrorCode, showHidden, showProtectedOsFiles, platform, announce]);

  const selectionCount = activeTab?.selection.length ?? 0;
  useEffect(() => {
    if (selectionCount > 0) announce(t("browser.announce.selected", { count: selectionCount }));
  }, [selectionCount, announce]);

  if (!initialized) {
    if (initError) {
      return (
        <div
          role="alert"
          data-testid="browser-init-error"
          className="flex flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg-content)] p-8 text-center"
        >
          <AlertTriangleIcon size={22} className="text-[var(--danger)]" />
          <p className="text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
            {t("browser.errors.loadFailed")}
          </p>
          <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {initError.message}
          </p>
          <Button
            variant="primary"
            size="sm"
            onClick={() =>
              void useBrowserStore.getState().init(windowLabel, initialLocation ?? null)
            }
          >
            {t("common.retry")}
          </Button>
        </div>
      );
    }
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex flex-1 items-center justify-center gap-2 bg-[var(--bg-content)] text-[length:var(--text-sm)] text-[var(--text-secondary)]"
      >
        <Spinner size={15} />
        {t("common.loading")}
      </div>
    );
  }

  const primaryTab =
    tabs.find((tab) => tab.id === paneActiveTabIds.primary && tab.pane === "primary") ??
    tabs.find((tab) => tab.pane === "primary") ??
    null;
  const secondaryTab = splitEnabled
    ? (tabs.find((tab) => tab.id === paneActiveTabIds.secondary && tab.pane === "secondary") ??
      tabs.find((tab) => tab.pane === "secondary") ??
      null)
    : null;
  const splitHorizontal = splitOrientation === "horizontal";

  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (moveEvent: PointerEvent) => {
      const ratio = splitHorizontal
        ? (moveEvent.clientX - rect.left) / Math.max(1, rect.width)
        : (moveEvent.clientY - rect.top) / Math.max(1, rect.height);
      const next = Math.min(0.8, Math.max(0.2, Number.isFinite(ratio) ? ratio : 0.5));
      useBrowserStore.setState({ splitRatio: next });
    };
    const onUp = () => {
      const ratio = useBrowserStore.getState().splitRatio;
      setSplitRatio(ratio);
    };
    startPointerDrag({ onMove, onEnd: onUp });
  };

  return (
    <div
      ref={workspaceRef}
      data-testid="browser-workspace"
      data-split-enabled={splitEnabled ? "true" : "false"}
      data-split-orientation={splitOrientation}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div
        ref={splitContainerRef}
        data-testid="browser-panes"
        className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
          splitEnabled && !splitHorizontal ? "flex-col" : "flex-row"
        }`}
      >
        <PaneSurface
          pane="primary"
          tab={primaryTab}
          split={splitEnabled}
          active={activePane === "primary"}
          style={
            splitEnabled
              ? {
                  flexBasis: `${Math.round(splitRatio * 100)}%`,
                  flexGrow: 0,
                  flexShrink: 0,
                }
              : undefined
          }
        />
        {splitEnabled ? (
          // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
          <div
            role="separator"
            aria-orientation={splitHorizontal ? "vertical" : "horizontal"}
            aria-label={t("phase14.panes.resizeSplit")}
            aria-valuenow={Math.round(splitRatio * 100)}
            aria-valuemin={20}
            aria-valuemax={80}
            data-testid="split-divider"
            tabIndex={0}
            onPointerDown={beginResize}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.1 : 0.05;
              if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                event.preventDefault();
                setSplitRatio(splitRatio - step);
              } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                event.preventDefault();
                setSplitRatio(splitRatio + step);
              }
            }}
            className={
              splitHorizontal
                ? "w-1.5 shrink-0 cursor-col-resize bg-[var(--border-subtle)] hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)]"
                : "h-1.5 shrink-0 cursor-row-resize bg-[var(--border-subtle)] hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)]"
            }
          />
        ) : null}
        {splitEnabled ? (
          <PaneSurface
            pane="secondary"
            tab={secondaryTab}
            split={true}
            active={activePane === "secondary"}
            className="flex-1"
          />
        ) : null}
      </div>
    </div>
  );
}
