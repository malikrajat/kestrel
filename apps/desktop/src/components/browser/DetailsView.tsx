// Phase 3 full Details/List-table view (item 3.08): resizable/reorderable
// columns, column chooser, grouping with sticky headers, folder sizes,
// relative dates, density and shared context menu.
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent as ReactPointerEvent,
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
  useEntryContextMenu,
  useMarqueeSelection,
  useTypeAhead,
  useViewScroll,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudIcon,
  SlidersIcon,
} from "@/components/icons";
import { PluginColumnCell } from "@/components/preview/PluginProviderView";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { type EntryGroup, groupEntries } from "@/lib/grouping";
import type { ColumnConfig, Entry } from "@/lib/ipc/types";
import { configuredShortcutLabel, isImeComposing, resolveKeymapAction } from "@/lib/keymap";
import { parsePluginColumnId, pluginColumnDefinitions } from "@/lib/plugins";
import { useWindowPointerDrag } from "@/lib/useWindowPointerDrag";
import { browserEntryVisible, displayNameFor, formatColumnValue } from "@/lib/viewFormat";
import {
  COLUMN_DEFINITIONS,
  type ColumnDefinition,
  columnDefinition,
  GROUP_KEYS,
  normalizeColumns,
  type SortKey,
  sortKeyForColumn,
} from "@/lib/views";

import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { useNetworkStore } from "@/stores/network";
import { usePluginsStore } from "@/stores/plugins";
import { useRenameStore } from "@/stores/rename";
import { useSettingsStore } from "@/stores/settings";

type UiColumnDefinition = ColumnDefinition & { label?: string };

function resolveColumnDefinition(
  id: string,
  pluginDefinitions: {
    id: string;
    label: string;
    defaultWidth: number;
    minWidth: number;
    align: "left" | "right";
    defaultVisible: boolean;
  }[],
): UiColumnDefinition | undefined {
  const builtin = columnDefinition(id);
  if (builtin) return builtin;
  const plugin = pluginDefinitions.find((definition) => definition.id === id);
  if (!plugin) return undefined;
  return {
    id: plugin.id,
    label: plugin.label,
    defaultWidth: plugin.defaultWidth,
    minWidth: plugin.minWidth,
    align: plugin.align,
    defaultVisible: plugin.defaultVisible,
  };
}

const HEADER_HEIGHT = 28;
const GROUP_HEADER_HEIGHT = 28;

type DetailRow =
  | { kind: "header"; key: string; group: EntryGroup; height: number }
  | {
      kind: "entry";
      key: string;
      entry: Entry;
      index: number;
      height: number;
      groupId: string | null;
    };

function indicatorFor(tab: TabState, key: SortKey): string {
  if (tab.sortKey !== key) return "";
  return tab.sortDir === "asc" ? " ↑" : " ↓";
}

function ariaSortFor(tab: TabState, key: SortKey): "ascending" | "descending" | "none" {
  if (tab.sortKey !== key) return "none";
  return tab.sortDir === "asc" ? "ascending" : "descending";
}

function measureTextWidth(text: string, fontPx = 12): number {
  if (typeof document !== "undefined") {
    try {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext?.("2d");
      if (context) {
        context.font = `${fontPx}px system-ui, sans-serif`;
        return context.measureText(text).width;
      }
    } catch {
      // jsdom fallback below
    }
  }
  return text.length * fontPx * 0.62;
}

