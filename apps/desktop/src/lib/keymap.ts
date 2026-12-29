// Keymap preset resolution (Phase 4, item 4.03; Section 5.3 of the plan).
// The Windows/PC preset is the default on both platforms; macOS-style resolves
// Cmd to Ctrl and swaps Enter/rename semantics.

import type { MessageKey } from "@/i18n";
import type { KeyboardPreset } from "@/lib/ipc/types";

export type KeymapAction =
  | "open"
  | "openInNewTab"
  | "rename"
  | "quickLook"
  | "back"
  | "forward"
  | "up"
  | "goHome"
  | "goRecents"
  | "goGallery"
  | "editPath"
  | "copyPath"
  | "pasteMove"
  | "duplicate"
  | "copy"
  | "cut"
  | "paste"
  | "pasteShortcut"
  | "makeAlias"
  | "showOriginal"
  | "selectAll"
  | "selectNone"
  | "invertSelection"
  | "newFolder"
  | "newTextDocument"
  | "undo"
  | "redo"
  | "delete"
  | "permanentDelete"
  | "properties"
  | "toggleHidden"
  | "sortAscending"
  | "sortDescending"
  | "contextMenu"
  | "commandPalette"
  | "splitPane"
  | "toggleSplitOrientation"
  | "toggleLinkedNavigation"
  | "batchRename"
  | "powerTools"
  | "pinTab"
  | "copyToOtherPane"
  | "moveToOtherPane"
  | "toggleSidebar"
  | "togglePreviewPane"
  | "toggleDetailsPane"
  | "newTab"
  | "newWindow"
  | "closeTab"
  | "reopenTab"
  | "openSettings";

/** Phase 14 extra actions (dual pane, palette, tools) and shell shortcuts. */
export const EXTRA_ACTION_DEFAULTS: Partial<Record<KeymapAction, string[]>> = {
  commandPalette: ["Ctrl+Shift+P", "Ctrl+K"],
  splitPane: ["Ctrl+Shift+D"],
  toggleSplitOrientation: [],
  toggleLinkedNavigation: [],
  batchRename: ["Ctrl+Shift+F2"],
  powerTools: ["Ctrl+Alt+T"],
  pinTab: [],
  copyToOtherPane: ["F5"],
  moveToOtherPane: ["F6"],
  openInNewTab: ["Ctrl+Enter"],
  selectNone: ["Ctrl+Shift+A"],
  sortAscending: ["Alt+Shift+ArrowUp"],
  sortDescending: ["Alt+Shift+ArrowDown"],
  goHome: ["Alt+Home"],
  goRecents: ["Alt+R"],
  goGallery: ["Alt+G"],
  toggleSidebar: ["Ctrl+B"],
  togglePreviewPane: ["Alt+P"],
  toggleDetailsPane: ["Alt+Shift+P"],
  newTab: ["Ctrl+T"],
  newWindow: ["Ctrl+N"],
  closeTab: ["Ctrl+W"],
  reopenTab: ["Ctrl+Shift+T"],
  openSettings: ["Ctrl+,"],
  newTextDocument: [],
};

