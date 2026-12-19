# ADR-005 — Preview framework, Quick Look, panes and Quick Actions v1 (Phase 7)

- Status: Accepted
- Date: 2026-12-16
- Phase: 7 (preview, Quick Look, thumbnails and panes)

## Context

Phase 7 needs Finder-grade Quick Look, Windows-style Preview and Details panes, safe built-in
handlers across media/documents/archives/Office, thumbnail improvements, and Quick Actions v1
(rotate image + undo) without compromising the Tauri-free core-crate rule or the app's security
and performance budgets.

## Decisions

### 1. Tauri-free `kestrel-preview` crate

All preview orchestration lives in `crates/kestrel-preview` with no Tauri dependency:

- **Handler registry** (`handlers.rs`) selects a handler from MIME type + extension (magic bytes
  come from `kestrel-metadata`) and returns a serializable `PreviewDocument` with a typed
  `PreviewStatus` (`ready`, `unsupported`, `tooLarge`, `corrupt`, `encrypted`, `notFound`,
  `cancelled`, `error`). Unsupported/oversized/corrupt files are normal documents with a
  fallback card and always carry the extracted metadata card; only invalid IPC input or task
  failure produces an error envelope.
- **Built-in handlers**:
  - Images: PNG/JPEG/GIF/WebP/BMP/AVIF data URLs (GIF animation preserved), TIFF decoded to PNG via
    the `image` crate (`tiff` feature), SVG sanitized token-by-token; HEIC/RAW return a graceful
    fallback card. Size (64 MiB) and pixel (120 MP) limits; bounded decode validation catches
    truncated/corrupt images.
  - PDF: bytes verified and base64-encoded (100 MiB cap); `/Encrypt` detection; rendered locally
    with bundled `pdfjs-dist` (worker bundled by Vite, no CDN).
  - Audio/video: data-URL payloads with 64 MiB cap; MP4/M4V/WebM/MOV video via HTML5; MKV/AVI/WMV
    and HEVC/unsupported codecs fall back to metadata + Open. Audio cover art (ID3 APIC/PIC, FLAC
    PICTURE) is extracted by `kestrel-metadata` for thumbnails.
  - Text/code: encoding detection (UTF-8/UTF-16 BOM/UTF-32 hints), control/escape neutralization,
    2 MiB read cap with truncation notice, line numbers/wrap toggle/language label.
  - Markdown/HTML: static sanitized rendering. HTML is rendered in a sandboxed iframe
    (`sandbox=""`) with a strict CSP (`default-src 'none'`, `script-src 'none'`, `img-src data:`)
    and no external links/resources; Markdown escapes raw HTML, turns remote images into inert
    placeholders, and routes safe https links through explicit user clicks.
  - CSV/JSON/XML: bounded row/column/byte caps; JSON pretty-print via `serde_json`; XML via a safe
    bounded pretty-printer (no entity expansion).
  - Fonts: sfnt `name` table parsing for family/subfamily + `@font-face` data URL specimen.
  - Archives: ZIP (`zip`), TAR (bounded header parser with checksum validation), 7z
    (`sevenz-rust2` header listing; encrypted/unsupported method statuses). Listing only; no
    extraction until Phase 11.
  - Office: bounded OOXML (DOCX/XLSX/PPTX) and ODF (ODT/ODS/ODP) text/cell/slide extraction;
    encrypted OLE containers detected before ZIP parsing; optional LibreOffice adapter runs
    `soffice --headless --convert-to pdf` in a private temp directory with a 20 s timeout and
    always deletes temp files (opt-in setting + explicit path, disabled by default).
  - Folder/shortcut/executable/unknown: bounded summaries (counts, first 8 children,
    `.desktop`/`.lnk` hook note, metadata card) — content is never executed to preview.

### 2. Caching and cancellation

`PreviewService` uses an LRU memory cache (32 MiB cap) plus content-addressed disk cache files
keyed by `path + length + mtime + options` (max entry 8 MiB, pruned to the configured cache
limit). Keys naturally invalidate on file changes; in-place Quick Actions additionally invalidate
by path. A per-slot request token + `cancel_preview` command implements debounce/cancel and
drops stale responses in the frontend (`stores/preview.ts`). Settings → Preview exposes cache
size breakdown and Clear cache (previews + thumbnails + native icon memory).

### 3. Safe sanitization (defense in depth)

SVG is sanitized twice: in Rust before IPC and in TypeScript (`lib/preview/sanitize.ts`) before
rendering via `<img src="data:image/svg+xml,...">`. HTML/Markdown use the strict TS allowlist
sanitizer; HTML additionally runs in a sandboxed iframe with CSP. Event handlers, `<script>`,
`<style>`, `<foreignObject>`, iframes/objects/embeds, form controls, `javascript:`/`file:`/
`data:text/html` URLs, external images/fonts and `url(http...)` references are stripped. PDF.js
loads only local bytes through a bundled worker. No preview handler makes network requests or
executes macros/scripts.

### 4. Quick Actions v1 rotation

`rotate_image` decodes supported raster formats (PNG/JPEG/WebP/BMP/TIFF), applies EXIF orientation
normalization once, rotates 90° left/right, re-encodes preserving format as closely as possible
(PNG/BMP/TIFF lossless; JPEG quality 90 with orientation metadata dropped; WebP lossless), writes
a temp sibling, then atomically renames over the target. Overwrite mode stores the exact original
bytes + metadata under the cache `rotate-undo` directory (bounded to the latest 30 entries) so
Undo restores the file losslessly; Copy mode writes `name - Rotated.ext` (incremental `(2)`...) and
leaves the original untouched. Undo ids are validated before path construction. Copy image is
skipped (optional); Share and Set as Desktop Background are explicit Phase 9 hooks.

### 5. Panes and Quick Look UX

- Both panes coexist side by side at window widths >= 1100 px. Below 1100 px they render as a
  right-side overlay (`data-panes-overlay="true"`) without changing persisted open/width state,
  so narrow windows never lose pane state.
- Quick Look is a Radix Dialog (focus trap, backdrop/Esc close, focus restoration to the
  pre-open element). Arrows wrap through the underlying folder's visible entries and update the
  underlying selection (Finder behavior); Home/End jump; Alt+Shift+Space toggles full screen.
  Multi-selection opens an index sheet that switches to the detail view on click; slideshow
  advances images/PDF on the configured interval and live-announces position. Neighbor prefetch
  warms the adjacent two entries after the current preview resolves.
- Preview/Details panes use named debounced preview slots (120 ms) so rapid arrow keying cancels
  older requests and never leaves stale content.

## Consequences

- New runtime dependencies: npm `pdfjs-dist@6.5.438` (Apache-2.0, worker ~1.3 MB bundled asset);
  Rust `sevenz-rust2@0.28.0` (Apache-2.0, header listing features `compress`+`util`),
  `tiff@0.11.3` via `image` feature (MIT). All are in the existing license allowlist and
  inventoried in `docs/legal/third-party.md`.
- Codec/format caveats are documented in `docs/qa/phase7-verification.md` (HTML5 codec
  availability varies by WebView2/WebKitGTK; HEIC/RAW and legacy Office show metadata + Open;
  archive browsing/extraction remains Phase 11).
- Linux WebKitGTK-specific media/PDF rendering and a real LibreOffice installation remain
  documented manual QA notes; Linux automated coverage uses Rust tests + Chromium mock-IPC e2e
  + visual baselines.
