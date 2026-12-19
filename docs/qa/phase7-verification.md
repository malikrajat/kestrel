# Phase 7 verification — Preview, Quick Look, thumbnails and panes

Date: 2026-12-16
Platforms verified: Windows 11 (WebView2, NTFS) and WSL2 Ubuntu 24.04 (ext4).
Scope: plan items 7.01-7.09 and the Phase 7 exit gate.

## Implementation summary

Rust (new Tauri-free `crates/kestrel-preview` workspace member; ADR-005):

- `types.rs`: camelCase `PreviewDocument`, `PreviewStatus` (`ready`/`unsupported`/`tooLarge`/
  `corrupt`/`encrypted`/`notFound`/`cancelled`/`error`), handler payload enum (`image`, `svg`,
  `pdf`, `audio`, `video`, `text`, `csv`, `structured`, `font`, `archive`, `office`, `folder`,
  `shortcut`), `PreviewOptions`, rotate request/result types, cache info types.
- `handlers.rs`: MIME/extension registry + limits (64 MiB images/media, 100 MiB PDF, 2 MiB
  SVG/text, 200 MiB archive listing, 5 MiB structured, 120 MP image pixels), text encoding decode
  + control neutralization, CSV parser with quote handling/caps, JSON pretty print, XML bounded
  pretty printer, embedded metadata always attached.
- `sanitize.rs`: defensive SVG tokenizer sanitizer (strips scripts, event handlers,
  `foreignObject`, `<style>`, animation elements, external/images, `url(http...)`,
  `javascript:`/`data:`/`file:`); unit tests.
- `archive.rs`: ZIP (`zip`), TAR header/checksum parser, 7z header listing via `sevenz-rust2`
  (encrypted/unsupported-method statuses); listing only.
- `office.rs`: bounded DOCX/XLSX/PPTX and ODT/ODS/ODP extraction (text/cells/slides, caps),
  encrypted OLE detection, opt-in LibreOffice adapter with private temp dir, 20 s timeout and
  cleanup.
- `misc.rs`: folder summary (counts + first 8 children), sfnt font family/subfamily parser +
  specimen data URL, shortcut summary hook (`.desktop`/`.lnk`).
- `rotate.rs`: PNG/JPEG/WebP/BMP/TIFF rotate left/right, EXIF orientation normalization, atomic
  temp+rename replace, lossless undo backup under cache `rotate-undo` (30-entry retention, id
  validation), Finder-style `name - Rotated.ext` save-a-copy incremental naming.
- `service.rs`: LRU memory cache (32 MiB cap, approximate bytes), content-addressed disk cache
  keyed by path+len+mtime+options (8 MiB entry cap, prune to configured limit), per-path
  invalidation, clear cache/status, cancellation checks.
- 24 unit tests covering registry, images/corrupt, SVG sanitation, text encodings/truncation/
  control neutralization, CSV/JSON/XML, PDF valid/encrypted/corrupt, audio/video fallback, ZIP/TAR/
  valid 7z/corrupt 7z, DOCX/XLSX/PPTX/OLE-encrypted, folder/font/shortcut/unknown, malformed
  fuzz-like files (12 formats no panic + typed statuses), cache hit/disk hit/invalidation/prune,
  memory LRU eviction/cancel, rotate/undo/copy/EXIF normalization.

`kestrel-metadata`: added embedded cover extraction (`APIC`/`PIC` ID3v2 and FLAC `PICTURE`,
bounded 8 MiB).

`apps/desktop/src-tauri`:

- `media_cache.rs`: audio cover-art thumbnails (`embedded-cover`), direct Rust image decode
  fallback when a shell returns only an icon, LRU touch-on-hit, `clear()`/`disk_entries()` on
  thumbnail cache, icon cache clear; new cover-art test.
- `commands.rs`/`lib.rs`: 6 new typed commands — `get_preview`, `cancel_preview`,
  `get_preview_cache_info`, `clear_preview_cache`, `rotate_image`, `undo_rotate_image`; `AppState`
  owns `PreviewService` (cache dirs `cache/previews` and `cache/rotate-undo`); settings map to
  handler options (Office built-in/LibreOffice path); error mapping test + settings option test.
- `Cargo.toml`: added `kestrel-preview`, workspace `image` `tiff` feature, `sevenz-rust2`
  (`compress`+`util`, no bzip2 license dependency).

Frontend:

