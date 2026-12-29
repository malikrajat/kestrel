import { create } from "zustand";

export type DevView = "shell" | "harness" | "spike";

function initialDevView(): DevView {
  if (typeof window === "undefined") return "shell";
  const view = new URLSearchParams(window.location.search).get("view");
  if (view === "harness" || view === "spike" || view === "shell") return view;
  return "shell";
}

interface UiState {
  devView: DevView;
  settingsOpen: boolean;
  settingsSection: string | null;
  viewOptionsOpen: boolean;
  toolbarCustomizeOpen: boolean;
  helpOpen: boolean;
  helpTab: "shortcuts" | "guide" | "parity";
  activeRegion: string;
  addressEditing: boolean;
  addressEditNonce: number;
  /** Phase 14 dialogs. */
  commandPaletteOpen: boolean;
  batchRenamePaths: string[] | null;
  powerToolsOpen: boolean;
  powerToolsTab: string;
  advancedAction: { kind: "image" | "pdf" | "media" | "markup"; paths: string[] } | null;
  folderAppearancePaths: string[] | null;
  copyMoveTo: { paths: string[]; mode: "copy" | "move" } | null;
  /** Phase 6 modal/dialog targets. */
  tagEditorPaths: string[] | null;
  getInfoPaths: string[] | null;
  openWithPath: string | null;
  /** Phase 8 Smart Folder editor + search field focus request. */
  smartFolderEditor: {
    id?: string;
    presetQuery?: string;
    presetScopes?: string[];
    presetName?: string;
  } | null;
  searchFocusNonce: number;
  /** Phase 10 drive properties dialog + network connection dialog. */
  drivePropertiesId: string | null;
  networkDialog: {
    mode: "connect" | "map";
    uri?: string;
  } | null;
  openDriveProperties: (id: string) => void;
  closeDriveProperties: () => void;
  openNetworkDialog: (mode?: "connect" | "map", uri?: string) => void;
  closeNetworkDialog: () => void;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  openBatchRename: (paths: string[]) => void;
  closeBatchRename: () => void;
  openPowerTools: (tab?: string) => void;
  closePowerTools: () => void;
  openAdvancedAction: (kind: "image" | "pdf" | "media" | "markup", paths: string[]) => void;
  closeAdvancedAction: () => void;
  openFolderAppearance: (paths: string[]) => void;
  closeFolderAppearance: () => void;
  openCopyMoveTo: (paths: string[], mode: "copy" | "move") => void;
  closeCopyMoveTo: () => void;
  openSmartFolderEditor: (options?: {
    id?: string;
    presetQuery?: string;
    presetScopes?: string[];
    presetName?: string;
  }) => void;
  closeSmartFolderEditor: () => void;
  focusSearch: () => void;
  setDevView: (view: DevView) => void;
  openTagEditor: (paths: string[]) => void;
  closeTagEditor: () => void;
  openGetInfo: (paths: string[]) => void;
  closeGetInfo: () => void;
  openOpenWith: (path: string) => void;
  closeOpenWith: () => void;
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  openViewOptions: () => void;
  closeViewOptions: () => void;
  openToolbarCustomize: () => void;
  closeToolbarCustomize: () => void;
  openHelp: (tab?: "shortcuts" | "guide" | "parity") => void;
  closeHelp: () => void;
  setActiveRegion: (region: string) => void;
  beginAddressEdit: () => void;
  endAddressEdit: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  devView: initialDevView(),
  settingsOpen: false,
  settingsSection: null,
  viewOptionsOpen: false,
  toolbarCustomizeOpen: false,
  helpOpen: false,
  helpTab: "shortcuts",
  activeRegion: "content",
  addressEditing: false,
  addressEditNonce: 0,
  commandPaletteOpen: false,
  batchRenamePaths: null,
  powerToolsOpen: false,
  powerToolsTab: "duplicates",
  advancedAction: null,
  folderAppearancePaths: null,
  copyMoveTo: null,
  tagEditorPaths: null,
  getInfoPaths: null,
  openWithPath: null,
  smartFolderEditor: null,
  searchFocusNonce: 0,
  drivePropertiesId: null,
  networkDialog: null,
  openDriveProperties: (drivePropertiesId) => set({ drivePropertiesId }),
  closeDriveProperties: () => set({ drivePropertiesId: null }),
  openNetworkDialog: (mode = "connect", uri) => set({ networkDialog: { mode, uri } }),
  closeNetworkDialog: () => set({ networkDialog: null }),
  openCommandPalette: () => set({ commandPaletteOpen: true }),
  closeCommandPalette: () => set({ commandPaletteOpen: false }),
  openBatchRename: (paths) => set({ batchRenamePaths: [...paths] }),
  closeBatchRename: () => set({ batchRenamePaths: null }),
  openPowerTools: (tab) =>
    set((state) => ({
      powerToolsOpen: true,
      powerToolsTab: tab ?? state.powerToolsTab ?? "duplicates",
    })),
  closePowerTools: () => set({ powerToolsOpen: false }),
  openAdvancedAction: (kind, paths) => set({ advancedAction: { kind, paths: [...paths] } }),
  closeAdvancedAction: () => set({ advancedAction: null }),
  openFolderAppearance: (paths) => set({ folderAppearancePaths: [...paths] }),
  closeFolderAppearance: () => set({ folderAppearancePaths: null }),
  openCopyMoveTo: (paths, mode) => set({ copyMoveTo: { paths: [...paths], mode } }),
  closeCopyMoveTo: () => set({ copyMoveTo: null }),
  openSmartFolderEditor: (options) => set({ smartFolderEditor: { ...(options ?? {}) } }),
  closeSmartFolderEditor: () => set({ smartFolderEditor: null }),
  focusSearch: () => set((state) => ({ searchFocusNonce: state.searchFocusNonce + 1 })),
  setDevView: (devView) => {
    if (!import.meta.env.DEV && devView !== "shell") return;
    set({ devView });
  },
  openTagEditor: (paths) => set({ tagEditorPaths: [...paths] }),
  closeTagEditor: () => set({ tagEditorPaths: null }),
  openGetInfo: (paths) => set({ getInfoPaths: [...paths] }),
  closeGetInfo: () => set({ getInfoPaths: null }),
  openOpenWith: (path) => set({ openWithPath: path }),
  closeOpenWith: () => set({ openWithPath: null }),
  openSettings: (section) => set({ settingsOpen: true, settingsSection: section ?? null }),
  closeSettings: () => set({ settingsOpen: false, settingsSection: null }),
  openViewOptions: () => set({ viewOptionsOpen: true }),
  closeViewOptions: () => set({ viewOptionsOpen: false }),
  openToolbarCustomize: () => set({ toolbarCustomizeOpen: true }),
  closeToolbarCustomize: () => set({ toolbarCustomizeOpen: false }),
  openHelp: (tab) => set({ helpOpen: true, helpTab: tab ?? "shortcuts" }),
  closeHelp: () => set({ helpOpen: false }),
  setActiveRegion: (activeRegion) => set({ activeRegion }),
  beginAddressEdit: () =>
    set((state) => ({ addressEditing: true, addressEditNonce: state.addressEditNonce + 1 })),
  endAddressEdit: () => set({ addressEditing: false }),
}));
