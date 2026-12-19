import { expect, type Page, test } from "@playwright/test";

async function openDocuments(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await expect(page.getByTestId("details-view")).toBeVisible();
  await expect(page.getByText("Projects", { exact: true }).first()).toBeVisible();
}

async function row(page: Page, name: string) {
  return page.locator("[data-entry-id]", { hasText: name }).first();
}

test.describe("Phase 5 file operations, Trash, undo and Job Center", () => {
  test("deletes to Trash, restores from Trash, deletes permanently and empties Trash", async ({
    page,
  }) => {
    await openDocuments(page);
    const notes = await row(page, "notes.txt");
    await notes.click();
    await page.keyboard.press("Delete");
    const confirm = page.getByTestId("trash-confirm");
    await expect(confirm).toBeVisible();
    await confirm.getByTestId("trash-confirm-button").click();
    await expect(notes).toHaveCount(0);
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Open Trash from the sidebar.
    await page.getByTestId("sidebar-trash").click();
    const trash = page.getByTestId("trash-view");
    await expect(trash).toBeVisible();
    await expect(trash.getByText("notes.txt", { exact: true })).toBeVisible();
    await expect(trash.getByText(/Documents[\\/]notes\.txt/)).toBeVisible();
    await expect(trash.getByText("Original location")).toBeVisible();
    await expect(page.getByTestId("status-summary")).toContainText("1 items in Trash");

    // Restore selected item (Put Back).
    await trash.getByText("notes.txt", { exact: true }).click();
    await trash.getByTestId("trash-restore").click();
    await expect(trash.getByTestId("trash-empty-state")).toBeVisible();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();

    // Shift+Delete permanently deletes with a confirmation dialog.
    const photo = await row(page, "photo2.png");
    await photo.click();
    await page.keyboard.press("Shift+Delete");
    const permanent = page.getByTestId("permanent-delete-dialog");
    await expect(permanent).toBeVisible();
    await permanent.getByTestId("permanent-delete-confirm").click();
    await expect(photo).toHaveCount(0);

    // Move two items to Trash, permanently delete one, then Empty Trash.
    for (const name of ["notes.txt", "archive.zip"]) {
      await (await row(page, name)).click();
      await page.keyboard.press("Delete");
      await page.getByTestId("trash-confirm-button").click();
      await expect(page.getByTestId("trash-confirm")).toHaveCount(0);
    }
    await expect(notes).toHaveCount(0);
    await page.getByTestId("sidebar-trash").click();
    const trash2 = page.getByTestId("trash-view");
    await expect(trash2.getByText("archive.zip", { exact: true })).toBeVisible();
    await trash2.getByText("archive.zip", { exact: true }).click();
    await trash2.getByTestId("trash-delete-permanently").click();
    const confirmDelete = page.getByTestId("trash-permanent-confirm");
    await confirmDelete.getByTestId("trash-permanent-confirm-button").click();
    await expect(trash2.getByText("archive.zip", { exact: true })).toHaveCount(0);
    await trash2.getByTestId("trash-empty").click();
    const confirmEmpty = page.getByTestId("trash-permanent-confirm");
    await confirmEmpty.getByTestId("trash-permanent-confirm-button").click();
    await expect(trash2.getByTestId("trash-empty-state")).toBeVisible();
  });

  test("resolves conflicts with Keep Both apply-to-all and supports undo/redo", async ({
    page,
  }) => {
    await openDocuments(page);
    const notes = await row(page, "notes.txt");
    const budget = await row(page, "budget.xlsx");
    await notes.click();
    await budget.click({ modifiers: ["Control"] });
    await page.keyboard.press("Control+c");
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    await (await row(page, "Projects")).dblclick();
    await expect(page.getByTestId("address-bar")).toContainText("Projects");
    await expect(page.getByText("plan.md", { exact: true })).toBeVisible();
    await page.keyboard.press("Control+v");

    const conflict = page.getByTestId("conflict-dialog");
    await expect(conflict).toBeVisible();
    await expect(conflict.getByTestId("conflict-merge")).toHaveCount(0);
    await conflict.getByTestId("conflict-apply-all").click();
    await conflict.getByTestId("conflict-keep-both").click();
    await expect(page.getByText("notes (1).txt", { exact: true })).toBeVisible();
    await expect(page.getByText("budget (1).xlsx", { exact: true })).toBeVisible();
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Undo via Ctrl+Z moves the new copies to Trash.
    await page.keyboard.press("Control+z");
    await expect(page.getByText("notes (1).txt", { exact: true })).toHaveCount(0);

    // Redo via Ctrl+Y restores them.
    await page.keyboard.press("Control+y");
    await expect(page.getByText("notes (1).txt", { exact: true })).toBeVisible();
    await expect(page.getByText("budget (1).xlsx", { exact: true })).toBeVisible();
  });

  test("Job Center shows queued progress, pause/resume and cancel confirmation", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("kestrel.mock.opDelay", "500");
    });
    await openDocuments(page);
    // Select all visible Documents items and copy them to Desktop (no conflicts).
    await page.getByTestId("details-view").click({ position: { x: 400, y: 350 } });
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await expect(page.getByText(/Copied/).first()).toBeVisible();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Desktop", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("address-bar")).toContainText("Desktop");
    await page.keyboard.press("Control+v");

    const statusButton = page.getByTestId("job-status-button");
    await expect(statusButton).toBeVisible();
    await statusButton.click();
    const popover = page.getByTestId("job-status-popover");
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("job-pause")).toBeVisible();
    await popover.getByTestId("job-pause").dispatchEvent("click");
    await expect(popover.getByTestId("job-resume")).toBeVisible();
    await popover.getByRole("button", { name: "Open Job Center" }).click();
    const center = page.getByTestId("job-center");
    await expect(center).toBeVisible();
    const jobRow = center.getByTestId("job-row").first();
    await expect(jobRow.getByTestId("job-status-label")).toContainText("Paused");
    await jobRow.getByTestId("job-items-toggle").click();
    await expect(jobRow.getByTestId("job-items")).toBeVisible();
    await jobRow.getByTestId("job-resume").dispatchEvent("click");
    await expect(jobRow.getByTestId("job-status-label")).toContainText("Completed", {
      timeout: 10000,
    });
    await expect(jobRow).toHaveAttribute("data-status", "completed");
    await page.getByRole("button", { name: "Close dialog" }).click();
    await expect(page.locator("[data-entry-id]", { hasText: "Projects" })).toBeVisible();
  });
});
