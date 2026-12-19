// Windows 11-style "Show more options" delta filter.
//
// Kestrel's main context menu already contains modern equivalents for many
// shell verbs (Open, Copy, Cut, Paste, Delete, Rename, Properties, Share,
// Open With, Make Alias/Create shortcut, Copy path, Open in Terminal). The
// classic shell submenu must only show commands that are not already present
// in the main menu — a delta, never duplicates. Promoted classic verbs
// (Print/Edit/Restore previous versions/Pin to Start) are shown at the top
// level and are therefore excluded from the submenu as well.

import type { ShellVerb } from "@/lib/ipc/types";

export type ShellMenuContext = "item" | "background";

/** Classic shell verbs promoted to the top level of Kestrel's menu. */
export const PROMOTED_SHELL_CANONICALS = [
  "print",
  "edit",
  "previousversions",
  "pintostart",
] as const;

const PROMOTED_SET = new Set<string>(PROMOTED_SHELL_CANONICALS);

const ITEM_MAIN_MENU_CANONICALS = new Set([
  "open",
  "openwith",
  "cut",
  "copy",
  "paste",
  "delete",
  "rename",
  "properties",
  "share",
  "link",
  "copyaspath",
  "open-terminal",
  ...PROMOTED_SET,
]);

const BACKGROUND_MAIN_MENU_CANONICALS = new Set([
  "paste",
  "properties",
  "open-terminal",
  ...PROMOTED_SET,
]);

const ITEM_MAIN_MENU_LABELS = new Set([
  "open",
  "open with",
  "cut",
  "copy",
  "paste",
  "delete",
  "rename",
  "properties",
  "share",
  "create shortcut",
  "copy as path",
  "open in terminal",
  "open in editor",
  "print",
  "edit",
  "restore previous versions",
  "pin to start",
]);

const BACKGROUND_MAIN_MENU_LABELS = new Set([
  "paste",
  "paste shortcut",
  "new",
  "refresh",
  "properties",
  "open in terminal",
  "select all",
  "invert selection",
  "select none",
  "print",
  "edit",
  "restore previous versions",
  "pin to start",
]);

/** Normalizes a shell label for duplicate comparison (case, ampersands, ellipsis). */
export function normalizeShellLabel(label: string): string {
  return label
    .replace(/&/g, "")
    .replace(/\u2026|\.\.\./g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isDuplicate(verb: ShellVerb, canonicals: Set<string>, labels: Set<string>): boolean {
  const canonical = verb.canonical?.trim().toLowerCase();
  if (canonical && canonicals.has(canonical)) return true;
  return labels.has(normalizeShellLabel(verb.label));
}

function filterVerbList(
  verbs: ShellVerb[],
  canonicals: Set<string>,
  labels: Set<string>,
): ShellVerb[] {
  const output: ShellVerb[] = [];
  let separatorPending = false;
  for (const verb of verbs) {
    if (verb.isSeparator) {
      separatorPending = output.length > 0;
      continue;
    }
    if (isDuplicate(verb, canonicals, labels)) continue;
    if (verb.isSubmenu) {
      const children = filterVerbList(verb.children ?? [], canonicals, labels);
      if (children.length === 0) continue;
      if (separatorPending) {
        output.push({
          id: -output.length - 1,
          label: "",
          isSeparator: true,
          isSubmenu: false,
        });
      }
      output.push({ ...verb, children });
      separatorPending = false;
      continue;
    }
    if (separatorPending) {
      output.push({
        id: -output.length - 1,
        label: "",
        isSeparator: true,
        isSubmenu: false,
      });
    }
    output.push(verb);
    separatorPending = false;
  }
  return output;
}

/**
 * Returns only the classic shell verbs that are not already represented in
 * the main Kestrel context menu for the given surface.
 */
export function filterShellMenuDelta(verbs: ShellVerb[], context: ShellMenuContext): ShellVerb[] {
  return filterVerbList(
    verbs,
    context === "item" ? ITEM_MAIN_MENU_CANONICALS : BACKGROUND_MAIN_MENU_CANONICALS,
    context === "item" ? ITEM_MAIN_MENU_LABELS : BACKGROUND_MAIN_MENU_LABELS,
  );
}

/** Computes the top-level verb labels already present in the main menu. */
export function mainMenuDuplicateLabels(context: ShellMenuContext): Set<string> {
  return context === "item" ? ITEM_MAIN_MENU_LABELS : BACKGROUND_MAIN_MENU_LABELS;
}

/** Computes the top-level canonicals already present in the main menu. */
export function mainMenuDuplicateCanonicals(context: ShellMenuContext): Set<string> {
  return context === "item" ? ITEM_MAIN_MENU_CANONICALS : BACKGROUND_MAIN_MENU_CANONICALS;
}
