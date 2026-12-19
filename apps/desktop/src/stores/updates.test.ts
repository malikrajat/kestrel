import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/ipc/client";
import { mockSetUpdateCheckResult, resetMockState } from "@/lib/ipc/mock";
import type { UpdateCheckResult, UpdateInfo } from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUpdatesStore } from "@/stores/updates";

function sampleUpdate(version = "1.1.0"): UpdateInfo {
  return {
    version,
    tag: `v${version}`,
    name: `Kestrel ${version}`,
    notes: `Release notes for ${version}`,
    releaseUrl: `https://github.com/malikrajat/kestrel/releases/tag/v${version}`,
    publishedAt: "2026-12-15T12:00:00Z",
    prerelease: false,
    asset: {
      name: `Kestrel_${version}.0_x64.msix`,
      url: `https://github.com/malikrajat/kestrel/releases/download/v${version}/Kestrel_${version}.0_x64.msix`,
      sizeBytes: 4 * 1024 * 1024,
      sha256: "a".repeat(64),
      kind: "msix",
      recommended: true,
    },
    assets: [],
  };
}

function availableResult(version = "1.1.0"): UpdateCheckResult {
  return {
    status: "update_available",
    currentVersion: "1.0.0",
    channel: "stable",
    repository: "malikrajat/kestrel",
    checkedAtMs: Date.UTC(2026, 11, 15, 12, 0),
    update: sampleUpdate(version),
  };
}

async function resetAll() {
  resetMockState();
  useToastStore.getState().clear();
  useUpdatesStore.getState().reset();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
  });
  await useSettingsStore.getState().load();
}

