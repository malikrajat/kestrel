// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { api } from "@/lib/ipc/client";
import {
  mockEmitNearbyEvent,
  mockGetActionInvocations,
  mockGetNearbySentRequests,
  mockGetOpenedUrls,
  mockGetQuickActionRequests,
  mockSetFirstRun,
  mockSetNearbyDevices,
  mockSetPlatformOverride,
  mockSetVscodeAvailable,
  resetMockState,
} from "@/lib/ipc/mock";
import type { IncomingOffer, TransferJob } from "@/lib/ipc/types";
import { resetActionsState } from "@/stores/actions";
import { resetArchivesState } from "@/stores/archives";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { resetLinksState } from "@/stores/links";
import { resetNearbyState, useNearbyStore } from "@/stores/nearby";
import { resetOperationsState } from "@/stores/operations";
import { resetPreviewState } from "@/stores/preview";
import { resetQuickActionsState, useQuickActionsStore } from "@/stores/quickActions";
import { resetRenameState } from "@/stores/rename";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { resetTagsState } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  mockSetPlatformOverride(null);
  mockSetFirstRun(false);
  resetMockState();
  resetBrowserRuntimeState();
  resetResourceState();
  resetClipboardState();
  resetDragRuntimeState();
  resetOperationsState();
  resetPreviewState();
  resetRenameState();
  resetTagsState();
  resetLinksState();
  resetArchivesState();
  resetNearbyState();
  resetActionsState();
  resetQuickActionsState();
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
    settingsSection: null,
    toolbarCustomizeOpen: false,
    helpOpen: false,
    viewOptionsOpen: false,
    activeRegion: "content",
    addressEditing: false,
    addressEditNonce: 0,
    tagEditorPaths: null,
    getInfoPaths: null,
    openWithPath: null,
  });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
}

async function renderApp() {
  render(<App />);
  await screen.findByTestId("home-hub");
}

async function openDocuments() {
  await renderApp();
  const sidebar = screen.getByTestId("sidebar");
  await userEvent.click(within(sidebar).getByRole("button", { name: "Documents" }));
  await screen.findByTestId("details-view");
  await screen.findByText("notes.txt");
}

function rowFor(name: string): HTMLElement {
  const el = screen
    .getAllByText(name)
    .map((node) => node.closest<HTMLElement>("[data-entry-id]"))
    .find((node): node is HTMLElement => Boolean(node));
  if (!el) throw new Error(`row not found: ${name}`);
  return el;
}

async function clickSubmenu(testId: string) {
  const trigger = await screen.findByTestId(testId);
  fireEvent.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
}

async function openSettingsSection(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByTestId("settings-dialog");
  await user.click(within(dialog).getByRole("button", { name }));
  return dialog;
}

async function closeSettings(user: ReturnType<typeof userEvent.setup>) {
  const dialog = screen.getByTestId("settings-dialog");
  const buttons = within(dialog).getAllByRole("button", { name: "Close" });
  await user.click(buttons[buttons.length - 1]!);
  await waitFor(() => expect(screen.queryByTestId("settings-dialog")).not.toBeInTheDocument());
}

async function contextAction(_user: ReturnType<typeof userEvent.setup>, name: string) {
  const row = rowFor(name);
  fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
  await screen.findByTestId("item-context-menu");
}

function offerFixture(overrides: Partial<IncomingOffer> = {}): IncomingOffer {
  return {
    pairingId: "offer-1",
    senderDeviceId: "sender-9",
    senderName: "Asha's Laptop",
    senderPlatform: "linux",
    senderCode: "654321",
    senderFingerprint: "fingerprint-sender-9",
    itemCount: 2,
    totalBytes: 4096,
    entries: [
      { relativePath: "Report/budget.xlsx", isDir: false, size: 3000 },
      { relativePath: "notes.txt", isDir: false, size: 1096 },
    ],
    defaultDestination: "C:\\Users\\Mock\\Downloads",
    createdMs: Date.now(),
    ...overrides,
  };
}

