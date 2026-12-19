import { expect, test } from "@playwright/test";

test.describe("Kestrel browser smoke (mock IPC)", () => {
  test("shell renders, settings apply live, persist across reload, and layout toggles work", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("app-shell")).toBeVisible();
    await expect(page.getByTestId("home-hub")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("status-bar")).toBeVisible();

    // Open settings and switch to dark theme (applied live).
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).not.toBeVisible();

    // Theme persists after a reload (localStorage-backed mock of settings.json).
    await page.reload();
    await expect(page.getByTestId("app-shell")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Toggle preview pane and sidebar; persisted widths/visibility update.
    await page.getByRole("button", { name: /Toggle Preview pane/i }).click();
    await expect(page.getByTestId("preview-pane")).toBeVisible();
    await page.getByRole("button", { name: /Toggle sidebar/i }).click();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(page.getByTestId("sidebar")).toBeVisible();

    // Keyboard focus cycling (F6) works without errors. Blur first so the
    // first F6 lands on the first region (sidebar).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("F6");
    await expect(page.getByTestId("sidebar")).toBeFocused();
  });

  test("virtualization harness switches views and completes a scroll benchmark", async ({
    page,
  }) => {
    await page.goto("/?view=harness");
    await expect(page.getByTestId("virtualization-harness")).toBeVisible();
    await expect(page.getByTestId("harness-rows")).toBeVisible();

    // Keyboard selection moves in the virtualized table.
    await page.getByTestId("harness-rows").click({ position: { x: 300, y: 200 } });
    await page.getByTestId("harness-rows").focus();
    await page.keyboard.press("End");
    await expect(page.getByTestId("metric-selected")).toHaveText("100,000");

    // Tiles mode renders a virtualized grid.
    await page.getByRole("button", { name: "10k tiles" }).click();
    await expect(page.getByTestId("harness-tiles")).toBeVisible();

    // Run the 4 second scroll benchmark in rows mode and capture the result.
    await page.getByRole("button", { name: "100k rows" }).click();
    await page.getByTestId("run-benchmark").click();
    const result = page.getByTestId("bench-result");
    await expect(result).toBeVisible({ timeout: 15_000 });
    const data = JSON.parse((await result.getAttribute("data-json")) ?? "{}");
    expect(data.mode).toBe("rows");
    expect(data.items).toBe(100000);
    expect(data.frames).toBeGreaterThan(20);
    expect(data.avgFps).toBeGreaterThan(0);
  });

  test("spike panel drives icon, context-menu, stream and drop-probe controls", async ({
    page,
  }) => {
    await page.goto("/?view=spike");
    await expect(page.getByTestId("spike-panel")).toBeVisible();
    await expect(page.getByTestId("spike-runtime")).toContainText("Browser mock backend");

    await page.getByRole("button", { name: "Extract icon" }).click();
    await expect(page.getByTestId("spike-icon-result")).toContainText("Extracted 48×48 from mock");

    await page.getByRole("button", { name: "Enumerate verbs" }).click();
    await expect(page.getByTestId("spike-menu-list")).toContainText("Properties");

    await page.getByTestId("spike-stream-autocancel").click();
    await expect(page.getByTestId("spike-stream-status")).toContainText("Stream cancelled", {
      timeout: 8_000,
    });
    await page.getByRole("button", { name: "Start stream" }).click();
    await expect(page.getByTestId("spike-stream-status")).toContainText("Stream complete", {
      timeout: 8_000,
    });
    await expect(page.getByTestId("spike-stream-stats")).toContainText("Items: 600");
  });
});
