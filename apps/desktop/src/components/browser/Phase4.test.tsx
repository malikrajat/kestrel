// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { mockGetClipboard, mockSetClipboard, resetMockState } from "@/lib/ipc/mock";
import { mockFsHome } from "@/lib/ipc/mock_fs";
import type { Settings, ViewMode } from "@/lib/ipc/types";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState, useClipboardStore } from "@/stores/clipboard";
import {
  completeExternalDrop,
  resetDragRuntimeState,
  updateExternalDrag,
  useDragStore,
} from "@/stores/drag";
import { resetOperationsState, useOperationsStore } from "@/stores/operations";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  resetMockState();
  resetBrowserRuntimeState();
  resetResourceState();
  resetClipboardState();
  resetDragRuntimeState();
  resetOperationsState();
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

async function mutateSettings(updater: (current: Settings) => Settings) {
  await act(async () => {
    await useSettingsStore.getState().mutate(updater);
  });
}

const realElementFromPoint = document.elementFromPoint;

afterEach(() => {
  vi.restoreAllMocks();
  if (realElementFromPoint) document.elementFromPoint = realElementFromPoint;
  resetDragRuntimeState();
});

describe("Phase 4 selection, keyboard, clipboard and drag-and-drop", () => {
  beforeEach(() => {
    resetAll();
  });

  it("supports range/toggle/invert/none selection, marquee and Back selection restoration", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const grid = screen.getByTestId("details-view");
    const notes = screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!;
    const archive = screen.getByText("archive.zip").closest<HTMLElement>("[data-entry-id]")!;

    await user.click(notes);
    fireEvent.click(archive, { shiftKey: true });
    expect(activeTab().selection.length).toBeGreaterThanOrEqual(2);
    const beforeInvert = [...activeTab().selection];

    // Invert selection via Ctrl+Shift+I.
    fireEvent.keyDown(grid, { key: "i", ctrlKey: true, shiftKey: true });
    const visibleIds = Array.from(grid.querySelectorAll<HTMLElement>("[data-entry-id]")).map(
      (row) => row.dataset.entryId,
    );
    for (const id of beforeInvert) {
      expect(activeTab().selection).not.toContain(id);
    }
    expect(activeTab().selection).toEqual(
      visibleIds.filter((id) => !beforeInvert.includes(id ?? "")),
    );

    // Select none via Escape.
    fireEvent.keyDown(grid, { key: "Escape" });
    expect(activeTab().selection).toEqual([]);

    // Marquee selection in Icons view (mock element rects).
    await setView("icons");
    const icons = await screen.findByTestId("icons-view");
    const cells = Array.from(icons.querySelectorAll<HTMLElement>("[data-entry-id]"));
    cells.forEach((cell, index) => {
      cell.getBoundingClientRect = () =>
        ({
          left: 10 + (index % 4) * 80,
          top: 10 + Math.floor(index / 4) * 90,
          right: 70 + (index % 4) * 80,
          bottom: 80 + Math.floor(index / 4) * 90,
          width: 60,
          height: 70,
          x: 10 + (index % 4) * 80,
          y: 10 + Math.floor(index / 4) * 90,
          toJSON: () => ({}),
        }) as DOMRect;
    });
    fireEvent.pointerDown(icons, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 75, clientY: 85, pointerId: 1 });
    expect(await screen.findByTestId("marquee-selection")).toBeInTheDocument();
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(activeTab().selection).toEqual([cells[0]?.dataset.entryId]);
    expect(screen.queryByTestId("marquee-selection")).not.toBeInTheDocument();

    // Navigate into Projects and Back: selection restores onto the folder.
    await setView("details");
    const details = await screen.findByTestId("details-view");
    const projectsRow = within(details)
      .getByText("Projects")
      .closest<HTMLElement>("[data-entry-id]")!;
    fireEvent.doubleClick(projectsRow);
    await screen
      .findByTestId("address-bar")
      .then((bar) => waitFor(() => expect(bar).toHaveTextContent("Projects")));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    await waitFor(() => {
      expect(activeTab().selection).toContain(`${mockFsHome()}/Documents/Projects`);
      expect(activeTab().selection).toHaveLength(1);
    });
  });

  it("clips files through OS clipboard, dims cut items and pastes via the engine", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const notesText = screen.getByText("notes.txt");
    await user.click(notesText);
    const notesPath = `${mockFsHome()}/Documents/notes.txt`;

    // Copy (Ctrl+C) writes OS clipboard payload.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() => expect(mockGetClipboard().paths).toEqual([notesPath]));
    expect(mockGetClipboard().cut).toBe(false);
    expect(useClipboardStore.getState().mode).toBe("copy");

    // Paste (Ctrl+V) starts a real copy job into the current folder.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    await waitFor(() => {
      const jobs = useOperationsStore.getState().jobs;
      expect(jobs.at(-1)).toMatchObject({
        kind: "copy",
        sources: [notesPath],
        destination: `${mockFsHome()}/Documents`,
      });
    });
    expect(await screen.findAllByText(/Copy 1 item/)).not.toHaveLength(0);

    // Cut (Ctrl+X) marks row dimmed + cut badge, and paste moves/clears cut.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "x", ctrlKey: true });
    await waitFor(() => expect(mockGetClipboard().cut).toBe(true));
    const row = notesText.closest<HTMLElement>("[data-entry-id]")!;
    expect(row).toHaveAttribute("data-cut", "true");
    await waitFor(() => expect(screen.getByTestId("entry-cut-badge")).toBeInTheDocument());

    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    await waitFor(() => {
      const jobs = useOperationsStore.getState().jobs;
      expect(jobs.at(-1)).toMatchObject({ kind: "move", sources: [notesPath] });
      expect(useClipboardStore.getState().mode).toBe(null);
    });
    await waitFor(() => {
      const currentRow = screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!;
      expect(currentRow).not.toHaveAttribute("data-cut");
    });
    expect((await screen.findAllByText(/Move 1 item/)).length).toBeGreaterThan(0);

    // External clipboard adoption (e.g. copied in Explorer) + stale cut clearing.
    await act(async () => {
      mockSetClipboard({
        paths: [`${mockFsHome()}/Documents/Projects`],
        cut: true,
        internal: null,
      });
    });
    await waitFor(() => expect(useClipboardStore.getState().mode).toBe("cut"));
    expect(screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]")).toHaveAttribute(
      "data-cut",
      "true",
    );
    await act(async () => {
      mockSetClipboard({ paths: [], cut: false, internal: null });
    });
    await waitFor(() => expect(useClipboardStore.getState().mode).toBe(null));

    // Context menu enablement: background Paste is disabled without files.
    fireEvent.contextMenu(screen.getByTestId("details-view"));
    const pasteItem = await screen.findByRole("menuitem", { name: "Paste" });
    expect(pasteItem).toHaveAttribute("data-disabled");
    fireEvent.keyDown(document.body, { key: "Escape" });
  });

  it("honors the keymap preset for Enter/Space/F2, copy path, type-ahead cycling and middle-click", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const details = screen.getByTestId("details-view");
    const notesRow = screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!;
    await user.click(notesRow);

    // Windows preset Enter opens the selected file (mock open no-op) without rename editor.
    fireEvent.keyDown(details, { key: "Enter" });
    expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument();

    // F2 opens the real Phase 6 inline rename editor; Esc cancels.
    fireEvent.keyDown(details, { key: "F2" });
    await screen.findByTestId("inline-rename-input");
    fireEvent.keyDown(screen.getByTestId("inline-rename-input"), { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );

    // Switch to macOS-style preset: Enter = rename, Ctrl+Down = open.
    await mutateSettings((current) => ({
      ...current,
      general: { ...current.general, keyboardPreset: "macos-style" },
    }));
    fireEvent.keyDown(details, { key: "Enter" });
    await screen.findByTestId("inline-rename-input");
    fireEvent.keyDown(screen.getByTestId("inline-rename-input"), { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );

    // Space = Quick Look overlay; selection unchanged; Esc closes it.
    const before = activeTab().selection.length;
    fireEvent.keyDown(details, { key: " " });
    expect(await screen.findByTestId("quicklook")).toBeInTheDocument();
    expect(activeTab().selection.length).toBe(before);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    // Copy path shortcut still works, quietly (no completion toast).
    fireEvent.keyDown(details, { key: "c", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(0));

    // Type-ahead with repeated-character cycling in Icons view.
    await setView("icons");
    const icons = await screen.findByTestId("icons-view");
    icons.focus();
    fireEvent.keyDown(icons, { key: "p" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/Projects$/));
    fireEvent.keyDown(icons, { key: "p" });
    await waitFor(() => expect(activeTab().activeId).toMatch(/photo2\.png$/));

    // Middle-click folder opens a new tab; mouse back/forward buttons navigate.
    const projectsRow = screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]")!;
    const tabsBefore = useBrowserStore.getState().tabs.length;
    fireEvent(
      projectsRow,
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(tabsBefore + 1));
    expect(useBrowserStore.getState().activeTabId).toBe(
      useBrowserStore.getState().tabs[tabsBefore]?.id,
    );
  });

  it("navigates with mouse back/forward buttons and Shift+wheel/trackpad horizontal scrolling in Columns/List", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await user.dblClick(screen.getByText("Projects"));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));

    fireEvent.mouseUp(window, { button: 3 });
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    fireEvent.mouseUp(window, { button: 4 });
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByText("Projects");

    await setView("columns");
    const columns = await screen.findByTestId("columns-view");
    columns.scrollLeft = 0;
    fireEvent.wheel(columns, { deltaY: 120, shiftKey: true });
    expect(columns.scrollLeft).toBe(120);

    // Trackpad two-finger horizontal swipe (deltaX, no Shift) over a nested
    // column list must still scroll the outer column stack.
    columns.scrollLeft = 0;
    const innerColumn = screen.getByTestId("columns-current");
    fireEvent.wheel(innerColumn, { deltaX: 80, deltaY: 4 });
    expect(columns.scrollLeft).toBe(80);
    // Vertical-dominant gestures stay with the inner column list.
    fireEvent.wheel(innerColumn, { deltaX: 16, deltaY: 120 });
    expect(columns.scrollLeft).toBe(80);

    await setView("list");
    const list = await screen.findByTestId("list-view");
    list.scrollLeft = 0;
    fireEvent.wheel(list, { deltaY: 90, shiftKey: true });
    expect(list.scrollLeft).toBe(90);
  });

  it("keeps Columns view hierarchy synchronized, selects the child on Back and avoids duplicate history", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await setView("columns");
    const columns = await screen.findByTestId("columns-view");
    await waitFor(() => expect(within(columns).getByText("Projects")).toBeInTheDocument());

    await user.click(within(columns).getByText("Projects"));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    const columnsView = await screen.findByTestId("columns-view");
    await waitFor(() => {
      expect(
        columnsView.querySelector(`[data-column-path="${mockFsHome()}/Documents"]`),
      ).toBeInTheDocument();
      expect(screen.getByTestId("columns-current")).toHaveAttribute(
        "data-column-path",
        `${mockFsHome()}/Documents/Projects`,
      );
    });
    expect(columnsView.querySelector("[data-drop-kind='column']")).toBeInTheDocument();

    const tabAfterNav = activeTab();
    const historyLength = tabAfterNav.history.length;
    // Clicking the active breadcrumb must not push a duplicate history entry.
    const crumbs = screen.getByTestId("address-bar");
    const activeCrumb = within(crumbs)
      .getAllByRole("button")
      .find((button) => button.textContent?.includes("Projects"));
    if (activeCrumb) await user.click(activeCrumb);
    expect(activeTab().history.length).toBe(historyLength);

    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    await waitFor(() => {
      expect(activeTab().selection).toContain(`${mockFsHome()}/Documents/Projects`);
    });
    const columnsAfterBack = screen.getByTestId("columns-view");
    const selectedRow = Array.from(
      columnsAfterBack.querySelectorAll<HTMLElement>("[data-entry-id]"),
    ).find((element) => element.textContent?.includes("Projects"));
    expect(selectedRow).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByTestId("address-bar").querySelector('[data-drop-kind="breadcrumb"]'),
    ).toBeInTheDocument();
    // Forward restores the column hierarchy.
    await user.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    await waitFor(() => expect(screen.getByTestId("columns-current")).toHaveTextContent("plan.md"));
  });

  it("drags items onto folders, handles right-drag menu, invalid drops, tabs, favorites and Trash", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const home = mockFsHome();
    const rowFor = (name: string) =>
      screen.getByText(name).closest<HTMLElement>("[data-entry-id]")!;
    const waitLastJobCompleted = () =>
      waitFor(() => expect(useOperationsStore.getState().jobs.at(-1)?.status).toBe("completed"));

    const mockPoint = (element: Element | null) => {
      document.elementFromPoint = vi.fn(
        () => element,
      ) as unknown as typeof document.elementFromPoint;
    };

    const startDrag = async (target: Element | null, button = 0, sourceRow: HTMLElement) => {
      const row = sourceRow.getBoundingClientRect();
      fireEvent.pointerDown(sourceRow, {
        button,
        pointerId: 1,
        clientX: row.left + 4,
        clientY: row.top + 4,
      });
      mockPoint(target);
      fireEvent.pointerMove(window, {
        pointerId: 1,
        button,
        clientX: row.left + 40,
        clientY: row.top + 40,
      });
      await waitFor(() => expect(screen.getByTestId("drag-preview")).toBeInTheDocument());
    };

    // Left drag photo2.png onto Projects folder -> real move completes.
    const photoRow = rowFor("photo2.png");
    const projectsRow = rowFor("Projects");
    await user.click(photoRow);
    await startDrag(projectsRow, 0, photoRow);
    await waitFor(() => expect(projectsRow).toHaveAttribute("data-drop-active", "true"));
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    await waitFor(() => {
      expect(useOperationsStore.getState().jobs.at(-1)).toMatchObject({
        kind: "move",
        sources: [`${home}/Documents/photo2.png`],
        destination: projectsRow.dataset.dropPath,
      });
    });
    await waitLastJobCompleted();
    await waitFor(() => expect(screen.queryByText("photo2.png")).not.toBeInTheDocument());
    expect(screen.queryByTestId("drag-preview")).not.toBeInTheDocument();

    // Invalid drop onto the current folder (same parent) shows feedback and no job.
    const jobsBefore = useOperationsStore.getState().jobs.length;
    const viewRoot = document.querySelector<HTMLElement>('[data-drop-kind="current"]')!;
    const archiveRow = rowFor("archive.zip");
    await user.click(archiveRow);
    await startDrag(viewRoot, 0, archiveRow);
    await waitFor(() => expect(viewRoot).toHaveAttribute("data-drop-invalid", "true"));
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    await waitFor(() => expect(useOperationsStore.getState().jobs.length).toBe(jobsBefore));
    expect((await screen.findAllByText(/already in this folder/i)).length).toBeGreaterThan(0);

    // Right-drag shows the Copy here / Move here / shortcut / Cancel menu.
    const songRow = rowFor("song1.mp3");
    const projectsForCopy = rowFor("Projects");
    await user.click(songRow);
    await startDrag(projectsForCopy, 2, songRow);
    fireEvent.pointerUp(window, { pointerId: 1, button: 2, clientX: 80, clientY: 80 });
    const menu = await screen.findByTestId("right-drag-menu");
    expect(within(menu).getByTestId("right-drag-copy")).toBeInTheDocument();
    expect(within(menu).getByTestId("right-drag-move")).toBeInTheDocument();
    expect(within(menu).getByTestId("right-drag-shortcut")).toBeInTheDocument();
    await user.click(within(menu).getByTestId("right-drag-copy"));
    await waitFor(() => expect(screen.queryByTestId("right-drag-menu")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(useOperationsStore.getState().jobs.at(-1)).toMatchObject({
        kind: "copy",
        sources: [`${home}/Documents/song1.mp3`],
        destination: projectsForCopy.dataset.dropPath,
      }),
    );
    await waitLastJobCompleted();
    // Copy keeps the source item in Documents.
    expect(rowFor("song1.mp3")).toBeInTheDocument();

    // Drop onto a sidebar folder moves the item there.
    const downloadsButton = within(screen.getByTestId("sidebar")).getByRole("button", {
      name: "Downloads",
    });
    const archiveForDownloads = rowFor("archive.zip");
    await user.click(archiveForDownloads);
    await startDrag(downloadsButton, 0, archiveForDownloads);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    await waitFor(() => {
      expect(useOperationsStore.getState().jobs.at(-1)).toMatchObject({
        kind: "move",
        sources: [`${home}/Documents/archive.zip`],
        destination: `${home}/Downloads`,
      });
    });
    await waitLastJobCompleted();
    await waitFor(() => expect(screen.queryByText("archive.zip")).not.toBeInTheDocument());

    // Drop onto Trash asks for confirmation and moves the item to Trash.
    const trashSection = document.querySelector<HTMLElement>('[data-drop-kind="trash"]')!;
    const unicodeName = "café 日本語 😀.txt";
    const unicodeRow = rowFor(unicodeName);
    await user.click(unicodeRow);
    await startDrag(trashSection, 0, unicodeRow);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    expect(await screen.findByTestId("trash-confirm")).toBeInTheDocument();
    await user.click(screen.getByTestId("trash-confirm-button"));
    await waitFor(() => {
      expect(useOperationsStore.getState().jobs.at(-1)).toMatchObject({
        kind: "trash",
        sources: [`${home}/Documents/${unicodeName}`],
      });
    });
    await waitLastJobCompleted();
    await waitFor(() => expect(screen.queryByText(unicodeName)).not.toBeInTheDocument());

    // Drop folder onto a tab opens it in a new tab; drop folder onto Favorites pins it.
    const projectsForTab = rowFor("Projects");
    await user.click(projectsForTab);
    const tabsBefore = useBrowserStore.getState().tabs.length;
    const tabEl = screen.getByTestId("tab-0");
    await startDrag(tabEl, 0, projectsForTab);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    await waitFor(() => expect(useBrowserStore.getState().tabs.length).toBe(tabsBefore + 1));
    expect(activeTab().location.path).toContain("Projects");
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("Projects");

    const projectsAgain = rowFor("Projects");
    await user.click(projectsAgain);
    const favoritesSection = document.querySelector<HTMLElement>('[data-drop-kind="favorites"]')!;
    await startDrag(favoritesSection, 0, projectsAgain);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 80 });
    await waitFor(() =>
      expect(useBrowserStore.getState().favorites.map((favorite) => favorite.name)).toContain(
        "Projects",
      ),
    );
  });

  it("spring-loads hovered folders, cancels with Esc and accepts external OS drops", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await mutateSettings((current) => ({
      ...current,
      general: { ...current.general, springLoadDelayMs: 200 },
    }));
    const notesRow = screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!;
    const projectsRow = screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]")!;
    await user.click(notesRow);
    document.elementFromPoint = vi.fn(
      () => projectsRow,
    ) as unknown as typeof document.elementFromPoint;
    const bounds = notesRow.getBoundingClientRect();
    fireEvent.pointerDown(notesRow, {
      button: 0,
      pointerId: 1,
      clientX: bounds.left + 4,
      clientY: bounds.top + 4,
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      clientX: bounds.left + 40,
      clientY: bounds.top + 40,
    });
    await waitFor(() => expect(screen.getByTestId("drag-preview")).toBeInTheDocument());
    // Hover spring-open after 200 ms.
    await waitFor(
      () =>
        expect(
          useBrowserStore
            .getState()
            .tabs.find((t) => t.id === useBrowserStore.getState().activeTabId)?.location.path,
        ).toMatch(/Projects$/),
      { timeout: 2000 },
    );
    expect(useDragStore.getState().springStack.length).toBeGreaterThan(0);
    // Esc cancels drag and restores the original folder.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(useDragStore.getState().active).toBe(false));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Documents"));
    await screen.findByText("Projects");

    // External OS drop (Explorer -> app) routed through the same target pipeline.
    const targetRow = screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]")!;
    document.elementFromPoint = vi.fn(
      () => targetRow,
    ) as unknown as typeof document.elementFromPoint;
    const externalPath = `${mockFsHome()}/Downloads/data.csv`;
    await act(async () => {
      updateExternalDrag([externalPath], 50, 50);
    });
    await waitFor(() =>
      expect(screen.getByTestId("drag-preview")).toHaveAttribute("data-external", "true"),
    );
    await act(async () => {
      completeExternalDrop([externalPath], 50, 50);
    });
    await waitFor(() => {
      expect(useOperationsStore.getState().jobs.at(-1)).toMatchObject({
        sources: [externalPath],
        destination: targetRow.dataset.dropPath,
      });
    });
  });
});
