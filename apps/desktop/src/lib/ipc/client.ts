import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  ActionResult,
  AdvancedActionResult,
  AppInfo,
  ArchiveListResult,
  ArchiveParentInfo,
  BatchRenamePlan,
  BatchRenameRequest,
  BatchRenameResult,
  BrowserBootstrap,
  ChecksumEntry,
  ChecksumManifestResult,
  ChecksumVerifyResult,
  ChildFolder,
  CliOpenRequest,
  ClipboardPayload,
  CloudFileStatus,
  CloudProviderAction,
  CloudRoot,
  CommandMap,
  CompressScanResult,
  ComputerOverview,
  ConflictResolution,
  ConvertImageRequest,
  ConvertImageResult,
  CreateLinkRequest,
  CreatePdfRequest,
  CreatePdfResult,
  CustomActionCatalog,
  CustomActionImportResult,
  DefaultFileManagerStatus,
  DesktopEntryStatus,
  DiagnosticsResult,
  DirBatchEvent,
  DirEntryBatchEvent,
  DiscoveredDevice,
  DiskUsageReport,
  DiskUsageRequest,
  DriveInfo,
  DriveToolInfo,
  DuplicateReport,
  DuplicateRequest,
  EditorInfo,
  ErrorEnvelope,
  ErrorResolution,
  ExternalIndexConnector,
  ExternalIndexResult,
  ExtractedMetadata,
  ExtractPdfPagesRequest,
  FavoriteItem,
  FileAttributesInfo,
  FileAttributesPatch,
  FilePropertiesInfo,
  FolderCompareRequest,
  FolderComparison,
  FolderCustomization,
  FolderStructureResult,
  FolderSyncRequest,
  FolderSyncResult,
  FolderViewPrefs,
  FrontendErrorReport,
  GalleryRequest,
  GalleryResponse,
  GallerySource,
  HelperResponse,
  HelperVolumeSelector,
  HistoryState,
  IconImage,
  IconOverlay,
  ImageTransformRequest,
  IncomingDecision,
  IndexStatus,
  JoinFilesRequest,
  JoinResult,
  LibraryInfo,
  LinkItem,
  LinkTargetEntry,
  MarkPdfRequest,
  MediaConvertRequest,
  MediaToolsStatus,
  MediaTrimRequest,
  MergePdfRequest,
  MountInfo,
  NearbyStatus,
  NetworkConnection,
  NetworkConnectionRequest,
  NetworkDiscovery,
  NewTemplate,
  OpenEditorResult,
  OpenedVolume,
  OpenTerminalResult,
  OpenVolumeResponse,
  OpenWithApp,
  OperationJob,
  OperationRecoveryInfo,
  OperationRequest,
  PdfOpResult,
  PlatformCapabilities,
  PluginActionResult,
  PluginCatalog,
  PluginInfo,
  PluginProviderResult,
  PortableDeviceInfo,
  PowerUndoRecord,
  PowerUndoResult,
  PreviewCacheClearSummary,
  PreviewCacheStatus,
  PreviewDocument,
  QuickUndoResult,
  RecentDocument,
  RecentItem,
  RecentSearch,
  RecentServer,
  RootInfo,
  RotateDirection,
  RotateImageResult,
  RotateMode,
  RotateUndoResult,
  SavedSearchInput,
  SavedSearchTransferResult,
  SaveImageDataRequest,
  SearchRequest,
  SearchResponse,
  SecureDeleteResult,
  SenderSession,
  Settings,
  SettingsTransferResult,
  ShareResult,
  ShellExtensionStatus,
  ShellMenuResponse,
  ShellVerb,
  SmartFolder,
  SmartFolderImportResult,
  SplitFileRequest,
  SplitPdfRequest,
  SplitResult,
  StagedVolumeEntry,
  StreamSummary,
  SystemAppearance,
  TabLocation,
  TaggedItemInfo,
  TagMutationResult,
  TagRecord,
  TagTransferResult,
  TerminalInfo,
  ThumbnailRequest,
  TransferJob,
  TrashEntryInfo,
  UpdateCheckResult,
  UpdateDownloadResult,
  VcsContext,
  VolumeDeviceList,
  VolumeHelperStatus,
  VolumeImageScan,
  WindowSession,
  WslDiscovery,
  WslPath,
} from "./types";

