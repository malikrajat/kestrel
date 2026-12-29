// Phase 3 view architecture: shared types, defaults and metadata (item 3.01/3.15).

import type { MessageKey } from "@/i18n";
import type {
  ColumnConfig,
  FolderViewPrefs,
  GridSpacingKey,
  GroupKey,
  IconSizeKey,
  LabelPosition,
  Settings,
  TextSizeKey,
  ViewMode,
  ViewPreset,
} from "@/lib/ipc/types";

export type {
  ColumnConfig,
  FolderViewPrefs,
  GridSpacingKey,
  GroupKey,
  IconSizeKey,
  LabelPosition,
  TextSizeKey,
  ViewMode,
};

export type SortKey =
  | "name"
  | "modified"
  | "created"
  | "added"
  | "kind"
  | "size"
  | "dimensions"
  | "duration"
  | "tags"
  | "path"
  | "extension"
  | "compressedSize"
  | "ratio";
export type SortDir = "asc" | "desc";

export interface TabViewPrefs {
  viewMode: ViewMode;
  sortKey: SortKey;
  sortDir: SortDir;
  groupBy: GroupKey;
  stacks: boolean;
  iconSize: IconSizeKey;
  textSize: TextSizeKey;
  gridSpacing: GridSpacingKey;
  labelPosition: LabelPosition;
  showItemInfo: boolean;
  showIconPreview: boolean;
  relativeDates: boolean;
  calculateAllSizes: boolean;
  columns: ColumnConfig[];
  columnWidth: number;
  columnWidths: Record<string, number>;
  galleryZoom: number;
  presetId: string | null;
}

export interface ViewDefinition {
  id: ViewMode;
  labelKey: MessageKey;
  supportsGrouping: boolean;
  supportsStacks: boolean;
}

export const VIEW_DEFINITIONS: ViewDefinition[] = [
  {
    id: "icons",
    labelKey: "settings.views.viewIcons",
    supportsGrouping: true,
    supportsStacks: true,
  },
  {
    id: "tiles",
    labelKey: "settings.views.viewTiles",
    supportsGrouping: true,
    supportsStacks: true,
  },
  {
    id: "content",
    labelKey: "settings.views.viewContent",
    supportsGrouping: true,
    supportsStacks: false,
  },
  {
    id: "list",
    labelKey: "settings.views.viewList",
    supportsGrouping: false,
    supportsStacks: false,
  },
  {
    id: "details",
    labelKey: "settings.views.viewDetails",
    supportsGrouping: true,
    supportsStacks: false,
  },
  {
    id: "columns",
    labelKey: "settings.views.viewColumns",
    supportsGrouping: false,
    supportsStacks: false,
  },
  {
    id: "rows",
    labelKey: "settings.views.viewRows",
    supportsGrouping: false,
    supportsStacks: false,
  },
  {
    id: "gallery",
    labelKey: "settings.views.viewGallery",
    supportsGrouping: false,
    supportsStacks: false,
  },
];

export const VIEW_IDS: ViewMode[] = VIEW_DEFINITIONS.map((view) => view.id);

const DEFAULT_VIEW_DEFINITION: ViewDefinition = {
  id: "details",
  labelKey: "settings.views.viewDetails",
  supportsGrouping: true,
  supportsStacks: false,
};

export function viewDefinition(mode: ViewMode): ViewDefinition {
  return VIEW_DEFINITIONS.find((view) => view.id === mode) ?? DEFAULT_VIEW_DEFINITION;
}

export const SORT_KEYS: { key: SortKey; labelKey: MessageKey }[] = [
  { key: "name", labelKey: "browser.sort.name" },
  { key: "modified", labelKey: "browser.sort.modified" },
  { key: "created", labelKey: "browser.sort.created" },
  { key: "added", labelKey: "browser.sort.added" },
  { key: "kind", labelKey: "browser.sort.kind" },
  { key: "size", labelKey: "browser.sort.size" },
  { key: "dimensions", labelKey: "browser.sort.dimensions" },
  { key: "duration", labelKey: "browser.sort.duration" },
  { key: "tags", labelKey: "browser.sort.tags" },
  { key: "extension", labelKey: "browser.sort.extension" },
  { key: "path", labelKey: "browser.sort.path" },
  { key: "compressedSize", labelKey: "browser.sort.compressedSize" },
  { key: "ratio", labelKey: "browser.sort.ratio" },
];

