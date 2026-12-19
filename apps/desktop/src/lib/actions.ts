// Central command/action enablement matrix (Phase 4, item 4.04).
// Menus, toolbar, shortcuts and context menus derive enabled/visible/checked
// from this single evaluator so parity gaps stay visible in tests.

import type { EntryKind, TabProvider, ViewMode } from "@/lib/ipc/types";

export type ActionId =
  | "open"
  | "openInNewTab"
  | "openInNewWindow"
  | "cut"
  | "copy"
  | "paste"
  | "pasteShortcut"
  | "copyPath"
  | "copyName"
  | "copyFolderPath"
  | "selectAll"
  | "selectNone"
  | "invertSelection"
  | "rename"
  | "properties"
  | "newFolder"
  | "newFolderWithItems"
  | "duplicate"
  | "makeAlias"
  | "showOriginal"
  | "compress"
  | "extract"
  | "tag"
  | "moveToTrash"
  | "permanentDelete"
  | "restoreFromTrash"
  | "deleteFromTrash"
  | "emptyTrash"
  | "undo"
  | "redo"
  | "refresh"
  | "quickLook"
  | "rotateLeft"
  | "rotateRight"
  | "saveRotatedCopy"
  | "pinFavorite"
  | "unpinFavorite"
  | "goBack"
  | "goForward"
  | "goUp"
  | "editPath";

export interface ActionContext {
  hasSelection: boolean;
  selectionCount: number;
  contextTargetKind?: EntryKind | null;
  /** Provider id; local is the only writable provider in Phase 4. */
  provider: TabProvider | string;
  readOnly?: boolean;
  clipboardHasFiles: boolean;
  clipboardHasText?: boolean;
  inRename?: boolean;
  isFavorite?: boolean;
  viewMode?: ViewMode;
  historyIndex?: number;
  historyLength?: number;
  locationPath?: string;
  /** True when a drop/context menu target folder is writable. */
  writable?: boolean;
  /** Number of entries in the Trash view (for Empty Trash enablement). */
  trashCount?: number;
  canUndo?: boolean;
  canRedo?: boolean;
  /** Phase 7 preview setting toggle (Quick Look enabled). */
  quickLookEnabled?: boolean;
}

export interface ActionState {
  enabled: boolean;
  visible: boolean;
  checked?: boolean;
  reason?: string;
}

const READ_ONLY = "browser.reason.readOnlyProvider";

function isLocalWritable(ctx: ActionContext): boolean {
  return ctx.provider === "local" && !ctx.readOnly;
}

/** Providers whose entries are real local files/folders (search results,
 * Smart Folders and the Gallery hub map to real paths with full file actions). */
export function isRealFileProvider(provider: string): boolean {
  return (
    provider === "local" ||
    provider === "search" ||
    provider === "smart-folder" ||
    provider === "gallery"
  );
}

function canActOnRealFiles(ctx: ActionContext): boolean {
  return isRealFileProvider(ctx.provider) && !ctx.readOnly;
}

