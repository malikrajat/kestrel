// Phase 15.1 read-only Volume Hub section: lists every physical disk and
// partition Kestrel can see (including drives the OS has not mounted),
// supports a read-only administrator scan and inspecting disk image files.
// No writes to any drive happen here.

import { useCallback, useEffect, useState } from "react";
import { AlertTriangleIcon, HardDriveIcon, PlusIcon, RefreshIcon } from "@/components/icons";
import { Banner, Button, Dialog, DialogContent, Input, Spinner } from "@/components/ui";
import { formatBytes, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ScannedVolume,
  VolumeDevice,
  VolumeDeviceList,
  VolumeImageScan,
} from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";

function deviceKey(id: string): string {
  return id.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function fsLabel(kind: string): string {
  const key = `phase15.volumes.fs.${kind}`;
  const label = t(key);
  return label === key ? kind.toUpperCase() : label;
}

function isEncrypted(volume: ScannedVolume): boolean {
  return volume.fs.kind === "bitlocker" || volume.fs.kind === "luks";
}

function VolumeBadges({ volume }: { volume: ScannedVolume }) {
  const encrypted = isEncrypted(volume);
  return (
    <span className="flex flex-wrap items-center gap-1">
      {volume.readSupported && volume.writeSupported ? (
        <span
          data-testid="volume-badge-rw"
          className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--accent)]"
        >
          {t("phase15.volumes.readWrite")}
        </span>
      ) : volume.readSupported ? (
        <span
          data-testid="volume-badge-ro"
          className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--warning)]"
        >
          {t("phase15.volumes.readOnly")}
        </span>
      ) : (
        <span
          data-testid="volume-badge-none"
          className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] text-[var(--text-secondary)]"
        >
          {encrypted ? t("phase15.volumes.encrypted") : t("phase15.volumes.detectedOnly")}
        </span>
      )}
      {volume.fs.dirty ? (
        <span
          data-testid="volume-badge-dirty"
          className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] text-[var(--warning)]"
        >
          {t("phase15.volumes.dirty")}
        </span>
      ) : null}
      {volume.bootable ? (
        <span
          data-testid="volume-badge-bootable"
          className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] text-[var(--text-secondary)]"
        >
          {t("phase15.volumes.bootable")}
        </span>
      ) : null}
      {volume.mounted && volume.osReadOnly ? (
        <span
          data-testid="volume-badge-os-ro"
          className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] text-[var(--warning)]"
        >
          {t("phase15.volumes.osReadOnly")}
        </span>
      ) : null}
    </span>
  );
}

