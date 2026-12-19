// Phase 12 mock backend: Nearby Transfer fake LAN session, custom actions /
// built-ins, Quick Actions v2 results and action merge helper. Used by
// Vite/browser previews, Vitest and Playwright.

import type {
  ActionResult,
  BuiltinActionInfo,
  ConvertImageRequest,
  ConvertImageResult,
  CreatePdfRequest,
  CreatePdfResult,
  CustomActionCatalog,
  CustomActionDefinition,
  DiscoveredDevice,
  FileHashResult,
  IncomingOffer,
  NearbyEvent,
  NearbyStatus,
  NearbyTransferSettings,
  QuickUndoResult,
  SenderSession,
  Settings,
  StartNearbySendRequest,
  TransferJob,
} from "./types";

function envelope(
  code: string,
  message: string,
  detail?: string,
): {
  code: string;
  message: string;
  detail?: string;
  retryable: boolean;
} {
  return { code, message, detail, retryable: false };
}

function mockIsWindows(): boolean {
  if (typeof navigator === "undefined") return true;
  return /Windows/i.test(navigator.userAgent);
}

function sep(): string {
  return mockIsWindows() ? "\\" : "/";
}

function mockHome(): string {
  return mockIsWindows() ? "C:\\Users\\Mock" : "/home/mock";
}

function defaultDestinationFor(saveTo: string): string {
  const folder =
    saveTo === "documents" ? "Documents" : saveTo === "desktop" ? "Desktop" : "Downloads";
  // `ask` falls back to Downloads as the receiver prompt's default.
  return `${mockHome()}${sep()}${folder}`;
}

let nearbyDiscoverable = false;
let nearbyDeviceName = "";
let nearbyDeviceId = "mock-device-1";
let nearbySaveTo = "downloads";
let nearbyAllowedDevices: string[] = [];
let nearbyPairingCode = "123456";
const DEFAULT_MOCK_NEARBY_DEVICES: DiscoveredDevice[] = [
  {
    deviceId: "nearby-demo",
    name: "Ravi's Laptop",
    platform: "linux",
    address: "192.168.1.42",
    port: 47824,
    protocolVersion: 1,
  },
];
let nearbyDevices: DiscoveredDevice[] = DEFAULT_MOCK_NEARBY_DEVICES.map((device) => ({
  ...device,
}));
let nearbyJobs: TransferJob[] = [];
let nearbyOffers: IncomingOffer[] = [];
let nearbySessionCounter = 1;
let nearbyPendingSenders = new Map<
  string,
  { session: SenderSession; request: StartNearbySendRequest }
>();
let nearbySentRequests: StartNearbySendRequest[] = [];
let nearbyActionInvocations: { actionId: string; paths: string[] }[] = [];
let nearbyVscodeAvailable = false;
let nearbyQuickActionCounter = 1;
let quickActionRequests: {
  kind: "createPdf" | "convertImage" | "undoQuickAction";
  request: Record<string, unknown>;
}[] = [];

function dispatchNearbyEvent(event: NearbyEvent): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("kestrel-nearby-event", { detail: event }));
  }
}

function cloneJob(job: TransferJob): TransferJob {
  return { ...job };
}

function upsertNearbyJob(job: TransferJob, emit = true): void {
  const index = nearbyJobs.findIndex((item) => item.id === job.id);
  if (index >= 0) nearbyJobs[index] = cloneJob(job);
  else nearbyJobs = [cloneJob(job), ...nearbyJobs];
  if (emit) dispatchNearbyEvent({ kind: "jobUpdated", job: cloneJob(job) });
}

function updateNearbyJob(
  jobId: string,
  update: (job: TransferJob) => void,
  emit = true,
): TransferJob {
  const job = nearbyJobs.find((item) => item.id === jobId);
  if (!job) throw envelope("NOT_FOUND", "That Nearby Transfer job could not be found.");
  update(job);
  job.updatedMs = Date.now();
  if (emit) dispatchNearbyEvent({ kind: "jobUpdated", job: cloneJob(job) });
  else nearbyJobs[nearbyJobs.findIndex((item) => item.id === jobId)] = cloneJob(job);
  return cloneJob(job);
}

function completeJobLater(jobId: string): void {
  const timer = setTimeout(() => {
    const job = nearbyJobs.find((item) => item.id === jobId);
    if (!job || job.status === "cancelled" || job.status === "failed") return;
    if (job.paused) {
      completeJobLater(jobId);
      return;
    }
    updateNearbyJob(jobId, (current) => {
      current.status = "completed";
      current.phase = "done";
      current.transferredBytes = current.totalBytes;
      current.completedItems = current.totalItems;
      current.currentItem = null;
      current.paused = false;
    });
  }, 35);
  if (typeof timer === "object" && timer && "unref" in timer) {
    (timer as unknown as { unref?: () => void }).unref?.();
  }
}

