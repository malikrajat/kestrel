import { lazy, Suspense } from "react";
import { useActionsStore } from "@/stores/actions";
import { useArchivesStore } from "@/stores/archives";
import { useLinksStore } from "@/stores/links";
import { useNearbyStore } from "@/stores/nearby";
import { useOperationsStore } from "@/stores/operations";
import { usePluginsStore } from "@/stores/plugins";
import { usePreviewStore } from "@/stores/preview";
import { useQuickActionsStore } from "@/stores/quickActions";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { useUpdatesStore } from "@/stores/updates";

// Dialog and overlay modules are loaded on first open so the initial shell
// bundle stays small. Each lazy component is only rendered while its store
// state says it is open; otherwise React.lazy would fetch every chunk eagerly.
const SettingsDialog = lazy(() =>
  import("./SettingsDialog").then((module) => ({ default: module.SettingsDialog })),
);
const CommandPalette = lazy(() =>
  import("@/components/SearchCommandPalette").then((module) => ({
    default: module.CommandPalette,
  })),
);
const BatchRenameDialog = lazy(() =>
  import("@/components/browser/BatchRenameDialog").then((module) => ({
    default: module.BatchRenameDialog,
  })),
);
const PowerToolsDialog = lazy(() =>
  import("@/components/browser/PowerToolsDialog").then((module) => ({
    default: module.PowerToolsDialog,
  })),
);
const AdvancedQuickActionsDialog = lazy(() =>
  import("@/components/browser/AdvancedQuickActionsDialog").then((module) => ({
    default: module.AdvancedQuickActionsDialog,
  })),
);
const FolderAppearanceDialog = lazy(() =>
  import("@/components/browser/FolderAppearanceDialog").then((module) => ({
    default: module.FolderAppearanceDialog,
  })),
);
const CopyMoveDialog = lazy(() =>
  import("@/components/browser/CopyMoveDialog").then((module) => ({
    default: module.CopyMoveDialog,
  })),
);
const ToolbarCustomizeDialog = lazy(() =>
  import("./ToolbarCustomizeDialog").then((module) => ({
    default: module.ToolbarCustomizeDialog,
  })),
);
const HelpDialog = lazy(() =>
  import("./HelpDialog").then((module) => ({ default: module.HelpDialog })),
);
const OnboardingDialog = lazy(() =>
  import("./OnboardingDialog").then((module) => ({ default: module.OnboardingDialog })),
);
const UpdateAvailableDialog = lazy(() =>
  import("./UpdateAvailableDialog").then((module) => ({
    default: module.UpdateAvailableDialog,
  })),
);
const QuickActionsDialog = lazy(() =>
  import("@/components/browser/QuickActionsDialog").then((module) => ({
    default: module.QuickActionsDialog,
  })),
);
const HashResultDialog = lazy(() =>
  import("@/components/browser/HashResultDialog").then((module) => ({
    default: module.HashResultDialog,
  })),
);
const ActionConfirmDialog = lazy(() =>
  import("@/components/browser/ActionConfirmDialog").then((module) => ({
    default: module.ActionConfirmDialog,
  })),
);
const PluginActionConfirmDialog = lazy(() =>
  import("@/components/browser/PluginActionConfirmDialog").then((module) => ({
    default: module.PluginActionConfirmDialog,
  })),
);
const PluginArchiveDialog = lazy(() =>
  import("@/components/browser/PluginArchiveDialog").then((module) => ({
    default: module.PluginArchiveDialog,
  })),
);
const NearbyTransferDialog = lazy(() =>
  import("@/components/browser/NearbyTransfer").then((module) => ({
    default: module.NearbyTransferDialog,
  })),
);
const QuickLook = lazy(() =>
  import("@/components/preview/QuickLook").then((module) => ({ default: module.QuickLook })),
);
const ViewOptionsDialog = lazy(() =>
  import("./ViewOptionsDialog").then((module) => ({ default: module.ViewOptionsDialog })),
);
const JobCenterDialog = lazy(() =>
  import("@/components/operations/JobCenter").then((module) => ({
    default: module.JobCenterDialog,
  })),
);
const OperationOverlays = lazy(() =>
  import("@/components/operations/OperationOverlays").then((module) => ({
    default: module.OperationOverlays,
  })),
);
const TagEditorDialog = lazy(() =>
  import("@/components/tags/TagEditorDialog").then((module) => ({
    default: module.TagEditorDialog,
  })),
);
const SmartFolderDialog = lazy(() =>
  import("@/components/search/SmartFolderDialog").then((module) => ({
    default: module.SmartFolderDialog,
  })),
);
const GetInfoDialog = lazy(() =>
  import("@/components/browser/GetInfoDialog").then((module) => ({
    default: module.GetInfoDialog,
  })),
);
const OpenWithDialog = lazy(() =>
  import("@/components/browser/OpenWithDialog").then((module) => ({
    default: module.OpenWithDialog,
  })),
);
const DrivePropertiesDialog = lazy(() =>
  import("@/components/browser/DrivePropertiesDialog").then((module) => ({
    default: module.DrivePropertiesDialog,
  })),
);
const NetworkConnectDialog = lazy(() =>
  import("@/components/browser/NetworkConnectDialog").then((module) => ({
    default: module.NetworkConnectDialog,
  })),
);
const ExtractDialog = lazy(() =>
  import("@/components/browser/ArchiveDialogs").then((module) => ({
    default: module.ExtractDialog,
  })),
);
const CompressDialog = lazy(() =>
  import("@/components/browser/ArchiveDialogs").then((module) => ({
    default: module.CompressDialog,
  })),
);
const BrokenLinkDialog = lazy(() =>
  import("@/components/browser/LinkDialogs").then((module) => ({
    default: module.BrokenLinkDialog,
  })),
);
const ExternalLinkDialog = lazy(() =>
  import("@/components/browser/LinkDialogs").then((module) => ({
    default: module.ExternalLinkDialog,
  })),
);
const NewShortcutDialog = lazy(() =>
  import("@/components/browser/LinkDialogs").then((module) => ({
    default: module.NewShortcutDialog,
  })),
);
const AliasInArchiveDialog = lazy(() =>
  import("@/components/browser/LinkDialogs").then((module) => ({
    default: module.AliasInArchiveDialog,
  })),
);

