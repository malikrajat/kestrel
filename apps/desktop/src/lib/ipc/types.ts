// Hand-maintained IPC contract types (fallback for tauri-specta 2.x RC; see ADR-001).
// Keep in lockstep with:
//   - apps/desktop/src-tauri/src/commands.rs
//   - crates/kestrel-core/src/{error,settings,paths,platform}.rs
//   - crates/kestrel-fs-local/src/lib.rs

export type ErrorCode =
  | "NOT_FOUND"
  | "ACCESS_DENIED"
  | "ALREADY_EXISTS"
  | "NOT_A_DIRECTORY"
  | "FILE_IN_USE"
  | "DISK_FULL"
  | "NAME_INVALID"
  | "NAME_TOO_LONG"
  | "NETWORK_UNAVAILABLE"
  | "PROVIDER_UNSUPPORTED"
  | "CANCELLED"
  | "INVALID_INPUT"
  | "ARCHIVE_CORRUPT"
  | "ARCHIVE_ENCRYPTED"
  | "ARCHIVE_UNSAFE"
  | "LINK_BROKEN"
  | "LINK_LOOP"
  | "PROTOCOL_MISMATCH"
  | "PAIRING_FAILED"
  | "INTERNAL";

export interface ErrorEnvelope {
  code: ErrorCode | string;
  message: string;
  detail?: string;
  retryable: boolean;
  location?: string;
}

export interface AppPaths {
  configDir: string;
  dataDir: string;
  cacheDir: string;
  logDir: string;
  portable: boolean;
}

export interface RecoveryNote {
  recoveredFromBackup: boolean;
  corruptFilePreservedAs?: string | null;
  reason: string;
  usedDefaults: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  bundleId: string;
  os: string;
  arch: string;
  portable: boolean;
  schemaVersion: number;
  paths: AppPaths;
  settingsRecovery?: RecoveryNote | null;
  updateChecksEnabled: boolean;
  developer: string;
  portfolioUrl: string;
  websiteUrl: string;
  globalShortcut: string;
  license: string;
  githubRepo: string;
  repositoryUrl?: string | null;
  releasesUrl?: string | null;
  issuesUrl?: string | null;
  packaged: boolean;
  buildSha?: string | null;
  firstRun: boolean;
}

export type ThemeSetting = "light" | "dark" | "system";
export type DensitySetting = "comfortable" | "compact";
export type ReducedMotionSetting = "system" | "reduce" | "allow";
export type ToolbarLabelsSetting = "auto" | "always" | "never";
export type KeyboardPreset = "windows" | "macos-style";
export type ViewMode =
  "icons" | "tiles" | "content" | "list" | "details" | "columns" | "rows" | "gallery";
export type LogLevel = "error" | "info" | "debug";

export interface GeneralSettings {
  defaultLocation: string;
  newTabLocation: string;
  newWindowLocation: string;
  openFoldersInTabs: boolean;
  restoreSession: boolean;
  singleInstance: boolean;
  keyboardPreset: KeyboardPreset;
  singleClickOpen: boolean;
  springLoadedFolders: boolean;
  springLoadDelayMs: number;
  confirmTrash: boolean;
  confirmEmptyTrash: boolean;
  confirmPermanentDelete: boolean;
  trashAutoPurgeDays: number;
  openWithChooserUnknown: boolean;
  onboardingCompleted: boolean;
}

export interface AppearanceSettings {
  theme: ThemeSetting;
  accent: string;
  density: DensitySetting;
  fontScale: number;
  reducedMotion: ReducedMotionSetting;
  toolbarLabels: ToolbarLabelsSetting;
}

export interface SidebarSettings {
  showFavorites: boolean;
  showRecents: boolean;
  showHome: boolean;
  showGallery: boolean;
  showLocations: boolean;
  showTags: boolean;
  showSmartFolders: boolean;
  showTrash: boolean;
  navigationTree: boolean;
  autoExpandCurrent: boolean;
  pathBarEnabled: boolean;
  showWsl: boolean;
  showDrives: boolean;
  showNetwork: boolean;
  showCloud: boolean;
  showStatusBar: boolean;
  showTabBar: boolean;
  sectionOrder: string[];
}

export type IconSizeKey = "small" | "medium" | "large" | "xlarge";
export type TextSizeKey = "small" | "medium" | "large";
export type GridSpacingKey = "compact" | "normal" | "wide";
export type LabelPosition = "bottom" | "right";
export type GroupKey =
  "none" | "kind" | "modified" | "created" | "size" | "tags" | "firstLetter" | "location";

export interface ColumnConfig {
  id: string;
  width: number;
  visible: boolean;
}

export interface FolderViewPrefs {
  viewMode?: ViewMode;
  iconSize?: IconSizeKey;
  textSize?: TextSizeKey;
  gridSpacing?: GridSpacingKey;
  labelPosition?: LabelPosition;
  showItemInfo?: boolean;
  showIconPreview?: boolean;
  relativeDates?: boolean;
  calculateAllSizes?: boolean;
  sortKey?: string;
  sortDir?: "asc" | "desc";
  groupBy?: GroupKey;
  stacks?: boolean;
  columns?: ColumnConfig[];
  columnWidth?: number;
  columnWidths?: Record<string, number>;
  galleryZoom?: number;
  /** Phase 14.08: per-folder default view preset binding. */
  presetId?: string | null;
}

export interface ClipboardPayload {
  paths: string[];
  cut: boolean;
  internal?: string | null;
}

export interface ThumbnailRequest {
  requestId: string;
  path: string;
  size: number;
}

export interface ViewSettings {
  defaultView: ViewMode;
  keepFoldersOnTop: boolean;
  showHidden: boolean;
  showProtectedOsFiles: boolean;
  showExtensions: boolean;
  warnExtensionChange: boolean;
  showCheckboxes: boolean;
  showItemInfo: boolean;
  showIconPreviews: boolean;
  alwaysShowIcons: boolean;
  showThumbnailOverlay: boolean;
  defaultIconSize: IconSizeKey;
  defaultTextSize: TextSizeKey;
  defaultGridSpacing: GridSpacingKey;
  relativeDates: boolean;
  calculateFolderSizes: boolean;
  showSyncNotifications: boolean;
}

export interface PreviewSettings {
  quickLookEnabled: boolean;
  slideshowIntervalMs: number;
  autoplayVideos: boolean;
  officeBuiltinExtraction: boolean;
  officeLibreofficeAdapter: boolean;
  libreofficePath: string;
  thumbnailCacheLimitMb: number;
}

export interface SearchSettings {
  defaultScope: string;
  indexedLocations: string[];
  contentIndexing: boolean;
  exclusionPatterns: string[];
  keepRecentSearches: boolean;
  indexLocationsEnabled: boolean;
  batteryAware: boolean;
}

export interface RecentsSettings {
  trackRecentFiles: boolean;
}

export interface OperationSettings {
  backgroundNotifications: boolean;
  osNotifications: boolean;
  preserveTimestamps: boolean;
  verifyCopy: boolean;
}

export interface TagsSettings {
  portableSync: boolean;
}

export interface IntegrationSettings {
  shellVerbsEnabled: boolean;
  defaultFileManager: boolean;
  terminalOverride: string;
  taskbarProgress: boolean;
  jumpList: boolean;
  flashTaskbarOnCompletion: boolean;
}

export interface NearbyTransferSettings {
  discoverable: boolean;
  deviceName: string;
  saveTo: string;
  allowedDevices: string[];
  deviceId: string;
}

export interface CustomActionDefinition {
  id: string;
  name: string;
  icon?: string;
  command: string;
  args: string[];
  workingDirectory: string;
  openTerminal: boolean;
  runHidden: boolean;
  confirmBeforeRun: boolean;
  shellMode: boolean;
}

export interface ActionsSettings {
  confirmExternalActions: boolean;
  customActions: CustomActionDefinition[];
}

export interface AdvancedSettings {
  logLevel: LogLevel;
  redactPaths: boolean;
  debugOverlay: boolean;
}

export interface UpdateSettings {
  channel: "stable" | "beta";
  autoCheck: boolean;
  updateChecksEnabled: boolean;
  repository: string;
  lastCheckedMs?: number | null;
}

export interface UpdateAsset {
  name: string;
  url: string;
  sizeBytes: number;
  sha256?: string | null;
  kind: string;
  recommended: boolean;
  /** Detached Ed25519 signature over the artifact's raw SHA-256 digest (signed manifest releases). */
  signature?: string | null;
}

export interface UpdateInfo {
  version: string;
  tag: string;
  name: string;
  notes: string;
  releaseUrl: string;
  publishedAt?: string | null;
  prerelease: boolean;
  asset?: UpdateAsset | null;
  assets: UpdateAsset[];
}

export interface UpdateCheckResult {
  status: "update_available" | "up_to_date" | "not_configured";
  currentVersion: string;
  channel: string;
  repository: string;
  checkedAtMs: number;
  update?: UpdateInfo | null;
}

export interface UpdateDownloadResult {
  path: string;
  version: string;
  fileName: string;
  bytes: number;
  sha256: string;
  digestVerified: boolean;
  signatureVerified: boolean;
}

export interface UpdateDownloadProgress {
  received: number;
  total?: number | null;
  percent?: number | null;
  fileName: string;
  phase: "downloading" | "verifying" | "ready";
}

export interface FrontendErrorReport {
  source: string;
  message: string;
  detail?: string | null;
  stack?: string | null;
  componentStack?: string | null;
  context?: string | null;
}

export interface ShellSettings {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  previewPaneWidth: number;
  detailsPaneWidth: number;
  previewPaneOpen: boolean;
  detailsPaneOpen: boolean;
  activeView: ViewMode;
  toolbarItems: string[];
}

export interface KeybindingOverride {
  action: string;
  combo: string;
}

export interface WorkspaceTabDefinition {
  location: TabLocation;
  title: string;
  viewMode?: ViewMode | null;
}

