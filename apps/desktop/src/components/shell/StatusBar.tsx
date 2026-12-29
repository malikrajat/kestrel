// Phase 3 status bar v2 (item 3.17): counts, lazy selection/folder sizes,
// view/sort/group summary, view/zoom quick controls and announcements.

import { useState } from "react";
import { MinusIcon, PlusIcon } from "@/components/icons";
import { JobStatusButton } from "@/components/operations/JobCenter";
import { formatBytes, formatNumber, type MessageKey, t } from "@/i18n";
import { browserEntryVisible, groupKeyLabel, sortKeyLabel } from "@/lib/viewFormat";
import {
  GROUP_KEYS_SET,
  type GroupKey,
  ICON_SIZES,
  SORT_KEYS_SET,
  type SortKey,
  viewDefinition,
} from "@/lib/views";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { useSettingsStore } from "@/stores/settings";
import { type DevView, useUiStore } from "@/stores/ui";

const DEV_VIEWS: { id: DevView; labelKey: MessageKey }[] = [
  { id: "shell", labelKey: "shell.viewShell" },
  { id: "harness", labelKey: "shell.viewHarness" },
  { id: "spike", labelKey: "shell.viewSpike" },
];

function visibleEntriesForTab(
  tab: TabState,
  showHidden: boolean,
  showProtected: boolean,
  platform: string,
) {
  return tab.entries.filter((entry) =>
    browserEntryVisible(entry, showHidden, showProtected, platform),
  );
}