export function resetMockPhase12State(): void {
  nearbyDiscoverable = false;
  nearbyDeviceName = "";
  nearbyDeviceId = "mock-device-1";
  nearbySaveTo = "downloads";
  nearbyAllowedDevices = [];
  nearbyPairingCode = "123456";
  nearbyDevices = DEFAULT_MOCK_NEARBY_DEVICES.map((device) => ({ ...device }));
  nearbyJobs = [];
  nearbyOffers = [];
  nearbySessionCounter = 1;
  nearbyPendingSenders = new Map();
  nearbySentRequests = [];
  nearbyActionInvocations = [];
  nearbyVscodeAvailable = false;
  nearbyQuickActionCounter = 1;
  quickActionRequests = [];
}

export function mockGetQuickActionRequests(): typeof quickActionRequests {
  return quickActionRequests.map((entry) => ({
    kind: entry.kind,
    request: { ...entry.request },
  }));
}

export function mockConfigureNearby(settings: NearbyTransferSettings): void {
  nearbyDiscoverable = settings.discoverable;
  nearbyDeviceName = settings.deviceName;
  nearbyDeviceId = settings.deviceId || "mock-device-1";
  nearbySaveTo = settings.saveTo;
  nearbyAllowedDevices = [...settings.allowedDevices];
}

export function mockSetNearbyDevices(devices: DiscoveredDevice[]): void {
  nearbyDevices = devices.map((device) => ({ ...device }));
}

export function mockSetNearbyPairingCode(code: string): void {
  nearbyPairingCode = code;
}

export function mockSetVscodeAvailable(available: boolean): void {
  nearbyVscodeAvailable = available;
}

export function mockGetNearbySentRequests(): StartNearbySendRequest[] {
  return nearbySentRequests.map((request) => ({
    ...request,
    target: { ...request.target },
    paths: [...request.paths],
  }));
}

export function mockGetActionInvocations(): { actionId: string; paths: string[] }[] {
  return nearbyActionInvocations.map((invocation) => ({
    actionId: invocation.actionId,
    paths: [...invocation.paths],
  }));
}

export function mockEmitNearbyEvent(event: NearbyEvent): void {
  if (event.kind === "incomingOffer") {
    const offer = event.offer;
    if (!nearbyOffers.some((item) => item.pairingId === offer.pairingId)) {
      nearbyOffers = [...nearbyOffers, offer];
    }
    const job: TransferJob = {
      id: offer.pairingId,
      direction: "receive",
      peerDeviceId: offer.senderDeviceId,
      peerName: offer.senderName,
      status: "waiting",
      phase: "offer",
      totalBytes: offer.totalBytes,
      transferredBytes: 0,
      totalItems: offer.itemCount,
      completedItems: 0,
      currentItem: null,
      destination: offer.defaultDestination,
      error: null,
      errorCode: null,
      paused: false,
      createdMs: offer.createdMs || Date.now(),
      updatedMs: Date.now(),
    };
    upsertNearbyJob(job, false);
  }
  if (event.kind === "incomingResolved") {
    nearbyOffers = nearbyOffers.filter((offer) => offer.pairingId !== event.pairingId);
  }
  if (event.kind === "jobUpdated") {
    upsertNearbyJob(event.job, false);
  }
  dispatchNearbyEvent(event);
}

export function mockGetNearbyStatus(): NearbyStatus {
  return {
    deviceId: nearbyDeviceId,
    deviceName: nearbyDeviceName || (mockIsWindows() ? "Mock PC" : "Mock Linux PC"),
    discoverable: nearbyDiscoverable,
    pairingCode: nearbyPairingCode,
    discoveryPort: 47823,
    transferPort: 47824,
    defaultDestination: defaultDestinationFor(nearbySaveTo),
    allowedDeviceIds: [...nearbyAllowedDevices],
  };
}

export function mockDiscoverNearbyDevices(): DiscoveredDevice[] {
  return nearbyDevices.map((device) => ({ ...device }));
}