export const KEYMAP_ACTION_LABELS: Record<KeymapAction, MessageKey> = {
  open: "phase14.keybindings.actions.open",
  openInNewTab: "phase14.keybindings.actions.openInNewTab",
  rename: "phase14.keybindings.actions.rename",
  quickLook: "phase14.keybindings.actions.quickLook",
  back: "phase14.keybindings.actions.back",
  forward: "phase14.keybindings.actions.forward",
  up: "phase14.keybindings.actions.up",
  goHome: "phase14.keybindings.actions.goHome",
  goRecents: "phase14.keybindings.actions.goRecents",
  goGallery: "phase14.keybindings.actions.goGallery",
  editPath: "phase14.keybindings.actions.editPath",
  copyPath: "phase14.keybindings.actions.copyPath",
  pasteMove: "phase14.keybindings.actions.pasteMove",
  duplicate: "phase14.keybindings.actions.duplicate",
  copy: "phase14.keybindings.actions.copy",
  cut: "phase14.keybindings.actions.cut",
  paste: "phase14.keybindings.actions.paste",
  pasteShortcut: "phase14.keybindings.actions.pasteShortcut",
  makeAlias: "phase14.keybindings.actions.makeAlias",
  showOriginal: "phase14.keybindings.actions.showOriginal",
  selectAll: "phase14.keybindings.actions.selectAll",
  selectNone: "phase14.keybindings.actions.selectNone",
  invertSelection: "phase14.keybindings.actions.invertSelection",
  newFolder: "phase14.keybindings.actions.newFolder",
  newTextDocument: "phase14.keybindings.actions.newTextDocument",
  undo: "phase14.keybindings.actions.undo",
  redo: "phase14.keybindings.actions.redo",
  delete: "phase14.keybindings.actions.delete",
  permanentDelete: "phase14.keybindings.actions.permanentDelete",
  properties: "phase14.keybindings.actions.properties",
  toggleHidden: "phase14.keybindings.actions.toggleHidden",
  sortAscending: "phase14.keybindings.actions.sortAscending",
  sortDescending: "phase14.keybindings.actions.sortDescending",
  contextMenu: "phase14.keybindings.actions.contextMenu",
  commandPalette: "phase14.keybindings.actions.commandPalette",
  splitPane: "phase14.keybindings.actions.splitPane",
  toggleSplitOrientation: "phase14.keybindings.actions.toggleSplitOrientation",
  toggleLinkedNavigation: "phase14.keybindings.actions.toggleLinkedNavigation",
  batchRename: "phase14.keybindings.actions.batchRename",
  powerTools: "phase14.keybindings.actions.powerTools",
  pinTab: "phase14.keybindings.actions.pinTab",
  copyToOtherPane: "phase14.keybindings.actions.copyToOtherPane",
  moveToOtherPane: "phase14.keybindings.actions.moveToOtherPane",
  toggleSidebar: "phase14.keybindings.actions.toggleSidebar",
  togglePreviewPane: "phase14.keybindings.actions.togglePreviewPane",
  toggleDetailsPane: "phase14.keybindings.actions.toggleDetailsPane",
  newTab: "phase14.keybindings.actions.newTab",
  newWindow: "phase14.keybindings.actions.newWindow",
  closeTab: "phase14.keybindings.actions.closeTab",
  reopenTab: "phase14.keybindings.actions.reopenTab",
  openSettings: "phase14.keybindings.actions.openSettings",
};

export const KEYBINDABLE_ACTIONS: KeymapAction[] = [
  "commandPalette",
  "splitPane",
  "toggleSplitOrientation",
  "toggleLinkedNavigation",
  "batchRename",
  "powerTools",
  "pinTab",
  "copyToOtherPane",
  "moveToOtherPane",
  "open",
  "openInNewTab",
  "rename",
  "quickLook",
  "back",
  "forward",
  "up",
  "goHome",
  "goRecents",
  "goGallery",
  "editPath",
  "copy",
  "cut",
  "paste",
  "pasteMove",
  "pasteShortcut",
  "copyPath",
  "duplicate",
  "makeAlias",
  "showOriginal",
  "selectAll",
  "selectNone",
  "invertSelection",
  "newFolder",
  "newTextDocument",
  "undo",
  "redo",
  "delete",
  "permanentDelete",
  "properties",
  "toggleHidden",
  "sortAscending",
  "sortDescending",
  "contextMenu",
  "toggleSidebar",
  "togglePreviewPane",
  "toggleDetailsPane",
  "newTab",
  "newWindow",
  "closeTab",
  "reopenTab",
  "openSettings",
];

const KEYMAP_ACTION_SET = new Set<string>(KEYBINDABLE_ACTIONS);

export interface KeybindingOverride {
  action: string;
  combo: string;
}

function normalizeEventKey(input: KeyInput): string {
  const key = input.key;
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/** Canonical combo string for the keyboard editor (e.g. `Ctrl+Shift+P`). */
export function comboFromEvent(input: KeyInput): string {
  const parts: string[] = [];
  if (input.ctrlKey || input.metaKey) parts.push("Ctrl");
  if (input.altKey) parts.push("Alt");
  if (input.shiftKey) parts.push("Shift");
  const key = normalizeEventKey(input);
  if (key === "Control" || key === "Shift" || key === "Alt" || key === "Meta") {
    return parts.join("+");
  }
  parts.push(key);
  return parts.join("+");
}

interface ParsedCombo {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export function parseCombo(combo: string): ParsedCombo | null {
  const trimmed = combo.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split("+").map((token) => token.trim());
  if (tokens.some((token) => !token)) return null;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let key: string | null = null;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "ctrl" || lower === "cmd" || lower === "meta" || lower === "control") {
      ctrl = true;
    } else if (lower === "alt" || lower === "option") {
      alt = true;
    } else if (lower === "shift") {
      shift = true;
    } else {
      if (key !== null) return null;
      key = token;
    }
  }
  if (!key) return null;
  return { ctrl, alt, shift, key: key.length === 1 ? key.toUpperCase() : key };
}

