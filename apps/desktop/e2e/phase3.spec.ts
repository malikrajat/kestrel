import { expect, test } from "@playwright/test";

async function openDocuments(page: import("@playwright/test").Page) {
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

async function switchView(page: import("@playwright/test").Page, view: string) {
  await page.getByTestId("view-switcher").click();
  await page.getByRole("menuitem", { name: view, exact: true }).click();
}

test.describe("Phase 3 view system (mock IPC)", () => {
  test("switches all eight views, preserves selection and restores per-folder view memory", async ({
    page,
  }) => {
    await openDocuments(page);
    await page.getByText("notes.txt", { exact: true }).first().click();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    await switchView(page, "Icons");
    await expect(page.getByTestId("icons-view")).toBeVisible();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
    // Conditional thumbnail loaded via the resource queue (mock returns an SVG data URL).
    const photoCell = page.locator('[role="gridcell"]', { hasText: "photo2.png" }).first();
    await expect(photoCell.locator('[data-testid="entry-thumbnail"]')).toBeVisible();

    // Zoom in via status bar quick control and keyboard shortcut.
    await page.getByTestId("status-zoom").getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByTestId("status-zoom")).toContainText("Large icons");
    await page.keyboard.press("Control+=");
    await expect(page.getByTestId("status-zoom")).toContainText("Extra large icons");

    // Switch through the remaining views.
    await switchView(page, "Tiles");
    await expect(page.getByTestId("tiles-view")).toBeVisible();
    await switchView(page, "Content");
    await expect(page.getByTestId("content-view")).toBeVisible();
    await switchView(page, "List");
    await expect(page.getByTestId("list-view")).toBeVisible();
    await page.keyboard.press("Control+Shift+6");
    await expect(page.getByTestId("details-view")).toBeVisible();
    await switchView(page, "Columns");
    await expect(page.getByTestId("columns-view")).toBeVisible();
    await expect(page.getByTestId("columns-current")).toContainText("Projects");
    await switchView(page, "Tree");
    await expect(page.getByTestId("rows-view")).toBeVisible();
    await switchView(page, "Gallery");
    await expect(page.getByTestId("gallery-view")).toBeVisible();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    // Persist per-folder view memory (Icons + Large) and verify after navigation + reload.
    await switchView(page, "Icons");
    await page.getByTestId("status-zoom").getByRole("button", { name: "Zoom out" }).click();
    await expect(page.getByTestId("status-zoom")).toContainText("Large icons");
    await page.waitForTimeout(400);
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Downloads", exact: true }).first().click();
    await expect(page.getByTestId("address-bar")).toContainText("Downloads");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).first().click();
    await expect(page.getByTestId("icons-view")).toBeVisible();
    await expect(page.getByTestId("status-zoom")).toContainText("Large icons");
    // Allow session/view-memory persistence, then reload and verify restoration.
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByTestId("icons-view")).toBeVisible();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("status-zoom")).toContainText("Large icons");
    await expect(page.getByTestId("status-summary")).toContainText("items");
  });

  test("rows view expands folders inline into nested rows", async ({ page }) => {
    await openDocuments(page);
    await switchView(page, "Tree");
    const rows = page.getByTestId("rows-view");
    await expect(rows).toBeVisible();
    await rows.getByText("Projects", { exact: true }).click();
    await expect(rows.getByText("plan.md", { exact: true })).toBeVisible();
    await rows.getByText("Empty Folder", { exact: true }).click();
    await expect(page.getByTestId("rows-status-empty")).toHaveText("This folder is empty");
    await expect(page.getByTestId("rows-status-empty")).toHaveAttribute(
      "data-parent-path",
      /Projects[/\\]Empty Folder$/,
    );
    await rows.getByText("Projects", { exact: true }).click();
    await expect(rows.getByText("plan.md", { exact: true })).toHaveCount(0);
  });

  test("groups, collapses, stacks and navigates stacks with the keyboard", async ({ page }) => {
    await openDocuments(page);
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "Group by" }).hover();
    await page.getByRole("menuitem", { name: "Kind", exact: true }).click();
    await expect(page.getByTestId("group-header-kind:Folder")).toBeVisible();
    await page.getByTestId("group-header-kind:Folder").click();
    await expect(page.getByTestId("group-header-kind:Folder")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.getByText("Projects", { exact: true })).toHaveCount(0);
    await page.getByTestId("group-header-kind:Folder").click();
    await expect(page.getByText("Projects", { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId("status-group-label")).toContainText("Kind");

    await switchView(page, "Icons");
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Use Stacks" }).click();
    const folderStack = page.getByTestId("stack-kind:Folder");
    await expect(folderStack).toBeVisible();
    await folderStack.click();
    await expect(page.getByRole("button", { name: /All stacks/ })).toBeVisible();
    await expect(page.getByText("Projects", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: /All stacks/ }).click();
    await expect(page.getByTestId("stack-kind:Folder")).toBeVisible();

    await page.getByTestId("icons-view").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: /All stacks/ })).toBeVisible();
    await expect(page.getByText("setup.exe", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("stack-kind:Folder")).toBeVisible();
  });

  test("details columns, grouping, sizes and view options work", async ({ page }) => {
    await openDocuments(page);
    // Header context menu column chooser + fit columns.
    await page.getByRole("button", { name: "Size", exact: true }).click({ button: "right" });
    await expect(page.getByTestId("column-context-menu")).toBeVisible();
    await page.getByRole("menuitem", { name: "Dimensions", exact: true }).click();
    await expect(page.getByRole("columnheader", { name: /Dimensions/ })).toBeVisible();
    // Double-click resize divider auto-fits the Name column.
    await page.getByTestId("column-resize-name").dblclick();
    await page.getByRole("button", { name: "Size", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Reset column widths" }).click();

    // Group by tags and collapse; sticky header appears while scrolling a large group.
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "Group by" }).hover();
    await page.getByRole("menuitem", { name: "Tags", exact: true }).click();
    await expect(page.getByTestId("group-header-tag:Personal")).toBeVisible();
    await expect(page.getByTestId("group-header-tag:Untagged")).toBeVisible();

    // Show View Options: calculate all folder sizes and reset/defaults actions.
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: /Show View Options/ }).click();
    const dialog = page.getByTestId("view-options-dialog");
    await expect(dialog).toBeVisible();
    const sizesSwitch = dialog.getByRole("switch", { name: "Calculate all folder sizes" });
    if ((await sizesSwitch.getAttribute("aria-checked")) !== "true") await sizesSwitch.click();
    // Close dialog and verify the Projects folder size cell resolves asynchronously.
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("view-options-dialog")).toHaveCount(0);
    const projectsRow = page.locator('[role="row"]', { hasText: "Projects" }).first();
    await expect(projectsRow).toContainText("kB");
  });

  test("columns view navigates, previews and uses sibling menus; gallery previews items", async ({
    page,
  }) => {
    await openDocuments(page);
    await switchView(page, "Columns");
    await expect(page.getByTestId("columns-view")).toBeVisible();
    await page
      .getByTestId("columns-current")
      .getByText("Projects", { exact: true })
      .locator("xpath=ancestor::*[@data-entry-id]")
      .click();
    await expect(page.getByTestId("columns-current")).toContainText("plan.md");
    await page
      .getByTestId("columns-current")
      .getByText("plan.md", { exact: true })
      .locator("xpath=ancestor::*[@data-entry-id]")
      .click();
    await expect(page.getByTestId("columns-preview")).toContainText("plan.md");
    await expect(page.getByTestId("columns-preview")).toContainText("Path");
    // Sibling menu on the current folder header navigates to another folder.
    await page
      .getByTestId("columns-view")
      .getByRole("button", { name: /Show sibling folders of Projects/ })
      .click();
    await page.getByRole("menuitem", { name: "Reports" }).click();
    await expect(page.getByTestId("address-bar")).toContainText("Reports");
    // Keyboard Left returns to the parent folder and selects the child.
    await page.getByTestId("columns-view").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("address-bar")).not.toContainText("Reports");
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    // Gallery: preview, filmstrip selection, zoom and rotate.
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("columns-view")).toBeVisible();
    await switchView(page, "Gallery");
    const gallery = page.getByTestId("gallery-view");
    await expect(gallery).toBeVisible();
    await gallery.focus();
    await page.keyboard.press("p");
    await page.keyboard.press("h");
    await expect(page.getByTestId("gallery-metadata")).toContainText("PNG Image");
    await expect(page.getByTestId("gallery-metadata")).toContainText("1920 × 1080");
    await expect(
      page.getByTestId("gallery-preview").locator('[data-testid="preview-image"]'),
    ).toBeVisible();
    await gallery.getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByTestId("gallery-zoom")).toContainText("125%");
    await gallery.getByRole("button", { name: "Fit to window" }).click();
    await expect(page.getByTestId("gallery-zoom")).toContainText("100%");
    await gallery.getByTestId("gallery-rotate-right").click();
    const filmstripItem = page
      .locator('[data-testid^="filmstrip-item-"]', { hasText: "Projects" })
      .first();
    await filmstripItem.click();
    await expect(page.getByTestId("gallery-metadata")).toContainText("Projects");
  });

  test("columns view auto-scrolls newly opened columns into view when the stack overflows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await openDocuments(page);
    await switchView(page, "Columns");
    const columns = page.getByTestId("columns-view");
    await expect(page.getByTestId("columns-current")).toContainText("Projects");
    await expect
      .poll(() => columns.evaluate((element) => element.scrollWidth > element.clientWidth + 1))
      .toBe(true);

    const openFolder = async (name: string) => {
      await page
        .getByTestId("columns-current")
        .getByText(name, { exact: true })
        .locator("xpath=ancestor::*[@data-entry-id]")
        .click();
    };
    await openFolder("Projects");
    await expect(page.getByTestId("columns-current")).toContainText("plan.md");
    await openFolder("Empty Folder");
    await expect(page.getByTestId("columns-current").getByTestId("column-empty")).toBeVisible();

    // The smooth reveal must settle with the new current column fully visible
    // instead of clipped under the right border.
    await expect
      .poll(() =>
        columns.evaluate((viewport) => {
          const current = viewport.querySelector<HTMLElement>('[data-testid="columns-current"]');
          const column = current?.closest<HTMLElement>('[data-testid^="column-"]');
          if (!column) return Number.NEGATIVE_INFINITY;
          const viewportRect = viewport.getBoundingClientRect();
          const columnRect = column.getBoundingClientRect();
          return Math.min(
            columnRect.left - viewportRect.left,
            viewportRect.right - columnRect.right,
          );
        }),
      )
      .toBeGreaterThanOrEqual(-1);
  });

  test("visibility options, checkboxes, sidebar native icon fallback and settings toggles", async ({
    page,
  }) => {
    await openDocuments(page);
    // Show hidden items from Settings → Views (live).
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Views", exact: true }).click();
    await dialog.getByRole("switch", { name: "Show hidden items" }).click();
    await expect(
      dialog.getByRole("switch", { name: "Show protected operating system files (Windows)" }),
    ).toBeVisible();
    await dialog.getByRole("switch", { name: "Show item checkboxes" }).click();
    await dialog.getByRole("switch", { name: "Always show icons, never thumbnails" }).click();
    await dialog.getByRole("switch", { name: "Display file icon on thumbnails" }).isDisabled();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByText(".hidden-only", { exact: true }).first()).toBeVisible();
    const checkbox = page.getByRole("checkbox", { name: "Select notes.txt" }).first();
    await checkbox.click();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
    // Extensions hidden updates displayed labels live.
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Show file name extensions" }).click();
    await expect(page.getByText("notes", { exact: true }).first()).toBeVisible();
  });
});
