# Native QA automation scripts

These scripts exercise real OS integration on an **interactive Windows 11 desktop session** (not headless CI).
They use UI Automation (`UIAutomationClient`) to find buttons/edits/text in the WebView2 accessibility tree and
`user32` mouse events to perform real drag-and-drop gestures.

Prerequisites:

1. Build the release binary: `pnpm --filter @kestrel/desktop tauri build` (or
   `cargo build --release -p kestrel-desktop --features custom-protocol`).
2. Run from an interactive PowerShell session with English Windows Explorer labels (`Copy`, `Spike tools`, etc.).
3. Close other windows that could overlap the centre of a 1920×1080 screen; the scripts position the app and an
   Explorer window themselves.
4. Run the scripts **sequentially, not in parallel** — each brings windows to the foreground and moves the mouse.

| Script | What it verifies | Expected marker |
|---|---|---|
| `windows_drag_out.ps1` | Opens the app → **Spike tools**, sets a temp file as the drag source, opens Explorer at a temp destination folder, performs a real OLE mouse drag from the **Start OS drag** button onto the Explorer window, and checks the file content arrived. | `DRAG_OUT_EXPLORER_PASS` |
| `windows_drag_in.ps1` | Opens the app → **Spike tools**, opens Explorer at a temp source folder, performs a real drag from the file item onto the app's drop zone, and checks the drop log shows `drop · 1 path(s)`. | `DRAG_IN_EXPLORER_PASS` |

Latest verified run (2026-12-15, Windows 11 Pro build 26300, 1920×1080, release exe):

```text
windows_drag_out.ps1 -> drag: app(1511,774) -> explorer(1780,420)
                        targetContent=kestrel drag-out verification 20261215100955
                        uiText=[Drag finished: copy]
                        DRAG_OUT_EXPLORER_PASS
windows_drag_in.ps1  -> drag: explorer(1627,299) -> app(1166,581)
                        uiText=[drop · 1 path(s)]
                        DRAG_IN_EXPLORER_PASS
```

Linux side: `kestrel-platform-linux` implements native GTK drag-out (`text/uri-list` + GNOME copied-files) and
freedesktop icon extraction, covered by `cargo test -p kestrel-platform-linux` and the Linux release build/bundles.
Automated GUI drag gestures are not available in the WSLg environment; a real desktop drag on GNOME/KDE remains in the
Phase 9/13 manual QA matrix.
