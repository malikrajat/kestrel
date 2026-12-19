import { expect, type Page, test } from "@playwright/test";

async function openHome(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
}

async function openDocuments(page: Page) {
  if ((await page.getByTestId("app-shell").count()) === 0) {
    await openHome(page);
  }
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await expect(page.getByTestId("details-view")).toBeVisible();
  await expect(page.getByText("Projects", { exact: true }).first()).toBeVisible();
}

async function runSearch(page: Page, query: string) {
  const input = page.getByTestId("search-input");
  await input.fill(query);
  await input.press("Enter");
  await expect(page.getByTestId("search-view")).toBeVisible();
}

async function mockDocumentsPath(page: Page): Promise<string> {
  return page.evaluate(() =>
    /Windows/i.test(navigator.userAgent) ? "C:\\Users\\Mock\\Documents" : "/home/mock/Documents",
  );
}

test.describe("Phase 8 search, Smart Folders, Gallery and Recents", () => {
  test("searches indexed home, syncs filter chips, reveals in folder and restores search with Back", async ({
    page,
  }) => {
    await openHome(page);
    const input = page.getByTestId("search-input");
    // Invalid tokens show inline validation instead of searching.
    await input.fill("bogus:value");
    await expect(page.getByTestId("search-error")).toContainText(/Unknown filter/i);
    await expect(page.getByTestId("search-view")).toHaveCount(0);

    await input.fill("notes");
    await input.press("Enter");
    const view = page.getByTestId("search-view");
    await expect(view).toBeVisible();
    await expect(view.getByTestId("search-heading")).toContainText("Search: notes");
    await expect(view.getByTestId("search-source")).toHaveText("Indexed");
    await expect(view.getByTestId("search-result-row").first()).toBeVisible();
    await expect(view.getByTestId("search-highlight").first()).toBeVisible();

    // Add a tag filter from the filter builder; chips stay synchronized.
    await view.getByTestId("search-add-filter").click();
    await view.getByTestId("filter-field").selectOption("tag");
    await view.getByTestId("filter-value").fill("Personal");
    await view.getByTestId("filter-apply").click();
    await expect(view.getByTestId("search-filter-chip")).toHaveCount(2);
    await expect(page.getByTestId("search-input")).toHaveValue("notes tag:Personal");
    await expect(
      view.getByTestId("search-result-row").filter({ hasText: "notes.txt" }).first(),
    ).toBeVisible();

    // Show in Folder reveals the real file in Documents and Back restores the search.
    await view.getByTestId("search-result-row").filter({ hasText: "notes.txt" }).first().click();
    await view.getByTestId("search-show-in-folder").click();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
    await page
      .getByTestId("command-bar")
      .getByRole("button", { name: "Back", exact: true })
      .click();
    await expect(view).toBeVisible();
    await expect(page.getByTestId("search-input")).toHaveValue("notes tag:Personal");

    // Esc clears and closes the search back to the previous folder.
    await page.getByTestId("search-input").focus();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("search-view")).toHaveCount(0);
  });

  test("content search is opt-in, recent searches persist, and index settings pause/clear/rebuild", async ({
    page,
  }) => {
    await openHome(page);
    await runSearch(page, "content:budget");
    await expect(page.getByTestId("search-no-results")).toBeVisible();

    // Open Settings → Search and opt into content indexing.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByTestId("settings-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Search", exact: true }).click();
    const panel = page.getByTestId("settings-search-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("settings-index-stats")).toBeVisible();
    await panel.getByRole("switch", { name: /Index file contents/i }).click();
    await expect(panel.getByRole("switch", { name: /Index file contents/i })).toHaveAttribute(
      "data-state",
      "checked",
    );

    // Pause/resume indexing.
    await panel.getByTestId("settings-index-pause").click();
    await expect(panel.getByText("Indexing is paused")).toBeVisible();
    await panel.getByTestId("settings-index-pause").click();
    await expect(panel.getByText("Indexing is paused")).toHaveCount(0);

    // Exclusion patterns.
    await panel.getByTestId("settings-exclusion-input").fill("*.bak");
    await panel.getByTestId("settings-exclusion-add").click();
    await expect(
      panel.getByTestId("settings-exclusion-chip").filter({ hasText: "*.bak" }),
    ).toBeVisible();

    // Close and search content now that it is opted in.
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByTestId("search-input").fill("content:budget");
    await page.getByTestId("search-input").press("Enter");
    await expect(
      page.getByTestId("search-result-row").filter({ hasText: "report.pdf" }).first(),
    ).toBeVisible();
    await expect(page.getByTestId("search-snippet").first()).not.toHaveText("—");

    // Recent searches dropdown contains the recorded query and can clear.
    await page.getByTestId("recent-searches-button").click();
    await expect(
      page.getByTestId("recent-search-item").filter({ hasText: "content:budget" }).first(),
    ).toBeVisible();
    await page.getByTestId("clear-recent-searches").click();
    await expect(page.getByTestId("recent-searches")).toHaveCount(0);

    // Clear index (confirm) reports zero indexed items; Rebuild restores rows.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page
      .getByTestId("settings-dialog")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const panel2 = page.getByTestId("settings-search-panel");
    await panel2.getByTestId("settings-index-clear").click();
    await panel2.getByTestId("settings-index-clear-confirm").click();
    await expect(panel2.getByTestId("settings-index-stats")).toContainText("0");
    await panel2.getByTestId("settings-index-rebuild").click();
    await panel2.getByTestId("settings-index-rebuild-confirm").click();
    await expect(panel2.getByTestId("settings-index-stats")).not.toContainText("Indexed items0");
  });

  test("creates, edits, pins, duplicates and deletes Smart Folders with live updates", async ({
    page,
  }) => {
    await openDocuments(page);
    await runSearch(page, "tag:Personal");
    await expect(
      page.getByTestId("search-result-row").filter({ hasText: "notes.txt" }).first(),
    ).toBeVisible();
    await page.getByTestId("search-save").click();
    const dialog = page.getByTestId("smart-folder-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("smart-name").fill("Personal notes");
    await dialog.getByTestId("smart-save").click();
    await expect(dialog).toHaveCount(0);

    const sidebar = page.getByTestId("sidebar");
    const smartButton = sidebar.getByTestId(/^sidebar-smart-folder-/).first();
    await expect(smartButton).toContainText("Personal notes");
    await smartButton.click();
    await expect(page.getByTestId("search-heading")).toContainText("Personal notes");
    await expect(
      page.getByTestId("search-result-row").filter({ hasText: "notes.txt" }).first(),
    ).toBeVisible();
    await expect(page.getByTestId("smart-last-updated")).toBeVisible();

    // Edit criteria through the dialog.
    await page.getByTestId("search-edit-smart-folder").click();
    const editDialog = page.getByTestId("smart-folder-dialog");
    await editDialog.getByTestId("smart-query").fill("kind:image");
    await editDialog.getByTestId("smart-save").click();
    await expect(editDialog).toHaveCount(0);
    await expect(
      page.getByTestId("search-result-row").filter({ hasText: "photo2.png" }).first(),
    ).toBeVisible();

    // Context menu duplicate + unpin hides from sidebar but Go menu still lists it.
    const row = page.getByTestId(/^smart-folder-row-/).first();
    await row.click({ button: "right" });
    await page
      .getByTestId(/^smart-folder-duplicate-/)
      .first()
      .click();
    await expect(page.getByTestId(/^sidebar-smart-folder-/)).toHaveCount(2);
    const copyRow = page.getByTestId(/^smart-folder-row-/).nth(1);
    await copyRow.click({ button: "right" });
    await page
      .getByTestId(/^smart-folder-pin-/)
      .first()
      .click();
    await expect(page.getByTestId(/^sidebar-smart-folder-/)).toHaveCount(1);

    // Delete via the edit dialog confirmation.
    await page.getByTestId("search-edit-smart-folder").click();
    const deleteDialog = page.getByTestId("smart-folder-dialog");
    await deleteDialog.getByTestId("smart-delete").click();
    await deleteDialog.getByTestId("smart-delete-confirm").click();
    await expect(deleteDialog).toHaveCount(0);
    await expect(page.getByTestId("search-error-state")).toBeVisible();
  });

  test("Gallery timeline filters sources, adds folders, opens Quick Look and shows in folder", async ({
    page,
  }) => {
    await openHome(page);
    await page.getByTestId("sidebar-gallery").click();
    const hub = page.getByTestId("gallery-hub");
    await expect(hub).toBeVisible();
    await expect(page.getByTestId("gallery-card").first()).toBeVisible();
    await expect(page.getByTestId("gallery-bucket-header").first()).toBeVisible();

    const docsPath = await mockDocumentsPath(page);
    await page.getByTestId("gallery-manage-toggle").click();
    const manage = page.getByTestId("gallery-manage");
    await manage.getByTestId("gallery-add-path").fill(docsPath);
    await manage.getByTestId("gallery-add-button").click();
    await expect(
      page.getByTestId("gallery-card").filter({ hasText: "clip.mp4" }).first(),
    ).toBeVisible();

    // Filter to Documents only.
    await page.getByTestId("gallery-filter-source-1").click();
    await expect(
      page.getByTestId("gallery-card").filter({ hasText: "photo2.png" }).first(),
    ).toBeVisible();
    await expect(page.getByTestId("gallery-card").filter({ hasText: "photo1.jpg" })).toHaveCount(0);

    // Quick Look + rotate button state for a selected image.
    await page.getByTestId("gallery-card").filter({ hasText: "photo2.png" }).first().click();
    await expect(page.getByTestId("gallery-rotate-left")).toBeEnabled();
    await page.getByTestId("gallery-quicklook").click();
    const quicklook = page.getByTestId("quicklook");
    await expect(quicklook).toBeVisible();
    await expect(page.getByTestId("quicklook-panel")).toContainText("photo2.png");
    await page.getByTestId("quicklook-close").click();
    await expect(quicklook).toHaveCount(0);

    // Show in Folder selects the real file in Documents.
    await page.getByTestId("gallery-show-in-folder").click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
  });

  test("Home v2 and Recents quick look, clear confirm and recents privacy toggle", async ({
    page,
  }) => {
    await openHome(page);
    await expect(page.getByTestId("home-tags")).toBeVisible();
    await expect(page.getByTestId("home-storage")).toBeVisible();

    await openDocuments(page);
    await page
      .getByTestId("details-view")
      .getByText("notes.txt", { exact: true })
      .first()
      .dblclick();
    await page.getByTestId("sidebar").getByRole("button", { name: "Home", exact: true }).click();
    const row = page.getByTestId("recent-file-row").filter({ hasText: "notes.txt" }).first();
    await expect(row).toBeVisible();
    await row.getByTestId("home-recent-quicklook").click();
    await expect(page.getByTestId("quicklook")).toBeVisible();
    await expect(page.getByTestId("quicklook-panel")).toContainText("notes.txt");
    await page.getByTestId("quicklook-close").click();

    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: /Recents/ })
      .click();
    await expect(page.getByTestId("recents-view")).toBeVisible();
    await page.getByTestId("recents-clear-all").click();
    await expect(page.getByTestId("recents-clear-confirm-panel")).toBeVisible();
    await page.getByTestId("recents-clear-confirm").click();
    await expect(page.getByTestId("recents-view")).toContainText("No recent files yet");

    // Disable recents tracking in Settings → Search, then confirm a new open is not recorded.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByTestId("settings-dialog");
    await dialog.getByRole("button", { name: "Search", exact: true }).click();
    const panel = page.getByTestId("settings-search-panel");
    await panel.getByRole("switch", { name: /Track recent files and folders/i }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    await openDocuments(page);
    await page
      .getByTestId("details-view")
      .getByText("notes.txt", { exact: true })
      .first()
      .dblclick();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: /Recents/ })
      .click();
    await expect(page.getByTestId("recents-view")).toContainText("No recent files yet");
  });
});
