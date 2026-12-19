# Low-fidelity wireframes (0.08)

All wireframes are behaviour-first sketches; visual styling is handled by the design tokens in `apps/desktop/src/styles/tokens.css`. Layout is identical on Windows and Linux; density and chrome adapt per D-04.

## 1. Main window — wide (≥ 1280 px)

```text
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ [▣] [● Documents  ×] [ Tab 2  ×] [+]                                 _  □  ×         │ title/tab strip (drag region)
├──────────────────────────────────────────────────────────────────────────────────────┤
│ ← → ↑   [ 🖥 › Users › Rajat › Documents ▾ ]   ⟳      [＋ New] [✂] [⧉] [📋] [⋯]      │ command bar
│                                                       [View ▾] [Sort ▾] [🔍 Search]  │
├──────────────┬───────────────────────────────────────────────────────┬───────────────┤
│ ▾ Favorites  │  Name              Modified        Kind       Size     │ Preview pane  │
│   ★ Desktop  │  ───────────────────────────────────────────────────  │ ┌───────────┐ │
│   ★ Documents│  📁 Projects       Today 10:12     Folder     —        │ │ thumbnail │ │
│   ★ Pictures │  📄 notes.txt      Yesterday 18:02  Text       2 KB     │ └───────────┘ │
│ ▸ Locations  │  📄 report.pdf     Dec 10          PDF        1.2 MB   │ notes.txt     │
│ ▸ Tags       │  📄 file10.txt     Dec 9           Text       4 KB     │ ───────────── │
│ ▸ Smart Fol. │  …                                                   │ Kind: Text    │
│ ▸ Trash      │                                                       │ Size: 2 KB    │
│              │                                                       │ [Open] [Tags] │
├──────────────┴───────────────────────────────────────────────────────┴───────────────┤
│ 128 items · 3 selected (2.4 MB) · view: Details · sort: Name ↑ · sync idle           │ status bar
└──────────────────────────────────────────────────────────────────────────────────────┘
```

- Sidebar and right panes are resizable splitters; widths persisted (`settings.shell.*`).
- Command bar is responsive: labels collapse into icon-only and overflow `⋯` below ~960 px.
- Bottom Finder-style path bar (toggleable) renders between content and status bar when enabled.

## 2. Main window — narrow (minimum 720 × 520)

```text
┌────────────────────────────────────────────────────────────┐
│ [▣] [Documents ×] [+]                       _  □  ×        │
├────────────────────────────────────────────────────────────┤
│ ← → ↑  [▣ › … › Documents ▾]  ⟳        [＋] [⋯] [🔍]       │
├────────────────────────────────────────────────────────────┤
│ Name                 Modified        Kind        Size       │
│ 📁 Projects          Today 10:12     Folder      —          │
│ 📄 notes.txt         Yesterday       Text        2 KB       │
│ 📄 report.pdf        Dec 10          PDF         1.2 MB     │
│                                                            │
│ (Preview/Details panes auto-collapse to overlay drawers;   │
│  state is never lost, reopening restores the saved width)  │
├────────────────────────────────────────────────────────────┤
│ 128 items · 3 selected            view  sort  sync         │
└────────────────────────────────────────────────────────────┘
```

## 3. Command bar overflow

```text
Wide:   [←][→][↑] [breadcrumbs ▾] [⟳] [＋ New ▾][Cut][Copy][Paste][Copy path] [View ▾][Sort ▾][⋮]
Medium: [←][→][↑] [breadcrumbs ▾] [⟳] [＋][✂][⧉][📋] [View ▾][⋮]
Narrow: [←][→][↑] [breadcrumbs ▾] [⟳] [＋][⋮]        ← ⋮ menu: Cut/Copy/Paste/View/Sort/Panes
```

Overflow menu always contains every hidden action; shortcuts are shown for the active keymap preset. The overflow trigger is a `Menu` button (not a hover menu) and is keyboard reachable.

## 4. Sidebar states

```text
Expanded + pinning             Collapsed (rail)        Hidden
┌──────────────┐               ┌────┐                  ┌──────────────────────────────
│ ▾ Favorites  │               │ ★  │                  │ content uses full width; toggle
│   ★ Desktop  │               │ 🕘 │                  │ via Ctrl+B / View menu; state
│   ★ Documents│               │ 🏠 │                  │ persisted.
│ ▸ Locations  │               │ 💾 │
│ ▸ Tags       │               │ 🏷 │                  Drag folder onto Favorites to pin;
│ ▸ Smart Fol. │               │ 🔎 │                  drag out/context "Unpin" removes.
│ ▸ Trash      │               │ 🗑 │
└──────────────┘               └────┘
```

- Hover row reveals pin/unpin + overflow; selected row has accent tint + left indicator.
- Context menu: Open, Open in New Tab, Open in New Window, Pin/Unpin, Reveal, Remove from Sidebar (non-system), Properties.
- Keyboard: Up/Down moves, Right expands, Left collapses, Enter activates, F6 focuses sidebar region.

