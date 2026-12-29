// Drag-and-drop resolution rules (Phase 4, items 4.08/4.10; Section 5.5).
// Pure functions keep volume/modifier/invalid-drop rules testable.

import type { MessageKey } from "@/i18n";
import { isPathInside } from "@/lib/pathDisplay";

export type DragEffect = "move" | "copy" | "link" | "none";
export type DropTargetKind =
  | "folder"
  | "current"
  | "sidebar-folder"
  | "breadcrumb"
  | "pathbar"
  | "column"
  | "tab"
  | "trash"
  | "tag"
  | "favorites"
  | "smart-folder";

export interface DropModifiers {
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export function resolveDragEffect(input: {
  sameVolume: boolean;
  modifiers: DropModifiers;
  rightDrag?: boolean;
}): DragEffect {
  const { sameVolume, modifiers } = input;
  const ctrl = modifiers.ctrlKey || modifiers.metaKey === true;
  const shift = modifiers.shiftKey;
  if (input.rightDrag) {
    // Right-drag shows a menu on drop; the default action follows volume rules.
    return sameVolume ? "move" : "copy";
  }
  if (ctrl && shift) return "link";
  if (ctrl) return "copy";
  if (shift) return "move";
  return sameVolume ? "move" : "copy";
}

export interface DropSourceItem {
  path: string;
  kind: string;
}

export interface DropTargetInfo {
  kind: DropTargetKind;
  path?: string;
  label?: string;
}

export interface DropValidation {
  valid: boolean;
  reason?: MessageKey;
}

export function validateDrop(
  sources: DropSourceItem[],
  target: DropTargetInfo,
  context: { platform: string; provider?: string; readOnly?: boolean },
): DropValidation {
  const provider = context.provider ?? "local";
  if (sources.length === 0) return { valid: false, reason: "browser.drop.noSources" };
  if (provider === "volume") {
    if (context.readOnly) {
      return { valid: false, reason: "browser.reason.volumeReadOnly" };
    }
    switch (target.kind) {
      case "folder":
      case "current":
      case "breadcrumb":
      case "pathbar":
      case "column":
        if (!target.path) return { valid: false, reason: "browser.drop.invalidTarget" };
        if (sources.some((source) => source.path.startsWith("volume-entry:"))) {
          return { valid: false, reason: "browser.reason.volumeUnsupported" };
        }
        return { valid: true };
      case "trash":
      case "tag":
      case "favorites":
      case "smart-folder":
      case "tab":
      case "sidebar-folder":
        return { valid: false, reason: "browser.reason.volumeUnsupported" };
    }
  }
  if (provider !== "local" || context.readOnly) {
    return { valid: false, reason: "browser.reason.readOnlyProvider" };
  }
  switch (target.kind) {
    case "smart-folder":
      return { valid: false, reason: "browser.drop.smartFolderNoOp" };
    case "tag":
      return { valid: true };
    case "favorites":
      // Dropping folders onto Favorites pins them.
      if (!sources.every((source) => source.kind === "folder")) {
        return { valid: false, reason: "browser.drop.onlyFoldersFavorites" };
      }
      return { valid: true };
    case "trash":
      return { valid: true };
    case "tab":
      if (!sources.some((source) => source.kind === "folder")) {
        return { valid: false, reason: "browser.drop.tabNeedsFolder" };
      }
      return { valid: true };
    case "folder":
    case "current":
    case "sidebar-folder":
    case "breadcrumb":
    case "pathbar":
    case "column": {
      const destination = target.path;
      if (!destination) return { valid: false, reason: "browser.drop.invalidTarget" };
      for (const source of sources) {
        if (source.kind !== "folder" && source.kind !== "file" && source.kind !== "symlink") {
          continue;
        }
        // Moving/dropping a folder into itself or a descendant is invalid.
        if (source.kind === "folder" && isPathInside(destination, source.path, context.platform)) {
          return { valid: false, reason: "browser.drop.intoItself" };
        }
        // Dropping into the folder the item already lives in is a no-op.
        const parent = parentPath(source.path, context.platform);
        if (parent && parent.toLowerCase() === destination.toLowerCase()) {
          return { valid: false, reason: "browser.drop.sameParent" };
        }
      }
      return { valid: true };
    }
  }
}

export function parentPath(path: string, platform: string): string {
  if (platform === "windows") {
    const normalized = path.replace(/\//g, "\\").replace(/\\+$/, "");
    if (/^[A-Za-z]:$/.test(normalized)) return "";
    const index = normalized.lastIndexOf("\\");
    if (index < 0) return "";
    if (index === 2 && /^[A-Za-z]:/.test(normalized)) return `${normalized.slice(0, 2)}\\`;
    return normalized.slice(0, index) || `${normalized.slice(0, 2)}\\`;
  }
  const normalized = path.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return "";
  const index = normalized.lastIndexOf("/");
  return index <= 0 ? "/" : normalized.slice(0, index);
}

export function effectLabelKey(effect: DragEffect, targetLabel?: string): MessageKey {
  if (effect === "copy") return "browser.drag.copyTo";
  if (effect === "link") return "browser.drag.linkTo";
  if (effect === "move") return "browser.drag.moveTo";
  return targetLabel ? "browser.drag.cannotDrop" : "browser.drag.dragHint";
}

/** Resolves the drop target kind from data attributes on an element. */
export function parseDropTargetElement(element: HTMLElement | null): {
  kind: DropTargetKind;
  path?: string;
  label?: string;
  tabId?: string;
} | null {
  if (!element) return null;
  const closest = element.closest<HTMLElement>("[data-drop-kind]");
  if (!closest) return null;
  const kind = closest.dataset.dropKind as DropTargetKind | undefined;
  if (!kind) return null;
  return {
    kind,
    path: closest.dataset.dropPath || undefined,
    label: closest.dataset.dropLabel || undefined,
    tabId: closest.dataset.dropTabId || undefined,
  };
}
