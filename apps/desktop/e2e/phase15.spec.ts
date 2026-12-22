import { expect, type Page, test } from "@playwright/test";

async function openThisPc(page: Page) {
  await page.goto("/");
  await page.getByTestId("home-hub").waitFor();
  await page.getByTestId("sidebar-computer").click();
  await expect(page.getByTestId("computer-hub")).toBeVisible();
  const section = page.getByTestId("computer-volumes-section");
  await expect(section).toBeVisible();
  await expect(section.getByTestId("volume-devices")).toBeVisible();
  return section;
}

test.describe("Phase 15.1 read-only volume discovery", () => {
  test("lists volumes, reveals hidden Mac partitions via admin scan and inspects disk images", async ({
    page,
  }) => {
    const section = await openThisPc(page);
    const isWindows = await page.evaluate(() => /Windows/i.test(navigator.userAgent));

    // Unprivileged view lists mounted drives read-write (mock data).
    if (isWindows) {
      const cRow = section.getByTestId("volume-row-drive-C-0");
      await expect(cRow).toBeVisible();
      await expect(cRow.getByTestId("volume-fs-drive-C-0")).toHaveText("NTFS");
      await expect(cRow.getByTestId("volume-badge-rw")).toBeVisible();
    } else {
      const rootRow = section.getByTestId("volume-row-physical-nvme0n1-2");
      await expect(rootRow).toBeVisible();
      await expect(rootRow.getByTestId("volume-fs-physical-nvme0n1-2")).toHaveText("ext4");
      await expect(rootRow.getByTestId("volume-badge-rw")).toBeVisible();
    }
    await expect(section.getByTestId("volume-device-physical-1")).toHaveCount(0);
    await expect(section.getByTestId("volume-device-physical-sdc")).toHaveCount(0);

    // Read-only administrator scan reveals the hidden GPT partitions (APFS read-only).
    await section.getByTestId("volume-scan-elevated").click();
    await expect(section.getByTestId("volume-scan-notice")).toContainText(
      "Scanned read-only with administrator permission.",
    );
    const apfsRow = isWindows
      ? section.getByTestId("volume-row-physical-1-2")
      : section.getByTestId("volume-row-physical-sdc-2");
    await expect(apfsRow).toContainText("Apple APFS");
    await expect(apfsRow).toContainText("Read-only");
    await expect(apfsRow.getByTestId("volume-badge-ro")).toBeVisible();
    await expect(apfsRow.getByTestId("volume-badge-rw")).toHaveCount(0);
    await expect(apfsRow).toContainText("APFS writing is only safe on macOS");
    await expect(section.getByTestId("volume-elevated-hint")).toContainText("Scanned read-only");

    // Inspect a disk image file read-only.
    await section.getByTestId("volume-inspect-image").click();
    const dialog = page.getByTestId("volume-image-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("volume-image-submit").click();
    await expect(dialog.getByTestId("volume-image-error")).toContainText(
      "Enter a path to an image file.",
    );
    await dialog.getByTestId("volume-image-path").fill("C:\\images\\mac-backup.img");
    await dialog.getByTestId("volume-image-submit").click();
    const result = dialog.getByTestId("volume-image-result");
    await expect(result).toContainText("mac-backup.img");
    await expect(result.getByTestId("volume-row-image-2")).toContainText("APFS");
    await expect(
      result.getByTestId("volume-row-image-2").getByTestId("volume-badge-ro"),
    ).toBeVisible();
    await expect(
      result.getByTestId("volume-row-image-1").getByTestId("volume-badge-rw"),
    ).toBeVisible();

    await dialog.getByTestId("volume-image-path").fill("D:\\isos\\installer.iso");
    await dialog.getByTestId("volume-image-submit").click();
    const isoRow = dialog.getByTestId("volume-row-image-0");
    await expect(isoRow).toContainText("KESTREL_ISO");
    await expect(isoRow.getByTestId("volume-badge-ro")).toBeVisible();

    await dialog
      .getByRole("button", { name: /^Close/ })
      .last()
      .click();
    await expect(dialog).toHaveCount(0);

    // Refreshing returns to the unprivileged listing.
    await section.getByTestId("volume-refresh").click();
    await expect(section.getByTestId("volume-device-physical-1")).toHaveCount(0);
    await expect(section.getByTestId("volume-device-physical-sdc")).toHaveCount(0);
  });
});
