// Browser/mock implementation of the Phase 5 file operation engine.
// Mirrors the Rust engine contract (queue, progress events, pause/resume/cancel,
// conflict/error prompts, Trash/restore, undo/redo) on the in-memory mock FS.

import { mockHandleOperationCompleted } from "./mock_content";
import {
  mockCopyPath,
  mockCreatePath,
  mockDeletePath,
  mockDeleteTrashEntry,
  mockDuplicatePath,
  mockKeepBothPath,
  mockMovePath,
  mockPathChildren,
  mockPathExists,
  mockPathInfo,
  mockPathSize,
  mockRestoreTrashPath,
  mockSetNodeContent,
  mockTrashEntries,
  mockTrashEntry,
  mockTrashPath,
} from "./mock_fs";
import { mockArchiveRecordForExtract, mockCompressCreateArchive } from "./mock_phase11";
import type {
  ConflictAction,
  ConflictInfo,
  ConflictResolution,
  ErrorAction,
  ErrorPrompt,
  ErrorResolution,
  HistoryDescriptor,
  HistoryState,
  JobErrorRecord,
  JobItem,
  OperationJob,
  OperationKind,
  OperationRecoveryInfo,
  OperationRequest,
  TrashEntryInfo,
} from "./types";

interface MockOutcomes {
  moved: [string, string][];
  copiedCreated: string[];
  trashed: [string, string][];
  restored: [string, string][];
}

type MockHistoryOp =
  | { type: "move"; from: string; to: string }
  | { type: "trash"; path: string }
  | { type: "restore"; trashId: string; destination: string };

interface MockHistoryEntry {
  descriptor: HistoryDescriptor;
  ops: MockHistoryOp[];
}

interface MockRuntime {
  generation: number;
  job: OperationJob;
  request?: OperationRequest;
  historyOps?: MockHistoryOp[];
  historyContext?: {
    descriptor: HistoryDescriptor;
    from: "undo" | "redo";
    original: MockHistoryEntry;
  };
  paused: boolean;
  cancelled: boolean;
  defaultConflict?: ConflictAction;
  skipAllErrors: boolean;
  errors: JobErrorRecord[];
  outcomes: MockOutcomes;
  itemError: JobErrorRecord | null;
  currentItem: number | null;
  conflictResolver?: (resolution: ConflictResolution) => void;
  errorResolver?: (resolution: ErrorResolution) => void;
}

let jobs: OperationJob[] = [];
let undoStack: MockHistoryEntry[] = [];
let redoStack: MockHistoryEntry[] = [];
let runtimes = new Map<string, MockRuntime>();
let queue: Promise<void> = Promise.resolve();
let idCounter = 1;

function storedStepDelay(): number {
  try {
    const value = Number(localStorage.getItem("kestrel.mock.opDelay"));
    if (Number.isFinite(value) && value > 0) return value;
  } catch {
    // localStorage may be unavailable
  }
  return 8;
}

let stepDelayMs = storedStepDelay();
let mockGeneration = 0;
let nextTransferError: { code: string; message: string } | null = null;
let mockRecovery: OperationRecoveryInfo | null = null;

/** Test/e2e hook: slows mock transfers so pause/cancel controls can be exercised. */
export function mockSetOperationDelay(ms: number): void {
  stepDelayMs = Math.max(0, ms);
}

/** Test hook: fails the next transfer with a typed error prompt. */
export function mockFailNextTransfer(code: string, message: string): void {
  nextTransferError = { code, message };
}

/** Test hook: seeds the crash-recovery summary returned at startup. */
export function mockSetOperationRecovery(info: OperationRecoveryInfo | null): void {
  mockRecovery = info;
}

export function mockGetOperationRecovery(): OperationRecoveryInfo | null {
  return mockRecovery ? structuredClone(mockRecovery) : null;
}

export function mockAcknowledgeOperationRecovery(): null {
  mockRecovery = null;
  return null;
}

function nowMs(): number {
  return Date.now();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emitJob(job: OperationJob): void {
  const index = jobs.findIndex((item) => item.id === job.id);
  const snapshot = structuredClone(job);
  if (index >= 0) jobs[index] = snapshot;
  else jobs.push(snapshot);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("kestrel-operation-updated", { detail: structuredClone(snapshot) }),
    );
    window.dispatchEvent(new CustomEvent("kestrel-operation-history"));
  }
}

function errorRecord(
  path: string,
  destination: string | undefined,
  code: string,
  message: string,
  retryable = false,
): JobErrorRecord {
  return { path, destination, code, message, retryable };
}

function emptyOutcomes(): MockOutcomes {
  return { moved: [], copiedCreated: [], trashed: [], restored: [] };
}

function inverseOutcomes(outcomes: MockOutcomes): MockHistoryOp[] {
  const ops: MockHistoryOp[] = [];
  // Restore trashed containers before moving children back into them
  // (redo of New Folder With Items); created containers are trashed after
  // moved children leave them (undo of New Folder With Items).
  for (const [original, trashId] of outcomes.trashed) {
    ops.push({ type: "restore", trashId, destination: original });
  }
  for (const [from, to] of outcomes.moved) {
    ops.push({ type: "move", from: to, to: from });
  }
  for (const created of outcomes.copiedCreated) {
    ops.push({ type: "trash", path: created });
  }
  for (const [, restoredPath] of outcomes.restored) {
    ops.push({ type: "trash", path: restoredPath });
  }
  return ops;
}

