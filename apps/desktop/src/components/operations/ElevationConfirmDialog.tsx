// Operation-specific administrator confirmation (Arke-inspired).
// Explains exactly what will run elevated, that Kestrel itself keeps running
// as the signed-in user, and that declining changes nothing. The system's own
// UAC / authorization prompt still follows; Kestrel never stores credentials.

import { useState } from "react";
import { AlertTriangleIcon, CheckIcon, ShieldCheckIcon } from "@/components/icons";
import { Button, Dialog, DialogContent, DialogFooter, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { jobTitle, useOperationsStore } from "@/stores/operations";

export function ElevationConfirmDialog() {
  const pending = useOperationsStore((state) => state.pendingElevation);
  const jobs = useOperationsStore((state) => state.jobs);
  const cancel = useOperationsStore((state) => state.cancelRetryElevated);
  const confirm = useOperationsStore((state) => state.confirmRetryElevated);
  const [busy, setBusy] = useState(false);

  if (!pending) return null;
  const job = jobs.find((item) => item.id === pending.jobId);
  if (!job) return null;

  const prompt =
    pending.errorId && job.pendingError?.id === pending.errorId ? job.pendingError : undefined;
  const errors = job.summary?.errors ?? [];
  const errorRecord =
    prompt?.error ?? errors.find((item) => item.code === "ACCESS_DENIED") ?? errors[0] ?? undefined;

  const itemPath =
    prompt?.path ??
    errorRecord?.path ??
    job.items.find((item) => item.status === "failed")?.source ??
    job.sources[0] ??
    job.destination ??
    "";
  const location = prompt?.destination ?? errorRecord?.destination ?? job.destination ?? "";
  const showLocation = Boolean(location) && location !== itemPath;
  const itemLabel = itemPath
    ? itemPath
    : t("operations.elevation.multipleItems", { count: Math.max(1, job.sources.length) });
  const reason = errorRecord?.message ?? t("operations.elevation.reasonFailed");
  const code = errorRecord?.code;

  const onConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await confirm();
    } finally {
      setBusy(false);
    }
  };

  const guarantees = [
    t("operations.elevation.scope"),
    t("operations.elevation.decline"),
    t("operations.elevation.credentials"),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
    >
      <DialogContent
        title={t("operations.elevation.title")}
        description={t("operations.elevation.description")}
        size="md"
        showClose={false}
        tone="warning"
        icon={<ShieldCheckIcon size={18} />}
        data-testid="elevate-confirm"
      >
        <div className="scroll-area min-h-0 flex-1 px-5 py-4">
          <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-[length:var(--text-sm)]">
            <dt className="text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
              {t("operations.elevation.operationLabel")}
            </dt>
            <dd className="min-w-0 break-words font-medium text-[var(--text-primary)]">
              {jobTitle(job)}
            </dd>

            <dt className="text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
              {t("operations.elevation.itemLabel")}
            </dt>
            <dd
              data-testid="elevate-item"
              className="truncate-1 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]"
              title={itemLabel}
            >
              {itemLabel}
            </dd>

            {showLocation ? (
              <>
                <dt className="text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
                  {t("operations.elevation.locationLabel")}
                </dt>
                <dd
                  data-testid="elevate-location"
                  className="truncate-1 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                  title={location}
                >
                  {location}
                </dd>
              </>
            ) : null}

            <dt className="text-[length:var(--text-xs)] font-medium text-[var(--text-tertiary)]">
              {t("operations.elevation.reasonLabel")}
            </dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger-soft-text)]">
                <AlertTriangleIcon size={11} />
              </span>
              <span className="min-w-0 break-words text-[length:var(--text-sm)] text-[var(--text-primary)]">
                {reason}
              </span>
              {code ? (
                <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-[var(--font-mono)] text-[length:10px] font-semibold text-[var(--text-secondary)]">
                  {code}
                </span>
              ) : null}
            </dd>
          </dl>

          <section
            aria-label={t("operations.elevation.whyTitle")}
            className="mt-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3"
          >
            <h3 className="text-[length:var(--text-xs)] font-semibold text-[var(--text-secondary)]">
              {t("operations.elevation.whyTitle")}
            </h3>
            <ul className="mt-2 flex flex-col gap-2">
              {guarantees.map((line) => (
                <li
                  key={line}
                  className="flex items-start gap-2 text-[length:var(--text-xs)] leading-5 text-[var(--text-secondary)]"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--success-soft)] text-[var(--success)]"
                  >
                    <CheckIcon size={10} strokeWidth={2.2} />
                  </span>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </section>

          <p className="mt-3 flex items-start gap-2 text-[length:var(--text-xs)] leading-5 text-[var(--text-tertiary)]">
            <ShieldCheckIcon size={14} className="mt-0.5 shrink-0 text-[var(--warning)]" />
            <span>{t("operations.elevation.systemPrompt")}</span>
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            data-testid="elevate-cancel-button"
            onClick={cancel}
          >
            {t("operations.elevation.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            data-testid="elevate-confirm-button"
            onClick={() => void onConfirm()}
          >
            {busy ? <Spinner size={12} /> : <ShieldCheckIcon size={14} />}
            {busy ? t("operations.elevation.confirming") : t("operations.elevation.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
