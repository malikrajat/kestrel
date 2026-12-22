// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import {
  mockGetElevatedVolumeScanCount,
  mockGetVolumeImageScanLog,
  mockSetPlatformOverride,
  mockSetVolumeDevices,
  resetMockState,
} from "@/lib/ipc/mock";
import type { VolumeDevice } from "@/lib/ipc/types";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { useNetworkStore } from "@/stores/network";
import { resetOperationsState } from "@/stores/operations";
import { resetPlatformState } from "@/stores/platform";
import { resetPreviewState } from "@/stores/preview";
import { resetRenameState } from "@/stores/rename";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { resetTagsState } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  mockSetPlatformOverride(null);
  resetMockState();
  resetBrowserRuntimeState();
  resetPlatformState();
  resetResourceState();
  resetClipboardState();
  resetDragRuntimeState();
  resetOperationsState();
  resetPreviewState();
  resetRenameState();
  resetTagsState();
  useNetworkStore.getState().reset();
  useToastStore.getState().clear();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
  });
  useBrowserStore.setState({
    windowLabel: "main",
    platform: "windows",
    home: "",
    standardLocations: [],
    roots: [],
    favorites: [],
    recents: [],
    tabs: [],
    activeTabId: null,
    closedTabs: [],
    initialized: false,
    initError: null,
  });
  useUiStore.setState({
    devView: "shell",
    settingsOpen: false,
    viewOptionsOpen: false,
    activeRegion: "content",
    addressEditing: false,
    addressEditNonce: 0,
    tagEditorPaths: null,
    getInfoPaths: null,
    openWithPath: null,
    settingsSection: null,
    drivePropertiesId: null,
    networkDialog: null,
  });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
}

async function renderApp() {
  render(<App />);
  await screen.findByTestId("home-hub");
}

async function openThisPc(user: ReturnType<typeof userEvent.setup>) {
  await renderApp();
  const sidebar = screen.getByTestId("sidebar");
  await user.click(within(sidebar).getByTestId("sidebar-computer"));
  const hub = await screen.findByTestId("computer-hub");
  await within(hub).findByTestId("computer-volumes-section");
  return hub;
}

