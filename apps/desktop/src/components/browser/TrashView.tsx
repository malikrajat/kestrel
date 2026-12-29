// Phase 5 Trash / Recycle Bin view (item 5.05): columns Name, Original
// Location, Date Deleted, Size, Kind; Restore/Put Back, Delete Immediately and
// Empty Trash with confirmation; corrupt entries are reported, not hidden.

import { type KeyboardEvent, type MouseEvent, useState } from "react";
import { clearSelectionOnEmptyPointerDown, viewEntryDomId } from "@/components/browser/viewShared";
import { AlertTriangleIcon, TrashIcon } from "@/components/icons";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogFooter,
  EmptyState,
} from "@/components/ui";
import { formatBytes, formatDate, formatNumber, t } from "@/i18n";
import type { Entry } from "@/lib/ipc/types";
import { type TabState, useBrowserStore } from "@/stores/browser";
import { useOperationsStore } from "@/stores/operations";
import { useSettingsStore } from "@/stores/settings";

type ConfirmAction = "delete" | "empty" | null;

const GRID_COLUMNS = "grid-cols-[minmax(160px,1.3fr)_minmax(160px,1.5fr)_170px_100px_110px]";

export function TrashView({ tab }: { tab: TabState }) {
  const selectOnly = useBrowserStore((state) => state.selectOnly);
  const toggleSelect = useBrowserStore((state) => state.toggleSelect);
  const selectRange = useBrowserStore((state) => state.selectRange);
  const selectAll = useBrowserStore((state) => state.selectAll);
  const moveActive = useBrowserStore((state) => state.moveActive);
  const startOperation = useOperationsStore((state) => state.startOperation);
  const confirmPermanent = useSettingsStore(
    (state) => state.settings?.general.confirmPermanentDelete ?? true,
  );
  const confirmEmpty = useSettingsStore(
    (state) => state.settings?.general.confirmEmptyTrash ?? true,
  );
  const [confirm, setConfirm] = useState<ConfirmAction>(null);

  const entries = tab.entries;
  const selectionSet = tab.selection.length > 0 ? new Set(tab.selection) : null;
  const selectedEntries = selectionSet ? entries.filter((entry) => selectionSet.has(entry.id)) : [];
  const corruptCount = entries.filter((entry) => Boolean(entry.trashError)).length;

  const restore = (sources: string[]) => {
    if (sources.length === 0) return;
    void startOperation({ kind: "restore", sources });
  };

  const requestDeleteSelected = () => {
    if (selectedEntries.length === 0) return;
    if (confirmPermanent) setConfirm("delete");
    else deleteSelectedNow();
  };

  const deleteSelectedNow = () => {
    const sources = selectedEntries.map((entry) => entry.id);
    setConfirm(null);
    if (sources.length === 0) return;
    void startOperation({ kind: "deleteFromTrash", sources });
  };

  const requestEmpty = () => {
    if (entries.length === 0) return;
    if (confirmEmpty) setConfirm("empty");
    else emptyNow();
  };

  const emptyNow = () => {
    setConfirm(null);
    void startOperation({ kind: "emptyTrash", sources: [] });
  };

  const handleClick = (event: MouseEvent<HTMLElement>, entry: Entry) => {
    if (event.shiftKey) {
      selectRange(tab.id, entry.id, event.ctrlKey || event.metaKey);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      toggleSelect(tab.id, entry.id);
      return;
    }
    selectOnly(tab.id, entry.id);
  };

  const handleContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    const id = target?.closest<HTMLElement>("[data-entry-id]")?.dataset.entryId;
    if (!id) return;
    if (!selectionSet?.has(id)) selectOnly(tab.id, id);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(tab.id, "down", event.shiftKey);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(tab.id, "up", event.shiftKey);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveActive(tab.id, "home", event.shiftKey);
    } else if (event.key === "End") {
      event.preventDefault();
      moveActive(tab.id, "end", event.shiftKey);
    } else if (event.key === "PageDown") {
      event.preventDefault();
      moveActive(tab.id, "pagedown", event.shiftKey);
    } else if (event.key === "PageUp") {
      event.preventDefault();
      moveActive(tab.id, "pageup", event.shiftKey);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectAll(tab.id);
    } else if (event.key === "Enter" && tab.selection.length > 0) {
      event.preventDefault();
      restore(tab.selection);
    }
  };

  const menuLabel =
    selectedEntries.length === 1
      ? (selectedEntries[0]?.name ?? t("sidebar.trash"))
      : selectedEntries.length > 1
        ? t("trash.selectedCount", { count: selectedEntries.length })
        : t("sidebar.trash");

  return (
    <div
      data-testid="trash-view"
      onPointerDown={(event) => clearSelectionOnEmptyPointerDown(event, tab.id)}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-content)]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
        <span className="mr-1 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
          {t("sidebar.trash")}
        </span>
        <Button
          variant="primary"
          size="sm"
          data-testid="trash-restore"
          disabled={tab.selection.length === 0}
          onClick={() => restore(tab.selection)}
        >
          {t("trash.restore")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="trash-restore-all"
          disabled={entries.length === 0}
          onClick={() => restore(entries.map((entry) => entry.id))}
        >
          {t("trash.restoreAll")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="trash-delete-permanently"
          disabled={tab.selection.length === 0}
          onClick={requestDeleteSelected}
        >
          {t("trash.deleteImmediately")}
        </Button>
        <Button
          variant="danger"
          size="sm"
          className="ml-auto"
          data-testid="trash-empty"
          disabled={entries.length === 0}
          onClick={requestEmpty}
        >
          <TrashIcon size={12} />
          {t("trash.empty")}
        </Button>
        {corruptCount > 0 ? (
          <span
            data-testid="trash-corrupt-note"
            className="flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-xs)] text-[var(--warning)]"
          >
            <AlertTriangleIcon size={11} />
            {t("trash.unreadableCount", { count: corruptCount })}
          </span>
        ) : null}
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center" data-testid="trash-empty-state">
          <EmptyState
            icon={<TrashIcon size={18} />}
            title={t("trash.emptyTitle")}
            description={t("trash.emptyDescription")}
          />
        </div>
      ) : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div className="flex min-h-0 flex-1 flex-col">
              {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation */}
              <div
                role="row"
                className={`grid ${GRID_COLUMNS} shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]`}
              >
                {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                <span role="columnheader">{t("trash.columns.name")}</span>
                {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                <span role="columnheader">{t("trash.columns.originalLocation")}</span>
                {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                <span role="columnheader">{t("trash.columns.dateDeleted")}</span>
                {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                <span role="columnheader" className="text-right">
                  {t("trash.columns.size")}
                </span>
                {/* biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useSemanticElements: focusable container owns keyboard navigation; custom WAI-ARIA widget semantics */}
                <span role="columnheader">{t("trash.columns.kind")}</span>
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: custom WAI-ARIA widget semantics */}
              <div
                role="grid"
                aria-label={t("trash.label")}
                aria-rowcount={entries.length}
                aria-colcount={5}
                aria-multiselectable="true"
                aria-activedescendant={
                  tab.activeId ? viewEntryDomId(tab.id, tab.activeId) : undefined
                }
                tabIndex={0}
                onKeyDown={handleKeyDown}
                onContextMenu={handleContextMenu}
                className="scroll-area min-h-0 flex-1 focus:outline-none"
              >
                {entries.map((entry, index) => {
                  const selected = selectionSet?.has(entry.id) ?? false;
                  const active = tab.activeId === entry.id;
                  return (
                    // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents lint/a11y/useSemanticElements: focusable container owns keyboard navigation; keyboard navigation lives on the container
                    <div
                      key={entry.id}
                      id={viewEntryDomId(tab.id, entry.id)}
                      role="row"
                      aria-rowindex={index + 2}
                      aria-selected={selected}
                      data-entry-id={entry.id}
                      data-trash-id={entry.trashId ?? entry.id}
                      data-active={active ? "true" : undefined}
                      onClick={(event) => handleClick(event, entry)}
                      onDoubleClick={(event) => event.preventDefault()}
                      className={`grid ${GRID_COLUMNS} cursor-default items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-[length:var(--text-sm)] ${
                        selected
                          ? "bg-[var(--bg-selected)] text-[var(--text-primary)]"
                          : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      } ${active ? "outline outline-1 -outline-offset-1 outline-[var(--accent)]" : ""}`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {entry.trashError ? (
                          <AlertTriangleIcon size={13} className="shrink-0 text-[var(--warning)]" />
                        ) : (
                          <TrashIcon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
                        )}
                        <span
                          className="truncate-1"
                          title={
                            entry.trashError ? `${entry.name} — ${entry.trashError}` : entry.name
                          }
                        >
                          {entry.name}
                        </span>
                      </span>
                      <span
                        className="truncate-1 text-[var(--text-secondary)]"
                        title={entry.originalPath}
                      >
                        {entry.originalPath || t("trash.unknownLocation")}
                      </span>
                      <span className="truncate-1 text-[var(--text-secondary)]">
                        {entry.deletedMs ? formatDate(entry.deletedMs) : "—"}
                      </span>
                      <span className="text-right text-[var(--text-secondary)]">
                        {formatBytes(entry.size ?? 0)}
                      </span>
                      <span className="truncate-1 text-[var(--text-secondary)]">
                        {entry.kind === "folder" ? t("trash.kindFolder") : t("trash.kindFile")}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent data-testid="trash-context-menu" className="min-w-[220px]">
            <ContextMenuLabel>{menuLabel}</ContextMenuLabel>
            <ContextMenuItem
              disabled={tab.selection.length === 0}
              onSelect={() => restore(tab.selection)}
            >
              {t("trash.restore")}
            </ContextMenuItem>
            <ContextMenuItem disabled={tab.selection.length === 0} onSelect={requestDeleteSelected}>
              {t("trash.deleteImmediately")}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={entries.length === 0}
              onSelect={() => restore(entries.map((entry) => entry.id))}
            >
              {t("trash.restoreAll")}
            </ContextMenuItem>
            <ContextMenuItem danger disabled={entries.length === 0} onSelect={requestEmpty}>
              {t("trash.empty")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}

      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        {confirm ? (
          <DialogContent
            size="sm"
            title={
              confirm === "empty" ? t("trash.emptyConfirmTitle") : t("trash.deleteConfirmTitle")
            }
            description={
              confirm === "empty"
                ? t("trash.emptyConfirmBody", { count: formatNumber(entries.length) })
                : t("trash.deleteConfirmBody", {
                    count: formatNumber(selectedEntries.length),
                    name: selectedEntries.length === 1 ? (selectedEntries[0]?.name ?? "") : "",
                  })
            }
            tone="danger"
            icon={<TrashIcon size={18} />}
            data-testid="trash-permanent-confirm"
          >
            <DialogFooter>
              <Button variant="secondary" size="sm" onClick={() => setConfirm(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="danger"
                size="sm"
                data-testid="trash-permanent-confirm-button"
                onClick={() => {
                  if (confirm === "empty") emptyNow();
                  else deleteSelectedNow();
                }}
              >
                {confirm === "empty" ? t("trash.empty") : t("trash.deleteImmediately")}
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
