// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { mockSetClipboard, mockSetPlatformOverride, resetMockState } from "@/lib/ipc/mock";
import { mockFsHome, mockMovePath, mockPathExists, mockPathInfo } from "@/lib/ipc/mock_fs";
import { mockSetOperationDelay } from "@/lib/ipc/mock_ops";
import { resetArchivesState, useArchivesStore } from "@/stores/archives";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState, useClipboardStore } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
import { resetLinksState, useLinksStore } from "@/stores/links";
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

function rowFor(name: string): HTMLElement {
  const el = screen
    .getAllByText(name)
    .map((node) => node.closest<HTMLElement>("[data-entry-id]"))
    .find((node): node is HTMLElement => Boolean(node));
  if (!el) throw new Error(`row not found: ${name}`);
  return el;
}

async function openArchiveFromDocuments(name = "archive.zip") {
  const row = rowFor(name);
  fireEvent.doubleClick(row);
  await screen.findByTestId("archive-notice");
  return row;
}

async function waitLastJobCompleted() {
  await waitFor(() => expect(useOperationsStore.getState().jobs.at(-1)?.status).toBe("completed"));
}

async function openContextMenu(element: HTMLElement) {
  fireEvent.contextMenu(element, { clientX: 20, clientY: 20 });
  await screen.findByTestId("item-context-menu");
}

async function clickSubmenu(testId: string) {
  const trigger = await screen.findByTestId(testId);
  fireEvent.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
}

