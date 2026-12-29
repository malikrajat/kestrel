// Phase 3 Columns view (item 3.09): Finder-style Miller columns with horizontal
// virtualization, lazy ancestor loading, per-column resizing and a preview pane.
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EntryCheckbox, EntryVisual } from "@/components/browser/EntryVisual";
import { VcsEntryMark } from "@/components/browser/VcsEntryMark";
import {
  clearSelectionOnEmptyPointerDown,
  currentDropTargetProps,
  dragSourcePointerDown,
  EntryMenuContent,
  entryDropTargetProps,
  handleEntryAuxClick,
  handleSemanticViewKey,
  openKeyboardContextMenu,
  useElementSize,
  useEntryContextMenu,
  useTypeAhead,
  useViewScroll,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import { ChevronDownIcon, CopyIcon, FolderIcon, HardDriveIcon } from "@/components/icons";
import { PreviewRenderer } from "@/components/preview/PreviewRenderer";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import {
  Button,
  ContextMenu,
  ContextMenuTrigger,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuTrigger,
  Spinner,
} from "@/components/ui";
import { formatNumber, t } from "@/i18n";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { ChildFolder, Entry, FilePropertiesInfo } from "@/lib/ipc/types";
import { isImeComposing } from "@/lib/keymap";
import { firstDroppedPath, type PathSegment, splitPathSegments } from "@/lib/pathDisplay";
import { entryDetailRows } from "@/lib/preview/entryMetadata";
import { previewTargetForEntry, usePreviewDocument } from "@/lib/preview/usePreview";
import { useWindowPointerDrag } from "@/lib/useWindowPointerDrag";
import {
  browserEntryVisible,
  displayNameFor,
  entryTypeLabel,
  formatFullDate,
} from "@/lib/viewFormat";
import { registerTabEntryView, type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { useOperationsStore } from "@/stores/operations";
import { usePreviewStore } from "@/stores/preview";
import { useSettingsStore } from "@/stores/settings";

const COLUMN_ROW_HEIGHT = 26;
const PREVIEW_COLUMN_WIDTH = 280;
const TERMINAL_JOB_STATUSES = new Set(["completed", "completedWithErrors", "cancelled", "failed"]);

interface ColumnData {
  status: "loading" | "ready" | "error";
  entries: Entry[];
  error?: string;
}

let columnRequestCounter = 0;

function ColumnHeader({
  segment,
  width,
  index,
  count,
  selectedCount,
  onResizeStart,
}: {
  segment: PathSegment | null;
  width: number;
  index: number;
  count?: number;
  selectedCount?: number;
  onResizeStart: (index: number, event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const platform = useBrowserStore((state) => state.platform);
  const roots = useBrowserStore((state) => state.roots);
  const navigate = useBrowserStore((state) => state.navigate);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const showHidden = useSettingsStore((state) => state.settings?.views.showHidden ?? false);
  const [open, setOpen] = useState(false);
  const [siblings, setSiblings] = useState<{ name: string; path: string }[] | null>(null);
  const parentPath = segment?.parentPath ?? null;
  const path = segment?.path ?? "";
  const name = segment ? pathBaseLabel(segment) : t("browser.columnsView.itemInfo");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSiblings(null);
    if (parentPath) {
      api
        .listChildFolders(parentPath, showHidden)
        .then((folders: ChildFolder[]) => {
          if (!cancelled) {
            setSiblings(folders.map((folder) => ({ name: folder.name, path: folder.path })));
          }
        })
        .catch(() => {
          if (!cancelled) setSiblings([]);
        });
    } else {
      setSiblings(roots.map((root) => ({ name: root.label, path: root.path })));
    }
    return () => {
      cancelled = true;
    };
  }, [open, parentPath, showHidden, roots]);

  if (!segment) {
    return (
      <div
        data-column-header="true"
        className="flex h-7 shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]"
        style={{ width }}
      >
        {t("browser.columnsView.itemInfo")}
      </div>
    );
  }

  return (
    <div
      data-column-header="true"
      className="relative flex h-7 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-2 pr-2 text-[length:var(--text-xs)] font-semibold text-[var(--text-secondary)]"
      style={{ width }}
      title={path}
    >
      {segment.isRoot ? (
        platform === "windows" ? (
          <HardDriveIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
        ) : (
          <HardDriveIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" />
        )
      ) : (
        <FolderIcon size={12} className="shrink-0 text-[var(--accent)]" />
      )}
      <span className="truncate-1 flex-1">{name}</span>
      {count !== undefined ? (
        <span
          data-testid={`column-count-${index}`}
          title={t("browser.columnsView.count", { count })}
          className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 text-[length:10px] font-medium normal-case tracking-normal text-[var(--text-tertiary)]"
        >
          {selectedCount && selectedCount > 0 ? `${selectedCount}/${count}` : count}
        </span>
      ) : null}
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label={t("browser.columnsView.siblings", { name })}
            title={t("browser.columnsView.siblings", { name })}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronDownIcon size={11} />
          </button>
        </MenuTrigger>
        <MenuContent align="start" className="max-h-[300px] min-w-[200px] overflow-auto">
          <MenuLabel>{parentPath ? t("browser.siblingFolders") : t("browser.locations")}</MenuLabel>
          {siblings === null ? (
            <div className="flex items-center gap-2 px-2 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              <Spinner size={12} /> {t("common.loading")}
            </div>
          ) : siblings.length === 0 ? (
            <div className="px-2 py-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("browser.noSubfolders")}
            </div>
          ) : (
            siblings.map((sibling) => (
              <MenuItem
                key={sibling.path}
                onSelect={() => {
                  void navigate(
                    activeTabId ?? "",
                    { provider: "local", path: sibling.path, display: sibling.path },
                    { recordRecent: true },
                  );
                }}
              >
                {sibling.name}
              </MenuItem>
            ))
          )}
        </MenuContent>
      </Menu>
      {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("browser.columnsView.resize", { name })}
        data-testid={`column-resize-${index}`}
        onPointerDown={(event) => onResizeStart(index, event)}
        className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-[var(--accent)] hover:opacity-60"
      />
    </div>
  );
}

function pathBaseLabel(segment: PathSegment): string {
  if (segment.isRoot) return segment.label;
  return segment.label;
}

function ColumnEntryList({
  path,
  width,
  entries,
  data,
  selectedId,
  activeId,
  isCurrent,
  tab,
  showHidden,
  showProtectedOsFiles,
  showExtensions,
  showCheckboxes,
  singleClickOpen,
  platform,
  onNeedLoad,
}: {
  path: string;
  width: number;
  entries?: Entry[];
  data?: ColumnData;
  selectedId: string | null;
  activeId: string | null;
  isCurrent: boolean;
  tab: TabState;
  showHidden: boolean;
  showProtectedOsFiles: boolean;
  showExtensions: boolean;
  showCheckboxes: boolean;
  singleClickOpen: boolean;
  platform: string;
  onNeedLoad: (path: string, force?: boolean) => void;
}) {
  const navigate = useBrowserStore((state) => state.navigate);
  const openEntry = useBrowserStore((state) => state.openEntry);
  const selectOnly = useBrowserStore((state) => state.selectOnly);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const selectionSet = useMemo(() => new Set(tab.selection), [tab.selection]);

  useEffect(() => {
    if (!isCurrent) onNeedLoad(path);
  }, [isCurrent, onNeedLoad, path]);

  const cachedEntries = data?.entries ?? [];
  const currentEntries = entries ?? [];
  // While a previously visited folder is loading again, keep its cached rows
  // visible (stale-while-revalidate) instead of flashing an empty/spinner pane.
  const rawEntries = isCurrent
    ? currentEntries.length > 0
      ? currentEntries
      : tab.loading
        ? cachedEntries
        : currentEntries
    : cachedEntries;
  const visible = useMemo(
    () =>
      rawEntries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [rawEntries, showHidden, showProtectedOsFiles, platform],
  );
  const cutPaths = useCutPaths();
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => COLUMN_ROW_HEIGHT,
    overscan: 8,
    initialRect: { width, height: 600 },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal when selected row changes
  useEffect(() => {
    const revealId = activeId ?? selectedId;
    if (!revealId) return;
    const index = visible.findIndex((entry) => entry.id === revealId);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [activeId, selectedId, visible.length]);

  const busy =
    rawEntries.length > 0 &&
    (isCurrent ? tab.loading || tab.streaming : data?.status === "loading");
  const loading =
    rawEntries.length === 0 && (isCurrent ? tab.loading && !tab.error : data?.status === "loading");
  const failed =
    rawEntries.length === 0 && (isCurrent ? Boolean(tab.error) : data?.status === "error");

  return (
    <div className="relative flex h-full min-h-0 flex-col" style={{ width }}>
      {busy ? (
        <div
          aria-hidden="true"
          data-testid="column-refreshing"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden"
        >
          <div className="skeleton-shimmer h-full w-full" />
        </div>
      ) : null}
      <div
        ref={scrollRef}
        role="listbox"
        aria-label={path}
        aria-multiselectable={isCurrent ? true : undefined}
        aria-activedescendant={activeId ? viewEntryDomId(tab.id, activeId) : undefined}
        tabIndex={0}
        data-loading={busy ? "true" : undefined}
        className="scroll-area relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        data-testid={isCurrent ? "columns-current" : `column-${path}`}
        data-column-path={path}
      >
        {failed ? (
          <div
            role="alert"
            data-testid="column-error"
            className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-[length:var(--text-xs)] text-[var(--danger)]"
          >
            <span>{t("browser.columnsView.error")}</span>
            <button
              type="button"
              onClick={() => onNeedLoad(path, true)}
              className="cursor-pointer rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              {t("common.retry")}
            </button>
          </div>
        ) : loading ? (
          <div
            role="status"
            data-testid="column-loading"
            className="flex h-full items-center justify-center gap-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            <Spinner size={12} /> {t("browser.columnsView.loading")}
          </div>
        ) : visible.length === 0 ? (
          <div
            data-testid="column-empty"
            className="flex h-full items-center justify-center p-3 text-center text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
          >
            {t("browser.columnsView.empty")}
          </div>
        ) : (
          <div
            className="relative w-full"
            style={{ height: virtualizer.getTotalSize(), minHeight: "100%" }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const entry = visible[virtualRow.index];
              if (!entry) return null;
              const selected = selectedId === entry.id || selectionSet.has(entry.id);
              const active = isCurrent && tab.activeId === entry.id;
              return (
                // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: focusable container owns keyboard navigation; keyboard navigation lives on the container
                <div
                  key={entry.id}
                  id={viewEntryDomId(tab.id, entry.id)}
                  role="option"
                  aria-selected={selected}
                  data-entry-id={entry.id}
                  data-cut={cutPaths.has(entry.id) ? "true" : undefined}
                  data-testid={`column-row-${virtualRow.index}`}
                  {...entryDropTargetProps(entry)}
                  onMouseDown={(event) => {
                    if (event.button === 0) scrollRef.current?.focus({ preventScroll: true });
                  }}
                  onClick={(event) => {
                    const store = useBrowserStore.getState();
                    if (event.shiftKey) {
                      // Extend the selection from the anchor without opening the folder.
                      store.selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
                      return;
                    }
                    if (event.ctrlKey || event.metaKey) {
                      // Toggle multi-selection without navigating away from the column.
                      store.toggleSelect(tab.id, entry.id);
                      return;
                    }
                    selectOnly(tab.id, entry.id);
                    if (entry.kind === "folder") {
                      void navigate(
                        tab.id,
                        { provider: "local", path: entry.id, display: entry.id },
                        { recordRecent: true },
                      );
                    } else if (singleClickOpen) {
                      void openEntry(tab.id, entry);
                    }
                  }}
                  onAuxClick={(event) => handleEntryAuxClick(event, entry, event.shiftKey)}
                  onDoubleClick={() => {
                    if (entry.kind !== "folder") void openEntry(tab.id, entry);
                  }}
                  className={`absolute left-0 top-0 flex w-full cursor-default items-center gap-1.5 px-2 text-[length:var(--text-sm)] transition-colors duration-100 ${
                    selected
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${active ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`}
                  style={{
                    height: COLUMN_ROW_HEIGHT,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  title={entry.name}
                >
                  {showCheckboxes && isCurrent ? (
                    <EntryCheckbox
                      entry={entry}
                      selected={selected}
                      size={12}
                      onToggle={(target) =>
                        useBrowserStore.getState().toggleSelect(tab.id, target.id)
                      }
                    />
                  ) : null}
                  <EntryVisual entry={entry} sizePx={16} previewEnabled={false} forceIcon />
                  <span data-entry-label="true" className="truncate-1">
                    {displayNameFor(entry, showExtensions)}
                  </span>
                  <VcsEntryMark folderPath={tab.location.path} entryName={entry.name} iconOnly />
                  <EntryTagDots names={entry.tags} />
                  {entry.kind === "folder" ? (
                    <span className="ml-auto text-[var(--text-tertiary)]">›</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function ColumnsView({ tab }: { tab: TabState }) {
  const platform = useBrowserStore((state) => state.platform);
  const settings = useSettingsStore((state) => state.settings);
  const openEntry = useBrowserStore((state) => state.openEntry);
  const goUp = useBrowserStore((state) => state.goUp);
  const navigate = useBrowserStore((state) => state.navigate);
  const updateViewPrefs = useBrowserStore((state) => state.updateViewPrefs);

  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;

  const [scrollRef, size] = useElementSize<HTMLDivElement>();
  // The column stack reveals its active column/preview itself below; restoring
  // a stale horizontal offset when an ancestor column finishes loading would
  // cancel that reveal and leave the new column off-screen.
  const { onScroll } = useViewScroll(
    tab,
    "columns",
    scrollRef as React.RefObject<HTMLElement | null>,
    "horizontal",
    { restore: false },
  );

  // Horizontal trackpad swipes and Shift+wheel scroll across Miller columns
  // (item 4.14). Nested column/preview scroll areas use overscroll-behavior:
  // contain, so horizontal wheel deltas over them must be forwarded to the
  // outer column stack explicitly.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const handler = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      let delta = 0;
      if (event.shiftKey) {
        delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      } else if (event.deltaX !== 0 && Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
        delta = event.deltaX;
      }
      if (delta === 0) return;
      event.preventDefault();
      element.scrollLeft += delta;
    };
    element.addEventListener("wheel", handler, { passive: false });
    return () => element.removeEventListener("wheel", handler);
  }, [scrollRef]);
  const [columnData, setColumnData] = useState<Record<string, ColumnData>>({});
  const columnDataRef = useRef<Record<string, ColumnData>>({});
  columnDataRef.current = columnData;
  const requestIdsRef = useRef(new Map<string, string>());
  const previousScrollPathRef = useRef<string | null>(null);
  const previousWidthsRef = useRef<string | null>(null);
  const previousViewportRef = useRef<number | null>(null);
  const [resizing, setResizing] = useState<{
    key: string;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const resizingRef = useRef(resizing);
  resizingRef.current = resizing;
  const isResizing = resizing !== null;
  const { start: startPointerDrag, stop: stopPointerDrag } = useWindowPointerDrag();

  const segments = useMemo(
    () => (tab.location.provider === "local" ? splitPathSegments(tab.location.path, platform) : []),
    [tab.location, platform],
  );
  const narrow = size.width < 560;
  const shownSegments = useMemo(() => (narrow ? segments.slice(-1) : segments), [narrow, segments]);
  const currentPath = tab.location.provider === "local" ? tab.location.path : "";
  const previewVisible = !narrow;

  const visibleCurrent = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );

  const updateColumnData = useCallback((path: string, data: ColumnData) => {
    setColumnData((previous) => {
      const next = { ...previous, [path]: data };
      columnDataRef.current = next;
      return next;
    });
  }, []);

  // Keep the current folder in the column cache so it stays visible as a
  // parent column as soon as the user opens a child folder. This avoids
  // reloading ancestor folders on every click (the column-view flicker cycle).
  useEffect(() => {
    if (!currentPath) return;
    const existing = columnDataRef.current[currentPath];
    const entries =
      tab.entries.length > 0 || !tab.loading ? tab.entries : (existing?.entries ?? []);
    const status: ColumnData["status"] = tab.error
      ? "error"
      : tab.loading && entries.length === 0
        ? "loading"
        : "ready";
    const error = tab.error?.message;
    if (
      existing &&
      existing.status === status &&
      existing.entries === entries &&
      existing.error === error
    ) {
      return;
    }
    updateColumnData(currentPath, { status, entries, error });
  }, [currentPath, tab.entries, tab.loading, tab.error, updateColumnData]);

  const loadColumn = useCallback(
    (path: string, force = false) => {
      if (!path || requestIdsRef.current.has(path)) return;
      const existing = columnDataRef.current[path];
      if (!force && existing && existing.status !== "error") return;
      const requestId = `cols-${Date.now()}-${++columnRequestCounter}`;
      requestIdsRef.current.set(path, requestId);
      updateColumnData(path, { status: "loading", entries: existing?.entries ?? [] });
      let collected: Entry[] = [];
      void api
        .listDirectoryStream({
          path,
          requestId,
          batchSize: 256,
          onBatch: (event) => {
            if (event.requestId !== requestId) return;
            collected = [...collected, ...event.entries];
            updateColumnData(path, { status: "loading", entries: collected });
          },
        })
        .then(() => {
          if (requestIdsRef.current.get(path) !== requestId) return;
          requestIdsRef.current.delete(path);
          updateColumnData(path, { status: "ready", entries: collected });
        })
        .catch((error) => {
          if (requestIdsRef.current.get(path) !== requestId) return;
          requestIdsRef.current.delete(path);
          updateColumnData(path, {
            status: "error",
            entries: columnDataRef.current[path]?.entries ?? [],
            error: toErrorEnvelope(error).message,
          });
        });
    },
    [updateColumnData],
  );

  useEffect(() => {
    const ids = requestIdsRef.current;
    return () => {
      for (const requestId of ids.values()) void api.cancelStream(requestId).catch(() => {});
      ids.clear();
    };
  }, []);

  // Refresh cached ancestor columns after a completed operation (rename,
  // delete, duplicate, etc.) affected their entries. The current column is
  // refreshed by the browser store itself.
  const jobs = useOperationsStore((state) => state.jobs);
  const seenTerminalJobsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const terminalJobs = jobs.filter((job) => TERMINAL_JOB_STATUSES.has(job.status));
    if (!seenTerminalJobsRef.current) {
      seenTerminalJobsRef.current = new Set(terminalJobs.map((job) => job.id));
      return;
    }
    const affected = new Set<string>();
    let changed = false;
    for (const job of terminalJobs) {
      if (seenTerminalJobsRef.current.has(job.id)) continue;
      seenTerminalJobsRef.current.add(job.id);
      changed = true;
      for (const path of [...(job.createdPaths ?? []), ...job.sources]) {
        const parent = parentPath(path, platform);
        if (parent) affected.add(parent);
      }
      if (job.destination) affected.add(job.destination);
    }
    if (!changed) return;
    for (const path of affected) {
      if (path === currentPath) continue;
      if (columnDataRef.current[path]) loadColumn(path, true);
    }
  }, [jobs, platform, currentPath, loadColumn]);

  const resolveEntry = useCallback(
    (id: string): Entry | null => {
      const current = tab.entries.find((entry) => entry.id === id);
      if (current) return current;
      for (const state of Object.values(columnData)) {
        const found = state.entries.find((entry) => entry.id === id);
        if (found) return found;
      }
      return null;
    },
    [tab.entries, columnData],
  );
  const resolveEntryRef = useRef(resolveEntry);
  resolveEntryRef.current = resolveEntry;
  const visibleCurrentRef = useRef(visibleCurrent);
  visibleCurrentRef.current = visibleCurrent;
  // Ancestor columns stay interactive for shared selection/context actions
  // while the visible list remains the current column only.
  useEffect(() => {
    return registerTabEntryView(tab.id, {
      resolve: (id) => resolveEntryRef.current(id),
      entries: () => visibleCurrentRef.current,
    });
  }, [tab.id]);
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(
    tab,
    resolveEntry,
  );

  const defaultWidth = tab.columnWidth;
  const columnWidths = tab.columnWidths;
  const widthForIndex = (index: number): number => {
    if (previewVisible && index === shownSegments.length) return PREVIEW_COLUMN_WIDTH;
    const segment = shownSegments[index];
    const key = segment?.path ?? "";
    if (resizing && resizing.key === key) return resizing.width;
    return columnWidths[key] ?? defaultWidth;
  };
  const columnCount = shownSegments.length + (previewVisible ? 1 : 0);
  const widthsSignature = Array.from({ length: columnCount }, (_, index) =>
    widthForIndex(index),
  ).join(",");

  const virtualizer = useVirtualizer({
    count: columnCount,
    horizontal: true,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => widthForIndex(index),
    overscan: 1,
    initialRect: { width: 900, height: 600 },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when widths or column count change
  useEffect(() => {
    virtualizer.measure();
  }, [widthsSignature, columnCount]);

  // Keep the current column (and preview) in view as the path changes by
  // smoothly scrolling the stack to the end. First paint/resizes jump
  // immediately; folder-to-folder navigation animates unless reduced motion
  // is requested. Width prefs that arrive right after navigation (folder view
  // memory) retarget with the same animation instead of snapping.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on path/narrow/width change
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || columnCount === 0) return;
    let total = 0;
    for (let index = 0; index < columnCount; index += 1) total += widthForIndex(index);
    // Prefer the live scroll extent so a freshly mounted column is included
    // even if the virtualizer's total is a frame behind.
    const scrollWidth = Math.max(total, element.scrollWidth);
    const viewportWidth = element.clientWidth || size.width || 900;
    const max = Math.max(0, scrollWidth - viewportWidth);
    const previousPath = previousScrollPathRef.current;
    const previousWidths = previousWidthsRef.current;
    const previousViewport = previousViewportRef.current;
    previousScrollPathRef.current = tab.location.path;
    previousWidthsRef.current = widthsSignature;
    previousViewportRef.current = size.width;
    const reducedMotion =
      document.documentElement.dataset.reducedMotion === "reduce" ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const pathChanged = previousPath !== null && previousPath !== tab.location.path;
    const widthsChanged = previousWidths !== null && previousWidths !== widthsSignature;
    const viewportChanged = previousViewport !== null && previousViewport !== size.width;
    const animate =
      !reducedMotion && (pathChanged || (widthsChanged && !viewportChanged && resizing === null));
    if (typeof element.scrollTo === "function") {
      element.scrollTo({ left: max, behavior: animate ? "smooth" : "auto" });
      if (!animate) element.dispatchEvent(new Event("scroll"));
      return;
    }
    element.scrollLeft = max;
    element.dispatchEvent(new Event("scroll"));
  }, [tab.location.path, narrow, columnCount, widthsSignature, size.width]);

  // Pointer resize lifecycle.
  useEffect(() => {
    if (!isResizing) return;
    const handleMove = (event: PointerEvent) => {
      const current = resizingRef.current;
      if (!current) return;
      const delta = event.clientX - current.startX;
      const width = Math.max(140, Math.min(640, Math.round(current.startWidth + delta)));
      setResizing((state) => (state ? { ...state, width } : state));
    };
    const handleUp = () => {
      setResizing((current) => {
        if (!current) return null;
        const nextWidths = { ...tab.columnWidths, [current.key]: current.width };
        updateViewPrefs(tab.id, { columnWidths: nextWidths });
        return null;
      });
    };
    startPointerDrag({ onMove: handleMove, onEnd: handleUp });
    return stopPointerDrag;
  }, [isResizing, startPointerDrag, stopPointerDrag, tab.id, tab.columnWidths, updateViewPrefs]);

  const selectionSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const selectedEntry = useMemo(() => {
    const id = tab.activeId ?? tab.selection[0] ?? null;
    if (!id) return null;
    return tab.entries.find((entry) => entry.id === id) ?? resolveEntry(id);
  }, [tab.activeId, tab.selection, tab.entries, resolveEntry]);
  const [selectedInfo, setSelectedInfo] = useState<FilePropertiesInfo | null>(null);
  const selectedPath = selectedEntry?.id ?? null;
  const selectedMissing = selectedEntry?.missing === true;
  useEffect(() => {
    setSelectedInfo(null);
    if (!selectedPath || selectedMissing || tab.location.provider === "trash") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void api
        .getFileInfo([selectedPath])
        .then((result) => {
          if (!cancelled) setSelectedInfo(result[0] ?? null);
        })
        .catch(() => {
          if (!cancelled) setSelectedInfo(null);
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedPath, selectedMissing, tab.location.provider]);
  const quickLookEnabled = useSettingsStore(
    (state) => state.settings?.preview.quickLookEnabled !== false,
  );
  const preview = usePreviewDocument(
    "column-preview",
    selectedEntry && tab.location.provider !== "trash" && !selectedEntry.missing
      ? previewTargetForEntry(selectedEntry)
      : null,
    { debounceMs: 120, enabled: Boolean(selectedEntry && tab.location.provider !== "trash") },
  );

  const typeAhead = useTypeAhead(
    visibleCurrent,
    (entry) => {
      useBrowserStore.getState().moveActiveTo(tab.id, entry.id, false);
    },
    (entry) => displayNameFor(entry, showExtensions),
  );

  const handleDropOnPath = (targetPath: string, dataTransfer: DataTransfer) => {
    const text = firstDroppedPath(
      dataTransfer.getData("text/uri-list"),
      dataTransfer.getData("text/plain"),
    );
    if (!text) return;
    void api
      .resolvePathInput(text)
      .then((location) => {
        if (location.provider === "local") {
          return navigate(tab.id, location, { recordRecent: true });
        }
        return void 0;
      })
      .catch(() => {});
    void targetPath;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const store = useBrowserStore.getState();
    const currentIndex = tab.activeId
      ? visibleCurrent.findIndex((entry) => entry.id === tab.activeId)
      : -1;
    const base = Math.max(currentIndex, 0);
    const moves: Record<string, number> = {
      ArrowDown: currentIndex < 0 ? 0 : base + 1,
      ArrowUp: currentIndex < 0 ? 0 : base - 1,
      Home: 0,
      End: visibleCurrent.length - 1,
      PageDown: base + 10,
      PageUp: base - 10,
    };
    const nextIndex = moves[event.key];
    if (nextIndex !== undefined) {
      event.preventDefault();
      const target = visibleCurrent[Math.max(0, Math.min(visibleCurrent.length - 1, nextIndex))];
      if (target) {
        const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
        store.moveActiveTo(tab.id, target.id, event.shiftKey, focusOnly);
      }
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      const active = visibleCurrent.find((entry) => entry.id === tab.activeId);
      if (active?.kind === "folder") void openEntry(tab.id, active);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (tab.location.provider === "local") void goUp(tab.id);
      return;
    }
    if (handleSemanticViewKey(event, tab.id)) return;
    if (event.key === "Escape") {
      if (tab.selection.length > 0) {
        event.preventDefault();
        store.clearSelection(tab.id);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      store.selectAll(tab.id);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      void store.copyPaths(tab.id);
      return;
    }
    if (event.key === "ContextMenu" || event.key === "F10") {
      event.preventDefault();
      openKeyboardContextMenu(scrollRef.current, tab.activeId ?? tab.selection[0] ?? null);
      return;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
      if (typeAhead.handleTypeAhead(event.key)) event.preventDefault();
    }
  };

  const selectedIdForSegment = (index: number): string | null => {
    const next = segments[index + 1];
    return next?.path ?? null;
  };

  const renderPreview = (width: number) => {
    const entry = selectedEntry;
    const folderContent =
      preview.document?.content?.type === "folder" ? preview.document.content : null;
    const detailEntry: Entry | null = entry
      ? {
          ...entry,
          kindLabel: selectedInfo?.kindLabel ?? entry.kindLabel,
          size: selectedInfo?.size ?? entry.size,
          modifiedMs: selectedInfo?.modifiedMs ?? entry.modifiedMs,
          createdMs: selectedInfo?.createdMs ?? entry.createdMs,
          title: selectedInfo?.metadata?.title ?? entry.title,
          author: selectedInfo?.metadata?.author ?? entry.author,
          artist: selectedInfo?.metadata?.artist ?? entry.artist,
          album: selectedInfo?.metadata?.album ?? entry.album,
          dimensions: selectedInfo?.metadata?.dimensions ?? entry.dimensions,
          durationMs: selectedInfo?.metadata?.durationMs ?? entry.durationMs,
          comments: selectedInfo?.comments ?? entry.comments,
        }
      : null;
    const detailRows = detailEntry
      ? entryDetailRows(detailEntry, {
          folderSize: entry?.kind === "folder" ? (tab.folderSizes[entry.id] ?? null) : undefined,
          includePath: false,
        })
      : [];
    return (
      <div className="flex h-full min-h-0 flex-col" style={{ width }} data-testid="columns-preview">
        <div className="flex h-7 shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
          {t("browser.columnsView.itemInfo")}
        </div>
        <div className="scroll-area min-h-0 flex-1 overflow-auto p-4">
          {entry ? (
            <div className="flex flex-col items-center gap-3 text-center">
              {preview.document?.status === "ready" && preview.document.content ? (
                <div className="h-[200px] w-full overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                  <PreviewRenderer
                    doc={preview.document}
                    variant="column"
                    onOpen={() => void useBrowserStore.getState().openEntry(tab.id, entry)}
                    className="h-full w-full"
                  />
                </div>
              ) : (
                <EntryVisual entry={entry} sizePx={160} previewEnabled={tab.showIconPreview} />
              )}
              <div className="min-w-0">
                <p className="break-words text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
                  {displayNameFor(entry, showExtensions)}
                </p>
                <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {entryTypeLabel(entry)}
                </p>
              </div>
              <div className="w-full space-y-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-left text-[length:var(--text-xs)]">
                {detailRows.map((row) => (
                  <PreviewRow key={row.label} label={row.label} value={row.value} />
                ))}
                {selectedInfo?.accessedMs ? (
                  <PreviewRow
                    label={t("preview.fields.accessed")}
                    value={formatFullDate(selectedInfo.accessedMs)}
                  />
                ) : null}
                {folderContent ? (
                  <PreviewRow
                    label={t("browser.columns.contents")}
                    value={t("preview.folder.counts", {
                      items: formatNumber(folderContent.itemCount),
                      files: formatNumber(folderContent.fileCount),
                      folders: formatNumber(folderContent.folderCount),
                    })}
                  />
                ) : null}
                <PreviewRow label={t("browser.columns.path")} value={entry.id} mono />
              </div>
              <div className="flex w-full flex-col gap-1.5">
                <Button size="sm" variant="primary" onClick={() => void openEntry(tab.id, entry)}>
                  {t("browser.menu.open")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="columns-quicklook"
                  disabled={!quickLookEnabled || tab.location.provider === "trash"}
                  title={!quickLookEnabled ? t("preview.quickLook.disabledReason") : undefined}
                  onClick={() => {
                    useBrowserStore.getState().selectOnly(tab.id, entry.id);
                    usePreviewStore.getState().openQuickLook(tab.id);
                  }}
                >
                  {t("browser.gallery.quickLook")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void useBrowserStore.getState().copyPaths(tab.id, [entry.id])}
                >
                  <CopyIcon size={13} /> {t("browser.menu.copyPath")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              <FolderIcon size={22} className="text-[var(--accent)]" />
              <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
                {tab.title}
              </p>
              <p>{t("browser.columnsView.noSelection")}</p>
              <p className="break-all px-2">
                {t("preview.folder.counts", {
                  items: formatNumber(visibleCurrent.length),
                  files: formatNumber(
                    visibleCurrent.filter((entry) => entry.kind !== "folder").length,
                  ),
                  folders: formatNumber(
                    visibleCurrent.filter((entry) => entry.kind === "folder").length,
                  ),
                })}
              </p>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          ref={scrollRef}
          data-testid="columns-view"
          data-view-root="true"
          role="region"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable view region owns keyboard navigation
          tabIndex={0}
          aria-label={tab.title}
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
          onScroll={onScroll}
          onPointerDown={(event) => {
            dragSourcePointerDown(event, tab, resolveEntry);
            clearSelectionOnEmptyPointerDown(event, tab.id);
          }}
          {...currentDropTargetProps(tab)}
          data-drop-target-path={currentPath}
          onDragOver={(event) => {
            if (
              event.dataTransfer.types.includes("text/uri-list") ||
              event.dataTransfer.types.includes("text/plain")
            ) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "link";
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            handleDropOnPath(currentPath, event.dataTransfer);
          }}
          className="scroll-area relative min-h-0 flex-1 overflow-auto bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <div
            className="relative h-full"
            style={{ width: virtualizer.getTotalSize(), minWidth: "100%" }}
          >
            {virtualizer.getVirtualItems().map((virtualColumn) => {
              const index = virtualColumn.index;
              const width = widthForIndex(index);
              const isPreview = previewVisible && index === shownSegments.length;
              if (isPreview) {
                return (
                  <div
                    key="preview-column"
                    className="animate-column-enter absolute left-0 top-0 h-full border-r border-[var(--border-subtle)] bg-[var(--bg-content)]"
                    style={{
                      width,
                      transform: `translateX(${virtualColumn.start}px)`,
                    }}
                  >
                    {renderPreview(width)}
                  </div>
                );
              }
              const segment = shownSegments[index];
              if (!segment) return null;
              const isCurrentSegment = segment.path === currentPath;
              const segmentIndexInAll = segments.findIndex((item) => item.path === segment.path);
              const selectedId = isCurrentSegment ? null : selectedIdForSegment(segmentIndexInAll);
              const segmentEntries = isCurrentSegment
                ? visibleCurrent
                : (columnData[segment.path]?.entries ?? []).filter((entry) =>
                    browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
                  );
              const segmentSelectedCount = isCurrentSegment
                ? segmentEntries.filter((entry) => selectionSet.has(entry.id)).length
                : selectedId && segmentEntries.some((entry) => entry.id === selectedId)
                  ? 1
                  : 0;
              const segmentCountKnown = isCurrentSegment
                ? !tab.loading || segmentEntries.length > 0
                : columnData[segment.path]?.status === "ready" || segmentEntries.length > 0;
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere
                <div
                  key={segment.path}
                  data-testid={`column-${segmentIndexInAll}`}
                  data-drop-kind="column"
                  data-drop-path={segment.path}
                  data-drop-label={segment.label}
                  data-drop-target-path={segment.path}
                  onDragOver={(event) => {
                    if (
                      event.dataTransfer.types.includes("text/uri-list") ||
                      event.dataTransfer.types.includes("text/plain")
                    ) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "link";
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    handleDropOnPath(segment.path, event.dataTransfer);
                  }}
                  className="animate-column-enter absolute left-0 top-0 flex h-full flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-content)]"
                  style={{
                    width,
                    transform: `translateX(${virtualColumn.start}px)`,
                  }}
                >
                  <ColumnHeader
                    segment={segment}
                    width={width}
                    index={segmentIndexInAll}
                    count={segmentCountKnown ? segmentEntries.length : undefined}
                    selectedCount={segmentSelectedCount}
                    onResizeStart={(columnIndex, event) => {
                      const targetSegment = segments[columnIndex];
                      if (!targetSegment) return;
                      event.preventDefault();
                      const startWidth = columnWidths[targetSegment.path] ?? defaultWidth;
                      setResizing({
                        key: targetSegment.path,
                        startX: event.clientX,
                        startWidth,
                        width: startWidth,
                      });
                    }}
                  />
                  <ColumnEntryList
                    path={segment.path}
                    width={width}
                    entries={isCurrentSegment ? visibleCurrent : undefined}
                    data={columnData[segment.path]}
                    selectedId={selectedId}
                    activeId={isCurrentSegment ? tab.activeId : null}
                    isCurrent={isCurrentSegment}
                    tab={tab}
                    showHidden={showHidden}
                    showProtectedOsFiles={showProtectedOsFiles}
                    showExtensions={showExtensions}
                    showCheckboxes={showCheckboxes}
                    singleClickOpen={singleClickOpen}
                    platform={platform}
                    onNeedLoad={loadColumn}
                  />
                </div>
              );
            })}
          </div>
          {typeAhead.typeAheadText ? (
            <div
              data-testid="type-ahead-overlay"
              className="pointer-events-none absolute bottom-3 right-3 z-20 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-md)]"
            >
              {typeAhead.typeAheadText}
            </div>
          ) : null}
        </div>
      </ContextMenuTrigger>
      <EntryMenuContent tab={tab} contextTarget={contextTarget} open={menuOpen} />
    </ContextMenu>
  );
}

function PreviewRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-[var(--text-tertiary)]">{label}</span>
      <span
        className={`min-w-0 flex-1 break-words text-[var(--text-secondary)] ${mono ? "font-[var(--font-mono)]" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}
