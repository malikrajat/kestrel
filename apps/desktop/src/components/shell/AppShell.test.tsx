import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { createDefaultSettings, mockGetOpenedUrls, resetMockState } from "@/lib/ipc/mock";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toast";
import { useUiStore } from "@/stores/ui";

function resetAll() {
  resetMockState();
  useToastStore.getState().clear();
  useSettingsStore.setState({
    settings: null,
    appInfo: null,
    status: "idle",
    saving: false,
    loadError: null,
  });
  useUiStore.setState({ devView: "shell", settingsOpen: false, activeRegion: "content" });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
}

async function renderApp() {
  render(<App />);
  await screen.findByTestId("app-shell");
  return screen.getByTestId("app-shell");
}

describe("AppShell", () => {
  beforeEach(() => {
    resetAll();
  });

  it("renders title bar, command bar, sidebar, content and status bar", async () => {
    await renderApp();
    expect(screen.getByTestId("title-bar")).toBeInTheDocument();
    expect(screen.getByTestId("tab-strip")).toBeInTheDocument();
    expect(screen.getByTestId("command-bar")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByTestId("status-bar")).toBeInTheDocument();
    expect(await screen.findByTestId("home-hub")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Home" })).toBeInTheDocument();
    // Skip links and semantic landmarks exist for keyboard/screen-reader users.
    expect(screen.getByRole("button", { name: "Skip to main content" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Navigation sidebar" })).toBeInTheDocument();
  });

  it("shows Sponsor buttons in the title bar and Home and opens GitHub Sponsors", async () => {
    const user = userEvent.setup();
    await renderApp();
    expect(await screen.findByTestId("home-sponsor")).toHaveTextContent("Sponsor Kestrel");
    await user.click(screen.getByTestId("titlebar-sponsor"));
    await waitFor(() =>
      expect(mockGetOpenedUrls()).toContain("https://github.com/sponsors/malikrajat"),
    );
    await user.click(screen.getByTestId("home-sponsor-button"));
    await waitFor(() =>
      expect(
        mockGetOpenedUrls().filter((url) => url === "https://github.com/sponsors/malikrajat"),
      ).toHaveLength(2),
    );
  });

  it("toggles the sidebar with the command bar and persists the state", async () => {
    const user = userEvent.setup();
    const shell = await renderApp();
    await user.click(screen.getByRole("button", { name: /Toggle sidebar/i }));
    await waitFor(() => {
      expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument();
    });
    expect(shell.dataset.saving).toBe("false");
    expect(useSettingsStore.getState().settings?.shell.sidebarCollapsed).toBe(true);
    // Rail is shown with an expand button; clicking it restores the sidebar.
    await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
    await screen.findByTestId("sidebar");
    expect(useSettingsStore.getState().settings?.shell.sidebarCollapsed).toBe(false);
  });

  it("collapses and expands the sidebar from its own controls and the View menu", async () => {
    const user = userEvent.setup();
    await renderApp();
    const sidebar = screen.getByTestId("sidebar");
    await user.click(within(sidebar).getByTestId("sidebar-collapse"));
    await waitFor(() => {
      expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("sidebar-rail")).toBeInTheDocument();
    expect(useSettingsStore.getState().settings?.shell.sidebarCollapsed).toBe(true);

    await user.click(screen.getByTestId("sidebar-expand"));
    await screen.findByTestId("sidebar");
    expect(screen.queryByTestId("sidebar-rail")).not.toBeInTheDocument();
    expect(useSettingsStore.getState().settings?.shell.sidebarCollapsed).toBe(false);

    await user.click(screen.getByTestId("toolbar-view-menu"));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Show sidebar" }));
    await waitFor(() => {
      expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument();
    });
  });

  it("supports Ctrl+B and Alt+P / Alt+Shift+P shortcuts outside text inputs", async () => {
    await renderApp();
    expect(screen.queryByTestId("preview-pane")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "p", code: "KeyP", altKey: true });
    await screen.findByTestId("preview-pane");
    fireEvent.keyDown(window, { key: "P", code: "KeyP", altKey: true, shiftKey: true });
    await screen.findByTestId("details-pane");
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument());
  });

  it("toggles preview and details panes from the command bar and closes them", async () => {
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole("button", { name: /Toggle Preview pane/i }));
    const preview = await screen.findByTestId("preview-pane");
    expect(preview).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Close Preview pane/i }));
    await waitFor(() => expect(screen.queryByTestId("preview-pane")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Toggle Details pane/i }));
    expect(await screen.findByTestId("details-pane")).toBeInTheDocument();
    expect(useSettingsStore.getState().settings?.shell.detailsPaneOpen).toBe(true);
  });

  it("cycles focus regions with F6 and Shift+F6", async () => {
    await renderApp();
    fireEvent.keyDown(window, { key: "F6" });
    expect(document.activeElement).toBe(screen.getByTestId("sidebar"));
    fireEvent.keyDown(window, { key: "F6" });
    expect(document.activeElement?.getAttribute("data-focus-region")).toBe("toolbar");
    fireEvent.keyDown(window, { key: "F6", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId("sidebar"));
  });

  it("opens settings, changes theme live, persists it and closes the dialog", async () => {
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("heading", { name: "Appearance" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("radio", { name: "Dark" }));
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("dark");
    });
    expect(useSettingsStore.getState().settings?.appearance.theme).toBe("dark");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("navigates settings sections, exports diagnostics and resets to defaults", async () => {
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });

    // Appearance -> dark, then reset the appearance section.
    await user.click(within(dialog).getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    await user.click(within(dialog).getByRole("button", { name: "Reset section" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));

    // Advanced -> export diagnostics (quiet: no notification toast).
    await user.click(within(dialog).getByRole("button", { name: "Advanced" }));
    await user.click(within(dialog).getByRole("button", { name: /Export diagnostics/i }));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(0));

    // General -> reset all requires confirmation; reset stays quiet too.
    await user.click(within(dialog).getByRole("button", { name: "General" }));
    await user.click(within(dialog).getByRole("button", { name: "Reset all settings" }));
    await user.click(within(dialog).getByRole("button", { name: "Confirm reset all" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings).toEqual(createDefaultSettings()),
    );
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("switches development views from the status bar and shows debug overlay when enabled", async () => {
    const user = userEvent.setup();
    await renderApp();
    await user.click(screen.getByRole("button", { name: "Virtualization harness" }));
    expect(await screen.findByTestId("virtualization-harness")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Spike tools" }));
    expect(await screen.findByTestId("spike-panel")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Shell" }));
    expect(await screen.findByTestId("browser-workspace")).toBeInTheDocument();

    expect(screen.queryByTestId("debug-overlay")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("button", { name: "Advanced" }));
    await user.click(within(dialog).getByRole("switch", { name: "Show debug overlay" }));
    await waitFor(() => expect(screen.getByTestId("debug-overlay")).toBeInTheDocument());
    expect(screen.getByTestId("debug-overlay")).toHaveTextContent("schema 1");
  });
});
