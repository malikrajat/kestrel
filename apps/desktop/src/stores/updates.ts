import { create } from "zustand";
import { formatBytes, t } from "@/i18n";
import { api, toErrorEnvelope } from "@/lib/ipc/client";
import type {
  ErrorEnvelope,
  UpdateCheckResult,
  UpdateDownloadProgress,
  UpdateDownloadResult,
  UpdateInfo,
} from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { type ToastInput, useToastStore } from "@/stores/toast";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error"
  | "not-configured";

interface UpdateState {
  phase: UpdatePhase;
  result: UpdateCheckResult | null;
  error: ErrorEnvelope | null;
  progress: UpdateDownloadProgress | null;
  downloadResult: UpdateDownloadResult | null;
  /** True while the most recent check was triggered from the About panel. */
  manualCheck: boolean;
  /** Startup/check popup announcing an available update. */
  popupOpen: boolean;
  /** Set when the user clicked Update while an automatic download was still running. */
  installWhenReady: boolean;
  check: (options?: { manual?: boolean }) => Promise<UpdateCheckResult | null>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  /** One-click update: download if needed, then launch the installer. */
  updateAndInstall: () => Promise<void>;
  dismissPopup: () => void;
  openReleaseNotes: () => Promise<void>;
  openStore: () => Promise<void>;
  handleProgress: (progress: UpdateDownloadProgress) => void;
  reset: () => void;
}

let activeToastId: string | null = null;

function showUpdateToast(input: ToastInput): string {
  const toasts = useToastStore.getState();
  if (activeToastId) toasts.dismiss(activeToastId);
  activeToastId = toasts.push({ ...input, force: true });
  return activeToastId;
}

function dismissUpdateToast(): void {
  if (!activeToastId) return;
  useToastStore.getState().dismiss(activeToastId);
  activeToastId = null;
}

async function openUrl(url: string, failureTitle: string): Promise<void> {
  try {
    await api.openExternalUrl(url);
  } catch (error) {
    useToastStore.getState().pushError(toErrorEnvelope(error), failureTitle);
  }
}

function sizeLabel(update: UpdateInfo): string {
  const size = update.asset?.sizeBytes;
  return typeof size === "number" && size > 0 ? formatBytes(size) : "";
}

function availableToastFor(update: UpdateInfo, packaged: boolean) {
  const asset = update.asset;
  const assetLine = asset
    ? t("updates.availableBody", {
        name: asset.name,
        size: sizeLabel(update) || `${asset.sizeBytes} B`,
      })
    : t("updates.availableBodyNoAsset", { name: update.name });
  const releaseAction = {
    label: t("updates.actionReleaseNotes"),
    onClick: () => void useUpdatesStore.getState().openReleaseNotes(),
  };
  if (packaged) {
    return {
      title: t("updates.availableTitle", { version: update.version }),
      description: t("updates.availableStoreDescription"),
      tone: "info" as const,
      durationMs: 0,
      actions: [
        {
          label: t("updates.actionOpenStore"),
          onClick: () => void useUpdatesStore.getState().openStore(),
        },
        releaseAction,
      ],
    };
  }
  // Detection never starts a download by itself: the user must explicitly
  // click "Download update" (toast) or "Update now" (popup) before Kestrel
  // sends any request for the installer asset.
  return {
    title: t("updates.availableTitle", { version: update.version }),
    description: assetLine,
    tone: "info" as const,
    durationMs: 0,
    actions: [
      ...(asset
        ? [
            {
              label: t("updates.actionDownload"),
              onClick: () => void useUpdatesStore.getState().downloadUpdate(),
            },
          ]
        : []),
      releaseAction,
    ],
  };
}

