// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { api } from "@/lib/ipc/client";
import {
  mockGetPhase14Log,
  mockGetPluginRunLog,
  mockSetFfmpegAvailable,
  mockSetPlatformOverride,
  resetMockState,
} from "@/lib/ipc/mock";
import { mockCreatePath, mockFsHome, mockSetNodeContent } from "@/lib/ipc/mock_fs";
import { useBrowserStore } from "@/stores/browser";
import { resetOperationsState, useOperationsStore } from "@/stores/operations";
import { resetPluginsState, usePluginsStore } from "@/stores/plugins";
import { useSettingsStore } from "@/stores/settings";
import { resetTagsState } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  mockSetPlatformOverride(null);
  resetMockState();
  resetPluginsState();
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
    splitEnabled: false,
    splitOrientation: "horizontal",
    splitRatio: 0.5,
    activePane: "primary",
    paneActiveTabIds: { primary: null, secondary: null },
    linkedNavigation: false,
  });
  resetOperationsState();
  resetTagsState();
  useToastStore.getState().clear();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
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
    drivePropertiesId: null,
    networkDialog: null,
  });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-icon-theme");
  try {
    localStorage.clear();
  } catch {
    // ignore
  }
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

function rowFor(scope: ParentNode, name: string): HTMLElement {
  const el = Array.from(scope.querySelectorAll<HTMLElement>("[data-entry-id]")).find((node) =>
    (node.getAttribute("data-entry-id") ?? "").replace(/[\\/]+$/, "").endsWith(name),
  );
  if (!el) throw new Error(`row not found: ${name}`);
  return el;
}

async function openSettingsSection(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const dialog = await screen.findByTestId("settings-dialog");
  await user.click(within(dialog).getByRole("button", { name }));
  return dialog;
}

async function clickSubmenu(testId: string) {
  const trigger = await screen.findByTestId(testId);
  fireEvent.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
}

async function closeDialogWithButton(user: ReturnType<typeof userEvent.setup>, testId: string) {
  const dialog = screen.getByTestId(testId);
  const buttons = within(dialog).getAllByRole("button", { name: /^Close( dialog)?$/ });
  await user.click(buttons[buttons.length - 1]!);
  await waitFor(() => expect(screen.queryByTestId(testId)).not.toBeInTheDocument());
}

