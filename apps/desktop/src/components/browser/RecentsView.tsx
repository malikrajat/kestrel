// Phase 8 Recents view: app-observed recent files and folders with Quick Look,
// Show in Folder, remove/clear (with confirmation) and tracking state.

import { useMemo, useState } from "react";
import { ClockIcon, EyeIcon, FileIcon, FolderIcon, XIcon } from "@/components/icons";
import { Button, EmptyState, IconButton, ScrollArea } from "@/components/ui";
import { formatRelativeTime, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { Entry, RecentItem } from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";
import { usePreviewStore } from "@/stores/preview";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

export function recentItemToEntry(item: RecentItem): Entry {
  const folder = item.path.replace(/[\\/][^\\/]+$/, "") || item.path;
  return {
    id: item.path,
    location: { provider: "local", path: folder, display: folder },
    name: item.name,
    kind: item.kind === "folder" ? "folder" : "file",
    modifiedMs: item.accessedAtMs,
    hidden: false,
    readOnly: false,
    isSystem: false,
    isSymlink: false,
    missing: item.exists === false,
  };
}

export function RecentsView() {
  const recents = useBrowserStore((state) => state.recents);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const navigate = useBrowserStore((state) => state.navigate);
  const refreshRecents = useBrowserStore((state) => state.refreshRecents);
  const revealInFolder = useBrowserStore((state) => state.revealInFolder);
  const removeRecent = useBrowserStore((state) => state.removeRecent);
  const clearRecents = useBrowserStore((state) => state.clearRecents);
  const openQuickLookVirtual = usePreviewStore((state) => state.openQuickLookVirtual);
  const tracking = useSettingsStore((state) => state.settings?.recents.trackRecentFiles !== false);
  const openSettings = useUiStore((state) => state.openSettings);
  const [confirmClear, setConfirmClear] = useState(false);

  const openFolder = (path: string) => {
    if (activeTabId) void navigate(activeTabId, localLocation(path), { recordRecent: true });
  };
  const openFile = async (path: string) => {
    try {
      await api.openItem(path);
      await refreshRecents();
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error), t("browser.errors.openFailed"));
    }
  };

  const files = recents.filter((item) => item.kind === "file");
  const folders = recents.filter((item) => item.kind === "folder");
  const fileEntries = useMemo(() => files.map(recentItemToEntry), [files]);

  const renderRow = (item: RecentItem) => {
    const missing = item.exists === false;
    const isFolder = item.kind === "folder";
    return (
      <li
        key={`${item.kind}:${item.path}`}
        data-testid={`recent-${item.kind}-row`}
        className="flex items-center gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
      >
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] ${
            isFolder
              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
              : "bg-[var(--bg-subtle)] text-[var(--text-tertiary)]"
          }`}
        >
          {isFolder ? <FolderIcon size={16} /> : <FileIcon size={16} />}
        </span>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            disabled={missing}
            onClick={() => (isFolder ? openFolder(item.path) : void openFile(item.path))}
            className="block max-w-full cursor-pointer truncate-1 text-left text-[length:var(--text-md)] font-medium text-[var(--text-primary)] hover:underline disabled:cursor-default disabled:text-[var(--text-tertiary)]"
            title={item.path}
          >
            {item.name}
          </button>
          <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {item.path}
            {missing ? ` — ${t("browser.missing")}` : ""}
          </p>
        </div>
        <span className="hidden shrink-0 text-[length:var(--text-xs)] text-[var(--text-tertiary)] sm:inline">
          {formatRelativeTime(item.accessedAtMs)}
        </span>
        {!isFolder ? (
          <>
            <IconButton
              size="sm"
              label={t("recentsHub.quickLook", { name: item.name })}
              tooltip={t("preview.quickLook.open")}
              data-testid="recent-quicklook"
              disabled={missing}
              onClick={() => openQuickLookVirtual(fileEntries, item.path)}
            >
              <EyeIcon size={12} />
            </IconButton>
            <Button
              size="sm"
              variant="ghost"
              disabled={missing}
              onClick={() => void revealInFolder(item.path)}
            >
              {t("browser.showInFolder")}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={missing}
            onClick={() => void revealInFolder(item.path)}
          >
            {t("browser.showInFolder")}
          </Button>
        )}
        <IconButton
          size="sm"
          label={t("browser.removeRecent", { name: item.name })}
          onClick={() => void removeRecent(item.path)}
        >
          <XIcon size={12} />
        </IconButton>
      </li>
    );
  };

  return (
    <ScrollArea
      data-testid="recents-view"
      tabIndex={-1}
      className="h-full bg-[var(--bg-content)] focus:outline-none"
    >
      <div className="mx-auto flex max-w-[980px] flex-col gap-6 px-6 py-7 sm:px-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-[var(--text-secondary)]">
              <ClockIcon size={18} className="text-[var(--accent)]" />
              <span className="text-[length:var(--text-sm)] font-medium">
                {t("browser.recents.eyebrow")}
              </span>
            </div>
            <h1 className="text-[length:var(--text-2xl)] font-semibold tracking-tight text-[var(--text-primary)]">
              {t("sidebar.recents")}
            </h1>
            <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("browser.recents.subtitle")}
            </p>
          </div>
          {recents.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              data-testid="recents-clear-all"
              onClick={() => setConfirmClear(true)}
            >
              {t("browser.clearAll")}
            </Button>
          ) : null}
        </header>

        {!tracking ? (
          <div
            data-testid="recents-tracking-disabled"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
          >
            <span>{t("recentsHub.trackingDisabled")}</span>
            <Button size="sm" variant="secondary" onClick={() => openSettings("search")}>
              {t("homeHub.settingsLink")}
            </Button>
          </div>
        ) : null}

        {confirmClear ? (
          <div
            role="alertdialog"
            aria-label={t("recentsHub.clearConfirm")}
            data-testid="recents-clear-confirm-panel"
            className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2"
          >
            <div className="mr-auto">
              <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                {t("recentsHub.clearConfirm")}
              </p>
              <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("recentsHub.clearConfirmHint")}
              </p>
            </div>
            <Button
              size="sm"
              variant="danger"
              data-testid="recents-clear-confirm"
              onClick={() => {
                setConfirmClear(false);
                void clearRecents();
              }}
            >
              {t("recentsHub.clearConfirmAction")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
              {t("common.cancel")}
            </Button>
          </div>
        ) : null}

        {recents.length === 0 ? (
          <EmptyState
            icon={<ClockIcon size={18} />}
            title={t("browser.home.noRecentFiles")}
            description={t("browser.recents.emptyHint")}
          />
        ) : (
          <>
            <section aria-labelledby="recents-files-heading">
              <h2
                id="recents-files-heading"
                className="mb-2 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                {t("recentsHub.files")} ({files.length})
              </h2>
              {files.length === 0 ? (
                <p className="text-[length:var(--text-sm)] text-[var(--text-tertiary)]">
                  {t("browser.recents.noFiles")}
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5">{files.map(renderRow)}</ul>
              )}
            </section>
            <section aria-labelledby="recents-folders-heading">
              <h2
                id="recents-folders-heading"
                className="mb-2 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
              >
                {t("recentsHub.folders")} ({folders.length})
              </h2>
              {folders.length === 0 ? (
                <p className="text-[length:var(--text-sm)] text-[var(--text-tertiary)]">
                  {t("browser.recents.noFolders")}
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5">{folders.map(renderRow)}</ul>
              )}
            </section>
          </>
        )}
      </div>
    </ScrollArea>
  );
}
