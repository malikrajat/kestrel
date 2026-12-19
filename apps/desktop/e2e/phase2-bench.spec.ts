import { expect, test } from "@playwright/test";

// First-paint measurements for item 2.22 using the deterministic mock IPC
// (synthetic benchmark-1k / benchmark-100k folders). Gated so normal e2e runs
// stay fast and timing-free:
//   KESTREL_BENCH=1 pnpm --filter @kestrel/desktop test:e2e phase2-bench
test.skip(
  !process.env.KESTREL_BENCH,
  "Set KESTREL_BENCH=1 to run first-paint benchmarks (mock IPC).",
);

async function measureFolder(
  page: import("@playwright/test").Page,
  path: string,
  expectedCount: string,
): Promise<{ firstRowMs: number; completeMs: number; renderedRows: number }> {
  await page.getByRole("button", { name: /Edit path/i }).click();
  const input = page.getByTestId("address-input");
  await input.fill(path);
  const started = Date.now();
  await input.press("Enter");
  await expect(page.getByText("item-000000.txt", { exact: true }).first()).toBeVisible({
    timeout: 15000,
  });
  const firstRowMs = Date.now() - started;
  await expect(page.getByTestId("status-summary")).toContainText(`${expectedCount} items`, {
    timeout: 30000,
  });
  const completeMs = Date.now() - started;
  const renderedRows = await page.getByTestId("details-view").locator("[data-entry-id]").count();
  return { firstRowMs, completeMs, renderedRows };
}

test.describe("Phase 2 first-paint benchmark (mock IPC)", () => {
  test("1k and 100k folder first paint and stream completion", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    const oneK = await measureFolder(page, "~/benchmark-1k", "1,000");
    console.log(
      `PHASE2_BENCH folder=1k firstRowMs=${oneK.firstRowMs} completeMs=${oneK.completeMs} renderedRows=${oneK.renderedRows}`,
    );

    const hundredK = await measureFolder(page, "~/benchmark-100k", "100,000");
    console.log(
      `PHASE2_BENCH folder=100k firstRowMs=${hundredK.firstRowMs} completeMs=${hundredK.completeMs} renderedRows=${hundredK.renderedRows}`,
    );

    // Sanity: virtualization keeps only a small window of rows in the DOM.
    expect(hundredK.renderedRows).toBeLessThan(100);

    // Scrolling deep into the 100k list renders later rows.
    await page
      .getByTestId("details-view")
      .locator(".scroll-area")
      .evaluate((element) => {
        element.scrollTop = 1_400_000;
        element.dispatchEvent(new Event("scroll"));
      });
    await expect(page.getByText("item-050000.txt", { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
  });

  test("100k stream can be cancelled from the toolbar", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("sidebar");
    await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await page.getByRole("button", { name: /Edit path/i }).click();
    const input = page.getByTestId("address-input");
    await input.fill("~/benchmark-100k");
    await input.press("Enter");
    // Wait for the first batch to arrive so the Stop button is available.
    await expect(page.getByText("item-000000.txt", { exact: true }).first()).toBeVisible();
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    // Loading ends before the full stream completes; the folder shows a
    // cancellable-request state without errors or freezes.
    await expect(stop).toHaveCount(0);
    await expect(page.getByTestId("details-view")).toBeVisible();
    const summary = await page.getByTestId("status-summary").textContent();
    console.log(`PHASE2_BENCH cancel summary=${summary ?? ""}`);
  });
});
