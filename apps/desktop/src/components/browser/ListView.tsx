// Phase 3 compact List view (item 3.07): vertical columns flowing left-to-right.
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo } from "react";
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
import { EntryTagDots } from "@/components/tags/TagChecklist";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui";
import { isImeComposing } from "@/lib/keymap";
import { browserEntryVisible, displayNameFor } from "@/lib/viewFormat";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { useSettingsStore } from "@/stores/settings";

const LIST_ROW_HEIGHT = 24;
const LIST_COLUMN_WIDTH = 236;

export function ListView({ tab }: { tab: TabState }) {
  const platform = useBrowserStore((state) => state.platform);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const settings = useSettingsStore((state) => state.settings);
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;

  const [scrollRef, size] = useElementSize<HTMLDivElement>();
  const { onScroll } = useViewScroll(
    tab,
    "list",
    scrollRef as React.RefObject<HTMLElement | null>,
    "horizontal",
  );
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);

  const visible = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );

  const rowsPerColumn = Math.max(1, Math.floor((size.height - 8) / LIST_ROW_HEIGHT));
  const columnCount = Math.max(1, Math.ceil(visible.length / rowsPerColumn));

  const virtualizer = useVirtualizer({
    count: columnCount,
    horizontal: true,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LIST_COLUMN_WIDTH,
    overscan: 1,
    initialRect: { width: 900, height: 600 },
  });

  const selectedSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const cutPaths = useCutPaths();
  const { marqueeOverlay, onMarqueePointerDown } = useMarqueeSelection(tab.id, scrollRef);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const handler = (event: WheelEvent) => {
      if (!event.shiftKey || event.ctrlKey) return;
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (delta === 0) return;
      event.preventDefault();
      element.scrollLeft += delta;
    };
    element.addEventListener("wheel", handler, { passive: false });
    return () => element.removeEventListener("wheel", handler);
  }, [scrollRef]);

  const scrollToEntry = (id: string) => {
    const index = visible.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    const column = Math.floor(index / rowsPerColumn);
    virtualizer.scrollToIndex(column, { align: "auto" });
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
    const base = Math.max(currentIndex, 0);
    const moves: Record<string, number> = {
      ArrowDown: currentIndex < 0 ? 0 : base + 1,
      ArrowUp: currentIndex < 0 ? 0 : base - 1,
      ArrowRight: currentIndex < 0 ? 0 : base + rowsPerColumn,
      ArrowLeft: currentIndex < 0 ? 0 : base - rowsPerColumn,
      PageDown: base + rowsPerColumn,
      PageUp: base - rowsPerColumn,
      Home: 0,
      End: visible.length - 1,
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
        <div
          ref={scrollRef}
          data-testid="list-view"
          role="listbox"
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
          <div
            className="relative"
            style={{
              width: virtualizer.getTotalSize(),
              height: "100%",
              minHeight: visible.length > 0 ? rowsPerColumn * LIST_ROW_HEIGHT + 8 : 0,
            }}
          >
            {virtualizer.getVirtualItems().map((virtualColumn) => {
              const start = virtualColumn.index * rowsPerColumn;
              const items = visible.slice(start, start + rowsPerColumn);
              return (
                <div
                  key={virtualColumn.key}
                  className="absolute left-0 top-0 flex flex-col"
                  style={{
                    width: LIST_COLUMN_WIDTH,
                    transform: `translateX(${virtualColumn.start}px)`,
                    paddingTop: 4,
                  }}
                >
                  {items.map((entry, offset) => {
                    const index = start + offset;
                    const selected = selectedSet.has(entry.id);
                    const active = activeTabId === tab.id && tab.activeId === entry.id;
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: the focusable view container owns keyboard navigation; item clicks are pointer conveniences
                      <div
                        key={entry.id}
                        id={viewEntryDomId(tab.id, entry.id)}
                        role="option"
                        aria-selected={selected}
                        data-entry-id={entry.id}
                        data-cut={cutPaths.has(entry.id) ? "true" : undefined}
                        data-testid={`list-item-${index}`}
                        {...entryDropTargetProps(entry)}
                        onMouseDown={(event) => {
                          if (event.button === 0) scrollRef.current?.focus({ preventScroll: true });
                        }}
                        onClick={(event) => handleEntryClick(event, entry, tab.id, singleClickOpen)}
                        onAuxClick={(event) => handleEntryAuxClick(event, entry, event.shiftKey)}
                        onDoubleClick={() => handleEntryDoubleClick(entry, tab.id, singleClickOpen)}
                        className={`flex cursor-default select-none items-center gap-1.5 px-2 text-[length:var(--text-sm)] ${
                          selected
                            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        } ${active ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`}
                        style={{ height: LIST_ROW_HEIGHT }}
                      >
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
                        <span
                          data-entry-label="true"
                          className="truncate-1 font-medium text-[var(--text-primary)]"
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
                      </div>
                    );
                  })}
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
