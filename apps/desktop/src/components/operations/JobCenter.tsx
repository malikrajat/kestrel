// Phase 5 Job Center: compact status-bar job popover and expanded job center.

import { useEffect, useMemo, useRef, useState } from "react";
import { NearbyJobsList } from "@/components/browser/NearbyTransfer";
import {
  AlertTriangleIcon,
  CheckIcon,
  ClockIcon,
  FolderIcon,
  StopIcon,
  TrashIcon,
} from "@/components/icons";
import { Button, Dialog, DialogContent, EmptyState, Spinner } from "@/components/ui";
import { formatBytes, formatDate, t } from "@/i18n";
import type { OperationJob } from "@/lib/ipc/types";
import {
  formatJobPercent,
  historyDescriptorLabel,
  jobTitle,
  useOperationsStore,
} from "@/stores/operations";

function PauseIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <rect x="3.5" y="2.5" width="3" height="11" rx="0.8" />
      <rect x="9.5" y="2.5" width="3" height="11" rx="0.8" />
    </svg>
  );
}

function isActive(job: OperationJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "running" ||
    job.status === "paused" ||
    job.status === "waitingConflict" ||
    job.status === "waitingError"
  );
}

function statusLabel(job: OperationJob): string {
  return t(`operations.status.${job.status}`);
}

