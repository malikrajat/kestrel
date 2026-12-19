// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import {
  mockSetNetworkDiscoveryDelay,
  mockSetPlatformOverride,
  resetMockState,
} from "@/lib/ipc/mock";
import { mockFsHome } from "@/lib/ipc/mock_fs";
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

function readMockLog<T>(key: string): T[] {
  const raw = localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T[]) : [];
}

function driveKey(label: string): string {
  return label.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

describe("Phase 10 drives, network, cloud and devices UI", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows This PC with folders, drives, capacity, cloud, network and portable fallback; navigates cards and opens drive properties", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByTestId("sidebar");
    await user.click(within(sidebar).getByTestId("sidebar-computer"));
    const hub = await screen.findByTestId("computer-hub");
    await within(hub).findByTestId("computer-drives");

    expect(within(hub).getByTestId("computer-folder-documents")).toBeInTheDocument();
    expect(within(hub).getByTestId("drive-card-C")).toHaveTextContent("Local Disk (C:)");
    expect(within(hub).getByTestId("drive-card-E")).toHaveTextContent("USB Drive (E:)");
    const bar = within(within(hub).getByTestId("drive-card-C")).getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow");
    expect(bar).toHaveAccessibleName(/Local Disk \(C:\)/);
    expect(within(hub).getByTestId("cloud-root-onedrive")).toHaveTextContent("OneDrive");
    expect(within(hub).getByTestId("computer-portable-section")).toHaveTextContent(
      /system file manager/i,
    );
    // Opening This PC must not scan the LAN on mount; discovery only runs when
    // the user explicitly clicks Refresh in the network section.
    await within(hub).findByTestId("computer-network-section");
    expect(within(hub).queryByTestId("computer-network-resources")).not.toBeInTheDocument();
    await user.click(within(hub).getByTestId("computer-network-refresh"));
    await within(hub).findByTestId("computer-network-resources");
    expect(within(hub).getByTestId("computer-network-section")).toHaveTextContent("NAS");

    // Arrow-key navigation between drive cards.
    const driveGrid = within(hub).getByTestId("computer-drives");
    const cards = Array.from(driveGrid.querySelectorAll<HTMLButtonElement>("[data-computer-card]"));
    expect(cards.length).toBeGreaterThan(1);
    cards[0]!.focus();
    fireEvent.keyDown(driveGrid, { key: "ArrowRight" });
    expect(document.activeElement).toBe(cards[1]);

    // Drive properties: capacity, details, unsafe actions disabled with reason, destructive tool confirmation.
    await user.click(within(hub).getByTestId("drive-properties-C"));
    const dialog = await screen.findByTestId("drive-properties-dialog");
    await within(dialog).findByTestId("drive-tool-row-format");
    expect(within(dialog).getByTestId("drive-detail-name")).toHaveTextContent("Local Disk");
    expect(within(dialog).getByTestId("drive-detail-fs")).toHaveTextContent("NTFS");
    expect(within(dialog).getByTestId("drive-detail-media")).toHaveTextContent("SSD");
    expect(within(dialog).getByTestId("drive-properties-capacity")).toHaveTextContent(/free/);
    expect(within(dialog).getByTestId("drive-properties-capacity")).toHaveTextContent(/256 GB/);
    expect(within(dialog).getByTestId("drive-action-eject")).toBeDisabled();
    expect(within(dialog).getByTestId("drive-action-unmount")).toBeDisabled();
    expect(within(dialog).getByTestId("drive-unsafe-explanation")).toHaveTextContent(
      /cannot be unmounted safely/i,
    );

    await user.click(within(dialog).getByTestId("drive-tool-run-format"));
    const confirm = await within(dialog).findByTestId("drive-tool-confirm");
    expect(confirm).toHaveTextContent(/Format/);
    await user.click(within(confirm).getByTestId("drive-tool-confirm-yes"));
    await waitFor(() =>
      expect(readMockLog<{ tool: string }>("kestrel.mock.driveToolCalls")).toEqual([
        { id: "C:\\", tool: "format" },
      ]),
    );
    expect(await within(dialog).findByTestId("drive-tool-message")).toHaveTextContent(/Format/);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // Mount ISO/VHD flow on Windows.
    await user.click(within(hub).getByTestId("drive-properties-C"));
    const dialog2 = await screen.findByTestId("drive-properties-dialog");
    fireEvent.change(within(dialog2).getByTestId("drive-mount-image-input"), {
      target: { value: "C:\\images\\tools.iso" },
    });
    await user.click(within(dialog2).getByTestId("drive-mount-image-button"));
    expect(await within(dialog2).findByTestId("drive-mount-image-message")).toHaveTextContent(
      /mounted/i,
    );
    await waitFor(() =>
      expect(readMockLog<{ path: string }>("kestrel.mock.mountImageCalls")).toEqual([
        { path: "C:\\images\\tools.iso" },
      ]),
    );
  });

  it("ejects removable media from drive properties and refreshes the hub", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    await user.click(within(screen.getByTestId("sidebar")).getByTestId("sidebar-computer"));
    const hub = await screen.findByTestId("computer-hub");
    await within(hub).findByTestId("drive-card-E");
    await user.click(within(hub).getByTestId(`drive-properties-${driveKey("E:")}`));
    const dialog = await screen.findByTestId("drive-properties-dialog");
    expect(within(dialog).getByTestId("drive-action-eject")).toBeEnabled();
    await user.click(within(dialog).getByTestId("drive-action-eject"));
    await waitFor(() =>
      expect(screen.queryByTestId("drive-properties-dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(within(hub).queryByTestId("drive-card-E")).not.toBeInTheDocument());
  });

  it("shows cloud placeholder badges/columns, provider actions in context menu and details pane, and hydrates on open", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByTestId("sidebar");
    await user.click(await within(sidebar).findByTestId("sidebar-cloud-onedrive"));
    await screen.findByTestId("details-view");
    await screen.findByText("online-report.docx");
    const path = `${mockFsHome()}\\OneDrive\\online-report.docx`;
    const row = () =>
      screen
        .getAllByText("online-report.docx")
        .map((node) => node.closest<HTMLElement>("[data-entry-id]"))
        .find((node): node is HTMLElement => Boolean(node))!;
    await waitFor(() =>
      expect(within(row()).getByTestId("entry-badge-online-only")).toBeInTheDocument(),
    );
    expect(within(row()).getByTestId("entry-cloud-online-column")).toHaveTextContent("Online only");
    await waitFor(() =>
      expect(useNetworkStore.getState().cloudStatus[path]?.onlineOnly).toBe(true),
    );

    // Context-menu provider action: Always keep on this device -> badge/status update.
    fireEvent.contextMenu(row());
    const menu = await screen.findByTestId("item-context-menu");
    const trigger = await within(menu).findByTestId("context-cloud-actions");
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
    const keepAction = await screen.findByTestId("context-cloud-action-shell:70");
    expect(keepAction).toHaveTextContent("Always keep on this device");
    await user.click(keepAction);
    await waitFor(() =>
      expect(readMockLog<{ commandId: number }>("kestrel.mock.shellInvokes")[0]?.commandId).toBe(
        70,
      ),
    );
    await waitFor(() =>
      expect(within(row()).getByTestId("entry-badge-cloud-keep")).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(within(row()).queryByTestId("entry-badge-online-only")).not.toBeInTheDocument(),
    );

    // Details pane shows cloud status + provider actions; Free up space turns it online-only again.
    fireEvent.keyDown(window, { key: "P", code: "KeyP", altKey: true, shiftKey: true });
    await user.click(within(row()).getByText("online-report.docx"));
    const details = await screen.findByTestId("details-pane-content");
    const cloudSection = await within(details).findByTestId("cloud-status-section");
    expect(cloudSection).toHaveTextContent("OneDrive");
    const freeUp = await within(cloudSection).findByRole("button", { name: "Free up space" });
    await user.click(freeUp);
    await waitFor(() =>
      expect(readMockLog<{ commandId: number }>("kestrel.mock.shellInvokes")[1]?.commandId).toBe(
        71,
      ),
    );
    await waitFor(() =>
      expect(within(row()).getByTestId("entry-badge-online-only")).toBeInTheDocument(),
    );

    // Opening an online-only file shows a hydration spinner briefly.
    await user.dblClick(within(row()).getByText("online-report.docx"));
    await within(row()).findByTestId("entry-cloud-hydrating");
    await waitFor(
      () => expect(within(row()).queryByTestId("entry-cloud-hydrating")).not.toBeInTheDocument(),
      { timeout: 3000 },
    );
  });

  it("discovers network hosts, maps a drive with confirmation/security copy, disconnects it and manages recent servers", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByTestId("sidebar");
    await user.click(within(sidebar).getByTestId("sidebar-network"));
    const hub = await screen.findByTestId("network-hub");
    await within(hub).findByTestId("network-resource-nas");
    await user.click(within(hub).getByTestId("network-item-nas"));
    await within(hub).findByTestId("network-share-nas-team");

    // Authentication failure keeps the dialog open with an actionable error.
    await user.click(within(hub).getByTestId("network-map"));
    const dialog = await screen.findByTestId("network-connect-dialog");
    expect(within(dialog).getByTestId("network-security-note")).toHaveTextContent(/never writes/i);
    fireEvent.change(within(dialog).getByTestId("network-uri-input"), {
      target: { value: "\\\\NAS\\Team" },
    });
    fireEvent.change(within(dialog).getByTestId("network-password-input"), {
      target: { value: "wrong" },
    });
    await user.click(within(dialog).getByTestId("network-connect-submit"));
    expect(await within(dialog).findByTestId("network-connect-error")).toHaveTextContent(
      /Authentication failed/i,
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    // Successful mapping adds a drive, recent server, bookmark and navigates to the share.
    await user.click(within(hub).getByTestId("network-map"));
    const dialog2 = await screen.findByTestId("network-connect-dialog");
    fireEvent.change(within(dialog2).getByTestId("network-uri-input"), {
      target: { value: "\\\\NAS\\Photos" },
    });
    expect(within(dialog2).getByTestId("network-bookmark")).toHaveAttribute(
      "data-state",
      "checked",
    );
    await user.click(within(dialog2).getByTestId("network-connect-submit"));
    await screen.findByTestId("details-view");
    await screen.findByText("sunset.jpg");
    expect(screen.getByTestId("address-bar")).toHaveTextContent("\\\\NAS\\Photos");
    await waitFor(() =>
      expect(useNetworkStore.getState().recentServers[0]?.uri).toBe("\\\\NAS\\Photos"),
    );
    await waitFor(() =>
      expect(
        useBrowserStore.getState().favorites.some((fav) => fav.path === "\\\\NAS\\Photos"),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId("sidebar")).toHaveTextContent("Photos (F:)"));

    // Network hub lists the mapped drive and recent server; disconnect and clear work.
    await user.click(within(screen.getByTestId("sidebar")).getByTestId("sidebar-network"));
    const hub2 = await screen.findByTestId("network-hub");
    expect(await within(hub2).findByTestId("network-mapped-F")).toHaveTextContent("Photos (F:)");
    expect(await within(hub2).findByTestId("network-recent-row")).toHaveTextContent(
      "\\\\NAS\\Photos",
    );
    await user.click(within(hub2).getByTestId("network-mapped-disconnect-F"));
    await waitFor(() =>
      expect(within(hub2).queryByTestId("network-mapped-F")).not.toBeInTheDocument(),
    );
    const recentRows = await within(hub2).findAllByTestId("network-recent-row");
    expect(recentRows[0]).toHaveTextContent("\\\\NAS\\Photos");
    await user.click(within(hub2).getByTestId("network-recent-clear"));
    expect(await within(hub2).findByTestId("network-recent-empty")).toBeInTheDocument();
  });

  it("cancels network discovery without a stale result overwriting the cancelled state", async () => {
    mockSetPlatformOverride("windows");
    mockSetNetworkDiscoveryDelay(400);
    const user = userEvent.setup();
    await renderApp();
    await user.click(within(screen.getByTestId("sidebar")).getByTestId("sidebar-network"));
    const hub = await screen.findByTestId("network-hub");
    await user.click(await within(hub).findByTestId("network-cancel"));
    expect(await within(hub).findByTestId("network-cancelled")).toHaveTextContent(/cancelled/i);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(within(hub).getByTestId("network-cancelled")).toBeInTheDocument();
  });

  it("renders Computer, mountable removable media, GNOME Disks tools, GVFS shares and Connect to Server on Linux", async () => {
    mockSetPlatformOverride("linux");
    const user = userEvent.setup();
    await renderApp();
    expect(await screen.findByTestId("home-cloud-nextcloud")).toBeInTheDocument();
    expect(screen.queryByTestId("home-cloud-icloud")).not.toBeInTheDocument();
    expect(screen.getByTestId("home-drives-summary")).toHaveTextContent("File System");

    const sidebar = screen.getByTestId("sidebar");
    expect(await within(sidebar).findByTestId("sidebar-cloud-nextcloud")).toBeInTheDocument();
    await user.click(within(sidebar).getByTestId("sidebar-computer"));
    const hub = await screen.findByTestId("computer-hub");
    await within(hub).findByTestId("computer-drives");
    expect(within(hub).getByRole("heading", { name: "Computer" })).toBeInTheDocument();
    expect(within(hub).queryByTestId("computer-wsl-section")).not.toBeInTheDocument();
    expect(within(hub).getByTestId("computer-connect-network")).toBeInTheDocument();
    expect(within(hub).queryByTestId("computer-map-network-drive")).not.toBeInTheDocument();
    expect(within(hub).queryByTestId("cloud-root-icloud")).not.toBeInTheDocument();

    // Mount an unmounted removable device from properties.
    await user.click(within(hub).getByTestId(`drive-properties-${driveKey("/dev/sdc1")}`));
    const dialog = await screen.findByTestId("drive-properties-dialog");
    await user.click(await within(dialog).findByTestId("drive-action-mount"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("drive-detail-path")).toHaveTextContent(
        "/media/mock/SD Card",
      ),
    );
    expect(within(dialog).getByTestId("drive-detail-flags")).toHaveTextContent(/Mounted/);
    // Linux drive tools delegate to GNOME Disks via confirmation.
    const toolRow = await within(dialog).findByTestId("drive-tool-row-format");
    await user.click(within(toolRow).getByTestId("drive-tool-run-format"));
    const confirm = await within(dialog).findByTestId("drive-tool-confirm");
    await user.click(within(confirm).getByTestId("drive-tool-confirm-yes"));
    await waitFor(() =>
      expect(readMockLog<{ tool: string }>("kestrel.mock.driveToolCalls").length).toBe(1),
    );
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // GVFS discovery -> expand server -> connect share -> address breadcrumb shows smb:// URI.
    await user.click(within(sidebar).getByTestId("sidebar-network"));
    const networkHub = await screen.findByTestId("network-hub");
    await within(networkHub).findByTestId("network-resource-nas-local");
    await user.click(await within(networkHub).findByTestId("network-toggle-nas-local"));
    const shareButton = await within(networkHub).findByTestId(
      "network-share-connect-nas-local-team",
    );
    await user.click(shareButton);
    await screen.findByTestId("details-view");
    await screen.findByText("roadmap.docx");
    expect(screen.getByTestId("address-bar")).toHaveTextContent("smb://nas.local/Team");
    await user.dblClick(screen.getByText("Design"));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Design"));
    expect(screen.getByTestId("address-bar")).toHaveTextContent("smb://nas.local/Team");

    // Connect to Server dialog: URI + credentials + keyring/security copy, bookmark saved.
    await user.click(within(sidebar).getByTestId("sidebar-network"));
    const hub2 = await screen.findByTestId("network-hub");
    await user.click(await within(hub2).findByTestId("network-connect"));
    const connectDialog = await screen.findByTestId("network-connect-dialog");
    expect(within(connectDialog).getByTestId("network-security-note")).toHaveTextContent(
      /keyring/i,
    );
    expect(within(connectDialog).queryByTestId("network-uri-input")).not.toBeNull();
    fireEvent.change(within(connectDialog).getByTestId("network-uri-input"), {
      target: { value: "smb://nas.local/Photos" },
    });
    fireEvent.change(within(connectDialog).getByTestId("network-username-input"), {
      target: { value: "rajat" },
    });
    await user.click(within(connectDialog).getByTestId("network-connect-submit"));
    await screen.findByTestId("details-view");
    await screen.findByText("sunset.jpg");
    expect(screen.getByTestId("address-bar")).toHaveTextContent("smb://nas.local/Photos");
    await waitFor(() =>
      expect(useNetworkStore.getState().recentServers[0]?.uri).toBe("smb://nas.local/Photos"),
    );
    expect(
      useBrowserStore
        .getState()
        .favorites.some(
          (favorite) =>
            favorite.name === "Photos" &&
            favorite.path.includes("smb-share:server=nas.local,share=Photos"),
        ),
    ).toBe(true);
  });

  it("manages cloud roots and recent servers in Settings â†’ Cloud & Network and documents iCloud in About", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cloud & Network" }));
    const panel = await screen.findByTestId("settings-cloud-panel");
    await within(panel).findByTestId("settings-cloud-root-onedrive");

    const showOneDrive = within(panel).getByRole("switch", {
      name: "Show OneDrive in the sidebar and hubs",
    });
    expect(showOneDrive).toHaveAttribute("data-state", "checked");
    await user.click(showOneDrive);
    await waitFor(() =>
      expect(
        within(panel).getByRole("switch", {
          name: "Show OneDrive in the sidebar and hubs",
        }),
      ).toHaveAttribute("data-state", "unchecked"),
    );
    expect(screen.queryByTestId("sidebar-cloud-onedrive")).not.toBeInTheDocument();
    await user.click(
      within(panel).getByRole("switch", { name: "Show OneDrive in the sidebar and hubs" }),
    );
    expect(await screen.findByTestId("sidebar-cloud-onedrive")).toBeInTheDocument();

    // Invalid custom folder shows inline validation.
    fireEvent.change(within(panel).getByTestId("cloud-add-path"), {
      target: { value: `${mockFsHome()}\\missing-sync-folder` },
    });
    await user.click(within(panel).getByTestId("cloud-add-submit"));
    expect(await within(panel).findByText(/could not be found/i)).toBeInTheDocument();

    // Add an existing folder as a custom cloud root; it appears in Settings and the sidebar, then remove it.
    fireEvent.change(within(panel).getByTestId("cloud-add-path"), {
      target: { value: `${mockFsHome()}\\Downloads` },
    });
    fireEvent.change(within(panel).getByTestId("cloud-add-label"), {
      target: { value: "Downloads Sync" },
    });
    await user.click(within(panel).getByTestId("cloud-add-submit"));
    expect(
      await within(panel).findByTestId("settings-cloud-root-generic-custom"),
    ).toHaveTextContent("Downloads Sync");
    expect(await screen.findByTestId("sidebar-cloud-generic")).toHaveTextContent("Downloads Sync");
    await user.click(within(panel).getByTestId("settings-cloud-remove-custom"));
    await waitFor(() =>
      expect(
        within(panel).queryByTestId("settings-cloud-root-generic-custom"),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId("sidebar-cloud-generic")).not.toBeInTheDocument();

    // iCloud note + About copy.
    expect(within(panel).getByText(/Apple's iCloud for Windows/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "About & Updates" }));
    const aboutNote = await screen.findByTestId("about-cloud-note");
    expect(aboutNote).toHaveTextContent(/iCloud Drive/);
    expect(aboutNote).toHaveTextContent(/Apple account/);
  });
});
