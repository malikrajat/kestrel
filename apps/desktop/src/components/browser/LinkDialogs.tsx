// Phase 11 shortcut/alias dialogs: broken-link recovery, external URL
// confirmation, New Shortcut / Alias target picker and archive-alias notice.

import { useEffect, useState } from "react";
import { FolderIcon, LinkIcon } from "@/components/icons";
import { Button, Dialog, DialogContent, Input, Select, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { archiveNameOf, baseNameOfPath, parseArchivePath } from "@/lib/archivePath";
import { parentPath } from "@/lib/dragRules";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { LinkTargetEntry } from "@/lib/ipc/types";
import { extractionParentForArchive, useArchivesStore } from "@/stores/archives";
import { useBrowserStore } from "@/stores/browser";
import { useLinksStore } from "@/stores/links";

export function BrokenLinkDialog() {
  const broken = useLinksStore((state) => state.brokenLink);
  const close = useLinksStore((state) => state.closeBrokenLink);
  const updateTarget = useLinksStore((state) => state.updateBrokenTarget);
  const deleteAlias = useLinksStore((state) => state.deleteBrokenLink);
  const [target, setTarget] = useState("");
  const brokenPath = broken?.path;
  const brokenTarget = broken?.item?.target;

  useEffect(() => {
    if (!brokenPath) return;
    setTarget(brokenTarget ?? "");
  }, [brokenPath, brokenTarget]);

  if (!broken) return null;
  const busy = broken.busy === true;

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="md"
        title={t("links.brokenTitle")}
        description={t("links.brokenBody", {
          name: broken.name,
          detail: broken.loop
            ? ""
            : broken.item?.targetDisplay
              ? ` (${broken.item.targetDisplay})`
              : "",
        })}
        data-testid="broken-link-dialog"
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          {broken.loop ? (
            <p className="rounded-[var(--radius-md)] border border-[var(--warning)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[length:var(--text-sm)] text-[var(--warning)]">
              {t("links.loopBody", { name: broken.name })}
            </p>
          ) : null}
          <Input
            label={t("links.targetLabel")}
            data-testid="broken-link-target-input"
            value={target}
            placeholder={t("links.targetPlaceholder")}
            disabled={busy}
            error={broken.error ?? undefined}
            onChange={(event) => setTarget(event.target.value)}
          />
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button variant="secondary" size="sm" onClick={close} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              data-testid="broken-link-delete"
              disabled={busy}
              onClick={() => void deleteAlias()}
            >
              {t("links.deleteAlias")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="broken-link-change"
              disabled={busy || target.trim().length === 0}
              onClick={() => void updateTarget(target)}
            >
              {busy ? <Spinner size={13} /> : <LinkIcon size={14} />}
              {t("links.changeTarget")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ExternalLinkDialog() {
  const external = useLinksStore((state) => state.externalLink);
  const close = useLinksStore((state) => state.closeExternalLink);
  const confirm = useLinksStore((state) => state.confirmExternalLink);
  if (!external) return null;
  const busy = external.busy === true;
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="sm"
        title={t("links.externalTitle")}
        description={t("links.externalBody", { name: external.name })}
        data-testid="external-link-dialog"
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="break-all rounded-[var(--radius-md)] bg-[var(--bg-subtle)] px-2.5 py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-primary)]">
            {external.url}
          </p>
          {external.error ? (
            <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
              {external.error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={close} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="external-link-open"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy ? <Spinner size={13} /> : <LinkIcon size={14} />}
              {t("links.openLink")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AliasInArchiveDialog() {
  const notice = useLinksStore((state) => state.aliasInArchive);
  const close = useLinksStore((state) => state.closeAliasInArchive);
  const platform = useBrowserStore((state) => state.platform);
  if (!notice) return null;
  const parsed = parseArchivePath(notice.archivePath);
  const outerFile = parsed.archives[0] ?? "";
  const parentFolder = extractionParentForArchive(outerFile, platform);
  const archiveName = archiveNameOf(parsed) || baseNameOfPath(outerFile);

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="md"
        title={t("links.aliasInArchiveTitle")}
        description={t("links.aliasInArchiveBody", { name: notice.entryName })}
        data-testid="alias-in-archive-dialog"
      >
        <div className="flex justify-end gap-2 px-5 py-4">
          <Button variant="secondary" size="sm" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="alias-in-archive-extract"
            onClick={() => {
              close();
              useArchivesStore.getState().openExtractDialog({
                archivePath: notice.archivePath,
                archiveName,
                entries: [notice.entryInner],
                parentFolder,
                tabId: notice.tabId,
              });
            }}
          >
            {t("links.extractShortcut")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function NewShortcutDialog() {
  const dialog = useLinksStore((state) => state.newShortcut);
  const close = useLinksStore((state) => state.closeNewShortcut);
  const createShortcut = useLinksStore((state) => state.createNewShortcut);
  const platform = useBrowserStore((state) => state.platform);
  const home = useBrowserStore((state) => state.home);
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"default" | "symlink">("default");
  const [browseDir, setBrowseDir] = useState("");
  const [entries, setEntries] = useState<LinkTargetEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when a new dialog context opens
  useEffect(() => {
    if (!dialog) return;
    setTarget("");
    setName("");
    setMode("default");
    setLocalError(null);
    setBrowseDir(dialog.directory || home);
  }, [dialog?.directory, dialog?.tabId, dialog]);

  useEffect(() => {
    if (!dialog || !browseDir) return;
    let cancelled = false;
    setLoading(true);
    setBrowseError(null);
    api
      .listLinkTargets(browseDir)
      .then((list) => {
        if (!cancelled) setEntries(list);
      })
      .catch((reason) => {
        if (!cancelled) {
          setEntries([]);
          setBrowseError(toErrorEnvelope(reason).message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [browseDir, dialog]);

  if (!dialog) return null;
  const busy = dialog.busy === true;
  const error = localError ?? dialog.error ?? browseError;
  const browseParent = parentPath(browseDir, platform);

  const submit = async () => {
    if (!target.trim()) {
      setLocalError(t("links.targetRequired"));
      return;
    }
    setLocalError(null);
    await createShortcut({
      tabId: dialog.tabId,
      directory: dialog.directory,
      target: target.trim(),
      name: name.trim() ? name.trim() : null,
      mode,
    });
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="md"
        title={t("links.newTitle")}
        description={t("links.newSubtitle")}
        data-testid="new-shortcut-dialog"
      >
        <form
          className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Input
            label={t("links.target")}
            data-testid="shortcut-target-input"
            value={target}
            placeholder={t("links.targetPlaceholder")}
            disabled={busy}
            onChange={(event) => {
              setTarget(event.target.value);
              if (localError) setLocalError(null);
            }}
          />
          <Input
            label={t("links.name")}
            data-testid="shortcut-name-input"
            value={name}
            placeholder={t("links.namePlaceholder")}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
          {platform === "linux" ? (
            <Select
              label={t("links.mode")}
              value={mode}
              onValueChange={(value) => setMode(value === "symlink" ? "symlink" : "default")}
              options={[
                { value: "default", label: t("links.modeDefault") },
                { value: "symlink", label: t("links.modeSymbolic") },
              ]}
            />
          ) : null}

          <div
            data-testid="shortcut-browser"
            className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
          >
            <div className="flex items-center gap-1.5">
              <span
                className="min-w-0 flex-1 truncate-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                title={browseDir}
              >
                {browseDir}
              </span>
              <Button
                type="button"
                variant="subtle"
                size="sm"
                data-testid="shortcut-browse-up"
                disabled={!browseParent || loading}
                onClick={() => browseParent && setBrowseDir(browseParent)}
              >
                {t("links.browseUp")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="shortcut-choose-folder"
                disabled={!browseDir || loading}
                onClick={() => {
                  setTarget(browseDir);
                  if (localError) setLocalError(null);
                }}
              >
                {t("links.chooseThisFolder")}
              </Button>
            </div>
            <div className="scroll-area max-h-[180px] overflow-y-auto">
              {loading ? (
                <div className="flex items-center gap-2 px-2 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  <Spinner size={12} /> {t("links.browseLoading")}
                </div>
              ) : entries.length === 0 ? (
                <div className="px-2 py-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {t("links.browseEmpty")}
                </div>
              ) : (
                entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    data-testid={`shortcut-browse-entry-${entry.name}`}
                    onClick={() => {
                      if (entry.kind === "folder") {
                        setBrowseDir(entry.path);
                      } else {
                        setTarget(entry.path);
                        if (localError) setLocalError(null);
                      }
                    }}
                    className={`flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[length:var(--text-sm)] hover:bg-[var(--bg-hover)] ${
                      target === entry.path
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "text-[var(--text-primary)]"
                    }`}
                  >
                    {entry.kind === "folder" ? (
                      <FolderIcon size={14} className="shrink-0 text-[var(--accent)]" />
                    ) : (
                      <LinkIcon size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                    )}
                    <span className="truncate-1">{entry.name}</span>
                  </button>
                ))
              )}
            </div>
          </div>

          {error ? (
            <p
              role="alert"
              data-testid="new-shortcut-error"
              className="rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-sm)] text-[var(--danger)]"
            >
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="sm" onClick={close} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="shortcut-create"
              disabled={busy}
            >
              {busy ? <Spinner size={13} /> : <LinkIcon size={14} />}
              {busy ? t("links.creating") : t("links.create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