export interface WorkspaceDefinition {
  id: string;
  name: string;
  tabs: WorkspaceTabDefinition[];
  activeIndex: number;
}

export interface BookmarkDefinition {
  id: string;
  name: string;
  location: TabLocation;
}

export interface DestinationPin {
  id: string;
  name: string;
  path: string;
}

export interface ViewPreset {
  id: string;
  name: string;
  viewMode: ViewMode;
  iconSize: IconSizeKey;
  textSize: TextSizeKey;
  gridSpacing: GridSpacingKey;
  sortKey: string;
  sortDir: "asc" | "desc";
  groupBy: GroupKey;
  stacks: boolean;
}

export interface ExtrasSettings {
  iconTheme: "system" | "colorful" | "monochrome" | string;
  keybindings: KeybindingOverride[];
  workspaces: WorkspaceDefinition[];
  bookmarks: BookmarkDefinition[];
  viewPresets: ViewPreset[];
  pinnedDestinations: DestinationPin[];
  recentDestinations: string[];
}

export interface Settings {
  schemaVersion: number;
  general: GeneralSettings;
  appearance: AppearanceSettings;
  sidebar: SidebarSettings;
  views: ViewSettings;
  preview: PreviewSettings;
  search: SearchSettings;
  recents: RecentsSettings;
  operations: OperationSettings;
  tags: TagsSettings;
  integrations: IntegrationSettings;
  nearbyTransfer: NearbyTransferSettings;
  actions: ActionsSettings;
  advanced: AdvancedSettings;
  updates: UpdateSettings;
  shell: ShellSettings;
  extras: ExtrasSettings;
}

export interface DiagnosticsResult {
  path: string;
  files: number;
  bytes: number;
}

export interface IconImage {
  width: number;
  height: number;
  rgba: number[];
  source: string;
}

export interface ShellVerb {
  id: number;
  label: string;
  isSeparator: boolean;
  isSubmenu: boolean;
  children?: ShellVerb[];
  disabled?: boolean;
  checked?: boolean;
  canonical?: string | null;
  iconDataUrl?: string | null;
}

// ---------------------------------------------------------------------------
// Phase 9 — Windows shell and Linux desktop integration
// ---------------------------------------------------------------------------

export interface ShellMenuResponse {
  verbs: ShellVerb[];
  cached: boolean;
  elapsedMs: number;
  warning?: string | null;
  isolation: string;
}

export interface IconOverlay {
  kind: string;
  label: string;
  overlayIndex?: number | null;
}

export interface PlatformCapabilities {
  platform: "windows" | "linux" | string;
  family: string;
  supportsShellMenu: boolean;
  supportsShellExtension: boolean;
  supportsDefaultFileManager: boolean;
  supportsWsl: boolean;
  supportsShare: boolean;
  supportsMounts: boolean;
  supportsUdisks: boolean;
  supportsDesktopLauncher: boolean;
  supportsKeyring: boolean;
  supportsPortal: boolean;
  supportsOsNotifications: boolean;
  supportsTaskbarOverlay: boolean;
  supportsJumpList: boolean;
  supportsHighContrast: boolean;
  supportsAccentColor: boolean;
  supportsLongPaths: boolean;
  defaultFileManagerLabel: string;
  supportsDriveTools?: boolean;
  supportsMountImages?: boolean;
  supportsMapNetworkDrive?: boolean;
  supportsConnectToServer?: boolean;
  supportsNetworkDiscovery?: boolean;
  supportsCloudProviderActions?: boolean;
  supportsPortableDevices?: boolean;
}

// ---------------------------------------------------------------------------
// Phase 15.1 — universal volume discovery (read-only)
// ---------------------------------------------------------------------------

export type FsKind =
  | "fat12"
  | "fat16"
  | "fat32"
  | "exfat"
  | "ntfs"
  | "apfs"
  | "hfs"
  | "hfsplus"
  | "ext2"
  | "ext3"
  | "ext4"
  | "btrfs"
  | "xfs"
  | "refs"
  | "iso9660"
  | "udf"
  | "bitlocker"
  | "luks"
  | "swap"
  | "lvm2"
  | "unknown";

export type PartitionScheme = "gpt" | "mbr" | "apm" | "whole";

export interface FsDetection {
  kind: FsKind;
  label?: string | null;
  uuid?: string | null;
  version?: string | null;
  dirty?: boolean | null;
  note?: string | null;
}

export interface ScannedVolume {
  index: number;
  scheme: PartitionScheme;
  name: string;
  typeLabel: string;
  offset: number;
  size: number;
  bootable: boolean;
  fs: FsDetection;
  readSupported: boolean;
  writeSupported: boolean;
  accessNote: string;
  mountPoint?: string | null;
  mounted: boolean;
  osReadOnly: boolean;
  /** Phase 15.2 opaque stable volume id (`vol-<hex>`), used by the volume provider. */
  stableId?: string;
}

export interface VolumeDevice {
  id: string;
  name: string;
  kind: string;
  transport: string;
  size: number;
  scheme: PartitionScheme;
  tableName: string;
  volumes: ScannedVolume[];
  warnings: string[];
  rawAccess: boolean;
  elevated: boolean;
  serial?: string | null;
}

export interface VolumeDeviceList {
  devices: VolumeDevice[];
  warnings: string[];
  elevated: boolean;
  canScanElevated: boolean;
  elevatedHint: string;
  hostPlatform: string;
}

