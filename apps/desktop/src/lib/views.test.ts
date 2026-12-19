import { describe, expect, it } from "vitest";
import type { Entry, Settings } from "@/lib/ipc/types";
import { browserEntryVisible, isPreviewableEntry, thumbnailRequestSize } from "./viewFormat";
import {
  applyFolderPrefs,
  COLUMN_DEFINITIONS,
  defaultColumns,
  defaultTabViewPrefs,
  ICON_SIZES,
  normalizeColumns,
  prefsToFolderMemory,
  VIEW_DEFINITIONS,
  viewDefinition,
} from "./views";

const baseSettings = {
  views: {
    defaultView: "details",
    keepFoldersOnTop: true,
    showHidden: false,
    showProtectedOsFiles: false,
    showExtensions: true,
    warnExtensionChange: true,
    showCheckboxes: false,
    showItemInfo: false,
    showIconPreviews: true,
    alwaysShowIcons: false,
    showThumbnailOverlay: true,
    defaultIconSize: "medium",
    defaultTextSize: "medium",
    defaultGridSpacing: "normal",
    relativeDates: true,
    calculateFolderSizes: false,
    showSyncNotifications: true,
  },
} as unknown as Settings;

function entry(partial: Partial<Entry> & { name: string }): Entry {
  return {
    id: `/root/${partial.name}`,
    location: { provider: "local", path: "/root", display: "/root" },
    kind: "file",
    hidden: false,
    readOnly: false,
    isSystem: false,
    isSymlink: false,
    ...partial,
  };
}

describe("view architecture helpers", () => {
  it("defines eight view modes with grouping/stacks capabilities", () => {
    expect(VIEW_DEFINITIONS.map((view) => view.id)).toEqual([
      "icons",
      "tiles",
      "content",
      "list",
      "details",
      "columns",
      "rows",
      "gallery",
    ]);
    expect(viewDefinition("icons")).toMatchObject({ supportsGrouping: true, supportsStacks: true });
    expect(viewDefinition("rows")).toMatchObject({
      supportsGrouping: false,
      supportsStacks: false,
    });
    expect(viewDefinition("gallery")).toMatchObject({
      supportsGrouping: false,
      supportsStacks: false,
    });
    expect(viewDefinition("bogus" as never).id).toBe("details");
    expect(ICON_SIZES.small.px).toBe(16);
    expect(ICON_SIZES.medium.px).toBe(48);
    expect(ICON_SIZES.large.px).toBe(96);
    expect(ICON_SIZES.xlarge.px).toBe(256);
    expect(thumbnailRequestSize(16, 1)).toBe(96);
    expect(thumbnailRequestSize(48, 1)).toBe(96);
    expect(thumbnailRequestSize(48, 2)).toBe(192);
    expect(thumbnailRequestSize(96, 2)).toBe(384);
    expect(thumbnailRequestSize(256, 2)).toBe(384);
  });

  it("builds defaults from settings and round-trips folder memory", () => {
    const defaults = defaultTabViewPrefs(baseSettings);
    expect(defaults.viewMode).toBe("details");
    expect(defaults.iconSize).toBe("medium");
    expect(defaults.columns.filter((column) => column.visible).map((column) => column.id)).toEqual([
      "name",
      "modified",
      "kind",
      "size",
    ]);
    const prefs = applyFolderPrefs(defaults, {
      viewMode: "icons",
      iconSize: "large",
      textSize: "large",
      gridSpacing: "wide",
      labelPosition: "right",
      groupBy: "modified",
      stacks: true,
      columnWidth: 9999,
      galleryZoom: 99,
      columns: [
        { id: "name", width: 10, visible: false },
        { id: "dimensions", width: 140, visible: true },
      ],
    });
    expect(prefs.viewMode).toBe("icons");
    expect(prefs.iconSize).toBe("large");
    expect(prefs.groupBy).toBe("modified");
    expect(prefs.stacks).toBe(true);
    expect(prefs.columnWidth).toBe(640);
    expect(prefs.galleryZoom).toBe(4);
    // Name column stays visible even if persisted as hidden; unknown columns ignored.
    const nameColumn = prefs.columns.find((column) => column.id === "name");
    expect(nameColumn?.visible).toBe(true);
    expect(nameColumn?.width).toBe(160);
    expect(prefs.columns.find((column) => column.id === "dimensions")?.visible).toBe(true);
    expect(prefs.columns).toHaveLength(COLUMN_DEFINITIONS.length);
    const memory = prefsToFolderMemory(prefs);
    expect(applyFolderPrefs(defaultTabViewPrefs(baseSettings), memory)).toEqual(prefs);
  });

  it("ignores invalid persisted values and normalizes column configs", () => {
    const defaults = defaultTabViewPrefs(null);
    expect(
      applyFolderPrefs(defaults, { viewMode: "nope" as never, sortKey: "bad" as never }),
    ).toEqual(defaults);
    expect(applyFolderPrefs(defaults, null)).toEqual(defaults);
    const normalized = normalizeColumns([
      { id: "size", width: 9999, visible: true },
      { id: "unknown", width: 100, visible: true },
      { id: "name", width: 200, visible: true },
    ]);
    expect(normalized.find((column) => column.id === "size")?.width).toBe(900);
    expect(normalized.find((column) => column.id === "name")?.visible).toBe(true);
    expect(normalized.some((column) => column.id === "unknown")).toBe(false);
    expect(normalized).toHaveLength(COLUMN_DEFINITIONS.length);
    expect(defaultColumns()).not.toBe(defaultColumns());
  });

  it("enforces hidden and protected OS file visibility rules", () => {
    const hidden = entry({ name: ".secret", hidden: true });
    const system = entry({ name: "System32", hidden: false, isSystem: true });
    expect(browserEntryVisible(hidden, false)).toBe(false);
    expect(browserEntryVisible(hidden, true)).toBe(true);
    expect(browserEntryVisible(hidden, false, false, "windows")).toBe(false);
    expect(browserEntryVisible(hidden, true, false, "windows")).toBe(true);
    expect(browserEntryVisible(system, false, false, "windows")).toBe(false);
    expect(browserEntryVisible(system, true, false, "windows")).toBe(false);
    expect(browserEntryVisible(system, true, true, "windows")).toBe(true);
    expect(browserEntryVisible(system, false, false, "linux")).toBe(true);
  });

  it("classifies previewable entries", () => {
    expect(isPreviewableEntry(entry({ name: "folder", kind: "folder" }))).toBe(true);
    expect(isPreviewableEntry(entry({ name: "photo.PNG", extension: "png" }))).toBe(true);
    expect(isPreviewableEntry(entry({ name: "movie.mp4", extension: "mp4" }))).toBe(true);
    expect(isPreviewableEntry(entry({ name: "doc.pdf", extension: "pdf" }))).toBe(true);
    expect(isPreviewableEntry(entry({ name: "notes.txt", extension: "txt" }))).toBe(false);
    expect(isPreviewableEntry(entry({ name: "noext" }))).toBe(false);
  });
});
