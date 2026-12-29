// Phase 8 Gallery hub (item 8.10): unified photo/video timeline grouped by
// date buckets with virtualized thumbnail grid, source/time filters, folder
// management, multi-select, Quick Look, rotate, Show in Folder, copy path and
// drag-out.

import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { EntryCheckbox, EntryVisual } from "@/components/browser/EntryVisual";
import {
  clearSelectionOnEmptyPointerDown,
  dragSourcePointerDown,
  EntryMenuContent,
  openKeyboardContextMenu,
  useElementSize,
  useEntryContextMenu,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import {
  CopyIcon,
  FolderIcon,
  ImageIcon,
  PencilIcon,
  RefreshIcon,
  RotateLeftIcon,
  RotateRightIcon,
  SearchIcon,
  XIcon,
} from "@/components/icons";
import {
  Button,
  ContextMenu,
  ContextMenuTrigger,
  EmptyState,
  IconButton,
  Spinner,
} from "@/components/ui";
import { formatBytes, formatDate, formatNumber, t } from "@/i18n";
import type { Entry, GallerySource, TabLocation } from "@/lib/ipc/types";
import { galleryLocation, parseGallerySpec } from "@/lib/search/searchTab";
import { isRotatableImageEntry } from "@/lib/viewFormat";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { usePreviewStore } from "@/stores/preview";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";

const CARD_WIDTH = 178;
const CARD_HEIGHT = 172;
const ROW_HEIGHT = CARD_HEIGHT + 12;
const HEADER_HEIGHT = 30;

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function galleryBucket(ms: number, nowMs: number): { id: string; label: string; order: number } {
  const dayMs = 86_400_000;
  const todayStart = startOfLocalDay(nowMs);
  const itemStart = startOfLocalDay(ms);
  const deltaDays = Math.floor((todayStart - itemStart) / dayMs);
  if (deltaDays <= 0) {
    return { id: "today", label: t("galleryHub.buckets.today"), order: 0 };
  }
  if (deltaDays === 1) {
    return { id: "yesterday", label: t("galleryHub.buckets.yesterday"), order: -1 };
  }
  if (deltaDays < 7) {
    return { id: "week", label: t("galleryHub.buckets.week"), order: -2 };
  }
  if (deltaDays < 30) {
    return { id: "month", label: t("galleryHub.buckets.month"), order: -3 };
  }
  const date = new Date(ms);
  const id = `month-${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  const label = formatDate(ms, undefined, { month: "long", year: "numeric" });
  return { id, label, order: ms };
}

type GalleryRow =
  | { kind: "header"; key: string; label: string; count: number }
  | { kind: "cards"; key: string; entries: Entry[] };

function sourceLabel(source: GallerySource): string {
  if (source.isDefault) {
    return t("galleryHub.defaultSource", { name: source.label || source.path });
  }
  return source.label || source.path;
}

function applyGalleryFilters(
  tabId: string,
  spec: { sources?: string[]; recentOnly?: boolean },
): void {
  const store = useBrowserStore.getState();
  const location: TabLocation = galleryLocation({
    sources: spec.sources && spec.sources.length > 0 ? spec.sources : undefined,
    recentOnly: spec.recentOnly === true,
  });
  void store.navigate(tabId, location, { replace: true, recordRecent: false, recordSearch: false });
}

export function GalleryHub({ tab }: { tab: TabState }) {
  const refresh = useBrowserStore((state) => state.refresh);
  const openEntry = useBrowserStore((state) => state.openEntry);
  const revealInFolder = useBrowserStore((state) => state.revealInFolder);
  const copyPaths = useBrowserStore((state) => state.copyPaths);
  const moveActive = useBrowserStore((state) => state.moveActive);
  const selectOnly = useBrowserStore((state) => state.selectOnly);
  const toggleSelect = useBrowserStore((state) => state.toggleSelect);
  const selectRange = useBrowserStore((state) => state.selectRange);
  const clearSelection = useBrowserStore((state) => state.clearSelection);
  const gallerySources = useSearchStore((state) => state.gallerySources);
  const addGallerySource = useSearchStore((state) => state.addGallerySource);
  const removeGallerySource = useSearchStore((state) => state.removeGallerySource);
  const loadGallerySources = useSearchStore((state) => state.loadGallerySources);
  const settings = useSettingsStore((state) => state.settings);
  const openQuickLook = usePreviewStore((state) => state.openQuickLook);
  const rotateImage = usePreviewStore((state) => state.rotateImage);
  const rotatingPaths = usePreviewStore((state) => state.rotatingPaths);
  const quickLookEnabled = settings?.preview.quickLookEnabled !== false;
  const showCheckboxes = settings?.views.showCheckboxes ?? false;
  const [scrollRef, size] = useElementSize<HTMLDivElement>();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);
  const cutPaths = useCutPaths();
  const spec = useMemo(() => parseGallerySpec(tab.location), [tab.location]);
  const selectedSources = useMemo(() => spec.sources ?? [], [spec.sources]);
  const recentOnly = spec.recentOnly === true;
  const [manageOpen, setManageOpen] = useState(false);
  const [addPath, setAddPath] = useState("");
  const [busy, setBusy] = useState(false);

  // Ensure sources are loaded on first open.
  useEffect(() => {
    if (gallerySources.length === 0) void loadGallerySources();
  }, [gallerySources.length, loadGallerySources]);

  const nowMs = Date.now();
  const sections = useMemo(() => {
    const sorted = [...tab.entries].sort(
      (a, b) => (b.modifiedMs ?? b.createdMs ?? 0) - (a.modifiedMs ?? a.createdMs ?? 0),
    );
    const groups = new Map<
      string,
      { id: string; label: string; order: number; entries: Entry[] }
    >();
    for (const entry of sorted) {
      const ms = entry.modifiedMs ?? entry.createdMs ?? 0;
      const bucket =
        ms > 0
          ? galleryBucket(ms, nowMs)
          : { id: "unknown", label: t("galleryHub.dateUnknown"), order: 0 };
      const existing = groups.get(bucket.id);
      if (existing) existing.entries.push(entry);
      else groups.set(bucket.id, { ...bucket, entries: [entry] });
    }
    return [...groups.values()].sort((a, b) => {
      const rank = (order: number) => (order > 0 ? 1 : 0);
      if (rank(a.order) !== rank(b.order)) return rank(b.order) - rank(a.order);
      return b.order - a.order;
    });
  }, [tab.entries, nowMs]);

  const columns = Math.max(1, Math.floor((Math.max(size.width, 320) - 16) / (CARD_WIDTH + 10)));
  const rows = useMemo<GalleryRow[]>(() => {
    const out: GalleryRow[] = [];
    for (const section of sections) {
      out.push({
        kind: "header",
        key: `header:${section.id}`,
        label: section.label,
        count: section.entries.length,
      });
      for (let i = 0; i < section.entries.length; i += columns) {
        out.push({
          kind: "cards",
          key: `cards:${section.id}:${i}`,
          entries: section.entries.slice(i, i + columns),
        });
      }
    }
    return out;
  }, [sections, columns]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index]?.kind === "header" ? HEADER_HEIGHT : ROW_HEIGHT),
    overscan: 4,
    initialRect: { width: 1000, height: 640 },
  });

  const activeEntry = useMemo(() => {
    const id = tab.activeId ?? tab.selection[0] ?? null;
    if (!id) return null;
    return tab.entries.find((entry) => entry.id === id) ?? null;
  }, [tab.activeId, tab.selection, tab.entries]);

  const selectionSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const selectedEntries = useMemo(
    () =>
      selectionSet.size === 0 ? [] : tab.entries.filter((entry) => selectionSet.has(entry.id)),
    [tab.entries, selectionSet],
  );
  const rotatableSelected = Boolean(activeEntry && isRotatableImageEntry(activeEntry));
  const rotatingSelected = Boolean(activeEntry && rotatingPaths.includes(activeEntry.id));

  const toggleSource = (path: string) => {
    const next = selectedSources.includes(path)
      ? selectedSources.filter((item) => item !== path)
      : [...selectedSources, path];
    applyGalleryFilters(tab.id, { sources: next, recentOnly });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveActive(tab.id, "down", event.shiftKey);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveActive(tab.id, "up", event.shiftKey);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(tab.id, "down", event.shiftKey);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(tab.id, "up", event.shiftKey);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      moveActive(tab.id, "home", event.shiftKey);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      moveActive(tab.id, "end", event.shiftKey);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void useBrowserStore.getState().openSelected(tab.id);
      return;
    }
    if (event.key === "Escape") {
      if (tab.selection.length > 0) {
        event.preventDefault();
        clearSelection(tab.id);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      useBrowserStore.getState().selectAll(tab.id);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      void copyPaths(tab.id);
      return;
    }
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      openKeyboardContextMenu(containerRef.current, tab.activeId ?? tab.selection[0] ?? null);
    }
  };

  const addFolder = async () => {
    const path = addPath.trim();
    if (!path) return;
    setBusy(true);
    const ok = await addGallerySource(path);
    setBusy(false);
    if (ok) {
      setAddPath("");
      applyGalleryFilters(tab.id, { sources: selectedSources, recentOnly });
    }
  };

  const removeFolder = async (path: string) => {
    setBusy(true);
    const ok = await removeGallerySource(path);
    setBusy(false);
    if (ok) {
      const next = selectedSources.filter((item) => item !== path);
      applyGalleryFilters(tab.id, { sources: next, recentOnly });
    }
  };

  const loading = tab.loading;

  return (
    <div
      ref={containerRef}
      data-testid="gallery-hub"
      onPointerDown={(event) => clearSelectionOnEmptyPointerDown(event, tab.id)}
      className="flex h-full min-h-0 flex-1 flex-col bg-[var(--bg-content)]"
    >
      <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
            <ImageIcon size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">
              {t("galleryHub.title")}
            </h1>
            <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("galleryHub.subtitle")}
              {" · "}
              <span data-testid="gallery-count">
                {t("galleryHub.itemsCount", { count: formatNumber(tab.entries.length) })}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="sm"
              variant={recentOnly ? "secondary" : "ghost"}
              data-testid="gallery-recent-toggle"
              onClick={() =>
                applyGalleryFilters(tab.id, { sources: selectedSources, recentOnly: !recentOnly })
              }
            >
              {recentOnly ? t("galleryHub.recent") : t("galleryHub.allTime")}
            </Button>
            <IconButton
              size="sm"
              label={t("galleryHub.showInFolder")}
              tooltip={t("galleryHub.showInFolder")}
              data-testid="gallery-show-in-folder"
              disabled={!activeEntry}
              onClick={() => activeEntry && void revealInFolder(activeEntry.id)}
            >
              <FolderIcon size={13} />
            </IconButton>
            <IconButton
              size="sm"
              label={t("galleryHub.copyPath")}
              tooltip={t("galleryHub.copyPath")}
              data-testid="gallery-copy-path"
              disabled={!activeEntry}
              onClick={() => activeEntry && void copyPaths(tab.id, [activeEntry.id])}
            >
              <CopyIcon size={13} />
            </IconButton>
            <IconButton
              size="sm"
              label={t("preview.quickLook.open")}
              tooltip={t("preview.quickLook.open")}
              data-testid="gallery-quicklook"
              disabled={!activeEntry || !quickLookEnabled}
              onClick={() => activeEntry && openQuickLook(tab.id)}
            >
              <SearchIcon size={13} />
            </IconButton>
            <IconButton
              size="sm"
              label={t("galleryHub.rotateLeft")}
              tooltip={t("galleryHub.rotateLeft")}
              data-testid="gallery-rotate-left"
              disabled={!rotatableSelected || rotatingSelected}
              onClick={() => activeEntry && void rotateImage(activeEntry.id, "left", "overwrite")}
            >
              <RotateLeftIcon size={13} />
            </IconButton>
            <IconButton
              size="sm"
              label={t("galleryHub.rotateRight")}
              tooltip={t("galleryHub.rotateRight")}
              data-testid="gallery-rotate-right"
              disabled={!rotatableSelected || rotatingSelected}
              onClick={() => activeEntry && void rotateImage(activeEntry.id, "right", "overwrite")}
            >
              <RotateRightIcon size={13} />
            </IconButton>
            <IconButton
              size="sm"
              label={t("galleryHub.refresh")}
              tooltip={t("galleryHub.refresh")}
              data-testid="gallery-refresh"
              onClick={() => void refresh(tab.id)}
            >
              <RefreshIcon size={13} />
            </IconButton>
            <Button
              size="sm"
              variant="secondary"
              data-testid="gallery-manage-toggle"
              onClick={() => setManageOpen((open) => !open)}
            >
              <PencilIcon size={12} />
              {t("galleryHub.manageSources")}
            </Button>
          </div>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t("galleryHub.sources")}
        >
          <span className="text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
            {t("galleryHub.sources")}:
          </span>
          <button
            type="button"
            data-testid="gallery-filter-all"
            aria-pressed={selectedSources.length === 0}
            onClick={() => applyGalleryFilters(tab.id, { sources: [], recentOnly })}
            className={`h-6 cursor-pointer rounded-full border px-2.5 text-[length:var(--text-xs)] ${
              selectedSources.length === 0
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {t("galleryHub.allSources")}
          </button>
          {gallerySources.map((source, index) => {
            const active = selectedSources.includes(source.path);
            return (
              <button
                key={source.path}
                type="button"
                data-testid={`gallery-filter-source-${index}`}
                aria-pressed={active}
                title={
                  source.exists ? source.path : `${source.path} — ${t("galleryHub.sourceMissing")}`
                }
                onClick={() => toggleSource(source.path)}
                className={`flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[length:var(--text-xs)] ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                } ${source.exists ? "" : "opacity-60"}`}
              >
                {sourceLabel(source)}
                {!source.exists ? ` · ${t("galleryHub.sourceMissing")}` : ""}
              </button>
            );
          })}
        </div>
        {manageOpen ? (
          <div
            data-testid="gallery-manage"
            className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
          >
            <p className="text-[length:var(--text-xs)] font-semibold text-[var(--text-secondary)]">
              {t("galleryHub.manageSources")}
            </p>
            {gallerySources.map((source) => (
              <div
                key={source.path}
                className="flex items-center gap-2 text-[length:var(--text-xs)]"
              >
                <span
                  className="min-w-0 flex-1 truncate-1 text-[var(--text-secondary)]"
                  title={source.path}
                >
                  {sourceLabel(source)} · {source.path}
                  {source.exists ? "" : ` · ${t("galleryHub.sourceMissing")}`}
                </span>
                {!source.isDefault ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`gallery-remove-source-${source.label}`}
                    disabled={busy}
                    onClick={() => void removeFolder(source.path)}
                  >
                    <XIcon size={11} />
                    {t("galleryHub.removeSource")}
                  </Button>
                ) : null}
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                data-testid="gallery-add-path"
                value={addPath}
                onChange={(event) => setAddPath(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addFolder();
                  }
                }}
                placeholder={t("galleryHub.addFolderPlaceholder")}
                aria-label={t("galleryHub.addFolder")}
                className="h-7 min-w-[200px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
              />
              <Button
                size="sm"
                variant="secondary"
                data-testid="gallery-add-button"
                disabled={busy || !addPath.trim()}
                onClick={() => void addFolder()}
              >
                {t("galleryHub.add")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setManageOpen(false)}>
                {t("galleryHub.closeManage")}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {tab.searchError ? (
        <div
          role="alert"
          data-testid="gallery-error"
          className="flex flex-1 items-center justify-center p-6"
        >
          <EmptyState
            icon={<ImageIcon size={20} />}
            title={t("galleryHub.title")}
            description={tab.searchError}
            action={
              <Button size="sm" variant="secondary" onClick={() => void refresh(tab.id)}>
                {t("common.retry")}
              </Button>
            }
          />
        </div>
      ) : loading && tab.entries.length === 0 ? (
        <div
          role="status"
          data-testid="gallery-loading"
          className="flex flex-1 items-center justify-center gap-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
        >
          <Spinner size={15} />
          {t("galleryHub.loading")}
        </div>
      ) : tab.entries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6" data-testid="gallery-empty">
          <div className="flex max-w-[460px] flex-col items-center gap-3 text-center">
            <EmptyState
              icon={<ImageIcon size={22} />}
              title={
                selectedSources.length > 0 || recentOnly
                  ? t("galleryHub.emptyFilteredTitle")
                  : t("galleryHub.emptyTitle")
              }
              description={
                selectedSources.length > 0 || recentOnly
                  ? t("galleryHub.emptyFilteredHint")
                  : t("galleryHub.emptyHint")
              }
            />
            <div className="flex w-full items-center gap-1.5">
              <input
                data-testid="gallery-empty-add-path"
                value={addPath}
                onChange={(event) => setAddPath(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addFolder();
                  }
                }}
                placeholder={t("galleryHub.addFolderPlaceholder")}
                aria-label={t("galleryHub.addFolder")}
                className="h-[var(--control-height)] flex-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
              />
              <Button
                size="sm"
                variant="primary"
                data-testid="gallery-empty-add-button"
                disabled={busy || !addPath.trim()}
                onClick={() => void addFolder()}
              >
                {t("galleryHub.add")}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <ContextMenu onOpenChange={handleOpenChange}>
          <ContextMenuTrigger asChild>
            {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
            <div
              ref={scrollRef}
              role="grid"
              tabIndex={0}
              aria-label={t("galleryHub.title")}
              aria-multiselectable="true"
              aria-activedescendant={
                tab.activeId ? viewEntryDomId(tab.id, tab.activeId) : undefined
              }
              data-testid="gallery-grid"
              onKeyDown={handleKeyDown}
              onContextMenu={handleContextMenu}
              className="relative min-h-0 flex-1 overflow-auto p-2 focus:outline-none"
            >
              <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) return null;
                  if (row.kind === "header") {
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                      <div
                        key={row.key}
                        role="row"
                        data-testid="gallery-bucket-header"
                        className="absolute left-0 top-0 flex w-full items-center px-1"
                        style={{
                          height: HEADER_HEIGHT,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation */}
                        <div
                          role="gridcell"
                          aria-colindex={1}
                          className="flex items-center gap-2 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
                        >
                          {row.label}
                          <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 text-[length:var(--text-xs)] font-normal text-[var(--text-tertiary)]">
                            {row.count}
                          </span>
                        </div>
                      </div>
                    );
                  }
                  return (
                    // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                    <div
                      key={row.key}
                      role="row"
                      className="absolute left-0 top-0 flex w-full gap-2.5 px-1"
                      style={{
                        height: ROW_HEIGHT,
                        transform: `translateY(${virtualRow.start}px)`,
                        contentVisibility: "auto",
                      }}
                    >
                      {row.entries.map((entry) => {
                        const selected = selectionSet.has(entry.id);
                        const active = tab.activeId === entry.id;
                        const cut = cutPaths.has(entry.id);
                        const dateMs = entry.modifiedMs ?? entry.createdMs;
                        const rotatePending = rotatingPaths.includes(entry.id);
                        return (
                          // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                          <div
                            key={entry.id}
                            id={viewEntryDomId(tab.id, entry.id)}
                            role="gridcell"
                            aria-selected={selected}
                            data-entry-id={entry.id}
                            data-testid="gallery-card"
                            onPointerDown={(event) => dragSourcePointerDown(event, tab)}
                            onMouseDown={(event) => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              scrollRef.current?.focus({ preventScroll: true });
                              if (event.shiftKey)
                                selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
                              else if (event.ctrlKey || event.metaKey)
                                toggleSelect(tab.id, entry.id);
                              else selectOnly(tab.id, entry.id);
                            }}
                            onDoubleClick={() => void openEntry(tab.id, entry)}
                            className={`group relative flex cursor-default select-none flex-col gap-1 rounded-[var(--radius-lg)] border p-1.5 transition-colors ${
                              selected
                                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                : "border-transparent hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                            } ${active ? "ring-1 ring-[var(--accent)]" : ""}`}
                            style={{
                              width: CARD_WIDTH,
                              height: CARD_HEIGHT,
                              opacity: cut ? 0.55 : undefined,
                            }}
                          >
                            <div className="relative flex h-[118px] items-center justify-center overflow-hidden rounded-[var(--radius-md)] bg-[var(--bg-subtle)]">
                              {rotatePending ? (
                                <Spinner size={16} />
                              ) : (
                                <EntryVisual
                                  entry={entry}
                                  sizePx={112}
                                  previewEnabled={tab.showIconPreview}
                                />
                              )}
                              {showCheckboxes ? (
                                <span className="absolute left-1 top-1">
                                  <EntryCheckbox
                                    entry={entry}
                                    selected={selected}
                                    size={14}
                                    onToggle={(target) => toggleSelect(tab.id, target.id)}
                                  />
                                </span>
                              ) : null}
                            </div>
                            <div className="min-w-0 px-0.5">
                              <p
                                className="truncate-1 text-[length:var(--text-xs)] font-medium text-[var(--text-primary)]"
                                title={entry.name}
                              >
                                {entry.name}
                              </p>
                              <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                                {dateMs
                                  ? formatDate(dateMs, undefined, { dateStyle: "medium" })
                                  : "—"}
                                {entry.size !== undefined ? ` · ${formatBytes(entry.size)}` : ""}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </ContextMenuTrigger>
          <EntryMenuContent tab={tab} contextTarget={contextTarget} open={menuOpen} />
        </ContextMenu>
      )}
      <span data-testid="gallery-selection-count" className="sr-only">
        {selectedEntries.length}
      </span>
    </div>
  );
}
