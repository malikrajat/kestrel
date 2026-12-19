import { expect, test } from "@playwright/test";

// Phase 7 preview benchmarks (item 7.09), gated so normal e2e runs stay fast:
// KESTREL_BENCH=1 pnpm --filter @kestrel/desktop test:e2e phase7-bench
test.skip(
  !process.env.KESTREL_BENCH,
  "Set KESTREL_BENCH=1 to run Phase 7 preview benchmarks (mock IPC).",
);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

test.describe("Phase 7 preview benchmarks (mock IPC)", () => {
  test("Quick Look open latency and rapid mixed-media arrow stress", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();

    const measure = async (name: string, expectedTestId: string, iterations: number) => {
      const row = page
        .getByTestId("details-view")
        .locator("[data-entry-id]", { hasText: name })
        .first();
      const details = page.getByTestId("details-view");
      const samples: number[] = [];
      for (let i = 0; i < iterations; i += 1) {
        await row.click();
        await details.focus();
        const start = performance.now();
        await page.keyboard.press("Space");
        await expect(page.getByTestId("quicklook")).toBeVisible();
        await expect(page.getByTestId(expectedTestId)).toBeVisible();
        samples.push(performance.now() - start);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("quicklook")).toHaveCount(0);
      }
      samples.sort((a, b) => a - b);
      const p50 = percentile(samples, 50);
      const p95 = percentile(samples, 95);
      console.log(
        `PHASE7_BENCH quickLookOpen file=${name} iterations=${iterations} p50Ms=${p50.toFixed(1)} p95Ms=${p95.toFixed(1)}`,
      );
      return { p50, p95 };
    };

    const text = await measure("notes.txt", "preview-text-wrap", 10);
    const image = await measure("photo2.png", "preview-image", 10);
    expect(text.p95).toBeLessThan(300);
    expect(image.p95).toBeLessThan(300);

    // Rapid arrow-key stress over mixed media: no stale preview/backlog at rest.
    const details = page.getByTestId("details-view");
    await page
      .getByTestId("details-view")
      .locator("[data-entry-id]", { hasText: "notes.txt" })
      .first()
      .click();
    await details.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("preview-text-wrap")).toBeVisible();
    const start = performance.now();
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press(i % 2 === 0 ? "ArrowRight" : "ArrowLeft");
    }
    const sentMs = performance.now() - start;
    // Final selection is back on notes.txt (even number of moves, wrapped list).
    await expect(page.getByTestId("preview-text-wrap")).toContainText("Project notes", {
      timeout: 5000,
    });
    const domNodes = await page.getByTestId("quicklook").locator("*").count();
    console.log(
      `PHASE7_BENCH rapidArrows count=40 sentMs=${sentMs.toFixed(1)} domNodes=${domNodes}`,
    );
    expect(domNodes).toBeLessThan(400);
    await page.keyboard.press("Escape");
  });

  test("10k-image folder scroll keeps virtualized DOM and thumbnail queue bounded", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    await page.getByTestId("home-hub").waitFor();
    await page
      .getByTestId("sidebar")
      .getByRole("button", { name: "Documents", exact: true })
      .first()
      .click();
    await expect(page.getByTestId("details-view")).toBeVisible();
    await page.getByRole("button", { name: /Edit path/i }).click();
    const input = page.getByTestId("address-input");
    await input.fill("~/benchmark-10k-images");
    await input.press("Enter");
    await expect(page.getByText("image-000000.png", { exact: true }).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("status-summary")).toContainText("10,000 items", {
      timeout: 60_000,
    });
    await page.getByTestId("view-switcher").click();
    await page.getByRole("menuitem", { name: "Icons", exact: true }).click();
    await expect(page.getByTestId("icons-view")).toBeVisible();
    const grid = page.getByTestId("icons-view");
    const started = performance.now();
    for (let step = 1; step <= 12; step += 1) {
      await grid.evaluate((element, ratio) => {
        element.scrollTop = Math.floor(element.scrollHeight * ratio);
        element.dispatchEvent(new Event("scroll"));
      }, step / 12);
      await page.waitForTimeout(30);
    }
    const elapsedMs = performance.now() - started;
    const domCells = await page.locator('[data-testid="icons-view"] [role="gridcell"]').count();
    const thumbnailsShown = await page
      .locator('[data-testid="icons-view"] [data-testid="entry-thumbnail"]')
      .count();
    console.log(
      `PHASE7_BENCH thumbnails10k scrollSteps=12 elapsedMs=${elapsedMs.toFixed(1)} domCells=${domCells} thumbnailsVisible=${thumbnailsShown}`,
    );
    expect(domCells).toBeLessThan(120);
    expect(thumbnailsShown).toBeGreaterThan(0);
  });
});
