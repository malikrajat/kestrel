// Complete keyboard shortcut reference shown in Help → Keyboard shortcuts.
// Keeps every view/selection/shell shortcut in one inventory so the cheat
// sheet stays in sync with the actual key handling in AppShell and the views.

import type { MessageKey } from "@/i18n";

export interface ShortcutRow {
  actionKey: MessageKey;
  win: string;
  mac: string;
}

export interface ShortcutGroup {
  id: string;
  headingKey: MessageKey;
  rows: ShortcutRow[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: "selection",
    headingKey: "help.shortcuts.selection",
    rows: [
      { actionKey: "help.shortcuts.selectAll", win: "Ctrl+A", mac: "Ctrl+A" },
      {
        actionKey: "help.shortcuts.selectNone",
        win: "Ctrl+Shift+A / Esc",
        mac: "Ctrl+Shift+A / Esc",
      },
      {
        actionKey: "help.shortcuts.invertSelection",
        win: "Ctrl+Shift+I",
        mac: "Ctrl+Shift+I",
      },
      {
        actionKey: "help.shortcuts.toggleSelection",
        win: "Ctrl+Space / Ctrl+Click",
        mac: "Ctrl+Space / Ctrl+Click",
      },
      {
        actionKey: "help.shortcuts.extendSelection",
        win: "Shift+Arrow / Shift+Click",
        mac: "Shift+Arrow / Shift+Click",
      },
      {
        actionKey: "help.shortcuts.focusSelection",
        win: "Ctrl+Arrow",
        mac: "Ctrl+Arrow",
      },
      { actionKey: "help.shortcuts.clearSelection", win: "Esc", mac: "Esc" },
      {
        actionKey: "help.shortcuts.typeAhead",
        win: "Type a name",
        mac: "Type a name",
      },
    ],
  },
  {
    id: "navigation",
    headingKey: "help.shortcuts.navigation",
    rows: [
      { actionKey: "help.shortcuts.open", win: "Enter", mac: "Ctrl+Down / Ctrl+O" },
      {
        actionKey: "help.shortcuts.openInNewTab",
        win: "Ctrl+Enter",
        mac: "Ctrl+Enter",
      },
      { actionKey: "help.shortcuts.rename", win: "F2", mac: "Enter (F2 also)" },
      { actionKey: "help.shortcuts.quickLook", win: "Space", mac: "Space" },
      { actionKey: "help.shortcuts.back", win: "Alt+Left / Backspace", mac: "Ctrl+[" },
      { actionKey: "help.shortcuts.forward", win: "Alt+Right", mac: "Ctrl+]" },
      { actionKey: "help.shortcuts.up", win: "Alt+Up", mac: "Ctrl+Up" },
      { actionKey: "help.shortcuts.goHome", win: "Alt+Home", mac: "Alt+Home" },
      { actionKey: "help.shortcuts.goRecents", win: "Alt+R", mac: "Alt+R" },
      { actionKey: "help.shortcuts.goGallery", win: "Alt+G", mac: "Alt+G" },
      { actionKey: "help.shortcuts.editPath", win: "Ctrl+L / Alt+D", mac: "Ctrl+Shift+G" },
      {
        actionKey: "help.shortcuts.search",
        win: "Ctrl+F / Ctrl+E / F3",
        mac: "Ctrl+F / F3",
      },
      { actionKey: "help.shortcuts.refresh", win: "F5 / Ctrl+R", mac: "F5 / Ctrl+R" },
      { actionKey: "help.shortcuts.focusRegions", win: "F6 / Shift+F6", mac: "F6 / Shift+F6" },
      {
        actionKey: "help.shortcuts.toggleHidden",
        win: "Ctrl+Shift+.",
        mac: "Ctrl+Shift+.",
      },
    ],
  },
  {
    id: "tabs",
    headingKey: "help.shortcuts.tabs",
    rows: [
      { actionKey: "help.shortcuts.newTab", win: "Ctrl+T", mac: "Ctrl+T" },
      { actionKey: "help.shortcuts.newWindow", win: "Ctrl+N", mac: "Ctrl+N" },
      { actionKey: "help.shortcuts.closeTab", win: "Ctrl+W", mac: "Ctrl+W" },
      {
        actionKey: "help.shortcuts.closeWindow",
        win: "Ctrl+Shift+W",
        mac: "Ctrl+Shift+W",
      },
      {
        actionKey: "help.shortcuts.reopenTab",
        win: "Ctrl+Shift+T",
        mac: "Ctrl+Shift+T",
      },
      {
        actionKey: "help.shortcuts.nextTab",
        win: "Ctrl+Tab / Ctrl+PageDown",
        mac: "Ctrl+Tab / Ctrl+PageDown",
      },
      { actionKey: "help.shortcuts.toggleSidebar", win: "Ctrl+B", mac: "Ctrl+B" },
      {
        actionKey: "help.shortcuts.splitPane",
        win: "Ctrl+Shift+D",
        mac: "Ctrl+Shift+D",
      },
      {
        actionKey: "phase14.keybindings.actions.copyToOtherPane",
        win: "F5 (split view)",
        mac: "F5 (split view)",
      },
      {
        actionKey: "phase14.keybindings.actions.moveToOtherPane",
        win: "F6 (split view)",
        mac: "F6 (split view)",
      },
      {
        actionKey: "help.shortcuts.switchPane",
        win: "Ctrl+Shift+Left / Right",
        mac: "Ctrl+Shift+Left / Right",
      },
      {
        actionKey: "help.shortcuts.quickLookFullscreen",
        win: "Alt+Shift+Space",
        mac: "Alt+Shift+Space",
      },
    ],
  },
  {
    id: "files",
    headingKey: "help.shortcuts.files",
    rows: [
      { actionKey: "help.shortcuts.newFolder", win: "Ctrl+Shift+N", mac: "Ctrl+Shift+N" },
      { actionKey: "help.shortcuts.copy", win: "Ctrl+C", mac: "Ctrl+C" },
      { actionKey: "help.shortcuts.cut", win: "Ctrl+X", mac: "Ctrl+X" },
      { actionKey: "help.shortcuts.paste", win: "Ctrl+V", mac: "Ctrl+V" },
      { actionKey: "help.shortcuts.pasteMove", win: "Ctrl+Alt+V", mac: "Ctrl+Alt+V" },
      {
        actionKey: "help.shortcuts.pasteShortcut",
        win: "Ctrl+Shift+V",
        mac: "Ctrl+Shift+V",
      },
      { actionKey: "help.shortcuts.copyPath", win: "Ctrl+Shift+C", mac: "Ctrl+Shift+C" },
      { actionKey: "help.shortcuts.duplicate", win: "Ctrl+D", mac: "Ctrl+D" },
      { actionKey: "help.shortcuts.delete", win: "Delete", mac: "Ctrl+Delete" },
      {
        actionKey: "help.shortcuts.permanentDelete",
        win: "Shift+Delete",
        mac: "Ctrl+Alt+Delete",
      },
      { actionKey: "help.shortcuts.properties", win: "Alt+Enter", mac: "Ctrl+I" },
      { actionKey: "help.shortcuts.undo", win: "Ctrl+Z", mac: "Ctrl+Z" },
      { actionKey: "help.shortcuts.redo", win: "Ctrl+Y", mac: "Ctrl+Shift+Z" },
      {
        actionKey: "phase14.keybindings.actions.batchRename",
        win: "Ctrl+Shift+F2",
        mac: "Ctrl+Shift+F2",
      },
      {
        actionKey: "phase14.keybindings.actions.powerTools",
        win: "Ctrl+Alt+T",
        mac: "Ctrl+Alt+T",
      },
      {
        actionKey: "phase14.keybindings.actions.commandPalette",
        win: "Ctrl+Shift+P / Ctrl+K",
        mac: "Ctrl+Shift+P / Ctrl+K",
      },
      {
        actionKey: "help.shortcuts.makeAlias",
        win: "—",
        mac: "Ctrl+L",
      },
      {
        actionKey: "help.shortcuts.showOriginal",
        win: "—",
        mac: "Ctrl+R",
      },
      {
        actionKey: "help.shortcuts.contextMenu",
        win: "Shift+F10 / Menu key",
        mac: "Shift+F10",
      },
    ],
  },
  {
    id: "views",
    headingKey: "help.shortcuts.views",
    rows: [
      { actionKey: "help.shortcuts.viewIcons", win: "Ctrl+Shift+1…4", mac: "Ctrl+1" },
      { actionKey: "help.shortcuts.viewList", win: "Ctrl+Shift+5", mac: "—" },
      { actionKey: "help.shortcuts.viewDetails", win: "Ctrl+Shift+6", mac: "Ctrl+2" },
      { actionKey: "help.shortcuts.viewTiles", win: "Ctrl+Shift+7", mac: "—" },
      { actionKey: "help.shortcuts.viewContent", win: "Ctrl+Shift+8", mac: "—" },
      { actionKey: "help.shortcuts.viewColumns", win: "Ctrl+Shift+9", mac: "Ctrl+3" },
      {
        actionKey: "help.shortcuts.viewTree",
        win: "View menu",
        mac: "View menu",
      },
      { actionKey: "help.shortcuts.viewGallery", win: "Ctrl+Shift+0", mac: "Ctrl+4" },
      { actionKey: "help.shortcuts.zoom", win: "Ctrl+= / - / 0", mac: "Ctrl+= / - / 0" },
      { actionKey: "help.shortcuts.sortAscending", win: "Alt+Shift+Up", mac: "Alt+Shift+Up" },
      {
        actionKey: "help.shortcuts.sortDescending",
        win: "Alt+Shift+Down",
        mac: "Alt+Shift+Down",
      },
    ],
  },
  {
    id: "interface",
    headingKey: "help.shortcuts.interface",
    rows: [
      { actionKey: "help.shortcuts.thisHelp", win: "F1", mac: "F1" },
      { actionKey: "help.shortcuts.settings", win: "Ctrl+,", mac: "Ctrl+," },
      { actionKey: "help.shortcuts.previewPane", win: "Alt+P", mac: "Alt+P" },
      { actionKey: "help.shortcuts.detailsPane", win: "Alt+Shift+P", mac: "Alt+Shift+P" },
      { actionKey: "help.shortcuts.toggleSidebar", win: "Ctrl+B", mac: "Ctrl+B" },
      { actionKey: "help.shortcuts.fullscreen", win: "F11", mac: "F11" },
      {
        actionKey: "help.shortcuts.globalOpen",
        win: "Win+Shift+E",
        mac: "Win+Shift+E",
      },
    ],
  },
];
