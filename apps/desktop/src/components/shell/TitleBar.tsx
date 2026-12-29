import { getCurrentWindow } from "@tauri-apps/api/window";
import { type DragEvent, useEffect, useRef, useState } from "react";
import {
  ClockIcon,
  FolderIcon,
  HeartIcon,
  HomeIcon,
  KestrelLogo,
  MinusIcon,
  MonitorIcon,
  NetworkIcon,
  PinIcon,
  PlusIcon,
  RestoreIcon,
  SquareIcon,
  XIcon,
} from "@/components/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Tooltip,
} from "@/components/ui";
import { t } from "@/i18n";
import { isTauriRuntime } from "@/lib/ipc/client";
import { pathToFileUri } from "@/lib/pathDisplay";
import { openSponsorPage } from "@/lib/sponsor";
import { minimizeWindow, toggleMaximizeWindow } from "@/lib/window";
import { useBrowserStore } from "@/stores/browser";
import { useSettingsStore } from "@/stores/settings";

const TAB_DRAG_MIME = "application/x-kestrel-tab";

/** Custom title bar: brand, proxy-aware tab strip, drag region and window controls. */
export function TitleBar() {
  const [maximized, setMaximized] = useState(false);
  const allTabs = useBrowserStore((state) => state.tabs);
  const activePane = useBrowserStore((state) => state.activePane);
  const splitEnabled = useBrowserStore((state) => state.splitEnabled);
  const tabs = allTabs.filter((tab) => tab.pane === activePane);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const platform = useBrowserStore((state) => state.platform);
  const togglePinTab = useBrowserStore((state) => state.togglePinTab);
  const toggleSplitPane = useBrowserStore((state) => state.toggleSplitPane);
  const splitOrientation = useBrowserStore((state) => state.splitOrientation);
  const linkedNavigation = useBrowserStore((state) => state.linkedNavigation);
  const setLinkedNavigation = useBrowserStore((state) => state.setLinkedNavigation);
  const setSplitOrientation = useBrowserStore((state) => state.setSplitOrientation);
  const showTabBar = useSettingsStore((state) => state.settings?.sidebar.showTabBar !== false);
  const globalShortcut = useSettingsStore((state) => state.appInfo?.globalShortcut ?? "");
  const setActiveTab = useBrowserStore((state) => state.setActiveTab);
  const createTab = useBrowserStore((state) => state.createTab);
  const closeTab = useBrowserStore((state) => state.closeTab);
  const closeOtherTabs = useBrowserStore((state) => state.closeOtherTabs);
  const closeTabsToRight = useBrowserStore((state) => state.closeTabsToRight);
  const duplicateTab = useBrowserStore((state) => state.duplicateTab);
  const newTabToRight = useBrowserStore((state) => state.newTabToRight);
  const moveTabToNewWindow = useBrowserStore((state) => state.moveTabToNewWindow);
  const reorderTabs = useBrowserStore((state) => state.reorderTabs);
  const adoptDroppedTab = useBrowserStore((state) => state.adoptDroppedTab);
  const closeWindow = useBrowserStore((state) => state.closeWindow);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const droppedInsideRef = useRef(false);
  const stripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    win
      .isMaximized()
      .then((value) => {
        if (!cancelled) setMaximized(value);
      })
      .catch(() => {});
    win
      .onResized(() => {
        win
          .isMaximized()
          .then((value) => {
            if (!cancelled) setMaximized(value);
          })
          .catch(() => {});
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

  useEffect(() => {
    if (!activeTabId) return;
    const active = stripRef.current?.querySelector<HTMLElement>(
      "[data-window-tab][aria-pressed='true']",
    );
    active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const handleToggleMaximize = async () => {
    const result = await toggleMaximizeWindow();
    if (result !== null) setMaximized(result);
  };

  const handleTabDrop = (event: DragEvent<HTMLDivElement>, targetIndex: number) => {
    event.preventDefault();
    if (dragIndex !== null) {
      droppedInsideRef.current = true;
      event.dataTransfer.dropEffect = "move";
      if (dragIndex !== targetIndex) reorderTabs(dragIndex, targetIndex);
    } else {
      // A tab dragged in from another window carries its location/history.
      const raw = event.dataTransfer.getData(TAB_DRAG_MIME);
      if (raw) {
        try {
          const payload = JSON.parse(raw) as Parameters<typeof adoptDroppedTab>[0];
          if (payload?.location) {
            adoptDroppedTab(payload, targetIndex);
            event.dataTransfer.dropEffect = "move";
          }
        } catch {
          // ignore malformed drag payloads
        }
      }
    }
    setDragIndex(null);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere
    <header
      data-testid="title-bar"
      data-tauri-drag-region
      className="app-drag-region surface-titlebar flex h-[var(--titlebar-height)] shrink-0 select-none items-stretch border-b border-[var(--border-subtle)]"
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest("[data-tauri-drag-region], .app-drag-region")) {
          void handleToggleMaximize();
        }
      }}
    >
      {platform === "macos" ? <div className="w-[72px] shrink-0" aria-hidden="true" /> : null}
      <div className="flex items-center pl-2.5 pr-1">
        <span
          title={
            globalShortcut
              ? t("shell.globalShortcutHint", { shortcut: globalShortcut })
              : t("app.name")
          }
          data-testid="title-bar-logo"
          className="inline-flex items-center"
        >
          <KestrelLogo size={18} />
        </span>
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere */}
      <div
        ref={stripRef}
        data-testid="tab-strip"
        hidden={!showTabBar}
        data-drop-kind="tab"
        data-drop-tab-id="new"
        data-drop-label={t("tabs.newTab")}
        className="app-no-drag flex min-w-0 items-end gap-0.5 self-end overflow-x-auto [scrollbar-width:none]"
        onDragOver={(event) => {
          if (tabs.length === 0) return;
          const raw = event.dataTransfer.types.includes(TAB_DRAG_MIME);
          if (raw || dragIndex !== null) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }
        }}
        onDrop={(event) => {
          if (event.target !== event.currentTarget) return;
          handleTabDrop(event, tabs.length);
        }}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: horizontal tab strip uses a labelled group, not a form fieldset */}
        <div
          role="group"
          aria-label={t("tabs.label")}
          data-drop-kind="tab"
          data-drop-label={t("tabs.newTab")}
          className="flex min-w-0 items-end gap-0.5"
          onDragOver={(event) => {
            if (tabs.length === 0) return;
            const raw = event.dataTransfer.types.includes(TAB_DRAG_MIME);
            if (raw || dragIndex !== null) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }
          }}
          onDrop={(event) => {
            if (event.target !== event.currentTarget) return;
            handleTabDrop(event, tabs.length);
          }}
        >
          {tabs.map((tab, index) => {
            const active = tab.id === activeTabId;
            const canProxy = tab.location.provider === "local";
            return (
              <ContextMenu key={tab.id}>
                <ContextMenuTrigger asChild>
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere */}
                  <div
                    data-drop-kind="tab"
                    data-drop-path={
                      tab.location.provider === "local" ? tab.location.path : undefined
                    }
                    data-drop-tab-id={tab.id}
                    data-drop-label={tab.title}
                    draggable
                    onDragStart={(event) => {
                      setDragIndex(index);
                      droppedInsideRef.current = false;
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", String(index));
                      event.dataTransfer.setData(
                        TAB_DRAG_MIME,
                        JSON.stringify({
                          location: tab.location,
                          title: tab.title,
                          history: tab.history,
                          historyIndex: tab.historyIndex,
                        }),
                      );
                    }}
                    onDragOver={(event) => {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={(event) => handleTabDrop(event, index)}
                    onDragEnd={(event) => {
                      const dropEffect = event.dataTransfer.dropEffect;
                      const droppedInside = droppedInsideRef.current;
                      droppedInsideRef.current = false;
                      setDragIndex(null);
                      if (dragIndex !== index) return;
                      if (dropEffect === "none") {
                        // Dropping a tab outside the tab strip moves it to a new window.
                        if (tabs.length > 1) void moveTabToNewWindow(tab.id);
                      } else if (!droppedInside) {
                        // Another window accepted the tab; remove it from this one.
                        closeTab(tab.id);
                      }
                    }}
                    onMouseDown={(event) => {
                      // Middle-click closes a tab (handled on mousedown so it
                      // works consistently across buttons and embedded spans).
                      if (event.button === 1) {
                        event.preventDefault();
                        closeTab(tab.id);
                      }
                    }}
                    title={tab.location.display || tab.title}
                    className={`flex h-7 max-w-[220px] items-center rounded-t-[var(--radius-lg)] border border-b-0 transition-colors ${
                      active
                        ? "border-[var(--border-subtle)] bg-[var(--bg-app)] font-medium text-[var(--text-primary)]"
                        : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      data-window-tab="true"
                      data-testid={`tab-${index}`}
                      onClick={() => setActiveTab(tab.id)}
                      className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 bg-transparent pl-2.5 pr-1 text-left text-[length:var(--text-sm)] focus-visible:outline-offset-[-2px]"
                    >
                      {tab.pinned ? (
                        <PinIcon
                          size={11}
                          data-testid={`pinned-tab-${index}`}
                          className="shrink-0 text-[var(--accent)]"
                        />
                      ) : null}
                      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere */}
                      <span
                        data-testid={active ? "proxy-icon" : undefined}
                        draggable={canProxy}
                        title={
                          canProxy ? t("browser.proxyIconHint", { name: tab.title }) : tab.title
                        }
                        onDragStart={(event) => {
                          if (!canProxy) return;
                          event.stopPropagation();
                          event.dataTransfer.effectAllowed = "copy";
                          event.dataTransfer.setData(
                            "text/uri-list",
                            pathToFileUri(tab.location.path, platform),
                          );
                          event.dataTransfer.setData("text/plain", tab.location.path);
                        }}
                        className="shrink-0"
                      >
                        {tab.location.provider === "home" ? (
                          <HomeIcon
                            size={14}
                            className={
                              active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"
                            }
                          />
                        ) : tab.location.provider === "recents" ? (
                          <ClockIcon
                            size={14}
                            className={
                              active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"
                            }
                          />
                        ) : tab.location.provider === "computer" ? (
                          <MonitorIcon
                            size={14}
                            className={
                              active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"
                            }
                          />
                        ) : tab.location.provider === "network" ? (
                          <NetworkIcon
                            size={14}
                            className={
                              active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"
                            }
                          />
                        ) : (
                          <FolderIcon
                            size={14}
                            className={
                              active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"
                            }
                          />
                        )}
                      </span>
                      <span className="truncate-1">{tab.title}</span>
                    </button>
                    <Tooltip content={t("tabs.closeTab", { title: tab.title })}>
                      <button
                        type="button"
                        aria-label={t("tabs.closeTab", { title: tab.title })}
                        onClick={(event) => {
                          event.stopPropagation();
                          closeTab(tab.id);
                        }}
                        className={`mr-0.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] ${
                          tab.pinned ? "opacity-40" : ""
                        }`}
                      >
                        <XIcon size={11} />
                      </button>
                    </Tooltip>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="min-w-[230px]">
                  <ContextMenuItem
                    data-testid={`tab-pin-${index}`}
                    onSelect={() => togglePinTab(tab.id)}
                  >
                    {tab.pinned ? t("phase14.tabs.unpin") : t("phase14.tabs.pin")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem shortcut="Ctrl+T" onSelect={() => newTabToRight(tab.id)}>
                    {t("tabs.newTabToRight")}
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => duplicateTab(tab.id)}>
                    {t("tabs.duplicate")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem shortcut="Ctrl+W" onSelect={() => closeTab(tab.id)}>
                    {t("tabs.close")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={tabs.length <= 1}
                    onSelect={() => closeOtherTabs(tab.id)}
                  >
                    {t("tabs.closeOthers")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={index === tabs.length - 1}
                    onSelect={() => closeTabsToRight(tab.id)}
                  >
                    {t("tabs.closeToRight")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem onSelect={() => toggleSplitPane()}>
                    {splitEnabled ? t("phase14.panes.closeSplit") : t("phase14.panes.toggle")}
                  </ContextMenuItem>
                  {splitEnabled ? (
                    <>
                      <ContextMenuItem
                        onSelect={() =>
                          setSplitOrientation(
                            splitOrientation === "horizontal" ? "vertical" : "horizontal",
                          )
                        }
                      >
                        {t("phase14.panes.toggleOrientation")}
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => setLinkedNavigation(!linkedNavigation)}>
                        {linkedNavigation
                          ? t("phase14.panes.unlinkNavigation")
                          : t("phase14.panes.linkNavigation")}
                      </ContextMenuItem>
                    </>
                  ) : null}
                  <ContextMenuSeparator />
                  <ContextMenuItem onSelect={() => void moveTabToNewWindow(tab.id)}>
                    {t("tabs.moveToNewWindow")}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </div>
        <Tooltip content={t("shell.newTab")} shortcut="Ctrl+T">
          <button
            type="button"
            aria-label={t("shell.newTab")}
            data-testid="new-tab-button"
            onClick={() => createTab()}
            className="mb-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PlusIcon size={13} />
          </button>
        </Tooltip>
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer interaction; keyboard equivalent is provided elsewhere */}
      <div
        className="min-w-3 flex-1 self-stretch"
        data-tauri-drag-region
        onDoubleClick={(event) => {
          event.stopPropagation();
          void handleToggleMaximize();
        }}
      />

      <Tooltip content={t("settings.about.sponsorTitle")}>
        <button
          type="button"
          data-testid="titlebar-sponsor"
          aria-label={t("settings.about.sponsorButton")}
          onClick={() => void openSponsorPage()}
          className="app-no-drag my-1.5 mr-1.5 inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-full border border-[var(--sponsor-border)] bg-[var(--sponsor-soft)] px-2.5 text-[length:var(--text-xs)] font-semibold text-[var(--sponsor-ink)] transition-colors hover:border-[var(--sponsor)] hover:bg-[var(--sponsor)] hover:text-[var(--sponsor-on)]"
        >
          <HeartIcon size={12} />
          <span>{t("settings.about.sponsorShort")}</span>
        </button>
      </Tooltip>

      <div className={`app-no-drag flex items-stretch ${platform === "macos" ? "hidden" : ""}`}>
        <Tooltip content={t("window.minimize")}>
          <button
            type="button"
            aria-label={t("window.minimize")}
            onClick={() => void minimizeWindow()}
            className="flex w-11 cursor-pointer items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <MinusIcon size={14} />
          </button>
        </Tooltip>
        <Tooltip content={maximized ? t("window.restore") : t("window.maximize")}>
          <button
            type="button"
            aria-label={maximized ? t("window.restore") : t("window.maximize")}
            onClick={() => void handleToggleMaximize()}
            className="flex w-11 cursor-pointer items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {maximized ? <RestoreIcon size={14} /> : <SquareIcon size={13} />}
          </button>
        </Tooltip>
        <Tooltip content={t("window.closeWindow")}>
          <button
            type="button"
            aria-label={t("window.closeWindow")}
            onClick={() => void closeWindow()}
            className="flex w-11 cursor-pointer items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--window-close-hover)] hover:text-[var(--window-close-foreground)] active:bg-[var(--window-close-active)]"
          >
            <XIcon size={14} />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