describe("Phase 11 archives, shortcuts/aliases, compress and extract", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mockSetOperationDelay(8);
    resetLinksState();
    resetArchivesState();
  });

  it("browses archives in place with breadcrumbs, columns, Quick Look and Show in Folder", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await openArchiveFromDocuments();
    const archive = await screen.findByTestId("archive-notice");
    expect(archive).toHaveTextContent(/Read-only archive/);
    expect(screen.getByTestId("archive-breadcrumb-0")).toHaveTextContent("archive.zip");
    expect(screen.getByRole("columnheader", { name: /Compressed size/i })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Ratio/i })).toBeInTheDocument();
    expect(rowFor("docs")).toBeInTheDocument();
    expect(rowFor("photo.png")).toBeInTheDocument();
    expect(rowFor("Shortcut.desktop")).toBeInTheDocument();

    // Enter a folder inside the archive and Quick Look a file entry.
    fireEvent.doubleClick(rowFor("docs"));
    await screen.findByText("readme.txt");
    expect(screen.getByTestId("archive-breadcrumb-1")).toHaveTextContent("docs");
    fireEvent.click(rowFor("readme.txt"));
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    const quickLook = await screen.findByTestId("quicklook");
    expect(await within(quickLook).findByText(/Kestrel archive fixture/)).toBeInTheDocument();
    fireEvent.click(within(quickLook).getByTestId("quicklook-close"));
    await waitFor(() => expect(screen.queryByTestId("quicklook")).not.toBeInTheDocument());

    // Up returns to the archive root.
    await act(async () => {
      const browser = useBrowserStore.getState();
      await browser.goUp(browser.activeTabId!);
    });
    await screen.findByText("photo.png");

    // Show in Folder returns to the archive's real parent and selects it.
    const view = screen.getByTestId("details-view");
    fireEvent.contextMenu(view, { clientX: 5, clientY: 5 });
    await screen.findByTestId("item-context-menu");
    await user.click(screen.getByTestId("context-archive-show-in-folder"));
    await screen.findByText("archive.zip");
    await waitFor(() => expect(screen.queryByTestId("archive-notice")).not.toBeInTheDocument());
    await waitFor(() => expect(rowFor("archive.zip")).toHaveAttribute("aria-selected", "true"));
  });

  it("prompts for an encrypted archive password and unlocks with clear errors", async () => {
    const user = userEvent.setup();
    await openDocuments();
    fireEvent.doubleClick(rowFor("locked.zip"));
    const errorPanel = await screen.findByTestId("archive-error");
    expect(errorPanel).toHaveTextContent(/password-protected/i);
    await user.type(screen.getByTestId("archive-password-input"), "wrong");
    await user.click(screen.getByTestId("archive-unlock-button"));
    await waitFor(() =>
      expect(screen.getByTestId("archive-error")).toHaveTextContent(/incorrect/i),
    );
    fireEvent.change(screen.getByTestId("archive-password-input"), {
      target: { value: "secret" },
    });
    await user.click(screen.getByTestId("archive-unlock-button"));
    await screen.findByTestId("archive-notice");
    expect(await screen.findByText("photo.png")).toBeInTheDocument();
  });

  it("extracts all through the Extract dialog and shows extracted files when finished", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await openContextMenu(rowFor("archive.zip"));
    await user.click(screen.getByTestId("context-extract-all"));
    const dialog = await screen.findByTestId("extract-dialog");
    within(dialog).getByTestId("extract-destination");
    expect(within(dialog).getByTestId("extract-folder-name")).toHaveValue("archive");
    expect(within(dialog).getByTestId("extract-final-destination")).toHaveTextContent(
      /Documents[\\/]archive$/,
    );
    await user.click(within(dialog).getByTestId("extract-submit"));
    await waitFor(() => expect(screen.queryByTestId("extract-dialog")).not.toBeInTheDocument());
    await waitLastJobCompleted();
    expect(mockPathExists(`${mockFsHome()}/Documents/archive/docs/readme.txt`)).toBe(true);
    expect(mockPathExists(`${mockFsHome()}/Documents/archive/photo.png`)).toBe(true);
    // "Show extracted files when finished" navigates to the destination folder.
    await screen.findByTestId("details-view");
    await screen.findByText("docs");
  });

  it("compresses selected items with custom name and encrypts when a password is set; quick compress works", async () => {
    const user = userEvent.setup();
    await openDocuments();
    fireEvent.click(rowFor("notes.txt"));
    fireEvent.click(rowFor("budget.xlsx"), { ctrlKey: true });
    await openContextMenu(rowFor("budget.xlsx"));
    await clickSubmenu("context-compress-submenu");
    await user.click(screen.getByTestId("context-compress"));
    const dialog = await screen.findByTestId("compress-dialog");
    await within(dialog).findByTestId("compress-scan-summary");
    const nameInput = within(dialog).getByTestId("compress-name");
    fireEvent.change(nameInput, { target: { value: "MyPack" } });
    fireEvent.change(within(dialog).getByTestId("compress-password"), {
      target: { value: "pw123" },
    });
    await user.click(within(dialog).getByTestId("compress-submit"));
    await waitFor(() => expect(screen.queryByTestId("compress-dialog")).not.toBeInTheDocument());
    await waitLastJobCompleted();
    expect(mockPathExists(`${mockFsHome()}/Documents/MyPack.zip`)).toBe(true);
    const job = useOperationsStore.getState().jobs.at(-1);
    expect(job?.createdPaths).toContain(`${mockFsHome()}/Documents/MyPack.zip`);
    await screen.findByText("MyPack.zip");

    // Double-clicking the new archive and extracting requires the password.
    fireEvent.doubleClick(rowFor("MyPack.zip"));
    const error = await screen.findByTestId("archive-error");
    expect(error).toHaveTextContent(/password-protected/i);
    fireEvent.change(screen.getByTestId("archive-password-input"), {
      target: { value: "pw123" },
    });
    await user.click(screen.getByTestId("archive-unlock-button"));
    await screen.findByText("notes.txt");
    await act(async () => {
      const browser = useBrowserStore.getState();
      await browser.navigate(browser.activeTabId!, {
        provider: "local",
        path: `${mockFsHome()}/Documents`,
        display: `${mockFsHome()}/Documents`,
      });
    });
    await screen.findByText("Projects");

    // Quick compress creates a conflict-safe numbered archive.
    fireEvent.click(rowFor("notes.txt"));
    await openContextMenu(rowFor("notes.txt"));
    await clickSubmenu("context-compress-submenu");
    await user.click(screen.getByTestId("context-compress-7z"));
    await waitLastJobCompleted();
    const jobs = useOperationsStore.getState().jobs;
    const last = jobs.at(-1);
    expect(last?.kind).toBe("compress");
    expect(last?.createdPaths?.[0]).toMatch(/notes\.7z$/);
    expect(mockPathExists(`${mockFsHome()}/Documents/notes.7z`)).toBe(true);
  });

  it("creates shortcuts, opens alias folders, shows original, pastes and makes aliases", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await openDocuments();

    // New > Shortcut/Alias: browse into Projects, choose folder, name and create.
    await user.click(screen.getByTestId("new-menu-button"));
    await user.click(await screen.findByTestId("new-menu-shortcut"));
    const dialog = await screen.findByTestId("new-shortcut-dialog");
    await within(dialog).findByTestId("shortcut-browse-entry-Projects");
    await user.click(within(dialog).getByTestId("shortcut-browse-entry-Projects"));
    await within(dialog).findByTestId("shortcut-browse-entry-plan.md");
    await user.click(within(dialog).getByTestId("shortcut-choose-folder"));
    fireEvent.change(within(dialog).getByTestId("shortcut-name-input"), {
      target: { value: "Projects Link" },
    });
    await user.click(within(dialog).getByTestId("shortcut-create"));
    await screen.findByTestId("inline-rename-input");
    const linkPath = `${mockFsHome()}/Documents/Projects Link.lnk`;
    expect(mockPathExists(linkPath)).toBe(true);
    fireEvent.keyDown(screen.getByTestId("inline-rename-input"), { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("inline-rename-input")).not.toBeInTheDocument(),
    );
    await screen.findByText("Projects Link.lnk");

    // Opening a folder shortcut navigates into its target.
    fireEvent.doubleClick(rowFor("Projects Link.lnk"));
    await screen.findByText("plan.md");
    await act(async () => {
      const browser = useBrowserStore.getState();
      await browser.navigate(browser.activeTabId!, {
        provider: "local",
        path: `${mockFsHome()}/Documents`,
        display: `${mockFsHome()}/Documents`,
      });
    });
    await screen.findByText("Projects");

    // Show Original reveals the target folder in its parent.
    await openContextMenu(rowFor("Projects Link.lnk"));
    await user.click(screen.getByTestId("context-show-original"));
    await waitFor(() => expect(rowFor("Projects")).toHaveAttribute("aria-selected", "true"));

    // Make Alias creates a sibling link file.
    await openContextMenu(rowFor("notes.txt"));
    await user.click(screen.getByTestId("context-make-alias"));
    await waitFor(() =>
      expect(mockPathExists(`${mockFsHome()}/Documents/notes.txt - Shortcut.lnk`)).toBe(true),
    );

    // Paste Shortcut uses clipboard files into the current folder.
    mockSetClipboard({
      paths: [`${mockFsHome()}/Documents/budget.xlsx`],
      cut: false,
      internal: null,
    });
    await act(async () => {
      await useBrowserStore.getState().refresh(useBrowserStore.getState().activeTabId!);
    });
    await waitFor(() => expect(screen.queryByTestId("item-context-menu")).not.toBeInTheDocument());
    await openContextMenu(screen.getByTestId("details-view"));
    const pasteShortcut = screen.getByTestId("context-paste-shortcut");
    await waitFor(() => expect(pasteShortcut).not.toHaveAttribute("data-disabled"));
    await user.click(pasteShortcut);
    await waitFor(() =>
      expect(mockPathExists(`${mockFsHome()}/Documents/budget.xlsx - Shortcut.lnk`)).toBe(true),
    );
  });

  it("recovers broken shortcuts with Change Target and never deletes the target", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await openDocuments();
    // Create a shortcut to the Projects folder via New Shortcut dialog.
    await user.click(screen.getByTestId("new-menu-button"));
    await user.click(await screen.findByTestId("new-menu-shortcut"));
    const dialog = await screen.findByTestId("new-shortcut-dialog");
    fireEvent.change(within(dialog).getByTestId("shortcut-target-input"), {
      target: { value: `${mockFsHome()}/Documents/Projects` },
    });
    fireEvent.change(within(dialog).getByTestId("shortcut-name-input"), {
      target: { value: "Broken Link" },
    });
    await user.click(within(dialog).getByTestId("shortcut-create"));
    await screen.findByTestId("inline-rename-input");
    fireEvent.keyDown(screen.getByTestId("inline-rename-input"), { key: "Escape" });
    await screen.findByText("Broken Link.lnk");

    // Move the target away: the shortcut becomes broken and shows a badge.
    mockMovePath(`${mockFsHome()}/Documents/Projects`, `${mockFsHome()}/Downloads/Projects`, false);
    await act(async () => {
      await useBrowserStore.getState().refresh(useBrowserStore.getState().activeTabId!);
    });
    await waitFor(() => expect(rowFor("Broken Link.lnk")).toBeInTheDocument());
    expect(
      within(rowFor("Broken Link.lnk")).getByTestId("entry-badge-link-broken"),
    ).toBeInTheDocument();

    fireEvent.doubleClick(rowFor("Broken Link.lnk"));
    const broken = await screen.findByTestId("broken-link-dialog");
    fireEvent.change(within(broken).getByTestId("broken-link-target-input"), {
      target: { value: `${mockFsHome()}/Documents/Reports` },
    });
    await user.click(within(broken).getByTestId("broken-link-change"));
    await waitFor(() => expect(screen.queryByTestId("broken-link-dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(useLinksStore.getState().brokenLink).toBeNull());
    expect(mockPathExists(`${mockFsHome()}/Documents/Reports`)).toBe(true);

    // Opening now navigates to the new target folder.
    fireEvent.doubleClick(rowFor("Broken Link.lnk"));
    await screen.findByText("report.pdf");
  });

  it("explains that shortcuts inside archives must be extracted first", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await openArchiveFromDocuments();
    fireEvent.doubleClick(rowFor("Shortcut.desktop"));
    const notice = await screen.findByTestId("alias-in-archive-dialog");
    expect(notice).toHaveTextContent(/stored inside the archive/i);
    await user.click(within(notice).getByTestId("alias-in-archive-extract"));
    const extractDialog = await screen.findByTestId("extract-dialog");
    expect(within(extractDialog).getByTestId("extract-final-destination")).toHaveTextContent(
      /archive$/,
    );
    expect(useArchivesStore.getState().extractDialog?.entries).toEqual(["Shortcut.desktop"]);
    expect(mockPathInfo(`${mockFsHome()}/Documents/archive.zip`)?.kind).toBe("file");
  });

  it("copies archive entries to the virtual clipboard and extracts them on paste", async () => {
    await openDocuments();
    await openArchiveFromDocuments();
    fireEvent.doubleClick(rowFor("docs"));
    await screen.findByText("readme.txt");
    fireEvent.click(rowFor("readme.txt"));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() => {
      const clipboard = useClipboardStore.getState();
      expect(clipboard.internal).toContain('"mode":"archive"');
      expect(clipboard.internal).toContain("readme.txt");
      expect(clipboard.mode).toBe("copy");
    });

    // Navigate back to Documents and paste: the mock backend starts an extract job.
    await act(async () => {
      const browser = useBrowserStore.getState();
      await browser.navigate(browser.activeTabId!, {
        provider: "local",
        path: `${mockFsHome()}/Documents`,
        display: `${mockFsHome()}/Documents`,
      });
    });
    await screen.findByText("Projects");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    await waitFor(() => expect(useOperationsStore.getState().jobs.at(-1)?.kind).toBe("extract"));
    await waitLastJobCompleted();
    expect(mockPathExists(`${mockFsHome()}/Documents/readme.txt`)).toBe(true);
    await screen.findByText("readme.txt");
  });

  it("right-drag creates a shortcut in the target folder and Get Info edits alias targets", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await openDocuments();
    const projectRow = rowFor("Projects");
    const notesRow = rowFor("notes.txt");
    fireEvent.click(notesRow);
    const notesRect = notesRow.getBoundingClientRect();
    const originalElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = vi.fn(
      () => projectRow,
    ) as unknown as typeof document.elementFromPoint;
    fireEvent.pointerDown(notesRow, {
      button: 2,
      pointerId: 7,
      clientX: notesRect.left + 4,
      clientY: notesRect.top + 4,
    });
    fireEvent.pointerMove(window, {
      pointerId: 7,
      button: 2,
      clientX: notesRect.left + 40,
      clientY: notesRect.top + 40,
    });
    await screen.findByTestId("drag-preview");
    fireEvent.pointerUp(window, { pointerId: 7, button: 2, clientX: 80, clientY: 80 });
    const menu = await screen.findByTestId("right-drag-menu");
    await user.click(within(menu).getByTestId("right-drag-shortcut"));
    const createdLink = `${mockFsHome()}/Documents/Projects/notes.txt - Shortcut.lnk`;
    await waitFor(() => expect(mockPathExists(createdLink)).toBe(true));
    document.elementFromPoint = originalElementFromPoint;

    // Navigate into Projects and open Get Info on the alias: target is editable.
    fireEvent.doubleClick(rowFor("Projects"));
    await screen.findByText("notes.txt - Shortcut.lnk");
    await openContextMenu(rowFor("notes.txt - Shortcut.lnk"));
    await user.click(screen.getByTestId("context-get-info"));
    const dialog = await screen.findByTestId("get-info-dialog");
    const linkSection = await within(dialog).findByTestId("info-link-section");
    await waitFor(() =>
      expect(within(linkSection).getByTestId("info-link-target-input")).toHaveValue(
        `${mockFsHome()}\\Documents\\notes.txt`,
      ),
    );
    const newTarget = `${mockFsHome()}\\Documents\\budget.xlsx`;
    fireEvent.change(within(linkSection).getByTestId("info-link-target-input"), {
      target: { value: newTarget },
    });
    fireEvent.click(within(linkSection).getByTestId("info-link-change"));
    await waitFor(() => expect(within(linkSection).queryByTestId("info-link-error")).toBeNull());
    await waitFor(() =>
      expect(within(linkSection).getByTestId("info-link-change")).not.toBeDisabled(),
    );
    expect(within(linkSection).getByTestId("info-link-target-input")).toHaveValue(newTarget);
  });
});
