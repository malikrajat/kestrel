// Custom pointer-based drag controller (Phase 4, items 4.07-4.13).
// Handles internal drag/drop with spring-loaded folders, modifier/volume rules,
// right-button drag menu, OS drag-in/out bridge, Trash confirmation and
// keyboard/Esc cancellation. File operations route through the Phase 5 stub.

import { create } from "zustand";
import { announceGlobal } from "@/components/a11y/LiveRegion";
import { type MessageKey, t } from "@/i18n";
import { parseArchiveEntryId } from "@/lib/archivePath";
import {
  type DragEffect,
  type DropModifiers,
  type DropTargetInfo,
  effectLabelKey,
  parseDropTargetElement,
  resolveDragEffect,
  validateDrop,
} from "@/lib/dragRules";
import { api, isTauriRuntime, toErrorEnvelope } from "@/lib/ipc/client";
import type { Entry, TabLocation } from "@/lib/ipc/types";
import { isImeComposing } from "@/lib/keymap";
import { isPathInside, splitPathSegments } from "@/lib/pathDisplay";
import {
  decodeVolumeEntryId,
  formatVolumeLocationFromParts,
  isVolumeLocationPath,
  parseVolumeLocationPath,
  volumeStableIdOfPath,
} from "@/lib/volumePath";
import { localLocation, pathBaseName, samePath, useBrowserStore } from "@/stores/browser";
import { createLinksInFolder } from "@/stores/links";
import { startOperation } from "@/stores/operations";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";

export interface DragSourceInfo {
  tabId: string;
  entries: Entry[];
  paths: string[];
  originLocation: TabLocation;
  originHistoryIndex: number;
}

export interface DragTargetState extends DropTargetInfo {
  tabId?: string;
}

export interface RightDropMenuState {
  x: number;
  y: number;
  target: DragTargetState;
  effect: DragEffect;
  source: DragSourceInfo;
}

export interface PendingTrashState {
  sources: string[];
}

interface DragStoreState {
  active: boolean;
  external: boolean;
  button: number;
  pointerId: number | null;
  x: number;
  y: number;
  source: DragSourceInfo | null;
  externalPaths: string[];
  target: DragTargetState | null;
  effect: DragEffect;
  sameVolume: boolean;
  springStack: string[];
  previewName: string;
  previewKind: string;
  previewCount: number;
  rightDropMenu: RightDropMenuState | null;
  pendingTrash: PendingTrashState | null;
}

const initialState: DragStoreState = {
  active: false,
  external: false,
  button: 0,
  pointerId: null,
  x: 0,
  y: 0,
  source: null,
  externalPaths: [],
  target: null,
  effect: "none",
  sameVolume: true,
  springStack: [],
  previewName: "",
  previewKind: "",
  previewCount: 0,
  rightDropMenu: null,
  pendingTrash: null,
};

export const useDragStore = create<DragStoreState>(() => ({ ...initialState }));

// ---------------------------------------------------------------------------
// Internal controller state
// ---------------------------------------------------------------------------

interface DragCandidate {
  pointerId: number;
  button: number;
  startX: number;
  startY: number;
  tabId: string;
  entry: Entry;
  element: HTMLElement;
  resolveEntry?: (id: string) => Entry | null;
  pointerType: string;
  longPressTimer: ReturnType<typeof setTimeout> | null;
  longPressed: boolean;
}

const DRAG_THRESHOLD_PX = 5;
const LONG_PRESS_MS = 550;

let candidate: DragCandidate | null = null;
let dragSession = 0;
let modifiers: DropModifiers = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
let dragKeyListenerInstalled = false;
let springTimer: ReturnType<typeof setTimeout> | null = null;
let springHoverPath: string | null = null;
let springBase: { tabId: string; historyIndex: number } | null = null;
let highlightedElement: HTMLElement | null = null;
let suppressContextMenu = false;
let contextSuppressorInstalled = false;
let hoverSequence = 0;
let osDragStarting = false;

const MAX_VOLUME_CACHE_ENTRIES = 512;
const volumeCache = new Map<string, string>();

async function volumeKeyFor(path: string): Promise<string> {
  const cached = volumeCache.get(path);
  if (cached !== undefined) return cached;
  try {
    const key = await api.getVolumeKey(path);
    if (volumeCache.size >= MAX_VOLUME_CACHE_ENTRIES) volumeCache.clear();
    volumeCache.set(path, key);
    return key;
  } catch {
    return "";
  }
}

export function resetDragRuntimeState(): void {
  cancelCandidate();
  if (springTimer) clearTimeout(springTimer);
  springTimer = null;
  springHoverPath = null;
  springBase = null;
  clearHighlight();
  dragSession += 1;
  hoverSequence += 1;
  osDragStarting = false;
  volumeCache.clear();
  document.body?.removeAttribute("data-drag-active");
  useDragStore.setState({ ...initialState });
}

function clearHighlight(): void {
  if (highlightedElement) {
    delete highlightedElement.dataset.dropActive;
    delete highlightedElement.dataset.dropInvalid;
    highlightedElement = null;
  }
}

