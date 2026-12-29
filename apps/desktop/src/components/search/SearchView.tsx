// Phase 8 search results / Smart Folder view: virtualized Details-style list
// with matched snippet column, filter chips + filter builder, sort/group,
// progress/cancel, empty/error states and live Smart Folder metadata.

import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EntryVisual } from "@/components/browser/EntryVisual";
import {
  clearSelectionOnEmptyPointerDown,
  EntryMenuContent,
  handleSemanticViewKey,
  openKeyboardContextMenu,
  useElementSize,
  useEntryContextMenu,
  viewEntryDomId,
} from "@/components/browser/viewShared";
import {
  AlertTriangleIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  SaveIcon,
  SearchIcon,
  XIcon,
} from "@/components/icons";
import { EntryTagDots } from "@/components/tags/TagChecklist";
import {
  Button,
  ContextMenu,
  ContextMenuTrigger,
  EmptyState,
  IconButton,
  Spinner,
} from "@/components/ui";
import { formatBytes, formatNumber, formatRelativeTime, type MessageKey, t } from "@/i18n";
import type { Entry, GroupKey } from "@/lib/ipc/types";
import {
  appendToken,
  buildFilterToken,
  highlightParts,
  queryChips,
  removeChip,
  validateQuery,
} from "@/lib/search/query";
import { parseSearchSpec, type SearchTabSpec, scopeLabelFor } from "@/lib/search/searchTab";
import { type SortKey, sortEntries } from "@/lib/sorting";
import { displayNameFor, entryTypeLabel, formatModified } from "@/lib/viewFormat";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useCutPaths } from "@/stores/clipboard";
import { usePreviewStore } from "@/stores/preview";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";

type SearchRow =
  | { kind: "group"; key: string; label: string }
  | { kind: "entry"; key: string; entry: Entry; index: number; groupId: string };

const FILTER_FIELDS = [
  { value: "term", labelKey: "search.chips.term", hintKey: "search.placeholder" },
  { value: "kind", labelKey: "search.filters.kind", hintKey: "search.chips.kindHint" },
  { value: "ext", labelKey: "search.filters.ext", hintKey: "search.chips.extHint" },
  { value: "tag", labelKey: "search.filters.tag", hintKey: "search.placeholder" },
  { value: "size", labelKey: "search.filters.size", hintKey: "search.chips.sizeHint" },
  { value: "modified", labelKey: "search.filters.modified", hintKey: "search.chips.dateHint" },
  { value: "created", labelKey: "search.filters.created", hintKey: "search.chips.dateHint" },
  { value: "name", labelKey: "search.filters.name", hintKey: "search.placeholder" },
  { value: "content", labelKey: "search.filters.content", hintKey: "search.placeholder" },
  { value: "comment", labelKey: "search.filters.comment", hintKey: "search.placeholder" },
  { value: "folder", labelKey: "search.filters.folder", hintKey: "search.placeholder" },
  { value: "path", labelKey: "search.filters.path", hintKey: "search.placeholder" },
] as const;

const SORT_OPTIONS: Array<{ value: SortKey; labelKey: MessageKey }> = [
  { value: "name", labelKey: "browser.sort.name" },
  { value: "path", labelKey: "browser.sort.path" },
  { value: "modified", labelKey: "browser.sort.modified" },
  { value: "created", labelKey: "browser.sort.created" },
  { value: "size", labelKey: "browser.sort.size" },
  { value: "kind", labelKey: "browser.sort.kind" },
  { value: "tags", labelKey: "browser.sort.tags" },
];

