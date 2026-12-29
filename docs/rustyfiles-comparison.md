# Kestrel vs rustyfiles — feature comparison and adaptation shortlist

**Date:** 2026-12-22
**Our product:** Kestrel (this repository, desktop 1.6.0, CHANGELOG 2026-12-20)
**Comparator:** [rustyfiles](https://github.com/gelenmedya/rustyfiles) (MIT) — main-branch README/docs and
[`themes.json`](https://github.com/gelenmedya/rustyfiles/blob/main/themes.json) /
[`addons.json`](https://github.com/gelenmedya/rustyfiles/blob/main/addons.json); latest release **v1.3.2** (2026-12-20)
**Purpose:** compare both feature sets, identify what rustyfiles has that Kestrel does not, and recommend only the
extras that would genuinely help end users.

> **How to read this document**
>
> - ✅ = present and described as shipped; ◐ = partial / narrower / different; ❌ = not present; **Not listed** = not
>   described in the rustyfiles README/docs reviewed (not proof it is absent from the app).
> - Kestrel facts were checked against repo docs (`README.md`, `KESTREL-PLAN.md`, `docs/user-guide.md`,
>   `docs/qa/phase14-verification.md`, `docs/qa/parity-audit.md`) and key source files. rustyfiles facts come from its
>   public README/docs and JSON catalogues; **no hands-on head-to-head test or benchmark was run**. rustyfiles' speed
>   numbers are self-reported on one machine from its built-in speed test.
> - No code has been copied. If any rustyfiles idea or crate (for example `rarchive`) is later adopted, re-check its
>   license and add third-party notices.

---

## 1. TL;DR

**Both apps cover the same core ground:** tabs, dual panes, multiple file views, Quick Look on Space, colour tags,
archive browsing, LAN file transfer, undo/redo, batch rename, command palette, customisable shortcuts, no telemetry,
MIT license.

**Where Kestrel already leads**

- Richer organisation and metadata: custom tags + comments + metadata, Smart Folders, SQLite FTS5 query language with
  content search opt-in, folder customization, portable tag sync.
- Safer operation engine: conflict Merge/Replace rollback with apply-to-all, automatic sharing-violation retry,
  elevation retry, SQLite crash-recovery journal, Job Center, checksums, split/join, secure delete (with disclaimer),
  PDF merge/split/watermark, image markup.
- Custom Actions with argv-safe templates, plugin API v1 (local), WCAG/axe accessibility rails, offline-by-default
  security posture and audit, Linux Tier 1 integration (XDG, portals, udisks2, GVFS, Trash spec, Wayland + X11),
  WSL, Microsoft Store/MSIX path.

**Where rustyfiles leads (the real gaps)**

1. **Folder Rules** — automatic condition→action rules with preview, undo and safe defaults.
2. **Convert suite** — broad right-click conversion across documents, tables, images, audio, video, PDF pages and
   archives, plus a format ring and CLI.
3. **Global Quick Search** — `Alt+Space` launcher for apps, files, browser bookmarks and Windows settings with
   frequency/recency ranking.
4. **Instant out-of-box search** — built-in drive name index with NTFS change-journal incremental updates.
5. **Actionable power tools** — duplicate finder that can move extras to the Recycle Bin, dual-pane compare with
   "Select what's different", clickable disk-usage treemap.
6. **Archive depth** — ISO as a folder, add/delete/rename inside ZIP/7z/TAR, `tar.zst` creation, built-in fast RAR
   reader (`rarchive`).
7. **Developer/UX niceties** — Git status column, address-bar commands (`cmd`, `powershell`, `wt`, `code .`), paste
   clipboard text/image as a new file, side-by-side two-file compare in Quick Look, multi-column sort.
8. **Deeper Windows shell takeover (optional, high risk)** — default file manager including `Win+E`, This PC, Recycle
   Bin, and Open/Save/Select Folder dialog replacement; Kestrel deliberately stops at a reversible folder handler and
   `Win+Shift+E`.
9. **Ferry details** — resume after disconnect, Mark-of-the-Web on received files, timed visibility, paired-device
   auto-accept, speed test.
10. **Ecosystem / reach** — 49 UI languages, add-on catalogue with verified downloads + huge theme catalogue, macOS 26
    beta (signed/notarized), warm-background-process fast launch, built-in speed test, Mica/HyperGlass visuals.

**Clear "do not copy" list:** shell replacement (Dock/Start/desktop, HyperIsland/HyperMouse/DDC brightness/snip OCR),
bundled download manager/torrent client, writing our own video decoder/player, re-platforming the UI to GPUI,
Windows 10 support, an unverified macOS build, 49 machine-translated locales, default-silent full-drive indexing, or
silent background update installs.

**Best next candidates for Kestrel (details in §4–§6):** clipboard-as-file, address-bar commands, Quick Look
two-file compare, Nearby Transfer MOTW/resume/visibility/speed, Folder Rules, actionable Power Tools, Git status
column, archive upgrades, opt-in "instant name index", global quick search, and phased Convert expansion.

---

## 2. At a glance

| Dimension | Kestrel (this repo) | rustyfiles |
|---|---|---|
| Positioning | Windows 11+/Linux file manager: Explorer's file power + Finder's browsing flow | "A file manager that never waits on the disk" — fast Explorer/Finder alternative for Windows, now macOS; Linux experimental |
| Version reviewed | Desktop 1.6.0 (`CHANGELOG.md`, 2026-12-20) | `main` README/docs; latest release v1.3.2 (2026-12-20) |
| Platforms | Windows 11 x64 Tier 1; Windows 11 ARM64 best-effort; Linux Ubuntu/Fedora Tier 1 (Wayland + X11), Debian/Arch/openSUSE Tier 2; macOS not available (sponsorship goal) | Windows 11 x64 + ARM64 (Windows 10 runs, tested less); macOS 26 beta on Apple silicon + Intel (signed and notarized); experimental Linux `.deb`/`.rpm`/AppImage for x86-64 + ARM (port WIP) |
| UI stack | Tauri 2 + Rust workspace + React 19/TypeScript in WebView2 (Windows) / WebKitGTK (Linux) | Rust + GPUI (GPU-drawn; Windows fork of Zed's UI) on Windows; native AppKit on macOS; shared Rust core |
| License | MIT | MIT (GPUI fork carries Apache-2.0 separately) |
| Install / packaging | Microsoft Store MSIX (principal), MSI fallback, AppImage + deb + rpm, standalone exe; Flatpak built/installed/launch-checked locally (GNOME 50); Snap template metadata-validated only (unbuilt) | Velopack Setup exe (~50 MB), portable zip, ARM64 installer, Scoop, macOS DMG + Homebrew cask, SourceForge mirror; experimental Linux packages; build-from-source script |
| Updates | Startup GitHub Release check; downloads only on explicit user click; installer size + SHA-256 verified; Store builds redirect to Store | Quiet background self-updates via Velopack; macOS self-updates |
| Code signing | Unsigned local builds; Authenticode/Store identity owner-pending | Windows unsigned pending SignPath (AV false-positive warning documented); macOS signed/notarized; VirusTotal scan links published per release |
| Languages | English only; strings externalized, translations deferred (D-17) | 49 UI languages (Turkish/English authored, others machine-translated from Files wording); right-to-left names/text render RTL, UI not mirrored |
| Privacy / telemetry | No telemetry, accounts or ads; offline-by-default network posture; strict CSP; security audit report | No telemetry, accounts or ads; published privacy policy |
| Performance posture | Streaming I/O, virtualized views, background job engine; Phase 13 measured **466 MB working set / 193 MB private** on Windows (above the original 150 MB target, documented); no user-facing speed test | GPUI GPU rendering, optional keep-running background process, built-in **Settings › Speed test**; self-reported 100k-file folder in 101 ms warm / 237 ms cold, ~52 MB with 100k listed, 17× small-file copy vs Explorer, Recycle Bin 20k files in 0.02 s, name search 3.6M items in 0.38 s |
| Extensibility | Local plugin API v1 (out-of-process runtimes, Settings manager; main-UI provider wiring parked), user Custom Actions, settings export/import | Add-ons store page (companion apps + community add-ons, downloads checked against SHA-256 + size), large built-in + community theme catalogue, CLI (`rustyfiles convert ... --to`, `--snip`) |
| Windows shell reach | Reversible default folder handler (HKCU folder/drive default verb), shell verbs, full classic context menu with delta-only "Show more options", global `Win+Shift+E`, Jump List recent/tasks | Optional full default-file-manager role: folders, `Win+E`, This PC, Recycle Bin; optional Open/Save/Select Folder dialog replacement with per-app pinned start folder; experimental Dock/Start/desktop/shell replacement |
| Public traction | Not assessed here (local uncommitted working tree) | ~18k stars, ~1.1k forks, 4,666 commits, 100+ contributors (GitHub page, 2026-12-22) |

---

## 3. Feature comparison by area

### 3.1 Browsing, views, tabs and panes

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Views | ✅ 7 virtualized: Icons (+ Stacks), Tiles, Content, List, Details, Columns (Miller), Gallery (filmstrip) | ✅ Details, grid, list (column-fill), columns, Photos (variable-shape masonry), cards/compact | Different flavours; rustyfiles has variable-shape Photos view, Kestrel has Explorer's Tiles/Content + Finder Columns/Gallery |
| Grouping / stacks / sort | ✅ Group By, Stacks, natural sort, column resize/reorder | ✅ Grouping, multi-column sort (Shift+click a second heading) | **Multi-column sort missing in Kestrel** |
| Per-folder view memory | ✅ View, sort, grouping, column widths | ◐ Not detailed in README (thumbnails cached on disk) | Kestrel strength |
| Folder sizes | ◐ "Calculate size" on demand, "Size on disk" in Get Info; per-tab, not persisted | ✅ On demand, remembered across restarts, size on disk | Small gap: remember folder sizes across restarts |
| Gallery / Photos hub | ✅ Gallery hub (date-bucketed media timeline, sources, Quick Look, rotate) | ◐ Photos view + Gallery virtual folder | Rough parity |
| Tabs | ✅ New/close/reopen, drag-out, merge windows, pinned tabs, per-tab history | ✅ New/close/reopen, drag out to window, pin and **name** a tab | Small gap: tab rename |
| Dual pane | ✅ Independent panes, H/V split, linked navigation, `F5`/`F6` copy/move to other pane, persisted | ✅ Dual pane, copy/move to other pane, **Compare panes** (`Shift+F2`) with "Select what's different" and optional content compare | **Pane compare workflow missing in Kestrel** (Kestrel has read-only folder compare in Power Tools) |
| Sessions / workspaces | ✅ Session restore + named Workspaces | ✅ Saved named sessions including split panes | Parity |
| Shelf (temporary drag/staging area) | ❌ | ✅ "The Shelf" | Gap: useful for cross-folder/window staging, low urgency thanks to dual pane + tabs |
| Sidebar / Home | ✅ Favorites, Quick Access, folder tree, drives, network, cloud, WSL, Tags, Smart Folders, Trash, Recents, Home v3 summaries | ✅ Pinned folders, Libraries, cloud folders, Devices (USB/Phone Link), Home with Quick setup, recents | Rough parity; different extras |
| Git status | ❌ | ✅ Git status column (Details) | **Gap for developer users** |
| Address bar | ✅ Breadcrumbs, editable path, `~`, `shell:` aliases, allowlisted env vars, UNC, `file://`, archive paths, sibling menus | ✅ Same plus **Run-box commands** in address bar (`cmd`, `powershell`, `wt`, `code .`); path/file name in folder wins; opt-out setting | **Address-bar command execution missing in Kestrel** |
| Command palette | ✅ `Ctrl+Shift+P` / `Ctrl+K`: commands, settings, recents, Smart Folders, tags, bookmarks, workspaces, custom actions, Go to path | ✅ `Ctrl+Shift+P` / `F1`; `Ctrl+P` find visited folder, `Ctrl+Shift+A` find tab | Parity |
| New-tab location setting / reopen closed tab | ✅ | ✅ | Parity |

### 3.2 Search and quick launcher

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| In-app search | ✅ SQLite FTS5 index over opted-in locations; content extraction off by default; rich tokens (`kind:`, `ext:`, `tag:`, `size:`, `modified:`, `folder:`, `path:`, `content:`, `comment:`, `hidden:`, `system:`), booleans, All/Any, filter builder, recent searches | ✅ Name index of local drives; Ctrl+F searches current folder, Enter includes subfolders; six background-priority threads; excludes AppData, caches, `node_modules`, `.git` | Kestrel much richer query/content model; rustyfiles simpler and faster out of the box |
| Instant full-drive name search | ◐ Index is **opt-in** and starts empty; unindexed scopes use a cancellable live walker | ✅ Built-in name index, deduplicated names, watcher + NTFS change journal incremental refresh; claimed 3.6M-item filter in 0.38 s | **Gap: out-of-box instant search** (privacy trade-off must stay opt-in) |
| Smart Folders / saved searches | ✅ Live Smart Folders with pin/reorder/export/import | Not listed | Kestrel strength |
| Global quick launcher | ❌ (in-app palette + `Win+Shift+E` only opens/focuses Kestrel) | ✅ `Alt+Space` quick search for apps, files/folders, browser bookmarks, Windows settings pages; most-used and prior choices rank first | **Gap: global launcher** |
| Content / metadata / tag search | ✅ | Not listed (name index + launcher) | Kestrel strength |

### 3.3 Preview / Quick Look

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Quick Look on Space | ✅ Overlay, arrows move underlying selection, neighbor prefetch, multi-select index sheet/slideshow, autoplay, zoom/pan, fullscreen (`Alt+Shift+Space`), focus restore, metadata/actions panel | ✅ **DirectLook**, runs as its own program; arrows move through folder while open; optional Explorer/desktop integration | Kestrel richer multi-select/slideshow/fullscreen; rustyfiles standalone + system-wide |
| Formats | ✅ Images (SVG/GIF/TIFF/AVIF where available), local PDF.js, text/code, CSV/JSON/XML, Markdown/sanitized HTML, audio/video, Office/ODF best-effort, archive listing, fonts, metadata cards, folders/shortcuts | ✅ Video/audio with own player, images, syntax-highlighted text/code, archive contents, details card for everything else | Kestrel leads on documents/web safety/PDF; rustyfiles leads on own player codec coverage; Linux video previews in Kestrel depend on WebKitGTK codecs |
| Preview / Details panes | ✅ | ✅ | Parity |
| Two-file compare | ❌ (multi-select shows index sheet/slideshow) | ✅ Select two files, press Space to compare | **Small gap, useful** |
| Works in Explorer/desktop | ❌ | ✅ Opt-in DirectLook integration | Gap (larger; duplicate maintenance) |
| Text select/copy, image rotate/undo | ✅ Rotate left/right overwrite/save-copy with undo; Markdown/HTML/SVG preview/raw switch; selectable text | ✅ Text can be selected and copied; rotate not listed | Kestrel strength |

### 3.4 File operations, undo, safety

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Copy/move engine | ✅ Background jobs, progress/speed/ETA, pause/resume/cancel, conflict Replace/Skip/Keep Both/Merge + apply-to-all, Replace rollback, auto-retry sharing violations, retry/skip/skip-all/cancel, retry-as-administrator helper, verify-copy option, Job Center, SQLite journal + crash recovery | ✅ Own engine, conflicts replace/skip/keep both, pause/resume, byte-by-byte verify option, **speed cap**, undo/redo; self-reported 17× faster than Explorer on 10,000 small files | Kestrel leads safety/control breadth; **speed cap** and claimed raw throughput are rustyfiles edges |
| Trash / Recycle Bin | ✅ Windows Recycle Bin + freedesktop Trash, restore/Put Back, permanent delete confirm, empty, auto-purge, confirm-empty setting | ✅ Recycle Bin + undo; self-reported 20,000 files in 0.02 s vs Explorer 2.3 s | Parity; rustyfiles performance claim |
| Undo / redo | ✅ File operations, batch rename, quick actions/rotate, tags; journal recovery | ✅ Renames, copies, moves, Recycle Bin, folder flattening, rules | Parity |
| Elevation / crash recovery / long paths | ✅ Elevation helper, crash journal, long-path manifest + tests, special cases | Not listed | Kestrel strength |
| In-use / error recovery | ✅ Auto-retry, error prompts with skip-all, elevated retry | Not listed | Kestrel strength |

### 3.5 Create, organise, metadata and automation

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| New / templates / New Folder With Items | ✅ OS templates, text documents, shortcuts, one-step New Folder With Items, alias creation | ◐ Duplicate and new-item basics listed; New Folder With Items not listed | Kestrel strength |
| Rename | ✅ Inline with validation, extension confirmation, IME-safe, Tab between name/extension; **bulk rename** (regex captures, templates `{n}`/`{date}` etc., case, extension, preview, conflict detection, undo) | ✅ `F2` inline; `F2` with multi-selection = bulk rename | Parity |
| Duplicate | ✅ Finder-style numbered names | ✅ | Parity |
| Tags / comments / metadata | ✅ Coloured + custom tags, multi-tag AND, sidebar tag view, drag-to-tag, tag manager, comments, rich metadata extraction, folder colour/icon/label customization, optional NTFS ADS/xattr sync off by default, export/import | ◐ Colour tags | Kestrel strength |
| Paste clipboard text/image as new file | ❌ Clipboard interop handles file lists only | ✅ Paste copied text or picture as a new file | **Small, high-frequency gap** |
| Folder Rules (automation) | ❌ | ✅ Per-folder rules: conditions on name/extension/kind/size/age → move, move into templated folder, rename, or Recycle Bin; manual run shows preview before Apply; undoable; no overwrite/permanent delete; self-running rules off by default | **High-value gap** |
| Duplicate finder | ◐ Report only (size buckets + SHA-256, hardlink/symlink aware) | ✅ Finds same-content files so extras can go to the Recycle Bin keeping one | **Gap: make duplicates actionable** |
| Folder sizes / disk usage | ◐ Power Tools disk-usage treemap + largest list | ✅ "Show disk usage" on folder/drive: biggest first + click-through treemap + duplicate cleanup | Gap: integrate and make actionable |
| Folder / pane compare | ◐ Read-only preview in Power Tools; applying sync parked in 14.10 | ✅ Dual-pane compare (`Shift+F2`), "Select what's different", optional content read, copy to other pane | **Gap: pane compare + apply** |
| Checksums / manifests | ✅ CRC32 + SHA-256, verify, manifest write/verify, built-in SHA-256 action | ◐ Verify-copy option; standalone checksum tool not listed | Kestrel strength |
| Split / join, secure delete | ✅ Split/join with part-restoring undo; secure delete with confirm + SSD/CoW disclaimer | Not listed | Kestrel strength |
| Custom Actions | ✅ User-defined actions with `{path}`/`{paths}`/`{name}`/`{dir}`, argv-safe (no shell unless explicit), confirm-before-run, export/import, built-ins Terminal/VS Code/SHA-256 | Not listed (has Convert CLI + address-bar commands) | Kestrel strength |

### 3.6 Convert / Quick Actions

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Image conversion / editing | ✅ Convert PNG/JPEG/WebP with quality; crop/resize/rotate; canvas markup; Save a Copy or Replace; exact-byte undo | ✅ Convert images in JPEG/PNG/WebP/AVIF/GIF/ICO/JPEG XL/SVG/RAW; middle-click format ring; `Shift`+click options + save defaults | **Gap: input format breadth + format-ring UX**; Kestrel leads editing/undo |
| PDF | ✅ Create PDF from images; merge, split, extract pages, text watermark, page numbers; encrypted/oversize rejection | ✅ Images → one PDF; PDF pages → pictures | Kestrel leads PDF editing; **gap: PDF → images** |
| Documents | ❌ | ✅ Markdown, HTML, text → PDF and DOCX | **Gap** |
| Tables | ❌ | ✅ CSV, TSV, XLSX, ODS, JSON, HTML, Markdown interconversion | **Gap** |
| Audio / video | ◐ Native PCM WAV trim; optional ffmpeg trim/convert (codec-dependent; clear missing-ffmpeg error) | ✅ Audio: MP3, AAC, FLAC, WAV, AIFF, OGG, Opus; video: MP4, sound-only, animated GIF, frame image; uses own code + Windows encoders for AAC/video | **Gap: broader out-of-box conversion** (Kestrel depends on ffmpeg) |
| Archives via Convert | ◐ Compress flows create ZIP/7z/TAR/TAR.GZ (not in Convert UI) | ✅ Convert archives into ZIP/7z/tar.zst | Minor gap (`tar.zst`) |
| CLI / UX | ◐ Quick Actions dialog + right-click | ✅ `rustyfiles convert <files> --to <format>`; middle-click ring; per-format remembered defaults | Gap: CLI + quick format ring |

### 3.7 Archives, shortcuts and aliases

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Read formats | ✅ ZIP, 7z, TAR, TAR.GZ, GZ, nested archives, encrypted ZIP/7z; RAR read via optional installed 7-Zip | ✅ ZIP, 7z, RAR, tar family, **ISO**, encrypted ZIP/7z/RAR; pure-Rust `rarchive` (claimed 10× UnRAR) | **Gap: ISO browse/extract, built-in RAR, `tar.zst`** |
| Write formats | ✅ ZIP, 7z, TAR, TAR.GZ with levels; optional AES-256 (ZIP/7z) | ✅ ZIP, 7z, `tar.zst` | Minor gap: `tar.zst` |
| Edit inside archive | ❌ (browse/extract only; add-to-existing/split unsupported with clear reasons) | ✅ Add, delete, rename inside ZIP, 7z and tar | **Gap** |
| Safety | ✅ zip-slip, bomb and symlink guards; typed errors | Not detailed | Kestrel strength |
| Undo archive jobs | ❌ Extract/compress not undoable (documented) | Not listed | Both limited |
| Aliases / shortcuts | ✅ `.lnk`, `.desktop` links, symlinks; Make Alias, Show Original, Paste Shortcut, broken-link repair | ◐ Windows shell shortcuts via Explorer integration | Kestrel strength |

### 3.8 Network, transfer and cloud

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| SMB / network shares | ✅ Discovery, map/disconnect with credentials, UNC paths, Linux GVFS | ✅ Network shares | Parity |
| FTP / SFTP | ◐ Linux GVFS `sftp://` URLs via network dialog; no profile manager; credential-backed SFTP/WebDAV profiles parked in 14.10 | ✅ FTP and SFTP; a server's folders open in a tab | **Gap: saved FTP/SFTP connections** (skip plain FTP or keep GVFS-only) |
| Cloud roots | ✅ Detects OneDrive, iCloud (only real root), Dropbox, Google Drive, Nextcloud/ownCloud/custom; placeholder status; shell provider verbs; no OAuth | ✅ Cloud folders Windows knows (OneDrive, Proton Drive, Dropbox, MEGA, others) in sidebar | Rough parity |
| Devices / Libraries | ◐ Libraries parsed; MTP/portable via Windows shell namespace bridge / GVFS discovery; live device checks remain manual QA | ✅ Devices under This PC (phones via USB or Phone Link); virtual folders such as Libraries and Gallery open in-app | Slight rustyfiles edge in verified device flow |
| WSL | ✅ Discovery, UNC paths, terminal, distro set-default/terminate/launch | Not listed | Kestrel strength |
| Nearby Transfer vs Ferry | ✅ Opt-in UDP discovery, mutual self-signed TLS (rustls), 6-digit code + nonce anti-MITM, accept/decline prompt, destination, "Always allow this device", pause/resume/cancel, `.part` cleanup, firewall help; resume after disconnect is clean retry only | ✅ QUIC + TLS 1.3; 6-digit pairing; paired devices can auto-accept; visibility: no one / paired (default) / everyone for 10 minutes; resume after interruption; checksum before final name; **Mark-of-the-Web** on received files; estimated speed + Test speed; same protocol on macOS | **Gaps: resume, MOTW, timed visibility, paired auto-accept, speed test**; Kestrel has stronger explicit nonce proof + allow-list + pause/cancel |
| OS Share | ✅ Consolidated Share menu (Nearby, system share, Copy path, cloud share/link filtered) | ◐ Shell context menu / Send to | Kestrel strength |

### 3.9 Platform integration and Windows shell

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Windows context menus | ✅ Full native/classic menu + delta-only "Show more options" (no duplicates) | ✅ Full Explorer context menu with Send to | Parity; Kestrel delta filtering is nicer |
| Default file manager | ◐ Opt-in reversible folder handler (HKCU `Directory`/`Drive` default verb + shell verbs; backup/restore); Linux `xdg-mime default` for `inode/directory`; documented limits: no taskbar/Start/`Win+E` | ✅ Optional default file manager: folders, `Win+E`, This PC, Recycle Bin; optional Open/Save/Select Folder dialog replacement with per-app pinned start folder; uninstall/restore notes | **Significant gap in ambition; high risk and conflicts with Kestrel's stated non-goal** |
| Global hotkey | ✅ `Win+Shift+E` opens/focuses via lightweight helper; Jump List tasks + recent places; taskbar tooltip | ✅ Owns `Win+E` when default; `Alt+Space` global quick search | Related to launcher/default-manager gaps |
| Windows visuals | ◐ Dark title bar sync, system accent, high contrast, DPI awareness v2, longPathAware; no Mica/Acrylic backdrop; custom title bar lacks snap layouts + native `Alt+Space` (documented gaps) | ✅ Mica default, dark mode, system accent, experimental HyperGlass backdrop, GPU/CPU renderer fallback | Gap: Mica/backdrop polish + title-bar shell affordances |
| Shell replacement experiments | ❌ Explicit non-goal | ✅ Experimental: Dock, Start panel, desktop, HyperIsland, HyperMouse, per-monitor DDC brightness, `Win+Shift+S` snip with OCR | **Skip** — different product category, high OS risk |
| Linux desktop integration | ✅ XDG `.desktop` launcher/MIME/default handler, portals, udisks2 + GNOME Disks, `gio`/GVFS mounts, freedesktop Trash, terminals, GTK/KDE theme/font/accent, Wayland + X11; AppImage/deb/rpm; Flatpak built locally (GNOME 50) while Snap remains a metadata-validated template; WebKitGTK AT-SPI caveat | ◐ Experimental `.deb`/`.rpm`/AppImage for x86-64 + ARM, port WIP; desktop integration not detailed | Kestrel strength |
| macOS | ❌ Not available (no Mac hardware/build environment; sponsorship-dependent) | ✅ Beta: native AppKit + Liquid Glass, same Rust core; signed + notarized; DirectLook/Dock/desktop/HyperSearch stay Windows-only for now | Gap constrained by hardware |
| Screen readers | ◐ Automated axe/WCAG A + AA, focus traps/restoration, live regions, forced colors, reduced motion; manual Narrator/NVDA/Orca passes pending | ✅ States screen readers read file list, tabs, sidebar, toolbar and Open/Save window | Both claim accessibility; verify manually before comparing |

### 3.10 Automation, extensibility, themes, reach

| Feature | Kestrel | rustyfiles | Gap / note |
|---|---|---|---|
| Plugin / add-on ecosystem | ◐ Local plugin API v1 (manifest validation, node/python/pwsh/sh/executable out-of-process runtimes, timeouts, output caps, permission allow-list, Settings manager, sample plugins); main-UI provider wiring parked; no remote catalogue | ✅ Add-ons page: HyperDownload, HyperTask, hypersnip, inalterm, community add-ons; downloads verified with SHA-256 + size; removable | Gap: distribution/ecosystem; wire Kestrel plugins into UI first |
| Themes | ◐ Light/dark/system, accent, high contrast, forced-colors; CSS icon themes (`system`/`colorful`/`monochrome`); no theme packs or store | ✅ Built-in themes, Mica/HyperGlass, large theme catalogue (own + community + Zed-derived) installable from Add-ons page | Gap: user-importable theme packs (optional store later) |
| Localization | ❌ English only (externalized catalog ready) | ✅ 49 UI languages; RTL text support (UI not mirrored); each language one JSON file | **Gap: reach**; owner deferred additional languages (D-17) |
| Built-in speed test | ❌ | ✅ Settings › Speed test (folder open, etc.) | Low–medium gap (transparency/trust) |
| Keep warm / background mode | ❌ Helper daemon for global hotkey only; app itself exits when closed | ✅ Optional "Keep running in the background when the window is closed" for ~50 ms folder opens | Gap: optional preload, memory trade-off |
| CLI | ◐ Standalone exe + single-instance open; no conversion CLI | ✅ `rustyfiles convert <files> --to <format>`, `--snip` | Minor gap |
| Portable mode | ◐ Standalone exe; no portable config override advertised | ✅ Portable zip + `RUSTYFILES_CONFIG_DIR` | Low gap |
| Download manager / torrent | ❌ | ✅ HyperDownload add-on (multi-connection, resume, torrents/magnet, Downloads page, plays while downloading) | **Skip** — separate product, scope creep |
| Release trust signals | ◐ SBOM, checksums, verified updater, signed Store path planned; unsigned local builds | ◐ SHA-256 + VirusTotal scan links per release; portable + Scoop; Windows signing pending | Good low-cost practice: publish hashes/scan links alongside releases |

---

## 4. rustyfiles extras scored for Kestrel

Value = benefit to an ordinary end user; Effort = rough implementation size (S/M/L/XL); Fit = how naturally it belongs in
Kestrel without breaking its privacy/data-safety/non-goal principles.

| # | rustyfiles capability | Value | Effort | Fit | Recommendation |
|---|---|---|---|---|---|
| R1 | Folder Rules (condition → action, preview, undo, off by default) | High | M | Excellent | **Adopt next** |
| R2 | Broad Convert suite (docs, tables, audio/video, images, PDF→images, archives) + format ring/CLI | High | L | Good (phase it) | **Adopt, phased** |
| R3 | Global Quick Search (`Alt+Space`: apps, files, bookmarks, Windows settings, frecency) | High | L | Good (opt-in) | **Adopt, after index work** |
| R4 | Instant built-in drive name index (deduped, NTFS change journal, exclusions) | High | L | Good (must be opt-in onboarding, never silent) | **Adopt as opt-in "Fast search"** |
| R5 | Actionable Power Tools (duplicates → Recycle Bin keeping one; pane compare + select differing + copy; click-through treemap) | High | M | Excellent | **Adopt next** |
| R6 | Git status column | High for developers | M | Excellent | **Adopt next** |
| R7 | Archive depth: ISO browse/extract, edit inside ZIP/7z/TAR, `tar.zst`, fast built-in RAR reader | Medium–High | M–L | Excellent (check `rarchive` license first) | **Adopt next** |
| R8 | Paste clipboard text/image as a new file | High | S | Excellent | **Adopt first** |
| R9 | Address-bar Run-box commands (`cmd`, `powershell`, `wt`, `code .`) | Medium–High | S–M | Good (opt-out setting, no admin, path wins) | **Adopt first** |
| R10 | Nearby Transfer parity: MOTW, resume, timed visibility, paired auto-accept, speed estimate/test | Medium–High | S for MOTW/visibility/speed; M for resume/auto-accept | Excellent | **Adopt next** |
| R11 | Quick Look two-file compare | Medium | S–M | Excellent | **Adopt first** |
| R12 | Deeper default file manager (`Win+E`, Open/Save/Select Folder dialogs, per-app start folder) | High for Explorer switchers | L–XL | Poor–fair: conflicts with stated non-goal, high support/OS risk | **Owner decision + spike only** |
| R13 | Localization (3–5 human-reviewed languages, then community; RTL mirroring when needed) | High reach | L | Fair (D-17 previously deferred) | **Owner decision; do not ship 49 machine-translated locales** |
| R14 | Small parity wins: multi-column sort, remembered folder sizes, tab rename, copy speed cap | Low–Medium | S each | Excellent | **Batch as polish** |
| R15 | User-importable theme packs (palette tokens, contrast validation) | Low–Medium | M | Good | **Later** |
| R16 | Optional keep-warm/tray preload for fast launch | Medium | M | Fair (memory cost; Kestrel already above memory target) | **Later, only with measurements** |
| R17 | Built-in speed test (folder open/copy/search) | Medium (trust) | S–M | Excellent | **Later / easy win** |
| R18 | Saved FTP/SFTP/WebDAV connection profiles | Medium | M | Good (SFTP/WebDAV already parked in 14.10) | **Parked follow-up; skip plain FTP or GVFS-only** |
| R19 | Verified add-on/theme catalogue (SHA-256 + size, permissions shown) | Low–Medium | L | Fair | **Only after wiring Kestrel plugins into the UI (parked 14.10)** |
| R20 | Portable zip + config-dir override, Scoop/winget manifests, publish checksums/VT links | Low | S | Excellent | **Easy distribution win** |

### 4.1 Adopt first — small, high everyday value

- **R8 Clipboard as a new file.** When the OS clipboard holds an image or text and no files, allow Paste / "Save
  Clipboard as File…" to write a conflict-safe file (for example `Screenshot (2).png`, `Pasted text.txt`, UTF-8 with
  encoding choice). Kestrel's clipboard model is currently file-list only (`ClipboardPayload.paths/cut/internal`), so
  this needs a small OS-clipboard read bridge on Windows (`CF_DIB`/PNG) and Linux (`image/png`, `text/plain`), plus the
  same atomic-write and undo treatment as other quick actions. Effort S.
- **R9 Address-bar commands.** In the editable path bar, treat the input first as a path/location (existing Kestrel
  behavior); only if that fails and the first token is a known program, offer/run it in the current folder — mirroring
  the Run box. Folder/file names in the open folder always win; never run from a completion; never request admin; add
  a Settings switch to disable (default on is acceptable if the "first as path" rule is strict, otherwise default
  off). Effort S–M.
- **R11 Quick Look two-file compare.** When exactly two items are selected and Space is pressed, show a side-by-side /
  stacked compare using the existing preview renderers with a compact metadata diff (size, modified, dimensions/EXIF,
  optional SHA-256). Kestrel already has single/multi-select Quick Look, so this is mostly layout + selection state.
  Effort S–M.
- **R10a Nearby Transfer quick parity.** Add Mark-of-the-Web (`Zone.Identifier` ADS, e.g. `ZoneId=3`) to received
  files on Windows so SmartScreen warns before running downloaded programs; add a "visible to everyone for 10 minutes"
  discovery mode; show estimated transfer speed and a short measured Test speed. Keep existing nonce proof, allow-list,
  pause/cancel and `.part` cleanup intact. Effort S.
- **R14 Small parity batch.** Multi-column sort (`Shift`+click on Details headers), persist calculated folder sizes
  across restarts, optional tab rename, and an optional copy/move speed cap (useful on network shares or when working
  alongside others). Effort S each.

### 4.2 Adopt next — the biggest real gaps

- **R1 Folder Rules.** Add a Tauri-free `rules` engine next to `kestrel-power`:
  conditions on name pattern, extension, kind, size and age, and exactly one action (Move to folder, Move into folder
  built from a template, Rename, Recycle Bin). A manual run must show a full step preview and move nothing before
  Apply; runs must be journaled and undoable through the existing ops engine; never overwrite, never permanently delete;
  optional self-running rules must be **off by default** and limited to user-chosen folders with clear status/disable
  controls. This is probably rustyfiles' most useful missing feature for normal users (Downloads/Desktop/Inbox cleanup).
  Effort M.
- **R5 Actionable Power Tools.**
  - Duplicates: keep one file per group (newest/oldest/shortest path), select the rest, and "Move extras to Trash"
    through the operations engine with confirmation + undo. Never permanent delete from this flow.
  - Compare: integrate the existing folder-compare preview with the two panes — "Select what's different" and
    copy/move selected to the other pane; finish the parked two-way sync **preview → apply** work in 14.10 with
    conflict handling and undo.
  - Disk usage: make the treemap navigable/clickable and offer safe context actions (Open, Show in Folder, Move to
    Trash) from large entries. Effort M.
- **R6 Git status column.** Read-only Details column + badges (modified, added, deleted, untracked, conflicted,
  ignored) and a branch indicator; detect repo root from the folder, cap huge repos with a clear "too many changes"
  state, never block the UI or hold repo locks. Use a Rust Git library or read-only `git` invocation; no write
  operations. Fits Kestrel's developer audience (Copy Path As, terminal/IDE actions). Effort M.
- **R7 Archive upgrades.** Phase 1: browse/extract ISO images as folders (mounting is already covered for drives; an
  ISO needs a reader, not admin); `tar.zst` create/extract; evaluate the `rarchive` crate for RAR read so
  7-Zip is no longer required (its license was not confirmed via crates.io at review time; verify license and notices
  before adopting it). Phase 2: add/delete/rename inside ZIP/7z/TAR using a temp-file + atomic-rename strategy,
  with size/entry guards and optional undo backup (consistent with quick-action undo). Keep existing zip-slip/bomb/
  symlink guards and password support. Effort M–L.
- **R10b Nearby Transfer resume + pairing options.** Persist in-progress transfer state so a dropped connection resumes
  instead of only clean retry; default "ask before receiving" with an explicit per-device auto-accept toggle; keep MOTW
  and size/checksum verification before final rename. Effort M.
- **R17 Built-in speed test.** A Settings › Speed test page that measures opening a real or synthetic 1k/10k/100k-item
  folder, copying many small files, and search latency on the user's own machine; purely local, no upload. Keeps Kestrel's
  performance claims honest and helps diagnose WebView/antivirus/network variance. Effort S–M.

### 4.3 Larger bets — sequence and owner decisions

- **R4 Opt-in "Fast search" name index.** Keep the privacy-first default, but offer a one-click onboarding/Settings
  opt-in that indexes **names only** for chosen locations and delivers near-instant results: deduplicated names to keep
  the database small, exclusions for AppData/caches/`node_modules`/`.git`, low-priority indexing threads, incremental
  updates via filesystem watchers plus the NTFS USN change journal on Windows (readable without admin), periodic
  reconcile on Linux. Content extraction stays a separate opt-in. This directly addresses Kestrel's biggest
  out-of-box search weakness without weakening D-10-style privacy commitments. Effort L.
- **R3 Global Quick Search launcher.** Extend the existing command palette and index into an optional global overlay:
  apps (Start Menu shortcuts), files/folders, browser bookmarks (read-only local files), Windows settings pages, Kestrel
  commands/recents, with frequency + recency ranking. Runs from the existing helper daemon; strictly local. Note that
  `Alt+Space` normally opens the focused window's system menu — make the hotkey configurable, show any conflict, and
  consider a safer default chord. Effort L (reuses palette + R4 + helper).
- **R2 Convert suite, phased by demand.**
  1. Images: add input formats that fit `image`/existing decoders (GIF/ICO/AVIF/JPEG XL/SVG), keep exact-byte undo.
  2. PDF → images (via existing local PDF.js rendering or a Rust renderer) and a unified "Convert…" dialog with
     per-format options and remembered defaults, optionally a middle-click format ring.
  3. Tables: CSV/TSV/JSON/HTML/XLSX/ODS conversion (metadata crate already reads OOXML/ODF; add writers).
  4. Documents: Markdown/HTML/text → PDF/DOCX.
  5. Audio/video: keep ffmpeg as the explicit optional backend (never silently bundle codecs); add clear guided
     install status and format list like rustyfiles' Convert UI.
  6. Archive conversion to ZIP/7z/`tar.zst` and an optional `kestrel convert` CLI mirroring the GUI. Effort L overall.
- **R12 Deeper Windows default manager (owner decision).** This is where rustyfiles goes far beyond Kestrel: taking
  `Win+E`, This PC, Recycle Bin and other apps' Open/Save/Select Folder dialogs, with per-app pinned start folders.
  It is compelling for switchers but conflicts with Kestrel's documented non-goal, depends on undocumented shell
  behaviors, and can leave apps broken if files are removed without uninstalling (rustyfiles documents repair
  PowerShell commands for exactly this). If the owner wants it, do it as a spike with: opt-in only; full HKCU backup;
  one-click Restore; uninstaller cleanup; a "Repair Windows dialogs" command; never touch taskbar/Start/desktop.
  Otherwise keep the current honest reversible folder handler and document the difference. Effort L–XL.
- **R13 Localization pilot (owner decision).** Kestrel's catalog is already externalized. Prefer a small set of
  human-reviewed community translations over 49 machine-translated locales; add RTL layout mirroring only when an RTL
  language is actually shipped. D-17 deferred extra languages, so this needs owner sign-off. Effort L.
- **R16 Optional keep-warm/tray preload.** The helper already runs in the background; optionally keep the main process
  warm (minimised to tray) when the window is closed so `Win+Shift+E` opens in tens of milliseconds. Measure launch
  gain against memory cost first, since Kestrel already exceeds its original memory target on WebView2. Effort M.
- **R19 Plugin UI wiring before any catalogue.** Wire plugin actions into item context menus/Quick Actions, preview
  providers into Quick Look, column providers into Details and archive providers into archive browsing (already parked
  in 14.10). Then, if useful, add a curated/community catalogue with SHA-256 + size verification and visible
  permissions, like rustyfiles' Add-ons page. Effort L.

### 4.4 Skip / do not adapt (at least not now)

| rustyfiles feature | Why not for Kestrel |
|---|---|
| Dock, Start panel, desktop, shell replacement, HyperIsland, HyperMouse, per-monitor DDC brightness, snip with OCR | Different product category; explicit Kestrel non-goal; high OS/support/security risk; accessory apps belong in their own projects |
| HyperDownload (multi-connection downloader, torrents/magnets, Downloads page) and other companion apps (HyperTask, inalterm, equaliser, etc.) | Scope creep; separate products; Kestrel should stay a file manager |
| Own video decoder (`rustdecoder`), GPU player, standalone DirectLook executable | Huge maintenance and codec/hardware matrix; rely on WebView codecs + optional ffmpeg; only a lightweight two-file compare belongs in Quick Look |
| Re-platforming to GPUI / rewriting UI for GPU drawing | Architecture change, not a feature; Kestrel's Tauri/React stack is a locked decision (D-01) and already delivers virtualization, accessibility and cross-platform reach |
| Windows 10 support | Explicitly unsupported by Kestrel scope |
| macOS build right now | No Apple hardware/build/testing environment; sponsorship-dependent goal — do not claim or ship untested |
| 49 machine-translated languages | Translation quality/support burden; do a reviewed pilot instead (R13) |
| Silent background update installs | Conflicts with Kestrel's explicit-consent updater and security posture |
| Default full-drive indexing without consent, or shell/file modifications by rules without preview | Conflicts with Kestrel privacy and data-safety principles; keep opt-in + preview + undo |
| Aggressive default-file-manager hijack by default | Keep it opt-in/reversible with repair path (R12) |
| RAR creation / own archive engine for its own sake | Use a vetted crate (`rarchive`, 7-Zip adapter) rather than writing an engine; creation remains unsupported |

---

## 5. Where Kestrel already leads (protect these)

| Area | Kestrel advantage over rustyfiles (as documented) |
|---|---|
| Organisation & metadata | Custom tags, comments, metadata extraction (EXIF/media/OOXML/ODF/text), folder colour/icon/label customization, portable tag sync off by default + JSON export/import; rustyfiles lists colour tags only |
| Search depth | FTS5 query language, boolean/All-Any, tag/content/path/size/date filters, Smart Folders, recents privacy controls; rustyfiles describes a fast name index + quick launcher, not content/metadata search |
| Operations safety | Conflict Merge + apply-to-all, Replace rollback, auto-retry sharing violations, retry-as-admin, crash-recovery journal, Job Center, verify-copy; rustyfiles lists a faster engine with fewer recovery controls |
| Power tools | CRC32/SHA-256 checksums + manifests, split/join with restoring undo, secure delete with SSD/CoW disclaimer, pure-Rust PDF merge/split/extract/watermark/page numbers, image markup with exact-byte undo |
| Automation/extensibility | User Custom Actions with safe argv templates, confirm-before-run, export/import; plugin API v1 with out-of-process runtimes/timeouts/output caps |
| Linux | Tier 1 Linux support: Ubuntu/Fedora, Wayland + X11, XDG launcher/MIME/default, portals, udisks2/GNOME Disks, `gio`/GVFS, freedesktop Trash, AppImage/deb/rpm; rustyfiles Linux is experimental |
| Windows integration safety | Delta-only "Show more options", reversible folder handler with backup, `Win+Shift+E` helper, Jump List, documented limits; no risky Explorer replacement |
| Security & privacy | Offline-by-default, no auto update downloads, installer re-hash before launch, strict CSP, Linux 0700/0600 data permissions, static security gates, published audit report |
| Accessibility | Automated axe WCAG A/AA checks, focus traps/restoration, forced-colors, reduced-motion, zoom/layout checks; manual screen-reader matrix still pending |
| Customisation | Keybinding editor GUI, toolbar customizer, sidebar sections, named view presets, workspaces, pinned tabs, folder palette, settings backup/import |
| Housekeeping | Built-in maintenance sweep (logs, caches, undo backups, WAL, cache memory); No bundled bloat |

---

## 6. Suggested sequence (if the owner approves; not yet added to `KESTREL-PLAN.md`)

| Wave | Items | Rationale |
|---|---|---|
| **0 — Quick wins** (S) | R8 clipboard-as-file · R9 address-bar commands · R11 Quick Look compare · R10a Nearby Transfer MOTW/timed visibility/speed · R14 multi-sort, persisted folder sizes, tab rename, speed cap · R20 portable/Scoop/winget + release checksums | Everyday utility, low risk, visible improvement |
| **1 — Close the biggest gaps** (M) | R1 Folder Rules · R5 actionable duplicates/compare/treemap · R6 Git status column · R7 ISO + in-archive edit + `tar.zst` + RAR reader evaluation · R10b transfer resume/auto-accept · R17 speed test | Features users notice immediately and competitors clearly have |
| **2 — Larger bets** (L) | R4 opt-in fast name index · R3 global quick search · R2 phased Convert (images → PDF→images/Convert dialog → tables → docs → media/CLI) · R19 plugin UI wiring · R15 theme packs · R16 keep-warm (measure first) | Bigger engineering, validate demand and measure memory/perf |
| **Owner decisions** | R12 deeper Windows default manager spike · R13 localization pilot · macOS remains sponsorship-dependent | Scope/risk/commitment calls for the owner |
| **Do not do** | Shell replacement, download manager/torrents, own video decoder, GPUI rewrite, Windows 10, 49 unreviewed translations, silent auto-update/indexing defaults | Out of scope or conflicts with Kestrel principles |

**Tracking note:** these are proposals, not approved scope. Once the owner picks items, add them to `KESTREL-PLAN.md`
(Phase 14.10 parking lot or a new phase) with the usual checkbox/evidence rules, implement with tests, and record
verification — per `AGENTS.md` (no commits unless explicitly requested).

---

## 7. Verification notes and limits

1. **Sources reviewed**
   - rustyfiles: [README (main)](https://github.com/gelenmedya/rustyfiles/blob/main/README.md),
     [themes.json](https://github.com/gelenmedya/rustyfiles/blob/main/themes.json),
     [addons.json](https://github.com/gelenmedya/rustyfiles/blob/main/addons.json), `docs/` listing, latest release
     v1.3.2 (2026-12-20). The `main` branch may describe changes newer than v1.3.2.
   - Kestrel: `README.md`, `CHANGELOG.md` (1.6.0), `KESTREL-PLAN.md`, `docs/user-guide.md`,
     `docs/qa/phase14-verification.md`, `docs/qa/parity-audit.md`, and targeted checks of
     `apps/desktop/src`, `apps/desktop/src-tauri/src`, `crates/*`.
2. **"Not listed"** for rustyfiles means not described in the README/docs reviewed; it does not prove the feature is
   absent from the executable.
3. **Performance numbers** for rustyfiles are its own published figures (one machine, built-in speed test, private
   working set for one process); they were not reproduced against Kestrel here. Kestrel's memory figures come from
   its Phase 13 verification.
4. **Some Kestrel features remain manual-QA residuals** as documented (physical multi-machine Nearby Transfer, live
   SMB/cloud/USB/ISO dialogs, MTP devices, screen readers, Linux desktop trust/polkit): they are implemented/tested at
   the code/mocked level and marked partial where appropriate above.
5. **License hygiene:** rustyfiles is MIT and its README notes its GPUI fork keeps Apache-2.0. If the owner later adopts
   any code or crate (notably `rarchive` or theme assets), verify that specific component's license/attribution and add
   it to `docs/legal/third-party.md`. Feature ideas themselves are not copied code.
