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
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
}

test.describe("Phase 12 Nearby Transfer, share, actions, Quick Actions and preferences", () => {
  test("sends via Nearby Transfer with pairing, uses Share, Quick Actions v2, custom actions and Job Center", async ({
    page,
  }) => {
    await openDocuments(page);

    // Consolidated Share submenu -> Nearby Transfer panel and device discovery.
    await row(page, "notes.txt").click({ button: "right" });
    const contextMenu = page.getByTestId("item-context-menu");
    await expect(contextMenu).toBeVisible();
    await page.getByTestId("context-share").click();
    await expect(page.getByTestId("context-share-os")).toBeVisible();
    await page.getByTestId("context-share-nearby").click();
    const nearby = page.getByTestId("nearby-dialog");
    await expect(nearby).toBeVisible();
    // Opening the panel never starts LAN discovery by itself; Refresh devices does.
    await expect(nearby.getByTestId("nearby-device-nearby-demo")).toHaveCount(0);
    await nearby.getByTestId("nearby-discover").click();
    await expect(nearby.getByTestId("nearby-device-nearby-demo")).toBeVisible();
    await expect(nearby.getByTestId("nearby-send-paths")).toContainText("notes.txt");

    // Wrong pairing code fails inline; the correct code completes the transfer.
    await nearby.getByTestId("nearby-send-nearby-demo").click();
    await nearby.getByTestId("nearby-pairing-code-input").fill("000000");
    await nearby.getByTestId("nearby-confirm-code").click();
    await expect(nearby.getByTestId("nearby-pairing-error")).toContainText(/did not match/i);
    await nearby.getByTestId("nearby-send-nearby-demo").click();
    await nearby.getByTestId("nearby-pairing-code-input").fill("123 456");
    await nearby.getByTestId("nearby-confirm-code").click();
    await expect(
      nearby.locator('[data-testid^="nearby-job-"][data-status="completed"]').first(),
    ).toBeVisible();
    await closeDialog(page, "nearby-dialog");

    // Job Center shows Nearby Transfer jobs.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-job-center").click();
    const jobCenter = page.getByTestId("job-center");
    await expect(jobCenter.getByTestId("job-center-nearby")).toBeVisible();
    await expect(jobCenter.locator('[data-testid^="nearby-job-"]').first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(jobCenter).toHaveCount(0);

    // Quick Actions v2: Create PDF from selected images and Convert image.
    await row(page, "photo2.png").click({ button: "right" });
    await page.getByTestId("context-quick-actions").click();
    await page.getByTestId("context-create-pdf").click();
    let quickDialog = page.getByTestId("quick-actions-dialog");
    await expect(quickDialog).toBeVisible();
    await quickDialog.getByTestId("quick-actions-name").fill("E2E Photos");
    await quickDialog.getByTestId("quick-actions-submit").click();
    await expect(quickDialog).toHaveCount(0);
    await expect(page.getByTestId("toast").filter({ hasText: "E2E Photos.pdf" })).toBeVisible();

    await row(page, "photo2.png").click({ button: "right" });
    await page.getByTestId("context-quick-actions").click();
    await page.getByTestId("context-convert-image").click();
    quickDialog = page.getByTestId("quick-actions-dialog");
    await expect(quickDialog).toBeVisible();
    await quickDialog.getByTestId("quick-actions-submit").click();
    await expect(quickDialog).toHaveCount(0);
    await expect(page.getByTestId("toast").filter({ hasText: /Converted 1 image/ })).toBeVisible();

    // Custom action manager: create, confirm dialog before external run.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settingsDialog = page.getByTestId("settings-dialog");
    await settingsDialog.getByRole("button", { name: "Actions", exact: true }).click();
    await expect(settingsDialog.getByTestId("settings-actions-panel")).toBeVisible();
    await settingsDialog.getByTestId("action-new").click();
    await settingsDialog.getByTestId("action-name-input").fill("E2E Echo");
    await settingsDialog.getByTestId("action-command-input").fill("echo");
    await settingsDialog.getByTestId("action-args-input").fill("{path}");
    await settingsDialog.getByTestId("action-shell-mode").check();
    await expect(settingsDialog.getByTestId("action-shell-warning")).toBeVisible();
    await settingsDialog.getByTestId("action-shell-mode").uncheck();
    await settingsDialog.getByTestId("action-save").click();
    await expect(settingsDialog.locator('[data-testid^="action-row-"]').first()).toContainText(
      "E2E Echo",
    );
    await expect(settingsDialog.getByTestId("action-builtin-builtin:open-terminal")).toBeVisible();
    await closeDialog(page, "settings-dialog");

    await row(page, "notes.txt").click({ button: "right" });
    await page.getByTestId("context-actions-submenu").click();
    await page.getByRole("menuitem", { name: "E2E Echo" }).click();
    const confirmDialog = page.getByTestId("action-confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByTestId("action-confirm-run").click();
    await expect(confirmDialog).toHaveCount(0);

    // Built-in Calculate SHA-256 opens the checksum result dialog.
    await row(page, "notes.txt").click({ button: "right" });
    await page.getByTestId("context-actions-submenu").click();
    await page.getByTestId("context-action-builtin:sha256").click();
    const hashDialog = page.getByTestId("hash-result-dialog");
    await expect(hashDialog).toBeVisible();
    await expect(hashDialog.getByTestId("hash-result-row-0").locator("code")).toHaveText(
      /^[0-9a-f]{64}$/,
    );
    await hashDialog.getByTestId("hash-result-close").click();
    await expect(hashDialog).toHaveCount(0);
  });

  test("onboarding, Home parity actions, toolbar customization, settings transfer and Help", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("kestrel.mock.firstRun", "true");
    });
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();

    // First-run onboarding choices are applied.
    const onboarding = page.getByTestId("onboarding-dialog");
    await expect(onboarding).toBeVisible();
    await onboarding.getByRole("radio", { name: "macOS-style" }).click();
    await onboarding.getByRole("radio", { name: "Dark" }).click();
    await onboarding.getByTestId("onboarding-index-home").check();
    await onboarding.getByTestId("onboarding-nearby").check();
    await onboarding.getByTestId("onboarding-finish").click();
    await expect(onboarding).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Windows Home parity: Pin to Start shell verb, pin favorite, open in new tab.
    await page.getByTestId("home-folder-desktop").click({ button: "right" });
    await expect(page.getByTestId("home-context-menu")).toBeVisible();
    if (isWindows) {
      await page.getByTestId("home-folder-pin-start-desktop").click();
      await expect
        .poll(async () =>
          page.evaluate(() => localStorage.getItem("kestrel.mock.shellInvokes") ?? ""),
        )
        .toContain("pinToStart");
    } else {
      await expect(page.getByTestId("home-folder-pin-start-desktop")).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
    await page.getByTestId("home-folder-desktop").click({ button: "right" });
    await page.getByTestId("home-folder-pin-favorite-desktop").click();
    const favorite = page.getByTestId("home-favorite-Desktop");
    await expect(favorite).toBeVisible();
    await favorite.click({ button: "right" });
    await page.getByTestId("home-favorite-open-tab").click();
    await expect(page.locator("[data-window-tab]")).toHaveCount(2);

    // Toolbar customization: hide/details, reorder settings, reset, labels never/auto.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-customize-toolbar").click();
    let customize = page.getByTestId("toolbar-customize-dialog");
    await expect(customize).toBeVisible();
    await customize.getByTestId("toolbar-toggle-details").uncheck();
    await customize.getByTestId("toolbar-up-settings").click();
    await closeDialog(page, "toolbar-customize-dialog");
    await expect(page.getByTestId("toolbar-command-details")).toHaveCount(0);
    await expect(page.getByTestId("toolbar-command-settings")).toBeVisible();

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-customize-toolbar").click();
    customize = page.getByTestId("toolbar-customize-dialog");
    await customize.getByTestId("toolbar-reset").click();
    await closeDialog(page, "toolbar-customize-dialog");
    await expect(page.getByTestId("toolbar-command-details")).toBeVisible();

    // Settings export/import restores the exported theme.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settingsDialog = page.getByTestId("settings-dialog");
    await settingsDialog.getByRole("button", { name: "Advanced", exact: true }).click();
    await settingsDialog.getByTestId("settings-export").click();
    await expect(settingsDialog.getByTestId("settings-transfer-notice")).toContainText(
      "settings-export",
    );
    await settingsDialog.getByRole("button", { name: "Appearance", exact: true }).click();
    await settingsDialog.getByRole("radio", { name: "Light" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await settingsDialog.getByRole("button", { name: "Advanced", exact: true }).click();
    await settingsDialog.getByTestId("settings-import").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await closeDialog(page, "settings-dialog");

    // F1 Help cheat sheet, guide/diagnostics and parity notes.
    await page.keyboard.press("F1");
    const help = page.getByTestId("help-dialog");
    await expect(help).toBeVisible();
    await expect(help.getByTestId("help-shortcuts")).toBeVisible();
    await help.getByTestId("help-tab-guide").click();
    await help.getByTestId("help-copy-diagnostics").click();
    await expect(help.getByText(/diagnostics.*\.zip/i)).toBeVisible();
    await help.getByTestId("help-tab-parity").click();
    await expect(help.getByTestId("help-parity")).toContainText("macOS");
    await page.keyboard.press("F1");
    await expect(help).toHaveCount(0);
  });
});
