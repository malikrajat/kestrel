// Phase 12.06/12.07: toolbar item and sidebar section registries shared by
// Settings, the command bar and the sidebar.

export const TOOLBAR_ITEM_IDS = [
  "new",
  "cut",
  "copy",
  "paste",
  "rename",
  "delete",
  "copyPath",
  "viewMenu",
  "sortMenu",
  "viewSwitcher",
  "quickLook",
  "sidebar",
  "preview",
  "details",
  "settings",
  "splitPane",
  "commandPalette",
  "batchRename",
  "powerTools",
] as const;

export type ToolbarItemId = (typeof TOOLBAR_ITEM_IDS)[number];

/** Toolbar layout shipped before the cut/copy/paste/rename/delete explorer
 * actions were added; used to migrate existing default settings once. */
export const LEGACY_TOOLBAR_ITEMS: readonly string[] = [
  "new",
  "copyPath",
  "viewMenu",
  "sortMenu",
  "viewSwitcher",
  "quickLook",
  "sidebar",
  "preview",
  "details",
  "settings",
  "splitPane",
  "commandPalette",
  "batchRename",
  "powerTools",
];

export const DEFAULT_TOOLBAR_ITEMS: ToolbarItemId[] = [...TOOLBAR_ITEM_IDS];

export function migrateLegacyToolbarItems(items: readonly string[]): string[] {
  const isLegacyDefault =
    items.length === LEGACY_TOOLBAR_ITEMS.length &&
    items.every((item, index) => item === LEGACY_TOOLBAR_ITEMS[index]);
  return isLegacyDefault ? [...DEFAULT_TOOLBAR_ITEMS] : [...items];
}

export const TOOLBAR_ITEM_LABELS: Record<ToolbarItemId, string> = {
  new: "settings.toolbar.items.new",
  cut: "settings.toolbar.items.cut",
  copy: "settings.toolbar.items.copy",
  paste: "settings.toolbar.items.paste",
  rename: "settings.toolbar.items.rename",
  delete: "settings.toolbar.items.delete",
  copyPath: "settings.toolbar.items.copyPath",
  viewMenu: "settings.toolbar.items.viewMenu",
  sortMenu: "settings.toolbar.items.sortMenu",
  viewSwitcher: "settings.toolbar.items.viewSwitcher",
  quickLook: "settings.toolbar.items.quickLook",
  sidebar: "settings.toolbar.items.sidebar",
  preview: "settings.toolbar.items.preview",
  details: "settings.toolbar.items.details",
  settings: "settings.toolbar.items.settings",
  splitPane: "settings.toolbar.items.splitPane",
  commandPalette: "settings.toolbar.items.commandPalette",
  batchRename: "settings.toolbar.items.batchRename",
  powerTools: "settings.toolbar.items.powerTools",
};

export const SIDEBAR_SECTION_IDS = [
  "favorites",
  "quick",
  "locations",
  "tags",
  "smartFolders",
  "trash",
  "bookmarks",
] as const;

export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

export const DEFAULT_SIDEBAR_SECTIONS: SidebarSectionId[] = [...SIDEBAR_SECTION_IDS];

export const SIDEBAR_SECTION_LABELS: Record<SidebarSectionId, string> = {
  favorites: "settings.sidebar.sections.favorites",
  quick: "settings.sidebar.sections.quick",
  locations: "settings.sidebar.sections.locations",
  tags: "settings.sidebar.sections.tags",
  smartFolders: "settings.sidebar.sections.smartFolders",
  trash: "settings.sidebar.sections.trash",
  bookmarks: "settings.sidebar.sections.bookmarks",
};

/** Filters configured toolbar items to known unique ids in configured order. */
export function resolveToolbarItems(configured: string[] | undefined | null): ToolbarItemId[] {
  if (!configured) return [...DEFAULT_TOOLBAR_ITEMS];
  const out: ToolbarItemId[] = [];
  for (const id of configured) {
    if (
      (TOOLBAR_ITEM_IDS as readonly string[]).includes(id) &&
      !out.includes(id as ToolbarItemId)
    ) {
      out.push(id as ToolbarItemId);
    }
  }
  return out;
}

/** Applies configured sidebar order, appending any sections missing from old
 * or partial settings so no section silently disappears. */
export function resolveSidebarOrder(configured: string[] | undefined | null): SidebarSectionId[] {
  const out: SidebarSectionId[] = [];
  for (const id of configured ?? []) {
    if (
      (SIDEBAR_SECTION_IDS as readonly string[]).includes(id) &&
      !out.includes(id as SidebarSectionId)
    ) {
      out.push(id as SidebarSectionId);
    }
  }
  for (const id of SIDEBAR_SECTION_IDS) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Moves an item up/down in a list; returns the original list if it cannot move. */
export function moveListItem<T>(items: T[], index: number, direction: -1 | 1): T[] {
  const target = index + direction;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(index, 1);
  if (moved === undefined) return [...items];
  next.splice(target, 0, moved);
  return next;
}

export function formatPairingCode(code: string): string {
  const digits = code.replace(/\D/g, "");
  if (digits.length === 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  return code;
}