export const GROUP_KEYS: { key: GroupKey; labelKey: MessageKey }[] = [
  { key: "none", labelKey: "browser.group.none" },
  { key: "kind", labelKey: "browser.group.kind" },
  { key: "modified", labelKey: "browser.group.modified" },
  { key: "created", labelKey: "browser.group.created" },
  { key: "size", labelKey: "browser.group.size" },
  { key: "tags", labelKey: "browser.group.tags" },
  { key: "firstLetter", labelKey: "browser.group.firstLetter" },
  { key: "location", labelKey: "browser.group.location" },
];

export const ICON_SIZES: Record<IconSizeKey, { px: number; labelKey: MessageKey }> = {
  small: { px: 16, labelKey: "browser.iconSize.small" },
  medium: { px: 48, labelKey: "browser.iconSize.medium" },
  large: { px: 96, labelKey: "browser.iconSize.large" },
  xlarge: { px: 256, labelKey: "browser.iconSize.xlarge" },
};

export const ICON_SIZE_ORDER: IconSizeKey[] = ["small", "medium", "large", "xlarge"];

export const TEXT_SIZES: Record<TextSizeKey, { px: number; lines: number; labelKey: MessageKey }> =
  {
    small: { px: 11, lines: 2, labelKey: "browser.textSize.small" },
    medium: { px: 12, lines: 2, labelKey: "browser.textSize.medium" },
    large: { px: 14, lines: 3, labelKey: "browser.textSize.large" },
  };

export const TEXT_SIZE_ORDER: TextSizeKey[] = ["small", "medium", "large"];

export const GRID_SPACING: Record<
  GridSpacingKey,
  { gap: number; pad: number; labelKey: MessageKey }
> = {
  compact: { gap: 4, pad: 8, labelKey: "browser.spacing.compact" },
  normal: { gap: 12, pad: 16, labelKey: "browser.spacing.normal" },
  wide: { gap: 24, pad: 24, labelKey: "browser.spacing.wide" },
};

export const GRID_SPACING_ORDER: GridSpacingKey[] = ["compact", "normal", "wide"];

export interface ColumnDefinition {
  id: string;
  labelKey?: MessageKey;
  defaultWidth: number;
  minWidth: number;
  align: "left" | "right";
  sortKey?: SortKey;
  defaultVisible: boolean;
}

