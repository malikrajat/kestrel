// Phase 3 Gallery view (item 3.10): large preview, metadata card and a
// virtualized filmstrip. Full Quick Look rendering continues in Phase 7.
import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";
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
import {
  ImageIcon,
  MinusIcon,
  PlusIcon,
  RotateLeftIcon,
  RotateRightIcon,
  SquareIcon,
} from "@/components/icons";
import { PreviewRenderer } from "@/components/preview/PreviewRenderer";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import { Button, ContextMenu, ContextMenuTrigger, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { isImeComposing } from "@/lib/keymap";
import { previewTargetForEntry, usePreviewDocument } from "@/lib/preview/usePreview";
import {
  browserEntryVisible,
  displayNameFor,
  entryTypeLabel,
  formatDuration,
  formatFullDate,
  isRotatableImageEntry,
} from "@/lib/viewFormat";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { usePreviewStore } from "@/stores/preview";
import { useSettingsStore } from "@/stores/settings";

const FILMSTRIP_HEIGHT = 96;
const FILMSTRIP_ITEM_WIDTH = 92;

export function GalleryView({ tab }: { tab: TabState }) {
  const platform = useBrowserStore((state) => state.platform);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const settings = useSettingsStore((state) => state.settings);
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const singleClickOpen = settings?.general.singleClickOpen ?? false;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [filmstripRef] = useElementSize<HTMLDivElement>();
  const { onScroll: persistScroll } = useViewScroll(tab, "gallery", filmstripRef, "horizontal");
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);
  const quickLookEnabled = settings?.preview.quickLookEnabled !== false;
  const rotatingPaths = usePreviewStore((state) => state.rotatingPaths);
  const rotateUndoStack = usePreviewStore((state) => state.rotateUndoStack);
  const rotateImage = usePreviewStore((state) => state.rotateImage);
  const undoLastRotate = usePreviewStore((state) => state.undoLastRotate);

  const visible = useMemo(
    () =>
      tab.entries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      ),
    [tab.entries, showHidden, showProtectedOsFiles, platform],
  );

  const selected = useMemo(() => {
    const id = tab.activeId ?? tab.selection[0] ?? null;
    if (!id) return null;
    return visible.find((entry) => entry.id === id) ?? null;
  }, [tab.activeId, tab.selection, visible]);

  const previewTarget =
    selected && tab.location.provider !== "trash" && !selected.missing
      ? previewTargetForEntry(selected)
      : null;
  const preview = usePreviewDocument("gallery", previewTarget, {
    debounceMs: 100,
    enabled: Boolean(previewTarget),
  });

  const filmstripVirtualizer = useVirtualizer({
    count: visible.length,
    horizontal: true,
    getScrollElement: () => filmstripRef.current,
    estimateSize: () => FILMSTRIP_ITEM_WIDTH,
    overscan: 4,
    initialRect: { width: 900, height: FILMSTRIP_HEIGHT },
  });

  const scrollFilmstripTo = (id: string) => {
    const index = visible.findIndex((entry) => entry.id === id);
    if (index >= 0) filmstripVirtualizer.scrollToIndex(index, { align: "auto" });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal when active changes
  useEffect(() => {
    if (tab.activeId) scrollFilmstripTo(tab.activeId);
  }, [tab.activeId]);

  const typeAhead = useTypeAhead(
    visible,
    (entry) => {
      useBrowserStore.getState().moveActiveTo(tab.id, entry.id, false);
      scrollFilmstripTo(entry.id);
    },
    (entry) => displayNameFor(entry, showExtensions),
  );

  const moveToIndex = (nextIndex: number, extend: boolean, focusOnly = false) => {
    const clamped = Math.max(0, Math.min(visible.length - 1, nextIndex));
    const entry = visible[clamped];
    if (!entry) return;
    useBrowserStore.getState().moveActiveTo(tab.id, entry.id, extend, focusOnly);
    scrollFilmstripTo(entry.id);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const store = useBrowserStore.getState();
    const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
    const currentIndex = selected ? visible.findIndex((entry) => entry.id === selected.id) : -1;
    const base = Math.max(0, currentIndex);
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveToIndex(currentIndex < 0 ? 0 : base + 1, event.shiftKey, focusOnly);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveToIndex(currentIndex < 0 ? 0 : base - 1, event.shiftKey, focusOnly);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      moveToIndex(0, event.shiftKey, focusOnly);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      moveToIndex(visible.length - 1, event.shiftKey, focusOnly);
      return;
    }
    if (event.key === "PageDown") {
      event.preventDefault();
      moveToIndex(base + 5, event.shiftKey, focusOnly);
      return;
    }
    if (event.key === "PageUp") {
      event.preventDefault();
      moveToIndex(base - 5, event.shiftKey, focusOnly);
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
    if (event.ctrlKey || event.metaKey) {
      if (event.key === "=" || event.key === "+") {
        event.preventDefault();
        store.zoomView(tab.id, "in");
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        store.zoomView(tab.id, "out");
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        store.zoomView(tab.id, "reset");
        return;
      }
    }
    if (event.key === "ContextMenu" || event.key === "F10") {
      event.preventDefault();
      openKeyboardContextMenu(rootRef.current, tab.activeId ?? tab.selection[0] ?? null);
      return;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
      if (typeAhead.handleTypeAhead(event.key)) event.preventDefault();
    }
  };

  const zoom = tab.galleryZoom;
  const selectedSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const cutPaths = useCutPaths();
  const canRotate = selected ? isRotatableImageEntry(selected) : false;
  const rotatingSelected = Boolean(selected && rotatingPaths.includes(selected.id));

  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const handler = (wheelEvent: WheelEvent) => {
      if (wheelEvent.ctrlKey) {
        wheelEvent.preventDefault();
        useBrowserStore.getState().zoomView(tab.id, wheelEvent.deltaY < 0 ? "in" : "out");
        return;
      }
      if (wheelEvent.shiftKey) {
        const filmstrip = filmstripRef.current;
        if (!filmstrip) return;
        wheelEvent.preventDefault();
        filmstrip.scrollLeft += wheelEvent.deltaY || wheelEvent.deltaX;
      }
    };
    element.addEventListener("wheel", handler, { passive: false });
    return () => element.removeEventListener("wheel", handler);
  }, [filmstripRef, tab.id]);

  const renderPreview = () => {
    if (!selected) {
      return (
        <div
          data-testid="gallery-empty-preview"
          className="flex h-full flex-col items-center justify-center gap-2 text-[length:var(--text-sm)] text-[var(--text-tertiary)]"
        >
          <ImageIcon size={28} />
          <span>{t("browser.gallery.noSelection")}</span>
        </div>
      );
    }
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-4">
        <div
          data-testid="gallery-preview"
          className="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden"
        >
          {preview.status === "loading" || preview.status === "idle" ? (
            <div className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              <Spinner size={14} />
              {t("common.loading")}
            </div>
          ) : preview.status === "error" ? (
            <p
              data-testid="gallery-placeholder"
              className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
            >
              {preview.error ?? t("browser.gallery.noPreview")}
            </p>
          ) : preview.document ? (
            <PreviewRenderer
              doc={preview.document}
              variant="gallery"
              imageZoom={zoom}
              onOpen={() => void useBrowserStore.getState().openEntry(tab.id, selected)}
              className="h-full w-full"
            />
          ) : (
            <EntryVisual entry={selected} sizePx={160} previewEnabled={tab.showIconPreview} />
          )}
        </div>
        <div
          data-testid="gallery-metadata"
          className="flex max-w-[640px] flex-col items-center gap-1 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-center"
        >
          <p className="flex max-w-full flex-wrap items-center justify-center gap-1.5 break-words text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
            <span>{displayNameFor(selected, showExtensions)}</span>
            <VcsEntryMark folderPath={tab.location.path} entryName={selected.name} />
          </p>
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {entryTypeLabel(selected)}
            {selected.size !== undefined && selected.kind !== "folder"
              ? ` · ${formatBytes(selected.size)}`
              : ""}
            {selected.dimensions ? ` · ${selected.dimensions}` : ""}
            {selected.durationMs !== undefined ? ` · ${formatDuration(selected.durationMs)}` : ""}
          </p>
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {formatFullDate(selected.modifiedMs)}
          </p>
          {selected.title || selected.author || selected.album ? (
            <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {[selected.title, selected.author, selected.album].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: gallery region is a custom WAI-ARIA view container */}
        <div
          ref={rootRef}
          data-testid="gallery-view"
          data-view-root="true"
          role="region"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the focusable gallery view owns keyboard navigation
          tabIndex={0}
          aria-label={tab.title}
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
          onPointerDown={(event) => {
            dragSourcePointerDown(event, tab);
            clearSelectionOnEmptyPointerDown(event, tab.id);
          }}
          {...currentDropTargetProps(tab)}
          className="relative flex min-h-0 flex-1 flex-col bg-[var(--bg-content)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2">
            <button
              type="button"
              aria-label={t("browser.gallery.zoomOut")}
              title={t("browser.gallery.zoomOut")}
              onClick={() => useBrowserStore.getState().zoomView(tab.id, "out")}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <MinusIcon size={14} />
            </button>
            <span
              data-testid="gallery-zoom"
              className="w-11 text-center text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label={t("browser.gallery.zoomIn")}
              title={t("browser.gallery.zoomIn")}
              onClick={() => useBrowserStore.getState().zoomView(tab.id, "in")}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PlusIcon size={14} />
            </button>
            <button
              type="button"
              aria-label={t("browser.gallery.fit")}
              title={t("browser.gallery.fit")}
              onClick={() => useBrowserStore.getState().zoomView(tab.id, "reset")}
              className="flex h-7 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <SquareIcon size={12} /> {t("browser.gallery.fit")}
            </button>
            <button
              type="button"
              aria-label={t("browser.gallery.rotateLeft")}
              title={t("preview.actions.rotateLeft")}
              data-testid="gallery-rotate-left"
              disabled={!canRotate || rotatingSelected}
              onClick={() => selected && void rotateImage(selected.id, "left", "overwrite")}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            >
              <RotateLeftIcon size={14} />
            </button>
            <button
              type="button"
              aria-label={t("browser.gallery.rotateRight")}
              title={t("preview.actions.rotateRight")}
              data-testid="gallery-rotate-right"
              disabled={!canRotate || rotatingSelected}
              onClick={() => selected && void rotateImage(selected.id, "right", "overwrite")}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            >
              <RotateRightIcon size={14} />
            </button>
            {rotateUndoStack.length > 0 ? (
              <button
                type="button"
                aria-label={t("preview.actions.undoRotate")}
                title={t("preview.actions.undoRotate")}
                data-testid="gallery-undo-rotate"
                onClick={() => void undoLastRotate()}
                className="flex h-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] px-2 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {t("preview.actions.undoRotate")}
              </button>
            ) : null}
            <span className="ml-auto flex items-center gap-1.5">
              {showCheckboxes && selected ? (
                <EntryCheckbox
                  entry={selected}
                  selected={selectedSet.has(selected.id)}
                  onToggle={(target) => useBrowserStore.getState().toggleSelect(tab.id, target.id)}
                />
              ) : null}
              <Button
                size="sm"
                variant="primary"
                disabled={!selected}
                onClick={() =>
                  selected && void useBrowserStore.getState().openEntry(tab.id, selected)
                }
              >
                {t("browser.gallery.open")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="gallery-quicklook"
                disabled={!selected || !quickLookEnabled}
                title={!quickLookEnabled ? t("preview.quickLook.disabledReason") : undefined}
                onClick={() => usePreviewStore.getState().openQuickLook(tab.id)}
              >
                {t("browser.gallery.quickLook")}
              </Button>
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-hidden">{renderPreview()}</div>
            <div
              className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              style={{ height: FILMSTRIP_HEIGHT }}
            >
              <div
                ref={filmstripRef}
                data-testid="gallery-filmstrip"
                role="listbox"
                tabIndex={0}
                aria-multiselectable="true"
                aria-label={t("browser.gallery.filmstrip")}
                aria-activedescendant={
                  activeTabId === tab.id && tab.activeId
                    ? viewEntryDomId(tab.id, tab.activeId)
                    : undefined
                }
                onScroll={persistScroll}
                className="scroll-area relative h-full overflow-x-auto overflow-y-hidden"
              >
                <div
                  className="relative h-full"
                  style={{ width: filmstripVirtualizer.getTotalSize(), minWidth: "100%" }}
                >
                  {filmstripVirtualizer.getVirtualItems().map((virtualItem) => {
                    const entry = visible[virtualItem.index];
                    if (!entry) return null;
                    const isSelected = selectedSet.has(entry.id) || selected?.id === entry.id;
                    const isActive = activeTabId === tab.id && tab.activeId === entry.id;
                    return (
                      <button
                        key={entry.id}
                        id={viewEntryDomId(tab.id, entry.id)}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-entry-id={entry.id}
                        data-cut={cutPaths.has(entry.id) ? "true" : undefined}
                        data-testid={`filmstrip-item-${virtualItem.index}`}
                        {...entryDropTargetProps(entry)}
                        onAuxClick={(event) => handleEntryAuxClick(event, entry, event.shiftKey)}
                        onClick={(event) => {
                          if (event.shiftKey) {
                            useBrowserStore
                              .getState()
                              .selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
                          } else if (event.ctrlKey || event.metaKey) {
                            useBrowserStore.getState().toggleSelect(tab.id, entry.id);
                          } else {
                            useBrowserStore.getState().selectOnly(tab.id, entry.id);
                            if (singleClickOpen) {
                              void useBrowserStore.getState().openEntry(tab.id, entry);
                            }
                          }
                        }}
                        onDoubleClick={() => {
                          if (!singleClickOpen) {
                            void useBrowserStore.getState().openEntry(tab.id, entry);
                          }
                        }}
                        className={`absolute left-0 top-0 flex cursor-pointer select-none flex-col items-center gap-1 rounded-[var(--radius-md)] p-1.5 ${
                          isSelected
                            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        } ${isActive ? "ring-2 ring-inset ring-[var(--accent)]" : ""}`}
                        style={{
                          width: FILMSTRIP_ITEM_WIDTH - 6,
                          height: FILMSTRIP_HEIGHT - 10,
                          transform: `translateX(${virtualItem.start + 3}px)`,
                        }}
                        title={entry.name}
                      >
                        <EntryVisual
                          entry={entry}
                          sizePx={52}
                          previewEnabled={tab.showIconPreview}
                        />
                        <span
                          data-entry-label="true"
                          className="w-full truncate-1 text-center text-[length:10px] leading-tight"
                        >
                          {displayNameFor(entry, showExtensions)}
                        </span>
                        <EntryTagDots names={entry.tags} />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
          {typeAhead.typeAheadText ? (
            <div
              data-testid="type-ahead-overlay"
              className="pointer-events-none absolute bottom-28 right-3 z-20 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-md)]"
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