function elementAtPoint(x: number, y: number): HTMLElement | null {
  if (typeof document.elementFromPoint !== "function") return null;
  try {
    return document.elementFromPoint(x, y) as HTMLElement | null;
  } catch {
    return null;
  }
}

function resolveTargetAt(x: number, y: number): DragTargetState | null {
  const element = elementAtPoint(x, y);
  const parsed = parseDropTargetElement(element);
  if (!parsed) return null;
  return {
    kind: parsed.kind,
    path: parsed.path,
    label: parsed.label,
    tabId: parsed.tabId,
  };
}

function sourceItemsFor(source: DragSourceInfo, extraPaths?: string[]) {
  if (extraPaths) return extraPaths.map((path) => ({ path, kind: "file" }));
  return source.entries.map((entry) => ({ path: entry.id, kind: entry.kind }));
}

/** Resolves a drop target's folder location path when it belongs to a volume. */
function volumeFolderPathOf(target: DragTargetState | null): string | null {
  const raw = target?.path;
  if (!raw) return null;
  if (raw.startsWith("volume-entry:")) {
    const decoded = decodeVolumeEntryId(raw);
    return decoded ? formatVolumeLocationFromParts(decoded.parts) : null;
  }
  if (isVolumeLocationPath(raw)) return raw;
  return null;
}

function volumeWritableForTarget(target: DragTargetState | null): boolean {
  const folder = volumeFolderPathOf(target);
  if (!folder) return false;
  const parsed = parseVolumeLocationPath(folder);
  if (!parsed) return false;
  const browser = useBrowserStore.getState();
  const tab = browser.tabs.find(
    (item) =>
      item.location.provider === "volume" &&
      volumeStableIdOfPath(item.location.path) === parsed.deviceId,
  );
  return Boolean(tab?.volumeInfo?.writeEnabled && tab.volumeInfo.capabilities.write);
}

function updateHighlight(target: DragTargetState | null, valid: boolean): void {
  clearHighlight();
  if (!target) return;
  // Find the element that declared the drop target attributes.
  const candidates = document.querySelectorAll<HTMLElement>("[data-drop-kind]");
  for (const element of candidates) {
    const kind = element.dataset.dropKind;
    const path = element.dataset.dropPath || undefined;
    const label = element.dataset.dropLabel || undefined;
    if (kind === target.kind && path === target.path && label === target.label) {
      highlightedElement = element;
      element.dataset.dropActive = "true";
      if (!valid) element.dataset.dropInvalid = "true";
      break;
    }
  }
}

function targetLabel(target: DragTargetState | null): string {
  if (!target) return "";
  return target.label || (target.path ? pathBaseName(target.path) : "");
}

/** Scrolls the hovered scroll container when dragging near its edges. */
function autoScrollAt(x: number, y: number): void {
  const element = elementAtPoint(x, y);
  if (!element) return;
  let node: HTMLElement | null = element;
  let scroller: HTMLElement | null = null;
  while (node) {
    try {
      const style = window.getComputedStyle(node);
      const scrollableY =
        (style.overflowY === "auto" || style.overflowY === "scroll") &&
        node.scrollHeight > node.clientHeight;
      const scrollableX =
        (style.overflowX === "auto" || style.overflowX === "scroll") &&
        node.scrollWidth > node.clientWidth;
      if (scrollableY || scrollableX) {
        scroller = node;
        break;
      }
    } catch {
      // getComputedStyle is unavailable in some synthetic test environments.
    }
    node = node.parentElement;
  }
  if (!scroller) return;
  const rect = scroller.getBoundingClientRect();
  const edge = 36;
  const step = 18;
  if (x <= rect.left + edge) scroller.scrollLeft -= step;
  else if (x >= rect.right - edge) scroller.scrollLeft += step;
  if (y <= rect.top + edge) scroller.scrollTop -= step;
  else if (y >= rect.bottom - edge) scroller.scrollTop += step;
}

function showInvalidDrop(reasonKey?: MessageKey): void {
  const message = t(reasonKey ?? "browser.drop.invalidTarget");
  useToastStore.getState().push({
    title: message,
    tone: "warning",
    durationMs: 2600,
  });
  announceGlobal(message);
}

// ---------------------------------------------------------------------------
// Spring-loaded folders (item 4.09)
// ---------------------------------------------------------------------------

function springableTarget(target: DragTargetState | null): boolean {
  return Boolean(
    target?.path &&
      ["folder", "sidebar-folder", "breadcrumb", "pathbar", "column"].includes(target.kind),
  );
}

function clearSpringTimer(): void {
  if (springTimer) clearTimeout(springTimer);
  springTimer = null;
}