export const COLUMN_DEFINITIONS: ColumnDefinition[] = [
  {
    id: "name",
    labelKey: "browser.columns.name",
    defaultWidth: 320,
    minWidth: 160,
    align: "left",
    sortKey: "name",
    defaultVisible: true,
  },
  {
    id: "modified",
    labelKey: "browser.columns.modified",
    defaultWidth: 170,
    minWidth: 110,
    align: "left",
    sortKey: "modified",
    defaultVisible: true,
  },
  {
    id: "kind",
    labelKey: "browser.columns.kind",
    defaultWidth: 150,
    minWidth: 90,
    align: "left",
    sortKey: "kind",
    defaultVisible: true,
  },
  {
    id: "size",
    labelKey: "browser.columns.size",
    defaultWidth: 100,
    minWidth: 70,
    align: "right",
    sortKey: "size",
    defaultVisible: true,
  },
  {
    id: "created",
    labelKey: "browser.columns.created",
    defaultWidth: 170,
    minWidth: 110,
    align: "left",
    sortKey: "created",
    defaultVisible: false,
  },
  {
    id: "added",
    labelKey: "browser.columns.added",
    defaultWidth: 170,
    minWidth: 110,
    align: "left",
    sortKey: "added",
    defaultVisible: false,
  },
  {
    id: "tags",
    labelKey: "browser.columns.tags",
    defaultWidth: 120,
    minWidth: 80,
    align: "left",
    sortKey: "tags",
    defaultVisible: false,
  },
  {
    id: "dimensions",
    labelKey: "browser.columns.dimensions",
    defaultWidth: 120,
    minWidth: 80,
    align: "left",
    sortKey: "dimensions",
    defaultVisible: false,
  },
  {
    id: "duration",
    labelKey: "browser.columns.duration",
    defaultWidth: 90,
    minWidth: 70,
    align: "right",
    sortKey: "duration",
    defaultVisible: false,
  },
  {
    id: "path",
    labelKey: "browser.columns.path",
    defaultWidth: 240,
    minWidth: 120,
    align: "left",
    sortKey: "path",
    defaultVisible: false,
  },
  {
    id: "extension",
    labelKey: "browser.columns.extension",
    defaultWidth: 90,
    minWidth: 60,
    align: "left",
    sortKey: "extension",
    defaultVisible: false,
  },
  {
    id: "comments",
    labelKey: "browser.columns.comments",
    defaultWidth: 180,
    minWidth: 100,
    align: "left",
    defaultVisible: false,
  },
  {
    id: "title",
    labelKey: "browser.columns.title",
    defaultWidth: 160,
    minWidth: 90,
    align: "left",
    defaultVisible: false,
  },
  {
    id: "author",
    labelKey: "browser.columns.author",
    defaultWidth: 140,
    minWidth: 90,
    align: "left",
    defaultVisible: false,
  },
  {
    id: "album",
    labelKey: "browser.columns.album",
    defaultWidth: 140,
    minWidth: 90,
    align: "left",
    defaultVisible: false,
  },
  {
    id: "compressedSize",
    labelKey: "browser.columns.compressedSize",
    defaultWidth: 115,
    minWidth: 80,
    align: "right",
    sortKey: "compressedSize",
    defaultVisible: false,
  },
  {
    id: "ratio",
    labelKey: "browser.columns.ratio",
    defaultWidth: 70,
    minWidth: 60,
    align: "right",
    sortKey: "ratio",
    defaultVisible: false,
  },
];

/** Default columns shown when entering an archive location (Phase 11). */
export function archiveDefaultColumns(): ColumnConfig[] {
  const visible = new Set(["name", "size", "compressedSize", "ratio", "modified", "kind"]);
  return defaultColumns().map((column) => ({
    ...column,
    visible: visible.has(column.id),
  }));
}

export const SORT_KEYS_SET = new Set<SortKey>(SORT_KEYS.map((item) => item.key));
export const GROUP_KEYS_SET = new Set<GroupKey>(GROUP_KEYS.map((item) => item.key));
export const ICON_SIZE_SET = new Set(ICON_SIZE_ORDER);
export const TEXT_SIZE_SET = new Set(TEXT_SIZE_ORDER);
export const GRID_SPACING_SET = new Set(GRID_SPACING_ORDER);
export const VIEW_ID_SET = new Set<ViewMode>(VIEW_IDS);

export function defaultColumns(extraDefinitions: ColumnDefinition[] = []): ColumnConfig[] {
  return [...COLUMN_DEFINITIONS, ...extraDefinitions].map((definition) => ({
    id: definition.id,
    width: definition.defaultWidth,
    visible: definition.defaultVisible,
  }));
}

export function columnDefinition(id: string): ColumnDefinition | undefined {
  return COLUMN_DEFINITIONS.find((definition) => definition.id === id);
}

const FALLBACK_PLUGIN_COLUMN: Pick<ColumnDefinition, "defaultWidth" | "minWidth"> = {
  defaultWidth: 150,
  minWidth: 80,
};

