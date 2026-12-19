// Phase 11 archive browsing chrome: read-only notice bar and the archive
// error page (password unlock, corrupt/unsafe/unsupported errors, Show in
// Folder, Open with system app, Install 7-Zip).

import { useState } from "react";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  CopyIcon,
  FolderIcon,
  LockSmallIcon,
  RefreshIcon,
} from "@/components/icons";
import { Button, Input, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { archiveOuterFilePath, parseArchivePath } from "@/lib/archivePath";
import { api } from "@/lib/ipc/client";
import { localLocation, samePath, type TabState, useBrowserStore } from "@/stores/browser";

export function ArchiveNotice({ tab }: { tab: TabState }) {
  const selectedCount = tab.selection.length;
  const format = tab.archiveFormat ?? t("archive.notice", { format: "Archive", count: 0 });
  const entryCount = tab.entries.length;
  return (
    <div
      data-testid="archive-notice"
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
    >
      <ArchiveIcon size={13} className="shrink-0 text-[var(--accent)]" />
      <span className="min-w-0 truncate-1">
        {t("archive.notice", { format, count: entryCount })}
      </span>
      {selectedCount > 0 ? (
        <span className="shrink-0 text-[var(--text-primary)]">
          · {t("archive.noticeSelected", { count: selectedCount })}
        </span>
      ) : null}
      {tab.archiveWarnings.length > 0 ? (
        <span
          data-testid="archive-warning-count"
          title={tab.archiveWarnings.join("\n")}
          className="shrink-0 rounded-[var(--radius-xs)] bg-[var(--warning-soft,var(--bg-hover))] px-1.5 py-0.5 text-[var(--warning)]"
        >
          {t("archive.warnings", { count: tab.archiveWarnings.length })}
        </span>
      ) : null}
    </div>
  );
}

function errorCopy(code: string): { title: string; hint: string } {
  if (code === "ARCHIVE_ENCRYPTED") {
    return {
      title: t("archive.errors.encryptedTitle"),
      hint: t("archive.errors.encryptedHint"),
    };
  }
  if (code === "ARCHIVE_UNSAFE") {
    return { title: t("archive.errors.unsafeTitle"), hint: t("archive.errors.unsafeHint") };
  }
  if (code === "PROVIDER_UNSUPPORTED" || code === "ARCHIVE_CORRUPT") {
    return {
      title: t("archive.errors.unsupportedTitle"),
      hint: t("archive.errors.unsupportedHint"),
    };
  }
  return { title: t("archive.errors.corruptTitle"), hint: t("archive.errors.corruptHint") };
}

export function ArchiveErrorState({ tab }: { tab: TabState }) {
  const envelope = tab.error;
  const unlockArchive = useBrowserStore((state) => state.unlockArchive);
  const goUp = useBrowserStore((state) => state.goUp);
  const navigate = useBrowserStore((state) => state.navigate);
  const retry = useBrowserStore((state) => state.retry);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  if (!envelope) return null;

  const isEncrypted = envelope.code === "ARCHIVE_ENCRYPTED";
  const install7zip = envelope.detail?.includes("7-zip") || envelope.detail === "install-7zip";
  const copy = isEncrypted
    ? {
        title: t("archive.errors.encryptedTitle"),
        hint: t("archive.errors.encryptedHint"),
      }
    : errorCopy(envelope.code);
  const parsed = parseArchivePath(tab.location.path);
  const outerFile = archiveOuterFilePath(parsed);

  const unlock = async () => {
    setBusy(true);
    setPasswordError(null);
    await unlockArchive(tab.id, password);
    setBusy(false);
    const latest = useBrowserStore.getState().tabs.find((item) => item.id === tab.id);
    if (latest?.error) {
      setPasswordError(
        latest.error.code === "ARCHIVE_ENCRYPTED"
          ? latest.error.detail === "wrong-password"
            ? t("archive.errors.wrongPassword")
            : latest.error.message
          : latest.error.message,
      );
    } else {
      setPassword("");
    }
  };

  const showInFolder = async () => {
    try {
      const parent = await api.localParentLocation(localLocation(outerFile));
      if (!parent) return;
      await navigate(tab.id, parent, { selectAfterLoad: outerFile, recordRecent: false });
    } catch {
      // best-effort navigation
    }
  };

  const openWithOs = () => {
    if (!outerFile) return;
    void api.openItem(outerFile).catch(() => {});
  };

  const copyDetails = async () => {
    const text = [
      `code: ${envelope.code}`,
      `message: ${envelope.message}`,
      envelope.detail ? `detail: ${envelope.detail}` : "",
      envelope.location ? `location: ${envelope.location}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // Clipboard may be unavailable in tests/headless contexts.
    }
  };

  return (
    <div
      role="alert"
      data-testid="archive-error"
      className="flex flex-1 flex-col items-center justify-center gap-4 bg-[var(--bg-content)] p-8"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]">
        {isEncrypted ? <LockSmallIcon size={22} /> : <AlertTriangleIcon size={22} />}
      </span>
      <div className="max-w-[560px] text-center">
        <h1 className="text-[length:var(--text-lg)] font-semibold text-[var(--text-primary)]">
          {copy.title}
        </h1>
        <p className="mt-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          {copy.hint}
        </p>
        <p className="mt-2 break-words text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
          {envelope.message} · {tab.location.display || parsed.archives[0]}
        </p>
      </div>

      {isEncrypted ? (
        <form
          className="flex w-[min(420px,100%)] flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void unlock();
          }}
        >
          <Input
            label={t("archive.errors.passwordPlaceholder")}
            data-testid="archive-password-input"
            type="password"
            autoComplete="off"
            value={password}
            disabled={busy}
            error={passwordError ?? undefined}
            onChange={(event) => {
              setPassword(event.target.value);
              if (passwordError) setPasswordError(null);
            }}
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            data-testid="archive-unlock-button"
            disabled={busy || password.length === 0}
          >
            {busy ? <Spinner size={13} /> : <LockSmallIcon size={14} />}
            {t("archive.errors.unlock")}
          </Button>
        </form>
      ) : null}

      {envelope.detail && !isEncrypted ? (
        <pre className="text-selectable max-h-32 w-[min(620px,100%)] overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
          {envelope.detail}
        </pre>
      ) : null}

      <div className="flex flex-wrap items-center justify-center gap-2">
        {!isEncrypted ? (
          <Button variant="primary" size="sm" onClick={() => void retry(tab.id)}>
            <RefreshIcon size={14} />
            {t("common.retry")}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          data-testid="archive-go-up"
          onClick={() => void goUp(tab.id)}
        >
          <FolderIcon size={14} />
          {t("browser.go.enclosingFolder")}
        </Button>
        {!isEncrypted && outerFile ? (
          <Button
            variant="secondary"
            size="sm"
            data-testid="archive-show-in-folder"
            onClick={() => void showInFolder()}
          >
            <FolderIcon size={14} />
            {t("archive.errors.showInFolder")}
          </Button>
        ) : null}
        {!isEncrypted && outerFile ? (
          <Button
            variant="secondary"
            size="sm"
            data-testid="archive-open-with-os"
            onClick={openWithOs}
          >
            {t("archive.errors.openWithOs")}
          </Button>
        ) : null}
        {install7zip ? (
          <Button
            variant="primary"
            size="sm"
            data-testid="archive-install-7zip"
            onClick={() => {
              void api.openExternalUrl("https://www.7-zip.org/").catch(() => {});
            }}
          >
            {t("archive.errors.install7zip")}
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={() => void copyDetails()}>
          <CopyIcon size={14} />
          {copied ? t("browser.errors.copiedDetails") : t("browser.errors.copyDetails")}
        </Button>
      </div>
    </div>
  );
}

export { samePath };
