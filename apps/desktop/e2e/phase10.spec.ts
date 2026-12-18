import { expect, type Page, test } from "@playwright/test";

async function renderHome(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
}

function readLog<T>(page: Page, key: string): Promise<T[]> {
  return page.evaluate((storageKey) => {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : [];
  }, key) as Promise<T[]>;
}

test.describe("Phase 10 drives, network, cloud and devices", () => {
  test("This PC hub, drive properties, cloud status/actions and Cloud & Network settings", async ({
    page,
  }) => {
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    await renderHome(page);
    await expect(page.getByTestId("home-drives-summary")).toBeVisible();
    await expect(page.getByTestId("home-cloud-summary")).toBeVisible();

    // This PC hub.
    await page.getByTestId("sidebar-computer").click();
    const hub = page.getByTestId("computer-hub");
    await expect(hub).toBeVisible();
    const driveGrid = hub.getByTestId("computer-drives");
    await expect(driveGrid).toBeVisible();
    if (isWindows) {
      await expect(hub.getByTestId("drive-card-C")).toContainText("Local Disk (C:)");
      await expect(hub.getByTestId("cloud-root-onedrive")).toBeVisible();
      await expect(hub.getByTestId("computer-map-network-drive")).toBeVisible();
    } else {
      await expect(hub.getByTestId("drive-card-dev-sdc1")).toContainText("SD Card");
      await expect(hub.getByTestId("cloud-root-nextcloud")).toBeVisible();
      await expect(hub.getByTestId("computer-connect-network")).toBeVisible();
    }
    // Capacity is exposed as an accessible progressbar.
    await expect(
      hub.getByTestId("computer-drives").getByRole("progressbar").first(),
    ).toHaveAttribute("aria-valuenow", /\d+/);
    // Keyboard navigation between drive cards.
    const firstDrive = hub.locator("[data-computer-card]").first();
    await firstDrive.focus();
    await page.keyboard.press("ArrowRight");
    await expect(hub.locator("[data-computer-card]").nth(1)).toBeFocused();
    await expect(hub.getByTestId("computer-portable-section")).toContainText("system file manager");
    await hub.getByTestId("computer-open-system-files").click();
    await expect
      .poll(
        async () =>
          (await readLog<{ path: string | null }>(page, "kestrel.mock.systemFileManagerCalls"))
            .length,
      )
      .toBe(1);

    // Drive properties: capacity, safe actions disabled for fixed drives, native tool confirmation.
    if (isWindows) {
      await hub.getByTestId("drive-properties-C").click();
    } else {
      await hub.locator('[data-testid^="drive-properties-"]').first().click();
    }
    const dialog = page.getByTestId("drive-properties-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("drive-properties-capacity")).toContainText("free");
    await expect(dialog.getByTestId("drive-action-eject")).toBeDisabled();
    await expect(dialog.getByTestId("drive-unsafe-explanation")).toBeVisible();
    const toolId = "format";
    await expect(dialog.getByTestId(`drive-tool-row-${toolId}`)).toBeVisible();
    await dialog.getByTestId(`drive-tool-run-${toolId}`).click();
    await expect(dialog.getByTestId("drive-tool-confirm")).toBeVisible();
    await dialog.getByTestId("drive-tool-confirm-yes").click();
    await expect(dialog.getByTestId("drive-tool-message")).toBeVisible();
    await expect
      .poll(
        async () => (await readLog<{ tool: string }>(page, "kestrel.mock.driveToolCalls")).length,
      )
      .toBe(1);
    if (isWindows) {
      await dialog.getByTestId("drive-mount-image-input").fill("C:\\images\\tools.iso");
      await dialog.getByTestId("drive-mount-image-button").click();
      await expect(dialog.getByTestId("drive-mount-image-message")).toBeVisible();
      await expect
        .poll(
          async () =>
            (await readLog<{ path: string }>(page, "kestrel.mock.mountImageCalls")).length,
        )
        .toBe(1);
    }
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // Cloud root status in the folder view.
    const cloudProvider = isWindows ? "onedrive" : "nextcloud";
    const onlineFile = isWindows ? "online-report.docx" : "remote-sync-item.nextcloud";
    await page.getByTestId(`sidebar-cloud-${cloudProvider}`).click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    const onlineRow = page.locator("[data-entry-id]", { hasText: onlineFile }).first();
    await expect(onlineRow).toBeVisible();
    await expect(onlineRow.getByTestId("entry-badge-online-only")).toBeVisible();
    await expect(onlineRow.getByTestId("entry-cloud-online-column")).toBeVisible();
    if (isWindows) {
      await onlineRow.click({ button: "right" });
      const menu = page.getByTestId("item-context-menu");
      await expect(menu.getByTestId("context-cloud-actions")).toBeVisible();
      await menu.getByTestId("context-cloud-actions").click();
      const content = page.getByTestId("context-cloud-actions-content");
      await expect(content.getByTestId("context-cloud-action-shell:70")).toHaveText(
        "Always keep on this device",
      );
      await content.getByTestId("context-cloud-action-shell:70").click();
      await expect
        .poll(
          async () =>
            (await readLog<{ commandId: number }>(page, "kestrel.mock.shellInvokes")).length,
        )
        .toBe(1);
      await expect(onlineRow.getByTestId("entry-badge-cloud-keep")).toBeVisible();
    } else {
      await onlineRow.click({ button: "right" });
      const menu = page.getByTestId("item-context-menu");
      await menu.getByTestId("context-cloud-actions").click();
      const content = page.getByTestId("context-cloud-actions-content");
      await expect(content.getByTestId("context-cloud-action-open-folder")).toHaveText(
        "Open provider folder",
      );
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }

    // Settings → Cloud & Network.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByTestId("settings-dialog");
    await settings.getByRole("button", { name: "Cloud & Network", exact: true }).click();
    const panel = page.getByTestId("settings-cloud-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId(`settings-cloud-root-${cloudProvider}`)).toBeVisible();
    const hideRoot = panel.getByTestId(`settings-cloud-root-${cloudProvider}`).getByRole("switch");
    await expect(hideRoot).toHaveAttribute("data-state", "checked");
    await hideRoot.click();
    await expect(hideRoot).toHaveAttribute("data-state", "unchecked");
    await expect(page.getByTestId(`sidebar-cloud-${cloudProvider}`)).toHaveCount(0);
    await hideRoot.click();
    await expect(page.getByTestId(`sidebar-cloud-${cloudProvider}`)).toBeVisible();

    const home = isWindows ? "C:\\Users\\Mock" : "/home/mock";
    await panel.getByTestId("cloud-add-path").fill(`${home}${isWindows ? "\\" : "/"}Downloads`);
    await panel.getByTestId("cloud-add-label").fill("Downloads Sync");
    await panel.getByTestId("cloud-add-submit").click();
    await expect(panel.getByTestId("settings-cloud-root-generic-custom")).toContainText(
      "Downloads Sync",
    );
    await expect(page.getByTestId("sidebar-cloud-generic")).toContainText("Downloads Sync");
    await panel.getByTestId("settings-cloud-remove-custom").click();
    await expect(panel.getByTestId("settings-cloud-root-generic-custom")).toHaveCount(0);
    await expect(panel).toContainText("Apple's iCloud for Windows");
    await settings.getByRole("button", { name: "About & Updates", exact: true }).click();
    await expect(page.getByTestId("about-cloud-note")).toContainText("iCloud Drive");
    await expect(page.getByTestId("about-cloud-note")).toContainText("Apple account");
  });

  test("Network hub discovery, Map/Connect dialog, recent servers and disconnect", async ({
    page,
  }) => {
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    await renderHome(page);
    await page.getByTestId("sidebar-network").click();
    const hub = page.getByTestId("network-hub");
    await expect(hub).toBeVisible();
    await expect(hub).toContainText("NAS");

    if (isWindows) {
      await expect(hub.getByTestId("network-resource-nas")).toBeVisible();
      await expect(hub.getByTestId("network-map")).toBeVisible();
      await hub.getByTestId("network-map").click();
      const dialog = page.getByTestId("network-connect-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("network-security-note")).toContainText("Credential Manager");
      await dialog.getByTestId("network-uri-input").fill("\\\\NAS\\Photos");
      await dialog.getByTestId("network-connect-submit").click();
      await expect(page.getByTestId("details-view")).toBeVisible();
      await expect(page.getByText("sunset.jpg").first()).toBeVisible();
      await expect(page.getByTestId("address-bar")).toContainText("\\\\NAS\\Photos");
      await expect(page.getByTestId("sidebar")).toContainText("Photos (F:)");

      await page.getByTestId("sidebar-network").click();
      const hub2 = page.getByTestId("network-hub");
      await expect(hub2.getByTestId("network-mapped-F")).toContainText("Photos (F:)");
      await expect(hub2.getByTestId("network-recent-row")).toContainText("\\\\NAS\\Photos");
      await hub2.getByTestId("network-mapped-disconnect-F").click();
      await expect(hub2.getByTestId("network-mapped-F")).toHaveCount(0);
      await hub2.getByTestId("network-recent-clear").click();
      await expect(hub2.getByTestId("network-recent-empty")).toBeVisible();
    } else {
      await expect(hub.getByTestId("network-resource-nas-local")).toBeVisible();
      await expect(hub.getByTestId("network-connect")).toBeVisible();
      await hub.getByTestId("network-connect").click();
      const dialog = page.getByTestId("network-connect-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("network-security-note")).toContainText("keyring");
      await dialog.getByTestId("network-uri-input").fill("smb://nas.local/Photos");
      await dialog.getByTestId("network-username-input").fill("rajat");
      await dialog.getByTestId("network-connect-submit").click();
      await expect(page.getByTestId("details-view")).toBeVisible();
      await expect(page.getByText("sunset.jpg").first()).toBeVisible();
      await expect(page.getByTestId("address-bar")).toContainText("smb://nas.local/Photos");
      await page.getByTestId("sidebar-network").click();
      const hub2 = page.getByTestId("network-hub");
      await expect(hub2.getByTestId("network-recent-row")).toContainText("smb://nas.local/Photos");
      await hub2.getByTestId("network-recent-clear").click();
      await expect(hub2.getByTestId("network-recent-empty")).toBeVisible();
    }
  });
});
