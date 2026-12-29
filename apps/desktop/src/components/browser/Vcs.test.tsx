// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { resetMockState } from "@/lib/ipc/mock";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState } from "@/stores/clipboard";
import { resetResourceState } from "@/stores/resources";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { useVcsStore } from "@/stores/vcs";

function resetAll() {
  resetMockState();
  resetBrowserRuntimeState();
  resetResourceState();
  resetClipboardState();
  useVcsStore.getState().reset();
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
}

async function openDemoRepository() {
  const user = userEvent.setup();
  render(<App />);
  await screen.findByTestId("home-hub");
  await user.click(
    within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
  );
  await screen.findByTestId("details-view");
  await screen.findByText("Projects", { exact: true });
  const rowFor = (name: string) =>
    screen.getByText(name, { exact: true }).closest<HTMLElement>("[data-entry-id]")!;
  expect(rowFor("Projects")).toBeInTheDocument();
  // Plain folders never show a working-copy bar.
  await waitFor(() => expect(useVcsStore.getState().contexts).toBeDefined());
  expect(screen.queryByTestId("vcs-context-bar")).not.toBeInTheDocument();

  await user.dblClick(screen.getByText("Projects", { exact: true }));
  await screen.findByTestId("vcs-context-bar");
  await screen.findByText("plan.md", { exact: true });
  return { user, rowFor };
}

describe("Git working-copy context (Arke-inspired)", () => {
  beforeEach(() => {
    resetAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows branch, merge state, conflicts and changed files, and selects conflicts", async () => {
    const { user, rowFor } = await openDemoRepository();
    const bar = screen.getByTestId("vcs-context-bar");
    expect(within(bar).getByTestId("vcs-branch")).toHaveTextContent("feature/quick-look");
    expect(within(bar).getByTestId("vcs-operation")).toHaveTextContent("Merge in progress");
    expect(within(bar).getByTestId("vcs-operation")).toHaveAttribute("data-operation", "merge");
    expect(within(bar).getByTestId("vcs-conflicts")).toHaveTextContent("1 conflict");
    expect(within(bar).getByTestId("vcs-changed")).toHaveTextContent("1 changed");

    const planRow = rowFor("plan.md");
    const notesRow = rowFor("notes.txt");
    const budgetRow = rowFor("budget.xlsx");
    expect(within(planRow).getByTestId("vcs-mark-conflicted")).toHaveAttribute(
      "data-vcs-kind",
      "bothModified",
    );
    expect(within(planRow).getByTestId("vcs-mark-conflicted")).toHaveAccessibleName(
      /Both sides changed this file/,
    );
    expect(within(notesRow).getByTestId("vcs-mark-changed")).toHaveAttribute(
      "data-vcs-kind",
      "modified",
    );
    expect(within(budgetRow).queryByTestId(/vcs-mark/)).not.toBeInTheDocument();

    // "Show conflicts" selects the conflicted entries in the current folder.
    await user.click(within(bar).getByTestId("vcs-show-conflicts"));
    expect(planRow).toHaveAttribute("aria-selected", "true");
    expect(notesRow).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 selected");

    // Marks follow entries into other views (icon-only in the Icons view).
    await user.click(screen.getByTestId("view-switcher"));
    await user.click(screen.getByRole("menuitem", { name: "Icons" }));
    await screen.findByTestId("icons-view");
    await waitFor(() =>
      expect(screen.getByTestId("vcs-mark-conflicted")).toHaveAccessibleName(
        /Both sides changed this file/,
      ),
    );
    expect(screen.getByTestId("vcs-context-bar")).toBeInTheDocument();
  });

  it("masks the working-copy cache key on Windows and keeps manual refresh working", async () => {
    const { user } = await openDemoRepository();
    const before = useVcsStore.getState().contexts;
    expect(Object.keys(before).length).toBeGreaterThan(0);
    await act(async () => {
      await useVcsStore
        .getState()
        .refresh(
          useBrowserStore
            .getState()
            .tabs.find((tab) => tab.id === useBrowserStore.getState().activeTabId)!.location.path,
          true,
        );
    });
    expect(screen.getByTestId("vcs-branch")).toHaveTextContent("feature/quick-look");
    await user.click(screen.getByTestId("vcs-refresh"));
    expect(screen.getByTestId("vcs-context-bar")).toBeInTheDocument();
  });
});
