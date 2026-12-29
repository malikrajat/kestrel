import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAnnouncer } from "@/components/a11y/LiveRegion";
import { SkipLinks } from "@/components/a11y/SkipLinks";
import { PathBar } from "@/components/browser/AddressBar";
import { DragOverlay } from "@/components/browser/DragOverlay";
import { InlineRenameOverlay } from "@/components/browser/InlineRenameOverlay";
import { KestrelLogo } from "@/components/icons";
import { Banner, Button, ResizablePanel, Spinner, ToastViewport } from "@/components/ui";
import { t } from "@/i18n";
import { api, isTauriRuntime, toErrorEnvelope } from "@/lib/ipc/client";
import { subscribeIpcEvent } from "@/lib/ipc/events";
import type { UpdateDownloadProgress } from "@/lib/ipc/types";
import { comboMatchesEvent, resolveConfiguredAction } from "@/lib/keymap";
import { galleryLocation } from "@/lib/search/searchTab";
import { applyTheme, resolveTheme, watchSystemTheme } from "@/lib/theme";
import { viewDefinition } from "@/lib/views";
import { toggleFullscreen } from "@/lib/window";
import { useActionsStore } from "@/stores/actions";
import {
  homeLocation,
  localLocation,
  recentsLocation,
  resolveTabEntry,
  resolveTabSelectionEntries,
  useBrowserStore,
} from "@/stores/browser";
import { copySelection, cutSelection, useClipboardStore } from "@/stores/clipboard";
import {
  cancelDrag,
  cancelExternalDrag,
  completeExternalDrop,
  requestTrashForPaths,
  updateExternalDrag,
} from "@/stores/drag";
import { useLinksStore } from "@/stores/links";
import { initNearby } from "@/stores/nearby";
import { useNetworkStore } from "@/stores/network";
import { initOperations, useOperationsStore } from "@/stores/operations";
import { usePlatformStore } from "@/stores/platform";
import { usePreviewStore } from "@/stores/preview";
import { useQuickActionsStore } from "@/stores/quickActions";
import {
  requestGetInfoForSelection,
  requestRenameForSelection,
  useRenameStore,
} from "@/stores/rename";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { useTagsStore } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";
import { useUpdatesStore } from "@/stores/updates";
import { CommandBar } from "./CommandBar";
import { ContentHost } from "./ContentHost";
import { DialogHost } from "./DialogHost";
import { RightPane } from "./RightPane";
import { Sidebar, SidebarRail } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TitleBar } from "./TitleBar";

const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 520;
const PANE_MIN = 200;
const PANE_MAX = 720;

function detectWindowLabel(): string {
  if (typeof window === "undefined") return "main";
  if (isTauriRuntime()) {
    try {
      return getCurrentWindow().label;
    } catch {
      return "main";
    }
  }
  return new URLSearchParams(window.location.search).get("window") ?? "main";
}

/**
 * Application shell: custom title bar with tabs, responsive command bar,
 * resizable sidebar/right panes, browser content host, path bar, status bar,
 * settings dialog and toasts.
 */
