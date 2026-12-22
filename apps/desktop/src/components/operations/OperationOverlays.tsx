// Phase 5 modal prompts: conflict resolution, error recovery, cancel
// confirmation and crash-recovery summary.

import { useState } from "react";
import {
  AlertTriangleIcon,
  CopyIcon,
  RestoreIcon,
  ShieldCheckIcon,
  TrashIcon,
} from "@/components/icons";
import { Button, Checkbox, Dialog, DialogContent, DialogFooter } from "@/components/ui";
import { formatBytes, formatDate, t } from "@/i18n";
import type { ConflictAction, ErrorAction, OperationJob } from "@/lib/ipc/types";
import { jobTitle, useOperationsStore } from "@/stores/operations";

function PathCompareRow({
  label,
  source,
  destination,
}: {
  label: string;
  source: string;
  destination: string;
}) {
  return (
    <div className="grid grid-cols-[96px_1fr_1fr] items-center gap-3 border-b border-[var(--border-subtle)] px-3.5 py-2 last:border-b-0">
      <span className="text-[length:var(--text-xs)] font-medium uppercase tracking-wide text-[var(--text-tertiary)]">
        {label}
      </span>
      <span
        className="truncate-1 text-[length:var(--text-sm)] text-[var(--text-primary)]"
        title={source}
      >
        {source}
      </span>
      <span
        className="truncate-1 text-[length:var(--text-sm)] text-[var(--text-primary)]"
        title={destination}
      >
        {destination}
      </span>
    </div>
  );
}

