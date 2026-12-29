// Phase 7 docked Preview pane (item 7.05): follows selection with debounce and
// cancel, renders rich previews, summaries for multi-selection and safe empty
// states for unsupported locations.

import { useEffect, useMemo } from "react";
import { EntryVisual } from "@/components/browser/EntryVisual";
import { ImageIcon, PanelRightIcon } from "@/components/icons";
import { Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import type { Entry } from "@/lib/ipc/types";
import { archiveProviderFor, previewProviderFor } from "@/lib/plugins";
import { entryDetailRows } from "@/lib/preview/entryMetadata";
import { previewTargetForEntry, usePreviewDocument } from "@/lib/preview/usePreview";
import { pathBaseName, resolveTabSelectionEntries, useBrowserStore } from "@/stores/browser";
import { usePluginsStore } from "@/stores/plugins";
import { PluginProviderView } from "./PluginProviderView";
import { PreviewRenderer } from "./PreviewRenderer";

function totalSize(entries: Entry[]): number {
  return entries.reduce((sum, entry) => sum + (entry.kind === "folder" ? 0 : (entry.size ?? 0)), 0);
}

export function PreviewPane() {
  const activeTab = useBrowserStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId) ?? null,
  );
  const selectedEntries = useMemo(
    () => (activeTab ? resolveTabSelectionEntries(activeTab.id, activeTab.selection) : []),
    [activeTab],
  );
  const provider = activeTab?.location.provider ?? "home";
  const selectable = provider === "local" || provider === "tag";
  const activePath = activeTab?.location.path ?? "";
  const activeDisplay = activeTab?.location.display ?? "";
  const activeViewMode = activeTab?.viewMode ?? "details";
  const activeTitle = activeTab?.title ?? "";
  const fallbackFolder = useMemo<Entry | null>(() => {
    if (
      selectedEntries.length > 0 ||
      provider !== "local" ||
      activeViewMode !== "columns" ||
      !activePath
    ) {
      return null;
    }
    return {
      id: activePath,
      location: { provider: "local", path: activePath, display: activeDisplay },
      name: activeTitle || pathBaseName(activePath) || activePath,
      kind: "folder",
      hidden: false,
      readOnly: false,
      isSystem: false,
      isSymlink: false,
    };
  }, [selectedEntries.length, provider, activeViewMode, activePath, activeDisplay, activeTitle]);
  const single =
    selectedEntries.length === 1
      ? selectedEntries[0]
      : selectedEntries.length === 0
        ? fallbackFolder
        : null;
  const multiple = selectedEntries.length > 1;
  const canPreview = Boolean(single && selectable && !single.missing);
  const target = canPreview && single ? previewTargetForEntry(single) : null;
  const preview = usePreviewDocument("pane", target, {
    debounceMs: 120,
    enabled: canPreview,
  });
  const pluginsCatalog = usePluginsStore((state) => state.catalog);
  useEffect(() => {
    if (!pluginsCatalog) void usePluginsStore.getState().loadCatalog();
  }, [pluginsCatalog]);
  const extraRows = useMemo(() => (single ? entryDetailRows(single) : []), [single]);
  const pluginPreviewMatch = useMemo(
    () =>
      single && single.kind === "file" ? previewProviderFor(pluginsCatalog, single.name) : null,
    [single, pluginsCatalog],
  );
  const pluginArchiveMatch = useMemo(
    () =>
      single && single.kind === "file" ? archiveProviderFor(pluginsCatalog, single.name) : null,
    [single, pluginsCatalog],
  );

  if (!activeTab || (!single && !multiple)) {
    return (
      <div
        data-testid="preview-pane-empty"
        className="flex h-full flex-col items-center justify-center gap-2 px-5 py-6 text-center"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
          <PanelRightIcon size={18} />
        </span>
        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {provider === "trash" ? t("preview.pane.trashUnavailable") : t("preview.pane.empty")}
        </p>
        <span className="kbd">{t("preview.spaceKey")}</span>
      </div>
    );
  }

  if (multiple) {
    const total = totalSize(selectedEntries);
    return (
      <div
        data-testid="preview-multi-summary"
        className="preview-scroll flex h-full min-w-0 flex-col gap-3 p-4"
      >
        <div className="grid grid-cols-3 gap-2">
          {selectedEntries.slice(0, 6).map((entry) => (
            <div
              key={entry.id}
              data-testid="preview-multi-thumb"
              className="flex flex-col items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-center"
            >
              <EntryVisual entry={entry} sizePx={44} previewEnabled />
              <span className="w-full truncate-1 text-[length:10px] text-[var(--text-secondary)]">
                {entry.name}
              </span>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {t("preview.pane.multiTitle", { count: selectedEntries.length })}
          </p>
          <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            {t("preview.pane.multiSummary", {
              count: selectedEntries.length,
              size: formatBytes(total),
            })}
          </p>
        </div>
      </div>
    );
  }

  if (!single) return null;

  if (!selectable || single.missing) {
    return (
      <div
        data-testid="preview-pane-empty"
        className="flex h-full flex-col items-center justify-center gap-2 px-5 py-6 text-center"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
          <ImageIcon size={18} />
        </span>
        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {provider === "trash" ? t("preview.pane.trashUnavailable") : t("preview.pane.empty")}
        </p>
      </div>
    );
  }

  if (pluginPreviewMatch) {
    return (
      <PluginProviderView
        kind="preview"
        pluginId={pluginPreviewMatch.plugin.manifest.id}
        providerId={pluginPreviewMatch.provider.id}
        providerName={pluginPreviewMatch.provider.name}
        path={single.id}
      />
    );
  }
  if (pluginArchiveMatch) {
    return (
      <PluginProviderView
        kind="archive"
        pluginId={pluginArchiveMatch.plugin.manifest.id}
        providerId={pluginArchiveMatch.provider.id}
        providerName={pluginArchiveMatch.provider.name}
        path={single.id}
      />
    );
  }

  if (preview.status === "loading" || preview.status === "idle") {
    return (
      <div
        data-testid="preview-pane-loading"
        className="flex h-full flex-col items-center justify-center gap-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
      >
        <Spinner size={15} />
        {t("common.loading")}
      </div>
    );
  }
  if (preview.status === "error" || !preview.document) {
    return (
      <div
        data-testid="preview-pane-error"
        className="flex h-full flex-col items-center justify-center gap-2 p-5 text-center text-[length:var(--text-sm)] text-[var(--text-secondary)]"
      >
        {preview.error ?? t("preview.fallback.errorHint")}
      </div>
    );
  }

  return (
    <PreviewRenderer
      doc={preview.document}
      variant="pane"
      extraRows={extraRows}
      onOpen={() => void useBrowserStore.getState().openEntry(activeTab.id, single)}
      className="h-full w-full"
    />
  );
}
