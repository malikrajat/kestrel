import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { UpdateAvailableDialog } from "@/components/shell/UpdateAvailableDialog";
import { mockSetUpdateCheckResult, resetMockState } from "@/lib/ipc/mock";
import type { UpdateCheckResult } from "@/lib/ipc/types";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUpdatesStore } from "@/stores/updates";

const availableResult: UpdateCheckResult = {
  status: "update_available",
  currentVersion: "1.6.0",
  channel: "stable",
  repository: "malikrajat/kestrel",
  checkedAtMs: Date.UTC(2026, 11, 18, 12, 0),
  update: {
    version: "1.7.0",
    tag: "v1.7.0",
    name: "Kestrel 1.7.0",
    notes: "Preserves bookmarks and tags across upgrades.",
    releaseUrl: "https://github.com/malikrajat/kestrel/releases/tag/v1.7.0",
    publishedAt: "2026-12-18T12:00:00Z",
    prerelease: false,
    asset: {
      name: "Kestrel_1.7.0_x64-setup.exe",
      url: "https://github.com/malikrajat/kestrel/releases/download/v1.7.0/Kestrel_1.7.0_x64-setup.exe",
      sizeBytes: 5 * 1024 * 1024,
      sha256: "a".repeat(64),
      kind: "exe",
      recommended: true,
    },
    assets: [],
  },
};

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

describe("UpdateAvailableDialog", () => {
  beforeEach(async () => {
    await resetAll();
  });

  it("shows the release popup, waits for confirmation, then installs", async () => {
    const user = userEvent.setup();
    mockSetUpdateCheckResult(availableResult);
    render(<UpdateAvailableDialog />);

    await act(async () => {
      await useUpdatesStore.getState().check({ manual: false });
    });
    expect(await screen.findByTestId("update-dialog")).toHaveTextContent(
      "Kestrel 1.7.0 is available",
    );
    expect(screen.getByTestId("update-dialog")).toHaveTextContent(
      "Preserves bookmarks and tags across upgrades.",
    );
    // The popup appears before any download is requested.
    expect(useUpdatesStore.getState().phase).toBe("available");
    expect(useUpdatesStore.getState().downloadResult).toBeNull();

    await user.click(screen.getByTestId("update-dialog-update"));
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((toast) => toast.title === "Update installer launched"),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByTestId("update-dialog")).not.toBeInTheDocument());
  });

  it("can be dismissed with Later", async () => {
    const user = userEvent.setup();
    mockSetUpdateCheckResult(availableResult);
    render(<UpdateAvailableDialog />);
    await act(async () => {
      await useUpdatesStore.getState().check({ manual: false });
    });
    expect(await screen.findByTestId("update-dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Later" }));
    await waitFor(() => expect(screen.queryByTestId("update-dialog")).not.toBeInTheDocument());
  });
});