function closeSpringLevels(restore: boolean): void {
  clearSpringTimer();
  springHoverPath = null;
  const state = useDragStore.getState();
  const base = springBase;
  springBase = null;
  if (state.springStack.length > 0 && base && restore) {
    const browser = useBrowserStore.getState();
    const tab = browser.tabs.find((item) => item.id === base.tabId);
    if (
      tab &&
      tab.location.provider === "local" &&
      tab.historyIndex !== base.historyIndex &&
      base.historyIndex >= 0 &&
      base.historyIndex < tab.history.length
    ) {
      void browser.jumpToHistory(base.tabId, base.historyIndex);
    }
  }
  if (state.springStack.length > 0) useDragStore.setState({ springStack: [] });
}

function openSpringFolder(target: DragTargetState, session: number): void {
  if (session !== dragSession) return;
  const state = useDragStore.getState();
  if (!state.active && !state.external) return;
  if (!target.path) return;
  const browser = useBrowserStore.getState();
  const tabId = state.source?.tabId ?? browser.activeTabId;
  if (!tabId) return;
  const tab = browser.tabs.find((item) => item.id === tabId);
  if (tab?.location.provider !== "local") return;
  if (samePath(tab.location.path, target.path, browser.platform)) return;
  if (!springBase) springBase = { tabId, historyIndex: tab.historyIndex };
  const nextStack = state.springStack.includes(target.path)
    ? state.springStack
    : [...state.springStack, target.path];
  useDragStore.setState({ springStack: nextStack });
  void browser.navigate(tabId, localLocation(target.path), { recordRecent: false });
}

function handleSpringHover(target: DragTargetState | null, valid: boolean, session: number): void {
  const settings = useSettingsStore.getState().settings;
  if (!settings?.general.springLoadedFolders) {
    springHoverPath = null;
    clearSpringTimer();
    return;
  }
  const nextPath = springableTarget(target) ? (target?.path ?? null) : null;
  if (nextPath === springHoverPath) return;
  springHoverPath = nextPath;
  clearSpringTimer();
  if (!nextPath || !target || !valid) return;
  // Do not spring-open a folder inside itself.
  const sources = useDragStore.getState().source;
  if (sources) {
    for (const entry of sources.entries) {
      if (
        entry.kind === "folder" &&
        isPathInside(nextPath, entry.id, useBrowserStore.getState().platform)
      ) {
        return;
      }
    }
  }
  const delay = Math.max(200, Math.min(2000, settings.general.springLoadDelayMs || 600));
  springTimer = setTimeout(() => {
    springTimer = null;
    if (session !== dragSession) return;
    const live = useDragStore.getState();
    if (!live.active && !live.external) return;
    if (springHoverPath !== nextPath) return;
    openSpringFolder(target, session);
  }, delay);
}

function handleSpringLeaveCheck(target: DragTargetState | null): void {
  const state = useDragStore.getState();
  if (state.springStack.length === 0) return;
  const browser = useBrowserStore.getState();
  const tabId = state.source?.tabId ?? browser.activeTabId;
  const tab = browser.tabs.find((item) => item.id === tabId);
  const currentPath = tab?.location.path ?? "";
  const targetPath = target?.path ?? "";
  if (!targetPath || !currentPath || !isPathInside(targetPath, currentPath, browser.platform)) {
    closeSpringLevels(true);
    springHoverPath = null;
  }
}

// ---------------------------------------------------------------------------
// Hover/drop evaluation
// ---------------------------------------------------------------------------

function applyHover(x: number, y: number, sequence: number): void {
  const state = useDragStore.getState();
  if (!state.active) return;
  const browser = useBrowserStore.getState();
  const tab = state.source
    ? browser.tabs.find((item) => item.id === state.source?.tabId)
    : browser.tabs.find((item) => item.id === browser.activeTabId);
  const rawProvider = tab?.location.provider ?? "local";
  const provider = ["search", "smart-folder", "gallery", "archive"].includes(rawProvider)
    ? "local"
    : rawProvider;
  const target = resolveTargetAt(x, y);
  const targetVolumeFolder = volumeFolderPathOf(target);
  const targetIsVolume = Boolean(targetVolumeFolder);
  const sources = state.source
    ? sourceItemsFor(state.source, state.external ? state.externalPaths : undefined)
    : [];

  handleSpringLeaveCheck(target);

  if (!target) {
    clearHighlight();
    useDragStore.setState({ target: null, effect: "none" });
    handleSpringHover(null, false, dragSession);
    return;
  }
  const validationProvider = targetIsVolume ? "volume" : provider;
  const validation = validateDrop(sources, target, {
    platform: browser.platform,
    provider:
      target.kind === "tab" ||
      target.kind === "favorites" ||
      target.kind === "tag" ||
      target.kind === "trash" ||
      target.kind === "smart-folder"
        ? targetIsVolume
          ? "volume"
          : "local"
        : validationProvider,
    readOnly: targetIsVolume ? !volumeWritableForTarget(target) : undefined,
  });
  const defaultSameVolume = !(targetIsVolume || rawProvider === "volume");
  const baseEffect: DragEffect = validation.valid
    ? resolveDragEffect({
        sameVolume: defaultSameVolume,
        modifiers,
        rightDrag: state.button === 2,
      })
    : "none";
  clearHighlight();
  updateHighlight(target, validation.valid);
  useDragStore.setState({
    target,
    effect: validation.valid ? baseEffect : "none",
    sameVolume: defaultSameVolume,
  });
  if (!validation.valid) {
    // Keep the target for tooltip context but mark invalid visually.
    if (highlightedElement) highlightedElement.dataset.dropInvalid = "true";
  }
  handleSpringHover(target, validation.valid, dragSession);

  // Resolve volume asynchronously to refine move vs copy defaults.
  const targetPath = target.path;
  if (
    validation.valid &&
    targetPath &&
    state.source &&
    !targetIsVolume &&
    rawProvider !== "volume"
  ) {
    const sourcePath = state.source.paths[0] ?? "";
    if (sourcePath) {
      const seq = ++hoverSequence;
      void (async () => {
        const [sourceVolume, targetVolume] = await Promise.all([
          volumeKeyFor(sourcePath),
          volumeKeyFor(targetPath),
        ]);
        if (seq !== hoverSequence || sequence !== dragSession) return;
        const live = useDragStore.getState();
        if (!live.active || live.target?.path !== targetPath) return;
        const same = Boolean(sourceVolume) && sourceVolume === targetVolume;
        const nextEffect = resolveDragEffect({
          sameVolume: same,
          modifiers,
          rightDrag: live.button === 2,
        });
        useDragStore.setState({ sameVolume: same, effect: nextEffect });
      })();
    }
  }
}

