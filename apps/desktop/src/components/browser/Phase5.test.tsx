// biome-ignore-all lint/style/noNonNullAssertion: test fixture lookups assert mock UI elements exist
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { mockSetClipboard, resetMockState } from "@/lib/ipc/mock";
import { mockFsHome, mockPathExists } from "@/lib/ipc/mock_fs";
import {
  mockFailNextTransfer,
  mockSetOperationDelay,
  mockSetOperationRecovery,
} from "@/lib/ipc/mock_ops";
import type { OperationJob, Settings } from "@/lib/ipc/types";
import { resetBrowserRuntimeState, useBrowserStore } from "@/stores/browser";
import { resetClipboardState, useClipboardStore } from "@/stores/clipboard";
import { resetDragRuntimeState } from "@/stores/drag";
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

function lastJob(): OperationJob | undefined {
  return useOperationsStore.getState().jobs.at(-1);
}

async function waitLastJob(status: OperationJob["status"] = "completed", timeout = 4000) {
  await waitFor(() => expect(lastJob()?.status).toBe(status), { timeout });
  return lastJob()!;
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
  mockSetOperationDelay(8);
});

describe("Phase 5 file operations, Trash, undo and Job Center", () => {
  beforeEach(() => {
    resetAll();
  });

  it("resolves conflicts with apply-to-all Keep Both, refreshes views, and supports undo/redo", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const grid = screen.getByTestId("details-view");
    const notes = screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!;
    const budget = screen.getByText("budget.xlsx").closest<HTMLElement>("[data-entry-id]")!;
    await user.click(notes);
    fireEvent.click(budget, { ctrlKey: true });
    fireEvent.keyDown(grid, { key: "c", ctrlKey: true });
    await waitFor(() => expect(useClipboardStore.getState().paths).toHaveLength(2));

    // Navigate into Projects, which already contains notes.txt and budget.xlsx.
    await user.dblClick(screen.getByText("Projects"));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    await screen.findByText("plan.md");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });

    const dialog = await screen.findByTestId("conflict-dialog");
    expect(within(dialog).getAllByText(/^(budget|notes)\.(xlsx|txt)$/).length).toBeGreaterThan(0);
    expect(within(dialog).queryByTestId("conflict-merge")).not.toBeInTheDocument();
    await user.click(within(dialog).getByTestId("conflict-apply-all"));
    await user.click(within(dialog).getByTestId("conflict-keep-both"));

    const copyJob = await waitLastJob("completed");
    expect(copyJob.kind).toBe("copy");
    expect(copyJob.completedItems).toBe(2);
    await screen.findByText("notes (1).txt");
    await screen.findByText("budget (1).xlsx");
    expect(screen.queryByTestId("conflict-dialog")).not.toBeInTheDocument();
    // The new copies are selected after completion.
    await waitFor(() => {
      expect(activeTab().selection).toContain(`${mockFsHome()}/Documents/Projects/notes (1).txt`);
      expect(activeTab().selection).toContain(`${mockFsHome()}/Documents/Projects/budget (1).xlsx`);
    });
    // Owner request: operation completion stays quiet — no completion toast.
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Undo moves the copied files to Trash and refreshes the folder.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "z", ctrlKey: true });
    const undoJob = await waitLastJob("completed");
    expect(undoJob.origin).toBe("undo");
    await waitFor(() => expect(screen.queryByText("notes (1).txt")).not.toBeInTheDocument());
    expect(screen.queryByText("budget (1).xlsx")).not.toBeInTheDocument();
    expect(useOperationsStore.getState().history.undo).toBeFalsy();
    expect(useOperationsStore.getState().history.redo).toBeTruthy();

    // Redo restores the copies from Trash.
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "y", ctrlKey: true });
    const redoJob = await waitLastJob("completed");
    expect(redoJob.origin).toBe("redo");
    await screen.findByText("notes (1).txt");
    await screen.findByText("budget (1).xlsx");

    // Replace conflict overwrites the existing file.
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("Projects");
    const className = screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!;
    await user.click(className);
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() =>
      expect(useClipboardStore.getState().paths).toEqual([`${mockFsHome()}/Documents/notes.txt`]),
    );
    await user.dblClick(screen.getByText("Projects"));
    await screen.findByText("plan.md");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    const replaceDialog = await screen.findByTestId("conflict-dialog");
    await user.click(within(replaceDialog).getByTestId("conflict-replace"));
    const replaceJob = await waitLastJob("completed");
    expect(replaceJob.skippedItems).toBe(0);
    expect(mockPathExists(`${mockFsHome()}/Documents/Projects/notes.txt`)).toBe(true);
  });

  it("supports merge for folder conflicts and prompts for inner file conflicts", async () => {
    const user = userEvent.setup();
    await openDocuments();
    // Copy Projects into Desktop, then copy Projects again onto the copy -> folder merge with inner conflicts.
    const projects = screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]")!;
    await user.click(projects);
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() => expect(useClipboardStore.getState().paths).toHaveLength(1));
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Desktop" }),
    );
    await screen.findByTestId("details-view");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    await waitLastJob("completed");
    await screen.findByText("Projects");
    // Copy a folder into a different location that already has a same-named folder:
    // copy Projects to Downloads, then move Reports? Use Projects -> Desktop again with modified inner conflict:
    // Copy Reports folder into Projects' new copy? Simpler: copy Projects into Desktop again triggers
    // folder/folder conflict; merge succeeds because inner files are identical/no conflict (same-file skipped).
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("Projects");
    await user.click(screen.getByText("Projects").closest<HTMLElement>("[data-entry-id]")!);
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Desktop" }),
    );
    await screen.findByText("Projects");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    const conflict = await screen.findByTestId("conflict-dialog");
    expect(within(conflict).getByTestId("conflict-merge")).toBeInTheDocument();
    await user.click(within(conflict).getByTestId("conflict-merge"));
    // Inner file conflicts still prompt; apply Keep Both to all remaining items.
    const inner = await screen.findByTestId("conflict-dialog");
    expect(within(inner).queryByTestId("conflict-merge")).not.toBeInTheDocument();
    await user.click(within(inner).getByTestId("conflict-apply-all"));
    await user.click(within(inner).getByTestId("conflict-keep-both"));
    const merged = await waitLastJob("completed");
    expect(merged.kind).toBe("copy");
    expect(merged.skippedItems).toBe(0);
    await waitFor(() => expect(screen.queryByTestId("conflict-dialog")).not.toBeInTheDocument());
    await user.dblClick(screen.getByText("Projects"));
    await waitFor(() => expect(screen.getByTestId("address-bar")).toHaveTextContent("Projects"));
    await screen.findByText("plan (1).md");
    await screen.findByText("budget (1).xlsx");
    await screen.findByText("notes (1).txt");
  });

  it("shows Job Center progress and supports pause, resume and confirmed cancel", async () => {
    const user = userEvent.setup();
    mockSetOperationDelay(150);
    await openDocuments();
    const grid = screen.getByTestId("details-view");
    // Copy three non-conflicting files to Desktop.
    await user.click(screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!);
    fireEvent.click(screen.getByText("budget.xlsx").closest<HTMLElement>("[data-entry-id]")!, {
      ctrlKey: true,
    });
    fireEvent.click(screen.getByText("archive.zip").closest<HTMLElement>("[data-entry-id]")!, {
      ctrlKey: true,
    });
    fireEvent.keyDown(grid, { key: "c", ctrlKey: true });
    await waitFor(() => expect(useClipboardStore.getState().paths).toHaveLength(3));
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Desktop" }),
    );
    await screen.findByTestId("details-view");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });

    // Job Center appears via the status bar button and exposes controls.
    await waitFor(() => expect(useOperationsStore.getState().jobs.at(-1)?.status).toBe("running"));
    const statusButton = await screen.findByTestId("job-status-button");
    await user.click(statusButton);
    const popover = await screen.findByTestId("job-status-popover");
    expect(within(popover).getAllByTestId("job-progress").length).toBeGreaterThan(0);
    await user.click(within(popover).getByTestId("job-pause"));
    await waitFor(() => expect(lastJob()?.status).toBe("paused"));
    await user.click(within(popover).getByRole("button", { name: "Open Job Center" }));
    const paused = await screen.findByTestId("job-center");
    expect(paused).toBeInTheDocument();
    const jobRow = within(paused).getByTestId("job-row");
    expect(within(jobRow).getByTestId("job-status-label")).toHaveTextContent("Paused");
    await user.click(within(jobRow).getByTestId("job-resume"));
    await waitFor(() => expect(lastJob()?.status).toBe("running"));
    // Expand per-item details then wait for completion.
    await user.click(within(within(paused).getByTestId("job-row")).getByTestId("job-items-toggle"));
    expect(
      within(within(paused).getByTestId("job-row")).getByTestId("job-items"),
    ).toBeInTheDocument();
    const completed = await waitLastJob("completed", 5000);
    expect(completed.completedItems).toBe(3);
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    await screen.findByText("notes.txt");

    // Cancel a running job: confirmation dialog, then cancelled and rolled back.
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Pictures" }),
    );
    await screen.findByText("photo1.jpg");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "a", ctrlKey: true });
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() => expect(useClipboardStore.getState().paths.length).toBeGreaterThan(0));
    await user.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Videos" }));
    await screen.findByTestId("details-view");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    await waitFor(() => expect(lastJob()?.status).toBe("running"));
    await user.click(await screen.findByTestId("job-status-button"));
    await user.click(
      within(await screen.findByTestId("job-status-popover")).getByTestId("job-cancel"),
    );
    const confirm = await screen.findByTestId("cancel-operation-dialog");
    await user.click(within(confirm).getByTestId("cancel-operation-confirm"));
    const cancelled = await waitLastJob("cancelled");
    expect(cancelled.kind).toBe("copy");
    expect(cancelled.summary?.cancelled).toBe(true);
  });

  it("handles access-denied error prompts with retry-as-administrator and skip recovery", async () => {
    const user = userEvent.setup();
    await openDocuments();
    // Copy notes.txt to Projects where a conflict exists; inject an access-denied fault first.
    await user.click(screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!);
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() => expect(useClipboardStore.getState().paths).toHaveLength(1));
    await user.dblClick(screen.getByText("Projects"));
    await screen.findByText("plan.md");
    mockFailNextTransfer("ACCESS_DENIED", "Simulated access denied");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });

    const errorDialog = await screen.findByTestId("error-dialog");
    expect(within(errorDialog).getByText(/Simulated access denied/)).toBeInTheDocument();
    await user.click(within(errorDialog).getByTestId("error-retry-elevated"));
    const elevationConfirm = await screen.findByTestId("elevate-confirm");
    expect(
      within(elevationConfirm).getByText("Administrator permission required"),
    ).toBeInTheDocument();
    expect(within(elevationConfirm).getByText(/administrator privileges/)).toBeInTheDocument();
    expect(within(elevationConfirm).getByTestId("elevate-item")).toHaveTextContent(/notes\.txt/);
    expect(
      within(elevationConfirm).getByText(/Kestrel never stores your password or credentials/i),
    ).toBeInTheDocument();
    // Cancel leaves the unresolved error prompt untouched; nothing is elevated.
    await user.click(within(elevationConfirm).getByTestId("elevate-cancel-button"));
    await waitFor(() => expect(screen.queryByTestId("elevate-confirm")).not.toBeInTheDocument());
    expect(within(errorDialog).getByTestId("error-retry-elevated")).toBeInTheDocument();
    await user.click(within(errorDialog).getByTestId("error-retry-elevated"));
    const elevationAgain = await screen.findByTestId("elevate-confirm");
    await user.click(within(elevationAgain).getByTestId("elevate-confirm-button"));
    // Retry succeeds and then hits the normal folder conflict prompt.
    const conflict = await screen.findByTestId("conflict-dialog");
    await user.click(within(conflict).getByTestId("conflict-skip"));
    const done = await waitLastJob("completed");
    expect(done.skippedItems).toBe(1);

    // Disk-full error -> Skip finishes with errors and enables retry/error details in Job Center.
    mockFailNextTransfer("DISK_FULL", "Simulated disk full");
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "v", ctrlKey: true });
    const errorDialog2 = await screen.findByTestId("error-dialog");
    await user.click(within(errorDialog2).getByTestId("error-skip"));
    // Conflict prompt follows for the second paste attempt? Fault fires before conflict; after skip item failed.
    const failed = await waitLastJob("completedWithErrors", 5000);
    expect(failed.failedItems).toBe(1);
    expect(failed.summary?.errors[0]?.code).toBe("DISK_FULL");
    expect(failed.canRetryFailed).toBe(true);
  });

  it("opens the administrator confirmation from the Job Center and cancels without elevating", async () => {
    const user = userEvent.setup();
    await renderApp();
    const failedJob: OperationJob = {
      id: "job-elevate-from-center",
      kind: "copy",
      origin: "user",
      status: "completedWithErrors",
      sources: ["C:\\Locked\\report.txt"],
      destination: "C:\\Program Files\\Kestrel",
      createdAt: Date.now() - 10_000,
      finishedAt: Date.now(),
      items: [
        {
          id: "item-1",
          source: "C:\\Locked\\report.txt",
          destination: "C:\\Program Files\\Kestrel\\report.txt",
          name: "report.txt",
          kind: "file",
          status: "failed",
          bytesTotal: 128,
          bytesDone: 0,
        },
      ],
      totalItems: 1,
      completedItems: 0,
      skippedItems: 0,
      failedItems: 1,
      bytesTotal: 128,
      bytesDone: 0,
      bytesPerSec: 0,
      summary: {
        completed: 0,
        skipped: 0,
        failed: 1,
        cancelled: false,
        errors: [
          {
            path: "C:\\Locked\\report.txt",
            destination: "C:\\Program Files\\Kestrel\\report.txt",
            code: "ACCESS_DENIED",
            message: "Access is denied.",
            retryable: true,
          },
        ],
      },
      undoable: false,
      canRetryFailed: true,
    };
    act(() => {
      useOperationsStore.setState({ jobs: [failedJob], jobCenterOpen: true });
    });
    const center = await screen.findByTestId("job-center");
    await user.click(within(center).getByTestId("job-retry-elevated"));
    const confirm = await screen.findByTestId("elevate-confirm");
    expect(within(confirm).getByText("Administrator permission required")).toBeInTheDocument();
    expect(within(confirm).getByTestId("elevate-item")).toHaveTextContent(/report\.txt/);
    expect(within(confirm).getByTestId("elevate-location")).toHaveTextContent(/Program Files/);
    expect(within(confirm).getByText("Copy 1 item(s)")).toBeInTheDocument();
    await user.click(within(confirm).getByTestId("elevate-cancel-button"));
    await waitFor(() => expect(screen.queryByTestId("elevate-confirm")).not.toBeInTheDocument());
    expect(screen.getByTestId("job-center")).toBeInTheDocument();
    expect(useOperationsStore.getState().pendingElevation).toBeNull();
  });

  it("shows the Trash view, restores items, deletes permanently and empties Trash", async () => {
    const user = userEvent.setup();
    await openDocuments();
    const home = mockFsHome();
    const selectRow = (name: string) =>
      screen.getByText(name).closest<HTMLElement>("[data-entry-id]")!;
    const confirmTrash = async () => {
      const confirm = await screen.findByTestId("trash-confirm");
      await user.click(within(confirm).getByTestId("trash-confirm-button"));
    };

    // Delete notes.txt to Trash with the Delete key (confirmation on).
    await user.click(selectRow("notes.txt"));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "Delete" });
    await confirmTrash();
    const trashJob = await waitLastJob("completed");
    expect(trashJob.kind).toBe("trash");
    await waitFor(() => expect(screen.queryByText("notes.txt")).not.toBeInTheDocument());

    // Open Trash from the sidebar.
    await user.click(screen.getByTestId("sidebar-trash"));
    const trashView = await screen.findByTestId("trash-view");
    await within(trashView).findByText("notes.txt");
    expect(within(trashView).getByText(`${home}/Documents/notes.txt`)).toBeInTheDocument();
    expect(within(trashView).getByText("Date deleted")).toBeInTheDocument();
    expect(screen.getByTestId("status-summary")).toHaveTextContent("1 items in Trash");

    // Select and restore (Put Back).
    await user.click(within(trashView).getByText("notes.txt"));
    await user.click(within(trashView).getByTestId("trash-restore"));
    const restoreJob = await waitLastJob("completed");
    expect(restoreJob.kind).toBe("restore");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("trash-view")).getByTestId("trash-empty-state"),
      ).toBeInTheDocument(),
    );
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("notes.txt");

    // Shift+Delete permanently deletes a file (with confirmation) and does not appear in Trash.
    await user.click(selectRow("photo2.png"));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "Delete", shiftKey: true });
    const permanentDialog = await screen.findByTestId("permanent-delete-dialog");
    await user.click(within(permanentDialog).getByTestId("permanent-delete-confirm"));
    const deleteJob = await waitLastJob("completed");
    expect(deleteJob.kind).toBe("delete");
    await waitFor(() => expect(screen.queryByText("photo2.png")).not.toBeInTheDocument());

    // Trash two files and delete one permanently from the Trash view.
    for (const name of ["notes.txt", "archive.zip"]) {
      await user.click(selectRow(name));
      fireEvent.keyDown(screen.getByTestId("details-view"), { key: "Delete" });
      await confirmTrash();
      await waitLastJob("completed");
    }
    await user.click(screen.getByTestId("sidebar-trash"));
    const trash2 = await screen.findByTestId("trash-view");
    await within(trash2).findByText("archive.zip");
    await user.click(within(trash2).getByText("archive.zip"));
    await user.click(within(trash2).getByTestId("trash-delete-permanently"));
    const deleteTrashConfirm = await screen.findByTestId("trash-permanent-confirm");
    await user.click(within(deleteTrashConfirm).getByTestId("trash-permanent-confirm-button"));
    const deleteFromTrashJob = await waitLastJob("completed");
    expect(deleteFromTrashJob.kind).toBe("deleteFromTrash");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("trash-view")).queryByText("archive.zip"),
      ).not.toBeInTheDocument(),
    );

    // Empty Trash with confirmation.
    await user.click(within(trash2).getByTestId("trash-empty"));
    const emptyConfirm = await screen.findByTestId("trash-permanent-confirm");
    await user.click(within(emptyConfirm).getByTestId("trash-permanent-confirm-button"));
    const emptyJob = await waitLastJob("completed");
    expect(emptyJob.kind).toBe("emptyTrash");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("trash-view")).getByTestId("trash-empty-state"),
      ).toBeInTheDocument(),
    );

    // Trash view selection/context menu is keyboard accessible (arrow keys move selection).
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("budget.xlsx");
    await user.click(selectRow("budget.xlsx"));
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "Delete" });
    await confirmTrash();
    await waitLastJob("completed");
    await user.click(screen.getByTestId("sidebar-trash"));
    const trash3 = await screen.findByTestId("trash-view");
    const row = (await within(trash3).findAllByRole("row"))[1]!;
    await user.click(row);
    fireEvent.keyDown(within(trash3).getByRole("grid"), { key: "ArrowDown" });
    expect(activeTab().selection).toHaveLength(1);
  });

  it("supports paste-move (Ctrl+Alt+V) and moves the source out of its folder", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await user.click(screen.getByText("photo2.png").closest<HTMLElement>("[data-entry-id]")!);
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "c", ctrlKey: true });
    await waitFor(() => expect(useClipboardStore.getState().mode).toBe("copy"));
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Desktop" }),
    );
    await screen.findByTestId("details-view");
    fireEvent.keyDown(screen.getByTestId("details-view"), {
      key: "v",
      ctrlKey: true,
      altKey: true,
    });
    const job = await waitLastJob("completed");
    expect(job.kind).toBe("move");
    await screen.findByText("photo2.png");
    await waitFor(() => expect(useClipboardStore.getState().hasFiles).toBe(false));
    await user.click(
      within(screen.getByTestId("sidebar")).getByRole("button", { name: "Documents" }),
    );
    await screen.findByText("Projects");
    expect(screen.queryByText("photo2.png")).not.toBeInTheDocument();
  });

  it("shows the crash-recovery summary dialog and acknowledges it", async () => {
    const crashed: OperationJob = {
      id: "crashed-1",
      kind: "copy",
      origin: "user",
      status: "running",
      sources: ["/home/mock/Documents/big.bin"],
      destination: "/home/mock/Downloads",
      createdAt: Date.now() - 5000,
      items: [],
      totalItems: 1,
      completedItems: 0,
      skippedItems: 0,
      failedItems: 0,
      bytesTotal: 100,
      bytesDone: 10,
      bytesPerSec: 0,
      undoable: false,
      canRetryFailed: false,
    };
    mockSetOperationRecovery({
      incompleteJobs: [crashed],
      cleanedTempFiles: ["/home/mock/Downloads/.kestrel-part-old-1"],
      message: "Kestrel found 1 unfinished operation from a previous session.",
    });
    await renderApp();
    const dialog = await screen.findByTestId("recovery-dialog");
    expect(within(dialog).getByText(/unfinished operation/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Copy 1 item/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByTestId("recovery-dismiss"));
    await waitFor(() => expect(screen.queryByTestId("recovery-dialog")).not.toBeInTheDocument());
  });

  it("exposes operation settings in Settings and respects confirmTrash toggle", async () => {
    const user = userEvent.setup();
    await openDocuments();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByTestId("settings-dialog");
    await user.click(within(dialog).getByRole("button", { name: "General" }));
    expect(within(dialog).getByText(/Verify copied files/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Preserve timestamps/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/notifications/i)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // Disable Trash confirmation -> Delete moves item without a confirm dialog.
    await mutateSettings((current) => ({
      ...current,
      general: { ...current.general, confirmTrash: false },
    }));
    await user.click(screen.getByText("notes.txt").closest<HTMLElement>("[data-entry-id]")!);
    fireEvent.keyDown(screen.getByTestId("details-view"), { key: "Delete" });
    expect(screen.queryByTestId("trash-confirm")).not.toBeInTheDocument();
    const job = await waitLastJob("completed");
    expect(job.kind).toBe("trash");
    // Clear any lingering clipboard-internal selection assertions.
    void mockSetClipboard({ paths: [], cut: false, internal: null });
  });
});
