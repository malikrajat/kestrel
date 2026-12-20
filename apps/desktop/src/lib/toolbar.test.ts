import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOOLBAR_ITEMS,
  LEGACY_TOOLBAR_ITEMS,
  migrateLegacyToolbarItems,
  resolveToolbarItems,
  TOOLBAR_ITEM_IDS,
  TOOLBAR_ITEM_LABELS,
} from "@/lib/toolbar";

describe("toolbar item registry", () => {
  it("includes the Explorer file actions by default with labels", () => {
    for (const id of ["cut", "copy", "paste", "rename", "delete"] as const) {
      expect(TOOLBAR_ITEM_IDS).toContain(id);
      expect(DEFAULT_TOOLBAR_ITEMS).toContain(id);
      expect(TOOLBAR_ITEM_LABELS[id]).toBe(`settings.toolbar.items.${id}`);
    }
    expect(DEFAULT_TOOLBAR_ITEMS.indexOf("new")).toBeLessThan(DEFAULT_TOOLBAR_ITEMS.indexOf("cut"));
  });

  it("migrates the untouched legacy default layout once and keeps custom layouts", () => {
    expect(migrateLegacyToolbarItems(LEGACY_TOOLBAR_ITEMS)).toEqual(DEFAULT_TOOLBAR_ITEMS);
    expect(migrateLegacyToolbarItems(["settings", "new"])).toEqual(["settings", "new"]);
    expect(resolveToolbarItems(["new", "cut", "unknown", "cut"])).toEqual(["new", "cut"]);
  });
});
