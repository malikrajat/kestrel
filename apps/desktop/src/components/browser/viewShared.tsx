// Shared view helpers for the Phase 3/4 view contract: view contract hooks,
// click selection, type-ahead, element sizing, view scroll restoration, marquee
// selection, drag-source/drop-target attributes and keymap-aware actions.

import {
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Entry, ViewMode } from "@/lib/ipc/types";
import { isImeComposing, resolveKeymapAction } from "@/lib/keymap";
import { itemsInMarquee, type MarqueeRect, normalizeRect } from "@/lib/selection";
import { matchTypeAhead, TYPE_AHEAD_TIMEOUT_MS } from "@/lib/typeAhead";
import { useWindowPointerDrag } from "@/lib/useWindowPointerDrag";
import { localLocation, type TabState, useBrowserStore } from "@/stores/browser";
import { beginDragCandidate } from "@/stores/drag";
import { usePreviewStore } from "@/stores/preview";
import { requestGetInfoForSelection, useRenameStore } from "@/stores/rename";
import { useSettingsStore } from "@/stores/settings";

export { EntryMenuContent } from "./viewEntryMenu";

/** Observes an element's content box, falling back to 900x600 before layout. */
export function useElementSize<T extends HTMLElement>(): [
  RefObject<T | null>,
  { width: number; height: number },
] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const width = element.clientWidth || 900;
      const height = element.clientHeight || 600;
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** Stable DOM id used to link a focusable view to its active item via aria-activedescendant. */
export function viewEntryDomId(tabId: string, entryId: string): string {
  return `kestrel-${encodeURIComponent(tabId)}-${encodeURIComponent(entryId)}`;
}

export function useEntryContextMenu(tab: TabState, resolveEntry?: (id: string) => Entry | null) {
  const [contextTarget, setContextTarget] = useState<Entry | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const resolveRef = useRef(resolveEntry);
  resolveRef.current = resolveEntry;
  const handleOpenChange = useCallback((open: boolean) => {
    setMenuOpen(open);
    if (!open) setContextTarget(null);
  }, []);
  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null;
      const row = target?.closest<HTMLElement>("[data-entry-id]");
      const id = row?.dataset.entryId ?? null;
      if (!id) {
        setContextTarget(null);
        return;
      }
      const entry = resolveRef.current
        ? resolveRef.current(id)
        : (tab.entries.find((item) => item.id === id) ?? null);
      setContextTarget(entry);
      const store = useBrowserStore.getState();
      const current = store.tabs.find((item) => item.id === tab.id);
      if (entry && current && !new Set(current.selection).has(id)) {
        store.selectOnly(tab.id, entry.id);
      }
    },
    [tab.entries, tab.id],
  );
  return { contextTarget, setContextTarget, handleContextMenu, menuOpen, handleOpenChange };
}

/** Dispatches a synthetic contextmenu event at the active/selected item. */
export function openKeyboardContextMenu(
  container: HTMLElement | null,
  activeId: string | null,
): void {
  if (!container) return;
  let target: HTMLElement = container;
  if (activeId) {
    const items = container.querySelectorAll<HTMLElement>("[data-entry-id]");
    for (const item of items) {
      if (item.dataset.entryId === activeId) {
        target = item;
        break;
      }
    }
  }
  const rect = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left + 24,
      clientY: target === container ? rect.top + 48 : rect.bottom,
    }),
  );
}

export function handleEntryClick(
  event: MouseEvent<HTMLElement>,
  entry: Entry,
  tabId: string,
  singleClickOpen: boolean,
): void {
  const store = useBrowserStore.getState();
  if (event.shiftKey) {
    // Shift+Click extends from the anchor; Ctrl+Shift+Click adds that range to
    // the existing selection like Windows Explorer.
    store.selectRange(tabId, entry.id, event.ctrlKey || event.metaKey);
    return;
  }
  if (event.ctrlKey || event.metaKey) {
    store.toggleSelect(tabId, entry.id);
    return;
  }
  store.selectOnly(tabId, entry.id);
  if (singleClickOpen) void store.openEntry(tabId, entry);
}

export function handleEntryDoubleClick(
  entry: Entry,
  tabId: string,
  singleClickOpen: boolean,
): void {
  if (!singleClickOpen) void useBrowserStore.getState().openEntry(tabId, entry);
}

/** Middle-click a folder opens it in a new active tab (item 4.14). */
export function handleEntryAuxClick(
  event: MouseEvent<HTMLElement>,
  entry: Entry,
  openInNewWindow: boolean,
): void {
  if (event.button !== 1) return;
  if (entry.kind !== "folder") return;
  event.preventDefault();
  event.stopPropagation();
  const store = useBrowserStore.getState();
  if (openInNewWindow) {
    void store.openLocationInNewWindow(localLocation(entry.id));
  } else {
    store.createTab(localLocation(entry.id), { activate: true });
  }
}

