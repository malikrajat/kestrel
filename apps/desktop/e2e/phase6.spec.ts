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

test.describe("Phase 6 create, rename, duplicate, properties and tags", () => {
  test("creates a folder inline, renames with extension confirmation, duplicates and undoes quietly", async ({
    page,
  }) => {
    await openDocuments(page);

    // New > Folder creates an inline placeholder with default name selected.
    await page.getByTestId("new-menu-button").click();
    await page.getByTestId("new-menu-folder").click();
    const renameInput = page.getByTestId("inline-rename-input");
    await expect(renameInput).toHaveValue("New folder");
    await renameInput.fill("Design docs");
    await renameInput.press("Enter");
    await expect(page.getByTestId("inline-rename-input")).toHaveCount(0);
    await expect(page.getByText("Design docs", { exact: true }).first()).toBeVisible();

    // Esc during inline creation removes the empty placeholder.
    await page.getByTestId("new-menu-button").click();
    await page.getByTestId("new-menu-folder").click();
    await expect(page.getByTestId("inline-rename-input")).toHaveValue("New folder");
    await page.getByTestId("inline-rename-input").press("Escape");
    await expect(page.getByTestId("inline-rename-input")).toHaveCount(0);
    await expect(page.getByText("New folder", { exact: true })).toHaveCount(0);

    // Inline rename validation stays open; extension change asks for confirmation.
    await (await row(page, "notes.txt")).click();
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("F2");
    const input = page.getByTestId("inline-rename-input");
    await expect(input).toHaveValue("notes.txt");
    await input.fill("");
    await input.press("Enter");
    await expect(page.getByTestId("inline-rename-error")).toContainText(/name is required/i);
    await input.fill("notes.pdf");
    await input.press("Enter");
    const extension = page.getByTestId("rename-extension-dialog");
    await expect(extension).toBeVisible();
    await extension.getByTestId("rename-extension-confirm").click();
    await expect(page.getByTestId("inline-rename-input")).toHaveCount(0);
    await expect(page.getByText("notes.pdf", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Control+z");
    await expect(page.getByText("notes.txt", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Control+y");
    await expect(page.getByText("notes.pdf", { exact: true }).first()).toBeVisible();

    // Duplicate via context menu -> copy selected; undo/redo via keyboard.
    await (await row(page, "notes.pdf")).click();
    await page.keyboard.press("Control+d");
    await expect(page.getByText("notes - Copy.pdf", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Control+z");
    await expect(page.getByText("notes - Copy.pdf", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Control+y");
    await expect(page.getByText("notes - Copy.pdf", { exact: true }).first()).toBeVisible();

    // Owner request: no toast notifications are visible for these actions.
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);
    await expect(page.locator('[aria-label="Notifications"] [role="alert"]')).toHaveCount(0);
  });

  test("New Folder With Items is one undoable step and opens inline rename on the new folder", async ({
    page,
  }) => {
    await openDocuments(page);
    const notes = await row(page, "notes.txt");
    const budget = await row(page, "budget.xlsx");
    await notes.click();
    await budget.click({ modifiers: ["Control"] });
    await page.getByTestId("new-menu-button").click();
    await page.getByTestId("new-menu-folder-with-items").click();
    const input = page.getByTestId("inline-rename-input");
    await expect(input).toHaveValue("New Folder With Items");
    await input.press("Escape");
    const details = page.getByTestId("details-view");
    await expect(details.getByText("New Folder With Items", { exact: true }).first()).toBeVisible();
    await (await row(page, "New Folder With Items")).dblclick();
    await expect(page.getByTestId("address-bar")).toContainText("New Folder With Items");
    await expect(details.getByText("notes.txt", { exact: true }).first()).toBeVisible();
    await expect(details.getByText("budget.xlsx", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Up", exact: true }).click();
    await expect(page.getByTestId("address-bar")).not.toContainText("New Folder With Items");
    await expect(details.getByText("Projects", { exact: true })).toBeVisible();
    await details.focus();
    await page.keyboard.press("Control+z");
    await expect(details.getByText("New Folder With Items", { exact: true })).toHaveCount(0);
    await expect(details.getByText("notes.txt", { exact: true }).first()).toBeVisible();
    await details.focus();
    await page.keyboard.press("Control+y");
    await expect(details.getByText("New Folder With Items", { exact: true }).first()).toBeVisible();
  });

  test("Get Info edits comments, tags and folder customization; tag view filters tagged items", async ({
    page,
  }) => {
    await openDocuments(page);
    await (await row(page, "notes.txt")).click();
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("Alt+Enter");
    const dialog = page.getByTestId("get-info-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("info-name")).toHaveText("notes.txt");

    // Comments.
    await dialog.getByRole("tab", { name: "Comments" }).click();
    await dialog.getByTestId("info-comments").fill("E2E comment");
    await dialog.getByTestId("info-comments-save").click();
    await expect(dialog.getByTestId("info-comments")).toHaveValue("E2E comment");

    // Tags checklist assigns Red.
    await dialog.getByRole("tab", { name: "Tags" }).click();
    await dialog.getByTestId("tag-assign-red").click();
    await expect(dialog.getByTestId("tag-assign-red")).toHaveAttribute("data-state", "checked");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    // Sidebar tag count and filtered Tag view.
    const sidebarTag = page.getByTestId("sidebar-tag-red");
    await expect(sidebarTag).toContainText("1");
    await sidebarTag.click();
    await expect(
      page.locator('[data-testid="details-view"]').getByText("notes.txt", { exact: true }),
    ).toBeVisible();
    await expect((await row(page, "notes.txt")).getByTestId("entry-tag-dots")).toHaveAttribute(
      "aria-label",
      "Red",
    );

    // Folder customization via Get Info Customize.
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByText("Projects", { exact: true }).first()).toBeVisible();
    await (await row(page, "Projects")).click({ button: "right" });
    await page.getByTestId("context-get-info").click();
    const folderDialog = page.getByTestId("get-info-dialog");
    await folderDialog.getByRole("tab", { name: "Customize" }).click();
    await folderDialog.getByText("Folder color").click();
    await folderDialog.getByTestId("folder-color").fill("#ff9500");
    await folderDialog.getByTestId("folder-label").fill("Client work");
    await folderDialog.getByTestId("folder-customize-apply").click();
    await expect(folderDialog.getByTestId("folder-label")).toHaveValue("Client work");
    await folderDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect((await row(page, "Projects")).getByTestId("entry-folder-label")).toHaveText(
      "Client work",
    );
  });
});
