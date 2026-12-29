// Browser / test mock backend implementing the same contract as the Rust
// Tauri commands. Used when running outside Tauri (Vite dev, Playwright,
// Vitest, Storybook-like previews). It deliberately mirrors Rust validation
// rules for the settings that tests exercise.

import { DEFAULT_TOOLBAR_ITEMS, migrateLegacyToolbarItems, TOOLBAR_ITEM_IDS } from "../toolbar";
import {
  mockCreateTag,
  mockDeleteTag,
  mockExportTags,
  mockExtractMetadata,
  mockGetFileInfo,
  mockGetTagsForPaths,
  mockImportTags,
  mockListNewTemplates,
  mockListTaggedItems,
  mockListTags,
  mockOpenWithApps,
  mockSetComments,
  mockSetFolderCustomization,
  mockSetTags,
  mockUndoTagChange,
  mockUpdateFileAttributes,
  mockUpdateTag,
  resetMockContent,
} from "./mock_content";
import {
  configureMockFsPlatform,
  mockBootstrap,
  mockCalculateFolderSizes,
  mockCancelEntryStream,
  mockClearRecents,
  mockCreateKestrelWindow,
  mockFolderStructure,
  mockGetFavorites,
  mockGetNativeIcons,
  mockGetRecents,
  mockGetRoots,
  mockGetThumbnails,
  mockGetViewMemory,
  mockListChildFolders,
  mockMergeAllWindows,
  mockOpenItem,
  mockParentLocation,
  mockPruneViewMemory,
  mockRecordRecent,
  mockRemoveRecent,
  mockRemoveViewMemory,
  mockRenameViewMemory,
  mockResetAllViewMemory,
  mockResolvePathInput,
  mockSaveViewMemory,
  mockSaveWindowSession,
  mockSetFavorites,
  mockStreamEntries,
  resetMockBrowserState,
} from "./mock_fs";
import {
  mockAcknowledgeOperationRecovery,
  mockCancelOperation,
  mockGetOperationHistory,
  mockGetOperationRecovery,
  mockListOperations,
  mockListTrash,
  mockPauseOperation,
  mockRedoOperation,
  mockRemoveOperation,
  mockResolveOperationConflict,
  mockResolveOperationError,
  mockResumeOperation,
  mockRetryFailedOperation,
  mockRetryOperationElevated,
  mockRunTrashAutoPurge,
  mockStartOperation,
  mockUndoOperation,
  resetMockOperations,
} from "./mock_ops";
import {
  configurePhase10Platform,
  mockAddCustomCloudRoot,
  mockClearRecentServers,
  mockConnectNetwork,
  mockDisconnectNetwork,
  mockDiscoverNetwork,
  mockEjectDrive,
  mockGetCloudActions,
  mockGetCloudFileStatus,
  mockGetCloudRoots,
  mockGetComputerOverview,
  mockGetDriveInfo,
  mockGetDriveTools,
  mockGetRecentServers,
  mockHideCloudRoot,
  mockListDrives,
  mockMountDiskImage,
  mockMountDrive,
  mockOpenSystemFileManager,
  mockPhase10HandleShellInvoke,
  mockRemoveCustomCloudRoot,
  mockRemoveRecentServer,
  mockRunDriveTool,
  mockUnmountDrive,
  resetMockPhase10State,
} from "./mock_phase10";
import {
  mockArchiveParentLocation,
  mockArchiveTempRoot,
  mockCreateLink,
  mockInspectLink,
  mockListArchiveDirectory,
  mockListLinkTargets,
  mockOpenArchiveEntry,
  mockOpenLinkTarget,
  mockResolveLink,
  mockScanCompressPaths,
  mockUpdateLinkTarget,
  resetMockPhase11State,
} from "./mock_phase11";
import {
  mockCancelNearbyTransfer,
  mockConfigureNearby,
  mockConfirmNearbyPairing,
  mockConvertImage,
  mockCreatePdfFromImages,
  mockDiscoverNearbyDevices,
  mockGetNearbyStatus,
  mockListCustomActions,
  mockListNearbyTransfers,
  mockMergeCustomActionDefinitions,
  mockPauseNearbyTransfer,
  mockRespondNearbyOffer,
  mockRunCustomAction,
  mockStartNearbySend,
  mockUndoQuickAction,
  resetMockPhase12State,
} from "./mock_phase12";
import {
  configurePhase14Platform,
  mockApplyFolderSync,
  mockCompareFolders,
  mockComputeChecksums,
  mockConvertMedia,
  mockExecuteBatchRename,
  mockExtractPdfPages,
  mockFindDuplicates,
  mockInstallSamplePlugins,
  mockJoinFiles,
  mockListExternalIndexConnectors,
  mockListLibraries,
  mockListPlugins,
  mockListPortableDevices,
  mockListPowerUndo,
  mockMarkPdf,
  mockMediaToolsStatus,
  mockMergePdfs,
  mockPdfPageCount,
  mockPlanBatchRename,
  mockRemovePlugin,
  mockRunPluginAction,
  mockRunPluginProvider,
  mockSaveImageData,
  mockScanDiskUsage,
  mockSearchExternalIndex,
  mockSecureDeletePaths,
  mockSetPluginEnabled,
  mockSplitFile,
  mockSplitPdf,
  mockTransformImage,
  mockTrimMedia,
  mockUndoPowerAction,
  mockVerifyChecksum,
  mockVerifyChecksumManifest,
  mockWriteChecksumManifest,
  resetMockPhase14State,
} from "./mock_phase14";
import {
  configurePhase15Platform,
  mockCancelVolumeOperation,
  mockEnableVolumeWrite,
  mockGetVolumeHelperStatus,
  mockGetVolumePreview,
  mockListVolumeDevices,
  mockListVolumeOperations,
  mockOpenVolume,
  mockResolveVolumeOperationConflict,
  mockResolveVolumeUri,
  mockSafelyEjectVolume,
  mockScanVolumeDevicesElevated,
  mockScanVolumeImage,
  mockStageVolumeEntry,
  mockStartVolumeOperation,
  mockStreamVolumeEntries,
  mockUnlockVolume,
  mockVolumeLocationInfo,
  mockVolumeParentLocation,
  resetMockPhase15State,
} from "./mock_phase15";
import {
  mockCancelPreview,
  mockClearPreviewCache,
  mockGetPreview,
  mockGetPreviewCacheInfo,
  mockRotateImage,
  mockUndoRotateImage,
  resetMockPreviewState,
} from "./mock_preview";
import {
  mockAddGallerySource,
  mockAddIndexLocation,
  mockCancelSearch,
  mockClearIndex,
  mockClearRecentSearches,
  mockDeleteSmartFolder,
  mockDuplicateSmartFolder,
  mockExportSmartFolders,
  mockGetGalleryItems,
  mockGetGallerySources,
  mockGetIndexStatus,
  mockImportSmartFolders,
  mockListRecentSearches,
  mockListSmartFolders,
  mockRebuildIndex,
  mockRecordRecentSearch,
  mockRemoveGallerySource,
  mockRemoveIndexLocation,
  mockRemoveRecentSearch,
  mockReorderSmartFolders,
  mockSaveSmartFolder,
  mockSearchItems,
  mockSetIndexLocationEnabled,
  mockSetIndexPaused,
  resetMockSearchState,
} from "./mock_search";
import type {
  AppInfo,
  AppPaths,
  ClipboardPayload,
  ConflictResolution,
  CreateLinkRequest,
  DefaultFileManagerStatus,
  DesktopEntryStatus,
  DiagnosticsResult,
  DirBatchEvent,
  EditorInfo,
  ErrorEnvelope,
  ErrorResolution,
  FileAttributesPatch,
  FrontendErrorReport,
  IconImage,
  IconOverlay,
  MountInfo,
  NetworkConnectionRequest,
  OpenEditorResult,
  OpenTerminalResult,
  OperationRequest,
  PlatformCapabilities,
  RecentDocument,
  Settings,
  ShareResult,
  ShellExtensionStatus,
  ShellMenuResponse,
  ShellVerb,
  StartNearbySendRequest,
  StreamedEntry,
  StreamSummary,
  SystemAppearance,
  TabLocation,
  TerminalInfo,
  UpdateCheckResult,
  UpdateDownloadResult,
  VcsContext,
  WindowSession,
  WslDiscovery,
  WslPath,
} from "./types";

const STORAGE_KEY = "kestrel.mock.settings.v1";

