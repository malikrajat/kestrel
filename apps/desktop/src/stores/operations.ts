// Phase 5 operation store: subscribes to engine job events, drives job center,
// conflict/error prompts, completion toasts, Trash refresh and undo/redo.

import { create } from "zustand";
import { announceGlobal } from "@/components/a11y/LiveRegion";
import { t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import { subscribeIpcEvent } from "@/lib/ipc/events";
import type {
  ConflictResolution,
  ErrorEnvelope,
  ErrorResolution,
  HistoryDescriptor,
  HistoryState,
  JobStatus,
  OperationJob,
  OperationRecoveryInfo,
  OperationRequest,
} from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";

let operationCompletedHandler: ((job: OperationJob) => void) | null = null;

export function setOperationCompletedHandler(handler: ((job: OperationJob) => void) | null): void {
  operationCompletedHandler = handler;
}

const TERMINAL_STATUSES: JobStatus[] = ["completed", "completedWithErrors", "cancelled", "failed"];

function isTerminal(status: JobStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

function kindLabel(kind: OperationJob["kind"]): string {
  return t(`operations.kind.${kind}`);
}

export function jobTitle(job: OperationJob): string {
  const count = Math.max(1, job.sources.length || job.totalItems);
  return t(`operations.jobTitle.${job.kind}`, { count });
}

export function historyDescriptorLabel(descriptor: HistoryDescriptor | null | undefined): string {
  if (!descriptor) return "";
  const count = Math.max(1, descriptor.itemCount);
  return t(`operations.jobTitle.${descriptor.kind}`, { count });
}

function formatJobPercent(job: OperationJob): number {
  if (job.bytesTotal > 0) {
    // Divide before multiplying so terabyte/petabyte-scale transfers never lose
    // precision (or overflow) while computing the percentage.
    const ratio = Math.min(job.bytesDone, job.bytesTotal) / job.bytesTotal;
    return Math.max(0, Math.min(100, Math.floor(ratio * 100)));
  }
  if (job.totalItems > 0) {
    return Math.min(
      100,
      Math.floor(
        ((job.completedItems + job.skippedItems + job.failedItems) * 100) / job.totalItems,
      ),
    );
  }
  return 0;
}

export { formatJobPercent };

interface OperationsState {
  jobs: OperationJob[];
  history: HistoryState;
  recovery: OperationRecoveryInfo | null;
  initialized: boolean;
  jobCenterOpen: boolean;
  statusPopoverOpen: boolean;
  pendingCancelJobId: string | null;
  pendingPermanentDelete: { sources: string[] } | null;
  pendingElevation: { jobId: string; errorId: string | null } | null;
  pendingVolumeDelete: {
    volume: string;
    entries: string[];
    totalSize: number;
  } | null;
  /** Opens the administrator confirmation dialog for an error or finished job. */
  requestRetryElevated: (jobId: string, errorId?: string | null) => void;
  cancelRetryElevated: () => void;
  /** Confirms the dialog: retries the prompt's failed item or the job's failures elevated. */
  confirmRetryElevated: () => Promise<void>;
  loadOperations: () => Promise<void>;
  handleJobUpdate: (job: OperationJob) => void;
  refreshHistory: () => Promise<void>;
  startOperation: (request: OperationRequest) => Promise<OperationJob | null>;
  startOperationResult: (
    request: OperationRequest,
  ) => Promise<{ job: OperationJob | null; error: ErrorEnvelope | null }>;
  pauseJob: (jobId: string) => Promise<void>;
  resumeJob: (jobId: string) => Promise<void>;
  requestCancelJob: (jobId: string) => Promise<void>;
  confirmCancelJob: () => Promise<void>;
  confirmCancelJobById: (jobId: string) => Promise<void>;
  dismissCancelDialog: () => void;
  requestPermanentDelete: (sources: string[]) => Promise<void>;
  confirmPermanentDelete: () => Promise<void>;
  cancelPermanentDelete: () => void;
  /** Phase 15: explicit permanent-delete confirmation for writable volumes. */
  requestVolumeDelete: (input: {
    volume: string;
    entries: string[];
    totalSize: number;
  }) => Promise<void>;
  confirmVolumeDelete: () => Promise<void>;
  cancelVolumeDelete: () => void;
  resolveConflict: (jobId: string, resolution: ConflictResolution) => Promise<void>;
  resolveError: (jobId: string, resolution: ErrorResolution) => Promise<void>;
  undo: () => Promise<OperationJob | null>;
  redo: () => Promise<OperationJob | null>;
  retryFailed: (jobId: string) => Promise<void>;
  retryElevated: (jobId: string) => Promise<void>;
  removeJob: (jobId: string) => Promise<void>;
  openJobCenter: () => void;
  closeJobCenter: () => void;
  toggleStatusPopover: () => void;
  closeStatusPopover: () => void;
  dismissRecovery: () => Promise<void>;
}

function announceCompletion(job: OperationJob): void {
  const store = useOperationsStore.getState();
  // Owner request: never pop up notifications for move/copy/delete or any
  // other operation. Results stay quietly available in Job Center/history and
  // in the status bar; screen-reader live announcements remain for a11y.
  const baseTitle = jobTitle(job);
  const title =
    job.origin === "undo"
      ? `${t("operations.origin.undo")} · ${baseTitle}`
      : job.origin === "redo"
        ? `${t("operations.origin.redo")} · ${baseTitle}`
        : baseTitle;
  if (job.status === "cancelled") {
    announceGlobal(t("operations.cancelledTitle", { action: title }));
    return;
  }
  if (job.status === "failed" || job.status === "completedWithErrors") {
    const text =
      job.status === "failed"
        ? t("operations.failedTitle", { action: title })
        : t("operations.completedWithErrorsTitle", { action: title });
    announceGlobal(text);
    void store.refreshHistory();
    return;
  }
  const description = job.destination
    ? t("operations.completedTo", { destination: job.destination })
    : t(`operations.completedDescription.${job.kind}`, {
        count: Math.max(1, job.sources.length || job.totalItems),
      });
  announceGlobal(`${title}. ${description}`);
  void store.refreshHistory();
}

export const useOperationsStore = create<OperationsState>((set, get) => ({
  jobs: [],
  history: {},
  recovery: null,
  initialized: false,
  jobCenterOpen: false,
  statusPopoverOpen: false,
  pendingCancelJobId: null,
  pendingPermanentDelete: null,
  pendingVolumeDelete: null,
  pendingElevation: null,

  loadOperations: async () => {
    try {
      const [jobs, history, recovery] = await Promise.all([
        api.listOperations(),
        api.getOperationHistory(),
        api.getOperationRecovery(),
      ]);
      const sorted = [...jobs].sort((a, b) => a.createdAt - b.createdAt);
      set({ jobs: sorted, history, recovery, initialized: true });
    } catch {
      set({ initialized: true });
    }
  },

  refreshHistory: async () => {
    try {
      const history = await api.getOperationHistory();
      set({ history });
    } catch {
      // ignore
    }
  },

  handleJobUpdate: (job) => {
    const previous = get().jobs.find((item) => item.id === job.id);
    if (previous) {
      // Ignore stale snapshots (e.g. the initial "queued" response arriving
      // after a fast engine event already reported progress/terminal state).
      if (job.status === "queued" && previous.status !== "queued") return;
      if (isTerminal(previous.status) && !isTerminal(job.status)) return;
      const incomingProgress =
        job.bytesDone + job.completedItems + job.skippedItems + job.failedItems;
      const previousProgress =
        previous.bytesDone + previous.completedItems + previous.skippedItems + previous.failedItems;
      if (
        job.status === previous.status &&
        incomingProgress < previousProgress &&
        !isTerminal(job.status)
      ) {
        return;
      }
      if (isTerminal(previous.status) && isTerminal(job.status) && previous.status === job.status) {
        return;
      }
    }
    const nextJobs = previous
      ? get().jobs.map((item) => (item.id === job.id ? job : item))
      : [...get().jobs, job];
    nextJobs.sort((a, b) => a.createdAt - b.createdAt);
    set({ jobs: nextJobs });
    const becameTerminal = isTerminal(job.status) && (!previous || !isTerminal(previous.status));
    if (!previous) {
      void get().refreshHistory();
    }
    if (becameTerminal) {
      operationCompletedHandler?.(job);
      announceCompletion(job);
      void get().refreshHistory();
    }
  },

  startOperationResult: async (request) => {
    try {
      const job = await api.startOperation(request);
      get().handleJobUpdate(job);
      return { job, error: null };
    } catch (error) {
      return { job: null, error: toErrorEnvelope(error) };
    }
  },

  startOperation: async (request) => {
    const { job, error } = await get().startOperationResult(request);
    if (!job && error) {
      useToastStore.getState().pushError(error, t("operations.startFailed"));
    }
    return job;
  },

  pauseJob: async (jobId) => {
    try {
      const job = await api.pauseOperation(jobId);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  resumeJob: async (jobId) => {
    try {
      const job = await api.resumeOperation(jobId);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  requestCancelJob: async (jobId) => {
    const job = get().jobs.find((item) => item.id === jobId);
    if (!job || isTerminal(job.status)) return;
    if (job.status === "queued") {
      await get().confirmCancelJobById(jobId);
      return;
    }
    set({ pendingCancelJobId: jobId });
  },

  confirmCancelJob: async () => {
    const jobId = get().pendingCancelJobId;
    if (!jobId) return;
    set({ pendingCancelJobId: null });
    await get().confirmCancelJobById(jobId);
  },

  confirmCancelJobById: async (jobId: string) => {
    try {
      const job = await api.cancelOperation(jobId);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  dismissCancelDialog: () => set({ pendingCancelJobId: null }),

  requestPermanentDelete: async (sources) => {
    if (sources.length === 0) return;
    const confirm = useSettingsStore.getState().settings?.general.confirmPermanentDelete ?? true;
    if (!confirm) {
      await get().startOperation({ kind: "delete", sources });
      return;
    }
    set({ pendingPermanentDelete: { sources: [...sources] } });
  },

  confirmPermanentDelete: async () => {
    const pending = get().pendingPermanentDelete;
    if (!pending) return;
    set({ pendingPermanentDelete: null });
    await get().startOperation({ kind: "delete", sources: pending.sources });
  },

  cancelPermanentDelete: () => set({ pendingPermanentDelete: null }),

  requestVolumeDelete: async (input) => {
    if (input.entries.length === 0) return;
    // Volumes have no Trash and permanent deletion cannot be undone, so the
    // confirmation summary is always shown.
    set({
      pendingVolumeDelete: {
        volume: input.volume,
        entries: [...input.entries],
        totalSize: Math.max(0, input.totalSize),
      },
    });
  },

  confirmVolumeDelete: async () => {
    const pending = get().pendingVolumeDelete;
    if (!pending) return;
    set({ pendingVolumeDelete: null });
    await get().startOperation({
      kind: "delete",
      sources: [],
      volume: pending.volume,
      entries: pending.entries,
    });
  },

  cancelVolumeDelete: () => set({ pendingVolumeDelete: null }),

  resolveConflict: async (jobId, resolution) => {
    try {
      const job = await api.resolveOperationConflict(jobId, resolution);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  resolveError: async (jobId, resolution) => {
    try {
      const job = await api.resolveOperationError(jobId, resolution);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  undo: async () => {
    try {
      const job = await api.undoOperation();
      get().handleJobUpdate(job);
      return job;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      if (envelope.code !== "INVALID_INPUT") {
        useToastStore.getState().pushError(envelope, t("operations.undoFailed"));
      }
      return null;
    }
  },

  redo: async () => {
    try {
      const job = await api.redoOperation();
      get().handleJobUpdate(job);
      return job;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      if (envelope.code !== "INVALID_INPUT") {
        useToastStore.getState().pushError(envelope, t("operations.redoFailed"));
      }
      return null;
    }
  },

  retryFailed: async (jobId) => {
    try {
      const job = await api.retryFailedOperation(jobId);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  requestRetryElevated: (jobId, errorId = null) => set({ pendingElevation: { jobId, errorId } }),
  cancelRetryElevated: () => set({ pendingElevation: null }),
  confirmRetryElevated: async () => {
    const pending = get().pendingElevation;
    if (!pending) return;
    set({ pendingElevation: null });
    if (pending.errorId) {
      await get().resolveError(pending.jobId, {
        errorId: pending.errorId,
        action: "retryElevated",
      });
      return;
    }
    await get().retryElevated(pending.jobId);
  },

  retryElevated: async (jobId) => {
    try {
      const job = await api.retryOperationElevated(jobId);
      get().handleJobUpdate(job);
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  removeJob: async (jobId) => {
    try {
      await api.removeOperation(jobId);
      set({ jobs: get().jobs.filter((job) => job.id !== jobId) });
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  openJobCenter: () => set({ jobCenterOpen: true, statusPopoverOpen: false }),
  closeJobCenter: () => set({ jobCenterOpen: false }),
  toggleStatusPopover: () => set((state) => ({ statusPopoverOpen: !state.statusPopoverOpen })),
  closeStatusPopover: () => set({ statusPopoverOpen: false }),

  dismissRecovery: async () => {
    try {
      await api.acknowledgeOperationRecovery();
    } catch {
      // best effort
    }
    set({ recovery: null });
  },
}));

/** Resolves when a job reaches a terminal state (used by inline rename/new item flows). */
export function waitForJobTerminal(jobId: string, timeoutMs = 15000): Promise<OperationJob | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (job: OperationJob | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(job);
    };
    const check = () => {
      const job = useOperationsStore.getState().jobs.find((item) => item.id === jobId);
      if (job && isTerminal(job.status)) finish(job);
    };
    const unsubscribe = useOperationsStore.subscribe(check);
    const timer = setTimeout(() => finish(null), timeoutMs);
    check();
  });
}

export async function initOperations(): Promise<() => void> {
  const unsubscribe = subscribeIpcEvent<OperationJob>({
    tauriEvent: "operation-updated",
    mockEvent: "kestrel-operation-updated",
    onPayload: (job) => useOperationsStore.getState().handleJobUpdate(job),
  });
  await useOperationsStore.getState().loadOperations();
  return unsubscribe;
}

export function resetOperationsState(): void {
  useOperationsStore.setState({
    jobs: [],
    history: {},
    recovery: null,
    initialized: false,
    jobCenterOpen: false,
    statusPopoverOpen: false,
    pendingCancelJobId: null,
    pendingPermanentDelete: null,
    pendingVolumeDelete: null,
    pendingElevation: null,
  });
}

/** Convenience wrapper used by clipboard/drag/views code. */
export function startOperation(request: OperationRequest): Promise<OperationJob | null> {
  return useOperationsStore.getState().startOperation(request);
}

export { kindLabel };
