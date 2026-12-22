// Phase 7 docked Details pane (item 7.05): larger thumbnail, key metadata,
// path, tags quick-edit and actions; follows selection with debounce/cancel and
// handles multi-selection and folders.

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudStatusSection } from "@/components/browser/CloudActions";
import { EntryVisual } from "@/components/browser/EntryVisual";
import { InfoIcon, PlayIcon, RotateLeftIcon, RotateRightIcon } from "@/components/icons";
import { TagChecklist } from "@/components/tags/TagChecklist";
import { Button } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { api } from "@/lib/ipc/client";
import type { Entry, FilePropertiesInfo } from "@/lib/ipc/types";
import { formatDuration, formatFullDate } from "@/lib/viewFormat";
import { pathBaseName, resolveTabSelectionEntries, useBrowserStore } from "@/stores/browser";
import { usePreviewStore } from "@/stores/preview";
import { useUiStore } from "@/stores/ui";

const ROTATABLE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"]);

function isRotatable(entry: Entry): boolean {
  return Boolean(
    entry.kind === "file" &&
      entry.extension &&
      ROTATABLE_EXTENSIONS.has(entry.extension.toLowerCase()),
  );
}

function MetaRow({ label, value, testId }: { label: string; value: ReactNode; testId?: string }) {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] items-start gap-2 py-0.5">
      <dt className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">{label}</dt>
      <dd
        data-testid={testId}
        className="text-selectable break-words text-[length:var(--text-xs)] text-[var(--text-primary)]"
      >
        {value}
      </dd>
    </div>
  );
}