function isWindowsUa(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

/**
 * Browser mock for the read-only Git context. The demo folder
 * `Documents/Projects` simulates a merge stopped on one conflicted file plus
 * one modified file, so the conflict bar and badges can be exercised without
 * Tauri; every other folder behaves like a plain non-repository folder.
 */
export function mockGetVcsContext(path: string): VcsContext | null {
  const sep = isWindowsUa() ? "\\" : "/";
  const home = isWindowsUa() ? "C:\\Users\\Mock" : "/home/mock";
  const projects = [home, "Documents", "Projects"].join(sep);
  const normalized = path.replace(/[\\/]+$/, "");
  if (normalized.toLowerCase() !== projects.toLowerCase()) return null;
  return {
    root: projects,
    name: "Projects",
    branch: "feature/quick-look",
    detached: false,
    operation: "merge",
    operationStep: null,
    operationTotal: null,
    entries: [
      {
        name: "plan.md",
        status: "conflicted",
        kind: "bothModified",
        conflicts: 1,
        changes: 0,
      },
      {
        name: "notes.txt",
        status: "changed",
        kind: "modified",
        conflicts: 0,
        changes: 1,
      },
    ],
    conflictCount: 1,
    changedCount: 1,
    indexReadable: true,
    indexPresent: true,
  };
}

export function createDefaultSettings(): Settings {
  return {
    schemaVersion: 1,
    general: {
      defaultLocation: "home",
      newTabLocation: "home",
      newWindowLocation: "home",
      openFoldersInTabs: true,
      restoreSession: true,
      singleInstance: true,
      keyboardPreset: "windows",
      singleClickOpen: false,
      springLoadedFolders: true,
      springLoadDelayMs: 600,
      confirmTrash: true,
      confirmEmptyTrash: true,
      confirmPermanentDelete: true,
      trashAutoPurgeDays: 30,
      openWithChooserUnknown: true,
      onboardingCompleted: false,
    },
    appearance: {
      theme: "system",
      accent: "os",
      density: "comfortable",
      fontScale: 1,
      reducedMotion: "system",
      toolbarLabels: "auto",
    },
    sidebar: {
      showFavorites: true,
      showRecents: true,
      showHome: true,
      showGallery: true,
      showLocations: true,
      showTags: true,
      showSmartFolders: true,
      showTrash: true,
      navigationTree: isWindowsUa(),
      autoExpandCurrent: true,
      pathBarEnabled: false,
      showWsl: true,
      showDrives: true,
      showNetwork: true,
      showCloud: true,
      showStatusBar: true,
      showTabBar: true,
      sectionOrder: [
        "favorites",
        "quick",
        "locations",
        "tags",
        "smartFolders",
        "trash",
        "bookmarks",
      ],
    },
    views: {
      defaultView: "details",
      keepFoldersOnTop: true,
      showHidden: false,
      showProtectedOsFiles: false,
      showExtensions: true,
      warnExtensionChange: true,
      showCheckboxes: false,
      showItemInfo: false,
      showIconPreviews: true,
      alwaysShowIcons: false,
      showThumbnailOverlay: true,
      defaultIconSize: "medium",
      defaultTextSize: "medium",
      defaultGridSpacing: "normal",
      relativeDates: true,
      calculateFolderSizes: false,
      showSyncNotifications: true,
    },
    preview: {
      quickLookEnabled: true,
      slideshowIntervalMs: 3000,
      autoplayVideos: false,
      officeBuiltinExtraction: true,
      officeLibreofficeAdapter: false,
      libreofficePath: "",
      thumbnailCacheLimitMb: 512,
    },
    search: {
      defaultScope: "current-and-subfolders",
      indexedLocations: [],
      contentIndexing: false,
      exclusionPatterns: ["$RECYCLE.BIN", "System Volume Information", "node_modules", ".git"],
      keepRecentSearches: true,
      indexLocationsEnabled: true,
      batteryAware: false,
    },
    recents: { trackRecentFiles: true },
    operations: {
      backgroundNotifications: false,
      osNotifications: false,
      preserveTimestamps: true,
      verifyCopy: false,
    },
    tags: { portableSync: false },
    integrations: {
      shellVerbsEnabled: true,
      defaultFileManager: false,
      terminalOverride: "",
      taskbarProgress: true,
      jumpList: true,
      flashTaskbarOnCompletion: false,
    },
    nearbyTransfer: {
      discoverable: false,
      deviceName: "",
      saveTo: "downloads",
      allowedDevices: [],
      deviceId: "mock-device-1",
    },
    actions: { confirmExternalActions: true, customActions: [] },
    advanced: { logLevel: "info", redactPaths: false, debugOverlay: false },
    updates: {
      channel: "stable",
      autoCheck: true,
      updateChecksEnabled: true,
      repository: "malikrajat/kestrel",
      lastCheckedMs: null,
    },
    shell: {
      sidebarWidth: 260,
      sidebarCollapsed: false,
      previewPaneWidth: 320,
      detailsPaneWidth: 300,
      previewPaneOpen: false,
      detailsPaneOpen: false,
      activeView: "details",
      toolbarItems: [...DEFAULT_TOOLBAR_ITEMS],
    },
    extras: {
      iconTheme: "system",
      keybindings: [],
      workspaces: [],
      bookmarks: [],
      viewPresets: [],
      pinnedDestinations: [],
      recentDestinations: [],
    },
  };
}

function mockPaths(): AppPaths {
  const home = isWindowsUa() ? "C:\\Users\\Mock" : "/home/mock";
  return {
    configDir: `${home}\\.config\\Kestrel`,
    dataDir: `${home}\\AppData\\Local\\Kestrel`,
    cacheDir: `${home}\\AppData\\Local\\Kestrel\\cache`,
    logDir: `${home}\\AppData\\Local\\Kestrel\\logs`,
    portable: false,
  };
}

let memorySettings: Settings | null = null;
let mockClipboard: ClipboardPayload = { paths: [], cut: false, internal: null };
let mockUpdateCheckResult: UpdateCheckResult | null = null;
let mockUpdateDownloadResult: UpdateDownloadResult | null = null;
let mockFrontendErrors: FrontendErrorReport[] = [];
let mockOpenedUrls: string[] = [];
let mockFirstRun = false;
const MOCK_FIRST_RUN_KEY = "kestrel.mock.firstRun";
const mockSettingsExports = new Map<string, string>();
const MOCK_ACTIONS_EXPORT_KEY = "kestrel.mock.actionsExport";

export function mockSetFirstRun(value: boolean): void {
  mockFirstRun = value;
}

function readMockFirstRun(): boolean {
  if (mockFirstRun) return true;
  try {
    return (
      typeof localStorage !== "undefined" && localStorage.getItem(MOCK_FIRST_RUN_KEY) === "true"
    );
  } catch {
    return false;
  }
}

export function mockSetUpdateCheckResult(result: UpdateCheckResult | null): void {
  mockUpdateCheckResult = result;
}

export function mockSetUpdateDownloadResult(result: UpdateDownloadResult | null): void {
  mockUpdateDownloadResult = result;
}

export function mockGetFrontendErrors(): FrontendErrorReport[] {
  return mockFrontendErrors.map((report) => ({ ...report }));
}

export function mockGetOpenedUrls(): string[] {
  return [...mockOpenedUrls];
}

export { mockSetNetworkDiscoveryDelay } from "./mock_phase10";
export {
  mockEmitNearbyEvent,
  mockGetActionInvocations,
  mockGetNearbySentRequests,
  mockGetQuickActionRequests,
  mockSetNearbyDevices,
  mockSetNearbyPairingCode,
  mockSetVscodeAvailable,
} from "./mock_phase12";
export {
  mockGetPhase14Log,
  mockGetPluginRunLog,
  mockGetRenameResults,
  mockSetExternalIndexItems,
  mockSetFfmpegAvailable,
  mockSetLibraries,
  mockSetPortableDevices,
} from "./mock_phase14";
export {
  mockGetElevatedVolumeScanCount,
  mockGetVolumeImageScanLog,
  mockMarkVolumeEncrypted,
  mockSetVolumeDevices,
  mockSetVolumeHelperAvailable,
  mockSetVolumeHelperCapabilities,
  mockVolumeRuntimeState,
} from "./mock_phase15";
export { mockSetSearchDelay } from "./mock_search";
export { mockCancelEntryStream, mockStreamEntries, mockStreamVolumeEntries };

export function mockSetClipboard(
  payload: ClipboardPayload,
  options?: { immediate?: boolean },
): void {
  mockClipboard = { ...payload, paths: [...payload.paths] };
  if (options?.immediate !== false && typeof window !== "undefined") {
    window.dispatchEvent(new Event("kestrel-clipboard-changed"));
  }
}

export function mockGetClipboard(): ClipboardPayload {
  return { ...mockClipboard, paths: [...mockClipboard.paths] };
}

function mockVolumeKey(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  if (normalized.startsWith("//")) {
    const parts = normalized.slice(2).split("/").filter(Boolean);
    return `//${(parts[0] ?? "").toLowerCase()}/${(parts[1] ?? "").toLowerCase()}`;
  }
  const drive = /^([A-Za-z]):/.exec(path);
  if (drive) return `${drive[1]?.toLowerCase() ?? ""}:`;
  return "/";
}

function readMockUpdateCheckResult(): UpdateCheckResult | null {
  if (mockUpdateCheckResult) return mockUpdateCheckResult;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem("kestrel.mock.update");
      if (raw) return JSON.parse(raw) as UpdateCheckResult;
    }
  } catch {
    // ignore malformed mock update payloads
  }
  return null;
}

function readStoredSettings(): Settings {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Settings>;
        const defaults = createDefaultSettings();
        const merged = mergeSettings(defaults, parsed);
        merged.shell.toolbarItems = migrateLegacyToolbarItems(merged.shell.toolbarItems);
        return merged;
      }
    }
  } catch {
    // fall through to memory/defaults
  }
  return memorySettings ? structuredClone(memorySettings) : createDefaultSettings();
}

function mergeSettings(base: Settings, patch: Partial<Settings>): Settings {
  const out = structuredClone(base);
  for (const key of Object.keys(patch) as (keyof Settings)[]) {
    const value = patch[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      // Section-level partial merge while preserving base defaults.
      const existing = Reflect.get(out, key);
      Reflect.set(out, key, {
        ...(existing && typeof existing === "object" ? existing : {}),
        ...value,
      });
    } else if (value !== undefined) {
      Reflect.set(out, key, value);
    }
  }
  return out;
}