describe("Phase 12 Finder parity, Nearby Transfer, custom actions and preferences", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    resetAll();
  });

  it("discovers devices, pairs with a code, handles incoming offers and transfer jobs", async () => {
    const user = userEvent.setup();
    mockSetNearbyDevices([
      {
        deviceId: "peer-1",
        name: "Ravi PC",
        platform: "windows",
        address: "192.168.1.20",
        port: 47824,
        protocolVersion: 1,
      },
      {
        deviceId: "old-peer",
        name: "Old Laptop",
        platform: "linux",
        address: "192.168.1.30",
        port: 47824,
        protocolVersion: 99,
      },
    ]);
    await openDocuments();
    const row = rowFor("notes.txt");
    const discoverSpy = vi.spyOn(api, "discoverNearbyDevices");
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    fireEvent.click(screen.getByTestId("context-share"));
    await user.click(await screen.findByTestId("context-share-nearby"));
    const dialog = await screen.findByTestId("nearby-dialog");
    // Discoverable is off by default: no listening warning is shown.
    expect(within(dialog).queryByTestId("nearby-listening-status")).not.toBeInTheDocument();
    // Opening the panel must not broadcast on the local network by itself.
    expect(discoverSpy).not.toHaveBeenCalled();
    await user.click(within(dialog).getByTestId("nearby-discover"));
    await screen.findByTestId("nearby-device-peer-1");
    expect(discoverSpy).toHaveBeenCalledTimes(1);
    discoverSpy.mockRestore();
    // Turning Discoverable on shows the live listening warning with the actual
    // ports; turning it back off hides it again.
    const discoverableSwitch = within(dialog).getByRole("switch", {
      name: /Discoverable on local network/i,
    });
    await user.click(discoverableSwitch);
    const listening = await within(dialog).findByTestId("nearby-listening-status");
    expect(listening.textContent).toContain("UDP port 47823");
    expect(listening.textContent).toContain("TCP port 47824");
    await user.click(discoverableSwitch);
    await waitFor(() =>
      expect(within(dialog).queryByTestId("nearby-listening-status")).not.toBeInTheDocument(),
    );
    expect(within(dialog).getByTestId("nearby-device-old-peer").textContent).toContain(
      "Update Kestrel",
    );
    expect(within(dialog).getByTestId("nearby-send-old-peer")).toBeDisabled();
    expect(within(dialog).getByTestId("nearby-send-paths").textContent).toContain("notes.txt");

    // Wrong pairing code shows a clear inline error and fails the job.
    await user.click(within(dialog).getByTestId("nearby-send-peer-1"));
    const codeInput = await within(dialog).findByTestId("nearby-pairing-code-input");
    fireEvent.change(codeInput, { target: { value: "000000" } });
    await user.click(within(dialog).getByTestId("nearby-confirm-code"));
    expect(await within(dialog).findByTestId("nearby-pairing-error")).toHaveTextContent(
      /did not match/i,
    );
    await waitFor(() =>
      expect(useNearbyStore.getState().jobs.some((job) => job.status === "failed")).toBe(true),
    );
    expect(mockGetNearbySentRequests().length).toBe(1);
    expect(mockGetNearbySentRequests()[0]?.paths[0]).toContain("notes.txt");

    // Correct code completes the simulated transfer.
    await user.click(within(dialog).getByTestId("nearby-send-peer-1"));
    const codeInput2 = await within(dialog).findByTestId("nearby-pairing-code-input");
    fireEvent.change(codeInput2, { target: { value: "123 456" } });
    await user.click(within(dialog).getByTestId("nearby-confirm-code"));
    await waitFor(() =>
      expect(useNearbyStore.getState().jobs.some((job) => job.status === "completed")).toBe(true),
    );

    // Incoming offer: Accept + always allow adds to allowed devices, then Forget revokes it.
    const offer = offerFixture();
    act(() => {
      mockEmitNearbyEvent({ kind: "incomingOffer", offer });
    });
    const offerCard = await within(dialog).findByTestId("nearby-offer-offer-1");
    expect(offerCard.textContent).toContain("Asha's Laptop");
    expect(offerCard.textContent).toContain("654 321");
    const destinationInput = within(offerCard).getByTestId("nearby-offer-destination-offer-1");
    fireEvent.change(destinationInput, { target: { value: "D:\\Incoming" } });
    fireEvent.click(within(offerCard).getByTestId("nearby-offer-always-offer-1"));
    await user.click(within(offerCard).getByTestId("nearby-offer-accept-offer-1"));
    await waitFor(() =>
      expect(screen.queryByTestId("nearby-offer-offer-1")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.nearbyTransfer.allowedDevices).toContain(
        "fingerprint-sender-9",
      ),
    );
    expect(useSettingsStore.getState().settings?.nearbyTransfer.allowedDevices).not.toContain(
      "sender-9",
    );
    await user.click(await within(dialog).findByTestId("nearby-forget-fingerprint-sender-9"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.nearbyTransfer.allowedDevices).not.toContain(
        "fingerprint-sender-9",
      ),
    );

    // Decline a second offer.
    act(() => {
      mockEmitNearbyEvent({
        kind: "incomingOffer",
        offer: offerFixture({ pairingId: "offer-2", senderName: "Decline Me" }),
      });
    });
    const offer2 = await within(dialog).findByTestId("nearby-offer-offer-2");
    await user.click(within(offer2).getByTestId("nearby-offer-decline-offer-2"));
    await waitFor(() =>
      expect(useNearbyStore.getState().jobs.find((job) => job.id === "offer-2")?.status).toBe(
        "declined",
      ),
    );

    // Active job pause/resume toggle and cancel from the shared job list.
    const slowJob: TransferJob = {
      id: "job-slow",
      direction: "receive",
      peerDeviceId: "sender-9",
      peerName: "Slow Sender",
      status: "transferring",
      phase: "receiving",
      totalBytes: 10_000,
      transferredBytes: 2_000,
      totalItems: 2,
      completedItems: 0,
      currentItem: "big.bin",
      destination: "C:\\Users\\Mock\\Downloads",
      error: null,
      errorCode: null,
      paused: false,
      createdMs: Date.now(),
      updatedMs: Date.now(),
    };
    act(() => {
      mockEmitNearbyEvent({ kind: "jobUpdated", job: slowJob });
    });
    await within(dialog).findByTestId("nearby-job-job-slow");
    await user.click(within(dialog).getByTestId("nearby-job-pause-job-slow"));
    await waitFor(() =>
      expect(useNearbyStore.getState().jobs.find((job) => job.id === "job-slow")?.status).toBe(
        "paused",
      ),
    );
    await user.click(within(dialog).getByTestId("nearby-job-cancel-job-slow"));
    await waitFor(() =>
      expect(useNearbyStore.getState().jobs.find((job) => job.id === "job-slow")?.status).toBe(
        "cancelled",
      ),
    );

    // Close the panel and verify the Job Center includes Nearby Transfer jobs.
    const closeButtons = within(dialog).getAllByRole("button", { name: "Close" });
    await user.click(closeButtons[closeButtons.length - 1]!);
    await waitFor(() => expect(screen.queryByTestId("nearby-dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByTestId("menu-job-center"));
    const jobCenter = await screen.findByTestId("job-center");
    expect(within(jobCenter).getByTestId("job-center-nearby")).toBeInTheDocument();
    expect(within(jobCenter).getByTestId("nearby-job-job-slow")).toBeInTheDocument();
  });

  it("manages custom actions, confirms before running, warns on shell mode, imports/exports and hashes files", async () => {
    const user = userEvent.setup();
    mockSetVscodeAvailable(true);
    await openDocuments();
    const dialog = await openSettingsSection(user, "Actions");
    await user.click(await within(dialog).findByTestId("action-new"));
    fireEvent.change(within(dialog).getByTestId("action-name-input"), {
      target: { value: "Open with Tool" },
    });
    fireEvent.change(within(dialog).getByTestId("action-command-input"), {
      target: { value: "tool.exe" },
    });
    fireEvent.change(within(dialog).getByTestId("action-args-input"), {
      target: { value: "{path}\n--flag" },
    });
    fireEvent.click(within(dialog).getByTestId("action-shell-mode"));
    expect(await within(dialog).findByTestId("action-shell-warning")).toHaveTextContent(/shell/i);
    fireEvent.click(within(dialog).getByTestId("action-shell-mode"));
    await user.click(within(dialog).getByTestId("action-save"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.actions.customActions).toHaveLength(1),
    );
    const actionId = useSettingsStore.getState().settings!.actions.customActions[0]!.id;
    expect(within(dialog).getByTestId("action-builtin-builtin:open-vscode").textContent).toContain(
      "Open in VS Code",
    );

    // Export, delete and import round-trip.
    await user.click(within(dialog).getByTestId("action-export"));
    await waitFor(() => expect(localStorage.getItem("kestrel.mock.actionsExport")).toBeTruthy());
    await user.click(within(dialog).getByTestId(`action-delete-${actionId}`));
    await user.click(await within(dialog).findByTestId(`action-delete-confirm-${actionId}`));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.actions.customActions).toHaveLength(0),
    );
    await user.click(within(dialog).getByTestId("action-import"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.actions.customActions).toHaveLength(1),
    );
    await closeSettings(user);

    // Running a custom action asks for confirmation by default.
    await contextAction(user, "notes.txt");
    await clickSubmenu("context-actions-submenu");
    await user.click(await screen.findByTestId(`context-action-${actionId}`));
    const confirm = await screen.findByTestId("action-confirm-dialog");
    expect(confirm).toBeVisible();
    await user.click(within(confirm).getByTestId("action-confirm-cancel"));
    expect(mockGetActionInvocations()).toHaveLength(0);
    await contextAction(user, "notes.txt");
    await clickSubmenu("context-actions-submenu");
    await user.click(await screen.findByTestId(`context-action-${actionId}`));
    const confirm2 = await screen.findByTestId("action-confirm-dialog");
    await user.click(within(confirm2).getByTestId("action-confirm-run"));
    await waitFor(() => expect(mockGetActionInvocations()).toHaveLength(1));
    expect(mockGetActionInvocations()[0]?.actionId).toBe(actionId);
    expect(mockGetActionInvocations()[0]?.paths[0]).toContain("notes.txt");

    // Built-in Calculate SHA-256 shows checksum results.
    await contextAction(user, "notes.txt");
    await clickSubmenu("context-actions-submenu");
    await user.click(await screen.findByTestId("context-action-builtin:sha256"));
    const hashDialog = await screen.findByTestId("hash-result-dialog");
    const row = within(hashDialog).getByTestId("hash-result-row-0");
    expect(within(row).getByText("notes.txt")).toBeInTheDocument();
    expect(row.querySelector("code")?.textContent).toMatch(/^[0-9a-f]{64}$/);
    await user.click(within(hashDialog).getByTestId("hash-result-close"));
    await waitFor(() => expect(screen.queryByTestId("hash-result-dialog")).not.toBeInTheDocument());
  });

  it("creates a PDF from images and converts images with copy/replace and undo", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const photo = rowFor("photo2.png");
    fireEvent.contextMenu(photo, { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-quick-actions");
    await user.click(await screen.findByTestId("context-create-pdf"));
    const pdfDialog = await screen.findByTestId("quick-actions-dialog");
    const outputDir = within(pdfDialog).getByTestId("quick-actions-output-dir");
    expect((outputDir as HTMLInputElement).value).toContain("Documents");
    fireEvent.change(within(pdfDialog).getByTestId("quick-actions-name"), {
      target: { value: "Photos" },
    });
    await user.click(within(pdfDialog).getByTestId("quick-actions-submit"));
    await waitFor(() =>
      expect(screen.queryByTestId("quick-actions-dialog")).not.toBeInTheDocument(),
    );
    const pdfRequest = mockGetQuickActionRequests().find((entry) => entry.kind === "createPdf");
    expect(pdfRequest?.request.name).toBe("Photos");
    expect(pdfRequest?.request.outputDir).toContain("Documents");
    expect(pdfRequest?.request.imagePaths).toHaveLength(1);

    // Convert image (Save a Copy).
    fireEvent.contextMenu(rowFor("photo2.png"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-quick-actions");
    await user.click(await screen.findByTestId("context-convert-image"));
    let convertDialog = await screen.findByTestId("quick-actions-dialog");
    await user.click(within(convertDialog).getByTestId("quick-actions-submit"));
    await waitFor(() =>
      expect(screen.queryByTestId("quick-actions-dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => {
      const convert = mockGetQuickActionRequests().filter((entry) => entry.kind === "convertImage");
      expect(convert).toHaveLength(1);
      expect(convert[0]?.request.mode).toBe("copy");
      expect(convert[0]?.request.format).toBe("jpeg");
    });
    expect(useQuickActionsStore.getState().quickUndoStack).toHaveLength(0);

    // Convert image (Replace) then Ctrl+Z restores via the quick action undo stack.
    fireEvent.contextMenu(rowFor("photo2.png"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-quick-actions");
    await user.click(await screen.findByTestId("context-convert-image"));
    convertDialog = await screen.findByTestId("quick-actions-dialog");
    const modeSelect = within(within(convertDialog).getByTestId("quick-actions-mode")).getByRole(
      "combobox",
    );
    await user.click(modeSelect);
    await user.click(await screen.findByRole("option", { name: /Replace original/i }));
    expect(within(convertDialog).getByText(/Original will be replaced/i)).toBeInTheDocument();
    await user.click(within(convertDialog).getByTestId("quick-actions-submit"));
    await waitFor(() => expect(useQuickActionsStore.getState().quickUndoStack).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId("quick-actions-dialog")).not.toBeInTheDocument(),
    );
    expect(
      mockGetQuickActionRequests()
        .filter((entry) => entry.kind === "convertImage")
        .some((entry) => entry.request.mode === "replace"),
    ).toBe(true);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => expect(useQuickActionsStore.getState().quickUndoStack).toHaveLength(0));
  });

  it("customizes toolbar/sidebar, shows help with F1 and exports/imports settings", async () => {
    const user = userEvent.setup();
    await renderApp();
    expect(screen.getByTestId("new-menu-button")).toBeInTheDocument();

    const dialog = await openSettingsSection(user, "Toolbar");
    await within(dialog).findByTestId("toolbar-customizer");
    fireEvent.click(within(dialog).getByTestId("toolbar-toggle-new"));
    await waitFor(() => expect(screen.queryByTestId("new-menu-button")).not.toBeInTheDocument());
    fireEvent.click(within(dialog).getByTestId("toolbar-toggle-new"));
    await waitFor(() => expect(screen.getByTestId("new-menu-button")).toBeInTheDocument());
    fireEvent.click(within(dialog).getByTestId("toolbar-up-settings"));
    await waitFor(() => {
      const items = useSettingsStore.getState().settings!.shell.toolbarItems;
      expect(items.indexOf("settings")).toBeLessThan(items.indexOf("details"));
    });
    const labelsSelect = within(within(dialog).getByTestId("toolbar-labels-select")).getByRole(
      "combobox",
    );
    await user.click(labelsSelect);
    await user.click(await screen.findByRole("option", { name: "Never show" }));
    await waitFor(() =>
      expect(screen.getByTestId("new-menu-button").textContent ?? "").not.toContain("New"),
    );
    fireEvent.click(within(dialog).getByTestId("toolbar-reset"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.appearance.toolbarLabels).toBe("auto"),
    );

    await user.click(within(dialog).getByRole("button", { name: "Sidebar" }));
    await within(dialog).findByTestId("settings-sidebar-panel");
    fireEvent.click(within(dialog).getByTestId("sidebar-up-trash"));
    await waitFor(() => {
      const order = useSettingsStore.getState().settings!.sidebar.sectionOrder;
      expect(order.indexOf("trash")).toBeLessThan(order.indexOf("smartFolders"));
    });
    const gallerySwitch = within(dialog).getByRole("switch", { name: "Show Gallery" });
    fireEvent.click(gallerySwitch);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.sidebar.showGallery).toBe(false),
    );
    expect(screen.queryByTestId("sidebar-gallery")).not.toBeInTheDocument();
    fireEvent.click(gallerySwitch);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.sidebar.showGallery).toBe(true),
    );

    // Settings export then import restores the exported value.
    await user.click(within(dialog).getByRole("button", { name: "Advanced" }));
    await user.click(await within(dialog).findByTestId("settings-export"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("settings-transfer-notice").textContent).toContain(
        "settings-export",
      ),
    );
    await user.click(within(dialog).getByRole("button", { name: "Appearance" }));
    await user.click(within(dialog).getByRole("radio", { name: "Light" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.appearance.theme).toBe("light"),
    );
    await user.click(within(dialog).getByRole("button", { name: "Advanced" }));
    await user.click(within(dialog).getByTestId("settings-import"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.appearance.theme).toBe("system"),
    );
    await closeSettings(user);

    // F1 opens the keyboard cheat sheet/help dialog.
    fireEvent.keyDown(window, { key: "F1" });
    const help = await screen.findByTestId("help-dialog");
    expect(within(help).getByTestId("help-shortcuts")).toBeInTheDocument();
    const selectionGroup = within(help).getByTestId("help-shortcuts-group-selection");
    expect(selectionGroup).toHaveTextContent("Toggle focused item");
    expect(selectionGroup).toHaveTextContent("Ctrl+Space");
    expect(selectionGroup).toHaveTextContent("Shift+Arrow");
    expect(within(help).getByTestId("help-shortcuts")).toHaveTextContent("Win+E");
    await user.type(within(help).getByTestId("help-shortcuts-search"), "Quick Look");
    expect(within(help).queryByTestId("help-shortcuts-group-selection")).not.toBeInTheDocument();
    expect(within(help).getByTestId("help-shortcuts-group-navigation")).toBeInTheDocument();
    await user.clear(within(help).getByTestId("help-shortcuts-search"));
    await user.click(within(help).getByTestId("help-tab-guide"));
    expect(within(help).getByTestId("help-guide").textContent).toContain("Nearby Transfer");
    await user.click(within(help).getByTestId("help-tab-parity"));
    expect(within(help).getByTestId("help-parity").textContent).toContain("macOS");
    await user.click(within(help).getByTestId("help-sponsor"));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain("https://github.com/sponsors/malikrajat"),
    );
    await user.click(within(help).getByTestId("help-tab-guide"));
    fireEvent.click(within(help).getByTestId("help-copy-diagnostics"));
    await waitFor(() => expect(within(help).getByText(/diagnostics.*\.zip/i)).toBeInTheDocument());
    fireEvent.keyDown(window, { key: "F1" });
    await waitFor(() => expect(screen.queryByTestId("help-dialog")).not.toBeInTheDocument());
  });

  it("shows onboarding on first run and completes setup choices", async () => {
    const user = userEvent.setup();
    mockSetFirstRun(true);
    render(<App />);
    const dialog = await screen.findByTestId("onboarding-dialog");
    await user.click(within(dialog).getByRole("radio", { name: "macOS-style" }));
    await user.click(within(dialog).getByRole("radio", { name: "Dark" }));
    fireEvent.click(within(dialog).getByTestId("onboarding-index-home"));
    fireEvent.click(within(dialog).getByTestId("onboarding-nearby"));
    await user.click(within(dialog).getByTestId("onboarding-finish"));
    await waitFor(() => expect(screen.queryByTestId("onboarding-dialog")).not.toBeInTheDocument());
    const settings = useSettingsStore.getState().settings!;
    expect(settings.general.onboardingCompleted).toBe(true);
    expect(settings.general.keyboardPreset).toBe("macos-style");
    expect(settings.appearance.theme).toBe("dark");
    expect(settings.nearbyTransfer.discoverable).toBe(true);
    const indexStatus = await api.getIndexStatus();
    expect(indexStatus.locations.length).toBeGreaterThan(0);
  });

  it("exposes Home pin/open/pin-to-start actions and Gallery/Recents behaviours", async () => {
    const user = userEvent.setup();
    mockSetPlatformOverride("windows");
    await renderApp();
    const desktopTile = screen.getByTestId("home-folder-desktop");
    fireEvent.contextMenu(desktopTile, { clientX: 20, clientY: 20 });
    await screen.findByTestId("home-context-menu");
    await user.click(await screen.findByTestId("home-folder-pin-start-desktop"));
    await waitFor(() => {
      const raw = localStorage.getItem("kestrel.mock.shellInvokes");
      expect(raw ?? "").toContain("pinToStart");
    });
    fireEvent.contextMenu(desktopTile, { clientX: 20, clientY: 20 });
    await screen.findByTestId("home-context-menu");
    await user.click(await screen.findByTestId("home-folder-pin-favorite-desktop"));
    const favorite = await screen.findByTestId("home-favorite-Desktop");
    fireEvent.contextMenu(favorite, { clientX: 20, clientY: 20 });
    await screen.findByTestId("home-context-menu");
    await user.click(await screen.findByTestId("home-favorite-open-tab"));
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(2));
    expect(
      useBrowserStore.getState().tabs.some((tab) => tab.location.path.includes("Desktop")),
    ).toBe(true);
  });
});
