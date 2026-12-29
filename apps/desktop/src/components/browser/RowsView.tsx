// Tree view (internal id "rows"): folders are rows that expand inline into nested, indented rows —
// the vertical counterpart of Miller Columns, with lazy child loading.
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EntryCheckbox, EntryVisual } from "@/components/browser/EntryVisual";
import { VcsEntryMark } from "@/components/browser/VcsEntryMark";
import {
  currentDropTargetProps,
  dragSourcePointerDown,
  EntryMenuContent,
  entryDropTargetProps,
  handleEntryAuxClick,
  handleSemanticViewKey,
  openKeyboardContextMenu,
  typeAheadOverlay,
  useEntryContextMenu,
  useMarqueeSelection,
  useTypeAhead,
  useViewScroll,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import { ChevronDownIcon, ChevronRightIcon } from "@/components/icons";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import { ContextMenu, ContextMenuTrigger, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { Entry } from "@/lib/ipc/types";
import { isImeComposing } from "@/lib/keymap";
import { firstDroppedPath } from "@/lib/pathDisplay";
import { sortEntries } from "@/lib/sorting";
import { browserEntryVisible, displayNameFor } from "@/lib/viewFormat";
import { registerTabEntryView, type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { useOperationsStore } from "@/stores/operations";
import { useSettingsStore } from "@/stores/settings";

const ROW_HEIGHT = 26;
const INDENT_STEP = 18;
const TERMINAL_JOB_STATUSES = new Set(["completed", "completedWithErrors", "cancelled", "failed"]);

interface FolderData {
  status: "loading" | "ready" | "error";
  entries: Entry[];
  error?: string;
}

interface EntryRow {
  kind: "entry";
  key: string;
  entry: Entry;
  depth: number;
  expanded: boolean;
}

interface StatusRow {
  kind: "status";
  key: string;
  status: "loading" | "error" | "empty";
  depth: number;
  parentPath: string;
}

type RowsRow = EntryRow | StatusRow;

let rowsRequestCounter = 0;

export function RowsView({ tab }: { tab: TabState }) {
  const platform = useBrowserStore((state) => state.platform);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const settings = useSettingsStore((state) => state.settings);
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const keepFoldersOnTop = settings?.views.keepFoldersOnTop ?? true;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { onScroll } = useViewScroll(tab, "rows", scrollRef);
  const { marqueeOverlay, onMarqueePointerDown } = useMarqueeSelection(tab.id, scrollRef);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const expandedRef = useRef(expanded);
  const [children, setChildren] = useState<Record<string, FolderData>>({});
  const childrenRef = useRef(children);
  childrenRef.current = children;
  const requestIdsRef = useRef(new Map<string, string>());

  const setFolderData = useCallback((path: string, data: FolderData) => {
    setChildren((previous) => {
      const next = { ...previous, [path]: data };
      childrenRef.current = next;
      return next;
    });
  }, []);

  const loadFolder = useCallback(
    (path: string, force = false) => {
      if (!path) return;
      if (!force && requestIdsRef.current.has(path)) return;
      const previousId = requestIdsRef.current.get(path);
      if (previousId) void api.cancelStream(previousId).catch(() => {});
      const requestId = `rows-${Date.now()}-${++rowsRequestCounter}`;
      requestIdsRef.current.set(path, requestId);
      const priorEntries = childrenRef.current[path]?.entries ?? [];
      setFolderData(path, { status: "loading", entries: priorEntries });
      let collected: Entry[] = [];
      void api
        .listDirectoryStream({
          path,
          requestId,
          batchSize: 256,
          onBatch: (event) => {
            if (requestIdsRef.current.get(path) !== requestId) return;
            if (event.requestId !== requestId) return;
            collected = [...collected, ...event.entries];
            setFolderData(path, { status: "loading", entries: collected });
          },
        })
        .then(() => {
          if (requestIdsRef.current.get(path) !== requestId) return;
          requestIdsRef.current.delete(path);
          setFolderData(path, { status: "ready", entries: collected });
        })
        .catch((error) => {
          if (requestIdsRef.current.get(path) !== requestId) return;
          requestIdsRef.current.delete(path);
          setFolderData(path, {
            status: "error",
            entries: [],
            error: toErrorEnvelope(error).message,
          });
        });
    },
    [setFolderData],
  );

  // Reset expansion/lazy data when the root folder changes; cancel stale streams.
  const locationKey = `${tab.id}:${tab.location.provider}:${tab.location.path}`;
  const locationKeyRef = useRef(locationKey);
  useEffect(() => {
    if (locationKeyRef.current === locationKey) return;
    locationKeyRef.current = locationKey;
    for (const requestId of requestIdsRef.current.values()) {
      void api.cancelStream(requestId).catch(() => {});
    }
    requestIdsRef.current.clear();
    expandedRef.current = new Set();
    setExpanded(expandedRef.current);
    childrenRef.current = {};
    setChildren({});
  }, [locationKey]);

  useEffect(() => {
    const ids = requestIdsRef.current;
    return () => {
      for (const requestId of ids.values()) void api.cancelStream(requestId).catch(() => {});
      ids.clear();
    };
  }, []);

  // Reload expanded child folders when the root directory refreshes.
  const lastEntriesRef = useRef(tab.entries);
  useEffect(() => {
    if (lastEntriesRef.current === tab.entries) return;
    lastEntriesRef.current = tab.entries;
    if (tab.loading && tab.entries.length === 0) return;
    for (const path of expandedRef.current) loadFolder(path, true);
  }, [tab.entries, tab.loading, loadFolder]);

  // Reload expanded child folders after file operations complete (rename/delete/new…).
  const jobs = useOperationsStore((state) => state.jobs);
  const seenTerminalJobsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const terminalJobs = jobs.filter((job) => TERMINAL_JOB_STATUSES.has(job.status));
    if (!seenTerminalJobsRef.current) {
      seenTerminalJobsRef.current = new Set(terminalJobs.map((job) => job.id));
      return;
    }
    let changed = false;
    for (const job of terminalJobs) {
      if (!seenTerminalJobsRef.current.has(job.id)) {
        seenTerminalJobsRef.current.add(job.id);
        changed = true;
      }
    }
    if (!changed) return;
    for (const path of expandedRef.current) loadFolder(path, true);
  }, [jobs, loadFolder]);

  const visibleCurrent = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );

  const rows = useMemo<RowsRow[]>(() => {
    const result: RowsRow[] = [];
    const append = (entries: Entry[], depth: number) => {
      for (const entry of entries) {
        if (entry.kind !== "folder") {
          result.push({ kind: "entry", key: entry.id, entry, depth, expanded: false });
          continue;
        }
        const isExpanded = expanded.has(entry.id);
        result.push({ kind: "entry", key: entry.id, entry, depth, expanded: isExpanded });
        if (!isExpanded) continue;
        const data = children[entry.id];
        if (!data || (data.status === "loading" && data.entries.length === 0)) {
          result.push({
            kind: "status",
            key: `loading:${entry.id}`,
            status: "loading",
            depth: depth + 1,
            parentPath: entry.id,
          });
          continue;
        }
        if (data.status === "error") {
          result.push({
            kind: "status",
            key: `error:${entry.id}`,
            status: "error",
            depth: depth + 1,
            parentPath: entry.id,
          });
          continue;
        }
        const visibleChildren = sortEntries(
          data.entries.filter((child) =>
            browserEntryVisible(child, showHidden, showProtectedOsFiles, platform),
          ),
          tab.sortKey,
          tab.sortDir,
          keepFoldersOnTop,
        );
        if (visibleChildren.length === 0) {
          result.push({
            kind: "status",
            key: `empty:${entry.id}`,
            status: "empty",
            depth: depth + 1,
            parentPath: entry.id,
          });
          continue;
        }
        append(visibleChildren, depth + 1);
        if (data.status === "loading") {
          result.push({
            kind: "status",
            key: `loading-more:${entry.id}`,
            status: "loading",
            depth: depth + 1,
            parentPath: entry.id,
          });
        }
      }
    };
    append(visibleCurrent, 0);
    return result;
  }, [
    visibleCurrent,
    expanded,
    children,
    showHidden,
    showProtectedOsFiles,
    platform,
    tab.sortKey,
    tab.sortDir,
    keepFoldersOnTop,
  ]);

  const flatEntries = useMemo(
    () => rows.flatMap((row) => (row.kind === "entry" ? [row.entry] : [])),
    [rows],
  );
  const flatEntriesRef = useRef<Entry[]>(flatEntries);
  flatEntriesRef.current = flatEntries;

  const resolveEntry = useCallback(
    (id: string): Entry | null => {
      const direct = tab.entries.find((entry) => entry.id === id);
      if (direct) return direct;
      for (const data of Object.values(children)) {
        const found = data.entries.find((entry) => entry.id === id);
        if (found) return found;
      }
      return null;
    },
    [tab.entries, children],
  );
  const resolveEntryRef = useRef(resolveEntry);
  resolveEntryRef.current = resolveEntry;

  useEffect(() => {
    return registerTabEntryView(tab.id, {
      resolve: (id) => resolveEntryRef.current(id),
      entries: () => flatEntriesRef.current,
    });
  }, [tab.id]);

  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(
    tab,
    resolveEntry,
  );

  const selectedSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const cutPaths = useCutPaths();

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    initialRect: { width: 900, height: 600 },
  });

  const scrollToEntry = (id: string) => {
    const index = rows.findIndex((row) => row.kind === "entry" && row.entry.id === id);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal only when activeId changes
  useEffect(() => {
    if (tab.activeId) scrollToEntry(tab.activeId);
  }, [tab.activeId]);

  const toggleFolder = useCallback(
    (entry: Entry) => {
      if (entry.kind !== "folder") return;
      const isExpanded = expandedRef.current.has(entry.id);
      const next = new Set(expandedRef.current);
      if (isExpanded) next.delete(entry.id);
      else next.add(entry.id);
      expandedRef.current = next;
      setExpanded(next);
      if (!isExpanded) {
        const existing = childrenRef.current[entry.id];
        if (!existing || existing.status === "error") loadFolder(entry.id);
      }
    },
    [loadFolder],
  );

  const handleRowClick = (event: MouseEvent<HTMLDivElement>, entry: Entry) => {
    const store = useBrowserStore.getState();
    if (event.shiftKey) {
      store.selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      store.toggleSelect(tab.id, entry.id);
      return;
    }
    store.selectOnly(tab.id, entry.id);
    if (entry.kind === "folder") {
      if (event.detail <= 1) toggleFolder(entry);
    } else if (singleClickOpen) {
      void store.openEntry(tab.id, entry);
    }
  };

  const handleRowDoubleClick = (entry: Entry) => {
    const store = useBrowserStore.getState();
    if (entry.kind === "folder") {
      void store.openEntry(tab.id, entry);
    } else if (!singleClickOpen) {
      void store.openEntry(tab.id, entry);
    }
  };

  const typeAhead = useTypeAhead(
    flatEntries,
    (entry) => {
      useBrowserStore.getState().moveActiveTo(tab.id, entry.id, false);
      scrollToEntry(entry.id);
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
          return useBrowserStore.getState().navigate(tab.id, location, { recordRecent: true });
        }
        return void 0;
      })
      .catch(() => {});
    void targetPath;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const store = useBrowserStore.getState();
    const indexById = new Map(flatEntries.map((entry, index) => [entry.id, index]));
    const currentIndex = tab.activeId ? (indexById.get(tab.activeId) ?? -1) : -1;
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight || 480) / ROW_HEIGHT));
    const base = Math.max(currentIndex, 0);
    const moves: Record<string, number> = {
      ArrowDown: currentIndex < 0 ? 0 : base + 1,
      ArrowUp: currentIndex < 0 ? 0 : base - 1,
      Home: 0,
      End: flatEntries.length - 1,
      PageDown: base + page,
      PageUp: base - page,
    };
    const nextIndex = moves[event.key];
    if (nextIndex !== undefined) {
      event.preventDefault();
      const target = flatEntries[Math.max(0, Math.min(flatEntries.length - 1, nextIndex))];
      if (target) {
        const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
        store.moveActiveTo(tab.id, target.id, event.shiftKey, focusOnly);
        scrollToEntry(target.id);
      }
      return;
    }
    const activeRow = tab.activeId
      ? rows.find((row): row is EntryRow => row.kind === "entry" && row.entry.id === tab.activeId)
      : undefined;
    if (event.key === "ArrowRight" && activeRow) {
      event.preventDefault();
      if (activeRow.entry.kind === "folder") {
        if (!activeRow.expanded) {
          toggleFolder(activeRow.entry);
        } else {
          const index = rows.indexOf(activeRow);
          const next = rows[index + 1];
          if (next && next.kind === "entry" && next.depth > activeRow.depth) {
            store.moveActiveTo(tab.id, next.entry.id, false);
            scrollToEntry(next.entry.id);
          }
        }
      }
      return;
    }
    if (event.key === "ArrowLeft" && activeRow) {
      event.preventDefault();
      if (activeRow.entry.kind === "folder" && activeRow.expanded) {
        toggleFolder(activeRow.entry);
        return;
      }
      const index = rows.indexOf(activeRow);
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const candidate = rows[cursor];
        if (candidate?.kind === "entry" && candidate.depth < activeRow.depth) {
          store.moveActiveTo(tab.id, candidate.entry.id, false);
          scrollToEntry(candidate.entry.id);
          return;
        }
      }
      if (tab.location.provider === "local") void store.goUp(tab.id);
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

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>
        <div
          ref={scrollRef}
          data-testid="rows-view"
          data-view-root="true"
          role="tree"
          tabIndex={0}
          aria-label={tab.title}
          aria-multiselectable="true"
          aria-activedescendant={
            activeTabId === tab.id && tab.activeId
              ? viewEntryDomId(tab.id, tab.activeId)
              : undefined
          }
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
          onScroll={onScroll}
          onPointerDown={(event) => {
            dragSourcePointerDown(event, tab, resolveEntry);
            onMarqueePointerDown(event);
          }}
          {...currentDropTargetProps(tab)}
          data-drop-target-path={tab.location.provider === "local" ? tab.location.path : undefined}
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
            handleDropOnPath(tab.location.path, event.dataTransfer);
          }}
          className="scroll-area relative min-h-0 flex-1 overflow-auto bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <div
            className="relative w-full"
            style={{ height: virtualizer.getTotalSize(), minHeight: "100%" }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
              if (!row) return null;
              const paddingLeft = 8 + row.depth * INDENT_STEP;
              if (row.kind === "status") {
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive: focusable container owns keyboard navigation
                  <div
                    key={row.key}
                    role="treeitem"
                    aria-level={row.depth + 1}
                    aria-selected={false}
                    data-testid={`rows-status-${row.status}`}
                    data-parent-path={row.parentPath}
                    className="absolute left-0 top-0 flex w-full items-center gap-1.5 pr-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
                    style={{
                      height: ROW_HEIGHT,
                      transform: `translateY(${virtualRow.start}px)`,
                      paddingLeft,
                    }}
                  >
                    {row.status === "loading" ? (
                      <>
                        <Spinner size={11} /> {t("browser.rowsView.loading")}
                      </>
                    ) : row.status === "error" ? (
                      <span
                        role="alert"
                        data-testid="rows-error"
                        className="flex items-center gap-2 text-[var(--danger)]"
                      >
                        {t("browser.rowsView.error")}
                        <button
                          type="button"
                          onClick={() => loadFolder(row.parentPath, true)}
                          className="cursor-pointer rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          {t("common.retry")}
                        </button>
                      </span>
                    ) : (
                      t("browser.rowsView.empty")
                    )}
                  </div>
                );
              }
              const { entry, depth, expanded: isExpanded } = row;
              const selected = selectedSet.has(entry.id);
              const active = activeTabId === tab.id && tab.activeId === entry.id;
              const isFolder = entry.kind === "folder";
              return (
                // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: focusable container owns keyboard navigation; keyboard navigation lives on the container
                <div
                  key={row.key}
                  id={viewEntryDomId(tab.id, entry.id)}
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-expanded={isFolder ? isExpanded : undefined}
                  aria-selected={selected}
                  data-entry-id={entry.id}
                  data-depth={depth}
                  data-cut={cutPaths.has(entry.id) ? "true" : undefined}
                  data-testid={`rows-row-${virtualRow.index}`}
                  {...entryDropTargetProps(entry)}
                  onMouseDown={(event) => {
                    if (event.button === 0) scrollRef.current?.focus({ preventScroll: true });
                  }}
                  onClick={(event) => handleRowClick(event, entry)}
                  onAuxClick={(event) => handleEntryAuxClick(event, entry, event.shiftKey)}
                  onDoubleClick={() => handleRowDoubleClick(entry)}
                  className={`absolute left-0 top-0 flex w-full cursor-default items-center gap-1.5 pr-2 text-[length:var(--text-sm)] ${
                    selected
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${active ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`}
                  style={{
                    height: ROW_HEIGHT,
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingLeft,
                    contain: "layout paint style",
                  }}
                  title={entry.name}
                >
                  {isFolder ? (
                    <button
                      type="button"
                      data-testid="rows-toggle"
                      aria-label={
                        isExpanded
                          ? t("browser.rowsView.collapse", { name: entry.name })
                          : t("browser.rowsView.expand", { name: entry.name })
                      }
                      aria-expanded={isExpanded}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleFolder(entry);
                      }}
                      className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      {isExpanded ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                    </button>
                  ) : (
                    <span aria-hidden="true" className="h-4 w-4 shrink-0" />
                  )}
                  {showCheckboxes ? (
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
                </div>
              );
            })}
          </div>
          {typeAheadOverlay(typeAhead.typeAheadText)}
          {marqueeOverlay}
        </div>
      </ContextMenuTrigger>
      <EntryMenuContent tab={tab} contextTarget={contextTarget} open={menuOpen} />
    </ContextMenu>
  );
}