function writeStoredSettings(settings: Settings): void {
  memorySettings = structuredClone(settings);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    }
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function validateSettings(settings: Settings): string | null {
  const errors: string[] = [];
  if (settings.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!(180 <= settings.shell.sidebarWidth && settings.shell.sidebarWidth <= 520)) {
    errors.push("shell.sidebarWidth must be within 180..=520");
  }
  if (!(200 <= settings.shell.previewPaneWidth && settings.shell.previewPaneWidth <= 720)) {
    errors.push("shell.previewPaneWidth must be within 200..=720");
  }
  if (!(200 <= settings.shell.detailsPaneWidth && settings.shell.detailsPaneWidth <= 720)) {
    errors.push("shell.detailsPaneWidth must be within 200..=720");
  }
  if (!(0.75 <= settings.appearance.fontScale && settings.appearance.fontScale <= 1.5)) {
    errors.push("appearance.fontScale must be within 0.75..=1.5");
  }
  if (
    settings.appearance.accent !== "os" &&
    !/^#[0-9a-fA-F]{6}$/.test(settings.appearance.accent)
  ) {
    errors.push('appearance.accent must be "os" or a #rrggbb hex color');
  }
  if (settings.views.showProtectedOsFiles && !settings.views.showHidden) {
    errors.push("views.showProtectedOsFiles requires views.showHidden");
  }
  if (!(200 <= settings.general.springLoadDelayMs && settings.general.springLoadDelayMs <= 2000)) {
    errors.push("general.springLoadDelayMs must be within 200..=2000 ms");
  }
  const locations = ["home", "desktop", "documents", "downloads"];
  if (!locations.includes(settings.general.newTabLocation ?? "home")) {
    errors.push("general.newTabLocation must be home, desktop, documents or downloads");
  }
  if (!locations.includes(settings.general.newWindowLocation ?? "home")) {
    errors.push("general.newWindowLocation must be home, desktop, documents or downloads");
  }
  const sidebarSections = [
    "favorites",
    "quick",
    "locations",
    "tags",
    "smartFolders",
    "trash",
    "bookmarks",
  ];
  const sectionOrder = settings.sidebar.sectionOrder ?? [];
  if (
    new Set(sectionOrder).size !== sectionOrder.length ||
    sectionOrder.some((id) => !sidebarSections.includes(id))
  ) {
    errors.push("sidebar.sectionOrder contains unknown or duplicate sections");
  }
  const toolbarIds: readonly string[] = TOOLBAR_ITEM_IDS;
  const toolbarItems = settings.shell.toolbarItems ?? [];
  if (
    new Set(toolbarItems).size !== toolbarItems.length ||
    toolbarItems.some((id) => !toolbarIds.includes(id))
  ) {
    errors.push("shell.toolbarItems contains unknown or duplicate items");
  }
  const actionIds = new Set<string>();
  for (const action of settings.actions.customActions ?? []) {
    if (!action || typeof action.id !== "string" || actionIds.has(action.id)) {
      errors.push("actions.customActions contains duplicate or invalid ids");
      break;
    }
    actionIds.add(action.id);
    if (
      !/^[A-Za-z0-9._-]{1,80}$/.test(action.id) ||
      !action.name?.trim() ||
      !action.command?.trim() ||
      !Array.isArray(action.args)
    ) {
      errors.push("actions.customActions contains an invalid action definition");
      break;
    }
  }
  const extras = settings.extras;
  if (!extras) {
    errors.push("extras section is missing");
  } else {
    if (!["system", "colorful", "monochrome"].includes(extras.iconTheme)) {
      errors.push("extras.iconTheme is invalid");
    }
    if (!Array.isArray(extras.keybindings) || extras.keybindings.length > 100) {
      errors.push("extras.keybindings is invalid");
    } else {
      const seenActions = new Set<string>();
      for (const binding of extras.keybindings) {
        if (
          !/^[A-Za-z0-9._-]{1,60}$/.test(binding.action) ||
          seenActions.has(binding.action) ||
          !binding.combo?.trim() ||
          binding.combo.length > 80
        ) {
          errors.push("extras.keybindings contains an invalid override");
          break;
        }
        seenActions.add(binding.action);
      }
    }
    if (!Array.isArray(extras.workspaces) || extras.workspaces.length > 20) {
      errors.push("extras.workspaces is invalid");
    } else {
      const ids = new Set<string>();
      for (const workspace of extras.workspaces) {
        if (
          !/^[A-Za-z0-9._-]{1,60}$/.test(workspace.id) ||
          ids.has(workspace.id) ||
          !workspace.name?.trim() ||
          workspace.name.length > 80 ||
          !Array.isArray(workspace.tabs) ||
          workspace.tabs.length === 0 ||
          workspace.tabs.length > 100 ||
          workspace.activeIndex < 0 ||
          workspace.activeIndex >= workspace.tabs.length
        ) {
          errors.push("extras.workspaces contains an invalid workspace");
          break;
        }
        ids.add(workspace.id);
      }
    }
    if (!Array.isArray(extras.bookmarks) || extras.bookmarks.length > 100) {
      errors.push("extras.bookmarks is invalid");
    } else {
      const ids = new Set<string>();
      for (const bookmark of extras.bookmarks) {
        if (
          !bookmark.id?.trim() ||
          bookmark.id.length > 60 ||
          ids.has(bookmark.id) ||
          !bookmark.name?.trim() ||
          bookmark.name.length > 120
        ) {
          errors.push("extras.bookmarks contains an invalid bookmark");
          break;
        }
        ids.add(bookmark.id);
      }
    }
    if (!Array.isArray(extras.viewPresets) || extras.viewPresets.length > 30) {
      errors.push("extras.viewPresets is invalid");
    }
    if (!Array.isArray(extras.pinnedDestinations) || extras.pinnedDestinations.length > 30) {
      errors.push("extras.pinnedDestinations is invalid");
    } else {
      const ids = new Set<string>();
      for (const pin of extras.pinnedDestinations) {
        if (
          !pin?.id?.trim() ||
          pin.id.length > 60 ||
          ids.has(pin.id) ||
          !pin.name?.trim() ||
          pin.name.length > 120 ||
          !pin.path?.trim() ||
          pin.path.length > 1024
        ) {
          errors.push("extras.pinnedDestinations contains an invalid destination");
          break;
        }
        ids.add(pin.id);
      }
    }
    if (!Array.isArray(extras.recentDestinations) || extras.recentDestinations.length > 12) {
      errors.push("extras.recentDestinations is invalid");
    } else if (
      extras.recentDestinations.some(
        (path) => typeof path !== "string" || !path.trim() || path.length > 1024,
      )
    ) {
      errors.push("extras.recentDestinations contains an invalid path");
    }
  }
  const rawRepository = settings.updates.repository;
  const repository = rawRepository.trim();
  const validRepository =
    repository.length === 0 ||
    (repository === rawRepository &&
      /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository) &&
      !repository.split("/").some((part) => part === "." || part === ".."));
  if (!validRepository) {
    errors.push("updates.repository must be empty or a GitHub owner/name (letters, digits, . _ -)");
  }
  return errors.length > 0 ? errors.join("; ") : null;
}

function envelope(code: string, message: string, detail?: string): ErrorEnvelope {
  return { code, message, detail, retryable: false };
}

export function resetMockState(): void {
  memorySettings = null;
  mockClipboard = { paths: [], cut: false, internal: null };
  mockUpdateCheckResult = null;
  mockUpdateDownloadResult = null;
  mockFrontendErrors = [];
  mockOpenedUrls = [];
  mockFirstRun = false;
  mockSettingsExports.clear();
  mockDefaultFileManagerActive = false;
  mockShellExtensionInstalled = false;
  mockDesktopEntryInstalled = false;
  mockPlatformOverride = null;
  resetMockContent();
  resetMockOperations();
  resetMockBrowserState();
  resetMockPreviewState();
  resetMockSearchState();
  resetMockPhase10State();
  resetMockPhase11State();
  resetMockPhase12State();
  resetMockPhase14State();
  resetMockPhase15State();
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(MOCK_SHELL_INVOKES_KEY);
      localStorage.removeItem(MOCK_TERMINAL_KEY);
      localStorage.removeItem(MOCK_EDITOR_KEY);
      localStorage.removeItem(MOCK_SHARE_KEY);
      localStorage.removeItem(MOCK_ACTIONS_EXPORT_KEY);
      localStorage.removeItem(MOCK_FIRST_RUN_KEY);
    }
  } catch {
    // ignore
  }
}

function mockIcon(size: number): IconImage {
  const width = size;
  const height = size;
  const rgba = new Array<number>(width * height * 4).fill(0);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const edge = x < 1 || y < 1 || x >= width - 1 || y >= height - 1;
      if (edge) continue;
      rgba[idx] = 37;
      rgba[idx + 1] = 99;
      rgba[idx + 2] = 235;
      rgba[idx + 3] = 255;
      // Simple white two-chevron motif in the middle.
      const cx1 = Math.abs(y - height / 2) < height * 0.22;
      if (cx1 && Math.abs(x - width * 0.42 - Math.abs(y - height / 2)) < 1.2) {
        rgba[idx] = 255;
        rgba[idx + 1] = 255;
        rgba[idx + 2] = 255;
      }
    }
  }
  return { width, height, rgba, source: "mock" };
}

const mockVerbs: ShellVerb[] = [
  {
    id: 0,
    label: "Open with",
    isSeparator: false,
    isSubmenu: true,
    children: [
      { id: 11, label: "VS Code", isSeparator: false, isSubmenu: false },
      { id: 12, label: "Notepad", isSeparator: false, isSubmenu: false },
    ],
  },
  { id: 1, label: "Open", isSeparator: false, isSubmenu: false, canonical: "open" },
  { id: 2, label: "Copy", isSeparator: false, isSubmenu: false, canonical: "copy" },
  { id: 32, label: "Print", isSeparator: false, isSubmenu: false, canonical: "print" },
  { id: 33, label: "Share", isSeparator: false, isSubmenu: false, canonical: "share" },
  { id: 3, label: "", isSeparator: true, isSubmenu: false },
  { id: 4, label: "Properties", isSeparator: false, isSubmenu: false, canonical: "properties" },
  {
    id: 41,
    label: "7-Zip",
    isSeparator: false,
    isSubmenu: true,
    children: [
      { id: 42, label: "Add to archive…", isSeparator: false, isSubmenu: false },
      { id: 43, label: "Extract here", isSeparator: false, isSubmenu: false },
    ],
  },
];

// Phase 9 mock integration state (reset with resetMockState).
let mockDefaultFileManagerActive = false;
let mockShellExtensionInstalled = false;
let mockDesktopEntryInstalled = false;
let mockPlatformOverride: "windows" | "linux" | null = null;

export function mockSetPlatformOverride(platform: "windows" | "linux" | null): void {
  mockPlatformOverride = platform;
}

function mockIsWindows(): boolean {
  return mockPlatformOverride ? mockPlatformOverride === "windows" : isWindowsUa();
}

configureMockFsPlatform(mockIsWindows);
configurePhase10Platform(mockIsWindows);
configurePhase14Platform(mockIsWindows);
configurePhase15Platform(mockIsWindows);

const MOCK_SHELL_INVOKES_KEY = "kestrel.mock.shellInvokes";
const MOCK_TERMINAL_KEY = "kestrel.mock.terminalCalls";
const MOCK_EDITOR_KEY = "kestrel.mock.editorCalls";
const MOCK_SHARE_KEY = "kestrel.mock.shareCalls";