function baseItem(index: number, source: string, destination?: string): JobItem {
  const name = baseName(source);
  const info = mockPathInfo(source);
  return {
    id: `mock-item-${idCounter++}-${index}`,
    source,
    destination,
    name,
    kind: info?.kind ?? "file",
    status: "pending",
    bytesTotal: 0,
    bytesDone: 0,
  };
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function joinPath(dir: string, name: string): string {
  const windows = /^[A-Za-z]:/.test(dir) || dir.includes("\\");
  const sep = windows ? "\\" : "/";
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

async function checkpoint(rt: MockRuntime): Promise<void> {
  if (rt.generation !== mockGeneration) throw new Error("CANCELLED");
  while (rt.paused && !rt.cancelled) {
    await sleep(10);
    if (rt.generation !== mockGeneration) throw new Error("CANCELLED");
  }
  if (rt.cancelled || rt.generation !== mockGeneration) throw new Error("CANCELLED");
}

async function promptConflict(rt: MockRuntime, info: ConflictInfo): Promise<ConflictAction> {
  if (rt.defaultConflict) {
    if (!(rt.defaultConflict === "merge" && !info.canMerge)) {
      return rt.defaultConflict;
    }
  }
  rt.job.status = "waitingConflict";
  rt.job.pendingConflict = info;
  emitJob(rt.job);
  const resolution = await new Promise<ConflictResolution>((resolve) => {
    rt.conflictResolver = resolve;
  });
  rt.job.pendingConflict = undefined;
  rt.job.status = "running";
  emitJob(rt.job);
  if (resolution.action === "merge" && !info.canMerge) {
    throw new Error("INVALID_MERGE");
  }
  if (resolution.applyToAll) rt.defaultConflict = resolution.action;
  return resolution.action;
}

async function promptError(
  rt: MockRuntime,
  path: string,
  destination: string | undefined,
  error: JobErrorRecord,
  canElevate = false,
): Promise<ErrorAction> {
  if (rt.skipAllErrors) return "skip";
  const prompt: ErrorPrompt = {
    id: `mock-err-${idCounter++}`,
    path,
    destination,
    error,
    canElevate,
  };
  rt.job.status = "waitingError";
  rt.job.pendingError = prompt;
  emitJob(rt.job);
  const resolution = await new Promise<ErrorResolution>((resolve) => {
    rt.errorResolver = resolve;
  });
  rt.job.pendingError = undefined;
  rt.job.status = "running";
  emitJob(rt.job);
  if (resolution.action === "skipAll") rt.skipAllErrors = true;
  return resolution.action;
}

function recordError(rt: MockRuntime, record: JobErrorRecord): void {
  rt.errors.push(record);
  if (!rt.itemError) rt.itemError = record;
}

function finishItem(
  rt: MockRuntime,
  index: number,
  status: JobItem["status"],
  finalDest?: string,
): void {
  const item = rt.job.items[index];
  if (!item) return;
  item.status = status;
  if (status === "failed" && rt.itemError) item.error = rt.itemError;
  item.bytesDone = item.bytesTotal;
  if (status === "done") rt.job.completedItems += 1;
  if (status === "skipped") rt.job.skippedItems += 1;
  if (status === "failed") rt.job.failedItems += 1;
  if (finalDest && (status === "done" || status === "failed")) {
    const paths = rt.job.createdPaths ?? [];
    if (!paths.includes(finalDest)) paths.push(finalDest);
    rt.job.createdPaths = paths;
  }
  rt.job.currentPath = undefined;
  emitJob(rt.job);
}

function setItemActive(rt: MockRuntime, index: number): void {
  const item = rt.job.items[index];
  if (!item) return;
  rt.itemError = null;
  rt.currentItem = index;
  item.status = "active";
  rt.job.currentPath = item.source;
  emitJob(rt.job);
}

interface TransferResult {
  status: "done" | "skipped" | "failed";
  finalDest?: string;
  hadError?: boolean;
}

async function transferPath(
  rt: MockRuntime,
  mode: "copy" | "move",
  source: string,
  desiredDest: string,
  depth: number,
  recordOutcome: boolean,
): Promise<TransferResult> {
  await checkpoint(rt);
  if (nextTransferError) {
    const fault = nextTransferError;
    nextTransferError = null;
    const record = errorRecord(source, desiredDest, fault.code, fault.message);
    const action = await promptError(
      rt,
      source,
      desiredDest,
      record,
      fault.code === "ACCESS_DENIED",
    );
    if (action === "retry" || action === "retryElevated") {
      return transferPath(rt, mode, source, desiredDest, depth, recordOutcome);
    }
    if (action === "cancel") throw new Error("CANCELLED");
    recordError(rt, record);
    return { status: "failed", hadError: true };
  }
  const info = mockPathInfo(source);
  if (!info) {
    const error = errorRecord(source, desiredDest, "NOT_FOUND", "The item could not be found.");
    const action = await promptError(rt, source, desiredDest, error);
    if (action === "retry") {
      return transferPath(rt, mode, source, desiredDest, depth, recordOutcome);
    }
    if (action === "cancel") throw new Error("CANCELLED");
    recordError(rt, error);
    return { status: "failed", hadError: true };
  }
  const isFolder = info.kind === "folder";
  if (
    mode === "move" &&
    source !== desiredDest &&
    source.toLowerCase() === desiredDest.toLowerCase()
  ) {
    try {
      const result = mockMovePath(source, desiredDest, false);
      if (recordOutcome) recordTransferOutcome(rt, "move", source, result);
      return { status: "done", finalDest: result };
    } catch (error) {
      const code = (error as { code?: string }).code ?? "INTERNAL";
      const message = (error as { message?: string }).message ?? "Operation failed.";
      const record = errorRecord(source, desiredDest, code, message);
      const action = await promptError(rt, source, desiredDest, record);
      if (action === "retry") {
        return transferPath(rt, mode, source, desiredDest, depth, recordOutcome);
      }
      if (action === "cancel") throw new Error("CANCELLED");
      recordError(rt, record);
      return { status: "failed", hadError: true };
    }
  }
  if (mockPathExists(desiredDest)) {
    if (mockPathInfo(source)?.path === mockPathInfo(desiredDest)?.path) {
      return { status: "skipped" };
    }
    const destInfo = mockPathInfo(desiredDest);
    const canMerge = isFolder && destInfo?.kind === "folder";
    const action = await promptConflict(rt, {
      id: `mock-conflict-${idCounter++}`,
      sourcePath: source,
      destinationPath: desiredDest,
      sourceKind: info.kind,
      destinationKind: destInfo?.kind ?? "file",
      sourceSize: info.size,
      destinationSize: destInfo?.size ?? 0,
      sourceModifiedMs: info.modifiedMs,
      destinationModifiedMs: destInfo?.modifiedMs,
      canMerge,
    });
    if (action === "skip") return { status: "skipped" };
    if (action === "keepBoth") {
      const newDest = mockKeepBothPath(desiredDest, isFolder);
      return transferPath(rt, mode, source, newDest, depth + 1, recordOutcome);
    }
    if (action === "merge") {
      let hadError = false;
      const children = mockPathChildren(source);
      for (const child of children) {
        await checkpoint(rt);
        const destChild = joinPath(desiredDest, child.name);
        const childDestInfo = mockPathInfo(destChild);
        let result: TransferResult;
        if (child.kind === "folder" && childDestInfo?.kind === "folder") {
          result = await transferPath(rt, mode, child.path, destChild, depth + 1, true);
        } else {
          result = await transferPath(rt, mode, child.path, destChild, depth + 1, true);
        }
        if (result.hadError || result.status === "failed") hadError = true;
      }
      if (mode === "move") {
        const remaining = mockPathChildren(source);
        if (remaining.length === 0) {
          try {
            mockDeletePath(source);
          } catch {
            hadError = true;
          }
        } else {
          hadError = true;
        }
      }
      return {
        status: hadError ? "failed" : "done",
        finalDest: desiredDest,
        hadError,
      };
    }
    // Replace
    if (action === "replace") {
      try {
        if (isFolder) {
          // Replace semantics overwrite the existing destination.
          const replaced =
            mode === "copy"
              ? mockCopyPath(source, desiredDest, true)
              : mockMovePath(source, desiredDest, true);
          if (recordOutcome) recordTransferOutcome(rt, mode, source, replaced);
          return { status: "done", finalDest: replaced };
        }
        const replaced =
          mode === "copy"
            ? mockCopyPath(source, desiredDest, true)
            : mockMovePath(source, desiredDest, true);
        if (recordOutcome) recordTransferOutcome(rt, mode, source, replaced);
        return { status: "done", finalDest: replaced };
      } catch (error) {
        const code = (error as { code?: string }).code ?? "INTERNAL";
        const message = (error as { message?: string }).message ?? "Operation failed.";
        const record = errorRecord(source, desiredDest, code, message);
        const next = await promptError(rt, source, desiredDest, record);
        if (next === "retry") {
          return transferPath(rt, mode, source, desiredDest, depth, recordOutcome);
        }
        if (next === "cancel") throw new Error("CANCELLED");
        recordError(rt, record);
        return { status: "failed", hadError: true };
      }
    }
  }
  try {
    const result =
      mode === "copy"
        ? mockCopyPath(source, desiredDest, false)
        : mockMovePath(source, desiredDest, false);
    if (recordOutcome) recordTransferOutcome(rt, mode, source, result);
    return { status: "done", finalDest: result };
  } catch (error) {
    const code = (error as { code?: string }).code ?? "INTERNAL";
    const message = (error as { message?: string }).message ?? "Operation failed.";
    const record = errorRecord(source, desiredDest, code, message);
    const action = await promptError(rt, source, desiredDest, record);
    if (action === "retry") {
      return transferPath(rt, mode, source, desiredDest, depth, recordOutcome);
    }
    if (action === "cancel") throw new Error("CANCELLED");
    recordError(rt, record);
    return { status: "failed", hadError: true };
  }
}

function recordTransferOutcome(
  rt: MockRuntime,
  mode: "copy" | "move",
  source: string,
  destination: string,
): void {
  if (mode === "copy") {
    if (!rt.outcomes.copiedCreated.includes(destination)) {
      rt.outcomes.copiedCreated.push(destination);
    }
  } else if (!mockPathExists(source)) {
    rt.outcomes.moved.push([source, destination]);
  } else if (!rt.outcomes.copiedCreated.includes(destination)) {
    rt.outcomes.copiedCreated.push(destination);
  }
}

async function runTransferJob(rt: MockRuntime): Promise<void> {
  const request = rt.request;
  if (!request?.destination) return;
  const mode = request.kind === "move" ? "move" : "copy";
  const destinationDir = request.destination;
  for (let index = 0; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    if (stepDelayMs > 0) await sleep(stepDelayMs);
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item) continue;
    const desired = joinPath(destinationDir, item.name);
    const result = await transferPath(rt, mode, item.source, desired, 0, true);
    const status =
      result.status === "skipped"
        ? "skipped"
        : result.status === "failed" || result.hadError
          ? "failed"
          : "done";
    if (status === "done" || status === "failed") {
      rt.job.bytesDone += item.bytesTotal;
    }
    finishItem(rt, index, status, result.finalDest);
  }
}

async function runTrashJob(rt: MockRuntime): Promise<void> {
  for (let index = 0; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item) continue;
    try {
      const entry = mockTrashPath(item.source);
      rt.outcomes.trashed.push([item.source, entry.id]);
      rt.job.bytesDone += item.bytesTotal;
      finishItem(rt, index, "done");
    } catch (error) {
      const record = errorRecord(
        item.source,
        undefined,
        (error as { code?: string }).code ?? "INTERNAL",
        (error as { message?: string }).message ?? "Could not move the item to Trash.",
      );
      const action = await promptError(rt, item.source, undefined, record);
      if (action === "retry") {
        index -= 1;
        continue;
      }
      if (action === "cancel") throw new Error("CANCELLED");
      recordError(rt, record);
      finishItem(rt, index, "failed");
    }
  }
}

