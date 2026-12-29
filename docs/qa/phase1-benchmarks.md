# Phase 1 measured baseline and verification evidence (1.13, 1.18, 1.19)

Machine: Windows 11 Pro build 26300 (x64) host `DESKTOP-9UA46NB`, 1920×1080 display, SSD, power connected, 100% scaling.
Linux checks ran in WSL2 Ubuntu 24.04 LTS (Node 24.24 + pnpm 11.5.1, rustc/cargo 1.100, webkit2gtk-4.1 2.52.6,
WSLg display) on the same host. All numbers below are real measurements from 2026-12-15, not estimates.

## 1. Virtualization harness (Section 3.3 check 2)

Command: `pnpm --filter @kestrel/desktop bench:ui` (production build, Playwright Chromium Headless Shell 160,
viewport 1280×800, 4-second auto-scroll per mode). Raw artifact: [`docs/qa/harness-2026-12-15.json`](harness-2026-12-15.json).

| Mode | Items | Duration | Frames | Avg FPS | Frame p95 | Frames > 50 ms | JS heap used (before → after) |
|---|---:|---:|---:|---:|---:|---:|---|
| Rows (Details-style table) | 100,000 | 4,013 ms | 241 | **60.06** | 16.7 ms | 0 | 19.55 MB → 19.55 MB |
| Tiles (icon grid) | 10,000 | 4,021 ms | 241 | **59.93** | 16.7 ms | 0 | (same page session) |

- Before memoizing the virtual row/tile components the same benchmark measured 36.3 fps (p95 50 ms, 4 long
  frames) for rows; extracting `SyntheticRow`/`SyntheticTileRow` with stable transforms + CSS containment removed
  the per-frame row re-renders and restored 60 fps. This optimization is noted for Phase 3 views.
- Limitation: measured in bundled Chromium headless (software compositing), not yet inside WebView2/WebKitGTK;
  re-measure in `docs/qa/performance.md` in Phase 13.

## 2. 50k-folder streaming (Section 3.3 check 6)

Command: `cargo run --release -p kestrel-fs-local --example bench_stream -- 50000` (Windows 11, NTFS temp dir).

```text
fixture: 50000 empty files created in 36777 ms
full stream: items=50000 batches=101 (callbacks=101) first_batch_ms=7.59 elapsed_ms=93.67 skipped_errors=0
cancelled stream: cancelled=true items=500 batches=1 (callbacks=1) elapsed_ms=5.72
S6 PASS
```

- Batch size 500. First batch available in **7.59 ms**, full 50k scan in **93.67 ms**, zero stat errors.
- Cooperative cancellation after the first batch stops at exactly 500 items (5.72 ms).
- The Tauri command `spike_stream_directory` wraps the same lister in `spawn_blocking`, streams batches over a
  Tauri `Channel`, and exposes `spike_cancel_stream(request_id)`.

## 3. Packaging and startup (Section 3.3 check 1)

### Windows x64 (release profile: LTO, opt-level "s", strip, panic abort)

Command: `pnpm --filter @kestrel/desktop tauri build` (enables the `custom-protocol` feature so the built frontend
is embedded). Direct `cargo build --release -p kestrel-desktop --features custom-protocol` produces the same exe.

| Artifact | Size | Budget (Section 4.8) | Status |
|---|---:|---:|---|
| NSIS installer `target/release/bundle/nsis/Kestrel_0.1.0_x64-setup.exe` | **1.65 MiB** | ≤ 15 MB download | Met (no offline WebView2 bundle; downloadBootstrapper) |
| MSI installer `target/release/bundle/msi/Kestrel_0.1.0_x64_en-US.msi` | **2.39 MiB** | ≤ 15 MB download | Met |
| Release executable `target/release/kestrel.exe` | **4.53 MB** | installed payload ≤ 45 MB | Well below budget |

Runtime smoke (release exe, isolated `KESTREL_HOME` temp dir, visible WebView2 window, 6–8 s after launch):

- Process stayed alive across four launches; WebView2 child process tree started (`kestrel.exe` root + 6
  `msedgewebview2.exe` children including renderer/GPU/utility).
- Log timestamps (`Kestrel starting` → `Kestrel shell ready`): **625 ms**, **630 ms**, **1,432 ms**, **449 ms**
  (latest final build). Budget: cold start to interactive p50 ≤ 1.0 s, p95 ≤ 1.5 s; these are shell-ready callbacks,
  not yet first contentful paint inside WebView2; Phase 13 measures real interactive start properly.
- `config/settings.json` (2,793 bytes, schema v1) and `logs/kestrel.log.2026-12-15` were created automatically.
- Idle memory 8 s after launch (sum of the app process tree): main `kestrel.exe` WS 28.4 MB / private commit 9.2 MB;
  6 `msedgewebview2.exe` children WS 353.6 MB / private commit 197.4 MB → **tree total 382 MB working set, 206.6 MB
  private commit** across 7 processes. This exceeds the ≤150 MB Windows idle target in Section 4.8; it is flagged for
  Phase 13 optimization/budget review with measured evidence (not silently ignored).