export function mockGetEditorCalls(): OpenEditorResult[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(MOCK_EDITOR_KEY);
    return raw ? (JSON.parse(raw) as OpenEditorResult[]) : [];
  } catch {
    return [];
  }
}

function pushMockLog(key: string, payload: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(key);
    const list = raw ? (JSON.parse(raw) as unknown[]) : [];
    list.push(payload);
    localStorage.setItem(key, JSON.stringify(list.slice(-50)));
  } catch {
    // ignore storage failures
  }
}

function mockPlatformCapabilities(): PlatformCapabilities {
  const windows = mockIsWindows();
  return {
    platform: windows ? "windows" : "linux",
    family: windows ? "windows" : "linux",
    supportsShellMenu: windows,
    supportsShellExtension: windows,
    supportsDefaultFileManager: true,
    supportsWsl: windows,
    supportsShare: true,
    supportsMounts: !windows,
    supportsUdisks: !windows,
    supportsDesktopLauncher: !windows,
    supportsKeyring: !windows,
    supportsPortal: !windows,
    supportsOsNotifications: true,
    supportsTaskbarOverlay: windows,
    supportsJumpList: windows,
    supportsHighContrast: true,
    supportsAccentColor: true,
    supportsLongPaths: windows,
    defaultFileManagerLabel: windows
      ? "Open folders with Kestrel when Windows asks"
      : "Make Kestrel the default file manager",
    supportsDriveTools: true,
    supportsMountImages: windows,
    supportsMapNetworkDrive: windows,
    supportsConnectToServer: !windows,
    supportsNetworkDiscovery: true,
    supportsCloudProviderActions: windows,
    supportsPortableDevices: false,
  };
}

function mockShellMenu(backgroundDir: string | null): ShellMenuResponse {
  const settings = readStoredSettings();
  if (!settings.integrations.shellVerbsEnabled) {
    return {
      verbs: [],
      cached: false,
      elapsedMs: 0,
      warning: "Shell context-menu verbs are disabled in Settings → Integrations.",
      isolation: "disabled",
    };
  }
  if (mockIsWindows()) {
    const verbs = mockVerbs.map((verb) => ({
      ...verb,
      children: verb.children?.map((child) => ({ ...child })),
    }));
    if (backgroundDir) {
      return {
        verbs: [
          {
            id: 51,
            label: "Open in Terminal",
            isSeparator: false,
            isSubmenu: false,
            canonical: "open-terminal",
          },
          {
            id: 52,
            label: "Give access to",
            isSeparator: false,
            isSubmenu: true,
            children: [{ id: 53, label: "Specific people…", isSeparator: false, isSubmenu: false }],
          },
          { id: 54, label: "", isSeparator: true, isSubmenu: false },
          {
            id: 55,
            label: "Properties",
            isSeparator: false,
            isSubmenu: false,
            canonical: "properties",
          },
        ],
        cached: false,
        elapsedMs: 4,
        warning: null,
        isolation: "mock",
      };
    }
    return {
      verbs,
      cached: false,
      elapsedMs: 4,
      warning: null,
      isolation: "mock",
    };
  }
  return {
    verbs: [
      { id: 1, label: "Open", isSeparator: false, isSubmenu: false, canonical: "open" },
      { id: 2, label: "Open With…", isSeparator: false, isSubmenu: false },
    ],
    cached: false,
    elapsedMs: 1,
    warning: null,
    isolation: "mock",
  };
}

function mockTerminals(): TerminalInfo[] {
  if (mockIsWindows()) {
    return [
      {
        id: "windows-terminal",
        name: "Windows Terminal",
        kind: "windows-terminal",
        available: true,
        preferred: true,
        path: "C:\\Windows\\System32\\wt.exe",
      },
      {
        id: "pwsh",
        name: "PowerShell 7",
        kind: "pwsh",
        available: true,
        preferred: false,
        path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      },
      {
        id: "powershell",
        name: "Windows PowerShell",
        kind: "powershell",
        available: true,
        preferred: false,
        path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      },
      {
        id: "cmd",
        name: "Command Prompt",
        kind: "cmd",
        available: true,
        preferred: false,
        path: "C:\\Windows\\System32\\cmd.exe",
      },
    ];
  }
  return [
    {
      id: "gnome-terminal",
      name: "GNOME Terminal",
      kind: "gnome-terminal",
      available: true,
      preferred: true,
      path: "/usr/bin/gnome-terminal",
    },
    {
      id: "konsole",
      name: "Konsole",
      kind: "konsole",
      available: true,
      preferred: false,
      path: "/usr/bin/konsole",
    },
    { id: "kitty", name: "kitty", kind: "kitty", available: false, preferred: false, path: null },
  ];
}

function mockEditors(): EditorInfo[] {
  const windows = mockIsWindows();
  return [
    {
      id: "vscode",
      name: "Visual Studio Code",
      command: "code",
      available: true,
      path: windows ? "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd" : "/usr/bin/code",
    },
    {
      id: "cursor",
      name: "Cursor",
      command: "cursor",
      available: true,
      path: windows
        ? "C:\\Users\\me\\AppData\\Local\\Programs\\cursor\\Cursor.exe"
        : "/usr/bin/cursor",
    },
    {
      id: "sublime",
      name: "Sublime Text",
      command: "subl",
      available: true,
      path: windows ? "C:\\Program Files\\Sublime Text\\subl.exe" : "/usr/bin/subl",
    },
    {
      id: "zed",
      name: "Zed",
      command: "zed",
      available: false,
      path: null,
    },
    {
      id: "idea",
      name: "IntelliJ IDEA",
      command: "idea",
      available: false,
      path: null,
    },
  ];
}

function mockWslDiscovery(): WslDiscovery {
  if (!mockIsWindows()) {
    return {
      available: false,
      distros: [],
      message: "WSL integration is only available on Windows.",
      source: "unavailable",
    };
  }
  return {
    available: true,
    distros: [
      {
        name: "Ubuntu",
        isDefault: true,
        state: "running",
        version: 2,
        windowsPath: "\\\\wsl.localhost\\Ubuntu\\",
        linuxPath: "/",
      },
    ],
    message: null,
    source: "mock",
  };
}

function mockResolveWslPath(path: string): WslPath | null {
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)\\(.*)$/i.exec(path);
  if (!match) return null;
  const distro = match[1] ?? "";
  const rest = (match[2] ?? "").replace(/\\/g, "/");
  const host = path.toLowerCase().startsWith("\\\\wsl$\\") ? "wsl$" : "wsl.localhost";
  return {
    distro,
    linuxPath: rest ? `/${rest}` : "/",
    windowsPath: path,
    host,
  };
}

const mockCancel = new Map<string, { cancelled: boolean }>();

export interface MockStreamOptions {
  path: string;
  requestId: string;
  batchSize: number;
  onBatch: (event: DirBatchEvent) => void;
}

export async function mockStreamDirectory(options: MockStreamOptions): Promise<StreamSummary> {
  const started = performance.now();
  const { path, requestId, batchSize, onBatch } = options;
  const cancelState = { cancelled: false };
  mockCancel.set(requestId, cancelState);
  const totalItems = 600;
  const safeBatch = Math.max(1, Math.min(batchSize, 5000));
  let items = 0;
  let batches = 0;
  let firstBatchMs: number | null = null;

  try {
    while (items < totalItems) {
      if (cancelState.cancelled) break;
      await new Promise((resolve) => setTimeout(resolve, 4));
      if (cancelState.cancelled) break;
      const count = Math.min(safeBatch, totalItems - items);
      const batch: StreamedEntry[] = [];
      for (let i = 0; i < count; i += 1) {
        const n = items + i;
        const isFolder = n % 17 === 0;
        const name = isFolder
          ? `Folder ${String(n).padStart(4, "0")}`
          : `file-${String(n).padStart(4, "0")}.txt`;
        batch.push({
          name,
          path: `${path}\\${name}`,
          kind: isFolder ? "folder" : "file",
          size: isFolder ? undefined : 1024 + n,
          modifiedMs: 1_765_000_000_000 - n * 1000,
          hidden: false,
          readOnly: false,
          isSymlink: false,
          extension: isFolder ? undefined : "txt",
        });
      }
      items += count;
      batches += 1;
      if (firstBatchMs === null) {
        firstBatchMs = performance.now() - started;
      }
      onBatch({ requestId, items: batch, isFinal: items >= totalItems });
    }
    const cancelled = cancelState.cancelled;
    if (!cancelled && batches === 0) {
      onBatch({ requestId, items: [], isFinal: true });
      batches = 1;
      firstBatchMs = performance.now() - started;
    }
    return {
      items,
      batches,
      cancelled,
      skippedErrors: 0,
      elapsedMs: performance.now() - started,
      firstBatchMs,
    };
  } finally {
    mockCancel.delete(requestId);
  }
}

export function mockCancelStream(requestId: string): boolean {
  const state = mockCancel.get(requestId);
  if (!state) return false;
  state.cancelled = true;
  return true;
}

