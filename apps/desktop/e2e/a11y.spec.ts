import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const violations = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.slice(0, 8).map((node) => ({
      target: node.target,
      html: node.html,
      summary: node.failureSummary ?? node.any?.[0]?.message ?? "",
    })),
  }));
  if (violations.length > 0) {
    console.log(`AXE_VIOLATIONS ${label} ${JSON.stringify(violations)}`);
  }
  expect(violations, `${label}: axe violations`).toEqual([]);
}

async function openDocuments(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
  await page
    .getByTestId("sidebar")
    .getByRole("button", { name: "Documents", exact: true })
    .first()
    .click();
  await expect(page.getByTestId("details-view")).toBeVisible();
}

async function switchView(page: Page, view: string) {
  await page.getByTestId("view-switcher").click();
  await page.getByRole("menuitem", { name: view, exact: true }).click();
}

test.describe("Phase 13.01 accessibility audit", () => {
  test("all eight views, dark theme and menus have no automated WCAG A/AA violations", async ({
    page,
  }) => {
    test.slow();
    await openDocuments(page);
    for (const [view, testId] of [
      ["Icons", "icons-view"],
      ["Tiles", "tiles-view"],
      ["Content", "content-view"],
      ["List", "list-view"],
      ["Details", "details-view"],
      ["Columns", "columns-view"],
      ["Tree", "rows-view"],
      ["Gallery", "gallery-view"],
    ] as const) {
      await switchView(page, view);
      await expect(page.getByTestId(testId)).toBeVisible();
      await expectNoAxeViolations(page, `view: ${view}`);
    }

    // Open overflow/More actions menu (non-modal menu, keyboard accessible).
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByTestId("menu-job-center")).toBeVisible();
    await expectNoAxeViolations(page, "overflow menu");
    await page.keyboard.press("Escape");

    // Dark theme surfaces.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByTestId("settings-dialog");
    await expect(settings).toBeVisible();
    await settings.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // Let the 150ms color transitions settle before sampling contrast.
    await page.waitForTimeout(250);
    await expectNoAxeViolations(page, "settings dark");
    await settings.getByRole("button", { name: "Close", exact: true }).last().click();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Home", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("home-hub")).toBeVisible();
    await expectNoAxeViolations(page, "home dark");
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("gallery-view")).toBeVisible();
    await expectNoAxeViolations(page, "gallery dark");
    await switchView(page, "Details");
    await expect(page.getByTestId("details-view")).toBeVisible();
    await expectNoAxeViolations(page, "details dark");
  });

  test("core surfaces have no automated WCAG A/AA violations", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await expectNoAxeViolations(page, "home");

    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await expect(page.getByTestId("status-bar")).toBeVisible();
    await expectNoAxeViolations(page, "details view");

    // Context menu on a file.
    await page.locator("[data-entry-id]", { hasText: "notes.txt" }).first().click({
      button: "right",
    });
    await expect(page.getByTestId("item-context-menu")).toBeVisible();
    await expectNoAxeViolations(page, "item context menu");
    await page.keyboard.press("Escape");

    // Quick Look.
    await page.locator("[data-entry-id]", { hasText: "notes.txt" }).first().click();
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("quicklook")).toBeVisible();
    await expectNoAxeViolations(page, "quick look");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
  });

  test("dialogs and settings sections have no automated WCAG A/AA violations", async ({ page }) => {
    await openDocuments(page);

    // Job Center dialog.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("menu-job-center").click();
    const jobCenter = page.getByTestId("job-center");
    await expect(jobCenter).toBeVisible();
    await expectNoAxeViolations(page, "job center");
    await page.keyboard.press("Escape");
    await expect(jobCenter).toHaveCount(0);

    // Settings dialog, all sections.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByTestId("settings-dialog");
    await expect(settings).toBeVisible();
    for (const section of [
      "Appearance",
      "General",
      "Views",
      "Sidebar",
      "Tags",
      "Preview",
      "Search",
      "Integrations",
      "Cloud & Network",
      "Actions",
      "Nearby Transfer",
      "Toolbar",
      "Advanced",
      "About & Updates",
    ]) {
      await settings.getByRole("button", { name: section, exact: true }).click();
      await expectNoAxeViolations(page, `settings: ${section}`);
    }
    await settings.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(settings).toHaveCount(0);

    // Help dialog (F1), every tab.
    await page.keyboard.press("F1");
    const help = page.getByTestId("help-dialog");
    await expect(help).toBeVisible();
    await expectNoAxeViolations(page, "help: shortcuts");
    await help.getByTestId("help-tab-guide").click();
    await expectNoAxeViolations(page, "help: guide");
    await help.getByTestId("help-tab-parity").click();
    await expectNoAxeViolations(page, "help: parity");
    await page.keyboard.press("F1");
    await expect(help).toHaveCount(0);
  });

  test("keyboard walkthrough: skip links, focus trap/restore, menus, tabs and shortcut overlay", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();

    // Skip links are the first tab stops and move focus to landmarks.
    await page.keyboard.press("Tab");
    const skipSidebar = page.getByRole("button", { name: "Skip to sidebar" });
    await expect(skipSidebar).toBeFocused();
    await page.keyboard.press("Tab");
    const skipContent = page.getByRole("button", { name: "Skip to main content" });
    await expect(skipContent).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();

    await openDocuments(page);

    // Settings dialog traps focus while open and restores it to the trigger on Esc.
    const settingsTrigger = page.getByRole("button", { name: "Settings", exact: true });
    await settingsTrigger.focus();
    await page.keyboard.press("Enter");
    const settings = page.getByTestId("settings-dialog");
    await expect(settings).toBeVisible();
    const focusInside = async (selector: string) =>
      page.evaluate(
        (sel) => Boolean(document.querySelector(sel)?.contains(document.activeElement)),
        selector,
      );
    expect(await focusInside('[data-testid="settings-dialog"]')).toBe(true);
    for (let i = 0; i < 25; i += 1) await page.keyboard.press("Tab");
    expect(await focusInside('[data-testid="settings-dialog"]')).toBe(true);
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(settingsTrigger).toBeFocused();

    // F1 shortcut overlay: tablist arrow keys, roving tabindex, Esc restores focus.
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("F1");
    const help = page.getByTestId("help-dialog");
    await expect(help).toBeVisible();
    expect(await focusInside('[data-testid="help-dialog"]')).toBe(true);
    const shortcutsTab = help.getByTestId("help-tab-shortcuts");
    await shortcutsTab.focus();
    await page.keyboard.press("ArrowRight");
    const guideTab = help.getByTestId("help-tab-guide");
    await expect(guideTab).toHaveAttribute("aria-selected", "true");
    await expect(guideTab).toBeFocused();
    await expect(guideTab).toHaveAttribute("tabindex", "0");
    await expect(shortcutsTab).toHaveAttribute("tabindex", "-1");
    await page.keyboard.press("End");
    await expect(help.getByTestId("help-tab-parity")).toHaveAttribute("aria-selected", "true");
    await expect(help.getByRole("tabpanel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect(page.getByTestId("details-view")).toBeFocused();

    // Keyboard context menu (Shift+F10) opens and Esc returns focus to the view.
    await page.locator("[data-entry-id]", { hasText: "notes.txt" }).first().click();
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByTestId("item-context-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId("details-view")).toBeFocused();

    // Quick Look Esc restores focus to the file view.
    await page.getByTestId("details-view").focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("quicklook")).toBeVisible();
    expect(await focusInside('[data-testid="quicklook"]')).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quicklook")).toHaveCount(0);
    await expect(page.getByTestId("details-view")).toBeFocused();
  });

  test("forced colors, reduced motion, high-contrast tokens and 200% zoom layout", async ({
    page,
  }) => {
    // Reduced motion via OS media query zeroes transitions/animations.
    await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    const a11yStyles = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const button = document.querySelector<HTMLElement>(
        'button[data-testid="command-refresh"], button',
      );
      const buttonStyle = button ? getComputedStyle(button) : null;
      return {
        reducedMotion: document.documentElement.dataset.reducedMotion,
        borderSubtle: root.getPropertyValue("--border-subtle").trim(),
        borderStrong: root.getPropertyValue("--border-strong").trim(),
        popoverShadow: root.getPropertyValue("--shadow-popover").trim(),
        transitionDuration: buttonStyle?.transitionDuration ?? "",
        htmlAnimation: getComputedStyle(document.documentElement).animationDuration,
      };
    });
    expect(a11yStyles.reducedMotion).toBe("reduce");
    expect(a11yStyles.borderSubtle).toBe("CanvasText");
    expect(a11yStyles.borderStrong).toBe("CanvasText");
    expect(a11yStyles.popoverShadow).toBe("none");
    expect(parseFloat(a11yStyles.transitionDuration)).toBeLessThan(0.01);
    expect(parseFloat(a11yStyles.htmlAnimation)).toBeLessThan(0.01);

    // Highlights/selection are not announced by color alone.
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await expect(page.getByTestId("details-view")).toHaveAttribute("aria-multiselectable", "true");
    const sortState = await page
      .getByTestId("details-view")
      .locator('[role="columnheader"][aria-sort]')
      .count();
    expect(sortState).toBeGreaterThan(0);
    const tagDots = page.locator('[data-testid="entry-tag-dots"]').first();
    if ((await tagDots.count()) > 0) {
      await expect(tagDots).toHaveAttribute("role", "img");
      expect(await tagDots.getAttribute("aria-label")).toBeTruthy();
    }

    // Halved viewport (≈200% UI scaling on 1280×800) keeps dialogs within bounds.
    await page.setViewportSize({ width: 640, height: 400 });
    await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "none" });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByTestId("settings-dialog");
    await expect(settings).toBeVisible();
    const overflow = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[data-testid="settings-dialog"]');
      if (!dialog) throw new Error("settings dialog missing");
      const rect = dialog.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
        withinViewport: rect.left >= -1 && rect.right <= window.innerWidth + 1,
        footerVisible: Boolean(
          Array.from(dialog.querySelectorAll("button"))
            .find((button) => button.textContent?.trim() === "Close")
            ?.getBoundingClientRect().bottom <=
            window.innerHeight + 1,
        ),
      };
    });
    expect(overflow.docOverflow).toBeLessThanOrEqual(1);
    expect(overflow.dialogOverflow).toBeLessThanOrEqual(1);
    expect(overflow.withinViewport).toBe(true);
    expect(overflow.footerVisible).toBe(true);
  });

  test("first-run onboarding has no automated WCAG A/AA violations", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("kestrel.mock.firstRun", "true");
    });
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    const onboarding = page.getByTestId("onboarding-dialog");
    await expect(onboarding).toBeVisible();
    await expectNoAxeViolations(page, "onboarding");
  });
});