describe("updates store", () => {
  beforeEach(async () => {
    await resetAll();
  });

  it("detects an available release but waits for an explicit click before downloading", async () => {
    mockSetUpdateCheckResult(availableResult());
    const downloadSpy = vi.spyOn(api, "downloadUpdate");
    const result = await useUpdatesStore.getState().check({ manual: false });
    expect(result?.status).toBe("update_available");
    expect(result?.update?.version).toBe("1.1.0");
    expect(useUpdatesStore.getState().phase).toBe("available");
    expect(useUpdatesStore.getState().popupOpen).toBe(true);
    expect(useUpdatesStore.getState().downloadResult).toBeNull();
    // Detection alone must never start a background download.
    expect(downloadSpy).not.toHaveBeenCalled();
    const toast = useToastStore.getState().toasts[0];
    expect(toast?.title).toContain("Kestrel 1.1.0 is available");
    expect(toast?.actions?.[0]?.label).toBe("Download update");
    expect(toast?.actions?.some((action) => action.label === "What's new")).toBe(true);

    // Clicking Download downloads and shows the ready + install actions.
    toast?.actions?.[0]?.onClick();
    await vi.waitFor(() => {
      expect(useUpdatesStore.getState().phase).toBe("ready");
    });
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const ready = useUpdatesStore.getState();
    expect(ready.downloadResult?.fileName).toBe("Kestrel_1.1.0.0_x64.msix");
    expect(ready.downloadResult?.digestVerified).toBe(true);
    const readyToast = useToastStore.getState().toasts[0];
    expect(readyToast?.tone).toBe("success");
    expect(readyToast?.title).toContain("Update 1.1.0 is ready to install");
    expect(readyToast?.actions?.[0]?.label).toBe("Install & restart");

    // The action launches the installer via the typed IPC command.
    const installSpy = vi.spyOn(api, "installUpdate");
    readyToast?.actions?.[0]?.onClick();
    await vi.waitFor(() => expect(useUpdatesStore.getState().phase).toBe("ready"));
    expect(installSpy).toHaveBeenCalledWith(ready.downloadResult?.path);
    installSpy.mockRestore();
    downloadSpy.mockRestore();
    await vi.waitFor(() => {
      expect(useToastStore.getState().toasts[0]?.title).toBe("Update installer launched");
    });
  });

  it("downloads and installs an available update with one Update now action", async () => {
    mockSetUpdateCheckResult(availableResult());
    const downloadSpy = vi.spyOn(api, "downloadUpdate");
    const installSpy = vi.spyOn(api, "installUpdate");
    await useUpdatesStore.getState().check({ manual: false });
    expect(useUpdatesStore.getState().phase).toBe("available");
    expect(useUpdatesStore.getState().popupOpen).toBe(true);
    expect(downloadSpy).not.toHaveBeenCalled();

    await useUpdatesStore.getState().updateAndInstall();
    await vi.waitFor(() => expect(useUpdatesStore.getState().phase).toBe("ready"));
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    expect(installSpy).toHaveBeenCalledTimes(1);
    expect(useUpdatesStore.getState().popupOpen).toBe(false);
    expect(useUpdatesStore.getState().installWhenReady).toBe(false);
    downloadSpy.mockRestore();
    installSpy.mockRestore();
  });

  it("directs Store-packaged installs to the Microsoft Store instead of self-updating", async () => {
    const appInfo = useSettingsStore.getState().appInfo;
    if (!appInfo) throw new Error("app info missing");
    useSettingsStore.setState({ appInfo: { ...appInfo, packaged: true } });
    mockSetUpdateCheckResult(availableResult());
    const openStoreSpy = vi.spyOn(api, "openStoreUpdates");
    await useUpdatesStore.getState().check({ manual: false });
    expect(useUpdatesStore.getState().phase).toBe("available");
    expect(useUpdatesStore.getState().downloadResult).toBeNull();
    const toast = useToastStore.getState().toasts[0];
    expect(toast?.description).toContain("Microsoft Store");
    expect(toast?.actions?.[0]?.label).toBe("Open Microsoft Store");
    toast?.actions?.[0]?.onClick();
    await vi.waitFor(() => expect(openStoreSpy).toHaveBeenCalledTimes(1));
    openStoreSpy.mockRestore();
  });

  it("reports up-to-date for manual checks and stays quiet on automatic checks", async () => {
    mockSetUpdateCheckResult({
      status: "up_to_date",
      currentVersion: "1.0.0",
      channel: "stable",
      repository: "malikrajat/kestrel",
      checkedAtMs: Date.now(),
      update: null,
    });
    await useUpdatesStore.getState().check({ manual: false });
    expect(useUpdatesStore.getState().phase).toBe("up-to-date");
    expect(useToastStore.getState().toasts).toHaveLength(0);

    await useUpdatesStore.getState().check({ manual: true });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0]?.title).toBe("Kestrel is up to date");
    expect(useToastStore.getState().toasts[0]?.tone).toBe("success");
  });

  it("explains not-configured and disabled update checks", async () => {
    mockSetUpdateCheckResult({
      status: "not_configured",
      currentVersion: "1.0.0",
      channel: "stable",
      repository: "",
      checkedAtMs: Date.now(),
      update: null,
    });
    await useUpdatesStore.getState().check({ manual: true });
    expect(useUpdatesStore.getState().phase).toBe("not-configured");
    expect(useToastStore.getState().toasts[0]?.title).toBe("Update repository is not configured");

    useToastStore.getState().clear();
    await useSettingsStore.getState().mutate((current) => ({
      ...current,
      updates: { ...current.updates, updateChecksEnabled: false },
    }));
    await useUpdatesStore.getState().check({ manual: true });
    expect(useToastStore.getState().toasts[0]?.title).toBe("Update checks are turned off");
    expect(useToastStore.getState().toasts[0]?.tone).toBe("warning");
  });

  it("surfaces check failures to manual callers and records progress events", async () => {
    const spy = vi.spyOn(api, "checkForUpdate").mockRejectedValueOnce(new Error("offline"));
    await useUpdatesStore.getState().check({ manual: true });
    expect(useUpdatesStore.getState().phase).toBe("error");
    expect(useUpdatesStore.getState().error?.code).toBe("INTERNAL");
    const toast = useToastStore.getState().toasts[0];
    expect(toast?.tone).toBe("danger");
    expect(toast?.title).toBe("Could not check for updates");
    spy.mockRestore();

    useUpdatesStore.getState().handleProgress({
      received: 50,
      total: 100,
      percent: 50,
      fileName: "Kestrel.msix",
      phase: "downloading",
    });
    expect(useUpdatesStore.getState().progress?.percent).toBe(50);
  });
});