export interface VolumeImageScan {
  path: string;
  fileName: string;
  size: number;
  scheme: PartitionScheme;
  tableName: string;
  sectorSize: number;
  volumes: ScannedVolume[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Phase 15.2–15.05 — universal volume browser/write/helper flows
// ---------------------------------------------------------------------------

export interface FsCapabilities {
  read: boolean;
  write: boolean;
  create: boolean;
  rename: boolean;
  delete: boolean;
  caseInsensitive: boolean;
  maxNameUtf16: number;
  maxFileSize?: number | null;
  helperRequired: boolean;
}

export interface VolumeInfo {
  kind: FsKind;
  label?: string | null;
  uuid?: string | null;
  capacity: number;
  freeBytes?: number | null;
  dirty: boolean;
  journaled: boolean;
  blockSize: number;
  readOnlyReason?: string | null;
}

export interface OpenedVolume {
  location: TabLocation;
  info: VolumeInfo;
  capabilities: FsCapabilities;
  writeEnabled: boolean;
  writeAvailable: boolean;
  dirty: boolean;
  note?: string | null;
}

export interface VolumeChoice {
  stableId: string;
  name: string;
  uuid?: string | null;
  index: number;
  encrypted: boolean;
  note?: string | null;
}

export type OpenVolumeResponse =
  | { kind: "opened"; volume: OpenedVolume }
  | {
      kind: "choose";
      containerLabel: string;
      containerUuid?: string | null;
      volumes: VolumeChoice[];
    };

export type HelperVolumeSelector =
  | { kind: "index"; index: number }
  | { kind: "uuid"; uuid: string }
  | { kind: "name"; name: string };

export interface HelperCapabilities {
  apfs: boolean;
  hfsplus: boolean;
  filevault: boolean;
  bitlocker: boolean;
  luks: boolean;
  ext4Write: boolean;
  hfsplusWrite: boolean;
  notes: string[];
}

export interface VolumeHelperStatus {
  available: boolean;
  capabilities?: HelperCapabilities | null;
}

export interface StagedVolumeEntry {
  path: string;
  name: string;
  isFolder: boolean;
  size: number;
}

export type HelperResponse =
  | { status: "error"; code: string; message: string; detail?: string | null }
  | { status: string; [key: string]: unknown };

// ---------------------------------------------------------------------------
// Phase 10 — drives, This PC, network, cloud and devices
// ---------------------------------------------------------------------------

export interface DriveInfo {
  id: string;
  label: string;
  name: string;
  mountPoint: string;
  mountLabel: string;
  fsType: string;
  kind: "fixed" | "removable" | "optical" | "network" | "ramdisk" | "root" | "unknown" | string;
  mediaType: "ssd" | "hdd" | "removable" | "optical" | "network" | "root" | "unknown" | string;
  device: string;
  totalBytes?: number | null;
  freeBytes?: number | null;
  readOnly: boolean;
  removable: boolean;
  optical: boolean;
  network: boolean;
  ejectable: boolean;
  canUnmount: boolean;
  canMount: boolean;
  mountState: "mounted" | "unmounted" | string;
  source: string;
  detail?: string | null;
}

export interface DriveToolInfo {
  id: string;
  label: string;
  description: string;
  destructive: boolean;
  available: boolean;
  unavailableReason?: string | null;
}

export interface PortableDeviceInfo {
  id: string;
  name: string;
  kind: string;
  detail?: string | null;
  /** Phase 14.07 shell namespace / GVFS path for the system-file-manager fallback. */
  path?: string | null;
  canBrowse?: boolean;
}

export interface PortableDevicesInfo {
  deferred: boolean;
  note: string;
  fallbackLabel: string;
  items: PortableDeviceInfo[];
}

export interface CloudRoot {
  id: string;
  provider: string;
  label: string;
  path: string;
  kind: string;
  icon: string;
  exists: boolean;
  hidden: boolean;
  webUrl?: string | null;
  detail?: string | null;
  source: string;
}

export interface CloudFileStatus {
  path: string;
  cloud: boolean;
  provider?: string | null;
  rootId?: string | null;
  onlineOnly: boolean;
  alwaysKeep: boolean;
  availability: "available" | "online-only" | "always-available" | "unknown" | string;
  attributes: string[];
  label?: string | null;
  detail?: string | null;
}

export interface CloudProviderAction {
  id: string;
  label: string;
  kind: "shell" | "open-folder" | "open-web" | string;
  commandId?: number | null;
  target?: string | null;
  detail?: string | null;
}

export interface NetworkResource {
  id: string;
  name: string;
  path: string;
  kind: "server" | "share" | "workgroup" | "host" | string;
  comment?: string | null;
  isContainer: boolean;
}

export interface NetworkDiscovery {
  available: boolean;
  resources: NetworkResource[];
  message?: string | null;
  source: string;
}

export interface NetworkConnectionRequest {
  uri: string;
  driveLetter?: string | null;
  username?: string | null;
  password?: string | null;
  remember?: boolean;
  bookmark?: boolean;
}

export interface NetworkConnection {
  id: string;
  uri: string;
  localPath: string;
  display: string;
  mappedDrive: boolean;
  remembered: boolean;
  detail?: string | null;
}

export interface RecentServer {
  uri: string;
  label: string;
  lastUsedMs: number;
}

export interface ComputerOverview {
  title: string;
  platform: string;
  folders: StandardLocation[];
  drives: DriveInfo[];
  cloudRoots: CloudRoot[];
  portableDevices: PortableDevicesInfo;
}

export interface SystemAppearance {
  dark: boolean;
  highContrast: boolean;
  accentColor?: string | null;
  fontFamily?: string | null;
  themeSource: string;
  accentSource: string;
}

export interface TerminalInfo {
  id: string;
  name: string;
  kind: string;
  available: boolean;
  preferred: boolean;
  path?: string | null;
}

export interface OpenTerminalResult {
  terminalId: string;
  terminalName: string;
  path: string;
  arguments: string[];
}

export interface EditorInfo {
  id: string;
  name: string;
  command: string;
  available: boolean;
  path?: string | null;
}

export interface OpenEditorResult {
  editorId: string;
  editorName: string;
  paths: string[];
  command: string;
}

export interface FolderStructureResult {
  rootName: string;
  text: string;
  entries: number;
  truncated: boolean;
  maxDepth: number;
  maxEntries: number;
}

export interface ShareResult {
  shared: boolean;
  method: string;
  detail?: string | null;
}

export interface ShellExtensionStatus {
  installed: boolean;
  supported: boolean;
  kind: string;
  verbs: string[];
  backupAvailable: boolean;
  detail?: string | null;
}

export interface DefaultFileManagerStatus {
  supported: boolean;
  active: boolean;
  currentHandler?: string | null;
  backupAvailable: boolean;
  explanation: string;
  method: string;
}

export interface WslDistro {
  name: string;
  isDefault: boolean;
  state: string;
  version?: number | null;
  windowsPath: string;
  linuxPath: string;
}

export interface WslDiscovery {
  available: boolean;
  distros: WslDistro[];
  message?: string | null;
  source: string;
}

export interface WslPath {
  distro: string;
  linuxPath: string;
  windowsPath: string;
  host: string;
}

export interface RecentDocument {
  path: string;
  name: string;
  mime: string;
  modifiedMs?: number | null;
  appName?: string | null;
}

export interface DesktopEntryStatus {
  installed: boolean;
  path?: string | null;
  name?: string | null;
  iconPath?: string | null;
}

export interface MountInfo {
  id: string;
  label: string;
  mountPoint: string;
  device: string;
  fsType: string;
  totalBytes?: number | null;
  freeBytes?: number | null;
  removable: boolean;
  optical: boolean;
  transport: string;
  source: string;
}

export interface StreamedEntry {
  name: string;
  path: string;
  kind: "file" | "folder" | "symlink" | "other";
  size?: number;
  modifiedMs?: number;
  createdMs?: number;
  hidden: boolean;
  readOnly: boolean;
  isSymlink: boolean;
  extension?: string;
}

export interface StreamSummary {
  items: number;
  batches: number;
  cancelled: boolean;
  skippedErrors: number;
  elapsedMs: number;
  firstBatchMs?: number | null;
}

export interface DirBatchEvent {
  requestId: string;
  items: StreamedEntry[];
  isFinal: boolean;
}

// ---------------------------------------------------------------------------
// Phase 2 — local browsing, navigation, tabs/windows, sidebar, session
// ---------------------------------------------------------------------------

export type LinkKind = "lnk" | "desktop" | "symlink" | "url";

export interface LinkItem {
  path: string;
  name: string;
  kind: LinkKind;
  target?: string | null;
  targetKind: "file" | "folder" | "url" | "missing" | "unknown" | string;
  targetDisplay: string;
  broken: boolean;
  loopDetected?: boolean;
  editable: boolean;
  detail?: string | null;
}

export interface CreateLinkRequest {
  directory: string;
  target: string;
  mode?: "default" | "link" | "symlink" | string | null;
  name?: string | null;
}

export interface LinkTargetEntry {
  name: string;
  path: string;
  kind: "folder" | "file";
}

export interface ArchiveListResult {
  entries: Entry[];
  format: string;
  formatLabel: string;
  totalEntries: number;
  totalUncompressed: number;
  encrypted: boolean;
  encryptedHeaders: boolean;
  warnings: string[];
  rarAdapter: boolean;
}

export interface ArchiveParentInfo {
  location: TabLocation;
  select?: string | null;
}

export interface CompressScanResult {
  files: number;
  folders: number;
  bytes: number;
}

export type TabProvider =
  | "local"
  | "home"
  | "recents"
  | "trash"
  | "tag"
  | "search"
  | "smart-folder"
  | "gallery"
  | "computer"
  | "network"
  | "archive"
  | "volume";

export interface TabLocation {
  provider: TabProvider;
  path: string;
  display: string;
}

export type EntryKind =
  | "file"
  | "folder"
  | "symlink"
  | "junction"
  | "alias"
  | "archive"
  | "drive"
  | "share"
  | "cloud-placeholder"
  | "other";

export interface Entry {
  id: string;
  location: TabLocation;
  name: string;
  kind: EntryKind;
  size?: number;
  modifiedMs?: number;
  createdMs?: number;
  /** Optional richer metadata hydrated/derived in later phases. */
  addedMs?: number;
  tags?: string[];
  dimensions?: string;
  durationMs?: number;
  title?: string;
  author?: string;
  artist?: string;
  album?: string;
  comments?: string;
  hidden: boolean;
  readOnly: boolean;
  isSystem: boolean;
  isSymlink: boolean;
  mime?: string;
  kindLabel?: string;
  extension?: string;
  /** Phase 5 Trash view fields (present for entries from the Trash provider). */
  originalPath?: string;
  deletedMs?: number;
  trashId?: string;
  trashError?: string;
  /** Phase 6 app-level folder customization (color/label overlays). */
  folderColor?: string;
  folderLabel?: string;
  /** Phase 6 Tag view: item path is currently missing/offline. */
  missing?: boolean;
  /** Phase 8 search results: matched-content snippet. */
  snippet?: string;
  /** Phase 10 cloud sync placeholder status (hydrated per visible cloud item). */
  cloudStatus?: CloudFileStatus;
  /** Phase 11 archive entries: compressed size and ratio percentage. */
  compressedSize?: number;
  compressionRatio?: number;
  /** Phase 11 shortcut/alias resolution info for link items. */
  link?: LinkItem;
}

/** Native read-only Git working-copy context (no `git` process is executed). */
export type VcsEntryStatus = "conflicted" | "changed";

export type VcsEntryKind =
  | "bothModified"
  | "deletedByThem"
  | "deletedByUs"
  | "bothDeleted"
  | "modified"
  | "containsConflicts"
  | "containsChanges";

export interface VcsEntry {
  name: string;
  status: VcsEntryStatus;
  kind: VcsEntryKind;
  conflicts: number;
  changes: number;
}

export interface VcsContext {
  root: string;
  name: string;
  branch: string;
  detached: boolean;
  operation: string | null;
  operationStep: number | null;
  operationTotal: number | null;
  entries: VcsEntry[];
  conflictCount: number;
  changedCount: number;
  indexReadable: boolean;
  indexPresent: boolean;
}

// ---------------------------------------------------------------------------
// Phase 5 — file operation engine, Trash and undo
// ---------------------------------------------------------------------------

export type OperationKind =
  | "copy"
  | "move"
  | "trash"
  | "delete"
  | "restore"
  | "deleteFromTrash"
  | "emptyTrash"
  | "create"
  | "rename"
  | "duplicate"
  | "newFolderWithItems"
  | "extract"
  | "compress";

export interface OperationRequest {
  kind: OperationKind;
  sources: string[];
  destination?: string | null;
  preserveTimestamps?: boolean | null;
  verifyCopy?: boolean | null;
  /** Phase 6: name for create/rename or base folder name for newFolderWithItems. */
  name?: string | null;
  /** Phase 6 create template: "folder" | "textDocument" | template file path. */
  template?: string | null;
  /** Phase 11: archive location path chain for extract. */
  archive?: string | null;
  /** Phase 11: selected archive entry paths for extract (empty = all/current). */
  entries?: string[];
  /** Phase 11 compress format: "zip" | "7z" | "tar.gz" | "tar". */
  format?: string | null;
  /** Phase 11 compress level: "store" | "fast" | "normal" | "maximum". */
  level?: string | null;
  /** Phase 11 optional archive password (never persisted). */
  password?: string | null;
  /** Phase 11 extract: allow internal symlinks (default safe skip). */
  allowSymlinks?: boolean | null;
  /** Phase 15 volume folder location path for copy-out/copy-in/create/rename/delete. */
  volume?: string | null;
}

export interface TagRecord {
  id: string;
  name: string;
  color: string;
  builtin: boolean;
  count: number;
}

export interface TagMutationResult {
  updated: number;
  portableWritten: number;
  portableSkipped: number;
  canUndo: boolean;
}

export interface TagTransferResult {
  path: string;
  tags: number;
  assignments: number;
}

export interface TaggedItemInfo {
  path: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  modifiedMs?: number;
  tags: string[];
  missing: boolean;
  error?: string;
}

export interface FolderCustomization {
  color?: string;
  label?: string;
  icon?: string;
}

export interface MetadataField {
  label: string;
  value: string;
}

export interface ExtractedMetadata {
  mime?: string;
  kindLabel?: string;
  dimensions?: string;
  durationMs?: number;
  title?: string;
  author?: string;
  artist?: string;
  album?: string;
  width?: number;
  height?: number;
  bitrateKbps?: number;
  sampleRateHz?: number;
  pageCount?: number;
  sheetCount?: number;
  slideCount?: number;
  codec?: string;
  encoding?: string;
  dateTaken?: string;
  camera?: string;
  orientation?: number;
  gps?: string;
  details?: MetadataField[];
}

export interface FileIdentity {
  key: string;
  volumeId: string;
  fileId: string;
}

export interface FileAttributesInfo {
  readOnly: boolean;
  hidden: boolean;
  system: boolean;
  archive: boolean;
  executable: boolean;
  mode?: number;
  owner?: string;
  group?: string;
}

export interface FileAttributesPatch {
  readOnly?: boolean;
  hidden?: boolean;
  executable?: boolean;
  mode?: number;
  system?: boolean;
  archive?: boolean;
}

export interface FilePropertiesInfo {
  path: string;
  name: string;
  kind: "file" | "folder" | "symlink";
  kindLabel: string;
  mime?: string;
  location: string;
  size: number;
  sizeOnDisk: number;
  createdMs?: number;
  modifiedMs?: number;
  accessedMs?: number;
  itemCount?: number;
  attributes: FileAttributesInfo;
  identity: FileIdentity;
  tags: TagRecord[];
  comments?: string;
  metadata?: ExtractedMetadata;
  portableSyncEnabled: boolean;
  portableMetadataPresent: boolean;
  folderCustomization?: FolderCustomization;
  link?: LinkItem;
}

export interface OpenWithApp {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface NewTemplate {
  id: string;
  label: string;
  extension?: string;
  kind: string;
  source: string;
  templatePath?: string;
}

export type JobStatus =
  | "queued"
  | "running"
  | "paused"
  | "waitingConflict"
  | "waitingError"
  | "completed"
  | "completedWithErrors"
  | "cancelled"
  | "failed";

export type JobOrigin = "user" | "undo" | "redo";
export type OperationItemStatus =
  "pending" | "active" | "done" | "skipped" | "failed" | "cancelled";

export interface JobErrorRecord {
  path: string;
  destination?: string;
  code: string;
  message: string;
  detail?: string;
  retryable: boolean;
}

export interface JobItem {
  id: string;
  source: string;
  destination?: string;
  name: string;
  kind: "file" | "folder";
  status: OperationItemStatus;
  bytesTotal: number;
  bytesDone: number;
  error?: JobErrorRecord;
}

export interface ConflictInfo {
  id: string;
  sourcePath: string;
  destinationPath: string;
  sourceKind: "file" | "folder";
  destinationKind: "file" | "folder";
  sourceSize: number;
  destinationSize: number;
  sourceModifiedMs?: number | null;
  destinationModifiedMs?: number | null;
  canMerge: boolean;
}

export type ConflictAction = "replace" | "skip" | "keepBoth" | "merge";

export interface ConflictResolution {
  conflictId: string;
  action: ConflictAction;
  applyToAll?: boolean;
}

export interface ErrorPrompt {
  id: string;
  path: string;
  destination?: string;
  error: JobErrorRecord;
  canElevate?: boolean;
}

export type ErrorAction = "retry" | "skip" | "skipAll" | "cancel" | "retryElevated";

export interface ErrorResolution {
  errorId: string;
  action: ErrorAction;
}

export interface OperationSummary {
  completed: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  errors: JobErrorRecord[];
}

export interface OperationJob {
  id: string;
  kind: OperationKind;
  origin: JobOrigin;
  status: JobStatus;
  sources: string[];
  destination?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  items: JobItem[];
  totalItems: number;
  completedItems: number;
  skippedItems: number;
  failedItems: number;
  bytesTotal: number;
  bytesDone: number;
  currentPath?: string;
  bytesPerSec: number;
  etaMs?: number;
  pendingConflict?: ConflictInfo;
  pendingError?: ErrorPrompt;
  summary?: OperationSummary;
  createdPaths?: string[];
  undoable: boolean;
  canRetryFailed: boolean;
  cancelRequested?: boolean;
  warnings?: string[];
  elevated?: boolean;
}

export interface HistoryDescriptor {
  kind: OperationKind;
  itemCount: number;
  destinationName?: string;
}

export interface HistoryState {
  undo?: HistoryDescriptor | null;
  redo?: HistoryDescriptor | null;
}

export interface OperationRecoveryInfo {
  incompleteJobs: OperationJob[];
  cleanedTempFiles: string[];
  message: string;
}

export interface TrashEntryInfo {
  id: string;
  name: string;
  kind: "file" | "folder";
  originalPath: string;
  deletedMs: number;
  size: number;
  error?: string;
}

export interface DirEntryBatchEvent {
  requestId: string;
  entries: Entry[];
  isFinal: boolean;
}

export interface StandardLocation {
  id: string;
  label: string;
  path: string;
}

export interface RootInfo {
  path: string;
  label: string;
  kind: string;
  detail?: string;
  freeBytes?: number;
  totalBytes?: number;
}

export interface FavoriteItem {
  id: string;
  path: string;
  name: string;
  kind: "folder" | "file";
}

export interface RecentItem {
  path: string;
  name: string;
  kind: "file" | "folder";
  accessedAtMs: number;
  exists?: boolean;
}

export interface HistoryEntrySession {
  location: TabLocation;
  selection: string[];
  anchorId?: string | null;
}

export interface TabSession {
  location: TabLocation;
  title: string;
  history: HistoryEntrySession[];
  historyIndex: number;
  activeView?: string | null;
  pane?: string | null;
  pinned?: boolean;
}

export interface SplitSession {
  enabled: boolean;
  orientation: "horizontal" | "vertical" | string;
  ratio: number;
  linkedNavigation: boolean;
  activePane: string;
  secondaryActiveIndex: number;
}

export interface WindowSession {
  tabs: TabSession[];
  activeTabIndex: number;
  split?: SplitSession | null;
}

export interface BrowserBootstrap {
  platform: string;
  home: string;
  standardLocations: StandardLocation[];
  roots: RootInfo[];
  favorites: FavoriteItem[];
  recents: RecentItem[];
  session: WindowSession | null;
}

export interface ChildFolder {
  name: string;
  path: string;
}

export interface DirectoryChangedEvent {
  location: TabLocation;
  kind: "created" | "modified" | "removed" | "renamed" | "overflow";
  paths: string[];
}

export interface CliOpenRequest {
  path?: string | null;
  mode: string;
  select?: string | null;
  action?: string | null;
}

// ---------------------------------------------------------------------------
// Phase 7 — preview framework, Quick Look, panes and Quick Actions v1
// ---------------------------------------------------------------------------

export type PreviewStatus =
  | "ready"
  | "unsupported"
  | "tooLarge"
  | "corrupt"
  | "encrypted"
  | "notFound"
  | "cancelled"
  | "error";

export interface ArchiveEntryInfo {
  name: string;
  size: number;
  compressedSize?: number;
  isDir: boolean;
  modifiedMs?: number;
}

export interface OfficeSectionInfo {
  name: string;
  text: string;
}

export interface FolderPreviewChild {
  name: string;
  path: string;
  kind: "file" | "folder" | string;
  isImage: boolean;
}

export type PreviewContent =
  | {
      type: "image";
      dataUrl: string;
      mime: string;
      width?: number;
      height?: number;
      animated: boolean;
    }
  | { type: "svg"; svg: string; width?: number; height?: number }
  | {
      type: "pdf";
      dataBase64: string;
      byteLength: number;
      encrypted: boolean;
      pageCount?: number;
    }
  | { type: "audio"; dataUrl: string; mime: string; durationMs?: number }
  | {
      type: "video";
      dataUrl: string;
      mime: string;
      width?: number;
      height?: number;
      durationMs?: number;
      codec?: string;
    }
  | {
      type: "text";
      text: string;
      encoding: string;
      language: string;
      lineCount: number;
      totalBytes: number;
    }
  | { type: "csv"; rows: string[][]; totalRows: number; truncated: boolean }
  | { type: "structured"; format: "json" | "xml"; text: string; truncated: boolean }
  | { type: "font"; family: string; subfamily: string; dataUrl: string; format: string }
  | {
      type: "archive";
      format: string;
      entries: ArchiveEntryInfo[];
      totalEntries: number;
      truncated: boolean;
    }
  | {
      type: "office";
      format: string;
      sections: OfficeSectionInfo[];
      truncated: boolean;
    }
  | {
      type: "folder";
      itemCount: number;
      fileCount: number;
      folderCount: number;
      children: FolderPreviewChild[];
    }
  | { type: "shortcut"; target?: string; note: string };

export interface PreviewDocument {
  status: PreviewStatus;
  kind: string;
  path: string;
  name: string;
  mime?: string;
  size?: number;
  modifiedMs?: number;
  metadata: ExtractedMetadata;
  content?: PreviewContent;
  message?: string;
  detail?: string;
  truncated: boolean;
  cacheHit: boolean;
}

export type RotateDirection = "left" | "right";
export type RotateMode = "overwrite" | "copy";

export interface RotateImageResult {
  path: string;
  originalPath: string;
  undoId?: string;
  width: number;
  height: number;
  format: string;
  bytesWritten: number;
  mode: RotateMode;
  direction: RotateDirection;
}

export interface RotateUndoResult {
  path: string;
  bytesWritten: number;
}

export interface PreviewCacheStatus {
  thumbnailBytes: number;
  thumbnailFiles: number;
  previewBytes: number;
  previewEntries: number;
  memoryEntries: number;
  memoryBytes: number;
  memoryCapBytes: number;
  totalBytes: number;
  limitBytes: number;
}

export interface PreviewCacheClearSummary {
  removedBytes: number;
  removedFiles: number;
}

// ---------------------------------------------------------------------------
// Phase 8 — search, index, Smart Folders, Recents and Gallery hub
// ---------------------------------------------------------------------------

export interface ScopeRoot {
  path: string;
  recursive: boolean;
}

export interface IndexLocationInfo {
  path: string;
  label: string;
  enabled: boolean;
  status: "indexed" | "paused" | "offline" | "disabled" | "scanning" | "never" | string;
  fileCount: number;
  lastIndexedMs?: number | null;
  lastError?: string | null;
  exists: boolean;
}

export interface IndexProgressEvent {
  location: string;
  phase: string;
  scanned: number;
  indexed: number;
  currentPath: string;
  done: boolean;
}

export interface IndexStatus {
  dbBytes: number;
  schemaVersion: number;
  fileCount: number;
  contentCount: number;
  folderCount: number;
  locations: IndexLocationInfo[];
  paused: boolean;
  indexing: boolean;
  lastIndexedMs?: number | null;
  corruptionRecovered: boolean;
  ftsAvailable: boolean;
  progress?: IndexProgressEvent | null;
}

export interface SearchResultItem {
  path: string;
  name: string;
  kind: string;
  size: number;
  modifiedMs?: number | null;
  createdMs?: number | null;
  extension: string;
  kindLabel?: string | null;
  mime?: string | null;
  tags: string[];
  comment: string;
  folder: string;
  snippet?: string | null;
  hidden: boolean;
  system: boolean;
  contentIndexed: boolean;
  indexed: boolean;
  takenMs?: number | null;
}

export interface SearchRequest {
  requestId: string;
  query: string;
  scopeRoots: ScopeRoot[];
  allIndexed: boolean;
  matchMode?: "all" | "any";
  includeHidden?: boolean;
  includeSystem?: boolean;
  sortKey?: string;
  sortDir?: string;
  expandSubfolders?: boolean;
  limit?: number;
  offset?: number;
}

export interface SearchResponse {
  items: SearchResultItem[];
  total: number;
  scanned: number;
  tookMs: number;
  source: "indexed" | "live" | "mixed";
  cancelled: boolean;
  truncated: boolean;
  highlightTerms: string[];
  warnings: string[];
}

export interface SearchProgressEvent {
  requestId: string;
  scanned: number;
  matched: number;
  currentPath: string;
  phase: string;
}

export interface SmartFolder {
  id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  query: string;
  scopes: string[];
  matchMode: "all" | "any";
  viewMode?: string | null;
  sortKey?: string | null;
  sortDir?: string | null;
  groupBy?: string | null;
  pinned: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface SavedSearchInput {
  id?: string | null;
  name: string;
  icon?: string | null;
  color?: string | null;
  query: string;
  scopes: string[];
  matchMode?: "all" | "any" | null;
  viewMode?: string | null;
  sortKey?: string | null;
  sortDir?: string | null;
  groupBy?: string | null;
  pinned?: boolean | null;
}

export interface RecentSearch {
  query: string;
  searchedAtMs: number;
}

export interface GallerySource {
  path: string;
  label: string;
  isDefault: boolean;
  exists: boolean;
}

export interface GalleryRequest {
  sources?: string[] | null;
  recentOnly?: boolean | null;
  limit?: number | null;
}

export interface GalleryResponse {
  sources: GallerySource[];
  items: SearchResultItem[];
  total: number;
  tookMs: number;
}

export interface SavedSearchTransferResult {
  path: string;
  count: number;
}

export interface SmartFolderImportResult {
  imported: number;
  skipped: number;
  smartFolders: SmartFolder[];
}

// ---------------------------------------------------------------------------
// Phase 12 — Nearby Transfer, custom actions, Quick Actions v2, settings transfer
// ---------------------------------------------------------------------------

export interface CustomActionCatalog {
  actions: CustomActionDefinition[];
  builtins: BuiltinActionInfo[];
}

export interface BuiltinActionInfo {
  id: string;
  name: string;
  description: string;
  available: boolean;
  unavailableReason?: string | null;
}

export interface FileHashResult {
  path: string;
  name: string;
  sha256: string;
  size: number;
}

export interface ActionResult {
  actionId: string;
  actionName: string;
  kind: "launched" | "hashes" | "terminal" | "vscode" | string;
  launched: number;
  message?: string | null;
  hashes: FileHashResult[];
}

export interface CustomActionImportResult {
  path: string;
  imported: number;
  skipped: number;
  total: number;
}

export interface SettingsTransferResult {
  path: string;
  bytes: number;
}

export interface DiscoveredDevice {
  deviceId: string;
  name: string;
  platform: string;
  address: string;
  port: number;
  protocolVersion: number;
}

export interface NearbyStatus {
  deviceId: string;
  deviceName: string;
  discoverable: boolean;
  pairingCode: string;
  discoveryPort: number;
  transferPort: number;
  defaultDestination: string;
  allowedDeviceIds: string[];
}

export interface SenderSession {
  id: string;
  receiverDeviceId: string;
  receiverName: string;
  receiverPlatform: string;
  itemCount: number;
  totalBytes: number;
  createdMs: number;
}

export interface OfferEntry {
  relativePath: string;
  isDir: boolean;
  size: number;
}

export interface IncomingOffer {
  pairingId: string;
  senderDeviceId: string;
  senderName: string;
  senderPlatform: string;
  senderCode: string;
  /** SHA-256 fingerprint of the sender's TLS certificate (used for "Always allow"). */
  senderFingerprint: string;
  itemCount: number;
  totalBytes: number;
  entries: OfferEntry[];
  defaultDestination: string;
  createdMs: number;
}

export interface TransferJob {
  id: string;
  direction: "send" | "receive" | string;
  peerDeviceId: string;
  peerName: string;
  status:
    | "waiting"
    | "transferring"
    | "paused"
    | "completed"
    | "failed"
    | "cancelled"
    | "declined"
    | string;
  phase: string;
  totalBytes: number;
  transferredBytes: number;
  totalItems: number;
  completedItems: number;
  currentItem?: string | null;
  destination?: string | null;
  error?: string | null;
  errorCode?: string | null;
  paused: boolean;
  createdMs: number;
  updatedMs: number;
}

export type NearbyEvent =
  | { kind: "incomingOffer"; offer: IncomingOffer }
  | { kind: "incomingResolved"; pairingId: string }
  | { kind: "alwaysAllow"; deviceId: string; deviceName: string }
  | { kind: "jobUpdated"; job: TransferJob };

export interface StartNearbySendRequest {
  target: DiscoveredDevice;
  paths: string[];
}

export interface IncomingDecision {
  accept: boolean;
  destination?: string | null;
}

export interface ConvertImageRequest {
  inputPath: string;
  format: "png" | "jpeg" | "webp" | string;
  quality?: number | null;
  mode?: "copy" | "replace" | string | null;
}

export interface ConvertImageResult {
  path: string;
  originalPath: string;
  format: string;
  width: number;
  height: number;
  bytesWritten: number;
  mode: string;
  undoId?: string | null;
}

export interface CreatePdfRequest {
  imagePaths: string[];
  outputDir: string;
  name?: string | null;
  pageSize?: "fit" | "a4" | "letter" | string | null;
}

export interface CreatePdfResult {
  path: string;
  pages: number;
  bytesWritten: number;
  pageSize: string;
}

export interface QuickUndoResult {
  path: string;
  bytesWritten: number;
}

// ---------------------------------------------------------------------------
// Phase 14 — post-1.0 power features
// ---------------------------------------------------------------------------

export interface BatchRenameOptions {
  template: string;
  find: string;
  replace: string;
  useRegex: boolean;
  caseSensitive: boolean;
  includeExtension: boolean;
  caseMode: "preserve" | "lower" | "upper" | "title" | string;
  startNumber: number;
  step: number;
}

export interface BatchRenameRequest {
  paths: string[];
  options: BatchRenameOptions;
}

export interface BatchRenameItem {
  path: string;
  oldName: string;
  newName: string;
  targetPath: string;
  status: "ok" | "unchanged" | "invalid" | "conflict" | "duplicate" | string;
  error?: string | null;
}

export interface BatchRenamePlan {
  items: BatchRenameItem[];
  renamable: number;
  conflicts: number;
  errors: number;
  unchanged: number;
}

export interface BatchRenameResult {
  renamed: number;
  skipped: number;
  undoId?: string | null;
}

export interface RenamePair {
  from: string;
  to: string;
}

export interface PowerUndoRecord {
  id: string;
  kind: string;
  label: string;
  createdMs: number;
  target?: string | null;
  backup?: string | null;
  renames: RenamePair[];
  paths: string[];
  createdDirs?: string[];
}

export interface PowerUndoResult {
  id: string;
  kind: string;
  restored: number;
  message: string;
}

export interface ChecksumEntry {
  path: string;
  name: string;
  size: number;
  kind: "file" | "folder" | "error" | string;
  crc32: string;
  sha256: string;
  error?: string | null;
}

export interface ChecksumVerifyResult {
  path: string;
  expected: string;
  algorithm: string;
  actual: string;
  matches: boolean;
  size: number;
}

export interface ChecksumManifestLine {
  path: string;
  expected: string;
  algorithm: string;
  actual: string;
  matches: boolean;
  error?: string | null;
}

export interface ChecksumManifestResult {
  manifestPath: string;
  directory: string;
  entries: ChecksumManifestLine[];
  matched: number;
  failed: number;
  missing: number;
}

export interface DuplicateRequest {
  roots: string[];
  minSize: number;
  includeHidden: boolean;
  maxFiles: number;
  maxDepth: number;
}

export interface DuplicateFile {
  path: string;
  name: string;
  modifiedMs: number;
  isSymlink: boolean;
  hardlinkGroup?: string | null;
}

export interface DuplicateGroup {
  size: number;
  sha256: string;
  files: DuplicateFile[];
  reclaimableBytes: number;
}

export interface DuplicateReport {
  groups: DuplicateGroup[];
  scannedFiles: number;
  hashedFiles: number;
  scannedBytes: number;
  reclaimableBytes: number;
  symlinksSkipped: number;
  truncated: boolean;
  warnings: string[];
}

export interface FolderCompareRequest {
  left: string;
  right: string;
  compareContent: boolean;
  includeHidden: boolean;
  maxEntries: number;
}

export interface CompareEntry {
  relativePath: string;
  kind: "file" | "folder" | string;
  state: "same" | "leftOnly" | "rightOnly" | "different" | "typeMismatch" | string;
  leftSize?: number | null;
  rightSize?: number | null;
  leftModifiedMs?: number | null;
  rightModifiedMs?: number | null;
  leftHash?: string | null;
  rightHash?: string | null;
  suggestedAction: "none" | "copyLeftToRight" | "copyRightToLeft" | "review" | string;
  detail?: string | null;
}

export interface FolderComparison {
  left: string;
  right: string;
  entries: CompareEntry[];
  same: number;
  leftOnly: number;
  rightOnly: number;
  different: number;
  typeMismatch: number;
  truncated: boolean;
  warnings: string[];
}

export interface FolderSyncRequest {
  left: string;
  right: string;
  compareContent?: boolean;
  includeHidden?: boolean;
  maxEntries?: number;
  mode?: "suggested" | "leftToRight" | "rightToLeft" | string;
  paths?: string[];
  replaceExisting?: boolean;
}

export interface FolderSyncItem {
  relativePath: string;
  action: string;
  outcome: string;
  detail?: string | null;
}

export interface FolderSyncResult {
  left: string;
  right: string;
  mode: string;
  copied: number;
  overwritten: number;
  skipped: number;
  bytesCopied: number;
  directoriesCreated: number;
  undoId?: string | null;
  warnings: string[];
  items: FolderSyncItem[];
}

export interface DiskUsageRequest {
  root: string;
  maxEntries: number;
  maxDepth: number;
  includeHidden: boolean;
}

export interface DiskUsageNode {
  name: string;
  path: string;
  kind: "folder" | "file" | "other" | string;
  size: number;
  fileCount: number;
  folderCount: number;
  truncated: boolean;
  children: DiskUsageNode[];
}

export interface DiskUsageReport {
  root: DiskUsageNode;
  totalSize: number;
  totalFiles: number;
  totalFolders: number;
  symlinksSkipped: number;
  hardlinksDeduped: number;
  truncated: boolean;
  warnings: string[];
}

export interface SplitFileRequest {
  path: string;
  chunkSize: number;
  outputDir: string;
  overwrite: boolean;
}

export interface SplitPart {
  index: number;
  path: string;
  size: number;
}

export interface SplitResult {
  originalPath: string;
  parts: SplitPart[];
  totalSize: number;
  sha256: string;
  undoId?: string | null;
}

export interface JoinFilesRequest {
  parts: string[];
  outputPath: string;
  overwrite: boolean;
  expectedSha256?: string | null;
  deleteParts: boolean;
}

export interface JoinResult {
  path: string;
  size: number;
  sha256: string;
  partsJoined: number;
  undoId?: string | null;
}

export interface SecureDeleteFailure {
  path: string;
  error: string;
}

export interface SecureDeleteResult {
  deleted: string[];
  bytesOverwritten: number;
  failures: SecureDeleteFailure[];
  disclaimer: string;
}

export interface ResizeSpec {
  width?: number | null;
  height?: number | null;
  mode: "fit" | "fill" | string;
}

export interface CropSpec {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageTransformRequest {
  inputPath: string;
  outputPath: string;
  format: "preserve" | "png" | "jpeg" | "webp" | string;
  quality?: number | null;
  mode: "copy" | "replace" | string;
  resize?: ResizeSpec | null;
  crop?: CropSpec | null;
  rotate: number;
}

export interface SaveImageDataRequest {
  sourcePath: string;
  outputPath: string;
  dataUrl: string;
  format: string;
  quality?: number | null;
  mode: string;
  nameSuffix: string;
}

export interface AdvancedActionResult {
  path: string;
  originalPath: string;
  kind: string;
  bytesWritten: number;
  mode: string;
  undoId?: string | null;
  width?: number | null;
  height?: number | null;
  detail?: string | null;
}

export interface MediaToolsStatus {
  ffmpegAvailable: boolean;
  ffmpegPath?: string | null;
  wavTrimNative: boolean;
}

export interface MediaTrimRequest {
  inputPath: string;
  outputPath: string;
  startMs: number;
  endMs: number;
  mode: string;
  reencode: boolean;
  quality?: number | null;
}

export interface MediaConvertRequest {
  inputPath: string;
  outputPath: string;
  targetFormat: string;
  quality?: number | null;
  mode: string;
}

export interface PdfPageRange {
  start: number;
  end: number;
}

export interface MergePdfRequest {
  inputPaths: string[];
  outputPath: string;
}

export interface SplitPdfRequest {
  inputPath: string;
  outputDir: string;
  namePrefix?: string | null;
  ranges: PdfPageRange[];
  replace: boolean;
}

export interface ExtractPdfPagesRequest {
  inputPath: string;
  outputPath: string;
  pages: number[];
  replace: boolean;
}

export interface MarkPdfRequest {
  inputPath: string;
  outputPath: string;
  text: string;
  pageNumbers: boolean;
  mode: string;
  diagonal: boolean;
}

export interface PdfOpResult {
  paths: string[];
  pages: number;
  bytesWritten: number;
  undoIds: string[];
}

export interface PluginAction {
  id: string;
  name: string;
  description?: string;
  runtime: string;
  entry: string;
  args: string[];
  confirm: boolean;
  readOnly: boolean;
}

export interface PluginPreviewProvider {
  id: string;
  name: string;
  extensions: string[];
  runtime: string;
  entry: string;
  args: string[];
}

export interface PluginColumnProvider {
  id: string;
  name: string;
  runtime: string;
  entry: string;
  args: string[];
}

export interface PluginArchiveProvider {
  id: string;
  name: string;
  extensions: string[];
  runtime: string;
  entry: string;
  args: string[];
}

export interface PluginManifest {
  apiVersion: number;
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  permissions: string[];
  enabled: boolean;
  actions: PluginAction[];
  previewProviders: PluginPreviewProvider[];
  columnProviders: PluginColumnProvider[];
  archiveProviders: PluginArchiveProvider[];
}

export interface PluginInfo {
  pluginDir: string;
  manifest: PluginManifest;
  valid: boolean;
  error?: string | null;
}

export interface PluginCatalog {
  apiVersion: number;
  pluginsDir: string;
  plugins: PluginInfo[];
  permissions: string[];
}

export interface PluginInvocationResult {
  path: string;
  success: boolean;
  timedOut: boolean;
  exitCode?: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface PluginActionResult {
  pluginId: string;
  actionId: string;
  actionName: string;
  launched: number;
  results: PluginInvocationResult[];
}

export interface PluginProviderResult {
  pluginId: string;
  kind: string;
  providerId: string;
  output: string;
  invocation: PluginInvocationResult;
}

export interface LibraryInfo {
  id: string;
  name: string;
  paths: string[];
}

export interface ExternalIndexConnector {
  id: string;
  name: string;
  available: boolean;
  detail: string;
}

export interface ExternalIndexItem {
  path: string;
  name: string;
  size?: number | null;
}

export interface ExternalIndexResult {
  connector: string;
  query: string;
  items: ExternalIndexItem[];
  tookMs: number;
  warnings: string[];
}

export interface CommandMap {
  // ---- Phase 14 ----------------------------------------------------------
  plan_batch_rename: { args: { request: BatchRenameRequest }; result: BatchRenamePlan };
  execute_batch_rename: {
    args: { plan: BatchRenamePlan };
    result: BatchRenameResult;
  };
  undo_power_action: { args: { undoId: string }; result: PowerUndoResult };
  list_power_undo: { args: undefined; result: PowerUndoRecord[] };
  compute_checksums: { args: { paths: string[] }; result: ChecksumEntry[] };
  verify_checksum: {
    args: { path: string; expected: string };
    result: ChecksumVerifyResult;
  };
  verify_checksum_manifest: {
    args: { manifestPath: string };
    result: ChecksumManifestResult;
  };
  write_checksum_manifest: {
    args: { entries: ChecksumEntry[]; manifestPath: string };
    result: string;
  };
  find_duplicates: { args: { request: DuplicateRequest }; result: DuplicateReport };
  compare_folders: { args: { request: FolderCompareRequest }; result: FolderComparison };
  apply_folder_sync: {
    args: { request: FolderSyncRequest };
    result: FolderSyncResult;
  };
  scan_disk_usage: { args: { request: DiskUsageRequest }; result: DiskUsageReport };
  split_file: { args: { request: SplitFileRequest }; result: SplitResult };
  join_files: { args: { request: JoinFilesRequest }; result: JoinResult };
  secure_delete_paths: { args: { paths: string[] }; result: SecureDeleteResult };
  transform_image: {
    args: { request: ImageTransformRequest };
    result: AdvancedActionResult;
  };
  save_image_data: {
    args: { request: SaveImageDataRequest };
    result: AdvancedActionResult;
  };
  media_tools_status: { args: undefined; result: MediaToolsStatus };
  trim_media: { args: { request: MediaTrimRequest }; result: AdvancedActionResult };
  convert_media: { args: { request: MediaConvertRequest }; result: AdvancedActionResult };
  pdf_page_count: { args: { path: string }; result: number };
  merge_pdfs: { args: { request: MergePdfRequest }; result: PdfOpResult };
  split_pdf: { args: { request: SplitPdfRequest }; result: PdfOpResult };
  extract_pdf_pages: { args: { request: ExtractPdfPagesRequest }; result: PdfOpResult };
  mark_pdf: { args: { request: MarkPdfRequest }; result: PdfOpResult };
  list_plugins: { args: undefined; result: PluginCatalog };
  install_sample_plugins: { args: undefined; result: PluginInfo[] };
  set_plugin_enabled: {
    args: { pluginId: string; enabled: boolean };
    result: PluginInfo;
  };
  remove_plugin: { args: { pluginId: string }; result: null };
  run_plugin_action: {
    args: { pluginId: string; actionId: string; paths: string[] };
    result: PluginActionResult;
  };
  run_plugin_provider: {
    args: { pluginId: string; kind: string; providerId: string; paths: string[] };
    result: PluginProviderResult;
  };
  list_portable_devices: { args: undefined; result: PortableDeviceInfo[] };
  open_portable_device: { args: { path: string }; result: null };
  list_libraries: { args: undefined; result: LibraryInfo[] };
  set_wsl_default_distro: { args: { distro: string }; result: null };
  terminate_wsl_distro: { args: { distro: string }; result: null };
  launch_wsl_distro: { args: { distro: string }; result: null };
  create_wsl_distro: { args: { distro: string }; result: null };
  import_wsl_distro: {
    args: {
      distro: string;
      installLocation: string;
      tarPath: string;
      version?: number | null;
    };
    result: null;
  };
  export_wsl_distro: { args: { distro: string; tarPath: string }; result: null };
  unregister_wsl_distro: { args: { distro: string }; result: null };
  list_external_index_connectors: { args: undefined; result: ExternalIndexConnector[] };
  search_external_index: {
    args: { connector: string; query: string; limit?: number | null };
    result: ExternalIndexResult;
  };
  // ---- Phase 15.1 — universal volume discovery (read-only) ----------------
  list_volume_devices: { args: undefined; result: VolumeDeviceList };
  scan_volume_devices_elevated: { args: undefined; result: VolumeDeviceList };
  scan_volume_image: { args: { path: string }; result: VolumeImageScan };
  // ---- Phase 15.2–15.05 — volume browser, write consent, helpers ----------
  get_volume_helper_status: { args: undefined; result: VolumeHelperStatus };
  open_volume: {
    args: {
      stableId: string;
      password?: string | null;
      selector?: HelperVolumeSelector | null;
    };
    result: OpenVolumeResponse;
  };
  enable_volume_write: {
    args: { location: TabLocation; remember: boolean };
    result: OpenedVolume;
  };
  volume_location_info: {
    args: { location: TabLocation };
    result: OpenedVolume;
  };
  volume_parent_location: {
    args: { location: TabLocation };
    result: TabLocation | null;
  };
  stage_volume_entry: {
    args: { entryId: string };
    result: StagedVolumeEntry;
  };
  unlock_volume: {
    args: { stableId: string; password: string };
    result: HelperResponse;
  };
  safely_eject_volume: {
    args: { stableId: string };
    result: null;
  };
  // ---- Phase 9 — Windows shell and Linux desktop integration --------------
  get_platform_capabilities: { args: undefined; result: PlatformCapabilities };
  get_system_appearance: { args: undefined; result: SystemAppearance };
  get_icon_overlays: {
    args: { paths: string[] };
    result: Record<string, IconOverlay[]>;
  };
  get_shell_context_menu: {
    args: {
      paths: string[];
      backgroundDir?: string | null;
      forceRefresh?: boolean | null;
    };
    result: ShellMenuResponse;
  };
  invoke_shell_context_menu: {
    args: { paths: string[]; backgroundDir?: string | null; commandId: number };
    result: null;
  };
  invalidate_shell_menu_cache: { args: undefined; result: null };
  list_terminals: { args: undefined; result: TerminalInfo[] };
  open_in_terminal: {
    args: { path: string; overrideId?: string | null };
    result: OpenTerminalResult;
  };
  list_editors: { args: undefined; result: EditorInfo[] };
  open_in_editor: {
    args: { paths: string[]; editorId: string };
    result: OpenEditorResult;
  };
  share_items: { args: { paths: string[] }; result: ShareResult };
  open_windows_shell_verb: { args: { path: string; verb: string }; result: null };
  open_default_apps_settings: { args: undefined; result: null };
  open_shortcut_location: { args: { path: string }; result: null };
  get_shell_extension_status: { args: undefined; result: ShellExtensionStatus };
  install_shell_extension: { args: undefined; result: ShellExtensionStatus };
  uninstall_shell_extension: { args: undefined; result: ShellExtensionStatus };
  get_default_file_manager_status: { args: undefined; result: DefaultFileManagerStatus };
  set_default_file_manager: {
    args: { enabled: boolean };
    result: DefaultFileManagerStatus;
  };
  get_wsl_distros: { args: undefined; result: WslDiscovery };
  get_wsl_path: { args: { distro: string }; result: string | null };
  resolve_wsl_path: { args: { path: string }; result: WslPath | null };
  open_wsl_terminal: { args: { distro: string; linuxPath: string }; result: null };
  sync_window_theme: {
    args: { dark: boolean; highContrast: boolean };
    result: null;
  };
  show_window_ready: { args: undefined; result: null };
  flash_taskbar: { args: undefined; result: boolean };
  list_recent_documents: { args: undefined; result: RecentDocument[] };
  get_desktop_entry_status: { args: undefined; result: DesktopEntryStatus };
  install_desktop_entry: { args: undefined; result: DesktopEntryStatus };
  uninstall_desktop_entry: { args: undefined; result: DesktopEntryStatus };
  list_mounts: { args: undefined; result: MountInfo[] };
  mount_volume: { args: { id: string }; result: null };
  unmount_volume: { args: { id: string }; result: null };
  eject_volume: { args: { id: string }; result: null };
  // ---- Phase 10 — drives, This PC, network, cloud and devices -----------
  get_computer_overview: { args: undefined; result: ComputerOverview };
  list_drives: { args: undefined; result: DriveInfo[] };
  get_drive_info: { args: { id: string }; result: DriveInfo };
  mount_drive: { args: { id: string }; result: null };
  unmount_drive: { args: { id: string }; result: null };
  eject_drive: { args: { id: string }; result: null };
  get_drive_tools: { args: { id: string }; result: DriveToolInfo[] };
  run_drive_tool: { args: { id: string; tool: string }; result: null };
  mount_disk_image: { args: { path: string }; result: null };
  discover_network: {
    args: { requestId?: string | null; server?: string | null };
    result: NetworkDiscovery;
  };
  connect_network: { args: { request: NetworkConnectionRequest }; result: NetworkConnection };
  disconnect_network: { args: { id: string }; result: null };
  get_recent_servers: { args: undefined; result: RecentServer[] };
  remove_recent_server: { args: { uri: string }; result: RecentServer[] };
  clear_recent_servers: { args: undefined; result: null };
  get_cloud_roots: { args: undefined; result: CloudRoot[] };
  hide_cloud_root: { args: { id: string; hidden: boolean }; result: CloudRoot[] };
  add_custom_cloud_root: {
    args: { path: string; label?: string | null };
    result: CloudRoot[];
  };
  remove_custom_cloud_root: { args: { id: string }; result: CloudRoot[] };
  get_cloud_file_status: {
    args: { paths: string[] };
    result: Record<string, CloudFileStatus>;
  };
  get_cloud_actions: { args: { paths: string[] }; result: CloudProviderAction[] };
  open_system_file_manager: { args: { path?: string | null }; result: null };
  // ---- Phase 11 - archives, shortcuts/aliases, compress and extract -------
  list_archive_directory: {
    args: { location: TabLocation; password?: string | null };
    result: ArchiveListResult;
  };
  archive_parent_location: {
    args: { location: TabLocation };
    result: ArchiveParentInfo | null;
  };
  open_archive_entry: {
    args: { archivePath: string; entry: string; password?: string | null };
    result: string;
  };
  archive_temp_root: { args: undefined; result: string };
  list_link_targets: { args: { directory: string }; result: LinkTargetEntry[] };
  resolve_link: { args: { path: string }; result: LinkItem };
  create_link: { args: { request: CreateLinkRequest }; result: LinkItem };
  update_link_target: { args: { path: string; target: string }; result: LinkItem };
  open_link_target: { args: { path: string }; result: LinkItem };
  scan_compress_paths: { args: { paths: string[] }; result: CompressScanResult };
  // ---- Phase 12 - Nearby Transfer, custom actions, Quick Actions v2 --------
  get_nearby_status: { args: undefined; result: NearbyStatus };
  discover_nearby_devices: {
    args: { requestId?: string | null };
    result: DiscoveredDevice[];
  };
  start_nearby_send: { args: { request: StartNearbySendRequest }; result: SenderSession };
  confirm_nearby_pairing: {
    args: { sessionId: string; code: string };
    result: null;
  };
  respond_nearby_offer: {
    args: {
      pairingId: string;
      accept: boolean;
      destination?: string | null;
      alwaysAllow?: boolean | null;
      senderDeviceId?: string | null;
    };
    result: null;
  };
  cancel_nearby_transfer: { args: { jobId: string }; result: null };
  pause_nearby_transfer: { args: { jobId: string; paused: boolean }; result: null };
  list_nearby_transfers: { args: undefined; result: TransferJob[] };
  list_custom_actions: { args: undefined; result: CustomActionCatalog };
  run_custom_action: {
    args: { actionId: string; paths: string[] };
    result: ActionResult;
  };
  export_custom_actions: {
    args: { path?: string | null };
    result: SettingsTransferResult;
  };
  import_custom_actions: {
    args: { path?: string | null };
    result: CustomActionImportResult;
  };
  create_pdf_from_images: { args: { request: CreatePdfRequest }; result: CreatePdfResult };
  convert_image: { args: { request: ConvertImageRequest }; result: ConvertImageResult };
  undo_quick_action: { args: { undoId: string }; result: QuickUndoResult };
  export_settings: { args: { path?: string | null }; result: SettingsTransferResult };
  import_settings: { args: { path?: string | null }; result: Settings };
  // ---- Phase 8 — search, index, Smart Folders and Gallery hub ------------
  search_items: { args: { request: SearchRequest }; result: SearchResponse };
  cancel_search: { args: { requestId: string }; result: boolean };
  get_index_status: { args: undefined; result: IndexStatus };
  add_index_location: { args: { path: string }; result: IndexStatus };
  remove_index_location: { args: { path: string }; result: IndexStatus };
  set_index_location_enabled: { args: { path: string; enabled: boolean }; result: IndexStatus };
  set_index_paused: { args: { paused: boolean }; result: IndexStatus };
  rebuild_index: { args: undefined; result: IndexStatus };
  clear_index: { args: undefined; result: IndexStatus };
  list_smart_folders: { args: undefined; result: SmartFolder[] };
  save_smart_folder: { args: { input: SavedSearchInput }; result: SmartFolder };
  delete_smart_folder: { args: { id: string }; result: boolean };
  duplicate_smart_folder: { args: { id: string }; result: SmartFolder };
  reorder_smart_folders: { args: { orderedIds: string[] }; result: SmartFolder[] };
  export_smart_folders: {
    args: { path?: string | null };
    result: SavedSearchTransferResult;
  };
  import_smart_folders: {
    args: { path?: string | null };
    result: SmartFolderImportResult;
  };
  list_recent_searches: { args: undefined; result: RecentSearch[] };
  record_recent_search: { args: { query: string }; result: RecentSearch[] };
  remove_recent_search: { args: { query: string }; result: RecentSearch[] };
  clear_recent_searches: { args: undefined; result: RecentSearch[] };
  get_gallery_sources: { args: undefined; result: GallerySource[] };
  add_gallery_source: { args: { path: string }; result: GallerySource[] };
  remove_gallery_source: { args: { path: string }; result: GallerySource[] };
  get_gallery_items: { args: { request: GalleryRequest }; result: GalleryResponse };
  get_app_info: { args: undefined; result: AppInfo };
  get_settings: { args: undefined; result: Settings };
  update_settings: { args: { settings: Settings }; result: Settings };
  reset_settings: { args: { section?: string | null }; result: Settings };
  export_diagnostics_command: { args: undefined; result: DiagnosticsResult };
  spike_extract_icon: { args: { path: string; size: number }; result: IconImage };
  spike_list_context_menu: {
    args: { paths: string[]; backgroundDir?: string | null };
    result: ShellVerb[];
  };
  spike_invoke_context_menu: {
    args: { paths: string[]; backgroundDir?: string | null; commandId: number };
    result: null;
  };
  spike_start_drag_out: { args: { paths: string[] }; result: string };
  start_drag_out: { args: { paths: string[]; allowMove?: boolean | null }; result: string };
  get_clipboard_files: { args: undefined; result: ClipboardPayload };
  set_clipboard_files: { args: { payload: ClipboardPayload }; result: null };
  get_volume_key: { args: { path: string }; result: string };
  get_browser_bootstrap: { args: { windowLabel: string }; result: BrowserBootstrap };
  get_browser_roots: { args: undefined; result: RootInfo[] };
  resolve_path_input: { args: { input: string }; result: TabLocation };
  local_parent_location: { args: { location: TabLocation }; result: TabLocation | null };
  cancel_stream: { args: { requestId: string }; result: boolean };
  list_child_folders: {
    args: { path: string; showHidden: boolean };
    result: ChildFolder[];
  };
  open_item: { args: { path: string }; result: null };
  folder_structure: { args: { path: string }; result: FolderStructureResult };
  get_favorites: { args: undefined; result: FavoriteItem[] };
  set_favorites: { args: { items: FavoriteItem[] }; result: FavoriteItem[] };
  get_recents: { args: undefined; result: RecentItem[] };
  record_recent: {
    args: { kind: string; path: string; name: string };
    result: RecentItem[];
  };
  remove_recent: { args: { path: string }; result: RecentItem[] };
  clear_recents: { args: undefined; result: RecentItem[] };
  set_watched_paths: {
    args: { windowLabel: string; paths: string[] };
    result: null;
  };
  create_kestrel_window: { args: { location?: TabLocation | null }; result: string };
  save_window_session: {
    args: { windowLabel: string; session: WindowSession };
    result: null;
  };
  close_window_session: { args: undefined; result: null };
  merge_all_windows: { args: { keepLabel: string }; result: WindowSession };
  take_cli_request: { args: undefined; result: CliOpenRequest | null };
  get_native_icons: { args: { paths: string[]; size: number }; result: Record<string, string> };
  get_thumbnails: {
    args: { requests: ThumbnailRequest[] };
    result: Record<string, string>;
  };
  // ---- Phase 7 — previews, cache management and quick image actions -------
  get_preview: { args: { requestId: string; path: string }; result: PreviewDocument };
  cancel_preview: { args: { requestId: string }; result: boolean };
  get_preview_cache_info: { args: undefined; result: PreviewCacheStatus };
  clear_preview_cache: { args: undefined; result: PreviewCacheClearSummary };
  rotate_image: {
    args: { path: string; direction: RotateDirection; mode: RotateMode };
    result: RotateImageResult;
  };
  undo_rotate_image: { args: { undoId: string }; result: RotateUndoResult };
  get_view_memory: {
    args: { provider: string; path: string };
    result: FolderViewPrefs | null;
  };
  save_view_memory: {
    args: { provider: string; path: string; prefs: FolderViewPrefs };
    result: null;
  };
  remove_view_memory: { args: { provider: string; path: string }; result: null };
  reset_all_view_memory: { args: undefined; result: null };
  rename_view_memory: {
    args: { provider: string; oldPath: string; newPath: string };
    result: boolean;
  };
  prune_view_memory: { args: undefined; result: number };
  calculate_folder_sizes: {
    args: { requestId: string; paths: string[] };
    result: Record<string, number | null>;
  };
  // ---- Phase 5 — operations, Trash and undo ---------------------------------
  start_operation: { args: { request: OperationRequest }; result: OperationJob };
  list_operations: { args: undefined; result: OperationJob[] };
  pause_operation: { args: { jobId: string }; result: OperationJob };
  resume_operation: { args: { jobId: string }; result: OperationJob };
  cancel_operation: { args: { jobId: string }; result: OperationJob };
  resolve_operation_conflict: {
    args: { jobId: string; resolution: ConflictResolution };
    result: OperationJob;
  };
  resolve_operation_error: {
    args: { jobId: string; resolution: ErrorResolution };
    result: OperationJob;
  };
  get_operation_history: { args: undefined; result: HistoryState };
  undo_operation: { args: undefined; result: OperationJob };
  redo_operation: { args: undefined; result: OperationJob };
  retry_failed_operation: { args: { jobId: string }; result: OperationJob };
  retry_operation_elevated: { args: { jobId: string }; result: OperationJob };
  remove_operation: { args: { jobId: string }; result: null };
  list_trash: { args: undefined; result: TrashEntryInfo[] };
  run_trash_auto_purge: { args: { days?: number | null }; result: number };
  send_operation_notification: {
    args: { title: string; body: string };
    result: boolean;
  };
  get_operation_recovery: { args: undefined; result: OperationRecoveryInfo | null };
  acknowledge_operation_recovery: { args: undefined; result: null };
  // ---- Phase 6 — create/rename/duplicate, metadata, tags and properties ----
  extract_metadata: {
    args: { paths: string[]; forceRefresh?: boolean | null };
    result: Record<string, ExtractedMetadata>;
  };
  get_file_info: { args: { paths: string[] }; result: FilePropertiesInfo[] };
  update_file_attributes: {
    args: { path: string; patch: FileAttributesPatch };
    result: FileAttributesInfo;
  };
  set_comments: { args: { paths: string[]; comments: string }; result: number };
  list_tags: { args: undefined; result: TagRecord[] };
  create_tag: { args: { name: string; color: string }; result: TagRecord };
  update_tag: {
    args: { id: string; name?: string | null; color?: string | null };
    result: TagRecord;
  };
  delete_tag: { args: { id: string }; result: null };
  set_tags: {
    args: { paths: string[]; addTagIds: string[]; removeTagIds: string[] };
    result: TagMutationResult;
  };
  undo_tag_change: { args: undefined; result: boolean };
  get_tags_for_paths: {
    args: { paths: string[] };
    result: Record<string, TagRecord[]>;
  };
  list_tagged_items: { args: { tagId: string }; result: TaggedItemInfo[] };
  export_tags: { args: { path?: string | null }; result: TagTransferResult };
  import_tags: { args: { path?: string | null }; result: TagTransferResult };
  set_folder_customization: {
    args: {
      path: string;
      color?: string | null;
      label?: string | null;
      icon?: string | null;
    };
    result: FolderCustomization;
  };
  open_with_apps: { args: { path: string }; result: OpenWithApp[] };
  open_with_app: { args: { path: string; appId: string }; result: null };
  open_with_chooser: { args: { path: string }; result: null };
  open_with_program: { args: { program: string; path: string }; result: null };
  list_new_templates: { args: undefined; result: NewTemplate[] };
  open_native_properties: {
    args: { path: string; page?: string | null };
    result: null;
  };
  apply_desktop_ini_icon: { args: { folder: string; iconPath: string }; result: null };
  remove_desktop_ini_icon: { args: { folder: string }; result: null };
  // ---- Release-readiness slice: About, external links, diagnostics, updates ----
  open_external_url: { args: { url: string }; result: null };
  open_logs_folder: { args: undefined; result: null };
  log_frontend_error: { args: { report: FrontendErrorReport }; result: null };
  check_for_update: { args: undefined; result: UpdateCheckResult };
  download_update: { args: undefined; result: UpdateDownloadResult };
  install_update: { args: { path: string }; result: null };
  open_store_updates: { args: undefined; result: null };
  // ---- Arke-inspired developer context: read-only Git status ----------------
  get_vcs_context: { args: { path: string }; result: VcsContext | null };
}