export const useUpdatesStore = create<UpdateState>((set, get) => ({
  phase: "idle",
  result: null,
  error: null,
  progress: null,
  downloadResult: null,
  manualCheck: false,
  popupOpen: false,
  installWhenReady: false,

  check: async ({ manual = false } = {}) => {
    const current = get();
    if (
      current.phase === "checking" ||
      current.phase === "downloading" ||
      current.phase === "installing"
    ) {
      return current.result;
    }
    const settingsState = useSettingsStore.getState();
    const settings = settingsState.settings;
    const appInfo = settingsState.appInfo;
    if (!settings || !appInfo) return null;
    if (!settings.updates.updateChecksEnabled) {
      set({ phase: "not-configured", manualCheck: manual, error: null });
      if (manual) {
        showUpdateToast({
          title: t("updates.disabledTitle"),
          description: t("updates.disabledBody"),
          tone: "warning",
          durationMs: 6000,
        });
      }
      return null;
    }
    set({ phase: "checking", manualCheck: manual, error: null });
    try {
      const result = await api.checkForUpdate();
      set({ result });
      if (result.status === "not_configured") {
        set({ phase: "not-configured" });
        if (manual) {
          showUpdateToast({
            title: t("updates.notConfiguredTitle"),
            description: t("updates.notConfiguredBody"),
            tone: "info",
            durationMs: 7000,
          });
        }
        return result;
      }
      if (result.status === "up_to_date" || !result.update) {
        set({ phase: "up-to-date" });
        if (manual) {
          showUpdateToast({
            title: t("updates.upToDateTitle"),
            description: t("updates.upToDateBody", { version: result.currentVersion }),
            tone: "success",
            durationMs: 5000,
          });
        }
        return result;
      }
      const update = result.update;
      set({ phase: "available", popupOpen: true, installWhenReady: false });
      showUpdateToast(availableToastFor(update, appInfo.packaged));
      return result;
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ phase: "error", error: envelope });
      if (manual) {
        showUpdateToast({
          title: t("updates.checkFailedTitle"),
          description: `${envelope.message} (${envelope.code})`,
          detail: envelope.detail,
          tone: "danger",
          durationMs: 10000,
        });
      }
      return null;
    }
  },

  downloadUpdate: async () => {
    const current = get();
    const appInfo = useSettingsStore.getState().appInfo;
    const update = current.result?.update;
    if (!update) return;
    if (appInfo?.packaged) {
      await get().openStore();
      return;
    }
    if (current.phase === "downloading" || current.phase === "installing") return;
    set({ phase: "downloading", error: null, progress: null, downloadResult: null });
    try {
      const result = await api.downloadUpdate();
      set({
        phase: "ready",
        downloadResult: result,
        progress: {
          received: result.bytes,
          total: result.bytes,
          percent: 100,
          fileName: result.fileName,
          phase: "ready",
        },
      });
      showUpdateToast({
        title: t("updates.readyTitle", { version: result.version }),
        description: t("updates.readyBody", {
          fileName: result.fileName,
          size: formatBytes(result.bytes),
        }),
        tone: "success",
        durationMs: 0,
        actions: [
          {
            label: t("updates.actionInstall"),
            onClick: () => void useUpdatesStore.getState().installUpdate(),
          },
          {
            label: t("updates.actionReleaseNotes"),
            onClick: () => void useUpdatesStore.getState().openReleaseNotes(),
          },
        ],
      });
      if (get().installWhenReady) {
        set({ installWhenReady: false });
        await get().installUpdate();
      }
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ phase: "error", error: envelope, installWhenReady: false });
      showUpdateToast({
        title: t("updates.downloadFailedTitle"),
        description: `${envelope.message} (${envelope.code})`,
        detail: envelope.detail,
        tone: "danger",
        durationMs: 12000,
        actions: [
          {
            label: t("updates.retry"),
            onClick: () => void useUpdatesStore.getState().downloadUpdate(),
          },
          {
            label: t("updates.actionReleaseNotes"),
            onClick: () => void useUpdatesStore.getState().openReleaseNotes(),
          },
        ],
      });
    }
  },

  installUpdate: async () => {
    const current = get();
    const path = current.downloadResult?.path;
    if (!path) return;
    set({ phase: "installing", error: null });
    try {
      await api.installUpdate(path);
      const packaged = useSettingsStore.getState().appInfo?.packaged ?? false;
      showUpdateToast({
        title: t("updates.installerLaunchedTitle"),
        description: packaged
          ? t("updates.installLaunchedStoreBody")
          : t("updates.installerLaunchedBody"),
        tone: "info",
        durationMs: 8000,
      });
      set({ phase: "ready", popupOpen: false });
    } catch (error) {
      const envelope = toErrorEnvelope(error);
      set({ phase: "error", error: envelope });
      showUpdateToast({
        title: t("updates.installFailedTitle"),
        description: `${envelope.message} (${envelope.code})`,
        detail: envelope.detail,
        tone: "danger",
        durationMs: 12000,
      });
    }
  },

  updateAndInstall: async () => {
    const current = get();
    const appInfo = useSettingsStore.getState().appInfo;
    if (!current.result?.update) return;
    if (appInfo?.packaged) {
      await current.openStore();
      return;
    }
    if (current.phase === "installing") return;
    if (current.phase === "ready" && current.downloadResult) {
      await current.installUpdate();
      return;
    }
    if (current.phase === "downloading") {
      set({ installWhenReady: true });
      return;
    }
    set({ installWhenReady: true });
    await get().downloadUpdate();
  },

  dismissPopup: () => set({ popupOpen: false }),

  openReleaseNotes: async () => {
    const url = get().result?.update?.releaseUrl;
    if (!url) {
      showUpdateToast({
        title: t("updates.releaseNotesUnavailable"),
        tone: "info",
        durationMs: 5000,
      });
      return;
    }
    await openUrl(url, t("updates.checkFailedTitle"));
  },

  openStore: async () => {
    try {
      await api.openStoreUpdates();
      const update = get().result?.update;
      if (update) {
        showUpdateToast({
          title: t("updates.availableTitle", { version: update.version }),
          description: t("updates.availableStoreDescription"),
          tone: "info",
          durationMs: 8000,
        });
      }
    } catch (error) {
      useToastStore.getState().pushError(toErrorEnvelope(error));
    }
  },

  handleProgress: (progress) => set({ progress }),

  reset: () => {
    dismissUpdateToast();
    activeToastId = null;
    set({
      phase: "idle",
      result: null,
      error: null,
      progress: null,
      downloadResult: null,
      manualCheck: false,
      popupOpen: false,
      installWhenReady: false,
    });
  },
}));