/** Error wrapper carrying the stable backend envelope. */
export class IpcError extends Error {
  readonly envelope: ErrorEnvelope;
  constructor(envelope: ErrorEnvelope) {
    super(envelope.message);
    this.name = "IpcError";
    this.envelope = envelope;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

type MockModule = typeof import("./mock");

let mockModule: MockModule | null = null;
let mockModulePromise: Promise<MockModule> | null = null;

/** Loads the browser/test IPC backend on demand (never in the Tauri app). */
function loadMockModule(): Promise<MockModule> {
  if (!mockModulePromise) {
    mockModulePromise = import("./mock").then((module) => {
      mockModule = module;
      return module;
    });
  }
  return mockModulePromise;
}

export function toErrorEnvelope(error: unknown): ErrorEnvelope {
  if (error instanceof IpcError) return error.envelope;
  if (error && typeof error === "object") {
    const candidate = error as Partial<ErrorEnvelope> & { message?: unknown; code?: unknown };
    if (typeof candidate.code === "string" && typeof candidate.message === "string") {
      return {
        code: candidate.code,
        message: candidate.message,
        detail: typeof candidate.detail === "string" ? candidate.detail : undefined,
        retryable: candidate.retryable === true,
        location: typeof candidate.location === "string" ? candidate.location : undefined,
      };
    }
    if (typeof candidate.message === "string") {
      return {
        code: "INTERNAL",
        message: "An unexpected error occurred.",
        detail: candidate.message,
        retryable: false,
      };
    }
  }
  return {
    code: "INTERNAL",
    message: "An unexpected error occurred.",
    detail: typeof error === "string" ? error : String(error),
    retryable: false,
  };
}

const errorReportTimestamps = new Map<string, number>();
const ERROR_REPORT_WINDOW_MS = 5_000;
const MAX_ERROR_REPORTS_TRACKED = 200;

function clipText(value: string | null | undefined, limit: number): string | undefined {
  if (!value) return undefined;
  const text = String(value);
  return text.length > limit ? `${text.slice(0, limit)}…[truncated]` : text;
}

/**
 * Sends a frontend/UI error to the backend log (`kestrel.log` and
 * `ui-errors.log`). Best-effort, deduplicated and never throws so it is safe
 * to call from error handlers and IPC failures.
 */
export function sendClientError(input: FrontendErrorReport): void {
  try {
    const key = `${input.source}:${input.message}:${input.context ?? ""}`.slice(0, 300);
    const now = Date.now();
    const last = errorReportTimestamps.get(key);
    if (last !== undefined && now - last < ERROR_REPORT_WINDOW_MS) return;
    if (errorReportTimestamps.size >= MAX_ERROR_REPORTS_TRACKED) {
      for (const [k, ts] of errorReportTimestamps) {
        if (now - ts > ERROR_REPORT_WINDOW_MS) errorReportTimestamps.delete(k);
      }
      if (errorReportTimestamps.size >= MAX_ERROR_REPORTS_TRACKED) {
        const oldest = errorReportTimestamps.keys().next().value;
        if (oldest !== undefined) errorReportTimestamps.delete(oldest);
      }
    }
    errorReportTimestamps.set(key, now);
    const report: FrontendErrorReport = {
      source: clipText(input.source, 120) ?? "unknown",
      message: clipText(input.message, 4000) ?? "Unknown error",
      detail: clipText(input.detail, 8000),
      stack: clipText(input.stack, 8000),
      componentStack: clipText(input.componentStack, 8000),
      context: clipText(input.context, 2000),
    };
    const args = { report };
    let pending: Promise<unknown>;
    if (isTauriRuntime()) {
      pending = invoke("log_frontend_error", args);
    } else if (mockModule) {
      pending = mockModule.mockInvoke("log_frontend_error", args);
    } else {
      pending = loadMockModule().then((mock) => mock.mockInvoke("log_frontend_error", args));
    }
    void Promise.resolve(pending).catch(() => {
      // Logging must never cascade into another error.
    });
  } catch {
    // Ignore logging failures.
  }
}

/** Low-level typed command invocation with envelope normalization. */
export async function invokeCommand<K extends keyof CommandMap>(
  command: K,
  args: CommandMap[K]["args"],
): Promise<CommandMap[K]["result"]> {
  try {
    if (isTauriRuntime()) {
      return (await invoke(
        command,
        args as Record<string, unknown> | undefined,
      )) as CommandMap[K]["result"];
    }
    const mock = mockModule ?? (await loadMockModule());
    return (await mock.mockInvoke(
      command,
      args as Record<string, unknown> | undefined,
    )) as CommandMap[K]["result"];
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    if (command !== "log_frontend_error" && envelope.code !== "CANCELLED") {
      sendClientError({
        source: "ipc",
        message: `${String(command)}: ${envelope.message}`,
        detail: envelope.detail,
        context: `code=${envelope.code}${envelope.location ? ` location=${envelope.location}` : ""}`,
      });
    }
    throw new IpcError(envelope);
  }
}

export interface StreamDirectoryInput {
  path: string;
  requestId: string;
  batchSize: number;
  onBatch: (event: DirBatchEvent) => void;
}

/** High-level domain API used by stores and views. */
export const api = {
  getAppInfo(): Promise<AppInfo> {
    return invokeCommand("get_app_info", undefined);
  },
  getSettings(): Promise<Settings> {
    return invokeCommand("get_settings", undefined);
  },
  updateSettings(settings: Settings): Promise<Settings> {
    return invokeCommand("update_settings", { settings });
  },
  resetSettings(section?: string | null): Promise<Settings> {
    return invokeCommand("reset_settings", { section: section ?? null });
  },
  exportDiagnostics(): Promise<DiagnosticsResult> {
    return invokeCommand("export_diagnostics_command", undefined);
  },
  // ---- Release-readiness: About, links, logs and updates --------------------
  openExternalUrl(url: string): Promise<null> {
    return invokeCommand("open_external_url", { url });
  },
  openLogsFolder(): Promise<null> {
    return invokeCommand("open_logs_folder", undefined);
  },
  logFrontendError(report: FrontendErrorReport): Promise<null> {
    return invokeCommand("log_frontend_error", { report });
  },
  checkForUpdate(): Promise<UpdateCheckResult> {
    return invokeCommand("check_for_update", undefined);
  },
  downloadUpdate(): Promise<UpdateDownloadResult> {
    return invokeCommand("download_update", undefined);
  },
  installUpdate(path: string): Promise<null> {
    return invokeCommand("install_update", { path });
  },
  openStoreUpdates(): Promise<null> {
    return invokeCommand("open_store_updates", undefined);
  },
  spikeExtractIcon(path: string, size: number): Promise<IconImage> {
    return invokeCommand("spike_extract_icon", { path, size });
  },
  spikeListContextMenu(paths: string[], backgroundDir?: string | null): Promise<ShellVerb[]> {
    return invokeCommand("spike_list_context_menu", {
      paths,
      backgroundDir: backgroundDir ?? null,
    });
  },
  spikeInvokeContextMenu(
    paths: string[],
    commandId: number,
    backgroundDir?: string | null,
  ): Promise<null> {
    return invokeCommand("spike_invoke_context_menu", {
      paths,
      backgroundDir: backgroundDir ?? null,
      commandId,
    });
  },
  spikeStartDragOut(paths: string[]): Promise<string> {
    return invokeCommand("spike_start_drag_out", { paths });
  },
  // ---- Phase 4 clipboard / drag bridge ------------------------------------
  startDragOut(paths: string[], allowMove = false): Promise<string> {
    return invokeCommand("start_drag_out", { paths, allowMove });
  },
  getClipboardFiles(): Promise<ClipboardPayload> {
    return invokeCommand("get_clipboard_files", undefined);
  },
  setClipboardFiles(payload: ClipboardPayload): Promise<null> {
    return invokeCommand("set_clipboard_files", { payload });
  },
  getVolumeKey(path: string): Promise<string> {
    return invokeCommand("get_volume_key", { path });
  },
  // ---- Phase 2 browser API ------------------------------------------------
  getBrowserBootstrap(windowLabel: string): Promise<BrowserBootstrap> {
    return invokeCommand("get_browser_bootstrap", { windowLabel });
  },
  getBrowserRoots(): Promise<RootInfo[]> {
    return invokeCommand("get_browser_roots", undefined);
  },
  /** Read-only Git context for a local folder (branch, operation, conflicts). */
  getVcsContext(path: string): Promise<VcsContext | null> {
    return invokeCommand("get_vcs_context", { path });
  },
  resolvePathInput(input: string): Promise<TabLocation> {
    return invokeCommand("resolve_path_input", { input });
  },
  localParentLocation(location: TabLocation): Promise<TabLocation | null> {
    return invokeCommand("local_parent_location", { location });
  },
  async listDirectoryStream(input: {
    path: string;
    requestId: string;
    batchSize: number;
    onBatch: (event: DirEntryBatchEvent) => void;
  }): Promise<StreamSummary> {
    if (!isTauriRuntime()) {
      const mock = mockModule ?? (await loadMockModule());
      return mock.mockStreamEntries(input);
    }
    const channel = new Channel<DirEntryBatchEvent>();
    // Tauri 2.13 delivers channel payloads larger than 8 KiB through an async
    // fetch plugin call, which can resolve after the command itself returns.
    // Wait for the final batch so callers (which clear their request id when the
    // invoke resolves) do not drop entries from folders with many items.
    let sawFinalBatch = false;
    let resolveFinalBatch: (() => void) | null = null;
    const finalBatch = new Promise<void>((resolve) => {
      resolveFinalBatch = resolve;
    });
    channel.onmessage = (event) => {
      if (event.isFinal) sawFinalBatch = true;
      input.onBatch(event);
      if (event.isFinal) resolveFinalBatch?.();
    };
    try {
      const summary = (await invoke("list_directory_stream", {
        requestId: input.requestId,
        path: input.path,
        batchSize: input.batchSize,
        onBatch: channel,
      })) as StreamSummary;
      if (summary.items > 0 && !summary.cancelled && !sawFinalBatch) {
        await Promise.race([
          finalBatch,
          new Promise<void>((resolve) => {
            setTimeout(resolve, 10000);
          }),
        ]);
      }
      return summary;
    } catch (error) {
      throw new IpcError(toErrorEnvelope(error));
    }
  },
  async cancelStream(requestId: string): Promise<boolean> {
    if (!isTauriRuntime()) {
      const mock = mockModule ?? (await loadMockModule());
      return mock.mockCancelEntryStream(requestId);
    }
    try {
      return (await invoke("cancel_stream", { requestId })) as boolean;
    } catch (error) {
      throw new IpcError(toErrorEnvelope(error));
    }
  },
  listChildFolders(path: string, showHidden: boolean): Promise<ChildFolder[]> {
    return invokeCommand("list_child_folders", { path, showHidden });
  },
  openItem(path: string): Promise<null> {
    return invokeCommand("open_item", { path });
  },
  getFavorites(): Promise<FavoriteItem[]> {
    return invokeCommand("get_favorites", undefined);
  },
  setFavorites(items: FavoriteItem[]): Promise<FavoriteItem[]> {
    return invokeCommand("set_favorites", { items });
  },
  getRecents(): Promise<RecentItem[]> {
    return invokeCommand("get_recents", undefined);
  },
  recordRecent(kind: string, path: string, name: string): Promise<RecentItem[]> {
    return invokeCommand("record_recent", { kind, path, name });
  },
  removeRecent(path: string): Promise<RecentItem[]> {
    return invokeCommand("remove_recent", { path });
  },
  clearRecents(): Promise<RecentItem[]> {
    return invokeCommand("clear_recents", undefined);
  },
  async setWatchedPaths(windowLabel: string, paths: string[]): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await invoke("set_watched_paths", { windowLabel, paths });
    } catch (error) {
      console.warn("set_watched_paths failed", toErrorEnvelope(error));
    }
  },
  createKestrelWindow(location?: TabLocation | null): Promise<string> {
    return invokeCommand("create_kestrel_window", { location: location ?? null });
  },
  saveWindowSession(windowLabel: string, session: WindowSession): Promise<null> {
    return invokeCommand("save_window_session", { windowLabel, session });
  },
  closeWindowSession(): Promise<null> {
    return invokeCommand("close_window_session", undefined);
  },
  mergeAllWindows(keepLabel: string): Promise<WindowSession> {
    return invokeCommand("merge_all_windows", { keepLabel });
  },
  takeCliRequest(): Promise<CliOpenRequest | null> {
    return invokeCommand("take_cli_request", undefined);
  },
  // ---- Phase 3 — views, icons, thumbnails, view memory ---------------------
  getNativeIcons(paths: string[], size: number): Promise<Record<string, string>> {
    return invokeCommand("get_native_icons", { paths, size });
  },
  getThumbnails(requests: ThumbnailRequest[]): Promise<Record<string, string>> {
    return invokeCommand("get_thumbnails", { requests });
  },
  // ---- Phase 7 — previews, cache management and quick image actions -------
  getPreview(requestId: string, path: string): Promise<PreviewDocument> {
    return invokeCommand("get_preview", { requestId, path });
  },
  cancelPreview(requestId: string): Promise<boolean> {
    return invokeCommand("cancel_preview", { requestId });
  },
  getPreviewCacheInfo(): Promise<PreviewCacheStatus> {
    return invokeCommand("get_preview_cache_info", undefined);
  },
  clearPreviewCache(): Promise<PreviewCacheClearSummary> {
    return invokeCommand("clear_preview_cache", undefined);
  },
  rotateImage(
    path: string,
    direction: RotateDirection,
    mode: RotateMode = "overwrite",
  ): Promise<RotateImageResult> {
    return invokeCommand("rotate_image", { path, direction, mode });
  },
  undoRotateImage(undoId: string): Promise<RotateUndoResult> {
    return invokeCommand("undo_rotate_image", { undoId });
  },
  getViewMemory(provider: string, path: string): Promise<FolderViewPrefs | null> {
    return invokeCommand("get_view_memory", { provider, path });
  },
  saveViewMemory(provider: string, path: string, prefs: FolderViewPrefs): Promise<null> {
    return invokeCommand("save_view_memory", { provider, path, prefs });
  },
  removeViewMemory(provider: string, path: string): Promise<null> {
    return invokeCommand("remove_view_memory", { provider, path });
  },
  resetAllViewMemory(): Promise<null> {
    return invokeCommand("reset_all_view_memory", undefined);
  },
  renameViewMemory(provider: string, oldPath: string, newPath: string): Promise<boolean> {
    return invokeCommand("rename_view_memory", { provider, oldPath, newPath });
  },
  pruneViewMemory(): Promise<number> {
    return invokeCommand("prune_view_memory", undefined);
  },
  calculateFolderSizes(requestId: string, paths: string[]): Promise<Record<string, number | null>> {
    return invokeCommand("calculate_folder_sizes", { requestId, paths });
  },
  // ---- Phase 5 — operations, Trash and undo ---------------------------------
  startOperation(request: OperationRequest): Promise<OperationJob> {
    return invokeCommand("start_operation", { request });
  },
  listOperations(): Promise<OperationJob[]> {
    return invokeCommand("list_operations", undefined);
  },
  pauseOperation(jobId: string): Promise<OperationJob> {
    return invokeCommand("pause_operation", { jobId });
  },
  resumeOperation(jobId: string): Promise<OperationJob> {
    return invokeCommand("resume_operation", { jobId });
  },
  cancelOperation(jobId: string): Promise<OperationJob> {
    return invokeCommand("cancel_operation", { jobId });
  },
  resolveOperationConflict(jobId: string, resolution: ConflictResolution): Promise<OperationJob> {
    return invokeCommand("resolve_operation_conflict", { jobId, resolution });
  },
  resolveOperationError(jobId: string, resolution: ErrorResolution): Promise<OperationJob> {
    return invokeCommand("resolve_operation_error", { jobId, resolution });
  },
  getOperationHistory(): Promise<HistoryState> {
    return invokeCommand("get_operation_history", undefined);
  },
  undoOperation(): Promise<OperationJob> {
    return invokeCommand("undo_operation", undefined);
  },
  redoOperation(): Promise<OperationJob> {
    return invokeCommand("redo_operation", undefined);
  },
  retryFailedOperation(jobId: string): Promise<OperationJob> {
    return invokeCommand("retry_failed_operation", { jobId });
  },
  retryOperationElevated(jobId: string): Promise<OperationJob> {
    return invokeCommand("retry_operation_elevated", { jobId });
  },
  removeOperation(jobId: string): Promise<null> {
    return invokeCommand("remove_operation", { jobId });
  },
  listTrash(): Promise<TrashEntryInfo[]> {
    return invokeCommand("list_trash", undefined);
  },
  runTrashAutoPurge(days?: number | null): Promise<number> {
    return invokeCommand("run_trash_auto_purge", { days: days ?? null });
  },
  sendOperationNotification(title: string, body: string): Promise<boolean> {
    return invokeCommand("send_operation_notification", { title, body });
  },
  getOperationRecovery(): Promise<OperationRecoveryInfo | null> {
    return invokeCommand("get_operation_recovery", undefined);
  },
  acknowledgeOperationRecovery(): Promise<null> {
    return invokeCommand("acknowledge_operation_recovery", undefined);
  },
  // ---- Phase 6 — metadata, tags, properties, Open With and templates --------
  extractMetadata(
    paths: string[],
    forceRefresh?: boolean,
  ): Promise<Record<string, ExtractedMetadata>> {
    return invokeCommand("extract_metadata", {
      paths,
      forceRefresh: forceRefresh ?? false,
    });
  },
  getFileInfo(paths: string[]): Promise<FilePropertiesInfo[]> {
    return invokeCommand("get_file_info", { paths });
  },
  updateFileAttributes(path: string, patch: FileAttributesPatch): Promise<FileAttributesInfo> {
    return invokeCommand("update_file_attributes", { path, patch });
  },
  setComments(paths: string[], comments: string): Promise<number> {
    return invokeCommand("set_comments", { paths, comments });
  },
  listTags(): Promise<TagRecord[]> {
    return invokeCommand("list_tags", undefined);
  },
  createTag(name: string, color: string): Promise<TagRecord> {
    return invokeCommand("create_tag", { name, color });
  },
  updateTag(id: string, name?: string | null, color?: string | null): Promise<TagRecord> {
    return invokeCommand("update_tag", { id, name: name ?? null, color: color ?? null });
  },
  deleteTag(id: string): Promise<null> {
    return invokeCommand("delete_tag", { id });
  },
  setTags(
    paths: string[],
    addTagIds: string[],
    removeTagIds: string[],
  ): Promise<TagMutationResult> {
    return invokeCommand("set_tags", { paths, addTagIds, removeTagIds });
  },
  undoTagChange(): Promise<boolean> {
    return invokeCommand("undo_tag_change", undefined);
  },
  getTagsForPaths(paths: string[]): Promise<Record<string, TagRecord[]>> {
    return invokeCommand("get_tags_for_paths", { paths });
  },
  listTaggedItems(tagId: string): Promise<TaggedItemInfo[]> {
    return invokeCommand("list_tagged_items", { tagId });
  },
  exportTags(path?: string | null): Promise<TagTransferResult> {
    return invokeCommand("export_tags", { path: path ?? null });
  },
  importTags(path?: string | null): Promise<TagTransferResult> {
    return invokeCommand("import_tags", { path: path ?? null });
  },
  setFolderCustomization(
    path: string,
    color?: string | null,
    label?: string | null,
    icon?: string | null,
  ): Promise<FolderCustomization> {
    return invokeCommand("set_folder_customization", {
      path,
      color: color ?? null,
      label: label ?? null,
      icon: icon ?? null,
    });
  },
  openWithApps(path: string): Promise<OpenWithApp[]> {
    return invokeCommand("open_with_apps", { path });
  },
  openWithApp(path: string, appId: string): Promise<null> {
    return invokeCommand("open_with_app", { path, appId });
  },
  openWithChooser(path: string): Promise<null> {
    return invokeCommand("open_with_chooser", { path });
  },
  openWithProgram(program: string, path: string): Promise<null> {
    return invokeCommand("open_with_program", { program, path });
  },
  listNewTemplates(): Promise<NewTemplate[]> {
    return invokeCommand("list_new_templates", undefined);
  },
  openNativeProperties(path: string, page?: string | null): Promise<null> {
    return invokeCommand("open_native_properties", { path, page: page ?? null });
  },
  applyDesktopIniIcon(folder: string, iconPath: string): Promise<null> {
    return invokeCommand("apply_desktop_ini_icon", { folder, iconPath });
  },
  removeDesktopIniIcon(folder: string): Promise<null> {
    return invokeCommand("remove_desktop_ini_icon", { folder });
  },
  // ---- Phase 8 — search, index, Smart Folders and Gallery hub -------------
  searchItems(request: SearchRequest): Promise<SearchResponse> {
    return invokeCommand("search_items", { request });
  },
  cancelSearch(requestId: string): Promise<boolean> {
    return invokeCommand("cancel_search", { requestId });
  },
  getIndexStatus(): Promise<IndexStatus> {
    return invokeCommand("get_index_status", undefined);
  },
  addIndexLocation(path: string): Promise<IndexStatus> {
    return invokeCommand("add_index_location", { path });
  },
  removeIndexLocation(path: string): Promise<IndexStatus> {
    return invokeCommand("remove_index_location", { path });
  },
  setIndexLocationEnabled(path: string, enabled: boolean): Promise<IndexStatus> {
    return invokeCommand("set_index_location_enabled", { path, enabled });
  },
  setIndexPaused(paused: boolean): Promise<IndexStatus> {
    return invokeCommand("set_index_paused", { paused });
  },
  rebuildIndex(): Promise<IndexStatus> {
    return invokeCommand("rebuild_index", undefined);
  },
  clearIndex(): Promise<IndexStatus> {
    return invokeCommand("clear_index", undefined);
  },
  listSmartFolders(): Promise<SmartFolder[]> {
    return invokeCommand("list_smart_folders", undefined);
  },
  saveSmartFolder(input: SavedSearchInput): Promise<SmartFolder> {
    return invokeCommand("save_smart_folder", { input });
  },
  deleteSmartFolder(id: string): Promise<boolean> {
    return invokeCommand("delete_smart_folder", { id });
  },
  duplicateSmartFolder(id: string): Promise<SmartFolder> {
    return invokeCommand("duplicate_smart_folder", { id });
  },
  reorderSmartFolders(orderedIds: string[]): Promise<SmartFolder[]> {
    return invokeCommand("reorder_smart_folders", { orderedIds });
  },
  exportSmartFolders(path?: string | null): Promise<SavedSearchTransferResult> {
    return invokeCommand("export_smart_folders", { path: path ?? null });
  },
  importSmartFolders(path?: string | null): Promise<SmartFolderImportResult> {
    return invokeCommand("import_smart_folders", { path: path ?? null });
  },
  listRecentSearches(): Promise<RecentSearch[]> {
    return invokeCommand("list_recent_searches", undefined);
  },
  recordRecentSearch(query: string): Promise<RecentSearch[]> {
    return invokeCommand("record_recent_search", { query });
  },
  removeRecentSearch(query: string): Promise<RecentSearch[]> {
    return invokeCommand("remove_recent_search", { query });
  },
  clearRecentSearches(): Promise<RecentSearch[]> {
    return invokeCommand("clear_recent_searches", undefined);
  },
  getGallerySources(): Promise<GallerySource[]> {
    return invokeCommand("get_gallery_sources", undefined);
  },
  addGallerySource(path: string): Promise<GallerySource[]> {
    return invokeCommand("add_gallery_source", { path });
  },
  removeGallerySource(path: string): Promise<GallerySource[]> {
    return invokeCommand("remove_gallery_source", { path });
  },
  getGalleryItems(request: GalleryRequest): Promise<GalleryResponse> {
    return invokeCommand("get_gallery_items", { request });
  },
  // ---- Phase 9 — Windows shell and Linux desktop integration ---------------
  getPlatformCapabilities(): Promise<PlatformCapabilities> {
    return invokeCommand("get_platform_capabilities", undefined);
  },
  getSystemAppearance(): Promise<SystemAppearance> {
    return invokeCommand("get_system_appearance", undefined);
  },
  getIconOverlays(paths: string[]): Promise<Record<string, IconOverlay[]>> {
    return invokeCommand("get_icon_overlays", { paths });
  },
  getShellContextMenu(
    paths: string[],
    backgroundDir?: string | null,
    forceRefresh?: boolean,
  ): Promise<ShellMenuResponse> {
    return invokeCommand("get_shell_context_menu", {
      paths,
      backgroundDir: backgroundDir ?? null,
      forceRefresh: forceRefresh ?? null,
    });
  },
  invokeShellContextMenu(
    paths: string[],
    backgroundDir: string | null | undefined,
    commandId: number,
  ): Promise<null> {
    return invokeCommand("invoke_shell_context_menu", {
      paths,
      backgroundDir: backgroundDir ?? null,
      commandId,
    });
  },
  invalidateShellMenuCache(): Promise<null> {
    return invokeCommand("invalidate_shell_menu_cache", undefined);
  },
  listTerminals(): Promise<TerminalInfo[]> {
    return invokeCommand("list_terminals", undefined);
  },
  openInTerminal(path: string, overrideId?: string | null): Promise<OpenTerminalResult> {
    return invokeCommand("open_in_terminal", { path, overrideId: overrideId ?? null });
  },
  listEditors(): Promise<EditorInfo[]> {
    return invokeCommand("list_editors", undefined);
  },
  openInEditor(paths: string[], editorId: string): Promise<OpenEditorResult> {
    return invokeCommand("open_in_editor", { paths, editorId });
  },
  getFolderStructure(path: string): Promise<FolderStructureResult> {
    return invokeCommand("folder_structure", { path });
  },
  shareItems(paths: string[]): Promise<ShareResult> {
    return invokeCommand("share_items", { paths });
  },
  openWindowsShellVerb(path: string, verb: string): Promise<null> {
    return invokeCommand("open_windows_shell_verb", { path, verb });
  },
  openDefaultAppsSettings(): Promise<null> {
    return invokeCommand("open_default_apps_settings", undefined);
  },
  openShortcutLocation(path: string): Promise<null> {
    return invokeCommand("open_shortcut_location", { path });
  },
  getShellExtensionStatus(): Promise<ShellExtensionStatus> {
    return invokeCommand("get_shell_extension_status", undefined);
  },
  installShellExtension(): Promise<ShellExtensionStatus> {
    return invokeCommand("install_shell_extension", undefined);
  },
  uninstallShellExtension(): Promise<ShellExtensionStatus> {
    return invokeCommand("uninstall_shell_extension", undefined);
  },
  getDefaultFileManagerStatus(): Promise<DefaultFileManagerStatus> {
    return invokeCommand("get_default_file_manager_status", undefined);
  },
  setDefaultFileManager(enabled: boolean): Promise<DefaultFileManagerStatus> {
    return invokeCommand("set_default_file_manager", { enabled });
  },
  getWslDistros(): Promise<WslDiscovery> {
    return invokeCommand("get_wsl_distros", undefined);
  },
  getWslPath(distro: string): Promise<string | null> {
    return invokeCommand("get_wsl_path", { distro });
  },
  resolveWslPath(path: string): Promise<WslPath | null> {
    return invokeCommand("resolve_wsl_path", { path });
  },
  openWslTerminal(distro: string, linuxPath: string): Promise<null> {
    return invokeCommand("open_wsl_terminal", { distro, linuxPath });
  },
  syncWindowTheme(dark: boolean, highContrast: boolean): Promise<null> {
    return invokeCommand("sync_window_theme", { dark, highContrast });
  },
  showWindowReady(): Promise<null> {
    return invokeCommand("show_window_ready", undefined);
  },
  flashTaskbar(): Promise<boolean> {
    return invokeCommand("flash_taskbar", undefined);
  },
  listRecentDocuments(): Promise<RecentDocument[]> {
    return invokeCommand("list_recent_documents", undefined);
  },
  getDesktopEntryStatus(): Promise<DesktopEntryStatus> {
    return invokeCommand("get_desktop_entry_status", undefined);
  },
  installDesktopEntry(): Promise<DesktopEntryStatus> {
    return invokeCommand("install_desktop_entry", undefined);
  },
  uninstallDesktopEntry(): Promise<DesktopEntryStatus> {
    return invokeCommand("uninstall_desktop_entry", undefined);
  },
  listMounts(): Promise<MountInfo[]> {
    return invokeCommand("list_mounts", undefined);
  },
  mountVolume(id: string): Promise<null> {
    return invokeCommand("mount_volume", { id });
  },
  unmountVolume(id: string): Promise<null> {
    return invokeCommand("unmount_volume", { id });
  },
  ejectVolume(id: string): Promise<null> {
    return invokeCommand("eject_volume", { id });
  },
  // ---- Phase 10 — drives, This PC, network, cloud and devices ------------
  getComputerOverview(): Promise<ComputerOverview> {
    return invokeCommand("get_computer_overview", undefined);
  },
  listDrives(): Promise<DriveInfo[]> {
    return invokeCommand("list_drives", undefined);
  },
  getDriveInfo(id: string): Promise<DriveInfo> {
    return invokeCommand("get_drive_info", { id });
  },
  mountDrive(id: string): Promise<null> {
    return invokeCommand("mount_drive", { id });
  },
  unmountDrive(id: string): Promise<null> {
    return invokeCommand("unmount_drive", { id });
  },
  ejectDrive(id: string): Promise<null> {
    return invokeCommand("eject_drive", { id });
  },
  getDriveTools(id: string): Promise<DriveToolInfo[]> {
    return invokeCommand("get_drive_tools", { id });
  },
  runDriveTool(id: string, tool: string): Promise<null> {
    return invokeCommand("run_drive_tool", { id, tool });
  },
  mountDiskImage(path: string): Promise<null> {
    return invokeCommand("mount_disk_image", { path });
  },
  discoverNetwork(requestId?: string | null, server?: string | null): Promise<NetworkDiscovery> {
    return invokeCommand("discover_network", {
      requestId: requestId ?? null,
      server: server ?? null,
    });
  },
  connectNetwork(request: NetworkConnectionRequest): Promise<NetworkConnection> {
    return invokeCommand("connect_network", { request });
  },
  disconnectNetwork(id: string): Promise<null> {
    return invokeCommand("disconnect_network", { id });
  },
  getRecentServers(): Promise<RecentServer[]> {
    return invokeCommand("get_recent_servers", undefined);
  },
  removeRecentServer(uri: string): Promise<RecentServer[]> {
    return invokeCommand("remove_recent_server", { uri });
  },
  clearRecentServers(): Promise<null> {
    return invokeCommand("clear_recent_servers", undefined);
  },
  getCloudRoots(): Promise<CloudRoot[]> {
    return invokeCommand("get_cloud_roots", undefined);
  },
  hideCloudRoot(id: string, hidden: boolean): Promise<CloudRoot[]> {
    return invokeCommand("hide_cloud_root", { id, hidden });
  },
  addCustomCloudRoot(path: string, label?: string | null): Promise<CloudRoot[]> {
    return invokeCommand("add_custom_cloud_root", { path, label: label ?? null });
  },
  removeCustomCloudRoot(id: string): Promise<CloudRoot[]> {
    return invokeCommand("remove_custom_cloud_root", { id });
  },
  getCloudFileStatus(paths: string[]): Promise<Record<string, CloudFileStatus>> {
    return invokeCommand("get_cloud_file_status", { paths });
  },
  getCloudActions(paths: string[]): Promise<CloudProviderAction[]> {
    return invokeCommand("get_cloud_actions", { paths });
  },
  openSystemFileManager(path?: string | null): Promise<null> {
    return invokeCommand("open_system_file_manager", { path: path ?? null });
  },
  // ---- Phase 11 — archives, shortcuts/aliases, compress and extract --------
  listArchiveDirectory(
    location: TabLocation,
    password?: string | null,
  ): Promise<ArchiveListResult> {
    return invokeCommand("list_archive_directory", { location, password: password ?? null });
  },
  archiveParentLocation(location: TabLocation): Promise<ArchiveParentInfo | null> {
    return invokeCommand("archive_parent_location", { location });
  },
  openArchiveEntry(archivePath: string, entry: string, password?: string | null): Promise<string> {
    return invokeCommand("open_archive_entry", {
      archivePath,
      entry,
      password: password ?? null,
    });
  },
  archiveTempRoot(): Promise<string> {
    return invokeCommand("archive_temp_root", undefined);
  },
  listLinkTargets(directory: string): Promise<LinkTargetEntry[]> {
    return invokeCommand("list_link_targets", { directory });
  },
  resolveLink(path: string): Promise<LinkItem> {
    return invokeCommand("resolve_link", { path });
  },
  createLink(request: CreateLinkRequest): Promise<LinkItem> {
    return invokeCommand("create_link", { request });
  },
  updateLinkTarget(path: string, target: string): Promise<LinkItem> {
    return invokeCommand("update_link_target", { path, target });
  },
  openLinkTarget(path: string): Promise<LinkItem> {
    return invokeCommand("open_link_target", { path });
  },
  scanCompressPaths(paths: string[]): Promise<CompressScanResult> {
    return invokeCommand("scan_compress_paths", { paths });
  },
  // ---- Phase 12 - Nearby Transfer, custom actions, Quick Actions v2 --------
  getNearbyStatus(): Promise<NearbyStatus> {
    return invokeCommand("get_nearby_status", undefined);
  },
  discoverNearbyDevices(requestId?: string | null): Promise<DiscoveredDevice[]> {
    return invokeCommand("discover_nearby_devices", { requestId: requestId ?? null });
  },
  startNearbySend(target: DiscoveredDevice, paths: string[]): Promise<SenderSession> {
    return invokeCommand("start_nearby_send", { request: { target, paths } });
  },
  confirmNearbyPairing(sessionId: string, code: string): Promise<null> {
    return invokeCommand("confirm_nearby_pairing", { sessionId, code });
  },
  respondNearbyOffer(
    pairingId: string,
    decision: IncomingDecision,
    options?: { alwaysAllow?: boolean; senderDeviceId?: string },
  ): Promise<null> {
    return invokeCommand("respond_nearby_offer", {
      pairingId,
      accept: decision.accept,
      destination: decision.destination ?? null,
      alwaysAllow: options?.alwaysAllow ?? null,
      senderDeviceId: options?.senderDeviceId ?? null,
    });
  },
  cancelNearbyTransfer(jobId: string): Promise<null> {
    return invokeCommand("cancel_nearby_transfer", { jobId });
  },
  pauseNearbyTransfer(jobId: string, paused: boolean): Promise<null> {
    return invokeCommand("pause_nearby_transfer", { jobId, paused });
  },
  listNearbyTransfers(): Promise<TransferJob[]> {
    return invokeCommand("list_nearby_transfers", undefined);
  },
  listCustomActions(): Promise<CustomActionCatalog> {
    return invokeCommand("list_custom_actions", undefined);
  },
  runCustomAction(actionId: string, paths: string[]): Promise<ActionResult> {
    return invokeCommand("run_custom_action", { actionId, paths });
  },
  exportCustomActions(path?: string | null): Promise<SettingsTransferResult> {
    return invokeCommand("export_custom_actions", { path: path ?? null });
  },
  importCustomActions(path?: string | null): Promise<CustomActionImportResult> {
    return invokeCommand("import_custom_actions", { path: path ?? null });
  },
  createPdfFromImages(request: CreatePdfRequest): Promise<CreatePdfResult> {
    return invokeCommand("create_pdf_from_images", { request });
  },
  convertImage(request: ConvertImageRequest): Promise<ConvertImageResult> {
    return invokeCommand("convert_image", { request });
  },
  undoQuickAction(undoId: string): Promise<QuickUndoResult> {
    return invokeCommand("undo_quick_action", { undoId });
  },
  exportSettings(path?: string | null): Promise<SettingsTransferResult> {
    return invokeCommand("export_settings", { path: path ?? null });
  },
  importSettings(path?: string | null): Promise<Settings> {
    return invokeCommand("import_settings", { path: path ?? null });
  },
  // ---- Phase 14 — post-1.0 power features --------------------------------
  planBatchRename(request: BatchRenameRequest): Promise<BatchRenamePlan> {
    return invokeCommand("plan_batch_rename", { request });
  },
  executeBatchRename(plan: BatchRenamePlan): Promise<BatchRenameResult> {
    return invokeCommand("execute_batch_rename", { plan });
  },
  undoPowerAction(undoId: string): Promise<PowerUndoResult> {
    return invokeCommand("undo_power_action", { undoId });
  },
  listPowerUndo(): Promise<PowerUndoRecord[]> {
    return invokeCommand("list_power_undo", undefined);
  },
  computeChecksums(paths: string[]): Promise<ChecksumEntry[]> {
    return invokeCommand("compute_checksums", { paths });
  },
  verifyChecksum(path: string, expected: string): Promise<ChecksumVerifyResult> {
    return invokeCommand("verify_checksum", { path, expected });
  },
  verifyChecksumManifest(manifestPath: string): Promise<ChecksumManifestResult> {
    return invokeCommand("verify_checksum_manifest", { manifestPath });
  },
  writeChecksumManifest(entries: ChecksumEntry[], manifestPath: string): Promise<string> {
    return invokeCommand("write_checksum_manifest", { entries, manifestPath });
  },
  findDuplicates(request: DuplicateRequest): Promise<DuplicateReport> {
    return invokeCommand("find_duplicates", { request });
  },
  compareFolders(request: FolderCompareRequest): Promise<FolderComparison> {
    return invokeCommand("compare_folders", { request });
  },
  applyFolderSync(request: FolderSyncRequest): Promise<FolderSyncResult> {
    return invokeCommand("apply_folder_sync", { request });
  },
  scanDiskUsage(request: DiskUsageRequest): Promise<DiskUsageReport> {
    return invokeCommand("scan_disk_usage", { request });
  },
  splitFile(request: SplitFileRequest): Promise<SplitResult> {
    return invokeCommand("split_file", { request });
  },
  joinFiles(request: JoinFilesRequest): Promise<JoinResult> {
    return invokeCommand("join_files", { request });
  },
  secureDeletePaths(paths: string[]): Promise<SecureDeleteResult> {
    return invokeCommand("secure_delete_paths", { paths });
  },
  transformImage(request: ImageTransformRequest): Promise<AdvancedActionResult> {
    return invokeCommand("transform_image", { request });
  },
  saveImageData(request: SaveImageDataRequest): Promise<AdvancedActionResult> {
    return invokeCommand("save_image_data", { request });
  },
  mediaToolsStatus(): Promise<MediaToolsStatus> {
    return invokeCommand("media_tools_status", undefined);
  },
  trimMedia(request: MediaTrimRequest): Promise<AdvancedActionResult> {
    return invokeCommand("trim_media", { request });
  },
  convertMedia(request: MediaConvertRequest): Promise<AdvancedActionResult> {
    return invokeCommand("convert_media", { request });
  },
  pdfPageCount(path: string): Promise<number> {
    return invokeCommand("pdf_page_count", { path });
  },
  mergePdfs(request: MergePdfRequest): Promise<PdfOpResult> {
    return invokeCommand("merge_pdfs", { request });
  },
  splitPdf(request: SplitPdfRequest): Promise<PdfOpResult> {
    return invokeCommand("split_pdf", { request });
  },
  extractPdfPages(request: ExtractPdfPagesRequest): Promise<PdfOpResult> {
    return invokeCommand("extract_pdf_pages", { request });
  },
  markPdf(request: MarkPdfRequest): Promise<PdfOpResult> {
    return invokeCommand("mark_pdf", { request });
  },
  listPlugins(): Promise<PluginCatalog> {
    return invokeCommand("list_plugins", undefined);
  },
  installSamplePlugins(): Promise<PluginInfo[]> {
    return invokeCommand("install_sample_plugins", undefined);
  },
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<PluginInfo> {
    return invokeCommand("set_plugin_enabled", { pluginId, enabled });
  },
  removePlugin(pluginId: string): Promise<null> {
    return invokeCommand("remove_plugin", { pluginId });
  },
  runPluginAction(
    pluginId: string,
    actionId: string,
    paths: string[],
  ): Promise<PluginActionResult> {
    return invokeCommand("run_plugin_action", { pluginId, actionId, paths });
  },
  runPluginProvider(
    pluginId: string,
    kind: string,
    providerId: string,
    paths: string[],
  ): Promise<PluginProviderResult> {
    return invokeCommand("run_plugin_provider", { pluginId, kind, providerId, paths });
  },
  listPortableDevices(): Promise<PortableDeviceInfo[]> {
    return invokeCommand("list_portable_devices", undefined);
  },
  openPortableDevice(path: string): Promise<null> {
    return invokeCommand("open_portable_device", { path });
  },
  listLibraries(): Promise<LibraryInfo[]> {
    return invokeCommand("list_libraries", undefined);
  },
  setWslDefaultDistro(distro: string): Promise<null> {
    return invokeCommand("set_wsl_default_distro", { distro });
  },
  terminateWslDistro(distro: string): Promise<null> {
    return invokeCommand("terminate_wsl_distro", { distro });
  },
  launchWslDistro(distro: string): Promise<null> {
    return invokeCommand("launch_wsl_distro", { distro });
  },
  createWslDistro(distro: string): Promise<null> {
    return invokeCommand("create_wsl_distro", { distro });
  },
  importWslDistro(
    distro: string,
    installLocation: string,
    tarPath: string,
    version = 2,
  ): Promise<null> {
    return invokeCommand("import_wsl_distro", {
      distro,
      installLocation,
      tarPath,
      version,
    });
  },
  exportWslDistro(distro: string, tarPath: string): Promise<null> {
    return invokeCommand("export_wsl_distro", { distro, tarPath });
  },
  unregisterWslDistro(distro: string): Promise<null> {
    return invokeCommand("unregister_wsl_distro", { distro });
  },
  listExternalIndexConnectors(): Promise<ExternalIndexConnector[]> {
    return invokeCommand("list_external_index_connectors", undefined);
  },
  searchExternalIndex(
    connector: string,
    query: string,
    limit?: number | null,
  ): Promise<ExternalIndexResult> {
    return invokeCommand("search_external_index", { connector, query, limit: limit ?? null });
  },
  // ---- Phase 15.1 — universal volume discovery (read-only) ----------------
  listVolumeDevices(): Promise<VolumeDeviceList> {
    return invokeCommand("list_volume_devices", undefined);
  },
  scanVolumeDevicesElevated(): Promise<VolumeDeviceList> {
    return invokeCommand("scan_volume_devices_elevated", undefined);
  },
  scanVolumeImage(path: string): Promise<VolumeImageScan> {
    return invokeCommand("scan_volume_image", { path });
  },
  getVolumeHelperStatus(): Promise<VolumeHelperStatus> {
    return invokeCommand("get_volume_helper_status", undefined);
  },
  openVolume(
    stableId: string,
    password?: string | null,
    selector?: HelperVolumeSelector | null,
  ): Promise<OpenVolumeResponse> {
    return invokeCommand("open_volume", {
      stableId,
      password: password ?? null,
      selector: selector ?? null,
    });
  },
  enableVolumeWrite(location: TabLocation, remember: boolean): Promise<OpenedVolume> {
    return invokeCommand("enable_volume_write", { location, remember });
  },
  volumeLocationInfo(location: TabLocation): Promise<OpenedVolume> {
    return invokeCommand("volume_location_info", { location });
  },
  volumeParentLocation(location: TabLocation): Promise<TabLocation | null> {
    return invokeCommand("volume_parent_location", { location });
  },
  stageVolumeEntry(entryId: string): Promise<StagedVolumeEntry> {
    return invokeCommand("stage_volume_entry", { entryId });
  },
  unlockVolume(stableId: string, password: string): Promise<HelperResponse> {
    return invokeCommand("unlock_volume", { stableId, password });
  },
  safelyEjectVolume(stableId: string): Promise<null> {
    return invokeCommand("safely_eject_volume", { stableId });
  },
  async listVolumeDirectoryStream(input: {
    location: TabLocation;
    requestId: string;
    batchSize: number;
    onBatch: (event: DirEntryBatchEvent) => void;
  }): Promise<StreamSummary> {
    if (!isTauriRuntime()) {
      const mock = mockModule ?? (await loadMockModule());
      return mock.mockStreamVolumeEntries(input);
    }
    const channel = new Channel<DirEntryBatchEvent>();
    let sawFinalBatch = false;
    let resolveFinalBatch: (() => void) | null = null;
    const finalBatch = new Promise<void>((resolve) => {
      resolveFinalBatch = resolve;
    });
    channel.onmessage = (event) => {
      if (event.isFinal) sawFinalBatch = true;
      input.onBatch(event);
      if (event.isFinal) resolveFinalBatch?.();
    };
    try {
      const summary = (await invoke("list_volume_directory_stream", {
        requestId: input.requestId,
        location: input.location,
        batchSize: input.batchSize,
        onBatch: channel,
      })) as StreamSummary;
      if (summary.items > 0 && !summary.cancelled && !sawFinalBatch) {
        await Promise.race([
          finalBatch,
          new Promise<void>((resolve) => {
            setTimeout(resolve, 10000);
          }),
        ]);
      }
      return summary;
    } catch (error) {
      throw new IpcError(toErrorEnvelope(error));
    }
  },
  async spikeStreamDirectory(input: StreamDirectoryInput): Promise<StreamSummary> {
    const { path, requestId, batchSize, onBatch } = input;
    if (!isTauriRuntime()) {
      const mock = mockModule ?? (await loadMockModule());
      return mock.mockStreamDirectory({ path, requestId, batchSize, onBatch });
    }
    const channel = new Channel<DirBatchEvent>();
    channel.onmessage = onBatch;
    try {
      return (await invoke("spike_stream_directory", {
        path,
        requestId,
        batchSize,
        onBatch: channel,
      })) as StreamSummary;
    } catch (error) {
      throw new IpcError(toErrorEnvelope(error));
    }
  },
  async spikeCancelStream(requestId: string): Promise<boolean> {
    if (!isTauriRuntime()) {
      const mock = mockModule ?? (await loadMockModule());
      return mock.mockCancelStream(requestId);
    }
    try {
      return (await invoke("spike_cancel_stream", { requestId })) as boolean;
    } catch (error) {
      throw new IpcError(toErrorEnvelope(error));
    }
  },
};