- **NSIS install/uninstall smoke (2026-12-15):** `Kestrel_0.1.0_x64-setup.exe /S` exit 0 → installed
  `%LOCALAPPDATA%\Kestrel\{kestrel.exe, uninstall.exe}`, Start Menu shortcut `Kestrel.lnk`, HKCU uninstall key
  `Kestrel` → `uninstall.exe /S` exit 0 → installed directory, shortcut and uninstall registry key all removed.

### Linux x64 (WSL2 Ubuntu 24.04, release profile)

Command: `pnpm --filter @kestrel/desktop tauri build --bundles appimage,deb,rpm` (same system libs as CI package
job; `NO_STRIP=true`).

| Artifact | Size (bytes) | SHA-256 |
|---|---:|---|
| `Kestrel_0.1.0_amd64.AppImage` (copied to `artifacts/linux/`) | 81,205,752 (77.44 MiB) | `701af0f537daa7f6e035fe4c6de81e7672cdb403a1c74263ecabd19e8085b105` |
| `Kestrel_0.1.0_amd64.deb` | 2,488,990 (2.37 MiB) | `e1f78733322f42b648533bc4f9a47edf70a67e5a0e3b49c8377c7d665d07a260` |
| `Kestrel-0.1.0-1.x86_64.rpm` | 2,496,654 (2.38 MiB) | `572387b96d9c5042acc9898df15aabecd960d4893ae38aac94b366be8972d7ba` |

- AppImage bundles WebKitGTK/GTK libraries (hence ~77 MiB); deb/rpm depend on system WebKitGTK 4.1 and are ~2.4 MiB.
- Runtime smoke under WSLg (`DISPLAY=:0`, isolated `KESTREL_HOME`, software EGL warnings): process alive after 8 s,
  shell-ready in **522 ms**, `config/settings.json` (2,794 bytes) and `logs/kestrel.log.2026-12-15` created, OS
  reported `linux`/`x86_64`. Not a substitute for Phase 13 bare-metal Fedora/GNOME/KDE QA.

## 4. Windows shell spikes (Section 3.3 checks 4 and 5)

`cargo test -p kestrel-platform-win` on Windows 11 build 26300 — **8/8 tests pass**:

- **Icon/thumbnail extraction (check 4):** `extract_shell_image` uses `IShellItemImageFactory::GetImage`
  (icon-only, bigger-size-ok) and falls back to `SHGetFileInfoW`. Verified on `%ComSpec%`/`notepad.exe` (48 px:
  non-empty RGBA, alpha present) and returns typed `NOT_FOUND` for missing paths.
- **Context menu enumeration (check 5):** works for single file, same-folder multi-selection, and folder background.
  Real output on a `.txt` file: 30 top-level entries including Open, Edit, Print, Edit with Notepad++, Edit in Notepad,
  Open with Code/Zed/Kiro/…, Compare using MobaDiff, Add to Favorites, submenus (Open with, Give access to, Send to),
  Copy as path, Share, Restore previous versions, Cut, Copy, Create shortcut, Delete, Properties.
- **Context menu invocation (check 5):** built-in shell-view commands (Copy, Cut, Delete, Properties, Open, …) are
  dispatched by **canonical ANSI verb strings** (`copy`, `cut`, …) resolved from the menu label. The test
  `invokes_real_copy_verb_single_and_multi_selection` invokes real `Copy` on a single file and on a two-file
  selection — both succeed. Unknown ids still return a structured error envelope; unmapped third-party verbs use
  numeric `MAKEINTRESOURCEA(id)` as fallback. (Spike finding: raw numeric id invocation of built-in verbs returned
  `E_NOTIMPL`/mis-dispatch on this Windows build, so canonical verbs are the production path.)
- **Drag-out bridge preparation:** shell `IDataObject` (CF_HDROP + Preferred DropEffect) construction is unit-tested
  for single and multi-selection (`builds_shell_drag_data_object_for_single_and_multi_selection`, 8 tests total).

## 5. Linux integration evidence (checks 3–5)

`cargo test -p kestrel-platform-linux` in WSL2 Ubuntu 24.04 — **7/7 tests pass**:

- **Icons (check 4):** `extract_shell_image` resolves MIME via `xdg-mime` (extension fallback), maps to freedesktop
  icon names with aliases, searches XDG icon roots/themes (`Adwaita`, `Yaru`, `hicolor`, …; scalable SVG and sized
  PNGs, theme/context/size scoring) and decodes/scales with gdk-pixbuf. Tests verified real icons for `/etc/hostname`
  (`text-x-generic`/`text-plain`) and `/tmp` (`folder`), RGBA non-empty, source `freedesktop-icon:…`; missing paths
  return `NOT_FOUND`.
