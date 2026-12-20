// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { mockGetClipboard, mockSetPlatformOverride, resetMockState } from "@/lib/ipc/mock";
import { mockFsHome, mockPathExists } from "@/lib/ipc/mock_fs";
import { resetActionsState } from "@/stores/actions";
import { resetArchivesState } from "@/stores/archives";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { resetLinksState } from "@/stores/links";
import { resetOperationsState, useOperationsStore } from "@/stores/operations";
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
  resetResourceState();
  resetClipboardState();
  resetDragRuntimeState();
  resetOperationsState();
  resetPreviewState();
  resetRenameState();
  resetTagsState();
  resetLinksState();
  resetArchivesState();
  resetActionsState();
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
    commandPaletteOpen: false,
    batchRenamePaths: null,
    tagEditorPaths: null,
    getInfoPaths: null,
    openWithPath: null,
  });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
}

async function openDocuments() {
  render(<App />);
  await screen.findByTestId("home-hub");
  const sidebar = screen.getByTestId("sidebar");
  await userEvent.click(within(sidebar).getByRole("button", { name: "Documents" }));
  await screen.findByTestId("details-view");
  await screen.findByText("notes.txt");
}

function rowFor(name: string): HTMLElement {
  const row = screen
    .getAllByText(name)
    .map((node) => node.closest<HTMLElement>("[data-entry-id]"))
    .find((node): node is HTMLElement => Boolean(node));
  if (!row) throw new Error(`row not found: ${name}`);
  return row;
}

describe("Explorer commands and toolbar actions", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    useToastStore.getState().clear();
  });

  it("provides cut/copy/paste/rename/delete toolbar buttons with shortcuts and actions", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;
    const notesPath = `${documents}/notes.txt`;

    const cut = screen.getByTestId("toolbar-command-cut");
    const copy = screen.getByTestId("toolbar-command-copy");
    const paste = screen.getByTestId("toolbar-command-paste");
    const rename = screen.getByTestId("toolbar-command-rename");
    const remove = screen.getByTestId("toolbar-command-delete");

    // Explorer file actions start disabled without a selection/clipboard.
    expect(cut).toBeDisabled();
    expect(copy).toBeDisabled();
    expect(paste).toBeDisabled();
    expect(rename).toBeDisabled();
    expect(remove).toBeDisabled();
    expect(cut).toHaveAttribute("title", "Cut (Ctrl+X)");
    expect(copy).toHaveAttribute("title", "Copy (Ctrl+C)");
    expect(paste).toHaveAttribute("title", "Paste (Ctrl+V)");
    expect(rename).toHaveAttribute("title", "Rename (F2)");

    await user.click(rowFor("notes.txt"));
    expect(cut).toBeEnabled();
    expect(copy).toBeEnabled();
    expect(rename).toBeEnabled();
    expect(remove).toBeEnabled();
    expect(cut).toHaveAttribute("aria-label", "Cut");
    expect(copy).toHaveAttribute("aria-label", "Copy");

    // Copy through the toolbar button uses the shared clipboard path.
    await user.click(copy);
    await waitFor(() => expect(mockGetClipboard().paths).toEqual([notesPath]));
    expect(paste).toBeEnabled();

    // Cut dims the row and marks the clipboard payload as cut.
    await user.click(cut);
    await waitFor(() => expect(mockGetClipboard().cut).toBe(true));
    expect(rowFor("notes.txt")).toHaveAttribute("data-cut", "true");

    // Rename opens the inline editor for the selected item.
    await user.click(rename);
    const renameInput = await screen.findByTestId("inline-rename-input");
    expect(renameInput).toHaveValue("notes.txt");
    fireEvent.keyDown(renameInput, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );

    // Delete asks for confirmation and queues a real Trash job.
    await user.click(remove);
    const confirm = await screen.findByTestId("trash-confirm");
    await user.click(within(confirm).getByTestId("trash-confirm-button"));
    await waitFor(() =>
      expect(useOperationsStore.getState().jobs.at(-1)).toMatchObject({
        kind: "trash",
        sources: [notesPath],
      }),
    );
    await waitFor(() => expect(screen.queryByText("notes.txt")).not.toBeInTheDocument());
  });

  it("creates a folder with Ctrl+Shift+N and focuses search with F3", async () => {
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;

    fireEvent.keyDown(window, { key: "n", ctrlKey: true, shiftKey: true });
    const input = await screen.findByTestId("inline-rename-input");
    expect(input).toHaveValue("New folder");
    expect(mockPathExists(`${documents}/New folder`)).toBe(true);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(mockPathExists(`${documents}/New folder`)).toBe(false));

    fireEvent.keyDown(window, { key: "F3" });
    await waitFor(() => expect(screen.getByTestId("search-input")).toHaveFocus());
  });
});
