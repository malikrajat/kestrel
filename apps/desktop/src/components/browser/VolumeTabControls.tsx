// Phase 15 volume-tab controls: filesystem badge, read-only/writable status,
// explicit enable-editing confirmation dialog (remember toggle default OFF),
// and Safely Eject.

import { useState } from "react";
import { HardDriveIcon } from "@/components/icons";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Spinner,
} from "@/components/ui";
import { formatBytes, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { OpenedVolume } from "@/lib/ipc/types";
import { volumeStableIdOfPath } from "@/lib/volumePath";
import { useBrowserStore } from "@/stores/browser";
import { useToastStore } from "@/stores/toast";

function fsLabel(kind: string): string {
  const key = `phase15.volumes.fs.${kind}` as MessageKey;
  const label = t(key);
  return label === key ? kind.toUpperCase() : label;
}

export function VolumeTabControls() {
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const refresh = useBrowserStore((state) => state.refresh);
  const closeTab = useBrowserStore((state) => state.closeTab);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ejecting, setEjecting] = useState(false);

  if (activeTab?.location.provider !== "volume") return null;
  const stableId = volumeStableIdOfPath(activeTab.location.path);
  const info: OpenedVolume | null = activeTab.volumeInfo;
  const writable = info?.writeEnabled === true && info.capabilities.write === true;
  const canEnable = Boolean(info?.writeAvailable && !writable);

  const openDialog = () => {
    setRemember(false);
    setError(null);
    setDialogOpen(true);
  };

  const enableWrite = async () => {
    if (!activeTab || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.enableVolumeWrite(activeTab.location, remember);
      setDialogOpen(false);
      await refresh(activeTab.id);
      useToastStore.getState().push({
        title: t("phase15.volumeBrowser.writeEnabledNotice"),
        tone: "success",
        durationMs: 2600,
      });
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const safelyEject = async () => {
    if (!stableId || ejecting) return;
    setEjecting(true);
    try {
      await api.safelyEjectVolume(stableId);
      closeTab(activeTab.id);
      useToastStore.getState().push({
        title: t("phase15.volumeBrowser.ejectedNotice"),
        tone: "success",
        durationMs: 2600,
      });
    } catch (reason) {
      useToastStore
        .getState()
        .pushError(toErrorEnvelope(reason), t("phase15.volumeBrowser.ejectFailed"));
    } finally {
      setEjecting(false);
    }
  };

  return (
    <div data-testid="volume-tab-controls" className="flex min-w-0 items-center gap-1.5">
      {info ? (
        <span
          data-testid="status-volume-fs"
          className="flex items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:10px] font-medium text-[var(--text-secondary)]"
          title={info.note ?? info.info.readOnlyReason ?? undefined}
        >
          <HardDriveIcon size={11} />
          {fsLabel(info.info.kind)}
        </span>
      ) : null}
      {info ? (
        writable ? (
          <span
            data-testid="status-volume-writable"
            className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:10px] font-medium text-[var(--accent)]"
          >
            {t("phase15.volumeBrowser.writableBadge")}
          </span>
        ) : (
          <span
            data-testid="status-volume-readonly"
            className="rounded-full bg-[var(--warning)]/15 px-2 py-0.5 text-[length:10px] font-medium text-[var(--warning)]"
            title={info.note ?? info.info.readOnlyReason ?? undefined}
          >
            {t("phase15.volumeBrowser.readOnlyBadge")}
          </span>
        )
      ) : null}
      {canEnable ? (
        <Button
          size="sm"
          variant="secondary"
          data-testid="volume-enable-write"
          onClick={openDialog}
        >
          {t("phase15.volumeBrowser.enableEditing")}
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        data-testid="volume-safely-eject"
        disabled={ejecting}
        onClick={() => void safelyEject()}
      >
        {ejecting ? <Spinner size={11} /> : null}
        {t("phase15.volumeBrowser.safelyEject")}
      </Button>
      <Dialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!busy) {
            setDialogOpen(next);
            if (!next) setError(null);
          }
        }}
      >
        <DialogContent
          title={t("phase15.volumeBrowser.enableDialogTitle")}
          description={t("phase15.volumeBrowser.enableDialogDescription", {
            name: info?.location.display ?? activeTab.title,
          })}
          size="md"
          data-testid="volume-enable-write-dialog"
        >
          <div className="flex flex-col gap-3 px-5 py-4">
            <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[length:var(--text-sm)]">
              <dt className="text-[var(--text-tertiary)]">
                {t("phase15.volumeBrowser.identityLabel")}
              </dt>
              <dd data-testid="volume-enable-identity">{info?.location.display}</dd>
              <dt className="text-[var(--text-tertiary)]">
                {t("phase15.volumeBrowser.identityFilesystem")}
              </dt>
              <dd>{info ? fsLabel(info.info.kind) : ""}</dd>
              <dt className="text-[var(--text-tertiary)]">
                {t("phase15.volumeBrowser.identityUuid")}
              </dt>
              <dd className="truncate-1">
                {info?.info.uuid ?? t("phase15.volumeBrowser.notReported")}
              </dd>
              <dt className="text-[var(--text-tertiary)]">
                {t("phase15.volumeBrowser.identityCapacity")}
              </dt>
              <dd>{info ? formatBytes(info.info.capacity) : ""}</dd>
            </dl>
            <p className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t("phase15.volumeBrowser.enableDialogConsequence")}
            </p>
            <Checkbox
              data-testid="volume-remember-consent"
              checked={remember}
              onCheckedChange={(checked) => setRemember(checked === true)}
              label={t("phase15.volumeBrowser.rememberConsent")}
              description={t("phase15.volumeBrowser.rememberConsentHint")}
            />
            {error ? (
              <Banner tone="danger" title={error} data-testid="volume-enable-write-error" />
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setDialogOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="volume-enable-write-confirm"
              disabled={busy}
              onClick={() => void enableWrite()}
            >
              {busy ? <Spinner size={12} /> : null}
              {t("phase15.volumeBrowser.enableEditingConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