- `lib/ipc/{types,client,mock,mock_preview,mock_fs}.ts`: Phase 7 contract + mock backend previews
  for text/Markdown/HTML/CSV/JSON/XML/images/SVG/PDF (valid generated PDF)/audio (generated WAV)/
  video fallback/archive/Office/folder/shortcut/unknown, cache info/clear, rotation state/undo with
  finder copy naming; synthetic `benchmark-10k-images` fixture for the gated 10k thumbnail scroll
  benchmark.
- `lib/preview/sanitize.ts` + `markdown.ts`: strict HTML/SVG allowlist sanitizers, sandboxed
  iframe document with CSP, Markdown renderer escaping raw HTML/inert remote images/safe links.
- `stores/preview.ts` + `lib/preview/usePreview.ts`: slot-based debounced preview requests with
  token staleness drop + backend cancel, memory cache/prefetch (bounded), Quick Look state,
  rotation stack (overwrite undo, copy no undo), path invalidation and tab refresh.
- `components/preview/`:
  - `PreviewRenderer.tsx`: all handler renderers with zoom/pan/rotate view, text line numbers/wrap
    toggle, sanitized Markdown, sandboxed iframe HTML, CSV table, JSON/XML, font specimen, archive
    list, Office sections, folder children thumbnails, shortcut card, audio/video controls, and a
    fallback metadata card with Open/Open With/Show in Folder actions.
  - `PdfPreview.tsx`: lazy local `pdfjs-dist` import + bundled worker (`?url`), canvas page render,
    selectable text layer, page navigation, zoom/fit, in-document search, outline, password prompt
    and wrong-password feedback, error fallback.
  - `QuickLook.tsx`: Radix Dialog focus trap, backdrop/Esc close, focus restoration, arrow/Home/End
    wrapped navigation through underlying visible folder entries, neighbor prefetch, multi-select
    index sheet, slideshow autoplay for images/PDF on configured interval, fullscreen
    (Alt+Shift+Space + header button), live position announcements, metadata/action panel
    (Open, Open With, Show in Folder for virtual providers, Share Phase 9 hook, Rotate Left/Right,
    Save a Copy, Undo Rotation), reduced-motion-safe transitions.
  - `PreviewPane.tsx` / `DetailsPane.tsx` (replacing RightPane placeholder): debounced slot
    previews, loading/error/empty states, multi-selection summaries with thumbnails, folder
    recursive size on demand + tags quick-edit, quick actions, details name/location metadata,
    Trash preview unavailable state.
- `GalleryView.tsx` / `ColumnsView.tsx`: rich PreviewRenderer preview with gallery zoom sync and
  functional Quick Look buttons; Gallery real rotate-left/right + undo; context menu adds Quick
  Look and Quick Actions (rotate left/right, save copy, disabled desktop-background Phase 9 hook).
- `AppShell.tsx`: renders Quick Look, global Space/Alt+Shift+Space handling (defers to Quick Look
  while open), Ctrl+Z falls back to rotation undo when no operation/tag undo is pending, responsive
  pane overlay below 1100 px with persisted state intact.
- `CommandBar.tsx` Quick Look toggle; `SettingsDialog.tsx` Preview section adds LibreOffice path
  input, cache breakdown (disk/memory/thumbnails/previews/limit) and Clear cache; `actions.ts`
  quickLook/rotate enablement matrix + tests; all UI strings in `i18n/en.json`.

## Automated checks

| Check | Windows 11 | WSL2 Ubuntu 24.04 |
|---|---|---|
| `pnpm exec biome check .` | 174 files clean | 174 files clean |
| `pnpm --filter @kestrel/desktop typecheck` | pass | pass |
| `pnpm --filter @kestrel/desktop test` | 30 files / 183 tests pass | 30 files / 183 tests pass |
| `pnpm --filter @kestrel/desktop build` | pass | pass |
| `pnpm --filter @kestrel/desktop test:e2e` | 32 passed + 6 skipped gated benchmarks (4 visual snapshots pass win32) | 32 passed + 6 skipped gated benchmarks (4 visual snapshots pass linux) |
| Gated Phase 7 benchmarks (`KESTREL_BENCH=1 ... phase7-bench`) | 2 passed | 2 passed |
| `cargo fmt --all -- --check` | pass | pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | pass (rustc 1.95) | pass (rustc 1.100; `as_chunks` used for const chunking) |
| `cargo test --workspace` | 203 passed + 1 ignored (core 41, fs-local 15+1 ignored, metadata 14, ops 18, ops engine 17, platform-linux stub 1, platform-win 17, preview 24, desktop 56) | 205 passed + 1 ignored (core 43, fs-local 17+1 ignored, metadata 14, ops 18, ops engine 17, platform-linux 16, platform-win stub 0, preview 24, desktop 56) |

