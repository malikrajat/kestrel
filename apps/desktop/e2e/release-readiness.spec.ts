import { expect, test } from "@playwright/test";

const UPDATE_RESULT = {
  status: "update_available",
  currentVersion: "1.4.0",
  channel: "stable",
  repository: "malikrajat/kestrel",
  checkedAtMs: Date.UTC(2026, 11, 18, 12, 0),
  update: {
    version: "1.5.0",
    tag: "v1.5.0",
    name: "Kestrel 1.5.0",
    notes: "Preserves bookmarks, tags and updates with one click.",
    releaseUrl: "https://github.com/malikrajat/kestrel/releases/tag/v1.5.0",
    publishedAt: "2026-12-18T12:00:00Z",
    prerelease: false,
    asset: {
      name: "Kestrel_1.5.0_x64-setup.exe",
      url: "https://github.com/malikrajat/kestrel/releases/download/v1.5.0/Kestrel_1.5.0_x64-setup.exe",
      sizeBytes: 4 * 1024 * 1024,
      sha256: "a".repeat(64),
      kind: "exe",
      recommended: true,
    },
    assets: [],
  },
};

test.describe("Release readiness (mock IPC)", () => {
  test("startup detects a GitHub release, waits for confirmation and About & Updates is complete", async ({
    page,
  }) => {
    await page.addInitScript((result) => {
      window.localStorage.setItem("kestrel.mock.update", JSON.stringify(result));
    }, UPDATE_RESULT);
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();

    // Startup check opens the update popup and offers Download, but never
    // downloads anything before the user clicks.
    const updateDialog = page.getByTestId("update-dialog");
    await expect(updateDialog).toBeVisible({ timeout: 10_000 });
    await expect(updateDialog).toContainText("Kestrel 1.5.0 is available");
    await expect(updateDialog).toContainText("Preserves bookmarks, tags and updates");
    const availableToast = page.getByTestId("toast").last();
    await expect(availableToast).toContainText("Kestrel 1.5.0 is available");
    await expect(availableToast.getByRole("button", { name: "Download update" })).toBeVisible();
    await updateDialog.getByTestId("update-dialog-update").click();
    await expect(page.getByTestId("toast").last()).toContainText("Update installer launched");
    await expect(updateDialog).toBeHidden();

    // Fresh airy Finder-inspired tokens are applied.
    const palette = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        content: style.getPropertyValue("--bg-content").trim(),
        sidebar: style.getPropertyValue("--bg-sidebar").trim(),
        accent: style.getPropertyValue("--accent-default").trim(),
      };
    });
    expect(palette.content).toBe("#f6f7f9");
    expect(palette.sidebar).toBe("#eaecf0");
    expect(palette.accent).toBe("#0a7cff");

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "About & Updates", exact: true }).click();

    const hero = dialog.getByTestId("about-hero");
    await expect(hero).toContainText("Kestrel");
    await expect(hero).toContainText("v1.4.0");
    await expect(hero).toContainText("Built by Rajat Malik");
    await expect(hero).toContainText("MIT");
    await expect(hero).toContainText("Windows power. Finder flow. Kestrel speed.");
    await expect(hero.getByRole("button", { name: /kestrel\.rajatmalik\.dev/i })).toBeVisible();
    await expect(hero.getByRole("button", { name: /View source on GitHub/i })).toBeVisible();
    await expect(hero.getByRole("button", { name: "Report a bug" })).toBeVisible();

    const updates = dialog.getByTestId("about-updates");
    await expect(updates).toContainText("GitHub repository (owner/name)");
    await expect(updates.getByLabel("GitHub repository (owner/name)")).toHaveValue(
      "malikrajat/kestrel",
    );
    await expect(updates).toContainText("Kestrel 1.5.0");
    const available = updates.getByTestId("about-update-available");
    await expect(available).toContainText("Version 1.5.0 is available");
    await expect(available).toContainText("Preserves bookmarks, tags and updates");
    await expect(available.getByRole("button", { name: /Install & restart/i })).toBeVisible();

    const diagnostics = dialog.getByTestId("about-diagnostics");
    await expect(diagnostics).toContainText("ui-errors.log");
    await diagnostics.getByRole("button", { name: /Open logs folder/i }).click();
    await diagnostics.getByRole("button", { name: /Export diagnostics/i }).click();
    await expect(diagnostics).toContainText("kestrel-diagnostics-mock.zip");

    await dialog.getByRole("button", { name: "Close", exact: true }).click();
  });

  test("Columns view drills into nested folders column-wise and handles edge keys", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await page.getByTestId("view-switcher").click();
    await page.getByRole("menuitem", { name: "Columns", exact: true }).click();

    const columns = page.getByTestId("columns-view");
    const currentRow = (name: string) =>
      page.getByTestId("columns-current").locator("[data-entry-id]", { hasText: name }).first();

    await expect(columns).toBeVisible();
    await expect(page.getByTestId("columns-current")).toContainText("Projects");
    await columns.focus();
    await page.keyboard.press("ArrowDown");
    await expect(currentRow("Projects")).toHaveAttribute("aria-selected", "true");

    // Right opens the folder into the next column, keeping parent columns mounted.
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("columns-current")).toContainText("plan.md");
    const columnsNow = page.getByTestId("columns-view");
    expect(await columnsNow.locator('[data-testid^="column-"]').count()).toBeGreaterThan(1);
    await columnsNow.focus();

    await page.keyboard.press("End");
    await expect(currentRow("plan.md")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(currentRow("Empty Folder")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("b");
    await expect(currentRow("budget.xlsx")).toHaveAttribute("aria-selected", "true");

    // Left goes back up and reselects the child folder in its parent column.
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    await expect(currentRow("Projects")).toHaveAttribute("aria-selected", "true");
  });
});
