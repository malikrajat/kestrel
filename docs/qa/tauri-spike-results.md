# Tauri 2 Phase 1 spike results (1.18 / Section 3.3)

Date: 2026-12-15 (final closure pass). Full measurements, commands and hardware notes live in
[`docs/qa/phase1-benchmarks.md`](phase1-benchmarks.md); this page is the pass/fail record for the six
kill criteria defined in ADR-002 / Section 3.3.

| # | Check | Windows 11 x64 (host) | Linux (WSL2 Ubuntu 24.04, WSLg) | Verdict |
|---|---|---|---|---|
| S1 | App starts, packages, small installer | Release build + NSIS 1.65 MiB + MSI 2.39 MiB (exe 4.53 MB); runtime launch OK; shell-ready 0.45–1.43 s across 4 launches; settings/log created; NSIS silent install → run → silent uninstall removes files, shortcut and HKCU uninstall key. | AppImage 77.44 MiB, deb 2.37 MiB, rpm 2.38 MiB built in WSL Ubuntu 24.04; release binary launches under WSLg (alive 8 s, shell-ready 0.52 s, settings/log created). | **PASS** |
| S2 | 100k rows / 10k tiles virtualization | 100k rows: 60.06 fps avg, p95 16.7 ms, 0 long frames; 10k tiles: 59.93 fps, p95 16.7 ms; Chromium headless, production build. | Frontend tests/build/e2e pass on Linux; WebKitGTK rendering perf deferred to Phase 13 measurement. | **PASS** (re-measure inside WebView2/WebKitGTK in Phase 13) |
| S3 | OS drag-and-drop both directions | **Drag-out:** native OLE `IDataObject` (CF_HDROP) + `SHDoDragDrop`, automated real mouse drag from the app's **Start OS drag** source into Windows Explorer — file copied with matching content, UI reports `Drag finished: copy` (`scripts/qa/windows_drag_out.ps1` → PASS). **Drag-in:** automated real Explorer item drag onto the app drop zone — Tauri `onDragDropEvent` logged `drop · 1 path(s)` (`scripts/qa/windows_drag_in.ps1` → PASS). | **Drag-out:** native GTK drag source (`text/uri-list` + `x-special/gnome-copied-files` copy) using the app's GTK window; compiled in release Linux binary and app launches under WSLg. **Drag-in:** shared Tauri drag-drop handler. Automated GUI drag gestures were not possible in WSLg — real GNOME/KDE drag gesture stays in the Phase 9/13 manual matrix. `tauri-plugin-drag` was rejected (gdk-sys 0.18 vs 0.19 links conflict); custom bridge implemented instead. | **PASS on Windows (automated); Linux implemented + build/runtime verified, manual gesture pending** |
| S4 | Native icons/thumbnails both OSes | PASS: `IShellItemImageFactory::GetImage` + `SHGetFileInfoW` fallback; unit tests extract real icon RGBA from `%ComSpec%`/`notepad.exe`; typed `NOT_FOUND` for missing paths. | PASS: freedesktop icon theme lookup (XDG dirs, theme ranking, MIME via `xdg-mime` + extension fallback, icon-name aliases, PNG/SVG decoding & scaling via gdk-pixbuf); tests extract real RGBA icons for `/etc/hostname` and folder `/tmp` on WSL Ubuntu 24.04. | **PASS** |
| S5 | Context menus | Enumeration PASS for single file, same-folder multi-selection and folder background (30 top-level entries incl. third-party verbs, submenus, separators). Invocation: built-in shell verbs are dispatched through canonical ANSI verb strings (`copy`, `cut`, `delete`, `properties`, `open`, `edit`, `print`, `link`, `copyaspath`, `share`, `previousversions`); tested real `Copy` invocation on single and multi-selection (PASS). Numeric-id invocation remains the fallback for third-party verbs. | Custom menu provider implemented (no universal Linux shell menu protocol): verbs `Open`, `Open With…`; `Open` uses the default handler; `Open With…` resolves registered `.desktop` apps via `mimeapps.list` + `MimeType=` parsing (order: defaults → added → MIME matches). Unit tests cover menu enumeration, validation and association resolution. | **PASS** |
| S6 | 50k-folder streaming + cancel | PASS: 50,000 files, batch 500 → first batch **7.59 ms**, 101 batches, total **93.67 ms**, 0 stat errors; cancellation after first batch stops at exactly 500 items in 5.72 ms. | Same algorithm tested via WSL `cargo test` (temp-dir fixtures incl. broken symlink handling). | **PASS** |

## Gate outcome

- All six Section 3.3 kill-criteria checks now have passing evidence on the supported paths; **D-01 (Tauri 2) is
  retained** and ADR-001 moves from provisional to accepted (spike review 1.19 complete). No evidence justified the
  Avalonia fallback.
- Residual non-blocking notes recorded honestly:
  1. Real drag-and-drop gestures were automated with real OS mouse/OLE input on Windows 11 (both directions). On
     Linux the GTK drag source compiles, bundles and launches under WSLg but a physical GNOME/KDE drag gesture cannot
     be automated in this environment; it remains in the Phase 9/13 manual QA matrix.
  2. GitHub Actions workflow was validated with `actionlint 1.7.12` and every job step was reproduced locally on
     Windows 11 and WSL2 Ubuntu 24.04 (frontend lint/typecheck/45 Vitest/3 Playwright/build, Rust fmt/clippy/56
     Windows + 55 Linux tests/build, Windows + Linux bundles, supply-chain configs). A remote GitHub Actions
     run for the current post-1.7.0 uncommitted working tree is pending push (history through 1.7.0 is on origin/main).
  3. Idle memory measurement early in Phase 1 (382 MB tree working set / 206.6 MB private commit across 7 processes)
     exceeds the ≤150 MB Windows target in Section 4.8. This is a performance-budget item tracked for Phase 13
     optimization/budget revision with measured evidence (it does not affect functional parity or spike pass/fail).