New frontend coverage:

- `lib/preview/sanitize.test.ts` (5 tests): HTML script/style/iframe/object/form/event-handler
  stripping, link protocol allowlist, sandbox CSP wrapper, SVG sanitizer rejection/external URL
  blocking, Markdown raw-HTML escaping/remote image inert/dangerous link stripping.
- `stores/preview.test.ts` (4 tests): debounce/cancel per slot, stale response drop, cache + prefetch
  + path invalidation, rotate/undo slot refresh + save-copy no undo entry.
- `components/preview/Phase7.test.tsx` (6 integration scenarios): every renderer + fallback
  metadata card; Quick Look async flow (index/archive/office/Markdown sanitization); preview/details
  panes rapid arrow debounce, multi-selection, folder size on demand, tags quick edit, persisted
  state + narrow overlay; Quick Actions rotate/save-copy/undo + context menu + Gallery; Settings
  cache management.
- `e2e/phase7.spec.ts` (4 browser scenarios, also passed Linux): Quick Look keyboard/arrow/focus/
  fullscreen over text/Markdown/image/PDF/archive/Office; multi index sheet + slideshow + backdrop close
  + Quick Look setting toggle; panes follow selection/rapid arrows/multi/folder/persist/reload/
  overlay; rotate/save-copy/undo from Quick Look/context/Gallery + cache clear + no routine toasts.
- `e2e/phase7-visual.spec.ts`: light Quick Look and dark Preview+Details panes snapshots, win32 +
  linux baselines committed.
- `e2e/phase7-bench.spec.ts` (gated): Quick Look open latency, 40-key rapid arrow stress, 10k-image
  folder scroll virtualization/thumbnail queue.
- Existing Phase 3/4 specs updated for rich Gallery preview/real rotate buttons and Space Quick
  Look behavior (Phase 3 visual baselines remain valid).

## Benchmarks (mock IPC Chromium, gated `phase7-bench`)

| Metric | Windows 11 | WSL2 Ubuntu 24.04 | Budget / result |
|---|---|---|---|
| Quick Look open p50/p95, text (`notes.txt`, 10 opens) | 61.4 / 108.1 ms | 73.7 / 106.4 ms | ≤150 ms p95 target met |
| Quick Look open p50/p95, image (`photo2.png`, 10 opens) | 59.2 / 84.5 ms | 85.3 / 95.5 ms | ≤150 ms p95 target met |
| Rapid arrow stress (40 mixed-media moves) | DOM 82 nodes, no stale preview | DOM 82 nodes, no stale preview | bounded/no backlog |
| 10k-image folder scroll (12 scroll steps) | 2.74 s, 55 DOM cells, 55 thumbnails visible | 2.13 s, 55 DOM cells, 55 thumbnails visible | virtualized/bounded |
| Preview disk cache | 10 files after smoke previews; cleared to 0 | (Rust cache tests + e2e mock) | invalidated/pruned, cap enforced by unit tests |

Bundled assets: PDF.js worker 1.27 MB + lazy pdf chunk 444 kB (gzip 134 kB); main bundle remains
under the existing Vite chunk warning threshold note (1.11 MB js, gzip 302 kB).

## Security / robustness validation (item 7.08)

- SVG sanitization tested in both Rust (`sanitize.rs`) and TS (`sanitize.test.ts`); rendered via
  `<img>` data URL, no inline SVG scripts.
- HTML/Markdown sanitizer tests cover scripts, event handlers, `javascript:`/`file:`/tab-smuggled
  URLs, iframes/objects/forms, external images/fonts; HTML preview runs in `sandbox=""` iframe
  with `default-src 'none'; script-src 'none'; img-src data:; connect-src 'none'; frame-src 'none'`
  CSP; Markdown links require explicit user click and HTTPS host validation via existing
  `open_external_url`.
- PDF.js loaded from local bundle with worker, no CDN/network; `isEvalSupported` removed in v6
  API; invalid PDF returns fallback/error card; password-protected PDFs show prompt (real smoke
  verifies canvas/text layer/search; Rust tests verify `/Encrypt` detection/corrupt fallback).