async function runDeleteJob(rt: MockRuntime): Promise<void> {
  for (let index = 0; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item) continue;
    try {
      mockDeletePath(item.source);
      rt.job.bytesDone += item.bytesTotal;
      finishItem(rt, index, "done");
    } catch (error) {
      const record = errorRecord(
        item.source,
        undefined,
        (error as { code?: string }).code ?? "INTERNAL",
        (error as { message?: string }).message ?? "Could not delete the item.",
      );
      const action = await promptError(rt, item.source, undefined, record);
      if (action === "retry") {
        index -= 1;
        continue;
      }
      if (action === "cancel") throw new Error("CANCELLED");
      recordError(rt, record);
      finishItem(rt, index, "failed");
    }
  }
}

async function restoreEntry(
  rt: MockRuntime,
  index: number,
  trashId: string,
): Promise<TransferResult> {
  const entry = mockTrashEntry(trashId);
  if (!entry) {
    const record = errorRecord(trashId, undefined, "NOT_FOUND", "The Trash item no longer exists.");
    const action = await promptError(rt, trashId, undefined, record);
    if (action === "retry") return restoreEntry(rt, index, trashId);
    if (action === "cancel") throw new Error("CANCELLED");
    recordError(rt, record);
    return { status: "failed", hadError: true };
  }
  let destination = entry.originalPath;
  if (mockPathExists(destination)) {
    const destInfo = mockPathInfo(destination);
    const action = await promptConflict(rt, {
      id: `mock-conflict-${idCounter++}`,
      sourcePath: entry.originalPath,
      destinationPath: destination,
      sourceKind: entry.kind,
      destinationKind: destInfo?.kind ?? "file",
      sourceSize: entry.size,
      destinationSize: destInfo?.size ?? 0,
      sourceModifiedMs: undefined,
      destinationModifiedMs: destInfo?.modifiedMs,
      canMerge: false,
    });
    if (action === "skip") return { status: "skipped" };
    if (action === "keepBoth") {
      destination = mockKeepBothPath(destination, entry.kind === "folder");
    } else if (action === "replace") {
      try {
        mockDeletePath(destination);
      } catch {
        // ignore; restore will report conflict/failure
      }
    }
  }
  try {
    const restored = mockRestoreTrashPath(trashId, destination);
    rt.outcomes.restored.push([trashId, restored]);
    return { status: "done", finalDest: restored };
  } catch (error) {
    const code = (error as { code?: string }).code ?? "INTERNAL";
    const message = (error as { message?: string }).message ?? "Could not restore the item.";
    const record = errorRecord(entry.originalPath, destination, code, message);
    const action = await promptError(rt, entry.originalPath, destination, record);
    if (action === "retry") return restoreEntry(rt, index, trashId);
    if (action === "cancel") throw new Error("CANCELLED");
    recordError(rt, record);
    return { status: "failed", hadError: true };
  }
}

async function runRestoreJob(rt: MockRuntime): Promise<void> {
  for (let index = 0; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item) continue;
    const result = await restoreEntry(rt, index, item.source);
    const status =
      result.status === "skipped"
        ? "skipped"
        : result.status === "failed" || result.hadError
          ? "failed"
          : "done";
    if (status === "done") rt.job.bytesDone += item.bytesTotal;
    finishItem(rt, index, status, result.finalDest);
  }
}

async function deleteTrashItem(rt: MockRuntime, index: number, trashId: string): Promise<void> {
  const entry = mockTrashEntry(trashId);
  if (!entry) {
    const record = errorRecord(trashId, undefined, "NOT_FOUND", "The Trash item no longer exists.");
    const action = await promptError(rt, trashId, undefined, record);
    if (action === "cancel") throw new Error("CANCELLED");
    recordError(rt, record);
    finishItem(rt, index, "failed");
    return;
  }
  mockDeleteTrashEntry(trashId);
  const item = rt.job.items[index];
  if (item) rt.job.bytesDone += item.bytesTotal;
  finishItem(rt, index, "done");
}

async function runTrashMutationJob(rt: MockRuntime, kind: OperationKind): Promise<void> {
  const ids = rt.job.items.map((item) => item.source);
  for (let index = 0; index < ids.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const id = ids[index];
    if (id) await deleteTrashItem(rt, index, id);
  }
  void kind;
}

async function runHistoryJob(rt: MockRuntime): Promise<void> {
  const ops = rt.historyOps ?? [];
  for (let index = 0; index < ops.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const op = ops[index];
    if (!op) continue;
    let result: TransferResult;
    if (op.type === "move") {
      result = await transferPath(rt, "move", op.from, op.to, 0, true);
    } else if (op.type === "trash") {
      try {
        const entry = mockTrashPath(op.path);
        rt.outcomes.trashed.push([op.path, entry.id]);
        result = { status: "done" };
      } catch (error) {
        result = { status: "failed", hadError: true };
        recordError(
          rt,
          errorRecord(
            op.path,
            undefined,
            (error as { code?: string }).code ?? "INTERNAL",
            (error as { message?: string }).message ?? "Operation failed.",
          ),
        );
      }
    } else {
      result = await restoreEntry(rt, index, op.trashId);
    }
    const status =
      result.status === "skipped"
        ? "skipped"
        : result.status === "failed" || result.hadError
          ? "failed"
          : "done";
    finishItem(rt, index, status, result.finalDest);
  }
}

async function runCreateJob(rt: MockRuntime): Promise<void> {
  const request = rt.request;
  if (!request) return;
  for (let index = 0; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item?.destination) continue;
    try {
      mockCreatePath(item.destination, item.kind === "folder" ? "folder" : "file");
      rt.outcomes.copiedCreated.push(item.destination);
      finishItem(rt, index, "done", item.destination);
    } catch (error) {
      const record = errorRecord(
        item.destination,
        undefined,
        (error as { code?: string }).code ?? "INTERNAL",
        (error as { message?: string }).message ?? "Could not create the item.",
      );
      const action = await promptError(rt, item.destination, undefined, record);
      if (action === "cancel") throw new Error("CANCELLED");
      recordError(rt, record);
      finishItem(rt, index, "failed");
    }
  }
}

async function runRenameJob(rt: MockRuntime): Promise<void> {
  await runTransferPaths(rt, "move");
}

