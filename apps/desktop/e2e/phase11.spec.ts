import { expect, type Page, test } from "@playwright/test";

async function renderHome(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
}

async function openDocuments(page: Page) {
  await renderHome(page);
  await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
  await expect(page.getByTestId("details-view")).toBeVisible();
}

function row(page: Page, name: string) {
  return page.locator("[data-entry-id]", { hasText: name }).first();
}

test.describe("Phase 11 archives, shortcuts/aliases, compress and extract", () => {
  test("browses archives, unlocks encrypted archives, extracts and compresses through Job Center", async ({
    page,
  }) => {
    await openDocuments(page);

    // Double-click archive: browse like a folder with breadcrumbs and columns.
    await row(page, "archive.zip").dblclick();
    await expect(page.getByTestId("archive-notice")).toBeVisible();
    await expect(page.getByTestId("archive-breadcrumb-0")).toContainText("archive.zip");
    await expect(page.getByRole("columnheader", { name: /Compressed size/i })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /Ratio/i })).toBeVisible();
    await expect(row(page, "docs")).toBeVisible();

    // Enter an inner folder and Quick Look an entry.
    await row(page, "docs").dblclick();
    await expect(row(page, "readme.txt")).toBeVisible();
    await expect(page.getByTestId("archive-breadcrumb-1")).toContainText("docs");
    await row(page, "readme.txt").click();
    await page.keyboard.press("Space");
    const quickLook = page.getByTestId("quicklook");
    await expect(quickLook).toBeVisible();
    await expect(quickLook).toContainText("Kestrel archive fixture");
    await quickLook.getByTestId("quicklook-close").click();
    await expect(quickLook).toHaveCount(0);

    // Up returns to the archive root; Show in Folder returns to the real parent.
    await page.getByRole("button", { name: "Up", exact: true }).click();
    await expect(row(page, "photo.png")).toBeVisible();
    await page.getByTestId("details-view").click({ button: "right", position: { x: 600, y: 520 } });
    await page.getByTestId("context-archive-show-in-folder").click();
    await expect(page.getByTestId("archive-notice")).toHaveCount(0);
    await expect(row(page, "archive.zip")).toHaveAttribute("aria-selected", "true");

    // Extract All with the destination/folder dialog; Show extracted files navigates.
    await row(page, "archive.zip").click({ button: "right" });
    await page.getByTestId("context-extract-all").click();
    const extract = page.getByTestId("extract-dialog");
    await expect(extract).toBeVisible();
    await extract.getByTestId("extract-folder-name").fill("archive-extracted");
    await expect(extract.getByTestId("extract-final-destination")).toContainText(
      /Documents[\\/]archive-extracted$/,
    );
    await extract.getByTestId("extract-submit").click();
    await expect(extract).toHaveCount(0);
    await expect(row(page, "docs")).toBeVisible();
    await expect(row(page, "photo.png")).toBeVisible();

    // Back to Documents: compress two files into an Archive.zip via context menu.
    await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
    await expect(row(page, "notes.txt")).toBeVisible();
    await row(page, "notes.txt").click();
    await page.keyboard.down("Control");
    await row(page, "budget.xlsx").click();
    await page.keyboard.up("Control");
    await row(page, "budget.xlsx").click({ button: "right" });
    await page.getByTestId("context-compress-submenu").click();
    await page.getByTestId("context-compress").click();
    const compress = page.getByTestId("compress-dialog");
    await expect(compress).toBeVisible();
    await expect(compress.getByTestId("compress-scan-summary")).toContainText(/2 file/);
    await compress.getByTestId("compress-name").fill("E2E Pack");
    await compress.getByTestId("compress-submit").click();
    await expect(compress).toHaveCount(0);
    const packed = row(page, "E2E Pack.zip");
    await expect(packed).toBeVisible();

    // Quick compress to 7z with conflict-safe naming.
    await row(page, "notes.txt").click();
    await row(page, "notes.txt").click({ button: "right" });
    await page.getByTestId("context-compress-submenu").click();
    await page.getByTestId("context-compress-7z").click();
    await expect(row(page, "notes.7z")).toBeVisible();

    // Encrypted archive: clear error for a missing/wrong password, unlock works.
    await row(page, "locked.zip").dblclick();
    const errorPanel = page.getByTestId("archive-error");
    await expect(errorPanel).toBeVisible();
    await expect(errorPanel).toContainText(/password-protected/i);
    await page.getByTestId("archive-password-input").fill("nope");
    await page.getByTestId("archive-unlock-button").click();
    await expect(page.getByTestId("archive-error")).toContainText(/incorrect/i);
    await page.getByTestId("archive-password-input").fill("secret");
    await page.getByTestId("archive-unlock-button").click();
    await expect(page.getByTestId("archive-notice")).toBeVisible();
    await expect(row(page, "photo.png")).toBeVisible();
  });

  test("creates shortcuts, follows folders, breaks/recovers links, pastes and makes aliases", async ({
    page,
  }) => {
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    const aliasExt = isWindows ? ".lnk" : ".desktop";
    await openDocuments(page);

    // New > Shortcut/Alias with target picker.
    await page.getByTestId("new-menu-button").click();
    await page.getByTestId("new-menu-shortcut").click();
    const dialog = page.getByTestId("new-shortcut-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("shortcut-browse-entry-Projects").click();
    await expect(dialog.getByTestId("shortcut-browse-entry-plan.md")).toBeVisible();
    await dialog.getByTestId("shortcut-choose-folder").click();
    await dialog.getByTestId("shortcut-name-input").fill("E2E Link");
    await dialog.getByTestId("shortcut-create").click();
    await expect(dialog).toHaveCount(0);
    const renameInput = page.getByTestId("inline-rename-input");
    await expect(renameInput).toBeVisible();
    await page.keyboard.press("Escape");
    const linkRow = row(page, `E2E Link${aliasExt}`);
    await expect(linkRow).toBeVisible();
    await expect(linkRow.getByTestId("entry-badge-shortcut")).toBeVisible();

    // Opening a folder shortcut navigates into its target.
    await linkRow.dblclick();
    await expect(row(page, "plan.md")).toBeVisible();
    await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
    await expect(row(page, "Projects")).toBeVisible();

    // Show Original reveals the target folder in its parent.
    await row(page, `E2E Link${aliasExt}`).click({ button: "right" });
    await page.getByTestId("context-show-original").click();
    await expect(row(page, "Projects")).toHaveAttribute("aria-selected", "true");

    // Capture the Projects path for broken-link recovery later.
    const projectsPath = await row(page, "Projects").getAttribute("data-drop-path");
    if (!projectsPath) throw new Error("Projects row is missing its drop path");

    // Break the seeded Desktop shortcut target (move todo.txt to Trash), then recover it.
    await page.locator('button[data-sidebar-item][data-drop-label="Desktop"]').first().click();
    await expect(row(page, "todo.txt")).toBeVisible();
    await row(page, "todo.txt").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to Trash" }).click();
    const confirm = page.getByTestId("trash-confirm");
    await confirm.getByTestId("trash-confirm-button").click();
    await expect(row(page, "todo.txt")).toHaveCount(0);
    await row(page, "Shortcut.lnk").dblclick();
    const broken = page.getByTestId("broken-link-dialog");
    await expect(broken).toBeVisible();
    await broken.getByTestId("broken-link-target-input").fill(projectsPath);
    await broken.getByTestId("broken-link-change").click();
    await expect(broken).toHaveCount(0);
    await row(page, "Shortcut.lnk").dblclick();
    await expect(row(page, "plan.md")).toBeVisible();

    // Paste Shortcut and Make Alias.
    await page.locator('button[data-sidebar-item][data-drop-label="Documents"]').first().click();
    await expect(row(page, "notes.txt")).toBeVisible();
    await row(page, "notes.txt").click();
    await page.keyboard.press("Control+c");
    await page.getByTestId("details-view").click({ button: "right", position: { x: 600, y: 520 } });
    await page.getByTestId("context-paste-shortcut").click();
    const pastedName = isWindows ? "notes.txt - Shortcut.lnk" : "notes.txt.desktop";
    await expect(row(page, pastedName)).toBeVisible();
    await row(page, "notes.txt").click({ button: "right" });
    await page.getByTestId("context-make-alias").click();
    if (!isWindows) {
      await page.getByTestId("context-make-alias-link").click();
    }
    const aliasName = isWindows ? "notes.txt - Shortcut (2).lnk" : "notes.txt (2).desktop";
    await expect(row(page, aliasName)).toBeVisible();
  });
});
