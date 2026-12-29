// Phase 7 Quick Look overlay (item 7.04): Space toggles, arrows navigate the
// underlying folder selection with neighbor prefetch, multi-selection index
// sheet/slideshow, full-screen, metadata/actions panel, focus trap + restore.

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { EntryVisual } from "@/components/browser/EntryVisual";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MaximizeIcon,
  MinimizeIcon,
  PlayIcon,
  RotateLeftIcon,
  RotateRightIcon,
  SaveIcon,
  ShareIcon,
  StopIcon,
  XIcon,
} from "@/components/icons";
import { Button, IconButton, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { api } from "@/lib/ipc/client";
import type { Entry } from "@/lib/ipc/types";
import { archiveProviderFor, pluginActionItems, previewProviderFor } from "@/lib/plugins";
import { previewTargetForEntry, usePreviewDocument } from "@/lib/preview/usePreview";
import { sendViaNearby, shareWithOs } from "@/lib/share";
import { browserEntryVisible, formatDuration, formatFullDate } from "@/lib/viewFormat";
import { useActionsStore } from "@/stores/actions";
import {
  localLocation,
  resolveTabEntry,
  tabVisibleEntriesForView,
  useBrowserStore,
} from "@/stores/browser";
import { usePluginsStore } from "@/stores/plugins";
import { usePreviewStore } from "@/stores/preview";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { PluginProviderView } from "./PluginProviderView";
import { PreviewRenderer } from "./PreviewRenderer";

const ROTATABLE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"]);

function isRotatableEntry(entry: Entry | null): boolean {
  return Boolean(
    entry &&
      entry.kind === "file" &&
      entry.extension &&
      ROTATABLE_EXTENSIONS.has(entry.extension.toLowerCase()),
  );
}

export function QuickLook() {
  const open = usePreviewStore((state) => state.quickLookOpen);
  const fullscreen = usePreviewStore((state) => state.quickLookFullscreen);
  const slideshow = usePreviewStore((state) => state.quickLookSlideshow);
  const mode = usePreviewStore((state) => state.quickLookMode);
  const tabId = usePreviewStore((state) => state.quickLookTabId);
  const virtualEntries = usePreviewStore((state) => state.quickLookVirtualEntries);
  const virtualActiveId = usePreviewStore((state) => state.quickLookVirtualActiveId);
  const rotateUndoStack = usePreviewStore((state) => state.rotateUndoStack);
  const rotatingPaths = usePreviewStore((state) => state.rotatingPaths);
  const closeQuickLook = usePreviewStore((state) => state.closeQuickLook);
  const showQuickLookDetail = usePreviewStore((state) => state.showQuickLookDetail);
  const setQuickLookSlideshow = usePreviewStore((state) => state.setQuickLookSlideshow);
  const toggleQuickLookFullscreen = usePreviewStore((state) => state.toggleQuickLookFullscreen);
  const rotateImage = usePreviewStore((state) => state.rotateImage);
  const undoLastRotate = usePreviewStore((state) => state.undoLastRotate);
  const actionsCatalog = useActionsStore((state) => state.catalog);
  const pluginsCatalog = usePluginsStore((state) => state.catalog);
  const tab = useBrowserStore((state) => state.tabs.find((item) => item.id === tabId) ?? null);
  const platform = useBrowserStore((state) => state.platform);
  const settings = useSettingsStore((state) => state.settings);
  const showHidden = settings?.views.showHidden ?? false;
  const showProtectedOsFiles = settings?.views.showProtectedOsFiles ?? false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const slideshowInterval = Math.max(500, settings?.preview.slideshowIntervalMs ?? 3000);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const visible = useMemo(() => {
    if (virtualEntries) {
      return virtualEntries.filter((entry) =>
        browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
      );
    }
    if (!tab) return [];
    return tabVisibleEntriesForView(tab, platform).filter((entry) =>
      browserEntryVisible(entry, showHidden, showProtectedOsFiles, platform),
    );
  }, [virtualEntries, tab, showHidden, showProtectedOsFiles, platform]);

  const selectedEntries = useMemo(() => {
    if (virtualEntries) {
      return visible.filter((entry) => entry.id === virtualActiveId);
    }
    if (!tab || tab.selection.length === 0) return [];
    const selectionSet = new Set(tab.selection);
    return visible.filter((entry) => selectionSet.has(entry.id));
  }, [virtualEntries, virtualActiveId, tab, visible]);

  const currentEntry = useMemo(() => {
    if (virtualEntries) {
      const id = virtualActiveId ?? virtualEntries[0]?.id ?? null;
      if (!id) return null;
      return (
        visible.find((entry) => entry.id === id) ??
        virtualEntries.find((entry) => entry.id === id) ??
        null
      );
    }
    if (!tab) return null;
    const id = tab.activeId ?? tab.selection[0] ?? null;
    if (!id) return null;
    return (
      visible.find((entry) => entry.id === id) ??
      resolveTabEntry(tab.id, id) ??
      tab.entries.find((entry) => entry.id === id) ??
      null
    );
  }, [virtualEntries, virtualActiveId, tab, visible]);

  const showIndex = Boolean(open && mode === "index" && !slideshow && selectedEntries.length > 1);
  const showDetail = open && Boolean(currentEntry) && !showIndex;

  const target = useMemo(
    () => (currentEntry && showDetail ? previewTargetForEntry(currentEntry) : null),
    [currentEntry, showDetail],
  );
  const pluginPreviewMatch = useMemo(
    () =>
      currentEntry && currentEntry.kind === "file"
        ? previewProviderFor(pluginsCatalog, currentEntry.name)
        : null,
    [currentEntry, pluginsCatalog],
  );
  const pluginArchiveMatch = useMemo(
    () =>
      currentEntry && currentEntry.kind === "file"
        ? archiveProviderFor(pluginsCatalog, currentEntry.name)
        : null,
    [currentEntry, pluginsCatalog],
  );
  const quickLookPluginActions = pluginActionItems(pluginsCatalog);
  useEffect(() => {
    if (!actionsCatalog) void useActionsStore.getState().loadCatalog();
    if (!pluginsCatalog) void usePluginsStore.getState().loadCatalog();
  }, [actionsCatalog, pluginsCatalog]);

  const preview = usePreviewDocument("quicklook", target, {
    debounceMs: showDetail ? 50 : 0,
    enabled: open && showDetail,
  });

  // Close safely if the tab/location disappears while Quick Look is open.
  useEffect(() => {
    if (open && !tab && !virtualEntries) closeQuickLook();
  }, [open, tab, virtualEntries, closeQuickLook]);

  const tabIdRef = useRef(tabId);
  tabIdRef.current = tabId;

  const moveSelection = useCallback((delta: number) => {
    const browser = useBrowserStore.getState();
    const currentSettings = useSettingsStore.getState().settings;
    const virtual = usePreviewStore.getState().quickLookVirtualEntries;
    if (virtual) {
      const list = virtual.filter((entry) =>
        browserEntryVisible(
          entry,
          currentSettings?.views.showHidden ?? false,
          currentSettings?.views.showProtectedOsFiles ?? false,
          browser.platform,
        ),
      );
      if (list.length === 0) return;
      const activeId = usePreviewStore.getState().quickLookVirtualActiveId;
      let index = list.findIndex((entry) => entry.id === activeId);
      if (index < 0) index = delta >= 0 ? -1 : 0;
      const next = list[(index + delta + list.length) % list.length];
      if (next) usePreviewStore.getState().setQuickLookVirtualActive(next.id);
      return;
    }
    const activeTab = browser.tabs.find((item) => item.id === tabIdRef.current);
    if (!activeTab) return;
    const list = tabVisibleEntriesForView(activeTab, browser.platform).filter((entry) =>
      browserEntryVisible(
        entry,
        currentSettings?.views.showHidden ?? false,
        currentSettings?.views.showProtectedOsFiles ?? false,
        browser.platform,
      ),
    );
    if (list.length === 0) return;
    const activeId = activeTab.activeId ?? activeTab.selection[0] ?? null;
    let index = list.findIndex((entry) => entry.id === activeId);
    if (index < 0) index = delta >= 0 ? -1 : 0;
    const next = list[(index + delta + list.length) % list.length];
    if (next) {
      browser.moveActiveTo(activeTab.id, next.id, false);
    }
  }, []);

  const moveToBoundary = useCallback((edge: "first" | "last") => {
    const browser = useBrowserStore.getState();
    const currentSettings = useSettingsStore.getState().settings;
    const virtual = usePreviewStore.getState().quickLookVirtualEntries;
    if (virtual) {
      const list = virtual.filter((entry) =>
        browserEntryVisible(
          entry,
          currentSettings?.views.showHidden ?? false,
          currentSettings?.views.showProtectedOsFiles ?? false,
          browser.platform,
        ),
      );
      const next = edge === "first" ? list[0] : list[list.length - 1];
      if (next) usePreviewStore.getState().setQuickLookVirtualActive(next.id);
      return;
    }
    const activeTab = browser.tabs.find((item) => item.id === tabIdRef.current);
    if (!activeTab) return;
    const list = tabVisibleEntriesForView(activeTab, browser.platform).filter((entry) =>
      browserEntryVisible(
        entry,
        currentSettings?.views.showHidden ?? false,
        currentSettings?.views.showProtectedOsFiles ?? false,
        browser.platform,
      ),
    );
    const next = edge === "first" ? list[0] : list[list.length - 1];
    if (next) browser.moveActiveTo(activeTab.id, next.id, false);
  }, []);

  // Keyboard handling while open (AppShell defers to this handler).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const targetEl = event.target as HTMLElement | null;
      const typing = Boolean(
        targetEl &&
          (targetEl.tagName === "INPUT" ||
            targetEl.tagName === "TEXTAREA" ||
            targetEl.tagName === "SELECT" ||
            targetEl.isContentEditable),
      );
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        usePreviewStore.getState().closeQuickLook();
        return;
      }
      if (event.altKey && event.shiftKey && event.code === "Space") {
        event.preventDefault();
        event.stopPropagation();
        usePreviewStore.getState().toggleQuickLookFullscreen();
        return;
      }
      if (typing) return;
      if (event.key === " " && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const interactive = targetEl?.closest?.(
          "button, a, input, textarea, select, video, audio, [role='button']",
        );
        if (interactive) return;
        event.preventDefault();
        usePreviewStore.getState().closeQuickLook();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        moveSelection(-1);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        moveSelection(1);
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        moveToBoundary("first");
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        moveToBoundary("last");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, moveSelection, moveToBoundary]);

  // Neighbor prefetch after the current preview resolves.
  const currentIndex = currentEntry
    ? visible.findIndex((entry) => entry.id === currentEntry.id)
    : -1;
  useEffect(() => {
    if (!open || !showDetail || !currentEntry || preview.status !== "ready") return;
    if (visible.length <= 1) return;
    const timer = setTimeout(() => {
      const store = usePreviewStore.getState();
      const prev = visible[(currentIndex - 1 + visible.length) % visible.length];
      const next = visible[(currentIndex + 1) % visible.length];
      if (prev) store.prefetchPreview(previewTargetForEntry(prev));
      if (next && next.id !== prev?.id) store.prefetchPreview(previewTargetForEntry(next));
    }, 140);
    return () => clearTimeout(timer);
  }, [open, showDetail, currentEntry, preview.status, visible, currentIndex]);

  // Slideshow autoplay for images/PDF (respects the configured interval).
  useEffect(() => {
    if (!open || !slideshow || !showDetail) return;
    if (visible.length <= 1) return;
    const contentType = preview.document?.content?.type;
    if (contentType && !["image", "svg", "pdf"].includes(contentType)) return;
    const timer = setInterval(() => {
      // Skip ticks while minimized/hidden so slideshow playback costs no battery.
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      moveSelection(1);
    }, slideshowInterval);
    return () => clearInterval(timer);
  }, [
    open,
    slideshow,
    showDetail,
    visible.length,
    preview.document?.content?.type,
    slideshowInterval,
    moveSelection,
  ]);

  if (!open) return null;

  const handleOpen = () => {
    if (!currentEntry) return;
    const entry = currentEntry;
    if (virtualEntries || !tab) {
      closeQuickLook();
      if (entry.kind === "folder") {
        const browser = useBrowserStore.getState();
        const activeTabId = browser.activeTabId;
        if (activeTabId)
          void browser.navigate(activeTabId, localLocation(entry.id), { recordRecent: true });
      } else {
        void api
          .openItem(entry.id)
          .then(() => useBrowserStore.getState().refreshRecents())
          .catch(() => {});
      }
      return;
    }
    const id = tab.id;
    closeQuickLook();
    void useBrowserStore.getState().openEntry(id, entry);
  };

  const handleOpenWith = () => {
    if (currentEntry?.kind !== "file") return;
    const path = currentEntry.id;
    closeQuickLook();
    useUiStore.getState().openOpenWith(path);
  };

  const handleReveal = () => {
    if (!currentEntry) return;
    const path = currentEntry.id;
    closeQuickLook();
    void useBrowserStore.getState().revealInFolder(path);
  };

  const positionText = (() => {
    if (showIndex) {
      return t("preview.quickLook.indexPosition", {
        total: selectedEntries.length,
      });
    }
    if (visible.length === 0) return "";
    const index = Math.max(0, currentIndex);
    return t("preview.quickLook.position", { current: index + 1, total: visible.length });
  })();

  const nameForDisplay = (entry: Entry): string => {
    if (!showExtensions && entry.kind !== "folder" && entry.extension) {
      const suffix = `.${entry.extension}`;
      if (entry.name.toLowerCase().endsWith(suffix.toLowerCase())) {
        return entry.name.slice(0, -suffix.length);
      }
    }
    return entry.name;
  };

  const displayVirtual = Boolean(
    virtualEntries || (tab && currentEntry && tab.location.provider !== "local"),
  );

  const rotatable = isRotatableEntry(currentEntry);
  const isRotating = Boolean(currentEntry && rotatingPaths.includes(currentEntry.id));
  const canUndoRotate = rotateUndoStack.length > 0;
  const metaRows = preview.document?.metadata.details ?? [];

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) closeQuickLook();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-testid="quicklook-backdrop"
          className="animate-fade-in fixed inset-0 z-[var(--z-overlay)] bg-[var(--bg-scrim)]"
          onClick={() => closeQuickLook()}
        />
        <DialogPrimitive.Content
          ref={contentRef}
          data-testid="quicklook"
          data-fullscreen={fullscreen ? "true" : "false"}
          data-mode={showIndex ? "index" : "single"}
          tabIndex={-1}
          aria-label={t("preview.quickLook.title")}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current?.focus();
          }}
          className={`fixed z-[var(--z-modal)] flex flex-col overflow-hidden border border-[var(--border-strong)] bg-[var(--bg-content)] text-[var(--text-primary)] shadow-[var(--shadow-lg)] focus:outline-none ${
            fullscreen
              ? "inset-0 h-screen w-screen rounded-none"
              : "left-1/2 top-1/2 h-[min(780px,90vh)] w-[min(1180px,94vw)] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-lg)]"
          }`}
        >
          <DialogPrimitive.Title className="sr-only">
            {currentEntry?.name ?? t("preview.quickLook.title")}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {t("preview.quickLook.description")}
          </DialogPrimitive.Description>

          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-3 pr-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate-1 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {currentEntry ? nameForDisplay(currentEntry) : t("preview.quickLook.title")}
              </span>
              {positionText ? (
                <span
                  data-testid="quicklook-position"
                  aria-live="polite"
                  className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:10px] text-[var(--text-secondary)]"
                >
                  {positionText}
                </span>
              ) : null}
            </div>
            {visible.length > 1 && showDetail ? (
              <div className="flex items-center gap-0.5">
                <IconButton
                  label={t("preview.quickLook.previous")}
                  tooltip={t("preview.quickLook.previous")}
                  size="sm"
                  data-testid="quicklook-prev"
                  onClick={() => moveSelection(-1)}
                >
                  <ChevronLeftIcon size={14} />
                </IconButton>
                <IconButton
                  label={t("preview.quickLook.next")}
                  tooltip={t("preview.quickLook.next")}
                  size="sm"
                  data-testid="quicklook-next"
                  onClick={() => moveSelection(1)}
                >
                  <ChevronRightIcon size={14} />
                </IconButton>
              </div>
            ) : null}
            <IconButton
              label={
                slideshow ? t("preview.quickLook.pauseSlideshow") : t("preview.quickLook.slideshow")
              }
              tooltip={
                slideshow ? t("preview.quickLook.pauseSlideshow") : t("preview.quickLook.slideshow")
              }
              size="sm"
              active={slideshow}
              data-testid="quicklook-slideshow"
              onClick={() => setQuickLookSlideshow(!slideshow)}
            >
              {slideshow ? <StopIcon size={12} /> : <PlayIcon size={12} />}
            </IconButton>
            <IconButton
              label={
                fullscreen
                  ? t("preview.quickLook.exitFullscreen")
                  : t("preview.quickLook.fullscreen")
              }
              tooltip={
                fullscreen
                  ? t("preview.quickLook.exitFullscreen")
                  : t("preview.quickLook.fullscreen")
              }
              size="sm"
              active={fullscreen}
              data-testid="quicklook-fullscreen"
              onClick={() => toggleQuickLookFullscreen()}
            >
              {fullscreen ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
            </IconButton>
            <IconButton
              label={t("preview.quickLook.close")}
              tooltip={`${t("preview.quickLook.close")} (Esc)`}
              size="sm"
              data-testid="quicklook-close"
              onClick={() => closeQuickLook()}
            >
              <XIcon size={14} />
            </IconButton>
          </div>

          {showIndex ? (
            <div
              data-testid="quicklook-index"
              className="preview-scroll min-h-0 flex-1 bg-[var(--bg-content)] p-5"
            >
              <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3">
                {selectedEntries.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid="quicklook-index-item"
                    data-entry-id={entry.id}
                    onClick={() => {
                      if (!tab) return;
                      useBrowserStore.getState().selectOnly(tab.id, entry.id);
                      showQuickLookDetail();
                    }}
                    className="flex cursor-pointer flex-col items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-center hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  >
                    <EntryVisual entry={entry} sizePx={84} previewEnabled />
                    <span className="w-full truncate-1 text-[length:var(--text-xs)] text-[var(--text-primary)]">
                      {nameForDisplay(entry)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-content)]">
                {currentEntry && pluginPreviewMatch ? (
                  <PluginProviderView
                    kind="preview"
                    pluginId={pluginPreviewMatch.plugin.manifest.id}
                    providerId={pluginPreviewMatch.provider.id}
                    providerName={pluginPreviewMatch.provider.name}
                    path={currentEntry.id}
                  />
                ) : currentEntry && pluginArchiveMatch ? (
                  <PluginProviderView
                    kind="archive"
                    pluginId={pluginArchiveMatch.plugin.manifest.id}
                    providerId={pluginArchiveMatch.provider.id}
                    providerName={pluginArchiveMatch.provider.name}
                    path={currentEntry.id}
                  />
                ) : preview.status === "loading" || preview.status === "idle" ? (
                  <div
                    data-testid="quicklook-loading"
                    className="flex flex-1 items-center justify-center gap-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
                  >
                    <Spinner size={15} />
                    {t("common.loading")}
                  </div>
                ) : preview.status === "error" ? (
                  <div
                    data-testid="quicklook-error"
                    className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[length:var(--text-sm)] text-[var(--text-secondary)]"
                  >
                    <p>{preview.error ?? t("preview.fallback.errorHint")}</p>
                    {currentEntry ? (
                      <Button size="sm" variant="primary" onClick={handleOpen}>
                        {t("preview.actions.open")}
                      </Button>
                    ) : null}
                  </div>
                ) : preview.document ? (
                  <PreviewRenderer
                    doc={preview.document}
                    variant="overlay"
                    onOpen={currentEntry && !currentEntry.missing ? handleOpen : undefined}
                    onOpenWith={
                      currentEntry && currentEntry.kind === "file" ? handleOpenWith : undefined
                    }
                    onReveal={displayVirtual && currentEntry ? handleReveal : undefined}
                    className="h-full w-full"
                  />
                ) : null}
              </div>

              <aside
                data-testid="quicklook-panel"
                aria-label={t("preview.quickLook.details")}
                className="preview-scroll flex w-full shrink-0 flex-col gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 md:w-[260px] md:border-l md:border-t-0"
              >
                <div>
                  <p className="break-words text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {currentEntry ? nameForDisplay(currentEntry) : ""}
                  </p>
                  <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {preview.document?.metadata.kindLabel ??
                      currentEntry?.kindLabel ??
                      (currentEntry?.kind === "folder"
                        ? t("browser.kindFolder")
                        : t("browser.kindFile"))}
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid="quicklook-open"
                    disabled={!currentEntry || currentEntry.missing}
                    onClick={handleOpen}
                  >
                    {t("preview.actions.open")}
                  </Button>
                  {currentEntry?.kind === "file" ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="quicklook-open-with"
                      onClick={handleOpenWith}
                    >
                      {t("preview.actions.openWith")}
                    </Button>
                  ) : null}
                  {displayVirtual && currentEntry ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="quicklook-reveal"
                      onClick={handleReveal}
                    >
                      {t("preview.actions.showInFolder")}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="quicklook-share"
                    disabled={!currentEntry || currentEntry.missing}
                    title={t("share.shareWithOs")}
                    onClick={() => currentEntry && void shareWithOs([currentEntry.id])}
                  >
                    <ShareIcon size={13} />
                    {t("preview.actions.share")}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="quicklook-send-nearby"
                    disabled={!currentEntry || currentEntry.missing}
                    title={t("share.sendNearby")}
                    onClick={() => currentEntry && sendViaNearby([currentEntry.id])}
                  >
                    {t("share.nearbyShort")}
                  </Button>
                </div>
                {currentEntry ? (
                  <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-2">
                    <span className="text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                      {t("actions.menu")}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {quickLookPluginActions.map(({ plugin, action }) => (
                        <Button
                          key={`${plugin.manifest.id}:${action.id}`}
                          size="sm"
                          variant="secondary"
                          data-testid={`quicklook-plugin-action-${plugin.manifest.id}-${action.id}`}
                          disabled={currentEntry.missing}
                          title={action.description || plugin.manifest.name}
                          onClick={() =>
                            void usePluginsStore
                              .getState()
                              .requestRunAction(plugin.manifest.id, action.id, [currentEntry.id])
                          }
                        >
                          {action.name}
                        </Button>
                      ))}
                      {[
                        ...(actionsCatalog?.builtins ?? []),
                        ...(actionsCatalog?.actions ?? []),
                      ].map((action) => {
                        const available = "available" in action ? action.available : true;
                        return (
                          <Button
                            key={action.id}
                            size="sm"
                            variant="secondary"
                            data-testid={`quicklook-action-${action.id}`}
                            disabled={!available || currentEntry.missing}
                            title={
                              "unavailableReason" in action
                                ? (action.unavailableReason ?? undefined)
                                : undefined
                            }
                            onClick={() =>
                              void useActionsStore
                                .getState()
                                .requestRunAction(action.id, [currentEntry.id])
                            }
                          >
                            {action.name}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {rotatable ? (
                  <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-2">
                    <span className="text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                      {t("preview.actions.quickActions")}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="quicklook-rotate-left"
                        disabled={isRotating}
                        onClick={() =>
                          currentEntry && void rotateImage(currentEntry.id, "left", "overwrite")
                        }
                      >
                        <RotateLeftIcon size={13} />
                        {t("preview.actions.rotateLeft")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="quicklook-rotate-right"
                        disabled={isRotating}
                        onClick={() =>
                          currentEntry && void rotateImage(currentEntry.id, "right", "overwrite")
                        }
                      >
                        <RotateRightIcon size={13} />
                        {t("preview.actions.rotateRight")}
                      </Button>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="quicklook-save-copy"
                      disabled={isRotating}
                      onClick={() =>
                        currentEntry && void rotateImage(currentEntry.id, "right", "copy")
                      }
                    >
                      <SaveIcon size={13} />
                      {t("preview.actions.saveCopy")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="quicklook-undo-rotate"
                      disabled={!canUndoRotate}
                      onClick={() => void undoLastRotate()}
                    >
                      {t("preview.actions.undoRotate")}
                    </Button>
                  </div>
                ) : canUndoRotate ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="quicklook-undo-rotate"
                    onClick={() => void undoLastRotate()}
                  >
                    {t("preview.actions.undoRotate")}
                  </Button>
                ) : null}

                <dl
                  data-testid="quicklook-metadata"
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[length:var(--text-xs)]"
                >
                  {currentEntry?.size !== undefined && currentEntry.kind !== "folder" ? (
                    <div className="contents">
                      <dt className="text-[var(--text-tertiary)]">{t("preview.fields.size")}</dt>
                      <dd className="text-[var(--text-secondary)]">
                        {formatBytes(currentEntry.size)}
                      </dd>
                    </div>
                  ) : null}
                  {preview.document?.metadata.dimensions ? (
                    <div className="contents">
                      <dt className="text-[var(--text-tertiary)]">
                        {t("preview.fields.dimensions")}
                      </dt>
                      <dd className="text-[var(--text-secondary)]">
                        {preview.document.metadata.dimensions}
                      </dd>
                    </div>
                  ) : null}
                  {preview.document?.metadata.durationMs !== undefined ? (
                    <div className="contents">
                      <dt className="text-[var(--text-tertiary)]">
                        {t("preview.fields.duration")}
                      </dt>
                      <dd className="text-[var(--text-secondary)]">
                        {formatDuration(preview.document.metadata.durationMs)}
                      </dd>
                    </div>
                  ) : null}
                  {currentEntry?.modifiedMs !== undefined ? (
                    <div className="contents">
                      <dt className="text-[var(--text-tertiary)]">
                        {t("preview.fields.modified")}
                      </dt>
                      <dd className="text-[var(--text-secondary)]">
                        {formatFullDate(currentEntry.modifiedMs)}
                      </dd>
                    </div>
                  ) : null}
                  {preview.document?.truncated ? (
                    <div className="contents">
                      <dt className="text-[var(--text-tertiary)]">{t("preview.fields.note")}</dt>
                      <dd className="text-[var(--text-secondary)]">{t("preview.truncated")}</dd>
                    </div>
                  ) : null}
                  {metaRows.slice(0, 10).map((row) => (
                    <div key={row.label} className="contents">
                      <dt className="text-[var(--text-tertiary)]">{row.label}</dt>
                      <dd className="break-words text-[var(--text-secondary)]">{row.value}</dd>
                    </div>
                  ))}
                  <div className="contents">
                    <dt className="text-[var(--text-tertiary)]">{t("preview.fields.location")}</dt>
                    <dd className="text-selectable break-all text-[var(--text-secondary)]">
                      {currentEntry?.id ?? ""}
                    </dd>
                  </div>
                </dl>

                <p className="text-[length:10px] text-[var(--text-tertiary)]">
                  {t("preview.quickLook.shortcuts")}
                </p>
              </aside>
            </div>
          )}

          <div aria-live="polite" data-testid="quicklook-live-position" className="sr-only">
            {positionText}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
