// Phase 11 archive dialogs: Extract All (destination/folder/options/password)
// and Compress (name/format/level/AES password).

import { useEffect, useMemo, useState } from "react";
import { ArchiveIcon, CompressIcon, ExtractIcon, FolderIcon } from "@/components/icons";
import { Button, Checkbox, Dialog, DialogContent, Input, Select, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { baseNameOfPath, defaultExtractFolderName } from "@/lib/archivePath";
import { extractionParentForArchive, joinFolder, useArchivesStore } from "@/stores/archives";
import { samePath, useBrowserStore } from "@/stores/browser";

function validateFolderName(name: string): boolean {
  const trimmed = name.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== "." &&
    trimmed !== ".." &&
    !trimmed.includes("/") &&
    !trimmed.includes("\\") &&
    !trimmed.includes("\0")
  );
}

export function ExtractDialog() {
  const dialog = useArchivesStore((state) => state.extractDialog);
  const close = useArchivesStore((state) => state.closeExtractDialog);
  const startExtract = useArchivesStore((state) => state.startExtract);
  const platform = useBrowserStore((state) => state.platform);
  const standardLocations = useBrowserStore((state) => state.standardLocations);
  const favorites = useBrowserStore((state) => state.favorites);
  const tab = useBrowserStore((state) => state.tabs.find((item) => item.id === state.activeTabId));

  const [destinationFolder, setDestinationFolder] = useState("");
  const [folderName, setFolderName] = useState("");
  const [showWhenDone, setShowWhenDone] = useState(true);
  const [allowSymlinks, setAllowSymlinks] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dialog) return;
    setDestinationFolder(dialog.parentFolder);
    setFolderName(defaultExtractFolderName(dialog.archiveName));
    setShowWhenDone(true);
    setAllowSymlinks(false);
    setPassword(dialog.password ?? "");
    setBusy(false);
    setError(null);
  }, [dialog?.archivePath, dialog?.archiveName, dialog?.parentFolder, dialog]);

  const quickLocations = useMemo(() => {
    const items: { label: string; path: string }[] = [];
    const seen = new Set<string>();
    const push = (label: string, path: string) => {
      if (!path) return;
      const key = platform === "windows" ? path.toLowerCase() : path;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ label, path });
    };
    if (dialog?.parentFolder) {
      push(t("archive.extract.destination"), dialog.parentFolder);
    }
    for (const standard of standardLocations) {
      push(standard.label, standard.path);
    }
    for (const favorite of favorites) {
      if (favorite.kind === "folder") push(favorite.name, favorite.path);
    }
    return items.slice(0, 10);
  }, [dialog?.parentFolder, favorites, platform, standardLocations]);

  if (!dialog) return null;

  const folderNameValid = validateFolderName(folderName);
  const destination = destinationFolder.trim()
    ? joinFolder(destinationFolder.trim(), folderName.trim() || ".", platform)
    : "";

  const submit = async () => {
    if (!destinationFolder.trim()) {
      setError(t("archive.extract.invalidDestination"));
      return;
    }
    if (!folderNameValid) {
      setError(t("archive.extract.invalidFolderName"));
      return;
    }
    setBusy(true);
    setError(null);
    const result = await startExtract({
      archivePath: dialog.archivePath,
      entries: dialog.entries,
      destination,
      password: password.trim() ? password : null,
      allowSymlinks: platform !== "windows" ? allowSymlinks : false,
      showWhenDone,
      tabId: dialog.tabId ?? tab?.id ?? null,
    });
    setBusy(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    close();
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="md"
        title={t("archive.extract.title")}
        description={t("archive.extract.subtitle", { name: dialog.archiveName })}
        data-testid="extract-dialog"
      >
        <form
          className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            <ExtractIcon size={15} className="text-[var(--accent)]" />
            <span className="truncate-1">{dialog.archiveName}</span>
            <span className="ml-auto shrink-0 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {dialog.entries.length > 0
                ? t("archive.extract.selectedCount", { count: dialog.entries.length })
                : t("archive.extract.allItems")}
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-secondary)]">
              {t("archive.extract.recentLocations")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {quickLocations.map((location) => {
                const active = samePath(location.path, destinationFolder, platform);
                return (
                  <button
                    key={location.path}
                    type="button"
                    data-testid="extract-quick-location"
                    onClick={() => setDestinationFolder(location.path)}
                    aria-pressed={active}
                    title={location.path}
                    className={`flex max-w-[200px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 text-[length:var(--text-sm)] transition-colors ${
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <FolderIcon size={13} className="shrink-0" />
                    <span className="truncate-1">{location.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <Input
            label={t("archive.extract.destination")}
            data-testid="extract-destination"
            value={destinationFolder}
            placeholder={t("archive.extract.destinationPlaceholder")}
            onChange={(event) => {
              setDestinationFolder(event.target.value);
              if (error) setError(null);
            }}
          />

          <Input
            label={t("archive.extract.folderName")}
            data-testid="extract-folder-name"
            value={folderName}
            placeholder={t("archive.extract.folderNamePlaceholder")}
            error={!folderNameValid ? t("archive.extract.invalidFolderName") : undefined}
            onChange={(event) => {
              setFolderName(event.target.value);
              if (error) setError(null);
            }}
          />

          {destination ? (
            <p
              data-testid="extract-final-destination"
              className="truncate-1 rounded-[var(--radius-md)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
              title={destination}
            >
              {destination}
            </p>
          ) : null}

          <Input
            label={t("archive.extract.password")}
            data-testid="extract-password"
            type="password"
            autoComplete="off"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (error) setError(null);
            }}
          />
          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("archive.extract.passwordHint")}
          </p>

          <Checkbox
            data-testid="extract-show-when-done"
            checked={showWhenDone}
            onCheckedChange={(checked) => setShowWhenDone(checked === true)}
            label={t("archive.extract.showWhenDone")}
          />

          {platform !== "windows" ? (
            <Checkbox
              data-testid="extract-allow-symlinks"
              checked={allowSymlinks}
              onCheckedChange={(checked) => setAllowSymlinks(checked === true)}
              label={t("archive.extract.allowSymlinks")}
            />
          ) : null}

          {error ? (
            <p
              role="alert"
              data-testid="extract-error"
              className="rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-sm)] text-[var(--danger)]"
            >
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="sm" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="extract-submit"
              disabled={busy}
            >
              {busy ? <Spinner size={13} /> : <ExtractIcon size={14} />}
              {busy ? t("archive.extract.extracting") : t("archive.extract.extractAction")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function defaultArchiveBase(sources: string[]): string {
  if (sources.length === 1) {
    const name = baseNameOfPath(sources[0] ?? "");
    if (!name) return "Archive";
    const lastDot = name.lastIndexOf(".");
    if (lastDot > 0) {
      // Keep folder names intact; strip a file extension for files.
      const browser = useBrowserStore.getState();
      const tab = browser.tabs.find((item) => item.id === browser.activeTabId);
      const entry = tab?.entries.find((item) => item.id === sources[0]);
      if (entry?.kind !== "folder") return name.slice(0, lastDot);
    }
    return name;
  }
  return "Archive";
}

export function CompressDialog() {
  const dialog = useArchivesStore((state) => state.compressDialog);
  const close = useArchivesStore((state) => state.closeCompressDialog);
  const startCompress = useArchivesStore((state) => state.startCompressFromDialog);
  const [name, setName] = useState("Archive");
  const [format, setFormat] = useState<"zip" | "7z" | "tar.gz" | "tar">("zip");
  const [level, setLevel] = useState<"store" | "fast" | "normal" | "maximum">("normal");
  const [password, setPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset fields when a new selection opens the dialog
  useEffect(() => {
    if (!dialog) return;
    setName(defaultArchiveBase(dialog.sources));
    setFormat("zip");
    setLevel("normal");
    setPassword("");
    setLocalError(null);
  }, [dialog?.directory, dialog?.sources.join("\u001f"), dialog]);

  const platform = useBrowserStore((state) => state.platform);
  const compressDialog = useArchivesStore((state) => state.compressDialog);
  if (!dialog) return null;

  const extension = format === "7z" ? "7z" : format === "tar.gz" ? "tar.gz" : "tar";
  const finalName = name.trim()
    ? name.trim().toLowerCase().endsWith(`.${extension}`) ||
      (format === "tar.gz" && name.trim().toLowerCase().endsWith(".tgz"))
      ? name.trim()
      : `${name.trim()}.${extension}`
    : `Archive.${extension}`;
  const busy = compressDialog?.busy === true || dialog.busy === true;
  const storeError = dialog.error ?? null;
  const error = localError ?? storeError;
  const scan = dialog.scan;
  const scanError = dialog.scanError;
  const loading = dialog.loading;
  const canSubmit =
    !busy && !loading && !scanError && (scan ? scan.files > 0 : true) && name.trim().length > 0;

  const submit = async () => {
    const trimmed = name.trim();
    if (
      !trimmed ||
      trimmed.includes("/") ||
      trimmed.includes("\\") ||
      trimmed === "." ||
      trimmed === ".."
    ) {
      setLocalError(t("archive.compress.invalidName"));
      return;
    }
    setLocalError(null);
    await startCompress({
      sources: dialog.sources,
      directory: dialog.directory,
      name: trimmed,
      format,
      level,
      password: password.trim() ? password : null,
    });
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="md"
        title={t("archive.compress.title")}
        description={t("archive.compress.subtitle", { count: dialog.sources.length })}
        data-testid="compress-dialog"
      >
        <form
          className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            <CompressIcon size={15} className="text-[var(--accent)]" />
            {loading ? (
              <span className="flex items-center gap-2 text-[length:var(--text-sm)]">
                <Spinner size={12} /> {t("common.loading")}
              </span>
            ) : scan ? (
              <span data-testid="compress-scan-summary">
                {t("archive.compress.summary", {
                  files: scan.files,
                  folders: scan.folders,
                  size: formatBytes(scan.bytes),
                })}
              </span>
            ) : (
              <span>{dialog.sources.length} item(s)</span>
            )}
          </div>

          <Input
            label={t("archive.compress.name")}
            data-testid="compress-name"
            value={name}
            placeholder={t("archive.compress.namePlaceholder")}
            onChange={(event) => {
              setName(event.target.value);
              if (localError) setLocalError(null);
            }}
          />
          <p className="-mt-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {finalName} · {t("archive.compress.conflictSafeNote")}
          </p>

          <Select
            label={t("archive.compress.format")}
            value={format}
            onValueChange={(value) =>
              setFormat(value === "7z" || value === "tar.gz" || value === "tar" ? value : "zip")
            }
            options={[
              { value: "zip", label: t("archive.compress.formatZip") },
              { value: "7z", label: t("archive.compress.format7z") },
              { value: "tar.gz", label: t("archive.compress.formatTarGz") },
            ]}
          />

          <Select
            label={t("archive.compress.level")}
            value={level}
            onValueChange={(value) =>
              setLevel(
                value === "store" || value === "fast" || value === "maximum" ? value : "normal",
              )
            }
            options={[
              { value: "store", label: t("archive.compress.levelStore") },
              { value: "fast", label: t("archive.compress.levelFast") },
              { value: "normal", label: t("archive.compress.levelNormal") },
              { value: "maximum", label: t("archive.compress.levelMaximum") },
            ]}
          />

          <Input
            label={t("archive.compress.password")}
            data-testid="compress-password"
            type="password"
            autoComplete="off"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p className="-mt-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("archive.compress.passwordHint")}
          </p>

          <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("archive.compress.addingUnsupported")} {t("archive.compress.splitUnsupported")}
          </p>

          {scanError ? (
            <p
              role="alert"
              data-testid="compress-scan-error"
              className="rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-sm)] text-[var(--danger)]"
            >
              {scanError}
            </p>
          ) : null}
          {error ? (
            <p
              role="alert"
              data-testid="compress-error"
              className="rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-sm)] text-[var(--danger)]"
            >
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="sm" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="compress-submit"
              disabled={!canSubmit}
            >
              {busy ? <Spinner size={13} /> : <ArchiveIcon size={14} />}
              {busy ? t("archive.compress.compressing") : t("archive.compress.compressAction")}
            </Button>
          </div>
          <span className="sr-only" data-platform={platform}>
            {finalName}
          </span>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { extractionParentForArchive, validateFolderName };