export function AppShell() {
  const settings = useSettingsStore((state) => state.settings);
  const appInfo = useSettingsStore((state) => state.appInfo);
  const status = useSettingsStore((state) => state.status);
  const loadError = useSettingsStore((state) => state.loadError);
  const load = useSettingsStore((state) => state.load);
  const mutate = useSettingsStore((state) => state.mutate);
  const saving = useSettingsStore((state) => state.saving);
  const devView = useUiStore((state) => state.devView);
  const openSettings = useUiStore((state) => state.openSettings);
  const beginAddressEdit = useUiStore((state) => state.beginAddressEdit);
  const { announce } = useAnnouncer();
  const [windowLabel] = useState(detectWindowLabel);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );

  const [sidebarDraft, setSidebarDraft] = useState<number | null>(null);
  const [previewDraft, setPreviewDraft] = useState<number | null>(null);
  const [detailsDraft, setDetailsDraft] = useState<number | null>(null);
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  const updatesAutoChecked = useRef(false);
  const windowRevealed = useRef(false);
  const platformAppearance = usePlatformStore((state) => state.appearance);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (useSettingsStore.getState().status === "idle") void load();
  }, [load]);

  // Startup release check: ask GitHub once the shell has painted and idle
  // work begins, so the network request never competes with the first folder
  // render, then surface a toast (owner request) when a newer release exists.
  useEffect(() => {
    if (!settings || !appInfo || updatesAutoChecked.current) return;
    if (import.meta.env.MODE === "test") {
      updatesAutoChecked.current = true;
      return;
    }
    if (!(settings.updates.autoCheck && settings.updates.updateChecksEnabled)) {
      updatesAutoChecked.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      if (updatesAutoChecked.current) return;
      updatesAutoChecked.current = true;
      void useUpdatesStore.getState().check({ manual: false });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [settings, appInfo]);

  // Download progress events from the update downloader.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return subscribeIpcEvent<UpdateDownloadProgress>({
      tauriEvent: "update-download-progress",
      onPayload: (progress) => useUpdatesStore.getState().handleProgress(progress),
    });
  }, []);

  // Phase 9: load normalized platform capabilities, OS appearance, terminals
  // and WSL distributions once so the UI never branches on the host OS.
  useEffect(() => {
    void usePlatformStore.getState().load();
    const onFocus = () => {
      void usePlatformStore.getState().refreshAppearance();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // Re-apply theme+system accent and bridge dark/high-contrast state to the
  // native window frame (item 9.12).
  useEffect(() => {
    if (!settings) return;
    applyTheme(settings, platformAppearance?.dark, platformAppearance?.highContrast);
    if (isTauriRuntime()) {
      const effective = resolveTheme(
        settings.appearance.theme,
        platformAppearance?.dark ?? window.matchMedia("(prefers-color-scheme: dark)").matches,
      );
      void api
        .syncWindowTheme(effective === "dark", platformAppearance?.highContrast ?? false)
        .catch(() => {});
    }
  }, [settings, platformAppearance?.dark, platformAppearance?.highContrast]);

  // Native startup windows are created hidden so the saved position, size and
  // maximized state are restored before anything is visible. Reveal the window
  // once the shell (or its load-error screen) has real content to paint, so it
  // appears directly on its restored monitor without a white box or a jump.
  useEffect(() => {
    if (windowRevealed.current) return;
    const shellReady = settings !== null && appInfo !== null;
    const loadFailed = status === "error" || loadError !== null;
    if (!shellReady && !loadFailed) return;
    windowRevealed.current = true;
    void api.showWindowReady().catch((error) => {
      console.warn("showWindowReady failed", error);
    });
  }, [settings, appInfo, status, loadError]);

  // Re-resolve system theme when the OS switches light/dark.
  useEffect(() => {
    return watchSystemTheme(() => {
      const current = useSettingsStore.getState().settings;
      const appearance = usePlatformStore.getState().appearance;
      if (current) applyTheme(current, undefined, appearance?.highContrast);
    });
  }, []);

  // Focus-debug outline for dev builds / debug overlay.
  useEffect(() => {
    document.documentElement.dataset.focusDebug = String(settings?.advanced.debugOverlay ?? false);
  }, [settings?.advanced.debugOverlay]);

  // Phase 14.08: icon pack/theme attribute for CSS treatment.
  useEffect(() => {
    document.documentElement.dataset.iconTheme = settings?.extras?.iconTheme ?? "system";
  }, [settings?.extras?.iconTheme]);

  // Phase 5 operation events: subscribe to engine updates, load job history
  // and crash-recovery summary.
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    void initOperations().then((fn) => {
      if (cancelled) fn();
      else cleanup = fn;
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  // Phase 6: prime tag definitions and OS new-file templates once.
  useEffect(() => {
    void useTagsStore.getState().loadTags();
    void useRenameStore.getState().loadTemplates();
  }, []);

  // Phase 8: prime search index status, Smart Folders, recent searches and
  // Gallery sources once the shell mounts.
  useEffect(() => {
    void useSearchStore.getState().init();
  }, []);

  // Phase 10: prime This PC drives/cloud roots/recent servers once.
  useEffect(() => {
    void useNetworkStore.getState().initialize();
  }, []);

  // Phase 12: subscribe to Nearby Transfer events, prime device status/jobs
  // and the custom actions catalog once.
  useEffect(() => {
    const cleanup = initNearby();
    void useActionsStore.getState().loadCatalog();
    return cleanup;
  }, []);

  // Live-update search/Smart Folder/Gallery tabs whenever the index changes.
  const indexVersion = useSearchStore((state) => state.indexVersion);
  useEffect(() => {
    if (indexVersion > 0) {
      void useBrowserStore.getState().refreshVirtualTabs();
    }
  }, [indexVersion]);

  // Clipboard adoption: sync OS file clipboard on focus and external changes.
  useEffect(() => {
    const sync = () => void useClipboardStore.getState().refreshFromOs();
    void sync();
    window.addEventListener("focus", sync);
    window.addEventListener("kestrel-clipboard-changed", sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("kestrel-clipboard-changed", sync);
    };
  }, []);

  // OS drag-in bridge (item 4.12): Tauri native drag-drop events feed the same
  // hover/spring/drop pipeline as the pointer engine.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload as
            | { type: "enter" | "over"; paths: string[]; position: { x: number; y: number } }
            | { type: "drop"; paths: string[]; position: { x: number; y: number } }
            | { type: "leave" };
          if (payload.type === "leave") {
            cancelExternalDrag();
            return;
          }
          const scale = window.devicePixelRatio || 1;
          const x = payload.position.x / scale;
          const y = payload.position.y / scale;
          if (payload.type === "drop") {
            completeExternalDrop(payload.paths, x, y);
          } else {
            updateExternalDrag(payload.paths, x, y);
          }
        }),
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Mouse back/forward buttons (item 4.14).
  useEffect(() => {
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      const browser = useBrowserStore.getState();
      const activeTab = browser.tabs.find((tab) => tab.id === browser.activeTabId);
      if (!activeTab || useUiStore.getState().devView !== "shell") return;
      event.preventDefault();
      void browser.reverseNavigate(activeTab.id, event.button === 3 ? "back" : "forward");
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, []);

  // Closing the native window (Alt+F4 / X) removes the saved session first.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        await useBrowserStore.getState().closeWindow();
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const cycleFocus = useCallback(
    (reverse: boolean) => {
      // Deterministic region order per Appendix A: sidebar -> toolbar -> content -> panes -> status.
      const order = [
        "sidebar",
        "toolbar",
        "content",
        "content-secondary",
        "preview",
        "details",
        "status",
      ];
      const all = Array.from(document.querySelectorAll<HTMLElement>("[data-focus-region]"));
      const regions = [
        ...order
          .map((name) => all.find((el) => el.dataset.focusRegion === name))
          .filter((el): el is HTMLElement => Boolean(el)),
        ...all.filter((el) => !order.includes(el.dataset.focusRegion ?? "")),
      ];
      if (regions.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const currentRegion = active?.closest<HTMLElement>("[data-focus-region]") ?? null;
      const currentIndex = currentRegion ? regions.indexOf(currentRegion) : -1;
      const nextIndex = reverse
        ? currentIndex <= 0
          ? regions.length - 1
          : currentIndex - 1
        : (currentIndex + 1) % regions.length;
      const next = regions[nextIndex];
      if (!next) return;
      next.focus();
      const region = next.dataset.focusRegion ?? "";
      useUiStore.getState().setActiveRegion(region);
      announce(t("status.focusRegion", { region }));
    },
    [announce],
  );

  // Global shell + browser shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "F11") {
        event.preventDefault();
        void toggleFullscreen();
        return;
      }
      if (event.key === "F1" && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        const ui = useUiStore.getState();
        if (ui.helpOpen) ui.closeHelp();
        else ui.openHelp();
        return;
      }
      if (usePreviewStore.getState().quickLookOpen) {
        // Quick Look owns its own keyboard handling/focus trap while open.
        return;
      }
      // Phase 14.02: command palette opens from anywhere in the shell.
      if (
        useUiStore.getState().devView === "shell" &&
        ((event.ctrlKey && event.shiftKey && !event.altKey && event.code === "KeyP") ||
          (event.ctrlKey && !event.shiftKey && !event.altKey && event.code === "KeyK"))
      ) {
        event.preventDefault();
        const ui = useUiStore.getState();
        if (ui.commandPaletteOpen) ui.closeCommandPalette();
        else ui.openCommandPalette();
        return;
      }
      if (event.key === "F6" && !(useBrowserStore.getState().splitEnabled && !event.shiftKey)) {
        event.preventDefault();
        cycleFocus(event.shiftKey);
        return;
      }
      if (event.key === "Escape" && useUiStore.getState().addressEditing) {
        event.preventDefault();
        useUiStore.getState().endAddressEdit();
        return;
      }
      const target = event.target as HTMLElement | null;
      const keyLower = event.key.toLowerCase();
      const searchFocused =
        typeof target?.getAttribute === "function" &&
        target.getAttribute("data-testid") === "search-input";
      const presetForSearch =
        useSettingsStore.getState().settings?.general.keyboardPreset ?? "windows";
      if (
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        (keyLower === "f" || (keyLower === "e" && presetForSearch !== "macos-style"))
      ) {
        if (searchFocused) return;
        event.preventDefault();
        useUiStore.getState().focusSearch();
        return;
      }
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing) return;
      if (event.defaultPrevented) return;
      if (
        event.key === "F3" &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        useUiStore.getState().focusSearch();
        return;
      }

      const key = event.key.toLowerCase();
      const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
      const alt = event.altKey && !event.ctrlKey && !event.metaKey;
      const browser = useBrowserStore.getState();
      const currentSettings = useSettingsStore.getState().settings;
      const activeTab = browser.tabs.find((tab) => tab.id === browser.activeTabId) ?? null;
      const isShell = useUiStore.getState().devView === "shell";
      const activeLocal =
        isShell &&
        activeTab &&
        (activeTab.location.provider === "local" ||
          activeTab.location.provider === "volume" ||
          activeTab.location.provider === "archive");
      const previewEnabled = currentSettings?.preview.quickLookEnabled !== false;

      if (
        isShell &&
        activeTab &&
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === "Space"
      ) {
        event.preventDefault();
        usePreviewStore.getState().toggleQuickLookFullscreen();
        return;
      }

      // Phase 14.01: split-view F5/F6 copy/move defaults (rebindable via the
      // keybinding editor; pane switching uses Ctrl+Shift+Left/Right or F6
      // focus cycling when split is disabled).
      if (isShell && activeTab && browser.splitEnabled) {
        const bindings = currentSettings?.extras?.keybindings ?? [];
        const input = {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        };
        const matchesBinding = (action: string, fallback: (e: KeyboardEvent) => boolean) => {
          const override = bindings.find((item) => item.action === action);
          if (override) return comboMatchesEvent(override.combo, input);
          return fallback(event);
        };
        const isBareF = (code: string) => (e: KeyboardEvent) =>
          !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.code === code;
        if (matchesBinding("copyToOtherPane", isBareF("F5"))) {
          event.preventDefault();
          void browser.copyMoveToOtherPane(activeTab.id, false);
          return;
        }
        if (matchesBinding("moveToOtherPane", isBareF("F6"))) {
          event.preventDefault();
          void browser.copyMoveToOtherPane(activeTab.id, true);
          return;
        }
        if (
          event.shiftKey &&
          event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          (event.code === "ArrowLeft" || event.code === "ArrowRight")
        ) {
          event.preventDefault();
          const target: "primary" | "secondary" =
            event.code === "ArrowLeft" ? "primary" : "secondary";
          if (browser.activePane !== target) browser.setActivePane(target);
          return;
        }
      }

      // Phase 4 keymap-aware clipboard/selection/navigation commands.
      const preset = currentSettings?.general.keyboardPreset ?? "windows";
      const keyAction = resolveConfiguredAction(
        preset,
        {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        },
        currentSettings?.extras?.keybindings,
      );
      if (isShell && activeTab && keyAction) {
        if (keyAction === "commandPalette") {
          event.preventDefault();
          const ui = useUiStore.getState();
          if (ui.commandPaletteOpen) ui.closeCommandPalette();
          else ui.openCommandPalette();
          return;
        }
        if (keyAction === "newTab") {
          event.preventDefault();
          browser.createTab();
          return;
        }
        if (keyAction === "newWindow") {
          event.preventDefault();
          void (async () => {
            try {
              await browser.saveSessionNow();
              await api.createKestrelWindow(null);
            } catch (error) {
              useToastStore.getState().pushError(toErrorEnvelope(error));
            }
          })();
          return;
        }
        if (keyAction === "closeTab") {
          event.preventDefault();
          browser.closeTab(activeTab.id);
          return;
        }
        if (keyAction === "reopenTab") {
          event.preventDefault();
          browser.reopenClosedTab();
          return;
        }
        if (keyAction === "toggleSidebar") {
          event.preventDefault();
          void mutate((current) => ({
            ...current,
            shell: { ...current.shell, sidebarCollapsed: !current.shell.sidebarCollapsed },
          }));
          return;
        }
        if (keyAction === "togglePreviewPane") {
          event.preventDefault();
          void mutate((current) => ({
            ...current,
            shell: { ...current.shell, previewPaneOpen: !current.shell.previewPaneOpen },
          }));
          return;
        }
        if (keyAction === "toggleDetailsPane") {
          event.preventDefault();
          void mutate((current) => ({
            ...current,
            shell: { ...current.shell, detailsPaneOpen: !current.shell.detailsPaneOpen },
          }));
          return;
        }
        if (keyAction === "openSettings") {
          event.preventDefault();
          openSettings();
          return;
        }
        if (keyAction === "goHome") {
          event.preventDefault();
          void browser.navigate(activeTab.id, homeLocation(), { recordRecent: false });
          return;
        }
        if (keyAction === "goRecents") {
          event.preventDefault();
          void browser.navigate(activeTab.id, recentsLocation(), { recordRecent: false });
          return;
        }
        if (keyAction === "goGallery") {
          event.preventDefault();
          void browser.navigate(activeTab.id, galleryLocation(), { recordRecent: false });
          return;
        }
        if (keyAction === "openInNewTab") {
          event.preventDefault();
          const targetId = activeTab.activeId ?? activeTab.selection[0] ?? null;
          const entry = resolveTabEntry(activeTab.id, targetId);
          if (entry?.kind === "folder" && entry.location.provider === "local") {
            browser.createTab(localLocation(entry.id), { activate: true });
          } else if (entry) {
            void browser.openEntry(activeTab.id, entry);
          }
          return;
        }
        if (keyAction === "selectNone") {
          event.preventDefault();
          browser.clearSelection(activeTab.id);
          return;
        }
        if (keyAction === "sortAscending") {
          event.preventDefault();
          browser.updateViewPrefs(activeTab.id, { sortDir: "asc" });
          return;
        }
        if (keyAction === "sortDescending") {
          event.preventDefault();
          browser.updateViewPrefs(activeTab.id, { sortDir: "desc" });
          return;
        }
        if (keyAction === "newTextDocument") {
          event.preventDefault();
          const canCreate =
            activeTab.location.provider === "local" ||
            (activeTab.location.provider === "volume" &&
              activeTab.volumeInfo?.writeEnabled === true);
          if (canCreate && !useRenameStore.getState().session) {
            void useRenameStore.getState().createNewItem(activeTab.id, "textDocument");
          }
          return;
        }
        if (keyAction === "splitPane") {
          event.preventDefault();
          browser.toggleSplitPane();
          return;
        }
        if (keyAction === "toggleSplitOrientation") {
          if (!browser.splitEnabled) return;
          event.preventDefault();
          browser.setSplitOrientation(
            browser.splitOrientation === "horizontal" ? "vertical" : "horizontal",
          );
          return;
        }
        if (keyAction === "toggleLinkedNavigation") {
          if (!browser.splitEnabled) return;
          event.preventDefault();
          browser.setLinkedNavigation(!browser.linkedNavigation);
          return;
        }
        if (keyAction === "batchRename") {
          event.preventDefault();
          const paths = activeTab.selection.length
            ? activeTab.selection
            : activeTab.activeId
              ? [activeTab.activeId]
              : [];
          if (paths.length > 0) useUiStore.getState().openBatchRename(paths);
          return;
        }
        if (keyAction === "powerTools") {
          event.preventDefault();
          useUiStore.getState().openPowerTools();
          return;
        }
        if (keyAction === "pinTab") {
          event.preventDefault();
          browser.togglePinTab(activeTab.id);
          return;
        }
        if (keyAction === "copyToOtherPane" && browser.splitEnabled) {
          event.preventDefault();
          void browser.copyMoveToOtherPane(activeTab.id, false);
          return;
        }
        if (keyAction === "moveToOtherPane" && browser.splitEnabled) {
          event.preventDefault();
          void browser.copyMoveToOtherPane(activeTab.id, true);
          return;
        }
        if (keyAction === "copy" && activeTab.selection.length > 0) {
          event.preventDefault();
          void copySelection(activeTab.id);
          return;
        }
        if (keyAction === "cut" && activeTab.selection.length > 0) {
          event.preventDefault();
          void cutSelection(activeTab.id);
          return;
        }
        if (keyAction === "paste") {
          event.preventDefault();
          void useClipboardStore.getState().paste(activeTab.id);
          return;
        }
        if (keyAction === "pasteMove") {
          event.preventDefault();
          void useClipboardStore.getState().paste(activeTab.id, null, { move: true });
          return;
        }
        if (keyAction === "pasteShortcut") {
          event.preventDefault();
          void useLinksStore.getState().pasteShortcut(activeTab.id);
          return;
        }
        if (keyAction === "makeAlias") {
          event.preventDefault();
          void (async () => {
            if (activeTab.location.provider !== "local") return;
            const tab = useBrowserStore.getState().tabs.find((item) => item.id === activeTab.id);
            if (!tab) return;
            const paths =
              tab.selection.length > 0 ? tab.selection : tab.activeId ? [tab.activeId] : [];
            await useLinksStore.getState().makeAlias(tab.id, paths, "default");
          })();
          return;
        }
        if (keyAction === "showOriginal") {
          event.preventDefault();
          void (async () => {
            const tab = useBrowserStore.getState().tabs.find((item) => item.id === activeTab.id);
            if (!tab) return;
            const targetId = tab.activeId ?? tab.selection[0];
            const entry = tab.entries.find((item) => item.id === targetId);
            if (!entry) return;
            await useLinksStore.getState().showOriginal(tab.id, entry);
          })();
          return;
        }
        if (keyAction === "duplicate") {
          event.preventDefault();
          void useRenameStore.getState().duplicateSelection(activeTab.id);
          return;
        }
        if (keyAction === "rename") {
          event.preventDefault();
          requestRenameForSelection(activeTab.id);
          return;
        }
        if (keyAction === "properties") {
          event.preventDefault();
          requestGetInfoForSelection(activeTab.id);
          return;
        }
        if (keyAction === "newFolder") {
          event.preventDefault();
          const canCreate =
            activeTab.location.provider === "local" ||
            (activeTab.location.provider === "volume" &&
              activeTab.volumeInfo?.writeEnabled === true);
          if (canCreate && !useRenameStore.getState().session) {
            void useRenameStore.getState().createNewItem(activeTab.id, "folder");
          }
          return;
        }
        if (keyAction === "undo") {
          event.preventDefault();
          if (activeTab.location.provider === "tag" && useTagsStore.getState().canUndo) {
            void useTagsStore.getState().undoLastTagChange();
          } else if (useOperationsStore.getState().history.undo) {
            void useOperationsStore.getState().undo();
          } else if (usePreviewStore.getState().rotateUndoStack.length > 0) {
            void usePreviewStore.getState().undoLastRotate();
          } else if (useQuickActionsStore.getState().quickUndoStack.length > 0) {
            void useQuickActionsStore.getState().undoLast();
          } else {
            void (async () => {
              try {
                const records = await api.listPowerUndo();
                const latest = records[0];
                if (latest) {
                  const result = await api.undoPowerAction(latest.id);
                  useToastStore.getState().push({
                    title: result.message,
                    tone: "success",
                    durationMs: 2400,
                  });
                  const browser = useBrowserStore.getState();
                  const active = browser.tabs.find((tab) => tab.id === browser.activeTabId);
                  if (active && active.location.provider === "local")
                    void browser.refresh(active.id);
                  return;
                }
              } catch {
                // fall through to operation history undo
              }
              void useOperationsStore.getState().undo();
            })();
          }
          return;
        }
        if (keyAction === "redo") {
          event.preventDefault();
          void useOperationsStore.getState().redo();
          return;
        }
        if (keyAction === "quickLook") {
          const interactive = target?.closest?.(
            "button, a, input, textarea, select, video, audio, [role='button']",
          );
          if (interactive) return;
          if (previewEnabled && activeTab.location.provider !== "trash") {
            event.preventDefault();
            usePreviewStore.getState().toggleQuickLook(activeTab.id);
          }
          return;
        }
        if (keyAction === "selectAll") {
          event.preventDefault();
          browser.selectAll(activeTab.id);
          return;
        }
        if (keyAction === "invertSelection") {
          event.preventDefault();
          browser.invertSelection(activeTab.id);
          return;
        }
        const realFileProvider = ["local", "search", "smart-folder", "gallery"].includes(
          activeTab.location.provider,
        );
        if (keyAction === "delete") {
          if (realFileProvider && activeTab.selection.length > 0) {
            event.preventDefault();
            requestTrashForPaths(activeTab.selection);
          } else if (
            activeTab.location.provider === "volume" &&
            activeTab.volumeInfo?.writeEnabled === true &&
            activeTab.selection.length > 0
          ) {
            event.preventDefault();
            const entries = resolveTabSelectionEntries(activeTab.id, activeTab.selection);
            const selectionSet = new Set(activeTab.selection);
            const selected =
              entries.length > 0
                ? entries
                : activeTab.entries.filter((entry) => selectionSet.has(entry.id));
            void useOperationsStore.getState().requestVolumeDelete({
              volume: activeTab.location.path,
              entries: selected.map((entry) => entry.name),
              totalSize: selected.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
            });
          }
          return;
        }
        if (keyAction === "permanentDelete") {
          if (realFileProvider && activeTab.selection.length > 0) {
            event.preventDefault();
            void useOperationsStore.getState().requestPermanentDelete(activeTab.selection);
          } else if (
            activeTab.location.provider === "volume" &&
            activeTab.volumeInfo?.writeEnabled === true &&
            activeTab.selection.length > 0
          ) {
            event.preventDefault();
            const entries = resolveTabSelectionEntries(activeTab.id, activeTab.selection);
            const selectionSet = new Set(activeTab.selection);
            const selected =
              entries.length > 0
                ? entries
                : activeTab.entries.filter((entry) => selectionSet.has(entry.id));
            void useOperationsStore.getState().requestVolumeDelete({
              volume: activeTab.location.path,
              entries: selected.map((entry) => entry.name),
              totalSize: selected.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
            });
          }
          return;
        }
        if (keyAction === "copyPath") {
          event.preventDefault();
          void browser.copyPaths(activeTab.id);
          return;
        }
        if (keyAction === "back") {
          event.preventDefault();
          void browser.reverseNavigate(activeTab.id, "back");
          return;
        }
        if (keyAction === "forward") {
          event.preventDefault();
          void browser.reverseNavigate(activeTab.id, "forward");
          return;
        }
        if (keyAction === "up" && activeLocal) {
          event.preventDefault();
          void browser.goUp(activeTab.id);
          return;
        }
        if (keyAction === "editPath") {
          event.preventDefault();
          beginAddressEdit();
          return;
        }
        if (keyAction === "toggleHidden") {
          event.preventDefault();
          void mutate((current) => ({
            ...current,
            views: {
              ...current.views,
              showHidden: !current.views.showHidden,
              showProtectedOsFiles: current.views.showHidden
                ? false
                : current.views.showProtectedOsFiles,
            },
          }));
          return;
        }
      }

      if (event.key === "F5") {
        if (
          isShell &&
          activeTab &&
          activeTab.location.provider !== "home" &&
          activeTab.location.provider !== "recents" &&
          !browser.splitEnabled
        ) {
          event.preventDefault();
          if (activeTab.location.provider === "computer") {
            void useNetworkStore.getState().loadOverview();
            void useNetworkStore.getState().refreshCloudRoots();
            void useNetworkStore.getState().discoverNetwork(true);
          } else if (activeTab.location.provider === "network") {
            void useNetworkStore.getState().discoverNetwork(true);
          } else {
            void browser.refresh(activeTab.id);
          }
        }
        return;
      }
      if (event.key.toLowerCase() === "r" && event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (isShell && activeTab) {
          event.preventDefault();
          void browser.refresh(activeTab.id);
        }
        return;
      }
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === "KeyC") {
        if (isShell && activeTab) {
          event.preventDefault();
          void browser.copyPaths(activeTab.id);
        }
        return;
      }
      // View shortcuts: Windows preset Ctrl+Shift+1..0; macOS-style Ctrl+1..4.
      if (
        isShell &&
        activeTab &&
        event.ctrlKey &&
        event.shiftKey &&
        !event.altKey &&
        currentSettings?.general.keyboardPreset !== "macos-style" &&
        /^Digit[0-9]$/.test(event.code)
      ) {
        event.preventDefault();
        const digit = event.code.slice("Digit".length);
        const sizeMap: Record<
          string,
          { viewMode: "icons" | typeof activeTab.viewMode; iconSize?: typeof activeTab.iconSize }
        > = {
          "1": { viewMode: "icons", iconSize: "xlarge" },
          "2": { viewMode: "icons", iconSize: "large" },
          "3": { viewMode: "icons", iconSize: "medium" },
          "4": { viewMode: "icons", iconSize: "small" },
          "5": { viewMode: "list" },
          "6": { viewMode: "details" },
          "7": { viewMode: "tiles" },
          "8": { viewMode: "content" },
          "9": { viewMode: "columns" },
          "0": { viewMode: "gallery" },
        };
        const target = sizeMap[digit];
        if (target) {
          browser.updateViewPrefs(activeTab.id, {
            viewMode: target.viewMode,
            ...(target.iconSize ? { iconSize: target.iconSize } : {}),
          });
          announce(
            t("browser.announce.viewChanged", {
              view: t(viewDefinition(target.viewMode).labelKey),
            }),
          );
        }
        return;
      }
      if (
        isShell &&
        activeTab &&
        currentSettings?.general.keyboardPreset === "macos-style" &&
        ctrl &&
        !event.shiftKey &&
        (event.key === "1" || event.key === "2" || event.key === "3" || event.key === "4")
      ) {
        event.preventDefault();
        const mode =
          event.key === "1"
            ? "icons"
            : event.key === "2"
              ? "details"
              : event.key === "3"
                ? "columns"
                : "gallery";
        browser.updateViewPrefs(activeTab.id, { viewMode: mode });
        return;
      }
      if (
        isShell &&
        activeTab &&
        ctrl &&
        !event.shiftKey &&
        (key === "=" || key === "+" || key === "-" || key === "0")
      ) {
        if (
          activeTab.viewMode === "icons" ||
          activeTab.viewMode === "tiles" ||
          activeTab.viewMode === "gallery"
        ) {
          event.preventDefault();
          const direction = key === "=" || key === "+" ? "in" : key === "-" ? "out" : "reset";
          browser.zoomView(activeTab.id, direction);
        }
        return;
      }
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.key === ".") {
        event.preventDefault();
        void mutate((current) => ({
          ...current,
          views: {
            ...current.views,
            showHidden: !current.views.showHidden,
            showProtectedOsFiles: current.views.showHidden
              ? false
              : current.views.showProtectedOsFiles,
          },
        }));
        return;
      }
      if (event.ctrlKey && event.shiftKey && !event.altKey && key === "t") {
        event.preventDefault();
        if (isShell) browser.reopenClosedTab();
        return;
      }
      if (event.ctrlKey && event.shiftKey && !event.altKey && key === "w") {
        event.preventDefault();
        void browser.closeWindow();
        return;
      }
      if (ctrl && key === "t") {
        event.preventDefault();
        if (isShell) browser.createTab();
        return;
      }
      if (ctrl && key === "n") {
        event.preventDefault();
        if (isShell) {
          void (async () => {
            try {
              await browser.saveSessionNow();
              await api.createKestrelWindow(null);
            } catch (error) {
              useToastStore.getState().pushError(toErrorEnvelope(error));
            }
          })();
        }
        return;
      }
      if (ctrl && key === "w") {
        event.preventDefault();
        if (isShell && activeTab) browser.closeTab(activeTab.id);
        return;
      }
      if (event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        if (!isShell || browser.tabs.length < 2) return;
        const index = browser.tabs.findIndex((tab) => tab.id === browser.activeTabId);
        const next =
          (index + (event.shiftKey ? -1 : 1) + browser.tabs.length) % browser.tabs.length;
        const targetTab = browser.tabs[next];
        if (targetTab) browser.setActiveTab(targetTab.id);
        return;
      }
      if (ctrl && (event.key === "PageDown" || event.key === "PageUp")) {
        event.preventDefault();
        if (!isShell || browser.tabs.length < 2) return;
        const index = browser.tabs.findIndex((tab) => tab.id === browser.activeTabId);
        const delta = event.key === "PageDown" ? 1 : -1;
        const targetTab = browser.tabs[(index + delta + browser.tabs.length) % browser.tabs.length];
        if (targetTab) browser.setActiveTab(targetTab.id);
        return;
      }
      if (
        ctrl &&
        !event.shiftKey &&
        event.key >= "1" &&
        event.key <= "9" &&
        currentSettings?.general.keyboardPreset !== "macos-style"
      ) {
        const index = Number(event.key) - 1;
        const targetTab = browser.tabs[index];
        if (targetTab) {
          event.preventDefault();
          browser.setActiveTab(targetTab.id);
        }
        return;
      }
      if (
        (ctrl && key === "l") ||
        (ctrl && event.shiftKey && key === "g") ||
        (alt && event.code === "KeyD")
      ) {
        event.preventDefault();
        if (isShell) beginAddressEdit();
        return;
      }
      if (ctrl && key === "b") {
        event.preventDefault();
        void mutate((current) => ({
          ...current,
          shell: { ...current.shell, sidebarCollapsed: !current.shell.sidebarCollapsed },
        }));
        return;
      }
      if (alt && event.code === "KeyP") {
        event.preventDefault();
        void mutate((current) => ({
          ...current,
          shell: {
            ...current.shell,
            ...(event.shiftKey
              ? { detailsPaneOpen: !current.shell.detailsPaneOpen }
              : { previewPaneOpen: !current.shell.previewPaneOpen }),
          },
        }));
        return;
      }
      if (ctrl && event.key === ",") {
        event.preventDefault();
        openSettings();
        return;
      }
      if (alt && event.key === "ArrowLeft") {
        event.preventDefault();
        if (isShell && activeTab) void browser.reverseNavigate(activeTab.id, "back");
        return;
      }
      if (alt && event.key === "ArrowRight") {
        event.preventDefault();
        if (isShell && activeTab) void browser.reverseNavigate(activeTab.id, "forward");
        return;
      }
      if (alt && event.key === "ArrowUp") {
        event.preventDefault();
        if (activeLocal && activeTab) void browser.goUp(activeTab.id);
        return;
      }
      if (
        event.key === "Backspace" &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (isShell && activeTab && activeTab.historyIndex > 0) {
          event.preventDefault();
          void browser.reverseNavigate(activeTab.id, "back");
        }
        return;
      }
      if (event.key === "Escape") {
        if (activeTab) cancelDrag();
        if (isShell && activeTab && activeTab.selection.length > 0) {
          event.preventDefault();
          browser.clearSelection(activeTab.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [beginAddressEdit, cycleFocus, mutate, openSettings, announce]);

  if (!settings || !appInfo) {
    if (status === "error" || loadError) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg-app)] p-8">
          <Banner tone="danger" title={t("toasts.errorTitle")}>
            {loadError?.message ?? t("errors.UNKNOWN")}
            {loadError?.detail ? ` — ${loadError.detail}` : ""}
          </Banner>
          <Button variant="primary" onClick={() => void load()}>
            {t("common.retry")}
          </Button>
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("errorScreen.developerLine", {
              developer: appInfo?.developer ?? "Rajat Malik",
              portfolio: appInfo?.portfolioUrl ?? "https://rajatmalik.dev",
            })}
          </p>
        </div>
      );
    }
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--bg-app)] text-[var(--text-secondary)]"
        role="status"
        aria-live="polite"
      >
        <KestrelLogo size={40} />
        <div className="flex items-center gap-2 text-[length:var(--text-sm)]">
          <Spinner size={15} />
          {t("common.loading")}
        </div>
      </div>
    );
  }

  const shell = settings.shell;
  const sidebarWidth = sidebarDraft ?? shell.sidebarWidth;
  const previewWidth = previewDraft ?? shell.previewPaneWidth;
  const detailsWidth = detailsDraft ?? shell.detailsPaneWidth;
  const panesAsOverlay = viewportWidth < 1100;

  const persistSidebar = (value: number) => {
    setSidebarDraft(null);
    void mutate((current) => ({ ...current, shell: { ...current.shell, sidebarWidth: value } }));
  };
  const persistPreview = (value: number) => {
    setPreviewDraft(null);
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, previewPaneWidth: value },
    }));
  };
  const persistDetails = (value: number) => {
    setDetailsDraft(null);
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, detailsPaneWidth: value },
    }));
  };

  const closePreview = () =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, previewPaneOpen: false },
    }));
  const closeDetails = () =>
    void mutate((current) => ({
      ...current,
      shell: { ...current.shell, detailsPaneOpen: false },
    }));

  const previewNode = shell.previewPaneOpen ? (
    <ResizablePanel
      side="right"
      width={previewWidth}
      min={PANE_MIN}
      max={PANE_MAX}
      label={t("panes.preview")}
      onResize={setPreviewDraft}
      onResizeEnd={persistPreview}
    >
      <RightPane kind="preview" onClose={closePreview} />
    </ResizablePanel>
  ) : null;
  const detailsNode = shell.detailsPaneOpen ? (
    <ResizablePanel
      side="right"
      width={detailsWidth}
      min={PANE_MIN}
      max={PANE_MAX}
      label={t("panes.details")}
      onResize={setDetailsDraft}
      onResizeEnd={persistDetails}
    >
      <RightPane kind="details" onClose={closeDetails} />
    </ResizablePanel>
  ) : null;

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]"
      data-testid="app-shell"
      data-dev-view={devView}
      data-saving={saving ? "true" : "false"}
      data-panes-overlay={panesAsOverlay ? "true" : "false"}
    >
      <SkipLinks />
      <TitleBar />
      <CommandBar />

      {appInfo.settingsRecovery && !recoveryDismissed ? (
        <div className="shrink-0 px-2 pt-2">
          <Banner
            tone="warning"
            title={t("toasts.recovery")}
            onDismiss={() => setRecoveryDismissed(true)}
          >
            {appInfo.settingsRecovery.reason}
            {appInfo.settingsRecovery.corruptFilePreservedAs
              ? ` (corrupt copy preserved at ${appInfo.settingsRecovery.corruptFilePreservedAs})`
              : ""}
          </Banner>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        {!shell.sidebarCollapsed ? (
          <ResizablePanel
            side="left"
            width={sidebarWidth}
            min={SIDEBAR_MIN}
            max={SIDEBAR_MAX}
            label={t("sidebar.label")}
            onResize={setSidebarDraft}
            onResizeEnd={persistSidebar}
          >
            <Sidebar />
          </ResizablePanel>
        ) : (
          <SidebarRail />
        )}

        <main
          id="main-content"
          data-focus-region="content"
          tabIndex={-1}
          aria-label={t("shell.contentRegion")}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-content)] focus:outline-none"
        >
          <ContentHost windowLabel={windowLabel} />
        </main>

        {panesAsOverlay ? (
          previewNode || detailsNode ? (
            <div
              data-testid="right-panes-overlay"
              className="absolute bottom-0 right-0 top-0 z-30 flex min-h-0 border-l border-[var(--border-strong)] bg-[var(--bg-app)] shadow-[var(--shadow-lg)]"
            >
              {previewNode}
              {detailsNode}
            </div>
          ) : null
        ) : (
          <>
            {previewNode}
            {detailsNode}
          </>
        )}
      </div>

      {devView === "shell" && settings.sidebar.pathBarEnabled ? <PathBar /> : null}
      {settings.sidebar.showStatusBar !== false ? <StatusBar /> : null}
      <DialogHost />
      <DragOverlay />
      <InlineRenameOverlay />
      <ToastViewport />

      {settings.advanced.debugOverlay ? (
        <div
          data-testid="debug-overlay"
          className="pointer-events-none fixed bottom-9 left-2 z-[var(--z-tooltip)] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)] shadow-[var(--shadow-md)]"
        >
          v{appInfo.version} · {appInfo.os}/{appInfo.arch} · theme{" "}
          {typeof document !== "undefined" ? document.documentElement.dataset.theme : ""} ·{" "}
          {settings.appearance.density} · schema {settings.schemaVersion} ·{" "}
          {typeof window !== "undefined" ? `${window.innerWidth}×${window.innerHeight}` : ""}
        </div>
      ) : null}
    </div>
  );
}
