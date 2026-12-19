// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { mockSetSearchDelay, resetMockState } from "@/lib/ipc/mock";
import { mockCreatePath, mockFsHome } from "@/lib/ipc/mock_fs";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { resetOperationsState } from "@/stores/operations";
import { resetPreviewState } from "@/stores/preview";
import { resetRenameState } from "@/stores/rename";
import { resetResourceState } from "@/stores/resources";
import { useSearchStore } from "@/stores/search";
import { useSettingsStore } from "@/stores/settings";
import { resetTagsState } from "@/stores/tags";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  resetMockState();
  resetBrowserRuntimeState();
  resetResourceState();
  resetClipboardState();
  resetDragRuntimeState();
  resetOperationsState();
  resetRenameState();
  resetTagsState();
  resetPreviewState();
  useSearchStore.getState().reset();
  mockSetSearchDelay(0);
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
    viewOptionsOpen: false,
    activeRegion: "content",
    addressEditing: false,
    addressEditNonce: 0,
    tagEditorPaths: null,
    getInfoPaths: null,
    openWithPath: null,
    smartFolderEditor: null,
    searchFocusNonce: 0,
  });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
}

async function renderApp() {
  render(<App />);
  await screen.findByTestId("home-hub");
  await waitFor(() => expect(useSearchStore.getState().indexStatus).not.toBeNull());
}

async function openDocuments() {
  const sidebar = screen.getByTestId("sidebar");
  await userEvent.click(within(sidebar).getByRole("button", { name: "Documents" }));
  await screen.findByTestId("details-view");
  await screen.findByText("Projects");
}