export function getActionState(action: ActionId, ctx: ActionContext): ActionState {
  if (ctx.inRename) {
    // While inline rename is active only navigation/refresh remain available.
    const nav = new Set<ActionId>(["goBack", "goForward", "goUp", "refresh", "editPath"]);
    return { enabled: nav.has(action), visible: true };
  }
  switch (action) {
    case "open":
    case "openInNewTab":
    case "openInNewWindow":
      return { enabled: ctx.hasSelection, visible: true };
    case "rename":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount === 1, visible: true };
    case "properties":
      if (ctx.provider === "trash" || ctx.provider === "home" || ctx.provider === "recents") {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return {
        enabled: ctx.hasSelection || (ctx.provider === "local" && Boolean(ctx.locationPath)),
        visible: true,
      };
    case "newFolder":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: true, visible: true };
    case "newFolderWithItems":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "duplicate":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "makeAlias":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "showOriginal":
      if (!isRealFileProvider(ctx.provider) && ctx.provider !== "archive") {
        return { enabled: false, visible: false };
      }
      return {
        enabled:
          ctx.hasSelection &&
          ctx.selectionCount === 1 &&
          ctx.contextTargetKind !== null &&
          ctx.contextTargetKind !== "folder",
        visible: true,
      };
    case "compress":
      if (ctx.provider !== "local" && !isRealFileProvider(ctx.provider)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      if (ctx.provider === "archive") {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "extract":
      if (ctx.provider !== "archive" && ctx.contextTargetKind !== "archive") {
        return { enabled: false, visible: false };
      }
      return { enabled: true, visible: true };
    case "tag":
      if (ctx.provider === "trash" || ctx.provider === "home" || ctx.provider === "recents") {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "moveToTrash":
      if (!canActOnRealFiles(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection, visible: true };
    case "permanentDelete":
      if (!canActOnRealFiles(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection, visible: true };
    case "restoreFromTrash":
      if (ctx.provider !== "trash") {
        return { enabled: false, visible: false };
      }
      return { enabled: ctx.hasSelection, visible: true };
    case "deleteFromTrash":
      if (ctx.provider !== "trash") {
        return { enabled: false, visible: false };
      }
      return { enabled: ctx.hasSelection, visible: true };
    case "emptyTrash":
      if (ctx.provider !== "trash") {
        return { enabled: false, visible: false };
      }
      return { enabled: (ctx.trashCount ?? 0) > 0, visible: true };
    case "undo":
      return { enabled: ctx.canUndo === true, visible: true };
    case "redo":
      return { enabled: ctx.canRedo === true, visible: true };
    case "cut":
      if (!canActOnRealFiles(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "copy":
      return {
        enabled:
          ctx.hasSelection &&
          ctx.selectionCount > 0 &&
          ((isRealFileProvider(ctx.provider) && !ctx.readOnly) || ctx.provider === "archive"),
        visible: true,
      };
    case "paste":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return {
        enabled: Boolean(ctx.clipboardHasFiles),
        visible: true,
      };
    case "pasteShortcut":
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: Boolean(ctx.clipboardHasFiles), visible: true };
    case "copyPath":
      return { enabled: ctx.hasSelection || Boolean(ctx.locationPath), visible: true };
    case "copyName":
      if (!isRealFileProvider(ctx.provider)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "copyFolderPath":
      return { enabled: ctx.provider === "local" && Boolean(ctx.locationPath), visible: true };
    case "selectAll":
      return {
        enabled:
          isRealFileProvider(ctx.provider) || ctx.provider === "home" || ctx.provider === "recents",
        visible: true,
      };
    case "selectNone":
      return { enabled: ctx.hasSelection, visible: true };
    case "invertSelection":
      return { enabled: isRealFileProvider(ctx.provider), visible: true };
    case "refresh":
      return { enabled: Boolean(ctx.locationPath) || ctx.provider !== "home", visible: true };
    case "quickLook":
      if (ctx.quickLookEnabled === false) {
        return {
          enabled: false,
          visible: true,
          reason: "preview.quickLook.disabledReason",
        };
      }
      return {
        enabled: ctx.hasSelection && ctx.selectionCount > 0 && ctx.provider !== "trash",
        visible: true,
      };
    case "rotateLeft":
    case "rotateRight":
    case "saveRotatedCopy":
      if (ctx.provider === "trash" || ctx.provider === "home" || ctx.provider === "recents") {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return {
        enabled:
          !ctx.readOnly &&
          ctx.hasSelection &&
          ctx.selectionCount === 1 &&
          ctx.contextTargetKind === "file",
        visible: true,
      };
    case "pinFavorite":
      return {
        enabled: Boolean(ctx.hasSelection) && ctx.contextTargetKind !== null,
        visible: !ctx.isFavorite,
      };
    case "unpinFavorite":
      return { enabled: Boolean(ctx.hasSelection), visible: Boolean(ctx.isFavorite) };
    case "goBack":
      return { enabled: (ctx.historyIndex ?? 0) > 0, visible: true };
    case "goForward":
      return {
        enabled: (ctx.historyIndex ?? 0) < (ctx.historyLength ?? 0) - 1,
        visible: true,
      };
    case "goUp":
      return {
        enabled: ctx.provider === "local" || ctx.provider === "archive",
        visible: true,
      };
    case "editPath":
      return {
        enabled: ctx.provider === "local" || ctx.provider === "archive",
        visible: true,
      };
  }
}

/** Simple guard used by commands that act on the active view. */
export function isActionEnabled(action: ActionId, ctx: ActionContext): boolean {
  return getActionState(action, ctx).enabled;
}

export function actionContextFromTab(
  tab:
    | {
        selection: string[];
        location: { provider: string; path: string };
      }
    | null
    | undefined,
  extra: Partial<ActionContext> = {},
): ActionContext {
  return {
    hasSelection: Boolean(tab && tab.selection.length > 0),
    selectionCount: tab?.selection.length ?? 0,
    provider: tab?.location.provider ?? "home",
    locationPath: tab?.location.path ?? "",
    clipboardHasFiles: false,
    ...extra,
  };
}
