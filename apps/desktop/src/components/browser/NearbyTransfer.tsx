// Phase 12.01/12.02 Nearby Transfer UI: discoverable toggle + pairing code,
// device discovery/send, incoming accept/decline prompt, transfer job list
// (also reused in Job Center), allowed devices and firewall guidance.

import { useEffect, useMemo, useState } from "react";
import { Banner, Button, Dialog, DialogContent, Input, Spinner, Switch } from "@/components/ui";
import { formatBytes, type MessageKey, t } from "@/i18n";
import { formatPairingCode } from "@/lib/toolbar";
import { useBrowserStore } from "@/stores/browser";
import { useNearbyStore } from "@/stores/nearby";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

const TERMINAL_STATUSES = ["completed", "failed", "cancelled", "declined"];

const NEARBY_STATUS_KEYS: Record<string, MessageKey> = {
  waiting: "nearby.job.status.waiting",
  transferring: "nearby.job.status.transferring",
  paused: "nearby.job.status.paused",
  completed: "nearby.job.status.completed",
  failed: "nearby.job.status.failed",
  cancelled: "nearby.job.status.cancelled",
  declined: "nearby.job.status.declined",
};

function statusLabel(status: string): string {
  const key = NEARBY_STATUS_KEYS[status];
  return key ? t(key) : status;
}

function jobPercent(job: { totalBytes: number; transferredBytes: number }): number {
  if (job.totalBytes <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((job.transferredBytes / job.totalBytes) * 100)));
}

