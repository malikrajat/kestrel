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

test.describe("Explorer selection and command surface", () => {
  test("Columns view supports Ctrl+A, Ctrl+Click, Shift+Click and highlights the multi-selection", async ({
    page,
  }) => {
    await openDocuments(page);
    await switchView(page, "Columns");
    const current = page.getByTestId("columns-current");
    await expect(current).toBeVisible();
    const row = (name: string) => current.locator("[data-entry-id]", { hasText: name }).first();

    // Ctrl+Click toggles files/folders without leaving the current column.
    await row("notes.txt").click();
    await row("budget.xlsx").click({ modifiers: ["Control"] });
    await expect(page.getByTestId("status-summary")).toContainText("2 selected");
    await expect(row("notes.txt")).toHaveAttribute("aria-selected", "true");
    await expect(row("budget.xlsx")).toHaveAttribute("aria-selected", "true");

    // Ctrl+A in the focused column selects and highlights every item.
    await page.keyboard.press("Control+a");
    await expect(page.getByTestId("status-summary")).toContainText("11 selected");
    await expect(current.locator('[data-entry-id][aria-selected="true"]')).toHaveCount(11);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("status-summary")).not.toContainText("selected");

    // Ctrl+Click on a folder toggles selection instead of navigating.
    await row("Projects").click({ modifiers: ["Control"] });
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
    await expect(row("Projects")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("address-bar")).toContainText("Documents");

    await row("Reports").click({ modifiers: ["Control"] });
    await expect(page.getByTestId("status-summary")).toContainText("2 selected");
    await expect(row("Projects")).toHaveAttribute("aria-selected", "true");
    await expect(row("Reports")).toHaveAttribute("aria-selected", "true");

    // Shift+Click extends a range from the anchor without navigating.
    await page.keyboard.press("Escape");
    await row("notes.txt").click();
    await row("song1.mp3").click({ modifiers: ["Shift"] });
    await expect(page.getByTestId("status-summary")).not.toContainText("1 selected");
    await expect(row("notes.txt")).toHaveAttribute("aria-selected", "true");
    await expect(row("song1.mp3")).toHaveAttribute("aria-selected", "true");

    // Clicking empty column background clears the selection.
    await page.keyboard.press("Escape");
    await row("notes.txt").click();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");
    const currentBox = await current.boundingBox();
    if (!currentBox) throw new Error("missing columns current geometry");
    await page.mouse.click(
      currentBox.x + currentBox.width / 2,
      currentBox.y + currentBox.height - 12,
    );
    await expect(page.getByTestId("status-summary")).not.toContainText("selected");
  });

  test("top toolbar exposes Cut/Copy/Paste/Rename/Delete and Ctrl+Shift+N creates a folder", async ({
    page,
  }) => {
    await openDocuments(page);
    const cut = page.getByTestId("toolbar-command-cut");
    const copy = page.getByTestId("toolbar-command-copy");
    const paste = page.getByTestId("toolbar-command-paste");
    const rename = page.getByTestId("toolbar-command-rename");
    const remove = page.getByTestId("toolbar-command-delete");
    await expect(cut).toBeVisible();
    await expect(copy).toBeVisible();
    await expect(paste).toBeVisible();
    await expect(rename).toBeVisible();
    await expect(remove).toBeVisible();
    await expect(cut).toBeDisabled();
    await expect(copy).toBeDisabled();
    await expect(paste).toBeDisabled();
    await expect(rename).toBeDisabled();
    await expect(remove).toBeDisabled();
    await expect(cut).toHaveAttribute("title", "Cut (Ctrl+X)");
    // Disabled toolbar actions still show an explanatory hover tooltip.
    await cut.locator("..").hover();
    const cutTooltip = page.getByRole("tooltip");
    await expect(cutTooltip).toContainText("Cut");
    await expect(cutTooltip).toContainText("Ctrl+X");

    const notes = page.getByTestId("details-view").locator("[data-entry-id]", {
      hasText: "notes.txt",
    });
    await notes.click();
    await expect(cut).toBeEnabled();
    await expect(copy).toBeEnabled();
    await expect(rename).toBeEnabled();
    await expect(remove).toBeEnabled();

    await copy.click();
    await expect(paste).toBeEnabled();
    await expect(notes).not.toHaveAttribute("data-cut", "true");

    await rename.click();
    const renameInput = page.getByTestId("inline-rename-input");
    await expect(renameInput).toBeVisible();
    await expect(renameInput).toHaveValue("notes.txt");
    await renameInput.press("Escape");
    await expect(renameInput).toHaveCount(0);

    await page.keyboard.press("Control+Shift+N");
    const newFolderInput = page.getByTestId("inline-rename-input");
    await expect(newFolderInput).toBeVisible();
    await expect(newFolderInput).toHaveValue("New folder");
    await newFolderInput.press("Escape");
    await expect(newFolderInput).toHaveCount(0);

    await page.keyboard.press("F3");
    await expect(page.getByTestId("search-input")).toBeFocused();
  });
});