async function runSearch(query: string) {
  const input = screen.getByTestId("search-input");
  fireEvent.change(input, { target: { value: query } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByTestId("search-view");
}

async function waitForRows() {
  await waitFor(() => {
    expect(screen.getAllByTestId("search-result-row").length).toBeGreaterThan(0);
  });
}

describe("Phase 8 search, Smart Folders, Gallery and settings", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("searches the indexed home scope with tokens, chips, filter builder, Show in Folder and Back", async () => {
    await renderApp();
    await runSearch("notes");
    await waitForRows();
    const view = screen.getByTestId("search-view");
    expect(within(view).getByTestId("search-heading")).toHaveTextContent("Search: notes");
    expect(within(view).getByTestId("search-source")).toHaveTextContent("Indexed");
    expect(within(view).getByTestId("search-result-count")).toHaveTextContent(/\d+ results?/);
    expect(within(view).getAllByTestId("search-result-row").length).toBeGreaterThanOrEqual(1);
    // Highlighted match exists.
    expect(within(view).getAllByTestId("search-highlight").length).toBeGreaterThan(0);

    // Filter chips and the Add filter builder stay in sync with the query.
    const chip = within(view).getAllByTestId("search-filter-chip")[0]!;
    expect(chip).toHaveTextContent("notes");
    await userEvent.click(within(view).getByTestId("search-add-filter"));
    const builder = within(view).getByTestId("search-filter-builder");
    fireEvent.change(within(builder).getByTestId("filter-field"), {
      target: { value: "tag" },
    });
    fireEvent.change(within(builder).getByTestId("filter-value"), {
      target: { value: "Personal" },
    });
    await userEvent.click(within(builder).getByTestId("filter-apply"));
    await waitFor(() =>
      expect(
        useBrowserStore
          .getState()
          .tabs.find((tab) => tab.id === useBrowserStore.getState().activeTabId)?.location.path,
      ).toContain("tag:Personal"),
    );
    await waitForRows();
    const titles = within(screen.getByTestId("search-view"))
      .getAllByTestId("search-result-row")
      .map((row) => row.textContent ?? "");
    expect(titles.some((text) => text.includes("notes.txt"))).toBe(true);

    // Select a result and reveal it in its real parent folder.
    const row = within(screen.getByTestId("search-view"))
      .getAllByTestId("search-result-row")
      .find((item) => item.textContent?.includes("notes.txt"))!;
    fireEvent.mouseDown(row, { button: 0 });
    await userEvent.click(screen.getByTestId("search-show-in-folder"));
    await screen.findByTestId("details-view");
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    // Back returns to the search tab with results restored.
    const browser = useBrowserStore.getState();
    await browser.reverseNavigate(useBrowserStore.getState().activeTabId!, "back");
    await screen.findByTestId("search-view");
    await waitForRows();
    expect(screen.getByTestId("search-heading")).toHaveTextContent("Search: notes tag:Personal");

    // Esc closes the search and returns to the previous location.
    const input = screen.getByTestId("search-input");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("search-view")).not.toBeInTheDocument());
  });

  it("validates queries, cancels live searches and keeps content search opt-in", async () => {
    await renderApp();
    const input = screen.getByTestId("search-input");

    // Invalid token feedback without starting a search.
    fireEvent.change(input, { target: { value: "bogus:value" } });
    expect(await screen.findByTestId("search-error")).toHaveTextContent(/Unknown filter/i);
    expect(screen.queryByTestId("search-view")).not.toBeInTheDocument();

    // Content search is off by default.
    fireEvent.change(input, { target: { value: "content:budget" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByTestId("search-view");
    await screen.findByTestId("search-no-results");

    // Opt in via Settings → Search.
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Search" }));
    await screen.findByTestId("settings-search-panel");
    const contentSwitch = within(dialog).getByRole("switch", {
      name: /Index file contents/i,
    });
    await userEvent.click(contentSwitch);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.search.contentIndexing).toBe(true),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    // Live search outside the indexed home folder with progress + cancel.
    const browser = useBrowserStore.getState();
    const tabId = browser.activeTabId!;
    mockSetSearchDelay(60);
    await browser.navigate(
      tabId,
      {
        provider: "search",
        path: JSON.stringify({
          q: "content:budget",
          scopeKind: "custom",
          roots: [{ path: `/outside-root-${Date.now()}`, recursive: true }],
          allIndexed: false,
          matchMode: "all",
        }),
        display: "Search",
      },
      { recordRecent: false, recordSearch: false },
    );
    await screen.findByTestId("search-view");
    // Empty live root yields a warning/no results state.
    await waitFor(() =>
      expect(
        screen.queryByTestId("search-progress") ?? screen.getByTestId("search-no-results"),
      ).toBeTruthy(),
    );

    // Indexed content search now finds the mock report content.
    const home = mockFsHome();
    await browser.navigate(
      tabId,
      {
        provider: "search",
        path: JSON.stringify({
          q: "content:budget",
          scopeKind: "custom",
          roots: [{ path: home, recursive: true }],
          allIndexed: false,
          matchMode: "all",
        }),
        display: "Search",
      },
      { recordRecent: false, recordSearch: false },
    );
    await waitForRows();
    const rows = screen.getAllByTestId("search-result-row");
    expect(rows.some((row) => row.textContent?.includes("report.pdf"))).toBe(true);
    expect(
      rows.some(
        (row) =>
          row.getAttribute("data-testid") === "search-snippet" ||
          row.querySelector('[data-testid="search-snippet"]'),
      ),
    ).toBe(true);
  });

  it("creates, edits, saves and live-updates Smart Folders from the sidebar", async () => {
    await renderApp();
    await openDocuments();
    await runSearch("tag:Personal");
    await waitForRows();
    await userEvent.click(screen.getByTestId("search-save"));
    const dialog = await screen.findByTestId("smart-folder-dialog");
    const nameInput = within(dialog).getByTestId("smart-name");
    expect(nameInput).toHaveValue("tag:Personal");
    fireEvent.change(nameInput, { target: { value: "Personal notes" } });
    await userEvent.click(within(dialog).getByTestId("smart-save"));
    await waitFor(() =>
      expect(screen.queryByTestId("smart-folder-dialog")).not.toBeInTheDocument(),
    );

    const folder = useSearchStore.getState().smartFolders[0]!;
    expect(folder.name).toBe("Personal notes");
    const sidebarSmart = await screen.findByTestId(`sidebar-smart-folder-${folder.id}`);
    await userEvent.click(sidebarSmart);
    await screen.findByTestId("search-view");
    await waitForRows();
    expect(screen.getByTestId("search-heading")).toHaveTextContent("Personal notes");
    expect(
      screen
        .getAllByTestId("search-result-row")
        .some((row) => row.textContent?.includes("notes.txt")),
    ).toBe(true);
    expect(screen.getByTestId("smart-last-updated")).toBeInTheDocument();

    // Edit criteria to images and observe live updates when the mock FS changes.
    await userEvent.click(screen.getByTestId("search-edit-smart-folder"));
    const editDialog = await screen.findByTestId("smart-folder-dialog");
    fireEvent.change(within(editDialog).getByTestId("smart-query"), {
      target: { value: "kind:image" },
    });
    await userEvent.click(within(editDialog).getByTestId("smart-save"));
    await waitFor(() =>
      expect(screen.queryByTestId("smart-folder-dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("search-result-row")
          .some((row) => row.textContent?.includes("photo2.png")),
      ).toBe(true),
    );

    // Live update: adding a matching image in the Smart Folder scope refreshes results.
    const docsPath = `${mockFsHome()}/Documents/fresh-photo.png`;
    mockCreatePath(docsPath, "file");
    await waitFor(
      () =>
        expect(
          screen
            .getAllByTestId("search-result-row")
            .some((row) => row.textContent?.includes("fresh-photo.png")),
        ).toBe(true),
      { timeout: 4000 },
    );

    // Duplicate, pin toggle and delete from the sidebar context menu.
    const row = screen.getByTestId(`smart-folder-row-${folder.id}`);
    fireEvent.contextMenu(row);
    await userEvent.click(await screen.findByTestId(`smart-folder-duplicate-${folder.id}`));
    await waitFor(() => expect(useSearchStore.getState().smartFolders.length).toBe(2));
    const copy = useSearchStore.getState().smartFolders.find((item) => item.id !== folder.id)!;
    const copyRow = await screen.findByTestId(`smart-folder-row-${copy.id}`);
    fireEvent.contextMenu(copyRow);
    await userEvent.click(await screen.findByTestId(`smart-folder-pin-${copy.id}`));
    await waitFor(() =>
      expect(
        useSearchStore.getState().smartFolders.find((item) => item.id === copy.id)?.pinned,
      ).toBe(false),
    );
    expect(screen.queryByTestId(`smart-folder-row-${copy.id}`)).not.toBeInTheDocument();
  });

  it("renders the Gallery hub timeline, filters sources, adds folders, rotates and opens Quick Look", async () => {
    await renderApp();
    await userEvent.click(screen.getByTestId("sidebar-gallery"));
    await screen.findByTestId("gallery-hub");
    await waitFor(() => expect(screen.getAllByTestId("gallery-card").length).toBeGreaterThan(0));
    expect(screen.getAllByTestId("gallery-bucket-header").length).toBeGreaterThan(0);
    const initialNames = screen
      .getAllByTestId("gallery-card")
      .map((card) => card.textContent ?? "");
    expect(initialNames.some((text) => text.includes("photo1.jpg"))).toBe(true);

    // Add Documents as a gallery source.
    await userEvent.click(screen.getByTestId("gallery-manage-toggle"));
    const manage = await screen.findByTestId("gallery-manage");
    fireEvent.change(within(manage).getByTestId("gallery-add-path"), {
      target: { value: `${mockFsHome()}/Documents` },
    });
    await userEvent.click(within(manage).getByTestId("gallery-add-button"));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("gallery-card")
          .some((card) => card.textContent?.includes("clip.mp4")),
      ).toBe(true),
    );

    // Filter by a single source.
    const sources = await waitFor(() => {
      const list = useSearchStore.getState().gallerySources;
      expect(list.length).toBeGreaterThanOrEqual(2);
      return list;
    });
    const documentsIndex = sources.findIndex((source) => source.path.endsWith("Documents"));
    await userEvent.click(screen.getByTestId(`gallery-filter-source-${documentsIndex}`));
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("gallery-card")
          .every(
            (card) =>
              card.textContent?.includes("clip.mp4") || card.textContent?.includes("photo2.png"),
          ),
      ).toBe(true),
    );

    // Select a card and open Quick Look.
    const card = screen
      .getAllByTestId("gallery-card")
      .find((item) => item.textContent?.includes("photo2.png"))!;
    fireEvent.mouseDown(card, { button: 0 });
    await userEvent.click(screen.getByTestId("gallery-quicklook"));
    await screen.findByTestId("quicklook");
    await waitFor(() =>
      expect(screen.getByTestId("quicklook-panel")).toHaveTextContent("photo2.png"),
    );
    await userEvent.click(screen.getByTestId("quicklook-close"));

    // Show in Folder reveals the real file in Documents.
    await userEvent.click(screen.getByTestId("gallery-show-in-folder"));
    await screen.findByTestId("details-view");
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    // Empty filtered state for Recent (mock fixtures are older than 30 days).
    const browser = useBrowserStore.getState();
    await browser.navigate(
      useBrowserStore.getState().activeTabId!,
      { provider: "gallery", path: JSON.stringify({ recentOnly: true }), display: "Gallery" },
      { recordRecent: false, recordSearch: false },
    );
    await screen.findByTestId("gallery-hub");
    await waitFor(() => expect(screen.getByTestId("gallery-empty")).toBeInTheDocument());
  });

  it("provides index settings: pause/resume, rebuild, clear, exclusions and recent privacy", async () => {
    await renderApp();
    await openDocuments();
    // Create a recent search entry by running a search.
    await runSearch("plan");
    await waitForRows();
    await waitFor(() => expect(useSearchStore.getState().recentSearches.length).toBeGreaterThan(0));

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Search" }));
    const panel = await screen.findByTestId("settings-search-panel");
    expect(within(panel).getByTestId("settings-index-stats")).toHaveTextContent(/\d/);
    expect(within(panel).getAllByTestId("settings-index-location-row").length).toBeGreaterThan(0);

    // Pause/resume.
    await userEvent.click(within(panel).getByTestId("settings-index-pause"));
    await waitFor(() => expect(useSearchStore.getState().indexStatus?.paused).toBe(true));
    await userEvent.click(within(panel).getByTestId("settings-index-pause"));
    await waitFor(() => expect(useSearchStore.getState().indexStatus?.paused).toBe(false));

    // Exclusion patterns.
    fireEvent.change(within(panel).getByTestId("settings-exclusion-input"), {
      target: { value: "*.bak" },
    });
    await userEvent.click(within(panel).getByTestId("settings-exclusion-add"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.search.exclusionPatterns).toContain("*.bak"),
    );

    // Clear index with confirmation.
    await userEvent.click(within(panel).getByTestId("settings-index-clear"));
    await userEvent.click(await screen.findByTestId("settings-index-clear-confirm"));
    await waitFor(() => expect(useSearchStore.getState().indexStatus?.fileCount).toBe(0));

    // Rebuild restores the indexed rows.
    await userEvent.click(within(panel).getByTestId("settings-index-rebuild"));
    await userEvent.click(await screen.findByTestId("settings-index-rebuild-confirm"));
    await waitFor(() =>
      expect(useSearchStore.getState().indexStatus?.fileCount).toBeGreaterThan(0),
    );

    // Clear recent searches and recents tracking.
    await userEvent.click(within(panel).getByTestId("settings-clear-recent-searches"));
    await waitFor(() => expect(useSearchStore.getState().recentSearches).toEqual([]));
    const trackSwitch = within(panel).getByRole("switch", {
      name: /Track recent files and folders/i,
    });
    await userEvent.click(trackSwitch);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.recents.trackRecentFiles).toBe(false),
    );

    // Add an index location via path input (mock folder).
    fireEvent.change(within(panel).getByTestId("settings-index-add-path"), {
      target: { value: `${mockFsHome()}/Downloads` },
    });
    await userEvent.click(within(panel).getByTestId("settings-index-add-button"));
    await waitFor(() =>
      expect(
        useSearchStore
          .getState()
          .indexStatus?.locations.some((location) => location.path.endsWith("Downloads")),
      ).toBe(true),
    );
  });

  it("Home v2 and Recents show tags, storage, Quick Look and respect recents privacy", async () => {
    await renderApp();
    // Tags quick access and storage summary.
    expect(screen.getByTestId("home-tags")).toHaveTextContent("Red");
    expect(screen.getByTestId("home-storage")).toBeInTheDocument();
    expect(screen.getByTestId("home-index-summary")).toBeInTheDocument();

    // Open a file -> recorded in recents, visible on Home with Quick Look.
    await openDocuments();
    await userEvent.dblClick(screen.getByText("notes.txt"));
    await waitFor(() =>
      expect(useBrowserStore.getState().recents.some((item) => item.name === "notes.txt")).toBe(
        true,
      ),
    );
    const sidebar = screen.getByTestId("sidebar");
    await userEvent.click(within(sidebar).getByRole("button", { name: "Home" }));
    await screen.findByTestId("home-hub");
    const row = (await screen.findAllByTestId("recent-file-row")).find((item) =>
      item.textContent?.includes("notes.txt"),
    )!;
    await userEvent.click(within(row).getByTestId("home-recent-quicklook"));
    await screen.findByTestId("quicklook");
    await waitFor(() =>
      expect(screen.getByTestId("quicklook-panel")).toHaveTextContent("notes.txt"),
    );
    await userEvent.click(screen.getByTestId("quicklook-close"));

    // Clear recents requires confirmation.
    await userEvent.click(screen.getByTestId("home-clear-recents"));
    await userEvent.click(await screen.findByTestId("home-clear-confirm"));
    await waitFor(() => expect(useBrowserStore.getState().recents).toEqual([]));

    // Disable recents tracking in Settings; opening a file no longer records it.
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Search" }));
    const panel = await screen.findByTestId("settings-search-panel");
    await userEvent.click(
      within(panel).getByRole("switch", { name: /Track recent files and folders/i }),
    );
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.recents.trackRecentFiles).toBe(false),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    await openDocuments();
    await userEvent.dblClick(screen.getByText("notes.txt"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(useBrowserStore.getState().recents.length).toBe(0);
  });

  it("focuses the search field with Ctrl+F and offers token/tag suggestions", async () => {
    await renderApp();
    const input = screen.getByTestId("search-input");
    expect(document.activeElement).not.toBe(input);
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    await waitFor(() => expect(input).toHaveFocus());
    // Field suggestions while typing a token prefix.
    fireEvent.change(input, { target: { value: "ki" } });
    const suggestionList = await screen.findByTestId("search-suggestions");
    expect(suggestionList).toHaveTextContent("kind:");
    await userEvent.click(within(suggestionList).getByTestId("search-suggestion"));
    expect(input).toHaveValue("kind:");
    // Value suggestions after the colon, including tag suggestions.
    fireEvent.change(input, { target: { value: "kind:" } });
    const values = await screen.findByTestId("search-suggestions");
    expect(values).toHaveTextContent("kind:image");
    await userEvent.click(within(values).getByText("kind:image"));
    expect(input).toHaveValue("kind:image ");
    // Esc clears the field when not on a search tab.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("");
  });

  it("shows live-search progress and supports cancellation", async () => {
    await renderApp();
    mockSetSearchDelay(120);
    const browser = useBrowserStore.getState();
    const tabId = browser.activeTabId!;
    const home = mockFsHome();
    void browser.navigate(
      tabId,
      {
        provider: "search",
        path: JSON.stringify({
          q: "notes",
          scopeKind: "custom",
          roots: [{ path: home, recursive: true }],
          allIndexed: true,
          matchMode: "all",
        }),
        display: "Search",
      },
      { recordRecent: false, recordSearch: false },
    );
    await screen.findByTestId("search-view");
    // Mock indexed search with delay emits progress; cancel stops the request.
    const progress = await screen.findByTestId("search-progress", {}, { timeout: 3000 });
    expect(progress).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("search-cancel"));
    await waitFor(() => expect(screen.queryByTestId("search-progress")).not.toBeInTheDocument());
  });
});