async function runDuplicateJob(rt: MockRuntime): Promise<void> {
  await runTransferPaths(rt, "copy");
}

async function runTransferPaths(rt: MockRuntime, mode: "copy" | "move"): Promise<void> {
  for (let index = 0; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    if (stepDelayMs > 0) await sleep(stepDelayMs);
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item?.destination) continue;
    const result = await transferPath(rt, mode, item.source, item.destination, 0, true);
    const status =
      result.status === "skipped"
        ? "skipped"
        : result.status === "failed" || result.hadError
          ? "failed"
          : "done";
    finishItem(rt, index, status, result.finalDest);
  }
}

async function runNewFolderWithItemsJob(rt: MockRuntime): Promise<void> {
  const request = rt.request;
  if (!request) return;
  const folderItem = rt.job.items[0];
  if (!folderItem?.destination) return;
  const folderPath = folderItem.destination;
  await checkpoint(rt);
  setItemActive(rt, 0);
  mockCreatePath(folderPath, "folder");
  rt.outcomes.copiedCreated.push(folderPath);
  finishItem(rt, 0, "done", folderPath);
  for (let index = 1; index < rt.job.items.length; index += 1) {
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = rt.job.items[index];
    if (!item) continue;
    const desired = joinPath(folderPath, item.name);
    const result = await transferPath(rt, "move", item.source, desired, 0, true);
    const status =
      result.status === "skipped"
        ? "skipped"
        : result.status === "failed" || result.hadError
          ? "failed"
          : "done";
    finishItem(rt, index, status, undefined);
  }
}

async function runCompressJob(rt: MockRuntime): Promise<void> {
  const request = rt.request;
  if (!request) return;
  const items = rt.job.items;
  for (let index = 0; index < items.length; index += 1) {
    await checkpoint(rt);
    if (stepDelayMs > 0) await sleep(stepDelayMs);
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = items[index];
    if (!item) continue;
    await checkpoint(rt);
    rt.job.bytesDone = Math.min(rt.job.bytesTotal, rt.job.bytesDone + item.bytesTotal);
    emitJob(rt.job);
  }
  const target = request.destination && items[0]?.destination ? items[0].destination : undefined;
  if (!target) throw new Error("A destination folder is required.");
  const directory = mockParentPath(target);
  const created = mockCompressCreateArchive({
    directory,
    name: baseName(target),
    format: request.format ?? "zip",
    sources: request.sources,
    password: request.password ?? undefined,
  });
  rt.job.destination = created;
  rt.job.createdPaths = [created];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item) continue;
    item.destination = created;
    item.status = "done";
    item.bytesDone = item.bytesTotal;
    rt.job.completedItems += 1;
  }
  rt.job.bytesDone = rt.job.bytesTotal;
  emitJob(rt.job);
}

async function runExtractJob(rt: MockRuntime): Promise<void> {
  const request = rt.request;
  if (!request) return;
  const archive = mockArchiveRecordForExtract(request.archive ?? "");
  const destinationRoot = request.destination ?? "";
  const archiveName = baseName(archive.inner || request.archive || "archive");
  const items = rt.job.items;

  const ensureDir = (path: string) => {
    if (!path || mockPathExists(path)) return;
    const parent = mockParentPath(path);
    if (parent && parent !== path && !mockPathExists(parent)) ensureDir(parent);
    mockCreatePath(path, "folder");
    rt.outcomes.copiedCreated.push(path);
  };

  if (!mockPathExists(destinationRoot)) {
    ensureDir(destinationRoot);
  } else if (mockPathInfo(destinationRoot)?.kind !== "folder") {
    throw new Error("The destination is not a folder.");
  }

  const childrenOf = (path: string) =>
    archive.entries.filter((entry) => {
      if (!entry.path.startsWith(`${path}/`)) return false;
      const rest = entry.path.slice(path.length + 1);
      return rest.length > 0 && !rest.includes("/");
    });

  const processEntry = async (
    entry: (typeof archive.entries)[number],
    destPath: string,
  ): Promise<"done" | "skipped" | "failed"> => {
    await checkpoint(rt);
    if (entry.isDir) {
      let target = destPath;
      if (mockPathExists(target)) {
        const existing = mockPathInfo(target);
        const action = await promptConflict(rt, {
          id: `mock-conflict-${idCounter++}`,
          sourcePath: `${archiveName}::${entry.path}`,
          destinationPath: target,
          sourceKind: "folder",
          destinationKind: existing?.kind === "folder" ? "folder" : "file",
          sourceSize: 0,
          destinationSize: existing ? mockPathSize(target) : 0,
          sourceModifiedMs: null,
          destinationModifiedMs: existing?.modifiedMs ?? null,
          canMerge: existing?.kind === "folder",
        });
        if (action === "skip") return "skipped";
        if (action === "replace") {
          if (mockPathExists(target)) mockDeletePath(target);
          mockCreatePath(target, "folder");
          rt.outcomes.copiedCreated.push(target);
        } else if (action === "keepBoth") {
          target = mockKeepBothPath(target, true);
          mockCreatePath(target, "folder");
          rt.outcomes.copiedCreated.push(target);
        }
      } else {
        const parent = mockParentPath(target);
        if (parent && parent !== target) ensureDir(parent);
        mockCreatePath(target, "folder");
        rt.outcomes.copiedCreated.push(target);
      }
      let failed = false;
      for (const child of childrenOf(entry.path)) {
        const result = await processEntry(
          child,
          `${target}${target.includes("\\") && !target.endsWith("\\") ? "\\" : "/"}${baseName(child.path)}`,
        );
        if (result === "failed") failed = true;
      }
      return failed ? "failed" : "done";
    }
    let target = destPath;
    if (mockPathExists(target)) {
      const existing = mockPathInfo(target);
      const action = await promptConflict(rt, {
        id: `mock-conflict-${idCounter++}`,
        sourcePath: `${archiveName}::${entry.path}`,
        destinationPath: target,
        sourceKind: "file",
        destinationKind: existing?.kind === "folder" ? "folder" : "file",
        sourceSize: entry.size,
        destinationSize: existing?.size ?? 0,
        sourceModifiedMs: entry.modifiedMs ?? null,
        destinationModifiedMs: existing?.modifiedMs ?? null,
        canMerge: false,
      });
      if (action === "skip") return "skipped";
      if (action === "replace") {
        if (mockPathExists(target)) mockDeletePath(target);
      } else if (action === "keepBoth") {
        target = mockKeepBothPath(target, false);
      }
    }
    const parent = mockParentPath(target);
    if (parent && parent !== target) ensureDir(parent);
    mockCreatePath(target, "file");
    mockSetNodeContent(target, entry.content ?? "", entry.size);
    rt.outcomes.copiedCreated.push(target);
    return "done";
  };

  for (let index = 0; index < items.length; index += 1) {
    await checkpoint(rt);
    if (stepDelayMs > 0) await sleep(stepDelayMs);
    await checkpoint(rt);
    setItemActive(rt, index);
    const item = items[index];
    if (!item?.destination) continue;
    const entry = archive.entries.find((candidate) => candidate.path === item.source);
    if (!entry) {
      const record = errorRecord(
        item.source,
        item.destination,
        "NOT_FOUND",
        "The archive entry could not be found.",
      );
      recordError(rt, record);
      finishItem(rt, index, "failed");
      continue;
    }
    const result = await processEntry(entry, item.destination);
    finishItem(rt, index, result, item.destination);
    rt.job.bytesDone = Math.min(rt.job.bytesTotal, rt.job.bytesDone + item.bytesTotal);
    emitJob(rt.job);
  }
  if ((rt.job.createdPaths ?? []).length === 0 && mockPathExists(destinationRoot)) {
    rt.job.createdPaths = [destinationRoot];
  }
}