describe("Phase 15.1 universal volume discovery UI", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists mounted volumes, then reveals hidden Mac partitions via the read-only admin scan", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    const hub = await openThisPc(user);

    const section = within(hub).getByTestId("computer-volumes-section");
    await within(section).findByTestId("volume-device-drive-C");
    expect(within(section).getByTestId("volume-device-drive-C")).toHaveTextContent(
      "Local Disk (C:)",
    );
    const cRow = within(section).getByTestId("volume-row-drive-C-0");
    expect(within(cRow).getByTestId("volume-fs-drive-C-0")).toHaveTextContent("NTFS");
    expect(within(cRow).getByTestId("volume-badge-rw")).toBeInTheDocument();
    expect(within(cRow).getByTestId("volume-open-drive-C-0")).toBeInTheDocument();

    const eRow = within(section).getByTestId("volume-row-drive-E-0");
    expect(eRow).toHaveTextContent("USB STICK");
    expect(eRow).toHaveTextContent("Mounted at E:\\");
    expect(within(section).queryByTestId("volume-device-physical-1")).not.toBeInTheDocument();
    expect(within(section).getByTestId("volume-elevated-hint")).toHaveTextContent(
      "Scan hidden partitions",
    );

    // Read-only administrator scan reveals the GPT stick with an APFS partition.
    await user.click(within(section).getByTestId("volume-scan-elevated"));
    await within(section).findByTestId("volume-device-physical-1");
    expect(mockGetElevatedVolumeScanCount()).toBe(1);
    expect(within(section).getByTestId("volume-scan-notice")).toHaveTextContent(
      "Scanned read-only with administrator permission.",
    );
    expect(within(section).getByTestId("volume-device-physical-1")).toHaveTextContent(
      "SanDisk Ultra USB 3.0",
    );
    expect(within(section).getByTestId("volume-device-physical-1")).toHaveTextContent("GPT");
    expect(within(section).getByTestId("volume-device-mode-physical-1")).toHaveTextContent(
      "Admin scan",
    );

    const efiRow = within(section).getByTestId("volume-row-physical-1-1");
    expect(within(efiRow).getByTestId("volume-fs-physical-1-1")).toHaveTextContent("FAT32");
    expect(within(efiRow).getByTestId("volume-badge-rw")).toBeInTheDocument();
    expect(within(efiRow).getByTestId("volume-badge-bootable")).toBeInTheDocument();

    const macRow = within(section).getByTestId("volume-row-physical-1-2");
    expect(macRow).toHaveTextContent("Mac Data");
    expect(macRow).toHaveTextContent("Apple APFS");
    expect(within(macRow).getByTestId("volume-fs-physical-1-2")).toHaveTextContent("APFS");
    expect(within(macRow).getByTestId("volume-badge-ro")).toHaveTextContent("Read-only");
    expect(within(macRow).queryByTestId("volume-badge-rw")).not.toBeInTheDocument();
    expect(within(macRow).getByTestId("volume-note-physical-1-2")).toHaveTextContent(
      "APFS writing is only safe on macOS",
    );
    expect(within(macRow).queryByTestId("volume-open-physical-1-2")).not.toBeInTheDocument();

    const ntfsRow = within(section).getByTestId("volume-row-physical-1-3");
    expect(within(ntfsRow).getByTestId("volume-badge-rw")).toBeInTheDocument();
    expect(within(ntfsRow).getByTestId("volume-open-physical-1-3")).toBeInTheDocument();
    expect(ntfsRow).toHaveTextContent("Mounted at E:\\");

    // Refreshing returns to the unprivileged view (admin results are per-scan).
    await user.click(within(section).getByTestId("volume-refresh"));
    await waitFor(() =>
      expect(within(section).queryByTestId("volume-device-physical-1")).not.toBeInTheDocument(),
    );
  });

  it("shows Linux ext4 as read/write and an admin-scanned APFS partition as read-only", async () => {
    mockSetPlatformOverride("linux");
    const user = userEvent.setup();
    const hub = await openThisPc(user);
    const section = within(hub).getByTestId("computer-volumes-section");
    await within(section).findByTestId("volume-device-physical-nvme0n1");

    const rootRow = within(section).getByTestId("volume-row-physical-nvme0n1-2");
    expect(within(rootRow).getByTestId("volume-fs-physical-nvme0n1-2")).toHaveTextContent("ext4");
    expect(within(rootRow).getByTestId("volume-badge-rw")).toBeInTheDocument();
    expect(rootRow).toHaveTextContent("Mounted at /");

    await user.click(within(section).getByTestId("volume-scan-elevated"));
    await within(section).findByTestId("volume-device-physical-sdc");
    const macRow = within(section).getByTestId("volume-row-physical-sdc-2");
    expect(within(macRow).getByTestId("volume-fs-physical-sdc-2")).toHaveTextContent("APFS");
    expect(within(macRow).getByTestId("volume-badge-ro")).toHaveTextContent("Read-only");
    expect(macRow).toHaveTextContent("Not mounted");
    const linuxRow = within(section).getByTestId("volume-row-physical-sdc-3");
    expect(within(linuxRow).getByTestId("volume-fs-physical-sdc-3")).toHaveTextContent("ext4");
    expect(within(linuxRow).getByTestId("volume-badge-rw")).toBeInTheDocument();
  });

  it("inspects disk images read-only and validates the typed path", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await openThisPc(user);

    await user.click(screen.getByTestId("volume-inspect-image"));
    const dialog = await screen.findByTestId("volume-image-dialog");
    expect(dialog).toHaveTextContent("opened read-only");

    // Empty path shows an inline error and never calls the backend.
    await user.click(within(dialog).getByTestId("volume-image-submit"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("volume-image-error")).toHaveTextContent(
        "Enter a path to an image file.",
      ),
    );
    expect(mockGetVolumeImageScanLog()).toEqual([]);

    // A GPT Mac image shows its partitions with APFS read-only.
    fireEvent.change(within(dialog).getByTestId("volume-image-path"), {
      target: { value: "C:\\images\\mac-backup.img" },
    });
    await user.click(within(dialog).getByTestId("volume-image-submit"));
    const result = await within(dialog).findByTestId("volume-image-result");
    expect(result).toHaveTextContent("mac-backup.img");
    expect(within(result).getByTestId("volume-row-image-1")).toBeInTheDocument();
    expect(within(result).getByTestId("volume-fs-image-1")).toHaveTextContent("FAT32");
    const apfsRow = within(result).getByTestId("volume-row-image-2");
    expect(within(apfsRow).getByTestId("volume-fs-image-2")).toHaveTextContent("APFS");
    expect(within(apfsRow).getByTestId("volume-badge-ro")).toBeInTheDocument();
    expect(within(apfsRow).queryByTestId("volume-badge-rw")).not.toBeInTheDocument();
    expect(mockGetVolumeImageScanLog()).toEqual(["C:\\images\\mac-backup.img"]);

    // An ISO image is recognized as a whole-device read-only filesystem.
    fireEvent.change(within(dialog).getByTestId("volume-image-path"), {
      target: { value: "D:\\isos\\installer.iso" },
    });
    await user.click(within(dialog).getByTestId("volume-image-submit"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("volume-image-result")).toHaveTextContent("installer.iso"),
    );
    const isoRow = within(dialog).getByTestId("volume-row-image-0");
    expect(isoRow).toHaveTextContent("KESTREL_ISO");
    expect(within(isoRow).getByTestId("volume-fs-image-0")).toHaveTextContent("ISO 9660");
    expect(within(isoRow).getByTestId("volume-badge-ro")).toBeInTheDocument();

    // Unsupported image paths surface a readable error and clear the old result.
    fireEvent.change(within(dialog).getByTestId("volume-image-path"), {
      target: { value: "C:\\images\\notes.txt" },
    });
    await user.click(within(dialog).getByTestId("volume-image-submit"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("volume-image-error")).toHaveTextContent(
        "The disk image could not be opened.",
      ),
    );
    expect(within(dialog).queryByTestId("volume-image-result")).not.toBeInTheDocument();

    const closeButtons = within(dialog).getAllByRole("button", { name: /^Close/ });
    await user.click(closeButtons[closeButtons.length - 1]!);
    await waitFor(() =>
      expect(screen.queryByTestId("volume-image-dialog")).not.toBeInTheDocument(),
    );
  });

  it("shows encrypted and unsupported volumes as detected only, with warnings and empty state", async () => {
    mockSetPlatformOverride("windows");
    const encryptedDevice: VolumeDevice = {
      id: "physical:9",
      name: "BitLocker Stick",
      kind: "removable",
      transport: "usb",
      size: 16_000_000_000,
      scheme: "gpt",
      tableName: "GPT",
      rawAccess: true,
      elevated: true,
      warnings: ["Partition 2 extends past the end of the device; clamped."],
      volumes: [
        {
          index: 1,
          scheme: "gpt",
          name: "BitLocker Drive",
          typeLabel: "Microsoft basic data",
          offset: 1_048_576,
          size: 16_000_000_000,
          bootable: false,
          fs: { kind: "bitlocker", version: "BitLocker", note: "Encrypted volume (BitLocker)." },
          readSupported: false,
          writeSupported: false,
          accessNote: "Encrypted volume — unlock support is planned.",
          mounted: false,
          osReadOnly: false,
        },
        {
          index: 2,
          scheme: "gpt",
          name: "Mystery",
          typeLabel: "GPT partition",
          offset: 16_000_000_000,
          size: 1_000_000,
          bootable: false,
          fs: { kind: "unknown" },
          readSupported: false,
          writeSupported: false,
          accessNote: "Unrecognized filesystem — left untouched.",
          mounted: false,
          osReadOnly: false,
        },
      ],
    };
    mockSetVolumeDevices([encryptedDevice]);
    const user = userEvent.setup();
    const hub = await openThisPc(user);
    const section = within(hub).getByTestId("computer-volumes-section");
    const card = await within(section).findByTestId("volume-device-physical-9");
    expect(card).toHaveTextContent("BitLocker Stick");
    expect(card).toHaveTextContent("Partition 2 extends past the end of the device; clamped.");

    const bitlockerRow = within(section).getByTestId("volume-row-physical-9-1");
    expect(within(bitlockerRow).getByTestId("volume-fs-physical-9-1")).toHaveTextContent(
      "BitLocker",
    );
    expect(within(bitlockerRow).getByTestId("volume-badge-none")).toHaveTextContent("Encrypted");
    expect(within(bitlockerRow).queryByTestId("volume-badge-rw")).not.toBeInTheDocument();
    expect(bitlockerRow).toHaveTextContent("Not mounted");

    const unknownRow = within(section).getByTestId("volume-row-physical-9-2");
    expect(within(unknownRow).getByTestId("volume-fs-physical-9-2")).toHaveTextContent("Unknown");
    expect(within(unknownRow).getByTestId("volume-badge-none")).toHaveTextContent("Detected only");

    // Custom empty device list renders the empty state.
    mockSetVolumeDevices([]);
    await user.click(within(section).getByTestId("volume-refresh"));
    await within(section).findByTestId("volume-empty");
    expect(within(section).getByTestId("volume-empty")).toHaveTextContent(
      "No disks were detected.",
    );
  });
});