function startDragFromCandidate(event: PointerEvent): void {
  if (!candidate) return;
  const browser = useBrowserStore.getState();
  const tab = browser.tabs.find((item) => item.id === candidate?.tabId);
  if (
    !tab ||
    !["local", "search", "smart-folder", "gallery", "archive", "volume"].includes(
      tab.location.provider,
    )
  ) {
    cancelCandidate();
    return;
  }
  const entry = candidate.entry;
  let entries: Entry[];
  if (tab.selection.length > 0 && new Set(tab.selection).has(entry.id)) {
    const entryById = new Map(tab.entries.map((item) => [item.id, item]));
    entries = tab.selection
      .map((id) => entryById.get(id) ?? candidate?.resolveEntry?.(id) ?? null)
      .filter((item): item is Entry => item !== null);
    if (entries.length === 0) entries = [entry];
  } else {
    browser.selectOnly(tab.id, entry.id);
    entries = [entry];
  }
  const paths = entries.map((item) => item.id).filter(Boolean);
  if (paths.length === 0) {
    cancelCandidate();
    return;
  }
  dragSession += 1;
  springBase = null;
  springHoverPath = null;
  useDragStore.setState({ springStack: [] });
  modifiers = {
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  };
  const source: DragSourceInfo = {
    tabId: tab.id,
    entries,
    paths,
    originLocation: tab.location,
    originHistoryIndex: tab.historyIndex,
  };
  const dragButton = candidate.button;
  const effect = resolveDragEffect({
    sameVolume: true,
    modifiers,
    rightDrag: dragButton === 2,
  });
  useDragStore.setState({
    active: true,
    external: false,
    button: dragButton,
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    source,
    externalPaths: [],
    target: null,
    effect,
    sameVolume: true,
    previewName: entry.name,
    previewKind: entry.kind,
    previewCount: entries.length,
    rightDropMenu: null,
  });
  document.body.dataset.dragActive = "true";
  if (!dragKeyListenerInstalled) {
    window.addEventListener("keydown", onDragKeyDown, true);
    dragKeyListenerInstalled = true;
  }
  applyHover(event.clientX, event.clientY, dragSession);
}

function onDragKeyDown(event: KeyboardEvent): void {
  const state = useDragStore.getState();
  if (!state.active) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
    return;
  }
  if (event.key === " " && state.target && springableTarget(state.target)) {
    if (isImeComposing(event)) return;
    event.preventDefault();
    event.stopPropagation();
    openSpringFolder(state.target, dragSession);
    springHoverPath = state.target.path ?? null;
  }
}

// ---------------------------------------------------------------------------
// Dropping
// ---------------------------------------------------------------------------

function finishInternalDrag(event: PointerEvent): void {
  const state = useDragStore.getState();
  const x = event.clientX;
  const y = event.clientY;
  const wasRight = state.button === 2;
  clearHighlight();
  clearSpringTimer();
  springHoverPath = null;
  applyHover(x, y, dragSession);
  const finalState = useDragStore.getState();
  const target = finalState.target;
  const source = finalState.source;
  const effect = finalState.effect;
  const browser = useBrowserStore.getState();
  const tab = source ? browser.tabs.find((item) => item.id === source.tabId) : null;
  const rawProvider = tab?.location.provider ?? "local";
  const provider = ["search", "smart-folder", "gallery", "archive"].includes(rawProvider)
    ? "local"
    : rawProvider;
  if (!source || !target) {
    closeSpringLevels(true);
    endDragState();
    return;
  }
  const validation = validateDrop(sourceItemsFor(source), target, {
    platform: browser.platform,
    provider,
  });
  if (wasRight) {
    closeSpringLevels(true);
    if (!validation.valid || effect === "none") {
      showInvalidDrop(validation.reason);
      endDragState();
      return;
    }
    useDragStore.setState({
      ...initialState,
      rightDropMenu: { x, y, target, effect, source },
    });
    cleanupAfterDrag();
    return;
  }
  closeSpringLevels(true);
  if (!validation.valid) {
    showInvalidDrop(validation.reason);
    endDragState();
    return;
  }
  performDrop(source, target, effect, validation.valid);
  endDragState();
}