function moveColumn(columns: ColumnConfig[], sourceId: string, targetId: string): ColumnConfig[] {
  if (sourceId === targetId) return columns;
  const sourceIndex = columns.findIndex((column) => column.id === sourceId);
  const targetIndex = columns.findIndex((column) => column.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return columns;
  const next = [...columns];
  const [moved] = next.splice(sourceIndex, 1);
  if (!moved) return columns;
  next.splice(targetIndex, 0, moved);
  return next;
}

interface RowProps {
  tabId: string;
  folderPath: string;
  entry: Entry;
  index: number;
  top: number;
  height: number;
  selected: boolean;
  active: boolean;
  cut: boolean;
  columns: ColumnConfig[];
  template: string;
  showCheckboxes: boolean;
  showExtensions: boolean;
  relativeDates: boolean;
  platform: string;
  folderSizes: Record<string, number>;
  calculateAllSizes: boolean;
  nowMs: number;
  singleClickOpen: boolean;
  onMouseDown: (event: React.MouseEvent<HTMLDivElement>, entry: Entry) => void;
  onClick: (event: React.MouseEvent<HTMLDivElement>, entry: Entry) => void;
  onAuxClick: (event: React.MouseEvent<HTMLDivElement>, entry: Entry) => void;
  onDoubleClick: (entry: Entry) => void;
}

const DetailsRow = memo(function DetailsRow({
  tabId,
  folderPath,
  entry,
  index,
  top,
  height,
  selected,
  active,
  cut,
  columns,
  template,
  showCheckboxes,
  showExtensions,
  relativeDates,
  platform,
  folderSizes,
  calculateAllSizes,
  nowMs,
  onMouseDown,
  onClick,
  onAuxClick,
  onDoubleClick,
}: RowProps) {
  const cloudStatus = useNetworkStore((state) => state.cloudStatus[entry.id]);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents lint/a11y/useSemanticElements: focusable container owns keyboard navigation; keyboard navigation lives on the container
    <div
      id={viewEntryDomId(tabId, entry.id)}
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-entry-id={entry.id}
      data-cut={cut ? "true" : undefined}
      data-testid={`entry-row-${index}`}
      {...entryDropTargetProps(entry)}
      onMouseDown={(event) => onMouseDown(event, entry)}
      onClick={(event) => onClick(event, entry)}
      onAuxClick={(event) => onAuxClick(event, entry)}
      onDoubleClick={() => onDoubleClick(entry)}
      className={`absolute left-0 top-0 grid w-full cursor-default items-center px-3 text-[length:var(--text-sm)] ${
        selected
          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
      } ${active ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`}
      style={{
        height,
        gridTemplateColumns: template,
        transform: `translateY(${top}px)`,
        contain: "layout paint style",
      }}
    >
      {columns.map((column) => {
        if (column.id === "name") {
          return (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics
            <span key={column.id} role="gridcell" className="flex min-w-0 items-center gap-2">
              {showCheckboxes ? (
                <EntryCheckbox
                  entry={entry}
                  selected={selected}
                  size={13}
                  onToggle={(target) => useBrowserStore.getState().toggleSelect(tabId, target.id)}
                />
              ) : null}
              <EntryVisual entry={entry} sizePx={16} previewEnabled={false} forceIcon />
              <span
                data-entry-label="true"
                className="truncate-1 font-medium text-[var(--text-primary)]"
                title={entry.name}
              >
                {displayNameFor(entry, showExtensions)}
              </span>
              <VcsEntryMark folderPath={folderPath} entryName={entry.name} />
              <EntryTagDots names={entry.tags} />
              {entry.link && (entry.link.broken || entry.link.loopDetected) ? (
                <span
                  data-testid="entry-link-broken"
                  title={entry.link.detail ?? t("browser.badges.brokenLink")}
                  className="shrink-0 rounded-[var(--radius-xs)] bg-[var(--danger-soft)] px-1 text-[length:10px] font-medium text-[var(--danger)]"
                >
                  {t("getInfo.shortcutBroken")}
                </span>
              ) : null}
              {entry.folderLabel ? (
                <span
                  data-testid="entry-folder-label"
                  className="shrink-0 rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                >
                  {entry.folderLabel}
                </span>
              ) : null}
              {cloudStatus?.onlineOnly ? (
                <span
                  data-testid="entry-cloud-online-column"
                  title={cloudStatus.detail ?? t("cloud.status.onlineOnly")}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-1.5 text-[length:10px] font-medium text-[var(--accent)]"
                >
                  <CloudIcon size={10} />
                  {t("cloud.status.onlineOnly")}
                </span>
              ) : null}
            </span>
          );
        }
        if (column.id === "tags" && entry.tags && entry.tags.length > 0) {
          return (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
            <span
              key={column.id}
              role="gridcell"
              className="flex min-w-0 items-center gap-1.5 px-1"
              title={entry.tags.join(", ")}
            >
              <EntryTagDots names={entry.tags} />
              <span className="truncate-1">{entry.tags.join(", ")}</span>
            </span>
          );
        }
        if (column.id === "size" && entry.kind === "folder") {
          const computed = folderSizes[entry.id];
          const pending = computed === undefined && calculateAllSizes;
          return (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
            <span
              key={column.id}
              role="gridcell"
              className="truncate-1 text-right"
              data-testid={pending ? "cell-pending" : undefined}
              title={pending ? t("browser.status.folderSizePending") : undefined}
            >
              {computed !== undefined ? formatBytes(computed) : pending ? "…" : "—"}
            </span>
          );
        }
        const pluginColumn = parsePluginColumnId(column.id);
        if (pluginColumn) {
          return (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
            <span
              key={column.id}
              role="gridcell"
              className="flex min-w-0 items-center overflow-hidden text-left"
            >
              <PluginColumnCell
                pluginId={pluginColumn.pluginId}
                providerId={pluginColumn.providerId}
                path={entry.id}
              />
            </span>
          );
        }
        const value = formatColumnValue(entry, column.id, {
          showExtensions,
          relativeDates,
          platform,
          folderSizes,
          nowMs,
        });
        return (
          // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
          <span
            key={column.id}
            role="gridcell"
            className={`truncate-1 px-1 ${columnDefinition(column.id)?.align === "right" ? "text-right" : "text-left"}`}
            title={value}
          >
            {value}
          </span>
        );
      })}
    </div>
  );
});

