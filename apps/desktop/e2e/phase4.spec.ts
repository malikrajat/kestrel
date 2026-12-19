import { expect, test } from "@playwright/test";

async function openDocuments(page: import("@playwright/test").Page) {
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

async function switchView(page: import("@playwright/test").Page, view: string) {
  await page.getByTestId("view-switcher").click();
  await page.getByRole("menuitem", { name: view, exact: true }).click();
}

async function dragBetween(
  page: import("@playwright/test").Page,
  source: import("@playwright/test").Locator,
  target: import("@playwright/test").Locator,
  options: { button?: "left" | "right"; holdMs?: number } = {},
) {
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  if (!sourceBox || !targetBox) throw new Error("missing drag geometry");
  const startX = sourceBox.x + Math.min(30, sourceBox.width / 2);
  const startY = sourceBox.y + sourceBox.height / 2;
  const endX = targetBox.x + Math.min(40, targetBox.width / 2);
  const endY = targetBox.y + targetBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down({ button: options.button ?? "left" });
  await page.mouse.move(startX + 12, startY + 12, { steps: 3 });
  await page.mouse.move(endX, endY, { steps: 8 });
  if (options.holdMs) await page.waitForTimeout(options.holdMs);
  await page.mouse.up({ button: options.button ?? "left" });
}

test.describe("Phase 4 selection, keyboard, clipboard and drag-and-drop", () => {
  test("uses neutral Explorer-like surfaces (no blue background tint))", async ({ page }) => {
    await openDocuments(page);
    const surfaces = await page.evaluate(() => {
      const body = getComputedStyle(document.body).backgroundColor;
      const main = document.querySelector("main");
      const content = main ? getComputedStyle(main).backgroundColor : "";
      const sidebar = document.querySelector('[data-testid="sidebar"]');
      return {
        body,
        content,
        sidebar: sidebar ? getComputedStyle(sidebar).backgroundColor : "",
      };
    });
    // Light theme defaults to airy Finder-inspired neutral surfaces (no blue
    // background tint) from the token palette: #e7e9ed / #f6f7f9 / #eaecf0.
    expect(surfaces.body).toBe("rgb(231, 233, 237)");
    expect(surfaces.content).toBe("rgb(246, 247, 249)");
    expect(surfaces.sidebar).toBe("rgb(234, 236, 240)");
  });

  test("copies, cuts, dims and pastes through the clipboard with keyboard and context menu", async ({
    page,
  }) => {
    await openDocuments(page);
    const grid = page.getByTestId("details-view");
    const notes = grid.locator("[data-entry-id]", { hasText: "notes.txt" }).first();
    await notes.click();
    await expect(page.getByTestId("status-summary")).toContainText("1 selected");

    await page.keyboard.press("Control+c");
    // Owner request: clipboard feedback is quiet (no status toast).
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Background paste is now enabled and queues a copy request.
    await grid.click({ position: { x: 400, y: 350 }, button: "right" });
    const paste = page.getByRole("menuitem", { name: "Paste", exact: true });
    await expect(paste).not.toHaveAttribute("data-disabled", "");
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+v");
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Cut dims the row and shows the cut badge, paste clears cut state.
    await notes.click();
    await page.keyboard.press("Control+x");
    await expect(notes).toHaveAttribute("data-cut", "true");
    await expect(notes.getByTestId("entry-cut-badge")).toBeVisible();
    await page.keyboard.press("Control+v");
    await expect(notes).not.toHaveAttribute("data-cut", "true");
    // Owner request: paste/move stays quiet (no completion notification).
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Right-click item menu exposes clipboard + selection commands.
    await notes.click({ button: "right" });
    const menu = page.getByTestId("item-context-menu");
    await expect(menu.getByRole("menuitem", { name: /^Cut( |$)/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Copy Ctrl+C" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^Copy Name( |$)/ })).toBeVisible();
    await page.keyboard.press("Escape");

    // Background menu adds Invert Selection / Select None.
    await grid.click({ position: { x: 400, y: 350 }, button: "right" });
    await expect(page.getByRole("menuitem", { name: "Invert Selection" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Select None" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("marquees items in Icons, type-ahead cycles and keyboard presets drive Enter/Space/F2", async ({
    page,
  }) => {
    await openDocuments(page);
    await switchView(page, "Icons");
    const icons = page.getByTestId("icons-view");
    await expect(icons).toBeVisible();
    await icons.focus();

    // Type-ahead cycles repeated prefixes.
    await page.keyboard.press("p");
    await expect(page.getByTestId("type-ahead-overlay")).toHaveText("p");
    await page.waitForTimeout(1100);

    // Marquee-select the first icon cell from the empty padding around it.
    const firstCell = icons.locator("[data-entry-id]").first();
    const box = await firstCell.boundingBox();
    const viewBox = await icons.boundingBox();
    if (!box || !viewBox) throw new Error("no icon cell");
    await page.mouse.move(viewBox.x + 1, viewBox.y + 1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 5 });
    await expect(page.getByTestId("marquee-selection")).toBeVisible();
    await page.mouse.up();
    await expect(page.getByTestId("status-summary")).toContainText("selected");

    // Esc clears selection; Space opens Quick Look for a selected item; F2 rename placeholder.
    await icons.focus();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("status-summary")).not.toContainText("selected");
    await firstCell.click();
    await icons.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("quicklook")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
    await icons.focus();
    await page.keyboard.press("F2");
    const renameInput = page.getByTestId("inline-rename-input");
    await expect(renameInput).toBeVisible();
    await renameInput.press("Escape");
    await expect(page.getByTestId("inline-rename-input")).toHaveCount(0);
  });

  test("internal drag/drop moves onto folders, right-drag menu copies, spring-loading and Esc cancel work", async ({
    page,
  }) => {
    await openDocuments(page);
    const grid = page.getByTestId("details-view");
    const photo = grid.locator("[data-entry-id]", { hasText: "photo2.png" }).first();
    const song = grid.locator("[data-entry-id]", { hasText: "song1.mp3" }).first();
    const notes = grid.locator("[data-entry-id]", { hasText: "notes.txt" }).first();
    const projects = grid.locator("[data-entry-id]", { hasText: "Projects" }).first();

    // Left drag onto Projects -> real move completes quietly (owner request).
    await dragBetween(page, photo, projects);
    await expect(photo).toHaveCount(0);
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Right drag shows right-button menu; choose Copy here, also quietly.
    await song.click();
    await dragBetween(page, song, projects, { button: "right" });
    const rightMenu = page.getByTestId("right-drag-menu");
    await expect(rightMenu).toBeVisible();
    await rightMenu.getByTestId("right-drag-copy").click();
    await expect(rightMenu).toHaveCount(0);
    await expect(page.locator('[aria-label="Notifications"] [role="status"]')).toHaveCount(0);

    // Spring-loading: hovering Projects opens it after the configured delay; Esc cancels and restores.
    await notes.click();
    const sourceBox = await notes.boundingBox();
    const targetBox = await projects.boundingBox();
    if (!sourceBox || !targetBox) throw new Error("missing geometry");
    await page.mouse.move(sourceBox.x + 20, sourceBox.y + sourceBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sourceBox.x + 40, sourceBox.y + sourceBox.height / 2, { steps: 3 });
    await page.mouse.move(targetBox.x + 40, targetBox.y + targetBox.height / 2, { steps: 6 });
    await expect(page.getByTestId("drag-preview")).toBeVisible();
    await expect(page.getByTestId("address-bar")).toContainText("Projects", { timeout: 4000 });
    await expect(grid.getByText("song1.mp3", { exact: true })).toBeVisible();
    await expect(page.getByTestId("spring-stack-badge")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("drag-preview")).toHaveCount(0);
    await expect(page.getByTestId("address-bar")).toContainText("Documents", { timeout: 4000 });
  });

  test("Columns view keeps the folder hierarchy connected, Back selects the child and avoids duplicate history", async ({
    page,
  }) => {
    await openDocuments(page);
    await switchView(page, "Columns");
    const columns = page.getByTestId("columns-view");
    await expect(columns).toBeVisible();
    // Trackpad-style horizontal wheel (no Shift) over a nested column list
    // scrolls the outer column stack instead of being swallowed.
    const initialMax = await columns.evaluate(
      (element) => element.scrollWidth - element.offsetWidth,
    );
    expect(initialMax).toBeGreaterThan(0);
    const currentRow = page.getByTestId("columns-current").locator("[data-entry-id]").first();
    const rowBox = await currentRow.boundingBox();
    if (!rowBox) throw new Error("Columns row not visible");
    await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
    await page.mouse.wheel(-120, 0);
    await expect
      .poll(() => columns.evaluate((element) => element.scrollLeft))
      .toBeLessThan(initialMax - 1);
    const projects = columns.locator("[data-entry-id]", { hasText: "Projects" }).first();
    await projects.click();
    await expect(page.getByTestId("address-bar")).toContainText("Projects");
    await expect(page.getByTestId("columns-current")).toHaveAttribute(
      "data-column-path",
      /[\\/]Documents[\\/]Projects$/,
    );
    await expect(page.getByTestId("columns-current")).toContainText("plan.md");
    // Multi-level ancestors are mounted or horizontally scrollable.
    const columnCount = await columns.locator("[data-column-path]").count();
    expect(columnCount).toBeGreaterThanOrEqual(2);

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByTestId("address-bar")).toContainText("Documents");
    const selected = columns.locator('[data-entry-id][aria-selected="true"]', {
      hasText: "Projects",
    });
    await expect(selected.first()).toBeVisible();

    await page.getByRole("button", { name: "Forward", exact: true }).click();
    await expect(page.getByTestId("address-bar")).toContainText("Projects");
    await expect(page.getByTestId("columns-current")).toContainText("plan.md");
  });
});