## 5. Columns view (Miller columns)

```text
┌────────────────────────────────────────────────────────────────────────────────────┐
│ ← → ↑  [ 🖥 › Users › Rajat › Documents ▾ ]   ⟳              [View: Columns ▾]     │
├──────────────┬──────────────────┬──────────────────┬──────────────────┬────────────┤
│ Users        │ Rajat            │ Documents        │ Projects         │ Preview    │
│ ▸ Public     │ ▸ Desktop        │ ▸ Projects   ◀── │ 📁 2026-Q4       │ ┌────────┐ │
│ ▸ Rajat    ▶ │ ▸ Documents    ▶ │   notes.txt      │ 📄 plan.md       │ │ folder │ │
│              │ ▸ Downloads      │   report.pdf     │ 📄 budget.xlsx   │ └────────┘ │
│              │                  │   file10.txt     │                  │ Projects   │
│              │                  │                  │                  │ 12 items   │
│              │                  │                  │                  │ Modified…  │
└──────────────┴──────────────────┴──────────────────┴──────────────────┴────────────┘
```

- Clicking a folder opens the next column and scrolls it into view; selecting a file populates the rightmost preview column.
- Each column is independently resizable; selected column is scrolled into view on Back/Forward.
- Keyboard: Left/Right moves between columns/focus; Up/Down moves rows; type-ahead selects in the active column.

## 6. Gallery view

```text
┌────────────────────────────────────────────────────────────────────────────────────┐
│ ← → ↑  [ Pictures › Trip ▾ ]   ⟳            [View: Gallery ▾] [🔍]                │
├────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                    │
│                        ┌──────────────────────────────────┐                        │
│                        │                                  │                        │
│                        │        Large preview area        │                        │
│                        │        (image / first frame)     │                        │
│                        │                                  │                        │
│                        └──────────────────────────────────┘                        │
│                  IMG_2041.jpg · JPEG · 4032×3024 · 3.2 MB · Today 10:12            │
│                  [Open] [Quick Look] [Rotate ⟲] [Rotate ⟳] [Tags] [Share]         │
│  ┌────┐ ┌────┐ ┌────┐ ┌────┐ ┌────┐ ┌────┐ ┌────┐ ┌────┐ ┌────┐ ┌────┐             │
│  │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │ │ ▣  │  filmstrip  │
│  └────┘ └────┘ └────┘ └────┘ └────┘ └────┘ └────┘ └────┘ └────┘ └────┘             │
├────────────────────────────────────────────────────────────────────────────────────┤
│ 342 items · 1 selected · view: Gallery                                               │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- Arrows move selection and update the preview without changing folder. Filmstrip is virtualized for multi-thousand-item folders.

## 7. Quick Look overlay

```text
┌────────────────────────────────────────────────────────────────────────────────────┐
│ (dimmed backdrop — click closes; underlying folder stays mounted & visible)        │
│   ┌──────────────────────────────────────────────────────┐  ┌───────────────────┐  │
│   │                                                      │  │ notes.txt         │  │
│   │                 Preview canvas                       │  │ Kind: Text        │  │
│   │          (image/PDF/text/video/archive)              │  │ Size: 2 KB        │  │
│   │                                                      │  │ Modified: Today   │  │
│   │                                                      │  │ Tags: [Work]      │  │
│   └──────────────────────────────────────────────────────┘  │ [Open] [Share]    │  │
│              ‹  3 of 12  ›        [⤢ Full screen]  [✕]      └───────────────────┘  │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- `Space` toggles, `Esc` closes and restores focus/selection exactly, Left/Right navigate the underlying folder, `Alt+Shift+Space` full screen, backdrop click closes.
- Focus is trapped inside the overlay while open; screen reader announces title, position and page/slide changes.

## 8. Preview and Details panes

```text
┌───────────────────────────────┬──────────────────────┬──────────────────────────────┐
│ content                       │ Preview pane         │ Details pane                 │
│                               │ (rich handler,       │ [thumb]  report.pdf         │
│                               │  debounced, cancel)  │ Kind: PDF · 12 pages         │
│                               │                      │ Size: 1.2 MB                 │
│                               │                      │ Path: …/Documents/report.pdf │
│                               │                      │ Tags: [Work] [Tax] +         │
│                               │                      │ [Open] [Show in Folder]      │
└───────────────────────────────┴──────────────────────┴──────────────────────────────┘
```

- Both panes toggle independently (`Alt+P`, `Alt+Shift+P`), remember widths, and collapse visually (overlay) on narrow windows without losing state.
- Multi-selection: preview shows a summary/collage, details shows count, total size and kinds.

## 9. Get Info / Properties