- **Custom menu + Open With (check 5):** `enumerate_context_menu` returns `Open` and `Open With…`; validation errors
  are typed. `open_with_apps` parses `mimeapps.list` (`Default Applications` / `Added Associations`), `defaults.list`
  and `.desktop` files (`Name`, `Exec`, `MimeType`, skipping `NoDisplay`/`Hidden`), ordering defaults → added → MIME
  matches. Deterministic temp-XDG fixture test verifies ordering (`Viewer` default before `Editor`) and empty results
  for unmatched MIME types.
- **Drag-out bridge (check 3):** `start_drag_out(window, paths)` configures GTK target list (`text/uri-list`,
  `x-special/gnome-copied-files` with `copy\n<uri>…`) and starts `gtk_drag_begin_with_coordinates` with COPY action;
  input validation is unit-tested. Compiles in the release binary and app launches under WSLg; a physical GNOME/KDE
  drag gesture could not be automated in WSLg and stays in the manual QA matrix.

## 6. Native Windows drag-and-drop automation (Section 3.3 check 3)

Scripts live in `scripts/qa/` (`windows_drag_out.ps1`, `windows_drag_in.ps1`; run sequentially in an interactive
Windows desktop session with the release exe). Verified 2026-12-15:

```text
windows_drag_out.ps1 -> drag: app(1511,774) -> explorer(1780,420)
                        targetContent=kestrel drag-out verification 20261215100955
                        uiText=[Drag finished: copy]
                        DRAG_OUT_EXPLORER_PASS
windows_drag_in.ps1  -> drag: explorer(1627,299) -> app(1166,581)
                        uiText=[drop · 1 path(s)]
                        DRAG_IN_EXPLORER_PASS
```

- Drag-out uses `SHDoDragDrop` with a shell `IDataObject` created from the selection's PIDLs and the Tauri window HWND;
  the drag starts on `mousedown` while the primary button is still held (starting from click would cancel immediately).
  Dropping onto the Explorer folder copied the file with identical content.
- Drag-in uses the Tauri `onDragDropEvent` listener wired in the Spike panel; dropping a real Explorer item fired the
  drop event with one path.

## 7. Verification matrix executed (final)

| Check | Windows 11 host | Linux (WSL2 Ubuntu 24.04) |
|---|---|---|
| Biome check + TypeScript strict typecheck | Pass (70 files) | Pass (70 files) |
| Vitest unit/component tests | Pass (7 files / **45 tests**) | Pass (7 files / **45 tests**) |
| Playwright browser smoke (production build, Chromium) | Pass (**3 tests**) | Pass (**3 tests**) |
| `cargo fmt --all -- --check` | Pass | Pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | Pass | Pass |
| `cargo test --workspace` | Pass (**56 tests**: core 28, fs-local 7, platform-linux stub 1, platform-win 8, desktop 12) | Pass (**55 tests**: core 28, fs-local 8, platform-linux 7, platform-win 0, desktop 12) |
| Tauri release build + bundles | NSIS 1.65 MiB, MSI 2.39 MiB (exe 4.53 MB) | AppImage 77.44 MiB, deb 2.37 MiB, rpm 2.38 MiB |
| Tauri release app launch | Pass (runtime smoke; NSIS install/uninstall pass) | Pass under WSLg (alive, shell-ready 522 ms, settings/log created) |
| Native OS drag-drop gestures | Pass both directions (`scripts/qa/*.ps1`) | GTK bridge compiled + unit-tested; manual desktop gesture pending |
| CI workflow | `.github/workflows/ci.yml` validated with `actionlint 1.7.12`; every job step reproduced locally on both OSes; remote GitHub Actions for the current post-1.7.0 working tree is pending push (history through 1.7.0 is on origin/main) | |
| Supply-chain tooling | `deny.toml`, license inventory (`scripts/license_report.py`: 411 Rust crates + 59 npm prod packages), Dependabot + CI supply-chain job; `cargo deny`/`pnpm audit` execute in CI (not installed locally) | |

## 8. Phase 1 exit gate status

All functional Phase 1 gate items are met locally with the evidence above:

1. **Clean builds/tests/installers:** green on Windows 11 and WSL2 Ubuntu 24.04; Windows NSIS + MSI and Linux
   AppImage + deb + rpm produced; NSIS install/uninstall verified. Remote GitHub Actions execution is ready to run on
   the first push (validated with actionlint + local reproduction of every job).
2. **App shell:** light/dark/density/accent/reduced-motion applied live, resizable/persisted sidebar and panes
   (pointer drag now covered by a Vitest pointer-event test, keyboard splitter tested, Playwright covers layout
   toggles + reload persistence), navigation landmarks and F6 focus cycling pass keyboard smoke tests. Window-state
   plugin enabled for window geometry persistence.
3. **IPC/settings/logging/virtualization:** envelope/settings corruption recovery/diagnostics zip/100k-row baseline
   demonstrated by tests + measurements in §1–§3.
4. **Spike checks:** S1–S6 pass on Windows; Linux S4–S5 pass by tests, S1/S2/S3-Linux build/runtime verified with the
   physical Linux drag gesture tracked in the Phase 9/13 manual matrix; D-01 retained (ADR-001 accepted).
