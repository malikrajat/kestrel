import { expect, test } from "@playwright/test";

// Visual snapshots for Phase 7 Quick Look and docked panes in light/dark themes
// (item 7.09). Playwright stores platform-suffixed baselines (-win32 / -linux).
test.describe("Phase 7 visual snapshots", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Quick Look light and dark preview/details panes render consistently", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();

    // Explicit Light theme.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    let dialog = page.getByTestId("settings-dialog");
    await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
    await dialog.getByRole("radio", { name: "Light" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await page
      .getByTestId("details-view")
      .locator("[data-entry-id]", { hasText: "notes.txt" })
      .first()
      .click();
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("preview-text-wrap")).toContainText("Project notes");
    await page.waitForTimeout(350);
    await expect(page).toHaveScreenshot("phase7-quicklook-light.png", {
      animations: "disabled",
      maxDiffPixelRatio: 0.03,
    });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);

    // Dark theme with both docked panes open on an image.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    dialog = page.getByTestId("settings-dialog");
    await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
    await dialog.getByRole("radio", { name: "Dark" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page
      .getByTestId("details-view")
      .locator("[data-entry-id]", { hasText: "photo2.png" })
      .first()
      .click();
    await page.getByRole("button", { name: /Toggle Preview pane/i }).click();
    await page.getByRole("button", { name: /Toggle Details pane/i }).click();
    await expect(page.getByTestId("preview-pane").getByTestId("preview-image")).toBeVisible();
    await expect(page.getByTestId("details-pane")).toContainText("photo2.png");
    await page.waitForTimeout(450);
    await expect(page).toHaveScreenshot("phase7-panes-dark.png", {
      animations: "disabled",
      maxDiffPixelRatio: 0.03,
    });
  });
});