/** Mounts dialogs and global overlays only while their owning state is active. */
export function DialogHost() {
  const settingsOpen = useUiStore((state) => state.settingsOpen);
  const commandPaletteOpen = useUiStore((state) => state.commandPaletteOpen);
  const batchRenameOpen = useUiStore((state) => state.batchRenamePaths !== null);
  const powerToolsOpen = useUiStore((state) => state.powerToolsOpen);
  const advancedActionOpen = useUiStore((state) => state.advancedAction !== null);
  const folderAppearanceOpen = useUiStore((state) => state.folderAppearancePaths !== null);
  const copyMoveOpen = useUiStore((state) => state.copyMoveTo !== null);
  const toolbarCustomizeOpen = useUiStore((state) => state.toolbarCustomizeOpen);
  const helpOpen = useUiStore((state) => state.helpOpen);
  const viewOptionsOpen = useUiStore((state) => state.viewOptionsOpen);
  const tagEditorOpen = useUiStore((state) => state.tagEditorPaths !== null);
  const smartFolderOpen = useUiStore((state) => state.smartFolderEditor !== null);
  const getInfoOpen = useUiStore((state) => state.getInfoPaths !== null);
  const openWithOpen = useUiStore((state) => state.openWithPath !== null);
  const drivePropertiesOpen = useUiStore((state) => state.drivePropertiesId !== null);
  const networkDialogOpen = useUiStore((state) => state.networkDialog !== null);
  const devView = useUiStore((state) => state.devView);

  const settings = useSettingsStore((state) => state.settings);
  const appInfo = useSettingsStore((state) => state.appInfo);
  const onboardingOpen = Boolean(
    appInfo?.firstRun && settings && !settings.general.onboardingCompleted && devView === "shell",
  );

  const updatePopupOpen = useUpdatesStore((state) => state.popupOpen);
  const quickActionsOpen = useQuickActionsStore((state) => state.dialog !== null);
  const actionConfirmOpen = useActionsStore((state) => state.pendingConfirm !== null);
  const hashResultOpen = useActionsStore((state) => state.lastHashResult !== null);
  const pluginConfirmOpen = usePluginsStore((state) => state.pendingConfirm !== null);
  const pluginArchiveOpen = usePluginsStore((state) => state.archiveBrowser !== null);
  const nearbyPanelOpen = useNearbyStore((state) => state.panelOpen);
  const quickLookOpen = usePreviewStore((state) => state.quickLookOpen);
  const jobCenterOpen = useOperationsStore((state) => state.jobCenterOpen);
  const operationOverlaysOpen = useOperationsStore(
    (state) =>
      state.recovery !== null ||
      state.pendingCancelJobId !== null ||
      state.pendingPermanentDelete !== null ||
      state.pendingVolumeDelete !== null ||
      state.pendingElevation !== null ||
      state.jobs.some(
        (job) =>
          (job.status === "waitingConflict" && Boolean(job.pendingConflict)) ||
          (job.status === "waitingError" && Boolean(job.pendingError)),
      ),
  );
  const extractOpen = useArchivesStore((state) => state.extractDialog !== null);
  const compressOpen = useArchivesStore((state) => state.compressDialog !== null);
  const brokenLinkOpen = useLinksStore((state) => state.brokenLink !== null);
  const externalLinkOpen = useLinksStore((state) => state.externalLink !== null);
  const newShortcutOpen = useLinksStore((state) => state.newShortcut !== null);
  const aliasInArchiveOpen = useLinksStore((state) => state.aliasInArchive !== null);

  return (
    <Suspense fallback={null}>
      {settingsOpen ? <SettingsDialog /> : null}
      {commandPaletteOpen ? <CommandPalette /> : null}
      {batchRenameOpen ? <BatchRenameDialog /> : null}
      {powerToolsOpen ? <PowerToolsDialog /> : null}
      {advancedActionOpen ? <AdvancedQuickActionsDialog /> : null}
      {folderAppearanceOpen ? <FolderAppearanceDialog /> : null}
      {copyMoveOpen ? <CopyMoveDialog /> : null}
      {toolbarCustomizeOpen ? <ToolbarCustomizeDialog /> : null}
      {helpOpen ? <HelpDialog /> : null}
      {onboardingOpen ? <OnboardingDialog /> : null}
      {updatePopupOpen ? <UpdateAvailableDialog /> : null}
      {quickActionsOpen ? <QuickActionsDialog /> : null}
      {hashResultOpen ? <HashResultDialog /> : null}
      {actionConfirmOpen ? <ActionConfirmDialog /> : null}
      {pluginConfirmOpen ? <PluginActionConfirmDialog /> : null}
      {pluginArchiveOpen ? <PluginArchiveDialog /> : null}
      {nearbyPanelOpen ? <NearbyTransferDialog /> : null}
      {quickLookOpen ? <QuickLook /> : null}
      {viewOptionsOpen ? <ViewOptionsDialog /> : null}
      {jobCenterOpen ? <JobCenterDialog /> : null}
      {operationOverlaysOpen ? <OperationOverlays /> : null}
      {tagEditorOpen ? <TagEditorDialog /> : null}
      {smartFolderOpen ? <SmartFolderDialog /> : null}
      {getInfoOpen ? <GetInfoDialog /> : null}
      {openWithOpen ? <OpenWithDialog /> : null}
      {drivePropertiesOpen ? <DrivePropertiesDialog /> : null}
      {networkDialogOpen ? <NetworkConnectDialog /> : null}
      {extractOpen ? <ExtractDialog /> : null}
      {compressOpen ? <CompressDialog /> : null}
      {brokenLinkOpen ? <BrokenLinkDialog /> : null}
      {externalLinkOpen ? <ExternalLinkDialog /> : null}
      {newShortcutOpen ? <NewShortcutDialog /> : null}
      {aliasInArchiveOpen ? <AliasInArchiveDialog /> : null}
    </Suspense>
  );
}
