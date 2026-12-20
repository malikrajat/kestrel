import { expect, type Page, test } from "@playwright/test";

async function openSidebarFolder(page: Page, name: string) {
  await page.getByTestId("sidebar").getByRole("button", { name, exact: true }).first().click();
  await expect(page.getByTestId("details-view")).toBeVisible();
}

async function openDocuments(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
  await openSidebarFolder(page, "Documents");
}

function row(page: Page, name: string) {
  return page.getByTestId("details-view").locator("[data-entry-id]", { hasText: name }).first();
}

async function openQuickLookOn(page: Page, name: string) {
  await row(page, name).click();
  const details = page.getByTestId("details-view");
  await details.focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("quicklook")).toBeVisible();
}

test.describe("Phase 7 preview, Quick Look, panes and Quick Actions", () => {
  test("Space opens Quick Look across text, Markdown, image, PDF, archive and Office files; arrows navigate; Esc restores focus", async ({
    page,
  }) => {
    await openDocuments(page);

    await openQuickLookOn(page, "notes.txt");
    await expect(page.getByTestId("preview-text-wrap")).toContainText("Project notes");
    await expect(page.getByTestId("quicklook-position")).toContainText(/of \d+/);

    // Arrow navigation moves the underlying folder selection and live-updates preview.
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("quicklook-panel")).toContainText("photo2.png");
    await expect(page.getByTestId("preview-image")).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("preview-text-wrap")).toContainText("Project notes");

    // Full-screen toggle via Alt+Shift+Space while open.
    await page.keyboard.press("Alt+Shift+Space");
    await expect(page.getByTestId("quicklook")).toHaveAttribute("data-fullscreen", "true");
    await page.keyboard.press("Alt+Shift+Space");
    await expect(page.getByTestId("quicklook")).toHaveAttribute("data-fullscreen", "false");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
    await expect(page.getByTestId("details-view")).toBeFocused();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    // Markdown preview is sanitized in the real browser.
    await row(page, "Projects").dblclick();
    await expect(page.getByTestId("address-bar")).toContainText("Projects");
    await openQuickLookOn(page, "plan.md");
    const markdown = page.getByTestId("preview-markdown");
    await expect(markdown).toContainText("Weekly plan");
    await expect(markdown.locator("script")).toHaveCount(0);
    await expect(markdown.locator("img")).toHaveCount(0);
    await expect(markdown.locator('a[href^="https://rajatmalik.dev"]')).toHaveCount(1);
    expect(await markdown.innerHTML()).not.toContain("evil.example");
    expect(await markdown.innerHTML()).not.toContain("javascript:");
    // Preview / Raw source switch shows the actual Markdown text.
    await page.getByTestId("preview-mode-raw").click();
    await expect(page.getByTestId("preview-markdown-source")).toContainText("# Weekly plan");
    await expect(page.getByTestId("preview-markdown")).toHaveCount(0);
    await page.getByTestId("preview-mode-rendered").click();
    await expect(page.getByTestId("preview-markdown")).toContainText("Weekly plan");
    await page.keyboard.press("Escape");

    // Archive + Office built-in previews.
    await openSidebarFolder(page, "Documents");
    await openQuickLookOn(page, "archive.zip");
    await expect(page.getByTestId("preview-archive")).toContainText("readme.txt");
    await page.keyboard.press("Escape");
    await openQuickLookOn(page, "budget.xlsx");
    await expect(page.getByTestId("preview-office")).toContainText("Summary");
    await expect(page.getByTestId("preview-office")).toContainText("Coffee");
    await page.keyboard.press("Escape");

    // PDF via bundled local PDF.js: page canvas, selectable text layer, search.
    await row(page, "Reports").dblclick();
    await expect(page.getByTestId("address-bar")).toContainText("Reports");
    await openQuickLookOn(page, "report.pdf");
    await expect(page.getByTestId("preview-pdf")).toBeVisible();
    await expect(page.getByTestId("pdf-canvas")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("pdf-text-layer")).toContainText("Hello PDF preview");
    await page.getByTestId("pdf-search").fill("Hello");
    await page.getByTestId("pdf-search").press("Enter");
    await expect(page.getByTestId("pdf-search-status")).toContainText(/match/i);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
  });

  test("multi-selection index sheet, slideshow autoplay, backdrop close and Quick Look setting", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await openSidebarFolder(page, "Pictures");
    await row(page, "photo1.jpg").click();
    await row(page, "photo2.png").click({ modifiers: ["Control"] });
    await expect(page.getByTestId("status-summary")).toContainText("2 selected");
    const details = page.getByTestId("details-view");
    await details.focus();
    await page.keyboard.press("Space");
    const index = page.getByTestId("quicklook-index");
    await expect(index).toBeVisible();
    await expect(index.getByTestId("quicklook-index-item")).toHaveCount(2);

    // Slideshow interval set to the minimum 500 ms via Settings → Preview.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByTestId("settings-dialog");
    await dialog.getByRole("button", { name: "Preview", exact: true }).click();
    const interval = dialog.getByLabel(/Slideshow interval/);
    await interval.fill("500");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await details.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("quicklook-index")).toBeVisible();
    await page.getByTestId("quicklook-slideshow").click();
    await expect(page.getByTestId("quicklook-index")).toHaveCount(0);
    await expect(page.getByTestId("preview-image")).toBeVisible();
    const before = await page.getByTestId("quicklook-panel").textContent();
    await expect
      .poll(async () => page.getByTestId("quicklook-panel").textContent(), { timeout: 4000 })
      .not.toBe(before);

    // Clicking the dimmed backdrop closes Quick Look.
    await page.getByTestId("quicklook-backdrop").click({ position: { x: 8, y: 8 } });
    await expect(page.getByTestId("quicklook")).toHaveCount(0);

    // Disabling Quick Look in Settings makes Space a no-op.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog2 = page.getByTestId("settings-dialog");
    await dialog2.getByRole("button", { name: "Preview", exact: true }).click();
    await dialog2.getByRole("switch", { name: /Enable Quick Look/ }).click();
    await dialog2.getByRole("button", { name: "Close", exact: true }).click();
    await details.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
  });

  test("Preview and Details panes follow selection, handle multi/folders, persist and overlay on narrow windows", async ({
    page,
  }) => {
    await openDocuments(page);
    await page.getByRole("button", { name: /Toggle Preview pane/i }).click();
    await expect(page.getByTestId("preview-pane")).toBeVisible();
    await expect(page.getByTestId("preview-pane-empty")).toBeVisible();

    await row(page, "notes.txt").click();
    await expect(page.getByTestId("preview-pane").getByTestId("preview-text-wrap")).toContainText(
      "Project notes",
    );

    // Rapid arrow keying: final preview matches the final selection (no stale render).
    const details = page.getByTestId("details-view");
    await details.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("preview-pane").getByTestId("preview-image")).toBeVisible();
    await expect(page.getByTestId("preview-pane").getByTestId("preview-text-wrap")).toHaveCount(0);

    await page.getByRole("button", { name: /Toggle Details pane/i }).click();
    await expect(page.getByTestId("details-pane")).toBeVisible();
    await row(page, "notes.txt").click();
    await row(page, "budget.xlsx").click({ modifiers: ["Control"] });
    await expect(page.getByTestId("preview-multi-summary")).toContainText("2 items selected");
    await expect(page.getByTestId("details-multi-count")).toHaveText("2");

    // Folder preview + details metadata + recursive size on demand + tags quick edit.
    await row(page, "Projects").click();
    await expect(page.getByTestId("preview-folder")).toContainText("Projects");
    await expect(page.getByTestId("details-name")).toHaveText("Projects");
    await expect(page.getByTestId("details-metadata")).toContainText("File folder");
    const sizeBefore = await page.getByTestId("details-folder-size").textContent();
    await page.getByTestId("details-calculate-size").click();
    await expect
      .poll(async () => page.getByTestId("details-folder-size").textContent())
      .not.toBe(sizeBefore);
    await page.getByTestId("tag-assign-red").click();
    await expect(page.getByTestId("tag-assign-red")).toHaveAttribute("data-state", "checked");

    // Resize the preview pane with the keyboard separator and verify persistence after reload.
    const separator = page.getByRole("separator", { name: "Preview" });
    await separator.focus();
    const widthBefore = await separator.getAttribute("aria-valuenow");
    await page.keyboard.press("ArrowLeft");
    const widthAfter = await separator.getAttribute("aria-valuenow");
    expect(Number(widthAfter)).toBeGreaterThan(Number(widthBefore));
    await page.waitForTimeout(350);
    await page.reload();
    await expect(page.getByTestId("browser-workspace")).toBeVisible();
    await expect(page.getByTestId("preview-pane")).toBeVisible();
    await expect(page.getByTestId("details-pane")).toBeVisible();
    const restoredSeparator = page.getByRole("separator", { name: "Preview" });
    await expect(restoredSeparator).toHaveAttribute("aria-valuenow", widthAfter ?? "");

    // Narrow viewports render panes as an overlay without losing state.
    await page.setViewportSize({ width: 900, height: 760 });
    await expect(page.getByTestId("app-shell")).toHaveAttribute("data-panes-overlay", "true");
    await expect(page.getByTestId("right-panes-overlay")).toBeVisible();
    await expect(page.getByTestId("preview-pane")).toBeVisible();
    await expect(page.getByTestId("details-pane")).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId("app-shell")).toHaveAttribute("data-panes-overlay", "false");
  });

  test("Quick Actions rotate/save-copy/undo work from Quick Look, context menu and Gallery; cache management clears caches", async ({
    page,
  }) => {
    await openDocuments(page);
    await openQuickLookOn(page, "photo2.png");
    const previewImage = page.getByTestId("preview-image");
    await expect(previewImage).toBeVisible();
    const before = await previewImage.getAttribute("src");
    expect(decodeURIComponent(before ?? "")).toContain("· 0°");

    await page.getByTestId("quicklook-rotate-right").click();
    await expect
      .poll(async () => decodeURIComponent((await previewImage.getAttribute("src")) ?? ""))
      .toContain("· 90°");
    await expect(page.getByTestId("quicklook-undo-rotate")).toBeEnabled();
    await page.getByTestId("quicklook-save-copy").click();
    await page.getByTestId("quicklook-close").click();
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
    await expect(row(page, "photo2 - Rotated.png")).toBeVisible();

    // Undo rotation via Ctrl+Z when no operation history entry exists.
    await row(page, "photo2.png").click();
    const details = page.getByTestId("details-view");
    await details.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("preview-image")).toBeVisible();
    await page.getByTestId("quicklook-undo-rotate").click();
    await expect
      .poll(async () =>
        decodeURIComponent((await page.getByTestId("preview-image").getAttribute("src")) ?? ""),
      )
      .toContain("· 0°");
    await page.keyboard.press("Escape");

    // Context menu Quick Actions rotates left.
    await row(page, "photo2.png").click({ button: "right" });
    await page.getByTestId("context-quick-actions").click();
    await page.getByTestId("context-rotate-left").click();
    await row(page, "photo2.png").click();
    await details.focus();
    await page.keyboard.press("Space");
    await expect
      .poll(async () =>
        decodeURIComponent((await page.getByTestId("preview-image").getAttribute("src")) ?? ""),
      )
      .toContain("· 270°");
    await page.keyboard.press("Escape");

    // Gallery rotate + undo and Quick Look launch.
    await page.getByTestId("view-switcher").click();
    await page.getByRole("menuitem", { name: "Gallery", exact: true }).click();
    await expect(page.getByTestId("gallery-view")).toBeVisible();
    await expect(page.getByTestId("gallery-preview").getByTestId("preview-image")).toBeVisible();
    await page.getByTestId("gallery-rotate-right").click();
    await expect(page.getByTestId("gallery-undo-rotate")).toBeVisible();
    await expect
      .poll(async () =>
        decodeURIComponent(
          (await page
            .getByTestId("gallery-preview")
            .getByTestId("preview-image")
            .getAttribute("src")) ?? "",
        ),
      )
      .toContain("· 0°");
    await page.getByTestId("gallery-undo-rotate").click();
    await expect
      .poll(async () =>
        decodeURIComponent(
          (await page
            .getByTestId("gallery-preview")
            .getByTestId("preview-image")
            .getAttribute("src")) ?? "",
        ),
      )
      .toContain("· 270°");
    await page.getByTestId("gallery-quicklook").click();
    await expect(page.getByTestId("quicklook")).toBeVisible();
    await page.keyboard.press("Escape");

    // Settings → Preview cache status and clear.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByTestId("settings-dialog");
    await dialog.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(dialog.getByTestId("preview-cache-status")).toBeVisible();
    await expect(dialog.getByTestId("preview-cache-total")).toContainText(/B/);
    await dialog.getByTestId("preview-cache-clear").click();
    await expect(dialog.getByTestId("preview-cache-cleared")).toContainText("Cleared");
    await expect(dialog.getByTestId("preview-cache-total")).toContainText(/B/);
    // Quiet notifications only: no toast for routine preview/rotate/cache actions.
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);
    await expect(page.locator('[aria-label="Notifications"] [role="alert"]')).toHaveCount(0);
  });
});