/** Virtualized Details table for local folders (Phase 3 item 3.08). */
export function DetailsView({
  tab,
  onRenameRequest,
}: {
  tab: TabState;
  onRenameRequest?: (entry: Entry) => void;
}) {
  const platform = useBrowserStore((state) => state.platform);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const setSort = useBrowserStore((state) => state.setSort);
  const selectOnly = useBrowserStore((state) => state.selectOnly);
  const toggleSelect = useBrowserStore((state) => state.toggleSelect);
  const selectRange = useBrowserStore((state) => state.selectRange);
  const selectByTypingMove = useBrowserStore((state) => state.moveActiveTo);
  const openEntry = useBrowserStore((state) => state.openEntry);
  const updateViewPrefs = useBrowserStore((state) => state.updateViewPrefs);
  const setGroupBy = useBrowserStore((state) => state.setGroupBy);
  const selectAllEntries = useBrowserStore((state) => state.selectAll);
  const clearSelection = useBrowserStore((state) => state.clearSelection);
  const invertSelection = useBrowserStore((state) => state.invertSelection);

  const settings = useSettingsStore((state) => state.settings);
  const pluginsCatalog = usePluginsStore((state) => state.catalog);
  const pluginDefinitions = useMemo(
    () => pluginColumnDefinitions(pluginsCatalog),
    [pluginsCatalog],
  );
  const resolveDef = (id: string) => resolveColumnDefinition(id, pluginDefinitions);
  useEffect(() => {
    void usePluginsStore.getState().loadCatalog();
  }, []);
  const keyboardPreset = settings?.general.keyboardPreset ?? "windows";
  const keybindings = settings?.extras.keybindings;
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;
  const density = settings?.appearance.density ?? "comfortable";
  const rowHeight = density === "compact" ? 24 : 28;

  const [groupingNow] = useState(() => Date.now());
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const headerViewportRef = useRef<HTMLDivElement | null>(null);
  const headerContentRef = useRef<HTMLDivElement | null>(null);
  const restoreKeyRef = useRef("");
  const [scrollTop, setScrollTop] = useState(0);

  const [resizing, setResizing] = useState<{
    id: string;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const resizingRef = useRef(resizing);
  resizingRef.current = resizing;
  const isResizing = resizing !== null;
  const { start: startPointerDrag, stop: stopPointerDrag } = useWindowPointerDrag();
  const [dragColumnId, setDragColumnId] = useState<string | null>(null);

  const visibleEntries = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );

  const rows = useMemo<DetailRow[]>(() => {
    const result: DetailRow[] = [];
    if (tab.groupBy !== "none") {
      const groups = groupEntries(visibleEntries, tab.groupBy, groupingNow);
      let index = 0;
      for (const group of groups) {
        result.push({
          kind: "header",
          key: `header-${group.id}`,
          group,
          height: GROUP_HEADER_HEIGHT,
        });
        if (tab.collapsedGroups.includes(group.id)) continue;
        for (const entry of group.entries) {
          result.push({
            kind: "entry",
            key: entry.id,
            entry,
            index,
            height: rowHeight,
            groupId: group.id,
          });
          index += 1;
        }
      }
    } else {
      visibleEntries.forEach((entry, index) => {
        result.push({
          kind: "entry",
          key: entry.id,
          entry,
          index,
          height: rowHeight,
          groupId: null,
        });
      });
    }
    return result;
  }, [visibleEntries, tab.groupBy, tab.collapsedGroups, groupingNow, rowHeight]);

  const orderedEntries = useMemo(
    () => rows.flatMap((row) => (row.kind === "entry" ? [row.entry] : [])),
    [rows],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rows[index]?.height ?? rowHeight,
    overscan: 6,
    initialRect: { width: 900, height: 600 },
  });
  const { onScroll: persistScroll } = useViewScroll(tab, "details", scrollRef);

  const columns = useMemo(
    () => normalizeColumns(tab.columns.length > 0 ? tab.columns : [], pluginDefinitions),
    [tab.columns, pluginDefinitions],
  );
  const visibleColumns = columns.filter((column) => column.visible);
  if (!visibleColumns.some((column) => column.id === "name")) {
    const nameColumn = columns.find((column) => column.id === "name");
    if (nameColumn) visibleColumns.unshift({ ...nameColumn, visible: true });
  }
  const draftWidth = resizing ? { id: resizing.id, width: resizing.width } : null;
  const effectiveColumns = visibleColumns.map((column) => ({
    ...column,
    width: draftWidth && draftWidth.id === column.id ? draftWidth.width : column.width,
  }));
  const template = effectiveColumns
    .map((column) =>
      column.id === "name" ? `minmax(${column.width}px, 1fr)` : `${column.width}px`,
    )
    .join(" ");
  const totalWidth = effectiveColumns.reduce((total, column) => total + column.width, 0);

  const scrollToId = (id: string) => {
    const rowIndex = rows.findIndex((row) => row.kind === "entry" && row.entry.id === id);
    if (rowIndex >= 0) virtualizer.scrollToIndex(rowIndex, { align: "auto" });
  };

  // Restore per-history-entry scroll position when switching history entries.
  useEffect(() => {
    const key = `${tab.id}:${tab.historyIndex}:${tab.location.path}`;
    if (restoreKeyRef.current === key) return;
    if (tab.loading && visibleEntries.length === 0) return;
    restoreKeyRef.current = key;
    const top = useBrowserStore.getState().getHistoryScroll(tab.id, tab.historyIndex);
    if (scrollRef.current) scrollRef.current.scrollTop = top;
  }, [tab.id, tab.historyIndex, tab.location.path, tab.loading, visibleEntries.length]);

  // Reveal/selection changes scroll the active row into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only re-run when the active item changes
  useEffect(() => {
    if (tab.activeId) scrollToId(tab.activeId);
  }, [tab.activeId]);

  useEffect(() => {
    if (settings?.views.keepFoldersOnTop ?? true) return;
    useBrowserStore.getState().resortTabs();
  }, [settings?.views.keepFoldersOnTop]);

  // Pointer resize lifecycle for column dividers.
  useEffect(() => {
    if (!isResizing) return;
    const handleMove = (event: PointerEvent) => {
      const current = resizingRef.current;
      if (!current) return;
      const delta = event.clientX - current.startX;
      const definition = resolveColumnDefinition(current.id, pluginDefinitions);
      const min = definition?.minWidth ?? 60;
      const width = Math.max(min, Math.min(900, Math.round(current.startWidth + delta)));
      setResizing((state) => (state ? { ...state, width } : state));
    };
    const handleUp = () => {
      setResizing((current) => {
        if (!current) return null;
        const nextColumns = columns.map((column) =>
          column.id === current.id ? { ...column, width: current.width } : column,
        );
        updateViewPrefs(tab.id, { columns: nextColumns });
        return null;
      });
    };
    startPointerDrag({ onMove: handleMove, onEnd: handleUp });
    return stopPointerDrag;
  }, [
    isResizing,
    startPointerDrag,
    stopPointerDrag,
    columns,
    tab.id,
    updateViewPrefs,
    pluginDefinitions,
  ]);

  const autoFitColumn = (columnId: string) => {
    const definition = resolveDef(columnId);
    if (!definition || parsePluginColumnId(columnId)) return;
    const values = visibleEntries.map((entry) => {
      if (columnId === "size" && entry.kind === "folder") {
        const computed = tab.folderSizes[entry.id];
        return computed === undefined ? "—" : formatBytes(computed);
      }
      return formatColumnValue(entry, columnId, {
        showExtensions,
        relativeDates: tab.relativeDates,
        platform,
        folderSizes: tab.folderSizes,
        nowMs: groupingNow,
      });
    });
    const labelWidth = measureTextWidth(columnLabel(definition), 11) + 30;
    const widest = values.reduce((max, value) => Math.max(max, measureTextWidth(value, 12)), 0);
    const iconAllowance = columnId === "name" ? 34 : 0;
    const width = Math.max(
      definition.minWidth,
      Math.min(800, Math.ceil(Math.max(labelWidth, widest + iconAllowance + 28))),
    );
    const nextColumns = columns.map((column) =>
      column.id === columnId ? { ...column, width } : column,
    );
    updateViewPrefs(tab.id, { columns: nextColumns });
  };

  const fitAllColumns = () => {
    const nextColumns = columns.map((column) => {
      if (!column.visible) return column;
      const definition = resolveDef(column.id);
      if (!definition) return column;
      const values = visibleEntries.map((entry) =>
        column.id === "size" && entry.kind === "folder"
          ? tab.folderSizes[entry.id] !== undefined
            ? formatBytes(tab.folderSizes[entry.id] ?? 0)
            : "—"
          : formatColumnValue(entry, column.id, {
              showExtensions,
              relativeDates: tab.relativeDates,
              platform,
              folderSizes: tab.folderSizes,
              nowMs: groupingNow,
            }),
      );
      const labelWidth = measureTextWidth(columnLabel(definition), 11) + 30;
      const widest = values.reduce((max, value) => Math.max(max, measureTextWidth(value, 12)), 0);
      const iconAllowance = column.id === "name" ? 34 : 0;
      const width = Math.max(
        definition.minWidth,
        Math.min(800, Math.ceil(Math.max(labelWidth, widest + iconAllowance + 28))),
      );
      return { ...column, width };
    });
    updateViewPrefs(tab.id, { columns: nextColumns });
  };

  const toggleColumn = (columnId: string) => {
    if (columnId === "name") return;
    const nextColumns = columns.map((column) =>
      column.id === columnId ? { ...column, visible: !column.visible } : column,
    );
    updateViewPrefs(tab.id, { columns: nextColumns });
  };

  const resetColumnWidths = () => {
    const nextColumns = columns.map((column) => ({
      ...column,
      width: resolveDef(column.id)?.defaultWidth ?? column.width,
    }));
    updateViewPrefs(tab.id, { columns: nextColumns });
  };

  const typeAhead = useTypeAhead(
    orderedEntries,
    (entry) => {
      selectByTypingMove(tab.id, entry.id, false);
      scrollToId(entry.id);
    },
    (entry) => displayNameFor(entry, showExtensions),
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const store = useBrowserStore.getState();
    if (resizing) return;
    const currentIndex = tab.activeId
      ? orderedEntries.findIndex((entry) => entry.id === tab.activeId)
      : -1;
    const page = Math.max(1, Math.floor(480 / rowHeight));
    const base = Math.max(currentIndex, 0);
    const moves: Record<string, number> = {
      ArrowDown: currentIndex < 0 ? 0 : base + 1,
      ArrowUp: currentIndex < 0 ? 0 : base - 1,
      PageDown: base + page,
      PageUp: base - page,
      Home: 0,
      End: orderedEntries.length - 1,
    };
    const nextIndex = moves[event.key];
    if (nextIndex !== undefined) {
      event.preventDefault();
      const target = orderedEntries[Math.max(0, Math.min(orderedEntries.length - 1, nextIndex))];
      if (target) {
        const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
        store.moveActiveTo(tab.id, target.id, event.shiftKey, focusOnly);
        scrollToId(target.id);
      }
      return;
    }
    const preset = useSettingsStore.getState().settings?.general.keyboardPreset ?? "windows";
    const keyAction = resolveKeymapAction(preset, {
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    });
    if (keyAction === "rename") {
      event.preventDefault();
      const targetId = tab.activeId ?? tab.selection[0];
      if (targetId && tab.location.provider === "local") {
        if (onRenameRequest) {
          const active = tab.entries.find((entry) => entry.id === targetId);
          if (active) onRenameRequest(active);
        } else {
          useRenameStore.getState().startRename(tab.id, targetId);
        }
      }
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
      // Open the shared row/background menu at the active row.
      event.preventDefault();
      openKeyboardContextMenu(scrollRef.current, tab.activeId ?? tab.selection[0] ?? null);
      return;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
      if (typeAhead.handleTypeAhead(event.key)) event.preventDefault();
    }
  };

  const handleRowMouseDown = (event: React.MouseEvent<HTMLDivElement>, _entry: Entry) => {
    if (event.button === 0) scrollRef.current?.focus({ preventScroll: true });
  };

  const handleRowClick = (event: React.MouseEvent<HTMLDivElement>, entry: Entry) => {
    if (event.shiftKey) {
      selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      toggleSelect(tab.id, entry.id);
      return;
    }
    selectOnly(tab.id, entry.id);
    if (singleClickOpen) void openEntry(tab.id, entry);
  };

  const handleRowDoubleClick = (entry: Entry) => {
    if (!singleClickOpen) void openEntry(tab.id, entry);
  };

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    if (headerContentRef.current) {
      headerContentRef.current.style.transform = `translateX(${-element.scrollLeft}px)`;
    }
    persistScroll(event);
    if (tab.groupBy !== "none") setScrollTop(element.scrollTop);
  };

  // Determine which group header is currently sticky while scrolling.
  const stickyGroup = useMemo(() => {
    if (tab.groupBy === "none" || rows.length === 0) return null;
    let offset = 0;
    let currentGroup: EntryGroup | null = null;
    let currentIsHeader = false;
    for (const row of rows) {
      if (scrollTop < offset + row.height) {
        currentIsHeader = row.kind === "header";
        if (row.kind === "entry" && currentGroup === null && row.groupId) {
          const found = rows.find(
            (candidate) => candidate.kind === "header" && candidate.group.id === row.groupId,
          );
          if (found && found.kind === "header") currentGroup = found.group;
        } else if (row.kind === "entry" && row.groupId) {
          const found = rows.find(
            (candidate) => candidate.kind === "header" && candidate.group.id === row.groupId,
          );
          if (found && found.kind === "header") currentGroup = found.group;
        }
        break;
      }
      offset += row.height;
      if (row.kind === "header") currentGroup = row.group;
    }
    if (!currentGroup || currentIsHeader) return null;
    return currentGroup;
  }, [rows, scrollTop, tab.groupBy]);

  const virtualRows = virtualizer.getVirtualItems();
  const activeIdSet = activeTabId === tab.id;
  const selectionSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const cutPaths = useCutPaths();
  const { marqueeOverlay, onMarqueePointerDown } = useMarqueeSelection(tab.id, scrollRef);

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          data-testid="details-view"
          role="grid"
          tabIndex={0}
          aria-label={tab.title}
          aria-rowcount={orderedEntries.length + 1}
          aria-colcount={effectiveColumns.length}
          aria-multiselectable="true"
          aria-activedescendant={
            activeIdSet && tab.activeId ? viewEntryDomId(tab.id, tab.activeId) : undefined
          }
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
          className="relative flex min-h-0 flex-1 flex-col bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <ContextMenu>
            <ContextMenuTrigger asChild>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere */}
              <div
                ref={headerViewportRef}
                onContextMenu={(event) => event.stopPropagation()}
                className="relative z-20 shrink-0 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                style={{ height: HEADER_HEIGHT }}
              >
                {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation */}
                <div
                  ref={headerContentRef}
                  role="row"
                  aria-rowindex={1}
                  className="grid h-7 items-center px-3 text-[length:var(--text-xs)] font-semibold text-[var(--text-tertiary)]"
                  style={{ gridTemplateColumns: template, minWidth: totalWidth }}
                >
                  {effectiveColumns.map((column) => {
                    const definition = resolveDef(column.id);
                    if (!definition) return null;
                    const sortKey = sortKeyForColumn(column.id);
                    const label = columnLabel(definition);
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                      <div
                        key={column.id}
                        role="columnheader"
                        aria-sort={sortKey ? ariaSortFor(tab, sortKey) : undefined}
                        draggable
                        onDragStart={(event) => {
                          setDragColumnId(column.id);
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", column.id);
                        }}
                        onDragOver={(event) => {
                          if (dragColumnId) {
                            event.preventDefault();
                            event.dataTransfer.dropEffect = "move";
                          }
                        }}
                        onDrop={(event) => {
                          event.preventDefault();
                          const sourceId = dragColumnId ?? event.dataTransfer.getData("text/plain");
                          if (sourceId && sourceId !== column.id) {
                            updateViewPrefs(tab.id, {
                              columns: moveColumn(columns, sourceId, column.id),
                            });
                          }
                          setDragColumnId(null);
                        }}
                        onDragEnd={() => setDragColumnId(null)}
                        className={`relative flex min-w-0 items-center ${
                          definition.align === "right" ? "justify-end text-right" : "text-left"
                        }`}
                      >
                        {sortKey ? (
                          <button
                            type="button"
                            draggable={false}
                            title={t("browser.details.sortByColumn", { name: label })}
                            onClick={() => setSort(tab.id, sortKey)}
                            className={`inline-flex h-6 cursor-pointer items-center rounded-[var(--radius-xs)] px-1 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
                              tab.sortKey === sortKey ? "text-[var(--text-primary)]" : ""
                            }`}
                          >
                            {label}
                            {indicatorFor(tab, sortKey)}
                          </button>
                        ) : (
                          <span className="truncate-1 px-1 uppercase tracking-wide">{label}</span>
                        )}
                        <Menu>
                          <MenuTrigger asChild>
                            <button
                              type="button"
                              draggable={false}
                              data-testid={`column-menu-${column.id}`}
                              aria-label={t("browser.details.headerMenu")}
                              title={t("browser.details.columnOptions", { name: label })}
                              onPointerDown={(event) => event.stopPropagation()}
                              onClick={(event) => event.stopPropagation()}
                              className="ml-auto flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] opacity-70 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] hover:opacity-100"
                            >
                              <ChevronDownIcon size={11} />
                            </button>
                          </MenuTrigger>
                          <MenuContent
                            className="min-w-[230px]"
                            data-testid={`column-menu-content-${column.id}`}
                          >
                            <MenuLabel>{label}</MenuLabel>
                            {sortKey ? (
                              <>
                                <MenuItem
                                  data-testid={`column-sort-asc-${column.id}`}
                                  icon={
                                    tab.sortKey === sortKey && tab.sortDir === "asc" ? (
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
                                    updateViewPrefs(tab.id, { sortKey, sortDir: "asc" })
                                  }
                                >
                                  {t("browser.details.sortAscending")}
                                </MenuItem>
                                <MenuItem
                                  data-testid={`column-sort-desc-${column.id}`}
                                  icon={
                                    tab.sortKey === sortKey && tab.sortDir === "desc" ? (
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
                                    updateViewPrefs(tab.id, { sortKey, sortDir: "desc" })
                                  }
                                >
                                  {t("browser.details.sortDescending")}
                                </MenuItem>
                                <MenuSeparator />
                              </>
                            ) : null}
                            <MenuSub>
                              <MenuSubTrigger data-testid={`column-group-${column.id}`}>
                                {t("browser.group.label")}
                              </MenuSubTrigger>
                              <MenuSubContent className="min-w-[200px]">
                                {GROUP_KEYS.map((item) => (
                                  <MenuItem
                                    key={item.key}
                                    data-testid={`column-group-${column.id}-${item.key}`}
                                    icon={
                                      tab.groupBy === item.key ? (
                                        <CheckIcon size={13} strokeWidth={2} />
                                      ) : (
                                        <span className="inline-block h-3 w-3" />
                                      )
                                    }
                                    onSelect={() => setGroupBy(tab.id, item.key)}
                                  >
                                    {t(item.labelKey)}
                                  </MenuItem>
                                ))}
                              </MenuSubContent>
                            </MenuSub>
                            <MenuSeparator />
                            <MenuItem
                              data-testid={`column-select-all-${column.id}`}
                              icon={<CheckIcon size={13} strokeWidth={2} />}
                              shortcut={configuredShortcutLabel(
                                "selectAll",
                                keyboardPreset,
                                keybindings,
                              )}
                              onSelect={() => selectAllEntries(tab.id)}
                            >
                              {t("browser.menu.selectAll")}
                            </MenuItem>
                            <MenuItem
                              data-testid={`column-select-none-${column.id}`}
                              shortcut={configuredShortcutLabel(
                                "selectNone",
                                keyboardPreset,
                                keybindings,
                              )}
                              onSelect={() => clearSelection(tab.id)}
                            >
                              {t("browser.menu.selectNone")}
                            </MenuItem>
                            <MenuItem
                              data-testid={`column-invert-selection-${column.id}`}
                              shortcut={configuredShortcutLabel(
                                "invertSelection",
                                keyboardPreset,
                                keybindings,
                              )}
                              onSelect={() => invertSelection(tab.id)}
                            >
                              {t("browser.menu.invertSelection")}
                            </MenuItem>
                            <MenuSeparator />
                            <MenuItem onSelect={() => autoFitColumn(column.id)}>
                              {t("browser.details.fitColumns")}
                            </MenuItem>
                            <MenuItem onSelect={() => resetColumnWidths()}>
                              {t("browser.details.resetColumnWidths")}
                            </MenuItem>
                            {column.id !== "name" ? (
                              <MenuItem onSelect={() => toggleColumn(column.id)}>
                                {t("browser.details.hideColumn")}
                              </MenuItem>
                            ) : null}
                          </MenuContent>
                        </Menu>
                        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={t("browser.details.resizeColumn", { name: label })}
                          data-testid={`column-resize-${column.id}`}
                          onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setResizing({
                              id: column.id,
                              startX: event.clientX,
                              startWidth: column.width,
                              width: column.width,
                            });
                          }}
                          onDoubleClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            autoFitColumn(column.id);
                          }}
                          className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-[var(--accent)] hover:opacity-60"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent data-testid="column-context-menu" className="min-w-[220px]">
              <ContextMenuItem
                icon={<CheckIcon size={14} />}
                shortcut={configuredShortcutLabel("selectAll", keyboardPreset, keybindings)}
                onSelect={() => selectAllEntries(tab.id)}
              >
                {t("browser.menu.selectAll")}
              </ContextMenuItem>
              <ContextMenuItem
                shortcut={configuredShortcutLabel("selectNone", keyboardPreset, keybindings)}
                onSelect={() => clearSelection(tab.id)}
              >
                {t("browser.menu.selectNone")}
              </ContextMenuItem>
              <ContextMenuItem
                shortcut={configuredShortcutLabel("invertSelection", keyboardPreset, keybindings)}
                onSelect={() => invertSelection(tab.id)}
              >
                {t("browser.menu.invertSelection")}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem icon={<SlidersIcon size={14} />} onSelect={() => fitAllColumns()}>
                {t("browser.details.fitColumns")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => resetColumnWidths()}>
                {t("browser.details.resetColumnWidths")}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuLabel>{t("browser.details.columnsMenu")}</ContextMenuLabel>
              {[...COLUMN_DEFINITIONS, ...pluginDefinitions].map((rawDefinition) => {
                const definition = resolveDef(rawDefinition.id);
                if (!definition) return null;
                const config = columns.find((column) => column.id === definition.id);
                const visible = definition.id === "name" ? true : (config?.visible ?? false);
                return (
                  <ContextMenuItem
                    key={definition.id}
                    disabled={definition.id === "name"}
                    data-testid={`column-chooser-${definition.id}`}
                    icon={
                      visible ? (
                        <CheckIcon size={13} strokeWidth={2} />
                      ) : (
                        <span className="h-3.5 w-3.5" />
                      )
                    }
                    onSelect={() => toggleColumn(definition.id)}
                  >
                    {columnLabel(definition)}
                  </ContextMenuItem>
                );
              })}
            </ContextMenuContent>
          </ContextMenu>

          <div className="relative min-h-0 flex-1">
            <div
              ref={scrollRef}
              onScroll={handleScroll}
              onPointerDown={(event) => {
                dragSourcePointerDown(event, tab);
                onMarqueePointerDown(event);
              }}
              {...currentDropTargetProps(tab)}
              className="scroll-area h-full overflow-auto"
            >
              <div
                className="relative"
                style={{
                  height: virtualizer.getTotalSize(),
                  minWidth: totalWidth,
                }}
              >
                {virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) return null;
                  if (row.kind === "header") {
                    const collapsed = tab.collapsedGroups.includes(row.group.id);
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                      <div
                        key={row.key}
                        role="row"
                        className="absolute left-0 top-0 flex w-full items-center border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3"
                        style={{
                          height: row.height,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                        <div role="gridcell" aria-colindex={1} className="flex">
                          <button
                            type="button"
                            aria-expanded={!collapsed}
                            data-testid={`group-header-${row.group.id}`}
                            onClick={() =>
                              useBrowserStore.getState().toggleGroupCollapsed(tab.id, row.group.id)
                            }
                            className="flex h-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            {collapsed ? (
                              <ChevronRightIcon size={12} />
                            ) : (
                              <ChevronDownIcon size={12} />
                            )}
                            <span>{row.group.label}</span>
                            <span className="font-normal text-[var(--text-tertiary)]">
                              ({row.group.entries.length})
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  }
                  const entry = row.entry;
                  return (
                    <DetailsRow
                      key={entry.id}
                      tabId={tab.id}
                      folderPath={tab.location.path}
                      entry={entry}
                      index={row.index}
                      top={virtualRow.start}
                      height={row.height}
                      selected={selectionSet.has(entry.id)}
                      active={activeIdSet && tab.activeId === entry.id}
                      cut={cutPaths.has(entry.id)}
                      columns={effectiveColumns}
                      template={template}
                      showCheckboxes={showCheckboxes}
                      showExtensions={showExtensions}
                      relativeDates={tab.relativeDates}
                      platform={platform}
                      folderSizes={tab.folderSizes}
                      calculateAllSizes={tab.calculateAllSizes}
                      nowMs={groupingNow}
                      singleClickOpen={singleClickOpen}
                      onMouseDown={handleRowMouseDown}
                      onClick={handleRowClick}
                      onAuxClick={(event, target) =>
                        handleEntryAuxClick(event, target, event.shiftKey)
                      }
                      onDoubleClick={handleRowDoubleClick}
                    />
                  );
                })}
              </div>
            </div>
            {stickyGroup ? (
              <div
                data-testid="sticky-group-header"
                className="pointer-events-none absolute left-0 right-0 top-0 z-10 flex h-7 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3"
              >
                <button
                  type="button"
                  aria-expanded={!tab.collapsedGroups.includes(stickyGroup.id)}
                  onClick={() =>
                    useBrowserStore.getState().toggleGroupCollapsed(tab.id, stickyGroup.id)
                  }
                  className="pointer-events-auto flex h-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
                >
                  <ChevronDownIcon size={12} />
                  <span>{stickyGroup.label}</span>
                  <span className="font-normal text-[var(--text-tertiary)]">
                    ({stickyGroup.entries.length})
                  </span>
                </button>
              </div>
            ) : null}
          </div>
          {typeAhead.typeAheadText ? (
            <div
              data-testid="type-ahead-overlay"
              className="pointer-events-none absolute bottom-3 right-3 z-20 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-md)]"
            >
              {typeAhead.typeAheadText}
            </div>
          ) : null}
          {marqueeOverlay}
        </div>
      </ContextMenuTrigger>
      <EntryMenuContent tab={tab} contextTarget={contextTarget} open={menuOpen} />
    </ContextMenu>
  );
}

function columnLabel(definition: UiColumnDefinition): string {
  if (definition.label) return definition.label;
  return definition.labelKey ? t(definition.labelKey) : definition.id;
}
