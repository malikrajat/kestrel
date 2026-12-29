// Phase 15 Volume Hub: lists every physical disk and partition Kestrel can
// see (including drives the OS has not mounted), supports a read-only
// administrator scan and disk image inspection, and opens readable volumes
// read-only in the universal volume browser. Encrypted volumes expose an
// explicit unlock flow with typed helper-missing/wrong-password errors.

import { useCallback, useEffect, useState } from "react";
import { AlertTriangleIcon, HardDriveIcon, PlusIcon, RefreshIcon } from "@/components/icons";
import { Banner, Button, Dialog, DialogContent, Input, Spinner } from "@/components/ui";
import { formatBytes, type MessageKey, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ScannedVolume,
  TabLocation,
  VolumeChoice,
  VolumeDevice,
  VolumeDeviceList,
  VolumeImageScan,
} from "@/lib/ipc/types";
import { localLocation, useBrowserStore } from "@/stores/browser";

function deviceKey(id: string): string {
  return id.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function fsLabel(kind: string): string {
  const key = `phase15.volumes.fs.${kind}` as MessageKey;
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
          className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--warning)]"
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
          className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--warning)]"
        >
          {t("phase15.volumes.osReadOnly")}
        </span>
      ) : null}
    </span>
  );
}

interface VolumeRowActions {
  onOpenLocal: (mountPoint: string) => void;
  onOpenVolume: (volume: ScannedVolume, rowKey: string) => void;
  onUnlock: (volume: ScannedVolume, rowKey: string) => void;
  onEject: (volume: ScannedVolume, rowKey: string) => void;
  openingKey: string | null;
  ejectingKey: string | null;
}

function VolumeRows({
  volumes,
  keyPrefix,
  actions,
}: {
  volumes: ScannedVolume[];
  keyPrefix: string;
  actions: VolumeRowActions;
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
        const encrypted = isEncrypted(volume);
        const stableId = volume.stableId ?? "";
        const canOpenVolume = volume.readSupported && !volume.mounted && Boolean(stableId);
        const canEject = Boolean(stableId) && (volume.mounted || !volume.readSupported);
        const opening = actions.openingKey === rowKey;
        const ejecting = actions.ejectingKey === rowKey;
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
                      if (volume.mountPoint) actions.onOpenLocal(volume.mountPoint);
                    }}
                  >
                    {t("browser.menu.open")}
                  </Button>
                </span>
              ) : (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[length:10px] text-[var(--text-tertiary)]">
                    {t("phase15.volumes.notMounted")}
                  </span>
                  {encrypted ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`volume-unlock-${rowKey}`}
                      onClick={() => actions.onUnlock(volume, rowKey)}
                    >
                      {t("phase15.volumes.unlock")}
                    </Button>
                  ) : canOpenVolume ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`volume-open-${rowKey}`}
                      disabled={opening}
                      onClick={() => actions.onOpenVolume(volume, rowKey)}
                    >
                      {opening ? <Spinner size={11} /> : null}
                      {t("phase15.volumes.openInKestrel")}
                    </Button>
                  ) : null}
                </span>
              )}
              {canEject ? (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={`volume-eject-${rowKey}`}
                  disabled={ejecting}
                  onClick={() => actions.onEject(volume, rowKey)}
                >
                  {ejecting ? <Spinner size={11} /> : null}
                  {t("phase15.volumeBrowser.safelyEject")}
                </Button>
              ) : null}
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

function DeviceCard({ device, actions }: { device: VolumeDevice; actions: VolumeRowActions }) {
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
        <VolumeRows volumes={device.volumes} keyPrefix={key} actions={actions} />
      </div>
    </div>
  );
}

interface PasswordPromptState {
  stableId: string;
  name: string;
  mode: "unlock" | "filevault";
  error: string | null;
  busy: boolean;
}

interface ChoosePromptState {
  containerLabel: string;
  containerUuid?: string | null;
  volumes: VolumeChoice[];
  password?: string | null;
}

