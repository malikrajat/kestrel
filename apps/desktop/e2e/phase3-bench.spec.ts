import { expect, test } from "@playwright/test";

// Phase 3 virtualization benchmarks (item 3.19), gated so normal e2e runs stay
// fast: KESTREL_BENCH=1 pnpm --filter @kestrel/desktop test:e2e phase3-bench
test.skip(
  !process.env.KESTREL_BENCH,
  "Set KESTREL_BENCH=1 to run Phase 3 virtualization benchmarks (mock IPC).",
);

test.describe("Phase 3 view benchmarks (mock IPC)", () => {
  test("100k folder renders virtualized Icons/Details/Columns with bounded DOM", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    // Navigate to the 100k benchmark fixture via editable path.
    await page.getByRole("button", { name: /Edit path/i }).click();
    const input = page.getByTestId("address-input");
    await input.fill("~/benchmark-100k");
    await input.press("Enter");
    await expect(page.getByText("item-000000.txt", { exact: true }).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("status-summary")).toContainText("100,000 items", {
      timeout: 60_000,
    });

    const results: Record<string, { mountMs: number; domRows: number }> = {};
    for (const view of ["Icons", "Details", "Columns"] as const) {
      await page.getByTestId("view-switcher").click();
      const start = Date.now();
      await page.getByRole("menuitem", { name: view, exact: true }).click();
      const viewTestId =
        view === "Icons" ? "icons-view" : view === "Details" ? "details-view" : "columns-view";
      await expect(page.getByTestId(viewTestId)).toBeVisible();
      await expect(page.getByText("item-000000.txt", { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });
      const mountMs = Date.now() - start;
      const selector =
        view === "Icons"
          ? '[role="gridcell"]'
          : view === "Columns"
            ? "[data-entry-id]"
            : '[role="row"][data-entry-id]';
      const domRows = await page.locator(selector).count();
      results[view] = { mountMs, domRows };
      console.log(`PHASE3_BENCH view=${view} mountMs=${mountMs} domItems=${domRows}`);
      if (view !== "Columns") {
        expect(domRows).toBeLessThan(150);
      } else {
        expect(domRows).toBeLessThan(250);
      }
    }
    expect(results.Details?.domRows ?? 0).toBeGreaterThan(0);
  });

  test("50-level deep path Columns view virtualizes horizontally", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    const home = await page.evaluate(() => {
      const ua = navigator.userAgent;
      return /Windows/i.test(ua) ? "C:\\Users\\Mock" : "/home/mock";
    });
    let path = `${home}${/Windows/i.test(home) ? "\\" : "/"}Deep`;
    const sep = /Windows/i.test(home) ? "\\" : "/";
    for (let level = 1; level <= 50; level += 1) {
      path += `${sep}level-${String(level).padStart(2, "0")}`;
    }
    await page.getByRole("button", { name: /Edit path/i }).click();
    const input = page.getByTestId("address-input");
    await input.fill(path);
    await input.press("Enter");
    await expect(page.getByText("deep.txt", { exact: true }).first()).toBeVisible({
      timeout: 15_000,
    });
    await page.getByTestId("view-switcher").click();
    const start = Date.now();
    await page.getByRole("menuitem", { name: "Columns", exact: true }).click();
    await expect(page.getByTestId("columns-current")).toContainText("deep.txt", {
      timeout: 15_000,
    });
    const mountMs = Date.now() - start;
    const columnsMounted = await page
      .locator('[data-testid="columns-view"] [data-testid^="column-"]:not([data-column-path])')
      .count();
    console.log(
      `PHASE3_BENCH deepColumns=50 mountMs=${mountMs} columnsMounted=${columnsMounted} preview=${await page.getByTestId("columns-preview").count()}`,
    );
    expect(columnsMounted).toBeLessThan(20);
    await expect(page.getByTestId("columns-preview")).toBeVisible();
  });
});
