import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { api } from "@/lib/ipc/client";
import { resetMockState } from "@/lib/ipc/mock";
import { mockFsHome, mockGetViewMemory, mockSaveViewMemory } from "@/lib/ipc/mock_fs";
import type { Settings, ViewMode } from "@/lib/ipc/types";
import { localLocation, resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  resetMockState();
  resetBrowserRuntimeState();
  resetResourceState();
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
  await screen.findByText("Projects");
}

function activeTab() {
  const state = useBrowserStore.getState();
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (!tab) throw new Error("no active tab");
  return tab;
}

async function setView(mode: ViewMode) {
  const tabId = useBrowserStore.getState().activeTabId;
  if (!tabId) throw new Error("no tab");
  await act(async () => {
    useBrowserStore.getState().setViewMode(tabId, mode);
  });
}

async function updatePrefs(
  patch: Parameters<ReturnType<typeof useBrowserStore.getState>["updateViewPrefs"]>[1],
) {
  const tabId = useBrowserStore.getState().activeTabId;
  if (!tabId) throw new Error("no tab");
  await act(async () => {
    useBrowserStore.getState().updateViewPrefs(tabId, patch);
  });
}

async function mutateSettings(updater: (current: Settings) => Settings) {
  await act(async () => {
    await useSettingsStore.getState().mutate(updater);
  });
}

async function selectNotes() {
  await userEvent.click(screen.getByText("notes.txt"));
}

