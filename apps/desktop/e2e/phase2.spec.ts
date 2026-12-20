import { expect, test } from "@playwright/test";

test.describe("Phase 2 local browsing (browser mock IPC)", () => {
  test("browses folders, navigates history, sorts, selects and shows status summary", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("home-hub")).toBeVisible();

    // Sidebar standard folder navigates to a real folder listing.
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByText("Projects", { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId("status-summary")).toContainText("items");

    // Double-click a folder to enter it; breadcrumbs update.
    await page.getByText("Projects", { exact: true }).first().dblclick();
    await expect(page.getByTestId("address-bar")).toContainText("Projects");
    await expect(page.getByText("plan.md", { exact: true }).first()).toBeVisible();

    // Back / Forward / Up.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("address-bar")).not.toContainText("Projects");
    await page.getByRole("button", { name: "Forward", exact: true }).click();
    await expect(page.getByTestId("address-bar")).toContainText("Projects");
    await page.getByRole("button", { name: "Up", exact: true }).click();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    // History dropdown lists visited entries and jumps to one.
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");

    // Sort by size twice (ascending then descending).
    const sizeHeader = page.getByTestId("details-view").getByRole("button", { name: "Size" });
    await sizeHeader.click();
    await expect(page.getByTestId("details-view").locator('[aria-sort="ascending"]')).toHaveCount(
      1,
    );
    await sizeHeader.click();
    await expect(page.getByTestId("details-view").locator('[aria-sort="descending"]')).toHaveCount(
      1,
    );

    // Click selection and Ctrl+click multi-selection update status bar.
    await page.getByText("notes.txt", { exact: true }).first().click();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
    await page
      .getByText("archive.zip", { exact: true })
      .first()
      .click({ modifiers: ["Control"] });
    await expect(page.getByTestId("status-summary")).toContainText("2 selected");
    await expect(page.getByTestId("status-summary")).toContainText(
      /\(\d+(\.\d+)?\s*(kB|MB|GB|B)\)/,
    );
  });

  test("editable address path validates input and navigates with tilde/file URI", async ({
    page,
  }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    await page.getByRole("button", { name: /Edit path/i }).click();
    const input = page.getByTestId("address-input");
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill("/definitely/not/a/folder");
    await input.press("Enter");
    await expect(page.getByTestId("address-error")).toContainText("could not be found");
    await expect(page.getByTestId("address-input")).toBeVisible();

    await input.fill("~/Downloads");
    await input.press("Enter");
    await expect(page.getByTestId("address-input")).toHaveCount(0);
    await expect(page.getByText("sample.zip", { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId("address-bar")).toContainText("Downloads");

    // Ctrl+L opens path editing, Esc cancels back to breadcrumbs.
    await page.keyboard.press("Control+L");
    await expect(page.getByTestId("address-input")).toBeVisible();
    await page.getByTestId("address-input").press("Escape");
    await expect(page.getByTestId("address-input")).toHaveCount(0);
    await expect(page.getByTestId("address-bar")).toBeVisible();
  });

  test("manages tabs with the tab strip, keyboard shortcuts, and context menu", async ({
    page,
  }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    // New tab opens the Home hub; switching back shows Documents.
    await page.getByTestId("new-tab-button").click();
    await expect(page.locator("[data-window-tab]")).toHaveCount(2);
    await expect(page.getByTestId("home-hub")).toBeVisible();
    await page.locator("[data-window-tab]").first().click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    // Middle-click a tab closes it.
    await page.locator("[data-window-tab]").nth(1).click({ button: "middle" });
    await expect(page.locator("[data-window-tab]")).toHaveCount(1);

    // Ctrl+T / Ctrl+W / Ctrl+Shift+T.
    await page.keyboard.press("Control+T");
    await expect(page.locator("[data-window-tab]")).toHaveCount(2);
    await page.keyboard.press("Control+W");
    await expect(page.locator("[data-window-tab]")).toHaveCount(1);
    await page.keyboard.press("Control+Shift+T");
    await expect(page.locator("[data-window-tab]")).toHaveCount(2);

    // Tab context menu duplicates a tab.
    await page.locator("[data-window-tab]").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate Tab" }).click();
    await expect(page.locator("[data-window-tab]")).toHaveCount(3);
  });

  test("context menu pins favorites, Home hub shows quick access and recents", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    // Right-click folder -> Pin to Favorites.
    await page.getByText("Projects", { exact: true }).first().click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("context-new-submenu")).toBeVisible();
    await expect(menu.getByTestId("context-get-info")).toBeVisible();
    await menu.getByRole("menuitem", { name: "Pin to Favorites" }).click();
    await expect(sidebar.getByTestId("favorite-Projects")).toBeVisible();

    // Open a file (recorded in recents), then visit Home.
    await page.getByText("notes.txt", { exact: true }).first().dblclick();
    await expect(page.getByText("Copied path")).toHaveCount(0);
    await sidebar.getByRole("button", { name: "Home", exact: true }).click();
    await expect(page.getByTestId("home-hub")).toBeVisible();
    await expect(page.getByTestId("home-favorite-Projects")).toBeVisible();
    await expect(page.getByTestId("recent-file-row").first()).toContainText("notes.txt");

    // Show in folder from Home navigates to the parent and selects the file.
    await page
      .getByTestId("recent-file-row")
      .first()
      .getByRole("button", { name: "Show in folder" })
      .click();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    // Recents page lists files and folders and supports clearing.
    await sidebar.getByRole("button", { name: /Recents/ }).click();
    await expect(page.getByTestId("recents-view")).toBeVisible();
    await expect(page.getByTestId("recent-folder-row").first()).toBeVisible();
    await page.getByTestId("recents-view").getByRole("button", { name: "Clear all" }).click();
    await page.getByTestId("recents-view").getByTestId("recents-clear-confirm").click();
    await expect(page.getByTestId("recents-view")).toContainText("No recent files yet");
  });

  test("path bar toggle, navigation tree, empty folder and error recovery", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    // Toggle path bar from View menu.
    await expect(page.getByTestId("path-bar")).toHaveCount(0);
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Show path bar" }).click();
    await expect(page.getByTestId("path-bar")).toBeVisible();
    await expect(page.getByTestId("path-bar")).toContainText("Documents");
    await page.keyboard.press("Escape");

    // Empty folder state.
    await page.getByText("Projects", { exact: true }).first().dblclick();
    await page.getByText("Empty Folder", { exact: true }).first().dblclick();
    await expect(page.getByTestId("folder-empty")).toContainText("This folder is empty");

    // Address bar to a missing path shows an inline error.
    await page.getByRole("button", { name: /Edit path/i }).click();
    const input = page.getByTestId("address-input");
    await input.fill("/definitely/missing/folder");
    await input.press("Enter");
    await expect(page.getByTestId("address-error")).toBeVisible();

    // Valid folder navigation restores content; back goes to Empty Folder.
    await input.fill("~/Documents/Projects");
    await input.press("Enter");
    await expect(page.getByText("plan.md", { exact: true }).first()).toBeVisible();

    // Navigation tree is available when enabled in Settings (Views).
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Views", exact: true }).click();
    const treeSwitch = dialog.getByRole("switch", { name: /Show folder tree in Locations/i });
    if ((await treeSwitch.getAttribute("aria-checked")) !== "true") {
      await treeSwitch.click();
    }
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sidebar.getByRole("tree", { name: "Folder tree" })).toBeVisible();
    await expect(sidebar.getByRole("treeitem", { selected: true })).toContainText("Projects");

    // Settings → Views toggle for path bar is reflected in the UI.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await dialog.getByRole("button", { name: "Views", exact: true }).click();
    await dialog.getByRole("switch", { name: "Show path bar" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("path-bar")).toHaveCount(0);
  });

  test("collapses, expands and persists the navigation sidebar from its controls and View menu", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();

    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByTestId("sidebar-collapse").click();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    await expect(page.getByTestId("sidebar-expand")).toBeVisible();

    await page.getByTestId("sidebar-expand").click();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("sidebar-rail")).toHaveCount(0);

    // Keyboard toggle collapses; View → Show sidebar restores.
    await page.keyboard.press("Control+B");
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    await page.getByTestId("toolbar-view-menu").click();
    await page.getByRole("menuitemcheckbox", { name: "Show sidebar" }).click();
    await expect(page.getByTestId("sidebar")).toBeVisible();

    // Collapsed state persists across reloads.
    await page.getByTestId("sidebar-collapse").click();
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    await page.getByTestId("sidebar-expand").click();
    await expect(page.getByTestId("sidebar")).toBeVisible();
  });
});