```text
┌──────────────────────────────────────────────────────────────────────┐
│  notes.txt — Get Info                                          [×]  │
├────────────────┬─────────────────────────────────────────────────────┤
│ ● General      │  [icon]  notes.txt                                  │
│   Name & Ext.  │  Kind: Plain Text Document        Size: 2 KB        │
│   Tags         │  Created: Today 09:14             Modified: Today…  │
│   Comments     │  Location: C:\Users\Rajat\Documents\notes.txt       │
│   Metadata     │  [x] Locked (read-only)                             │
│   Permissions  │                                                     │
│   Sharing      │                                                     │
│   Previous Ver.│                                                     │
│   Open With    │                                                     │
│   Customize    │                                                     │
├────────────────┴─────────────────────────────────────────────────────┤
│  [Copy details]                                    [Cancel] [Save]   │
└──────────────────────────────────────────────────────────────────────┘
```

- Tabs become sections on narrow widths; mixed multi-select values show "Multiple values"; unavailable platform tabs explain why instead of faking data.

## 10. Conflict dialog

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  File conflict: report.pdf already exists in Documents                     │
├────────────────────────────────────────────────────────────────────────────┤
│  ┌───────────────┐        ┌───────────────┐                                │
│  │  Existing     │   vs   │  Incoming     │                                │
│  │  report.pdf   │        │  report.pdf   │                                │
│  │  1.2 MB       │        │  1.4 MB       │                                │
│  │  Dec 10 14:02 │        │  Dec 15 09:31 │                                │
│  └───────────────┘        └───────────────┘                                │
│  Replace  ·  Skip  ·  Keep Both (report (1).pdf)  ·  Merge Folders (dirs)  │
│  ▸ Compare info                                                            │
│  [ ] Apply to all remaining conflicts                                      │
│                                                  [Cancel] [Continue ▸]     │
└────────────────────────────────────────────────────────────────────────────┘
```

- Decision buttons are radio-style choices with one primary Continue action; Cancel yields an exact partial-state summary. Keyboard focus starts on the safe default (Keep Both / Skip per policy).

## 11. Operation center (Job Center)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  Activity                                                               [×]  │
├──────────────────────────────────────────────────────────────────────────────┤
│  Copying 3 items to USB Drive (E:)                          [Pause] [Cancel] │
│  ████████████████████████░░░░░░░░░░░░  62%   48.2 MB/s · 1.4 GB / 2.2 GB    │
│  Current: movie.mp4 · 12 s remaining                                        │
│  ▾ 3 items   ✓ 2 done   ⚠ 0 warnings   ✕ 0 failed                            │
├──────────────────────────────────────────────────────────────────────────────┤
│  Queued: Move 12 items to Archive (waiting)                                  │
├──────────────────────────────────────────────────────────────────────────────┤
│  Completed today: 5 jobs   [View errors] [Open destination] [Clear finished] │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Compact popover from the status bar shows current job; expanded Job Center shows queue and per-item details. Updates throttled to 10–20 Hz.

## 12. Settings

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  Settings                                                            [×]     │
├────────────────────────┬─────────────────────────────────────────────────────┤
│  General               │  General                                            │
│  Appearance            │  Default location for new tabs    [Home        ▾]  │
│  Sidebar               │  Restore previous session         [● on]            │
│  Views                 │  Keyboard preset                  (●) Windows (PC)  │
│  Thumbnails            │                                   ( ) macOS-style   │
│  Preview               │  Spring-loaded folders            [● on]  0.6 s     │
│  Tags                  │  Confirm before moving to Trash   [● on]            │
│  Search                │                                                     │
│  Recents               │  Appearance                                         │
│  Operations            │  Theme  ( ) Light  (●) Dark  ( ) System            │
│  Integrations          │  Density (●) Comfortable  ( ) Compact               │
│  Nearby Transfer       │  Reduced motion  (●) Follow system                  │
│  Actions               │                                                     │
│  Advanced              │  [Reset section]   [Reset all]   [Export] [Import]  │
│  About & Updates       │                                                     │
└────────────────────────┴─────────────────────────────────────────────────────┘
```

- Left nav is keyboard navigable (Up/Down/Enter); each page has a heading and section anchors. Reset actions confirm.

## 13. First-run onboarding

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  Welcome to Kestrel                                                       │
│  ──────────────────────────────────────────────────────────────────────────  │
│  Step 1 of 4   Choose how you work                                           │
│                                                                              │
│   Keyboard       (●) Windows / PC preset      ( ) macOS-style preset          │
│   Starting view  (●) Details (Windows-like)   ( ) Icons   ( ) Columns        │
│   Appearance     (●) System  ( ) Light  ( ) Dark     Density: Comfortable    │
│                                                                              │
│   [ ] Index my user folders for fast search (names/metadata only; content   │
│       indexing stays off until you enable it)                                │
│   [ ] Let nearby devices discover this PC for transfers (off by default)     │
│                                                                              │
│                                            [Skip]   [Continue →]              │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Four short steps: Welcome → keymap/view/theme → search indexing choice (privacy copy, content off) → Nearby Transfer discoverability (off) and done. Every choice can be changed later in Settings.