function cleanupAfterDrag(): void {
  document.body.removeAttribute("data-drag-active");
  springBase = null;
  springHoverPath = null;
  clearSpringTimer();
  dragSession += 1;
  hoverSequence += 1;
}

function endDragState(): void {
  cleanupAfterDrag();
  useDragStore.setState({
    active: false,
    external: false,
    button: 0,
    pointerId: null,
    source: null,
    externalPaths: [],
    target: null,
    effect: "none",
    springStack: [],
    previewName: "",
    previewKind: "",
    previewCount: 0,
  });
}

function performDrop(
  source: DragSourceInfo,
  target: DragTargetState,
  effect: DragEffect,
  valid: boolean,
): void {
  if (!valid || effect === "none") return;
  const browser = useBrowserStore.getState();
  const tabId = browser.activeTabId;
  const targetVolumeFolder = volumeFolderPathOf(target);
  const sourceProvider = source.originLocation.provider;
  const settings = useSettingsStore.getState().settings;
  if (sourceProvider === "volume") {
    if (targetVolumeFolder) {
      showInvalidDrop("browser.reason.volumeUnsupported");
      return;
    }
    if (target.kind === "tab") {
      const folder = source.entries.find((entry) => entry.kind === "folder");
      const decoded = folder ? decodeVolumeEntryId(folder.id) : null;
      if (decoded) {
        browser.createTab(
          {
            provider: "volume",
            path: formatVolumeLocationFromParts(decoded.parts),
            display: folder?.name ?? decoded.parts.deviceId,
          },
          { activate: true },
        );
        announceGlobal(t("browser.drag.openedNewTab"));
      } else {
        showInvalidDrop("browser.drop.tabNeedsFolder");
      }
      return;
    }
    if (["trash", "tag", "favorites", "smart-folder"].includes(target.kind)) {
      showInvalidDrop("browser.reason.volumeUnsupported");
      return;
    }
    if (effect === "link") {
      showInvalidDrop("browser.reason.volumeUnsupported");
      return;
    }
    const destination =
      target.path ?? (tabId ? browser.tabs.find((tab) => tab.id === tabId)?.location.path : "");
    if (!destination) {
      showInvalidDrop("browser.drop.invalidTarget");
      return;
    }
    const entries = source.entries
      .filter((entry) => entry.location.provider === "volume")
      .map((entry) => entry.name);
    const volume =
      source.originLocation.provider === "volume"
        ? source.originLocation.path
        : source.entries[0]?.location.path;
    if (entries.length === 0 || !volume) {
      showInvalidDrop("browser.drop.invalidTarget");
      return;
    }
    void startOperation({
      kind: "copy",
      sources: [],
      volume,
      entries,
      destination,
      preserveTimestamps: settings?.operations.preserveTimestamps ?? true,
      verifyCopy: settings?.operations.verifyCopy ?? false,
    });
    return;
  }
  if (
    targetVolumeFolder &&
    ["folder", "current", "breadcrumb", "pathbar", "column"].includes(target.kind)
  ) {
    if (!volumeWritableForTarget(target)) {
      showInvalidDrop("browser.reason.volumeReadOnly");
      return;
    }
    if (effect === "link") {
      showInvalidDrop("browser.reason.volumeUnsupported");
      return;
    }
    const kind = effect === "move" ? "move" : "copy";
    void startOperation({
      kind,
      sources: source.paths,
      volume: targetVolumeFolder,
      preserveTimestamps: settings?.operations.preserveTimestamps ?? true,
      verifyCopy: kind === "move" ? true : (settings?.operations.verifyCopy ?? false),
    });
    return;
  }
  switch (target.kind) {
    case "tab": {
      const folder = source.entries.find((entry) => entry.kind === "folder");
      const folderPath =
        folder?.id ??
        (source.paths.every((path) => !path.includes(".")) ? source.paths[0] : undefined);
      if (folderPath) {
        browser.createTab(localLocation(folderPath), { activate: true });
        announceGlobal(t("browser.drag.openedNewTab"));
      } else {
        showInvalidDrop("browser.drop.tabNeedsFolder");
      }
      return;
    }
    case "favorites": {
      for (const entry of source.entries) {
        if (entry.kind !== "folder") continue;
        const already = browser.favorites.some((favorite) => favorite.path === entry.id);
        if (!already) {
          void browser.toggleFavorite({ path: entry.id, name: entry.name, kind: "folder" });
        }
      }
      return;
    }
    case "tag": {
      const tagId = target.path;
      if (!tagId) return;
      void useTagsStore.getState().setTagsForPaths(source.paths, [tagId], []);
      return;
    }
    case "smart-folder": {
      showInvalidDrop("browser.drop.smartFolderNoOp");
      return;
    }
    case "trash": {
      requestTrashForPaths(source.paths);
      return;
    }
    default: {
      const destination =
        target.path ?? (tabId ? browser.tabs.find((tab) => tab.id === tabId)?.location.path : "");
      if (!destination && target.kind !== "current") {
        showInvalidDrop("browser.drop.invalidTarget");
        return;
      }
      if (source.originLocation.provider === "archive") {
        const innerPaths = source.entries
          .map((entry) => parseArchiveEntryId(entry.id)?.inner ?? null)
          .filter((inner): inner is string => inner !== null);
        if (innerPaths.length === 0 || !destination) {
          showInvalidDrop("browser.drop.invalidTarget");
          return;
        }
        if (!destination) return;
        const settings = useSettingsStore.getState().settings;
        void startOperation({
          kind: "extract",
          sources: [],
          archive: source.originLocation.path,
          entries: innerPaths,
          destination,
          preserveTimestamps: settings?.operations.preserveTimestamps ?? true,
        });
        return;
      }
      if (effect === "link") {
        if (!destination) {
          showInvalidDrop("browser.drop.invalidTarget");
          return;
        }
        void createLinksInFolder(source.paths, destination, "default");
        return;
      }
      const kind = effect === "copy" ? "copy" : "move";
      const settings = useSettingsStore.getState().settings;
      void startOperation({
        kind,
        sources: source.paths,
        destination: destination || undefined,
        preserveTimestamps: settings?.operations.preserveTimestamps ?? true,
        verifyCopy: settings?.operations.verifyCopy ?? false,
      });
    }
  }
}