async function executeRuntime(rt: MockRuntime): Promise<void> {
  try {
    if (rt.historyOps) {
      await runHistoryJob(rt);
    } else {
      const request = rt.request;
      if (!request) throw new Error("Missing request");
      switch (request.kind) {
        case "copy":
        case "move":
          await runTransferJob(rt);
          break;
        case "trash":
          await runTrashJob(rt);
          break;
        case "delete":
          await runDeleteJob(rt);
          break;
        case "restore":
          await runRestoreJob(rt);
          break;
        case "deleteFromTrash":
        case "emptyTrash":
          await runTrashMutationJob(rt, request.kind);
          break;
        case "create":
          await runCreateJob(rt);
          break;
        case "rename":
          await runRenameJob(rt);
          break;
        case "duplicate":
          await runDuplicateJob(rt);
          break;
        case "newFolderWithItems":
          await runNewFolderWithItemsJob(rt);
          break;
        case "extract":
          await runExtractJob(rt);
          break;
        case "compress":
          await runCompressJob(rt);
          break;
      }
    }
    rt.job.status = !hasErrors(rt)
      ? "completed"
      : rt.job.failedItems > 0
        ? "completedWithErrors"
        : "completedWithErrors";
    if (rt.job.status === "completed" || rt.job.status === "completedWithErrors") {
      rt.job.bytesDone = rt.job.bytesTotal;
      rt.job.etaMs = 0;
    }
  } catch (error) {
    const cancelled = error instanceof Error && error.message === "CANCELLED";
    rt.job.status = cancelled || rt.cancelled ? "cancelled" : "failed";
    if (cancelled || rt.cancelled) {
      // Best-effort rollback of partially created destinations on cancel.
      for (const created of rt.outcomes.copiedCreated) {
        try {
          if (mockPathExists(created)) mockDeletePath(created);
        } catch {
          // ignore
        }
      }
      for (const [from, to] of rt.outcomes.moved) {
        try {
          if (mockPathExists(to) && !mockPathExists(from)) mockMovePath(to, from, false);
        } catch {
          // ignore
        }
      }
      rt.outcomes.copiedCreated = [];
      rt.outcomes.moved = [];
      rt.job.completedItems = 0;
      rt.job.items.forEach((item) => {
        if (item.status === "done") item.status = "cancelled";
      });
    } else {
      recordError(
        rt,
        errorRecord(
          "",
          undefined,
          "INTERNAL",
          error instanceof Error ? error.message : String(error),
        ),
      );
    }
  }
  finalizeRuntime(rt);
}

function hasErrors(rt: MockRuntime): boolean {
  return rt.errors.length > 0 || rt.job.failedItems > 0;
}

function finalizeRuntime(rt: MockRuntime): void {
  if (rt.generation !== mockGeneration) return;
  rt.job.finishedAt = nowMs();
  rt.job.pendingConflict = undefined;
  rt.job.pendingError = undefined;
  rt.job.cancelRequested = false;
  rt.job.currentPath = undefined;
  const cancelled = rt.job.status === "cancelled";
  rt.job.summary = {
    completed: rt.job.completedItems,
    skipped: rt.job.skippedItems,
    failed: rt.job.failedItems,
    cancelled,
    errors: [...rt.errors],
  };
  const inverse = inverseOutcomes(rt.outcomes);
  rt.job.undoable =
    rt.job.kind !== "delete" &&
    rt.job.kind !== "deleteFromTrash" &&
    rt.job.kind !== "emptyTrash" &&
    inverse.length > 0;
  rt.job.canRetryFailed = rt.job.failedItems > 0 && rt.job.origin === "user" && !rt.job.elevated;
  if (rt.historyContext) {
    const { descriptor, from, original } = rt.historyContext;
    const targetStack = from === "undo" ? redoStack : undoStack;
    const sourceStack = from === "undo" ? undoStack : redoStack;
    if (inverse.length === 0) {
      sourceStack.push(original);
    } else {
      targetStack.push({ descriptor, ops: inverse });
    }
  } else if (rt.job.origin === "user" && rt.job.undoable && inverse.length > 0) {
    const descriptor: HistoryDescriptor = {
      kind: rt.job.kind,
      itemCount: Math.max(1, rt.job.sources.length),
      destinationName: rt.job.destination ? baseName(rt.job.destination) : undefined,
    };
    undoStack.push({ descriptor, ops: inverse });
  }
  const job = rt.job;
  runtimes.delete(job.id);
  mockHandleOperationCompleted(job);
  emitJob(job);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("kestrel-operation-finished", { detail: structuredClone(job) }),
    );
  }
}

