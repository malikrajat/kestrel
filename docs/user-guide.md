# Kestrel — User guide

Kestrel is a keyboard-friendly, lightweight file manager for Windows 11+ and Linux. It blends
Windows File Explorer's file management with Finder-style browsing (Columns view, Quick Look, tags,
Smart Folders, aliases, Stacks) without any Apple frameworks or cloud dependency.

## Getting started

1. Launch Kestrel. On first run, choose your keyboard preset (Windows or macOS-style), theme,
   starting view, and optionally opt in to indexing your Home folder or making this PC discoverable
   for Nearby Transfer. Both privacy-sensitive options are **off by default**.
2. Use the sidebar to jump to Home, Documents, Downloads, drives, network locations and cloud folders.
   Collapse the sidebar with its own collapse button (or the toolbar toggle, View → Show sidebar, or
   Ctrl+B) and expand it again from the slim rail. Right-click any folder/file to pin it to Favorites
   or Quick Access.
3. Open Settings (`Ctrl+,` or the gear button) for all preferences: Appearance, General, Views,
   Sidebar, Tags, Preview, Search, Integrations, Cloud & Network, Actions, Nearby Transfer, Toolbar,
   Advanced and About & Updates. Use **Reset section** or **Reset all** at the bottom, or export/import
   settings JSON in Advanced.
4. **Windows quick launch:** press **Win+Shift+E** to open or focus Kestrel from anywhere (Windows keeps
   Win+E for File Explorer). After the first launch a lightweight background helper keeps the shortcut
   active even after you close the Kestrel window. Sign-in auto-start is opt-in (set
   `KESTREL_ENABLE_HOTKEY_AUTOSTART=1` in the environment before launching Kestrel), so the shortcut can
   also work right after a PC restart without silently writing the Run key. Right-click its taskbar icon for Jump List tasks —
   New Window, New Tab, Open Home/Desktop/Documents/Downloads/Pictures, Settings and recent places.
   The taskbar hover tooltip shows the active tab plus Kestrel (Win+Shift+E), and the shortcut is listed
   in Help (F1), Settings → Integrations and About & Updates.

## Browsing and views

- **Eight views:** switch from the View menu/View switcher or shortcuts: Icons (with size zoom),
  Tiles, Content, List, Details, Columns (Miller columns), Rows and Gallery (large preview + filmstrip).
  Each folder remembers its view, sort, grouping and column widths.
- **Sort, group, stacks:** click column headers to sort; View → Group by, Stacks (Icons/Tiles) and
  View Options (`View → View options`) control per-folder layout; Settings → Views sets global defaults.
- **Path bar & address:** Ctrl+L / Ctrl+Shift+G / Alt+D focuses the editable path; type a path, a
  `~` location, a `file://` URI, a UNC share or an archive path. Breadcrumb segments have sibling
  folder menus; drop files onto a crumb or sidebar folder to move them.
- **Columns view:** Arrow Left/Right drills through nested columns, Back selects the child you came from.
- **Tabs:** Ctrl+T new tab, Ctrl+W close, Ctrl+Shift+T reopen, Ctrl+Tab / Ctrl+PageUp/PageDown switch,
  right-click for duplicate/new tab to right/close others/move to new window. Tear off a tab to open a
  new window or drag tabs between windows.
- **Preview & Details panes:** toggle with Alt+P / Alt+Shift+P or the toolbar buttons. Resize panes by
  dragging the splitter (or keyboard arrows); widths persist. Preview panes never show horizontal or
  vertical scrollbars, and PDF pages fit the preview window by default.

## Selecting, copying and file operations

- **Explorer command bar:** the top bar provides New, Cut, Copy, Paste, Rename and Delete buttons
  with tooltips showing their shortcuts and disabled states that follow the current selection. Existing
  toolbar items (Copy path, views, panes, Quick Look, Settings, etc.) remain available and the whole bar
  can be customized from More actions → Customize Toolbar (or Settings → Toolbar).
- Click, Ctrl+click, Shift+click, Ctrl+Shift+click and drag-marquee select items; Ctrl+A / Ctrl+Shift+I
  invert; Escape or clicking empty background clears. Columns view supports the same modifiers in the
  current column (Ctrl+click toggles folders/files without navigating away).
- Clipboard: Ctrl+C, Ctrl+X, Ctrl+V (copy), Ctrl+Alt+V (move), Ctrl+Shift+V (paste shortcut/alias),
  Ctrl+Shift+C (copy path). Cut items dim until pasted.
- **New folder:** Ctrl+Shift+N creates a folder inline in the current local folder; F3 focuses search.
- **Developer copy options:** right-click any selection → **Copy Path As** for the absolute path, path
  relative to the current folder, quoted path, Unix-style/quoted Unix path, `file://` URL, parent folder
  path, or Markdown link. Right-click a folder (or empty folder background) → **Copy Folder Structure**
  to copy a bounded tree (heavy dependency/VCS folders such as `node_modules`, `target` and `.git` are
  marked skipped). **Open in Terminal** and **Open in Editor / IDE** remain in the same menu.
