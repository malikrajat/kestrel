// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { resetMockState } from "@/lib/ipc/mock";
import { mockFsHome, mockPathExists, mockSetNodeFolderCustomization } from "@/lib/ipc/mock_fs";
import { mockSetOperationDelay } from "@/lib/ipc/mock_ops";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { resetOperationsState, useOperationsStore } from "@/stores/operations";
import { resetRenameState } from "@/stores/rename";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { resetTagsState, useTagsStore } from "@/stores/tags";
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

function rowFor(name: string): HTMLElement {
  const el = screen
    .getAllByText(name)
    .map((node) => node.closest<HTMLElement>("[data-entry-id]"))
    .find((node): node is HTMLElement => Boolean(node));
  if (!el) throw new Error(`row not found: ${name}`);
  return el;
}

async function openNewMenu() {
  await userEvent.click(screen.getByTestId("new-menu-button"));
  await screen.findByTestId("new-menu-folder");
}

async function openSubmenu(testId: string) {
  const trigger = await screen.findByTestId(testId);
  fireEvent.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
  return trigger;
}

describe("Phase 6 create, rename, duplicate, properties and tags", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mockSetOperationDelay(8);
  });

  it("creates folders, text documents and templates inline; Esc removes the new placeholder", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;

    // New folder -> inline rename -> Enter commits; no completion toast.
    await openNewMenu();
    await user.click(screen.getByTestId("new-menu-folder"));
    const input = await screen.findByTestId("inline-rename-input");
    expect(input).toHaveValue("New folder");
    expect(mockPathExists(`${documents}/New folder`)).toBe(true);
    fireEvent.change(input, { target: { value: "Fresh folder" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/Fresh folder`)).toBe(true);
    expect(mockPathExists(`${documents}/New folder`)).toBe(false);
    await screen.findByText("Fresh folder");
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Esc during inline creation removes the empty placeholder.
    await openNewMenu();
    await user.click(screen.getByTestId("new-menu-folder"));
    const secondInput = await screen.findByTestId("inline-rename-input");
    expect(secondInput).toHaveValue("New folder");
    expect(mockPathExists(`${documents}/New folder`)).toBe(true);
    fireEvent.keyDown(secondInput, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(mockPathExists(`${documents}/New folder`)).toBe(false));

    // Text document and OS template entries.
    await openNewMenu();
    await user.click(screen.getByTestId("new-menu-text-document"));
    const textInput = await screen.findByTestId("inline-rename-input");
    expect(textInput).toHaveValue("New Text Document.txt");
    fireEvent.keyDown(textInput, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/New Text Document.txt`)).toBe(true);

    await openNewMenu();
    expect(screen.getByTestId("new-menu-template-mock:template:Report.docx")).toBeInTheDocument();
    await user.click(screen.getByTestId("new-menu-template-mock:template:Report.docx"));
    const templateInput = await screen.findByTestId("inline-rename-input");
    expect(templateInput).toHaveValue("Report.docx");
    fireEvent.keyDown(templateInput, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/Report.docx`)).toBe(true);

    // Undo the rename + create chain back to before the template existed.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(useOperationsStore.getState().jobs.at(-1)?.origin).toBe("undo"));
    await waitFor(() => expect(mockPathExists(`${documents}/Report.docx`)).toBe(false));
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("renames inline with base-name selection, validation, extension warning, Tab sequence and undo/redo", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const details = screen.getByTestId("details-view");
    const documents = `${mockFsHome()}/Documents`;
    const notesRow = rowFor("notes.txt");
    await user.click(notesRow);
    details.focus();
    fireEvent.keyDown(details, { key: "F2" });
    const input = await screen.findByTestId("inline-rename-input");
    expect(input).toHaveValue("notes.txt");
    // Base name selected by default, extension preserved.
    expect((input as HTMLInputElement).selectionStart).toBe(0);
    expect((input as HTMLInputElement).selectionEnd).toBe("notes".length);

    // Validation keeps the editor open with inline feedback.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("inline-rename-error")).toHaveTextContent(/name is required/i);
    fireEvent.change(input, { target: { value: "bad/name" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("inline-rename-error")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Projects" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("inline-rename-error")).toHaveTextContent(/already exists/i);
    fireEvent.change(input, { target: { value: "summary.txt" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/summary.txt`)).toBe(true);
    await screen.findByText("summary.txt");

    // Extension-change warning (setting default on): cancel keeps editing; confirm renames.
    await user.click(rowFor("summary.txt"));
    details.focus();
    fireEvent.keyDown(details, { key: "F2" });
    const renameInput = await screen.findByTestId("inline-rename-input");
    fireEvent.change(renameInput, { target: { value: "summary.pdf" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    const extensionDialog = await screen.findByTestId("rename-extension-dialog");
    expect(extensionDialog).toHaveTextContent(/change the file extension/i);
    await user.click(screen.getByTestId("rename-extension-cancel"));
    expect(screen.getByTestId("inline-rename-input")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("inline-rename-input"), { key: "Enter" });
    await screen.findByTestId("rename-extension-dialog");
    await user.click(screen.getByTestId("rename-extension-confirm"));
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/summary.pdf`)).toBe(true);
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Undo / redo rename.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(mockPathExists(`${documents}/summary.txt`)).toBe(true));
    await waitFor(() => expect(activeTab().loading).toBe(false));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "y", ctrlKey: true });
    await waitFor(() => expect(mockPathExists(`${documents}/summary.pdf`)).toBe(true));
    await waitFor(() => expect(activeTab().loading).toBe(false));
    await screen.findByText("summary.pdf");

    // Tab commits unchanged and moves rename to the next visible item.
    await user.click(rowFor("summary.pdf"));
    screen.getByTestId("details-view").focus();
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "F2" });
    const tabInput = await screen.findByTestId("inline-rename-input");
    expect(tabInput).toHaveValue("summary.pdf");
    const entries = activeTab().entries;
    const currentIndex = entries.findIndex((entry) => entry.name === "summary.pdf");
    const neighbor = entries[currentIndex + 1];
    if (neighbor) {
      fireEvent.keyDown(tabInput, { key: "Tab" });
      await waitFor(() => {
        const nextInput = screen.queryByTestId("inline-rename-input");
        expect(nextInput).toBeInTheDocument();
        expect(nextInput).toHaveValue(neighbor.name);
      });
      fireEvent.keyDown(screen.getByTestId("inline-rename-input"), { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
      );
    } else {
      fireEvent.keyDown(tabInput, { key: "Escape" });
    }
  });

  it("creates New Folder With Items as a single undoable operation and renames the new folder", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;
    await user.click(rowFor("notes.txt"));
    fireEvent.click(rowFor("budget.xlsx"), { ctrlKey: true });
    fireEvent.contextMenu(rowFor("notes.txt"));
    const create = await screen.findByTestId("context-new-folder-with-items");
    await user.click(create);
    const input = await screen.findByTestId("inline-rename-input");
    expect(input).toHaveValue("New Folder With Items");
    const folderPath = `${documents}/New Folder With Items`;
    await waitFor(() => {
      expect(mockPathExists(`${folderPath}/notes.txt`)).toBe(true);
      expect(mockPathExists(`${folderPath}/budget.xlsx`)).toBe(true);
    });
    expect(mockPathExists(`${documents}/notes.txt`)).toBe(false);
    // Esc keeps the folder and its contents (only cancels rename).
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(folderPath)).toBe(true);
    expect(activeTab().selection).toContain(folderPath);

    const details = screen.getByTestId("details-view");
    // Single undo restores both files and removes the folder; one redo re-applies.
    fireEvent.keyDown(details, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(mockPathExists(folderPath)).toBe(false);
      expect(mockPathExists(`${documents}/notes.txt`)).toBe(true);
      expect(mockPathExists(`${documents}/budget.xlsx`)).toBe(true);
    });
    fireEvent.keyDown(details, { key: "y", ctrlKey: true });
    await waitFor(() => {
      expect(mockPathExists(`${folderPath}/notes.txt`)).toBe(true);
      expect(mockPathExists(`${folderPath}/budget.xlsx`)).toBe(true);
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("duplicates files and folders with Finder-style naming, selects the copy and supports undo/redo", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;
    fireEvent.contextMenu(rowFor("Projects"));
    await user.click(await screen.findByTestId("context-duplicate"));
    await waitFor(() => expect(mockPathExists(`${documents}/Projects - Copy`)).toBe(true));
    const copyPath = `${documents}/Projects - Copy`;
    await waitFor(() => expect(activeTab().selection).toContain(copyPath));
    await screen.findByText("Projects - Copy");

    fireEvent.contextMenu(rowFor("Projects"));
    await user.click(await screen.findByTestId("context-duplicate"));
    await waitFor(() => expect(mockPathExists(`${documents}/Projects - Copy (2)`)).toBe(true));

    await waitFor(() => expect(activeTab().loading).toBe(false));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(mockPathExists(`${documents}/Projects - Copy (2)`)).toBe(false));
    await waitFor(() => expect(activeTab().loading).toBe(false));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "y", ctrlKey: true });
    await waitFor(() => expect(mockPathExists(`${documents}/Projects - Copy (2)`)).toBe(true));
    await waitFor(() => expect(activeTab().loading).toBe(false));
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Duplicate a file via Ctrl+D.
    await user.click(rowFor("notes.txt"));
    screen.getByTestId("details-view").focus();
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "d", ctrlKey: true });
    await waitFor(() => expect(mockPathExists(`${documents}/notes - Copy.txt`)).toBe(true));
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("opens Get Info for single and multi selection and edits name, comments, permissions and metadata", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;
    fireEvent.contextMenu(rowFor("notes.txt"));
    await user.click(await screen.findByTestId("context-get-info"));
    const dialog = await screen.findByTestId("get-info-dialog");
    expect(await within(dialog).findByTestId("info-name")).toHaveTextContent("notes.txt");
    expect(within(dialog).getByText(/Text Document/)).toBeInTheDocument();

    // Rename via Name & Extension tab.
    await user.click(within(dialog).getByRole("tab", { name: "Name & Extension" }));
    const nameInput = within(dialog).getByTestId("info-name-input");
    fireEvent.change(nameInput, { target: { value: "my-notes.txt" } });
    await user.click(within(dialog).getByTestId("info-rename"));
    await waitFor(() => expect(mockPathExists(`${documents}/my-notes.txt`)).toBe(true));
    await waitFor(() =>
      expect(within(dialog).getByTestId("info-name-input")).toHaveValue("my-notes.txt"),
    );

    // Comments tab saves quietly.
    await user.click(within(dialog).getByRole("tab", { name: "Comments" }));
    fireEvent.change(within(dialog).getByTestId("info-comments"), {
      target: { value: "Reviewed by QA" },
    });
    await user.click(within(dialog).getByTestId("info-comments-save"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("info-comments")).toHaveValue("Reviewed by QA"),
    );

    // Metadata tab shows extracted details; Open With lists mock apps.
    await user.click(within(dialog).getByRole("tab", { name: "Metadata" }));
    expect(within(dialog).getByText(/Text Document/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("tab", { name: "Open With" }));
    await waitFor(() =>
      expect(within(dialog).getByTestId("info-open-with-mock:notepad")).toBeInTheDocument(),
    );

    // Permissions tab edits read-only and survives reload.
    await user.click(within(dialog).getByRole("tab", { name: "Permissions" }));
    await user.click(within(dialog).getByTestId("perm-readonly"));
    await user.click(within(dialog).getByTestId("perm-apply"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("perm-readonly")).toHaveAttribute("data-state", "checked"),
    );
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Multi-selection shows mixed values.
    await user.click(rowFor("budget.xlsx"));
    fireEvent.click(rowFor("archive.zip"), { ctrlKey: true });
    fireEvent.contextMenu(rowFor("budget.xlsx"));
    await user.click(await screen.findByTestId("context-get-info"));
    const multiDialog = await screen.findByTestId("get-info-dialog");
    expect(within(multiDialog).getByText(/Get Info — 2 items/)).toBeInTheDocument();
    await user.click(within(multiDialog).getByRole("tab", { name: "Name & Extension" }));
    expect(within(multiDialog).getByText("Multiple values")).toBeInTheDocument();
    await user.click(within(multiDialog).getByRole("button", { name: "Close" }));
  });

  it("assigns, creates, edits and removes tags; shows filtered Tag view; undo and copy/rename preserve tags", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;
    await useTagsStore.getState().loadTags();
    expect(useTagsStore.getState().tags.some((tag) => tag.name === "Red")).toBe(true);

    // Assign Red via Edit Tags dialog.
    act(() => {
      useUiStore.getState().openTagEditor([`${documents}/notes.txt`]);
    });
    const dialog = await screen.findByTestId("tag-editor-dialog");
    await user.click(within(dialog).getByTestId("tag-assign-red"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("tag-assign-red")).toHaveAttribute("data-state", "checked"),
    );

    // Create a custom tag, assign it, rename/recolor and delete it.
    fireEvent.change(within(dialog).getByTestId("tag-new-name"), { target: { value: "Urgent" } });
    await user.click(within(dialog).getByTestId("tag-create"));
    await waitFor(() =>
      expect(useTagsStore.getState().tags.some((tag) => tag.name === "Urgent")).toBe(true),
    );
    const urgent = useTagsStore.getState().tags.find((tag) => tag.name === "Urgent")!;
    await user.click(within(dialog).getByTestId(`tag-assign-${urgent.id}`));
    await waitFor(() =>
      expect(within(dialog).getByTestId(`tag-assign-${urgent.id}`)).toHaveAttribute(
        "data-state",
        "checked",
      ),
    );
    const nameInput = within(dialog).getByTestId(`tag-name-${urgent.id}`);
    fireEvent.change(nameInput, { target: { value: "Urgent work" } });
    fireEvent.blur(nameInput);
    await waitFor(() =>
      expect(useTagsStore.getState().tags.some((tag) => tag.name === "Urgent work")).toBe(true),
    );
    const colorInput = within(dialog).getByTestId(`tag-color-${urgent.id}`);
    fireEvent.change(colorInput, { target: { value: "#123456" } });
    await waitFor(() =>
      expect(useTagsStore.getState().tags.find((tag) => tag.id === urgent.id)?.color).toBe(
        "#123456",
      ),
    );
    // Delete the custom tag; files are untouched.
    await user.click(within(dialog).getByTestId(`tag-delete-${urgent.id}`));
    await user.click(within(dialog).getByTestId(`tag-delete-confirm-${urgent.id}`));
    await waitFor(() =>
      expect(useTagsStore.getState().tags.some((tag) => tag.id === urgent.id)).toBe(false),
    );
    expect(mockPathExists(`${documents}/notes.txt`)).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // Sidebar tag with count; clicking opens Tag view with the tagged item.
    await waitFor(() => expect(screen.getByTestId("sidebar-tag-red")).toHaveTextContent("1"));
    await user.click(screen.getByTestId("sidebar-tag-red"));
    await waitFor(() => expect(activeTab().location.provider).toBe("tag"));
    const details = await screen.findByTestId("details-view");
    await screen.findByText("notes.txt");
    const noteRow = rowFor("notes.txt");
    expect(within(noteRow).getByTestId("entry-tag-dots")).toHaveAttribute("aria-label", "Red");

    // Context menu tag submenu removes Red (submenu opened via pointer hover).
    fireEvent.contextMenu(noteRow);
    await openSubmenu("context-tags-submenu");
    const redItem = await screen.findByTestId("context-tag-red");
    await user.click(redItem);
    await waitFor(() =>
      expect(useTagsStore.getState().tags.find((t) => t.id === "red")?.count).toBe(0),
    );
    // Tag view refreshes to empty.
    await waitFor(() => expect(screen.queryByText("notes.txt")).not.toBeInTheDocument());
    expect(await screen.findByTestId("tag-empty")).toBeInTheDocument();
    // Re-assign from local folder for copy/rename inheritance checks.
    fireEvent.keyDown(details, { key: "Escape" });
    act(() => {
      useUiStore.getState().closeTagEditor();
    });

    // Return to Documents local folder, assign Red, then duplicate and rename.
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("Projects");
    await useTagsStore.getState().setTagsForPaths([`${documents}/notes.txt`], ["red"], []);
    await useBrowserStore.getState().refreshAllTabs();
    fireEvent.contextMenu(rowFor("notes.txt"));
    await user.click(await screen.findByTestId("context-duplicate"));
    await waitFor(() => expect(mockPathExists(`${documents}/notes - Copy.txt`)).toBe(true));
    await waitFor(async () => {
      const copyTags = await (await import("@/lib/ipc/mock_content")).mockGetTagsForPaths([
        `${documents}/notes - Copy.txt`,
      ]);
      expect(copyTags[`${documents}/notes - Copy.txt`]?.some((tag) => tag.id === "red")).toBe(true);
    });
    // Rename preserves tags (path reconciliation).
    await useBrowserStore.getState().refreshAllTabs();
    await user.click(rowFor("notes.txt"));
    screen.getByTestId("details-view").focus();
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "F2" });
    const input = await screen.findByTestId("inline-rename-input");
    fireEvent.change(input, { target: { value: "tagged.txt" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mockPathExists(`${documents}/tagged.txt`)).toBe(true));
    await useBrowserStore.getState().refreshAllTabs();
    await waitFor(() => {
      const taggedRow = rowFor("tagged.txt");
      expect(within(taggedRow).getByTestId("entry-tag-dots")).toHaveAttribute("aria-label", "Red");
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("customizes folders (color/label), opens the Open With dialog and keeps routine actions quiet", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;
    // Folder customization via Get Info Customize tab.
    fireEvent.contextMenu(rowFor("Projects"));
    await user.click(await screen.findByTestId("context-get-info"));
    const dialog = await screen.findByTestId("get-info-dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Customize" }));
    await user.click(within(dialog).getByText("Folder color"));
    fireEvent.change(within(dialog).getByTestId("folder-color"), { target: { value: "#ff9500" } });
    fireEvent.change(within(dialog).getByTestId("folder-label"), {
      target: { value: "Client work" },
    });
    await user.click(within(dialog).getByTestId("folder-customize-apply"));
    await waitFor(() =>
      expect(within(dialog).getByTestId("folder-label")).toHaveValue("Client work"),
    );
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(within(rowFor("Projects")).getByTestId("entry-folder-label")).toHaveTextContent(
        "Client work",
      ),
    );
    // Reset customization from Get Info again.
    fireEvent.contextMenu(rowFor("Projects"));
    await user.click(await screen.findByTestId("context-get-info"));
    const resetDialog = await screen.findByTestId("get-info-dialog");
    await user.click(within(resetDialog).getByRole("tab", { name: "Customize" }));
    await user.click(within(resetDialog).getByTestId("folder-customize-reset"));
    await waitFor(() => expect(within(resetDialog).getByTestId("folder-label")).toHaveValue(""));
    await user.click(within(resetDialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        within(rowFor("Projects")).queryByTestId("entry-folder-label"),
      ).not.toBeInTheDocument(),
    );

    // Open With submenu opens the chooser dialog with mock apps.
    await user.click(rowFor("notes.txt"));
    fireEvent.contextMenu(rowFor("notes.txt"));
    await openSubmenu("context-open-with");
    await user.click(await screen.findByTestId("context-open-with-choose"));
    const openWith = await screen.findByTestId("open-with-dialog");
    await waitFor(() =>
      expect(within(openWith).getByTestId("open-with-app-mock:notepad")).toBeInTheDocument(),
    );
    await user.click(within(openWith).getByTestId("open-with-other"));
    fireEvent.change(within(openWith).getByTestId("open-with-program"), {
      target: { value: "/usr/bin/editor" },
    });
    await user.click(within(openWith).getByTestId("open-with-program-submit"));
    await waitFor(() => expect(screen.queryByTestId("open-with-dialog")).not.toBeInTheDocument());

    // Mock helper path sanity and quiet state.
    mockSetNodeFolderCustomization(`${documents}/Projects`, "#007aff", "Direct");
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("offers built-in New menu templates for common file types", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const documents = `${mockFsHome()}/Documents`;

    await openNewMenu();
    expect(screen.getByTestId("new-menu-shortcut")).toBeInTheDocument();
    for (const id of [
      "new-menu-bitmap-image",
      "new-menu-word-document",
      "new-menu-powerpoint",
      "new-menu-excel-worksheet",
      "new-menu-zip-folder",
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }

    await user.click(screen.getByTestId("new-menu-bitmap-image"));
    const bitmapInput = await screen.findByTestId("inline-rename-input");
    expect(bitmapInput).toHaveValue("New Bitmap Image.bmp");
    fireEvent.keyDown(bitmapInput, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/New Bitmap Image.bmp`)).toBe(true);

    await openNewMenu();
    await user.click(screen.getByTestId("new-menu-word-document"));
    const wordInput = await screen.findByTestId("inline-rename-input");
    expect(wordInput).toHaveValue("New Word Document.docx");
    fireEvent.keyDown(wordInput, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/New Word Document.docx`)).toBe(true);

    await openNewMenu();
    await user.click(screen.getByTestId("new-menu-zip-folder"));
    const zipInput = await screen.findByTestId("inline-rename-input");
    expect(zipInput).toHaveValue("New Compressed Folder.zip");
    fireEvent.keyDown(zipInput, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    expect(mockPathExists(`${documents}/New Compressed Folder.zip`)).toBe(true);
  });
});
