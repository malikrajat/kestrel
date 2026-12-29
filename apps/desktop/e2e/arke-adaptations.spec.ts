import { expect, test } from "@playwright/test";

test.describe("Arke-inspired Git working-copy context", () => {
  test("shows merge state and conflicts in a mock repository folder", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await expect(page.getByTestId("vcs-context-bar")).toHaveCount(0);

    await page.getByText("Projects", { exact: true }).dblclick();
    const bar = page.getByTestId("vcs-context-bar");
    await expect(bar).toBeVisible();
    await expect(bar.getByTestId("vcs-branch")).toContainText("feature/quick-look");
    await expect(bar.getByTestId("vcs-operation")).toContainText("Merge in progress");
    await expect(bar.getByTestId("vcs-conflicts")).toContainText("1 conflict");
    await expect(bar.getByTestId("vcs-changed")).toContainText("1 changed");

    const view = page.getByTestId("details-view");
    const plan = view.locator("[data-entry-id]", { hasText: "plan.md" }).first();
    const notes = view.locator("[data-entry-id]", { hasText: "notes.txt" }).first();
    const budget = view.locator("[data-entry-id]", { hasText: "budget.xlsx" }).first();
    await expect(plan.getByTestId("vcs-mark-conflicted")).toHaveAttribute(
      "data-vcs-kind",
      "bothModified",
    );
    await expect(notes.getByTestId("vcs-mark-changed")).toHaveAttribute(
      "data-vcs-kind",
      "modified",
    );
    await expect(budget.getByTestId("vcs-mark-conflicted")).toHaveCount(0);
    await expect(budget.getByTestId("vcs-mark-changed")).toHaveCount(0);

    await bar.getByTestId("vcs-show-conflicts").click();
    await expect(plan).toHaveAttribute("aria-selected", "true");
    await expect(notes).toHaveAttribute("aria-selected", "false");
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    // The bar and marks survive switching to a different view.
    await page.getByTestId("view-switcher").click();
    await page.getByRole("menuitem", { name: "Icons", exact: true }).click();
    await expect(page.getByTestId("icons-view")).toBeVisible();
    await expect(page.getByTestId("vcs-context-bar")).toBeVisible();
    await expect(page.getByTestId("vcs-mark-conflicted")).toHaveAccessibleName(
      /Both sides changed/,
    );
  });
});