export function normalizeColumns(
  input: unknown,
  extraDefinitions: ColumnDefinition[] = [],
): ColumnConfig[] {
  const extraById = new Map(extraDefinitions.map((definition) => [definition.id, definition]));
  const defaults = defaultColumns(extraDefinitions);
  if (!Array.isArray(input)) return defaults;
  const byId = new Map<string, ColumnConfig>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<ColumnConfig>;
    if (typeof item.id !== "string") continue;
    const definition = columnDefinition(item.id) ?? extraById.get(item.id);
    const fallback =
      definition ??
      (item.id.startsWith("plugin:")
        ? {
            ...FALLBACK_PLUGIN_COLUMN,
            id: item.id,
            align: "left" as const,
            defaultVisible: false,
          }
        : undefined);
    if (!fallback) continue;
    const width =
      typeof item.width === "number" && Number.isFinite(item.width)
        ? Math.max(fallback.minWidth, Math.min(900, Math.round(item.width)))
        : fallback.defaultWidth;
    byId.set(item.id, { id: item.id, width, visible: item.visible !== false });
  }
  // Preserve stored order and append any newly introduced columns at the end.
  const result: ColumnConfig[] = [];
  for (const raw of input) {
    const id = (raw as Partial<ColumnConfig> | null)?.id;
    if (typeof id !== "string") continue;
    const item = byId.get(id);
    if (item && !result.some((existing) => existing.id === id)) result.push(item);
  }
  for (const fallback of defaults) {
    if (!result.some((existing) => existing.id === fallback.id)) result.push(fallback);
  }
  // Ensure at least the name column stays visible.
  if (!result.some((column) => column.id === "name" && column.visible)) {
    const name = result.find((column) => column.id === "name");
    if (name) name.visible = true;
  }
  return result;
}

export function defaultTabViewPrefs(settings: Settings | null | undefined): TabViewPrefs {
  const views = settings?.views;
  return {
    viewMode: (views?.defaultView as ViewMode) ?? "details",
    sortKey: "name",
    sortDir: "asc",
    groupBy: "none",
    stacks: false,
    iconSize: views?.defaultIconSize ?? "medium",
    textSize: views?.defaultTextSize ?? "medium",
    gridSpacing: views?.defaultGridSpacing ?? "normal",
    labelPosition: "bottom",
    showItemInfo: views?.showItemInfo ?? false,
    showIconPreview: views?.showIconPreviews ?? true,
    relativeDates: views?.relativeDates ?? true,
    calculateAllSizes: views?.calculateFolderSizes ?? false,
    columns: defaultColumns(),
    columnWidth: 240,
    columnWidths: {},
    galleryZoom: 1,
    presetId: null,
  };
}