export function requestTrashForPaths(sources: string[]): void {
  if (sources.length === 0) return;
  const confirm = useSettingsStore.getState().settings?.general.confirmTrash ?? true;
  if (!confirm) {
    void startOperation({ kind: "trash", sources });
    return;
  }
  useDragStore.setState({ pendingTrash: { sources: [...sources] } });
}

export function confirmPendingTrash(): void {
  const pending = useDragStore.getState().pendingTrash;
  if (!pending) return;
  void startOperation({ kind: "trash", sources: pending.sources });
  useDragStore.setState({ pendingTrash: null });
}

export function cancelPendingTrash(): void {
  if (useDragStore.getState().pendingTrash) useDragStore.setState({ pendingTrash: null });
}

export function chooseRightDrop(effect: DragEffect): void {
  const menu = useDragStore.getState().rightDropMenu;
  if (!menu) return;
  const target = menu.target;
  if (effect === "copy") {
    performDrop(menu.source, { ...target }, "copy", true);
  } else if (effect === "link") {
    performDrop(menu.source, { ...target }, "link", true);
  } else if (effect === "move") {
    performDrop(menu.source, { ...target }, "move", true);
  }
  useDragStore.setState({ rightDropMenu: null });
}

export function cancelRightDrop(): void {
  if (useDragStore.getState().rightDropMenu) useDragStore.setState({ rightDropMenu: null });
}

export function cancelDrag(): void {
  clearSpringTimer();
  clearHighlight();
  closeSpringLevels(true);
  const state = useDragStore.getState();
  if (state.springStack.length > 0) {
    // closeSpringLevels already restored history; clear residual stack.
    useDragStore.setState({ springStack: [] });
  }
  if (state.pendingTrash) {
    // Pending Trash confirmation is independent of drag state.
  }
  cancelCandidate();
  endDragState();
}

// ---------------------------------------------------------------------------
// OS drag-out bridge (item 4.11)
// ---------------------------------------------------------------------------

export async function triggerOsDragOut(
  paths: string[],
  options: { allowMove: boolean },
): Promise<string> {
  if (paths.length === 0) return "cancelled";
  try {
    const result = await api.startDragOut(paths, options.allowMove);
    if (result === "move") {
      const message = t("browser.drag.osMoveDone", { count: paths.length });
      useToastStore.getState().push({
        title: message,
        tone: "success",
        durationMs: 3200,
      });
      announceGlobal(message);
      // Refresh source folders so moved-out items disappear without waiting
      // for the next external watcher event.
      const browser = useBrowserStore.getState();
      for (const tab of browser.tabs) {
        if (tab.location.provider === "local") {
          const ownsSource = paths.some(
            (path) =>
              path.startsWith(`${tab.location.path}\\`) || path.startsWith(`${tab.location.path}/`),
          );
          if (ownsSource) void browser.refresh(tab.id);
        }
      }
    } else if (result === "copy") {
      announceGlobal(t("browser.drag.osCopyDone", { count: paths.length }));
    }
    return result;
  } catch (error) {
    useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.drag.osDragFailed"));
    return "failed";
  }
}