export function DetailsPane() {
  const activeTab = useBrowserStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId) ?? null,
  );
  const platform = useBrowserStore((state) => state.platform);
  const rotatingPaths = usePreviewStore((state) => state.rotatingPaths);
  const rotateUndoStack = usePreviewStore((state) => state.rotateUndoStack);
  const rotateImage = usePreviewStore((state) => state.rotateImage);
  const undoLastRotate = usePreviewStore((state) => state.undoLastRotate);
  const openGetInfo = useUiStore((state) => state.openGetInfo);
  const selectedEntries = useMemo(
    () => (activeTab ? resolveTabSelectionEntries(activeTab.id, activeTab.selection) : []),
    [activeTab],
  );
  const activeProvider = activeTab?.location.provider ?? "home";
  const activePath = activeTab?.location.path ?? "";
  const activeDisplay = activeTab?.location.display ?? "";
  const activeViewMode = activeTab?.viewMode ?? "details";
  const activeTitle = activeTab?.title ?? "";
  const fallbackFolder = useMemo<Entry | null>(() => {
    if (
      selectedEntries.length > 0 ||
      activeProvider !== "local" ||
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
  }, [
    selectedEntries.length,
    activeProvider,
    activeViewMode,
    activePath,
    activeDisplay,
    activeTitle,
  ]);
  const single =
    selectedEntries.length === 1
      ? (selectedEntries[0] ?? null)
      : selectedEntries.length === 0
        ? fallbackFolder
        : null;
  const multiple = selectedEntries.length > 1;
  const provider = activeTab?.location.provider ?? "home";
  const selectable = provider === "local" || provider === "tag";

  const [info, setInfo] = useState<FilePropertiesInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [folderSize, setFolderSize] = useState<number | null>(null);
  const [calculatingSize, setCalculatingSize] = useState(false);
  const requestRef = useRef(0);

  const loadInfo = useCallback(async (path: string) => {
    const token = ++requestRef.current;
    setLoadingInfo(true);
    try {
      const result = await api.getFileInfo([path]);
      if (requestRef.current !== token) return;
      setInfo(result[0] ?? null);
    } catch {
      if (requestRef.current === token) setInfo(null);
    } finally {
      if (requestRef.current === token) setLoadingInfo(false);
    }
  }, []);

  useEffect(() => {
    if (!single || !selectable || single.missing) {
      setInfo(null);
      setLoadingInfo(false);
      return;
    }
    setFolderSize(null);
    setCalculatingSize(false);
    const timer = setTimeout(() => {
      void loadInfo(single.id);
    }, 120);
    return () => clearTimeout(timer);
  }, [single, selectable, loadInfo]);

  // Keep details live when the watcher refreshes the active tab.
  const refreshSignature = activeTab
    ? `${activeTab.id}:${activeTab.lastLoadedAt}:${activeTab.loading}`
    : "";
  const tabLoading = activeTab?.loading ?? false;
  const lastSignatureRef = useRef("");
  useEffect(() => {
    if (!single || !selectable || single.missing) return;
    if (lastSignatureRef.current && lastSignatureRef.current !== refreshSignature && !tabLoading) {
      void loadInfo(single.id);
    }
    lastSignatureRef.current = refreshSignature;
  }, [refreshSignature, single, selectable, loadInfo, tabLoading]);

  if (!activeTab || (!single && !multiple)) {
    return (
      <div
        data-testid="details-pane-empty"
        className="flex h-full flex-col items-center justify-center gap-2 px-5 py-6 text-center"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
          <InfoIcon size={18} />
        </span>
        <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {t("preview.detailsPane.empty")}
        </p>
      </div>
    );
  }

  if (multiple) {
    const total = selectedEntries.reduce(
      (sum, entry) => sum + (entry.kind === "folder" ? 0 : (entry.size ?? 0)),
      0,
    );
    const kinds = new Map<string, number>();
    for (const entry of selectedEntries) {
      const label =
        entry.kindLabel ??
        (entry.kind === "folder" ? t("browser.kindFolder") : t("browser.kindFile"));
      kinds.set(label, (kinds.get(label) ?? 0) + 1);
    }
    return (
      <div
        data-testid="details-multi-summary"
        className="flex h-full flex-col gap-3 overflow-auto p-4"
      >
        <div className="grid grid-cols-3 gap-2">
          {selectedEntries.slice(0, 6).map((entry) => (
            <div
              key={entry.id}
              data-testid="details-multi-thumb"
              className="flex flex-col items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
            >
              <EntryVisual entry={entry} sizePx={44} previewEnabled />
              <span className="w-full truncate-1 text-center text-[length:10px] text-[var(--text-secondary)]">
                {entry.name}
              </span>
            </div>
          ))}
        </div>
        <dl className="m-0">
          <MetaRow
            label={t("preview.fields.items")}
            value={selectedEntries.length}
            testId="details-multi-count"
          />
          <MetaRow label={t("preview.fields.totalSize")} value={formatBytes(total)} />
          <MetaRow
            label={t("preview.fields.kinds")}
            value={Array.from(kinds.entries())
              .map(([kind, count]) => `${kind} × ${count}`)
              .join(", ")}
          />
        </dl>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => openGetInfo(selectedEntries.map((entry) => entry.id))}
          disabled={!selectable}
        >
          {t("browser.menu.properties")}
        </Button>
      </div>
    );
  }

  if (!single) return null;
  const path = single.id;
  const folder = single.kind === "folder";
  const rotatable = isRotatable(single);
  const rotating = rotatingPaths.includes(path);
  const canUndoRotate = rotateUndoStack.length > 0;
  const kindLabel =
    info?.kindLabel ??
    single.kindLabel ??
    (folder ? t("browser.kindFolder") : t("browser.kindFile"));

  const calculateSize = async () => {
    if (!folder || calculatingSize) return;
    setCalculatingSize(true);
    try {
      const result = await api.calculateFolderSizes(`details-size-${Date.now()}`, [path]);
      const value = result[path];
      setFolderSize(typeof value === "number" ? value : null);
    } catch {
      setFolderSize(null);
    } finally {
      setCalculatingSize(false);
    }
  };

  return (
    <div
      data-testid="details-pane-content"
      className="scroll-area flex h-full flex-col gap-3 overflow-auto p-3"
    >
      <div className="flex flex-col items-center gap-2">
        <EntryVisual entry={single} sizePx={112} previewEnabled />
        <p
          data-testid="details-name"
          className="max-w-full break-words text-center text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
        >
          {info?.name ?? single.name}
        </p>
        <p className="text-center text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {kindLabel}
          {loadingInfo ? " · …" : ""}
        </p>
      </div>

      <div className="flex flex-wrap justify-center gap-1.5">
        <Button
          size="sm"
          variant="primary"
          data-testid="details-open"
          disabled={single.missing}
          onClick={() => void useBrowserStore.getState().openEntry(activeTab.id, single)}
        >
          {t("preview.actions.open")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          data-testid="details-quicklook"
          disabled={!selectable || single.missing}
          onClick={() => {
            useBrowserStore.getState().selectOnly(activeTab.id, single.id);
            usePreviewStore.getState().openQuickLook(activeTab.id);
          }}
        >
          <PlayIcon size={12} />
          {t("preview.quickLook.open")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          data-testid="details-get-info"
          disabled={!selectable || single.missing}
          onClick={() => openGetInfo([path])}
        >
          {t("browser.menu.properties")}
        </Button>
      </div>

      {selectable && !single.missing ? (
        <CloudStatusSection
          paths={[path]}
          platform={platform}
          onInvoked={() => void loadInfo(path)}
        />
      ) : null}

      {rotatable ? (
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={rotating || !selectable}
            onClick={() => void rotateImage(path, "left", "overwrite")}
          >
            <RotateLeftIcon size={12} />
            {t("preview.actions.rotateLeft")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={rotating || !selectable}
            onClick={() => void rotateImage(path, "right", "overwrite")}
          >
            <RotateRightIcon size={12} />
            {t("preview.actions.rotateRight")}
          </Button>
          {canUndoRotate ? (
            <Button size="sm" variant="ghost" onClick={() => void undoLastRotate()}>
              {t("preview.actions.undoRotate")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <dl data-testid="details-metadata" className="m-0">
        <MetaRow label={t("preview.fields.kind")} value={kindLabel} />
        {!folder ? (
          <MetaRow
            label={t("preview.fields.size")}
            value={formatBytes(info?.size ?? single.size ?? 0)}
            testId="details-size"
          />
        ) : (
          <MetaRow
            label={t("preview.fields.size")}
            value={
              <span className="flex flex-col gap-1">
                <span>
                  {folderSize !== null
                    ? formatBytes(folderSize)
                    : info?.itemCount !== undefined
                      ? t("preview.fields.itemsCount", { count: info.itemCount })
                      : t("preview.fields.unknown")}
                </span>
                <button
                  type="button"
                  data-testid="details-calculate-size"
                  disabled={calculatingSize || !selectable}
                  onClick={() => void calculateSize()}
                  className="w-fit cursor-pointer text-[length:var(--text-xs)] text-[var(--accent)] hover:underline disabled:cursor-default disabled:text-[var(--text-tertiary)]"
                >
                  {calculatingSize
                    ? t("preview.fields.calculating")
                    : t("preview.fields.calculateSize")}
                </button>
              </span>
            }
            testId="details-folder-size"
          />
        )}
        {(info?.metadata?.dimensions ?? single.dimensions) ? (
          <MetaRow
            label={t("preview.fields.dimensions")}
            value={info?.metadata?.dimensions ?? single.dimensions}
          />
        ) : null}
        {(info?.metadata?.durationMs ?? single.durationMs) !== undefined ? (
          <MetaRow
            label={t("preview.fields.duration")}
            value={formatDuration(info?.metadata?.durationMs ?? single.durationMs)}
          />
        ) : null}
        {(info?.metadata?.title ?? single.title) ? (
          <MetaRow
            label={t("preview.fields.title")}
            value={info?.metadata?.title ?? single.title ?? ""}
          />
        ) : null}
        {(info?.metadata?.author ?? single.author) ? (
          <MetaRow
            label={t("preview.fields.author")}
            value={info?.metadata?.author ?? single.author ?? ""}
          />
        ) : null}
        {(info?.metadata?.artist ?? single.artist) ? (
          <MetaRow
            label={t("preview.fields.artist")}
            value={info?.metadata?.artist ?? single.artist ?? ""}
          />
        ) : null}
        {(info?.metadata?.album ?? single.album) ? (
          <MetaRow
            label={t("preview.fields.album")}
            value={info?.metadata?.album ?? single.album ?? ""}
          />
        ) : null}
        <MetaRow
          label={t("preview.fields.modified")}
          value={formatFullDate(info?.modifiedMs ?? single.modifiedMs)}
        />
        {(info?.createdMs ?? single.createdMs) ? (
          <MetaRow
            label={t("preview.fields.created")}
            value={formatFullDate(info?.createdMs ?? single.createdMs)}
          />
        ) : null}
        {info?.accessedMs ? (
          <MetaRow label={t("preview.fields.accessed")} value={formatFullDate(info.accessedMs)} />
        ) : null}
        <MetaRow
          label={t("preview.fields.location")}
          value={info?.location ?? path}
          testId="details-location"
        />
        {(info?.comments ?? single.comments) ? (
          <MetaRow
            label={t("preview.fields.comments")}
            value={info?.comments ?? single.comments ?? ""}
          />
        ) : null}
      </dl>

      {single.tags && single.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {single.tags.map((name) => (
            <span
              key={name}
              className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:10px] text-[var(--text-secondary)]"
            >
              {name}
            </span>
          ))}
        </div>
      ) : null}

      {selectable && !single.missing ? (
        <section className="flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-2">
          <h3 className="text-[length:var(--text-xs)] font-semibold text-[var(--text-secondary)]">
            {t("browser.menuExtra.tags")}
          </h3>
          <TagChecklist
            paths={[path]}
            onAssignmentsChanged={() => {
              void loadInfo(path);
            }}
          />
        </section>
      ) : null}
    </div>
  );
}