function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  const parts = highlightParts(text, terms);
  return (
    <>
      {parts.map((part, index) =>
        part.match ? (
          <mark
            // biome-ignore lint/suspicious/noArrayIndexKey: parts are derived from static text order
            key={index}
            data-testid="search-highlight"
            className="rounded-[2px] bg-[var(--accent-soft)] px-0.5 text-[var(--text-primary)]"
          >
            {part.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are derived from static text order
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function SearchView({ tab }: { tab: TabState }) {
  const home = useBrowserStore((state) => state.home);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const openEntry = useBrowserStore((state) => state.openEntry);
  const moveActive = useBrowserStore((state) => state.moveActive);
  const updateViewPrefs = useBrowserStore((state) => state.updateViewPrefs);
  const setGroupBy = useBrowserStore((state) => state.setGroupBy);
  const updateSearchTab = useBrowserStore((state) => state.updateSearchTab);
  const stopLoading = useBrowserStore((state) => state.stopLoading);
  const revealInFolder = useBrowserStore((state) => state.revealInFolder);
  const refresh = useBrowserStore((state) => state.refresh);
  const settings = useSettingsStore((state) => state.settings);
  const smartFolders = useSearchStore((state) => state.smartFolders);
  const searchProgress = useSearchStore((state) =>
    tab.requestId ? state.searchProgress[tab.requestId] : undefined,
  );
  const smartFolder = useMemo(
    () =>
      tab.location.provider === "smart-folder"
        ? (smartFolders.find((folder) => folder.id === tab.location.path) ?? null)
        : null,
    [tab.location, smartFolders],
  );
  const openSmartFolderEditor = useUiStore((state) => state.openSmartFolderEditor);
  const openQuickLook = usePreviewStore((state) => state.openQuickLook);
  const quickLookEnabled = settings?.preview.quickLookEnabled !== false;
  const showExtensions = settings?.views.showExtensions ?? true;
  const relativeDates = settings?.views.relativeDates ?? true;
  const rowHeight = settings?.appearance.density === "compact" ? 26 : 30;
  const [scrollRef, elementSize] = useElementSize<HTMLDivElement>();
  const [addFilterOpen, setAddFilterOpen] = useState(false);
  const [filterField, setFilterField] = useState<string>("kind");
  const [filterValue, setFilterValue] = useState("");
  const [filterError, setFilterError] = useState<string | null>(null);
  const { contextTarget, handleContextMenu, menuOpen, handleOpenChange } = useEntryContextMenu(tab);
  const cutPaths = useCutPaths();
  const selectionSet = useMemo(() => new Set(tab.selection), [tab.selection]);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const spec: SearchTabSpec | null = useMemo(() => {
    if (tab.location.provider === "search") return parseSearchSpec(tab.location);
    if (tab.location.provider === "smart-folder" && smartFolder) {
      const scopes = smartFolder.scopes ?? [];
      const allIndexed =
        scopes.length === 0 || scopes.includes("*") || scopes.includes("all-indexed");
      return {
        q: smartFolder.query,
        scopeKind: allIndexed ? "all-indexed" : "custom",
        roots: allIndexed ? [] : scopes.map((path) => ({ path, recursive: true })),
        allIndexed,
        matchMode: smartFolder.matchMode === "any" ? "any" : "all",
      };
    }
    return null;
  }, [tab.location, smartFolder]);

  const rawQuery = spec?.q ?? "";
  const matchMode = spec?.matchMode ?? "all";
  const isSmart = tab.location.provider === "smart-folder";
  const queryError = rawQuery.trim()
    ? validateQuery(rawQuery, matchMode === "any" ? "or" : "and")
    : null;
  const highlightTerms = useMemo(() => {
    if (tab.searchHighlight.length > 0) return tab.searchHighlight;
    return queryChips(rawQuery)
      .filter(
        (chip) =>
          chip.field === null || ["name", "content", "comment", "term"].includes(chip.field),
      )
      .map((chip) => chip.value)
      .filter(Boolean);
  }, [tab.searchHighlight, rawQuery]);

  const applyQuery = useCallback(
    (nextQuery: string) => {
      if (!spec || tab.location.provider !== "search") return;
      if (!activeTabId) return;
      void updateSearchTab(activeTabId, { ...spec, q: nextQuery }, { recordSearch: true });
    },
    [spec, tab.location.provider, activeTabId, updateSearchTab],
  );

  const nowMs = Date.now();
  const rows = useMemo<SearchRow[]>(() => {
    const sorted = sortEntries(tab.entries, tab.sortKey, tab.sortDir, false);
    const groupBy: GroupKey = tab.groupBy;
    if (groupBy !== "kind" && groupBy !== "location") {
      return sorted.map((entry, index) => ({
        kind: "entry" as const,
        key: `entry:${entry.id}`,
        entry,
        index,
        groupId: "all",
      }));
    }
    const groups = new Map<string, Entry[]>();
    for (const entry of sorted) {
      const label =
        groupBy === "kind"
          ? entryTypeLabel(entry)
          : entry.location.provider === "local"
            ? entry.location.path
            : entry.id.split(/[\\/]/).slice(0, -1).join("/");
      const list = groups.get(label);
      if (list) list.push(entry);
      else groups.set(label, [entry]);
    }
    const out: SearchRow[] = [];
    for (const label of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
      out.push({ kind: "group", key: `group:${label}`, label });
      for (const entry of groups.get(label) ?? []) {
        out.push({
          kind: "entry",
          key: `entry:${entry.id}`,
          entry,
          index: out.length,
          groupId: label,
        });
      }
    }
    return out;
  }, [tab.entries, tab.sortKey, tab.sortDir, tab.groupBy]);

  const rowIndexById = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, index) => {
      if (row.kind === "entry") map.set(row.entry.id, index);
    });
    return map;
  }, [rows]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index]?.kind === "group" ? 26 : rowHeight),
    overscan: 12,
    initialRect: { width: 1100, height: 600 },
  });

  // Keep active row visible.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when active row changes
  useEffect(() => {
    if (!tab.activeId) return;
    const index = rowIndexById.get(tab.activeId);
    if (index !== undefined) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [tab.activeId, rowIndexById]);

  const moveAndScroll = useCallback(
    (move: "up" | "down" | "home" | "end" | "pageup" | "pagedown", extend: boolean) => {
      const nextId = moveActive(tab.id, move, extend);
      if (!nextId) return;
      const index = rowIndexById.get(nextId);
      if (index !== undefined) {
        virtualizer.scrollToIndex(index, { align: "auto" });
      }
    },
    [moveActive, tab.id, rowIndexById, virtualizer],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const store = useBrowserStore.getState();
    const focusOnly = (event.ctrlKey || event.metaKey) && !event.shiftKey;
    const activeIndex = tab.activeId ? (rowIndexById.get(tab.activeId) ?? -1) : -1;
    const entryIdAt = (index: number) =>
      tab.entries[Math.min(tab.entries.length - 1, Math.max(0, index))]?.id;
    const page = Math.max(1, Math.floor(elementSize.height / rowHeight) - 1);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (event.shiftKey || focusOnly) {
        const next = entryIdAt(activeIndex + 1);
        if (next) store.moveActiveTo(tab.id, next, event.shiftKey, focusOnly);
      } else {
        moveAndScroll("down", false);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (event.shiftKey || focusOnly) {
        const next = entryIdAt(activeIndex < 0 ? 0 : activeIndex - 1);
        if (next) store.moveActiveTo(tab.id, next, event.shiftKey, focusOnly);
      } else {
        moveAndScroll("up", false);
      }
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      moveAndScroll("home", event.shiftKey);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      moveAndScroll("end", event.shiftKey);
      return;
    }
    if (event.key === "PageDown") {
      event.preventDefault();
      for (let i = 0; i < page; i += 1) moveAndScroll("down", event.shiftKey);
      return;
    }
    if (event.key === "PageUp") {
      event.preventDefault();
      for (let i = 0; i < page; i += 1) moveAndScroll("up", event.shiftKey);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void store.openSelected(tab.id);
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
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      openKeyboardContextMenu(containerRef.current, tab.activeId ?? tab.selection[0] ?? null);
    }
  };

  const smartMissing =
    isSmart && !smartFolder && !tab.loading && !tab.searchError
      ? t("search.errors.smartFolderMissing")
      : null;
  const effectiveError = tab.searchError ?? smartMissing ?? (queryError ? queryError : null);
  const hasQuery = rawQuery.trim().length > 0;
  const loading = tab.loading;
  const showEmptyPrompt = !effectiveError && !loading && !hasQuery;
  const showNoResults = !effectiveError && !loading && hasQuery && tab.entries.length === 0;
  const meta = tab.searchMeta;
  const chips = useMemo(() => queryChips(rawQuery), [rawQuery]);
  const activeEntry = useMemo(() => {
    const id = tab.activeId ?? tab.selection[0] ?? null;
    if (!id) return null;
    return tab.entries.find((entry) => entry.id === id) ?? null;
  }, [tab.activeId, tab.selection, tab.entries]);

  const scopeText = useMemo(() => {
    if (isSmart) {
      const scopes = smartFolder?.scopes ?? [];
      if (scopes.length === 0 || scopes.includes("*") || scopes.includes("all-indexed")) {
        return t("search.scope.allIndexed");
      }
      return scopes.join(", ");
    }
    return scopeLabelFor(spec, home);
  }, [isSmart, smartFolder, spec, home]);

  const sourceLabel = meta
    ? meta.source === "mixed"
      ? t("search.source.mixed")
      : meta.source === "live"
        ? t("search.source.live")
        : t("search.source.indexed")
    : null;

  const addFilter = () => {
    const trimmed = filterValue.trim();
    if (!trimmed) {
      setFilterError(t("search.chips.valuePlaceholder"));
      return;
    }
    const token = buildFilterToken(filterField, trimmed);
    const next = appendToken(rawQuery, token);
    const problem = validateQuery(next, matchMode === "any" ? "or" : "and");
    if (problem) {
      setFilterError(problem);
      return;
    }
    setFilterError(null);
    setFilterValue("");
    setAddFilterOpen(false);
    applyQuery(next);
  };

  const addFilterFieldMeta = FILTER_FIELDS.find((item) => item.value === filterField);

  return (
    <div
      ref={containerRef}
      data-testid="search-view"
      onPointerDown={(event) => clearSelectionOnEmptyPointerDown(event, tab.id)}
      className="flex h-full min-h-0 flex-1 flex-col bg-[var(--bg-content)]"
    >
      <div
        className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--border-subtle)] px-3 py-2"
        data-testid="search-header"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-md)]"
            style={
              isSmart && smartFolder?.color
                ? { backgroundColor: `${smartFolder.color}22`, color: smartFolder.color }
                : { backgroundColor: "var(--accent-soft)", color: "var(--accent)" }
            }
          >
            {isSmart ? <SearchIcon size={15} /> : <SearchIcon size={15} />}
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <h1
                data-testid="search-heading"
                className="truncate-1 text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]"
              >
                {isSmart ? (smartFolder?.name ?? t("sidebar.smartFolders")) : t("search.title")}
                {!isSmart && rawQuery.trim() ? `: ${rawQuery.trim()}` : ""}
              </h1>
              {sourceLabel ? (
                <span
                  data-testid="search-source"
                  className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                >
                  {sourceLabel}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              <span data-testid="search-scope-label" className="truncate-1">
                {t("search.header.scope")}: {scopeText}
              </span>
              {meta && !loading ? (
                <span data-testid="search-result-count" className="shrink-0">
                  {meta.total === 1
                    ? t("search.resultsCountOne")
                    : t("search.resultsCount", { count: formatNumber(meta.total) })}
                  {meta.truncated ? ` · ${t("search.truncated")}` : ""}
                </span>
              ) : null}
              {isSmart && tab.lastLoadedAt > 0 ? (
                <span data-testid="smart-last-updated" className="shrink-0">
                  {t("search.smart.lastUpdated", {
                    time: formatRelativeTime(tab.lastLoadedAt, Date.now()),
                  })}
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            {loading ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="search-cancel"
                onClick={() => stopLoading(tab.id)}
              >
                {t("search.actions.cancel")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              data-testid="search-show-in-folder"
              disabled={!activeEntry}
              onClick={() => activeEntry && void revealInFolder(activeEntry.id)}
            >
              {t("search.actions.showInFolder")}
            </Button>
            <IconButton
              size="sm"
              label={t("preview.quickLook.open")}
              tooltip={t("preview.quickLook.open")}
              data-testid="search-quicklook"
              disabled={!activeEntry || !quickLookEnabled}
              onClick={() => openQuickLook(tab.id)}
            >
              <SearchIcon size={13} />
            </IconButton>
            {isSmart && smartFolder ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="search-edit-smart-folder"
                onClick={() => openSmartFolderEditor({ id: smartFolder.id })}
              >
                <PencilIcon size={13} />
                {t("search.smart.edit")}
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="search-save"
                  disabled={!hasQuery}
                  onClick={() =>
                    openSmartFolderEditor({
                      presetQuery: rawQuery,
                      presetScopes:
                        spec?.allIndexed || !spec ? [] : spec.roots.map((root) => root.path),
                      presetName: rawQuery.trim().slice(0, 60) || t("search.actions.saveSearch"),
                    })
                  }
                >
                  <SaveIcon size={13} />
                  {t("search.actions.saveSearch")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="search-new-smart-folder"
                  onClick={() =>
                    openSmartFolderEditor({
                      presetQuery: rawQuery,
                      presetScopes:
                        spec?.allIndexed || !spec ? [] : spec.roots.map((root) => root.path),
                    })
                  }
                >
                  <PlusIcon size={13} />
                  {t("search.actions.newSmartFolder")}
                </Button>
              </>
            )}
            <IconButton
              size="sm"
              label={t("browser.menu.refresh")}
              tooltip={t("browser.menu.refresh")}
              data-testid="search-refresh"
              onClick={() => void refresh(tab.id)}
            >
              <RefreshIcon size={13} />
            </IconButton>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
          <span
            role="list"
            aria-label={t("search.chips.label")}
            className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
          >
            {chips.length === 0 ? (
              <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("search.chips.label")}: —
              </span>
            ) : (
              chips.map((chip, index) => (
                // biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics
                <span
                  key={`${chip.start}:${chip.raw}`}
                  role="listitem"
                  data-testid="search-filter-chip"
                  className="flex h-5 max-w-[240px] items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                >
                  <span className="truncate-1">{chip.raw}</span>
                  {!isSmart ? (
                    <button
                      type="button"
                      data-testid={`search-filter-remove-${index}`}
                      aria-label={t("search.chips.remove", { label: chip.raw })}
                      onClick={() => applyQuery(removeChip(rawQuery, chip))}
                      className="flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <XIcon size={9} />
                    </button>
                  ) : null}
                </span>
              ))
            )}
          </span>
          {!isSmart ? (
            <div className="relative">
              <Button
                size="sm"
                variant="ghost"
                data-testid="search-add-filter"
                onClick={() => {
                  setAddFilterOpen((open) => !open);
                  setFilterError(null);
                }}
              >
                <PlusIcon size={12} />
                {t("search.chips.add")}
              </Button>
              {addFilterOpen ? (
                <div
                  data-testid="search-filter-builder"
                  className="surface-popover absolute right-0 top-[calc(100%+4px)] z-[var(--z-dropdown)] flex w-[340px] flex-col gap-2 p-3"
                >
                  <p className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {t("search.chips.addTitle")}
                  </p>
                  <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("search.chips.field")}
                    <select
                      data-testid="filter-field"
                      value={filterField}
                      onChange={(event) => {
                        setFilterField(event.target.value);
                        setFilterError(null);
                      }}
                      className="h-[var(--control-height-sm)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
                    >
                      {FILTER_FIELDS.map((item) => (
                        <option key={item.value} value={item.value}>
                          {t(item.labelKey)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("search.chips.value")}
                    <input
                      data-testid="filter-value"
                      value={filterValue}
                      onChange={(event) => setFilterValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addFilter();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setAddFilterOpen(false);
                        }
                      }}
                      placeholder={
                        addFilterFieldMeta
                          ? t(addFilterFieldMeta.hintKey)
                          : t("search.chips.valuePlaceholder")
                      }
                      className="h-[var(--control-height-sm)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[length:var(--text-sm)] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus:outline-none"
                    />
                  </label>
                  {filterError ? (
                    <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
                      {filterError}
                    </p>
                  ) : null}
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="filter-apply"
                      onClick={addFilter}
                    >
                      {t("search.chips.apply")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setAddFilterOpen(false)}>
                      {t("search.chips.cancel")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="flex shrink-0 items-center gap-1">
            <select
              aria-label={t("search.sort.label")}
              data-testid="search-sort"
              value={tab.sortKey === "added" || tab.sortKey === "duration" ? "name" : tab.sortKey}
              onChange={(event) =>
                updateViewPrefs(tab.id, {
                  sortKey: event.target.value as SortKey,
                  sortDir: tab.sortDir,
                })
              }
              className="h-7 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="search-sort-dir"
              aria-label={t("search.sort.label")}
              onClick={() =>
                updateViewPrefs(tab.id, { sortDir: tab.sortDir === "asc" ? "desc" : "asc" })
              }
              className="h-7 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {tab.sortDir === "asc" ? "↑" : "↓"}
            </button>
            <select
              aria-label={t("search.group.kind")}
              data-testid="search-group"
              value={tab.groupBy === "kind" || tab.groupBy === "location" ? tab.groupBy : "none"}
              onChange={(event) => setGroupBy(tab.id, event.target.value as GroupKey)}
              className="h-7 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              <option value="none">{t("search.group.none")}</option>
              <option value="kind">{t("search.group.kind")}</option>
              <option value="location">{t("search.group.location")}</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="search-progress"
            className="flex items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
          >
            <Spinner size={12} />
            {searchProgress
              ? t("search.progress", { scanned: formatNumber(searchProgress.scanned) })
              : t("search.progressIndexed")}
          </div>
        ) : null}
        {meta && meta.warnings.length > 0 ? (
          <div
            data-testid="search-warnings"
            className="flex flex-wrap items-center gap-2 text-[length:var(--text-xs)] text-[var(--warning)]"
          >
            <AlertTriangleIcon size={12} />
            {meta.warnings.join(" · ")}
          </div>
        ) : null}
      </div>

      {effectiveError ? (
        <div
          role="alert"
          data-testid="search-error-state"
          className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]">
            <AlertTriangleIcon size={20} />
          </span>
          <p className="max-w-[520px] text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {effectiveError}
          </p>
          {isSmart ? (
            <Button size="sm" variant="secondary" onClick={() => openSmartFolderEditor({})}>
              {t("search.actions.newSmartFolder")}
            </Button>
          ) : null}
        </div>
      ) : loadMorePlaceholder(loading, tab.entries.length, showEmptyPrompt, showNoResults) ? (
        <div className="flex flex-1 items-center justify-center p-6">
          {loading && tab.entries.length === 0 ? (
            <div
              role="status"
              data-testid="search-loading-state"
              className="flex items-center gap-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
            >
              <Spinner size={15} />
              {t("search.progressIndexed")}
            </div>
          ) : showEmptyPrompt ? (
            <div data-testid="search-empty">
              <EmptyState
                icon={<SearchIcon size={20} />}
                title={t("search.empty.title")}
                description={t("search.empty.hint")}
              />
            </div>
          ) : (
            <div data-testid="search-no-results">
              <EmptyState
                icon={<SearchIcon size={20} />}
                title={t("search.empty.noResultsTitle")}
                description={t("search.empty.noResultsHint")}
              />
            </div>
          )}
        </div>
      ) : (
        <ContextMenu onOpenChange={handleOpenChange}>
          <ContextMenuTrigger asChild>
            {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
            <div
              ref={scrollRef}
              role="grid"
              tabIndex={0}
              aria-label={t("search.title")}
              aria-rowcount={rows.length}
              aria-multiselectable="true"
              aria-activedescendant={
                tab.activeId ? viewEntryDomId(tab.id, tab.activeId) : undefined
              }
              data-testid="search-results"
              onKeyDown={handleKeyDown}
              onContextMenu={handleContextMenu}
              className="relative min-h-0 flex-1 overflow-auto focus:outline-none"
            >
              {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation */}
              <div
                role="row"
                className="sticky top-0 z-10 grid h-7 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[length:var(--text-xs)] font-semibold text-[var(--text-tertiary)]"
                style={{
                  gridTemplateColumns:
                    "minmax(190px,1.3fr) minmax(150px,1.1fr) 132px 86px 120px minmax(90px,0.7fr) minmax(170px,1.3fr)",
                }}
              >
                <span>{t("search.columns.name")}</span>
                <span>{t("search.columns.location")}</span>
                <span>{t("search.columns.modified")}</span>
                <span className="text-right">{t("search.columns.size")}</span>
                <span>{t("search.columns.kind")}</span>
                <span>{t("search.columns.tags")}</span>
                <span>{t("search.columns.match")}</span>
              </div>
              <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) return null;
                  if (row.kind === "group") {
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                      <div
                        key={row.key}
                        role="row"
                        data-testid="search-group-header"
                        className="absolute left-0 top-0 flex w-full items-center border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[length:var(--text-xs)] font-semibold text-[var(--text-secondary)]"
                        style={{
                          height: 26,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {row.label}
                      </div>
                    );
                  }
                  const { entry } = row;
                  const selected = selectionSet.has(entry.id);
                  const active = tab.activeId === entry.id;
                  const cut = cutPaths.has(entry.id);
                  const folder = entry.location.provider === "local" ? entry.location.path : "";
                  return (
                    // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation
                    <div
                      key={row.key}
                      id={viewEntryDomId(tab.id, entry.id)}
                      role="row"
                      aria-selected={selected}
                      data-entry-id={entry.id}
                      data-testid="search-result-row"
                      onMouseDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        scrollRef.current?.focus({ preventScroll: true });
                        const store = useBrowserStore.getState();
                        if (event.shiftKey)
                          store.selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
                        else if (event.ctrlKey || event.metaKey)
                          store.toggleSelect(tab.id, entry.id);
                        else store.selectOnly(tab.id, entry.id);
                      }}
                      onDoubleClick={() => void openEntry(tab.id, entry)}
                      className={`absolute left-0 top-0 grid w-full cursor-default items-center px-3 text-[length:var(--text-sm)] ${
                        selected
                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      } ${active ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`}
                      style={{
                        height: rowHeight,
                        gridTemplateColumns:
                          "minmax(190px,1.3fr) minmax(150px,1.1fr) 132px 86px 120px minmax(90px,0.7fr) minmax(170px,1.3fr)",
                        transform: `translateY(${virtualRow.start}px)`,
                        contain: "layout paint style",
                        opacity: cut ? 0.6 : undefined,
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <EntryVisual entry={entry} sizePx={16} previewEnabled={false} forceIcon />
                        <span
                          className="truncate-1 font-medium text-[var(--text-primary)]"
                          title={entry.name}
                        >
                          <Highlighted
                            text={displayNameFor(entry, showExtensions)}
                            terms={highlightTerms}
                          />
                        </span>
                        <EntryTagDots names={entry.tags} />
                      </span>
                      <span className="truncate-1 px-1 text-[var(--text-tertiary)]" title={folder}>
                        {folder}
                      </span>
                      <span className="truncate-1 px-1">
                        {formatModified(entry.modifiedMs, relativeDates, nowMs)}
                      </span>
                      <span className="truncate-1 px-1 text-right">
                        {entry.kind === "folder" ? "—" : formatBytes(entry.size ?? 0)}
                      </span>
                      <span className="truncate-1 px-1">{entryTypeLabel(entry)}</span>
                      <span
                        className="flex min-w-0 items-center gap-1.5 px-1"
                        title={entry.tags?.join(", ")}
                      >
                        {entry.tags && entry.tags.length > 0 ? (
                          <>
                            <EntryTagDots names={entry.tags} />
                            <span className="truncate-1">{entry.tags.join(", ")}</span>
                          </>
                        ) : (
                          <span className="text-[var(--text-tertiary)]">—</span>
                        )}
                      </span>
                      <span
                        className="truncate-1 px-1 text-[var(--text-tertiary)]"
                        data-testid="search-snippet"
                        title={entry.snippet ?? ""}
                      >
                        {entry.snippet ? (
                          <Highlighted text={entry.snippet} terms={highlightTerms} />
                        ) : (
                          "—"
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </ContextMenuTrigger>
          <EntryMenuContent tab={tab} contextTarget={contextTarget} open={menuOpen} />
        </ContextMenu>
      )}
    </div>
  );
}

function loadMorePlaceholder(
  loading: boolean,
  entryCount: number,
  showEmptyPrompt: boolean,
  showNoResults: boolean,
): boolean {
  return (loading && entryCount === 0) || showEmptyPrompt || showNoResults;
}