export function entryDropTargetProps(entry: Entry): Record<string, string> {
  if (entry.kind !== "folder") return {};
  return {
    "data-drop-kind": "folder",
    "data-drop-path": entry.id,
    "data-drop-label": entry.name,
  };
}

export function currentDropTargetProps(tab: TabState): Record<string, string> {
  const volumeWritable =
    tab.location.provider === "volume" &&
    tab.volumeInfo?.writeEnabled === true &&
    tab.volumeInfo.capabilities.write === true;
  if (tab.location.provider !== "local" && !volumeWritable) return {};
  return {
    "data-drop-kind": "current",
    "data-drop-path": tab.location.path,
    "data-drop-label": tab.title,
  };
}

/** Buffered type-ahead selection with cycling and IME composition safety. */
export function useTypeAhead(
  entries: Entry[],
  onMatch: (entry: Entry) => void,
  getLabel?: (entry: Entry) => string,
): { typeAheadText: string; handleTypeAhead: (key: string) => boolean; clear: () => void } {
  const bufferRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousIndexRef = useRef(-1);
  const [typeAheadText, setTypeAheadText] = useState("");
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const matchRef = useRef(onMatch);
  matchRef.current = onMatch;
  const labelRef = useRef(getLabel);
  labelRef.current = getLabel;

  const clear = useCallback(() => {
    bufferRef.current = "";
    previousIndexRef.current = -1;
    setTypeAheadText("");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  const handleTypeAhead = useCallback((key: string) => {
    if (key.length !== 1) return false;
    if (timerRef.current) clearTimeout(timerRef.current);
    bufferRef.current += key;
    const query = bufferRef.current;
    setTypeAheadText(query);
    const labels = entriesRef.current.map((entry) =>
      labelRef.current ? labelRef.current(entry) : entry.name,
    );
    const result = matchTypeAhead(labels, query, previousIndexRef.current);
    if (result.index >= 0) {
      previousIndexRef.current = result.index;
      const found = entriesRef.current[result.index];
      if (found) matchRef.current(found);
    }
    timerRef.current = setTimeout(() => {
      bufferRef.current = "";
      previousIndexRef.current = -1;
      setTypeAheadText("");
      timerRef.current = null;
    }, TYPE_AHEAD_TIMEOUT_MS);
    return result.index >= 0;
  }, []);

  return { typeAheadText, handleTypeAhead, clear };
}

/** Resolves preset-dependent Enter/Space/F2/etc actions inside a focused view. */
export function handleSemanticViewKey(
  event: ReactKeyboardEvent<HTMLElement>,
  tabId: string,
): boolean {
  if (isImeComposing(event)) return false;
  const store = useBrowserStore.getState();
  // Windows Explorer selection shortcut: Ctrl+Space toggles the focused item
  // without moving focus or clearing the rest of a multi-selection.
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === " ") {
    event.preventDefault();
    const tab = store.tabs.find((item) => item.id === tabId);
    const targetId = tab?.activeId ?? tab?.selection[tab.selection.length - 1];
    if (targetId) store.toggleSelect(tabId, targetId);
    return true;
  }
  const preset = useSettingsStore.getState().settings?.general.keyboardPreset ?? "windows";
  const action = resolveKeymapAction(preset, {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  });
  if (!action) return false;
  switch (action) {
    case "open":
      event.preventDefault();
      void store.openSelected(tabId);
      return true;
    case "rename": {
      event.preventDefault();
      const tab = store.tabs.find((item) => item.id === tabId);
      const targetId = tab?.activeId ?? tab?.selection[0];
      if (tab && tab.location.provider === "local" && targetId) {
        useRenameStore.getState().startRename(tabId, targetId);
      }
      return true;
    }
    case "quickLook": {
      event.preventDefault();
      usePreviewStore.getState().toggleQuickLook(tabId);
      return true;
    }
    case "properties": {
      event.preventDefault();
      requestGetInfoForSelection(tabId);
      return true;
    }
    default:
      return false;
  }
}

/**
 * Saves/restores a view's scroll offset per tab/history/folder/view.
 * Pass `{ restore: false }` for views that manage their own reveal scrolling
 * (Miller columns) and only need the offset persisted.
 */
export function useViewScroll(
  tab: TabState,
  view: ViewMode,
  ref: RefObject<HTMLElement | null>,
  axis: "vertical" | "horizontal" = "vertical",
  options?: { restore?: boolean },
) {
  const restore = options?.restore ?? true;
  const restoreKeyRef = useRef("");
  useEffect(() => {
    if (!restore) return;
    const key = `${tab.id}:${tab.historyIndex}:${tab.location.path}:${view}`;
    if (restoreKeyRef.current === key) return;
    if (tab.loading && tab.entries.length === 0) return;
    restoreKeyRef.current = key;
    const offset = useBrowserStore.getState().getViewScroll(tab.id, view, tab.historyIndex);
    const element = ref.current;
    if (!element) return;
    if (axis === "horizontal") element.scrollLeft = offset;
    else element.scrollTop = offset;
  }, [
    axis,
    ref,
    restore,
    tab.entries.length,
    tab.historyIndex,
    tab.id,
    tab.loading,
    tab.location.path,
    view,
  ]);

  const onScroll = useCallback(
    (event: { currentTarget: HTMLElement }) => {
      const value =
        axis === "horizontal" ? event.currentTarget.scrollLeft : event.currentTarget.scrollTop;
      useBrowserStore.getState().reportViewScroll(tab.id, view, value);
    },
    [axis, tab.id, view],
  );
  return { onScroll };
}

export function typeAheadOverlay(text: string): ReactNode {
  if (!text) return null;
  return (
    <div
      data-testid="type-ahead-overlay"
      className="pointer-events-none absolute bottom-3 right-3 z-20 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-md)]"
    >
      {text}
    </div>
  );
}

/**
 * Marquee/rubber-band selection hook (item 4.01). Attach the returned
 * `onPointerDown` to a view's scroll container and render `overlay`. Starts
 * only on empty background (not rows, buttons or checkboxes).
 */
export function useMarqueeSelection(tabId: string, containerRef: RefObject<HTMLElement | null>) {
  const { start: startPointerDrag } = useWindowPointerDrag();
  const [rect, setRect] = useState<MarqueeRect | null>(null);
  const startRef = useRef<{
    x: number;
    y: number;
    baseSelection: string[];
    additive: boolean;
  } | null>(null);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      const container = containerRef.current;
      if (!container) return;
      if (
        target?.closest(
          "[data-entry-id], button, input, select, textarea, a, [role='checkbox'], [role='menuitem']",
        )
      ) {
        return;
      }
      const tab = useBrowserStore.getState().tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      // Clicking empty folder background clears the selection (Explorer behavior).
      if (!additive && tab.selection.length > 0) {
        useBrowserStore.getState().clearSelection(tabId);
      }
      startRef.current = {
        x: event.clientX,
        y: event.clientY,
        baseSelection: additive ? [...tab.selection] : [],
        additive,
      };
      setRect(normalizeRect(event.clientX, event.clientY, event.clientX, event.clientY));
      const handleMove = (moveEvent: PointerEvent) => {
        const start = startRef.current;
        const containerEl = containerRef.current;
        if (!start || !containerEl) return;
        const next = normalizeRect(start.x, start.y, moveEvent.clientX, moveEvent.clientY);
        setRect(next);
        const itemRects = Array.from(
          containerEl.querySelectorAll<HTMLElement>("[data-entry-id]"),
        ).map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            id: element.dataset.entryId ?? "",
            left: bounds.left,
            top: bounds.top,
            right: bounds.right,
            bottom: bounds.bottom,
          };
        });
        const hit = itemsInMarquee(next, itemRects);
        const ids = start.additive ? Array.from(new Set([...start.baseSelection, ...hit])) : hit;
        useBrowserStore.getState().setSelection(tabId, ids);
      };
      const handleUp = () => {
        startRef.current = null;
        setRect(null);
      };
      startPointerDrag({ onMove: handleMove, onEnd: handleUp });
    },
    [containerRef, startPointerDrag, tabId],
  );

  const overlay =
    rect && rect.right - rect.left > 1 && rect.bottom - rect.top > 1 ? (
      <div
        data-testid="marquee-selection"
        aria-hidden="true"
        className="pointer-events-none fixed z-[var(--z-overlay)] border border-[var(--accent)] bg-[var(--accent-soft)]"
        style={{
          left: rect.left,
          top: rect.top,
          width: rect.right - rect.left,
          height: rect.bottom - rect.top,
        }}
      />
    ) : null;

  return { marqueeOverlay: overlay, onMarqueePointerDown: onPointerDown };
}

/**
 * Clears the tab selection when the user clicks empty view background (not an
 * item, button, header or separator). Modifier clicks keep the selection so
 * additive selection flows are not interrupted.
 */
export function clearSelectionOnEmptyPointerDown(
  event: ReactPointerEvent<HTMLElement>,
  tabId: string,
): void {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement | null;
  if (
    target?.closest(
      "[data-entry-id], [data-column-header], button, input, textarea, select, a, [role='checkbox'], [role='menuitem'], [role='separator'], [role='menu']",
    )
  ) {
    return;
  }
  const store = useBrowserStore.getState();
  const tab = store.tabs.find((item) => item.id === tabId);
  if (tab && tab.selection.length > 0) store.clearSelection(tabId);
}

/** Shared pointerdown handler registering a view container as a drag source. */
export function dragSourcePointerDown(
  event: ReactPointerEvent<HTMLElement>,
  tab: TabState,
  resolveEntry?: (id: string) => Entry | null,
): void {
  beginDragCandidate(event, tab, resolveEntry);
}