export async function mockInvoke(
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  switch (command) {
    case "get_app_info": {
      const settings = readStoredSettings();
      const githubRepo = settings.updates.repository.trim();
      const repositoryUrl = githubRepo ? `https://github.com/${githubRepo}` : null;
      const info: AppInfo = {
        name: "Kestrel",
        version: "2.1.0",
        bundleId: "app.kestrel.desktop",
        os: isWindowsUa() ? "windows" : "linux",
        arch: "x86_64",
        portable: false,
        schemaVersion: settings.schemaVersion,
        paths: mockPaths(),
        settingsRecovery: null,
        updateChecksEnabled: settings.updates.updateChecksEnabled,
        developer: "Rajat Malik",
        portfolioUrl: "https://rajatmalik.dev",
        websiteUrl: "https://kestrel.rajatmalik.dev",
        globalShortcut: mockIsWindows() ? "Win+Shift+E" : "",
        license: "MIT",
        githubRepo,
        repositoryUrl,
        releasesUrl: repositoryUrl ? `${repositoryUrl}/releases` : null,
        issuesUrl: repositoryUrl ? `${repositoryUrl}/issues/new/choose` : null,
        packaged: false,
        buildSha: null,
        firstRun: readMockFirstRun(),
      };
      return info;
    }
    case "get_settings": {
      const stored = readStoredSettings();
      mockConfigureNearby(stored.nearbyTransfer);
      return stored;
    }
    case "update_settings": {
      const candidate = args?.settings as Settings | undefined;
      if (!candidate) throw envelope("INVALID_INPUT", "Missing settings payload.");
      const problem = validateSettings(candidate);
      if (problem) {
        throw envelope("INVALID_INPUT", "Settings validation failed.", problem);
      }
      writeStoredSettings(candidate);
      mockConfigureNearby(candidate.nearbyTransfer);
      return structuredClone(candidate);
    }
    case "reset_settings": {
      const section = (args?.section as string | null | undefined) ?? null;
      const defaults = createDefaultSettings();
      if (section === null) {
        writeStoredSettings(defaults);
        mockConfigureNearby(defaults.nearbyTransfer);
        return structuredClone(defaults);
      }
      const current = readStoredSettings();
      const key = section as keyof Settings;
      if (!(key in defaults) || key === "schemaVersion") {
        throw envelope("INVALID_INPUT", "Unknown settings section.", section);
      }
      Reflect.set(current, key, structuredClone(Reflect.get(defaults, key)));
      writeStoredSettings(current);
      mockConfigureNearby(current.nearbyTransfer);
      return structuredClone(current);
    }
    case "export_diagnostics_command": {
      const result: DiagnosticsResult = {
        path: `${mockPaths().dataDir}\\diagnostics\\kestrel-diagnostics-mock.zip`,
        files: 3,
        bytes: 4096,
      };
      return result;
    }
    case "spike_extract_icon": {
      const size = Number(args?.size ?? 48);
      return mockIcon(Number.isFinite(size) ? Math.max(16, Math.min(512, size)) : 48);
    }
    case "spike_list_context_menu":
      return mockVerbs.map((verb) => ({ ...verb }));
    case "spike_invoke_context_menu":
      return null;
    case "spike_start_drag_out": {
      const paths = (args?.paths as string[] | undefined) ?? [];
      if (paths.length === 0) {
        throw envelope("INVALID_INPUT", "Select at least one local path to drag.");
      }
      return "copy";
    }
    case "start_drag_out": {
      const paths = (args?.paths as string[] | undefined) ?? [];
      if (paths.length === 0) {
        throw envelope("INVALID_INPUT", "Select at least one local path to drag.");
      }
      return args?.allowMove === true ? "move" : "copy";
    }
    case "get_clipboard_files": {
      // Mock clipboard is shared with tests through mockSetClipboard.
      return mockGetClipboard();
    }
    case "set_clipboard_files": {
      const payload = (args?.payload as ClipboardPayload | undefined) ?? {
        paths: [],
        cut: false,
        internal: null,
      };
      mockClipboard = {
        paths: [...(payload.paths ?? [])],
        cut: payload.cut === true,
        internal: payload.internal ?? null,
      };
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("kestrel-clipboard-changed"));
      }
      return null;
    }
    case "get_volume_key":
      return mockVolumeKey(String(args?.path ?? ""));
    case "get_browser_bootstrap":
      return mockBootstrap(String(args?.windowLabel ?? "main"));
    case "get_browser_roots":
      return mockGetRoots();
    case "resolve_path_input": {
      const input = String(args?.input ?? "");
      if (input.trim().toLowerCase().startsWith("kestrel://volume/")) {
        const location = mockResolveVolumeUri(input);
        if (location) return location;
      }
      return mockResolvePathInput(input);
    }
    case "local_parent_location":
      return mockParentLocation(args?.location as TabLocation);
    case "cancel_stream":
      return mockCancelEntryStream(String(args?.requestId ?? ""));
    case "list_child_folders":
      return mockListChildFolders(String(args?.path ?? ""), args?.showHidden === true);
    case "open_item":
      return mockOpenItem(String(args?.path ?? ""));
    case "folder_structure":
      return mockFolderStructure(String(args?.path ?? ""));
    case "get_favorites":
      return mockGetFavorites();
    case "set_favorites":
      return mockSetFavorites((args?.items as never) ?? []);
    case "get_recents":
      return mockGetRecents();
    case "record_recent":
      return mockRecordRecent(
        String(args?.kind ?? "file"),
        String(args?.path ?? ""),
        String(args?.name ?? ""),
      );
    case "remove_recent":
      return mockRemoveRecent(String(args?.path ?? ""));
    case "clear_recents":
      return mockClearRecents();
    case "set_watched_paths":
      return null;
    case "create_kestrel_window":
      return mockCreateKestrelWindow((args?.location as TabLocation | null | undefined) ?? null);
    case "save_window_session":
      return mockSaveWindowSession(
        String(args?.windowLabel ?? "main"),
        args?.session as WindowSession,
      );
    case "close_window_session":
      return null;
    case "merge_all_windows":
      return mockMergeAllWindows(String(args?.keepLabel ?? "main"));
    case "take_cli_request":
      return null;
    case "get_native_icons": {
      const paths = (args?.paths as string[] | undefined) ?? [];
      const size = Number(args?.size ?? 48);
      return mockGetNativeIcons(paths, Number.isFinite(size) ? size : 48);
    }
    case "get_thumbnails": {
      const requests =
        (args?.requests as { requestId: string; path: string; size: number }[] | undefined) ?? [];
      return mockGetThumbnails(requests);
    }
    case "get_preview": {
      const previewPath = String(args?.path ?? "");
      if (previewPath.startsWith("volume-entry:")) {
        const volumePreview = mockGetVolumePreview(previewPath);
        if (volumePreview) return volumePreview;
      }
      return mockGetPreview(String(args?.requestId ?? ""), previewPath);
    }
    case "cancel_preview":
      return mockCancelPreview(String(args?.requestId ?? ""));
    case "get_preview_cache_info":
      return mockGetPreviewCacheInfo();
    case "clear_preview_cache":
      return mockClearPreviewCache();
    case "rotate_image":
      return mockRotateImage(
        String(args?.path ?? ""),
        (args?.direction as "left" | "right" | undefined) ?? "right",
        (args?.mode as "overwrite" | "copy" | undefined) ?? "overwrite",
      );
    case "undo_rotate_image":
      return mockUndoRotateImage(String(args?.undoId ?? ""));
    case "get_view_memory":
      return mockGetViewMemory(String(args?.provider ?? ""), String(args?.path ?? ""));
    case "save_view_memory":
      return mockSaveViewMemory(
        String(args?.provider ?? ""),
        String(args?.path ?? ""),
        (args?.prefs as never) ?? {},
      );
    case "remove_view_memory":
      return mockRemoveViewMemory(String(args?.provider ?? ""), String(args?.path ?? ""));
    case "reset_all_view_memory":
      return mockResetAllViewMemory();
    case "rename_view_memory":
      return mockRenameViewMemory(
        String(args?.provider ?? ""),
        String(args?.oldPath ?? ""),
        String(args?.newPath ?? ""),
      );
    case "prune_view_memory":
      return mockPruneViewMemory();
    case "calculate_folder_sizes": {
      const paths = (args?.paths as string[] | undefined) ?? [];
      return mockCalculateFolderSizes(paths);
    }
    // ---- Phase 5 — operations, Trash and undo --------------------------------
    case "start_operation": {
      const request = args?.request as OperationRequest;
      if (request?.volume) return mockStartVolumeOperation(request);
      return mockStartOperation(request);
    }
    case "list_operations":
      return [...mockListOperations(), ...mockListVolumeOperations()];
    case "pause_operation":
      return mockPauseOperation(String(args?.jobId ?? ""));
    case "resume_operation":
      return mockResumeOperation(String(args?.jobId ?? ""));
    case "cancel_operation": {
      const jobId = String(args?.jobId ?? "");
      if (jobId.startsWith("mock-vol-op-")) {
        return mockCancelVolumeOperation(jobId);
      }
      return mockCancelOperation(jobId);
    }
    case "resolve_operation_conflict": {
      const jobId = String(args?.jobId ?? "");
      const resolution = args?.resolution as ConflictResolution;
      if (jobId.startsWith("mock-vol-op-")) {
        return mockResolveVolumeOperationConflict(jobId, resolution);
      }
      return mockResolveOperationConflict(jobId, resolution);
    }
    case "resolve_operation_error":
      return mockResolveOperationError(
        String(args?.jobId ?? ""),
        args?.resolution as ErrorResolution,
      );
    case "get_operation_history":
      return mockGetOperationHistory();
    case "undo_operation":
      return mockUndoOperation();
    case "redo_operation":
      return mockRedoOperation();
    case "retry_failed_operation":
      return mockRetryFailedOperation(String(args?.jobId ?? ""));
    case "retry_operation_elevated":
      return mockRetryOperationElevated(String(args?.jobId ?? ""));
    case "remove_operation":
      return mockRemoveOperation(String(args?.jobId ?? ""));
    case "list_trash":
      return mockListTrash();
    case "run_trash_auto_purge":
      return mockRunTrashAutoPurge(args?.days as number | null | undefined);
    case "send_operation_notification":
      return false;
    case "get_operation_recovery":
      return mockGetOperationRecovery();
    case "acknowledge_operation_recovery":
      return mockAcknowledgeOperationRecovery();
    // ---- Phase 6 — metadata, tags, properties, Open With and templates -----
    case "extract_metadata":
      return mockExtractMetadata((args?.paths as string[] | undefined) ?? []);
    case "get_file_info": {
      const items = mockGetFileInfo((args?.paths as string[] | undefined) ?? []);
      return items.map((item) => {
        const link = mockInspectLink(item.path);
        return link ? { ...item, link } : item;
      });
    }
    case "update_file_attributes":
      return mockUpdateFileAttributes(
        String(args?.path ?? ""),
        (args?.patch as FileAttributesPatch | undefined) ?? {},
      );
    case "set_comments":
      return mockSetComments(
        (args?.paths as string[] | undefined) ?? [],
        String(args?.comments ?? ""),
      );
    case "list_tags":
      return mockListTags();
    case "create_tag":
      return mockCreateTag(String(args?.name ?? ""), String(args?.color ?? ""));
    case "update_tag":
      return mockUpdateTag(
        String(args?.id ?? ""),
        args?.name as string | null | undefined,
        args?.color as string | null | undefined,
      );
    case "delete_tag":
      return mockDeleteTag(String(args?.id ?? ""));
    case "set_tags":
      return mockSetTags(
        (args?.paths as string[] | undefined) ?? [],
        (args?.addTagIds as string[] | undefined) ?? [],
        (args?.removeTagIds as string[] | undefined) ?? [],
      );
    case "undo_tag_change":
      return mockUndoTagChange();
    case "get_tags_for_paths":
      return mockGetTagsForPaths((args?.paths as string[] | undefined) ?? []);
    case "list_tagged_items":
      return mockListTaggedItems(String(args?.tagId ?? ""));
    case "export_tags":
      return mockExportTags(args?.path as string | null | undefined);
    case "import_tags":
      return mockImportTags(args?.path as string | null | undefined);
    case "set_folder_customization":
      return mockSetFolderCustomization(
        String(args?.path ?? ""),
        args?.color as string | null | undefined,
        args?.label as string | null | undefined,
        args?.icon as string | null | undefined,
      );
    case "open_with_apps":
      return mockOpenWithApps(String(args?.path ?? ""));
    case "open_with_app":
    case "open_with_chooser":
    case "open_with_program":
    case "open_native_properties":
    case "apply_desktop_ini_icon":
    case "remove_desktop_ini_icon":
      return null;
    case "list_new_templates":
      return mockListNewTemplates();
    // ---- Phase 8 — search, index, Smart Folders and Gallery hub -------------
    case "search_items":
      return mockSearchItems(args?.request as never);
    case "cancel_search":
      return mockCancelSearch(String(args?.requestId ?? ""));
    case "get_index_status":
      return mockGetIndexStatus();
    case "add_index_location":
      return mockAddIndexLocation(String(args?.path ?? ""));
    case "remove_index_location":
      return mockRemoveIndexLocation(String(args?.path ?? ""));
    case "set_index_location_enabled":
      return mockSetIndexLocationEnabled(String(args?.path ?? ""), args?.enabled === true);
    case "set_index_paused":
      return mockSetIndexPaused(args?.paused === true);
    case "rebuild_index":
      return mockRebuildIndex();
    case "clear_index":
      return mockClearIndex();
    case "list_smart_folders":
      return mockListSmartFolders();
    case "save_smart_folder":
      return mockSaveSmartFolder(args?.input as never);
    case "delete_smart_folder":
      return mockDeleteSmartFolder(String(args?.id ?? ""));
    case "duplicate_smart_folder":
      return mockDuplicateSmartFolder(String(args?.id ?? ""));
    case "reorder_smart_folders":
      return mockReorderSmartFolders((args?.orderedIds as string[] | undefined) ?? []);
    case "export_smart_folders":
      return mockExportSmartFolders(args?.path as string | null | undefined);
    case "import_smart_folders":
      return mockImportSmartFolders(args?.path as string | null | undefined);
    case "list_recent_searches":
      return mockListRecentSearches();
    case "record_recent_search":
      return mockRecordRecentSearch(String(args?.query ?? ""));
    case "remove_recent_search":
      return mockRemoveRecentSearch(String(args?.query ?? ""));
    case "clear_recent_searches":
      return mockClearRecentSearches();
    case "get_gallery_sources":
      return mockGetGallerySources();
    case "add_gallery_source":
      return mockAddGallerySource(String(args?.path ?? ""));
    case "remove_gallery_source":
      return mockRemoveGallerySource(String(args?.path ?? ""));
    case "get_gallery_items":
      return mockGetGalleryItems(args?.request as never);
    // ---- Phase 9 — Windows shell and Linux desktop integration -------------
    case "get_platform_capabilities":
      return mockPlatformCapabilities();
    case "get_system_appearance":
      return {
        dark: false,
        highContrast: false,
        accentColor: "#0a7cff",
        fontFamily: isWindowsUa() ? "Segoe UI Variable" : "Cantarell",
        themeSource: "mock",
        accentSource: "mock",
      } satisfies SystemAppearance;
    case "get_icon_overlays": {
      const result: Record<string, IconOverlay[]> = {};
      for (const path of (args?.paths as string[] | undefined) ?? []) {
        const lower = path.toLowerCase();
        if (lower.endsWith(".lnk") || lower.endsWith(".desktop")) {
          result[path] = [{ kind: "shortcut", label: "Shortcut", overlayIndex: 1 }];
        } else if (lower.includes("readonly")) {
          result[path] = [{ kind: "readonly", label: "Read-only", overlayIndex: null }];
        }
      }
      return result;
    }
    case "get_shell_context_menu":
      return mockShellMenu((args?.backgroundDir as string | null | undefined) ?? null);
    case "invoke_shell_context_menu": {
      const invokePaths = (args?.paths as string[] | undefined) ?? [];
      const commandId = Number(args?.commandId ?? 0);
      pushMockLog(MOCK_SHELL_INVOKES_KEY, {
        paths: invokePaths,
        backgroundDir: args?.backgroundDir ?? null,
        commandId,
      });
      mockPhase10HandleShellInvoke(invokePaths, commandId);
      return null;
    }
    case "invalidate_shell_menu_cache":
      return null;
    case "list_terminals":
      return mockTerminals();
    case "open_in_terminal": {
      const path = String(args?.path ?? "");
      if (!path.trim()) throw envelope("INVALID_INPUT", "A path is required.");
      const terminals = mockTerminals();
      const overrideId = String(args?.overrideId ?? "").trim();
      const selected =
        terminals.find((item) => item.available && (item.id === overrideId || !overrideId)) ??
        terminals.find((item) => item.available);
      if (!selected) throw envelope("NOT_FOUND", "No supported terminal was found.");
      const result: OpenTerminalResult = {
        terminalId: selected.id,
        terminalName: selected.name,
        path,
        arguments:
          selected.kind === "gnome-terminal" ? [`--working-directory=${path}`] : ["-d", path],
      };
      pushMockLog(MOCK_TERMINAL_KEY, result);
      return result;
    }
    case "list_editors":
      return mockEditors();
    case "open_in_editor": {
      const paths = (args?.paths as string[] | undefined) ?? [];
      const editorId = String(args?.editorId ?? "").trim();
      if (!editorId) throw envelope("INVALID_INPUT", "Choose an editor first.");
      if (paths.length === 0) {
        throw envelope("INVALID_INPUT", "Select at least one file or folder to open.");
      }
      const editors = mockEditors();
      const editor = editors.find(
        (item) =>
          item.id.toLowerCase() === editorId.toLowerCase() ||
          item.command.toLowerCase() === editorId.toLowerCase(),
      );
      if (!editor) throw envelope("NOT_FOUND", "That editor is not in the supported list.");
      if (!editor.available) {
        throw envelope("NOT_FOUND", `${editor.name} was not detected on this computer.`);
      }
      const result: OpenEditorResult = {
        editorId: editor.id,
        editorName: editor.name,
        paths,
        command: editor.path ?? editor.command,
      };
      pushMockLog(MOCK_EDITOR_KEY, result);
      return result;
    }
    case "share_items": {
      const paths = (args?.paths as string[] | undefined) ?? [];
      if (paths.length === 0) {
        throw envelope("INVALID_INPUT", "Select at least one item to share.");
      }
      const result: ShareResult = {
        shared: true,
        method: mockIsWindows() ? "shell-share-verb" : "portal",
        detail: "Mock share sheet opened.",
      };
      pushMockLog(MOCK_SHARE_KEY, { paths, ...result });
      return result;
    }
    case "open_windows_shell_verb":
      pushMockLog(MOCK_SHELL_INVOKES_KEY, {
        paths: [args?.path ?? ""],
        verb: args?.verb ?? "",
      });
      return null;
    case "open_default_apps_settings":
    case "open_shortcut_location":
      return null;
    case "get_shell_extension_status":
      return {
        installed: mockShellExtensionInstalled,
        supported: mockIsWindows(),
        kind: mockIsWindows() ? "registry-verbs" : "unsupported",
        verbs: mockIsWindows() ? ["Open in Kestrel", "Open in new tab", "Open in new window"] : [],
        backupAvailable: mockShellExtensionInstalled,
        detail: "Mock per-user shell verbs.",
      } satisfies ShellExtensionStatus;
    case "install_shell_extension":
      if (!mockIsWindows()) throw envelope("PROVIDER_UNSUPPORTED", "Only available on Windows.");
      mockShellExtensionInstalled = true;
      return {
        installed: true,
        supported: true,
        kind: "registry-verbs",
        verbs: ["Open in Kestrel", "Open in new tab", "Open in new window"],
        backupAvailable: true,
        detail: "Mock per-user shell verbs.",
      } satisfies ShellExtensionStatus;
    case "uninstall_shell_extension":
      mockShellExtensionInstalled = false;
      return {
        installed: false,
        supported: mockIsWindows(),
        kind: mockIsWindows() ? "registry-verbs" : "unsupported",
        verbs: [],
        backupAvailable: false,
        detail: null,
      } satisfies ShellExtensionStatus;
    case "get_default_file_manager_status":
      return {
        supported: true,
        active: mockDefaultFileManagerActive,
        currentHandler: mockDefaultFileManagerActive
          ? mockIsWindows()
            ? "Kestrel.Open"
            : "kestrel.desktop"
          : mockIsWindows()
            ? "open"
            : "org.gnome.Nautilus.desktop",
        backupAvailable: mockDefaultFileManagerActive,
        explanation:
          "Mock opt-in integration. Restore reverts the previous shell default; desktops may still handle some flows themselves.",
        method: mockIsWindows() ? "registry" : "xdg-mime",
      } satisfies DefaultFileManagerStatus;
    case "set_default_file_manager": {
      mockDefaultFileManagerActive = args?.enabled === true;
      return {
        supported: true,
        active: mockDefaultFileManagerActive,
        currentHandler: mockDefaultFileManagerActive
          ? mockIsWindows()
            ? "Kestrel.Open"
            : "kestrel.desktop"
          : mockIsWindows()
            ? "open"
            : "org.gnome.Nautilus.desktop",
        backupAvailable: true,
        explanation:
          "Mock opt-in integration. Restore reverts the previous shell default; desktops may still handle some flows themselves.",
        method: mockIsWindows() ? "registry" : "xdg-mime",
      } satisfies DefaultFileManagerStatus;
    }
    case "get_wsl_distros":
      return mockWslDiscovery();
    case "get_wsl_path": {
      const distro = String(args?.distro ?? "");
      return distro ? `\\\\wsl.localhost\\${distro}\\` : null;
    }
    case "resolve_wsl_path":
      return mockResolveWslPath(String(args?.path ?? ""));
    case "open_wsl_terminal":
      pushMockLog(MOCK_TERMINAL_KEY, {
        terminalId: "wsl",
        distro: args?.distro ?? "",
        path: args?.linuxPath ?? "/",
      });
      return null;
    case "show_window_ready":
      return null;
    case "sync_window_theme":
    case "flash_taskbar":
      return false;
    case "list_recent_documents": {
      const docs: RecentDocument[] = mockIsWindows()
        ? [
            {
              path: "C:\\Users\\Mock\\Documents\\notes.txt",
              name: "notes.txt",
              mime: "text/plain",
              modifiedMs: 1_765_000_000_000,
              appName: "Notepad",
            },
          ]
        : [
            {
              path: "/home/mock/Documents/notes.txt",
              name: "notes.txt",
              mime: "text/plain",
              modifiedMs: 1_765_000_000_000,
              appName: "Text Editor",
            },
          ];
      return docs;
    }
    case "get_desktop_entry_status":
      return {
        installed: mockDesktopEntryInstalled,
        path: mockDesktopEntryInstalled
          ? "/home/mock/.local/share/applications/kestrel.desktop"
          : null,
        name: mockDesktopEntryInstalled ? "Kestrel" : null,
        iconPath: null,
      } satisfies DesktopEntryStatus;
    case "install_desktop_entry":
      if (mockIsWindows()) throw envelope("PROVIDER_UNSUPPORTED", "Only available on Linux.");
      mockDesktopEntryInstalled = true;
      return {
        installed: true,
        path: "/home/mock/.local/share/applications/kestrel.desktop",
        name: "Kestrel",
        iconPath: null,
      } satisfies DesktopEntryStatus;
    case "uninstall_desktop_entry":
      mockDesktopEntryInstalled = false;
      return {
        installed: false,
        path: null,
        name: null,
        iconPath: null,
      } satisfies DesktopEntryStatus;
    case "list_mounts": {
      if (mockIsWindows()) return [] as MountInfo[];
      return [
        {
          id: "/dev/sdb1",
          label: "USB Drive",
          mountPoint: "/media/mock/USB Drive",
          device: "/dev/sdb1",
          fsType: "exfat",
          totalBytes: 32_000_000_000,
          freeBytes: 20_000_000_000,
          removable: true,
          optical: false,
          transport: "usb",
          source: "udisks2",
        },
      ] satisfies MountInfo[];
    }
    case "mount_volume":
    case "unmount_volume":
    case "eject_volume":
      return null;
    // ---- Phase 10 — drives, This PC, network, cloud and devices ---------
    case "get_computer_overview":
      return mockGetComputerOverview();
    case "list_drives":
      return mockListDrives();
    case "get_drive_info":
      return mockGetDriveInfo(String(args?.id ?? ""));
    case "mount_drive":
      return mockMountDrive(String(args?.id ?? ""));
    case "unmount_drive":
      return mockUnmountDrive(String(args?.id ?? ""));
    case "eject_drive":
      return mockEjectDrive(String(args?.id ?? ""));
    case "get_drive_tools":
      return mockGetDriveTools(String(args?.id ?? ""));
    case "run_drive_tool":
      return mockRunDriveTool(String(args?.id ?? ""), String(args?.tool ?? ""));
    case "mount_disk_image":
      return mockMountDiskImage(String(args?.path ?? ""));
    case "discover_network":
      return mockDiscoverNetwork((args?.server as string | null | undefined) ?? null);
    case "connect_network":
      return mockConnectNetwork(args?.request as NetworkConnectionRequest);
    case "disconnect_network":
      return mockDisconnectNetwork(String(args?.id ?? ""));
    case "get_recent_servers":
      return mockGetRecentServers();
    case "remove_recent_server":
      return mockRemoveRecentServer(String(args?.uri ?? ""));
    case "clear_recent_servers":
      return mockClearRecentServers();
    case "get_cloud_roots":
      return mockGetCloudRoots();
    case "hide_cloud_root":
      return mockHideCloudRoot(String(args?.id ?? ""), args?.hidden === true);
    case "add_custom_cloud_root":
      return mockAddCustomCloudRoot(
        String(args?.path ?? ""),
        args?.label as string | null | undefined,
      );
    case "remove_custom_cloud_root":
      return mockRemoveCustomCloudRoot(String(args?.id ?? ""));
    case "get_cloud_file_status":
      return mockGetCloudFileStatus((args?.paths as string[] | undefined) ?? []);
    case "get_cloud_actions":
      return mockGetCloudActions((args?.paths as string[] | undefined) ?? []);
    case "open_system_file_manager":
      return mockOpenSystemFileManager(args?.path as string | null | undefined);
    // ---- Phase 11 — archives, shortcuts/aliases, compress and extract -----
    case "list_archive_directory":
      return mockListArchiveDirectory(
        args?.location as TabLocation,
        args?.password as string | null | undefined,
      );
    case "archive_parent_location":
      return mockArchiveParentLocation(args?.location as TabLocation);
    case "open_archive_entry":
      return mockOpenArchiveEntry(
        String(args?.archivePath ?? ""),
        String(args?.entry ?? ""),
        args?.password as string | null | undefined,
      );
    case "archive_temp_root":
      return mockArchiveTempRoot();
    case "list_link_targets":
      return mockListLinkTargets(String(args?.directory ?? ""));
    case "resolve_link":
      return mockResolveLink(String(args?.path ?? ""));
    case "create_link":
      return mockCreateLink(args?.request as CreateLinkRequest);
    case "update_link_target":
      return mockUpdateLinkTarget(String(args?.path ?? ""), String(args?.target ?? ""));
    case "open_link_target":
      return mockOpenLinkTarget(String(args?.path ?? ""));
    case "scan_compress_paths":
      return mockScanCompressPaths((args?.paths as string[] | undefined) ?? []);
    // ---- Phase 12: Nearby Transfer, custom actions, Quick Actions v2 ---------
    case "get_nearby_status":
      return mockGetNearbyStatus();
    case "discover_nearby_devices":
      return mockDiscoverNearbyDevices();
    case "start_nearby_send":
      return mockStartNearbySend(args?.request as StartNearbySendRequest);
    case "confirm_nearby_pairing":
      return mockConfirmNearbyPairing(String(args?.sessionId ?? ""), String(args?.code ?? ""));
    case "respond_nearby_offer":
      return mockRespondNearbyOffer(
        String(args?.pairingId ?? ""),
        args?.accept === true,
        args?.destination as string | null | undefined,
        args?.alwaysAllow as boolean | null | undefined,
        args?.senderDeviceId as string | null | undefined,
      );
    case "cancel_nearby_transfer":
      return mockCancelNearbyTransfer(String(args?.jobId ?? ""));
    case "pause_nearby_transfer":
      return mockPauseNearbyTransfer(String(args?.jobId ?? ""), args?.paused === true);
    case "list_nearby_transfers":
      return mockListNearbyTransfers();
    case "list_custom_actions":
      return mockListCustomActions(readStoredSettings());
    case "run_custom_action":
      return mockRunCustomAction(
        String(args?.actionId ?? ""),
        (args?.paths as string[] | undefined) ?? [],
        readStoredSettings(),
      );
    case "export_custom_actions": {
      const settings = readStoredSettings();
      const target = args?.path
        ? String(args.path)
        : `${mockPaths().configDir}\\kestrel-actions.json`;
      const json = JSON.stringify(settings.actions.customActions, null, 2);
      try {
        localStorage.setItem(MOCK_ACTIONS_EXPORT_KEY, json);
      } catch {
        // ignore storage failures
      }
      return { path: target, bytes: json.length };
    }
    case "import_custom_actions": {
      const settings = readStoredSettings();
      const target = args?.path
        ? String(args.path)
        : `${mockPaths().configDir}\\kestrel-actions.json`;
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(MOCK_ACTIONS_EXPORT_KEY);
      } catch {
        raw = null;
      }
      if (!raw) {
        throw envelope("NOT_FOUND", "The actions file could not be found.", target);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        throw envelope("INVALID_INPUT", "The actions file is not valid JSON.", String(error));
      }
      const incoming = Array.isArray(parsed)
        ? (parsed as Settings["actions"]["customActions"])
        : ((parsed as { actions?: Settings["actions"]["customActions"] })?.actions ?? null);
      if (!Array.isArray(incoming)) {
        throw envelope("INVALID_INPUT", "The actions file must contain a JSON array of actions.");
      }
      const merged = mockMergeCustomActionDefinitions(settings.actions.customActions, incoming);
      if (merged.imported > 0) {
        const next: Settings = {
          ...settings,
          actions: { ...settings.actions, customActions: merged.actions },
        };
        const problem = validateSettings(next);
        if (problem) {
          throw envelope("INVALID_INPUT", "Settings validation failed.", problem);
        }
        writeStoredSettings(next);
      }
      return {
        path: target,
        imported: merged.imported,
        skipped: merged.skipped,
        total: merged.actions.length,
      };
    }
    case "create_pdf_from_images":
      return mockCreatePdfFromImages(
        args?.request as Parameters<typeof mockCreatePdfFromImages>[0],
      );
    case "convert_image":
      return mockConvertImage(args?.request as Parameters<typeof mockConvertImage>[0]);
    case "undo_quick_action":
      return mockUndoQuickAction(String(args?.undoId ?? ""));
    case "export_settings": {
      const settings = readStoredSettings();
      const target = args?.path
        ? String(args.path)
        : `${mockPaths().configDir}\\kestrel-settings-export.json`;
      const json = JSON.stringify(settings, null, 2);
      mockSettingsExports.set(target, json);
      return { path: target, bytes: json.length };
    }
    case "import_settings": {
      const target = args?.path
        ? String(args.path)
        : `${mockPaths().configDir}\\kestrel-settings-export.json`;
      const raw = mockSettingsExports.get(target);
      if (!raw) {
        throw envelope("NOT_FOUND", "The settings export file could not be found.", target);
      }
      let parsed: Settings;
      try {
        parsed = JSON.parse(raw) as Settings;
      } catch (error) {
        throw envelope("INVALID_INPUT", "Settings import failed.", String(error));
      }
      const problem = validateSettings(parsed);
      if (problem) {
        throw envelope("INVALID_INPUT", "Settings import failed.", problem);
      }
      parsed.shell.toolbarItems = migrateLegacyToolbarItems(parsed.shell.toolbarItems);
      writeStoredSettings(parsed);
      mockConfigureNearby(parsed.nearbyTransfer);
      return structuredClone(parsed);
    }
    // ---- Phase 14: power features, plugins and deferred providers -----------
    case "plan_batch_rename":
      return mockPlanBatchRename(args?.request as Parameters<typeof mockPlanBatchRename>[0]);
    case "execute_batch_rename":
      return mockExecuteBatchRename(args?.plan as Parameters<typeof mockExecuteBatchRename>[0]);
    case "undo_power_action":
      return mockUndoPowerAction(String(args?.undoId ?? ""));
    case "list_power_undo":
      return mockListPowerUndo();
    case "compute_checksums":
      return mockComputeChecksums((args?.paths as string[] | undefined) ?? []);
    case "verify_checksum":
      return mockVerifyChecksum(String(args?.path ?? ""), String(args?.expected ?? ""));
    case "verify_checksum_manifest":
      return mockVerifyChecksumManifest(String(args?.manifestPath ?? ""));
    case "write_checksum_manifest":
      return mockWriteChecksumManifest(
        (args?.entries as Parameters<typeof mockWriteChecksumManifest>[0]) ?? [],
        String(args?.manifestPath ?? ""),
      );
    case "find_duplicates":
      return mockFindDuplicates(args?.request as Parameters<typeof mockFindDuplicates>[0]);
    case "compare_folders":
      return mockCompareFolders(args?.request as Parameters<typeof mockCompareFolders>[0]);
    case "apply_folder_sync":
      return mockApplyFolderSync(args?.request as Parameters<typeof mockApplyFolderSync>[0]);
    case "scan_disk_usage":
      return mockScanDiskUsage(args?.request as Parameters<typeof mockScanDiskUsage>[0]);
    case "split_file":
      return mockSplitFile(args?.request as Parameters<typeof mockSplitFile>[0]);
    case "join_files":
      return mockJoinFiles(args?.request as Parameters<typeof mockJoinFiles>[0]);
    case "secure_delete_paths":
      return mockSecureDeletePaths((args?.paths as string[] | undefined) ?? []);
    case "transform_image":
      return mockTransformImage(args?.request as Parameters<typeof mockTransformImage>[0]);
    case "save_image_data":
      return mockSaveImageData(args?.request as Parameters<typeof mockSaveImageData>[0]);
    case "media_tools_status":
      return mockMediaToolsStatus();
    case "trim_media":
      return mockTrimMedia(args?.request as Parameters<typeof mockTrimMedia>[0]);
    case "convert_media":
      return mockConvertMedia(args?.request as Parameters<typeof mockConvertMedia>[0]);
    case "pdf_page_count":
      return mockPdfPageCount(String(args?.path ?? ""));
    case "merge_pdfs":
      return mockMergePdfs(args?.request as Parameters<typeof mockMergePdfs>[0]);
    case "split_pdf":
      return mockSplitPdf(args?.request as Parameters<typeof mockSplitPdf>[0]);
    case "extract_pdf_pages":
      return mockExtractPdfPages(args?.request as Parameters<typeof mockExtractPdfPages>[0]);
    case "mark_pdf":
      return mockMarkPdf(args?.request as Parameters<typeof mockMarkPdf>[0]);
    case "list_plugins":
      return mockListPlugins();
    case "install_sample_plugins":
      return mockInstallSamplePlugins();
    case "set_plugin_enabled":
      return mockSetPluginEnabled(String(args?.pluginId ?? ""), args?.enabled === true);
    case "remove_plugin":
      return mockRemovePlugin(String(args?.pluginId ?? ""));
    case "run_plugin_action":
      return mockRunPluginAction(
        String(args?.pluginId ?? ""),
        String(args?.actionId ?? ""),
        (args?.paths as string[] | undefined) ?? [],
      );
    case "run_plugin_provider":
      return mockRunPluginProvider(
        String(args?.pluginId ?? ""),
        String(args?.kind ?? ""),
        String(args?.providerId ?? ""),
        (args?.paths as string[] | undefined) ?? [],
      );
    case "list_portable_devices":
      return mockListPortableDevices();
    case "open_portable_device":
      pushMockLog(MOCK_SHELL_INVOKES_KEY, { paths: [args?.path ?? ""], verb: "openPortable" });
      return null;
    case "list_libraries":
      return mockListLibraries();
    case "set_wsl_default_distro":
      pushMockLog(MOCK_TERMINAL_KEY, { action: "setDefault", distro: args?.distro ?? "" });
      return null;
    case "terminate_wsl_distro":
      pushMockLog(MOCK_TERMINAL_KEY, { action: "terminate", distro: args?.distro ?? "" });
      return null;
    case "launch_wsl_distro":
      pushMockLog(MOCK_TERMINAL_KEY, { action: "launch", distro: args?.distro ?? "" });
      return null;
    case "create_wsl_distro":
      pushMockLog(MOCK_TERMINAL_KEY, { action: "create", distro: args?.distro ?? "" });
      return null;
    case "import_wsl_distro":
      pushMockLog(MOCK_TERMINAL_KEY, {
        action: "import",
        distro: args?.distro ?? "",
        installLocation: args?.installLocation ?? "",
        tarPath: args?.tarPath ?? "",
        version: args?.version ?? 2,
      });
      return null;
    case "export_wsl_distro":
      pushMockLog(MOCK_TERMINAL_KEY, {
        action: "export",
        distro: args?.distro ?? "",
        tarPath: args?.tarPath ?? "",
      });
      return null;
    case "unregister_wsl_distro":
      pushMockLog(MOCK_TERMINAL_KEY, { action: "unregister", distro: args?.distro ?? "" });
      return null;
    case "list_external_index_connectors":
      return mockListExternalIndexConnectors();
    case "search_external_index":
      return mockSearchExternalIndex(
        String(args?.connector ?? ""),
        String(args?.query ?? ""),
        args?.limit as number | null | undefined,
      );
    // ---- Phase 15.1 — universal volume discovery (read-only) ----------------
    case "list_volume_devices":
      return mockListVolumeDevices();
    case "scan_volume_devices_elevated":
      return mockScanVolumeDevicesElevated();
    case "scan_volume_image":
      return mockScanVolumeImage(String(args?.path ?? ""));
    case "get_volume_helper_status":
      return mockGetVolumeHelperStatus();
    case "open_volume":
      return mockOpenVolume(
        String(args?.stableId ?? ""),
        args?.password as string | null | undefined,
        args?.selector as never,
      );
    case "enable_volume_write":
      return mockEnableVolumeWrite(args?.location as TabLocation, args?.remember === true);
    case "volume_location_info":
      return mockVolumeLocationInfo(args?.location as TabLocation);
    case "volume_parent_location":
      return mockVolumeParentLocation(args?.location as TabLocation);
    case "stage_volume_entry":
      return mockStageVolumeEntry(String(args?.entryId ?? ""));
    case "unlock_volume":
      return mockUnlockVolume(String(args?.stableId ?? ""), String(args?.password ?? ""));
    case "safely_eject_volume":
      return mockSafelyEjectVolume(String(args?.stableId ?? ""));
    // ---- Arke-inspired developer context: read-only Git status ----------------
    case "get_vcs_context":
      return mockGetVcsContext(String(args?.path ?? ""));
    // ---- Release-readiness: About, links, logs and logs and updates ---------
    case "open_external_url": {
      const url = String(args?.url ?? "");
      const allowed = url.startsWith("https://") || url === "mailto:contact@rajatmalik.dev";
      if (!allowed) {
        throw envelope("INVALID_INPUT", "Only HTTPS links can be opened.");
      }
      mockOpenedUrls.push(url);
      return null;
    }
    case "open_logs_folder":
      return null;
    case "log_frontend_error": {
      const report = args?.report as FrontendErrorReport | undefined;
      if (report) {
        mockFrontendErrors = [...mockFrontendErrors.slice(-49), { ...report }];
      }
      return null;
    }
    case "check_for_update": {
      const settings = readStoredSettings();
      const configured = readMockUpdateCheckResult();
      if (configured) return structuredClone(configured);
      const repository = settings.updates.repository.trim();
      if (!repository) {
        return {
          status: "not_configured",
          currentVersion: "2.1.0",
          channel: settings.updates.channel,
          repository: "",
          checkedAtMs: Date.now(),
          update: null,
        } satisfies UpdateCheckResult;
      }
      return {
        status: "up_to_date",
        currentVersion: "2.1.0",
        channel: settings.updates.channel,
        repository,
        checkedAtMs: Date.now(),
        update: null,
      } satisfies UpdateCheckResult;
    }
    case "download_update": {
      if (mockUpdateDownloadResult) return structuredClone(mockUpdateDownloadResult);
      const update = readMockUpdateCheckResult()?.update;
      if (!update?.asset) {
        throw envelope("INVALID_INPUT", "No update is ready to download. Check for updates again.");
      }
      const result: UpdateDownloadResult = {
        path: `${mockPaths().dataDir}\\updates\\${update.version}\\${update.asset.name}`,
        version: update.version,
        fileName: update.asset.name,
        bytes: update.asset.sizeBytes,
        sha256: "a".repeat(64),
        digestVerified: Boolean(update.asset.sha256),
        signatureVerified: Boolean(update.asset.signature),
      };
      mockUpdateDownloadResult = result;
      return structuredClone(result);
    }
    case "install_update":
      return null;
    case "open_store_updates":
      return null;
    default:
      throw envelope("INVALID_INPUT", `Unknown command: ${command}`);
  }
}