- Size/pixel/entry caps and bounded parsers for images/PDF/SVG/text/CSV/JSON/XML/archives/Office;
  malformed fuzz-like inputs across 12 formats return typed statuses without panicking; ZIP/7z
  header-only listing never extracts; encrypted OLE/7z handled.
- Text previews neutralize NUL/control/escape bytes (tested).
- Rotation uses validated undo ids + temp files cleaned on error + exact-byte undo backup; real
  smoke verified original bytes restored bit-for-bit.
- Previews never execute macros/scripts or spawn external programs except the explicitly opted-in
  LibreOffice adapter (headless conversion with private temp dir + timeout cleanup).

## Real runtime verification (Windows 11 WebView2)

`pnpm --filter @kestrel/desktop smoke:phase7` (after `pnpm build` and
`cargo build --release -p kestrel-desktop --features custom-protocol`) — **REAL_SMOKE_PHASE7_OK**:

- Preview/Details panes render real text + PNG from disk, multi-selection summaries, folder
  preview + recursive size calculation; no routine notification toasts.
- Quick Look opens with Space for text, fullscreen toggle works, Esc closes and restores
  `details-view` focus.
- Markdown sanitizes raw HTML/scripts/remote images/`javascript:`; HTML preview iframe has empty
  sandbox + CSP and no script/remote URL.
- CSV/JSON/ZIP/DOCX previews render real fixture files; real PDF.js renders canvas + text layer
  and search hits in WebView2.
- Rotate Right/Left rewrites PNG bytes atomically on disk (file hash changed), Save a Copy creates
  `photo - Rotated.png`, Undo Rotation restores exact original bytes; context menu Quick Actions
  rotate in place; Gallery rotate/undo works.
- Settings Preview cache shows `106 kB / 512 MB`; Clear cache removes preview + thumbnail cache
  files from disk (9-10 preview files -> 0) and reports cleared summary; app exits code 0.

## Codec/format caveats (documented)

- Video: MP4/M4V/WebM/MOV use native HTML5 playback (codec support depends on WebView2/WebKitGTK
  build); MKV/AVI/WMV and unsupported codecs show metadata + Open. MOV playback depends on codec.
- Images: PNG/JPEG/WebP/GIF/BMP rendered natively; TIFF decoded via `image` crate to PNG; AVIF
  best-effort browser decode; HEIC/RAW show fallback metadata card + Open.
- Audio: MP3/WAV/FLAC/OGG/M4A via HTML5 element; cover thumbnails from ID3 APIC/PIC and FLAC
  PICTURE.
- Office: DOCX/XLSX/PPTX/ODT/ODS/ODP best-effort text/cells/slides extraction with caps; legacy
  DOC/XLS/PPT/RTF and encrypted files show metadata + Open; optional LibreOffice adapter when
  enabled with explicit executable path.
- Archives: ZIP/TAR/7z listing only (first 500 entries); encrypted 7z status; full browsing and
  extraction remain Phase 11. ZIP encrypted entries are not extracted (listing only).
- PDF: 100 MiB cap; password prompt when encrypted; PDF.js canvas/text layer/search/outline
  (outline tested in component; document with no outline simply hides the section).

## Residual manual QA notes

- Linux WebKitGTK interactive WebView playback/PDF rendering is covered by Linux Rust tests,
  Chromium mock-IPC e2e + Linux visual baselines; a physical WSLg GNOME/WebKitGTK interactive
  session for video/PDF remains manual (consistent with earlier phases).
- Real LibreOffice adapter execution requires an installed `soffice`; fallback/disabled paths and
  process cleanup are covered by code/tests and Settings UI.
- Real FS exFAT/FAT/SMB preview latency, AVIF/HEIC hardware codecs, and large network-share
  previews remain manual matrix items; sync visuals of 10k real image files on NTFS/ext4 are
  approximated by the synthetic mock benchmark plus Rust disk-cache/thumbnail tests.
- Gallery view zoom now drives the rich preview renderer; old placeholder-specific e2e assertions
  were updated to the rich preview/rotate behavior.

## Commands run

```text
pnpm exec biome check .
pnpm --filter @kestrel/desktop typecheck
pnpm --filter @kestrel/desktop test
pnpm --filter @kestrel/desktop build
pnpm --filter @kestrel/desktop test:e2e
KESTREL_BENCH=1 pnpm --filter @kestrel/desktop exec playwright test e2e/phase7-bench.spec.ts
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --release -p kestrel-desktop --features custom-protocol
pnpm --filter @kestrel/desktop smoke:phase7
```