export function mockStartNearbySend(request: StartNearbySendRequest): SenderSession {
  if (!request.paths || request.paths.length === 0) {
    throw envelope("INVALID_INPUT", "Select at least one file or folder to send.");
  }
  if (request.target.deviceId === nearbyDeviceId) {
    throw envelope("INVALID_INPUT", "You cannot send files to this device.");
  }
  if (request.target.protocolVersion !== 1) {
    throw envelope(
      "PROTOCOL_MISMATCH",
      "The other device uses an incompatible Nearby Transfer version.",
    );
  }
  const id = `nearby-send-${nearbySessionCounter++}`;
  const session: SenderSession = {
    id,
    receiverDeviceId: request.target.deviceId,
    receiverName: request.target.name,
    receiverPlatform: request.target.platform,
    itemCount: request.paths.length,
    totalBytes: request.paths.length * 16 * 1024,
    createdMs: Date.now(),
  };
  nearbyPendingSenders.set(id, { session, request });
  nearbySentRequests.push({
    target: { ...request.target },
    paths: [...request.paths],
  });
  upsertNearbyJob(
    {
      id,
      direction: "send",
      peerDeviceId: request.target.deviceId,
      peerName: request.target.name,
      status: "waiting",
      phase: "pairing",
      totalBytes: session.totalBytes,
      transferredBytes: 0,
      totalItems: session.itemCount,
      completedItems: 0,
      currentItem: null,
      destination: null,
      error: null,
      errorCode: null,
      paused: false,
      createdMs: session.createdMs,
      updatedMs: Date.now(),
    },
    true,
  );
  return session;
}

export function mockConfirmNearbyPairing(sessionId: string, code: string): null {
  const pending = nearbyPendingSenders.get(sessionId);
  if (!pending) {
    throw envelope("NOT_FOUND", "That Nearby Transfer pairing session is no longer active.");
  }
  const digits = code.replace(/\D/g, "");
  if (digits.length !== 6) {
    throw envelope("PAIRING_FAILED", "Enter the 6-digit code displayed on the receiving device.");
  }
  nearbyPendingSenders.delete(sessionId);
  if (digits !== nearbyPairingCode) {
    updateNearbyJob(sessionId, (job) => {
      job.status = "failed";
      job.phase = "failed";
      job.error = "The pairing code did not match the code shown on the receiver.";
      job.errorCode = "PAIRING_FAILED";
    });
    throw envelope(
      "PAIRING_FAILED",
      "The pairing code did not match the code shown on the receiver.",
    );
  }
  updateNearbyJob(sessionId, (job) => {
    job.status = "transferring";
    job.phase = "sending";
    job.paused = false;
  });
  completeJobLater(sessionId);
  return null;
}

export function mockRespondNearbyOffer(
  pairingId: string,
  accept: boolean,
  destination: string | null | undefined,
  alwaysAllow: boolean | null | undefined,
  senderDeviceId: string | null | undefined,
): null {
  const offer = nearbyOffers.find((item) => item.pairingId === pairingId);
  const existing = nearbyJobs.find((item) => item.id === pairingId);
  if (!existing && !offer) {
    throw envelope("NOT_FOUND", "That incoming Nearby Transfer request is no longer waiting.");
  }
  if (offer) {
    nearbyOffers = nearbyOffers.filter((item) => item.pairingId !== pairingId);
  }
  if (accept) {
    if (alwaysAllow && senderDeviceId) {
      if (!nearbyAllowedDevices.includes(senderDeviceId)) {
        nearbyAllowedDevices.push(senderDeviceId);
      }
    }
    const job =
      existing ??
      ({
        id: pairingId,
        direction: "receive",
        peerDeviceId: offer?.senderDeviceId ?? "unknown",
        peerName: offer?.senderName ?? "Nearby device",
        status: "waiting",
        phase: "offer",
        totalBytes: offer?.totalBytes ?? 0,
        transferredBytes: 0,
        totalItems: offer?.itemCount ?? 0,
        completedItems: 0,
        currentItem: null,
        destination: offer?.defaultDestination ?? null,
        error: null,
        errorCode: null,
        paused: false,
        createdMs: Date.now(),
        updatedMs: Date.now(),
      } satisfies TransferJob);
    if (!existing) upsertNearbyJob(job, false);
    updateNearbyJob(pairingId, (current) => {
      current.status = "transferring";
      current.phase = "receiving";
      current.destination = destination || current.destination || offer?.defaultDestination || null;
    });
    completeJobLater(pairingId);
  } else {
    if (existing) {
      updateNearbyJob(pairingId, (current) => {
        current.status = "declined";
        current.phase = "declined";
        current.error = "The incoming transfer was declined.";
        current.errorCode = "DECLINED";
      });
    }
  }
  dispatchNearbyEvent({ kind: "incomingResolved", pairingId });
  return null;
}