function maybeStartOsDragOut(x: number, y: number): boolean {
  if (!isTauriRuntime() || osDragStarting) return false;
  const state = useDragStore.getState();
  if (!state.active || !state.source) return false;
  const width = typeof window !== "undefined" ? window.innerWidth : 0;
  const height = typeof window !== "undefined" ? window.innerHeight : 0;
  const outside = x <= 0 || y <= 0 || x >= width || y >= height;
  if (!outside) return false;
  osDragStarting = true;
  const source = state.source;
  const paths = source.paths;
  const allowMove = state.effect !== "copy";
  clearHighlight();
  closeSpringLevels(true);
  endDragState();
  cancelCandidate();
  if (source.originLocation.provider === "volume") {
    void (async () => {
      try {
        const stagedPaths: string[] = [];
        for (const entry of source.entries) {
          const staged = await api.stageVolumeEntry(entry.id);
          stagedPaths.push(staged.path);
        }
        await triggerOsDragOut(stagedPaths, { allowMove: false });
      } catch (error) {
        useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.drag.osDragFailed"));
      } finally {
        osDragStarting = false;
      }
    })();
    return true;
  }
  void triggerOsDragOut(paths, { allowMove }).finally(() => {
    osDragStarting = false;
  });
  return true;
}

// ---------------------------------------------------------------------------
// External OS drag-in bridge (item 4.12)
// ---------------------------------------------------------------------------

export function updateExternalDrag(paths: string[], x: number, y: number): void {
  if (paths.length === 0) return;
  const browser = useBrowserStore.getState();
  const tab = browser.tabs.find((item) => item.id === browser.activeTabId);
  const state = useDragStore.getState();
  if (!state.active || !state.external) {
    dragSession += 1;
    springBase = null;
    springHoverPath = null;
    modifiers = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    useDragStore.setState({
      active: true,
      external: true,
      button: 0,
      pointerId: null,
      x,
      y,
      source: {
        tabId: tab?.id ?? "",
        entries: [],
        paths: [...paths],
        originLocation:
          tab?.location && tab.location.provider !== "volume"
            ? tab.location
            : { provider: "local", path: "", display: "" },
        originHistoryIndex: tab?.historyIndex ?? 0,
      },
      externalPaths: [...paths],
      target: null,
      effect: "none",
      sameVolume: true,
      previewName: pathBaseName(paths[0] ?? ""),
      previewKind: "file",
      previewCount: paths.length,
      springStack: [],
    });
    document.body.dataset.dragActive = "true";
  } else {
    useDragStore.setState({ x, y, externalPaths: [...paths] });
  }
  applyHover(x, y, dragSession);
}

export function completeExternalDrop(paths: string[], x: number, y: number): void {
  const state = useDragStore.getState();
  if (!state.active || !state.external) {
    updateExternalDrag(paths, x, y);
  }
  const live = useDragStore.getState();
  const source = live.source;
  if (!source) {
    endDragState();
    return;
  }
  clearHighlight();
  clearSpringTimer();
  closeSpringLevels(true);
  const target = live.target;
  if (!target) {
    endDragState();
    return;
  }
  const browser = useBrowserStore.getState();
  const validation = validateDrop(sourceItemsFor(source, paths), target, {
    platform: browser.platform,
    provider: "local",
  });
  if (!validation.valid) {
    showInvalidDrop(validation.reason);
    endDragState();
    return;
  }
  const externalSource: DragSourceInfo = {
    ...source,
    entries: [],
    paths: [...paths],
  };
  performDrop(externalSource, target, live.effect, validation.valid);
  endDragState();
}

export function cancelExternalDrag(): void {
  if (useDragStore.getState().external) cancelDrag();
}

// ---------------------------------------------------------------------------
// Candidate + global pointer listeners (item 4.07)
// ---------------------------------------------------------------------------

function cleanupCandidate(): void {
  if (candidate?.longPressTimer) clearTimeout(candidate.longPressTimer);
  candidate = null;
  window.removeEventListener("pointermove", onWindowPointerMove);
  window.removeEventListener("pointerup", onWindowPointerUp);
  window.removeEventListener("pointercancel", onWindowPointerCancel);
  window.removeEventListener("keydown", onCandidateKeyDown, true);
}

function cancelCandidate(): void {
  cleanupCandidate();
}

function onCandidateKeyDown(event: KeyboardEvent): void {
  if (event.key === "Escape" && candidate) {
    cancelCandidate();
  }
}

