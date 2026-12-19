import { expect, type Page, test } from "@playwright/test";

async function renderHome(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
}

async function openDocuments(page: Page) {
  await renderHome(page);
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await expect(page.getByTestId("details-view")).toBeVisible();
  await expect(page.locator("[data-entry-id]", { hasText: "notes.txt" }).first()).toBeVisible();
}

function row(page: Page, name: string) {
  return page.locator("[data-entry-id]", { hasText: name }).first();
}

async function closeDialog(page: Page, testId: string) {
  const dialog = page.getByTestId(testId);
  await dialog
    .getByRole("button", { name: /^Close( dialog)?$/ })
    .last()
    .click();
  await expect(dialog).toHaveCount(0);
}

test.describe("Phase 14 power features", () => {
  test("dual pane, command palette, batch rename, power tools and advanced Quick Actions", async ({
    page,
  }) => {
    await openDocuments(page);

    // Dual pane split, independent navigation, pane switch and close split.
    await page.keyboard.press("Control+Shift+D");
    await expect(page.getByTestId("browser-pane-secondary")).toBeVisible();
    await expect(
      page
        .getByTestId("browser-pane-secondary")
        .locator("[data-entry-id]", { hasText: "notes.txt" }),
    ).toBeVisible();
    await page
      .getByTestId("browser-pane-secondary")
      .locator("[data-entry-id]", { hasText: "Reports" })
      .first()
      .dblclick();
    await expect(page.getByTestId("pane-header-secondary")).toContainText("Reports");
    await expect(page.getByTestId("pane-header-primary")).toContainText("Documents");
    await page.getByTestId("browser-pane-primary").click({ position: { x: 8, y: 8 } });
    await expect(page.getByTestId("browser-pane-primary")).toHaveAttribute(
      "data-active-pane",
      "true",
    );
    await page.getByTestId("close-split-pane").click();
    await expect(page.getByTestId("browser-pane-secondary")).toHaveCount(0);

    // Command palette: keyboard open, settings section, go-to shell alias, recents.
    await page.keyboard.press("Control+K");
    let palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await palette.getByTestId("command-palette-input").fill("batch rename");
    await expect(palette.getByTestId("command-palette-item-tool.batchRename")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);

    await page.keyboard.press("Control+Shift+P");
    palette = page.getByTestId("command-palette");
    await palette.getByTestId("command-palette-input").fill("shell:Downloads");
    await expect(palette.getByTestId("command-palette-item-goto:path")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("address-bar")).toContainText("Downloads");

    await page.keyboard.press("Control+K");
    palette = page.getByTestId("command-palette");
    await palette.getByTestId("command-palette-input").fill("new tab");
    await expect(palette.getByTestId("command-palette-item-tab.new")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(palette).toHaveCount(0);
    await page.keyboard.press("Control+K");
    palette = page.getByTestId("command-palette");
    await expect(palette.getByTestId("command-palette-item-tab.new")).toContainText(
      "Recent commands",
    );
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);

    // Back to Documents, then batch rename with live preview, execution and undo.
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await row(page, "notes.txt").click();
    await row(page, "budget.xlsx").click({ modifiers: ["Control"] });
    await row(page, "budget.xlsx").click({ button: "right" });
    await page.getByTestId("context-batch-rename").click();
    const batch = page.getByTestId("batch-rename-dialog");
    await expect(batch).toBeVisible();
    await batch.getByTestId("batch-find-input").fill("notes");
    await batch.getByTestId("batch-replace-input").fill("renamed");
    await expect(
      batch.locator('[data-testid^="batch-row-"][data-status="ok"]').first(),
    ).toContainText("renamed.txt");
    await expect(batch.getByTestId("batch-execute")).toContainText("Rename 1");
    await batch.getByTestId("batch-execute").click();
    await expect(batch.getByTestId("batch-result")).toContainText("Renamed 1 item(s)");
    await batch.getByTestId("batch-undo").click();
    await expect(batch.getByTestId("batch-result")).toHaveCount(0);
    await closeDialog(page, "batch-rename-dialog");

    // Power tools: duplicates, checksums, compare, disk usage, split/join and secure delete.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-power-tools").click();
    const tools = page.getByTestId("power-tools-dialog");
    await expect(tools).toBeVisible();
    await tools.getByTestId("duplicates-scan").click();
    await expect(tools.getByTestId("duplicate-group").first()).toContainText("2 copies");
    await tools.getByTestId("power-tab-checksums").click();
    const docsPath = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>('[data-testid="duplicates-roots"]');
      return input?.value ?? "";
    });
    const sep = docsPath.includes("\\") ? "\\" : "/";
    await tools.getByTestId("checksums-paths").fill(`${docsPath}${sep}notes.txt`);
    await tools.getByTestId("checksums-compute").click();
    await expect(tools.getByTestId("checksum-row-0")).toContainText("notes.txt");
    await tools.getByTestId("checksums-expected").fill("00000000");
    await tools.getByTestId("checksums-verify").click();
    await expect(tools.getByTestId("checksums-verify-result")).toContainText("does not match");
    await tools.getByTestId("power-tab-compare").click();
    await tools.getByTestId("compare-right").fill(`${docsPath} copy`);
    await tools.getByTestId("compare-run").click();
    await expect(tools.getByTestId("compare-row-0")).toBeVisible();
    await tools.getByTestId("power-tab-disk").click();
    await tools.getByTestId("disk-scan").click();
    await expect(tools.getByTestId("disk-treemap")).toBeVisible();
    await tools.getByTestId("power-tab-splitjoin").click();
    await tools.getByTestId("split-file-path").fill(`${docsPath}${sep}notes.txt`);
    await tools.getByTestId("split-run").click();
    await expect(tools.getByTestId("split-result")).toContainText("3 part(s)");
    await tools.getByTestId("power-tab-secure").click();
    await tools.getByTestId("secure-confirm").check();
    await expect(tools.getByTestId("secure-run")).toBeEnabled();
    await expect(tools.getByTestId("power-panel-secure")).toContainText(
      "no tool can guarantee physical erasure",
    );
    await closeDialog(page, "power-tools-dialog");

    // Advanced Quick Actions: image transform/markup + undo via context menu.
    await row(page, "photo2.png").click({ button: "right" });
    await page.getByTestId("context-quick-actions").click();
    await page.getByTestId("context-advanced-image").click();
    const advanced = page.getByTestId("advanced-actions-dialog");
    await expect(advanced).toBeVisible();
    await advanced.getByTestId("image-rotate-90").click();
    await advanced.getByTestId("image-resize-w").fill("320");
    await advanced.getByTestId("image-apply-transform").click();
    await expect(advanced.getByTestId("advanced-result")).toContainText("Saved");
    await advanced.getByTestId("image-save-markup").click();
    await expect(advanced.getByTestId("advanced-result")).toContainText("Saved annotated image");
    await advanced.getByTestId("advanced-undo").click();
    await expect(advanced.getByTestId("advanced-result")).toHaveCount(0);
    await closeDialog(page, "advanced-actions-dialog");

    // Folder color/icon palette and copy-to destination picker.
    await row(page, "notes.txt").click({ button: "right" });
    await page.getByTestId("context-folder-appearance").click();
    const appearance = page.getByTestId("folder-appearance-dialog");
    await appearance.getByTestId("folder-color-#ef4444").click();
    await appearance.getByTestId("folder-icon-1").click();
    await appearance.getByTestId("folder-label-input").fill("Important");
    await appearance.getByTestId("folder-appearance-apply").click();
    await expect(appearance).toHaveCount(0);

    await row(page, "notes.txt").click({ button: "right" });
    await page.getByTestId("context-copy-to").click();
    const copyDialog = page.getByTestId("copy-move-dialog");
    await expect(copyDialog.getByTestId("copy-move-destination")).not.toHaveValue("");
    await copyDialog.getByTestId("copy-move-submit").click();
    await expect(copyDialog).toHaveCount(0);
  });

  test("plugins, extras, keybindings, bookmarks, providers and This PC hubs", async ({ page }) => {
    await page.evaluate(() => {
      try {
        navigator;
      } catch {
        // no-op
      }
    });
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    await openDocuments(page);

    // Sidebar bookmark add.
    await page.getByTestId("sidebar-bookmark-add").click();
    await expect(page.locator('[data-testid^="sidebar-bookmark-bm-"]').first()).toContainText(
      "Documents",
    );

    // Select a file for plugin actions.
    await row(page, "notes.txt").click();

    // Settings -> Plugins: install samples, run action, preview provider, disable.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByTestId("settings-dialog");
    await settings.getByRole("button", { name: "Plugins", exact: true }).click();
    await expect(settings.getByTestId("settings-plugins-panel")).toBeVisible();
    await settings.getByTestId("plugins-install-samples").click();
    const card = settings.getByTestId("plugin-card-sample.hello");
    await expect(card).toContainText("filesystem:read");
    await settings.getByTestId("plugin-action-sample.hello-echo-info").click();
    await expect(settings.getByTestId("plugin-output")).toContainText("notes.txt");
    await settings.getByTestId("plugin-preview-sample.notes-preview-notes").click();
    await expect(settings.getByTestId("plugin-output")).toContainText("Mock note preview");

    // Extras: icon theme, workspace save, view preset save/apply.
    await settings.getByRole("button", { name: "Extras", exact: true }).click();
    await settings.getByTestId("extras-icon-theme").click();
    await page.getByRole("option", { name: "Monochrome outlines" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-icon-theme", "monochrome");
    await settings.getByTestId("workspace-name-input").fill("Work");
    await settings.getByTestId("workspace-save").click();
    await expect(settings.locator('[data-testid^="workspace-row-"]').first()).toContainText("Work");
    await settings.getByTestId("view-preset-name").fill("Compact");
    await settings.getByTestId("view-preset-save").click();
    await expect(settings.locator('[data-testid^="view-preset-"]').first()).toContainText(
      "Compact",
    );

    // Keybindings editor.
    await settings.getByRole("button", { name: "Keybindings", exact: true }).click();
    const combo = settings.getByTestId("keybinding-combo-commandPalette");
    await combo.fill("Ctrl+Shift+Y");
    await combo.fill("bad combo!!");
    await expect(settings.getByTestId("settings-keybindings-panel")).toContainText("not valid");
    await settings.getByTestId("keybinding-reset-commandPalette").click();

    // Providers: libraries/devices, index connectors, network mount schemes, WSL section.
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await expect(settings.getByTestId("settings-providers-panel")).toBeVisible();
    if (isWindows) {
      await expect(settings.getByTestId("provider-library-Documents")).toBeVisible();
      await expect(
        settings.getByTestId("provider-device-open-portable::{CLSID}\\mock-pixel"),
      ).toBeVisible();
    } else {
      await expect(settings.getByTestId("providers-libraries-empty")).toBeVisible();
    }
    await settings.getByTestId("provider-index-query").fill("roadmap");
    await settings.getByTestId("provider-index-search").click();
    await expect(settings.getByTestId("provider-index-results")).toContainText("roadmap.md");
    await settings.getByTestId("provider-connect-sftp").click();
    const network = page.getByTestId("network-connect-dialog");
    await expect(network.getByTestId("network-uri-input")).toHaveValue("sftp://");
    await closeDialog(page, "network-connect-dialog");
    if (await settings.isVisible()) await closeDialog(page, "settings-dialog");

    // This PC shows Libraries + portable device providers.
    await page.getByTestId("sidebar-computer").click();
    await expect(page.getByTestId("computer-hub")).toBeVisible();
    if (isWindows) {
      await expect(page.getByTestId("computer-libraries-section")).toContainText("Work Library");
      await expect(page.getByTestId("computer-portable-section")).toContainText("Mock Pixel 8");
    }
  });
});
