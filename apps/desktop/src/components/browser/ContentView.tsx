// Phase 3 Content view (item 3.06): virtualized rows with metadata lines.
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";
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
  useEntryContextMenu,
  useMarqueeSelection,
  useTypeAhead,
  useViewScroll,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import { ChevronDownIcon, ChevronRightIcon } from "@/components/icons";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui";
import { type EntryGroup, groupEntries } from "@/lib/grouping";
import type { Entry } from "@/lib/ipc/types";
import { isImeComposing } from "@/lib/keymap";
import {
  browserEntryVisible,
  displayNameFor,
  formatModified,
  secondaryInfoLines,
} from "@/lib/viewFormat";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { useSettingsStore } from "@/stores/settings";

const CONTENT_ROW_HEIGHT = 64;
const GROUP_HEADER_HEIGHT = 32;

type ContentRow =
  | { kind: "header"; key: string; height: number; group: EntryGroup }
  | { kind: "entry"; key: string; height: number; entry: Entry; index: number };

export function ContentView({ tab }: { tab: TabState }) {
  const platform = useBrowserStore((state) => state.platform);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const settings = useSettingsStore((state) => state.settings);
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;
  const [groupingNow] = useState(() => Date.now());

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { onScroll } = useViewScroll(tab, "content", scrollRef);
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);

  const visible = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );

  const rows = useMemo<ContentRow[]>(() => {
    const result: ContentRow[] = [];
    if (tab.groupBy !== "none") {
      const groups = groupEntries(visible, tab.groupBy, groupingNow);
      let index = 0;
      for (const group of groups) {
        result.push({
          kind: "header",
          key: `header-${group.id}`,
          height: GROUP_HEADER_HEIGHT,
          group,
        });
        if (tab.collapsedGroups.includes(group.id)) continue;
        for (const entry of group.entries) {
          result.push({
            kind: "entry",
            key: entry.id,
            height: CONTENT_ROW_HEIGHT,
            entry,
            index,
          });
          index += 1;
        }
      }
    } else {
      visible.forEach((entry, index) => {
        result.push({
          kind: "entry",
          key: entry.id,
          height: CONTENT_ROW_HEIGHT,
          entry,
          index,
        });
      });
    }
    return result;
  }, [visible, tab.groupBy, tab.collapsedGroups, groupingNow]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rows[index]?.height ?? CONTENT_ROW_HEIGHT,
    overscan: 6,
    initialRect: { width: 900, height: 600 },
  });

  const selectedSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const cutPaths = useCutPaths();
  const { marqueeOverlay, onMarqueePointerDown } = useMarqueeSelection(tab.id, scrollRef);

  const scrollToEntry = (id: string) => {
    const index = rows.findIndex((row) => row.kind === "entry" && row.entry.id === id);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal only when activeId changes
  useEffect(() => {
    if (tab.activeId) scrollToEntry(tab.activeId);
  }, [tab.activeId]);

  const typeAhead = useTypeAhead(
    visible,
    (entry) => {
      useBrowserStore.getState().moveActiveTo(tab.id, entry.id, false);
      scrollToEntry(entry.id);
    },
    (entry) => displayNameFor(entry, showExtensions),
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const store = useBrowserStore.getState();
    const currentIndex = tab.activeId
      ? visible.findIndex((entry) => entry.id === tab.activeId)
      : -1;
    const page = 10;
    const moves: Record<string, number> = {
      ArrowDown: currentIndex < 0 ? 0 : currentIndex + 1,
      ArrowUp: currentIndex < 0 ? 0 : currentIndex - 1,
      ArrowRight: currentIndex < 0 ? 0 : currentIndex + 1,
      ArrowLeft: currentIndex < 0 ? 0 : currentIndex - 1,
      Home: 0,
      End: visible.length - 1,
      PageDown: Math.max(0, currentIndex) + page,
      PageUp: Math.max(0, currentIndex) - page,
    };
    const nextIndex = moves[event.key];
    if (nextIndex !== undefined) {
      event.preventDefault();
      const target = visible[Math.max(0, Math.min(visible.length - 1, nextIndex))];
      if (target) {
        const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
        store.moveActiveTo(tab.id, target.id, event.shiftKey, focusOnly);
        scrollToEntry(target.id);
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
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          ref={scrollRef}
          data-testid="content-view"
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
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
              if (!row) return null;
              if (row.kind === "header") {
                const collapsed = tab.collapsedGroups.includes(row.group.id);
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                  <div
                    key={row.key}
                    role="row"
                    className="absolute left-0 top-0 flex w-full items-center px-3"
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
              const { entry } = row;
              const selected = selectedSet.has(entry.id);
              const active = activeTabId === tab.id && tab.activeId === entry.id;
              const lines = secondaryInfoLines(entry);
              return (
                // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents lint/a11y/useSemanticElements: focusable container owns keyboard navigation; keyboard navigation lives on the container
                <div
                  key={row.key}
                  id={viewEntryDomId(tab.id, entry.id)}
                  role="row"
                  aria-selected={selected}
                  data-entry-id={entry.id}
                  data-cut={cutPaths.has(entry.id) ? "true" : undefined}
                  data-testid={`content-row-${row.index}`}
                  {...entryDropTargetProps(entry)}
                  onMouseDown={(event) => {
                    if (event.button === 0) scrollRef.current?.focus({ preventScroll: true });
                  }}
                  onClick={(event) => handleEntryClick(event, entry, tab.id, singleClickOpen)}
                  onAuxClick={(event) => handleEntryAuxClick(event, entry, event.shiftKey)}
                  onDoubleClick={() => handleEntryDoubleClick(entry, tab.id, singleClickOpen)}
                  className={`absolute left-0 top-0 flex w-full cursor-default border-b border-[var(--border-subtle)] ${
                    selected
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${active ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`}
                  style={{
                    height: row.height,
                    transform: `translateY(${virtualRow.start}px)`,
                    contain: "layout paint style",
                  }}
                >
                  {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation */}
                  <div
                    role="gridcell"
                    aria-colindex={1}
                    className="flex h-full w-full items-center gap-3 px-4"
                  >
                    {showCheckboxes ? (
                      <EntryCheckbox
                        entry={entry}
                        selected={selected}
                        onToggle={(target) =>
                          useBrowserStore.getState().toggleSelect(tab.id, target.id)
                        }
                      />
                    ) : null}
                    <EntryVisual
                      entry={entry}
                      sizePx={40}
                      previewEnabled={tab.showIconPreview}
                      forceIcon
                    />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          data-entry-label="true"
                          className="truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]"
                          title={entry.name}
                        >
                          {displayNameFor(entry, showExtensions)}
                        </span>
                        <VcsEntryMark
                          folderPath={tab.location.path}
                          entryName={entry.name}
                          iconOnly
                        />
                        <EntryTagDots names={entry.tags} />
                      </span>
                      {lines.map((line) => (
                        <span
                          key={line}
                          className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
                          title={line}
                        >
                          {line}
                        </span>
                      ))}
                    </div>
                    <span className="hidden shrink-0 text-[length:var(--text-xs)] text-[var(--text-tertiary)] sm:inline">
                      {formatModified(entry.modifiedMs, tab.relativeDates)}
                    </span>
                  </div>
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