export function VolumeHubSection() {
  const [list, setList] = useState<VolumeDeviceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanningElevated, setScanningElevated] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  const [imagePath, setImagePath] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageScan, setImageScan] = useState<VolumeImageScan | null>(null);
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const [ejectingKey, setEjectingKey] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPromptState | null>(null);
  const [passwordValue, setPasswordValue] = useState("");
  const [choosePrompt, setChoosePrompt] = useState<ChoosePromptState | null>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);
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

  const navigateToVolumeLocation = useCallback(
    (location: TabLocation) => {
      if (activeTabId) {
        void navigate(activeTabId, location, { recordRecent: false });
      } else {
        createTab(location, { activate: true });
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

  const openVolume = useCallback(
    async (
      stableId: string,
      name: string,
      password?: string | null,
      rowKey?: string | null,
      source: "hub" | "image" = "hub",
    ) => {
      if (!stableId) return;
      setActionError(null);
      setActionNotice(null);
      if (rowKey) setOpeningKey(rowKey);
      try {
        const response = await api.openVolume(stableId, password ?? null, null);
        if (response.kind === "choose") {
          setChoosePrompt({
            containerLabel: response.containerLabel,
            containerUuid: response.containerUuid,
            volumes: response.volumes,
            password: password ?? null,
          });
          setChooseError(null);
          if (source === "image") setImageOpen(false);
          setPasswordPrompt(null);
          return;
        }
        setPasswordPrompt(null);
        setChoosePrompt(null);
        if (source === "image") setImageOpen(false);
        navigateToVolumeLocation(response.volume.location);
      } catch (reason) {
        const envelope = toErrorEnvelope(reason);
        const detail = envelope.detail ?? "";
        if (detail === "locked:filevault") {
          setPasswordPrompt({
            stableId,
            name,
            mode: "filevault",
            error: null,
            busy: false,
          });
          setPasswordValue("");
          return;
        }
        if (detail === "wrong-password") {
          setPasswordPrompt((current) =>
            current && current.stableId === stableId
              ? { ...current, error: envelope.message, busy: false }
              : {
                  stableId,
                  name,
                  mode: "filevault",
                  error: envelope.message,
                  busy: false,
                },
          );
          return;
        }
        if (detail.startsWith("helper:")) {
          if (passwordPrompt && passwordPrompt.stableId === stableId) {
            setPasswordPrompt({ ...passwordPrompt, error: envelope.message, busy: false });
          } else {
            setActionError(envelope.message);
          }
          return;
        }
        setActionError(envelope.message);
      } finally {
        if (rowKey) setOpeningKey(null);
      }
    },
    [navigateToVolumeLocation, passwordPrompt],
  );

  const openFromRow = (volume: ScannedVolume, rowKey: string) => {
    if (!volume.stableId) {
      setActionError(t("phase15.volumes.missingId"));
      return;
    }
    void openVolume(volume.stableId, volume.name, null, rowKey, "hub");
  };

  const openFromImage = (volume: ScannedVolume, rowKey: string) => {
    if (!volume.stableId) {
      setActionError(t("phase15.volumes.missingId"));
      return;
    }
    void openVolume(volume.stableId, volume.name, null, rowKey, "image");
  };

  const unlockFromRow = (volume: ScannedVolume) => {
    if (!volume.stableId) return;
    setActionError(null);
    setActionNotice(null);
    setPasswordPrompt({
      stableId: volume.stableId,
      name: volume.name,
      mode: "unlock",
      error: null,
      busy: false,
    });
    setPasswordValue("");
  };

  const submitPassword = async () => {
    const prompt = passwordPrompt;
    if (!prompt || prompt.busy) return;
    if (!passwordValue) {
      setPasswordPrompt({ ...prompt, error: t("phase15.volumeBrowser.passwordRequired") });
      return;
    }
    const password = passwordValue;
    if (prompt.mode === "unlock") {
      setPasswordPrompt({ ...prompt, busy: true, error: null });
      try {
        await api.unlockVolume(prompt.stableId, password);
        setPasswordPrompt(null);
        setPasswordValue("");
        setActionNotice(t("phase15.volumeBrowser.unlockedNotice", { name: prompt.name }));
      } catch (reason) {
        const envelope = toErrorEnvelope(reason);
        setPasswordPrompt({ ...prompt, busy: false, error: envelope.message });
      }
      return;
    }
    setPasswordPrompt({ ...prompt, busy: true, error: null });
    await openVolume(prompt.stableId, prompt.name, password, null, "hub");
    setPasswordValue("");
  };

  const chooseVolume = async (choice: VolumeChoice) => {
    const container = choosePrompt;
    if (!container) return;
    setChooseError(null);
    try {
      const response = await api.openVolume(choice.stableId, container.password ?? null, null);
      if (response.kind === "choose") {
        setChoosePrompt({
          containerLabel: response.containerLabel,
          containerUuid: response.containerUuid,
          volumes: response.volumes,
          password: container.password ?? null,
        });
        return;
      }
      setChoosePrompt(null);
      navigateToVolumeLocation(response.volume.location);
    } catch (reason) {
      const envelope = toErrorEnvelope(reason);
      const detail = envelope.detail ?? "";
      if (detail === "wrong-password" || detail === "locked:filevault") {
        setChoosePrompt(null);
        setPasswordPrompt({
          stableId: choice.stableId,
          name: choice.name,
          mode: "filevault",
          error: detail === "wrong-password" ? envelope.message : null,
          busy: false,
        });
        setPasswordValue("");
        return;
      }
      setChooseError(envelope.message);
    }
  };

  const ejectVolume = async (volume: ScannedVolume, rowKey: string) => {
    if (!volume.stableId) return;
    setEjectingKey(rowKey);
    setActionError(null);
    setActionNotice(null);
    try {
      await api.safelyEjectVolume(volume.stableId);
      setActionNotice(t("phase15.volumeBrowser.ejectedNotice"));
    } catch (reason) {
      setActionError(toErrorEnvelope(reason).message);
    } finally {
      setEjectingKey(null);
    }
  };

  const rowActions: VolumeRowActions = {
    onOpenLocal: openMount,
    onOpenVolume: openFromRow,
    onUnlock: unlockFromRow,
    onEject: (volume, rowKey) => void ejectVolume(volume, rowKey),
    openingKey,
    ejectingKey,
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
      {actionNotice ? (
        <Banner tone="success" title={actionNotice} data-testid="volume-action-notice" />
      ) : null}
      {actionError ? (
        <Banner tone="danger" title={actionError} data-testid="volume-action-error" />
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
            <DeviceCard key={device.id} device={device} actions={rowActions} />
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
                  actions={{
                    ...rowActions,
                    onOpenVolume: openFromImage,
                    onOpenLocal: (mountPoint) => {
                      setImageOpen(false);
                      openMount(mountPoint);
                    },
                  }}
                />
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={passwordPrompt !== null}
        onOpenChange={(next) => {
          if (!next && passwordPrompt && !passwordPrompt.busy) {
            setPasswordPrompt(null);
            setPasswordValue("");
          }
        }}
      >
        <DialogContent
          title={
            passwordPrompt?.mode === "unlock"
              ? t("phase15.volumeBrowser.unlockTitle", { name: passwordPrompt.name })
              : t("phase15.volumeBrowser.filevaultTitle", { name: passwordPrompt?.name ?? "" })
          }
          description={
            passwordPrompt?.mode === "unlock"
              ? t("phase15.volumeBrowser.unlockDescription")
              : t("phase15.volumeBrowser.filevaultDescription")
          }
          size="sm"
          data-testid="volume-password-dialog"
        >
          <div className="flex flex-col gap-3 px-5 py-4">
            <Input
              label={t("phase15.volumeBrowser.passwordLabel")}
              type="password"
              autoComplete="off"
              data-testid="volume-password-input"
              value={passwordValue}
              onChange={(event) => {
                setPasswordValue(event.target.value);
                if (passwordPrompt?.error) {
                  setPasswordPrompt({ ...passwordPrompt, error: null });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void submitPassword();
                }
              }}
            />
            <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
              {t("phase15.volumeBrowser.passwordPrivacy")}
            </p>
            {passwordPrompt?.error ? (
              <Banner
                tone="danger"
                title={passwordPrompt.error}
                data-testid="volume-password-error"
              />
            ) : null}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
            <Button
              size="sm"
              variant="secondary"
              disabled={passwordPrompt?.busy === true}
              onClick={() => {
                setPasswordPrompt(null);
                setPasswordValue("");
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              data-testid="volume-password-submit"
              disabled={passwordPrompt?.busy === true}
              onClick={() => void submitPassword()}
            >
              {passwordPrompt?.busy ? <Spinner size={12} /> : null}
              {passwordPrompt?.mode === "unlock"
                ? t("phase15.volumes.unlock")
                : t("phase15.volumeBrowser.unlockReadOnly")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={choosePrompt !== null}
        onOpenChange={(next) => {
          if (!next) {
            setChoosePrompt(null);
            setChooseError(null);
          }
        }}
      >
        <DialogContent
          title={t("phase15.volumeBrowser.chooseTitle", {
            name: choosePrompt?.containerLabel ?? "",
          })}
          description={t("phase15.volumeBrowser.chooseDescription")}
          size="md"
          data-testid="volume-choose-dialog"
        >
          <div className="flex flex-col gap-2 px-5 py-4">
            {choosePrompt?.volumes.map((choice) => (
              <button
                key={choice.stableId}
                type="button"
                data-testid={`volume-choose-${choice.stableId}`}
                onClick={() => void chooseVolume(choice)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left hover:bg-[var(--bg-hover)]"
              >
                <span className="min-w-0">
                  <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                    {choice.name}
                  </span>
                  <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                    {choice.uuid ?? t("phase15.volumeBrowser.notReported")}
                  </span>
                </span>
                {choice.encrypted ? (
                  <span className="rounded-full bg-[var(--warning)]/15 px-1.5 py-0.5 text-[length:10px] font-medium text-[var(--warning)]">
                    {t("phase15.volumes.encrypted")}
                  </span>
                ) : null}
              </button>
            ))}
            {chooseError ? (
              <Banner tone="danger" title={chooseError} data-testid="volume-choose-error" />
            ) : null}
          </div>
          <div className="flex justify-end border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
            <Button size="sm" variant="secondary" onClick={() => setChoosePrompt(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