/** Bottom status bar: item/selection summary, loading state, view/sort, dev switcher. */
export function StatusBar() {
  const settings = useSettingsStore((state) => state.settings);
  const saving = useSettingsStore((state) => state.saving);
  const devView = useUiStore((state) => state.devView);
  const setDevView = useUiStore((state) => state.setDevView);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const platform = useBrowserStore((state) => state.platform);
  const zoomView = useBrowserStore((state) => state.zoomView);
  const calculateFolderSizes = useBrowserStore((state) => state.calculateFolderSizes);
  const drives = useNetworkStore((state) => state.drives);
  const cloudRoots = useNetworkStore((state) => state.cloudRoots);
  const networkResourceCount = useNetworkStore(
    (state) => state.networkDiscovery?.resources.length ?? 0,
  );
  const [sizeBusy, setSizeBusy] = useState(false);
  if (!settings) return null;

  const showHidden = settings.views.showHidden;
  const showProtected = settings.views.showProtectedOsFiles;
  const isShell = devView === "shell" && activeTab;
  let summary = t("status.itemsPlaceholder");
  let selectedFolderId: string | null = null;
  if (isShell && activeTab) {
    if (activeTab.error) {
      summary = t("browser.status.error");
    } else if (activeTab.loading && activeTab.entries.length === 0) {
      summary = t("browser.status.loading");
    } else if (
      activeTab.location.provider === "local" ||
      activeTab.location.provider === "tag" ||
      activeTab.location.provider === "archive" ||
      activeTab.location.provider === "search" ||
      activeTab.location.provider === "smart-folder" ||
      activeTab.location.provider === "gallery" ||
      activeTab.location.provider === "volume"
    ) {
      const visible = visibleEntriesForTab(activeTab, showHidden, showProtected, platform);
      const selectionSet = activeTab.selection.length > 0 ? new Set(activeTab.selection) : null;
      const selectedEntries = selectionSet
        ? visible.filter((entry) => selectionSet.has(entry.id))
        : [];
      const base = t("browser.status.items", { count: formatNumber(visible.length) });
      if (selectedEntries.length > 0) {
        let bytes = 0;
        for (const entry of selectedEntries) {
          if (entry.kind === "folder") {
            bytes += activeTab.folderSizes[entry.id] ?? 0;
          } else {
            bytes += entry.size ?? 0;
          }
        }
        const selectedLabel = t("browser.status.selectedOf", {
          selected: selectedEntries.length,
          total: visible.length,
        });
        const sizePart = bytes > 0 ? ` (${formatBytes(bytes)})` : "";
        summary = `${base} · ${selectedLabel}${sizePart}`;
        if (selectedEntries.length === 1 && selectedEntries[0]?.kind === "folder") {
          const folder = selectedEntries[0];
          selectedFolderId = activeTab.folderSizes[folder.id] === undefined ? folder.id : null;
          const computed = activeTab.folderSizes[folder.id];
          if (computed !== undefined) {
            summary = `${base} · ${selectedLabel} (${formatBytes(computed)})`;
          }
        }
      } else {
        summary = base;
      }
    } else if (activeTab.location.provider === "home") {
      summary = t("browser.status.home");
    } else if (activeTab.location.provider === "computer") {
      summary = t("computer.statusSummary", {
        drives: formatNumber(drives.length),
        cloud: formatNumber(cloudRoots.filter((root) => !root.hidden).length),
      });
    } else if (activeTab.location.provider === "network") {
      summary = t("network.statusSummary", {
        count: formatNumber(networkResourceCount),
      });
    } else if (activeTab.location.provider === "trash") {
      const selectedCount = activeTab.selection.length;
      const base = t("trash.statusSummary", { count: formatNumber(activeTab.entries.length) });
      summary =
        selectedCount > 0
          ? `${base} · ${t("browser.status.selectedOf", {
              selected: selectedCount,
              total: activeTab.entries.length,
            })}`
          : base;
    } else {
      summary = t("browser.status.recents");
    }
  }

  const sortKey: SortKey = SORT_KEYS_SET.has(activeTab?.sortKey ?? "name")
    ? (activeTab?.sortKey ?? "name")
    : "name";
  const groupBy: GroupKey = GROUP_KEYS_SET.has(activeTab?.groupBy ?? "none")
    ? (activeTab?.groupBy ?? "none")
    : "none";
  const viewDef = viewDefinition(activeTab?.viewMode ?? "details");
  const showZoom =
    isShell &&
    activeTab &&
    (activeTab.location.provider === "local" || activeTab.location.provider === "archive") &&
    ["icons", "tiles", "gallery"].includes(activeTab.viewMode);
  const zoomLabel =
    activeTab?.viewMode === "gallery"
      ? `${Math.round((activeTab?.galleryZoom ?? 1) * 100)}%`
      : activeTab
        ? t(ICON_SIZES[activeTab.iconSize].labelKey)
        : "";

  const handleCalculateSize = async () => {
    if (!activeTab || !selectedFolderId || sizeBusy) return;
    setSizeBusy(true);
    try {
      await calculateFolderSizes(activeTab.id, [selectedFolderId]);
    } finally {
      setSizeBusy(false);
    }
  };

  return (
    <footer
      role="contentinfo"
      data-testid="status-bar"
      data-focus-region="status"
      tabIndex={-1}
      aria-label={t("status.label")}
      className="flex h-[var(--statusbar-height)] shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-titlebar)] px-3 text-[length:var(--text-xs)] text-[var(--text-secondary)] focus:outline-none"
    >
      <span
        className="flex min-w-0 items-center gap-1.5 truncate"
        data-testid="status-summary"
        aria-live="polite"
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            activeTab?.loading && isShell
              ? "animate-pulse bg-[var(--accent)]"
              : activeTab?.error && isShell
                ? "bg-[var(--danger)]"
                : "bg-[var(--success)]"
          }`}
          aria-hidden="true"
        />
        <span className="truncate-1">{summary}</span>
      </span>
      {selectedFolderId ? (
        <button
          type="button"
          data-testid="status-calculate-size"
          disabled={sizeBusy}
          onClick={() => void handleCalculateSize()}
          className="shrink-0 cursor-pointer rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-50"
        >
          {sizeBusy ? t("browser.status.folderSizePending") : t("browser.status.folderSize")}
        </button>
      ) : null}

      <div className="ml-auto flex items-center gap-2">
        {showZoom && activeTab ? (
          <span className="hidden items-center gap-0.5 sm:flex" data-testid="status-zoom">
            <button
              type="button"
              aria-label={t("browser.status.zoomOut")}
              title={t("browser.status.zoomOut")}
              onClick={() => zoomView(activeTab.id, "out")}
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <MinusIcon size={11} />
            </button>
            <span className="min-w-[64px] text-center text-[var(--text-tertiary)]">
              {zoomLabel}
            </span>
            <button
              type="button"
              aria-label={t("browser.status.zoomIn")}
              title={t("browser.status.zoomIn")}
              onClick={() => zoomView(activeTab.id, "in")}
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PlusIcon size={11} />
            </button>
          </span>
        ) : null}
        {isShell &&
        activeTab &&
        (activeTab.location.provider === "local" || activeTab.location.provider === "archive") ? (
          <span
            className="hidden items-center gap-1.5 sm:flex"
            data-testid="status-view-sort"
            title={
              groupBy !== "none"
                ? t("browser.status.grouped", { group: groupKeyLabel(groupBy) })
                : undefined
            }
          >
            <span className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-medium text-[var(--text-primary)]">
              {t(viewDef.labelKey)}
            </span>
            <span className="hidden text-[var(--text-tertiary)] md:inline">
              {sortKeyLabel(sortKey)} {activeTab.sortDir === "asc" ? "↑" : "↓"}
            </span>
            {groupBy !== "none" ? (
              <span
                data-testid="status-group-label"
                className="hidden rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-tertiary)] lg:inline"
              >
                {groupKeyLabel(groupBy)}
              </span>
            ) : null}
          </span>
        ) : activeTab?.location.provider === "trash" ? null : (
          <span className="hidden items-center gap-1.5 sm:flex">
            <span className="text-[var(--text-tertiary)]">{t("status.view")}:</span>
            <span className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-medium text-[var(--text-primary)]">
              {settings.shell.activeView}
            </span>
          </span>
        )}
        {settings.views.showSyncNotifications ? (
          <span className="hidden text-[var(--text-tertiary)] lg:inline">
            {t("status.syncIdle")}
          </span>
        ) : null}
        <JobStatusButton />
        <span className="text-[var(--text-tertiary)]" aria-live="polite">
          {saving ? t("status.saving") : t("status.saved")}
        </span>
      </div>

      {import.meta.env.DEV ? (
        <fieldset className="m-0 flex min-w-0 items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
          <legend className="sr-only">{t("shell.devViews")}</legend>
          {DEV_VIEWS.map((view) => (
            <button
              key={view.id}
              type="button"
              aria-pressed={devView === view.id}
              onClick={() => setDevView(view.id)}
              className={`cursor-pointer rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[length:var(--text-xs)] transition-colors ${
                devView === view.id
                  ? "bg-[var(--accent-soft)] font-medium text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t(view.labelKey)}
            </button>
          ))}
        </fieldset>
      ) : null}
    </footer>
  );
}