function ConflictDialog({ job }: { job: OperationJob }) {
  const conflict = job.pendingConflict;
  const resolveConflict = useOperationsStore((state) => state.resolveConflict);
  const cancelNow = useOperationsStore((state) => state.confirmCancelJobById);
  const [applyToAll, setApplyToAll] = useState(false);
  if (!conflict) return null;
  const choose = (action: ConflictAction) => {
    setApplyToAll(false);
    void resolveConflict(job.id, {
      conflictId: conflict.id,
      action,
      applyToAll,
    });
  };
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        title={t("operations.conflict.title")}
        description={t("operations.conflict.description")}
        size="md"
        showClose={false}
        tone="warning"
        icon={<CopyIcon size={18} />}
        data-testid="conflict-dialog"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <div className="scroll-area min-h-0 flex-1 px-5 py-4">
          <div className="mb-1.5 grid grid-cols-[96px_1fr_1fr] gap-3 px-3.5 text-[length:var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
            <span />
            <span>{t("operations.conflict.existing")}</span>
            <span>{t("operations.conflict.incoming")}</span>
          </div>
          <div className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <PathCompareRow
              label={t("operations.conflict.name")}
              source={conflict.destinationPath.split(/[\\/]/).pop() ?? conflict.destinationPath}
              destination={conflict.sourcePath.split(/[\\/]/).pop() ?? conflict.sourcePath}
            />
            <PathCompareRow
              label={t("operations.conflict.location")}
              source={conflict.destinationPath}
              destination={conflict.sourcePath}
            />
            <PathCompareRow
              label={t("operations.conflict.kind")}
              source={t(
                conflict.destinationKind === "folder"
                  ? "operations.conflict.kindFolder"
                  : "operations.conflict.kindFile",
              )}
              destination={t(
                conflict.sourceKind === "folder"
                  ? "operations.conflict.kindFolder"
                  : "operations.conflict.kindFile",
              )}
            />
            <PathCompareRow
              label={t("operations.conflict.size")}
              source={formatBytes(conflict.destinationSize)}
              destination={formatBytes(conflict.sourceSize)}
            />
            <PathCompareRow
              label={t("operations.conflict.modified")}
              source={
                conflict.destinationModifiedMs
                  ? formatDate(conflict.destinationModifiedMs)
                  : t("operations.conflict.unknown")
              }
              destination={
                conflict.sourceModifiedMs
                  ? formatDate(conflict.sourceModifiedMs)
                  : t("operations.conflict.unknown")
              }
            />
          </div>
          <div className="mt-3 px-1">
            <Checkbox
              label={t("operations.conflict.applyToAll")}
              checked={applyToAll}
              onCheckedChange={(checked) => setApplyToAll(checked === true)}
              data-testid="conflict-apply-all"
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            className="mr-auto"
            onClick={() => void cancelNow(job.id)}
            data-testid="conflict-cancel-operation"
          >
            {t("operations.conflict.cancelOperation")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => choose("skip")}
            data-testid="conflict-skip"
          >
            {t("operations.conflict.skip")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => choose("keepBoth")}
            data-testid="conflict-keep-both"
          >
            {t("operations.conflict.keepBoth")}
          </Button>
          {conflict.canMerge ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => choose("merge")}
              data-testid="conflict-merge"
            >
              {t("operations.conflict.merge")}
            </Button>
          ) : null}
          <Button
            variant="danger"
            size="sm"
            onClick={() => choose("replace")}
            data-testid="conflict-replace"
          >
            {t("operations.conflict.replace")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ErrorDialog({ job }: { job: OperationJob }) {
  const prompt = job.pendingError;
  const resolveError = useOperationsStore((state) => state.resolveError);
  const [elevateConfirm, setElevateConfirm] = useState(false);
  if (!prompt) return null;
  const choose = (action: ErrorAction) => {
    setElevateConfirm(false);
    void resolveError(job.id, { errorId: prompt.id, action });
  };
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        title={t("operations.error.title")}
        description={t("operations.error.description")}
        size="md"
        showClose={false}
        tone="danger"
        icon={<AlertTriangleIcon size={18} />}
        data-testid="error-dialog"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <div className="scroll-area min-h-0 flex-1 px-5 py-4">
          <div className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <p className="break-words text-[length:var(--text-base)] font-semibold leading-5 text-[var(--text-primary)]">
              {prompt.error.message}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full bg-[var(--danger-soft)] px-2.5 py-0.5 text-[length:var(--text-xs)] font-semibold text-[var(--danger-soft-text)]">
                {t("operations.error.code", { code: prompt.error.code })}
              </span>
              {prompt.error.retryable ? (
                <span className="inline-flex items-center rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">
                  {t("operations.error.retryable")}
                </span>
              ) : null}
            </div>
            <p className="mt-3 break-all font-[var(--font-mono)] text-[length:var(--text-xs)] leading-5 text-[var(--text-secondary)]">
              {prompt.path}
            </p>
            {prompt.error.detail ? (
              <pre className="text-selectable mt-3 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-[var(--font-mono)] text-[length:var(--text-xs)] text-[var(--text-secondary)]">
                {prompt.error.detail}
              </pre>
            ) : null}
          </div>
          {elevateConfirm ? (
            <div
              className="animate-pop-in mt-3 rounded-[var(--radius-lg)] border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3.5 shadow-[var(--shadow-sm)]"
              data-testid="elevate-confirm"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--warning)]/15 text-[var(--warning)]"
                >
                  <ShieldCheckIcon size={17} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[length:var(--text-md)] font-semibold leading-5 text-[var(--text-primary)]">
                    {t("operations.error.elevateConfirmTitle")}
                  </p>
                  <p className="mt-1 text-[length:var(--text-sm)] leading-5 text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                    {t("operations.error.elevateConfirmBody", { path: prompt.path })}
                  </p>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <Button variant="secondary" size="sm" onClick={() => setElevateConfirm(false)}>
                      {t("operations.error.back")}
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      data-testid="elevate-confirm-button"
                      onClick={() => choose("retryElevated")}
                    >
                      <ShieldCheckIcon size={14} />
                      {t("operations.error.continueElevated")}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            className="mr-auto"
            onClick={() => choose("cancel")}
            data-testid="error-cancel"
          >
            {t("operations.error.cancel")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => choose("skipAll")}
            data-testid="error-skip-all"
          >
            {t("operations.error.skipAll")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => choose("skip")}
            data-testid="error-skip"
          >
            {t("operations.error.skip")}
          </Button>
          {prompt.canElevate ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setElevateConfirm(true)}
              data-testid="error-retry-elevated"
            >
              <ShieldCheckIcon size={14} />
              {t("operations.error.retryElevated")}
            </Button>
          ) : null}
          <Button
            variant="primary"
            size="sm"
            onClick={() => choose("retry")}
            data-testid="error-retry"
          >
            {t("operations.error.retry")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelConfirmDialog() {
  const pendingId = useOperationsStore((state) => state.pendingCancelJobId);
  const jobs = useOperationsStore((state) => state.jobs);
  const confirm = useOperationsStore((state) => state.confirmCancelJob);
  const dismiss = useOperationsStore((state) => state.dismissCancelDialog);
  const job = pendingId ? jobs.find((item) => item.id === pendingId) : null;
  if (!pendingId || !job) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent
        size="sm"
        title={t("operations.cancelConfirm.title")}
        description={t("operations.cancelConfirm.body", { action: jobTitle(job) })}
        tone="warning"
        icon={<AlertTriangleIcon size={18} />}
        data-testid="cancel-operation-dialog"
      >
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={dismiss}>
            {t("operations.cancelConfirm.keepGoing")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => void confirm()}
            data-testid="cancel-operation-confirm"
          >
            {t("operations.cancelConfirm.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PermanentDeleteDialog() {
  const pending = useOperationsStore((state) => state.pendingPermanentDelete);
  const confirm = useOperationsStore((state) => state.confirmPermanentDelete);
  const cancel = useOperationsStore((state) => state.cancelPermanentDelete);
  if (!pending) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        size="sm"
        title={t("operations.permanentDelete.title")}
        description={t("operations.permanentDelete.body", { count: pending.sources.length })}
        tone="danger"
        icon={<TrashIcon size={18} />}
        data-testid="permanent-delete-dialog"
      >
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            data-testid="permanent-delete-confirm"
            onClick={() => void confirm()}
          >
            {t("operations.permanentDelete.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RecoveryDialog() {
  const recovery = useOperationsStore((state) => state.recovery);
  const dismiss = useOperationsStore((state) => state.dismissRecovery);
  const openJobCenter = useOperationsStore((state) => state.openJobCenter);
  if (!recovery) return null;
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        size="md"
        title={t("operations.recovery.title")}
        description={t("operations.recovery.description")}
        showClose={false}
        tone="warning"
        icon={<RestoreIcon size={18} />}
        data-testid="recovery-dialog"
      >
        <div className="scroll-area min-h-0 flex-1 px-5 py-4">
          <p className="text-[length:var(--text-sm)] text-[var(--text-primary)]">
            {recovery.message ||
              t("operations.recovery.summary", { count: recovery.incompleteJobs.length })}
          </p>
          <ul className="mt-3 flex flex-col gap-1.5">
            {recovery.incompleteJobs.slice(0, 8).map((job) => (
              <li
                key={job.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-sm)]"
              >
                <span className="truncate-1 text-[var(--text-primary)]">{jobTitle(job)}</span>
                <span className="shrink-0 rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[length:var(--text-xs)] font-medium text-[var(--warning)]">
                  {t("operations.recovery.incomplete")}
                </span>
              </li>
            ))}
          </ul>
          {recovery.cleanedTempFiles.length > 0 ? (
            <p className="mt-3 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
              {t("operations.recovery.cleaned", { count: recovery.cleanedTempFiles.length })}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              openJobCenter();
            }}
          >
            {t("operations.jobCenter.open")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void dismiss()}
            data-testid="recovery-dismiss"
          >
            {t("operations.recovery.dismiss")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Renders global operation dialogs (conflict, error, cancel, recovery). */
export function OperationOverlays() {
  const jobs = useOperationsStore((state) => state.jobs);
  const conflictJob = jobs.find((job) => job.status === "waitingConflict" && job.pendingConflict);
  const errorJob = jobs.find((job) => job.status === "waitingError" && job.pendingError);
  return (
    <>
      <RecoveryDialog />
      {conflictJob ? (
        <ConflictDialog key={conflictJob.pendingConflict?.id} job={conflictJob} />
      ) : null}
      {!conflictJob && errorJob ? (
        <ErrorDialog key={errorJob.pendingError?.id} job={errorJob} />
      ) : null}
      <PermanentDeleteDialog />
      <CancelConfirmDialog />
    </>
  );
}