export function mockCancelNearbyTransfer(jobId: string): null {
  const job = nearbyJobs.find((item) => item.id === jobId);
  if (!job) throw envelope("NOT_FOUND", "That Nearby Transfer job could not be found.");
  if (["completed", "failed", "cancelled", "declined"].includes(job.status)) {
    throw envelope("INVALID_INPUT", "The Nearby Transfer job has already finished.");
  }
  nearbyPendingSenders.delete(jobId);
  updateNearbyJob(jobId, (current) => {
    current.status = "cancelled";
    current.phase = "cancelled";
    current.error = "The transfer was cancelled.";
    current.errorCode = "CANCELLED";
    current.paused = false;
  });
  return null;
}

export function mockPauseNearbyTransfer(jobId: string, paused: boolean): null {
  const job = nearbyJobs.find((item) => item.id === jobId);
  if (!job) throw envelope("NOT_FOUND", "That Nearby Transfer job could not be found.");
  if (!["transferring", "paused"].includes(job.status)) {
    throw envelope("INVALID_INPUT", "Only an active transfer can be paused or resumed.");
  }
  updateNearbyJob(jobId, (current) => {
    current.paused = paused;
    if (paused) {
      current.status = "paused";
    } else {
      current.status = "transferring";
      current.phase = "transferring";
    }
  });
  if (!paused) {
    completeJobLater(jobId);
  }
  return null;
}

export function mockListNearbyTransfers(): TransferJob[] {
  return nearbyJobs
    .map(cloneJob)
    .sort((a, b) => b.createdMs - a.createdMs || a.id.localeCompare(b.id));
}

export function mockListCustomActions(settings: Settings): CustomActionCatalog {
  const builtins: BuiltinActionInfo[] = [
    {
      id: "builtin:open-terminal",
      name: "Open in Terminal",
      description:
        "Open the selected folder (or the folder containing the selected file) in your terminal.",
      available: true,
      unavailableReason: null,
    },
    {
      id: "builtin:open-vscode",
      name: "Open in VS Code",
      description: "Open the selection with Visual Studio Code when the code CLI is detected.",
      available: nearbyVscodeAvailable,
      unavailableReason: nearbyVscodeAvailable
        ? null
        : "Visual Studio Code (code command) was not detected on this computer.",
    },
    {
      id: "builtin:sha256",
      name: "Calculate SHA-256",
      description: "Calculate SHA-256 checksums for the selected files without modifying them.",
      available: true,
      unavailableReason: null,
    },
  ];
  return {
    actions: settings.actions.customActions.map((action) => ({
      ...action,
      args: [...action.args],
    })),
    builtins,
  };
}

function mockHash(path: string): FileHashResult {
  const name = path.split(/[\\/]/).pop() || path;
  let hash = 2166136261;
  for (const ch of path) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const chunk = hash.toString(16).padStart(8, "0");
  return {
    path,
    name,
    sha256: chunk.repeat(8).slice(0, 64),
    size: Math.max(1, name.length * 13),
  };
}

export function mockRunCustomAction(
  actionId: string,
  paths: string[],
  settings: Settings,
): ActionResult {
  if (!actionId.trim()) throw envelope("INVALID_INPUT", "An action id is required.");
  if (!paths || paths.length === 0) {
    throw envelope("INVALID_INPUT", "Select at least one item before running an action.");
  }
  if (actionId === "builtin:open-terminal") {
    nearbyActionInvocations.push({ actionId, paths: [...paths] });
    return {
      actionId,
      actionName: "Open in Terminal",
      kind: "terminal",
      launched: 1,
      message: "Opened in Terminal.",
      hashes: [],
    };
  }
  if (actionId === "builtin:open-vscode") {
    if (!nearbyVscodeAvailable) {
      throw envelope(
        "PROVIDER_UNSUPPORTED",
        "Visual Studio Code (code command) was not detected on this computer.",
      );
    }
    nearbyActionInvocations.push({ actionId, paths: [...paths] });
    return {
      actionId,
      actionName: "Open in VS Code",
      kind: "vscode",
      launched: 1,
      message: "Opened in Visual Studio Code.",
      hashes: [],
    };
  }
  if (actionId === "builtin:sha256") {
    const hashes = paths.map(mockHash);
    nearbyActionInvocations.push({ actionId, paths: [...paths] });
    return {
      actionId,
      actionName: "Calculate SHA-256",
      kind: "hashes",
      launched: 0,
      message: `Calculated SHA-256 for ${hashes.length} file(s).`,
      hashes,
    };
  }
  const action = settings.actions.customActions.find((item) => item.id === actionId);
  if (!action) throw envelope("NOT_FOUND", "That custom action no longer exists.");
  nearbyActionInvocations.push({ actionId, paths: [...paths] });
  const perItem =
    action.args.some((arg) => arg.includes("{path}")) || action.workingDirectory.includes("{path}");
  const launched = perItem ? paths.length : 1;
  return {
    actionId,
    actionName: action.name,
    kind: "launched",
    launched,
    message: null,
    hashes: [],
  };
}

