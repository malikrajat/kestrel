import { expect, test } from "@playwright/test";

// Visual snapshots for light/dark themes and compact density (item 3.19).
// Playwright stores platform-suffixed baselines (-win32 / -linux).
test.describe("Phase 3 visual snapshots", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("icons light, icons dark and details compact render consistently", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();

    // Apply an explicit Light theme through Settings (also persists mock settings).
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    let dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
    await dialog.getByRole("radio", { name: "Light" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await page.getByTestId("view-switcher").click();
    await page.getByRole("menuitem", { name: "Icons", exact: true }).click();
    await expect(page.getByTestId("icons-view")).toBeVisible();
    await page.waitForTimeout(400);
    await expect(page).toHaveScreenshot("phase3-icons-light.png", {
      animations: "disabled",
      maxDiffPixelRatio: 0.03,
    });

    // Dark theme applied live.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
    await dialog.getByRole("radio", { name: "Dark" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.waitForTimeout(300);
    await expect(page).toHaveScreenshot("phase3-icons-dark.png", {
      animations: "disabled",
      maxDiffPixelRatio: 0.03,
    });

    // Compact density + light theme, restored via persisted mock settings.
    await page.evaluate(() => {
      const key = "kestrel.mock.settings.v1";
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const settings = JSON.parse(raw);
      settings.appearance.theme = "light";
      settings.appearance.density = "compact";
      localStorage.setItem(key, JSON.stringify(settings));
    });
    await page.reload();
    await expect(page.getByTestId("icons-view")).toBeVisible();
    await page.getByTestId("view-switcher").click();
    await page.getByRole("menuitem", { name: "Details", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await page.waitForTimeout(400);
    await expect(page).toHaveScreenshot("phase3-details-compact.png", {
      animations: "disabled",
      maxDiffPixelRatio: 0.03,
    });
  });
});