function VolumeRows({
  volumes,
  keyPrefix,
  onOpen,
}: {
  volumes: ScannedVolume[];
  keyPrefix: string;
  onOpen: (mountPoint: string) => void;
}) {
  if (volumes.length === 0) {
    return (
      <p
        data-testid={`${keyPrefix}-empty`}
        className="border-t border-[var(--border-subtle)] pt-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
      >
        {t("phase15.volumes.noVolumes")}
      </p>
    );
  }
  return (
    <div
      data-testid={`${keyPrefix}-rows`}
      className="flex flex-col divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]"
    >
      {volumes.map((volume) => {
        const rowKey = `${keyPrefix}-${volume.index}`;
        return (
          <div
            key={`${volume.index}-${volume.offset}`}
            data-testid={`volume-row-${rowKey}`}
            className="flex flex-col gap-1 py-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <HardDriveIcon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
              <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                {volume.name}
              </span>
              <span
                data-testid={`volume-fs-${rowKey}`}
                className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--text-secondary)]"
              >
                {fsLabel(volume.fs.kind)}
              </span>
              <span
                className="truncate-1 text-[length:10px] text-[var(--text-tertiary)]"
                title={volume.typeLabel}
              >
                {volume.typeLabel}
              </span>
              <span className="ml-auto text-[length:var(--text-xs)] tabular-nums text-[var(--text-tertiary)]">
                {formatBytes(volume.size)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pl-5">
              <VolumeBadges volume={volume} />
              {volume.mounted && volume.mountPoint ? (
                <span className="flex items-center gap-1">
                  <span className="text-[length:10px] text-[var(--text-tertiary)]">
                    {t("phase15.volumes.mountedAt", { path: volume.mountPoint })}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`volume-open-${rowKey}`}
                    onClick={() => {
                      if (volume.mountPoint) onOpen(volume.mountPoint);
                    }}
                  >
                    {t("browser.menu.open")}
                  </Button>
                </span>
              ) : (
                <span className="text-[length:10px] text-[var(--text-tertiary)]">
                  {t("phase15.volumes.notMounted")}
                </span>
              )}
            </div>
            <p
              data-testid={`volume-note-${rowKey}`}
              className="pl-5 text-[length:10px] text-[var(--text-tertiary)]"
            >
              {volume.accessNote}
            </p>
            {volume.fs.note ? (
              <p className="pl-5 text-[length:10px] text-[var(--text-tertiary)]">
                {volume.fs.note}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function DeviceCard({
  device,
  onOpen,
}: {
  device: VolumeDevice;
  onOpen: (mountPoint: string) => void;
}) {
  const key = deviceKey(device.id);
  const modeLabel = device.rawAccess
    ? device.elevated
      ? t("phase15.volumes.adminScan")
      : t("phase15.volumes.directScan")
    : t("phase15.volumes.osMetadata");
  return (
    <div
      data-testid={`volume-device-${key}`}
      className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-sm)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <HardDriveIcon size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate-1 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
            {device.name}
          </span>
          <span className="block truncate-1 text-[length:10px] text-[var(--text-tertiary)]">
            {[
              device.kind,
              device.transport && device.transport !== "unknown" ? device.transport : null,
              device.tableName,
              formatBytes(device.size),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <span
          data-testid={`volume-device-mode-${key}`}
          className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[length:10px] text-[var(--text-secondary)]"
        >
          {modeLabel}
        </span>
      </div>
      {device.warnings.length > 0 ? (
        <div className="mt-2 flex flex-col gap-1 text-[length:10px] text-[var(--warning)]">
          {device.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1">
              <AlertTriangleIcon size={11} className="mt-0.5 shrink-0" />
              <span>{warning}</span>
            </p>
          ))}
        </div>
      ) : null}
      <div className="mt-2">
        <VolumeRows volumes={device.volumes} keyPrefix={key} onOpen={onOpen} />
      </div>
    </div>
  );
}

export function VolumeHubSection() {
  const [list, setList] = useState<VolumeDeviceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanningElevated, setScanningElevated] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  const [imagePath, setImagePath] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageScan, setImageScan] = useState<VolumeImageScan | null>(null);
  const activeTabId = useBrowserStore((state) => state.activeTabId);
  const navigate = useBrowserStore((state) => state.navigate);
  const createTab = useBrowserStore((state) => state.createTab);

  const openMount = useCallback(
    (mountPoint: string) => {
      if (!mountPoint) return;
      if (activeTabId) {
        void navigate(activeTabId, localLocation(mountPoint), { recordRecent: true });
      } else {
        createTab(localLocation(mountPoint), { activate: true });
      }
    },
    [activeTabId, createTab, navigate],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.listVolumeDevices();
      setList(next);
      setScanNotice(null);
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const scanElevated = async () => {
    setScanningElevated(true);
    setError(null);
    try {
      const next = await api.scanVolumeDevicesElevated();
      setList(next);
      setScanNotice(t("phase15.volumes.elevatedDone"));
    } catch (reason) {
      setError(toErrorEnvelope(reason).message);
    } finally {
      setScanningElevated(false);
    }
  };

  const openImageDialog = () => {
    setImageError(null);
    setImageScan(null);
    setImageOpen(true);
  };

  const inspectImage = async () => {
    if (!imagePath.trim()) {
      setImageError(t("phase15.volumes.imageEmpty"));
      return;
    }
    setImageBusy(true);
    setImageError(null);
    try {
      const result = await api.scanVolumeImage(imagePath);
      setImageScan(result);
    } catch (reason) {
      setImageScan(null);
      setImageError(toErrorEnvelope(reason).message);
    } finally {
      setImageBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="computer-volumes"
      data-testid="computer-volumes-section"
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="computer-volumes"
          className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
        >
          <HardDriveIcon size={14} className="text-[var(--accent)]" />
          {t("phase15.volumes.heading")}
        </h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            data-testid="volume-inspect-image"
            onClick={openImageDialog}
          >
            <PlusIcon size={12} />
            {t("phase15.volumes.inspectImage")}
          </Button>
          {list?.canScanElevated !== false ? (
            <Button
              size="sm"
              variant="secondary"
              data-testid="volume-scan-elevated"
              disabled={scanningElevated}
              onClick={() => void scanElevated()}
            >
              {scanningElevated ? <Spinner size={12} /> : <HardDriveIcon size={12} />}
              {scanningElevated ? t("phase15.volumes.scanning") : t("phase15.volumes.scanElevated")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            data-testid="volume-refresh"
            disabled={loading}
            onClick={() => void load()}
          >
            {loading ? <Spinner size={12} /> : <RefreshIcon size={12} />}
            {t("phase15.volumes.refresh")}
          </Button>
        </div>
      </div>
      <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
        {t("phase15.volumes.intro")}
      </p>
      {list?.elevatedHint ? (
        <p
          data-testid="volume-elevated-hint"
          className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
        >
          {list.elevatedHint}
        </p>
      ) : null}
      {scanNotice ? (
        <Banner tone="success" title={scanNotice} data-testid="volume-scan-notice" />
      ) : null}
      {error ? <Banner tone="danger" title={error} data-testid="volume-error" /> : null}
      {list && list.warnings.length > 0 ? (
        <div
          data-testid="volume-warnings"
          className="flex flex-col gap-1 rounded-[var(--radius-md)] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          {list.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1.5">
              <AlertTriangleIcon size={12} className="mt-0.5 shrink-0 text-[var(--warning)]" />
              <span>{warning}</span>
            </p>
          ))}
        </div>
      ) : null}
      {!list && loading ? (
        <div
          role="status"
          data-testid="volume-loading"
          className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
        >
          <Spinner size={13} />
          {t("common.loading")}
        </div>
      ) : null}
      {list && list.devices.length === 0 ? (
        <p
          data-testid="volume-empty"
          className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-3 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
        >
          {t("phase15.volumes.noDevices")}
        </p>
      ) : null}
      {list && list.devices.length > 0 ? (
        <div data-testid="volume-devices" className="flex flex-col gap-2">
          <span className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("phase15.volumes.deviceCount", { count: list.devices.length })}
          </span>
          {list.devices.map((device) => (
            <DeviceCard key={device.id} device={device} onOpen={openMount} />
          ))}
        </div>
      ) : null}
      <Dialog
        open={imageOpen}
        onOpenChange={(next) => {
          setImageOpen(next);
          if (!next) setImageError(null);
        }}
      >
        <DialogContent
          title={t("phase15.volumes.imageDialogTitle")}
          description={t("phase15.volumes.imageDialogHint")}
          size="lg"
          data-testid="volume-image-dialog"
        >
          <div className="flex flex-col gap-3 px-5 py-4">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void inspectImage();
              }}
              className="flex flex-col gap-2"
            >
              <Input
                label={t("phase15.volumes.imagePathLabel")}
                data-testid="volume-image-path"
                value={imagePath}
                placeholder={t("phase15.volumes.imagePathPlaceholder")}
                onChange={(event) => {
                  setImagePath(event.target.value);
                  if (imageError) setImageError(null);
                }}
              />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  type="submit"
                  data-testid="volume-image-submit"
                  disabled={imageBusy}
                >
                  {imageBusy ? <Spinner size={12} /> : null}
                  {imageBusy
                    ? t("phase15.volumes.imageInspecting")
                    : t("phase15.volumes.imageInspect")}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setImageOpen(false)}>
                  {t("common.close")}
                </Button>
              </div>
            </form>
            {imageError ? (
              <Banner tone="danger" title={imageError} data-testid="volume-image-error" />
            ) : null}
            {imageScan ? (
              <div
                data-testid="volume-image-result"
                className="flex flex-col gap-1 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                    {imageScan.fileName}
                  </span>
                  <span className="text-[length:10px] text-[var(--text-tertiary)]">
                    {imageScan.tableName} · {formatBytes(imageScan.size)}
                  </span>
                </div>
                <span
                  className="truncate-1 text-[length:10px] text-[var(--text-tertiary)]"
                  title={imageScan.path}
                >
                  {imageScan.path}
                </span>
                {imageScan.warnings.map((warning) => (
                  <p
                    key={warning}
                    className="flex items-start gap-1 text-[length:10px] text-[var(--warning)]"
                  >
                    <AlertTriangleIcon size={11} className="mt-0.5 shrink-0" />
                    <span>{warning}</span>
                  </p>
                ))}
                <VolumeRows
                  volumes={imageScan.volumes}
                  keyPrefix="image"
                  onOpen={(mountPoint) => {
                    setImageOpen(false);
                    openMount(mountPoint);
                  }}
                />
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