- **Show more options (classic delta):** Windows right-click menus include **Show more options** for
  classic shell/third-party commands (Print, Edit, Restore previous versions, Pin to Start, 7-Zip,
  Give access to, Scan with Microsoft Defender, etc.). Commands already available in the main Kestrel
  menu (Open, Copy, Share, Properties, Open With, Make Alias, Open in Terminal and Kestrel's Copy Path
  actions) are filtered out, so the submenu only lists the delta — never duplicates.
- **Copy/Move:** jobs run in the background with progress, speed/ETA, pause/resume/cancel and a Job
  Center (More actions → Job Center). Conflicts prompt Replace / Skip / Keep Both / Merge with
  apply-to-all. Failed items can be retried; elevated retry is offered where available.
- **Trash:** Delete moves to Trash/Recycle Bin; restore from the Trash view (Put Back) or Windows
  Recycle Bin; permanent delete asks for confirmation. Optional auto-purge after N days.
- **Undo/redo:** Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z on macOS-style) undoes/redoes file operations, quick
  rotate/quick-action edits and tag changes. A journal helps recover interrupted jobs after a crash.
- **Get Info:** Alt+Enter opens properties: name, tags, comments, metadata, permissions, Open With,
  folder customization and (Windows/Linux) native property/sharing/history tabs where available.

## Creating, renaming, tags and Quick Actions

- **New:** toolbar New menu (or right-click → New) creates folders, text documents, OS templates,
  shortcuts/aliases and "New Folder With Items" (one undoable step).
- **Rename:** F2 or Enter (macOS preset); inline editing selects the base name, Tab moves between name
  and extension, and changing an extension warns before confirming. Validation rejects invalid names.
- **Duplicate:** Ctrl+D (Finder-style numbered names).
- **Tags:** assign colored tags from the sidebar Tags section, context menu or Get Info; filter by tag
  (multiple tags AND), drag items onto sidebar tags, manage tags in Settings → Tags. Tags show a dot
  plus accessible text; colors are never the only indicator.
- **Quick Actions v2:** right-click Quick Actions → **Create PDF from selected images** (Fit/A4/Letter,
  selection/sort order) or **Convert image** (PNG/JPEG/WebP with quality; Save a Copy or Replace with
  undo backup). Rotate and Undo Rotation are available for images.

## Quick Look and previews

- Select items and press Space (or click Quick Look) to open Quick Look. Arrows move through the
  folder/selection, Alt+Shift+Space toggles full-screen, and Esc closes returning focus to the file view.
- Supported previews: images (including SVG/GIF/TIFF/AVIF where available), PDF (local PDF.js),
  text/code, CSV/JSON/XML, Markdown and sanitized HTML, audio/video with codec fallback, Office/ODF
  text, archive contents listing, fonts and metadata cards for folders/shortcuts/unknown files.
- Images can be rotated left/right (overwrite with undo or save a copy). Markdown, HTML and SVG
  previews include a **Preview / Raw** switch so you can read the rendered result or the actual source
  code with line numbers and wrapping. HTML/Markdown previews strip scripts, inline handlers, remote
  images and unsafe links; links open only via allowlisted HTTPS hosts.

## Search, indexing and Smart Folders

- Press Ctrl+F (or Ctrl+E on the Windows preset) to focus search. Choose a scope: This Folder,
  This Folder + Subfolders, Home, All Indexed Locations or a custom folder. Press Enter to run; recent
  searches are available from the clock icon and can be cleared.
- Query tokens: `kind:`, `ext:`/`type:`, `name:`, `tag:`, `size:>10MB` / ranges, `modified:`/`created:`
  presets or dates, `folder:`/`path:`, `content:`, `comment:`, `hidden:`, `system:`, quoted phrases,
  parentheses, `OR`, `-term` and All/Any match mode. The `?` button explains syntax; filters can also be
  added with the Add filter builder.
- **Indexing is opt-in and local.** No folder is indexed until you add one in Settings → Search or tick
  "Index my Home folder" during onboarding. Indexed search uses a local SQLite FTS5 database; other
  folders search live with progress and Cancel. Content search is off by default and, when enabled,
  stores extracted text only in the local index database.
- **Smart Folders:** save any search (or More actions → New Smart Folder) with name, icon/color, criteria,
  scopes, default view/sort/group and pin state. Smart Folders update live as files/index change and
  support edit, duplicate, pin, reorder and export/import.
- **Recents & Gallery:** Home shows Quick Access, Recent items, tags and storage/index summaries.
  Toggle recents tracking and clear recents in Settings → General; clear recent searches in Settings →
  Search. Gallery hub aggregates Pictures and user-added folders into a date-grouped media timeline.

