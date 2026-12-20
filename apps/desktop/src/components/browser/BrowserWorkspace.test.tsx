import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { resetMockState } from "@/lib/ipc/mock";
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

describe("Phase 2 browser workspace", () => {
  beforeEach(() => {
    resetAll();
  });

  it("navigates with the sidebar, breadcrumb/back/forward/up, and sorts and selects rows", async () => {
    const user = userEvent.setup();
    await openDocuments();

    // Status bar reports item count.
    await waitFor(() => expect(screen.getByTestId("status-summary")).toHaveTextContent(/items/));
    // Sidebar marks Documents as current.
    const sidebar = screen.getByTestId("sidebar");
    expect(within(sidebar).getByRole("button", { name: "Documents" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // Double-click a folder row to enter it.
    await user.dblClick(screen.getByText("Projects"));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    expect(await screen.findByText("plan.md")).toBeInTheDocument();

    // Back / forward / up.
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    expect(screen.getByTestId("address-bar")).not.toHaveTextContent("Projects");
    await screen.findByText("Projects");

    await user.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    await screen.findByText("plan.md");

    await user.click(screen.getByRole("button", { name: "Up" }));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    await screen.findByText("Projects");
    // Up selects the folder we came from.
    await waitFor(() => {
      const tab = useBrowserStore
        .getState()
        .tabs.find((item) => item.id === useBrowserStore.getState().activeTabId);
      expect(tab?.selection.some((id) => id.endsWith("Projects"))).toBe(true);
    });
    await waitFor(() =>
      expect(screen.getByTestId("status-summary")).toHaveTextContent(/1 selected/),
    );

    // Sort by size ascending/descending via the column header.
    const sizeButton = within(screen.getByTestId("details-view")).getByRole("button", {
      name: "Size",
    });
    await user.click(sizeButton);
    expect(
      screen.getByTestId("details-view").querySelector('[aria-sort="ascending"]'),
    ).toBeTruthy();
    await user.click(sizeButton);
    expect(
      screen.getByTestId("details-view").querySelector('[aria-sort="descending"]'),
    ).toBeTruthy();

    // Select a row with click; Ctrl+click toggles a second row.
    await user.click(screen.getByText("notes.txt"));
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");
    fireEvent.click(screen.getByText("archive.zip"), { ctrlKey: true });
    expect(screen.getByTestId("status-summary")).toHaveTextContent("2 selected");
    fireEvent.click(screen.getByText("archive.zip"), { ctrlKey: true });
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");
  });

  it("supports editable path mode with validation, suggestions, navigation and Esc", async () => {
    const user = userEvent.setup();
    await openDocuments();

    await user.click(screen.getByRole("button", { name: /Edit path/i }));
    const input = await screen.findByTestId("address-input");
    expect(input).toHaveFocus();
    expect(input).toHaveValue(useBrowserStore.getState().tabs[0]?.location.path);

    // Invalid path shows inline validation and stays in edit mode.
    fireEvent.change(input, { target: { value: "/definitely/not/a/folder" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    const error = await screen.findByTestId("address-error");
    expect(error).toHaveTextContent(/could not be found/i);
    expect(screen.getByTestId("address-input")).toBeInTheDocument();

    // Valid path with tilde expands and navigates.
    fireEvent.change(screen.getByTestId("address-input"), { target: { value: "~/Downloads" } });
    fireEvent.submit(screen.getByTestId("address-input").closest("form") as HTMLFormElement);
    await waitFor(() => expect(screen.queryByTestId("address-input")).not.toBeInTheDocument());
    expect(await screen.findByText("sample.zip")).toBeInTheDocument();
    const tab = useBrowserStore.getState().tabs[0];
    expect(tab?.location.path.endsWith("/Downloads")).toBe(true);

    // Suggestions list appears while editing.
    await user.click(screen.getByRole("button", { name: /Edit path/i }));
    await screen.findByTestId("address-input");
    expect(await screen.findByTestId("address-suggestions")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("address-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("address-input")).not.toBeInTheDocument());
    expect(screen.getByTestId("address-bar")).toBeInTheDocument();

    // Ctrl+L opens edit mode and Esc cancels.
    fireEvent.keyDown(window, { key: "l", ctrlKey: true });
    await screen.findByTestId("address-input");
    fireEvent.keyDown(screen.getByTestId("address-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("address-input")).not.toBeInTheDocument());
  });

  it("opens an empty folder state and a hidden-only folder state", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await user.dblClick(screen.getByText("Projects"));
    await screen.findByText("plan.md");
    await user.click(screen.getByText("notes.txt"));
    // Create navigation to the empty folder via breadcrumb + row click.
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    const back = screen.getByRole("button", { name: "Back" });
    await user.click(back);
    await screen.findByText("Projects");
    // Navigate to hidden-only folder via the browser store (mock fixture).
    const state = useBrowserStore.getState();
    const tabId = state.activeTabId;
    const home = state.home;
    if (!tabId) throw new Error("no tab");
    await state.navigate(tabId, localLocation(`${home}/Documents/.hidden-only`), {
      recordRecent: false,
    });
    expect(await screen.findByTestId("folder-empty")).toHaveTextContent(/Only hidden items/i);
    await user.click(screen.getByRole("button", { name: "Show hidden items" }));
    expect(await screen.findByText(".hidden.txt")).toBeInTheDocument();

    // Empty folder (no entries at all).
    const emptyTab = useBrowserStore.getState().activeTabId;
    if (!emptyTab) throw new Error("no tab");
    await useBrowserStore
      .getState()
      .navigate(emptyTab, localLocation(`${home}/Documents/Projects/Empty Folder`), {
        recordRecent: false,
      });
    expect(await screen.findByTestId("folder-empty")).toHaveTextContent(/This folder is empty/i);
  });

  it("manages tabs with new tab, switching, closing, reopening and keyboard shortcuts", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const tabsBefore = useBrowserStore.getState().tabs.length;

    await user.click(screen.getByTestId("new-tab-button"));
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(tabsBefore + 1));
    await screen.findByTestId("home-hub");
    expect(document.querySelectorAll("[data-window-tab]")).toHaveLength(tabsBefore + 1);

    // Switch back to the Documents tab by clicking its tab.
    const firstTab = document.querySelector<HTMLButtonElement>("[data-window-tab]");
    if (!firstTab) throw new Error("no tab");
    await user.click(firstTab);
    await screen.findByTestId("details-view");
    await screen.findByText("Projects");

    // Ctrl+W closes the active tab, Ctrl+Shift+T reopens it.
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(tabsBefore));
    fireEvent.keyDown(window, { key: "t", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(tabsBefore + 1));

    // Duplicate via context menu on the tab.
    const firstTabAgain = document.querySelector<HTMLButtonElement>("[data-window-tab]");
    if (!firstTabAgain) throw new Error("no tab");
    fireEvent.contextMenu(firstTabAgain);
    const duplicate = await screen.findByRole("menuitem", { name: "Duplicate Tab" });
    await user.click(duplicate);
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(tabsBefore + 2));
  });

  it("opens the row context menu, pins/unpins favorites and copies a path", async () => {
    const user = userEvent.setup();
    await openDocuments();

    fireEvent.contextMenu(screen.getByText("Projects"));
    const pin = await screen.findByRole("menuitem", { name: "Pin to Favorites" });
    // Phase 6 lifecycle items are enabled for local items.
    expect(screen.getByTestId("context-rename")).toBeInTheDocument();
    expect(screen.getByTestId("context-duplicate")).toBeInTheDocument();
    expect(screen.getByTestId("context-get-info")).toBeInTheDocument();
    expect(screen.queryByText(/New Folder \(Phase 6\)/)).not.toBeInTheDocument();
    await user.click(pin);
    await waitFor(() =>
      expect(useBrowserStore.getState().favorites.map((f) => f.name)).toEqual(["Projects"]),
    );
    expect(await screen.findByTestId("favorite-Projects")).toBeInTheDocument();

    // Select a row and copy its path (owner request: stays quiet, no toast).
    await user.click(screen.getByText("notes.txt"));
    await user.click(screen.getByRole("button", { name: "Copy path" }));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(0));

    // Right-click again -> Unpin.
    fireEvent.contextMenu(within(screen.getByTestId("details-view")).getByText("Projects"));
    const unpin = await screen.findByRole("menuitem", { name: "Unpin from Favorites" });
    await user.click(unpin);
    await waitFor(() => expect(useBrowserStore.getState().favorites).toEqual([]));
  });

  it("opens the item context menu from the keyboard and edits the path with Ctrl+Shift+G", async () => {
    await openDocuments();
    await userEvent.click(screen.getByText("notes.txt"));
    const grid = screen.getByTestId("details-view");
    grid.focus();
    fireEvent.keyDown(grid, { key: "F10", shiftKey: true });
    const itemMenu = await screen.findByTestId("item-context-menu");
    expect(itemMenu).toHaveTextContent("Open");
    expect(itemMenu).toHaveTextContent("Pin to Favorites");

    // Menu key opens the background menu when nothing is selected.
    fireEvent.keyDown(grid, { key: "Escape" });
    fireEvent.keyDown(grid, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    fireEvent.keyDown(grid, { key: "ContextMenu" });
    expect(await screen.findByRole("menuitem", { name: /Refresh/ })).toBeInTheDocument();
    fireEvent.keyDown(grid, { key: "Escape" });

    // Ctrl+Shift+G enters editable path mode from the keyboard.
    fireEvent.keyDown(window, { key: "g", ctrlKey: true, shiftKey: true });
    await screen.findByTestId("address-input");
  });

  it("opens background context menu with refresh and phase 6 create entries", async () => {
    const user = userEvent.setup();
    await openDocuments();
    fireEvent.contextMenu(screen.getByTestId("details-view"));
    expect(await screen.findByRole("menuitem", { name: /Refresh/ })).toBeInTheDocument();
    expect(screen.getByTestId("context-new-submenu")).toBeInTheDocument();
    expect(screen.getByTestId("context-background-get-info")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Select All/ })).toBeInTheDocument();
    expect(screen.queryByText(/New Folder \(Phase 6\)/)).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
  });

  it("opens files, shows recents in Home and the Recents page, reveals files", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await user.dblClick(screen.getByText("notes.txt"));
    await waitFor(() =>
      expect(
        useBrowserStore
          .getState()
          .recents.some((item) => item.kind === "file" && item.name === "notes.txt"),
      ).toBe(true),
    );

    // Home hub shows the recent file and a Show in folder action.
    const sidebar = screen.getByTestId("sidebar");
    await user.click(within(sidebar).getByRole("button", { name: "Home" }));
    await screen.findByTestId("home-hub");
    const recentRow = await within(screen.getByTestId("home-hub")).findByTestId("recent-file-row");
    expect(recentRow).toHaveTextContent("notes.txt");
    // Standard folder tiles navigate.
    await user.click(screen.getByTestId("home-folder-downloads"));
    await screen.findByTestId("details-view");
    expect(await screen.findByText("sample.zip")).toBeInTheDocument();

    // Recents view lists files and folders; remove file then clear all.
    await user.click(within(sidebar).getByRole("button", { name: /Recents/i }));
    await screen.findByTestId("recents-view");
    expect(
      within(screen.getByTestId("recents-view")).getAllByTestId("recent-folder-row").length,
    ).toBeGreaterThan(0);
    expect(
      within(screen.getByTestId("recents-view")).getAllByTestId("recent-file-row").length,
    ).toBeGreaterThan(0);
    await user.click(
      within(screen.getByTestId("recents-view")).getByRole("button", { name: "Clear all" }),
    );
    await user.click(
      within(screen.getByTestId("recents-view")).getByTestId("recents-clear-confirm"),
    );
    await waitFor(() => expect(useBrowserStore.getState().recents).toEqual([]));
    expect(screen.getByTestId("recents-view")).toHaveTextContent(/No recent files yet/i);
  });

  it("shows actionable error state for a missing folder and recovers with Go Up", async () => {
    await renderApp();
    const state = useBrowserStore.getState();
    const tabId = state.activeTabId;
    if (!tabId) throw new Error("no tab");
    await state.navigate(tabId, localLocation(`${state.home}/missing-folder`), {
      recordRecent: false,
    });
    const errorState = await screen.findByTestId("folder-error");
    expect(errorState).toHaveTextContent(/Folder not found/i);
    expect(within(errorState).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(
      within(errorState).getByRole("button", { name: /Enclosing Folder/i }),
    ).toBeInTheDocument();
    expect(within(errorState).getByRole("button", { name: "Copy details" })).toBeInTheDocument();
    // Go Up recovers to the home folder (parent exists).
    await userEvent.click(within(errorState).getByRole("button", { name: /Enclosing Folder/i }));
    await screen.findByTestId("details-view");
    expect(screen.queryByTestId("folder-error")).not.toBeInTheDocument();
  });

  it("toggles the bottom path bar and navigation tree from settings", async () => {
    const user = userEvent.setup();
    await openDocuments();
    expect(screen.queryByTestId("path-bar")).not.toBeInTheDocument();
    await useSettingsStore.getState().mutate((current) => ({
      ...current,
      sidebar: { ...current.sidebar, pathBarEnabled: true, navigationTree: true },
    }));
    const pathBar = await screen.findByTestId("path-bar");
    expect(pathBar).toHaveTextContent("Documents");
    // Clicking an earlier path-bar segment navigates there.
    await user.click(within(pathBar).getByRole("button", { name: "home" }));
    await waitFor(() =>
      expect(screen.getByTestId("address-bar")).not.toHaveTextContent("Documents"),
    );

    // Navigate back to Documents: the tree auto-expands and marks the current node.
    await useBrowserStore
      .getState()
      .reverseNavigate(useBrowserStore.getState().activeTabId ?? "", "back");
    const tree = await screen.findByRole("tree", { name: "Folder tree" });
    await waitFor(() => expect(within(tree).getAllByRole("treeitem").length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(within(tree).getByRole("treeitem", { selected: true })).toHaveTextContent("Documents"),
    );
  });

  it("refreshes a folder silently on watcher events while keeping selection", async () => {
    await openDocuments();
    const user = userEvent.setup();
    await user.click(screen.getByText("notes.txt"));
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");
    const state = useBrowserStore.getState();
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    if (!tab) throw new Error("tab missing");
    state.handleDirectoryChanged({ location: tab.location, kind: "modified", paths: [] });
    await waitFor(() =>
      expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected"),
    );
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
  });

  it("shows selection summaries with sizes and supports keyboard navigation in the grid", async () => {
    await openDocuments();
    const grid = screen.getByTestId("details-view");
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    await waitFor(() =>
      expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected"),
    );
    fireEvent.keyDown(grid, { key: "a", ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId("status-summary")).toHaveTextContent(/selected/));
    fireEvent.keyDown(grid, { key: "Escape" });
    await waitFor(() =>
      expect(screen.getByTestId("status-summary")).not.toHaveTextContent("selected"),
    );
  });

  it("offers developer path-copy variants and folder structure in right-click menus", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      await openDocuments();
      const projects = screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]");
      if (!projects) throw new Error("Projects row missing");
      fireEvent.contextMenu(projects);
      await screen.findByTestId("item-context-menu");
      const copyAs = await screen.findByTestId("context-copy-path-as");
      fireEvent.click(copyAs);
      await waitFor(() => expect(copyAs).toHaveAttribute("aria-expanded", "true"));
      await user.click(await screen.findByTestId("context-copy-relative-path"));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("Projects"));

      fireEvent.contextMenu(projects);
      await screen.findByTestId("item-context-menu");
      writeText.mockClear();
      await user.click(await screen.findByTestId("context-copy-folder-structure"));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      const tree = String(writeText.mock.calls[0]?.[0] ?? "");
      expect(tree).toContain("Projects/");
      expect(tree).toContain("plan.md");
      expect(tree).toContain("Empty Folder/");

      fireEvent.contextMenu(screen.getByTestId("details-view"));
      await screen.findByTestId("context-background-copy-path-as");
      const backgroundCopyAs = screen.getByTestId("context-background-copy-path-as");
      fireEvent.click(backgroundCopyAs);
      await waitFor(() => expect(backgroundCopyAs).toHaveAttribute("aria-expanded", "true"));
      writeText.mockClear();
      await user.click(await screen.findByTestId("context-background-copy-unix-path"));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("/home/mock/Documents"));
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });
});