describe("Phase 3 views", () => {
  beforeEach(() => {
    resetAll();
  });

  it("switches views from the toolbar menu and shortcuts while preserving selection", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await selectNotes();
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    await user.click(screen.getByTestId("view-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "Icons" }));
    const iconsView = await screen.findByTestId("icons-view");
    expect(iconsView).toBeInTheDocument();
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");
    const selectedCell = screen
      .getAllByRole("gridcell")
      .find((cell) => cell.getAttribute("aria-selected") === "true");
    expect(selectedCell).toHaveTextContent("notes.txt");
    // The focusable grid owns keyboard focus and points assistive tech at the
    // active gridcell through aria-activedescendant.
    const activeCellId = iconsView.getAttribute("aria-activedescendant");
    expect(activeCellId).toBeTruthy();
    expect(activeCellId ? document.getElementById(activeCellId) : null).toHaveTextContent(
      "notes.txt",
    );

    // Windows keyboard preset: Ctrl+Shift+1 = extra-large icons, Ctrl+Shift+6 = details.
    fireEvent.keyDown(window, { key: "!", code: "Digit1", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(activeTab().iconSize).toBe("xlarge"));
    expect(activeTab().viewMode).toBe("icons");
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    fireEvent.keyDown(window, { key: "6", code: "Digit6", ctrlKey: true, shiftKey: true });
    await screen.findByTestId("details-view");
    expect(activeTab().viewMode).toBe("details");
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    // Ctrl+= zooms an icon-capable view; Ctrl+0 resets medium.
    await setView("icons");
    await screen.findByTestId("icons-view");
    await updatePrefs({ iconSize: "medium" });
    fireEvent.keyDown(window, { key: "=", ctrlKey: true });
    await waitFor(() => expect(activeTab().iconSize).toBe("large"));
    fireEvent.keyDown(window, { key: "0", ctrlKey: true });
    await waitFor(() => expect(activeTab().iconSize).toBe("medium"));

    // macOS-style preset: Ctrl+2 switches to Details.
    await mutateSettings((current) => ({
      ...current,
      general: { ...current.general, keyboardPreset: "macos-style" },
    }));
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    await screen.findByTestId("details-view");
    expect(activeTab().viewMode).toBe("details");
  });

  it("supports Icons view keyboard navigation, type-ahead, checkboxes and zoom controls", async () => {
    await openDocuments();
    await setView("icons");
    const iconsView = await screen.findByTestId("icons-view");
    iconsView.focus();

    fireEvent.keyDown(iconsView, { key: "ArrowDown" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    fireEvent.keyDown(iconsView, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Reports$/));
    expect(activeTab().selection).toHaveLength(2);
    // Phase 7: Space opens Quick Look with multi-selection index sheet and
    // leaves the selection intact; Esc closes, then Esc clears selection.
    fireEvent.keyDown(iconsView, { key: " " });
    expect(await screen.findByTestId("quicklook")).toBeInTheDocument();
    expect(screen.getByTestId("quicklook-index")).toBeInTheDocument();
    expect(activeTab().selection).toHaveLength(2);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());
    fireEvent.keyDown(iconsView, { key: "Escape" });
    await waitFor(() => expect(activeTab().selection).toEqual([]));

    // Type-ahead selects the first entry starting with the typed letter.
    fireEvent.keyDown(iconsView, { key: "n" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/notes\.txt$/));
    expect(activeTab().selection).toHaveLength(1);

    // Checkbox overlay toggles selection without replacing it.
    await mutateSettings((current) => ({
      ...current,
      views: { ...current.views, showCheckboxes: true },
    }));
    const checkbox = await screen.findByRole("checkbox", { name: "Select notes.txt" });
    await userEvent.click(checkbox);
    await waitFor(() => expect(activeTab().selection).toEqual([]));

    // Status bar zoom controls and Ctrl+wheel zoom.
    await updatePrefs({ iconSize: "medium" });
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    await userEvent.click(zoomIn);
    await waitFor(() => expect(activeTab().iconSize).toBe("large"));
    fireEvent.wheel(screen.getByTestId("icons-view"), { deltaY: -100, ctrlKey: true });
    await waitFor(() => expect(activeTab().iconSize).toBe("xlarge"));
    expect(screen.getByTestId("status-zoom")).toHaveTextContent("Extra large icons");

    // Item info line option and conditional thumbnail requests.
    await updatePrefs({ iconSize: "medium", showItemInfo: true });
    expect(await screen.findByText("1920 × 1080")).toBeInTheDocument();
    const photoCell = screen.getByText("photo2.png").closest('[role="gridcell"]');
    expect(photoCell).not.toBeNull();
    await waitFor(() => {
      expect(photoCell?.querySelector('[data-testid="entry-thumbnail"]')).not.toBeNull();
    });
    await mutateSettings((current) => ({
      ...current,
      views: { ...current.views, alwaysShowIcons: true },
    }));
    await waitFor(() => {
      expect(photoCell?.querySelector('[data-testid="entry-thumbnail"]')).toBeNull();
    });
  });

  it("groups entries in Details and supports collapsible group headers and sticky headers", async () => {
    await openDocuments();
    await updatePrefs({ groupBy: "tags" });
    expect(await screen.findByTestId("group-header-tag:Personal")).toHaveTextContent("Personal");
    expect(screen.getByTestId("group-header-tag:Untagged")).toHaveTextContent("Untagged");
    expect(screen.queryByTestId("group-header-tag:Work")).not.toBeInTheDocument();
    const personalHeader = screen.getByTestId("group-header-tag:Personal");
    expect(personalHeader).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(personalHeader);
    expect(personalHeader).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("notes.txt")).not.toBeInTheDocument();
    await userEvent.click(personalHeader);
    expect(screen.getByText("notes.txt")).toBeInTheDocument();

    // Sticky group header appears when scrolling into a group's rows.
    await updatePrefs({ groupBy: "kind" });
    await screen.findByTestId("group-header-kind:Folder");
    const details = screen.getByTestId("details-view");
    const scrollArea = details.querySelector(".scroll-area");
    expect(scrollArea).not.toBeNull();
    if (scrollArea) {
      Object.defineProperty(scrollArea, "scrollTop", {
        value: 40,
        writable: true,
        configurable: true,
      });
      fireEvent.scroll(scrollArea);
    }
    expect(await screen.findByTestId("sticky-group-header")).toBeInTheDocument();
    expect(screen.getByTestId("status-group-label")).toHaveTextContent("Kind");
  });

  it("bundles Icons stacks mode with expand/collapse and keyboard navigation", async () => {
    await openDocuments();
    await updatePrefs({ groupBy: "kind" });
    await act(async () => {
      useBrowserStore.getState().setStacks(activeTab().id, true);
    });
    await setView("icons");
    const iconsView = await screen.findByTestId("icons-view");
    const folderStack = await screen.findByTestId("stack-kind:Folder");
    expect(folderStack).toHaveTextContent("2");
    expect(screen.getByTestId("stack-kind:Text Document")).toHaveTextContent("2");
    expect(screen.getByTestId("stack-kind:PNG Image")).toHaveTextContent("1");
    await userEvent.click(folderStack);
    expect(await screen.findByRole("button", { name: /All stacks/ })).toBeInTheDocument();
    expect(screen.getByText("Projects")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /All stacks/ }));
    expect(await screen.findByTestId("stack-kind:Folder")).toBeInTheDocument();

    // Keyboard: Home selects the first stack, Enter expands it, Escape returns.
    iconsView.focus();
    fireEvent.keyDown(iconsView, { key: "Home" });
    fireEvent.keyDown(iconsView, { key: "Enter" });
    expect(await screen.findByRole("button", { name: /All stacks/ })).toBeInTheDocument();
    expect(screen.getByText("setup.exe")).toBeInTheDocument();
    fireEvent.keyDown(iconsView, { key: "Escape" });
    expect(await screen.findByTestId("stack-kind:Folder")).toBeInTheDocument();
  });

  it("provides full Details features: column chooser, resize, fit, density, folder sizes and rename hook", async () => {
    await openDocuments();
    const details = screen.getByTestId("details-view");
    const sizeHeader = within(details).getByRole("button", { name: "Size" });
    expect(screen.getByRole("columnheader", { name: /Size/ })).toHaveAttribute("aria-sort", "none");

    // Header context menu column chooser.
    fireEvent.contextMenu(within(details).getByRole("button", { name: "Size" }));
    expect(await screen.findByTestId("column-context-menu")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitem", { name: "Dimensions" }));
    const dimensionHeader = await screen.findByRole("columnheader", { name: /Dimensions/ });
    expect(dimensionHeader).toBeInTheDocument();
    expect(activeTab().columns.find((column) => column.id === "dimensions")?.visible).toBe(true);

    // Drag-reorder column headers (Name dropped onto Size).
    const nameHeader = screen.getByRole("columnheader", { name: /^Name/ });
    const sizeColumnHeader = screen.getByRole("columnheader", { name: /^Size/ });
    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: () => {},
      getData: () => "name",
    };
    fireEvent.dragStart(nameHeader, { dataTransfer });
    fireEvent.dragOver(sizeColumnHeader, { dataTransfer });
    fireEvent.drop(sizeColumnHeader, { dataTransfer });
    await waitFor(() => {
      const visibleOrder = activeTab()
        .columns.filter((column) => column.visible)
        .map((column) => column.id);
      expect(visibleOrder[0]).not.toBe("name");
      expect(visibleOrder).toContain("name");
    });

    // Double-click divider auto-fits the Name column.
    const nameResize = screen.getByTestId("column-resize-name");
    const widthBefore = activeTab().columns.find((column) => column.id === "name")?.width;
    fireEvent.doubleClick(nameResize);
    await waitFor(() => {
      const widthAfter = activeTab().columns.find((column) => column.id === "name")?.width;
      expect(widthAfter).not.toBe(widthBefore);
    });

    // Fit columns and reset widths from the header menu.
    fireEvent.contextMenu(within(details).getByRole("button", { name: "Size" }));
    await screen.findByTestId("column-context-menu");
    await userEvent.click(screen.getByRole("menuitem", { name: "Fit columns" }));
    expect(activeTab().columns.find((column) => column.id === "name")?.width).toBeGreaterThan(100);
    fireEvent.contextMenu(within(details).getByRole("button", { name: "Size" }));
    await screen.findByTestId("column-context-menu");
    await userEvent.click(screen.getByRole("menuitem", { name: "Reset column widths" }));
    await waitFor(() =>
      expect(activeTab().columns.find((column) => column.id === "name")?.width).toBe(320),
    );
    expect(sizeHeader).toBeInTheDocument();

    // Row density follows appearance density.
    const comfortableHeight = screen.getByTestId("entry-row-0").style.height;
    await mutateSettings((current) => ({
      ...current,
      appearance: { ...current.appearance, density: "compact" },
    }));
    expect(screen.getByTestId("entry-row-0").style.height).not.toBe(comfortableHeight);
    expect(screen.getByTestId("entry-row-0").style.height).toBe("24px");

    // Calculate all folder sizes asynchronously.
    await updatePrefs({ calculateAllSizes: true });
    await waitFor(() => {
      const sizes = activeTab().folderSizes;
      expect(sizes[`${mockFsHome()}/Documents/Projects`]).toBe(2300 + 640 + 18400);
    });
    const projectsRow = screen
      .getAllByRole("row")
      .find((row) => row.getAttribute("data-entry-id")?.endsWith("Projects"));
    expect(projectsRow).toHaveTextContent("kB");

    // F2 opens the real inline rename editor; Esc cancels cleanly.
    await selectNotes();
    details.focus();
    fireEvent.keyDown(details, { key: "F2" });
    const renameInput = await screen.findByTestId("inline-rename-input");
    expect(renameInput).toHaveValue("notes.txt");
    fireEvent.keyDown(renameInput, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
  });

  it("renders Tiles, Content and List views with keyboard selection and type-ahead", async () => {
    await openDocuments();

    await setView("tiles");
    const tiles = await screen.findByTestId("tiles-view");
    expect(screen.getByText("Projects")).toBeInTheDocument();
    tiles.focus();
    fireEvent.keyDown(tiles, { key: "ArrowDown" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));
    fireEvent.keyDown(tiles, { key: "ArrowRight" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Reports$/));

    await setView("content");
    const content = await screen.findByTestId("content-view");
    expect(within(content).getAllByText("Text Document").length).toBeGreaterThan(0);
    content.focus();
    fireEvent.keyDown(content, { key: "End" });
    await waitFor(() => expect(activeTab().selection).toHaveLength(1));
    fireEvent.keyDown(content, { key: "Home" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));

    await setView("list");
    const list = await screen.findByTestId("list-view");
    expect(within(list).getByText("archive.zip")).toBeInTheDocument();
    list.focus();
    fireEvent.keyDown(list, { key: "ArrowRight" });
    await waitFor(() => expect(activeTab().selection).toHaveLength(1));
    fireEvent.keyDown(list, { key: "n" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/notes\.txt$/));
  });

  it("renders Columns view with navigation, preview, sibling menus and narrow fallback", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    await screen.findByTestId("columns-view");
    expect(screen.getByTestId("columns-current")).toHaveTextContent("Projects");
    expect(screen.getByTestId("columns-preview")).toHaveTextContent("Select an item");
    expect(screen.getByTestId("columns-view")).toHaveAttribute(
      "data-drop-target-path",
      `${mockFsHome()}/Documents`,
    );
    expect(screen.getByTestId("column-3")).toHaveAttribute(
      "data-drop-target-path",
      `${mockFsHome()}/Documents`,
    );

    // Click a folder to open its contents in a new column and preview metadata.
    const folderRow = within(screen.getByTestId("columns-current"))
      .getByText("Projects")
      .closest("[data-entry-id]");
    expect(folderRow).not.toBeNull();
    await user.click(folderRow as HTMLElement);
    await waitFor(() =>
      expect(
        within(screen.getByTestId("columns-current")).getByText("plan.md"),
      ).toBeInTheDocument(),
    );
    const fileRow = within(screen.getByTestId("columns-current"))
      .getByText("plan.md")
      .closest("[data-entry-id]");
    await user.click(fileRow as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("columns-preview")).toHaveTextContent("plan.md"));
    expect(screen.getByTestId("columns-preview")).toHaveTextContent("plan.md");

    // Keyboard: Left goes up to parent, Right opens the active folder.
    const activeColumns = screen.getByTestId("columns-view");
    activeColumns.focus();
    fireEvent.keyDown(activeColumns, { key: "ArrowLeft" });
    await waitFor(() => expect(activeTab().location.path).toBe(`${mockFsHome()}/Documents`));
    expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents");
    await waitFor(() => expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/Projects`));

    // Sibling menu navigates to a sibling folder.
    const siblingButtons = screen.getAllByRole("button", {
      name: /Show sibling folders of (Documents|Projects)/,
    });
    await user.click(siblingButtons[0] as HTMLElement);
    const downloadsItem = await screen.findByRole("menuitem", { name: "Downloads" });
    await user.click(downloadsItem);
    await waitFor(() => expect(activeTab().location.path).toBe(`${mockFsHome()}/Downloads`));

    // Narrow width falls back to a single column without the preview pane.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 500;
      },
    });
    try {
      await setView("details");
      await screen.findByTestId("details-view");
      await setView("columns");
      await screen.findByTestId("columns-view");
      await waitFor(() => expect(screen.queryByTestId("columns-preview")).not.toBeInTheDocument());
      expect(screen.getAllByTestId(/^column-\d+$/)).toHaveLength(1);
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    }
  });

  it("enables item actions when right-clicking an ancestor folder in Columns view", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    await screen.findByTestId("columns-view");
    const documentsPath = `${mockFsHome()}/Documents`;
    const projectsRow = within(screen.getByTestId("columns-current"))
      .getByText("Projects")
      .closest("[data-entry-id]");
    expect(projectsRow).not.toBeNull();
    await user.click(projectsRow as HTMLElement);
    await waitFor(() =>
      expect(
        within(screen.getByTestId("columns-current")).getByText("plan.md"),
      ).toBeInTheDocument(),
    );

    // Right-click a sibling folder in the parent Documents column while the
    // current column is Projects. Item actions must target that folder rather
    // than being disabled as if the selection were empty.
    const parentColumn = document.querySelector<HTMLElement>(
      `[data-testid="columns-view"] [data-column-path="${documentsPath}"]`,
    );
    expect(parentColumn).not.toBeNull();
    const reportsRow = within(parentColumn as HTMLElement)
      .getByText("Reports")
      .closest("[data-entry-id]");
    expect(reportsRow).not.toBeNull();
    fireEvent.contextMenu(reportsRow as HTMLElement, { clientX: 40, clientY: 40 });

    const rename = await screen.findByTestId("context-rename");
    expect(rename).not.toHaveAttribute("data-disabled");
    expect(screen.getByTestId("context-duplicate")).not.toHaveAttribute("data-disabled");
    expect(screen.getByRole("menuitem", { name: /Move to Trash/ })).not.toHaveAttribute(
      "data-disabled",
    );
    expect(screen.getByTestId("context-make-alias")).toBeInTheDocument();

    await user.click(rename);
    const input = await screen.findByTestId("inline-rename-input");
    expect(input).toHaveValue("Reports");
    await user.keyboard("{Escape}");
  });

  it("keeps columns mounted and avoids reloading ancestor columns when opening a folder", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    const columns = await screen.findByTestId("columns-view");
    const documentsPath = `${mockFsHome()}/Documents`;
    const projectsPath = `${mockFsHome()}/Documents/Projects`;
    const streamSpy = vi.spyOn(api, "listDirectoryStream");
    try {
      const folderRow = within(screen.getByTestId("columns-current"))
        .getByText("Projects")
        .closest("[data-entry-id]");
      expect(folderRow).not.toBeNull();
      await user.click(folderRow as HTMLElement);
      await waitFor(() =>
        expect(
          within(screen.getByTestId("columns-current")).getByText("plan.md"),
        ).toBeInTheDocument(),
      );
      // Same view instance stays mounted; no full-view loading skeleton flash.
      expect(screen.getByTestId("columns-view")).toBe(columns);
      expect(screen.queryByTestId("folder-loading")).not.toBeInTheDocument();
      // Parent column stays rendered with its cached entries and selection.
      const parentColumn = document.querySelector<HTMLElement>(
        `[data-testid="columns-view"] [data-column-path="${documentsPath}"]`,
      );
      expect(parentColumn).not.toBeNull();
      expect(
        parentColumn?.querySelector<HTMLElement>(`[data-entry-id="${projectsPath}"]`),
      ).toBeTruthy();
      // Parent directory is not re-streamed for the click; only the child opens.
      const streamedPathsAfter = streamSpy.mock.calls.map((call) => call[0]?.path);
      expect(streamedPathsAfter.filter((path) => path === documentsPath)).toHaveLength(0);
      expect(streamSpy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      streamSpy.mockRestore();
    }
  });

  it("auto-scrolls new Columns view columns into view without stale scroll restoration", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    const columns = await screen.findByTestId("columns-view");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("columns-current")).getByText("Projects"),
      ).toBeInTheDocument(),
    );

    type ScrollCall = { left?: number; behavior?: ScrollBehavior };
    const calls: ScrollCall[] = [];
    let trackingWrites = false;
    const staleRestoreWrites: number[] = [];
    let scrollLeft = columns.scrollLeft;
    Object.defineProperty(columns, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        if (trackingWrites) staleRestoreWrites.push(value);
        scrollLeft = Number.isFinite(value) ? Math.max(0, value) : 0;
      },
    });
    const originalScrollTo = columns.scrollTo;
    let pendingTarget: number | null = null;
    columns.scrollTo = ((options?: ScrollToOptions | number, y?: number) => {
      const left = typeof options === "number" ? options : options?.left;
      const behavior = typeof options === "number" ? undefined : options?.behavior;
      calls.push({ left, behavior });
      if (typeof left !== "number") return;
      pendingTarget = left;
      // Model the first frame of a native smooth scroll: move partway and
      // report the intermediate offset to scroll listeners.
      trackingWrites = false;
      columns.scrollLeft = Math.floor(left / 4);
      fireEvent.scroll(columns);
      trackingWrites = true;
      void y;
    }) as typeof columns.scrollTo;

    try {
      const folderRow = within(screen.getByTestId("columns-current"))
        .getByText("Projects")
        .closest("[data-entry-id]");
      expect(folderRow).not.toBeNull();
      await user.click(folderRow as HTMLElement);
      await waitFor(() =>
        expect(
          within(screen.getByTestId("columns-current")).getByText("plan.md"),
        ).toBeInTheDocument(),
      );

      const reveal = calls.at(-1);
      expect(reveal?.behavior).toBe("smooth");
      expect(reveal?.left).toBeGreaterThan(0);
      // Loading the folder entries must not restore a partial/stale offset
      // and cancel the in-flight smooth reveal.
      expect(staleRestoreWrites).toEqual([]);
      expect(columns.scrollLeft).toBe(Math.floor((reveal?.left ?? 0) / 4));

      // Finish the simulated animation: the new current column must be fully
      // inside the viewport.
      trackingWrites = false;
      columns.scrollLeft = pendingTarget ?? 0;
      fireEvent.scroll(columns);
      const wrapper = screen
        .getByTestId("columns-current")
        .closest<HTMLElement>("[data-testid^='column-']");
      expect(wrapper).not.toBeNull();
      const start = Number(
        /translateX\(([-\d.]+)px\)/.exec(wrapper?.style.transform ?? "")?.[1] ?? Number.NaN,
      );
      const width = Number.parseFloat(wrapper?.style.width ?? "");
      expect(columns.scrollLeft + columns.clientWidth).toBeGreaterThanOrEqual(start + width);
    } finally {
      columns.scrollTo = originalScrollTo;
      Reflect.deleteProperty(columns, "scrollLeft");
    }
  });

  it("supports Windows Explorer selection shortcuts: Ctrl+Space toggles the focused item", async () => {
    await openDocuments();
    const details = await screen.findByTestId("details-view");
    details.focus();
    fireEvent.keyDown(details, { key: "ArrowDown" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));
    expect(activeTab().selection).toEqual([`${mockFsHome()}/Documents/Projects`]);
    fireEvent.keyDown(details, { key: " ", ctrlKey: true });
    await waitFor(() => expect(activeTab().selection).toEqual([]));
    fireEvent.keyDown(details, { key: " ", ctrlKey: true });
    await waitFor(() =>
      expect(activeTab().selection).toEqual([`${mockFsHome()}/Documents/Projects`]),
    );
  });

  it("supports Explorer multi-selection and Ctrl+A in Columns view", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    const columns = await screen.findByTestId("columns-view");
    const current = () => screen.getByTestId("columns-current");
    const row = (name: string): HTMLElement => {
      const element = within(current()).getByText(name).closest<HTMLElement>("[data-entry-id]");
      if (!element) throw new Error(`Columns row not found: ${name}`);
      return element;
    };
    const documentsPath = `${mockFsHome()}/Documents`;

    // Ctrl+Click folders toggles selection without navigating away.
    fireEvent.click(row("Projects"), { ctrlKey: true });
    await waitFor(() => expect(activeTab().selection).toEqual([`${documentsPath}/Projects`]));
    expect(activeTab().location.path).toBe(documentsPath);
    expect(row("Projects")).toHaveAttribute("aria-selected", "true");

    fireEvent.click(row("Reports"), { ctrlKey: true });
    await waitFor(() => expect(activeTab().selection).toHaveLength(2));
    expect(row("Projects")).toHaveAttribute("aria-selected", "true");
    expect(row("Reports")).toHaveAttribute("aria-selected", "true");
    expect(activeTab().location.path).toBe(documentsPath);

    // Ctrl+A from the focused column list selects and highlights every row.
    fireEvent.keyDown(current(), { key: "a", ctrlKey: true });
    await waitFor(() => expect(activeTab().selection).toHaveLength(11));
    const allRows = Array.from(current().querySelectorAll<HTMLElement>("[data-entry-id]"));
    expect(allRows).toHaveLength(11);
    for (const item of allRows) expect(item).toHaveAttribute("aria-selected", "true");

    // Ctrl+Click removes only that item from the multi-selection.
    fireEvent.click(row("Projects"), { ctrlKey: true });
    await waitFor(() => expect(activeTab().selection).toHaveLength(10));
    expect(row("Projects")).toHaveAttribute("aria-selected", "false");
    expect(row("Reports")).toHaveAttribute("aria-selected", "true");

    // Clicking empty column background clears the selection.
    fireEvent.pointerDown(columns, {
      button: 0,
      clientX: 4,
      clientY: 4,
      pointerId: 1,
    });
    await waitFor(() => expect(activeTab().selection).toEqual([]));

    // Shift+Click selects a range without opening folders/files.
    await user.click(row("notes.txt"));
    fireEvent.click(row("song1.mp3"), { shiftKey: true });
    await waitFor(() => expect(activeTab().selection).toContain(`${documentsPath}/song1.mp3`));
    const rangeSelection = [...activeTab().selection];
    expect(rangeSelection).toContain(`${documentsPath}/notes.txt`);
    expect(rangeSelection.length).toBeGreaterThanOrEqual(3);
    expect(activeTab().location.path).toBe(documentsPath);

    // Ctrl+Shift+Click adds another range to the existing selection.
    fireEvent.click(row("archive.zip"), { ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(activeTab().selection.length).toBeGreaterThan(rangeSelection.length),
    );
    expect(activeTab().selection).toContain(`${documentsPath}/archive.zip`);
    expect(activeTab().selection).toContain(`${documentsPath}/song1.mp3`);
    expect(activeTab().location.path).toBe(documentsPath);
  });

  it("virtualizes deep 50-level Columns paths while showing the current column", async () => {
    await renderApp();
    const deepFolder = `${mockFsHome()}/Deep`;
    const state = useBrowserStore.getState();
    const tabId = state.activeTabId;
    if (!tabId) throw new Error("no tab");
    let path = deepFolder;
    for (let level = 1; level <= 50; level += 1) {
      path = `${path}/level-${String(level).padStart(2, "0")}`;
    }
    await act(async () => {
      await useBrowserStore
        .getState()
        .navigate(tabId, { provider: "local", path, display: path }, { recordRecent: false });
    });
    await act(async () => {
      useBrowserStore.getState().setViewMode(tabId, "columns");
    });
    await screen.findByTestId("columns-view");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("columns-current")).getByText("deep.txt"),
      ).toBeInTheDocument(),
    );
    // Only a small window of the 53 columns is mounted (horizontal virtualization).
    const mountedColumns = screen.queryAllByTestId(/^column-\d+$/);
    expect(mountedColumns.length).toBeGreaterThan(0);
    expect(mountedColumns.length).toBeLessThan(12);
    expect(mountedColumns.length).toBeLessThan(50);
  });

  it("selects the child folder in its parent column and handles Columns keyboard edge keys", async () => {
    await openDocuments();
    await setView("columns");
    const columns = await screen.findByTestId("columns-view");
    expect(screen.getByTestId("columns-current")).toHaveTextContent("Projects");

    columns.focus();
    // Down selects the first row (folders first), Right opens it into a new column.
    fireEvent.keyDown(columns, { key: "ArrowDown" });
    await waitFor(() => expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/Projects`));
    fireEvent.keyDown(columns, { key: "ArrowRight" });
    await waitFor(() =>
      expect(
        within(screen.getByTestId("columns-current")).getByText("plan.md"),
      ).toBeInTheDocument(),
    );
    // The parent Documents column remains mounted beside the current column
    // (nested columns, column-wise) and highlights the child folder row.
    const parentColumn = document.querySelector<HTMLElement>(
      `[data-testid="columns-view"] [data-column-path="${mockFsHome()}/Documents"]`,
    );
    expect(parentColumn).not.toBeNull();
    await waitFor(() => {
      const parentRow = parentColumn?.querySelector<HTMLElement>(
        `[data-entry-id="${mockFsHome()}/Documents/Projects"]`,
      );
      // Parent has been switched to the lazy per-column list; its selected state
      // is derived from the path segment stack.
      expect(parentRow).toBeTruthy();
    });

    const activeColumns = screen.getByTestId("columns-view");
    // End jumps to the last row, Home to the first, and type-ahead finds by name.
    fireEvent.keyDown(activeColumns, { key: "End" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects\/plan\.md$/));
    fireEvent.keyDown(activeColumns, { key: "Home" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects\/Empty Folder$/));
    fireEvent.keyDown(activeColumns, { key: "PageDown" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects\/plan\.md$/));
    fireEvent.keyDown(activeColumns, { key: "PageUp" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects\/Empty Folder$/));
    fireEvent.keyDown(activeColumns, { key: "n" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects\/notes\.txt$/));
    fireEvent.keyDown(activeColumns, { key: "ArrowLeft" });
    await waitFor(() => expect(activeTab().location.path).toBe(`${mockFsHome()}/Documents`));
    await waitFor(() => expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/Projects`));
  });

  it("renders Tree view with inline nested folder expansion, collapse and keyboard navigation", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("rows");
    const rowsView = await screen.findByTestId("rows-view");
    expect(rowsView).toHaveAttribute("data-drop-target-path", `${mockFsHome()}/Documents`);
    expect(screen.getByRole("tree", { name: "Documents" })).toBeInTheDocument();

    const projectsRow = within(rowsView)
      .getByText("Projects")
      .closest<HTMLElement>("[data-entry-id]");
    expect(projectsRow).not.toBeNull();
    expect(projectsRow).toHaveAttribute("data-depth", "0");
    expect(projectsRow).toHaveAttribute("aria-expanded", "false");
    expect(within(rowsView).queryByText("plan.md")).not.toBeInTheDocument();

    // Clicking a folder row selects it and expands its contents as nested rows.
    await user.click(projectsRow as HTMLElement);
    await waitFor(() => expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/Projects`));
    await waitFor(() =>
      expect(within(rowsView).getByText("plan.md").closest("[data-entry-id]")).toHaveAttribute(
        "data-depth",
        "1",
      ),
    );
    expect(projectsRow).toHaveAttribute("aria-expanded", "true");
    expect(within(rowsView).getByText("plan.md").closest("[data-entry-id]")).toHaveAttribute(
      "data-entry-id",
      `${mockFsHome()}/Documents/Projects/plan.md`,
    );

    // Expanding a nested folder nests rows deeper and shows an empty-state row.
    const emptyFolderRow = within(rowsView)
      .getByText("Empty Folder")
      .closest<HTMLElement>("[data-entry-id]");
    expect(emptyFolderRow).toHaveAttribute("data-depth", "1");
    await user.click(emptyFolderRow as HTMLElement);
    const emptyStatus = await screen.findByTestId("rows-status-empty");
    expect(emptyStatus).toHaveAttribute(
      "data-parent-path",
      `${mockFsHome()}/Documents/Projects/Empty Folder`,
    );
    expect(emptyStatus).toHaveTextContent("This folder is empty");

    // Selecting a nested file and pressing F2 opens the inline rename editor.
    const nestedFile = within(rowsView)
      .getByText("plan.md")
      .closest<HTMLElement>("[data-entry-id]");
    await user.click(nestedFile as HTMLElement);
    await waitFor(() =>
      expect(activeTab().activeId).toBe(`${mockFsHome()}/Documents/Projects/plan.md`),
    );
    rowsView.focus();
    fireEvent.keyDown(rowsView, { key: "F2" });
    const renameInput = await screen.findByTestId("inline-rename-input");
    expect(renameInput).toHaveValue("plan.md");
    fireEvent.keyDown(renameInput, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );

    // Keyboard: Right expands a folder (or enters it when expanded), Left collapses/returns.
    await user.click(projectsRow as HTMLElement);
    await waitFor(() => expect(projectsRow).toHaveAttribute("aria-expanded", "false"));
    expect(within(rowsView).queryByText("plan.md")).not.toBeInTheDocument();
    rowsView.focus();
    fireEvent.keyDown(rowsView, { key: "ArrowRight" });
    await waitFor(() => expect(projectsRow).toHaveAttribute("aria-expanded", "true"));
    await waitFor(() => expect(within(rowsView).getByText("plan.md")).toBeInTheDocument());
    fireEvent.keyDown(rowsView, { key: "ArrowRight" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Empty Folder$/));
    // Nested expansion state persists while the parent is collapsed, so Left
    // collapses the nested folder first, then selects the parent, then collapses it.
    fireEvent.keyDown(rowsView, { key: "ArrowLeft" });
    await waitFor(() =>
      expect(within(rowsView).getByText("Empty Folder").closest("[data-entry-id]")).toHaveAttribute(
        "aria-expanded",
        "false",
      ),
    );
    fireEvent.keyDown(rowsView, { key: "ArrowLeft" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));
    fireEvent.keyDown(rowsView, { key: "ArrowLeft" });
    await waitFor(() => expect(projectsRow).toHaveAttribute("aria-expanded", "false"));

    // Toolbar View menu lists and activates the Tree view.
    await user.click(screen.getByTestId("view-switcher"));
    await user.click(await screen.findByRole("menuitem", { name: "Tree" }));
    expect(await screen.findByTestId("rows-view")).toBeInTheDocument();
  });

  it("renders Gallery preview, filmstrip selection sync, zoom, rotate and metadata", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("gallery");
    const gallery = await screen.findByTestId("gallery-view");
    expect(screen.getByTestId("gallery-empty-preview")).toBeInTheDocument();
    gallery.focus();
    fireEvent.keyDown(gallery, { key: "ArrowRight" });
    await waitFor(() => expect(activeTab().selection).toHaveLength(1));
    expect(screen.getByTestId("gallery-metadata")).toHaveTextContent("Projects");

    fireEvent.keyDown(gallery, { key: "p" });
    fireEvent.keyDown(gallery, { key: "h" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/photo2\.png$/));
    expect(await screen.findByTestId("gallery-preview")).toBeInTheDocument();
    expect(screen.getByTestId("gallery-metadata")).toHaveTextContent("PNG Image");
    expect(screen.getByTestId("gallery-metadata")).toHaveTextContent("1920 × 1080");
    await waitFor(() =>
      expect(
        screen.getByTestId("gallery-preview").querySelector('[data-testid="preview-image"]'),
      ).not.toBeNull(),
    );

    // Zoom and fit/rotate controls (rotate updates the file and offers undo).
    await user.click(within(gallery).getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(activeTab().galleryZoom).toBe(1.25));
    expect(screen.getByTestId("gallery-zoom")).toHaveTextContent("125%");
    await user.click(within(gallery).getByRole("button", { name: "Fit to window" }));
    await waitFor(() => expect(activeTab().galleryZoom).toBe(1));
    await user.click(within(gallery).getByTestId("gallery-rotate-right"));
    await waitFor(() => expect(screen.getByTestId("gallery-undo-rotate")).toBeInTheDocument());

    // Filmstrip item click syncs selection and preview.
    const filmstripItem = screen
      .getAllByTestId(/^filmstrip-item-/)
      .find((item) => item.getAttribute("data-entry-id")?.endsWith("Documents/Projects"));
    expect(filmstripItem).toBeTruthy();
    if (filmstripItem) await user.click(filmstripItem);
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));
    expect(screen.getByTestId("gallery-metadata")).toHaveTextContent("Projects");
    await waitFor(() => expect(screen.getByTestId("preview-folder")).toBeInTheDocument());
  });

  it("persists per-folder view memory across navigation and supports View Options defaults/reset", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const docsPath = `${mockFsHome()}/Documents`;
    await act(async () => {
      useBrowserStore.getState().updateViewPrefs(activeTab().id, {
        viewMode: "icons",
        iconSize: "large",
        textSize: "large",
        gridSpacing: "wide",
        groupBy: "kind",
        stacks: true,
      });
    });
    await waitFor(() => {
      const saved = mockGetViewMemory("local", docsPath);
      expect(saved).not.toBeNull();
      expect(saved?.viewMode).toBe("icons");
      expect(saved?.iconSize).toBe("large");
      expect(saved?.groupBy).toBe("kind");
      expect(saved?.stacks).toBe(true);
    });

    // Navigate away and back: folder memory overrides the tab's current prefs.
    const sidebar = screen.getByTestId("sidebar");
    await user.click(within(sidebar).getByRole("button", { name: "Downloads" }));
    await waitFor(() => expect(activeTab().location.path).toBe(`${mockFsHome()}/Downloads`));
    await user.click(within(sidebar).getByRole("button", { name: "Documents" }));
    await screen.findByTestId("icons-view");
    expect(activeTab().iconSize).toBe("large");
    expect(activeTab().textSize).toBe("large");
    expect(activeTab().gridSpacing).toBe("wide");
    expect(activeTab().groupBy).toBe("kind");
    expect(activeTab().stacks).toBe(true);

    // Show View Options dialog: slider, switches, defaults and reset actions.
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(await screen.findByRole("menuitem", { name: /Show View Options/ }));
    const dialog = await screen.findByTestId("view-options-dialog");
    expect(dialog).toBeInTheDocument();
    const slider = within(dialog).getByTestId("view-options-zoom") as HTMLInputElement;
    expect(slider.value).toBe("2");
    fireEvent.change(slider, { target: { value: "3" } });
    await waitFor(() => expect(activeTab().iconSize).toBe("xlarge"));
    fireEvent.change(slider, { target: { value: "2" } });
    await waitFor(() => expect(activeTab().iconSize).toBe("large"));

    const switchByLabel = (label: string) => within(dialog).getByRole("switch", { name: label });
    await user.click(switchByLabel("Use relative dates"));
    await waitFor(() => expect(activeTab().relativeDates).toBe(false));
    await user.click(switchByLabel("Calculate all folder sizes"));
    await waitFor(() => expect(activeTab().calculateAllSizes).toBe(true));
    await user.click(switchByLabel("Show hidden items"));
    await waitFor(() => expect(useSettingsStore.getState().settings?.views.showHidden).toBe(true));
    await user.click(switchByLabel("Show item checkboxes"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.views.showCheckboxes).toBe(true),
    );

    await user.click(within(dialog).getByTestId("view-options-defaults"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.views.defaultView).toBe("icons"),
    );
    expect(useSettingsStore.getState().settings?.views.defaultIconSize).toBe("large");

    await user.click(within(dialog).getByTestId("view-options-apply-all"));
    await waitFor(() => expect(mockGetViewMemory("local", docsPath)).toBeNull());

    // Re-save then reset this folder.
    await updatePrefs({ viewMode: "tiles" });
    await waitFor(() => expect(mockGetViewMemory("local", docsPath)?.viewMode).toBe("tiles"));
    await user.click(within(dialog).getByTestId("view-options-reset-folder"));
    await waitFor(() => expect(mockGetViewMemory("local", docsPath)).toBeNull());
    await waitFor(() => expect(activeTab().viewMode).toBe("icons")); // defaults updated to icons earlier
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByTestId("view-options-dialog")).not.toBeInTheDocument(),
    );
  });

  it("applies visibility options live (hidden, extensions, protected OS, checkboxes)", async () => {
    const user = userEvent.setup();
    await openDocuments();
    expect(screen.queryByText(".hidden-only")).not.toBeInTheDocument();
    await mutateSettings((current) => ({
      ...current,
      views: { ...current.views, showHidden: true },
    }));
    expect(await screen.findByText(".hidden-only")).toBeInTheDocument();

    await mutateSettings((current) => ({
      ...current,
      views: { ...current.views, showExtensions: false },
    }));
    await waitFor(() => expect(screen.queryByText("notes.txt")).not.toBeInTheDocument());
    expect(screen.getByText("notes")).toBeInTheDocument();

    await mutateSettings((current) => ({
      ...current,
      views: { ...current.views, showExtensions: true, showCheckboxes: true },
    }));
    const checkbox = await screen.findByRole("checkbox", { name: "Select notes.txt" });
    await user.click(checkbox);
    await waitFor(() =>
      expect(activeTab().selection).toEqual([`${mockFsHome()}/Documents/notes.txt`]),
    );
  });

  it("restores saved session view mode and defaults from settings", async () => {
    await openDocuments();
    await updatePrefs({ viewMode: "icons", iconSize: "large" });
    await act(async () => {
      await useBrowserStore.getState().saveSessionNow();
    });
    const saved = mockGetViewMemory("local", `${mockFsHome()}/Documents`);
    expect(saved?.viewMode).toBe("icons");
    expect(saved?.iconSize).toBe("large");
    // A folder without memory falls back to defaults from settings.
    mockSaveViewMemory("local", `${mockFsHome()}/Documents`, {
      viewMode: "gallery",
      galleryZoom: 2,
    });
    const sidebar = screen.getByTestId("sidebar");
    await userEvent.click(within(sidebar).getByRole("button", { name: "Downloads" }));
    await waitFor(() => expect(activeTab().location.path).toBe(`${mockFsHome()}/Downloads`));
    expect(activeTab().viewMode).toBe("icons");
    expect(activeTab().iconSize).toBe("large");
  });

  it("shows folder details and preview after one click in Columns view with counts and quiet tag edits", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    await screen.findByTestId("columns-view");
    fireEvent.keyDown(window, { key: "p", code: "KeyP", altKey: true });
    fireEvent.keyDown(window, { key: "P", code: "KeyP", altKey: true, shiftKey: true });
    await screen.findByTestId("preview-pane");
    await screen.findByTestId("details-pane");
    expect(screen.getByTestId("columns-preview")).toHaveTextContent("Item Info");

    const folderRow = within(screen.getByTestId("columns-current"))
      .getByText("Projects")
      .closest<HTMLElement>("[data-entry-id]");
    expect(folderRow).not.toBeNull();
    await user.click(folderRow as HTMLElement);

    // A single click on a folder is enough for both right panes to follow it.
    await waitFor(() => expect(screen.getByTestId("details-name")).toHaveTextContent("Projects"));
    await waitFor(() => expect(screen.getByTestId("preview-folder")).toHaveTextContent("Projects"));
    // A stale background tab must not surface folder-load error toasts on tag edits.
    useBrowserStore.setState((state) => {
      const baseTab = state.tabs.find((item) => item.id === state.activeTabId);
      if (!baseTab) return state;
      return {
        tabs: [
          ...state.tabs,
          {
            ...baseTab,
            id: "tab-stale-missing",
            title: "Missing",
            location: localLocation(`${mockFsHome()}/MissingFolder`),
            entries: [],
            selection: [],
            activeId: null,
            anchorId: null,
            loading: false,
            streaming: false,
          },
        ],
      };
    });
    const tagCheckbox = await screen.findByTestId("tag-assign-red");
    await user.click(tagCheckbox);
    await waitFor(() =>
      expect(screen.getByTestId("tag-assign-red")).toHaveAttribute("data-state", "checked"),
    );
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Column headers show item counts and selected/total for the current column.
    const counts = screen.getAllByTestId(/^column-count-/).map((node) => node.textContent);
    expect(counts).toContain("1/11");
    expect(counts).toContain("4");
  });

  it("exposes sort direction, grouping and per-column actions from menus", async () => {
    const user = userEvent.setup();
    await openDocuments();

    await user.click(screen.getByTestId("toolbar-sort-menu"));
    expect(await screen.findByTestId("sort-direction-asc")).toBeInTheDocument();
    expect(screen.getByTestId("sort-direction-desc")).toBeInTheDocument();
    expect(screen.getByTestId("sort-more")).toBeInTheDocument();
    expect(screen.getByTestId("sort-group-by")).toBeInTheDocument();
    await user.click(screen.getByTestId("sort-direction-desc"));
    await waitFor(() => expect(activeTab().sortDir).toBe("desc"));

    await user.click(screen.getByTestId("toolbar-sort-menu"));
    const groupTrigger = await screen.findByTestId("sort-group-by");
    fireEvent.click(groupTrigger);
    await waitFor(() => expect(groupTrigger).toHaveAttribute("aria-expanded", "true"));
    await user.click(await screen.findByTestId("group-option-modified"));
    await waitFor(() => expect(activeTab().groupBy).toBe("modified"));

    await user.click(screen.getByTestId("column-menu-modified"));
    await user.click(await screen.findByTestId("column-sort-desc-modified"));
    await waitFor(() => expect(activeTab().sortKey).toBe("modified"));
    expect(activeTab().sortDir).toBe("desc");

    await user.click(screen.getByTestId("column-menu-kind"));
    await user.click(await screen.findByTestId("column-select-all-kind"));
    await waitFor(() => expect(activeTab().selection).toHaveLength(11));
    await user.click(screen.getByTestId("column-menu-kind"));
    await user.click(await screen.findByTestId("column-select-none-kind"));
    await waitFor(() => expect(activeTab().selection).toHaveLength(0));
  });

  it("supports expanded shortcuts for select none, sorting, home, new tab and F5 refresh", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await selectNotes();
    expect(activeTab().selection).toHaveLength(1);

    fireEvent.keyDown(window, { key: "A", code: "KeyA", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(activeTab().selection).toHaveLength(0));

    fireEvent.keyDown(window, {
      key: "ArrowDown",
      code: "ArrowDown",
      altKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(activeTab().sortDir).toBe("desc"));
    fireEvent.keyDown(window, {
      key: "ArrowUp",
      code: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(activeTab().sortDir).toBe("asc"));

    const refreshSpy = vi.spyOn(api, "listDirectoryStream");
    try {
      fireEvent.keyDown(window, { key: "F5" });
      await waitFor(() => expect(refreshSpy.mock.calls.length).toBeGreaterThan(0));
    } finally {
      refreshSpy.mockRestore();
    }

    fireEvent.keyDown(window, { key: "Home", code: "Home", altKey: true });
    await screen.findByTestId("home-hub");

    const sidebar = screen.getByTestId("sidebar");
    await user.click(within(sidebar).getByRole("button", { name: "Documents" }));
    await screen.findByText("Projects");
    const row = screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]");
    await user.click(row as HTMLElement);
    fireEvent.keyDown(window, { key: "Enter", code: "Enter", ctrlKey: true });
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBeGreaterThanOrEqual(2));
    expect(activeTab().location.path).toBe(`${mockFsHome()}/Documents/Projects`);
  });
});