function originPrefix(job: OperationJob): string {
  if (job.origin === "undo") return `${t("operations.origin.undo")} · `;
  if (job.origin === "redo") return `${t("operations.origin.redo")} · `;
  return "";
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function canElevateErrors(job: OperationJob): boolean {
  if (!["copy", "move", "delete"].includes(job.kind)) return false;
  return (job.summary?.errors ?? []).some((error) => error.code === "ACCESS_DENIED");
}

function JobProgressBar({ job }: { job: OperationJob }) {
  const percent = formatJobPercent(job);
  return (
    <div
      role="progressbar"
      aria-label={t("operations.jobCenter.progressLabel")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      data-testid="job-progress"
      className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
    >
      <div
        className={`h-full rounded-full transition-[width] duration-150 ${
          job.status === "waitingError" || job.status === "failed"
            ? "bg-[var(--danger)]"
            : job.status === "paused"
              ? "bg-[var(--warning)]"
              : job.status === "completedWithErrors"
                ? "bg-[var(--warning)]"
                : "bg-[var(--accent)]"
        }`}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

function JobActions({ job, compact = false }: { job: OperationJob; compact?: boolean }) {
  const pauseJob = useOperationsStore((state) => state.pauseJob);
  const resumeJob = useOperationsStore((state) => state.resumeJob);
  const requestCancelJob = useOperationsStore((state) => state.requestCancelJob);
  const retryFailed = useOperationsStore((state) => state.retryFailed);
  const requestRetryElevated = useOperationsStore((state) => state.requestRetryElevated);
  const removeJob = useOperationsStore((state) => state.removeJob);
  const size = compact ? "sm" : "sm";
  const active = isActive(job);
  const canPause = job.status === "running";
  const canResume = job.status === "paused";
  const canCancel = active && job.status !== "queued";
  const terminal = !active;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {canPause ? (
        <Button
          variant="secondary"
          size={size}
          data-testid="job-pause"
          onClick={() => void pauseJob(job.id)}
        >
          <PauseIcon size={10} />
          {t("operations.jobCenter.pause")}
        </Button>
      ) : null}
      {canResume ? (
        <Button
          variant="secondary"
          size={size}
          data-testid="job-resume"
          onClick={() => void resumeJob(job.id)}
        >
          {t("operations.jobCenter.resume")}
        </Button>
      ) : null}
      {canCancel ? (
        <Button
          variant="secondary"
          size={size}
          data-testid="job-cancel"
          onClick={() => void requestCancelJob(job.id)}
        >
          <StopIcon size={11} />
          {t("operations.jobCenter.cancel")}
        </Button>
      ) : null}
      {terminal && job.canRetryFailed ? (
        <Button
          variant="secondary"
          size={size}
          data-testid="job-retry-failed"
          onClick={() => void retryFailed(job.id)}
        >
          {t("operations.jobCenter.retryFailed")}
        </Button>
      ) : null}
      {terminal && canElevateErrors(job) ? (
        <Button
          variant="secondary"
          size={size}
          data-testid="job-retry-elevated"
          onClick={() => requestRetryElevated(job.id)}
        >
          {t("operations.jobCenter.retryElevated")}
        </Button>
      ) : null}
      {terminal && !compact ? (
        <Button
          variant="subtle"
          size={size}
          data-testid="job-remove"
          onClick={() => void removeJob(job.id)}
        >
          {t("operations.jobCenter.dismiss")}
        </Button>
      ) : null}
    </div>
  );
}

function StatusIcon({ job }: { job: OperationJob }) {
  if (job.status === "running" || job.status === "queued") return <Spinner size={12} />;
  if (job.status === "completed") return <CheckIcon size={12} />;
  if (job.status === "failed" || job.status === "waitingError")
    return <AlertTriangleIcon size={12} />;
  if (job.status === "paused") return <PauseIcon size={11} />;
  return <ClockIcon size={12} />;
}

function JobRow({ job }: { job: OperationJob }) {
  const [expanded, setExpanded] = useState(false);
  const percent = formatJobPercent(job);
  const errors = job.summary?.errors ?? [];
  const showStats = isActive(job);
  return (
    <div
      data-testid="job-row"
      data-job-id={job.id}
      data-status={job.status}
      className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
    >
      <div className="flex items-start gap-2.5">
        <span
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
            job.status === "completed"
              ? "bg-[var(--success-soft)] text-[var(--success)]"
              : job.status === "failed" || job.status === "waitingError"
                ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                : "bg-[var(--accent-soft)] text-[var(--accent)]"
          }`}
        >
          <StatusIcon job={job} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="truncate-1 text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
              {originPrefix(job)}
              {jobTitle(job)}
            </p>
            <span
              data-testid="job-status-label"
              className="shrink-0 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
            >
              {statusLabel(job)}
              {isActive(job) ? ` · ${percent}%` : ""}
            </span>
          </div>
          <div className="mt-1.5">
            <JobProgressBar job={job} />
          </div>
          {job.currentPath ? (
            <p
              data-testid="job-current-path"
              className="mt-1 truncate-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
              title={job.currentPath}
            >
              {job.currentPath}
            </p>
          ) : null}
          <p className="mt-1 flex flex-wrap gap-x-2 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
            <span>
              {t("operations.jobCenter.itemsSummary", {
                done: job.completedItems + job.skippedItems + job.failedItems,
                total: job.totalItems,
              })}
            </span>
            {job.bytesTotal > 0 ? (
              <span>
                {formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}
              </span>
            ) : null}
            {showStats && job.bytesPerSec > 0 ? (
              <span>
                {t("operations.jobCenter.speed", { speed: formatBytes(job.bytesPerSec) })}
              </span>
            ) : null}
            {showStats && job.etaMs !== undefined && job.etaMs > 0 ? (
              <span>{t("operations.jobCenter.eta", { time: formatDuration(job.etaMs) })}</span>
            ) : null}
            {job.finishedAt ? <span>{formatDate(job.finishedAt)}</span> : null}
          </p>
          {(job.warnings ?? []).map((warning) => (
            <p
              key={warning}
              className="mt-1 rounded-[var(--radius-sm)] bg-[var(--warning-soft)] px-2 py-1 text-[length:var(--text-xs)] text-[var(--warning)]"
            >
              {warning}
            </p>
          ))}
          {errors.length > 0 ? (
            <div className="mt-1.5 rounded-[var(--radius-sm)] bg-[var(--danger-soft)] px-2 py-1 text-[length:var(--text-xs)] text-[var(--danger)]">
              <p className="font-medium">
                {t("operations.jobCenter.errorCount", { count: errors.length })}
              </p>
              {expanded
                ? errors.slice(0, 30).map((error) => (
                    <p
                      key={`${error.path}-${error.code}-${error.message}`}
                      className="mt-0.5 break-all"
                    >
                      {error.code}: {error.message} — {error.path}
                    </p>
                  ))
                : null}
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="job-items-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="cursor-pointer rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {expanded
                ? t("operations.jobCenter.hideItems")
                : t("operations.jobCenter.showItems", { count: job.items.length })}
            </button>
            <JobActions job={job} />
          </div>
          {expanded ? (
            <ul
              data-testid="job-items"
              className="mt-2 flex max-h-40 flex-col gap-1 overflow-auto rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-content)] p-1.5"
            >
              {job.items.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-secondary)]"
                >
                  {item.kind === "folder" ? (
                    <FolderIcon size={12} className="shrink-0" />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-tertiary)]" />
                  )}
                  <span className="min-w-0 flex-1 truncate-1" title={item.source}>
                    {item.name}
                  </span>
                  <span className="shrink-0 text-[var(--text-tertiary)]">
                    {t(`operations.itemStatus.${item.status}`)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Expanded Job Center dialog listing queued/active/finished jobs. */
export function JobCenterDialog() {
  const open = useOperationsStore((state) => state.jobCenterOpen);
  const close = useOperationsStore((state) => state.closeJobCenter);
  const jobs = useOperationsStore((state) => state.jobs);
  const history = useOperationsStore((state) => state.history);
  const undo = useOperationsStore((state) => state.undo);
  const redo = useOperationsStore((state) => state.redo);
  const ordered = useMemo(
    () =>
      [...jobs].sort((a, b) => {
        const activeDiff = Number(isActive(b)) - Number(isActive(a));
        if (activeDiff !== 0) return activeDiff;
        return b.createdAt - a.createdAt;
      }),
    [jobs],
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        size="lg"
        title={t("operations.jobCenter.title")}
        description={t("operations.jobCenter.description")}
        className="h-[min(640px,88vh)]"
        tone="info"
        icon={<ClockIcon size={18} />}
        data-testid="job-center"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-5 py-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!history.undo}
            data-testid="job-undo"
            onClick={() => void undo()}
          >
            <TrashIcon size={12} />
            {history.undo
              ? t("operations.undoNamed", { action: historyDescriptorLabel(history.undo) })
              : t("operations.undo")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!history.redo}
            data-testid="job-redo"
            onClick={() => void redo()}
          >
            {history.redo
              ? t("operations.redoNamed", { action: historyDescriptorLabel(history.redo) })
              : t("operations.redo")}
          </Button>
        </div>
        <div className="scroll-area min-h-0 flex-1 p-4">
          {ordered.length === 0 ? (
            <EmptyState
              icon={<FolderIcon size={18} />}
              title={t("operations.jobCenter.emptyTitle")}
              description={t("operations.jobCenter.emptyDescription")}
            />
          ) : (
            <div data-testid="job-list" className="flex flex-col gap-2.5">
              {ordered.map((job) => (
                <JobRow key={job.id} job={job} />
              ))}
            </div>
          )}
          <section
            data-testid="job-center-nearby"
            className="mt-4 flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4"
          >
            <h3 className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("nearby.title")}
            </h3>
            <NearbyJobsList emptyLabel={t("nearby.jobsEmpty")} />
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Compact progress button and popover rendered in the status bar. */
export function JobStatusButton() {
  const jobs = useOperationsStore((state) => state.jobs);
  const open = useOperationsStore((state) => state.statusPopoverOpen);
  const toggle = useOperationsStore((state) => state.toggleStatusPopover);
  const close = useOperationsStore((state) => state.closeStatusPopover);
  const openJobCenter = useOperationsStore((state) => state.openJobCenter);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const active = jobs.filter(isActive);
  const primary = active[0];
  const percent = primary ? formatJobPercent(primary) : 0;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);

  if (jobs.length === 0) return null;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="job-status-button"
        aria-expanded={open}
        aria-controls={open ? "job-status-popover" : undefined}
        onClick={toggle}
        className="flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[length:var(--text-xs)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        {active.length > 0 ? (
          <Spinner size={11} />
        ) : (
          <CheckIcon size={11} className="text-[var(--success)]" />
        )}
        <span>
          {active.length > 0
            ? t("operations.jobsActive", { count: active.length })
            : t("operations.jobsIdle", { count: jobs.length })}
        </span>
        {active.length === 1 ? (
          <span className="text-[var(--text-tertiary)]">{percent}%</span>
        ) : null}
      </button>
      {open ? (
        <section
          id="job-status-popover"
          aria-label={t("operations.jobCenter.title")}
          data-testid="job-status-popover"
          className="surface-popover absolute bottom-[calc(100%+8px)] right-0 z-[var(--z-dropdown)] w-[360px] max-w-[calc(100vw-24px)] p-3"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]">
              {t("operations.jobCenter.title")}
            </span>
            <Button variant="subtle" size="sm" onClick={openJobCenter}>
              {t("operations.jobCenter.open")}
            </Button>
          </div>
          <div className="flex max-h-[280px] flex-col gap-2 overflow-auto">
            {[...jobs]
              .sort(
                (a, b) => Number(isActive(b)) - Number(isActive(a)) || b.createdAt - a.createdAt,
              )
              .slice(0, 5)
              .map((job) => (
                <div
                  key={job.id}
                  data-testid="job-popover-row"
                  className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate-1 text-[length:var(--text-xs)] font-medium text-[var(--text-primary)]">
                      {originPrefix(job)}
                      {jobTitle(job)}
                    </span>
                    <span className="shrink-0 text-[length:var(--text-xs)] text-[var(--text-tertiary)]">
                      {statusLabel(job)}
                      {isActive(job) ? ` · ${formatJobPercent(job)}%` : ""}
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <JobProgressBar job={job} />
                  </div>
                  {isActive(job) ? (
                    <div className="mt-2">
                      <JobActions job={job} compact />
                    </div>
                  ) : null}
                </div>
              ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
