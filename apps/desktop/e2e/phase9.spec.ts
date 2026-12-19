import { expect, type Page, test } from "@playwright/test";

async function openDocuments(page: Page) {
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

async function row(page: Page, name: string) {
  return page.locator("[data-entry-id]", { hasText: name }).first();
}

function readLog<T>(page: Page, key: string): Promise<T[]> {
  return page.evaluate((storageKey) => {
    const raw = localStorage.getItem(storageKey);
    return raw ? JSON.parse(raw) : [];
  }, key) as Promise<T[]>;
}

test.describe("Phase 9 Windows shell and Linux desktop integration", () => {
  test("context menu terminal/share commands, Show more options and WSL sidebar", async ({
    page,
  }) => {
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    await openDocuments(page);
    const notes = await row(page, "notes.txt");
    await notes.click({ button: "right" });
    const menu = page.getByTestId("item-context-menu");
    await expect(menu).toBeVisible();

    await menu.getByTestId("context-open-terminal").click();
    await page.getByTestId("context-terminal-windows-terminal").click();
    await expect
      .poll(
        async () =>
          (await readLog<{ path: string; terminalId: string }>(page, "kestrel.mock.terminalCalls"))
            .length,
      )
      .toBe(1);
    const terminalCalls = await readLog<{ path: string; terminalId: string }>(
      page,
      "kestrel.mock.terminalCalls",
    );
    expect(terminalCalls[0]?.path).toContain("notes.txt");
    expect(terminalCalls[0]?.terminalId).toBe("windows-terminal");

    // Open in Editor lists detected IDEs and launches the chosen one.
    await (await row(page, "notes.txt")).click({ button: "right" });
    const editorMenu = page.getByTestId("item-context-menu");
    await expect(editorMenu).toBeVisible();
    await editorMenu.getByTestId("context-open-editor").click();
    await page.getByTestId("context-editor-cursor").click();
    await expect
      .poll(
        async () => (await readLog<{ editorId: string }>(page, "kestrel.mock.editorCalls")).length,
      )
      .toBe(1);
    const editorCalls = await readLog<{ editorId: string; paths: string[] }>(
      page,
      "kestrel.mock.editorCalls",
    );
    expect(editorCalls[0]?.editorId).toBe("cursor");
    expect(editorCalls[0]?.paths[0]).toContain("notes.txt");

    await (await row(page, "notes.txt")).click({ button: "right" });
    await page.getByTestId("context-share").click();
    await page.getByTestId("context-share-os").click();
    await expect
      .poll(
        async () => (await readLog<{ paths: string[] }>(page, "kestrel.mock.shareCalls")).length,
      )
      .toBe(1);

    if (isWindows) {
      await (await row(page, "notes.txt")).click({ button: "right" });
      await expect(page.getByTestId("context-shell-promoted-print")).toBeVisible();
      await page.getByTestId("context-show-more-options").click();
      const shellContent = page.getByTestId("shell-menu-content");
      await expect(shellContent).toBeVisible();
      await expect(shellContent.getByTestId("shell-menu-item-32")).toHaveCount(0);
      await expect(shellContent.getByText("Print", { exact: true })).toHaveCount(0);
      await shellContent.getByTestId("shell-menu-submenu-41").click();
      await page.getByTestId("shell-menu-sub-41-item-43").click();
      await expect
        .poll(
          async () =>
            (await readLog<{ commandId: number }>(page, "kestrel.mock.shellInvokes")).length,
        )
        .toBe(1);
      const invokes = await readLog<{ commandId: number }>(page, "kestrel.mock.shellInvokes");
      expect(invokes[0]?.commandId).toBe(43);

      const sidebar = page.getByTestId("sidebar");
      await expect(sidebar.getByTestId("sidebar-wsl-Ubuntu")).toBeVisible();
      await sidebar.getByTestId("sidebar-wsl-Ubuntu").click({ button: "right" });
      await page.getByTestId("sidebar-wsl-terminal-Ubuntu").click();
      await page.getByTestId("sidebar-wsl-terminal-option-Ubuntu-windows-terminal").click();
      await expect
        .poll(
          async () => (await readLog<{ path: string }>(page, "kestrel.mock.terminalCalls")).length,
        )
        .toBe(2);
      const wslCall = await readLog<{ path: string; terminalId: string }>(
        page,
        "kestrel.mock.terminalCalls",
      );
      expect(wslCall[1]?.path).toContain("wsl.localhost");
      expect(wslCall[1]?.terminalId).toBe("windows-terminal");
    } else {
      await expect(page.getByTestId("sidebar-wsl-section")).toHaveCount(0);
      await expect(page.getByTestId("context-show-more-options")).toHaveCount(0);
    }
  });

  test("Integrations settings: terminal, notifications, default file manager and platform extras", async ({
    page,
  }) => {
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByTestId("settings-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Integrations", exact: true }).click();
    const panel = page.getByTestId("settings-integrations-panel");
    await expect(panel).toBeVisible();

    // Terminal detection + custom override field.
    if (isWindows) {
      await expect(panel.getByTestId("settings-terminal-windows-terminal")).toBeVisible();
      await expect(panel.getByTestId("settings-terminal-cmd")).toBeVisible();
    } else {
      await expect(panel.getByTestId("settings-terminal-gnome-terminal")).toBeVisible();
    }

    // Flash taskbar + opt-in notifications toggles (Windows-specific taskbar).
    const notifications = panel.getByRole("switch", {
      name: /Show system notifications for background job completion/i,
    });
    await expect(notifications).toHaveAttribute("data-state", "unchecked");
    await notifications.click();
    await expect(notifications).toHaveAttribute("data-state", "checked");

    // Default file manager toggle/restore.
    const fmSection = panel.getByTestId("settings-default-fm-section");
    await expect(fmSection.getByTestId("settings-default-fm-status")).toHaveText("Not active");
    const fmSwitch = fmSection.getByRole("switch");
    await fmSwitch.click();
    await expect(fmSection.getByTestId("settings-default-fm-status")).toHaveText("Active");
    await expect(fmSection.getByTestId("settings-default-fm-current")).toContainText(
      isWindows ? "Kestrel.Open" : "kestrel.desktop",
    );
    await fmSwitch.click();
    await expect(fmSection.getByTestId("settings-default-fm-status")).toHaveText("Not active");

    if (isWindows) {
      const ext = panel.getByTestId("settings-shell-extension-section");
      await expect(ext.getByTestId("settings-shell-extension-status")).toHaveText("Not installed");
      await ext.getByTestId("settings-shell-extension-install").click();
      await expect(ext.getByTestId("settings-shell-extension-status")).toHaveText("Installed");
      await expect(ext).toContainText("Open in new window");
      await ext.getByTestId("settings-shell-extension-uninstall").click();
      await expect(ext.getByTestId("settings-shell-extension-status")).toHaveText("Not installed");

      const flash = panel.getByRole("switch", {
        name: /Flash the taskbar when a background job finishes/i,
      });
      await flash.click();
      await expect(flash).toHaveAttribute("data-state", "checked");
    } else {
      const desktop = panel.getByTestId("settings-desktop-entry-section");
      await expect(desktop.getByTestId("settings-desktop-entry-status")).toHaveText(
        "Launcher not installed",
      );
      await desktop.getByTestId("settings-desktop-entry-install").click();
      await expect(desktop.getByTestId("settings-desktop-entry-status")).toHaveText(
        "Launcher installed",
      );
      await desktop.getByTestId("settings-desktop-entry-uninstall").click();
      await expect(desktop.getByTestId("settings-desktop-entry-status")).toHaveText(
        "Launcher not installed",
      );
      const mounts = panel.getByTestId("settings-mounts-section");
      await expect(mounts.getByTestId("settings-mount-row")).toContainText("USB Drive");
      await mounts.getByTestId("settings-mount-eject").click();
    }

    // Disabling shell verbs persists and hides Show more options on Windows.
    if (isWindows) {
      const shellToggle = panel.getByRole("switch", {
        name: /Use shell context-menu verbs/i,
      });
      await shellToggle.click();
      await expect(shellToggle).toHaveAttribute("data-state", "unchecked");
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await openDocuments(page);
      await (await row(page, "notes.txt")).click({ button: "right" });
      await expect(page.getByTestId("item-context-menu")).toBeVisible();
      await expect(page.getByTestId("context-show-more-options")).toHaveCount(0);
    }
  });
});