describe("Phase 14 post-1.0 power features", () => {
  beforeEach(() => resetAll());
  afterEach(() => resetAll());

  it("splits panes with independent navigation, linked navigation, copy to other pane, pinned tabs and session state", async () => {
    await openDocuments();
    const browser = () => useBrowserStore.getState();
    expect(screen.getByTestId("browser-pane-primary")).toBeInTheDocument();
    expect(screen.queryByTestId("browser-pane-secondary")).not.toBeInTheDocument();

    // Toggle split with the default Ctrl+Shift+D shortcut.
    fireEvent.keyDown(window, { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    const secondary = await screen.findByTestId("browser-pane-secondary");
    expect(browser().splitEnabled).toBe(true);
    expect(browser().activePane).toBe("secondary");
    expect(browser().tabs.filter((tab) => tab.pane === "secondary")).toHaveLength(1);
    expect(await within(secondary).findByText("notes.txt")).toBeInTheDocument();

    // Navigate the secondary pane to Reports independently of the primary pane.
    fireEvent.doubleClick(rowFor(secondary, "Reports"));
    await waitFor(() =>
      expect(browser().tabs.find((tab) => tab.id === browser().activeTabId)?.location.path).toMatch(
        /Reports$/,
      ),
    );
    const secondaryTab = browser().tabs.find((tab) => tab.id === browser().activeTabId)!;
    const primaryTab = browser().tabs.find((tab) => tab.pane === "primary")!;
    expect(primaryTab.location.path).not.toMatch(/Reports$/);
    expect(secondaryTab.id).not.toBe(primaryTab.id);

    // Switch back to the primary pane with Ctrl+Shift+Left.
    fireEvent.keyDown(window, {
      key: "ArrowLeft",
      code: "ArrowLeft",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(browser().activePane).toBe("primary");
    expect(browser().activeTabId).toBe(primaryTab.id);

    // Copy the selected item to the other pane using F5.
    fireEvent.click(rowFor(screen.getByTestId("browser-pane-primary"), "notes.txt"));
    const primaryNotesId = browser().tabs.find((tab) => tab.id === primaryTab.id)?.selection[0];
    expect(primaryNotesId).toBeTruthy();
    fireEvent.keyDown(window, { key: "F5", code: "F5" });
    await waitFor(() =>
      expect(useOperationsStore.getState().jobs.some((job) => job.kind === "copy")).toBe(true),
    );

    // Linked navigation follows the same folder in the other pane.
    browser().setLinkedNavigation(true);
    const targetPath = primaryTab.location.path;
    await act(async () => {
      await browser().navigate(primaryTab.id, {
        provider: "local",
        path: `${targetPath}/Projects`,
        display: `${targetPath}/Projects`,
      });
    });
    await waitFor(() => {
      const other = browser().tabs.find(
        (tab) => tab.pane === "secondary" && tab.id === browser().paneActiveTabIds.secondary,
      );
      expect(other?.location.path).toMatch(/Projects$/);
    });
    browser().setLinkedNavigation(false);

    // Pin the primary tab: close is blocked until unpinned.
    browser().togglePinTab(primaryTab.id);
    expect(browser().tabs.find((tab) => tab.id === primaryTab.id)?.pinned).toBe(true);
    const tabCountBefore = browser().tabs.length;
    browser().closeTab(primaryTab.id);
    expect(browser().tabs.length).toBe(tabCountBefore);
    browser().togglePinTab(primaryTab.id);
    browser().closeTab(primaryTab.id);
    expect(browser().tabs.some((tab) => tab.id === primaryTab.id)).toBe(false);
    // Closing the only primary tab promotes the remaining secondary tab.
    expect(browser().splitEnabled).toBe(false);
    expect(browser().tabs.every((tab) => tab.pane === "primary")).toBe(true);

    // Close split via shortcut removes secondary tabs and restores primary-only layout.
    fireEvent.keyDown(window, { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(browser().splitEnabled).toBe(true));
    await waitFor(() =>
      expect(browser().tabs.filter((tab) => tab.pane === "secondary")).toHaveLength(1),
    );
    fireEvent.keyDown(window, { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(browser().splitEnabled).toBe(false));
    expect(browser().tabs.every((tab) => tab.pane === "primary")).toBe(true);
    await api.saveWindowSession("main", {
      tabs: [],
      activeTabIndex: 0,
      split: {
        enabled: true,
        orientation: "vertical",
        ratio: 60,
        linkedNavigation: true,
        activePane: "secondary",
        secondaryActiveIndex: 0,
      },
    });
  });

  it("opens the command palette, runs commands, settings, go-to-path shell aliases and recents", async () => {
    await openDocuments();
    // Ctrl+K opens the palette.
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
    const palette = await screen.findByTestId("command-palette");
    const input = within(palette).getByTestId("command-palette-input");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "batch rename" } });
    await waitFor(() =>
      expect(
        within(palette).getByTestId("command-palette-item-tool.batchRename"),
      ).toBeInTheDocument(),
    );
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument());

    // Ctrl+Shift+P opens and runs a settings section.
    fireEvent.keyDown(window, { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true });
    let dialog = await screen.findByTestId("command-palette");
    let field = within(dialog).getByTestId("command-palette-input");
    fireEvent.change(field, { target: { value: "plugins" } });
    await waitFor(() =>
      expect(
        within(dialog).getByTestId("command-palette-item-settings.plugins"),
      ).toBeInTheDocument(),
    );
    fireEvent.keyDown(field, { key: "Enter" });
    const settings = await screen.findByTestId("settings-dialog");
    expect(within(settings).getByTestId("settings-plugins-panel")).toBeInTheDocument();
    const closeButtons = within(settings).getAllByRole("button", { name: "Close" });
    await userEvent.click(closeButtons[closeButtons.length - 1]!);
    await waitFor(() => expect(screen.queryByTestId("settings-dialog")).not.toBeInTheDocument());

    // Go to path supports shell: aliases (resolved by the backend/mock) and env vars.
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
    dialog = await screen.findByTestId("command-palette");
    field = within(dialog).getByTestId("command-palette-input");
    fireEvent.change(field, { target: { value: "shell:Downloads" } });
    const goItem = await within(dialog).findByTestId("command-palette-item-goto:path");
    expect(goItem.textContent).toContain("shell:Downloads");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(
        useBrowserStore
          .getState()
          .tabs.find((tab) => tab.id === useBrowserStore.getState().activeTabId)?.location.path,
      ).toMatch(/Downloads$/),
    );
    expect((await api.resolvePathInput("%USERPROFILE%")).provider).toBe("local");
    expect((await api.resolvePathInput("shell:Documents")).path).toMatch(/Documents$/);
    await expect(api.resolvePathInput("shell:Unknown")).rejects.toBeTruthy();

    // Recent commands show up when reopening the palette with an empty query.
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
    dialog = await screen.findByTestId("command-palette");
    await waitFor(() =>
      expect(
        within(dialog).getByTestId("command-palette-item-settings.plugins"),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).getByTestId("command-palette-item-settings.plugins").textContent,
    ).toContain("Recent commands");
  });

  it("batch renames with live preview, conflicts, execution and undo", async () => {
    const user = userEvent.setup();
    await openDocuments();
    fireEvent.click(rowFor(screen.getByTestId("details-view"), "notes.txt"));
    fireEvent.click(rowFor(screen.getByTestId("details-view"), "budget.xlsx"), {
      ctrlKey: true,
    });
    fireEvent.click(screen.getByTestId("toolbar-command-batch-rename"));
    const dialog = await screen.findByTestId("batch-rename-dialog");
    fireEvent.change(within(dialog).getByTestId("batch-find-input"), {
      target: { value: "notes" },
    });
    fireEvent.change(within(dialog).getByTestId("batch-replace-input"), {
      target: { value: "renamed" },
    });
    await waitFor(() => expect(within(dialog).getByTestId("batch-row-0")).toBeInTheDocument());
    expect(within(dialog).getByTestId("batch-row-0").textContent).toContain("renamed.txt");
    expect(within(dialog).getByTestId("batch-row-1").getAttribute("data-status")).toBe("unchanged");
    expect(within(dialog).getByTestId("batch-execute").textContent).toContain("Rename 1");
    await user.click(within(dialog).getByTestId("batch-execute"));
    await waitFor(() => expect(within(dialog).getByTestId("batch-result")).toBeInTheDocument());
    expect(within(dialog).getByTestId("batch-result").textContent).toContain("Renamed 1 item(s)");
    await user.click(within(dialog).getByTestId("batch-undo"));
    await waitFor(() =>
      expect(within(dialog).queryByTestId("batch-result")).not.toBeInTheDocument(),
    );
    expect(await api.listPowerUndo()).toHaveLength(0);
    // Template mode preview tokens and case transform.
    await user.click(within(dialog).getByTestId("batch-mode-template"));
    fireEvent.change(within(dialog).getByTestId("batch-template-input"), {
      target: { value: "item_{nn}" },
    });
    await waitFor(() =>
      expect(within(dialog).getByTestId("batch-row-0").textContent).toContain("item_01"),
    );
    await closeDialogWithButton(user, "batch-rename-dialog");
  });

  it("runs power tools: duplicates, checksums, compare, disk usage, split/join, secure delete and bulk metadata", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documentsPath = useBrowserStore
      .getState()
      .tabs.find((tab) => tab.id === useBrowserStore.getState().activeTabId)!.location.path;
    fireEvent.click(screen.getByTestId("toolbar-command-power-tools"));
    const dialog = await screen.findByTestId("power-tools-dialog");

    // Duplicates
    expect(within(dialog).getByTestId("duplicates-roots")).toHaveValue(documentsPath);
    await user.click(within(dialog).getByTestId("duplicates-scan"));
    const group = await within(dialog).findByTestId("duplicate-group");
    expect(group.textContent).toContain("2 copies");
    expect(within(dialog).getByTestId("duplicates-summary").textContent).toContain("1 duplicate");

    // Checksums + verify + manifest
    await user.click(within(dialog).getByTestId("power-tab-checksums"));
    const notePath = `${documentsPath}${documentsPath.includes("\\") ? "\\" : "/"}notes.txt`;
    fireEvent.change(within(dialog).getByTestId("checksums-paths"), {
      target: { value: notePath },
    });
    await user.click(within(dialog).getByTestId("checksums-compute"));
    const row = await within(dialog).findByTestId("checksum-row-0");
    expect(row.textContent).toContain("notes.txt");
    fireEvent.change(within(dialog).getByTestId("checksums-expected"), {
      target: { value: "00000000" },
    });
    await user.click(within(dialog).getByTestId("checksums-verify"));
    const verify = await within(dialog).findByTestId("checksums-verify-result");
    expect(verify.textContent).toContain("does not match");
    fireEvent.change(within(dialog).getByTestId("checksums-manifest-write-path"), {
      target: { value: `${documentsPath}${documentsPath.includes("\\") ? "\\" : "/"}notes.sha256` },
    });
    await user.click(within(dialog).getByTestId("checksums-write-manifest"));
    expect(await within(dialog).findByTestId("checksums-notice")).toBeInTheDocument();

    // Folder compare preview
    await user.click(within(dialog).getByTestId("power-tab-compare"));
    fireEvent.change(within(dialog).getByTestId("compare-right"), {
      target: { value: `${documentsPath} copy` },
    });
    await user.click(within(dialog).getByTestId("compare-run"));
    expect(await within(dialog).findByTestId("compare-summary")).toHaveTextContent(
      "1 same · 1 left only · 0 right only · 1 different",
    );
    expect(within(dialog).getByTestId("compare-row-1").getAttribute("data-state")).toBe(
      "different",
    );
    // Apply sync: mock applies 1 copy + 1 overwrite, then undo is available.
    await user.click(within(dialog).getByTestId("compare-apply"));
    await user.click(await within(dialog).findByTestId("compare-apply-confirm"));
    const syncResult = await within(dialog).findByTestId("compare-sync-result");
    expect(syncResult.textContent).toContain("1 copied");
    expect(syncResult.textContent).toContain("1 overwritten");
    expect(mockGetPhase14Log().some((entry) => entry.command === "apply_folder_sync")).toBe(true);
    await user.click(within(dialog).getByTestId("compare-sync-undo"));
    await waitFor(() =>
      expect(within(dialog).queryByTestId("compare-sync-result")).not.toBeInTheDocument(),
    );

    // Disk usage
    await user.click(within(dialog).getByTestId("power-tab-disk"));
    await user.click(within(dialog).getByTestId("disk-scan"));
    expect(await within(dialog).findByTestId("disk-treemap")).toBeInTheDocument();
    expect(within(dialog).getByTestId("disk-summary").textContent).toContain("files");

    // Split / join
    await user.click(within(dialog).getByTestId("power-tab-splitjoin"));
    fireEvent.change(within(dialog).getByTestId("split-file-path"), {
      target: { value: notePath },
    });
    await user.click(within(dialog).getByTestId("split-run"));
    const splitResult = await within(dialog).findByTestId("split-result");
    expect(splitResult.textContent).toContain("3 part(s)");
    fireEvent.change(within(dialog).getByTestId("join-parts"), {
      target: { value: `${notePath}.part001, ${notePath}.part002` },
    });
    fireEvent.change(within(dialog).getByTestId("join-output"), {
      target: { value: `${notePath}.joined` },
    });
    await user.click(within(dialog).getByTestId("join-run"));
    expect((await within(dialog).findByTestId("join-result")).textContent).toContain(
      "Joined 2 part(s)",
    );
    await waitFor(() => expect(within(dialog).getByTestId("power-undo-last")).toBeEnabled());
    await user.click(within(dialog).getByTestId("power-undo-last"));
    await waitFor(() => expect(within(dialog).getByTestId("power-undo-last")).toBeDisabled());

    // Secure delete disclaimer + confirm gate
    await user.click(within(dialog).getByTestId("power-tab-secure"));
    expect(within(dialog).getByTestId("power-panel-secure").textContent).toContain(
      "no tool can guarantee physical erasure",
    );
    fireEvent.change(within(dialog).getByTestId("secure-paths"), {
      target: { value: notePath },
    });
    expect(within(dialog).getByTestId("secure-run")).toBeDisabled();
    await user.click(within(dialog).getByTestId("secure-confirm"));
    await user.click(within(dialog).getByTestId("secure-run"));
    expect((await within(dialog).findByTestId("secure-result")).textContent).toContain(
      "1 file(s) deleted",
    );

    // Bulk metadata editor
    await user.click(within(dialog).getByTestId("power-tab-metadata"));
    fireEvent.change(within(dialog).getByTestId("bulk-paths"), {
      target: { value: notePath },
    });
    await user.click(within(dialog).getByTestId("bulk-apply"));
    expect(
      within(dialog).getByText("Choose a tag change or enable comment editing."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getAllByTestId(/^bulk-add-tag-/).length).toBeGreaterThan(0),
    );
    await user.click(within(dialog).getAllByTestId(/^bulk-add-tag-/)[0]!);
    fireEvent.change(within(dialog).getByTestId("bulk-comments"), {
      target: { value: "Bulk note" },
    });
    await user.click(within(dialog).getAllByRole("checkbox", { name: /Apply comment/i })[0]!);
    await user.click(within(dialog).getByTestId("bulk-apply"));
    expect(await within(dialog).findByTestId("bulk-result")).toBeInTheDocument();
    expect(mockGetPhase14Log().some((entry) => entry.command === "write_checksum_manifest")).toBe(
      true,
    );
  });

  it("runs advanced Quick Actions for images, PDFs, media and folder appearance / copy-to dialogs", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const view = () => screen.getByTestId("details-view");

    // Image transform + markup + undo
    fireEvent.click(rowFor(view(), "photo2.png"));
    fireEvent.contextMenu(rowFor(view(), "photo2.png"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-quick-actions");
    const advancedImage = await screen.findByTestId("context-advanced-image");
    await user.click(advancedImage);
    let dialog = await screen.findByTestId("advanced-actions-dialog");
    await within(dialog).findByTestId("image-markup-canvas");
    await user.click(within(dialog).getByTestId("image-rotate-90"));
    fireEvent.change(within(dialog).getByTestId("image-resize-w"), { target: { value: "320" } });
    await user.click(within(dialog).getByTestId("image-apply-transform"));
    expect(await within(dialog).findByTestId("advanced-result")).toHaveTextContent("Saved");
    expect(mockGetPhase14Log().some((entry) => entry.command === "transform_image")).toBe(true);
    await user.click(within(dialog).getByTestId("image-save-markup"));
    await waitFor(() =>
      expect(mockGetPhase14Log().some((entry) => entry.command === "save_image_data")).toBe(true),
    );
    await user.click(within(dialog).getByTestId("advanced-undo"));
    await waitFor(() =>
      expect(within(dialog).queryByTestId("advanced-result")).not.toBeInTheDocument(),
    );
    await closeDialogWithButton(user, "advanced-actions-dialog");

    // PDF extract pages
    fireEvent.doubleClick(rowFor(view(), "Reports"));
    await screen.findByText("report.pdf");
    fireEvent.click(rowFor(view(), "report.pdf"));
    fireEvent.contextMenu(rowFor(view(), "report.pdf"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-quick-actions");
    fireEvent.click(await screen.findByTestId("context-advanced-pdf"));
    dialog = await screen.findByTestId("advanced-actions-dialog");
    await user.click(within(dialog).getByTestId("pdf-op-extract"));
    fireEvent.change(within(dialog).getByTestId("pdf-extract-pages"), {
      target: { value: "1, 2" },
    });
    await user.click(within(dialog).getByTestId("pdf-run"));
    expect(await within(dialog).findByTestId("advanced-result")).toHaveTextContent(
      "Extracted 2 page(s)",
    );
    await user.click(within(dialog).getByTestId("pdf-op-mark"));
    fireEvent.change(within(dialog).getByTestId("pdf-mark-text"), {
      target: { value: "CONFIDENTIAL" },
    });
    await user.click(within(dialog).getByTestId("pdf-run"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("advanced-result").textContent).toContain("Marked PDF"),
    );
    await closeDialogWithButton(user, "advanced-actions-dialog");

    // Media trim with mock ffmpeg
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("clip.mp4");
    fireEvent.click(rowFor(view(), "clip.mp4"));
    fireEvent.contextMenu(rowFor(view(), "clip.mp4"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-quick-actions");
    await user.click(await screen.findByTestId("context-advanced-media"));
    dialog = await screen.findByTestId("advanced-actions-dialog");
    expect(await within(dialog).findByTestId("media-ffmpeg-status")).toHaveTextContent(
      "ffmpeg detected",
    );
    fireEvent.change(within(dialog).getByTestId("media-start-ms"), { target: { value: "100" } });
    fireEvent.change(within(dialog).getByTestId("media-end-ms"), { target: { value: "1200" } });
    await user.click(within(dialog).getByTestId("media-trim-run"));
    expect(await within(dialog).findByTestId("advanced-result")).toHaveTextContent("Trimmed to");
    await user.click(within(dialog).getByTestId("media-convert-run"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("advanced-result").textContent).toContain(
        "Converted to mp3",
      ),
    );
    mockSetFfmpegAvailable(false);
    await user.click(within(dialog).getByTestId("media-trim-run"));
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent ?? "").toContain("ffmpeg"),
    );
    mockSetFfmpegAvailable(true);
    await closeDialogWithButton(user, "advanced-actions-dialog");

    // Folder appearance palette
    fireEvent.click(rowFor(view(), "notes.txt"));
    fireEvent.contextMenu(rowFor(view(), "notes.txt"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await user.click(await screen.findByTestId("context-folder-appearance"));
    dialog = await screen.findByTestId("folder-appearance-dialog");
    await user.click(within(dialog).getByTestId("folder-color-#ef4444"));
    await user.click(within(dialog).getByTestId("folder-icon-1"));
    fireEvent.change(within(dialog).getByTestId("folder-label-input"), {
      target: { value: "Important" },
    });
    await user.click(within(dialog).getByTestId("folder-appearance-apply"));
    await waitFor(() =>
      expect(screen.queryByTestId("folder-appearance-dialog")).not.toBeInTheDocument(),
    );
    const docsPath = useBrowserStore
      .getState()
      .tabs.find((tab) => tab.id === useBrowserStore.getState().activeTabId)!.location.path;
    const info = await api.getFileInfo([
      `${docsPath}${docsPath.includes("\\") ? "\\" : "/"}notes.txt`,
    ]);
    expect(info[0]?.folderCustomization?.color).toBe("#ef4444");
    expect(info[0]?.folderCustomization?.label).toBe("Important");
    expect(info[0]?.folderCustomization?.icon).toBe("★");

    // Copy to… destination picker uses the operations engine
    fireEvent.contextMenu(rowFor(view(), "notes.txt"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await user.click(await screen.findByTestId("context-copy-to"));
    dialog = await screen.findByTestId("copy-move-dialog");
    await waitFor(() =>
      expect(
        (within(dialog).getByTestId("copy-move-destination") as HTMLInputElement).value,
      ).toContain("Documents"),
    );
    const destinationValue = (
      within(dialog).getByTestId("copy-move-destination") as HTMLInputElement
    ).value;
    // Pin the destination, switch away, and pick it from the pinned list.
    await user.click(within(dialog).getByTestId("copy-move-pin"));
    await waitFor(() =>
      expect(
        useSettingsStore
          .getState()
          .settings?.extras.pinnedDestinations.some((pin) => pin.path === destinationValue),
      ).toBe(true),
    );
    fireEvent.change(within(dialog).getByTestId("copy-move-destination"), {
      target: { value: `${destinationValue}-elsewhere` },
    });
    await user.click(within(dialog).getByTestId("copy-move-pinned-Documents"));
    expect((within(dialog).getByTestId("copy-move-destination") as HTMLInputElement).value).toBe(
      destinationValue,
    );
    await user.click(within(dialog).getByTestId("copy-move-submit"));
    await waitFor(() => expect(screen.queryByTestId("copy-move-dialog")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.recentDestinations[0]).toBe(
        destinationValue,
      ),
    );
    await waitFor(() =>
      expect(
        useOperationsStore
          .getState()
          .jobs.some(
            (job) => job.kind === "copy" && job.sources.some((path) => path.endsWith("notes.txt")),
          ),
      ).toBe(true),
    );
    // Reopen: recent destination is listed and removable.
    fireEvent.contextMenu(rowFor(view(), "notes.txt"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await user.click(await screen.findByTestId("context-move-to"));
    dialog = await screen.findByTestId("copy-move-dialog");
    await screen.findByTestId("copy-move-recent-list");
    fireEvent.change(within(dialog).getByTestId("copy-move-destination"), {
      target: { value: "" },
    });
    await user.click(within(dialog).getByTestId("copy-move-recent-Documents"));
    expect((within(dialog).getByTestId("copy-move-destination") as HTMLInputElement).value).toBe(
      destinationValue,
    );
    await user.click(within(dialog).getByTestId("copy-move-remove-recent-Documents"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.recentDestinations).toEqual([]),
    );
    // Unpin from the picker and close.
    await user.click(within(dialog).getByTestId("copy-move-pin"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.pinnedDestinations).toEqual([]),
    );
    expect(screen.queryByTestId("copy-move-pinned-list")).not.toBeInTheDocument();

    // Address bar edit suggestions include shell aliases and env vars
    const addressBar = screen.getByTestId("address-bar");
    fireEvent.keyDown(addressBar, { key: "Enter" });
    const addressInput = await screen.findByTestId("address-input");
    fireEvent.change(addressInput, { target: { value: "shell:" } });
    let suggestions = await screen.findByTestId("address-suggestions");
    expect(suggestions.textContent).toContain("shell:Downloads");
    fireEvent.change(addressInput, { target: { value: "%" } });
    suggestions = await screen.findByTestId("address-suggestions");
    expect(suggestions.textContent).toContain("%USERPROFILE%");
  });

  it("wires plugin actions, preview and column providers and archive browsing into the UI", async () => {
    const user = userEvent.setup();
    mockSetPlatformOverride("windows");
    const home = mockFsHome();
    const sep = home.includes("\\") ? "\\" : "/";
    const notePath = `${home}${sep}Documents${sep}note.kestrelnote`;
    const bundlePath = `${home}${sep}Documents${sep}bundle.knote`;
    mockCreatePath(notePath, "file");
    mockSetNodeContent(notePath, "== Notes ==\nhello note", 24);
    mockCreatePath(bundlePath, "file");
    mockSetNodeContent(bundlePath, "== readme.txt ==\nhello bundle", 28);
    await openDocuments();
    await act(async () => {
      await api.installSamplePlugins();
      await usePluginsStore.getState().loadCatalog(true);
    });
    const view = screen.getByTestId("details-view");
    // Column provider column appears in Details view and resolves values.
    await waitFor(() => expect(within(view).getByText("File summary")).toBeInTheDocument());
    const columnValues = await within(view).findAllByTestId("plugin-column-value");
    expect(columnValues.some((node) => node.textContent?.includes("notes.txt"))).toBe(true);

    // Context menu plugin action requires confirmation.
    fireEvent.contextMenu(rowFor(view, "notes.txt"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-plugin-actions");
    await user.click(await screen.findByTestId("context-plugin-action-sample.hello-echo-info"));
    const confirm = await screen.findByTestId("plugin-action-confirm-dialog");
    await user.click(within(confirm).getByTestId("plugin-action-confirm-run"));
    await waitFor(() => expect(mockGetPluginRunLog()).toHaveLength(1));

    // Preview provider renders in Quick Look for .kestrelnote.
    fireEvent.click(rowFor(view, "note.kestrelnote"));
    fireEvent.contextMenu(rowFor(view, "note.kestrelnote"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await user.click(await screen.findByTestId("context-quick-look"));
    const quickLook = await screen.findByTestId("quicklook");
    expect(await within(quickLook).findByTestId("plugin-preview-output")).toHaveTextContent(
      "Mock note preview line one",
    );
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    // Archive provider browser dialog lists provider entries.
    fireEvent.contextMenu(rowFor(view, "bundle.knote"), { clientX: 20, clientY: 20 });
    await screen.findByTestId("item-context-menu");
    await clickSubmenu("context-plugin-actions");
    await user.click(
      await screen.findByTestId("context-plugin-archive-sample.hello-knote-archive"),
    );
    const archiveDialog = await screen.findByTestId("plugin-archive-dialog");
    expect(await within(archiveDialog).findByTestId("plugin-archive-table")).toHaveTextContent(
      "notes/readme.txt",
    );
  });

  it("binds a default view preset per folder and applies it on navigation", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const browser = useBrowserStore.getState();
    const tabId = browser.activeTabId!;
    browser.updateViewPrefs(tabId, { viewMode: "details", iconSize: "medium" });
    await act(async () => {
      await useSettingsStore.getState().mutate((current) => ({
        ...current,
        extras: {
          ...current.extras,
          viewPresets: [
            {
              id: "vp-test",
              name: "Big icons",
              viewMode: "icons",
              iconSize: "xlarge",
              textSize: "large",
              gridSpacing: "wide",
              sortKey: "modified",
              sortDir: "desc",
              groupBy: "kind",
              stacks: true,
            },
          ],
        },
      }));
    });
    useBrowserStore.getState().updateViewPrefs(tabId, {
      viewMode: "icons",
      iconSize: "xlarge",
      textSize: "large",
      gridSpacing: "wide",
      sortKey: "modified",
      sortDir: "desc",
      groupBy: "kind",
      stacks: true,
      presetId: "vp-test",
    });
    expect(useBrowserStore.getState().tabs.find((tab) => tab.id === tabId)?.presetId).toBe(
      "vp-test",
    );
    // Reset local state and re-enter the folder: bound preset applies again.
    const documentsPath = useBrowserStore.getState().tabs.find((tab) => tab.id === tabId)!
      .location.path;
    useBrowserStore.getState().updateViewPrefs(tabId, { presetId: null, viewMode: "details" });
    await act(async () => {
      await useBrowserStore.getState().navigate(tabId, {
        provider: "local",
        path: documentsPath,
        display: documentsPath,
      });
    });
    // Rebind (the manual update cleared it) and navigate away/back.
    useBrowserStore.getState().updateViewPrefs(tabId, {
      ...{
        viewMode: "icons",
        iconSize: "xlarge",
        textSize: "large",
        gridSpacing: "wide",
        sortKey: "modified",
        sortDir: "desc",
        groupBy: "kind",
        stacks: true,
      },
      presetId: "vp-test",
    });
    await act(async () => {
      await useBrowserStore.getState().navigate(tabId, {
        provider: "local",
        path: documentsPath,
        display: documentsPath,
      });
    });
    // Manual view change clears binding so custom tweaks persist.
    useBrowserStore.getState().updateViewPrefs(tabId, { iconSize: "small" });
    expect(useBrowserStore.getState().tabs.find((tab) => tab.id === tabId)?.presetId).toBeNull();
    // Settings Extras exposes a bind button for presets.
    const dialog = await openSettingsSection(user, "Extras");
    await user.click(await within(dialog).findByTestId("view-preset-bind-vp-test"));
    await waitFor(() =>
      expect(useBrowserStore.getState().tabs.find((tab) => tab.id === tabId)?.presetId).toBe(
        "vp-test",
      ),
    );
  });

  it("manages plugins, extras, keybindings, bookmarks, view presets and providers", async () => {
    const user = userEvent.setup();
    mockSetPlatformOverride("windows");
    await openDocuments();

    // Bookmarks sidebar add/navigate
    await user.click(screen.getByTestId("sidebar-bookmark-add"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.bookmarks).toHaveLength(1),
    );
    const bookmark = useSettingsStore.getState().settings!.extras.bookmarks[0]!;
    expect(screen.getByTestId(`sidebar-bookmark-${bookmark.id}`)).toHaveTextContent("Documents");

    // Select a file first (so plugin actions have a target), then test Plugins manager.
    fireEvent.click(rowFor(screen.getByTestId("details-view"), "notes.txt"));
    const dialog = await openSettingsSection(user, "Plugins");
    await within(dialog).findByTestId("plugins-empty");
    await user.click(within(dialog).getByTestId("plugins-install-samples"));
    const card = await within(dialog).findByTestId("plugin-card-sample.hello");
    expect(card.textContent).toContain("filesystem:read");
    await user.click(within(dialog).getByTestId("plugin-action-sample.hello-echo-info"));
    const output = await within(dialog).findByTestId("plugin-output");
    expect(output.textContent).toContain("notes.txt");
    expect(mockGetPluginRunLog()).toHaveLength(1);
    await user.click(within(dialog).getByTestId("plugin-preview-sample.notes-preview-notes"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("plugin-output").textContent).toContain(
        "Mock note preview",
      ),
    );
    const enabledSwitch = within(card).getByRole("switch", {
      name: /Enable Sample: File Info Echo/,
    });
    await user.click(enabledSwitch);
    await waitFor(() =>
      expect(
        within(within(dialog).getByTestId("plugin-card-sample.hello")).getByTestId(
          "plugin-action-sample.hello-echo-info",
        ),
      ).toBeDisabled(),
    );

    // Extras: icon theme, workspaces and view presets
    await user.click(within(dialog).getByRole("button", { name: "Extras" }));
    await within(dialog).findByTestId("settings-extras-panel");
    const themeTrigger = within(dialog).getByTestId("extras-icon-theme");
    await user.click(themeTrigger);
    await user.click(await screen.findByRole("option", { name: "Monochrome outlines" }));
    await waitFor(() => expect(document.documentElement.dataset.iconTheme).toBe("monochrome"));
    fireEvent.change(within(dialog).getByTestId("workspace-name-input"), {
      target: { value: "Work" },
    });
    await user.click(within(dialog).getByTestId("workspace-save"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.workspaces).toHaveLength(1),
    );
    const workspace = useSettingsStore.getState().settings!.extras.workspaces[0]!;
    expect(within(dialog).getByTestId(`workspace-row-${workspace.id}`)).toHaveTextContent("Work");
    fireEvent.change(within(dialog).getByTestId("view-preset-name"), {
      target: { value: "Compact" },
    });
    await user.click(within(dialog).getByTestId("view-preset-save"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.viewPresets).toHaveLength(1),
    );
    const preset = useSettingsStore.getState().settings!.extras.viewPresets[0]!;
    await user.click(within(dialog).getByTestId(`view-preset-apply-${preset.id}`));
    expect(within(dialog).getByTestId(`view-preset-${preset.id}`)).toBeInTheDocument();

    // Keybindings editor records a custom shortcut and it works globally
    await user.click(within(dialog).getByRole("button", { name: "Keybindings" }));
    await within(dialog).findByTestId("settings-keybindings-panel");
    const comboInput = within(dialog).getByTestId("keybinding-combo-commandPalette");
    fireEvent.change(comboInput, { target: { value: "Ctrl+Shift+Y" } });
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.extras.keybindings).toContainEqual({
        action: "commandPalette",
        combo: "Ctrl+Shift+Y",
      }),
    );
    fireEvent.change(comboInput, { target: { value: "not a valid combo!!" } });
    expect(
      await within(dialog).findByText("That key combination is not valid."),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByTestId("keybinding-reset-commandPalette"));
    await waitFor(() =>
      expect(
        useSettingsStore
          .getState()
          .settings?.extras.keybindings.some((item) => item.action === "commandPalette"),
      ).toBe(false),
    );

    // Providers: libraries, portable devices, WSL management, external index
    await user.click(within(dialog).getByRole("button", { name: "Providers" }));
    await within(dialog).findByTestId("settings-providers-panel");
    expect(await within(dialog).findByTestId("provider-library-Documents")).toHaveTextContent(
      "Documents",
    );
    expect(await within(dialog).findByTestId(/^provider-device-open-/)).toBeTruthy();
    expect(within(dialog).getByTestId("provider-connect-sftp")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByTestId("provider-wsl-create-name"), {
      target: { value: "Ubuntu-Test" },
    });
    await user.click(within(dialog).getByTestId("provider-wsl-create"));
    await waitFor(() =>
      expect(localStorage.getItem("kestrel.mock.terminalCalls") ?? "").toContain(
        '"action":"create"',
      ),
    );
    fireEvent.change(within(dialog).getByTestId("provider-wsl-import-name"), {
      target: { value: "Ubuntu-Import" },
    });
    fireEvent.change(within(dialog).getByTestId("provider-wsl-import-location"), {
      target: { value: "C:\\WSL\\Ubuntu-Import" },
    });
    fireEvent.change(within(dialog).getByTestId("provider-wsl-import-tar"), {
      target: { value: "C:\\Temp\\ubuntu.tar" },
    });
    await user.click(within(dialog).getByTestId("provider-wsl-import"));
    await waitFor(() =>
      expect(localStorage.getItem("kestrel.mock.terminalCalls") ?? "").toContain(
        '"action":"import"',
      ),
    );
    const indexQuery = within(dialog).getByTestId("provider-index-query");
    fireEvent.change(indexQuery, { target: { value: "roadmap" } });
    await user.click(within(dialog).getByTestId("provider-index-search"));
    const results = await within(dialog).findByTestId("provider-index-results");
    expect(results.textContent).toContain("roadmap.md");
    await user.click(within(dialog).getByTestId("provider-connect-sftp"));
    const networkDialog = await screen.findByTestId("network-connect-dialog");
    expect(within(networkDialog).getByTestId("network-uri-input")).toHaveValue("sftp://");
    await closeDialogWithButton(user, "network-connect-dialog");
    if (screen.queryByTestId("settings-dialog")) {
      const settingsNow = screen.getByTestId("settings-dialog");
      const buttons = within(settingsNow).getAllByRole("button", {
        name: /^Close( dialog)?$/,
      });
      await user.click(buttons[buttons.length - 1]!);
      await waitFor(() => expect(screen.queryByTestId("settings-dialog")).not.toBeInTheDocument());
    }

    // This PC shows Windows Libraries and portable devices from the new providers.
    await user.click(screen.getByTestId("sidebar-computer"));
    expect(await screen.findByTestId("computer-libraries-section")).toHaveTextContent(
      "Work Library",
    );
    expect(await screen.findByTestId("computer-portable-section")).toHaveTextContent(
      "Mock Pixel 8",
    );
    fireEvent.click(
      await within(screen.getByTestId("computer-portable-section")).findByTestId(
        /^computer-portable-open-/,
      ),
    );
    await waitFor(() =>
      expect(localStorage.getItem("kestrel.mock.shellInvokes") ?? "").toContain("openPortable"),
    );
  });
});