function mockIsWindows(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

function mockParentPath(path: string): string {
  const windows = /^[A-Za-z]:/.test(path) || path.includes("\\");
  const sep = windows ? "\\" : "/";
  if (windows && /^[A-Za-z]:\\?$/.test(path)) return `${path.slice(0, 2)}\\`;
  if (!windows && path === "/") return "/";
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (idx < 0) return windows ? `${trimmed.slice(0, 2)}\\` : "/";
  if (idx === 0) return sep;
  if (idx === 2 && trimmed[1] === ":") return trimmed.slice(0, 3);
  return trimmed.slice(0, idx);
}

function validateMockName(name: string): void {
  if (!name || name.trim().length === 0) {
    throw { code: "INVALID_INPUT", message: "A name is required.", retryable: false };
  }
  if (
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw {
      code: "NAME_INVALID",
      message: "The name contains invalid characters.",
      retryable: false,
    };
  }
  if (mockIsWindows()) {
    const hasControl = [...name].some((char) => char.charCodeAt(0) < 0x20);
    if (hasControl || /[<>:"|?*]/.test(name)) {
      throw {
        code: "NAME_INVALID",
        message: "The name contains characters that are not allowed on Windows.",
        retryable: false,
      };
    }
    if (name.endsWith(" ") || name.endsWith(".")) {
      throw {
        code: "NAME_INVALID",
        message: "Windows names cannot end with a space or a period.",
        retryable: false,
      };
    }
    const stem = (name.split(".")[0] ?? name).toUpperCase();
    const reserved = ["CON", "PRN", "AUX", "NUL"].includes(stem) || /^(COM|LPT)[1-9]$/.test(stem);
    if (reserved) {
      throw { code: "NAME_INVALID", message: "The name is reserved on Windows.", retryable: false };
    }
    if (name.length > 255) {
      throw { code: "NAME_TOO_LONG", message: "The name is too long.", retryable: false };
    }
  } else if (new TextEncoder().encode(name).length > 255) {
    throw { code: "NAME_TOO_LONG", message: "The name is too long.", retryable: false };
  }
}

function newFolderWithItemsPath(destination: string, base: string): string {
  let counter = 1;
  for (;;) {
    const candidateName = counter === 1 ? base : `${base} (${counter})`;
    const candidate = joinPath(destination, candidateName);
    if (!mockPathExists(candidate)) return candidate;
    counter += 1;
  }
}

function validateRequest(request: OperationRequest): void {
  const throwInput = (message: string): never => {
    throw { code: "INVALID_INPUT", message, retryable: false };
  };
  if (request.kind === "extract") {
    if (!request.destination?.trim()) {
      throwInput("A destination folder is required.");
    }
    const archivePath = request.archive ?? "";
    if (!archivePath) throwInput("An archive is required.");
    const archive = mockArchiveRecordForExtract(archivePath);
    const problem = archive.problem(request.password);
    if (problem) throw problem;
    if (request.entries && request.entries.length > 0) {
      for (const inner of request.entries) {
        if (!archive.entries.some((entry) => entry.path === inner)) {
          throw {
            code: "NOT_FOUND",
            message: `The archive entry '${inner}' could not be found.`,
            retryable: false,
          };
        }
      }
    }
  } else if (request.kind === "compress") {
    if (!request.destination?.trim()) {
      throwInput("A destination folder is required.");
    }
    const destInfo = mockPathInfo(request.destination ?? "");
    if (!destInfo) {
      throw {
        code: "NOT_FOUND",
        message: "The destination folder could not be found.",
        retryable: false,
      };
    }
    if (destInfo.kind !== "folder") {
      throw {
        code: "NOT_A_DIRECTORY",
        message: "The destination is not a folder.",
        retryable: false,
      };
    }
    if (request.sources.length === 0) {
      throwInput("Select at least one file or folder to compress.");
    }
    let fileCount = 0;
    const countFiles = (path: string) => {
      const info = mockPathInfo(path);
      if (!info) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
      if (info.kind === "folder") {
        for (const child of mockPathChildren(path)) countFiles(child.path);
      } else {
        fileCount += 1;
      }
    };
    for (const source of request.sources) {
      if (!mockPathInfo(source)) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
      countFiles(source);
    }
    if (fileCount === 0) {
      throwInput("Folders without files cannot be compressed; select at least one file.");
    }
    if (request.name) validateMockName(request.name);
    const format = request.format ?? "zip";
    if (!["zip", "7z", "tar.gz", "tar"].includes(format)) {
      throwInput("Unknown archive format.");
    }
  } else if (request.kind === "create") {
    if (!request.destination) throwInput("A destination folder is required.");
    const destInfo = mockPathInfo(request.destination ?? "");
    if (!destInfo) {
      throw {
        code: "NOT_FOUND",
        message: "The destination folder could not be found.",
        retryable: false,
      };
    }
    if (destInfo.kind !== "folder") {
      throw {
        code: "NOT_A_DIRECTORY",
        message: "The destination is not a folder.",
        retryable: false,
      };
    }
    const name = request.name ?? "";
    validateMockName(name);
    if (mockPathExists(joinPath(destInfo.path, name))) {
      throw {
        code: "ALREADY_EXISTS",
        message: "An item with that name already exists.",
        retryable: false,
      };
    }
  } else if (request.kind === "rename") {
    if (request.sources.length !== 1) throwInput("Rename accepts exactly one item.");
    const source = request.sources[0] ?? "";
    const info = mockPathInfo(source);
    if (!info) {
      throw {
        code: "NOT_FOUND",
        message: "The item or folder could not be found.",
        retryable: false,
      };
    }
    const newName = request.name ?? "";
    validateMockName(newName);
    if (newName === info.name) throwInput("The name is unchanged.");
    const target = joinPath(mockParentPath(info.path), newName);
    const targetInfo = mockPathInfo(target);
    if (targetInfo && targetInfo.path !== info.path) {
      throw {
        code: "ALREADY_EXISTS",
        message: "An item with that name already exists.",
        retryable: false,
      };
    }
  } else if (request.kind === "duplicate") {
    if (request.sources.length === 0) throwInput("Select at least one item to duplicate.");
    for (const source of request.sources) {
      if (!mockPathInfo(source)) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
    }
  } else if (request.kind === "newFolderWithItems") {
    if (!request.destination) throwInput("A destination folder is required.");
    const destInfo = mockPathInfo(request.destination ?? "");
    if (!destInfo) {
      throw {
        code: "NOT_FOUND",
        message: "The destination folder could not be found.",
        retryable: false,
      };
    }
    if (destInfo.kind !== "folder") {
      throw {
        code: "NOT_A_DIRECTORY",
        message: "The destination is not a folder.",
        retryable: false,
      };
    }
    if (request.sources.length === 0) throwInput("Select at least one item for the new folder.");
    const base =
      request.name && request.name.trim().length > 0 ? request.name : "New Folder With Items";
    validateMockName(base);
    for (const source of request.sources) {
      if (!mockPathInfo(source)) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
    }
  } else if (request.kind === "copy" || request.kind === "move") {
    if (!request.destination) throwInput("A destination folder is required.");
    const destInfo = mockPathInfo(request.destination ?? "");
    if (!destInfo) {
      throw {
        code: "NOT_FOUND",
        message: "The item or folder could not be found.",
        retryable: false,
      };
    }
    if (destInfo.kind !== "folder") {
      throw {
        code: "NOT_A_DIRECTORY",
        message: "The destination is not a folder.",
        retryable: false,
      };
    }
    if (request.sources.length === 0) throwInput("Select at least one item to copy or move.");
    for (const source of request.sources) {
      const info = mockPathInfo(source);
      if (!info)
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      if (info.kind === "folder") {
        const dest = request.destination ?? "";
        if (
          dest === info.path ||
          dest.startsWith(`${info.path}\\`) ||
          dest.startsWith(`${info.path}/`)
        ) {
          throwInput("A folder cannot be copied or moved into itself.");
        }
      }
    }
  } else if (request.kind === "trash" || request.kind === "delete") {
    if (request.sources.length === 0) throwInput("Select at least one item to delete.");
    for (const source of request.sources) {
      if (!mockPathInfo(source)) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
    }
  }
}

function compressTargetName(request: OperationRequest): string {
  const format =
    request.format === "7z"
      ? "7z"
      : request.format === "tar.gz"
        ? "tar.gz"
        : request.format === "tar"
          ? "tar"
          : "zip";
  const suffix = `.${format}`;
  const lowerName = request.name?.trim().toLowerCase() ?? "";
  if (request.name?.trim()) {
    const name = request.name.trim();
    if (lowerName.endsWith(suffix) || (format === "tar.gz" && lowerName.endsWith(".tgz"))) {
      return name;
    }
    return `${name}${suffix}`;
  }
  if (request.sources.length === 1) {
    const source = request.sources[0] ?? "";
    const base = baseName(source);
    const info = mockPathInfo(source);
    const stem =
      info?.kind === "file" && base.includes(".")
        ? base.slice(0, base.lastIndexOf("."))
        : base || "Archive";
    return `${stem}${suffix}`;
  }
  return `Archive${suffix}`;
}

function uniqueMockTarget(directory: string, fileName: string): string {
  const sep = /^[A-Za-z]:/.test(directory) || directory.includes("\\") ? "\\" : "/";
  const join = (name: string) =>
    directory.endsWith(sep) ? `${directory}${name}` : `${directory}${sep}${name}`;
  let target = join(fileName);
  if (!mockPathExists(target)) return target;
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : "";
  let counter = 2;
  for (;;) {
    target = join(`${stem} (${counter})${ext}`);
    if (!mockPathExists(target)) return target;
    counter += 1;
  }
}

function planRequest(request: OperationRequest): JobItem[] {
  const items: JobItem[] = [];
  if (request.kind === "compress") {
    const directory = request.destination ?? "";
    const target = uniqueMockTarget(directory, compressTargetName(request));
    for (const [index, source] of request.sources.entries()) {
      const info = mockPathInfo(source);
      const name = baseName(source);
      items.push({
        id: `mock-item-${idCounter++}-${index}`,
        source,
        destination: target,
        name,
        kind: info?.kind ?? "file",
        status: "pending",
        bytesTotal: mockPathSize(source),
        bytesDone: 0,
      });
    }
    return items;
  }
  if (request.kind === "extract") {
    const archive = mockArchiveRecordForExtract(request.archive ?? "");
    const destination = request.destination ?? "";
    const sep = /^[A-Za-z]:/.test(destination) || destination.includes("\\") ? "\\" : "/";
    const join = (dir: string, name: string) =>
      dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
    const inner = archive.inner;
    const prefix = inner ? `${inner}/` : "";
    const selected =
      request.entries && request.entries.length > 0
        ? request.entries
        : archive.entries
            .filter((entry) => {
              if (!inner) return !entry.path.includes("/");
              if (!entry.path.startsWith(prefix)) return false;
              const rest = entry.path.slice(prefix.length);
              return rest.length > 0 && !rest.includes("/");
            })
            .map((entry) => entry.path);
    const seen = new Set<string>();
    for (const [index, path] of selected.entries()) {
      if (seen.has(path)) continue;
      const entry = archive.entries.find((item) => item.path === path);
      if (!entry) continue;
      seen.add(path);
      const relative = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path;
      if (!relative) continue;
      const bytesTotal = entry.isDir
        ? archive.entries
            .filter((item) => item.path.startsWith(`${entry.path}/`) && !item.isDir)
            .reduce((sum, item) => sum + item.size, 0)
        : entry.size;
      items.push({
        id: `mock-item-${idCounter++}-${index}`,
        source: entry.path,
        destination: join(destination, relative),
        name: baseName(entry.path),
        kind: entry.isDir ? "folder" : "file",
        status: "pending",
        bytesTotal,
        bytesDone: 0,
      });
    }
    return items;
  }
  if (request.kind === "create") {
    const destination = request.destination ?? "";
    const name = request.name ?? "";
    const target = joinPath(destination, name);
    const kind = request.template === "folder" ? "folder" : "file";
    items.push({
      id: `mock-item-${idCounter++}-0`,
      source: target,
      destination: target,
      name,
      kind,
      status: "pending",
      bytesTotal: 0,
      bytesDone: 0,
    });
    return items;
  }
  if (request.kind === "rename") {
    const source = request.sources[0] ?? "";
    const info = mockPathInfo(source);
    if (!info) {
      throw {
        code: "NOT_FOUND",
        message: "The item or folder could not be found.",
        retryable: false,
      };
    }
    const newName = request.name ?? "";
    const target = joinPath(mockParentPath(info.path), newName);
    items.push({
      id: `mock-item-${idCounter++}-0`,
      source: info.path,
      destination: target,
      name: newName,
      kind: info.kind,
      status: "pending",
      bytesTotal: info.size,
      bytesDone: 0,
    });
    return items;
  }
  if (request.kind === "duplicate") {
    request.sources.forEach((source, index) => {
      const info = mockPathInfo(source);
      if (!info) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
      const target = mockDuplicatePath(info.path);
      items.push({
        id: `mock-item-${idCounter++}-${index}`,
        source: info.path,
        destination: target,
        name: baseName(target),
        kind: info.kind,
        status: "pending",
        bytesTotal: info.size,
        bytesDone: 0,
      });
    });
    return items;
  }
  if (request.kind === "newFolderWithItems") {
    const destination = request.destination ?? "";
    const base =
      request.name && request.name.trim().length > 0 ? request.name : "New Folder With Items";
    const folderPath = newFolderWithItemsPath(destination, base);
    items.push({
      id: `mock-item-${idCounter++}-0`,
      source: folderPath,
      destination: folderPath,
      name: baseName(folderPath),
      kind: "folder",
      status: "pending",
      bytesTotal: 0,
      bytesDone: 0,
    });
    request.sources.forEach((source, index) => {
      const info = mockPathInfo(source);
      if (!info) {
        throw {
          code: "NOT_FOUND",
          message: "The item or folder could not be found.",
          retryable: false,
        };
      }
      items.push({
        id: `mock-item-${idCounter++}-${index + 1}`,
        source: info.path,
        destination: joinPath(folderPath, info.name),
        name: info.name,
        kind: info.kind,
        status: "pending",
        bytesTotal: info.size,
        bytesDone: 0,
      });
    });
    return items;
  }
  if (request.kind === "copy" || request.kind === "move") {
    const destination = request.destination ?? "";
    request.sources.forEach((source, index) => {
      const info = mockPathInfo(source);
      const name = info?.name ?? baseName(source);
      const item = baseItem(index, source, joinPath(destination, name));
      item.name = name;
      item.kind = info?.kind ?? "file";
      item.bytesTotal = mockPathSize(source);
      items.push(item);
    });
    return items;
  }
  if (request.kind === "trash" || request.kind === "delete") {
    request.sources.forEach((source, index) => {
      const info = mockPathInfo(source);
      const item = baseItem(index, source);
      item.kind = info?.kind ?? "file";
      item.bytesTotal = mockPathSize(source);
      items.push(item);
    });
    return items;
  }
  if (request.kind === "restore" || request.kind === "deleteFromTrash") {
    request.sources.forEach((id, index) => {
      const entry = mockTrashEntry(id);
      if (!entry) {
        throw { code: "NOT_FOUND", message: "The Trash item no longer exists.", retryable: false };
      }
      items.push({
        id: `mock-item-${idCounter++}-${index}`,
        source: entry.id,
        destination: request.kind === "restore" ? entry.originalPath : undefined,
        name: entry.name,
        kind: entry.kind,
        status: "pending",
        bytesTotal: entry.size,
        bytesDone: 0,
      });
    });
    return items;
  }
  return mockTrashEntries().map((entry, index) => ({
    id: `mock-item-${idCounter++}-${index}`,
    source: entry.id,
    name: entry.name,
    kind: entry.kind,
    status: "pending" as const,
    bytesTotal: entry.size,
    bytesDone: 0,
  }));
}

function enqueue(rt: MockRuntime): void {
  queue = queue
    .then(async () => {
      if (rt.job.status === "cancelled" || rt.generation !== mockGeneration) return;
      rt.job.status = "running";
      rt.job.startedAt = nowMs();
      emitJob(rt.job);
      await executeRuntime(rt);
    })
    .catch(() => {});
  runtimes.set(rt.job.id, rt);
}

export function mockStartOperation(request: OperationRequest): OperationJob {
  validateRequest(request);
  const items = planRequest(request);
  const kind = request.kind;
  const sources = kind === "create" ? items.map((item) => item.source) : [...request.sources];
  let destination = request.destination ?? undefined;
  if ((kind === "rename" || kind === "duplicate") && items[0]?.destination) {
    destination = mockParentPath(items[0].destination);
  }
  if (kind === "compress" && items[0]?.destination) {
    destination = items[0].destination;
  }
  const undoableKinds: OperationKind[] = [
    "copy",
    "move",
    "trash",
    "restore",
    "create",
    "rename",
    "duplicate",
    "newFolderWithItems",
  ];
  const job: OperationJob = {
    id: `mock-op-${idCounter++}`,
    kind,
    origin: "user",
    status: "queued",
    sources,
    destination,
    createdAt: nowMs(),
    items,
    totalItems: items.length,
    completedItems: 0,
    skippedItems: 0,
    failedItems: 0,
    bytesTotal: items.reduce((sum, item) => sum + item.bytesTotal, 0),
    bytesDone: 0,
    bytesPerSec: 0,
    createdPaths: [],
    undoable: undoableKinds.includes(kind),
    canRetryFailed: false,
    cancelRequested: false,
    warnings: [],
    elevated: false,
  };
  redoStack = [];
  const rt: MockRuntime = {
    generation: mockGeneration,
    job,
    request,
    paused: false,
    cancelled: false,
    skipAllErrors: false,
    errors: [],
    outcomes: emptyOutcomes(),
    itemError: null,
    currentItem: null,
  };
  jobs.push(structuredClone(job));
  enqueue(rt);
  emitJob(job);
  return structuredClone(job);
}

export function mockListOperations(): OperationJob[] {
  return jobs.map((job) => structuredClone(job));
}

export function mockPauseOperation(jobId: string): OperationJob {
  const rt = runtimes.get(jobId);
  if (!rt) return mockGetJob(jobId);
  if (rt.job.status === "running") {
    rt.paused = true;
    rt.job.status = "paused";
    emitJob(rt.job);
  }
  return mockGetJob(jobId);
}

export function mockResumeOperation(jobId: string): OperationJob {
  const rt = runtimes.get(jobId);
  if (!rt) return mockGetJob(jobId);
  if (rt.job.status === "paused") {
    rt.paused = false;
    rt.job.status = "running";
    emitJob(rt.job);
  }
  return mockGetJob(jobId);
}

export function mockCancelOperation(jobId: string): OperationJob {
  const rt = runtimes.get(jobId);
  if (!rt) return mockGetJob(jobId);
  if (rt.job.status === "queued") {
    rt.cancelled = true;
    rt.job.status = "cancelled";
    rt.job.finishedAt = nowMs();
    rt.job.summary = { completed: 0, skipped: 0, failed: 0, cancelled: true, errors: [] };
    emitJob(rt.job);
    runtimes.delete(jobId);
    return mockGetJob(jobId);
  }
  rt.cancelled = true;
  rt.job.cancelRequested = true;
  if (rt.conflictResolver) {
    rt.conflictResolver({ conflictId: rt.job.pendingConflict?.id ?? "", action: "skip" });
    rt.conflictResolver = undefined;
  }
  if (rt.errorResolver) {
    rt.errorResolver({ errorId: rt.job.pendingError?.id ?? "", action: "cancel" });
    rt.errorResolver = undefined;
  }
  emitJob(rt.job);
  return mockGetJob(jobId);
}

export function mockResolveOperationConflict(
  jobId: string,
  resolution: ConflictResolution,
): OperationJob {
  const rt = runtimes.get(jobId);
  if (rt?.conflictResolver && rt.job.pendingConflict?.id === resolution.conflictId) {
    const resolver = rt.conflictResolver;
    rt.conflictResolver = undefined;
    resolver(resolution);
  }
  return mockGetJob(jobId);
}

export function mockResolveOperationError(
  jobId: string,
  resolution: ErrorResolution,
): OperationJob {
  const rt = runtimes.get(jobId);
  if (rt?.errorResolver && rt.job.pendingError?.id === resolution.errorId) {
    const resolver = rt.errorResolver;
    rt.errorResolver = undefined;
    resolver(resolution);
  }
  return mockGetJob(jobId);
}

export function mockGetJob(jobId: string): OperationJob {
  const job = jobs.find((item) => item.id === jobId);
  if (!job) {
    throw { code: "NOT_FOUND", message: "The operation no longer exists.", retryable: false };
  }
  const live = runtimes.get(jobId)?.job;
  return structuredClone(live ?? job);
}

export function mockGetOperationHistory(): HistoryState {
  const undo = undoStack[undoStack.length - 1];
  const redo = redoStack[redoStack.length - 1];
  return {
    undo: undo ? { ...undo.descriptor } : null,
    redo: redo ? { ...redo.descriptor } : null,
  };
}

function startHistoryJob(from: "undo" | "redo"): OperationJob {
  const stack = from === "undo" ? undoStack : redoStack;
  const entry = stack.pop();
  if (!entry) {
    throw {
      code: "INVALID_INPUT",
      message: from === "undo" ? "There is nothing to undo." : "There is nothing to redo.",
      retryable: false,
    };
  }
  const items: JobItem[] = entry.ops.map((op, index) => {
    if (op.type === "move") {
      const info = mockPathInfo(op.from);
      return {
        id: `mock-item-${idCounter++}-${index}`,
        source: op.from,
        destination: op.to,
        name: baseName(op.from),
        kind: info?.kind ?? "file",
        status: "pending" as const,
        bytesTotal: mockPathSize(op.from),
        bytesDone: 0,
      };
    }
    if (op.type === "trash") {
      const info = mockPathInfo(op.path);
      return {
        id: `mock-item-${idCounter++}-${index}`,
        source: op.path,
        name: baseName(op.path),
        kind: info?.kind ?? "file",
        status: "pending" as const,
        bytesTotal: mockPathSize(op.path),
        bytesDone: 0,
      };
    }
    const trashEntry = mockTrashEntry(op.trashId);
    return {
      id: `mock-item-${idCounter++}-${index}`,
      source: op.trashId,
      destination: op.destination,
      name: trashEntry?.name ?? op.trashId,
      kind: trashEntry?.kind ?? "file",
      status: "pending" as const,
      bytesTotal: trashEntry?.size ?? 0,
      bytesDone: 0,
    };
  });
  const job: OperationJob = {
    id: `mock-op-${idCounter++}`,
    kind: entry.descriptor.kind,
    origin: from,
    status: "queued",
    sources: items.map((item) => item.source),
    destination: items.find((item) => item.destination)?.destination,
    createdAt: nowMs(),
    items,
    totalItems: items.length,
    completedItems: 0,
    skippedItems: 0,
    failedItems: 0,
    bytesTotal: items.reduce((sum, item) => sum + item.bytesTotal, 0),
    bytesDone: 0,
    bytesPerSec: 0,
    createdPaths: [],
    undoable: true,
    canRetryFailed: false,
    cancelRequested: false,
    warnings: [],
    elevated: false,
  };
  const rt: MockRuntime = {
    generation: mockGeneration,
    job,
    historyOps: entry.ops,
    historyContext: { descriptor: entry.descriptor, from, original: entry },
    paused: false,
    cancelled: false,
    skipAllErrors: false,
    errors: [],
    outcomes: emptyOutcomes(),
    itemError: null,
    currentItem: null,
  };
  jobs.push(structuredClone(job));
  enqueue(rt);
  emitJob(job);
  return structuredClone(job);
}

export function mockUndoOperation(): OperationJob {
  return startHistoryJob("undo");
}

export function mockRedoOperation(): OperationJob {
  return startHistoryJob("redo");
}

export function mockRetryFailedOperation(jobId: string): OperationJob {
  const job = jobs.find((item) => item.id === jobId);
  if (!job) {
    throw { code: "NOT_FOUND", message: "The operation no longer exists.", retryable: false };
  }
  const failed = job.items.filter((item) => item.status === "failed").map((item) => item.source);
  if (failed.length === 0) {
    throw {
      code: "INVALID_INPUT",
      message: "There are no failed items to retry.",
      retryable: false,
    };
  }
  return mockStartOperation({
    kind: job.kind,
    sources: failed,
    destination: job.destination ?? null,
  });
}

export function mockRetryOperationElevated(jobId: string): OperationJob {
  const job = jobs.find((item) => item.id === jobId);
  if (!job) {
    throw { code: "NOT_FOUND", message: "The operation no longer exists.", retryable: false };
  }
  if (!["copy", "move", "delete"].includes(job.kind)) {
    throw {
      code: "INVALID_INPUT",
      message: "Administrator retry is only available for copy, move and delete operations.",
      retryable: false,
    };
  }
  const errors = (job.summary?.errors ?? []).filter((error) => error.code === "ACCESS_DENIED");
  if (errors.length === 0) {
    throw {
      code: "INVALID_INPUT",
      message: "There are no access-denied failures to retry with administrator privileges.",
      retryable: false,
    };
  }
  const sources = errors.map((error) => error.path);
  const result = mockStartOperation({
    kind: job.kind,
    sources,
    destination: job.destination ?? null,
  });
  const updated = mockGetJob(result.id);
  updated.elevated = true;
  emitJob(updated);
  return updated;
}

export function mockRemoveOperation(jobId: string): null {
  jobs = jobs.filter((job) => job.id !== jobId);
  return null;
}

export function mockListTrash(): TrashEntryInfo[] {
  return mockTrashEntries();
}

export function mockRunTrashAutoPurge(days?: number | null): number {
  if (!days || days <= 0) return 0;
  const cutoff = Date.now() - days * 86_400_000;
  let purged = 0;
  for (const entry of [...mockTrashEntries()]) {
    if (entry.deletedMs > 0 && entry.deletedMs <= cutoff) {
      mockDeleteTrashEntry(entry.id);
      purged += 1;
    }
  }
  return purged;
}

export function resetMockOperations(): void {
  mockGeneration += 1;
  for (const rt of runtimes.values()) {
    rt.cancelled = true;
    if (rt.conflictResolver) {
      rt.conflictResolver({ conflictId: rt.job.pendingConflict?.id ?? "", action: "skip" });
      rt.conflictResolver = undefined;
    }
    if (rt.errorResolver) {
      rt.errorResolver({ errorId: rt.job.pendingError?.id ?? "", action: "cancel" });
      rt.errorResolver = undefined;
    }
  }
  runtimes = new Map();
  jobs = [];
  undoStack = [];
  redoStack = [];
  idCounter = 1;
  stepDelayMs = storedStepDelay();
  nextTransferError = null;
  mockRecovery = null;
  queue = Promise.resolve();
}
