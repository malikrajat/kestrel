import { CheckIcon, DownloadIcon, ExternalLinkIcon, StoreIcon } from "@/components/icons";
import { Button, Dialog, DialogContent, DialogFooter, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { useSettingsStore } from "@/stores/settings";
import { useUpdatesStore } from "@/stores/updates";

/**
 * Startup update popup. When GitHub has a newer release, the user only needs
 * to click "Update now": Kestrel downloads the verified installer if needed,
 * launches it silently and the NSIS updater relaunches the new version.
 */
export function UpdateAvailableDialog() {
  const appInfo = useSettingsStore((state) => state.appInfo);
  const popupOpen = useUpdatesStore((state) => state.popupOpen);
  const phase = useUpdatesStore((state) => state.phase);
  const result = useUpdatesStore((state) => state.result);
  const error = useUpdatesStore((state) => state.error);
  const progress = useUpdatesStore((state) => state.progress);
  const downloadResult = useUpdatesStore((state) => state.downloadResult);
  const installWhenReady = useUpdatesStore((state) => state.installWhenReady);
  const updateAndInstall = useUpdatesStore((state) => state.updateAndInstall);
  const dismissPopup = useUpdatesStore((state) => state.dismissPopup);
  const openReleaseNotes = useUpdatesStore((state) => state.openReleaseNotes);

  const update = result?.update;
  if (!popupOpen || !result || !update || !appInfo) return null;

  const packaged = appInfo.packaged;
  const downloading = phase === "downloading";
  const installing = phase === "installing";
  const awaitingInstall = downloading && installWhenReady;
  const percent = progress?.percent ?? null;
  const readySize = downloadResult ? formatBytes(downloadResult.bytes) : "";
  const busy = installing || awaitingInstall;

  return (
    <Dialog
      open={popupOpen}
      onOpenChange={(open) => {
        if (!open) dismissPopup();
      }}
    >
      <DialogContent
        title={t("updates.popupTitle", { version: update.version })}
        description={t("updates.popupDescription", { current: result.currentVersion })}
        size="md"
        tone="info"
        icon={<DownloadIcon size={18} />}
        data-testid="update-dialog"
      >
        <div className="flex flex-col gap-3 overflow-y-auto px-5 py-4 text-[length:var(--text-sm)]">
          {!packaged && update.asset ? (
            <p className="text-selectable break-all text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("updates.assetLine", {
                fileName: update.asset.name,
                size:
                  update.asset.sizeBytes > 0
                    ? formatBytes(update.asset.sizeBytes)
                    : `${update.asset.sizeBytes} B`,
              })}
            </p>
          ) : null}

          {phase === "error" && error ? (
            <div
              data-testid="update-dialog-error"
              role="alert"
              className="rounded-[var(--radius-md)] border border-[var(--danger)]/40 bg-[var(--danger-soft)] p-2.5 text-[length:var(--text-xs)] text-[var(--danger)]"
            >
              <p className="font-semibold">{error.message}</p>
              {error.detail ? (
                <p className="text-selectable mt-1 break-words opacity-80">{error.detail}</p>
              ) : null}
            </div>
          ) : null}

          {!packaged && downloading ? (
            <div className="space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
                  style={{ width: `${percent ?? 15}%` }}
                />
              </div>
              <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("updates.popupDownloading", {
                  percent: percent !== null ? `${percent}%` : "",
                }).trim()}
              </p>
            </div>
          ) : null}

          {!packaged && phase === "ready" && downloadResult ? (
            <p className="flex items-center gap-1.5 text-[length:var(--text-xs)] text-[var(--success)]">
              <CheckIcon size={13} />
              {t("updates.popupReady", { size: readySize })}
            </p>
          ) : null}

          {!packaged && installing ? (
            <p className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              <Spinner size={12} /> {t("updates.popupInstalling")}
            </p>
          ) : null}

          {packaged ? (
            <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("updates.availableStoreDescription")}
            </p>
          ) : null}

          {update.notes ? (
            <div className="space-y-1">
              <p className="text-[length:var(--text-xs)] font-semibold text-[var(--text-primary)]">
                {t("updates.popupNotesHeading")}
              </p>
              <pre className="text-selectable max-h-44 overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-[family-name:var(--font-ui)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {update.notes}
              </pre>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            size="sm"
            variant="subtle"
            className="mr-auto"
            onClick={() => void openReleaseNotes()}
            disabled={!update.releaseUrl}
          >
            <ExternalLinkIcon size={13} /> {t("updates.actionReleaseNotes")}
          </Button>
          <Button size="sm" variant="secondary" onClick={dismissPopup} disabled={busy}>
            {t("updates.popupLater")}
          </Button>
          {packaged ? (
            <Button size="sm" variant="primary" onClick={() => void updateAndInstall()}>
              <StoreIcon size={14} /> {t("updates.actionOpenStore")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              data-testid="update-dialog-update"
              disabled={!update.asset || busy}
              onClick={() => void updateAndInstall()}
            >
              {busy ? <Spinner size={13} /> : <DownloadIcon size={14} />}
              {busy ? t("updates.popupUpdating") : t("updates.actionUpdateNow")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