export function comboMatchesEvent(combo: string, input: KeyInput): boolean {
  const parsed = parseCombo(combo);
  if (!parsed) return false;
  const ctrl = Boolean(input.ctrlKey || input.metaKey);
  if (ctrl !== parsed.ctrl) return false;
  if (Boolean(input.altKey) !== parsed.alt) return false;
  if (Boolean(input.shiftKey) !== parsed.shift) return false;
  const eventKey = normalizeEventKey(input);
  return eventKey.toLowerCase() === parsed.key.toLowerCase();
}

export function isValidCombo(combo: string): boolean {
  const parsed = parseCombo(combo);
  if (!parsed) return false;
  const key = parsed.key.toLowerCase();
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
  if (
    [
      "arrowleft",
      "arrowright",
      "arrowup",
      "arrowdown",
      "space",
      "tab",
      "enter",
      "delete",
      "backspace",
      "insert",
      "home",
      "end",
      "pageup",
      "pagedown",
      "contextmenu",
    ].includes(key)
  ) {
    return true;
  }
  return key.length === 1 && /[a-z0-9[\]\\,./;'`=-]/.test(key);
}

/**
 * Resolves a keyboard event to a configured or preset action. User
 * overrides (from Settings → Keybindings) take precedence; Phase 14 extra
 * actions fall back to their built-in combos.
 */
export function resolveConfiguredAction(
  preset: KeyboardPreset,
  input: KeyInput,
  overrides: readonly KeybindingOverride[] | null | undefined,
): KeymapAction | null {
  if (overrides && overrides.length > 0) {
    for (const override of overrides) {
      if (KEYMAP_ACTION_SET.has(override.action) && comboMatchesEvent(override.combo, input)) {
        return override.action as KeymapAction;
      }
    }
  }
  for (const [action, combos] of Object.entries(EXTRA_ACTION_DEFAULTS)) {
    if (!combos || combos.length === 0) continue;
    if (combos.some((combo) => comboMatchesEvent(combo, input))) {
      // F5/F6 copy/move are only active in split view; callers decide via the
      // action name and current layout state.
      return action as KeymapAction;
    }
  }
  return resolveKeymapAction(preset, input);
}

/** Default shortcut label for a semantic action (delegates to the shared table). */
export function extraActionLabel(action: KeymapAction, preset: KeyboardPreset): string {
  return shortcutLabel(action, preset);
}

/**
 * Shortcut label shown in menus/tooltips/toolbars, honoring the user's
 * configured keybinding override when present. Single source of truth for
 * displayed accelerators across the shell.
 */
export function configuredShortcutLabel(
  action: KeymapAction,
  preset: KeyboardPreset,
  overrides?: readonly KeybindingOverride[] | null,
): string {
  const override = overrides?.find((item) => item.action === action);
  if (override && isValidCombo(override.combo)) return override.combo;
  return shortcutLabel(action, preset);
}

export interface KeyInput {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

function normalizeKey(input: KeyInput): string {
  return input.key.toLowerCase();
}

/** Resolves a keyboard event to a semantic action for the chosen preset. */
export function resolveKeymapAction(preset: KeyboardPreset, input: KeyInput): KeymapAction | null {
  const key = normalizeKey(input);
  const ctrl = Boolean(input.ctrlKey || input.metaKey);
  const alt = Boolean(input.altKey);
  const shift = Boolean(input.shiftKey);
  const mac = preset === "macos-style";

  if (!ctrl && !alt && !shift) {
    if (key === "f2") return "rename";
    if (key === "f5") return null;
    if (key === "contextmenu" || key === "f10") return "contextMenu";
    if (key === " ") return "quickLook";
    if (key === "enter") return mac ? "rename" : "open";
  }
  if (key === "f10" && shift) return "contextMenu";
  if (key === "delete" && !ctrl && !alt) {
    return shift ? "permanentDelete" : "delete";
  }
  if (mac && ctrl && key === "delete" && !alt) return "delete";
  if (mac && ctrl && alt && key === "delete") return "permanentDelete";

  if (alt && !ctrl && key === "arrowleft") return "back";
  if (alt && !ctrl && key === "arrowright") return "forward";
  if (alt && !ctrl && key === "arrowup") return "up";
  if (alt && !ctrl && key === "enter") return "properties";

  if (ctrl && alt) {
    if (key === "v") return "pasteMove";
    if (mac && key === "c") return "copyPath";
    return null;
  }

  if (ctrl && !alt) {
    if (key === "z" && !shift) return "undo";
    if ((key === "z" && shift) || (key === "y" && !shift)) return "redo";
    if (key === "a") return "selectAll";
    if (shift && key === "i") return "invertSelection";
    if (shift && key === "n") return "newFolder";
    if (key === "c" && shift) return "copyPath";
    if (key === "c" && !shift) return "copy";
    if (key === "x" && !shift) return "cut";
    if (key === "v" && shift) return "pasteShortcut";
    if (key === "v") return "paste";
    if (key === "d" && !shift) return "duplicate";
    if (key === "i" && mac) return "properties";
    if (key === "o" && mac) return "open";
    if (key === "arrowdown" && mac) return "open";
    if (key === "arrowup" && mac) return "up";
    if (key === "[" && mac) return "back";
    if (key === "]" && mac) return "forward";
    if (key === "l" && !mac) return "editPath";
    if (key === "l" && mac) return "makeAlias";
    if (key === "r" && mac) return "showOriginal";
    if (key === "g" && shift && mac) return "editPath";
    if (key === "." && shift) return "toggleHidden";
  }

  return null;
}

/** Human-readable shortcut label for menus and tooltips. */
export function shortcutLabel(action: KeymapAction, preset: KeyboardPreset): string {
  const mac = preset === "macos-style";
  const mod = "Ctrl";
  switch (action) {
    case "commandPalette":
      return "Ctrl+Shift+P";
    case "splitPane":
      return "Ctrl+Shift+D";
    case "toggleSplitOrientation":
      return "—";
    case "toggleLinkedNavigation":
      return "—";
    case "batchRename":
      return "Ctrl+Shift+F2";
    case "powerTools":
      return "Ctrl+Alt+T";
    case "pinTab":
      return "—";
    case "copyToOtherPane":
      return "F5";
    case "moveToOtherPane":
      return "F6";
    case "open":
      return mac ? "Ctrl+Down" : "Enter";
    case "openInNewTab":
      return "Ctrl+Enter";
    case "rename":
      return mac ? "Enter" : "F2";
    case "quickLook":
      return "Space";
    case "back":
      return mac ? "Ctrl+[" : "Alt+Left";
    case "forward":
      return mac ? "Ctrl+]" : "Alt+Right";
    case "up":
      return mac ? "Ctrl+Up" : "Alt+Up";
    case "goHome":
      return "Alt+Home";
    case "goRecents":
      return "Alt+R";
    case "goGallery":
      return "Alt+G";
    case "editPath":
      return mac ? "Ctrl+Shift+G" : "Ctrl+L";
    case "copyPath":
      return "Ctrl+Shift+C";
    case "pasteMove":
      return "Ctrl+Alt+V";
    case "duplicate":
      return "Ctrl+D";
    case "copy":
      return "Ctrl+C";
    case "cut":
      return "Ctrl+X";
    case "paste":
      return "Ctrl+V";
    case "pasteShortcut":
      return "Ctrl+Shift+V";
    case "makeAlias":
      return mac ? "Ctrl+L" : "—";
    case "showOriginal":
      return mac ? "Ctrl+R" : "—";
    case "selectAll":
      return "Ctrl+A";
    case "selectNone":
      return "Ctrl+Shift+A";
    case "invertSelection":
      return "Ctrl+Shift+I";
    case "newFolder":
      return "Ctrl+Shift+N";
    case "newTextDocument":
      return "—";
    case "undo":
      return "Ctrl+Z";
    case "redo":
      return mac ? "Ctrl+Shift+Z" : "Ctrl+Y";
    case "delete":
      return mac ? "Ctrl+Delete" : "Delete";
    case "permanentDelete":
      return mac ? "Ctrl+Alt+Delete" : "Shift+Delete";
    case "properties":
      return mac ? "Ctrl+I" : "Alt+Enter";
    case "toggleHidden":
      return "Ctrl+Shift+.";
    case "sortAscending":
      return "Alt+Shift+Up";
    case "sortDescending":
      return "Alt+Shift+Down";
    case "contextMenu":
      return "Shift+F10";
    case "toggleSidebar":
      return "Ctrl+B";
    case "togglePreviewPane":
      return "Alt+P";
    case "toggleDetailsPane":
      return "Alt+Shift+P";
    case "newTab":
      return "Ctrl+T";
    case "newWindow":
      return "Ctrl+N";
    case "closeTab":
      return "Ctrl+W";
    case "reopenTab":
      return "Ctrl+Shift+T";
    case "openSettings":
      return "Ctrl+,";
    default:
      return mod;
  }
}

/** True when the event originated during IME composition. */
export function isImeComposing(event: {
  nativeEvent?: { isComposing?: boolean };
  key?: string;
  keyCode?: number;
}): boolean {
  return Boolean(
    event.nativeEvent?.isComposing || event.key === "Process" || event.keyCode === 229,
  );
}