/** Merges persisted per-folder preferences over defaults, validating each field. */
export function applyFolderPrefs(
  base: TabViewPrefs,
  prefs: FolderViewPrefs | null | undefined,
): TabViewPrefs {
  if (!prefs || typeof prefs !== "object") return base;
  const next: TabViewPrefs = { ...base, columns: base.columns.map((column) => ({ ...column })) };
  if (typeof prefs.viewMode === "string" && VIEW_ID_SET.has(prefs.viewMode as ViewMode)) {
    next.viewMode = prefs.viewMode as ViewMode;
  }
  if (typeof prefs.sortKey === "string" && SORT_KEYS_SET.has(prefs.sortKey as SortKey)) {
    next.sortKey = prefs.sortKey as SortKey;
  }
  if (prefs.sortDir === "asc" || prefs.sortDir === "desc") next.sortDir = prefs.sortDir;
  if (typeof prefs.groupBy === "string" && GROUP_KEYS_SET.has(prefs.groupBy as GroupKey)) {
    next.groupBy = prefs.groupBy as GroupKey;
  }
  if (typeof prefs.stacks === "boolean") next.stacks = prefs.stacks;
  if (typeof prefs.iconSize === "string" && ICON_SIZE_SET.has(prefs.iconSize as IconSizeKey)) {
    next.iconSize = prefs.iconSize as IconSizeKey;
  }
  if (typeof prefs.textSize === "string" && TEXT_SIZE_SET.has(prefs.textSize as TextSizeKey)) {
    next.textSize = prefs.textSize as TextSizeKey;
  }
  if (
    typeof prefs.gridSpacing === "string" &&
    GRID_SPACING_SET.has(prefs.gridSpacing as GridSpacingKey)
  ) {
    next.gridSpacing = prefs.gridSpacing as GridSpacingKey;
  }
  if (prefs.labelPosition === "bottom" || prefs.labelPosition === "right") {
    next.labelPosition = prefs.labelPosition;
  }
  if (typeof prefs.showItemInfo === "boolean") next.showItemInfo = prefs.showItemInfo;
  if (typeof prefs.showIconPreview === "boolean") next.showIconPreview = prefs.showIconPreview;
  if (typeof prefs.relativeDates === "boolean") next.relativeDates = prefs.relativeDates;
  if (typeof prefs.calculateAllSizes === "boolean") {
    next.calculateAllSizes = prefs.calculateAllSizes;
  }
  if (prefs.columns !== undefined) next.columns = normalizeColumns(prefs.columns);
  if (typeof prefs.columnWidth === "number" && Number.isFinite(prefs.columnWidth)) {
    next.columnWidth = Math.max(120, Math.min(640, Math.round(prefs.columnWidth)));
  }
  if (prefs.columnWidths && typeof prefs.columnWidths === "object") {
    const widths: Record<string, number> = {};
    for (const [key, value] of Object.entries(prefs.columnWidths)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        widths[key] = Math.max(120, Math.min(640, Math.round(value)));
      }
    }
    next.columnWidths = widths;
  }
  if (typeof prefs.galleryZoom === "number" && Number.isFinite(prefs.galleryZoom)) {
    next.galleryZoom = Math.max(0.5, Math.min(4, prefs.galleryZoom));
  }
  if (prefs.presetId === null) {
    next.presetId = null;
  } else if (typeof prefs.presetId === "string" && prefs.presetId.trim()) {
    next.presetId = prefs.presetId;
  }
  return next;
}

/** Serializes tab view preferences into the compact folder-memory payload. */
export function prefsToFolderMemory(prefs: TabViewPrefs): FolderViewPrefs {
  return {
    viewMode: prefs.viewMode,
    iconSize: prefs.iconSize,
    textSize: prefs.textSize,
    gridSpacing: prefs.gridSpacing,
    labelPosition: prefs.labelPosition,
    showItemInfo: prefs.showItemInfo,
    showIconPreview: prefs.showIconPreview,
    relativeDates: prefs.relativeDates,
    calculateAllSizes: prefs.calculateAllSizes,
    sortKey: prefs.sortKey,
    sortDir: prefs.sortDir,
    groupBy: prefs.groupBy,
    stacks: prefs.stacks,
    columns: prefs.columns,
    columnWidth: prefs.columnWidth,
    columnWidths: prefs.columnWidths,
    galleryZoom: prefs.galleryZoom,
    presetId: prefs.presetId,
  };
}

/** Patch fields for applying a named view preset to the active tab. */
export function viewPresetFields(preset: ViewPreset): Partial<TabViewPrefs> {
  return {
    viewMode: preset.viewMode,
    iconSize: preset.iconSize,
    textSize: preset.textSize,
    gridSpacing: preset.gridSpacing,
    sortKey: SORT_KEYS_SET.has(preset.sortKey as SortKey) ? (preset.sortKey as SortKey) : "name",
    sortDir: preset.sortDir === "desc" ? "desc" : "asc",
    groupBy: GROUP_KEYS_SET.has(preset.groupBy as GroupKey) ? preset.groupBy : "none",
    stacks: preset.stacks === true,
  };
}

export function sortKeyForColumn(columnId: string): SortKey | undefined {
  return columnDefinition(columnId)?.sortKey;
}
