// Phase 10 drive properties and safe actions dialog (items 10.02/10.11).

import { useCallback, useEffect, useState } from "react";
import {
  DriveCapacityBar,
  DriveGlyph,
  driveKindLabelKey,
  driveMediaLabelKey,
} from "@/components/browser/driveShared";
import { AlertTriangleIcon, HardDriveIcon, RefreshIcon, TerminalIcon } from "@/components/icons";
import { Button, Dialog, DialogClose, DialogContent, Input, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type { DriveInfo, DriveToolInfo } from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";
import { useNetworkStore } from "@/stores/network";
import { usePlatformStore } from "@/stores/platform";
import { useUiStore } from "@/stores/ui";

function DetailRow({
  label,
  value,
  testId,
}: {
  label: string;
  value: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="grid grid-cols-[150px_minmax(0,1fr)] items-start gap-3 py-1">
      <dt className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">{label}</dt>
      <dd
        data-testid={testId}
        className="text-selectable break-words text-[length:var(--text-sm)] text-[var(--text-primary)]"
      >
        {value}
      </dd>
    </div>
  );
}

export function DrivePropertiesDialog() {
  const driveId = useUiStore((state) => state.drivePropertiesId);
  const close = useUiStore((state) => state.closeDriveProperties);
  const capabilities = usePlatformStore((state) => state.capabilities);

  const [drive, setDrive] = useState<DriveInfo | null>(null);
  const [tools, setTools] = useState<DriveToolInfo[]>([]);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [toolMessage, setToolMessage] = useState<string | null>(null);
  const [confirmTool, setConfirmTool] = useState<DriveToolInfo | null>(null);
  const [imagePath, setImagePath] = useState("");
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageMessage, setImageMessage] = useState<string | null>(null);

  const loadTools = useCallback(async (id: string) => {
    setToolsLoading(true);
    setToolsError(null);
    try {
      setTools(await api.getDriveTools(id));
    } catch (reason) {
      setToolsError(toErrorEnvelope(reason).message);
      setTools([]);
    } finally {
      setToolsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!driveId) {
      setDrive(null);
      setTools([]);
      setConfirmTool(null);
      setError(null);
      setToolsError(null);
      setToolMessage(null);
      setImagePath("");
      setImageError(null);
      setImageMessage(null);
      return;
    }
    const seed = useNetworkStore.getState().drives.find((item) => item.id === driveId) ?? null;
    setDrive(seed);
    setError(null);
    setToolsError(null);
    setToolMessage(null);
    setConfirmTool(null);
    setImageError(null);
    setImageMessage(null);
    void loadTools(driveId);
    void api
      .getDriveInfo(driveId)
      .then((info) => {
        if (useUiStore.getState().drivePropertiesId === driveId) setDrive(info);
      })
      .catch(() => {});
  }, [driveId, loadTools]);

  if (!driveId) return null;

  const refresh = async () => {
    setBusy("refresh");
    setError(null);
    try {
      const info = await api.getDriveInfo(driveId);
      setDrive(info);
      await loadTools(driveId);
      await useNetworkStore.getState().refreshDrives();
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      if (envelope.code === "NOT_FOUND") {
        await useNetworkStore.getState().loadOverview({ silent: true });
        close();
        return;
      }
      setError(envelope.message);
    } finally {
      setBusy(null);
    }
  };

  if (!drive) {
    return (
      <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
        <DialogContent
          title={t("driveProps.title")}
          size="md"
          data-testid="drive-properties-dialog"
        >
          <div className="flex items-center gap-2 p-5 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            <Spinner size={14} /> {t("common.loading")}
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const mounted = drive.mountState !== "unmounted";
  const canOpen = mounted && Boolean(drive.mountPoint);
  const canTerminal = mounted && Boolean(drive.mountPoint);
  const ejectReason = drive.network
    ? t("driveProps.noEjectNetwork")
    : !drive.ejectable
      ? t("driveProps.fixedEjectReason")
      : undefined;
  const unmountReason = !drive.canUnmount ? t("driveProps.fixedUnmountReason") : undefined;

  const openDrive = async (newTab: boolean) => {
    if (!canOpen) return;
    const browser = useBrowserStore.getState();
    const location = localLocation(drive.mountPoint);
    if (newTab) {
      browser.createTab(location, { activate: true });
    } else if (browser.activeTabId) {
      await browser.navigate(browser.activeTabId, location, { recordRecent: true });
    }
    close();
  };

  const openTerminal = async () => {
    if (!canTerminal) return;
    setBusy("terminal");
    setError(null);
    try {
      await api.openInTerminal(drive.mountPoint);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(null);
    }
  };

  const runDriveAction = async (action: "mount" | "unmount" | "eject") => {
    setBusy(action);
    setError(null);
    try {
      if (action === "mount") await api.mountDrive(drive.id);
      else if (action === "eject") await api.ejectDrive(drive.id);
      else await api.unmountDrive(drive.id);
      await useNetworkStore.getState().loadOverview({ silent: true });
      if (action === "mount") {
        try {
          setDrive(await api.getDriveInfo(drive.id));
        } catch {
          close();
        }
      } else {
        close();
      }
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(null);
    }
  };

  const runTool = async (tool: DriveToolInfo) => {
    setBusy(`tool:${tool.id}`);
    setError(null);
    setToolMessage(null);
    setConfirmTool(null);
    try {
      await api.runDriveTool(drive.id, tool.id);
      setToolMessage(t("driveProps.toolOpened", { label: tool.label }));
      void useNetworkStore.getState().loadOverview({ silent: true });
    } catch (reason) {
      setToolsError(toErrorEnvelope(reason).message);
    } finally {
      setBusy(null);
    }
  };

  const mountImage = async () => {
    const path = imagePath.trim();
    if (!path) return;
    setImageBusy(true);
    setImageError(null);
    setImageMessage(null);
    try {
      await useNetworkStore.getState().mountDiskImage(path);
      setImagePath("");
      setImageMessage(t("driveProps.imageMounted"));
    } catch (reason) {
      setImageError(toErrorEnvelope(reason).message);
    } finally {
      setImageBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent
        title={t("driveProps.titleOf", { label: drive.label })}
        description={t("driveProps.subtitle")}
        size="lg"
        data-testid="drive-properties-dialog"
      >
        <div className="scroll-area min-h-0 flex-1 overflow-auto px-5 py-4">
          <div className="flex flex-col gap-4">
            {error ? (
              <div
                role="alert"
                data-testid="drive-properties-error"
                className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--danger)]"
              >
                <AlertTriangleIcon size={14} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            ) : null}

            <section className="flex items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
                <DriveGlyph drive={drive} size={20} />
              </span>
              <div className="min-w-0 flex-1">
                <p
                  data-testid="drive-properties-label"
                  className="truncate-1 text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]"
                >
                  {drive.label}
                </p>
                <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                  {drive.mountPoint || drive.mountLabel}
                </p>
                <div className="mt-2">
                  <DriveCapacityBar drive={drive} testId="drive-properties-capacity" />
                </div>
              </div>
            </section>

            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="primary"
                data-testid="drive-open"
                disabled={!canOpen}
                onClick={() => void openDrive(false)}
              >
                {t("browser.menu.open")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="drive-open-new-tab"
                disabled={!canOpen}
                onClick={() => void openDrive(true)}
              >
                {t("browser.menu.openInNewTab")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="drive-open-terminal"
                disabled={!canTerminal || busy === "terminal"}
                onClick={() => void openTerminal()}
              >
                <TerminalIcon size={13} />
                {t("browser.menuExtra.openInTerminal")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="drive-properties-refresh"
                disabled={busy === "refresh"}
                onClick={() => void refresh()}
              >
                <RefreshIcon size={13} />
                {t("driveProps.refresh")}
              </Button>
            </div>

            <section
              aria-label={t("driveProps.safeActionsHeading")}
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3"
            >
              <h3 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                {t("driveProps.safeActionsHeading")}
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {drive.canMount ? (
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid="drive-action-mount"
                    disabled={busy !== null}
                    onClick={() => void runDriveAction("mount")}
                  >
                    {t("driveProps.mount")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="drive-action-eject"
                  disabled={!drive.ejectable || busy !== null}
                  title={ejectReason}
                  onClick={() => void runDriveAction("eject")}
                >
                  {t("driveProps.eject")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="drive-action-unmount"
                  disabled={!drive.canUnmount || busy !== null}
                  title={unmountReason}
                  onClick={() => void runDriveAction("unmount")}
                >
                  {drive.network ? t("driveProps.disconnect") : t("driveProps.unmount")}
                </Button>
              </div>
              {ejectReason || unmountReason ? (
                <p
                  data-testid="drive-unsafe-explanation"
                  className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
                >
                  {unmountReason ?? ejectReason}
                </p>
              ) : null}
            </section>

            {capabilities?.supportsMountImages ? (
              <section
                aria-label={t("driveProps.mountImageHeading")}
                data-testid="drive-mount-image-section"
                className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3"
              >
                <h3 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                  {t("driveProps.mountImageHeading")}
                </h3>
                <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("driveProps.mountImageHint")}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    data-testid="drive-mount-image-input"
                    className="min-w-[240px] flex-1"
                    value={imagePath}
                    placeholder={t("driveProps.mountImagePlaceholder")}
                    disabled={imageBusy}
                    onChange={(event) => {
                      setImagePath(event.target.value);
                      setImageError(null);
                      setImageMessage(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void mountImage();
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="drive-mount-image-button"
                    disabled={imageBusy || !imagePath.trim()}
                    onClick={() => void mountImage()}
                  >
                    {imageBusy ? <Spinner size={12} /> : null}
                    {t("driveProps.mountImage")}
                  </Button>
                </div>
                {imageError ? (
                  <p
                    role="alert"
                    data-testid="drive-mount-image-error"
                    className="text-[length:var(--text-xs)] text-[var(--danger)]"
                  >
                    {imageError}
                  </p>
                ) : null}
                {imageMessage ? (
                  <p
                    role="status"
                    data-testid="drive-mount-image-message"
                    className="text-[length:var(--text-xs)] text-[var(--success)]"
                  >
                    {imageMessage}
                  </p>
                ) : null}
              </section>
            ) : null}

            <dl data-testid="drive-properties-details" className="m-0">
              <DetailRow
                label={t("driveProps.name")}
                value={drive.name}
                testId="drive-detail-name"
              />
              <DetailRow
                label={t("driveProps.mountLabel")}
                value={drive.mountLabel || "—"}
                testId="drive-detail-mount"
              />
              <DetailRow
                label={t("driveProps.mountPoint")}
                value={drive.mountPoint || t("driveProps.notMounted")}
                testId="drive-detail-path"
              />
              <DetailRow
                label={t("driveProps.fsType")}
                value={drive.fsType || "—"}
                testId="drive-detail-fs"
              />
              <DetailRow
                label={t("driveProps.kind")}
                value={t(driveKindLabelKey(drive))}
                testId="drive-detail-kind"
              />
              <DetailRow
                label={t("driveProps.mediaType")}
                value={t(driveMediaLabelKey(drive))}
                testId="drive-detail-media"
              />
              <DetailRow
                label={t("driveProps.capacity")}
                value={
                  drive.totalBytes && drive.totalBytes > 0
                    ? t("driveProps.capacitySummary", {
                        used: formatBytes(drive.totalBytes - (drive.freeBytes ?? 0)),
                        free: formatBytes(drive.freeBytes ?? 0),
                        total: formatBytes(drive.totalBytes),
                      })
                    : t("driveProps.capacityUnknown")
                }
                testId="drive-detail-capacity"
              />
              <DetailRow
                label={t("driveProps.flags")}
                value={
                  [
                    drive.readOnly ? t("driveProps.flagReadOnly") : null,
                    drive.removable ? t("driveProps.flagRemovable") : null,
                    drive.optical ? t("driveProps.flagOptical") : null,
                    drive.network ? t("driveProps.flagNetwork") : null,
                    mounted ? t("driveProps.flagMounted") : t("driveProps.flagUnmounted"),
                  ]
                    .filter(Boolean)
                    .join(", ") || "—"
                }
                testId="drive-detail-flags"
              />
              <DetailRow
                label={t("driveProps.device")}
                value={drive.device || "—"}
                testId="drive-detail-device"
              />
              <DetailRow
                label={t("driveProps.source")}
                value={drive.source || "—"}
                testId="drive-detail-source"
              />
            </dl>

            {capabilities?.supportsDriveTools ? (
              <section
                aria-label={t("driveProps.toolsHeading")}
                data-testid="drive-tools-section"
                className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3"
              >
                <h3 className="text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                  {t("driveProps.toolsHeading")}
                </h3>
                <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                  {t("driveProps.toolsHint")}
                </p>
                {toolsLoading ? (
                  <span className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    <Spinner size={11} /> {t("common.loading")}
                  </span>
                ) : toolsError ? (
                  <p
                    role="alert"
                    data-testid="drive-tools-error"
                    className="text-[length:var(--text-xs)] text-[var(--danger)]"
                  >
                    {toolsError}
                  </p>
                ) : tools.length === 0 ? (
                  <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {t("driveProps.toolsUnavailable")}
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {tools.map((tool) => {
                      const confirming = confirmTool?.id === tool.id;
                      const busyTool = busy === `tool:${tool.id}`;
                      return (
                        <div
                          key={tool.id}
                          data-testid={`drive-tool-row-${tool.id}`}
                          className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-1">
                              <span className="block text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                                {tool.label}
                              </span>
                              <span className="block text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                                {tool.available
                                  ? tool.description
                                  : (tool.unavailableReason ?? tool.description)}
                              </span>
                            </span>
                            <Button
                              size="sm"
                              variant={tool.destructive ? "danger" : "secondary"}
                              data-testid={`drive-tool-run-${tool.id}`}
                              disabled={!tool.available || busy !== null}
                              title={
                                tool.available ? undefined : (tool.unavailableReason ?? undefined)
                              }
                              onClick={() => {
                                if (tool.destructive) setConfirmTool(tool);
                                else void runTool(tool);
                              }}
                            >
                              {busyTool ? <Spinner size={11} /> : null}
                              {t("driveProps.runTool")}
                            </Button>
                          </div>
                          {confirming && tool.destructive ? (
                            <div
                              role="alertdialog"
                              aria-label={t("driveProps.confirmToolHeading", { label: tool.label })}
                              data-testid="drive-tool-confirm"
                              className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--warning)] bg-[var(--bg-subtle)] px-2.5 py-2"
                            >
                              <p className="min-w-[200px] flex-1 text-[length:var(--text-xs)] text-[var(--text-primary)]">
                                {t("driveProps.confirmToolBody", { label: tool.label })}
                              </p>
                              <Button
                                size="sm"
                                variant="danger"
                                data-testid="drive-tool-confirm-yes"
                                disabled={busy !== null}
                                onClick={() => void runTool(tool)}
                              >
                                {t("driveProps.confirmToolAction")}
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setConfirmTool(null)}
                              >
                                {t("common.cancel")}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
                {toolMessage ? (
                  <p
                    role="status"
                    data-testid="drive-tool-message"
                    className="text-[length:var(--text-xs)] text-[var(--success)]"
                  >
                    {toolMessage}
                  </p>
                ) : null}
              </section>
            ) : null}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <span className="flex items-center gap-1.5 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            <HardDriveIcon size={13} />
            {t("driveProps.footerHint")}
          </span>
          <DialogClose asChild>
            <Button size="sm" variant="secondary">
              {t("common.close")}
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
