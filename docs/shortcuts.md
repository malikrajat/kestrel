# Kestrel — Keyboard shortcut cheat sheet

Switch presets in Settings → General → Keyboard preset (or during onboarding). Both presets are
re-bindable at the keymap level and are shown in-app via **F1 → Shortcuts**.

## Navigation & focus

| Action | Windows / PC preset | macOS-style preset |
|---|---|---|
| Open selected item | Enter | Ctrl+Down / Ctrl+O (Enter also works in F2 contexts) |
| Back | Alt+Left / Backspace | Ctrl+[ |
| Forward | Alt+Right | Ctrl+] |
| Up one folder | Alt+Up | Ctrl+Up |
| Edit path / Go to Folder | Ctrl+L / Alt+D | Ctrl+Shift+G |
| Focus Search | Ctrl+F / Ctrl+E / F3 | Ctrl+F / F3 |
| Cycle focus regions | F6 / Shift+F6 | F6 / Shift+F6 |
| Toggle sidebar | Ctrl+B | Ctrl+B |
| Toggle Preview pane | Alt+P | Alt+P |
| Toggle Details pane | Alt+Shift+P | Alt+Shift+P |
| Shortcut cheat sheet / Help | F1 | F1 |
| Fullscreen | F11 | F11 |
| Open or focus Kestrel from anywhere (global, Windows) | Win+Shift+E | Win+Shift+E |

> **Windows taskbar:** Kestrel registers **Win+Shift+E** globally (Windows reserves Win+E for File Explorer).
> After the first launch, a lightweight background helper keeps the shortcut active even after you close the
> Kestrel window, and it is registered to start automatically when you sign in to Windows so pressing
> **Win+Shift+E** also opens Kestrel right after a PC restart. It ends at sign-out or if
> `kestrel.exe --hotkey-daemon` is ended in Task Manager; opening Kestrel again restarts it. Right-click the taskbar icon for Jump List tasks — **New Window**, **New Tab**, **Open Home**,
> **Open Desktop**, **Open Documents**, **Open Downloads**, **Open Pictures**, **Settings** and recent places.
> Hovering the taskbar icon shows the active tab, Kestrel and the shortcut; the title-bar logo tooltip lists it too.

## Tabs & windows

| Action | Shortcut |
|---|---|
| New tab | Ctrl+T |
| Close tab | Ctrl+W (also middle-click a tab) |
| Reopen closed tab | Ctrl+Shift+T |
| New window | Ctrl+N |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageDown / Ctrl+PageUp |
| Select tab 1–9 | Ctrl+1…9 (Windows preset) |
| Move tab to new window | Right-click tab → Move to New Window / drag out |

## Selection & clipboard

| Action | Shortcut |
|---|---|
| Select all / invert | Ctrl+A / Ctrl+Shift+I |
| Range select | Shift+Arrow / Shift+Click |
| Add range to selection | Ctrl+Shift+Click |
| Toggle focused item | Ctrl+Click / Ctrl+Space |
| Clear selection | Escape / click empty background |
| Copy / Cut / Paste | Ctrl+C / Ctrl+X / Ctrl+V |
| Paste as move | Ctrl+Alt+V |
| Paste shortcut/alias | Ctrl+Shift+V |
| Copy path(s) | Ctrl+Shift+C |
| Duplicate | Ctrl+D |

## Files & editing

| Action | Windows / PC preset | macOS-style preset |
|---|---|---|
| New folder | Ctrl+Shift+N | Ctrl+Shift+N |
| New text document / New menu | New toolbar menu | New toolbar menu |
| Rename | F2 | Enter (F2 also) |
| Move to Trash | Delete | Ctrl+Delete |
| Permanent delete | Shift+Delete | Ctrl+Alt+Delete |
| Get Info / Properties | Alt+Enter | Ctrl+I |
| Undo / Redo | Ctrl+Z / Ctrl+Y | Ctrl+Z / Ctrl+Shift+Z |
| Context menu (keyboard) | Shift+F10 or Menu key | Shift+F10 |
| Quick Look | Space | Space |
| Quick Look full-screen | Alt+Shift+Space | Alt+Shift+Space |
| Show Original (alias) | Ctrl+Shift+O | Ctrl+Shift+O |

## Views & zoom

| Action | Windows / PC preset | macOS-style preset |
|---|---|---|
| Icons — extra large / large / medium / small | Ctrl+Shift+1 / 2 / 3 / 4 | Ctrl+1 |
| Details | Ctrl+Shift+6 | Ctrl+2 |
| Columns | Ctrl+Shift+9 | Ctrl+3 |
| Gallery | Ctrl+Shift+0 | Ctrl+4 |
| List / Tiles / Content | Ctrl+Shift+5 / 7 / 8 | Ctrl+1…4 cycle |
| Zoom in / out / reset | Ctrl+= / Ctrl+- / Ctrl+0 | Ctrl+= / Ctrl+- / Ctrl+0 |
| Toggle hidden items | Ctrl+Shift+. | Ctrl+Shift+. |

## Search & navigation extras

| Action | Shortcut |
|---|---|
| History menu | Alt+Down (or command bar History button) |
| Refresh | F5 |
| Context menu | Shift+F10 / Menu key |
| Quick Look next / previous | Arrow Right / Left while Quick Look is open |
| Close dialog / cancel | Escape |

> Notes: `Space` on a selected item opens Quick Look (except inside text inputs/buttons); `Escape`
> exits address editing, closes menus/dialogs or clears selection. While IME composition is active,
> type-ahead and rename shortcuts are ignored so CJK input is not interrupted.