## Archives, shortcuts and aliases

- **Archives:** open ZIP/7z/TAR/TAR.GZ (including encrypted ZIP/7z with password prompt; nested archives)
  directly as folders. Extract All / Here / Selected / to Folder uses conflict handling and guards
  against zip-slip, bombs and escaping symlinks. Compress selection to ZIP/7z/TAR/TAR.GZ (optional
  password/AES-256). RAR read requires an installed 7-Zip; RAR creation is not supported.
- **Aliases/shortcuts:** Make Alias / Make Link creates `.lnk` (Windows), `.desktop` Type=Link or
  symlink (Linux). Paste Shortcut (Ctrl+Shift+V) creates a shortcut/alias to the clipboard paths; right-
  drag offers Create Shortcut Here. Broken links can be repaired (Change Target) or deleted; Show
  Original reveals the target. `.desktop` launchers are parsed safely; `Exec=` is never executed on drop.

## Drives, network and cloud

- **This PC** lists drives with capacity bars, filesystem and drive tools (Format/Check/Optimize/etc.
  delegated to native tools where available; ISO/VHD mount/eject on Windows; GNOME Disks/udisks on
  Linux). Removable/optical drives can be mounted/ejected.
- **Network:** discover/map/disconnect SMB shares (Windows Credential Manager; Linux `gio mount` and
  `/run/user/<uid>/gvfs` paths). Recent servers are stored without credentials.
- **Cloud:** detects installed sync roots (OneDrive, iCloud only when a real sync root exists, Dropbox,
  Google Drive, Nextcloud/ownCloud/custom); shows placeholder/online-only status and provider
  actions/verbs. Kestrel makes no provider API calls and stores no cloud accounts.
- **WSL:** discovered Linux distros appear in the sidebar with terminal/UNC path actions (Windows).
- MTP/portable devices are deferred; "Open in system file manager" fallback is offered.

## Nearby Transfer, Share and Actions

- **Nearby Transfer:** opt in via Settings → Nearby Transfer (or the Nearby panel). Discoverable is
  off by default; sending can still discover other visible devices. Choose devices on the same LAN,
  verify the 6-digit pairing code shown on both devices, and transfer files/folders over encrypted TLS
  (no cloud, no accounts). Receive prompts show sender and item summary with Accept/Decline, destination
  folder (default Downloads) and optional "Always allow this device". Progress/pause/cancel appears in
  Job Center; cancelled/failed transfers clean up `.part` files. Allow UDP 47823 and the transfer port
  through your firewall when prompted.
- **Share menu:** context menu/command bar/Quick Look Share offers Send via Nearby Transfer, system
  Share (where available) and Copy path; cloud provider share/copy-link verbs appear when available.
- **Custom Actions:** define tools in Settings → Actions (name, command, `{path}`/`{paths}`/`{name}`/`{dir}`
  placeholders, working directory, terminal/hidden modes, confirm-before-run, optional shell mode with a
  warning). Actions appear in context/Quick Look/command bar Actions submenus. Paths are passed as
  argument arrays and never shell-interpolated unless you explicitly enable shell mode. Built-ins:
  Open in Terminal, Open in VS Code (when detected), Calculate SHA-256.

## Updates, diagnostics and privacy

- Settings → About & Updates checks the configured GitHub repository (default `malikrajat/kestrel`,
  editable/clearable) at startup unless disabled, supports Stable/Beta channels, and downloads a
  verified installer (size + SHA-256 digest) only after you click **Download update** / **Update now**
  for explicit **Install & restart**. Store installs open the Microsoft Store instead of self-updating.
- **Export diagnostics** (Help/About) creates a local zip with logs, versions and settings (no file
  contents; enable path redaction if desired). UI errors are written locally to `ui-errors.log`. Nothing
  is uploaded automatically and there is no telemetry.
- **Automatic cleanup:** Kestrel runs a lightweight maintenance sweep shortly after launch, every 30
  minutes and on exit. It prunes old rotated logs (14 days, newest 10 kept), diagnostics exports
  (14 days, newest 5), old update downloads/partial files, cache temp files, expired undo backups,
  archive temp files and stale config temp files; enforces the thumbnail/preview cache size limit;
  trims old metadata-cache rows; truncates SQLite WAL files; and releases idle in-memory caches. Only
  Kestrel's own app-data folders are touched — your files and Trash are untouched (Trash auto-purge is
  a separate setting). You can still clear preview/thumbnail caches manually in Settings → Preview.
  Set `KESTREL_DISABLE_AUTO_MAINTENANCE=1` only for troubleshooting.
- Press **F1** for the shortcut cheat sheet, quick guide, known limitations/parity notes, licenses and
  diagnostics actions.