export function mockMergeCustomActionDefinitions(
  existing: CustomActionDefinition[],
  incoming: CustomActionDefinition[],
): { actions: CustomActionDefinition[]; imported: number; skipped: number } {
  const actions = existing.map((action) => ({ ...action, args: [...action.args] }));
  const seen = new Set(actions.map((action) => action.id));
  let imported = 0;
  let skipped = 0;
  for (const candidate of incoming) {
    const valid =
      typeof candidate?.id === "string" &&
      /^[A-Za-z0-9._-]{1,80}$/.test(candidate.id) &&
      typeof candidate?.name === "string" &&
      candidate.name.trim().length > 0 &&
      typeof candidate?.command === "string" &&
      candidate.command.trim().length > 0 &&
      Array.isArray(candidate?.args);
    if (!valid || seen.has(candidate.id)) {
      skipped += 1;
      continue;
    }
    seen.add(candidate.id);
    actions.push({
      ...candidate,
      args: [...candidate.args],
      workingDirectory: candidate.workingDirectory ?? "",
      openTerminal: Boolean(candidate.openTerminal),
      runHidden: Boolean(candidate.runHidden),
      confirmBeforeRun: Boolean(candidate.confirmBeforeRun),
      shellMode: Boolean(candidate.shellMode),
    });
    imported += 1;
  }
  return { actions, imported, skipped };
}

export function mockCreatePdfFromImages(request: CreatePdfRequest): CreatePdfResult {
  quickActionRequests.push({
    kind: "createPdf",
    request: { ...request, imagePaths: [...(request.imagePaths ?? [])] },
  });
  if (!request.imagePaths || request.imagePaths.length === 0) {
    throw envelope("INVALID_INPUT", "Select at least one image to create a PDF.");
  }
  if (!request.outputDir?.trim()) {
    throw envelope("INVALID_INPUT", "An output folder is required.");
  }
  const single = request.imagePaths.length === 1;
  const first = request.imagePaths[0] ?? "Image";
  const stem = single ? (first.split(/[\\/]/).pop() ?? "Image").replace(/\.[^.]+$/, "") : "Images";
  const requested = (request.name ?? stem).replace(/\.pdf$/i, "").trim() || "Images";
  const dir = request.outputDir.replace(/[\\/]$/, "");
  return {
    path: `${dir}${sep()}${requested}.pdf`,
    pages: request.imagePaths.length,
    bytesWritten: request.imagePaths.length * 1024 + 512,
    pageSize: request.pageSize ?? "fit",
  };
}

export function mockConvertImage(request: ConvertImageRequest): ConvertImageResult {
  quickActionRequests.push({ kind: "convertImage", request: { ...request } });
  if (!request.inputPath?.trim()) {
    throw envelope("INVALID_INPUT", "An image path is required.");
  }
  const format = request.format.toLowerCase();
  if (!["png", "jpeg", "jpg", "webp"].includes(format)) {
    throw envelope("INVALID_INPUT", "Target format must be png, jpeg or webp.");
  }
  const normalized = format === "jpg" ? "jpeg" : format;
  const ext = normalized === "jpeg" ? "jpg" : normalized;
  const mode = request.mode ?? "copy";
  if (mode !== "copy" && mode !== "replace") {
    throw envelope("INVALID_INPUT", "Mode must be copy or replace.");
  }
  const parts = request.inputPath.split(/[\\/]/);
  const fileName = parts.pop() ?? "image";
  const dir = parts.join(sep());
  const stem = fileName.replace(/\.[^.]+$/, "") || "image";
  const copyPath = `${dir}${dir ? sep() : ""}${stem} - Converted.${ext}`;
  const undoId = mode === "replace" ? `mock-quick-undo-${nearbyQuickActionCounter++}` : null;
  return {
    path: mode === "replace" ? request.inputPath : copyPath,
    originalPath: request.inputPath,
    format: normalized,
    width: 640,
    height: 480,
    bytesWritten: 2048,
    mode,
    undoId,
  };
}

export function mockUndoQuickAction(undoId: string): QuickUndoResult {
  quickActionRequests.push({ kind: "undoQuickAction", request: { undoId } });
  if (!undoId) throw envelope("INVALID_INPUT", "Invalid quick action undo id.");
  return {
    path: `${mockHome()}${sep()}restored-image`,
    bytesWritten: 2048,
  };
}