export function NearbyJobsList({ emptyLabel }: { emptyLabel?: string }) {
  const jobs = useNearbyStore((state) => state.jobs);
  const pauseJob = useNearbyStore((state) => state.pauseJob);
  const cancelJob = useNearbyStore((state) => state.cancelJob);

  if (jobs.length === 0) {
    return (
      <p
        data-testid="nearby-jobs-empty"
        className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]"
      >
        {emptyLabel ?? t("nearby.jobsEmpty")}
      </p>
    );
  }
  return (
    <ul data-testid="nearby-jobs" className="flex flex-col gap-2">
      {jobs.map((job) => {
        const percent = jobPercent(job);
        const active = !TERMINAL_STATUSES.includes(job.status);
        const canPause = job.status === "transferring" || job.status === "paused";
        return (
          <li
            key={job.id}
            data-testid={`nearby-job-${job.id}`}
            data-status={job.status}
            className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                {job.direction === "send"
                  ? t("nearby.job.sendTo", { name: job.peerName })
                  : t("nearby.job.receiveFrom", { name: job.peerName })}
              </span>
              <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {statusLabel(job.status)}
              </span>
              <span className="ml-auto text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {formatBytes(job.transferredBytes)} / {formatBytes(job.totalBytes)} ·{" "}
                {job.completedItems}/{job.totalItems}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={t("nearby.job.progress", { name: job.peerName })}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]"
            >
              <span
                className="block h-full rounded-full bg-[var(--accent)]"
                style={{ width: `${percent}%` }}
              />
            </div>
            {job.currentItem ? (
              <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {job.currentItem}
              </p>
            ) : null}
            {job.destination ? (
              <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("nearby.job.destination", { path: job.destination })}
              </p>
            ) : null}
            {job.error ? (
              <p role="alert" className="text-[length:var(--text-xs)] text-[var(--danger)]">
                {job.error}
              </p>
            ) : null}
            {active ? (
              <div className="flex flex-wrap gap-1.5">
                {canPause ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid={`nearby-job-pause-${job.id}`}
                    onClick={() => void pauseJob(job.id, !job.paused)}
                  >
                    {job.paused ? t("nearby.job.resume") : t("nearby.job.pause")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`nearby-job-cancel-${job.id}`}
                  onClick={() => void cancelJob(job.id)}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function NearbyTransferDialog() {
  const open = useNearbyStore((state) => state.panelOpen);
  const closePanel = useNearbyStore((state) => state.closePanel);
  const status = useNearbyStore((state) => state.status);
  const devices = useNearbyStore((state) => state.devices);
  const discovering = useNearbyStore((state) => state.discovering);
  const discoverError = useNearbyStore((state) => state.discoverError);
  const offers = useNearbyStore((state) => state.offers);
  const senderSession = useNearbyStore((state) => state.senderSession);
  const senderError = useNearbyStore((state) => state.senderError);
  const sendPaths = useNearbyStore((state) => state.sendPaths);
  const discover = useNearbyStore((state) => state.discover);
  const refreshStatus = useNearbyStore((state) => state.refreshStatus);
  const setSendPaths = useNearbyStore((state) => state.setSendPaths);
  const startSend = useNearbyStore((state) => state.startSend);
  const confirmCode = useNearbyStore((state) => state.confirmCode);
  const cancelSender = useNearbyStore((state) => state.cancelSender);
  const respondOffer = useNearbyStore((state) => state.respondOffer);
  const forgetAllowedDevice = useNearbyStore((state) => state.forgetAllowedDevice);
  const settings = useSettingsStore((state) => state.settings);
  const mutate = useSettingsStore((state) => state.mutate);
  const activeTab = useBrowserStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const [nameDraft, setNameDraft] = useState("");
  const [codeDraft, setCodeDraft] = useState("");
  const [offerDestinations, setOfferDestinations] = useState<Record<string, string>>({});
  const [offerAlwaysAllow, setOfferAlwaysAllow] = useState<Record<string, boolean>>({});

  const storedName = settings?.nearbyTransfer.deviceName ?? "";
  useEffect(() => {
    setNameDraft(storedName);
  }, [storedName]);

  useEffect(() => {
    if (!open) return;
    // Opening the panel only reads local status. Device discovery is an
    // explicit network action triggered by the "Refresh devices" button, so
    // opening Nearby Transfer never sends LAN broadcasts on its own.
    void refreshStatus();
  }, [open, refreshStatus]);

  const allowedDevices = settings?.nearbyTransfer.allowedDevices ?? status?.allowedDeviceIds ?? [];
  const pairingCode = status?.pairingCode ?? "------";
  const activeSelection = useMemo(() => activeTab?.selection ?? [], [activeTab]);
  const toggleDiscoverable = async (checked: boolean) => {
    const ok = await mutate((current) => ({
      ...current,
      nearbyTransfer: { ...current.nearbyTransfer, discoverable: checked },
    }));
    if (ok) await refreshStatus();
  };
  const saveDeviceName = async () => {
    const trimmed = nameDraft.trim().slice(0, 80);
    const ok = await mutate((current) => ({
      ...current,
      nearbyTransfer: { ...current.nearbyTransfer, deviceName: trimmed },
    }));
    if (ok) {
      await refreshStatus();
      useToastStore.getState().push({
        title: t("nearby.deviceNameSaved"),
        tone: "info",
        durationMs: 2000,
      });
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closePanel();
      }}
    >
      <DialogContent
        title={t("nearby.title")}
        description={t("nearby.description")}
        size="lg"
        className="h-[min(720px,90vh)]"
        data-testid="nearby-dialog"
      >
        <div className="scroll-area flex flex-1 flex-col gap-4 overflow-auto px-5 py-4">
          <Banner tone="info" title={t("nearby.privacyTitle")}>
            <span data-testid="nearby-firewall-help">{t("nearby.firewallHelp")}</span>
          </Banner>

          <section className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
            <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("nearby.visibilityHeading")}
            </h3>
            <Switch
              label={t("nearby.discoverable")}
              description={t("nearby.discoverableHint")}
              checked={settings?.nearbyTransfer.discoverable ?? false}
              onCheckedChange={(checked) => void toggleDiscoverable(checked)}
            />
            <div className="flex flex-wrap items-end gap-2">
              <Input
                label={t("nearby.deviceName")}
                data-testid="nearby-device-name-input"
                value={nameDraft}
                maxLength={80}
                placeholder={status?.deviceName ?? t("nearby.deviceNamePlaceholder")}
                onChange={(event) => setNameDraft(event.target.value)}
                className="min-w-[200px] flex-1"
              />
              <Button
                size="sm"
                variant="secondary"
                data-testid="nearby-device-name-save"
                disabled={nameDraft.trim() === storedName.trim()}
                onClick={() => void saveDeviceName()}
              >
                {t("nearby.saveDeviceName")}
              </Button>
            </div>
            <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("nearby.deviceLabel", { name: status?.deviceName ?? "—" })}
            </p>
            {settings?.nearbyTransfer.discoverable ? (
              <>
                <div
                  data-testid="nearby-pairing-code"
                  className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent-soft)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-primary)]"
                >
                  <span>{t("nearby.pairingCodeLabel")}</span>
                  <strong className="font-[var(--font-mono)] text-[length:var(--text-lg)] tracking-widest text-[var(--accent)]">
                    {formatPairingCode(pairingCode)}
                  </strong>
                  <span className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                    {t("nearby.pairingCodeHint")}
                  </span>
                </div>
                <Banner tone="warning" title={t("nearby.listeningTitle")}>
                  <span data-testid="nearby-listening-status">
                    {t("nearby.listeningNotice", {
                      discovery: status?.discoveryPort ?? 47823,
                      transfer: status?.transferPort ?? 47824,
                    })}
                  </span>
                </Banner>
              </>
            ) : (
              <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {t("nearby.discoverableOffHint")}
              </p>
            )}
          </section>

          {senderSession ? (
            <section
              data-testid="nearby-sender-pairing"
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-3"
            >
              <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {t("nearby.senderHeading", { name: senderSession.receiverName })}
              </h3>
              <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {t("nearby.senderHint", { count: senderSession.itemCount })}
              </p>
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void confirmCode(codeDraft).then((ok) => {
                    if (ok) setCodeDraft("");
                  });
                }}
              >
                <Input
                  label={t("nearby.pairingCodeInput")}
                  data-testid="nearby-pairing-code-input"
                  value={codeDraft}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123 456"
                  maxLength={8}
                  onChange={(event) => setCodeDraft(event.target.value)}
                  className="w-[160px] font-[var(--font-mono)]"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  data-testid="nearby-confirm-code"
                  disabled={codeDraft.replace(/\D/g, "").length !== 6}
                >
                  {t("nearby.confirmCode")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="nearby-cancel-pairing"
                  onClick={() => void cancelSender()}
                >
                  {t("common.cancel")}
                </Button>
              </form>
            </section>
          ) : null}

          {senderError ? (
            <Banner tone="danger" title={t("nearby.pairingFailedTitle")}>
              <span data-testid="nearby-pairing-error">{senderError.message}</span>
            </Banner>
          ) : null}

          {offers.length > 0 ? (
            <section className="flex flex-col gap-2" data-testid="nearby-offers">
              <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {t("nearby.incomingHeading")}
              </h3>
              {offers.map((offer) => {
                const destination = offerDestinations[offer.pairingId] ?? offer.defaultDestination;
                const alwaysAllow = Boolean(offerAlwaysAllow[offer.pairingId]);
                const names = offer.entries
                  .slice(0, 4)
                  .map((entry) => entry.relativePath.split("/").pop() || entry.relativePath)
                  .join(", ");
                return (
                  <div
                    key={offer.pairingId}
                    data-testid={`nearby-offer-${offer.pairingId}`}
                    className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3"
                  >
                    <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                      {t("nearby.offerTitle", { name: offer.senderName })}
                    </p>
                    <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {t("nearby.offerSummary", {
                        count: offer.itemCount,
                        size: formatBytes(offer.totalBytes),
                        platform: offer.senderPlatform,
                      })}
                    </p>
                    <p className="text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      {t("nearby.offerSenderCode", {
                        code: formatPairingCode(offer.senderCode),
                      })}
                    </p>
                    {names ? (
                      <p className="truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                        {names}
                        {offer.entries.length > 4 ? ` … +${offer.entries.length - 4}` : ""}
                      </p>
                    ) : null}
                    <Input
                      label={t("nearby.offerDestination")}
                      data-testid={`nearby-offer-destination-${offer.pairingId}`}
                      value={destination}
                      onChange={(event) =>
                        setOfferDestinations((current) => ({
                          ...current,
                          [offer.pairingId]: event.target.value,
                        }))
                      }
                    />
                    <label className="flex cursor-pointer items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        data-testid={`nearby-offer-always-${offer.pairingId}`}
                        checked={alwaysAllow}
                        onChange={(event) =>
                          setOfferAlwaysAllow((current) => ({
                            ...current,
                            [offer.pairingId]: event.target.checked,
                          }))
                        }
                      />
                      {t("nearby.alwaysAllow")}
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid={`nearby-offer-accept-${offer.pairingId}`}
                        onClick={() => void respondOffer(offer, true, destination, alwaysAllow)}
                      >
                        {t("nearby.accept")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid={`nearby-offer-decline-${offer.pairingId}`}
                        onClick={() => void respondOffer(offer, false)}
                      >
                        {t("nearby.decline")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </section>
          ) : null}

          <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {t("nearby.sendHeading")}
              </h3>
              <Button
                size="sm"
                variant="secondary"
                data-testid="nearby-use-selection"
                disabled={activeSelection.length === 0}
                onClick={() => setSendPaths(activeSelection)}
              >
                {t("nearby.useCurrentSelection")}
              </Button>
            </div>
            <div
              data-testid="nearby-send-paths"
              className="rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {sendPaths.length === 0 ? (
                <span>{t("nearby.noItemsSelected")}</span>
              ) : (
                <>
                  <span className="font-medium text-[var(--text-primary)]">
                    {t("nearby.itemsSelected", { count: sendPaths.length })}
                  </span>
                  <span className="ml-2 break-all">
                    {sendPaths
                      .slice(0, 3)
                      .map((path) => path.split(/[\\/]/).pop() || path)
                      .join(", ")}
                    {sendPaths.length > 3 ? ` … +${sendPaths.length - 3}` : ""}
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                data-testid="nearby-discover"
                disabled={discovering}
                onClick={() => void discover()}
              >
                {discovering ? <Spinner size={12} /> : null}
                {t("nearby.refreshDevices")}
              </Button>
            </div>
            {discoverError ? (
              <p
                role="alert"
                data-testid="nearby-discover-error"
                className="text-[length:var(--text-xs)] text-[var(--danger)]"
              >
                {discoverError.message}
              </p>
            ) : null}
            {devices.length === 0 ? (
              <p className="text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                {discovering ? t("nearby.discovering") : t("nearby.noDevices")}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {devices.map((device) => {
                  const incompatible = device.protocolVersion !== 1;
                  const self = device.deviceId === status?.deviceId;
                  return (
                    <li
                      key={device.deviceId}
                      data-testid={`nearby-device-${device.deviceId}`}
                      className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                          {device.name}
                        </span>
                        <span className="block truncate-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                          {device.platform} · {device.address}:{device.port}
                          {incompatible ? ` · ${t("nearby.incompatibleVersion")}` : ""}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="primary"
                        data-testid={`nearby-send-${device.deviceId}`}
                        disabled={
                          self ||
                          incompatible ||
                          sendPaths.length === 0 ||
                          Boolean(senderSession) ||
                          discovering
                        }
                        title={
                          self
                            ? t("nearby.selfSendReason")
                            : incompatible
                              ? t("nearby.incompatibleVersion")
                              : sendPaths.length === 0
                                ? t("nearby.noItemsSelected")
                                : undefined
                        }
                        onClick={() => void startSend(device, sendPaths)}
                      >
                        {t("nearby.send")}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
            <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("nearby.jobsHeading")}
            </h3>
            <NearbyJobsList />
          </section>

          {allowedDevices.length > 0 ? (
            <section className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
              <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
                {t("nearby.allowedHeading")}
              </h3>
              <ul className="flex flex-col gap-1.5">
                {allowedDevices.map((deviceId) => (
                  <li
                    key={deviceId}
                    className="flex items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[length:var(--text-xs)]"
                  >
                    <span className="min-w-0 flex-1 truncate-1 font-[var(--font-mono)] text-[var(--text-secondary)]">
                      {deviceId}
                    </span>
                    <Button
                      size="sm"
                      variant="subtle"
                      data-testid={`nearby-forget-${deviceId}`}
                      onClick={() => void forgetAllowedDevice(deviceId)}
                    >
                      {t("nearby.forget")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
          <span className="flex-1 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            {t("nearby.settingsHint")}
          </span>
          <Button variant="primary" size="sm" onClick={closePanel}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