function onWindowContextMenu(event: MouseEvent): void {
  const state = useDragStore.getState();
  // Suppress native browser context menus for right-button drag candidates and
  // while the custom right-drag menu is open; plain right-clicks synthesize a
  // contextmenu event on pointerup so Radix menus still open on every platform.
  if (
    suppressContextMenu ||
    state.active ||
    state.rightDropMenu ||
    (candidate && candidate.button === 2)
  ) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function ensureContextSuppressor(): void {
  if (contextSuppressorInstalled || typeof window === "undefined") return;
  window.addEventListener("contextmenu", onWindowContextMenu, true);
  contextSuppressorInstalled = true;
}

function onWindowPointerMove(event: PointerEvent): void {
  if (candidate && event.pointerId === candidate.pointerId) {
    const dx = event.clientX - candidate.startX;
    const dy = event.clientY - candidate.startY;
    const distance = Math.hypot(dx, dy);
    if (candidate.longPressTimer && distance > DRAG_THRESHOLD_PX) {
      clearTimeout(candidate.longPressTimer);
      candidate.longPressTimer = null;
    }
    if (!useDragStore.getState().active) {
      if (distance > DRAG_THRESHOLD_PX) {
        modifiers = {
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
        };
        startDragFromCandidate(event);
      }
      return;
    }
  }
  const state = useDragStore.getState();
  if (!state.active || state.external) return;
  if (state.pointerId !== null && event.pointerId !== state.pointerId) return;
  modifiers = {
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  };
  useDragStore.setState({ x: event.clientX, y: event.clientY });
  if (maybeStartOsDragOut(event.clientX, event.clientY)) return;
  autoScrollAt(event.clientX, event.clientY);
  applyHover(event.clientX, event.clientY, dragSession);
}

function onWindowPointerUp(event: PointerEvent): void {
  const currentCandidate = candidate;
  const wasRightClick =
    currentCandidate?.button === 2 &&
    !useDragStore.getState().active &&
    !currentCandidate.longPressed;
  if (currentCandidate && event.pointerId === currentCandidate.pointerId) {
    if (currentCandidate.longPressTimer) clearTimeout(currentCandidate.longPressTimer);
    if (currentCandidate.longPressed) {
      suppressContextMenu = true;
    }
  }
  const state = useDragStore.getState();
  if (
    state.active &&
    !state.external &&
    (state.pointerId === null || event.pointerId === state.pointerId)
  ) {
    const rightDrag = state.button === 2;
    finishInternalDrag(event);
    if (rightDrag) {
      suppressContextMenu = true;
      setTimeout(() => {
        suppressContextMenu = false;
      }, 0);
    }
    cleanupCandidate();
    return;
  }
  const clickElement = wasRightClick ? currentCandidate?.element : null;
  cleanupCandidate();
  if (wasRightClick && clickElement) {
    // Re-open the normal context menu for a plain right-click.
    clickElement.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: event.clientX,
        clientY: event.clientY,
      }),
    );
  }
}

function onWindowPointerCancel(): void {
  if (useDragStore.getState().active) cancelDrag();
  cleanupCandidate();
}

function attachCandidateListeners(): void {
  ensureContextSuppressor();
  window.addEventListener("pointermove", onWindowPointerMove);
  window.addEventListener("pointerup", onWindowPointerUp);
  window.addEventListener("pointercancel", onWindowPointerCancel);
  window.addEventListener("keydown", onCandidateKeyDown, true);
}

/** React pointerdown handler for view containers. */
export function beginDragCandidate(
  event: React.PointerEvent<HTMLElement>,
  tab: { id: string; provider?: string; location: TabLocation },
  resolveEntry?: (id: string) => Entry | null,
): void {
  if (event.button !== 0 && event.button !== 2) return;
  if (!["local", "search", "smart-folder", "gallery"].includes(tab.location.provider)) return;
  const target = event.target as HTMLElement | null;
  if (!target) return;
  const row = target.closest<HTMLElement>("[data-entry-id]");
  const id = row?.dataset.entryId;
  if (!id || !row) return;
  const interactive = target.closest(
    "[data-checkbox-overlay], button, input, select, textarea, [role='checkbox'], [contenteditable='true']",
  );
  if (interactive && interactive !== row) return;
  const browser = useBrowserStore.getState();
  const liveTab = browser.tabs.find((item) => item.id === tab.id);
  const entry = resolveEntry?.(id) ?? liveTab?.entries.find((item) => item.id === id) ?? null;
  if (!entry) return;
  cancelCandidate();
  candidate = {
    pointerId: event.pointerId,
    button: event.button,
    startX: event.clientX,
    startY: event.clientY,
    tabId: tab.id,
    entry,
    element: row,
    resolveEntry,
    pointerType: event.pointerType,
    longPressTimer: null,
    longPressed: false,
  };
  if (event.pointerType === "touch" || event.pointerType === "pen") {
    candidate.longPressTimer = setTimeout(() => {
      if (!candidate || useDragStore.getState().active) return;
      candidate.longPressed = true;
      const rect = row?.getBoundingClientRect();
      row?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: rect ? rect.left + rect.width / 2 : event.clientX,
          clientY: rect ? rect.top + rect.height / 2 : event.clientY,
        }),
      );
    }, LONG_PRESS_MS);
  }
  attachCandidateListeners();
}

// ---------------------------------------------------------------------------
// Helpers exported for views/tests
// ---------------------------------------------------------------------------

export function isRightDragMenuTarget(target: DragTargetState): boolean {
  return Boolean(target.kind);
}

export function dragEffectLabel(effect: DragEffect, target: DragTargetState | null): string {
  return t(effectLabelKey(effect, targetLabel(target)), {
    name: targetLabel(target) || t("browser.drag.here"),
  });
}

export function springDropTargetPathForTest(): string | null {
  return springHoverPath;
}

export { splitPathSegments };
