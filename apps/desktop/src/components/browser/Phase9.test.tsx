// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { mockGetEditorCalls, mockSetPlatformOverride, resetMockState } from "@/lib/ipc/mock";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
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

async function openSubmenu(testId: string) {
  const trigger = await screen.findByTestId(testId);
  fireEvent.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
  return trigger;
}

function readMockLog<T>(key: string): T[] {
  const raw = localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T[]) : [];
}

describe("Phase 9 platform integration UI", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exposes Show more options shell verbs, promotes selected verbs, and runs terminal/share commands", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await openDocuments();
    fireEvent.contextMenu(rowFor("notes.txt"));
    const menu = await screen.findByTestId("item-context-menu");
    expect(within(menu).getByTestId("context-open-terminal")).toBeInTheDocument();
    expect(within(menu).getByTestId("context-share")).toBeInTheDocument();
    await verifyShellMenuContent(menu);

    // Open in Terminal lists detected terminals and launches the chosen one.
    await openSubmenu("context-open-terminal");
    await user.click(await screen.findByTestId("context-terminal-cmd"));
    await waitFor(() =>
      expect(
        readMockLog<{ path: string; terminalId: string }>("kestrel.mock.terminalCalls").length,
      ).toBe(1),
    );
    const terminalCall = readMockLog<{ path: string; terminalId: string }>(
      "kestrel.mock.terminalCalls",
    )[0]!;
    expect(terminalCall.path).toContain("notes.txt");
    expect(terminalCall.terminalId).toBe("cmd");

    // Open in Editor / IDE lists detected code editors and records the choice.
    fireEvent.contextMenu(rowFor("notes.txt"));
    await screen.findByTestId("item-context-menu");
    await openSubmenu("context-open-editor");
    await user.click(await screen.findByTestId("context-editor-cursor"));
    await waitFor(() => expect(mockGetEditorCalls()).toHaveLength(1));
    expect(mockGetEditorCalls()[0]!.editorId).toBe("cursor");
    expect(mockGetEditorCalls()[0]!.paths[0]).toContain("notes.txt");

    // Share logs the selected paths through the consolidated Share submenu.
    fireEvent.contextMenu(rowFor("notes.txt"));
    const menu2 = await screen.findByTestId("item-context-menu");
    fireEvent.click(within(menu2).getByTestId("context-share"));
    await user.click(await screen.findByTestId("context-share-os"));
    await waitFor(() =>
      expect(readMockLog<{ paths: string[] }>("kestrel.mock.shareCalls").length).toBe(1),
    );
    expect(readMockLog<{ paths: string[] }>("kestrel.mock.shareCalls")[0]!.paths[0]).toContain(
      "notes.txt",
    );

    // Promoted top-level shell verb (Print) invokes the shell menu command.
    fireEvent.contextMenu(rowFor("notes.txt"));
    const menu3 = await screen.findByTestId("item-context-menu");
    const promoted = await within(menu3).findByTestId("context-shell-promoted-print");
    await user.click(promoted);
    await waitFor(() =>
      expect(readMockLog<{ commandId: number }>("kestrel.mock.shellInvokes").length).toBe(1),
    );
    expect(readMockLog<{ commandId: number }>("kestrel.mock.shellInvokes")[0]!.commandId).toBe(32);
  });

  it("loads nested shell verbs in Show more options and hides them when disabled in Settings", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await openDocuments();
    fireEvent.contextMenu(rowFor("notes.txt"));
    await screen.findByTestId("item-context-menu");
    await openSubmenu("context-show-more-options");
    const content = await screen.findByTestId("shell-menu-content");
    // Classic verbs already present in Kestrel's main menu/promoted items are a delta only.
    expect(within(content).queryByText("Print")).not.toBeInTheDocument();
    expect(within(content).queryByText("Open")).not.toBeInTheDocument();
    expect(within(content).queryByText("Copy")).not.toBeInTheDocument();
    expect(within(content).queryByText("Properties")).not.toBeInTheDocument();
    const submenu = await within(content).findByTestId("shell-menu-submenu-41");
    expect(submenu).toHaveTextContent("7-Zip");
    fireEvent.click(submenu);
    await waitFor(() => expect(submenu).toHaveAttribute("aria-expanded", "true"));
    const extract = await screen.findByTestId("shell-menu-sub-41-item-43");
    expect(extract).toHaveTextContent("Extract here");
    await user.click(extract);
    await waitFor(() =>
      expect(readMockLog<{ commandId: number }>("kestrel.mock.shellInvokes").length).toBe(1),
    );
    expect(readMockLog<{ commandId: number }>("kestrel.mock.shellInvokes")[0]!.commandId).toBe(43);

    // Folder background delta keeps only classic-only verbs (no Open in Terminal/Properties duplicates).
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.contextMenu(screen.getByTestId("details-view"));
    await screen.findByTestId("item-context-menu");
    await openSubmenu("context-show-more-options");
    const backgroundContent = await screen.findByTestId("shell-menu-content");
    await within(backgroundContent).findByText("Give access to");
    expect(within(backgroundContent).queryByText("Open in Terminal")).not.toBeInTheDocument();
    expect(within(backgroundContent).queryByText("Properties")).not.toBeInTheDocument();

    // Disable shell verbs in Settings → Integrations; Show more options disappears.
    fireEvent.keyDown(document.body, { key: "Escape" });
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Integrations" }));
    const panel = await screen.findByTestId("settings-integrations-panel");
    const toggle = within(panel).getByRole("switch", {
      name: /Use shell context-menu verbs/i,
    });
    expect(toggle).toHaveAttribute("data-state", "checked");
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("data-state", "unchecked"));
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.contextMenu(rowFor("notes.txt"));
    const menu2 = await screen.findByTestId("item-context-menu");
    await waitFor(() =>
      expect(within(menu2).queryByTestId("context-show-more-options")).not.toBeInTheDocument(),
    );
  });

  it("renders the Windows Integrations panel: shell extension, default file manager and taskbar settings", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Integrations" }));
    const panel = await screen.findByTestId("settings-integrations-panel");
    await within(panel).findByTestId("settings-terminal-windows-terminal");
    expect(within(panel).getByTestId("settings-terminal-cmd")).toBeInTheDocument();

    // Shell extension install/uninstall with status and verbs.
    const extSection = within(panel).getByTestId("settings-shell-extension-section");
    expect(within(extSection).getByTestId("settings-shell-extension-status")).toHaveTextContent(
      "Not installed",
    );
    await user.click(within(extSection).getByTestId("settings-shell-extension-install"));
    await waitFor(() =>
      expect(within(extSection).getByTestId("settings-shell-extension-status")).toHaveTextContent(
        "Installed",
      ),
    );
    expect(extSection).toHaveTextContent("Open in new tab");
    await user.click(within(extSection).getByTestId("settings-shell-extension-uninstall"));
    await waitFor(() =>
      expect(within(extSection).getByTestId("settings-shell-extension-status")).toHaveTextContent(
        "Not installed",
      ),
    );

    // Default file manager toggle updates status, handler and persisted setting.
    const fmSection = within(panel).getByTestId("settings-default-fm-section");
    expect(within(fmSection).getByTestId("settings-default-fm-status")).toHaveTextContent(
      "Not active",
    );
    const fmSwitch = within(fmSection).getByRole("switch", {
      name: /Open folders with Kestrel when Windows asks/i,
    });
    await user.click(fmSwitch);
    await waitFor(() =>
      expect(within(fmSection).getByTestId("settings-default-fm-status")).toHaveTextContent(
        "Active",
      ),
    );
    expect(within(fmSection).getByTestId("settings-default-fm-current")).toHaveTextContent(
      "Kestrel.Open",
    );
    expect(useSettingsStore.getState().settings?.integrations.defaultFileManager).toBe(true);
    await user.click(fmSwitch);
    await waitFor(() =>
      expect(within(fmSection).getByTestId("settings-default-fm-status")).toHaveTextContent(
        "Not active",
      ),
    );

    // Taskbar flash + opt-in notifications switches persist.
    const flash = within(panel).getByRole("switch", {
      name: /Flash the taskbar when a background job finishes/i,
    });
    await user.click(flash);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.integrations.flashTaskbarOnCompletion).toBe(
        true,
      ),
    );
    const notifications = within(panel).getByRole("switch", {
      name: /Show system notifications for background job completion/i,
    });
    await user.click(notifications);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.operations.osNotifications).toBe(true),
    );
  });

  it("lists WSL distributions in the sidebar and opens a WSL terminal from the context menu", async () => {
    mockSetPlatformOverride("windows");
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByTestId("sidebar");
    const distro = await within(sidebar).findByTestId("sidebar-wsl-Ubuntu");
    expect(distro).toHaveTextContent("Ubuntu");
    fireEvent.contextMenu(distro);
    await openSubmenu("sidebar-wsl-terminal-Ubuntu");
    await user.click(
      await screen.findByTestId("sidebar-wsl-terminal-option-Ubuntu-windows-terminal"),
    );
    await waitFor(() =>
      expect(readMockLog<{ path: string }>("kestrel.mock.terminalCalls").length).toBe(1),
    );
    expect(readMockLog<{ path: string }>("kestrel.mock.terminalCalls")[0]!.path).toContain(
      "wsl.localhost",
    );
  });

  it("renders the Linux Integrations panel with launcher, default file manager and mounts", async () => {
    mockSetPlatformOverride("linux");
    const user = userEvent.setup();
    await renderApp();
    expect(screen.queryByTestId("sidebar-wsl-section")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Integrations" }));
    const panel = await screen.findByTestId("settings-integrations-panel");
    await within(panel).findByTestId("settings-terminal-gnome-terminal");
    expect(within(panel).queryByTestId("settings-shell-section")).not.toBeInTheDocument();
    expect(within(panel).queryByTestId("settings-shell-extension-section")).not.toBeInTheDocument();

    const desktopSection = within(panel).getByTestId("settings-desktop-entry-section");
    expect(within(desktopSection).getByTestId("settings-desktop-entry-status")).toHaveTextContent(
      "Launcher not installed",
    );
    await user.click(within(desktopSection).getByTestId("settings-desktop-entry-install"));
    await waitFor(() =>
      expect(within(desktopSection).getByTestId("settings-desktop-entry-status")).toHaveTextContent(
        "Launcher installed",
      ),
    );

    const fmSection = within(panel).getByTestId("settings-default-fm-section");
    const fmSwitch = within(fmSection).getByRole("switch", {
      name: /Make Kestrel the default file manager/i,
    });
    await user.click(fmSwitch);
    await waitFor(() =>
      expect(within(fmSection).getByTestId("settings-default-fm-status")).toHaveTextContent(
        "Active",
      ),
    );
    expect(within(fmSection).getByTestId("settings-default-fm-current")).toHaveTextContent(
      "kestrel.desktop",
    );

    const mounts = within(panel).getByTestId("settings-mounts-section");
    expect(await within(mounts).findByTestId("settings-mount-row")).toHaveTextContent("USB Drive");
    await user.click(within(mounts).getByTestId("settings-mount-eject"));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(0));
  });
});

async function verifyShellMenuContent(menu: HTMLElement) {
  expect(within(menu).getByTestId("context-show-more-options")).toBeInTheDocument();
  expect(await within(menu).findByTestId("context-shell-promoted-print")).toBeInTheDocument();
}
