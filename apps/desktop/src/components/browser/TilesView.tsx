// Phase 3 Tiles view (item 3.05): virtualized multi-column flow of tiles.
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useState } from "react";
import { EntryCheckbox, EntryVisual } from "@/components/browser/EntryVisual";
import { VcsEntryMark } from "@/components/browser/VcsEntryMark";
import {
  currentDropTargetProps,
  dragSourcePointerDown,
  EntryMenuContent,
  entryDropTargetProps,
  handleEntryAuxClick,
  handleEntryClick,
  handleEntryDoubleClick,
  handleSemanticViewKey,
  openKeyboardContextMenu,
  typeAheadOverlay,
  useElementSize,
  useEntryContextMenu,
  useMarqueeSelection,
  useTypeAhead,
  useViewScroll,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import { ChevronDownIcon, ChevronRightIcon } from "@/components/icons";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui";
import { t } from "@/i18n";
import { type EntryGroup, groupEntries } from "@/lib/grouping";
import type { Entry } from "@/lib/ipc/types";
import { isImeComposing } from "@/lib/keymap";
import { browserEntryVisible, displayNameFor, secondaryInfoLines } from "@/lib/viewFormat";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { useSettingsStore } from "@/stores/settings";

interface TileRow {
  key: string;
  height: number;
  kind: "header" | "entries" | "stacks";
  group?: EntryGroup;
  entries?: Entry[];
  stacks?: EntryGroup[];
  startIndex: number;
  stackStart?: number;
}

const TILE_ROW_HEIGHT = 72;
const TILE_GAP = 12;

export function TilesView({ tab }: { tab: TabState }) {
  const platform = useBrowserStore((state) => state.platform);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const settings = useSettingsStore((state) => state.settings);
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;

  const [containerRef, size] = useElementSize<HTMLDivElement>();
  const scrollRef = containerRef;
  const { onScroll } = useViewScroll(tab, "tiles", containerRef);
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);
  const [expandedStackId, setExpandedStackId] = useState<string | null>(null);
  const [activeStackIndex, setActiveStackIndex] = useState(0);
  const [groupingNow] = useState(() => Date.now());

  useEffect(() => {
    setExpandedStackId(null);
    setActiveStackIndex(0);
  }, []);

  const visible = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );
  const available = Math.max(160, size.width - 24);
  const preferred = 248;
  const columns = Math.max(1, Math.floor((available + TILE_GAP) / (preferred + TILE_GAP)));
  const cellWidth = Math.floor((available - (columns - 1) * TILE_GAP) / columns);
  const rowHeight = TILE_ROW_HEIGHT + TILE_GAP;
  const stacksActive = tab.stacks;
  const effectiveGroup = tab.groupBy === "none" ? "kind" : tab.groupBy;
  const stacks = useMemo(
    () => (stacksActive ? groupEntries(visible, effectiveGroup, groupingNow) : []),
    [stacksActive, visible, effectiveGroup, groupingNow],
  );
  const expandedStack = expandedStackId
    ? (stacks.find((stack) => stack.id === expandedStackId) ?? null)
    : null;
  const grouped = useMemo(
    () => (tab.groupBy !== "none" ? groupEntries(visible, tab.groupBy, groupingNow) : []),
    [visible, tab.groupBy, groupingNow],
  );

  const layout = useMemo(() => {
    const result: TileRow[] = [];
    if (stacksActive && !expandedStack) {
      const stackColumns = Math.max(1, columns);
      for (let start = 0; start < stacks.length; start += stackColumns) {
        result.push({
          key: `stack-row-${start}`,
          height: rowHeight,
          kind: "stacks",
          stacks: stacks.slice(start, start + stackColumns),
          startIndex: start,
          stackStart: start,
        });
      }
      return { rows: result, stackColumns };
    }
    const entries = expandedStack ? expandedStack.entries : visible;
    if (tab.groupBy !== "none" && !expandedStack && grouped.length > 0) {
      let index = 0;
      for (const group of grouped) {
        const collapsed = tab.collapsedGroups.includes(group.id);
        result.push({
          key: `header-${group.id}`,
          height: 32,
          kind: "header",
          group,
          startIndex: index,
        });
        if (!collapsed) {
          for (let start = 0; start < group.entries.length; start += columns) {
            result.push({
              key: `group-${group.id}-${start}`,
              height: rowHeight,
              kind: "entries",
              entries: group.entries.slice(start, start + columns),
              startIndex: index + start,
            });
          }
          index += group.entries.length;
        }
      }
    } else {
      for (let start = 0; start < entries.length; start += columns) {
        result.push({
          key: `row-${start}`,
          height: rowHeight,
          kind: "entries",
          entries: entries.slice(start, start + columns),
          startIndex: start,
        });
      }
    }
    return { rows: result, stackColumns: columns };
  }, [
    stacksActive,
    expandedStack,
    stacks,
    grouped,
    visible,
    tab.groupBy,
    tab.collapsedGroups,
    columns,
    rowHeight,
  ]);

  const virtualizer = useVirtualizer({
    count: layout.rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => layout.rows[index]?.height ?? rowHeight,
    overscan: 3,
    initialRect: { width: 900, height: 600 },
  });

  const displayed = expandedStack ? expandedStack.entries : visible;
  const selectedSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const cutPaths = useCutPaths();
  const { marqueeOverlay, onMarqueePointerDown } = useMarqueeSelection(tab.id, scrollRef);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const handler = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      useBrowserStore.getState().zoomView(tab.id, event.deltaY < 0 ? "in" : "out");
    };
    element.addEventListener("wheel", handler, { passive: false });
    return () => element.removeEventListener("wheel", handler);
  }, [scrollRef, tab.id]);

  const scrollToEntry = (id: string) => {
    const index = displayed.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    const rowIndex = layout.rows.findIndex(
      (row) =>
        row.kind === "entries" &&
        row.entries &&
        index >= row.startIndex &&
        index < row.startIndex + row.entries.length,
    );
    if (rowIndex >= 0) virtualizer.scrollToIndex(rowIndex, { align: "auto" });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal only when activeId changes
  useEffect(() => {
    if (tab.activeId) scrollToEntry(tab.activeId);
  }, [tab.activeId]);

  const typeAhead = useTypeAhead(
    displayed,
    (entry) => {
      useBrowserStore.getState().moveActiveTo(tab.id, entry.id, false);
      scrollToEntry(entry.id);
    },
    (entry) => displayNameFor(entry, showExtensions),
  );

  const moveByIndex = (index: number, extend: boolean, focusOnly = false) => {
    const clamped = Math.max(0, Math.min(displayed.length - 1, index));
    const target = displayed[clamped];
    if (!target) return;
    useBrowserStore.getState().moveActiveTo(tab.id, target.id, extend, focusOnly);
    scrollToEntry(target.id);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const store = useBrowserStore.getState();
    if (stacksActive && !expandedStack) {
      if (stacks.length > 0) {
        let next = activeStackIndex;
        if (event.key === "ArrowRight") next = Math.min(stacks.length - 1, activeStackIndex + 1);
        else if (event.key === "ArrowLeft") next = Math.max(0, activeStackIndex - 1);
        else if (event.key === "ArrowDown")
          next = Math.min(stacks.length - 1, activeStackIndex + layout.stackColumns);
        else if (event.key === "ArrowUp")
          next = Math.max(0, activeStackIndex - layout.stackColumns);
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = stacks.length - 1;
        else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          const stack = stacks[activeStackIndex];
          if (stack) setExpandedStackId(stack.id);
          return;
        }
        if (next !== activeStackIndex) {
          event.preventDefault();
          setActiveStackIndex(next);
          virtualizer.scrollToIndex(Math.floor(next / layout.stackColumns), { align: "auto" });
          return;
        }
      }
    }
    if (expandedStack && (event.key === "Escape" || event.key === "Backspace")) {
      event.preventDefault();
      setExpandedStackId(null);
      return;
    }
    const currentIndex = tab.activeId
      ? displayed.findIndex((entry) => entry.id === tab.activeId)
      : -1;
    const pageRows = Math.max(1, Math.floor(size.height / TILE_ROW_HEIGHT));
    const moves: Record<string, number> = {
      ArrowRight: currentIndex < 0 ? 0 : currentIndex + 1,
      ArrowLeft: currentIndex < 0 ? 0 : currentIndex - 1,
      ArrowDown: currentIndex < 0 ? 0 : currentIndex + columns,
      ArrowUp: currentIndex < 0 ? 0 : currentIndex - columns,
      Home: 0,
      End: displayed.length - 1,
      PageDown: Math.max(currentIndex, 0) + columns * pageRows,
      PageUp: Math.max(currentIndex, 0) - columns * pageRows,
    };
    const next = moves[event.key];
    if (next !== undefined) {
      event.preventDefault();
      const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
      moveByIndex(next, event.shiftKey, focusOnly);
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

  const renderTile = (entry: Entry, index: number) => {
    const selected = selectedSet.has(entry.id);
    const active = activeTabId === tab.id && tab.activeId === entry.id;
    const lines = secondaryInfoLines(entry);
    return (
      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents lint/a11y/useSemanticElements: focusable container owns keyboard navigation; keyboard navigation lives on the container
      <div
        key={entry.id}
        id={viewEntryDomId(tab.id, entry.id)}
        role="gridcell"
        aria-selected={selected}
        data-entry-id={entry.id}
        data-cut={cutPaths.has(entry.id) ? "true" : undefined}
        data-testid={`tile-item-${index}`}
        {...entryDropTargetProps(entry)}
        onMouseDown={(event) => {
          if (event.button === 0) scrollRef.current?.focus({ preventScroll: true });
        }}
        onClick={(event) => handleEntryClick(event, entry, tab.id, singleClickOpen)}
        onAuxClick={(event) => handleEntryAuxClick(event, entry, event.shiftKey)}
        onDoubleClick={() => handleEntryDoubleClick(entry, tab.id, singleClickOpen)}
        className={`relative flex cursor-default select-none items-center gap-2.5 rounded-[var(--radius-md)] p-2 ${
          selected
            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        } ${active ? "ring-2 ring-inset ring-[var(--accent)]" : ""}`}
        style={{ width: cellWidth, height: TILE_ROW_HEIGHT - 2 }}
      >
        <div className="relative flex shrink-0 items-center justify-center">
          <EntryVisual entry={entry} sizePx={48} previewEnabled={tab.showIconPreview} />
          {showCheckboxes ? (
            <span className="absolute -left-1 -top-1">
              <EntryCheckbox
                entry={entry}
                selected={selected}
                onToggle={(target) => useBrowserStore.getState().toggleSelect(tab.id, target.id)}
              />
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              data-entry-label="true"
              className="truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]"
              title={entry.name}
            >
              {displayNameFor(entry, showExtensions)}
            </span>
            <VcsEntryMark folderPath={tab.location.path} entryName={entry.name} iconOnly />
            <EntryTagDots names={entry.tags} />
          </span>
          {lines.slice(0, 2).map((line) => (
            <span
              key={line}
              className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
              title={line}
            >
              {line}
            </span>
          ))}
        </div>
      </div>
    );
  };

  const renderStackCard = (stack: EntryGroup, index: number) => {
    const active = index === activeStackIndex;
    const previews = stack.entries.slice(0, 3);
    return (
      // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
      <button
        key={stack.id}
        type="button"
        role="gridcell"
        aria-selected={active}
        aria-label={t("browser.stacks.expandStack", { label: stack.label })}
        data-testid={`stack-${stack.id}`}
        onClick={() => setExpandedStackId(stack.id)}
        onFocus={() => setActiveStackIndex(index)}
        className={`relative flex cursor-pointer items-center gap-3 rounded-[var(--radius-md)] p-2 text-left hover:bg-[var(--bg-hover)] ${
          active ? "ring-2 ring-inset ring-[var(--accent)]" : ""
        }`}
        style={{ width: cellWidth, height: TILE_ROW_HEIGHT - 2 }}
      >
        <span className="relative flex h-12 w-12 shrink-0 items-center justify-center">
          {previews.map((entry, previewIndex) => (
            <span
              key={entry.id}
              className="absolute motion-safe:transition-transform"
              style={{
                transform: `translate(${previewIndex * 4 - 4}px, ${previewIndex * -2}px)`,
                zIndex: previewIndex,
              }}
            >
              <EntryVisual entry={entry} sizePx={34} previewEnabled={tab.showIconPreview} />
            </span>
          ))}
          <span
            data-testid="stack-count"
            className="absolute -right-1 -top-1 z-10 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[length:10px] font-bold text-[var(--accent-on)]"
          >
            {stack.entries.length}
          </span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
            {stack.label}
          </span>
          <span className="block text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("browser.status.items", { count: stack.entries.length })}
          </span>
        </span>
      </button>
    );
  };

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          ref={scrollRef}
          data-testid="tiles-view"
          role="grid"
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
            dragSourcePointerDown(event, tab);
            onMarqueePointerDown(event);
          }}
          {...currentDropTargetProps(tab)}
          className="scroll-area relative min-h-0 flex-1 overflow-auto bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          {expandedStack ? (
            <div className="flex h-8 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[length:var(--text-sm)]">
              <button
                type="button"
                onClick={() => setExpandedStackId(null)}
                className="cursor-pointer rounded-[var(--radius-xs)] px-1.5 py-0.5 font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
              >
                ← {t("browser.stacks.backToStacks")}
              </button>
              <span className="font-semibold text-[var(--text-primary)]">
                {expandedStack.label}
              </span>
              <span className="text-[var(--text-tertiary)]">({expandedStack.entries.length})</span>
            </div>
          ) : null}
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() + 12 }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = layout.rows[virtualRow.index];
              if (!row) return null;
              if (row.kind === "header" && row.group) {
                const collapsed = tab.collapsedGroups.includes(row.group.id);
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                  <div
                    key={row.key}
                    role="row"
                    className="absolute left-0 top-0 flex w-full items-center px-3"
                    style={{
                      height: row.height,
                      transform: `translateY(${virtualRow.start + 4}px)`,
                    }}
                  >
                    {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                    <div role="gridcell" aria-colindex={1} className="flex">
                      <button
                        type="button"
                        aria-expanded={!collapsed}
                        data-testid={`group-header-${row.group.id}`}
                        onClick={() =>
                          useBrowserStore
                            .getState()
                            .toggleGroupCollapsed(tab.id, row.group?.id ?? "")
                        }
                        className="flex h-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        {collapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                        <span>{row.group.label}</span>
                        <span className="font-normal text-[var(--text-tertiary)]">
                          ({row.group.entries.length})
                        </span>
                      </button>
                    </div>
                  </div>
                );
              }
              if (row.kind === "stacks" && row.stacks) {
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                  <div
                    key={row.key}
                    role="row"
                    className="absolute left-0 top-0 flex items-start"
                    style={{
                      height: row.height,
                      paddingLeft: 12,
                      gap: TILE_GAP,
                      transform: `translateY(${virtualRow.start + 4}px)`,
                    }}
                  >
                    {row.stacks.map((stack, index) =>
                      renderStackCard(stack, (row.stackStart ?? 0) + index),
                    )}
                  </div>
                );
              }
              if (!row.entries) return null;
              return (
                // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                <div
                  key={row.key}
                  role="row"
                  className="absolute left-0 top-0 flex items-start"
                  style={{
                    height: row.height,
                    paddingLeft: 12,
                    gap: TILE_GAP,
                    transform: `translateY(${virtualRow.start + 4}px)`,
                  }}
                >
                  {row.entries.map((entry, index) => renderTile(entry, row.startIndex + index))}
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
