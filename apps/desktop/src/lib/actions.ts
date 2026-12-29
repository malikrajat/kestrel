// Central command/action enablement matrix (Phase 4, item 4.04).
// Menus, toolbar, shortcuts and context menus derive enabled/visible/checked
// from this single evaluator so parity gaps stay visible in tests.

import type { MessageKey } from "@/i18n";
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
  /** Phase 15: the active volume session has confirmed write access. */
  volumeWritable?: boolean;
}

export interface ActionState {
  enabled: boolean;
  visible: boolean;
  checked?: boolean;
  reason?: MessageKey;
}

const READ_ONLY = "browser.reason.readOnlyProvider";
const VOLUME_READ_ONLY = "browser.reason.volumeReadOnly";
const VOLUME_UNSUPPORTED = "browser.reason.volumeUnsupported";
const VOLUME_CUT_UNSUPPORTED = "browser.reason.volumeCutUnsupported";

function isLocalWritable(ctx: ActionContext): boolean {
  return ctx.provider === "local" && !ctx.readOnly;
}

function isVolume(ctx: ActionContext): boolean {
  return ctx.provider === "volume";
}

function isVolumeWritable(ctx: ActionContext): boolean {
  return ctx.provider === "volume" && ctx.volumeWritable === true;
}

function isWritableFolder(ctx: ActionContext): boolean {
  return isLocalWritable(ctx) || isVolumeWritable(ctx);
}

function volumeDisabledReason(ctx: ActionContext): MessageKey {
  return isVolumeWritable(ctx) ? VOLUME_UNSUPPORTED : VOLUME_READ_ONLY;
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
      if (!isWritableFolder(ctx)) {
        return {
          enabled: false,
          visible: true,
          reason: isVolume(ctx) ? VOLUME_READ_ONLY : READ_ONLY,
        };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount === 1, visible: true };
    case "properties":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: VOLUME_UNSUPPORTED };
      }
      if (ctx.provider === "trash" || ctx.provider === "home" || ctx.provider === "recents") {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return {
        enabled: ctx.hasSelection || (ctx.provider === "local" && Boolean(ctx.locationPath)),
        visible: true,
      };
    case "newFolder":
      if (!isWritableFolder(ctx)) {
        return {
          enabled: false,
          visible: true,
          reason: isVolume(ctx) ? VOLUME_READ_ONLY : READ_ONLY,
        };
      }
      return { enabled: true, visible: true };
    case "newFolderWithItems":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: volumeDisabledReason(ctx) };
      }
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "duplicate":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: volumeDisabledReason(ctx) };
      }
      if (!isLocalWritable(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "makeAlias":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: volumeDisabledReason(ctx) };
      }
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
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: volumeDisabledReason(ctx) };
      }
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
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: volumeDisabledReason(ctx) };
      }
      if (ctx.provider === "trash" || ctx.provider === "home" || ctx.provider === "recents") {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "moveToTrash":
      if (isVolume(ctx)) {
        // Volumes have no Trash; permanent deletion is the explicit action.
        return { enabled: false, visible: true, reason: VOLUME_UNSUPPORTED };
      }
      if (!canActOnRealFiles(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection, visible: true };
    case "permanentDelete":
      if (isVolume(ctx)) {
        return {
          enabled: ctx.hasSelection && isVolumeWritable(ctx),
          visible: true,
          reason: VOLUME_READ_ONLY,
        };
      }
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
      if (isVolume(ctx)) {
        return {
          enabled: false,
          visible: true,
          reason: isVolumeWritable(ctx) ? VOLUME_CUT_UNSUPPORTED : VOLUME_READ_ONLY,
        };
      }
      if (!canActOnRealFiles(ctx)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "copy":
      return {
        enabled:
          ctx.hasSelection &&
          ctx.selectionCount > 0 &&
          ((isRealFileProvider(ctx.provider) && !ctx.readOnly) ||
            ctx.provider === "archive" ||
            ctx.provider === "volume"),
        visible: true,
      };
    case "paste":
      if (!isWritableFolder(ctx)) {
        return {
          enabled: false,
          visible: true,
          reason: isVolume(ctx) ? VOLUME_READ_ONLY : READ_ONLY,
        };
      }
      return {
        enabled: Boolean(ctx.clipboardHasFiles),
        visible: true,
      };
    case "pasteShortcut":
      if (!isLocalWritable(ctx)) {
        return {
          enabled: false,
          visible: true,
          reason: isVolume(ctx) ? volumeDisabledReason(ctx) : READ_ONLY,
        };
      }
      return { enabled: Boolean(ctx.clipboardHasFiles), visible: true };
    case "copyPath":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: VOLUME_UNSUPPORTED };
      }
      return { enabled: ctx.hasSelection || Boolean(ctx.locationPath), visible: true };
    case "copyName":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: VOLUME_UNSUPPORTED };
      }
      if (!isRealFileProvider(ctx.provider)) {
        return { enabled: false, visible: true, reason: READ_ONLY };
      }
      return { enabled: ctx.hasSelection && ctx.selectionCount > 0, visible: true };
    case "copyFolderPath":
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: VOLUME_UNSUPPORTED };
      }
      return { enabled: ctx.provider === "local" && Boolean(ctx.locationPath), visible: true };
    case "selectAll":
      return {
        enabled:
          isRealFileProvider(ctx.provider) ||
          ctx.provider === "home" ||
          ctx.provider === "recents" ||
          ctx.provider === "volume",
        visible: true,
      };
    case "selectNone":
      return { enabled: ctx.hasSelection, visible: true };
    case "invertSelection":
      return {
        enabled: isRealFileProvider(ctx.provider) || ctx.provider === "volume",
        visible: true,
      };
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
      if (isVolume(ctx)) {
        return { enabled: false, visible: true, reason: volumeDisabledReason(ctx) };
      }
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
      if (isVolume(ctx)) {
        return { enabled: false, visible: false, reason: VOLUME_UNSUPPORTED };
      }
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
        enabled:
          ctx.provider === "local" || ctx.provider === "archive" || ctx.provider === "volume",
        visible: true,
      };
    case "editPath":
      return {
        enabled:
          ctx.provider === "local" || ctx.provider === "archive" || ctx.provider === "volume",
        visible: true,
      };
  }
}
